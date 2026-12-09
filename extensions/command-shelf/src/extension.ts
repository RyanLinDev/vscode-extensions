import * as vscode from 'vscode';
import { CommandStore } from './store';
import * as ui from './ui';

export function activate(context: vscode.ExtensionContext): void {
  const out = vscode.window.createOutputChannel('Command Shelf');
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
          out.appendLine(`[warn] failed to register dynamic command ${cmd.id}: ${String(err)}`);
        }
      }
      out.appendLine(`[dynamic] refreshed ${dynamic.length} commands`);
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
          void vscode.window.showErrorMessage('No matching shelf command found.');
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

  out.appendLine('[start] Command Shelf activated');
}

export function deactivate(): void {
  // Nothing to clean up beyond the disposables registered above.
}
