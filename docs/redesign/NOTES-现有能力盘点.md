# 现有能力盘点（给「导入上户」重设计用）

> 这份是我（执行方）在派单给 Codex 之外，自己把代码翻了一遍得出的**可用积木清单**。
> 目的：让设计稿只在真实存在的积木上组合，而不是许愿。

## 一、执行体跑在哪儿（很重要，别搞错）

`io/off.html`（离屏文档）同时挂了三样东西：

```
<script src="../lib/stream.js"></script>
<script src="off.js"></script>
<script src="../shared/js/messaging.js"></script>
<script src="../shared/js/module-06.js"></script>
<script src="../06/content.js"></script>
```

`io/off.html` 第 12-23 行原文：

> 06 的上户执行体也挂在这里。离屏文档是唯一一个「不会休眠、又没有界面」的执行环境：
> service worker 会被 Chrome 掐掉，重建跑到一半就断；扩展自己的后台页签会出现在标签栏里，
> 用户能关掉它。离屏文档两个问题都没有。Chrome 只允许一个离屏文档，所以下载和上户共用这一个。
> 它的顶层只注册 onMessage（前缀 m06o），不碰这里的 DOM，互不干扰。

⇒ **上户执行体不是 content script，是离屏扩展页。** 这一点决定了：
- 它有 DOM、有 `URL.createObjectURL`、有 `Blob`；
- 它没有 `chrome.downloads`（`io/off.js` 注释：实测 `Object.keys(chrome) = [csi, loadTimes, runtime]`）；
- 它的每条 Graph 请求仍走 `self.FBKit.sendBg` → 后台代发（`io/off.html` 注释明写：
  漏了共享消息层，所有请求都会回 `NO_KIT`「共享消息层没加载」，界面看起来就像没登录）。

## 二、已经能下载视频（关键新发现）

`lib/stream.js` 提供 `self.FBStream.downloadStream(kind, url, { signal, onProgress })`，
返回 `{ blob, ext, bytes }`。`io/off.js:61` 就是调它，然后 `URL.createObjectURL(res.blob)`。

`io/off.js` 头部注释：

> 为什么需要它：service worker 里 typeof URL.createObjectURL === 'undefined'，
> 原来在 bg/04.js 里直接 createObjectURL(blob) 会抛 TypeError，HLS / DASH 这类需要合并分段的下载 100% 失败。

⇒ **「把视频字节拿到本地」这件事，项目里已经有现成实现**，而且是给 FB 视频流用的
（HLS / DASH / 直接 mp4 都吃）。它跟「上户」共用同一个离屏文档，就在同一个 JS 上下文里。

这意味着「重新落地视频」这条路比我原先估计的通：
1. 想办法拿到源视频的可播地址（`GET /<video_id>?fields=source` 或
   `browser_native_hd_url` / `browser_native_sd_url` / `playable_url`）——**这一步未验证，被 code 4 挡住了**；
2. 用 `FBStream.downloadStream` 把字节拿到 Blob；
3. 把字节送进目标户的 `POST /act_X/advideos`。

第 3 步的障碍：后台请求代理只支持 `application/x-www-form-urlencoded`（见下），
视频二进制塞进 urlencoded 字段不现实。所以第 3 步要么找 `file_url`（需要第 1 步拿到的地址能被 Meta 拉，
而 fbcdn 的地址通常带签名、且可能不允许第三方拉），要么在离屏页里绕开代理自己发 multipart。
后者要单独验证：离屏页是扩展页，有 `host_permissions` 里的 `https://graph.facebook.com/*`，
理论上可以直接 `fetch` 而不走代理——但 `io/off.html` 注释说绕了会回 `NO_KIT`，那是针对走 `FBKit` 的路径，
不是禁止离屏页自己发请求。**这条要实测，不能拍脑袋。**

## 三、硬约束：后台代理只吃 form-urlencoded

`bg/06.js` 请求代理（约 bg/06.js:140-200）POST/DELETE 分支写死：

```js
init.headers['content-type'] = 'application/x-www-form-urlencoded';
init.body = body.toString();   // body = URLSearchParams，由 encode() 生成
```

GET/DELETE 把 `access_token` 拼 query；POST 里 `access_token` **最后** set，
保证是「这一次投递实际用的那一枚」（注释：曾因放在最前被 `msg.body`/`qsIn` 里的 access_token 覆盖，
导致请求层以为发 B 线上发 A，190 查不出来）。超时 `Math.min(msg.timeout, 60000)`，默认 `TIMEOUT = 20000`。

## 四、图片上传的现成先例：base64 塞表单字段

`06/content.js:3316 async function uploadImage(act, bytes, name, runId)`：

```js
POST act_X/adimages   body: { bytes: <base64 串>, name }
// 响应 { images: { "<文件名>": { hash, url } } }，取第一个带 hash 的
```

配套：
- `thumbKey(act, videoId, url)` / `uploadInFlight` Map（按「户+视频+地址」防重复上传）
- `thumbGen` 代数守卫（防旧请求晚回写脏缓存）
- `downloadImage(url)` 必须走 `sendToBackground({ __m:'m06', type:'imageBytes', url }, 30000)`
  ——内容脚本直连 CDN 会 `Failed to fetch`

⇒ 图片这条路是「远端→base64→表单字段」全通的。视频不能照抄（体积差几百倍，且 urlencoded 不适合），
但证明「表单字段塞二进制字符串」这个手法在本项目里是被 Meta 接受过的。

## 五、探活只能当提示，不能当判决（踩过的坑）

`06/content.js:3374-3380` 注释原文：

> 2.7.13：这里原来在「问不到视频」时直接抛错（VIDEO_UNREADABLE），把这条广告判死在封面这一步。
> 2.7.12 已经把建广告那里的同一判据撤了，这一处漏了——于是 2.7.12 之后批量照样全灭，报错还指向封面。
> 现在不问了：素材库共享进来的视频常常 GET 不到、建创意却能用
> （2026-11-26 实测：5ZZZ.xlsx 的 24 个视频 GET 全 100/33，拿其中一个带 image_hash 建创意直接 200）。
> 真不能用的话，Meta 会回 2013004，那才是能下结论的证据。

`06/content.js:4021`、`06/content.js:4987` 同样说明：商用素材库共享的视频不挂在 `act_X/advideos` 下，
读不到却能用。

⇒ **任何「先探活再决定建不建」的设计都是错的。** 体检只能提示，判决只认 Meta 建创意时的
`code 100 subcode 2013004`。

## 六、预检（runPreflight）现在的行为

`06/content.js:3930-4060`：
- 取 `adVideoIds(ad)` 并集（广告级 + 每个语言位），与建创意时的取值规则一致；
- 只探前 20 条（`const probe = adsAll.slice(0, 20)`），`mapLimit(probe, 6, ...)` 六并发
  （实测串行 20 条 25.2 秒 vs 限 6 并发 5.2 秒）；
- 三分类：`dead`（明确读不到）/ `unsure`（没问到，网络抖动）/ `swapped`（改用 Permalink 里那个视频号，会就地 `swapVideoId`）；
- `dead` 记进 `out.unreadableVideos`，**不是** `badVideos`——`badVideos` 语义是「Meta 明确不让用」，
  混用会出「15 个视频不让用、跳过 0 条」这种自相矛盾文案（2026-11-27 用户截图抓到）；
- 结论：**不据此跳过任何广告**，照建，Meta 拒了才算真不行。

`mediaIndex(act)` 只读 `act_X/advideos` + `act_X/adimages` 建只读清单，
记 `videosOk/imagesOk/videosPartial/imagesPartial`，`ok = videosOk && imagesOk`，失败不进缓存，**不上传任何素材**。
`!media.ok` 时也会明说「只读到部分」。

## 七、主页 / 像素 / IG 的既有处理

- `06/content.js:2496-2523` `pagesList`：源 1 `me/accounts`（含 `instagram_business_account{id,username}`），
  源 2 `act_X/promote_pages`（400 属正常，不记错），把「该户已添加」排序靠前。
- `06/content.js:2527-2552` `billingState(act)`：`canCreateAds` 需同时满足
  `account_status===1 || ==null`、`disable_reason` 为 0/null、有 funding 或预付费有余额；
  注释说明 codex 用 `{account_status:2, is_prepay_account:true, balance:'0'}` 复现过「判 ✓ 却一条一条被拒」。

## 八、MAIN world 请求拦截已有先例（架构可行）

`manifest.json` 的 content_scripts 里有两条 `world: "MAIN"`：

```json
{"matches":["https://business.facebook.com/*"],"js":["06/folder-hook.js"],"world":"MAIN","run_at":"document_start"}
{"matches":["https://www.facebook.com/*","https://web.facebook.com/*"],"js":["08/notif-net.js"],"world":"MAIN","run_at":"document_start"}
```

`06/folder-hook.js` 头部注释：Graph 没有「按商用素材文件夹读资产」的边
（`/{folder}/assets` 不存在、`/creatives` 不支持 `creative_folder_id` 过滤），
所以只能拦 fetch/XHR，挑带 hash / video_id 的 JSON，用 `window.postMessage({__m:'m06cap', ...})`
递给隔离世界；`HASH_RE=/^[0-9a-f]{32}$/i`、`VID_RE=/^\d{6,20}$/`；
明确「不读 cookie、不发请求、不改请求内容」。

接收端在 `06/content.js:5482` 起（`snapshotRequest` 发在 `06/content.js:5527`）。
`manifest.json` 的 `web_accessible_resources` 目前是 `null`。

⇒ 「旁听 Ads Manager 批量导入接口」在架构上可行。
但**「旁听取证」≠「重放复刻」**：能拿到请求长什么样，不代表能重放（CSRF token / 时间戳 / 内部签名都可能带）。

## 九、当前 Graph 侧状态（阻断一切真机验证）

`.tmp/fb9.mjs` 与 `.tmp/rl.mjs` 复核：整个 Graph 被
`(#4) Application request limit reached, type OAuthException, is_transient true, code 4` 限死，
**连 `GET /me` 都 403**。所以：
- `GET /<video>?fields=source` 能否拿到源视频直链 —— **未知**；
- 三个测试户能否正常建 campaign / adset（不含视频）—— **未知**。

凡是依赖真机复测的结论，设计稿里必须写成「待验证项 + 验证方法」，不能写成既定事实。
