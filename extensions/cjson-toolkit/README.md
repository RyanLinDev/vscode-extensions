<div align="center">

# cjson-toolkit

**cJSON 工具箱 —— ESP32 / ESP-IDF 的 JSON ↔ C 三件套**

`VS Code 1.90+` · `TypeScript` · `1 个按钮 + 8 个命令 + 3 个 CLI` · `真 gcc + 真 cJSON 往返测试`

[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.90.0-blue?style=flat-square)](#安装)
[![Lang](https://img.shields.io/badge/Lang-TypeScript-blue?style=flat-square)](#开发与验证)
[![Target](https://img.shields.io/badge/target-cJSON%20%2F%20ESP--IDF-orange?style=flat-square)](#安装)
[![Tests](https://img.shields.io/badge/tests-real%20compile%20round--trip-green?style=flat-square)](#开发与验证)
[![Deps](https://img.shields.io/badge/runtime%20deps-0-red?style=flat-square)](#开发与验证)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

</div>

---

ESP32 / ESP-IDF 写 cJSON 的三件套，一个插件三个方向：

| 方向 | 干什么 | 什么时候用 |
|---|---|---|
| **JSON → C 代码** | 粘一段 JSON，出 `cJSON_AddStringToObject(...)` 那一串构建代码 | 要拼 MQTT / HTTP / LLM 的请求体，懒得一条条手写 |
| **C 代码 → JSON** | 打开/粘贴一段 cJSON 的 C 代码，还原出它拼出来的 JSON 树 | 看别人的代码、review 自己的请求体、确认字段有没有漏 |
| **JSON + 键 → 取值代码** | 粘一段 JSON，点一个键（`can.bitrate`、`msgs[*].content`），出把这个值读出来的代码 | 收到响应体要解析，`cJSON_GetObjectItem` + 判空 + 取 `valuestring/valueint` 那几行不用手敲 |

三个方向是同一套 API 的子集，能对上：**生成方向产出的代码，反解方向必须原样读回来**；**取值方向读的键，必须能读到生成方向写进去的值**（两条都有自动化测试守着，见下文）。

## 一个按钮 + 八个命令 + 三个 CLI

**编辑器标题栏上只有一个按钮**（`{}` 图标，命令 id `cjsonToolkit.menu`）：点开是一个菜单，七项功能全在里面 ——
三个面板 + 四个"就地处理选中 JSON"。当前没选中 JSON 时，那四项会排到后面并写明「需要先在编辑器里选中一段 JSON」，
不会点了没反应。按钮在 `editorHasSelection` / `.json` / `.c/.h/.cpp/.hpp` 场景下都出现。

七个功能各自也还是独立命令（`Ctrl+Shift+P` 里能搜到、能绑自己的快捷键），选中 JSON 后右键菜单里也有那四项。

| 用法 | 入口 |
|---|---|
| **工具箱菜单（标题栏那个按钮）** | `cJSON: 打开工具箱菜单` · 标题栏 `{}` 图标 |
| JSON → C 代码（面板） | `cJSON: JSON → C 代码生成器` · `Ctrl+Alt+K` |
| C 代码 → JSON（面板） | `cJSON: C 代码 → JSON 预览` · `Ctrl+Shift+J` |
| JSON + 键 → 取值代码（面板） | `cJSON: JSON 取值代码生成器` · `Ctrl+Shift+L` |
| 选中 JSON → 就地生成并替换 | `cJSON: 选中的 JSON 生成 C 代码并插入` · `Ctrl+Alt+J`（右键菜单也有） |
| 选中 JSON → 只复制代码 | `cJSON: 选中的 JSON 生成 C 代码并复制` |
| 选中 JSON → 挑一个键 → 插入取值代码 | `cJSON: 选中 JSON → 选键生成取值代码（插入）` · `Ctrl+Alt+L`（右键菜单也有） |
| 选中 JSON → 挑一个键 → 复制取值代码 | `cJSON: 选中 JSON → 选键生成取值代码（复制）` |
| 命令行：JSON → C | `node tools/json2cjson.js '<json>'` |
| 命令行：C → JSON | `node tools/cjson2json.js main.c` |
| 命令行：JSON + 键 → 取值代码 | `node tools/cjsonkey.js --path can.bitrate '<json>'` |

三个面板共用同一套外壳：输入区高度跟着内容走（不留大片空白）、中间分隔条可拖动（双击恢复）、右上角一键 `左右分栏`，选择会记住。

### 生成器面板（JSON → C）

```json
{"device":"lcd","online":true,"can":{"bitrate":500000},"tags":["a","b"]}
```

↓

```c
cJSON* root = cJSON_CreateObject();
cJSON_AddStringToObject(root, "device", "lcd");
cJSON_AddBoolToObject(root, "online", true);
cJSON* can = cJSON_CreateObject();
    cJSON_AddNumberToObject(can, "bitrate", 500000);
cJSON_AddItemToObject(root, "can", can);
cJSON* tags = cJSON_CreateArray();
    cJSON_AddItemToArray(tags, cJSON_CreateString("a"));
    cJSON_AddItemToArray(tags, cJSON_CreateString("b"));
cJSON_AddItemToObject(root, "tags", tags);
```

生成风格开关（VSCode 设置里搜 `cJSON 工具箱`）：

| 选项 | 默认 | 说明 |
|---|---|---|
| `cjsonToolkit.rootVar` | `root` | 根变量名 |
| `cjsonToolkit.indent` | 4 空格 | 缩进方式 |
| `cjsonToolkit.pointerStyle` | `right` | `cJSON* x` / `cJSON *x` |
| `cjsonToolkit.boolStyle` | `bool` | `AddBoolToObject(p,"k",true)` 或 `AddTrueToObject(p,"k")` |
| `cjsonToolkit.wrapInFunction` | `false` | 包成 `cJSON* json_build(void) { ... return root; }` |
| `cjsonToolkit.functionName` | `json_build` | 函数壳的名字 |
| `cjsonToolkit.includeNullCheck` | `true` | 函数壳里插 `if (root == NULL) return NULL;` |
| `cjsonToolkit.includeDelete` | `false` | 末尾生成 `cJSON_Delete(root);` |
| `cjsonToolkit.escapeNonAscii` | `false` | 中文转 `\xNN`；默认保留 UTF-8 原文 |

### 取值面板（JSON + 键 → 取值代码）

粘一段 JSON，下面的键列表按 JSON 的结构列出来（类型徽章 + 值预览 + 缩进层级），**点哪个键就出哪个键的取值代码**；
路径框还能当过滤器用（输入 `bitr` 就只剩匹配的键），也可以直接手写路径。

```json
{ "data": { "can": { "bitrate": 500000 } }, "msgs": [ {"content": "hi"}, {"content": "yo"} ] }
```

点 `data.can.bitrate`（默认「逐级判空」风格）↓

```c
const cJSON* data = cJSON_GetObjectItemCaseSensitive(root, "data");
if (data == NULL || !cJSON_IsObject(data)) {
    return ESP_ERR_INVALID_ARG; /* "data" 缺失或类型不符 */
}
const cJSON* can = cJSON_GetObjectItemCaseSensitive(data, "can");
if (can == NULL || !cJSON_IsObject(can)) {
    return ESP_ERR_INVALID_ARG; /* "data.can" 缺失或类型不符 */
}
const cJSON* bitrate = cJSON_GetObjectItemCaseSensitive(can, "bitrate");
if (bitrate == NULL || !cJSON_IsNumber(bitrate)) {
    return ESP_ERR_INVALID_ARG; /* "data.can.bitrate" 缺失或类型不符 */
}
int bitrate_val = bitrate->valueint;
```

点 `msgs[*].content`（`[*]` = 遍历数组）↓

```c
const cJSON* msgs = cJSON_GetObjectItemCaseSensitive(root, "msgs");
if (msgs == NULL || !cJSON_IsArray(msgs)) {
    return ESP_ERR_INVALID_ARG; /* "msgs" 缺失或类型不符 */
}
const char* content_val = NULL; /* 默认值：取不到或类型不符时就是它 */
const cJSON* msgs_item = NULL;
cJSON_ArrayForEach(msgs_item, msgs) {
    const cJSON* content = cJSON_GetObjectItemCaseSensitive(msgs_item, "content");
    if (cJSON_IsString(content)) {
        content_val = content->valuestring;
        /* TODO: 在这里用 content_val：循环体每个元素走一次 */
    }
}
```

**键路径写法**：

| 写法 | 意思 |
|---|---|
| `can.bitrate` | 嵌套对象 |
| `tags[0]` / `tags[i]` | 数组元素（下标写数字或变量都行） |
| `msgs[*].content` | `[*]` = 遍历每个元素，生成 `cJSON_ArrayForEach` 循环 |
| `["a.b"].c` | 键名里有点/方括号/空格时用引号包起来 |
| 留空 | 根节点本身（根是标量时就这么用） |

**三种取值风格**（面板与设置里都能选）：

| 风格 | 长什么样 | 什么时候用 |
|---|---|---|
| `guard` 逐级判空（默认） | 每级一个变量 + `if (x == NULL \|\| !cJSON_IsXxx(x))`，缺失时按「缺失时」处理 | 必填字段；嵌入式里最稳的那种 |
| `compact` 紧凑链式 | 每级一行 `父 ? 取子 : NULL`，末尾一次类型校验 + 默认值兜底，不提前返回 | 可选字段，代码短一截 |
| `direct` 一条到底 | 单表达式直接取值（超长自动折行），**不判空**，注释里写明风险 | 临时脚本、字段一定有保障时 |

「缺失时」三选一（仅 `guard` 生效）：`return 表达式`（默认 `ESP_ERR_INVALID_ARG`）/ `goto 标签` / `用默认值继续`。
取值类型可以 `自动`，也可以强制成 `string / int / double / bool / null（判断是不是 null）/ 对象节点 / 数组节点`
—— 类型和 JSON 里的实际类型对不上会**直接报错并列出该层现有的键**，不会偷偷生成读错内存的代码。

设置项：`cjsonToolkit.accessStyle`、`accessMissing`、`accessReturnExpr`、`accessGotoLabel`、`accessDefaultExpr`、
`accessType`、`accessCaseSensitive`、`accessArraySize`（根变量名 / 缩进 / 指针风格 / 中文转义与生成方向共用）。

### 预览面板（C → JSON）

- 上半（或左半）是**沙箱**：粘 C 代码，实时出 JSON 卡片，每张卡片单独可复制
- 下半是**当前编辑器文件**：打开面板时就解析，编辑器改动防抖 400ms 自动跟着刷新
- 反解器支持的 cJSON API 子集：`CreateObject/Array/String/Number/Bool/True/False/Null/Raw`、
  `AddItemToObject(CS)`、`AddItemToArray`、`AddString/Number/Bool/True/False/Null/Raw/Array/Object To/ToObject`、
  `ReplaceItemInObject`、`ReplaceItemInArray`、`InsertItemInArray`、`SetValuestring`、`Duplicate`、`Parse(字面量)`、
  以及 `Print/PrintUnformatted/Delete/free`（用来认根）
- 认不出来的变量不瞎猜，渲染成 `«变量名»` 让你自己看；解析过程中的提示（跳过了什么、哪个键没找到）列在结果上方
- 根是谁：变量名是 `root / json / out / payload / msg / j / doc / object / response`，或者被 `cJSON_Print` / `cJSON_Delete` 用过的那个

### 命令行

```bash
# —— JSON → C ——
node tools/json2cjson.js '{"a":1,"b":[true,null]}'
node tools/json2cjson.js @payload.json --func build_payload
cat payload.json | node tools/json2cjson.js --root req --ascii
node tools/json2cjson.js @payload.json --check     # 只校验 JSON 语法，退出码 0/1

# —— C → JSON ——
node tools/cjson2json.js main.c
cat llm.c | node tools/cjson2json.js --compact
node tools/cjson2json.js --check main.c            # 只问"找没找到 JSON 根"，退出码 0/1

# —— JSON + 键 → 取值代码 ——
node tools/cjsonkey.js --keys @reply.json                 # 先看看有哪些键可点
node tools/cjsonkey.js --path data.can.bitrate @reply.json
node tools/cjsonkey.js --path 'msgs[*].content' --var msg @reply.json --style compact
cat reply.json | node tools/cjsonkey.js --path code --missing default
```

## 设计取舍（都是踩过坑才这么定的）

**生成方向**

- **标量走 `Add*ToObject` 一行，容器先起变量再挂上去**：嵌套对象/数组有独立变量名（`messages`、`list_0`），跟手写习惯一致，也方便单独改某一层。
- **数字按源码原文输出**：`1e3` 不会被改写成 `1000`；但超过 `long long` 的整数（>19 位）会转成 `123....0` 浮点字面量 —— 否则 C 编译器直接报 `integer constant is so large that it is unsigned`，连编译都过不了。超过 15 位有效数字会给"cJSON 用 double 存数，值可能变"的提醒。
- **`\xNN` 后面紧跟十六进制字符时断开字符串**：C 的 `\x` 是贪婪的，`"\x1fA"` 会被当成一个字符，所以生成 `"\x1f" "A"`。
- **中文（或纯符号）键名派不出 C 标识符**时变量名退化成 `obj` / `arr` + 编号；**键名字符串永远是原文**，功能不受影响。
- **重复键以最后一个为准**（与 `JSON.parse` 一致）并提醒 —— `cJSON_AddItemToObject` 不覆盖同名旧项，照抄会出现两个同名键。
- **默认宽松解析**：允许 `//` `/* */` 注释、尾逗号、单引号、不带引号的键。从日志/抓包/JS 里抄来的 JSON 大多不严格，容错比苛刻有用；`--strict` 走严格校验。
- 生成代码用到 `true` / `false`，C 文件记得 `#include <stdbool.h>`（C++ 不需要）。

**取值方向**

- **每级都 `cJSON_IsXxx` 校验，不是只看 NULL**：键存在但类型不对（该是数字却是个对象）时 `cJSON_GetObjectItem` 返回的也是非 NULL，光判空照样读出垃圾。
- **容器目标（对象/数组节点）的变量声明不放进 `if` 块里**：放进去变量就被关在块内，用户拿不到 —— 容器一律走 `父 ? 取子 : NULL` 链，声明留在当前层。
- **`[*]` 循环体里不生成 `return` / `goto`**：循环里提前退出的语义会变（一个元素缺失就把整段丢掉），所以循环体统一用「正向判断 + 默认值」并留一行 TODO。
- **类型不匹配就报错，不硬转**：对象取成 `int` 这种生成出来必然读错内存，宁可报错并列出该层现有的键。
- **字符串提醒内存归属**：`valuestring` 指向 cJSON 内部内存，`cJSON_Delete` 之后失效，要长期保存得自己拷贝。
- **数组遍历用 cJSON 自带的 `cJSON_ArrayForEach`**（1.7+ 的宏），不手写 `child/next` 链。
- **推不出类型（空数组、越界下标）时按用户指定的类型生成，但会提醒**：不猜也不硬报错，因为这时候只有用户知道真实数据长什么样。

**反解方向（合并时做的两处修正）**

反解器本体来自原 `cjson2json` 插件，**原样搬入**，只改了两处它确实认不出来的 C 写法 —— 因为生成方向正好会产出这两种：

1. **`\xNN` 转义**：原版把 `"\xe4\xbd\xa0"` 变成 `xe4xbdxa0`（中文全废）。现在连续的 `\xNN` 按 UTF-8 字节解码，另外补上 `\b \f \v \0 \uXXXX`。
2. **相邻字符串字面量拼接**：C 里 `"\x01" "A"` 是一个字符串，原版只认单个字面量，于是会把整段字符串判成"认不出的变量"。

## 开发与验证

```bash
npm install
npm run compile     # tsc，无错误
npm test            # 240 项测试（8 个测试文件）
npm run package     # 打包 vsix
```

| 测试文件 | 覆盖 |
|---|---|
| `test/unit.js` | JSON 解析器报错定位、宽松/严格模式、重复键、命名规则、C 转义（含贪婪 `\x`）、面板转义与 CSP、生成 CLI |
| `test/manifest.js` | 清单体检：命令 ⇄ 菜单 ⇄ 快捷键 ⇄ activationEvents 不许有死引用，**标题栏只准挂一个按钮**（`cjsonToolkit.menu`，图标 `$(json)`），工具箱菜单里七项必须都是真命令，挂标题栏的命令必须带图标（合并时掉过 `$(json)`），`config.ts` 读的每个设置项都必须在 package.json 里声明，`@types/vscode` 不许高于 `engines.vscode` |
| `test/cjson2json.js` | 反解器行为（转义/拼接/多种 API/多根/没根）+ 反解 CLI |
| `test/extension-host.js` | 注入假 `vscode` 后真 `require` 扩展：八条命令注册、**工具箱菜单**（七项齐全、可用的排前面、没选区时写明原因、选中哪项就 `executeCommand` 哪项、取消不动作）、选区替换、剪贴板、快速选择流程、三个面板的 postMessage 协议 |
| `test/accessor.js` | 取值方向：键路径解析与报错、键清单、三种风格的生成结果、类型不匹配/路径不存在的报错，**17 个取值 × 3 种风格 + 9 个边角样本的真编译真运行**，运行时缺字段/类型不符时返回默认值或提前返回，CLI 的参数与退出码 |
| `test/panel-dom.js` | 取值面板 webview 脚本的**真 DOM 行为**（headless Edge）：键列表渲染与缩进、点键名填路径并发消息、路径框当过滤器、无匹配提示、复制/插入按钮、隐藏键列表并记住、非逐级判空时灰掉「缺失时」、错误与空态反馈 |
| `test/roundtrip.js` | **双向**：生成 C 代码 → 真 gcc + 真 cJSON 编译运行 → 打印 JSON 与原输入逐键逐值逐顺序比对；再把同一段 C 代码交给反解器解析，要求结果与原始 JSON 一致 |
| `test/circle.js` | **跨进程闭环**：两个 CLI 拼起来 —— JSON → `json2cjson.js` → C 代码 → `cjson2json.js` → JSON，用 12 个样本（中文 / 控制字符 / `--ascii` / 函数壳 / 根数组 / 空容器）与原输入比对 |

`test/roundtrip.js` 与 `test/accessor.js` 是这个项目里唯一算数的证明：生成/取值的代码都要和**真 cJSON**
一起过 `-std=c99 -Wall -Wextra -Werror`（生成的代码不许有任何警告），跑起来用真值比对。
`test/accessor.js` 还专门用"生成时给一份 JSON、运行时喂另一份 JSON"来验证判空分支真的生效
（缺字段 → 返回默认值 / `ESP_ERR_INVALID_ARG`，而不是崩或者读到垃圾）。

`test/panel-dom.js` 守的是**面板里那些按钮**：字符串断言全绿也可能按钮连了个寂寞，
所以它用 headless Edge 打开面板页面、真的 `dispatchEvent` 点一遍。它已经抓到过两个真 bug
（切风格时「缺失时」没跟着灰掉、没有代码时复制按钮没禁用）。

`test/circle.js` 守的是**合并**这件事本身：两个方向各自有测试不等于拼起来还咬得住。

```bash
node test/run-all.js        # 全部
node test/accessor.js       # 只跑取值方向（需要 PATH 里有 gcc）
node test/panel-dom.js      # 只跑面板真 DOM（需要 Edge；用 EDGE 环境变量可换浏览器）
node test/roundtrip.js      # 只跑双向编译验证
node test/circle.js         # 只跑两个 CLI 的跨进程闭环
```

真编译的公共夹具在 `test/cjsonBuild.js`（两个方向共用）；测试用的 cJSON 源码在 `test/cjson/`；
构建产物写到系统临时目录（工程路径含中文，MinGW 的 gcc 在非 ASCII 路径下读文件不保险）。

## 安装

`Ctrl+Shift+P` → `Extensions: Install from VSIX...` → 选 `cjson-toolkit-0.2.0.vsix` → 重开窗口
（或 `code --install-extension cjson-toolkit-0.2.0.vsix --force`）。

## 来历

0.1.x 合并自两个插件：`json2cjson`（JSON → C，含 CLI）与 `cjson2json`（C → JSON 预览，源码工程在 `Desktop\cjson-previewer`）。
命令 id 统一成 `cjsonToolkit.*`，设置项统一成 `cjsonToolkit.*`；两个旧插件可以直接卸载。
0.2.0 加上第三个方向「JSON + 键 → 取值代码」（`src/accessor*.ts` + `tools/cjsonkey.js`），
把「拼请求体」和「解析响应体」两头补齐。
