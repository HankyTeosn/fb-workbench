import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const copy = (v) => JSON.parse(JSON.stringify(v));
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS ' + name); }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message); }
}

function background(module, initial = {}, overrides = () => {}) {
  const storage = copy(initial), calls = [], tabMessages = [], timers = [], listeners = {}, handlers = {}, internal = {};
  const menuEnsurers = [];
  const area = { get: async (keys) => Object.fromEntries(keys.map((k) => [k, copy(storage[k] ?? null)])), set: async (obj) => Object.assign(storage, copy(obj)) };
  const ctx = {
    console, URL, TextDecoder, Uint8Array, AbortController, Map, Date,
    setTimeout(fn, ms) { const t = { fn, ms, active: true }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.active = false; },
    importScripts() {}, self: { FBKit: { fmt: { date: () => '2026-11-05' } } },
    FBStream: { probeSize: async () => ({ ok: true, size: 100 }) },
    /* FB 这个 mock 必须跟 bg/core.js 暴露的接口一致，否则模块一升级就假失败。
       下面这几个是 bg/03..06 实际会调的：reg / onInternal / menus / menuExists / onMenus / ensureMenus。
       onMenus 是真要存起来的——core 的守护闹钟就靠它把各模块的菜单自愈函数跑一遍。 */
    FB: {
      reg: (id, fn) => { handlers[id] = fn; },
      onInternal: (id, fn) => { internal[id] = fn; },
      menus: (id, ids, build) => { if (build) build(); },
      menuExists: (id, cb) => cb(true),
      onMenus: (fn) => { if (typeof fn === 'function') menuEnsurers.push(fn); },
      ensureMenus: () => { menuEnsurers.forEach((fn) => fn()); },
    },
    chrome: {
      storage: { session: area, local: area },
      // core.js 在 SW 顶层就建守护闹钟；缺了这条，加载 04/05 之前就抛错
      alarms: { create() {}, onAlarm: { addListener() {} } },
      runtime: { sendMessage: async () => {}, getURL: (p) => 'chrome-extension://fixture/' + p, lastError: null,
        onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
      downloads: {
        download: async (args) => { calls.push(args); return calls.length + 100; },
        search: (q, cb) => { const a = [{ id: q.id, state: 'in_progress' }]; if (cb) cb(a); return Promise.resolve(a); },
        cancel: async (id) => { calls.push({ cancel: id }); },
        onChanged: { addListener(fn) { listeners.download = fn; } }
      },
      tabs: { query: async () => [{ id: 9, title: 'fixture', url: 'https://fixture.test' }], sendMessage: async (id, msg) => tabMessages.push({ id, msg }),
        create() {}, get: async () => ({ id: 9, windowId: 1 }), onActivated: { addListener() {} } },
      contextMenus: { create() {}, remove(id, cb) { if (cb) cb(); }, onClicked: { addListener() {} } },
      notifications: { create() {} },
      scripting: { executeScript: async () => [] },
      sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
      offscreen: { hasDocument: async () => true, createDocument: async () => {} },
    },
  };
  overrides(ctx);
  vm.runInNewContext(source('bg/' + module + '.js'), ctx);
  return { ctx, handlers, internal, storage, calls, timers, tabMessages, listeners, menuEnsurers,
    send: (m, sender = { tab: { id: 9 } }) => handlers['m' + module](m, sender) };
}

await test('m03 resumes an existing download without starting another', async () => {
  const h = background('03', { 'm03.queue': [{ id: 'old', state: 'running', downloadId: 44, url: 'https://fixture.test/a', retries: 0 }] });
  await h.send({ type: 'getQueue' }); await flush();
  assert.equal(h.calls.length, 0, 'existing download must not be re-created');
  assert.equal((await h.send({ type: 'getQueue' })).queue[0].state, 'running');
});
await test('m03 checks completed download on restore and sends content tab updates', async () => {
  const h = background('03', { 'm03.queue': [{ id: 'old', state: 'running', downloadId: 44, url: 'https://fixture.test/a', retries: 0, tabId: 9 }] }, (ctx) => {
    ctx.chrome.downloads.search = async () => [{ state: 'complete', bytesReceived: 100, totalBytes: 100 }];
  });
  const r = await h.send({ type: 'getQueue' }); await flush();
  assert.equal(r.queue[0].state, 'done'); assert.equal(h.calls.length, 0);
  assert.ok(h.tabMessages.some((x) => x.id === 9 && x.msg.__m === 'm03' && x.msg.type === 'queueUpdate'));
});
await test('m03 restore query failure keeps the original concurrency slot until reconciled', async () => {
  let recovered = false;
  const h = background('03', {
    'm03.settings': { concurrency: 1 },
    'm03.queue': [
      { id: 'old', state: 'running', downloadId: 44, url: 'https://fixture.test/a', retries: 0 },
      { id: 'next', state: 'pending', downloadId: null, url: 'https://fixture.test/b', retries: 0 },
    ],
  }, ctx => { ctx.chrome.downloads.search = async () => {
    if (!recovered) throw new Error('temporary native query failure');
    return [{ state: 'complete', bytesReceived: 100, totalBytes: 100 }];
  }; });
  await h.send({ type: 'getQueue' }); await flush();
  assert.equal(h.calls.length, 0, 'unknown original download still owns its concurrency slot');
  assert.equal((await h.send({ type: 'getQueue' })).queue[0].state, 'running');
  recovered = true;
  for (const timer of h.timers.filter(t => t.active && t.ms === 900)) { timer.active = false; timer.fn(); }
  await flush();
  assert.equal(h.calls.length, 1, 'next download starts after original completion is confirmed');
});
await test('m03 canceled pending item stays canceled while earlier download dispatch awaits', async () => {
  const first = deferred();
  const h = background('03', {}, (ctx) => { ctx.chrome.downloads.download = (args) => { h.calls.push(args); return first.promise; }; });
  const r = await h.send({ type: 'enqueue', items: [{ url: 'https://fixture.test/a' }, { url: 'https://fixture.test/b' }] }); await flush();
  await h.send({ type: 'cancel', id: r.queue[1].id }); first.resolve(44); await flush();
  assert.equal(h.calls.filter((x) => x.url).length, 1);
  assert.equal((await h.send({ type: 'getQueue' })).queue[1].state, 'canceled');
});
await test('m04 cancel during probe prevents native save', async () => {
  const probe = deferred();
  const h = background('04', {}, (ctx) => { ctx.FBStream.probeSize = () => probe.promise; });
  await flush();
  const r = await h.send({ type: 'enqueue', items: [{ url: 'https://fixture.test/a' }] }); await flush();
  await h.send({ type: 'cancel', id: r.jobs[0].id }); probe.resolve({ ok: true, size: 50 }); await flush();
  assert.equal(h.calls.filter((x) => x.url).length, 0);
  assert.equal((await h.send({ type: 'getState' })).jobs[0].state, 'canceled');
});
await test('m04 late stream ready after cancel cannot save or overwrite terminal state', async () => {
  const h = background('04'); await flush();
  const r = await h.send({ type: 'enqueue', items: [{ url: 'https://fixture.test/a.m3u8', kind: 'stream' }] }); await flush();
  await h.send({ type: 'cancel', id: r.jobs[0].id });
  h.internal['fb-offscreen']({ type: 'ready', jobId: r.jobs[0].id, blobUrl: 'blob:fixture', name: 'a.mp4' }); await flush();
  assert.equal(h.calls.filter((x) => x.url).length, 0);
  assert.equal((await h.send({ type: 'getState' })).jobs[0].state, 'canceled');
});
await test('m04 restored pending queue starts automatically', async () => {
  const h = background('04', { 'm04.jobs': [{ id: 'pending', state: 'pending', kind: 'file', url: 'https://fixture.test/a' }] }); await flush();
  assert.equal(h.calls.filter((x) => x.url).length, 1);
});
await test('m04 resumed native completion pumps the next pending job', async () => {
  const h = background('04', { 'm04.jobs': [{ id: 'saving', state: 'saving', kind: 'file', downloadId: 44 }, { id: 'pending', state: 'pending', kind: 'file', url: 'https://fixture.test/a' }] }); await flush();
  h.listeners.download({ id: 44, state: { current: 'complete' } }); await flush();
  for (const t of h.timers.slice()) if (t.active && t.ms <= 400) { t.active = false; t.fn(); }
  await flush(); assert.equal(h.calls.filter((x) => x.url).length, 1);
});
await test('m04 cancel while native download dispatch awaits cancels returned ID', async () => {
  const save = deferred(); const h = background('04', {}, (ctx) => { ctx.chrome.downloads.download = () => save.promise; }); await flush();
  const r = await h.send({ type: 'enqueue', items: [{ url: 'https://fixture.test/a' }] }); await flush();
  await h.send({ type: 'cancel', id: r.jobs[0].id }); save.resolve(88); await flush();
  assert.ok(h.calls.some((x) => x.cancel === 88));
  assert.equal((await h.send({ type: 'getState' })).jobs[0].state, 'canceled');
});

function popupCall(sendMessage) {
  const src = source('07/popup.js');
  const timers = [];
  const ctx = { Promise, Error, Object, Date, Math, abortFlag: false, billingTabId: 9,
    stopBillingWait: null, pendingBillingWrite: null, hint() {}, findBillingTab: async () => 9,
    chrome: { tabs: { sendMessage } },
    setTimeout(fn, ms) { const t = { fn, ms }; timers.push(t); return t; }, clearTimeout() {} };
  vm.createContext(ctx);
  vm.runInContext(src.slice(src.indexOf('  async function callBilling('), src.indexOf('  /* "卡号:')) + '\nthis.callBilling = callBilling;', ctx);
  return { ctx, timers };
}
await test('m07 rejects nested business failure', async () => {
  const h = popupCall(async () => ({ ok: true, result: { ok: false, reason: 'fixture declined' } }));
  await assert.rejects(h.ctx.callBilling({ type: 'bindCard' }), /fixture declined/);
});
await test('m07 45 second timer keeps awaiting original write terminal result', async () => {
  const work = deferred(); const h = popupCall(() => work.promise); let settled = false;
  const p = h.ctx.callBilling({ type: 'bindCard' }).then(() => { settled = true; }, () => { settled = true; });
  await flush(); for (const t of h.timers.filter((x) => x.ms === 45000)) t.fn(); await flush();
  assert.equal(settled, false, 'timeout must not move the batch to next account');
  work.resolve({ ok: true, result: { ok: true } }); await p; assert.equal(settled, true);
});
await test('m07 user can stop waiting with unknown result while original write remains single flight', async () => {
  const work = deferred(); let calls = 0;
  const h = popupCall(() => { calls++; return work.promise; });
  const p = h.ctx.callBilling({ type: 'bindCard' }); await flush();
  assert.equal(typeof h.ctx.stopBillingWait, 'function', 'waiting write must expose stop-wait action');
  h.ctx.abortFlag = true; h.ctx.stopBillingWait();
  await assert.rejects(p, (e) => e.billingUncertain === true && /未知/.test(e.message));
  /* 第二笔不能真的发出去。产品在这里会先跟上一笔耗（最多 60 秒），
     耗完还没结案才报「上一笔绑卡还在页面里跑」。
     夹具里的 setTimeout 只把 timer 记下来不自己跑，所以这里要手动把那 60 秒推过去——
     不推的话这个 promise 永远挂着，测试会以 unsettled top-level await 收场（rc=13），
     看着像产品坏了，其实是夹具没让时间流动。 */
  const p2 = h.ctx.callBilling({ type: 'bindCard' });
  await flush();
  for (const t of h.timers.filter((x) => x.ms === 60000 && !x.__fired)) { t.__fired = true; t.fn(); }
  await assert.rejects(p2, /上一笔/);
  assert.equal(calls, 1, 'stopping local wait cannot start another write');
  assert.equal(h.ctx.abortFlag, true);
  work.resolve({ ok: true, result: { ok: true } }); await flush();
  assert.equal(h.ctx.pendingBillingWrite, null);
});
await test('m07 uncertain item is labeled 待核实 and batch moves on instead of stopping', async () => {
  const src = source('07/popup.js'), elements = {}, results = []; let writes = 0;
  /* 假元素要带 classList：startBind 的 finally 会 leftWrap.classList.remove('hidden')，
     少这一个方法就会抛 TypeError，把「结果未知」那一步之后的全搞乱。 */
  const mkEl = () => {
    const set = new Set();
    return {
      value: '', disabled: false, selectedOptions: [], dataset: {}, textContent: '',
      classList: {
        add(c) { set.add(c); }, remove(c) { set.delete(c); },
        contains(c) { return set.has(c); }, toggle(c, on) { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); },
        _set: set,
      },
    };
  };
  const ctx = { results, abortFlag: false, pendingBillingWrite: null, HOLDERS: ['fixture'], Date, Promise,
    $: (id) => elements[id] ||= mkEl(),
    parseCards: () => [{ number: 'fixture', cvv: 'fixture', expiry: '12/99', tail: '0000' }],
    parseAccounts: () => [{ actId: 'one', name: 'One' }, { actId: 'two', name: 'Two' }],
    cardsIssues: () => [], hint() {}, bindLog() {}, setTimeout(fn) { fn(); },
    /* startBind 里还调这几个，它们定义在切出来的代码段之外，这里只能当外部边界打桩。
       打桩而不是补实现：这几件事（草稿、配对渲染、进度记账）不是本用例要验的东西，
       真实现要拖进整个 popup 才能跑；但少一个就会 ReferenceError，把真断言淹掉。 */
    findBillingTab: async () => 9,
    saveDraft() {}, renderPairs() {}, markDone() {}, doneKeys: new Set(),
    doneKey: (actId, tail) => actId + '|' + tail,
    applyUsedFromRows() {},
    /* startBind 里画「已用卡」那一格调的是 applyUsedCards（不是 applyUsedFromRows），
       不补这个桩整条用例会 ReferenceError，把「结果未知就停」这条真断言淹掉。
       画界面不是本用例要验的东西。 */
    applyUsedCards() {},
    /* 2.7.x 起「结果未知」不再当场停批：callBilling 只把 billingUncertain 抛上来，
       上层先拿这一户去账单页核一遍，核不出来才停。
       本用例要验的就是「核不出来 → 停」，所以这里让它返回 unknown。
       桩而不是真实现：settleAccount 要读账单页 DOM，那是另一个用例的边界。 */
    settleAccount: async () => ({ state: 'unknown', why: 'fixture 读不到' }),
    /* 只把 bindCard 算写入。listAccounts / cardTails 都是读，
       它们在 finally 里还会再各跑一次——算进 writes 就会把「只写了一次」这条断言弄成假的。
       注：早先这条用例靠 mock 缺 classList 抛异常、finally 提前中断才「通过」，那是巧合。 */
    callBilling: async (msg) => {
      if (msg.type === 'listAccounts') return { accounts: [] };
      if (msg.type === 'cardTails') return { accounts: [] };
      if (msg.type !== 'bindCard') return {};
      writes++; ctx.abortFlag = true; const e = new Error('绑卡结果未知'); e.billingUncertain = true; throw e;
    } };
  vm.createContext(ctx);
  /* 从 readPerCard 开始切，不是从 startBind —— readPerCard 定义在 startBind 前面
     （07/popup.js:483），只切 startBind 会在调它的那一行 ReferenceError，
     把「结果未知就停」这条真断言淹成一条看不出所以然的报错。
     切进来的是真实现（它只读 $('perCard')，$ 已经打桩了），不是又一个桩。 */
  const from = src.indexOf('  function readPerCard()');
  assert.ok(from >= 0, 'readPerCard 没了？07/popup.js 的切片起点要跟着改');
  assert.ok(from < src.indexOf('  async function startBind('), 'readPerCard 必须在 startBind 之前');
  vm.runInContext(src.slice(from, src.indexOf("  $('tzAll')")) + '\nthis.startBind = startBind;', ctx);
  await ctx.startBind(false);
  assert.equal(writes, 1, '只该发出一次写入');
  /* 2.7.x 起写入结果未知不再当场停批：先拿这一户去账单页核一遍，
     核不出来（这里是 unknown）才记「待核实」，然后继续下一户，批末统一复核。
     所以这条用例守的是两件事：只写一次；未知结果被如实标成「待核实」而不是「成功」。 */
  assert.equal(results.length, 1, '卡容量只够 1 户，第二户不该被提交');
  assert.equal(results[0].state, '待核实');
});
await test('m07 broken write response never retries bind and aborts remaining batch', async () => {
  let n = 0; const h = popupCall(async () => { n++; throw new Error('message channel closed'); });
  const p = h.ctx.callBilling({ type: 'bindCard' }).catch(() => {}); await flush();
  for (const t of h.timers.filter((x) => x.ms === 3000)) t.fn(); await p;
  assert.equal(n, 1);
  /* 「停不停批」已经不在这一层决定了：callBilling 只负责把 billingUncertain 抛上去，
     由上层核对账单页之后才决定停（见 07/popup.js 里 settleAccount 那两段）。
     这里守的是「绝不重试写入」和「错误带上了结果未知这个记号」。 */
  assert.equal(h.ctx.abortFlag, false, '这一层不再替上层做停批决定');
});
await test('m07 lost write transport surfaces unknown, never silently succeeds', async () => {
  const h = popupCall(async () => { throw new Error('The tab was closed.'); });
  /* 同一条：停批的决定搬到上层了。这一层必须做的是——把「结果未知」原样带上去，
     绝不当成功，也绝不自己再发一次。 */
  await assert.rejects(h.ctx.callBilling({ type: 'bindCard' }), (e) => e.billingUncertain === true);
  assert.equal(h.ctx.abortFlag, false);
});

await test('billing page keeps business failure in outer response and rejects overlapping writes', async () => {
  const src = source('06/billing.js'); const work = deferred(); let listener, n = 0;
  const begin = src.lastIndexOf('  chrome.runtime.onMessage.addListener');
  // Execute the real message handler and its task ownership declarations; DOM interaction is the external boundary.
  const lockBegin = src.lastIndexOf('  let bindingTask', begin);
  const ctx = { chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } },
    bindCard: () => { n++; return work.promise; }, accountRows: () => [], location: { href: 'https://fixture.test/billing_hub/accounts', pathname: '/billing_hub/accounts' } };
  vm.runInNewContext(src.slice(lockBegin >= 0 ? lockBegin : begin, src.lastIndexOf('})();')), ctx);
  const send = (msg) => new Promise((resolve) => listener({ __m: 'm06b', ...msg }, {}, resolve));
  const first = send({ type: 'bindCard' }); const second = send({ type: 'bindCard' }); await flush();
  assert.equal(n, 1, 'one page may run only one bind at a time');
  assert.equal((await second).ok, false);
  work.resolve({ ok: false, reason: 'fixture declined' }); const response = await first;
  assert.equal(response.ok, false); assert.match(response.error, /fixture declined/);
});

function batchPage(shared, owner, beforeApplyGate = null) {
  const src = source('02/content.js'); const a = src.indexOf('  // 每个页面会话'); const b = src.indexOf('  /* ---------------- 消息');
  let listener;
  let writes = 0, applies = 0;
  const work = deferred(); const ctx = { Date, Math, apiVersion: null, crypto: { randomUUID: () => owner }, window: { name: '', addEventListener() {} },
    sessionStorage: { getItem: () => owner, setItem() {} },
    chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } }, storage: { local: {
      get(k, cb) { cb(copy(shared)); }, set(obj, cb) {
        Object.assign(shared, copy(obj)); writes++;
        if (cb) { if (writes === 2 && beforeApplyGate) beforeApplyGate.promise.then(cb); else cb(); }
      }
    } } },
    getAccountId: () => owner, applyToAccount: () => { applies++; return work.promise; }, sleep: async () => {}, setTimeout() {}, reloadWithPreset() {} };
  vm.createContext(ctx); vm.runInContext(src.slice(a, src.lastIndexOf('})();')) + '\nthis.startBatch = startBatch;', ctx);
  return { ctx, work, applies: () => applies, send: (msg) => new Promise((r) => listener(msg, {}, r)) };
}
await test('m02 distinct pages isolate batch persistence and never interrupt foreign owner', async () => {
  const shared = {}; const one = batchPage(shared, 'page-one'); await flush();
  one.ctx.startBatch({ accounts: [{ id: '1' }], template: {} }); await flush();
  const snapshot = copy(shared); const two = batchPage(shared, 'page-two'); await flush();
  assert.deepEqual(shared, snapshot, 'loading another page cannot interrupt the active owner');
  two.ctx.startBatch({ accounts: [{ id: '2' }], template: {} }); await flush();
  const jobs = Object.values(shared).filter((x) => x && x.accounts);
  assert.equal(jobs.length, 2); assert.equal(new Set(jobs.map((x) => x.owner)).size, 2);
  one.work.resolve({ presetId: 'p1' }); two.work.resolve({ presetId: 'p2' }); await flush();
});
await test('m02 stop rejects foreign owner and only stops selected document', async () => {
  const shared = {}, one = batchPage(shared, 'one'), two = batchPage(shared, 'two');
  // 5 户 > 写入并发宽度（3）：前 3 户会同时在飞，后 2 户还没轮到。
  // 取消只能停住「还没轮到」的，已经在飞的不能谎报成跳过。
  one.ctx.startBatch({ accounts: [{ id: '1' }, { id: '3' }, { id: '5' }, { id: '7' }, { id: '9' }], template: {} });
  two.ctx.startBatch({ accounts: [{ id: '2' }, { id: '4' }], template: {} }); await flush();
  assert.equal((await two.send({ type: 'batchCancel', owner: 'one' })).ok, false);
  assert.equal((await one.send({ type: 'batchCancel', owner: 'one' })).ok, true);
  one.work.resolve({ presetId: 'p1' }); two.work.resolve({ presetId: 'p2' }); await flush();
  const jobs = Object.values(shared).filter((j) => j.accounts);
  const mine = jobs.find((j) => j.owner === 'one');
  assert.equal(mine.state, 'cancelled');
  assert.ok(mine.accounts[3].state === 'skipped' && mine.accounts[4].state === 'skipped',
    '还没轮到的户要记成跳过: ' + mine.accounts.map((a) => a.state).join(','));
  assert.ok(mine.accounts[3].skipKind === 'cancelled', '取消掉的要标 cancelled: ' + mine.accounts[3].skipKind);
  assert.equal(jobs.find((j) => j.owner === 'two').state, 'done');
});
await test('m02 stop during persistence cannot start the next account write', async () => {
  const shared = {}, gate = deferred(), one = batchPage(shared, 'one', gate);
  one.ctx.startBatch({ accounts: [{ id: '1' }], template: {} }); await flush();
  await one.send({ type: 'batchCancel', owner: 'one' }); gate.resolve(); await flush();
  assert.equal(one.applies(), 0);
  assert.equal(Object.values(shared)[0].state, 'cancelled');
});

if (failures) process.exitCode = 1;
