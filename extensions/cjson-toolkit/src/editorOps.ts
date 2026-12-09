import * as vscode from 'vscode';
import { JsonSyntaxError } from './jsonParser';

/** 取编辑器里的 JSON：优先选区，其次整份 .json 文档 */
export function pickJsonFromEditor(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return undefined;
  }
  const selection = editor.document.getText(editor.selection);
  if (selection.trim() !== '') {
    return selection;
  }
  if (editor.document.languageId === 'json' || editor.document.fileName.toLowerCase().endsWith('.json')) {
    return editor.document.getText();
  }
  return undefined;
}

/** 有选区就替换选区，否则插到光标处；没有编辑器就退化成复制到剪贴板 */
export async function insertIntoEditor(code: string): Promise<boolean> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    await vscode.env.clipboard.writeText(code);
    void vscode.window.showInformationMessage('没有打开的编辑器，代码已复制到剪贴板。');
    return false;
  }
  const ok = await editor.edit((builder) => {
    if (editor.selection.isEmpty) {
      builder.insert(editor.selection.active, code);
    } else {
      builder.replace(editor.selection, code);
    }
  });
  if (!ok) {
    void vscode.window.showErrorMessage('插入失败（文档可能只读或被其他编辑占用）。');
  }
  return ok;
}

export async function copyToClipboard(text: string, message = 'JSON 已复制到剪贴板'): Promise<void> {
  await vscode.env.clipboard.writeText(text);
  void vscode.window.setStatusBarMessage(message, 2500);
}

export function describeError(err: unknown): string {
  if (err instanceof JsonSyntaxError) {
    return `JSON 语法错误：${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}
