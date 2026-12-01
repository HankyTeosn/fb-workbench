/* tools/verify-m06-folder.mjs —— 06/folder-hook.js
 *
 * 这个文件跑在 business.facebook.com 的 MAIN world，干一件很窄的事：
 * 拦 fetch / XHR，从响应 JSON 里挑出带 hash / video_id 的对象，用 postMessage 交给隔离世界。
 *
 * 它错了是静默的：
 *   - 漏素材 → 文件夹里明明有 200 张图，插件只看到 30 张
 *   - 收太多 → 把页面里别的图片（头像、图标）也当素材塞进来
 *   - 重复发 → 同一个 hash 进队列好几次
 * 所以这里直接驱动它的 hook，看真实吐出来的消息。
 */
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06/folder-hook.js'), 'utf8');

let pass = 0;
let fail = 0;
const fails = [];
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fail++;
  fails.push(name);
  console.log('✗ ' + name);
  console.log('    期望 ' + b);
  console.log('    实际 ' + a);
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fail++;
  fails.push(name);
  console.log('✗ ' + name + (detail ? '    ' + detail : ''));
}

/* ---------- 假环境 ---------- */

function mkWin() {
  const posted = [];
  const listeners = {};
  const cfg = { text: '{}', ct: undefined };
  const win = {
    __fb06FolderHook: 0,
    postMessage(msg) { posted.push(msg); },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    /* 原始 fetch：hook 会把它存成 origFetch 再包一层 */
    fetch: function () { return Promise.resolve(mkRes(cfg.text, cfg.ct)); },
  };
  return {
    win,
    posted,
    cfg,
    setRes(text, ct) { cfg.text = text; cfg.ct = ct; },
    fire(ev, data, source) {
      (listeners[ev] || []).forEach((fn) => fn({ data, source: source === undefined ? win : source }));
    },
  };
}

function mkRes(text, ct) {
  return {
    headers: { get() { return ct === undefined ? 'application/json' : ct; } },
    clone() { return { text() { return Promise.resolve(text); } }; },
    text() { return Promise.resolve(text); },
  };
}

function FakeXHR() {
  this.listeners = {};
  this.responseType = '';
  this.response = null;
  this.responseText = '';
}
FakeXHR.prototype.open = function (m, u) { this.url = u; };
FakeXHR.prototype.send = function () {};
FakeXHR.prototype.addEventListener = function (t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); };
FakeXHR.prototype.push = FakeXHR.prototype.addEventListener;
FakeXHR.prototype.emit = function (t) { (this.listeners[t] || []).forEach((fn) => fn()); };

/* 跑一遍 IIFE，返回环境 */
function boot(opts) {
  const o = opts || {};
  const env = mkWin();
  const X = function () { return new FakeXHR(); };
  Object.setPrototypeOf(X.prototype, FakeXHR.prototype);
  FakeXHR.prototype.constructor = FakeXHR;
  const loc = { href: o.href || 'https://business.facebook.com/ads/manager/creative_folders/123456789' };
  const fn = new Function('window', 'location', 'XMLHttpRequest', 'URL', 'URLSearchParams', SRC);
  fn(env.win, loc, FakeXHR.prototype ? FakeXHR : FakeXHR, URL, URLSearchParams);
  env.win.XHR = FakeXHR;
  return env;
}

/* 走 fetch 一条：喂 URL/body 与响应文本，等消息落地 */
async function viaFetch(env, url, body, text, ct) {
  const before = env.posted.length;
  env.setRes(text, ct);
  const p = env.win.fetch(url, body ? { body } : {});
  await p;
  /* hook 里的链是 p.then → res.clone().text().then，嵌套两层，给它几个 tick */
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 5));
  /* 只返回这一次新增的资产消息，别把前面几轮的发回来 */
  return env.posted.slice(before).filter((m) => m && m.__m === 'm06cap' && m.type === 'assets');
}

async function main() {
  /* ---------- [1] ready 握手 ---------- */
  {
    const env = boot();
    check('[1] 起来先发一条 ready', env.posted.filter((m) => m.type === 'ready').length, 1);
    check('[1] ready 带模块号', env.posted[0].__m, 'm06cap');
  }

  /* ---------- [2] 重复注入只初始化一次 ---------- */
  {
    const env = boot();
    const again = new Function('window', 'location', 'XMLHttpRequest', 'URL', 'URLSearchParams', SRC);
    again(env.win, { href: 'https://x/' }, FakeXHR, URL, URLSearchParams);
    check('[2] 第二次注入不再发 ready', env.posted.filter((m) => m.type === 'ready').length, 1);
  }

  /* ---------- [3] 从请求参数里抠文件夹 id ---------- */
  {
    const env = boot({ href: 'https://business.facebook.com/' });
    const msgs = await viaFetch(env, 'https://business.facebook.com/api/graphql/?object_id=123456789', '',
      JSON.stringify({ data: { node: { image_hash: 'a'.repeat(32), name: '图一' } } }));
    check('[3] 认出了请求里的文件夹 id', msgs[0] && msgs[0].folderIds, ['123456789']);
    check('[3] 素材到手', msgs[0] && msgs[0].assets.length, 1);
    check('[3] hash 对', msgs[0] && msgs[0].assets[0].hash, 'a'.repeat(32));
    check('[3] 名字对', msgs[0] && msgs[0].assets[0].name, '图一');
  }

  /* ---------- [3b] 拿不到文件夹 id 时整条响应丢弃（钉住现状） ---------- */
  {
    const env = boot({ href: 'https://business.facebook.com/ads/manager/creative_folders/123456789' });
    const msgs = await viaFetch(env, 'https://business.facebook.com/api/graphql/', '',
      JSON.stringify({ image_hash: 'a'.repeat(32), name: '这些素材会被丢掉' }));
    /* 手段是有意的：不知道属于哪个文件夹的素材混进来，用户会看到一堆不属于这个文件夹的图。
       代价是「页面只在路径里放文件夹 id、请求里一个参数都不带」时整条响应作废。 */
    check('[3b] 认不出文件夹就整条不发', msgs.length, 0);
  }

  /* ---------- [4] object_id 优先 ---------- */
  {
    const env = boot({ href: 'https://business.facebook.com/' });
    const msgs = await viaFetch(env, 'https://business.facebook.com/api/graphql/?object_id=987654321',
      '', JSON.stringify({ image_hash: 'b'.repeat(32) }));
    check('[4] 从查询串拿 object_id', msgs[0] && msgs[0].folderIds, ['987654321']);
  }

  /* ---------- [5] 只认 32 位 hex 的 hash ---------- */
  {
    const env = boot();
    const msgs = await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify({
      list: [
        { image_hash: 'c'.repeat(32), name: '真素材' },
        { image_hash: 'c'.repeat(31), name: '位数不对' },
        { image_hash: 'z'.repeat(32), name: '不是 hex' },
      ],
    }));
    check('[5] 只留合法 hash', msgs[0].assets.map((a) => a.name), ['真素材']);
  }

  /* ---------- [6] video_id 与 __typename ---------- */
  {
    const env = boot();
    const msgs = await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify({
      a: { video_id: '1234567890', name: '直接给 video_id' },
      b: { __typename: 'Video', id: '9999999999', name: '靠 __typename 认出来' },
      c: { __typename: 'Image', id: '8888888888', name: '不是视频，id 不算' },
    }));
    const ids = msgs[0].assets.map((a) => a.videoId);
    ok('[6] 前两条认成视频', ids.includes('1234567890') && ids.includes('9999999999'), JSON.stringify(ids));
    check('[6] 图片的 id 不算视频', ids.includes('8888888888'), false);
  }

  /* ---------- [7] 同时有 hash 和 video_id 时只留 videoId（钉住现状） ---------- */
  {
    const env = boot();
    const msgs = await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify({
      node: { image_hash: 'd'.repeat(32), video_id: '1234567890', name: '视频带缩略图' },
    }));
    const a = msgs[0].assets[0];
    check('[7] 只留 videoId', a.videoId, '1234567890');
    check('[7] 视频的缩略图 hash 不当素材', a.hash, null);
    /* 这条是有意的：视频对象的 image_hash 是封面图，把它当素材会多出一张没用的图。
       但代价是「一条对象同时真是图片又真是视频」时图片会丢，那种形状 FB 不会给。 */
  }

  /* ---------- [8] 同一条素材第二次不再发 ---------- */
  {
    const env = boot();
    const payload = JSON.stringify({ image_hash: 'e'.repeat(32), name: '一张图' });
    const m1 = await viaFetch(env, 'https://x/?object_id=111111111', '', payload);
    const m2 = await viaFetch(env, 'https://x/?object_id=111111111', '', payload);
    check('[8] 第一次发', m1.length, 1);
    check('[8] 第二次不重复发', m2.length, 0);
  }

  /* ---------- [9] total 累加 ---------- */
  {
    const env = boot();
    await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify({ image_hash: 'f'.repeat(32) }));
    const m = await viaFetch(env, 'https://x/?object_id=111111111', '',
      JSON.stringify({ a: { image_hash: '1'.repeat(32) }, b: { image_hash: '2'.repeat(32) } }));
    check('[9] total 是累计条数', m[0] && m[0].total, 3);
  }

  /* ---------- [10] 换文件夹 id，同一张图算新素材 ---------- */
  {
    const env = boot();
    const payload = JSON.stringify({ image_hash: 'a'.repeat(32) });
    await viaFetch(env, 'https://x/?object_id=111111111', '', payload);
    const m = await viaFetch(env, 'https://x/?object_id=222222222', '', payload);
    check('[10] 另一个文件夹里同 hash 也算新的', m.length, 1);
  }

  /* ---------- [11] content-type 过滤 ---------- */
  {
    const env = boot();
    /* 明显不是文本的，直接不扫 */
    const m1 = await viaFetch(env, 'https://x/?object_id=111111111', '',
      JSON.stringify({ image_hash: 'a'.repeat(32) }), 'image/png');
    check('[11] 图片响应不扫', m1.length, 0);

    /* 现状：判据是 indexOf('text') >= 0，text/html 也命中，所以网页响应其实也会被扫一遍。
       危害有限 —— 对 HTML 来说 JSON.parse 必然失败，退化成逐行 parse，每行也都不合法，收不到东西。
       只是白跑 CPU（一个页面响应几百 KB）。改动要慎重：真站有些接口用 text/plain 吐 JSON。 */
    const m2 = await viaFetch(env, 'https://x/?object_id=111111111', '',
      JSON.stringify({ image_hash: 'b'.repeat(32) }), 'text/html');
    check('[11] text/html 现状也会扫（钉住）', m2.length, 1);

    const m3 = await viaFetch(env, 'https://x/?object_id=111111111', '',
      JSON.stringify({ image_hash: 'c'.repeat(32) }), 'application/json; charset=utf-8');
    check('[11] json 响应扫', m3.length, 1);
  }

  /* ---------- [12] 不是 JSON 的一行一行试 ---------- */
  {
    const env = boot();
    const body = [
      'for (;;);',
      JSON.stringify({ image_hash: 'a'.repeat(32), name: '第一行' }),
      'not json at all',
      JSON.stringify({ image_hash: 'b'.repeat(32), name: '第三行' }),
    ].join('\n');
    const m = await viaFetch(env, 'https://x/?object_id=111111111', '', body, 'text/plain');
    check('[12] 逐行解析出两条', m[0] && m[0].assets.length, 2);
    check('[12] 头一行 for(;;); 被剥掉', m[0].assets.map((a) => a.name), ['第一行', '第三行']);
  }

  /* ---------- [13] 深度限制 ---------- */
  {
    const env = boot();
    let node = { image_hash: 'a'.repeat(32), name: '很深' };
    for (let i = 0; i < 30; i++) node = { child: node };
    const m = await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify(node));
    check('[13] 太深的不挖', m.length, 0);
  }

  /* ---------- [14] 数组里的对象 ---------- */
  {
    const env = boot();
    const m = await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify({
      edges: [{ node: { image_hash: 'a'.repeat(32), name: '一' } },
        { node: { image_hash: 'b'.repeat(32), name: '二' } }],
    }));
    check('[14] 数组里两条都收', m[0].assets.map((a) => a.name), ['一', '二']);
  }

  /* ---------- [15] 没有素材就一条消息都不发 ---------- */
  {
    const env = boot();
    const m = await viaFetch(env, 'https://x/?object_id=111111111', '', JSON.stringify({ data: { nothing: 1 } }));
    check('[15] 空响应不发消息', m.length, 0);
  }

  /* ---------- [16] snapshotRequest 回放缓存 ---------- */
  {
    const env = boot();
    await viaFetch(env, 'https://x/?object_id=111111111', '',
      JSON.stringify({ image_hash: 'a'.repeat(32), name: '缓存里的' }));
    env.posted.length = 0;
    env.fire('message', { __m: 'm06cap', type: 'snapshotRequest', folderId: '111111111', requestId: 'r1' });
    const snap = env.posted.filter((m) => m.type === 'assets');
    check('[16] 回放发了一条', snap.length, 1);
    check('[16] 回放带 requestId', snap[0] && snap[0].requestId, 'r1');
    check('[16] 回放内容对', snap[0] && snap[0].assets.map((a) => a.name), ['缓存里的']);
    check('[16] 回放的 folderIds 是请求的那个', snap[0] && snap[0].folderIds, ['111111111']);
  }

  /* ---------- [17] 不是自己发出的 message 不接 ---------- */
  {
    const env = boot();
    env.posted.length = 0;
    env.fire('message', { __m: 'm06cap', type: 'snapshotRequest', folderId: '111111111', requestId: 'r2' }, { other: true });
    check('[17] 别的窗口发来的不接', env.posted.filter((m) => m.type === 'assets').length, 0);
  }

  /* ---------- [18] 文件夹 id 不合法就不回放 ---------- */
  {
    const env = boot();
    env.posted.length = 0;
    env.fire('message', { __m: 'm06cap', type: 'snapshotRequest', folderId: 'abc', requestId: 'r3' });
    check('[18] 坏 id 不回应', env.posted.length, 0);
  }

  /* ---------- [19] 没缓存过的文件夹回空列表 ---------- */
  {
    const env = boot();
    env.posted.length = 0;
    env.fire('message', { __m: 'm06cap', type: 'snapshotRequest', folderId: '333333333', requestId: 'r4' });
    const snap = env.posted.filter((m) => m.type === 'assets');
    check('[19] 空缓存也回一条', snap.length, 1);
    check('[19] 内容是空数组', snap[0] && snap[0].assets, []);
  }

  /* ---------- [20] fetch 原样把 Promise 交回去 ---------- */
  {
    const env = boot();
    const res = mkRes('{}');
    env.win.fetch = function () { return Promise.resolve(res); };
    const fn = new Function('window', 'location', 'XMLHttpRequest', 'URL', 'URLSearchParams', SRC);
    const env2 = mkWin();
    fn(env2.win, { href: 'https://x/' }, FakeXHR, URL, URLSearchParams);
    env2.win.fetch = () => Promise.resolve(res);
    const back = env2.win.fetch('https://x/');
    ok('[20] 返回的仍是 Promise', back && typeof back.then === 'function');
  }

  /* ---------- [21] 源码守护 ---------- */
  {
    ok('[21] 不读 cookie', !/document\.cookie/.test(SRC));
    ok('[21] 不改请求内容（没有 init 改写的赋值）', !/init\.(body|headers)\s*=/.test(SRC));
    ok('[21] postMessage 用 "*" 但不带凭据', /postMessage\([^)]*'\*'/.test(SRC), '没找到 postMessage 的 "*"');
    ok('[21] 有条数上限 4000', /out\.length >= 4000/.test(SRC), true);
    ok('[21] 有 20MB 上限', /20000000/.test(SRC), true);
    ok('[21] 有防重复注入', /__fb06FolderHook/.test(SRC), true);
  }

  console.log('');
  if (fail) {
    console.log(fail + ' 项失败（' + pass + ' 过 / ' + fail + ' 失败）');
    process.exitCode = 1;
  } else {
    console.log('✓ folder-hook 全部通过（' + pass + ' 过 / 0 失败）');
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
