# 2026-11-04 多语言语言位随机化

只动 m01（`01/lib/engine/65-lang.js` 新增 + `01/workbench.js` 接线 + `01/workbench.html` 高级选项多一段），
不碰导入、不碰模块间消息协议、不碰导出文件格式。

## 一、为什么要这个

FB 的多语言广告一条最多 10 个语言位（`Default Language` + `Additional Language 1-9`），这是模板列的硬上限，
多写的列会被静默丢掉。所以想覆盖更多语种只能**加行**：同一个 `Ad Set ID` 下放多条广告，每条各带 ≤10 种语言。

问题出在这儿——从已有的 1-1-8 结构（1 系列 / 1 组 / 8 条广告）导出来时，8 条广告的语言位是**一模一样的 10 种**。
清洗、清 ID、导进新账户之后，8 条广告还是在抢同一批语种的人，等于把 1 条广告复制了 8 遍。

## 二、改成什么样

高级选项里多一段「多语言随机化」：

- **开关**：`data-adv="langRandom"`，关了整个功能不参与计算（默认关，所以老行为逐字不变）。
- **固定语言**：`data-adv="langPin"` 下拉，选项跟着语言池生成；选了之后每条广告的语言组里都保留它，并且固定落在第一个非空语言位（`Default Language`）。留空则整组全随机。
- **重新洗牌**：`state.adv.langSeed + 1`，只换随机种子。
- **语言池**：`#langPool` 文本域，一行一个，也吃逗号/顿号/分号，`#` 开头当注释，大小写不敏感去重。默认 79 个常用语言，可以整块粘贴覆盖。存档与预设都会带上它。

### 只换标签，不动槽位

多语言导出的 10 个位本来就是同一套文案，所以这里**只改语言列的值**：

- 槽位顺序不动（原来哪几个位有语言，改完还是那几个位有值）；
- 标题/正文/链接/素材一律不动，位与位的对应关系保持原样；
- 固定语言替换第一个非空位，其余位从池里随机取且**互不重复**。

如果某条广告各语言位的标题/正文**并不相同**（真的做过翻译），换标签等于把法语正文标成德语。
这种广告会被点出来：导入自检里加一条 warn，写明条数和前几个广告名，让你关掉随机化单独处理。

### 确定性随机

`seed + 行号 + Ad ID/Ad Name` 用 FNV-1a 摊成种子，再走 mulberry32。
同样的设置重复计算得到同样的结果——**预览、变更对比、分批复核不会每次刷新都跳**；只有点「重新洗牌」才变。

### 池子不够时不硬凑

语言池里的语言比这条广告的语言位还少（比如池子只有 2 个、广告有 10 个位），摇不出不重复的一组，
这条广告**保持原样**并记一条警告，不会拿重复语言去糊一个「看起来改过」的结果。

## 三、插在管线的什么位置

`computePlan()` 第 4.6 步，素材 Hash 映射之后、清列之前：

```js
var langRes = state.adv.langRandom
  ? E.randomizeLanguages(headers, mediaRes.rows, collectLang())
  : { rows: mediaRes.rows, changed: 0, ... };
var cleaned = langRes.rows.map(r => E.cleanRow(r, set));
```

放这个位置的原因：语言列不是 ID 列，清列逻辑不会碰它们；但必须排在清 ID 之前——
清完 `Ad ID` 之后行就失去身份，随机种子没法从 Ad ID 派生（会退化成纯行号，插入/删除行就整片错位）。

## 四、新增分片 `65-lang.js`

挂在 `60-rename.js` 之后、`70-io.js` 之前（`index.txt` 与 `workbench.html` 的 `<script>` 顺序同步改了）。
对外接口：

| 符号 | 作用 |
| --- | --- |
| `E.LANG_POOL` / `E.LANG_POOL_TEXT` | 默认语言池（数组 / 换行文本） |
| `E.parseLangPool(text)` | 文本 → 去重数组 |
| `E.findLanguageColumns(headers)` | 找出 10 个语言位 `[{slot, index, column}]` |
| `E.randomizeLanguages(headers, rows, opts)` | 主函数，返回 `{rows, changed, rowsChanged, warnings, skipped, poolSize, pin, slots}` |

`randomizeLanguages` 不就地改行（`rows.map(r => r.slice())`），失败路径返回原样行，调用方永远能拿到可用的 `rows`。

## 五、看得见的地方

- 高级区那一段下面实时提示：`检测到 10 个语言位，其中 8 条是多语言广告（有 ≥2 个语言位）。`
- 导出预览「本次改动」多一行：`语言随机化 8 条 · 10 个语言位 · 固定 German · 池 79`。
- 处理报告多一节「多语言随机化（N 条）」，带一张 `| 行 | 广告名 | 原语言组 | 新语言组 |` 对照表（最多 200 行）。
- 运行日志里的警告并入「导入自检」，和别的 warn 一起计数。

## 六、验证

`tools/verify-export-logic.mjs` 新增 `[8] 多语言语言位随机化`，15 项，覆盖：
识别 10 个位、语言池解析（注释/空行/大小写重复）、3 条全部改写、原行不被就地改、
改写后仍 10 个非空位、行内不重复、整组异于原来、同种子稳定、换种子会变、
固定语言落在首位且其余位不含它、单语言广告原样保留、文案不一致时给警告、池子太小时不硬凑。

真浏览器侧验（headless Chrome 打开 `workbench.html`，喂 3 条 ×10 语言的夹具，勾全选、开开关、固定 German、读报告）：

```
langInfo1 = 检测到 10 个语言位，其中 3 条是多语言广告（有 ≥2 个语言位）。
repHas    = yes      repCount = 3      expRows = 3
repTable  = ad1  English / French / … / Danish  →  German / Albanian / Croatian / Indonesian / … / Afrikaans
```

其余自检全绿：`check.mjs`、`smoke.mjs`、`guard.mjs`、`verify-constants.mjs`、`verify-exporter.mjs`，
`engine-baseline.mjs --compare` 指纹一致（121 行 / 31 列，导出字节与改动前完全相同——功能默认关，不碰老路径）。

## 七、边界

- 语言位上限仍是 10。想覆盖更多语种只能加行，插件不替你拆行（拆行要清 `Ad ID`、留同一个 `Ad Set ID`、改 `Ad Name` 防重名，见 `fb_multilang_split.py` 那套纪律）。
- 默认语言池是按 FB 的命名风格（`English` 而不是 `English (US)`，只有变体才带括号）整理的常用语种，**不是官方全量清单**。广告管理器语言下拉里的字面值才是准的，遇到导入报「语言无效」就把那一项从池里改掉或删掉。
- 同一条广告组里两条广告随机出同一组语言的理论概率存在（池子 79 取 9），没做跨行去重——真撞上了点一次「重新洗牌」就错开了。
