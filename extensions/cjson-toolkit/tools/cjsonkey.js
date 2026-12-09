#!/usr/bin/env node
'use strict';

/**
 * 命令行版：给一段 JSON + 一个键路径，输出「把这个键取出来」的 C 代码。
 *
 *   node tools/cjsonkey.js --path can.bitrate '{"can":{"bitrate":500000}}'
 *   node tools/cjsonkey.js --path data.can.bitrate @reply.json --style compact
 *   node tools/cjsonkey.js --keys @reply.json            # 先看有哪些键可点
 *   cat reply.json | node tools/cjsonkey.js --keys
 *
 * 退出码：0 成功 / 1 输入或取值有问题 / 2 用法或环境问题
 */

const fs = require('fs');
const path = require('path');

let modules;
try {
  modules = {
    accessor: require(path.join(__dirname, '..', 'out', 'accessor.js')),
    parser: require(path.join(__dirname, '..', 'out', 'jsonParser.js')),
  };
} catch (err) {
  console.error('找不到 out/*.js，请先在扩展目录执行：npm run compile');
  process.exit(2);
}

const { generateAccessor, collectKeys, parsePath, AccessError } = modules.accessor;

const USAGE = `
JSON + 键 → cJSON 取值代码（命令行版）

用法:
  node tools/cjsonkey.js --path <键路径> <JSON字符串|@文件名> [选项]
  node tools/cjsonkey.js --keys <JSON字符串|@文件名>          # 列出可取的键路径
  cat reply.json | node tools/cjsonkey.js --path code

键路径写法:
  can.bitrate            嵌套对象
  tags[0] / tags[i]      数组元素（下标或变量都行）
  messages[*].content    [*] = 遍历每个元素（生成 cJSON_ArrayForEach 循环）
  ["a.b"]                键名里有点/方括号时用引号包起来
  （留空）                根节点本身

选项:
  -p, --path <路径>      要取的键路径（不填即根节点）
      --keys             只列出所有键路径（路径 + 类型 + 值预览）
  -f, --file <文件>      从文件读取 JSON
      --style <风格>     guard（默认，逐级判空）/ compact（紧凑链式）/ direct（一条到底不判空）
      --missing <做法>   guard 风格下缺失时：return（默认）/ goto / default（用默认值）
      --return <表达式>  缺失时 return 什么（默认 ESP_ERR_INVALID_ARG）
      --goto <标签>      缺失时 goto 的标签（默认 fail）
      --default <表达式> 缺失时用的默认值（默认按类型：NULL / 0 / false）
      --type <类型>      auto（默认）/ string / int / double / bool / null / object / array
      --var <名字>       取值结果变量名（默认按路径自动派生）
      --root <名字>      根变量名（默认 root）
      --indent <n|tab>   缩进：空格数或 tab（默认 4）
      --left             指针写成 cJSON *x（默认 cJSON* x）
      --no-array-size    数组类型不生成长度变量
      --case-insensitive 用 cJSON_GetObjectItem（默认 CaseSensitive）
      --ascii            键名里的中文转成 \\\\xNN
      --strict           关闭宽松模式（不允许注释/尾逗号/单引号/不带引号的键）
  -h, --help             显示本帮助

示例:
  node tools/cjsonkey.js --keys '{"can":{"bitrate":500000},"tags":["a","b"]}'
  node tools/cjsonkey.js --path tags[*] '{"tags":["a","b"]}' --var tag
`;

function parseArgs(argv) {
  const options = {};
  const parseOptions = {};
  let input;
  let file;
  let keysOnly = false;
  let pathValue;
  let sawPath = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error(`选项 ${arg} 缺少参数`);
      }
      return value;
    };
    switch (arg) {
      case '-h':
      case '--help':
        console.log(USAGE.trim());
        process.exit(0);
        break;
      case '-p':
      case '--path':
        pathValue = next();
        sawPath = true;
        break;
      case '--keys':
        keysOnly = true;
        break;
      case '-f':
      case '--file':
        file = next();
        break;
      case '--style':
        options.style = next();
        break;
      case '--missing':
        options.missing = next();
        break;
      case '--return':
        options.returnExpr = next();
        break;
      case '--goto':
        options.gotoLabel = next();
        break;
      case '--default':
        options.defaultExpr = next();
        break;
      case '--type':
        options.type = next();
        break;
      case '--var':
        options.varName = next();
        break;
      case '--root':
        options.rootVar = next();
        break;
      case '--indent': {
        const value = next();
        options.indent = value === 'tab' ? '\t' : ' '.repeat(Math.max(0, Number(value) || 4));
        break;
      }
      case '--left':
        options.pointerStyle = 'left';
        break;
      case '--no-array-size':
        options.arraySize = false;
        break;
      case '--case-insensitive':
        options.caseSensitive = false;
        break;
      case '--ascii':
        options.escapeNonAscii = true;
        break;
      case '--strict':
        parseOptions.lenient = false;
        break;
      default:
        if (arg.startsWith('-') && arg !== '-') {
          throw new Error(`未知选项 ${arg}`);
        }
        input = arg;
    }
  }
  return { options, parseOptions, input, file, keysOnly, pathValue, sawPath };
}

function readInput(input, file) {
  if (file !== undefined) {
    return fs.readFileSync(file, 'utf8');
  }
  if (input !== undefined) {
    return input.startsWith('@') ? fs.readFileSync(input.slice(1), 'utf8') : input;
  }
  if (!process.stdin.isTTY) {
    return fs.readFileSync(0, 'utf8');
  }
  throw new Error('没有输入：请在参数里给 JSON 字符串、用 -f / @文件名 指定文件，或通过管道传入');
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`参数错误：${err.message}`);
    console.error(USAGE.trim());
    process.exit(2);
  }

  let text;
  try {
    text = readInput(args.input, args.file);
  } catch (err) {
    console.error(`读取输入失败：${err.message}`);
    process.exit(2);
  }

  const root = modules.parser.parseJson(text, args.parseOptions);

  if (args.keysOnly) {
    for (const info of collectKeys(root)) {
      const pad = '  '.repeat(info.depth);
      const mark = info.loop ? '[*]' : '   ';
      console.log(`${pad}${mark} ${info.path === '' ? '（根节点本身）' : info.path}\t${info.kind}\t${info.preview}`);
    }
    return;
  }

  if (!args.sawPath) {
    // 没给 --path 也没给 --keys：提示一下怎么用，但不算错误
    console.error('提示：没有给 --path，按「根节点本身」生成。可用 --keys 先看看有哪些键。');
  }

  const result = generateAccessor(root, args.pathValue === undefined ? '' : args.pathValue, args.options);
  for (const warning of result.warnings) {
    console.error(`⚠ ${warning}`);
  }
  process.stdout.write(result.code);
}

try {
  main();
} catch (err) {
  if (err instanceof modules.parser.JsonSyntaxError) {
    console.error(`JSON 语法错误：${err.message}`);
    process.exit(1);
  }
  if (err instanceof AccessError || (err && err.name === 'AccessError')) {
    console.error(`取值失败：${err.message}`);
    process.exit(1);
  }
  console.error(`生成失败：${err && err.message ? err.message : err}`);
  process.exit(2);
}
