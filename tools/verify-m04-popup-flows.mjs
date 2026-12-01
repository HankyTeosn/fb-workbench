/* 04/popup.js 剩下的 11 个函数 + 启动接线。
   这些错了都不报错：列表空着、图破了、预览关了声音还在响、进度条画错一条、
   侧边栏没开出来还顺手把弹窗关了。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '04', 'popup.js'), 'utf8').replace(/\r\n/g, '\n');

const fails = [];
let total = 0;
process.on('exit', () => {
  if (fails.length) {
    console.log('\n04 popup 流程：' + fails.length + ' 项失败（共 ' + total + ' 项）');
    process.exitCode = 1;
  } else {
    console.log('✓ 04 popup 流程全部通过（' + total + ' 项）');
  }
});

function eq(name, got, want) {
  total++;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) return;
  fails.push(name);
  console.log('✗ ' + name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond) {
  total++;
  if (cond) return;
  fails.push(name);
  console.log('✗ ' + name);
}

/* ── 切片 ──────────────────────────────────────────────── */
function sliceBalanced(signature) {
  const i = SRC.indexOf(signature);
  if (i < 0) throw new Error('切不到：' + signature);
  let depth = 0;
  let started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号不配对：' + signature);
}
function sliceLine(prefix) {
  const i = SRC.indexOf(prefix);
  if (i < 0) throw new Error('切不到：' + prefix);
  const j = SRC.indexOf('\n', i);
  return SRC.slice(i, j < 0 ? SRC.length : j);
}

const BODY_PREFIX =
  'var $ = __dollar;\n' +
  'var state = __state;\n' +
  'var document = __doc;\n' +
  'var navigator = __nav;\n' +
  'var setTimeout = __setTimeout;\n';

const BODY_ITEMS = BODY_PREFIX + [
  'var fmtSize = __fmt;',
  'var esc = __esc;',
  'var openPreview = __open;',
  'var download = __dl;',
  sliceLine('var PLAY_BADGE ='),
  sliceBalanced('function kindLabel('),
  sliceBalanced('function thumbFor('),
  sliceBalanced('function iconFor('),
  sliceBalanced('function renderItems('),
].join('\n');

const BODY_FLOW = BODY_PREFIX + [
  'var send = __send;',
  'var chrome = __chrome;',
  'var window = __window;',
  'var location = __location;',
  'var download = __dl;',
  'var renderItems = __render;',
  'var pvItem = null;',
  sliceBalanced('function pvEl()'),
  sliceBalanced('function closePreview()'),
  sliceBalanced('function openPreview('),
  sliceBalanced('function bindPreview()'),
  sliceBalanced('function queryTabId('),
  sliceBalanced('async function doScan('),
  sliceBalanced('function paintStrip('),
  sliceBalanced('async function refreshQueue('),
  sliceBalanced('function openCenter('),
  sliceBalanced('function closeSelf('),
].join('\n');

/* ── 假 DOM ────────────────────────────────────────────── */
function mkEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    attrs: {},
    style: {},
    listeners: {},
    dataset: {},
    className: '',
    _text: '',
    _html: '',
    _cls: new Set(),
  };
  el.classList = {
    add(...n) { n.forEach((x) => String(x).split(/\s+/).forEach((y) => y && el._cls.add(y))); },
    remove(...n) { n.forEach((x) => el._cls.delete(x)); },
    contains(n) { return el._cls.has(n); },
    toggle(n, on) {
      const v = on === undefined ? !el._cls.has(n) : !!on;
      if (v) el._cls.add(n); else el._cls.delete(n);
      return v;
    },
  };
  el.appendChild = (c) => { el.children.push(c); c.parentElement = el; return c; };
  el.addEventListener = (t, fn) => { (el.listeners[t] || (el.listeners[t] = [])).push(fn); };
  el.removeAttribute = (n) => { delete el.attrs[n]; delete el[n]; };
  el.load = () => {};
  el.pause = () => {};
  el.queryAll = () => [];
  el.querySelector = (sel) => allOf(el, sel)[0] || null;
  el.querySelectorAll = (sel) => allOf(el, sel);
  el.fire = (t, ev) => Promise.all((el.listeners[t] || []).map((fn) => fn(ev || {})));
  Object.defineProperty(el, 'title', {
    get() { return el.attrs.title; },
    set(v) { el.attrs.title = String(v); },
  });
  Object.defineProperty(el, 'className', {
    get() { return el._classStr || ''; },
    set(v) { el._classStr = String(v); el._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v); el.children = []; el._html = ''; },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) { el._html = String(v); el.children = parseHtml(v); },
  });
  return el;
}

/* innerHTML 只需要解析出测试要找的那几个后代 */
function parseHtml(v) {
  const s = String(v);
  const out = [];
  const thumb = s.match(/<button class="thumb[^"]*"[^>]*>/);
  if (thumb) {
    const b = mkEl('button');
    ((thumb[0].match(/class="([^"]*)"/) || [, ''])[1]).split(/\s+/).filter(Boolean).forEach((c) => b.classList.add(c));
    if (/data-pv\b/.test(thumb[0])) b.attrs['data-pv'] = '';
    const img = s.match(/<img\b[^>]*>/);
    if (img) {
      const i = mkEl('img');
      i.attrs.src = (img[0].match(/src="([^"]*)"/) || [, ''])[1];
      i.attrs.loading = (img[0].match(/loading="([^"]*)"/) || [, ''])[1];
      i.attrs.referrerpolicy = (img[0].match(/referrerpolicy="([^"]*)"/) || [, ''])[1];
      b.appendChild(i);
    }
    out.push(b);
  }
  /* meta 块：.t 与 .s 各带一个 title */
  if (s.indexOf('class="meta"') >= 0) {
    const meta = mkEl('div');
    meta.classList.add('meta');
    const t = s.match(/<div class="t" title="([^"]*)">([^<]*)<\/div>/);
    if (t) {
      const n = mkEl('div');
      n.classList.add('t');
      n.attrs.title = t[1];
      n._text = t[2];
      meta.appendChild(n);
    }
    const sub = s.match(/<div class="s" title="([^"]*)">([^<]*)<\/div>/);
    if (sub) {
      const n = mkEl('div');
      n.classList.add('s');
      n.attrs.title = sub[1];
      n._text = sub[2];
      meta.appendChild(n);
    }
    out.push(meta);
  }
  if (s.indexOf('class="acts"') >= 0) {
    const acts = mkEl('div');
    acts.classList.add('acts');
    out.push(acts);
  }
  const dl = s.match(/<button class="[^"]*btn-primary"[^>]*>/);
  if (dl && /data-dl\b/.test(dl[0])) {
    const b = mkEl('button');
    b.attrs['data-dl'] = '';
    b._text = '下载';
    out.push(b);
  }
  const cp = s.match(/<button class="[^"]*btn-ghost"[^>]*>/);
  if (cp && /data-copy\b/.test(cp[0])) {
    const b = mkEl('button');
    b.attrs['data-copy'] = '';
    out.push(b);
  }
  return out;
}

function selfAnd(el) {
  const out = [el];
  el.children.forEach((c) => out.push(...selfAnd(c)));
  return out;
}

function matchOne(el, part) {
  let m = part.match(/^([a-z]*)\[([a-z-]+)\]$/);
  if (m) {
    const tag = m[1];
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    return m[2] in el.attrs;
  }
  m = part.match(/^\.([\w-]+)$/);
  if (m) return el._cls.has(m[1]);
  m = part.match(/^#([\w-]+)$/);
  if (m) return el.attrs.id === m[1];
  m = part.match(/^([a-z]+)$/i);
  if (m) return el.tagName === m[1].toUpperCase();
  return false;
}

function allOf(root, sel) {
  const parts = String(sel).trim().split(/\s+/);
  let pool = selfAnd(root).slice(1);
  if (!pool.length) return [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === parts.length - 1) return pool.filter((el) => matchOne(el, part));
    const next = [];
    pool.forEach((el) => {
      if (!matchOne(el, part)) return;
      selfAnd(el).slice(1).forEach((c) => next.push(c));
    });
    pool = next;
    if (!pool.length) return [];
  }
  return [];
}

/* ── 沙箱 A：renderItems ──────────────────────────────── */
function bootItems(o) {
  const opts = o || {};
  const doc = {
    createElement: (tag) => mkEl(tag),
  };
  const els = {
    list: mkEl('div'),
    empty: mkEl('div'),
    scanHint: mkEl('div'),
  };
  els.empty.classList.add('hidden');
  const calls = { esc: [], fmt: [], open: [], dl: [], clip: [], timers: [] };
  const state = { scan: opts.scan === undefined ? null : opts.scan, jobs: [] };
  const clock = [];
  const fn = new Function(
    '__dollar', '__state', '__fmt', '__esc', '__open', '__dl', '__nav', '__doc', '__setTimeout',
    BODY_ITEMS + '; return { renderItems, thumbFor, kindLabel, iconFor, PLAY_BADGE };'
  );
  const mod = fn(
    (id) => els[id] || null,
    state,
    (n) => { calls.fmt.push(n); return String(n) + 'B'; },
    (s) => { calls.esc.push(String(s)); return String(s); },
    (it) => calls.open.push(it),
    (it, btn) => calls.dl.push({ it, btn }),
    { clipboard: { writeText: (t) => calls.clip.push(t) } },
    doc,
    (fn2, ms) => { clock.push({ fn: fn2, ms }); return clock.length; }
  );
  return { mod, els, calls, state, clock, doc };
}

/* ── 沙箱 B：其余九个 ─────────────────────────────────── */
function bootFlow(o) {
  const opts = o || {};
  const els = {
    scanHint: mkEl('div'),
    pageTitle: mkEl('div'),
    pagePill: mkEl('div'),
    queueStrip: mkEl('div'),
    qTitle: mkEl('div'),
    qPct: mkEl('div'),
    qBar: mkEl('div'),
  };
  els.queueStrip.classList.add('hidden');
  /* 预览层 */
  const pv = mkEl('div');
  pv.classList.add('hidden');
  const pvT = mkEl('div');
  pvT.className = 'pv-t';
  const pvMedia = mkEl('div');
  pvMedia.className = 'pv-media';
  const pvNote = mkEl('div');
  pvNote.className = 'pv-note';
  const pvOpen = mkEl('a');
  pvOpen.attrs.id = 'pvOpen';
  const pvDl = mkEl('button');
  pvDl.attrs.id = 'pvDl';
  const pvCopy = mkEl('button');
  pvCopy.attrs.id = 'pvCopy';
  const pvClose = mkEl('button');
  pvClose.attrs.id = 'pvClose';
  [pvT, pvMedia, pvNote, pvOpen, pvDl, pvCopy, pvClose].forEach((c) => pv.appendChild(c));
  els.pv = pv;

  const calls = { send: [], clip: [], dl: [], create: [], close: [], tabs: [], side: [], post: [], timers: [], listeners: [], render: [] };
  const state = { tab: null, scan: null, jobs: [] };
  const docEl = mkEl('document');
  const doc = {
    getElementById: (id) => els[id] || null,
    createElement: (tag) => { calls.create.push(String(tag).toUpperCase()); return mkEl(tag); },
    addEventListener: (t, fn) => calls.listeners.push({ target: 'document', t, fn }),
  };
  const chrome = opts.chrome || {
    windows: { getCurrent: (fn) => fn({ id: 7 }) },
    sidePanel: { open: () => Promise.resolve() },
    tabs: { create: (o2) => calls.tabs.push(o2) },
  };
  const fn = new Function(
    '__dollar', '__state', '__send', '__nav', '__doc', '__chrome', '__window', '__location',
    '__setTimeout', '__dl', '__render',
    BODY_FLOW + '; return { closePreview, openPreview, bindPreview, queryTabId, doScan, paintStrip, refreshQueue, openCenter, closeSelf, pvEl, getItem: () => pvItem };'
  );
  const win = {
    close: () => calls.close.push(1),
    parent: { postMessage: (m) => calls.post.push(m) },
    addEventListener: (t, f) => calls.listeners.push({ target: 'window', t, fn: f }),
  };
  const mod = fn(
    (id) => els[id] || null,
    state,
    (msg) => { calls.send.push(msg); return Promise.resolve(opts.reply ? opts.reply(msg) : { ok: true, jobs: [] }); },
    { clipboard: { writeText: (t) => calls.clip.push(t) } },
    doc,
    chrome,
    win,
    { search: opts.search === undefined ? '' : opts.search },
    (f, ms) => { calls.timers.push({ fn: f, ms }); return calls.timers.length; },
    (it, btn) => calls.dl.push({ it, btn }),
    () => calls.render.push(1)
  );
  return { mod, els, calls, state, pv, pvT, pvMedia, pvNote, pvOpen, pvDl, pvCopy, pvClose, doc, win };
}

/* ══════════════════════════════════════════════════════════
   [1] renderItems
   ══════════════════════════════════════════════════════════ */
{
  const b = bootItems({
    scan: {
      total: 3,
      items: [
        { url: 'https://v.cdn.com/a/b/clip.mp4?x=1', kind: 'file', title: '甲', res: '720P', duration: 12, size: 34000, host: 'v.cdn.com', poster: 'https://p/img.jpg' },
        { url: 'https://v.cdn.com/x/master.m3u8', kind: 'stream', res: '1080P', host: 'v.cdn.com' },
        { url: 'https://v.cdn.com/seg/9.ts', kind: 'segment', host: 'v.cdn.com' },
      ],
    },
  });
  b.mod.renderItems();
  eq('[1] 三条都画出来', b.els.list.children.length, 3);
  eq('[1] 有内容就藏空状态', b.els.empty.classList.contains('hidden'), true);
  const first = b.els.list.children[0];
  eq('[1] 每项是 div.item', first.tagName, 'DIV');
  ok('[1] 类名 item', first._cls.has('item'));
  const t1 = first.children.find((c) => c._cls.has('meta'));
  ok('[1] 有 meta 块', !!t1);
  const tnode = t1.children.find((c) => c._cls.has('t'));
  eq('[1] 标题用 it.title', tnode.textContent, '甲');
  eq('[1] 标题 hover 也是标题', tnode.title, '甲');
  const snode = t1.children.find((c) => c._cls.has('s'));
  eq('[1] 副标题带类别在前', snode.textContent, '视频文件 · 720P · 12s · 34000B · v.cdn.com');
  eq('[1] 副标题 hover 不带类别', snode.title, '720P · 12s · 34000B · v.cdn.com');
  ok('[1] 缩略图用 poster', first.children[0].children.length === 1 && first.children[0].children[0].tagName === 'IMG');
  eq('[1] poster 的 referrerpolicy', first.children[0].children[0].attrs.referrerpolicy, 'no-referrer');
  eq('[1] poster 的 loading', first.children[0].children[0].attrs.loading, 'lazy');

  const second = b.els.list.children[1];
  const t2 = second.children.find((c) => c._cls.has('meta')).children.find((c) => c._cls.has('t'));
  eq('[1] 没标题时取 url 末段', t2.textContent, 'master.m3u8');
  /*
   * 注意：源码是 it.url.split('/').pop() 之后再 .split('?')[0] ——
   * 顺序反了就会把 query 留在名字里。第一条 url 的末段是 clip.mp4?x=1。
   */
  ok('[1] 缩略图退回图标块', second.children[0]._cls.has('ph'));
  ok('[1] 图标块带 kind 类', second.children[0]._cls.has('stream'));

  const third = b.els.list.children[2];
  const t3 = third.children.find((c) => c._cls.has('meta')).children.find((c) => c._cls.has('t'));
  eq('[1] 分片标题也算得出来', t3.textContent, '9.ts');
  const s3 = third.children.find((c) => c._cls.has('meta')).children.find((c) => c._cls.has('s'));
  eq('[1] 分片只有类别与 host', s3.textContent, '分片 · v.cdn.com');
  eq('[1] 没有 res 时不占位', s3.title, 'v.cdn.com');

  eq('[1] 全显示了就报总数', b.els.scanHint.textContent, '共 3 个可下载');
}

{
  const b = bootItems({ scan: { total: 3, items: [{ url: 'https://a/b.mp4', kind: 'file', host: 'a' }] } });
  b.mod.renderItems();
  eq('[1] 只显示一部分时说清', b.els.scanHint.textContent, '共 3 个，显示前 1 个');
}

{
  const b = bootItems({ scan: { total: 2, items: [{ url: 'https://a/b.mp4', kind: 'file', host: 'a' }, { url: 'https://a/c.mp4', kind: 'file', host: 'a' }] } });
  b.mod.renderItems();
  eq('[1] 全显示了就说共几个', b.els.scanHint.textContent, '共 2 个可下载');
}

{
  /* 重画：先画三条再画一条。不清空的话第二次会变成四条 —— 只画一次是测不到的。 */
  const b = bootItems({
    scan: {
      total: 3,
      items: [
        { url: 'https://a/1.mp4', kind: 'file', host: 'a' },
        { url: 'https://a/2.mp4', kind: 'file', host: 'a' },
        { url: 'https://a/3.mp4', kind: 'file', host: 'a' },
      ],
    },
  });
  b.mod.renderItems();
  eq('[1] 先画三条', b.els.list.children.length, 3);
  b.state.scan = { total: 1, items: [{ url: 'https://a/1.mp4', kind: 'file', host: 'a' }] };
  b.mod.renderItems();
  eq('[1] 重画前先清空旧行', b.els.list.children.length, 1);
  eq('[1] 重画后只剩一条', b.els.list.children[0].children.length, 5);
}

{
  const b = bootItems({ scan: null });
  b.mod.renderItems();
  eq('[1] 没有扫描结果不多画', b.els.list.children.length, 0);
  eq('[1] 空状态要露出来', b.els.empty.classList.contains('hidden'), false);
  eq('[1] 空状态文案', b.els.scanHint.textContent, '没找到媒体，试试让视频播放几秒');
}

{
  const b = bootItems({ scan: { items: [] } });
  b.mod.renderItems();
  eq('[1] items 空也算没找到', b.els.scanHint.textContent, '没找到媒体，试试让视频播放几秒');
}

/* 图挂了退回图标块 */
{
  const b = bootItems({
    scan: { total: 1, items: [{ url: 'https://a/b.mp4', kind: 'file', host: 'a', poster: 'https://p/x.jpg' }] },
  });
  b.mod.renderItems();
  const thumb = b.els.list.children[0].children[0];
  const img = thumb.children[0];
  img.fire('error');
  ok('[1] 图挂了加 ph 类', thumb._cls.has('ph'));
  ok('[1] 图挂了加 kind 类', thumb._cls.has('file'));
  ok('[1] 图挂了换成图标', thumb._html.indexOf('<svg') >= 0);
  ok('[1] 还是能点开预览', 'data-pv' in thumb.attrs);
}

/* 三个按钮都接上了 */
{
  const b = bootItems({ scan: { total: 1, items: [{ url: 'https://a/b.mp4', kind: 'file', host: 'a', title: '甲' }] } });
  b.mod.renderItems();
  const item = b.els.list.children[0];
  const pv = item.children.find((c) => 'data-pv' in c.attrs);
  const dl = item.children.find((c) => 'data-dl' in c.attrs);
  const cp = item.children.find((c) => 'data-copy' in c.attrs);
  pv.fire('click');
  eq('[1] 点图预览这一个', b.calls.open.length, 1);
  eq('[1] 预览的是第一条', b.calls.open[0].title, '甲');
  dl.fire('click', { currentTarget: dl });
  eq('[1] 点下载递给 download', b.calls.dl.length, 1);
  eq('[1] 下载的按钮就是它自己', b.calls.dl[0].btn, dl);
  cp.fire('click');
  eq('[1] 点复制写直链', b.calls.clip, ['https://a/b.mp4']);
  eq('[1] 按钮改成已复制', cp.textContent, '已复制');
  eq('[1] 1.2 秒后还原', b.clock.length, 1);
  eq('[1] 还原的延时', b.clock[0].ms, 1200);
  b.clock[0].fn();
  ok('[1] 还原成 svg 图标', cp._html.indexOf('<svg') >= 0);
}

/* kindLabel / iconFor 单独几刀 */
{
  const b = bootItems({ scan: null });
  eq('[1] stream 叫流媒体', b.mod.kindLabel('stream'), '流媒体');
  eq('[1] file 叫视频文件', b.mod.kindLabel('file'), '视频文件');
  eq('[1] segment 叫分片', b.mod.kindLabel('segment'), '分片');
  eq('[1] 别的叫媒体', b.mod.kindLabel('zzz'), '媒体');
  ok('[1] 三个图标不一样', b.mod.iconFor('stream') !== b.mod.iconFor('file') && b.mod.iconFor('file') !== b.mod.iconFor('x'));
  ok('[1] 播放角标是 svg', b.mod.PLAY_BADGE.indexOf('<svg') >= 0);
}

/* ══════════════════════════════════════════════════════════
   [2] paintStrip / refreshQueue
   ══════════════════════════════════════════════════════════ */
{
  const b = bootFlow();
  b.mod.paintStrip([{ state: 'done' }, { state: 'failed' }]);
  eq('[2] 没有进行中就藏起来', b.els.queueStrip.classList.contains('hidden'), true);

  const b2 = bootFlow();
  b2.mod.paintStrip(null);
  eq('[2] 传 null 也不炸', b2.els.queueStrip.classList.contains('hidden'), true);
  eq('[2] null 当成空数组', b2.state.jobs.length, 0);

  const b3 = bootFlow();
  b3.mod.paintStrip([
    { state: 'done', name: '旧的' },
    { state: 'saving', name: '正在合并', progress: 63 },
  ]);
  eq('[2] 有进行中就露出来', b3.els.queueStrip.classList.contains('hidden'), false);
  eq('[2] 取的是第一条进行中的', b3.els.qTitle.textContent, '正在合并');
  eq('[2] 百分比', b3.els.qPct.textContent, '63%');
  eq('[2] 进度条宽度', b3.els.qBar.style.width, '63%');

  const b4 = bootFlow();
  b4.mod.paintStrip([{ state: 'pending', title: '乙', progress: 0 }]);
  eq('[2] 没进度写 0%', b4.els.qPct.textContent, '0%');
  eq('[2] 没名字用 title', b4.els.qTitle.textContent, '乙');

  const b5 = bootFlow();
  b5.mod.paintStrip([{ state: 'probing', url: 'https://a/b/c.mp4?x=1' }]);
  eq('[2] 名字都没有就用 url 末段', b5.els.qTitle.textContent, 'c.mp4?x=1');
  eq('[2] 没进度条宽度写 0%', b5.els.qBar.style.width, '0%');

  const b6 = bootFlow();
  b6.mod.paintStrip([{ state: 'streaming' }]);
  eq('[2] 连 url 都没有就写下载中', b6.els.qTitle.textContent, '下载中');

  const b7 = bootFlow();
  b7.mod.paintStrip([{ state: 'weird' }]);
  eq('[2] 认不出的状态不算进行中', b7.els.queueStrip.classList.contains('hidden'), true);
}

{
  const b = bootFlow({ reply: () => ({ ok: true, jobs: [{ state: 'saving', name: '甲', progress: 40 }] }) });
  await b.mod.refreshQueue();
  eq('[2] 发的是 getState', b.calls.send.length, 1);
  eq('[2] 请求类型', b.calls.send[0].type, 'getState');
  eq('[2] 拿到了就画', b.els.qPct.textContent, '40%');
}

{
  const b = bootFlow({ reply: () => ({ ok: false, error: '后台没回话' }) });
  b.mod.paintStrip([{ state: 'saving', name: '旧的', progress: 10 }]);
  await b.mod.refreshQueue();
  eq('[2] 失败时不清掉进度条', b.els.queueStrip.classList.contains('hidden'), false);
  eq('[2] 失败时保留旧值', b.els.qPct.textContent, '10%');
}

/* ══════════════════════════════════════════════════════════
   [3] queryTabId
   ══════════════════════════════════════════════════════════ */
{
  eq('[3] 带 tab 参数', bootFlow({ search: '?tab=12' }).mod.queryTabId(), 12);
  eq('[3] 没参数是 0', bootFlow({ search: '' }).mod.queryTabId(), 0);
  eq('[3] tab=0 是 0', bootFlow({ search: '?tab=0' }).mod.queryTabId(), 0);
  eq('[3] tab=abc 是 0', bootFlow({ search: '?tab=abc' }).mod.queryTabId(), 0);
  eq('[3] 负数也是 0', bootFlow({ search: '?tab=-3' }).mod.queryTabId(), 0);
  eq('[3] 别的参数不干扰', bootFlow({ search: '?x=1&tab=5&y=2' }).mod.queryTabId(), 5);
}

/* ══════════════════════════════════════════════════════════
   [4] doScan
   ══════════════════════════════════════════════════════════ */
{
  const b = bootFlow({
    search: '?tab=9',
    reply: () => ({ ok: true, tabId: 9, pageTitle: '某个视频页', pageUrl: 'https://v/x', total: 1, items: [{ url: 'https://a/b.mp4', kind: 'file', host: 'a' }] }),
  });
  const p = b.mod.doScan();
  eq('[4] 先写正在扫描', b.els.scanHint.textContent, '正在扫描…');
  await p;
  eq('[4] 指定了 tab 就带上', b.calls.send[0].tabId, 9);
  eq('[4] 请求类型', b.calls.send[0].type, 'scan');
  eq('[4] 结果存起来', b.state.scan.pageTitle, '某个视频页');
  eq('[4] 页面标题', b.els.pageTitle.textContent, '某个视频页');
  eq('[4] 标题 hover 是 url', b.els.pageTitle.title, 'https://v/x');
  eq('[4] 有 tabId 标当前页面', b.els.pagePill.textContent, '当前页面');
  eq('[4] 顺手画了一遍列表', b.calls.render.length, 1);
}

{
  const b = bootFlow({ reply: () => ({ ok: true, tabId: 0, title: '回落标题', items: [] }) });
  await b.mod.doScan();
  eq('[4] 没 tab 参数就不带', 'tabId' in b.calls.send[0], false);
  eq('[4] 没 pageTitle 用 title', b.els.pageTitle.textContent, '回落标题');
  eq('[4] 没 tabId 只写页面', b.els.pagePill.textContent, '页面');
  eq('[4] 没 pageUrl 时 title 是空', b.els.pageTitle.title, '');
  eq('[4] 零条也照样画一遍', b.calls.render.length, 1);
}

{
  const b = bootFlow({ reply: () => ({ ok: false, error: '这一步失败了' }) });
  b.state.scan = { items: [{ url: 'https://a/b.mp4', kind: 'file', host: 'a' }], total: 1 };
  b.mod.paintStrip([]);
  await b.mod.doScan();
  eq('[4] 失败时把原因写出来', b.els.scanHint.textContent, '这一步失败了');
  ok('[4] 失败时旧结果还在', b.state.scan && b.state.scan.items.length === 1);
}

{
  const b = bootFlow({ reply: () => ({ ok: false }) });
  await b.mod.doScan();
  eq('[4] 没给原因时兜底', b.els.scanHint.textContent, '扫描失败');
}

/* ══════════════════════════════════════════════════════════
   [5] openPreview
   ══════════════════════════════════════════════════════════ */
{
  const b = bootFlow();
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file', title: '甲', poster: 'https://p/x.jpg' });
  eq('[5] 记下当前预览的这条', b.mod.getItem().url, 'https://a/b.mp4');
  eq('[5] 预览标题', b.pvT.textContent, '甲');
  eq('[5] 标题 hover 是 url', b.pvT.title, 'https://a/b.mp4');
  eq('[5] 容器去 hidden', b.pv.classList.contains('hidden'), false);
  eq('[5] 打开直链地址', b.pvOpen.attrs.href || b.pvOpen.href, 'https://a/b.mp4');
  eq('[5] 下载按钮放开', b.pvDl.disabled, false);
  eq('[5] 下载按钮文案', b.pvDl.textContent, '下载');
  eq('[5] 造了一个 video', b.calls.create, ['VIDEO']);
  const v = b.pvMedia.children[0];
  eq('[5] video 带控制条', v.controls, true);
  eq('[5] video 自动播', v.autoplay, true);
  eq('[5] video 内联播', v.playsInline, true);
  eq('[5] video 带封面', v.poster, 'https://p/x.jpg');
  eq('[5] video 的 src', v.src, 'https://a/b.mp4');
  eq('[5] 直链不写说明', b.pvNote.textContent, '');
  v.fire('error');
  ok('[5] 播不了要说清为什么', b.pvNote.textContent.indexOf('可能需要登录') >= 0);
  ok('[5] 并给两条出路', b.pvNote.textContent.indexOf('新标签打开') >= 0 && b.pvNote.textContent.indexOf('下载') >= 0);
}

{
  const b = bootFlow();
  b.mod.openPreview({ url: 'https://a/master.m3u8', kind: 'stream', poster: 'https://p/x.jpg' });
  eq('[5] 流媒体造 img', b.calls.create, ['IMG']);
  const img = b.pvMedia.children[0];
  eq('[5] img 不带 referrer', img.referrerPolicy, 'no-referrer');
  eq('[5] img 的 src', img.src, 'https://p/x.jpg');
  ok('[5] 说明是流媒体清单', b.pvNote.textContent.indexOf('流媒体清单') >= 0);
  ok('[5] 说明会自动合并', b.pvNote.textContent.indexOf('自动合并成 mp4') >= 0);
  eq('[5] 不造 video', b.calls.create.length, 1);
}

{
  const b = bootFlow();
  b.mod.openPreview({ url: 'https://a/9.ts', kind: 'segment' });
  eq('[5] 分片不造任何媒体元素', b.calls.create.length, 0);
  ok('[5] 说清单个分片放不出来', b.pvNote.textContent.indexOf('单独一段放不出来') >= 0);
}

{
  /* 第二次打开要清掉上一次的媒体与说明 */
  const b = bootFlow();
  b.mod.openPreview({ url: 'https://a/master.m3u8', kind: 'stream', poster: 'https://p/x.jpg' });
  eq('[5] 第一次有一个 img', b.pvMedia.children.length, 1);
  b.mod.openPreview({ url: 'https://a/9.ts', kind: 'segment' });
  eq('[5] 第二次先清空媒体', b.pvMedia.children.length, 0);
  ok('[5] 第二次说明也换了', b.pvNote.textContent.indexOf('分片') >= 0);
  eq('[5] 没标题就用 url 末段', b.pvT.textContent, '9.ts');
}

/* ══════════════════════════════════════════════════════════
   [6] closePreview
   ══════════════════════════════════════════════════════════ */
{
  const b = bootFlow();
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  const v = b.pvMedia.children[0];
  v.pause = () => { v._paused = true; };
  v.load = () => { v._loaded = (v._loaded || 0) + 1; };
  b.mod.closePreview();
  eq('[6] 关掉要暂停', v._paused, true);
  eq('[6] 拿掉 src', 'src' in v.attrs || v.src === undefined, true);
  eq('[6] 重新 load 一次', v._loaded, 1);
  eq('[6] 藏起来', b.pv.classList.contains('hidden'), true);
  eq('[6] 清掉当前预览', b.mod.getItem(), null);
}

{
  const b = bootFlow();
  b.mod.closePreview();
  eq('[6] 本来就没开时不动', b.pv.classList.contains('hidden'), true);
}

{
  /* video 的 pause 抛错也不能挡住关闭 */
  const b = bootFlow();
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  const v = b.pvMedia.children[0];
  v.pause = () => { throw new Error('已经在暂停'); };
  v.load = () => {};
  b.mod.closePreview();
  eq('[6] pause 抛错也要关掉', b.pv.classList.contains('hidden'), true);
}

/* ══════════════════════════════════════════════════════════
   [7] bindPreview
   ══════════════════════════════════════════════════════════ */
{
  const b = bootFlow();
  b.mod.bindPreview();
  eq('[7] 绑了关闭按钮', b.pvClose.listeners.click.length, 1);
  eq('[7] 绑了遮罩点击', b.pv.listeners.click.length, 1);
  eq('[7] 绑了下载', b.pvDl.listeners.click.length, 1);
  eq('[7] 绑了复制', b.pvCopy.listeners.click.length, 1);
  const keys = b.calls.listeners.filter((x) => x.target === 'document' && x.t === 'keydown');
  eq('[7] 绑了 Esc', keys.length, 1);
}

{
  const b = bootFlow();
  b.mod.bindPreview();
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  b.pvClose.fire('click');
  eq('[7] 点关闭就关', b.pv.classList.contains('hidden'), true);
}

{
  /* 点内容不关、点空白才关 */
  const b = bootFlow();
  b.mod.bindPreview();
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  b.pv.fire('click', { target: b.pvT });
  eq('[7] 点内容不关', b.pv.classList.contains('hidden'), false);
  b.pv.fire('click', { target: b.pv });
  eq('[7] 点遮罩才关', b.pv.classList.contains('hidden'), true);
}

{
  const b = bootFlow();
  b.mod.bindPreview();
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  const keyFn = b.calls.listeners.filter((x) => x.t === 'keydown')[0].fn;
  keyFn({ key: 'a' });
  eq('[7] 别的键不关', b.pv.classList.contains('hidden'), false);
  keyFn({ key: 'Escape' });
  eq('[7] Esc 关', b.pv.classList.contains('hidden'), true);
}

{
  const b = bootFlow();
  b.mod.bindPreview();
  /* 没有当前预览时点下载什么都不做 */
  b.pvDl.fire('click', { currentTarget: b.pvDl });
  eq('[7] 没预览时点下载不发请求', b.calls.dl.length, 0);
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  b.pvDl.fire('click', { currentTarget: b.pvDl });
  eq('[7] 有预览时点下载就下', b.calls.dl.length, 1);
  eq('[7] 下的是预览的这条', b.calls.dl[0].it.url, 'https://a/b.mp4');
}

{
  const b = bootFlow();
  b.mod.bindPreview();
  b.pvCopy.fire('click', { currentTarget: b.pvCopy });
  eq('[7] 没预览时点复制不写', b.calls.clip.length, 0);
  b.mod.openPreview({ url: 'https://a/b.mp4', kind: 'file' });
  b.pvCopy.fire('click', { currentTarget: b.pvCopy });
  eq('[7] 复制预览的直链', b.calls.clip, ['https://a/b.mp4']);
  eq('[7] 按钮改文案', b.pvCopy.textContent, '已复制');
  eq('[7] 1.2 秒后还原', b.calls.timers[0].ms, 1200);
  b.calls.timers[0].fn();
  eq('[7] 还原成复制直链', b.pvCopy.textContent, '复制直链');
}

/* ══════════════════════════════════════════════════════════
   [8] closeSelf
   ══════════════════════════════════════════════════════════ */
{
  const b = bootFlow();
  b.mod.closeSelf();
  eq('[8] 先请外壳关', b.calls.post.length, 1);
  eq('[8] 消息类型', b.calls.post[0].type, 'fb:close');
  eq('[8] 再自己关', b.calls.close.length, 1);
}

{
  const b = bootFlow();
  b.win.parent.postMessage = () => { throw new Error('外壳不在'); };
  b.mod.closeSelf();
  eq('[8] 外壳不在也要自己关', b.calls.close.length, 1);
}

{
  const b = bootFlow();
  b.win.close = () => { throw new Error('iframe 不能自关'); };
  b.mod.closeSelf();
  eq('[8] 自关失败不抛', b.calls.post.length, 1);
}

/* ══════════════════════════════════════════════════════════
   [9] openCenter
   ══════════════════════════════════════════════════════════ */
{
  const calls = { side: [], tabs: [], closed: 0 };
  const b = bootFlow({
    chrome: {
      windows: { getCurrent: (fn) => fn({ id: 7 }) },
      sidePanel: { open: (o) => { calls.side.push(o); return Promise.resolve(); } },
      tabs: { create: (o) => calls.tabs.push(o) },
    },
  });
  b.win.close = () => { calls.closed++; };
  b.mod.openCenter();
  eq('[9] 用侧边栏', calls.side.length, 1);
  eq('[9] 传了窗口 id', calls.side[0].windowId, 7);
  await new Promise((r) => setImmediate(r));
  eq('[9] 侧边栏开了之后关弹窗', calls.closed, 1);
  eq('[9] 没去新开标签页', calls.tabs.length, 0);
}

{
  /* 侧边栏打开失败 → 回落新标签页 */
  const calls = { side: [], tabs: [], closed: 0 };
  const b = bootFlow({
    chrome: {
      windows: { getCurrent: (fn) => fn({ id: 7 }) },
      sidePanel: { open: () => Promise.reject(new Error('没有 sidePanel')) },
      tabs: { create: (o) => calls.tabs.push(o) },
    },
  });
  b.win.close = () => { calls.closed++; };
  b.mod.openCenter();
  await new Promise((r) => setImmediate(r));
  eq('[9] 失败时开标签页', calls.tabs.length, 1);
  eq('[9] 开的是面板页', calls.tabs[0].url, 'ui/panel.html');
  eq('[9] 失败时不关弹窗', calls.closed, 0);
}

{
  /* 没有 sidePanel 这个 API */
  const calls = { tabs: [] };
  const b = bootFlow({
    chrome: {
      windows: { getCurrent: (fn) => fn({ id: 7 }) },
      tabs: { create: (o) => calls.tabs.push(o) },
    },
  });
  b.mod.openCenter();
  eq('[9] 没侧边栏就直接开标签页', calls.tabs.length, 1);
  eq('[9] 还是面板页', calls.tabs[0].url, 'ui/panel.html');
}

{
  /* 拿不到窗口（w 是 undefined）也不能崩 */
  const calls = { tabs: [] };
  const b = bootFlow({
    chrome: {
      windows: { getCurrent: (fn) => fn(undefined) },
      sidePanel: { open: () => Promise.resolve() },
      tabs: { create: (o) => calls.tabs.push(o) },
    },
  });
  b.mod.openCenter();
  eq('[9] 没窗口就用标签页', calls.tabs.length, 1);
}

/* ══════════════════════════════════════════════════════════
   [10] 守护
   ══════════════════════════════════════════════════════════ */
{
  ok('[10] 预览层关之前先 pause', SRC.indexOf("if (v) { try { v.pause(); }") >= 0);
  ok('[10] 拿掉 src 再 load', SRC.indexOf("v.removeAttribute('src'); v.load();") >= 0);
  ok('[10] 点遮罩才关', SRC.indexOf('if (e.target === pv) closePreview();') >= 0);
  ok('[10] Esc 关预览', SRC.indexOf("if (e.key === 'Escape') closePreview();") >= 0);
  ok('[10] 图挂了要退图标', SRC.indexOf("img.addEventListener('error'") >= 0);
  ok('[10] 复制 1.2 秒还原', SRC.indexOf('}, 1200);') >= 0);
  ok('[10] 侧边栏是首选', SRC.indexOf('chrome.sidePanel && chrome.sidePanel.open') >= 0);
  ok('[10] 失败回落标签页', SRC.indexOf(".catch(function () { chrome.tabs.create({ url: 'ui/panel.html' }); })") >= 0);
  ok('[10] 进度条只认四种状态', SRC.indexOf("return ['probing', 'streaming', 'saving', 'pending'].indexOf(j.state) >= 0;") >= 0);
  ok('[10] 取第一条进行中的', SRC.indexOf('var j = active[0];') >= 0);
  ok('[10] 广播直接画不再拉', SRC.indexOf("if (msg && msg.type === 'jobsUpdate') paintStrip(msg.jobs);") >= 0);
  ok('[10] 外壳关不掉再自关', SRC.indexOf("window.parent.postMessage({ type: 'fb:close' }, '*')") >= 0);
}
