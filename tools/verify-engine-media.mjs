/* ============================================================================
   引擎 68-media.js —— 素材随机化（352 行）
   --------------------------------------------------------------------------
   这条链把表里的 Image Hash / Video ID 换成素材池里的另一张/另一段。
   判断依据是「语言位」：多语言广告的 Additional Image N Hash 与
   Additional Language N 一一对应，语言位空着的槽不换，固定语言那一版不换。

   错了的表现：
     · 换了 Image Hash 却没清掉 Image File Name / Image Crops → 旧封面配新图
     · 固定语言那一版的素材被换 → 用户锁定的语种配图变了
     · 语言位空着的槽也被换 → 多语言广告凭空多出一版
     · 相邻两条广告抽到同一张图 → 老大截图里那种「连着几条一样」
     · 池里只有视频、表里只有图片列时静默不动，用户以为功能坏了

   跑法：node tools/verify-engine-media.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const files = ['00-ns.js', '65-lang.js', '68-media.js']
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

const HEX = '0123456789abcdef0123456789abcdef';
const HEX2 = 'fedcba9876543210fedcba9876543210';
const HEX3 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEX4 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

/* ------------------------------------------------------- classifyToken */

{
  const c = (v) => {
    /* classifyToken 没导出，走 parseMediaPool 的单值路径间接测 */
    const p = E.parseMediaPool(v);
    if (p.images.length) return 'image';
    if (p.videos.length) return 'video';
    if (p.files.images.length) return 'imageFile';
    if (p.files.videos.length) return 'videoFile';
    return null;
  };
  eq('[1] 32 位 hex 是图片', c(HEX), 'image');
  eq('[1] 6 位以上纯数字是视频', c('123456'), 'video');
  eq('[1] mp4 文件名是视频文件', c('clip.mp4'), 'videoFile');
  eq('[1] jpg 文件名是图片文件', c('pic.JPG'), 'imageFile');
  eq('[1] 五位的数字不算视频', c('12345'), null);
  eq('[1] 随便一串字母认不出', c('abc'), null);
  eq('[1] 31 位 hex 不算', c(HEX.slice(1)), null);
}

/* -------------------------------------------------------- mediaColumns */

{
  const H = ['Ad Name', 'Image Hash', 'Image File Name', 'Video ID',
    'Additional Image 1 Hash', 'Additional Video 2 ID', 'Product 1 - Image Hash', 'Image Crops'];
  const cols = E.mediaColumns(H);
  eq('[2] 图片列', cols.images.map((c) => c.column),
    ['Image Hash', 'Additional Image 1 Hash', 'Product 1 - Image Hash']);
  eq('[2] 视频列', cols.videos.map((c) => c.column), ['Video ID', 'Additional Video 2 ID']);
  eq('[2] 文件名列单独归类', cols.names.map((c) => c.column), ['Image File Name']);
  eq('[2] 索引是对的', cols.images[0].index, 1);
  eq('[2] 没有素材列时全空', E.mediaColumns(['Ad Name']), { images: [], videos: [], names: [] });
  eq('[2] 空表头不炸', E.mediaColumns(null), { images: [], videos: [], names: [] });
}

/* ------------------------------------------------------- parseMediaPool */

{
  const p = E.parseMediaPool(`# 注释行
// 也当注释
${HEX}
123456, 654321; 777777
"pic.jpg"\tclip.mp4
v:888888
认不出的东西`);
  eq('[3] 图片一条', p.images, [HEX]);
  eq('[3] 视频三条（逗号/分号/tab 都认 + v: 前缀剥掉）', p.videos, ['123456', '654321', '777777', '888888']);
  eq('[3] 图片文件', p.files.images, ['pic.jpg']);
  eq('[3] 视频文件', p.files.videos, ['clip.mp4']);
  eq('[3] 认不出的进 unknown', p.unknown, ['认不出的东西']);
}

{
  eq('[4] 大小写去重', E.parseMediaPool(`${HEX}\n${HEX.toUpperCase()}`).images.length, 1);
  eq('[4] 空文本不炸', E.parseMediaPool('').images, []);
  eq('[4] null 不炸', E.parseMediaPool(null).images, []);
  eq('[4] BOM 被剥掉', E.parseMediaPool('\uFEFF' + HEX).images, [HEX]);
}

/* ------------------------------------------------------ mergeMediaPools */

{
  const a = E.parseMediaPool(`${HEX}\n123456`);
  const b = E.parseMediaPool(`${HEX}\n654321\npic.jpg`);
  const m = E.mergeMediaPools(a, b);
  eq('[5] 图片去重', m.images, [HEX]);
  eq('[5] 视频合并且去重', m.videos, ['123456', '654321']);
  eq('[5] 文件也带上', m.files.images, ['pic.jpg']);
  eq('[5] 传 null 不炸', E.mergeMediaPools(a, null).images, [HEX]);
}

/* ----------------------------------------------------- slotMediaColumns */

{
  eq('[6] slot 0 的五个素材列', E.slotMediaColumns(0),
    ['Image Hash', 'Image File Name', 'Image Crops', 'Video ID', 'Video Thumbnail URL']);
  eq('[6] slot 2 用带序号的列名', E.slotMediaColumns(2),
    ['Additional Image 2 Hash', 'Additional Image 2 File Name', 'Additional Video 2 ID', 'Additional Video 2 Thumbnail URL']);
}

/* -------------------------------------------------------- randomizeMedia */

function sheet(rowCount, extra) {
  const headers = ['Ad Name', 'Image Hash', 'Image File Name', 'Image Crops'];
  if (extra) headers.push(...extra.head);
  const rows = [];
  for (let r = 0; r < rowCount; r += 1) {
    const row = [`广告${r + 1}`, HEX, 'old.jpg', '{"100x100":[]}'];
    if (extra) row.push(...extra.tail(r));
    rows.push(row);
  }
  return { headers, rows };
}

{
  /* 没有素材列 */
  const r = E.randomizeMedia(['Ad Name'], [['A']], E.parseMediaPool(HEX), {});
  eq('[7] 没有素材列时不改', r.changed, 0);
  ok('[7] 给一句 info 解释', r.warnings.some((w) => w.level === 'info' && /没有 Image Hash/.test(w.message)));
}

{
  /* 空池 */
  const { headers, rows } = sheet(2);
  const r = E.randomizeMedia(headers, rows, E.parseMediaPool(''), {});
  eq('[8] 空池不改', r.changed, 0);
  ok('[8] 提示素材池是空的', r.warnings.some((w) => /素材池是空的/.test(w.message)));
}

{
  /* 池里只有视频、表里只有图片列 */
  const { headers, rows } = sheet(2);
  const pool = E.parseMediaPool('123456\n654321');
  const r = E.randomizeMedia(headers, rows, pool, {});
  eq('[9] 类型不匹配时一行都不换', r.changed, 0);
  ok('[9] 说清是类型不匹配', r.warnings.some((w) => /类型与表格不匹配/.test(w.message)));
}

{
  /* 正常换图：换 Hash、清掉文件名与裁剪 */
  const { headers, rows } = sheet(1);
  const pool = E.parseMediaPool([HEX2, HEX3, HEX4].join('\n'));
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'x' });
  eq('[10] 换了一行', r.changed, 1);
  ok('[10] Image Hash 换成池里的', [HEX2, HEX3, HEX4].indexOf(r.rows[0][1]) >= 0, r.rows[0][1]);
  eq('[10] 文件名被清空', r.rows[0][2], '');
  eq('[10] 裁剪信息被清空', r.rows[0][3], '');
  eq('[10] 行数不变', r.rows.length, 1);
  eq('[10] 记了改过第 0 行', r.rowsChanged, [0]);
}

{
  /* 确定性：同 seed 同结果 */
  const { headers, rows } = sheet(4);
  const pool = E.parseMediaPool([HEX2, HEX3, HEX4].join('\n'));
  const a = E.randomizeMedia(headers, rows, pool, { seed: 'fixed' });
  const b = E.randomizeMedia(headers, rows, pool, { seed: 'fixed' });
  eq('[11] 同 seed 结果一致', a.rows, b.rows);
}

{
  /* 跨行游标：相邻两条广告不该抽到同一张图 */
  const { headers, rows } = sheet(3);
  const pool = E.parseMediaPool([HEX2, HEX3, HEX4].join('\n'));
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'deal' });
  const vals = r.rows.map((row) => row[1]);
  eq('[12] 三行拿到三张不同的图', new Set(vals).size, 3);
  ok('[12] 没有重复使用池内素材的警告', !r.warnings.some((w) => /重复使用/.test(w.message)));
}

{
  /* 一条广告里有多个图片位、池里只有一张图 → 同一条广告内必然重复，要报出来。
     （跨行重复是正常的：池子小的时候几条广告共用一张图，不算池不足。） */
  const headers = ['Ad Name', 'Image Hash', 'Additional Image 1 Hash'];
  const rows = [['A', HEX, HEX2]];
  const pool = E.parseMediaPool(HEX3);
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'deal' });
  eq('[13] 两个图片位都变成池里那一张', [r.rows[0][1], r.rows[0][2]], [HEX3, HEX3]);
  ok('[13] 报「重复使用池内素材」', r.warnings.some((w) => /需要重复使用池内素材/.test(w.message)));

  /* 反过来：三条广告各一个图片位、池里三张 → 不报重复 */
  const s3 = sheet(3);
  const p3 = E.parseMediaPool([HEX2, HEX3, HEX4].join('\n'));
  const r3 = E.randomizeMedia(s3.headers, s3.rows, p3, { seed: 'deal' });
  ok('[13] 池子够时不报重复', !r3.warnings.some((w) => /重复使用/.test(w.message)));
}

{
  /* onlyEmpty：已有值不动，只补空白 */
  const headers = ['Ad Name', 'Image Hash'];
  const rows = [['A', HEX], ['B', '']];
  const pool = E.parseMediaPool(HEX2);
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'e', onlyEmpty: true });
  eq('[14] 已有素材的行不动', r.rows[0][1], HEX);
  eq('[14] 空白的行补上', r.rows[1][1], HEX2);
}

{
  /* 全部都有值、又勾着 onlyEmpty → 一条都没换，要说清原因 */
  const headers = ['Ad Name', 'Image Hash'];
  const rows = [['A', HEX], ['B', HEX2]];
  const r = E.randomizeMedia(headers, rows, E.parseMediaPool(HEX3), { seed: 'e', onlyEmpty: true });
  eq('[15] 一条都没换', r.changed, 0);
  ok('[15] 提示是「勾了只补空白」', r.warnings.some((w) => /只补空白/.test(w.message)));
}

{
  /* 固定语言那一版（skipSlots）的素材列不许动 */
  const headers = ['Ad Name', 'Default Language', 'Image Hash',
    'Additional Language 1', 'Additional Image 1 Hash'];
  const rows = [['A', 'English', HEX, 'French', HEX2]];
  const pool = E.parseMediaPool([HEX3, HEX4].join('\n'));
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'pin', skipSlots: [0] });
  eq('[16] 固定语言那一版的图没被换', r.rows[0][2], HEX);
  ok('[16] 另一版被换了', r.rows[0][4] !== HEX2, r.rows[0][4]);
}

{
  /* 语言位空着的槽不换：多语言第 2 版没启用，不该凭空多出素材 */
  const headers = ['Ad Name', 'Default Language', 'Image Hash',
    'Additional Language 1', 'Additional Image 1 Hash'];
  const rows = [['A', 'English', HEX, '', '']];
  const pool = E.parseMediaPool([HEX3, HEX4].join('\n'));
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'act' });
  eq('[17] 空语言位的素材位保持空白', r.rows[0][4], '');
}

{
  /* 不改传进来的二维数组 */
  const { headers, rows } = sheet(2);
  const snapshot = JSON.stringify(rows);
  E.randomizeMedia(headers, rows, E.parseMediaPool([HEX2, HEX3].join('\n')), { seed: 'x' });
  eq('[18] 不改传进来的行', JSON.stringify(rows), snapshot);
}

{
  /* 图片和视频同时存在时，各自往各自的池里抽 */
  const headers = ['Ad Name', 'Image Hash', 'Video ID'];
  const rows = [['A', HEX, '111111']];
  const pool = E.parseMediaPool([HEX2, '222222'].join('\n'));
  const r = E.randomizeMedia(headers, rows, pool, { seed: 'both' });
  eq('[19] 图片换成图片池里的', r.rows[0][1], HEX2);
  eq('[19] 视频换成视频池里的', r.rows[0][2], '222222');
  eq('[19] 两个位都算改过', r.perRow, 2);
}

{
  /* 表里既有图片列也有视频列、但池里只有图 → 视频位保留原值并单独报一句
     （如果表里只有视频列、池里只有图，那是「类型不匹配」，整轮不动，见 [9]） */
  const headers = ['Ad Name', 'Image Hash', 'Video ID'];
  const rows = [['A', HEX, '111111']];
  const r = E.randomizeMedia(headers, rows, E.parseMediaPool(HEX2), { seed: 'v' });
  eq('[20] 图片换了', r.rows[0][1], HEX2);
  eq('[20] 没有视频池时视频不动', r.rows[0][2], '111111');
  ok('[20] 报「缺少视频素材池」', r.warnings.some((w) => /缺少视频素材池/.test(w.message)));
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 68-media：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
