import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { CURATED } from './curated';
import { CommandStore, CustomCommand, NewCommand, Scope, newId } from './store';

const RUN = 0;
const EDIT = 1;
const KEY = 2;
const DEL = 3;

const BUTTONS: vscode.QuickInputButton[] = [
  { iconPath: new vscode.ThemeIcon('play'), tooltip: 'Run' },
  { iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Edit' },
  { iconPath: new vscode.ThemeIcon('keyboard'), tooltip: 'Bind key' },
  { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete' },
];

interface Item extends vscode.QuickPickItem {
  cmd?: CustomCommand;
  action?: 'add' | 'io';
}

interface EntryPick extends vscode.QuickPickItem {
  cmd: CustomCommand;
}

interface CommandPick extends vscode.QuickPickItem {
  commandId?: string;
  manual?: boolean;
}

type Result =
  | { kind: 'run' | 'edit' | 'key' | 'remove'; cmd: CustomCommand }
  | { kind: 'add' | 'io' };

export async function showMainPicker(store: CommandStore): Promise<void> {
  for (;;) {
    const result = await pickOnce(store);
    if (!result) {
      return;
    }
    switch (result.kind) {
      case 'run':
        await new Promise(resolve => setTimeout(resolve, 40));
        await runEntry(result.cmd);
        return;
      case 'edit':
        await editCommand(store, result.cmd.id);
        break;
      case 'key':
        await bindKey(store, result.cmd.id);
        break;
      case 'remove':
        await removeCommand(store, result.cmd.id);
        break;
      case 'add':
        await addCommand(store);
        break;
      case 'io':
        await ioMenu(store);
        break;
    }
  }
}

function pickOnce(store: CommandStore): Promise<Result | undefined> {
  return new Promise(resolve => {
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = 'Command Shelf';
    qp.placeholder = 'Search by name or command ID, Enter to run; buttons: edit / bind key / delete';
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    qp.ignoreFocusOut = true;
    qp.items = buildItems(store);

    let closed = false;
    const finish = (result?: Result) => {
      if (closed) {
        return;
      }
      closed = true;
      qp.hide();
      resolve(result);
    };

    qp.onDidAccept(() => {
      const item = qp.selectedItems[0];
      if (!item) {
        finish();
        return;
      }
      if (item.action === 'add') {
        finish({ kind: 'add' });
        return;
      }
      if (item.action === 'io') {
        finish({ kind: 'io' });
        return;
      }
      if (item.cmd) {
        finish({ kind: 'run', cmd: item.cmd });
        return;
      }
      finish();
    });

    qp.onDidTriggerItemButton(event => {
      const item = event.item;
      if (!item.cmd) {
        return;
      }
      if (event.button === BUTTONS[RUN]) {
        finish({ kind: 'run', cmd: item.cmd });
      } else if (event.button === BUTTONS[EDIT]) {
        finish({ kind: 'edit', cmd: item.cmd });
      } else if (event.button === BUTTONS[KEY]) {
        finish({ kind: 'key', cmd: item.cmd });
      } else if (event.button === BUTTONS[DEL]) {
        finish({ kind: 'remove', cmd: item.cmd });
      }
    });

    qp.onDidHide(() => {
      if (!closed) {
        closed = true;
        resolve(undefined);
      }
      qp.dispose();
    });

    qp.show();
  });
}

function buildItems(store: CommandStore): Item[] {
  const items: Item[] = sortCommands(store.all()).map(cmd => ({
    label: cmd.name,
    description: cmd.command,
    detail: describe(cmd),
    buttons: BUTTONS,
    cmd,
  }));

  if (!items.length) {
    items.push({
      label: '$(info) No commands yet. Add one to get started.',
      action: 'add',
      alwaysShow: true,
    });
  }

  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: '$(add) Add command…', action: 'add', alwaysShow: true });
  items.push({
    label: '$(arrow-down) Import…   $(arrow-up) Export…',
    action: 'io',
    alwaysShow: true,
  });
  return items;
}

function describe(cmd: CustomCommand): string {
  const parts: string[] = [];
  if (cmd.group) {
    parts.push(cmd.group);
  }
  parts.push(cmd.scope === 'workspace' ? 'Workspace' : 'Global');
  if (cmd.args?.length) {
    parts.push(`args ${JSON.stringify(cmd.args)}`);
  }
  return parts.join(' · ');
}

function sortCommands(list: CustomCommand[]): CustomCommand[] {
  return [...list].sort(
    (a, b) =>
      (a.group ?? '~').localeCompare(b.group ?? '~') ||
      a.name.localeCompare(b.name),
  );
}

export async function runEntry(cmd: CustomCommand): Promise<void> {
  try {
    await vscode.commands.executeCommand(cmd.command, ...(cmd.args ?? []));
  } catch (err) {
    void vscode.window.showErrorMessage(
      `Failed to run "${cmd.name}" (${cmd.command}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function addCommand(store: CommandStore): Promise<void> {
  const picked = await pickCommandId();
  if (!picked) {
    return;
  }
  const name = await vscode.window.showInputBox({
    title: 'Add Command · Name',
    prompt: 'The name shown in the context menu and Command Palette',
    value: picked.title ?? '',
    valueSelection: [0, (picked.title ?? '').length],
    ignoreFocusOut: true,
    validateInput: value => (value.trim() ? undefined : 'Name cannot be empty'),
  });
  if (name === undefined) {
    return;
  }
  const scope = await pickScope();
  if (!scope) {
    return;
  }
  const finalName = uniqueName(store, name.trim(), scope);
  const cmd: NewCommand = { name: finalName, command: picked.command, group: picked.group };
  store.add(cmd, scope);
  void vscode.window.showInformationMessage(
    `Added "${finalName}" (${scope === 'global' ? 'global' : 'workspace'})`,
  );
}

async function pickCommandId(): Promise<
  { command: string; title?: string; group?: string } | undefined
> {
  const all = await vscode.commands.getCommands(true);
  const curatedIds = new Set(CURATED.map(item => item.command));
  const rest = all
    .filter(
      id =>
        !curatedIds.has(id) &&
        !id.startsWith('commandShelf.') &&
        !id.startsWith('_'),
    )
    .sort((a, b) => a.localeCompare(b));

  const items: CommandPick[] = [
    ...CURATED.map(item => ({
      label: item.title,
      description: item.command,
      detail: item.group,
      commandId: item.command,
    })),
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    ...rest.map(id => ({ label: id, commandId: id })),
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    { label: '$(pencil) Enter command ID manually…', manual: true, alwaysShow: true },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Add Command · Select a VSCode command',
    placeHolder: 'Search by title or command ID (for example revealDefinition)',
    matchOnDescription: true,
    matchOnDetail: true,
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }
  if (picked.manual) {
    const id = await vscode.window.showInputBox({
      title: 'Command ID',
      placeHolder: 'editor.action.revealDefinition',
      ignoreFocusOut: true,
      validateInput: value =>
        all.includes(value.trim()) ? undefined : 'This command ID is not available',
    });
    return id ? { command: id.trim() } : undefined;
  }
  if (!picked.commandId) {
    return undefined;
  }
  const curated = CURATED.find(item => item.command === picked.commandId);
  return { command: picked.commandId, title: curated?.title, group: curated?.group };
}

async function pickScope(): Promise<Scope | undefined> {
  if (!vscode.workspace.workspaceFolders?.length) {
    return 'global';
  }
  const items: vscode.QuickPickItem[] = [
    {
      label: 'Global',
      description: 'Available in all projects',
      detail: 'Stored in the extension global storage',
    },
    {
      label: 'Current Workspace',
      description: '.vscode/command-shelf.json',
      detail: 'Visible only in this folder; safe to commit',
    },
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Save to',
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }
  return picked.label === 'Global' ? 'global' : 'workspace';
}

function uniqueName(store: CommandStore, base: string, scope: Scope): string {
  const taken = new Set(
    store
      .all()
      .filter(item => item.scope === scope)
      .map(item => item.name.toLowerCase()),
  );
  if (!taken.has(base.toLowerCase())) {
    return base;
  }
  let n = 2;
  while (taken.has(`${base} (${n})`.toLowerCase())) {
    n += 1;
  }
  return `${base} (${n})`;
}

export async function editCommand(store: CommandStore, id?: string): Promise<void> {
  let cmd = id ? store.find(id) : undefined;
  if (!cmd) {
    cmd = await pickEntry(store, 'Edit Command · Select an entry');
  }
  if (!cmd) {
    return;
  }

  for (;;) {
    const fields: vscode.QuickPickItem[] = [
      { label: 'Name', description: cmd.name },
      { label: 'Command ID', description: cmd.command },
      { label: 'Arguments', description: cmd.args?.length ? JSON.stringify(cmd.args) : '(none)' },
      { label: 'Group', description: cmd.group ?? '(none)' },
      {
        label: `Move to ${cmd.scope === 'global' ? 'Workspace' : 'Global'}`,
        description:
          cmd.scope === 'global' ? 'Only visible in the current folder' : 'Available in all projects',
      },
      { label: '$(check) Done' },
    ];
    const field = await vscode.window.showQuickPick(fields, {
      title: `Edit "${cmd.name}"`,
      ignoreFocusOut: true,
    });
    if (!field || field.label.includes('Done')) {
      return;
    }

    if (field.label === 'Name') {
      const value = await vscode.window.showInputBox({
        title: 'Name',
        value: cmd.name,
        ignoreFocusOut: true,
        validateInput: input => (input.trim() ? undefined : 'Name cannot be empty'),
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, name: value.trim() };
      store.update(cmd);
    } else if (field.label === 'Command ID') {
      const all = await vscode.commands.getCommands(true);
      const value = await vscode.window.showInputBox({
        title: 'Command ID',
        value: cmd.command,
        ignoreFocusOut: true,
        validateInput: input =>
          all.includes(input.trim()) ? undefined : 'This command ID is not available',
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, command: value.trim() };
      store.update(cmd);
    } else if (field.label === 'Arguments') {
      const value = await vscode.window.showInputBox({
        title: 'Arguments (JSON array; empty means no arguments)',
        value: cmd.args?.length ? JSON.stringify(cmd.args) : '',
        placeHolder: '["editor.fontSize"]',
        ignoreFocusOut: true,
        validateInput: validateArgs,
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, args: parseArgs(value) };
      store.update(cmd);
    } else if (field.label === 'Group') {
      const value = await vscode.window.showInputBox({
        title: 'Group (empty means no group)',
        value: cmd.group ?? '',
        ignoreFocusOut: true,
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, group: value.trim() || undefined };
      store.update(cmd);
    } else if (field.label.startsWith('Move to ')) {
      const target: Scope = cmd.scope === 'global' ? 'workspace' : 'global';
      if (target === 'workspace' && !vscode.workspace.workspaceFolders?.length) {
        void vscode.window.showWarningMessage('Open a folder before moving an entry to workspace scope.');
        continue;
      }
      store.remove(cmd);
      cmd = { ...cmd, scope: target };
      store.update(cmd);
    }
  }
}

function validateArgs(value: string): string | undefined {
  const text = value.trim();
  if (!text) {
    return undefined;
  }
  try {
    return Array.isArray(JSON.parse(text)) ? undefined : 'Must be a JSON array';
  } catch {
    return 'JSON parse failed';
  }
}

function parseArgs(value: string): unknown[] | undefined {
  const text = value.trim();
  return text ? (JSON.parse(text) as unknown[]) : undefined;
}

async function pickEntry(
  store: CommandStore,
  title: string,
): Promise<CustomCommand | undefined> {
  const items: EntryPick[] = sortCommands(store.all()).map(cmd => ({
    label: cmd.name,
    description: cmd.command,
    detail: describe(cmd),
    cmd,
  }));
  if (!items.length) {
    void vscode.window.showInformationMessage('No shelf commands yet.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(items, {
    title,
    matchOnDescription: true,
    ignoreFocusOut: true,
  });
  return picked?.cmd;
}

export async function removeCommand(store: CommandStore, id?: string): Promise<void> {
  let cmd = id ? store.find(id) : undefined;
  if (!cmd) {
    cmd = await pickEntry(store, 'Delete Command · Select an entry');
  }
  if (!cmd) {
    return;
  }
  const confirm = vscode.workspace
    .getConfiguration('commandShelf')
    .get<boolean>('confirmDelete', true);
  if (confirm) {
    const answer = await vscode.window.showWarningMessage(
      `Delete "${cmd.name}"?`,
      { modal: true, detail: `${cmd.command} (${cmd.scope})` },
      'Delete',
    );
    if (answer !== 'Delete') {
      return;
    }
  }
  store.remove(cmd);
  void vscode.window.showInformationMessage(`Deleted "${cmd.name}"`);
}

export async function bindKey(store: CommandStore, id?: string): Promise<void> {
  let cmd = id ? store.find(id) : undefined;
  if (!cmd) {
    cmd = await pickEntry(store, 'Bind Keybinding · Select an entry');
  }
  if (!cmd) {
    return;
  }
  await vscode.commands.executeCommand(
    'workbench.action.openGlobalKeybindings',
    `@command:commandShelf.dyn.${cmd.id}`,
  );
  const action = await vscode.window.showInformationMessage(
    `Keyboard Shortcuts opened for "Shelf: ${cmd.name}".`,
    'Copy Command ID',
  );
  if (action === 'Copy Command ID') {
    await vscode.env.clipboard.writeText(`commandShelf.dyn.${cmd.id}`);
    void vscode.window.showInformationMessage('Command ID copied.');
  }
}

async function ioMenu(store: CommandStore): Promise<void> {
  const picked = await vscode.window.showQuickPick(
    [
      { label: '$(arrow-down) Import…', description: 'Import commands from a JSON file' },
      { label: '$(arrow-up) Export…', description: 'Export all commands to JSON' },
    ],
    { title: 'Import / Export', ignoreFocusOut: true },
  );
  if (!picked) {
    return;
  }
  if (picked.label.includes('Import')) {
    await importCommands(store);
  } else {
    await exportCommands(store);
  }
}

export async function exportCommands(store: CommandStore): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(os.homedir(), `command-shelf-${stamp}.json`)),
    filters: { JSON: ['json'] },
    title: 'Export Shelf Commands',
  });
  if (!target) {
    return;
  }
  const commands = store.all().map(({ scope: _scope, ...rest }) => rest);
  fs.writeFileSync(
    target.fsPath,
    JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), commands },
      null,
      2,
    ),
    'utf8',
  );
  void vscode.window.showInformationMessage(`Exported ${commands.length} commands.`);
}

export async function importCommands(store: CommandStore): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { JSON: ['json'] },
    title: 'Import Shelf Commands',
  });
  if (!picked?.length) {
    return;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(picked[0].fsPath, 'utf8'));
  } catch (err) {
    void vscode.window.showErrorMessage(
      `Read failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }

  const list: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { commands?: unknown })?.commands)
      ? ((raw as { commands: unknown[] }).commands)
      : [];
  const incoming: CustomCommand[] = [];
  for (const entry of list) {
    const item = entry as Record<string, unknown>;
    if (!item || typeof item.name !== 'string' || typeof item.command !== 'string') {
      continue;
    }
    const name = item.name.trim();
    const command = item.command.trim();
    if (!name || !command) {
      continue;
    }
    incoming.push({
      id: typeof item.id === 'string' && item.id ? item.id : newId(),
      name,
      command,
      args: Array.isArray(item.args) ? item.args : undefined,
      group: typeof item.group === 'string' && item.group ? item.group : undefined,
      scope: 'global',
    });
  }
  if (!incoming.length) {
    void vscode.window.showWarningMessage('No importable commands found in the file.');
    return;
  }

  const mode = await vscode.window.showQuickPick(
    [
      { label: 'Merge', description: 'Keep existing entries; duplicated IDs get new IDs' },
      { label: 'Replace', description: 'Clear the global list before importing' },
    ],
    { title: `Import ${incoming.length} commands`, ignoreFocusOut: true },
  );
  if (!mode) {
    return;
  }

  if (mode.label === 'Replace') {
    store.replaceGlobal(incoming);
  } else {
    const globalItems = store.all().filter(item => item.scope === 'global');
    const existing = new Set(globalItems.map(item => item.id));
    const merged = [
      ...globalItems,
      ...incoming.map(item => (existing.has(item.id) ? { ...item, id: newId() } : item)),
    ];
    store.replaceGlobal(merged);
  }
  void vscode.window.showInformationMessage(`Imported ${incoming.length} commands.`);
}
