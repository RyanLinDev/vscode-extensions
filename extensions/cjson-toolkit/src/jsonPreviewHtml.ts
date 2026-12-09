/**
 * 预览面板（C 代码 → JSON）的 HTML —— 纯函数，不 import vscode，方便 headless 测试。
 *
 * 两块内容：
 *   1. 沙箱：粘贴/输入 C 代码 → 下边（或右边）出 JSON 卡片；
 *   2. 当前编辑器文件：打开面板时读取活动文件并转换，编辑器改动会跟着刷新。
 *
 * 结果卡片由扩展宿主渲染好 HTML 再投递（高亮、转义都在宿主侧做完），
 * webview 只负责插进 DOM —— 少一处客户端高亮就少一处转义事故。
 */

import { layoutScript, panelCss, serializeForScript } from './panelKit';

export interface JsonPreviewPayload {
  /** 编辑器区块的 HTML（宿主渲染） */
  editorHtml: string;
  /** 编辑器文件里识别到的根数量 */
  editorCount: number;
  /** 沙箱示例代码 */
  sample: string;
}

export function renderJsonPreviewHtml(payload: JsonPreviewPayload, nonce: string): string {
  const data = serializeForScript(payload);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>${panelCss()}</style>
</head>
<body>
  <div class="bar">
    <span class="title">cJSON → JSON</span>
    <span class="hint">左边贴 C 代码，右边出它拼出来的 JSON；下边还会自动读当前编辑器文件</span>
    <span class="spacer"></span>
    <button id="layout" title="上下 / 左右分栏切换">上下分栏</button>
  </div>

  <div id="error"></div>

  <div id="main">
    <div id="inputWrap">
      <div class="bar">
        <span class="title">C 代码</span>
        <span class="hint">支持 ESP-IDF 常见写法，识别不了的变量会写成 «变量名»</span>
        <span class="spacer"></span>
        <button id="sample">示例</button>
        <button id="load">从编辑器载入</button>
        <button id="clear">清空</button>
      </div>
      <textarea id="ccode" spellcheck="false" placeholder="cJSON *root = cJSON_CreateObject();&#10;cJSON_AddStringToObject(root, &quot;device&quot;, &quot;esp32-s3&quot;);"></textarea>
    </div>

    <div id="gutter" title="拖动调整大小，双击恢复自动高度"></div>

    <div id="outputWrap">
      <div class="bar">
        <span class="title">JSON</span>
        <span class="hint status" id="stat"></span>
        <span class="spacer"></span>
      </div>
      <div id="outputScroll">
        <div id="logs" style="display:none"></div>
        <div id="result"></div>
        <div class="sec">当前编辑器文件 <span class="chip" id="fileBadge">${payload.editorCount}</span></div>
        <div id="editor">${payload.editorHtml}</div>
      </div>
    </div>
  </div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const initial = ${data};
${layoutScript({ inputId: 'ccode', defaultSide: true, maxRatio: 0.5 })}

  const resultEl = $('result');
  const editorEl = $('editor');
  const logsEl = $('logs');
  const statEl = $('stat');
  const badgeEl = $('fileBadge');

  let timer = null;

  function convert() {
    if (!mainInput.value.trim()) {
      resultEl.innerHTML = '';
      logsEl.style.display = 'none';
      statEl.textContent = '';
      statEl.className = 'status';
      return;
    }
    statEl.textContent = '转换中…';
    statEl.className = 'status';
    vscode.postMessage({ command: 'convert', code: mainInput.value });
  }

  function schedule() {
    if (timer) { clearTimeout(timer); }
    timer = setTimeout(convert, 350);
  }

  mainInput.addEventListener('input', function () { fitInput(); schedule(); });
  mainInput.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); convert(); }
  });

  $('sample').addEventListener('click', function () {
    mainInput.value = initial.sample;
    fitInput();
    convert();
  });
  $('clear').addEventListener('click', function () {
    mainInput.value = '';
    fitInput();
    convert();
    mainInput.focus();
  });
  $('load').addEventListener('click', function () { vscode.postMessage({ command: 'loadFromEditor' }); });

  /* 卡片上的复制按钮：只发 id，文本留在扩展宿主里，避免把长文本塞进 DOM 属性 */
  document.addEventListener('click', function (e) {
    const btn = e.target.closest('button[data-copy]');
    if (btn) { vscode.postMessage({ command: 'copy', id: btn.getAttribute('data-copy') }); }
  });

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (msg.command === 'result') {
      resultEl.innerHTML = msg.html || '';
      statEl.textContent = msg.status || '';
      statEl.className = 'status ' + (msg.ok ? 'ok' : 'err');
      if (msg.logsHtml) { logsEl.innerHTML = msg.logsHtml; logsEl.style.display = 'block'; }
      else { logsEl.innerHTML = ''; logsEl.style.display = 'none'; }
    } else if (msg.command === 'editorResult') {
      editorEl.innerHTML = msg.html || '';
      badgeEl.textContent = msg.count;
    } else if (msg.command === 'setCode') {
      mainInput.value = msg.code || '';
      fitInput();
      convert();
    } else if (msg.command === 'error') {
      $('error').style.display = 'block';
      $('error').textContent = msg.text || '';
    }
  });

  window.addEventListener('error', function (e) {
    $('error').style.display = 'block';
    $('error').textContent = '面板脚本异常: ' + e.message;
  });

  const savedState = vscode.getState();
  applyLayout(savedState && savedState.side !== undefined ? !!savedState.side : side, false);
  fitInput();
})();
</script>
</body>
</html>`;
}
