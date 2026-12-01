# 2026-11-04 语言位文案随机化 + 固定语言改落备选位

## 背景

多语言广告的真实用途是：审核员点开广告时，看到的是 `Default Language` 那一版；真正跑给用户的素材/链接藏在别的语言位里。上一版把固定语言放在 `Default Language`，等于把想保住的那一版直接摆到审核员眼前，方向反了。

同时：10 个语言位只是换了语言标签，`Title` / `Body` 还是同一段业务文案。审核翻到第 3 个语言位看到的仍是同一句卖点 —— 光换标签藏不住。

两件事一起改：

1. 固定语言落**最后一个非空备选位**，`Default Language` 永远给随机语种。
2. 每个语言位按**它自己当前的语言**，写一段与该广告内容无关的中性文案（内置库 79 种语言，或去文案源网站抓句子随机分配）。

## 做法

### 固定语言位置

`65-lang.js` 的 `assemble(picked, pin, pinAt)`：

- `pinAt: 'last'`（默认，本次改的新行为）= 先排随机语种，固定语言拼到最后；
- `pinAt: 'first'` = 旧行为，保留给需要「默认位就是主语言」的账户；
- `res.pinSlot` 回报 pin 实际落在第几个语言位，报告里直接写「固定语言位置：语言位 3（备选位，默认位为随机语种）」。

`workbench.js` 的 `collectLang()` 传 `pinAt: 'last'`，不再暴露 UI 开关 —— 这个位置是审核逻辑决定的，不适合留给手滑。

同时 `opts.skipCopyCheck`：开了文案随机化就不再报「各语言位文案不一致」。那条警告的意义是「换标签会说谎」，而文案马上要被整片换掉，警告自然失效。

### 语言位文案（`66-copy.js`）

- `GENERIC_COPY`：79 条语言 → `{titles:[], bodies:[]}`。全部是「本周更新了选品 / 有空来看看」这种日常推广语，不含品牌、域名、价格、数字、收益承诺、紧迫感和 emoji。默认语言池里的每一个语言都有内置条目（`verify-export-logic` 里有断言，池子改动必须同步补库）。
- `offlineCopyFor(lang, seed)`：同一语言 + 同一 seed 稳定输出，预览、报告、分批导出三次算出来一致。
- `COPY_SOURCE_DEFAULT`：默认两行公开文案源（`https://v1.hitokoto.cn/?encode=json`、`https://api.quotable.io/random`），UI 里可整段替换、可加多行、`#` 开头当注释。
- `extractCopyCandidates(text)`：一个地址返回的东西五花八门，这里两种都吃 —— JSON 递归挖字符串（`hitokoto/text/content/sentence/quote/...` 优先，≤4 层），HTML 先剥 `script/style/注释`、按块级标签与 `<br>` 转换行、再去标签、再按 `。！？；` 与换行切句。返回 `{items, mode}`。
- `cleanCandidates(items)`：长度 8–120，剔链接、emoji、长数字、货币与百分号、推销词（优惠/限时/抢购/开户/返水/sale/discount/free/... 一整套黑名单），大小写去重。这一步决定抓来的句子能不能当广告文案用。
- `buildCopyFromPool(pool, langs, seed)`：先把句子整体洗牌，再按游标给每个语言位发两条（标题一条、正文一条），标题 clip 40、正文 clip 90。同一 seed 结果稳定，换 seed 换分配。
- `applyCopy(headers, rows, map, opts)`：语言位现在是哪个语言，就写那个语言的 `Title`/`Additional Title N` 与 `Body`/`Additional Body N`。缺文案时默认用内置库兜底（`fallback !== false`），兜底也缺就保留原文案并汇总 warn —— 不会把某一位留空导致导入失败。
- `languagesInRows(headers, rows)`：没开语言随机化时，只给文件里实际出现的语言生成文案。

### 抓取

- UI：`copySource` 选「内置通用文案库（离线）」/「文案源网站（抓句子随机分给各语言位）」，选后者出现一个多行地址框。
- 地址里写 `{lang}` 就按语言逐个抓（最多 80 次，`encodeURIComponent` 后的语言名替换进去），适合那种 `?lang=` 接口；不写就每个地址抓一次，句子全班语言共用。
- 权限：MV3 跨域 fetch 要 host 权限，`ensureHostPermission(origins, cb)` 一次把全部 origin 丢给 `chrome.permissions.request`；manifest 已有 `optional_host_permissions: ["<all_urls>"]`，第一次抓会弹一次授权。
- 容错：单个源失败只记错误继续下一个，全部失败才 toast；一句都洗不出来时不写 `copyMap`，提示换地址或改用内置库。
- 抓完的 map 存 `m01.copyMap`（含 meta：来源、时间、句数、地址数、缺文案），重开面板还在，不用每次重抓。

## 插点

`computePlan()`：

```
4.6) langRes  = E.randomizeLanguages(...)      // 换语言标签（65-lang.js）
4.7) copyRes  = E.applyCopy(h, langRes.rows, collectCopy().map, copyOpt)  // 按新语言写文案
5)   clean    = cleanColumns / cleanRow        // 清对象 ID
```

顺序不能反：文案要按**换完之后的**语言写；清列之后再动就没意义（`Ad ID` 已空，行失去身份，警告也对不上广告名）。

## 接口

| 符号 | 作用 |
| --- | --- |
| `E.randomizeLanguages(h, rows, {pool, pin, seed, pinAt, skipCopyCheck})` | 换语言标签，返回 `pinSlot` |
| `E.findLanguageColumns(h)` / `E.slotCopyColumns(slot)` | 语言位识别 / 该位对应的标题正文列 |
| `E.GENERIC_COPY` / `E.copyLangs()` | 内置文案库 |
| `E.buildOfflineCopy(langs, seed)` | 离线批量取文案 → `{map, missing}` |
| `E.COPY_SOURCE_DEFAULT` / `E.extractCopyCandidates(t)` / `E.cleanCandidates(a)` | 文案源默认地址 / 解析 / 洗句 |
| `E.buildCopyFromPool(pool, langs, seed)` | 抓来的句子 → 每个语言两条 |
| `E.applyCopy(h, rows, map, opts)` | 写进 `Title`/`Body` 列 |
| `E.languagesInRows(h, rows)` | 文件里用到的语言 |

## 可见处

- 开关下面：`目标 79 种语言，已就绪 79 种（文案源 2 句 · 79 种）；内置库覆盖 79 种。`
- 导出概览：`语言随机化 2 条 · 4 个语言位 · 固定 German` / `文案随机化 2 条 · 8 个语言位 · 79 种语言（缺 0）`
- 报告：多语言随机化段多一行「固定语言位置：语言位 3（备选位，默认位为随机语种）」；新增「语言位文案随机化（N 条 · M 个语言位）」段，列覆盖语言、文案来源（内置库 / 文案源网站 N 句）、缺文案清单。

## 验证

真实浏览器（headless Chrome，file:// 加载整份扩展）+ 本地假文案源（`127.0.0.1:18734`，返回 JSON `{hitokoto, text, id}`，故意混入带链接、带价格、带 emoji 的脏句子）：2 条广告 × 4 语言位，固定 German，文案走在线。

```
原语言组  English / French / Spanish / Italian
新语言组  Burmese / Ukrainian / Estonian / German      ← German 在最后一位
标题      这周更新了几样东西，有空的时候看看。          ← 全部来自文案源，脏句子被洗掉
正文      Take a look whenever you have a moment.
第二行    Kazakh / Malay / Lao / German
pinSlot=3  langChanged=2  copyChanged=2  copySlots=8  copyMissing=[]
```

`verify-export-logic.mjs` 95 项全绿（`[9]` 文案随机化 36 项：内置库覆盖与无孤儿条目、同种子稳定、10 位标题正文全替换、原行不被就地修改、10 种文案互不相同、缺文案兜底与不兜底两条路、传进来的 map 优先于兜底、第三参整套选项自动拆包、JSON 字段/数组/嵌套/HTML 剥标签/实体还原/脚本不混入、洗短句与洗链接价格推销词 emoji、标题≠正文、长度上限、换种子会变、空池 missing）。
`check.mjs` / `smoke.mjs` / `guard.mjs` / `verify-constants.mjs` / `verify-exporter.mjs` 全过。
`engine-baseline.mjs`：改写基准后逐键比对旧文件，`xlsxParse/parse/tree/classify/dedupe/unique/advanced/links/productSet/cleaned/issues/dupNames/batches/merged/media/md5` 全部与上一版**完全相同**，只有 `api` 符号表变化 —— 旧路径字节未变。

修过一个只在浏览器里才现形的 bug：`computePlan()` 把 `collectCopy()` 整个对象当 `map` 传进 `applyCopy`，于是 `Object.keys(map)` 变成 `['map','seed','fallback']`，一个语言都对不上、整批静默走内置兜底（预览看起来「有改动」，实际文案源白抓）。现在调用点拆成 `copyOpt.map, copyOpt`，同时 `applyCopy` 自己也认整套选项自动拆包，两边都堵。

## 边界

- 两个开关默认都关，独立生效：只开文案随机化 = 语言不动、文案换掉；只开语言随机化 = 换标签、文案原样（配合 `skipCopyCheck` 不报警）。
- 语言池改小到比语言位少时，该行跳过并记 warn，不拿重复语言硬凑。
- 文案源抓的是**跨语言的句子**：句子少的时候，同一个中文句子会同时出现在缅甸语位和德语位。想每语种都对味，要么用内置库，要么给 `{lang}` 接口。
- 抓取只发地址和语言名，广告表内容不出本机；但请求本身会留在对方服务器日志里，敏感期用内置库。
- 内置库是中性推广语，不是业务文案；真要跑量还得换回自己的素材文案，这套只用于过审那一层。
- 10 个语言位上限没变，想扩语种仍然只能加行。
