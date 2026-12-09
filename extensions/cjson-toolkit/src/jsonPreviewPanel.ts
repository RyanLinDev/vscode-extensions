import * as vscode from 'vscode';
import { convertCjson, nodeToPrettyJsonString } from './cjsonReader';
import { copyToClipboard } from './editorOps';
import { renderJsonPreviewHtml } from './jsonPreviewHtml';
import { escapeHtml, highlightJson, nonce } from './panelKit';

/** 沙箱示例：覆盖对象 / 数组 / 字符串 / 数字 / bool / 打印 */
const SAMPLE_CODE = [
  'cJSON *root = cJSON_CreateObject();',
  'cJSON_AddStringToObject(root, "device", "esp32-s3");',
  'cJSON_AddNumberToObject(root, "temp", 25.6);',
  'cJSON_AddBoolToObject(root, "online", true);',
  '',
  'cJSON *arr = cJSON_CreateArray();',
  'cJSON *s = cJSON_CreateObject();',
  'cJSON_AddStringToObject(s, "type", "dht22");',
  'cJSON_AddNumberToObject(s, "pin", 4);',
  'cJSON_AddItemToArray(arr, s);',
  'cJSON_AddItemToObject(root, "sensors", arr);',
  '',
  'char *out = cJSON_PrintUnformatted(root);',
].join('\n');

interface RootSet {
  texts: string[];
  logs: string[];
}

function convert(code: string): RootSet {
  const result = convertCjson(code);
  return {
    texts: result.roots.map((root: unknown) => nodeToPrettyJsonString(root)),
    logs: result.logs,
  };
}

function renderCards(texts: string[], prefix: 's' | 'e'): string {
  if (texts.length === 0) {
    return prefix === 's'
      ? '<div class="empty">没找到 JSON 根。<br>顶层变量名用 <code>root / json / out / payload / msg</code> 之一，或者用 <code>cJSON_Print</code> 打印它。</div>'
      : '<div class="empty">当前文件里没识别到 JSON 根。<br>打开一个含 cJSON 代码的 <code>.c / .h</code> 文件，或在上边沙箱里粘贴代码。</div>';
  }
  return texts
    .map(
      (text, index) => `<div class="card">
  <div class="card-head">
    <span class="chip">ROOT ${index + 1}/${texts.length}</span>
    <button class="ghost" data-copy="${prefix}${index}">⧉ 复制</button>
  </div>
  <pre>${highlightJson(text)}</pre>
</div>`,
    )
    .join('');
}

function renderLogs(logs: string[]): string {
  if (logs.length === 0) {
    return '';
  }
  return `<div class="status err" style="display:block;padding:6px 0">${logs
    .map((line) => `⚠ ${escapeHtml(line)}`)
    .join('<br>')}</div>`;
}

/**
 * C 代码 → JSON 预览面板。
 * 上半（或左半）是沙箱，下半是"当前编辑器文件"区块；编辑器改动会防抖后自动刷新。
 */
export class JsonPreviewPanel {
  public static currentPanel: JsonPreviewPanel | undefined;
  public readonly panel: vscode.WebviewPanel;

  private readonly disposables: vscode.Disposable[] = [];
  private sandboxTexts: string[] = [];
  private editorTexts: string[] = [];
  private docTimer: ReturnType<typeof setTimeout> | undefined;

  public static createOrShow(extensionUri: vscode.Uri): JsonPreviewPanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Beside;

    if (JsonPreviewPanel.currentPanel) {
      JsonPreviewPanel.currentPanel.panel.reveal(column);
      JsonPreviewPanel.currentPanel.syncEditor();
      return JsonPreviewPanel.currentPanel;
    }
    return new JsonPreviewPanel(extensionUri, column);
  }

  private constructor(extensionUri: vscode.Uri, column: vscode.ViewColumn) {
    this.panel = vscode.window.createWebviewPanel(
      'cjsonToolkitJsonPreview',
      'cJSON → JSON 预览',
      column,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    JsonPreviewPanel.currentPanel = this;
    this.updateEditorSection(true);
    this.panel.webview.html = renderJsonPreviewHtml(
      {
        editorHtml: this.editorHtml(),
        editorCount: this.editorTexts.length,
        sample: SAMPLE_CODE,
      },
      nonce(),
    );

    this.panel.webview.onDidReceiveMessage((msg) => void this.onMessage(msg), null, this.disposables);

    // 编辑器换文件 / 改内容都跟着刷新（防抖 400ms，别打断打字）
    vscode.window.onDidChangeActiveTextEditor(() => this.syncEditor(), null, this.disposables);
    vscode.workspace.onDidChangeTextDocument(
      (e) => {
        if (e.document !== vscode.window.activeTextEditor?.document) {
          return;
        }
        if (this.docTimer) {
          clearTimeout(this.docTimer);
        }
        this.docTimer = setTimeout(() => this.syncEditor(), 400);
      },
      null,
      this.disposables,
    );

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  public dispose(): void {
    JsonPreviewPanel.currentPanel = undefined;
    if (this.docTimer) {
      clearTimeout(this.docTimer);
    }
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) {
        d.dispose();
      }
    }
  }

  /** 重新读取活动编辑器并刷新"当前编辑器文件"区块 */
  public syncEditor(): void {
    this.updateEditorSection(false);
    this.panel.webview.postMessage({
      command: 'editorResult',
      html: this.editorHtml(),
      count: this.editorTexts.length,
    });
  }

  private updateEditorSection(initial: boolean): void {
    const code = vscode.window.activeTextEditor?.document.getText() ?? '';
    let rootSet: RootSet = { texts: [], logs: [] };
    try {
      rootSet = convert(code);
    } catch (err) {
      if (!initial) {
        this.panel.webview.postMessage({ command: 'error', text: `解析当前文件失败：${String(err)}` });
      }
    }
    this.editorTexts = rootSet.texts;
  }

  private editorHtml(): string {
    return renderCards(this.editorTexts, 'e');
  }

  private async onMessage(msg: { command: string; code?: string; id?: string }): Promise<void> {
    switch (msg.command) {
      case 'convert': {
        const code = String(msg.code ?? '');
        let rootSet: RootSet = { texts: [], logs: [] };
        try {
          rootSet = convert(code);
        } catch (err) {
          this.panel.webview.postMessage({
            command: 'result',
            html: '',
            logsHtml: renderLogs([String(err)]),
            status: '✗ 解析失败',
            ok: false,
          });
          return;
        }
        this.sandboxTexts = rootSet.texts;
        const ok = rootSet.texts.length > 0;
        this.panel.webview.postMessage({
          command: 'result',
          html: renderCards(rootSet.texts, 's'),
          logsHtml: renderLogs(rootSet.logs),
          status: ok
            ? `✓ ${rootSet.texts.length} 个根 · ${new Date().toLocaleTimeString()}`
            : '✗ 没找到 JSON 根',
          ok,
        });
        return;
      }
      case 'copy': {
        const id = String(msg.id ?? '');
        const list = id.startsWith('e') ? this.editorTexts : this.sandboxTexts;
        const text = list[Number(id.slice(1))];
        if (text !== undefined) {
          await copyToClipboard(text);
        }
        return;
      }
      case 'loadFromEditor': {
        const code = vscode.window.activeTextEditor?.document.getText() ?? '';
        if (code.trim() === '') {
          void vscode.window.showWarningMessage('当前没有打开的文件（或文件是空的）。');
          return;
        }
        this.panel.webview.postMessage({ command: 'setCode', code });
        return;
      }
      default:
        return;
    }
  }
}
