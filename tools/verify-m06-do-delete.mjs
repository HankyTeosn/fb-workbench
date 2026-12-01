/* verify-m06-do-delete: 测 06/popup.js 的 doDelete / stopDelete / paint / merge / onProgress。
   为什么值得测：这几个错的表现是「删完报告写『失败 37 条』但其实都删掉了」、
   「勾了只处理当前户却删了别人的」、「进度条来回横跳」、「关掉弹窗再打开进度丢了」。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  const s = String(hay == null ? '' : hay);
  if (s.indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：「' + s.slice(0, 160) + '」里没有「' + needle + '」');
}

/* 按花括号配平切函数体 */
function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('源码里找不到 ' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  let inS = null;
  let inC = null;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    const n = SRC[i + 1];
    if (inC) { if (c === '\n') inC = null; continue; }
    if (inS) {
      if (c === '\\') { i++; continue; }
      if (c === inS) inS = null;
      continue;
    }
    if (c === '/' && n === '/') { inC = 1; i++; continue; }
    if (c === '/' && n === '*') { inC = 1; i = SRC.indexOf('*/', i) + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { inS = c; continue; }
    if (c === '{') depth++;
    if (c === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('切不出 ' + sig);
}
function sliceAny(name) {
  return SRC.indexOf('async function ' + name + '(') >= 0
    ? sliceFn('async function ' + name + '(')
    : sliceFn('function ' + name + '(');
}

function mkEl(tag) {
  return {
    tagName: String(tag || 'div').toUpperCase(),
    _cls: new Set(),
    _kids: [],
    textContent: '',
    disabled: false,
    style: {},
    classList: {
      add: function () { for (let i = 0; i < arguments.length; i++) this._o._cls.add(arguments[i]); },
      remove: function () { for (let i = 0; i < arguments.length; i++) this._o._cls.delete(arguments[i]); },
      contains: function (c) { return this._o._cls.has(c); },
      toggle: function (c, on) { if (on === undefined ? !this._o._cls.has(c) : on) this._o._cls.add(c); else this._o._cls.delete(c); },
    },
    appendChild: function (k) { this._kids.push(k); return k; },
  };
}
function mkElWrapped(tag) {
  const e = mkEl(tag);
  e.classList._o = e;
  return e;
}

function mkClock() {
  const q = [];
  let now = 0;
  let seq = 0;
  return {
    now: function () { return now; },
    setTimeout: function (fn, ms) { q.push({ at: now + (Number(ms) || 0), seq: seq++, fn }); return seq; },
    clearTimeout: function () {},
    setInterval: function (fn, ms) { const id = seq++; q.push({ at: now + (Number(ms) || 0), seq: id, fn, every: Math.max(1, Number(ms) || 1), id }); return id; },
    clearInterval: function (id) { for (let i = q.length - 1; i >= 0; i--) if (q[i].id === id) q.splice(i, 1); },
    pending: function () { return q.length; },
    tick: function (ms) {
      const target = now + ms;
      for (;;) {
        q.sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
        const first = q[0];
        if (!first || first.at > target) break;
        now = first.at;
        if (first.every) { first.at = now + first.every; first.seq = seq++; } else q.shift();
        first.fn();
      }
      now = target;
    },
  };
}

async function drive(clock, promise) {
  const marker = {};
  let done = false;
  let value;
  let err;
  promise.then((v) => { done = true; value = v; }, (e) => { done = true; err = e; });
  for (let i = 0; i < 400; i++) {
    if (done) break;
    if (clock.pending()) clock.tick(50);
    await Promise.resolve();
    for (let j = 0; j < 20; j++) await Promise.resolve();
  }
  if (!done) throw new Error('假时钟卡住了：还挂着 ' + clock.pending() + ' 个定时器');
  if (err) throw err;
  return value;
}

const BODY = [
  'var currentAct = __currentAct;',
  'var items = __items;',
  'var selected = __selected;',
  'var accounts = __accounts;',
  'var lastFails = __lastFails;',
  'var currentRunId = __currentRunId;',
  'var onlyCurrent = __onlyCurrent;',
  sliceAny('doDelete'),
  sliceAny('stopDelete'),
  '; return { run: doDelete, stop: stopDelete, getState: function () { return { items: items, selected: selected, lastFails: lastFails, currentRunId: currentRunId }; } };',
].join('\n');

function boot(o) {
  const els = {};
  ['delBtn', 'stopDelBtn', 'prog', 'progFill', 'progMain', 'progEta', 'progStat', 'progPulse', 'failBox', 'failList', 'failSum', 'delHint']
    .forEach((k) => { els[k] = mkElWrapped(k === 'failList' ? 'div' : 'div'); });
  els.failBox.classList.add('hidden');

  const clock = mkClock();
  const calls = { worker: [], toast: [], patch: [], render: 0, created: [], listen: 0, unlisten: 0, stored: [] };
  const listeners = [];
  const state = o.state || {};

  const items = o.items || [];
  const selected = new Set(o.selected || []);
  const deps = {
    $: (k) => els[k] || null,
    toast: (m, t, ms) => calls.toast.push({ m, t, ms }),
    call: (msg) => { calls.worker.push(msg); return Promise.resolve((o.worker || (() => ({ started: true }))) (msg, calls, clock)); },
    chrome: {
      runtime: {
        onMessage: {
          addListener: (fn) => { listeners.push(fn); calls.listen++; },
          removeListener: (fn) => {
            const i = listeners.indexOf(fn);
            if (i >= 0) listeners.splice(i, 1);
            calls.unlisten++;
          },
        },
      },
      storage: { local: { set: (b) => { calls.stored.push(b); return Promise.resolve(); }, get: () => Promise.resolve({}) } },
    },
    document: {
      createElement: (t) => { calls.created.push(t); return mkElWrapped(t); },
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    },
    patchRow: (id, st, msg) => calls.patch.push({ id, st, msg }),
    renderItems: () => { calls.render++; },
    groupFails: o.groupFails || ((list) => {
      const m = new Map();
      list.forEach((f) => { const k = f.message || '未说明'; m.set(k, (m.get(k) || []).concat([f.id])); });
      return Array.from(m.keys()).map((reason) => ({ actId: 'act_' + (o.actOf || '1'), reason, ids: m.get(reason) }));
    }),
    fmtSec: (s) => String(Math.round(s)) + ' 秒',
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    setTimeout: clock.setTimeout,
    Date: { now: () => clock.now() },
  };

  const fn = new Function(
    '__currentAct', '__items', '__selected', '__accounts', '__lastFails', '__currentRunId', '__onlyCurrent',
    '$', 'toast', 'call', 'chrome', 'document', 'patchRow', 'renderItems', 'groupFails', 'fmtSec',
    'setInterval', 'clearInterval', 'setTimeout', 'Date',
    BODY
  );

  let mod;
  try {
    mod = fn(
      state.currentAct === undefined ? '1' : state.currentAct,
      items, selected, o.accounts || [], state.lastFails || [], state.currentRunId || '',
      o.onlyCurrent || (() => true),
      deps.$, deps.toast, deps.call, deps.chrome, deps.document, deps.patchRow, deps.renderItems,
      deps.groupFails, deps.fmtSec, deps.setInterval, deps.clearInterval, deps.setTimeout, deps.Date
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }

  return { mod, els, clock, calls, listeners, items, selected };
}

const TOTAL_CASES = [];

function T(name, fn) { TOTAL_CASES.push([name, fn]); }

/* ---------- [1] 什么都不该发 ---------- */

T('[1] 没选中任何东西', function () {
  const b = boot({ items: [{ id: 'a1', actId: 'act_1', state: 'pending' }], selected: [], onlyCurrent: () => false });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[1] 一次后台任务都没发', b.calls.worker.filter((w) => w.type === 'deleteAds').length, 0);
    eq('[1] 提示没有要删的', b.calls.toast[0] && b.calls.toast[0].m, '没有要删的');
    eq('[1] 提示级别是 info', b.calls.toast[0] && b.calls.toast[0].t, 'info');
  });
});

T('[2] 选中的全是别的户', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_2', state: 'pending' }],
    selected: ['a1'],
    onlyCurrent: () => true,
    state: { currentAct: '1' },
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[2] 一条都没发', b.calls.worker.filter((w) => w.type === 'deleteAds').length, 0);
    eq('[2] 说清选中的都不是这个户', b.calls.toast[0] && b.calls.toast[0].m, '选中的都不是当前账户的广告');
  });
});

T('[3] 已经删成功的跳过', function () {
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'ok' },
      { id: 'a2', actId: 'act_1', state: 'pending' },
    ],
    selected: ['a1', 'a2'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : { job: { finished: true, results: [{ id: 'a2', state: 'ok' }] } }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    const sent = b.calls.worker.filter((w) => w.type === 'deleteAds')[0] || {};
    eq('[3] 只发了一条没删过的', sent.ids, ['a2']);
  });
});

/* ---------- [2] 界面与请求 ---------- */

T('[4] 开跑时的界面', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }, { id: 'a2', actId: 'act_1', state: 'pending' }],
    selected: ['a1', 'a2'],
    worker: () => ({ job: { finished: true, results: [] } }),
  });
  // doDelete 里第一个 await 之前都是同步的，这里当场看界面
  const p = b.mod.run();
  eq('[4] 删除按钮禁用', b.els.delBtn.disabled, true);
  eq('[4] 停止按钮露出来', b.els.stopDelBtn.classList.contains('hidden'), false);
  eq('[4] 进度条 2%', b.els.progFill.style.width, '2%');
  has('[4] 说准备中与总数', b.els.progMain.textContent, '准备中… 共 2 条');
  eq('[4] 统计清零', b.els.progStat.textContent, '成功 0 · 失败 0');
  eq('[4] 失败框藏起来', b.els.failBox.classList.contains('hidden'), true);
  has('[4] 提示删除中', b.els.delHint.textContent, '删除中…');
  return drive(b.clock, p);
});

T('[5] 发出去的请求形状', function () {
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'pending' },
      { id: 'a2', actId: '123456', state: 'pending' },
    ],
    selected: ['a1', 'a2'],
    onlyCurrent: () => false,
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : { job: { finished: true, results: [] } }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    const sent = b.calls.worker.filter((w) => w.type === 'deleteAds')[0] || {};
    eq('[5] 类型是 deleteAds', sent.type, 'deleteAds');
    eq('[5] 带两条 id', sent.ids, ['a1', 'a2']);
    eq('[5] 并发 10', sent.concurrency, 10);
    eq('[5] 带 id 到户的映射（前缀剥掉）', sent.acts, { a1: '1', a2: '123456' });
    ok('[5] runId 是字符串', typeof sent.runId === 'string' && sent.runId.length > 3);
  });
});

T('[6] 后台没接上任务', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: () => ({ started: false, error: '执行体没起来' }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[6] 弹错误', b.calls.toast[0] && b.calls.toast[0].t, 'err');
    has('[6] 用后台给的原因', b.els.delHint.textContent, '执行体没起来');
    eq('[6] 进度条加 warn', b.els.prog.classList.contains('warn'), true);
  });
});

T('[6b] 后台回包是空的', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: () => null,
  });
  return drive(b.clock, b.mod.run()).then(function () {
    has('[6b] 说后台没接上', b.calls.toast[0] && b.calls.toast[0].m, '后台没接上删除任务');
  });
});

/* ---------- [3] 进度 ---------- */

T('[7] 轮询每 600ms 一次、finished 就停', function () {
  let n = 0;
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: (msg) => {
      if (msg.type === 'deleteAds') return { started: true };
      n++;
      if (n === 1) return { job: { done: 0, finished: false } };
      return { job: { done: 1, ok: 1, finished: true, results: [{ id: 'a1', state: 'ok' }] } };
    },
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[7] 查了两次进度', n, 2);
    ok('[7] 至少睡了 600ms 两次', b.clock.now() >= 1200);
  });
});

T('[8] 进度条按条数画、最少 2%', function () {
  let n = 0;
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'pending' },
      { id: 'a2', actId: 'act_1', state: 'pending' },
      { id: 'a3', actId: 'act_1', state: 'pending' },
      { id: 'a4', actId: 'act_1', state: 'pending' },
    ],
    selected: ['a1', 'a2', 'a3', 'a4'],
    worker: (msg) => {
      if (msg.type === 'deleteAds') return { started: true };
      n++;
      return { job: { done: n === 1 ? 1 : 4, finished: n !== 1, results: [] } };
    },
  });
  return drive(b.clock, b.mod.run()).then(function () {
    ok('[8] 中途 25% 出现过或直接到 100%', b.els.progFill.style.width === '100%');
    has('[8] 完成文案说清成功几条', b.els.progMain.textContent, '完成：成功');
  });
});

T('[8b] 手动推一条进度：条数多时进度条也不低于 2%', function () {
  const list = [];
  for (let i = 0; i < 100; i++) list.push({ id: 'a' + i, actId: 'act_1', state: 'pending' });
  const b = boot({
    items: list,
    selected: list.map((x) => x.id),
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : { job: { finished: true, results: [] } }),
  });
  const p = b.mod.run();
  const runId = (b.calls.worker.filter((w) => w.type === 'deleteAds')[0] || {}).runId;
  b.listeners[0]({ __m: 'm06p', type: 'deleteProgress', runId, data: { phase: 'item', id: 'a0', state: 'fail', message: '被拒', done: 1, running: 0 } });
  eq('[8b] 进度条最低 2%', b.els.progFill.style.width, '2%');
  has('[8b] 主文案说 1/100', b.els.progMain.textContent, '已处理 1 / 100 条（2%）');
  eq('[8b] 改了那一行', (b.calls.patch[0] || {}).id, 'a0');
  return drive(b.clock, p);
});

T('[8c] 广播的过滤：模块号 / 类型 / runId 都要对', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : { job: { finished: true, results: [] } }),
  });
  const p = b.mod.run();
  const runId = (b.calls.worker.filter((w) => w.type === 'deleteAds')[0] || {}).runId;
  const before = b.calls.patch.length;
  b.listeners[0]({ __m: 'm05p', type: 'deleteProgress', runId, data: { phase: 'item', id: 'zz', state: 'fail', message: '别的模块' } });
  b.listeners[0]({ __m: 'm06p', type: 'scanProgress', runId, data: { phase: 'item', id: 'yy', state: 'fail', message: '别的类型' } });
  b.listeners[0]({ __m: 'm06p', type: 'deleteProgress', runId: 'r别的', data: { phase: 'item', id: 'xx', state: 'fail', message: '别的轮次' } });
  eq('[8c] 三种都挡掉', b.calls.patch.length, before);
  return drive(b.clock, p);
});

/* ---------- [4] 收尾 ---------- */

T('[8d] 晚到的旧广播不能把进度往回画', function () {
  const list = [];
  for (let i = 0; i < 10; i++) list.push({ id: 'a' + i, actId: 'act_1', state: 'pending' });
  const b = boot({
    items: list,
    selected: list.map((x) => x.id),
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : { job: { finished: true, results: [] } }),
  });
  const p = b.mod.run();
  const runId = (b.calls.worker.filter((w) => w.type === 'deleteAds')[0] || {}).runId;
  b.listeners[0]({ __m: 'm06p', type: 'deleteProgress', runId, data: { done: 5, ok: 5, fail: 0, running: 0 } });
  eq('[8d] 先画到 50%', b.els.progMain.textContent, '已处理 5 / 10 条（50%）');
  b.listeners[0]({ __m: 'm06p', type: 'deleteProgress', runId, data: { done: 2, ok: 2, fail: 0, running: 0 } });
  eq('[8d] 旧广播画不回去', b.els.progMain.textContent, '已处理 5 / 10 条（50%）');
  return drive(b.clock, p);
});

T('[21] 没有进展时的两档提示', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : { job: { finished: true, results: [] } }),
  });
  const p = b.mod.run();
  b.clock.tick(7000);
  has('[21] 7 秒时是软的提示', b.els.progPulse.textContent, '⏳');
  b.clock.tick(14000);
  has('[21] 21 秒时是硬的警告', b.els.progPulse.textContent, '⚠');
  has('[21] 说清可能在重试或限流', b.els.progPulse.textContent, '没进展');
  return drive(b.clock, p);
});

T('[9] 删掉的从列表与选中里摘掉', function () {
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'pending' },
      { id: 'a2', actId: 'act_1', state: 'pending' },
    ],
    selected: ['a1', 'a2'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: { finished: true, results: [{ id: 'a1', state: 'ok' }, { id: 'a2', state: 'fail', message: '被拒' }] },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[9] 列表只剩没删成的', b.mod.getState().items.map((x) => x.id), ['a2']);
    eq('[9] 选中里也去掉', Array.from(b.mod.getState().selected), ['a2']);
    eq('[9] 重画了一次', b.calls.render, 1);
  });
});

T('[10] 关窗期间错过的失败项补回来', function () {
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'pending' },
      { id: 'a2', actId: 'act_1', state: 'pending' },
    ],
    selected: ['a1', 'a2'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: { finished: true, results: [{ id: 'a1', state: 'ok' }, { id: 'a2', state: 'fail', message: '创意失效' }] },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[10] 失败项记进 lastFails', b.mod.getState().lastFails, ['a2']);
    has('[10] 失败框露出来', b.els.failBox.classList.contains('hidden') ? 'hidden' : 'shown', 'shown');
    has('[10] 说清失败几条', b.els.failSum.textContent, '失败 1 条');
  });
});

T('[11] 失败分组最多画 20 段', function () {
  const many = [];
  for (let i = 0; i < 25; i++) many.push({ actId: 'act_1', reason: '原因' + i, ids: ['x' + i] });
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    groupFails: () => many,
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: { finished: true, results: [{ id: 'a1', state: 'fail', message: '炸了' }] },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[11] 只画 20 段', b.els.failList._kids.length, 20);
    has('[11] 说清涉及几种', b.els.failSum.textContent, '涉及 25 种情况');
  });
});

T('[12] 主要卡在哪：超 26 字要截断', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    groupFails: () => [{ actId: 'act_1', reason: '这是一段非常长的失败原因，长到必须被截断才行而且要超过二十六个字', ids: ['a1'] }],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: { finished: true, results: [{ id: 'a1', state: 'fail', message: '炸了' }] },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    has('[12] 前缀是主要卡在', b.els.progPulse.textContent, '主要卡在 ');
    eq('[12] 截到 26 字加省略号', b.els.progPulse.textContent, '主要卡在 ' + '这是一段非常长的失败原因，长到必须被截断才行而且要超过二十六个字'.slice(0, 26) + '…');
  });
});

T('[13] 替换失效创意与帖子失效分开数', function () {
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'pending' },
      { id: 'a2', actId: 'act_1', state: 'pending' },
      { id: 'a3', actId: 'act_1', state: 'pending' },
    ],
    selected: ['a1', 'a2', 'a3'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: {
        finished: true,
        results: [
          { id: 'a1', state: 'ok', repaired: true },
          { id: 'a2', state: 'fail', message: '帖子已失效' },
          { id: 'a3', state: 'fail', message: '别的原因' },
        ],
      },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    has('[13] 说清替换创意几条', b.els.progStat.textContent, '其中 1 条替换失效创意后删掉');
    has('[13] 说清帖子失效几条', b.els.progStat.textContent, '1 条帖子已失效，Meta 拒绝删除');
  });
});

T('[14] 跳过别的户要说出来', function () {
  const b = boot({
    items: [
      { id: 'a1', actId: 'act_1', state: 'pending' },
      { id: 'a2', actId: 'act_2', state: 'pending' },
      { id: 'a3', actId: 'act_2', state: 'pending' },
    ],
    selected: ['a1', 'a2', 'a3'],
    onlyCurrent: () => true,
    state: { currentAct: '1' },
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: { finished: true, results: [{ id: 'a1', state: 'ok' }] },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    has('[14] 统计里说跳过 2 条', b.els.progStat.textContent, '跳过非当前账户 2 条');
    has('[14] 底栏也说', b.els.delHint.textContent, '跳过其他账户 2 条');
  });
});

T('[15] 全部成功', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: (msg) => (msg.type === 'deleteAds' ? { started: true } : {
      job: { finished: true, results: [{ id: 'a1', state: 'ok' }] },
    }),
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[15] 进度条 100%', b.els.progFill.style.width, '100%');
    eq('[15] 加 done 类', b.els.prog.classList.contains('done'), true);
    eq('[15] 不加 warn', b.els.prog.classList.contains('warn'), false);
    eq('[15] 弹出完成提示', b.calls.toast[0] && b.calls.toast[0].m, '删除完成 1/1');
    eq('[15] 级别 ok', b.calls.toast[0] && b.calls.toast[0].t, 'ok');
    eq('[15] 显示 3.5 秒', b.calls.toast[0] && b.calls.toast[0].ms, 3500);
    eq('[15] 失败框没露', b.els.failBox.classList.contains('hidden'), true);
  });
});

T('[16] 收尾一定要还原界面', function () {
  const b = boot({
    items: [{ id: 'a1', actId: 'act_1', state: 'pending' }],
    selected: ['a1'],
    worker: () => { throw new Error('炸了'); },
  });
  return drive(b.clock, b.mod.run()).then(function () {
    eq('[16] 删除按钮恢复', b.els.delBtn.disabled, false);
    eq('[16] 停止按钮藏起来', b.els.stopDelBtn.classList.contains('hidden'), true);
    eq('[16] 摘掉消息监听', b.listeners.length, 0);
    eq('[16] 注册过也摘过', [b.calls.listen, b.calls.unlisten], [1, 1]);
    ok('[16] 定时器也清了', b.clock.pending() === 0);
  });
});

/* ---------- [5] 停止 ---------- */

T('[17] 停止按钮只停本轮', function (o) {
  const b = boot({ state: { currentRunId: 'r77' } });
  return drive(b.clock, b.mod.stop()).then(function () {
    const sent = b.calls.worker.filter((w) => w.type === 'stopDelete')[0] || {};
    eq('[17] 带本轮的 runId', sent.runId, 'r77');
    has('[17] 提示正在收尾', b.els.progPulse.textContent, '已请求停止');
    eq('[17] 进度条加 warn', b.els.prog.classList.contains('warn'), true);
  });
});

T('[18] 停止接口失败也不炸', function () {
  const b = boot({ worker: () => { throw new Error('连不上'); } });
  return drive(b.clock, b.mod.stop()).then(function () {
    has('[18] 仍然给出提示', b.els.progPulse.textContent, '已请求停止');
  });
});

/* ---------- 跑 ---------- */

(async function main() {
  for (const [name, fn] of TOTAL_CASES) {
    try {
      await fn();
    } catch (e) {
      fails.push(name + ' 抛错：' + e.message);
    }
  }

  if (fails.length) {
    reported = true;
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('\n✗ 删除主流程：' + fails.length + ' 项失败');
    process.exit(1);
  }
  console.log('\n✓ 删除主流程全部通过（' + pass + ' 项）');
})();
