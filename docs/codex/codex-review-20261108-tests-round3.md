# 七个新测试文件复核（2026-11-08，第三轮）

确认 **37 条问题，涉及 49 个独立存活变异**。全部采用同一判据：改坏临时副本中的源码，原测试整文件仍通过；再加强临时夹具或断言，正常源码通过、同一变异失败。没有通过添加注释保留源码守护字串等方式规避测试。源码守护断言也计入整文件结果。

| 原测试 | 基线通过数 | 本报告收录的存活变异数 |
|---|---:|---:|
| verify-m06-runtime.mjs | 53 | 12 |
| verify-m06-copy.mjs | 65 | 2 |
| verify-m06-popup-flows.mjs | 94 | 15 |
| verify-m06-tracked.mjs | 48 | 5 |
| verify-m06-identities.mjs | 39 | 4 |
| verify-m06-pages-billing.mjs | 62 | 5 |
| verify-m06-creative-builders.mjs | 70 | 6 |
| 合计 | **431** | **49** |

以下行号指项目原文件；变异均独立施加。每条“仍绿”指整个对应测试文件退出码为 0；每条改法均有已运行的最小加强版本，退出码为“原源码 0 / 变异源码 1”。未改项目测试及业务源码，只新增本报告。未重复用户给出的两个先例。

## 1. tools/verify-m06-runtime.mjs（6 条）

### R1. 固定素材响应掩盖请求字段错误，图片分页大小也没有观察点

- **位置 / 用例**：`tools/verify-m06-runtime.mjs:155–166`，`[2] 视频收进 Set / 图片收进 Set / 每页 500 条`。
- **已验证变异**：`06/content.js:1581` 视频请求 `fields:'id'` 改为 `'name'`；`:1585` 图片请求 `fields:'hash'` 改为 `'id'`；同处图片 `limit:'500'` 改为 `'1'`。三个变异各自仍 **53/53**。
- **为什么测不到**：getAll 只根据路径提供预制素材，不根据 fields 投影；请求根本不取 id/hash，夹具仍把它们送回来。500 条断言只检查 calls[0]（视频），没有检查图片。
- **怎么改**：让夹具仅在请求正确字段时返回 id/hash，或精确核对两次请求参数；补 calls[1].qs.limit。已验证字段变异分别触发“视频/图片收进 Set”失败，limit 变异触发新增图片分页断言失败。
- **证据 ID**：`media-video-fields`、`media-image-fields`、`media-image-limit`。

### R2. 快照只验键名，多数字段保持初值，硬编码默认值也通过

- **位置 / 用例**：`tools/verify-m06-runtime.mjs:205–219`，`[3] 字段齐全 / stage 透传 / got 透传`。
- **已验证变异**：`06/content.js:2475–2477` 将 running/path/page/images/videos 分别硬编码为 false/空串/0/0/0；另独立将 `:2479` error 硬编码为空串。各 **53/53**。
- **为什么测不到**：用例只修改 startedAt、stage、got；其余六个字段在夹具里始终等于硬编码默认值。Object.keys 只能保护键存在。
- **怎么改**：设置 running=true、path='folder-X'、page=3、images=4、videos=5、error='boom'，深比快照值。已验证两种变异均在新增断言处失败（正常源码 **54/54**）。
- **证据 ID**：`progress-defaults`、`progress-error`。

### R3. 保留一位小数的样本区分不了 round 和 floor

- **位置 / 用例**：`tools/verify-m06-runtime.mjs:213,217`，`[3] elapsed 是秒、保留一位小数`。
- **已验证变异**：`06/content.js:2478` Math.round 改 Math.floor，仍 **53/53**。
- **为什么测不到**：耗时 12345ms，四舍五入和向下取整都得到 12.3。
- **怎么改**：耗时改 12355ms、期望 12.4；原源码 **53/53**，变异 **52 过 / 1 失败**，实际 12.3。
- **证据 ID**：`progress-round`。

### R4. 非法素材同时违反多个条件，掩盖字符集及上限校验失效

- **位置 / 用例**：`tools/verify-m06-runtime.mjs:252–268`，`[4] 只收合法的两种（hash 32 位 / videoId 6-20 位）`。
- **已验证变异**：`06/content.js:2498` hash 正则字符集由 `[0-9a-f]` 放宽为 `[0-9a-z]`、长度由 `{32}` 放宽为 `{32,}`；`:2499` 视频正则由 `\d{6,20}` 改为 `.{6,20}`、另独立改为 `\d{6,}`。四个变异分别仍 **53/53**。
- **为什么测不到**：非法 hash 只有 'zz'，放宽字符集后仍会被长度挡住；没有超过 32 位的合法十六进制串。非法视频只有短数字 '12'，没有正确长度的非数字串或超长数字串。
- **怎么改**：分别用 `'z'.repeat(32)`、`'a'.repeat(33)`、`'abcdef'`、`'1'.repeat(21)` 作为独立非法项，保留原合法两项及期望条数 2。四组均已验证正常源码 **53/53**、对应变异 **50 过 / 3 失败**。
- **证据 ID**：`absorb-hash-charset`、`absorb-hash-long`、`absorb-video-charset`、`absorb-video-long`。

### R5. 收纳只验条数，没有证明素材标识被保存

- **位置 / 用例**：`tools/verify-m06-runtime.mjs:265–269`，`[4] 只收合法的两种 / total 等于条数 / 也进了 byFolder`。
- **已验证变异**：`06/content.js:2502` item 中 hash、videoId 都写为 null，保留 name 和 __k，仍 **53/53**。
- **为什么测不到**：插入条数、名称、按 __k 去重都保持成立，实际图片 hash 和视频 ID 已完全丢失。
- **怎么改**：比较收纳结果的 `[hash, videoId]`，期望 `[['a'.repeat(32),null],[null,'999888']]`，并核对文件夹内同样的值。已加前一断言验证正常源码 **54/54**、变异失败。
- **证据 ID**：`absorb-asset-identifiers`。

### R6. 单文件夹夹具掩盖 byFolder 与全局数组错误共用

- **位置 / 用例**：`tools/verify-m06-runtime.mjs:273–278`，`[4] 同一个素材重复递也只留一条 / byFolder 里也不重复`。
- **已验证变异**：`06/content.js:2505` 取得文件夹数组改为 `const b = captured.byFolder[fid] = captured.assets;`，仍 **53/53**。
- **为什么测不到**：每个检查文件夹内容的 boot 只给一个文件夹；全局数组和该文件夹数组的内容恰好相同。
- **怎么改**：同一 boot 先向 123456 收素材 A，再向 654321 收不同素材 B；全局为两项，每个文件夹各一项。已验证正常源码 **54/54**，变异两文件夹长度变成 `[2,2]` 而失败。
- **证据 ID**：`absorb-folder-alias`。

## 2. tools/verify-m06-copy.mjs 与 tools/verify-m06-popup-flows.mjs（15 条）

以下 17 个变异分别保持原 copy **65/65**、flows **94/94**。每项均完成加强后的正常源码绿 / 变异红；其中 PF5 合并了三个丢失 await 的独立变异。

### PF1. 未勾自动发布与未完成状态同时挡住发布
- 位置：`tools/verify-m06-copy.mjs:223-232`，用例 `[3] 没勾自动发布：不再调接口`；源码 `06/popup.js:1708`。
- 变异：删 `$('autoActive').checked && `。复制层仍 65/65。
- 原因：未勾时状态也为 running，因此状态条件独立阻止发布；没有 completed+未勾组合。
- 改夹具：该用例返回 completed，保留 objects 非空且 autoActive=false，并将状态显示期望改 completed；原绿，变异报接口次数期望1实际2。
- 证据：`results.json` ID `copy-auto-checkbox`。

### PF2. 提交期按钮禁用完全未观察
- 位置：`tools/verify-m06-copy.mjs:181-193,204-210`，用例提交成功/失败恢复按钮；源码 `06/popup.js:1679`。
- 变异：删 `$('copyBtn').disabled = true;`；65/65。
- 原因：只看调用前后按钮均为 false，从未在 call(copyAds) 尚未完成时检查。
- 改夹具：在 call(copyAds) 桩入口检查 copyBtn.disabled 为 true，或挂起请求后断言禁用，再释放并断言恢复。已用前者验证原绿/变异红。
- 证据：`results.json` ID `copy-disable-during-call`。

### PF3. onlyCurrent 的 DOM 桩接受任意 ID
- 位置：`tools/verify-m06-popup-flows.mjs:95-99`，用例 `[1] 有当前户且勾了 → true`；源码 `06/popup.js:183`。
- 变异：两处 onlyCur 改 wrongCur；94/94。
- 原因：`f(act, () => ({checked}))` 忽略传入 ID，错误元素也能取到。
- 改夹具：只在 id==='onlyCur' 时返回 checkbox，其他 ID 返回 null；原绿/变异红。
- 证据：`results.json` ID `only-current-wrong-selector`。

### PF4. 忽略名单的真实 storage key 被测试常量替代
- 位置：`tools/verify-m06-popup-flows.mjs:135,143,239`，用例 `[2] 写的是 m06.ignored`；源码 `06/popup.js:19`。
- 变异：`const IGNORE_KEY = 'm06.ignored';` 改 `'m06.WRONG'`；94/94。
- 原因：测试只切函数，并直接注入正确字面量 m06.ignored；生产常量改坏不参与执行。
- 改夹具：像 LASTADV_KEY 一样切真实 IGNORE_KEY，factory 使用该值；原绿/变异红（实际 key m06.WRONG）。
- 证据：`results-final.json` ID `ignored-key-constant-injected-away`。

### PF5. 立即完成的 storage 桩掩盖丢失 await（3 个独立变异）
- 位置：`tools/verify-m06-popup-flows.mjs:113,142-145` `[2] 存忽略名单`；`175,202-207` `[4] 存了盘`；`334,348-350` `[7] 按户存`。
- 源码/变异分别为：`06/popup.js:554` saveIgnored 去掉 await storage.set；`:570` ignoreLastFails 去掉 await saveIgnored；`:863` rememberAdvertiser 去掉 await storage.set。每个单独变异均94/94。
- 原因：假 set 在 Promise 返回前同步 push/赋值，函数不等待也立刻看见持久化结果。
- 改夹具：set 桩先 `await new Promise(setImmediate)` 再记录写入；调用结束后断言恰好写入一次及内容。三个变异均已验证原绿/变异红（remember 用例当前直接读 sets[0]，变异会 TypeError；建议加长度断言得到明确失败）。
- 证据：`results-extra.json` IDs `saveIgnored-no-await-storage`、`ignoreLastFails-no-await-save`、`rememberAdvertiser-no-await-storage`。

### PF6. 有内容显示忽略按钮的夹具一开始已经可见
- 位置：`tools/verify-m06-popup-flows.mjs:157-160`，`[3] 有内容就露出来`；源码 `06/popup.js:560`。
- 变异：toggle 改 `if (ignored.size === 0) u.classList.add('hidden');`，只藏不显；94/94。
- 原因：u2 初始没有 hidden，完全不执行显示动作也满足断言。
- 改夹具：u2 初始带 hidden，或同一按钮先空名单隐藏再加内容重画；原绿/变异红。
- 证据：`results.json` ID `ignore-btn-does-not-unhide`。

### PF7. 恢复忽略的“存了空数组”把未写入兜底成空数组
- 位置：`tools/verify-m06-popup-flows.mjs:243-246`，`[5] 存了空数组`；源码 `06/popup.js:582`。
- 变异：删 clearIgnored 内 `await saveIgnored();`（整个调用）；94/94。
- 原因：`(b.sets[0] && b.sets[0]['m06.ignored'] || []).length` 在 sets 完全为空时也为0。
- 改夹具：先断言 sets.length===1，再精确断言 sets[0]['m06.ignored']===[]；临时直接深比数组已验证原绿/变异红（undefined≠[]）。
- 证据：`results-final.json` ID `clearIgnored-no-storage-write`。

### PF8. CSV 数据列内容未断言
- 位置：`tools/verify-m06-popup-flows.mjs:293-312`，`[6] 表头九列`及导出内容用例；源码 `06/popup.js:593`。
- 变异：行中的 it.actId 改 it.id；94/94。
- 原因：只验表头和散落的 name/reason/result 子串，Account ID 等列写错不影响任何断言。
- 改夹具：用互不相同的字段值，解析后逐行逐列深比（或至少精确断言整行）。已新增第一行含 act_1 的完整字段前缀断言，原95绿/变异红。
- 证据：`results.json` ID `export-account-column-wrong`。仅验证了 Account ID 错列，其他列不额外声称已变异。

### PF9. CSV 夹具没有仅含换行的字段
- 位置：`tools/verify-m06-popup-flows.mjs:295-309`，`[6] CSV 转义`；源码 `06/popup.js:607`。
- 变异：csv 的检测正则 `/[",\r\n]/` 改 `/[",]/`；94/94。
- 原因：现有特殊字符只有逗号和引号，去掉换行检测仍通过。
- 改夹具：加入 name/reason 为 first\nsecond 或 first\rsecond 且不含逗号/引号的记录，断言整字段带双引号。已追加 `csv('first\nsecond')` 精确结果断言验证原95绿/变异红。
- 证据：`results-extra.json` ID `csv-no-newline-escaping`。

### PF10. Blob 的创建与下载 URL 的输入没有关联验证
- 位置：`tools/verify-m06-popup-flows.mjs:273-275,302-313`，`[6] 生成一个blob / 下载`；源码 `06/popup.js:599`。
- 变异：`URL.createObjectURL(blob)` 改 `URL.createObjectURL(null)`；94/94。
- 原因：createObjectURL 桩忽略实参，始终返回 blob:fake；即使没有把导出 Blob 传给浏览器，仍算下载成功。
- 改夹具：记录 createObjectURL 参数并断言严格等于 b.blobs[0]，返回 token 再检查点击链接的 href。已用桩校验参数包含 CSV 表头验证原绿/变异红。
- 证据：`results-final.json` ID `export-create-url-wrong-argument`。

### PF11. 文件名带时间戳实际只断言固定前缀
- 位置：`tools/verify-m06-popup-flows.mjs:299,314`，`[6] 文件名带时间戳`；源码 `06/popup.js:612`。
- 变异：stamp 返回 `'constant'`；94/94。
- 原因：has 只找“被拒广告清单-”，没有读取固定 Date 得出的年月日时分。
- 改夹具：根据固定 Date 精确断言整个文件名（本机 `被拒广告清单-20231115-0613.csv`）；原绿/变异红。
- 证据：`results.json` ID `export-timestamp-constant`。

### PF12. recallAdvertiser 无户返回空串被没有空键的 bag 掩盖
- 位置：`tools/verify-m06-popup-flows.mjs:342-345`，`[7] 没有户也给空串`；源码 `06/popup.js:847`。
- 变异：删 `if (!act) return '';`；94/94。
- 原因：bag 没有 '' 键，继续访问 bag[''] 最终也得空串。
- 改夹具：bag 放入 `'' : { beneficiary:'串户公司', at:0 }` 干扰项，调用空 act 应仍返回 ''；原绿/变异红。也可跟踪 get，断言空 act 不访问存储。
- 证据：`results-extra.json` ID `recallAdvertiser-no-act-guard`。

### PF13. 广告主“最近20户”的时间与插入顺序相同
- 位置：`tools/verify-m06-popup-flows.mjs:359-366`，`[7] 最老的那个被删了`；源码 `06/popup.js:861`。
- 变异：`.sort((a,b)=>(bag[b].at||0)-(bag[a].at||0))` 改 `.reverse()`；94/94。
- 原因：k0..k24 的插入与 at 都递增，倒序插入恰好等于按时间排序，错误实现结果一致。
- 改夹具：时间打乱/逆序，断言保留的是 at 最大的20项；已把 at 改24-i、最老断言改k24，原绿/变异红。
- 证据：`results.json` ID `advertiser-reverse-insertion-order`。

### PF14. setStage 的 DOM 桩接受任意 ID
- 位置：`tools/verify-m06-popup-flows.mjs:374-379`，`[8] 四步导航`；源码 `06/popup.js:835`。
- 变异：paneImport 改 wrongPane；94/94。
- 原因：`fn(() => pane)` 忽略 ID，写错目标仍拿到同一 pane。
- 改夹具：仅 paneImport 返回 pane，其他返回 null，最好放另一个 dataset 作为干扰；原绿/变异红。
- 证据：`results.json` ID `stage-wrong-selector`。

### PF15. 未完成重建的 storage 桩把任何 key 都当重建存档
- 位置：`tools/verify-m06-popup-flows.mjs:437,446-451`，`[10] 卡片露出来 / 进度`；源码 `06/popup.js:48`。
- 变异：该行 get 和结果索引的 m06.rebuild 同时改 m06.lastScan；94/94。
- 原因：get(k) 一律返回 `{[k]:stored}`，完全无关实际存储命名空间。
- 改夹具：存档对象按 key 真正存，只有 m06.rebuild 能拿到目标记录；已用 key 校验验证原绿/变异红。
- 证据：`results.json` ID `unfinished-wrong-storage-key`。


## 3. tools/verify-m06-tracked.mjs（5 条）

### T1. read 夹具提前授予执行权，重新 claim 没有作用

- **位置 / 用例**：`tools/verify-m06-tracked.mjs:239,245–247`，`[4] 没拿到执行权就等别人落盘`；源码 `06/content.js:2346`。
- **变异 / 结果**：将 owner 存在时重新调用 rebuildClaim 改为 `claim = read`，仍 **48/48**。
- **为什么测不到**：read 已返回 claimed:true、owner:OWNER 及 c9，与第二次 claim 一样；跳过认领也得到预期结果。
- **怎么改**：read 仍返回 claimed:false、owner:'other'；仅第二次 claim 返回执行权，并核对 claim 次数。已仅修改 read 夹具验证正常源码 **48/48**、变异 **47 过 / 1 失败**。
- **证据 ID**：`tracked-reclaim`。

### T2. checkpoint 的待发布断言只覆盖 false

- **位置 / 用例**：`tools/verify-m06-tracked.mjs:321–331`，`[8] checkpoint 落盘带 publishPending`；源码 `06/content.js:2399`。
- **变异 / 结果**：`publishPending: !!opts.active && !!value.complete` 末尾加 `&& false`，仍 **48/48**。
- **为什么测不到**：checkpoint 只传 complete:false，330、331 行重复断言 false；正常返回后的最终 save 还会再次写入，不能替 checkpoint 作证。
- **怎么改**：active:true，调用 checkpoint({complete:true,...})，观察这一次 save 的 publishPending:true；checkpoint 后抛哨兵错误，隔开最终 save。已验证正常源码 **49/49**、变异 **48 过 / 1 失败**。
- **证据 ID**：`tracked-checkpoint-pending`。

### T3. activation 空数组也算“记了激活情况”

- **位置 / 用例**：`tools/verify-m06-tracked.mjs:350`，`[9] 结果里记了激活情况`；源码 `06/content.js:2413`。
- **变异 / 结果**：`activation.push((await activate([id], opts.runId))[0])` 改为只 await activate，不 push，仍 **48/48**。
- **为什么测不到**：只查 Array.isArray，空数组也满足；激活调用次数和顺序不受影响。
- **怎么改**：深比 activation 为 c1、s1、a1 三个 `{id,ok:true}` 结果。已替换该断言验证正常源码 **48/48**、变异 **47 过 / 1 失败**（实际 []）。
- **证据 ID**：`tracked-activation-results`。

### T4. shouldStop 只查函数类型，从未执行

- **位置 / 用例**：`tools/verify-m06-tracked.mjs:394–399`，`[13] 停止标记要传到 rebuildCampaign`；源码 `06/content.js:2395`。
- **变异 / 结果**：回调改为 `shouldStop: async () => false`，仍 **48/48**。
- **为什么测不到**：run 只保存 opts，不调用 shouldStop；read 默认还是 stop:false，恒 false 的实现也符合夹具。
- **怎么改**：后台 read 返回 stop:true，run 内 await shouldStop 并断言 true；再覆盖 false 及读调用。已用 true 分支验证正常源码 **49/49**、变异 **48 过 / 1 失败**。
- **证据 ID**：`tracked-shouldStop`。

### T5. “不是 active 就不发布”被外层无待发布状态挡住

- **位置 / 用例**：`tools/verify-m06-tracked.mjs:355–361`，`[10] 不是 active 就不发布`；源码 `06/content.js:2405`。
- **变异 / 结果**：内层 `if (opts.active)` 改 `if (true)`，仍 **48/48**。
- **为什么测不到**：默认存档 result:null、publishPending:false，本轮 active:false；外层 publishPending 已阻止进入，内层条件是否正确无影响。
- **怎么改**：claim 返回历史已完成 result 和 publishPending:true，当前 active:false，断言 activate 零次。已验证正常源码 **49/49**、变异 **48 过 / 1 失败**（实际激活一次）。
- **证据 ID**：`tracked-inactive-pending`。

## 4. tools/verify-m06-identities.mjs（2 条）

### I1. 地区身份键只测单侧，另一侧映射改错仍全绿

- **位置 / 用例**：`tools/verify-m06-identities.mjs:157–171`，`[5] 澳洲金融 / 只有类别没有 ID 的那一边不写 / 类别是数组也行`；源码 `06/content.js:1185–1187`。
- **已验证变异**：分别将 australia_finserv_payer、india_finserv_beneficiary、singapore_universal_payer 映射改为同地区的 wrong 字段名。三个独立变异均 **39/39**。
- **为什么测不到**：澳洲与新加坡只输入 beneficiary，印度只输入 payer；另一侧键永远不生成。“五个认得的都留着”只测类别名，没有测试全部身份键。
- **怎么改**：每个地区补 beneficiary 和 payer 同时非空的用例，逐键深比，原来的单侧缺省用例继续保留。临时各补缺的 ID 与期望键，三组均为正常源码 **39/39**、变异 **38 过 / 1 失败**。
- **证据 ID**：`ident-australia-other-side`、`ident-india-other-side`、`ident-singapore-other-side`。

### I2. trim 正例只给 beneficiary，payer 的尾空格未覆盖

- **位置 / 用例**：`tools/verify-m06-identities.mjs:134,136`，`[4] 只有付款方 / 前后空格会 trim`；源码 `06/content.js:1197`。
- **变异 / 结果**：payer 的 trim 改 trimStart，仍 **39/39**。
- **为什么测不到**：payer 正例都是 '222'，唯一非空 trim 正例只测 beneficiary。全空格用例在 trimStart 下也变为空串，仍然通过。
- **怎么改**：付款方正例改成 `' 222 '`、期望仍为 '222'。正常源码 **39/39**，变异因尾空格残留被数字校验拒绝而退出 1。正式测试可捕获异常后深比结果，使失败信息更明确。
- **证据 ID**：`ident-payer-trim`。

## 5. tools/verify-m06-pages-billing.mjs（5 条）

以下每个独立变异原测试均 **62/62**；各增加一个观察点后，正常源码 **63/63**、变异 **62 过 / 1 失败**。

### P1. pageInstagram 请求错节点，固定响应照样给 IG

- **位置 / 用例**：`tools/verify-m06-pages-billing.mjs:93–95`，`[1] 读得出 IG 账号 id`；源码 `06/content.js:1232`。
- **变异**：api(id,...) 改 api('act_'+id,...)。
- **为什么测不到**：api 桩忽略请求路径；主页查询错成账户查询仍得到预制 IG。
- **怎么改**：只有路径 '111' 返回该主页绑定，其他路径空或抛错，并检查 b.calls[0].p。已用路径断言验证转红。
- **证据 ID**：`P1`。

### P2. 唯一裸响应是“没绑 IG”，接收裸响应的 fallback 无效也通过

- **位置 / 用例**：`tools/verify-m06-pages-billing.mjs:99–100`，`[1] 没绑 IG 给空串`；源码 `06/content.js:1233`。
- **变异**：`(js && js.data) || js || {}` 改 `(js && js.data) || {}`。
- **为什么测不到**：所有有 IG 正例都包在 data；唯一裸响应没有 IG，被整个丢弃仍得空串。
- **怎么改**：补裸响应 `{instagram_business_account:{id:'123456'}}`，期望 '123456'。已验证转红。
- **证据 ID**：`P2`。

### P3. 主页 IG 补全夹具无视 fields

- **位置 / 用例**：`tools/verify-m06-pages-billing.mjs:223–233`，`[2] 补上了 IG 绑定 / 用户名`；源码 `06/content.js:1275,1282`。
- **变异**：两个 getAll 的 fields 均去掉 instagram_business_account{id,username}，只留 id,name。
- **为什么测不到**：getAll 按路径返回固定带 IG 的数据，实际请求未取 IG 也能补全。
- **怎么改**：按 qs.fields 投影响应，未请求 IG 则不提供；或精确断言两来源字段列表。已用后者验证转红。
- **证据 ID**：`P3`。

### P4. 账单读取错账户，返回中的 actId 仍显示正确账户

- **位置 / 用例**：`tools/verify-m06-pages-billing.mjs:260–264`，`[3] 账户正常+有支付方式 / 户号归一`；源码 `06/content.js:1302`。
- **变异**：api(id,...) 改 api('act_0',...)。
- **为什么测不到**：API 固定响应忽略路径；r.actId 来自局部 id，不证明请求发给该账户。
- **怎么改**：按账户路径提供不同状态，只有 act_9 正常；并检查 b.calls[0].p。已用路径断言验证转红。
- **证据 ID**：`P4`。

### P5. 支付方式对象“存在”与“有有效字段”在夹具中等价

- **位置 / 用例**：`tools/verify-m06-pages-billing.mjs:289–290`，`[3] 非预付又没支付方式 → 不能建`，并参照 :260、:294 正例；源码 `06/content.js:1304`。
- **变异**：hasFunding 中对 funding_source_details.id/type 的检查改为只检查 `!!d.funding_source_details`。
- **为什么测不到**：负例完全缺对象，正例都有非空 id/type，没有空对象状态。
- **怎么改**：加 `{account_status:1,funding_source_details:{}}` 且无预付标志，期望 canCreateAds:false。已验证转红。
- **证据 ID**：`P5`。

## 6. tools/verify-m06-creative-builders.mjs（4 条）

以下六个独立变异原测试均 **70/70**；各加最小正例后，正常源码 **71/71**、变异 **70 过 / 1 失败**。

### C1. label 与 ad.name 相同，命名忽略 label 仍通过

- **位置 / 用例**：`tools/verify-m06-creative-builders.mjs:140–149`，`[3] 名字带「创意」`；源码 `06/content.js:1041`。
- **变异**：`name:(label || ad.name)+' 创意'` 改 `name:ad.name+' 创意'`。
- **为什么测不到**：唯一检查非空 label 命名的正常用例中，两者都是 '广告甲'；另一命名用例只测空 label 回退。
- **怎么改**：ad.name='广告甲'、label='另一个标签'，精确期望 '另一个标签 创意'。已验证转红。
- **证据 ID**：`builders-label`。

### C2. 缩略图回退样本始终是同一视频

- **位置 / 用例**：`tools/verify-m06-creative-builders.mjs:180–189`，`[3] 缩略图回落到广告级`；源码 `06/content.js:1011`。
- **变异**：`l.thumbnailUrl || (vid === ad.videoId ? ad.thumbnailUrl : '')` 改 `l.thumbnailUrl || ad.thumbnailUrl`。
- **为什么测不到**：语言没填 videoId，vid 总是广告级 videoId，比较恒真；删掉归属判断结果相同。
- **怎么改**：广告视频 1001 带缩略图，语言视频 9999 不带缩略图，断言后者不借用前者缩略图。已验证转红。
- **证据 ID**：`builders-thumbnail`。

### C3. 语言级覆盖没有冲突值，视频/图片/链接都可被广告级值替代

- **位置 / 用例**：`tools/verify-m06-creative-builders.mjs:173–177` `[3] 视频 id 对`；`:196–215` `[4] 图片 hash 相同也只存一份 / 链接相同也只存一份`。
- **已验证变异**：`06/content.js:1008` 视频优先级从 `l.videoId || ad.videoId` 反转为 `ad.videoId || l.videoId`；`:1015` 图片改为只取 ad.imageHash；`:1019` 链接改为只取 ad.link。三个变异各自仍 **70/70**。
- **为什么测不到**：成功用例中语言级值均缺省；少数语言有视频的拒绝用例又没有广告视频。没有两级同时非空且不同的情况；只统计去重桶数也发现不了来源选错。
- **怎么改**：两级同时设置不同值，逐一断言输出 video_id、hash、website_url 来自语言级。去重另保留“两个相同、一个不同”的样本并检查规则标签指向。已用三个最小冲突样本分别验证转红。
- **证据 ID**：`builders-video-priority`、`builders-image-priority`、`builders-link-priority`。

### C4. catalog 返回 langs 只验键名，语言数组被清空仍通过

- **位置 / 用例**：`tools/verify-m06-creative-builders.mjs:235–237,260–273`，`[5] 返回的是 { body } 形状 / catalog 正常构建`；源码 `06/content.js:1068`。
- **变异**：返回包装的 `langs:ad.languages || []` 改 `langs:[]`。
- **为什么测不到**：包装只验键名；带 languages 的用例只读 body.template_data，没有观察返回的 langs。
- **怎么改**：输入非空 languages，深比 r.langs 与输入数组。已验证转红。
- **证据 ID**：`catalog-langs`。

## 未验证的怀疑

无。本报告没有把未完成变异验证的推测列为问题。

## 证据及复现

所有脚本从项目根目录运行，读当前原件，仅在各自临时目录写源码副本、测试副本及输出。每个证据 ID 对应结果文件中的记录，保存退出码、完整输出及具体变异。脚本中的加强改动也仅施加到临时测试副本。

| 分组 | 临时证据目录 / 脚本 |
|---|---|
| runtime、identities | `<用户目录>\AppData\Local\Temp\codex-round3-root-0db1183d72b7497cba3eb3988062a0bf`：`probe.py`、`probe-extra.py`、`results.json`、`results-extra.json`；每个变异另有四组副本及 output.txt |
| copy、popup-flows | `<用户目录>\AppData\Local\Temp\codex-round3-popup-review`：`probe.mjs`、`probe-extra.mjs`、`probe-final.mjs`，对应 `results.json`、`results-extra.json`、`results-final.json` |
| tracked、creative-builders | `<用户目录>\AppData\Local\Temp\codex-round3-builders-tracked-FuUDzD`：`results.json`、`strengthened-results.json`、`inactive-result.json`；脚本在 `%TEMP%` 下：`codex-round3-builders-tracked-probe.mjs`、`codex-round3-builders-tracked-strengthen.mjs`、`codex-round3-tracked-inactive.mjs` |
| pages-billing | `<用户目录>\AppData\Local\Temp\codex-round3-pages-747b76d19f0047398d7e83e8a9927070`：`probe.mjs`、`results.json` |

结果文件也包含探索时未收录的记录；以本报告列出的证据 ID 为准，49 个均通过三向验证。主复核已重新运行弹窗、主页账单、重建与创意探针，核对了加强用例结果。

文件完整性：复核开始与结束对 `06/`、`01/` 全部文件及 `tools/verify-m06*.mjs` 的 56 个原文件逐一比较 SHA-256，均一致。
