# 2026-11-04 导出逻辑改造

这次只动导出链路（`01/workbench.js` + `01/lib/engine/*`），不动导入、不动 UI 结构、不动各模块之间的消息协议。
所有行为改动都有测试兜着：`tools/verify-export-logic.mjs`（纯 node，37 项）和 `tools/verify-exporter.mjs`（真 Chromium，分批与报告用例）。

## 一、分批导出会悄悄忽略输出格式

**现象**：导出格式选 CSV 或 TSV，再把「分批」打开，导出的 ZIP 里全是 `.xlsx`，UI 上没有任何提示。

**原因**：`doExport()` 的分批分支把格式写死了：

```js
if (plan.batch) {
  name = base + '.zip';
  entries = plan.batch.batches.map(b => ({ name: ..., data: E.buildXlsx(headers, b.rows) }));
}
```

**改法**：新增 `buildBatchEntries(plan)`，按 `plan.format` 决定每批内容——

- `xlsx` → `E.buildXlsx(headers, rows)`
- `csv` / `tsv` → `new TextEncoder().encode(E.serializePlain(headers, rows, delim))`

ZIP 文件名同时带上格式：`xxx_分批3批_CSV.zip`；导出卡 pill 显示 `3 批 · ZIP · CSV`；预览弹窗写「3 个 CSV 打包成 ZIP」。

## 二、分批包里的文件名会撞车

**现象**：系列名里带 `/`、`:`、`?` 之类字符时，两个不同系列清洗后可能得到同一个文件名，ZIP 里出现两个同名条目，解压时后者覆盖前者，**导出条数悄悄变少**。

**原因**：`E.safeFileName()` 把 `\/:*?"<>|` 统一换成 `_`，`系列A/B` 与 `系列A:B` 都变成 `系列A_B`，而分批时直接拿它当条目名，没有查重。

**改法**：`batchEntryNames(plan)` 里用一个 `used` 表记录已占用名字，撞上就补 `_2`、`_3`。
名字算法单独抽出来，是因为处理报告要列真实文件名——不能为了拿个名字真去生成一遍 xlsx。

顺带修了 `safeFileName` 截断 `slice` 会切开代理对（emoji 系列名变乱码）的问题。

## 三、切「分批」时 UI 不重算

**现象**：改成分批后，导出卡 pill 还写着「单文件」，预览弹窗显示的还是单文件格式。文件本身是对的（导出时重算了），但看起来像没生效。

**原因**：`bindOptionEvents()` 里 `outFormat` / `batchMode` / `batchSize` 三个监听器只做了 `saveLast(); renderExport();`，没有 `recompute()`。

**改法**：三个监听器统一改成 `saveLast(); recomputeSoon();`（150 ms 防抖，避免拖 `batchSize` 数字时每敲一位都全量重算）。`batchSize` 的值还夹到 1–200。

## 四、处理报告的三个口径问题

| 问题 | 原来 | 现在 |
| --- | --- | --- |
| 格式写死 | `每批 xlsx`（不管实际导出什么） | `每批 CSV` / `每批 TSV` / `每批 XLSX` |
| 分批清单只有批次名 | `- 系列A：10 条` | `` - `系列A_clean.csv`：10 条（系列A） ``，列的是真实包内文件名 |
| 自检表没有影响行数 | `\| 级别 \| 行 \| 列 \| 说明 \|` | 多一列「影响行数」，聚合后的问题才看得出严重程度 |

## 五、引擎侧的性能与正确性（`01/lib/engine/`）

| 文件 | 问题 | 改法 |
| --- | --- | --- |
| `20-parse.js` `analyze()` | 行循环里每行新建一个 `cell()` 闭包；广告组靠线性扫描匹配（每行最多比 300 次）；`campMap` 用普通 `{}`，Campaign ID 为 `__proto__` 时系列会被吞 | 列索引提到循环外、`cell()` 提成单例 `pick(r,i)`；改用 `Object.create(null)`；新增 `akey = ckey + '\u0000' + askey` 索引，O(1) 命中 |
| `30-repair.js` `parseAuto()` | 健康大文件也被整份容错重解析（耗时内存翻倍），容错产出的伪行还会盖掉严格解析的正确结果 | 容错开关从 `warnings.length` 改成结构性问题判定（未闭合引号 / 丢行 / 全丢）；`detectBlocky` 的廉价判断提前到全文件扫描之前 |
| `60-rename.js` `dedupeRows()` | 整行 `map+join('\u0001')` 成巨型字符串塞 Map，550 列 × 5 万行时内存爆量 | 改为 `Map(AdID → Map(指纹 → 行数组))`，FNV-1a 指纹（字段间 `h ^= 0x1f` 防跨字段撞码），撞指纹再逐列确认 |
| `70-io.js` `replaceMediaIds()` | 用 `String.replace(key, to)`，`to` 里含 `$&` / `$1` 会被当替换模板展开 | 改 `split(key).join(value)`，字面替换 |
| `70-io.js` `validateForImport()` | 每行 push 一条 issue，5 万行同名就是 5 万个对象 | 按「级别 + 列 + 原文」聚合并记 `count`，首条保留行号 |
| `70-io.js` `safeFileName()` | 截断可能切开代理对 | 截断后检查 `charCodeAt` 落在 `0xD800–0xDBFF` 就回退一个字符 |

**一个被证伪的怀疑**：ZIP 里的中文文件名会不会乱码？不会——`40-xlsx.js` 的 `zipStore()` 早就给条目名写了 `0x0800`（UTF-8）标志位，local header 和 central header 都写了。这块没改。

## 六、怎么验的

```bash
node tools/verify-export-logic.mjs   # 纯 node，37 项：去重/解析/替换/聚合/文件名/2 万行护栏
node tools/verify-exporter.mjs       # 真 Chromium，含 [4.5] 分批格式、[4.6] 报告口径
node tools/engine-baseline.mjs --compare   # engine 行为指纹必须与基准一致（121 行 / 31 列）
node tools/e2e.mjs                   # 35/35 真浏览器闭环
```

**旧逻辑 vs 新逻辑的对照实测**（把容错开关临时改回 `warnings.length` 跑同一份夹具）：

```
契据：广告一,"第一段
第二段"          （2 列，正文里有换行）

旧：method=lenient rows=2   → ["广告一","\"第一段"] / ["第二段\""]   ← 断成两条，第二条只有 1 个字段
新：method=strict  rows=1   → 正文换行原样保留
```

这不是纸面优化，是真会把一条广告导出成两条废行。

## 七、边界

- 分批的批次数只跟系列/数量有关，与格式无关；改格式不会改变批次划分。
- ZIP 里条目名撞车补 `_2`，但**批次名本身**（报告里括号内那个）保持原样，方便对照源数据。
- `analyze()` 的广告组索引依赖 `Campaign ID + Ad Set ID` 组合；两者都为空的行仍按行序各自成组，与旧行为一致。
- 报告自检表在没有任何问题时整段不画（避免出现空表）。
