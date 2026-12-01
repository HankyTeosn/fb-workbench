/*
  verify-m04-center-flow.mjs · 下载中心面板：分流 / 设置 / 广播 / 一次性扫描

  center.js 只有 177 行，但 DOMContentLoaded 里那串绑定决定了几件「安静地做错」的事：

    1. 活跃与历史的分流。四个活跃状态写错一个，已完成的下载就永远挂在「进行中」，
       或者正在跑的被塞进历史里、用户以为已经下完了。
    2. applySettings 里那句 if (document.activeElement !== $('tpl'))。
       没有它的话，后台每推一次 jobsUpdate 就会把用户正在敲的模板冲掉。
    3. jobsUpdate 广播必须触发重新 load；面板从后台标签页切回来也要校准一次
       （挂起期间广播会漏）。
    4. pendingScanTabId 是一次性的：读出来就得删掉，否则刷新页面会再扫一遍。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail)); }
}
function check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

/* ---------------- 极简假 DOM ---------------- */
function mkDom() {
  const all = new Map();

  function mkEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      _text: '',
      _children: [],
      _attrs: {},
      _cls: new Set(),
      _listeners: {},
      style: {},
      dataset: {},
      checked: false,
      value: '',
      disabled: false,
      selectionStart: null,
      clientHeight: 400,
      scrollTop: 0,
      parentNode: null,
      get className() { return [...el._cls].join(' '); },
      set className(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
      get textContent() { return el._text; },
      set textContent(v) { el._text = String(v == null ? '' : v); el._children = []; },
      get innerHTML() { return ''; },
      set innerHTML(v) { el._text = String(v == null ? '' : v); el._children = []; },
      get children() { return el._children; },
      get firstChild() { return el._children[0] || null; },
      classList: {
        add(c) { el._cls.add(c); },
        remove(c) { el._cls.delete(c); },
        contains(c) { return el._cls.has(c); },
        toggle(c, on) { if (on === undefined ? !el._cls.has(c) : on) el._cls.add(c); else el._cls.delete(c); },
      },
      setAttribute(k, v) { if (k === 'class') el.className = v; else el._attrs[k] = String(v); },
      getAttribute(k) { return k === 'class' ? el.className : (el._attrs[k] === undefined ? null : el._attrs[k]); },
      removeAttribute(k) { delete el._attrs[k]; },
      appendChild(c) {
        if (c && c._isFragment) { c._children.forEach((x) => el.appendChild(x)); return c; }
        el._children.push(c);
        if (c) c.parentNode = el;
        if (c && c.tagName === 'TR') el._rows = (el._rows || 0) + 1;
        return c;
      },
      insertBefore(c) { el._children.unshift(c); if (c) c.parentNode = el; return c; },
      removeChild(c) { const i = el._children.indexOf(c); if (i >= 0) el._children.splice(i, 1); return c; },
      replaceChildren() { el._children = []; },
      addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
      removeEventListener(t, fn) { const a = el._listeners[t] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
      dispatch(t, ev) { (el._listeners[t] || []).slice().forEach((f) => f(ev || { target: el })); },
      click() { el.dispatch('click', { target: el }); },
      focus() { doc.activeElement = el; },
      blur() { if (doc.activeElement === el) doc.activeElement = doc.body; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return { top: 0, left: 0, width: 300, height: 40, bottom: 40, right: 300 }; },
      scrollTo() {},
      contains() { return false; },
    };
    return el;
  }

  const doc = {
    activeElement: null,
    hidden: false,
    _listeners: {},
    createElement: mkEl,
    createTextNode: (t) => ({ _text: String(t), _isText: true }),
    createDocumentFragment() {
      const f = mkEl('fragment');
      f._isFragment = true;
      return f;
    },
    getElementById(id) { return all.get(id) || null; },
    querySelector() { return null; },
    querySelectorAll(sel) {
      if (sel === '.chip[data-tag]') return doc._chips;
      return [];
    },
    addEventListener(t, fn) { (doc._listeners[t] = doc._listeners[t] || []).push(fn); },
    dispatch(t, ev) { (doc._listeners[t] || []).slice().forEach((f) => f(ev || { target: doc })); },
    _chips: [],
  };
  doc.body = mkEl('body');
  doc.activeElement = doc.body;

  function reg(id, tag) {
    const el = mkEl(tag || 'div');
    el.id = id;
    all.set(id, el);
    return el;
  }

  return { doc, mkEl, reg, all };
}

/* ---------------- 假 chrome ---------------- */
function mkChrome(o) {
  o = o || {};
  const sent = [];
  const callbacks = { message: [], storage: [] };
  const sessionStore = Object.assign({}, o.session || {});
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => callbacks.message.push(fn) },
      sendMessage: (msg, cb) => {
        sent.push(msg);
        const r = o.reply ? o.reply(msg) : { ok: true };
        if (cb) cb(r);
        return Promise.resolve(r);
      },
    },
    storage: {
      session: {
        get(key, cb) { cb({ [key]: sessionStore[key] }); },
        remove(key) { delete sessionStore[key]; },
      },
      local: { get(k, cb) { cb({}); }, set(v, cb) { if (cb) cb(); } },
    },
  };
  return { chrome, sent, callbacks, sessionStore };
}

/* ---------------- 起一个完整面板 ---------------- */
function boot(o) {
  o = o || {};
  const dom = mkDom();
  const { doc, reg, mkEl } = dom;

  const ids = ['activeHost', 'histHost', 'activeCount', 'histCount', 'tpl', 'subfolder', 'conc',
    'openFolder', 'clearHistory', 'clearFinished'];
  const els = {};
  ids.forEach((id) => {
    const tag = (id === 'tpl' || id === 'conc') ? 'input' : (id === 'subfolder' ? 'input' : (id.endsWith('Count') ? 'span' : 'div'));
    els[id] = reg(id, tag);
  });
  els.subfolder.checked = false;

  /* 模板 chip */
  doc._chips = ['{title}', '{quality}', '{date}'].map((tag) => {
    const c = mkEl('button');
    c.dataset.tag = tag;
    return c;
  });

  const env = mkChrome(o);
  const win = {
    document: doc,
    chrome: env.chrome,
    console,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    confirm: () => (o.confirm === undefined ? true : o.confirm),
    addEventListener() {},
  };

  /* 顺序照 04/center.html:80-83：dom → format → messaging → ui */
  const sources = [
    'shared/js/dom.js',
    'shared/js/format.js',
    'shared/js/messaging.js',
    'shared/js/ui.js',
  ];
  for (const s of sources) {
    const code = read(s);
    new Function('window', 'document', 'chrome', 'self', code)(win, doc, env.chrome, win);
  }
  /* ui.js 末尾 global.UI = K，兼容老代码 var UI = window.UI */
  const UI = win.UI || {};
  const fakeToast = (...a) => { env.toasts = (env.toasts || []).concat([a]); };
  UI.toast = fakeToast;
  /* sendBg 单独测过了（verify-messaging），这里换成可控的记账版 */
  win.FBKit = win.FBKit || {};
  const reply = o.reply || (() => ({ ok: true }));
  win.FBKit.sendBg = (msg) => { env.sent.push(msg); return Promise.resolve(reply(msg)); };

  new Function('window', 'document', 'chrome', 'UI', 'confirm', 'console', read('04/center.js'))(
    win, doc, env.chrome, UI, win.confirm, console
  );

  doc.dispatch('DOMContentLoaded', { target: doc });
  return { doc, els, env, UI, mkEl, win, dom };
}

/* ================= [1] 活跃与历史的分流 ================= */
console.log('\n[1] 分流');
{
  const b = boot({
    reply: (msg) => {
      if (msg.type !== 'getState') return { ok: true };
      return {
        ok: true,
        jobs: [
          { id: '1', state: 'pending', name: 'p' },
          { id: '2', state: 'probing', name: 'q' },
          { id: '3', state: 'streaming', name: 's' },
          { id: '4', state: 'saving', name: 'v' },
          { id: '5', state: 'done', name: 'd' },
          { id: '6', state: 'failed', name: 'f' },
          { id: '7', state: 'canceled', name: 'c' },
        ],
        history: [{ id: 'h1', state: 'done' }],
        settings: { template: '{title}', subfolder: true, concurrency: 3 },
      };
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  check('[1] 两种状态都请求了 getState', b.env.sent.filter((m) => m.type === 'getState').length, 1);
  /* load() 把 active 交给 activeTable、history 交给 histTable，两个 VirtualTable 内部各自 setRows */
  const activeRows = b.UI && b.UI.VirtualTable ? null : null;
  ok('[1] 活跃计数只数四个活跃状态', b.els.activeCount.textContent === '4', '实际 ' + b.els.activeCount.textContent);
  ok('[1] 历史计数用 history 的长度', b.els.histCount.textContent === '1', '实际 ' + b.els.histCount.textContent);
  ok('[1] 完成的下载没被算成「进行中」', b.els.activeCount.textContent !== '7');
  void activeRows;
}

/* ================= [2] 设置回填 ================= */
console.log('\n[2] 设置回填');
{
  const b = boot({
    reply: () => ({ ok: true, jobs: [], history: [], settings: { template: 'X-{date}', subfolder: true, concurrency: 5 } }),
  });
  await new Promise((r) => setTimeout(r, 30));
  check('[2] 模板照填', b.els.tpl.value, 'X-{date}');
  check('[2] 子目录开关照填', b.els.subfolder.checked, true);
  check('[2] 并发照填（字符串）', b.els.conc.value, '5');
}
{
  const b = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  check('[2] 没有设置时模板给默认值', b.els.tpl.value, '{title}-{quality}-{date}');
  check('[2] 没有设置时并发给 1', b.els.conc.value, '1');
}

/* ================= [3] 正在输入时不覆盖模板 ================= */
console.log('\n[3] 输入焦点');
{
  const b = boot({
    reply: () => ({ ok: true, jobs: [], history: [], settings: { template: '来自后台', concurrency: 2 } }),
  });
  await new Promise((r) => setTimeout(r, 30));
  b.els.tpl.value = '用户正在敲的一半';

  /* 这种情况下后台推一次广播，模板不能被冲掉 */
  b.els.tpl.focus();
  b.env.callbacks.message.forEach((fn) => fn({ type: 'jobsUpdate' }));
  await new Promise((r) => setTimeout(r, 30));
  check('[3] 模板有焦点时不被后台冲掉', b.els.tpl.value, '用户正在敲的一半');

  /* 失焦之后再推一次，这时可以覆盖回去 */
  b.els.tpl.blur();
  b.env.callbacks.message.forEach((fn) => fn({ type: 'jobsUpdate' }));
  await new Promise((r) => setTimeout(r, 30));
  check('[3] 失焦后照常回填', b.els.tpl.value, '来自后台');
}

/* ================= [4] 广播与可见性 ================= */
console.log('\n[4] 广播');
{
  const b = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  const before = b.env.sent.filter((m) => m.type === 'getState').length;
  b.env.callbacks.message.forEach((fn) => fn({ type: 'jobsUpdate' }));
  await new Promise((r) => setTimeout(r, 30));
  ok('[4] jobsUpdate 触发重新读', b.env.sent.filter((m) => m.type === 'getState').length > before);

  const b2 = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  const n2 = b2.env.sent.filter((m) => m.type === 'getState').length;
  b2.doc.hidden = false;
  b2.doc.dispatch('visibilitychange', { target: b2.doc });
  await new Promise((r) => setTimeout(r, 30));
  ok('[4] 重新可见时校准一次', b2.env.sent.filter((m) => m.type === 'getState').length > n2);

  const b3 = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  const n3 = b3.env.sent.filter((m) => m.type === 'getState').length;
  b3.doc.hidden = true;
  b3.doc.dispatch('visibilitychange', { target: b3.doc });
  await new Promise((r) => setTimeout(r, 30));
  check('[4] 变成隐藏时不校准', b3.env.sent.filter((m) => m.type === 'getState').length, n3);
}

/* ================= [5] 保存设置 ================= */
console.log('\n[5] 保存设置');
{
  const b = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  b.els.tpl.value = 'A-{date}';
  b.els.subfolder.checked = true;
  b.els.conc.value = '4';
  b.els.conc.dispatch('change');
  const saved = b.env.sent.filter((m) => m.type === 'setSettings').pop();
  check('[5] 模板存进去', saved.settings.template, 'A-{date}');
  check('[5] 子目录存进去', saved.settings.subfolder, true);
  check('[5] 并发存数字', saved.settings.concurrency, 4);

  b.els.conc.value = 'abc';
  b.els.conc.dispatch('change');
  const saved2 = b.env.sent.filter((m) => m.type === 'setSettings').pop();
  check('[5] 并发填了非数字时兜底 1', saved2.settings.concurrency, 1);
}

/* ================= [6] 模板 chip ================= */
console.log('\n[6] 模板 chip');
{
  const b = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  b.els.tpl.value = '前缀-';
  b.els.tpl.selectionStart = 3;
  b.doc._chips[1].click();
  check('[6] 插到光标处', b.els.tpl.value, '前缀-{quality}');
  ok('[6] 插完存了一次设置', b.env.sent.some((m) => m.type === 'setSettings'));

  const b2 = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  b2.els.tpl.value = 'abc';
  b2.els.tpl.selectionStart = null;
  b2.doc._chips[0].click();
  check('[6] 没有光标位置时接在末尾', b2.els.tpl.value, 'abc{title}');
}

/* ================= [7] 一次性的待扫描 ================= */
console.log('\n[7] 待扫描');
{
  const b = boot({
    session: { 'm04.pendingScanTabId': 42 },
    reply: (msg) => (msg.type === 'scan' ? { ok: true } : { ok: true, jobs: [], history: [], settings: {} }),
  });
  await new Promise((r) => setTimeout(r, 30));
  ok('[7] 读到之后发了一次扫描', b.env.sent.some((m) => m.type === 'scan' && m.tabId === 42), JSON.stringify(b.env.sent));
  ok('[7] 扫完把标记删掉（刷新不会重扫）', b.env.sessionStore['m04.pendingScanTabId'] === undefined);
  ok('[7] 扫成功给提示', (b.env.toasts || []).some((t) => /已扫描当前页面/.test(t[0])), JSON.stringify(b.env.toasts));

  const b2 = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  ok('[7] 没有标记时不扫描', !b2.env.sent.some((m) => m.type === 'scan'));
}

/* ================= [8] 清空按钮 ================= */
console.log('\n[8] 清空');
{
  const b = boot({ reply: (msg) => (msg.type === 'clearHistory' ? { ok: true } : { ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  const before = b.env.sent.filter((m) => m.type === 'getState').length;
  b.els.clearHistory.click();
  await new Promise((r) => setTimeout(r, 30));
  ok('[8] 确认后清空历史并重新读', b.env.sent.some((m) => m.type === 'clearHistory')
    && b.env.sent.filter((m) => m.type === 'getState').length > before);

  const b2 = boot({ confirm: false, reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  b2.els.clearHistory.click();
  await new Promise((r) => setTimeout(r, 30));
  ok('[8] 取消确认时什么都不发', !b2.env.sent.some((m) => m.type === 'clearHistory'));

  const b3 = boot({ reply: () => ({ ok: true, jobs: [], history: [], settings: {} }) });
  await new Promise((r) => setTimeout(r, 30));
  b3.els.clearFinished.click();
  await new Promise((r) => setTimeout(r, 30));
  ok('[8] 清空已结束不用确认', b3.env.sent.some((m) => m.type === 'clearFinished'));
}

/* ================= [9] 源码守护 ================= */
console.log('\n[9] 源码守护');
{
  const src = read('04/center.js');
  ok('[9] 四个活跃状态写在一处', /\['pending', 'probing', 'streaming', 'saving'\]\.indexOf\(j\.state\) >= 0/.test(src));
  ok('[9] 模板有焦点时不覆盖', /if \(document\.activeElement !== \$\('tpl'\)\) \$\('tpl'\)\.value =/.test(src));
  ok('[9] 可见性变化时校准', /visibilitychange[\s\S]{0,120}if \(!document\.hidden\) load\(\)/.test(src));
  ok('[9] jobsUpdate 触发 load', /msg\.type === 'jobsUpdate'\) load\(\)/.test(src));
  ok('[9] 待扫描标记读完就删', /chrome\.storage\.session\.remove\('m04\.pendingScanTabId'\)/.test(src));
  ok('[9] 清空历史要确认', /confirm\('清空全部下载历史？/.test(src));
}

console.log('\n' + (fails.length ? '✗ 下载中心面板：' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）' : '✓ 下载中心面板全部通过（' + pass + ' 过 / 0 失败）'));
process.exit(fails.length ? 1 : 0);
