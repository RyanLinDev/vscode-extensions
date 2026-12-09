"use strict";
/**
 * Core converter: parse ESP32 / ESP-IDF style C code that uses the cJSON
 * library and reconstruct the JSON tree it builds.
 *
 * Supported (subset of cJSON API, the parts actually used in ESP32 code):
 *   cJSON *o = cJSON_CreateObject();
 *   cJSON *a = cJSON_CreateArray();
 *   cJSON *s = cJSON_CreateString("x");
 *   cJSON *n = cJSON_CreateNumber(1.5);
 *   cJSON *b = cJSON_CreateBool() / cJSON_CreateTrue() / cJSON_CreateFalse();
 *   cJSON *raw = cJSON_CreateRaw("\"x\"");
 *   cJSON_AddItemToObject(parent, "key", child);
 *   cJSON_AddItemToArray(array, child);
 *   cJSON_AddItemToObjectCS(parent, "key", child);
 *   cJSON_AddStringToObject(parent, "key", "v");
 *   cJSON_AddNumberToObject(parent, "key", 1.5);
 *   cJSON_AddBoolToObject(parent, "key", cJSON_True / cond);
 *   cJSON_AddTrueToObject / cJSON_AddFalseToObject / cJSON_AddNullToObject
 *   cJSON_AddRawToObject(parent, "key", "\"raw\"")
 *   cJSON_AddArrayToObject(parent, "key")
 *   cJSON_SetValuestring(node, "v");
 *   cJSON_ReplaceItemInObject(parent, "key", node);
 *   cJSON_ReplaceItemInArray / cJSON_InsertItemInArray
 *   cJSON_Duplicate(node, 1)
 *
 * Unknown variables stay as symbolic references and are rendered as
 * «varname» so the user can see what the code refers to.
 *
 * 本地改动（合并进 cJSON 工具箱时加的，原版没有）：
 *   1. unescapeC 支持 \xNN（连续的 \xNN 按 UTF-8 字节解码）、\b \f \v \0 \uXXXX
 *      —— 原版会把 `\xe4\xbd\xa0` 变成 "xe4xbdxa0"，中文全废；
 *   2. parseCStringLiteral 支持相邻字符串字面量拼接（C 的 "\x01" "A"），
 *      生成器为了避免 \x 贪婪解析就是这么输出的；
 *   3. 去掉指向不存在 sourcemap 的 sourceMappingURL 尾注。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.convertCjson = convertCjson;
exports.nodeToJson = nodeToJson;
exports.nodeToPrettyJsonString = nodeToPrettyJsonString;
const ROOT_SYMBOLS = ['root', 'json', 'out', 'payload', 'msg', 'j', 'doc', 'object', 'response'];
function stripComments(src) {
    // remove // line comments and /* */ block comments (naive but fine here)
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
}
/** Tokenize a C string literal content, handling simple escapes. */
function unescapeC(s) {
    let out = '';
    let bytes = []; // 连续的 \xNN 先攒着，再按 UTF-8 解码（一个汉字 = \xe4\xbd\xa0）
    const flushBytes = () => {
        if (bytes.length) {
            out += Buffer.from(bytes).toString('utf8');
            bytes = [];
        }
    };
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch !== '\\') {
            flushBytes();
            out += ch;
            continue;
        }
        const e = s[++i];
        if (e === 'x') {
            const hex = s.slice(i + 1, i + 3);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
                bytes.push(parseInt(hex, 16));
                i += 2;
                continue;
            }
        }
        flushBytes();
        switch (e) {
            case 'n': out += '\n'; break;
            case 't': out += '\t'; break;
            case 'r': out += '\r'; break;
            case 'b': out += '\b'; break;
            case 'f': out += '\f'; break;
            case 'v': out += '\v'; break;
            case '0': out += '\u0000'; break;
            case '"': out += '"'; break;
            case "'": out += "'"; break;
            case '\\': out += '\\'; break;
            case 'u': {
                const hex4 = s.slice(i + 1, i + 5);
                if (/^[0-9a-fA-F]{4}$/.test(hex4)) {
                    out += String.fromCharCode(parseInt(hex4, 16));
                    i += 4;
                }
                break;
            }
            default: out += e; break;
        }
    }
    flushBytes();
    return out;
}
function splitArgs(argstr) {
    // split top-level comma args respecting (), [] and strings
    const out = [];
    let depth = 0, inStr = false, cur = '';
    for (let i = 0; i < argstr.length; i++) {
        const ch = argstr[i];
        if (inStr) {
            cur += ch;
            if (ch === '\\' && i + 1 < argstr.length) {
                cur += argstr[++i];
                continue;
            }
            if (ch === '"')
                inStr = false;
            continue;
        }
        if (ch === '"') {
            inStr = true;
            cur += ch;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{')
            depth++;
        if (ch === ')' || ch === ']' || ch === '}')
            depth--;
        if (ch === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
            continue;
        }
        cur += ch;
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}
function parseCStringLiteral(expr) {
    const t = expr.trim();
    // 支持相邻字符串字面量拼接：C 里 "\x01" "A" 是一个字符串
    if (!/^"(?:[^"\\]|\\.)*"(?:\s*"(?:[^"\\]|\\.)*")*$/.test(t))
        return undefined;
    const parts = t.match(/"(?:[^"\\]|\\.)*"/g) || [];
    return unescapeC(parts.map((p) => p.slice(1, -1)).join(''));
}
/** Parse a numeric expression (literals, simple arithmetic, casts). */
function parseNumber(expr) {
    let e = expr.trim().replace(/\((?:float|double|int|long|unsigned|char)\s*\)/g, '').trim();
    // casts like (uint8_t)
    e = e.replace(/\((?:u?int\d*_t|size_t)\s*\)/g, '').trim();
    const n = Number(e.replace(/[fFuUlL]+$/, ''));
    if (!Number.isNaN(n) && /^[\s\d.+-]*(?:0[xX][0-9a-fA-F]+|\d)/.test(e))
        return n;
    return undefined;
}
function parseBoolExpr(expr) {
    const t = expr.trim();
    if (t === 'true' || t === 'cJSON_True')
        return true;
    if (t === 'false' || t === 'cJSON_False')
        return false;
    if (/^(1|!0)$/.test(t))
        return true;
    if (/^(0)$/.test(t))
        return false;
    return undefined; // runtime condition -> leave symbolic-ish
}
function strNode(s) { return { kind: 'string', value: s }; }
function symNode(name) { return { kind: 'symbol', value: name }; }
/** Find matching close paren index for the '(' at index open. */
function matchParen(src, open) {
    let depth = 0, inStr = false;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === '"')
                inStr = false;
            continue;
        }
        if (ch === '"') {
            inStr = true;
            continue;
        }
        if (ch === '(')
            depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
function convertCjson(code) {
    const logs = [];
    const vars = new Map();
    const roots = [];
    let src = stripComments(code);
    // Also strip preprocessor lines
    src = src.replace(/^\s*#.*$/gm, '');
    // Single pass over statements: handle declarations and calls in order.
    // We process statements line-ish but must support multi-line calls; use a
    // statement splitter on ';' at depth 0 outside strings/parens.
    const statements = splitStatements(src);
    for (const rawStmt of statements) {
        const stmt = rawStmt.trim();
        if (!stmt)
            continue;
        handleStatement(stmt, vars, roots, logs);
    }
    // Final sweep: any non-empty object/array variable is a root, even if it
    // was empty at declaration time (body-style code without a Print call).
    // Skip nodes already contained inside another root (nested sub-objects).
    const contains = (root, target) => {
        if (root === target)
            return true;
        for (const c of root.children ?? [])
            if (contains(c.node, target))
                return true;
        return false;
    };
    for (const [name, node] of vars) {
        if ((node.kind === 'object' || node.kind === 'array') &&
            (node.children?.length ?? 0) > 0 && !roots.includes(node)) {
            const nested = roots.some(r => contains(r, node));
            if (!nested)
                roots.push(node);
            else
                logs.push(`Variable "${name}" is nested inside another root — not listed separately.`);
        }
    }
    if (roots.length === 0) {
        logs.push('No JSON root detected. Roots are variables named like: ' + ROOT_SYMBOLS.join(', ') + ', or any variable passed to cJSON_Print / cJSON_PrintUnformatted / cJSON_Delete / cJSON_AddItemToObject chains.');
    }
    return { roots, logs };
}
function splitStatements(src) {
    const out = [];
    let depth = 0, inStr = false, cur = '';
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
            cur += ch;
            if (ch === '\\') {
                cur += src[++i] ?? '';
                continue;
            }
            if (ch === '"')
                inStr = false;
            continue;
        }
        if (ch === '"') {
            inStr = true;
            cur += ch;
            continue;
        }
        if (ch === '(' || ch === '[')
            depth++;
        if (ch === ')' || ch === ']')
            depth--;
        if (ch === '{' || ch === '}') {
            // function/brace boundary: drop the signature part, keep nothing
            cur = '';
            continue;
        }
        if (ch === ';' && depth <= 0) {
            out.push(cur);
            cur = '';
            continue;
        }
        cur += ch;
    }
    if (cur.trim())
        out.push(cur);
    return out;
}
function handleStatement(stmt, vars, roots, logs) {
    // Pattern: [cJSON *][type *]name = expr;  OR expr; (bare call)
    const declM = stmt.match(/^(?:cJSON\s*\*\s*|const\s+cJSON\s*\*\s*)?([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/);
    if (declM) {
        const name = declM[1];
        const expr = declM[2].trim();
        const node = evalExpr(expr, vars, logs, roots);
        vars.set(name, node);
        maybeAddRoot(name, node, vars, roots);
        return;
    }
    // bare call like cJSON_AddItemToObject(a,b,c);
    evalExpr(stmt, vars, logs, roots);
}
function maybeAddRoot(name, node, vars, roots) {
    if (node.kind === 'symbol')
        return;
    const lower = name.toLowerCase();
    if (ROOT_SYMBOLS.includes(lower) && !roots.includes(node))
        roots.push(node);
}
function evalExpr(expr, vars, logs, roots) {
    expr = expr.trim();
    // string literal
    const lit = parseCStringLiteral(expr);
    if (lit !== undefined && /^"/.test(expr))
        return strNode(lit);
    // number / bool literal
    if (/^-?\d/.test(expr) || /^\(/.test(expr)) {
        const n = parseNumber(expr);
        if (n !== undefined)
            return { kind: 'number', value: n };
    }
    const b = parseBoolExpr(expr);
    if (b !== undefined && !/^cJSON_(Create|Add)/.test(expr))
        return { kind: 'bool', value: b };
    // variable reference
    if (/^[A-Za-z_]\w*$/.test(expr)) {
        return vars.get(expr) ?? symNode(expr);
    }
    // function call(s) — possibly chained like cJSON_AddItemToObject(a,...)?no chains in C
    const callM = expr.match(/^([A-Za-z_]\w*)\s*\(/);
    if (callM) {
        const fn = callM[1];
        const openIdx = expr.indexOf('(');
        const closeIdx = matchParen(expr, openIdx);
        if (closeIdx === -1)
            return symNode(expr);
        const argstr = expr.slice(openIdx + 1, closeIdx);
        const args = splitArgs(argstr);
        const trailing = expr.slice(closeIdx + 1).trim(); // e.g. , more calls? unlikely
        const result = callFunction(fn, args, vars, logs, roots);
        // Handle things like "cJSON_CreateObject()" followed by nothing
        if (trailing) {
            // e.g. `(cJSON*)x` style casts handled elsewhere; ignore trailing
        }
        return result;
    }
    // cast expression like (const char *)x  or  (double)x
    const castM = expr.match(/^\((?:const\s+)?[\w\s\*]+\)\s*([\s\S]+)$/);
    if (castM)
        return evalExpr(castM[1], vars, logs, roots);
    return symNode(expr);
}
function callFunction(fn, args, vars, logs, roots) {
    const argNodes = () => args.map(a => evalExpr(a, vars, logs, roots));
    const keyOf = (i) => {
        const k = parseCStringLiteral(args[i] ?? '');
        return k !== undefined ? k : (args[i] ?? '?');
    };
    switch (fn) {
        case 'cJSON_CreateObject': return { kind: 'object', children: [] };
        case 'cJSON_CreateArray': return { kind: 'array', children: [] };
        case 'cJSON_CreateString': {
            const s = parseCStringLiteral(args[0] ?? '');
            return s !== undefined ? strNode(s) : symNode(args[0] ?? 'string');
        }
        case 'cJSON_CreateStringReference': {
            const s = parseCStringLiteral(args[0] ?? '');
            return s !== undefined ? strNode(s) : symNode(args[0] ?? 'string');
        }
        case 'cJSON_CreateNumber': {
            const n = parseNumber(args[0] ?? '');
            return n !== undefined ? { kind: 'number', value: n } : symNode(args[0] ?? 'number');
        }
        case 'cJSON_CreateBool':
        case 'cJSON_CreateTrue': return { kind: 'bool', value: true };
        case 'cJSON_CreateFalse': return { kind: 'bool', value: false };
        case 'cJSON_CreateNull': return { kind: 'null' };
        case 'cJSON_CreateRaw': {
            const s = parseCStringLiteral(args[0] ?? '');
            return { kind: 'raw', value: s ?? args[0] };
        }
        case 'cJSON_Duplicate': {
            const src = evalExpr(args[0] ?? '', vars, logs, roots);
            return deepCopy(src);
        }
        case 'cJSON_SetValuestring': {
            const target = evalExpr(args[0] ?? '', vars, logs, roots);
            const s = parseCStringLiteral(args[1] ?? '');
            if (target && s !== undefined) {
                target.kind = 'string';
                target.value = s;
            }
            return target ?? symNode('SetValuestring');
        }
        case 'cJSON_AddItemToObject':
        case 'cJSON_AddItemToObjectCS': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const key = keyOf(1);
            const child = evalExpr(args[2] ?? '', vars, logs, roots);
            return addChild(parent, key, child, logs, fn);
        }
        case 'cJSON_AddItemToArray': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const child = evalExpr(args[1] ?? '', vars, logs, roots);
            return addChild(parent, undefined, child, logs, fn);
        }
        case 'cJSON_AddStringToObject': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const key = keyOf(1);
            const s = parseCStringLiteral(args[2] ?? '');
            return addChild(parent, key, s !== undefined ? strNode(s) : symNode(args[2] ?? 'string'), logs, fn);
        }
        case 'cJSON_AddNumberToObject': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const key = keyOf(1);
            const n = parseNumber(args[2] ?? '');
            return addChild(parent, key, n !== undefined ? { kind: 'number', value: n } : symNode(args[2] ?? 'number'), logs, fn);
        }
        case 'cJSON_AddBoolToObject': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const key = keyOf(1);
            const bv = parseBoolExpr(args[2] ?? '');
            return addChild(parent, key, bv !== undefined ? { kind: 'bool', value: bv } : symNode(args[2] ?? 'bool'), logs, fn);
        }
        case 'cJSON_AddTrueToObject': return addChild(evalExpr(args[0] ?? '', vars, logs, roots), keyOf(1), { kind: 'bool', value: true }, logs, fn);
        case 'cJSON_AddFalseToObject': return addChild(evalExpr(args[0] ?? '', vars, logs, roots), keyOf(1), { kind: 'bool', value: false }, logs, fn);
        case 'cJSON_AddNullToObject': return addChild(evalExpr(args[0] ?? '', vars, logs, roots), keyOf(1), { kind: 'null' }, logs, fn);
        case 'cJSON_AddRawToObject': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const key = keyOf(1);
            const s = parseCStringLiteral(args[2] ?? '');
            return addChild(parent, key, { kind: 'raw', value: s ?? args[2] }, logs, fn);
        }
        case 'cJSON_AddArrayToObject': return addChild(evalExpr(args[0] ?? '', vars, logs, roots), keyOf(1), { kind: 'array', children: [] }, logs, fn);
        case 'cJSON_AddObjectToObject': return addChild(evalExpr(args[0] ?? '', vars, logs, roots), keyOf(1), { kind: 'object', children: [] }, logs, fn);
        case 'cJSON_ReplaceItemInObject': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const key = keyOf(1);
            const child = evalExpr(args[2] ?? '', vars, logs, roots);
            if (parent.kind === 'object') {
                const idx = parent.children.findIndex(c => c.key === key);
                if (idx >= 0)
                    parent.children[idx] = { key, node: child };
                else {
                    logs.push(`ReplaceItemInObject: key "${key}" not found, appending`);
                    parent.children.push({ key, node: child });
                }
            }
            return child;
        }
        case 'cJSON_ReplaceItemInArray': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const idx = parseNumber(args[1] ?? '');
            const child = evalExpr(args[2] ?? '', vars, logs, roots);
            if (parent.kind === 'array' && idx !== undefined && parent.children[idx]) {
                parent.children[idx] = { node: child };
            }
            return child;
        }
        case 'cJSON_InsertItemInArray': {
            const parent = evalExpr(args[0] ?? '', vars, logs, roots);
            const idx = parseNumber(args[1] ?? '');
            const child = evalExpr(args[2] ?? '', vars, logs, roots);
            if (parent.kind === 'array' && idx !== undefined) {
                parent.children.splice(Math.max(0, Math.min(idx, parent.children.length)), 0, { node: child });
            }
            return child;
        }
        case 'cJSON_Parse': {
            const s = parseCStringLiteral(args[0] ?? '');
            logs.push('cJSON_Parse found: converting the literal JSON directly' + (s === undefined ? ' (argument not a literal)' : ''));
            if (s !== undefined) {
                try {
                    return parsedJsonToNode(JSON.parse(s));
                }
                catch {
                    return symNode('Parse(' + s + ')');
                }
            }
            return symNode(args[0] ?? 'Parse');
        }
        case 'cJSON_Print':
        case 'cJSON_PrintUnformatted':
        case 'cJSON_Delete':
        case 'cJSON_free':
        case 'free':
            // printing/deleting marks the root
            const r = evalExpr(args[0] ?? '', vars, logs, roots);
            if (r && r.kind !== 'symbol' && !rootsContains(roots, r))
                roots.push(r);
            return r;
        default:
            // Unknown call: if it has one arg, pass through its evaluation
            if (args.length === 1)
                return evalExpr(args[0], vars, logs, roots);
            logs.push(`Unsupported function: ${fn}() — treated as unknown`);
            return symNode(fn + '(...)');
    }
}
function rootsContains(roots, n) {
    return roots.some(r => r === n);
}
function addChild(parent, key, child, logs, fn) {
    if (!parent || parent.kind === 'symbol') {
        logs.push(`${fn}: parent is unknown/undefined variable — child "${key ?? '(array item)'}" skipped`);
        return child;
    }
    if (parent.kind === 'object') {
        if (key === undefined) {
            logs.push(`${fn}: missing key for object`);
            return child;
        }
        parent.children.push({ key, node: child });
    }
    else if (parent.kind === 'array') {
        parent.children.push({ node: child });
    }
    else {
        logs.push(`${fn}: parent is a ${parent.kind}, not object/array`);
    }
    return child;
}
function deepCopy(n) {
    if (n.children) {
        return { kind: n.kind, value: n.value, children: n.children.map(c => ({ key: c.key, node: deepCopy(c.node) })) };
    }
    return { kind: n.kind, value: n.value };
}
function parsedJsonToNode(v) {
    if (v === null)
        return { kind: 'null' };
    if (typeof v === 'object' && Array.isArray(v))
        return { kind: 'array', children: v.map(x => ({ node: parsedJsonToNode(x) })) };
    if (typeof v === 'object')
        return { kind: 'object', children: Object.entries(v).map(([k, x]) => ({ key: k, node: parsedJsonToNode(x) })) };
    if (typeof v === 'number')
        return { kind: 'number', value: v };
    if (typeof v === 'boolean')
        return { kind: 'bool', value: v };
    return { kind: 'string', value: String(v) };
}
/** Render CjsonNode trees to plain JSON value(s) for display. */
function nodeToJson(n) {
    switch (n.kind) {
        case 'object': {
            const o = {};
            for (const c of n.children ?? [])
                o[c.key ?? '?'] = nodeToJson(c.node);
            return o;
        }
        case 'array': return (n.children ?? []).map(c => nodeToJson(c.node));
        case 'string': return n.value;
        case 'number': return n.value;
        case 'bool': return n.value;
        case 'null': return null;
        case 'raw':
            try {
                return JSON.parse(n.value);
            }
            catch {
                return `«raw: ${n.value}»`;
            }
        case 'symbol': return `«${n.value}»`;
    }
}
/** Render back to a cJSON-style C snippet (reverse direction, handy check). */
function nodeToPrettyJsonString(n, indent = 2) {
    return JSON.stringify(nodeToJson(n), null, indent);
}
