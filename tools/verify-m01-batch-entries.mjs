/* 01/workbench.js 里三个「导出前最后一哆嗦」：
     catalogKeep        目录列到底留不留
     batchEntryNames    分批文件的文件名（重名要加序号）
     buildBatchEntries  分批文件的内容与扩展名
   外加 buildDemoRows（示例数据的形状，演示不了重名/重复行就等于没有）
   跑：node tools/verify-m01-batch-entries.mjs */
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
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fails.push(name + '：期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：源码里没有「' + needle + '」');
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('源码里找不到：' + sig);
  let j = SRC.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const KEEP = sliceBalanced('function catalogKeep(headers, rows) {');
const NAMES = sliceBalanced('function batchEntryNames(plan) {');
const ENTRIES = sliceBalanced('function buildBatchEntries(plan) {');
const DEMO = sliceBalanced('function buildDemoRows() {');

/* ---- catalogKeep ---- */
function bootKeep(o) {
  const opts = o || {};
  const body = ['var state = __state;', 'var E = __E;', KEEP, 'return catalogKeep;'].join('\n');
  return new Function('__state', '__E', body)(
    { opts: opts.opts || {} },
    { detectCatalog: opts.detect || (() => ({ isCatalog: false, rows: 0 })) },
  );
}

/* ---- batchEntryNames + buildBatchEntries ---- */
function bootBatch(o) {
  const opts = o || {};
  const calls = { xlsx: 0, plain: [] };
  const E = {
    safeFileName: (n, max) => String(n).replace(/[\\/:*?"<>|]/g, '_').slice(0, max),
    buildXlsx: (headers, rows) => { calls.xlsx++; return new Uint8Array([1, 2, 3]); },
    serializePlain: (headers, rows, delim) => { calls.plain.push(delim); return 'h' + delim; },
  };
  const body = [
    'var E = __E;',
    'var TextEncoder = __TextEncoder;',
    NAMES, ENTRIES,
    'return { batchEntryNames, buildBatchEntries };',
  ].join('\n');
  const mod = new Function('__E', '__TextEncoder', body)(
    E,
    class { encode(s) { return new Uint8Array([...String(s)].map((c) => c.charCodeAt(0))); } },
  );
  return { mod, E, calls };
}

/* ---- buildDemoRows ---- */
function bootDemo() {
  return new Function(DEMO + '\nreturn buildDemoRows;')();
}

const OUT = (async () => {
  /* ================= [1] catalogKeep ================= */
  {
    const f = bootKeep({ opts: { catalogMode: 'keep' } });
    eq('[1] 强制保留就给 true', f(['Cat'], []), true);
  }
  {
    const f = bootKeep({ opts: { catalogMode: 'drop' } });
    eq('[1] 强制丢弃就给 false', f(['Cat'], []), false);
  }
  {
    let called = 0;
    const f = bootKeep({ detect: () => { called++; return { isCatalog: true, rows: 1 }; } });
    eq('[1] 自动模式走识别', f(['Cat'], [['1']]), true);
    eq('[1] 真的调了识别', called, 1);
  }
  {
    const f = bootKeep({ detect: () => ({ isCatalog: false, rows: 0 }) });
    eq('[1] 自动模式识别成非目录给 false', f(['Cat'], []), false);
  }
  {
    /* isCatalog 要求比例 ≥ 0.2：6 行里 1 行带目录值时是 false。
       拿它决定清不清会把源表信息删掉 —— auto 只看「有没有任何一行带目录引用」。 */
    const f = bootKeep({ detect: () => ({ isCatalog: false, rows: 1, ratio: 1 / 6, total: 6 }) });
    eq('[1] 稀疏目录行也算目录（不看比例）', f(['Cat'], [['1'], ['']]), true);
  }
  {
    let got = null;
    const f = bootKeep({ detect: (h, r) => { got = r; return { isCatalog: false, rows: 0 }; } });
    f(['Cat'], null);
    eq('[1] rows 是 null 时给空数组再识别', got, []);
  }
  {
    const f = bootKeep({ detect: () => ({ isCatalog: false, rows: 1, total: 6, ratio: 1 / 6 }) });
    eq('[1] 稀疏目录表未达 20% 也保留源目录引用', f(['Cat'], [['ref'], [''], [''], [''], [''], ['']]), true);
  }

  /* ================= [2] batchEntryNames ================= */
  {
    const { mod } = bootBatch();
    eq('[2] csv 扩展名', mod.batchEntryNames({ format: 'csv', batch: { batches: [{ name: 'A' }] } }), ['A_clean.csv']);
    eq('[2] tsv 扩展名', mod.batchEntryNames({ format: 'tsv', batch: { batches: [{ name: 'A' }] } }), ['A_clean.tsv']);
    eq('[2] xlsx 扩展名', mod.batchEntryNames({ format: 'xlsx', batch: { batches: [{ name: 'A' }] } }), ['A_clean.xlsx']);
  }
  {
    const { mod } = bootBatch();
    eq('[2] 三条批次各一个名字', mod.batchEntryNames({
      format: 'csv', batch: { batches: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] },
    }), ['A_clean.csv', 'B_clean.csv', 'C_clean.csv']);
  }
  {
    /* 清洗后撞名要加序号，否则 ZIP 里同名条目会互相覆盖 */
    const { mod } = bootBatch();
    eq('[2] 撞名加序号', mod.batchEntryNames({
      format: 'csv', batch: { batches: [{ name: 'A/B' }, { name: 'A:B' }, { name: 'A|B' }] },
    }), ['A_B_clean.csv', 'A_B_clean_2.csv', 'A_B_clean_3.csv']);
  }
  {
    const { mod } = bootBatch();
    eq('[2] 名字太长截到 36', mod.batchEntryNames({
      format: 'csv', batch: { batches: [{ name: 'x'.repeat(80) }] },
    }), ['x'.repeat(36) + '_clean.csv']);
  }
  {
    const { mod } = bootBatch();
    eq('[2] 空批次给空数组', mod.batchEntryNames({ format: 'csv', batch: { batches: [] } }), []);
  }

  /* ================= [3] buildBatchEntries ================= */
  {
    const { mod, calls } = bootBatch();
    const out = mod.buildBatchEntries({
      format: 'csv',
      headers: ['a'],
      batch: { batches: [{ name: 'A', rows: [['1']] }, { name: 'B', rows: [['2']] }] },
    });
    eq('[3] 每个批次一个条目', out.length, 2);
    eq('[3] 名字跟着批次走', out.map((e) => e.name), ['A_clean.csv', 'B_clean.csv']);
    eq('[3] csv 用逗号', calls.plain, [',', ',']);
    eq('[3] 内容是真的编码过的字节', Array.from(out[0].data), [...'h,'].map((c) => c.charCodeAt(0)));
    eq('[3] 没走 xlsx', calls.xlsx, 0);
  }
  {
    const { mod, calls } = bootBatch();
    mod.buildBatchEntries({ format: 'tsv', headers: ['a'], batch: { batches: [{ name: 'A', rows: [['1']] }] } });
    eq('[3] tsv 用制表符', calls.plain, ['\t']);
  }
  {
    const { mod, calls } = bootBatch();
    const out = mod.buildBatchEntries({ format: 'xlsx', headers: ['a'], batch: { batches: [{ name: 'A', rows: [['1']] }] } });
    eq('[3] xlsx 走 buildXlsx', calls.xlsx, 1);
    eq('[3] 不走纯文本', calls.plain, []);
    eq('[3] 名字是 xlsx', out[0].name, 'A_clean.xlsx');
  }
  {
    const { mod } = bootBatch();
    eq('[3] 没有批次给空数组', mod.buildBatchEntries({ format: 'csv', headers: [], batch: { batches: [] } }), []);
  }

  /* ================= [4] buildDemoRows ================= */
  {
    const rows = bootDemo()();
    /* 3 个系列：2 + 3 + 2 个组 → 广告数 2 + 3 + 2 组 × 各自 ads
       第一系列 3 组 × 2 广告 = 6；第二 2 组 × 3 = 6；第三 1 组 × 2 = 2 → 14 条 + 1 条重复 = 15 */
    eq('[4] 总行数', rows.length, 15);
    eq('[4] 最后一行是重复行', rows[14], rows[13]);
    eq('[4] 每行 20 列', rows.every((r) => r.length === 20), true);
    eq('[4] 有一组三条同名（演示名称唯一化）', rows.filter((r) => r[5] === 'Autumn 主推').length, 3);
    /* 14 条里 3 条同名（Autumn 主推），剩下 11 条各不同 → 12 种 */
    eq('[4] 其余广告名各不相同', new Set(rows.slice(0, 14).map((r) => r[5])).size, 12);
    eq('[4] 落地页都带 utm', rows.every((r) => r[18].indexOf('utm_campaign=') > 0), true);
    eq('[4] 行动号召统一 SHOP_NOW', rows.every((r) => r[19] === 'SHOP_NOW'), true);
    eq('[4] 系列只有三个', new Set(rows.map((r) => r[1])).size, 3);
  }

  /* ================= [5] 源码守护 ================= */
  {
    has('[5] 强制保留短路', KEEP, "if (mode === 'keep') return true;");
    has('[5] 强制丢弃短路', KEEP, "if (mode === 'drop') return false;");
    has('[5] 默认识别模式是 auto', KEEP, "state.opts.catalogMode || 'auto'");
    has('[5] rows 兜底空数组', KEEP, 'detectCatalog(headers, rows || [])');
    has('[5] 文件名清洗走 safeFileName', NAMES, 'E.safeFileName(b.name, 36)');
    has('[5] 撞名从 2 开始', NAMES, "for (var n = 2; used[name]; n++)");
    has('[5] 三种扩展名', NAMES, "plan.format === 'tsv' ? '.tsv' : (plan.format === 'csv' ? '.csv' : '.xlsx')");
    has('[5] 纯文本用 TextEncoder 编码', ENTRIES, 'new TextEncoder().encode(');
    has('[5] 每个条目都带 name 与 data', ENTRIES, 'return { name: names[i], data: data };');
    has('[5] xlsx 走 buildXlsx', ENTRIES, 'E.buildXlsx(plan.headers, b.rows)');
    has('[5] 纯文本按格式选分隔符', ENTRIES, "fmt === 'tsv' ? '\\t' : ','");
  }
})();

OUT.then(() => {
  reported = true;
  if (!fails.length) { console.log('✓ 分批与示例全部通过（' + pass + ' 项）'); return; }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 分批与示例：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
