import * as vscode from 'vscode';
import { readAccessOptions } from './config';
import { describeError, insertIntoEditor, pickJsonFromEditor } from './editorOps';
import { AccessOptions, KeyInfo, collectKeys, generateAccessor } from './accessor';
import { AccessPanelPayload, renderAccessorHtml } from './accessorHtml';
import { highlightC, nonce } from './panelKit';
import { parseJson } from './jsonParser';

/** 面板打开时的示例：一个真实的设备上报回执，路径先落在 data.can.bitrate 上 */
const INITIAL_JSON = `{
  "code": 0,
  "msg": "ok",
  "data": {
    "device_id": "lcd-dashboard-01",
    "online": true,
    "can": { "bitrate": 500000, "node_id": 2 }
  },
  "tags": ["esp32s3", "can", "lvgl"]
}`;

const INITIAL_PATH = 'data.can.bitrate';

/** JSON 取值代码生成器面板（功能三的面板入口） */
export class AccessorPanel {
  public static currentPanel: AccessorPanel | undefined;
  public readonly panel: vscode.WebviewPanel;

  private readonly disposables: vscode.Disposable[] = [];
  private json = INITIAL_JSON;
  private path = INITIAL_PATH;
  private options: AccessOptions = readAccessOptions();

  public static createOrShow(extensionUri: vscode.Uri): AccessorPanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Beside;
    if (AccessorPanel.currentPanel) {
      AccessorPanel.currentPanel.panel.reveal(column);
      return AccessorPanel.currentPanel;
    }
    return new AccessorPanel(extensionUri, column);
  }

  private constructor(extensionUri: vscode.Uri, column: vscode.ViewColumn) {
    this.panel = vscode.window.createWebviewPanel(
      'cjsonToolkitAccessor',
      'JSON 取值代码生成器',
      column,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    AccessorPanel.currentPanel = this;
    const payload: AccessPanelPayload = { json: this.json, path: this.path, options: this.options };
    this.panel.webview.html = renderAccessorHtml(payload, nonce());

    this.panel.webview.onDidReceiveMessage((msg) => void this.onMessage(msg), null, this.disposables);

    vscode.workspace.onDidChangeConfiguration(
      (e) => {
        if (e.affectsConfiguration('cjsonToolkit')) {
          this.options = { ...this.options, ...readAccessOptions() };
          this.panel.webview.postMessage({ command: 'options', options: this.options });
          this.sendResult();
        }
      },
      null,
      this.disposables,
    );

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  public reveal(): void {
    this.panel.reveal();
  }

  public dispose(): void {
    AccessorPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) {
        d.dispose();
      }
    }
  }

  private async onMessage(msg: {
    command: string;
    json?: string;
    path?: string;
    options?: AccessOptions;
    code?: string;
  }): Promise<void> {
    switch (msg.command) {
      case 'update':
        if (typeof msg.json === 'string') {
          this.json = msg.json;
        }
        if (typeof msg.path === 'string') {
          this.path = msg.path;
        }
        if (msg.options) {
          this.options = { ...this.options, ...msg.options };
        }
        this.sendResult();
        return;
      case 'loadFromEditor': {
        const text = pickJsonFromEditor();
        if (text === undefined) {
          void vscode.window.showWarningMessage('请在编辑器里选中一段 JSON 文本（或打开一个 .json 文件）。');
          return;
        }
        this.json = text;
        this.panel.webview.postMessage({ command: 'setJson', json: text, options: this.options });
        return;
      }
      case 'copy':
        if (msg.code) {
          await vscode.env.clipboard.writeText(msg.code);
          void vscode.window.setStatusBarMessage('取值代码已复制到剪贴板', 2500);
        }
        return;
      case 'insert':
        if (msg.code) {
          await insertIntoEditor(msg.code);
        }
        return;
      default:
        return;
    }
  }

  /** 解析 JSON → 列键 + 生成代码，一次性回给面板 */
  private sendResult(): void {
    if (this.json.trim() === '') {
      this.panel.webview.postMessage({
        command: 'result',
        code: '',
        html: '',
        lines: 0,
        bytes: 0,
        type: '',
        valueVar: '',
        keys: [],
        warnings: [],
        error: null,
      });
      return;
    }

    let keys: KeyInfo[] = [];
    let root;
    try {
      root = parseJson(this.json);
    } catch (err) {
      this.panel.webview.postMessage({
        command: 'result',
        code: '',
        html: '',
        lines: 0,
        bytes: 0,
        type: '',
        valueVar: '',
        keys: [],
        warnings: [],
        error: describeError(err),
      });
      return;
    }

    try {
      keys = collectKeys(root);
    } catch {
      keys = [];
    }

    try {
      const result = generateAccessor(root, this.path, this.options);
      this.panel.webview.postMessage({
        command: 'result',
        code: result.code,
        html: highlightC(result.code),
        lines: result.code.replace(/\n$/, '').split('\n').length,
        bytes: Buffer.byteLength(result.code, 'utf8'),
        type: result.type,
        valueVar: result.valueVar,
        keys,
        warnings: result.warnings,
        error: null,
      });
    } catch (err) {
      this.panel.webview.postMessage({
        command: 'result',
        code: '',
        html: '',
        lines: 0,
        bytes: 0,
        type: '',
        valueVar: '',
        keys,
        warnings: [],
        error: this.path.trim() === '' ? '请先填一个键路径（或在左边点一个键名）' : describeError(err),
      });
    }
  }
}
