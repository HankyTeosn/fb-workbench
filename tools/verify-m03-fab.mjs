/* 03/content.js 的悬浮按钮与队列抽屉
 *
 * 这几个函数错了都不报错，只是「点了没反应」或者「多出一层」：
 *   - ensureFab 每次都建 → 页面上叠一列悬浮按钮
 *   - ensureFab 不调 refreshFab → 徽标一直 0，用户不知道有任务在跑
 *   - refreshFab 漏算 pending → 排队中不显示，以为没提交上
 *   - openDrawer 每次重建 → 事件重复绑，点一次「重试失败」发两次
 *   - openDrawer 不 pollQueue → 首次打开是空列表
 *   - closeDrawer 不落 drawerOpen → 点悬浮按钮关不掉（再点还是「打开」）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '03/content.js'), 'utf8');

let assertions = 0;
let failures = 0;
function check(name, got, want, extra) {
  assertions++;
  const ok = want === undefined ? !!got : same(got, want);
  if (ok) console.log('  ✓ ' + name);
  else {
    failures++;
    console.log('  ✗ ' + name + (want === undefined ? '' : '    期望 ' + fmt(want) + '   实际 ' + fmt(got)));
    if (extra) console.log('      ' + extra);
  }
}
function ok(name, cond, detail) {
  assertions++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? '    ' + detail : '')); }
}
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return false;
}
function fmt(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v && v._tag) return '<' + v._tag + '>';
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

/* ---------------- 假 DOM ---------------- */

function classListOf(el) {
  const has = (c) => el._cls.indexOf(c) >= 0;
  return {
    add: (...cs) => cs.forEach((c) => { if (!has(c)) el._cls.push(c); }),
    remove: (...cs) => { el._cls = el._cls.filter((c) => cs.indexOf(c) < 0); },
    contains: has,
    toggle: (c, on) => {
      const want = on === undefined ? !has(c) : !!on;
      if (want && !has(c)) el._cls.push(c);
      if (!want) el._cls = el._cls.filter((x) => x !== c);
      return want;
    },
  };
}

function attrKey(raw) {
  return raw.replace(/^data-/, '').replace(/-([a-z])/g, (m, c) => c.toUpperCase());
}

function mkSel(sel) {
  const mAttr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel);
  if (mAttr) {
    const key = attrKey(mAttr[1]);
    const want = mAttr[2];
    return (c) => {
      if (!c.dataset || c.dataset[key] === undefined) return false;
      return want === undefined ? true : String(c.dataset[key]) === want;
    };
  }
  if (sel.startsWith('.')) {
    const cls = sel.slice(1);
    return (c) => c._cls.indexOf(cls) >= 0;
  }
  return (c) => c._tag === sel;
}

/* 极简 HTML → 节点：只认开标签，只要 querySelector 能找回来就够 */
function parseHTML(html) {
  const out = [];
  const re = /<(\w+)([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const el = mkEl(m[1]);
    const attrs = m[2] || '';
    const cls = /class="([^"]*)"/.exec(attrs);
    if (cls) el._cls = cls[1].split(/\s+/).filter(Boolean);
    const type = /type="([^"]*)"/.exec(attrs);
    if (type) el.type = type[1];
    const title = /title="([^"]*)"/.exec(attrs);
    if (title) el.title = title[1];
    const da = /data-a="([^"]*)"/.exec(attrs);
    if (da) el.dataset.a = da[1];
    out.push(el);
  }
  return out;
}

function mkEl(tag) {
  const el = {
    _tag: tag,
    _cls: [],
    _children: [],
    _listeners: {},
    _text: '',
    _html: '',
    dataset: {},
    style: {},
    title: '',
    type: '',
    hidden: false,
    parentElement: null,
    get className() { return el._cls.join(' '); },
    set className(v) { el._cls = String(v).split(/\s+/).filter(Boolean); },
    get classList() { return classListOf(el); },
    get textContent() { return el._text; },
    set textContent(v) { el._text = String(v); el._children = []; },
    get innerHTML() { return el._html; },
    set innerHTML(v) {
      el._html = String(v);
      el._children = parseHTML(String(v));
      el._children.forEach((c) => { c.parentElement = el; });
    },
    get children() { return el._children; },
    appendChild(c) {
      if (c && c._frag) { c._children.forEach((x) => { x.parentElement = el; el._children.push(x); }); return c; }
      c.parentElement = el;
      el._children.push(c);
      return c;
    },
    remove() {
      if (!el.parentElement) return;
      const p = el.parentElement;
      p._children = p._children.filter((x) => x !== el);
      el.parentElement = null;
    },
    addEventListener(type, fn) {
      (el._listeners[type] = el._listeners[type] || []).push(fn);
    },
    fire(type, ev) {
      (el._listeners[type] || []).forEach((fn) => fn(ev || { target: el, stopPropagation() {}, preventDefault() {} }));
    },
    click() { el.fire('click', { target: el, stopPropagation() {}, preventDefault() {} }); },
    contains(node) {
      if (node === el) return true;
      return el._children.some((c) => c.contains(node));
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const hit = mkSel(sel);
      const hits = [];
      const walk = (n) => n._children.forEach((c) => { if (hit(c)) hits.push(c); walk(c); });
      walk(el);
      return hits;
    },
    closest(sel) {
      const hit = mkSel(sel);
      let n = el;
      while (n) {
        if (hit(n)) return n;
        n = n.parentElement;
      }
      return null;
    },
  };
  return el;
}

/* ---------------- 从源码抽函数 ---------------- */

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

const FN_NAMES = [
  'function ensureFab(',
  'function refreshFab(',
  'function openDrawer(',
  'function closeDrawer(',
];

/* ---------------- 沙箱 ---------------- */

function boot(opts) {
  const o = opts || {};
  const q = o.queue || [];

  const root = mkEl('body');
  const doc = {
    body: root,
    createElement(t) { o.made = (o.made || []); o.made.push(t); return mkEl(t); },
    querySelector(s) { return root.querySelector(s); },
    querySelectorAll(s) { return root.querySelectorAll(s); },
  };

  const calls = { send: [], renderQueue: 0, pollQueue: 0 };
  const body = FN_NAMES.map(sliceFn).join('\n');

  const env = new Function(
    'document', '$', 'send', 'renderQueue', 'pollQueue', 'queueCache',
    'var drawerOpen = false;\n' +
    body +
    '\nreturn { ensureFab, refreshFab, openDrawer, closeDrawer,' +
    ' isOpen: () => drawerOpen, setOpen: (v) => { drawerOpen = v; },' +
    ' setQueue: (x) => { queueCache = x; }, getQueue: () => queueCache };'
  )(
    doc,
    (s, r) => (r || doc).querySelector(s),
    (msg) => { calls.send.push(msg); },
    () => { calls.renderQueue++; },
    () => { calls.pollQueue++; },
    q
  );

  return { api: env, doc, root, calls, made: o.made };
}

const fab = (root) => root.querySelector('.fbadl-fab');
const drawer = (root) => root.querySelector('.fbadl-drawer');

/* ---------------- [1] ensureFab ---------------- */

console.log('[1] ensureFab：没有就建一个');
{
  const made = [];
  const b = boot({ made, queue: [{ state: 'running' }, { state: 'pending' }] });
  check('[1] 一开始没有悬浮按钮', fab(b.root), null);
  b.api.ensureFab();
  const f = fab(b.root);
  ok('[1] 建出来了', !!f, '实际 ' + fmt(f));
  check('[1] 是个 button', f && f._tag, 'button');
  ok('[1] 带 fbadl-fab 类', f && f.classList.contains('fbadl-fab'));
  check('[1] 有 title', f && f.title, '下载队列');
  ok('[1] 里面画了下图标与徽标', f && f.innerHTML.indexOf('<svg') >= 0 && f.innerHTML.indexOf('badge') >= 0);
  check('[1] 挂到了 body 上', b.root.children.length, 1);
  /* 不调 refreshFab 的话徽标停在 innerHTML 里的初始值，用户看到 0 */
  check('[1] 建完立刻按队列刷了徽标', f.querySelector('.badge').textContent, '2');
}

/* ---------------- [2] 不重复建 ---------------- */

console.log('[2] 已经有了就不再建');
{
  const made = [];
  const b = boot({ made });
  b.api.ensureFab();
  const first = fab(b.root);
  b.api.ensureFab();
  b.api.ensureFab();
  check('[2] body 上仍然只有一个', b.root.children.length, 1);
  ok('[2] 还是同一个元素', fab(b.root) === first);
  check('[2] 只 createElement 了一次', made.filter((t) => t === 'button').length, 1);
}

/* ---------------- [3] refreshFab ---------------- */

console.log('[3] refreshFab：徽标数字是「进行中」的条数');
{
  const b = boot({
    queue: [
      { state: 'pending' }, { state: 'running' }, { state: 'done' }, { state: 'fail' },
    ],
  });
  b.api.ensureFab();
  const f = fab(b.root);
  const badge = f.querySelector('.badge');
  check('[3] 徽标数字等于 pending + running', badge.textContent, '2');
  check('[3] 徽标露出来了', badge.hidden, false);
  ok('[3] 按钮加了 busy 类', f.classList.contains('busy'));

  b.api.setQueue([{ state: 'done' }, { state: 'fail' }]);
  b.api.refreshFab();
  check('[3] 全做完后徽标藏起来', badge.hidden, true);
  ok('[3] 去掉 busy 类', !f.classList.contains('busy'));

  b.api.setQueue([{ state: 'running' }]);
  b.api.refreshFab();
  check('[3] 只有 running 也算', badge.textContent, '1');
  check('[3] 又露出来', badge.hidden, false);

  const empty = boot({ queue: [] });
  let threw = null;
  try { empty.api.refreshFab(); } catch (e) { threw = e; }
  check('[3] 没有悬浮按钮时不抛', threw && threw.message, null);
}

/* ---------------- [4] openDrawer ---------------- */

console.log('[4] openDrawer：建一次，之后只切换');
{
  const made = [];
  const b = boot({ made, queue: [{ state: 'running', id: 'j1' }] });
  b.api.openDrawer();
  const d = drawer(b.root);
  ok('[4] 抽屉建出来了', !!d, '实际 ' + fmt(d));
  check('[4] 建出来是 div', d && d._tag, 'div');
  ok('[4] 带 fbadl-drawer 类', d && d.classList.contains('fbadl-drawer'));
  ok('[4] 加了 open 类', d.classList.contains('open'));
  ok('[4] 主动画了一次列表', b.calls.renderQueue >= 1);
  ok('[4] 首次拉了一次队列（不拉打开就是空的）', b.calls.pollQueue >= 1);
  ok('[4] 内部有标题栏 / 列表 / 底部', !!d.querySelector('.fbadl-d-head') && !!d.querySelector('.fbadl-d-list') && !!d.querySelector('.fbadl-d-foot'));
  ok('[4] 有收起按钮', !!d.querySelector('.x'));
  ok('[4] 有「重试失败」「清空已完成」', !!d.querySelector('[data-a="retry"]') && !!d.querySelector('[data-a="clear"]'));
  check('[4] drawerOpen 变成 true', b.api.isOpen(), true);

  const before = made.filter((t) => t === 'div').length;
  b.api.openDrawer();
  check('[4] 再开一次不重建', made.filter((t) => t === 'div').length, before);
  check('[4] body 上仍然只有一个抽屉', b.root.querySelectorAll('.fbadl-drawer').length, 1);
}

console.log('[4b] 抽屉里的按钮');
{
  const b = boot({ queue: [] });
  b.api.openDrawer();
  const d = drawer(b.root);

  d.querySelector('.x').click();
  check('[4b] 点 × 关掉', b.api.isOpen(), false);
  ok('[4b] 去掉了 open 类', !d.classList.contains('open'));

  d.querySelector('[data-a="retry"]').click();
  d.querySelector('[data-a="clear"]').click();
  check('[4b] 「重试失败」发 retryFailed', b.calls.send.map((m) => m.type), ['retryFailed', 'clearDone']);

  const row = mkEl('div');
  row.dataset.cancel = 'j9';
  const inner = mkEl('span');
  row.appendChild(inner);
  d.appendChild(row);
  d.fire('click', { target: inner, stopPropagation() {}, preventDefault() {} });
  check('[4b] 点任务上的取消 → 发 cancel + id', b.calls.send[b.calls.send.length - 1], { type: 'cancel', id: 'j9' });

  const n = b.calls.send.length;
  const else_ = mkEl('div');
  d.appendChild(else_);
  let blankThrew = null;
  try { d.fire('click', { target: else_, stopPropagation() {}, preventDefault() {} }); } catch (e) { blankThrew = e; }
  check('[4b] 点在别处不发消息也不抛', [b.calls.send.length, blankThrew && blankThrew.message], [n, null]);
}

/* ---------------- [5] closeDrawer ---------------- */

console.log('[5] closeDrawer');
{
  const b = boot({ queue: [] });
  b.api.openDrawer();
  const d = drawer(b.root);
  b.api.closeDrawer();
  check('[5] drawerOpen 落回 false', b.api.isOpen(), false);
  ok('[5] 去掉了 open 类', !d.classList.contains('open'));
  ok('[5] 抽屉没被删掉（下次打开复用）', !!drawer(b.root));

  const blank = boot({ queue: [] });
  let threw = null;
  try { blank.api.closeDrawer(); } catch (e) { threw = e; }
  check('[5] 没打开过也不抛', threw && threw.message, null);
}

/* ---------------- [6] 源码守护 ---------------- */

console.log('[6] 源码守护');
{
  const guards = [
    ['ensureFab 先看有没有再建', () => SRC.indexOf("if ($('.fbadl-fab')) return;") >= 0],
    ['ensureFab 建完刷徽标', () => /document\.body\.appendChild\(fab\);\s*\n\s*refreshFab\(\);/.test(SRC)],
    ['悬浮按钮点一下切换开合', () => SRC.indexOf('drawerOpen ? closeDrawer() : openDrawer()') >= 0],
    ['refreshFab 数 pending 与 running', () => /queueCache\.filter\(\(q\) => q\.state === 'pending' \|\| q\.state === 'running'\)/.test(SRC)],
    ['有任务才显示徽标', () => /if \(active\) \{\s*\n\s*badge\.hidden = false;/.test(SRC)],
    ['打开抽屉先渲染再拉队列', () => /renderQueue\(\);\s*\n\s*\/\/[^\n]*\n\s*pollQueue\(\);/.test(SRC)],
    ['抽屉只建一次（d 已存在就跳过）', () => /let d = \$\('\.fbadl-drawer'\);\s*\n\s*if \(!d\) \{/.test(SRC)],
    ['点空白处不发 cancel', () => SRC.indexOf("const c = e.target.closest('[data-cancel]');") >= 0],
    ['closeDrawer 先落 drawerOpen', () => /function closeDrawer\(\) \{\s*\n\s*drawerOpen = false;/.test(SRC)],
    ['关闭时只去 open 不删节点', () => /function closeDrawer[\s\S]{0,200}classList\.remove\('open'\)/.test(SRC)],
  ];
  for (const [name, fn] of guards) {
    let pass = false;
    try { pass = !!fn(); } catch (e) { pass = false; }
    ok('[6] ' + name, pass);
  }
}

console.log('');
if (failures) {
  console.log('悬浮按钮与抽屉 ' + failures + ' 项失败（' + (assertions - failures) + ' 过 / ' + failures + ' 失败）');
  process.exitCode = 1;
} else {
  console.log('✓ 悬浮按钮与抽屉全部通过（' + assertions + ' 项）');
}
