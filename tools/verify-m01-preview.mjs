/* 2.5.167 openPreview：导出前那张卡片（98 行）。 */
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
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 260)) + ' 里没有 ' + JSON.stringify(needle));
}
function lacks(name, hay, needle) {
  if (String(hay).indexOf(needle) < 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 260)) + ' 里不该有 ' + JSON.stringify(needle));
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

const FN = sliceBalanced('  function openPreview(plan, direct) {');

function h(tag, attrs, kids) {
  const el = {
    tag,
    cls: (attrs && attrs.class) || '',
    text: (attrs && attrs.text) || '',
    style: (attrs && attrs.style) || null,
    kids: [],
  };
  el.appendChild = (c) => { el.kids.push(c); return c; };
  (kids || []).forEach((c) => el.kids.push(c));
  return el;
}

function textsOf(el) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (n.text) out.push(n.text);
    (n.kids || []).forEach(walk);
  })(el);
  return out;
}
function allText(el) { return textsOf(el).join(' | '); }
function clsOf(el, cls) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if ((n.cls || '').split(/\s+/).indexOf(cls) >= 0) out.push(n);
    (n.kids || []).forEach(walk);
  })(el);
  return out;
}
function mkEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    _text: '',
    _cls: new Set(['hidden']),
    kids: [],
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); this.kids.length = 0; },
    classList: {
      add: (c) => el._cls.add(c),
      remove: (c) => el._cls.delete(c),
      contains: (c) => el._cls.has(c),
    },
    appendChild(c) { this.kids.push(c); return c; },
  };
  return el;
}

function plan(o) {
  o = o || {};
  return {
    rows: o.rows || new Array(o.rowCount === undefined ? 3 : o.rowCount).fill([]),
    format: o.format || 'csv',
    clearedColumns: o.clearedColumns || [],
    renamed: o.renamed || [],
    advChanged: o.advChanged || [],
    issues: o.issues || [],
    linkReplaced: o.linkReplaced || 0,
    psChanged: o.psChanged || [],
    mediaReplaced: o.mediaReplaced || 0,
    mediaRandom: o.mediaRandom || 0,
    mediaPoolSize: o.mediaPoolSize || 0,
    langChanged: o.langChanged || 0,
    langSlots: o.langSlots || [],
    langKeepSlots: o.langKeepSlots || 0,
    langPin: o.langPin || '',
    langPoolSize: o.langPoolSize || 0,
    copyChanged: o.copyChanged || 0,
    copySlots: o.copySlots || 0,
    copyLangs: o.copyLangs || [],
    copyMissing: o.copyMissing || [],
    batch: o.batch || null,
    dupNames: o.dupNames || null,
  };
}

function boot(p, o) {
  o = o || {};
  const state = { pendingExport: null };
  const els = {
    modalBody: mkEl('div'),
    modalTitle: mkEl('h3'),
    modalOk: mkEl('button'),
    modal: mkEl('div'),
  };
  const body = 'var state = __state, els = __els;\n'
    + 'var h = __env.h, fmt = __env.fmt, E = __env.E, document = __env.document;\n'
    + FN + '\nreturn openPreview;';
  const fn = new Function('__state', '__els', '__env', body)(state, els, {
    h,
    fmt: { num: (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') },
    E: { langLabel: (k) => (k === 'ja' ? '日语' : k) },
    document: {
      createDocumentFragment: () => {
        const f = { kids: [], appendChild(c) { this.kids.push(c); return c; } };
        return f;
      },
    },
  });
  return { fn, state, els };
}

/* ========== [1] 模态框与标题 ========== */
{
  const b = boot(plan());
  b.fn(plan(), false);
  eq('[1] 标题是「导出前预览」', b.els.modalTitle.textContent, '导出前预览');
  eq('[1] 按钮是「确认导出」', b.els.modalOk.textContent, '确认导出');
  eq('[1] 模态框露出来', b.els.modal.classList.contains('hidden'), false);
  eq('[1] 按钮露出来', b.els.modalOk.classList.contains('hidden'), false);
}
{
  const b = boot(plan());
  b.fn(plan(), true);
  eq('[1] direct 时标题是「确认导出」', b.els.modalTitle.textContent, '确认导出');
}
{
  const b = boot(plan());
  const p = plan({ batch: { reason: '按系列分批', batches: [{}, {}, {}] } });
  b.fn(p, false);
  eq('[1] 分批时按钮是「确认并下载 ZIP」', b.els.modalOk.textContent, '确认并下载 ZIP');
}
{
  const b = boot(plan());
  const p = plan();
  b.fn(p, false);
  ok('[1] 记下待导出计划', b.state.pendingExport === p);
}

/* ========== [2] 基础五行 ========== */
{
  const b = boot(plan());
  b.fn(plan({ rowCount: 12345 }), false);
  const t = allText(b.els.modalBody);
  has('[2] 条数带千分位', t, '12,345 条');
  has('[2] 导出条数标签', t, '导出条数');
}
{
  const b = boot(plan());
  b.fn(plan({ format: 'csv' }), false);
  has('[2] csv 写法', allText(b.els.modalBody), 'CSV（无 BOM）');
}
{
  const b = boot(plan());
  b.fn(plan({ format: 'xlsx' }), false);
  has('[2] xlsx 写法', allText(b.els.modalBody), 'Excel (.xlsx)');
}
{
  const b = boot(plan());
  b.fn(plan({ format: 'tsv' }), false);
  has('[2] tsv 写法', allText(b.els.modalBody), 'TSV');
}
{
  const b = boot(plan());
  b.fn(plan({ clearedColumns: [] }), false);
  has('[2] 没清列写 0 列', allText(b.els.modalBody), '0 列');
}
{
  const b = boot(plan());
  b.fn(plan({ clearedColumns: ['A', 'B', 'C'] }), false);
  has('[2] 清列列出名字', allText(b.els.modalBody), '3 列：A、B、C');
}
{
  const b = boot(plan());
  b.fn(plan({ clearedColumns: ['A', 'B', 'C', 'D', 'E', 'F'] }), false);
  const t = allText(b.els.modalBody);
  has('[2] 超过四个只列前四个', t, '6 列：A、B、C、D …');
  lacks('[2] 第五个不列', t, '、E');
}
{
  const b = boot(plan());
  b.fn(plan({ renamed: [] }), false);
  has('[2] 没改名写「无」', allText(b.els.modalBody), '无');
}
{
  const b = boot(plan());
  b.fn(plan({ renamed: [{ from: 'A', to: 'A_2' }, { from: 'B', to: 'B_2' }] }), false);
  has('[2] 改名数', allText(b.els.modalBody), '2 个');
}
{
  const b = boot(plan());
  b.fn(plan({ advChanged: [] }), false);
  has('[2] 高级未启用', allText(b.els.modalBody), '未启用');
}
{
  const b = boot(plan());
  b.fn(plan({ advChanged: [{}, {}] }), false);
  has('[2] 高级改了几列', allText(b.els.modalBody), '2 列');
}

/* ========== [3] 条件行 ========== */
{
  const b = boot(plan());
  b.fn(plan({ linkReplaced: 0 }), false);
  lacks('[3] 没链接替换就没这行', allText(b.els.modalBody), '链接替换');
}
{
  const b = boot(plan());
  b.fn(plan({ linkReplaced: 7 }), false);
  has('[3] 链接替换几处', allText(b.els.modalBody), '7 处');
}
{
  const b = boot(plan());
  b.fn(plan({ psChanged: ['A', 'B'] }), false);
  has('[3] 产品集统一几列', allText(b.els.modalBody), '已统一 2 列');
}
{
  const b = boot(plan());
  b.fn(plan({ mediaReplaced: 5 }), false);
  has('[3] 素材映射几个', allText(b.els.modalBody), '5 个 ID');
}
{
  const b = boot(plan());
  b.fn(plan({ mediaRandom: 3, mediaPoolSize: 9 }), false);
  const t = allText(b.els.modalBody);
  has('[3] 素材随机条数与池', t, '3 条 · 池 9 个（创意级共享，所有语言位同一套）');
}
{
  const b = boot(plan());
  b.fn(plan({ langChanged: 4, langSlots: ['a', 'b', 'c'], langPoolSize: 12 }), false);
  has('[3] 语言随机条数与语言位', allText(b.els.modalBody), '4 条 · 3 个语言位 · 池 12');
}
{
  const b = boot(plan());
  b.fn(plan({ langChanged: 4, langSlots: ['a', 'b', 'c'], langKeepSlots: 2 }), false);
  has('[3] 部分位留空', allText(b.els.modalBody), '（用了 2 个，其余留空）');
}
{
  const b = boot(plan());
  b.fn(plan({ langChanged: 4, langSlots: ['a'], langKeepSlots: 1 }), false);
  lacks('[3] 全用上就不提留空', allText(b.els.modalBody), '其余留空');
}
{
  const b = boot(plan());
  b.fn(plan({ langChanged: 2, langPin: 'ja' }), false);
  has('[3] 固定语言写中文名', allText(b.els.modalBody), '固定 日语（逐行保留原版链接、文案和素材）');
}
{
  const b = boot(plan());
  b.fn(plan({ copyChanged: 6, copySlots: 18, copyLangs: ['en', 'ja'], copyMissing: ['zh'] }), false);
  const t = allText(b.els.modalBody);
  has('[3] 文案条数与位', t, '6 条 · 18 个语言位（标题/正文/链接描述） · 2 种语言');
  has('[3] 缺几种', t, '· 缺 1');
}
{
  const b = boot(plan());
  b.fn(plan({ copyChanged: 1, copySlots: 3, copyLangs: ['en'] }), false);
  lacks('[3] 不缺就不提', allText(b.els.modalBody), '· 缺');
}
{
  const b = boot(plan());
  b.fn(plan({ batch: { reason: '超过 200 行', batches: [{}, {}] } }), false);
  has('[3] 分批原因与批数', allText(b.els.modalBody), '超过 200 行（2 个 CSV 打包成 ZIP）');
}

/* ========== [4] 改名清单 ========== */
{
  const b = boot(plan());
  b.fn(plan({ renamed: [] }), false);
  lacks('[4] 没改名就没有清单块', allText(b.els.modalBody), '改名清单');
}
{
  const b = boot(plan());
  b.fn(plan({ renamed: [{ from: 'A', to: 'A_2' }] }), false);
  has('[4] 一条改名', allText(b.els.modalBody), 'A → A_2');
}
{
  const b = boot(plan());
  b.fn(plan({ renamed: [
    { from: 'A', to: 'A_2' }, { from: 'A', to: 'A_2' }, { from: 'A', to: 'A_2' },
  ] }), false);
  has('[4] 相同改名聚合成 ×3', allText(b.els.modalBody), 'A → A_2 ×3');
}
{
  const b = boot(plan());
  b.fn(plan({ renamed: [
    { from: 'A', to: 'A_2', level: '系列' },
    { from: 'A', to: 'A_2', level: '广告组' },
  ] }), false);
  const t = allText(b.els.modalBody);
  has('[4] 层级不同算两种', t, 'A → A_2（系列）');
  has('[4] 第二种也列', t, 'A → A_2（广告组）');
}
{
  const many = [];
  for (let i = 0; i < 12; i++) many.push({ from: 'A' + i, to: 'A' + i + '_2' });
  const b = boot(plan());
  b.fn(plan({ renamed: many }), false);
  const t = allText(b.els.modalBody);
  has('[4] 超过 8 种写汇总', t, '… 共 12 种改名 / 12 处');
  lacks('[4] 第九种不单独列', t, 'A8 → A8_2');
}

/* ========== [5] 自检 ========== */
{
  const b = boot(plan());
  b.fn(plan({ issues: [] }), false);
  has('[5] 没问题写通过', allText(b.els.modalBody), '自检通过：没有发现会阻断导入的问题。');
}
{
  const b = boot(plan());
  b.fn(plan({ issues: [{ level: 'error', message: 'E1' }, { level: 'error', message: 'E2' }, { level: 'error', message: 'E3' }] }), false);
  const t = allText(b.els.modalBody);
  has('[5] 错误数与前两条', t, '3 个错误：E1；E2 …');
  lacks('[5] 第三条不列', t, 'E3');
}
{
  const b = boot(plan());
  b.fn(plan({ issues: [{ level: 'warn', message: 'W1' }] }), false);
  has('[5] 只有警告', allText(b.els.modalBody), '1 个警告：W1');
}
{
  const b = boot(plan());
  b.fn(plan({ issues: [{ level: 'warn', message: 'W1' }, { level: 'error', message: 'E1' }] }), false);
  const t = allText(b.els.modalBody);
  has('[5] 错误在前', t, '1 个错误：E1');
  has('[5] 警告在后', t, '1 个警告：W1');
}
{
  const b = boot(plan());
  b.fn(plan({ issues: [{ level: 'info', message: 'I1' }] }), false);
  has('[5] 只有 info 算通过', allText(b.els.modalBody), '自检通过');
}

/* ========== [6] 同名广告提醒 ========== */
{
  const b = boot(plan());
  b.fn(plan({ dupNames: null }), false);
  lacks('[6] 没有就不提', allText(b.els.modalBody), '组同名广告');
}
{
  const b = boot(plan());
  b.fn(plan({ dupNames: { groups: 4, ads: 9 } }), false);
  const t = allText(b.els.modalBody);
  has('[6] 说清几组几条', t, '检测到 4 组同名广告（9 条）');
  has('[6] 给出改法', t, '取消勾选「广告名保持原名」后重导');
}

/* ========== [7] 重画 ========== */
{
  const b = boot(plan());
  b.fn(plan({ renamed: [{ from: 'A', to: 'A_2' }] }), false);
  const first = b.els.modalBody.kids.length;
  b.fn(plan(), false);
  const t = allText(b.els.modalBody);
  lacks('[7] 第二次不带上有一次的改名', t, 'A → A_2');
  ok('[7] 每次都重新填', b.els.modalBody.kids.length > 0);
}

/* ========== [8] 源码守护 ========== */
const guards = [
  ['[8] 先记下计划', () => FN.indexOf('state.pendingExport = plan;') >= 0],
  ['[8] 错误与警告分开筛', () => FN.indexOf("plan.issues.filter(function (i) { return i.level === 'error'; })") >= 0],
  ['[8] 用 DocumentFragment 拼', () => FN.indexOf('document.createDocumentFragment()') >= 0],
  ['[8] 清空再填', () => FN.indexOf("els.modalBody.textContent = '';") >= 0],
  ['[8] 条件行都用 appendChild', () => FN.indexOf("kv.appendChild(h('span', { class: 'k', text: '链接替换' }));") >= 0],
  ['[8] 改名按 from\u0001to\u0001level 聚合', () => FN.indexOf("(r.from || '') + '\\u0001' + (r.to || '') + '\\u0001' + (r.level || '')") >= 0],
  ['[8] 改名最多 8 组', () => FN.indexOf('groups.slice(0, 8)') >= 0],
  ['[8] 自检错误只列两条', () => FN.indexOf('errs.slice(0, 2)') >= 0],
  ['[8] 末尾才露模态框', () => FN.lastIndexOf("els.modal.classList.remove('hidden')") > FN.indexOf("els.modalBody.textContent = ''")],
  ['[8] 按钮文案看分批', () => FN.indexOf("plan.batch ? '确认并下载 ZIP' : '确认导出'") >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 导出前预览：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 导出前预览全部通过（' + pass + ' 项）');
