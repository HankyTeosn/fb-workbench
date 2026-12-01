/* 2.5.169 树列渲染（treeColumn）+ 启动（init）。
   树列的 render 直接造 DOM 并读 checked / indeterminate，所以 h 桩必须真实现。 */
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
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 240)) + ' 里没有 ' + JSON.stringify(needle));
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

const TREE = sliceBalanced('  function treeColumn() {');
const INIT = sliceBalanced('  function init() {');

/* ---------- 假 DOM ---------- */
function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    attrs: {},
    _cls: '',
    _text: '',
    _listeners: {},
    checked: false,
    indeterminate: false,
    style: {},
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    fire(t, ev) {
      const list = this._listeners[t] || [];
      const e = Object.assign({ stopPropagation() { e.stopped = true; } }, ev);
      list.forEach((fn) => fn(e));
      return e;
    },
  };
  Object.defineProperty(el, 'className', {
    get() { return this._cls; },
    set(v) { this._cls = v; },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return this._text; },
    set(v) { this._text = String(v); this.children.length = 0; },
  });
  return el;
}

/* h(tag, attrs, children) —— 要真的把 class / text / html / style 落上去 */
function mkH() {
  return function h(tag, attrs, kids) {
    const el = mkEl(tag);
    attrs = attrs || {};
    if (attrs.class) el._cls = attrs.class;
    if (attrs.type) el.type = attrs.type;
    if (attrs.title !== undefined) el.title = attrs.title;
    if (attrs.text !== undefined) el._text = String(attrs.text);
    if (attrs.html !== undefined) el._html = String(attrs.html);
    if (attrs.style) el.style = attrs.style;
    if (kids) kids.forEach((k) => { if (k) el.appendChild(k); });
    return el;
  };
}

function walk(node, fn) {
  if (!node) return;
  fn(node);
  (node.children || []).forEach((c) => walk(c, fn));
}
function find(node, pred) {
  let hit = null;
  walk(node, (n) => { if (!hit && pred(n)) hit = n; });
  return hit;
}

/* ---------- [A] treeColumn ---------- */
function bootTree(o) {
  o = o || {};
  const calls = { sync: 0, tree: 0, stats: 0, exp: 0, compute: 0, build: 0 };
  const state = {
    collapsed: new Set(o.collapsed || []),
    selected: new Set(o.selected || []),
  };
  const adRowsOf = o.adRowsOf || (() => ['r1', 'r2']);
  const mod = new Function(
    'state', 'h', 'collectAdRows', 'syncCheckAll', 'renderStats', 'renderExport',
    'scheduleCompute', 'renderTree', 'buildTreeRows',
    TREE + '\nreturn treeColumn;'
  )(
    state, mkH(), (r) => adRowsOf(r),
    () => { calls.sync++; }, () => { calls.stats++; }, () => { calls.exp++; },
    () => { calls.compute++; }, () => { calls.tree++; }, () => { calls.build++; }
  );
  const col = mod();
  return { col, state, calls };
}

{
  const b = bootTree();
  eq('[1] 列键与标题', [b.col.key, b.col.label, b.col.width], ['name', '名称', 'auto']);
}

/* 广告行 */
{
  const b = bootTree({ selected: ['r1'] });
  const el = b.col.render({ kind: 'a', key: 'a1', name: '广告甲', depth: 2, row: 'r1' });
  eq('[2] 外层类是 tree-name', el._cls, 'tree-name');
  eq('[2] 缩进按深度', el.style.paddingLeft, '36px');
  const kids = el.children;
  eq('[2] 徽标 + 勾选框 + 箭头 + 名字', kids.length, 4);
  eq('[2] 徽标带 kind', kids[0]._cls, 'tree-badge a');
  eq('[2] 已选就勾上', kids[1].checked, true);
  eq('[2] 广告行箭头是叶子', kids[2]._cls, 'tw leaf');
  eq('[2] 叶子没有 svg', kids[2]._html, '');
  eq('[2] 名字', [kids[3]._text, kids[3]._cls], ['广告甲', 'nm']);
  eq('[2] 名字 title 用于悬停看全', kids[3].title, '广告甲');
}
{
  const b = bootTree({ selected: [] });
  const el = b.col.render({ kind: 'a', key: 'a1', name: '广告甲', depth: 0, row: 'r1' });
  const cb = el.children[1];
  eq('[3] 没选就不勾', cb.checked, false);
  ok('[3] 广告行不用半选态', !cb.indeterminate);
  const ev = cb.fire('click');
  eq('[4] 点勾选框不冒泡', !!ev.stopped, true);
  eq('[4] 点了还没改选中集（只处理 change）', b.state.selected.has('r1'), false);
  cb.checked = true;
  cb.fire('change');
  eq('[5] 勾上就加进选中集', b.state.selected.has('r1'), true);
  eq('[5] 刷新三处', [b.calls.sync, b.calls.stats, b.calls.exp, b.calls.compute], [1, 1, 1, 1]);
  cb.checked = false;
  cb.fire('change');
  eq('[5b] 取消就移出', b.state.selected.has('r1'), false);
}

/* 系列行 */
{
  const b = bootTree({ selected: ['r1', 'r2'] });
  const el = b.col.render({ kind: 'c', key: 'c1', name: '系列甲', depth: 1, count: 3 });
  const cb = el.children[1];
  eq('[6] 全选时勾上', cb.checked, true);
  eq('[6] 全选不是半选', cb.indeterminate, false);
  eq('[6] 系列名加粗', el.children[3]._cls, 'nm b');
  eq('[6] 系列显示条数', el.children[4]._text, '· 3');
  eq('[6] 系列行有箭头', el.children[2]._cls, 'tw');
}
{
  const b = bootTree({ selected: ['r1'] });
  const el = b.col.render({ kind: 'c', key: 'c1', name: '系列甲', depth: 1, count: 3 });
  const cb = el.children[1];
  eq('[7] 选了一部分不勾', cb.checked, false);
  eq('[7] 选了一部分是半选', cb.indeterminate, true);
}
{
  const b = bootTree({ selected: [] });
  const el = b.col.render({ kind: 'c', key: 'c1', name: '系列甲', depth: 1, count: 0 });
  const cb = el.children[1];
  eq('[8] 一个都没选', [cb.checked, cb.indeterminate], [false, false]);
  eq('[8] 没有条数不显示', el.children.length, 4);
}
{
  const b = bootTree({ selected: [] });
  const el = b.col.render({ kind: 'c', key: 'c1', name: '系列甲', depth: 1, count: 3 });
  const cb = el.children[1];
  cb.checked = true;
  cb.fire('change');
  eq('[9] 系列勾上就全加', Array.from(b.state.selected).sort(), ['r1', 'r2']);
  eq('[9] 系列改了要重画树', [b.calls.tree, b.calls.sync], [1, 0]);
  cb.checked = false;
  cb.fire('change');
  eq('[9b] 系列取消就全删', Array.from(b.state.selected), []);
}
{
  const b = bootTree({ adRowsOf: () => [] });
  const el = b.col.render({ kind: 'c', key: 'c1', name: '空系列', depth: 0, count: 0 });
  const cb = el.children[1];
  eq('[10] 一个广告都没有不算全选', cb.checked, false);
  eq('[10] 也不算半选', cb.indeterminate, false);
}

/* 折叠箭头 */
{
  const b = bootTree({ collapsed: ['c1'] });
  const el = b.col.render({ kind: 'c', key: 'c1', name: '系列甲', depth: 0, count: 1 });
  const tw = el.children[2];
  has('[11] 折叠时箭头向右', tw._html, 'M4.5 2.5L8 6l-3.5 3.5');
  const ev = tw.fire('click');
  eq('[11] 点箭头不冒泡', !!ev.stopped, true);
  eq('[11] 展开后从折叠集移除', b.state.collapsed.has('c1'), false);
  eq('[11] 展开要重建行', [b.calls.build, b.calls.tree], [1, 1]);
}
{
  const b = bootTree({ collapsed: [] });
  const el = b.col.render({ kind: 's', key: 's1', name: '广告组甲', depth: 1, count: 2 });
  const tw = el.children[2];
  has('[12] 展开时箭头向下', tw._html, 'M2.5 4.5L6 8l3.5-3.5');
  tw.fire('click');
  eq('[12] 点了加进折叠集', b.state.collapsed.has('s1'), true);
}
{
  const b = bootTree();
  const el = b.col.render({ kind: 'a', key: 'a1', name: '广告', depth: 0, row: 'r1' });
  const tw = el.children[2];
  eq('[13] 叶子没有点击监听', Object.keys(tw._listeners).length, 0);
}

/* 广告组 */
{
  const b = bootTree({ selected: ['r1', 'r2'] });
  const el = b.col.render({ kind: 's', key: 's1', name: '广告组甲', depth: 1, count: 2 });
  eq('[14] 广告组名字淡化', el.children[3]._cls, 'nm dim2');
  eq('[14] 广告组徽标', el.children[0]._cls, 'tree-badge s');
}

/* ---------- [B] init ---------- */
function bootInit(o) {
  o = o || {};
  const calls = [];
  const ids = [];
  const els = {};
  const state = { adv: { copyUrls: o.copyUrlsDefault === undefined ? 'https://default' : o.copyUrlsDefault } };
  const mk = (name) => {
    const el = mkEl('div');
    el.value = '';
    el._id = name;
    return el;
  };
  const $ = (id) => {
    ids.push(id);
    if (!els[id]) els[id] = (o.missing && o.missing.indexOf(id) >= 0) ? null : mk(id);
    return els[id];
  };
  const store = {
    langPoolText: '[内置池]',
    LANG_POOL_TEXT: '[内置池]',
  };
  const listeners = [];
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { listeners.push(fn); } },
    },
  };
  if (o.noChrome) chrome.runtime = {};
  const mod = new Function(
    '$', 'els', 'state', 'E', 'localStorage', 'chrome', 'MEDIA_MODE_KEY', 'Uint8Array',
    'syncMediaMode', 'renderLangOptions', 'buildTables', 'bindEvents', 'setPane',
    'loadPresets', 'restoreLast', 'renderAll', 'parseBuffers', 'openHelp',
    INIT + '\nreturn init;'
  )(
    $, els, state, store,
    o.storageThrow ? { getItem() { throw new Error('no'); } } : { getItem: (k) => (o.stored === undefined ? null : o.stored) },
    o.noChrome ? {} : chrome, 'm01.mediaMode', Uint8Array,
    (a) => calls.push(['syncMediaMode', a]),
    () => calls.push(['renderLangOptions']),
    () => calls.push(['buildTables']),
    () => calls.push(['bindEvents']),
    (p) => calls.push(['setPane', p]),
    () => calls.push(['loadPresets']),
    () => calls.push(['restoreLast']),
    () => calls.push(['renderAll']),
    (items, gen) => calls.push(['parseBuffers', items, gen]),
    () => calls.push(['openHelp'])
  );
  return { fn: mod, els, state, calls, ids, listeners };
}

{
  const b = bootInit();
  b.fn();
  ok('[15] 收集了上百个元素', b.ids.length > 100);
  eq('[15] 语言池填内置', b.els.langPool.value, '[内置池]');
  eq('[16] 文案源地址空着就填回来', b.els.copyUrls.value, 'https://default');
}
{
  const b = bootInit();
  b.fn();
  b.els.copyUrls.value = 'https://user';
  b.calls.length = 0;
  b.fn();
  eq('[17] 已经填了就不动', b.els.copyUrls.value, 'https://user');
}
{
  const b = bootInit({ stored: 'bm' });
  b.fn();
  eq('[18] 上次选过素材来源就恢复', b.els.mediaMode.value, 'bm');
}
{
  const b = bootInit({ stored: 'weird' });
  b.fn();
  eq('[19] 认不出的来源不恢复', b.els.mediaMode.value, '');
}
{
  const b = bootInit({ storageThrow: true });
  let threw = null;
  try { b.fn(); } catch (e) { threw = e; }
  eq('[20] localStorage 抛错不中断', threw && threw.message, null);
  eq('[20] 照样往下走', b.calls.length > 0, true);
}
{
  const b = bootInit();
  b.fn();
  eq('[21] 启动顺序固定', b.calls, [
    ['syncMediaMode', false], ['renderLangOptions'], ['buildTables'], ['bindEvents'],
    ['setPane', 'file'], ['loadPresets'], ['restoreLast'], ['renderAll'],
  ]);
}
{
  const b = bootInit();
  b.fn();
  eq('[22] 挂了消息监听', b.listeners.length, 1);
  b.listeners[0]({ type: 'loadFile', buffer: [1, 2, 3], name: 'a.csv' });
  const c = b.calls.filter((x) => x[0] === 'parseBuffers')[0];
  eq('[22] 走解析', c[1].length, 1);
  eq('[22] 名字照传', c[1][0].name, 'a.csv');
  eq('[22] 大小按字节', c[1][0].size, 3);
  eq('[22] 转成 Uint8Array', Array.from(c[1][0].u8), [1, 2, 3]);
}
{
  const b = bootInit();
  b.fn();
  b.listeners[0]({ type: 'loadFile', buffer: [9] });
  const c = b.calls.filter((x) => x[0] === 'parseBuffers')[0];
  eq('[23] 没给名字用 export.csv', c[1][0].name, 'export.csv');
}
{
  const b = bootInit();
  b.fn();
  const before = b.calls.length;
  b.listeners[0]({ type: 'whatever' });
  eq('[24] 别的消息不理', b.calls.length, before);
}
{
  const b = bootInit();
  b.fn();
  b.listeners[0]({ type: 'openHelp' });
  eq('[25] 打开帮助', b.calls.filter((x) => x[0] === 'openHelp').length, 1);
}
{
  const b = bootInit({ noChrome: true });
  let threw = null;
  try { b.fn(); } catch (e) { threw = e; }
  eq('[26] 没有 onMessage 也不抛', threw && threw.message, null);
  eq('[26] 也没有监听可挂', b.listeners.length, 0);
}

/* ---------- [C] 源码守护 ---------- */
const guards = [
  ['[27] 广告行勾选读 state.selected', () => TREE.indexOf('cb.checked = state.selected.has(r.row);') >= 0],
  ['[27] 系列行全选看条数相等', () => TREE.indexOf('cb.checked = sel > 0 && sel === rows.length;') >= 0],
  ['[27] 半选是 0 < sel < 全部', () => TREE.indexOf('cb.indeterminate = sel > 0 && sel < rows.length;') >= 0],
  ['[27] 点勾选框要 stopPropagation', () => (TREE.match(/e\.stopPropagation\(\)/g) || []).length >= 2],
  ['[27] 广告行改了只刷新不重画树', () => TREE.indexOf('syncCheckAll(); renderStats(); renderExport(); scheduleCompute();') >= 0],
  ['[27] 系列行改了要重画树', () => TREE.indexOf('renderTree(); renderStats(); renderExport(); scheduleCompute();') >= 0],
  ['[27] 折叠箭头有两种方向', () => TREE.indexOf('M4.5 2.5L8 6l-3.5 3.5') >= 0 && TREE.indexOf('M2.5 4.5L6 8l3.5-3.5') >= 0],
  ['[27] 叶子没有箭头监听', () => TREE.indexOf('if (hasKids) {\n          tw.addEventListener') >= 0],
  ['[27] 缩进是深度乘 18', () => TREE.indexOf('(r.depth * 18) + \'px\'') >= 0],
  ['[27] init 收集元素在一个数组里 forEach', () => INIT.indexOf('.forEach(function (id) { els[id] = $(id); });') >= 0],
  ['[27] 语言池注释说明不给用户改', () => INIT.indexOf('// 内置池，不给用户改') >= 0],
  ['[27] 素材来源用 try 包住', () => INIT.indexOf("try {\n      var mm = localStorage.getItem(MEDIA_MODE_KEY);") >= 0],
  ['[27] popup 交接只认 loadFile 与 openHelp', () => INIT.indexOf("msg.type === 'loadFile'") >= 0 && INIT.indexOf("msg.type === 'openHelp'") >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 树列与启动：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 树列与启动全部通过（' + pass + ' 项）');
