/* 01 工作台的绑定层：文件/视图/弹窗/预设四组 addEventListener。
   这些函数只注册监听、不承载业务，所以「点了没反应」不会被任何现有测试发现。
   做法：切出六个 bind 函数 + clearSearch，注入假 els / 假 window / 假 document，
   然后手动派发事件，看被调的函数对不对、调没调。 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});
function check(name, got, want) {
  const ok = (() => {
    try { return JSON.stringify(got) === JSON.stringify(want); } catch (e) { return got === want; }
  })();
  if (ok) { pass++; return; }
  fails.push(name + '：期望 ' + fmt(want) + '，实际 ' + fmt(got));
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '：' + detail : ''));
}
function fmt(v) {
  try { return typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v); } catch (e) { return String(v); }
}

/* ---------- 从源码里切函数（按花括号配平） ---------- */
function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  const s = SRC.indexOf('{', at);
  let d = 0;
  for (let i = s; i < SRC.length; i++) {
    if (SRC[i] === '{') d++;
    else if (SRC[i] === '}') { d--; if (!d) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

/* ---------- 极简假 DOM ---------- */
/* 只认 'tag'、'[data-x]'、'[data-x="v"]'、'button[data-x]' 这几种，够用就行 */
function matchSelf(el, sel) {
  const m = String(sel).match(/^([a-z0-9]*)(?:\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\])?$/i);
  if (!m) return false;
  const tag = m[1];
  const attr = m[2];
  const val = m[3];
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  if (attr) {
    const key = attr.replace(/^data-/, '').replace(/-([a-z])/g, (_x, c) => c.toUpperCase());
    const v = el.dataset[key];
    if (v === undefined) return false;
    if (val !== undefined && String(v) !== val) return false;
  }
  return true;
}

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _children: [],
    _listeners: {},
    _cls: new Set(),
    dataset: {},
    value: '',
    textContent: '',
    checked: false,
    clickCount: 0,
    _dispatched: [],
  };
  el.classList = {
    add: (c) => { el._cls.add(c); },
    remove: (c) => { el._cls.delete(c); },
    contains: (c) => el._cls.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !el._cls.has(c) : !!force;
      if (on) el._cls.add(c); else el._cls.delete(c);
      return on;
    },
  };
  el.addEventListener = (t, fn) => { (el._listeners[t] = el._listeners[t] || []).push(fn); };
  el.appendChild = (c) => { el._children.push(c); c.parentElement = el; return c; };
  el.click = () => { el.clickCount++; el.fire('click', {}); };
  el.fire = (t, extra) => {
    const ev = Object.assign({
      type: t, target: el, preventDefault() { ev.defaultPrevented = true; },
      stopPropagation() {}, defaultPrevented: false,
    }, extra || {});
    (el._listeners[t] || []).forEach((fn) => fn(ev));
    return ev;
  };
  Object.defineProperty(el, 'children', { get: () => el._children, configurable: true });
  el.closest = (sel) => (matchSelf(el, sel) ? el : null);
  el.querySelectorAll = () => [];
  el.querySelector = () => null;
  return el;
}

function boot(opts) {
  const o = opts || {};
  const calls = {
    readFiles: [], loadDemo: 0, switchTab: [], buildTreeRows: 0, renderTree: 0,
    renderStats: 0, renderExport: 0, recompute: 0, renderTable: 0, renderDiff: 0,
    clearSearch: 0, computePlan: 0, openPreview: [], closeModal: 0, doExport: [],
    exportMediaList: 0, openHelp: 0, savePreset: 0, applyPreset: 0, deletePreset: 0,
    exportPresets: 0, importPresets: 0,
  };

  const els = {
    drop: mkEl('div'), fileInput: mkEl('input'), emptyPick: mkEl('button'),
    emptyDemo: mkEl('button'), dropOverlay: mkEl('div'),
    tabs: mkEl('nav'), search: mkEl('input'), searchClear: mkEl('button'),
    checkAll: mkEl('input'), colViewSeg: mkEl('div'), onlyChanged: mkEl('input'),
    btnPreview: mkEl('button'), btnExport: mkEl('button'),
    modalClose: mkEl('button'), modalCancel: mkEl('button'),
    modal: mkEl('div'), modalOk: mkEl('button'),
    btnReport: mkEl('button'), btnMedia: mkEl('button'), btnHelp: mkEl('button'),
    presetSave: mkEl('button'), presetApply: mkEl('button'), presetDel: mkEl('button'),
    presetExport: mkEl('button'), presetImport: mkEl('button'), presetFile: mkEl('input'),
  };
  els.modal.classList.add('hidden');

  const state = Object.assign({ selected: new Set(), search: '', colView: 'all', onlyChanged: false }, o.state || {});

  /* 假时钟：debounce 走它 */
  const timers = [];
  let now = 0;
  const win = mkEl('window');
  win.setTimeout = (fn, ms) => { timers.push({ at: now + (ms || 0), fn }); return timers.length; };
  win.clearTimeout = () => {};
  function tick(ms) {
    now += ms;
    for (;;) {
      const i = timers.findIndex((t) => t.at <= now);
      if (i < 0) break;
      const t = timers.splice(i, 1)[0];
      t.fn();
    }
  }
  const U = {
    debounce: (fn, ms) => {
      let id = null;
      return function (...a) {
        if (id) win.clearTimeout(id);
        id = win.setTimeout(() => { id = null; fn.apply(null, a); }, ms);
      };
    },
  };

  const doc = mkEl('document');

  const BODY = [
    sliceFn('function clearSearch()'),
    sliceFn('function bindFileEvents()'),
    sliceFn('function bindViewEvents()'),
    sliceFn('function bindModalEvents()'),
    sliceFn('function bindPresetEvents()'),
  ].join('\n');

  const api = new Function(
    'els', 'state', 'window', 'document', 'U',
    'readFiles', 'loadDemo', 'switchTab', 'buildTreeRows', 'renderTree',
    'visibleTreeRows', 'renderStats', 'renderExport', 'recompute',
    'renderTable', 'renderDiff', 'computePlan', 'openPreview', 'closeModal',
    'doExport', 'exportMediaList', 'openHelp', 'savePreset', 'applyPreset',
    'deletePreset', 'exportPresets', 'importPresets',
    BODY + '\nreturn { clearSearch, bindFileEvents, bindViewEvents, bindModalEvents, bindPresetEvents };'
  )(
    els, state, win, doc, U,
    (files) => { calls.readFiles.push(files); },
    () => { calls.loadDemo++; },
    (t) => { calls.switchTab.push(t); },
    () => { calls.buildTreeRows++; },
    () => { calls.renderTree++; },
    (o.visibleRows || (() => [{ kind: 'a', row: 1 }])),
    () => { calls.renderStats++; },
    () => { calls.renderExport++; },
    () => { calls.recompute++; },
    () => { calls.renderTable++; },
    () => { calls.renderDiff++; },
    () => { calls.computePlan++; return o.plan === undefined ? { ok: 1 } : o.plan; },
    (plan, doIt) => { calls.openPreview.push({ plan, doIt }); },
    () => { calls.closeModal++; els.modal.classList.add('hidden'); },
    (plan) => { calls.doExport.push(plan); },
    () => { calls.exportMediaList++; },
    () => { calls.openHelp++; },
    () => { calls.savePreset++; },
    () => { calls.applyPreset++; },
    () => { calls.deletePreset++; },
    () => { calls.exportPresets++; },
    () => { calls.importPresets++; }
  );

  return { api, els, state, calls, doc, win, tick, timers };
}

/* ================= [1] bindFileEvents ================= */
console.log('[1] bindFileEvents：选文件、拖放');
{
  const b = boot();
  b.api.bindFileEvents();

  b.els.drop.click();
  check('[1] 点「选择文件」区打开文件选择框', b.els.fileInput.clickCount, 1);
  b.els.emptyPick.click();
  check('[1] 空状态那个按钮也能打开', b.els.fileInput.clickCount, 2);

  const f1 = { name: 'a.csv' };
  const ev = b.els.fileInput.fire('change', { target: Object.assign(b.els.fileInput, { files: [f1] }) });
  check('[1] 选了文件就读', b.calls.readFiles.length, 1);
  check('[1] 读到的是数组', Array.isArray(b.calls.readFiles[0]), true);
  check('[1] 读到的是那个文件', b.calls.readFiles[0][0].name, 'a.csv');
  check('[1] 读完清空 value（否则选同一个文件第二次不触发）', b.els.fileInput.value, '');
  ok('[1] 清空发生在 change 里', !!ev, '');

  b.els.fileInput.value = 'x.csv';
  b.els.fileInput.fire('change', { target: Object.assign(b.els.fileInput, { files: [] }) });
  check('[1] 没选文件不读', b.calls.readFiles.length, 1);
  check('[1] 没选文件也清了 value', b.els.fileInput.value, '');

  b.els.emptyDemo.click();
  check('[1] 「看示例」加载示例数据', b.calls.loadDemo, 1);
}

{
  const b = boot();
  b.api.bindFileEvents();

  b.win.fire('dragenter', { dataTransfer: { types: ['Files'] } });
  check('[1] 拖文件进来露出遮罩', b.els.dropOverlay.classList.contains('hidden'), false);

  b.win.fire('dragleave', {});
  check('[1] 拖出去收起遮罩', b.els.dropOverlay.classList.contains('hidden'), true);

  /* 进出两次只 leave 一次：深度计数还没到 0，遮罩要留着 */
  b.win.fire('dragenter', { dataTransfer: { types: ['Files'] } });
  b.win.fire('dragenter', { dataTransfer: { types: ['Files'] } });
  b.win.fire('dragleave', {});
  check('[1] 进两次出一次，遮罩还在（深度计数）', b.els.dropOverlay.classList.contains('hidden'), false);
  b.win.fire('dragleave', {});
  check('[1] 出第二次才收', b.els.dropOverlay.classList.contains('hidden'), true);
}

{
  const b = boot();
  b.api.bindFileEvents();

  b.els.dropOverlay.classList.add('hidden');
  const ev1 = b.win.fire('dragenter', { dataTransfer: { types: ['text/plain'] } });
  check('[1] 拖文字不露遮罩', b.els.dropOverlay.classList.contains('hidden'), true);

  const ev2 = b.win.fire('dragover', {});
  check('[1] dragover 要 preventDefault（否则浏览器直接打开文件）', ev2.defaultPrevented, true);

  const ev3 = b.win.fire('drop', { dataTransfer: { files: [{ name: 'b.csv' }] } });
  check('[1] drop 也要 preventDefault', ev3.defaultPrevented, true);
  check('[1] 拖放读到了文件', b.calls.readFiles.length, 1);
  check('[1] 拖放后遮罩收起', b.els.dropOverlay.classList.contains('hidden'), true);
  check('[1] dragover 之前那个 enter 没露遮罩', ev1.defaultPrevented, false);

  const b2 = boot();
  b2.api.bindFileEvents();
  b2.win.fire('drop', { dataTransfer: { files: [] } });
  check('[1] 拖进来的没有文件就不读', b2.calls.readFiles.length, 0);
}

/* ================= [2] bindViewEvents ================= */
console.log('[2] bindViewEvents：标签页 / 搜索 / 全选 / 列视图');
{
  const b = boot();
  b.api.bindViewEvents();

  const btn = mkEl('button');
  btn.dataset.tab = 'diff';
  b.els.tabs.fire('click', { target: btn });
  check('[2] 点标签页切过去', b.calls.switchTab, ['diff']);

  b.els.tabs.fire('click', { target: mkEl('div') });
  check('[2] 点空白不切', b.calls.switchTab, ['diff']);
}

{
  const b = boot();
  b.api.bindViewEvents();

  b.els.search.value = 'Foo';
  b.els.search.fire('input', {});
  check('[2] 有内容时露出清空按钮', b.els.searchClear.classList.contains('hidden'), false);
  check('[2] 防抖内还没搜', b.calls.buildTreeRows, 0);
  b.tick(159);
  check('[2] 159ms 还是不搜', b.calls.buildTreeRows, 0);
  b.tick(1);
  check('[2] 160ms 后搜一次', b.calls.buildTreeRows, 1);
  check('[2] 搜索词转小写存起来', b.state.search, 'foo');
  check('[2] 搜完重画树', b.calls.renderTree, 1);

  b.els.search.value = '';
  b.els.search.fire('input', {});
  check('[2] 清空后收起那个按钮', b.els.searchClear.classList.contains('hidden'), true);
  b.tick(160);
  check('[2] 清空也会重搜（回到全量）', b.calls.buildTreeRows, 2);
}

{
  const b = boot({ visibleRows: () => [{ kind: 'c', row: -1 }, { kind: 'a', row: 3 }, { kind: 'a', row: 5 }] });
  b.api.bindViewEvents();
  b.state.selected.add(99);

  b.els.checkAll.checked = true;
  b.els.checkAll.fire('change', {});
  check('[2] 全选只勾可见的广告行', Array.from(b.state.selected).sort((x, y) => x - y), [3, 5, 99]);
  check('[2] 全选后重画树', b.calls.renderTree, 1);
  check('[2] 全选后重算', b.calls.recompute, 1);

  b.els.checkAll.checked = false;
  b.els.checkAll.fire('change', {});
  check('[2] 取消全选只删可见的（别处勾的留着）', Array.from(b.state.selected), [99]);
}

{
  const b = boot();
  b.api.bindViewEvents();

  const v = mkEl('button');
  v.dataset.view = 'changed';
  b.els.colViewSeg.appendChild(v);
  b.els.colViewSeg.fire('click', { target: v });
  check('[2] 列视图切过去', b.state.colView, 'changed');
  check('[2] 切了要重画表格', b.calls.renderTable, 1);

  const other = b.els.colViewSeg._children[0];
  check('[2] 只有一个按钮带 on', Array.from(b.els.colViewSeg._children).filter((x) => x.classList.contains('on')).length, 1);
  check('[2] 带 on 的是刚点的那个', other === v, true);

  b.els.colViewSeg.fire('click', { target: mkEl('div') });
  check('[2] 点空白不切', b.state.colView, 'changed');
}

{
  const b = boot();
  b.api.bindViewEvents();
  b.els.onlyChanged.checked = true;
  b.els.onlyChanged.fire('change', {});
  check('[2] 只看变更落进 state', b.state.onlyChanged, true);
  check('[2] 只看变更重画对比', b.calls.renderDiff, 1);
}

/* ================= [3] bindModalEvents ================= */
console.log('[3] bindModalEvents：预览与导出弹窗');
{
  const b = boot();
  b.api.bindModalEvents();

  b.els.btnPreview.click();
  check('[3] 预览要先算计划', b.calls.computePlan, 1);
  check('[3] 预览打开弹窗', b.calls.openPreview.length, 1);
  check('[3] 预览不是导出', b.calls.openPreview[0].doIt, undefined);

  b.els.btnExport.click();
  check('[3] 导出走同一个弹窗但标记导出', b.calls.openPreview[1].doIt, true);
}

{
  const b = boot({ plan: null });
  b.api.bindModalEvents();
  b.els.btnPreview.click();
  check('[3] 算不出计划就不开弹窗', b.calls.openPreview.length, 0);
  b.els.btnExport.click();
  check('[3] 导出也一样', b.calls.openPreview.length, 0);
}

{
  const b = boot();
  b.api.bindModalEvents();
  b.els.modal.classList.remove('hidden');

  b.els.modalClose.click();
  check('[3] × 关弹窗', b.calls.closeModal, 1);

  b.els.modal.classList.remove('hidden');
  b.els.modalCancel.click();
  check('[3] 取消也关', b.calls.closeModal, 2);

  b.els.modal.classList.remove('hidden');
  b.els.modal.fire('click', { target: b.els.modal });
  check('[3] 点遮罩关', b.calls.closeModal, 3);

  b.els.modal.classList.remove('hidden');
  b.els.modal.fire('click', { target: mkEl('div') });
  check('[3] 点弹窗内部不关', b.calls.closeModal, 3);
}

{
  const b = boot();
  b.api.bindModalEvents();
  b.els.modalOk.click();
  check('[3] 没有待导出任务时点确定什么都不做', b.calls.doExport.length, 0);
  check('[3] 也不关弹窗', b.calls.closeModal, 0);

  b.state.pendingExport = { files: 2 };
  b.els.modalOk.click();
  check('[3] 有任务就导出', b.calls.doExport.length, 1);
  check('[3] 导出的是那份计划', (b.calls.doExport[b.calls.doExport.length - 1] || {}).files, 2);
  check('[3] 导完关弹窗', b.calls.closeModal, 1);
}

{
  const b = boot();
  b.api.bindModalEvents();
  b.els.btnReport.click();
  check('[3] 「看报告」切到报告页', b.calls.switchTab, ['report']);
  b.els.btnMedia.click();
  check('[3] 导出素材清单', b.calls.exportMediaList, 1);
  b.els.btnHelp.click();
  check('[3] 打开帮助', b.calls.openHelp, 1);
}

/* ================= [4] bindPresetEvents ================= */
console.log('[4] bindPresetEvents：预设与快捷键');
{
  const b = boot();
  b.api.bindPresetEvents();

  b.els.presetSave.click();
  check('[4] 保存预设', b.calls.savePreset, 1);
  b.els.presetApply.click();
  check('[4] 套用预设', b.calls.applyPreset, 1);
  b.els.presetDel.click();
  check('[4] 删除预设', b.calls.deletePreset, 1);
  b.els.presetExport.click();
  check('[4] 导出预设', b.calls.exportPresets, 1);

  b.els.presetImport.click();
  check('[4] 导入预设先弹文件框', b.els.presetFile.clickCount, 1);
  b.els.presetFile.fire('change', {});
  check('[4] 选完文件就导入', b.calls.importPresets, 1);
}

{
  const b = boot();
  b.api.bindPresetEvents();

  const ev = b.doc.fire('keydown', { key: 's', ctrlKey: true });
  check('[4] Ctrl+S 拦掉浏览器默认', ev.defaultPrevented, true);
  check('[4] Ctrl+S 走导出', b.els.btnExport.clickCount, 1);

  const ev2 = b.doc.fire('keydown', { key: 'S', metaKey: true });
  check('[4] Cmd+Shift+S 大小写都认（大写 S）', ev2.defaultPrevented, true);
  check('[4] Cmd+S 也走导出', b.els.btnExport.clickCount, 2);

  const ev3 = b.doc.fire('keydown', { key: 'o', ctrlKey: true });
  check('[4] Ctrl+O 打开文件框', b.els.fileInput.clickCount, 1);
  check('[4] Ctrl+O 拦掉默认', ev3.defaultPrevented, true);

  const ev4 = b.doc.fire('keydown', { key: 's' });
  check('[4] 不按 Ctrl 的 s 不拦（要在输入框里正常打字）', ev4.defaultPrevented, false);
  check('[4] 也不导出', b.els.btnExport.clickCount, 2);
}

{
  const b = boot();
  b.api.bindPresetEvents();

  b.els.modal.classList.remove('hidden');
  b.els.search.value = 'x';
  b.doc.fire('keydown', { key: 'Escape' });
  check('[4] Esc 先关弹窗', b.calls.closeModal, 1);
  check('[4] 有弹窗时不清搜索', b.els.search.value, 'x');

  b.doc.fire('keydown', { key: 'Escape' });
  check('[4] 没弹窗了才清搜索', b.els.search.value, '');
}

{
  const b = boot();
  b.api.bindPresetEvents();
  b.els.search.value = 'abc';
  b.doc.fire('keydown', { key: 'Escape' });
  check('[4] 只有搜索时 Esc 清搜索', b.els.search.value, '');
  let escThrew = null;
  try { b.doc.fire('keydown', { key: 'Escape' }); } catch (e) { escThrew = e; }
  check('[4] 都没有时 Esc 不抛', escThrew && escThrew.message, null);
}

/* ================= [5] 源码守护 ================= */
console.log('[5] 源码守护');
const guards = [
  ['fileInput 读完清空 value', () => /e\.target\.value = '';/.test(sliceFn('function bindFileEvents()'))],
  ['dragover 里 preventDefault', () => /addEventListener\('dragover', function \(e\) \{ e\.preventDefault\(\); \}\)/.test(sliceFn('function bindFileEvents()'))],
  ['drop 里 preventDefault', () => /e\.preventDefault\(\);\s*\n\s*dragDepth = 0;/.test(sliceFn('function bindFileEvents()'))],
  ['拖放用深度计数不是布尔', () => /var dragDepth = 0;/.test(sliceFn('function bindFileEvents()'))],
  ['搜索是防抖的', () => /var doSearch = U\.debounce\(/.test(sliceFn('function bindViewEvents()'))],
  ['全选只取广告行', () => /visibleTreeRows\(\)\.filter\(function \(r\) \{ return r\.kind === 'a'; \}\)/.test(sliceFn('function bindViewEvents()'))],
  ['点遮罩才关弹窗（比 target）', () => /if \(e\.target === els\.modal\) closeModal\(\);/.test(sliceFn('function bindModalEvents()'))],
  ['弹窗确定要先看 pendingExport', () => /if \(!state\.pendingExport\) return;/.test(sliceFn('function bindModalEvents()'))],
  ['Esc 先关弹窗再清搜索', () => /if \(!els\.modal\.classList\.contains\('hidden'\)\) \{ closeModal\(\); return; \}/.test(sliceFn('function bindPresetEvents()'))],
  ['快捷键 mod 认 ctrl 与 meta', () => /var mod = e\.ctrlKey \|\| e\.metaKey;/.test(sliceFn('function bindPresetEvents()'))],
];
for (const [name, fn] of guards) {
  let good = false;
  try { good = !!fn(); } catch (e) { good = false; }
  ok('守护：' + name, good, '源码里没找到这条');
}

/* 崩了也要把崩溃前记下的失败打出来 —— 否则一条 ✗ 都看不到，只剩一个退出码 */

/* ---------- 汇总 ---------- */
console.log('');
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('绑定层 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
} else {
  console.log('✓ 绑定层全部通过（' + pass + ' 项）');
}
