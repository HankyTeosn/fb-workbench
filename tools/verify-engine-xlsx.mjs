/* ============================================================================
   引擎 40-xlsx.js —— 自己写的 store-zip + 最小 xlsx（310 行，零外部依赖）
   --------------------------------------------------------------------------
   这块错了的表现都很难查：
     · 导出出来的 xlsx 用 Excel 打开报「文件已损坏」
     · 中文变成乱码（sharedStrings 编码或索引错位）
     · 单元格里是 `=1+1` 被 Excel 当公式算出 2
     · 第 27 列之后列名错位（Z → AA 的进位）

   跑法：node tools/verify-engine-xlsx.mjs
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

function throws(name, fn, expectRe) {
  try { fn(); fail += 1; failures.push(`${name}\n    期望抛出，实际没抛`); return; }
  catch (e) {
    if (expectRe && !expectRe.test(String(e.message))) {
      fail += 1; failures.push(`${name}\n    期望匹配 ${expectRe}\n    实际「${e.message}」`); return;
    }
    pass += 1;
  }
}

const root = {};
new Function('globalThis', files.join('\n;\n'))(root);
const E = root.FBAdCleaner;
const enc = new TextEncoder();

async function main() {
/* ------------------------------------------------------------- crc32 */

{
  const { crc32 } = E.__;
  eq('[1] 空输入是 0', crc32(new Uint8Array(0)), 0);
  eq('[1] 标准测试串 "123456789"', crc32(enc.encode('123456789')) >>> 0, 0xCBF43926);
  eq('[1] "a" 的 CRC', crc32(enc.encode('a')) >>> 0, 0xE8B7BE43);
}

/* -------------------------------------------------------- colNumToName */

{
  const { colNumToName } = E.__;
  eq('[2] 第 0 列是 A', colNumToName(0), 'A');
  eq('[2] 第 25 列是 Z', colNumToName(25), 'Z');
  eq('[2] 第 26 列是 AA', colNumToName(26), 'AA');
  eq('[2] 第 51 列是 AZ', colNumToName(51), 'AZ');
  eq('[2] 第 52 列是 BA', colNumToName(52), 'BA');
  eq('[2] 第 701 列是 ZZ', colNumToName(701), 'ZZ');
  eq('[2] 第 702 列是 AAA', colNumToName(702), 'AAA');
}

/* ------------------------------------------------------- xmlEscape */

{
  const { xmlEscape, xmlUnescape } = E.__;
  /* 单引号不转（Excel 接受原样），其余四个都转 */
  eq('[3] 转四个实体（单引号不转）', xmlEscape(`&<>"'`), '&amp;&lt;&gt;&quot;\'');
  eq('[3] 往返一致', xmlUnescape(xmlEscape(`A&B<C>D"E'F`)), `A&B<C>D"E'F`);
  eq('[3] 只转一次', xmlEscape('&amp;'), '&amp;amp;');
  eq('[3] 未知实体原样留', xmlUnescape('&nbsp;'), '&nbsp;');
}

/* --------------------------------------------------- zipStore / zipRead */

{
  const zipStore = E.__.zipStore;
  const zipRead = E.zipRead;   /* 这个在顶层，不在 __ 里 */
  const payload = enc.encode('hello');
  const zip = zipStore([
    { name: 'a.txt', data: payload },
    { name: 'dir/b.txt', data: enc.encode('world') },
  ]);
  ok('[4] 生成的是 Uint8Array', zip instanceof Uint8Array);
  ok('[4] PK 开头', zip[0] === 0x50 && zip[1] === 0x4b);
  const entries = zipRead(zip);
  eq('[4] 读回两条', entries.length, 2);
  eq('[4] 第一条名字', entries[0].name, 'a.txt');
  eq('[4] 第二条名字', entries[1].name, 'dir/b.txt');
  eq('[4] 第一条内容', new TextDecoder().decode(entries[0].raw), 'hello');
  eq('[4] 第二条内容', new TextDecoder().decode(entries[1].raw), 'world');
  eq('[4] 都是 store（method 0）', [entries[0].method, entries[1].method], [0, 0]);
}

{
  throws('[5] 不是 zip 的文件要报明确的话', () => E.zipRead(new Uint8Array([1, 2, 3, 4])), /不是有效的 xlsx/);
}

/* ------------------------------------------------- buildXlsx → parseXlsx */

{
  const headers = ['Campaign Name', 'Ad Name', '备注'];
  const rows = [
    ['系列一', '广告一', '正常'],
    ['系列二', '广告二', ''],
    ['系列三', '广告三', '含逗号,和&符号'],
  ];
  const buf = E.buildXlsx(headers, rows);
  ok('[6] buildXlsx 返回 Uint8Array', buf instanceof Uint8Array);
  const back = await E.parseXlsx(buf);
  eq('[6] 表头一致', back.headers, headers);
  eq('[6] 行数一致', back.rows.length, 3);
  eq('[6] 第一行', back.rows[0], ['系列一', '广告一', '正常']);
  /* 现状：行尾的空单元格不会生成 <c> 元素，读回来就短一截。
     表格中间的空单元格会保留（有 <c> 但没值），只有尾部会丢。 */
  eq('[6] 行尾的空单元格读回来会短一截（现状）', back.rows[1], ['系列二', '广告二']);
  eq('[6] 特殊字符往返', back.rows[2], ['系列三', '广告三', '含逗号,和&符号']);
}

{
  /* 只有表头 */
  const back = await E.parseXlsx(E.buildXlsx(['A', 'B'], []));
  eq('[7] 只有表头时能读回表头', back.headers, ['A', 'B']);
  eq('[7] 没有任何数据行', back.rows.length, 0);
}

{
  /* 空表（没有表头）：读回时要明确报错，不能悄悄给一张空表 */
  let boom = null;
  try { await E.parseXlsx(E.buildXlsx([], [])); } catch (e) { boom = e; }
  ok('[8] 空表读回时报「没有表头行」', boom && /没有表头行/.test(boom.message), boom && boom.message);
}

{
  /* 公式字符必须当字符串（不能变成活的公式） */
  const back = await E.parseXlsx(E.buildXlsx(['x'], [['=1+1']]));
  eq('[9] =1+1 当字符串存', back.rows[0][0], '=1+1');
}

{
  /* 换行与制表符保留在单元格里 */
  const back = await E.parseXlsx(E.buildXlsx(['x'], [['第一行\n第二行\t制表']]));
  eq('[10] 换行与制表保留', back.rows[0][0], '第一行\n第二行\t制表');
}

{
  /* 超过 26 列：第 27 列的列名是 AA */
  const headers = Array.from({ length: 30 }, (_, i) => 'C' + i);
  const row = Array.from({ length: 30 }, (_, i) => 'v' + i);
  const back = await E.parseXlsx(E.buildXlsx(headers, [row]));
  eq('[11] 30 列都能读回', back.rows[0].length, 30);
  eq('[11] 第 27 列（AA）的值', back.rows[0][26], 'v26');
  eq('[11] 最后一列的值', back.rows[0][29], 'v29');
  eq('[11] 表头也对', back.headers[26], 'C26');
}

{
  /* 100 行 × 5 列 */
  const rows = Array.from({ length: 100 }, (_, r) => Array.from({ length: 5 }, (_, c) => `r${r}c${c}`));
  const back = await E.parseXlsx(E.buildXlsx(['a', 'b', 'c', 'd', 'e'], rows));
  eq('[12] 100 行都在', back.rows.length, 100);
  eq('[12] 第一行', back.rows[0], ['r0c0', 'r0c1', 'r0c2', 'r0c3', 'r0c4']);
  eq('[12] 最后一行', back.rows[99], ['r99c0', 'r99c1', 'r99c2', 'r99c3', 'r99c4']);
}

{
  /* sharedStrings 去重：同一个词出现两次只存一份 */
  const { parseSharedStrings } = E.__;
  const buf = E.buildXlsx(['x', 'y'], [['重复', '重复'], ['重复', '别的']]);
  const entries = E.zipRead(buf);
  const sst = entries.find((e) => e.name === 'xl/sharedStrings.xml');
  ok('[13] 有 sharedStrings.xml', !!sst);
  const items = parseSharedStrings(new TextDecoder().decode(sst.raw));
  /* 表头和单元格值都进 sharedStrings，所以是 4 条；「重复」出现两次只存一份 */
  eq('[13] 表头 + 值共四条', items.length, 4);
  eq('[13] 重复的那个词只存一份', items.filter((x) => x === '重复').length, 1);
  eq('[13] 四条内容', items.slice().sort(), ['x', 'y', '别的', '重复'].sort());
}

{
  /* 不是 zip 的东西要报错而不是静默返回空表 */
  let boom14 = null;
  try { await E.parseXlsx(enc.encode('a,b,c')); } catch (e) { boom14 = e; }
  ok('[14] 随便一段字节不能当 xlsx', boom14 && /不是有效的 xlsx/.test(boom14.message), boom14 && boom14.message);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 40-xlsx：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error('✗ 脚本自己崩了：', (e && e.stack) || e); process.exitCode = 1; });
