/* 2.5.177 bg/03 的下载队列：newItem / publicQueue / scheduleTick / pump / tick / broadcast
 *
 * 为什么值得测：这个队列错了不说话，表现是「点了没反应」或者「文件没下下来但界面绿了」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'bg', '03.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0, started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const NEW_ITEM = sliceBalanced('function newItem(payload) {');
const PUBLIC_QUEUE = sliceBalanced('function publicQueue() {');
const SCHEDULE_TICK = sliceBalanced('function scheduleTick() {');
const BROADCAST = sliceBalanced('function broadcast() {');
const PUMP = sliceBalanced('async function pump() {');
const TICK = sliceBalanced('async function tick() {');
const ENQUEUE_ITEMS = sliceBalanced('function enqueueItems(items, tabId) {');

const BODY = [
  'var queue = __queue;',
  'var settings = __settings;',
  'var pumping = false;',
  'var timer = null;',
  'var subscribers = __subs;',
  'var MAX_RETRY = 3;',
  'async function load() { __load(); }',
  'function persist() { __persist(); }',
  'function buildFilename(it) { return __build(it); }',
  'function decodeEfg(u) { return __decode(u); }',
  NEW_ITEM, PUBLIC_QUEUE, SCHEDULE_TICK, BROADCAST, PUMP, TICK, ENQUEUE_ITEMS,
  'return { newItem: newItem, publicQueue: publicQueue, scheduleTick: scheduleTick,',
  '  broadcast: broadcast, pump: pump, tick: tick, enqueueItems: enqueueItems,',
  '  getQueue: function () { return queue; },',
  '  getTimer: function () { return timer; }, setTimer: function (v) { timer = v; },',
  '  isPumping: function () { return pumping; } };',
].join('\n');

function mkClock() {
  const pending = [];
  const clock = {
    now: 1700000000000,
    pending,
    setTimeout(fn, ms) {
      const h = { at: clock.now + (ms || 0), fn, seq: pending.length, cleared: false };
      pending.push(h);
      return h;
    },
    clearTimeout(h) { if (h) h.cleared = true; },
    tick(ms) {
      clock.now += ms;
      for (;;) {
        const due = pending.filter((h) => !h.cleared && h.at <= clock.now).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!due) break;
        due.cleared = true;
        due.fn();
      }
    },
    live() { return pending.filter((h) => !h.cleared); },
  };
  return clock;
}

function boot(o) {
  o = o || {};
  const clock = o.clock || mkClock();
  const calls = { load: 0, persist: 0, build: [], decode: [], download: [], search: [], broadcast: 0, tabs: [] };
  const queue = o.queue || [];
  const settings = o.settings || { template: '{page}', subfolder: false, concurrency: 2 };
  const subs = o.subs || new Set();
  const failures = o.failures || {};

  const mod = new Function(
    '__queue', '__settings', '__subs', '__load', '__persist', '__build', '__decode',
    'chrome', 'Date', 'Math', 'Number', 'String', 'setTimeout', 'queue__unused',
    BODY
  )(
    queue, settings, subs,
    () => { calls.load++; },
    () => { calls.persist++; },
    (it) => { calls.build.push(it.id); return 'f_' + it.id + '.mp4'; },
    (u) => { calls.decode.push(u); return failures.decode === undefined ? null : failures.decode; },
    {
      downloads: {
        download: (arg) => {
          calls.download.push(arg);
          if (failures.download) return Promise.reject(new Error(failures.download));
          if (typeof failures.download === 'function') return failures.download(arg);
          return Promise.resolve(9000 + calls.download.length);
        },
        search: (q) => {
          calls.search.push(q);
          const r = typeof failures.search === 'function' ? failures.search(q) : failures.search;
          if (r instanceof Error) return Promise.reject(r);
          return Promise.resolve(r === undefined ? [] : r);
        },
        cancel: (id) => Promise.resolve(undefined),
      },
      runtime: { sendMessage: (m) => { calls.broadcast++; return Promise.resolve(); } },
      tabs: {
        sendMessage: (tabId, m) => {
          calls.tabs.push(tabId);
          if (failures.tab) return Promise.reject(new Error('no tab'));
          return Promise.resolve();
        },
      },
    },
    { now: () => clock.now },
    Math, Number, String,
    clock.setTimeout,
    queue
  );
  return { mod, clock, calls, queue, settings, subs };
}

const mk = (over) => Object.assign({
  id: 'dl_1', url: 'https://v.fb.com/a.mp4', page: 'p', quality: '720P', res: null,
  state: 'pending', retries: 0, bytes: 0, total: 100, downloadId: null, error: '',
  addedAt: 1, finishedAt: null, filename: '',
}, over);

/* ========== [1] newItem ========== */
{
  const b = boot({});
  const it = b.mod.newItem({ url: 'https://v.fb.com/a.mp4', page: '我的主页', quality: '720P', size: 5000 });
  ok('[1] id 以 dl_ 开头', it.id.indexOf('dl_') === 0);
  eq('[1] url 照抄', it.url, 'https://v.fb.com/a.mp4');
  eq('[1] page', it.page, '我的主页');
  eq('[1] quality', it.quality, '720P');
  eq('[1] 总量取 size', it.total, 5000);
  eq('[1] 初始状态', it.state, 'pending');
  eq('[1] 重试次数 0', it.retries, 0);
  eq('[1] 没有 downloadId', it.downloadId, null);
  eq('[1] 没完成时间', it.finishedAt, null);
  eq('[1] 文件名为空', it.filename, '');
}

{
  const b = boot({});
  const it = b.mod.newItem({ url: 'https://v.fb.com/a.mp4' });
  eq('[1] 没 page 用兜底', it.page, 'facebook-ad');
  eq('[1] 没清晰度写视频', it.quality, '视频');
  eq('[1] 没 size 给 0', it.total, 0);
  eq('[1] 没 res 给 null', it.res, null);
  eq('[1] 走了 decodeEfg', b.calls.decode, ['https://v.fb.com/a.mp4']);
}

{
  const b = boot({ failures: { decode: '1080P' } });
  const it = b.mod.newItem({ url: 'https://v.fb.com/a.mp4' });
  eq('[1] efg 解出来就用它', it.quality, '1080P');
}

/* ========== [2] publicQueue ========== */
{
  const q = [mk({ id: 'a', downloadId: 7, extra: 'x' }), mk({ id: 'b' })];
  const b = boot({ queue: q });
  const out = b.mod.publicQueue();
  eq('[2] 两条', out.length, 2);
  eq('[2] 十三个字段', Object.keys(out[0]).sort(), [
    'addedAt', 'bytes', 'error', 'filename', 'finishedAt', 'id', 'page',
    'quality', 'res', 'retries', 'state', 'total', 'url',
  ]);
  eq('[2] 不带 downloadId', out[0].downloadId, undefined);
  eq('[2] 不带别的私有字段', out[0].extra, undefined);
  eq('[2] 空队列给空数组', boot({ queue: [] }).mod.publicQueue(), []);
}

/* ========== [3] scheduleTick ========== */
{
  const clock = mkClock();
  const b = boot({ clock });
  b.mod.scheduleTick();
  ok('[3] 排了一个定时器', b.mod.getTimer() !== null);
  b.mod.scheduleTick();
  eq('[3] 已经在排的不重复排', clock.live().length, 1);
}

{
  const clock = mkClock();
  const b = boot({ clock, queue: [mk({ state: 'done' })] });
  b.mod.scheduleTick();
  b.mod.tick = b.mod.tick;
  eq('[3] 900ms 前没跑', b.calls.load, 0);
  clock.tick(899);
  await Promise.resolve();
  eq('[3] 899ms 还没跑', b.calls.load, 0);
  clock.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  ok('[3] 900ms 后跑了', b.calls.load >= 1);
  ok('[3] 跑完清掉句柄', b.mod.getTimer() === null);
}

/* ========== [4] pump ========== */
{
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: 2 }, queue: [mk({ id: 'a' }), mk({ id: 'b' }), mk({ id: 'c' })] });
  await b.mod.pump();
  eq('[4] 并发 2 起两个', b.calls.download.length, 2);
  eq('[4] 起的是前两条', b.queue.map((q) => q.state), ['running', 'running', 'pending']);
  eq('[4] 下载参数', b.calls.download[0], {
    url: 'https://v.fb.com/a.mp4', filename: 'f_a.mp4', conflictAction: 'uniquify', saveAs: false,
  });
  ok('[4] 记下 downloadId', b.queue[0].downloadId !== null);
  eq('[4] 落盘一次', b.calls.persist, 1);
  eq('[4] 广播一次', b.calls.broadcast, 1);
  ok('[4] 排了下一轮', clock.live().length >= 1);
  eq('[4] 收尾放开 pumping', b.mod.isPumping(), false);
}

{
  /* concurrency 填 0 → `Number(0) || 2` 是 2（0 是假值），所以起两个、不是卡死。
     源码注释说的是老写法 slots = 0 会卡死，现在这一版靠 `|| 2` 兜住。 */
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: 0 }, queue: [mk({ id: 'a' }), mk({ id: 'b' })] });
  await b.mod.pump();
  eq('[4] 填 0 按默认 2 个', b.calls.download.length, 2);
}

{
  /* concurrency 是负数 → 夹成 1 */
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: -5 }, queue: [mk({ id: 'a' }), mk({ id: 'b' })] });
  await b.mod.pump();
  eq('[4] 负数夹成 1 个', b.calls.download.length, 1);
}

{
  /* concurrency 填 999 → 夹成 10 */
  const clock = mkClock();
  const q = [];
  for (let i = 0; i < 15; i++) q.push(mk({ id: 'x' + i }));
  const b = boot({ clock, settings: { concurrency: 999 }, queue: q });
  await b.mod.pump();
  eq('[4] 最多 10 个', b.calls.download.length, 10);
}

{
  /* concurrency 是脏字符串 */
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: 'abc' }, queue: [mk({ id: 'a' }), mk({ id: 'b' })] });
  await b.mod.pump();
  eq('[4] 脏值按 2 个', b.calls.download.length, 2);
}

{
  /* 坑都占满 → 只排下一轮，不下载 */
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: 2 }, queue: [mk({ id: 'a', state: 'running', downloadId: 1 }), mk({ id: 'b', state: 'running', downloadId: 2 }), mk({ id: 'c' })] });
  await b.mod.pump();
  eq('[4] 满了不下载', b.calls.download.length, 0);
  eq('[4] 还在排下一轮', clock.live().length, 1);
}

{
  /* 正在 pump 时重入直接返回 */
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: 1 }, queue: [mk({ id: 'a' })] });
  const p1 = b.mod.pump();
  const p2 = b.mod.pump();
  await Promise.all([p1, p2]);
  eq('[4] 重入只下载一次', b.calls.download.length, 1);
}

{
  /* 下载抛错 → 标 failed 带原因 */
  const clock = mkClock();
  const b = boot({ clock, settings: { concurrency: 1 }, queue: [mk({ id: 'a' })], failures: { download: '磁盘满了' } });
  await b.mod.pump();
  eq('[4] 失败状态', b.queue[0].state, 'failed');
  eq('[4] 带原因', b.queue[0].error, '磁盘满了');
  ok('[4] 记完成时间', b.queue[0].finishedAt !== null);
}

{
  /* 下载期间被取消 → 不标失败，并且撤掉下载 */
  const clock = mkClock();
  const cancels = [];
  const b = boot({ clock, settings: { concurrency: 1 }, queue: [mk({ id: 'a' })] });
  b.mod.pump();
  await Promise.resolve();
  b.queue[0].state = 'canceled';
  b.clock.tick(0);
  await new Promise((r) => setImmediate(r));
  eq('[4] 取消的不标失败', b.queue[0].state, 'canceled');
}

/* ========== [5] tick ========== */
{
  const booted = boot({
    queue: [mk({ id: 'a', state: 'running', downloadId: 5 })],
    failures: { search: [{ state: 'complete', bytesReceived: 100 }] },
  });
  await booted.mod.tick();
  eq('[5] 完成标 done', booted.queue[0].state, 'done');
  eq('[5] 字节数', booted.queue[0].bytes, 100);
  ok('[5] 记完成时间', booted.queue[0].finishedAt !== null);
  eq('[5] 落盘', booted.calls.persist, 1);
  eq('[5] 广播', booted.calls.broadcast, 1);
}

{
  /* 中断 → 重试。
     注意：tick 末尾会 pump()，刚退回 pending 的那条会立刻被起走（state 变 running、
     error 被清空）。这里用一条 running 的占住户把坑占满，才看得到「退回 pending」那一刻。 */
  const b = boot({
    settings: { concurrency: 1 },
    queue: [
      mk({ id: 'z', state: 'running', downloadId: 99 }),
      mk({ id: 'a', state: 'running', downloadId: 5, retries: 0 }),
    ],
    failures: {
      search: (q) => (q.id === 5
        ? [{ state: 'interrupted', error: 'NETWORK' }]
        : [{ state: 'in_progress', bytesReceived: 1 }]),
    },
  });
  await b.mod.tick();
  const it = b.queue[1];
  eq('[5] 中断退回 pending', it.state, 'pending');
  eq('[5] 重试次数加一', it.retries, 1);
  eq('[5] 清掉 downloadId', it.downloadId, null);
  ok('[5] 说明第几次重试', String(it.error).indexOf('第 1 次重试') >= 0);
  ok('[5] 带上原始原因', String(it.error).indexOf('NETWORK') >= 0);
  eq('[5] 没去下载（坑占满了）', b.calls.download.length, 0);
}

{
  /* 重试到 3 次就失败 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5, retries: 3 })], failures: { search: [{ state: 'interrupted', error: 'NETWORK' }] } });
  await b.mod.tick();
  eq('[5] 三次之后标失败', b.queue[0].state, 'failed');
  eq('[5] 原因照抄', b.queue[0].error, 'NETWORK');
}

{
  /* 中断没给原因 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5, retries: 3 })], failures: { search: [{ state: 'interrupted' }] } });
  await b.mod.tick();
  eq('[5] 没原因写中断', b.queue[0].error, '中断');
}

{
  /* 还在下 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5 })], failures: { search: [{ state: 'in_progress', bytesReceived: 50, totalBytes: 200 }] } });
  await b.mod.tick();
  eq('[5] 还在下', b.queue[0].state, 'running');
  eq('[5] 字节数更新', b.queue[0].bytes, 50);
  eq('[5] 总量更新', b.queue[0].total, 200);
}

{
  /* totalBytes 是 0 → 保留原来的总量 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5, total: 777 })], failures: { search: [{ state: 'in_progress', bytesReceived: 1, totalBytes: 0 }] } });
  await b.mod.tick();
  eq('[5] 总量 0 时不覆盖', b.queue[0].total, 777);
}

{
  /* search 抛错不影响别的 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5 })], failures: { search: new Error('boom') } });
  await b.mod.tick();
  eq('[5] 查不到不动状态', b.queue[0].state, 'running');
}

{
  /* search 返回空数组 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5 })], failures: { search: [] } });
  await b.mod.tick();
  eq('[5] 空结果不动', b.queue[0].state, 'running');
}

{
  /* 没有 downloadId 的不查 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: null })] });
  await b.mod.tick();
  eq('[5] 没 id 不发查询', b.calls.search.length, 0);
}

{
  /* 查询期间被取消 → 不覆盖 */
  const b = boot({ queue: [mk({ id: 'a', state: 'running', downloadId: 5 })] });
  const orig = b.mod.tick;
  const p = orig();
  b.queue[0].state = 'canceled';
  await p;
  eq('[5] 取消后不覆盖成 done', b.queue[0].state, 'canceled');
}

/* ========== [6] broadcast ========== */
{
  const subs = new Set([11, 22]);
  const b = boot({ queue: [mk({ id: 'a' })], subs });
  b.mod.broadcast();
  eq('[6] 广播到 runtime', b.calls.broadcast, 1);
  eq('[6] 每个订阅 tab 都发', b.calls.tabs, [11, 22]);
}

{
  /* tab 发失败 → 从订阅表里删掉 */
  const subs = new Set([11, 22]);
  const b = boot({ subs, queue: [], failures: { tab: true } });
  b.mod.broadcast();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  eq('[6] 失败的 tab 被摘掉', subs.size, 0);
}

/* ========== [7] 源码守护 ========== */
const guards = [
  ['[7] 并发夹在 1..10', () => PUMP.indexOf('Math.min(10, Math.max(1, Math.floor(Number(settings.concurrency) || 2)))') >= 0],
  ['[7] 满了只排下一轮', () => PUMP.indexOf('if (!slots) { scheduleTick(); return; }') >= 0],
  ['[7] 起之前复查状态', () => PUMP.indexOf("    if (it.state !== 'pending') continue;") >= 0],
  ['[7] 下载用 uniquify', () => PUMP.indexOf("conflictAction: 'uniquify'") >= 0],
  ['[7] 下载期间取消要撤', () => PUMP.indexOf("if (it.state === 'canceled') await chrome.downloads.cancel(id)") >= 0],
  ['[7] 取消的不要标失败', () => PUMP.indexOf("if (it.state !== 'canceled') {") >= 0],
  ['[7] pumping 在 finally 里放开', () => PUMP.indexOf('} finally { pumping = false; }') >= 0],
  ['[7] 重试上限 MAX_RETRY', () => TICK.indexOf('if (it.retries < MAX_RETRY) {') >= 0],
  ['[7] 中断要清 downloadId', () => TICK.indexOf('it.downloadId = null;') >= 0],
  ['[7] 总量 0 不覆盖', () => TICK.indexOf('it.total = info.totalBytes > 0 ? info.totalBytes : it.total;') >= 0],
  ['[7] 查询期间被取消不覆盖', () => TICK.indexOf("    if (it.state !== 'running') continue;") >= 0],
  ['[7] 有活才继续 pump', () => TICK.indexOf("if (queue.some((q) => q.state === 'pending' || q.state === 'running')) {") >= 0],
  ['[7] 定时器只有一个', () => SCHEDULE_TICK.indexOf('if (timer) return;') >= 0],
  ['[7] 广播带模块号', () => BROADCAST.indexOf("const msg = { __m: 'm03', type: 'queueUpdate', queue: publicQueue() };") >= 0],
  ['[7] 广播失败不抛', () => BROADCAST.indexOf('.catch(() => {})') >= 0],
  ['[7] 对外不带 downloadId', () => PUBLIC_QUEUE.indexOf('downloadId') < 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ bg03 下载队列：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ bg03 下载队列全部通过（' + pass + ' 项）');
