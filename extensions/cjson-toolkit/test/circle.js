'use strict';

/**
 * 双向闭环验证（CLI → CLI，跨进程）：
 *
 *   JSON 文本 --json2cjson.js--> C 代码 --cjson2json.js--> JSON 文本
 *
 * roundtrip.js 验的是"生成器 + 真实 cJSON 编译器"，模块内直接调函数；
 * 这里走的是两个真的命令行进程，验的是**两个方向拼起来还咬得住**
 * —— 合并插件最容易在这里漏：两半各自有测试，但没人验过它们对接。
 *
 * 重点覆盖生成器会写、反解器必须能读回来的那些"怪输出"：
 *   \xNN 贪婪断开（"\x01" "A"）、--ascii 的 UTF-8 字节转义、函数壳、根是数组/标量。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, check, run } = require('./tape.js');

const ROOT = path.join(__dirname, '..');
const GEN = path.join(ROOT, 'tools', 'json2cjson.js');
const READ = path.join(ROOT, 'tools', 'cjson2json.js');
const BUILD = process.env.CJSON_TOOLKIT_BUILD || path.join(os.tmpdir(), 'cjson-circle');

const CASES = [
  { name: '标量 + 嵌套 + 数组', json: '{"device":"lcd-dashboard","online":true,"temp":26.5,"nil":null,"tags":["a","b"],"can":{"bitrate":500000,"node_id":2}}' },
  { name: '中文键值 + emoji', json: '{"温度":25,"备注":"阴天\\n26℃ 半角/全角","emoji":"😀"}' },
  { name: '控制字符（\\xNN 必须断开字面量）', json: '{"ctrl":"\\u0001A\\u001fB","del":"\\u007f End"}' },
  { name: '中文走 --ascii（UTF-8 字节转义）', json: '{"温度":25,"城市":"成都"}', args: ['--ascii'] },
  { name: '函数壳（--func）', json: '{"a":1,"b":{"c":2}}', args: ['--func', 'build_payload'] },
  { name: '缩进 Tab', json: '{"a":{"b":{"c":1}}}', args: ['--indent', 'tab'] },
  { name: '根是数组', json: '[1,"two",true,null,{"k":"v"},[1,2]]' },
  { name: '根是标量字符串', json: '"just a string"' },
  { name: '空容器 + 空键名', json: '{"obj":{},"arr":[],"":"空键名的值"}' },
  { name: 'bool 走 AddTrueToObject', json: '{"ok":true,"no":false}', args: ['--truefalse'] },
  { name: '数字保原文（指数 / 小数）', json: '{"e":1e3,"f":0.1,"neg":-3.5,"int32":2147483647}' },
];

function numberEqual(a, b, tolerance) {
  if (a === b) {
    return true;
  }
  const diff = Math.abs(a - b);
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return scale === 0 ? diff < tolerance : diff / scale < tolerance;
}

function compare(actual, expected, where, problems) {
  if (typeof actual !== typeof expected) {
    problems.push(`${where}: 类型不同（实际 ${typeof actual}，期望 ${typeof expected}）`);
    return;
  }
  if (typeof actual === 'number') {
    if (!numberEqual(actual, expected, 1e-9)) {
      problems.push(`${where}: 数字不同（实际 ${actual}，期望 ${expected}）`);
    }
    return;
  }
  if (Array.isArray(actual)) {
    if (!Array.isArray(expected) || actual.length !== expected.length) {
      problems.push(`${where}: 数组不同（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
      return;
    }
    actual.forEach((item, index) => compare(item, expected[index], `${where}[${index}]`, problems));
    return;
  }
  if (actual !== null && typeof actual === 'object') {
    const actualKeys = Object.keys(actual);
    const expectedKeys = Object.keys(expected || {});
    if (actualKeys.join('\u0000') !== expectedKeys.join('\u0000')) {
      problems.push(`${where}: 键或键顺序不同（实际 [${actualKeys}]，期望 [${expectedKeys}]）`);
      return;
    }
    for (const key of actualKeys) {
      compare(actual[key], expected[key], `${where}.${key}`, problems);
    }
    return;
  }
  if (actual !== expected) {
    problems.push(`${where}: 值不同（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
  }
}

fs.mkdirSync(BUILD, { recursive: true });

for (const item of CASES) {
  test(`[闭环] ${item.name}`, () => {
    const cCode = execFileSync(process.execPath, [GEN, item.json, ...(item.args || [])], { encoding: 'utf8' });
    check(cCode.includes('cJSON'), `生成器没输出 cJSON 代码：\n${cCode}`);

    const cFile = path.join(BUILD, `${item.name.replace(/[^A-Za-z0-9]/g, '_').slice(0, 40)}.c`);
    fs.writeFileSync(cFile, cCode, 'utf8');

    const backText = execFileSync(process.execPath, [READ, cFile, '--compact'], { encoding: 'utf8' });
    let back;
    try {
      back = JSON.parse(backText);
    } catch (err) {
      throw new Error(`反解结果不是合法 JSON：${JSON.stringify(backText)}\n--- 生成的 C 代码 ---\n${cCode}`);
    }

    const problems = [];
    compare(back, JSON.parse(item.json), '$', problems);
    check(problems.length === 0, `双向闭环对不上：\n      ${problems.join('\n      ')}\n--- 生成的 C 代码 ---\n${cCode}`);
  });
}

test('[闭环] 反解器不该把生成器的怪输出吃成乱码', () => {
  const cCode = execFileSync(process.execPath, [GEN, '{"备注":"阴天 26℃"}', '--ascii'], { encoding: 'utf8' });
  const cFile = path.join(BUILD, 'ascii_probe.c');
  fs.writeFileSync(cFile, cCode, 'utf8');
  const back = JSON.parse(execFileSync(process.execPath, [READ, cFile, '--compact'], { encoding: 'utf8' }));
  check(back['备注'] === '阴天 26℃', `--ascii 输出没被正确解码：${JSON.stringify(back)}`);
  check(!/xe4|xb8|\\x/.test(back['备注']), `出现了未解码的转义残渣：${back['备注']}`);
});

run('双向闭环（CLI → CLI，跨进程）');
