/* ============================================================================
   引擎 60-rename.js —— 去重、路径键、三层改名、高级设置（384 行）
   --------------------------------------------------------------------------
   这块是「导出的表喂给 FB 批量导入器之前」的最后一道加工。错了的表现：

     · 同一广告被导出成两行 → 导入后广告条数翻倍
     · 清掉对象 ID 后两个同名系列被 FB 合并成一个 → 广告跑到别人系列里
     · 广告名重复 → FB 报「数据不匹配」，整批导入失败
     · 高级设置只改了第一行 → 同一个广告组里一半广告还是旧值

   跑法：node tools/verify-engine-rename.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const files = ['00-ns.js', '50-media.js', '60-rename.js']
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

/* ============================================================ dedupeRows */

{
  const H = ['Campaign Name', 'Ad Name', 'Ad ID'];
  const a = ['C1', 'A1', '100'];
  const r = E.dedupeRows(H, [a, a.slice(), ['C1', 'A2', '200']]);
  eq('[1] 同 ID 同内容只留一行', r.rows.length, 2);
  eq('[1] 删掉一行', r.removed, 1);
  eq('[1] 留的是第一行', r.rows[0], a);
}

{
  const H = ['Campaign Name', 'Ad Name', 'Ad ID', 'Body'];
  /* 同 ID 但内容不同 = 真正的多语言头行 + 扩展行，不能删 */
  const r = E.dedupeRows(H, [
    ['C1', 'A1', '100', '正文一'],
    ['C1', 'A1', '100', '正文二'],
  ]);
  eq('[2] 同 ID 内容不同都留', r.rows.length, 2);
  eq('[2] 一行都不删', r.removed, 0);
}

{
  const H = ['Campaign Name', 'Ad Name', 'Ad ID'];
  /* Ad ID 空的行走「原样保留」，不参与去重 */
  const r = E.dedupeRows(H, [
    ['C1', 'A1', ''],
    ['C1', 'A1', ''],
  ]);
  eq('[3] 没 Ad ID 的行原样留着', r.rows.length, 2);
  eq('[3] 不算删除', r.removed, 0);
}

{
  eq('[4] 没有 Ad ID 列时原样返回', E.dedupeRows(['A', 'B'], [['x', 'y']]).rows.length, 1);
  eq('[4] 空表不炸', E.dedupeRows(['Ad ID'], []).removed, 0);
}

{
  /* 指纹只用来缩小候选集，碰撞后还有逐列确认：把两个不同内容塞进同一个桶也不该误删 */
  const H = ['Ad ID', 'X', 'Y'];
  const r = E.dedupeRows(H, [['1', 'ab', 'c'], ['1', 'a', 'bc']]);
  eq('[5] 字段边界不同不算重复（"ab"+"c" vs "a"+"bc"）', r.rows.length, 2);
}

/* ========================================================== ensurePathKey */

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID', 'Ad ID'];
  const r = E.ensurePathKey(H, [
    ['C1', 'S1', 'A1', '11', '22', '33'],
    ['C1', 'S1', 'A2', '11', '22', ''],
  ]);
  eq('[6] 多一列 Path Key', r.headers.length, 7);
  eq('[6] 列名固定', r.headers[6], 'FB Path Key');
  eq('[6] 用 ID 拼路径', r.rows[0][6], '11/22/33');
  eq('[6] 缺的 ID 留空位', r.rows[1][6], '11/22/');
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  const r = E.ensurePathKey(H, [
    ['C1', 'S1', 'A1'],
    ['C1', 'S1', 'A1'],
    ['C1', 'S1', 'A2'],
  ]);
  eq('[7] 没 ID 时用名字拼 + 序号', r.rows[0][3], 'C1/S1/A1#1');
  eq('[7] 同名第二行序号递增', r.rows[1][3], 'C1/S1/A1#2');
  eq('[7] 换个广告名重新计数', r.rows[2][3], 'C1/S1/A2#1');
}

{
  /* 已有这一列时覆盖，不重复加 */
  const H = ['Campaign Name', 'Ad Name', 'Ad ID', 'FB Path Key'];
  const r = E.ensurePathKey(H, [['C1', 'A1', '100', '旧值']]);
  eq('[8] 不重复加列', r.headers.length, 4);
  eq('[8] 覆盖旧值', r.rows[0][3], '//100');
}

{
  /* 行比表头短时补齐，避免写 Path Key 越界 */
  const H = ['Campaign Name', 'Ad Name', 'Ad ID'];
  const r = E.ensurePathKey(H, [['C1', 'A1']]);
  eq('[9] 短行补齐到表头长度', r.rows[0].length, 4);
  eq('[9] 补的是空串', r.rows[0][2], '');
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID', 'Ad ID', 'FB Path Key'];
  const rows = [
    ['C', 'S', 'A', '', '', '', 'cg:1/as:1/a:1'],
    ['C', 'S', 'A', '', '', '', 'cg:2/as:2/a:2'],
  ];
  const once = E.ensurePathKey(H, rows);
  const twice = E.ensurePathKey(once.headers, once.rows);
  eq('[R8] 清空ID后再次导出仍保留原始层级', once.rows.map((r) => r[6]), rows.map((r) => r[6]));
  eq('[R8] 路径键重复处理幂等', twice, once);
  eq('[R8] 不修改输入行', rows[0][6], 'cg:1/as:1/a:1');
  eq('[R8] 新生成路径键跳过后续已有键', E.ensurePathKey(H, [
    ['C', 'S', 'A', '', '', '', ''], ['C', 'S', 'A', '', '', '', 'C/S/A#1'],
  ]).rows.map((r) => r[6]), ['C/S/A#2', 'C/S/A#1']);
}

/* ==================================================== ensureUniqueAdNames */

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID'];
  /* 同名但 ID 不同的两个系列，清 ID 后会被 FB 合并 → 必须改名 */
  const r = E.ensureUniqueAdNames(H, [
    ['C1', 'S1', 'A1', '11', '22'],
    ['C1', 'S1', 'A2', '12', '23'],
  ]);
  eq('[10] 第二个系列加（2）', r.rows[1][0], 'C1（2）');
  eq('[10] 第一个不动', r.rows[0][0], 'C1');
  eq('[10] 记两条改名（系列 + 它的广告组路径）', r.renamed.filter((x) => x.level === 'campaign').length, 1);
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID'];
  /* 同一系列里同名不同 ID 的两个广告组 */
  const r = E.ensureUniqueAdNames(H, [
    ['C1', 'S1', 'A1', '11', '22'],
    ['C1', 'S1', 'A2', '11', '23'],
  ]);
  eq('[11] 第二个组加（2）', r.rows[1][1], 'S1（2）');
  eq('[11] 系列名不动', r.rows[1][0], 'C1');
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  /* 同一系列同一组里同名广告 → FB 报「数据不匹配」 */
  const r = E.ensureUniqueAdNames(H, [
    ['C1', 'S1', 'A1'],
    ['C1', 'S1', 'A1'],
    ['C1', 'S1', 'A1'],
  ]);
  eq('[12] 重复广告名依次加（2）（3）', r.rows.map((x) => x[2]), ['A1', 'A1（2）', 'A1（3）']);
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  /* 不同组里同名广告是合法的，不该改 */
  const r = E.ensureUniqueAdNames(H, [
    ['C1', 'S1', 'A1'],
    ['C1', 'S2', 'A1'],
  ]);
  eq('[13] 不同组同名广告不动', r.rows.map((x) => x[2]), ['A1', 'A1']);
  eq('[13] 没有改名记录', r.renamed.length, 0);
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  eq('[14] underscore 后缀', E.ensureUniqueAdNames(H, [['C1', 'S1', 'A1'], ['C1', 'S1', 'A1']], { suffix: 'underscore' }).rows[1][2], 'A1_2');
  eq('[14] dash 后缀', E.ensureUniqueAdNames(H, [['C1', 'S1', 'A1'], ['C1', 'S1', 'A1']], { suffix: 'dash' }).rows[1][2], 'A1-2');
  eq('[14] 默认 paren', E.ensureUniqueAdNames(H, [['C1', 'S1', 'A1'], ['C1', 'S1', 'A1']]).rows[1][2], 'A1（2）');
}

{
  eq('[15] 缺名字列时原样返回', E.ensureUniqueAdNames(['A'], [['x']]).rows.length, 1);
  eq('[15] 不改传进来的行', (() => {
    const rows = [['C1', 'S1', 'A1'], ['C1', 'S1', 'A1']];
    E.ensureUniqueAdNames(['Campaign Name', 'Ad Set Name', 'Ad Name'], rows);
    return rows[1][2];
  })(), 'A1');
}

/* ============================================================ applyAdvanced */

function advCase(headers, rows, adv) {
  return E.applyAdvanced(headers, rows, adv);
}

{
  const H = ['Use Accelerated Delivery'];
  const r = advCase(H, [['STANDARD'], ['STANDARD']], { delivery: 'ACCELERATED' });
  eq('[16] 整列都改', r.rows.map((x) => x[0]), ['ACCELERATED', 'ACCELERATED']);
  eq('[16] 记了改过哪列', r.changed, ['Use Accelerated Delivery']);
}

{
  /* 关键：整列同值才算「没必要改」。只看第一行会漏掉后面的旧值 */
  const H = ['Optimization Goal'];
  const r = advCase(H, [['CONVERSIONS'], ['LINK_CLICKS']], { optimizationGoal: 'CONVERSIONS' });
  eq('[17] 第一行恰好等于目标值也要改第二行', r.rows.map((x) => x[0]), ['CONVERSIONS', 'CONVERSIONS']);
  eq('[17] 确实记了改动', r.changed.length, 1);
}

{
  const H = ['Optimization Goal'];
  const r = advCase(H, [['CONVERSIONS'], ['CONVERSIONS']], { optimizationGoal: 'CONVERSIONS' });
  eq('[18] 整列已经是这个值就不记改动', r.changed.length, 0);
}

{
  const H = ['Bid Amount'];
  eq('[19] 数字归一（1.50 → 1.5）', advCase(H, [['']], { bidAmount: '1.50' }).rows[0][0], '1.5');
  eq('[19] 非数字不写', advCase(H, [['旧']], { bidAmount: 'abc' }).rows[0][0], '旧');
  eq('[19] 0 不写（0 是假值）', advCase(H, [['旧']], { bidAmount: 0 }).rows[0][0], '旧');
}

{
  const H = ['Age Min', 'Age Max'];
  eq('[20] 最小年龄夹到 13', advCase(H, [['', '']], { ageMin: '5' }).rows[0][0], '13');
  eq('[20] 最大年龄夹到 65', advCase(H, [['', '']], { ageMax: '99' }).rows[0][1], '65');
  eq('[20] 小数向下取整', advCase(H, [['', '']], { ageMin: '21.9' }).rows[0][0], '21');
}

{
  const H = ['Attribution Spec'];
  const r = advCase(H, [['']], { attributionClick: 7 });
  const spec = JSON.parse(r.rows[0][0]);
  eq('[21] 点击归因用给的天数', spec[0], { event_type: 'CLICK_THROUGH', window_days: 7 });
  eq('[21] 浏览归因恒为 1 天', spec[1], { event_type: 'VIEW_THROUGH', window_days: 1 });
  eq('[21] 参与观看归因恒为 1 天', spec[2], { event_type: 'ENGAGED_VIDEO_VIEW', window_days: 1 });
}

{
  const H = ['Facebook Positions', 'Instagram Positions', 'Audience Network Positions', 'Messenger Positions', 'Oculus Positions', 'WhatsApp Positions'];
  const row = ['feed', 'stream', 'classic', 'messenger', 'oculus', 'wa'];
  const r = advCase(H, [row.slice()], { placements: 'facebook' });
  eq('[22] 只做 facebook 时关掉其余五个', r.rows[0], ['feed', '', '', '', '', '']);
  const r2 = advCase(H, [row.slice()], { placements: 'facebook_instagram' });
  eq('[22] 只留 FB+IG 时关掉四个', r2.rows[0], ['feed', 'stream', '', '', '', '']);
}

{
  const H = ['Optimized Conversion Tracking Pixels', 'Conversion Tracking Pixels'];
  const r = advCase(H, [['123', '456']], { removePixel: true });
  eq('[23] 两个像素列都清空', r.rows[0], ['', '']);
}

{
  const H = ['Video ID', 'Image Hash', 'Video Thumbnail URL', 'Ad Name'];
  const r = advCase(H, [['v1', 'h1', 't1', 'A1']], { removeMedia: 'clear' });
  eq('[24] 素材列清空', [r.rows[0][0], r.rows[0][1], r.rows[0][2]], ['', '', '']);
  eq('[24] 非素材列不动', r.rows[0][3], 'A1');
}

{
  const H = ['Link', 'Display Link', 'Display Link Description', 'Call to Action Link', 'URL Tags', 'Ad Name'];
  const r = advCase(H, [['http://x', 'x.com', '描述', 'http://y', 'utm=1', 'A1']], { removeUrl: true });
  eq('[25] 链接全清', [r.rows[0][0], r.rows[0][1], r.rows[0][3], r.rows[0][4]], ['', '', '', '']);
  eq('[25] 描述文字保留', r.rows[0][2], '描述');
}

{
  const H = ['Call to Action Type', 'Call to Action', 'Ad Name'];
  const r = advCase(H, [['SHOP_NOW', '立即购买', 'A1']], { removeCta: true });
  eq('[26] 行动号召清空', [r.rows[0][0], r.rows[0][1]], ['', '']);
  eq('[26] 别的列不动', r.rows[0][2], 'A1');
}

{
  const H = ['Campaign Page ID', 'App Destination Page ID', 'Advertiser', 'Payer', 'Beneficiary', 'Ad Name'];
  const r = advCase(H, [['p1', 'p2', 'adv', 'pay', 'ben', 'A1']], { removePage: true, removeAdvertiser: true });
  eq('[27] 主页与广告主相关列清空', r.rows[0], ['', '', '', '', '', 'A1']);
}

{
  const H = ['Regional Regulated Categories'];
  /* set：空值填上，已有别的值追加，不覆盖 */
  const r = advCase(H, [[''], ['HOUSING'], ['HOUSING,VOLUNTARY_VERIFICATION']], { disclosure: 'set' });
  eq('[28] 空值填上', r.rows[0][0], 'VOLUNTARY_VERIFICATION');
  eq('[28] 已有值追加在后面', r.rows[1][0], 'HOUSING,VOLUNTARY_VERIFICATION');
  eq('[28] 已经有了就不重复加', r.rows[2][0], 'HOUSING,VOLUNTARY_VERIFICATION');
  eq('[28] 记了改动', r.changed, ['Regional Regulated Categories']);
}

{
  const H = ['Regional Regulated Categories'];
  eq('[29] clear 清空', advCase(H, [['HOUSING']], { disclosure: 'clear' }).rows[0][0], '');
  eq('[30] 列不存在时不炸', advCase(['X'], [['1']], { removePixel: true }).rows[0][0], '1');
}

{
  /* 不改传进来的二维数组 */
  const H = ['Age Min'];
  const rows = [['']];
  advCase(H, rows, { ageMin: '21' });
  eq('[31] 不改传进来的行', rows[0][0], '');
}

{
  /* 什么都没给时原样返回，changed 为空 */
  const H = ['Age Min'];
  const r = advCase(H, [['21']], {});
  eq('[32] 空设置不动任何列', r.rows[0][0], '21');
  eq('[32] changed 是空数组', r.changed, []);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 60-rename：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
