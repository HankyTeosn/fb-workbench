/* ============================================================================
   01/lib/engine/10-codec.js —— 导入的第一道门（134 行）
   --------------------------------------------------------------------------
   所有导入（CSV / TSV / XLSX 解出来的文本）都要先过这里：
     decodeText      字节 → 文本（BOM / UTF-16 / GBK）
     detectDelimiter 逗号还是制表符
     parseCSV        RFC4180 风格（引号内可含逗号、换行、"" 转义）
     parseLenient    坏了之后的容错解析

   错了的表现：「中文全是问号」「列整体错位一格」「引号里的换行把一行切成两行」。

   跑法：node tools/verify-codec.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '01/lib/engine/10-codec.js'), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

/* 这个文件挂到 globalThis.FBAdCleaner（IIFE 优先取 globalThis），
   所以沙箱里用一个同名参数把它接住，别污染真的全局。 */
const self = {};
new Function('globalThis', 'TextDecoder', SRC)(self, TextDecoder);
const E = self.FBAdCleaner;

const u8 = (...bytes) => new Uint8Array(bytes);
const enc = (s) => new TextEncoder().encode(s);

/* ---------------------------------------------------------- decodeText */

{
  /* BOM 三种 */
  const bom8 = new Uint8Array([0xEF, 0xBB, 0xBF, ...enc('中文')]);
  const r1 = E.decodeText(bom8);
  eq('[1] UTF-8 BOM：文本正确', r1.text, '中文');
  eq('[1] UTF-8 BOM：encoding', r1.encoding, 'utf-8');

  const le = new Uint8Array([0xFF, 0xFE, 0x2D, 0x4E]);
  const r2 = E.decodeText(le);
  eq('[1] UTF-16LE BOM：一个「中」字', r2.text, '中');
  eq('[1] UTF-16LE BOM：encoding', r2.encoding, 'utf-16le');

  const be = new Uint8Array([0xFE, 0xFF, 0x4E, 0x2D]);
  const r3 = E.decodeText(be);
  eq('[1] UTF-16BE BOM：一个「中」字', r3.text, '中');
  eq('[1] UTF-16BE BOM：encoding', r3.encoding, 'utf-16be');

  /* 无 BOM 的严格 UTF-8 */
  const r4 = E.decodeText(enc('广告名称,状态'));
  eq('[1] 无 BOM 的 UTF-8 直接认', r4.text, '广告名称,状态');
  eq('[1] encoding 是 utf-8', r4.encoding, 'utf-8');

  /* 无 BOM 的 UTF-16LE（Excel 另存常见）。
     样本必须含 >= 0x80 的字节，否则「严格 UTF-8」那一步就直接成功了 —— 「中」的
     UTF-16LE 是 2D 4E，两个字节都 < 0x80，正好能当反例。 */
  /* 注意：判据是 zero > 2（严格大于 2），两个零字节的样本会被漏掉 —— 见下一条 */
  /* 「A国BCD」的 UTF-16LE：ASCII 字符各带一个 00，零字节 5 个 / 10 字节 */
  const leNoBom = new Uint8Array([0x41, 0x00, 0xFD, 0x56, 0x42, 0x00, 0x43, 0x00, 0x44, 0x00]);
  const r5 = E.decodeText(leNoBom);
  eq('[1] 零字节多时按 UTF-16LE', r5.encoding, 'utf-16le');
  eq('[1] 解出来是「A国BCD」', r5.text, 'A国BCD');

  /* 已知局限：只有 2 个零字节时判据不成立，会掉到 GBK 分支 */
  const tiny = new Uint8Array([0x41, 0x00, 0xFD, 0x56]);
  eq('[1] 只有 2 个零字节时识别不出（现状）', E.decodeText(tiny).encoding, 'gbk');

  /* 反例：全 ASCII 的 UTF-16LE 会被严格 UTF-8 那一步先接走 */
  const asciiLe = new Uint8Array([0x2D, 0x4E, 0x00, 0x00]);
  eq('[1] 纯低位字节的 UTF-16LE 被当成 utf-8（现状，只在没有 BOM 时）', E.decodeText(asciiLe).encoding, 'utf-8');

  /* GBK：「中文」在 GBK 里是 D6 D0 CE C4 —— 不是合法 UTF-8 */
  const gbk = u8(0xD6, 0xD0, 0xCE, 0xC4);
  const r6 = E.decodeText(gbk);
  eq('[1] GBK 走 gbk 解码', r6.encoding, 'gbk');
  eq('[1] GBK 文本正确', r6.text, '中文');

  /* 传 ArrayBuffer 也能吃 */
  const buf = enc('abc').buffer;
  eq('[1] 传 ArrayBuffer 也认', E.decodeText(buf).text, 'abc');

  /* 空数组 */
  eq('[1] 空输入给空文本', E.decodeText(new Uint8Array(0)).text, '');
}

/* ----------------------------------------------------- detectDelimiter */

{
  eq('[2] 有制表符就用制表符', E.detectDelimiter('a\tb\tc'), '\t');
  eq('[2] 没有制表符用逗号', E.detectDelimiter('a,b,c'), ',');
  eq('[2] 只有一个字段也给逗号', E.detectDelimiter('abc'), ',');
  eq('[2] 表头里既有逗号又有制表符时优先制表符', E.detectDelimiter('A, B\tC'), '\t');
  eq('[2] 空串给逗号', E.detectDelimiter(''), ',');
}

/* ------------------------------------------------------------- parseCSV */

{
  const r = E.parseCSV('a,b,c\n1,2,3\n4,5,6', ',');
  eq('[3] 表头', r.headers, ['a', 'b', 'c']);
  eq('[3] 两行数据', r.rows, [['1', '2', '3'], ['4', '5', '6']]);
  eq('[3] 没有未闭合引号', r.unclosedQuote, false);

  /* 引号里的逗号 */
  const q = E.parseCSV('a,b\n"x,y",z', ',');
  eq('[3] 引号内的逗号不算分隔符', q.rows[0], ['x,y', 'z']);

  /* 引号里的换行 */
  const nl = E.parseCSV('a,b\n"第一行\n第二行",z', ',');
  eq('[3] 引号内的换行不切行', nl.rows.length, 1);
  eq('[3] 换行保留在字段里', nl.rows[0][0], '第一行\n第二行');

  /* 双引号转义 */
  const dq = E.parseCSV('a\n"他说""好"""', ',');
  eq('[3] "" 转成一个引号', dq.rows[0][0], '他说"好"');

  /* CRLF */
  const crlf = E.parseCSV('a,b\r\n1,2\r\n', ',');
  eq('[3] CRLF 换行', crlf.rows, [['1', '2']]);

  /* 引号内保留 \r */
  const crInQuote = E.parseCSV('a\n"x\r\ny"', ',');
  eq('[3] 引号内的 \\r 保留原样', crInQuote.rows[0][0], 'x\r\ny');

  /* 尾部空行去掉 */
  const tail = E.parseCSV('a,b\n1,2\n\n\n', ',');
  eq('[3] 尾部空行不进数据', tail.rows.length, 1);

  /* 尾随空字段要保留 */
  const trailing = E.parseCSV('a,b,c\n1,2,', ',');
  eq('[3] 尾随空字段保留', trailing.rows[0], ['1', '2', '']);

  /* 未闭合引号 */
  const unclosed = E.parseCSV('a,b\n"没关,x\n', ',');
  eq('[3] 未闭合引号要报出来', unclosed.unclosedQuote, true);

  /* 头字段上的 BOM */
  const bomHead = E.parseCSV('\uFEFF名称,状态\nx,y', ',');
  eq('[3] 头字段的 BOM 被剥掉', bomHead.headers[0], '名称');

  /* 空文本 */
  const empty = E.parseCSV('', ',');
  eq('[3] 空文本没有表头', empty.headers, []);
  eq('[3] 空文本没有数据行', empty.rows, []);

  /* 只有表头 */
  const onlyHead = E.parseCSV('a,b,c', ',');
  eq('[3] 只有表头时没有数据行', onlyHead.rows, []);

  /* 制表符分隔 */
  const tsv = E.parseCSV('a\tb\n1\t2', '\t');
  eq('[3] TSV 分隔', tsv.rows[0], ['1', '2']);

  /* 字段中间的引号（不合法 CSV）：会进入「引号内」状态把后面全吞掉，
     并标记 unclosedQuote。这不是首选行为，但坏输入就是坏输入，先钉住现状。 */
  const odd = E.parseCSV('a,b\nx"y,2', ',');
  eq('[3] 中间的引号会把后面吞进同一格', odd.rows[0], ['xy,2']);
  eq('[3] 同时标记未闭合', odd.unclosedQuote, true);
}

/* --------------------------------------------------------- parseLenient */

{
  const r = E.parseLenient('a,b\n1,2\n\n3,4', ',', false);
  eq('[4] 空行被跳过', r.rows, [['1', '2'], ['3', '4']]);

  const keep = E.parseLenient('a,b\n1,2\n\n3,4', ',', true);
  eq('[4] keepEmpty 时空行保留成空字段', keep.rows.length, 3);
  eq('[4] 保留的那行是空', keep.rows[1], ['']);

  const quoted = E.parseLenient('a\n"xy"\n', ',', false);
  eq('[4] 整格被引号包住时剥掉引号', quoted.rows[0], ['xy']);

  /* 局限：按分隔符 split，所以「引号里含分隔符」会被拆成两格。
     这种情况本来就该走 parseCSV —— parseLenient 是给坏文件兜底的。 */
  const quotedComma = E.parseLenient('a\n"x,y"\n', ',', false);
  eq('[4] 引号里含逗号会被拆开（这是容错解析的已知局限）', quotedComma.rows[0], ['"x', 'y"']);

  const esc = E.parseLenient('a\n"他说""好""', ',', false);
  eq('[4] "" 转成一个引号', esc.rows[0], ['他说"好"']);

  const tail = E.parseLenient('a\n1\n\n\n', ',', false);
  eq('[4] 尾部空行去掉', tail.rows.length, 1);

  const bom = E.parseLenient('\uFEFF名称,值\nx,y', ',', false);
  eq('[4] 表头 BOM 剥掉', bom.headers[0], '名称');

  const broken = E.parseLenient('a,b\n"没关,x\n下一行,2', ',', false);
  eq('[4] 引号没关也照样按行切（容错的本意）', broken.rows.length, 2);
  eq('[4] 容错解析不会报 unclosedQuote', broken.unclosedQuote, false);
}

/* -------------------------------------------------------------- 守护 */

{
  ok('[5] 严格 UTF-8 用来判编码', /new TextDecoder\('utf-8', \{ fatal: true \}\)/.test(SRC));
  ok('[5] GBK 也是 fatal 模式', /new TextDecoder\('gbk', \{ fatal: true \}\)/.test(SRC));
  ok('[5] 零字节比例阈值 2%', /zero > u8\.length \* 0\.02/.test(SRC));
  ok('[5] 引号内保留原样', /if \(inQuotes\) \{/.test(SRC));
  ok('[5] 尾随空字段会 push 进 row', /if \(field !== '' \|\| row\.length\)/.test(SRC));
  ok('[5] 尾部全空行会 pop 掉', /every\(function \(f\) \{ return f\.trim\(\) === ''; \}\)\) rows\.pop\(\);/.test(SRC));
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`10-codec.js：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
