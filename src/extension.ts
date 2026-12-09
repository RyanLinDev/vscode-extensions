import * as vscode from 'vscode';
import { CommandStore } from './store';
import * as ui from './ui';

export function activate(context: vscode.ExtensionContext): void {
  const out = vscode.window.createOutputChannel('命令架');
  const store = new CommandStore(context, out);
  context.subscriptions.push(out, store);

  let dynamic: vscode.Disposable[] = [];
  let pending: NodeJS.Timeout | undefined;

  const refreshDynamic = () => {
    if (pending) {
      clearTimeout(pending);
    }
    pending = setTimeout(() => {
      pending = undefined;
      for (const disposable of dynamic) {
        disposable.dispose();
      }
      dynamic = [];
      for (const cmd of store.all()) {
        try {
          dynamic.push(
            vscode.commands.registerCommand(`commandShelf.dyn.${cmd.id}`, () =>
              ui.runEntry(cmd),
            ),
          );
        } catch (err) {
          out.appendLine(`[警告] 注册动态命令失败 ${cmd.id}：${String(err)}`);
        }
      }
      out.appendLine(`[动态命令] 已刷新，共 ${dynamic.length} 条`);
    }, 80);
  };

  context.subscriptions.push(store.onDidChange(refreshDynamic));
  refreshDynamic();

  context.subscriptions.push(
    vscode.commands.registerCommand('commandShelf.open', () => ui.showMainPicker(store)),
    vscode.commands.registerCommand(
      'commandShelf.run',
      (arg?: { id?: string } | string) => {
        const id = typeof arg === 'string' ? arg : arg?.id;
        const cmd = id ? store.find(id) : undefined;
        if (!cmd) {
          void vscode.window.showErrorMessage('没有找到对应的自定义命令');
          return undefined;
        }
        return ui.runEntry(cmd);
      },
    ),
    vscode.commands.registerCommand('commandShelf.add', () => ui.addCommand(store)),
    vscode.commands.registerCommand('commandShelf.edit', (arg?: { id?: string }) =>
      ui.editCommand(store, arg?.id),
    ),
    vscode.commands.registerCommand('commandShelf.remove', (arg?: { id?: string }) =>
      ui.removeCommand(store, arg?.id),
    ),
    vscode.commands.registerCommand('commandShelf.bindKey', (arg?: { id?: string }) =>
      ui.bindKey(store, arg?.id),
    ),
    vscode.commands.registerCommand('commandShelf.export', () => ui.exportCommands(store)),
    vscode.commands.registerCommand('commandShelf.import', () => ui.importCommands(store)),
    {
      dispose: () => {
        if (pending) {
          clearTimeout(pending);
        }
        for (const disposable of dynamic) {
          disposable.dispose();
        }
      },
    },
  );

  out.appendLine('[启动] 命令架已激活');
}

export function deactivate(): void {
  // nothing to clean up beyond the disposables registered above
}
