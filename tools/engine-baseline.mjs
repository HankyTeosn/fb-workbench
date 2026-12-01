/**
 * engine 回归基准：把 lib/engine.js 的完整导出流水线跑一遍，输出结构指纹。
 *
 * 用途：engine.js 拆分为 lib/engine/*.js 前后各跑一次，
 *       指纹必须完全一致（xlsx / csv / 分析树 / 校验结果）。
 *       任何跨文件引用漏掉都会在这里炸掉，而不是在用户点「导出」时炸掉。
 *
 * 用法：
 *   node tools/engine-baseline.mjs                 # 打印指纹
 *   node tools/engine-baseline.mjs --write         # 写入 tools/engine-baseline.json
 *   node tools/engine-baseline.mjs --compare       # 与 json 比对，不一致 exit 1
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const EXT = join(ROOT, '01');
const SNAP = join(HERE, 'engine-baseline.json');

/* ---------- 加载 engine：单文件优先，拆包后回落到 lib/engine/ ---------- */
async function loadEngine() {
  const single = join(EXT, 'lib', 'engine.js');
  if (existsSync(single)) {
    const m = await import('file://' + single.replace(/\\/g, '/'));
    return m.default || globalThis.FBAdCleaner;
  }
  const dir = join(EXT, 'lib', 'engine');
  const parts = readFileSync(join(dir, 'index.txt'), 'utf8')
    .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  for (const p of parts) {
    const f = join(dir, p);
    await import('file://' + f.replace(/\\/g, '/'));
  }
  return globalThis.FBAdCleaner;
}

/* ---------- 固定夹具：覆盖 ID 列 / 素材列 / 重名 / 链接 / 多语言 ---------- */
const HEADERS = [
  'Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name',
  'Status', 'Objective', 'Buying Type', 'Budget', 'Budget Type', 'Schedule Start', 'Schedule End',
  'Link Object ID', 'Product Catalog ID', 'Image Hash', 'Video ID', 'Video Thumbnail URL',
  'Custom Audiences', 'Excluded Custom Audiences', 'Instagram Account ID',
  'Title', 'Body', 'Call to Action', 'Website URL', 'Display Link', 'URL Tags',
  'Beneficiary', 'Payer', 'Product Set ID', 'Conversion Tracking Pixels'
];

function row(i, over) {
  const base = {
    'Campaign ID': '1202000000' + String(100000 + i),
    'Campaign Name': '活动 ' + (i % 7 === 0 ? '夏季促销 #' + i : 'Autumn Sale ' + i),
    'Ad Set ID': '1203000000' + String(200000 + i),
    'Ad Set Name': '广告组 ' + (i % 5),
    'Ad ID': '1204000000' + String(300000 + i),
    'Ad Name': i % 9 === 0 ? '重复广告名' : '广告 ' + i,
    'Status': i % 3 === 0 ? 'PAUSED' : 'ACTIVE',
    'Objective': i % 2 === 0 ? 'OUTCOME_SALES' : 'OUTCOME_TRAFFIC',
    'Buying Type': 'AUCTION',
    'Budget': String(1000 + i * 10),
    'Budget Type': 'DAILY',
    'Schedule Start': '2026-01-01T00:00:00+0800',
    'Schedule End': '2026-02-01T00:00:00+0800',
    'Link Object ID': '90000' + i,
    'Product Catalog ID': '70000' + i,
    'Image Hash': 'a'.repeat(32),
    'Video ID': '8000' + i,
    'Video Thumbnail URL': 'https://scontent.example.com/thumb' + i + '.jpg',
    'Custom Audiences': '60000' + i,
    'Excluded Custom Audiences': '',
    'Instagram Account ID': '17841' + i,
    'Title': '标题, 含逗号 ' + i,
    'Body': '正文 "带引号"\n以及换行 ' + i,
    'Call to Action': 'SHOP_NOW',
    'Website URL': 'https://shop.example.com/p/' + i + '?utm_source=fb',
    'Display Link': 'shop.example.com',
    'URL Tags': 'utm_medium=cpc&utm_campaign=c' + (i % 4),
    'Beneficiary': '受益人 ' + i,
    'Payer': '付款方 ' + i,
    'Product Set ID': '50000' + i,
    'Conversion Tracking Pixels': '40000' + i
  };
  return Object.assign(base, over || {});
}

function toCSV(headers, rows) {
  const q = (s) => {
    const v = s == null ? '' : String(s);
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };
  return [headers.map(q).join(',')]
    .concat(rows.map((r) => headers.map((h) => q(r[h])).join(',')))
    .join('\r\n');
}

const md5 = (b) => createHash('md5').update(b).digest('hex');

async function main() {
  const E = await loadEngine();
  if (!E) throw new Error('engine 未加载：FBAdCleaner 为空');

  const rowsIn = [];
  for (let i = 0; i < 120; i++) rowsIn.push(row(i));
  // 制造一批完全重复行，触发 dedupeRows
  for (let i = 0; i < 6; i++) rowsIn.push(Object.assign({}, rowsIn[i]));
  // 制造空 Ad Name，触发 ensureUniqueAdNames 补名
  rowsIn.push(row(999, { 'Ad Name': '' }));

  const csv = toCSV(HEADERS, rowsIn);

  const dec = E.decodeText(new TextEncoder().encode(csv));
  const delim = E.detectDelimiter(dec.text);
  const parsed = E.parseAuto(dec.text, delim);
  const tree = E.analyze({ headers: parsed.headers, rows: parsed.rows });
  const dd = E.dedupeRows(parsed.headers, parsed.rows);
  const uniq = E.ensureUniqueAdNames(parsed.headers, dd.rows, { prefix: '', startIndex: 1 });
  const adv = E.applyAdvanced(parsed.headers, uniq.rows, {
    trim: true,
    emptyToBlank: true,
    statusPaused: false,
    dateFormat: 'keep',
    budgetFactor: 1
  });
  const link = E.replaceLinks(parsed.headers, adv.rows, [
    { from: 'utm_source=fb', to: 'utm_source=meta' }
  ]);
  const ps = E.normalizeProductSet(parsed.headers, link.rows);
  const map = E.buildCleanMap(parsed.headers, { cleanDefault: true, cleanOptional: true });
  const set = E.cleanColumns(parsed.headers, map);
  const cleaned = ps.rows.map((r) => E.cleanRow(r, set));
  const issues = E.validateForImport(parsed.headers, cleaned);
  const dupNames = E.countDuplicateAdNames(parsed.headers, cleaned);
  const batchRes = E.batchRows(parsed.headers, cleaned, 'size', 50);
  const batches = batchRes.batches;
  const merged = E.mergeFiles([parsed.headers, parsed.headers], [cleaned, cleaned.slice(0, 3)]);
  const xlsx = E.buildXlsx(parsed.headers, cleaned);
  const xlsxBatched = batches.map((b) => E.buildXlsx(parsed.headers, b.rows));
  const zip = E.buildZip(
    batches.map((b) => ({ name: E.safeFileName(b.name) + '_clean.xlsx', data: E.buildXlsx(parsed.headers, b.rows) }))
  );
  const plain = E.serializePlain(parsed.headers, cleaned, delim);
  const rt = E.zipRead(zip);
  const cls = E.classifyColumns(parsed.headers);
  const media = E.countMediaRefs(parsed.headers, uniq.rows);   // 清洗后 ID 列已空，必须用清洗前统计
  const mediaCols = E.findMediaColumns(parsed.headers);

  /* 导出面快照：拆包后任何一个文件漏挂 E.xxx 都会在这里现形 */
  const api = Object.keys(E).filter((k) => !k.startsWith('__')).sort()
    .map((k) => k + ':' + typeof E[k]);   // __ 是分片内部通道，不算公开 API

  /* 全导出触达：每个函数都用安全参数调一次，只为暴露 ReferenceError / 未定义符号 */
  const TOUCH = {
    decodeText: () => E.decodeText(new Uint8Array([0xEF, 0xBB, 0xBF, 0x61])),
    detectDelimiter: () => E.detectDelimiter('a,b,c'),
    parseCSV: () => E.parseCSV('a,b\n1,2', ','),
    parseLenient: () => E.parseLenient('a,b\n1,2', ',', false),
    parseAuto: () => E.parseAuto('a,b\n1,2', ','),
    detectBlocky: () => E.detectBlocky('a,b\n1,2', ',', 2),
    repairBlocky: () => E.repairBlocky('a,b\n1,2', ',', ['a', 'b']),
    classifyColumns: () => E.classifyColumns(parsed.headers),
    analyze: () => E.analyze({ headers: parsed.headers, rows: parsed.rows.slice(0, 5) }),
    buildCleanMap: () => E.buildCleanMap(parsed.headers, { cleanDefault: true, cleanOptional: false }),
    cleanColumns: () => E.cleanColumns(parsed.headers, map),
    cleanRow: () => E.cleanRow(cleaned[0], set),
    serialize: () => E.serialize(parsed.headers, cleaned.slice(0, 3), ','),
    serializePlain: () => E.serializePlain(parsed.headers, cleaned.slice(0, 3), '\t'),
    validate: () => E.validate(parsed),
    buildXlsx: () => E.buildXlsx(parsed.headers, cleaned.slice(0, 3)),
    ensureUniqueAdNames: () => E.ensureUniqueAdNames(parsed.headers, parsed.rows.slice(0, 5), { suffix: 'num' }),
    dedupeRows: () => E.dedupeRows(parsed.headers, parsed.rows.slice(0, 5)),
    replaceLinks: () => E.replaceLinks(parsed.headers, cleaned.slice(0, 3), [{ from: 'a', to: 'b' }]),
    normalizeProductSet: () => E.normalizeProductSet(parsed.headers, uniq.rows.slice(0, 5)),
    countDuplicateAdNames: () => E.countDuplicateAdNames(parsed.headers, cleaned),
    batchRows: () => E.batchRows(parsed.headers, cleaned, 'campaign', 10),
    buildZip: () => E.buildZip([{ name: 'x.txt', data: new Uint8Array([1, 2, 3]) }]),
    safeFileName: () => E.safeFileName('a/b:c*?"<>|' + 'x'.repeat(120)),
    zipRead: () => E.zipRead(E.buildZip([{ name: 'x.txt', data: new Uint8Array([1, 2, 3]) }])),
    applyAdvanced: () => E.applyAdvanced(parsed.headers, cleaned.slice(0, 3), { trim: true, placements: 'facebook' }),
    validateForImport: () => E.validateForImport(parsed.headers, cleaned.slice(0, 5)),
    mergeFiles: () => E.mergeFiles([parsed.headers], [cleaned.slice(0, 2)]),
    findMediaColumns: () => E.findMediaColumns(parsed.headers),
    countMediaRefs: () => E.countMediaRefs(parsed.headers, uniq.rows.slice(0, 5))
  };
  const touch = Object.keys(TOUCH).sort().map((k) => {
    try { TOUCH[k](); return k + '=ok'; } catch (e) { return k + '=ERR:' + e.name + ':' + e.message; }
  });
  let xlsxParse = 'skip';
  try {
    const rt2 = await E.parseXlsx(xlsx);
    xlsxParse = 'ok:' + (rt2.headers || []).length + 'x' + (rt2.rows || []).length;
  } catch (e) { xlsxParse = 'ERR:' + e.name + ':' + e.message; }

  const fp = {
    api: api,
    touch: touch,
    xlsxParse: xlsxParse,
    encoding: dec.encoding,
    delimiter: delim,
    parse: { headers: parsed.headers.length, rows: parsed.rows.length, blocky: !!parsed.blocky },
    tree: {
      rowCount: tree.rowCount,
      campaigns: (tree.campaigns || []).length,
      colIdx: Object.keys(tree.colIdx || {}).length,
      keys: Object.keys(tree).sort()
    },
    classify: { required: cls.required.length, def: cls.defaultClean.length, opt: cls.optional.length },
    dedupe: { rows: dd.rows.length, removed: dd.removed == null ? null : dd.removed },
    unique: { rows: uniq.rows.length, renamed: (uniq.renamed || []).length },
    advanced: { rows: adv.rows.length },
    links: { replaced: link.replaced, changed: link.changed.length },
    productSet: { changed: (ps.changed || []).length },
    cleaned: { rows: cleaned.length, cols: cleaned[0] ? cleaned[0].length : 0 },
    issues: issues.map((i) => i.level + '|' + (i.column || '') + '|' + (i.row == null ? '' : i.row)),
    dupNames,
    batches: batches.map((b) => b.name + ':' + b.rows.length),
    batchTotal: batchRes.total,
    merged: { rows: merged.rows.length, files: merged.files, skipped: merged.skippedColumns },
    media: { rowCount: media.rowCount, columns: media.columns.length, found: mediaCols.length },
    md5: {
      csvIn: md5(csv),
      xlsx: md5(Buffer.from(xlsx)),
      xlsxBatched: md5(Buffer.concat(xlsxBatched.map((b) => Buffer.from(b)))),
      zip: md5(Buffer.from(zip)),
      plain: md5(plain),
      zipEntries: rt.map((e) => e.name + ':' + md5(Buffer.from(e.raw))).join(',')
    }
  };

  const text = JSON.stringify(fp, null, 2);
  if (process.argv.includes('--write')) {
    writeFileSync(SNAP, text + '\n', 'utf8');
    console.log('已写入基准：' + SNAP);
    return;
  }
  if (process.argv.includes('--compare')) {
    if (!existsSync(SNAP)) {
      console.error('缺少基准文件，请先运行 --write');
      process.exit(1);
    }
    const want = JSON.parse(readFileSync(SNAP, 'utf8'));
    /* 指纹里的 md5 是并发算出来的，对象键顺序每次可能不同；比对前先规范化键序，
       否则只是「row: plain/zip 谁先写进对象」就会误报不一致。 */
    const canon = (o) => (Array.isArray(o) ? o.map(canon)
      : (o && typeof o === 'object'
        ? Object.keys(o).sort().reduce((acc, k) => { acc[k] = canon(o[k]); return acc; }, {})
        : o));
    const a = JSON.stringify(canon(want), null, 2);
    const snapText = JSON.stringify(canon(fp), null, 2);
    if (a === snapText) {
      console.log('✓ engine 指纹与基准完全一致（' + fp.cleaned.rows + ' 行 / ' + fp.cleaned.cols + ' 列）');
      return;
    }
    const wl = a.split('\n'), tl = snapText.split('\n');
    const n = Math.max(wl.length, tl.length);
    console.error('✗ engine 指纹不一致：');
    for (let i = 0; i < n; i++) {
      if (wl[i] !== tl[i]) console.error('  行' + (i + 1) + '\n    基准: ' + wl[i] + '\n    当前: ' + tl[i]);
    }
    process.exit(1);
  }
  console.log(text);
}

main().catch((e) => {
  console.error('基准运行失败：' + e.message);
  process.exit(1);
});
