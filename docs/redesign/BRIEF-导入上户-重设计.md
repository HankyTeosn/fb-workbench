# 「导入上户」重设计 · 事实卡与要求

> 写给设计者：这份文件里的事实全部来自真机探测（Graph v21.0）与真实表文件，
> 不是推测。凡标「待验证」的，说明当时被限流挡住没测到。

## 一、用户要的东西（原话）

> 「全能工作台插件的导入上户功能让 codex 重新设计，你来执行。现在这版本问题太多了。」
> 「我文件正常手动导入户是啥样，这个插件导入就得是啥样。」
> 「有些账户公用一个商用素材库，有些没有。但是我尝试过，没有同一个商用素材库一样就可以手动导入到户里面。」
> 「可以真机测试，测试完删除测试广告。」

验收口径只有一句：**同一份 xlsx，手动导入建出来什么，插件建出来就得是什么。**

## 二、五张表的真实画像

见 `.tmp/probe3.json`（openpyxl 直读，逐列统计）。摘要：

| 表 | 行 | 系列 | 组 | 广告 | 视频号(去重) | Additional Video | 主页 | 像素 | IG | 多语言 | CTA | 系列状态 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Winpkr-code03 - 2 | 36 | 3 | 4 | 3 | 3 + 36 add | 36 | o:1900000000000037 | tp:200000000000004 | x:29020438417567793 | Malayalam+Urdu | SEE_DETAILS | PAUSED |
| Winpkr-code03 - 3 | 60 | 10 | 6 | 1 | 60 | 60 | o:1900000000000041 | tp:200000000000004 | x:39532947916349432 | Malayalam+Urdu | DOWNLOAD | PAUSED |
| B555-2 | 45 | 3 | 5 | 3 | 43 | 0 | o:100000000000001 | tp:200000000000001 | x:2900000000006151 | 无 | DOWNLOAD | PAUSED |
| B555-1 | 60 | 10 | 6 | 1 | 30 | 0 | o:100000000000001 | tp:200000000000001 | x:2900000000006151 | 无 | DOWNLOAD | PAUSED |
| B555-3 | 32 | 4 | 1 | 8 | 32 | 32 | o:100000000000001 | tp:200000000000001 | x:2900000000006151 | Latvian+Portuguese | DOWNLOAD | **ACTIVE** |

所有表：Creative Type ∈ {Link Page Post Ad, Video Page Post Ad}；Countries 单一（PK 或 BR）；
Optimization Goal=OFFSITE_CONVERSIONS；Billing Event=IMPRESSIONS。
w2/w3/b555-1/b555-3 有 FB Path Key 全表覆盖；b555-3 系列是开启的。

## 三、真机事实（目标户）

测试令牌是「操作号」的，可见 3 个测试户：

| 户 | 名字 | status | 主页 promote_pages | instagram_accounts | advideos | adspixels |
|---|---|---|---|---|---|---|
| act_900000000000002 | 11.23 - 84 | 1 正常 | 1 个：100000000000001 | **空** | **0** | 3 个：1900000000000023 / 2364939787651300 / 200000000000001 |
| act_900000000000019 | 11.23 - 85 | 1 正常 | **空** | **空** | **0** | 同上 |
| act_900000000000028 | 11.23 - 86 | 1 正常 | **空** | **空** | **0** | 同上 |

三户现有 ads 全空（新建的干净户）。currency=USD，amount_spent=0。

### 三张表用的对象跟目标户的匹配度

- **主页**：只有 `o:100000000000001` 在 act_900000000000002 的 promote_pages 里；
  `o:1900000000000037`（w2）与 `o:1900000000000041`（w3）三户都没有。
  act_900000000000019 / act_900000000000028 两户 promote_pages 全空。
- **像素**：`tp:200000000000001`（b555-2/b555-3）在列表里，属实；
  `tp:200000000000004`（w2/w3/b555-1）**不在**三户列表里（但它本身可读，
  name=XY巴基斯坦，owner_business=737545185208492 BszDhbzmj8045）。
- **IG**：三户 instagram_accounts 全空。表里的 x: 号三户都挂不上。

### 视频号可读性（286 个去重后逐个 GET /<id>）

**157 可读 / 129 不可读**。不可读的全是 `code 100 / subcode 33`（对象不存在或无权限）。

owner 分布（可读的 157 个）：
- `Dverbwrbew / 1900000000000041` → 120 个（w3 的 120 个正好全在这里）
- `[操作员账号] / 100000000000001` → 34 个（b555-3 的 34 个）
- `Derbwbw / 1900000000000037` → 3 个（w2 里 3 个主视频号）

分表：w2 3/39；**w3 120/120 全可读**；b555-2 0/43；b555-1 0/30；b555-3 34/64。

## 四、为什么「手动导入」能成（已确证）

`docs/20261128-2.7.32-多语言这条路本来是好的.md` 第 125–140 行：

在 act_900000000000003 里，用户**手动批量导入**进去的那批广告，
创意 asset_feed_spec.videos 里 10 个视频号全部 GET 200，
`from` 都是 [操作员账号] / 100000000000001，
**`created_time` 全是 `2026-11-27T20:26:06`（同一秒）**。

⇒ Meta 的批量导入器在导入时给每个视频**新建了一个 video 对象**（落在目标侧），
所以创意能引它。插件现在直接引源视频号，源号在当前 app 下读不到 → 建不成。

**这就是「手动导入 vs 插件」的根差别，不是素材库共享与否。**

## 五、Graph 上已确认「不存在」的路

- `act_X/ads_import`、`act_X/import`、`act_X/adimportjobs`、`act_X/bulk_import` → 全 400 Unknown path components
- `act_X/adcopies` → v15~v22 全 2500 Unknown path components（content.js:1814 已记）
- `act_X/asyncadrequestsets` → 200 但 data 空

⇒ 手动导入走的是 Ads Manager 前端的批量导入（内部接口），没有公开 Graph 等价物。

## 六、待验证（限流挡住）

1. `GET /<video_id>?fields=source,length` 能否拿到源视频的直链。
   若能 → `POST /act_X/advideos` 用 `file_url` 把视频重新落进目标户，
   拿到新视频号再建创意 = 复刻手动导入的效果。
2. 三个目标户能否正常建 campaign / adset（不含视频）——验证基础链路不是死的。
3. Ads Manager 批量导入的前端接口（需要抓包）。

## 七、现有实现的位置

- `06/popup.js:1138` 起 `/* 导入上户 */`：读表（readExport / extractFromTable）→ buildPlan → 四步 UI → 执行
- `06/popup.html:114` 起 `paneImport`：四步面板
- `06/plan.js:708` `buildPlan(sheet, overrides)`：表 → 计划（系列/组/广告三层，多语言 asset_feed_spec 十键）
- `06/content.js`：页面侧执行体
  - `api()` 在 06/content.js:1231（带版本重试、190 重跑）
  - `mediaIndex()` 在 06/content.js:2972 左右（只列目标户 advideos/adimages，**不上传**）
  - 视频探活 + 封面链 resolveVideoThumbnail / thumbCache / hashCache
  - 建创意主链 06/content.js:1810~2100（多语言 asset_feed_spec，adlabels 在 titles[]/videos[] 元素内部）
  - 错误 hintFor 在 06/content.js:2875~2930

## 八、必须继承的历史口径（不许违背）

1. **多语言不许退回单语言**（2.7.31 用户定）。asset_feed_spec 十键必须齐：
   `ad_formats, optimization_type, bodies, call_to_action_types, asset_customization_rules,
   additional_data, videos, titles, descriptions, link_urls`；`adlabels` 在 titles[]/videos[] 元素内部。
2. 三层状态（Campaign Status / Ad Set Run Status / Ad Status）要真发；认不出状态不静默。
3. 表里没写的列不许替用户挑（2.7.8）；表里写 No 的开关要说出来（2.7.9）。
4. 表里的 IG 号挂不上时按「不挂 IG」建并 warning，不硬失败（2.7.30）。
5. 「账户素材库里没列出」只能算 soft issue，不能当硬门槛（用户实测没有共享库也能导入）。
6. 报错要说出「是哪一类问题 + 出路」，不是甩 code。

## 九、要设计者回答的问题

1. **视频落地**：插件要不要、以及怎么把源视频重新落进目标户？给出具体 Graph 调用序列与失败降级。
2. **对象适配**：主页/像素/IG 三样，目标户里没有表里那个，怎么办才算「跟手动导入一样」？
   手动导入遇到这种会报什么、会怎么处理？插件该对齐哪一层？
3. **五张表的差异**：多语言 vs 单语言、有 Additional Video vs 没有、系列 PAUSED vs ACTIVE、
   预算在系列层 vs 在组层——每种差异在建的时候具体落到哪个字段。
4. **流程**：四步 UI 保留还是重做？开跑前的「户能力体检」该查哪几项、查到缺怎么呈现。
5. **可验证性**：建完之后怎么证明「跟手动导入一样」——回读哪些字段、跟什么比。
