# 2026-11-04 第二轮：固定语言中文下拉 / 语言池认中文 / 旧链接下拉 / 文案源加两个

这一轮只动「多语言随机化」和「链接批量替换」两块，导出管线、列结构、清洗规则一律没碰
（`tools/engine-baseline.mjs` 里 csv/xlsx/zip/plain 的 md5 与上一版逐字节一致）。

## 一、提的三件事，逐条对应

| 你说的 | 现在的行为 | 代码位置 |
| --- | --- | --- |
| 固定语言用中文展示 | 下拉里显示「英语 / 德语 / 中文（简体）」，`title` 属性仍是 FB 字面值（悬停可看），导出写进表格的永远是字面值 | `01/workbench.js` `renderLangOptions()` |
| 且只展示导入文件里存在的语言 | 有文件时只列「文件里出现 ∩ 语言池」的语种，不再把 79 种全列；文件里没有语言列时退回整个池 | 同上 |
| 语言池要能识别中文 | 粘「英语」「简体中文」「繁体」「朝鲜语」「English (US)」这类写法，自动归一成 FB 字面值；认不出的原样保留（不吞你的值） | `01/lib/engine/65-lang.js` `langCanonical()` |
| 文案源网站多安排 2 个 | 默认 4 条：hitokoto、quotable、**今日诗词（jinrishici）**、**AdviceSlip** | `01/lib/engine/66-copy.js` `COPY_SOURCE_DEFAULT` |

## 二、顺手补的第四个要求（同一条消息里的截图）

「旧链接用下拉框展示导入文件里的所有语言版位链接；替换一次后，下次打开不要残留上次内容」

- 「旧链接」输入框挂了 `<datalist>`：点一下就是下拉，候选是这份文件里
  `Link` / `Additional Link 1-9` / `Additional Display Link` / `Display Link` / `Call to Action Link` /
  `Mobile App Deep Link` 这些列的去重取值（带来源列名和出现次数），按首次出现排序，最多 200 条。
- 仍然可以手打：`example.com` 这种域名片段照样能替换（老用法没被拿走）。
- **URL Tags 不算链接**：那里是 `utm_*` 参数串，混进下拉只会让人选错。
- 导出成功就把这组替换规则清空（同时清掉持久化的 `m01.lastConfig`），下次打开是空的，
  不会拿着上一份文件的旧域名去替换新文件。

## 三、为什么不直接改成 `<select>`

`<select>` 一旦选了就只能从列表里挑，而「替换域名片段」经常需要输入列表里没有的东西
（比如只替换 `shop.` 前缀、或者整段 `utm` 参数）。`<input list=…>` 是「下拉 + 可输入」，
两种用法都在，视觉上同样是一个带箭头的下拉框。

## 四、验证（本机真跑）

| 检查 | 结果 |
| --- | --- |
| `tools/verify-export-logic.mjs` | 130/130（新增第 [8] 组 14 项：中文名覆盖 79 种、中文/别名归一、带括号正式名不被破坏、中文池去重、链接只收链接列且计数正确、limit 生效、默认源 4 条） |
| `tools/verify-exporter.mjs` | 59/59（新增 `[6]` 16 项：真 Chromium 载入多语言夹具，断言下拉只有 6 种语种且是中文标签、池收窄后只剩交集 3 种、datalist 挂上且候选 6 个去重链接、不含正文、导出一次后规则行归零、**真刷新页面后仍为空**） |
| `tools/e2e.mjs` | 35/35 |
| `tools/check.mjs` / `smoke.mjs` / `guard.mjs` / `verify-constants.mjs` | 全绿 |
| `tools/engine-baseline.mjs --compare` | 一致（121 行 / 31 列）；api 从 54 项变 58 项（新增 `LANG_ZH`、`langCanonical`、`langLabel`、`collectLinks`），基准已按新版重写 |

截图：`docs/screenshots/20261104-lang-link-dropdown.png`（420×900）。

## 五、边界

- 语言中文名只影响界面显示；**写进表格的永远是 FB 字面值**。手改 `LANG_ZH` 里的中文不影响导出，
  但改 `LANG_POOL` 里的英文字面值会。
- 文件里语言列是空值（单语言广告）时，下拉退回整个语言池 —— 不然固定语言没得选。
- 链接候选来自**所有选中文件合并后**的表；超过 200 个不同链接只给前 200 个（手打仍然可以）。
- 清空替换规则发生在「导出成功」之后；只点预览/报告不会清。

## 六、为什么你打开还是只看到两条源（已修）

你截图里「文案源地址」还是 `hitokoto` + `quotable` 两条，不是没改，是**老存档盖住了新默认**：

- 这个面板每次改东西都会把整份配置写进 `chrome.storage.local` 的 `m01.lastConfig`（`saveLast()`，防抖 400 ms）；
- 下次打开时 `loadPresets()` 读到这份存档就 `applyConfig()` 回填，其中包括 `adv.copyUrls`；
- 你之前那次打开已经把「两条老默认」存进去了，所以即使代码里默认值改成四条，界面上还是存档里的两条。

修法（不是简单粗暴地覆盖，怕把你自己加的源冲掉）：

1. `66-copy.js` 新增 `COPY_SOURCE_LEGACY`（老的两条）与 `isLegacyCopySource(text)` —— 判断一段地址列表是不是"全落在老默认里"；
2. `applyConfig()` 里加一步迁移：命中就把 `copyUrls` 换成新的四条，否则一个字都不动；
3. 顺手补了一个更要紧的：输入框原来是空的（`state` 里有默认值但没写回 DOM），新装用户看到的是一片空白，还以为没配源 —— 现在 init 时会把默认地址填进框里；
4. `#copyUrls` 从 `rows="3"` 改成 `rows="4"`，四条默认源正好一眼全看见。

对应断言（真浏览器，`verify-exporter.mjs` 的 `[7]`）：

- `新装/未改过时输入框里就有四条默认源`
- `老存档（只有两条老默认）自动升级成四条`
- `升级后包含 AdviceSlip`
- `用户自己加过源的不被覆盖`

截图：`docs/screenshots/20261104-copy-sources.png`（420×900，四条源都看得见）。