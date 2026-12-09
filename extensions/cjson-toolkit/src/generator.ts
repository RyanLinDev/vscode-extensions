/**
 * cJSON 代码生成器 —— 输入一棵 JSON 语法树，输出可直接粘进 ESP-IDF 工程的 C 代码。
 *
 * 生成风格与手写习惯对齐（也是本仓库配套插件 cjson2json 能反解的那套 API）：
 *
 *   cJSON* root = cJSON_CreateObject();
 *   cJSON_AddStringToObject(root, "model", "glm-4-flash");
 *   cJSON* messages = cJSON_CreateArray();
 *   cJSON* messages_0 = cJSON_CreateObject();
 *   cJSON_AddStringToObject(messages_0, "role", "system");
 *   cJSON_AddItemToArray(messages, messages_0);
 *   cJSON_AddItemToObject(root, "messages", messages);
 *   cJSON_AddBoolToObject(root, "stream", true);
 *
 * 三条硬规则：
 *   1. 标量（string/number/bool/null）用 cJSON_Add*ToObject 一行带过；
 *   2. 容器（object/array）先声明独立变量，填完再挂到父节点上；
 *   3. 变量名由键名派生并去重，键名本身永远按原文输出，不受影响。
 */

import {
  JsonArrayNode,
  JsonNode,
  JsonNumberNode,
  JsonObjectNode,
  JsonScalarNode,
  ParseOptions,
  parseJson,
} from './jsonParser';

export type PointerStyle = 'right' | 'left';
export type BoolStyle = 'bool' | 'truefalse';

export interface GenerateOptions {
  /** 根对象变量名，默认 root */
  rootVar: string;
  /** 一级缩进，默认 4 个空格 */
  indent: string;
  /** right → cJSON* x（默认），left → cJSON *x */
  pointerStyle: PointerStyle;
  /** bool → cJSON_AddBoolToObject(p,"k",true)；truefalse → cJSON_AddTrueToObject(p,"k") */
  boolStyle: BoolStyle;
  /** 包一层函数壳 */
  wrapInFunction: boolean;
  /** 函数名，wrapInFunction 为 true 时使用 */
  functionName: string;
  /** 函数壳内插入 if (root == NULL) { return NULL; }，仅函数壳生效 */
  includeNullCheck: boolean;
  /** 末尾生成 cJSON_Delete(root); */
  includeDelete: boolean;
  /** 非 ASCII 字符转成 \xNN 转义，默认保留 UTF-8 原文 */
  escapeNonAscii: boolean;
}

export const DEFAULT_OPTIONS: GenerateOptions = {
  rootVar: 'root',
  indent: '    ',
  pointerStyle: 'right',
  boolStyle: 'bool',
  wrapInFunction: false,
  functionName: 'json_build',
  includeNullCheck: true,
  includeDelete: false,
  escapeNonAscii: false,
};

export interface GenerateResult {
  /** 生成的 C 代码（以换行结尾） */
  code: string;
  /** 不影响正确性但值得看一眼的提醒，例如大整数精度、重复键 */
  warnings: string[];
}

/** 一步到位：JSON 文本 → C 代码 */
export function jsonToCjson(
  text: string,
  options: Partial<GenerateOptions> = {},
  parseOptions: ParseOptions = {},
): GenerateResult {
  return generateCjsonCode(parseJson(text, parseOptions), options);
}

export { JsonSyntaxError, parseJson } from './jsonParser';

/** 已有语法树时直接生成 */
export function generateCjsonCode(root: JsonNode, options: Partial<GenerateOptions> = {}): GenerateResult {
  return new CodeGen({ ...DEFAULT_OPTIONS, ...options }).run(root);
}

/** C 关键字 + 少量 C++ 关键字（.cpp 里也用得上），撞名就加下划线后缀 */
const RESERVED_WORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else',
  'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long', 'register',
  'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef',
  'union', 'unsigned', 'void', 'volatile', 'while', 'bool', 'true', 'false', 'NULL',
  'class', 'namespace', 'new', 'delete', 'this', 'template', 'typename', 'operator', 'using',
]);

/** 把任意 JSON 键名压成合法的 C 标识符；压不出可读名字时返回 fallback（再由去重补编号） */
export function sanitizeName(rawKey: string, fallback: string): string {
  let name = rawKey.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_');
  if (name.length > 32) {
    name = name.slice(0, 32);
  }
  if (name === '' || /^_+$/.test(name)) {
    // 全中文、全符号的键名派不出标识符，退化成 obj / arr + 编号
    return fallback;
  }
  if (/^[0-9]/.test(name)) {
    name = `_${name}`;
  }
  if (RESERVED_WORDS.has(name)) {
    name = `${name}_`;
  }
  return name;
}

/**
 * 把一段字符串变成 C 字符串字面量（含首尾引号）。
 *
 * 唯一容易踩的坑：C 的 \xNN 是「贪婪」的，"\x1fA" 会被当成一个字符 A1F
 * —— 所以 \xNN 后面紧跟十六进制字符时必须断开字面量："\x1f" "A"。
 */
export function cString(value: string, escapeNonAscii = false): string {
  let out = '"';
  let lastWasHexEscape = false;
  const emit = (text: string, isHexEscape: boolean): void => {
    if (lastWasHexEscape && /^[0-9a-fA-F]/.test(text)) {
      out += '" "'; // 断开，防止 \x 吃掉后面的字符
    }
    out += text;
    lastWasHexEscape = isHexEscape;
  };

  for (const ch of value) {
    const cp = ch.codePointAt(0) as number;
    switch (ch) {
      case '"':
        emit('\\"', false);
        continue;
      case '\\':
        emit('\\\\', false);
        continue;
      case '\n':
        emit('\\n', false);
        continue;
      case '\r':
        emit('\\r', false);
        continue;
      case '\t':
        emit('\\t', false);
        continue;
      case '\b':
        emit('\\b', false);
        continue;
      case '\f':
        emit('\\f', false);
        continue;
      case '\v':
        emit('\\v', false);
        continue;
      default:
        break;
    }
    if (cp < 0x20 || cp === 0x7f) {
      emit(hexEscape(cp), true);
      continue;
    }
    if (cp > 0x7e && escapeNonAscii) {
      for (const byte of Buffer.from(ch, 'utf8')) {
        emit(hexEscape(byte), true);
      }
      continue;
    }
    emit(ch, false);
  }
  out += '"';
  return out;
}

function hexEscape(code: number): string {
  return `\\x${code.toString(16).padStart(2, '0')}`;
}

class CodeGen {
  private readonly lines: string[] = [];
  private readonly warnings: string[] = [];
  private readonly usedNames = new Set<string>();

  public constructor(private readonly opts: GenerateOptions) {}

  public run(root: JsonNode): GenerateResult {
    const base = this.opts.wrapInFunction ? 1 : 0;
    const rootName = this.reserve(sanitizeName(this.opts.rootVar, 'root'));

    if (root.kind === 'object' || root.kind === 'array') {
      this.push(base, `${this.ptr()}${rootName} = cJSON_Create${root.kind === 'object' ? 'Object' : 'Array'}();`);
      if (this.opts.wrapInFunction && this.opts.includeNullCheck) {
        this.push(base, `if (${rootName} == NULL) {`);
        this.push(base + 1, 'return NULL;');
        this.push(base, '}');
      }
      // 函数壳里函数体本身就提供了一级缩进，成员要与根声明同级
      // （否则紧跟 if 块之后，看起来像掉进了 if 里面）；不包函数时成员缩进一级当"块体"。
      this.emitMembers(root, rootName, this.opts.wrapInFunction ? base - 1 : base, rootName);
    } else {
      this.push(base, `${this.ptr()}${rootName} = ${this.scalarExpr(root)};`);
    }

    if (this.opts.includeDelete) {
      this.push(base, `cJSON_Delete(${rootName});`);
    }

    const code = this.opts.wrapInFunction
      ? [`${this.functionDecl()}`, '{', ...this.lines, `${this.opts.indent}return ${rootName};`, '}'].join('\n')
      : this.lines.join('\n');

    return { code: `${code}\n`, warnings: this.warnings };
  }

  private functionDecl(): string {
    return `${this.ptr()}${this.opts.functionName}(void)`;
  }

  private ptr(): string {
    return this.opts.pointerStyle === 'right' ? 'cJSON* ' : 'cJSON *';
  }

  private push(depth: number, text: string): void {
    this.lines.push(this.opts.indent.repeat(depth) + text);
  }

  private emitMembers(
    node: JsonObjectNode | JsonArrayNode,
    varName: string,
    depth: number,
    nameHint: string,
  ): void {
    if (node.kind === 'object') {
      // JSON 语义：重复键以最后一个为准（cJSON_Add*ToObject 不会覆盖同名旧项）
      const lastIndex = new Map<string, number>();
      node.entries.forEach((entry, index) => lastIndex.set(entry.key, index));
      const warned = new Set<string>();
      node.entries.forEach((entry, index) => {
        if (lastIndex.get(entry.key) !== index) {
          if (!warned.has(entry.key)) {
            warned.add(entry.key);
            this.warnings.push(
              `键 "${entry.key}" 重复出现，只保留最后一个（cJSON_Add*ToObject 不会覆盖同名旧项）`,
            );
          }
          return;
        }
        this.emitMember(varName, entry.key, 'object', entry.value, depth + 1, entry.key);
      });
      return;
    }
    node.items.forEach((item, index) => {
      this.emitMember(varName, undefined, 'array', item, depth + 1, `${nameHint}_${index}`);
    });
  }

  private emitMember(
    parentVar: string,
    key: string | undefined,
    parentKind: 'object' | 'array',
    node: JsonNode,
    depth: number,
    nameHint: string,
  ): void {
    if (node.kind !== 'object' && node.kind !== 'array') {
      if (parentKind === 'object') {
        this.push(depth, `${this.addCall(node, parentVar, key as string)};`);
      } else {
        this.push(depth, `cJSON_AddItemToArray(${parentVar}, ${this.scalarExpr(node)});`);
      }
      return;
    }

    const childName = this.reserve(sanitizeName(nameHint, node.kind === 'object' ? 'obj' : 'arr'));
    this.push(depth, `${this.ptr()}${childName} = cJSON_Create${node.kind === 'object' ? 'Object' : 'Array'}();`);
    this.emitMembers(node, childName, depth, nameHint);
    if (parentKind === 'object') {
      this.push(
        depth,
        `cJSON_AddItemToObject(${parentVar}, ${cString(key as string, this.opts.escapeNonAscii)}, ${childName});`,
      );
    } else {
      this.push(depth, `cJSON_AddItemToArray(${parentVar}, ${childName});`);
    }
  }

  /** 对象成员：一行 cJSON_Add*ToObject 搞定（不带分号） */
  private addCall(node: JsonScalarNode, parentVar: string, key: string): string {
    const k = cString(key, this.opts.escapeNonAscii);
    switch (node.kind) {
      case 'string':
        return `cJSON_AddStringToObject(${parentVar}, ${k}, ${cString(node.value, this.opts.escapeNonAscii)})`;
      case 'number':
        return `cJSON_AddNumberToObject(${parentVar}, ${k}, ${this.numberLiteral(node)})`;
      case 'bool':
        if (this.opts.boolStyle === 'truefalse') {
          return `cJSON_Add${node.value ? 'True' : 'False'}ToObject(${parentVar}, ${k})`;
        }
        return `cJSON_AddBoolToObject(${parentVar}, ${k}, ${node.value ? 'true' : 'false'})`;
      case 'null':
        return `cJSON_AddNullToObject(${parentVar}, ${k})`;
    }
  }

  /** 独立标量值：cJSON_CreateXxx(...) */
  private scalarExpr(node: JsonScalarNode): string {
    switch (node.kind) {
      case 'string':
        return `cJSON_CreateString(${cString(node.value, this.opts.escapeNonAscii)})`;
      case 'number':
        return `cJSON_CreateNumber(${this.numberLiteral(node)})`;
      case 'bool':
        return node.value ? 'cJSON_CreateTrue()' : 'cJSON_CreateFalse()';
      case 'null':
        return 'cJSON_CreateNull()';
    }
  }

  /**
   * 数字字面量直接用源码原文，避免 1e3 → 1000、大整数被改写。
   * cJSON 内部用 double 存数，超过 15~16 位有效数字的整数本身就存不准，这里给个提醒。
   */
  private numberLiteral(node: JsonNumberNode): string {
    const raw = node.raw;
    const isPlainInteger = !/[.eE]/.test(raw);
    if (!isPlainInteger) {
      return raw;
    }
    const digits = raw.replace(/^[+-]/, '').replace(/^0+(?=\d)/, '');
    if (digits.length >= 16) {
      this.warnings.push(
        `整数 ${raw} 超过 double 的精确表示范围（cJSON 用 double 存数），实际值可能与原文不同`,
      );
    }
    if (digits.length > 19 || (digits.length === 19 && digits > '9223372036854775807')) {
      // C 里没有任何整型常量装得下它（long long 最大 19 位），写成浮点字面量最省事：
      // 否则连编译都过不了 —— "integer constant is so large that it is unsigned"
      return `${raw}.0`;
    }
    return raw;
  }

  private reserve(name: string): string {
    let candidate = name;
    let suffix = 2;
    while (this.usedNames.has(candidate)) {
      candidate = `${name}_${suffix}`;
      suffix++;
    }
    this.usedNames.add(candidate);
    return candidate;
  }
}
