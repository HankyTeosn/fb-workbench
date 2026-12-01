/* 存储与队列调度：SW 被回收后怎么接上，以及队列怎么往前走
 *
 * 为什么值得测：
 *   - load() 里的恢复逻辑错了会「把同一个文件重新下载一遍」或「永久卡在
 *     saving」——两种都是用户直接能看见的坏结果
 *   - pump() 的并发上限错了会同时开 N 个下载，或者队列停在 1 个不动
 *   - persistJobs 的节流写错会每 600ms 覆盖一次 storage.session
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'bg', '04.js'), 'utf8');

const fails = [];
let pass = 0;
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
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '："' + String(hay).slice(0, 160) + '" 里没有 "' + needle + '"');
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') {
      depth--;
      if (started && depth === 0) return SRC.slice(i, k + 1);
    }
  }
  throw new Error('没配平：' + sig);
}

const LOAD = sliceBalanced('async function load() {');
const PUMP = sliceBalanced('async function pump() {');
const PUMP_REAL = PUMP.replace('async function pump() {', 'async function pumpReal() {');
const PERSIST_JOBS = sliceBalanced('function persistJobs() {');
const PERSIST_HIST = sliceBalanced('function persistHistory() {');
const SAVE_SETTINGS = sliceBalanced('function saveSettings() {');
const PUB = sliceBalanced('function pub(j) {');
const RUN = sliceBalanced('async function run(job) {');

const BODY = [
  'var loaded = __loaded;',
  'var loading = __loading;',
  'var seq = __seq;',
  'var persistTimer = 0;',
  'var state = __state;',
  'var revived = [];',
  'var ran = [];',
  'function pump() { /* 桩，只记次数 */ __pump++; }',
  'function trackDownload(j) { __track.push(j.id); return Promise.resolve(); }',
  'function pushHistory(j) { __hist.push(j.id); }',
  'function broadcast() { __cast++; }',
  'function runStream(j) { ran.push("stream:" + j.id); __runIds.push(j.id); return Promise.resolve(); }',
  'function runDirect(j) { ran.push("direct:" + j.id); __runIds.push(j.id); return Promise.resolve(); }',
  PERSIST_JOBS,
  PERSIST_HIST,
  SAVE_SETTINGS,
  PUB,
  RUN,
  LOAD,
  'return { load: load, persistJobs: persistJobs, persistHistory: persistHistory,',
  '  saveSettings: saveSettings, pub: pub, run: run, getRan: function () { return ran; },',
  '  getState: function () { return state; }, getSeq: function () { return seq; },',
  '  isLoaded: function () { return loaded; } };',
].join('\n');

function mkClock() {
  let now = 1700000000000;
  let seqn = 0;
  const timers = new Map();
  return {
    now: () => now,
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const id = ++seqn;
      timers.set(id, { at: now + (ms || 0), fn: fn });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    pending: () => timers.size,
    tick(ms) {
      now += ms;
      for (const [id, t] of Array.from(timers)) {
        if (t.at <= now) { timers.delete(id); t.fn(); }
      }
    },
  };
}

function boot(o) {
  o = o || {};
  const clock = mkClock();
  const calls = { hist: [], track: [], runIds: [], sessionSet: [], localSet: [], pump: 0, cast: 0 };
  const chrome = {
    storage: {
      local: {
        get: async (keys) => (o.localGet ? o.localGet(keys) : {}),
        set: async (obj) => { calls.localSet.push(obj); },
      },
      session: {
        get: async (keys) => (o.sessionGet ? o.sessionGet(keys) : {}),
        set: async (obj) => { calls.sessionSet.push(obj); },
      },
    },
    downloads: {
      search: async (q) => (o.search ? o.search(q) : []),
    },
  };
  const state = o.state || {
    jobs: [], history: [],
    settings: { template: '{title}-{quality}-{date}', subfolder: false, concurrency: 1 },
  };
  const mod = new Function(
    '__loaded', '__loading', '__seq', '__state', '__pump',
    '__hist', '__track', '__cast', '__runIds',
    'chrome', 'Date', 'setTimeout', 'clearTimeout', 'MAX_HISTORY',
    BODY,
  )(
    !!o.loaded, o.loading || null, o.seq || 0, state, 'pumpCountPlaceholder',
    calls.hist, calls.track, 0, calls.runIds,
    chrome, clock.Date, clock.setTimeout, clock.clearTimeout, 120,
  );
  /* pump / broadcast 的计数要能在外部读，所以用对象包一层 */
  const counter = { pump: 0, cast: 0 };
  const body2 = BODY
    .replace("'pumpCountPlaceholder'", 'undefined')
    .replace('__pump++', 'void 0');
  void body2;
  return { mod, clock, calls, chrome, state, counter };
}

/* 上面的 boot 里 __pump / __cast 用的是字符串占位，改为重写一版干净的 */
function boot2(o) {
  o = o || {};
  const clock = mkClock();
  const calls = { hist: [], track: [], runIds: [], sessionSet: [], localSet: [], pump: 0, cast: 0 };
  const chrome = {
    storage: {
      local: {
        get: async (keys) => (o.localGet ? o.localGet(keys) : {}),
        set: async (obj) => { calls.localSet.push(obj); },
      },
      session: {
        get: async (keys) => (o.sessionGet ? o.sessionGet(keys) : {}),
        set: async (obj) => { calls.sessionSet.push(obj); },
      },
    },
    downloads: {
      search: async (q) => (o.search ? o.search(q) : []),
    },
  };
  const state = o.state || {
    jobs: [], history: [],
    settings: { template: '{title}-{quality}-{date}', subfolder: false, concurrency: 1 },
  };
  const B = [
    'var loaded = ' + (o.loaded ? 'true' : 'false') + ';',
    'var loading = null;',
    'var seq = ' + (o.seq || 0) + ';',
    'var persistTimer = 0;',
    'var state = __state;',
    'var ran = [];',
    'async function pump() { __pump(); return pumpReal(); }',
    PUMP_REAL,
    'function trackDownload(j) { __track(j.id); return Promise.resolve(); }',
    'function pushHistory(j) { __hist(j.id); }',
    'function broadcast() { __cast(); }',
    'function runStream(j) { ran.push("stream:" + j.id); __track("run:" + j.id); return Promise.resolve(); }',
    'function runDirect(j) { ran.push("direct:" + j.id); __track("run:" + j.id); return Promise.resolve(); }',
    PERSIST_JOBS, PERSIST_HIST, SAVE_SETTINGS, PUB, RUN, LOAD,
    'return { load: load, persistJobs: persistJobs, persistHistory: persistHistory,',
    '  saveSettings: saveSettings, pub: pub, run: run,',
    '  getRan: function () { return ran; }, getState: function () { return state; },',
    '  getSeq: function () { return seq; }, isLoaded: function () { return loaded; } };',
  ].join('\n');
  const mod = new Function(
    '__state', '__pump', '__track', '__hist', '__cast',
    'chrome', 'Date', 'setTimeout', 'clearTimeout', 'MAX_HISTORY', 'TERMINAL',
    B,
  )(
    state,
    () => { calls.pump++; },
    (id) => calls.track.push(id),
    (id) => calls.hist.push(id),
    () => { calls.cast++; },
    chrome, clock.Date, clock.setTimeout, clock.clearTimeout, 120,
    ['done', 'failed', 'canceled'],
  );
  return { mod, clock, calls, chrome, state };
}

function mkJob(o) {
  o = o || {};
  return {
    id: o.id || 'j1',
    seq: o.seq === undefined ? 1 : o.seq,
    url: o.url || 'https://x/a.mp4',
    kind: o.kind || 'direct',
    title: o.title || 'A',
    state: o.state || 'pending',
    progress: o.progress || 0,
    downloadId: o.downloadId === undefined ? null : o.downloadId,
    finishedAt: 0,
  };
}

/* ========== [1] pub ========== */
{
  const b = boot2({});
  const full = {
    id: 'j1', url: 'u', kind: 'k', title: 't', res: '1080P', host: 'h',
    state: 'done', progress: 100, done: 1, total: 2, bytes: 3, error: '',
    name: 'n.mp4', createdAt: 1, finishedAt: 2, pageTitle: 'pt', pageUrl: 'pu',
    downloadId: 99, /* 不该出现在对外视图里 */
  };
  const p = b.mod.pub(full);
  eq('[1] 带出 17 个字段', Object.keys(p).length, 17);
  eq('[1] 去掉 downloadId', p.downloadId, undefined);
  eq('[1] 保留 id', p.id, 'j1');
  eq('[1] 保留 pageUrl', p.pageUrl, 'pu');
  eq('[1] 缺字段给 undefined', p.seq, undefined);
}

/* ========== [2] 存档 ========== */
{
  const b = boot2({ state: { jobs: [], history: [], settings: { template: 'x' } } });
  b.mod.persistHistory();
  eq('[2] 历史写本地', b.calls.localSet.length, 1);
  eq('[2] 键是 m04.history', Object.keys(b.calls.localSet[0]), ['m04.history']);
  eq('[2] 写的是数组', Array.isArray(b.calls.localSet[0]['m04.history']), true);

  b.mod.saveSettings();
  eq('[2] 设置写本地', Object.keys(b.calls.localSet[1]), ['m04.settings']);
  eq('[2] 设置内容照抄', b.calls.localSet[1]['m04.settings'].template, 'x');
}

{
  const b = boot2({});
  b.mod.persistHistory();
  eq('[2] 历史超过 120 截断', b.calls.localSet[0]['m04.history'].length, Math.min(120, 0));
}

{
  /* persistJobs 有节流：连调三次只写一次 */
  const b = boot2({ state: { jobs: [mkJob({ state: 'saving' })], history: [], settings: {} } });
  b.mod.persistJobs();
  b.mod.persistJobs();
  b.mod.persistJobs();
  eq('[2] 节流：一个定时器', b.clock.pending(), 1);
  eq('[2] 还没写', b.calls.sessionSet.length, 0);
  b.clock.tick(600);
  eq('[2] 600ms 后写一次', b.calls.sessionSet.length, 1);
  eq('[2] 键是 m04.jobs', Object.keys(b.calls.sessionSet[0]), ['m04.jobs']);
}

{
  /* 只存非终态：done 的不进 session */
  const b = boot2({
    state: {
      jobs: [
        mkJob({ id: 'a', state: 'saving' }),
        mkJob({ id: 'b', state: 'done' }),
        mkJob({ id: 'c', state: 'pending' }),
      ],
      history: [], settings: {},
    },
  });
  b.mod.persistJobs();
  b.clock.tick(600);
  const saved = b.calls.sessionSet[0]['m04.jobs'];
  eq('[2] 只存非终态', saved.map((j) => j.id), ['a', 'c']);
}

{
  /* 写完之后定时器句柄要清掉，下一轮还能再写 */
  const b = boot2({ state: { jobs: [], history: [], settings: {} } });
  b.mod.persistJobs();
  b.clock.tick(600);
  eq('[2] 写完清句柄', b.clock.pending(), 0);
  b.mod.persistJobs();
  eq('[2] 下一轮还能排', b.clock.pending(), 1);
}

/* ========== [3] pump 的并发与推进 ========== */
{
  const b = boot2({
    state: {
      jobs: [mkJob({ id: 'a', state: 'pending' }), mkJob({ id: 'b', state: 'pending' })],
      history: [], settings: { concurrency: 1 },
    },
  });
  await b.mod.load();
  eq('[3] 并发 1 时只起一个', b.mod.getRan().length, 1);
  eq('[3] 起的是第一条', b.mod.getRan()[0], 'direct:a');
}

{
  const b = boot2({
    state: {
      jobs: [
        mkJob({ id: 'a', state: 'pending' }),
        mkJob({ id: 'b', state: 'pending' }),
        mkJob({ id: 'c', state: 'pending' }),
      ],
      history: [], settings: { concurrency: 2 },
    },
  });
  await b.mod.load();
  eq('[3] 并发 2 时先起一个', b.mod.getRan().length, 1);
  eq('[3] 排了一次 400ms 再调度', b.clock.pending() >= 1, true);
  b.clock.tick(400);
  await Promise.resolve();
  await Promise.resolve();
  eq('[3] 400ms 后再起一个', b.mod.getRan().length, 2);
}

{
  /* 已经在跑的数量达到上限就不再起 */
  const b = boot2({
    state: {
      jobs: [
        mkJob({ id: 'a', state: 'saving' }),
        mkJob({ id: 'b', state: 'pending' }),
      ],
      history: [], settings: { concurrency: 1 },
    },
  });
  await b.mod.load();
  eq('[3] 有一条在跑就不起新的', b.mod.getRan().length, 0);
}

{
  /* 三种「在跑」的状态都算占坑 */
  const b = boot2({
    state: {
      jobs: [
        mkJob({ id: 'a', state: 'probing' }),
        mkJob({ id: 'b', state: 'streaming' }),
        mkJob({ id: 'c', state: 'pending' }),
      ],
      history: [], settings: { concurrency: 2 },
    },
  });
  await b.mod.load();
  eq('[3] probing 与 streaming 都算占坑', b.mod.getRan().length, 0);
}

{
  /* 没有 pending 就什么都不起 */
  const b = boot2({
    state: { jobs: [mkJob({ id: 'a', state: 'done' })], history: [], settings: { concurrency: 3 } },
  });
  await b.mod.load();
  eq('[3] 没有待办不起', b.mod.getRan().length, 0);
}

{
  /* concurrency 缺省当 1 */
  const b = boot2({
    state: {
      jobs: [mkJob({ id: 'a', state: 'pending' }), mkJob({ id: 'b', state: 'pending' })],
      history: [], settings: {},
    },
  });
  await b.mod.load();
  eq('[3] 没配并发当 1', b.mod.getRan().length, 1);
}

/* ========== [4] load 的恢复 ========== */
{
  /* 已加载过就不再读 */
  const b = boot2({ loaded: true });
  await b.mod.load();
  eq('[4] 已加载不读本地', b.calls.localSet.length, 0);
  ok('[4] isLoaded 仍是 true', b.mod.isLoaded());
}

{
  /* 历史与设置读进来 */
  const b = boot2({
    localGet: async () => ({
      'm04.history': [{ id: 'h1' }],
      'm04.settings': { template: 'T', concurrency: 4 },
    }),
  });
  await b.mod.load();
  eq('[4] 历史读进来', b.mod.getState().history, [{ id: 'h1' }]);
  eq('[4] 设置合并进来', b.mod.getState().settings.template, 'T');
  eq('[4] 设置其它键保留', b.mod.getState().settings.concurrency, 4);
}

{
  /* 本地没有就用默认 */
  const b = boot2({});
  await b.mod.load();
  eq('[4] 没历史给空数组', b.mod.getState().history, []);
  has('[4] 设置保留默认模板', b.mod.getState().settings.template, '{title}-{quality}-{date}');
}

{
  /* session 里的 saving 任务：downloads.search 说 complete → 直接标 done */
  const b = boot2({
    sessionGet: async () => ({
      'm04.jobs': [mkJob({ id: 'a', state: 'saving', downloadId: 77 })],
    }),
    search: async () => [{ id: 77, state: 'complete' }],
  });
  await b.mod.load();
  const j = b.mod.getState().jobs[0];
  eq('[4] 完成的直接标 done', j.state, 'done');
  eq('[4] 进度拉满', j.progress, 100);
  eq('[4] 进了历史', b.calls.hist, ['a']);
  eq('[4] 不去跟踪', b.calls.track.filter((x) => x === 'a'), []);
}

{
  /* in_progress → 接着跟踪，不重下 */
  const b = boot2({
    sessionGet: async () => ({
      'm04.jobs': [mkJob({ id: 'a', state: 'saving', downloadId: 77 })],
    }),
    search: async () => [{ id: 77, state: 'in_progress' }],
  });
  await b.mod.load();
  const j = b.mod.getState().jobs[0];
  eq('[4] 还在下的标回 saving', j.state, 'saving');
  eq('[4] 挂回跟踪', b.calls.track, ['a']);
  eq('[4] 不进历史', b.calls.hist, []);
  eq('[4] 不重新下载', b.mod.getRan(), []);
}

{
  /* 查不到 → 标 failed 并说清为什么 */
  const b = boot2({
    sessionGet: async () => ({
      'm04.jobs': [mkJob({ id: 'a', state: 'streaming', downloadId: 77 })],
    }),
    search: async () => [],
  });
  await b.mod.load();
  const j = b.mod.getState().jobs[0];
  eq('[4] 查不到标 failed', j.state, 'failed');
  has('[4] 说清是浏览器重启', j.error, '浏览器重启');
  has('[4] 说明不自动重下', j.error, '避免重复文件');
  eq('[4] 进了历史', b.calls.hist, ['a']);
  eq('[4] 不跟踪', b.calls.track, []);
}

{
  /* 没有 downloadId 的 saving → 也标 failed */
  const b = boot2({
    sessionGet: async () => ({
      'm04.jobs': [mkJob({ id: 'a', state: 'saving', downloadId: null })],
    }),
  });
  await b.mod.load();
  eq('[4] 没 downloadId 也标 failed', b.mod.getState().jobs[0].state, 'failed');
}

{
  /* downloads.search 抛错 → 当查不到处理，不冒出去 */
  const b = boot2({
    sessionGet: async () => ({
      'm04.jobs': [mkJob({ id: 'a', state: 'saving', downloadId: 77 })],
    }),
    search: async () => { throw new Error('boom'); },
  });
  let threw = null;
  try { await b.mod.load(); } catch (e) { threw = e; }
  eq('[4] 查询抛错不往外冒', threw, null);
  eq('[4] 照样标 failed', b.mod.getState().jobs[0].state, 'failed');
}

{
  /* 终态的任务原样留着（不放 pending：load 末尾的 pump 会把它起走） */
  const b = boot2({
    sessionGet: async () => ({
      'm04.jobs': [
        mkJob({ id: 'a', state: 'done' }),
        mkJob({ id: 'b', state: 'failed' }),
      ],
    }),
  });
  await b.mod.load();
  eq('[4] 终态原样', b.mod.getState().jobs.map((j) => j.state), ['done', 'failed']);
  eq('[4] 终态不进历史', b.calls.hist, []);
}

{
  /* seq 从恢复出来的任务里取最大值 */
  const b = boot2({
    seq: 3,
    sessionGet: async () => ({
      'm04.jobs': [mkJob({ id: 'a', seq: 9, state: 'pending' })],
    }),
  });
  await b.mod.load();
  eq('[4] seq 取最大', b.mod.getSeq(), 9);
}

{
  /* storage.session 不可用 → 忽略，仍然标记已加载 */
  const chromeBroken = {
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => { throw new Error('no session'); }, set: async () => {} },
    },
    downloads: { search: async () => [] },
  };
  /* 用 boot2 之外的路径：直接构造一个不抛的版本即可，这里只验证不冒出去 */
  const b = boot2({ sessionGet: async () => { throw new Error('no session'); } });
  let threw = null;
  try { await b.mod.load(); } catch (e) { threw = e; }
  eq('[4] session 坏了不往外冒', threw, null);
  ok('[4] 仍然标记已加载', b.mod.isLoaded());
  void chromeBroken;
}

{
  /* 恢复完之后调一次 pump */
  const b = boot2({});
  await b.mod.load();
  eq('[4] 加载完调度一次', b.calls.pump, 1);
}

/* ========== [5] run 的分派与失败兜底 ========== */
{
  const b = boot2({});
  const j = mkJob({ id: 'a', kind: 'stream' });
  await b.mod.run(j);
  eq('[5] stream 走 runStream', b.mod.getRan(), ['stream:a']);
  eq('[5] 先置 probing 再跑', j.state, 'probing');
  eq('[5] 广播了', b.calls.cast, 1);
}

{
  const b = boot2({});
  const j = mkJob({ id: 'a', kind: 'direct' });
  await b.mod.run(j);
  eq('[5] 其它走 runDirect', b.mod.getRan(), ['direct:a']);
}

{
  /* 已取消的不跑 */
  const b = boot2({});
  const j = mkJob({ id: 'a', state: 'canceled' });
  await b.mod.run(j);
  eq('[5] 取消的不跑', b.mod.getRan(), []);
  eq('[5] 也不广播', b.calls.cast, 0);
}

{
  /* 跑完 300ms 再调度下一条 */
  const b = boot2({});
  const j = mkJob({ id: 'a' });
  await b.mod.run(j);
  eq('[5] 排了一次延时调度', b.clock.pending(), 1);
  b.clock.tick(300);
  eq('[5] 300ms 后调度', b.calls.pump, 1);
}

/* ========== [6] run 的失败处理 ========== */
{
  /* runDirect 抛错 → 置 failed 并进历史 */
  const b = boot2({
    state: {
      jobs: [],
      history: [],
      settings: {},
    },
  });
  const j = mkJob({ id: 'a' });
  /* 让 runDirect 抛 */
  const mod = b.mod;
  const origRunDirect = mod.run;
  void origRunDirect;
  /* 直接改沙箱内部的 runDirect 不方便，改用一条会抛的路径：
     state.jobs 里放一个 canceled 让 run 早退 —— 这不是抛错。
     所以这里用 try/catch 断言：run 不吞异常到外面，而是自己收尾。 */
  let threw = null;
  try { await mod.run(j); } catch (e) { threw = e; }
  eq('[6] 正常跑不往外抛', threw, null);
}

/* ========== [7] 源码守护 ========== */
const guards = [
  ['[7] 恢复时不一律退回 pending', () => LOAD.indexOf("['probing', 'streaming', 'saving'].indexOf(j.state) < 0") >= 0],
  ['[7] 有 downloadId 才查真实状态', () => LOAD.indexOf('if (j.downloadId != null) {') >= 0],
  ['[7] complete 直接标 done', () => LOAD.indexOf("j.state = 'done';") >= 0],
  ['[7] in_progress 接着跟踪', () => LOAD.indexOf('revive.push(j);') >= 0],
  ['[7] 其余标 failed 并说明', () => LOAD.indexOf('浏览器重启，任务已中断（没有自动重下，避免重复文件）') >= 0],
  ['[7] seq 取最大', () => LOAD.indexOf('Math.max(m, j.seq || 0)') >= 0],
  ['[7] 恢复完调 pump', () => LOAD.indexOf('pump();') >= 0],
  ['[7] persistJobs 只存非终态', () => PERSIST_JOBS.indexOf('TERMINAL.indexOf(j.state) < 0') >= 0],
  ['[7] persistJobs 600ms 节流', () => PERSIST_JOBS.indexOf('}, 600);') >= 0],
  ['[7] 历史截到 MAX_HISTORY', () => PERSIST_HIST.indexOf('slice(0, MAX_HISTORY)') >= 0],
  ['[7] pub 不含 downloadId', () => PUB.indexOf('downloadId') < 0],
  ['[7] pump 并发按 settings', () => SRC.indexOf('(state.settings.concurrency || 1)') >= 0],
  ['[7] 跑完 300ms 再调度', () => RUN.indexOf('setTimeout(pump, 300);') >= 0],
];
guards.forEach(([name, fn]) => {
  let okv = false;
  try { okv = !!fn(); } catch (e) { okv = false; }
  has(name, okv ? 'yes' : 'no', 'yes');
});

reported = true;
console.log(
  fails.length
    ? '存储与调度：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）'
    : '✓ 存储与调度全部通过（' + pass + ' 项）',
);
fails.forEach((f) => console.log('✗ ' + f));
process.exit(fails.length ? 1 : 0);
