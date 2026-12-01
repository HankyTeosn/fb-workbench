# CHANGELOG 2026-11-04 · 文案按文字系统分桶 + 跨行轮换

## 背景

文案源模式（抓 `v1.hitokoto.cn` 这类站点）上线后有个明显破绽：抓来的句子不分语种，
一句中文可能被塞进缅甸语位、一句英文被塞进阿拉伯语位。语言标签和文字对不上，
比不换文案还显眼。另外两条隐性重复：

- 内置库兜底按「语言 + 文件种子」取句子，全表同一种语言永远是同一句，
  8 条广告的德语位全是同一行字，人工扫一眼就知道是批量生成；
- 源文案每个语言只取一句，固定语言跨广告同样次次相同。

## 做法

### 1. 按文字系统分桶（`01/lib/engine/66-copy.js`）

- `SCRIPT_RANGES`：22 组 Unicode 区间（cjk / hangul / thai / lao / myanmar / khmer /
  deva / bengali / gurmukhi / gujarati / tamil / telugu / kannada / malayalam / sinhala /
  arabic / hebrew / greek / cyrillic / armenian / georgian / ethiopic）。
- `textScript(s)`：数每种文字系统的字符数，取最多的那个；一个都没有就当 `latin`。
- `SCRIPT_OF_LANG` + `scriptOfLang(lang)`：语言 → 需要哪种文字。表里没有的（欧洲语种为主）
  默认 `latin`；大小写不敏感，`Chinese (Traditional)` 也认。

`buildCopyFromPool()` 改成先分桶再发：

- 句子按 `textScript` 进桶，每个桶各自用同一 RNG 洗牌；
- 每个语言只从自己文字的桶里取；桶里一句都没有 → 记进 `missing`，
  交给 `applyCopy` 用内置库补该语种的母语文案（宁可换成本语言的真句子，也不拿外文冒充）；
- 相邻语言取句子时游标 +1，避免整排语言印同一句。

### 2. 跨行轮换

- 源文案：每个语言保留最多 3 套备选（`map[lang].alts`），`applyCopy` 按广告行 `i % alts.length` 轮着用。
- 内置库兜底：种子改成 `seed + 行号 * 131`，同一语言在不同广告行拿到不同句子。
- 结果：固定语言（比如 German）在 8 条广告里不再次次同一句。

### 3. 顺带修掉的输入时序 bug

`#copyUrls` 是 textarea，输入走 320ms 防抖才写进 `state.adv`。
手快的人在防抖没到点时就点「抓取」，会按上一版地址去抓（实测表现为只抓到默认源）。
现在按钮点击时先 `state.adv.copyUrls = els.copyUrls.value` 再抓。

### 4. 反馈更具体

- `#copyInfo`：「目标 N 种语言：源文案 X 种 · 内置母语补 Y 种（文案源 M 句 · 2/2 源成功）」，
  还有多少种没文案也直接写出来。
- 报告「语言位文案随机化」段：新增「抓到句子的文字系统」与
  「这批广告里没抓到同文字句子的语言、已用内置库补母语文案」，
  后者只列这批实际用到的语言（以前把整池 79 种全列出来，等于噪音）。

## 验证

- `tools/verify-export-logic.mjs`：108 项全绿。`[9]` 新增覆盖：
  - 拉丁语种只拿拉丁句、中文句不落拉丁位；
  - 没有同文字句子时记 `missing`，且该语言不拿外语句子；
  - 缅甸语位拿到缅甸文、缅甸文不给德语位；
  - `textScript` 认中文 / 西里尔 / 阿拉伯，`scriptOfLang` 认变体与大小写；
  - 内置兜底按行换句、源文案按行轮换。
- `check / smoke / guard / verify-constants / verify-exporter` 全绿。
- `engine-baseline.mjs`：导出字节指纹（csvIn / xlsx / xlsxBatched / zip / plain / zipEntries）
  与改前完全一致，仅公开 API 多了 `textScript`、`scriptOfLang`；基准已重写（旧备份 `%TEMP%\baseline_bak3.json`）。
- headless 实测（3 条 × 4 语言位、pin=German、两个本地假源：JSON 一路 + HTML 一路）：
  - `langs = [Hindi, Greek, Bulgarian, German] / [Kurdish (Kurmanji), Punjabi, Azerbaijani, German] / [Mongolian, Arabic, Burmese, German]` —— 固定语言始终末位；
  - 标题：缅甸位 `သင့် ဖိဒ်အတွက် အသစ်တစ်ခု`、印地位 `इस हफ़्ते क्या बदला`、希腊位 `Κάτι νέο για τη ροή σου`、保加利亚位 `Нещо ново за твоя канал`（都是内置母语文案）；
  - 拉丁语种拿到源里的英文句子，且三行各不相同（`Slow morning...` / `Another plain...` / `A calm everyday line...`）；
  - `2/2 源成功`，JSON 源 3 句、HTML 源 5 句，脏句（价格 / 链接 / emoji）全被洗掉。

## 边界

- 文字系统只到「哪一种字」这一层，分不出英语 / 德语 / 法语。抓到的英文句子仍会落进德语位、
  法语位——文字对得上、语言不对。想让每个位都是母语，用内置库（79 种母语文案）或给文案源加
  `{lang}` 占位按语言分别抓。
- 池子小时同一文字的多语言共用几句（45 个拉丁语种分 3–4 句是必然），文案源句子越多越不撞。
- 10 个语言位的上限没变，这套只解决「同一组语言重复出现」的问题。
