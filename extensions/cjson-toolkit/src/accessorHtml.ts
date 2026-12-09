/**
 * 取值面板（JSON + 键 → 取值代码）的 HTML —— 纯函数，不 import vscode，方便 headless 测试。
 * 重点验证：payload 里塞 </script> 不能破出脚本标签、nonce 与 CSP 必须到位、
 * 脚本里写的每个 getElementById 都要在 HTML 里真的存在（见 test/accessor.js 的 id 体检）。
 */

import { AccessOptions } from './accessor';
import { layoutScript, panelCss, serializeForScript } from './panelKit';

export interface AccessPanelPayload {
  json: string;
  path: string;
  options: AccessOptions;
}

const SAMPLES: Array<{ name: string; json: string }> = [
  {
    name: '设备上报回执',
    json: `{
  "code": 0,
  "msg": "ok",
  "data": {
    "device_id": "lcd-dashboard-01",
    "online": true,
    "can": { "bitrate": 500000, "node_id": 2 }
  },
  "tags": ["esp32s3", "can", "lvgl"]
}`,
  },
  {
    name: 'LLM 响应（深路径）',
    json: `{
  "id": "chatcmpl-1",
  "choices": [
    { "index": 0, "message": { "role": "assistant", "content": "内存还剩 180KB" }, "finish_reason": "stop" }
  ],
  "usage": { "prompt_tokens": 18, "completion_tokens": 9 }
}`,
  },
  {
    name: '传感器数组（适合 [*]）',
    json: `{
  "sensors": [
    { "name": "temp", "value": 26.5, "unit": "C" },
    { "name": "humi", "value": 41, "unit": "%" }
  ],
  "ts": 1758412800
}`,
  },
];

export function renderAccessorHtml(payload: AccessPanelPayload, nonce: string): string {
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
    <span class="title">取值选项</span>
    <label>风格
      <select id="style">
        <option value="guard">逐级判空</option>
        <option value="compact">紧凑链式</option>
        <option value="direct">一条到底</option>
      </select>
    </label>
    <label>缺失时
      <select id="missing">
        <option value="return">直接 return</option>
        <option value="goto">跳转 goto</option>
        <option value="default">用默认值</option>
      </select>
    </label>
    <label>return <input type="text" id="returnExpr" spellcheck="false"></label>
    <label>标签 <input type="text" id="gotoLabel" spellcheck="false"></label>
    <label>默认值 <input type="text" id="defaultExpr" spellcheck="false" placeholder="按类型"></label>
    <label>类型
      <select id="type">
        <option value="auto">自动</option>
        <option value="string">字符串</option>
        <option value="int">int</option>
        <option value="double">double</option>
        <option value="bool">bool</option>
        <option value="null">是否 null</option>
        <option value="object">对象节点</option>
        <option value="array">数组节点</option>
      </select>
    </label>
    <label>变量名 <input type="text" id="varName" spellcheck="false" placeholder="自动"></label>
    <label>根变量 <input type="text" id="rootVar" spellcheck="false"></label>
    <label><input type="checkbox" id="arraySize"> 数组长度</label>
    <label><input type="checkbox" id="caseSensitive"> 区分大小写</label>
    <label><input type="checkbox" id="escapeNonAscii"> 中文转 \\\\xNN</label>
    <span class="spacer"></span>
    <button id="layout" title="上下 / 左右分栏切换">左右分栏</button>
  </div>

  <div id="error"></div>

  <div id="main">
    <div id="inputWrap">
      <div class="bar">
        <span class="title">JSON</span>
        <span class="hint">粘一段 JSON，点下面的键名就出取值代码</span>
        <span class="spacer"></span>
        <button id="sample">示例</button>
        <button id="load">从编辑器载入</button>
        <button id="clear">清空</button>
      </div>
      <textarea id="json" spellcheck="false" placeholder='{"can": {"bitrate": 500000}}'></textarea>
    </div>

    <div id="gutter" title="拖动调整大小，双击恢复自动高度"></div>

    <div id="outputWrap">
      <div class="bar">
        <span class="title">键路径</span>
        <input type="text" id="path" spellcheck="false" placeholder="can.bitrate / sensors[*].value">
        <span class="hint" id="stat"></span>
        <span class="spacer"></span>
        <button id="toggleKeys" title="显示/隐藏键列表">隐藏键列表</button>
        <button id="copy">复制</button>
        <button id="insert" class="primary">插入到光标处</button>
      </div>
      <div id="warns"></div>
      <div id="split">
        <div id="keys"></div>
        <div id="codeWrap"><pre id="code"></pre></div>
      </div>
    </div>
  </div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const initial = ${data};
${layoutScript({ inputId: 'json', maxRatio: 0.55 })}

  const errEl = $('error');
  const warnsEl = $('warns');
  const statEl = $('stat');
  const keysEl = $('keys');
  const codeEl = $('code');
  const pathEl = $('path');

  const KIND_LABEL = { string: 'str', number: 'num', bool: 'bool', null: 'null', object: 'obj', array: 'arr' };

  let lastCode = '';
  let lastKeys = [];
  let timer = null;
  let sampleIndex = -1;
  let keepKeys = true;   /* 键列表是否显示（左右分栏时才有意义） */

  function optFields() {
    return {
      style: $('style'), missing: $('missing'), returnExpr: $('returnExpr'),
      gotoLabel: $('gotoLabel'), defaultExpr: $('defaultExpr'), type: $('type'),
      varName: $('varName'), rootVar: $('rootVar'), arraySize: $('arraySize'),
      caseSensitive: $('caseSensitive'), escapeNonAscii: $('escapeNonAscii')
    };
  }

  function collectOptions() {
    const f = optFields();
    return {
      rootVar: f.rootVar.value || 'root',
      indent: '    ',
      pointerStyle: 'right',
      style: f.style.value,
      missing: f.missing.value,
      returnExpr: f.returnExpr.value || 'ESP_ERR_INVALID_ARG',
      gotoLabel: f.gotoLabel.value || 'fail',
      defaultExpr: f.defaultExpr.value,
      varName: f.varName.value,
      type: f.type.value,
      arraySize: f.arraySize.checked,
      caseSensitive: f.caseSensitive.checked,
      escapeNonAscii: f.escapeNonAscii.checked
    };
  }

  function applyOptions(o) {
    const f = optFields();
    f.style.value = o.style;
    f.missing.value = o.missing;
    f.returnExpr.value = o.returnExpr;
    f.gotoLabel.value = o.gotoLabel;
    f.defaultExpr.value = o.defaultExpr || '';
    f.type.value = o.type;
    f.varName.value = o.varName || '';
    f.rootVar.value = o.rootVar;
    f.arraySize.checked = !!o.arraySize;
    f.caseSensitive.checked = !!o.caseSensitive;
    f.escapeNonAscii.checked = !!o.escapeNonAscii;
    syncEnabled();
  }

  /* 「缺失时 / return / 标签」只对逐级判空风格有意义，别的风格下灰掉，免得用户以为改了有用 */
  function syncEnabled() {
    const guard = $('style').value === 'guard';
    const returning = $('missing').value === 'return';
    const goto = $('missing').value === 'goto';
    $('missing').disabled = !guard;
    $('returnExpr').disabled = !guard || !returning;
    $('gotoLabel').disabled = !guard || !goto;
  }

  function setError(text) {
    if (text) { errEl.style.display = 'block'; errEl.textContent = text; }
    else { errEl.style.display = 'none'; errEl.textContent = ''; }
  }

  function setWarnings(list) {
    if (list && list.length) {
      warnsEl.style.display = 'block';
      warnsEl.textContent = list.map((w) => '· ' + w).join('\\\\n');
    } else {
      warnsEl.style.display = 'none';
      warnsEl.textContent = '';
    }
  }

  function renderKeys(list) {
    lastKeys = list || [];
    const query = pathEl.value.trim().toLowerCase();
    keysEl.innerHTML = '';
    let shown = 0;
    for (const info of lastKeys) {
      if (query !== '' && info.path.toLowerCase().indexOf(query) === -1) { continue; }
      const row = document.createElement('div');
      row.className = 'keyrow' + (info.path === pathEl.value.trim() ? ' active' : '') + (info.loop ? ' loop' : '');
      row.dataset.path = info.path;
      row.style.paddingLeft = (8 + info.depth * 12) + 'px';
      row.tabIndex = 0;
      const badge = document.createElement('span');
      badge.className = 'badge t-' + info.kind;
      badge.textContent = KIND_LABEL[info.kind] || info.kind;
      const name = document.createElement('span');
      name.className = 'kp';
      name.textContent = info.path === '' ? '（根节点本身）' : info.path;
      const value = document.createElement('span');
      value.className = 'pv';
      value.textContent = info.preview;
      row.appendChild(badge);
      row.appendChild(name);
      row.appendChild(value);
      row.addEventListener('click', function () { pickPath(info.path); });
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickPath(info.path); }
      });
      keysEl.appendChild(row);
      shown++;
    }
    if (lastKeys.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '这段 JSON 里没有可点的键（根是标量？）';
      keysEl.appendChild(empty);
    } else if (shown === 0) {
      const none = document.createElement('div');
      none.className = 'empty';
      none.textContent = '没有匹配 "' + pathEl.value.trim() + '" 的键，点这里清掉过滤';
      none.style.cursor = 'pointer';
      none.addEventListener('click', function () { pathEl.value = ''; renderKeys(lastKeys); });
      keysEl.appendChild(none);
    }
  }

  function pickPath(path) {
    pathEl.value = path;
    renderKeys(lastKeys);
    update();
  }

  function update() {
    vscode.postMessage({
      command: 'update',
      json: mainInput.value,
      path: pathEl.value.trim(),
      options: collectOptions()
    });
  }

  function schedule() {
    if (timer) { clearTimeout(timer); }
    timer = setTimeout(update, 180);
  }

  mainInput.addEventListener('input', function () { fitInput(); schedule(); });
  pathEl.addEventListener('input', function () { renderKeys(lastKeys); schedule(); });
  Object.values(optFields()).forEach(function (el) {
    if (el) {
      el.addEventListener('change', function () { syncEnabled(); update(); });
      el.addEventListener('input', schedule);
    }
  });

  $('sample').addEventListener('click', function () {
    sampleIndex = (sampleIndex + 1) % initial.samples.length;
    mainInput.value = initial.samples[sampleIndex].json;
    fitInput();
    update();
  });
  $('clear').addEventListener('click', function () { mainInput.value = ''; fitInput(); update(); });
  $('load').addEventListener('click', function () { vscode.postMessage({ command: 'loadFromEditor' }); });
  $('copy').addEventListener('click', function () { vscode.postMessage({ command: 'copy', code: lastCode }); });
  $('insert').addEventListener('click', function () { vscode.postMessage({ command: 'insert', code: lastCode }); });
  $('toggleKeys').addEventListener('click', function () {
    keepKeys = !keepKeys;
    document.body.classList.toggle('hidekeys', !keepKeys);
    $('toggleKeys').textContent = keepKeys ? '隐藏键列表' : '显示键列表';
    const savedState = vscode.getState() || {};
    savedState.keepKeys = keepKeys;
    vscode.setState(savedState);
  });

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (msg.command === 'result') {
      lastCode = msg.code || '';
      codeEl.innerHTML = msg.html || '';
      setError(msg.error);
      setWarnings(msg.warnings);
      statEl.textContent = msg.error ? '' : (msg.lines + ' 行 · ' + (msg.type || '') + ' · ' + msg.valueVar);
      const dead = !!msg.error || lastCode === '';
      $('copy').disabled = dead;
      $('insert').disabled = dead;
      if (msg.keys) { renderKeys(msg.keys); }
    } else if (msg.command === 'setJson') {
      mainInput.value = msg.json;
      if (msg.options) { applyOptions(msg.options); }
      fitInput();
      update();
    } else if (msg.command === 'options') {
      applyOptions(msg.options);
    }
  });

  window.addEventListener('error', function (e) { setError('面板脚本异常: ' + e.message); });

  const savedState = vscode.getState();
  applyOptions(initial.payload.options);
  pathEl.value = initial.payload.path || '';
  mainInput.value = initial.payload.json;
  if (savedState && savedState.keepKeys === false) {
    keepKeys = false;
    document.body.classList.add('hidekeys');
    $('toggleKeys').textContent = '显示键列表';
  }
  applyLayout(savedState && savedState.side !== undefined ? !!savedState.side : side, false);
  fitInput();
  update();
})();
</script>
</body>
</html>`;
}
