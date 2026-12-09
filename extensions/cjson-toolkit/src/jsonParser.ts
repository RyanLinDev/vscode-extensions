/**
 * 轻量 JSON 解析器 —— 生成器的前端。
 *
 * 与 JSON.parse 的差别，都是为了「生成 C 代码」这个用途：
 *   1. 保留数字的原始文本（raw），避免 1e3 / 大整数 / 精度在解析时就被改写；
 *   2. 出错时给出行列位置，方便在面板里直接指出用户粘错的地方；
 *   3. 保留键的顺序与原始位置（cJSON 是插入序，顺序必须一致）；
 *   4. 默认宽松模式：允许 // 与 注释、尾逗号、单引号、不带引号的键
 *      —— 嵌入式同学经常从 JS / MQTT 抓包 / 打印日志里直接复制，容错比苛刻有用。
 *
 * 不依赖 vscode，也不依赖 node 特有 API，可以在扩展宿主与 node CLI 中共用。
 */

/** 字符串节点 */
export interface JsonStringNode {
  kind: 'string';
  pos: number;
  raw: string;
  value: string;
}

/** 数字节点（raw 是源码原文，value 只用于校验/告警） */
export interface JsonNumberNode {
  kind: 'number';
  pos: number;
  raw: string;
  value: number;
}

export interface JsonBoolNode {
  kind: 'bool';
  pos: number;
  raw: string;
  value: boolean;
}

export interface JsonNullNode {
  kind: 'null';
  pos: number;
  raw: string;
  value: null;
}

export type JsonScalarNode = JsonStringNode | JsonNumberNode | JsonBoolNode | JsonNullNode;

export interface JsonArrayNode {
  kind: 'array';
  pos: number;
  items: JsonNode[];
}

export interface JsonEntry {
  key: string;
  keyPos: number;
  value: JsonNode;
}

export interface JsonObjectNode {
  kind: 'object';
  pos: number;
  entries: JsonEntry[];
}

export type JsonNode = JsonScalarNode | JsonArrayNode | JsonObjectNode;

export interface ParseOptions {
  /**
   * 宽松模式，默认开启：容忍注释、尾逗号、单引号字符串、不带引号的键。
   * 设为 false 时按严格 JSON 校验。
   */
  lenient?: boolean;
}

/** 带行列位置的语法错误 */
export class JsonSyntaxError extends Error {
  public constructor(
    message: string,
    public readonly index: number,
    public readonly line: number,
    public readonly column: number,
  ) {
    super(`${message}（第 ${line} 行第 ${column} 列）`);
    this.name = 'JsonSyntaxError';
  }
}

export function parseJson(text: string, options: ParseOptions = {}): JsonNode {
  return new Parser(text, options.lenient !== false).parse();
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

class Parser {
  private i = 0;
  private readonly len: number;

  public constructor(private readonly src: string, private readonly lenient: boolean) {
    this.len = src.length;
    if (src.charCodeAt(0) === 0xfeff) {
      this.i = 1; // 吃掉 BOM
    }
  }

  public parse(): JsonNode {
    this.skipTrivia();
    if (this.i >= this.len) {
      throw this.error('内容为空，没有可解析的 JSON');
    }
    const node = this.parseValue();
    this.skipTrivia();
    if (this.i < this.len) {
      throw this.error(`解析结束后仍有多余内容 '${this.src[this.i]}'`);
    }
    return node;
  }

  private parseValue(): JsonNode {
    if (this.i >= this.len) {
      throw this.error('意外结束，缺少值');
    }
    const c = this.src[this.i];
    if (c === '{') {
      return this.parseObject();
    }
    if (c === '[') {
      return this.parseArray();
    }
    if (c === '"') {
      return this.parseStringLiteral();
    }
    if (c === "'") {
      if (!this.lenient) {
        throw this.error('标准 JSON 不允许单引号字符串');
      }
      return this.parseStringLiteral();
    }
    if (c === 't' || c === 'f' || c === 'n') {
      return this.parseKeyword();
    }
    if (c === '-' || c === '+' || c === '.' || isDigit(c)) {
      return this.parseNumber();
    }
    throw this.error(`无法识别的值，从 '${c}' 开始`);
  }

  private parseObject(): JsonObjectNode {
    const start = this.i;
    this.i++; // '{'
    const entries: JsonEntry[] = [];
    this.skipTrivia();
    if (this.src[this.i] === '}') {
      this.i++;
      return { kind: 'object', pos: start, entries };
    }
    for (;;) {
      this.skipTrivia();
      const keyPos = this.i;
      const key = this.parseKey();
      this.skipTrivia();
      if (this.src[this.i] !== ':') {
        throw this.error("对象键之后缺少 ':'");
      }
      this.i++;
      this.skipTrivia();
      const value = this.parseValue();
      entries.push({ key, keyPos, value });
      this.skipTrivia();
      const c = this.src[this.i];
      if (c === ',') {
        this.i++;
        this.skipTrivia();
        if (this.lenient && this.src[this.i] === '}') {
          this.i++;
          break;
        }
        continue;
      }
      if (c === '}') {
        this.i++;
        break;
      }
      throw this.error("对象内缺少 ',' 或 '}'");
    }
    return { kind: 'object', pos: start, entries };
  }

  private parseKey(): string {
    const c = this.src[this.i];
    if (c === '"') {
      return this.parseStringLiteral().value;
    }
    if (c === "'" && this.lenient) {
      return this.parseStringLiteral().value;
    }
    if (this.lenient && isIdentStart(c)) {
      const start = this.i;
      while (this.i < this.len && isIdentPart(this.src[this.i])) {
        this.i++;
      }
      return this.src.slice(start, this.i);
    }
    throw this.error('对象的键必须是字符串');
  }

  private parseArray(): JsonArrayNode {
    const start = this.i;
    this.i++; // '['
    const items: JsonNode[] = [];
    this.skipTrivia();
    if (this.src[this.i] === ']') {
      this.i++;
      return { kind: 'array', pos: start, items };
    }
    for (;;) {
      this.skipTrivia();
      items.push(this.parseValue());
      this.skipTrivia();
      const c = this.src[this.i];
      if (c === ',') {
        this.i++;
        this.skipTrivia();
        if (this.lenient && this.src[this.i] === ']') {
          this.i++;
          break;
        }
        continue;
      }
      if (c === ']') {
        this.i++;
        break;
      }
      throw this.error("数组内缺少 ',' 或 ']'");
    }
    return { kind: 'array', pos: start, items };
  }

  private parseKeyword(): JsonNode {
    const start = this.i;
    if (this.eatWord('true')) {
      return { kind: 'bool', pos: start, raw: 'true', value: true };
    }
    if (this.eatWord('false')) {
      return { kind: 'bool', pos: start, raw: 'false', value: false };
    }
    if (this.eatWord('null')) {
      return { kind: 'null', pos: start, raw: 'null', value: null };
    }
    throw this.error('只支持 true / false / null 三个字面量');
  }

  private eatWord(word: string): boolean {
    if (this.src.startsWith(word, this.i)) {
      this.i += word.length;
      return true;
    }
    return false;
  }

  private parseNumber(): JsonNumberNode {
    const start = this.i;
    if (this.src[this.i] === '-' || (this.lenient && this.src[this.i] === '+')) {
      this.i++;
    }
    let digits = 0;
    while (this.i < this.len && isDigit(this.src[this.i])) {
      this.i++;
      digits++;
    }
    if (this.i < this.len && this.src[this.i] === '.') {
      this.i++;
      while (this.i < this.len && isDigit(this.src[this.i])) {
        this.i++;
        digits++;
      }
    }
    if (digits === 0) {
      throw this.error('不是合法的数字');
    }
    const e = this.src[this.i];
    if (e === 'e' || e === 'E') {
      this.i++;
      if (this.src[this.i] === '+' || this.src[this.i] === '-') {
        this.i++;
      }
      let expDigits = 0;
      while (this.i < this.len && isDigit(this.src[this.i])) {
        this.i++;
        expDigits++;
      }
      if (expDigits === 0) {
        throw this.error('指数部分缺少数字');
      }
    }
    const raw = this.src.slice(start, this.i);
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw this.error(`数字 ${raw} 超出可表示范围`);
    }
    return { kind: 'number', pos: start, raw, value };
  }

  private parseStringLiteral(): JsonStringNode {
    const start = this.i;
    const quote = this.src[this.i];
    this.i++;
    let out = '';
    for (;;) {
      if (this.i >= this.len) {
        throw this.error('字符串没有结束引号');
      }
      const c = this.src[this.i];
      if (c === quote) {
        this.i++;
        break;
      }
      if (c === '\\') {
        this.i++;
        out += this.readEscape();
        continue;
      }
      if (c === '\n') {
        throw this.error('字符串跨行未转义（换行请写成 \\n）');
      }
      out += c;
      this.i++;
    }
    return { kind: 'string', pos: start, raw: this.src.slice(start, this.i), value: out };
  }

  private readEscape(): string {
    if (this.i >= this.len) {
      throw this.error('转义符后意外结束');
    }
    const c = this.src[this.i++];
    switch (c) {
      case '"':
        return '"';
      case "'":
        return "'";
      case '\\':
        return '\\';
      case '/':
        return '/';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case 'u':
        return this.readUnicodeEscape();
      default:
        if (this.lenient) {
          return c;
        }
        throw this.error(`不支持的转义 '\\${c}'`);
    }
  }

  private readUnicodeEscape(): string {
    const first = this.readHex4();
    if (first >= 0xd800 && first <= 0xdbff && this.src[this.i] === '\\' && this.src[this.i + 1] === 'u') {
      const save = this.i;
      this.i += 2;
      const second = this.readHex4();
      if (second >= 0xdc00 && second <= 0xdfff) {
        return String.fromCodePoint(0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00));
      }
      this.i = save;
    }
    return String.fromCodePoint(first);
  }

  private readHex4(): number {
    const hex = this.src.slice(this.i, this.i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
      throw this.error('\\u 之后需要 4 位十六进制数');
    }
    this.i += 4;
    return parseInt(hex, 16);
  }

  private skipTrivia(): void {
    while (this.i < this.len) {
      const c = this.src[this.i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        this.i++;
        continue;
      }
      if (this.lenient && c === '/' && this.src[this.i + 1] === '/') {
        while (this.i < this.len && this.src[this.i] !== '\n') {
          this.i++;
        }
        continue;
      }
      if (this.lenient && c === '/' && this.src[this.i + 1] === '*') {
        this.i += 2;
        while (this.i < this.len && !(this.src[this.i] === '*' && this.src[this.i + 1] === '/')) {
          this.i++;
        }
        this.i = Math.min(this.i + 2, this.len);
        continue;
      }
      if (this.lenient && c === '#' && (this.i === 0 || this.src[this.i - 1] === '\n')) {
        while (this.i < this.len && this.src[this.i] !== '\n') {
          this.i++;
        }
        continue;
      }
      break;
    }
  }

  private error(message: string): JsonSyntaxError {
    let line = 1;
    let column = 1;
    for (let k = 0; k < this.i && k < this.len; k++) {
      if (this.src[k] === '\n') {
        line++;
        column = 1;
      } else {
        column++;
      }
    }
    return new JsonSyntaxError(message, this.i, line, column);
  }
}
