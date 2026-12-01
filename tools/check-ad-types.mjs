/* 拿真 xlsx 跑一遍 buildPlan，只看「创意形态」认对了没有。
 *
 * 跑法：node tools/check-ad-types.mjs <xlsx 路径>...
 *
 * 为什么单独一个脚本：导入到户那条链路里，创意形态（普通链接 / 视频 / 图片 /
 * 帖子 / 目录 / 多语言）决定 creative 怎么组装。形态判错的表现特别隐蔽——
 * 广告能建出来、不报错，但变成了另一种广告。所以先看表的原始列有什么，
 * 再看 plan 判成了什么，两头对不上的地方就是 bug。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ctx = {
  TextDecoder, TextEncoder, Promise, console, Uint8Array, ArrayBuffer, DataView,
  Math, JSON, String, Number, Object, Array, parseInt, parseFloat, isNaN, Date, RegExp, Error,
};
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['01/lib/engine/00-ns.js', '01/lib/engine/40-xlsx.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
}
new Function('globalThis', fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8'))(ctx);

const files = process.argv.slice(2);
if (!files.length) { console.log('用法：node tools/check-ad-types.mjs <xlsx>...'); process.exit(1); }

/* 形态判定会读到的列，以及它们在不同 FB 导出器里的别名 */
const WATCH = [
  'Creative Type',
  'Post ID',
  'Object Story ID',
  'Story ID',
  'Object Store URL',
  'Product Catalog ID',
  'Product Set ID',
  'Template URL',
  'Format Option',
  'Degrees of Freedom Type',
  'Video ID',
  'Image Hash',
  'Link',
  'Call to Action',
  'Default Language',
];

function norm(h) {
  return String(h == null ? '' : h).trim().toLowerCase().replace(/[\s_()（）]/g, '');
}

function colIndex(headers) {
  const map = {};
  headers.forEach((h, i) => { map[norm(h)] = i; });
  return (name) => {
    const k = norm(name);
    return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : -1;
  };
}

function tally(values) {
  const m = new Map();
  values.forEach((v) => {
    const s = String(v == null ? '' : v).trim();
    const k = s === '' ? '（空）' : s.slice(0, 60);
    m.set(k, (m.get(k) || 0) + 1);
  });
  return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
}

for (const f of files) {
  const abs = path.resolve(f);
  if (!fs.existsSync(abs)) { console.log(abs + ' 不存在'); continue; }
  const parsed = await ctx.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(abs)));
  const headers = parsed.headers;
  const rows = parsed.rows;
  const ix = colIndex(headers);

  console.log('\n================ ' + path.basename(abs) + ' ================');
  console.log('行数 ' + rows.length + ' / 列数 ' + headers.length);

  console.log('\n--- 形态相关列 ---');
  for (const name of WATCH) {
    const i = ix(name);
    if (i < 0) { console.log('  『' + name + '』—— 表里没有这一列'); continue; }
    const top = tally(rows.map((r) => r[i])).slice(0, 4);
    console.log('  『' + name + '』 → ' + top.map((x) => x[0] + '×' + x[1]).join(' | '));
  }

  /* 多语言位：Additional Language 1..9 哪些列存在、哪些有值 */
  const langCols = [];
  for (let n = 1; n <= 9; n += 1) {
    const cname = 'Additional Language ' + n;
    const i = ix(cname);
    if (i < 0) continue;
    const filled = rows.filter((r) => String(r[i] || '').trim()).length;
    langCols.push(cname + (filled ? '×' + filled : '（全空）'));
  }
  console.log('  多语言位 → ' + (langCols.length ? langCols.join(' | ') : '表里没有 Additional Language 列'));

  /* 有没有我们完全不认识的列——认不出的列往往是新形态的线索 */
  const known = new Set(WATCH.map(norm));
  const extra = headers.filter((h) => {
    const k = norm(h);
    return k && !known.has(k) && /post|catalog|product|template|format|language|creative|object|story|degree/i.test(k);
  });
  if (extra.length) console.log('  形态相关但没在监视表里的列 → ' + extra.join(' | '));

  /* 帖子广告的归属：Story ID 只是「post id 那一段」，完整的 object_story_id 是
     <pageId>_<postId>。pageId 只能从 Permalink 这类地方扣出来，所以先把
     Permalink 里出现的 page 号统计出来，跟 Link Object ID 对不对得上，
     一眼就能看出「这条帖子到底属于哪个主页」。 */
  const iPerm = ix('Permalink');
  const iStory = ix('Story ID');
  const iLinkObj = ix('Link Object ID');
  if (iPerm >= 0) {
    const pages = new Map();
    rows.forEach((r) => {
      const u = String(r[iPerm] || '');
      const m = /facebook\.com\/(\d{8,})/.exec(u);
      if (!m) return;
      const st = iStory >= 0 ? String(r[iStory] || '').replace(/^[a-z]{1,3}:\s*/i, '') : '';
      const lo = iLinkObj >= 0 ? String(r[iLinkObj] || '').replace(/^[a-z]{1,3}:\s*/i, '') : '';
      const key = m[1] + ' ← linkObject=' + (lo || '—') + ' story=' + (st || '—');
      pages.set(key, (pages.get(key) || 0) + 1);
    });
    console.log('  Permalink 里的主页号 →');
    Array.from(pages.entries()).slice(0, 6).forEach(([k, n]) => console.log('    ' + k + ' ×' + n));
  }

  if (process.env.M06_DUMP_COLS) {
    console.log('\n--- 全部列名（' + headers.length + '）---');
    headers.forEach((h, i) => console.log('  [' + i + '] ' + h));
  }

  /* 打印某一行的全部非空单元格。422 列的表光看列名猜不出值，
     而形态判定恰恰靠「哪一列有值」——这是最快看清一条广告真实形态的办法。
     跑法：M06_ROW=0 node tools/check-ad-types.mjs <xlsx> */
  if (process.env.M06_ROW != null && process.env.M06_ROW !== '') {
    const rn = Number(process.env.M06_ROW) || 0;
    const row = rows[rn];
    if (!row) { console.log('\n第 ' + rn + ' 行不存在'); continue; }
    console.log('\n--- 第 ' + rn + ' 行非空单元格 ---');
    headers.forEach((h, i) => {
      const v = String(row[i] == null ? '' : row[i]).trim();
      if (v) console.log('  ' + h + ' = ' + (v.length > 90 ? v.slice(0, 90) + '…' : v));
    });
  }

  const plan = ctx.FBImportPlan.buildPlan({ headers, rows }, {});
  console.log('\n--- buildPlan 判定 ---');
  console.log('  stats: ' + JSON.stringify(plan.stats));
  let shown = 0;
  plan.campaigns.forEach((c, ci) => {
    c.adsets.forEach((s, si) => {
      s.ads.forEach((ad, ai) => {
        if (shown >= 12) return;
        shown += 1;
        console.log('  [' + ci + '/' + si + '/' + ai + '] kind=' + (ad.kind || '（空=认不出）')
          + '  name=' + String(ad.name || '').slice(0, 24)
          + (ad.postId ? '  postId=' + ad.postId : '')
          + (ad.catalogId ? '  catalog=' + ad.catalogId : '')
          + (ad.productSetId ? '  set=' + ad.productSetId : '')
          + (ad.videoId ? '  video=' + ad.videoId : '')
          + (ad.imageHash ? '  img=' + ad.imageHash : '')
          + (ad.pageId ? '  page=' + ad.pageId : '')
          + (ad.postOwner ? '  owner=' + ad.postOwner : '')
          + '  langs=' + (ad.languages || []).length
          + '  link=' + (ad.link ? 'Y' : 'N'));
      });
    });
  });

  const typeWarn = plan.warnings.filter((w) => /认不出创意形态|帖子广告|目录|Product Set|视频广告但/.test(w));
  console.log('\n--- 形态相关提示 ' + typeWarn.length + ' 条 ---');
  typeWarn.slice(0, 8).forEach((w) => console.log('  · ' + w.slice(0, 220)));
  console.log('\n--- 全部提示 ' + plan.warnings.length + ' 条 ---');
  plan.warnings.slice(0, 6).forEach((w) => console.log('  · ' + w.slice(0, 220)));
}
