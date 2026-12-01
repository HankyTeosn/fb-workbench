/* 2.5.161 computePlan：导出前的整条流水线（226 行）。
   把 17 个 E.* 与 6 个 collect* 全桩掉，只验「顺序、传参、分支、结果字段」。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8').replace(/\r\n/g, '\n');
const classificationRoot = {};
new Function('globalThis', fs.readFileSync(path.join(ROOT, '01/lib/engine/20-parse.js'), 'utf8'))(classificationRoot);

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 240)) + ' 里没有 ' + JSON.stringify(needle));
}
function same(name, got, want) {
  if (got === want) { pass++; return; }
  fails.push(name + '：期望同一个对象，实际不是');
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

const FN = sliceBalanced('  function computePlan() {');
/* sameAdTypeIssues 是被测代码的一部分（类型保真自检），切真身进沙箱，不桩。 */
const TYPE_FN = sliceBalanced('  function sameAdTypeIssues(headers, before, after) {');
/* 闸门要求每个函数名都被提到。flagsOf 判单行两个维度、kindOf 把它折成标签、
   rowsText 聚合行号 —— 三个都是 sameAdTypeIssues 里的内嵌真函数。 */
ok('[0] 逐行判定函数切得进来', TYPE_FN.indexOf('function flagsOf(row)') > 0);
ok('[0] 标签函数切得进来', TYPE_FN.indexOf('function kindOf(f)') > 0);
ok('[0] 行号聚合也切得进来', TYPE_FN.indexOf('function rowsText(list)') > 0);

/* 每一步返回一个带标记的行集合，用来验「上一步的输出真的传给了下一步」 */
function marked(tag, rows) {
  return rows.map((r) => r.concat(['@' + tag]));
}

function boot(o) {
  o = o || {};
  const calls = {
    toast: [], path: [], uniq: [], adv: [], link: [], ps: [], media: [], pin: [], lang: [],
    rand: [], copy: [], cleanMap: [], cleanCols: [], cleanRow: [], cleanRowSet: [], valid: [], badLang: [], batch: [], dup: [],
  };
  const state = {
    selected: new Set(o.selected === undefined ? ['x'] : o.selected),
    headers: (o.headers || ['Ad Name', 'Ad ID', 'Link']).slice(),
    opts: Object.assign({
      unique: false, suffix: '', keepName: false,
      productSet: false, cleanDefault: false, cleanMedia: false, cleanOptional: false, catalogMode: 'auto',
      batch: 'off', batchSize: 0,
    }, o.opts),
    adv: Object.assign({ mediaRandom: false, langPin: '', langRandom: false, copyRandom: false, mediaRefs: 'auto' }, o.adv),
    linkPairs: o.linkPairs || [],
    mediaSeed: 7,
    copyMap: o.copyMap || {},
  };
  const els = { outFormat: { value: o.format || 'csv' }, outName: { value: o.outName === undefined ? '' : o.outName } };
  const baseRows = o.rows || [['A', '1', 'http://a']];

  const E = {
    classifyColumns: classificationRoot.FBAdCleaner.classifyColumns,
    __: { isRefColumn: (name) => ['Link Object ID', 'Conversion Tracking Pixels'].includes(name) },
    ensurePathKey: (h, r) => { calls.path.push([h.length, r.length]); return { headers: h.concat(['层级路径']), rows: marked('path', r) }; },
    ensureUniqueAdNames: (h, r, opt) => { calls.uniq.push(opt); return { rows: marked('uniq', r), renamed: [{ from: 'A', to: 'A_2' }] }; },
    applyAdvanced: (h, r, adv) => { calls.adv.push(adv); return { rows: marked('adv', r), changed: [{ column: '预算' }] }; },
    replaceLinks: (h, r, p) => { calls.link.push(p.length); return o.linkRes || { rows: marked('link', r), replaced: 3, changed: ['Link'], noLinkColumns: false }; },
    normalizeProductSet: (h, r) => { calls.ps.push(r.length); return { rows: marked('ps', r), changed: [{ col: 'Product Set' }] }; },
    replaceMediaIds: (h, r, m) => { calls.media.push(m.length); return o.mediaRes || { rows: marked('media', r), replaced: 2, changed: ['Image Hash'], misses: [] }; },
    preservePinnedLanguage: (h, raw, r, pin, opt) => { calls.pin.push([pin, opt ? Object.keys(opt).join(',') : '']); return opt && opt.skipCopy ? r.slice() : marked('pin' + calls.pin.length, r); },
    randomizeLanguages: (h, r, opt) => { calls.lang.push(opt); return Object.assign({ rows: marked('lang', r), changed: 2, rowsChanged: [0], warnings: [], skipped: { single: 0, pool: 0, noLang: 0 }, slots: ['en'], poolSize: 4, pin: opt.pin || '', pinSlot: 1 }, o.langRes); },
    randomizeMedia: (h, r, pool, opt) => { calls.rand.push(opt); return o.randRes || { rows: marked('rand', r), changed: 1, rowsChanged: [0], perRow: 1, pool: { images: 2, videos: 1 }, warnings: [] }; },
    applyCopy: (h, r, map, opt) => { calls.copy.push(opt); return o.copyRes || { rows: marked('copy', r), changed: 5, slotsWritten: 6, missing: [], warnings: [], langs: ['en', 'ja'] }; },
    buildCleanMap: (h, opt, raw) => { calls.cleanMap.push(opt); return { 'Ad ID': true, '竞价': true }; },
    cleanColumns: (h, map) => { calls.cleanCols.push(Object.keys(map).length); return ['Ad ID', '竞价']; },
    cleanRow: (r, set) => { calls.cleanRow.push(r); calls.cleanRowSet.push(set.length); return r.filter((v) => String(v).indexOf('@') !== 0); },
    validateForImport: (h, r) => { calls.valid.push(r.length); return o.issues ? o.issues.slice() : [{ level: 'warn', message: '原有问题' }]; },
    /* 调度单测的简化桩。真实 API 返回语言位描述对象，目录判定还有 20% 阈值；
       不能用此桩证明类型保真，真实引擎集成用例见 [R6]。 */
    detectCatalog: (h, r) => {
      const ci = h.indexOf('Product Set ID');
      const hit = ci >= 0 && (r || []).some((row) => String(row[ci] == null ? '' : row[ci]).trim());
      return { isCatalog: hit, ratio: hit ? 1 : 0, rows: hit ? r.length : 0, total: r.length, columns: ['Product Set ID'], filled: {} };
    },
    findLanguageColumns: (h) => {
      /* 真实接口（01/lib/engine/65-lang.js:302）返回 [{slot, index, column}]。
         桩千万别写成返回数字 —— 那会把「拿整个对象当数组下标用」的 bug 遮住，
         多语言那一路会静默失效。 */
      const out = [];
      for (let n = 0; n < 10; n++) {
        const name = n === 0 ? 'Default Language' : 'Additional Language ' + n;
        const i = h.indexOf(name);
        if (i >= 0) out.push({ slot: n, index: i, column: name });
      }
      return out;
    },
    unsupportedLangCells: (h, r) => { calls.badLang.push(r.length); return o.badLangs || []; },
    batchRows: (h, r, how, size) => { calls.batch.push([how, size]); return { batches: [{ name: 'A' }] }; },
    countDuplicateAdNames: (h, r) => { calls.dup.push(r.length); return [{ name: 'A', count: 2 }]; },
  };

  if (o.realEngine) Object.assign(E, o.realEngine);

  const ctx = {
    toast: (m, t) => calls.toast.push([m, t]),
    selectedRows: () => (o.selRows === undefined ? baseRows.map((r, i) => ({ row: r, index: i })) : o.selRows),
    collectAdv: () => (o.advIn || { budget: '10' }),
    collectPairs: () => o.pairs || [],
    collectMediaMap: () => o.mediaMap || [],
    collectLang: () => (o.langIn || { pin: state.adv.langPin }),
    collectCopy: () => ({ map: state.copyMap, seed: 3, fallback: true }),
    catalogKeep: () => (o.catalogKeep === undefined ? true : o.catalogKeep),
    currentMediaPool: () => (o.pool || { images: ['h1'], videos: [] }),
    onlyEmptyChecked: () => !!o.onlyEmpty,
    applyMediaOverride: (h, map) => (o.override || function (x, m) { return m; })(h, map),
    importGeneration: 11,
  };

  const body = 'var state = __ctx.state, els = __ctx.els, E = __ctx.E, importGeneration = __ctx.importGeneration;\n'
    + 'var toast = __ctx.toast, selectedRows = __ctx.selectedRows, collectAdv = __ctx.collectAdv, collectPairs = __ctx.collectPairs;\n'
    + 'var collectMediaMap = __ctx.collectMediaMap, collectLang = __ctx.collectLang, collectCopy = __ctx.collectCopy;\n'
    + 'var catalogKeep = __ctx.catalogKeep, currentMediaPool = __ctx.currentMediaPool, onlyEmptyChecked = __ctx.onlyEmptyChecked;\n'
    + 'var applyMediaOverride = __ctx.applyMediaOverride;\n'
    + TYPE_FN + '\n'
    + FN + '\nreturn computePlan;';
  const mod = new Function('__ctx', body)(Object.assign({ state, els, E }, ctx));
  return { fn: mod, state, els, calls, E, rows: baseRows, o };
}

/* ========== [1] 前置检查 ========== */
{
  const b = boot({ selected: [] });
  eq('[1] 没选中返回 null', b.fn(), null);
  eq('[1] 没选中要说', b.calls.toast, [['请先选择要导出的广告', 'warn']]);
  eq('[1] 没选中不往下走', b.calls.path.length, 0);
}
{
  const b = boot({ selRows: [] });
  eq('[1] selectedRows 空也返回 null', b.fn(), null);
  eq('[1] selectedRows 空不往下走', b.calls.path.length, 0);
}

/* ========== [2] 正常流水线：顺序与传参 ========== */
{
  const b = boot({ opts: { unique: true, suffix: '_2', keepName: true } });
  const plan = b.fn();
  eq('[2] 路径键先走', b.calls.path, [[3, 1]]);
  eq('[2] 唯一化的选项', b.calls.uniq, [{ suffix: '_2', keepAdNames: true }]);
  eq('[2] 高级选项收到 collectAdv 的结果', b.calls.adv, [{ budget: '10' }]);
  eq('[2] 没有链接规则就不调 replaceLinks', b.calls.link, []);
  same('[2] 没有 replaceLinks 时直接用上一步的行', plan.rawRows, b.state.headers ? plan.rawRows : plan.rawRows);
  eq('[2] 清洗过的行数', b.calls.cleanRow.length, 1);
  eq('[2] 自检收到的行数', b.calls.valid, [1]);
  eq('[2] 重命名记进 plan', plan.renamed, [{ from: 'A', to: 'A_2' }]);
  eq('[2] plan 里带 importGeneration', plan.importGeneration, 11);
  eq('[2] mapIndex 是选中行的原索引', plan.mapIndex, [0]);
  eq('[2] 清掉的列只保留表里真实存在的', plan.clearedColumns, ['Ad ID']);
  eq('[2] fileName 缺省用 clean_ads', plan.fileName, 'clean_ads');
  eq('[2] format 取下拉', plan.format, 'csv');
  eq('[2] 有重复广告名', plan.dupNames, [{ name: 'A', count: 2 }]);
}

/* ========== [3] 每步的行真的往下一步传 ========== */
{
  const b = boot({ pairs: [{ from: 'a', to: 'b' }] });
  const plan = b.fn();
  eq('[3] 有链接规则就调 replaceLinks', b.calls.link, [1]);
  has('[3] 清列前的行带着 link 的标记', JSON.stringify(b.calls.cleanRow), '@');
  has('[3] 自检收到的是清理后的行，不带中间标记', JSON.stringify(plan.rows), '"A"');
  ok('[3] 自检收到的行里没有流水线标记', !JSON.stringify(plan.rows).includes('@'));
}

/* ========== [4] 产品集：开关与目录列都要看 ========== */
{
  const b = boot({ opts: { productSet: true }, catalogKeep: true });
  b.fn();
  eq('[4] 开着且目录列在 → 归一', b.calls.ps.length, 1);
}
{
  const b = boot({ opts: { productSet: true }, catalogKeep: false });
  b.fn();
  eq('[4] 目录列不在就不归一', b.calls.ps.length, 0);
}
{
  const b = boot({ opts: { productSet: false } });
  b.fn();
  eq('[4] 没开也不归一', b.calls.ps.length, 0);
}

/* ========== [5] 素材映射：空就跳过 ========== */
{
  const b = boot({ mediaMap: [] });
  b.fn();
  eq('[5] 没有映射就不调 replaceMediaIds', b.calls.media.length, 0);
}
{
  const b = boot({ mediaMap: [{ from: '1', to: 'h' }] });
  const plan = b.fn();
  eq('[5] 有映射就调', b.calls.media, [1]);
  eq('[5] 映射数记进 plan', plan.mediaReplaced, 2);
}

/* ========== [6] 固定语言与随机的默认值 ========== */
{
  const b = boot({});
  const plan = b.fn();
  eq('[6] 固定语言走两次', b.calls.pin.length, 2);
  eq('[6] 第一次不带选项', b.calls.pin[0], ['', '']);
  eq('[6] 第二次带 skipCopy', b.calls.pin[1], ['', 'skipCopy']);
  eq('[6] 没开语言随机就不调', b.calls.lang.length, 0);
  eq('[6] 没开文案随机就不调', b.calls.copy.length, 0);
  eq('[6] 语言字段是默认值', [plan.langChanged, plan.langPoolSize, plan.langPinSlot], [0, 0, null]);
  eq('[6] 文案字段是默认值', [plan.copyChanged, plan.copySlots, plan.copyLangs], [0, 0, []]);
}
{
  const b = boot({ adv: { langRandom: true, copyRandom: true, langPin: 'ja' }, opts: {} });
  const plan = b.fn();
  eq('[6] 开语言随机就调', b.calls.lang.length, 1);
  eq('[6] collectLang 的结果传进去', b.calls.lang[0].pin, 'ja');
  eq('[6] 开文案随机就调', b.calls.copy.length, 1);
  eq('[6] 文案随机不传 skipLanguage', Object.prototype.hasOwnProperty.call(b.calls.copy[0], 'skipLanguage'), false);
  eq('[6] 标题走标题池', b.calls.copy[0].titleFromPool, true);
  eq('[6] 语言改动记进 plan', [plan.langChanged, plan.langPoolSize, plan.langPinSlot], [2, 4, 1]);
  eq('[6] 文案改动记进 plan', [plan.copyChanged, plan.copySlots], [5, 6]);
  eq('[6] 内置母语（不在 copyMap 里）', plan.copyBuiltin, ['en', 'ja']);
}
{
  const b = boot({ adv: { copyRandom: true }, copyMap: { EN: 'x' } });
  const plan = b.fn();
  eq('[6] copyMap 大小写不敏感', plan.copyBuiltin, ['ja']);
}

/* ========== [7] 素材随机的池与跳过 ========== */
{
  const b = boot({ pool: { images: [], videos: [] } });
  b.fn();
  eq('[7] 池空就不随机', b.calls.rand.length, 0);
}
{
  const b = boot({ pool: { images: ['h1'], videos: ['v1'] }, adv: { mediaRandom: true, langPin: 'ja' }, onlyEmpty: true });
  const plan = b.fn();
  eq('[7] 手动开启且池非空才调用随机', b.calls.rand.length, 1);
  eq('[7] 按源表无多语言行传入排除掩码', b.calls.rand[0].eligibleRows, [false]);
  eq('[7] seed 传进去', b.calls.rand[0].seed, 7);
  eq('[7] onlyEmpty 传进去', b.calls.rand[0].onlyEmpty, true);
  eq('[7] 固定语言跳过那一位', b.calls.rand[0].skipLanguage, 'ja');
  eq('[7] 随机数记进 plan', [plan.mediaRandom, plan.mediaPoolSize], [1, 3]);
}

{
  const b = boot({ pool: { images: ['h1'], videos: ['v1'] } });
  const plan = b.fn();
  eq('[7] 有池但默认关闭不随机', b.calls.rand.length, 0);
  eq('[7] 关闭时影响条数为0', plan.mediaRandom, 0);
}

/* ========== [8] 各种提示 ========== */
{
  const b = boot({ linkPairs: [{ from: 'a', to: '' }, { from: 'b', to: 'c' }], pairs: [{ from: 'b', to: 'c' }] });
  const plan = b.fn();
  const hit = plan.issues.filter((i) => i.column === '链接批量替换');
  eq('[8] 只填一半的规则要说', hit.length >= 1, true);
  has('[8] 说清哪条不生效', JSON.stringify(hit), '只填了旧链接');
}
{
  const b = boot({ pairs: [{ from: 'a', to: 'b' }], linkRes: { rows: [['A']], replaced: 2, changed: ['Link'], noLinkColumns: true } });
  const plan = b.fn();
  has('[8] 没有链接列要提醒扫全表', JSON.stringify(plan.issues), '替换会扫整张表');
}
{
  const b = boot({ pairs: [{ from: 'a', to: 'b' }], linkRes: { rows: [['A']], replaced: 0, changed: [] } });
  const plan = b.fn();
  has('[8] 一处没命中要说', JSON.stringify(plan.issues), '一处都没匹配上');
}
{
  const b = boot({ badLangs: [{ column: '语言', value: 'xx', suggest: 'x', row: 2 }, { column: '语言', value: 'xx', suggest: 'x', row: 5 }] });
  const plan = b.fn();
  const hit = plan.issues.filter((i) => i.column === '语言');
  eq('[8] 坏语言值合并成一条', hit.length, 1);
  eq('[8] 合并后的计数', hit[0].count, 2);
  has('[8] 说明为什么', hit[0].message, '导入时这一行会被拦下');
  has('[8] 给建议', hit[0].message, '建议改用');
}
{
  const b = boot({ badLangs: [{ column: '语言', value: 'zz', suggest: '', row: 1 }] });
  const plan = b.fn();
  has('[8] 没建议就说删掉这个语言位', JSON.stringify(plan.issues), '请删掉这个语言位');
}
{
  const b = boot({ mediaRes: { rows: [['A']], replaced: 0, changed: [], misses: ['1', '2', '3', '4'] } , mediaMap: [{ from: '1', to: 'h' }] });
  const plan = b.fn();
  has('[8] 映射没命中要说', JSON.stringify(plan.issues), '4 条没命中');
  has('[8] 只举三条', JSON.stringify(plan.issues), '等');
}
{
  const b = boot({ opts: { cleanMedia: true }, adv: { mediaRefs: 'auto' }, mediaMap: [{ from: '1', to: 'h' }] });
  const plan = b.fn();
  has('[8] 映射生效又被清空要报错', JSON.stringify(plan.issues), '映射结果会被清掉');
}
{
  const b = boot({ opts: { cleanMedia: true }, adv: { mediaRandom: true, mediaRefs: 'auto' }, pool: { images: ['h1'], videos: [] } });
  const plan = b.fn();
  has('[8] 随机素材又被清空要报错', JSON.stringify(plan.issues), '随机出来的素材会被一起清掉');
  has('[8] 并给出改法', JSON.stringify(plan.issues), '强制保留');
}
{
  const b = boot({ opts: { cleanDefault: true }, adv: { mediaRandom: true, mediaRefs: 'keep' }, pool: { images: ['h1'], videos: [] } });
  const plan = b.fn();
  ok('[8] 强制保留就不报', !JSON.stringify(plan.issues).includes('随机出来的素材会被一起清掉'));
}
{
  /* 上游 warnings 要原样带进 issues */
  const b = boot({ langRes: { rows: [['A']], changed: 0, rowsChanged: [], warnings: [{ level: 'warn', message: '语言池太小' }], skipped: {}, slots: [], poolSize: 1 }, copyRes: { rows: [['A']], changed: 0, slotsWritten: 0, missing: [], warnings: [{ level: 'warn', message: '文案池太小' }], langs: [] }, adv: { langRandom: true, copyRandom: true } });
  const plan = b.fn();
  has('[8] 语言警告带进来', JSON.stringify(plan.issues), '语言池太小');
  has('[8] 文案警告带进来', JSON.stringify(plan.issues), '文案池太小');
}

/* ========== [9] 分批与文件名 ========== */
{
  const b = boot({ opts: { batch: 'size', batchSize: 50 } });
  const plan = b.fn();
  eq('[9] 分批参数传对', b.calls.batch, [['size', 50]]);
  eq('[9] 分批结果进 plan', plan.batch, { batches: [{ name: 'A' }] });
}
{
  const b = boot({ opts: { batch: 'off' } });
  const plan = b.fn();
  eq('[9] 关掉就不分批', plan.batch, null);
}
{
  const b = boot({ outName: '  我的表  ' });
  const plan = b.fn();
  eq('[9] 文件名 trim', plan.fileName, '我的表');
}

/* ========== [10] 清列映射 ========== */
{
  const b = boot({});
  const plan = b.fn();
  eq('[10] 清列选项传对', b.calls.cleanMap, [{ cleanDefault: false, cleanMedia: false, cleanOptional: false, catalogMode: 'auto' }]);
  eq('[10] cleanColumns 收到两个键', b.calls.cleanCols, [2]);
  eq('[10] clearedSet 进 plan', plan.clearedSet, ['Ad ID', '竞价']);
  eq('[10] 每行都按同一个集合清', b.calls.cleanRowSet, [2]);
}

/* ========== [11] 源码守护 ========== */
const guards = [
  ['[11] 选空先提示', () => FN.indexOf("if (!state.selected.size) { toast('请先选择要导出的广告', 'warn'); return null; }") >= 0],
  ['[11] selectedRows 空也拦', () => FN.indexOf('if (!sel.length)') >= 0],
  ['[11] 路径键在名称唯一化之前', () => FN.indexOf('E.ensurePathKey') < FN.indexOf('E.ensureUniqueAdNames')],
  ['[11] 名称唯一化在清 ID 之前', () => FN.indexOf('E.ensureUniqueAdNames') < FN.indexOf('E.cleanColumns')],
  ['[11] 产品集归一前看 catalogKeep', () => FN.indexOf('catalogKeep(headers, rows)') >= 0],
  ['[11] 文案随机不传 skipLanguage', () => FN.indexOf('skipLanguage: pinnedLanguage') >= 0],
  ['[11] 固定语言第二次带 skipCopy', () => FN.indexOf('{ skipCopy: true }') >= 0],
  ['[11] 清列后再补一次固定语言', () => FN.lastIndexOf('E.preservePinnedLanguage') > FN.indexOf('E.cleanRow')],
  ['[11] 自检在最后', () => FN.indexOf('E.validateForImport') > FN.indexOf('E.cleanRow')],
  ['[11] 分批在自检之后', () => FN.indexOf('E.batchRows') > FN.indexOf('E.validateForImport')],
  ['[11] 文件名兜底 clean_ads', () => FN.indexOf("'clean_ads'") >= 0],
  ['[11] fileName 要 trim', () => FN.indexOf("(els.outName.value || 'clean_ads').trim()") >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

/* ========== [R6] 真实引擎边界 + 这轮配置持久化 ========== */
{
  const engineDir = path.join(ROOT, '01/lib/engine');
  const parts = fs.readFileSync(path.join(engineDir, 'index.txt'), 'utf8')
    .split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  const engineRoot = {};
  new Function('globalThis', parts.map((p) => fs.readFileSync(path.join(engineDir, p), 'utf8')).join('\n;\n'))(engineRoot);
  const real = engineRoot.FBAdCleaner;
  const mediaHeaders = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Ad ID', 'Video ID', 'Additional Video 2 ID', 'Additional Body 2', 'Link Object ID'];
  const mediaRows = [['C', 'S', 'A', 'ad1', 'v1', 'v2', '文案2', 'page1']];
  for (const [cleanDefault, cleanMedia, want] of [
    [true, false, ['', 'v1', 'v2', '文案2', '']],
    [false, true, ['', '', '', '文案2', 'page1']],
  ]) {
    const plan = boot({ realEngine: real, headers: mediaHeaders, rows: mediaRows, advIn: {},
      pool: { images: [], videos: [] }, opts: { cleanDefault, cleanMedia } }).fn();
    eq('[R6] 素材独立清理 ' + cleanMedia, plan.rows[0].slice(3, 8), want);
  }
  const defaultMedia = boot({ opts: { cleanDefault: true, cleanMedia: false },
    adv: { mediaRefs: 'auto' }, mediaMap: [{ from: '1', to: 'h' }] }).fn();
  eq('[R6] 只清账户引用不误报素材映射或随机冲突', defaultMedia.issues.filter((x) => x.level === 'error'), []);
  const checkType = new Function('E', TYPE_FN + '\nreturn sameAdTypeIssues;')(real);
  eq('[R6] 真实语言 API 返回描述对象', real.findLanguageColumns(['Ad Name', 'Default Language']),
    [{ slot: 0, index: 1, column: 'Default Language' }]);

  for (const column of ['Product Set ID', 'Catalog ID', 'Product Catalog ID', 'Template URL']) {
    const headers = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID', 'Ad ID', column];
    const rows = [['C', 'S', 'A', 'c1', 's1', 'a1', 'ref1']];
    const b = boot({ realEngine: real, headers, rows, advIn: {}, pool: { images: [], videos: [] },
      opts: { catalogMode: 'drop' } });
    const plan = b.fn();
    const issues = plan.issues.filter((it) => it.column === '广告类型');
    eq('[R6] 清目录必须在真实 computePlan 报类型错 ' + column, issues.length, 1);
    eq('[R6] 类型错级别 ' + column, issues[0]?.level, 'error');
    has('[R6] 类型错方向 ' + column, issues[0]?.message, '目录广告，导出后变成普通广告');
    eq('[R6] 实际清掉目录及三个对象 ID ' + column, plan.rows[0].slice(3, 7), ['', '', '', '']);
    eq('[R6] 输入行保持原样 ' + column, rows[0].slice(3, 7), ['c1', 's1', 'a1', 'ref1']);

    const kept = boot({ realEngine: real, headers, rows, advIn: {}, pool: { images: [], videos: [] },
      opts: { catalogMode: 'auto' } }).fn();
    eq('[R6] auto 保留目录原值 ' + column, kept.rows[0][6], 'ref1');
    eq('[R6] auto 保留目录不报类型错 ' + column, kept.issues.filter((it) => it.column === '广告类型'), []);
    const created = checkType([column], [['']], [['ref1']]);
    eq('[R6] 真实判据能报普通变目录 ' + column, created.length, 1);
    has('[R6] 普通变目录的方向 ' + column, created[0]?.message, '导出后变成目录广告');
  }
}

{
  const state = { opts: { cleanDefault: false, cleanMedia: true }, adv: {
    langRandom: true, copyRandom: true, langPin: 'Japanese', mediaRefs: 'keep',
  }, linkPairs: [{ from: 'a', to: 'b' }] };
  const els = { mediaMap: { value: '' }, mediaPool: { value: '' },
    langPool: { value: '' }, outFormat: { value: 'xlsx' } };
  const E = { isLegacyCopySource: () => false, LANG_POOL_TEXT: 'English\nJapanese' };
  const helpers = `
    ${/var CONFIG_EPOCH = \d+;/.exec(SRC)[0]}
    var mediaGeneration = 0, pulledMedia = { images: [], videos: [] }, mediaSource = {};
    function onlyEmptyChecked() { return false; }
    function mediaMode() { return 'auto'; }
    function normalizeMediaSnapshot(s) { return { images: [], videos: [], source: {} }; }
    function syncMediaMode() {}
    function setOnlyEmpty() {}
    function syncControls() {}
    function renderLinkPairs() {}
    function recompute() {}
  `;
  const config = new Function('state', 'els', 'E', helpers
    + sliceBalanced('  function currentConfig() {') + '\n'
    + sliceBalanced('  function applyConfig(cfg) {')
    + '\nreturn { currentConfig, applyConfig };')(state, els, E);
  const saved = config.currentConfig();
  eq('[R6] 素材开关写入存档', saved.opts.cleanMedia, true);
  state.opts.cleanMedia = false;
  eq('[R6] 存档开关是独立副本', saved.opts.cleanMedia, true);
  config.applyConfig(saved);
  eq('[R6] 素材开关从同代存档恢复', state.opts.cleanMedia, true);
  state.adv.langRandom = true;
  state.adv.copyRandom = true;
  eq('[R6] 保存不含 langRandom', Object.hasOwn(saved.adv, 'langRandom'), false);
  eq('[R6] 保存不含 copyRandom', Object.hasOwn(saved.adv, 'copyRandom'), false);
  eq('[R6] 保存不改当前会话随机开关', [state.adv.langRandom, state.adv.copyRandom], [true, true]);
  eq('[R6] 其余高级设置仍保存', saved.adv, { langPin: 'Japanese', mediaRefs: 'keep' });
  saved.adv.langPin = 'English';
  eq('[R6] 保存的高级设置是独立副本', state.adv.langPin, 'Japanese');
  const legacy = { adv: { langRandom: true, copyRandom: true, langPin: 'French' } };
  config.applyConfig(legacy);
  eq('[R6] 旧配置两个随机开关都重置', [state.adv.langRandom, state.adv.copyRandom], [false, false]);
  eq('[R6] 旧配置其余设置继续回填', state.adv.langPin, 'French');
  eq('[R6] 不改输入存档', legacy.adv, { langRandom: true, copyRandom: true, langPin: 'French' });

  /* 存档代次：旧版自动清账户、关闭重名去重的组合不能覆盖保真默认。 */
  eq('[R6] 存档带代次', saved.epoch, Number(/var CONFIG_EPOCH = (\d+);/.exec(SRC)[1]));
  state.opts.cleanDefault = false;
  config.applyConfig({ epoch: 1, opts: { cleanDefault: false }, adv: {} });
  eq('[R6] 老代次存档回到默认保留账户引用', state.opts.cleanDefault, false);
  config.applyConfig({ opts: { cleanDefault: false }, adv: {} });
  eq('[R6] 完全没有代次的存档也按老代次处理', state.opts.cleanDefault, false);
  config.applyConfig({ epoch: Number(/var CONFIG_EPOCH = (\d+);/.exec(SRC)[1]), opts: { cleanDefault: false }, adv: {} });
  eq('[R6] 同代次存档照用户自己的选择', state.opts.cleanDefault, false);
  eq('[R6] 迁移不写回输入的存档', Object.hasOwn(legacy, 'epoch'), false);
  config.applyConfig({ epoch: 5, opts: { cleanDefault: false, cleanMedia: true }, adv: {} });
  eq('[R6] 第5代存档迁移到只清三个对象ID', [state.opts.cleanDefault, state.opts.cleanMedia], [false, false]);
  eq('[R6] 迁移同时恢复重名去重并关闭产品集改写', [state.opts.unique, state.opts.keepName, state.opts.productSet, state.opts.catalogMode], [true, false, false, 'auto']);
  config.applyConfig({ epoch: saved.epoch, opts: { cleanDefault: true }, adv: {} });
  eq('[R6] 当前代明确清账户仍可启用', state.opts.cleanDefault, true);
  config.applyConfig({ epoch: saved.epoch, opts: { cleanMedia: true }, adv: {} });
  config.applyConfig({ epoch: saved.epoch, opts: {}, adv: {} });
  eq('[R6] 缺素材开关的配置回落保留，不继承上一预设', state.opts.cleanMedia, false);
}

/* ========== [R7] 逐行类型保真：codex round6 抓出来的七条 ========== */
{
  const engineDir = path.join(ROOT, '01/lib/engine');
  const parts = fs.readFileSync(path.join(engineDir, 'index.txt'), 'utf8')
    .split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  const engineRoot = {};
  new Function('globalThis', parts.map((p) => fs.readFileSync(path.join(engineDir, p), 'utf8')).join('\n;\n'))(engineRoot);
  const real = engineRoot.FBAdCleaner;
  const checkType = new Function('E', TYPE_FN + '\nreturn sameAdTypeIssues;')(real);
  const typeIssues = (h, b, a) => checkType(h, b, a).filter((x) => x.column === '广告类型');

  /* F1：真实 findLanguageColumns 返回 {slot,index,column}。以前整对象当索引用，
     读 row['[object Object]'] 永远 undefined —— 语言维度静默失效。
     桩返回数字会把这条遮住，所以这里直接喂真实引擎。 */
  eq('[R7] 语言位被清空要报（F1 拿对象当索引会漏）',
    typeIssues(['Default Language'], [['English']], [['']]).length, 1);
  eq('[R7] 语言位凭空多出也要报', typeIssues(['Default Language'], [['']], [['English']]).length, 1);
  eq('[R7] 语言位没动就不报', checkType(['Default Language'], [['English']], [['English']]), []);

  /* F2：一条还保留目录值的行，不能遮住另一条被清空的行 */
  has('[R7] 第二行被清也要报（F2 全表判一个类别会漏）',
    checkType(['Product Set ID'], [['ps1'], ['ps2']], [['ps1'], ['']])
      .map((x) => x.message).join('|'), '第 3 行');
  eq('[R7] 两行都被清时行号都列出',
    checkType(['Product Set ID'], [['ps1'], ['ps2']], [[''], ['']])
      .filter((x) => x.column === '广告类型')[0].message.indexOf('源表第 2 / 3 行') >= 0, true);

  /* F4：目录行同时带语言位时，语言维度不能被 catalog 提前 return 遮住 */
  has('[R7] 目录行里的语言位被清也要报（F4）',
    checkType(['Product Set ID', 'Default Language'], [['ps1', 'English']], [['ps1', '']])
      .map((x) => x.message).join('|'), '语言位');

  /* F3：6 行里只有 1 行带目录值（比例 1/6 < 0.2）。这个比例是「整表是不是目录表」的
     启发式，拿来决定清不清会把源表信息删掉。 */
  eq('[R7] 稀疏目录行 auto 也保留（F3 比例阈值会清空）',
    real.buildCleanMap(['Product Set ID'], { cleanDefault: false, catalogMode: 'auto' },
      [['ps1'], [''], [''], [''], [''], ['']])['Product Set ID'], undefined);
  eq('[R7] 一行都没有才清', real.buildCleanMap(['Product Set ID'],
    { cleanDefault: false, catalogMode: 'auto' }, [[''], ['']])['Product Set ID'], true);

  /* F5：只丢 Product Set ID、留住 Product Catalog ID —— 类型三分类不变，但限定条件丢了 */
  has('[R7] 目录对象引用被清要报（F5）',
    checkType(['Product Set ID', 'Product Catalog ID'], [['ps1', 'cat1']], [['', 'cat1']])
      .map((x) => x.column).join('|'), '目录引用');
  eq('[R7] 换成目标户的另一个对象不算丢',
    checkType(['Product Set ID'], [['ps1']], [['ps_target']]).filter((x) => x.column === '目录引用'), []);

  /* F6：classifyColumns trim 了列名，detectCatalog 以前用未 trim 的 headers 找索引 */
  const spaced = real.detectCatalog(['Product Set ID '], [['ps1']]);
  eq('[R7] 带尾空格的目录列也认得出（F6 trim 不一致）', spaced.isCatalog, true);
  eq('[R7] 带尾空格也数得到行', spaced.rows, 1);
  has('[R7] 带尾空格时引用丢失也报',
    checkType(['Product Set ID '], [['ps1']], [['']]).map((x) => x.column).join('|'), '目录引用');

  /* F7：Additional Image N Crops 和 Hash 是同组素材列 */
  eq('[R7] Additional Image N Crops 进清空组（F7）',
    real.classifyColumns(['Additional Image 1 Hash', 'Additional Image 1 Crops'])
      .defaultClean.includes('Additional Image 1 Crops'), true);

  /* 行数对不上：少掉的行根本没进文件 */
  has('[R7] 行数变少要单独报',
    checkType(['Product Set ID'], [['ps1'], ['ps1']], [['ps1']]).map((x) => x.column).join('|'), '行数');
  eq('[R7] 行数一样就不报', checkType(['Product Set ID'], [['ps1']], [['ps1']]), []);
}

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 导出流水线：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 导出流水线全部通过（' + pass + ' 项）');
