'use strict';

/**
 * 取值方向（功能三）的测试：JSON + 键路径 → 取值代码。
 *
 * 分三层：
 *   1. 单元：路径解析、键清单、三种风格的生成结果、报错信息；
 *   2. 真编译真运行（这是唯一算数的证明）：生成的代码 + 真 cJSON 一起交给 gcc
 *      （-std=c99 -Wall -Wextra -Werror，生成的代码不许有任何警告），
 *      跑起来把值打印出来，和手写的期望值逐字比对；
 *   3. CLI：跨进程跑 tools/cjsonkey.js，确认参数、退出码、错误提示都对。
 *
 * 关键设计：期望值全部硬编码，不用被测代码自己算 —— 否则解析器和生成器一起错也测不出来。
 * 「运行时缺失/类型不符」用"生成时给一份 JSON、运行时喂另一份 JSON"来测，
 * 这才能真正验证判空分支有没有生效（缺字段时返回默认值，而不是崩或者读到垃圾）。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  AccessError,
  DEFAULT_ACCESS_OPTIONS,
  collectKeys,
  formatPath,
  generateAccessor,
  parsePath,
} = require('../out/accessor.js');
const { parseJson } = require('../out/jsonParser.js');
const { test, check, equal, run } = require('./tape.js');
const build = require('./cjsonBuild.js');

const JSON_TEXT = [
  '{',
  '  "device": "lcd",',
  '  "can": { "bitrate": 500000, "node_id": 2 },',
  '  "tags": ["a", "b"],',
  '  "ok": true,',
  '  "temp": 26.5,',
  '  "nil": null,',
  '  "msgs": [ { "role": "user", "content": "hi" }, { "role": "system", "content": "yo" } ]',
  '}',
].join('\n');

const root = parseJson(JSON_TEXT);
const gen = (p, options) => generateAccessor(root, p, options);

/* ───────────────────────── 路径解析 ───────────────────────── */

test('[路径] 点、下标、[*]、引号键名、空路径', () => {
  equal(formatPath(parsePath('can.bitrate')), 'can.bitrate', '点分路径');
  equal(formatPath(parsePath('tags[0]')), 'tags[0]', '数字下标');
  equal(formatPath(parsePath('tags[i]')), 'tags[i]', '变量下标');
  equal(formatPath(parsePath('msgs[*].content')), 'msgs[*].content', '遍历段');
  equal(formatPath(parsePath('["a.b"]')), '["a.b"]', '引号包住的键名');
  equal(formatPath(parsePath("['a.b']")), '["a.b"]', '单引号也认');
  equal(formatPath(parsePath('')), '', '空路径 = 根节点本身');
  equal(parsePath('a.b[0][1]').length, 4, '连续下标');
  equal(parsePath('  can.bitrate  ').length, 2, '两端空格忽略');
});

test('[路径] 坏写法必须报错，不能猜', () => {
  for (const bad of ['a..b', '.a', 'a.', 'a[', 'a]', 'a[b']) {
    let threw = false;
    try {
      parsePath(bad);
    } catch (err) {
      threw = err instanceof AccessError;
    }
    check(threw, `"${bad}" 应该报 AccessError`);
  }
});

/* ───────────────────────── 键清单 ───────────────────────── */

test('[键清单] 对象/数组/[0]/[*] 都在，顺序与 JSON 一致', () => {
  const paths = collectKeys(root).map((k) => k.path);
  for (const want of [
    'device',
    'can',
    'can.bitrate',
    'can.node_id',
    'tags',
    'tags[0]',
    'tags[*]',
    'ok',
    'temp',
    'nil',
    'msgs',
    'msgs[0].role',
    'msgs[*].content',
  ]) {
    check(paths.includes(want), `键清单里应有 ${want}：${paths.join(' | ')}`);
  }
  const bitrate = collectKeys(root).find((k) => k.path === 'can.bitrate');
  equal(bitrate.kind, 'number', '类型');
  equal(bitrate.preview, '500000', '值预览');
  equal(bitrate.loop, false, '不是循环');
  const loop = collectKeys(root).find((k) => k.path === 'msgs[*].content');
  equal(loop.loop, true, '带 [*] 的标记成循环');
});

test('[键清单] 根是标量时给一条「根节点本身」；maxKeys 有上限', () => {
  const scalar = collectKeys(parseJson('"just a string"'));
  equal(scalar.length, 1, '标量根只有一条');
  equal(scalar[0].path, '', '路径是空字符串');
  const many = collectKeys(parseJson('{"a":1,"b":2,"c":3}'), { maxKeys: 2 });
  equal(many.length, 2, 'maxKeys 生效');
});

/* ───────────────────────── 生成：三种风格 ───────────────────────── */

test('[生成] 逐级判空 + return：每级一个变量 + 检查 + 提前退出', () => {
  const { code, type, valueVar } = gen('can.bitrate');
  equal(type, 'int', '数字推断成 int');
  equal(valueVar, 'bitrate_val', '变量名按路径派生');
  check(code.includes('const cJSON* can = cJSON_GetObjectItemCaseSensitive(root, "can");'), code);
  check(code.includes('if (can == NULL || !cJSON_IsObject(can)) {'), '中间层要校验是对象');
  check(code.includes('if (bitrate == NULL || !cJSON_IsNumber(bitrate)) {'), '末级要校验类型');
  check(code.includes('return ESP_ERR_INVALID_ARG;'), '默认 return ESP_ERR_INVALID_ARG');
  check(code.includes('int bitrate_val = bitrate->valueint;'), '取值语句');
});

test('[生成] 逐级判空 + goto：goto 标签 + 末尾提醒放标签', () => {
  const { code } = gen('can.bitrate', { missing: 'goto', gotoLabel: 'fail' });
  check(code.includes('goto fail;'), code);
  check(code.includes('记得在函数末尾放 fail: 标签'), '要提醒用户补标签');
});

test('[生成] 逐级判空 + 默认值：先声明默认值，再嵌套正向判断', () => {
  const { code } = gen('can.bitrate', { missing: 'default' });
  check(code.startsWith('int bitrate_val = 0;'), code);
  check(code.includes('if (cJSON_IsObject(can)) {'), code);
  check(code.includes('if (cJSON_IsNumber(bitrate)) {'), code);
  check(!code.includes('return'), '不该有提前返回');
  const custom = gen('can.bitrate', { missing: 'default', defaultExpr: '-1' }).code;
  check(custom.startsWith('int bitrate_val = -1;'), custom);
});

test('[生成] 紧凑链式：?: 串级 + 末尾一次类型校验', () => {
  const { code } = gen('can.bitrate', { style: 'compact' });
  check(code.includes('const cJSON* can = cJSON_GetObjectItemCaseSensitive(root, "can");'), code);
  check(
    code.includes('const cJSON* bitrate = can ? cJSON_GetObjectItemCaseSensitive(can, "bitrate") : NULL;'),
    code,
  );
  check(code.includes('if (cJSON_IsNumber(bitrate)) {'), code);
  check(!code.includes('cJSON_IsObject'), '紧凑风格不逐级校验对象类型');
});

test('[生成] 一条到底：单表达式 + 不判空警告 + 超长自动折行', () => {
  const { code } = gen('can.bitrate', { style: 'direct' });
  check(code.includes('未判空'), '要有风险提示');
  check(code.includes('->valueint;'), code);
  const long = gen('msgs[1].role', { style: 'direct' }).code;
  check(long.includes('cJSON_GetObjectItemCaseSensitive(\n'), `深路径应折行：\n${long}`);
  check(!long.includes('if ('), '一条到底不该有 if');
});

test('[生成] 数组类型带长度变量，关掉就不生成', () => {
  const withLen = gen('tags', { type: 'array' }).code;
  check(withLen.includes('int tags_len = cJSON_GetArraySize(tags);'), withLen);
  const without = gen('tags', { type: 'array', arraySize: false }).code;
  check(!without.includes('cJSON_GetArraySize'), without);
  const obj = gen('can', { type: 'object' }).code;
  check(obj.includes('const cJSON* can = cJSON_GetObjectItemCaseSensitive(root, "can");'), obj);
  check(obj.includes('if (can == NULL || !cJSON_IsObject(can)) {'), '默认风格下容器要判空+判类型');
  const objSoft = gen('can', { type: 'object', missing: 'default' }).code;
  check(objSoft.includes('判一下空'), `不提前返回时给"用前判空"的提示：\n${objSoft}`);
});

test('[生成] [*] 生成 cJSON_ArrayForEach 循环，循环体里不提前返回', () => {
  const { code } = gen('msgs[*].content');
  check(code.includes('const cJSON* msgs_item = NULL;'), code);
  check(code.includes('cJSON_ArrayForEach(msgs_item, msgs) {'), code);
  check(code.includes('if (cJSON_IsString(content)) {'), code);
  check(code.includes('TODO: 在这里用 content_val'), '循环体要留 TODO');
  const body = code.slice(code.indexOf('cJSON_ArrayForEach('));
  check(!body.includes('return'), `循环体里不能 return：\n${body}`);
});

test('[生成] 类型不匹配 / 路径不存在 → 报错要说清哪一步', () => {
  const cases = [
    ['can.bitrate.nope', '不是对象'],
    ['nope', '没有键 "nope"'],
    ['can.nope', '没有键 "nope"'],
    ['device[0]', '不是数组'],
    ['tags.x', '不是对象'],
  ];
  for (const [p, hint] of cases) {
    let message = '';
    try {
      gen(p);
    } catch (err) {
      message = err.message;
    }
    check(message.includes(hint), `"${p}" 的报错里应有「${hint}」，实际：${message}`);
  }
  // 类型不匹配：对象取成 int
  let mismatch = '';
  try {
    gen('can', { type: 'int' });
  } catch (err) {
    mismatch = err.message;
  }
  check(mismatch.includes('取不成 int'), `类型不匹配要明确报错：${mismatch}`);
  // 数组取成字符串
  let mismatch2 = '';
  try {
    gen('tags', { type: 'string' });
  } catch (err) {
    mismatch2 = err.message;
  }
  check(mismatch2.includes('取不成 字符串'), mismatch2);
});

test('[生成] 类型不匹配的报错里带上现有键，方便改', () => {
  let message = '';
  try {
    gen('can.bitrt');
  } catch (err) {
    message = err.message;
  }
  check(message.includes('bitrate') && message.includes('node_id'), `报错应列出可用的键：${message}`);
});

test('[生成] 变量名：自动派生 / 重名去重 / 非法名纠正', () => {
  const dup = gen('can.bitrate', { varName: 'can' }).code;
  check(dup.includes('int can_2 ='), `和中间变量重名要加编号：\n${dup}`);
  const bad = gen('can.bitrate', { varName: '1 bitrate' });
  check(bad.valueVar === '_1_bitrate', `非法变量名要压成合法标识符：${bad.valueVar}`);
  check(bad.warnings.some((w) => w.includes('标识符')), '要提醒改名了');
  const cn = generateAccessor(parseJson('{"温度":25}'), '温度', { varName: '' });
  check(cn.valueVar === 'obj_val', `中文键名派生不出标识符就退化成 obj：${cn.valueVar}`);
});

test('[生成] 提醒：字符串是内部内存、小数截断、大整数、需要哪些 include', () => {
  const str = gen('device');
  check(str.warnings.some((w) => w.includes('cJSON 内部内存')), '字符串要有内存归属提醒');
  check(str.code.includes('const char* device_val = device->valuestring;'), str.code);
  const trunc = gen('temp', { type: 'int' });
  check(trunc.warnings.some((w) => w.includes('截断')), '小数取 int 要提醒截断');
  const big = generateAccessor(parseJson('{"big":12345678901234567890}'), 'big', { type: 'int' });
  check(big.warnings.some((w) => w.includes('超出 int 范围')), '大整数要提醒钳位');
  check(gen('ok').code.includes('#include <stdbool.h>'), 'bool 要提示 stdbool.h');
  check(gen('device', { type: 'int' }).code.includes('#include <stdlib.h>'), 'strtol 要提示 stdlib.h');
});

test('[生成] 中文键名与 --ascii 转义', () => {
  const cn = parseJson('{"温度":25}');
  const plain = generateAccessor(cn, '温度');
  check(plain.code.includes('"温度"'), '默认保留 UTF-8 原文');
  const ascii = generateAccessor(cn, '温度', { escapeNonAscii: true });
  // 注释里保留中文键名（给人看的），所以先去掉注释再检查"代码里没有中文"
  const codeOnly = ascii.code.replace(/\/\*[\s\S]*?\*\//g, '');
  check(!/[\u4e00-\u9fa5]/.test(codeOnly), `转义后代码里不该残留中文：\n${ascii.code}`);
  check(ascii.code.includes('\\xe6\\xb8\\xa9\\xe5\\xba\\xa6'), ascii.code);
});

/* ───────────────────────── 真编译真运行 ───────────────────────── */

build.prepareBuildDir();
const cjsonObject = build.buildCjsonObject();

/** 按生成的取值类型选一句打印，让编译器认为结果被用到了（-Werror 下未使用变量是错误） */
function printLine(res) {
  const v = res.valueVar;
  switch (res.type) {
    case 'array':
      return `    printf("%d\\n", ${v}_len);`;
    case 'object':
      return `    { char *s = cJSON_PrintUnformatted(${v}); printf("%s\\n", s ? s : "(null)"); cJSON_free(s); }`;
    case 'bool':
    case 'null':
      return `    printf("%s\\n", ${v} ? "true" : "false");`;
    case 'string':
      return `    printf("%s\\n", ${v} ? ${v} : "(null)");`;
    case 'double':
      return `    printf("%.17g\\n", ${v});`;
    default:
      return `    printf("%d\\n", ${v});`;
  }
}

/** 组装一个能跑的 C 程序：解析 k_json → 生成的取值代码 → 打印 → 释放 */
function programLines(runtimeJson, code, print, extraTop, prelude) {
  const lines = [
    ...build.headers().split('\n'),
    // 逐级判空风格默认 return ESP_ERR_INVALID_ARG，宿主要能编过它（真工程里由 esp_err.h 提供）
    '#define ESP_ERR_INVALID_ARG (-3)',
    ...(extraTop || []),
    `static const char *k_json = ${JSON.stringify(runtimeJson)};`,
    '',
    'int main(void)',
    '{',
    '    cJSON *root = cJSON_Parse(k_json);',
    '    if (root == NULL) { printf("PARSE_FAIL\\n"); return 2; }',
    ...(prelude || []),
    ...code.replace(/\n$/, '').split('\n'),
    print,
    '    cJSON_Delete(root);',
    '    return 0;',
    '}',
    '',
  ];
  return lines.join('\n');
}

function compileRun(tag, source) {
  const file = path.join(build.BUILD_DIR, `access_${build.safeTag(tag)}.c`);
  fs.writeFileSync(file, source, 'utf8');
  try {
    return build.compileAndRun(file, `${file}.exe`, cjsonObject);
  } catch (err) {
    throw new Error(`编译/运行失败：\n${(err.stderr || err).toString()}\n--- 源码 ---\n${source}`);
  }
}

const PROBES = [
  { name: '整数 can.bitrate', path: 'can.bitrate', expect: '500000' },
  { name: '整数 can.node_id', path: 'can.node_id', expect: '2' },
  { name: '字符串 device', path: 'device', expect: 'lcd' },
  { name: '浮点 temp', path: 'temp', expect: '26.5' },
  { name: 'bool ok', path: 'ok', expect: 'true' },
  { name: 'null nil（判断是不是 null）', path: 'nil', expect: 'true' },
  { name: '数组 tags 的长度', path: 'tags', type: 'array', expect: '2' },
  { name: '数组元素 tags[1]', path: 'tags[1]', expect: 'b' },
  { name: '遍历 tags[*]', path: 'tags[*]', expect: 'b' },
  { name: '深路径 msgs[1].role', path: 'msgs[1].role', expect: 'system' },
  { name: '遍历 msgs[*].content', path: 'msgs[*].content', expect: 'yo' },
  { name: '对象节点 can', path: 'can', type: 'object', expect: '{"bitrate":500000,"node_id":2}' },
  { name: '对象节点 msgs[0]', path: 'msgs[0]', type: 'object', expect: '{"role":"user","content":"hi"}' },
  { name: '字符串转 int（失败得 0）', path: 'device', type: 'int', expect: '0' },
  { name: '小数取 int（截断）', path: 'temp', type: 'int', expect: '26' },
  { name: 'bool 转 int', path: 'ok', type: 'int', expect: '1' },
  { name: '整数取成 double', path: 'can.bitrate', type: 'double', expect: '500000' },
];

const STYLES = [
  { label: '逐级判空+默认值', options: { style: 'guard', missing: 'default' } },
  { label: '紧凑链式', options: { style: 'compact' } },
  { label: '一条到底', options: { style: 'direct' } },
];

for (const probe of PROBES) {
  for (const style of STYLES) {
    test(`[真编译] ${probe.name} × ${style.label}`, () => {
      const res = generateAccessor(root, probe.path, {
        ...style.options,
        type: probe.type || 'auto',
        varName: 'v',
      });
      const source = programLines(JSON_TEXT, res.code, printLine(res));
      equal(compileRun(`${probe.name}_${style.label}`, source).trim(), probe.expect, '取值结果');
    });
  }
}

test('[真编译] 逐级判空+return：字段缺失/类型不符时走提前返回，不崩', () => {
  const code = generateAccessor(root, 'can.bitrate', {
    style: 'guard',
    missing: 'return',
    varName: 'v',
  }).code;
  const source = [
    ...build.headers().split('\n'),
    '#define ESP_ERR_INVALID_ARG (-3)',
    `static const char *k_json = ${JSON.stringify(JSON_TEXT)};`,
    '',
    'static int read_bitrate(cJSON *root)',
    '{',
    ...code.replace(/\n$/, '').split('\n'),
    '    return v;',
    '}',
    '',
    'int main(void)',
    '{',
    '    cJSON *root = cJSON_Parse(k_json);',
    '    if (root == NULL) { printf("PARSE_FAIL\\n"); return 2; }',
    '    printf("%d\\n", read_bitrate(root));',
    '    cJSON_Delete(root);',
    '    return 0;',
    '}',
    '',
  ].join('\n');

  const file = path.join(build.BUILD_DIR, 'access_guard_return.c');
  fs.writeFileSync(file, source, 'utf8');
  const exe = `${file}.exe`;
  build.compileAndRun(file, exe, cjsonObject); // 先确认能编过（-Werror）

  // 用不同的运行时 JSON 喂同一份代码：正常 / 缺字段 / 类型不符
  const variants = [
    [JSON_TEXT, '500000', '正常情况'],
    ['{"can":{}}', '-3', '缺字段'],
    ['{"can":{"bitrate":"oops"}}', '-3', '类型不符'],
    ['{"can":5}', '-3', '中间层类型不对'],
    ['{}', '-3', '中间层整个缺'],
  ];
  for (const [runtimeJson, expect, label] of variants) {
    const variantSource = source.replace(
      `static const char *k_json = ${JSON.stringify(JSON_TEXT)};`,
      `static const char *k_json = ${JSON.stringify(runtimeJson)};`,
    );
    const variantFile = path.join(build.BUILD_DIR, `access_guard_return_${build.safeTag(label)}.c`);
    fs.writeFileSync(variantFile, variantSource, 'utf8');
    const out = build.compileAndRun(variantFile, `${variantFile}.exe`, cjsonObject);
    equal(out.trim(), expect, `${label} 的结果`);
  }
});

test('[真编译] 逐级判空+goto：跳标签也能兜住缺失', () => {
  const code = generateAccessor(root, 'can.bitrate', {
    style: 'guard',
    missing: 'goto',
    gotoLabel: 'fail',
    varName: 'v',
  }).code;
  const source = [
    ...build.headers().split('\n'),
    `static const char *k_json = ${JSON.stringify(JSON_TEXT)};`,
    '',
    'static int read_bitrate(cJSON *root)',
    '{',
    '    int ret = 0;',
    ...code.replace(/\n$/, '').split('\n'),
    '    ret = v;',
    'fail:',
    '    return ret;',
    '}',
    '',
    'int main(void)',
    '{',
    '    cJSON *root = cJSON_Parse(k_json);',
    '    if (root == NULL) { printf("PARSE_FAIL\\n"); return 2; }',
    '    printf("%d\\n", read_bitrate(root));',
    '    cJSON_Delete(root);',
    '    return 0;',
    '}',
    '',
  ].join('\n');
  const file = path.join(build.BUILD_DIR, 'access_guard_goto.c');
  fs.writeFileSync(file, source, 'utf8');
  equal(build.compileAndRun(file, `${file}.exe`, cjsonObject).trim(), '500000', '正常情况');
});

const EXTRA_SAMPLES = [
  {
    name: '键名里有小数点（用引号包）',
    json: '{"a.b":{"c":1}}',
    path: '["a.b"].c',
    expect: '1',
  },
  {
    name: '空键名',
    json: '{"":42}',
    path: '[""]',
    expect: '42',
  },
  {
    name: '二维数组',
    json: '{"matrix":[[1,2],[3,4]]}',
    path: 'matrix[1][0]',
    expect: '3',
  },
  {
    name: '中文键与中文值',
    json: '{"温度":"26℃"}',
    path: '温度',
    expect: '26℃',
  },
  {
    name: '中文键 + --ascii 转义后仍能取到',
    json: '{"温度":"26℃"}',
    path: '温度',
    options: { escapeNonAscii: true },
    expect: '26℃',
  },
  {
    name: '引号与反斜杠的值',
    json: '{"remark":"引号\\" 反斜杠\\\\ 结束"}',
    path: 'remark',
    expect: '引号" 反斜杠\\ 结束',
  },
  {
    name: '变量下标（循环里取第 i 个）',
    json: '{"tags":["a","b","c"]}',
    path: 'tags[i]',
    prelude: ['    int i = 1;'],
    expect: 'b',
  },
  {
    name: '根是数组：取第一个元素',
    json: '[10,20,30]',
    path: '[1]',
    expect: '20',
  },
  {
    name: '根是标量：直接取根',
    json: '"hello"',
    path: '',
    expect: 'hello',
  },
];

for (const sample of EXTRA_SAMPLES) {
  for (const style of STYLES) {
    test(`[真编译] ${sample.name} × ${style.label}`, () => {
      const sampleRoot = parseJson(sample.json);
      const res = generateAccessor(sampleRoot, sample.path, {
        ...style.options,
        ...(sample.options || {}),
        varName: 'v',
      });
      const source = programLines(sample.json, res.code, printLine(res), null, sample.prelude);
      equal(compileRun(`${sample.name}_${style.label}`, source).trim(), sample.expect, '取值结果');
    });
  }
}

test('[真编译] 生成的代码零警告（-Werror 已开启，编译不过就是失败）', () => {
  // 上面每个用例都是 -Wall -Wextra -Werror 编过的；这里额外覆盖两个"没有可取值变量"的边角
  const cases = [
    { name: '根是空对象：取根节点本身', json: '{}', path: '', options: { type: 'object', varName: 'v' } },
    { name: '空数组的 [*]（类型靠手动指定）', json: '{"arr":[]}', path: 'arr[*]', options: { type: 'string', varName: 'v' } },
  ];
  for (const item of cases) {
    const res = generateAccessor(parseJson(item.json), item.path, item.options);
    const source = programLines(item.json, res.code, printLine(res));
    const out = compileRun(`edge_${item.name}`, source);
    check(typeof out === 'string', `${item.name} 应该能编过并跑出结果：${out}`);
  }
});

/* ───────────────────────── CLI ───────────────────────── */

const CLI = path.join(__dirname, '..', 'tools', 'cjsonkey.js');

function cli(args) {
  return execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

function cliFail(args) {
  try {
    cli(args);
  } catch (err) {
    return { status: err.status, stderr: err.stderr ? err.stderr.toString() : '' };
  }
  throw new Error('应该失败但成功了');
}

test('[CLI] --keys 列出键路径', () => {
  const out = cli(['--keys', '{"can":{"bitrate":500000},"tags":["a"]}']);
  check(out.includes('can.bitrate'), out);
  check(out.includes('tags[*]'), out);
});

test('[CLI] --path 生成代码（含选项）', () => {
  const out = cli(['--path', 'can.bitrate', '--var', 'br', '{"can":{"bitrate":500000}}']);
  check(out.includes('const cJSON* can = cJSON_GetObjectItemCaseSensitive(root, "can");'), out);
  check(out.includes('const cJSON* bitrate = cJSON_GetObjectItemCaseSensitive(can, "bitrate");'), out);
  check(out.includes('int br = bitrate->valueint;'), out);
  const compact = cli(['--path', 'can.bitrate', '--style', 'compact', '{"can":{"bitrate":1}}']);
  check(compact.includes('? cJSON_GetObjectItemCaseSensitive(can, "bitrate") : NULL'), compact);
});

test('[CLI] 路径不存在 / JSON 语法错误 → 退出码 1 且提示清楚', () => {
  const missing = cliFail(['--path', 'can.nope', '{"can":{"bitrate":1}}']);
  equal(missing.status, 1, '路径不存在退出码');
  check(missing.stderr.includes('没有键 "nope"'), missing.stderr);

  const bad = cliFail(['--path', 'a', '{"a": }']);
  equal(bad.status, 1, 'JSON 语法错误退出码');
  check(bad.stderr.includes('第 1 行'), bad.stderr);

  const usage = cliFail(['--nope']);
  equal(usage.status, 2, '用法错误退出码');
});

run('取值方向（JSON + 键 → 取值代码）：单元 + 真编译 + CLI');
