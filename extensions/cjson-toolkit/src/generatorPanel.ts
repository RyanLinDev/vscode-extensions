import * as vscode from 'vscode';
import { readOptions } from './config';
import { describeError, insertIntoEditor, pickJsonFromEditor } from './editorOps';
import { GenerateOptions, jsonToCjson } from './generator';
import { renderGeneratorHtml } from './generatorHtml';
import { highlightC, nonce } from './panelKit';

/** 面板打开时的示例内容：一个真实用得到的 ESP32 请求体 */
const INITIAL_JSON = `{
  "device": "lcd-dashboard",
  "online": true,
  "temp": 26.5,
  "tags": ["esp32s3", "can"],
  "can": { "bitrate": 500000, "node_id": 2 }
}`;

export class GeneratorPanel {
  public static currentPanel: GeneratorPanel | undefined;
  public readonly panel: vscode.WebviewPanel;

  private readonly disposables: vscode.Disposable[] = [];
  private json = INITIAL_JSON;
  private options: GenerateOptions = readOptions();

  public static createOrShow(extensionUri: vscode.Uri): GeneratorPanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Beside;

    if (GeneratorPanel.currentPanel) {
      GeneratorPanel.currentPanel.panel.reveal(column);
      return GeneratorPanel.currentPanel;
    }
    return new GeneratorPanel(extensionUri, column);
  }

  private constructor(extensionUri: vscode.Uri, column: vscode.ViewColumn) {
    this.panel = vscode.window.createWebviewPanel(
      'cjsonToolkitGenerator',
      'JSON → cJSON 代码生成器',
      column,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    GeneratorPanel.currentPanel = this;
    this.panel.webview.html = renderGeneratorHtml(
      { json: this.json, options: this.options, code: '', warnings: [], error: null },
      nonce(),
    );

    this.panel.webview.onDidReceiveMessage((msg) => void this.onMessage(msg), null, this.disposables);

    // 设置里改了默认风格，面板跟着走
    vscode.workspace.onDidChangeConfiguration(
      (e) => {
        if (e.affectsConfiguration('cjsonToolkit')) {
          this.options = readOptions();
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
    GeneratorPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) {
        d.dispose();
      }
    }
  }

  private async onMessage(msg: { command: string; json?: string; options?: GenerateOptions; code?: string }): Promise<void> {
    switch (msg.command) {
      case 'generate':
        if (typeof msg.json === 'string') {
          this.json = msg.json;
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
          void vscode.window.setStatusBarMessage('cJSON 代码已复制到剪贴板', 2500);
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

  private sendResult(): void {
    if (this.json.trim() === '') {
      this.panel.webview.postMessage({
        command: 'result',
        code: '',
        html: '',
        lines: 0,
        bytes: 0,
        warnings: [],
        error: null,
      });
      return;
    }

    try {
      const { code, warnings } = jsonToCjson(this.json, this.options);
      this.panel.webview.postMessage({
        command: 'result',
        code,
        html: highlightC(code),
        lines: code.replace(/\n$/, '').split('\n').length,
        bytes: Buffer.byteLength(code, 'utf8'),
        warnings,
        error: null,
      });
    } catch (err) {
      this.panel.webview.postMessage({
        command: 'result',
        code: '',
        html: '',
        lines: 0,
        bytes: 0,
        warnings: [],
        error: describeError(err),
      });
    }
  }
}
