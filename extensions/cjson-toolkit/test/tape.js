'use strict';

/** 极简测试夹具：test() 注册，run() 顺序执行并汇总结果 */
const tests = [];
let failed = 0;
let passed = 0;

function test(name, fn) {
  tests.push({ name, fn });
}

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function equal(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}\n      期望: ${JSON.stringify(expected)}\n      实际: ${JSON.stringify(actual)}`);
  }
}

async function run(label) {
  console.log(`\n=== ${label} ===`);
  for (const item of tests) {
    try {
      await item.fn();
      passed++;
      console.log(`  ✓ ${item.name}`);
    } catch (err) {
      failed++;
      console.log(`  ✗ ${item.name}`);
      console.log(`      ${err && err.message ? err.message : err}`);
    }
  }
  console.log(`  ${passed} 通过, ${failed} 失败`);
  process.exitCode = failed > 0 ? 1 : 0;
}

module.exports = { test, check, equal, run };
