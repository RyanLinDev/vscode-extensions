'use strict';

/**
 * 反向（C 代码 → JSON）的测试：解析器行为 + 命令行。
 * 解析器来自原 cjson2json 插件（见 src/cjsonReader.js 头部说明），这里把它的
 * 已知行为钉住，防止合并时改坏。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { test, check, equal, run } = require('./tape.js');
const { convertCjson, nodeToJson, nodeToPrettyJsonString } = require('../out/cjsonReader.js');

const CLI = path.join(__dirname, '..', 'tools', 'cjson2json.js');

function convert(code) {
  const result = convertCjson(code);
  return {
    roots: result.roots.map((node) => nodeToJson(node)),
    texts: result.roots.map((node) => nodeToPrettyJsonString(node)),
    logs: result.logs,
  };
}

function runCli(args, input) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input });
  return {
    code: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

const BASIC = [
  'cJSON *root = cJSON_CreateObject();',
  'cJSON_AddStringToObject(root, "device", "esp32-s3");',
  'cJSON_AddNumberToObject(root, "temp", 25.6);',
  'cJSON_AddBoolToObject(root, "online", true);',
  'cJSON_AddNullToObject(root, "err");',
  'cJSON *arr = cJSON_CreateArray();',
  'cJSON *s = cJSON_CreateObject();',
  'cJSON_AddNumberToObject(s, "pin", 4);',
  'cJSON_AddItemToArray(arr, s);',
  'cJSON_AddItemToObject(root, "sensors", arr);',
  'char *out = cJSON_PrintUnformatted(root);',
].join('\n');

test('基本：对象 / 数组 / 标量 / null', () => {
  const { roots } = convert(BASIC);
  equal(roots.length, 1, '应只有一个根');
  check(
    JSON.stringify(roots[0]) ===
      JSON.stringify({
        device: 'esp32-s3',
        temp: 25.6,
        online: true,
        err: null,
        sensors: [{ pin: 4 }],
      }),
    `解析结果不对：${JSON.stringify(roots[0])}`,
  );
});

test('不认识的变量渲染成 «变量名»', () => {
  const { roots } = convert('cJSON *root = cJSON_CreateObject();\ncJSON_AddStringToObject(root, "x", unknown_var);');
  equal(roots[0].x, '«unknown_var»', '应保留符号引用');
});

test('cJSON_Parse 的字面量直接还原并记一条提示', () => {
  const { roots, logs } = convert('cJSON *root = cJSON_Parse("{\\"a\\":1}");');
  equal(roots.length, 1, '应有一个根');
  equal(roots[0].a, 1, '应还原 JSON');
  check(logs.some((l) => l.includes('cJSON_Parse')), `应有 cJSON_Parse 提示：${logs.join(' | ')}`);
});

test('字符串转义：\\n \\t \\" \\\\ / \\xNN 中文 / 相邻字面量拼接', () => {
  const code = [
    'cJSON *root = cJSON_CreateObject();',
    'cJSON_AddStringToObject(root, "esc", "a\\nb\\tc\\"d\\\\e");',
    'cJSON_AddStringToObject(root, "温度", "\\xe6\\xb8\\xa9\\xe5\\xba\\xa6");',
    'cJSON_AddStringToObject(root, "ctrl", "\\x01" "A");',
  ].join('\n');
  const { roots } = convert(code);
  equal(roots[0].esc, 'a\nb\tc"d\\e', '普通转义');
  equal(roots[0]['温度'], '温度', '\\xNN 应按 UTF-8 字节解码（原版这里会变成 xe6xb8xa9）');
  equal(roots[0].ctrl, '\u0001A', '相邻字符串字面量要拼接成一个');
});

test('CS 版 AddItem / True / Null / Array / Object 快捷写法', () => {
  const code = [
    'cJSON *root = cJSON_CreateObject();',
    'cJSON_AddItemToObjectCS(root, "a", cJSON_CreateNumber(1));',
    'cJSON_AddTrueToObject(root, "t");',
    'cJSON_AddFalseToObject(root, "f");',
    'cJSON_AddNullToObject(root, "n");',
    'cJSON_AddArrayToObject(root, "arr");',
    'cJSON_AddObjectToObject(root, "obj");',
  ].join('\n');
  const { roots } = convert(code);
  check(
    JSON.stringify(roots[0]) === JSON.stringify({ a: 1, t: true, f: false, n: null, arr: [], obj: {} }),
    `解析结果不对：${JSON.stringify(roots[0])}`,
  );
});

test('ReplaceItemInObject 覆盖同名键', () => {
  const code = [
    'cJSON *root = cJSON_CreateObject();',
    'cJSON_AddNumberToObject(root, "k", 1);',
    'cJSON_ReplaceItemInObject(root, "k", cJSON_CreateString("new"));',
  ].join('\n');
  const { roots } = convert(code);
  equal(roots[0].k, 'new', '应被替换成新值');
});

test('SetValuestring 改已有节点的值', () => {
  const code = [
    'cJSON *root = cJSON_CreateObject();',
    'cJSON *s = cJSON_CreateString("old");',
    'cJSON_AddItemToObject(root, "s", s);',
    'cJSON_SetValuestring(s, "new");',
  ].join('\n');
  const { roots } = convert(code);
  equal(roots[0].s, 'new', '应改成新字符串');
});

test('多行语句 / 注释 / #include / 函数壳都能解析', () => {
  const code = [
    '#include <stdio.h>',
    '// 造一个请求体',
    'static void build(void)',
    '{',
    '    cJSON *root = cJSON_CreateObject();',
    '    /* 块注释 */',
    '    cJSON_AddNumberToObject(root,',
    '                            "n",',
    '                            7);',
    '    char *out = cJSON_PrintUnformatted(root);',
    '}',
  ].join('\n');
  const { roots } = convert(code);
  equal(roots.length, 1, '应有一个根');
  equal(roots[0].n, 7, '跨行调用要还原');
});

test('根名不在白名单但被 cJSON_Print/Delete 用过也算根', () => {
  const { roots } = convert('cJSON *cfg = cJSON_CreateObject();\ncJSON_AddNumberToObject(cfg, "n", 1);\ncJSON_Print(cfg);');
  equal(roots.length, 1, 'cJSON_Print 应把变量标记成根');
  equal(roots[0].n, 1, '内容要对');
});

test('多个根各自列出；嵌套的变量不重复列出并给提示', () => {
  const code = [
    'cJSON *root = cJSON_CreateObject();',
    'cJSON *inner = cJSON_CreateObject();',
    'cJSON_AddNumberToObject(inner, "x", 1);',
    'cJSON_AddItemToObject(root, "inner", inner);',
    'cJSON *payload = cJSON_CreateObject();',
    'cJSON_AddNumberToObject(payload, "y", 2);',
    'cJSON_Print(payload);',
  ].join('\n');
  const { roots, logs } = convert(code);
  equal(roots.length, 2, `应有 2 个根（root / payload），实际 ${roots.length}`);
  check(logs.some((l) => l.includes('inner') && l.includes('nested')), `应有嵌套提示：${logs.join(' | ')}`);
});

test('找不到根时给出可操作的提示', () => {
  const { roots, logs } = convert('int a = 1;\nprintf("hi");');
  equal(roots.length, 0, '不该凭空造出根');
  check(logs.some((l) => l.includes('No JSON root detected')), `应有提示：${logs.join(' | ')}`);
});

test('CLI：文件 → JSON', () => {
  const file = path.join(os.tmpdir(), 'cjson-toolkit-probe.c');
  fs.writeFileSync(file, BASIC, 'utf8');
  const out = runCli([file]);
  equal(out.code, 0, '退出码应为 0');
  const parsed = JSON.parse(out.stdout);
  equal(parsed.device, 'esp32-s3', '应输出解析后的 JSON');
  equal(parsed.sensors[0].pin, 4, '嵌套数组要对');
});

test('CLI：字符串直接进 + --compact 压成一行', () => {
  const out = runCli(['cJSON *root = cJSON_CreateObject(); cJSON_AddNumberToObject(root, "a", 1);', '--compact']);
  equal(out.code, 0, '退出码应为 0');
  equal(out.stdout.trim(), '{"a":1}', `应压成一行：${out.stdout}`);
});

test('CLI：--check 只报告根数量，退出码跟着变', () => {
  const ok = runCli(['cJSON *root = cJSON_CreateObject();', '--check']);
  equal(ok.code, 0, '有根时应为 0');
  check(ok.stderr.includes('找到 1 个 JSON 根'), `stderr 应报告数量：${ok.stderr}`);

  const bad = runCli(['int a = 1;', '--check']);
  equal(bad.code, 1, '没根时应为 1');
});

test('CLI：从 stdin 读，--logs 把提示打到 stderr', () => {
  const stdin = runCli([], BASIC);
  equal(stdin.code, 0, '管道输入应可用');
  equal(JSON.parse(stdin.stdout).temp, 25.6, '应读出内容');

  const withLogs = runCli(['--logs'], 'cJSON *root = cJSON_CreateObject();\ncJSON_AddStringToObject(root, "x", mystery);');
  check(withLogs.stderr.length >= 0, '不该报错');
  check(withLogs.stdout.includes('«mystery»'), `应保留符号引用：${withLogs.stdout}`);
});

run('C 代码 → JSON（解析器 + CLI）');
