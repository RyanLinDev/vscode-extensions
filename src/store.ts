import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export type Scope = 'global' | 'workspace';

export interface CustomCommand {
  id: string;
  name: string;
  command: string;
  args?: unknown[];
  group?: string;
  scope: Scope;
}

export interface NewCommand {
  name: string;
  command: string;
  args?: unknown[];
  group?: string;
}

interface StoredCommand {
  id?: unknown;
  name?: unknown;
  command?: unknown;
  args?: unknown;
  group?: unknown;
}

export function newId(): string {
  return `cc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export class CommandStore implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  private readonly globalFile: string;
  private globalItems: CustomCommand[] = [];
  private workspaceItems: CustomCommand[] = [];
  private watchers: vscode.FileSystemWatcher[] = [];
  private readonly folderSub: vscode.Disposable;

  constructor(
    context: vscode.ExtensionContext,
    private readonly out: vscode.OutputChannel,
  ) {
    this.globalFile = path.join(context.globalStorageUri.fsPath, 'command-shelf.json');
    this.reload();
    this.watchAll();
    this.folderSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      this.watchAll();
      this.reload();
    });
  }

  dispose(): void {
    this.folderSub.dispose();
    this.watchAll(true);
    this.changed.dispose();
  }

  workspaceFile(): string | undefined {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return folder ? path.join(folder.uri.fsPath, '.vscode', 'command-shelf.json') : undefined;
  }

  reload(): void {
    this.globalItems = this.read(this.globalFile, 'global');
    const ws = this.workspaceFile();
    this.workspaceItems = ws ? this.read(ws, 'workspace') : [];
    this.changed.fire();
  }

  all(): CustomCommand[] {
    return [...this.globalItems, ...this.workspaceItems];
  }

  find(id: string): CustomCommand | undefined {
    return this.all().find(item => item.id === id);
  }

  add(cmd: NewCommand, scope: Scope): CustomCommand {
    const item: CustomCommand = { ...cmd, id: newId(), scope };
    if (scope === 'global') {
      this.globalItems.push(item);
    } else {
      this.workspaceItems.push(item);
    }
    this.write(scope);
    return item;
  }

  update(cmd: CustomCommand): void {
    const list = cmd.scope === 'global' ? this.globalItems : this.workspaceItems;
    const index = list.findIndex(item => item.id === cmd.id);
    if (index >= 0) {
      list[index] = cmd;
    } else {
      list.push(cmd);
    }
    this.write(cmd.scope);
  }

  remove(cmd: CustomCommand): void {
    if (cmd.scope === 'global') {
      this.globalItems = this.globalItems.filter(item => item.id !== cmd.id);
    } else {
      this.workspaceItems = this.workspaceItems.filter(item => item.id !== cmd.id);
    }
    this.write(cmd.scope);
  }

  replaceGlobal(items: CustomCommand[]): void {
    this.globalItems = items.map(item => ({ ...item, scope: 'global' as Scope }));
    this.write('global');
  }

  private watchAll(disposeOnly = false): void {
    for (const watcher of this.watchers) {
      watcher.dispose();
    }
    this.watchers = [];
    if (disposeOnly) {
      return;
    }
    const targets = [this.globalFile];
    const ws = this.workspaceFile();
    if (ws) {
      targets.push(ws);
    }
    for (const file of targets) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file)),
      );
      const reload = () => this.reload();
      watcher.onDidChange(reload);
      watcher.onDidCreate(reload);
      watcher.onDidDelete(reload);
      this.watchers.push(watcher);
    }
  }

  private read(file: string, scope: Scope): CustomCommand[] {
    if (!fs.existsSync(file)) {
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as
        | { commands?: unknown }
        | unknown[];
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.commands)
          ? parsed.commands
          : [];
      const result: CustomCommand[] = [];
      for (const entry of list as StoredCommand[]) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const command = typeof entry.command === 'string' ? entry.command.trim() : '';
        if (!name || !command) {
          continue;
        }
        result.push({
          id: typeof entry.id === 'string' && entry.id ? entry.id : newId(),
          name,
          command,
          args: Array.isArray(entry.args) ? entry.args : undefined,
          group: typeof entry.group === 'string' && entry.group ? entry.group : undefined,
          scope,
        });
      }
      this.out.appendLine(`[加载] ${scope === 'global' ? '全局' : '工作区'} ${result.length} 条 ← ${file}`);
      return result;
    } catch (err) {
      this.out.appendLine(
        `[警告] 无法解析 ${file}：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private write(scope: Scope): void {
    const file = scope === 'global' ? this.globalFile : this.workspaceFile();
    if (!file) {
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const list = (scope === 'global' ? this.globalItems : this.workspaceItems).map(
      ({ scope: _scope, ...rest }) => rest,
    );
    fs.writeFileSync(file, JSON.stringify({ version: 1, commands: list }, null, 2), 'utf8');
    this.out.appendLine(`[保存] ${scope === 'global' ? '全局' : '工作区'} ${list.length} 条 → ${file}`);
    this.changed.fire();
  }
}
