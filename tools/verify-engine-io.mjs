/* ============================================================================
   引擎 70-io.js —— 体检、合并、链接替换、素材映射、导出（437 行）
   --------------------------------------------------------------------------
   这是引擎的出口层：导入前的体检、多文件合并、链接批量替换、素材 ID 映射、
   分批、文件名、打包。错了的表现：

     · 体检把 5 万行缺名报成 5 万个问题对象 → 预览弹窗卡死
     · 链接替换把正文里的 URL 一起改了 → 文案被篡改
     · 合并两个表头不同的文件时列错位 → 数据整体串列
     · 素材映射做了子串替换 → 32 位 hash 的前 8 位正好出现在文案里就误伤
     · 文件名截断截在 emoji 中间 → 存不下来

   跑法：node tools/verify-engine-io.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const ORDER = ['00-ns.js', '10-codec.js', '20-parse.js', '30-repair.js', '40-xlsx.js',
  '50-media.js', '60-rename.js', '65-lang.js', '68-media.js', '70-io.js'];
const files = ORDER.map((f) => fs.readFileSync(path.join(NS, f), 'utf8'));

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

/* ===================================================== validateForImport */

{
  const issues = E.validateForImport(['Campaign Name'], [['C1']]);
  const cols = issues.filter((x) => x.level === 'error').map((x) => x.col);
  ok('[1] 缺 Ad Set Name 报错', cols.indexOf('Ad Set Name') >= 0, JSON.stringify(cols));
  ok('[1] 缺 Ad Name 报错', cols.indexOf('Ad Name') >= 0, JSON.stringify(cols));
  ok('[1] 缺 Campaign Name 不报（表里有）', cols.indexOf('Campaign Name') < 0);
  ok('[1] 提示里写明「必填」', issues.some((x) => /必填/.test(x.message)));
}

{
  const issues = E.validateForImport(['Campaign Name', 'Ad Set Name', 'Ad Name'], []);
  ok('[2] 没有数据行报错', issues.some((x) => x.level === 'error' && /没有可导出的广告行/.test(x.message)));
}

{
  /* 聚合：三行都缺广告名只报一条，count 记 3，row 记第一条的行号 */
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  const rows = [['C1', 'S1', ''], ['C2', 'S2', ''], ['C3', 'S3', '']];
  const issues = E.validateForImport(H, rows);
  const hit = issues.filter((x) => /广告名称为空/.test(x.message));
  eq('[3] 聚合后只有一条', hit.length, 1);
  eq('[3] count 记了 3 行', hit[0].count, 3);
  eq('[3] row 是第一条的行号（从 1 开始）', hit[0].row, 1);
  eq('[3] col 记了列名', hit[0].col, 'Ad Name');
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Optimization Goal', 'Bid Amount', 'Attribution Spec'];
  const rows = [
    ['C1', 'S1', 'A1', 'NOT_A_GOAL', 'abc', '{bad'],
    ['C2', 'S2', 'A2', 'LINK_CLICKS', '1.5', '[{"event_type":"CLICK_THROUGH","window_days":7}]'],
  ];
  const issues = E.validateForImport(H, rows);
  ok('[4] 非法成效目标给 warn', issues.some((x) => x.level === 'warn' && /不在常见枚举中/.test(x.message)));
  ok('[4] 非数字 Bid 给 warn', issues.some((x) => /不是数字/.test(x.message)));
  ok('[4] 坏 JSON 给 warn', issues.some((x) => /不是有效 JSON/.test(x.message)));
  eq('[4] 合法的那行不报', issues.filter((x) => x.row === 2).length, 0);
}

{
  /* 游戏类 CTA 配普通落地页 */
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Call to Action', 'Link'];
  const bad = E.validateForImport(H, [['C1', 'S1', 'A1', 'PLAY_GAME', 'https://example.com/x']]);
  ok('[5] 游戏类 CTA + 普通站要提醒', bad.some((x) => /可能自动降级/.test(x.message)));
  const good = E.validateForImport(H, [['C1', 'S1', 'A1', 'PLAY_GAME', 'https://play.google.com/store/apps/details?id=x']]);
  ok('[5] 游戏类 CTA + 应用商店不提醒', !good.some((x) => /可能自动降级/.test(x.message)));
  const learn = E.validateForImport(H, [['C1', 'S1', 'A1', 'LEARN_MORE', 'https://example.com/x']]);
  ok('[5] 非游戏类 CTA 不提醒', !learn.some((x) => /可能自动降级/.test(x.message)));
}

{
  /* 有文件名没 hash */
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Image Hash', 'Image File Name'];
  const issues = E.validateForImport(H, [
    ['C1', 'S1', 'A1', '', 'pic.jpg'],
    ['C2', 'S2', 'A2', HEX, 'ok.jpg'],
  ]);
  ok('[6] 有文件名没 hash 要提醒', issues.some((x) => /只有 Image File Name 没有 Image Hash/.test(x.message)));
  ok('[6] 提示里带行数', issues.some((x) => /^1 行只有/.test(x.message)));
}

{
  /* 目录引用 */
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Product Set ID'];
  const issues = E.validateForImport(H, [['C1', 'S1', 'A1', '999']]);
  ok('[7] 目录引用列有值要提醒', issues.some((x) => /目录引用列有值/.test(x.message)));
  const clean = E.validateForImport(H, [['C1', 'S1', 'A1', '']]);
  ok('[7] 全空时不提醒', !clean.some((x) => /目录引用列有值/.test(x.message)));
}

{
  /* 素材引用 */
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Image Hash'];
  const issues = E.validateForImport(H, [['C1', 'S1', 'A1', HEX]]);
  ok('[8] 带素材引用要提醒', issues.some((x) => /带素材引用/.test(x.message)));
  ok('[8] 提示里点名了列', issues.some((x) => /Image Hash/.test(x.message)));
}

/* ============================================================ mergeFiles */

{
  const r = E.mergeFiles(
    [['A', 'B', 'C'], ['C', 'A', 'B']],
    [[['a1', 'b1', 'c1']], [['c2', 'a2', 'b2']]]
  );
  eq('[9] 以第一个文件的表头为准', r.headers, ['A', 'B', 'C']);
  eq('[9] 第二个文件按列名对齐', r.rows[1], ['a2', 'b2', 'c2']);
  eq('[9] 文件数是 2', r.files, 2);
  eq('[9] 没有丢弃列', r.skippedColumns, 0);
}

{
  const r = E.mergeFiles(
    [['A', 'B'], ['A', 'B', 'X']],
    [[['a1', 'b1']], [['a2', 'b2', 'x2']]]
  );
  eq('[10] 第二个文件多出来的列被丢掉', r.rows[1], ['a2', 'b2']);
  eq('[10] 记了一列丢弃', r.skippedColumns, 1);
}

{
  const r = E.mergeFiles([['A', 'B', 'C']], [[['a', 'b']]]);
  eq('[11] 行比表头短时补空串', r.rows[0], ['a', 'b', '']);
}

{
  eq('[12] 没有文件时返回空结构', E.mergeFiles([], []), { headers: [], rows: [], files: 0, skippedColumns: 0 });
}

{
  /* 重名列取首个（与 indexOf 的行为一致） */
  const r = E.mergeFiles([['A', 'A', 'B'], ['A', 'B']], [[['1', '2', '3']], [['x', 'y']]]);
  eq('[13] 第二个文件的 A 落到基准的第一个 A', r.rows[1], ['x', '', 'y']);
}

/* =========================================================== replaceLinks */

const LINK_H = ['Ad Name', 'Body', 'Link', 'Display Link', 'Additional Link 1',
  'Call to Action Link', 'URL Tags', 'Mobile App Deep Link'];

{
  const rows = [['A', '正文里有 https://old.com/x', 'https://old.com/1', 'old.com',
    'https://old.com/2', 'https://old.com/3', 'utm_source=old', 'https://old.com/4']];
  const r = E.replaceLinks(LINK_H, rows, [{ from: 'old.com', to: 'new.com' }]);
  eq('[14] 认出的链接列', r.linkColumns,
    ['Link', 'Display Link', 'Additional Link 1', 'Call to Action Link', 'Mobile App Deep Link']);
  eq('[14] Link 换掉', r.rows[0][2], 'https://new.com/1');
  eq('[14] Display Link 换掉', r.rows[0][3], 'new.com');
  eq('[14] Additional Link 也换', r.rows[0][4], 'https://new.com/2');
  eq('[14] CTA Link 也换', r.rows[0][5], 'https://new.com/3');
  eq('[14] Deep Link 也换', r.rows[0][7], 'https://new.com/4');
}

{
  /* 正文和 URL Tags 不许动 */
  const rows = [['A', '正文里有 https://old.com/x', 'https://old.com/1', 'old.com',
    '', '', 'utm_source=old.com', '']];
  const r = E.replaceLinks(LINK_H, rows, [{ from: 'old.com', to: 'new.com' }]);
  eq('[15] 正文里的 URL 不动', r.rows[0][1], '正文里有 https://old.com/x');
  eq('[15] URL Tags 不动', r.rows[0][6], 'utm_source=old.com');
}

{
  /* 表里没有链接列时退回全表扫 */
  const r = E.replaceLinks(['Ad Name', 'Note'], [['A', 'old.com 在这里']], [{ from: 'old.com', to: 'new.com' }]);
  eq('[16] 没有链接列时全表扫', r.rows[0][1], 'new.com 在这里');
  eq('[16] noLinkColumns 为真', r.noLinkColumns, true);
}

{
  /* anyColumn 强制全表 */
  const r = E.replaceLinks(['Name', 'Link'], [['old.com', 'https://old.com']],
    [{ from: 'old.com', to: 'new.com' }], { anyColumn: true });
  eq('[17] anyColumn 时名字列也改', r.rows[0][0], 'new.com');
}

{
  /* from 为空或 from==to 的配对被过滤 */
  const r = E.replaceLinks(['Link'], [['https://a.com']], [
    { from: '', to: 'x' },
    { from: 'a.com', to: 'a.com' },
  ]);
  eq('[18] 没有有效配对时一行不改', r.rows[0][0], 'https://a.com');
  eq('[18] replaced 是 0', r.replaced, 0);
}

{
  /* 计数与改过哪些列 */
  const r = E.replaceLinks(['Link'], [['https://a.com/1'], ['https://a.com/2'], ['https://b.com']],
    [{ from: 'a.com', to: 'c.com' }]);
  eq('[19] 两行被改', r.replaced, 2);
  eq('[19] changed 记列名', r.changed, ['Link']);
}

{
  /* 不改传进来的行 */
  const rows = [['https://a.com']];
  E.replaceLinks(['Link'], rows, [{ from: 'a.com', to: 'b.com' }]);
  eq('[20] 不改传进来的行', rows[0][0], 'https://a.com');
}

/* =========================================================== collectLinks */

{
  const rows = [
    ['A', '正文 https://x.com', 'https://a.com/1', 'a.com', '', '', 'utm=1', ''],
    ['B', '', 'https://a.com/1', 'b.com', '', '', '', ''],
  ];
  const list = E.collectLinks(LINK_H, rows);
  eq('[21] 去重后三条（a.com/1 出现两次）', list.map((x) => x.url),
    ['https://a.com/1', 'a.com', 'b.com']);
  eq('[21] count 记出现次数', list[0].count, 2);
  eq('[21] 带列名', list[0].column, 'Link');
}

{
  eq('[22] 正文里的 URL 不进候选', E.collectLinks(['Ad Name', 'Body'], [['A', 'https://x.com']]), []);
  eq('[22] 没有链接列给空数组', E.collectLinks(['X'], [['1']]), []);
}

{
  const rows = [['1'], ['2'], ['3']];
  eq('[23] limit 截断', E.collectLinks(['Link'], rows.map((r, i) => [`https://l${i}.com`]), 2).length, 2);
}

{
  /* 超过 500 字符的不收（下拉里放不下，也不是正常链接） */
  const long = 'https://x.com/' + 'a'.repeat(600);
  eq('[24] 超长链接不收', E.collectLinks(['Link'], [[long]]), []);
}

/* ======================================================== replaceMediaIds */

{
  const H = ['Ad Name', 'Image Hash', 'Video ID'];
  const rows = [['A', HEX, '111111'], ['B', '', '222222']];
  const r = E.replaceMediaIds(H, rows, [{ from: HEX, to: 'ffffffffffffffffffffffffffffffff' }]);
  eq('[25] 整格命中就换', r.rows[0][1], 'ffffffffffffffffffffffffffffffff');
  eq('[25] 记了 replaced', r.replaced, 1);
  eq('[25] 记了改过哪列', r.changed, ['Image Hash']);
}

{
  /* 逗号分隔的多素材逐段精确匹配 */
  const H = ['Image Hash'];
  const r = E.replaceMediaIds(H, [[`${HEX},bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`]],
    [{ from: HEX, to: HEX2() }]);
  eq('[26] 只换命中的那一段', r.rows[0][0], `${HEX2()},bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`);
}

{
  /* 不做子串替换：hash 的前 8 位出现在文案里不该被改 */
  const H = ['Ad Name', 'Image Hash'];
  const r = E.replaceMediaIds(H, [['看看 ' + HEX.slice(0, 8) + ' 这个', '']],
    [{ from: HEX, to: 'ffffffffffffffffffffffffffffffff' }]);
  eq('[27] 文案里的片段不动', r.rows[0][0], '看看 ' + HEX.slice(0, 8) + ' 这个');
}

{
  /* misses：映射表里有、数据里一次都没命中 */
  const H = ['Image Hash'];
  const r = E.replaceMediaIds(H, [[HEX]], [
    { from: HEX, to: HEX2() },
    { from: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', to: HEX2() },
  ]);
  eq('[28] 没命中的记进 misses', r.misses, ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb']);
}

/* 账户级引用列也归 replaceMediaIds 管（跨户搬广告时主页 / 像素 / 转化事件 / IG 账号都得换） */
{
  eq('[29] 主页对象列认得出', E.__.isRefColumn('Link Object ID'), true);
  eq('[29] 像素列认得出', E.__.isRefColumn('Conversion Tracking Pixels'), true);
  eq('[29] 优化事件列认得出', E.__.isRefColumn('Optimized Event'), true);
  eq('[29] IG 账号列认得出', E.__.isRefColumn('Instagram Account ID (New)'), true);
  eq('[29] 前后带空格也认', E.__.isRefColumn('  Link Object ID  '), true);
  eq('[29] 大小写不敏感', E.__.isRefColumn('link object id'), true);
  eq('[29] 素材列不算引用列', E.__.isRefColumn('Image Hash'), false);
  eq('[29] 广告名不算引用列', E.__.isRefColumn('Ad Name'), false);
  eq('[29] 空列名不认', E.__.isRefColumn(''), false);
  eq('[29] 空值不认', E.__.isRefColumn(null), false);

  const H = ['Ad Name', 'Link Object ID', 'Conversion Tracking Pixels', 'Optimized Event'];
  const rows = [['A', 'o:1900000000000040', 'tp:200000000000006', 'PURCHASE']];
  const r = E.replaceMediaIds(H, rows, [
    { from: 'o:1900000000000040', to: 'o:1111111111111111' },
    { from: 'tp:200000000000006', to: 'tp:222222222222222' },
    { from: 'PURCHASE', to: 'ADD_TO_CART' },
  ]);
  eq('[29] 主页对象 ID 换掉了', r.rows[0][1], 'o:1111111111111111');
  eq('[29] 像素 ID 换掉了', r.rows[0][2], 'tp:222222222222222');
  eq('[29] 优化事件换掉了', r.rows[0][3], 'ADD_TO_CART');
  eq('[29] 三列都记进 changed', r.changed,
    ['Link Object ID', 'Conversion Tracking Pixels', 'Optimized Event']);
  eq('[29] 一个都没漏', r.misses, []);
}

{
  /* 同一份映射表同时管素材列和引用列 */
  const H = ['Image Hash', 'Link Object ID'];
  const r = E.replaceMediaIds(H, [[HEX, 'o:1900000000000040']], [
    { from: HEX, to: HEX2() },
    { from: 'o:1900000000000040', to: 'o:1111111111111111' },
  ]);
  eq('[30] 素材与引用一次换完', r.rows[0], [HEX2(), 'o:1111111111111111']);
  eq('[30] replaced 数是命中的键数', r.replaced, 2);
}

{
  /* 引用列里的多值（受众这类可能逗号分隔）逐段换 */
  const H = ['Custom Audiences'];
  const r = E.replaceMediaIds(H, [['600001,600002']], [{ from: '600001', to: '700001' }]);
  eq('[30] 受众列表只换命中的那段', r.rows[0][0], '700001,600002');
}

function HEX2() { return 'fedcba9876543210fedcba9876543210'; }

/* ========================================================= safeFileName */

{
  eq('[29] 非法字符换成下划线', E.safeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  eq('[29] 前后空白去掉', E.safeFileName('  名字  '), '名字');
  eq('[29] 空值给兜底名（不能落成空文件名）', E.safeFileName(null), 'batch');
  const long = E.safeFileName('x'.repeat(200), 40);
  ok('[29] 按 maxLen 截断', long.length <= 40, `实际 ${long.length}`);
}

{
  /* 截断不能切在代理对中间（emoji 会变成半个字符，存盘报错） */
  const emoji = '😀'.repeat(30);
  const cut = E.safeFileName(emoji, 10);
  const last = cut.charCodeAt(cut.length - 1);
  ok('[30] 不在代理对中间截断', !(last >= 0xD800 && last <= 0xDBFF), `末位码点 ${last.toString(16)}`);
}

/* ================================================== countDuplicateAdNames */

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  const r = E.countDuplicateAdNames(H, [
    ['C1', 'S1', 'A1'],
    ['C1', 'S1', 'A1'],
    ['C1', 'S1', 'A2'],
    ['C2', 'S1', 'A1'],
  ]);
  eq('[31] 一组重复广告名', r.groups, 1);
  eq('[31] 重复的广告数', r.ads, 1);
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  const r = E.countDuplicateAdNames(H, [['C1', 'S1', 'A1'], ['C2', 'S2', 'A1']]);
  eq('[32] 不同组同名不算重复', r.groups, 0);
}

/* ============================================================== batchRows */

{
  const H = ['Campaign Name', 'Ad Name'];
  const rows = [['C1', 'A1'], ['C1', 'A2'], ['C2', 'A3']];
  const r = E.batchRows(H, rows, 'campaign', 10);
  eq('[33] 按系列分批成两组', r.batches.length, 2);
  eq('[33] 第一组两行', r.batches[0].rows.length, 2);
  eq('[33] 第二组一行', r.batches[1].rows.length, 1);
  eq('[33] 组名就是系列名', r.batches.map((b) => b.name), ['C1', 'C2']);
  eq('[33] total 是总行数', r.total, 3);
  ok('[33] reason 说清了按什么分批', /按系列分批/.test(r.reason));
}

{
  const H = ['Ad Name'];
  const rows = Array.from({ length: 5 }, (_, i) => ['A' + i]);
  const r = E.batchRows(H, rows, 'size', 2);
  eq('[34] 按条数分批成三批', r.batches.length, 3);
  eq('[34] 最后一批是 1 条', r.batches[2].rows.length, 1);
  ok('[34] reason 带每批条数', /每 2 条一批/.test(r.reason));
}

{
  /* 认不出的 mode 原样一批 */
  const r = E.batchRows(['Ad Name'], [['A']], 'whatever', 2);
  eq('[35] 认不出的模式返回单批', r.batches.length, 1);
  eq('[35] 批名是 all', r.batches[0].name, 'all');
}

{
  /* 目录广告：同一广告组内 Product Set ID 统一成第一个非空值 */
  const H = ['Campaign Name', 'Ad Set Name', 'Product Set ID'];
  const r = E.normalizeProductSet(H, [
    ['C1', 'S1', ''],
    ['C1', 'S1', '999'],
    ['C1', 'S1', '888'],
    ['C1', 'S2', '777'],
  ]);
  eq('[36] 同组统一成第一个非空值', r.rows.map((x) => x[2]), ['999', '999', '999', '777']);
  eq('[36] 记了改过哪列', r.changed, ['Product Set ID']);

  const none = E.normalizeProductSet(['Ad Name'], [['A']]);
  eq('[36] 没有该列时原样返回', none.rows, [['A']]);
  eq('[36] 也不记改动', none.changed, []);
}

{
  const H = ['Campaign Name', 'Ad Set Name', 'Campaign ID', 'Ad Set ID', 'Product Set ID', 'FB Path Key'];
  const rows = [
    ['C', 'S', 'c1', 's1', 'p1', 'c1/s1/a1'],
    ['C', 'S', 'c2', 's2', 'p2', 'c2/s2/a2'],
    ['C', 'S', 'c1', 's1', 'p3', 'c1/s1/a3'],
  ];
  eq('[R8] 同名不同ID的组不串产品集', E.normalizeProductSet(H, rows).rows.map((r) => r[4]), ['p1', 'p2', 'p1']);
  const cleaned = rows.map((r) => { const out = r.slice(); out[2] = ''; out[3] = ''; return out; });
  eq('[R8] ID已清时用原路径键隔离组', E.normalizeProductSet(H, cleaned).rows.map((r) => r[4]), ['p1', 'p2', 'p1']);
  eq('[R8] 归一不修改输入', rows[2][4], 'p3');
}

/* ============================================================== 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 70-io：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
