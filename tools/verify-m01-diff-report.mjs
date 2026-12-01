/* 2.5.162 变更对比与处理报告：renderDiff（100 行）+ buildReport（145 行）。
   renderDiff 要的是「扫一遍、打位图、别让 5 万行 × 40 列卡死主线程」；
   buildReport 要的是「用户照着这份 Markdown 导入，写错一个字符就会导错」。 */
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
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 300)) + ' 里没有 ' + JSON.stringify(needle));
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

const DIFF = sliceBalanced('  function renderDiff() {');
const REPORT = sliceBalanced('  function buildReport() {');

/* h 桩：保留结构与文字，方便断言 cellDiff 产出了什么 */
function mkH() {
  return function h(tag, attrs, kids) {
    const node = { tag, cls: (attrs && attrs.class) || '', text: (attrs && attrs.text) || null, kids: [] };
    if (Array.isArray(kids)) kids.forEach((k) => { if (k) node.kids.push(k); });
    return node;
  };
}
function textsOf(node) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (typeof n === 'string') { out.push(n); return; }
    if (n.text != null) out.push(n.text);
    (n.kids || []).forEach(walk);
  })(node);
  return out;
}
function clsOf(node) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (n.cls) out.push(n.cls);
    (n.kids || []).forEach(walk);
  })(node);
  return out;
}

function mkEl() {
  const cls = new Set();
  return {
    textContent: '',
    classList: {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
      _all: () => Array.from(cls),
    },
  };
}

function boot(o) {
  o = o || {};
  const toast = [];
  const table = {
    rowHeight: 0,
    opts: { rowHeight: 0 },
    cols: null,
    rows: null,
    updateColumns(c) { this.cols = c; },
    setRows(r) { this.rows = r; },
  };
  const els = {
    diffHost: mkEl(),
    diffEmpty: mkEl(),
    diffCount: mkEl(),
    diffTable: table,
  };
  const state = Object.assign({
    tab: 'diff',
    result: null,
    onlyChanged: false,
    diffTable: table,
    files: [{ name: 'a.xlsx' }],
    mode: 'fix',
  }, o.state);
  if (o.tab) state.tab = o.tab;
  if (o.result !== undefined) state.result = o.result;
  const body = 'var diffCache = __cache;\n' + DIFF + '\n' + REPORT
    + '\nreturn { renderDiff: renderDiff, buildReport: buildReport, getCache: function () { return diffCache; }, setCache: function (v) { diffCache = v; } };';
  const mod = new Function('state', 'els', 'h', 'toast', 'fmt', 'Date', 'E', 'batchEntryNames', '__cache', body)(
    state, els, mkH(), (m, t, ms) => toast.push([m, t, ms]),
    { time: (t) => 'T' + t }, { now: () => 1700000000000 },
    { langLabel: (c) => '语种(' + c + ')' },
    (p) => (p.batch.batches || []).map((b, i) => 'part' + (i + 1) + '.' + p.format),
    o.cache === undefined ? null : o.cache,
  );
  return { mod, state, els, table, toast };
}

function plan(o) {
  o = o || {};
  return {
    headers: o.headers || ['Campaign Name', 'Ad Name', 'Link', 'Status'],
    rows: o.rows || [['C', 'A', 'http://b', 'PAUSED']],
    rawRows: o.rawRows || [['C', 'A', 'http://a', 'PAUSED']],
    clearedColumns: o.clearedColumns || ['Ad ID'],
    renamed: o.renamed || [],
    advChanged: o.advChanged || [],
    linkReplaced: o.linkReplaced || 0,
    linkColumns: o.linkColumns || [],
    psChanged: o.psChanged || [],
    mediaReplaced: o.mediaReplaced || 0,
    mediaChanged: o.mediaChanged || [],
    mediaMisses: o.mediaMisses || [],
    mediaRandom: o.mediaRandom || 0,
    mediaPoolSize: o.mediaPoolSize || 0,
    langChanged: o.langChanged || 0,
    langRows: o.langRows || [],
    langSlots: o.langSlots || [],
    langPin: o.langPin || '',
    langPoolSize: o.langPoolSize || 0,
    langSkipped: o.langSkipped || {},
    langPinSlot: o.langPinSlot == null ? null : o.langPinSlot,
    langPinFilled: o.langPinFilled || 0,
    langKeepSlots: o.langKeepSlots || 0,
    copyChanged: o.copyChanged || 0,
    copySlots: o.copySlots || 0,
    copyLangs: o.copyLangs || [],
    copyBuiltin: o.copyBuiltin || [],
    copyMissing: o.copyMissing || [],
    issues: o.issues || [],
    batch: o.batch || null,
    dupNames: o.dupNames || [],
    format: o.format || 'csv',
    fileName: o.fileName || 'clean_ads',
  };
}

/* ========== [1] renderDiff：不在对比页就什么都不碰 ========== */
{
  const b = boot({ result: plan(), tab: 'tree' });
  b.mod.renderDiff();
  eq('[1] 不在对比页不改计数', b.els.diffCount.textContent, '');
  eq('[1] 不在对比页不动表', b.table.cols, null);
}

/* ========== [2] 还没算出来 ========== */
{
  const b = boot({ result: null });
  b.mod.renderDiff();
  eq('[2] 计数归零', b.els.diffCount.textContent, '0 处变更');
  ok('[2] 藏起表格', b.els.diffHost.classList.contains('hidden'));
  ok('[2] 露出空状态', !b.els.diffEmpty.classList.contains('hidden'));
}

/* ========== [3] 一处变更：列与行 ========== */
{
  const b = boot({ result: plan() });
  b.mod.renderDiff();
  eq('[3] 计数', b.els.diffCount.textContent, '1 处变更');
  ok('[3] 露出表格', !b.els.diffHost.classList.contains('hidden'));
  ok('[3] 藏起空状态', b.els.diffEmpty.classList.contains('hidden'));
  eq('[3] 行高', [b.table.opts.rowHeight, b.table.rowHeight], [46, 46]);
  const labels = b.table.cols.map((c) => c.label);
  eq('[3] 列：行号 + 两个名称列 + 变更的 Link', labels, ['行', 'Campaign Name', 'Ad Name', 'Link']);
  eq('[3] 只放了一行', b.table.rows.length, 1);
  eq('[3] 行号从 1 起', b.table.rows[0].idx, 0);
  const diffCell = b.table.cols[3].render(b.table.rows[0]);
  has('[3] 旧值', textsOf(diffCell), 'http://a');
  has('[3] 新值', textsOf(diffCell), 'http://b');
  eq('[3] 新旧分属两个 span', clsOf(diffCell).filter((c) => c.indexOf('old') >= 0 || c.indexOf('new') >= 0).length, 2);
}
{
  const b = boot({ result: plan() });
  b.mod.renderDiff();
  const same = b.table.cols[1].render(b.table.rows[0]);
  has('[3b] 没变的格子用 same', clsOf(same).join(' '), 'same');
  eq('[3b] 没变的格子只一个 span', textsOf(same), ['C']);
}

/* ========== [4] 空值与截断 ========== */
{
  const long = 'x'.repeat(80);
  const b = boot({
    result: plan({
      headers: ['Ad Name', 'Body'],
      rawRows: [['x', long]],
      rows: [['x', 'y'.repeat(70)]],
    }),
  });
  b.mod.renderDiff();
  const cell = b.table.cols[2].render(b.table.rows[0]);
  const ts = textsOf(cell);
  eq('[4] 长文本截到 60 字加省略号', ts[0].length, 61);
  has('[4] 截断加省略号', ts[0], '…');
  eq('[4] 新值也截断', ts[1].length, 61);
}
{
  const b = boot({
    result: plan({ headers: ['Ad Name', 'Body'], rawRows: [['x', '旧文案']], rows: [['x', '']] }),
  });
  b.mod.renderDiff();
  const cell = b.table.cols[2].render(b.table.rows[0]);
  eq('[4b] 新值为空写 (清空)', textsOf(cell), ['旧文案', '(清空)']);
}
{
  const b = boot({
    result: plan({ headers: ['Ad Name', 'Body'], rawRows: [[null, 'a']], rows: [[undefined, 'a']] }),
  });
  b.mod.renderDiff();
  eq('[4b] null 与 undefined 都当空串，算没变', b.els.diffCount.textContent, '0 处变更');
}
{
  const b = boot({
    result: plan({ headers: ['Ad Name', 'Body'], rawRows: [[0, 'a']], rows: [['0', 'a']] }),
  });
  b.mod.renderDiff();
  eq('[4c] 数字 0 与字符串 "0" 算没变（规范化比较）', b.els.diffCount.textContent, '0 处变更');
}

/* ========== [5] 零变更：不建列、不动表 ========== */
{
  const b = boot({
    result: plan({ rawRows: [['C', 'A', 'http://a', 'PAUSED']], rows: [['C', 'A', 'http://a', 'PAUSED']] }),
  });
  b.mod.renderDiff();
  eq('[5] 计数是 0', b.els.diffCount.textContent, '0 处变更');
  ok('[5] 藏起表格', b.els.diffHost.classList.contains('hidden'));
  ok('[5] 露出空状态', !b.els.diffEmpty.classList.contains('hidden'));
  eq('[5] 没建列', b.table.cols, null);
  eq('[5] 没设行', b.table.rows, null);
}

/* ========== [6] 缓存：同一个 plan 不重扫 ========== */
{
  const p = plan();
  const b = boot({ result: p });
  b.mod.renderDiff();
  const cache = b.mod.getCache();
  ok('[6] 扫完留下缓存', !!cache && cache.plan === p);
  eq('[6] 缓存记了变更格数', cache.cells, 1);
  eq('[6] 缓存记了变更列', cache.changedCols, [2]);
  /* 把表头换掉再看：有缓存就不该重扫，列仍按缓存走 */
  const b2 = boot({ result: p, cache });
  b2.mod.renderDiff();
  eq('[6b] 缓存命中后计数不变', b2.els.diffCount.textContent, '1 处变更');
  /* 换 plan 就必须重扫 */
  const p3 = plan({ rawRows: [['C', 'A', 'http://b', 'PAUSED']], rows: [['C', 'A', 'http://b', 'PAUSED']] });
  const b3 = boot({ result: p3, cache });
  b3.mod.renderDiff();
  eq('[6c] 换了 plan 就重扫', b3.els.diffCount.textContent, '0 处变更');
}

/* ========== [7] 只看变更行 ========== */
{
  const b = boot({
    result: plan({
      rawRows: [['C1', 'A1', 'http://a', 'PAUSED'], ['C2', 'A2', 'http://x', 'PAUSED']],
      rows: [['C1', 'A1', 'http://b', 'PAUSED'], ['C2', 'A2', 'http://y', 'PAUSED']],
    }),
  });
  b.mod.renderDiff();
  eq('[7] 默认两行都放', b.table.rows.length, 2);
}
{
  const b = boot({
    state: { onlyChanged: true },
    result: plan({
      rawRows: [['C1', 'A1', 'http://a', 'PAUSED'], ['C2', 'A2', 'http://x', 'PAUSED']],
      rows: [['C1', 'A1', 'http://b', 'PAUSED'], ['C2', 'A2', 'http://x', 'PAUSED']],
    }),
  });
  b.mod.renderDiff();
  eq('[7b] 只看变更时只留第一行', b.table.rows.map((r) => r.idx), [0]);
  eq('[7b] 计数仍是全部变更格', b.els.diffCount.textContent, '1 处变更');
}

/* ========== [8] 列的选择：名称列不重复、最多 14 个 ========== */
{
  const headers = ['Ad Name'];
  const raw = [['A']];
  const cur = [['B']];
  for (let i = 0; i < 20; i++) { headers.push('C' + i); raw[0].push('a' + i); cur[0].push('b' + i); }
  const b = boot({ result: plan({ headers, rawRows: raw, rows: cur }) });
  b.mod.renderDiff();
  const labels = b.table.cols.map((c) => c.label);
  eq('[8] 名称列在变更列里也不重复出', labels.filter((l) => l === 'Ad Name').length, 1);
  eq('[8] 变更列最多 14 个', labels.length - 1 - 1, 14);
  has('[8] 变更列太多要提示', JSON.stringify(b.toast), '仅展示前 14 列');
  eq('[8] 提示带毫秒', b.toast[0][2], 3600);
}
{
  const headers = ['Ad Name', 'C0'];
  const b = boot({ result: plan({ headers, rawRows: [['A', 'x']], rows: [['A', 'y']] }) });
  b.mod.renderDiff();
  eq('[8b] 变更列不超过 14 个时不提示', b.toast.length, 0);
}
{
  const b = boot({ result: plan({ headers: ['Link', 'Status'], rawRows: [['a', 'PAUSED']], rows: [['b', 'PAUSED']] }) });
  b.mod.renderDiff();
  const labels = b.table.cols.map((c) => c.label);
  eq('[8c] 没有名称列时只有行号 + 变更列', labels, ['行', 'Link']);
}

/* ========== [9] 报告的基本形状 ========== */
eq('[9] 没算出来给空串', boot({ result: null }).mod.buildReport(), '');
{
  const b = boot({ result: plan() });
  const md = b.mod.buildReport();
  has('[9] 标题', md, '# FB 广告跨账户导出 · 处理报告');
  has('[9] 生成时间', md, '生成时间：T1700000000000');
  has('[9] 源文件', md, '源文件：a.xlsx');
  has('[9] 解析模式', md, '修复导出（多语言块状重建）');
  has('[9] 条数与列数', md, '导出条数：1 条 / 4 列');
  has('[9] 输出格式', md, '输出格式：CSV');
  has('[9] 清空的列', md, '## 清空的列（1）');
  has('[9] 列名加反引号', md, '`Ad ID`');
  has('[9] 导入自检', md, '## 导入自检');
  has('[9] 备注', md, '## 备注');
  has('[9] 默认清空的 ID', md, '默认清空 Campaign ID / Ad Set ID / Ad ID');
}
{
  const b = boot({ result: plan(), state: { mode: 'normal' } });
  has('[9b] 标准解析', b.mod.buildReport(), '解析模式：标准解析');
}
{
  const b = boot({ result: plan(), state: { files: [{ name: 'a.xlsx' }, { name: 'b.xlsx' }] } });
  has('[9c] 多个源文件用顿号连', b.mod.buildReport(), '源文件：a.xlsx、b.xlsx');
}

/* ========== [10] 分批时的输出格式 ========== */
{
  const b = boot({ result: plan({ batch: { batches: [{ name: 'b1', rows: [1, 2] }, { name: 'b2', rows: [3] }] }, format: 'tsv' }) });
  const md = b.mod.buildReport();
  has('[10] 分批写 ZIP 与每批格式', md, '输出格式：ZIP（2 批，每批 TSV）');
  has('[10] 分批清单', md, '## 分批清单');
  has('[10] 第一个文件', md, '`part1.tsv`：2 条（b1）');
  has('[10] 第二个文件', md, '`part2.tsv`：1 条（b2）');
  has('[10] 提醒分批间隔', md, '批与批之间间隔 20-30 分钟');
}
{
  const b = boot({ result: plan({ format: 'xlsx' }) });
  has('[10b] 不分批就只写格式', b.mod.buildReport(), '输出格式：XLSX');
  lacks('[10b] 不分批没有清单', b.mod.buildReport(), '## 分批清单');
}

/* ========== [11] 逐节：清空 / 改名 / 高级选项 ========== */
{
  const b = boot({ result: plan({ clearedColumns: [] }) });
  const md = b.mod.buildReport();
  has('[11] 没清列写无', md, '## 清空的列（0）\n\n无');
}
{
  const renamed = [];
  for (let i = 0; i < 105; i++) renamed.push({ from: 'A' + i, to: 'A' + i + '_2', level: i === 0 ? '系列' : '' });
  const b = boot({ result: plan({ renamed }) });
  const md = b.mod.buildReport();
  has('[11] 改名计数', md, '## 名称改名（105）');
  has('[11] 带层级前缀', md, '- 系列：A0 → A0_2');
  has('[11] 只列 100 条', md, '- … 共 105 项');
  eq('[11] 只列 100 条改名行', (md.match(/^- .*→ .*$/gm) || []).length, 100);
}
{
  const b = boot({ result: plan({ renamed: [{ from: 'A', to: 'B' }] }) });
  has('[11] 没层级就只写箭头', b.mod.buildReport(), '- ：A → B');
}
{
  const b = boot({ result: plan({ advChanged: ['预算', '竞价'] }) });
  const md = b.mod.buildReport();
  has('[11] 高级选项计数', md, '## 高级选项改写（2 列）');
  has('[11] 列名', md, '`预算`、`竞价`');
}
{
  const b = boot({ result: plan({ advChanged: [] }) });
  has('[11] 没改高级选项写未启用', b.mod.buildReport(), '未启用');
}

/* ========== [12] 逐节：链接 / 产品集 / 素材 ========== */
{
  const b = boot({ result: plan() });
  const md = b.mod.buildReport();
  lacks('[12] 没替换链接就没有那节', md, '## 链接替换');
  lacks('[12] 没产品集就没有那节', md, '## 产品集归一');
  lacks('[12] 没映射就没有那节', md, '## 素材 Hash 映射');
}
{
  const b = boot({ result: plan({ linkReplaced: 7, linkColumns: ['Link', 'URL Tags'] }) });
  const md = b.mod.buildReport();
  has('[12] 链接替换计数', md, '共替换 7 处，涉及列：Link、URL Tags');
}
{
  const b = boot({ result: plan({ psChanged: ['Product Set ID'] }) });
  has('[12] 产品集归一', b.mod.buildReport(), '同一广告组内 Product Set ID 已统一，涉及列：Product Set ID');
}
{
  const misses = [];
  for (let i = 0; i < 13; i++) misses.push('m' + i);
  const b = boot({ result: plan({ mediaReplaced: 9, mediaChanged: ['Image Hash'], mediaMisses: misses }) });
  const md = b.mod.buildReport();
  has('[12] 映射计数', md, '已替换 9 个素材 ID，涉及列：Image Hash');
  has('[12] 未命中只列 10 条', md, '未命中 13 条：m0、m1、m2、m3、m4、m5、m6、m7、m8、m9\n');
  lacks('[12] 第 11 条不出现', md, 'm10');
}
{
  const b = boot({ result: plan({ mediaRandom: 4, mediaPoolSize: 12 }) });
  const md = b.mod.buildReport();
  has('[12] 素材随机计数', md, '已给 4 条广告从素材池（12 个）里随机分配素材。');
  has('[12] 说明素材是创意级共享', md, '素材是创意级共享');
  has('[12] 导入前确认项', md, '导入前确认');
}

/* ========== [13] 多语言随机化那一节 ========== */
{
  const b = boot({
    result: plan({
      langChanged: 3, langSlots: ['en', 'ja', 'ko'], langKeepSlots: 2, langPoolSize: 8,
      langPin: 'ja', langPinSlot: 1, langPinFilled: 2, langSkipped: { single: 5, pool: 1, noLang: 0, pin: 3 },
      langRows: [{ row: 2, adName: 'A|B', from: ['en'], to: ['ja', 'ko'] }],
    }),
  });
  const md = b.mod.buildReport();
  has('[13] 计数', md, '## 多语言随机化（3 条）');
  has('[13] 语言位', md, '- 语言位：en、ja、ko');
  has('[13] 使用数', md, '- 语言位使用数：2 / 3');
  has('[13] 语言池', md, '- 语言池：8 个候选');
  has('[13] 固定语言带中文标签', md, '- 固定语言：语种(ja)（ja）');
  has('[13] 跳过单语言广告', md, '- 跳过单语言广告：5 条');
  has('[13] 固定位置说明', md, '- 固定语言位置：逐行识别');
  has('[13] 跳过固定', md, '- 原本没有该语言、已跳过固定的广告：3 条');
  has('[13] 补位', md, '- 原本没有该语言、已补位的广告：2 条');
  has('[13] 表格表头', md, '| 行 | 广告名 | 原语言组 | 新语言组 |');
  has('[13] 表格里竖线转斜杠', md, '| 2 | A/B | en | ja / ko |');
}
{
  const b = boot({ result: plan({ langChanged: 1, langSlots: ['en'], langSkipped: {}, langPoolSize: 0 }) });
  const md = b.mod.buildReport();
  has('[13b] 没固定语言写未固定', md, '- 固定语言：未固定');
  lacks('[13b] 没固定就不写位置说明', md, '- 固定语言位置：');
  lacks('[13b] 没有跳过的就不写', md, '跳过单语言广告');
}
{
  const rows = [];
  for (let i = 0; i < 205; i++) rows.push({ row: i, adName: 'A' + i, from: ['en'], to: ['ja'] });
  const b = boot({ result: plan({ langChanged: 205, langSlots: ['en'], langRows: rows, langPoolSize: 2 }) });
  const md = b.mod.buildReport();
  eq('[13c] 语言表最多 200 行', (md.match(/^\| \d+ \| A\d+ \|/gm) || []).length, 200);
  has('[13c] 超出时写共几条', md, '| … | 共 205 条 |');
}

/* ========== [14] 文案随机化那一节 ========== */
{
  const b = boot({
    result: plan({ copyChanged: 6, copySlots: 9, copyLangs: ['en', 'ja'], copyBuiltin: ['ko'], copyMissing: ['th'] }),
    state: { copyMeta: { source: 'online', sentences: 120, scripts: ['拉丁', '日文'] } },
  });
  const md = b.mod.buildReport();
  has('[14] 计数', md, '## 语言位文案随机化（6 条 · 9 个语言位）');
  has('[14] 覆盖语言数', md, '- 覆盖语言：2 种（en、ja）');
  has('[14] 在线来源', md, '- 文案来源：文案源网站（120 句随机分配）');
  has('[14] 文字系统', md, '- 抓到句子的文字系统：拉丁、日文');
  has('[14] 内置补位', md, '- 这批广告里没抓到同文字句子的语言、已用内置库补母语文案：ko');
  has('[14] 缺文案', md, '- 缺文案（保持原文案）：th');
  has('[14] 末尾说明', md, '已换成与该广告内容无关的中性文案');
}
{
  const b = boot({ result: plan({ copyChanged: 1, copySlots: 1, copyLangs: [] }) });
  const md = b.mod.buildReport();
  has('[14b] 内置来源', md, '- 文案来源：内置通用文案库');
  has('[14b] 没有覆盖语言时写 0 种（现状）', md, '- 覆盖语言：0 种');
  lacks('[14b] 没有内置补位就不写', md, '已用内置库补母语文案');
}
{
  const langs = [];
  for (let i = 0; i < 15; i++) langs.push('l' + i);
  const b = boot({ result: plan({ copyChanged: 1, copySlots: 1, copyLangs: langs }) });
  has('[14c] 语言超过 12 种写等', b.mod.buildReport(), '- 覆盖语言：15 种（l0、l1、l2、l3、l4、l5、l6、l7、l8、l9、l10、l11 等）');
}

/* ========== [15] 导入自检表 ========== */
{
  const issues = [];
  for (let i = 0; i < 205; i++) issues.push({ level: i % 2 ? 'warn' : 'error', row: i + 1, count: i === 0 ? 3 : 0, col: 'C', message: '说明|带竖线' + i });
  const b = boot({ result: plan({ issues }) });
  const md = b.mod.buildReport();
  has('[15] 错误数', md, '- 错误：103 条');
  has('[15] 警告数', md, '- 警告：102 条');
  has('[15] 表格表头', md, '| 级别 | 行 | 影响行数 | 列 | 说明 |');
  has('[15] count 大于 1 写出来', md, '| 错误 | 1 | 3 | C |');
  has('[15] 没 count 写 1', md, '| 警告 | 2 | 1 | C |');
  has('[15] 说明里的竖线转斜杠', md, '说明/带竖线1');
  eq('[15] 最多 200 行', (md.match(/^\| (错误|警告) \|/gm) || []).length, 200);
}
{
  const b = boot({ result: plan({ issues: [] }) });
  const md = b.mod.buildReport();
  has('[15b] 没有问题时只写计数', md, '- 错误：0 条\n- 警告：0 条');
  lacks('[15b] 没有问题时不出表', md, '| 级别 | 行 |');
}

/* ========== [16] 源码守护 ========== */
const guards = [
  ['[16] 不在对比页直接返回', () => DIFF.indexOf("if (state.tab !== 'diff') return;") >= 0],
  ['[16] 用位图标记变更行', () => DIFF.indexOf('new Uint8Array(nRows)') >= 0],
  ['[16] 用位图标记变更列', () => DIFF.indexOf('new Uint8Array(nCols)') >= 0],
  ['[16] 只在引用不等时才规范化', () => DIFF.indexOf('if (b === a) continue;') >= 0],
  ['[16] 缓存按 plan 认', () => DIFF.indexOf('diffCache.plan === plan') >= 0],
  ['[16] 零变更时不建列', () => DIFF.indexOf('if (!cells) {') < DIFF.indexOf('var cols = [{')],
  ['[16] 名称列不重复出', () => DIFF.indexOf('changedCols.filter(function (ci) { return nameIdx.indexOf(ci) < 0; })') >= 0],
  ['[16] 变更列截到 14 个', () => DIFF.indexOf('.slice(0, 14)') >= 0],
  ['[16] 长文本截到 60 字', () => DIFF.indexOf('.slice(0, 60) +') >= 0],
  ['[16] 分批格式跟着输出格式', () => REPORT.indexOf("'ZIP（' + p.batch.batches.length + ' 批，每批 ' + p.format.toUpperCase() + '）'") >= 0],
  ['[16] 改名最多列 100 条', () => REPORT.indexOf('p.renamed.slice(0, 100)') >= 0],
  ['[16] 未命中最多列 10 条', () => REPORT.indexOf('p.mediaMisses.slice(0, 10)') >= 0],
  ['[16] 语言表最多 200 行', () => REPORT.indexOf('langRows.slice(0, 200)') >= 0],
  ['[16] 问题表最多 200 行', () => REPORT.indexOf('p.issues.slice(0, 200)') >= 0],
  ['[16] 问题说明里的竖线要转', () => REPORT.indexOf("i.message.replace(/\\|/g, '/')") >= 0],
  ['[16] 广告名里的竖线要转', () => REPORT.indexOf("String(r.adName || '').replace(/\\|/g, '/')") >= 0],
  ['[16] 固定语言用 langLabel', () => REPORT.indexOf('E.langLabel(p.langPin)') >= 0],
  ['[16] 分批文件名走 batchEntryNames', () => REPORT.indexOf('batchEntryNames(p)') >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 变更对比与处理报告：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' ��）');
  process.exit(1);
}
console.log('✓ 变更对比与处理报告全部通过（' + pass + ' 项）');
