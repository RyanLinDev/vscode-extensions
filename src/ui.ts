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
  { iconPath: new vscode.ThemeIcon('play'), tooltip: '运行' },
  { iconPath: new vscode.ThemeIcon('edit'), tooltip: '编辑' },
  { iconPath: new vscode.ThemeIcon('keyboard'), tooltip: '绑定快捷键' },
  { iconPath: new vscode.ThemeIcon('trash'), tooltip: '删除' },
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
    qp.title = '命令架';
    qp.placeholder = '搜索名字或命令 ID，回车运行；右侧按钮可编辑 / 绑键 / 删除';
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
      label: '$(info) 还没有命令，先新增一条',
      action: 'add',
      alwaysShow: true,
    });
  }

  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: '$(add) 新增命令…', action: 'add', alwaysShow: true });
  items.push({
    label: '$(arrow-down) 导入…   $(arrow-up) 导出…',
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
  parts.push(cmd.scope === 'workspace' ? '工作区' : '全局');
  if (cmd.args?.length) {
    parts.push(`参数 ${JSON.stringify(cmd.args)}`);
  }
  return parts.join(' · ');
}

function sortCommands(list: CustomCommand[]): CustomCommand[] {
  return [...list].sort(
    (a, b) =>
      (a.group ?? '~').localeCompare(b.group ?? '~', 'zh') ||
      a.name.localeCompare(b.name, 'zh'),
  );
}

export async function runEntry(cmd: CustomCommand): Promise<void> {
  try {
    await vscode.commands.executeCommand(cmd.command, ...(cmd.args ?? []));
  } catch (err) {
    void vscode.window.showErrorMessage(
      `「${cmd.name}」执行失败：${cmd.command} — ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function addCommand(store: CommandStore): Promise<void> {
  const picked = await pickCommandId();
  if (!picked) {
    return;
  }
  const name = await vscode.window.showInputBox({
    title: '新增命令 · 名称',
    prompt: '显示在右键菜单和命令面板里的名字',
    value: picked.title ?? '',
    valueSelection: [0, (picked.title ?? '').length],
    ignoreFocusOut: true,
    validateInput: value => (value.trim() ? undefined : '名称不能为空'),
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
    `已新增「${finalName}」（${scope === 'global' ? '全局' : '工作区'}）`,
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
    { label: '$(pencil) 手动输入命令 ID…', manual: true, alwaysShow: true },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: '新增命令 · 选择 VSCode 命令',
    placeHolder: '搜索中文名或命令 ID（例如 revealDefinition）',
    matchOnDescription: true,
    matchOnDetail: true,
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }
  if (picked.manual) {
    const id = await vscode.window.showInputBox({
      title: '命令 ID',
      placeHolder: 'editor.action.revealDefinition',
      ignoreFocusOut: true,
      validateInput: value =>
        all.includes(value.trim()) ? undefined : '当前环境没有这个命令 ID',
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
      label: '全局',
      description: '所有项目可用',
      detail: '保存在扩展的全局存储里',
    },
    {
      label: '当前工作区',
      description: '.vscode/command-shelf.json',
      detail: '只在当前文件夹可见，可随仓库提交',
    },
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: '保存到',
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }
  return picked.label === '全局' ? 'global' : 'workspace';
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
    cmd = await pickEntry(store, '编辑命令 · 选择条目');
  }
  if (!cmd) {
    return;
  }

  for (;;) {
    const fields: vscode.QuickPickItem[] = [
      { label: '名称', description: cmd.name },
      { label: '命令 ID', description: cmd.command },
      { label: '参数', description: cmd.args?.length ? JSON.stringify(cmd.args) : '（无）' },
      { label: '分组', description: cmd.group ?? '（无）' },
      {
        label: `移动到${cmd.scope === 'global' ? '工作区' : '全局'}`,
        description:
          cmd.scope === 'global' ? '改为仅当前工作区可见' : '改为所有项目可用',
      },
      { label: '$(check) 完成' },
    ];
    const field = await vscode.window.showQuickPick(fields, {
      title: `编辑「${cmd.name}」`,
      ignoreFocusOut: true,
    });
    if (!field || field.label.includes('完成')) {
      return;
    }

    if (field.label === '名称') {
      const value = await vscode.window.showInputBox({
        title: '名称',
        value: cmd.name,
        ignoreFocusOut: true,
        validateInput: input => (input.trim() ? undefined : '名称不能为空'),
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, name: value.trim() };
      store.update(cmd);
    } else if (field.label === '命令 ID') {
      const all = await vscode.commands.getCommands(true);
      const value = await vscode.window.showInputBox({
        title: '命令 ID',
        value: cmd.command,
        ignoreFocusOut: true,
        validateInput: input =>
          all.includes(input.trim()) ? undefined : '当前环境没有这个命令 ID',
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, command: value.trim() };
      store.update(cmd);
    } else if (field.label === '参数') {
      const value = await vscode.window.showInputBox({
        title: '参数（JSON 数组，留空表示无参数）',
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
    } else if (field.label === '分组') {
      const value = await vscode.window.showInputBox({
        title: '分组（留空表示不分组）',
        value: cmd.group ?? '',
        ignoreFocusOut: true,
      });
      if (value === undefined) {
        continue;
      }
      cmd = { ...cmd, group: value.trim() || undefined };
      store.update(cmd);
    } else if (field.label.startsWith('移动到')) {
      const target: Scope = cmd.scope === 'global' ? 'workspace' : 'global';
      if (target === 'workspace' && !vscode.workspace.workspaceFolders?.length) {
        void vscode.window.showWarningMessage('当前没有打开文件夹，无法移动到工作区');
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
    return Array.isArray(JSON.parse(text)) ? undefined : '必须是 JSON 数组';
  } catch {
    return 'JSON 解析失败';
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
    void vscode.window.showInformationMessage('还没有自定义命令');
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
    cmd = await pickEntry(store, '删除命令 · 选择条目');
  }
  if (!cmd) {
    return;
  }
  const confirm = vscode.workspace
    .getConfiguration('commandShelf')
    .get<boolean>('confirmDelete', true);
  if (confirm) {
    const answer = await vscode.window.showWarningMessage(
      `删除「${cmd.name}」？`,
      { modal: true, detail: `${cmd.command}（${cmd.scope === 'global' ? '全局' : '工作区'}）` },
      '删除',
    );
    if (answer !== '删除') {
      return;
    }
  }
  store.remove(cmd);
  void vscode.window.showInformationMessage(`已删除「${cmd.name}」`);
}

export async function bindKey(store: CommandStore, id?: string): Promise<void> {
  let cmd = id ? store.find(id) : undefined;
  if (!cmd) {
    cmd = await pickEntry(store, '绑定快捷键 · 选择条目');
  }
  if (!cmd) {
    return;
  }
  await vscode.commands.executeCommand(
    'workbench.action.openGlobalKeybindings',
    `@command:commandShelf.dyn.${cmd.id}`,
  );
  const action = await vscode.window.showInformationMessage(
    `已打开快捷键设置并定位到「自定义: ${cmd.name}」`,
    '复制命令 ID',
  );
  if (action === '复制命令 ID') {
    await vscode.env.clipboard.writeText(`commandShelf.dyn.${cmd.id}`);
    void vscode.window.showInformationMessage('命令 ID 已复制');
  }
}

async function ioMenu(store: CommandStore): Promise<void> {
  const picked = await vscode.window.showQuickPick(
    [
      { label: '$(arrow-down) 导入…', description: '从 JSON 文件导入到全局' },
      { label: '$(arrow-up) 导出…', description: '导出全部命令到 JSON' },
    ],
    { title: '导入 / 导出', ignoreFocusOut: true },
  );
  if (!picked) {
    return;
  }
  if (picked.label.includes('导入')) {
    await importCommands(store);
  } else {
    await exportCommands(store);
  }
}

export async function exportCommands(store: CommandStore): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(os.homedir(), `custom-commands-${stamp}.json`)),
    filters: { JSON: ['json'] },
    title: '导出自定义命令',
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
  void vscode.window.showInformationMessage(`已导出 ${commands.length} 条命令`);
}

export async function importCommands(store: CommandStore): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { JSON: ['json'] },
    title: '导入自定义命令',
  });
  if (!picked?.length) {
    return;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(picked[0].fsPath, 'utf8'));
  } catch (err) {
    void vscode.window.showErrorMessage(
      `读取失败：${err instanceof Error ? err.message : String(err)}`,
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
    void vscode.window.showWarningMessage('文件里没有可导入的命令');
    return;
  }

  const mode = await vscode.window.showQuickPick(
    [
      { label: '合并', description: '保留现有条目，重复 id 自动换新 id' },
      { label: '替换', description: '清空全局列表后导入' },
    ],
    { title: `导入 ${incoming.length} 条命令`, ignoreFocusOut: true },
  );
  if (!mode) {
    return;
  }

  if (mode.label === '替换') {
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
  void vscode.window.showInformationMessage(`已导入 ${incoming.length} 条命令`);
}
