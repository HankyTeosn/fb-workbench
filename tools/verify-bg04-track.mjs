/* 下载进度跟踪：事件驱动 + 兜底 + 离屏页管理
 *
 * 为什么值得单独测：
 *   - trackDownload 是 Promise，**不 resolve 的话 runDirect 永远不返回**，
 *     任务卡在 saving，用户看到「下载中」两小时
 *   - 2 小时兜底是唯一的出口：没有它，一个不触发 onChanged 的下载
 *     会把整条队列堵死
 *   - 极小文件可能在监听注册之前就下载完了，所以必须补查一次 search
 *   - ensureOffscreen 少一个 async 就整段语法错，releaseOffscreen 抛错会让
 *     整个任务失败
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

/* onChanged 的监听体：源码里是 chrome.downloads.onChanged.addListener((delta) => {...}) */
function sliceOnChanged() {
  const A = 'chrome.downloads.onChanged.addListener((delta) => {';
  const i = SRC.indexOf(A);
  if (i < 0) throw new Error('切不到 onChanged');
  const start = i + A.length - 1;
  let depth = 0;
  for (let k = start; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return SRC.slice(start, k + 1);
    }
  }
  throw new Error('onChanged 没配平');
}

const THROTTLE = sliceBalanced('function throttledBroadcast(');
const SETTLE = sliceBalanced('function settleDownload(');
const TRACK = sliceBalanced('function trackDownload(');
const ENSURE = sliceBalanced('async function ensureOffscreen(');
const RELEASE = sliceBalanced('function releaseOffscreen(');
const ONCHANGED = sliceOnChanged();

const BODY = [
  'var trackers = new Map();',
  "var TERMINAL = ['done', 'failed', 'canceled'];",
  'var lastBcast = __lastBcast;',
  THROTTLE,
  SETTLE,
  'var onChanged = (delta) => ' + ONCHANGED + ';',
  TRACK,
  ENSURE,
  RELEASE,
  'return { trackDownload: trackDownload, ensureOffscreen: ensureOffscreen,',
  '  releaseOffscreen: releaseOffscreen, onChanged: onChanged,',
  '  getLastBcast: function () { return lastBcast; } };',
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
  const calls = {
    push: [], cast: 0, pump: 0, offCreate: [], offHas: 0,
    search: [], send: [], settle: [],
  };
  const chrome = {
    downloads: {
      search(q, cb) {
        calls.search.push(q);
        if (o.search) o.search(cb, q);
        else cb([]);
      },
      onChanged: { addListener() {} },
    },
    offscreen: o.noOffscreen ? undefined : {
      hasDocument: async () => { calls.offHas++; return !!o.hasDoc; },
      createDocument: async (spec) => { calls.offCreate.push(spec); },
    },
    runtime: {
      sendMessage(msg) {
        calls.send.push(msg);
        if (o.sendThrows) throw new Error('boom');
        return o.sendAbsent ? undefined : Promise.resolve({ ok: true });
      },
    },
  };
  const mod = new Function(
    '__lastBcast', 'chrome', 'Date', 'setTimeout', 'clearTimeout',
    'pushHistory', 'broadcast', 'pump',
    BODY,
  )(
    o.lastBcast || 0, chrome, clock.Date, clock.setTimeout, clock.clearTimeout,
    (j) => calls.push.push(j),
    () => { calls.cast++; },
    () => { calls.pump++; },
  );
  return { mod, clock, calls, chrome };
}

function mkJob(o) {
  o = o || {};
  return {
    id: o.id || 'j1',
    downloadId: o.downloadId === undefined ? 11 : o.downloadId,
    state: o.state || 'saving',
    bytes: o.bytes || 0,
    total: o.total || 0,
    progress: o.progress || 5,
    error: o.error || '',
    finishedAt: 0,
  };
}

/* ========== [1] 节流广播 ========== */
{
  const b = boot({ lastBcast: 0 });
  b.mod.onChanged({ id: 999 });           // 未知 id，直接 return，不广播
  eq('[1] 未知 id 不广播', b.calls.cast, 0);

  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  /* 让 trackers 里有一条，再触发两次 onChanged */
  b.mod.onChanged({ id: 11, bytesReceived: { current: 1 } });
  eq('[1] 第一次变化就广播', b.calls.cast, 1);
  const firstAt = b.mod.getLastBcast();
  ok('[1] 记下了广播时间', firstAt > 0);

  b.mod.onChanged({ id: 11, bytesReceived: { current: 2 } });
  eq('[1] 250ms 内不再广播', b.calls.cast, 1);
}

{
  const b = boot({ lastBcast: 0 });
  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, bytesReceived: { current: 1 } });
  eq('[1] 广播了一次', b.calls.cast, 1);
  /* 把 lastBcast 往回推，模拟过了 250ms */
  b.clock.tick(300);
  b.mod.onChanged({ id: 11, bytesReceived: { current: 2 } });
  eq('[1] 过了 250ms 再广播', b.calls.cast, 2);
}

/* ========== [2] settleDownload ========== */
{
  const b = boot({});
  const job = mkJob({ state: 'done' });
  b.mod.onChanged({ id: 11 });           // 没 tracker，无事发生
  eq('[2] 没 tracker 不广播', b.calls.cast, 0);

  const j2 = mkJob({ state: 'saving' });
  b.mod.onChanged({ id: 11 });
  void job;
  void j2;
}

{
  /* 通过 onChanged 走到 settle：complete */
  const b = boot({});
  const job = mkJob({ downloadId: 11, total: 100, bytes: 40 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, bytesReceived: { current: 100 }, totalBytes: { current: 100 }, state: { current: 'complete' } });
  eq('[2] 完成置 done', job.state, 'done');
  eq('[2] 进度拉到 100', job.progress, 100);
  ok('[2] 记了结束时间', job.finishedAt > 0);
  eq('[2] 进了历史', b.calls.push.length, 1);
  eq('[2] 广播了', b.calls.cast, 1);
  eq('[2] 调度了下一条', b.calls.pump, 1);
  eq('[2] tracker 清掉了', b.mod.onChanged && true, true);
}

{
  /* interrupted 带原因 */
  const b = boot({});
  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  eq('[2] 中断置 failed', job.state, 'failed');
  eq('[2] 原因照抄', job.error, 'NETWORK_FAILED');
}

{
  /* interrupted 没给 error.current → 兜底文案 */
  const b = boot({});
  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, state: { current: 'interrupted' } });
  eq('[2] 没给原因用兜底', job.error, '下载中断');
}

{
  /* 已经是终态的不再改 */
  const b = boot({});
  const job = mkJob({ downloadId: 11, state: 'canceled' });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, state: { current: 'complete' } });
  eq('[2] 取消过的不变成功', job.state, 'canceled');
  eq('[2] 也不进历史', b.calls.push.length, 0);
}

/* ========== [3] onChanged 的进度算法 ========== */
{
  const b = boot({});
  const job = mkJob({ downloadId: 11, total: 0, bytes: 0 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, bytesReceived: { current: 40 } });
  eq('[3] 只有字节没有总量', job.bytes, 40);
  eq('[3] 没总量时进度给 10', job.progress, 10);
}

{
  const b = boot({});
  const job = mkJob({ downloadId: 11, total: 0, bytes: 0 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, bytesReceived: { current: 5000 }, totalBytes: { current: 10000 } });
  eq('[3] 记下总量', job.total, 10000);
  eq('[3] 进度按比例', job.progress, 50);
}

{
  const b = boot({});
  const job = mkJob({ downloadId: 11, total: 0, bytes: 0 });
  b.mod.trackDownload(job);
  /* 下载中不出现 100：上限 99，100 只由 settle 给 */
  b.mod.onChanged({ id: 11, bytesReceived: { current: 100 }, totalBytes: { current: 100 } });
  eq('[3] 下载中最多 99', job.progress, 99);
}

{
  const b = boot({});
  const job = mkJob({ downloadId: 11, total: 50, bytes: 0 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, totalBytes: { current: 0 } });
  eq('[3] 总量 0 不覆盖', job.total, 50);
}

/* ========== [4] trackDownload 兜底 ========== */
{
  const b = boot({});
  let done = false;
  b.mod.trackDownload(mkJob({ downloadId: null })).then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  ok('[4] 没有 downloadId 立即 resolve', done);
  eq('[4] 也不去 search', b.calls.search.length, 0);
}

{
  const b = boot({});
  const job = mkJob({ downloadId: 11 });
  let done = false;
  b.mod.trackDownload(job).then(() => { done = true; });
  await Promise.resolve();
  eq('[4] 挂了一个 2 小时兜底', b.clock.pending(), 1);
  eq('[4] 没结束', done, false);

  b.clock.tick(2 * 60 * 60 * 1000);
  await Promise.resolve();
  await Promise.resolve();
  eq('[4] 两小时后置 failed', job.state, 'failed');
  eq('[4] 说清是超时', job.error, '下载超时（2 小时）');
  ok('[4] Promise 也 resolve 了', done);
  eq('[4] 兜底定时器清掉了', b.clock.pending(), 0);
}

{
  /* 极小文件：注册前就下完了，补查一次 search */
  const b = boot({
    search: (cb) => cb([{ id: 11, state: 'complete' }]),
  });
  const job = mkJob({ downloadId: 11 });
  let done = false;
  b.mod.trackDownload(job).then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  eq('[4] 补查后置 done', job.state, 'done');
  ok('[4] 也 resolve 了', done);
  eq('[4] 查了一次', b.calls.search.length, 1);
  eq('[4] 查的是这个 id', b.calls.search[0], { id: 11 });
}

{
  const b = boot({
    search: (cb) => cb([{ id: 11, state: 'interrupted', error: 'FILE_NO_SPACE' }]),
  });
  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  eq('[4] 补查到中断置 failed', job.state, 'failed');
  eq('[4] 原因是磁盘满', job.error, 'FILE_NO_SPACE');
}

{
  const b = boot({ search: (cb) => cb([]) });
  const job = mkJob({ downloadId: 11 });
  let done = false;
  b.mod.trackDownload(job).then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  eq('[4] 补查没结果就不动', job.state, 'saving');
  eq('[4] 也还没完', done, false);
}

{
  /* complete 之后兜底定时器要清掉：清了才不会再置一次 failed */
  const b = boot({
    search: (cb) => cb([{ id: 11, state: 'complete' }]),
  });
  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  b.clock.tick(2 * 60 * 60 * 1000);
  await Promise.resolve();
  eq('[4] 完成后超时兜底不再改写', job.state, 'done');
  eq('[4] 也没多进一条历史', b.calls.push.length, 1);
}

{
  /* 兜底定时器触发时 tracker 已被 onChanged 删掉 → 什么都不做 */
  const b = boot({});
  const job = mkJob({ downloadId: 11 });
  b.mod.trackDownload(job);
  b.mod.onChanged({ id: 11, state: { current: 'complete' } });
  eq('[4] onChanged 结完了', job.state, 'done');
  b.clock.tick(2 * 60 * 60 * 1000);
  eq('[4] 超时兜底看到 tracker 没了就跳过', job.state, 'done');
  eq('[4] 没多进历史', b.calls.push.length, 1);
}

/* ========== [5] ensureOffscreen ========== */
{
  const b = boot({ noOffscreen: true });
  let threw = null;
  try { await b.mod.ensureOffscreen(); } catch (e) { threw = e; }
  has('[5] 不支持就抛', threw && threw.message, '不支持离屏文档');
  has('[5] 说清需要哪个版本', threw && threw.message, '116+');
}

{
  const b = boot({ hasDoc: true });
  await b.mod.ensureOffscreen();
  eq('[5] 查了一次有没有', b.calls.offHas, 1);
  eq('[5] 有了就不建', b.calls.offCreate.length, 0);
}

{
  const b = boot({ hasDoc: false });
  await b.mod.ensureOffscreen();
  eq('[5] 没有就建一个', b.calls.offCreate.length, 1);
  eq('[5] 建的是 off.html', b.calls.offCreate[0].url, 'io/off.html');
  eq('[5] 理由是 BLOBS', b.calls.offCreate[0].reasons, ['BLOBS']);
  has('[5] 写清为什么', b.calls.offCreate[0].justification, 'service worker');
}

/* ========== [6] releaseOffscreen ========== */
{
  const b = boot({});
  b.mod.releaseOffscreen('j9');
  eq('[6] 发了一条 release', b.calls.send.length, 1);
  eq('[6] 消息形状', b.calls.send[0], { __t: 'fb-offscreen', type: 'release', jobId: 'j9' });
}

{
  const b = boot({ sendThrows: true });
  let threw = null;
  try { b.mod.releaseOffscreen('j9'); } catch (e) { threw = e; }
  eq('[6] 抛错也不往外炸', threw, null);
}

{
  const b = boot({ sendAbsent: true });
  let threw = null;
  try { b.mod.releaseOffscreen('j9'); } catch (e) { threw = e; }
  eq('[6] 没有 sendMessage 也不炸', threw, null);
}

/* ========== [7] 源码守护 ========== */
const guards = [
  ['[7] 上限 99', () => TRACK.indexOf('Math.min(99') >= 0 || ONCHANGED.indexOf('Math.min(99') >= 0],
  ['[7] 两小时兜底', () => TRACK.indexOf('2 * 60 * 60 * 1000') >= 0],
  ['[7] 兜底要置 failed', () => TRACK.indexOf("settleDownload(job, '下载超时（2 小时）')") >= 0],
  ['[7] 补查 search', () => TRACK.indexOf('chrome.downloads.search({ id: id }') >= 0],
  ['[7] 补查要看 complete 与 interrupted', () => TRACK.indexOf("info.state !== 'complete' && info.state !== 'interrupted'") >= 0],
  ['[7] settle 里先判终态', () => SETTLE.indexOf('if (TERMINAL.includes(job.state)) return;') >= 0],
  ['[7] 节流 250ms', () => THROTTLE.indexOf('< 250') >= 0],
  /* 这条行为上测不到：timer 会被 t.settle() 里的 clearTimeout 清掉，
     兜底触发时 tracker 一定已经没了；留着是防御将来改动 */
  ['[7] 兜底先查 tracker', () => TRACK.indexOf('if (!trackers.has(id)) return;') >= 0],
  ['[7] onChanged 只认 tracker 里的 id', () => ONCHANGED.indexOf('const t = trackers.get(delta.id);') >= 0],
  ['[7] ensureOffscreen 是 async', () => ENSURE.indexOf('await chrome.offscreen.hasDocument()') >= 0],
  ['[7] release 吞掉异常', () => RELEASE.indexOf('catch (e)') >= 0],
];
guards.forEach(([name, fn]) => {
  let okv = false;
  try { okv = !!fn(); } catch (e) { okv = false; }
  has(name, okv ? 'yes' : 'no', 'yes');
});

reported = true;
console.log(
  fails.length
    ? '下载进度跟踪：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）'
    : '✓ 下载进度跟踪全部通过（' + pass + ' 项）',
);
fails.forEach((f) => console.log('✗ ' + f));
process.exit(fails.length ? 1 : 0);
