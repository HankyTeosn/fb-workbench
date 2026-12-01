/* 查真表里跟出价有关的列都长什么样。
 * 用途：plan.js 只认 Campaign Bid Strategy，得知道真表里这一列到底有没有值。
 * 跑法：node tools/check-bid-cols.mjs <xlsx 路径>...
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

const COLS = [
  'Campaign Bid Strategy',
  'Ad Set Bid Strategy',
  'Bid Amount',
  'Campaign Daily Budget',
  'Ad Set Daily Budget',
  'Optimization Goal',
  'Creative Type',
];

const files = process.argv.slice(2);
if (!files.length) {
  console.log('用法：node tools/check-bid-cols.mjs <xlsx>...');
  process.exit(1);
}

for (const f of files) {
  const abs = path.resolve(f);
  if (!fs.existsSync(abs)) { console.log(abs + ' 不存在'); continue; }
  const parsed = await ctx.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(abs)));
  const hi = {};
  parsed.headers.forEach((h, i) => { hi[h] = i; });
  console.log('\n=== ' + path.basename(abs) + '（' + parsed.rows.length + ' 行 / ' + parsed.headers.length + ' 列）===');
  for (const c of COLS) {
    if (hi[c] === undefined) { console.log('  ' + c.padEnd(22) + ': （没有这列）'); continue; }
    const seen = new Map();
    parsed.rows.forEach((row) => {
      const v = String(row[hi[c]] == null ? '' : row[hi[c]]).trim();
      seen.set(v, (seen.get(v) || 0) + 1);
    });
    const desc = Array.from(seen.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([v, n]) => (v === '' ? '（空）×' + n : v + ' ×' + n))
      .join('  ');
    console.log('  ' + c.padEnd(22) + ': ' + (desc || '（无值）'));
  }
}
