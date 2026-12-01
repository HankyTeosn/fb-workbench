/* 下载执行体的三个函数：
   newJob(item, tabInfo)  —— 造一条队列项
   runDirect(job)         —— 直链：探测 → chrome.downloads → 跟踪
   runStream(job)         —— 流：离屏 → 等 ready → 跟踪 → 释放
   错了的表现都不是报错，是「存下来一个登录页」「文件是 0 字节」「下了一半就断了」。 */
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

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(detail === undefined ? name : name + '：' + detail);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  ok(name, g === w, '期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  const h = String(hay);
  ok(name, h.indexOf(needle) >= 0, JSON.stringify(h.slice(0, 160)) + ' 里没有 ' + JSON.stringify(needle));
}
function lacks(name, hay, needle) {
  ok(name, String(hay).indexOf(needle) < 0, '不该有 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('找不到：' + sig);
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
  throw new Error('括号没配平：' + sig);
}

const NEWJOB = sliceBalanced('function newJob(item, tabInfo) {');
const DIRECT = sliceBalanced('async function runDirect(job) {');
const STREAM = sliceBalanced('async function runStream(job) {');

const drain = async (n) => {
  for (let i = 0; i < (n || 60); i++) await Promise.resolve();
};

function boot(o) {
  const opt = o || {};
  const calls = {
    probe: [], broadcast: 0, download: [], cancel: [], track: [],
    ensure: 0, release: [], kind: [], send: [], names: [],
  };
  const waiters = new Map();
  const hooks = { onDownload: null, onEnsure: null };
  const jobs = {};

  const body = [
    'var seq = __seq;',
    "var TERMINAL = ['done', 'failed', 'canceled'];",
    'var streamWaiters = __waiters;',
    NEWJOB,
    DIRECT,
    STREAM,
    'return { newJob: newJob, runDirect: runDirect, runStream: runStream,',
    '  getSeq: function () { return seq; }, getWaiters: function () { return streamWaiters; } };',
  ].join('\n');

  let mod;
  try {
    mod = new Function(
      '__seq', '__waiters', 'FBStream', 'buildName', 'broadcast', 'chrome',
      'trackDownload', 'ensureOffscreen', 'guessStreamKind', 'releaseOffscreen',
      'Date', 'Math', body
    )(
      opt.seq === undefined ? 0 : opt.seq,
      waiters,
      {
        probeSize: async (u) => {
          calls.probe.push(u);
          if (opt.probeThrows) throw opt.probeThrows;
          return opt.probe === undefined ? { ok: true, size: 0 } : opt.probe;
        },
      },
      (job) => {
        const name = opt.name === undefined ? '文件名 ' + (job.res || '?') : opt.name;
        calls.names.push(name);
        return name;
      },
      () => { calls.broadcast++; },
      {
        downloads: {
          download: async (spec) => {
            calls.download.push(spec);
            if (hooks.onDownload) hooks.onDownload(spec);
            if (opt.downloadThrows) throw opt.downloadThrows;
            return opt.downloadId === undefined ? 777 : opt.downloadId;
          },
          cancel: async (id) => {
            calls.cancel.push(id);
            if (opt.cancelThrows) throw opt.cancelThrows;
          },
        },
        runtime: {
          sendMessage: async (msg) => {
            calls.send.push(msg);
            if (opt.sendThrows) throw opt.sendThrows;
            return null;
          },
        },
      },
      async (job) => {
        calls.track.push(job.id);
        if (opt.trackThrows) throw opt.trackThrows;
      },
      async () => {
        calls.ensure++;
        if (hooks.onEnsure) hooks.onEnsure();
        if (opt.ensureThrows) throw opt.ensureThrows;
      },
      (u) => {
        calls.kind.push(u);
        return 'video';
      },
      (id) => { calls.release.push(id); },
      (() => {
        let now = opt.now === undefined ? 1700000000000 : opt.now;
        return { now: () => now };
      })(),
      (function () {
        let rnd = opt.random === undefined ? 0.123456789 : opt.random;
        const M = Object.create(Math);
        M.random = () => { const v = rnd; rnd = (rnd + 0.000137) % 1; return v; };
        return M;
      })(),
      body === null ? undefined : undefined
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  void jobs;

  return { mod, calls, waiters, hooks };
}

/* ========== [1] newJob ========== */
{
  const b = boot({ seq: 5 });
  const job = b.mod.newJob(
    { url: 'https://x/a.mp4', kind: 'stream', title: '标题', res: '1080P', host: 'x.com' },
    { title: '页面标题', url: 'https://x/page' }
  );

  eq('[1] seq 递增', b.mod.getSeq(), 6);
  eq('[1] seq 记在 job 上', job.seq, 6);
  ok('[1] id 以 j 开头', job.id.indexOf('j') === 0, job.id);
  has('[1] id 带时间戳', job.id, (1700000000000).toString(36));
  eq('[1] url 照抄', job.url, 'https://x/a.mp4');
  eq('[1] kind 照抄', job.kind, 'stream');
  eq('[1] title 照抄', job.title, '标题');
  eq('[1] res 照抄', job.res, '1080P');
  eq('[1] host 照抄', job.host, 'x.com');
  eq('[1] 页面标题', job.pageTitle, '页面标题');
  eq('[1] 页面地址', job.pageUrl, 'https://x/page');
  eq('[1] 初始状态', job.state, 'pending');
  eq('[1] 初始进度', job.progress, 0);
  eq('[1] 初始字节', job.bytes, 0);
  eq('[1] 初始错误', job.error, '');
  eq('[1] 初始名字', job.name, '');
  eq('[1] createdAt', job.createdAt, 1700000000000);
  eq('[1] finishedAt 是 0', job.finishedAt, 0);
  eq('[1] 还没有 downloadId', job.downloadId, null);
}

{
  const b = boot({ seq: 1 });
  const job = b.mod.newJob({ url: 'https://x/b.mp4' }, null);
  eq('[2] kind 缺省是 file', job.kind, 'file');
  eq('[2] title 缺省空串', job.title, '');
  eq('[2] res 缺省空串', job.res, '');
  eq('[2] host 缺省空串', job.host, '');
  eq('[2] 没有 tabInfo 也不炸', job.pageTitle, '');
  eq('[2] 页面地址也空', job.pageUrl, '');
}

{
  const b = boot({ seq: 1 });
  const a = b.mod.newJob({ url: 'u1' }, null);
  const c = b.mod.newJob({ url: 'u1' }, null);
  ok('[3] 两条 id 不一样', a.id !== c.id, a.id + ' vs ' + c.id);
  eq('[3] 同一个 url 也能来两条', b.mod.getSeq(), 3);
}

/* ========== [4] runDirect：正常 ========== */
{
  const b = boot({ probe: { ok: true, size: 1234 } });
  const job = b.mod.newJob({ url: 'https://x/a.mp4', res: '720P' }, null);
  await b.mod.runDirect(job);

  eq('[4] 先探测', b.calls.probe, ['https://x/a.mp4']);
  eq('[4] 探测到大小就记上', job.total, 1234);
  eq('[4] 状态进 saving', job.state, 'saving');
  eq('[4] 起了名字', job.name, '文件名 720P');
  eq('[4] 进度到 5', job.progress, 5);
  eq('[4] 广播了一次', b.calls.broadcast, 1);
  eq('[4] 只发一次下载', b.calls.download.length, 1);
  eq('[4] 下载地址', b.calls.download[0].url, 'https://x/a.mp4');
  eq('[4] 下载文件名', b.calls.download[0].filename, '文件名 720P');
  eq('[4] 重名就换一个', b.calls.download[0].conflictAction, 'uniquify');
  eq('[4] 不弹另存为', b.calls.download[0].saveAs, false);
  eq('[4] 记下 downloadId', job.downloadId, 777);
  eq('[4] 交给跟踪', b.calls.track, [job.id]);
}

/* ========== [5] runDirect：探测说这是网页 ========== */
{
  const b = boot({ probe: { ok: false, reason: 'html' } });
  const job = b.mod.newJob({ url: 'https://x/page' }, null);
  let threw = null;
  try { await b.mod.runDirect(job); } catch (e) { threw = e; }
  ok('[5] 抛错', threw !== null, '没抛');
  has('[5] 说清是网页', threw && threw.message, '该地址返回的是网页而不是视频');
  has('[5] 给出可能的原因', threw && threw.message, '可能需要登录');
  eq('[5] 一次下载都没发', b.calls.download.length, 0);
  eq('[5] 也没广播', b.calls.broadcast, 0);
}

/* ========== [6] runDirect：探测说网页但只是 ok:false 别的 reason ========== */
{
  const b = boot({ probe: { ok: false, reason: 'net' } });
  const job = b.mod.newJob({ url: 'https://x/a.mp4' }, null);
  await b.mod.runDirect(job);
  eq('[6] 别的 reason 不拦', job.state, 'saving');
  eq('[6] 照样下载', b.calls.download.length, 1);
}

/* ========== [7] runDirect：探测返回空 ========== */
{
  const b = boot({ probe: null });
  const job = b.mod.newJob({ url: 'https://x/a.mp4' }, null);
  await b.mod.runDirect(job);
  eq('[7] 探不到也不拦', job.state, 'saving');
  eq('[7] 总量留在 0', job.total, 0);
  eq('[7] 照样下载', b.calls.download.length, 1);
}

/* ========== [8] runDirect：探测期间被取消 ========== */
{
  const b = boot({ probe: { ok: true, size: 9 } });
  const job = b.mod.newJob({ url: 'https://x/a.mp4' }, null);
  job.state = 'canceled';
  await b.mod.runDirect(job);
  eq('[8] 取消后不下载', b.calls.download.length, 0);
  eq('[8] 也不广播', b.calls.broadcast, 0);
  eq('[8] 状态还是取消', job.state, 'canceled');
}

/* ========== [9] runDirect：下载启动期间被取消 ========== */
{
  const b = boot({ probe: { ok: true, size: 9 }, downloadId: 888 });
  const job = b.mod.newJob({ url: 'https://x/a.mp4' }, null);
  b.hooks.onDownload = () => { job.state = 'canceled'; };
  await b.mod.runDirect(job);

  eq('[9] 取消了就撤下载', b.calls.cancel, [888]);
  eq('[9] 撤了就不再跟踪', b.calls.track.length, 0);
  eq('[9] 状态还是取消', job.state, 'canceled');
}

/* ========== [10] runStream：正常 ========== */
{
  const b = boot({});
  const job = b.mod.newJob({ url: 'https://x/a.m3u8', kind: 'stream', res: '1080P' }, null);

  const p = b.mod.runStream(job);
  await drain(20);

  eq('[10] 状态进 streaming', job.state, 'streaming');
  eq('[10] 进度到 2', job.progress, 2);
  eq('[10] 广播了', b.calls.broadcast, 1);
  eq('[10] 起了离屏', b.calls.ensure, 1);
  eq('[10] 猜了流类型', b.calls.kind, ['https://x/a.m3u8']);
  eq('[10] 发了 save 消息', b.calls.send.length, 1);
  eq('[10] 消息类型', b.calls.send[0].type, 'save');
  eq('[10] 消息标记', b.calls.send[0].__t, 'fb-offscreen');
  eq('[10] 带上 jobId', b.calls.send[0].jobId, job.id);
  eq('[10] 带上流类型', b.calls.send[0].kind, 'video');
  eq('[10] 带上地址', b.calls.send[0].url, 'https://x/a.m3u8');
  eq('[10] baseName 去掉了扩展名', b.calls.send[0].baseName, '文件名 1080P');
  eq('[10] 挂上了等待者', b.waiters.has(job.id), true);

  b.waiters.get(job.id).resolve();
  await drain(60);
  await p;

  eq('[10] 交给跟踪', b.calls.track, [job.id]);
  eq('[10] 释放了离屏', b.calls.release, [job.id]);
  eq('[10] 等待者被清掉', b.waiters.has(job.id), false);
}

/* ========== [11] runStream：非 stream 一律按 hls ========== */
{
  const b = boot({});
  const job = b.mod.newJob({ url: 'https://x/a.mp4', kind: 'file' }, null);
  const p = b.mod.runStream(job);
  await drain(20);
  eq('[11] 不去猜类型', b.calls.kind, []);
  eq('[11] kind 是 hls', b.calls.send[0].kind, 'hls');
  b.waiters.get(job.id).resolve();
  await drain(60);
  await p;
}

/* ========== [12] runStream：baseName 去掉 mp4 / m4a ========== */
{
  const b = boot({ name: '片子.MP4' });
  const job = b.mod.newJob({ url: 'https://x/a.mp4', kind: 'stream' }, null);
  const p = b.mod.runStream(job);
  await drain(20);
  eq('[12] 去掉大写扩展名', b.calls.send[0].baseName, '片子');
  b.waiters.get(job.id).resolve();
  await drain(60);
  await p;
}

{
  const b = boot({ name: '音频.m4a' });
  const job = b.mod.newJob({ url: 'https://x/a.m4a', kind: 'stream' }, null);
  const p = b.mod.runStream(job);
  await drain(20);
  eq('[12b] 去掉 m4a', b.calls.send[0].baseName, '音频');
  b.waiters.get(job.id).resolve();
  await drain(60);
  await p;
}

/* ========== [13] runStream：sendMessage 失败 ========== */
{
  const b = boot({ sendThrows: new Error('没这个接收方') });
  const job = b.mod.newJob({ url: 'https://x/a.m3u8', kind: 'stream' }, null);
  let threw = null;
  try { await b.mod.runStream(job); } catch (e) { threw = e; }
  ok('[13] 抛错', threw !== null, '没抛');
  has('[13] 说清是离屏没起来', threw && threw.message, '离屏下载没起来：');
  has('[13] 带上原始原因', threw && threw.message, '没这个接收方');
  eq('[13] 等待者被清掉', b.waiters.has(job.id), false);
  eq('[13] 没交给跟踪', b.calls.track.length, 0);
  eq('[13] 也没释放（没起来就没占用）', b.calls.release.length, 0);
}

/* ========== [14] runStream：起了离屏但被取消 ========== */
{
  const b = boot({});
  const job = b.mod.newJob({ url: 'https://x/a.m3u8', kind: 'stream' }, null);
  const p = b.mod.runStream(job);
  await drain(20);
  job.state = 'canceled';
  b.waiters.get(job.id).resolve();
  await drain(60);
  await p;

  eq('[14] 取消了不跟踪', b.calls.track.length, 0);
  eq('[14] 但要释放离屏', b.calls.release, [job.id]);
}

/* ========== [15] runStream：跟踪抛错也要释放 ========== */
{
  const b = boot({ trackThrows: new Error('丢了') });
  const job = b.mod.newJob({ url: 'https://x/a.m3u8', kind: 'stream' }, null);
  const p = b.mod.runStream(job);
  await drain(20);
  b.waiters.get(job.id).resolve();
  await drain(60);
  let threw = null;
  try { await p; } catch (e) { threw = e; }
  has('[15] 原错抛出去', threw && threw.message, '丢了');
  eq('[15] 仍然释放了离屏', b.calls.release, [job.id]);
}

/* ========== [16] runStream：ensureOffscreen 失败 ========== */
{
  const b = boot({ ensureThrows: new Error('没有 offscreen') });
  const job = b.mod.newJob({ url: 'https://x/a.m3u8', kind: 'stream' }, null);
  let threw = null;
  try { await b.mod.runStream(job); } catch (e) { threw = e; }
  has('[16] 原错抛出去', threw && threw.message, '没有 offscreen');
  eq('[16] 没发消息', b.calls.send.length, 0);
}

/* ========== [17] runStream：状态已经是终态 ========== */
{
  const b = boot({});
  const job = b.mod.newJob({ url: 'https://x/a.m3u8', kind: 'stream' }, null);
  b.hooks.onEnsure = () => { job.state = 'failed'; };
  await b.mod.runStream(job);
  eq('[17] 终态后不发消息', b.calls.send.length, 0);
  eq('[17] 也不挂等待者', b.waiters.size, 0);
}

/* ========== [18] 源码守护 ========== */
{
  const guards = [
    ['[18] 先探测再下载', () => DIRECT.indexOf('await FBStream.probeSize(job.url)') >= 0],
    ['[18] 探测后要复查状态', () => DIRECT.indexOf('if (TERMINAL.includes(job.state)) return;') >= 0],
    ['[18] 网页要拦', () => DIRECT.indexOf("probe.reason === 'html'") >= 0],
    ['[18] 下载要 uniquify', () => DIRECT.indexOf("conflictAction: 'uniquify'") >= 0],
    ['[18] 下载要 saveAs false', () => DIRECT.indexOf('saveAs: false') >= 0],
    ['[18] 启动期取消要撤回', () => DIRECT.indexOf('await chrome.downloads.cancel(id).catch(() => {});') >= 0],
    ['[18] 流先起离屏', () => STREAM.indexOf('await ensureOffscreen();') < STREAM.indexOf('await chrome.runtime.sendMessage(')],
    ['[18] 流先建等待者再发消息', () => STREAM.indexOf('streamWaiters.set(job.id') < STREAM.indexOf('await chrome.runtime.sendMessage(')],
    ['[18] 发消息失败要删等待者', () => STREAM.indexOf('streamWaiters.delete(job.id);\n    throw new Error(\'离屏下载没起来') >= 0],
    ['[18] 等完在 finally 里删', () => /finally \{\s*streamWaiters\.delete\(job\.id\);\s*\}/.test(STREAM)],
    ['[18] 终态要释放离屏', () => STREAM.indexOf('if (TERMINAL.includes(job.state)) { releaseOffscreen(job.id); return; }') >= 0],
    ['[18] 跟踪包在 finally 里', () => /try \{\s*await trackDownload\(job\);\s*\} finally \{\s*releaseOffscreen\(job\.id\);/.test(STREAM)],
    ['[18] 释放的注释还在', () => STREAM.indexOf('早了会把文件截断') >= 0],
    ['[18] newJob 有七种终态注释', () => NEWJOB.indexOf('pending | probing | streaming | saving | done | failed | canceled') >= 0],
  ];
  guards.forEach(([name, fn]) => {
    let r = false;
    try { r = fn(); } catch (e) { r = false; }
    ok(name, r, '源码里没有对应的写法');
  });
}

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n下载执行体：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 下载执行体全部通过（' + pass + ' 项）');
