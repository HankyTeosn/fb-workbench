/* 拿真 xlsx 跑一遍 buildPlan，只看出价相关的结论对不对。
 * 跑法：node tools/check-bid-plan.mjs <xlsx 路径>...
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
if (!files.length) { console.log('用法：node tools/check-bid-plan.mjs <xlsx>...'); process.exit(1); }

for (const f of files) {
  const abs = path.resolve(f);
  if (!fs.existsSync(abs)) { console.log(abs + ' 不存在'); continue; }
  const parsed = await ctx.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(abs)));
  const plan = ctx.FBImportPlan.buildPlan({ headers: parsed.headers, rows: parsed.rows }, {});
  console.log('\n=== ' + path.basename(abs) + ' ===');
  plan.campaigns.forEach((c) => {
    const s = c.adsets[0] || {};
    console.log('  系列「' + c.name + '」');
    console.log('    cbo=' + (c.dailyBudget ? 'Y(' + c.dailyBudget + ')' : 'N')
      + '  bid_strategy=' + (c.bidStrategy || '（空）')
      + (c.bidStrategyOrigin ? '  origin=' + c.bidStrategyOrigin : '')
      + (c.bidDowngraded ? '  downgraded=' + c.bidDowngraded : ''));
    console.log('    组0 「' + (s.name || '') + '」 bid_strategy=' + (s.bidStrategy || '（空）')
      + '  bid_amount=' + (s.bidAmount || 0) + '  bidNeed=' + (s.bidNeed || '-')
      + '  roas=' + (s.roasFloor || 0) + '  goal=' + (s.optimizationGoal || ''));
  });
  const bidWarn = plan.warnings.filter((w) => /2490487|Bid cap|Ad Set Bid Strategy|最低成本/.test(w));
  console.log('  出价相关提示 ' + bidWarn.length + ' 条');
  bidWarn.slice(0, 3).forEach((w) => console.log('    · ' + w.slice(0, 150)));
}
