/**
 * 导出逻辑专项验证（纯 node，不启浏览器）
 *
 * 覆盖 engine-baseline 这种"整条流水线指纹"测不到的边界：
 *   1. dedupeRows：整行指纹去重不能误删「同 ID 不同内容」的行
 *   2. parseAuto：健康文件不再被容错解析覆盖（method 必须仍是 strict）
 *   3. replaceMediaIds：目标 ID 里带 $& / $1 时按字面写入
 *   4. validateForImport：同一句话聚合计数，不再按行刷对象
 *   5. safeFileName：截断不切开代理对；非法字符替换后可能撞名（调用方必须补序号）
 *   6. analyze：Campaign ID 为 __proto__ 时不丢系列；组查找走索引
 *   7. 大文件不再做无意义的二次全量解析（耗时护栏）
 *
 * 用法：node tools/verify-export-logic.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DIR = join(ROOT, '01', 'lib', 'engine');

async function loadEngine() {
  const parts = readFileSync(join(DIR, 'index.txt'), 'utf8')
    .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  for (const p of parts) await import('file://' + join(DIR, p).replace(/\\/g, '/'));
  return globalThis.FBAdCleaner;
}

let fails = 0;
function check(name, cond, detail) {
  if (cond) console.log('  ✓ ' + name);
  else { fails++; console.log('  ✗ ' + name + (detail ? '  ← ' + detail : '')); }
}

const E = await loadEngine();
if (!E) { console.error('engine 未加载'); process.exit(1); }

/* ---------------- 1. dedupeRows ---------------- */
console.log('\n[1] 行级去重（整行指纹）');
{
  const H = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name', 'Body'];
  const base = ['c1', '系列A', 's1', '组1', 'a1', '广告1', '正文'];
  const rows = [
    base.slice(),
    base.slice(),                                   // 完全重复 → 删
    ['c1', '系列A', 's1', '组1', 'a1', '广告1', '另一个正文'],  // 同 ID 不同内容 → 留
    ['c1', '系列A', 's1', '组1', '', '无ID广告', ''],           // 无 ID → 不参与去重
    ['c1', '系列A', 's1', '组1', '', '无ID广告', ''],
    ['c1', '系列A', 's1', '组1', 'a2', '广告2', 'ab'],
  ];
  const r = E.dedupeRows(H, rows);
  check('完全重复行被删掉 1 行', r.removed === 1, 'removed=' + r.removed);
  check('剩 5 行', r.rows.length === 5, String(r.rows.length));
  check('同 ID 不同内容保留', r.rows.filter((x) => x[6] === '另一个正文').length === 1);
  check('无 ID 的重复行不受影响', r.rows.filter((x) => !String(x[4]).trim()).length === 2);

  // 字段分隔符必须参与指纹：['ab','c'] 不能和 ['a','bc'] 撞
  const H2 = ['Ad ID', 'X', 'Y'];
  const r2 = E.dedupeRows(H2, [['a9', 'ab', 'c'], ['a9', 'a', 'bc']]);
  check('跨字段拼接不会误判为重复', r2.removed === 0, 'removed=' + r2.removed);

  // 规模：4000 行 × 120 列，去重路径不能退化
  const H3 = ['Ad ID'].concat(Array.from({ length: 119 }, (_, i) => 'C' + i));
  const big = [];
  for (let i = 0; i < 2000; i++) {
    const row = ['id' + (i % 1500)];
    for (let c = 0; c < 119; c++) row.push('v' + i + '_' + c);
    big.push(row);
  }
  big.push(big[0].slice(), big[1].slice());
  const t0 = Date.now();
  const r3 = E.dedupeRows(H3, big);
  const ms = Date.now() - t0;
  check('2002 行 × 120 列去重结果正确', r3.removed === 2, 'removed=' + r3.removed);
  check('2002 行去重耗时 < 1500ms', ms < 1500, ms + 'ms');
}

/* ---------------- 2. parseAuto 不再被容错解析覆盖 ---------------- */
console.log('\n[2] parseAuto：健康文件只解析一次');
{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Ad ID'];
  const lines = [H.join(',')];
  for (let i = 0; i < 5; i++) lines.push(['系列', '组', '广告' + i, 'a' + i].join(','));
  const pa = E.parseAuto(lines.join('\n'), ',');
  check('健康文件用严格解析', pa.method === 'strict', pa.method);
  check('行数不多不少', pa.rows.length === 5, String(pa.rows.length));
  check('健康文件不报结构问题', !pa.warnings.some((w) => /未闭合引号|结构异常/.test(w)), JSON.stringify(pa.warnings));

  // 未闭合引号 → 必须回落到容错解析
  const broken = H.join(',') + '\n系列,组,"广告A,1,2,3\n';
  const pb = E.parseAuto(broken, ',');
  check('未闭合引号会被发现', pb.warnings.some((w) => /未闭合引号/.test(w)), JSON.stringify(pb.warnings));

  /* 关键回归：正文里带换行的合法文件，容错解析会按行切开，把 1 条广告变成 2 条伪记录。
     旧逻辑用 warnings.length 当开关 —— 而这份文件本身就会产生「表头只有 2 列」这条
     正常提示，于是容错结果被判为"更多行"从而覆盖严格结果。实测旧代码输出：
       method=lenient rows=2 → ["广告一","\"第一段"] + ["第二段\""]（后者只有 1 个字段，
       导入必报表头不匹配）。修复后 method=strict rows=1，正文原样保留换行。 */
  const Hm = ['Ad Name', 'Body'];
  const multi = Hm.join(',') + '\n广告一,"第一段\n第二段"\n';
  const pm = E.parseAuto(multi, ',');
  check('多行正文仍按严格解析', pm.method === 'strict', pm.method);
  check('多行正文只算 1 条记录', pm.rows.length === 1, String(pm.rows.length));
  check('多行正文完整保留换行', pm.rows[0] && /\n/.test(pm.rows[0][1] || ''), JSON.stringify(pm.rows[0]));
  check('非结构性问题仍有提示（表头列数）', pm.warnings.length > 0, JSON.stringify(pm.warnings));
}

/* ---------------- 3. 素材映射的 $ 字面替换 ---------------- */
console.log('\n[3] replaceMediaIds');
{
  const H = ['Ad Name', 'Image Hash', 'Video ID'];
  const rows = [['广告1', 'OLD1', 'OLD2'], ['广告2', 'OLD1', '']];
  const r = E.replaceMediaIds(H, rows, [{ from: 'OLD1', to: '$&_new' }, { from: 'OLD2', to: 'X$1Y' }]);
  check('$& 按字面写入，不被当成“整个匹配”', r.rows[0][1] === '$&_new', JSON.stringify(r.rows[0][1]));
  check('$1 按字面写入', r.rows[0][2] === 'X$1Y', JSON.stringify(r.rows[0][2]));
  check('两行都被替换', r.rows[1][1] === '$&_new', JSON.stringify(r.rows[1][1]));
  check('命中统计为 2 个源 ID', r.replaced === 2, String(r.replaced));
  check('没有 miss', r.misses.length === 0, JSON.stringify(r.misses));

  const miss = E.replaceMediaIds(H, [['广告', 'NOPE', '']], [{ from: 'WANT', to: 'NEW' }]);
  check('没命中的源 ID 进 misses', miss.misses[0] === 'WANT', JSON.stringify(miss.misses));
}

/* ---------------- 4. 导入自检聚合 ---------------- */
console.log('\n[4] validateForImport 聚合');
{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Bid Amount'];
  const rows = [];
  for (let i = 0; i < 500; i++) rows.push(['系列', '组', '', 'abc']);
  const issues = E.validateForImport(H, rows);
  const nameIssue = issues.filter((i) => i.col === 'Ad Name');
  const bidIssue = issues.filter((i) => i.col === 'Bid Amount');
  check('500 行空广告名只产出 1 条问题', nameIssue.length === 1, String(nameIssue.length));
  check('数量记在 count 上', nameIssue[0] && nameIssue[0].count === 500, JSON.stringify(nameIssue[0]));
  check('保留了首条行号', nameIssue[0] && nameIssue[0].row === 1, JSON.stringify(nameIssue[0] && nameIssue[0].row));
  check('Bid 也聚合为 1 条', bidIssue.length === 1 && bidIssue[0].count === 500, JSON.stringify(bidIssue[0]));

  const many = E.validateForImport(H, [['系列', '组', '广告', '1']]);
  check('健康行不报错', many.filter((i) => i.level === 'error').length === 0, JSON.stringify(many));
}

/* ---------------- 5. safeFileName ---------------- */
console.log('\n[5] safeFileName');
{
  check('非法字符替换', E.safeFileName('a/b:c*?"<>|') === 'a_b_c______', JSON.stringify(E.safeFileName('a/b:c*?"<>|')));
  check('空名字兜底', E.safeFileName('   ') === 'batch');
  const emoji = E.safeFileName('😀'.repeat(30), 5);
  const last = emoji.charCodeAt(emoji.length - 1);
  check('截断不切开代理对', !(last >= 0xd800 && last <= 0xdbff), 'len=' + emoji.length);
  check('两个系列清洗后确实会撞名（所以导出必须补序号）',
    E.safeFileName('A/B') === E.safeFileName('A:B'), E.safeFileName('A/B'));
}

/* ---------------- 6. analyze ---------------- */
console.log('\n[6] analyze 广告树');
{
  const H = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name', 'Campaign Status', 'Ad Status'];
  const rows = [
    ['__proto__', '系列P', 's1', '组1', 'a1', '广告1', 'ACTIVE', 'ACTIVE'],
    ['__proto__', '系列P', 's1', '组1', 'a2', '广告2', 'ACTIVE', 'PAUSED'],
    ['c2', '系列Q', 's2', '组2', 'a3', '广告3', 'PAUSED', 'ACTIVE'],
  ];
  const t = E.analyze({ headers: H, rows });
  check('__proto__ 当 ID 也不丢系列', t.campaigns.length === 2, String(t.campaigns.length));
  check('组挂到正确的系列下', t.campaigns[0].adSets.length === 1 && t.campaigns[1].adSets.length === 1,
    JSON.stringify(t.campaigns.map((c) => c.adSets.length)));
  check('广告状态取到', t.campaigns[0].adSets[0].ads[1].status === 'PAUSED', t.campaigns[0].adSets[0].ads[1].status);
  check('缺列时给空串而不是 undefined', E.analyze({ headers: ['Campaign Name'], rows: [['只有系列名']] })
    .campaigns[0].adSets[0].ads[0].status === '');

  // 规模：5000 行、单系列 300 个组（原实现是每行线性扫 300 次）
  const H2 = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name'];
  const big = [];
  for (let i = 0; i < 5000; i++) big.push(['c1', '系列', 's' + (i % 300), '组' + (i % 300), 'a' + i, '广告' + i]);
  const t0 = Date.now();
  const t2 = E.analyze({ headers: H2, rows: big });
  const ms = Date.now() - t0;
  check('5000 行 / 300 组树结构正确', t2.campaigns.length === 1 && t2.campaigns[0].adSets.length === 300,
    JSON.stringify([t2.campaigns.length, t2.campaigns[0].adSets.length]));
  check('5000 行建树 < 500ms', ms < 500, ms + 'ms');
}

/* ---------------- 7. 大文件不再二次全量解析 ---------------- */
console.log('\n[7] 大文件解析护栏');
{
  const H = Array.from({ length: 60 }, (_, i) => 'Col' + i);
  H[0] = 'Campaign Name'; H[1] = 'Ad Set Name'; H[2] = 'Ad Name';
  H[3] = 'Image Hash'; H[4] = 'Video ID'; H[5] = 'Ad ID';
  const lines = [H.join(',')];
  for (let i = 0; i < 20000; i++) {
    const row = H.map((_, c) => 'v' + c);
    row[0] = '系列'; row[1] = '组'; row[2] = '广告' + i;
    row[3] = 'h' + i; row[4] = 'vid' + i; row[5] = 'a' + i;
    lines.push(row.join(','));
  }
  const text = lines.join('\n');
  const t0 = Date.now();
  const pa = E.parseAuto(text, ',');
  const ms = Date.now() - t0;
  check('2 万行 × 60 列仍走严格解析', pa.method === 'strict', pa.method);
  check('2 万行全部保留', pa.rows.length === 20000, String(pa.rows.length));
  check('2 万行解析 < 4000ms', ms < 4000, ms + 'ms');
}

/* ---------------- 8. 多语言语言位随机化 ---------------- */
console.log('\n[8] 多语言语言位随机化');
{
  const H = ['Ad ID', 'Ad Name'];
  H.push('Default Language');
  for (let i = 1; i <= 9; i++) H.push('Additional Language ' + i);
  H.push('Title');
  for (let i = 1; i <= 9; i++) H.push('Additional Title ' + i);
  H.push('Body');
  for (let i = 1; i <= 9; i++) H.push('Additional Body ' + i);

  const LANGS = ['English', 'French', 'German', 'Spanish', 'Italian', 'Portuguese',
    'Dutch', 'Polish', 'Swedish', 'Danish'];

  function mkRow(id, langs, title = '同一份文案', body = '同一个正文') {
    const r = new Array(H.length).fill('');
    r[0] = id;
    r[1] = '广告' + id;
    langs.forEach((l, k) => { r[2 + k] = l; });
    r[12] = title;
    for (let k = 1; k <= 9; k++) r[12 + k] = title;
    r[22] = body;
    for (let k = 1; k <= 9; k++) r[22 + k] = body;
    return r;
  }

  const slots = E.findLanguageColumns(H);
  check('识别 10 个语言位', slots.length === 10, String(slots.length));
  check('第 0 位是 Default Language', slots[0] && slots[0].column === 'Default Language', slots[0] && slots[0].column);
  check('第 9 位是 Additional Language 9', slots[9] && slots[9].column === 'Additional Language 9', slots[9] && slots[9].column);

  const pool = E.parseLangPool('# 注释行\nEnglish\nFrench,German；  french \n\nSpanish');
  check('语言池解析去掉注释/空行/大小写重复', pool.length === 4 && pool[0] === 'English', JSON.stringify(pool));

  const rows = [mkRow('a1', LANGS), mkRow('a2', LANGS), mkRow('a3', LANGS)];

  const r1 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: '', seed: 7 });
  check('3 条多语言广告全部改写', r1.changed === 3, String(r1.changed));
  check('原行未被就地修改', rows[0][2] === 'English', rows[0][2]);
  const out1 = r1.rows[0];
  const got1 = out1.slice(2, 12);
  check('改写后仍是 10 个非空语言位', got1.every((x) => String(x).trim()), JSON.stringify(got1));
  check('同一行内语言不重复', new Set(got1.map((x) => x.toLowerCase())).size === 10, JSON.stringify(got1));
  check('整组与原来不同', got1.join('|') !== LANGS.join('|'), JSON.stringify(got1));

  const r2 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: '', seed: 7 });
  check('同种子结果稳定（预览不跳）', r2.rows[0].slice(2, 12).join('|') === got1.join('|'));

  const r3 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: '', seed: 8 });
  check('换种子结果会变', r3.rows[0].slice(2, 12).join('|') !== got1.join('|'));

  const r4 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: 'German', seed: 7 });
  check('固定语言落在最后一个备选位', r4.rows[0][11] === 'German', String(r4.rows[0][11]));
  check('默认位不给固定语言（默认位留给随机语种）', r4.rows[0][2] !== 'German', String(r4.rows[0][2]));
  check('固定语言位记在 pinSlot 且不是 slot 0', r4.pinSlot === 9, String(r4.pinSlot));
  check('固定语言后其余位不含 German',
    r4.rows[0].slice(2, 11).every((x) => String(x).toLowerCase() !== 'german'), JSON.stringify(r4.rows[0].slice(2, 11)));
  check('固定语言后仍是 10 个不同语言',
    new Set(r4.rows[0].slice(2, 12).map((x) => String(x).toLowerCase())).size === 10);

  const single = mkRow('s1', ['English']);
  const r5 = E.randomizeLanguages(H, [single], { pool: E.LANG_POOL, pin: '', seed: 7 });
  check('单语言广告原样保留', r5.changed === 0 && r5.skipped.single === 1 && r5.rows[0][2] === 'English',
    JSON.stringify([r5.changed, r5.skipped.single, r5.rows[0][2]]));

  const mixed = mkRow('m1', LANGS);
  mixed[12] = '英文标题';
  mixed[13] = '法文标题';
  const r6 = E.randomizeLanguages(H, [mixed], { pool: E.LANG_POOL, pin: '', seed: 7 });
  check('各语言文案不同时给出警告', r6.warnings.some((w) => /并不相同/.test(w.message)),
    JSON.stringify(r6.warnings.map((w) => w.message).slice(0, 1)));

  const tiny = E.randomizeLanguages(H, [mkRow('t1', LANGS)], { pool: ['English', 'French'], pin: '', seed: 7 });
  check('语言池比语言位少时不硬凑', tiny.changed === 0 && tiny.skipped.pool === 1, JSON.stringify(tiny.skipped));

  check('开了文案随机化就不再报「文案各不相同」',
    E.randomizeLanguages(H, [mixed], { pool: E.LANG_POOL, pin: '', seed: 7, skipCopyCheck: true }).warnings.length === 0);

  // 语言位使用数量：只用前 N 位，其余整位清空
  const r7 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: 'German', seed: 7, slotsMax: 3 });
  const kept = r7.rows[0].slice(2, 12);
  check('语言位使用数 3：只填前 3 位', kept.slice(0, 3).every((x) => String(x).trim()) && kept.slice(3).every((x) => x === ''),
    JSON.stringify(kept));
  check('语言位使用数 3：固定语言仍在最后一个使用位', kept[2] === 'German', String(kept[2]));
  check('语言位使用数 3：pinSlot 落在使用范围内', r7.pinSlot === 2, String(r7.pinSlot));
  const keptT = r7.rows[0].slice(12, 22);
  check('未使用语言位的标题一起清空', keptT.slice(0, 3).every(Boolean) && keptT.slice(3).every((x) => x === ''),
    JSON.stringify(keptT));
  const keptB = r7.rows[0].slice(22, 32);
  check('未使用语言位的正文一起清空', keptB.slice(0, 3).every(Boolean) && keptB.slice(3).every((x) => x === ''),
    JSON.stringify(keptB));
  check('keepSlots 回报实际用量', r7.keepSlots === 3, String(r7.keepSlots));
  check('不传 slotsMax 时用满全部语言位', E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, seed: 7 }).keepSlots === 10);
  check('高频语言内置文案补齐到 6 套',
    (E.GENERIC_COPY['German'] || {}).titles.length >= 6 && (E.GENERIC_COPY['English'] || {}).bodies.length >= 6,
    JSON.stringify([(E.GENERIC_COPY['German'] || {}).titles.length, (E.GENERIC_COPY['English'] || {}).bodies.length]));
}

/* ---------------- [9] 语言位文案随机化 ---------------- */
{
  console.log('\n[9] 语言位文案随机化');
  const LANGS = ['English', 'French', 'German', 'Spanish', 'Italian', 'Portuguese',
    'Dutch', 'Polish', 'Swedish', 'Danish'];
  // 表头：与真实导出同构（前两列是 ID / 名称，中间是语言位，后面跟文案列）
  const H = ['Ad ID', 'Ad Name', 'Default Language'];
  for (let k = 1; k <= 9; k++) H.push('Additional Language ' + k);
  H.push('Title');
  for (let k = 1; k <= 9; k++) H.push('Additional Title ' + k);
  H.push('Body');
  for (let k = 1; k <= 9; k++) H.push('Additional Body ' + k);

  function mkRow(id, langs) {
    const r = new Array(H.length).fill('');
    r[0] = id;
    r[1] = '广告' + id;
    langs.forEach((l, k) => { r[2 + k] = l; });
    for (let k = 0; k < 10; k++) { r[12 + k] = '原文标题'; r[22 + k] = '原文正文'; }
    return r;
  }

  const rows = [mkRow('c1', LANGS), mkRow('c2', LANGS)];

  // 离线覆盖：内置库里的语言都应有文案
  const langs = E.copyLangs();
  check('内置文案库覆盖全部 FB 接受的 65 种语言', langs.length === 65, String(langs.length));
  check('内置库含葡英德法', ['Portuguese', 'English', 'German', 'French'].every((l) => langs.indexOf(l) >= 0));
  const poolAll = E.parseLangPool(E.LANG_POOL_TEXT);
  const poolGap = poolAll.filter((l) => langs.indexOf(l) < 0);
  check('默认语言池全部有内置文案', poolGap.length === 0, poolGap.join('|'));
  /* Latin 的例外：FB 语种表里有它（所以文案库要有），但 Meta 广告的 adlocale
     里没有编号，随机池里刻意不放它。除它以外，库里多出来的都算拼错。 */
  const ADLOCALE_DEAD = ['Latin'];
  const orphans = langs.filter((l) => poolAll.indexOf(l) < 0 && ADLOCALE_DEAD.indexOf(l) < 0);
  check('文案库只比随机池多出 Meta 广告不收的语种', orphans.length === 0, orphans.join('|'));

  const off = E.buildOfflineCopy(LANGS, 3);
  check('整池生成离线文案：10 种全覆盖', Object.keys(off.map).length === 10 && off.missing.length === 0,
    JSON.stringify(off.missing));
  check('同一语言同种子文案稳定',
    E.offlineCopyFor('German', 3).title === E.offlineCopyFor('German', 3).title);
  check('德语位拿到德语标题', /[äöüß]|Auswahl|Neu|Feed|Woche/.test(E.offlineCopyFor('German', 3).title),
    E.offlineCopyFor('German', 3).title);
  check('池里没有的语言离线给不出文案', E.offlineCopyFor('Klingon', 3) === null);

  const ap = E.applyCopy(H, rows, off.map, { seed: 3 });
  check('10 个语言位的标题全部被替换', ap.rows[0].slice(12, 22).every((t) => t && t !== '原文标题'),
    JSON.stringify(ap.rows[0].slice(12, 22)));
  check('10 个语言位的正文全部被替换', ap.rows[0].slice(22, 32).every((t) => t && t !== '原文正文'));
  check('条数与语言位计数正确', ap.changed === 2 && ap.slotsWritten === 20, JSON.stringify([ap.changed, ap.slotsWritten]));
  check('原行未被就地修改', rows[0][12] === '原文标题', rows[0][12]);
  check('不同语言的文案互不相同', new Set(ap.rows[0].slice(12, 22)).size === 10);
  check('没有缺文案时不报警告', ap.missing.length === 0 && ap.warnings.length === 0, JSON.stringify(ap.warnings));

  // 空 map + 不许兜底 → 一个都不写，且报缺
  const ap2 = E.applyCopy(H, rows, {}, { seed: 3, fallback: false });
  check('没文案且不兜底：保持原文案并报缺', ap2.changed === 0 && ap2.missing.length === 10 && ap2.rows[0][12] === '原文标题',
    JSON.stringify([ap2.changed, ap2.missing.length]));

  // 单语言广告（只有 1 个位）也算正常应用
  const one = [mkRow('c3', ['German'])];
  const ap3 = E.applyCopy(H, one, off.map, { seed: 3 });
  check('单语言位也会换文案', ap3.slotsWritten === 1 && ap3.rows[0][12] !== '原文标题', String(ap3.slotsWritten));

  // 传进来的 map 必须是最终文案：不能被兜底顶掉（曾经 wiring 传错参数，整批静默走内置库）
  const custom = { German: { title: 'Titel aus der Quelle', body: 'Text aus der Quelle' } };
  const ap4 = E.applyCopy(H, [mkRow('c4', ['German'])], custom, { seed: 3 });
  check('传进来的文案优先于兜底库', ap4.rows[0][12] === 'Titel aus der Quelle' && ap4.rows[0][22] === 'Text aus der Quelle',
    ap4.rows[0][12]);
  // 第三参误传成整套 { map, seed, fallback } 时也要认出来（自动拆包）
  const ap5 = E.applyCopy(H, [mkRow('c5', ['German'])], { map: custom, seed: 3, fallback: true });
  check('第三参是整套选项时自动拆包', ap5.rows[0][12] === 'Titel aus der Quelle', ap5.rows[0][12]);

  // 提示词
  // 文案源解析：JSON 字段 / 嵌套 / HTML 剥标签 / 洗句子
  const j1 = E.extractCopyCandidates('{"hitokoto":"这周更新了几样东西，有空看看。","from":"x","id":12}');
  check('JSON 里抓到 hitokoto 字段', j1.items.length >= 1 && /这周更新/.test(j1.items[0]), JSON.stringify(j1.mode));
  check('不会把数字字段当句子', j1.items.every((s) => typeof s === 'string'));
  const j2 = E.extractCopyCandidates('[{"text":"First calm sentence here."},{"text":"Second calm sentence here."}]');
  check('数组里逐个抓 text', j2.items.length === 2 && /Second/.test(j2.items[1]), String(j2.items.length));
  const j3 = E.extractCopyCandidates('{"data":{"children":[{"sentence":"Nested line is fine."}]}}');
  check('嵌套对象也能挖到句子', j3.items.some((s) => /Nested/.test(s)), JSON.stringify(j3.items));
  const h1 = E.extractCopyCandidates('<html><script>var a=1;</script><body><p>第一句还行的一句话。</p><p>第二句也不错。</p></body></html>');
  check('HTML 剥标签按段切', h1.items.length === 2 && /第一句/.test(h1.items[0]), JSON.stringify(h1.items));
  check('HTML 不把脚本内容当句子', h1.items.every((s) => !/var a/.test(s)));
  const h2 = E.extractCopyCandidates('<p>A&amp;B &#39;quoted&#39; line here.</p>');
  check('HTML 实体还原', /A&B 'quoted'/.test(h2.items[0]), h2.items[0]);

  const dirty = E.cleanCandidates([
    '这句话是正常长度的一句话，可以拿来用。',
    '短',
    'https://example.com 这个带链接',
    '本周限时优惠，立即抢购优惠券！',
    '价格只要 199 元，很划算的一句话。',
    '看看这个 😀 带表情的句子。',
    '这句话是正常长度的一句话，可以拿来用。',
    'This sentence is long enough to be used as ad copy.'
  ]);
  check('洗掉太短的句子', dirty.every((s) => s.length >= 8), JSON.stringify(dirty.length));
  check('洗掉带链接/价格/推销词/emoji 的句子',
    !dirty.some((s) => /https?:|199|优惠|😀/.test(s)), JSON.stringify(dirty));

  // 按文字系统分桶：拉丁语种只拿拉丁句，中文句不冒充德语/缅甸语
  const mixed = dirty.concat(['A calm everyday line for the feed.', 'Another plain sentence to fill the pool.']);
  const fromPool = E.buildCopyFromPool(mixed, ['German', 'English'], 5);
  check('文案源分发给每种语言', Object.keys(fromPool.map).length === 2 && fromPool.poolSize >= 4, String(fromPool.poolSize));
  check('拉丁语种只拿到拉丁字母的句子', fromPool.map.German.title === fromPool.map.German.title.replace(/[\u4e00-\u9fff]/g, '')
    && /[A-Za-z]/.test(fromPool.map.German.title), fromPool.map.German.title);
  check('中文句不会落进拉丁语种位', !/[\u4e00-\u9fff]/.test(fromPool.map.English.body), fromPool.map.English.body);
  check('标题与正文不相同', fromPool.map.German.title !== fromPool.map.German.body);
  check('标题不超过 40 字符、正文拼到 90-400 字',
    Object.keys(fromPool.map).every((k) => {
      const it = fromPool.map[k];
      return it.title.length <= 40 && it.body.length >= 90 && it.body.length <= 400;
    }),
    JSON.stringify(Object.keys(fromPool.map).map((k) => [k, fromPool.map[k].body.length])));
  const cjkOnly = E.buildCopyFromPool(dirty, ['Chinese (Simplified)', 'Burmese', 'German'], 5);
  check('中文句分给中文位', /[\u4e00-\u9fff]/.test(cjkOnly.map['Chinese (Simplified)'].title), cjkOnly.map['Chinese (Simplified)'].title);
  check('没有同文字句子时记 missing（交给内置库补母语文案）',
    cjkOnly.missing.indexOf('Burmese') >= 0, JSON.stringify(cjkOnly.missing));
  check('missing 的语言不会拿到外语句子', !cjkOnly.map.Burmese, JSON.stringify(Object.keys(cjkOnly.map)));
  const myanmarPool = E.buildCopyFromPool(['မြန်မာစာ စာကြောင်း တစ်ကြောင်း ဖြစ်ပါသည်။'], ['Burmese', 'German'], 2);
  check('缅甸语位拿到缅甸文句子', /[\u1000-\u109f]/.test(myanmarPool.map.Burmese.title), myanmarPool.map.Burmese.title);
  check('缅甸文句子不会被分给德语位', !myanmarPool.map.German, JSON.stringify(Object.keys(myanmarPool.map)));
  const fromPool2 = E.buildCopyFromPool(mixed, ['German', 'English'], 5);
  check('同种子分配稳定', JSON.stringify(fromPool2.map) === JSON.stringify(fromPool.map));
  const bigger = mixed.slice().concat(['Another perfectly usable sentence here.', 'Yet another calm line for the pool.', 'This one also fits the length window.']);
  const seeded = [2, 3, 4, 5, 6, 7].map(function (s) { return JSON.stringify(E.buildCopyFromPool(bigger, ['German', 'English'], s).map); });
  check('换种子分配会变', new Set(seeded).size > 1, String(new Set(seeded).size));
  const emptyPool = E.buildCopyFromPool(['短', 'http://x.com'], ['German'], 1);
  check('一句都洗不出来时记 missing', emptyPool.poolSize === 0 && emptyPool.missing.length === 1);
  check('textScript 认得出中文/西里尔/阿拉伯', E.textScript('这句话是中文') === 'cjk'
    && E.textScript('Русский текст') === 'cyrillic' && E.textScript('نص عربي') === 'arabic');
  check('scriptOfLang 认得出变体语言', E.scriptOfLang('Chinese (Traditional)') === 'cjk'
    && E.scriptOfLang('ukrainian') === 'cyrillic' && E.scriptOfLang('German') === 'latin');
  check('默认文案源是 http(s) 地址', /^https?:\/\//m.test(E.COPY_SOURCE_DEFAULT), E.COPY_SOURCE_DEFAULT.split('\n')[0]);
  // 语言池里实际用到的语言
  const used = E.languagesInRows(H, rows);
  check('languagesInRows 去重后 10 种', used.length === 10, String(used.length));

  // 内置兜底按行换种子：同一种语言在不同广告行不能撞成同一句
  const Hr = ['Default Language', 'Additional Language 1', 'Title', 'Body', 'Additional Title 1', 'Additional Body 1'];
  const rowsSame = [0, 0, 0, 0].map(function () { return ['German', 'French', '原', '原', '原', '原']; });
  const ap6 = E.applyCopy(Hr, rowsSame, {}, { seed: 1 });
  check('内置兜底按行换句（同语言不同广告不撞文案）', ap6.rows[0][2] !== ap6.rows[1][2],
    ap6.rows[0][2] + ' vs ' + ap6.rows[1][2]);
  check('四行里至少出现两种文案', new Set(ap6.rows.map(function (r) { return r[2]; })).size >= 2,
    JSON.stringify(ap6.rows.map(function (r) { return r[2]; })));

  // 源文案有多句时，同一语言跨行也要轮换（固定语言在 8 条广告里不该次次同一句）
  const Ha = ['Default Language', 'Additional Language 1', 'Title', 'Body', 'Additional Title 1', 'Additional Body 1'];
  const rowsA = [0, 0, 0, 0].map(function () { return ['German', 'French', '原', '原', '原', '原']; });
  const proj = E.buildCopyFromPool([
    'First plain sentence for the feed.',
    'Second plain sentence for the feed.',
    'Third plain sentence for the feed.',
    'Fourth plain sentence for the feed.'
  ], ['German', 'French'], 4);
  check('源文案给每个语言留了备选', proj.map.German.alts && proj.map.German.alts.length >= 2,
    String(proj.map.German.alts && proj.map.German.alts.length));
  const apA = E.applyCopy(Ha, rowsA, proj.map, { seed: 1 });
  check('源文案按广告行轮换（固定语言不次次同一句）',
    new Set(apA.rows.map(function (r) { return r[2]; })).size >= 2,
    JSON.stringify(apA.rows.map(function (r) { return r[2]; })));
}

console.log('\n[8] 语言中文化 / 语言池认中文 / 链接候选 / 文案源');
{
  check('LANG_ZH 覆盖全部 79 种语言',
    E.LANG_POOL.every(function (l) { return !!E.LANG_ZH[l]; }),
    E.LANG_POOL.filter(function (l) { return !E.LANG_ZH[l]; }).join(','));
  check('langLabel 给中文名', E.langLabel('English') === '英语' && E.langLabel('Chinese (Simplified)') === '中文（简体）',
    E.langLabel('English') + ' / ' + E.langLabel('Chinese (Simplified)'));
  check('langLabel 认不出时原样返回', E.langLabel('火星语') === '火星语');
  check('langCanonical 认中文名', E.langCanonical('英语') === 'English' && E.langCanonical('简体中文') === 'Chinese (Simplified)',
    E.langCanonical('英语') + ' / ' + E.langCanonical('简体中文'));
  check('langCanonical 认带地区后缀的写法', E.langCanonical('English (US)') === 'English', E.langCanonical('English (US)'));
  check('langCanonical 不破坏带括号的正式名', E.langCanonical('Kurdish (Kurmanji)') === 'Kurdish (Kurmanji)',
    E.langCanonical('Kurdish (Kurmanji)'));
  const pool = E.parseLangPool('英语\n简体中文\n#注释行\nEnglish\r\nDeutsch');
  check('parseLangPool 认中文并与英文名去重',
    pool.length === 3 && pool[0] === 'English' && pool[1] === 'Chinese (Simplified)' && pool[2] === 'German',
    JSON.stringify(pool));

  const LH = ['Ad Name', 'Link', 'Additional Link 1', 'Display Link', 'Body', 'URL Tags'];
  const LR = [
    ['a1', 'https://a.com/x', 'https://b.com/y', 'a.com', '文案里也有 https://body.com/z', 'utm=1'],
    ['a2', 'https://a.com/x', 'https://c.com/y', 'a.com', '', ''],
    ['a3', '', 'https://a.com/x', '', '', '']
  ];
  const links = E.collectLinks(LH, LR);
  check('collectLinks 只收链接列，不误收正文里的 URL',
    !links.some(function (l) { return l.url.indexOf('body.com') >= 0; }) && !links.some(function (l) { return l.url === 'utm=1'; }),
    JSON.stringify(links.map(function (l) { return l.url; })));
  check('collectLinks 去重并按首次出现排序',
    links.length === 4 && links[0].url === 'https://a.com/x' && links[1].url === 'https://b.com/y',
    JSON.stringify(links.map(function (l) { return l.url; })));
  check('collectLinks 带出现次数与来源列',
    links[0].count === 3 && links[0].column === 'Link' && links[2].column === 'Display Link',
    JSON.stringify(links[0]) + ' / ' + JSON.stringify(links[2]));
  check('collectLinks 尊重 limit', E.collectLinks(LH, LR, 2).length === 2);
  check('collectLinks 没链接列时返回空', E.collectLinks(['Ad Name', 'Body'], [['a', 'b']]).length === 0);

  const srcs = E.COPY_SOURCE_DEFAULT.split('\n').filter(Boolean);
  check('默认文案源 4 个且都是 http(s)', srcs.length === 4 && srcs.every(function (u) { return /^https:\/\//.test(u); }),
    JSON.stringify(srcs));
  check('新加的两个源在默认列表里',
    srcs.indexOf('https://v1.jinrishici.com/all.json') >= 0 && srcs.indexOf('https://api.adviceslip.com/advice') >= 0);

  /* 老存档迁移判定：只有"从没改过"的才升级，用户动过的一个字都不动 */
  check('isLegacyCopySource：完整的两条老默认 → 升级',
    E.isLegacyCopySource('https://v1.hitokoto.cn/?encode=json\nhttps://api.quotable.io/random') === true);
  check('isLegacyCopySource：只留一条老默认 → 也升级',
    E.isLegacyCopySource(' https://api.quotable.io/random \n\n') === true);
  check('isLegacyCopySource：加了自己的源 → 不升级',
    E.isLegacyCopySource('https://v1.hitokoto.cn/?encode=json\nhttps://my.example.com/c.json') === false);
  check('isLegacyCopySource：已经是新默认 → 不重复处理',
    E.isLegacyCopySource(E.COPY_SOURCE_DEFAULT) === false);
  check('isLegacyCopySource：空/只有注释 → 不处理',
    E.isLegacyCopySource('') === false && E.isLegacyCopySource('# 我自己的源') === false);
  check('isLegacyCopySource 大小写不敏感',
    E.isLegacyCopySource('HTTPS://V1.HITOKOTO.CN/?ENCODE=JSON') === true);

  /* FB 导入会拒绝的语言值：池子里一个都不能有，随机化也不能摇出来 */
  check('语言池只含 FB 接受的取值（池 ⊆ 合法枚举）',
    E.LANG_POOL.every(function (l) { return E.LANG_SUPPORTED.indexOf(l) >= 0; }),
    E.LANG_POOL.filter(function (l) { return E.LANG_SUPPORTED.indexOf(l) < 0; }).join(','));
  check('老池子里的 Lao / Zulu / Chinese (Traditional) 已被剔除',
    ['Lao', 'Zulu', 'Chinese (Traditional)'].every(function (l) { return E.LANG_POOL.indexOf(l) < 0; }));
  check('isLangSupported 认得带地区后缀/中文名的写法',
    E.isLangSupported('English (US)') === true && E.isLangSupported('英语') === true &&
    E.isLangSupported('Lao') === false);

  const pr = E.parseLangPoolResult('Lao\nEnglish\nChinese (Traditional)\n老挝语');
  check('语言池里 FB 不认的写法被剔除、并给出原因',
    pr.list.length === 1 && pr.list[0] === 'English' && pr.rejected.length === 2,
    JSON.stringify(pr));
  check('能给替换建议的给出建议（Chinese (Traditional) → 台湾繁体）',
    pr.rejected.some(function (r) { return r.value === 'Chinese (Traditional)' && r.suggest === 'Traditional Chinese (Taiwan)'; }),
    JSON.stringify(pr.rejected));
  check('换不了的建议留空（Lao）',
    pr.rejected.some(function (r) { return r.value === 'Lao' && r.suggest === ''; }));

  const badH = ['Ad Name', 'Default Language', 'Additional Language 1'];
  const badCells = E.unsupportedLangCells(badH, [['a1', 'Lao', 'English'], ['a2', 'English', 'Zulu']]);
  check('表里已写的非法语言值能被逐格抓出来',
    badCells.length === 2 && badCells[0].value === 'Lao' && badCells[0].column === 'Default Language' && badCells[0].row === 2,
    JSON.stringify(badCells));

  let leaked = 0;
  const leakH = ['Ad Name', 'Default Language',
    'Additional Language 1', 'Additional Language 2', 'Additional Language 3'];
  for (let s = 0; s < 40; s++) {
    const leakRow = ['广告 ' + s, 'English', '', '', ''];
    const rr = E.randomizeLanguages(leakH, [leakRow], { pool: E.LANG_POOL, pin: '', seed: s, slotsMax: 5 });
    const cells = (rr.rows[0] || []).slice(1, 5).map(String);
    if (cells.some(function (c) { return c && !E.isLangSupported(c); })) leaked++;
  }
  check('随机化 40 次都不会产出 FB 不认的语言值', leaked === 0, String(leaked));
}

/* ---------------- 语言整版搬移（固定语言要连链接一起固定） ---------------- */
console.log('\n[9] 固定语言整版搬移 + 逐语言长文案');
{
  const H = ['Ad Name', 'Default Language', 'Title', 'Body', 'Link Description', 'Link',
    'Additional Language 1', 'Additional Title 1', 'Additional Body 1', 'Additional Link Description 1', 'Additional Link 1',
    'Additional Language 2', 'Additional Title 2', 'Additional Body 2', 'Additional Link Description 2', 'Additional Link 2'];
  const mk = (name, pairs) => {
    const r = new Array(H.length).fill('');
    r[0] = name;
    pairs.forEach((p, i) => {
      r[1 + i * 5] = p[0];
      r[1 + i * 5 + 1] = p[1];
      r[1 + i * 5 + 2] = p[2];
      r[1 + i * 5 + 3] = p[3];
      r[1 + i * 5 + 4] = p[4];
    });
    return r;
  };
  const rows = [mk('广告1', [
    ['English', 'EN title', 'EN body', 'EN desc', 'https://en.example/a'],
    ['Portuguese', 'PT title', 'PT body', 'PT desc', 'https://pt.example/a'],
    ['Spanish', 'ES title', 'ES body', 'ES desc', 'https://es.example/a'],
  ])];

  const r = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: 'Portuguese', seed: 7, slotsMax: 3 });
  const out = r.rows[0];
  const slots = [0, 1, 2].map((i) => ({
    lang: out[1 + i * 5],
    title: out[2 + i * 5],
    body: out[3 + i * 5],
    desc: out[4 + i * 5],
    link: out[5 + i * 5],
  }));
  const pt = slots.find((s) => s.lang === 'Portuguese');
  check('固定语言确实在结果里', !!pt, JSON.stringify(slots.map((s) => s.lang)));
  check('固定语言的标题跟着语言走', pt && pt.title === 'PT title', pt && pt.title);
  check('固定语言的链接跟着语言走', pt && pt.link === 'https://pt.example/a', pt && pt.link);
  check('固定语言的链接描述跟着语言走', pt && pt.desc === 'PT desc', pt && pt.desc);
  check('固定语言落在最后一个位（pinAt 默认 last）', slots[2] && slots[2].lang === 'Portuguese', slots[2] && slots[2].lang);
  /* 非固定位只换标签，链接留在原位：三条链接既不丢也不凭空生成 */
  const links = slots.map((s) => s.link).sort().join('|');
  check('三条投放链接一个不丢、也不重复',
    links === ['https://en.example/a', 'https://es.example/a', 'https://pt.example/a'].sort().join('|'), links);

  /* 超出 slotsMax 的语言位整版清空（含投放链接） */
  const r2 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: '', seed: 7, slotsMax: 1 });
  const o2 = r2.rows[0];
  check('超出的位语言清空', o2[6] === '' && o2[11] === '', JSON.stringify([o2[6], o2[11]]));
  check('超出的位链接也清空', o2[10] === '' && o2[15] === '', JSON.stringify([o2[10], o2[15]]));

  /* 原本没有固定语言 → 默认整条不动（绝不借别的版本的链接），除非显式 pinFill:'borrow' */
  const r3 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: 'German', seed: 3, slotsMax: 3 });
  check('原本没有该语言时整条保持原样', JSON.stringify(r3.rows[0]) === JSON.stringify(rows[0]),
    JSON.stringify(r3.rows[0]));
  check('缺少固定语言时说明跳过语言随机', r3.warnings.some((w) => /跳过语言随机/.test(w.message)),
    JSON.stringify(r3.warnings.map((w) => w.message)));
  const r3b = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: 'German', seed: 3, slotsMax: 3, pinFill: 'borrow' });
  check('pinFill=borrow 时才补一个位', r3b.rows[0].slice(1).filter((v) => v === 'German').length === 1,
    JSON.stringify(r3b.rows[0]));
  check('补位会留下说明', r3b.warnings.some((w) => /原本没有/.test(w.message)),
    JSON.stringify(r3b.warnings.map((w) => w.message)));

  /* 固定语言原地不动：链接和文案一个字都不能变 */
  const r4 = E.randomizeLanguages(H, rows, { pool: E.LANG_POOL, pin: 'Portuguese', seed: 9, slotsMax: 3, pinAt: 'keep' });
  const kept = r4.rows[0];
  const ptIdx = [0, 1, 2].findIndex((i) => kept[1 + i * 5] === 'Portuguese');
  check('固定语言留在原列位', ptIdx === 1, String(ptIdx));
  check('固定语言的链接没被改', kept[5 + ptIdx * 5] === 'https://pt.example/a', kept[5 + ptIdx * 5]);
  check('固定语言的文案没被语言随机化改掉', kept[2 + ptIdx * 5] === 'PT title', kept[2 + ptIdx * 5]);

  /* 文案：长、按语言、逐行不同 */
  const en1 = E.offlineCopyFor('English', 11);
  const en2 = E.offlineCopyFor('English', 12);
  check('内置英文正文够长（≥120 字符）', en1.body.length >= 120, String(en1.body.length));
  check('内置英文带链接描述', !!en1.desc && en1.desc.length > 4, en1.desc);
  check('不同种子换一条文案', en1.body !== en2.body);
  const zh = E.offlineCopyFor('Chinese (Simplified)', 5);
  check('中文正文 ≥60 字', zh.body.length >= 60, String(zh.body.length));
  check('中文多句之间不加空格', !/\s/.test(zh.body.replace(/^\s+|\s+$/g, '')), zh.body);
  const ja = E.offlineCopyFor('Japanese', 5);
  check('日文也是多句', ja.body.length >= 60, String(ja.body.length));

  const Hc = ['Ad Name', 'Default Language', 'Title', 'Body', 'Link Description',
    'Additional Language 1', 'Additional Title 1', 'Additional Body 1', 'Additional Link Description 1'];
  const crow = ['广告1', 'English', '', '', '', 'German', '', '', ''];
  const rowsC = [crow.slice(), crow.slice(), crow.slice()];
  const cp = E.applyCopy(Hc, rowsC, {}, { seed: 9, fallback: true });
  const bodies = cp.rows.map((r) => r[3]);
  check('链接描述列被写入', cp.rows[0][4] && cp.rows[0][8], JSON.stringify([cp.rows[0][4], cp.rows[0][8]]));
  check('同语言跨广告文案不重复', new Set(bodies).size >= 3, JSON.stringify(bodies.map((b) => b.slice(0, 12))));
  check('每种语言位都拿到了自己语言的文案',
    cp.rows[0][4].length > 0 && cp.rows[0][8].length > 0,
    JSON.stringify([cp.rows[0][4], cp.rows[0][8]]));

  /* 每种语言都得有「够长的一段」，不能靠一句口号糊过去 */
  const shortLangs = E.LANG_SUPPORTED
    .map((l) => [l, (E.offlineCopyFor(l, 7) || { body: '' }).body.length])
    .filter((x) => x[1] < 100);
  // 标题必须属于该语言：抓来的英文短句落到中文/日文位会被 FB 判成「未翻译」
  const Hj = ['Ad Name', 'Default Language', 'Title', 'Body', 'Link Description',
    'Additional Language 1', 'Additional Title 1', 'Additional Body 1', 'Additional Link Description 1'];
  const junkMap = {
    'Chinese (Simplified)': { title: 'Sing in the shower.', body: '中文正文中文正文中文正文' },
    'Japanese': { title: 'Joseph Jostar', body: '日本語の本文です。' }
  };
  const jr = E.applyCopy(Hj, [['广告J', 'Chinese (Simplified)', 'Sing in the shower.', '原文', '', 'English', '', '', '']], junkMap, { seed: 5 });
  check('中文位标题被换成中文', /[\u4e00-\u9fff]/.test(jr.rows[0][2]), jr.rows[0][2]);
  const jr2 = E.applyCopy(Hj, [['广告J2', 'Japanese', 'Joseph Jostar', '原文', '', 'English', '', '', '']], junkMap, { seed: 5 });
  check('日文位标题含假名或汉字', /[\u3040-\u30ff\u4e00-\u9fff]/.test(jr2.rows[0][2]), jr2.rows[0][2]);
  const pr = E.applyCopy(Hj, [['广告J3', 'Chinese (Simplified)', '', '原文', '', 'English', '', '', '']], {}, { seed: 5, titleFromPool: true });
  check('titleFromPool 用该语言标题池', /[\u4e00-\u9fff]/.test(pr.rows[0][2]), pr.rows[0][2]);
  check('65 种语言的正文都 ≥100 字', shortLangs.length === 0, JSON.stringify(shortLangs));

  /* 抓取回来的元数据（作者、分类、uuid）不能混进文案池 */
  const junkRes = E.extractCopyCandidates(JSON.stringify({
    hitokoto: '夜色渐深，窗外的风有些凉。',
    from: '古诗文-天气-写风',
    from_who: 'Joseph Jostar',
    uuid: '0f1c2d3e-aaaa-bbbb-cccc-1234567890ab',
    advice: 'Sing in the shower.',
  }));
  const junk = junkRes.items || junkRes;
  check('抓取结果只留正文，不留作者/分类/uuid',
    !junk.some((s) => /Joseph Jostar|古诗文-天气-写风|0f1c2d3e/.test(s)),
    JSON.stringify(junk));

  /* 浏览器里存着旧的「一句式」文案表时，写入端要顶成长文案 */
  const stale = { map: { English: { title: 'Buy now', body: 'Shop today.', desc: 'Deal' }, German: { title: 'Kaufen', body: 'Heute.', desc: 'Angebot' } }, seed: 4 };
  const ap6b = E.applyCopy(Hc, [crow.slice()], stale.map, { seed: 4, fallback: true, topUpShort: true });
  check('旧的一句式正文被长文案顶掉',
    ap6b.rows[0][3].length >= 90, String(ap6b.rows[0][3].length));
  check('旧的短描述也被顶掉',
    (ap6b.rows[0][4] || '').length >= 20, String((ap6b.rows[0][4] || '').length));

  /* 标题池合并后选择面要够宽，否则 56 条广告标题会来回撞 */
  const enTitles = new Set();
  for (let i = 0; i < 40; i++) enTitles.add(E.offlineCopyFor('English', 900 + i * 37).title);
  check('英文标题至少有 7 种可选', enTitles.size >= 7, String(enTitles.size));

  /* ---------------- 10. 素材随机 ---------------- */
  console.log('\n[10] 素材随机（过审用素材池）');

  const mh = ['Ad Name', 'Image Hash', 'Additional Image 1 Hash', 'Video ID', 'Body'];
  const mc = E.mediaColumns(mh);
  check('认出图片 Hash 与视频 ID 列',
    mc.images.length === 2 && mc.videos.length === 1 && mc.images[1].column === 'Additional Image 1 Hash',
    JSON.stringify(mc));

  const pool = E.parseMediaPool('# 注释\n' +
    'aaaa1111bbbb2222cccc3333dddd4444\n' +
    'aaaa1111bbbb2222cccc3333dddd4444\n' +   // 重复要去重
    '120230000123456\n' +
    'socks-01.jpg,9f8e7d6c5b4a39281706f5e4d3c2b1a0\n' +
    'clip-final.mp4');
  check('池：图片 hash 去重后 2 条', pool.images.length === 2, JSON.stringify(pool.images));
  check('池：视频 ID 1 条', pool.videos.length === 1, JSON.stringify(pool.videos));
  check('池：文件名只记在 files 里，不当 hash',
    pool.files.images.length === 1 && pool.files.videos.length === 1,
    JSON.stringify(pool.files));

  const mrows = [];
  for (let i = 0; i < 12; i++) mrows.push(['广告' + i, 'old' + i, '', '', '正文']);
  const mr = E.randomizeMedia(mh, mrows, pool, { seed: 'demo', onlyEmpty: false });
  check('每条广告都换了素材', mr.changed === 12, String(mr.changed));
  const imgCol = mh.indexOf('Image Hash');
  const vidCol = mh.indexOf('Video ID');
  check('原图片位从图片池取值，空视频列保持空白',
    mr.rows.every((r) => pool.images.includes(r[imgCol]) && r[vidCol] === ''),
    JSON.stringify(mr.rows.map((r) => r[imgCol])));
  check('不同广告拿到的素材不完全相同',
    new Set(mr.rows.map((r) => r[imgCol])).size > 1,
    JSON.stringify([...new Set(mr.rows.map((r) => r[imgCol]))]));
  check('同一行内图片列不重复',
    mr.rows.every((r) => { const v = [r[imgCol], r[mh.indexOf('Additional Image 1 Hash')]]; return v[0] !== v[1]; }),
    JSON.stringify(mr.rows[0]));
  check('同 seed 结果稳定（重算不会闪）',
    JSON.stringify(E.randomizeMedia(mh, mrows, pool, { seed: 'demo', onlyEmpty: false }).rows) === JSON.stringify(mr.rows));

  const filled = E.randomizeMedia(mh, mrows.map((r) => r.map((v, i) => (i >= 1 && i <= 3 ? 'keep' + i : v))),
    pool, { seed: 'demo', onlyEmpty: true });
  check('「只补空白」不动已有素材', filled.changed === 0, String(filled.changed));

  const empty = E.randomizeMedia(mh, mrows, { images: [], videos: [] }, {});
  check('空池给警告而不是静默', empty.changed === 0 && empty.warnings.length === 1 &&
    empty.warnings[0].level === 'warn', JSON.stringify(empty.warnings));

  const noMedia = E.randomizeMedia(['Ad Name', 'Body'], mrows, pool, {});
  check('没有素材列时给说明', noMedia.changed === 0 && /没有 Image Hash/.test(noMedia.warnings[0].message),
    JSON.stringify(noMedia.warnings));
}
console.log('\n[11] 固定语言那一版：素材跟着整版搬，且不被随机');
{
  // 语言位与素材位同号（Additional Language 1 <-> Additional Video 1 ID）
  const H = ['Ad Name', 'Default Language', 'Title', 'Body', 'Link Description', 'Link', 'Video ID', 'Video Thumbnail URL',
    'Additional Language 1', 'Additional Title 1', 'Additional Body 1', 'Additional Link Description 1', 'Additional Link 1',
    'Additional Video 1 ID', 'Additional Video 1 Thumbnail URL'];
  const row = ['广告1', 'Portuguese', 'PT title', 'PT body', 'PT desc', 'https://pt.example/a', '111', 'https://t/111',
    'English', 'EN title', 'EN body', 'EN desc', 'https://en.example/a', '222', 'https://t/222'];
  const r = E.randomizeLanguages(H, [row], { pool: E.LANG_POOL, pin: 'Portuguese', seed: 3, slotsMax: 2 });
  const o = r.rows[0];
  const pinSlot = r.pinSlot;
  const videoCols = ['Video ID', 'Additional Video 1 ID'];
  const before = ['111', '222'];
  const got = [o[H.indexOf('Video ID')], o[H.indexOf('Additional Video 1 ID')]];
  check('固定语言换位后视频 ID 跟着整版走', pinSlot === 1 ? (got[1] === '111' && got[0] === '222') : (got[0] === '111' && got[1] === '222'),
    JSON.stringify({ pinSlot, got, before }));

  // 固定 slot 的素材列不许被随机
  const pool = { images: ['a'.repeat(32), 'b'.repeat(32)], videos: ['900000000000001', '900000000000002'] };
  const mr = E.randomizeMedia(H, [o.slice()], pool, { seed: 'pin', skipSlots: [pinSlot] });
  const after = [mr.rows[0][H.indexOf('Video ID')], mr.rows[0][H.indexOf('Additional Video 1 ID')]];
  check('固定那一版的 Video ID 没被换掉', after[pinSlot] === '111', JSON.stringify({ pinSlot, after }));
  check('另一版的 Video ID 被换成池里的', /^9000/.test(after[1 - pinSlot]), JSON.stringify(after));

  // 文案也不许覆盖固定那一版
  const cr = E.applyCopy(H, [o.slice()], { Portuguese: { title: 'NOVO', body: 'x'.repeat(200), desc: 'd'.repeat(40) } },
    { seed: 1, fallback: false, skipSlots: [pinSlot] });
  const titleIdx = pinSlot === 0 ? H.indexOf('Title') : H.indexOf('Additional Title 1');
  check('固定那一版的标题没被文案随机覆盖', cr.rows[0][titleIdx] === 'PT title',
    String(cr.rows[0][titleIdx]));
}

console.log('\n[12] 批量覆盖 / 唯一化撞名 / 链接替换只改链接列');
/* 只比首行会让「第一行恰好等于目标值」的列整列不覆盖 */
{
  const H = ['Campaign Name', 'Campaign ID', 'Campaign Bid Strategy'];
  const rows = [
    ['C1', '1', 'Bid cap'],          // 首行已经是目标值
    ['C1', '2', 'Cost cap'],
    ['C1', '3', 'Highest volume'],
  ];
  const r = E.applyAdvanced(H, rows, { bidStrategy: 'Bid cap' });
  check('首行已匹配时整列照样覆盖', r.rows.every((x) => x[2] === 'Bid cap'),
    JSON.stringify(r.rows.map((x) => x[2])));
  check('整列已一致时不重复记变更', E.applyAdvanced(H, r.rows, { bidStrategy: 'Bid cap' }).changed.length === 0);
}
/* 表里本来就有 C（2），新造的名字不能撞上它 */
{
  const H = ['Campaign Name', 'Campaign ID', 'Ad Set Name', 'Ad Set ID', 'Ad Name'];
  const rows = [
    ['C', '1', 'S', '1', 'A'],
    ['C', '2', 'S', '1', 'A'],
    ['C（2）', '3', 'S', '1', 'A'],
  ];
  const r = E.ensureUniqueAdNames(H, rows, { suffix: 'paren' });
  const names = r.rows.map((x) => x[0]);
  check('改名避开表里已有的 C（2）', names[1] !== 'C（2）', JSON.stringify(names));
  check('三个系列名互不相同', new Set(names).size === 3, JSON.stringify(names));
  check('原本就叫 C（2） 的那个没被动', names[2] === 'C（2）', JSON.stringify(names));
}
/* 链接替换默认只动链接列，正文/广告名里的同名字串不许改 */
{
  const H = ['Ad Name', 'Body', 'Link'];
  const rows = [['shop.example.com', 'see shop.example.com for details', 'https://shop.example.com/a']];
  const r = E.replaceLinks(H, rows, [{ from: 'shop.example.com', to: 'new.example.com' }]);
  check('链接列被替换', r.rows[0][2] === 'https://new.example.com/a', r.rows[0][2]);
  check('广告名里的域名没被动', r.rows[0][0] === 'shop.example.com', r.rows[0][0]);
  check('正文里的域名没被动', r.rows[0][1] === 'see shop.example.com for details', r.rows[0][1]);
  check('返回里带出链接列清单', r.linkColumns.join(',') === 'Link', JSON.stringify(r.linkColumns));
  check('认不出链接列时才允许扫全表',
    E.replaceLinks(['Text'], [['shop.example.com']], [{ from: 'shop.example.com', to: 'x' }]).noLinkColumns === true);
}

/* [13] 固定语言的文案、标题与说明：老大截图里「标题出不来 / 说明和正文一样 / 固定语言不随机」 */
{
  const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language', 'Title', 'Body', 'Link Description',
    'Additional Language 1', 'Additional Title 1', 'Additional Body 1', 'Additional Link Description 1'];
  const rows = [['C1', 'S1', 'A1', 'Malay', '旧标题', '旧正文', '旧说明',
    'Ukrainian', '夜桜の契約', 'この街の古寺には、夜にだけ咲く桜がある。', '日文说明']];

  const r = E.applyCopy(H, rows, {}, { seed: 7, fallback: true, topUpShort: true, titleFromPool: true });
  const o = r.rows[0];
  const cell = (i) => String(o[i] == null ? '' : o[i]);
  check('固定语言位也写文案（不再照搬原表那一条）', cell(4) !== '旧标题' && cell(5) !== '旧正文', cell(4));
  check('固定语言位的标题来自该语言，不是抓来的日文', !/[\u3040-\u30ff\u4e00-\u9fff]/.test(cell(8)), cell(8));
  check('说明不会和正文一模一样', cell(5) !== cell(6) && cell(6).length > 20, `body=${cell(5).length} desc=${cell(6).length}`);
  check('抓来的日文正文被换成本语言的文案', !/[\u3040-\u30ff]/.test(cell(9)), cell(9).slice(0, 20));

  const kept = E.preservePinnedLanguage(H, rows, r.rows, 'Malay', { skipCopy: true })[0];
  check('固定语言整版搬回时不再覆盖文案', String(kept[4]) === cell(4), String(kept[4]));
  check('固定语言整版搬回仍保住语言位', String(kept[3]) === 'Malay', String(kept[3]));

  const json = E.cleanCandidates(['{"slip":{"id":98,"advice":"It\'s always the quiet ones."}}', 'A quiet street at dusk, nothing else around.']);
  check('JSON 片段不会被当成文案', json.length === 1 && json[0].indexOf('advice') < 0, JSON.stringify(json));

  const ex = E.extractCopyCandidates('{"slip":{"id":98,"advice":"It is always the quiet ones."}}');
  check('advice 字段能被认成正文', ex.mode === 'json' && ex.items.some((s) => /quiet ones/.test(s)), JSON.stringify(ex));

  /* 说明不能是正文的前缀——老大第二次截图里两栏开头一字不差 */
  let prefixHit = 0; let emptyHit = 0; let n2 = 0;
  ['Latvian', 'Portuguese', 'Greek', 'Dutch', 'Croatian', 'Welsh', 'Indonesian', 'Malay'].forEach((lang) => {
    for (let s = 0; s < 6; s++) {
      const c = E.offlineCopyFor(lang, s * 977 + 13);
      if (!c) continue;
      n2++;
      if (!c.desc) { emptyHit++; continue; }
      if (c.body.indexOf(c.desc) === 0 || c.desc === c.body) prefixHit++;
    }
  });
  check('说明不是正文的开头那截（两种语言各抽 6 条都能分开）', n2 > 0 && prefixHit === 0, `样本 ${n2} 条，前缀重合 ${prefixHit}`);
  check('说明不会空着', emptyHit === 0, `空 ${emptyHit}/${n2}`);
}

/* [14] 语言与素材的随机性：老大「好几个相同语言连在一起」「随机素材也要随机性大一点」 */
{
  const POOL = E.LANG_POOL.filter((l) => l !== 'Latin');
  const H = ['Ad Name', 'Default Language', 'Additional Language 1', 'Additional Language 2', 'Additional Language 3'];
  const rs = [];
  for (let i = 0; i < 56; i++) {
    rs.push(['Ad ' + i, POOL[i % POOL.length], POOL[(i + 1) % POOL.length], POOL[(i + 2) % POOL.length], POOL[(i + 3) % POOL.length]]);
  }
  const rr = E.randomizeLanguages(H, rs, { pool: POOL.join('\n'), slotsMax: 4, seed: 12345, skipCopyCheck: true });
  let sameAdj = 0;
  let overlap = 0;
  for (let i = 1; i < rr.rows.length; i++) {
    const a = new Set(rr.rows[i - 1].slice(1).filter(Boolean));
    const b = new Set(rr.rows[i].slice(1).filter(Boolean));
    const ov = [...b].filter((x) => a.has(x)).length;
    overlap += ov;
    if (ov === b.size) sameAdj++;
  }
  check('相邻两条广告的语言组合不会完全相同', sameAdj === 0, `相同 ${sameAdj} 条`);
  check('相邻两条广告平均重叠语种 ≤ 0.3 个', overlap / (rr.rows.length - 1) <= 0.3, (overlap / (rr.rows.length - 1)).toFixed(2));

  const mp = E.parseMediaPool(Array.from({ length: 20 }, (_, i) => String(9000000 + i)).join('\n'));
  const MH = ['Ad Name', 'Video ID', 'Video Thumbnail URL'];
  const mr = [];
  for (let i = 0; i < 56; i++) mr.push(['Ad ' + i, String(9000000 + (i % 7)), 'http://t/' + (i % 7)]);
  const mres = E.randomizeMedia(MH, mr, mp, { seed: 777, onlyEmpty: false });
  let sameMedia = 0;
  for (let i = 1; i < mres.rows.length; i++) if (mres.rows[i][1] === mres.rows[i - 1][1]) sameMedia++;
  const usedVideos = new Set(mres.rows.map((r) => r[1])).size;
  check('相邻两条广告不会用同一段视频', sameMedia === 0, `相邻相同 ${sameMedia}`);
  check('素材池会被铺开用，不会只用一小撮', usedVideos >= 15, `用到 ${usedVideos}/20`);
}
console.log('\n' + '─'.repeat(52));
console.log(fails ? `✗ ${fails} 项失败` : '✓ 导出逻辑专项全部通过');
