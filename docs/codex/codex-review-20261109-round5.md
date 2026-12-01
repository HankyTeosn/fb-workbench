# 2.5.193 测试补丁复核 · 第五轮

## 结论

**无存活变异。** 此结论针对上一轮报告的 X3 / C2 / C3 / B2 / B3：逐项重新施加后，五项都由对应行为断言报红，退出码均为 1，stderr 均为空。三处重点补丁未发现新增问题，无需修改测试。

本轮仅新增本报告；产品源码每次临时变异后均写回原始 Buffer，逐字节比较通过。三个测试文件保持原样。

## 五个变异实跑结果

环境：Node `v26.13.0`。每次只施加一个变异，测试结束即还原，不叠加变异。

| 编号 | 源码位置及临时变异 | 对应命令 | 通过 / 失败 | 结果 |
| --- | --- | --- | --- | --- |
| X3 | `01/lib/engine/40-xlsx.js:189`：`if (tvm) val = xmlUnescape(tvm[1]);` → `if (tvm) val = tvm[1];` | `node tools/verify-xlsx-parts.mjs` | 71 / **2** | 被抓住 |
| C2 | `01/lib/engine/66-copy.js:779`：`slice(sp + 1)` → `slice(sp - 1)` | `node tools/verify-copy-parts.mjs` | 110 / **1** | 被抓住 |
| C3 | `01/lib/engine/66-copy.js:954`：`.replace(/&amp;/g, '&')` → `.replace(/&amp;/, '&')` | `node tools/verify-copy-parts.mjs` | 110 / **1** | 被抓住 |
| B2 | `bg/06.js:534`：`removeOne(job.token, id, guard, actMap[id] || '')` → `removeOne(job.token, id, guard, '')` | `node tools/verify-bg06-job.mjs` | 96 / **1** | 被抓住 |
| B3 | `bg/06.js:573`：占位创意清理调用的 `method: 'DELETE'` → `method: 'POST'` | `node tools/verify-bg06-job.mjs` | 95 / **2** | 被抓住 |

失败断言对应关系：

- X3：`tools/verify-xlsx-parts.mjs:292`、`:294`，内联字符串与公式 `<v>` 的实体反转义各红一条。
- C2：`tools/verify-copy-parts.mjs:223`，英文说明的起点词边界红一条。
- C3：`tools/verify-copy-parts.mjs:270`，同串多次 `&amp;` 红一条，实际值为 `a&b&amp;c`。
- B2：`tools/verify-bg06-job.mjs:366`，第四实参透传红一条，两个账户均变成空串。
- B3：`tools/verify-bg06-job.mjs:460`、`:463`，两次实际调用的方法分别报红。

后台脚本按逐条 `✓ [段号]` / `✗ [段号]` 计数，不把汇总行重复计算。**实际基线为 97 条，B3 应红 2 条。**

## 三处重点复核

### 词边界断言

`tools/verify-copy-parts.mjs:222–225` 的表达式不是恒真。原始结果在原文位置 72，前一个字符为空格；C2 的结果在位置 70，以 `comes` 的尾字母 `s` 开头，前一个字符为 `e`，因此变红。

`at < 0` 会失败；`at === 0` 表示原文起点，本身是合法边界。单独传空串时 `indexOf('') === 0`，这一条确实会通过，但紧邻的 `has(..., 'middle')` 会失败，组合断言不会放过空输出。

该检查只用于当前固定英文夹具，没有套到备用句拼接、中文或尾部兜底等其他分支；不存在新增的跨分支误伤。此结论不把它解释成适用于任意标点、重复子串的通用词边界校验器。

### ZIP 夹具与 store 回落

`tools/verify-xlsx-parts.mjs:91` 的 `raw = e.raw || data` 对当前调用正确：store 的写入字节就是原始字节，省略 `raw` 时 CRC、压缩长度、原始长度均应按 `data` 计算。空 `Uint8Array` / `Buffer` 仍为真值，显式提供空原文也不会错误回落。method 8 的现有调用均提供对应原始 XML。

`:366–368` 的偏移 14 / 18 / 22 正确指向首个 local header 的 CRC / 压缩长度 / 原始长度。它们只检查首条目的本地头；本轮另提取原样 `mkZip`，用 Node `zlib.deflateRawSync` 造压缩数据，再由 Python 3.12 标准库 `zipfile` 独立检查整个包：

| 输入 | Python `testzip()` | 解压内容逐字节比较 |
| --- | --- | --- |
| store，省略 raw，普通内容 | `None` | 通过 |
| store，省略 raw，空内容 | `None` | 通过 |
| deflate，显式 raw，普通内容 | `None` | 通过 |
| deflate，显式 raw，空内容 | `None` | 通过 |
| 上述四种条目混合 | `None` | 全部通过 |

因此未发现 store 算错，也核验了中央目录与后续条目，而非只依赖被测解析器自证。

### seen 替身与 JOB 隔离

`tools/verify-bg06-job.mjs:315` 的 `run(o)` 每次调用 `boot(o)`；`:133–171` 每次创建新的 `new Function` 调用环境、`JOB`、默认 `PLACEHOLDER`、时钟与调用记录。新增的 `seen` 位于独立块内，传入两个账户，第四实参在替身内同步记录，`await run()` 会等所有 worker 和收尾结束。

本轮提取原样 `boot` / `run`，依次执行前一个任务、新增 seen 场景、后一个限流任务：前一个任务的 JOB / 广播记录 / 占位表序列化结果保持一致，各次 JOB / 调用记录 / 默认占位表引用不同，后一个任务仍正确停止。未发现新增状态污染或悬挂任务；正常实现按输入顺序调用替身，seen 的比较不依赖异步完成顺序。

## 还原与最终验证

基线与逐项还原后的结果均为：XLSX **73 / 0**、copy **111 / 0**、后台 **97 / 0**，合计 **281 条通过、0 条失败**，三个退出码均为 0。

三个被变异源码的起始 SHA-256 如下；每次恢复均核对原始字节一致：

| 文件 | SHA-256 |
| --- | --- |
| `01/lib/engine/40-xlsx.js` | `a2130d9388a1191b805da7051462a6ae4738d01410d4c710aa1bc182df05518f` |
| `01/lib/engine/66-copy.js` | `22246756dbe5bde60a0ec8f07888b98e5ff035709c145bd191fd484dc2925d6f` |
| `bg/06.js` | `df971c46f02cd4560dc41607521f7d3a263137ccbf68406e58012b45cfc80564` |

最终执行 `node tools/all.mjs`：**163 个脚本全部通过，退出码 0，无重试。**

全量执行后再核对：三个产品源码与三个测试文件均和开始快照逐字节一致；全量测试改写的 `20261104-m04-preview.png`、`20261104-m06-import.png` 已用原始字节还原。开始记录的 526 个文件中，524 个最终哈希一致，无删除；另外两个文档 `CHANGELOG-20261109-2.5.193-测试太薄也算红.md`、`docs/20261107-终极目标与验收状态.md` 在期间被外部更新，本轮未写入，保留其更新内容。唯一新增文件为本报告。

## 复跑证据

临时证据目录：

```text
<用户目录>\AppData\Local\Temp\codex-round5-356216fb7350403ba54c457df1e7d32c
```

`mutations.mjs`、`mutation-results.json` 保存五项精确替换、计数、源码行号和还原哈希；各项 stdout / stderr 分别落盘。`patch-probes.mjs` / `patch-probes.json` 保存词边界和后台隔离探针；`check-zips.py` / `zipfile-results.json` 保存独立 ZIP 校验；`all.log` 保存全量验证输出；`final-integrity.json` 保存最终哈希核对及截图还原结果。
