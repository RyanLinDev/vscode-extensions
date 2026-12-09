#!/usr/bin/env node
'use strict';

/**
 * 命令行版：把一段 JSON 字符串直接变成 cJSON 的 C 代码。
 *
 *   node tools/json2cjson.js '{"a":1}'
 *   node tools/json2cjson.js @payload.json --func build_payload
 *   cat payload.json | node tools/json2cjson.js --root req --ascii
 *
 * 退出码：0 成功 / 1 JSON 有语法错误 / 2 用法或环境问题
 */

const fs = require('fs');
const path = require('path');

let generator;
try {
  generator = require(path.join(__dirname, '..', 'out', 'generator.js'));
} catch (err) {
  console.error('找不到 out/generator.js，请先在扩展目录执行：npm run compile');
  process.exit(2);
}

const USAGE = `
JSON → cJSON 代码生成器（命令行版）

用法:
  node tools/json2cjson.js <JSON字符串|@文件名> [选项]
  node tools/json2cjson.js -f <文件> [选项]
  cat payload.json | node tools/json2cjson.js [选项]

选项:
  -f, --file <文件>    从文件读取 JSON
      --check          只校验 JSON 是否合法，不输出代码
      --root <名字>    根变量名（默认 root）
      --indent <n|tab> 缩进：空格数或 tab（默认 4）
      --func [名字]    包成函数壳（默认名 json_build）
      --nullcheck      函数壳内插入空指针检查
      --delete         末尾生成 cJSON_Delete(root);（--func 下不生成，函数应返回对象）
      --left           指针写成 cJSON *x（默认 cJSON* x）
      --truefalse      用 cJSON_AddTrueToObject / cJSON_AddFalseToObject
      --ascii          中文等非 ASCII 转成 \\xNN
      --strict         关闭宽松模式（不允许注释/尾逗号/单引号/不带引号的键）
  -h, --help           显示本帮助

示例:
  node tools/json2cjson.js '{"device":"lcd","stream":true,"tags":["a","b"]}'
`;

function parseArgs(argv) {
  const options = {};
  const parseOptions = {};
  let input;
  let file;
  let check = false;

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
      case '-f':
      case '--file':
        file = next();
        break;
      case '--check':
        check = true;
        break;
      case '--root':
        options.rootVar = next();
        break;
      case '--indent': {
        const value = next();
        options.indent = value === 'tab' ? '\t' : ' '.repeat(Math.max(0, Number(value) || 4));
        break;
      }
      case '--func': {
        options.wrapInFunction = true;
        const maybeName = argv[i + 1];
        if (maybeName !== undefined && !maybeName.startsWith('-')) {
          options.functionName = maybeName;
          i++;
        }
        break;
      }
      case '--nullcheck':
        options.includeNullCheck = true;
        break;
      case '--delete':
        options.includeDelete = true;
        break;
      case '--left':
        options.pointerStyle = 'left';
        break;
      case '--truefalse':
        options.boolStyle = 'truefalse';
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
  return { options, parseOptions, input, file, check };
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
  throw new Error('没有输入：请在参数里给 JSON 字符串、用 -f 指定文件，或通过管道传入');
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

  if (args.options.includeDelete && args.options.wrapInFunction) {
    delete args.options.includeDelete; // 函数要返回对象，删了就等着踩野指针
  }

  const result = generator.jsonToCjson(text, args.options, args.parseOptions);

  for (const warning of result.warnings) {
    console.error(`⚠ ${warning}`);
  }

  if (args.check) {
    console.log('OK');
    return;
  }
  process.stdout.write(result.code);
}

try {
  main();
} catch (err) {
  if (err instanceof generator.JsonSyntaxError) {
    console.error(`JSON 语法错误：${err.message}`);
    process.exit(1);
  }
  console.error(`生成失败：${err && err.message ? err.message : err}`);
  process.exit(2);
}
