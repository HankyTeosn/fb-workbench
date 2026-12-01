/* ============================================================================
   06/folder-hook.js —— 跑在 business.facebook.com 的 MAIN world（174 行）
   --------------------------------------------------------------------------
   为什么需要它：Graph API 没有「按商用素材文件夹读资产」的边，文件夹里到底
   有什么只有页面自己的请求知道。所以这里拦 fetch / XHR，从响应 JSON 里抠
   {hash, videoId, name}，postMessage 交给隔离世界。

   错了的表现：素材文件夹读出来是空的（用户以为文件夹里没东西），或者混进
   别的文件夹的素材（建广告时挂错素材）。

   跑法：node tools/verify-m06-folder-hook.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '06/folder-hook.js'), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

const H32 = 'a'.repeat(32);

/* ------------------------------------------------------------------ 沙箱 */

function makeEnv(opts = {}) {
  const posted = [];
  const listeners = [];
  const fetched = [];

  const window = {
    location: opts.href || 'https://business.facebook.com/settings/creative_folders/1234567890/assets',
    postMessage(msg) { posted.push(msg); },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    fetch(input, init) {
      fetched.push({ input, init });
      const body = opts.body || '{"data":[]}';
      const ct = opts.contentType === undefined ? 'application/json' : opts.contentType;
      return Promise.resolve({
        headers: { get: () => ct },
        clone() {
          return { text: () => Promise.resolve(body) };
        },
      });
    },
  };
  /* setTimeout 不参与，钩子是同步注册、异步响应 */

  class XHR {
    constructor() {
      this.headers = {};
      this.responseType = '';
      this.responseText = '';
      this.response = null;
      this.__hooks = [];
    }
    open(method, url) { this.__method = method; this.__url = url; }
    send(body) {
      this.__sent = body;
      /* 模拟 load */
      for (const fn of this.__hooks) fn();
    }
    addEventListener(type, fn) { if (type === 'load') this.__hooks.push(fn); }
  }

  const location = { href: window.location };
  const URL = globalThis.URL;
  const URLSearchParams = globalThis.URLSearchParams;

  new Function('window', 'XMLHttpRequest', 'location', 'URL', 'URLSearchParams', SRC)(
    window, XHR, location, URL, URLSearchParams);

  return { window, XHR, posted, listeners, fetched, postedOf: (type) => posted.filter((m) => m.type === type) };
}

function fireMessage(env, data, source) {
  for (const fn of env.listeners) fn({ data, source: source === undefined ? env.window : source });
}

/* ------------------------------------------------------------------ 用例 */

async function main() {
  /* [1] 初始化 */
  {
    const env = makeEnv();
    const ready = env.postedOf('ready');
    ok('[1] 加载完先发一条 ready', ready.length === 1, JSON.stringify(env.posted));
    eq('[1] ready 带模块标记', ready[0] && ready[0].__m, 'm06cap');
  }

  /* [2] fetch 被包了一层，且返回原来的 Promise */
  {
    const env = makeEnv();
    const p = env.window.fetch('https://x/api', { body: 'x=1' });
    ok('[2] 包装后的 fetch 仍然返回 Promise', p && typeof p.then === 'function');
    await p;
    eq('[2] 原 fetch 真被调了一次', env.fetched.length, 1);
  }

  /* [3] content-type 不是 json / text 就不扫 */
  {
    const env = makeEnv({ contentType: 'image/png', body: JSON.stringify({ hash: H32 }) });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    eq('[3] 图片响应不该被扫', env.postedOf('assets').length, 0);
  }

  /* [4] 从响应里抠出图片 hash */
  {
    const env = makeEnv({ body: JSON.stringify({ data: [{ hash: H32, name: '素材一' }] }) });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const assets = env.postedOf('assets');
    ok('[4] 抠到一条素材', assets.length === 1, JSON.stringify(env.posted));
    eq('[4] hash 原样带出', assets[0] && assets[0].assets[0].hash, H32);
    eq('[4] 名字带出', assets[0] && assets[0].assets[0].name, '素材一');
    eq('[4] 视频 id 为 null', assets[0] && assets[0].assets[0].videoId, null);
    eq('[4] 文件夹 id 从请求体认出来', assets[0] && assets[0].folderIds, ['1234567890']);
  }

  /* [5] 视频：video_id 字段 / __typename */
  {
    const env = makeEnv({
      body: JSON.stringify({
        data: [
          { video_id: '123456789', name: '视频一' },
          { __typename: 'Video', id: '987654321', title: '视频二' },
        ],
      }),
    });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const list = env.postedOf('assets')[0].assets;
    eq('[5] 两条视频', list.length, 2);
    eq('[5] video_id 直接认', list[0].videoId, '123456789');
    eq('[5] __typename=Video 时用 id', list[1].videoId, '987654321');
    eq('[5] title 当名字', list[1].name, '视频二');
    eq('[5] 视频不给 hash', list[0].hash, null);
  }

  /* [6] hash 与 videoId 同时存在时只留 videoId（避免同一条素材被当两次） */
  {
    const env = makeEnv({ body: JSON.stringify({ hash: H32, video_id: '123456789', name: 'x' }) });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const a = env.postedOf('assets')[0].assets[0];
    eq('[6] 两个都有时 hash 置空', a.hash, null);
    eq('[6] videoId 保留', a.videoId, '123456789');
  }

  /* [7] 去重：同一素材出现在两个响应里只发一次 */
  {
    const env = makeEnv({ body: JSON.stringify({ data: [{ hash: H32 }] }) });
    await env.window.fetch('https://x/a', { body: 'creative_folder_ids=1234567890' });
    await env.window.fetch('https://x/b', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const all = env.postedOf('assets').reduce((n, m) => n + m.assets.length, 0);
    eq('[7] 同一条素材只上报一次', all, 1);
  }

  /* [8] total 是累加的 */
  {
    const env = makeEnv({
      body: JSON.stringify({ data: [{ hash: 'a'.repeat(32) }, { hash: 'b'.repeat(32) }] }),
    });
    await env.window.fetch('https://x/1', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const env2 = env;
    eq('[8] 第一次 total 是 2', env2.postedOf('assets')[0].total, 2);
  }

  /* [9] Meta 的防 JSON 劫持前缀 */
  {
    const env = makeEnv({ body: 'for (;;);' + JSON.stringify({ data: [{ hash: H32 }] }) });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    eq('[9] 带 for(;;); 前缀也能解析', env.postedOf('assets').length, 1);
  }

  /* [10] 换行分隔的多段 JSON */
  {
    const env = makeEnv({
      body: [JSON.stringify({ data: [{ hash: 'a'.repeat(32) }] }), JSON.stringify({ data: [{ hash: 'b'.repeat(32) }] })].join('\n'),
    });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const n = env.postedOf('assets').reduce((s, m) => s + m.assets.length, 0);
    eq('[10] 两行都解析出来', n, 2);
  }

  /* [11] 非法 hash（长度不对）不收 */
  {
    const env = makeEnv({ body: JSON.stringify({ data: [{ hash: 'abc' }, { hash: 'z'.repeat(32) }] }) });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    eq('[11] 短 hash 与非 16 进制都不收', env.postedOf('assets').length, 0);
  }

  /* [12] 没有文件夹线索就不扫（不能把整站的响应都上报） */
  {
    const env = makeEnv({ body: JSON.stringify({ data: [{ hash: H32 }] }) });
    await env.window.fetch('https://x/some/other/api', { body: '' });
    await new Promise((r) => setTimeout(r, 10));
    eq('[12] 认不出文件夹时不发素材', env.postedOf('assets').length, 0);
  }

  /* [13] 快照请求：把之前缓存的补发一次 */
  {
    const env = makeEnv({ body: JSON.stringify({ data: [{ hash: H32, name: '缓存' }] }) });
    await env.window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
    await new Promise((r) => setTimeout(r, 10));
    const before = env.posted.length;
    fireMessage(env, { __m: 'm06cap', type: 'snapshotRequest', folderId: '1234567890', requestId: 'r1' });
    eq('[13] 快照请求会补发一条', env.posted.length, before + 1);
    const snap = env.posted[env.posted.length - 1];
    eq('[13] 补发的是缓存内容', snap.assets[0].name, '缓存');
    eq('[13] requestId 带回去', snap.requestId, 'r1');
    eq('[13] folderIds 只有这一个', snap.folderIds, ['1234567890']);
  }

  /* [14] 快照请求的边界 */
  {
    const env = makeEnv();
    const before = env.posted.length;
    fireMessage(env, { __m: 'm06cap', type: 'snapshotRequest', folderId: '123', requestId: 'r' });
    eq('[14] 太短的 folderId 不处理', env.posted.length, before);
    fireMessage(env, { __m: 'm06cap', type: 'snapshotRequest', folderId: '1234567890' }, {});
    eq('[14] 不是本窗口发来的不处理', env.posted.length, before);
    fireMessage(env, { type: 'snapshotRequest', folderId: '1234567890' });
    eq('[14] 没有 __m 的不处理', env.posted.length, before);
    fireMessage(env, null);
    eq('[14] 空消息不炸', env.posted.length, before);
  }

  /* [15] XHR 也被包了 */
  {
    const env = makeEnv();
    const x = new env.XHR();
    x.open('POST', 'https://x/api');
    x.responseText = JSON.stringify({ data: [{ hash: H32, name: 'xhr' }] });
    x.send('creative_folder_ids=1234567890');
    const a = env.postedOf('assets');
    ok('[15] XHR 的响应也被扫到', a.length === 1, JSON.stringify(env.posted));
    eq('[15] 名字来自 XHR 响应', a[0] && a[0].assets[0].name, 'xhr');
  }

  /* [16] XHR 的 responseType=blob 跳过 */
  {
    const env = makeEnv();
    const x = new env.XHR();
    x.open('POST', 'https://x/api');
    x.responseType = 'blob';
    x.send('creative_folder_ids=1234567890');
    eq('[16] blob 响应不扫', env.postedOf('assets').length, 0);
  }

  /* [17] XHR 的 responseType=json 走 JSON.stringify */
  {
    const env = makeEnv();
    const x = new env.XHR();
    x.open('POST', 'https://x/api');
    x.responseType = 'json';
    x.response = { data: [{ hash: H32 }] };
    x.send('creative_folder_ids=1234567890');
    ok('[17] json 响应被扫到', env.postedOf('assets').length === 1, JSON.stringify(env.posted));
  }

  /* [18] 重复注入只初始化一次 */
  {
    const env = makeEnv();
    const before = env.posted.length;
    new Function('window', 'XMLHttpRequest', 'location', 'URL', 'URLSearchParams', SRC)(
      env.window, env.XHR, { href: env.window.location }, globalThis.URL, globalThis.URLSearchParams);
    eq('[18] 第二次注入不再发 ready', env.posted.length, before);
  }

  /* [19] 从 URL 里认文件夹（不是请求体） */
  {
    const env = makeEnv({ body: JSON.stringify({ data: [{ hash: H32 }] }) });
    await env.window.fetch('https://business.facebook.com/api/?creative_folder_id=1234567890', {});
    await new Promise((r) => setTimeout(r, 10));
    const a = env.postedOf('assets');
    ok('[19] 从网址参数也认得出文件夹', a.length === 1, JSON.stringify(env.posted));
    eq('[19] 文件夹 id 正确', a[0] && a[0].folderIds, ['1234567890']);
  }

  /* [20] 读响应体失败不能把页面弄崩，也不能冒出未处理拒绝 */
  {
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);

    const threw = [];
    const window = {
      location: 'https://business.facebook.com/settings/creative_folders/1234567890/assets',
      postMessage() {},
      addEventListener() {},
      fetch() {
        return Promise.resolve({
          headers: { get: () => 'application/json' },
          clone() { return { text: () => Promise.reject(new Error('body 读不出来')) }; },
        });
      },
    };
    class XHR2 { open() {} send() {} addEventListener() {} }
    new Function('window', 'XMLHttpRequest', 'location', 'URL', 'URLSearchParams', SRC)(
      window, XHR2, { href: window.location }, globalThis.URL, globalThis.URLSearchParams);
    try {
      await window.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
      await new Promise((r) => setTimeout(r, 20));
    } catch (e) { threw.push(e); }
    process.off('unhandledRejection', onUnhandled);
    ok('[20] 读 body 失败时钩子不抛', threw.length === 0, String(threw[0] && threw[0].message));
    ok('[20] 也不会留下未处理的拒绝', unhandled.length === 0, unhandled.map(String).join(','));

    /* headers.get 自己抛也不该崩 */
    let threw2 = null;
    const window2 = {
      location: 'https://business.facebook.com/x',
      postMessage() {}, addEventListener() {},
      fetch() {
        return Promise.resolve({
          get headers() { throw new Error('headers 炸了'); },
          clone() { return { text: () => Promise.resolve('{}') }; },
        });
      },
    };
    new Function('window', 'XMLHttpRequest', 'location', 'URL', 'URLSearchParams', SRC)(
      window2, XHR2, { href: window2.location }, globalThis.URL, globalThis.URLSearchParams);
    try {
      await window2.fetch('https://x/api', { body: 'creative_folder_ids=1234567890' });
      await new Promise((r) => setTimeout(r, 20));
    } catch (e) { threw2 = e; }
    ok('[20] headers 抛错时钩子不崩', !threw2, String(threw2 && threw2.message));
  }

  /* [21] 源码守护 */
  {
    ok('[21] 只认 32 位 16 进制 hash', /HASH_RE = \/\^\[0-9a-f\]\{32\}\$\/i/.test(SRC));
    ok('[21] 视频 id 至少 6 位数字', /VID_RE = \/\^\\d\{6,20\}\$\/;/.test(SRC));
    ok('[21] 响应超过 20MB 不扫', /text\.length > 20000000/.test(SRC));
    ok('[21] 递归深度有上限', /depth > 12/.test(SRC) && /depth > 18/.test(SRC));
    ok('[21] 素材条数上限 4000', /out\.length >= 4000/.test(SRC));
    ok('[21] 改响应内容前先 clone', /res\.clone\(\)\.text\(\)/.test(SRC));
  }

  /* -------------------------------------------------------------- 报告 */
  console.log('');
  if (failures.length) {
    for (const f of failures) console.log('✗ ' + f);
    console.log('');
  }
  console.log(`06/folder-hook.js：${pass} 过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => {
  console.error('✗ 脚本自己崩了：', (e && e.stack) || e);
  process.exitCode = 1;
});
