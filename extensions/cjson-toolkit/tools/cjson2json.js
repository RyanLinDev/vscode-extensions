#!/usr/bin/env node
'use strict';

/**
 * 命令行版「反方向」：把 cJSON 的 C 代码变回 JSON。
 *
 *   node tools/cjson2json.js main.c
 *   node tools/cjson2json.js @esp_http_client.c --compact
 *   cat llm.c | node tools/cjson2json.js --logs
 *   node tools/cjson2json.js --check main.c     # 只问"找没找到根"，退出码 0/1
 *
 * 退出码：0 成功 / 1 没找到 JSON 根 / 2 用法或环境问题
 */

const fs = require('fs');
const path = require('path');

let reader;
try {
  reader = require(path.join(__dirname, '..', 'out', 'cjsonReader.js'));
} catch (err) {
  console.error('找不到 out/cjsonReader.js，请先在扩展目录执行：npm run compile');
  process.exit(2);
}

const USAGE = `
cJSON C 代码 → JSON（命令行版）

用法:
  node tools/cjson2json.js <C文件 | @C文件 | C代码字符串> [选项]
  cat main.c | node tools/cjson2json.js [选项]

选项:
      --indent <n>   缩进空格数（默认 2）
      --compact      压成一行
      --logs         把解析提示（识别不了的东西）打到 stderr
      --check        只报告找到几个 JSON 根，不打印 JSON
  -h, --help         显示本帮助

说明:
  顶层变量名用 root / json / out / payload / msg / j / doc / object / response，
  或者把变量交给 cJSON_Print / cJSON_Delete，才会被当成 JSON 根。
`;

function parseArgs(argv) {
  const opts = { indent: 2, compact: false, logs: false, check: false, input: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '-h':
      case '--help':
        console.log(USAGE.trim());
        process.exit(0);
        break;
      case '--indent':
        opts.indent = Math.max(0, Number(argv[++i]) || 2);
        break;
      case '--compact':
        opts.compact = true;
        break;
      case '--logs':
        opts.logs = true;
        break;
      case '--check':
        opts.check = true;
        break;
      default:
        if (arg.startsWith('-') && arg !== '-') {
          console.error(`参数错误：未知选项 ${arg}`);
          console.error(USAGE.trim());
          process.exit(2);
        }
        opts.input = arg;
    }
  }
  return opts;
}

function readInput(input) {
  if (input === undefined) {
    if (!process.stdin.isTTY) {
      return fs.readFileSync(0, 'utf8');
    }
    console.error('没有输入：给一个文件、一段 C 代码，或通过管道传入。');
    console.error(USAGE.trim());
    process.exit(2);
  }
  const asFile = input.startsWith('@') ? input.slice(1) : input;
  if (input.startsWith('@') || fs.existsSync(asFile)) {
    return fs.readFileSync(asFile, 'utf8');
  }
  return input; // 当成直接传入的 C 代码字符串
}

const opts = parseArgs(process.argv.slice(2));
const code = readInput(opts.input);
const result = reader.convertCjson(code);
const roots = result.roots.map((root) => reader.nodeToPrettyJsonString(root, opts.indent));

if (opts.logs || !roots.length) {
  for (const line of result.logs) {
    console.error(`⚠ ${line}`);
  }
}

if (opts.check) {
  if (roots.length === 0) {
    console.error('✗ 没找到 JSON 根');
    process.exit(1);
  }
  console.error(`✓ 找到 ${roots.length} 个 JSON 根`);
  process.exit(0);
}

if (roots.length === 0) {
  console.error('✗ 没找到 JSON 根。顶层变量名试试 root / json / out / payload / msg，或用 cJSON_Print 打印它。');
  process.exit(1);
}

if (roots.length > 1) {
  console.error(`⚠ 检测到 ${roots.length} 个根，按顺序依次输出`);
}

for (const text of roots) {
  const out = opts.compact ? JSON.stringify(JSON.parse(text)) : text;
  process.stdout.write(out + '\n');
}
