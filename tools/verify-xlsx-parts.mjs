/* ============================================================================
   引擎 40-xlsx.js 的下层零件 —— 2.5.188 补的七个函数
   --------------------------------------------------------------------------
   verify-engine-xlsx.mjs 已经从外面测过 buildXlsx / parseXlsx 的往返，但它全程
   用的是 store 模式（method 0）的 zip，**真机 xlsx 是 Excel 压过的（method 8）**，
   所以 inflateRaw 那条路一次都没跑过。这一版把下层七个零件单独拎出来测：

     concatBytes / u32Bytes / u16Bytes   —— zipStore 的拼装基础
     inflateRaw                          —— 解 deflate-raw（真机唯一走的路）
     parseSheet                          —— sheet1.xml → 行数组
     getText / getIdx                    —— 分别是 parseXlsx / buildXlsx 里的闭包

   为了测 getText 的 deflate 分支，这里手搓了一个 mkZip（支持 method 0 与 8）——
   拿不到「Excel 存出来的 zip」就只能自己造一个同构的。

   跑法：node tools/verify-xlsx-parts.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const files = ['00-ns.js', '40-xlsx.js'].map((f) => fs.readFileSync(path.join(NS, f), 'utf8'));

let pass = 0;
let fail = 0;
const failures = [];

/* inflateRaw 里 `w.write(u8)` 没 await —— 写失败时那条 rejection 没人接。
   正常路径碰不到；一旦喂进出错的数据（或者有人把 getText 的分支改错），
   Node 会直接因为 unhandledRejection 崩掉进程，测试看起来像「什么都没跑」。
   这里统一收走并记账，需要断言时按区间取。 */
const looseRejections = [];
process.on('unhandledRejection', (e) => {
  looseRejections.push(e);
});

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

function has(name, hay, needle) {
  ok(name, String(hay).indexOf(needle) >= 0, '「' + String(hay).slice(0, 200) + '」里没有「' + needle + '」');
}

async function threw(name, fn, expectRe) {
  try {
    await fn();
    fail += 1;
    failures.push(`${name}\n    期望抛出，实际没抛`);
  } catch (e) {
    if (expectRe && !expectRe.test(String(e.message))) {
      fail += 1;
      failures.push(`${name}\n    期望匹配 ${expectRe}\n    实际「${e.message}」`);
      return;
    }
    pass += 1;
  }
}

const root = {};
new Function('globalThis', files.join('\n;\n'))(root);
const E = root.FBAdCleaner;
const enc = new TextEncoder();
const dec = new TextDecoder();

const { concatBytes, u32Bytes, u16Bytes, inflateRaw, parseSheet, crc32 } = E.__;

/** 手搓一个 zip：method 0 是 store，method 8 是 deflate-raw（真机 xlsx 就是这种）
    长度字段有两个：压缩后（实际写进文件多少字节）和原始（解开后多少字节）。
    CRC 也要按**原始字节**算。method 8 的条目要另外给 `raw`，否则 zip 头是坏的
    —— Python 的 zipfile 会直接报 Bad CRC-32，这种夹具只能骗过不校验的读取器。 */
function mkZip(entries) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameB = enc.encode(e.name);
    const data = e.data;
    const raw = e.raw || data;
    const crc = crc32(raw);
    const method = e.method || 0;
    parts.push(
      concatBytes([
        new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
        u16Bytes(20), u16Bytes(0x0800), u16Bytes(method), u16Bytes(0), u16Bytes(0),
        u32Bytes(crc), u32Bytes(data.length), u32Bytes(raw.length),
        u16Bytes(nameB.length), u16Bytes(0)
      ]),
      nameB,
      data
    );
    centrals.push(
      concatBytes([
        new Uint8Array([0x50, 0x4b, 0x01, 0x02]),
        u16Bytes(20), u16Bytes(20), u16Bytes(0x0800), u16Bytes(method), u16Bytes(0), u16Bytes(0),
        u32Bytes(crc), u32Bytes(data.length), u32Bytes(raw.length),
        u16Bytes(nameB.length), u16Bytes(0), u16Bytes(0), u16Bytes(0), u16Bytes(0),
        u32Bytes(0), u32Bytes(offset)
      ]),
      nameB
    );
    offset += 30 + nameB.length + data.length;
  }
  const cd = concatBytes(centrals);
  const eocd = concatBytes([
    new Uint8Array([0x50, 0x4b, 0x05, 0x06]),
    u16Bytes(0), u16Bytes(0), u16Bytes(entries.length), u16Bytes(entries.length),
    u32Bytes(cd.length), u32Bytes(offset), u16Bytes(0)
  ]);
  return concatBytes(parts.concat([cd, eocd]));
}

async function deflateRaw(u8) {
  const cs = new CompressionStream('deflate-raw');
  const w = cs.writable.getWriter();
  w.write(u8);
  w.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

async function main() {
try {
/* --------------------------------------------------------- concatBytes */

{
  eq('[1] 空数组给空字节', Array.from(concatBytes([])), []);
  eq('[1] 一条就照抄', Array.from(concatBytes([new Uint8Array([1, 2, 3])])), [1, 2, 3]);
  eq('[1] 两条首尾相接', Array.from(concatBytes([new Uint8Array([1, 2]), new Uint8Array([3])])), [1, 2, 3]);
  eq(
    '[1] 三条（含空的一条）',
    Array.from(concatBytes([new Uint8Array([9]), new Uint8Array([]), new Uint8Array([8, 7])])),
    [9, 8, 7]
  );
  const many = Array.from({ length: 5 }, (_, i) => new Uint8Array([i, i]));
  eq('[1] 五条的顺序不乱', Array.from(concatBytes(many)), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  ok('[1] 返回的是 Uint8Array', concatBytes([new Uint8Array([1])]) instanceof Uint8Array);
  /* 长度是各段之和 —— 短算一个字节，后面的内容整体错位，zip 直接打不开 */
  eq('[1] 总长度等于各段之和', concatBytes([new Uint8Array(3), new Uint8Array(4)]).length, 7);
  const src = new Uint8Array([1, 2]);
  const out = concatBytes([src]);
  ok('[1] 不和输入共用同一块内存', out !== src && out.buffer !== src.buffer);
}

/* ----------------------------------------------------------- u32Bytes */

{
  eq('[2] 0', Array.from(u32Bytes(0)), [0, 0, 0, 0]);
  eq('[2] 1 是小端', Array.from(u32Bytes(1)), [1, 0, 0, 0]);
  eq('[2] 0x12345678 逐字节反过来放', Array.from(u32Bytes(0x12345678)), [0x78, 0x56, 0x34, 0x12]);
  eq('[2] 0xFFFFFFFF', Array.from(u32Bytes(0xffffffff)), [255, 255, 255, 255]);
  /* `& 0xFF` 已经把符号扩展掩掉了，所以这里用 >> 还是 >>> 结果一样 ——
     这条测的是「高位字节出来是对的」，不是「用了无符号右移」。 */
  eq('[2] 2^31 不会被当成负数', Array.from(u32Bytes(0x80000000)), [0, 0, 0, 0x80]);
  eq('[2] 高位那一字节', Array.from(u32Bytes(0xff000000)), [0, 0, 0, 0xff]);
  eq('[2] 总是四个字节', u32Bytes(7).length, 4);
  /* 小数部分被位运算截掉 */
  eq('[2] 小数截断', Array.from(u32Bytes(3.9)), [3, 0, 0, 0]);
}

/* ----------------------------------------------------------- u16Bytes */

{
  eq('[2] 0', Array.from(u16Bytes(0)), [0, 0]);
  eq('[2] 1 是小端', Array.from(u16Bytes(1)), [1, 0]);
  eq('[2] 0x0800（UTF-8 那个 flags）', Array.from(u16Bytes(0x0800)), [0, 8]);
  eq('[2] 65535', Array.from(u16Bytes(65535)), [255, 255]);
  /* 超过 16 位的部分被截掉：zip 里版本号写 65556 会变成 20 */
  eq('[2] 超过 16 位的位被丢', Array.from(u16Bytes(65556)), [20, 0]);
  eq('[2] 总是两个字节', u16Bytes(0xabcd).length, 2);
}

/* ---------------------------------------------------------- inflateRaw */

{
  const text = '第一行\n第二行 <c r="A1"><v>1</v></c>';
  const raw = enc.encode(text);
  const packed = await deflateRaw(raw);
  const back = await inflateRaw(packed);
  ok('[4] 解出来是 Uint8Array', back instanceof Uint8Array);
  eq('[4] 往返一致', dec.decode(back), text);
  eq('[4] 字节数一致', back.length, raw.length);
}

{
  const empty = await deflateRaw(new Uint8Array(0));
  eq('[4] 空内容压完再解开还是空', (await inflateRaw(empty)).length, 0);
}

{
  /* 大块：Excel 的 sharedStrings 动辄几百 KB */
  const big = enc.encode('单元格内容ABC'.repeat(20000));
  const back = await inflateRaw(await deflateRaw(big));
  eq('[4] 二十万字符的往返', back.length, big.length);
  eq('[4] 内容没变（按字节比前 30 个）', Array.from(back.subarray(0, 30)), Array.from(big.subarray(0, 30)));
}

{
  /* 不是 deflate 数据的字节：必须抛，不能悄悄返回空。
     2.5.192 之前它抛出来的同时还会留下一条**没人接的拒绝**（`w.write(u8)` 返回的 promise
     没 await）—— 浏览器里是一条 uncaught (in promise)，Node 里默认直接崩进程。
     现在 write 那条链自带 rejection 处理器，坏数据的错只从 arrayBuffer() 抛一次。
     这条断言反过来盯：**不许再冒出新的游离拒绝**。 */
  const before = looseRejections.length;
  let boom = null;
  try {
    await inflateRaw(new Uint8Array([1, 2, 3, 4, 5]));
  } catch (e) {
    boom = e;
  }
  await new Promise((r) => setTimeout(r, 40));
  ok('[4] 坏数据要抛', !!boom, boom && boom.message);
  eq('[4] 不许留游离的拒绝（w.write 那条已经接住）', looseRejections.length - before, 0);
}

/* ---------------------------------------------------------- parseSheet */

{
  const xml =
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>';
  eq('[5] 两行两列', parseSheet(xml, ['甲', '乙', '丙', '丁']), [
    ['甲', '乙'],
    ['丙', '丁']
  ]);
}

{
  const xml = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>';
  eq('[5] 中间空着的列补空串', parseSheet(xml, ['甲', '乙']), [['甲', '', '乙']]);
}

{
  /* 自闭合的空单元格（Excel 存空列就这样） */
  const xml = '<row r="1"><c r="A1" s="1"/><c r="B1" t="s"><v>0</v></c></row>';
  eq('[5] 自闭合的单元格当空', parseSheet(xml, ['值']), [['', '值']]);
}

{
  /* 没有 r 属性的单元格：算不出列号，直接跳过 */
  const xml = '<row r="1"><c t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>';
  eq('[5] 没有 r 属性的跳过', parseSheet(xml, ['甲', '乙']), [['', '乙']]);
}

{
  /* t="s" 共享串 / t="inlineStr" 内联 / 无 t 当数字。
     t="str" 是 Excel 里公式算出来的字符串结果 —— 值在 <v> 里，不在 <t> 里。
     2.5.192 之前那条分支只认 <t>，于是用户在模板里用公式生成的列导入之后整列是空的；
     现在 <t> 找不到会再找 <v>，两条路都测。 */
  const xml =
    '<row r="1">' +
    '<c r="A1" t="s"><v>0</v></c>' +
    '<c r="B1" t="inlineStr"><is><t>内联</t></is></c>' +
    '<c r="C1" t="str"><v>公式结果</v></c>' +
    '<c r="D1"><v>42</v></c>' +
    '</row>';
  eq('[5] 共享串 / 内联 / 公式 / 数字都对', parseSheet(xml, ['共享']), [['共享', '内联', '公式结果', '42']]);

  const strOnly = '<row r="1"><c r="A1" t="str"><v>结果</v></c></row>';
  eq('[5] t="str" 的值在 <v> 里也读得出', parseSheet(strOnly, []), [['结果']]);
  const strWithT = '<row r="1"><c r="A1" t="str"><t>结果</t></c></row>';
  eq('[5] t="str" 带 <t> 照样读得到（<t> 优先）', parseSheet(strWithT, []), [['结果']]);
}

{
  /* 共享串索引越界：ss[+vm[1]] 是 undefined。
     注意 `|| ''` 这半句是冗余的 —— 后面 `arr[j] = cells[j] || ''` 还会兜一次，
     所以「给空串」这个行为测不出 `|| ''` 有没有。留着当文档。 */
  const xml = '<row r="1"><c r="A1" t="s"><v>9</v></c></row>';
  eq('[5] 共享串索引越界给空串', parseSheet(xml, ['只有一条']), [['']]);
}

{
  /* 实体反转义：数字类型那条路也走 xmlUnescape */
  const xml = '<row r="1"><c r="A1"><v>a&amp;b</v></c></row>';
  eq('[5] 数字类型的值也反转义', parseSheet(xml, []), [['a&b']]);
  /* 内联与公式两条分支也必须过 xmlUnescape ——
     只测数字分支的话，把 `if (tvm) val = xmlUnescape(tvm[1]);` 里的
     xmlUnescape 去掉，测试照样全绿（内联/公式的值那时没有实体）。 */
  const inline = '<row r="1"><c r="A1" t="inlineStr"><is><t>A&amp;B &lt;tag&gt;</t></is></c></row>';
  eq('[5] 内联字符串也反转义', parseSheet(inline, []), [['A&B <tag>']]);
  const strV = '<row r="1"><c r="A1" t="str"><v>A&amp;B &lt;tag&gt;</v></c></row>';
  eq('[5] 公式结果（<v>）也反转义', parseSheet(strV, []), [['A&B <tag>']]);
}

{
  /* 列名进位：AA 是第 27 列 */
  const xml = '<row r="1"><c r="AA1" t="s"><v>0</v></c></row>';
  eq('[5] AA 落在第 27 列', parseSheet(xml, ['第27列']), [['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '第27列']]);
  const xml2 = '<row r="1"><c r="AB1" t="s"><v>0</v></c></row>';
  eq('[5] AB 落在第 28 列', parseSheet(xml2, ['x'])[0].length, 28);
}

{
  /* 一个单元格都没有的行：maxCol 是 -1，整行丢掉 */
  const xml = '<row r="1"></row><row r="2"><c r="A2" t="s"><v>0</v></c></row>';
  eq('[5] 空行不占位置', parseSheet(xml, ['有值']), [['有值']]);
}

{
  /* 只有列没有 r 属性也一样当空行 */
  const xml = '<row r="1"><c t="s"><v>0</v></c></row>';
  eq('[5] 全是认不出的单元格也当空行', parseSheet(xml, ['x']), []);
}

{
  eq('[5] 完全没有 row 给空数组', parseSheet('<sheetData></sheetData>', []), []);
  /* 行里带别的属性（spans / ht）也要认得出来 */
  const xml = '<row r="3" spans="1:2" ht="15"><c r="A3" t="s"><v>0</v></c></row>';
  eq('[5] row 上有别的属性不影响', parseSheet(xml, ['第三行']), [['第三行']]);
  /* 多行之间的顺序按 XML 出现顺序，不看 r 的数值 */
  const two = '<row r="5"><c r="A5" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row>';
  eq('[5] 顺序照 XML 出现顺序（不按 r 排序）', parseSheet(two, ['五', '两']), [['五'], ['两']]);
}

/* ----------------------------------------------------- getText（闭包） */
/* parseXlsx 里的 getText：method 0 直接解码，method 8 先 inflate，找不到给 null。
   只能从外面喂一个 zip 进去测。 */

{
  const sheet = '<row r="1"><c r="A1" t="s"><v>0</v></c></row>';
  const plain = mkZip([
    { name: 'xl/sharedStrings.xml', data: enc.encode('<sst><si><t>表头</t></si></sst>'), method: 0 },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet), method: 0 }
  ]);
  /* 包一层：getText 一旦把 store 当 deflate 解，这里会抛（并且留一条没人接的拒绝），
     不接住的话整段崩在这儿、一条 ✗ 都打不出来 */
  let back = null;
  try {
    back = await E.parseXlsx(plain);
  } catch (e) {
    back = { headers: 'threw: ' + e.message, rows: [] };
  }
  eq('[6] store 模式读得出来', back.headers, ['表头']);
}

{
  /* 真机 xlsx 就是这个形状：两个 xml 都是 deflate。
     `raw` 必须给 —— zip 头里的 CRC 与原始长度都按它算，只给压缩后的话
     这份夹具本身就是个坏 zip（Python zipfile 会报 Bad CRC-32）。 */
  const sheet = '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row>';
  const rawSs = enc.encode('<sst><si><t>表头</t></si><si><t>值</t></si></sst>');
  const rawSheet = enc.encode(sheet);
  const zSs = await deflateRaw(rawSs);
  const zSheet = await deflateRaw(rawSheet);
  const packed = mkZip([
    { name: 'xl/sharedStrings.xml', data: zSs, raw: rawSs, method: 8 },
    { name: 'xl/worksheets/sheet1.xml', data: zSheet, raw: rawSheet, method: 8 }
  ]);

  /* 夹具自己得是个合法 zip。这一条防的不是产品，是「夹具坏了但读取器不校验，
     于是整段测试在测一个假东西」—— 真机上 Excel 存出来的包能被 Python zipfile
     的 testzip() 过一遍，我们的手搓版也必须能。 */
  const rd32 = (u8, at) => ((u8[at] | (u8[at + 1] << 8) | (u8[at + 2] << 16) | (u8[at + 3] << 24)) >>> 0);
  eq('[4] 夹具 zip 的 CRC 按原始字节算', rd32(packed, 14), crc32(rawSs) >>> 0);
  eq('[4] 夹具 zip 的压缩后长度对', rd32(packed, 18), zSs.length);
  eq('[4] 夹具 zip 的原始长度对', rd32(packed, 22), rawSs.length);

  const back = await E.parseXlsx(packed);
  eq('[6] deflate 模式（真机那种）读得出来', back.headers, ['表头']);
  eq('[6] deflate 模式的数据行也对', back.rows, [['值']]);
}

{
  /* 没有 sharedStrings 时不报错（有些表全是数字，Excel 不写这个文件） */
  const sheet = '<row r="1"><c r="A1"><v>1</v></c></row>';
  let back = null;
  try {
    back = await E.parseXlsx(mkZip([{ name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet), method: 0 }]));
  } catch (e) {
    back = { headers: 'threw: ' + e.message, rows: [] };
  }
  eq('[6] 没有 sharedStrings 也照走', back.headers, ['1']);
}

{
  /* 没有 sheet1：getText 给 null，上层报「没有工作表」 */
  await threw(
    '[6] 没有工作表要说清',
    () => E.parseXlsx(mkZip([{ name: 'xl/sharedStrings.xml', data: enc.encode('<sst/>'), method: 0 }])),
    /没有工作表 sheet1/
  );
}

/* ------------------------------------------------------ getIdx（闭包） */
/* buildXlsx 里的 getIdx：同一个字符串只存一份，按第一次出现的顺序编号。 */

{
  const buf = E.buildXlsx(['甲', '乙'], [['甲', '乙'], ['乙', '甲']]);
  const sstEntry = E.zipRead(buf).find((e) => e.name === 'xl/sharedStrings.xml');
  const xml = dec.decode(sstEntry.raw);
  const items = E.__.parseSharedStrings(xml);
  eq('[7] 两个词只存两份（不重复）', items.length, 2);
  eq('[7] 按第一次出现的顺序编号', items, ['甲', '乙']);
  has('[7] count 写的是条数', xml, 'count="2"');
  has('[7] uniqueCount 也是条数', xml, 'uniqueCount="2"');
}

{
  const buf = E.buildXlsx(['a'], [['b'], ['b'], ['b']]);
  const items = E.__.parseSharedStrings(dec.decode(E.zipRead(buf).find((e) => e.name === 'xl/sharedStrings.xml').raw));
  eq('[7] 同一个值出现三次也只存一份', items, ['a', 'b']);
}

{
  /* 空值在写单元格时就被 `if (v == null || v === '') continue;` 跳过了，
     所以根本不会进 sharedStrings —— 空串一条都没有。钉住现状。 */
  const buf = E.buildXlsx(['x'], [[null], [undefined], ['']]);
  const items = E.__.parseSharedStrings(dec.decode(E.zipRead(buf).find((e) => e.name === 'xl/sharedStrings.xml').raw));
  eq('[7] 空值不进 sharedStrings（钉住现状：写单元格时就跳过了）', items, ['x']);
}

{
  /* 数字要先转成字符串才能进 Map 键 —— 不转的话 1 和 '1' 会是两条 */
  const buf = E.buildXlsx(['n'], [[1], ['1']]);
  const items = E.__.parseSharedStrings(dec.decode(E.zipRead(buf).find((e) => e.name === 'xl/sharedStrings.xml').raw));
  eq('[7] 数字 1 和字符串 "1" 算同一个（都转成串）', items, ['n', '1']);
  const back = await E.parseXlsx(buf);
  eq('[7] 读回来都是字符串', back.rows, [['1'], ['1']]);
}

/* ------------------------------------------------------------- 守护 */

{
  eq('[8] concatBytes 是函数', typeof concatBytes, 'function');
  eq('[8] u32Bytes 是函数', typeof u32Bytes, 'function');
  eq('[8] u16Bytes 是函数', typeof u16Bytes, 'function');
  eq('[8] inflateRaw 是函数', typeof inflateRaw, 'function');
  eq('[8] parseSheet 是函数', typeof parseSheet, 'function');
  ok('[8] parseXlsx 在顶层暴露', typeof E.parseXlsx === 'function');
  ok('[8] buildXlsx 在顶层暴露', typeof E.buildXlsx === 'function');
  ok('[8] zipRead 在顶层暴露', typeof E.zipRead === 'function');
  ok('[8] getText 与 getIdx 没有往外暴露（都是内部闭包）', !('getText' in E.__) && !('getIdx' in E.__));
}

/* -------------------------------------------------------------- 报告 */
/* 放在 finally 里：中途有变异把某一段弄崩了，前面已经记下的失败照样打得出来。
   写在 try 后面的话，崩溃时一条 ✗ 都不显示，看着像「什么都没跑」。 */
} finally {
  console.log('');
  if (failures.length) {
    for (const f of failures) console.log('✗ ' + f);
    console.log('');
  }
  console.log(`xlsx 下层零件：${pass} 过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
}
}

main().catch((e) => {
  console.error('✗ 脚本自己崩了：', (e && e.stack) || e);
  process.exitCode = 1;
});
