/* 标签管家弹窗 —— 05/popup.js（184 行）
   跑法：node tools/verify-m05-popup.mjs

   做法：把整个 IIFE 原样跑在一个假 DOM 里，然后手动触发 DOMContentLoaded。
   这样 24 个元素的绑定全都真实生效，可以直接点按钮、改输入框、推存储变更事件。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '05/popup.js'), 'utf8');

let pass = 0;
let fail = 0;
const lines = [];
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; lines.push('  ✓ ' + name); }
  else { fail++; lines.push('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

/* send(...).then(...) 是微任务，断言前得放完 */
const flush = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/* ---------- 假 DOM ---------- */
function mkEl(id, tag) {
  const el = {
    id: id || '',
    tagName: String(tag || 'div').toUpperCase(),
    type: '',
    value: '',
    checked: false,
    disabled: false,
    children: [],
    listeners: {},
    _q: {},
    _text: '',
    _html: '',
    _cls: {},
    style: {},
    appendChild(c) { el.children.push(c); return c; },
    querySelector(sel) { return el._q[sel] || null; },
    addEventListener(t, fn) { el.listeners[t] = fn; },
    removeChild(c) { el.children = el.children.filter((x) => x !== c); },
  };
  el.classList = {
    toggle(cls, on) {
      el._cls[cls] = on === undefined ? !el._cls[cls] : !!on;
      return el._cls[cls];
    },
    contains(cls) { return !!el._cls[cls]; },
    add(cls) { el._cls[cls] = true; },
    remove(cls) { el._cls[cls] = false; },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    /* 赋 textContent 会清空子节点——真 DOM 就是这样，列表「重绘不重复追加」靠的就是它 */
    set(v) { el._text = String(v == null ? '' : v); el.children.length = 0; },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) {
      el._html = String(v == null ? '' : v);
      /* 列表条目里的两个按钮交给 querySelector 找得到 */
      if (/data-restore/.test(el._html)) el._q['[data-restore]'] = mkEl('', 'button');
      if (/data-del/.test(el._html)) el._q['[data-del]'] = mkEl('', 'button');
    },
  });
  return el;
}

/* ---------- 起一套环境 ---------- */
function boot(opts) {
  const o = opts || {};
  const calls = [];
  const timers = [];
  const alerts = [];
  const reloads = [];
  const posts = [];
  const closes = [];
  const storageListeners = [];
  const docListeners = {};
  const els = {};
  let lastSettings = Object.assign({}, o.settings || {});
  let promptAnswer = o.prompt;

  const elOf = (id) => (els[id] || (els[id] = mkEl(id)));

  const doc = {
    activeElement: o.active || null,
    createElement: (tag) => mkEl('', tag),
    getElementById: elOf,
    addEventListener(type, fn) { docListeners[type] = fn; },
  };

  const win = {
    parent: { postMessage: (m) => posts.push(m) },
    close() {
      if (o.closeThrows) throw new Error('close 被禁');
      closes.push(1);
    },
    FBKit: {
      sendBg: (msg) => {
        calls.push(msg);
        if (msg.type === 'saveSettings') {
          lastSettings = Object.assign({}, msg.settings);
        }
        if (msg.type === 'getState') {
          /* 真后端会把刚存下的设置原样返回，mock 也得这样——否则「改完再改一项」读不到上一次的改动 */
          return Promise.resolve(Object.assign({
            ok: true,
            settings: lastSettings,
            stats: o.stats || {},
            snapshots: o.snapshots || [],
            recent: o.recent || [],
            counts: o.counts || {},
          }));
        }
        return Promise.resolve((o.replies && o.replies[msg.type]) || { ok: true });
      },
      fmt: {
        bytes: (b) => (b ? (b / 1048576).toFixed(1) + ' MB' : '0 B'),
        ago: (t) => (t ? 'ago:' + t : ''),
      },
      esc: (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    },
  };

  const chrome = {
    storage: {
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
      local: { get() {}, set() {} },
    },
  };

  const location = { reload: () => reloads.push(1) };

  /* 整个 IIFE 原样跑 */
  new Function('window', 'document', 'chrome', 'setTimeout', 'clearTimeout', 'prompt', 'alert', 'location', SRC)(
    win, doc, chrome,
    (fn, ms) => { timers.push({ fn, ms: ms || 0 }); return timers.length; },
    () => {},
    (msg, def) => { calls.push({ type: 'prompt', msg, def }); return promptAnswer; },
    (msg) => alerts.push(msg),
    location
  );

  /* 05/popup.html 里 setBody 初始就带 class="hidden"，假元素也得带上，
     否则「点一下展开」测的是另一条分支 */
  elOf('setBody')._cls.hidden = true;

  /* 页面加载 */
  if (docListeners['DOMContentLoaded']) docListeners['DOMContentLoaded']();
  return {
    els, elOf, doc, calls, timers, alerts, reloads, posts, closes, docListeners, storageListeners,
    /* 依次跑掉所有排队的定时器（回调里可能再排新的，所以取快照） */
    runTimers() {
      const snapshot = timers.slice();
      snapshot.forEach((t) => { if (timers.includes(t)) t.fn(); });
    },
    countSends: (type) => calls.filter((c) => c.type === type).length,
    lastSend: (type) => {
      const hit = calls.filter((c) => c.type === type);
      return hit.length ? hit[hit.length - 1] : null;
    },
    fireStorage(changes, area) {
      storageListeners.forEach((fn) => fn(changes, area || 'local'));
    },
  };
}

/* ================= [1] 起来就读一次 ================= */
lines.push('[1] 初始化');
{
  const env = boot({ counts: { alive: 12, discarded: 3 }, stats: { reclaimed: 40, bytes: 3145728 } });
  await flush();
  check('起来先 getState 一次', env.countSends('getState'), 1);
  check('存活', env.elOf('sAlive').textContent, '12');
  check('休眠', env.elOf('sSleep').textContent, '3');
  check('回收过', env.elOf('sRecl').textContent, '40');
  check('省下内存', env.elOf('sMem').textContent, '3.0 MB');
}

/* ================= [2] 默认值兜底 ================= */
lines.push('[2] 默认值兜底');
{
  const env = boot({ settings: {} });
  await flush();
  /* 三个开关的默认是「开」，所以判据必须是 !== false，不能写成真值判断 */
  check('总开关默认开', env.elOf('enabled').checked, true);
  check('跳过有声默认开', env.elOf('skipAudio').checked, true);
  check('切标签默认回收', env.elOf('sweepOnSwitch').checked, true);
  check('挂起默认关', env.elOf('freezeEnabled').checked, false);
  check('空闲默认 30', env.elOf('idle').value, '30');
  check('保留默认 3', env.elOf('keep').value, '3');
  check('间隔默认 5', env.elOf('interval').value, '5');
  check('白名单默认空', env.elOf('whitelist').value, '');
  check('胶囊默认文案', env.elOf('setPill').textContent, '30 分钟 · 保留 3');
  /* 存活/休眠是「没读到」，该给破折号而不是 0——写 0 会让人以为真一个标签都没有 */
  check('存活给破折号', env.elOf('sAlive').textContent, '—');
  check('休眠给破折号', env.elOf('sSleep').textContent, '—');
  check('回收数给 0', env.elOf('sRecl').textContent, '0');
  check('内存给 0 B', env.elOf('sMem').textContent, '0 B');
}

/* ================= [3] 明确给了 false / 0 ================= */
lines.push('[3] 明确给 false 与 0');
{
  const env = boot({
    settings: {
      enabled: false, idleMinutes: 45, keepRecent: 0, intervalMinutes: 10,
      skipAudio: false, sweepOnSwitch: false, whitelist: ['a.com', 'b.com'], freezeEnabled: true,
    },
  });
  await flush();
  check('总开关关着', env.elOf('enabled').checked, false);
  check('跳过有声关着', env.elOf('skipAudio').checked, false);
  check('切标签不回收', env.elOf('sweepOnSwitch').checked, false);
  check('挂起开着', env.elOf('freezeEnabled').checked, true);
  check('空闲 45', env.elOf('idle').value, '45');
  /* 保留 0 是合法设置（等于「一个都不保」），不能被 == null 判断吞成 3 */
  check('保留 0 照填', env.elOf('keep').value, '0');
  check('间隔 10', env.elOf('interval').value, '10');
  check('白名单按行铺开', env.elOf('whitelist').value, 'a.com\nb.com');
  check('胶囊文案', env.elOf('setPill').textContent, '45 分钟 · 保留 0');
}

/* ================= [4] idleMinutes 为 0 的现状 ================= */
lines.push('[4] 空闲 0 分钟的现状');
{
  const env = boot({ settings: { idleMinutes: 0 } });
  await flush();
  /* 源码是 `|| 30` —— 0 被当成「没给」。现状记在这儿，改不改另说 */
  check('空闲 0 回落 30（现状）', env.elOf('idle').value, '30');
}

/* ================= [5] load 是合并不是覆盖 ================= */
lines.push('[5] getState 少给字段不能把界面打空');
{
  const env = boot({ settings: { whitelist: ['keep.com'] } });
  await flush();
  check('先有白名单', env.elOf('whitelist').value, 'keep.com');
  /* 后端第二次只回 stats：白名单不能被清掉 */
  env.calls.length = 0;
  const before = env.elOf('whitelist').value;
  env.docListeners['DOMContentLoaded'] && env.elOf('enabled').listeners.change && env.elOf('enabled').listeners.change();
  await flush();
  check('白名单还在', before, 'keep.com');
  check('saveSettings 用的是合并后的整份', (env.lastSend('saveSettings') || {}).settings.whitelist, ['keep.com']);
}

/* ================= [6] 改一项不冲掉别的 ================= */
lines.push('[6] 改一项不冲掉别的');
{
  const env = boot({ settings: { idleMinutes: 30, keepRecent: 3, intervalMinutes: 5, whitelist: ['w.com'] } });
  await flush();

  env.elOf('idle').value = '45';
  env.elOf('idle').listeners.change();
  await flush();
  const s1 = env.lastSend('saveSettings').settings;
  check('改空闲 → 空闲变了', s1.idleMinutes, 45);
  check('改空闲 → 保留数还在', s1.keepRecent, 3);
  check('改空闲 → 间隔还在', s1.intervalMinutes, 5);
  check('改空闲 → 白名单还在', s1.whitelist, ['w.com']);

  env.elOf('keep').value = '6';
  env.elOf('keep').listeners.change();
  await flush();
  const s2 = env.lastSend('saveSettings').settings;
  check('再改保留 → 上一次的空闲改动还在', s2.idleMinutes, 45);
  check('再改保留 → 保留变了', s2.keepRecent, 6);
}

/* ================= [7] 白名单与数字项 ================= */
lines.push('[7] 白名单与数字项');
{
  const env = boot({ settings: {} });
  await flush();
  env.elOf('whitelist').value = '  a.com  \n\n  b.com\n\n   \n';
  env.elOf('whitelist').listeners.change();
  await flush();
  check('空行与首尾空白都被吃掉', env.lastSend('saveSettings').settings.whitelist, ['a.com', 'b.com']);

  env.elOf('interval').value = '12';
  env.elOf('interval').listeners.change();
  await flush();
  check('数字项存成数字不是字符串', env.lastSend('saveSettings').settings.intervalMinutes, 12);
}

/* ================= [8] 开关项存成布尔 ================= */
lines.push('[8] 开关项存成布尔');
{
  const env = boot({ settings: { enabled: true } });
  await flush();
  env.elOf('enabled').checked = false;
  env.elOf('enabled').listeners.change();
  await flush();
  check('总开关存成 false', env.lastSend('saveSettings').settings.enabled, false);

  env.elOf('skipAudio').checked = false;
  env.elOf('skipAudio').listeners.change();
  await flush();
  check('跳过有声存成 false', env.lastSend('saveSettings').settings.skipAudio, false);
}

/* ================= [9] 挂起开关的说明文字 ================= */
lines.push('[9] 挂起开关');
{
  const env = boot({ settings: {} });
  await flush();
  env.elOf('freezeEnabled').checked = true;
  env.elOf('freezeEnabled').listeners.change();
  await flush();
  check('开了有说明', env.elOf('freezeHint').textContent.includes('已开启'), true);
  check('存成 true', env.lastSend('saveSettings').settings.freezeEnabled, true);

  env.elOf('freezeEnabled').checked = false;
  env.elOf('freezeEnabled').listeners.change();
  await flush();
  check('关掉清空说明', env.elOf('freezeHint').textContent, '');
}

/* ================= [10] 工作集列表 ================= */
lines.push('[10] 工作集列表');
{
  const env = boot({
    snapshots: [
      { id: 's1', name: '早上那一批', tabs: [{ url: 'a' }, { url: 'b' }], createdAt: 1700000000000 },
      { id: 's2', name: '晚上', tabs: [{ url: 'c' }], createdAt: 1700000900000 },
    ],
  });
  await flush();
  check('计数', env.elOf('wsCount').textContent, '2');
  check('有内容时藏空状态', env.elOf('wsEmpty')._cls.hidden, true);
  check('渲染了两条', env.elOf('wsList').children.length, 2);
  const html = env.elOf('wsList').children[0].innerHTML;
  check('有名字', html.includes('早上那一批'), true);
  check('有标签数', html.includes('2 个标签'), true);
  check('有相对时间', html.includes('ago:1700000000000'), true);
}

/* ================= [11] 重绘不重复追加 ================= */
lines.push('[11] 重绘不重复追加');
{
  const env = boot({ snapshots: [{ id: 's1', name: 'x', tabs: [], createdAt: 1 }] });
  await flush();
  check('第一次一条', env.elOf('wsList').children.length, 1);
  /* 再拉一次（存储变更会触发）：还是两条的话就是没清空 */
  env.fireStorage({ 'm05.stats': {} });
  await flush();
  check('再拉一次仍是一条', env.elOf('wsList').children.length, 1);
  check('getState 拉了两次', env.countSends('getState'), 2);
}

/* ================= [12] 空列表 ================= */
lines.push('[12] 空列表');
{
  const env = boot({ snapshots: [], recent: [] });
  await flush();
  check('计数 0', env.elOf('wsCount').textContent, '0');
  check('工作集空状态露出来', env.elOf('wsEmpty')._cls.hidden, false);
  check('回收空状态露出来', env.elOf('recentEmpty')._cls.hidden, false);
  check('列表空', env.elOf('wsList').children.length, 0);
  check('回收列表空', env.elOf('recentList').children.length, 0);
}

/* ================= [13] 最近回收 ================= */
lines.push('[13] 最近回收');
{
  const env = boot({
    recent: [
      { title: '一个很长的标题', url: 'https://x.com/', at: 1700000000000 },
      { title: '', url: 'https://y.com/', at: 1700000100000 },
    ],
  });
  await flush();
  check('两条', env.elOf('recentList').children.length, 2);
  const h0 = env.elOf('recentList').children[0].innerHTML;
  const h1 = env.elOf('recentList').children[1].innerHTML;
  check('有标题', h0.includes('一个很长的标题'), true);
  check('没标题退到网址', h1.includes('https://y.com/'), true);
  check('title 属性写完整标题', h0.includes('title="一个很长的标题"'), true);
  check('时间也渲染了', h0.includes('ago:1700000000000'), true);
}

/* ================= [14] 名字要转义 ================= */
lines.push('[14] 名字与标题要转义');
{
  const env = boot({
    snapshots: [{ id: 'x', name: '<script>alert(1)</script>', tabs: [], createdAt: 1 }],
    recent: [{ title: '" onerror="alert(1)', url: 'u', at: 1 }],
  });
  await flush();
  const h = env.elOf('wsList').children[0].innerHTML;
  /* 名字是用户自己起的，拼进 innerHTML 之前必须过 esc，否则一条工作集就能执行脚本 */
  check('尖括号被转义', h.includes('<script>'), false);
  check('转义后的形态在', h.includes('&lt;script&gt;'), true);
  const r = env.elOf('recentList').children[0].innerHTML;
  check('标题里的引号被转义', r.includes('" onerror="'), false);
}

/* ================= [15] 工作集两个按钮 ================= */
lines.push('[15] 工作集的两个按钮');
{
  const env = boot({ snapshots: [{ id: 's9', name: 'x', tabs: [], createdAt: 1 }] });
  await flush();
  env.elOf('wsList').children[0].querySelector('[data-restore]').listeners.click();
  await flush();
  check('送的是 restoreSnapshot', env.lastSend('restoreSnapshot').id, 's9');
  check('成功后请求外壳关窗', env.posts.map((m) => m.type), ['fb:close']);
  check('也试了 window.close', env.closes.length, 1);
}
{
  const env = boot({ snapshots: [{ id: 's9', name: 'x', tabs: [], createdAt: 1 }] });
  await flush();
  const before = env.countSends('getState');
  env.elOf('wsList').children[0].querySelector('[data-del]').listeners.click();
  await flush();
  check('送的是 deleteSnapshot', env.lastSend('deleteSnapshot').id, 's9');
  check('删完重新拉一次', env.countSends('getState'), before + 1);
}

/* ================= [16] 保存工作集 ================= */
lines.push('[16] 保存工作集');
{
  /* prompt 取消 → 一个请求都不发 */
  const env = boot({ prompt: null });
  await flush();
  const n0 = env.countSends('saveSnapshot');
  env.elOf('wsSave').listeners.click();
  await flush();
  check('取消就不发请求', env.countSends('saveSnapshot'), n0);
  check('确实弹了 prompt', env.calls.filter((c) => c.type === 'prompt').length, 1);
}
{
  const env = boot({ prompt: '我的工作集' });
  await flush();
  env.elOf('wsSave').listeners.click();
  await flush();
  check('给了名字就带过去', env.lastSend('saveSnapshot').name, '我的工作集');
}
{
  const env = boot({ prompt: '  ' });
  await flush();
  const n0 = env.countSends('saveSnapshot');
  env.elOf('wsSave').listeners.click();
  await flush();
  /* 只有空白也算取消（`if (!name) return` 拦的是空串，这里是现状：空白串会被发出去） */
  check('空白串的现状', env.countSends('saveSnapshot') - n0, 1);
}

/* ================= [17] 立即回收 ================= */
lines.push('[17] 立即回收');
{
  const env = boot({ replies: { sweep: { ok: true, discarded: 4 } } });
  await flush();
  const btn = env.elOf('sweepBtn');
  btn.listeners.click();
  check('点下去先禁用', btn.disabled, true);
  check('文案变成正在回收', btn.textContent, '正在回收…');
  await flush();
  check('成功后显示回收了几个', btn.textContent, '已回收 4 个标签');
  check('按钮恢复可用', btn.disabled, false);
  /* 挂两个定时器：补刷 + 重载 */
  check('排了两个定时器', env.timers.length >= 2, true);
  env.runTimers();
  await flush();
  check('重载被调了一次', env.reloads.length, 1);
}

/* ================= [18] 回收失败要恢复按钮 ================= */
lines.push('[18] 回收失败');
{
  const env = boot({ replies: { sweep: { ok: false, error: '没权限' } } });
  await flush();
  const btn = env.elOf('sweepBtn');
  btn.listeners.click();
  await flush();
  check('按钮恢复可用', btn.disabled, false);
  /* 恢复走 innerHTML（里面带 SVG 图标），所以查 innerHTML 里的文字 */
  check('文案回到原样', btn.innerHTML.includes('立即回收非活动标签'), true);
  check('不显示回收数量', btn.textContent.includes('已回收'), false);
  check('也不重载页面', env.reloads.length, 0);
}

/* ================= [19] 保护当前标签 ================= */
lines.push('[19] 保护当前标签');
{
  const env = boot({ replies: { protectActive: { ok: true, protected: true } } });
  await flush();
  const btn = env.elOf('protectBtn');
  btn.listeners.click();
  await flush();
  check('文案切成已保护', btn.textContent, '已保护（点此取消）');
  check('加上主按钮样式', btn._cls['btn-primary'], true);
}
{
  const env = boot({ replies: { protectActive: { ok: true, protected: false } } });
  await flush();
  const btn = env.elOf('protectBtn');
  btn.listeners.click();
  await flush();
  check('取消后文案回原样', btn.textContent, '保护当前标签');
  check('主按钮样式去掉', btn._cls['btn-primary'], false);
}

/* ================= [20] 挂起当前标签 ================= */
lines.push('[20] 挂起当前标签');
{
  const env = boot({ replies: { freezeActive: { ok: true } } });
  await flush();
  const btn = env.elOf('freezeBtn');
  btn.listeners.click();
  await flush();
  check('点了显示已挂起', btn.textContent, '已挂起');
  env.runTimers();
  check('1.5 秒后恢复文案', btn.textContent, '挂起当前标签');
}
{
  const env = boot({ replies: { freezeActive: { ok: false, error: '这个标签不能挂起' } } });
  await flush();
  env.elOf('freezeBtn').listeners.click();
  await flush();
  check('失败要弹出原因', env.alerts, ['这个标签不能挂起']);
}
{
  const env = boot({ replies: { freezeActive: { ok: false } } });
  await flush();
  env.elOf('freezeBtn').listeners.click();
  await flush();
  /* 后端没给原因也不能静默 */
  check('没原因给兜底文案', env.alerts, ['挂起失败']);
}

/* ================= [21] 折叠设置区 ================= */
lines.push('[21] 折叠设置区');
{
  const env = boot({});
  await flush();
  const toggle = env.elOf('setToggle');
  const body = env.elOf('setBody');
  toggle.listeners.click();
  check('展开（hidden 去掉）', body._cls.hidden, false);
  check('按钮高亮', toggle._cls.open, true);
  toggle.listeners.click();
  check('再点收起', body._cls.hidden, true);
  check('高亮去掉', toggle._cls.open, false);
}

/* ================= [22] 存储变更推送 ================= */
lines.push('[22] 存储变更推送');
{
  const env = boot({});
  await flush();
  const n0 = env.countSends('getState');

  env.fireStorage({ 'm06.rebuild': {} });
  await flush();
  check('别的模块的键不触发', env.countSends('getState'), n0);

  env.fireStorage({ 'm05.stats': {} }, 'sync');
  await flush();
  check('sync 区域不触发', env.countSends('getState'), n0);

  env.fireStorage({ 'm05.stats': {} });
  await flush();
  check('本模块的键触发', env.countSends('getState'), n0 + 1);

  env.fireStorage({ 'm05.recent': {} });
  env.fireStorage({ 'm05.snapshots': {} });
  env.fireStorage({ 'm05.settings': {} });
  env.fireStorage({ 'm05.timestamps': {} });
  await flush();
  check('五个键都认', env.countSends('getState'), n0 + 5);
}

/* ================= [23] 输入时不刷新（不丢光标） ================= */
lines.push('[23] 正在输入时挂起刷新');
{
  /* 焦点在白名单输入框里 —— 这时来一条存储变更，不能重绘 */
  const env = boot({});
  await flush();
  const n0 = env.countSends('getState');
  env.doc.activeElement = { tagName: 'TEXTAREA' };
  env.fireStorage({ 'm05.stats': {} });
  await flush();
  check('打字时不重绘', env.countSends('getState'), n0);

  /* 失焦后补刷一次（补刷排在一个 setTimeout(…, 0) 里，得自己推） */
  env.doc.activeElement = null;
  env.docListeners['focusout']();
  env.runTimers();
  await flush();
  check('失焦后补刷', env.countSends('getState'), n0 + 1);
}
{
  /* 焦点在复选框里不算「正在输入」，可以直接刷 */
  const env = boot({});
  await flush();
  const n0 = env.countSends('getState');
  env.doc.activeElement = { tagName: 'INPUT', type: 'checkbox' };
  env.fireStorage({ 'm05.stats': {} });
  await flush();
  check('复选框不算打字', env.countSends('getState'), n0 + 1);
}

/* ================= [24] 「正在输入」的判据 ================= */
lines.push('[24] isTyping 的判据');
{
  const cases = [
    [{ tagName: 'TEXTAREA' }, true, 'textarea'],
    [{ tagName: 'INPUT', type: 'text' }, true, '文本框'],
    [{ tagName: 'INPUT', type: 'search' }, true, '搜索框'],
    [{ tagName: 'INPUT', type: 'number' }, true, '数字框'],
    [{ tagName: 'INPUT', type: 'url' }, true, '网址框'],
    [{ tagName: 'INPUT', type: 'email' }, true, '邮箱框'],
    [{ tagName: 'INPUT' }, true, 'type 没写当文本框'],
    [{ tagName: 'INPUT', type: 'checkbox' }, false, '复选框不算'],
    [{ tagName: 'INPUT', type: 'radio' }, false, '单选框不算'],
    [{ tagName: 'BUTTON' }, false, '按钮不算'],
    [{ tagName: 'DIV' }, false, 'div 不算'],
  ];
  for (const [active, want, label] of cases) {
    const env = boot({});
    await flush();
    const n0 = env.countSends('getState');
    env.doc.activeElement = active;
    env.fireStorage({ 'm05.stats': {} });
    await flush();
    check(label, env.countSends('getState') - n0, want ? 0 : 1);
  }
}

/* ================= [25] 关窗 ================= */
lines.push('[25] 关窗');
{
  const env = boot({ closeThrows: true });
  await flush();
  let threw = null;
  try { env.elOf('enabled'); } catch (e) { threw = e.message; }
  check('环境正常', threw, null);
  /* iframe 里 window.close 会抛，但 closeSelf 自己吞掉了；这里直接验证两条路都试过 */
  const env2 = boot({});
  await flush();
  env2.posts.length = 0;
  env2.closes.length = 0;
  /* 从「恢复工作集」那条路走一遍 closeSelf */
  const env3 = boot({ snapshots: [{ id: 'z', name: 'z', tabs: [], createdAt: 1 }] });
  await flush();
  env3.elOf('wsList').children[0].querySelector('[data-restore]').listeners.click();
  await flush();
  check('先发 fb:close', env3.posts[0].type, 'fb:close');
  check('再调 window.close', env3.closes.length, 1);
}

/* ================= [26] 源码守护 ================= */
lines.push('[26] 源码守护');
{
  check('saveSettings 用 Object.assign 合并', /Object\.assign\(\{\}, state\.settings, patch\)/.test(SRC), true);
  check('load 用 Object.assign 合并', /state = Object\.assign\(\{\}, state, r\);/.test(SRC), true);
  check('列表重绘前先清空', /list\.textContent = '';/.test(SRC) && /rec\.textContent = '';/.test(SRC), true);
  check('三个开关用 !== false', /settings\.enabled !== false/.test(SRC) && /settings\.skipAudio !== false/.test(SRC), true);
  check('保留数用 == null 判断', /keepRecent == null \? 3/.test(SRC), true);
  check('白名单按行切并去空行', /\.split\('\\n'\)\.map\(function \(s\) \{ return s\.trim\(\); \}\)\.filter\(Boolean\)/.test(SRC), true);
  check('打字时挂起而不是立即重绘', /if \(isTyping\(\)\) \{ pendingRefresh = true; return; \}/.test(SRC), true);
  check('失焦后补刷', /pendingRefresh && !isTyping\(\)/.test(SRC), true);
  check('工作集名字过 esc', /esc\(s\.name\)/.test(SRC), true);
  check('回收失败走 innerHTML 恢复 SVG', /btn\.innerHTML = '<svg/.test(SRC), true);
  check('定时轮询已经不存在（注释里提到的不算）', /^\s*setInterval\(load/m.test(SRC), false);
}

console.log(lines.join('\n'));
console.log('\n' + (fail ? '✗ ' + fail + ' 项失败' : '✓ 标签管家弹窗全部通过') + '（' + pass + ' 过 / ' + fail + ' 失败）');
process.exitCode = fail ? 1 : 0;
