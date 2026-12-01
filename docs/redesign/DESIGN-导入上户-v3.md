# 导入上户 v3 设计

日期：2026-11-28。交付范围：设计；本文件不代表产品已改造或真机链路已跑通。

## 1. 结论、证据和验收边界

**唯一推荐：保留 Graph 按表重建和四步框架，默认走“表内封面来源 → 图片字节 → POST act_X/adimages → image_hash → 引原 video 建完整创意/广告”。** 不先下载或重传视频，不以视频 GET/账户素材清单作为建广告门槛。视频落地是可选增强；当前 v21 app/token 的源视频文件地址路径已实测没有可用输出，默认关闭。[F4][C2][C3]

运行时顺序固定为：①解析封面并在目标户上传；②保留完整原视频/语言结构真实创建；③收到真实素材/身份错误，按错误类别补料或旁听原生导入取证，再续建受影响项。封面上传失败可原样使用表内 URL，不砍语言/标题/CTA。旁听不自动重放，缺视频 GET 可见性也不触发强制视频落地。[F1 §八][F4]

### 1.1 证据索引

下文方括号为依据；“设计决定”表示本稿规定的行为，不冒充已验证的 Meta 行为。行号以本次读取的工作区为准。

| 标记 | 来源及其证明的内容 |
|---|---|
| F1 | [BRIEF-导入上户-重设计.md](BRIEF-导入上户-重设计.md) §一至九：五表、三个目标户、286 个视频探测、手动导入新建 video、六条历史口径、五个问题。全部已确证事实按此固定。 |
| F2 | [NOTES-现有能力盘点.md](NOTES-现有能力盘点.md) 8–55、59–86、88–117、127–156：离屏宿主、流下载积木、代理编码限制、探活口径、MAIN world 先例及当前 code 4。 |
| F3 | 本次早期补充：source 查询及 `/me` 曾被 code 4 挡住，离屏 multipart 待实测，旁听与重放分开；其中 source/三户基础创建的未知状态由后来的 F4 更新，早期 A→B→C 优先级也被 F4 替代。 |
| F4 | 本次最终真机补充（用户已核实）：五表各首行在三目标户完成 campaign→adset→adimage→adcreative→ad；B555-1/2 视频 GET 全不可读仍成功；目标 85/86 promote_pages 空仍建成；当前 app/token 的 source 不返回、网页可播字段不是 Graph 字段；封面同内容跨户同 hash；源户 adimages 可取回 B555-1 封面；ABO 缺 sharing flag 回 4834011。测试广告已清理，三户 ads/campaigns 回读为空。详见 §1.2。 |
| H32 | [2.7.32](../20261128-2.7.32-多语言这条路本来是好的.md) 23–43：产品完整多语言 spec 真建成功；125–140：手动导入十个新 video 的 `created_time=2026-11-27T20:26:06`，缩略图不是视频。 |
| H31 | [2.7.31](../20261128-2.7.31-多语言不许退回单语言.md) 4–42、54–98、113–142：不退单语言、对象可见性差别、`Single Video` 不代表单语言。 |
| H30 | [2.7.30](../20261128-2.7.30-表里的IG号挂不上.md) 20–35、55–92：IG 单查 200 仍挂不上，不带 IG 可建；重试同一 nodeKey；114–125 的限制由 H31/H32 后续证据补充，不能照搬早期根因。 |
| H26 | [2.7.26](../20261127-2.7.26-最大程度复原原表.md) 28–85、92–141、143–151：三层状态、显示链接真实落点、折叠摘要与分层进度。 |
| C1 | `06/plan.js:644–700,708–818,958–1167,1200–1324,1389–1546`：语言位、层级键、对象引用、预算、排期及已有自动降级。 |
| C2 | `06/content.js:1231–1296,1885–2056,2247–2310,2869–2933`：api/getAll、单/多语言 spec、删字段重试和错误提示。 |
| C3 | `06/content.js:2970–3000,3075–3106,3219–3295,3316–3451,3841–3915,4980–5012,5038–5060,5114–5122,5285–5299`：清单、探活、封面、节点存档、内联创意与验货。 |
| C4 | `06/popup.js:1138–1235,1316–1367,1549–1655,1974–2056,2115–2150,2939–2995`；`06/popup.html:114–305`：当前读表、体检、覆盖值、自动换主页/换目标、四步与执行控件。 |
| C5 | `bg/06.js:140–181,1020–1080,1154–1175`；`io/off.html:8–26`；`io/off.js:8–20,53–77`；`manifest.json:6–34`：代理、串行认领、离屏宿主及域名权限。 |
| C6 | `lib/stream.js:149–191,296–378,381–438`；`03/ad-parse.js:61–75`：HLS/DASH 下载实现及页面可播字段。当前 `downloadStream` 没有直接 MP4 分支，DASH 挑一个 Representation，不等于保证音视频复用。 |
| C7 | `06/folder-hook.js:1–9,114–172`；`06/content.js:5482–5534`；`manifest.json:50–64,83–92,132–143`：MAIN fetch/XHR、postMessage、document_start 先例。 |
| C8 | `06/content.js:2370–2522,2527–2551,4538–4599,4653–4788,4791–4860`：对象清单、账户状态、预算模式、版位、组及 promoted_object。 |
| P | `.tmp/probe3.json`（原 `.tmp` 调试产物，已清理） 顶层 `w2/w3/b555_2/b555_1/b555_3`；预算分别在 88–94、345–353、472–478、613–621、795–801，Permalink 分别在 78、274–335、462、568–603、752–785。仅为列值聚合，不代表逐系列关联。 |
| D1 | Meta 官方 [Ad Account / advideos](https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/advideos)：上传参数 `file_url`、文件 `source`、分块 `upload_phase/upload_session_id/video_file_chunk`，返回 ID。经 Context7 查阅。 |
| D2 | Meta 官方 [Video Ads](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/videoads/fbvideoads)：`status.video_status` 及 uploading/processing/publishing phases。索引示例是 v27.0，不据此断言 v21.0 全部字段已真测。 |
| D3 | Meta 官方 [Video metadata/source](https://developers.facebook.com/documentation/ads-commerce/marketing-api/brand-safety-and-suitability/content-delivery-report)：`source` 为视频文件 URL，`picture` 为缩略图，`permalink_url` 为页面。文档能力不等于当前令牌能读。 |
| D4 | Meta 官方 [Python Business SDK advideo.py](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/advideo.py) Field/_field_types 包含 `source,picture,format,status,file_url`；[video_uploader.py](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/video_uploader.py) 为 start/transfer/finish 和编码等待的实现参照。SDK 出现字段不保证 GET 返回文件地址。 |

### 1.2 固定事实与证据适用范围

BRIEF 的历史真机事实仍成立：手动导入那批十个 video 为新对象且同秒创建；这说明原生导入有重新落视频能力，**不说明插件每次引用源 video 都必须重传**。本次 F4 已直接证明：当前首行建链的关键修复是封面，不是先使视频 GET 可见。[F1 §四][H32:125–140][F4]

| 表 / 首行源 video | 表中视频 GET 可读性 | 首行 adimages 结果 | 用户提供的成功 adcreative 样例 |
|---|---|---|---|
| Winpkr-code03-3 / `1900000000000049` | 120/120 | 200，`96a7225cb27f7eca6ff92a84266e90d8` | 200，`1900000000000080`，ad 200 |
| Winpkr-code03-2 / `1900000000000069` | 3/39 | 200，同上封面 hash | 200，`29725674223694376`，ad 200 |
| B555-2 / `1900000000000085` | 0/43 | 200，`36bd57c7b61fb9c52c4933fb44d3f172` | 200，`1900000000000050`，ad 200 |
| B555-3 / `2900000000004920` | 34/64 | 200，`33fefa02a658d23aa33fb54c0707555b` | 200，`3132852593585693`，ad 200 |
| B555-1 / `1900000000000032` | 0/30 | 200，`10db45e0aec852a929a58efc3c9aef45` | 200，`1900000000000030`，ad 200 |

五表各取首行、三个户各跑一遍的链路已经成功；测试广告已删除，三户 ads/campaigns 回读为空。[F4] 此证据覆盖首行建链和封面补齐，不冒充五张整表、多语言所有 Additional 槽位、ACTIVE 投放与全部字段等价都已验收；多语言必须继续保留完整 spec，并按 §6 验货。[F1 §八][H31][H32]

其他确定事实：[F4]

- 当前 app/token：`GET /<video>?fields=id,source` 返回 200 但仅 `id`，没有 source；`playable_url` 和 `browser_native_hd_url/browser_native_sd_url` 作为 Graph 字段返回 nonexisting field；`picture` 是 160×160 JPEG。**这些子路已得答案，不再列为“source 能否读取待验证”。** 页面自己响应中的同名字段仍可旁听，但不保证存在。
- 两个 promote_pages 为空的户也能用 `page_id=100000000000001`：85 创意 `1900000000000078`→ad 200，86 创意 `1900000000000094`→ad 200。至少已证明 PAUSED 创建可用，不以列表为空阻断。
- `200000000000004` 未列入三个目标户的像素清单，但为真实像素（XY巴基斯坦，owner_business=`737545185208492`）。保留原值提交，让建组真实返回裁决，不换目标/像素。
- B555-1 的 `<源户act>:<md5>` 里前缀是源户 `1900000000000046`；操作号 token 可查询该源户 adimages，回 200，URL 可下载到 313157 字节 JPEG；这个已成功样本不另要求切源户 token/先确认源户管理员权限。
- 同张图分别传三个户，hash 均为 `10db45e0aec852a929a58efc3c9aef45`。图片内容与 hash 缓存跨户共享；“未经目标户上传就直接引用该 md5”尚未测试，仍留 V1。
- ABO 系列不带 `is_adset_budget_sharing_enabled` 回 `100/4834011`，补 false 后 200。当前源码 `06/content.js:4584–4597` 已有说明和统一发送 false，v3 **复用而非重复新增**。w3/B555-1 的系列预算空、组有预算的行命中；P 还含系列预算非空值，预算模式仍逐系列按实际行确定。

P 的 `b555_1.pixels` 是 `200000000000001`，F1 §三写 B555-1 使用 `200000000000004`。本稿按 F1 的已核实匹配结论处理，不用 P 推翻事实卡；执行按实际所选文件逐格展示原值，列表未列出仍不是阻断。[F1][P][F4]

## 2. 问题一：封面链为默认，原视频直接引用

### 2.1 默认执行链与素材不变量

**默认不落地视频，先解决封面，再使用表内原 video 引用。** F4 的 B555-1/2 已推翻“源视频读不到就必败”的推论。这个首行单视频建链的实际拦路错误为 `HTTP 400 / code 100 / subcode 1443226`：`video_data` 缺 `image_hash` 或 `image_url`；不能把它解释成视频无权限。[F4][C2:1894–1915]

每行保留 `rowKey`、原始列、各语言 video、封面和引用来源，形成不可变 SourcePlan；封面解析结果放执行结果。多语言每位使用自己的 Additional Video 和 Additional Thumbnail，不因主视频成功而略过其他位，也不因某一位缺素材删掉该位。单语言用 `video_data.image_hash/image_url`；多语言用 `asset_feed_spec.videos[].thumbnail_hash/thumbnail_url`，不能误把 `video_data` 字段塞入 asset_feed_spec。[C1:644–700][C2:1954–2056][F1 §八]

### 2.2 三档封面来源，顺序固定

| 优先级 | 来源与调用序列 | 成功结果 / 失败后动作 | 依据 |
|---|---|---|---|
| 1 显式 Thumbnail URL | 默认位 `Video Thumbnail URL`；Additional 位 `Additional Video N Thumbnail URL` → 下载图片字节 → `POST /act_X/adimages`，urlencoded body `{bytes:<base64>,name}` | 取响应 `images[返回文件名].hash`；下载/上传失败记原因后继续第 2 档或第 3 档。同视频不同显式 URL 分别处理。w2/w3/B555-2/B555-3 有该来源。 | F4；C3:3316–3341。 |
| 2 Image Hash 回源 | 读取 `<sourceAct>:<md5>` → `GET /act_<sourceAct>/adimages?hashes=["<md5>"]&fields=hash,url,name` → 按返回 hash 精确匹配该图 → 下载 URL → 仍通过 adimages 上传目标户 | 返回目标上传回执与 hash。B555-1 的源户为 `1900000000000046`，操作号 token 已证实取得 313157 字节 JPEG；没有前缀时先查已有来源映射/目标已确认图，不编源户，不把目标户误当源户。 | F4；C1:218–233；C3:3425–3438。 |
| 3 直接 URL 引用 | 上述拿字节/落地失败，但表里仍有该槽位的原 Thumbnail URL → 不改地址，单语言 `video_data.image_url=<原URL>`；多语言 `videos[].thumbnail_url=<原URL>` | 由 Meta 实际拉图并裁决。这里“直接用表内 URL”是传输降级，不是新增第三种视频上传协议。URL 本身空时此档无输入，明确报缺封面。 | F4；C2:1905–1907,2018–2022。 |

三个来源均没产出可用封面时，报错要定位到**广告行、语言位及具体列**：例如“第 12 行默认位缺 `Video Thumbnail URL` 且 `Image Hash` 为空”；“第 8 行 Additional 1 的 `Additional Video 1 Thumbnail URL` 下载失败，`Additional Image 1 Hash` 无可回源信息”。列存在但地址失效、图片上传失败、回源查不到、完全空值分开报，保留真实 detail，不能只甩 1443226 或说“视频不可读”。[F1 §八.6][F4]

若表有明确 Thumbnail 与 Image Hash 两种来源，Image Hash 回源图只有在内容证据相同或显式选择后才替代坏 URL；否则第二档仅形成候选并显示差异，不悄悄换图后计为原样。空 Additional 封面只按已验证的原生继承规则使用同 video 的默认封面，不拿另一个语言、另一个视频的图顶上。[C2:1853–1867][C3:3021–3026；设计决定]

原视频的 `/thumbnails?fields=uri,is_preferred`、`picture` 保留为用户触发的“补封面”工具，**不自动插入默认三档**。三档失败后该条显示待补图；用户触发工具取得候选并选择后，作为显式补料重新体检/上传，不需重建已成功广告。工具查询失败不宣称视频无效。自动选帧和 160×160 `picture` 都与原表显式图不同，记录来源和待对照状态；多语言无封面不擅自砍语言，按 §4.3 与原生样本核对空值语义。[C3:3390–3405][F4][C2:2011–2022；设计决定]

### 2.3 具体 Graph 创建顺序

1. 按目标户读取有效计划，解析每个实际素材槽位的封面。源视频 GET、目标 advideos 清单均为可省略诊断，不在关键路径排队等探活。[F4][F2 §五]
2. 执行三档封面链；图片字节下载复用 `downloadImage`，上传复用 `uploadImage`。后台代理的 `application/x-www-form-urlencoded` 正好支持 adimages 的 base64 `bytes`，无需改成 multipart。[C3:3316–3341][C5:151–159]
3. Campaign 按预算模式创建；ABO 必须显式 `is_adset_budget_sharing_enabled=false`，再建 adset（像素/目标不因清单缺失而改写）。五表首行三户已验证基础链；保持具体字段仍按表。[F4][C8:4584–4597]
4. 单语言以**原 video ID + 已得 image_hash** 构造 `object_story_spec.video_data`，建立 adcreative 后建 ad；图片字节上传失败则允许同图原 URL。多语言继续现有完整 `asset_feed_spec` 与 `/ads` 内联路径，各语言视频与封面逐一绑定；不拿首行单语言探针替换产品多语言 spec。[F4][C3:5038–5049][H32:23–43]
5. 保存各层真实 ID，再按 §6 回读字段与 issues。POST 200 只算创建成功，未证明完整原表一致之前不报等价完成。[C3:3132–3216,5285–5299]

封面和父级创建可交错调度，但在某条创意提交前该条封面必须有确定引用。父级失败只停止其依赖项；一条封面失败不连坐其他广告。[C3:5008–5023；设计决定]

### 2.4 跨户共享封面缓存，逐户记录上传回执

**缓存以图片内容为核心，不再把同一内容按 act 重复分格。** 三户同图同 hash 已由 F4 证明；同时保持“内容同 hash”和“该目标户已接受过引用”两个独立证据，后者仍需要本户回执或真实创建证明。[F4；V1]

| 缓存/状态 | 键与复用规则 |
|---|---|
| 全局内容缓存 | `contentDigest → {metaImageHash,bytes或临时BlobKey,图片类型/尺寸}`，不含 act；已知 Meta MD5 可作为内容索引，下载后的摘要/图像字节用于确认同图。不能用名字/视频 ID 猜同图。 |
| 全局来源映射 | 真实图片 URL（含签名的临时查找项）、`sourceAct+md5`、已确认源图 → 内容键；签名换新不改变内容身份。不同显式 URL 不直接合并，取得相同内容证据才合并。普通日志不保存访问参数。 |
| 逐户上传回执 | `{targetAct,contentDigest} → {hash,uploadState,receipt}`；这是目标户是否已上传的记录，不是再建一份按户的内容/hash 缓存。默认新户仍上传一次，hash 可相同；同户重复导入直接复用已确认回执。 |
| 显式封面槽位 | `rowKey+locale+sourceReference → contentDigest/hash`；同视频不同封面各行保留，不允许旧的“video→第一张图”缓存覆盖。 |
| 去重与并发 | 源图下载按内容/来源 single-flight 跨户共享；目标上传按 targetAct+内容认领，复用后台串行协调器及持久回执，跨系列不重复上传本户同图。 |

**默认仍上传目标户**，不把“跨户 hash 相同”推导成“任意新户可直接使用 md5”。V1 专门验证免上传引用；通过前不启用这个优化。上传失败若有原 URL可走第 3 档；没有 URL 且没有该户成功引用证据则仅该条待补图，不能拿未经证实的全局 hash 冒充成功。[F4][C3:3316–3341；设计决定]

Blob/字节不放 chrome.storage。后续本地补图/可选视频文件从 popup 交离屏时，确定用同扩展 origin 的 IndexedDB 暂存 File/Blob；runtime 只传任务 key，离屏按 key 读取，任务结束/取消清理。内容元数据与上传状态经现有后台持久队列保存；不新增常驻服务或第二离屏文档。[C5][C3:3841–3915；设计决定]

### 2.5 探活、真实判决、超时与单条隔离

| 结果 | 分类 / 执行动作 |
|---|---|
| video GET 200 且 id 对得上 | “对象可见”提示，继续原引用；不是可用保证。 |
| video GET `100/33` 或 advideos 没列出 | “对象不可见/清单未列出”提示，**照建**；F4 的 B555-1/2 首行成功是直接证据，不填 badVideos、不跳条。 |
| adimages 200 且 images 中有 hash | 该次目标图片上传成功，进入创意；不等于整条广告通过验货。 |
| 创意/内联广告提交 `100/1443226` | 明确缺封面，列出本行实际发送的 image_hash/image_url 或 thumbnail 字段及缺失列；修封面，不先换视频。 |
| 创意/内联广告提交 `100/2013004` | 本次视频引用真实无效；只标返回能定位的 video/语言位。多视频错误未指名时只标整组引用失败，不宣称每个视频都坏；补素材来源/旁听取证，不改成单语言。 |
| 1487194、1885395、1487390 等 | 保留具体权限/引用/创意错误和出处，不改写成 GET 不可见判死，也不把封面当万能修复。F4 首行通过不消除其他多语言真实失败分支。 |
| code 4、190、368、配额耗尽 | 全局/授权/账户级调度问题，暂停相应作用域并存档，不逐素材撞接口。code 4 后不得立刻发“降级创建”继续消耗请求；恢复后才续建。 |
| 上传 POST 超时、断线、空响应 | `upload_unknown`；先按精确 hash/本次上传证据回查目标图，再恢复，不把超时视为确定未上传；同图原 URL 可独立建创意，但广告 nodeKey 不变。 |
| 广告/创意 POST 结果未知 | 保留现有 node inflight/unknown，先回查 ID/内容/parent；不重复建。媒体回执晚到不会再建已成功广告。 |

图片下载 GET 可有限重取；明确未发送或确定失败才重发写请求；未知视频诊断不拖住创意 worker。一个必需语言位最终没有可用引用，则该条未完成，其余独立广告继续；分母仍包含失败行。stop 等在途 worker 收尾后持久化，不把停止/限流归成素材错误。[F1 §八][F4][C3:2940–2958,3841–3915,5008–5023]

### 2.6 视频落地：可选增强，当前 v21 源文件路径不可用

源文件查询已经有确定结果：source 200 无字段；playable/browser_native 字段 GET 不存在；picture 为图片。故当前 app/token **没有经这些公开 GET 获得视频本体的路径**，不再设计“先 GET source 下载”为默认，也不再列待验证复测同一问题。[F4]

| 字段/路径 | 当前确定用途与可选处理 |
|---|---|
| GET `source` | 本次实测无返回；默认不继续依赖。官方文档曾列该字段不覆盖本次 token 实测。 |
| GET `file_url` | D1 主要是 advideos POST 输入参数；SDK 有字段不证明 GET 能取源地址。没有实际视频文件 URL 就不调用。 |
| `picture/thumbnails/format[].picture` | 图片，不当视频；format/embed_html 也不承诺本体字节。 |
| 页面 `browser_native_hd_url/browser_native_sd_url/playable_url`，现解析器的 `video_hd_url/video_sd_url/playable_url_quality_hd/playable_url_quality_sd/hd_src/sd_src` | 只在 MAIN 旁听真实响应得到并关联到指定 video 后使用，不把它们再作为 Graph GET 字段请求。 |
| 用户提供原始视频/完整可播 URL | 显式源 video→文件映射后可以开启可选落地，不靠相似文件名换视频。 |

只有取得实际完整文件/可播地址时，才允许运行可选视频增强：下载 Blob→离屏 multipart `POST /v21.0/act_X/advideos`（FormData 的 `source` 为 Blob）→新 video ID→同样完整创意。**离屏直传能力仍待验证 V2，不能说已通，也不影响默认封面链已可运行。** 普通后台代理仍只支持 urlencoded；图片 base64 bytes 的先例不能套成 advideos.bytes。[F2:8–86][C5][D1][F4]

若增强开启，传输优先级为“离屏 multipart 文件 → 地址已证实可由 Meta 拉取时的 file_url → 放弃增强并回原引用”，不是新的默认导入优先级。multipart 能提供实际字节控制；file_url 能节省本机搬运但 Meta 抓签名地址是否可达未知，不传 Permalink、图片 URL、页面 blob URL/manifest 冒充视频文件。上传失败/超时不取消原引用正常广告；上传未知单独保存，不自动重传。[D1][C5；设计决定]

已有 `FBStream.downloadStream()` 复用 HLS/DASH；但 `lib/stream.js:381–424` 没有直接 MP4 分支，直接 MP4 应用原生 fetch().blob()；DASH 单 Representation、HLS 输出 TS 均不能假称完整可上传音视频。只有可选增强需要时才验证容器/声音，不让转码工作阻塞默认封面链。[C6]

可选落地有回执后查新 ID 的 `status.video_status`：200/ready 为调度就绪、processing 最多短等180秒、error/expired 记增强失败；任何 GET/status 都不是引用可用裁决，真实创建返回与回读才算。新视频按 app/principal/targetAct/source identity 或内容摘要去重，持久状态优先于内存 Promise；目标所属凭上传回执，不要求 from=act。[D2/D4][F2 §五]

### 2.7 MAIN world 旁听为取证，重放单列

旁听是后续解释原生导入行为/补证据的通路，**不在正常封面导入前等待，不以 source 缺失为理由强迫用户先抓包**。复用 `06/folder-hook.js` 的 MAIN fetch/XHR+postMessage 架构，新 `06/import-hook.js` 静态注册 document_start 到 Ads Manager 实际 host；现 folder-hook 仅 business 匹配且按 folderId 筛选，不原样承担批量导入取证。[C7][F2 §八]

记录 capture session、tab/document、act、文件摘要、请求序号、method/host/path、业务请求体、响应、job/poll、源→目标素材与创建 ID。fetch 用 clone，XHR 旁听，保持原请求不变；FormData 保留字段及文件元信息，读不到请求流记 partial 并补 HAR。独立 `m06importcap` schema，接收端校验 event.source/origin、session、act、长度和类型；页面消息只作证据。仿 snapshotRequest 补缓存；普通证据包屏蔽凭据值，但保留动态字段名/变化。[C7；设计决定]

**取证产生的原生广告必须单独登记。** 若用同目标户原文件生成对照，它是独立 baseline/capture 任务，所有原生创建 ID 与既有 Graph 任务隔离；取证后清理这些原生测试 Campaign/AdSet/Ad/Creative，只保留需要复用且已登记的媒体对象，再恢复原 Graph 任务。未完成清理/对账前不恢复相同行的 Graph 创建；不凭同名自动认领原生广告。正常手动完成业务导入则标“外部完成”，终止对应 Graph 创建，另行核对结构后才允许续建。这样人工取证也不会导致整表重复建。[F1 §一][C3:3841–3915；设计决定]

静态 MAIN content_scripts 不经扩展资源 URL 注入，不需要新增当前缺省/null 的 web_accessible_resources。若另选 DOM script src 方式才需资源声明；v3 不选这个多余方式。[C7]

旁听不等于重放。CSRF/时间戳/签名、文件句柄、幂等及会话上下文另验证 V4；未抓包不猜 endpoint/doc_id，也不复活已否定的 Graph bulk import/adcopies。当前取证可用的产品出路是“记录一次原生导入并对照”，不是“已经能自动复制内部接口”。[F1 §五][F2:145–146]

## 3. 问题二：对象适配判定表

“存在”必须分清**列表可见、单对象可读、真实创建可用**。两个 promote_pages 空户已实际创建成功，名单缺失不是权限判决。手动导入遇到真正缺权时的具体错误文字，现有材料没有配套响应，**这里不确定**；v3 不捏造“原生会自动选第一个”的规则。插件对齐同一目标、同一身份和同一有效引用；原生调整以独立旁听结果为基线，已明确的 IG 例外按 H30 执行。[F4][F1 §九.2][H30][C8]

| 对象 | 表值在目标户可用/存在 | 列表中不存在或为空 | 确实不存在/实际创建不允许 | 与手动导入的对齐依据 |
|---|---|---|---|---|
| 主页 `Link Object ID` | 每广告保留该 page；视频创意 `object_story_spec.page_id`；帖子用自己的 `object_story_id` owner。 | `promote_pages` 空**不拒、不跳户、不要求先补**。合并 `me/accounts` 和 promote_pages 查来源/任务，保留原 page 真实提交；单查可读仅为证据。名单未列出警告。 | 原值缺失/ID 非法则阻断受影响广告；实际 `code 10/subcode 3858749` 等权限错误阻断依赖广告，提示分配原主页广告权限，或显式建立本户映射；不自动换第一主页。 | 现实现已记真机“promote_pages 空但 Ads Manager 下拉有 8 个主页”，主页属于当前身份/BM 可用即可，不能要求 owner 必须是该 act。C8:2415–2522。 |
| 像素 `Optimized Conversion Tracking Pixels` 等 | 原值到组 `promoted_object.pixel_id`，连同原 event、optimization_goal、attribution_spec。 | 列表没读全/读取失败记 unknown；完整清单无该值则提示“未列出，待建组确认”，保留原值尝试建组；单查 pixel 200/owner_business 不证明可在此户优化。 | 原表明确要求转化却缺 pixel ID，先补原引用/显式映射；实际 `1815045/1487429` 等像素权限错误只阻断该组及子广告。**不自动换像素、不改成 LINK_CLICKS/OUTCOME_TRAFFIC、不丢归因**。 | 归因来源属于广告含义，换像素或目标已经不是同份表。现 popup 的换第一个/无像素降流量和 plan.dropPixel 是要删除的旧行为（C4:2023–2056；C1:968–994）。原生缺权具体响应待 V6。 |
| IG `(New)` 优先，旧 ID 次之 | 当前目标户可用清单确认的表中 ID，到创意 `object_story_spec.instagram_actor_id`；保留两列原值与选择来源。 | **完整** instagram_accounts 清单没有它/确实为空：不挂表中 IG，并 warning；不换成别的 IG。查询失败/partial 不视为不存在，先保留原值真实尝试。表原本未写则不自动给用户选另一个账号。 | 实际 `must be a valid Instagram account id`（可无 subcode）或明确 IG 身份错误，去掉 IG 用同一广告 nodeKey 重试一次，完整语言/文案不动；仍失败保留真实原因。 | F1 §八.4、H30:20–35,55–92；这是用户已定适配例外。不同于声称“手动导入一定也会删 IG”；该具体原生行为待 V6 取证。 |

IG 身份和版位分开：不挂 IG 不意味着插件擅自删除 `targeting.publisher_platforms/instagram_positions`，更不意味着切成 Facebook-only。表里有版位就原样；表里空就省略让 Meta 使用默认。真实建广告仍报 1772103 时记录该广告未完成，出路是补 IG 权限或在本户显式修改版位；保留改动前后值。现代码注释中一些“去 IG 会去版位”的说法与真正发送分支不一致，以 `content.js:4747–4769` 的行为为复用基线。[F1 §八.3、4][C8:4668–4703,4747–4769]

三测试户的具体规则：84 在 promote_pages 直接列出 B555 页；85/86 清单空但该页已实际创建成功，保留原页。三户 IG 全空→不挂表中 IG+warning。B555-2/3 的 `200000000000001` 在像素清单保留；w2/w3/B555-1 的 `200000000000004` 清单未列出→照表提交、实际失败再按组处理，不换像素/目标。[F4][F1 §三；B555-1 差异按 §1.2]

UI 的映射是“目标户 × 原对象”表，不再用上个户留下的全局输入覆盖整个批次。默认“按表”；只有显式选定映射才改值并重新生成该户有效计划/指纹。保持原对象完成权限配置，才算严格原样；换 page/pixel 属有记录的适配结果，需和采取相同适配的手动基线比较。[C4:2008–2049,2960–2978；设计决定]

## 4. 问题三：五表差异与发送字段

### 4.1 五表预期形状

| 表 | 行→广告 / 系列与组 | 语言及素材槽位 | 状态 C/S/A | 预算值画像与层级 | Permalink |
|---|---|---|---|---|---|
| Winpkr-code03 - 2（w2） | 36 广告；3 系列；画像组/广告名称数 4/3，实际 parent 按原表路径确认 | Malayalam `ml_IN/50` + Urdu `ur_PK/90`；主 3 个，Additional 36 个；两位分别绑定原 video 和各自封面 | PAUSED / ACTIVE / ACTIVE | 系列 daily 200 USD→20000；组预算空 | 无，不影响主链 |
| Winpkr-code03 - 3（w3） | 60 广告；10 系列；画像组/广告名称数 6/1，实际 parent 按原表路径确认 | Malayalam + Urdu；主 60、Additional 60；120 个保留原引用，分别准备封面 | PAUSED / ACTIVE / ACTIVE | 列值系列空或 300、组空或 16.78；逐系列判 CBO/ABO，不能整表定一种 | 60 个 unique `/posts/pfbid…`；仅页面溯源，不能解析数字 video 备用号 |
| B555-2 | 45 广告；3 系列；画像组/广告名称数 5/3，实际 parent 按原表路径确认 | 无语言列，隐式单语言；43 个主 video；不造 Additional | PAUSED / ACTIVE / ACTIVE | 系列 daily 500→50000；组空 | 无 |
| B555-1 | 60 广告；10 系列；画像组/广告名称数 6/1，实际 parent 按原表路径确认 | 单语言；30 个主 video 重复使用；不造 Additional | PAUSED / ACTIVE / ACTIVE | 系列空或 500、组空或 16.78；逐系列判预算层 | 34 个 unique `/videos/<数字>`；可作主 video 候选，不代表只有 34 行 |
| B555-3 | 32 广告；4 系列；画像组/广告名称数 1/8，实际 parent 按原表路径确认 | Latvian `lv_LV/78` + Portuguese `pt_PT/31`；主/Additional 各 32 槽位，不能并成一个视频 | **ACTIVE / ACTIVE / ACTIVE** | 系列 daily 500→50000；组空 | 32 个 unique `/posts/pfbid…`；仅页面溯源，不能解析数字 video 备用号 |

行数/层级与主/Additional 口径来自 F1 §二，预算/Permalink 补自 P，数字 adlocale 来自 `06/plan.js:48–61`。F1 的“系列/组/广告”列有组内名称重复，不能把“广告名去重 1/3/8”当成实际广告总量；一有效行创建一广告。w3/B555-1 的预算聚合不含逐行对应关系，开跑用实际行按 parent key 合并并校验，不能在设计中捏造每种模式的系列数。[C1:729–774,1200–1207][P]

### 4.2 表值 → Graph 层级/字段的统一映射

| 表列/条件 | 创建时的层级与字段 | 规则与证据 |
|---|---|---|
| `FB Path Key`、完整 Campaign/Ad Set ID、名称 | 只用于本地 parent key 和新 ID 映射；创建关系用新 `campaign_id/adset_id` | 路径全覆盖优先，其次完整 ID，再名称；partial 显示合并依据；同名需按原层级，不擅自改名追加后缀。C1:729–774,983–985,1200–1207,1350–1356。 |
| `Campaign Name` / `Ad Set Name` / `Ad Name` | 各对象 `name` | 原值；节点唯一性用 row/path key，不用“名字必须不同”换原表。C1/C3。 |
| `Campaign Objective=Outcome Sales` | Campaign `objective=OUTCOME_SALES` | 所有五表保留 Sales；不因像素问题改 Traffic。C1:95–115,987–994；F1 §二。 |
| 三层状态 | Campaign `status` / AdSet `status` / Ad `status` | 各发各列；Campaign PAUSED 下孩子 ACTIVE 合法；B555-3 不能写死 PAUSED。非空不认识→阻断该对象并给原值/修复，不回默认掩盖。H26；C2:1831–1835/C8:4547/C3:5120。 |
| `Campaign Daily Budget` 非空 | Campaign `daily_budget`；CBO `bid_strategy` 在系列 | USD 200/300/500→20000/30000/50000，按系列只发一次，不乘行数。C1:994,1216–1221；C8:4553–4559。 |
| 系列预算空，`Ad Set Daily Budget` 非空 | AdSet `daily_budget`；ABO `bid_strategy` 在组 | USD 16.78→1678；Campaign 不带 daily_budget。`is_adset_budget_sharing_enabled=false` 只作为当前 ABO API 必填兼容值，表若有不同意图必须冲突呈现，不悄悄覆盖。C8:4553–4597,4791,4846。 |
| `Ad Set Lifetime Budget` | AdSet `lifetime_budget` + `end_time` | 与 daily 互斥，缺结束时间阻断该组；不能丢 lifetime 变成无预算。C1:1216–1217；C8:4791–4794。 |
| 同一系列/组预算出现多个非空冲突，或同时要求 CBO 与组预算 | 不盲发两层预算；体检列原值/行号，阻断该父节点 | 空格可继承同 parent 已声明值；非空冲突不能像旧代码按首行或清零。逐 parent 归并，不能因为某一行系列预算空就误判 ABO。C1:986–1015,1216–1221；设计决定。 |
| `Ad Set Bid Strategy`、`Bid Amount`、ROAS | CBO 策略 Campaign；ABO 策略 AdSet；`bid_amount`、`bid_constraints.roas_average_floor` 在 AdSet | 沿用枚举翻译；表写 cap/ROAS 缺参数→阻断所属组/系列，删除现有自动 LOWEST_COST 降级。C1:118–139,1223–1233,1389–1517；C8:4846–4854。 |
| `Optimization Goal`、`Billing Event` | AdSet `optimization_goal=OFFSITE_CONVERSIONS`、`billing_event=IMPRESSIONS` | 五表均按此，不按素材情况替换。F1 §二；C8:4785–4786。 |
| 像素/事件/归因 | AdSet `promoted_object:{pixel_id,custom_event_type}`，`attribution_spec` | 表中事件与窗口原样翻译；空事件不靠插件随意挑 PURCHASE。若 API 必填，显示缺项，由文件/本户显式映射补。C1:282–299,362–376,1307,1323；C8:4860。 |
| 国家、年龄、性别、受众、位置类型、版位、设备 | AdSet `targeting.geo_locations.countries/age_min/age_max/genders/custom_audiences/excluded_custom_audiences/location_types/publisher_platforms/facebook_positions/instagram_positions/device_platforms` | PK/BR 按表；列有值就发；缺列让 Meta 默认，API 必填缺项显式呈现。不要沿旧 `countries=['US']` 等替选。C1:1212–1260；C8:4705–4775。 |
| `Ad Set Time Start/End` | AdSet `start_time/end_time` | 有偏移保留时间点，无偏移按目标户 `timezone_name` 的该日期解释；字段冲突/日期非法/所需时区读不到时阻断受影响组，不删排期继续。夏令时不能只拿当前 `timezone_offset_hours_utc` 套未来日期。C1:1295–1306,1520–1546；C8:4796 起；设计决定。 |
| `Link Object ID`、IG 两列 | Creative `object_story_spec.page_id/instagram_actor_id` | §3 的适配；IG New 优先，不能以单 GET 可读替代目标使用权限。C1:966,1144–1153；H30。 |
| 单语言 `Video ID` | Creative `object_story_spec.video_data.video_id` | 默认原 video ID；仅显式开启且完成可选落地后才使用有证据的新 ID；封面 `image_hash/image_url`。`Creative Type=Video Page Post Ad` 不使其变帖子引用。C2:1885–1950；C1:1087–1092。 |
| 单语言标题、正文、链接、CTA | `video_data.title/message/call_to_action:{type,value:{link}}` | 原表分别取；w2 CTA=SEE_DETAILS，其余 DOWNLOAD，不能默认覆盖。若图片才走 `link_data.name/message/link/call_to_action`。C2:1885–1944；F1 §二。 |
| 单语言 `Display Link` | 视频 `video_data.link_description`；图片 `link_data.caption` | Display Link 优先；只有它空时把确实长得像链接的 Link Description 作兼容候选，原始说明仍保留用于比对。不是视频 caption/display_url。H26:92–141；C2:1918–1943。 |
| `Default Language` + `Additional Language n`，以及各自 Title/Body/Description/Link/Display Link | 多语言 `asset_feed_spec.titles/bodies/descriptions/link_urls` + `asset_customization_rules` | LANGUAGE、数字 locales、每元素 adlabels.name=locale；规则绑定各语言的五类资产，第一位 is_default；单行仍只建一广告。C2:1954–2056；H32。 |
| `Additional Video n ID` | 同一 Creative `asset_feed_spec.videos[].video_id`，该语言的 `video_label` | 每位保留原 ID 与各自封面；可选落地时才按证据重映射 ID，绝不将主视频覆盖全部 Additional。空 Additional 按已验证继承规则复用主视频；非空即强制保留其身份。C1:657–679；C2:2007–2022。 |
| `Video Thumbnail URL` / `Additional Video n Thumbnail URL` | 单语言 `video_data.image_hash/image_url`；多语言 `videos[].thumbnail_hash/thumbnail_url` | 封面不等于视频。先上传图片到目标户；同 video 不同显式地址分缓存格。显式封面失败不能默换另一帧然后报一致。C2:1853–1867,2011–2022；C3:3021–3026,3343–3451。 |
| `Dynamic Creative Ad Format=Single Video`、`Creative Type=Link Page Post Ad` | 多语言时 `ad_formats=['SINGLE_VIDEO']`，不设 DCO、不拆语言；形态根据实际引用识别 | Single Video 与语言数无关；“Page Post Ad”字符串不等于已有 Post ID。H31:113–142；C1:1087–1092。 |
| `Permalink` 有/无 | 不直接发送为落地 `link`、不直接当 `object_story_id`、不作为 file_url | 只有数字 /videos/ 才作主视频候选；w3/B555-3 的 pfbid 帖链接只作页面溯源；无它保持 Video ID 路线。明确 Post/Object Story/Story ID 才选帖子引用分支。C1:245–275,1043–1103,1123。 |
| 表有增强/开关值（含 No） | 有已验证映射时 Creative `degrees_of_freedom_spec.creative_features_spec.<feature>.enroll_status`；其他字段各按已确认位置 | 保留三态：缺列不替选；No 需 OPT_OUT 或明确“未发/未核对”；没有映射不伪造字段。`USER_ENROLLED_AUTOFLOW` 不能直接当作所有 feature=OPT_IN；列值保留并经原生对照补映射。C1:847–877,1129–1136；C2:2103–2152；H32:172。 |
| 受益方/付款方、地区类别 | AdSet `regional_regulation_identities` 和对应类别字段（适用字段经本户/版本验证） | 复用已验证键，原表缺付款方不拿广告主代填；识别不了的非空声明列为保真缺口，转原生证据/人工补齐后才可验收。C2:2312–2364；C1:888–956；C4:2057 起。 |

上述金额只对三个 USD 目标户成立；现 `cents()` 固定 ×100，扩展到别的货币应按 Graph 要求的币种金额单位校验。没有汇率来源不做跨币种预算换算。对本次五表没有引入币种新模式。[F1 §三][C1:308–312]


**Campaign 必填规则单列：** w3/B555-1 中系列预算为空、组预算非空的 ABO 系列必须发 `is_adset_budget_sharing_enabled=false`；否则真机 `100/4834011`。CBO 不据此加组预算，系列 daily_budget 仍按表。该字段在当前 `06/content.js:4597` 已统一发送 false，v3 保留这一行及测试，不重复造一处补丁。[F4][C8:4584–4597]

### 4.3 多语言结构的不变量

五表的视频多语言创意必须保留十键：`ad_formats,optimization_type,bodies,call_to_action_types,asset_customization_rules,additional_data,videos,titles,descriptions,link_urls`。`optimization_type='LANGUAGE'`，`adlabels` 放各元素内部；语言定制年龄沿已验证 13/65，广告受众年龄另在组层。不加 geo segment 规则、不把 `degrees_of_freedom_spec` 塞进 asset_feed_spec。[F1 §八.1][H32:34–43][C2:1969–2056]

当前代码有三处保真缺口要改：`languagesOf()` 不认识语种会跳位（plan:666–674）；`multiCreative()` 过滤缺 title/body 的语言位（content:1958–1960）；空 description 时 descriptions 整键不发（2006、2050）。v3 保留输入槽位，不通过过滤退成单语言；无法翻译的非空语言阻断该条并指出格子。描述原本空则保留空语义，设计 payload 有 `descriptions:[]` 且无悬空 description_label，是否被 v21 接受须 V8 真测；服务端规范化省略空数组可在回读规范化视作等价，不能填假文本。若接口不接受且仍需十键，则该路径为未解决的协议缺口，不能偷偷删键声称已满足。[F1 §八][C1][C2；V8]

## 5. 问题四：四步 UI 保留，重排职责

**保留四步导航，改成“选表 → 目标户与适配 → 体检与对照 → 执行与验货”。** 公示放到第二步按目标户处理，不再独占第三步；第三步给用户看本次实际要建什么，而不是几段猜测权限的提示。复用折叠 issue 摘要、现有分层进度与续建，不重做一套导入器 UI。[C4:popup.html:137–141,187–305][H26:143–151；设计决定]

```text
1 选表        36 行 → 3 系列 / 按路径计算组数 / 36 广告；2 语言位
2 目标户      act_X   主页：按表   像素：按表   IG：不挂（已知差异）
3 体检与对照  阻断 0｜提示 4｜视频引用待实际创建确认｜未映射列 1
              [展开：原表值 → 本次有效值 → 原因 → 受影响行]
4 执行与验货  封面准备 / 系列 / 组 / 广告 / 回读
              已创建 30；一致 28；IG 差异 2；待补素材 6；写入未知 0
              [续建未完成] [补素材] [记录原生导入] [导出对照报告]
```

UI 去掉与三层表值冲突的 rbLive/rbActive 普通开关，改为逐层状态摘要；五表都有状态，不出现“系列都暂停”的泛化确认。未知状态非空硬拦；状态缺失可留给 Meta 默认，有 API 必填时只展示当前必需缺省供用户显式补齐。多广告主、增强与公示同样按“表值/显式映射/Meta 默认/未核实”标来源，不因一个未勾的 UI checkbox 给全表强塞 OPT_OUT。[F1 §八.2、3][C4:2117–2137][C4:popup.html:250–285]

### 5.1 开跑前体检项目与分级

体检结果为结构化项 `{category,severity,evidence,scope,rows,action}`；severity 是 `block/warn/deferred/unknown`，不再用中文“会被拒”等正则判断 hard/soft。所有列表记录分页完整性；取完或达到上限仍有 next 就 partial，不用“未列出”冒充“无权限”。[C4:1316–1330][C2:1279–1296][F1 §八.5；设计决定]

| 体检项 | 具体 Graph 字段/本地数据 | 硬拦 | 提示 / 待创建确认 |
|---|---|---|---|
| 当前授权与目标绑定 | `GET /me?fields=id`、`GET /me/permissions?fields=permission,status`；已有授权记录中的 app/principal/authGeneration | 明确令牌失效或所需 ads_management 被拒，停该授权作用域；如再次遇到 code 4 则“限流暂停”，不写“所有视频无效” | permissions 读不到不伪称没权限；恢复后复检。C2:1231–1267；F2 §九。 |
| 户状态与金额单位 | `GET /act_X?fields=id,name,account_status,disable_reason,currency,timezone_name,timezone_offset_hours_utc` | 明确停用/限制或 ID 错拦该户；写了本地无偏移排期但读不到时区则只拦相应组 | 单独 `account_status=1` 不承诺能建，三户首行基础建链已由 F4 验证；其余原表字段照 §6 核验。C8:2527–2551；F4。 |
| 结算能力 | 与基础字段拆读 `funding_source_details,is_prepay_account,balance`；实际创建错误 detail | 已有实际错误如 1359188 阻断该户 | 缺 funding 字段/空值不能独自推导无支付能力；balance 不冒充可花余额，预付/授信语义不靠数值猜。C8:2527–2551；F4 已完成三户首行创建，不据空字段推翻该实测。 |
| 主页 | `act_X/promote_pages?fields=id,name`、`me/accounts?fields=id,name,tasks`、逐表 page `id,name` | 本行必需主页缺失/ID 非法；真实创建的主页权限错误阻断依赖项 | promote_pages 空或不含该 page 不硬拦；tasks/单 GET 仅证据。C8:2415–2522。 |
| 像素 | `act_X/adspixels?fields=id,name`；按需单 pixel `id,name,owner_business` | 转化所需 pixel 输入缺失；真实建组像素错误阻断该组 | 未列出/单查 200 都不能替代使用判决。F1 §三；§3。 |
| IG | `act_X/instagram_accounts?fields=id`，page `instagram_business_account{id,username}` 作为辅助信息 | IG 本身不硬拦；原版位实际无可用身份导致创建失败则对应广告待修复 | 完整清单空→不挂表中 IG+warning；partial/查询失败→unknown，不裁表值。H30；C8。 |
| 素材清单 | `act_X/advideos?fields=id`、`act_X/adimages?fields=hash` | **均不硬拦** | 库缺失、库为空、partial、请求失败全部为 soft/unknown。C3:2970–3000。 |
| 封面来源及视频提示 | 表内 Thumbnail URL；`Image Hash` 的源 act/hash；源图 `adimages?hashes&fields=hash,url,name`；可选 video `id` 诊断 | 只在该条实际需要封面且三档都无可用引用时拦该条，指出具体列；不因 video GET/库缺失拦 | 默认不查已证实无输出的 source；可选新 video status 只提示。F4；§2.2–2.6。 |
| 源表合法性 | 原单元格、列存在性、语言 locale、层级/预算/状态/排期/链接、十键结构 | 非空状态/语言认不出；父级冲突；API 必需输入缺失；单语言无封面且全部补图路径失败，只拦对应依赖项 | 缺列不自己选；无 Permalink 不硬拦；一广告有问题不把所有行变阻断。C1/C2；F1 §八。 |
| 未翻译列与 No | 逐非空列及发送字段覆盖清单，含 `Degrees of Freedom Type` 与 checkUnsent/OFF_COLS | 若必需业务含义尚无实现，相关项不得标“一致完成”；不给全表加“视频库不存在”硬门槛 | 原文展示“未发送/未核实，尚未证明与手动一致”，说明补映射或原生路径；No 单列展示，不断言省略默认。C1:820–956；H32:172。 |

hard 作用域按依赖裁决：户阻断影响本户；系列字段冲突影响该系列；组像素/预算错误影响该组；语言/视频/主页问题影响该广告。不自动略过 hard 后宣称整表完成；执行按钮显示“执行可处理 N 条，M 条待修复”，分母始终包含原表全部有效行。未知视频照建原引用；未知授权需先恢复读取，两个 unknown 的处理不能混同。[C3:3841–3915,5008–5023][F1 §八；设计决定]

## 6. 问题五：创建后的可执行比对清单

### 6.1 三份基线和归一规则

保留 SourcePlan（原始事实）、EffectivePlan（仅目标户显式适配与素材 ID 重映射）以及 ManualBaseline（同 xlsx、同目标户、同身份、同映射在 Ads Manager 原生导入的实际结果）。比对两次：先看插件是否实现 EffectivePlan，再看它与 ManualBaseline 是否语义相同。**不能用插件自己删过字段的请求体当唯一真值。** 无手动样本时只能写“与原表/有效计划一致，手动等价待验”。[F1 §一、九.5][H26/H31/H32]

对象 ID 和 created_time 天然不同，不逐字比较；采用层级 path/row key 与源→目标媒体映射关联。名字允许重复，不能跨组按同名认领；集合顺序可归一，语言规则必须跟 label、locale/default 绑定，不能只排序文本数组。空数组的服务端省略只在已验证的字段规范化规则中视为等价，不泛化“空=没发=关”。[C1:729–774][C3:4067 起][F1 §八]

### 6.2 回读请求与检查项

按 checkpoint 中的具体 ID 逐对象 GET 或 Graph batch，每批不超过现有已验证 50 广告检查规模；独立处理不支持字段，漏回 ID 不能拿下一页无关对象补数。保存原始响应、规范化结果、字段差异和证据索引。[C3:3132–3193]

| 对象 / 回读字段 | 跟谁比 / 通过标准 |
|---|---|
| Campaign `id,account_id,name,objective,status,effective_status,daily_budget,lifetime_budget,bid_strategy,buying_type,special_ad_categories,is_adset_budget_sharing_enabled` | 关联正确 act，系列数与父级路径一致；预算层/金额、objective、配置 status 按原表；API 必填兼容字段与同户手动基线比。effective_status 单列解释，不拿孩子继承暂停冒充配置不同。 |
| AdSet `id,account_id,campaign_id,name,status,effective_status,daily_budget,lifetime_budget,optimization_goal,billing_event,promoted_object,attribution_spec,bid_strategy,bid_amount,bid_constraints,targeting,start_time,end_time,pacing_type` | parent ID 对应本次系列；像素/事件/归因、国家年龄/版位/受众、预算值和策略逐字段相同；排期归一到绝对时间并显示目标户当地时间；禁止只比 campaign 总预算。 |
| Ad `id,account_id,campaign_id,adset_id,name,status,effective_status,issues_info,ad_review_feedback,creative{id}` | 每有效行一 ID，parent 正确，无两个 rowKey 指向同一广告；配置 status 相同；每一条 issues_info 都扫描，不能只看第一条或仅 WITH_ISSUES 状态才读硬错。PENDING_REVIEW/IN_PROCESS 属待平台处理，不宣称已投放。 |
| Creative `id,object_story_spec,object_story_id,effective_object_story_id,asset_feed_spec,call_to_action_type,contextual_multi_ads,degrees_of_freedom_spec,url_tags`（按实际 schema 拆读） | 单语言核对 title/message/CTA/link/显示链接/封面/page；多语言核对十键语义、语言位总数、locale/default、每位五类素材及绑定关系；New/旧 IG 的有效选择；增强/No/多广告主逐项与表及手动编辑器核对。请求接受但回读丢字段不算通过。 |
| Video `id,from,created_time,length,status`（仅能读时），Creative 中各语言的 video 引用；目标库只辅助 | 默认保留源 ID，GET 不可读不使验证失败；以实际创建、creative 回读和编辑器/预览证明引用内容。可选新 ID 须有源→目标关联与本户上传回执。画面、时长、声音、封面跟原生基线比；不要求两种导入的 video ID 相同、from=act 或跨批同秒创建。 |
| 封面 `adimages?hashes=[…]&fields=hash,url` 或 video thumbnails | 比的是原表指定图/手动导入实际帧，跨对象 URL/hash 可不同；有原文件摘要可辅助同图判断，CDN URL 字符串相同不是必要条件。 |

以上 fields 来自现有发送字段 C1/C2/C8 及验货框架 C3；新增复合回读并不表示所有 v21 字段已真机接受。V8 要固定逐字段支持集：某项读不到就标 verification partial，对应 UI/原生证据补齐，不删掉这个验收维度。

### 6.3 真机对照执行步骤

1. 固定每份原文件摘要、目标户、当前身份、app/版本、表的逐行字段和适配表。五表分别跑，不能拿旧文档的另一张同名 w3 替代本次 60 行 w3。[F1 §二][H32:96–110 的样本数不同]
2. 先准备同一目标户上的手动导入基线，独立旁听任务并收集所有创建 ID/媒体映射及导入警告；再执行插件任务，分别标记 ID。已有历史十个新 video 可作原生重落地行为证据，但不能替代五表所有字段的基线。[H32:125–140][F1 §一]
3. 逐层按 §6.2 回读。系列/广告计数目标为 w2=3/36、w3=10/60、B555-2=3/45、B555-1=10/60、B555-3=4/32，总计 30 系列、233 广告、期望 361 语言位。组总数按原文件 FB Path Key 或完整 parent identity 重建，与原生基线逐项核对；P 的名称 distinct 画像不证明每系列均匀笛卡尔展开，不预先写死 12/60/15/60/4 组。[F1 §二][P][C1:729–774]
4. 多语言在 Ads Manager 打开“管理语言”：每位标题、正文、描述、落地页、CTA、视频/封面逐项对照，验证无空编辑框/错语言/错视频；单语言核对显示链接与封面。增强等即使回读 OPT_IN/OPT_OUT，也需核对相同素材类型的编辑器实际状态。[C2:1969–1977,2109–2152][H26:92–141]
5. 立即回读，再对处理中对象以 3 秒轮询、最多 180 秒复核；未决保持待验，后续可续验。检查全部 issues_info，包括被父级暂停遮住的硬错；2013004 必为未通过，不因 POST 200/ACTIVE 就通过。[C3:3119–3216][C2:1303–1334；设计值]
6. 注入失败：同 video 并发重复、同 video 两张封面、Additional 唯一失败、源 GET 100/33 但创建成功、源 GET 200 但创建 2013004、诊断请求 code 4、上传断线无 ID/有 ID、离屏销毁重开、IG 空/无 subcode、像素不分配、promote_pages 空、三层状态不一致、预算跨层冲突；逐项验证只影响依赖范围且续建不重复。离线夹具能证明分支，真机返回才能证明 Meta 可用性。[F1 §八][C3][H30]
7. 测试结束，只按本次登记的 ID 清理本轮测试 Campaign/AdSet/Ad/Creative；新传视频/封面先确认仅本轮使用再清理。本来已有的广告和共享素材不纳入清理；保留回读与差异证据。[F1 §一 的测试后删除要求；C3 的节点归属不变量]

严格通过条件：覆盖率 100%、计数与 parent 一致、所有业务字段与原表/同条件手动基线等价、每个语言槽位可验、无额外硬错、无未知写入和未核实字段。IG 按既定例外省略可记“按既定适配完成”，有明确差异；只有手动基线也同样省略才可记“与手动一致”。预算/像素/语言等差异绝不归为可忽略项。创建成功率与等价通过率分别显示，分母不因失败行缩小。[F1 §一、八][C3:5281–5295]

## 7. 实现落点与复用边界（本轮不写代码）

| 当前文件/行号区间 | 后续具体改动 |
|---|---|
| `06/plan.js:644–700,708–818` | 保留所有原始语言槽位、列存在性、row/path 证据；不认识的非空语种生成结构化阻断，不过滤；Permalink 作为主素材候选而非必需列。 |
| `06/plan.js:958–1034,1110–1167,1200–1367` | SourcePlan 与本户显式映射分开；去 dropPixel 自动改义；非空枚举不认识不回默认；逐父级归并预算/状态，冲突列出行号；广告不自动重命名。 |
| `06/plan.js:1389–1546` | 删除 cap/ROAS 改 LOWEST_COST、无效排期当没填的自动降级；改为依赖范围的结构化 issue；保留规则验证。 |
| `06/content.js:1231–1296,2970–3000,3075–3106` | 复用 API/分页与软清单；video GET 只留可选诊断，不挡默认封面/创意主链；partial 显式传递。 |
| `06/content.js:3021–3035,3219–3295,3316–3590` | 复用 downloadImage/uploadImage，重排“Thumbnail URL→源 Image Hash 回源→同图直接 URL”；明确缺哪列；内容/hash 缓存跨户共享、上传回执逐户认领，封面槽位不串。保留原 video，Permalink 不因 GET 失败就就地替换。 |
| `06/content.js:3841–3915`；`bg/06.js:1020–1080` | 扩展已有协调器的图片上传回执和媒体作用域认领；广告/创意未知写入仍原 checkpoint 处理，跨系列同图不重复传，跨户不误用上传回执。默认不新增视频落地模块。 |
| 可选增强：`io/off.html:10–26`、`lib/stream.js:381–438`、`bg/06.js:140–181` | 仅未来开启且 V2–V5 通过后增加离屏 multipart、文件交接/直接 MP4 Blob 分支及状态查询；不列入默认封面重设计的前置实现。原代理 urlencoded 与图片 bytes 上传保留。 |
| `06/content.js:1885–2056,2247–2310,4269–4360` | 单/多语言构造接收 resolved IDs；完整十键/空语义校验；删掉砍标题描述CTA/标签的重试，只留同图换传输引用、原值重试和已批准 IG 省略。 |
| `06/content.js:2370–2522,4538–4860,4980–5180` | 主页名单空、像素未列出均不拦原引用；IG 分页完整性；像素/目标不自动改；保留 4597 的 sharing flag，补 w3/B555-1 ABO 验收；封面链接到创意前，多语言保留 `/ads` 内联，同 nodeKey 去 IG；真实错误按依赖范围记录。 |
| `06/content.js:3132–3216,5285–5299` | 从只读广告状态扩成 campaign/set/ad/creative/video 字段对照；扫描全部 issues；区分 built/equivalent/verified/manualEquivalent/partial，回读缺口不计完成。 |
| `06/popup.js:1138–1235,1316–1367,1549–1655` | 读表不强制 Ad ID 列存在才能重建；保留当前 xlsx/CSV 解析器；结构化体检替换文案正则，查每个目标户与每个实际对象，不只盯一个全局输入。 |
| `06/popup.js:1722–1831,1974–2056,2115–2150,2939–2995` | 批量适配按户存放；删自动选首主页/首像素、dropPixel；状态/开关按来源显示，指纹覆盖显式适配和 schema 版本；媒体 ID/临时 URL 不使 SourcePlan 指纹抖动。 |
| `06/popup.html:137–141,187–305` 及对应 `06/popup.css` 选择器 | 保留四步组件、折叠摘要、进度；第三步改体检对照，第四步素材/创建/验货阶段；去误导的默认状态/批量自动换对象文案。 |
| 新增 `06/import-hook.js`；`manifest.json:83–118`；`06/content.js:5482–5534` 邻近 | MAIN 静态注册旁听，独立消息 schema/session 快照；接收端扩展前校验 act/tab/document/源关联。无需新增 web_accessible_resources；旁听不附加重放执行器。 |

旧存档不原地当作 v3 计划使用：给 SourcePlan/结果 schema 标 v3，仍保留旧对象 ID。迁移先用旧 ID 按 §6 回读，匹配才认领；未知写入仍保持 unknown。封面内容/hash 跨户共享，目标上传回执按户保存；可选视频落地映射按 app/principal/act 隔离。不因用户“从头建广告”就清掉素材回执而重复上传。复用现后台协调队列与离屏宿主，不另建常驻服务、服务端或第二离屏文档。[C4:2135–2150][C5:1020–1080,1154–1175；设计决定]

## 8. 六条历史口径逐条验收

| BRIEF §八 | v3 守门标准 |
|---|---|
| 1 多语言不退单语言 | 输入 N 位、有效计划 N 位、实际创意 N 位；十键及内部 adlabels 保留。一个必需素材失败就该条未完成，禁止过滤后以单语言创建。 |
| 2 三层状态真发，未知不静默 | 分层发各自 status；B555-3 ACTIVE，其他表 Campaign PAUSED、孩子 ACTIVE；未知非空值阻断对应节点并定位单元格。 |
| 3 缺列不替选，No 要说明 | 四态来源记录；Meta 必填缺项呈现，不替填美国/首主页/首像素/点击目标；No 有发送值或明确未发送/未核实。 |
| 4 IG 挂不上不硬失败 | 完整目标清单或真实错误确认后，去 IG 同 nodeKey 重试；warning 明示哪个表值没挂，并保留版位原意。 |
| 5 素材不在账户库只是 soft | mediaIndex/GET/status 的结果都不判广告死；默认原引用一直存在；真实创建返回才判引用，绝不以清单硬拦。 |
| 6 错误说明类别与出路 | 结构化保留 stage、row、语言、源/目标 video、Graph code/subcode/trace、category、可执行 action；限流≠视频坏，封面≠本体，未核实≠成功。 |

依据为 F1 §八，具体落点见 §2–7。`hintFor` 不再把所有 page/pixel/permission 错都归结为“换一个”；1443226→封面缺列/下载/上传/直接 URL 分档修复；2013004→素材本体/原文件或旁听；1487194/1885395→真实权限/引用问题，只有可选落地取得实际素材时才尝试，不把当前 source 路径说成现成出路；100/33 GET→提示；code 4→暂停待恢复；IG 无 subcode→去绑定 warning。保留原始 detail 与每次尝试，不被聚合文案吞掉。[H32:50–94][C2:2869–2933]

## 9. 剩余待验证项与验证方法

已关闭的未知项不再复测成默认前提：三户基础 campaign/adset/ad 创建已由 F4 验证；source 无可用返回、playable/browser_native 不是当前 Graph 字段已确认；源户 B555-1 图片 URL 下载成功与跨户同内容同 hash 已确认。早期 code 4 是历史时段状态，不在最新成功实测后仍宣称 Graph 当前整体不可用；运行中若再次限流按 §2.5 停队列。[F3→F4]

### 9.1 默认封面主链尚需验证的优化与完整性

| 编号 | 待验证项 | 最小验证方法 / 判据 / 不通过的处理 |
|---|---|---|
| V1 | **B555-1 能否不上传，直接使用源 Image Hash 的 md5 部分？** | 选一个未上传过该图的目标户（不能用已经接收过同图上传的三户来证明），先记录目标图清单/历史；使用原 video 与 `image_hash=10db45e0aec852a929a58efc3c9aef45` 直接建最小完整创意→ad，保存真实 detail，再回读 creative/hash、issues 并核预览；清理自建测试对象。须证明“此前未在该户上传+直接引用成功”；仅库清单未列出不等于从未上传，需任务回执/已知新户辅助。失败则依旧回源下载→上传目标，不影响主链。[F4] |
| V6 | 原生导入缺配对象、默认开关及字段的实际处理 | 同文件、同户、同身份旁听并记录手动导入警告/回读/编辑器。promote_pages 空能建、像素未列出不拦已确定，不再当未知门槛；未测的主动投放、IG 例外在原生界面如何呈现等另核，不编默认值。 |
| V8 | 全表完整多语言/十键空描述与字段等价 | 原样调用产品构造的完整 spec，不换单语言探针、不手搭删键版。试有/空 descriptions、每个 Additional Video/Thumbnail，核实际 wire、creative 全量回读、管理语言和手动基线。首行三户成功不能代替 233 行/361 位验收；漏位/空编辑框/未映射列明确失败或待验。 |
| V9 | 全局封面缓存与逐户回执在并发/重启中是否不串图、不重复建 | 同图三户、同视频两封面、同户跨系列重复、adimages 超时、回执晚到、离屏重开逐项检查：下载可共享、hash 可共享，新户默认仍上传，目标回执不串户；原图内容不变，广告 nodeKey 不变且不重复创建。 |

### 9.2 可选视频增强与内部接口研究，不挡默认上线

| 编号 | 待验证项 | 验证方法与失败后的行为 |
|---|---|---|
| V2 | 离屏 multipart 直传已知本地视频是否可用 | 在真实 `io/off.html` 上下文，用已知有效有声 MP4 Blob，FormData 的 `source=Blob`，直接 fetch `https://graph.facebook.com/v21.0/act_X/advideos`。记录实际 host/redirect/HTTP/detail，拿新 ID、回读处理状态、建完整创意/广告并验货清理；若重定向到 graph-video，按实际 host 校验最小权限后复验。无视频文件不为此重试 source；不通过则不启用视频增强，默认封面主链照常。 |
| V3 | 可选新 video 在 v21 的处理状态形状 | 对 V2 新 ID GET `id,status`，记录 processing/ready/phases；以实际创建和回读判断可用，GET/status 仅调度。不能把新视频 status 成功冒充源视频地址可取得。 |
| V4 | MAIN 旁听能否取得原生导入链和源→目标关联；内部重放另验 | 独立捕获任务记录原文件导入的 request/response/job/poll、目标 video/广告 ID及真实页面可播字段；按 §2.7 对账清理后恢复原任务。旁听通过只证明取证；重放须新会话验证 CSRF/时间戳/签名、文件句柄、幂等与回读，全通过后另立适配设计。 |
| V5 | 可选视频文件下载是否为完整可上传素材 | 仅有真实可播地址/本地文件时，分别检查 MP4/HLS/DASH 的容器、时长、画面、声音，验证上传→完整创意→回读。缺音轨/TS 不支持不引入临时转码默认链；取消增强回原引用。 |

默认验收不依赖 V2–V5。视频源不可读仍允许引用；缺封面报告具体列；直接 md5 免上传仅在 V1 通过后启用。设计已确定主路径，后续真机工作是补全表对照与明确优化覆盖范围，不是重新决定默认要不要重传视频。
