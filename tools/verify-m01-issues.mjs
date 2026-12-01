/* 2.5.158 · 问题清单、抓取进度与素材库下拉
   测 01/workbench.js 的 renderIssues / pollOnce / renderMediaLibrary / setMediaSnapshot。
   四个都是「不改变数据、只决定用户看不看得懂」的界面函数。
   跑法：node tools/verify-m01-issues.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function eq(name, got, want) { ok(name, got === want, '期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got)); }
function has(name, hay, needle) { ok(name, String(hay).indexOf(needle) >= 0, JSON.stringify(String(hay).slice(0, 160)) + ' 里没有 ' + JSON.stringify(needle)); }

/* ---------- 切源码 ---------- */
function sliceBalanced(sig) {
  const start = SRC.indexOf(sig);
  if (start < 0) throw new Error('找不到 ' + sig);
  const brace = SRC.indexOf('{', start);
  let depth = 0;
  let i = brace;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(start, i);
}

const BODY = [
  sliceBalanced('function renderIssues('),
  sliceBalanced('function pollOnce('),
  sliceBalanced('function renderMediaLibrary('),
  sliceBalanced('function setMediaSnapshot('),
].join('\n');

const MOD = new Function(
  '__state', '__els', '__h', '__chrome', '__calls',
  '__normalize', '__refresh', '__save', '__recompute', '__current', '__toast', '__switchTab',
  'var state = __state, els = __els, h = __h, chrome = __chrome;\n'
  + 'var pollTimer = null, mediaGeneration = 0, pulledMedia = { images: [], videos: [], files: { images: [], videos: [] }, unknown: [] };\n'
  + 'var mediaSource = null;\n'
  + 'var normalizeMediaSnapshot = __normalize, refreshMediaPool = __refresh, saveLast = __save, recompute = __recompute, currentMediaPool = __current, toast = __toast, switchTab = __switchTab;\n'
  + BODY
  + '\n; return { renderIssues, pollOnce, renderMediaLibrary, setMediaSnapshot,'
  + ' getGen: function () { return mediaGeneration; }, getPulled: function () { return pulledMedia; }, getSource: function () { return mediaSource; } };'
);

/* ---------- 假 DOM ---------- */
function mkEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    children: [],
    _cls: new Set(),
    _text: '',
    dataset: {},
    attrs: {},
    listeners: {},
    _scroll: null,
    _html: '',
    parentNode: null,
  };
  Object.defineProperty(el, 'className', {
    get() { return Array.from(el._cls).join(' '); },
    set(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  el.classList = {
    add(c) { el._cls.add(c); },
    remove(c) { el._cls.delete(c); },
    contains(c) { return el._cls.has(c); },
    toggle(c, on) { if (on === undefined ? !el._cls.has(c) : on) el._cls.add(c); else el._cls.delete(c); },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v == null ? '' : v); el.children.length = 0; },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) { el._html = String(v || ''); el.children.length = 0; el._text = ''; },
  });
  el.appendChild = (c) => { if (c && c.parentNode) c.parentNode.removeChild(c); c.parentNode = el; el.children.push(c); return c; };
  el.removeChild = (c) => {
    const i = el.children.indexOf(c);
    if (i >= 0) el.children.splice(i, 1);
    c.parentNode = null;
    return c;
  };
  el.remove = () => { if (el.parentNode) el.parentNode.removeChild(el); };
  el.addEventListener = (t, fn) => { (el.listeners[t] = el.listeners[t] || []).push(fn); };
  el.fire = (t, ev) => (el.listeners[t] || []).forEach((fn) => fn(ev || {}));
  el.scrollTo = (n) => { el._scroll = n; };
  return el;
}

function boot(o) {
  const opts = o || {};
  const calls = { norm: 0, refresh: 0, save: 0, recompute: 0, toast: [] };
  const state = Object.assign({
    issues: [],
    result: null,
    treeRows: [],
    mediaLibrary: { activeId: '', presets: [] },
    treeTable: mkEl('div'),
    tableTable: mkEl('div'),
  }, opts.state || {});
  const els = {
    cntErr: mkEl('span'),
    cntWarn: mkEl('span'),
    issueList: mkEl('div'),
    mediaPullHint: mkEl('div'),
    mediaPresetSelect: mkEl('select'),
    mediaLibraryHint: mkEl('div'),
    mediaLibraryPreview: mkEl('div'),
    mediaPool: { value: 'pool-text' },
  };
  Object.assign(els, opts.els || {});

  const chrome = { tabs: { sendMessage: (id, msg, cb) => { opts.onSend ? opts.onSend(id, msg, cb) : null; } }, runtime: { lastError: null } };
  const normalize = opts.normalize || ((s) => ({
    images: (s && s.images) || [], videos: (s && s.videos) || [], source: (s && s.source) || null,
  }));

  /* h(tag, attrs, children)：attrs 里的 class / text / html / value / style 都要落到元素上，
     children 要真的挂进去 —— 否则断言只能看到一层空壳 */
  const h = opts.h || ((tag, attrs, children) => {
    const el = mkEl(tag);
    const a = attrs || {};
    if (a.class) el.className = a.class;
    if (a.text != null) { el.text = String(a.text); el.textContent = String(a.text); }
    if (a.html != null) el.innerHTML = a.html;
    if (a.value != null) el.value = a.value;
    if (a.style) el.style = a.style;
    (children || []).forEach((c) => { if (c) el.appendChild(c); });
    return el;
  });

  const mod = MOD(state, els, h, chrome, calls,
    (s) => { calls.norm++; return normalize(s); },
    () => { calls.refresh++; },
    () => { calls.save++; },
    () => { calls.recompute++; },
    opts.current || (() => ({ images: [], videos: [] })),
    (m, t) => { calls.toast.push([m, t]); },
    (n) => { calls.switched = n; });

  return { mod, state, els, calls, chrome };
}

/* ========== [1] renderIssues ========== */
{
  const b = boot({ state: { issues: [] } });
  b.mod.renderIssues();
  eq('[1] 没有问题时错误计数写 0', b.els.cntErr.textContent, '0 错误');
  eq('[1] 没有问题时警告计数写 0', b.els.cntWarn.textContent, '0 警告');
  ok('[1] 错误计数藏起来', b.els.cntErr.classList.contains('hidden'));
  ok('[1] 警告计数藏起来', b.els.cntWarn.classList.contains('hidden'));
  eq('[1] 没有问题时只放一条提示', b.els.issueList.children.length, 1);
  has('[1] 没结果时引导用户去做校验', b.els.issueList.children[0].children[1].textContent, '解析后自动模拟');
}
{
  const b = boot({ state: { issues: [], result: { ok: true, mapIndex: [] } } });
  b.mod.renderIssues();
  has('[1] 有结果时说未发现阻断问题', b.els.issueList.children[0].children[1].textContent, '未发现会阻断导入的问题');
}
{
  const b = boot({
    state: {
      issues: [
        { level: 'warn', message: '预算低于建议值', count: 3, row: 5 },
        { level: 'error', message: '缺少落地页', count: 2, row: 7, col: 'Link' },
      ],
    },
  });
  b.mod.renderIssues();
  eq('[1] 错误数按条数算', b.els.cntErr.textContent, '1 错误');
  eq('[1] 警告数按条数算', b.els.cntWarn.textContent, '1 警告');
  ok('[1] 有错误就不藏', !b.els.cntErr.classList.contains('hidden'));
  eq('[1] 两类各一条', b.els.issueList.children.length, 2);
  const first = b.els.issueList.children[0];
  ok('[1] 错误排在前面', first._cls.has('err'), '实际 ' + Array.from(first._cls).join(' '));
  has('[1] 错误那条的文案', first.children[1].children[0].textContent, '缺少落地页');
  has('[1] 位置写行号', first.children[1].children[1].textContent, '第 7 行');
  has('[1] 影响行数要写出来', first.children[1].children[1].textContent, '影响 2 行');
}
{
  const b = boot({
    state: {
      issues: [
        { level: 'warn', message: '同一条问题', row: 1 },
        { level: 'warn', message: '同一条问题', row: 2 },
        { level: 'warn', message: '同一条问题', row: 3 },
      ],
    },
  });
  b.mod.renderIssues();
  eq('[1] 同一条问题合并成一项', b.els.issueList.children.length, 1);
  has('[1] 合并后写影响行数', b.els.issueList.children[0].children[1].children[1].textContent, '影响 3 行');
  has('[1] 合并后位置写「等」', b.els.issueList.children[0].children[1].children[1].textContent, '第 1 行 等');
}
{
  const b = boot({
    state: {
      issues: [
        { level: 'warn', message: '聚合过的', count: 40, row: 2 },
        { level: 'warn', message: '聚合过的', count: 2, row: 9 },
      ],
    },
  });
  b.mod.renderIssues();
  has('[1] 已聚合过的 count 不能再只 +1', b.els.issueList.children[0].children[1].children[1].textContent, '影响 42 行');
}
{
  const rows = [];
  for (let i = 0; i < 5; i++) rows.push({ level: 'warn', message: '问题' + i, row: i + 1 });
  const b = boot({ state: { issues: rows } });
  b.mod.renderIssues();
  eq('[1] 五个不同的问题各占一项', b.els.issueList.children.length, 5);
}
{
  const many = [];
  for (let i = 0; i < 35; i++) many.push({ level: 'warn', message: '问题' + i, row: i + 1 });
  const b = boot({ state: { issues: many } });
  b.mod.renderIssues();
  eq('[1] 最多画 30 项加一条汇总', b.els.issueList.children.length, 31);
  has('[1] 汇总说还有几类', b.els.issueList.children[30].textContent, '还有 5 类问题');
}
{
  /* 点击跳转：mapIndex 指回原始行，treeRows 里找得到就切树页并滚过去 */
  const ROW = ['r7'];
  const b = boot({
    state: {
      issues: [{ level: 'error', message: '缺落地页', row: 2 }],
      result: { mapIndex: [['x'], ROW] },
      treeRows: [{ kind: 'c', row: null }, { kind: 'a', row: ROW }],
    },
  });
  b.mod.renderIssues();
  b.els.issueList.children[0].fire('click');
  eq('[1] 命中树行时切到树页', b.calls.switched, 'tree');
  eq('[1] 并滚到那一行', b.state.treeTable._scroll, 1);
}
{
  const b = boot({
    state: {
      issues: [{ level: 'error', message: '缺落地页', row: 2 }],
      result: { mapIndex: [['x'], ['r2']] },
      treeRows: [{ kind: 'c', row: null }],
    },
  });
  b.mod.renderIssues();
  b.els.issueList.children[0].fire('click');
  eq('[1] 树里找不到就切表格页', b.calls.switched, 'table');
  eq('[1] 滚到原始行对象', JSON.stringify(b.state.tableTable._scroll), '["r2"]');
}
{
  const b = boot({
    state: {
      issues: [{ level: 'error', message: '缺落地页', col: 'Link' }],
      result: { mapIndex: [] },
    },
  });
  b.mod.renderIssues();
  has('[1] 没有行号时写列名', b.els.issueList.children[0].children[1].children[1].textContent, 'Link');
  ok('[1] 没有行号就不挂点击', !b.els.issueList.children[0].listeners.click);
}

/* ========== [2] pollOnce ========== */
{
  const b = boot({ onSend: (id, msg, cb) => cb(null) });
  let threw = null;
  try { b.mod.pollOnce(9); } catch (e) { threw = e; }
  eq('[2] 没回包也不抛', threw && threw.message, null);
}
{
  let sent = null;
  const b = boot({ onSend: (id, msg, cb) => { sent = { id, msg }; cb({ ok: true, result: { running: true, stage: '读图片', page: 2, got: 120, images: 100, videos: 20, elapsed: '3.4' } }); } });
  b.mod.pollOnce(42);
  eq('[2] 发给正确的标签页', sent.id, 42);
  eq('[2] 用 folderStatus 问', sent.msg.type, 'folderStatus');
  eq('[2] 模块号是 m06', sent.msg.__m, 'm06');
  has('[2] 提示写阶段', b.els.mediaPullHint.textContent, '读图片');
  has('[2] 写页码', b.els.mediaPullHint.textContent, '第 2 页');
  has('[2] 写条数', b.els.mediaPullHint.textContent, '已 120 条');
  has('[2] 写图视频数', b.els.mediaPullHint.textContent, '图 100 / 视频 20');
  has('[2] 写耗时', b.els.mediaPullHint.textContent, '3.4s');
  has('[2] 开头是读取中', b.els.mediaPullHint.textContent, '读取中');
}
{
  const b = boot({ onSend: (id, msg, cb) => cb({ running: false }) });
  b.els.mediaPullHint.textContent = '别动我';
  b.mod.pollOnce(1);
  eq('[2] 没在跑就不动提示', b.els.mediaPullHint.textContent, '别动我');
}
{
  const b = boot({ onSend: (id, msg, cb) => cb({ ok: true, result: { running: true } }) });
  b.mod.pollOnce(1);
  has('[2] 只有 running 也给一行', b.els.mediaPullHint.textContent, '读取中 · 准备');
  ok('[2] 没页码就不写页码', b.els.mediaPullHint.textContent.indexOf('第') < 0);
}
{
  /* lastError 要能单独挡住：回包本身是好的（running + 有阶段），只有 err 能拦 */
  const b = boot({
    onSend: (id, msg, cb) => {
      b.chrome.runtime.lastError = { message: '连接断了' };
      cb({ ok: true, result: { running: true, stage: '不该出现' } });
    },
  });
  b.els.mediaPullHint.textContent = '原样';
  b.mod.pollOnce(1);
  eq('[2] 有 lastError 就不动（哪怕回包是好的）', b.els.mediaPullHint.textContent, '原样');
}
{
  const b = boot({ els: { mediaPullHint: null }, onSend: (id, msg, cb) => cb({ ok: true, result: { running: true, stage: 'x' } }) });
  let threw = null;
  try { b.mod.pollOnce(1); } catch (e) { threw = e; }
  eq('[2] 没有提示元素也不抛', threw && threw.message, null);
}

/* ========== [3] renderMediaLibrary ========== */
{
  const b = boot({ els: { mediaPresetSelect: null } });
  let threw = null;
  try { b.mod.renderMediaLibrary(); } catch (e) { threw = e; }
  eq('[3] 没有下拉也不抛', threw && threw.message, null);
}
{
  const b = boot({ state: { mediaLibrary: { activeId: '', presets: [] } } });
  b.mod.renderMediaLibrary();
  eq('[3] 一个库都没有时只有一个占位', b.els.mediaPresetSelect.children.length, 1);
  eq('[3] 占位文案', b.els.mediaPresetSelect.children[0].text, '— 选择素材库 —');
  has('[3] 提示说尚未设置默认库', b.els.mediaLibraryHint.textContent, '尚未设置默认素材库');
  has('[3] 预览写图片数量', b.els.mediaLibraryPreview.textContent, '图片 Hash（0）');
  has('[3] 预览写视频数量', b.els.mediaLibraryPreview.textContent, '视频 ID（0）');
  ok('[3] 没超过 100 条就不写那句说明', b.els.mediaLibraryPreview.textContent.indexOf('每类仅显示') < 0);
}
{
  const b = boot({
    state: {
      mediaLibrary: {
        activeId: 'p2',
        presets: [
          { id: 'p1', name: '库甲', images: ['a'], videos: [], updatedAt: 0 },
          { id: 'p2', name: '库乙', images: ['b', 'c'], videos: ['v1'], updatedAt: 0 },
        ],
      },
    },
  });
  b.mod.renderMediaLibrary();
  eq('[3] 占位加两个库', b.els.mediaPresetSelect.children.length, 3);
  has('[3] 库选项写图视频数', b.els.mediaPresetSelect.children[2].text, '库乙（2图 / 1视频）');
  eq('[3] 选中默认库', b.els.mediaPresetSelect.value, 'p2');
  has('[3] 提示写默认库名', b.els.mediaLibraryHint.textContent, '默认素材库「库乙」');
}
{
  /* 用户手上选的（value）要压过默认库（activeId）—— 两者不同才测得出 */
  const b = boot({
    state: {
      mediaLibrary: {
        activeId: 'p1',
        presets: [
          { id: 'p1', name: '库甲', images: [], videos: [], updatedAt: 0 },
          { id: 'p2', name: '库乙', images: [], videos: [], updatedAt: 0 },
        ],
      },
    },
  });
  b.els.mediaPresetSelect.value = 'p2';
  b.mod.renderMediaLibrary();
  eq('[3] 手动选的压过默认库', b.els.mediaPresetSelect.value, 'p2');
}
{
  const b = boot({
    state: { mediaLibrary: { activeId: 'p1', presets: [{ id: 'p1', name: '库甲', images: [], videos: [], updatedAt: 0 }] } },
  });
  b.els.mediaPresetSelect.value = 'p1';
  b.mod.renderMediaLibrary();
  eq('[3] 重画保留当前选中', b.els.mediaPresetSelect.value, 'p1');
}
{
  const b = boot({
    state: { mediaLibrary: { activeId: '', presets: [] } },
    current: () => ({ images: new Array(120).fill('h'), videos: new Array(150).fill('v') }),
  });
  b.mod.renderMediaLibrary();
  has('[3] 超过 100 条要说明', b.els.mediaLibraryPreview.textContent, '每类仅显示前100项');
  has('[3] 预览写图片总数', b.els.mediaLibraryPreview.textContent, '图片 Hash（120）');
  has('[3] 预览写视频总数', b.els.mediaLibraryPreview.textContent, '视频 ID（150）');
  const hCount = (b.els.mediaLibraryPreview.textContent.match(/^h$/gm) || []).length;
  const vCount = (b.els.mediaLibraryPreview.textContent.match(/^v$/gm) || []).length;
  eq('[3] 图片只列前 100 条', hCount, 100);
  eq('[3] 视频也只列前 100 条', vCount, 100);
}

/* ========== [4] setMediaSnapshot ========== */
{
  const b = boot({ normalize: (s) => ({ images: s.images.filter(Boolean), videos: s.videos.filter(Boolean), source: s.source || null }) });
  const before = b.mod.getGen();
  b.mod.setMediaSnapshot({ images: ['a', '', 'b'], videos: ['v1'], source: { folderId: '9' } });
  eq('[4] 归一时过滤掉空值', b.mod.getPulled().images.length, 2);
  eq('[4] 视频也进来', b.mod.getPulled().videos.length, 1);
  eq('[4] 来源跟着换', b.mod.getSource().folderId, '9');
  ok('[4] 生成号加一（让进行中的抓取作废）', b.mod.getGen() > before, before + ' → ' + b.mod.getGen());
  eq('[4] 上次手工粘的池子要清空', b.els.mediaPool.value, '');
  eq('[4] 重画素材池', b.calls.refresh, 1);
  eq('[4] 存一次', b.calls.save, 1);
  eq('[4] 重算一次', b.calls.recompute, 1);
}
{
  const b = boot({ normalize: () => ({ images: [], videos: [], source: null }) });
  b.mod.setMediaSnapshot({ images: ['x'], videos: [], source: { folderId: '1' } });
  eq('[4] files 跟着清空', b.mod.getPulled().files.images.length, 0);
  eq('[4] unknown 跟着清空', b.mod.getPulled().unknown.length, 0);
  eq('[4] 归一结果为空时 source 就是 null', b.mod.getSource(), null);
}

/* ---------- [5] 源码守护 ---------- */
const GUARDS = [
  ['计数用错误与警告分别 filter', () => SRC.indexOf("issues.filter(function (i) { return i.level === 'error'; })") >= 0],
  ['同一条按 level|col|message 合并', () => SRC.indexOf("var key = it.level + '|' + (it.col || '') + '|' + it.message;") >= 0],
  ['已聚合的 count 要累加而不是 +1', () => SRC.indexOf('gmap[key].count += (it.count || 1);') >= 0],
  ['最多画 30 组', () => SRC.indexOf('groups.slice(0, 30).forEach') >= 0],
  ['错误排前面、再按影响行数倒序', () => SRC.indexOf("if (x.level !== y.level) return x.level === 'error' ? -1 : 1;") >= 0],
  ['每组最多记 5 个行号', () => SRC.indexOf('gmap[key].rows.length < 5') >= 0],
  ['跳转先找树行再退表格页', () => SRC.indexOf("state.treeRows.forEach(function (row, k) { if (row.kind === 'a' && row.row === orig) ti = k; });") >= 0],
  ['pollOnce 用 folderStatus 问', () => SRC.indexOf("{ __m: 'm06', type: 'folderStatus' }") >= 0],
  ['pollOnce 认 lastError', () => SRC.indexOf('var err = chrome.runtime.lastError;') >= 0],
  ['素材库下拉保留当前选中', () => SRC.indexOf('var selected = els.mediaPresetSelect.value || state.mediaLibrary.activeId;') >= 0],
  ['预览每类只列前 100 条', () => SRC.indexOf('pool.images.slice(0, 100)') >= 0],
  ['setMediaSnapshot 生成号加一', () => SRC.indexOf('    mediaGeneration++;') >= 0],
  ['setMediaSnapshot 清空手填池', () => SRC.indexOf("    els.mediaPool.value = '';") >= 0],
];
GUARDS.forEach(([name, fn]) => ok('[5] ' + name, fn(), '源码里没有这段'));

/* ---------- 收尾 ---------- */
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n✗ 问题清单与素材库：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 问题清单与素材库全部通过（' + pass + ' 项）');
