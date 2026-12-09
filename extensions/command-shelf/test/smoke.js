/* Minimal store smoke test with a stubbed `vscode` module. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = fn => {
      this.listeners.push(fn);
      return { dispose: () => {} };
    };
  }
  fire() {
    for (const fn of this.listeners) fn();
  }
  dispose() {}
}

const vscode = {
  EventEmitter,
  Uri: { file: p => ({ fsPath: p, path: p }) },
  RelativePattern: class {
    constructor(base, pattern) {
      this.base = base;
      this.pattern = pattern;
    }
  },
  workspace: {
    workspaceFolders: undefined,
    createFileSystemWatcher: () => ({
      onDidChange() {},
      onDidCreate() {},
      onDidDelete() {},
      dispose() {},
    }),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  },
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, ...rest);
};

const { CommandStore } = require('../out/store.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cqc-'));
const globalDir = path.join(root, 'global');
const wsDir = path.join(root, 'ws');
fs.mkdirSync(wsDir, { recursive: true });

const logs = [];
const out = { appendLine: line => logs.push(line) };
const context = { globalStorageUri: { fsPath: globalDir } };

const store = new CommandStore(context, out);
assert.strictEqual(store.all().length, 0, 'starts empty');

const added = store.add(
  { name: 'Go to Definition', command: 'editor.action.revealDefinition', group: 'Navigation' },
  'global',
);
const globalFile = path.join(globalDir, 'command-shelf.json');
assert.ok(fs.existsSync(globalFile), 'global file written');
assert.strictEqual(JSON.parse(fs.readFileSync(globalFile, 'utf8')).commands.length, 1);

const reloaded = new CommandStore(context, out);
assert.strictEqual(reloaded.all().length, 1, 'reloads one entry');
assert.strictEqual(reloaded.all()[0].name, 'Go to Definition');
assert.strictEqual(reloaded.all()[0].scope, 'global');

reloaded.update({ ...reloaded.all()[0], name: 'Go to Definition (edited)' });
assert.strictEqual(new CommandStore(context, out).all()[0].name, 'Go to Definition (edited)');

fs.writeFileSync(globalFile, '{ broken json', 'utf8');
const corrupt = new CommandStore(context, out);
assert.strictEqual(corrupt.all().length, 0, 'corrupt file degrades to empty');
assert.ok(logs.some(line => line.includes('[warn]')), 'corrupt file logged a warning');

vscode.workspace.workspaceFolders = [{ uri: { fsPath: wsDir } }];
const wsStore = new CommandStore(context, out);
wsStore.add({ name: 'Split Editor', command: 'workbench.action.splitEditor' }, 'workspace');
const wsFile = path.join(wsDir, '.vscode', 'command-shelf.json');
assert.ok(fs.existsSync(wsFile), 'workspace file written');
assert.strictEqual(new CommandStore(context, out).all().filter(c => c.scope === 'workspace').length, 1);

const wsEntry = new CommandStore(context, out).all().find(c => c.scope === 'workspace');
new CommandStore(context, out).remove(wsEntry);
assert.strictEqual(new CommandStore(context, out).all().length, 0, 'remove deletes the entry');

fs.rmSync(root, { recursive: true, force: true });
console.log('store smoke test: OK');
