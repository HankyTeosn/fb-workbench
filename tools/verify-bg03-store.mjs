/* bg/03.js 的存储层：load 的三路恢复、两处写入的差别、文件名清洗、探测拦网页。
   这些错了都不报错：存档没恢复、进度条挂在一个已经下完的任务上、
   登录页当成视频存下来（0 字节）、设置改完重启就丢。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'bg', '03.js'), 'utf8').replace(/\r\n/g, '\n');

const fails = [];
let total = 0;
process.on('exit', () => {
  if (fails.length) {
    console.log('\nbg03 存储层：' + fails.length + ' 项失败（共 ' + total + ' 项）');
    process.exitCode = 1;
  } else {
    console.log('✓ bg03 存储层全部通过（' + total + ' 项）');
  }
});

function eq(name, got, want) {
  total++;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) return;
  fails.push(name);
  console.log('✗ ' + name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond) {
  total++;
  if (cond) return;
  fails.push(name);
  console.log('✗ ' + name);
}

function sliceBalanced(signature) {
  const i = SRC.indexOf(signature);
  if (i < 0) throw new Error('切不到：' + signature);
  let depth = 0;
  let started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号不配对：' + signature);
}

const STATE = `
var self = __self;
var chrome = __chrome;
var fetch = __fetch;
var broadcast = __bcast;
var pump = __pump;
let queue = [];
let settings = Object.assign({}, DEFAULTS);
let loaded = false;
let loading = null;
let pumping = false;
const subscribers = new Set();
let timer = null;
`;

const BODY = [
  sliceBalanced('const DEFAULTS = {'),
  'const MAX_RETRY = 3;',
  STATE,
  sliceBalanced('function sanitize('),
  sliceBalanced('function stamp('),
  sliceBalanced('function hostOfUrl('),
  sliceBalanced('function decodeEfg('),
  sliceBalanced('async function load('),
  sliceBalanced('function persist('),
  sliceBalanced('function saveSettings('),
  sliceBalanced('async function probeUrl('),
].join('\n') + `
return {
  load, persist, saveSettings, sanitize, stamp, hostOfUrl, probeUrl,
  dump: () => ({
    queue: queue,
    settings: settings,
    loaded: loaded,
    loading: loading === null ? null : 'promise',
    subscribers: Array.from(subscribers),
  }),
};
`;

function boot(o) {
  const opts = o || {};
  const calls = { sessionGet: [], sessionSet: [], localGet: [], localSet: [], search: [], fetch: [], pump: 0, bcast: 0, dates: [] };
  const store = opts.store || {};
  const chrome = {
    storage: {
      session: {
        get: (keys) => { calls.sessionGet.push(keys); return Promise.resolve(store.session || {}); },
        set: (obj) => { calls.sessionSet.push(obj); return opts.sessionFail ? Promise.reject(new Error('session 挂了')) : Promise.resolve(); },
      },
      local: {
        get: (keys) => { calls.localGet.push(keys); return Promise.resolve(store.local || {}); },
        set: (obj) => { calls.localSet.push(obj); return opts.localFail ? Promise.reject(new Error('local 挂了')) : Promise.resolve(); },
      },
    },
    downloads: {
      search: (q) => {
        calls.search.push(q);
        const reply = (opts.search || {})[q.id];
        if (reply === 'throw') return Promise.reject(new Error('查不动'));
        return Promise.resolve(reply === undefined ? [] : [].concat(reply));
      },
    },
  };
  const self = { FBKit: { fmt: { date: () => (opts.date === undefined ? '2026-11-09' : opts.date) } } };
  const fetchStub = (url, init) => {
    calls.fetch.push({ url, init });
    const r = opts.fetch === undefined ? { status: 200, headers: {} } : opts.fetch;
    if (r === 'throw') return Promise.reject(new Error('网络不通'));
    const headers = r.headers || {};
    return Promise.resolve({
      status: r.status === undefined ? 200 : r.status,
      ok: r.ok === undefined ? true : r.ok,
      headers: { get: (n) => headers[String(n).toLowerCase()] || null },
      text: () => Promise.resolve(r.text === undefined ? '' : r.text),
    });
  };
  const fn = new Function('__chrome', '__self', '__fetch', '__Date', '__pump', '__bcast', '__settings', BODY);
  const mod = fn(
    chrome,
    self,
    fetchStub,
    Date,
    () => { calls.pump++; },
    () => { calls.bcast++; },
    null
  );
  /* 起手把 settings 提到源码里那个 let 上 —— 用 __settings 会多一份副本 */
  return { mod, calls, chrome };
}

/* ══════════════════════════════════════════════════════════
   [1] sanitize
   ══════════════════════════════════════════════════════════ */
{
  const b = boot();
  eq('[1] 空串给兜底名', b.mod.sanitize(''), 'facebook-ad');
  eq('[1] null 给兜底名', b.mod.sanitize(null), 'facebook-ad');
  eq('[1] undefined 给兜底名', b.mod.sanitize(undefined), 'facebook-ad');
  eq('[1] 十一个非法字符都替成空格', b.mod.sanitize('a\\b/c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
  eq('[1] 换行与制表也替掉', b.mod.sanitize('a\r\nb\tc'), 'a b c');
  eq('[1] 连续空格收成一个', b.mod.sanitize('a   b    c'), 'a b c');
  eq('[1] 前后空白去掉', b.mod.sanitize('   甲乙   '), '甲乙');
  eq('[1] 默认截 60 字', b.mod.sanitize('x'.repeat(100)).length, 60);
  eq('[1] 指定长度', b.mod.sanitize('x'.repeat(100), 10).length, 10);
  eq('[1] 截断之后才 trim 完就是空的也给兜底名', b.mod.sanitize('   '), 'facebook-ad');
  eq('[1] 中文不动', b.mod.sanitize('春天的广告'), '春天的广告');
  /*
   * max 传 0 时 `max || 60` 给 60 —— 钉住现状：调用方从来不会传 0，
   * 但真传了就是「以为是 0 结果 60」。
   */
  eq('[1] max 传 0 走默认 60', b.mod.sanitize('y'.repeat(100), 0).length, 60);
  eq('[1] 数字也能转', b.mod.sanitize(12345), '12345');
}

/* ══════════════════════════════════════════════════════════
   [2] stamp / hostOfUrl
   ══════════════════════════════════════════════════════════ */
{
  const b = boot({ date: '2099-12-31' });
  eq('[2] stamp 走共享库', b.mod.stamp(), '2099-12-31');
}

{
  const b = boot();
  eq('[2] 去掉 www 前缀', b.mod.hostOfUrl('https://www.facebook.com/v/1.mp4'), 'facebook.com');
  eq('[2] 没有 www 就原样', b.mod.hostOfUrl('https://video.fbcdn.net/x'), 'video.fbcdn.net');
  eq('[2] 端口会被丢掉（用的是 hostname）', b.mod.hostOfUrl('http://a.com:8080/x'), 'a.com');
  eq('[2] 不是 url 给空串', b.mod.hostOfUrl('随便一段文字'), '');
  eq('[2] 空串给空串', b.mod.hostOfUrl(''), '');
}

/* ══════════════════════════════════════════════════════════
   [3] persist / saveSettings
   ══════════════════════════════════════════════════════════ */
{
  const b = boot();
  b.mod.persist();
  eq('[3] 队列存 session', b.calls.sessionSet.length, 1);
  ok('[3] 存在 m03.queue 下', 'm03.queue' in b.calls.sessionSet[0]);
  eq('[3] 存的是队列本身', Array.isArray(b.calls.sessionSet[0]['m03.queue']), true);
  eq('[3] 不碰 local', b.calls.localSet.length, 0);
}

{
  /* session 写失败不能抛出来 —— 它是缓存，丢了不致命 */
  const b = boot({ sessionFail: true });
  let threw = null;
  let rejected = null;
  const onRej = (e) => { rejected = e; };
  process.once('unhandledRejection', onRej);
  try { b.mod.persist(); } catch (e) { threw = e; }
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  process.removeListener('unhandledRejection', onRej);
  eq('[3] session 写失败不抛', threw, null);
  eq('[3] session 写失败也没有未处理拒绝', rejected, null);
}

{
  const b = boot();
  b.mod.saveSettings();
  eq('[3] 设置存 local', b.calls.localSet.length, 1);
  eq('[3] 同时也写 session', b.calls.sessionSet.length, 1);
  ok('[3] local 里在 m03.settings 下', 'm03.settings' in b.calls.localSet[0]);
  ok('[3] session 里也在 m03.settings 下', 'm03.settings' in b.calls.sessionSet[0]);
  eq('[3] 两边内容一样', b.calls.localSet[0], b.calls.sessionSet[0]);
  ok('[3] 带上了默认值', 'template' in b.calls.localSet[0]['m03.settings']);
}

{
  /* local 写失败要暴露（unhandled rejection 会进 console），不能悄悄吞掉 */
  const b = boot({ localFail: true });
  let caught = null;
  const onRej = (e) => { caught = e; };
  process.once('unhandledRejection', onRej);
  b.mod.saveSettings();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  process.removeListener('unhandledRejection', onRej);
  ok('[3] local 写失败不吞掉', caught && String(caught.message) === 'local 挂了');
}

/* ══════════════════════════════════════════════════════════
   [4] load：并发与幂等
   ══════════════════════════════════════════════════════════ */
{
  const b = boot({ store: { session: { 'm03.queue': [] }, local: {} } });
  const p1 = b.mod.load();
  const p2 = b.mod.load();
  await p1;
  await p2;
  eq('[4] 两个并发只读一次存储', b.calls.sessionGet.length, 1);
  eq('[4] 也只读一次 local', b.calls.localGet.length, 1);
  eq('[4] 标记已加载', b.mod.dump().loaded, true);
}

{
  const b = boot({ store: { session: {}, local: {} } });
  await b.mod.load();
  await b.mod.load();
  eq('[4] 第二次不再读存储', b.calls.sessionGet.length, 1);
  eq('[4] 第二次也不重排 pump', b.calls.pump, 1);
}

/* ══════════════════════════════════════════════════════════
   [5] load：设置的合并顺序
   ══════════════════════════════════════════════════════════ */
{
  const b = boot({
    store: {
      local: { 'm03.settings': { template: '{page}', subfolder: false } },
      session: { 'm03.settings': { template: '{quality}-{date}' }, 'm03.queue': [] },
    },
  });
  await b.mod.load();
  const s = b.mod.dump().settings;
  eq('[5] session 覆盖 local', s.template, '{quality}-{date}');
  eq('[5] local 里 session 没给的留着', s.subfolder, false);
  eq('[5] 两边都没给的用默认', s.concurrency, 2);
  eq('[5] 默认都填满', Object.keys(s).sort(), ['concurrency', 'prefer', 'subfolder', 'template']);
}

{
  const b = boot({ store: { local: { 'm03.settings': { prefer: 'sd' } }, session: {} } });
  await b.mod.load();
  const s = b.mod.dump().settings;
  eq('[5] 只有 local 就用 local', s.prefer, 'sd');
  eq('[5] 别的还是默认', s.template, '{page}-{quality}-{date}');
}

/* ══════════════════════════════════════════════════════════
   [6] load：队列的三路恢复
   ══════════════════════════════════════════════════════════ */
{
  const b = boot({
    store: {
      session: {
        'm03.queue': [
          { id: 'a', state: 'done', downloadId: 7, tabId: 11 },
          { id: 'b', state: 'failed', downloadId: 8 },
        ],
      },
    },
  });
  await b.mod.load();
  const q = b.mod.dump().queue;
  eq('[6] 终态原样留着', q.length, 2);
  eq('[6] done 不动', q[0].state, 'done');
  eq('[6] failed 不动', q[1].state, 'failed');
  eq('[6] 不查 downloads', b.calls.search.length, 0);
  eq('[6] 有 tabId 才订阅', b.mod.dump().subscribers, [11]);
}

{
  /* running 但没 downloadId → 改成 failed，说清让人去核对 */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'running', downloadId: null }] } },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] 没下载号就标失败', it.state, 'failed');
  ok('[6] 说清要人工核对', String(it.error).indexOf('请核对下载记录') >= 0);
  ok('[6] 记了完成时间', it.finishedAt > 0);
  eq('[6] 不查 downloads', b.calls.search.length, 0);
}

{
  /* pending 也没 downloadId → continue，不改状态 */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'pending', downloadId: null }] } },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] pending 没下载号保持原样', it.state, 'pending');
  eq('[6] 不写 error', it.error, undefined);
}

{
  /* running + 有 downloadId，查回 in_progress → 继续跑 */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'running', downloadId: 5 }] } },
    search: { 5: { state: 'in_progress', bytesReceived: 100 } },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] 还在下就继续跟踪', it.state, 'running');
  eq('[6] 查的是那个下载号', b.calls.search[0], { id: 5 });
  eq('[6] 不写完成时间', it.finishedAt, undefined);
}

{
  /* 查回 complete → done */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'running', downloadId: 5 }] } },
    search: { 5: { state: 'complete', fileSize: 900 } },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] 已经下完了', it.state, 'done');
  eq('[6] 清掉错误', it.error, '');
  ok('[6] 记了完成时间', it.finishedAt > 0);
}

{
  /* 查回 interrupted + 有原因 */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'running', downloadId: 5 }] } },
    search: { 5: { state: 'interrupted', error: 'NETWORK_FAILED' } },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] 中断标失败', it.state, 'failed');
  eq('[6] 原因照抄', it.error, 'NETWORK_FAILED');
}

{
  /* 查回空数组（记录被清了） */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'running', downloadId: 5 }] } },
    search: { 5: [] },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] 查不到标失败', it.state, 'failed');
  ok('[6] 说清状态未知', String(it.error).indexOf('原下载状态未知') >= 0);
}

{
  /* 查询本身抛错 → 保留 running，不能当成失败 */
  const b = boot({
    store: { session: { 'm03.queue': [{ id: 'a', state: 'running', downloadId: 5 }] } },
    search: { 5: 'throw' },
  });
  await b.mod.load();
  const it = b.mod.dump().queue[0];
  eq('[6] 查不动也保留 running', it.state, 'running');
  ok('[6] 说清在重新确认', String(it.error).indexOf('正在重新确认') >= 0);
  eq('[6] 不写完成时间', it.finishedAt, undefined);
}

{
  /* 一条都不在的时候不能炸 */
  const b = boot({ store: { session: {} } });
  await b.mod.load();
  eq('[6] 没有存档就是空队列', b.mod.dump().queue, []);
  eq('[6] 没有订阅者', b.mod.dump().subscribers, []);
}

{
  /* 收尾要落盘 + 广播 + 起队列 */
  const b = boot({ store: { session: { 'm03.queue': [{ id: 'a', state: 'done' }] } } });
  await b.mod.load();
  eq('[6] 恢复了就落一次盘', b.calls.sessionSet.length, 1);
  eq('[6] 广播一次', b.calls.bcast, 1);
  eq('[6] 起一次队列', b.calls.pump, 1);
}

{
  /* 同一个 tabId 出现两次只订阅一次 */
  const b = boot({
    store: {
      session: {
        'm03.queue': [
          { id: 'a', state: 'done', tabId: 9 },
          { id: 'b', state: 'done', tabId: 9 },
        ],
      },
    },
  });
  await b.mod.load();
  eq('[6] 同一个标签页只订阅一次', b.mod.dump().subscribers, [9]);
}

/* ══════════════════════════════════════════════════════════
   [7] probeUrl
   ══════════════════════════════════════════════════════════ */
{
  const b = boot({
    fetch: { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-2047/12345678' } },
  });
  const r = (await b.mod.probeUrl('https://v.fbcdn.net/a.mp4?efg=eyJ2ZW5jb2RlX3RhZyI6IkMzLjcyMCJ9')) || {};
  eq('[7] 只取前 2KB', b.calls.fetch[0].init.headers.Range, 'bytes=0-2047');
  eq('[7] 带上 cookie', b.calls.fetch[0].init.credentials, 'include');
  eq('[7] 认得出来', r.ok, true);
  eq('[7] 从 content-range 拿大小', r.size, 12345678);
  eq('[7] url 原样带回', r.url, 'https://v.fbcdn.net/a.mp4?efg=eyJ2ZW5jb2RlX3RhZyI6IkMzLjcyMCJ9');
  eq('[7] 清晰度从 efg 解', r.label, '720P');
}

{
  /* 200 也算正常（服务器不支持 Range 时会直接 200） */
  const b = boot({ fetch: { status: 200, headers: { 'content-type': 'video/mp4' } } });
  const r = (await b.mod.probeUrl('https://v/a.mp4')) || {};
  eq('[7] 200 也认', r.ok, true);
  eq('[7] 没 content-range 就没大小', r.size, null);
  eq('[7] 解不出清晰度就写视频', r.label, '视频');
}

{
  /* 登录页拦掉 */
  const b = boot({ fetch: { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } } });
  const r = await b.mod.probeUrl('https://v/a.mp4');
  eq('[7] html 不算视频', r, null);
}

{
  const b = boot({ fetch: { status: 200, headers: { 'content-type': 'application/json' } } });
  eq('[7] json 不算视频', await b.mod.probeUrl('https://v/a.mp4'), null);
  const b2 = boot({ fetch: { status: 200, headers: { 'content-type': 'text/plain' } } });
  eq('[7] 纯文本也不算', await b2.mod.probeUrl('https://v/a.mp4'), null);
}

{
  const b = boot({ fetch: { status: 404, headers: { 'content-type': 'video/mp4' } } });
  eq('[7] 404 不算视频', await b.mod.probeUrl('https://v/a.mp4'), null);
  const b2 = boot({ fetch: { status: 500, headers: {} } });
  eq('[7] 500 也不算', await b2.mod.probeUrl('https://v/a.mp4'), null);
}

{
  const b = boot({ fetch: 'throw' });
  eq('[7] 网络不通给 null 不抛', await b.mod.probeUrl('https://v/a.mp4'), null);
}

{
  /* content-type 大小写不敏感 */
  const b = boot({ fetch: { status: 200, headers: { 'content-type': 'TEXT/HTML' } } });
  eq('[7] 大写也拦', await b.mod.probeUrl('https://v/a.mp4'), null);
}

{
  /* content-range 格式不对就不给大小，不抛 */
  const b = boot({ fetch: { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-2047/*' } } });
  const r = (await b.mod.probeUrl('https://v/a.mp4')) || {};
  eq('[7] 大小是未知的就不给', r.size, null);
  eq('[7] 但还是认', r.ok, true);
}

/* ══════════════════════════════════════════════════════════
   [8] 守护
   ══════════════════════════════════════════════════════════ */
{
  ok('[8] session 写失败吞掉', SRC.indexOf("chrome.storage.session.set({ 'm03.queue': queue }).catch(() => {});") >= 0);
  ok('[8] local 写失败不吞', SRC.indexOf("chrome.storage.local.set({ 'm03.settings': settings });") >= 0);
  ok('[8] 已加载就不重读', SRC.indexOf('  if (loaded) return;') >= 0);
  ok('[8] 并发只跑一次', SRC.indexOf('  if (loading) return loading;') >= 0);
  ok('[8] 合并顺序 session 覆盖 local', SRC.indexOf("settings = Object.assign({}, DEFAULTS, l['m03.settings'] || {}, s['m03.settings'] || {});") >= 0);
  ok('[8] 查不动保留 running', SRC.indexOf("      it.state = 'running';") >= 0);
  ok('[8] 探测只要 2KB', SRC.indexOf("Range: 'bytes=0-2047'") >= 0);
  ok('[8] 探测带 cookie', SRC.indexOf("credentials: 'include' });") >= 0);
  ok('[8] 200 与 206 都认', SRC.indexOf('if (res.status !== 200 && res.status !== 206) return null;') >= 0);
  ok('[8] 三种内容类型都拦', SRC.indexOf('/text\\/html|application\\/json|text\\/plain/i.test(ct)') >= 0);
  ok('[8] 清洗字符表', SRC.indexOf(".replace(/[\\\\/:*?\"<>|\\r\\n\\t]/g, ' ')") >= 0);
  ok('[8] 空名字兜底', SRC.indexOf("|| 'facebook-ad';") >= 0);
}
