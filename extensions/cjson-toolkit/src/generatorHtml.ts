/**
 * 生成器面板（JSON → C 代码）的 HTML —— 纯函数，不 import vscode，方便 headless 测试。
 * 重点验证：payload 里塞 </script> 不能破出脚本标签、nonce 与 CSP 必须到位。
 */

import { GenerateOptions } from './generator';
import { layoutScript, panelCss, serializeForScript } from './panelKit';

export interface PanelPayload {
  json: string;
  options: GenerateOptions;
  code: string;
  warnings: string[];
  error: string | null;
}

const SAMPLES: Array<{ name: string; json: string }> = [
  {
    name: '对象/数组/标量',
    json: '{\n  "device": "lcd-dashboard",\n  "online": true,\n  "temp": 26.5,\n  "err": null,\n  "tags": ["esp32s3", "can", "lvgl"],\n  "can": { "bitrate": 500000, "node_id": 2 }\n}',
  },
  {
    name: 'LLM 请求体',
    json: '{\n  "model": "glm-4-flash",\n  "messages": [\n    { "role": "system", "content": "你是助手" },\n    { "role": "user", "content": "讲个笑话" }\n  ],\n  "stream": true,\n  "temperature": 1\n}',
  },
  {
    name: '中文键 + 转义',
    json: '{\n  "温度": 25,\n  "remark": "引号\\"与反斜杠\\\\、换行\\n结束",\n  "list": [ { "温度": 1 }, { "湿度": 2 } ],\n  "": "空键名"\n}',
  },
];

export function renderGeneratorHtml(payload: PanelPayload, nonce: string): string {
  const data = serializeForScript({ payload, samples: SAMPLES });
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>${panelCss()}</style>
</head>
<body>
  <div class="bar opts">
    <span class="title">生成选项</span>
    <label>根变量 <input type="text" id="rootVar" spellcheck="false"></label>
    <label>缩进
      <select id="indent">
        <option value="    ">4 空格</option>
        <option value="  ">2 空格</option>
        <option value="\t">Tab</option>
      </select>
    </label>
    <label>指针
      <select id="pointerStyle">
        <option value="right">cJSON* x</option>
        <option value="left">cJSON *x</option>
      </select>
    </label>
    <label>bool
      <select id="boolStyle">
        <option value="bool">AddBoolToObject</option>
        <option value="truefalse">AddTrueToObject</option>
      </select>
    </label>
    <label><input type="checkbox" id="wrapInFunction"> 包成函数</label>
    <label>函数名 <input type="text" id="functionName" spellcheck="false"></label>
    <label><input type="checkbox" id="includeNullCheck"> 空指针检查</label>
    <label><input type="checkbox" id="includeDelete"> 末尾 Delete</label>
    <label><input type="checkbox" id="escapeNonAscii"> 中文转 \\xNN</label>
    <span class="spacer"></span>
    <button id="layout" title="上下 / 左右分栏切换">左右分栏</button>
  </div>

  <div id="error"></div>

  <div id="main">
    <div id="inputWrap">
      <div class="bar">
        <span class="title">JSON</span>
        <span class="hint">粘贴/输入 JSON，下边实时出 cJSON 代码</span>
        <span class="spacer"></span>
        <button id="sample">示例</button>
        <button id="load">从编辑器载入</button>
        <button id="clear">清空</button>
      </div>
      <textarea id="json" spellcheck="false" placeholder='{"key": "value"}'></textarea>
    </div>

    <div id="gutter" title="拖动调整大小，双击恢复自动高度"></div>

    <div id="outputWrap">
      <div class="bar">
        <span class="title">C 代码</span>
        <span class="hint" id="stat"></span>
        <span class="spacer"></span>
        <button id="copy">复制</button>
        <button id="insert" class="primary">插入到光标处</button>
      </div>
      <div id="warns"></div>
      <pre id="code"></pre>
    </div>
  </div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const initial = ${data};
${layoutScript({ inputId: 'json' })}

  const codeEl = $('code');
  const errEl = $('error');
  const warnsEl = $('warns');
  const statEl = $('stat');

  let lastCode = '';
  let timer = null;
  let sampleIndex = -1;

  function optFields() {
    return {
      rootVar: $('rootVar'), indent: $('indent'), pointerStyle: $('pointerStyle'),
      boolStyle: $('boolStyle'), wrapInFunction: $('wrapInFunction'),
      functionName: $('functionName'), includeNullCheck: $('includeNullCheck'),
      includeDelete: $('includeDelete'), escapeNonAscii: $('escapeNonAscii')
    };
  }

  function collectOptions() {
    const f = optFields();
    return {
      rootVar: f.rootVar.value || 'root',
      indent: f.indent.value,
      pointerStyle: f.pointerStyle.value,
      boolStyle: f.boolStyle.value,
      wrapInFunction: f.wrapInFunction.checked,
      functionName: f.functionName.value || 'json_build',
      includeNullCheck: f.includeNullCheck.checked,
      includeDelete: f.includeDelete.checked,
      escapeNonAscii: f.escapeNonAscii.checked
    };
  }

  function applyOptions(o) {
    const f = optFields();
    f.rootVar.value = o.rootVar;
    f.indent.value = o.indent;
    f.pointerStyle.value = o.pointerStyle;
    f.boolStyle.value = o.boolStyle;
    f.wrapInFunction.checked = !!o.wrapInFunction;
    f.functionName.value = o.functionName;
    f.includeNullCheck.checked = !!o.includeNullCheck;
    f.includeDelete.checked = !!o.includeDelete;
    f.escapeNonAscii.checked = !!o.escapeNonAscii;
  }

  function generate() {
    vscode.postMessage({ command: 'generate', json: mainInput.value, options: collectOptions() });
  }

  function schedule() {
    if (timer) { clearTimeout(timer); }
    timer = setTimeout(generate, 180);
  }

  function setError(text) {
    if (text) { errEl.style.display = 'block'; errEl.textContent = text; }
    else { errEl.style.display = 'none'; errEl.textContent = ''; }
  }

  function setWarnings(list) {
    if (list && list.length) {
      warnsEl.style.display = 'block';
      warnsEl.textContent = list.map((w) => '· ' + w).join('\\n');
    } else {
      warnsEl.style.display = 'none';
      warnsEl.textContent = '';
    }
  }

  mainInput.addEventListener('input', function () { fitInput(); schedule(); });
  Object.values(optFields()).forEach(function (el) {
    if (el) { el.addEventListener('change', generate); el.addEventListener('input', schedule); }
  });

  $('sample').addEventListener('click', function () {
    sampleIndex = (sampleIndex + 1) % initial.samples.length;
    mainInput.value = initial.samples[sampleIndex].json;
    fitInput();
    generate();
  });
  $('clear').addEventListener('click', function () { mainInput.value = ''; fitInput(); generate(); });
  $('load').addEventListener('click', function () { vscode.postMessage({ command: 'loadFromEditor' }); });
  $('copy').addEventListener('click', function () { vscode.postMessage({ command: 'copy', code: lastCode }); });
  $('insert').addEventListener('click', function () { vscode.postMessage({ command: 'insert', code: lastCode }); });

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (msg.command === 'result') {
      lastCode = msg.code || '';
      codeEl.innerHTML = msg.html || '';
      statEl.textContent = msg.error ? '' : (msg.lines + ' 行 / ' + msg.bytes + ' 字节');
      setError(msg.error);
      setWarnings(msg.warnings);
      $('copy').disabled = !!msg.error;
      $('insert').disabled = !!msg.error;
    } else if (msg.command === 'setJson') {
      mainInput.value = msg.json;
      if (msg.options) { applyOptions(msg.options); }
      fitInput();
      generate();
    } else if (msg.command === 'options') {
      applyOptions(msg.options);
    }
  });

  window.addEventListener('error', function (e) { setError('面板脚本异常: ' + e.message); });

  const savedState = vscode.getState();
  applyOptions(initial.payload.options);
  mainInput.value = initial.payload.json;
  applyLayout(savedState && savedState.side !== undefined ? !!savedState.side : side, false);
  fitInput();
  generate();
})();
</script>
</body>
</html>`;
}
