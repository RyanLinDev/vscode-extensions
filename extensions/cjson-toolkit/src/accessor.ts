/**
 * 取值代码生成器（第三个功能）：给一段 JSON + 一个键路径（`can.bitrate`、`msg.list[*].role`），
 * 生成「把这个键的值取出来」的 C 代码 —— 也就是生成方向的反向操作：
 * 生成器负责「拼 JSON 发出去」，这里负责「从收到的 JSON 里把字段读出来」。
 *
 * 三种风格（面板与设置里都能选）：
 *   guard    逐级判空：每级一个变量 + 显式检查，缺失时按 options.missing 处理
 *            （return 表达式 / goto 标签 / 用默认值继续），嵌入式里最稳的那种
 *   compact  紧凑链式：每级一行 `父 ? 取子 : NULL`，末尾一次类型校验 + 默认值兜底，不提前返回
 *   direct   一条到底：单表达式直接取值，不判空（注释里写明风险），临时脚本/已知必有时用
 *
 * 三条硬规则：
 *   1. 取到 NULL 或类型不符都算「缺失」—— cJSON 的 Get* 系列对错误的父节点返回 NULL，
 *      但返回非 NULL 也不代表类型对（键存在但是个对象），所以每级都要 cJSON_IsXxx 校验；
 *   2. 键名一律用 cString() 输出，与生成器/反解器共用同一套字面量转义（否则中文键、
 *      `\xNN` 断字面量那套写法三边对不上）；
 *   3. 变量名从键名派生并去重，键名本身永远按原文输出，不受影响。
 *
 * 不依赖 vscode，可在扩展宿主与 node CLI 中共用。
 */

import { JsonNode } from './jsonParser';
import { PointerStyle, cString, sanitizeName } from './generator';

export type AccessStyle = 'guard' | 'compact' | 'direct';
export type MissingAction = 'return' | 'goto' | 'default';
export type ValueType = 'auto' | 'string' | 'int' | 'double' | 'bool' | 'null' | 'object' | 'array';
/** auto 解析之后真正落地的类型 */
export type ResolvedType = Exclude<ValueType, 'auto'>;

export interface AccessOptions {
  /** 根变量名（通常就是 cJSON_Parse 的返回值），默认 root */
  rootVar: string;
  /** 一级缩进，默认 4 个空格 */
  indent: string;
  /** right → cJSON* x（默认），left → cJSON *x */
  pointerStyle: PointerStyle;
  /** true → cJSON_GetObjectItemCaseSensitive（默认，cJSON 官方推荐），false → cJSON_GetObjectItem */
  caseSensitive: boolean;
  style: AccessStyle;
  /** 缺失处理，仅 guard 风格生效 */
  missing: MissingAction;
  /** missing === 'return' 时的返回表达式，默认 ESP_ERR_INVALID_ARG */
  returnExpr: string;
  /** missing === 'goto' 时跳转的标签，默认 fail */
  gotoLabel: string;
  /** 缺失时用的默认值表达式；留空则按类型给（字符串 NULL、数字 0、bool false） */
  defaultExpr: string;
  /** 取值结果变量名；留空则按路径自动派生（bitrate → bitrate_val） */
  varName: string;
  /** 目标类型，auto 按键在 JSON 里的实际类型推断 */
  type: ValueType;
  /** 目标类型是数组时，额外生成 int x_len = cJSON_GetArraySize(x); */
  arraySize: boolean;
  /** 非 ASCII 字符转成 \xNN 转义，默认保留 UTF-8 原文 */
  escapeNonAscii: boolean;
}

export const DEFAULT_ACCESS_OPTIONS: AccessOptions = {
  rootVar: 'root',
  indent: '    ',
  pointerStyle: 'right',
  caseSensitive: true,
  style: 'guard',
  missing: 'return',
  returnExpr: 'ESP_ERR_INVALID_ARG',
  gotoLabel: 'fail',
  defaultExpr: '',
  varName: '',
  type: 'auto',
  arraySize: true,
  escapeNonAscii: false,
};

export interface AccessResult {
  /** 生成的 C 代码（以换行结尾） */
  code: string;
  /** 不影响正确性但值得看一眼的提醒 */
  warnings: string[];
  /** 最终取值类型（auto 已解析） */
  type: ResolvedType;
  /** 取值结果变量名 */
  valueVar: string;
  /** 归一化后的键路径（回显用） */
  path: string;
}

/** 用户输入有毛病（路径不存在、类型不匹配、推不出类型）时抛这个，消息直接给用户看 */
export class AccessError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AccessError';
  }
}

/* ───────────────────────── 键路径 ───────────────────────── */

export interface KeySeg {
  kind: 'key';
  key: string;
}

export interface IndexSeg {
  kind: 'index';
  /** 下标表达式：字面量（0、12）或变量（i、idx） */
  expr: string;
}

/** `[*]`：数组的每个元素（生成循环） */
export interface EachSeg {
  kind: 'each';
}

export type PathSeg = KeySeg | IndexSeg | EachSeg;

const STOP_CHARS = new Set(['.', '[', ']', '"', "'"]);

/** 读一段引号包裹的键名，返回文本与下一个位置（支持 \" \\ \' 转义） */
function readQuoted(src: string, at: number): { text: string; next: number } {
  const quote = src[at];
  let i = at + 1;
  let text = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length) {
      const n = src[i + 1];
      text += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
      i += 2;
      continue;
    }
    if (c === quote) {
      return { text, next: i + 1 };
    }
    text += c;
    i++;
  }
  throw new AccessError(`键路径里的引号没有闭合：${src.slice(at)}`);
}

function findBracketEnd(src: string, open: number): number {
  let i = open + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'") {
      i = readQuoted(src, i).next;
      continue;
    }
    if (c === ']') {
      return i;
    }
    i++;
  }
  throw new AccessError(`键路径里的 "[" 没有闭合：${src.slice(open)}`);
}

/** `"a.b"` / `'a.b'` → a.b；不是引号包裹则返回 null */
function unquote(inner: string): string | null {
  if (inner.length < 2) {
    return null;
  }
  const quote = inner[0];
  if ((quote !== '"' && quote !== "'") || inner[inner.length - 1] !== quote) {
    return null;
  }
  return readQuoted(inner, 0).text;
}

/**
 * 解析键路径。写法：
 *   can.bitrate            嵌套对象
 *   tags[0].name           数组下标（数字或变量都行）
 *   messages[*].content    [*] = 遍历每个元素（生成 cJSON_ArrayForEach 循环）
 *   ["a.b"].x              键名里有点/方括号时用引号包起来
 *   空字符串                表示根节点本身
 */
export function parsePath(path: string): PathSeg[] {
  const src = path.trim();
  const segs: PathSeg[] = [];
  if (src === '') {
    return segs;
  }
  let i = 0;
  let needSeg = true;
  while (i < src.length) {
    const c = src[i];
    if (c === '.') {
      if (needSeg) {
        throw new AccessError(`键路径 "${src}" 里有空路径段（开头/连续的点或结尾的点）`);
      }
      i++;
      needSeg = true;
      continue;
    }
    if (c === ']') {
      throw new AccessError(`键路径 "${src}" 里有多余的 "]"`);
    }
    if (c === '[') {
      const close = findBracketEnd(src, i);
      const inner = src.slice(i + 1, close).trim();
      if (inner === '*') {
        segs.push({ kind: 'each' });
      } else {
        const quoted = unquote(inner);
        if (quoted !== null) {
          segs.push({ kind: 'key', key: quoted });
        } else if (inner === '') {
          throw new AccessError('[] 里要有下标数字、下标变量或 *');
        } else {
          segs.push({ kind: 'index', expr: inner });
        }
      }
      i = close + 1;
      needSeg = false;
      continue;
    }
    if (c === '"' || c === "'") {
      const read = readQuoted(src, i);
      segs.push({ kind: 'key', key: read.text });
      i = read.next;
      needSeg = false;
      continue;
    }
    const start = i;
    while (i < src.length && !STOP_CHARS.has(src[i])) {
      i++;
    }
    const raw = src.slice(start, i);
    if (raw === '') {
      throw new AccessError(`键路径 "${src}" 解析不下去（第 ${i + 1} 个字符附近）`);
    }
    segs.push({ kind: 'key', key: raw });
    needSeg = false;
  }
  if (needSeg) {
    throw new AccessError(`键路径 "${src}" 不能以 "." 结尾`);
  }
  return segs;
}

/** 键名压成可读文本：能用裸名字就用，含点/方括号/引号/空格则写成 ["..."] */
function keyText(key: string): string {
  if (/^[^\s.[\]"']+$/.test(key)) {
    return key;
  }
  return `["${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

/** 路径回显：can.bitrate / tags[0] / messages[*].content */
export function formatPath(segs: PathSeg[]): string {
  let out = '';
  for (const seg of segs) {
    if (seg.kind === 'key') {
      const text = keyText(seg.key);
      out += out !== '' && text.startsWith('[') === false ? `.${text}` : text;
    } else if (seg.kind === 'index') {
      out += `[${seg.expr}]`;
    } else {
      out += '[*]';
    }
  }
  return out;
}

/* ───────────────────────── 键清单（面板的树 / 命令的快速选择） ───────────────────────── */

export type JsonKindName = 'string' | 'number' | 'bool' | 'null' | 'object' | 'array';
export type NodeKind = JsonKindName | 'unknown';

export interface KeyInfo {
  /** 键路径，直接喂给 generateAccessor */
  path: string;
  /** 该路径在 JSON 里的类型 */
  kind: JsonKindName;
  /** 值预览（短） */
  preview: string;
  /** 路径里带 [*]，点它生成的是循环取值代码 */
  loop: boolean;
  /** 显示层级（根的第一层为 0） */
  depth: number;
}

export interface CollectOptions {
  maxKeys?: number;
  maxDepth?: number;
}

export function nodeKindOf(node: JsonNode | null): NodeKind {
  return node === null ? 'unknown' : node.kind;
}

function kindLabel(kind: NodeKind): string {
  switch (kind) {
    case 'string':
      return '字符串';
    case 'number':
      return '数字';
    case 'bool':
      return '布尔';
    case 'null':
      return 'null';
    case 'object':
      return '对象';
    case 'array':
      return '数组';
    default:
      return '未知类型';
  }
}

function typeLabel(type: ResolvedType): string {
  switch (type) {
    case 'string':
      return '字符串';
    case 'int':
      return 'int';
    case 'double':
      return 'double';
    case 'bool':
      return 'bool';
    case 'null':
      return '是否 null（bool）';
    case 'object':
      return '对象节点';
    case 'array':
      return '数组节点';
  }
}

function previewOf(node: JsonNode): string {
  switch (node.kind) {
    case 'string': {
      const text = node.value.length > 28 ? `${node.value.slice(0, 28)}…` : node.value;
      return `"${text}"`;
    }
    case 'number':
      return node.raw;
    case 'bool':
    case 'null':
      return node.raw;
    case 'object':
      return node.entries.length === 0 ? '{ }' : `{${node.entries.length} 个键}`;
    case 'array':
      return node.items.length === 0 ? '[ ]' : `[${node.items.length} 项]`;
  }
}

/**
 * 列出 JSON 里所有可取的键路径（点它就能生成取值代码）。
 * 数组会给出两个变体：`arr[0]`（取第一个）和 `arr[*]`（遍历每个元素）。
 */
export function collectKeys(root: JsonNode, options: CollectOptions = {}): KeyInfo[] {
  const maxKeys = options.maxKeys ?? 400;
  const maxDepth = options.maxDepth ?? 10;
  const out: KeyInfo[] = [];

  const push = (node: JsonNode, segs: PathSeg[]): void => {
    if (out.length >= maxKeys) {
      return;
    }
    out.push({
      path: formatPath(segs),
      kind: node.kind,
      preview: previewOf(node),
      loop: segs.some((s) => s.kind === 'each'),
      depth: Math.max(0, segs.length - 1),
    });
    if (segs.length <= maxDepth && (node.kind === 'object' || node.kind === 'array')) {
      walk(node, segs);
    }
  };

  const walk = (node: JsonNode, segs: PathSeg[]): void => {
    if (out.length >= maxKeys || segs.length > maxDepth) {
      return;
    }
    if (node.kind === 'object') {
      for (const entry of node.entries) {
        push(entry.value, [...segs, { kind: 'key', key: entry.key }]);
      }
      return;
    }
    if (node.kind !== 'array') {
      return;
    }
    if (node.items.length === 0) {
      return;
    }
    const first = node.items[0];
    push(first, [...segs, { kind: 'index', expr: '0' }]);
    push(first, [...segs, { kind: 'each' }]);
  };

  if (root.kind === 'object' || root.kind === 'array') {
    walk(root, []);
  } else {
    // 根就是标量：整个 root 本身就是一个值
    out.push({ path: '', kind: root.kind, preview: previewOf(root), loop: false, depth: 0 });
  }
  return out;
}

/* ───────────────────────── 生成 ───────────────────────── */

/** 一步解析结果：路径段 + 它在样本 JSON 里对应的节点 */
interface ResolvedStep {
  kind: 'key' | 'index' | 'each';
  key?: string;
  expr?: string;
  node: JsonNode | null;
  display: string;
}

export function generateAccessor(
  root: JsonNode,
  path: string,
  options: Partial<AccessOptions> = {},
): AccessResult {
  return new AccessGen({ ...DEFAULT_ACCESS_OPTIONS, ...options }).run(root, path);
}

/** 读取一个对象里的键（大小写不敏感时退化匹配，只用于类型推断） */
function findEntry(node: JsonNode, key: string, caseSensitive: boolean): JsonNode | null {
  if (node.kind !== 'object') {
    return null;
  }
  for (const entry of node.entries) {
    if (entry.key === key) {
      return entry.value;
    }
  }
  if (!caseSensitive) {
    const lower = key.toLowerCase();
    for (const entry of node.entries) {
      if (entry.key.toLowerCase() === lower) {
        return entry.value;
      }
    }
  }
  return null;
}

function listKeys(node: JsonNode): string {
  if (node.kind !== 'object') {
    return '';
  }
  const names = node.entries.map((e) => `"${e.key}"`);
  const shown = names.slice(0, 8).join('、');
  return names.length > 8 ? `${shown} 等 ${names.length} 个` : shown;
}

function isContainer(type: ResolvedType): boolean {
  return type === 'object' || type === 'array';
}

interface Call {
  head: string;
  arg: string;
}

class AccessGen {
  private readonly lines: string[] = [];
  private readonly warnings: string[] = [];
  private readonly used = new Set<string>();
  private readonly includes = new Set<string>();
  private rootName = 'root';
  private defaultDeclared = false;
  private loopDepth = 0;

  public constructor(private readonly o: AccessOptions) {}

  public run(root: JsonNode, path: string): AccessResult {
    this.rootName = this.ident(this.o.rootVar, 'root');
    const segs = parsePath(path);
    const steps = this.resolve(root, segs);
    const node = steps.length > 0 ? steps[steps.length - 1].node : root;
    const target = this.resolveType(node, segs);
    const plan = this.plan(steps, target);
    const hasEach = steps.some((s) => s.kind === 'each');

    if (steps.length === 0) {
      this.emitValue(target, root, this.rootName, plan.valueVar, 0);
    } else if (this.o.style === 'direct' && !hasEach) {
      this.emitDirect(steps, target, plan.valueVar);
    } else if (this.o.style === 'guard') {
      if (this.o.missing === 'default') {
        this.ensureDefaultDeclared(0, target, node, plan.valueVar);
        this.emitPositive(steps, plan.names, 0, this.rootName, 0, target, plan.valueVar, false);
      } else {
        this.emitEarly(steps, plan.names, 0, this.rootName, 0, target, plan.valueVar);
      }
    } else {
      // compact（direct 遇上 [*] 也走这条：循环里必须逐级判空）
      this.ensureDefaultDeclared(0, target, node, plan.valueVar);
      this.emitPositive(steps, plan.names, 0, this.rootName, 0, target, plan.valueVar, true);
    }

    if (this.o.style === 'guard' && this.o.missing === 'goto') {
      this.lines.push(`/* TODO: 记得在函数末尾放 ${this.o.gotoLabel}: 标签 */`);
    }
    if (this.o.style === 'direct' && hasEach) {
      this.warnings.push('路径里有 [*]，必须生成循环，因此这条用了逐级判空（direct 风格只在纯链式路径下生效）');
    }

    const head: string[] = [];
    if (this.includes.size > 0) {
      head.push(`/* 需要 #include ${[...this.includes].map((h) => `<${h}>`).join(' 与 ')} */`);
    }
    return {
      code: `${[...head, ...this.lines].join('\n')}\n`,
      warnings: this.warnings,
      type: target,
      valueVar: plan.valueVar,
      path: formatPath(segs),
    };
  }

  /* ── 解析路径 ── */

  private resolve(root: JsonNode, segs: PathSeg[]): ResolvedStep[] {
    const steps: ResolvedStep[] = [];
    let node: JsonNode | null = root;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const here = formatPath(segs.slice(0, i)) || '根节点';
      const display = formatPath(segs.slice(0, i + 1));
      if (node === null) {
        throw new AccessError(
          `走到 "${here}" 就断线了：样本 JSON 里这里是空数组或越界下标，后面还有什么猜不出来；` +
            '请先在 JSON 里给出至少一个元素，或在「取值类型」里手动指定类型',
        );
      }
      if (seg.kind === 'key') {
        if (node.kind !== 'object') {
          throw new AccessError(
            `"${here}" 是${kindLabel(node.kind)}，不是对象，取不到键 "${seg.key}"`,
          );
        }
        const value = findEntry(node, seg.key, this.o.caseSensitive);
        if (value === null) {
          const existing = listKeys(node);
          throw new AccessError(
            `"${here}" 里没有键 "${seg.key}"${existing ? `（现有键：${existing}）` : '（这是个空对象）'}`,
          );
        }
        node = value;
        steps.push({ kind: 'key', key: seg.key, node, display });
        continue;
      }
      if (node.kind !== 'array') {
        throw new AccessError(
          `"${here}" 是${kindLabel(node.kind)}，不是数组，用不了 ${seg.kind === 'each' ? '[*]' : `[${seg.expr as string}]`}`,
        );
      }
      const arr: number = node.kind === 'array' ? node.items.length : 0;
      const total = arr;
      let picked: JsonNode | null;
      if (seg.kind === 'each') {
        picked = total > 0 ? node.items[0] : null;
        if (picked === null) {
          this.warnings.push(`"${display}" 是空数组，元素类型只能靠「取值类型」指定`);
        }
      } else {
        const literal = /^\d+$/.test(seg.expr as string) ? Number(seg.expr) : null;
        if (literal === null) {
          picked = total > 0 ? node.items[0] : null;
          if (picked === null) {
            this.warnings.push(`"${display}" 是空数组，元素类型只能靠「取值类型」指定`);
          }
        } else {
          picked = literal < total ? node.items[literal] : null;
          if (picked === null) {
            this.warnings.push(`下标 [${literal}] 在样本 JSON 里越界（数组只有 ${total} 项）`);
          }
        }
      }
      node = picked;
      steps.push({ kind: seg.kind, expr: seg.kind === 'index' ? seg.expr : undefined, node: picked, display });
    }
    return steps;
  }

  private resolveType(node: JsonNode | null, segs: PathSeg[]): ResolvedType {
    if (this.o.type !== 'auto') {
      return this.o.type;
    }
    const where = formatPath(segs) || '根节点';
    if (node === null) {
      throw new AccessError(
        `推断不出 "${where}" 的类型（样本 JSON 里这里是空数组或越界下标）；请在「取值类型」里手动指定`,
      );
    }
    switch (node.kind) {
      case 'string':
        return 'string';
      case 'number':
        return !/[.eE]/.test(node.raw) && Math.abs(node.value) <= 2147483647 ? 'int' : 'double';
      case 'bool':
        return 'bool';
      case 'null':
        return 'null';
      case 'object':
        return 'object';
      case 'array':
        return 'array';
    }
  }

  /** 变量名预排：每级节点变量 + 最终取值变量 */
  private plan(steps: ResolvedStep[], target: ResolvedType): { names: string[]; valueVar: string } {
    const names: string[] = [];
    let parent = this.rootName;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const isLast = i === steps.length - 1;
      let hint: string;
      if (step.kind === 'key') {
        hint = sanitizeName(step.key as string, 'obj');
      } else if (step.kind === 'index') {
        hint = `${parent}_${/^\d+$/.test(step.expr as string) ? (step.expr as string) : 'at'}`;
      } else {
        hint = `${parent}_item`;
      }
      const name =
        isLast && isContainer(target) && this.o.varName !== ''
          ? this.reserve(this.ident(this.o.varName, 'node'))
          : this.reserve(hint);
      names.push(name);
      parent = name;
    }
    let valueVar: string;
    if (isContainer(target)) {
      valueVar = names.length > 0 ? names[names.length - 1] : this.rootName;
    } else {
      const base = names.length > 0 ? names[names.length - 1] : this.rootName;
      valueVar = this.o.varName !== ''
        ? this.reserve(this.ident(this.o.varName, 'value'))
        : this.reserve(`${base}_val`);
    }
    return { names, valueVar };
  }

  /* ── 生成：逐级判空 + 提前退出 ── */

  private emitEarly(
    steps: ResolvedStep[],
    names: string[],
    i: number,
    parentVar: string,
    depth: number,
    target: ResolvedType,
    valueVar: string,
  ): void {
    if (i >= steps.length) {
      this.emitValue(target, steps[steps.length - 1].node, parentVar, valueVar, depth);
      return;
    }
    const step = steps[i];
    const name = names[i];
    const isLast = i === steps.length - 1;
    if (step.kind === 'each') {
      this.emitEachBranch(steps, names, i, name, parentVar, depth, target, valueVar);
      return;
    }
    this.push(depth, `const cJSON* ${name} = ${this.getter(parentVar, step)};`);
    if (isLast && isContainer(target)) {
      this.emitContainerFinish(step, name, depth, target, true, valueVar);
      return;
    }
    const check = isLast
      ? this.finalCheckCall(target, step.node, step.display, name)
      : this.containerCheck(steps[i + 1], name);
    this.push(depth, `if (${name} == NULL || !${check}) {`);
    this.push(depth + 1, this.exitLine(step.display));
    this.push(depth, '}');
    if (isLast) {
      this.emitValue(target, step.node, name, valueVar, depth);
      return;
    }
    this.emitEarly(steps, names, i + 1, name, depth, target, valueVar);
  }

  /* ── 生成：正向判断（缺失就用默认值 / 不在循环里提前退出） ── */

  private emitPositive(
    steps: ResolvedStep[],
    names: string[],
    i: number,
    parentVar: string,
    depth: number,
    target: ResolvedType,
    valueVar: string,
    ternary: boolean,
  ): void {
    if (i >= steps.length) {
      this.emitValueAssign(target, steps[steps.length - 1].node, parentVar, valueVar, depth);
      return;
    }
    const step = steps[i];
    const name = names[i];
    const isLast = i === steps.length - 1;
    if (step.kind === 'each') {
      this.emitEachBranch(steps, names, i, name, parentVar, depth, target, valueVar);
      return;
    }
    // 容器目标（对象/数组节点）不能逐级开 if 块：那样变量会被关在块里，用户拿不到。
    // 所以容器一律走 ?: 链，变量声明始终在当前层，作用域干净。
    const chain = ternary || isContainer(target);
    const get = this.getter(parentVar, step);
    if (chain) {
      const guarded = i === 0 ? get : `${parentVar} ? ${get} : NULL`;
      this.push(depth, `const cJSON* ${name} = ${guarded};`);
    } else {
      this.push(depth, `const cJSON* ${name} = ${get};`);
    }
    if (isLast && isContainer(target)) {
      this.emitContainerFinish(step, name, depth, target, false, valueVar);
      return;
    }
    const check = isLast
      ? this.finalCheckCall(target, step.node, step.display, name)
      : this.containerCheck(steps[i + 1], name);
    if (!chain || isLast) {
      this.push(depth, `if (${check}) {`);
      if (isLast) {
        this.emitValueAssign(target, step.node, name, valueVar, depth + 1);
      } else {
        this.emitPositive(steps, names, i + 1, name, depth + 1, target, valueVar, false);
      }
      this.push(depth, '}');
      return;
    }
    // compact / 容器目标的中间层：只靠 cJSON 的 Get* 返回 NULL 兜底，末尾统一校验类型
    this.emitPositive(steps, names, i + 1, name, depth, target, valueVar, true);
  }

  /**
   * `[*]` 段：开一个 cJSON_ArrayForEach 循环，剩下的路径在循环体里继续生成。
   * 循环体里不能提前 return/goto，所以一律用「正向判断 + 默认值」那套。
   */
  private emitEachBranch(
    steps: ResolvedStep[],
    names: string[],
    i: number,
    loopVar: string,
    arrayVar: string,
    depth: number,
    target: ResolvedType,
    valueVar: string,
  ): void {
    const step = steps[i];
    const rest = i + 1;
    const finalNode = this.finalNode(steps);
    // 循环体里必须用「正向判断 + 默认值」那套（不能 return/break），默认值声明放在循环之前
    this.ensureDefaultDeclared(depth, target, finalNode, valueVar);
    this.push(depth, `const cJSON* ${loopVar} = NULL;`);
    this.push(depth, `cJSON_ArrayForEach(${loopVar}, ${arrayVar}) {`);
    if (rest < steps.length && steps[rest].kind === 'key' && (step.node === null || step.node.kind !== 'object')) {
      this.warnings.push(
        `"${step.display}" 的元素不是对象，循环体里取键会得到 NULL（会被下面的判空挡住，不会崩）`,
      );
    }

    this.loopDepth++;
    if (rest >= steps.length) {
      // [*] 就是最后一级：循环变量自己就是最终节点
      if (isContainer(target)) {
        this.push(depth + 1, `/* TODO: 每个元素都是${typeLabel(target)}，在这里用它（${loopVar}） */`);
      } else {
        this.push(depth + 1, `if (${this.finalCheckCall(target, finalNode, step.display, loopVar)}) {`);
        this.emitValueAssign(target, finalNode, loopVar, valueVar, depth + 2);
        this.push(depth + 1, '}');
      }
    } else {
      this.emitPositive(steps, names, rest, loopVar, depth + 1, target, valueVar, false);
    }
    this.loopDepth--;
    this.push(depth, '}');
  }

  private emitContainerFinish(
    step: ResolvedStep,
    name: string,
    depth: number,
    target: ResolvedType,
    early: boolean,
    valueVar: string,
  ): void {
    const check = this.finalCheckCall(target, step.node, step.display, name);
    if (early) {
      this.push(depth, `if (${name} == NULL || !${check}) {`);
      this.push(depth + 1, this.exitLine(step.display));
      this.push(depth, '}');
      this.emitValue(target, step.node, name, valueVar, depth);
      return;
    }
    this.push(depth, `/* ${name} 为 NULL 表示字段缺失或类型不符，用之前判一下空 */`);
    this.emitValue(target, step.node, name, valueVar, depth);
  }

  /* ── 生成：一条到底（不判空） ── */

  private emitDirect(steps: ResolvedStep[], target: ResolvedType, valueVar: string): void {
    const last = steps[steps.length - 1];
    const calls: Call[] = [];
    for (const step of steps) {
      if (step.kind === 'key') {
        calls.push({ head: this.getterName(), arg: cString(step.key as string, this.o.escapeNonAscii) });
      } else if (step.kind === 'index') {
        calls.push({ head: 'cJSON_GetArrayItem', arg: step.expr as string });
      }
    }
    const finish = this.directFinish(target, valueVar, last.node, steps.length === 0 ? null : last);
    const lines = this.renderChain(calls, finish.head.length + finish.tail.length, 0);
    lines[0] = finish.head + lines[0];
    lines[lines.length - 1] += finish.tail;
    for (const line of lines) {
      this.lines.push(line);
    }
    this.lines.unshift('/* 未判空：字段缺失或类型不符会直接崩，字段一定有保障时才这么写 */');
    this.emitDirectExtras(target, valueVar, 0);
  }

  private directFinish(
    target: ResolvedType,
    valueVar: string,
    node: JsonNode | null,
    step: ResolvedStep | null,
  ): { head: string; tail: string } {
    const ptr = this.o.pointerStyle === 'right' ? 'cJSON* ' : 'cJSON *';
    if (isContainer(target)) {
      return { head: `const ${ptr}${valueVar} = `, tail: ';' };
    }
    const check = this.finalCheck(target, node, step === null ? '根节点' : step.display);
    if (check === 'cJSON_IsNull') {
      this.needInclude('stdbool.h');
      return { head: `bool ${valueVar} = cJSON_IsNull(`, tail: ');' };
    }
    if (check === 'cJSON_IsTrue') {
      this.needInclude('stdbool.h');
      return { head: `bool ${valueVar} = cJSON_IsTrue(`, tail: ');' };
    }
    if (check === 'cJSON_IsBool') {
      this.needInclude('stdbool.h');
      return { head: `bool ${valueVar} = cJSON_IsTrue(`, tail: ');' };
    }
    if (check === 'cJSON_IsString') {
      return target === 'string'
        ? { head: `const char* ${valueVar} = `, tail: '->valuestring;' }
        : this.directStringNumber(target, valueVar);
    }
    // cJSON_IsNumber
    if (target === 'string') {
      this.needInclude('stdio.h');
      return { head: `char ${valueVar}[32]; snprintf(${valueVar}, sizeof(${valueVar}), "%.17g", cJSON_GetNumberValue(`, tail: '));' };
    }
    if (target === 'bool') {
      this.needInclude('stdbool.h');
      return { head: `bool ${valueVar} = (`, tail: '->valueint != 0);' };
    }
    return target === 'int'
      ? { head: `int ${valueVar} = `, tail: '->valueint;' }
      : { head: `double ${valueVar} = `, tail: '->valuedouble;' };
  }

  private directStringNumber(target: ResolvedType, valueVar: string): { head: string; tail: string } {
    this.needInclude('stdlib.h');
    return target === 'int'
      ? { head: `int ${valueVar} = (int)strtol(`, tail: '->valuestring, NULL, 10);' }
      : { head: `double ${valueVar} = strtod(`, tail: '->valuestring, NULL);' };
  }

  private emitDirectExtras(target: ResolvedType, valueVar: string, depth: number): void {
    if (target === 'array' && this.o.arraySize) {
      this.push(depth, `int ${valueVar}_len = cJSON_GetArraySize(${valueVar});`);
    }
  }

  /* ── 取值语句 ── */

  /** 前置声明：positive/compact 风格先给个默认值，取到了再覆盖（只声明一次） */
  private ensureDefaultDeclared(
    depth: number,
    target: ResolvedType,
    node: JsonNode | null,
    valueVar: string,
  ): void {
    if (this.defaultDeclared || isContainer(target)) {
      return; // 容器类型本身就是节点变量，没有"默认值"一说
    }
    this.defaultDeclared = true;
    this.push(depth, `${this.defaultDecl(target, node, valueVar)} /* 默认值：取不到或类型不符时就是它 */`);
  }

  /** 声明并初始化（early 风格直接这么用） */
  private emitValue(
    target: ResolvedType,
    node: JsonNode | null,
    nodeVar: string,
    valueVar: string,
    depth: number,
  ): void {
    for (const line of this.valueLines(target, node, nodeVar, valueVar, true)) {
      this.push(depth, line);
    }
  }

  /** 只赋值（默认值已经声明过） */
  private emitValueAssign(
    target: ResolvedType,
    node: JsonNode | null,
    nodeVar: string,
    valueVar: string,
    depth: number,
  ): void {
    if (isContainer(target)) {
      return;
    }
    for (const line of this.valueLines(target, node, nodeVar, valueVar, false)) {
      this.push(depth, line);
    }
    if (this.loopDepth > 0) {
      this.push(depth, `/* TODO: 在这里用 ${valueVar}：循环体每个元素走一次 */`);
    }
  }

  private defaultDecl(target: ResolvedType, node: JsonNode | null, valueVar: string): string {
    const custom = this.o.defaultExpr.trim();
    switch (target) {
      case 'string':
        if (node !== null && node.kind === 'number') {
          return `char ${valueVar}[32] = {0};`;
        }
        return `const char* ${valueVar} = ${custom === '' ? 'NULL' : custom};`;
      case 'int':
        return `int ${valueVar} = ${custom === '' ? '0' : custom};`;
      case 'double':
        return `double ${valueVar} = ${custom === '' ? '0' : custom};`;
      case 'bool':
      case 'null':
        this.needInclude('stdbool.h');
        return `bool ${valueVar} = ${custom === '' ? 'false' : custom};`;
      default:
        return '';
    }
  }

  /** 取值语句（declare=true 带声明，false 只赋值） */
  private valueLines(
    target: ResolvedType,
    node: JsonNode | null,
    nodeVar: string,
    valueVar: string,
    declare: boolean,
  ): string[] {
    const kind = nodeKindOf(node);
    if (isContainer(target)) {
      if (target === 'array' && this.o.arraySize) {
        return [`int ${valueVar}_len = cJSON_GetArraySize(${valueVar}); /* NULL 时是 0 */`];
      }
      return [];
    }
    if (kind === 'unknown') {
      // 类型推不出来（空数组/越界下标）但用户指定了目标类型：按目标类型的自然取值写
      switch (target) {
        case 'string':
          this.warnings.push(
            `${valueVar} 指向 cJSON 内部内存：cJSON_Delete / 重新解析后失效，要长期保存请自己拷贝（strdup / snprintf 到本地 buf）`,
          );
          return [`${declare ? 'const char* ' : ''}${valueVar} = ${nodeVar}->valuestring;`];
        case 'int':
          return [`${declare ? 'int ' : ''}${valueVar} = ${nodeVar}->valueint;`];
        case 'double':
          return [`${declare ? 'double ' : ''}${valueVar} = ${nodeVar}->valuedouble;`];
        default:
          this.needInclude('stdbool.h');
          return [`${declare ? 'bool ' : ''}${valueVar} = cJSON_IsTrue(${nodeVar});`];
      }
    }
    switch (target) {
      case 'string':
        if (kind === 'number') {
          this.needInclude('stdio.h');
          this.warnings.push(
            'cJSON 的数字存在 valuedouble 里，没有 valuestring；这里用 snprintf("%.17g") 转成字符串',
          );
          return [
            declare ? `char ${valueVar}[32];` : '',
            `snprintf(${valueVar}, sizeof(${valueVar}), "%.17g", cJSON_GetNumberValue(${nodeVar}));`,
          ].filter((line) => line !== '');
        }
        if (kind === 'bool') {
          return [`${declare ? 'const char* ' : ''}${valueVar} = cJSON_IsTrue(${nodeVar}) ? "true" : "false";`];
        }
        this.warnings.push(
          `${valueVar} 指向 cJSON 内部内存：cJSON_Delete / 重新解析后失效，要长期保存请自己拷贝（strdup / snprintf 到本地 buf）`,
        );
        return [`${declare ? 'const char* ' : ''}${valueVar} = ${nodeVar}->valuestring;`];
      case 'int':
        if (kind === 'number') {
          this.warnNumberToInt(node, valueVar);
          return [`${declare ? 'int ' : ''}${valueVar} = ${nodeVar}->valueint;`];
        }
        if (kind === 'bool') {
          return [`${declare ? 'int ' : ''}${valueVar} = cJSON_IsTrue(${nodeVar}) ? 1 : 0;`];
        }
        this.needInclude('stdlib.h');
        this.warnings.push(
          `JSON 里 ${nodeVar} 是字符串，这里用 strtol 转换（需要 stdlib.h）：字符串不是数字时会得到 0，且不会报错`,
        );
        return [`${declare ? 'int ' : ''}${valueVar} = (int)strtol(${nodeVar}->valuestring, NULL, 10);`];
      case 'double':
        if (kind === 'number') {
          return [`${declare ? 'double ' : ''}${valueVar} = ${nodeVar}->valuedouble;`];
        }
        if (kind === 'bool') {
          return [`${declare ? 'double ' : ''}${valueVar} = cJSON_IsTrue(${nodeVar}) ? 1.0 : 0.0;`];
        }
        this.needInclude('stdlib.h');
        this.warnings.push(`JSON 里 ${nodeVar} 是字符串，这里用 strtod 转换（需要 stdlib.h）`);
        return [`${declare ? 'double ' : ''}${valueVar} = strtod(${nodeVar}->valuestring, NULL);`];
      case 'bool':
      case 'null':
        this.needInclude('stdbool.h');
        if (kind === 'number') {
          return [`${declare ? 'bool ' : ''}${valueVar} = (${nodeVar}->valueint != 0);`];
        }
        return [
          `${declare ? 'bool ' : ''}${valueVar} = ${kind === 'null' ? `cJSON_IsNull(${nodeVar})` : `cJSON_IsTrue(${nodeVar})`};`,
        ];
      default:
        return [];
    }
  }

  private warnNumberToInt(node: JsonNode | null, valueVar: string): void {
    if (node === null || node.kind !== 'number') {
      return;
    }
    if (/[.eE]/.test(node.raw)) {
      this.warnings.push(`原值 ${node.raw} 带小数/指数，valueint 会截断成整数；要小数请把「取值类型」改成 double`);
      return;
    }
    if (Math.abs(node.value) > 2147483647) {
      this.warnings.push(
        `原值 ${node.raw} 超出 int 范围，cJSON 会把 valueint 钳到 INT_MAX/INT_MIN；建议改成 double`,
      );
    }
  }

  /* ── 类型校验 ── */

  private finalCheck(target: ResolvedType, node: JsonNode | null, display: string): string {
    const kind = nodeKindOf(node);
    const bad = (hint: string): never => {
      throw new AccessError(
        `不能取：${display ? `"${display}"` : '根节点'} 在 JSON 里是${kindLabel(kind)}，` +
          `取不成 ${typeLabel(target)}${hint}`,
      );
    };
    if (kind === 'unknown') {
      // 空数组 / 越界下标推不出类型，但用户显式指定了目标类型 —— 按他说的生成校验，提醒一句
      this.warnings.push(
        `"${display || '根节点'}" 的类型在样本 JSON 里推不出来（空数组或越界下标），` +
          `这里按「${typeLabel(target)}」生成校验；真实数据如果不一样，记得回来改`,
      );
      return target === 'null'
        ? 'cJSON_IsNull'
        : target === 'object'
          ? 'cJSON_IsObject'
          : target === 'array'
            ? 'cJSON_IsArray'
            : target === 'bool'
              ? 'cJSON_IsBool'
              : target === 'string'
                ? 'cJSON_IsString'
                : 'cJSON_IsNumber';
    }
    if (target === 'null') {
      return 'cJSON_IsNull'; // 任何节点都能问它"是不是 null"
    }
    if (target === 'object') {
      if (kind !== 'object') {
        bad('（目标类型选「对象节点」时，路径要停在对象上）');
      }
      return 'cJSON_IsObject';
    }
    if (target === 'array') {
      if (kind !== 'array') {
        bad('（目标类型选「数组节点」时，路径要停在数组上）');
      }
      return 'cJSON_IsArray';
    }
    if (target === 'bool') {
      if (kind === 'bool') {
        return 'cJSON_IsBool';
      }
      if (kind === 'null') {
        return 'cJSON_IsNull';
      }
      if (kind === 'number') {
        return 'cJSON_IsNumber';
      }
      bad('（只支持 bool / null / 数字 → bool，字符串转 bool 语义不明）');
    }
    if (target === 'string') {
      if (kind === 'string') {
        return 'cJSON_IsString';
      }
      if (kind === 'number') {
        return 'cJSON_IsNumber';
      }
      if (kind === 'bool') {
        return 'cJSON_IsBool';
      }
      bad('（对象/数组/null 不能当字符串用）');
    }
    // int / double
    if (kind === 'number') {
      return 'cJSON_IsNumber';
    }
    if (kind === 'string') {
      return 'cJSON_IsString';
    }
    if (kind === 'bool') {
      return 'cJSON_IsBool';
    }
    return bad('（对象/数组/null 转不成数字）');
  }

  private containerCheck(next: ResolvedStep, name: string): string {
    return next.kind === 'key' ? `cJSON_IsObject(${name})` : `cJSON_IsArray(${name})`;
  }

  /** 末级类型校验的完整调用：cJSON_IsNumber(bitrate) */
  private finalCheckCall(
    target: ResolvedType,
    node: JsonNode | null,
    display: string,
    name: string,
  ): string {
    return `${this.finalCheck(target, node, display)}(${name})`;
  }

  private exitLine(display: string): string {
    if (this.o.missing === 'goto') {
      return `goto ${this.o.gotoLabel}; /* "${display}" 缺失或类型不符 */`;
    }
    return `return ${this.o.returnExpr}; /* "${display}" 缺失或类型不符 */`;
  }

  private finalNode(steps: ResolvedStep[]): JsonNode | null {
    return steps.length > 0 ? steps[steps.length - 1].node : null;
  }

  /* ── 小工具 ── */

  private getterName(): string {
    return this.o.caseSensitive ? 'cJSON_GetObjectItemCaseSensitive' : 'cJSON_GetObjectItem';
  }

  private getter(parentVar: string, step: ResolvedStep): string {
    if (step.kind === 'key') {
      return `${this.getterName()}(${parentVar}, ${cString(step.key as string, this.o.escapeNonAscii)})`;
    }
    return `cJSON_GetArrayItem(${parentVar}, ${step.expr as string})`;
  }

  /** 链式表达式按 100 列折行（只在放不下的那一层换行），避免生成一坨超长行 */
  private renderChain(calls: Call[], extraLen: number, baseDepth: number): string[] {
    const flatOf = (i: number): string =>
      i < 0 ? this.rootName : `${calls[i].head}(${flatOf(i - 1)}, ${calls[i].arg})`;
    const pad = (depth: number): string => this.o.indent.repeat(baseDepth + depth);
    const render = (i: number, depth: number): string[] => {
      if (i < 0) {
        return [`${pad(depth)}${this.rootName}`];
      }
      const flat = flatOf(i);
      if (pad(depth).length + flat.length + (i === calls.length - 1 ? extraLen : 1) <= 100) {
        return [`${pad(depth)}${flat}`];
      }
      const inner = render(i - 1, depth + 1);
      inner[inner.length - 1] += ',';
      return [`${pad(depth)}${calls[i].head}(`, ...inner, `${pad(depth + 1)}${calls[i].arg})`];
    };
    return render(calls.length - 1, 0);
  }

  private needInclude(header: string): void {
    this.includes.add(header);
  }

  private push(depth: number, text: string): void {
    this.lines.push(this.o.indent.repeat(depth) + text);
  }

  private ident(raw: string, fallback: string): string {
    const name = sanitizeName(raw, fallback);
    if (name !== raw) {
      this.warnings.push(`"${raw}" 不是合法的 C 标识符（或太长），已改用 "${name}"`);
    }
    return name;
  }

  private reserve(name: string): string {
    let candidate = name;
    let suffix = 2;
    while (this.used.has(candidate)) {
      candidate = `${name}_${suffix}`;
      suffix++;
    }
    this.used.add(candidate);
    return candidate;
  }
}
