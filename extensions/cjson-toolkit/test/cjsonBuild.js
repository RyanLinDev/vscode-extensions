'use strict';

/**
 * 真 gcc + 真 cJSON 的构建/运行夹具：roundtrip.js（生成方向）与 accessor.js（取值方向）共用。
 *
 * 抽出来的原因：两处都要「把生成的 C 代码和 cJSON.c 一起用 -Wall -Wextra -Werror 编过、跑起来、
 * 读它的输出」。这段样板抄两遍，迟早两边编出来的东西不一样，而"生成的代码到底能不能编"是这个
 * 项目唯一说得清的证明。
 *
 * 注意：构建目录放在系统临时目录（ASCII 路径）而不是工程目录里 —— 本工程路径含中文，
 * MinGW 的 gcc 在非 ASCII 路径上读文件不保险。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CJSON_SRC_DIR = path.join(__dirname, 'cjson');
const BUILD_DIR = process.env.JSON2CJSON_BUILD || path.join(os.tmpdir(), 'json2cjson-build');
const GCC = process.env.GCC || 'gcc';
const CFLAGS = ['-std=c99', '-Wall', '-Wextra', '-Werror'];

function prepareBuildDir() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  for (const name of ['cJSON.c', 'cJSON.h']) {
    const from = path.join(CJSON_SRC_DIR, name);
    if (!fs.existsSync(from)) {
      throw new Error(`缺少 ${from}（往返/取值测试需要真实 cJSON 源码）`);
    }
    fs.copyFileSync(from, path.join(BUILD_DIR, name));
  }
}

/** cJSON.c 只编一次，后面每个样本只编自己那点代码 */
function buildCjsonObject() {
  const objectFile = path.join(BUILD_DIR, 'cJSON.o');
  if (!fs.existsSync(objectFile)) {
    execFileSync(GCC, ['-c', '-O0', '-std=c99', '-Wall', path.join(BUILD_DIR, 'cJSON.c'), '-o', objectFile], {
      stdio: 'pipe',
    });
  }
  return objectFile;
}

/** 公共头：stdbool.h 不能少（bool 字面量与 cJSON_IsTrue 的返回值都用它） */
function headers() {
  return ['#include <stdio.h>', '#include <stdlib.h>', '#include <stdbool.h>', '#include "cJSON.h"', ''].join('\n');
}

function compileAndRun(sourceFile, exeFile, cjsonObject) {
  execFileSync(GCC, [...CFLAGS, '-I', BUILD_DIR, sourceFile, cjsonObject, '-o', exeFile, '-lm'], { stdio: 'pipe' });
  return execFileSync(exeFile, [], { encoding: 'utf8' });
}

/** 只编译不链接（用来验证"这段代码能不能过 -Werror"） */
function compileOnly(sourceFile, cjsonObject) {
  execFileSync(GCC, [...CFLAGS, '-c', '-I', BUILD_DIR, sourceFile, '-o', `${sourceFile}.o`], { stdio: 'pipe' });
}

/** 把一段源码写进构建目录并只编译（不链接），返回源文件路径 */
function compileOnlySource(tag, source) {
  const file = path.join(BUILD_DIR, `compile_${safeTag(tag)}.c`);
  fs.writeFileSync(file, source, 'utf8');
  execFileSync(GCC, [...CFLAGS, '-c', '-I', BUILD_DIR, file, '-o', `${file}.o`], { stdio: 'pipe' });
  return file;
}

/** 文件名安全化（样本名里有中文和空格） */
function safeTag(text) {
  return text.replace(/[^A-Za-z0-9]/g, '_').slice(0, 60);
}

module.exports = {
  CJSON_SRC_DIR,
  BUILD_DIR,
  GCC,
  CFLAGS,
  prepareBuildDir,
  buildCjsonObject,
  headers,
  compileAndRun,
  compileOnly,
  compileOnlySource,
  safeTag,
};
