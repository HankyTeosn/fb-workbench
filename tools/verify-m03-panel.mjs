/* 03/content.js 的面板与批量条
 *
 * 这批函数全都碰 DOM，但错了都不报错：
 *   - markCard 重复挂 → 一个视频上叠两排按钮
 *   - unmarkCard 漏摘 → SPA 重渲染后旧按钮残留、勾选态还亮着
 *   - panelHead 不转义 → 页面名里的 <script> 出活标签
 *   - panelList 传错字段 → 入队的 url 不是用户点的那一条
 *   - placePanel 不夹边界 → 面板飘到屏幕外，用户以为没反应
 *   - syncBatchBar 计数不更新 / 「清空」没真清 → 下载了不该下的
 *   - batchDownload 按错清晰度取源 → 点「高清」拿到 360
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
  if (ok) {
    console.log('  ✓ ' + name);
  } else {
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
    const ka = Object.keys(a).filter((k) => !k.startsWith('_'));
    const kb = Object.keys(b).filter((k) => !k.startsWith('_'));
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

/* 极简 HTML → 节点：只认 <tag attr="v"> 这种开标签，够 innerHTML 那几处用 */
function parseHTML(html) {
  const out = [];
  const re = /<(\w+)([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1];
    const attrs = m[2];
    const el = mkEl(tag);
    const cls = /class="([^"]*)"/.exec(attrs);
    if (cls) el._cls = cls[1].split(/\s+/).filter(Boolean);
    const type = /type="([^"]*)"/.exec(attrs);
    if (type) el.type = type[1];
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
    checked: false,
    disabled: false,
    title: '',
    type: '',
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
      const hits = [];
      const want = sel.replace(/^\./, '');
      const walk = (n) => {
        n._children.forEach((c) => {
          if (sel.startsWith('.') ? c._cls.indexOf(want) >= 0 : c._tag === sel) hits.push(c);
          walk(c);
        });
      };
      walk(el);
      return hits;
    },
    closest(sel) {
      let n = el;
      const want = sel.replace(/^\./, '');
      while (n) {
        if (sel.startsWith('[')) {
          /* [data-a] → dataset.a；真实 DOM 里 data- 前缀会被剥掉、连字符转驼峰 */
          const raw = sel.slice(1, -1).split('=')[0];
          const key = raw.replace(/^data-/, '').replace(/-([a-z])/g, (m, c) => c.toUpperCase());
          if (n.dataset && n.dataset[key] !== undefined) return n;
        } else if (n._cls.indexOf(want) >= 0) return n;
        n = n.parentElement;
      }
      return null;
    },
    getBoundingClientRect() { return el._rect || { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 }; },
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
  'function markCard(',
  'function unmarkCard(',
  'function closePanel(',
  'function panelHead(',
  'function panelList(',
  'function panelFoot(',
  'function placePanel(',
  'function openQualityPanel(',
  'function syncBatchBar(',
  'function batchDownload(',
];

/* ---------------- 沙箱 ---------------- */

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function boot(opts) {
  const o = opts || {};
  const body = FN_NAMES.map(sliceFn).join('\n');

  const bodyEl = mkEl('body');
  const calls = { enqueue: [], toast: [], openDrawer: 0, probe: [], closePanel: 0 };

  const env = new Function(
    'document', 'window', 'esc', 'send', 'buildModel', 'bestSource',
    'selected', 'state', 'enqueue', 'toast', 'openDrawer',
    'var panel = null;\n' +
    'var batchBar = null;\n' +
    body +
    '\nreturn { markCard, unmarkCard, panelHead, panelList, panelFoot, placePanel, openQualityPanel, syncBatchBar, batchDownload,' +
    ' getPanel: function () { return panel; }, getBar: function () { return batchBar; }, setPanel: function (p) { panel = p; } };'
  )(
    { createElement: (t) => mkEl(t), body: bodyEl },
    { innerWidth: o.innerWidth || 1200, innerHeight: o.innerHeight || 800 },
    (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    async (msg) => { calls.probe.push(msg); return o.probeReply ? o.probeReply(msg) : { results: [] }; },
    (video) => (typeof o.model === 'function' ? o.model(video) : o.model),
    (model, prefer) => (typeof o.best === 'function' ? o.best(model, prefer) : o.best),
    o.selected || new Set(),
    {},
    (items) => { calls.enqueue.push(items); },
    (msg) => { calls.toast.push(msg); },
    () => { calls.openDrawer++; }
  );

  return { api: env, body: bodyEl, calls };
}

/* ---------------- [1] markCard / unmarkCard ---------------- */

console.log('[1] 卡片的按钮与勾选');
{
  const { api } = boot();
  const card = mkEl('div');
  const video = mkEl('video');
  card.appendChild(video);

  api.markCard(card);
  check('挂上一个勾选框与一个下载按钮（video + 2）', card._children.length, 3);
  check('按 class 找得到勾选框', card.querySelector('.fbadl-pick') !== null, true);
  check('按 class 找得到下载按钮', card.querySelector('.fbadl-btn') !== null, true);
  check('卡片带上标记类', card.classList.contains('fbadl-card'), true);
  check('dataset 记着已经挂过', card.dataset.fbadlMounted, '1');

  const before = card._children.length;
  api.markCard(card);
  check('重复调用不再挂第二遍', card._children.length, before);

  api.unmarkCard(card);
  check('撤销后两个子元素都摘掉了', card._children.length, 1);
  check('只剩原来那个 video', card._children[0]._tag, 'video');
  check('标记类被清掉', card.classList.contains('fbadl-card'), false);
  check('dataset 标记被删掉', 'fbadlMounted' in card.dataset, false);

  let threw = null;
  try { api.unmarkCard(null); } catch (e) { threw = e; }
  check('传 null 不抛', threw && threw.message, null);
}

/* ---------------- [2] 勾选与批量条计数 ---------------- */

console.log('[2] 勾选与批量条');
{
  const selected = new Set();
  const { api, body, calls } = boot({ selected });
  const card = mkEl('div');
  card.appendChild(mkEl('video'));
  api.markCard(card);

  const pick = card.querySelector('.fbadl-pick');
  const input = pick.querySelector('input');

  /* 模拟勾选：改 checked 再触发 change */
  input.checked = true;
  input.fire('change');
  check('勾上之后进了 selected', selected.has(card), true);
  check('卡片带上选中类', card.classList.contains('fbadl-selected'), true);
  check('批量条被建出来并挂到 body', !!api.getBar(), true);
  check('批量条显示 1 条', api.getBar().querySelector('b').textContent, '1');

  /* 再勾一个 */
  const card2 = mkEl('div');
  card2.appendChild(mkEl('video'));
  api.markCard(card2);
  card2.querySelector('.fbadl-pick').querySelector('input').checked = true;
  card2.querySelector('.fbadl-pick').querySelector('input').fire('change');
  check('两条都选上时计数是 2', api.getBar().querySelector('b').textContent, '2');

  /* 取消一个 */
  input.checked = false;
  input.fire('change');
  check('取消勾选后 selected 剩一个', selected.size, 1);
  check('卡片去掉选中类', card.classList.contains('fbadl-selected'), false);
  check('计数回到 1', api.getBar().querySelector('b').textContent, '1');

  /* 清空按钮 */
  const clearBtn = mkEl('button');
  clearBtn.dataset.a = 'clear';
  api.getBar().fire('click', { target: clearBtn });
  check('点清空后 selected 空了', selected.size, 0);
  check('清空后批量条被移除', api.getBar(), null);
  check('剩下那张卡片的选中类也去掉了', card2.classList.contains('fbadl-selected'), false);
  check('它的勾选框被取消', card2.querySelector('.fbadl-check').checked, false);
}

/* ---------------- [3] panelHead ---------------- */

console.log('[3] 面板头');
{
  const { api } = boot();
  const head = api.panelHead({ page: '产品视频', res: '1920×1080', duration: 63 });
  ok('有分辨率与时长时都写进去', head._html.indexOf('1920×1080') >= 0 && head._html.indexOf('63s') >= 0, head._html);
  ok('页面名放在 <b> 里', /<b>产品视频<\/b>/.test(head._html), head._html);

  const noRes = api.panelHead({ page: 'x', res: '', duration: 0 });
  ok('没有分辨率写「画质未知」', noRes._html.indexOf('画质未知') >= 0, noRes._html);
  ok('没有时长就不写 · 后的部分', noRes._html.indexOf('s</span>') < 0, noRes._html);

  const evil = api.panelHead({ page: '<img src=x onerror=alert(1)>', res: '720', duration: 5 });
  ok('页面名被转义，不出活标签', evil._html.indexOf('&lt;img') >= 0 && evil._html.indexOf('<img') < 0, evil._html);
}

/* ---------------- [4] panelList ---------------- */

console.log('[4] 面板列表');
{
  const model = {
    page: '片子',
    sources: [
      { url: 'https://cdn.test/1080.mp4', label: '高清', res: '1920×1080' },
      { url: 'https://cdn.test/360.mp4', label: '标清', res: '' },
    ],
    manifests: [],
  };
  const { api, calls } = boot({ model });
  const list = api.panelList(model);
  check('每个源一行', list._children.length, 2);
  ok('第一行写着高清与分辨率', list._children[0]._html.indexOf('高清') >= 0 && list._children[0]._html.indexOf('1920×1080') >= 0, list._children[0]._html);
  ok('没有分辨率的行写「点击下载」', list._children[1]._html.indexOf('点击下载') >= 0, list._children[1]._html);

  list._children[0].fire('click');
  check('点一行入队一条', calls.enqueue.length, 1);
  check('入队的是这一行的地址', calls.enqueue[0][0].url, 'https://cdn.test/1080.mp4');
  check('带上页面名', calls.enqueue[0][0].page, '片子');
  check('带上清晰度标签', calls.enqueue[0][0].quality, '高清');
  check('入队后打开抽屉', calls.openDrawer, 1);
}

/* ---------------- [5] panelFoot ---------------- */

console.log('[5] 面板脚');
{
  /* 面板脚只剩「几个可用清晰度」这一句。原来那个「解析清单」按钮已经拆了：
     03/content.js:320 的注释写着「不再使用全页清单猜测卡片归属」，
     清单解析搬到后台（bg/03.js:360 probe-manifest），面板不再掺和。
     所以这里只断数量文案，别再造一个源码里没有的按钮出来。 */
  const noManifest = boot({ model: { page: 'p', sources: [{ url: 'u', label: 'l', res: '' }], manifests: [] } });
  const footA = noManifest.api.panelFoot({ page: 'p', sources: [1, 2], manifests: [] });
  ok('两个源时写「2 个可用清晰度」', footA._html.indexOf('2 个可用清晰度') >= 0, footA._html);
  /* 面板脚只有一个 span，没有任何按钮 —— 那个「解析清单」按钮已经不在了。 */
  const btnish = footA._children.filter((c) => String(c._tag || '').toLowerCase() === 'button');
  check('面板脚不额外挂按钮', btnish.length, 0);
  check('面板脚只有一个 span', footA._children.length, 1);

  const footB = noManifest.api.panelFoot({ page: 'p', sources: [1, 2, 3], manifests: ['https://cdn.test/a.m3u8'] });
  ok('三个源时数字跟着走', footB._html.indexOf('3 个可用清晰度') >= 0, footB._html);
  ok('清单地址不再出现在面板脚里', footB._html.indexOf('m3u8') < 0, footB._html);
}

/* ---------------- [6] placePanel ---------------- */

console.log('[6] 面板定位');
{
  /* 按钮在左边，右边空间够：面板贴按钮右下 */
  const a = boot({ innerWidth: 1200, innerHeight: 800 });
  const anchor = mkEl('button');
  anchor._rect = { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 };
  a.api.setPanel(mkEl('div'));
  a.api.placePanel(anchor);
  check('贴按钮右下（右边缘对齐按钮）', a.api.getPanel().style.left, '12px');
  check('上边距是按钮下沿 + 8', a.api.getPanel().style.top, '148px');

  /* 按钮靠右：left 会被夹到「窗口宽 - 面板宽 - 12」 */
  const b = boot({ innerWidth: 1200, innerHeight: 800 });
  const anchor2 = mkEl('button');
  anchor2._rect = { left: 1100, top: 100, right: 1180, bottom: 140, width: 80, height: 40 };
  b.api.setPanel(mkEl('div'));
  b.api.placePanel(anchor2);
  /* r.right - pw = 1180 - 268 = 912；上界 1200 - 268 - 12 = 920 → 912 不越界 */
  check('靠右时仍不越界', b.api.getPanel().style.left, '912px');

  /* 下方放不下就翻到上方 */
  const c = boot({ innerWidth: 1200, innerHeight: 500 });
  const anchor3 = mkEl('button');
  anchor3._rect = { left: 400, top: 460, right: 500, bottom: 490, width: 100, height: 30 };
  c.api.setPanel(mkEl('div'));
  c.api.placePanel(anchor3);
  /* top + 260 = 498 > 500？498 < 500，不翻。用更靠下的锚点再测 */
  const anchor4 = mkEl('button');
  anchor4._rect = { left: 400, top: 480, right: 500, bottom: 500, width: 100, height: 20 };
  c.api.setPanel(mkEl('div'));
  c.api.placePanel(anchor4);
  /* top = 500 + 8 = 508；508 + 260 = 768 > 500 → 翻到上方：480 - 268 = 212 */
  check('下方放不下时翻到上方', c.api.getPanel().style.top, '212px');
}

/* ---------------- [7] openQualityPanel ---------------- */

console.log('[7] 打开面板');
{
  const withSrc = boot({
    model: { page: '片子', sources: [{ url: 'https://cdn.test/a.mp4', label: '高清', res: '1080' }], manifests: [] },
  });
  const btn = mkEl('button');
  btn._rect = { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 };
  withSrc.api.openQualityPanel(btn, mkEl('video'));
  const p = withSrc.api.getPanel();
  ok('面板挂到了 body 上', withSrc.body._children.indexOf(p) >= 0, true);
  check('有源时是三块：头 / 列表 / 脚', p._children.length, 3);
  check('头上带面板类名', p.classList.contains('fbadl-panel'), true);

  const noSrc = boot({ model: null });
  noSrc.api.openQualityPanel(btn, mkEl('video'));
  const p2 = noSrc.api.getPanel();
  ok('没有源时只给一句提示', p2._html.indexOf('未检测到可下载的视频源') >= 0, p2._html);
  check('提示里让用户先播几秒', p2._html.indexOf('播放几秒') >= 0, true);

  /* 再开一次要先关掉旧面板：body 里不该堆两个 */
  withSrc.api.openQualityPanel(btn, mkEl('video'));
  const panels = withSrc.body._children.filter((x) => x.classList.contains('fbadl-panel'));
  check('再开一次不会堆两个面板', panels.length, 1);
}

/* ---------------- [8] batchDownload ---------------- */

console.log('[8] 批量下载');
{
  const selected = new Set();
  const model = (v) => ({ page: v._page, sources: [{ url: v._url, label: 'x', res: '' }], manifests: [] });
  const { api, calls } = boot({
    selected,
    model,
    best: (m, prefer) => ({ url: m.sources[0].url + '#' + prefer, label: prefer === 'hd' ? '高清' : '标清', res: '' }),
  });

  const c1 = mkEl('div');
  const v1 = mkEl('video'); v1._page = '甲'; v1._url = 'https://cdn.test/1';
  c1.appendChild(v1);
  const c2 = mkEl('div');
  const v2 = mkEl('video'); v2._page = '乙'; v2._url = 'https://cdn.test/2';
  c2.appendChild(v2);
  selected.add(c1);
  selected.add(c2);

  api.batchDownload('hd');
  check('两条都入队', calls.enqueue.length, 1);
  check('第一批里有两条', calls.enqueue[0].length, 2);
  check('按 hd 取的源', calls.enqueue[0][0].url, 'https://cdn.test/1#hd');
  check('页面名跟着各自的卡片走', [calls.enqueue[0][0].page, calls.enqueue[0][1].page], ['甲', '乙']);
  check('下载后打开抽屉', calls.openDrawer, 1);

  /* 卡片里没有 video 的跳过 */
  const selected2 = new Set([mkEl('div')]);
  const empty = boot({ selected: selected2, model, best: () => null });
  empty.api.batchDownload('hd');
  check('一个可用源都没有时不入队', empty.calls.enqueue.length, 0);
  check('并给出提示', empty.calls.toast, ['没找到可下载的视频源']);
}

/* ---------------- [9] 源码守护 ---------------- */

console.log('[9] 源码守护');
{
  ok('markCard 有重复挂的守卫', /if \(card\.dataset\.fbadlMounted\) return;/.test(SRC));
  ok('unmarkCard 会摘掉两个注入的节点', /el\.classList\.contains\('fbadl-pick'\) \|\| el\.classList\.contains\('fbadl-btn'\)/.test(SRC));
  ok('面板头与列表都过 esc', /esc\(model\.page \|\| '归属未知'\)/.test(SRC) && /esc\(s\.label\)/.test(SRC));
  ok('placePanel 夹左右边距 12', /Math\.max\(12, Math\.min\(left, window\.innerWidth - pw - 12\)\)/.test(SRC));
  ok('openQualityPanel 先关旧面板', /function openQualityPanel\(anchor, video\) \{\s*\n\s*closePanel\(\);/.test(SRC));
  ok('批量条「清空」真的清勾选', /i\.checked = false;/.test(SRC));
}

console.log('');
if (failures) {
  console.log(`✗ 03 面板与批量条：${failures} 项失败（${assertions - failures} 过 / ${failures} 失败）`);
  process.exit(1);
}
console.log(`✓ 03 面板与批量条全部通过（${assertions} 项）`);

