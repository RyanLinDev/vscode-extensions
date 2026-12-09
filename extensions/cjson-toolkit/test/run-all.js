'use strict';

/** 顺序跑完所有测试文件，任一失败整体退出码非 0 */

const path = require('path');
const { execFileSync } = require('child_process');

const files = ['unit.js', 'manifest.js', 'cjson2json.js', 'extension-host.js', 'accessor.js', 'panel-dom.js', 'roundtrip.js', 'circle.js'];
let failed = 0;

for (const file of files) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, file)], { encoding: 'utf8', stdio: 'pipe' });
    process.stdout.write(out);
  } catch (err) {
    if (err.stdout) {
      process.stdout.write(err.stdout.toString());
    }
    if (err.stderr) {
      process.stderr.write(err.stderr.toString());
    }
    failed++;
  }
}

console.log(failed === 0 ? '\n全部测试通过 ✅' : `\n有 ${failed} 个测试文件失败 ❌`);
process.exit(failed === 0 ? 0 : 1);
