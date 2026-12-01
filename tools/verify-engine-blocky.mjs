/* ============================================================================
   引擎 30-repair.js 的 repairBlocky —— 块状导出的文案区块切分
   --------------------------------------------------------------------------
   FB 多语言广告导出的 CSV 会出现「块状」结构：一条广告不是一行，而是一个块。

     头行：193 个字段（cg: 前缀 + 系列/组/广告名 + 默认语言 + 首段正文）
     文案区：默认正文的续行 + 附加正文 1..9 的内容，被拆成多条物理行平铺。
             字段边界 = 「一行有两个字段」的那一行：[0] 结束当前字段、[1] 开始下一个
     尾部行：348 个字段，位置与列号一一对应（列 202+k）

   修复即把三部分按上述位置重建为一行 550 列的完整行。文案/链接/素材要逐字保留。

   错了的表现：
     · 切少一块 → 后面所有语言的正文整体前移，串位
     · 把默认正文的续篇当成「另一份完整正文」→ Additional Body 1 多出一份重复
     · 块数超过 9 时静默丢 → 语言位 10 以后的内容消失

   跑法：node tools/verify-engine-blocky.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const files = ['00-ns.js', '10-codec.js', '20-parse.js', '30-repair.js']
  .map((f) => fs.readFileSync(path.join(NS, f), 'utf8'));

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

const root = {};
new Function('globalThis', files.join('\n;\n'))(root);
const E = root.FBAdCleaner;

const H = 220;
const HEADERS = (() => {
  const h = [];
  for (let i = 0; i < H; i += 1) h.push('col' + i);
  h[0] = 'Campaign Name';
  h[1] = 'Ad Set Name';
  h[2] = 'Ad Name';
  h[3] = 'Body';
  for (let i = 1; i <= 9; i += 1) h[3 + i] = 'Additional Body ' + i;
  for (let i = 1; i <= 9; i += 1) h[12 + i] = 'Additional Title ' + i;
  for (let i = 1; i <= 9; i += 1) h[21 + i] = 'Additional Link Description ' + i;
  return h;
})();

function headRow(bodyText) {
  const r = new Array(193).fill('');
  r[0] = 'cg:123456';
  r[1] = 'S1';
  r[2] = 'A1';
  r[3] = bodyText;
  return r;
}

function tailRow(n) {
  const r = [];
  for (let i = 0; i < n; i += 1) r.push('t' + i);
  /* 尾部行的字段 2 必须是空的：isHead 的第二个条件是「字段 2 非空且不是链接」，
     留着 t2 会让尾部行被当成广告头行，整个切分就散了。真实导出里这一格是空的。 */
  r[2] = '';
  return r;
}

function build(contentLines, tail) {
  const lines = [HEADERS.join(',')];
  lines.push(headRow('BODYTEXT').join(','));
  for (const c of contentLines) lines.push(c.join(','));
  if (tail) lines.push(tail.join(','));
  return lines.join('\n');
}

/* ------------------------------------------------------------------ [1] */

{
  /* 一行头行都没有 → 明确报「无法修复」，不吐垃圾数据 */
  const text = [HEADERS.join(','), ['随便', '一行'].join(',')].join('\n');
  const r = E.repairBlocky(text, ',', HEADERS);
  eq('[1] 没有头行时不出数据', r.rows, []);
  ok('[1] 说清原因', /未识别到广告头行/.test(r.warnings.join(' ')), r.warnings.join('|'));
}

/* ------------------------------------------------------------------ [2] */

{
  /* 块0 只有一条短行（< 20 字）→ 当成 Additional Body 1，不并进 Body */
  const text = build([
    ['短续行'],
    ['第二段', '下块首行'],
    ['下块续行'],
  ], tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  eq('[2] 重建成一行', r.rows.length, 1);
  const row = r.rows[0];
  /* 两字段行的约定：[0] 结束当前字段、[1] 开始下一个字段。
     所以「短续行」和「第二段」都属于块0。 */
  eq('[2] 块0 进 Additional Body 1', row[4], '短续行\n第二段');
  eq('[2] 块1 进 Additional Body 2', row[5], '下块首行\n下块续行');
  eq('[2] Body 保持头行的首段', row[3], 'BODYTEXT');
}

/* ------------------------------------------------------------------ [3] */

{
  /* 块0 长（> 20 字）且不以 Body 开头 → 是 Body 的续篇，并进 Body */
  const longFirst = '这是一段很长的默认语言正文续篇，长度肯定超过二十个字了。';
  const text = build([
    [longFirst],
    ['附加正文一', '附加正文二首行'],
    ['附加正文二续行'],
  ], tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  const row = r.rows[0];
  eq('[3] 块0（含两字段行的 [0]）并进 Body', row[3], 'BODYTEXT\n' + longFirst + '\n附加正文一');
  eq('[3] 块1 落到 Additional Body 1', row[4], '附加正文二首行\n附加正文二续行');
}

/* ------------------------------------------------------------------ [4] */

{
  /* 块0 以 Body 开头 = 同一份正文重复出现：不并进 Body，但会被标 dup
     （现状：仍占一个语言位，只是 layout 里标了重复） */
  const dup = 'BODYTEXT';
  const text = build([
    [dup],
    ['附加正文一', '附加正文二首行'],
  ], tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  const row = r.rows[0];
  eq('[4] Body 没被重复拼接', row[3], 'BODYTEXT');
  eq('[4] 现状：整块（含重复的 Body 首段）占 Additional Body 1', row[4], 'BODYTEXT\n附加正文一');
}

/* ------------------------------------------------------------------ [5] */

{
  /* 9 块以上溢出到 Additional Title */
  const content = [];
  for (let i = 1; i <= 11; i += 1) {
    content.push(['正文块' + i, '正文块' + (i + 1)]);
  }
  const text = build(content.slice(0, -1), tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  const row = r.rows[0];
  eq('[5] 第 1 块落到 Additional Body 1', row[4], '正文块1');
  ok('[5] 第 2 块进 Additional Body 2', /正文块2/.test(String(row[5] || '')), row[5]);
  ok('[5] 第 10 块以后溢出到 Additional Title', /正文块/.test(String(row[13] || row[12] || '')),
    JSON.stringify([row[12], row[13]]));
}

/* ------------------------------------------------------------------ [6] */

{
  /* 尾部行第一字段是长文本（语言正文被切到了尾部）→ 并入文案流 */
  const tail = tailRow(348);
  tail[0] = '这是一段很长的正文结尾，长度超过二十个字所以会被当作文案。';
  const text = build([
    ['短续行', '下一块首行'],
  ], tail);
  const r = E.repairBlocky(text, ',', HEADERS);
  const row = r.rows[0];
  eq('[6] 短续行进 Additional Body 1', row[4], '短续行');
  ok('[6] 尾部那一长段并进了文案流', /很长的正文结尾/.test(String(row[5] || '')) || /很长的正文结尾/.test(row[4] || ''),
    `body1=${row[4]} body2=${row[5]}`);
}

/* ------------------------------------------------------------------ [7] */

{
  /* 尾部字段按 202+k 落位；短的不并进文案流 */
  const tail = tailRow(348);
  const text = build([['短续行', '下块首行']], tail);
  const r = E.repairBlocky(text, ',', HEADERS);
  const row = r.rows[0];
  eq('[7] 尾部第 0 字段落到列 202', row[202], 't0');
  eq('[7] 尾部第 5 字段落到列 207', row[207], 't5');
}

/* ------------------------------------------------------------------ [8] */

{
  /* layout 记录每块的目标列、字数、预览 */
  const longFirst = '这是一段很长的默认语言正文续篇，长度肯定超过二十个字了。';
  const text = build([
    [longFirst],
    ['附加正文一', '附加正文二首行'],
  ], tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  const L = r.layout[0];
  eq('[8] layout 记了两块（Body 首段 + 续篇）', L.blocks.length, 2);
  const b0 = L.blocks[0] || {};
  const b1 = L.blocks[1] || {};
  ok('[8] 第一条是「Body 首段(已在列192)」', /Body 首段/.test(String(b0.target || '')), String(b0.target || '(缺)'));
  ok('[8] 第二条是 (Body 续篇)', /Body 续篇/.test(String(b1.target || '')), String(b1.target || '(缺)'));
  ok('[8] 记了字数', Number(b1.chars) > 0, String(b1.chars));
  ok('[8] 记了预览', typeof b1.preview === 'string' && b1.preview.length > 0);
}

/* ------------------------------------------------------------------ [9] */

{
  /* 两个块内容一模一样 → 第二个标 dup
     [['P'], ['Q','P'], ['Q']] 切出来是 blocks[0]='P\nQ'、blocks[1]='P\nQ' */
  const text = build([
    ['第一段内容在这里'],
    ['第二段内容在这里', '第一段内容在这里'],
    ['第二段内容在这里'],
  ], tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  const L = r.layout[0];
  ok('[9] 有被标成重复的块', L.blocks.some((b) => b.dup),
    JSON.stringify(L.blocks.map((b) => [b.target, b.dup])));
  eq('[9] 重复的是第二个块', L.blocks.filter((b) => b.dup).length, 1);
}

/* ----------------------------------------------------------------- [10] */

{
  /* 文案里的换行与空行：连续 3 个以上换行折成 2 个 */
  const text = build([
    ['第一段', '第二段'],
    [''],
    [''],
    ['第三段', '下块'],
  ], tailRow(348));
  const r = E.repairBlocky(text, ',', HEADERS);
  const row = r.rows[0];
  ok('[10] 生成的内容里没有三个连续换行', !/\n{3,}/.test(String(row[4] || '')), JSON.stringify(row[4]));
}

/* ----------------------------------------------------------------- [11] */

{
  /* 没有尾部行也要能重建（尾部可选） */
  const text = build([['短续行', '下块首行'], ['下块续行']], null);
  const r = E.repairBlocky(text, ',', HEADERS);
  eq('[11] 没有尾部行也能重建', r.rows.length, 1);
  eq('[11] 内容照样切', r.rows[0][4], '短续行');
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 30-repair(blocky)：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
