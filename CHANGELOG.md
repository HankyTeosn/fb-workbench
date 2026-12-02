# 变更史索引

## 最新修复

- 2.7.56 · 视频帖广告不再被当成「引用别人的帖子」（2026-12-03）：

  用户拿了张 30 行的帖子表来导，Creative Type 写着 `Video Page Post Ad`，`Story ID` 和 `Video ID` 是同一个号（30/30 行都是 `1420369536842726`），`Link Object ID` 是他自己有权限的主页 `110307824765885`，而 `Permalink` 指向的是别人的主页 `61551582954575`。

  结果一条都建不出来：面板显示「主页 61551582954575 / 像素 1472571285935401」，红字「主页读不到，已停下（这次没建任何对象）」，进度停在 `系列 0/5 · 广告 0/30`。而用同一份表在 Meta 后台手导是能过的。

  **为什么会抠出 6155**：三步链，每步都查过源码。

  1. `06/plan.js` 的 kind 判定优先级是 `目录 > 帖子 > 视频 > 图片`，`Story ID` 有值就直接判 `post`，视频那条轮不到；
  2. 判了 post 就要补 `object_story_id` 的主页段。`Story ID` 只给后段，于是从 `Permalink` 的 `/<owner>/videos/<id>` 抠出 `61551582954575` 拼成 `61551582954575_1420369536842726`；
  3. `if (kind === 'post' && postOwner && !ov.pageId) pageId = postOwner;` —— 把本来从 `Link Object ID` 取到的、自己有权限的主页顶掉了。

  在面板里手填主页也救不了：那条覆盖确实能挡住，但 `postId` 已经写成 `6155…_…` 固定了，等于「用我自己的主页引用别人主页下的帖子」，Meta 照样拒，只是报错换个地方。改权限同样救不了。

  **改法是承认这类行的真实形态**。`Story ID` 的数字和 `Video ID` 的数字一模一样，说明这是「用主页发一条视频帖、再拿它当广告」，帖子号还没生成，导出只能先拿视频号占位 —— 不是引用一条现成的帖子。所以同号就不采信为帖子，退回 `kind: video`：`Video ID` 当素材，主页取本行自己的 `Link Object ID`（面板填了就用面板的），由 Facebook 在目标主页下新发帖子。代价是接不上原帖的互动数据，但原帖本来就不存在，谈不上丢。

  同号判定写成 `postId === adVideo`，而在它之前 `postId` 已经过 `postRef()` 剥掉 `s:`/`v:` 前缀、`adVideo` 过 `stripId()`，两边都是纯数字，直接比字符串。只写了 `Video ID`、`Story ID` 空的行不受影响（`postId` 为空，判断不成立）。两个号不一样时照旧当帖子 —— 这条也有测试守着，免得新规则把自己的正常路径误伤。

  会打一条汇总告警说明改判理由，整表只喊一次。

  **测试**：`tools/verify-m06-post.mjs` 里原来那条「同号时保留帖子、按 Permalink 补全归属」断言的正是旧行为，重写成「同号不当作帖子、主页用 Link Object ID」，另补三条 —— 面板主页优先于 `Link Object ID`；两个号不同时照旧当帖子；`Story ID` 为空不受影响。反例验证做过：把规则摘掉，测试立刻报 `'post' !== 'video'`；装回去 22 项全绿。

  **真机复核**：拿 `Q456系贴.xlsx` 走 `buildPlan`，30 条全部 `kind: video`、`pageId: 110307824765885`、`postId` 空，`defaults.pageId` 也不再有 `6155`。整表 195 个脚本全过。

- 2.7.55 · 营业地点那一块挪到最上面（2026-12-02）：

  原来「营业地点 / 货币 / 时区」是页面最底下的第 03 块。填的时候人的动线是「粘户 → 粘卡 → 点开始」，一路往下滚，这三项就漏了。而漏掉的代价不是重填一次，是整批户白跑：发卡地校验会拦，或者卡挂到错的地区。

  现在它是第 01 块，进页面第一眼就是它。原来的「要绑的户」「卡信息」顺延成 02、03，「户 ↔ 卡 配对」还是 ↔。

  只动了位置和编号，DOM 的 id、class、文案一字没改，`07/popup.js` 里所有 `$('cardRegion')` / `$('cardCurrency')` / `$('cardTz')` 照旧。草稿恢复、`tzAll` 展开全部时区、三选一校验，全都不受影响。

  `tools/verify-m07-tz.mjs` 加了一节 `[7]`（11 条）：从 HTML 里读出四块的「编号 + 标题」序列，断言第一块就是营业地点、编号 01；再比 `id="cardRegion"` 的出现位置必须早于 `id="accs"`，三个下拉要在同一个 `card-bd` 里，并且各自只出现一次（防挪位置时留下备份）。做了反例验证：把那一块用脚本挪回最后，这一节立刻 8 条红。

- 2.7.54 · 显示链接归位、多广告主开关真的能关（2026-12-02）：

  **一、视频广告的显示链接被写进了描述栏**

  `singleCreative` 里原来这一行：

  ```js
  const shown = dl || (looksLikeLink ? desc : '');
  if (shown) data.link_description = shown;
  ```

  `dl` 是表里的「显示链接」列。也就是说显示链接会同时写两个地方：`call_to_action.value.link_caption`（对）和 `video_data.link_description`（错）。Meta 官方对 `link_description` 的定义是 **"Link description of the video. Overwrites the description in the video post on Facebook."** —— 它是描述，不是显示链接。结果是广告描述栏里出现一个网址。

  这个错误来自 2026-11-27 的一次观察：当时手建 120 条视频广告，60/60 的 `video_data.link_description` 都是 `https://play.google.com/store`，于是判定「Meta 就是把显示链接存在这个字段里」。那次看到的是 Meta 自家 UI 的写入习惯，不代表字段语义。2.7.40 补上正确的 `link_caption` 通路之后，`link_description` 那条就成了纯副作用。

  现在只发真正的描述，并且过三道筛：看起来是网址的（无空格且有 `.` 或 `/`）、跟显示链接一字不差的、超过 200 字的，都不发。显示链接只走 `link_caption`。

  图片分支不用动：`link_data.caption` 按 Meta 定义就是显示网址。多语言分支也不用动：`link_urls[].display_url` 就是显示链接。

  **二、多广告主开关勾不勾一个样**

  原来 `if (typeof multi === 'boolean')` 才写 `contextual_multi_ads`，而面板传的永远是 boolean，看着没问题。问题在两处：

  - 多语言内联创意的守卫是同一个写法，`opts.multiAdvertiser` 一旦没传（比如别的入口调它），整个字段不发 —— 而 Meta 2024-08-19 起**不传就默认纳入**，代码注释自己写着这句话。
  - 降级链里有一档「不带多广告主开关」，去掉字段等于恢复 Meta 默认，对「我要关」的意图正好反了。

  现在恒写：没勾就是 `{"enroll_status":"OPT_OUT"}`，勾了是 `OPT_IN`。降级链里那档「不带开关」只在勾着时才推 —— 关着的时候账户真不认这个字段，就该直接报错让人看见，不能静默降级成「默认开着」。

  开关文案补了一句「不勾就是明确关掉」。要说全的是：`OPT_OUT` 是「声明不参与」，Meta 仍可能把几条结构一样的广告展示在同一位置；这里能保证的是不再主动要求参与。

  **三、测试**

  `verify-m06-creative.mjs` 的 `[12]`/`[13]` 整段重写（11 条行为 + 6 条源码守护），`verify-m06-creative-attempts.mjs` 的 `[5]`/`[9]`/`[14]` 重写，`verify-m06-runtime.mjs` 的 `[9d]` 三条改写。回归：`all.mjs` 195 个脚本全过、`e2e.mjs` 53/53、`check.mjs` ✓、`lint-tests.mjs` ✓、`verify-coverage.mjs` 286 项。

- 2.7.53 · 导入速度：跨户兜底搬出主路径（2026-12-02）：

  **一、量出来的结论：慢的不是解析**

  拿一份 5.2MB / 200 行 × 63 列的真实广告表量了一遍，从 `change` 事件起算：

  | 环节 | 耗时 |
  | --- | --- |
  | `parseXlsx` | 21ms |
  | `buildPlan` | 13ms |
  | 计划卡片可见 | **47ms** |
  | `planIssues` 渲染 205 行 / 69KB HTML | 2ms |

  解析和建计划加起来 47 毫秒，不是瓶颈。真正拖时间的是两条网络链：

  | 环节 | 改前 | 改后 |
  | --- | --- | --- |
  | 广告主候选 `advertisers` | 4266~5034ms | **669ms** |
  | 页面下拉 | 4469ms | 798ms |
  | 像素下拉 | 3011ms | 614ms |

  **二、`advertisers` 那 4~5 秒花在哪**

  `06/content.js` 的 `advertiserCandidates` 有三段来源：

  1. 户级默认公示字段 —— 1 次请求，298~929ms
  2. 本户 `/adsets` 翻页找 `regional_regulation_identities` —— 345~361ms
  3. **跨户兜底** —— 先 `me/adaccounts` 拿 50 户，再对前 5 户各翻最多 10 页广告组

  第 3 段才是大头：串行 **3.3 秒**，扫了 82~202 个广告组。而实测绝大多数户根本
  没配过公示 —— 那 3 秒换回来的是 0 个候选。

  所以把第 3 段改成**可选**：`advertiserCandidates(act, opts)` 要 `opts.wide` 才跑。
  导入路径上那三个 `load*` 一律不传，等着的 3 秒直接省掉。

  **三、兜底没有丢，只是搬到了需要它的时候**

  本户读不到公示时，广告主下拉下面会露出一个「其他户找一次」按钮
  （`#advWide`）。点它才跑第 3 段，实测 4.4 秒，跑完按钮收起 ——
  已经找过还没找到，就不必再给一次同样的机会。

  空状态文案也跟着分叉：没跨户找过时提示「如果确定别的户里配过，点『其他户找一次』」；
  跨过了还是空，就说「已经跨 5 个户找过，也没找到」，并在 `sources` 里标出
  「同 BM 其他户已配置」来自哪个户。

  代价说清楚：从别的户读到的候选只是「这个 BM 下验证过」，不代表目标户能用。
  这也是它不该在导入主路径上自动跑的理由之一。

  **四、顺手修掉的重复劳动**

  导入时 `loadAdvertisers()` / `loadPages()` / `loadPixels()` 三条链各自都会
  `findWorker(true)`，等于把「扫 44 个标签页找执行体」做三遍。拆成
  `findWorker`（闸门，带单飞）+ `findWorker0`（真正去查），在途时后来者复用同一个
  Promise，`finally` 里清空 —— 失败也不会被永久缓存。
  `force` 的语义是「别吃上次的结果」，不是「再查一遍」。

- 2.7.52 · 对外发布：署名、关于页、仓库整理（2026-12-01）：

  **一、这一版是发布版，没有改功能**

  把它从「一个人的工作目录」整理成「别人 clone 下来能看懂、能装、能改」的样子。
  代码逻辑一行没动，回归还是全绿（196 个脚本）。

  **二、署名**

  界面上原来只有一行个人署名，现在统一成团队名，并且从「一行文字」变成
  「四个地方一致」：

  | 位置 | 内容 |
  | --- | --- |
  | `manifest.json` | `"author"`、`action.default_title` 结尾 |
  | 界面 | 11 个页面的页头署名行，悬停显示许可 |
  | 关于页 | `ui/about.html` 的「作者与许可」一节 |
  | 文档 | `README.md`、`AUTHORS`、`LICENSE`、`package.json` |

  `tools/verify-byline.mjs` 会四处对一遍；漏改任何一处都会红。

  **三、关于页**

  新增 `ui/about.html` + `ui/about.js` + `ui/about.css`。装完扩展的人只看得到界面，
  所以介绍页必须在扩展里，不能只写在 README 里。

  - 弹窗页头的圆形 `?` 按钮 → `chrome.tabs.create` 另开标签页
    （弹窗一失焦就关，装不下介绍页）
  - 侧边栏新增「关于」标签 → 同一个文件被 iframe 装进来
  - 内容：七个模块各干什么、数据处理四句话（广告表本机处理 / 令牌只在内存 /
    卡号 CVV 只过一次 / 无账号体系无埋点）、许可与仓库地址

  版本号节点写成 `<span class="ver" id="verLine">`，`class="ver"` 是必需的 ——
  `bump-version.mjs` 与 `check.mjs` 只认 class/id 含 `ver` 的节点。

  **四、仓库整理**

  - 删掉 `.tmp`（273 MB / 1605 个一次性调试脚本与 6 个日期快照目录）、
    `output/`、`.backup/`、`tmp/`。仓库从 303 MB 降到 28 MB。
  - 6 个 CHANGELOG 分卷移到 `docs/changelog/`，`CHANGELOG.md` 里的链接同步改；
    全项目 markdown 断链复验 0 条。
  - 4 个与扩展无关的脚本移到 `tools/agy-bridge/`
    （`agy-bridge.mjs` 必须与 `dsh-mcp.mjs` 同目录 —— 后者用 `__dirname` 找它），
    2 个独立脚本移到 `tools/standalone/`。
  - 补齐发布文件：`AUTHORS`、`CONTRIBUTING.md`、`SECURITY.md`、`PRIVACY.md`、
    `.editorconfig`、`.gitattributes`。
  - 全项目行尾统一成 LF（34 个文件转换，复检 0 残留），BOM 0 个。

  **五、脱敏**

  对外发布的仓库不能带客户痕迹。清掉的是账户号、卡尾号、邮箱、本机绝对路径：

  - 真实广告账户号 28 个 → `act_9000000000000NN`
  - 裸数字形态的账户 ID 96 个 → `19` + 序号（保持原长度）
  - 卡尾号 4 处 → `0000`；邮箱 1 处 → `*.example.com`
  - 本机路径 27 个文件 → `<用户目录>` / `<桌面>` / `<扩展安装目录>`

  保留实测注释的文字，只换数字 —— 那些注释记录了 Meta API 的真实行为，
  删了就丢了踩坑记录。

  **六、测试基建**

  - `tools/all.mjs` 把「要真机 / 令牌 / 实参」的 48 个脚本移出默认回归（`--live` 才跑）。
    原来裸跑 48 个红点，其中 47 个是「没有令牌」，真正的红点会被淹掉。
  - 新增 `tools/cdp-port.mjs`（端口唯一来源）+ `tools/which-port.mjs`
    （扫 AdsPower 环境自动选活的端口）+ `tools/all-live.mjs`（批量跑真机族，
    并把失败分成「缺条件」与「真失败」）。
  - 修掉三个真过时的测试：`check-creative-body.mjs`（切片签名少两个函数）、
    `cdp-draft-check.mjs` / `live-pairs-check.mjs`（草稿早已从 `chrome.storage`
    改存页面 `sessionStorage` 的 `m07_mem_v1`）。
  - 删掉 `pw-draft-check.mjs`：它断言「关标签再打开草稿还在」，
    而草稿存 sessionStorage 后关标签必然丢 —— 这条不可能通过。
  - 修 `verify-task2-state.mjs` 的期望值（2.7.x 起「结果未知」不再当场停批，
    改为记「待核实」继续下一户），并删掉 `07/popup.js` 里永远为 0 的死统计行。

- 2.7.51 · 扩展卡片上的版本号显示成一串 probe-xxxx（2026-11-30）：

  **一、症状**

  `chrome://extensions` 上这张卡片写着「FB 全能工作台 **probe-mx1xb8l1**」——
  版本那一格被一串英文占着。同时侧边栏各 popup 底部还写着 v2.7.12，
  跟 manifest 的 2.7.51 早就不一致。

  **二、铁证**

  1. 卡片那串：`probe-mx1xb8l1` 按 base36 解回时间戳是 2026/11/29 22:17:25，
     正是上一次全量回归的时刻。`tools/pw-ext-locate.mjs` 为了判断「Chrome 从哪个
     目录加载」，往 `manifest.json` 写 `"version_name": "probe-xxxx"`，重载后读
     `chrome.runtime.getManifest().version_name` 比对。脚本一旦异常退出，收尾跑不到，
     这个残留就永久留在盘上；而 Chrome 遇到 `version_name` 会拿它**顶替** version
     显示在扩展卡片上。
  2. 界面上那串：`grep -rn 'v2.7.12' 0*/ *.html` 命中 6 个 popup 的写死字面量，
     跟 manifest 没有联动，改一次版本就漂一次。

  **三、改了哪几处**

  1. `tools/pw-ext-locate.mjs` 整文件重写：不再往磁盘写任何东西。改用
     `chrome.developerPrivate.getExtensionsInfo()` 直接拿每个扩展的 `path` / `version` /
     `version_name`，只在 `chrome://extensions/` 上下文里可用。另加 `scrubLegacyProbe()`
     自愈历史残留（只删 `/^probe-/` 前缀的值），连不上调试端口时打一句提示就退出、不抛。

  2. `shared/js/ui.js` 新增 `stampVersions()`：页面加载后把 `.ver` / `#ver` 节点里的
     `vX.Y.Z` 换成本次运行的 `chrome.runtime.getManifest().version`。只换版本号那一段，
     前缀说明（「通用视频下载器 」「· 工作台」）原样留着；认不出格式的（「读取令牌中…」）不碰。
     这是把 `06/popup.js` 早就有的正确写法推广到其余页面。

  3. 6 处 HTML 字面量跟到 2.7.51（`01/workbench.html`、`02/popup.html`、`03/popup.html` ×2、
     `04/popup.html`、`04/center.html`、`05/popup.html`）。

  4. 新增 `tools/bump-version.mjs`：一条命令改完 manifest + 所有 `.ver` 字面量并回读确认。
     只认 `class="ver"` / `id="ver"` 的标签正文，`01/workbench.html` 里「与 v1.8.0 一致」
     这类历史对比说明不会被误改。`tools/check.mjs` 那条版本号规则也换成同一口径
     （原来按 `>\s*vX.Y.Z` 扫，`04/center.html` 的「通用视频下载器 v2.7.51」抓不到，会漏）。

  5. `tools/verify-ext-root.mjs` 的断言从「挡 probe- 前缀」改成按语义守：
     有 `version_name` 就必须长得像版本号 `/^\d+(\.\d+){0,3}$/`——换个名字塞进去
     症状一模一样，只挡前缀是把同一个坑留给下一个人。

  **四、真机验证**

  代码改完、重载扩展后，卡片显示 2.7.51（重载前 Chrome 有一层缓存，必须点一次刷新）。

  **五、怎么退**

  `manifest.json` 里那个键已经删了，没有可回退的写入。`tools/pw-ext-locate.mjs`
  的旧行为（写临时 `version_name` 探路）如果确实要恢复，只影响「Chrome 从哪个目录
  加载」这一个诊断功能，日常用不到。

  **六、顺手修的**

  - `tools/check.mjs` 的 `walk()` 补跳 `.tmp/`：那个目录是历次改动的快照，
    它里面的 HTML 相对引用指着自己那份同级文件，按当前页面审会刷出上百条
    「引用文件不存在」的假失败，把真问题淹掉（和 `.backup/` 同一个理由）。
  - `tools/check.mjs` 的存储键白名单从「只放行 `ui.last`」改成「放行 `ui.*` 整个
    命名空间」：`ui.hub` / `ui.pendingPanel` 是界面层共用的键，和 `mNN.*` 一样带前缀、
    不会串味。这条之前一直是红着被忽略的。
  - `tools/verify-coverage.mjs` 的函数总数哨兵从 600–950 放宽到 600–1000：
    这个数是「扫描器没坏」的哨兵，不是精确目标，功能长一批就该抬一档。



  **一、症状**

  在 adsmanager 的广告列表里右键一张素材图，菜单里只有「下载此视频」（m04）和
  「保护此标签」（m05），**没有任何「素材下载」的入口**。素材下载器明明装在侧边栏里
  （下载 → 素材，v2.7.12），只能先手开侧边栏再切页。

  **二、铁证**

  `grep -n 'contextMenus.create' bg/03.js` → **零条**。
  全仓只有 `bg/04.js`（`fbvd-download` / `fbvd-scan`）和 `bg/05.js`
  （`tm-protect` / `tm-freeze` / `tm-sweep`）注册过菜单。m03 是五个模块里
  唯一一个从来没挂过右键菜单的。

  **三、改了哪几处**

  1. `bg/03.js` 新增两条菜单（`MENU_IDS = ['fbadl-grab', 'fbadl-open']`）：
     - `素材下载：存这条素材` —— 挂在 `image` / `video` / `audio` / `link` 上，右键直接入队；
     - `素材下载：打开素材面板` —— 挂在 `page` / `image` / `video` 上，开侧边栏并停在下载页。
     自愈接 `FB.onMenus(ensureMenus)`，和 m04/m05 同一套（别的扩展启动时会
     `contextMenus.removeAll()`，不接自愈菜单会被清掉就再也不回来）。

  2. `bg/03.js` 把入队逻辑提成 `enqueueItems(items, tabId)`，消息分支和右键共用一条路径。
     否则右键这条路会缺 `tabId` / `seq` 赋值，进度推不回原标签页。

  3. `bg/03.js` 落盘扩展名不再硬编码 `.mp4`。原来 `buildFilename` 末尾是无条件
     `+ '.mp4'`——右键存一张 jpg 会落成打不开的 `.mp4`。
     现在按 `it.ext` → 地址路径 → 查询串（`?stp=dst-jpg_...` / `?format=webp`）三级推，
     推不出来才退回 mp4；扩展名走白名单 `EXT_OK`，不在表里的一律不收。

  4. `ui/panel.js` 启动时读一次性的 `ui.pendingPanel`（session）。侧边栏面板页启动
     无条件停在导出器，右键「打开素材面板」若只 `sidePanel.open()` 会落在导出器上。
     落盘读一次即删，免得下次手动开侧边栏又被拽走。

  **四、真机验证**（`chrome --remote-debugging-port=9352` + `Extensions.loadUnpacked`）

  - 扩展开起来后探 `chrome.contextMenus.update` 的 lastError：
    `fbadl-grab` / `fbadl-open` / `fbvd-download` / `fbvd-scan` / `tm-protect` /
    `tm-freeze` / `tm-sweep` **七条全在**。
  - 自愈：先 `contextMenus.removeAll()` 把七条全清掉（四条探为 false），
    再调 `FB.ensureMenus()` → 800ms 后七条**全部回来**。
  - 离线：`node tools/all.mjs` 里 13 个 `verify-*` + `guard.mjs` 全绿
    （`verify-menus` 68 项、`verify-ui-shell` 132 项、`verify-bg03-manifest` 74 项、
    `verify-coverage` 281 项）。

  **五、怎么退**

  删掉 `bg/03.js` 里 `MENU_IDS` / `MENU_DEFS` / `buildMenus` / `ensureMenus` /
  `openPanel` / `contextMenus.onClicked` 那一段，以及 `ui/panel.js` 的
  `applyPendingPanel()` 调用；扩展名那部分把 `buildFilename` 的返回改回 `+ '.mp4'`。

  **六、顺手修的（不是这次需求，但闸门是红的）**

  - `tools/guard.mjs` 把 `.tmp/` `.backup/` 加进 SKIP_DIRS —— 历史快照里的 HTML
    引用了自己那份同级文件，被当当前页审出 73 条假失败，把真失败淹了。
  - `manifest.json` 的 `version_name` 残留：`tools/pw-ext-locate.mjs` 的
    `connectOverCDP` 原来写在 `try` 外面，连不上调试端口就直接抛，`finally` 到不了，
    **每跑一次全量回归就往 manifest 里塞一个 `probe-xxxx`**。已挪进 try，且收尾改钉本次
    生成的那个值。扩展卡片上显示一串英文版本号就是它。
  - `bg/06.js` 的 `activeReqs` 没进测试沙箱（`verify-bg06-job.mjs` 三处），
    连同 `verify-task2-state.mjs` 的 `readPerCard` 切片起点一起修好。
  - `06/content.js` 删掉 `alignLangVideos`（无任何调用点，且与「不同语言用不同视频」
    的裁决相反），原处留注释说明为什么别接回来。
- 2.7.36 · 大表重建又慢又建不成：写超时 60 秒、批量一户没建完就拖垮整批（2026-11-29）：

  **一、症状**

  `B555-三清.xlsx`（60 行 / 4 系列 / 12 组 / 60 条广告 / 120 个语言位）建到 `2139079733644099`，
  跑了二十多分钟，面板上还留着两条「写入结果未知」。

  **二、铁证**

  这张表的 `POST /ads` 是**多语言内联创意**（创意直接塞进广告请求，Meta 要现场展开语言规则），
  实测均值 17.6 秒、峰值 38 秒。`createNode` 的写超时是 60 秒，撞上就落 `RESULT_UNKNOWN`，
  节点被钉成 `unknown`，后面必须人去 Ads Manager 按名字核对 —— 否则不给重建（防重复建）。

  **三、改了四处**

  1. 写超时 60000 → **180000**（`06/content.js` 的 `createNode`、`bg/06.js` 的封顶）；读还是 25 秒；
     封面字节下载那处 60000 故意不动。
  2. `keepAlive()` 改成按**在途请求计数**判活：原来记的是「请求开始时刻」，
     最后一个 180 秒请求发出 80 秒后心跳就自己停了，后台可能先被回收。
  3. 批量不再「一户没建完就 break」：停靠成单独一份 → 记失败 → 继续下一户，
     整批跑完一次报清楚哪几户能续建。顺带补掉四个会真丢进度的口子
     （抛异常不停靠 / 停靠失败还声称存好了 / 恢复副本时先删后校验 / 清主存档不看归属）。
  4. 并发旋钮 1–4 → 1–6（`06/popup.html`、`06/popup.js` 的硬钳、`06/content.js` 的 `concKnob`）。

  **四、为什么快不起来（已实测定论）**

  同一套素材三组各三轮：内联建广告 10573~12566ms；先建创意 6356~8543ms + 再建广告 2749~3385ms
  合计 9~12 秒 ≈ 内联；单语言基线只要 2306~2706ms。**贵的是 Meta 展开语言规则本身。**

  参考的 `创量助手 1.5.6` 解包看过：它的字节码里没有 `asset_feed_spec`、没有 `asset_customization_rules`，
  创意只有 `video_data` / `link_data` / `object_story_id` 三种形状 —— **它只建单语言**，
  所以 `POST /ads` 只要 2~3 秒。它的并发默认 3 × 2 = 6 路，比我们还低。

  **五、真机验证**

  同一张表 → `act_900000000000018`：4 个系列全「成 15 挂 0」全部 complete，
  `期望 60 条 · 成功 60 · 失败 0`，`POST /ads 63 次 · 峰值并发 12 · 平均并发 7.5`，**墙面 124.5 秒**。
  53 个离线验收脚本全绿；跑后回读 `ads=0 adsets=0 camps=0`。

  **六、怎么退**

  超时两处改回 60000 即回滚第一项；批量那部分把「停靠 + continue」还原成「break」。

  **七、教训**

  「写入结果未知」这个说法是诚实的，但它出现得太早。60 秒对单语言够、对多语言不够。
  还有一条：说「它比我快」之前先问「它干的是不是同一件事」。
- 2.7.35 · 非 2xx 的 Graph 错误被当成传输层失败，降级链全线失效（2026-11-28 深夜）：

  **一、症状**

  b555_1 与 b555_2 两户 105 条广告全挂，b555_1 首因统一是
  `(#100) Param instagram_user_id must be a valid Instagram account id`，
  而产品里明明有「去掉 Instagram 绑定重发一次」这条降级档。

  **二、铁证**

  b555_1 那轮请求分类里 `creatives 60 次`，广告也正好 60 条 ——
  一条广告只发了一次 `POST /adcreatives`，两档降级一档都没多试（应该是 120 次）。

  **三、根因**

  `createCreative()` 的降级循环第一道关是 `if (e.code !== 'API_ERROR') throw e;`，
  而 `bg/06.js` 对非 2xx 一律给 `code: 'HTTP_' + res.status`。
  营销接口最爱用 **400 回业务错误**（100 / 1443226 / 2013004 / 1885395…），
  于是 `err.code` 是 `'HTTP_400'`，降级循环原地放弃。

  连带失效的五个判据：`isBadInstagram`（坏 IG 号）、`igPageMismatch`（主页与 IG 不是一对）、
  `isCoverMissing`（1443226 缺封面）、`videoDenied`（33 / 2013004 视频读不到）、
  `isAccountBlocked`（368 账户被封锁）。

  这也解释了怪现象：w2 / w3 / b555_3 都能过，因为它们大多回 **200**，
  2xx 分支写的是 `err.code = 'API_ERROR'`，降级链正常；只有撞 400 的两户全线失灵。

  **四、修法（06/content.js，一行）**

  ```js
  const gd = (r && r.detail) || null;
  err.code = (gd && gd.code != null) ? 'API_ERROR' : ((r && r.code) || 'API_ERROR');
  err.detail = gd;
  ```

  判据是响应体里有没有 Graph 的 `error.code`：有就是 Meta 明确的业务答复，该走降级链；
  没有的（HTTP_500 / NETWORK / TIMEOUT）保持原 code，免得把「服务端挂了」当成「参数不对」。

  **五、真机验证**

  - b555_1 @ act_900000000000002：修前 60 条全挂、`creatives` 60 次；
    **修后 60/60 成 0 挂、`creatives` 120 次**（一档撞 IG、一档去掉 IG）。
    回读 `广告 60 条 · 有 issues 0 条 · eff={"PENDING_REVIEW":60} · 错误分布 {}`。
  - w3 @ 同户：60/60 回归通过，10 个系列全 complete。
  - 53 个 tools/verify-m06-*.mjs 全绿；三户跑完清空 `ads=0 adsets=0 camps=0`。

  **六、b555_2 仍然无解（如实报错，不是 bug）**

  它 43 个视频号本 app 一个都读不到、也没有 Permalink 列可作备用。
  修好降级链后失败点从「IG 400」挪到了真正的死点：
  「视频 X 读不到：这枚号不属于当前授权能读的范围（code 100 · subcode 33），
  表里也没有 Permalink 可作备用。这条没有建——建出来 Meta 会在审核期判 2013004」。
  要对齐手动导入只能从商用素材库按文件名取视频，这条 Graph 不给。

  **七、教训**

  错误码归一这种底层约定，出错时的症状会离得很远 —— 病根在 `request()` 的一行 `err.code`，
  症状却是「IG 号挂不上」和「审核期被判视频无效」两个看起来无关的业务问题。
  以后再遇到「降级链一档都没多试」，第一步先数 HTTP 次数对不对得上档位数。

- 2.7.34 · 报错文案按真机重写 + 素材增强跟手动导入对齐（2026-11-28）：

  **一、推翻的三条旧判断**

  1. 「视频 GET 100/33 读不到，照样能建创意」只对了一半。创意 POST 是回 200，
     但那是第一关。用户在 act_900000000000019 导 B555-2，面板报 45/45，
     Ads Manager 里 45 条全「未投放」，每条挂 code 100 · subcode 2013004。
     同户对照（唯一变量是视频号，等 25 秒回读）：能读的 → IN_PROCESS；
     读不到的 → WITH_ISSUES + 2013004 + HARD_ERROR。校验一直在，从建创意推迟到审核。
  2. 「B555-1 能建、B555-2 不能是因为素材上法不同」不是。两表 Video File Name 有 10 个同名、
     Video ID 交集也只有这 10 个。真正差别只有一处：B555-1 有 Permalink 列
     （60 行全有值、尾部去重 34，实测 34/34 可读），B555-2 没有这一列、43 个号全死。
  3. 2.7.33 我把多语言改出了回归：asset_feed_spec 内联进 POST /ads 不走 createCreative，
     而「语言位视频统一改引」那条降级档只对内联以外生效 → w2 36 条全挂 1885395
     （历史记录里 w2 三户当初是 36/36）。

  **二、06/content.js**

  - 视频读不到就跳过这条广告，不再照建。理由：建一堆注定投不出去的广告比少建几条更糟。
  - 新增 alignLangVideos(ad, body, act, runId)：多语言内联前把语言位视频统一改引。
    有 unknown 就放弃（不拿一次抖动当判据）；全 ok 或全 dead 也不动；混合时改引第一个能读的号，
    并把各语言位的 thumbnail_hash / thumbnail_url 一起清掉。返回的 note 明确写这是降级。
  - withEnhance 拆两半：video_auto_crop / video_uncrop / inline_comment / enhance_cta /
    video_filtering / ads_with_benefits 恒定 OPT_IN（跟手动导入对齐，表里根本没有对应列）；
    另外 6 项跟 ad.enhance === true 决定 IN / OUT。
    依据：act_900000000000017 里手动导入建的那批多语言广告，83 个增强键里恒定只开这 6 项，
    11 条创意一模一样；而插件以前整组跟 Optimized Ad Creative（表里 No）→ 12 项全 OPT_OUT
    → 用户看到「进阶赋能型素材增强 (0/3)」「必要的增强功能 (0/4)」。
    形状实验：只发那 6 项 → 回读 IN=6 正好那 6 项；多语言内联照样能带。
  - hintFor 五条分支重写：2013004 从「单语言不校验视频归属」改成「审核期硬错，只能换视频号」；
    1885395 / 1487194 改成「改引主视频或 Permalink 尾部号」；/video/i 泛化改成
    「单语言和多语言都要求视频号能被读到，区别只是报错早晚」；1487390 改成「先核封面再核视频号」。
  - singleCreative 缺封面报错：去掉「这条失败通常是视频不在令牌能读的范围内」，
    改成「封面过了也只是过了一半，视频号读不到审核期照样 2013004」。

  **三、06/plan.js**

  - Permalink 两段警告改成条件式。原来那句「只剩 Video ID 可用，对不上只能跳过」是反的
    （w3 / b555_3 的 Permalink 全是主页链接读不出视频号，60/60、32/32 全建成），
    还落在「会建不出来」红框里。
  - optout / optout-text 按真机改：Use Page as Actor / Video Retargeting 改成
    「Graph 上没有地方接这两项」并逐个说明实测结果；Optimize text per person 改成
    「会照办，作为 text_optimizations 发 OPT_OUT」，并说明另外 5 项恒定开着。
  - 地区监管白名单补一组 universal（AUSTRALIA_UNIVERSAL / BRAZIL_REGULATION /
    MALAYSIA_UNIVERSAL / THAILAND_UNIVERSAL / US_SECURITIES_LICENSING）——
    这类走 universal_beneficiary / universal_payer 兜底，是能发的。

  **四、06/popup.js / 06/popup.html**

  - planHint 先答「能不能跑」：「没有明显问题」/「可以建，4 条要留意」/
    「1 处会建不出来，另 4 条要留意」。原先把「会建不出来」和「只是不一致」加在 N 里，
    3 条纯提示也让人以为要改表。
  - pageHint / 重建说明 / 批量说明 / fileHint 全部按新结论重写
    （主页不在清单不代表不能用；两道关是封面和视频号；主页像素不自动换）。

  **五、验证**

  - 静态：53 个 tools/verify-m06-*.mjs 全绿（连带修了 runtime [9g]、plan 的 Permalink /
    地区监管 / optout 断言、plan-helpers、popup-flows [16]、bind 的 sliceIssueRules）。
  - 真机（产品代码本体，喂真实整表）：b555_1 60/60、w2 36/36、w3 60/60、b555_3 32/32，
    回读 0 issues、83 键里正好那 6 项开着；跑完三户清空。

  **六、一个差点误判的坑**

  曾判定「permalinkVideoId 只认纯路径、videoIdAlt 全空、降级链从未生效」，准备改正则。
  实际是 harness 的错：.tmp/prodrun.mjs 喂给 buildPlan 的是 38 列子集，里面没有 Permalink 列。
  换成真实整表后，同一个产品代码立刻 60/60。
  教训：判定产品代码有缺陷之前，先核对 harness 喂进去的输入是否完整。

  **七、还没做的**

  - B555-2 无解（43 个号全读不到、没有 Permalink 列），现有 Graph 能力下只能如实报没建。
    要对齐手动导入得从商用素材库按文件名取视频，而这条 Graph 不给，只有 MAIN world 拦页面请求
    （06/folder-hook.js 已有骨架）。
  - Video Retargeting / Use Page as Actor / Brand Safety 三列在 Graph 上没有落点。
  - w2 / w3 / b555_3 没有文件名列，「按什么找素材库文件」还没答案。
  - Degrees of Freedom Type（USER_ENROLLED_AUTOFLOW）提交了但回读不出现，作用未知。


- 2.7.32 · 两处真 bug（codex 复核第 1/2 条）+ 「多语言建不成」的真因反转（2026-11-28）：

  **一、反转：多语言这条路一直是好的**
  2.7.30/2.7.31 我判定「多语言建不成」，依据是我手搭的 spec 打真接口。
  用**产品自己的** `multiCreative` 切出来原样跑，同一个户、同一个可读视频号：

  ```
  act_900000000000003 · 视频 2900000000002816（本 app 读得到）
    → 200 OK · 创意 1900000000000051
  ```

  之前那三个错号全是我手搭 spec 造成的：
  | 报错 | 真因 |
  |---|---|
  | `2715 Segment Asset Customization API has been deprecated from v22 and onwards` | 我多加了 `asset_customization_rules` 的 geo 定制；v18~v24 全报，与版本无关 |
  | `1885374 Invalid parameter` | 我把 `ad_formats` / `additional_data` / `call_to_action_types` 删了；这些是必需的 |
  | `(#100) Unexpected key "adlabels" on param asset_feed_spec` | 我把 `adlabels` 放错了层 |

  真因一句话：**1487194 = 视频号当前 app 读不到 + 走多语言；1885395 = 视频号不在该户视频库。
  都跟户、API 版本、语种、封面无关。** 产品代码这一段本来就是对的。

  九张表里只有 w3 那 45 个视频号全可读，因为它们属于 `1900000000000037`（Derbwbw），
  在 `me/accounts` 的 7 个主页里；其余八张的视频属于别的主体，本令牌读不到。

  **二、修 codex 第 1 条：聚合错误把原始 detail 吞了**
  降级链试完全部档位后抛的是「创意试了 N 种写法都被拒」这句聚合话，
  `detail` 没带出来。外层 `videoDenied` / `needsIgAccount` / `isBadInstagram` / `isCoverMissing`
  全靠 `detail.error_subcode` 认原因 —— 所以 2013004（视频无效）被当成普通失败，
  面板显示「跳过 0 条」而不是「N 个视频 Meta 不让用」。

  ```js
  const detailList = [];                 // 每一档被拒时的原始 detail
  ...
  detailList.push((e && e.detail) || null);
  ...
  const err = new Error('创意试了 ' + notes.length + ' 种写法都被拒：' + notes.join(' ｜ '));
  err.code = 'API_ERROR';
  for (let bi = detailList.length - 1; bi >= 0; bi--) {
    if (detailList[bi]) { err.detail = detailList[bi]; break; }   // 倒着找第一个非空
  }
  throw err;
  ```

  倒着找而不是取最后一个：末档可能只回一句纯文本、不带结构化字段，
  那时要退回到前面那个有 `error_subcode` 的。

  **三、修 codex 第 2 条：`hintFor` 的 1487194 被 `/video/i` 遮蔽**
  `"Permissions error"` 命中专用分支没问题，`"Permissions error for video"` 会先命中
  泛化的 `/video/i` 分支，落到「视频来自源户：先在目标户上传或共享同一条视频」——
  指向一个不对的出路。把 `/video/i` 挪到 1487194 之后。
  新顺序：`1885395` → `1487194` → `/video/i` → `/permission|OAuth|ads_management/`。

  顺带把 1885395 的文案也改了：不再劝人「改成单语言」（2.7.31 用户已定不许退单语言）。

  **四、测试**
  | 脚本 | 变化 |
  |---|---|
  | `tools/verify-m06-creative-attempts.mjs` | 98 → **111 项**，新增 `[18]` 一组：18a 带最后一档 detail / 18b 末档没 detail 退回前一个 / 18c 一个都没有就不硬造 / 三条源码守护 |
  | `tools/verify-m06-reject.mjs` | 97 → **101 项**，新增 `[4]` 四条：1487194 排在 `/video/i` 之前 / 说清是「app 读不到视频号」而不是户的问题 / 不再劝人改单语言 / 1885395 也不再劝 |

  变异验证（真红）：
  - 删掉 `for (let bi = ...)` 那段 → `[18]` 红 5 项
  - 把 1487194 分支挪回 `/video/i` 之后 → `[4]` 红 3 项

  复跑：`verify-m06-creative-attempts` 111 项、`verify-m06-reject` 101 项、
  `verify-m06-runtime` 286 项、`verify-m06-plan` 全过、`verify-m06-creative` 90 项、
  `verify-m06-rebuild-one` 103 项，全过。

  **五、还没做**
  - 用户 m18441「我用你做的插件导入的」仍缺数据对应物：那三个户里 0 条 `asset_feed_spec` 创意，
    唯一有多语言的地方是 `act_900000000000003` 里 34 条手动批量导入的（视频号是导入时新建的）。
  - `act_900000000000006` 里 45 条 `WITH_ISSUES` + 2013004 的广告还在，等用户定要不要删。
  - `Degrees of Freedom Type = USER_ENROLLED_AUTOFLOW` 仍未读（十张表全有值）。

- 2.7.33 · 导入上户重做：把「手动导入能成的」搬进代码（2026-11-28）：
  用户原话：「全能工作台插件的导入上户功能让 codex 重新设计，你来执行。现在这版本问题太多了。
  要求这五份表都能成功导入到户。**并且我文件正常手动导入户是啥样，这个插件导入就得是啥样。**
  有些账户公用一个商用素材库，有些没有。但是我尝试过，没有同一个商用素材库一样就可以手动导入
  到户里面。」——不是修 bug，是推翻原来的判据重做。详细证据见
  `docs/20261128-2.7.33-导入上户重做.md`。

  **一、五条判据全错，逐条被真机打翻**
  | 原来的判断 | 真机事实 |
  |---|---|
  | 视频号读不到（`GET 100/33`）就建不出来 | b555-1/b555-2 的 73 个视频一个都读不到，五张表全建成 |
  | 户没有 `promote_pages` 就投不了 | 两个空 `promote_pages` 的户照样建出创意和广告，全 200 |
  | 目标户没像素时把 Sales 降成 Traffic 先建出来 | 那是把转化广告改成点击广告；真正该做的是报缺 |
  | 视频是门槛 | **封面才是门槛**：缺 `image_hash` → `100/1443226`，与视频无关 |
  | 户的素材库不共享就没戏 | image hash 就是图片内容的 md5，跨户通用 |

  **二、`06/plan.js`：`dropPixel` 全线删除**
  旧行为：目标户没像素 → `OFFSITE_CONVERSIONS` 改 `LINK_CLICKS`、系列改 `OUTCOME_TRAFFIC`、
  清 `pixelId`、丢归因窗口，然后「成功」建出一批和表里不是一回事的广告。
  真机事实：像素不在目标户时 Meta 回 `code 200 · subcode 1815045`，
  唯一出路是「换成本户自己的像素」或「先授权」，两条都得用户表态。
  四处引用点（系列 objective / 组 `pixelId` / `attributionSpec` / 像素回填）全部改成照表原样。

  **三、`06/content.js`：降级链只留能救命的**
  删掉两档（连同 `dropKeys` / `pruneLabels`）：「再去掉副标题与显示链接」「只留视频、正文和链接」。
  删的理由不是不好看，是**真机证明它们救不了任何真实失败** —— 能过的原样也能过，
  真过不去的删了也一样过不去，只是把残缺的广告建出来。
  新链条：`原样` → `封面改用目标户图片` → `语言位视频统一改引主视频/备用视频`（新增）→ `去掉 Instagram 绑定`。

  ```js
  function withVideoPick(body, videoId)  // videos[].video_id 全改成 want，
                                         // delete thumbnail_hash / thumbnail_url（换了视频封面就失效）
  function videoIdsOf(ad)                // 广告级 videoId + 各 languages[].videoId，按出现顺序去重
  ```

  第 3 档只针对 w2 那种「主语言位可读、副语言位全 `100/33`」的表：
  副位号读不到时多语言必撞 `1885395`，两位都指主视频后三户全 200。
  **只在 Meta 真拒之后才试，且必须标 degraded** —— 副语言位受众会看到主语言位的视频。
  尾部原注释保留：「没有退回单语言那一档，不许加回来。」

  **四、`06/content.js`：裸 md5 放行 + 一处被放大的老 bug**
  真机测过：把裸 md5 直接当 `video_data.image_hash` 发给从没见过这张图的户，Meta 照样认，创意 200。
  `Image Hash` 前缀的 `<源户act>:` 只是「去哪儿捞图」的线索，不是 hash 的组成部分。

  ```js
  // resolveVideoThumbnail 里
  const fb = String((fallbackHash && fallbackHash.hash)
    || (typeof fallbackHash === 'string' ? fallbackHash : '') || '').trim();
  ```

  改前是 `String((fallbackHash && fallbackHash.hash) || fallbackHash || '')` ——
  传进来的是 `{hash, owner}`，`hash` 空串时 `String()` 会把**对象本身**变成 `"[object Object]"`，
  一个非空假 hash。以前只是白查一次就走到别处，被我新加的「裸 md5 放行」分支放大成真的当 hash 交上去。

  **五、`06/popup.js`：不替你换主页、不替你换像素**
  | 旧行为 | 新行为 |
  |---|---|
  | 主页不在清单 → 静默换第一个（`batchQuiet` 下 `confirmAsk` 恒 true） | 只 toast 提示，值不动 |
  | 像素不在本户 → 问一句，同意就换 | 直接报错 + 列出本户能用的像素 + 两种改法 |
  | 一个像素都没有 → 问「要不要降成链接点击」 | 报错说清两条出路，不降 |
  | `splitIssues` 用中文正则判 hard/soft | 四档结构化 `block / warn / deferred / unknown` |

  新增像素下拉（`#pixelSel` / `#pixelRefresh` / `#pixelHint`），和主页那组同款，
  选完只填 ID 不自动重建 —— 像素关乎归因。
  面板四块：**会建不出来** / **和表里不一致** / **建到那一步才知道** / **没查成**。
  「素材库里没直接列出」归到「建到那一步才知道」，真机已证素材库不共享也能建。

  **六、测试**
  | 脚本 | 变化 |
  |---|---|
  | `verify-m06-plan.mjs` | dropPixel 删除后的全部分支 |
  | `verify-m06-creative-attempts.mjs` | 新降级链 111 项 |
  | `verify-m06-creative.mjs` | 87 项，`[3]` 改成「那两档已经不存在」 |
  | `verify-m06-explain.mjs` | 69 项，四档口径 + 老形状兜底（新增 `normGroups`） |
  | `verify-m06-bind.mjs` | 107 项，补 `pixelSel`/`pixelRefresh`/`pixelHint` + 三条新断言 |
  | `verify-m06-start-rebuild.mjs` | 105 项，四条旧断言按新口径重写 |
  | `verify-m06-runtime.mjs` | 286 项，裸 md5 那条断言重写 |
  | `verify-m06-thumbnail.mjs` | 99 项（修 `[object Object]` 后） |
  | `verify-m06-e2e-cover.mjs` | 30 项，`[6]` 改成「任何一档都不许毁 adlabels」 |

  **七、用产品代码本体跑真机**
  `06/content.js` 是纯 IIFE，导不出来。`.tmp/prodrun.mjs` 把**整个 IIFE 原样加载进 node**，
  只替身浏览器那几样（`chrome.storage` / `chrome.runtime` / `location` / `performance`），
  网络层 `self.FBKit.sendBg` 直连真 Graph —— 跑的是插件自己的代码，不是复刻。
  后台的重建协调器（`rebuildClaim` / `rebuildNodeClaim` / `rebuildSave`…）照
  `bg/06.js:1020-1152` 的语义在内存里实现了一份。
  判据：每条广告 `ok:true`、`errors` 空、`complete:true`、`verify.bad === 0`，跑完立即清场回读。

  **八、还没做**
  - 视频本体依然拿不到：`GET /<video>?fields=source` 回 200 但只有 `{"id":...}`；
    `playable_url` / `browser_native_hd_url` 全 400 `nonexisting field`；
    `POST advideos {file_url: <页面视频链接>}` 会 200 建出空壳，但 `status.video_status="error"`，
    用它建创意撞 `100/1487713`。⇒「下载源视频再重传」这条路暂时是死的。
  - 单语言创意无法事后改多语言：带 `asset_feed_spec` 更新回 `{"success":true}`，回读是空的（静默忽略）。
  - 偶发 `100/1487390`（同一条换个户就成，真随机）。这一轮靠重试吸收，产品代码里没有专门的退避。
  - `Degrees of Freedom Type = USER_ENROLLED_AUTOFLOW` 仍未读。
  - 原生 Ads Manager 批量导入接口没抓到。`06/folder-hook.js` 那套 MAIN world 拦 fetch 的先例还在，
    真要复刻「换素材」这个动作，得先把它录下来。


- 2.7.31 · 多语言不许退回单语言 + 1487194 的真因（2026-11-28）：
  用户两句要求：「多语言不准退回单语言」「导入的文件是什么样建完就要是什么样」。

  **一、把「退回单语言」整条链拆了**
  以前多语言创意被拒时，降级链最后一档是「退回单语言」（把 N 个语言位砍成第 1 个）。
  建出来的东西**已经不是表里那条广告**，却照样记「建成」，投放跑起来数据正常，
  事后没人会想到去核对。用户明确要求去掉，连参数一起拆：

  | 位置 | 改动 |
  |---|---|
  | `06/content.js` `creativeAttempts` | 删掉 `add('退回单语言', singleCreative(ad, pageId, langs[0], igId))` 整块，原位留长注释说明「不许再加回来」 |
  | 同上 函数签名 | `function creativeAttempts(body, ad, pageId, langs, igId, allowLangFallback)` → 去掉末参 |
  | `06/content.js` `createCreative` | 同上，末参去掉；`lostLangs`（专门算「丢了几个语言位」的变量）整段删 |
  | `06/popup.html` | `#rbLangFallback` 那个勾选框删掉，换成一句说明 |
  | `06/popup.js` | `const langFallback = ...` 删掉，`opts` 里不再带 `langFallback` |

  `grep -rn "langFallback|退回单语言" 06/` 现在只剩三处注释/文案，没有可执行代码。

  **二、1487194 的真因（推翻我 2.7.30 时的判断）**
  2.7.30 我写的是「这个户不允许把视频放进多语言创意」。用同一个 spec、同一个户
  （`act_900000000000003`）逐项隔离后，结论是：

  ```
  本 app 可见的视频  1900000000000082          → 200 建成
  表里的视频        1900000000000087（读不到） → 400 code 200 · subcode 1487194
  表里的视频        1900000000000048（读不到） → 400 code 200 · subcode 1487194
  乱编一个          999999999999999            → 400 code 100 · subcode 1487390（不是同一个错）
  同一个读不到的视频走**单语言** video_data    → 200 建成（这条路不校验可见性）
  ```

  → **1487194 = 视频号当前 app 读不到，而多语言（`asset_feed_spec.videos`）
  要多读一次视频对象，读不到就报「权限错误」。** 跟户、Graph 版本、语种、年龄、
  优化目标都无关。`hintFor` 里的 1487194 文案已按真因重写（原先把人指向「改成单语言」，
  那是错的建议）。

  **三、形态这条线（用户 m18031）——本轮只查清、未改**
  当前 `bodiesFor()` 判多语言靠 `langs.length > 1`，不读表里声明的
  `Dynamic Creative Ad Format`。十张实测表里：

  | 表 | Dynamic Creative Ad Format | 语言位 | 实际走 |
  |---|---|---|---|
  | a / b1 / b2n / b2 | 无此列 | 0 | 单语言（隐式位） |
  | b3 / w3 | `Single Video` | 2 | **多语言**（靠 langs.length） |
  | ml | `Single Video` | 10 | 多语言 |
  | bt | 无此列 | 0 | 目录（Product Set ID） |
  | s5 / tz | 无此列 | 0 | 单语言（隐式位） |

  `Dynamic Creative Ad Format` 全表唯一取值就是 `Single Video`（85 行），
  它描述的是 Meta 那边的「动态创意形态」，不等于「这条广告有几个语言位」——
  所以**不能拿它决定单/多语言**。真正决定形态的仍是：目录 > 帖子 > 视频 > 图片，
  多语言由语言位列的个数决定。这条结论记在这里，免得下次又想去读那一列。

  **四、测试**
  - `tools/verify-m06-creative-attempts.mjs` 96 → **98 项**：`[3]` 从「退回单语言要说清丢了几个语言位」
    改成守门人（多语言两档全被拒时抛的就是最后一个错、`note` 里不许出现「原本 N 个语言位」）；
    `[14]` 两条守护换成「降级链里没有这一档」「不再收 allowLangFallback」。
    **踩坑**：第一版写成 `!/原本 \d+ 个语言位/.test(b.lastNote)`，但 `boot()` 根本不返回 `note`
    → 永远 `undefined` → 永远真，是假绿。改成守 `SRC.indexOf('lostLangs') < 0`。
  - `tools/verify-m06-creative.mjs` 89 → **90 项**：`[6]` 两条「勾了开关就加这一档 / 默认不加」
    改成三条守门人（两语言位没有、三语言位没有、硬塞第六个参数 `true` 也加不出来）。
  - `tools/verify-m06-rebuild-one.mjs` **103 项**：`[1]` 把「多语言回退开关传下去了」改成
    「`opts` 里不再有这个键」。
  - `tools/verify-m06-runtime.mjs` **286 项**（1487194 文案改动没破断言）。
  - **全量 184 个脚本：`TOTAL_FAIL=0`**（第一遍红 3 个，全是测试还在用旧口径）。

  **五、还没做**
  - `Degrees of Freedom Type = USER_ENROLLED_AUTOFLOW` 仍未读（十张表全有值）
  - `URL Tags` / `Publisher Platforms` 只在 tz 表有这一列且全空，暂时不动
  - `Ad Set Spend Limit`（`daily_spend_cap`）、`user_os`、`threads_positions` 仍未发

- 2.7.30 · 表里的 IG 号这个户不认（2026-11-28）：
  B555-3 导入失败，报 `(#100) Param instagram_actor_id must be a valid Instagram account id`。
  **不是回退**——2.7.29 我刚把「表里的 Instagram 身份」接进产品，这是那条新逻辑第一次真跑。

  **根因：「读得到」和「挂得上」是两件事**
  ```
  GET 17841432781286864?fields=id                       -> 200
  GET act_900000000000003/instagram_accounts           -> {"data":[]}
  POST adcreatives 带 instagram_actor_id=17841432781286864 -> 400 code 100（没有 subcode）
  POST 同一个创意，不带 instagram_actor_id                  -> 200
  ```
  三个户（`1900000000000016` / `1900000000000021` / `1900000000000031`）的
  `instagram_accounts` 全是空数组，两张表里的号一个都用不上。
  这条 400 **没有 `error_subcode`**，所以只认 1772103 的 `needsIgAccount()` 从网眼漏过去。

  **四处修**
  1. `accountInstagram(act, runId)` 先问 `/act_X/instagram_accounts`（失败返回 `null` 且不缓存）；
     组层只把「这户真认的号」算进 `anyIg` —— 挂不上的号不许让版位带上 instagram。
  2. 广告级先裁一遍：不在清单里 → 按「不挂 IG」建 + 一条 warning 说清「广告照建，只是不以那个 IG 身份展示」。
  3. `createCreative` 的 catch 加 `isBadInstagram` 分支，直接跳到「去掉 Instagram 绑定」那一档。
     真机验过必须跳：`[原样]` 400 → `[再去掉副标题与显示链接]` 400 → `[去掉 Instagram 绑定]` 200。
  4. 多语言内联路径（走 `POST /ads` 内联，不进 `createCreative`）单独接住：
     去掉内联 body 里的 `instagram_actor_id`，**用同一个 `nodeKey`** 重发一次；
     换 key 会把 id 记到存档另一格，续建就查不到这一条。

  **测试**：`verify-m06-runtime` 259 → **284**（`[9dj]` 一整组）；`verify-m06-creative-attempts` 90 → **96**（`[2b]` 两段真跑）。
  变异两条真红。全量 184 个脚本 **TOTAL_FAIL=0**。

  **说清楚的边界**：多语言那条路的真机验证做不了——探针系列建不出广告
  （单语言 `sub=2061015`、多语言 `Permissions error sub=1487194「访问目标不可见」`，换户一样）。
  所以这处只能靠 `[9d]` 源码守护 + `[2b]` 夹具断言，不能算真机验过。

  详见 `docs/20261128-2.7.30-表里的IG号挂不上.md`。

- 2.7.29 · 按你定的五个口径把剩下五条修完（2026-11-27）：
  你说「1，A 2，A 3，要和目标户当地时间一致。4.拆开  5A.按照你的顺序来吧」，
  于是按 **IG → 竞价 → 日期 → ISO → 封面** 的顺序做。之前 12 条里未修的 5 条，这版全落。

  **① 表里的 Instagram 身份从来没被读过（口径 A：照表挂）**
  `06/plan.js` 一次都没读过 `Instagram Account ID` / `Instagram Account ID (New)` 这两列。
  创意挂不挂 IG，完全由「这个主页自己绑了哪个 IG」现查决定（`pageInstagram()`）。
  表里那两列在五张表里都有值（`2900000000006151` / `17841449569326273` / `29020438417567793` …），
  却一条都没进过计划。
  现在 `06/plan.js` 解出 `ad.igId`（`(New)` 优先，`stripId` 正好剥掉 `x:`），
  `06/content.js` 广告级优先用它，空的才回落 `pageInstagram()`。
  **注意一个我没有验证过的地方**：表里的 IG 不一定绑在这条广告的主页上，Meta 可能回 1772103；
  降级链里「去掉 Instagram 绑定」那一档兜住，但真撞上会多跑一档。
  另外我还要更正一句自己上一轮说错的话：我说过「你手建广告都挂了 IG」——真机查了三个户各 100 条创意，
  **挂 IG 的是 0 条**，那三个户一个 IG 业务账户都没绑。这条改动的理由是「表里有值但产品不读」，不是「照抄手建」。

  **② ABO 下各组的竞价策略被压成系列首行（口径 A：逐组发）**
  `06/plan.js` 组层写的是 `bidStrategy: camp.bidStrategy`，全系列用第一行的策略；
  缺额度时的降级也是整系列一刀切。可发送端 `06/content.js` 本来就支持逐组
  （`if (!cbo) sBody.bid_strategy = set.bidStrategy || …`），一直是「计划没给」而不是「发不了」。
  现在 ABO 逐组读 `Ad Set Bid Strategy`、逐组核额度，缺参数的只废那一组，警告按原因分组；
  CBO 时仍只发系列级（组级本来就被忽略）。
  Min ROAS 还多一道核：`optimizationGoal` 不是 `VALUE` / `ADVERTISER_SILOED_VALUE` 时直接降级，
  不再把必被拒的组合发出去。
  **真实表取证**：八张表里「组间策略不同」「组间金额不同」都是 **0 例**，所以这条目前一次都没在真表上发生过，属防未来。

  **③ 日期填错分两种，处理不一样（口径：拆开）**
  表里 `02/30/2027` 这种日期，`new Date(2026,1,30)` 会自动进位成 3 月 2 日——
  以前就这么静悄悄建成 3 月 2 日上线，而 `bad-timeZ` 这种直接被丢成空串、连警告都没有。
  现在 `06/plan.js` 新增 `timeStateOf(raw)` 分四档：
  - `empty` 没填 → 正常，不排期
  - `impossible` 日期根本不存在（2 月 30 日、13 月、25 点、61 秒）→ **这一组不建**，并把原因写进计划
  - `garbage` 一眼不是时间 → 当没填，但要报出来
  - `ok` 正常
  判定是**逐项核对**（`mo`/`da`/当月天数/时/分/秒），不是拿 `Date` 回读——回读永远"合法"，
  因为进位已经发生了。`isoTime` 里也补了一道。`06/content.js` 建组前看到 `set.skip` 直接跳过并记一条。

  **④ 排期一律按目标户当地时间（口径：和户当地时间一致）**
  `isoTimeIn()` 原来只认 `M/D/YYYY`，ISO 写法掉进 `Date.parse`（本机时区），
  于是同一个时间两种写法差 11 小时。现在 ISO 也按「目标户当地时间 → UTC」换算，
  两种写法结果完全一致（`12/10/2026 8:00:00 am`、`2026-12-10 08:00:00`、`2026-12-10T08:00:00`
  在 UTC-3 的户上都得到 `2026-12-10T11:00:00.000Z`）。
  顺带把「拿不到账户时区就拿本机时区顶上」这条退路删了：现在拿不到就**不发排期并报出来**，
  因为按本机时区发出去，等于悄悄改了你的上线时间。
  **真实表取证**：八张表的排期全是 `M/D/YYYY h:mm:ss am/pm`，一张 ISO 都没有，同样是防未来。

  **⑤ 同一视频挂不同封面，后建的会顶掉先建的（口径 A：各行政各的）**
  封面缓存原来只有「户 + 视频」一维，一个视频解析出一张图，全系列共用。
  表里同一个视频在不同行写了不同 `Video Thumbnail URL` 时，第二行会静默套用第一张。
  现在分三层键：
  - `videoKey(act, vid)` = `户|视频` —— 探活缓存、封面代数、清缓存用它（视频本体只有一个）
  - `hashKey(act, vid, url)` = `户|视频|地址` —— 封面 hash 按地址分格
  - `thumbKey(act, vid, url)` = 在途请求也按地址分（一个慢下载不拖住另一个）
  取封面时 `thumbHashFor(ad, vid, url)` **写了地址就只认那一格**：那一格没解析出来就是空，
  不许拿别的地址的图顶上——顶上去了没人报错，只是图错了。
  表里**没填**地址的那一行，才借用这个视频已经解析过的封面（`anyHashCache`）。
  **真实表取证**：w3 的 45 个视频、b2n 的 43 个视频，一例都没有同视频多封面，同样是防未来。

  **顺带修的一处（补测试时才露出来）**
  `thumbErrorFor` 写了地址之后还会往下掉到默认格：于是「b 那张下载挂了」会被报成 a 那张的错。
  只报错不出人命，但排查时会被指到另一张图上。现在跟 `thumbHashFor` 同一个规矩。

  **测试**
  - `tools/verify-m06-thumbnail.mjs` 78 → **99 项**：`[5b]` 口径反转（两个地址各拿各的 hash、各传一次）、
    `[5c]` 改成同一地址并发只传一次、新增 `[5e]`（没填地址借同视频的封面）、
    `[7]`/`[7d]` 格名带地址、`[7c]` 加 `videoKey` 与两条源码守护、
    新增 `[7e]` 十一条专测 `thumbHashFor` / `thumbErrorFor` 的取格规则。
  - `tools/verify-m06-plan.mjs`：新增 `[1c]` IG 八条 + `timeStateOf` 真跑十二条。
  - `tools/verify-m06-creative.mjs` 82 → **89 项**：新增 `[14]` 七条（创意里真带 `instagram_actor_id`）。
  - `tools/verify-m06-runtime.mjs` 259 项：`[9c]` 换成五条，其中两条真跑 `isoTimeIn`。
  - **变异验证（全真红）**：`igId: ''` → 5 红；删 `delete s.instagram_actor_id` → 3 红；
    `const cell = vid`（退回按视频合并）→ 3 红；空地址也不判（谁都借）→ 3 红；
    取封面格写了地址还回落 → 1 红；报错格写了地址还回落 → 1 红；
    删 `chk2` 进位防护 → 1 红。
  - 全量 184 个脚本 **失败 0**。

  **顺带修的六处测试漂移**（都是产品改对了、测试还在用旧口径）：
  | 脚本 | 症状 | 为什么 |
  |---|---|---|
  | `tools/verify-m06-e2e-cover.mjs` | `has('if (store && store[vid]) {')` 找不到 | 封面格名带地址了，键从 `vid` 变 `cell` |
  | `tools/verify-m06-pages-billing.mjs` | 守 `let adIg = adPage && …` 那一行找不到 | 改成先看表里的 IG，回落那段仍在，判据改成「回落里还带着 `adPage === set.pageId` 这个闸」 |
  | `tools/verify-m06-plan-fields.mjs` | `CN_ALIAS is not defined` → 修完又报 `timeStateOf is not defined` | 中文别名表是**数组**，切片器只认 `var X = {`；`isoTime` 2.7.29 起还会问 `timeStateOf` |
  | `tools/verify-m06-plan-helpers.mjs` | 同上 `CN_ALIAS is not defined` | 同上，只是它用正则抠常量 |
  | `tools/verify-m06-pool.mjs` | 续建用例只跑到 1 个系列就结束 | 2.7.28 起 `planHash` 里含 `liveChildren`，夹具还按老算盘造指纹 → 永远判「不是同一份计划」 |
  | `tools/verify-m06-creative.mjs` | `[2] 有目标户 hash 就加这一档` 挂了 | 夹具写的是裸 `100` 格，真实形状是 `100|地址` |
  | `tools/verify-task2-state.mjs` | 三条 | `callBilling` 早就不在这一层设 `abortFlag` 了（改上层核账单页决定），另两条是夹具缺 `settleAccount` 桩、60 秒 `Promise.race` 没人推时间 |

  `verify-task2-state.mjs` 那条特别记一笔：它之前「通过」是靠夹具缺 `classList` 抛异常、`finally` 提前中断凑出来的，
  一补桩就露馅。这种**靠异常凑出来的绿**比红更危险。

- 2.7.28 · codex 审查后的七条修复（2026-11-27）：
  用户说「让codex验一遍上户模块的功能」，然后「和codex一起优化」。
  codex 报了 12 条，我逐条核实（其中一条我上一轮判错了，见下），
  这版修 7 条，剩下 5 条要你定口径。

  **最危险的一条：勾「建完把系列也开启」，会把表里写着暂停的组和广告一起开**
  `06/content.js` 的发布段把 `[系列] + 全部组 + 全部成功广告` 一起丢给
  `activate()`，而 `activate()` 只会发 `{status: 'ACTIVE'}`，**不看这个对象原本该是什么状态**。
  2.7.26 刚做完「三层状态按表复原」，这一发就把它全盖掉了：
  表里 `Ad Status = PAUSED` 的广告，建出来是暂停，勾一下就变投放中，而面板照样报「重建完成」。
  正常操作就能稳定触发，没有报错、没有提示。
  现在发布列表**只放系列 ID**；历史存档里已经开过的组/广告 id 保留不删
  （`prior.filter(x => x.ok || ids.indexOf(x.id) < 0)`），续建时不会把上一轮的记录清空。

  **一处抛错就提前释放系列执行权，在途创建的对象落不了盘**
  `mapLimit` 原来是 `await Promise.all(workers)` 裸奔：一个 worker 抛错，
  `trackedRebuildCampaign` 的 `finally` 立刻 `activeRebuilds.delete(localKey)`，
  而此时另一条广告的 POST 还在路上。它回来时执行权已经没了，
  后台 `rebuildNodeSave` 拒收 → 对象在 Meta 里真实存在，存档里却是 `inflight`，
  下次续建会照着「没建过」再建一条。
  codex 用内存夹具复现了两种布局（同组内、跨组），改前 `slowIdSaved=null`，改后 `"slow-id"`。
  现在 `mapLimit` 收集所有 worker 的异常，等全部 settle 后再 `throw errors[0]`。
  **没有改成吞异常**——`buildOneAd` 靠异常抛出去做分类（denied / RESULT_UNKNOWN），吞了会静默错。

  **验货失败变成「零问题」，甚至抹掉前一批已发现的硬错**
  `verifyBuiltAds` 的 catch 把累计结果整个换成 `{checked:0, bad:0}`：
  「第一批 50 条里发现 1 条 2013004、第二批请求失败」→ 报「零问题」。
  而且从不核对返回的 id 是否覆盖了请求的 id，漏回一条也照样 `complete=true`。
  现在：保留已累计的 `codes`/`items`/`seen`，只追加 `note` 与 `partial`；
  按 `chnk.indexOf(id) >= 0 && !seenIds.has(id)` 精确计数（重复行、无关行抵不掉漏回）；
  `missing` 如实记，`out.complete` 加 `!(out.verify && out.verify.partial)`。

  **广告写入超时后，回查第一步就抛 ReferenceError**
  `const adBody` 声明在 `try` 内，`catch (e3)` 里读 `adBody.status` ——
  超时回查一次都发不出去，那条广告永远停在「不知道建没建成」。
  现在状态先存进 try 外的 `adStatusSent`，catch 读它。
  **这条我上一轮判错过**：上次我用错的嵌套结构写复刻脚本，得出「能读到」；
  按真实结构重写后是 `ReferenceError: adBody is not defined`。codex 是对的。

  **批量把「没建完」记成成功，还删存档**
  `startRebuild0()` 收尾无论 `saved.finished` 真假都返回空 `fatal`；
  还有一堆守卫是裸 `return;`（undefined）。批量层只查 `r.fatal`，
  于是「这一轮跑完但存档里还有系列没建完」和「根本没开始建」都被记成 `ok:true`，
  接着 `remove('m06.rebuild')` —— 用户想续建也接不上。
  现在收尾把 `complete: !!saved.finished` 一起带回去，批量层判 `!r || r.fatal || !r.complete`。

  **续建指纹不含 `liveChildren`，两半套状态拼成一个系列**
  `planHash` 只含 `campaigns` + `multiAdvertiser`。于是「先不勾建了一半 → 勾上再点重建」
  被判成同一份计划、走续建：已 ACTIVE 的那半套留着，新补的是 PAUSED 的另一半，
  最后 `saved.finished` 还是 true，面板报「重建完成」。
  现在 `liveChildren` 进指纹。`active` 故意不进——它只影响「建完之后有没有开启」，
  已建对象的身份不变，走的是补发布那条路。

  **多主页的表按界面指引留空，却被整批拦住**
  界面上写着「表里有多个主页，留空＝按每行的来」，`06/popup.js` 的导入逻辑也主动清空了
  `#pageId`，但提交守卫只盯输入框。现在判据改成逐行看：
  完整帖子（`postId` 里有 `_`，即 `object_story_id` 是 `<主页>_<帖子>`）自带归属；
  其余（视频/图片/目录/只有半截 Story ID 的帖子）要求本行自己的 `Link Object ID`（`a.pageId`）。
  **改这条时我差点走到另一个反面**：一开始写成「`kind === 'post'` 就免守卫」，
  被已有用例 `[5b2]`（只有 Story ID、拼不出主页号）当场抓住——那种行 `object_story_id` 是半截，
  Meta 认不出是谁的帖子，仍然得让人把主页填对。

  **测试**
  `verify-m06-runtime` 246 → **256 项**（回读没验全的一组，四条真跑 + 一条源码守护）；
  `verify-m06-batch` 76 → **84 项**（裸 return / complete:false 两组真跑 + 四条源码守护）；
  `verify-m06-recovery` 24 项、`verify-m06-tracked` 53 项、`verify-m06-resume` 34 项、
  `verify-m06-plan`、`verify-m06-start-rebuild` 99 项，各自按新口径归位。
  **变异真红**：`mapLimit` 退回裸 `Promise.all` / catch 抹掉累计 / `missing` 写死 0 /
  `complete` 不看 partial / 批量退回只判 `fatal` / 发布列表加回组和广告 / `planHash` 去掉 `liveChildren`
  / `kind === 'post'` 就免主页守卫 —— 每一条都有对应用例当场变红。
  全量 184 个脚本 **失败 0**。

  **顺带修的三处夹具漂移**（都是 2.7.25 之后测试没跟上产品，不是产品坏了）
  - `verify-m06-recovery`：夹具不认识「建完回读」这个新请求，回读落到 graph 桩上拿到
    `{id:…}` 非数组 → 「一条都没验到」→ `complete` 变假。补了 `verifyRead` 桩。
  - `verify-m06-resume`：`__failActive` 原来是打 `s-A`（组），现在发布只开系列，改成 `c-A`；
    发布顺序断言从 `c-A,s-A,a-A,c-B,s-B,a-B` 改成 `c-A,c-B`。
  - `verify-m06-plan`：回查断言的锚点 `adBody.status` 已改成 `adStatusSent`。

  **没修的 5 条**（改法不止一种，要你定口径才动）
  竞价策略逐组 / ISO 排期绕时区 / 非法日期自动进位 /
  IG 身份列（`Instagram Account ID` 与 `(New)` 一次都没读）/ 同视频多封面。

- 2.7.27 · 预检并发 + 时区缓存 + 封面并发（2026-11-27）：
  用户说「B555-1 这也建得太慢了吧」。测下来**慢不在建，在等**——
  三处纯粹排队的浪费，一处也没碰建对象的逻辑。

  **一、素材预检从串行改成 6 路并发**
  `06/content.js` 的预检原来是 `for (const ad of probe) { … await resolveVideo(…) }`，
  一条一条等。实测（真令牌，`act_900000000000006`，B555-1 前 20 条广告）：

  | | 20 条探活 |
  |---|---|
  | 串行 | **25.2 秒** |
  | 限 6 并发 | **5.2 秒** |

  那批表的 30 个视频号一个都读不到，每条广告要发「主列 2 次（中间 `sleep(300)`）
  + Permalink 那枚 1 次」= 3 趟 HTTP，串行等于把 60 趟请求排成一列走。
  预检又是**每个系列各跑一轮**（10 个系列 = 10 轮），光这一段就四分钟——
  用户看到的「60 秒没动静」一大半出在这里。
  改 `await mapLimit(probe, 6, async function (ad) { … })`，并发数与建广告那层的
  `flight` 上限对齐；`resolveVideo` 只改自己那条广告（`swapVideoId`），彼此不共享状态。

  **二、户时区本轮只查一次**
  `rebuildCampaign` 每个系列都 `await api('act_' + act, { qs: { fields: 'timezone_offset_hours_utc' } })`，
  实测 386ms 一次，10 个系列问同一件事 = 3.9 秒纯浪费。加 `tzCache`（键 `act|runId`），
  **只缓存查成功的结果**——查失败还留给下一个系列再试，把一次网络抖记成「这个户没有时区」才是真错。

  **三、封面解析 2 路 → 4 路**
  `prepareVideoThumbnails` 里 `mapLimit(..., 2, …)`。B555-1 有 30 个视频、10 个系列各要一轮封面，
  2 路等于排 15 波。实测单次下载 293~452KB、上传 500~900ms，4 路是
  「够快又不至于让后台 `imageBytes` 队列堵住」的折中；再往上收益很小，瓶颈在下载本身。

  **顺带修的两处（都是这次改动带出来的，不是产品 bug）**
  - `tools/live-plan.mjs` 的切片锚点 `'              status: childStatus,\n            };'`
    被 2.7.26 改成 `statusOf(ad.status, '', childStatus)` 打断，脚本一启动就抛。
    锚点改钉收尾的 `\n            };`；同时把 `statusOf` 也切出来注入三处 body 构造——
    不然 `cBody` / `adBody` 里一引用就 `ReferenceError: statusOf is not defined`。
  - `tools/verify-coverage.mjs` 的 `SKIP_DIR` 没排除 `.tmp`，而变异体（`mut1.js` 之类）
    正好写在那里，于是「函数总数」从 700 多涨到 1403，看着像仓库突然多了七百个函数。

  **测试**：`tools/verify-m06-runtime.mjs` 240 → **245 项**，新增五条提速守护
  （预检 6 路 / 预检不再逐条 await / 时区本轮一次 / 时区只缓存成功 / 封面 4 路）；
  两条老守护从 `for` 体语法改成回调语法（`break` → `return`），守的还是同一件事。
  `tools/verify-m06-thumbnail.mjs` 77 → **78 项**（并发上限钉 4 路，另加一条「放开到 8 路就红」）。
  变异四条全真红：预检改回 1 路 / 封面改回 2 路 / 时区不判值就缓存 / 预检循环体少了 `rebuildStop`。
  全量 184 个脚本 **失败 0**。

  **真机复验**：`act_900000000000008` 跑 B555-1 的一个系列（6 组 6 条），
  建成 6/6、0 失败，单条 创意 1486~6878ms / 广告 1998~3401ms，收尾清理 19 个对象、回读全 DELETED。

- 2.7.26 · 最大程度复原原表：三层状态 + 显示链接（2026-11-27）：
  用户说「这个导入功能我要他能最大程度的复原广告文件本来的模样」。查下来
  **表里有值、产品一个字都没读**的列不止一两列，但真正影响「建出来是不是原来那个东西」
  的只有两类：状态三层，和显示链接。

  **一、三层状态（`Campaign Status` / `Ad Set Run Status` / `Ad Status`）以前一列没读**
  七张表全都有这三列，值都是 `PAUSED` / `ACTIVE`，产品以前：系列写死 `PAUSED`、
  组和广告只看面板 `#rbLive`。于是「表里写着 ACTIVE 的组和广告」建出来全是暂停——
  这正是「45 条全未投放」的另一半原因（另一半是视频号，见 2.7.25）。

  `06/plan.js` 新增 `adStatusOf(v, dflt)`（认 `active/on/run/enable/投放中/启用` 与
  `paused/off/stop/disable/已暂停`），三处各读各的列，**认不出不静默**——
  `warnOnce('campaignstatus' | 'adsetstatus' | 'adstatus', …)` 把原值讲出来。
  `checkUnsent()` 里那条「系列状态不是 paused/active」的报警删掉（现在真发了）。

  `06/content.js` 新增一个统一裁决：
  ```js
  function statusOf(tableVal, panelVal, fallback) {
    if (tableVal === 'ACTIVE' || tableVal === 'PAUSED') return tableVal;
    if (panelVal) return panelVal;
    return fallback;
  }
  ```
  三处接上：系列 `status: statusOf(camp.status, '', 'PAUSED')`、组
  `statusOf(set.status, opts.liveChildren === false ? 'PAUSED' : '', 'ACTIVE')`、
  广告 `statusOf(ad.status, '', childStatus)`。**第四处最容易漏**：续建回查的
  `want: { kind: 'ad', …, status: childStatus }` 改成 `status: adBody.status`——
  拿组的状态去比，一条按表建 ACTIVE 的广告会被当成「不是我建的那条」丢掉。

  真表验证：`tz` 三层全 ACTIVE；`a/bt/s5/b2n/ml/w3` 系列 PAUSED、组与广告 ACTIVE。

  **二、显示链接（`video_data` 只认 `link_description`）**
  用户在 Meta 后台抓到「显示链接」是空的。逐个试出来的事实：
  `caption`（100/1443050 不支持）、`link_caption`、`caption_url`、`display_link` 全被拒，
  `call_to_action.value.display_url` 报 `Invalid keys "display_url"`，
  创意顶层 `link_destination_display_url` 收下但不生效。**只有 `link_description` 收，
  且回读原样保留**；裸域名 `netflix.com` 也收，不用补协议。

  两种表各错一边（`Display Link` 与 `Link Description` 得挤同一个字段）：
  | 表 | Display Link | Link Description | 以前的结果 |
  |---|---|---|---|
  | w3 | `netflix.com` | 无此列 | **显示链接整条丢** |
  | b2n / b1 | 链接 | 同值 | 对 |
  | ml | `4399.com` | 一整段拉脱维亚语正文 | **把正文当显示链接发出去** |

  现在 `Display Link` 优先，空时才回落 `Link Description`，且要长得像链接才收
  （≤120 字、无空格、带点）：
  ```js
  const shown = dl || (looksLikeLink ? desc : '');
  if (shown) data.link_description = shown;
  ```
  五种组合都真建过并回读确认（`netflix.com` / `play.google.com/store` / `4399.com` /
  长正文不发 / 两列都空不发），探针创意已全删。

  **三、体检摘要折叠 + 进度三层**（用户：「提示太多太占位置」「进度展示方式优化下」）
  `#planIssuesSum` 一行摘要（有硬问题时红边红点，写「N 处会让这些广告建不出来，
  另有 M 条提醒」），点开才看明细；`#progBlock` 换成 `阶段词 + 百分比 + 进度条 + 一行说明`。

  **四、测试**
  - `tools/verify-m06-runtime.mjs` 229 → **240 项**：新增 `[9gi] 状态三层`（六条纯逻辑 + 四条源码守护）
  - `tools/verify-m06-plan.mjs` 新增 `[1b]`：八条真跑 + 三条直接测 `adStatusOf` + 一条「认不出要告警」
  - `tools/verify-m06-creative.mjs` 70 → **82 项**：新增 `[12]` 七条真跑（五种显示链接组合 + 图片广告仍走 caption）、`[13]` 五条源码守护
  - `tools/verify-m06-explain.mjs` **63 项**（顺手修掉一条假绿：`mkEnv` 的 `$` 只返回 `planIssues`，
    `planIssuesSum` 一律 null → 「明细默认收起」永远是空断言；`mkBox` 扩成 `mkEl()` 补上
    `textContent` / `setAttribute` / `getAttribute`，并新增「已展开时重画保持展开」）
  - 变异全真红：系列写死 PAUSED / 广告不看表 / `statusOf` 认不出当 ACTIVE /
    不读 `Ad Status` / 不读 `Campaign Status` / 显示链接回到只认 Description /
    去掉「像链接」门槛 / 视频分支误写 `caption` / 明细默认展开 / 摘要不标红
  - `verify-coverage.mjs` 281 项、`verify-ext-root.mjs` 12 项，全过

  **五、顺手修掉三处测试漂移 + 一个真 bug**
  - **真 bug：中文表头一条都建不出来**。`06/plan.js` 的 `headerIndex` 只按原始列名建索引，
    所以 `cell(row, idx, 'Ad Name')` 查 `广告名称` 全是空；popup 的 `extractFromTable`
    认得中文（能数出「1 条广告」），但 `buildPlan` 交回 `stats.ads=0`。
    现在加了一层 `CN_ALIAS`：**只在英文键缺失时补**，英文表一个字符都不受影响。
    覆盖 `Campaign Name/ID`、`Ad Set Name/ID`、`Ad Name/ID`、`Account ID`、
    三层状态、`Title/Body/Link/Display Link`、`Video ID`、`Image Hash`、`Age Min/Max`、`Daily Budget`。
    实测「广告 ID（Ad ID）」那张表从 `ads=0` 变成 `ads=1`。
  - `tools/verify-m06.mjs` 三条断言还在按「N 条广告」比，产品早已改成「N 条待重建」
  - `tools/verify-m07-bind-flow.mjs` 夹具没给 `locateRow` 打桩 → 走到那条分支就
    `locateRow is not defined`，看着像产品坏了；另有一条守护串守的是源文件里从来没有的措辞
  - `tools/verify-m07-used-live.mjs` 连不上真机时甩 `ERR_INVALID_URL` 堆栈，改成明说 `SKIP`

  **六、还没读的列（下一步）**
  `Instagram Account ID` / `(New)`（三张表都有值，用户手建广告都挂了 IG）、
  `Degrees of Freedom Type=USER_ENROLLED_AUTOFLOW`（素材增强全关）、
  `Age Range`、`Targeting Relaxation`、`Brand Safety`。

- 2.7.25 · 建完回读验货：「45/45 全部成功」不能再骗人（2026-11-27）：
  用户在 Ads Manager 里抓到 45 条广告全是「未投放」，而面板写着「系列 3/3 · 广告 45/45 ·
  全部成功」。逐条回读真相是 `effective_status=WITH_ISSUES` +
  `issues_info: 广告创意中的视频无效（2013004）` + `error_type=HARD_ERROR`。

  **建请求返回 200 只代表 Meta 收下了，不代表这条广告能跑。** 审核（或素材校验）是事后做的，
  面板把「建出来了」说成「建成」，等于告诉用户「都好了，去开吧」。

  | 现象 | 真实原因 | 是不是 bug |
  |---|---|---|
  | 系列「未投放」 | `cBody.status = 'PAUSED'` 是设计（用户口径：系列暂停、组和广告开启）；没勾「建完把系列也开启」 | 不是 |
  | 广告「未投放」 | 45 条全 `PAUSED/WITH_ISSUES` + 2013004 硬错，因为表的 `Video ID` 列那 43 个号 `GET` 全 100/33 | 是（面板没说） |
  | 两条 toast 自相矛盾：「15 个视频不让用 / 跳过 0 条」 | `out.badVideos` 被两处填：预检「GET 读不到」+ 建广告 `denied` 分支，而面板按「Meta 明确不让用」讲 | 是 |

  **一、`06/content.js` 新增 `verifyBuiltAds(act, out, runId)`**
  建完按 `filtering IN` 每 50 个 id 一批回读 `effective_status` + `issues_info`：
  ```js
  filtering: j([{ field: 'id', operator: 'IN', value: chunk }])
  ```
  `WITH_ISSUES` / `DISAPPROVED` 都算，按 `error_code` 归并（2013004 翻译成「视频本体访问不到，
  不是封面问题」并给出补 Permalink 的出路），写进 `out.verify = { checked, expect, bad, codes, items }`
  并推一条 warning。回读本身失败不抛，只记 `note: '…这一轮建出来的广告有没有问题没验过'`。

  **二、`out.complete` 接上验货**
  ```js
  out.complete = allBuilt && !out.degraded && !(out.verify && out.verify.bad > 0);
  ```
  带硬错就不算「按计划完成」——面板勾着「建完把系列也开启」时，`complete` 为真才会去激活，
  一批跑不了的广告被自动开启比不开启糟得多。

  **三、`badVideos` 语义拆开**
  - 预检段 + `buildOneAd` 的 `denied` 分支 → 改记 `out.unreadableVideos`（「这一步读不到」）
  - 只有 `catch (e1)` 里 `videoDenied(e1)`（建创意被拒、判词 2013004）才填 `out.badVideos`

  **四、`06/popup.js` 各说各的**
  新增两档，硬错排在前面：「建成但 N 条 Meta 标了硬错（跑不了）」+「N 个视频这一步读不到（照建了）」。

  测试：`tools/verify-m06-runtime.mjs` 202 → **229 项**（新增 `[9h]` 建完回读九组真跑 + 两条源码守护）；
  `tools/verify-m06-popup-flows.mjs` 169 → **177 项**（`[16]` 八条）。变异各真红。

- 2.7.24 · 素材增强：九项改十二项，全部在界面上逐项验收过（2026-11-27）：
  2.7.23 那版写完只验证了「API 收下并回读」，**没验证界面亮不亮**。这轮直接在
  `act_900000000000005` 建了三条对照广告，让用户看 Ads Manager 逐项对照，结论：

  | 界面 | key | 图片广告 | 视频广告 |
  |---|---|---|---|
  | 叠加文字 | `add_text_overlay` | 不发（被 Meta 过滤） | 未单独验证 |
  | 视觉润色 | `video_auto_crop` / `video_uncrop` | 不显示 | **开** |
  | 添加音乐 | `music_generation` | 不发 | 未单独验证 |
  | 文案改进 | `text_optimizations` | **开** | **开** |
  | 为广告布局添加详情 | `show_destination_blurbs` | **开** | **开** |
  | 添加动画 | `image_animation` | **开** | — |
  | 相关评论 | `inline_comment` | **开** | **开** |
  | 增强行动号召 | `enhance_cta` | **开** | **开** |
  | 调整亮度和对比度 | `image_brightness_and_contrast` | **开** | — |
  | 添加视频特效 | `video_filtering` | 不显示 | **开** |

  实测结果是 **图片广告 3/6 + 3/3、视频广告 3/3 + 3/3**。
  界面数量随素材类型变，是 Meta 自己按素材适用性过滤（图片广告里视觉润色/视频特效
  根本不进候选），不是我们少发。所以这里照表把十二项全发，不替 Meta 判适用性。

  **3 个新发现的 key**（2.7.23 里没有的）：`add_text_overlay`（叠加文字）、
  `music_generation`（添加音乐）、`image_brightness_and_contrast`（调整亮度和对比度）。
  **2.7.23 把 `add_text_overlay` 和 `image_animation` 判成错误名字，这两个判错了**：
  我用官方文档的定义（`add_text_overlay` = 目录商品叠加层、`image_animation` = 静态图转动画）
  反推界面标签，结果界面那两项**就叫「叠加文字」「添加动画」**，发就亮。
  `profile_card` 确实不该用（界面不读）。`advantage_plus_creative` 从清单里删掉
  （它不是总开关，界面也不单列）。`ads_with_benefits` 留着（网页端标准结构里是开的）。

  **教训**：这套 key 名**不能从官方文档推**。唯一可靠的来源是
  「网页端亲手建的广告」+「在界面上逐项对照」。文档里的官方描述是给
  「这个功能干什么」的，不是给「界面那一栏对应哪个 key」的。

  代码：`06/content.js` 的 `withEnhance` 里 `ENHANCE_KEYS` 十二项，注释里钉住这条教训。
  测试：`verify-m06-runtime.mjs` `[9g]` 200 → **201 项**；反向守卫从「三个名字都不许出现」
  改成只禁 `profile_card`，另加一条「`advantage_plus_creative` 不许当总开关塞进清单」。
  变异验证：删 `add_text_overlay` → 3 项红；删 `image_brightness_and_contrast` → 3 项红。

- 2.7.23 · 素材增强跟着表走（2026-11-27，修正版）：
  「优化广告创意（`Optimized Ad Creative`）」这一列以前**一个字都没发过**。
  Meta 那边默认全关，所以表里写 `Yes` 也是关着的。
  现在三态：`Yes` → 九项全开；`No` → 九项显式关；**没有这一列 → 一个字都不发**
  （沿用 Meta 默认，不替用户做主）。
  两个「一把设」的路都堵死，只能逐个功能写 `enroll_status`：
  - `standard_enhancements: {...}` → `100 / 3858504 已不再支持在创意中加入标准增强字段。请选择设置单个功能`
  - `STANDARD_ENHANCEMENTS_CATALOG: OPT_IN` → 200 但回读里 83 项还是全 `OPT_OUT`（不生效）
  - 逐个功能写 → **200，回读原样保留**
  **第一版把三个 key 猜错了**（`add_text_overlay` / `profile_card` / `image_animation`）：
  它们在 83 个合法 key 里确实存在、写 `OPT_IN` 也 200、**回读也全对，但界面不读它们**。
  > **⚠️ 本条里对 `add_text_overlay` 和 `image_animation` 的判断是错的，已在 2.7.24 推翻**：
  > 界面上那两栏就叫「叠加文字」「添加动画」，发 `OPT_IN` 就亮。只有 `profile_card` 确实不该用。
  > 详见 `docs/20261127-2.7.24-素材增强十二项界面验收.md`。
  真名只能从**网页端亲手建的广告**身上抄——那 60 条的 `creative_features_spec` 只有 10 项，
  于是改成九项：`video_auto_crop`（视频润色）、`text_optimizations`（文案改进）、
  `show_destination_blurbs`（布局详情，**只有网页端样本，官方文档查不到这个映射**）、
  `inline_comment`（相关评论）、`enhance_cta`（增强行动号召）、`video_filtering`（视频特效）、
  `video_uncrop`（视频补边）、`ads_with_benefits`（广告优势）、`advantage_plus_creative`（只开自身）。
  改动：`06/plan.js` 广告对象加 `enhance`（三态）；`06/content.js` 新增 `withEnhance(body, ad)`，
  `creativeBodies` 拆成 `bodiesFor`（只管素材形态）+ `withEnhance`（只管增强），两件事各自能单测。
  **验收边界（写清楚，别再说过头）**：`enroll_status=OPT_IN` 只证明**创意配置里已纳入**，
  **不等于** Ads Manager 那个「(3/3)」会亮。没有公开的 UI 状态字段，只能去界面看。
  当前准确说法是：**九项写入并回读成功，界面映射与开启状态尚未验收。**
  测试：`verify-m06-plan.mjs` 加 `[r]` 14 条；`verify-m06-runtime.mjs` 加 `[9g]`（183 → 200 项），
  内含一条反向守卫：猜错的三个名字一个都不许再出现在源码里。

- 2.7.22 · 加速投放：以前从来没发过，现在按预算模式发对层级（2026-11-27）：
  表里 `Use Accelerated Delivery` 那一列，以前只出现在「这几列没发出去」的提醒里，
  发送端一个字段都没有。现在会真发，但**落点跟预算模式绑死**：
  - **广告系列预算（CBO）** → `campaign.pacing_type = ["no_pacing"]`。
    发到广告组上是 `1885616 当预算是设置在其所属的广告系列中时，不支持使用加速型调控的广告组`。
  - **广告组预算（ABO）** → `adset.pacing_type = ["no_pacing"]`。
  - 两种都只认「竞价上限（`LOWEST_COST_WITH_BID_CAP`）」：
    自动竞价回 `1885018 加速投放不支持自动竞价`，成本上限回
    `2446193 Accelerated Delivery is not compatible with the bid strategy`。
    策略不匹配时不硬发，按标准建并把原因写进 warnings。
  - 加速是**系列级**开关：CBO 下如果同一系列只有部分组写了加速，整个系列不发，也会说明。
  - 踩过的坑：`campaign` 一次读多个字段时，只要其中有一个不存在（比如 `bid_amount`），
    **整个响应里其它字段也会变成 null** —— 看起来像「写了没生效」，其实要一个字段一个字段读。
    实测 `GET <campaignId>?fields=pacing_type` 单独读回的是 `["no_pacing"]`。

- 2.7.21 · 删掉「开始复制」：跨户复制没有公开 API（2026-11-27）：
  面板上那个「开始复制 / 查进度」（02 目标账户）删了，表里有 Ad ID 也走重建。
  - 实测：`POST /act_X/adcopies` 在 v15 / v17 / v18 / v19 / v20 / v21 / v22 **全是**
    `2500 Unknown path components: /adcopies` —— 不是权限问题，这条路径根本没有东西。
  - 真端点是 `POST /{ad_id}/copies`，但它只在同一个户里复制：`target_ad_account_id`、
    `ad_account_id`、`account_id`、`target_account_id`、`destination_ad_account_id`
    五个参数名**全被静默忽略**，复制出来的广告 `account_id` 还是源户，挂在源户原来的系列下。
    返回是同步的 `copied_ad_id`，没有 `copy_id` 可轮询 —— `copyStatus` 那套轮询本来就是空的。
  - Ads Manager 网页端的「复制到其他账户」走内部接口，公开 Graph API 没有对应能力。
    跨户只有一条路：读源户 → 在目标户一样一样建，也就是重建。
  - 改法：`06/popup.html` 删掉「复制完直接发布」开关、「开始复制 / 查进度」两个按钮；
    `06/popup.js` 删 `startCopy / pollCopy / renderCopyList / setImportMode`；
    `06/content.js` 删 `copyAds / copyStatus`（`activate` 留着，重建在用）。
    `handleImportFile` 里「有 ID 走复制 / 没 ID 走重建」的分叉合并成单一路径。
  - 顺带：`copyHint` 那个元素并进重建卡的 `rbStat`（它早就只显示重建进度了，名字是历史遗留），
    `tools/verify-m06-copy.mjs` 整份删除。
  - 测试：弹窗接线 102 项、前置守卫 99 项、续建主循环 32 项，全量脚本 FAIL=0。

- 2.7.20 · 多语言是内联创意，多广告主开关得自己补上（2026-11-27）：
  面板勾了「多广告主」，建出来的广告里没有这个字段。
  - 根因：`contextual_multi_ads` 只由 `createCreative()` 给每一档补上，而多语言走的是
    内联创意（2.7.15），根本不进那个函数 —— 字段从头到尾没被加过。
  - 实测（`act_900000000000017`，内联多语言 `asset_feed_spec`）：不带字段 → 200 但回读
    `contextual_multi_ads = null`；顶层带 `{"enroll_status":"OPT_IN"}` → 200 且回读原样保留。
  - 改法：内联那段自己补，先复制一份再改，不动 `part.body`（多语言别处还要用）。
  - 顺带确认了一件反直觉的事：`null` 不等于「关」，Meta 2024-08-19 之后不显式传就是默认纳入；
    显式写 `OPT_OUT` 才是真的关。所以这次补的不只是「勾上」，更是让「勾掉」真的生效。
  - 测试：运行期 **172 → 175 项**（三条源码守护）。

- 2.7.19 · 后台说「不知道」要当成有风险，后台说「不归你」必须停手（2026-11-27）：
- 2.7.19 · 后台说「不知道」要当成有风险，后台说「不归你」必须停手（2026-11-27）：
  2.7.18 把双执行体交叉建堵住了，但自己又留了两个口子，都是我看代码看出来的。
  - `bg/06.js` 的 `live()` 探活：`Extension context invalidated` 和 `Message port closed`
    两种报错不在「算已死」的正则里，被当成「还活着」，于是 `confirmedIdle` 永远是 false，
    面板报「后台状态待确认」然后真的不重发 —— 点了没反应。三种错误名补进正则。
  - `06/content.js` 的 `createNode()`：`rebuildNodeSave` 的返回值原来被丢掉。后台回
    `{ok:false, error:'节点已有另一个真实 ID，已停止'}` 时（别的实例抢占位、或存档里已有
    另一个 ID），对象其实已经在 Meta 建出来了，代码却当成功往下走，拿这个 id 当父级继续建
    子节点。现在检查返回值、标 `unknown`、抛 `RESULT_UNKNOWN`，并在消息里带出这个 id 让人核对。
  - 测试：节点编排 96 → **108 项**（save 被拒要停手 / 正常 save 不误报 / 三种错误名当死 / 返回值真被读）。
    变异两条都真红：`if (false && sv && sv.ok === false)` → 5 项红；正则删掉
    `Extension context invalidated` → 1 项红。

- 2.7.18 · 重建断线防重复、跨实例节点幂等、存档结果回读（2026-11-27）：
  根因：离屏重建尚未结束，消息通道已关闭；popup 把同一任务降级重发给页签。
  两份 content.js 的 owner/activeRebuilds 相互独立，后台旧探活又只问页签，导致双执行体交叉创建。
  - 长任务 `rebuildCampaign` / `beginRebuild` 断线先读 `m06.rebuild` 的 owner，分别探测离屏和页签；
    只有双方明确未执行才换宿主；仍在执行或状态未知时保留 opsHostOk，停止重发。
  - 节点经后台现有串行队列写 `m06.claim.<nodeKey>={owner,ts}`，10 分钟内等待、过期可认领；
    创建后先把真实 ID 回填存档，再释放占位；成功、失败均清理，续建复用 ID。后台探活同时识别离屏 owner。
  - 通道异常时按存档显示真实广告组/广告数与逐条失败原因，区分「后台执行中」「待确认」「部分失败」；
    完整结果可直接恢复，只有确认无人执行且无结果才标红，保留后台在途任务和当前户存档。
  - 验证：指定 **57/57** 个脚本退出码为 0；popup 守护 **169** 项、节点编排 **96** 项、
    重建主循环 **103** 项、恢复链路 **24** 项；popup/content/bg 语法检查通过。
    变异：跳过 call() 的长任务探活分支，新守护 **23 项变红、rc=1**；还原后 **169/169、rc=0**。
    全部为本地/离线夹具；真实表回归 24 项通过、缺少 1 份本机表而跳过，未在真实广告户创建对象。
  - 多语言语言代码 adlabels、年龄 13/65、内联 creative，以及 flight 默认 4/上限 8/旋钮映射保持原样。

- 2.7.17 · 重建提速：单系列内的并发默认 3 → 4，面板旋钮真能抬（2026-11-26）：
  用户同一句里还提了「重建速度还有待提升」。量了一下：多语言的广告是**内联创意**建的
  （2.7.15：`POST /ads` 的 creative 直接给 `asset_feed_spec`，避开 IG 校验），
  Meta 那边要现场展开语言规则，**单条 12~16 秒**，是单语言（创意 1.5s + 广告 2.2s ≈ 4s）的四倍。

  一份「3 组 × 每组 5 条」的多语言表，`flight=3` 时组间 3 路并发、组内串行，
  15 条要 70 秒上下（`tools/live-plan.mjs` 串行跑实测 282 秒，含清理）。

  改动：
  - `flight` 默认 3 → **4**，上限 6 → **8**
  - 面板「同时建几个系列」那个旋钮以前只当`adCap`（天花板，拧到 4 并不会抬 flight）；
    现在真参与：**旋钮 1 → flight 2、2~3 → 4、4 → 6**
  - 旋钮拧到 1 时 flight 压到 2（组内已经被 adCap 压成 1，组间不该还是 4 路在飞）

  代价要说明白：默认 4 × 面板最多 4 个系列 = 16 路在飞，
  撞 Meta 账户级频率限制（368，整户停摆 30-60 分钟）的机会比 3 高一点。
  真撞上就撞上——2.7.13 之后撞 368 会问「剩下的户继续吗」并把这户的进度单独存好，不是白干。

  测试：`tools/verify-m06-conc.mjs` 35 项（`[0]` 默认值、`[4]` 两个组每组八条的劈法、
  `[6]` 上限 8、`[7b]` 旋钮 1 压到 2 都跟着改了）。

- 2.7.16 · 多语言每个语言的标题正文在「管理语言」里是空的：label 名要用语言代码（2026-11-26）：
  用户报「多语言广告导入之后语言里面的内容全丢失了」，附 Ads Manager「管理语言」截图：
  左栏语言列表在（默认语言 马拉雅拉姆语 / 备选语言 乌尔都语），右栏每个语言的编辑框全空。

  **不是内容没发出去，是 label 名不对。** 同一个户里用户手动建的多语言广告（45 条）
  回读出来是这样的：
  ```
  bodies / titles / descriptions / link_urls / videos 每份素材：
    {"adlabels":[{"name":"ml_IN","id":"52569770046734"}],"text":"…"}
    {"adlabels":[{"name":"ur_PK","id":"52569770050934"}],"text":"…"}
  asset_customization_rules 每条：
    {"customization_spec":{"age_min":13,"age_max":65,"locales":[50]},
     "body_label":{"name":"ml_IN"}, "title_label":{"name":"ml_IN"},
     "description_label":{"name":"ml_IN"}, "link_url_label":{"name":"ml_IN"},
     "video_label":{"name":"ml_IN"}, "is_default":true}
  additional_data: {"multi_share_end_card":false,"is_click_to_message":false}
  ```
  我们原来按「每类素材一个自己的名字」编 label（`body_1` / `title_1` / `video_1`），
  回读数据是全的（bodies 两条、locales 也对），但 Ads Manager 的「管理语言」是按
  `adlabels.name == 语言代码` 把素材归到某个语言的——认不出来，于是每个语言的编辑框空白。
  Meta 的 label 名不是内部 id，是「这份素材属于哪个语言」的声明，只能照它的口径填。

  改法（`06/content.js` 的 `multiCreative`）：
  - `langLabel = String(l.locale || ('lang_' + l.localeId))`，五类素材全用这一个名字
  - 去掉按 `kind_N` 编号的做法（连带去掉 `buckets` 去重表：同一语言每类只该有一份）
  - `customization_spec` 补 `age_min: 13, age_max: 65`（**必须写全量范围**：
    照抄表里的 18~65 会让默认规则带上限制，Meta 立刻回 `1885923 · 缺少默认素材定制规则`）
  - `spec.additional_data = { multi_share_end_card: false, is_click_to_message: false }`
  - `multiCreative` 多收一个 `set` 参数（年龄段要用，但只读全量默认值，不读表里的）

  实测 `act_900000000000017` 重跑 `Winpkr-code03.xlsx`：**15 / 15 建成**，回读结构与
  用户手动建的那条逐键一致（顶层键、`bodies = ml_IN | ur_PK`、规则 spec
  `{age_max:65,age_min:13,locales:[50]}`、`additional_data` 两个开关都在）。

  测试：`tools/verify-m06-runtime.mjs` `[9d]` 再加 8 条守护（label 用语言代码、
  不再编 kind_N、五个 label 同一个名、年龄段 13/65、不带表里的 age、additional_data），
  172 项过；两个变异（label 换名、去掉年龄段）都真红。

- 2.7.15 · 多语言不用先建创意：内联进 `POST /ads` 就不需要 IG（2026-11-26）：
  **2.7.14 那条「多语言要 IG 账户」的结论是错的。** 用户当场指出：「多语言不准降级。
  我们平时建广告偶尔也会碰到说没 INS 权限的，一样的能发布。」重测发现真正的原因不是
  户没绑 IG，而是**创意先建了**。

  同一份多语言 `asset_feed_spec`，两条路结果完全不同：
  | 走法 | 结果 |
  |---|---|
  | 先 `POST /adcreatives` 建创意（200）→ `POST /ads` 带 `creative_id` | **400 · 100/1772103** |
  | `POST /ads` 的 `creative` 直接给完整 body（不先建创意） | **200 建成** |

  内联建成后回读，语言规则完整保留：
  ```
  optimization_type="LANGUAGE" · ad_formats=["SINGLE_VIDEO"] · rules=2
    rule[0] is_default=true  locales=[50] body="body-ml" title="t-ml"
    rule[1] is_default=false locales=[90] body="body-ur" title="t-ur"
  ```
  差别在于：单独建创意会把创意放进这个户的「动态创意素材库」，那条路要 IG 校验；
  内联到广告上走的是另一条校验路径。

  改法：`06/content.js` 的 `buildOneAd` 里，`part.body` 带 `asset_feed_spec`（即多语言）
  就不建创意，`adBody.creative` 直接塞整个 body（`inlineCreative ? j(inlineCreative) : j({ creative_id: crId })`）。
  撤掉 2.7.14 的降级整段——撞 `1772103` 不再偷偷退回单语言（少几个语言位比报错更难发现），
  改成抛一条说得清的错误：绑 IG 业务账户，或把表里那一行的语言位减成 1 个。

  实测 `act_900000000000017` 重跑 `Winpkr-code03.xlsx`：**15 / 15 建成，全部「创意内联 · 多语言 2 位」，0 失败、0 降级**。
  代价是内联那一步 Meta 要现场处理多语言素材，单条广告从 1.2~1.8s 涨到 12.8~17.1s
  （比原来「建创意 + 建广告 + 降级再建创意 + 再建广告」两趟请求还快一些，也少一堆垃圾创意）。

  测试：`tools/verify-m06-runtime.mjs` `[9d]` 整段重写（6 条 `needsIgAccount` 真跑 +
  8 条内联判据守护），164 项过；变异「多语言也去建创意」真红。
  顺带撤掉 2.7.14 `docs/20261126-2.7.14-多语言要IG账户与像素预检.md` 里那条结论的口径。

- 2.7.14 · 多语言创意建广告要 IG 账户，撞上就退回单语言（2026-11-26）：
  用户拿 `Winpkr-code03.xlsx`（45 条多语言广告，Malayalam + Urdu）真导入，
  15 条广告全失败在 `code 100 · subcode 1772103`
  「请选择代表你的 Instagram 业务的 Instagram 账户或 Facebook 公共主页」。

  拆开测出来的是：**创意本身建得成**（多语言 asset_feed_spec 200 建成），
  **卡在 `POST /ads` 这一步**。同一个广告组里做对照：
  | 创意 | 创意 | 广告 |
  |---|---|---|
  | 单语言 `object_story_spec.video_data` | 200 | **200** |
  | 多语言 `asset_feed_spec` | 200 | **400 · 100/1772103** |

  Meta 对多语言创意（`optimization_type=LANGUAGE`）在广告层强制要 IG 业务账户；
  手上 26 个活着的户 `instagram_accounts` 全空，表里那个 `x:29020438417567793`
  读出来是 `#36106 This legacy Instagram endpoint/object is deprecated`（不是有效 IG），
  所以这条路在现有户上结构性走不通。

  改法：建广告撞 `100 · 1772103` 时，用第一个语种重建一个单语言创意再发一次广告，
  广告照建出来，并在结果里写清「原本 N 个语言位，因为户没绑 IG，已退回单语言（只用 X）」。
  只降级一次（`crDegraded` 防循环），新创意记进 `claimed`（续建不会当孤儿删）。
  实测 `act_900000000000017` 重跑：**15 / 15 全部建成**，15 条全标「缺 IG，已降级单语言」。

  顺带补一个小码：`needsIgAccount(e)` 只认 `code 100 && subcode 1772103`。

- 2.7.14 · 表里的像素不在这个户，建系列之前就拦（2026-11-26）：
  `巴铁.xlsx`（目录广告）缺像素 `200000000000002`、`帖子.xlsx` 缺 `200000000000003`，
  在 26 个活户里一个都没有。原来的行为是：系列照建 → 建广告组那一步被拒
  `code 100 · subcode 1487429「Pixel 像素代码无法使用」` → 真户里留一个空系列。

  新增像素预检（`out.fatal = 'PIXEL_MISSING'`，拦在建系列之前）：
  收集这个系列所有广告组的 `pixelId`、查 `act_X/adspixels`、缺的就停，一个对象都不建。
  读不到 `adspixels` 时**放行**——别把「取数这一环断了」说成「你没这个像素」。
  文案给两条出路：把像素共享给这个户（BM → 数据源 → 像素 → 分配广告账户），
  或者把表里 `Optimized Conversion Tracking Pixels` / `Conversion Tracking Pixels`
  换成这个户自己的 ID。弹窗里单独一档「✗ 像素不在这个户（一个对象都没建）」。

- 工程 · 扩展装不进浏览器：根目录不许有 `_` 开头的条目（2026-11-26）：
  用户报「拓展无法导入浏览器了」。manifest 从头到脚都是合法的（`json.load` 通过、
  `key` 是 294 字节 DER、图标不是空文件、点名的文件全在），用
  `chrome --pack-extension` 也能打出 crx——所以光校验 JSON 永远看不出这个错。

  真因是**我在仓库根目录跑了一次 python**（那次 import 了仓库里的 `.py`），
  生成了一个 `__pycache__` 目录。Chrome 加载已解压扩展时对根目录有一条硬规则：
  > Cannot load extension with file or directory name __pycache__.
  > Filenames starting with "_" are reserved for use by the system.

  根目录只要有任何一个以 `_` 开头的条目，整个扩展就装不进去。
  删掉之后 `chrome.developerPrivate.loadDirectory` / CDP `Extensions.loadUnpacked`
  立刻返回 `{"id":"fnggmnngggdnhjjbjchfpkefcfoipepb"}`。

  新增 `tools/verify-ext-root.mjs`（12 项）盯住这条，接进全量回归：
  根目录不许 `_` 开头、不许 `__pycache__`/`*.pyc`、不许 `.crx`/`.pem` 残留；
  manifest 合法且 `manifest_version`/`version`/`name` 对；点名的每个文件都在且非空；
  图标是真 PNG；`content_scripts.matches` 都是 https 的 facebook 域；
  `version_name` 不留 `probe-` 前缀。

  **以后跑 python 一律用 `python -B`**（不写 `.pyc`），或者把工作目录放到 `.tmp` 里。

- 2.7.13 · 视频读不到，第二处也撤掉；封面从表里那张图捞回来：
  2.7.12 撤了「建广告前探活」那处，**`resolveVideoThumbnail` 开头那处漏了**——
  它还在拿 `GET /{videoId}?fields=id` 问不到就抛 `VIDEO_UNREADABLE`，
  于是 2.7.12 之后批量照样全灭，报错还指着封面（「拿不到封面」听着像图的问题）。

  实测（`<用户目录>\Desktop\5ZZZ.xlsx`，24 个视频）：`GET /{id}` **0/24 可读**，
  全是 `code 100 / error_subcode 33`；拿其中一个 `1900000000000015` 直接建创意，
  **带 `image_hash` → 200**，不带 → 400 `1443226`「你的广告缺少视频缩略图」。
  也就是说这些视频不是不能用，只是不许被单独 GET。

  现在这一处也不问了：照建，Meta 回 `2013004` / `1885395` 才是真凭据。

  顺手把「封面哪来」补成三步兜底（`resolveVideoThumbnail` 新增第 5 个参数）：
  ① 表里封面 URL / `{vid}/thumbnails`（原路）；
  ② 表里 `Image Hash` 剥掉 `<源户>:` 前缀后，查目标户 `adimages` 在不在，在就直接用；
  ③ 不在就按那个前缀回**源户** `adimages` 查一次，拿到 CDN 地址下载、上传到目标户。
  `06/plan.js` 新增 `imageOwnerOf()`，广告对象多一个 `imageOwner`。

  四个户真跑 `tools/live-plan.mjs`（每户 1 系列 × 1 组 × 8 广告，建完即删）：
  `act_900000000000001` 8/8、`act_900000000000008` 8/8、`act_900000000000007` 8/8、
  **`act_900000000000010`（0/24 有图）8/8** —— 最后那个户就是靠第 ③ 步捞回来的。
  8 条全走表里那一列视频号，没有一条需要第二来源。

  同时修 codex 第 10 轮 Q2 的两条（它用内存夹具实测过）：
  ① **停靠键前缀不一致**——批量写 `parked:1018…`、单户找 `parked:act_1018…`，
  两份是不同的键，那份「进度已经存好」的存档永远接不回来。新增 `actNum()` / `parkKeyOf()` 统一归一；
  ② **368 停批被折成 `STOPPED`**——`stopRebuild()` 之后收尾一律返回 `'STOPPED'`，
  而批量层只认 `'TEMP_BLOCKED'`，于是不问「剩下的户继续吗」、也不停靠，下一户把它的存档整个覆盖。
  新增 `fatalCode`，收尾返回 `fatalCode || 'STOPPED'`。

  另改掉 `06/popup.js` 里那段过时文案（Q3）：说的是「视频读不到被跳过」，
  而 2.7.12 之后那些广告其实已经照建成了。

  测试 `verify-m06-batch.mjs` 72 → 76（停靠键两种写法归一、存与删落同一键、
  368 收尾带原始代码）；三个变异全红：`parkKeyOf` 不归一 → 红 2、
  收尾折回 `'STOPPED'` → 红 1、368 分支不设 `fatalCode` → 红 1。

  说明见 [docs/20261126-2.7.13-视频读不到第二处也撤掉.md](docs/20261126-2.7.13-视频读不到第二处也撤掉.md)。
- 2.7.12 · 视频读不到，不再替 Meta 判死：
  2.7.1 起建广告前先探一次视频（`GET /{videoId}?fields=id`，带 `act` 上下文），
  读不到就把整条广告剪掉。这个判据比 Meta 严：**素材库共享进来的视频常常不挂在 act 的
  advideos 下、读不到却能用**——工具自己在素材清单那段注释里就写着这句话，
  可建广告那里又拿同一个「读不到」去判死，前后矛盾。现在不剪了：照建，
  Meta 回 `2013004` 才是真凭据，建成了就说明是预检多疑。

  顺手把 `checkpoint` 失败的标记从「视频读不到」那条路搬进 `checkpoint` 自己身上
  （那条路不再提前 `return`，标记也就没地方挂了；而别处的落盘失败以前照样会被
  `catch (e0)` / `catch (e3)` 记成「这条广告失败 + 原因」，存档坏了这件事反而被吃掉）。
  两个 catch 现在都放行。

  测试 137 → 138（`verify-m06-runtime.mjs`）；四个变异全红：
  denied 里加回 `return` → 红 2、`checkpoint` 不打标记 → 红 1、
  `catch (e3)` 不放行 → 红 1、预检文案退回「会被跳过」→ 红 1。

  说明见 [docs/20261126-2.7.12-视频读不到不再替Meta判死.md](docs/20261126-2.7.12-视频读不到不再替Meta判死.md)。
- 2.7.11 · 位置类型白名单里，有五个值是我猜的：
  `Location Types` 这一列原来认 8 个值：`home` / `recent` / `frequently_in`，
  外加 `recently_visited` / `travel_in` / `travel_out` / `residence` / `local`。

  前三个有依据：`home` 和 `recent` 是 Meta 文档的示例，`frequently_in` 你四份真表全写着、
  广告组也真建出来了。后五个是按 Meta 后台界面上的文案（Travel in / Residence / Local）
  **猜的** —— 当时的注释里就写着「没有真表也没有文档样例，真机看到报非法枚举就该删掉」。

  现在查到了官方原文（[basic-targeting](https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/basic-targeting) 的 `location_types` 一栏）：

  > The array `['home', 'recent']` is the only option available. If no `location_types`
  > array is provided, it will default to `['home', 'recent']`.

  也就是官方只认这两个，而且**不给就默认两个都要** —— 所以表里没写这一列时什么都不发才是对的。

  那五个猜的值发过去 Meta 不认。以前它们会被静默收下、发出去、然后整组可能建不出来；
  现在删掉之后，它们会落进「没认出来的值」被报出来（2.7.5 加的那条提示）。
  **报出来比静默发一个非法枚举好。**

  自测：`verify-m06-plan-helpers.mjs` 90 → **92** 项。原来那条「'Recently Visited' 整段带空格不能被拆成两个词」
  改用 `Frequently In` 测同一个机制（它还在白名单里），另补两条：`Recently Visited` 现在要报成没认出来、
  官方那两个值照旧认得。
  变异：把白名单加回五个猜的值 → 红 1。

- 2.7.10 · 那个开关在后台叫「赋能型细分定位」，不叫「受众扩展模式」：
  `Targeting Optimization` 列有值时，提示里原来写的是「受众扩展模式（expansion_all）」。
  不算错——但用户在现在的 Meta 后台里搜不到这个名字。

  对着官方文档核过：这个字段是 `targeting_optimization`，Meta 官方中文叫**赋能型细分定位**
  （Advantage Detailed Targeting，见 developers.facebook.com 的 advantage-detailed-targeting 一页），
  值 `expansion_all` / `none`。它跟 `targeting_automation.advantage_audience`（进阶赋能型受众）
  **不是同一件事**：那个管整个受众宽不宽，这个只管手填的兴趣 / 行为要不要向外扩。两个参数、两种粒度。

  顺带修了鲸投那边一句写错的知识点（它的注释原文是「和 advantage_audience 是同一件事的两种写法」）。

  这一条本身没有行为改动，只改说法 —— 但提示的价值取决于「用户能不能照着做」，名字搜不到就等于白给。
  自测：`verify-m06-plan.mjs` 297 → **300** 项（新增 `[p]` 段三条：用的是官方中文名 / 不再用旧叫法 / 值照原文写出）。
  变异：文案退回「受众扩展模式」→ 红 4。

- [2.7.9 · 表里写着 No 的开关，也要说一句](docs/20261126-2.7.9-表里写着No的开关也要说.md)：
2.7.8 修的是「表里没写，工具替你填」。这一版修的是另一半：**表里写了，工具装没看见**。

`Optimize text per person` / `Use Page as Actor` / `Video Retargeting` 这三列，
工作台源码里**零命中**——用户写 `No` 把功能关掉，工具一句话都没有。四份真表实测这三列全是 `No`。

现在出这一条：

> 这几列表里写着 No（你要求关掉），但工作台这一版不发这几个开关：…省略时 Meta 那边是开还是关，
> 官方文档没写清 —— 建完去后台把创意和广告组点开核一眼，没关掉就手设。

**为什么不说「Meta 默认是开」**：codex 审计 2.7.6 时把这三个名字对着 Meta 文档查过，
`Optimize text per person` 勉强对得上 `degrees_of_freedom_spec.creative_features_spec.text_optimizations.enroll_status`，
`Use Page as Actor` 对得上 `use_page_actor_override`，`Video Retargeting` 查不到；三个的「省略时默认值」**全都查不到**。
查不到的事不能写进提示——写成「默认开着」会让用户按一个不存在的前提去核对。

**写 `Yes` 不报**：`Yes` 是「要开」，不发这个开关时如果默认也开着，那正好。只盯「明确要求关、却没说」这一面，
否则每份表都会多一条噪音。
**`Optimized Ad Creative` 不在这组**：它不是开关，是导出器写的描述列（`01/lib/engine/20-parse.js` 的 `KNOWN_DEFAULT` 把它当素材声明列清空）。

自测：`verify-m06-plan.mjs` 288 → **297** 项，新增 `[o]` 段八条真 `buildPlan` 断言（三列都点 / 只写一列只点这一列 /
`Yes` 不报 / 全空不报 / 小写与中文写法都认 / 文案不提「默认是开」/ 与「没发出去」那条分开 / 描述列不报）。
变异：永不报 → 红 6；只认英文 → 红 1。
四道门：`all.mjs --only m06` 55 脚本 ✓、`check.mjs` ✓、`guard.mjs` ✓、`lint-tests.mjs` 184 脚本 ✓。

鲸投同版本（0.99.76）加了同一条，文案一致——两边对同一份表会说同一句话。

- [2.7.8 · 表里没写版位，就别替用户挑平台](docs/20261126-2.7.8-表里没写版位就别替用户挑.md)：
用户截图指出：Meta 后台「版位」区块右上角显示「进阶赋能型功能已关」，可他表里根本没写版位。查下来是这里干的：

```js
if (set.platforms && set.platforms.length) {
  targeting.publisher_platforms = set.platforms;
} else if (!anyIg) {
  targeting.publisher_platforms = ['facebook', 'audience_network', 'messenger'];  // ← 就是它
}
```

四份真表实测：`Publisher Platforms` / `Placements` / `Platforms` 三列**全是空**（帖子表有这一列但 0 值，其余三份根本没这列）。
所以每一组都走进了 `else if`，每组建出来都只有三个平台 —— Meta 一看你显式指定了版位，就把进阶赋能型版位关掉了。

**这不是修 bug，是把「没被要求过的事」撤掉。** 当初加兜底的理由是不想撞 1772103（主页没绑 IG 却留着 IG 版位），
这个理由成立，但代价是「用户没要求过的事被做了」——比一条能被解释的报错更贵。

现在：表里有版位就按表发（一个字不改）；表里没有就**不发**，交给 Meta 用默认。只在「主页没绑 IG」时提前说一句（写进 warnings，不再动手）。
`hintFor()` 里 1772103 的文案也改了口，不再说「已自动只投 Facebook 版位」。

顺带核实：`advantage_audience` 一直是按表发的（四份表都是 `1`，就发 `1`）—— 开关没被动过。截图那个标签在**版位**区块，不是受众。

自测：`verify-m06-pages-billing.mjs` 115 → **118** 项（三条源码守护改成「表里有就按表发 / 没写就不许手填 / 主页没 IG 只提示」，
另加一条真跑：截取那两段用 `new Function` 喂三种输入，验 `targeting` 里到底有没有 `publisher_platforms`）。
变异：表里有值不发 → 红 1；把 `else if (!anyIg)` 兜底加回去 → 红 2。
四道门：`all.mjs --only m06` 55 脚本 ✓、`check.mjs` ✓、`guard.mjs` ✓、`lint-tests.mjs` 184 脚本 ✓。

- [2.7.7 · 地区监管那条提示，自己也有四个漏洞](docs/20261126-2.7.7-地区监管提示自己的四个漏洞.md)：
2.7.6 加的那条提示是 codex 审出来的（它在代码里造 CSV 夹具跑 `buildPlan`，不靠读注释）。四个漏洞：

1. **只取第一条**。循环写的是 `for (var i = 0; !rc && i < rows.length; i++)` —— 第一行有值就停。
   一张表里两行各写一个认不出的类别，只报第一个，用户改完一个还有一个。
2. **`N/A` / `-` / `未设置` 被当成类别**。空值标记只认了 `[]` 和 `NONE`，别的写法被当值报出来 ——
   那是最坏的假警告：用户会去翻一个根本没写的类别。
3. **只说表、不说行**。这一列实际是按行读的（`set.regionalCategories` 用 `cell(row, idx, …)`），
   只有一部分行写了时，没写的行建出来就不声明。表级看不出来，得单独说「只有 N/M 行写了」。
4. **缺 ID 那句把整列拼成一串**。原来直接把第一行的原值塞进文案，多行不同值时只显示一个。

顺手把「认识 + 认不出混写」这条边界定了：两句都要出 —— 一句说那个词发不出去，
一句说认识的这个缺 ID。它们指向两个不同的动作，不能合成一句。

自测：`verify-m06-plan-helpers.mjs` 87 → **90** 项；`verify-m06-plan.mjs` 277 → **288** 项（新增 11 条真 `buildPlan`）。
五个变异全红：类别不分类 → 3、空值标记只剩两个 → 4、半覆盖不说 → 1、混写时不停手 → 5、累加只留一个 → 2。
四道门：`all.mjs --only m06` 55 脚本 ✓、`check.mjs` ✓、`guard.mjs` ✓、`lint-tests.mjs` 184 脚本 ✓；
真表回归 24 项 ✓（`5ZZZ - 666.xlsx` 已不在桌面，跳过 1 份）。

- [2.7.6 · 地区监管类别认不出的，要说出来是哪个词](docs/20261126-2.7.6-地区监管说出来是哪个词.md)：
`Regional Regulated Categories` 这一列，工作台只认台湾金融、台湾通用、澳洲金融、印度金融、新加坡通用五个类别
（发它要配受益方 / 付款方的数字 ID，键映射只做了这五个）。
用户四份真表实测这一列都写着 `VOLUNTARY_VERIFICATION`，多语言那份还多一个 `BRAZIL_REGULATION` —— 
两个都不在映射里。以前的做法是静默 `filter` 掉，用户以为「照原表建的」，其实那半截声明根本没发出去。

现在分两句说：认不出的类别说「有这一版发不出去的类别（…）」，并说明后果是过不了审或上线后被下架；
认得出但缺 ID 的说「没有受益方 / 付款方的数字 ID」，并说明缺 ID 时发了 Meta 会直接拒。
一个类别都不认识时只说前一句 —— 再说缺 ID，会让人以为补上 ID 就能发。

这一条是鲸投 0.99.75 反过来补的：那边先补上「不发地区监管声明」的提示，回头发现工作台同一个盲区，
但工作台比鲸投多一句「到底哪个类别发不出去」。

自测：`verify-m06-plan-helpers.mjs` 78 → **87** 项（六条源码守护 + 三条「plan 层保原样、过滤在 content 层」）；
`verify-m06-plan.mjs` 261 → **277** 项（新增 `[n]` 段九条真 `buildPlan` 行为断言）。
四个变异全红：认不出不报 → 3、缺 ID 不报 → 1、`[]`/`NONE` 不归零 → 1、全不认识时不停手 → 1。
四道门：`all.mjs --only m06` 55 脚本 ✓、`check.mjs` ✓、`guard.mjs` ✓、`lint-tests.mjs` 184 脚本 ✓。

- [2.7.5 · 位置类型写错了，要说出是哪个词](docs/20261126-2.7.5-位置类型写错了要说出来.md)：
`Location Types` 这一列是 Meta 自己的枚举（`home` / `recent` / `frequently_in` 这种），
写错一个词 Meta 会整组拒绝建出来，所以解析器一直是「认不出就丢掉」。
问题是**丢掉是静默的**：用户在表里写了「家 + 最近到访 + 常去」，只投了「家」，
钱花在他本来想排除的位置上，界面上还是一片绿 —— 比报错更难发现。
现在解析拆成 `locationTypesParse()` 返回 `{ ok, dropped }`（`locationTypesOf()` 留作薄包装，
老调用点不破），建计划时把 `dropped` 报成那一行的提示。
顺带两处：全角逗号 `，` 也当分隔符（中文输入法下 `home，recent` 很常见，以前整段丢掉）；
"`Home, Recently Visited`" 这种值本身带空格，整段归一化后能认出来，不会拆成两个都不认识的词。
鲸投 0.99.70 同一天补了同一处（`locationTypesDropped()` 不复制白名单，逐段问 `locationTypesOf`）。
- [2.7.4 · 令牌掉了，删除链不该一条条往下撞](docs/20261126-2.7.4-令牌掉了删除链不停手.md)：删除任务整批用的是同一枚令牌（开跑就固定在 `job.token` 里），令牌一失效后面每一条都必然以同样的方式失败——以前照样一条条发完，五条广告就烧五次请求、五条「失败」，而界面上看不出真正的原因。`isGate()` 现在认 `TOKEN_CODES`（190 / 102 / 104），一处加、8 个调用点全生效；令牌和 368 共用停手位置但文案分开——368 是「等 30～60 分钟」，令牌是「去重新登录刷新授权」，**同一种「停」，下一步是反的**。顺带补了两个缺口：`JOB.blocked` 原来存的是 Meta 英文原文、`snapshot()` 里根本没有这个键（关弹窗再打开只剩「完成：成功 0 / 20」），现在停批原因能活过重开，弹窗也把「整批停下」和「逐条失败」分开说。鲸投 0.99.66 修的是同一个洞。测试 245 → 265 项，七个变异全红。同一版还带了两处跟令牌无关的改动，都是「表里写了的，别替他改」：`Location Types` 以前完全不读（表里写着只投「常去的地方」，建出来却按所有位置类型投——不报错，悄悄投宽了），现在按列发、空数组时不发这个键（发 `[]` 是「一个都不投」，广告组建不出来）；`Advantage Audience` 原来一律发 0，理由是「表里没有这个意图」——这个理由在导出器换版之后失效了（官方导出表里有这一列，A 表那列就是 1），一律发 0 等于替用户把开着的扩量关掉，现在是鲸投先真机撞上「广告组 100% 建不出来」才补的。 顺带修了同一版里的一个静默 bug：`locationTypesOf()` 原来一上来就按空白切，`Home, Recently Visited` 会被拆成 `Recently` + `Visited`、两个都不在白名单、**整段丢掉**，只剩 `["home"]`——不报错，就是悄悄少投一类位置（用户四份真表写的是下划线形式 `frequently_in`，所以没暴露）。改成先按逗号/分号/顿号/换行切段、整段认完才退回按空白切；白名单里 `home`/`recent`/`frequently_in` 标为「真表验证过」，其余标为「按 Meta 后台文案猜的」。
  同一版里还顺手补了两处「表里写了、工具不认」的列：`Location Types`（`06/plan.js` 的 `locationTypesOf` 原来只按逗号/分号切，遇上 `Home, Recently Visited` 这种**值本身带空格**的写法会把整段拆碎、只剩 `home`，不报错也不降级）；`Advantage Audience` 的兜底值按用户拍板从 `0` 改成 `1`，跟鲸投口径统一（表里有这一列时永远按表发，兜底只在整列缺失时生效）。
- [2.7.3 · 两个视频子码长得像「没共享」，下一步却完全不同](docs/20261126-2.7.3-两个视频子码的下一步.md)：建创意被拒时，`2013004`（广告创意中的视频无效）和 `1885395`（视频编号无效）以前都只把 Meta 的英文原文丢给用户，可这两句话指向的动作是反的。`2013004` 是**视频本体访问不到**——问 Meta 读不到、建创意也读不到，要么换号、要么换成目标户自己的视频；`1885395` 是**只有多语言创意才这样报**：`asset_feed_spec` 取视频时校验的是**广告账户自己的视频库**，而单语言创意走 `object_story_spec`、按**主页**权限解析，同一个视频号在单语言路径反而建得出来（鲸投 2026-11-24 在 `act_900000000000007` 上实测过一对对照）。以前工作台在 `videoDenied()` 里认 `2013004` 只用于**提前拦**，没教 `hintFor()` 怎么讲；`1885395` 则完全不存在。现在 `hintFor()` 各给一句人话，并且三条细节必须守住：① 两条都排在泛化的 `/video/i` **之前**，否则 `2013004 video not found` 会被「视频来自源户、先共享同一条」那条建议抢走——而那句话对 `2013004` 是错的；② 我们自己抛的 `VIDEO_UNREADABLE` 已经把「不是封面图的问题」「subcode 2013004」「怎么办」都说完，`hintFor()` 认出来就返回空串，不再补一句车轱辘话；③ 两条不许串台——只有 `1885395` 提「改成单语言」，因为那是多语言路径独有的权限口径，`2013004` 两条路径都会出现。自测 `verify-m06-reject` 91 → **97 项**（`[4]` 段 6 条新断言，含「不重复拼」「不串台」「优先级」）。变异验证：把 `2013004` 或 `1885395` 任一条改成 `if (false && …)`，各红 **3** 条（含「排在泛化 video 之前」那条，因为它断言的不是存在而是顺序）。`tools/all.mjs --only m06` → 55 个脚本全部通过。

- [2.7.2 · 表里的 Video ID 那一列写错了，用 Permalink 顶上](docs/20261126-2.7.2-视频号第二来源.md)：2026-11-26 实测一批表，`Video ID` 列写成 `v:29561700333424674` 这种，拿它问 Meta **30/30 全回 `code 100 · subcode 33`**；而同一行 `Permalink` 尾巴上的视频号 **30/30 都能读到**，用它建创意实测 `200` 建成。也就是导出器把「视频 ID」和「帖子/视频对象 ID」搞混了，写进去的那串不是视频号——以前只查主列，于是每一条广告都被判「视频读不到」跳过，**一条都没建出来**。现在 `06/plan.js` 的 `permalinkVideoId()` 从 `/<owner>/videos/<数字>` 里取第二来源挂到 `ad.videoIdAlt`，`06/content.js` 的 `resolveVideo()` 主列问不通就试这个，通了用 `swapVideoId()` 把**广告级和所有语言位**上的旧号一起换掉（只改广告级会留一半旧值，解析封面还会拿旧号白跑一轮），并在 `warnings` 里说清「这一列的号换成 Permalink 那个了」。只认 `/videos/<数字>`：`/posts/` 是帖子不是视频，`watch/?v=` 无法确认是哪个对象，一律不认——认错一个数字等于把广告建到别的视频上。自测 `verify-m06-plan-helpers` 新增 `[6b]` 13 条（含 `/posts/` 不认、伪装域名不认、位数太少不认、带查询串也认）。

- [2.7.1 · 视频读不到和封面拿不到是两件事](docs/20261126-2.7.1-视频探活.md)：建创意要 `video_data`，既要 `video_id` 也要 `image_hash`，以前这两样混在一起判，于是封面传不上去和视频问不到都笼统报「这条广告建不出来」。真机实测把两件事分开了：**封面从来不是障碍**——给一张完全无关的图也能 `200` 建成；真正死人的是**视频 ID 本身访问不到**（Meta 回 `code 100 · subcode 2013004`「广告创意中的视频无效」）。所以加了 `videoAlive()` **三态**（`ok` / `denied` / `unknown`，`denied` 只认 subcode `33` 或 `2013004`，其余一律当「这次没问出来」），`unknown` **不进缓存**——缓存住等于把一次抖动变成整轮黑名单；建广告时逐条拦，只废这一条、其余照建，`checkpoint()` 外层套 `catch` 把落盘故障和「视频读不到」分开（否则一次存档失败会变成一条关于视频的假失败）；系列层预检只登记 `badVideos` + 提示、**不设 `fatal`**（前面那版一发现就停整轮，一个坏视频让另外五条能建的广告一起白等——错的那一半惩罚了对的那一半）；封面解析改成「先等 `uploadInFlight` → 查 `hashCache` → **先探活再下载** → 试表内地址 → 退到 `GET /{vid}/thumbnails?fields=uri,is_preferred` 按 `is_preferred` 排序」，写入缓存前比一次 `thumbGeneration` 防旧结果回写；封面只在「这一位用的就是广告级主视频」时继承广告级封面。自测新增 `verify-m06-thumbnail` 77 项、`verify-m06-runtime` 96 项（含「那个拦截真的在跑，不是被常量关掉的死代码」）。

- [2.7.0 · 重建时令牌换人了，正在发的那条不许带着旧令牌出门](docs/20261126-2.7.0-令牌换代竞态.md)：上户执行体跑的时候，页面授权随时会换（用户重授权、Ads Manager 自刷、另一个模块 `dropOauth`），而 Meta 对旧令牌的回应不是「过期」而是 `code 190`，一条一条回——以前每条广告各撞一次 190，一整批几十条全废。现在**发之前复核**：`commitOauthRecord()` 做成唯一写入口并带读序（并发复核先发起的可能后回来，没有读序就会把新的覆盖成旧的）；序号必须在 `await` **之前**拿（第九轮抓的：写在之后等于「谁先读到谁号大」，跟「谁先发起」反了）；`reviewOauth()` 记 `oauthGen`，跨代就重读、再变就老实说 `unreadable`；三种 `empty`（无 token / 过期 / 判死）分开说，且都要**把「空」也提交进缓存**，否则另一次复核会拿旧缓存当有效；`settleReview()` 判出空时不许退回 `ok`（第十轮抓的：迟到的 ok 会把别人刚确认的清空盖回去）；`cachedUsable()` 三关（有 / 没过期 / 没判死）；拿到 190 就把这枚令牌判死（`oauthToken()` / `cachedUsable()` / `reviewOauth()` 三处）；真取不到确定状态时整轮落 `TOKEN_UNSTABLE` 停手，不硬着头皮一条条撞。**第三处判死是唯一防线**，四代探针实测：存储里 A 被判死 → `oauthToken()` 挡住 A 退到页面令牌 P → 写前复核从存储读回 A（存储没清）→ 没有第三处就判 ok、`adoptToken(A)`、POST 带着已判死的 A 出门。自测 `verify-m06-oauth-race` 26 → **28 项**，变异 M1–M7 全部有红（M5/M6 起初盲区：红 0，补了两条用例才钉住）。

- [2.6.18 · 失败不许记成「已删除」](docs/20261125-2.6.18-失败不许记成已删.md)：后台删广告的链路上有四种「其实没删掉」的响应被当成了成功——进度条显示已删，广告还在账户里。① `graph()` 只拦 429，`503` 配一个空对象正文照样返回 `ok:true`；② `429` 的正文恰好是 `route not found` 时被 `isGone()` 的文案正则判成「本来就不在了」；③ 写请求回 `200 + {"success":false}`（没有 error 字段）也当成功；④ `400 + code 100` 的 `Unsupported get request` 被当成已删，其实那是「缺权限、对象还在」。现在 `graph()` 按区段判（非 2xx 一律 `ok:false`，`code` 分 `RATE_LIMITED` 与 `HTTP_xxx`；2xx 解析失败置 `emptyBody`，与「200 回了空对象」分开）；`g()` 对写请求四种「看不出成没成」的 body（数组/null/字符串、空对象、`success` 为 `false`/`'false'`/`0`）一律抛错，方法名判断改成不区分大小写；`isGone()` **整个重写**——只靠文案猜对象状态这条路走不通，codex 第五轮用 `429 + {"error":"route not found"}`、`200 + {"success":false,"error_message":"route not found"}`、`400 + code 100 + subcode 33 + "does not exist…missing permissions…does not support this operation"` 三个变体就绕过去了。现在是六段递进排除：自己判的失败码 → 限流配额封禁 → 5xx → 17/32/613/2446289/invalid parameter/帖子不可用 → Meta 那句三选一歧义文案 → 才认 gone（4xx 仍看文案，否则「本来就不在了」这条正常路径走不出来）。`removeOne()` 撞闸先抛再判 gone；`isGate` 补到救援链三处 `catch`（`swap` 失败分支、重删循环、收尾删占位创意），原来它们会吞掉限流接着发下一条。同一轮还修了三处前台回归：`06/content.js` 的配额/限流判定原来挂在 `r.ok` 上，`graph()` 改成非 2xx 一律 `ok:false` 之后 `400/code17`、`400/80004`、`400/190` 三条分类全丢——现在判定与 `r.ok` 解耦，`retriable` 补 `BAD_STATUS` 与 5xx，通用失败分支认 190 并清令牌缓存；`06/popup.js` 两处直接 `chrome.runtime.sendMessage` 换成 `FBKit.sendBg`（`ensureOpsHost` 原来没超时，离屏文档被回收时面板一直停在「读取令牌中…」；离屏路径原来靠 `!r` 兜「没接收方」属碰巧对）。这些位置都是 codex 第九、第五轮只读复核（`task-9a05a0f6` / `task-19f0a6f6`）用真函数真链路跑出来的，各能用一条 `DELETE` 复现。自测 `179 → 222 项`，新增 `[2e]` 真链路 7 条（`graph → errOf → g → removeOne` 四段一起切进沙箱跑）与 `[2f]` 响应形态 10 条，`[6]` 守护补 16 条（含 codex 点名的「全绿盲区」：撤掉 `errOf` 的 status 透传，测试仍全绿）。变异验证：把 `graph` 的非 2xx 判定改回只拦 429，红 8 条（同一处变异在第九轮是 0 条红）。`tools/all.mjs --only m06` → 52 个脚本全部通过；`verify-m06-graph` 143 项；`verify-m06-offscreen` 43 项。

- [2.6.17 · 错误分类按码判，不按文案判](docs/20261125-2.6.17-错误分类按码不按文案.md)：`bg/06.js` 判「这条错误值不值得重试」以前只看文案正则（`/rate|limit|temporar|try again|请稍后再试/i`），但 Meta 的「请稍后再试 / try again」一句多用——令牌过期（`190`/`102`/`104`）、权限不足（`10`/`200`）、参数错（`100`）的回执里都带这句话。实测结果是这些错误全被判成「过一会儿再试就能过」，在删除重试链里白重试 3 次（每次 400/800/1200ms，190 还额外烧配额）；反过来 `17` + 「暂时被阻止」被同时判成账户封禁，整批白停一小时。现在**码在场就按码判**（`TOKEN_CODES` / `PERMISSION_CODES` / `MISSING_CODES` / `RETRY_CODES` 四张表），文案只在认不出码时兜底。同一条规则还堵了两处相关漏点：① **HTTP 429 有时不带 `data.error`**（限流只写在状态行上），`g()` 看到没有 `data.error` 就当成功，删除链会把一条**没删掉**的对象记成「已删除」；② 429 的正文有时正是 `route not found`，`isGone()` 光看文案就记成「本来就不在了（视为已删）」。现在 `g()` 在成功分支之前拦 429（`ok:false, code:'RATE_LIMITED'`），`errOf` 给空 code 补 `17`，`isGone` 先把限流/配额/封禁与 17/32/613 排除掉。救援链（建占位创意 / 补公示 / 换创意 / 重删）以前每个 `catch` 各写一遍「要不要往外抛」，写漏一处就吞一次封禁——`repairAdvertiser` 读账户默认公示那段就是漏的（`GET act_x` 抛无码封禁被当成「读不到默认公示」，接着发下一条 DELETE）。现在统一收进 `isGate(e)`，`runJob` 的 worker catch 也只认它。这三处都是 codex 只读复核用内存夹具试出来的（429 + `{}` 记成已删、429 + `route not found` 记成 gone、救援链吞封禁后还继续派发、以及变异里删掉 `graph()` 的 429 段测试仍全绿）。`06/content.js` 那份同名 `isAccountBlocked` 故意不动——用途不同（内容脚本判「还能不能建」，后台判「还能不能删」）。自测 `verify-bg06-job` **179 项**（新增 `[2b]` 32 条 / `[2c]` 18 条 / `[2d]` 9 条），m06 **50 个脚本**全绿。

- [2.6.16 · 建广告组时显式声明「赋能型受众标记」](docs/20261125-2.6.16-赋能型受众标记.md)：`targeting.targeting_automation.advantage_audience` 在 v18+ 是必填项，工作台从来没传过——撞上某些广告户会直接回「必须设置赋能型受众标记」，**整组广告一条都建不出来**。现在一律发 `0`（严格按表里那几列定向，不替用户扩量）。出处是鲸投真机踩坑记录 `docs/HANDOVER.md:791`「广告组 100% 建不出来」；工作台定向全部来自表里，没有「要不要扩量」这个意图，所以写死 0 而不是做成开关。另加一条守护：没开扩量就不许往 `targeting` 里塞 `flexible_spec`（两者互斥会报 `#100`）。

- [2.6.15 · 建链前先把主页读一遍](docs/20261125-2.6.15-建链前主页守卫.md)：弹窗面板一直写着「重建时会由主页守卫再拦一次」，但 `06/content.js` 里没有这道闸——`rebuildCampaign` 直接开建系列，主页读不到时（换号没给发帖权限、主页 ID 写错、BM 素材共享没授权）结构照建、到广告层才报 `code 10 · subcode 3858749`，空壳留在账户里。现在**建任何对象之前**先把这一轮要用到的主页（组上的 + 广告上的，帖子广告的主页跟着帖子走）逐个 `GET /{id}?fields=id,name`，只要有一个读不到或返回的 `id` 不是它自己，就 `fatal='PAGE_UNREADABLE'`、`out.built=false`、先 `checkpoint()` 再返回，一个对象都不建。判据只有「读得到 / 读不到」，故意不判「在不在可投放主页列表里」——那个列表是三源合并（`me/accounts` + `promote_pages` + business），任一处失败就无法断言「没有」，拿它做硬闸会把能投的户卡死（鲸投 `accountReadiness.ts` 对 `/me/accounts` 也是这个分寸）。codex 只读复审又试穿出三条并已修：表里写 `act_123` 时第一版会静默跳过（`checked:0`、一次请求都不发）——现在剥 `act_`/`page:` 前缀再查（和 `06/plan.js` 的 `stripId` 同口径），剥完还不是纯数字就**报错**而不是当「没填」；面板覆盖主页时帖子广告真正的 `postOwner` 没进守卫名单，而 `object_story_id` 是 `<owner>_<post>`，现在额外收 `a.kind==='post'` 的 `postOwner`；「主页读得到但当前身份没发帖权」形态上判不出来（`GET /{page}?fields=id,name` 照样 200），改成在注释和文案里写明边界——这道闸只保证「主页是活的、号是对的」，能不能发帖仍由 Meta 在广告层裁决。同轮补停用户识别：`billingState` 的 `canCreateAds` 加 `disable_reason !== 0`——`account_status` 是账户现在什么状态，`disable_reason` 是被哪条规矩按住的，两个字段会各自单独出现，只看前者会把「有卡但被限制」的户放过去。弹窗「支付方式」行改名「账户与支付方式」并新增停用分支，`rebuildOne` 结算段加 `PAGE_UNREADABLE`（不动存档状态——这一轮什么都没建，点重试就是真重来）。自测：`verify-m06-pages-billing` 113 项、`verify-m06-start-rebuild` 100 项、`verify-m06-resume` 30 条、`verify-m06-recovery` 23 条，m06 **50 个脚本**全绿。

- [2.6.14 · 重建计划的分组依据：Path Key > 全表有 ID > 名字](docs/20261125-2.6.14-分组按ID.md)：原来没有 `FB Path Key` 列就整表退回按名字分组，而 `Ad Set 1` 这类默认名到处都是，同名组会被并成一个（方向、预算、出价跟着串）。现在三分组键：Path Key → 整表都有 `Campaign ID`/`Ad Set ID` 时按 ID → 名字；**半覆盖就整表不切口径**（否则一个系列会被拆成两个），但明确提示「表里只有 N/M 行带 Ad Set ID」——和鲸投 0.99.54 的同一条实测对齐。`FB Path Key` 也按同一口径：只有一部分行带路径时同样退回 ID／名字，否则同一系列会被拆成两条。ID 键前缀加 `id:` 防撞 Path Key。同轮补了两处 2.6.13 的漏网：探活不再把「额度用完」当成「令牌验证成功」（多个令牌时会跳过本可用的那些），删除救援链撞 80004 也往外抛（原来被吞成单条失败，下一条 DELETE 照发）。`tools/guard.mjs` 剥注释换成逐字符状态机（正则字符类里的裸 `/` 会让正则版提前收尾、整段代码当注释留着），附 11 条夹具。同轮拿用户给的四份真表（`5ZZZ - 666.xlsx`、`巴铁`、`多语言`、`帖子`）做回归：新增 `tools/verify-m06-real.mjs` 直接跑 `buildPlan`，断系列/组/广告数与「不该出现的半覆盖提示」——20 项通过；顺带发现 `5ZZZ` 的系列名其实已被导出器加上 `（2）`…`（5）`，所以它并不是「5 个同名系列」，Path Key 在那里是抗改名的那道保险而不是唯一依据。自测 `[18]` 段 11 条，m06 **50 个脚本**仍全绿。

- [2.6.13 · 配额与限流分家](docs/20261125-2.6.13-配额与限流分家.md)：`80004`（账户调用额度用完）从限流码里移出，命中即停、不重试、不写冷却、不提示调并发——失败请求也计额度，重试只会把 `call_count` 顶得更高；已建对象留在存档，等 10–30 分钟点续建即可。同一口径顺延到后台删除链（`bg/06.js` 的 `isTransient` 会被 Meta 原话里的 `try again` 骗去重试 3 次）、探活（撞配额不再显示成「令牌不可用/未连上」）和建组前的账单探测（撞配额立即停批，不再逐条再撞）。自测 121 → 139 项（06 的 Graph 层），另加 bg06 110、探活 83、弹窗 104。

- [03 采集器按真实响应校准](docs/20261122-03-真实响应校准.md)：装进真机环境在广告资料库实跑，补上曝光取 `impressions_with_index`、花费/币种/覆盖三项解析、缺 `snapshot_url` 时按 ID 兜底；自测 10 → 15 项。

- [2.6.10 · 随机素材显式开关与广告类型隔离](docs/20261118-2.6.10-随机素材开关.md)：默认关闭，仅处理非目录多语言广告，素材池恢复与预设套用不自动开启。

- [2.6.9 · 参考 v1.8.0 修复清洗回归](docs/20261118-2.6.9-旧版清洗回归.md)：只清三个对象 ID、恢复默认重名去重、保留目录产品集原值，并修复映射被清、同名组串写及重复导出层级键丢失。

这个插件从 2.4.0 做到 2.6.8，每改一版写一份说明，攒了 200 份。现在按时间合并成 6 卷，原文一字未改，只把每份的标题降了一级。

| 卷 | 版本跨度 | 份数 | 大小 |
| --- | --- | ---: | ---: |
| [`CHANGELOG-卷1-20261104至20261106`](docs/changelog/CHANGELOG-%E5%8D%B71-20261104%E8%87%B320261106.md) | 2.4.0 → 2.5.13 | 24 | 223 KB |
| [`CHANGELOG-卷2-20261107`](docs/changelog/CHANGELOG-%E5%8D%B72-20261107.md) | 2.5.14 → 2.5.51 | 34 | 162 KB |
| [`CHANGELOG-卷3-20261108上`](docs/changelog/CHANGELOG-%E5%8D%B73-20261108%E4%B8%8A.md) | 2.5.52 → 2.5.107 | 54 | 219 KB |
| [`CHANGELOG-卷4-20261108下`](docs/changelog/CHANGELOG-%E5%8D%B74-20261108%E4%B8%8B.md) | 2.5.108 → 2.5.160 | 53 | 255 KB |
| [`CHANGELOG-卷5-20261109`](docs/changelog/CHANGELOG-%E5%8D%B75-20261109.md) | 2.5.161 → 2.5.193 | 33 | 201 KB |
| [`CHANGELOG-卷6-20261116起`](docs/changelog/CHANGELOG-%E5%8D%B76-20261116%E8%B5%B7.md) | 2.6.0 → 2.6.8 | 9 | 55 KB |

原始单文件归档在 [`docs/_archive/changelog-parts/`](docs/_archive/changelog-parts/)（200 份）。

## 卷1-20261104至20261106

- 2026-11-04 多语言语言位随机化
- 2026-11-04 导出逻辑改造
- CHANGELOG 2026-11-04 · 文案按文字系统分桶 + 跨行轮换
- 2026-11-04 第二轮：固定语言中文下拉 / 语言池认中文 / 旧链接下拉 / 文案源加两个
- 2026-11-04 语言位使用数量 + 内置文案扩充
- 2026-11-04 语言位文案随机化 + 固定语言改落备选位
- 2026-11-04 · 视频预览 / 高级区精简 / 上户巡检
- CHANGELOG · 2026-11-05 · 上户令牌与请求链路
- 2026-11-05 批量绑卡（m07）对着真站修一遍
- 2026-11-05 · 2.4.0：UI 重绘 + 现有功能优化（交付收尾）
- 2.5.0 · 导入重建、广告主公示与 01 清洗
- 2.5.1 · 删除广告能删干净、扫描进度不再横跳
- 2.5.2 — 语言位不再丢、链接替换不再静默、素材预检改成实话
- 2.5.3 · 按 Codex 决策清单修的第一批
- 2.5.4 · 扩展卡片上的黄色「警告」清掉，顺手收掉创意降级的悬空标签
- 2.5.5 · 导入进户收口：广告主、素材、语言、删除
- 2.5.6 —— 368 账户封锁、主页多源、降级链不再火上浇油
- 2.5.7 —— 导入上户页重排
- 2.5.8 · 视觉统一
- 2.5.9 — 三种广告形态都能导入 + 实机验证
- 2.5.10 · 下载通道修复 + 广告主记忆
- 2.5.11 · 广告主候选去重 + 真机验证记录
- 2.5.12 · 名字不用改了：FB Path Key
- 2.5.13 · 跨户守卫 + 真机第一次跑通 20/20

## 卷2-20261107

- 2.5.14 · 绑卡页匹配修正（`/latest/billing_hub`）
- 2.5.15 · 文案三病：标题空着、说明等于正文、固定语言不随机
- 2.5.16 · 被拒口径（未投放也算）+ 绑卡三项校验
- 2.5.17 · 未知写入不误认 + 绑卡三项校验闭合
- 2.5.18 · 一份表批量建到多个户 + 文案/语言/素材随机性
- 2.5.19 · 结果未知时不再乱认对象 + 账户封锁真正拦住并发
- 2.5.20 · 链接识别 + 三处收口
- 2.5.21 · 后台统一封锁 + 救援链收口 + 多广告主口径
- 2.5.22 · 一次点击只冒一次 click + 详情路径对账
- 2.5.23 · 开跑前体检
- 2.5.24 · 回查创意改成「包含」比对
- 2.5.25 · 体检的八处错 + 重建守卫的 act_ 前缀
- 2.5.26 – 2.5.30 · 认领证据收窄
- 2.5.31 · 认领要比投放状态
- 2.5.32 · 续建时的对象归属
- 2.5.33 · 归属检查提前 + 并发占位
- 2.5.34 · 广告组归属 + 冲突要说清
- 2.5.35 · 旧存档的「已完成」不再算数
- 2.5.36 · 旧完成状态的两条旁路
- 2.5.37 · 计划快照与真机对账
- 2.5.38 · 真机实例一条命令起
- 2.5.39 · 批量建户终于有测试了
- 2.5.40 · 02 选页与 03 选源补测试
- 2.5.41 · 标签管家清扫判据补测试
- 2.5.42 · 报表助手模板应用链补测试
- 2.5.43 · 工作集存档与恢复补测试（顺手修一个空窗口 bug）
- 2.5.44 · 页面扫描补测试（抓到一个空海报 bug）
- 2.5.45 · 落盘文件名补测试（修一个隐藏文件 bug）
- 2.5.46 · 下载任务收尾判定补测试
- 2.5.47 · 报表助手「把模板应用到一个户」补测试
- 2.5.48 · 下载中心显示映射补测试
- 2.5.49 · 绑卡文本解析与卡号自检补测试
- 2.5.50 · 时区下拉里那两个叫不上名字的城市
- 2.5.51 · 下载器弹窗里那个「已完成 87%」

## 卷3-20261108上

- 2.5.52 · 两个下载入口，同一个名字
- 2.5.53 · 绑卡那 600 毫秒里会发生什么
- 2.5.54 · 并发数填 -1，队列就不动了
- 2.5.55 · 按钮卡在「…」
- 2.5.56 · 消息层 124 行的地基
- 2.5.57 · 两个公共库
- 2.5.58 · 虚拟表格与「点第 3 行选中了别人」
- 2.5.59 · 后台路由补测试
- 2.5.60 · 下载的四段降级链
- 2.5.61 · 02 的令牌 / 分页 / 批量应用
- 2.5.62 · 01 的解析与归一化（74 项）
- 2.5.63 · 回归门槛自己也会瞎
- 2.5.64 · 语言位的三处细节 + 验收文档对齐
- 2.5.65 · 账单页的下拉挑选
- 2.5.66 · id 拼错的静态检查
- 2.5.67 · 离屏执行体：取消会发两条 error
- 2.5.68 · 流媒体引擎（441 行，之前零测试）
- 2.5.69 · 素材文件夹钩子（174 行，之前零测试）
- 2.5.70 · 绑卡填表层（58 项）
- 2.5.71 · 标签管家面板（67 项）
- 2.5.72 · 01 里几个小函数（47 项）
- 2.5.73 · 导入的第一道门（编码与 CSV 解析）
- 2.5.74 · 引擎的列分类与广告树（49 项）
- 2.5.75 · 块状导出修复与自动模式判定（33 项）
- 2.5.76 · 自己写的 xlsx（零依赖，46 项）
- 2.5.77 · 导出的最后一道加工：去重、路径键、三层改名、高级设置（67 项）
- 2.5.78 · 多语言语言位随机化（83 项）
- 2.5.79 · 素材随机化（60 项）
- 2.5.80 · 引擎出口层：体检、合并、链接替换、素材映射（83 项）
- 2.5.81 · 语言位文案随机化（79 项）
- 2.5.82 · 块状导出的文案区块切分（27 项）
- 2.5.83 · 01 的树与处理报告（63 项）
- 2.5.84 · 静态体检补一条：同一页里的重复 id
- 2.5.85 · 表里的字 → Graph 请求体：每一步转换（108 项）
- 2.5.86 · 验收状态文档对齐到现在的实测
- 2.5.88 · 标签管家弹窗：把整个 IIFE 跑起来测
- 2.5.89 · 01 工作台整个页面跑在假 DOM 上（41 项）
- 2.5.90 · 素材文件夹钩子（41 项）
- 2.5.91 · 03 的卡片定位与候选源（33 项）
- 2.5.92 · 绑卡的 DOM 查找层（67 项）
- 2.5.93 · 02 的「读当前账户」（33 项）
- 2.5.94 · 02 的「应用到一个户」这层壳（21 项）
- 2.5.95 · 下载中心面板：分流 / 设置 / 广播（34 项）
- 2.5.96 · 绑卡失败时用户能不能看懂（42 项）
- 2.5.97 · 把结果讲给用户听（48 项）
- 2.5.98 · 测试脚本自己也会骗人
- 2.5.99 · 两个下载入口还是对不上（codex 复核抓到的三个真问题）
- 2.5.100 · 把 codex 复测的边界钉进测试
- 2.5.101 · 计划层的三个小函数（36 项）
- 2.5.102 · 03 的面板与批量条（67 项）
- 2.5.103 · 06 读账户现状（23 项）
- 2.5.104 · 说明文字里的「应付余额达到 100 美元」
- 2.5.105 · 设默认卡（31 项）
- 2.5.107 · 共享容器与跨卡菜单（codex 复核的七个问题）

## 卷4-20261108下

- 2.5.108 · 一条 `!==` 放过去的那次误点
- 2.5.109 · 绑卡那条主流程（55 项）
- 2.5.110 · 下拉与三项设置
- 2.5.111 · 企业信息核对（`fixBusinessInfo` / `closeDialog`，64 项）
- 2.5.112 · 抽屉里的 87%，还有我踩了自己一次
- 2.5.113 · 面板切换与高级区折叠
- 2.5.114 · 悬浮按钮与队列抽屉
- 2.5.115 · 绑定层（89 项）
- 2.5.116 · 06 的 Graph 请求层（107 项）
- 2.5.117 · 令牌读取链（82 项）
- 2.5.118 · 巡检判据：什么才算「该删的广告」（91 项）
- 2.5.119 · 批量删广告（58 项）
- 2.5.120 · 扫描与救回（91 项）—— 顺带修一个真 bug
- 2.5.121 · 广告主候选（55 项）
- 2.5.122 · 认领刚建出来的对象（68 项）
- 2.5.123 · 建对象的编排层（75 项）
- 2.5.124 · 创意的降级链（65 项）+ 我第三次覆盖了自己的测试文件
- 2.5.125 · 降级链是怎么生成的（49 项）
- 2.5.126 · 重建计划的快照（51 项）
- 2.5.127 · 上户弹窗的解析层（98 项）
- 2.5.128 · 补公示身份与清理占位创意（44 项）
- 2.5.129 · 兜底写在文件末尾等于没写
- 2.5.130 · 从一个素材文件夹里读出素材（53 项）
- 2.5.131 · 并发重建的协调层（48 项）
- 2.5.132 · 上户弹窗的流程层（94 项）
- 2.5.133 · 复制广告到另一个户（65 项）
- 2.5.134 · 运行期小件（53 项）
- 2.5.135 · 地区监管身份（39 项）
- 2.5.136 · 主页与账单（62 项）
- 2.5.137 · 三种创意构建（70 项）
- 2.5.138 · 读导出表（39 项）
- 2.5.139 · 按 codex 第三轮报告加强夹具（前半）
- 2.5.140 · 按 codex 第三轮报告加强夹具（后半：copy / popup-flows）
- 2.5.141 · BM 的素材文件夹与诊断（71 项）
- 2.5.142 · 拉「已验证广告主」候选的编排（58 项）
- 2.5.143 · 批量删除的主流程（65 项）
- 2.5.144 · 主页下拉（32 项）
- 2.5.145 · 诊断面板（26 项）
- 2.5.146 · 弹窗接线（88 项）
- 2.5.147 · 重建前的闸门（82 项）
- 2.5.148 · 续建循环里的三个小件（41 项）
- 2.5.149 · 续建主循环（84 项）
- 2.5.150 · 表格列与素材来源（77 项）
- 2.5.151 · 五个收集函数（55 项）
- 2.5.152 · 读文件的入口（59 项）
- 2.5.153 · 重解析与防抖（57 项）
- 2.5.154 · 分批打包与示例数据（42 项）
- 2.5.155 · 界面回填（69 项）
- 2.5.156 · 链接与语言的界面文案（63 项）
- 2.5.157 · 树列、状态条与素材库（97 项）
- 2.5.158 · 问题清单与素材库下拉（85 项）
- 2.5.159 · 权限申请、停止轮询与采集页面素材（53 项）
- 2.5.160 · 表格实例与整页重画（34 项）

## 卷5-20261109

- 2.5.161 · 导出流水线（88 项）
- 2.5.162 · 变更对比与处理报告（137 项）
- 2.5.163 · 高级选项区的所有事件（93 项）
- 2.5.164 · 真正的导出动作（64 项）
- 2.5.165 · 文案生成的三条路（78 项）
- 2.5.166 · 从业务后台抓素材（76 项）
- 2.5.167 · 导出前预览（62 项）
- 2.5.168 · 拖进来的文件怎么变成表（51 项）
- 2.5.169 · 树列渲染与启动（72 项）
- 2.5.170 · 02 弹窗的三块渲染（111 项）
- 2.5.171 · 02 弹窗的导入流程（94 项）
- 2.5.172 · 下载执行体的三个函数（104 项）
- 2.5.173 · 下载进度跟踪（69 项）
- 2.5.174 · 存储与队列调度（78 项）
- 2.5.175 · 02 批量入口与连接（76 项）
- 2.5.176 · HLS/DASH 清单解析（73 项）
- 2.5.177 · bg03 下载队列（87 项）
- 2.5.178 · 04 弹窗剩下的十一个函数（167 项）
- 2.5.179 · bg03 的存储层与探测（103 项）
- 2.5.180 · 链接替换规则的事件接线（70 项）+ 一个真 bug
- 2.5.181 · 扫页面 / 找当前页 / 发通知（55 项）
- 2.5.182 · 存模板与批量横幅
- 2.5.183 · 覆盖率闸门
- 2.5.184 · 闸门扩到全仓
- 2.5.185 · 时区与扫描判定
- 2.5.186 · 标签管家与删除执行体
- 2.5.187 · 流解密与分片
- 2.5.188 · xlsx 下层七个零件
- 2.5.189 · 素材种子与整列操作
- 2.5.190 — 语言位的十个小零件
- 2.5.191 — 文案小零件（109 项）+ 存量缺口清零
- 2.5.192 — 修掉 xlsx 里的两个真 bug
- 2.5.193 · 测试太薄也算红，假绿的五个洞补上

## 卷6-20261116起

- 2.6.0 · 08 违规通知清理（被动技能）
- 2.6.1 · 对象引用恒清 + 语言开关每次归零 + 规则分层
- 2.6.2 · 类型保真：账户级引用默认全保留
- 2.6.3 · 撤回 2.6.1 / 2.6.2 的默认值：清回来，映射补全
- 2.6.4 · 素材声明列必须跟素材一起清
- 2.6.5 · 素材不跟账户级引用一起清（修 Additional Body 数据不匹配）
- 2.6.6 · 素材清理独立开关与配置接线
- 2.6.7 · 验收 2.6.6：删掉空壳选项、挡住残留值
- 2.6.8 · 绑卡前先认清哪些户还没绑卡
