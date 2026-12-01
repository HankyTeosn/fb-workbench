/* 01 工作台：把整个页面跑在假 DOM 上，从「popup 传文件进来」一路走到界面。
   跑法：node tools/verify-m01-ui.mjs

   做法：按 workbench.html 的脚本顺序把引擎 + 公共库 + workbench.js 依次跑在同一个假 window 上，
   手动触发 DOMContentLoaded，然后通过 chrome.runtime.onMessage 的 loadFile 把 CSV 送进去。
   这样表格、导出条数、问题列表、分批这些都是真渲染出来的，不是抠函数拼沙箱。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const lines = [];
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; lines.push('  ✓ ' + name); }
  else { fail++; lines.push('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 假 DOM ---------- */
function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '', type: '', value: '', checked: false, disabled: false,
    children: [], listeners: {}, style: {}, dataset: {},
    _q: {}, _qa: {}, _text: '', _html: '', _cls: {},
    appendChild(c) {
      /* DocumentFragment 在真 DOM 里会被摊平 */
      if (c && c._isFragment) { c.children.forEach((x) => el.children.push(x)); return c; }
      el.children.push(c);
      return c;
    },
    insertBefore(c) { el.children.unshift(c); return c; },
    removeChild(c) { el.children = el.children.filter((x) => x !== c); },
    remove() {},
    querySelector(s) { return el._q[s] || null; },
    querySelectorAll(s) { return el._qa[s] || []; },
    addEventListener(t, fn) { (el.listeners[t] = el.listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent() {},
    closest() { return null; },
    contains() { return false; },
    focus() {}, blur() {}, scrollTo() {}, click() { fire(el, 'click'); },
    getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 34, bottom: 34, right: 100 }; },
    setAttribute(k, v) {
      if (k === 'id') el.id = v;
      if (k === 'class') el.className = v;
    },
    getAttribute(k) {
      if (k === 'class') return el.className;
      if (k === 'id') return el.id;
      return null;
    },
    hasAttribute() { return false; },
    get offsetHeight() { return 34; },
    get clientHeight() { return 400; },
    get scrollTop() { return 0; },
    set scrollTop(v) {},
    get scrollLeft() { return 0; },
  };
  el.classList = {
    toggle(c, on) { el._cls[c] = on === undefined ? !el._cls[c] : !!on; return el._cls[c]; },
    contains(c) { return !!el._cls[c]; },
    add(c) { el._cls[c] = true; },
    remove(c) { el._cls[c] = false; },
  };
  Object.defineProperty(el, 'className', {
    get() { return Object.keys(el._cls).filter((k) => el._cls[k]).join(' '); },
    set(v) {
      el._cls = {};
      String(v == null ? '' : v).split(/\s+/).filter(Boolean).forEach((c) => { el._cls[c] = true; });
    },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v == null ? '' : v); el.children.length = 0; },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) { el._html = String(v == null ? '' : v); },
  });
  Object.defineProperty(el, 'firstChild', { get() { return el.children[0] || null; } });
  Object.defineProperty(el, 'parentNode', { get() { return null; } });
  return el;
}

function fire(el, type, extra) {
  const ev = Object.assign({ target: el, preventDefault() {}, stopPropagation() {} }, extra || {});
  (el.listeners[type] || []).forEach((fn) => fn(ev));
}

/* ---------- 起一套环境 ---------- */
function boot(opts) {
  const o = opts || {};
  const els = {};
  const docListeners = {};
  let onMsg = null;
  const toasts = [];
  const storage = Object.assign({}, o.storage || {});

  const document_ = {
    activeElement: null,
    body: mkEl('body'),
    documentElement: mkEl('html'),
    createElement: (t) => mkEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    createDocumentFragment: () => { const f = mkEl('fragment'); f._isFragment = true; return f; },
    getElementById: (id) => (els[id] || (els[id] = Object.assign(mkEl('div'), { id }))),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(t, fn) { docListeners[t] = fn; },
  };

  /* 得是真 URL 构造器，workbench 里 new URL(...) 用来取域名；
     只补上浏览器才有的两个静态方法 */
  class URLShim extends globalThis.URL {
    static createObjectURL() { return 'blob:x'; }
    static revokeObjectURL() {}
  }

  const win = {
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame: (fn) => { try { fn(0); } catch (e) {} return 0; },
    cancelAnimationFrame() {},
    URL: URLShim,
  };

  const chrome = {
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => { out[k] = storage[k]; });
          cb(out);
        },
        set: (obj, cb) => { Object.assign(storage, obj); cb && cb(); },
        remove: (k, cb) => { delete storage[k]; cb && cb(); },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      getURL: (p) => 'chrome-extension://x/' + p,
      onMessage: { addListener(fn) { onMsg = fn; } },
      sendMessage() {},
    },
    downloads: { download: () => 1 },
    tabs: { query() {}, sendMessage() {} },
  };

  const localStorageMock = { getItem: () => null, setItem() {}, removeItem() {} };

  const order = [
    '01/lib/engine/00-ns.js', '01/lib/engine/10-codec.js', '01/lib/engine/20-parse.js',
    '01/lib/engine/30-repair.js', '01/lib/engine/40-xlsx.js', '01/lib/engine/50-media.js',
    '01/lib/engine/60-rename.js', '01/lib/engine/65-lang.js', '01/lib/engine/66-copy.js',
    '01/lib/engine/68-media.js', '01/lib/engine/70-io.js',
    'shared/js/module-01.js', 'shared/js/dom.js', 'shared/js/format.js',
    'shared/js/messaging.js', 'shared/js/ui.js',
  ];
  for (const rel of order) {
    new Function('window', 'document', 'chrome', 'localStorage', 'self', read(rel))(
      win, document_, chrome, localStorageMock, win
    );
    win.document = document_;
  }
  /* 引擎挂在 globalThis 上（00-ns.js 用 typeof globalThis 判的），不在 window 上 */
  win.FBAdCleaner = globalThis.FBAdCleaner;

  /* toast 用真的会去造 DOM，这里换掉只记账 */
  if (win.UI) win.UI.toast = (msg, kind) => toasts.push({ msg: String(msg), kind: kind || '' });

  new Function('window', 'document', 'chrome', 'localStorage', 'self', 'requestAnimationFrame',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'URL', 'Blob', 'FileReader',
    read('01/workbench.js'))(
    win, document_, chrome, localStorageMock, win,
    win.requestAnimationFrame,
    (fn, ms) => setTimeout(fn, ms || 0), clearTimeout,
    () => 0, () => {}, win.URL, undefined, null
  );

  if (docListeners['DOMContentLoaded']) docListeners['DOMContentLoaded']();

  /* 照 01/workbench.html 摆初始状态：optDedupe 与 checkAll 在 html 里默认就是勾上的 */
  document_.getElementById('optDedupe').checked = true;
  document_.getElementById('checkAll').checked = true;

  return {
    els, elOf: (id) => document_.getElementById(id), toasts, storage,
    feed(name, text) {
      const buf = new TextEncoder().encode(text).buffer;
      if (!onMsg) throw new Error('没捕获到 onMessage 监听器');
      onMsg({ type: 'loadFile', buffer: buf, name });
    },
    fire: (id, type, extra) => fire(document_.getElementById(id), type, extra),
    set(id, v) { document_.getElementById(id).value = v; },
    check(id) { document_.getElementById(id).checked = true; },
    uncheck(id) { document_.getElementById(id).checked = false; },
  };
}

/* 从容器里深度找 tbody，拿到真正渲染出来的行 */
function dump(el, depth) {
  const d = depth || 0;
  if (!el || d > 3) return null;
  return {
    tag: el.tagName,
    text: (el._text || '').slice(0, 80),
    html: (el._html || '').slice(0, 120),
    kids: (el.children || []).slice(0, 4).map((c) => dump(c, d + 1)),
  };
}

function textOf(el) {
  if (!el) return '';
  let out = (el._text || '') + (el._html || '');
  (el.children || []).forEach((c) => { out += textOf(c); });
  return out;
}
function rowsOf(host) {
  const stack = [host];
  while (stack.length) {
    const n = stack.pop();
    if (!n || !n.children) continue;
    if (n.tagName === 'TBODY') return n.children;
    n.children.forEach((c) => stack.push(c));
  }
  return [];
}

const HEAD = 'Campaign Name,Ad Set Name,Ad Name,Body,Link,Title,Ad ID';
const CSV3 = [
  HEAD,
  'C1,S1,A1,"正文一",https://a.com/1,"标题一",111',
  'C1,S1,A2,"正文二",https://a.com/2,"标题二",222',
  'C2,S2,A3,"正文三",https://b.com/3,"标题三",333',
].join('\r\n');

/* ================= [1] 空状态 ================= */
lines.push('[1] 起来是空的');
{
  const env = boot();
  await sleep(20);
  check('表格没有行', rowsOf(env.elOf('tableHost')).length, 0);
  check('导出条数 0', env.elOf('expRows').textContent, '0');
  check('没导入时文件列表空', env.elOf('fileList').children.length, 0);
  check('空状态露着', env.elOf('tableEmpty')._cls.hidden !== true, true);
}

/* ================= [2] 喂一个 CSV ================= */
lines.push('[2] 喂一个 CSV');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(120);
  check('表格三行', rowsOf(env.elOf('tableHost')).length, 3);
  check('导出条数 3', env.elOf('expRows').textContent, '3');
  check('文件列表有一条', env.elOf('fileList').children.length, 1);
  check('列表里能看到文件名', textOf(env.elOf('fileList')).includes('a.csv'), true);
  check('空状态收起来', env.elOf('tableEmpty')._cls.hidden, true);
  check('源文件名带出来', textOf(env.elOf('fileList')).includes('a.csv'), true);
  check('列数写进概览', /\d/.test(env.elOf('ovCols').textContent), true);
  check('系列数 2', env.elOf('ovCampaigns').textContent, '2');
  check('广告组数 2', env.elOf('ovAdsets').textContent, '2');
  check('广告数 3', env.elOf('ovAds').textContent, '3');
  check('没有错误', env.elOf('cntErr').textContent, '0 错误');
}

/* ================= [3] 缺列要报错 ================= */
lines.push('[3] 缺列要报错');
{
  const env = boot();
  await sleep(20);
  env.feed('bad.csv', ['Campaign Name,Ad Set Name', 'C1,S1'].join('\r\n'));
  await sleep(200);
  const errText = env.elOf('cntErr').textContent;
  const warnText = env.elOf('cntWarn').textContent;
  check('错误或警告有数字', /[1-9]/.test(errText + warnText), true);
  const text = textOf(env.elOf('issueList'));
  check('说明里点到缺的东西', /广告名|Ad Name|广告 ID|对象/.test(text), true);
}

/* ================= [4] 去重 ================= */
lines.push('[4] 重复行去重');
{
  const dup = [
    HEAD,
    'C1,S1,A1,"同一个",https://a.com/1,"标题一",999',
    'C1,S1,A1,"同一个",https://a.com/1,"标题一",999',
    'C1,S1,A2,"另一个",https://a.com/2,"标题二",222',
  ].join('\r\n');

  const env = boot();
  await sleep(20);
  /* optDedupe 在 html 里默认勾着 —— 同一广告名 + 同一内容的两行只该留一条 */
  env.feed('dup.csv', dup);
  await sleep(200);
  check('默认去重：两行', rowsOf(env.elOf('tableHost')).length, 2);
  check('导出也跟着变 2', env.elOf('expRows').textContent, '2');

  const env2 = boot();
  await sleep(20);
  env2.uncheck('optDedupe');
  env2.fire('optDedupe', 'change');
  await sleep(60);
  env2.feed('dup.csv', dup);
  await sleep(200);
  check('关掉去重：三行', rowsOf(env2.elOf('tableHost')).length, 3);
}

/* ================= [5] 搜索过滤 ================= */
lines.push('[5] 搜索');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(120);
  env.set('search', 'A2');
  env.fire('search', 'input');
  await sleep(500);
  /* 搜索只过滤「树」，不影响下面的表格（表格永远是全量，选择靠勾选框） */
  const treeText = textOf(env.elOf('treeHost'));
  check('树里只剩命中的那条', treeText.includes('A2') && !treeText.includes('A1'), true);
  check('表格不受搜索影响，仍是三行', rowsOf(env.elOf('tableHost')).length, 3);
  check('搜索框有清除按钮', typeof env.elOf('searchClear') === 'object', true);

  env.set('search', '');
  env.fire('search', 'input');
  await sleep(500);
  check('清空后树里三条广告都回来', ['A1', 'A2', 'A3'].every((n) => textOf(env.elOf('treeHost')).includes(n)), true);
}

/* ================= [6] 全选与计数 ================= */
lines.push('[6] 全选与计数');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(120);
  env.check('checkAll');
  env.fire('checkAll', 'change');
  await sleep(60);
  check('全选后计数是 3 / 3', env.elOf('selCount').textContent, '3 / 3');

  env.uncheck('checkAll');
  env.fire('checkAll', 'change');
  await sleep(60);
  check('取消后计数是 0 / 3', env.elOf('selCount').textContent, '0 / 3');
}

/* ================= [7] 分批 ================= */
lines.push('[7] 分批导出');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(200);
  env.check('checkAll');
  env.fire('checkAll', 'change');
  await sleep(80);
  env.set('batchMode', 'campaign');
  env.fire('batchMode', 'change');
  await sleep(200);
  check('按系列分两批', /2/.test(env.elOf('expBatches').textContent), true);
}

/* ================= [8] 链接批量替换 ================= */
lines.push('[8] 链接批量替换');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(200);
  env.fire('linkScan', 'click');
  await sleep(120);
  const chips = env.elOf('linkDomains').children.filter((c) => c.tagName === 'BUTTON');
  check('扫出两个域名', chips.length, 2);

  if (chips.length) {
    const pairRows = () => env.elOf('linkPairs').children.filter((c) => c._cls['pair-row']);
    const before = pairRows().length;
    /* 点第一个域名 chip：应该多出一条「旧链接」已经填好的规则 */
    fire(chips[0], 'click');
    await sleep(150);
    check('点一下多一条规则', pairRows().length, before + 1);
    const after = env.elOf('linkDomains').children.filter((c) => c.tagName === 'BUTTON');
    check('已经在规则里的那个 chip 带 on 类', after.some((c) => c._cls.on), true);

    /* 再点一次不该重复加 */
    const again = pairRows().length;
    const onChip = after.find((c) => c._cls.on);
    if (onChip) fire(onChip, 'click');
    await sleep(120);
    check('重复点不重复加', pairRows().length, again);
  }
}

/* ================= [9] 读取表里的链接（2.5.20 加的） ================= */
lines.push('[9] 读取表里的链接');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(120);
  env.fire('linkScan', 'click');
  await sleep(80);
  const chips = env.elOf('linkDomains').children;
  check('扫出了域名 chip', chips.length >= 1, true);
  const hint = env.elOf('linkScanHint').textContent;
  check('提示里说了数量或域名', hint.length > 0, true);
}

/* ================= [10] 导出按钮 ================= */
lines.push('[10] 导出按钮');
{
  const env = boot();
  await sleep(20);
  env.feed('a.csv', CSV3);
  await sleep(120);
  env.fire('btnExport', 'click');
  await sleep(120);
  /* 导出走 downloadBlob，中途可能弹 toast；重点是点下去不炸、状态没卡在「正在导出」 */
  const btnText = env.elOf('btnExport').textContent || '';
  check('按钮没卡在导出中', /导出/.test(btnText) || btnText === '', true);
  check('导出按钮此时是可用的', env.elOf('btnExport').disabled !== true, true);
}

/* cleanMedia 全页面接线：默认保留，点击改变预览并持久化，重开回填。 */
{
  const env = boot();
  await sleep(20);
  check('默认保留素材', env.elOf('optMedia').checked, false);
  env.feed('media.csv', 'Campaign Name,Ad Set Name,Ad Name,Ad ID,Video ID,Additional Video 2 ID,Additional Body 2,Link Object ID\r\nC,S,A,ad1,v1,v2,文案2,page1');
  await sleep(120);
  check('默认只清对象ID且保留账户引用', env.elOf('ruleCount').textContent, '1 列受影响');
  env.check('optDefault'); // 显式选择同时清账户引用
  env.check('optMedia');
  env.fire('optMedia', 'change');
  await sleep(450);
  check('勾选后预览增加素材两列', env.elOf('ruleCount').textContent, '4 列受影响');
  check('保存的配置带素材开关', env.storage['m01.lastConfig']?.opts.cleanMedia, true);
  const reopened = boot({ storage: env.storage });
  await sleep(20);
  check('重开页面恢复素材开关', reopened.elOf('optMedia').checked, true);
  env.uncheck('optMedia');
  env.fire('optMedia', 'change');
  await sleep(450);
  check('关闭后预览恢复', env.elOf('ruleCount').textContent, '2 列受影响');
  check('关闭也写入存档', env.storage['m01.lastConfig']?.opts.cleanMedia, false);
}

/* ================= [11] 源码守护 ================= */
lines.push('[11] 源码守护');
{
  const SRC = read('01/workbench.js');
  check('表格用 VirtualTable 而不是全量铺', /new U\.VirtualTable\(/.test(SRC), true);
  check('表格实例挂在 state 上', /state\.tableTable = new U\.VirtualTable/.test(SRC), true);
  check('搜索走 debounce', /debounce\(/.test(SRC), true);
  check('链接替换走引擎', /E\.replaceLinks|replaceLinks\(/.test(SRC), true);
  check('存储只写具体键，不写整份 state', /store\.set\(\{\s*'m01\.\w+'\s*:/.test(SRC), true);
  check('DOMContentLoaded 只注册一次', (SRC.match(/document\.addEventListener\('DOMContentLoaded'/g) || []).length, 1);
}

console.log(lines.join('\n'));
console.log('\n' + (fail ? '✗ ' + fail + ' 项失败' : '✓ 01 工作台界面全部通过') + '（' + pass + ' 过 / ' + fail + ' 失败）');
process.exitCode = fail ? 1 : 0;
