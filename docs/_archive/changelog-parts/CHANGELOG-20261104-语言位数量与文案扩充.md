# 2026-11-04 语言位使用数量 + 内置文案扩充

## 背景

前两轮把「固定语言落备选位」和「语言位文案随机化」做进来了。剩下两个短板：

1. **语言位永远铺满 10 个**。过审其实只需要 3–5 个语言位，剩下空着审核面更小、导入更快，也更不像「批量翻译」的产物。
2. **内置库每种语言只有 3 套文案**。同一语言跨 8 条广告轮换，第 4 条就开始撞句子。

## 一、语言位使用数量（2–10）

引擎：`01/lib/engine/65-lang.js` → `randomizeLanguages(headers, rows, opts)`

```js
// opts 新增 slotsMax
var maxSlots = parseInt(opts.slotsMax, 10);
if (!(maxSlots > 0)) maxSlots = slots.length;        // 不传 = 用满
if (maxSlots > slots.length) maxSlots = slots.length;

var effective = Math.min(positions.length, maxSlots); // 实际填几位
var need = pin ? effective - 1 : effective;           // 固定语言占最后一位
```

写回规则：

- `k < effective`：照旧写语言标签；
- `k >= effective`：语言列置空，**并把该位对应的 `Additional Title N` / `Additional Body N` 一起清空**（只清语言列会留下外语文案，导入后可能出现「语言位空着但正文还在」的脏数据）；
- `res.pinSlot` 改用 `positions[effective - 1]`，固定语言始终落在**使用范围内的最后一位**；
- 新增回报：`res.keepSlots`（实际使用位数）、`res.slotsUsed`（用了哪几列）。

界面（`01/workbench.html`）：多语言随机化段新增 `#langSlots` 下拉（10/8/6/5/4/3/2，默认 10）。

接线（`01/workbench.js`）：

- `state.adv.langSlots = 10`；
- `collectLang()` 传 `slotsMax: parseInt(state.adv.langSlots, 10) || 10`；
- plan 新增 `langKeepSlots`；
- 导出预览显示「语言位 10 个（用了 3 个，其余留空）」；
- 报告「多语言随机化」段新增一行「语言位使用数：3 / 10（其余位的语言、标题、正文已清空）」；
- 预设存取沿用 `[data-adv]` 整包，无需额外字段。

## 二、内置文案库扩充

`01/lib/engine/66-copy.js` 新增 `EXTRA_COPY`：给 24 个高频投放语言每种再补 **3 个标题 + 3 个正文**，格式 `[标题1..3, 正文1..3]`，加载时并入 `GENERIC_COPY`（只补不覆盖）。

覆盖语言：English、Portuguese、Spanish、German、French、Italian、Dutch、Polish、Russian、Turkish、Arabic、Hindi、Indonesian、Vietnamese、Thai、Chinese (Simplified)、Chinese (Traditional)、Japanese、Korean、Filipino、Malay、Urdu、Bengali、Ukrainian。

效果：这 24 种语言的轮换空间从 3 套 → 6 套；其余 55 种仍是 3 套（低频语种，先不动）。

文案风格与主库一致：日常推广语、不涉业务、不带品牌/金额/链接/emoji、标题 ≤40 字符、正文 ≤90 字符。

## 验证

- `tools/verify-export-logic.mjs`：**116 项全绿**。`[8]` 由 20 项增至 28 项，新增：
  - 语言位使用数 3 只填前 3 位、其余为空；
  - 固定语言仍在最后一个使用位；
  - `pinSlot` 落在使用范围内；
  - 未使用位的标题、正文一起清空；
  - `keepSlots` 回报实际用量；
  - 不传 `slotsMax` 时用满全部语言位；
  - 高频语言内置文案 ≥6 套。
- `check.mjs` / `smoke.mjs` / `guard.mjs` / `verify-constants.mjs` / `verify-exporter.mjs` 全过。
- `engine-baseline.mjs --compare`：`✓ engine 指纹与基准完全一致（121 行 / 31 列）`（本轮没有新增 API 符号，导出字节不变）。
- headless 真浏览器（`_selftest7.html`，2 行 ×10 语言位，`langSlots=3`、固定 German、文案用内置库）：
  - `langs0 = ["Georgian","Nepali","German","","","","","","",""]`，标题/正文同样只前 3 位有值；
  - `keepSlots=3 pinSlot=2 changed=2`；
  - 第二行语言组完全不同（`["Croatian","Irish","German",...]`）；
  - 报告里分别出现「语言位使用数：3 / 10」与「固定语言位置：语言位 2」。

## 边界

- `slotsMax` 只影响**多语言广告**（≥2 个非空语言位）；单语言广告原样保留。
- 固定语言占最后一位，所以 `slotsMax=2` 就是「一个随机语种 + 固定语言」；想只要固定语言，关掉随机化。
- 清空的语言位不会自动补回：把 `slotsMax` 调大后再洗一次即可（原表里的语言标签已被覆盖，需要重新导入原文件）。
- 报告表里「原语言组」显示的是本次运行读到的值，多次清洗同一份文件看不出历史。
