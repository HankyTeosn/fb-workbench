# CHANGELOG · 2026-11-05 · 上户令牌与请求链路

## 1. `Failed to fetch` —— 请求搬到后台

内容脚本的 `fetch` 在 MV3 下仍受页面 CORS 约束，从 `adsmanager.facebook.com` 直连 `graph.facebook.com` 必然被拦，`host_permissions` 不豁免这一点。

- 新增 `bg/06.js`：`FB.reg('m06', …)` 只接 `type === 'graph'`，拼 `https://graph.facebook.com/{version}/{path}`；GET/DELETE 走查询串，其余用 `application/x-www-form-urlencoded`；`AbortController` 20 秒超时。回包 `{ok:true,data,status}` 或 `{ok:false,code,error}`，`code ∈ NO_TOKEN | BAD_PATH | NETWORK | BAD_RESPONSE`。
- `bg/core.js` 的 `importScripts` 增加 `/bg/06.js`。
- `06/content.js` 的 `request()` 改走 `FBKit.sendBg(...)`（25 秒超时）；`manifest.json` 的 06 内容脚本补 `shared/js/messaging.js`。

## 2. `An active access token must be used…` —— 令牌逐个试

拿到的第一个令牌不一定是能用的那个：页面里常同时存在用户令牌、广告专用令牌和过期残留。

- `06/token-bridge.js`：`findToken()` → `collectTokens()`，把主世界变量、localStorage、Bootloader、内联脚本、`performance` 资源 URL 里的令牌**全部收上来**去重（最多 6 个），回包带 `tokens: [{token, source}]`。
- `06/content.js`：新增 `tokensFromBridge()` / `candidateTokens()` / `probeToken()`（用 `me/adaccounts?fields=id,account_status&limit=1` 探一次，能读账户才算可用）/ `fp()`（只暴露前 6 位与长度）。`getToken()` 逐个试，第一个通过的缓存为 `{token, source, verified: true}`；全失败抛 `NO_TOKEN`，错误文案带首个失败原因和逐个探测明细。
- `ping()` 接住 `NO_TOKEN`，把 `probe` 明细回给界面。
- `06/popup.js`：校验失败时顶部显示「令牌可用性未通过」，提示区摊开「试过 N 个：window.__accessToken EAAabc…(214)✗，localStorage.token EAAdef…(198)✗」，不再只丢一句英文报错。
- `case 'token'` 只回答「有没有」与候选数量，不做网络探测。

## 3. 验证

| 脚本 | 结果 |
| --- | --- |
| `check.mjs` | ✓ |
| `smoke.mjs` | ✓ |
| `guard.mjs` | ✓（已注册模块含 m06） |
| `verify-constants.mjs` | ✓ |
| `verify-m06.mjs` | ✓ 11 项 |
| `verify-m06-token.mjs` | ✓ 8 项（新增「候选数量」「桥回包带 tokens 数组」） |
| `verify-m07.mjs` | ✓ 21 项 |
| `verify-export-logic.mjs` | ✓ 144 项 |
| `e2e.mjs` | ✓ 35/35 |
| `engine-baseline --compare` | ✓ 121 行 / 31 列 |

`manifest.json` 版本：`1.0.8 → 1.0.9`。

## 4. 诊断入口（1.0.10）

截图里看不到「到底装的哪一版」，也没法判断令牌错在哪，所以补了两样：

- 页头标题加版本徽标：`上户与巡检 v1.0.10`（`06/popup.js` 读 `chrome.runtime.getManifest().version`）。
- 右上角新增「诊断」按钮：对每个候选令牌分别打 `me`、`me/adaccounts`、`act_<当前户>` 三个端点，把 Graph 的原话逐行摊在 `#diagBox` 里（等宽小字、可整段复制）。
  - `06/content.js` 新增 `diag()` 与 `brief()`：`net:CODE` 表示后台发不出去，`err190 …` 表示 Graph 判令牌无效，`ok` 表示这个端点通。
  - 路由里加 `case 'diag'`。

## 1.0.12 → 1.0.15 实机联调：三个根因 + 删除提速

### ① `An active access token must be used to query information about the current user.`
`06\content.js` 的 `getAll()` 把查询串直接拼进 path，`bg\06.js` 再补 `?access_token=`，
URL 变成 `…?fields=…&?access_token=…`，Graph 解析不出令牌。
修：`splitPath(path)` 把 `?` 之后拆成 `qs`；`bg\06.js` 同样兜底（POST 时并入 body）。

### ② `Unknown path components: /{id}/adaccounts`
`paging.next` 是绝对 URL 且自带版本号，旧逻辑按固定版本前缀剥离，版本不一致时会留下
`v21.0/…`，`request()` 再前置一次版本 → `/v21.0/v21.0/…`。
修：新增 `relPath(u)`，同时削掉 host 与 `v\d+\.\d+/` 前缀。

### ③ 每次刷新弹「浏览器扩展程序故障」
manifest 里有两个 `world: "MAIN"` 的内容脚本（`02\token-bridge.js`、`06\token-bridge.js`），
Facebook 会据此判定扩展在干扰页面。两个桥已删除，令牌改由隔离世界读页面：
`tokensFromPerformance()`（`performance.getEntriesByType('resource')` 里的 `access_token=`）
与 `tokensFromInlineScripts()`（内联 `<script>` 文本里的 `"access_token":"EAA…"`）。
实测重载 Ads Manager 后页面里不再出现该弹窗。

### ④ 只删当前账户
`06\popup.html` 新增「只处理当前账户 `act_xxx`」开关（`#onlyCur`，无 `act` 参数时禁用），
`scan()` 与 `doDelete()` 都按它收窄范围，删除完成文案附「（跳过其他账户 N 条）」。

### ⑤ 删除并发
`deleteAds()` 改成并发池：默认 10 条同时发（上限 14），重试退避 1200ms→400ms，
进度每 3 条回调一次，界面显示「删除中 · Ns · 共 M 条（并发 10）」。
实测单条往返 252–298ms，16 条并发总耗时 1269ms（顺序约 4.5s），约快 4 倍；
853 条推算半分钟级。

### 实机结果（1.0.15，调试 Chrome）
- 令牌来源 `performance`，`已登录 Beatriz Alexandra Fuentes Calderon`
- 存活账户 47 个，下拉 48 项
- 全量扫描：找到 853 条被拒；只扫当前户：0 条（该户无 DISAPPROVED）
- 测试：`check` / `guard` / `verify-m06`(11) / `verify-m06-token`(8) / `verify-m07`(21) 全 0

## 1.0.16 删除进度：看得见删到哪、还要多久、有没有卡住

用户反馈：「删除要加上进度，我都不知道删到哪儿了，还要删多久。到底成还是失败，有没有卡住。」

### 后端（`06\content.js`）
- `deleteAds()` 增加计数：`okCount` / `failCount` / `running` / `startedAt`，每完成一条就回调（节流 120ms，首尾必报）。
- 回调分两种：`phase:'item'` 带 `{id,state,message}`，界面能直接给对应行打标；汇总帧带 `{done,total,ok,fail,running,ms}`。
- `case 'deleteAds'` 把进度用 `self.FBKit.emit({__m:'m06p', type:'deleteProgress', runId, data})` 广播给扩展页面。
- `shared\js\messaging.js` 新增 `FBKit.emit()`：单向广播，不等回包，避免 `chrome.runtime.sendMessage` 被页面侧规则拦。

### 前端（`06\popup.*`）
- 进度条 `#prog` 放在列表**上方**（原来在最底下，看不见）：`已处理 164 / 197 条（83%）`、`剩余约 4 秒`、`成功 154 · 失败 10 · 处理中 9 条`。
- 卡住检测：6 秒没动静显示「⏳ N 秒没动静」，20 秒显示「⚠ Ns 没进展，可能在重试或撞限流」，整块转橙色。
- 完成后：条满，成功全绿 / 有失败橙色，`完成：成功 154 / 197 条，失败 43 条` + `用时 24 秒`。
- 失败原因翻译成人话（`explainReason`）：`pending action` → 「该账户有待处理事项：去 Ads Manager 顶部把提示/条款处理掉」，另有频率限制 / 没权限 / 令牌失效 / 已不存在几种。
- 失败按「账户 + 原因」归组（`groupFails`），只显示前 20 组，形如 `B 1802 · 1900000000000095（10 条）：该账户有待处理事项…`，并可「重试这些失败项」。
- 行内增量更新 `patchRow()`：只改那一条的状态文案，不整表重绘（372 行重绘会卡）。
- 顺带修：重载扩展后直接点扫描，账户表是空的会误报「没有可用账户」→ `scan()` 先自动 `refresh()`，再重新计算 `acts`；新一轮扫描会清掉上一轮残留的诊断红字。

### 实测（调试 Chrome，真实登录态）
- 197 条：6 秒时 83%，`剩余约 4 秒`，最终 `成功 154 / 失败 43`、用时 24 秒（失败全是 `pending action`，属账户侧待办）。
- 12 条 / 48 条：全成功，2 秒 / 6 秒。
- 10 条（B 1802 那个户）：0 成功 10 失败，归组显示一条原因，可点重试。
- 测试：`verify-m06.mjs` 加「删除进度条元素在」「失败区默认收起、带重试按钮」两条，13/13 通过；`check` / `guard` / `verify-m06-token` / `verify-m07` 全 0。

## 2.0.2 「假删」根因修复 + 只删审核被拒 + 无法删除的单独归类

### 假删是怎么回事
`removeOne()` 里原来这么判断：

```js
if (isGone(e)) { state = 'ok'; message = '本来就不在了（视为已删）'; break; }
```

而 `isGone()` 只看了 `code === 100`。可 Facebook 对**创意里的帖子已经不可用**的广告，
返回的也是 `code 100`，只是带 `error_subcode 2446289`：

```
Invalid parameter / OAuthException
error_subcode 2446289
error_user_title  广告创意未完成
error_user_msg    你为广告选择的帖子不可用，它可能已被删除，或是你没有查看权限。请检查广告创意并重试。
```

结果就是：**删失败了 → 被当成「本来就不在了」→ 界面报「已删除」→ 下次扫描它还在**。
这就是「假删」的全部原因，跟并发、跟令牌都无关。

### 修法
1. `isGone()` 收紧：`error_subcode === 2446289`、`Invalid parameter`、「帖子不可用 / 创意未完成 / 没有查看权限」
   一律**不算**已删；只有 `does not exist` / `unknown object` / `not found` / `unsupported get request` 才算。
2. 新增 `isUnfixable()`：命中 2446289 时状态记为失败，原因写「帖子/创意已失效，接口删不掉：<FB 原话>」，
   并用 `break` 跳出重试（重试多少次都一样）。
3. 前端 `explainReason()` 增一条：这类广告「去 Ads Manager 里直接归档它」，并且失败按账户+原因归组。
4. 新增「删不掉的移出列表」按钮：把这次失败的广告加入忽略名单（`chrome.storage.local['m06.ignored']`），
   之后扫描不再列出，提示语写「另有 N 条在忽略名单里」，旁边有「恢复忽略的 N 条」可撤销。
   **不是假装删掉了**——广告仍在账户里，只是不再占你的列表。

### 只删「审核被拒」
- `scanRejected()` 的请求参数从 `['DISAPPROVED','WITH_ISSUES']` 收成 `['DISAPPROVED']`；
- `isRejected()` 直接 `return ad.effective_status === 'DISAPPROVED'`，不再看 `issues_info` 错误码；
- `doDelete()` 在选池阶段再过滤一次 `effectiveStatus === 'DISAPPROVED'`，
  未投放 / 准备中 / 未发布 即使被勾上也跳过；
- 界面口径说明同步改成「只看 effective_status = DISAPPROVED（审核被拒）。未投放 / 准备中 / 未发布 一律不碰」。

### 顺带
- 扫完不再自动全选（原来 `selected = new Set(items.map(...))`，扫完 300 条全勾着，
  手一碰「删除选中」就全删了）。现在扫完是 0 条已选，要人自己点「全选」或逐条勾。
- 删除中多了一个「停止」按钮：`stopDelete` 按 runId 置停止位，worker 抢下一条前检查，收尾时把已完成的计数照常报出来。

### 实测（真实登录态）
- 同一批 308 条 DISAPPROVED：抽查 6 个不同账户各 1 条，`DELETE` 全部返回 `subcode 2446289`
  （归档 `POST status=ARCHIVED` 同样被拒），回读确认 `status=ACTIVE`、`effective_status=DISAPPROVED` 原封不动。
- 修复后同样操作：界面显示「完成：成功 0 / 4 条，失败 4 条」，
  行内文案「失败：帖子/创意已失效，接口删不掉：你为广告选择的帖子不可用…」，不再谎报成功。
- 忽略名单：移出 2 条后列表 306 条，重扫提示「找到 306 条被拒（另有 2 条在忽略名单里）」。
- 测试：`check` / `guard` / `verify-m06` / `verify-m06-token` / `verify-m07` / `e2e`(35/35) 全 0。

## 2.0.2 → 2.0.3 「假删」取证与口径修正

### 假删怎么来的
旧 `isGone()` 只看 `code === 100`，而 Meta 对「创意帖子已失效」返回的也是 100，
只是多了子码 `2446289`。于是删除失败被当成「本来就不在」，界面报成功，下次扫描原样出现。

现在 `isGone()` 只认 `does not exist / unknown object / not found / unsupported get request`，
并新增 `isUnfixable()`（命中 2446289）→ 报「帖子/创意已失效，接口删不掉：<FB 原话>」且不再重试。

### 口径：未投放也算被拒
`isRejected()`：`DELETED/ARCHIVED` 直接排除；`DISAPPROVED` 直接算；
`NOT_DELIVERING` / `WITH_ISSUES` 需命中拒绝文案或 `2490468 / 2446289` 才算，
准备中（`IN_PROCESS`）/ 未发布不动。

注意：`effective_status` 过滤参数里**不能写 `NOT_DELIVERING`**，Meta 会整个请求回
`Invalid parameter`。实际请求仍用 `['DISAPPROVED','WITH_ISSUES']`，由客户端 `isRejected()` 二次判定。

### 行的标注
`AD_FIELDS` 追加 `creative{object_type}`；`POST_DELETED` 的行尾显示「· 创意帖子已失效（删不掉）」，
删除完成统计里单列「（其中 N 条帖子已失效，Meta 拒绝删除）」。

### 强制删除的实测结论（这是重点）
对样本 `52580588198010`（账户 `1900000000000012`，`POST_DELETED` 的动态商品广告）逐层试过：

| 路径 | 结果 |
|---|---|
| `DELETE /{ad}` | 100 / 2446289 帖子不可用 |
| `POST /{ad} {status: DELETED\|ARCHIVED}` | 同上 |
| `DELETE /{creative}` | 200 / 1487235 有投放中的广告组在用 |
| `POST /{ad} {creative_id: 另一个创意}` | 2446289 |
| `DELETE /{adset}`、`DELETE /{campaign}` | 2446289（校验级联到子广告） |
| 先把系列/广告组改 ACTIVE 再删 | 仍是 2446289 |
| Ads Manager 界面「操作 → 删除」 | 页面返回，回查仍是 ACTIVE / DISAPPROVED |
| Ads Manager 界面删广告系列 | 提示「你的内容存在错误，需要修复才能发布」 |

结论：`POST_DELETED` 的创意是 Meta 侧的孤儿引用，Graph 与界面的删除都被同一个校验挡住。
唯一能解锁的是**把被删的帖子/商品目录恢复**（创意重新有效），或让 Meta 支持清理。

### 本轮还改了
- 扫描完成**不再自动全选**（原 `selected = new Set(items.map(...))`，一碰删除就全删）
- 删除中可「停止」：`STOP[runId]` 标志 + `stopDelete` 消息
- 「移出列表」忽略名单（`m06.ignored`）—— 按用户要求**不作为删除的替代**，仅临时降噪

## 2.0.4 强制删除：换创意绕过 2446289（关键突破）

参考 `<用户目录>\Desktop\鲸投\src\main\engine\deletion.ts` 的做法，把「帖子已失效删不掉」打通了。

### 原理
Meta 的删除校验要求「广告创意可发布」。创意引用的帖子被删后（`object_type = POST_DELETED`），
校验永远不过，于是 DELETE / 改状态 / 删广告组 / 删广告系列 / 界面删除 全部失败（2446289）。
但**换创意本身是允许的**：把 `creative` 指到一个新建的占位创意，同时 `status=PAUSED`，
校验对象就变成了那个占位创意 → 通过 → 再 DELETE 就真的删掉了。

### 实现（`06\content.js`）
- `ensurePlaceholder(act)`：`GET me/accounts?fields=id,tasks` 取一个 `tasks` 含 `ADVERTISE` 的主页 →
  `POST {act}/adcreatives` 造 `FBW_CLEANUP_<ts>` 占位创意（`object_story_spec.link_data`）。
  占位创意按账户缓存，整批只造一次。
- `repairAndDelete(id)`：读 `account_id` → 拿占位创意 →
  `POST /{ad} { creative:{"creative_id":…}, status:"PAUSED" }` → `DELETE /{ad}`。
  换完创意后 Meta 有时仍回一次 2446289（内部状态没刷过来），停 400/800/1200ms 重试 3 次。
- `repairAdvertiser(adId, act)`：换创意报「请提供已验证的广告主」时，从同户其它广告组借
  `regional_regulation_identities`（必须唯一一组），写回这条广告的广告组后重试。
- `dropPlaceholder()`：整批结束后删掉占位创意，不留垃圾。
- `removeOne()` 命中 2446289 时先走修复；修好记 `message='创意已失效，替换占位创意后删除'`、`repaired=true`。
- `06\popup.js`：行尾标注改成「· 创意帖子已失效（会自动替换创意再删）」；
  完成统计追加「· 其中 N 条替换失效创意后删掉」。

### 实测（真实账户，调试 Chrome）
| 场景 | 结果 |
|---|---|
| 账户 `1900000000000012` 5 条 | 5/5 删除成功，其中 4 条走换创意修复 |
| 账户 `874579221661840` 1 条 | 修复成功 |
| 账户 `809791991670968` 1 条 | 修复成功 |
| 账户 `843466394847257` 1 条 | 先报「请提供已验证的广告主」→ 补广告主后成功 |
| 账户 `1900000000000067` 8 条 | 6 条成功（全部 repaired），2 条仍失败 |
| 账户 `1900000000000095` 6 条 | 全失败，原因是账户级 `pending action`，不是创意问题 |

失败的那 2 条会在列表里标「帖子/创意已失效，替换创意后仍删不掉：<Meta 原话>」，不谎报成功。
全量扫描：43 个存活账户共 317 条被拒，其中 268 条是 `POST_DELETED`（这批现在大部分能删掉了）。

版本 **2.0.4**；`check` / `guard`(43 JS) / `verify-m06`(13) 全 0。

## 2.1.0 → 2.1.1 扫描进度、删除转后台、广告主缺失修复

### 扫描进度
`06\content.js` 的 `scanRejected` 每扫完一个户就 `FBKit.emit({__m:'m06p', type:'scanProgress', data})`；
`06\popup.js` 监听后刷 `#scanBarFill` 与提示「扫描中 N / M 个户 · 已找到 K 条」。

### 删除搬到后台
- `bg\06.js` 内置删除引擎（`JOB` + 并发池 8，上限 14），`deleteJob` / `jobState` / `stopJob` 三个指令。
- 弹窗只负责「启动 + 每 600ms 轮询」；**关掉弹窗、切页签、关掉整个扩展页都不影响后台继续删**，重新打开能接上同一条进度。
- 重开时用 `job.results` 补回关窗期间错过的失败项，不会漏记账。

### 广告主缺失（subcode 3858634）
换创意时报「请提供已验证的广告主」——同户里可能有多组广告主（实测 `act_900000000000027`
有 7 组 A、23 组 B）。修复：优先借同一广告系列里其它广告组用的那组，退而取全户出现最多的那组，
写回 `regional_regulation_identities` 后再换创意。

### 超时与占位创意
- `graph()` 支持逐次超时，换创意 / 删除放宽到 45 秒（原来 20 秒在换创意那步会误判超时）。
- 占位创意改成**按户缓存**（`PLACEHOLDER.byAct`），批末统一删除，不再每来一条广告重建一次。

### 实测（真实登录态）
- 单户 5 条（原全失败）：修复后 **5/5 成功**。
- 跨 14 个户 20 条：55 秒跑完，成功 13，失败 7（5 条账户级 `pending action`、2 条 Meta 抽风的
  `An unexpected error has occurred`，可用「重试这些失败项」再来一遍）。
- 关掉 shell 页后 6 条任务仍在后台跑完（`done 6 / total 6`）。
