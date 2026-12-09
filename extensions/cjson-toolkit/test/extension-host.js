'use strict';

/**
 * 扩展宿主集成测试：注入一个假的 vscode 模块，然后真的 require out/extension.js
 * 并 activate()，验证命令注册、选区替换、剪贴板、以及面板的 postMessage 协议。
 *
 * 这样扩展里那部分"必须碰 vscode API"的逻辑也能在无 GUI 环境下被验证
 * （webview 里的脚本站不住脚的地方只有 DOM，纯逻辑已被 unit.js 覆盖）。
 */

const Module = require('module');
const { test, check, equal, run } = require('./tape.js');

const state = {
  registered: new Map(),
  posted: [],
  edits: [],
  clipboard: '',
  info: [],
  warn: [],
  error: [],
  panel: null,
  panelHtml: '',
  receive: null,
  disposed: false,
  quickPickCalls: [],
  quickPickPick: null,
  executed: [],
};

function makeEditor(documentText, selection, selectedText) {
  return {
    selection,
    document: {
      getText: (sel) => (sel === undefined ? documentText : selectedText ?? ''),
      languageId: 'c',
      fileName: 'main.c',
    },
    async edit(cb) {
      const builder = {
        replace: (sel, code) => state.edits.push({ kind: 'replace', code }),
        insert: (pos, code) => state.edits.push({ kind: 'insert', code }),
      };
      cb(builder);
      return true;
    },
  };
}

/** 选中了 JSON 的编辑器 */
function editorWithSelection(json) {
  return makeEditor(`/* whole doc */\n${json}\n`, { isEmpty: false, active: { line: 1, character: 0 } }, json);
}

const fakeVscode = {
  ViewColumn: { Beside: -2, Two: 2 },
  Uri: { joinPath: () => ({}) },
  window: {
    activeTextEditor: null,
    onDidChangeActiveTextEditor(cb) {
      state.onEditorChange = cb;
      return { dispose() {} };
    },
    createWebviewPanel() {
      state.panel = {
        webview: {
          set html(value) {
            state.panelHtml = value;
          },
          get html() {
            return state.panelHtml;
          },
          onDidReceiveMessage(cb) {
            state.receive = cb;
          },
          postMessage(msg) {
            state.posted.push(msg);
          },
        },
        onDidDispose(cb) {
          state.onDidDispose = cb;
        },
        reveal() {},
        dispose() {
          state.disposed = true;
        },
      };
      return state.panel;
    },
    showInformationMessage(msg) {
      state.info.push(msg);
      return Promise.resolve();
    },
    showWarningMessage(msg) {
      state.warn.push(msg);
      return Promise.resolve();
    },
    showErrorMessage(msg) {
      state.error.push(msg);
      return Promise.resolve();
    },
    setStatusBarMessage(msg) {
      state.info.push(msg);
    },
    /** 快速选择：记下候选项；state.quickPickPick 指定选第几个（null = 用户取消） */
    showQuickPick(items, options) {
      state.quickPickCalls.push({ items, options });
      if (state.quickPickPick === null || state.quickPickPick === undefined) {
        return Promise.resolve(undefined);
      }
      return Promise.resolve(items[state.quickPickPick]);
    },
  },
  workspace: {
    getConfiguration: () => ({ get: (_key, fallback) => fallback }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    onDidChangeTextDocument(cb) {
      state.onDocChange = cb;
      return { dispose() {} };
    },
  },
  commands: {
    registerCommand(id, fn) {
      state.registered.set(id, fn);
      return { dispose() {} };
    },
    /** 菜单项靠它把活派给真正的命令（跟 VS Code 一样走注册表） */
    executeCommand(id, ...args) {
      state.executed.push(id);
      const fn = state.registered.get(id);
      return Promise.resolve(fn ? fn(...args) : undefined);
    },
  },
  env: { clipboard: { writeText: async (text) => { state.clipboard = text; } } },
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') {
    return fakeVscode;
  }
  return originalLoad.call(this, request, ...rest);
};

const extension = require('../out/extension.js');
extension.activate({ subscriptions: [], extensionUri: {} });

test('注册了全部八条命令（七个功能 + 一个工具箱菜单）', () => {
  for (const id of [
    'cjsonToolkit.menu',
    'cjsonToolkit.openGenerator',
    'cjsonToolkit.previewJson',
    'cjsonToolkit.openKeyAccess',
    'cjsonToolkit.jsonToC',
    'cjsonToolkit.jsonToCClipboard',
    'cjsonToolkit.keyAccess',
    'cjsonToolkit.keyAccessClipboard',
  ]) {
    check(state.registered.has(id), `缺少命令 ${id}`);
  }
});

test('工具箱菜单：一个按钮列出全部七项功能，可用的排前面', async () => {
  state.quickPickCalls.length = 0;
  state.quickPickPick = null;
  // 有选中内容时：七项都能用，不该有"需要先选中"的提示
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a":1}');
  await state.registered.get('cjsonToolkit.menu')();
  equal(state.quickPickCalls.length, 1, '应弹出菜单');
  const items = state.quickPickCalls[0].items;
  equal(items.length, 7, '菜单里应有七项');
  for (const id of [
    'cjsonToolkit.openGenerator',
    'cjsonToolkit.previewJson',
    'cjsonToolkit.openKeyAccess',
    'cjsonToolkit.jsonToC',
    'cjsonToolkit.jsonToCClipboard',
    'cjsonToolkit.keyAccess',
    'cjsonToolkit.keyAccessClipboard',
  ]) {
    check(items.some((i) => i.action.id === id), `菜单里缺 ${id}`);
  }
  check(
    items.every((i) => i.description === ''),
    '有选区时四项"选中 JSON"的操作都该是可用的',
  );
  equal(state.quickPickCalls[0].options.title, 'cJSON 工具箱', '菜单标题');
});

test('工具箱菜单：没选中内容时，要选区的四项排后面并说明原因', async () => {
  state.quickPickCalls.length = 0;
  fakeVscode.window.activeTextEditor = makeEditor('int main(void) {}', {
    isEmpty: true,
    active: { line: 0, character: 0 },
  });
  await state.registered.get('cjsonToolkit.menu')();
  const items = state.quickPickCalls[0].items;
  equal(items[0].usable, true, '面板类操作仍可用，应排在最前面');
  const tail = items.slice(4);
  check(
    tail.every((i) => i.usable === false && i.description.includes('选中')),
    `后四项应说明"需要先选中一段 JSON"：${tail.map((i) => i.description).join(' | ')}`,
  );
});

test('工具箱菜单：选中哪项就执行哪项（走命令注册表，不重复实现）', async () => {
  state.executed.length = 0;
  state.edits.length = 0;
  state.quickPickCalls.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a":1}');
  await state.registered.get('cjsonToolkit.menu')();
  const items = state.quickPickCalls[0].items;
  state.quickPickPick = items.findIndex((i) => i.action.id === 'cjsonToolkit.jsonToC');
  await state.registered.get('cjsonToolkit.menu')();
  check(state.executed.includes('cjsonToolkit.jsonToC'), `应派给 jsonToC：${state.executed.join(', ')}`);
  equal(state.edits.length, 1, '选"生成 C 代码并插入"后应真的改了文档');
  check(state.edits[0].code.includes('cJSON_AddNumberToObject(root, "a", 1);'), state.edits[0].code);
});

test('工具箱菜单：打开面板那几项真的把面板打开', async () => {
  state.quickPickCalls.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a":1}');
  await state.registered.get('cjsonToolkit.menu')();
  const items = state.quickPickCalls[0].items;
  state.quickPickPick = items.findIndex((i) => i.action.id === 'cjsonToolkit.openKeyAccess');
  await state.registered.get('cjsonToolkit.menu')();
  check(state.panelHtml.includes('id="keys"'), '应打开取值面板');
});

test('工具箱菜单：用户取消时什么都不做', async () => {
  state.executed.length = 0;
  state.quickPickCalls.length = 0;
  state.quickPickPick = null;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a":1}');
  await state.registered.get('cjsonToolkit.menu')();
  equal(state.executed.length, 0, '取消不该执行任何命令');
});

test('选中 JSON → 替换选区为 C 代码', async () => {
  state.edits.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a":1}');
  await state.registered.get('cjsonToolkit.jsonToC')();
  equal(state.edits.length, 1, '应发生一次替换');
  equal(state.edits[0].kind, 'replace', '应替换选区');
  check(state.edits[0].code.includes('cJSON* root = cJSON_CreateObject();'), state.edits[0].code);
  check(state.edits[0].code.includes('cJSON_AddNumberToObject(root, "a", 1);'), state.edits[0].code);
});

test('没选中内容时给出提醒，不写坏文档', async () => {
  state.edits.length = 0;
  state.warn.length = 0;
  fakeVscode.window.activeTextEditor = makeEditor(
    'int main(void) {}',
    { isEmpty: true, active: { line: 0, character: 0 } },
    '',
  );
  await state.registered.get('cjsonToolkit.jsonToC')();
  equal(state.edits.length, 0, '不应编辑文档');
  check(state.warn.length === 1, '应提示先选中 JSON');
});

test('JSON 语法错误时报错并带行列', async () => {
  state.error.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a": }');
  await state.registered.get('cjsonToolkit.jsonToC')();
  check(state.error.length === 1, '应有错误提示');
  check(state.error[0].includes('第 1 行第 7 列'), `错误信息应含行列：${state.error[0]}`);
});

test('复制命令写入剪贴板', async () => {
  state.clipboard = '';
  fakeVscode.window.activeTextEditor = editorWithSelection('{"ok":true}');
  await state.registered.get('cjsonToolkit.jsonToCClipboard')();
  check(state.clipboard.includes('cJSON_AddBoolToObject(root, "ok", true);'), state.clipboard);
});

test('打开面板：HTML 带 nonce、CSP 与初始数据', () => {
  state.registered.get('cjsonToolkit.openGenerator')();
  check(state.panelHtml.includes('<script nonce="'), 'HTML 应带 nonce 脚本');
  check(state.panelHtml.includes("script-src 'nonce-"), 'HTML 应带 CSP');
  check(state.panelHtml.includes('acquireVsCodeApi'), 'webview 脚本应就位');
  check(state.panelHtml.includes('lcd-dashboard'), '应带上初始示例 JSON');
  check(state.panelHtml.includes('示例'), '应有示例按钮');
  check(typeof state.receive === 'function', '面板应注册消息处理');
});

test('面板消息：generate → result（含行数与高亮）', async () => {
  state.posted.length = 0;
  await state.receive({
    command: 'generate',
    json: '{"device":"lcd","tags":["a"]}',
    options: { rootVar: 'req', indent: '  ', pointerStyle: 'right', boolStyle: 'bool', wrapInFunction: false, functionName: 'json_build', includeNullCheck: true, includeDelete: false, escapeNonAscii: false },
  });
  const result = state.posted.pop();
  equal(result.command, 'result', '应回 result');
  equal(result.error, null, '不应有错误');
  check(result.code.includes('cJSON* req = cJSON_CreateObject();'), result.code);
  check(result.code.includes('cJSON* tags = cJSON_CreateArray();'), result.code);
  check(result.lines > 1, '应给出行数');
  check(result.html.includes('<span class="f">cJSON_AddItemToObject</span>'), '应带高亮 HTML');
});

test('面板消息：坏 JSON → result.error', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'generate', json: '{,}', options: {} });
  const result = state.posted.pop();
  check(result.error && result.error.includes('第 1 行'), `应回报语法错误：${JSON.stringify(result)}`);
  equal(result.code, '', '出错时不应给出代码');
});

test('面板消息：copy / insert', async () => {
  state.clipboard = '';
  await state.receive({ command: 'copy', code: 'cJSON* root = NULL;\n' });
  check(state.clipboard.includes('cJSON* root = NULL;'), '应写入剪贴板');

  state.edits.length = 0;
  fakeVscode.window.activeTextEditor = makeEditor('// 光标在这', {
    isEmpty: true,
    active: { line: 0, character: 3 },
  });
  await state.receive({ command: 'insert', code: 'cJSON* root = cJSON_CreateObject();\n' });
  equal(state.edits.length, 1, '应插入一次');
  equal(state.edits[0].kind, 'insert', '空选区应插入而非替换');
});

test('面板消息：warnings 透传（重复键 / 大整数）', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'generate', json: '{"a":1,"a":2,"big":12345678901234567890}', options: {} });
  const result = state.posted.pop();
  const joined = (result.warnings || []).join('\n');
  equal(result.warnings.length, 2, `应有两条提醒：${joined}`);
  check(joined.includes('重复'), `应提醒重复键：${joined}`);
  check(joined.includes('double'), `应提醒大整数精度：${joined}`);
});

test('deactivate 会把面板收掉', () => {
  extension.deactivate();
  equal(state.disposed, true, '面板应被 dispose');
});

const C_FILE = [
  'cJSON *root = cJSON_CreateObject();',
  'cJSON_AddStringToObject(root, "device", "lcd");',
  'cJSON_AddNumberToObject(root, "n", 7);',
  'cJSON_PrintUnformatted(root);',
].join('\n');

test('预览面板：打开时自动解析当前编辑器文件', () => {
  fakeVscode.window.activeTextEditor = makeEditor(C_FILE, { isEmpty: true, active: { line: 0, character: 0 } }, '');
  state.registered.get('cjsonToolkit.previewJson')();
  check(state.panelHtml.includes('cJSON → JSON'), '面板标题应就位');
  check(state.panelHtml.includes('id="ccode"'), '应有沙箱输入框');
  check(state.panelHtml.includes('ROOT 1/1'), `应渲染编辑器根卡片：${state.panelHtml.slice(0, 300)}`);
  check(state.panelHtml.includes('lcd'), '卡片里应有解析出的值');
  check(state.panelHtml.includes('id="gutter"'), '应共用同一套分隔条布局');
});

test('预览面板：沙箱 convert → result，copy 按 id 取文本', async () => {
  state.posted.length = 0;
  await state.receive({
    command: 'convert',
    code: 'cJSON *root = cJSON_CreateObject();\ncJSON_AddNumberToObject(root, "a", 1);',
  });
  const result = state.posted.pop();
  equal(result.command, 'result', '应回 result');
  equal(result.ok, true, '应标记成功');
  check(result.html.includes('ROOT 1/1'), result.html);
  check(result.status.includes('1 个根'), `状态应报根数量：${result.status}`);

  state.clipboard = '';
  await state.receive({ command: 'copy', id: 's0' });
  check(state.clipboard.includes('"a": 1'), `剪贴板应拿到 JSON：${state.clipboard}`);
});

test('预览面板：解析不出根时给提示而不是空白', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'convert', code: 'int a = 1;' });
  const result = state.posted.pop();
  equal(result.ok, false, '应标记失败');
  check(result.html.includes('没找到 JSON 根'), result.html);
  check(result.status.includes('没找到'), result.status);
});

test('预览面板：编辑器切换后推送 editorResult', () => {
  state.posted.length = 0;
  fakeVscode.window.activeTextEditor = makeEditor(
    'cJSON *payload = cJSON_CreateObject();\ncJSON_AddNumberToObject(payload, "b", 2);',
    { isEmpty: true, active: { line: 0, character: 0 } },
    '',
  );
  check(typeof state.onEditorChange === 'function', '面板应订阅编辑器切换');
  state.onEditorChange();
  const msg = state.posted.pop();
  equal(msg.command, 'editorResult', '应推 editorResult');
  equal(msg.count, 1, '应有 1 个根');
  check(msg.html.includes('"b"'), msg.html);
});

test('预览面板：从编辑器载入 → setCode', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'loadFromEditor' });
  const msg = state.posted.pop();
  equal(msg.command, 'setCode', '应推 setCode');
  check(msg.code.includes('cJSON *payload'), msg.code);
});

test('预览面板：CSP / nonce / 单个 script 结束标签', () => {
  const html = state.panelHtml;
  equal((html.match(/<\/script/gi) || []).length, 1, '只应有一个脚本结束标签');
  check(html.includes("script-src 'nonce-"), '应有 CSP');
  check(html.includes('<script nonce="'), '脚本标签应带 nonce');
});

/* ───────── JSON + 键 → 取值代码（第三个功能） ───────── */

const KEY_JSON = '{"device":"lcd","can":{"bitrate":500000},"msgs":[{"role":"user"}]}';

test('选键取值：选中 JSON → 快速选择列出所有键路径', async () => {
  state.edits.length = 0;
  state.quickPickCalls.length = 0;
  state.quickPickPick = null;
  fakeVscode.window.activeTextEditor = editorWithSelection(KEY_JSON);
  await state.registered.get('cjsonToolkit.keyAccess')();
  equal(state.quickPickCalls.length, 1, '应弹出一次快速选择');
  const labels = state.quickPickCalls[0].items.map((i) => i.label).join(' | ');
  for (const want of ['device', 'can.bitrate', 'msgs[*].role']) {
    check(labels.includes(want), `快速选择里应列出 ${want}：${labels}`);
  }
  check(
    state.quickPickCalls[0].items.some((i) => i.description && i.description.includes('number')),
    '候选项要带类型说明',
  );
  equal(state.edits.length, 0, '用户取消（返回 undefined）时不该动文档');
});

test('选键取值：选完把取值代码插到光标处', async () => {
  state.edits.length = 0;
  state.quickPickCalls.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection(KEY_JSON);
  await state.registered.get('cjsonToolkit.keyAccess')();
  const items = state.quickPickCalls[0].items;
  state.quickPickPick = items.findIndex((i) => i.info.path === 'can.bitrate');
  check(state.quickPickPick >= 0, '候选项里应该有 can.bitrate');
  await state.registered.get('cjsonToolkit.keyAccess')();
  equal(state.edits.length, 1, '应插入一次');
  check(state.edits[0].code.includes('int bitrate_val = bitrate->valueint;'), state.edits[0].code);
  check(state.info.some((m) => m.includes('can.bitrate')), '状态栏应报取了哪个键');
});

test('选键取值：复制命令写剪贴板', async () => {
  state.clipboard = '';
  state.quickPickCalls.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection(KEY_JSON);
  await state.registered.get('cjsonToolkit.keyAccessClipboard')();
  state.quickPickPick = state.quickPickCalls[0].items.findIndex((i) => i.info.path === 'device');
  await state.registered.get('cjsonToolkit.keyAccessClipboard')();
  check(state.clipboard.includes('const char* device_val = device->valuestring;'), state.clipboard);
});

test('选键取值：没选中 JSON 时只提醒，不弹选择框', async () => {
  state.quickPickCalls.length = 0;
  state.warn.length = 0;
  state.edits.length = 0;
  fakeVscode.window.activeTextEditor = makeEditor('int main(void) {}', { isEmpty: true, active: { line: 0, character: 0 } }, '');
  await state.registered.get('cjsonToolkit.keyAccess')();
  equal(state.quickPickCalls.length, 0, '不该弹选择框');
  check(state.warn.some((m) => m.includes('JSON')), '应提示先选中 JSON');
  equal(state.edits.length, 0, '不该动文档');
});

test('选键取值：JSON 语法错误时报错，不弹选择框', async () => {
  state.error.length = 0;
  state.quickPickCalls.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"a": }');
  await state.registered.get('cjsonToolkit.keyAccess')();
  equal(state.quickPickCalls.length, 0, '解析失败就不该往下走');
  check(state.error.some((m) => m.includes('第 1 行')), `错误要带行列：${state.error.join(' | ')}`);
});

test('取值面板：打开 → HTML 带 CSP / nonce / 键列表与代码区', () => {
  state.registered.get('cjsonToolkit.openKeyAccess')();
  const html = state.panelHtml;
  check(html.includes('<script nonce="'), 'HTML 应带 nonce 脚本');
  check(html.includes("script-src 'nonce-"), 'HTML 应带 CSP');
  check(html.includes('id="keys"') && html.includes('id="code"') && html.includes('id="path"'), '应有键列表/代码/路径框');
  check(html.includes('data.can.bitrate'), '应带上初始示例 JSON 与路径');
  check(html.includes('cJSON_ArrayForEach') === false, '初始示例不该直接含循环代码');
  equal((html.match(/<\/script/gi) || []).length, 1, '只应有一个脚本结束标签');
});

test('取值面板：update → result（键清单 + 代码 + 类型 + 变量名）', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'update', json: KEY_JSON, path: 'can.bitrate', options: {} });
  const msg = state.posted.pop();
  equal(msg.command, 'result', '应回 result');
  equal(msg.error, null, '不该有错误');
  equal(msg.type, 'int', '类型');
  equal(msg.valueVar, 'bitrate_val', '变量名');
  check(msg.keys.length >= 4, `应回键清单：${JSON.stringify(msg.keys)}`);
  check(msg.keys.some((k) => k.path === 'msgs[*].role' && k.loop), '键清单里要有循环变体');
  check(msg.code.includes('int bitrate_val = bitrate->valueint;'), msg.code);
  check(msg.html.includes('<span class="f">cJSON_GetObjectItemCaseSensitive</span>'), '应带高亮 HTML');
  check(msg.lines > 1, '应给出行数');
});

test('取值面板：路径不存在 → 报错但键清单还在（用户好改）', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'update', json: KEY_JSON, path: 'can.bitrt', options: {} });
  const msg = state.posted.pop();
  check(msg.error && msg.error.includes('bitrate'), `报错要列出可用的键：${msg.error}`);
  equal(msg.code, '', '出错时不给代码');
  check(msg.keys.length >= 4, '键清单要继续给，方便点一个正确的');
});

test('取值面板：JSON 坏了 → 报错且键清单清空', async () => {
  state.posted.length = 0;
  await state.receive({ command: 'update', json: '{,}', path: '', options: {} });
  const msg = state.posted.pop();
  check(msg.error && msg.error.includes('第 1 行'), `应回报语法错误：${JSON.stringify(msg)}`);
  equal(msg.keys.length, 0, '解析不了就没有键');
});

test('取值面板：copy / insert 消息', async () => {
  state.clipboard = '';
  await state.receive({ command: 'copy', code: 'int bitrate_val = 0;\n' });
  check(state.clipboard.includes('int bitrate_val = 0;'), '应写入剪贴板');

  state.edits.length = 0;
  fakeVscode.window.activeTextEditor = makeEditor('// 光标在这', { isEmpty: true, active: { line: 0, character: 3 } });
  await state.receive({ command: 'insert', code: 'const cJSON* can = NULL;\n' });
  equal(state.edits.length, 1, '应插入一次');
  equal(state.edits[0].kind, 'insert', '空选区应插入而非替换');
});

test('取值面板：从编辑器载入 → setJson', async () => {
  state.posted.length = 0;
  fakeVscode.window.activeTextEditor = editorWithSelection('{"x":1}');
  await state.receive({ command: 'loadFromEditor' });
  const msg = state.posted.pop();
  equal(msg.command, 'setJson', '应推 setJson');
  check(msg.json.includes('"x"'), msg.json);
  check(msg.options && msg.options.style === 'guard', '应带上当前选项');
});

run('扩展宿主集成测试（假 vscode）');
