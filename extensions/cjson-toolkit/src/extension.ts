import * as vscode from 'vscode';
import { readAccessOptions, readOptions } from './config';
import { describeError, insertIntoEditor, pickJsonFromEditor } from './editorOps';
import { jsonToCjson } from './generator';
import { GeneratorPanel } from './generatorPanel';
import { JsonPreviewPanel } from './jsonPreviewPanel';
import { AccessorPanel } from './accessorPanel';
import { KeyInfo, collectKeys, generateAccessor } from './accessor';
import { parseJson } from './jsonParser';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    // 标题栏上那一个按钮：把所有功能收进一个菜单（原来挂了三个图标，太占地方）
    vscode.commands.registerCommand('cjsonToolkit.menu', async () => {
      const items = toolboxItems();
      const picked = await vscode.window.showQuickPick(items, {
        title: 'cJSON 工具箱',
        placeHolder: '选一个功能（JSON → C / C → JSON / 选键出取值代码）',
      });
      if (picked === undefined) {
        return; // 用户取消
      }
      await vscode.commands.executeCommand(picked.action.id);
    }),

    // JSON → C 代码（面板）：粘贴 JSON，出 cJSON 构建代码
    vscode.commands.registerCommand('cjsonToolkit.openGenerator', () => {
      GeneratorPanel.createOrShow(context.extensionUri);
    }),

    // C 代码 → JSON（面板）：读当前编辑器文件，实时反解出 JSON
    vscode.commands.registerCommand('cjsonToolkit.previewJson', () => {
      JsonPreviewPanel.createOrShow(context.extensionUri);
    }),

    // JSON + 键路径 → 取值代码（面板）
    vscode.commands.registerCommand('cjsonToolkit.openKeyAccess', () => {
      AccessorPanel.createOrShow(context.extensionUri);
    }),

    // 选中 JSON → 就地替换成 C 代码
    vscode.commands.registerCommand('cjsonToolkit.jsonToC', async () => {
      const text = pickJsonFromEditor();
      if (text === undefined) {
        void vscode.window.showWarningMessage('请先选中一段 JSON 文本。');
        return;
      }
      const result = tryGenerate(text);
      if (result === undefined) {
        return;
      }
      if (await insertIntoEditor(result.code)) {
        void vscode.window.setStatusBarMessage(`已生成 cJSON 代码（${result.lines} 行）${result.warnNote}`, 4000);
      }
    }),

    // 选中 JSON → 复制到剪贴板
    vscode.commands.registerCommand('cjsonToolkit.jsonToCClipboard', async () => {
      const text = pickJsonFromEditor();
      if (text === undefined) {
        void vscode.window.showWarningMessage('请先选中一段 JSON 文本。');
        return;
      }
      const result = tryGenerate(text);
      if (result === undefined) {
        return;
      }
      await vscode.env.clipboard.writeText(result.code);
      void vscode.window.showInformationMessage(`已复制 cJSON 代码（${result.lines} 行）到剪贴板${result.warnNote}`);
    }),

    // 选中 JSON → 挑一个键 → 就地插入取值代码
    vscode.commands.registerCommand('cjsonToolkit.keyAccess', async () => {
      const built = await buildKeyAccessCode();
      if (built === undefined) {
        return;
      }
      if (await insertIntoEditor(built.code)) {
        void vscode.window.setStatusBarMessage(
          `已生成取值代码：${built.path || '（根节点本身）'} → ${built.valueVar}`,
          4000,
        );
      }
    }),

    // 选中 JSON → 挑一个键 → 复制取值代码
    vscode.commands.registerCommand('cjsonToolkit.keyAccessClipboard', async () => {
      const built = await buildKeyAccessCode();
      if (built === undefined) {
        return;
      }
      await vscode.env.clipboard.writeText(built.code);
      void vscode.window.showInformationMessage(
        `已复制取值代码：${built.path || '（根节点本身）'} → ${built.valueVar}`,
      );
    }),
  );
}

export function deactivate(): void {
  GeneratorPanel.currentPanel?.dispose();
  JsonPreviewPanel.currentPanel?.dispose();
  AccessorPanel.currentPanel?.dispose();
}

interface ToolboxAction {
  /** 真正要执行的命令 id（菜单只是入口，功能还是各自那条命令） */
  id: string;
  label: string;
  detail: string;
  /** 需要编辑器里有选中的 JSON 才能用 */
  needsSelection?: boolean;
}

/** 工具箱菜单的七项：三个面板 + 四个"就地处理选中 JSON" */
export const TOOLBOX_ACTIONS: ToolboxAction[] = [
  {
    id: 'cjsonToolkit.openGenerator',
    label: '$(code) JSON → C 代码生成器',
    detail: '粘一段 JSON，出 cJSON 构建代码（面板）',
  },
  {
    id: 'cjsonToolkit.previewJson',
    label: '$(json) C 代码 → JSON 预览',
    detail: '看这段 cJSON 代码拼出来的 JSON 树（面板）',
  },
  {
    id: 'cjsonToolkit.openKeyAccess',
    label: '$(symbol-field) JSON 取值代码生成器',
    detail: '点键名出「把这个值读出来」的代码（面板）',
  },
  {
    id: 'cjsonToolkit.jsonToC',
    label: '$(replace) 选中 JSON → 生成 C 代码并插入',
    detail: '把选中的 JSON 就地替换成 cJSON 构建代码',
    needsSelection: true,
  },
  {
    id: 'cjsonToolkit.jsonToCClipboard',
    label: '$(clippy) 选中 JSON → 生成 C 代码并复制',
    detail: '生成的代码进剪贴板，不动文档',
    needsSelection: true,
  },
  {
    id: 'cjsonToolkit.keyAccess',
    label: '$(list-selection) 选中 JSON → 选键生成取值代码并插入',
    detail: '弹键列表，选一个键就把取值代码插到光标处',
    needsSelection: true,
  },
  {
    id: 'cjsonToolkit.keyAccessClipboard',
    label: '$(list-selection) 选中 JSON → 选键生成取值代码并复制',
    detail: '同上，但代码进剪贴板',
    needsSelection: true,
  },
];

/**
 * 菜单项：可用的排前面；要选区而当前没选区的，直接在描述里说清楚
 * —— 灰不掉的东西至少要说清为什么点了没用。
 */
function toolboxItems(): Array<vscode.QuickPickItem & { action: ToolboxAction; usable: boolean }> {
  const editor = vscode.window.activeTextEditor;
  const hasSelection = editor !== undefined && !editor.selection.isEmpty;
  return TOOLBOX_ACTIONS.map((action) => {
    const usable = action.needsSelection !== true || hasSelection;
    return {
      label: action.label,
      detail: action.detail,
      description: usable ? '' : '需要先在编辑器里选中一段 JSON',
      action,
      usable,
    };
  }).sort((a, b) => Number(b.usable) - Number(a.usable));
}

function tryGenerate(text: string): { code: string; lines: number; warnNote: string } | undefined {
  try {
    const { code, warnings } = jsonToCjson(text, readOptions());
    return {
      code,
      lines: code.replace(/\n$/, '').split('\n').length,
      warnNote: warnings.length > 0 ? `，${warnings.length} 条提醒见面板` : '',
    };
  } catch (err) {
    void vscode.window.showErrorMessage(describeError(err));
    return undefined;
  }
}

/**
 * 「选中 JSON → 取值代码」的完整流程：解析 → 列出所有键路径 → 快速选择 → 生成。
 * 键只有一个（根是标量）时跳过选择，直接按根节点生成。
 */
async function buildKeyAccessCode(): Promise<{ code: string; path: string; valueVar: string } | undefined> {
  const text = pickJsonFromEditor();
  if (text === undefined) {
    void vscode.window.showWarningMessage('请先选中一段 JSON 文本，或打开一个 .json 文件。');
    return undefined;
  }

  let root;
  try {
    root = parseJson(text);
  } catch (err) {
    void vscode.window.showErrorMessage(describeError(err));
    return undefined;
  }

  const keys = collectKeys(root);
  let path = '';
  if (keys.length > 0) {
    const picked = await vscode.window.showQuickPick(toQuickPickItems(keys), {
      title: '选择要取值的键（可直接输入过滤）',
      placeHolder: '例：can.bitrate / messages[*].content —— 选完立刻生成取值代码',
      matchOnDescription: true,
    });
    if (picked === undefined) {
      return undefined; // 用户取消
    }
    path = picked.info.path;
  }

  try {
    const result = generateAccessor(root, path, readAccessOptions());
    if (result.warnings.length > 0) {
      void vscode.window.setStatusBarMessage(`⚠ ${result.warnings[0]}`, 6000);
    }
    return { code: result.code, path: result.path, valueVar: result.valueVar };
  } catch (err) {
    void vscode.window.showErrorMessage(describeError(err));
    return undefined;
  }
}

function toQuickPickItems(keys: KeyInfo[]): Array<vscode.QuickPickItem & { info: KeyInfo }> {
  return keys.map((info) => ({
    label: `${info.loop ? '⟳ ' : ''}$(symbol-field) ${info.path === '' ? '（根节点本身）' : info.path}`,
    description: `${info.kind} · ${info.preview}`,
    info,
  }));
}
