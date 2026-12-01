/* 01/workbench.js 里四块「界面自己画自己」的地方：
     treeColumn      树表第一列（勾选框三态 / 折叠箭头 / 缩进 / 计数徽章）
     renderStatus    顶部状态条
     renderFileList  已载入文件列表
     addQueueItem    导出队列（最多 4 条）
   外加素材库的四件套（mutateMediaLibrary / save / delete / apply）
   跑：node tools/verify-m01-tree-status.mjs */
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

const TREE = sliceBalanced('function treeColumn() {');
const STATUS = sliceBalanced('function renderStatus() {');
const FILES = sliceBalanced('function renderFileList() {');
const QUEUE = sliceBalanced('function addQueueItem(fname, plan) {');
const MUTATE = sliceBalanced('function mutateMediaLibrary(change) {');
const SAVE = sliceBalanced('function saveMediaPreset(update) {');
const DEL = sliceBalanced('function deleteMediaPreset() {');
const APPLY = sliceBalanced('function applyMediaPreset() {');

/* ---------- 假 DOM ---------- */
function mkEl(tag, attrs) {
  const el = {
    tag: tag, _cls: [], children: [], listeners: {}, _text: '', _html: '',
    dataset: {}, attrs: Object.assign({}, attrs || {}), style: {}, disabled: false,
    get className() { return el._cls.join(' '); },
    set className(v) { el._cls = String(v).split(/\s+/).filter(Boolean); },
    classList: {
      add: (c) => { if (el._cls.indexOf(c) < 0) el._cls.push(c); },
      remove: (c) => { el._cls = el._cls.filter((x) => x !== c); },
      contains: (c) => el._cls.indexOf(c) >= 0,
      toggle: (c, on) => { if (on) el.classList.add(c); else el.classList.remove(c); },
    },
    get textContent() { return el._text; },
    set textContent(v) { el._text = String(v); el.children.length = 0; },
    get innerHTML() { return el._html; },
    set innerHTML(v) { el._html = String(v); },
    get lastChild() { return el.children[el.children.length - 1] || null; },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    prepend(c) { el.children.unshift(c); c.parentNode = el; return c; },
    /* remove 必须真的从父节点里摘掉自己：addQueueItem 用 while (children.length > 4) lastChild.remove() 收尾，
       空实现的 remove 会让这个 while 永远不结束（实测直接把 node 跑死） */
    remove() {
      const p = el.parentNode;
      if (!p) return;
      const i = p.children.indexOf(el);
      if (i >= 0) p.children.splice(i, 1);
      el.parentNode = null;
    },
    addEventListener(ev, fn) { (el.listeners[ev] = el.listeners[ev] || []).push(fn); },
    fire(ev, arg) { (el.listeners[ev] || []).forEach((f) => f(arg || { stopPropagation() {} })); },
  };
  return el;
}

function hStub(tag, attrs, kids) {
  const a = attrs || {};
  const el = mkEl(tag);
  if (a.class) el.className = a.class;
  if (a.text !== undefined) el._text = String(a.text);
  if (a.html !== undefined) el._html = String(a.html);
  if (a.title !== undefined) el.attrs.title = a.title;
  if (a.type !== undefined) el.attrs.type = a.type;
  if (a.style !== undefined) el.style = a.style;
  if (a.onclick) el.addEventListener('click', a.onclick);
  if (kids) kids.forEach((k) => k && el.children.push(k));
  return el;
}

/* ================= [1] treeColumn ================= */
function bootTree(o) {
  const opts = o || {};
  const calls = { sync: 0, stats: 0, exports: 0, compute: 0, renderTree: 0, buildTreeRows: 0, rebuild: 0 };
  const state = {
    collapsed: new Set(opts.collapsed || []),
    selected: new Set(opts.selected || []),
    rows: opts.rows || [],
    headers: opts.headers || [],
    files: opts.files || [],
    mode: opts.mode || 'normal',
    dedupeRemoved: opts.dedupeRemoved || 0,
  };
  const els = {
    tbStatus: mkEl('div'),
    fileList: mkEl('div'),
    queue: mkEl('div'),
  };
  const adRows = opts.adRows || [];
  const body = [
    'var state = __state, els = __els, h = __h, fmt = __fmt;',
    'var collectAdRows = __collectAdRows;',
    'var syncCheckAll = __syncCheckAll, renderStats = __renderStats, renderExport = __renderExport;',
    'var scheduleCompute = __scheduleCompute, renderTree = __renderTree, buildTreeRows = __buildTreeRows;',
    'var rebuild = __rebuild;',
    'var chrome = __chrome, toast = __toast;',
    TREE, STATUS, FILES, QUEUE,
    'return { treeColumn, renderStatus, renderFileList, addQueueItem };',
  ].join('\n');
  const mod = new Function(
    '__state', '__els', '__h', '__fmt', '__collectAdRows', '__syncCheckAll', '__renderStats',
    '__renderExport', '__scheduleCompute', '__renderTree', '__buildTreeRows', '__rebuild',
    '__chrome', '__toast', body,
  )(
    state, els, hStub,
    { num: (n) => String(n), bytes: (n) => n + ' B' },
    () => adRows,
    () => { calls.sync++; }, () => { calls.stats++; }, () => { calls.exports++; },
    () => { calls.compute++; }, () => { calls.renderTree++; }, () => { calls.buildTreeRows++; },
    () => { calls.rebuild++; },
    opts.chrome || { downloads: { showDefaultFolder() { calls.folder = (calls.folder || 0) + 1; } } },
    (msg, type) => { calls.toastMsg = msg; },
  );
  return { mod, state, els, calls };
}

{
  const b = bootTree();
  const col = b.mod.treeColumn();
  eq('[1] 列 key', col.key, 'name');
  eq('[1] 列标签', col.label, '名称');
  eq('[1] 列宽自适应', col.width, 'auto');
  ok('[1] 有 render', typeof col.render === 'function');
}
{
  /* 广告行：勾选框跟 state.selected */
  const ROW = ['r1'];
  const b = bootTree({ selected: [ROW], rows: [ROW] });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 'a', row: ROW, key: 'a:1', name: '广告甲', depth: 2 });
  const kids = box.children;
  eq('[1] 广告行没有缩进图标', kids[0].tag, 'span');
  eq('[1] 广告行的徽章类名带 kind', kids[0].className, 'tree-badge a');
  const cb = kids[1];
  eq('[1] 选中就勾上', cb.checked, true);
  eq('[1] 广告行没有折叠箭头内容', kids[2]._html, '');
  eq('[1] 广告行名不加粗', kids[3].className, 'nm');
  eq('[1] 广告行没有计数', kids.length, 4);
  eq('[1] 缩进按 depth 算', box.style.paddingLeft, '36px');
  eq('[1] 外层类名', box.className, 'tree-name');
}
{
  const b = bootTree({ selected: [], rows: [['r1']] });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 'a', row: ['r1'], key: 'a:1', name: 'x', depth: 0 });
  const cb = box.children[1];
  eq('[1] 没选就不勾', cb.checked, false);
  cb.checked = true;
  cb.fire('change');
  eq('[1] 勾上写进 selected', b.state.selected.has(['r1']) || b.state.selected.size, 1);
  eq('[1] 触发重算', b.calls.compute, 1);
  eq('[1] 触发全选框同步', b.calls.sync, 1);
}
{
  /* 系列行：全选/半选/不选 */
  /* selected 里放的必须是父节点里那批行数组本身的引用 */
  const R1 = ['r1'], R2 = ['r2'], R3 = ['r3'];
  const adRows = [R1, R2, R3];
  const b = bootTree({ selected: [R1, R2], adRows });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 'c', key: 'c:1', name: '系列', depth: 1, count: 3 });
  const cb = box.children[1];
  eq('[1] 部分选中算半勾', cb.indeterminate, true);
  eq('[1] 部分选中不算勾上', cb.checked, false);
  eq('[1] 系列名加粗', box.children[3].className, 'nm b');
  eq('[1] 系列带计数', box.children[4]._text, '· 3');
  eq('[1] 系列有折叠箭头', box.children[2]._html.indexOf('<svg') >= 0, true);
  eq('[1] 展开时箭头朝下', box.children[2]._html.indexOf('M2.5 4.5L6 8l3.5-3.5') >= 0, true);
}
{
  /* 一个都没选时不能算半勾（旧条件 sel < rows.length 在这里会误判成半勾） */
  const N1 = ['r1'], N2 = ['r2'], N3 = ['r3'];
  const b = bootTree({ selected: [], adRows: [N1, N2, N3] });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 'c', key: 'c:9', name: '系列', depth: 1 });
  eq('[1] 一个都没选也不算半勾', box.children[1].indeterminate, false);
  eq('[1] 一个都没选也不勾', box.children[1].checked, false);
}
{
  const S1 = ['r1'], S2 = ['r2'], S3 = ['r3'];
  const b = bootTree({ selected: [S1, S2, S3], adRows: [S1, S2, S3], collapsed: ['c:1'] });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 'c', key: 'c:1', name: '系列', depth: 1, count: 0 });
  eq('[1] 全选中就勾上', box.children[1].checked, true);
  eq('[1] 全选时不算半勾', box.children[1].indeterminate, false);
  eq('[1] 收起时箭头朝右', box.children[2]._html.indexOf('M4.5 2.5L8 6l-3.5 3.5') >= 0, true);
  eq('[1] count 为 0 不显示', box.children.length, 4);
}
{
  const b = bootTree({ adRows: [['r1']] });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 's', key: 's:1', name: '组', depth: 1 });
  eq('[1] 组名类名是 dim2', box.children[3].className, 'nm dim2');
  box.children[2].fire('click');
  eq('[1] 点箭头会收起自己', b.state.collapsed.has('s:1'), true);
  eq('[1] 收起后重建树', b.calls.buildTreeRows, 1);
}
{
  /* 没有 state.collapsed 里的时候点一下要展开 */
  const b = bootTree({ collapsed: ['s:1'], adRows: [] });
  const col = b.mod.treeColumn();
  const box = col.render({ kind: 's', key: 's:1', name: '组', depth: 1 });
  box.children[2].fire('click');
  eq('[1] 再点一下展开', b.state.collapsed.has('s:1'), false);
}

/* ================= [2] renderStatus ================= */
{
  const b = bootTree({ rows: [] });
  b.mod.renderStatus();
  eq('[2] 没文件时显示等待文件', b.els.tbStatus.innerHTML,
    '<span class="pill pill-line"><span class="dot" style="background:#C6CCD6"></span>等待文件</span>');
}
{
  const b = bootTree({ rows: [['1'], ['2']], headers: ['a', 'b', 'c'], files: [{ warnings: [], encoding: 'UTF-8' }] });
  b.mod.renderStatus();
  ok('[2] 行数列数', b.els.tbStatus.innerHTML.indexOf('已加载 2 行 · 3 列') >= 0);
  ok('[2] 编码', b.els.tbStatus.innerHTML.indexOf('UTF-8') >= 0);
  eq('[2] 普通模式不显示修复', b.els.tbStatus.innerHTML.indexOf('修复模式'), -1);
}
{
  const b = bootTree({
    rows: [['1']], headers: ['a'], files: [{ warnings: ['x', 'y'], encoding: '' }],
    mode: 'fix', dedupeRemoved: 5,
  });
  b.mod.renderStatus();
  ok('[2] 修复模式', b.els.tbStatus.innerHTML.indexOf('修复模式') >= 0);
  ok('[2] 去重行数', b.els.tbStatus.innerHTML.indexOf('已去重 5 行') >= 0);
  ok('[2] 解析提示', b.els.tbStatus.innerHTML.indexOf('2 条解析提示') >= 0);
  eq('[2] 没编码就不显示', b.els.tbStatus.innerHTML.indexOf('UTF-8'), -1);
}

/* ================= [3] renderFileList ================= */
{
  const b = bootTree({ headers: ['a'], rows: [['1']], files: [] });
  b.mod.renderFileList();
  eq('[3] 没文件就是空', b.els.fileList.children.length, 0);
}
{
  const b = bootTree({
    headers: ['a'], rows: [['1']],
    files: [
      { name: 'a.csv', size: 1024, rows: [['1'], ['2']], warnings: [] },
      { name: 'b.xlsx', size: 2048, rows: [['1']], isXlsx: true, warnings: [] },
      { name: 'c.csv', size: 10, rows: [['1']], fixRows: [['1'], ['2'], ['3']], warnings: [] },
    ],
  });
  b.mod.renderFileList();
  eq('[3] 三个文件三条', b.els.fileList.children.length, 3);
  const metas = b.els.fileList.children.map((c) => c.children[1].children[1]._text);
  eq('[3] 普通行数', metas[0], '2 行 · 1024 B');
  eq('[3] xlsx 带标记', metas[1], '1 行 · 2048 B · XLSX');
  eq('[3] 普通模式不看 fixRows', metas[2], '1 行 · 10 B');
  const names = b.els.fileList.children.map((c) => c.children[1].children[0]._text);
  eq('[3] 文件名', names, ['a.csv', 'b.xlsx', 'c.csv']);
}
{
  const b = bootTree({
    headers: ['a'], rows: [['1']], mode: 'fix',
    files: [{ name: 'c.csv', size: 10, rows: [['1']], fixRows: [['1'], ['2'], ['3']], warnings: [] }],
  });
  b.mod.renderFileList();
  eq('[3] 修复模式按 fixRows 算行数', b.els.fileList.children[0].children[1].children[1]._text, '3 行 · 10 B · 已修复');
}
{
  const b = bootTree({
    headers: ['a'], rows: [['1']],
    files: [{ name: 'a.csv', size: 1, rows: [['1']], warnings: [] }, { name: 'b.csv', size: 1, rows: [['1']], warnings: [] }],
  });
  b.mod.renderFileList();
  const btn = b.els.fileList.children[0].children[2];
  eq('[3] 移除按钮标题', btn.attrs.title, '移除');
  btn.fire('click');
  eq('[3] 点了就从这个列表里删掉', b.state.files.length, 1);
  eq('[3] 剩下的那个是 b', b.state.files[0].name, 'b.csv');
  eq('[3] 删完重建', b.calls.rebuild, 1);
}

/* ================= [4] addQueueItem ================= */
{
  const b = bootTree();
  b.mod.addQueueItem('a.csv', { rows: [1, 2, 3] });
  eq('[4] 一个条目', b.els.queue.children.length, 1);
  const item = b.els.queue.children[0];
  eq('[4] 条目类名', item.className, 'qitem');
  eq('[4] 文件名', item.children[0].children[0]._text, 'a.csv');
  eq('[4] 条数', item.children[0].children[1]._text, '3 条');
  eq('[4] 进度条满格', item.children[1].children[0].style.width, '100%');
  const btn = item.children[2];
  eq('[4] 按钮文案', btn._text, '打开文件夹');
  btn.fire('click');
  eq('[4] 点了就打下载目录', b.calls.folder, 1);
}
{
  const b = bootTree();
  for (let i = 0; i < 6; i++) b.mod.addQueueItem('f' + i + '.csv', { rows: [1] });
  eq('[4] 队列最多留 4 条', b.els.queue.children.length, 4);
  eq('[4] 新的在最前', b.els.queue.children[0].children[0].children[0]._text, 'f5.csv');
  eq('[4] 最老的被挤掉', b.els.queue.children[3].children[0].children[0]._text, 'f2.csv');
}
{
  const b = bootTree({ chrome: { downloads: {} } });
  b.mod.addQueueItem('a.csv', { rows: [1] });
  b.els.queue.children[0].children[2].fire('click');
  ok('[4] 浏览器不支持时给提示', String(b.calls.toastMsg).indexOf('打开下载目录') >= 0);
}

/* ================= [5] 素材库 ================= */
function bootLib(o) {
  const opts = o || {};
  const calls = { toast: [], renders: 0, snapshots: [] };
  const els = {
    mediaPresetSelect: mkEl('select'),
    mediaPresetName: mkEl('input'),
    mediaPresetApply: mkEl('button'),
    mediaPresetSave: mkEl('button'),
    mediaPresetUpdate: mkEl('button'),
    mediaPresetDelete: mkEl('button'),
  };
  const state = { mediaLibrary: null };
  const media = { generation: 1 };
  const body = [
    'var els = __els, state = __state, store = __store, navigator = __navigator;',
    'var normalizeMediaLibrary = __normalizeMediaLibrary;',
    'var renderMediaLibrary = __renderMediaLibrary;',
    'var currentMediaPool = __currentMediaPool;',
    'var normalizeMediaSnapshot = __normalizeMediaSnapshot;',
    'var setMediaSnapshot = __setMediaSnapshot;',
    'var toast = __toast;',
    'var mediaSource = __mediaSource;',
    'var crypto = __crypto, Date = __Date;',
    'var mediaLibraryBusy = false;\nvar mediaGeneration = 1;',
    MUTATE, SAVE, DEL, APPLY,
    'return { mutateMediaLibrary, saveMediaPreset, deleteMediaPreset, applyMediaPreset, isBusy: () => mediaLibraryBusy };',
  ].join('\n');
  const stored = opts.stored || { presets: [], activeId: '' };
  const mod = new Function(
    '__els', '__state', '__store', '__navigator', '__normalizeMediaLibrary', '__renderMediaLibrary',
    '__currentMediaPool', '__normalizeMediaSnapshot', '__setMediaSnapshot', '__toast', '__mediaSource',
    '__crypto', '__Date', body,
  )(
    els, state,
    {
      get: () => Promise.resolve({ 'm01.mediaLibrary': JSON.parse(JSON.stringify(stored)) }),
      set: (o) => { (calls.sets = calls.sets || []).push(o); return Promise.resolve(); },
    },
    opts.noLocks ? {} : { locks: { request: (name, fn) => fn() } },
    (v) => (v && Array.isArray(v.presets) ? v : { presets: (v && v.presets) || [], activeId: (v && v.activeId) || '' }),
    () => { calls.renders++; },
    () => (opts.pool || { images: [], videos: [] }),
    (v) => v,
    (s) => { calls.snapshots.push(s); },
    (m, t) => { calls.toast.push([m, t]); },
    'manual',
    { randomUUID: () => 'uuid-1' },
    { now: () => 1700000000000 },
  );
  return { mod, els, state, calls, stored };
}

async function libCases() {
  {
    const b = bootLib();
    const p = b.mod.mutateMediaLibrary((lib) => { lib.activeId = 'x'; });
    eq('[5] 忙的时候先置位', b.mod.isBusy(), true);
    await p;
    eq('[5] 完事放锁', b.mod.isBusy(), false);
    eq('[5] 写完重画', b.calls.renders, 1);
    eq('[5] 状态里存了一份', b.state.mediaLibrary.activeId, 'x');
    eq('[5] 四个按钮都恢复', b.els.mediaPresetApply.disabled, false);
  }
  {
    const b = bootLib();
    const p = b.mod.mutateMediaLibrary((lib) => { lib.activeId = 'x'; });
    let second = null;
    try { await b.mod.mutateMediaLibrary(() => {}); } catch (e) { second = e; }
    eq('[5] 并发第二次直接拒绝', second && second.message, '素材库正在保存，请稍候');
    await p;
  }
  {
    const b = bootLib({ noLocks: true });
    eq('[5] 没有 locks API 也能跑', typeof b.mod.mutateMediaLibrary((l) => { l.activeId = 'y'; }).then, 'function');
    await Promise.resolve();
  }
  {
    const b = bootLib({ pool: { images: [], videos: [] } });
    b.mod.saveMediaPreset(false);
    await Promise.resolve();
    eq('[5] 没有素材就提示', b.calls.toast[0][0], '当前没有可保存的图片 Hash / 视频 ID');
    eq('[5] 类型 warn', b.calls.toast[0][1], 'warn');
  }
  {
    const b = bootLib({ pool: { images: ['h1'], videos: [] } });
    b.els.mediaPresetName.value = '   ';
    b.mod.saveMediaPreset(false);
    await Promise.resolve();
    eq('[5] 没名字就提示', b.calls.toast[0][0], '填写素材库名称');
  }
  {
    const b = bootLib({
      pool: { images: ['h1'], videos: [] },
      stored: { presets: [{ id: 'lib-0', name: '已有', images: [], videos: [] }], activeId: '' },
    });
    b.els.mediaPresetName.value = '已有';
    b.mod.saveMediaPreset(false);
    await new Promise((r) => setImmediate(r));
    ok('[5] 同名要报错', String((b.calls.toast[0] || [])[0]).indexOf('已有同名素材库') >= 0);
  }
  {
    const b = bootLib({ pool: { images: ['h1'], videos: [] } });
    b.els.mediaPresetName.value = '我的库';
    b.mod.saveMediaPreset(false);
    await new Promise((r) => setImmediate(r));
    eq('[5] 新建成功提示', b.calls.toast[0][0], '已保存素材库，下次启动直接使用');
    eq('[5] 建完选中它', b.els.mediaPresetSelect.value, 'lib-uuid-1');
  }
  {
    const b = bootLib({ pool: { images: ['h1'], videos: [] }, stored: { presets: [{ id: 'lib-0', name: '旧的', images: [], videos: [] }], activeId: 'lib-0' } });
    b.els.mediaPresetName.value = '改了名';
    b.els.mediaPresetSelect.value = 'lib-0';
    b.mod.saveMediaPreset(true);
    await new Promise((r) => setImmediate(r));
    eq('[5] 更新成功提示', b.calls.toast[0][0], '素材库快照已更新');
  }
  {
    const b = bootLib({ stored: { presets: [{ id: 'lib-0', name: '旧的', images: [], videos: [] }], activeId: 'lib-0' } });
    b.els.mediaPresetSelect.value = '';
    b.mod.deleteMediaPreset();
    await Promise.resolve();
    eq('[5] 没选就提示', b.calls.toast[0][0], '先选择一个素材库');
  }
  {
    const b = bootLib({ stored: { presets: [{ id: 'lib-0', name: '旧的', images: [], videos: [] }], activeId: 'lib-0' } });
    b.els.mediaPresetSelect.value = 'lib-0';
    b.mod.deleteMediaPreset();
    await new Promise((r) => setImmediate(r));
    eq('[5] 删成功提示', b.calls.toast[0][0], '素材库预设已删除');
    eq('[5] 删完清空选择', b.els.mediaPresetSelect.value, '');
  }
  {
    const b = bootLib({ stored: { presets: [{ id: 'lib-0', name: '旧的', images: [] }], activeId: 'lib-0' } });
    b.els.mediaPresetSelect.value = 'nope';
    b.mod.applyMediaPreset();
    await new Promise((r) => setImmediate(r));
    eq('[5] 找不到就报错（带前缀）', b.calls.toast[0][0], '先选择一个素材库');
  }
  {
    const b = bootLib({ stored: { presets: [{ id: 'lib-0', name: '旧的', images: ['h1'], videos: [] }], activeId: '' } });
    b.els.mediaPresetSelect.value = 'lib-0';
    b.mod.applyMediaPreset();
    await new Promise((r) => setImmediate(r));
    eq('[5] 套用成功提示', b.calls.toast[0][0], '已使用素材库「旧的」');
    eq('[5] 套用写上快照', b.calls.snapshots.length, 1);
  }
}

/* ================= [6] 源码守护 ================= */
{
  has('[6] 广告行勾选框跟 selected', TREE, 'cb.checked = state.selected.has(r.row);');
  has('[6] 勾选框点击不冒泡', TREE, "cb.addEventListener('click', function (e) { e.stopPropagation(); });");
  has('[6] 组行半勾条件', TREE, 'cb.indeterminate = sel > 0 && sel < rows.length;');
  has('[6] 收起与展开两种箭头', TREE, "M4.5 2.5L8 6l-3.5 3.5");
  has('[6] 类名区分层级', TREE, "(r.kind === 'c' ? ' b' : (r.kind === 's' ? ' dim2' : ''))");
  has('[6] 缩进 18px 一级', TREE, 'paddingLeft: (r.depth * 18)');
  has('[6] 等待文件那条', STATUS, '等待文件');
  has('[6] 修复模式才提示', STATUS, "if (state.mode === 'fix') parts.push");
  has('[6] 修复模式按 fixRows 算', FILES, "var rows = f.fixRows && state.mode === 'fix' ? f.fixRows.length : f.rows.length;");
  has('[6] 队列最多 4 条', QUEUE, 'while (els.queue.children.length > 4) els.queue.lastChild.remove();');
  has('[6] 忙时拒绝', MUTATE, "return Promise.reject(new Error('素材库正在保存，请稍候'));");
  has('[6] 有 locks 就用', MUTATE, "navigator.locks.request('m01.mediaLibrary', run)");
  has('[6] 保存前置校验素材', SAVE, "toast('当前没有可保存的图片 Hash / 视频 ID', 'warn');");
  has('[6] 同名报错', SAVE, "'已有同名素材库，请选择它后点击更新'");
  has('[6] 删掉的是激活库就清空', DEL, "if (lib.activeId === id) lib.activeId = '';");
}

libCases().then(() => {
  reported = true;
  if (!fails.length) { console.log('✓ 树列与素材库全部通过（' + pass + ' 项）'); return; }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 树列与素材库：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
