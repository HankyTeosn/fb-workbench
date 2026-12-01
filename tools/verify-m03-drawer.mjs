/* 03/content.js 的队列抽屉与扫描调度
   跑法：node tools/verify-m03-queue.mjs

   这四块错了都不报错：
   - renderQueue  百分比算错 → 抽屉写 87%，下拉窗写 100%，用户以为卡住了
   - enqueue      失败静默 → 点了「下载」什么都没发生，也不知道为什么
   - scan         不清理残留 → 卡片换成非视频后按钮还挂着，点下去报错
   - boot         只在 load 时扫一次 → 翻了十页一条都没认出来
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '03', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '：' + detail : ''));
}
function check(name, got, want) {
  const g = fmt(got);
  const w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v && typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
  return String(v);
}

/* ---------- 从源码里切函数（按花括号配平） ---------- */
function slice(name) {
  const sig = 'function ' + name + '(';
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + name);
}

const BODY = [
  'var $ = (s, r) => (r || document).querySelector(s);',
  'var $$ = (s, r) => Array.from((r || document).querySelectorAll(s));',
  'var queueCache = [];',
  'var drawerOpen = false;',
  'var selected = new Set();',
  'var scanDebounced = function () { timerHits++; if (typeof scan === "function") scan(); };',
  'var timerHits = 0;',
  /* scanImageAds 用它判断「这张图是不是某条已采集广告的图」——抓包那侧的索引，
     这里没有，认不出来就是它的正常返回（03/content.js:551-552 会直接 return）。 */
  'var recordFor = function () { return null; };',
  'var onDocClick = function () {};',
  slice('renderQueue'),
  slice('pollQueue'),
  slice('enqueue'),
  /* scan() 末尾要扫图片卡（03/content.js:586），它是真函数，一起切进来；
     它认「这张图属于哪条已采集的广告」靠 recordFor，那是抓包那侧的事，桩成认不出来。 */
  slice('scanImageAds'),
  slice('scan'),
  slice('boot'),
  'return { renderQueue, enqueue, scan, boot, pollQueue,',
  '  get queueCache() { return queueCache; }, set queueCache(v) { queueCache = v; },',
  '  get drawerOpen() { return drawerOpen; }, set drawerOpen(v) { drawerOpen = v; },',
  '  get selected() { return selected; }, get timerHits() { return timerHits; } };',
].join('\n');

/* ---------- 极简假 DOM ---------- */
function mkEl(cls, extra) {
  const el = Object.assign({
    _cls: new Set(String(cls || '').split(/\s+/).filter(Boolean)),
    _children: [],
    _attrs: {},
    _text: '',
    _listeners: {},
    dataset: {},
    tagName: 'DIV',
    nodeType: 1,
    style: {},
    innerHTML: '',
    parentElement: null,
    appendChild(c) { this._children.push(c); c.parentElement = this; return c; },
    removeChild(c) { const i = this._children.indexOf(c); if (i >= 0) this._children.splice(i, 1); },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    removeEventListener(t, fn) { const a = this._listeners[t] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    fire(t, ev) { (this._listeners[t] || []).forEach((f) => f(ev || {})); },
    contains(x) { if (x === this) return true; return this._children.some((c) => c.contains && c.contains(x)); },
    closest() { return null; },
    getAttribute(k) { return this._attrs[k] === undefined ? null : this._attrs[k]; },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    set className(v) {
      this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean));
    },
    get className() { return Array.from(this._cls).join(' '); },
  }, extra || {});
  el.classList = {
    add(c) { el._cls.add(c); },
    remove(c) { el._cls.delete(c); },
    contains(c) { return el._cls.has(c); },
    toString() { return Array.from(el._cls).join(' '); },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text || (el._children.length ? el._children.map((c) => c.textContent || '').join('') : ''); },
    set(v) { el._text = String(v === undefined || v === null ? '' : v); el._children = []; },
  });
  Object.defineProperty(el, 'children', { get() { return el._children; } });
  return el;
}

/* 抽屉：'.fbadl-drawer' 里有 '.sub' 与 '.fbadl-d-list' */
function mkDrawer() {
  const sub = mkEl('sub');
  const list = mkEl('fbadl-d-list');
  const box = mkEl('fbadl-drawer');
  box.querySelector = (sel) => {
    if (sel === '.sub') return sub;
    if (sel === '.fbadl-d-list') return list;
    return null;
  };
  box.appendChild(sub);
  box.appendChild(list);
  return { box, sub, list };
}

/* ---------- 沙箱 ---------- */
function mkEnv(opts) {
  const o = opts || {};
  const sent = [];
  const toasts = [];
  const calls = { refreshFab: 0, ensureFab: 0, syncBatchBar: 0, markCard: [], unmarkCard: [], findCard: 0 };
  const doc = mkEl('body');
  doc.body = doc;
  doc.createElement = (tag) => mkEl(tag === 'div' ? '' : String(tag || ''));
  const drawer = o.drawer === null ? null : mkDrawer();
  if (drawer) doc.appendChild(drawer.box);

  const videos = o.videos || [];
  doc.querySelectorAll = (sel) => {
    if (sel === 'video') return videos;
    if (sel === '.fbadl-card') return o.cards || [];
    if (sel === '.fbadl-drawer') return drawer ? [drawer.box] : [];
    return [];
  };
  doc.querySelector = (sel) => {
    if (sel === '.fbadl-drawer') return drawer ? drawer.box : null;
    return null;
  };

  const intervals = [];
  const observers = [];
  const historyCalls = [];
  const win = {
    addEventListener(t, fn) { (win._l = win._l || {})[t] = fn; },
    _l: {},
  };
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { chrome._onMsg = fn; } },
    },
  };
  const location = { pathname: o.pathname === undefined ? '/ads/library' : o.pathname };
  const history = {
    pushState() { historyCalls.push('push'); return 'pushed'; },
    replaceState() { historyCalls.push('replace'); return 'replaced'; },
  };

  const ctx = {
    document: doc,
    window: win,
    chrome,
    location,
    history,
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    setTimeout: (fn, ms) => { setTimeout_(fn, ms); return 0; },
    esc: (s) => String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    fmtSize: (n) => {
      const v = Number(n);
      if (!v || v <= 0) return '';
      if (v < 1024) return v + ' B';
      if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
      return (v / 1024 / 1024).toFixed(1) + ' MB';
    },
    send: (m) => {
      sent.push(m);
      return Promise.resolve(o.reply === undefined ? { ok: true, queue: [], added: 0 } : o.reply(m));
    },
    refreshFab: () => { calls.refreshFab++; },
    ensureFab: () => { calls.ensureFab++; },
    syncBatchBar: () => { calls.syncBatchBar++; },
    findCard: () => { calls.findCard++; return o.card || null; },
    markCard: (c) => { calls.markCard.push(c); },
    unmarkCard: (c) => { calls.unmarkCard.push(c); },
    toast: (m) => { toasts.push(m); },
    MutationObserver: class {
      constructor(fn) { this.fn = fn; observers.push(this); }
      observe() { this.observing = true; }
      disconnect() {}
    },
  };
  function setTimeout_(fn, ms) { fn(); }

  const api = new Function('ctx', 'const {' + [
    'document', 'window', 'chrome', 'location', 'history', 'setInterval', 'clearInterval',
    'setTimeout', 'esc', 'fmtSize', 'send', 'refreshFab', 'ensureFab', 'syncBatchBar',
    'findCard', 'markCard', 'unmarkCard', 'toast', 'MutationObserver',
  ].join(', ') + '} = ctx;' + BODY)(ctx);

  return { api, sent, toasts, calls, doc, drawer, videos, intervals, observers, historyCalls, chrome, location, win, history, ctx };
}

function has(arr, sub) {
  return arr.some((s) => String(s).indexOf(sub) >= 0);
}

/* ---------- [1] renderQueue ---------- */
console.log('[1] 队列抽屉');
{
  const e = mkEnv({ drawer: null });
  e.api.renderQueue();
  ok('[1] 没有抽屉时不抛错也不做事', e.drawer === null);

  const e2 = mkEnv({});
  e2.api.queueCache = [];
  e2.api.renderQueue();
  check('[1] 空队列时副标题是空串', e2.drawer.sub.textContent, '');
  ok('[1] 空队列给一句引导', String(e2.drawer.list.innerHTML).indexOf('队列是空的') >= 0,
    '实际 ' + e2.drawer.list.innerHTML);

  const e3 = mkEnv({});
  e3.api.queueCache = [
    { id: 1, state: 'done', filename: 'a.mp4', bytes: 100, total: 100, quality: '1080P' },
    { id: 2, state: 'running', filename: 'b.mp4', bytes: 50, total: 100, quality: '720P' },
    { id: 3, state: 'pending', filename: 'c.mp4', bytes: 0, total: 0, quality: '360P' },
  ];
  e3.api.renderQueue();
  check('[1] 三条任务渲染三行', e3.drawer.list.children.length, 3);
  check('[1] 副标题数完成与进行中', e3.drawer.sub.textContent, '1 完成 · 2 进行中');
  check('[1] 最新的排在最上面（倒序）', e3.drawer.list.children[0].innerHTML.indexOf('c.mp4') >= 0, true);
  check('[1] 最早的在最下面', e3.drawer.list.children[2].innerHTML.indexOf('a.mp4') >= 0, true);
}
{
  const e = mkEnv({});
  e.api.queueCache = [
    { id: 1, state: 'done', filename: 'x.mp4', bytes: 870, total: 1000, quality: '' },
  ];
  e.api.renderQueue();
  const html = e.drawer.list.children[0].innerHTML;
  ok('[1] 完成的任务进度是 100%（不看 total）', html.indexOf('width:100%') >= 0, '实际 ' + html);
}
{
  const e = mkEnv({});
  e.api.queueCache = [
    { id: 1, state: 'running', filename: 'x.mp4', bytes: 500, total: 1000, quality: '' },
    { id: 2, state: 'running', filename: 'y.mp4', bytes: 300, total: 0, quality: '' },
  ];
  e.api.renderQueue();
  ok('[1] 进行中带 total 按字节算百分比', e.drawer.list.children[1].innerHTML.indexOf('width:50%') >= 0,
    '实际 ' + e.drawer.list.children[1].innerHTML);
  ok('[1] 进行中没有 total 时是 0%', e.drawer.list.children[0].innerHTML.indexOf('width:0%') >= 0,
    '实际 ' + e.drawer.list.children[0].innerHTML);
}
{
  const e = mkEnv({});
  e.api.queueCache = [
    { id: 7, state: 'running', filename: 'r.mp4', bytes: 0, total: 0, quality: '' },
    { id: 8, state: 'pending', filename: 'p.mp4', bytes: 0, total: 0, quality: '' },
    { id: 9, state: 'done', filename: 'd.mp4', bytes: 0, total: 0, quality: '' },
  ];
  e.api.renderQueue();
  const doneHtml = e.drawer.list.children[0].innerHTML;
  const pendingHtml = e.drawer.list.children[1].innerHTML;
  const runningHtml = e.drawer.list.children[2].innerHTML;
  ok('[1] 只有进行中的才有取消按钮', runningHtml.indexOf('data-cancel="7"') >= 0, '实际 ' + runningHtml);
  ok('[1] 排队的没有取消按钮', pendingHtml.indexOf('data-cancel') < 0, '实际 ' + pendingHtml);
  ok('[1] 完成的没有取消按钮', doneHtml.indexOf('data-cancel') < 0, '实际 ' + doneHtml);
  ok('[1] 排队中写「排队中」', pendingHtml.indexOf('排队中') >= 0);
  ok('[1] 已完成写「已完成」', doneHtml.indexOf('已完成') >= 0);
  ok('[1] 进行中没字节时写「下载中」', runningHtml.indexOf('下载中') >= 0, '实际 ' + runningHtml);
}
{
  const e = mkEnv({});
  e.api.queueCache = [
    { id: 1, state: 'failed', filename: 'bad.mp4', bytes: 0, total: 0, quality: '', error: '403 没权限' },
    { id: 2, state: 'canceled', filename: 'c.mp4', bytes: 0, total: 0, quality: '' },
  ];
  e.api.renderQueue();
  const [canceled, failed] = e.drawer.list.children.map((c) => c.innerHTML);
  ok('[1] 失败带原因', failed.indexOf('失败 · 403 没权限') >= 0, '实际 ' + failed);
  ok('[1] 已取消写「已取消」', canceled.indexOf('已取消') >= 0);
}
{
  const e = mkEnv({});
  e.api.queueCache = [
    { id: 1, state: 'done', filename: '<img src=x onerror=alert(1)>.mp4', bytes: 1, total: 1, quality: '' },
    { id: 2, state: 'done', filename: '', page: '<b>主页</b>', bytes: 1, total: 1, quality: '' },
  ];
  e.api.renderQueue();
  const [second, first] = e.drawer.list.children.map((c) => c.innerHTML);
  ok('[1] 文件名里的尖括号被转义', first.indexOf('&lt;img') >= 0 && first.indexOf('<img src=x') < 0, '实际 ' + first);
  ok('[1] 没有文件名时退回主页名', second.indexOf('&lt;b&gt;') >= 0, '实际 ' + second);
}

/* ---------- [2] enqueue ---------- */
console.log('[2] 入队');
{
  const e = mkEnv({});
  e.api.enqueue([]);
  e.api.enqueue(null);
  check('[2] 空列表不发请求', e.sent.length, 0);
}
{
  const e = mkEnv({
    reply: () => ({ ok: true, added: 3, queue: [{ id: 1, state: 'pending' }] }),
  });
  e.api.drawerOpen = true;
  e.api.enqueue([{ url: 'a' }, { url: 'b' }, { url: 'c' }]);
  await Promise.resolve();
  await Promise.resolve();
  check('[2] 发了一条 enqueue', e.sent.length, 1);
  check('[2] 消息类型对', e.sent[0] && e.sent[0].type, 'enqueue');
  check('[2] 三条都带上了', e.sent[0] && e.sent[0].items.length, 3);
  check('[2] 队列缓存更新成返回的', e.api.queueCache.length, 1);
  check('[2] 刷新了悬浮按钮', e.calls.refreshFab, 1);
  check('[2] 浮窗开着时重绘了抽屉', e.drawer.list.children.length, 1);
  check('[2] 提示带条数', e.toasts[0], '已加入队列 3 条');
}
{
  const e = mkEnv({
    reply: () => ({ ok: false, error: '队列已满' }),
  });
  e.api.enqueue([{ url: 'a' }]);
  await Promise.resolve();
  await Promise.resolve();
  check('[2] 失败时提示带原因', e.toasts[0], '加入队列失败：队列已满');
}
{
  const e = mkEnv({ reply: () => null });
  e.api.enqueue([{ url: 'a' }]);
  await Promise.resolve();
  await Promise.resolve();
  check('[2] 没有回包也算失败并说明', e.toasts[0], '加入队列失败：未知错误');
}
{
  const e = mkEnv({
    reply: () => ({ ok: true, added: 1, queue: [] }),
  });
  e.api.drawerOpen = false;
  e.api.enqueue([{ url: 'a' }]);
  await Promise.resolve();
  await Promise.resolve();
  check('[2] 浮窗关着时不重绘抽屉', e.drawer.list.children.length, 0);
}

/* ---------- [3] scan ---------- */
console.log('[3] 扫描');
{
  const e = mkEnv({ pathname: '/other', videos: [mkEl('video')] });
  e.api.scan();
  check('[3] 路径不对时连卡片都不找', e.calls.findCard, 0);
  check('[3] 路径不对时不挂悬浮按钮', e.calls.ensureFab, 0);
}
{
  const card = mkEl('fbadl-card', { dataset: { fbadlMounted: '1' } });
  /* 卡片里确实还有 video —— 否则下面「非视频卡片清残留」那段也会 unmark 它，
     第一段拆掉也不会红，等于没测到。按钮是真的丢了。 */
  card.querySelector = (sel) => (sel === 'video' ? mkEl('video') : null);
  const v = mkEl('video');
  const e = mkEnv({ videos: [v], card, cards: [card] });
  e.api.scan();
  check('[3] 找过卡片', e.calls.findCard, 1);
  check('[3] 标记还在但按钮丢了 → 先摘标记', e.calls.unmarkCard.indexOf(card) >= 0, true);
  check('[3] 然后重新挂上', e.calls.markCard.indexOf(card) >= 0, true);
}
{
  const card = mkEl('fbadl-card', { dataset: { fbadlMounted: '1' } });
  card.querySelector = () => mkEl('fbadl-btn');
  const v = mkEl('video');
  const e = mkEnv({ videos: [v], card, cards: [card] });
  e.api.scan();
  check('[3] 按钮还在就不摘标记', e.calls.unmarkCard.indexOf(card) < 0, true);
}
{
  const stale = mkEl('fbadl-card');
  stale.querySelector = () => null;
  const e = mkEnv({ videos: [], cards: [stale] });
  e.api.scan();
  check('[3] 卡片里没有 video 了 → 清掉残留', e.calls.unmarkCard.indexOf(stale) >= 0, true);
}
{
  const gone = mkEl('fbadl-card');
  const here = mkEl('fbadl-card');
  const e = mkEnv({ videos: [], cards: [] });
  e.api.selected.add(gone);
  e.api.selected.add(here);
  e.doc.appendChild(here);
  e.api.scan();
  check('[3] 已被移出 DOM 的卡片从勾选里删掉', e.api.selected.has(gone), false);
  check('[3] 还在页面上的保留', e.api.selected.has(here), true);
  check('[3] 末尾挂了悬浮按钮', e.calls.ensureFab, 1);
  check('[3] 末尾同步了批量条', e.calls.syncBatchBar, 1);
}

/* ---------- [4] boot ---------- */
console.log('[4] 启动调度');
{
  const e = mkEnv({});
  e.api.boot();
  check('[4] 启动时先扫一次', e.calls.ensureFab, 1);
  check('[4] 注册了点击捕获', typeof e.win._l, 'object');
  check('[4] 起了一个定时器', e.intervals.length, 1);
  check('[4] 三秒一次', e.intervals[0].ms, 3000);
  check('[4] 起了 MutationObserver', e.observers.length, 1);
  check('[4] 观察 body 子树', e.observers[0].observing, true);
  check('[4] 问了后台一次队列', e.sent.length, 1);
  check('[4] 问的是 getQueue', e.sent[0] && e.sent[0].type, 'getQueue');
}
{
  const e = mkEnv({});
  e.api.boot();
  const before = e.api.timerHits;
  e.observers[0].fn([{ addedNodes: [mkEl('div')] }]);
  check('[4] 普通 div 新增不扫', e.api.timerHits, before);
  e.observers[0].fn([{ addedNodes: [{ nodeType: 3, textContent: 'x' }] }]);
  check('[4] 文本节点不算', e.api.timerHits, before);
  e.observers[0].fn([{ addedNodes: [Object.assign(mkEl('div'), { tagName: 'VIDEO' })] }]);
  check('[4] 新增 video 就扫', e.api.timerHits, before + 1);
}
{
  const withVideo = mkEl('div');
  /* 源码查的是 'video, img[src*="scontent"]' 这一整串（03/content.js:601）——
     只认 sel === 'video' 的桩会让这条永远查不到，红得莫名其妙。 */
  withVideo.querySelector = (sel) => (String(sel).indexOf('video') >= 0 ? mkEl('video') : null);
  const e = mkEnv({});
  e.api.boot();
  const before = e.api.timerHits;
  e.observers[0].fn([{ addedNodes: [withVideo] }]);
  check('[4] 新增的容器里有 video 也扫', e.api.timerHits, before + 1);
}
{
  const e = mkEnv({ videos: [] });
  e.api.boot();
  e.intervals[0].fn();
  const before = e.api.timerHits;
  e.intervals[0].fn();
  check('[4] video 数量没变就不扫', e.api.timerHits, before);
}
{
  const e = mkEnv({ videos: [mkEl('video')] });
  e.api.boot();
  const before = e.api.timerHits;
  e.intervals[0].fn();
  check('[4] video 数量变了就扫', e.api.timerHits, before + 1);
  e.intervals[0].fn();
  check('[4] 再点一次数量没变，不再扫', e.api.timerHits, before + 1);
}
{
  const e = mkEnv({ pathname: '/other' });
  e.api.boot();
  const before = e.api.timerHits;
  e.intervals[0].fn();
  check('[4] 不在资料库页面时定时器直接跳过', e.api.timerHits, before);
}
{
  const e = mkEnv({});
  e.api.boot();
  check('[4] pushState 被包了一层', typeof e.history.pushState, 'function');
  const r = e.history.pushState({ a: 1 }, '', '/ads/library?x=1');
  check('[4] 原函数照常返回', r, 'pushed');
  check('[4] 原函数被调用', e.historyCalls[0], 'push');
  check('[4] 路由变了要重扫', e.api.timerHits >= 1, true);
  e.history.replaceState({}, '', '/ads/library');
  check('[4] replaceState 也包了', e.historyCalls[1], 'replace');
}
{
  const e = mkEnv({});
  e.api.boot();
  const before = e.api.timerHits;
  e.win._l.popstate();
  check('[4] 浏览器后退也重扫', e.api.timerHits, before + 1);
}
{
  const e = mkEnv({});
  e.api.boot();
  const before = e.api.queueCache;
  e.chrome._onMsg({ __m: 'm04', type: 'queueUpdate', queue: [{ id: 1 }] });
  check('[4] 别的模块的队列广播不收', e.api.queueCache === before, true);
  e.chrome._onMsg({ __m: 'm03', type: 'other', queue: [{ id: 1 }] });
  check('[4] 同一模块别的消息不收', e.api.queueCache === before, true);
  e.chrome._onMsg(null);
  check('[4] 空消息不抛错', e.api.queueCache === before, true);
  e.api.drawerOpen = true;
  e.chrome._onMsg({ __m: 'm03', type: 'queueUpdate', queue: [{ id: 1, state: 'pending', filename: 'a' }] });
  check('[4] 队列广播更新缓存', e.api.queueCache.length, 1);
  check('[4] 浮窗开着时跟着重绘', e.drawer.list.children.length, 1);
  await Promise.resolve();
  check('[4] 启动时那次 getQueue 也刷新了按钮', e.calls.refreshFab >= 2, true);
}

/* ---------- [5] 源码守护 ---------- */
console.log('[5] 源码守护');
{
  const guard = (name, probe) => ok('[5] ' + name, probe());
  guard('抽屉渲染用倒序（新的在上）', () => /queueCache\.slice\(\)\.reverse\(\)/.test(slice('renderQueue')));
  guard('只有 running 才画取消按钮', () => /q\.state === 'running' \? '<button/.test(slice('renderQueue')));
  guard('文件名走 esc', () => /esc\(q\.filename\)/.test(slice('renderQueue')));
  guard('入队空列表直接返回', () => /if \(!items \|\| !items\.length\) return;/.test(slice('enqueue')));
  guard('入队失败也提示', () => /加入队列失败/.test(slice('enqueue')));
  guard('扫描前先判路径', () => /\/ads\\\/library\/i\.test\(location\.pathname\)/.test(slice('scan')));
  guard('挂载标记还在但按钮没了就先摘标记', () => /card\.dataset\.fbadlMounted && !card\.querySelector\('\.fbadl-btn'\)/.test(slice('scan')));
  guard('非视频卡片清残留', () => /!c\.querySelector\('video'\)/.test(slice('scan')));
  guard('移出 DOM 的卡片从勾选里删', () => /!document\.contains\(c\)/.test(slice('scan')));
  guard('定时器只在 video 数量变化时扫', () => /if \(c !== lastCount\)/.test(slice('boot')));
  guard('包了 pushState 与 replaceState', () => /\['pushState', 'replaceState'\]\.forEach/.test(slice('boot')));
  guard('列表广播只认 m03 的 queueUpdate', () => /m\.__m !== 'm03' \|\| m\.type !== 'queueUpdate'/.test(slice('boot')));
}

/* ---------- 汇总 ---------- */
const total = pass + fails.length;
if (fails.length) {
  console.log('');
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('');
  console.log('队列抽屉与扫描调度 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败 / 共 ' + total + '）');
  process.exit(1);
}
console.log('');
console.log('✓ 队列抽屉与扫描调度全部通过（' + total + ' 项）');
