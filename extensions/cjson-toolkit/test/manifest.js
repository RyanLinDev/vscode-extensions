'use strict';

/**
 * 清单体检：package.json 里的 contributes 是一堆用字符串互相引用的东西
 * （菜单/快捷键引用命令名、activationEvents 引用命令名），合并两个插件时
 * 最容易在这里掉字段或留下死引用 —— 而这种错 vsce 不会拦，装上去才现形。
 */

const { test, check, equal, run } = require('./tape.js');
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');

const commandIds = new Set(pkg.contributes.commands.map((c) => c.command));

test('每条命令都要有 activationEvents 入口', () => {
  const events = new Set(pkg.activationEvents || []);
  for (const command of pkg.contributes.commands) {
    check(events.has(`onCommand:${command.command}`), `命令 ${command.command} 没有对应的 activationEvents`);
  }
});

test('菜单 / 快捷键引用的命令都必须真的存在', () => {
  const refs = [];
  for (const [where, items] of Object.entries(pkg.contributes.menus || {})) {
    for (const item of items) {
      refs.push([`menus.${where}`, item.command]);
    }
  }
  for (const binding of pkg.contributes.keybindings || []) {
    refs.push(['keybindings', binding.command]);
  }
  check(refs.length > 0, '清单里一条菜单/快捷键都没有？八成是掉字段了');
  for (const [where, command] of refs) {
    check(commandIds.has(command), `${where} 引用了不存在的命令 ${command}`);
  }
});

test('标题栏只有一个按钮：cjsonToolkit.menu，图标 $(json)', () => {
  const titleMenus = pkg.contributes.menus['editor/title'] || [];
  equal(titleMenus.length, 1, '标题栏只该挂一个入口（多了会挤掉别的插件的图标）');
  equal(titleMenus[0].command, 'cjsonToolkit.menu', '标题栏入口');
  const menu = pkg.contributes.commands.find((c) => c.command === 'cjsonToolkit.menu');
  check(menu !== undefined, '菜单命令必须在 commands 里声明');
  equal(menu.icon, '$(json)', '菜单按钮沿用原来的 {} 图标');
  check(
    String(titleMenus[0].when).includes('editorHasSelection') && String(titleMenus[0].when).includes('json'),
    `一个按钮要覆盖所有场景，when 条件不能太窄：${titleMenus[0].when}`,
  );
});

test('工具箱菜单里的每一项都是真命令（菜单不能引用不存在的功能）', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.ts'), 'utf8');
  const block = source.slice(source.indexOf('TOOLBOX_ACTIONS'), source.indexOf('function toolboxItems'));
  const ids = [...block.matchAll(/id: '(cjsonToolkit\.\w+)'/g)].map((m) => m[1]);
  equal(ids.length, 7, `菜单里应恰好有七项，实际 ${ids.length}：${ids.join(', ')}`);
  for (const id of ids) {
    check(commandIds.has(id), `菜单引用了不存在的命令 ${id}`);
  }
});

test('两个面板命令必须带图标（合并时掉过 $(json)）', () => {
  const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
  check(byId.get('cjsonToolkit.openGenerator')?.icon === '$(code)', 'JSON → C 面板命令缺 $(code) 图标');
  check(byId.get('cjsonToolkit.previewJson')?.icon === '$(json)', 'C → JSON 面板命令缺 $(json) 图标');
  check(byId.get('cjsonToolkit.openKeyAccess')?.icon === '$(symbol-field)', '取值面板命令缺 $(symbol-field) 图标');
});

test('挂到编辑器标题栏的命令都必须有图标（没图标的按钮等于没名字）', () => {
  const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
  const titleMenus = pkg.contributes.menus['editor/title'] || [];
  check(titleMenus.length > 0, '标题栏菜单不该是空的');
  for (const item of titleMenus) {
    const command = byId.get(item.command);
    check(command !== undefined, `标题栏引用了不存在的命令 ${item.command}`);
    check(typeof command.icon === 'string' && command.icon.startsWith('$('), `${item.command} 挂标题栏但没有图标`);
  }
});

test('三个功能七条命令都齐（不能只剩一半）', () => {
  for (const id of [
    'cjsonToolkit.openGenerator',
    'cjsonToolkit.previewJson',
    'cjsonToolkit.openKeyAccess',
    'cjsonToolkit.jsonToC',
    'cjsonToolkit.jsonToCClipboard',
    'cjsonToolkit.keyAccess',
    'cjsonToolkit.keyAccessClipboard',
  ]) {
    check(commandIds.has(id), `缺少命令 ${id}`);
  }
});

test('右键菜单里三个方向的入口都在', () => {
  const context = (pkg.contributes.menus['editor/context'] || []).map((m) => m.command);
  check(context.includes('cjsonToolkit.jsonToC'), '右键菜单缺"选中 JSON → 生成 C 代码"');
  check(context.includes('cjsonToolkit.previewJson'), '右键菜单缺"C 代码 → JSON 预览"');
  check(context.includes('cjsonToolkit.keyAccess'), '右键菜单缺"选键生成取值代码（插入）"');
  check(context.includes('cjsonToolkit.keyAccessClipboard'), '右键菜单缺"选键生成取值代码（复制）"');
});

test('源码里读的每个设置项都在 package.json 里声明了（防拼错）', () => {
  const configSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'config.ts'), 'utf8');
  const declared = new Set(Object.keys(pkg.contributes.configuration.properties));
  const used = [...configSource.matchAll(/cfg\.get<[^>]*>\('([^']+)'/g)].map((m) => m[1]);
  check(used.length >= 10, `config.ts 里读到的设置项太少（${used.length}），八成是正则没匹配上`);
  for (const name of used) {
    check(declared.has(`cjsonToolkit.${name}`), `config.ts 读了 cjsonToolkit.${name}，但 package.json 里没声明`);
  }
});

test('@types/vscode 不能高于 engines.vscode（vsce 会拒包）', () => {
  const minorOf = (spec) => {
    const m = String(spec).match(/(\d+)\.(\d+)/);
    return m ? Number(m[1]) * 1000 + Number(m[2]) : Number.NaN;
  };
  const types = minorOf(pkg.devDependencies['@types/vscode']);
  const engines = minorOf(pkg.engines.vscode);
  check(!Number.isNaN(types) && !Number.isNaN(engines), 'engines/@types 版本号解析失败');
  check(types <= engines, `@types/vscode(${pkg.devDependencies['@types/vscode']}) 高于 engines.vscode(${pkg.engines.vscode})，vsce 会拒绝打包`);
});

run('清单体检（package.json contributes 自洽性）');
