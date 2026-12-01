# 2.6.2 待审改动独立复核（round6）

复核日期：2026-11-17。范围：列分类、类型保真自检、配置持久化及其测试。本代理持久修改三个 `tools/` 测试与本报告；外部会话的产品修改单独说明。本报告发现、行号及变异针对开始时快照，两个 JS 的 SHA-256 见变异章节。开始读取时版本为 2.6.1；复核期间有并发修改：版本更新为 2.6.2、6 个页面文件变化，随后 `20-parse.js` 增加表头 trim 修复。本代理未执行这些修改，全部保留。本目录没有 Git 元数据。当前状态的复验见末尾；初始问题与并发修复不能混为同一时间点。

## 结论

- **以下计数针对初始快照；并发修复后的逐项结果见“并发修复后复验”。不能据最初自检认定“导出后类型一定不变”。** `sameAdTypeIssues` 有 **5 类类型漏判**（F1/F2/F3/F4/F6），另有 **1 类目录引用完整性缺口**（F5；仍是 catalog，不冒称三分类发生变化）。
- 列分类的 **68 个显式列名归属及分支优先级正确**：3 个对象 ID 恒清，30 个 OBJECT_REFS、8 个 SHARED_REFS 和 8 个素材列受 `cleanDefault` 控制，15 个声明列受 `cleanOptional` 控制，4 个目录列另行处理。没有跨组重复。**边界存在 1 处确定遗漏：`Additional Image N Crops`**（F7）。大小写变体另列为兼容边界，不以未经验证的 Meta 行为判定覆盖源户。
- 原测试下发现 **7 条独立存活变异**：`verify-engine-parse.mjs` 3 条，`verify-m01-compute-plan.mjs` 4 条。补强测试后，这 7 条均被杀死；每次变异后均恢复原始 Buffer，后续并发产品修改全部保留。
- 配置改动的当前行为正确：保存时移除 `langRandom` / `copyRandom` 且不改变当前会话；读取旧配置时均重置为 false。本轮加入真实函数行为断言并完成变异验证。
- 本地运行确认实际 JS 行为；没有把分类推测或样表检查写成 Meta 导入实证。目录列真实样表覆盖不足的部分，使用明确列出的合成输入验证。

## 证据与复现入口

临时证据目录：`%TEMP%\codex-review-20261117-round6\`。脚本均在此目录，未向 `tools/` 添加临时 `.mjs`。

| 文件 | 内容 |
| --- | --- |
| `review.mjs` | `snapshot` 保存产品哈希；`survey` 读取 `index.txt`，逐个动态 `import` 11 个引擎分片，读取磁盘广告样表，执行类型探针 |
| `headers-survey.json` / `headers-union.json` | 真实样表的全部列名、分类和未分类列，不保存原始单元格数据 |
| `type-probes.json` / `edge-probes.json` / `real-compute-probes.json` | 下列输入的真实函数返回值；含 `.index` 的内存修正对照 |
| `desired-regressions.mjs` / `.log` | 对 F1–F7 断言应有行为，初始快照得到 **7/7 failing**，退出码 1 |
| `mutate.mjs` | 每条变异使用 `fs.readFileSync` 保存 Buffer，`finally` 原样 `writeFileSync` 恢复，再 `Buffer.equals` 检查 |
| `mutations-baseline.json` / `mutations-strengthened.json` | 7 条变异在补强前后的退出码、结尾计数、行号及恢复前后 SHA-256 |
| `baseline-*.log` / `strengthened-*.log` | 各变异测试完整输出 |
| `product-before.json` / `product-integrity.json` | 产品文件的复核前哈希及最终完整性比较 |
| `all-final.log` | 最终 `node tools/all.mjs` 完整输出 |

```powershell
node "$env:TEMP\codex-review-20261117-round6\review.mjs" survey --original
node "$env:TEMP\codex-review-20261117-round6\edge-probes.mjs" --original
node "$env:TEMP\codex-review-20261117-round6\desired-regressions.mjs" --original
# --original 从 TEMP 的初始 Buffer 在内存重放，不覆盖当前产品。最后一条预期退出码 1。
```

## 列分类逐项核对

`defaultClean` 是历史 API 名，**不是当前界面的默认清空行为**。`01/workbench.js:62` 的 `cleanDefault: false` 与 `01/lib/engine/20-parse.js:232` 决定这些列默认保留。

### 全部显式列名（68 个）

| 集合 | 个数 | 每一个列名 | 归属 |
| --- | ---: | --- | --- |
| REQUIRED_CLEAN | 3 | `Campaign ID`<br>`Ad Set ID`<br>`Ad ID` | required / 恒清 |
| OBJECT_REFS | 30 | `Creation Package Config ID`<br>`Campaign Page ID`<br>`App Destination Page ID`<br>`Place Page Set ID`<br>`Application ID`<br>`Offer ID`<br>`Offline Event Data Set ID`<br>`Lead Form ID`<br>`Story ID`<br>`Event ID`<br>`Call Extension Phone Data ID`<br>`Retailer IDs`<br>`Mockup ID`<br>`Facebook App ID`<br>`iOS App Store ID`<br>`iPad App Store ID`<br>`iPhone App Store ID`<br>`Windows Store ID`<br>`Location Cluster IDs`<br>`Location Set IDs`<br>`Excluded Location Cluster IDs`<br>`Custom Audiences`<br>`Excluded Custom Audiences`<br>`Flexible Inclusions`<br>`Flexible Exclusions`<br>`Product Audience Specs`<br>`Excluded Product Audience Specs`<br>`Dynamic Audiences`<br>`Excluded Dynamic Audiences`<br>`Targeted Business Locations` | defaultClean / 开关 false 时保留 |
| SHARED_REFS | 8 | `Link Object ID`<br>`Instagram Account ID`<br>`Instagram Account ID (New)`<br>`Optimized Conversion Tracking Pixels`<br>`Conversion Tracking Pixels`<br>`Optimized Custom Conversion ID`<br>`Optimized Pixel Rule`<br>`Optimized Event` | defaultClean / 开关 false 时保留 |
| KNOWN_DEFAULT | 8 | `Video ID`<br>`Image Hash`<br>`Image Crops`<br>`Video Thumbnail URL`<br>`Image File Name`<br>`Instagram Platform Image Hash`<br>`Instagram Platform Image Crops`<br>`Instagram Platform Image URL` | defaultClean / 开关 false 时保留 |
| CATALOG_COLS | 4 | `Product Set ID`<br>`Catalog ID`<br>`Product Catalog ID`<br>`Template URL` | catalog / auto、keep、drop |
| OPTIONAL_CLEAN | 15 | `Beneficiary`<br>`Payer`<br>`Advertiser (financial ads in Australia)`<br>`Payer (financial ads in Australia)`<br>`Beneficiary (financial ads in Taiwan)`<br>`Payer (financial ads in Taiwan)`<br>`Advertiser (Taiwan)`<br>`Payer (Taiwan)`<br>`Advertiser (Singapore)`<br>`Payer (Singapore)`<br>`Advertiser (securities ads in India)`<br>`Payer (securities ads in India)`<br>`Beneficiary (selected locations)`<br>`Payer (selected locations)`<br>`Additional Custom Tracking Specs` | optional / cleanOptional 控制 |

这些集合互不相交。`classifyColumns` 的执行顺序是目录→恒清→OBJECT_REFS→SHARED_REFS→可选→素材→模式。每个命中分支均 `continue`，`seen` 还在全部类别间共享。故 `Campaign Page ID`、`Link Object ID`、`Product Catalog ID` 虽然也满足 `/ ID$/i`，不会再被模式规则抓一次。反转输入、重复输入、两侧空白输入均已增加断言，验证保序和去重。

### 模式规则的完整边界

| 位置 | 模式 | 实际归属、覆盖及顺序结论 |
| --- | --- | --- |
| `20-parse.js:118` | `/ ID$/i`、`/ IDs$/i`、`/^ID$/i` | `defaultClean`；覆盖 `Additional Video 9 ID` / `Product 3 - Video ID` 等。显式目录和对象列已提前结束，不跨组重复。未知 ID 类列只有开关开启才清，不应一律提升到恒清。 |
| `20-parse.js:119` | `/Hash$/i`、`/Image Crops$/i`、`/Thumbnail URL$/i` | `defaultClean`；`Product 3 - Image Crops` 命中，`Additional Image 1 Crops` **不命中**，见 F7。 |
| `20-parse.js:120` | `/^Additional Image \d+ Hash$/i`、`/^Product \d+ - (Image Hash\|Image Crops\|Video ID)$/i` | 同为 `defaultClean`；所匹配的名字已被 118/119 行完整覆盖。这一分支目前冗余，但不产生重复，也不是误清。 |
| `20-parse.js:121` | `/^Additional Video \d+ ID$/i`、`/^Additional Video \d+ Thumbnail URL$/i` | 同为 `defaultClean`；同样被 118/119 行覆盖。 |
| `20-parse.js:122` | `/Marketing Message .*(Image Hash\|Video ID\|Video Thumbnail URL)/i` | `defaultClean`；没有首尾锚点，能识别带后缀如 `Marketing Message 2 - Video ID (New)` 的列。范围较宽，但本次真实列名无对应误清实例。 |
| `20-parse.js:123` | `/Instagram Account ID/i` | `defaultClean`；标准名及 `(New)` 已由 SHARED_REFS 提前命中；本行还覆盖其他后缀。无重复。 |
| `20-parse.js:102` / `124` | 空表头；其他未命中列 | 空列跳过；未命中列不进入任何清空组，因此语言、文案、链接、目标、预算等保留。 |

**没有发现规范大小写的真实对象 ID 漏出 required，也没有发现真实语义列被默认清掉。** 这不等于开关开启时的全部边界正确：F7 的裁剪列遗漏确实存在；F6 是分类正常而检测索引不一致导致目录自动误清。

## 逐条发现

### F1 · 语言列 API 接口错配，所有正常数组行的语言类型检测失效

- **位置：** `01/workbench.js:1851`；真实接口在 `01/lib/engine/65-lang.js:302`、`307`。测试桩在 `tools/verify-m01-compute-plan.mjs:108` 附近返回数字，与实际对象接口不同。
- **现象：** `findLanguageColumns` 返回 `[{slot:0,index:0,column:'Default Language'}]`；自检使用 `var ci = langCols[i]`，随后访问 `row[ci]`，普通数组会访问 `row['[object Object]']`，读到 undefined。当前 `kindOf` 对非目录广告实际只能返回 plain。
- **复现输入：** `headers=['Default Language']; before=[['English']]; after=[['']]` → `[]`。反向 `before=[['']]; after=[['English']]` 同样为 `[]`。`Additional Language 1` 单独存在也复现。
- **判定：真问题 / 高优先级。** 不是“只检查列是否存在”；源码尝试检查单元格值，但用了错误下标。
- **建议：** 将 `workbench.js:1851` 的 `var ci = langCols[i];` 改为 `var ci = langCols[i].index;`。临时内存修正后，以上 English→空串用例返回 1 条 `level:'error'`，证明归因。修这一行仍不足以解决 F2/F3/F4/F5/F6。
- **变异证据关联：** W1/W2 在原测试存活，说明原测试连类型自检失效都不拦；F1 的真实对象接口还被数字桩遮蔽。本轮加入真实 API 合同断言；应有行为的失败用例保留在 TEMP，未用“期待错误结果为空”来锁定缺陷。

### F2 · 全表只比较一个类别，某行变类型被另一行覆盖

- **位置：** `01/workbench.js:1846`、`1859`–`1861`。
- **复现输入：** `headers=['Product Set ID']; before=[['ps1'],['ps2']]; after=[['ps1'],['']]` → 两表 `isCatalog=true`，自检 `[]`，第二条广告的目录标志已丢。交换输入：`before=[['ps1'],['']]; after=[[''],['ps1']]` 也返回 `[]`，连变的是哪条广告都未比较。
- **判定：真问题 / 高优先级。** 不是只有混合输入才失败；第一例的源表每行均为目录广告。任何一条保留目录值都可能遮蔽其他行。
- **建议：** 将 `1846`–`1861` 的全表 `kindOf(before)` / `kindOf(after)` 改为按行对齐比较。当前流水线行序保持，对每个 `r` 比较 `before[r]` / `after[r]`，问题带源行号并聚合 count；长度不相等单独报错。不能只把“任一行命中”改成计数相等，交换输入仍会漏。
- **验证：** `type-probes.json` 的 `C2_mixed_rows`、`C5_row_swap` 及 TEMP 应有行为回归。

### F3 · 20% 比例启发式同时作识别和验收，稀疏目录行被自动删掉而两边都判 plain

- **位置：** `01/lib/engine/20-parse.js:212`、`241`；`01/workbench.js:1847`、`1878`。
- **复现输入：** `headers=['Product Set ID']; before=[['ps1'],[''],[''],[''],[''],['']]`。`detectCatalog` 得 `ratio=1/6`、`isCatalog=false`；`buildCleanMap(headers,{cleanDefault:false,catalogMode:'auto'},before)` 得 `{'Product Set ID':true}`。清后六行全为空，自检仍 `[]`。
- **判定：真问题 / 高优先级。** 比例规则原本是识别“残留”的设计；但列值本身无法证明这条目录行是残留。作为逐条保真承诺的依据，会真实删除输入信息。恰好 1/5 时则 `true`，边界是 `<0.2`。
- **建议：** `sameAdTypeIssues` 的 `1847` 不再使用全表比例判类型，逐行按目录列有无值比较。若保真为验收标准，`20-parse.js:241` / `workbench.js:1878` 的 auto 至少应在存在任何目录行时保留目录引用（例如使用 `det.rows > 0`），混合输入给明确诊断，不猜测删除。只改验收会报错但仍清列，需同时调整 auto 的写路径。
- **验证：** `edge-probes.json` 的 `threshold-real-autodrop`、TEMP 应有行为回归。真实 `computePlan` 默认 productSet 开启、catalogMode=auto 时同样丢失该引用而类型 issues 为空（`real-compute-probes.json`）。真实磁盘样表没有目录列，未以这些样表冒充目录覆盖。

### F4 · catalog 优先返回，目录广告同时丢语言维度永远不比较

- **位置：** `01/workbench.js:1848`。
- **复现输入：** `headers=['Product Set ID','Default Language']; before=[['ps1','English']]; after=[['ps1','']]` → `[]`。
- **判定：真问题。** 与 F1 独立：仅在内存中把语言下标修为 `.index` 后，同一输入仍是 `[]`。catalog 与 lang 不是可靠的互斥维度，不能用提前 return 让目录标志遮住语言位。
- **建议：** `1848` 不再 `return 'catalog'`；以独立布尔标志 `{catalog,lang}` 表示每行结构，并分别比较。推荐与 F2 的逐行改动一起实现。
- **验证：** `edge-probes.json` 的 `catalog-masks-language-after-index-repair`；TEMP 应有行为回归。此为函数在组合字段输入下的结构保真证据，不推断所有此类组合均已获 Meta 接受。

### F5 · 只丢 Product Set ID，保留 Product Catalog ID，不报引用完整性变化

- **位置：** `01/workbench.js:1847`–`1848`、`1861`；`01/lib/engine/20-parse.js:201`–`204`。
- **复现输入：** `headers=['Product Set ID','Product Catalog ID']; before=[['ps1','cat1']]; after=[['','cat1']]` → 两边 catalog=true，自检 `[]`。只保留 `Template URL` 等其他目录信号也可掩盖目录对象引用丢失。
- **判定：语义完整性真问题，严格说不属于 catalog/lang/plain 的三分类变化。** 源产品集的限定信息已丢，但不凭此声称 Meta 一定改建成普通广告。当前 `buildCleanMap` 对规范目录列通常整体保留/清除，部分丢失例是自检的防护缺口，不冒称默认清列路径当前一定产生它。
- **建议：** 在 `1861` 的“同类别就返回空”之前，按行检查源目录对象引用列的非空信息是否仍存在，至少覆盖 `Product Set ID` / `Catalog ID` / `Product Catalog ID`。不要要求 ID 字面值完全相同，否则会挡住合法的目标对象替换；应检查源非空→目标空及引用组合变化。
- **验证：** `type-probes.json` 的 `C1_partial_product_set`、TEMP 应有行为回归。

### F6 · classifyColumns trim 了目录列名，detectCatalog 用未 trim 的 headers 找索引

- **位置：** `01/lib/engine/20-parse.js:102` 对比 `192`；清列在 `251`–`252` 又按 trim 名匹配。
- **复现输入：** `headers=['Product Set ID ']; before=[['ps1']]`。分类得到 `catalog:['Product Set ID']`，但 `headers.indexOf('Product Set ID')=-1`，目录检测为 false；auto 清列 map 包含 `'Product Set ID':true`，清后 `[['']]`；两边检测均 false，自检 `[]`。
- **判定：真问题。** 这一例不依赖 20% 比例；单行目录值也会丢。XLSX 解析器会 trim 表头，所以不受此具体入口影响；CSV 原始表头可保留尾空格，已用真实 `parseAuto` → `computePlan` 跑 CSV 完整复现，目录值清空且类型 issues 为空（`real-compute-probes.json`）。
- **建议：** `20-parse.js:192` 应在与 `classifyColumns` 相同的规范化表头上找索引，例如先 `var normalizedHeaders = headers.map(function(h){ return String(h || '').trim(); });` 再 `normalizedHeaders.indexOf(cls.catalog[i])`；更理想是在输入边界统一 trim，分类、检测、语言识别、清列共享同一套列名规范。
- **验证：** `edge-probes.json` 的 `trimmed-catalog-loss`、TEMP 应有行为回归。**时序补充：** 完成变异及第一轮全量回归后，检测到其他会话在 `20-parse.js` 增加规范化表头查索引，F6 因而在当前源码已修；这项产品修复不是本代理写入，原始快照与当前状态分开记录。

### F7 · Additional Image N Crops 没有进入清空开关组

- **位置：** `01/lib/engine/20-parse.js:119`–`120`；已有素材识别器 `01/lib/engine/50-media.js:15` 明确承认该列。
- **复现输入：** `headers=['Additional Image 1 Hash','Additional Image 1 Crops']; rows=[['hash1','crop1']]`，`cleanDefault:true,catalogMode:'keep'` → `[['','crop1']]`。前者匹配 `/Hash$/i`，后者不以 `Image Crops` 连续结尾。
- **判定：真问题 / 边界遗漏。** 默认 `cleanDefault:false` 时两列都保留，当前默认保真不因此受损；问题发生在用户显式开启清空账户引用时，原图裁剪参数没有与原图引用同组处理。`mediaRefs:'drop'` 的 UI 覆盖可能额外清它，但不是所有开启 `cleanDefault` 的路径都走该覆盖。
- **建议：** 在 `20-parse.js:120` 增加 `|| /^Additional Image \d+ Crops$/i.test(t)`；保留该组受 `cleanDefault` 控制，不能改为恒清。
- **验证：** `edge-probes.json` 的 `cropping-boundary`、TEMP 应有行为回归。三个磁盘样表均无此列，未将合成输入写成真实样表发现。

## 容易误判为问题的边界与其他观察

| 位置 / 输入 | 实际结果 | 判定 |
| --- | --- | --- |
| `workbench.js:1845`；有 `Product Set ID` 表头但 `before=[]; after=[]` | 两边 plain，返回 `[]` | 设计如此：空表头不能证明存在目录广告。`computePlan:1882`–`1884` 已对无选择 / 无选中行返回 null。 |
| `headers=['Product Set ID']; before=[['ps1']]; after=[]` | 能报目录→普通 | 没有该漏判；不能把“空源表”和“输出丢失全部行”混为一谈。 |
| `headers=['Default Language renamed']; before=[['English']]; after=[['']]` | 查不到语言列，`[]` | 精确列名合同的限制。当前 `computePlan` 没有把语言表头改名的步骤；只接收一套 headers 也表达不了前后两套列名，故不计为当前已证实的第六类类型漂移。若新增改名步骤，应在输入层拒绝/规范化，或保留源表头再比较。 |
| `headers=['campaign id','ad set id','ad id']` | 进 defaultClean，默认开关 false 时保留值 | 兼容边界：显式集合大小写敏感，兜底大小写不敏感。原测试 `[6]` 还锁定此行为。没有这些变体被 Meta 接收的实证，不能直接宣称已覆盖源户；建议对受支持的别名用大小写无关的必清匹配，或输入时拒绝它们。 |
| 页面/像素丢失但都仍是 plain | 三分类自检不报告 | 不属于类型判别器的完整语义验收能力。若要承诺“主页像素事件等等都保留”，需额外比较这些列的非空信息；本轮默认分类已保留它们，但不能靠三分类结果证明所有字段未变。 |
| `20-parse.js:17`–`35`、`62`、`74` 的旧注释 | 仍有“这一组恒清”“默认清空”等旧表述 | 注释与新运行逻辑不一致，运行时不据此恒清。建议同步改为“受开关控制，默认保留”，目录说明同步描述 auto/keep/drop。 |
| `workbench.html:134` / `shared/css/workspace.css` 末尾 | 原生 details 包住 4 个低频控件，ID 继续存在 | 代码阅读未见此次折叠改变清列行为。没有额外声称人工浏览器视觉验收完成。 |
| `workbench.js:1866` | plain→catalog 虽报错，后半句却提示“语言位被清空” | 提示分支过宽。把 `from==='catalog' ? ... : ...` 改为按 `from/to` 具体分支；plain→catalog 应提示新增了目录引用，不能建议修语言位。 |

## 存活变异清单

所有变异**单独应用**，只运行表中指定测试。这里“存活”不表示变异下 164 个脚本也全部通过。变异恢复与日志持久化完成后才开始下一条。

| 编号 | 产品位置 | 独立修改 | 运行测试 | 原测试结果（存活） | 补强后结果（杀死） |
| --- | --- | --- | --- | --- | --- |
| P1 | `01/lib/engine/20-parse.js:39` | `'Flexible Inclusions',` → `(删除该字面列)` | `verify-engine-parse.mjs` | exit=0；引擎 20-parse / 50-media：60 过 / 0 失败 | exit=1；引擎 20-parse / 50-media：75 过 / 6 失败 |
| P2 | `01/lib/engine/20-parse.js:58` | `'Optimized Pixel Rule',` → `(删除该字面列)` | `verify-engine-parse.mjs` | exit=0；引擎 20-parse / 50-media：60 过 / 0 失败 | exit=1；引擎 20-parse / 50-media：75 过 / 6 失败 |
| P3 | `01/lib/engine/20-parse.js:232` | `if (opts && opts.cleanDefault) cls.defaultClean` → `if (opts && !opts.cleanDefault) cls.defaultClean` | `verify-engine-parse.mjs` | exit=0；引擎 20-parse / 50-media：60 过 / 0 失败 | exit=1；引擎 20-parse / 50-media：73 过 / 8 失败 |
| W1 | `01/workbench.js:1969` | `sameAdTypeIssues(headers, rows, cleaned).forEach(function (it) { issues.push(it); });` → `    /* mutation W1: omit type check */` | `verify-m01-compute-plan.mjs` | exit=0；✓ 导出流水线全部通过（88 项） | exit=1；✗ 导出流水线：12 项失败（共 133 项） |
| W2 | `01/workbench.js:1848` | `if (det.isCatalog) return 'catalog';` → `if (false && det.isCatalog) return 'catalog';` | `verify-m01-compute-plan.mjs` | exit=0；✓ 导出流水线全部通过（88 项） | exit=1；✗ 导出流水线：20 项失败（共 133 项） |
| W3 | `01/workbench.js:2897` | `delete adv.langRandom;` → `/* mutation W3: retain langRandom */` | `verify-m01-compute-plan.mjs` | exit=0；✓ 导出流水线全部通过（88 项） | exit=1；✗ 导出流水线：2 项失败（共 133 项） |
| W4 | `01/workbench.js:2926` | `state.adv.copyRandom = false;` → `state.adv.copyRandom = true;` | `verify-m01-compute-plan.mjs` | exit=0；✓ 导出流水线全部通过（88 项） | exit=1；✗ 导出流水线：1 项失败（共 133 项） |

补强前的两个目标脚本原件已以 Buffer 保存为 TEMP 下 `verify-engine-parse.mjs.original.bin` / `verify-m01-compute-plan.mjs.original.bin`，不是拿修改后测试冒充原测试。产品字节恢复使用：

```js
const original = fs.readFileSync(file); // Buffer，不先转字符串保存
try {
  fs.writeFileSync(file, original.toString('utf8').replace(from, to));
  const result = spawnSync(process.execPath, [test], { cwd: ROOT, encoding: 'utf8' });
  // 保存退出码和完整 stdout/stderr
} finally {
  fs.writeFileSync(file, original);
  if (!original.equals(fs.readFileSync(file))) throw new Error('restoration mismatch');
}
```

每条变异的恢复前后 SHA-256 一致：

- `01/lib/engine/20-parse.js`：`3be6b8d651db2551245fdb4a0139a61f926a643331e61b479d336633cfa362f9`
- `01/workbench.js`：`6a95b8f4a233e48041f0a4b62a5740a2bfd4124a8ac6d43a57c7c3091800943b`

## 本轮实际测试改动与建议落点

- `tools/verify-engine-parse.mjs:132` 起：增加 68 个显式列名的独立 oracle，不从被测 `E.OBJECT_REFS` 等数组推导预期；覆盖输入逆序、空白、重复、四种清列开关组合、实际 cleanRow 输出及输入不变、4 种目录引用 auto/drop，以及全部模式族的代表列。**60 → 81 项**。P1/P2/P3 各产生 6/6/8 项失败，证明新断言能识别行为改变。
- `tools/verify-m01-compute-plan.mjs:101` 起：将误称“按真源码行为造”的桩注释改为明确的简化调度桩。集成用例允许替换为真实引擎；`[R6]` 段按 index.txt 加载全部分片，用真实目录检测、清列、自检检验四个目录列的类型变化及保留行为；切出真实 `currentConfig` / `applyConfig` 检验随机开关持久化，其他 UI 依赖做桩。**88 → 133 项**。W1/W2/W3/W4 分别产生 12/20/2/1 项失败。
- 本代理没有修改产品以修复这些缺陷；首轮把未修缺陷的应有行为断言放在 TEMP 复现为红。并发会话随后实施产品修复，并把相关回归加入测试 `[R7]`，当前已通过，见复验。没有把错误输出当正确期望写回仓库，也没有增加跳过或降级断言来换取全绿。
- 产品修复建议优先级：**先修 `workbench.js:1851` API 错配；再把 `1846`–`1861` 改为逐行、独立维度比较，增加目录引用完整性检查；同步调整 auto 的比例删除逻辑与 `20-parse.js:192` 表头规范化；补齐 `20-parse.js:120` 的裁剪列。** 具体替换点与复现输入均在 F1–F7。

- `tools/verify-m01-batch-entries.mjs`：因并发产品把 catalogKeep 的判据从 isCatalog 改为 rows>0，原调度桩只返回 isCatalog，导致第二轮全量 1/164 失败。本代理为四处桩补齐真实 rows 字段，另加 1/6 稀疏目录仍保留的反例断言；当前 **43 项**通过。未改变“目录应保留”的期望。

## 真实磁盘列名清单验算

以下是磁盘上既存广告样表，不是本次临时构造的夹具；部分含 `FB Path Key`，不据此声称均为未经处理的 Meta 原始导出。只提取列名、行数和分类，不记录账户 ID、素材 URL 或单元格业务内容。

| 样表 | 路径 | 列 / 行 | required | defaultClean | optional | catalog | 重复归属 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| A | `<用户目录>/Desktop/广告导入帖子/巴西多语言PRO.xlsx` | 137 / 1 | 3 | 26 | 2 | 0 | 0 |
| B | `<用户目录>/Desktop/广告导入帖子/巴西通用.xlsx` | 42 / 1 | 3 | 5 | 2 | 0 | 0 |
| C | `<用户目录>/Desktop/KG7.xlsx` | 138 / 32 | 3 | 25 | 3 | 0 | 0 |

三表列名取并集共 **145** 个：required **3**、defaultClean **26**、optional **3**、catalog **0**，未入清空组 **113**；跨组重复 **0**。真实样表不含目录列与 OBJECT_REFS 的 30 列，因此不能据此证明其真实导入结果；显式清单和合成输入另行覆盖这些分类。

下表列出并集的**每一个列名**。R=required，D=defaultClean（默认保留），O=optional，K=未入清空组（保留）。A=巴西多语言PRO，B=巴西通用，C=KG7。

| # | 真实列名 | 类别 | 出现样表 |
| ---: | --- | --- | --- |
| 1 | `Campaign ID` | R | ABC |
| 2 | `Campaign Name` | K | ABC |
| 3 | `Special Ad Categories` | K | AB |
| 4 | `Campaign Status` | K | ABC |
| 5 | `Campaign Objective` | K | ABC |
| 6 | `Buying Type` | K | ABC |
| 7 | `Campaign Daily Budget` | K | ABC |
| 8 | `Campaign Bid Strategy` | K | ABC |
| 9 | `Campaign Start Time` | K | AC |
| 10 | `New Objective` | K | ABC |
| 11 | `Is Budget Scheduling Enabled For Campaign` | K | AC |
| 12 | `Campaign High Demand Periods` | K | AC |
| 13 | `Buy With Integration Partner` | K | AC |
| 14 | `Ad Set ID` | R | ABC |
| 15 | `Ad Set Run Status` | K | ABC |
| 16 | `Ad Set Lifetime Impressions` | K | AC |
| 17 | `Ad Set Name` | K | ABC |
| 18 | `Ad Set Time Start` | K | ABC |
| 19 | `Destination Type` | K | AC |
| 20 | `Use Accelerated Delivery` | K | ABC |
| 21 | `Ad Set Minimum Spend Limit` | K | A |
| 22 | `Ad Set Maximum Spend Limit` | K | A |
| 23 | `Is Budget Scheduling Enabled For Ad Set` | K | AC |
| 24 | `Ad Set High Demand Periods` | K | AC |
| 25 | `Link Object ID` | D | ABC |
| 26 | `Optimized Conversion Tracking Pixels` | D | ABC |
| 27 | `Optimized Event` | D | ABC |
| 28 | `Link` | K | AC |
| 29 | `Countries` | K | ABC |
| 30 | `Location Types` | K | ABC |
| 31 | `Age Min` | K | ABC |
| 32 | `Age Max` | K | ABC |
| 33 | `Advantage Audience` | K | ABC |
| 34 | `Individual Setting` | K | ABC |
| 35 | `Age Range` | K | ABC |
| 36 | `Targeting Relaxation` | K | AC |
| 37 | `Optimization Goal` | K | ABC |
| 38 | `Attribution Spec` | K | ABC |
| 39 | `Billing Event` | K | ABC |
| 40 | `Bid Amount` | K | AC |
| 41 | `Regional Regulated Categories` | K | ABC |
| 42 | `Beneficiary (selected locations)` | O | ABC |
| 43 | `Payer (selected locations)` | O | ABC |
| 44 | `Ad ID` | R | ABC |
| 45 | `Ad Status` | K | ABC |
| 46 | `Ad Name` | K | ABC |
| 47 | `Dynamic Creative Ad Format` | K | AC |
| 48 | `Default Language` | K | AC |
| 49 | `Additional Language 1` | K | AC |
| 50 | `Additional Language 2` | K | AC |
| 51 | `Additional Language 3` | K | AC |
| 52 | `Additional Language 4` | K | AC |
| 53 | `Additional Language 5` | K | AC |
| 54 | `Additional Language 6` | K | AC |
| 55 | `Additional Language 7` | K | AC |
| 56 | `Additional Language 8` | K | AC |
| 57 | `Additional Language 9` | K | AC |
| 58 | `Title` | K | AC |
| 59 | `Additional Title 1` | K | AC |
| 60 | `Additional Title 2` | K | AC |
| 61 | `Additional Title 3` | K | AC |
| 62 | `Additional Title 4` | K | AC |
| 63 | `Additional Title 5` | K | AC |
| 64 | `Additional Title 6` | K | AC |
| 65 | `Additional Title 7` | K | AC |
| 66 | `Additional Title 8` | K | AC |
| 67 | `Additional Title 9` | K | AC |
| 68 | `Body` | K | AC |
| 69 | `Additional Body 1` | K | AC |
| 70 | `Additional Body 2` | K | AC |
| 71 | `Additional Body 3` | K | AC |
| 72 | `Additional Body 4` | K | AC |
| 73 | `Additional Body 5` | K | AC |
| 74 | `Additional Body 6` | K | AC |
| 75 | `Additional Body 7` | K | AC |
| 76 | `Additional Body 8` | K | AC |
| 77 | `Additional Body 9` | K | AC |
| 78 | `Display Link` | K | AC |
| 79 | `Additional Link 1` | K | AC |
| 80 | `Additional Display Link 1` | K | AC |
| 81 | `Additional Link 2` | K | AC |
| 82 | `Additional Display Link 2` | K | AC |
| 83 | `Additional Link 3` | K | AC |
| 84 | `Additional Display Link 3` | K | AC |
| 85 | `Additional Link 4` | K | AC |
| 86 | `Additional Display Link 4` | K | AC |
| 87 | `Additional Link 5` | K | AC |
| 88 | `Additional Display Link 5` | K | AC |
| 89 | `Additional Link 6` | K | AC |
| 90 | `Additional Display Link 6` | K | AC |
| 91 | `Additional Link 7` | K | AC |
| 92 | `Additional Display Link 7` | K | AC |
| 93 | `Additional Link 8` | K | AC |
| 94 | `Additional Display Link 8` | K | AC |
| 95 | `Additional Link 9` | K | AC |
| 96 | `Additional Display Link 9` | K | AC |
| 97 | `Link Description` | K | AC |
| 98 | `Additional Link Description 1` | K | AC |
| 99 | `Additional Link Description 2` | K | AC |
| 100 | `Additional Link Description 3` | K | AC |
| 101 | `Additional Link Description 4` | K | AC |
| 102 | `Additional Link Description 5` | K | AC |
| 103 | `Additional Link Description 6` | K | AC |
| 104 | `Additional Link Description 7` | K | AC |
| 105 | `Additional Link Description 8` | K | AC |
| 106 | `Additional Link Description 9` | K | AC |
| 107 | `Optimize text per person` | K | ABC |
| 108 | `Conversion Tracking Pixels` | D | ABC |
| 109 | `Optimized Ad Creative` | K | ABC |
| 110 | `Video Thumbnail URL` | D | AC |
| 111 | `Creative Type` | K | ABC |
| 112 | `Video ID` | D | AC |
| 113 | `Additional Video 1 ID` | D | AC |
| 114 | `Additional Video 1 Thumbnail URL` | D | AC |
| 115 | `Additional Video 2 ID` | D | AC |
| 116 | `Additional Video 2 Thumbnail URL` | D | AC |
| 117 | `Additional Video 3 ID` | D | AC |
| 118 | `Additional Video 3 Thumbnail URL` | D | AC |
| 119 | `Additional Video 4 ID` | D | AC |
| 120 | `Additional Video 4 Thumbnail URL` | D | AC |
| 121 | `Additional Video 5 ID` | D | AC |
| 122 | `Additional Video 5 Thumbnail URL` | D | AC |
| 123 | `Additional Video 6 ID` | D | AC |
| 124 | `Additional Video 6 Thumbnail URL` | D | AC |
| 125 | `Additional Video 7 ID` | D | AC |
| 126 | `Additional Video 7 Thumbnail URL` | D | AC |
| 127 | `Additional Video 8 ID` | D | AC |
| 128 | `Additional Video 8 Thumbnail URL` | D | AC |
| 129 | `Additional Video 9 ID` | D | AC |
| 130 | `Additional Video 9 Thumbnail URL` | D | AC |
| 131 | `Instagram Account ID` | D | ABC |
| 132 | `Instagram Account ID (New)` | D | A |
| 133 | `Call to Action` | K | ABC |
| 134 | `Video Retargeting` | K | AC |
| 135 | `Use Page as Actor` | K | AC |
| 136 | `Degrees of Freedom Type` | K | AC |
| 137 | `FB Path Key` | K | AC |
| 138 | `User Operating System` | K | B |
| 139 | `Brand Safety Inventory Filtering Levels` | K | B |
| 140 | `Add End Card` | K | B |
| 141 | `Buy With Prime Type` | K | C |
| 142 | `Targeting Optimization` | K | C |
| 143 | `Preview Link` | K | C |
| 144 | `Additional Custom Tracking Specs` | O | C |
| 145 | `Permalink` | K | C |

## 并发修复后复验

以下是 2026-11-16T18:10:57.237Z 的独立运行结果（本节行号指当前文件；上文 F1–F7 仍指最初快照）。外部修改期间未再运行会覆盖源码的变异脚本。`concurrent-current-probes.json` 保存输入、输出和当时两份源码哈希。

| 探针 | 当前 error 数 | 结果 |
| --- | ---: | --- |
| F1-language-loss | 1 | 已报告变化 |
| F2-row-loss | 2 | 已报告变化 |
| F3-sparse | 2 | 已报告变化 |
| F4-language-with-catalog | 1 | 已报告变化 |
| F5-partial-catalog | 1 | 已报告变化 |
| F6-whitespace | 2 | 已报告变化 |
| reverse-catalog | 1 | 已报告变化 |
| G1-all-rows-lost | 1 | 已报告变化 |
| G2-language-added | 1 | 已报告变化 |
| G3-spaced-partial-catalog | 1 | 已报告变化 |

- F1 的语言丢失、F2 的逐行目录丢失、F4 的目录+语言独立维度、F5 的规范列名部分引用丢失现在能够报错；F6 已规范化目录检测表头，F7 已把 Additional Image N Crops 纳入分类。普通→目录的反向检测在并发修复中曾删除，被本轮测试发现后又恢复。
- F3 的“稀疏目录变化静默通过”现在会报错；auto 的清列 map 已变为 `{}`，在本探针中不再删除产品集。`catalogKeep` 与 `buildCleanMap` 均已使用有值行数量而非整表比例决定保留。

| 追加复验用例 | 当前结果 | 修复落点 / 验证输入 |
| --- | --- | --- |
| G1：输出全部行丢失 | 已报行数错误 | `01/workbench.js:1890` 附近已增加长度比较；`h=['Product Set ID']; before=[['ps1']]; after=[]`。 |
| G2：普通广告新增语言位 | 已报类型错误 | `01/workbench.js:1896` 附近新增 gainedLang；`h=['Default Language']; before=[['']]; after=[['English']]`。 |
| G3：带空格的部分目录引用丢失 | 已报引用错误 | `01/workbench.js:1880` 附近统一引用索引；`h=['Product Set ID ','Product Catalog ID']; before=[['ps1','cat1']]; after=[['','cat1']]`。 |
| G4：1/6 行目录的 auto 清列 | 已保留目录列 | `01/lib/engine/20-parse.js:252`；不再使用 `keep = det.isCatalog` 决定删除。 |

这些追加用例在并发修改的中间版本曾漏判/误清，随后产品写入方继续修复；本次当前探针均已检出或保留。这里确认本地输入下的修复结果，不以此推断真实 Meta 导入完成。

本节只复核并发结果并给出测试证据，没有将外部产品修改计作本代理实施，也没有为全绿删除反向类型断言。

## 最终验证

- `node tools/verify-engine-parse.mjs`：`引擎 20-parse / 50-media：81 过 / 0 失败`。
- `node tools/verify-m01-compute-plan.mjs`：`✓ 导出流水线全部通过（152 项）`。本代理首轮补强完成时为 133 项；并发会话随后调整了桩并增加 R7 回归，保留其修改。本代理还把两处提示方向断言改为验证关键方向文字，以兼容增加行号后的提示，仍检查变化方向及错误条数。
- `node tools/verify-m01-batch-entries.mjs`：`✓ 分批与示例全部通过（43 项）`。
- `node tools/lint-tests.mjs`：扫描 157 个 verify 测试脚本，未发现恒真断言 / 死代码 / 沉默失败。
- 7 条原存活变异在补强测试中全部 exit=1，且每次产品 Buffer 恢复相等。
- 初始产品快照共 79 个文件，最终 **70 个哈希一致、9 个并发变化**，新增/缺失产品文件 0。每条变异完成时原始 Buffer 均恢复；此后外部又修改了产品，故不能宣称最终所有产品文件仍等于最初快照。
- 并发变化文件：`01/lib/engine/20-parse.js`、`01/workbench.html`、`01/workbench.js`、`02/popup.html`、`03/popup.html`、`04/center.html`、`04/popup.html`、`05/popup.html`、`manifest.json`。页面/版本文件写入时间为 2026-11-17 01:50:00 +08:00；表头规范化修复的初次观察时间为 01:57:37 +08:00。当前 manifest 为 2.6.2。本代理全部保留，未用初始 Buffer 覆盖这些后续修改。
- 第一轮全量 164 个脚本通过；外部修改后第二轮因 batch-entries 的旧桩失败（日志 `all-second.log`）。补齐桩后第三轮重新执行全部 164 个脚本。额外静态体检通过。最终产品哈希另存 `product-after.json`。
- 本代理的持久改动仅为 `tools/verify-engine-parse.mjs`、`tools/verify-m01-compute-plan.mjs`、`tools/verify-m01-batch-entries.mjs`、`docs/codex-review-20261117-round6.md`。
- 最后运行 `node tools/all.mjs`，日志结束时间 2026-11-16T18:10:43.246Z；164 个脚本均首轮通过，没有重试。

最后一行原文：

```text
✓ 164 个脚本全部通过
```
