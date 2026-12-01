# 2026-11-04 · 视频预览 / 高级区精简 / 上户巡检

这一轮四件事，按你提的顺序排的：视频下载的缩略图与预览 → 高级区精简 → 多语言置顶 → 上户与巡检模块。

---

## 一、视频下载：缩略图与预览（模块 04）

**问题**：列表里只有三种灰度图标，视频长什么样完全看不出来，想确认下载哪一条得先把链接贴到别处。

**改法**

- `04/scan.js`：扫页面时顺带取封面。DOM 里的 `<video poster>` 优先，没有就退到页面的分享图（`og:image` / `twitter:image` / `itemprop=thumbnailUrl`）。合并同一 URL 的多条记录时，元素自带的封面优先于页面分享图，避免一条广告的封面串到全页。
- `04/popup.js`：列表左侧换成 54×34 的缩略图，右下角带播放角标；没有封面的走原来的图标块，不会留白。图片加载失败（防盗链/裂图）自动回退成图标块。
- 新增预览层：点缩略图打开，`kind=file` 的直链用原生 `<video controls autoplay>` 直接播；流媒体（m3u8/mpd）浏览器播不了，显示封面加一句说明，底部给「下载 / 复制直链 / 新标签打开」。关闭时暂停并清掉 `src`，不占内存。
- 弹窗支持 `?tab=<id>`：可以从别的页面指定扫哪一页，测试与批量场景都能用。

**验证**：`tools/verify-m04-thumb.mjs`，13 项全过。真 Chromium 装扩展，用 CDP 的 `Fetch.fulfillRequest` 把 `facebook.com` 下的假地址换成本地夹具页（扩展自己的页面不允许被注入脚本，这条路绕开了），再让弹窗扫那一页。截图 `docs/screenshots/20261104-m04-thumb.png`、`20261104-m04-preview.png`、`20261104-m04-thumb-fallback.png`。

---

## 二、高级区精简（模块 01）

**问题**：高级区一屏 7 段、20 个控件全摊开，常用的多语言和半年动一次的素材映射混在一起。

**改法**

- 六段固定顺序：**多语言随机化 → 广告系列 → 广告组 → 广告 → 链接批量替换 → 素材**。多语言提到第一位，加了「常用」标签。
- 四个低频块收进折叠（`<details>`）：
  - 语言位文案（整块只在「每个语言位换成广告原文案」打开后才用得上）
  - 归因 · 受众 · 版位
  - 广告信息公示
  - 素材（引用方式 + Hash 映射）
- 折叠不会藏住状态：`syncAdvFolds()` 会看块里有没有非默认值，有就自动展开；语言位文案那条右侧还有「开/关」小标。所以「我设过的东西去哪了」这种问题不会出现。
- 顶部加了一条吸顶的跳转胶囊（多语言 / 系列 / 广告组 / 广告 / 链接 / 素材），点了自动展开对应折叠块并滚过去。
- 所有 `data-adv` 控件、所有 id 原样保留 —— 存档回填、预设导出、处理报告都没动。

**验证**：`tools/verify-adv-layout.mjs`，14 项全过（顺序、折叠默认收起、胶囊吸顶、20 个 `data-adv` 没丢、点胶囊滚到位、素材块改值后自动展开）。截图 `docs/screenshots/20261104-adv-layout.png`。

---

## 三、模块 06 · 上户与巡检（新）

给两块活：**把卡在审核里的广告捞出来批量删掉**、**把导出的广告一键复制到另一个户并发布**。

### 为什么不是把鲸投搬进来

`<用户目录>\Desktop\鲸投` 是 Electron + OAuth 的独立应用，它自己管令牌、自己能起进程。扩展里没有那套东西，硬搬等于把 2GB 的壳塞进浏览器。

但它的判定口径与调用方式是可复用的资产，这一轮直接照抄了：`rejectedCleanup.ts` 里「什么算被拒」的那套规则、`docs/导入上户.md` 里「丢掉旧 ID 再重建」的思路。

令牌从哪来？扩展本来就有：`02/token-bridge.js` 已经在 Ads Manager 页面里读 `window.__accessToken`（读不到再看 localStorage 和 BootloaderData）。模块 06 复用同一条路。

所以结构是：**界面在弹窗里，请求在 Ads Manager 页面里发**。

- `06/content.js`：拿到令牌后用 `graph.facebook.com` 发请求（`access_token` 走 query，不能塞 header，塞了 400），版本 `v21.0 → v20.0 → v19.0` 自动降级，分页跟 `paging.next`。
- `06/popup.html` / `popup.js` / `popup.css`：两段界面，通过 `__m:'m06'` 消息跟页面侧说话。

### ① 被拒巡检

判定口径（与鲸投一致）：

- `status` 是 `DELETED` / `ARCHIVED` 的不算 —— 那些是已经删过的残影。
- `effective_status === 'DISAPPROVED'` 直接算。
- `effective_status === 'WITH_ISSUES'` 时，要看 `issues_info` 里有没有审核拒绝类错误码（`2490468` / `2446289`）或命中「审核被拒 / 帖子不可用或已删除」这类文案。光有 issue 不算，避免把「预算不足」也当成被拒。

流程：刷新账户（`/me/adaccounts`，按 `account_status === 1` 判存活）→ 扫描（只扫存活户）→ 勾选 → 二次确认 → 删除。

删除用的是 `DELETE /{ad_id}`，比自己点界面多一手：

- 已经是 `DELETED` 或接口回「对象不存在」的，直接记成功（你要删的东西本来就不在）。
- 撞上「上一次删除还在排队」这类瞬时错误（code `1/2/4/17/32/613/341`，或 rate limit），退避重试三次。
- 单条失败不影响整批，结果逐条回填，清单可导出成 CSV（含失败原因）。

### ② 导入上户

选本插件导出的 CSV/TSV → 自动认出「Ad ID」列与出现次数最多的 `Account ID`（当源户）→ 选目标存活户 → 「开始复制」。

复制走 `POST /{源户}/adcopies`：`ad_ids` 传源广告 ID，`target_ad_account_id` 指目标户，`deep_copy=true` 连素材一起带。提交后拿 `copy_id` 轮询 `status / ad_object_ids`，勾了「复制完直接发布」就在状态完成后把新广告批量改成 `ACTIVE`。

这条路的边界写清楚：目标户得先配好支付方式、主页权限、像素；跨 BM 复制时对方户没授权会直接 400。报错原文会显示在界面上，不吞。

**验证**：`tools/verify-m06.mjs`，11 项全过。本机没有 FB 登录态，所以验的是「没有令牌 / 没有 Ads Manager 标签页时不崩，并把原因说清楚」，加上导出表解析（三条广告、带逗号的名称、双账户取众数）与页签切换。截图 `docs/screenshots/20261104-m06-scan.png`、`20261104-m06-import.png`。

真机验证步骤：`chrome://extensions` 重新加载 → 打开 `adsmanager.facebook.com` 刷新一次 → 点扩展图标 → 「上户」页签 → 右上角刷新。

---

## 四、这一轮跑过的检查

| 检查 | 结果 |
| --- | --- |
| `tools/check.mjs` | 静态体检全部通过（新增 06 的引用 / 语法 / 存储前缀 / CSP） |
| `tools/smoke.mjs` | ALL TESTS PASSED |
| `tools/guard.mjs` | 通过 |
| `tools/verify-constants.mjs` | 通过 |
| `tools/engine-baseline.mjs --compare` | 指纹与基准一致（121 行 / 31 列） |
| `tools/e2e.mjs` | 35/35（标签数从 5 变 6，断言同步改了） |
| `tools/verify-exporter.mjs` | 64/64 |
| `tools/verify-export-logic.mjs` | 144/144 |
| `tools/verify-adv-layout.mjs` | 14/14 |
| `tools/verify-m04-thumb.mjs` | 13/13 |
| `tools/verify-m06.mjs` | 11/11 |

## 五、已知边界

- 06 的所有接口都没在真实令牌下跑过一批（本机没有 FB 登录态）。`adcopies` 返回里 `copy_id` 的字段名按官方文档取的，个别版本可能叫 `id`，代码里两个都试。
- 06 只处理「广告」这一层。鲸投那边的「丢掉旧 ID 后重建 系列/广告组/创意」是它自己的建库逻辑，扩展里这轮没做 —— 复制接口（deep_copy）已经能把结构带过去，重建逻辑留着以后按需补。
- 巡检一次最多读 30 页（×100 条/页），超出的户会在界面上报「分页超上限」，不会静默截断。

## 七、批量绑卡（账单与支付页）

入口：模块 06 的第三个页签「批量绑卡」。先把 `adsmanager.facebook.com/adsmanager/billing_hub/...` 的「账户」页打开，脚本在这一页上点「添加支付方式」走完三步弹窗，不需要你照着抄卡号。

- 卡信息一行一张，`卡号: 5273... 有效期: 12/28 CVV: 096` 这种原文直接粘，也能认纯数字卡片行；一行一张，多个户按顺序循环分配。
- 地区 / 货币 / 时区三个下拉带预设：默认「中国香港 + 美元 USD + 香港 +8」，另带**圣保罗 -3**、**新加坡 +8**，以及台北、纽约、伦敦、胡志明、曼谷。
- 地区和货币保存后就不能改，所以脚本在「没设上」时会**停下并报原因**，不会硬着头皮提交。
- 持卡人姓名随机取一个英文名（Alex Chen / Chris Wang / …），卡号、有效期、安全码用你填的。
- 卡信息**只在 popup 内存里存在**：不进 `chrome.storage`、不写日志（日志只打尾号 4 位）、绑完立即清空输入框，关掉弹窗就没了。

### 标签栏被藏起来的问题

`ui/shell.css` 的 `.module-tabs` 原来是 `grid-template-columns: repeat(5, 1fr)` 写死 5 列，第 6 个标签被挤到第二行，再被 `overflow: hidden` 裁掉。改成 `grid-auto-flow: column` + `grid-auto-columns: minmax(0, 1fr)`，列数跟着标签数量走，以后再加模块也不会被藏。380px 宽实测 6 个标签仍在一行。

### 位置调整：绑卡独立成第 7 个页签

绑卡原来挂在模块 06 的第三个页签里，顶部看不到它。现在独立成 **m07「绑卡」**，排在「上户」后面：`导出器 / 上户 / 绑卡 / 列同步 / 素材下载 / 视频下载 / 标签`。模块 06 回到两个页签（被拒巡检 / 导入上户），页面侧脚本仍是 `06/billing.js`，两处共用一份。

## 2026-11-04 22:4x · 绑卡面板顺序调整（1.0.4）

`07\popup.html` 三块卡片的顺序从「卡信息 → 地区/货币/时区 → 要绑的户」改成 **「要绑的户 → 卡信息 → 地区/货币/时区」**：先看清要操作哪些户，再填卡，最后确认地区货币这类一次定死的选项。块内提示同步改成「卡号 / 有效期 / 安全码用下面『卡信息』里填的」。

## 2026-11-04 22:5x · 时区选不上（1.0.5）

反馈：选「卡拉奇 +5」，弹窗第 1 步的时区还是「亚洲上海(GMT+08:00)」。三个原因叠在一起：

1. 匹配词是英文城市名（`Karachi`），中文界面显示的是「卡拉奇(GMT+05:00)」—— 加 `TZ_ALIAS` 中英对照表（卡拉奇/圣保罗/新加坡/上海/香港/台北/纽约/伦敦/曼谷/加尔各答/迪拜/东京/柏林/巴黎），并把 `GMT+05:00 / GMT+5 / UTC+05:00 / +05:00` 都列入候选。
2. `clickable()` 只派发给「找到的那层 div」，FB 上面常盖一层透明层，事件被吞 —— 改成用 `elementFromPoint` 取坐标上最顶的元素，两层都派发。
3. 弹窗还在转圈（截图里那个 47%）时就点了，列表还没渲染 —— 进第 1 步前先等百分比进度条消失（最多 6 秒）。
另外加了「点完回读控件文字确认真的换了」，没换会重试 3 次（第 2 次先 focus 再按 ArrowDown，第 3 次按空格），三次都不成才报「点过但没换成」并附上列表里实际看到的文案。

## 2026-11-04 23:0x · 自选时区防选错（1.0.6）

「全部时区自己选」用同一套匹配，但这里有个新风险：同一个偏移下有多个城市（`+05:00` 就有卡拉奇 / 塔什干 / 叶卡捷琳堡），只按 `GMT+05:00` 匹配可能选成别的城市，而城市决定夏令时行为。

处理：
1. `TZ_ALIAS` 扩到 **62 个城市**的中英对照（覆盖三个预设 + 全部常用城市 + 布宜诺斯艾利斯这类多级路径）。
2. 先按城市名匹配；只有按偏移匹配到时，检查同偏移还有其他选项 —— 多于一个就**不选**，并在日志里列出候选（「⚠ GMT+05:00 有 4 个城市（卡拉奇(GMT+05:00) / 塔什干…）。没找到你选的那个，先不选，免得选成别处。」）。
3. 城市名匹配不上时优先用中文名去搜下拉里的搜索框，中文名没有就退回英文城市名。

## 1.0.7 — 时区「已经是就不要动」这个真 bug（本地夹具端到端验出来的）

用 	ools/verify-billing-flow.mjs（真扩展 + 真 content script + 本地账单夹具）跑了一遍完整绑卡流程，暴露出第三轮修时区时没看出来的一处：

pickOption 判断「有没有选上」的方式是「控件文字变没变」。可是第 1 步弹窗的默认值本来就是 中国香港 / 美元，脚本按用户的选择去点，文字当然不变 —— 于是被判成失败，重试三次后抛「地区或货币没设上」，**根本走不到时区那一步**。

真机上表现出来的样子就是：地区、货币的列表反复弹开又收起（抽搐），时区从头到尾没变过。用户看到的「选的 +5 没给我选」，根因在这里。

修法：动作之前先比一次当前值，命中就直接放过。

``js
const already = norm(ctrl.el.textContent);
const hitWant = wants.find((w) => already.indexOf(w) >= 0);
if (hitWant) { note('「' + labelRe.source + '」本来就是 ' + already + '，不用改'); return true; }
``

修完的日志（夹具实测）：

``
· 已点开添加支付方式
· 「国家\s*\/?\s*地区|^地区$|^国家$|Country\/region」本来就是 中国香港，不用改
· 「^货币$|Currency」本来就是 美元，不用改
· 已选「时区|Time zone」= 卡拉奇(GMT+05:00)
· 第 1 步：营业地点与货币 → 下一页
· 已选「借记卡或信用卡」
· 第 2 步：业务与税务 → 下一页
· 已填 527375 **** **** 0009
· 已提交保存
· 弹窗已关闭，视为保存成功
✓ 完成
``

新增 	ools/fixture-billing.html + 	ools/verify-billing-flow.mjs（14 项断言）。夹具复刻了三步弹窗、pointerdown 打开的自绘下拉、47% 加载遮罩、卡号/CVV 校验与错误提示，所以这类「点错控件」「选不上」「弹窗没关」的问题以后能先在本地抓出来，不用占着真账户试。

## 2026-11-04 23:0x · 上户拿不到令牌（1.0.7）

现象：Ads Manager 页面里打开「上户」，顶部「未连上」，提示「没拿到页面访问令牌」。

根因：`06\content.js` 是内容脚本，跑在**隔离世界**，`window.__accessToken` 是页面**主世界**的变量，隔离世界里根本不存在。`02` 早就有一份 `02\token-bridge.js`（`world: MAIN`）解决这个问题，`06` 当初是照着 02 的取法抄了一遍，但没抄那份桥。

改法：

1. 新增 `06\token-bridge.js`（`world: MAIN`，`run_at: document_start`），按顺序找令牌：`window.__accessToken` → localStorage → `BootloaderData` / `require('BootloaderData')` → 内联 `<script>` 里的 `"access_token":"…"` → 页面自己发过的 Graph 请求 URL（`performance.getEntriesByType('resource')` 里的 `access_token=`）。
2. `06\content.js` 的 `getToken()` 改 async：隔离世界先试 localStorage，再向桥发 `__fbOps06GetToken`，1.5 秒没回就当没有；拿到后缓存。
3. 新增 `token` 消息（只回 `{hasToken, source}`），popup 顶部直接显示「令牌已拿到 · 来源 window.__accessToken」，拿不到才说「未拿到令牌」并给出可执行建议。
4. `ping` 区分两种失败：没令牌 vs 令牌拿到了但 `me` 读不了（广告专用令牌没有 public_profile），后者不再显示「未连上」。

验证：新增 `tools\verify-m06-token.mjs`（CDP 请求拦截把 adsmanager 域名换成本地夹具，三种场景）——主世界变量 / 内联脚本 / 无令牌，三个来源都验到，4 项全过。

## 2026-11-04 23:5x · 固定语言整版固定 + 逐语言长文案（1.0.7）

### 一、固定语言不再只固定标签

原来「固定语言」只把语言标签挪到最后一个备选位，标题、正文、链接描述、投放链接都留在原位 —— 结果就是「标签写着葡萄牙语、链接还是英语那版的链接」。现在固定的是**整版**：

| 跟着搬的列 | 说明 |
| --- | --- |
| `Additional Language N` | 语言标签 |
| `Additional Title N` / `Additional Body N` | 该语言的标题与正文 |
| `Additional Link Description N` | 该语言的链接描述 |
| `Additional Link N` / `Additional Display Link N` | 该语言的投放链接与展示链接 |

搬移方式是与目标位**交换**，不是覆盖，所以每条广告原有的每个语言版本一条都不丢、也不重复。默认位（`Default Language`）仍然只放随机语种，固定语言落在最后一个备选位。

原来的广告里**没有**这个语言时，补一个语言位（文案与链接先借该广告第一版），并在报告里写「原本没有该语言、已补位的广告：N 条」。

素材（`Image Hash` / `Video ID` / `Additional Image N Hash` / `Additional Video N ID`）是**创意级共享**，不区分语言，所以不参与整版搬移 —— 一条创意的图/视频对该广告的所有语言版通用，这也是 FB 的结构。

### 二、每个语言位各一条长文案

- 文案池从「一句话 + 它的多语言翻译」改成**每种语言自己的 3 标题 + 3 段长正文 + 3 条链接描述**；20 种常用语言（英/葡/西/德/法/意/荷/波/俄/土/阿/印地/印尼/越/泰/日/韩/简中/繁中-台/繁中-港）是手写的 150-260 字多句正文。
- 其余语言用内置短句拼成多句（中日韩不加空格），保证不会出现「一句话打发」。
- 每条广告的每个语言位按「行号 + 语言」哈希挑文案，同一条广告里不同语言位不重复，同一语言跨多条广告也不重复。
- 链接描述列（`Link Description` / `Additional Link Description N`）一起写；没有专门描述的语言取正文第一句（≤90 字），不会和标题一字不差。

## 八、上户取数改走后台（修 `Failed to fetch`）

现象：Ads Manager 页面里「上户」顶部已经显示登录名，账户区却报 `Failed to fetch`。

原因：`06\content.js` 是内容脚本，MV3 下内容脚本的 `fetch` 仍然走页面的 CORS 判定，
从 `adsmanager.facebook.com` 直接请求 `graph.facebook.com` 必然被挡（`host_permissions` 不豁免内容脚本）。

改法：
- 新增 `bg\06.js`：后台代发 Graph 请求（`version/path/method/qs/body/token` → `fetch`），
  带 20 秒超时，错误归类成 `NO_TOKEN` / `BAD_PATH` / `NETWORK` / `BAD_RESPONSE`，中文说明直接给到界面。
- `bg\core.js` 的 `importScripts` 加 `/bg/06.js`。
- `06\content.js` 的 `request()` 改走 `FBKit.sendBg(...)`（25 秒超时），拿回 `r.data` 再走版本降级与 `js.error` 分支；
  `manifest.json` 的 06 内容脚本条目补 `shared/js/messaging.js`。
- `tools\verify-m06-token.mjs` 补两条断言：后台 graph 通道已注册、没带令牌时回 `NO_TOKEN`。
- `tools\guard.mjs` 的已注册模块期望值 3 → 4；`tools\e2e.mjs` 的 SW 模块数断言同步。

## 九、导入上户支持 xlsx（1.0.11）

用户拿 `39V多语言.xlsx` 直接拖进「导入上户」，插件只认 CSV/TSV，报「格式不对」。

- `06/popup.html`：文件框 `accept=".csv,.tsv,.txt,.xlsx"`，标签改「CSV / TSV / XLSX」；引入 `01/lib/engine/00-ns.js` 与 `40-xlsx.js`，复用导出器同一个 xlsx 解析器（不自造第二套）。
- `06/popup.js`：`readExport()` 按扩展名分流——`.xls` 提示另存为 `.xlsx`，`.xlsx/.xlsm` 走 `FBAdCleaner.parseXlsx`，其余按文本；`extractFromTable()` 统一三种格式的取列逻辑；`Ad ID` 列先精确再包含匹配，兼容「广告 ID（Ad ID）」这种中英混排表头。
- 顺手修一个真 bug：`Account ID` 原来是模糊匹配，会把 `Instagram Account ID` 认成广告账户，导致源户认错。改成严格相等。
- ID 整列为空时不再只说「没找到广告 ID」，而是讲清楚：多少行、有几个语言位、缺哪几列、要在导出对话框勾上哪些 ID。

实测 `<用户目录>\Desktop\39V多语言.xlsx`：125 列 / 30 行、10 个语言位，`Campaign ID` / `Ad ID` / `Video ID` 三列全空——这是文案模板，没有可复制对象，需要源账户带 ID 重新导出，或走「重建」路子。

测试：`verify-m06.mjs` 补 5 条（xlsx 导入、xlsx 认源户、中文表头、中文表头认源户、空 ID 表给可执行说明），全绿。

## 2026-11-05 · 长文案与整版固定（1.0.7）

起因：用户拿 `39V多语言.xlsx` 回来质问「文案太短」。逐列核对，问题不是「短」而是**抓错了东西**：

| 列 | 实际写进去的内容 | 为什么 |
| --- | --- | --- |
| `Body` | `古诗文-天气-写风` | hitokoto 的 `from` 字段被当正文抓走 |
| `Additional Title` | `Joseph Jostar` | `from_who` 作者名被当标题 |
| `Additional Body` | `Sing in the shower.` | adviceslip 的英文习语，单句 |
| `Link Description` | `⭐️⭐️⭐️⭐️⭐️（4.9/5.0）` | 评分字符串被当描述 |

改动：

1. `extractCopyCandidates` 加 `META_KEYS`（`from`/`from_who`/`author`/`uuid`/`date`… 50 余键），裸字符串只在 `TEXT_KEYS` 里才收。
2. `buildCopyFromPool` 不再 `clipCopy(body, 90)`：抓来的句子连拼到「拉丁 150 / 中日韩 110 字」，每个语言留 3 段备选。
3. 内置库新增 `LONG_TAIL`（44 条），`offlineCopyFor` 改成「全部句子打散重排后按长度拼」，65 种语言最短正文 116 字，20 个种子能得到 18-20 段不同正文。
4. 标题池合并（长库 3 条 + 主库 6 条），56 条广告标题不再来回撞。
5. 描述统一取正文开头 40-120 字，不再和标题逐字重复。
6. `applyCopy` 增加 `opts.topUpShort`：导出时若缓存里仍是旧的「一句式」文案，正文 <90 字会被该语言的长文案顶掉。工作台固定传 `true`；外部显式传入的文案表不受影响（尊重用户自己的内容）。

验证：`verify-export-logic` 168/168、`verify-exporter` 71/71（新增 `[8]` 真导出一份 6 行 4 语言位 CSV，逐条量长度与重复率）、`e2e` 35/35、engine 指纹一致。实测导出：正文最短 116 / 平均 185 / 描述 40-120 / 「Shop today.」零残留。

### 补记（合并后复测）

版本号在另一分支改成 `1.0.19`（本条目原先写的 1.0.7 已作废）。合并后按真实规模复跑一次导出：**10 个语言位（Default + Additional 1..9）× 56 条广告**，真浏览器导出 CSV 后逐列量：

| 指标 | 实测 |
| --- | --- |
| 语言位文案 | 560 段，最短 **110** 字，平均 **182** 字 |
| 全文件不重复 | 481 / 560（86%；同一条广告内的 10 个位语种各不相同，广告内部不会撞） |
| 链接描述 | 最短 40 字，全部写入 |
| 标题 | ≤60 字，池 9 条轮换 |
| 「Shop today.」这类一句式残留 | 0 |

## 2026-11-05 · 2.0.0 · 素材随机 + 文案长化收口

版本从 `1.0.19` 直接跳到 **2.0.0**：Chrome 是逐段比较版本号的，`1.0.19` 在它眼里比 `1.18` 还旧，之前那串版本号已经没法排了。

### 新增：素材随机（`01/lib/engine/68-media.js`）

- `E.mediaColumns(headers)`：认出 `Image Hash` / `Additional Image N Hash` / `Product N - Image Hash` / `Video ID` / `Additional Video N ID` / `Product N - Video ID` / `Image File Name`。
- `E.parseMediaPool(text)`：一行一个，支持注释、`文件名,hash` 两列、去重；数字串判成视频 ID，`[0-9a-zA-Z_-]{6,128}` 判成图片 hash，媒体文件名单独归到 `files`，**不会混进 Hash 列**。
- `E.randomizeMedia(headers, rows, pool, {seed, onlyEmpty})`：按「行 × 列」播种挑选，同一行内尽量不重复，同 seed 结果稳定；空池给 warn、没有素材列给 info，不静默。

### 界面：导出器 → 高级功能 → 素材

- 新增「素材随机（过审用）」：文本框 + 「选素材文件夹」+ 「只补空白，不动已有素材」开关。
- 选文件夹走 `<input type="file" webkitdirectory>`，只读清单文本与文件名，**不读图片字节、不上传**。
- 与「清空账户 / 素材引用列」冲突时直接报红：「素材随机已生效，但清空素材引用开着，随机结果会被清掉」。
- 预览行与处理报告都会写明条数、池大小，并重复那句关键边界：素材是创意级共享。

### 测试

- `tools/verify-export-logic.mjs` 新增 `[10] 素材随机`：池解析（去重 / 两列 / 文件名不当 hash）、列识别、12 行全替换、值只来自池、行内不重复、同 seed 稳定、「只补空白」不动值、空池与无素材列的提示。**179/179 通过**。
- `tools/engine-baseline.mjs --write` 重生成基准（api 68 → 71，新增三个导出函数）；逐键比对确认除 `api` 外所有 fixture 段完全一致，`--compare` 回到「✓ 指纹与基准完全一致（121 行 / 31 列）」。

## 十、批量应用前先查同名预设（2.0.1）

用户反馈：批量应用到所有户跑过几轮之后，很多户里堆了五六个都叫「888」的列预设。

- `02/content.js` 新增 `findSameNamePreset(accountId, name)`：读目标户的 `user_settings.column_presets`，按名字归一化（去空白、忽略大小写）比对，命中多个就取 `time_updated` 最新的那个。
- `applyToAccount(accountId, template, { skipIfExists })`：命中同名直接返回 `{ skipped: true, presetId, reason: '已有同名预设「888」（共 N 个）' }`，**连自定义指标都不建**，一个写请求都不发。
- 批量任务：`startBatch` 接受 `skipIfExists`（默认 true），`runBatch` 把跳过的户标成 `skipped` 并带原因，结果面板分别统计「成功 / 跳过 / 失败」。
- 单户导入：默认也跳过；预览阶段就探测到同名时按钮直接变「仍然新建一份」，点它才会 `force: true` 强行再加一个。新增 `checkPreset` 消息供界面预查。
- `tools/verify-m02-skip.mjs`（新）：真 Chromium + `Fetch.fulfillRequest` 假 adsmanager 页 + 假 graph 响应，注入真实 `02/content.js`，11 项断言——同名跳过且零 POST、无同名正常建、force 照建、checkPreset 报重名数量。

### 标题语言修复（版本 2.0.1 内）

**现象**：固定葡萄牙语后，广告预览里葡萄牙语版的正文是葡语长文案，标题却是 `Sing in the shower.`（抓来的英文习语）；FB 因此提示「不支持将泰语自动翻译成葡萄牙语，请自行编写葡萄牙语版本的广告」。

**原因**：`applyCopy` 只对**正文**（<90 字）和**链接描述**（<20 字）做了长文案兜底，**标题没兜底**——文案源抓来的句子（`from_who`、adviceslip 短句之类）会原样写进任意语言位。

**修法**：
1. `66-copy.js` 新增 `titleFitsLang(lang, title)`：中文位必须含汉字、日文位必须含假名或汉字、韩文位必须含谚文、阿拉伯/希伯来/泰/天城体/西里尔/希腊/亚美尼亚/格鲁吉亚各自校验文字系统。
2. `applyCopy` 写入前判一次，不合格就换成该语言的内置标题池；随机文案模式（`titleFromPool: true`）下标题一律取该语言标题池（9 条轮换）。
3. `01/workbench.js` 的调用点显式传 `topUpShort` / `titleFromPool`。

**核对**（拿用户那份 137 列 × 56 行的真实文件跑一遍）：
| 指标 | 结果 |
| --- | --- |
| 语言位总数 | 560 |
| 标题语言不符 | **0**（修前大量英文短句） |
| 正文最短 / 平均 | 110 / 181 字 |
| 葡萄牙语版位 | 56 个，56/56 带它自己的链接（`jiaozi.sheseh.com`） |

**关于「素材跟着语言固定」**：链接、标题、正文、链接描述都跟着语言整版搬（`slotBundleColumns` 六列一起搬，与目标位交换，谁也不丢）。图片/视频是**创意级**的，FB 导出格式里没有按语言分开的素材列，一个广告的 10 个语言位共用同一套素材。

## 2026-11-05 · 2.1.0 · 素材池改从 BM 商用素材文件夹拉取

用户澄清：素材不是本地上传，而是 BM 后台「商用素材文件夹」里那批已备好的过审素材，指定一个文件夹编号即可。

### 新增

- `06/content.js` 两个消息分支：
  - `bizFolders` → `GET /{business-id}/creative_folders?fields=id,name,creative_count`
  - `folderAssets` → 依次尝试 `/{folder-id}/assets`、`/{business-id}/creatives`（`filtering` 按 `creative_folder_id` 过滤）、`/{folder-id}?fields=images{hash,name},videos{id,title}`，把结果归一成 `{images:[hash], videos:[id], meta, attempts, error}`。
  - 归一规则：`image_hash`/`hash` → 图片；`video_id` → 视频；纯数字 id → 视频；16–128 位十六进制 id → 图片。
- `01/workbench.html` 素材块新增：文件夹编号/链接输入、BM 编号（可选）、「从素材库拉取」按钮、结果提示行。
- `01/workbench.js`：`parseFolderId()`（认纯数字、认 URL 里的数字）、`findOpsTab()`（在 adsmanager / business 标签里发 `ping` 找活的那页）、`pullMediaFolder()`（拉到后直接写进素材池并重算）。
- 三条读法的错误会累积进 `attempts`，全空时给一句人话：可能是权限不足，或这个版本没开放这条边。

### 测试

- `tools/verify-exporter.mjs` `[9]` 增加：拉取按钮接线、没开 Ads Manager 时提示「先打开 adsmanager.facebook.com」而不是静默失败。**76/76**。
- `verify-m06` / `check` / `e2e` 复跑全绿（`06/content.js` 改动后静态体检仍过）。

## 追加：固定语言改成「原位不动」（2026-11-05）

用户反馈：选了葡萄牙语做固定语言，随机版里葡萄牙语那一版的链接被换成别的语种的，标题还变成 `Joseph Jostar`。

- `01/lib/engine/65-lang.js`
  - `pinAt: 'keep'` 成为 UI 默认：固定语言留在它原来的列位，`buildNext()` 只重排其余位。
  - 固定位本来就在原位时**一个字都不写**（`if (pinAtPos !== pinnedPos) writeBundle(...)`），链接/描述/标题原封不动。
  - 原本没有该语言这一版 → `pinFill: 'skip'`（默认）整条跳过并给 `skipped.pin` 计数 + 警告；老的「借第一版补位」保留为 `pinFill: 'borrow'`。
- `01/lib/engine/66-copy.js`
  - `titleFitsLang(lang, title)`：中文位必须含汉字、日文位含假名/汉字、韩文位含谚文、阿拉伯/希伯来/泰/天城体/西里尔等各自校验，抓来的英文句子不再冒充外语标题。
  - `applyCopy` 增加 `opts.titleFromPool`：标题也从该语言的随机池取，不做「原文案换语言标签」。
- 预览/报告文案同步：「固定语言位置」「固定的范围：整版原地不动」「原本没有该语言、已跳过固定的广告：N 条」。

验证（真实文件 137 列 × 56 行）：56/56 行葡萄牙语位链接与原件逐字相同；每行链接集合不变（不丢不重复）；25 个素材列 1400 格零差异；560 段正文最短 110 字、中位 175 字；标题语言错配 0 处。
`check` / `verify-export-logic` / `verify-exporter` / `e2e`(35/35) 全绿。

## 十、去标识符的表改成「按表重建」（2.1.1）

上一版把「Ad ID 整列是空」当成错误挡住了。用户说得对：跨户导入时清掉标识符是**故意**的，那不是坏文件。

- 新增  6/plan.js（纯函数，挂 window.FBImportPlan）：把一张去标识符的表解析成重建计划——系列（名称/目标/预算/竞价策略）、广告组（国家/年龄/优化目标/计费事件/出价/像素/主页）、广告（每条 10 个语言位，各自的标题/正文/链接/描述/视频 ID + 行动按钮）。
  - 语言名 → FB locale key（Latvian → lv_LV、Chinese (Simplified) → zh_CN，80 种）；认不出的只跳过那一位并提示。
  - 表里的类型前缀剥离：: 视频、o: 主页、	p: 像素、x: IG。
  - 目标映射 Outcome Sales → OUTCOME_SALES；预算元转分；Bid cap → LOWEST_COST_WITH_BID_CAP。
  - 同名广告组合并（真表里 7 条广告同属一个「新销量广告组」，不是 7 个广告组）。
-  6/content.js 新增 ebuildCampaign：系列 → 广告组 → 创意 → 广告逐级 POST，创意多语言走 sset_feed_spec + sset_customization_rules（按 locale 把标题/正文/描述/链接配对），单语言走 object_story_spec.video_data；全部建成 PAUSED；单条失败只记不连坐。
-  6/popup.js：xtractFromTable 遇到整列没 ID 不再抛错，返回 
oIds，界面切成「按表重建」卡片，自动带出主页 ID / 像素 ID，显示 系列 N · 广告组 N · 广告 N · 语言位 N，重建按系列推进度。
- 实测 <用户目录>\Desktop\39V多语言.xlsx：8 系列 / 8 广告组 / 56 广告 / 560 语言位，主页 190000000000006、像素 200000000000005 都从表里剥出来了。

测试：新增 	ools/verify-m06-plan.mjs（33 项，含真文件断言）；erify-m06.mjs 改成验「去标识符 → 重建卡片 → 主页 ID 自动带出」。

## 2026-11-05 · 2.1.1 · 修「这个文件夹没读到素材」

用户填 `1900000000000070`（NEW素材库）后提示「拉取失败：这个文件夹没读到素材」。查文档后确认：**Graph 没有 `/{business-creative-folder-id}/assets` 这条读边**，真正的读法只有 `/{business-id}/creatives`（商家图片与商家视频）和 `/{business-id}/creative_folders`。上一版把主要希望放在一条不存在的边上，而且用户没填 BM 编号时第 2 条直接被跳过，于是三条全空。

### 改法

1. **反查 BM**：先 `GET /{folder-id}?fields=id,name,owner_business{id,name}`，拿不到再用 `business{id}`。这样只填文件夹编号也能定位 BM。
2. **按文档的真实读法读**：`GET /{bm-id}/creatives?fields=id,name,object_type,image_hash,video_id,creative_folder_id&filtering=[{"field":"creative_folder_id","operator":"EQUAL","value":fid}]`，最多翻 10 页。
3. **不吃 filtering 的版本**：全量拉 `/{bm-id}/creatives` 后按 `creative_folder_id` 本地过滤。
4. **再退一步**：`/{bm-id}/images` + `/{bm-id}/videos`（拿不到文件夹归属，但至少是同一 BM 的素材），并在提示里注明「退而取了整个 BM 的素材」。
5. **保留老路径** `/{folder-id}/assets` 只作最后兜底。
6. **错误不再吞**：每条尝试记 `{label, path, ok, code, err}`，失败时提示直接带第一条失败的 `#code + message` 与命中的 BM 编号；完整 attempts 挂在提示的 `title` 里。
7. `manifest.json` 的 06 content script 匹配范围加 `https://business.facebook.com/*`——BM 设置页自己的令牌往往带 `business_management`，从那一页发请求比从 Ads Manager 页更可能成功。

## 2026-11-05 · 2.1.2 · 链接解析修正 + 一键诊断

### 修

- **把 `ad_account` 当成文件夹编号**：素材库链接形如
  `https://business.facebook.com/asset_library/business_creatives/?ad_account=120231056325880289&object_id=1900000000000071&biz_sel=1`，
  旧实现取「第一个 `/` 或 `=` 后面的数字」，拿到的是账户编号 `120231056325880289`，于是一直读空。
  现在先剔除 `ad_account` 参数，再按 `object_id` → `creative_folder_id` → `folder_id` → `id` → 路径段 → 裸长数字 的顺序取。

### 加

- 「诊断」按钮（`#mediaDiag`）：对当前文件夹编号逐个端点发**一次**请求（不重试、不翻页），把令牌指纹、每条路径的 `✓ N 条 + 样本` 或 `✗ #code + 原文` 摊成多行文本，自动复制到剪贴板。
  令牌只回前 6 位与长度，不回整串。
- 拉取/诊断失败提示都带上正在处理的文件夹编号，避免「填了 A 报错说的是 B」。
- `verify-exporter.mjs` 补两条：失败提示带编号、诊断能从 `object_id` 认出 `1900000000000071` 且**不会**误取 `ad_account`（79/79）。

---

## 十一、重建：目标户跟随当前账户 + 进度与逐条状态（2.1.3）

真机反馈（系列建出来了、广告 0/7 全失败、还要手选目标户）后的三处改动：

1. **目标户不再手选**：`startCopy()` / `startRebuild()` 都改成 `targetAct()`，取 `refresh()` 里 `ping` 回来的 `me.act`（地址栏 `act=` 的那个户）。导入页的目标账户卡片改成一行胶囊：`目标：act_xxx`，下面写明「换户就切一下 Ads Manager 的账户，再点右上角刷新」。`#targetSel` 保留但隐藏，兼容旧逻辑。
2. **重建有进度和状态**：重建卡片加 `#rbFill` 进度条 + `#rbStat`（`系列 i/N · 广告 x/y`），每建完一个系列刷一次；列表里每个系列一行状态胶囊（已建 / 部分失败 / 失败），失败的广告单独一行带原因（红胶囊），降级警告单独一行（黄胶囊）。
3. **把 Graph 的原话带出来**：`errText(e)` 依次取 `detail.error_user_msg` → `error_user_title` → `message`，广告级失败不再只写进 console。

顺带修掉两个真机问题：

- **多语言创意失败会连坐整条广告**：`multiCreative()` 现在只写非空字段（空 `descriptions` / 空 `display_url` 会让 FB 直接 400），`rebuildCampaign()` 在创意被拒时**直接判这条广告失败**并把原因写进结果行（不做单语言降级——缺语言位的广告比报错更难发现）。
- **Kurdish (Kurmanji) 没有 locale**：`06/plan.js` 的 `LOCALE` 补 `kurdish (kurmanji) → ku_TR`、`kurdish (sorani) → ckb_IQ`、`kurmanji → ku_TR`，这条警告不再出现。

验证：`check` / `verify-m06`（25 项）/ `verify-m06-plan`（33 项）/ `verify-m06-token` / `verify-m07` / `guard` / `smoke` / `verify-constants` / `e2e`（35/35）/ `engine-baseline --compare` 全绿。
## 2026-11-05 · 2.1.3 · 拆掉页面侧响应外壳（诊断显示 undefined 的根因）

`06/content.js` 回消息统一是 `{ok:true, result}` / `{ok:false, error, code}`，而 `01/workbench.js` 的拉取与诊断直接读 `r.images` / `r.folderId` / `r.token`，于是永远拿到 `undefined`：

- 诊断第一行显示「文件夹 undefined / BM 未识别」
- 「令牌 不可用：」后面是空的（取的是 `undefined.message`）
- 拉取永远走 `imgs.length === 0` 分支，报「这个文件夹没读到素材」

修法：加 `unwrapOps(res)`，`ok:false` 时抛带 `code` 的错误，`ok:true` 时取 `result`；拉取与诊断两条链路都过它。
`check` / `verify-m06` / `verify-exporter`（79/79）复跑全绿。

## 2026-11-05 · 2.1.5 · 按真机诊断重排素材读取顺序

真机返回（令牌 `EAAGNO…(205)`，BM `1900000000000066` HTY1）：

- `/{folder}/assets` → `#100 Tried accessing nonexisting field (assets)`（确认真不存在）
- `/{bm}/creatives` + `filtering by creative_folder_id` → `#100 Filtering field ... is not supported`（确认不支持）
- `/{bm}/images` → `{id,name,hash}` 正常
- `/{bm}/videos` → `{id,title}` 正常
- `/{bm}/creative_folders` → 列出 `NEW素材库` 等 2 个文件夹

改动：`folderAssets` 顺序改成 **images + videos（各翻 20 页）→ creatives 兜底 → assets 对照**，删掉不支持的 filtering 调用；
诊断探针也同步（先读节点拿 `owner_business`，再探 BM 四条边）。提示里写清「取了整个 BM 的素材库（N 图 / M 视频）」，并注明子文件夹归属取不到。

## 追加：上户、绑卡进侧边栏（2026-11-05）

- `ui/panel.html`：页签从「导出器 / 下载中心」扩到四个 —— **导出器 / 上户 / 绑卡 / 下载中心**。
- `ui/panel.js`：`PANELS` 增加 `ops → ../06/popup.html`、`billing → ../07/popup.html`；`MESSAGE_TARGETS` 增加 `fb:openOps` / `fb:openBilling`；左右方向键改成按 `PANEL_ORDER` 循环，不再只有两个。
- `ui/panel.css`：页签栏由 `repeat(2,1fr)` 改成 `grid-auto-flow: column`，四个页签挤在一行；≤399px 隐藏品牌文字、缩小内边距。
- `06/popup.css` / `07/popup.css`：`body { width: 400px; max-width: 100vw; }` —— 侧边栏只有 360 上下时自动收窄，不再横向截断。
- `tools/e2e.mjs`：侧边栏断言 2 → 4 个页签，并新增两条真机断言（切到上户 / 绑卡后 iframe 指向 06 / 07 且加载完成），e2e 37/37。
- 截图：`docs/screenshots/20261105-panel-tabs.png`（360px 宽，四个页签一行放下）。

## 追加：绑卡页去掉「钉住」按钮（2026-11-05）

侧边栏已经能长期停留，弹窗里的 📌 独立小窗成了多余的一层，按用户要求删掉：

- `07/popup.html`：删 `#pinBtn` 按钮。
- `07/popup.js`：删整段 `PIN_KEY` / `chrome.windows.create` / `chrome.windows.onRemoved` 逻辑（`?pinned=1` 分支一并去掉）。
- `07/popup.css`：删 `body.pinned` 与 `#pinBtn.on`。
- `tools/verify-m07.mjs`：删三条 📌 断言，21 项仍全绿；`check` / `e2e`(37/37) 通过。

## 2026-11-05 · 2.1.6 · 拉取进度 + getAll 形状 bug

### 修

- `folderAssets` 的 `attempt()` 里写的是 `const data = (r && r.data) || []`，但 `getAll()` 返回的是**数组本身**，于是 `r.data` 恒为 `undefined` —— 三条本来成功的边（`/images`、`/videos`、`/creatives`）全被记成「✓ 0 条」，界面报「没读到素材」。
  改成 `Array.isArray(r) ? r : (r && r.data) || []`。

### 加

- `getAll(path, qs, maxPages, onPage)` 增加分页回调；`folderProgress` 记录 `{stage, page, got, images, videos, elapsed}`；新增消息 `folderStatus`。
- 界面每 800ms 轮询 `folderStatus`，拉取时提示变成
  `读取中 · 读图片库 · 第 3 页 · 已 300 条（图 245 / 视频 55）· 4.2s`，结束时自动停表并显示结果行。

## 十一、按表重建的稳定性（2.1.6）

真机上「按表重建」跑出两类失败，逐条处理：

| 现象 | 原因 | 处理 |
|---|---|---|
| 广告 `Invalid parameter` | 创意里塞了空字符串字段（FB 对空串比缺字段更严格） | `singleCreative` / `multiCreative` 全面省略空值；报错文案补 `subcode`、`blame_field_specs`、`error_user_msg` |
| 多语言创意被拒 | `asset_feed_spec` 的 `descriptions` / `display_url` 空值、语言位缺 locale | 只收「有 locale 且有标题或正文」的语言位；**被拒就是这条广告失败**，不降级，原因写进结果行 |
| `Failed to fetch` 批量出现 | MV3 service worker 跑批时被回收 | `bg/06.js` 加 `keepAlive()`（20 秒一次 `getPlatformInfo` 保活，60 秒空闲自动停） |
| 偶发网络抖动 | 代理/网络瞬断 | `request()` 对 `NETWORK` / `BAD_RESPONSE` 重试 3 次，退避 0.8s / 1.6s |
| `Kurdish (Kurmanji)` 认不出 | 语言表只有 `kurdish` | 补 `kurdish (kurmanji)` / `kurdish (sorani)` / `kurmanji` / `sorani` |

顺便：
- 目标账户改成「跟随当前 Ads Manager 页面的账户」，不再手动下拉。
- 重建加进度条（`#rbFill`）+ 每系列状态胶囊 + 每条广告的失败原因行。
- 标签栏补回「下载」页签（后台任务与历史），8 个标签在 380px 宽仍同一行；标签文字压缩为 素材 / 视频 / 下载，完整名称留在 `title`。
## 2026-11-05 · 2.1.7 · 素材池不再灌进输入框 + 名字过滤

用户实测 `1900000000000071`（多语言）：
`文件夹 1900000000000071（多语言）：1461 张图 / 1744 个视频，已填进上面的池。BM 1900000000000066`

### 改

- 拉下来的池**单独存在内存里**（`pulledMedia`），不再往 `#mediaPool` 文本框里塞几千行 —— 之前 3205 条会把输入框拖卡，且每次重算都要重新 parse 一遍。
- 池计数提示显示「（其中来自 BM 素材库 1461 图 / 1744 视频，不占编辑框）」。
- 新增 `#mediaFilter`：只保留文件名命中关键字的素材（逗号分隔，留空=整个 BM）。因为 Graph 没有按子文件夹过滤的能力，`/assets` 边不存在、`creative_folder_id` 也不能 filter，只能拉整个 BM 再按名字筛。
- `68-media.js` 新增 `E.mergeMediaPools(a, b)`（按值去重合并），`currentMediaPool()` = 文本框池 + 拉取池。

## 十二、多语言创意不再降级，按 Meta 素材上限拆分（2.1.8）

真机上 7 条广告全部 `Invalid parameter`。查 [asset feed spec restrictions](https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/asset-feed-spec/options.md)：

> Total number of bodies: <= 5 · titles <= 5 · descriptions <= 5 · links <= 5 · 总素材 <= 30

真表每条广告有 **10 个语言位**，等于 10 个 body + 10 个 title → 直接超限，全家 400。

改动：

- `creativeBodies()`：语言位超过 5 个时**按每 5 个一组拆成多条创意 + 多条广告**，广告名后缀 `· 语言 1-5` / `· 语言 6-10`；语言一个不丢
- `multiCreative()` 加 `optimization_type: 'LANGUAGE'`（多语言 asset feed 的正确声明方式）
- **不再退成单语言**：创意被拒就是这条失败，原因原样写进结果行（用户明确要求「多语言被拒就直接失败」）
- 无视频的多语言广告直接报「多语言创意必须挂在视频上」，不再产出缺语言的图片创意
- `#planHint` 提前告知：「其中 N 条广告的语言位超过 5 个，会按每 5 个一组拆成多条广告」
- 测试加源码守护（`verify-m06-plan` 第 [6] 节）：拆分函数在、步长 5、`optimization_type` 在、`已退成单语言` 不在了
## 2026-11-05 · 2.2.0 · 精确指定素材：页面抓包 + 清单文件

Graph 侧确认无解：读资产只有 `/{bm}/images`、`/{bm}/videos`、`/{bm}/creatives`，没有「按文件夹读」的边（`/assets` 不存在，`creative_folder_id` 也不能 filter）。所以「只要这个文件夹」从页面侧解决：

### 新增 `06/folder-hook.js`（MAIN world，`document_start`，只挂 business.facebook.com）

- 拦 `fetch` / `XMLHttpRequest`，只挑「带 `hash` / `image_hash` / `video_id` 的 JSON」；
- 递归取出 `{hash, videoId, name}`，去重后 `postMessage({__m:'m06cap', type:'assets', assets, folderIds})`；
- 同时把请求体里的 15–18 位数字当候选 `folderId` 一起带过去；
- 不读 cookie、不发请求、不改请求内容。

### `06/content.js`

- 监听 `message` 收 `m06cap`，攒成 `captured.assets` 与 `captured.byFolder[fid]`；
- `folderAssets(fid, biz, {capturedOnly})` 第 0 步优先用抓到的素材（`source:'page'`），抓不到才走 Graph 全 BM；
- 新消息 `captured` 返回 `{total, hook, folders:[{folderId,n}], at}`。

### `01/workbench.js` / `.html`

- 新增按钮「用刚打开的文件夹」：只发 `capturedOnly` 请求，池里装的就是该文件夹这一屏的素材；
- 提示文案告诉用户：在 BM 里打开文件夹、往下滚两屏，每滚一次多抓一屏。

## 2026-11-05 · 2.2.1 · 三种素材来源并存，默认 A

「素材随机」上方新增 `#mediaMode` 三选一，只显示对应那一排：

| 值 | 界面 | 做什么 |
| --- | --- | --- |
| `capture`（默认） | 「用刚打开的文件夹」+ 只补空白 | 读页面抓包，只取该文件夹这一屏 |
| `list` | 选素材文件夹 / 清单文件 | 读 .txt/.csv/.json 清单进池 |
| `bm` | 文件夹编号 + 拉取 + 诊断 + 名字筛 | 拉整个 BM，再按名字筛 |

- 选择记在 `localStorage['m01.mediaMode']`，也写进配置预设（`cfg.mediaMode`）。
- 两个「只补空白」勾选框联动（`setOnlyEmpty`），切换来源不丢状态。
- `computePlan` 的 `onlyEmpty` 改为 `onlyEmptyChecked()`（两框取并集）。
- 测试：`verify-exporter.mjs` 新增 6 条（默认 A、三选项、B/C/A 三向切换的行显隐、抓包按钮存在、两框联动），全部通过。

## 十三、广告主信息公示 + 多广告主开关（2.2.0）

真机重建时报 Invalid parameter · subcode 3858634 · 请提供已验证的广告主：投巴西 / 欧盟等受监管地区，广告组必须申报广告主。这一节把这件事填进界面。

- **广告主公示下拉**：重建卡片里新增输入框 #beneficiary（挂 datalist#advList）与「刷新」按钮。
  - 候选来源两路：账户默认值 `GET /act_x?fields=default_beneficiary,default_payer`（多数户没有），以及该户历史广告组 `GET /act_x/adsets?fields=dsa_beneficiary,dsa_payor`（失败退 eneficiary,payer），limit=200 最多两页，按「广告主|付款方」组合聚合并按出现次数降序。
  - 建组写的是 egional_regulation_identities（JSON {"universal_beneficiary":…,"universal_payer":…}）；dsa_beneficiary / dsa_payor 在 v23 建组时已不生效，不要用。
  - 表里带 Beneficiary / Payer（或 DSA Beneficiary / DSA Payor）列时会自动带出来；手填的值优先于表。
- **多广告主开关**：广告层复选框 #multiAdv，勾上时 POST /act_x/ads 带 multi_advertiser_ads=true（这是广告参数，不是创意字段）。同广告位的多个广告主一起展示，曝光更高，但素材可能被截。
- 报错提示里补了 3858634 的翻译：「这个广告组投受监管地区（巴西/欧盟等），必须填广告主信息公示」。

### 验证

| 脚本 | 结果 |
| --- | --- |
| 	ools/check.mjs | 通过 |
| 	ools/verify-m06-plan.mjs | 通过（新增 [4b] 4 条 + [6] 3 条源码守护） |
| 	ools/verify-m06.mjs | 通过（新增 4 条 DOM 断言） |
### 2.2.1 修正：多语言不再拆广告

上面那版按「每 5 个语言位一条广告」拆开了，用户明确要求「10 条就是 10 条，不要给我拆开」。改成一条广告一条创意：

- sset_feed_spec 改用**按下标对齐**的 languages 模式：languages[i] ↔ odies[i] / 	itles[i] / link_urls[i]，10 个语言位就是同一创意里的 10 组文案，广告名不带「· 语言 6-10」后缀。
- 去掉 sset_customization_rules（那是 DCO 用的，和按语言模式混用会被判参数冲突），保留 optimization_type: 'LANGUAGE'、d_formats: ['SINGLE_VIDEO']、ideos。
- 无视频时仍然报错——图片素材不支持按语言定制。
## 2026-11-05 · 2.2.2 · 固定语言那一版的素材不参与随机

用户反馈：被固定的语言里带的素材也被换掉了。根因是素材列与语言位其实是**一一对应**的（`Additional Video 1 ID` ↔ `Additional Language 1`），而我原来把素材当「创意级共享」，随手就换了。

改动：
1. `65-lang.js` 的 `slotBundleColumns` 从 6 列扩到 10 列，固定语言整版搬移时把 `Video ID` / `Video Thumbnail URL` / `Image Hash` / `Image File Name`（及 `Additional Video N ID` 等）一起带走。
2. `68-media.js` 新增 `slotMediaColumns(slot)` / `protectedIndexes(headers, skipSlots)`；`randomizeMedia` 的 `opts.skipSlots` 命中的槽位整列跳过。修掉一处列号 off-by-one（原来 `slot + 1`，和语言位差一位）。
3. `66-copy.js` 的 `applyCopy` 支持 `opts.skipSlots`，固定那一版的标题/正文/描述不会被随机文案覆盖。
4. `workbench.js` 的 `computePlan` 顺序改为「语言随机 → 算 pinnedSlots → 素材随机（skipSlots）→ 文案随机（skipSlots）」。
5. 测试：`verify-export-logic.mjs` 新增 `[11]` 段 4 条（素材随整版走、固定版 Video ID 不被换、另一版被换、固定版标题不被覆盖），总 183/183。

### 2.2.3 广告主信息公示：改成真下拉

用户反馈「没有广告主下拉选项」——原来挂的是 <datalist>，Chrome 只在输入框获得焦点且候选非空时才弹，候选又依赖「当前户」已就绪，两个条件一错就什么都不显示。改成真实 <select>：

- #advSel 是真下拉：拉取中显示「正在拉取…」，成功列出「广告主 / 付款方 ×出现次数」，末尾多一项「不指定（用手填的值）」；选中的值直接回填到 #beneficiary。
- #beneficiary 保留为手填输入框，两者互不冲突（手填优先于下拉里选「不指定」）。
- 点「刷新」时若还没拿到当前户，loadAdvertisers() 会先自己 wait refresh() 补一次，再拉候选；efresh() 成功加载账户后也会自动拉一遍候选，不用用户记得点按钮。
- 加 dvBusy 递归锁：efresh() 末尾会调 loadAdvertisers()，而 loadAdvertisers() 又可能调 efresh()，没有锁会互相打转。
- 提示文案按失败原因分三档：没户（告诉你怎么拿户）/ 有户没历史广告主（教你先手建一条同地区广告）/ 接口报错（直接贴原因）。
### 2.2.4 广告主候选：把「户里明明有」的情况兜住

用户截图「— 这个户没有历史广告主，请手填 —」，但该户在 Ads Manager 里是有广告主的。两个问题：

1. **提前 break**：读到 dsa_beneficiary,dsa_payor 有行、但值全是空的时候，旧代码按 ows.length 就 reak，永远走不到 eneficiary,payer 那组。现在按「真的有值」判断（hit 计数）。
2. **候选面太窄**：新户没建过广告组、账户也没有 default_beneficiary 时，两条老路都是空。补了两层兜底 —— GET /act_x?fields=name,business 拿账户名与所属 Business 名，GET /me?fields=name 拿登录用户名（有些户就是拿个人名义公示）。

另外 dvertiserCandidates() 现在返回 debug[]，把每一步为什么没取到写清楚（哪个字段读不了、读了多少个广告组但值为空），popup 的提示里直接列出来，不用再靠猜。测试补了 2 条源码守护（兜底来源、out.debug）。
### 2.2.5 广告主候选：把「已验证广告主」也拉进来

2.2.4 的候选里只出现 账户名 / Business 名 / 登录用户，但 Ads Manager 广告信息公示那个下拉里明明有 Phung Thi Hue（已完成） —— 那是**已验证广告主**这一套实体，跟账户名不是一回事。

- 新增第 3 层：按账户级与 Business 级各试 dvertiser_verifications / dvertisers / dsa_beneficiaries，把返回里 
ame|beneficiary|advertiser 类字段的字符串收进候选（跳过纯数字 ID），命中就记 来源(条数)。
- 顺手修了一个真 bug：getAll() 返回的是**数组**，旧代码按 2.data 取，永远是 [] → 「历史广告组」这条其实一直在空转，debug 里那句「读 0 个广告组」就是这个。现在 Array.isArray(r2) ? r2 : r2.data。
- 广告组扫描页数从 2 提到 3，debug 每层都留痕，popup 提示直接列出哪层为什么没数据。
### 2.2.7 多语言创意：去掉非法的 languages 键，改走 customization rules

真机上 8 个系列都建出来了，但 56 条广告全红，报：

`
(#100) Unexpected key "languages" on param asset_feed_spec
`

sset_feed_spec 里没有顶层 languages 这个键。多语言必须用 sset_customization_rules：每条规则一个 customization_spec.languages = [locale]，规则里用下标指向自己的 body / title / link。

- multiCreative() 重写：按内容去重后取下标（idxOf(bodyIdx, bodyText, bodies, {text: bodyText})），生成 sset_customization_rules；不再有顶层 languages、不再有 optimization_type。
- 用 sset_feed_spec 的广告组必须开 DCO，否则同样报 #100：建组时若该组任一广告的语言位 >1，就带 is_dynamic_creative = true。
- 仍旧**一条表广告 = 一条广告**，10 个语言位全塞进同一条创意，不拆。
- 测试：第 [6] 节的源码守护换成「没有顶层 languages 键」「用 asset_customization_rules」「文案按内容去重取下标」「广告组开 DCO」。
## 十四、真机验证：卡在账户支付方式（2.2.9）

真机环境：Ads Manager 登录态账户 `act_900000000000014`，导入 `39V多语言随机.xlsx`（56 行 / 8 系列 / 8 广告组 / 56 广告 / 560 语言位）。

结果拆开看：

- **创意这条链路是通的**：`act_.../adcreatives` 反复返回 200，25 秒内建出 5 个以上多语言创意（`asset_feed_spec` + `asset_customization_rules` 那套），说明语言位映射、素材编排没问题。
- **建广告被 Meta 直接挡掉**：`POST act_.../ads` 一律 `(#100) Invalid parameter · subcode 1359188`，文案是「请更新支付方式：访问账单与支付中心，并添加有效支付方式」。同一账户 `GET act_...` 返回 `account_status=1`、`disable_reason=0`、**没有 `funding_source_details`** —— 这个户就是没绑卡。
- 早先那批 `Failed to fetch` 是另一码事：`chrome.runtime.sendMessage` 转发 `/ads` 时偶发瞬间失败，改用后台 `bg/06.js` 代发 + 三次退避后不再复现（`/ads`、`/adsets`、`/me`、`/adcreatives` 现在都是 200）。

由此加了两道闸：

1. **建前预检**：`06/content.js` 新增 `billingState(act)`（读 `account_status / disable_reason / funding_source_details / balance / is_prepay_account`，预付费户按余额放行），popup 在 `confirm` 之后调用；`canCreateAds === false` 就当场停下、写一行 `✗ 账户缺支付方式`，不进 56 条循环。
2. **建中兜底**：`rebuildCampaign()` 捕获到 `subcode 1359188` 立刻 `out.fatal = 'NEEDS_PAYMENT'` 返回，popup 收到后停止后续系列，提示去「账单与支付」加卡。

真机复测：点「重建到目标户」→ 弹确认 → 立刻停下，状态行「停在这里：账户缺支付方式」，列表一行红字说明，没有多余请求。
## 十五、主页下拉 + Instagram 版位感知（2.3.0）

真机换户测试暴露两个连锁问题：

1. subcode 1772103 · 缺少 Instagram 账户 —— 广告组带了 Instagram 版位，但目标户的主页没绑 IG 商业账户，Meta 直接拒。
2. 表里的主页 ID 来自源户，在新户里根本没有投放权限。

改法：

-  6/content.js 新增 ctPages(act)：读 /{act}/promote_pages?fields=id,name,instagram_business_account{id,username}（最多 2 页、每页 100），返回 {id,name,igId,igName}；新消息 case 'pages'。
- 新增 pageInstagram(pageId)（带缓存）：查主页有没有绑 IG 商业账户。
- 建组时若主页没 IG，	argeting.publisher_platforms 自动去掉 instagram，只留 acebook / audience_network / messenger，避免 1772103。
- 创意链路 singleCreative / multiCreative / creativeBodies 全部透传 igId：有 IG 时 object_story_spec 带 instagram_actor_id，没有就只带 page_id。
-  6/popup.html 主页 ID 下面加 #pageSel 下拉 + #pageRefresh + #pageHint； 6/popup.js 新增 loadPages()：列出「主页名 · IG @用户名 / · 无 IG」，选中即回填 #pageId，并统计「其中 N 个绑了 Instagram」。文件解析成功后自动拉一次。
- hintFor() 补两条人话：3858385（需在 Ads Manager 过一次身份验证）、1772103（主页没绑 IG，已自动只投 Facebook 版位）。

测试：check / smoke / guard / verify-constants / verify-m06 / verify-m06-plan / verify-m06-token / verify-m07 全 exit 0；2e 37/37；ngine-baseline --compare 一致（121 行 / 31 列）。

## 十六、重建断点续建与建完发布（2.3.1）

- 版本升至 **2.3.1**。改动限定在 m06、测试工具和本日志；不提交 git。
- 使用 `chrome.storage.local['m06.rebuild']` 保存账户、文件名、SHA-256 planHash、runId、done、逐系列结果、累计 stats、finished/finishedAt。hash 基于最终系列计划及多广告主选项，包含主页、像素、广告主、付款方覆盖值；文件改名不影响匹配，发布开关不改变计划身份。
- 相同 actId + planHash + 未完成时，开始前询问「上次停在 X/Y，继续剩下的？」；确认后跳过 done 中的系列，取消则退出并保留存档。不同账户或计划走新建确认；确认后替换单个存档。需要从头重建时，在扩展页面开发者工具执行 `chrome.storage.local.remove('m06.rebuild')`，再点重建。
- refresh 后若有未完成存档，导入页重建卡片直接显示提醒，不必先选文件。重新选表并填回相同覆盖参数后才可续建。
- content script 持有当前系列的执行和检查点，弹窗关闭后该系列仍会落盘；同一执行体串行处理重复请求，runId 防止旧结果覆盖新计划。创建系列失败会保留失败记录并继续后续系列；再次续建只处理未完成项。存储或通信异常停止后续创建并恢复按钮。
- 新增 `#rbActive`，默认不勾。勾选后先以 PAUSED 创建，保存系列结果，再复用 activate 按「系列 → 广告组 → 成功创建的广告」依次改为 ACTIVE。失败逐条展示并保存，不阻断其余发布。
- 发布中断会保留 publishPending；续建复用保存的对象 ID，只补状态切换。下一次开始前取消勾选可关闭自动发布，也可取消待补发布；已经 ACTIVE 的对象需在 Ads Manager 手动暂停。未勾选的新对象保持 PAUSED。
- 保留原有广告主/付款方、主页选择、像素、多广告主、创意语言规则以及 billingState/1359188 支付闸门。断点粒度为系列，不提供系列创建过程内部的逐广告崩溃恢复；系列内已返回的失败保留在结果中，不自动整系列重建。
- 新增 `tools/verify-m06-resume.mjs`：真 Chromium/CDP、真扩展消息、真实 local 存储与 content script，仅 Graph 响应使用离线夹具，**28/28**。覆盖关窗落盘、可见提醒、确认/取消续建、hash/账户隔离、PAUSED 默认、ACTIVE 顺序、单条失败、发布补做/关闭、创建失败重试、支付预检、1359188 中断与支付恢复后续建、存储写失败和无未捕获异常。
- 适配原广告主测试夹具，补上原生 TextEncoder/Web Crypto、存储和 runId 响应；广告主回归 **13/13**，创意回归 **6/6**。
- 指定验收：`check`、`smoke`、`guard`、`verify-constants`、`verify-m06`、`verify-m06-plan`、`verify-m06-token`、`e2e` 均 exit 0；E2E **37/37**。测试未调用真实 Meta 创建/发布接口。

## 十七、并发重建与停止（2.3.2）

- popup 增加「同时建几个系列」下拉（1–4，默认 3），共享游标工作池通过 `Promise.all` 调度，系列结束立即补位；同一数值通过 `opts.adConc` 传给执行体。按已处理完成的系列数计算进度，不用任务下标；已完成存档保留「已完成，续建跳过」，`publishPending` 仍交给执行体补发布。
- 增加默认勾选的 `rbLive`，传入 `opts.liveChildren`；配套执行体约定广告组、广告默认 ACTIVE，系列创建始终 PAUSED。取消勾选则子级创建为 PAUSED。原 `rbActive` 默认不勾，文案改为「建完把系列也开启（ACTIVE）」；确认框同步说明状态。
- 开始创建前发送 `clearStop`，启用停止按钮；点击发送 `stopRebuild`，立即停止领取新系列，并显示「正在停止…（已建好的会保留，下次可续建）」。等待在途系列落盘后显示「已停止：系列 x/N · 广告 m/M（可续建）」。正常、停止和异常均恢复重建按钮并禁用停止按钮。
- `NEEDS_PAYMENT` 立即停止整个池，保留支付提示与已建结果；通信、存储或存档身份异常同样停止调度并等待在途任务收尾。继续由执行体写存档，popup 串行读取快照并校验 `runId`、`planHash` 和目标账户，避免乱序刷新覆盖进度。
- 修改限定为 `06/popup.html`、`06/popup.js`、`06/popup.css`、`tools/verify-m06.mjs`、新增 `tools/verify-m06-pool.mjs`、`manifest.json`、本日志及 `README.md`；不修改 `06/content.js`，不提交 git。实际执行体的有界并发、停止位、子级状态及存档合并由配套 content 修改提供。
- `verify-m06` **37/37**：新增并发选择默认值、子级开启默认值、停止初始禁用、系列开启默认不勾、400px 布局及停止按钮同排检查。脚本同时刷新 `docs/screenshots/20261104-m06-{import,scan,tabs}.png`。
- 新增 popup 工作池离线回归 **8/8**：乱序完成立即补位、1/3/4 并发上限、手动停止、支付致命错误、续建跳过与待发布补做、关闭子级开启、通信/存档异常、API 单系列失败继续和清停止失败收尾。
- 使用 `D:\tools\node\node.exe` 验收：`tools/check.mjs`、`tools/guard.mjs`、`tools/verify-m06.mjs`、`tools/verify-m06-plan.mjs`、`tools/e2e.mjs` 全部 **exit 0**；E2E **37/37**。额外 `tools/verify-m06-pool.mjs` **exit 0**。工作池使用离线执行体夹具，未调用真实 Meta 创建或发布接口。

## 十八、并发 / 停止 / 默认开启（2.3.3）

- **并发建**：popup 的「同时建几个系列」1–4（默认 3）驱动工作池；content 的 mapLimit(items, limit, fn) 让一个广告组内最多同时建 2 条广告（再高容易撞频率限制）。
- **停止**：#rbStop 发 {type:'stopRebuild'} 给页面侧，ebuildCampaign 在每个广告前后检查 ebuildStop，停下时 out.stopped = true，已建的部分照常落盘，下次可续建。
- **默认开启**：#rbLive 默认勾选 → 广告组与广告建出来就是 ACTIVE，系列恒 PAUSED；#rbActive（建完把系列也开启）默认不勾。
- **存档并发安全**：content 里建造不再排队，只有写 m06.rebuild 串行化（storeQueue + withStore），每次写入基于最新副本合并，避免并发系列互相覆盖。
- **续建只补发布**：某系列已有结果但 publishPending 仍为真时，不再重建，只补发布；取消勾选「建完把系列也开启」时把待补标记清掉而不发任何写请求。
- 测试：erify-m06-resume 28/28（新增「系列 PAUSED / 广告组广告 ACTIVE」「ACTIVE 顺序」「取消待补发布」等）、erify-m06-pool 8/8、erify-m06 37/37、2e 37/37，其余静态闸门全 0。