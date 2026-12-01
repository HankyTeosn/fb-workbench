/* ============================================================================
   引擎 30-repair.js —— 块状导出修复与自动模式判定（280 行）
   --------------------------------------------------------------------------
   这块决定「一份文件到底怎么解析」：
     · parseAuto   先严格解析，只在结构性坏掉时才用容错解析
     · detectBlocky 认「FB 多语言广告把正文平铺在行间」这种块状导出
     · repairBlocky 把三段物理行重建成一条 550 列的完整行

   错了的表现：
     · 健康的大文件被容错解析重切一遍（耗时翻倍、还可能把好数据换成伪行）
     · 块状文件被当成正常文件解析，导出来的广告全缺文案/链接

   跑法：node tools/verify-engine-repair.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const SRC = {};
for (const f of ['00-ns.js', '10-codec.js', '20-parse.js', '30-repair.js']) {
  SRC[f] = fs.readFileSync(path.join(NS, f), 'utf8');
}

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
new Function('globalThis', Object.values(SRC).join('\n;\n'))(root);
const E = root.FBAdCleaner;

/* ---------------------------------------------------------- detectBlocky */

{
  /* 表头 550 列，头行只有 193 个字段 → 块状 */
  const wideHeaders = Array.from({ length: 550 }, (_, i) => 'H' + i);
  const head = ['cg:123', '系列名'].concat(Array.from({ length: 191 }, (_, i) => 'v' + i));
  const text = [wideHeaders.join(','), head.join(',')].join('\n');
  ok('[1] 窄头行认成块状', E.detectBlocky(text, ',', 550), `头行字段数 ${head.length}`);

  /* 头行字段数与表头接近 → 不是块状 */
  const full = ['cg:123', '系列名'].concat(Array.from({ length: 548 }, (_, i) => 'v' + i));
  const okText = [wideHeaders.join(','), full.join(',')].join('\n');
  ok('[1] 宽头行不算块状', !E.detectBlocky(okText, ',', 550));
}

{
  /* 字段 0 不是 cg: 也不是链接，字段 2 有值 → 也算头行 */
  const h = Array.from({ length: 20 }, (_, i) => 'h' + i);
  const text = [h.join(','), ['x', 'y', '系列名'].concat(Array.from({ length: 7 }, () => '')).join(',')].join('\n');
  ok('[2] 字段 2 有值也算头行（且字段数 < 0.6 表头）', E.detectBlocky(text, ',', 20));
}

{
  /* 字段 2 是链接的不算头行 */
  const h = Array.from({ length: 20 }, (_, i) => 'h' + i);
  const text = [h.join(','), ['x', 'y', 'https://a.com'].concat(Array.from({ length: 7 }, () => '')).join(',')].join('\n');
  ok('[2] 字段 2 是链接时不当头行', !E.detectBlocky(text, ',', 20));
}

{
  eq('[3] 表头列数 < 5 直接判否', E.detectBlocky('a,b,c\nd,e,f', ',', 3), false);
  eq('[3] 只有表头一行判否', E.detectBlocky('a,b,c,d,e', ',', 5), false);
  /* 头行字段数 < 10 也不算（太窄了，可能是空行） */
  const h = Array.from({ length: 100 }, (_, i) => 'h' + i);
  const text = [h.join(','), 'cg:1,系列'].join('\n');
  eq('[3] 头行字段数不到 10 不算', E.detectBlocky(text, ',', 100), false);
}

/* ------------------------------------------------------------ parseAuto */

{
  const text = ['Campaign Name,Campaign ID,Ad Name', '甲,c1,a1', '乙,c2,a2'].join('\n');
  const r = E.parseAuto(text, ',');
  eq('[4] 健康文件走严格解析', r.method, 'strict');
  eq('[4] 两行都解析出来', r.rows.length, 2);
  eq('[4] 不需要修复', r.needsRepair, false);
  eq('[4] 表头正确', r.headers, ['Campaign Name', 'Campaign ID', 'Ad Name']);
}

{
  /* 字段数对不上的行要被过滤掉 */
  const text = ['A,B,C', '1,2,3', '4,5', '6,7,8,9,10,11,12,13,14,15,16,17,18,19,20'].join('\n');
  const r = E.parseAuto(text, ',');
  /* 容差是 max(1, 3*0.05)=1，所以 2 字段那行 |2-3|=1 保留；20 字段那行才被丢 */
  eq('[5] 只丢掉字段数差太多的那行', r.rows.length, 2);
  ok('[5] 有「已过滤」提示', r.warnings.some((w) => /已过滤/.test(w)), JSON.stringify(r.warnings));
}

{
  /* 未闭合引号：要提示，并且走容错解析 */
  const text = ['A,B', '"x,1', 'y,2'].join('\n');
  const r = E.parseAuto(text, ',');
  ok('[6] 未闭合引号有提示', r.warnings.some((w) => /未闭合引号/.test(w)), JSON.stringify(r.warnings));
}

{
  /* 完全没有数据行 → needsRepair */
  const text = ['A,B,C'].join('\n');
  const r = E.parseAuto(text, ',');
  eq('[7] 只有表头时 needsRepair 为真', r.needsRepair, true);
  eq('[7] 行数为 0', r.rows.length, 0);
}

{
  /* 块状文件：表头 550、头行 193 字段、严格解析只出 1 行 */
  const wideHeaders = Array.from({ length: 550 }, (_, i) => 'H' + i);
  const head = ['cg:123', '系列名'].concat(Array.from({ length: 191 }, (_, i) => 'v' + i));
  const text = [wideHeaders.join(','), head.join(',')].join('\n');
  const r = E.parseAuto(text, ',');
  eq('[8] 块状文件标 needsRepair', r.needsRepair, true);
  ok('[8] 提示里提到「块状」', r.warnings.some((w) => /块状/.test(w)), JSON.stringify(r.warnings));
}

/* ------------------------------------------------ parseAuto 的开关是「结构性」 */

{
  /* 健康的文件（有 validate 提示但没有结构问题）不该走容错解析。
     用一段「列都齐、但缺 Campaign ID 之类必填列」的文本 —— validate 会给建议，
     warnings 非空；如果开关写成 warnings.length 就会去跑 parseLenient。 */
  const text = ['Foo,Bar', '1,2', '3,4'].join('\n');
  const r = E.parseAuto(text, ',');
  eq('[9] 有 validate 提示但也走严格解析', r.method, 'strict');
  eq('[9] 行数没被容错解析改掉', r.rows.length, 2);
  ok('[9] 开关是 structural 而不是 warnings.length',
    /const structural = strict\.unclosedQuote \|\| sDropped > 0 \|\| sKeep\.length === 0;/.test(SRC['30-repair.js']));
}

/* ---------------------------------------------------------- repairBlocky */

{
  /* 没有可识别的头行 → 明确说无法修复，而不是吐一堆垃圾 */
  const text = ['A,B,C', '1,2,3'].join('\n');
  const r = E.repairBlocky(text, ',', ['A', 'B', 'C']);
  eq('[10] 没有头行时不给数据', r.rows.length, 0);
  ok('[10] 有「未识别到广告头行」的提示', r.warnings.some((w) => /未识别到广告头行/.test(w)), JSON.stringify(r.warnings));
}

{
  /* 一个头行 + 两行文案 + 一行尾部：重建出一条 550 列的行 */
  const H = 550;
  const headers = Array.from({ length: H }, (_, i) => 'H' + i);
  const head = ['cg:123', '系列名'].concat(Array.from({ length: 191 }, (_, i) => 'v' + i));   // 193 字段
  /* 尾部行的字段 2 也必须是空或链接，否则 isHead 会把它当成头行（见 [13]） */
  const tail = ['', 'https://a.com/landing', ''].concat(Array.from({ length: 100 }, (_, i) => 't' + i));
  const lines = [headers.join(','), head.join(','), '正文第一行', '正文第二行,下一个字段', tail.join(',')];
  const r = E.repairBlocky(lines.join('\n'), ',', headers);
  eq('[11] 重建出一行', r.rows.length, 1);
  eq('[11] 这一行是 550 列', r.rows[0].length, H);
  eq('[11] 头行部分原样保留', r.rows[0][0], 'cg:123');
  eq('[11] 系列名保留', r.rows[0][1], '系列名');
  eq('[11] 尾部字段按列号落位（列 203 = 尾行第 1 个非空）', r.rows[0][203], 'https://a.com/landing');
  eq('[11] layout 有一条说明', r.layout.length, 1);
}

{
  /* 两个头行：要各自重建一行，不能合并 */
  const H = 220;
  const headers = Array.from({ length: H }, (_, i) => 'H' + i);
  /* 头行字段数要 >= max(10, H*0.15) = 33，不然会被当成文案行 */
  const mkHead = (cg) => ['cg:' + cg, '系列' + cg].concat(Array.from({ length: 40 }, () => 'x'));
  const lines = [headers.join(','), mkHead('1').join(','), '文案', mkHead('2').join(','), '文案2'];
  const r = E.repairBlocky(lines.join('\n'), ',', headers);
  eq('[12] 两个头行各重建一行', r.rows.length, 2);
  eq('[12] 第一行的 cg', r.rows[0][0], 'cg:1');
  eq('[12] 第二行的 cg', r.rows[1][0], 'cg:2');
}

/* [13] 钉住现状：尾部行字段 2 不是链接时会被误认成头行 */
{
  const H = 550;
  const headers = Array.from({ length: H }, (_, i) => 'H' + i);
  const head = ['cg:123', '系列名'].concat(Array.from({ length: 191 }, () => 'v'));
  /* 字段 2 是个普通值（不是空、也不是链接） */
  const tailBad = ['', 'https://a.com/x', 'plain-value'].concat(Array.from({ length: 100 }, () => 't'));
  const r = E.repairBlocky([headers.join(','), head.join(','), tailBad.join(',')].join('\n'), ',', headers);
  ok('[13] 字段 2 是普通值时尾部行被误认成头行（现状：会多出一行）', r.rows.length === 2,
    'rows=' + r.rows.length);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 30-repair：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
