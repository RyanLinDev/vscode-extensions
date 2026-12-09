'use strict';

/**
 * 往返验证 —— 本项目唯一的"真"证明：
 *   1. 用生成器把样本 JSON 变成 C 代码；
 *   2. 把这段 C 代码和真实 cJSON 一起交给 gcc 编译（-Wall -Wextra -Werror，生成的代码不许有警告）；
 *   3. 跑起来让 cJSON 打印 JSON，和原始输入逐键逐值比对（键顺序也要一致）。
 *
 * 只有能编过、能跑出同样 JSON 的生成结果才算数。
 *
 * 注意：临时构建目录放在系统临时目录（ASCII 路径）而不是工程目录里
 * —— 本工程路径含中文，MinGW 的 gcc 在非 ASCII 路径上读文件不保险。
 */

const fs = require('fs');
const path = require('path');
const { jsonToCjson } = require('../out/generator.js');
const { convertCjson, nodeToPrettyJsonString } = require('../out/cjsonReader.js');
const samples = require('./samples.js');
const { test, check, run } = require('./tape.js');

// 真 gcc + 真 cJSON 的构建夹具，与 accessor.js 共用（两边各抄一份迟早会编出不一样的东西）
const build = require('./cjsonBuild.js');
const { BUILD_DIR, prepareBuildDir, buildCjsonObject, headers, compileAndRun, safeTag } = build;

const PROFILES = [
  { label: '默认风格', options: {} },
  {
    label: '函数壳+左指针+2空格+AddTrueToObject',
    options: {
      wrapInFunction: true,
      functionName: 'build_report',
      includeNullCheck: true,
      pointerStyle: 'left',
      indent: '  ',
      boolStyle: 'truefalse',
    },
  },
  { label: '非ASCII转义', options: { escapeNonAscii: true } },
];

function printTail() {
  return [
    '    char *printed = cJSON_PrintUnformatted(root);',
    '    if (printed == NULL) { fprintf(stderr, "print failed\\n"); return 3; }',
    '    fputs(printed, stdout);',
    '    cJSON_free(printed);',
    '    cJSON_Delete(root);',
    '    return 0;',
    '}',
  ].join('\n');
}

/**
 * 只编译不运行。
 *   mode = 'function' → 生成的代码本身就是函数定义，直接放文件作用域
 *   mode = 'body'     → 生成的代码是语句，塞进 void f(void) 里
 */
function compileOnly(name, code, mode, rootName) {
  const body =
    mode === 'function'
      ? `${headers()}\n${code}\n`
      : `${headers()}\nvoid f(void)\n{\n${code}\n    (void)${rootName};\n}\n`;
  build.compileOnlySource(name, body);
}

function numberEqual(a, b, tolerance) {
  if (a === b) {
    return true;
  }
  const diff = Math.abs(a - b);
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return scale === 0 ? diff < tolerance : diff / scale < tolerance;
}

function compare(actual, expected, where, problems, tolerance) {
  if (typeof actual !== typeof expected) {
    problems.push(`${where}: 类型不同（实际 ${typeof actual}，期望 ${typeof expected}）`);
    return;
  }
  if (typeof actual === 'number') {
    if (!numberEqual(actual, expected, tolerance)) {
      problems.push(`${where}: 数字不同（实际 ${actual}，期望 ${expected}）`);
    }
    return;
  }
  if (Array.isArray(actual)) {
    if (!Array.isArray(expected) || actual.length !== expected.length) {
      problems.push(`${where}: 数组长度不同（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
      return;
    }
    actual.forEach((item, index) => compare(item, expected[index], `${where}[${index}]`, problems, tolerance));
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
      compare(actual[key], expected[key], `${where}.${key}`, problems, tolerance);
    }
    return;
  }
  if (actual !== expected) {
    problems.push(`${where}: 值不同（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
  }
}

prepareBuildDir();
const cjsonObject = buildCjsonObject();

for (const sample of samples) {
  for (const profile of PROFILES) {
    test(`[双向] ${sample.name} × ${profile.label}`, () => {
      const options = { ...profile.options, ...(sample.options || {}) };
      const { code, warnings } = jsonToCjson(sample.json, options);

      if (sample.warnings !== undefined) {
        check(
          warnings.length === sample.warnings,
          `期望 ${sample.warnings} 条提醒，实际 ${warnings.length} 条：${warnings.join(' | ')}`,
        );
      }

      const expected = sample.expected !== undefined ? sample.expected : JSON.parse(sample.json);
      const tag = safeTag(`${sample.name}_${profile.label}`);
      const sourceFile = path.join(BUILD_DIR, `${tag}.c`);
      const exeFile = path.join(BUILD_DIR, `${tag}.exe`);

      const mainBody = options.wrapInFunction
        ? [
            'int main(void)',
            '{',
            `    cJSON *root = ${options.functionName}();`,
            '    if (root == NULL) { fprintf(stderr, "builder returned NULL\\n"); return 2; }',
            printTail(),
          ].join('\n')
        : ['int main(void)', '{', code, printTail()].join('\n');

      const source = `${headers()}\n${options.wrapInFunction ? `${code}\n` : ''}${mainBody}\n`;
      fs.writeFileSync(sourceFile, source, 'utf8');

      let printed;
      try {
        printed = compileAndRun(sourceFile, exeFile, cjsonObject);
      } catch (err) {
        const detail = err.stderr ? err.stderr.toString() : String(err);
        throw new Error(`编译/运行失败：\n${detail}\n--- 生成的代码 ---\n${code}`);
      }

      let actual;
      try {
        actual = JSON.parse(printed);
      } catch (err) {
        throw new Error(`cJSON 打印结果不是合法 JSON：${printed}`);
      }

      const problems = [];
      compare(actual, expected, '$', problems, sample.tolerance || 1e-12);
      check(problems.length === 0, `往返比对失败：\n      ${problems.join('\n      ')}\n--- 生成的代码 ---\n${code}`);

      // 反向：把刚生成的 C 代码交给 C → JSON 那半边解析回来，两边必须一致。
      // 这一步同时把两个方向的实现对上了（我生成的写法，反解器必须认）。
      const parsed = convertCjson(code);
      const parsedTexts = parsed.roots.map((root) => nodeToPrettyJsonString(root));
      check(
        parsedTexts.length === 1,
        `反向解析应得到 1 个根，实际 ${parsedTexts.length} 个：${parsedTexts.join(' | ')}\n--- 生成的代码 ---\n${code}`,
      );
      const backProblems = [];
      compare(JSON.parse(parsedTexts[0]), expected, '$反向', backProblems, sample.tolerance || 1e-12);
      check(
        backProblems.length === 0,
        `反向解析与原始 JSON 不一致：\n      ${backProblems.join('\n      ')}\n--- 生成的代码 ---\n${code}`,
      );
    });
  }
}

test('[结构] 自定义根变量 + 末尾 Delete', () => {
  const { code } = jsonToCjson('{"a":1,"b":{"c":[1,2]}}', {
    rootVar: 'req',
    includeDelete: true,
    includeNullCheck: false,
    wrapInFunction: false,
  });
  check(code.includes('cJSON* req = cJSON_CreateObject();'), `根变量名未生效：\n${code}`);
  check(code.includes('cJSON_Delete(req);'), `Delete 未生成：\n${code}`);
  compileOnly('delete_variant', code, 'body', 'req');
});

test('[结构] Tab 缩进 + 深嵌套', () => {
  const { code } = jsonToCjson('{"a":{"b":{"c":{"d":{"e":[{"f":1}]}}}}}', { indent: '\t', includeNullCheck: false });
  check(code.includes('\t\tcJSON* '), `Tab 缩进未生效：\n${code}`);
  compileOnly('tab_deep', code, 'body', 'root');
});

test('[结构] 非 ASCII 转义 + 函数壳', () => {
  const { code } = jsonToCjson('{"温度":"阴天 26℃","emoji":"😀"}', {
    escapeNonAscii: true,
    wrapInFunction: true,
    functionName: 'build_weather',
    includeNullCheck: true,
  });
  check(!/[\u4e00-\u9fa5]/.test(code), `仍残留中文：\n${code}`);
  compileOnly('ascii_func', code, 'function');
});

test('[结构] 空对象（不能有未使用变量告警）', () => {
  const { code } = jsonToCjson('{}', { wrapInFunction: true, functionName: 'build_empty' });
  compileOnly('empty_root', code, 'function');
});

run('双向验证（真 gcc + 真 cJSON 往返 + 反向解析）');
