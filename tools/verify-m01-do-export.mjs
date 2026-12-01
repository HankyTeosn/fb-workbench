/* 2.5.164 doExport：真正的导出动作（56 行）。
   错了的表现：导出两个文件 / 文件名把路径写进去 / .csv 存成 .txt /
   下载失败还报成功 / 浏览器没确认却把一次性规则清掉 / 一次失败后永远导不出。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 200)) + ' 里没有 ' + JSON.stringify(needle));
}
function lacks(name, hay, needle) {
  if (String(hay).indexOf(needle) < 0) { pass++; return; }
  fails.push(name + '：不该有 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0, started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const FN = sliceBalanced('  async function doExport(plan) {');

/* 记录所有 Blob 的构造参数 */
const blobs = [];

function boot(o) {
  o = o || {};
  const calls = {
    toast: [], downloads: [], stores: [], linked: [], queue: [], render: 0, timers: [],
  };
  const state = {
    linkPairs: (o.linkPairs || []).slice(),
    lastExport: null,
  };
  const E = {
    serializePlain: (h, r, d) => { calls.serialized = { h: h.slice(), rows: r.length, d: d }; return 'plain-body'; },
    buildXlsx: (h, r) => { calls.xlsx = { h: h.slice(), rows: r.length }; return 'xlsx-body'; },
    buildZip: (entries) => { calls.zip = entries.map((e) => e.name); return 'zip-body'; },
  };
  const U = {
    downloadBlob: (name, blob) => {
      calls.downloads.push({ name, blob });
      if (o.downloadThrows) return Promise.reject(new Error('网络断了'));
      return Promise.resolve(o.download || { ok: true, confirmed: true });
    },
  };
  const store = { set: (v) => { calls.stores.push(v); return Promise.resolve(); } };
  const body = 'var exporting = __exp;\n'
    + 'var state = __state, E = __E, U = __U, store = __store;\n'
    + 'var toast = __toast, renderExport = __render, buildBatchEntries = __batch;\n'
    + 'var currentConfig = __cfg;\n'
    + 'var addQueueItem = __queue, renderLinkPairs = __rlp, saveLast = __saveLast;\n'
    + 'var importGeneration = __gen, recompute = __recompute, setTimeout = __setTimeout;\n'
    + FN + '\nreturn { run: doExport, getExp: function () { return exporting; } };';
  const mod = new Function(
    '__exp', '__state', '__E', '__U', '__store', '__toast', '__render', '__batch',
    '__queue', '__rlp', '__saveLast', '__gen', '__recompute', '__setTimeout', '__cfg', body,
  )(
    !!o.exporting,
    state, E, U, store,
    (m, t, ms) => calls.toast.push([m, t, ms]),
    () => { calls.render++; },
    (p) => (o.batchEntries || [{ name: 'a.tsv' }, { name: 'b.tsv' }]),
    (n, p) => calls.queue.push([n, p.rows.length]),
    () => calls.linked.push(1),
    () => calls.savedLast = true,
    o.gen === undefined ? 3 : o.gen,
    () => calls.recompute = (calls.recompute || 0) + 1,
    (fn, ms) => calls.timers.push(ms),
    () => ({ linkPairs: state.linkPairs.map((p) => ({ from: p.from, to: p.to })) }),
  );
  return { mod, calls, state, E };
}

function planOf(o) {
  o = o || {};
  return {
    fileName: o.fileName === undefined ? 'clean_ads' : o.fileName,
    headers: o.headers || ['Ad Name', 'Body'],
    rows: o.rows || [['A', 'x'], ['B', 'y']],
    format: o.format || 'csv',
    batch: o.batch || null,
    linkPairs: o.linkPairs || [],
    importGeneration: o.gen === undefined ? 3 : o.gen,
  };
}

function drive(p) { return p.then(() => null, () => null); }

/* ========== [1] 重入 ========== */
{
  const b = boot({ exporting: true });
  const before = b.calls.render;
  const p = b.mod.run(planOf());
  eq('[1] 正在导出就直接返回', b.calls.downloads.length, 0);
  eq('[1] 也不重画', b.calls.render, before);
  drive(p);
  eq('[1] 拿到的还是 Promise', typeof p.then, 'function');
}

/* ========== [2] 开始与收尾都重画 ========== */
{
  const b = boot({});
  await drive(b.mod.run(planOf()));
  eq('[2] 开始与收尾各重画一次', b.calls.render, 2);
  eq('[2] 收尾把 exporting 放开', b.mod.getExp(), false);
}

/* ========== [3] 文件名 ========== */
{
  const b = boot({});
  await drive(b.mod.run(planOf({ fileName: 'A/B:C*D?E"F<G>H|I' })));
  eq('[3] 非法字符换成下划线', b.calls.downloads[0].name, 'A_B_C_D_E_F_G_H_I_clean.csv');
}
{
  const b = boot({});
  await drive(b.mod.run(planOf({ fileName: '   ' })));
  eq('[3] 全是空格不会被 trim（现状：只换非法字符）', b.calls.downloads[0].name, '   _clean.csv');
}
{
  const b = boot({});
  await drive(b.mod.run(planOf({ fileName: '我的表' })));
  eq('[3] 正常名字不加工', b.calls.downloads[0].name, '我的表_clean.csv');
}

/* ========== [4] 四种格式的分流 ========== */
{
  const b = boot({});
  await drive(b.mod.run(planOf({ format: 'csv' })));
  eq('[4] csv 走 serializePlain', b.calls.serialized.d, ',');
  eq('[4] csv 扩展名', b.calls.downloads[0].name, 'clean_ads_clean.csv');
  eq('[4] csv 的 MIME', b.calls.downloads[0].blob.type, 'text/csv;charset=utf-8');
}
{
  const b = boot({});
  await drive(b.mod.run(planOf({ format: 'tsv' })));
  eq('[4] tsv 用制表符', b.calls.serialized.d, '\t');
  eq('[4] tsv 扩展名', b.calls.downloads[0].name, 'clean_ads_clean.tsv');
  eq('[4] tsv 的 MIME 必须写对（不然存成 .txt）', b.calls.downloads[0].blob.type, 'text/tab-separated-values;charset=utf-8');
}
{
  const b = boot({});
  await drive(b.mod.run(planOf({ format: 'xlsx' })));
  eq('[4] xlsx 走 buildXlsx', typeof b.calls.xlsx, 'object');
  eq('[4] xlsx 扩展名', b.calls.downloads[0].name, 'clean_ads_clean.xlsx');
  eq('[4] xlsx 的 MIME', b.calls.downloads[0].blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}
{
  const b = boot({});
  await drive(b.mod.run(planOf({ format: 'tsv', batch: { batches: [1, 2, 3] } })));
  eq('[4] 分批走 buildZip', b.calls.zip.length, 2);
  eq('[4] 分批文件名带批次数与包内格式', b.calls.downloads[0].name, 'clean_ads_分批2批_TSV.zip');
  eq('[4] 分批的 MIME', b.calls.downloads[0].blob.type, 'application/zip');
}
{
  const b = boot({ batchEntries: [] });
  await drive(b.mod.run(planOf({ batch: { batches: [] } })));
  eq('[4] 零批次也照样打包', b.calls.downloads[0].name, 'clean_ads_分批0批_CSV.zip');
}

/* ========== [5] 下载结果 ========== */
{
  const b = boot({ download: { ok: false, error: '磁盘满了' } });
  await drive(b.mod.run(planOf()));
  has('[5] 下载失败要报原因', JSON.stringify(b.calls.toast), '导出失败：磁盘满了');
  eq('[5] 失败不写 state', b.state.lastExport, null);
  eq('[5] 失败不存盘', b.calls.stores.length, 0);
  eq('[5] 失败不进下载记录', b.calls.queue.length, 0);
  eq('[5] 失败也要放开 exporting', b.mod.getExp(), false);
}
{
  const b = boot({ download: { ok: false } });
  await drive(b.mod.run(planOf()));
  has('[5] 没给原因就说下载失败', JSON.stringify(b.calls.toast), '导出失败：下载失败');
}
{
  const b = boot({ downloadThrows: true });
  await drive(b.mod.run(planOf()));
  has('[5] 抛异常也报', JSON.stringify(b.calls.toast), '导出失败：网络断了');
  eq('[5] 抛异常也放开 exporting', b.mod.getExp(), false);
}

/* ========== [6] 浏览器没给完成确认 ========== */
{
  const b = boot({ download: { ok: true, confirmed: false }, linkPairs: [{ from: 'a', to: 'b' }] });
  const p = planOf({ linkPairs: [{ from: 'a', to: 'b' }] });
  await drive(b.mod.run(p));
  has('[6] 说清楚没确认', JSON.stringify(b.calls.toast), '浏览器未提供完成确认');
  has('[6] 说明规则保留着', JSON.stringify(b.calls.toast), '一次性规则已保留');
  eq('[6] 没确认就不写 state', b.state.lastExport, null);
  eq('[6] 没确认就不清规则', b.state.linkPairs.length, 1);
  eq('[6] 没确认也不重算', b.calls.recompute || 0, 0);
}

/* ========== [7] 成功之后 ========== */
{
  const b = boot({});
  const p = planOf({ fileName: '表' });
  await drive(b.mod.run(p));
  eq('[7] 记进 state', b.state.lastExport, p);
  eq('[7] 存盘记名字与行数', b.calls.stores[0]['m01.lastExport'].name, '表_clean.csv');
  eq('[7] 存盘记行数', b.calls.stores[0]['m01.lastExport'].rows, 2);
  eq('[7] 进下载记录', b.calls.queue, [['表_clean.csv', 2]]);
  has('[7] 成功提示带文件名', JSON.stringify(b.calls.toast), '已保存到下载目录：表_clean.csv');
}

/* ========== [8] 分批的额外提醒 ========== */
{
  const b = boot({});
  await drive(b.mod.run(planOf({ batch: { batches: [1, 2] } })));
  has('[8] 分批要提醒间隔', JSON.stringify(b.calls.toast), '间隔 20-30 分钟');
  has('[8] 带上风控码', JSON.stringify(b.calls.toast), '#1487470');
}
{
  const b = boot({});
  await drive(b.mod.run(planOf()));
  lacks('[8] 不分批不提醒', JSON.stringify(b.calls.toast), '间隔 20-30 分钟');
}

/* ========== [9] 一次性替换规则的清理 ========== */
{
  const b = boot({ linkPairs: [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }] });
  await drive(b.mod.run(planOf({ linkPairs: [{ from: 'a', to: 'b' }] })));
  eq('[9] 只清这次用过的', b.state.linkPairs, [{ from: 'c', to: 'd' }]);
  eq('[9] 清完重画规则', b.calls.linked.length, 1);
  eq('[9] 清完立刻落盘（不走 400ms 防抖）', b.calls.stores.filter((s) => s && s['m01.lastConfig']).length, 1);
  eq('[9] 没走那个防抖的 saveLast', !!b.calls.savedLast, false);
  eq('[9] 清完 150ms 后重算', b.calls.timers, [150]);
}
{
  const b = boot({ linkPairs: [{ from: 'a', to: 'b' }], gen: 4 });
  await drive(b.mod.run(planOf({ linkPairs: [{ from: 'a', to: 'b' }], gen: 3 })));
  eq('[9] 换了文件就不清（生成号对不上）', b.state.linkPairs.length, 1);
  eq('[9] 也不重画', b.calls.linked.length, 0);
}
{
  const b = boot({ linkPairs: [{ from: 'a', to: 'b' }] });
  await drive(b.mod.run(planOf({ linkPairs: [] })));
  eq('[9] 这份导出没用规则就不清', b.state.linkPairs.length, 1);
}
{
  const b = boot({ linkPairs: [] });
  await drive(b.mod.run(planOf({ linkPairs: [{ from: 'a', to: 'b' }] })));
  eq('[9] 本来就没有规则也不报错', b.state.linkPairs.length, 0);
  eq('[9] 没有就不重画', b.calls.linked.length, 0);
}

/* ========== [10] 源码守护 ========== */
const guards = [
  ['[10] 重入守卫在最前', () => FN.indexOf('if (exporting) return;') < FN.indexOf('exporting = true;')],
  ['[10] 先置位再重画', () => FN.indexOf('exporting = true;') < FN.indexOf('renderExport();')],
  ['[10] finally 里放开', () => /finally\s*\{[^}]*exporting = false;/.test(FN)],
  ['[10] 文件名过滤非法字符', () => FN.indexOf("replace(/[\\\\/:*?\"<>|]/g, '_')") >= 0],
  ['[10] tsv 用制表符', () => FN.indexOf("plan.format === 'tsv' ? '\\t' : ','") >= 0],
  ['[10] csv 的 MIME 是 text/csv', () => FN.indexOf("'text/csv;charset=utf-8'") >= 0],
  ['[10] 没有一处用 text/plain 做 MIME', () => FN.indexOf("type: 'text/plain'") < 0],
  ['[10] 下载结果要检查 ok', () => FN.indexOf('if (!result.ok) throw new Error') >= 0],
  ['[10] 没确认时先 return', () => FN.indexOf('一次性规则已保留') < FN.indexOf('state.lastExport = plan;')],
  ['[10] 只清 generation 对得上的', () => FN.indexOf('plan.importGeneration === importGeneration') >= 0],
  ['[10] 只清这次用过的', () => FN.indexOf('plan.linkPairs.some(') >= 0],
  ['[10] 清完 150ms 重算', () => FN.indexOf('setTimeout(recompute, 150)') >= 0],
  ['[10] 分批提醒带风控码', () => FN.indexOf('#1487470') >= 0],
];
for (const [name, probe] of guards) {
  if (probe()) { pass++; } else { fails.push(name); }
}

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 导出动作：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 导出动作全部通过（' + pass + ' 项）');
