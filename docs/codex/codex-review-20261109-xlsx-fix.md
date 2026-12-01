# XLSX 修复验收复核 · 2026-11-09

## 明确判断

| 项目 | 判断 | 实跑证据 |
| --- | --- | --- |
| `40-xlsx.js:127` 的 write → close Promise 链 | 未发现新增问题。当前调用顺序支持并行消费解压输出，正常数据读完整，坏数据只向调用方拒绝 | method 8 工作簿完整读出，空数据、百万字节文本和 1 MiB 随机数据逐字节一致。两种解压错误在默认和 strict 模式均以退出码 0 结束，stderr 为空 |
| `40-xlsx.js:188` 的 `<v>` 兜底 | 未发现新增问题。正确恢复 `t="str"` 公式缓存文本，包括数字外观字符串 `00042` | 普通文本、公式文本、实体转义均正确。显式数字、默认数字、共享串、布尔、错误和日期分支均通过 |
| 三个测试脚本 | 均存在假绿缺口 | 每个文件设计 3 种独立变异，共 9 种。4 种被抓住，5 种存活。测试外部更新后全部重放，结果一致。存活变异另用输入证明行为确实变坏 |

以下结论基于本地 Node `v26.13.0`。此次抽查的 4 次红灯均指向实际改坏的行为，未观察到假红。

## 样本来源、运行方式与证据位置

`tools/` 实际有 156 个 `verify-*.mjs`。工作目录无 `.git`，因此用开始时的全目录文件哈希和源码原始字节核对还原。

复核期间发生并行外部修改。`verify-xlsx-parts.mjs` 从首轮的 68 条增为 71 条，并修正了 ZIP 夹具。第二轮保存三个测试文件快照和 SHA-256，每次运行前后核对测试文件，随后重放全部 9 种变异。下文变异表采用第二轮的最新计数。首轮结果另存 `mutation-results-initial.json`。

本机 `Excel.Application` COM 实际由 **WPS Office 12.1.0.29690** 接管，程序路径为 `<WPS 安装目录>\office6`。样本通过该办公软件计算公式并 `SaveAs(..., 51)` 保存。微软 Excel 本体保存这一项没有实跑。

样本 `excel-method8.xlsx` 为 9,697 字节，SHA-256 如下。

```text
5f6cc953c98f40457d412d71c921fff93f9164bb9091255ef4d0afe20f5bf3a1
```

独立读取 ZIP 中央目录并用 Node `zlib.inflateRawSync` 检查 XML，随后用 Python 标准库 `zipfile.testzip()` 校验。

| ZIP 条目 | method | 压缩字节数 | 解压字节数 |
| --- | --- | --- | --- |
| `xl/sharedStrings.xml` | 8 | 190 | 268 |
| `xl/worksheets/sheet1.xml` | 8 | 631 | 1,384 |

```text
excel-method8.xlsx testzip= None
```

测试驱动、工作簿、逐次 stdout/stderr 和 JSON 结果保存在下列临时目录。仓库内仅新增本报告。

```powershell
$proof = '<用户目录>\AppData\Local\Temp\codex-review-20261109-1f72a9aa5821415ebe98d78c3ea84f06'

# 在项目根目录执行。本轮实际运行过这些脚本。
& "$proof\make-excel.ps1"
node "$proof\repro.mjs"
node "$proof\mutations.mjs"
node "$proof\survivor-probes.mjs"
node "$proof\check-fixtures.mjs"
```

`repro-results.json` 保存所有复现子进程的完整参数、退出状态和 stdout/stderr。`mutation-results.json` 保存每次源码变异、行号、测试输出及还原哈希。`survivor-proofs.json` 保存五个存活变异的额外反例。

## 一、两处改动的复核

### 1. write 完成后再 close

当前执行路径为 `parseXlsx → getText → inflateRaw → Response.arrayBuffer()`。`w.write()` 发起后，当前函数立即开始读取 `ds.readable`。写入的 Promise 与读取同时推进，读取并未等待 `.then()`，因此输出背压不会在这里形成循环等待。写入成功后 `close()` 完成收尾，`arrayBuffer()` 等到流结束才返回完整数据。

写入失败和 close 失败的 Promise 均被链尾 `.catch()` 处理。原生解压流同时将失败传到 readable，调用方仍收到拒绝。本轮分别覆盖非法 deflate 块和末尾缺字节，验证了写入失败与结束收尾失败两条路径。

最小读取代码位于 `repro-child.mjs`，加载真实源码，未替换原生 `DecompressionStream`、`Response` 或 ZIP 解析器。

```js
const root = {};
new Function('globalThis', nsSource + '\n' + xlsxSource)(root);
const result = await root.FBAdCleaner.parseXlsx(fs.readFileSync(fixture));
```

### 2. 普通文本与公式文本同时读取

办公软件生成样本时设置并计算以下单元格。

| 行 | A 列 | B 列公式 | B 列计算结果 |
| --- | --- | --- | --- |
| 1 | `plain` | 表头 `formula` | `formula` |
| 2 | `ordinary text` | `=A2&" + formula"` | `ordinary text + formula` |
| 3 | `A&B <tag>` | `=A3&" = text"` | `A&B <tag> = text` |
| 4 | 数值 `42` | `=TEXT(42,"00000")` | `00042` |

关键原始 XML 如下，确认公式文本确实在 `<v>` 中。

```xml
<c r="A2" t="s"><v>2</v></c>
<c r="B2" t="str"><f>A2&amp;&quot; + formula&quot;</f><v>ordinary text + formula</v></c>
<c r="B3" t="str"><f>A3&amp;&quot; = text&quot;</f><v>A&amp;B &lt;tag&gt; = text</v></c>
<c r="A4"><v>42</v></c>
<c r="B4" t="str"><f>TEXT(42,&quot;00000&quot;)</f><v>00042</v></c>
```

实际输出如下，默认和 strict 模式一致。

```text
RUN mode=good version=current flags=[] status=0 signal=null stderr_bytes=0
PARSED={"headers":["plain","formula"],"rows":[["ordinary text","ordinary text + formula"],["A&B <tag>","A&B <tag> = text"],["42","00042"]]}
PROCESS_EXIT_EVENT=0 process.exitCode=0
RUN mode=good version=current flags=["--unhandled-rejections=strict"] status=0 signal=null stderr_bytes=0
```

将 `<v>` 兜底仅在复现进程内恢复为旧逻辑，公式列全部变空，独立断言失败，退出码 1。

```text
PARSED={"headers":["plain","formula"],"rows":[["ordinary text",""],["A&B <tag>",""],["42",""]]}
PROCESS_EXIT_EVENT=1 process.exitCode=1
```

`<v>` 兜底仅位于 `type === 'inlineStr' || type === 'str'` 分支，也覆盖 `inlineStr`。其余类型不会执行这条新正则。解析器原本就把数字输出为 JS 字符串 `"42"`，新增正则没有改变这一接口。`t="str"` 的 `00042` 应按文本原样保留。

额外类型检查实际通过如下。

| 输入类型/形状 | 输出 |
| --- | --- |
| `str`，`<v>00042</v>` | `"00042"` |
| `inlineStr`，`<t>A&amp;B</t>` | `"A&B"` |
| `str`，`<v>A&amp;B</v>` | `"A&B"` |
| `str` 同时出现 `<t>` 和 `<v>` | 保留 `<t>` 优先级 |
| 默认数字 / `n` | `"42"` / `"42"` |
| `s` / `b` / `e` / `d` | `"shared text"` / `"1"` / `"#DIV/0!"` / `"2026-11-09"` |

`inlineStr` 下增加 `<v>` 也放宽了非标准输入的接受范围。正常 `inlineStr` 仍首先读取 `<t>`。

### 3. 坏 XLSX、退出码与 stderr

每个场景均启动独立 Node 子进程，分别用默认参数和 `--unhandled-rejections=strict` 运行。子进程不注册 `unhandledRejection` 或 `uncaughtException` 消费处理器，仅用 `uncaughtExceptionMonitor` 记录自然崩溃。业务调用的拒绝被显式捕获，随后等待 100 ms，让游离拒绝有机会触发。

| 场景 | 构造方式 | 调用方收到的错误 | 默认退出码 / stderr 字节 | strict 退出码 / stderr 字节 |
| --- | --- | --- | --- | --- |
| 截断 ZIP 尾部 | 从真实工作簿末尾截掉 64 字节 | 找不到 ZIP 结束标记 | 0 / 0 | 0 / 0 |
| 损坏 deflate 内容 | 保留目录，把 sharedStrings 压缩数据填成 `0xff` | `Z_DATA_ERROR`，`invalid block type` | 0 / 0 | 0 / 0 |
| 截短 deflate 数据 | 将 sharedStrings 两处压缩长度减 1，使传入解压器的字节少 1 | `Z_BUF_ERROR`，`unexpected end of file` | 0 / 0 | 0 / 0 |

```text
EXPECTED_REJECTION name=Error code= message=不是有效的 xlsx（找不到 ZIP 结束标记） cause=
EXPECTED_REJECTION name=TypeError code=Z_DATA_ERROR message= cause=invalid block type
EXPECTED_REJECTION name=TypeError code=Z_BUF_ERROR message= cause=unexpected end of file
PROCESS_EXIT_EVENT=0 process.exitCode=0
```

仅恢复旧 writer 两行后，即使调用方已经捕获错误，两个解压损坏场景仍自然崩进程。

```text
RUN mode=bad-deflate version=old-writer flags=[] status=1 signal=null stderr_bytes=1018
UNCAUGHT_MONITOR origin=unhandledRejection error=
PROCESS_EXIT_EVENT=1 process.exitCode=1

RUN mode=bad-short-deflate version=old-writer flags=[] status=1 signal=null stderr_bytes=1020
UNCAUGHT_MONITOR origin=unhandledRejection error=
PROCESS_EXIT_EVENT=1 process.exitCode=1
```

大块读取也逐字节通过，复现父进程为每个子进程设了 15 秒超时，所有当前实现的场景均自然结束。

```text
INFLATE input=2 output=0 BYTE_EXACT=true
INFLATE input=1972 output=1000000 BYTE_EXACT=true
INFLATE input=1048901 output=1048576 BYTE_EXACT=true
REPRO_ACCEPTANCE=PASS
```

## 二、三个测试脚本的变异结果

每次只替换一个源码片段，再运行测试脚本。每次 `finally` 写回开始时的原始 Buffer，核对字节一致后才继续下一次。本轮工具未写入测试文件。

### `tools/verify-xlsx-parts.mjs`

命令为 `node tools/verify-xlsx-parts.mjs`。最新版基线和恢复后均为 **71 过 / 0 失败，退出码 0**。

| 编号 | 临时改动 | 结果 | 断言是否对得上 |
| --- | --- | --- | --- |
| X1 | `40-xlsx.js:188` 删除 `<v>` 兜底 | 69 过 / **2 失败**，退出码 1 | 对得上，两条均检查公式文本 |
| X2 | `40-xlsx.js:127` 改回 `w.write(u8); w.close();` | 70 过 / **1 失败**，退出码 1 | 对得上，专门检查游离拒绝 |
| X3 | `40-xlsx.js:189` 赋值漏掉 `xmlUnescape` | **71 过 / 0 失败，存活** | 文本分支的实体转义缺覆盖 |

红灯断言原文如下。

```text
X1
✗ [5] 共享串 / 内联 / 公式 / 数字都对
✗ [5] t="str" 的值在 <v> 里也读得出
X2
✗ [4] 不许留游离的拒绝（w.write 那条已经接住）
```

X3 的源码变异如下。

```diff
- if (tvm) val = xmlUnescape(tvm[1]);
+ if (tvm) val = tvm[1];
```

相关断言位于最新版测试第 268、271、287 行。

```js
eq('[5] 共享串 / 内联 / 公式 / 数字都对', parseSheet(xml, ['共享']), [['共享', '内联', '公式结果', '42']]);
eq('[5] t="str" 的值在 <v> 里也读得出', parseSheet(strOnly, []), [['结果']]);
// 此处 xml 为 <c r="A1"><v>a&amp;b</v></c>，没有 t，走默认数字分支。
eq('[5] 数字类型的值也反转义', parseSheet(xml, []), [['a&b']]);
```

前两条的内联和公式输入没有 XML 实体。第三条虽然测实体，却走另一分支。额外反例用同一个真实工作簿读取 B3，结果确实变坏。

```text
正常    A&B <tag> = text
X3      A&amp;B &lt;tag&gt; = text
```

本文件试了 3 处，找到 1 个存活变异。

### `tools/verify-copy-parts.mjs`

命令为 `node tools/verify-copy-parts.mjs`。基线和恢复后均为 **109 过 / 0 失败，退出码 0**。

| 编号 | 临时改动 | 结果 | 断言是否对得上 |
| --- | --- | --- | --- |
| C1 | `66-copy.js:377` 的 `normLang` 漏掉 `.toLowerCase()` | 103 过 / **6 失败**，退出码 1 | 对得上，归一和依赖它的语言查表同时失败 |
| C2 | `66-copy.js:779` 将 `slice(sp + 1)` 手误成 `slice(sp - 1)` | **109 过 / 0 失败，存活** | 避免半词开头的断言恒真 |
| C3 | `66-copy.js:954` 将 `/&amp;/g` 漏写全局标志成 `/&amp;/` | **109 过 / 0 失败，存活** | 没有同一字符串内多次出现该实体的输入 |

C1 的 6 条红灯如下。

```text
✗ [1] 两头空格去掉
✗ [1] 大小写归一
✗ [1] 中间连续空白压成一个
✗ [3] tailFor 大小写也能命中
✗ [3] tailFor 两头空格也能命中
✗ [3] longFor 大小写也能命中
```

C2 的源码变异与测试第 218、219 行如下。

```diff
- if (sp > 0) out = out.slice(sp + 1);
+ if (sp > 0) out = out.slice(sp - 1);
```

```js
ok('[6] 英文说明不是从半句开始', got.charAt(0) !== 'h' || got.charAt(0) !== 'i', true);
has('[6] 英文说明取到了中间那段', got, 'middle');
```

一个字符不可能同时等于 `h` 和 `i`，所以 `!== 'h' || !== 'i'` 恒真。另一条仅要求包含 `middle`。用原测试相同的英文正文跑额外探针，输出如下。

```text
正常    a middle part that has plenty of words to cut from. And finally the tail ...
C2      s a middle part that has plenty of words to cut from. And finally the tail ...
brokenAssertionBefore=true
brokenAssertionAfter=true
middleSubstringSurvives=true
```

`s` 是被截单词 `comes` 的残留尾字母，缺陷真实可见，两条断言仍通过。

C3 的源码变异与测试第 260、268 行如下。

```diff
- .replace(/&amp;/g, '&')
+ .replace(/&amp;/, '&')
```

```js
ok('[8] &amp; 变 &', L.decodeEntities('a&amp;b'), 'a&b');
ok('[8] 双重转义的 &amp;lt; 会解成 <（钉住现状）', L.decodeEntities('&amp;lt;'), '<');
```

两条输入都只包含一次 `&amp;`，去掉 `g` 后结果相同。额外输入直接证明差别，公开入口也受到影响。

```text
输入                       a&amp;b&amp;c
正常 decodeEntities        a&b&c
C3 decodeEntities          a&b&amp;c
正常 extractCopyCandidates {"items":["a&b&c"],"mode":"text"}
C3 extractCopyCandidates   {"items":["a&b&amp","c"],"mode":"text"}
```

本文件试了 3 处，找到 2 个存活变异。

### `tools/verify-bg06-job.mjs`

命令为 `node tools/verify-bg06-job.mjs`。基线和恢复后均为 **94 条通过、退出码 0**。该脚本原输出为 `全部通过`，94 是逐条 `✓` 计数。

| 编号 | 临时改动 | 结果 | 断言是否对得上 |
| --- | --- | --- | --- |
| B1 | `bg/06.js:380` 将付款方赋值 `pp` 手误为 `bb` | 90 过 / **4 失败**，退出码 1 | 对得上，均比较付款方 ID |
| B2 | `bg/06.js:534` 调用 `removeOne` 时把账户参数替换为空串 | **94 条通过，存活** | 只检查账户映射存进 JOB，没有检查调用透传 |
| B3 | `bg/06.js:573` 将占位创意清理方法 `DELETE` 手误为 `POST` | **94 条通过，存活** | 名称声称检查 DELETE，实际只数调用次数 |

B1 的 4 条红灯如下。

```text
✗ [3] 两个都给数字
✗ [3] 只给付款方
✗ [3] 两头空格 trim 掉还能用
✗ [3] 数字类型也行
```

例如第一条期望 `universal_payer: "456"`，实际为 `"123"`，准确定位串用了受益方变量。

B2 的源码变异与测试第 300、345 行如下。

```diff
- r = await removeOne(job.token, id, guard, actMap[id] || '');
+ r = await removeOne(job.token, id, guard, '');
```

```js
deep('[4] id→户 映射照抄', J.acts, { 900001: '111' });
// runJob 各场景的替身忽略账户参数，默认替身同样只接收 token、id。
removeOne: async (t, id) => ({ id: id, state: 'ok' })
```

`J.acts` 照常保存，所以映射断言仍绿。替身不检查第四个实参，漏传也不会影响删除结果计数。独立探针加载完整后台源码，在内存中暴露 `runJob` 并使用记录参数的本地替身，得到如下结果。

```text
输入映射          {a:"111"}
正常 removeOne    id="a", act="111"
B2 removeOne      id="a", act=""
```

B3 的源码变异与测试第 443 行如下。

```diff
- await g(job.token, phs[pi], { method: 'DELETE', act: phAct });
+ await g(job.token, phs[pi], { method: 'POST', act: phAct });
```

```js
ok('[5] 两条占位都发了 DELETE', bh.calls.g.length === 2, '发了 ' + bh.calls.g.length + ' 次');
```

该断言只验证 `length === 2`，没有读取记录下来的方法或参数。独立记录调用得到如下结果。

```text
正常    ph1 {method:"DELETE",act:"111"}    ph2 {method:"DELETE",act:"222"}
B3      ph1 {method:"POST",act:"111"}      ph2 {method:"POST",act:"222"}
```

本文件试了 3 处，找到 2 个存活变异。所有后台探针均使用本地替身，未发送网络请求。

## 首轮发现的 XLSX 测试夹具问题及外部修复验证

首轮版本 `verify-xlsx-parts.mjs:88`、94、104 的 `mkZip` 如下。method 8 时传入的 `data` 已经是压缩后的字节。

```js
const data = e.data;
const crc = crc32(data);
// local header 和 central header 都重复这一组字段。
u32Bytes(crc), u32Bytes(data.length), u32Bytes(data.length)
```

ZIP 的 CRC 和解压长度应属于原始 XML，这里写成压缩内容的 CRC 和长度。直接提取测试里的原函数生成文件，再用 Python `zipfile` 读取，实际结果如下。

```text
MKZIP raw_length=86 compressed_length=63 expected_crc=1307061780 declared_crc=2891115488
test-mkzip-method8.xlsx testzip= xl/worksheets/sheet1.xml
BadZipFile Bad CRC-32 for file 'xl/worksheets/sheet1.xml'
```

当前解析器读取压缩长度后直接解压，不校验上述 CRC 和解压长度，因而首轮测试的 deflate 用例仍会绿。真实工作簿的独立 ZIP 校验通过，补充了这一证据缺口。

19:07:19 写入的外部新版改为以下逻辑，并为 deflate 夹具传入原始 XML，增加 CRC、压缩长度及原始长度 3 条断言。本轮再次提取新版 `mkZip`、传入 `raw` 并验证，结果通过。

```js
const raw = e.raw || data;
const crc = crc32(raw);
u32Bytes(crc), u32Bytes(data.length), u32Bytes(raw.length)
```

```text
MKZIP_CURRENT raw_length=86 compressed_length=63 expected_crc=1307061780 declared_crc=1307061780
test-mkzip-method8-current.xlsx testzip= None
```

该夹具问题在本次结束时已修正，上述五个存活变异在第二轮仍然存活。

## 还原核验

恢复后三个最新版脚本重新执行，合计 **274 条通过、0 条失败**。三个源码文件 SHA-256 在变异前后完全一致。

| 源码 | 前后相同的 SHA-256 |
| --- | --- |
| `01/lib/engine/40-xlsx.js` | `a2130d9388a1191b805da7051462a6ae4738d01410d4c710aa1bc182df05518f` |
| `01/lib/engine/66-copy.js` | `22246756dbe5bde60a0ec8f07888b98e5ff035709c145bd191fd484dc2925d6f` |
| `bg/06.js` | `df971c46f02cd4560dc41607521f7d3a263137ccbf68406e58012b45cfc80564` |

开始时记录 524 个项目文件。最终逐一核对，515 个文件内容一致，无删除，新增文件仅为本报告。其余 9 个文件在期间发生外部修改，保留了当前内容，分别如下。

```text
tools/verify-xlsx-parts.mjs
tools/verify-coverage.mjs
docs/screenshots/20261104-lang-link-dropdown.png
docs/screenshots/20261104-m04-preview.png
docs/screenshots/20261104-m04-thumb-fallback.png
docs/screenshots/20261104-m04-thumb.png
docs/screenshots/20261104-m06-import.png
docs/screenshots/20261104-m06-scan.png
docs/screenshots/20261104-m07-card.png
```

第二轮采用的三个测试脚本 SHA-256 如下，可与保存的 `.snapshot` 文件核对。

| 脚本 | SHA-256 |
| --- | --- |
| `verify-xlsx-parts.mjs` | `aab4f9f9e8989021a16b2fda6f4ed0faf836eaa90da7eaf5921a6d2b8848b01a` |
| `verify-copy-parts.mjs` | `12205fe41e8514fc34accc6537f64de244744dee5f89582583d2085b2ea75db1` |
| `verify-bg06-job.mjs` | `a4b45e4bcf65b8c1d34b485cc94ac22f6ea28ba85767dbbca555aec8fd8297ec` |
