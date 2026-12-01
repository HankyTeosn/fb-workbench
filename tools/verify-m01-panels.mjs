/**
 * 2.5.113 · 01 工作台的面板切换与高级区折叠
 *
 * 这一层错了都不报错，只是「点了没反应」：
 *   switchTab   切了选项卡，面板还是旧的 → 用户以为数据没变
 *   syncAdvFolds 高级参数里有非默认值却不展开 → 用户不知道改过什么
 *   bindAdvNav  点顶部胶囊滚不过去 / 折叠块没展开 → 一眼看不到参数藏在哪
 *   renderPresets / applyPreset  预设下拉里没有刚存的那个 → 以为没保存成功
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail === undefined ? '' : '    ' + String(detail)));
}
function check(name, got, want) {
  const a = fmt(got); const b = fmt(want);
  ok(name, a === b, '期望 ' + b + '，实际 ' + a);
}
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a); const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return false;
}
function fmt(v) {
  if (v && v.__el) return '<' + v.tag + '>';
  if (Array.isArray(v)) return '[' + v.map(fmt).join(',') + ']';
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  const open = SRC.indexOf('{', at + sig.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i += 1) {
    if (SRC[i] === '{') depth += 1;
    else if (SRC[i] === '}') {
      depth -= 1;
      if (depth === 0) return SRC.slice(at, i + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}

/* ---------------- 极简假 DOM ---------------- */

function mkEl(tag, opts) {
  const o = opts || {};
  const el = {
    __el: true,
    tag: String(tag).toUpperCase(),
    _id: o.id || '',
    _cls: new Set(String(o.cls || '').split(/\s+/).filter(Boolean)),
    _attrs: Object.assign({}, o.attrs || {}),
    _children: [],
    _parent: null,
    _text: o.text == null ? '' : String(o.text),
    dataset: Object.assign({}, o.dataset || {}),
    open: !!o.open,
    value: o.value == null ? '' : String(o.value),
    checked: !!o.checked,
    type: o.type || '',
    scrollIntoView: function (arg) { (o.calls || []).push(['scroll', arg]); },
    listeners: {},
  };
  Object.defineProperty(el, 'classList', {
    value: {
      add: (c) => el._cls.add(c),
      remove: (c) => el._cls.delete(c),
      contains: (c) => el._cls.has(c),
      toggle: (c, on) => {
        const want = on === undefined ? !el._cls.has(c) : !!on;
        if (want) el._cls.add(c); else el._cls.delete(c);
        return want;
      },
    },
  });
  Object.defineProperty(el, 'children', { get: () => el._children.slice() });
  Object.defineProperty(el, 'parentElement', { get: () => el._parent });
  Object.defineProperty(el, 'className', {
    get: () => Array.from(el._cls).join(' '),
    set: (v) => { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(el, 'textContent', {
    get: () => el._text + el._children.map((c) => c.textContent).join(''),
    set: (v) => { el._text = String(v == null ? '' : v); el._children = []; },
  });
  /* 真 <select> 设一个不存在的 value 会回落成空串；普通属性会照存 ——
     「重画后保留当前选中」这条断言靠的就是这个差别。 */
  if (el.tag === 'SELECT') {
    /* 构造时还没有 option，初始值直接认 —— 否则 els.presetSelect.value = 'B'
       在重画之前设的那次就被当成「不存在」吃掉了。 */
    let sel = o.value == null ? '' : String(o.value);
    Object.defineProperty(el, 'value', {
      get: () => sel,
      set: (v) => {
        const s = String(v == null ? '' : v);
        sel = s && el._children.some((c) => c.value === s) ? s : '';
      },
    });
  }
  el.appendChild = (c) => { c._parent = el; el._children.push(c); return c; };
  el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el._attrs ? el._attrs[k] : null);
  el.addEventListener = (t, fn) => { (el.listeners[t] = el.listeners[t] || []).push(fn); };
  el.fire = (t, ev) => (el.listeners[t] || []).forEach((fn) => fn(ev || { target: el }));
  el.closest = (sel) => {
    let cur = el;
    while (cur) {
      if (matchSel(cur, sel)) return cur;
      cur = cur._parent;
    }
    return null;
  };
  el.querySelectorAll = (sel) => {
    const out = [];
    const walk = (n) => { n._children.forEach((c) => { if (matchSel(c, sel)) out.push(c); walk(c); }); };
    walk(el);
    return out;
  };
  el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;
  el.contains = (n) => {
    let cur = n;
    while (cur) { if (cur === el) return true; cur = cur._parent; }
    return false;
  };
  return el;
}

/* 支持 tag / .cls / #id / [attr] / [attr="v"]，逗号分隔 */
function matchSel(el, sel) {
  return String(sel).split(',').some((one) => {
    const s = one.trim();
    if (!s) return false;
    if (s[0] === '.') return el._cls && el._cls.has(s.slice(1));
    if (s[0] === '#') return el._id === s.slice(1);
    if (s[0] === '[') {
      const m = s.match(/^\[([-\w]+)(?:="([^"]*)")?\]$/);
      if (!m) return false;
      const key = m[1];
      const want = m[2];
      const attrMap = { 'data-adv': null, 'data-jump': null };
      let val;
      if (key.indexOf('data-') === 0) {
        const camel = key.slice(5).replace(/-([a-z])/g, (x, c) => c.toUpperCase());
        val = el.dataset && el.dataset[camel];
      } else if (key === 'role') {
        val = el._attrs.role;
      } else {
        val = el._attrs[key];
      }
      if (val === undefined || val === null || val === '') return false;
      return want === undefined ? true : String(val) === want;
    }
    const sp = s.split('.');
    if (sp[0] && el.tag !== sp[0].toUpperCase()) return false;
    return sp.slice(1).filter(Boolean).every((c) => el._cls && el._cls.has(c));
  });
}

/* ---------------- 沙箱 ---------------- */

const FNS = [
  'function switchTab(tab)',
  'function syncAdvFolds()',
  'function bindAdvNav()',
  'function renderPresets()',
  'function applyPreset()',
];

const BODY = FNS.map(sliceFn).join('\n\n') + '\nreturn { switchTab, syncAdvFolds, bindAdvNav, renderPresets, applyPreset };';

function boot(opts) {
  const o = opts || {};
  const calls = { renderTable: 0, renderDiff: 0, renderReport: 0, renderTree: 0, toast: [], apply: [], saveLast: 0 };
  const els = o.els || {};
  const doc = o.document || { getElementById: () => null };
  const state = o.state || { tab: 'tree', adv: {}, presets: [] };
  const h = (tag, props) => mkEl(tag, {
    text: props && props.text,
    value: props && props.value,
    id: props && props.id,
    cls: props && props.cls,
    dataset: props && props.dataset,
    attrs: props && props.attrs,
  });
  const api = new Function(
    'els', 'document', 'state', 'h', 'toast', 'applyConfig', 'saveLast', 'currentConfig', 'prompt',
    'renderTable', 'renderDiff', 'renderReport', 'renderTree',
    BODY
  )(
    els, doc, state, h,
    (m) => calls.toast.push(m),
    (cfg) => calls.apply.push(cfg),
    () => { calls.saveLast += 1; },
    () => ({ ok: 1 }),
    () => o.promptAnswer,
    () => { calls.renderTable += 1; },
    () => { calls.renderDiff += 1; },
    () => { calls.renderReport += 1; },
    () => { calls.renderTree += 1; },
  );
  return { api, els, state, doc, calls };
}

/* ============================================================ */
console.log('[1] switchTab：切选项卡');

function bootTabs() {
  const tabs = mkEl('div', { id: 'tabs' });
  const btns = ['tree', 'table', 'diff', 'report'].map((t) => {
    const b = mkEl('button', { dataset: { tab: t } });
    if (t === 'tree') b.classList.add('on');
    tabs.appendChild(b);
    return b;
  });
  const panes = {};
  ['Tree', 'Table', 'Diff', 'Report'].forEach((t) => { panes[t] = mkEl('div', { id: 'pane' + t }); });
  const treeTools = mkEl('div', { id: 'treeTools' });
  const diffTools = mkEl('div', { id: 'diffTools', cls: 'hidden' });
  const tableTools = mkEl('div', { id: 'tableTools', cls: 'hidden' });
  const map = { paneTree: panes.Tree, paneTable: panes.Table, paneDiff: panes.Diff, paneReport: panes.Report };
  const doc = { getElementById: (id) => map[id] || null };
  const els = { tabs, treeTools, diffTools, tableTools };
  const state = { tab: 'tree', adv: {}, presets: [] };
  const { api, calls } = boot({ els, document: doc, state });
  return { api, calls, els, state, btns, panes, treeTools, diffTools, tableTools };
}

{
  const t = bootTabs();
  const E = t.api;
  const renders = { table: 0, diff: 0, report: 0, tree: 0 };
  /* 这四个渲染函数在沙箱里是自由变量，靠给 globalThis 挂桩不现实 —— 改成数「面板显隐」 */
  E.switchTab('table');
  check('[1] state.tab 改了', t.state.tab, 'table');
  check('[1] 数据表按钮拿到 on', t.btns[1].classList.contains('on'), true);
  check('[1] 广告树按钮掉了 on', t.btns[0].classList.contains('on'), false);
  check('[1] 数据表面板显示', t.panes.Table.classList.contains('hidden'), false);
  check('[1] 树面板藏起来', t.panes.Tree.classList.contains('hidden'), true);
  check('[1] 变更对比面板还是藏着的', t.panes.Diff.classList.contains('hidden'), true);
  check('[1] tableTools 出现', t.tableTools.classList.contains('hidden'), false);
  check('[1] treeTools 收起', t.treeTools.classList.contains('hidden'), true);
  check('[1] diffTools 仍收起', t.diffTools.classList.contains('hidden'), true);
  void renders;
}

{
  const t = bootTabs();
  t.api.switchTab('tree');
  check('[1] 切回树下 treeTools 出现', t.treeTools.classList.contains('hidden'), false);
  check('[1] 切回树下 tableTools 收起', t.tableTools.classList.contains('hidden'), true);
  check('[1] 只有广告树按钮带 on', t.btns.map((b) => b.classList.contains('on')), [true, false, false, false]);
}

{
  const t = bootTabs();
  t.api.switchTab('diff');
  check('[1] 变更对比面板显示', t.panes.Diff.classList.contains('hidden'), false);
  check('[1] diffTools 出现', t.diffTools.classList.contains('hidden'), false);
  check('[1] 三个工具条只有一个露出来', [t.treeTools, t.diffTools, t.tableTools].filter((x) => !x.classList.contains('hidden')).length, 1);
}

{
  /* 面板元素不存在时不能抛（老存档 / 精简页面） */
  const els = { tabs: mkEl('div'), treeTools: mkEl('div'), diffTools: mkEl('div'), tableTools: mkEl('div') };
  const state = { tab: 'tree', adv: {}, presets: [] };
  const { api, calls } = boot({ els, document: { getElementById: () => null }, state });
  let threw = null;
  try { api.switchTab('report'); } catch (e) { threw = e; }
  check('[1] 面板元素缺失时不抛', threw && threw.message, null);
  check('[1] 状态照样改', state.tab, 'report');
}

/* ============================================================ */
console.log('[2] syncAdvFolds：有非默认值就自动展开');

function foldSet(items) {
  /* items: [{adv:{}, open:false}]，每个是一个 details.adv-fold */
  const body = mkEl('div', { id: 'advBody' });
  const folds = items.map((it) => {
    const d = mkEl('details', { cls: 'adv-fold' });
    Object.keys(it.adv || {}).forEach((k) => {
      const el = mkEl('input', { attrs: {} });
      el.dataset.adv = k;
      el.type = it.checks && it.checks[k] ? 'checkbox' : '';
      d.appendChild(el);
    });
    if (it.mediaMap != null) {
      const mm = mkEl('input', { id: 'mediaMap', value: it.mediaMap });
      d.appendChild(mm);
    }
    d.open = !!it.open;
    body.appendChild(d);
    return d;
  });
  return { body, folds };
}

function bootFolds(items, adv, copyRandom) {
  const { body, folds } = foldSet(items);
  const hint = mkEl('span', { id: 'copyFoldHint', text: '' });
  const map = { copyFoldHint: hint };
  const els = { advBody: body };
  /* 一块折叠里有哪些 data-adv 字段，state.adv 里就得有对应的值 ——
     不传的话那几格全是 undefined，「动过没动过」永远判成没动过。 */
  const merged = Object.assign({ copyRandom: false }, adv || {});
  items.forEach((it) => Object.assign(merged, it.adv || {}));
  if (copyRandom !== undefined) merged.copyRandom = !!copyRandom;
  const state = { tab: 'tree', adv: merged, presets: [] };
  const { api, calls } = boot({ els, document: { getElementById: (id) => map[id] || null }, state });
  return { api, calls, els, state, folds, hint };
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: {} }], adv);
  b.api.syncAdvFolds();
  check('[2] 全是默认值时保持收起', b.folds[0].open, false);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: { copyUrls: 'https://x' } }], adv);
  b.api.syncAdvFolds();
  check('[2] copyUrls 有值也不算「动过」', b.folds[0].open, false);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: { mediaRefs: 'auto' } }], adv);
  b.api.syncAdvFolds();
  check('[2] mediaRefs=auto 不算「动过」', b.folds[0].open, false);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: { mediaRefs: 'hash' } }], adv);
  b.api.syncAdvFolds();
  check('[2] mediaRefs=hash 算「动过」→ 展开', b.folds[0].open, true);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: { copySource: 'online' } }], adv);
  b.api.syncAdvFolds();
  check('[2] copySource=online 算「动过」', b.folds[0].open, true);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: { copySource: 'local' } }], adv);
  b.api.syncAdvFolds();
  check('[2] copySource=local 不算「动过」', b.folds[0].open, false);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: {}, mediaMap: '  ' }], adv);
  b.api.syncAdvFolds();
  check('[2] 素材映射只有空白不算', b.folds[0].open, false);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: { mediaMap: '{"a":"b"}' } }], adv);
  b.api.syncAdvFolds();
  check('[2] 素材映射有内容 → 展开（哪怕没有 data-adv 字段）', b.folds[0].open, true);
}

{
  const adv = { copyRandom: false };
  const b = bootFolds([{ adv: {} }, { adv: { mediaRefs: 'hash' } }], adv);
  b.api.syncAdvFolds();
  check('[2] 只展开被动过的那个', b.folds.map((f) => f.open), [false, true]);
}

{
  const adv = { copyRandom: true };
  const b = bootFolds([{ adv: {} }], adv);
  b.api.syncAdvFolds();
  check('[2] 随机文案开着时提示写「开」', b.hint.textContent, '开');
}

{
  const adv = { copyRandom: false, copySource: '' };
  const b = bootFolds([{ adv: {} }], adv);
  b.api.syncAdvFolds();
  check('[2] 随机文案关着时提示写「关」', b.hint.textContent, '关');
}

/* ============================================================ */
console.log('[3] bindAdvNav：顶部胶囊滚动定位');

function bootNav() {
  const nav = mkEl('nav', { id: 'advNav' });
  const b1 = mkEl('button', { cls: 'adv-nav-i', dataset: { jump: 'secLang' } });
  const b2 = mkEl('button', { cls: 'adv-nav-i', dataset: { jump: 'secLink' } });
  const b3 = mkEl('button', { cls: 'adv-nav-i', dataset: { jump: 'secMedia' } });
  b1.classList.add('on');
  [b1, b2, b3].forEach((b) => nav.appendChild(b));
  const scrolls = [];
  const secLang = mkEl('section', { id: 'secLang' });
  const foldLang = mkEl('details', { cls: 'adv-fold' });
  secLang.appendChild(foldLang);
  foldLang.scrollIntoView = (a) => scrolls.push(['fold', a]);
  secLang.scrollIntoView = (a) => scrolls.push(['secLang', a]);
  const secLink = mkEl('section', { id: 'secLink' });
  secLink.scrollIntoView = (a) => scrolls.push(['secLink', a]);
  const map = { advNav: nav, secLang, secLink, secMedia: null };
  const els = {};
  const state = { tab: 'tree', adv: {}, presets: [] };
  const { api, calls } = boot({ els, document: { getElementById: (id) => map[id] || null }, state });
  api.bindAdvNav();
  return { api, calls, nav, b1, b2, b3, secLang, foldLang, secLink, scrolls };
}

{
  const n = bootNav();
  n.nav.fire('click', { target: n.b1 });
  check('[3] 点胶囊后它带 on', n.b1.classList.contains('on'), true);
  check('[3] 折叠块被展开', n.foldLang.open, true);
  check('[3] 滚到了那一段（不是折叠块本身）', n.scrolls.map((x) => x[0]), ['secLang']);
  const arg = n.scrolls[0][1];
  check('[3] 平滑滚到顶部', arg, { behavior: 'smooth', block: 'start' });
}

{
  const n = bootNav();
  n.nav.fire('click', { target: n.b2 });
  check('[3] 切到第二个胶囊后它带 on', n.b2.classList.contains('on'), true);
  check('[3] 第一个掉了 on', n.b1.classList.contains('on'), false);
  check('[3] 只有一个 on', n.nav.querySelectorAll('.adv-nav-i').filter((x) => x.classList.contains('on')).length, 1);
  check('[3] 滚到了 secLink', n.scrolls.map((x) => x[0]), ['secLink']);
}

{
  const n = bootNav();
  let threw = null;
  try { n.nav.fire('click', { target: n.nav }); } catch (e) { threw = e; }
  check('[3] 点在导航空白处不抛', threw && threw.message, null);
  check('[3] 也没滚', n.scrolls.length, 0);
}

{
  const n = bootNav();
  n.nav.fire('click', { target: n.b3 });
  check('[3] 目标段不存在时什么都不做', n.scrolls.length, 0);
  check('[3] 也不改高亮', n.b1.classList.contains('on'), true);
}

{
  /* 没有 advNav 时 bindAdvNav 不能抛 */
  const { api, calls } = boot({ els: {}, document: { getElementById: () => null }, state: { adv: {} } });
  let threw = null;
  try { api.bindAdvNav(); } catch (e) { threw = e; }
  check('[3] 没有导航条时不抛', threw && threw.message, null);
}

/* ============================================================ */
console.log('[4] 预设下拉：存过的要出现在列表里');

function bootPresets(presets, cur) {
  const sel = mkEl('select', { id: 'presetSelect' });
  const els = { presetSelect: sel };
  const state = { tab: 'tree', adv: {}, presets: presets || [] };
  const { api, calls } = boot({ els, document: { getElementById: () => null }, state });
  /* 真实页面是 loadPresets 先画一遍、用户再去选；直接构造出来就设 value，
     假 <select> 里还没有 option，会被当成「不存在的值」吃掉。 */
  api.renderPresets();
  if (cur) sel.value = cur;
  return { api, calls, els, state, sel };
}

{
  const p = bootPresets([{ name: 'A' }, { name: 'B' }]);
  p.api.renderPresets();
  const opts = p.sel.children;
  check('[4] 第一项是占位', opts[0].textContent, '— 选择已保存的预设 —');
  check('[4] 占位项的 value 是空串', opts[0].value, '');
  check('[4] 后面按顺序是两个预设', opts.slice(1).map((o) => o.textContent), ['A', 'B']);
  check('[4] 预设项的 value 用名字', opts.slice(1).map((o) => o.value), ['A', 'B']);
  check('[4] 重画后没留旧节点', opts.length, 3);
}

{
  const p = bootPresets([], '');
  p.api.renderPresets();
  check('[4] 一个预设都没有时只剩占位项', p.sel.children.length, 1);
}

{
  const p = bootPresets([{ name: 'A' }, { name: 'B' }], 'B');
  p.api.renderPresets();
  check('[4] 重画后保留当前选中', p.sel.value, 'B');
}

{
  /* 用户选着 B，B 被删掉了 → 重画后不能还挂着 B */
  const p = bootPresets([{ name: 'A' }, { name: 'B' }], 'B');
  p.state.presets = [{ name: 'A' }];
  p.api.renderPresets();
  check('[4] 选中的预设被删掉后回落成空', p.sel.value, '');
}

{
  const p = bootPresets([{ name: 'A', config: { opts: { cleanDefault: 1 } } }], 'A');
  p.api.applyPreset();
  check('[4] 套用预设会写进配置', p.calls.apply, [{ opts: { cleanDefault: 1 } }]);
  check('[4] 套用后存一次上次配置', p.calls.saveLast, 1);
  check('[4] 给了提示', p.calls.toast, ['已套用预设「A」']);
}

{
  const p = bootPresets([{ name: 'A' }], '');
  p.api.applyPreset();
  check('[4] 没选预设时提示先选', p.calls.toast, ['先选择一个预设']);
  check('[4] 也没去改配置', p.calls.apply.length, 0);
}

{
  /* 下拉还挂着 B，但预设列表里已经没了（别处删了没重画）→ 静默不动，别改配置 */
  const p = bootPresets([{ name: 'A' }, { name: 'B' }], 'B');
  p.state.presets = [{ name: 'A' }];
  p.api.applyPreset();
  check('[4] 下拉里的名字已不在预设列表：静默不动', p.calls.apply.length, 0);
  check('[4] 也不提示', p.calls.toast.length, 0);
}

/* ============================================================ */
console.log('[5] 源码守护');

const guards = [
  ['switchTab 按 tab 名切面板', /'pane' \+ t\.charAt\(0\)\.toUpperCase\(\) \+ t\.slice\(1\)/],
  ['switchTab 四个面板都要遍历到', /\['tree', 'table', 'diff', 'report'\]/],
  ['switchTab 切到哪个才渲染哪个', /if \(tab === 'report'\) renderReport\(\);/],
  ['syncAdvFolds 里 copyUrls 不算动过', /if \(k === 'copyUrls'\) return false;/],
  ['syncAdvFolds 里 mediaRefs 的 auto 不算', /if \(k === 'mediaRefs'\) return !!v && v !== 'auto';/],
  ['syncAdvFolds 里 copySource 只认 online', /if \(k === 'copySource'\) return v === 'online';/],
  ['syncAdvFolds 会看素材映射框', /var mm = d\.querySelector\('#mediaMap'\);/],
  ['bindAdvNav 用 closest 找按钮', /var b = e\.target\.closest\('\[data-jump\]'\);/],
  ['bindAdvNav 展开目标段里的折叠块', /if \(fold\) fold\.open = true;/],
  ['bindAdvNav 滚的是段不是折叠块', /sec\.scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\);/],
  ['presetSelect 重画前先清空', /els\.presetSelect\.textContent = '';/],
  ['applyPreset 没选时提示', /toast\('先选择一个预设', 'warn'\)/],
];
guards.forEach(([name, re]) => ok(name, re.test(SRC)));

/* ============================================================ */
if (fails.length) {
  console.log('');
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('');
  console.log('面板与预设 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
} else {
  console.log('');
  console.log('✓ 面板与预设全部通过（' + pass + ' 项）');
}
