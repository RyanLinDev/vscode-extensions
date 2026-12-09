/**
 * 两个面板共用的外壳：样式、布局交互脚本、转义与语法高亮。
 *
 * 抽出来的原因很实际：面板的排版被用户调过一次（输入框高度、分隔条、分栏），
 * 同样的活不该干两遍 —— 生成器面板和 JSON 预览面板共用这一份。
 *
 * 约定：两个面板的 DOM id 必须一致（mainInput 由参数指定，其余固定）：
 *   #layout 切换按钮、#inputWrap 输入区、#inputWrap #gutter 分隔条、#outputWrap 输出区
 */

export function serializeForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** webview 用的随机 nonce */
export function nonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

/** 面板样式（放在 <style> 里） */
export function panelCss(): string {
  return `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; }
  body {
    display: flex; flex-direction: column; overflow: hidden;
    font-family: var(--vscode-font-family); font-size: 13px;
    color: var(--vscode-foreground); background: var(--vscode-editor-background);
  }
  body.dragging { user-select: none; }

  .bar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 0 0 auto;
    padding: 5px 10px; background: var(--vscode-editorWidget-background, transparent);
    border-bottom: 1px solid var(--vscode-panel-border, #444);
  }
  .bar .spacer { flex: 1; }
  .bar .title { font-weight: 600; }
  .bar .hint { opacity: .65; }

  button {
    font-family: inherit; font-size: 12px; padding: 3px 10px; cursor: pointer;
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,.2));
    border: 1px solid var(--vscode-panel-border, #444); border-radius: 3px;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,.35)); }
  button.primary {
    color: var(--vscode-button-foreground); background: var(--vscode-button-background);
    border-color: var(--vscode-button-background);
  }
  button:disabled { opacity: .5; cursor: default; }
  button.ghost { background: transparent; opacity: .75; }
  button.ghost:hover { opacity: 1; }

  textarea, pre, input, select {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 13px);
    color: var(--vscode-editor-foreground); background: var(--vscode-editor-background);
  }

  /* 主体：默认上下分栏（输入 / 输出），可切左右 */
  #main { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  body.side #main { flex-direction: row; }

  #inputWrap { flex: 0 0 auto; min-height: 0; display: flex; flex-direction: column; }
  body.side #inputWrap { flex: 1 1 50%; min-width: 0; }

  #inputWrap textarea {
    width: 100%; height: 108px; border: none; outline: none; resize: none;
    padding: 8px 10px; tab-size: 2; overflow: auto;
  }
  body.side #inputWrap textarea { flex: 1 1 auto; height: auto; }

  #gutter {
    flex: 0 0 auto; height: 6px; cursor: row-resize;
    background: var(--vscode-editor-background);
    border-top: 1px solid var(--vscode-panel-border, #444);
    border-bottom: 1px solid var(--vscode-panel-border, #444);
  }
  #gutter:hover { background: var(--vscode-focusBorder, #007fd4); }
  body.side #gutter {
    height: auto; width: 6px; cursor: col-resize; border: none;
    border-left: 1px solid var(--vscode-panel-border, #444);
    border-right: 1px solid var(--vscode-panel-border, #444);
  }

  #outputWrap { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  body.side #outputWrap { flex: 1 1 50%; min-width: 0; }

  .opts { gap: 12px; }
  .opts label { display: inline-flex; align-items: center; gap: 4px; }
  .opts input[type="text"] { width: 90px; padding: 2px 4px; border: 1px solid var(--vscode-panel-border, #444); border-radius: 3px; }
  .opts select { padding: 2px 4px; border: 1px solid var(--vscode-panel-border, #444); border-radius: 3px; }

  #error {
    display: none; flex: 0 0 auto; padding: 6px 10px; color: var(--vscode-errorForeground, #f88);
    background: var(--vscode-inputValidation-errorBackground, rgba(255,0,0,.12));
    border-bottom: 1px solid var(--vscode-inputValidation-errorBorder, #f88); white-space: pre-wrap;
  }
  #warns { display: none; flex: 0 0 auto; padding: 4px 10px; color: var(--vscode-editorWarning-foreground, #fc0); white-space: pre-wrap; }
  #code, #result { flex: 1 1 auto; overflow: auto; padding: 8px 10px; margin: 0; white-space: pre; tab-size: 4; }
  #outputScroll { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0 10px 10px; }

  /* —— 生成器面板的 C 代码高亮 —— */
  .f { color: var(--vscode-symbolIcon-functionForeground, #c8f); }
  .s { color: var(--vscode-debugTokenExpression-string, #ce9178); }
  .n { color: var(--vscode-debugTokenExpression-number, #b5cea8); }
  .k { color: var(--vscode-symbolIcon-keywordForeground, #569cd6); }

  /* —— 预览面板：结果卡片 + JSON 高亮 —— */
  .card { border: 1px solid var(--vscode-panel-border, #444); border-radius: 6px; margin: 8px 0; overflow: hidden; }
  .card-head { display: flex; align-items: center; gap: 8px; justify-content: space-between; padding: 4px 10px; border-bottom: 1px solid var(--vscode-panel-border, #444); background: var(--vscode-editorWidget-background, transparent); }
  .chip { font-size: 11px; font-weight: 700; letter-spacing: .5px; color: var(--vscode-textLink-foreground, #4ec9b0); }
  .card pre { margin: 0; padding: 10px 12px; overflow: auto; white-space: pre; }
  .jk { color: var(--vscode-symbolIcon-propertyForeground, #9cdcfe); }
  .js { color: var(--vscode-debugTokenExpression-string, #ce9178); }
  .jn { color: var(--vscode-debugTokenExpression-number, #b5cea8); }
  .jb { color: var(--vscode-symbolIcon-keywordForeground, #569cd6); }
  .jp { color: var(--vscode-descriptionForeground, #808080); }
  .empty { opacity: .6; padding: 16px; text-align: center; border: 1px dashed var(--vscode-panel-border, #444); border-radius: 6px; margin: 8px 0; }
  .empty code { color: var(--vscode-textLink-foreground, #4ec9b0); }
  .status { opacity: .7; }
  .status.ok { color: var(--vscode-testing-iconPassed, #4ec9b0); opacity: 1; }
  .status.err { color: var(--vscode-editorWarning-foreground, #cca700); opacity: 1; }
  .sec { display: flex; align-items: center; gap: 8px; margin: 10px 0 4px; font-size: 11px; font-weight: 600; letter-spacing: 1px; opacity: .8; }

  /* —— 取值面板：键路径列表 + 代码（左边列表，右边代码） —— */
  #path {
    flex: 0 1 340px; min-width: 140px; padding: 2px 6px;
    border: 1px solid var(--vscode-panel-border, #444); border-radius: 3px;
  }
  #split { flex: 1 1 auto; min-height: 0; display: flex; }
  body.hidekeys #keys { display: none; }
  #keys { flex: 0 0 42%; min-width: 0; overflow: auto; padding: 4px 0 8px; border-right: 1px solid var(--vscode-panel-border, #444); }
  #codeWrap { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .keyrow { display: flex; align-items: baseline; gap: 6px; padding: 3px 8px; cursor: pointer; }
  .keyrow:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,.15)); }
  .keyrow:focus { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }
  .keyrow.active { background: var(--vscode-list-activeSelectionBackground, rgba(0,127,212,.35)); }
  .keyrow .kp { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .keyrow .pv { margin-left: auto; opacity: .6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
  .keyrow .badge {
    flex: 0 0 auto; font-size: 10px; line-height: 15px; padding: 0 4px; border-radius: 3px;
    border: 1px solid var(--vscode-panel-border, #444);
  }
  .keyrow.loop .kp::after { content: ' ⟳'; opacity: .85; }
  .badge.t-string { color: var(--vscode-debugTokenExpression-string, #ce9178); }
  .badge.t-number { color: var(--vscode-debugTokenExpression-number, #b5cea8); }
  .badge.t-bool, .badge.t-null { color: var(--vscode-symbolIcon-keywordForeground, #569cd6); }
  .badge.t-object, .badge.t-array { color: var(--vscode-symbolIcon-propertyForeground, #9cdcfe); }
  #keys .empty, #codeWrap .empty { margin: 8px; }
`;
}

export interface LayoutScriptOptions {
  /** 主输入框的元素 id */
  inputId: string;
  /** 默认是否左右分栏 */
  defaultSide?: boolean;
  /** 上下分栏时输入区最多占窗口高度的比例 */
  maxRatio?: number;
  /** 上下分栏时输入区最小高度（px） */
  minInput?: number;
}

/**
 * 布局交互脚本（会被插进面板的 <script> 里，与 acquireVsCodeApi 同一作用域）。
 * 提供：$ / body / mainInput / inputWrap / gutter / side / fitInput() / applyLayout()
 */
export function layoutScript(options: LayoutScriptOptions): string {
  const defaultSide = options.defaultSide ? 'true' : 'false';
  const maxRatio = options.maxRatio ?? 0.65;
  const minInput = options.minInput ?? 84;
  return `
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const mainInput = $('${options.inputId}');
  const inputWrap = $('inputWrap');
  const gutter = $('gutter');

  let side = ${defaultSide};
  let pinned = false;      // 手动拖过高度就不再自动适配
  let dragging = null;
  const MIN_INPUT = ${minInput};
  const MAX_RATIO = ${maxRatio};

  function maxInputHeight() {
    return Math.max(MIN_INPUT, Math.round(window.innerHeight * MAX_RATIO));
  }

  /* 输入框高度跟着内容走，不跟着窗口走 —— 短内容不该留一大片空白 */
  function fitInput() {
    if (side) { mainInput.style.height = ''; return; }
    if (pinned) { return; }
    mainInput.style.height = 'auto';
    mainInput.style.height = Math.min(Math.max(mainInput.scrollHeight + 4, MIN_INPUT), maxInputHeight()) + 'px';
  }

  function applyLayout(next, remember) {
    side = next;
    body.classList.toggle('side', side);
    $('layout').textContent = side ? '上下分栏' : '左右分栏';
    inputWrap.style.width = '';
    inputWrap.style.flex = '';
    mainInput.style.height = '';
    pinned = false;
    fitInput();
    if (remember !== false) {
      const savedState = vscode.getState() || {};
      savedState.side = side;
      vscode.setState(savedState);
    }
  }

  gutter.addEventListener('mousedown', function (e) {
    dragging = side ? 'col' : 'row';
    pinned = true;
    body.classList.add('dragging');
    e.preventDefault();
  });
  window.addEventListener('mousemove', function (e) {
    if (!dragging) { return; }
    const rect = mainInput.getBoundingClientRect();
    if (dragging === 'row') {
      const h = Math.min(Math.max(e.clientY - rect.top, 48), Math.round(window.innerHeight * 0.85));
      mainInput.style.height = h + 'px';
    } else {
      const w = Math.min(Math.max(e.clientX - rect.left, 180), Math.round(window.innerWidth * 0.8));
      inputWrap.style.flex = '0 0 auto';
      inputWrap.style.width = w + 'px';
    }
  });
  window.addEventListener('mouseup', function () {
    if (dragging) { dragging = null; body.classList.remove('dragging'); }
  });
  gutter.addEventListener('dblclick', function () {
    inputWrap.style.width = '';
    inputWrap.style.flex = '';
    pinned = false;
    fitInput();
  });
  $('layout').addEventListener('click', function () { applyLayout(!side); });
  window.addEventListener('resize', fitInput);
`;
}

/** 极简 C 语法高亮：先切出字符串字面量，再给关键字/函数/数字上色 */
export function highlightC(code: string): string {
  const parts: string[] = [];
  const stringLiteral = /"(?:[^"\\]|\\.)*"/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = stringLiteral.exec(code)) !== null) {
    parts.push(colorizeC(code.slice(last, match.index)));
    parts.push(`<span class="s">${escapeHtml(match[0])}</span>`);
    last = match.index + match[0].length;
  }
  parts.push(colorizeC(code.slice(last)));
  return parts.join('');
}

function colorizeC(text: string): string {
  return escapeHtml(text)
    .replace(/\b(cJSON_[A-Za-z0-9_]+)/g, '<span class="f">$1</span>')
    .replace(/\b(true|false|NULL|void|return|if)\b/g, '<span class="k">$1</span>')
    .replace(/(^|[^\w.])(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, '$1<span class="n">$2</span>');
}

const JSON_TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** JSON 高亮（键/字符串/数字/布尔/标点各自一色） */
export function highlightJson(json: string): string {
  return escapeHtml(json)
    .replace(JSON_TOKEN, (_m, str: string, colon: string, bool: string, num: string) => {
      if (str) {
        return colon ? `<span class="jk">${str}</span><span class="jp">${colon}</span>` : `<span class="js">${str}</span>`;
      }
      if (bool) {
        return `<span class="jb">${bool}</span>`;
      }
      if (num) {
        return `<span class="jn">${num}</span>`;
      }
      return _m;
    })
    .replace(/([{}\[\],])/g, '<span class="jp">$1</span>');
}
