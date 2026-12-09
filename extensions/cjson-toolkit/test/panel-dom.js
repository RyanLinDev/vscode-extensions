'use strict';

/**
 * 面板 webview 脚本的「真 DOM」行为测试。
 *
 * 为什么单靠字符串断言不够：面板里那些可点的键名、过滤、复制按钮都是 webview 里的 DOM 事件，
 * 生成 HTML 的字符串断言全绿也可能按钮连了个寂寞。这里把面板 HTML 装进一个本地页面，
 * 用 headless Edge 打开、真的 dispatchEvent 点它，再把结果写进 <pre id="RESULT"> 读回来。
 *
 * 三个必须记住的坑（踩过）：
 *   1. 收消息要用 window.dispatchEvent(new MessageEvent('message', {data}))，同步生效；
 *      window.postMessage 是异步的，下一行读 DOM 读到的是旧状态，断言会全部"绿得莫名其妙"；
 *   2. 抓结果的正则必须锚在 <pre id="RESULT"> 上 —— dump 出来的 DOM 里也有脚本源码，
 *      里面写着同样的标记字符串，不锚定就会抓到脚本自己的文本；
 *   3. 面板脚本要在 CSP 下运行，预览页必须先把 CSP meta 去掉，再注入 acquireVsCodeApi 桩
 *      （桩要在面板脚本之前）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { renderAccessorHtml } = require('../out/accessorHtml.js');
const { DEFAULT_ACCESS_OPTIONS } = require('../out/accessor.js');
const { test, check, equal, run } = require('./tape.js');

const EDGE =
  process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const WORK_DIR = process.env.PANEL_DOM_DIR || path.join(os.tmpdir(), 'cjson-panel-dom');

// 这一层要真浏览器。机器上没有 Edge 就跳过（别让环境问题伪装成代码问题），
// 用 EDGE 环境变量可以指到别的 Chromium 内核浏览器上。
if (!fs.existsSync(EDGE)) {
  console.log(`\n=== 面板 webview 脚本的真 DOM 行为（headless Edge） ===\n  ⚠ 找不到浏览器：${EDGE}\n  跳过这一层（设 EDGE 环境变量可指定路径）\n`);
  process.exit(0);
}

const SAMPLE_JSON = '{"device":"lcd","can":{"bitrate":500000},"msgs":[{"role":"user"}]}';

const KEYS = [
  { path: 'device', kind: 'string', preview: '"lcd"', loop: false, depth: 0 },
  { path: 'can', kind: 'object', preview: '{1 个键}', loop: false, depth: 0 },
  { path: 'can.bitrate', kind: 'number', preview: '500000', loop: false, depth: 1 },
  { path: 'msgs[*].role', kind: 'string', preview: '"user"', loop: true, depth: 2 },
];

/** 面板脚本之前注入的 vscode 桩：记录发出去的消息与 setState */
const STUB = [
  '<script>',
  'window.__sent = [];',
  'window.__state = {};',
  'window.acquireVsCodeApi = function () {',
  '  return {',
  '    postMessage: function (m) { window.__sent.push(m); },',
  '    getState: function () { return window.__state; },',
  '    setState: function (s) { window.__state = s; }',
  '  };',
  '};',
  '</script>',
].join('\n');

/** 面板脚本之后注入的驱动脚本：喂消息、点按钮、把结果塞进 <pre id="RESULT"> */
const DRIVER = [
  '<script>',
  '(function () {',
  '  var out = [];',
  '  function feed(msg) { window.dispatchEvent(new MessageEvent("message", { data: msg })); }',
  '  function click(el) { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }',
  '  function type(el, value) {',
  '    el.value = value;',
  '    el.dispatchEvent(new Event("input", { bubbles: true }));',
  '  }',
  '  function rows() { return document.querySelectorAll("#keys .keyrow"); }',
  '  try {',
  '    feed({ command: "result", code: "int x = 1;\\n", html: "<span class=\\"k\\">int</span> x = 1;",',
  '      lines: 1, bytes: 9, type: "int", valueVar: "x", keys: __KEYS__, warnings: ["示例提醒"], error: null });',
  '    out.push(["rows", rows().length]);',
  '    out.push(["codeText", document.getElementById("code").textContent]);',
  '    out.push(["stat", document.getElementById("stat").textContent]);',
  '    out.push(["warns", document.getElementById("warns").textContent]);',
  '    out.push(["loopRow", !!document.querySelector("[data-path=\\"msgs[*].role\\"]").className.match(/loop/)]);',
  '    out.push(["rowDepth", document.querySelector("[data-path=\\"can.bitrate\\"]").style.paddingLeft]);',
  '',
  '    window.__sent.length = 0;',
  '    click(document.querySelector("[data-path=\\"can.bitrate\\"]"));',
  '    out.push(["pathAfterClick", document.getElementById("path").value]);',
  '    out.push(["sentAfterClick", window.__sent.length ? window.__sent[window.__sent.length - 1].command + ":" + window.__sent[window.__sent.length - 1].path : "none"]);',
  '    out.push(["activeRow", document.querySelector("#keys .keyrow.active").dataset.path]);',
  '',
  '    type(document.getElementById("path"), "bitr");',
  '    out.push(["filteredRows", rows().length]);',
  '    out.push(["filteredPath", rows().length ? rows()[0].dataset.path : "none"]);',
  '',
  '    type(document.getElementById("path"), "zzz");',
  '    out.push(["noMatchHint", document.querySelectorAll("#keys .empty").length]);',
  '    click(document.querySelector("#keys .empty"));',
  '    out.push(["afterClearFilter", rows().length]);',
  '',
  '    window.__sent.length = 0;',
  '    click(document.getElementById("copy"));',
  '    out.push(["copyMsg", window.__sent.length ? window.__sent[0].command + ":" + window.__sent[0].code : "none"]);',
  '    click(document.getElementById("insert"));',
  '    out.push(["insertMsg", window.__sent.length > 1 ? window.__sent[1].command : "none"]);',
  '',
  '    click(document.getElementById("toggleKeys"));',
  '    out.push(["hideClass", document.body.className.indexOf("hidekeys") >= 0]);',
  '    out.push(["toggleLabel", document.getElementById("toggleKeys").textContent]);',
  '    out.push(["savedState", JSON.stringify(window.__state)]);',
  '',
  '    var style = document.getElementById("style");',
  '    style.value = "compact";',
  '    style.dispatchEvent(new Event("change", { bubbles: true }));',
  '    out.push(["missingDisabledOnCompact", document.getElementById("missing").disabled]);',
  '    out.push(["returnDisabledOnCompact", document.getElementById("returnExpr").disabled]);',
  '    style.value = "guard";',
  '    style.dispatchEvent(new Event("change", { bubbles: true }));',
  '    out.push(["missingEnabledOnGuard", !document.getElementById("missing").disabled]);',
  '',
  '    feed({ command: "result", code: "", html: "", lines: 0, bytes: 0, type: "", valueVar: "", keys: [], warnings: [], error: null });',
  '    out.push(["emptyKeysHint", document.querySelectorAll("#keys .empty").length]);',
  '    out.push(["copyDisabledOnEmpty", document.getElementById("copy").disabled]);',
  '',
  '    feed({ command: "result", code: "", html: "", lines: 0, bytes: 0, type: "", valueVar: "", keys: __KEYS__, warnings: [], error: "没有键 \\"nope\\"" });',
  '    out.push(["errorShown", document.getElementById("error").style.display]);',
  '    out.push(["errorText", document.getElementById("error").textContent]);',
  '    out.push(["statOnError", document.getElementById("stat").textContent]);',
  '  } catch (e) {',
  '    out.push(["EXCEPTION", String((e && e.stack) || e)]);',
  '  }',
  '  var pre = document.createElement("pre");',
  '  pre.id = "RESULT";',
  '  pre.textContent = "RESULT_JSON:" + JSON.stringify(out);',
  '  document.body.appendChild(pre);',
  '})();',
  '</script>',
].join('\n');

function buildPage() {
  const html = renderAccessorHtml(
    { json: SAMPLE_JSON, path: '', options: DEFAULT_ACCESS_OPTIONS },
    'NONCE123',
  );
  return html
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, '')
    .replace('<body>', `<body>\n${STUB}`)
    .replace('</body>', `${DRIVER}\n</body>`)
    .replace(/__KEYS__/g, JSON.stringify(KEYS));
}

function runDriver() {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const page = path.join(WORK_DIR, 'panel.html');
  fs.writeFileSync(page, buildPage(), 'utf8');
  const dump = execFileSync(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${path.join(WORK_DIR, 'profile')}`,
      '--virtual-time-budget=4000',
      '--dump-dom',
      `file:///${page.replace(/\\/g, '/')}`,
    ],
    { encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024 },
  );
  const matched = dump.match(/<pre id="RESULT">RESULT_JSON:([\s\S]*?)<\/pre>/);
  check(matched !== null, '驱动脚本没有产出结果（面板脚本可能直接抛异常了）');
  const parsed = JSON.parse(matched[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  return new Map(parsed);
}

let results = null;
function result(key) {
  if (results === null) {
    results = runDriver();
  }
  return results.get(key);
}

test('[面板DOM] 键列表按 result 消息渲染（数量、层级缩进、循环标记）', () => {
  equal(result('rows'), KEYS.length, '键行数');
  equal(result('rowDepth'), '20px', '第二层键要缩进（8 + 1*12）');
  equal(result('loopRow'), true, '带 [*] 的键要有循环标记');
  equal(result('codeText'), 'int x = 1;', '代码区文本');
  check(String(result('stat')).includes('int') && String(result('stat')).includes('x'), `状态栏应报类型与变量名：${result('stat')}`);
  check(String(result('warns')).includes('示例提醒'), '提醒要显示出来');
});

test('[面板DOM] 点键名：填进路径框 + 发 update 消息 + 高亮当前键', () => {
  equal(result('pathAfterClick'), 'can.bitrate', '点完路径框里应是这个键');
  equal(result('sentAfterClick'), 'update:can.bitrate', '应发出 update 消息并带上路径');
  equal(result('activeRow'), 'can.bitrate', '当前键要高亮');
});

test('[面板DOM] 路径框当过滤器用：只留匹配的键，无匹配给可点的提示', () => {
  equal(result('filteredRows'), 1, '过滤后只剩一个键');
  equal(result('filteredPath'), 'can.bitrate', '留下的是匹配的那个');
  equal(result('noMatchHint'), 1, '没有匹配时要给提示');
  equal(result('afterClearFilter'), KEYS.length, '点提示应清掉过滤、恢复全部');
});

test('[面板DOM] 复制 / 插入按钮真的把代码发出去了', () => {
  equal(result('copyMsg'), 'copy:int x = 1;\n', '复制按钮应发出 copy 消息');
  equal(result('insertMsg'), 'insert', '插入按钮应发出 insert 消息');
});

test('[面板DOM] 隐藏键列表：body 加类 + 记住选择', () => {
  equal(result('hideClass'), true, 'body 应有 hidekeys 类');
  equal(result('toggleLabel'), '显示键列表', '按钮文字要跟着变');
  check(String(result('savedState')).includes('"keepKeys":false'), `选择要存进 setState：${result('savedState')}`);
});

test('[面板DOM] 风格不是逐级判空时，「缺失时 / return」要灰掉', () => {
  equal(result('missingDisabledOnCompact'), true, '紧凑链式下「缺失时」应禁用');
  equal(result('returnDisabledOnCompact'), true, '紧凑链式下 return 表达式应禁用');
  equal(result('missingEnabledOnGuard'), true, '切回逐级判空要恢复可用');
});

test('[面板DOM] 空键清单与错误状态都有可见反馈', () => {
  equal(result('emptyKeysHint'), 1, '没有键时要给提示');
  equal(result('copyDisabledOnEmpty'), true, '没代码时复制要禁用');
  equal(result('errorShown'), 'block', '错误要显示出来');
  check(String(result('errorText')).includes('nope'), `错误文本要透传：${result('errorText')}`);
  equal(result('statOnError'), '', '出错时状态栏不该显示行数');
});

run('面板 webview 脚本的真 DOM 行为（headless Edge）');
