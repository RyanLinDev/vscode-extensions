'use strict';

/** 单元测试：解析器报错定位、宽松模式、命名规则、C 转义、webview 转义、CLI */

const path = require('path');
const { execFileSync } = require('child_process');
const { test, check, equal, run } = require('./tape.js');
const { jsonToCjson, cString, sanitizeName } = require('../out/generator.js');
const { parseJson, JsonSyntaxError } = require('../out/jsonParser.js');
const { renderGeneratorHtml } = require('../out/generatorHtml.js');
const { serializeForScript, highlightC } = require('../out/panelKit.js');

const CLI = path.join(__dirname, '..', 'tools', 'json2cjson.js');

function expectsSyntaxError(text, expectLine, expectColumn, label, options) {
  try {
    parseJson(text, options);
    throw new Error(`${label}: 本应报错却解析成功`);
  } catch (err) {
    if (!(err instanceof JsonSyntaxError)) {
      throw err;
    }
    if (expectLine !== undefined) {
      equal(err.line, expectLine, `${label}: 行号不对（${err.message}）`);
      equal(err.column, expectColumn, `${label}: 列号不对（${err.message}）`);
    }
  }
}

test('空输入报错', () => {
  expectsSyntaxError('   \n  ', undefined, undefined, '空输入');
});

test('对象缺值：定位到行列', () => {
  expectsSyntaxError('{\n  "a": "x",\n  "b":\n}', 4, 1, '缺值');
});

test('缺逗号时报错', () => {
  expectsSyntaxError('{"a":1 "b":2}', 1, 8, '缺逗号');
});

test('数组未闭合', () => {
  expectsSyntaxError('[1, 2', 1, 6, '未闭合');
});

test('尾部多余内容', () => {
  expectsSyntaxError('{"a":1} xyz', 1, 9, '多余内容');
});

test('严格模式拒绝尾逗号 / 单引号 / 无引号键', () => {
  const strict = { lenient: false };
  expectsSyntaxError('{"a":1,}', undefined, undefined, '尾逗号', strict);
  expectsSyntaxError("{'a':1}", undefined, undefined, '单引号', strict);
  expectsSyntaxError('{a:1}', undefined, undefined, '无引号键', strict);
  expectsSyntaxError('{\n  // 注释\n  "a": 1\n}', undefined, undefined, '注释', strict);
});

test('宽松模式吃掉注释 / 尾逗号 / 单引号 / 无引号键', () => {
  const node = parseJson('{\n // 注释\n a: \'x\', /* 块 */ b: [1, 2,],\n}');
  equal(node.kind, 'object', '应为对象');
  equal(node.entries.length, 2, '应有两个键');
  equal(node.entries[0].key, 'a', '第一个键应为 a');
  equal(node.entries[0].value.value, 'x', 'a 的值应为 x');
  equal(node.entries[1].value.items.length, 2, 'b 应为 2 元数组');
});

test('重复键只保留最后一个并提醒', () => {
  const { code, warnings } = jsonToCjson('{"a":1,"a":2}');
  check(warnings.length === 1, `应有一条重复键提醒，实际 ${warnings.length}`);
  check(code.includes('cJSON_AddNumberToObject(root, "a", 2);'), `应保留最后一个值：\n${code}`);
  check(!code.includes('cJSON_AddNumberToObject(root, "a", 1);'), `不应保留前一个值：\n${code}`);
});

test('命名规则：中文键退化、数字开头加下划线、关键字加下划线', () => {
  equal(sanitizeName('温度', 'obj'), 'obj', '全中文键应退化');
  equal(sanitizeName('2fa', 'x'), '_2fa', '数字开头应加下划线');
  equal(sanitizeName('int', 'x'), 'int_', '关键字应加下划线');
  equal(sanitizeName('can-bus id', 'x'), 'can_bus_id', '非法字符应压缩成下划线');

  const { code } = jsonToCjson('{"温度":{"a":1},"湿度":{"b":2}}');
  check(code.includes('cJSON* obj = cJSON_CreateObject();'), `中文键应退化成 obj：\n${code}`);
  check(code.includes('cJSON* obj_2 = cJSON_CreateObject();'), `第二个中文键应用编号去重：\n${code}`);
  check(code.includes('cJSON_AddItemToObject(root, "温度", obj);'), `键名必须保留原文：\n${code}`);
});

test('同名变量去重：a b 与 a_b 撞名', () => {
  const { code } = jsonToCjson('{"a b":{"x":1},"a_b":{"y":2}}');
  check(code.includes('cJSON* a_b = cJSON_CreateObject();'), `第一个应叫 a_b：\n${code}`);
  check(code.includes('cJSON* a_b_2 = cJSON_CreateObject();'), `第二个应去重成 a_b_2：\n${code}`);
});

test('数组元素的容器变量按 下标 命名', () => {
  const { code } = jsonToCjson('{"list":[{"k":1},{"k":2}]}');
  check(code.includes('cJSON* list_0 = cJSON_CreateObject();'), `应为 list_0：\n${code}`);
  check(code.includes('cJSON* list_1 = cJSON_CreateObject();'), `应为 list_1：\n${code}`);
});

test('C 字符串转义：引号 / 反斜杠 / 换行 / 制表', () => {
  equal(cString('a"b'), '"a\\"b"', '引号');
  equal(cString('a\\b'), '"a\\\\b"', '反斜杠');
  equal(cString('a\nb'), '"a\\nb"', '换行');
  equal(cString('a\tb'), '"a\\tb"', '制表');
});

test('C 字符串转义：\\xNN 后面接十六进制字符必须断开字面量', () => {
  equal(cString('\u0001A'), '"\\x01" "A"', '控制字符 + A');
  equal(cString('\u001fB'), '"\\x1f" "B"', '控制字符 + B');
  equal(cString('\u0001Z'), '"\\x01Z"', '控制字符 + 非十六进制字符可留在同一字面量');
});

test('非 ASCII 转义：按 UTF-8 字节输出，并处理贪婪 \\x', () => {
  equal(cString('中', true), '"\\xe4\\xb8\\xad"', '中文三字节');
  equal(cString('中A', true), '"\\xe4\\xb8\\xad" "A"', '转义后跟十六进制字符要断开');
  equal(cString('中', false), '"中"', '默认保留 UTF-8 原文');
});

test('数字字面量保精度：1e3 按原文，溢出整型转浮点字面量', () => {
  const { code, warnings } = jsonToCjson('{"e":1e3,"big":12345678901234567890,"i64max":9223372036854775807}');
  check(code.includes('cJSON_AddNumberToObject(root, "e", 1e3);'), `指数应保留原文：\n${code}`);
  check(
    code.includes('cJSON_AddNumberToObject(root, "big", 12345678901234567890.0);'),
    `超 long long 的整数应写成浮点字面量（否则 C 编译报 integer constant too large）：\n${code}`,
  );
  check(
    code.includes('cJSON_AddNumberToObject(root, "i64max", 9223372036854775807);'),
    `long long 范围内的整数应保持原样：\n${code}`,
  );
  check(warnings.length === 2, `两个超精度整数应各有一条提醒，实际 ${warnings.length}`);
});

test('bool 两种风格 + 空值', () => {
  const a = jsonToCjson('{"ok":true,"no":false,"nil":null}');
  check(a.code.includes('cJSON_AddBoolToObject(root, "ok", true);'), a.code);
  check(a.code.includes('cJSON_AddBoolToObject(root, "no", false);'), a.code);
  check(a.code.includes('cJSON_AddNullToObject(root, "nil");'), a.code);

  const b = jsonToCjson('{"ok":true,"no":false}', { boolStyle: 'truefalse' });
  check(b.code.includes('cJSON_AddTrueToObject(root, "ok");'), b.code);
  check(b.code.includes('cJSON_AddFalseToObject(root, "no");'), b.code);
});

test('函数壳与空指针检查', () => {
  const { code } = jsonToCjson('{"a":1}', { wrapInFunction: true, functionName: 'build_cfg', includeNullCheck: true });
  check(code.startsWith('cJSON* build_cfg(void)\n{\n'), `函数头不对：\n${code}`);
  check(code.includes('if (root == NULL) {\n        return NULL;\n    }'), `空指针检查不对：\n${code}`);
  check(code.trimEnd().endsWith('return root;\n}'), `函数尾不对：\n${code}`);
});

test('函数壳内成员缩进与根声明同级，嵌套再深一级', () => {
  const { code } = jsonToCjson('{"a":1,"can":{"b":2}}', { wrapInFunction: true, includeNullCheck: true });
  const lines = code.split('\n');
  check(lines.includes('    cJSON_AddNumberToObject(root, "a", 1);'), `成员应与根声明同级：\n${code}`);
  check(lines.includes('        cJSON_AddNumberToObject(can, "b", 2);'), `嵌套成员应再深一级：\n${code}`);
  check(lines.includes('    cJSON_AddItemToObject(root, "can", can);'), `挂载行应与根声明同级：\n${code}`);
});

test('面板布局：输入框自适应高度 + 可拖动分隔条 + 分栏开关', () => {
  const payload = { json: '{"a":1}', options: {}, code: '', warnings: [], error: null };
  const html = renderGeneratorHtml(payload, 'NONCE');
  check(html.includes('id="gutter"'), '应有可拖动分隔条');
  check(html.includes('id="layout"'), '应有分栏切换按钮');
  check(html.includes('function fitInput'), '应有输入框自适应逻辑');
  check(!/height:\s*34%/.test(html), '不该再把输入区钉死成窗口高度的 34%');
  check(html.includes('row-resize'), '分隔条应为纵向拖动光标');
  check(html.includes('body.side #main'), '应支持左右分栏样式');
});

test('webview 转义：payload 里的 </script> 无法破出脚本', () => {
  const payload = {
    json: '</script><img src=x onerror="alert(1)">',
    options: {},
    code: '',
    warnings: [],
    error: null,
  };
  const html = renderGeneratorHtml(payload, 'NONCE123');
  equal((html.match(/<\/script/gi) || []).length, 1, '只应有模板自身那一个 </script');
  check(!html.includes('onerror="alert(1)"'), 'payload 内容不应原样出现');
  check(html.includes('\\u003c/script'), 'payload 应在脚本里被转义成 \\u003c');
  check(html.includes('script-src \'nonce-NONCE123\''), 'CSP 应带 nonce');
  check(html.includes('<script nonce="NONCE123">'), '脚本标签应带 nonce');
});

test('serializeForScript 转义 < 与行分隔符', () => {
  const out = serializeForScript({ a: '<b>', s: '\u2028\u2029' });
  check(!out.includes('<'), `不应残留 <：${out}`);
  check(out.includes('\\u2028') && out.includes('\\u2029'), '应转义行分隔符');
});

test('语法高亮：先转义 HTML 再上色', () => {
  const html = highlightC('cJSON_AddStringToObject(root, "a", "<b>");');
  check(!/<b>/.test(html), '原始 <b> 不应出现');
  check(html.includes('&lt;b&gt;'), '应被转义');
  check(html.includes('<span class="f">cJSON_AddStringToObject</span>'), '函数应上色');
  check(html.includes('<span class="s">"a"</span>'), '字符串应上色');
});

test('CLI：字符串直接进，代码直接出', () => {
  const out = execFileSync(process.execPath, [CLI, '{"device":"lcd","stream":true,"tags":["a","b"]}'], {
    encoding: 'utf8',
  });
  check(out.includes('cJSON* root = cJSON_CreateObject();'), out);
  check(out.includes('cJSON_AddStringToObject(root, "device", "lcd");'), out);
  check(out.includes('cJSON* tags = cJSON_CreateArray();'), out);
  check(out.includes('cJSON_AddItemToArray(tags, cJSON_CreateString("a"));'), out);
  check(out.includes('cJSON_AddItemToObject(root, "tags", tags);'), out);
});

test('CLI：--func / --root / --truefalse / --ascii', () => {
  const out = execFileSync(
    process.execPath,
    [CLI, '{"ok":true,"温度":26}', '--func', 'build_payload', '--root', 'req', '--truefalse', '--ascii'],
    { encoding: 'utf8' },
  );
  check(out.includes('cJSON* build_payload(void)'), out);
  check(out.includes('cJSON* req = cJSON_CreateObject();'), out);
  check(out.includes('cJSON_AddTrueToObject(req, "ok");'), out);
  check(!/[\u4e00-\u9fa5]/.test(out), `应无中文残留：\n${out}`);
});

test('CLI：坏 JSON 退出码 1 并给出行列', () => {
  let code = 0;
  let stderr = '';
  try {
    execFileSync(process.execPath, [CLI, '{"a":}'], { encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    code = err.status;
    stderr = err.stderr.toString();
  }
  equal(code, 1, '退出码应为 1');
  check(stderr.includes('第 1 行第 6 列'), `错误信息应含行列：${stderr}`);
});

test('CLI：--check 只校验', () => {
  const out = execFileSync(process.execPath, [CLI, '{"a":1}', '--check'], { encoding: 'utf8' });
  equal(out.trim(), 'OK', '应输出 OK');
});

run('单元测试');
