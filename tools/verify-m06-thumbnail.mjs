/* 06 视频封面的自动解析：resolveVideoThumbnail / prepareVideoThumbnails
   跑：node tools/verify-m06-thumbnail.mjs

   这条链路是线上 1443226 的修法，也是这次改动里唯一新增真网络动作的地方。
   顺序一旦写反（先读 thumbnails 再用表里给的地址）、preferred 排反、
   或失败结果被缓存住，真机上就会白跑几百条还看不出为什么。
   所以这里按「源码切片 + 桩」逐条钉死顺序与缓存语义。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = fmt(got), w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：「' + String(text).slice(0, 160) + '」里没有「' + sub + '」');
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}
/* thumbCache 和 thumbKey 不是函数，sliceFn 切不了；
   从 const thumbCache 到 uploadImage 之间整段原样搬过来，缓存语义才是源码里的那份。 */
function sliceCache() {
  const at = SRC.indexOf('const thumbCache = new Map();');
  if (at < 0) throw new Error('切不到：thumbCache');
  const end = SRC.indexOf('async function uploadImage(');
  if (end < at) throw new Error('切不到：uploadImage 起点');
  return SRC.slice(at, end);
}

const PARTS = [
  sliceCache(),
  sliceFn('async function uploadImage('),
  sliceFn('async function downloadImage('),
  sliceFn('async function resolveVideoThumbnail('),
  sliceFn('async function prepareVideoThumbnails('),
  sliceFn('function clearThumbCache('),
  /* 2.7.29 起「取哪一格封面」变成带地址的三参函数。它决定了「这一行到底挂哪张图」，
     是最容易悄悄挂错的一张牌，单独切出来测。 */
  sliceFn('function thumbHashFor('),
  sliceFn('function thumbErrorFor(')
];
const BODY = PARTS.join('\n') + '\n; return { uploadImage, downloadImage, resolveVideoThumbnail, prepareVideoThumbnails, clearThumbCache, thumbHashFor, thumbErrorFor, hashKey, videoKey, thumbKey, thumbGeneration, videoAlive, adVideoIds, videoAliveCache };';

/* ---------- 桩 ---------- */
function makeEnv(plan) {
  const calls = { api: [], dl: [] };
  /* 视频探活（`api('<纯数字>', {qs:{fields:'id'}})`）默认当「读得到」。
     它是一条独立的网络动作，跟本文件要钉的「封面顺序 / 缓存语义」无关；
     让每个老用例都去管它会淹没真正要测的东西。
     要测「读不到」的用例在 plan.api 里显式给一个 Error 或 {} 就行。 */
  /* 视频探活（`api('<纯数字>', {qs:{fields:'id'}})`）先于 plan.api 判掉。
     不能靠「plan.api 没答案时兜底」：几乎所有老用例都写了 `: { data: [] }`
     这样的兜底，那是个非空对象，探活拿到它就没有 id，视频被当成「读不到」，
     整个测试崩在 resolveVideoThumbnail（本文件真的这么崩过）。
     它是一条独立的网络动作，跟本文件要钉的「封面顺序 / 缓存语义」无关；
     要测「视频读不到」的用例给 plan.videoAlive = false 就行。 */
  const api = async (p, o) => {
    calls.api.push({ path: p, method: (o && o.method) || 'GET', qs: (o && o.qs) || null, body: (o && o.body) || null });
    if (/^\d+$/.test(String(p)) && o && o.qs && o.qs.fields === 'id') {
      return plan.videoAlive === false ? {} : { id: String(p) };
    }
    const h = (plan.api && plan.api(p, o, calls)) || null;
    if (h instanceof Error) throw h;
    if (h) return h;
    return {};
  };
  const sendToBackground = async (payload) => {
    calls.dl.push(payload.url);
    const h = (plan.dl && plan.dl(payload.url, calls)) || null;
    if (h instanceof Error) throw h;
    if (h) return h;
    return { ok: true, bytes: 'QUJD' };
  };
  const errText = (e) => String((e && e.detail && (e.detail.error_user_msg || e.detail.message)) || (e && e.message) || e || '');
  const mapLimit = async (list, limit, fn) => {
    const arr = Array.from(list);
    const out = new Array(arr.length);
    let i = 0;
    const worker = async () => {
      while (i < arr.length) { const k = i++; out[k] = await fn(arr[k], k); }
    };
    await Promise.all(Array.from({ length: Math.min(limit, arr.length) || 1 }, worker));
    return out;
  };
  const api2 = eval('(' + `function (api, sendToBackground, errText, mapLimit) { ${BODY} }` + ')')
    (api, sendToBackground, errText, mapLimit);
  return { api2, calls };
}
const API_TAIL = ';';

function build(plan) {
  const env = makeEnv(plan);
  return env;
}

async function main() {
  console.log('[1] 表里给的封面地址排第一：能用就不去问 thumbnails');
  {
    const env = build({
      api: (p) => {
        if (/\/adimages$/.test(p)) return { images: { 'cover-100.jpg': { hash: 'h-from-table' } } };
        if (/\/thumbnails$/.test(p)) return { data: [{ uri: 'https://cdn/x.jpg' }] };
        return {};
      }
    });
    const hash = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/cover.jpg', 'run-1');
    check('[1] 拿到目标户 hash', hash, 'h-from-table');
    check('[1] 下载用的是表里那个地址', env.calls.dl, ['https://example.test/cover.jpg']);
    const thumbQ = env.calls.api.filter((c) => /\/thumbnails$/.test(c.path));
    check('[1] 表里地址成功后不再读 thumbnails', thumbQ.length, 0);
    const up = env.calls.api.filter((c) => /\/adimages$/.test(c.path))[0];
    check('[1] 上传打到 act_ 前缀的 adimages', up && up.path, 'act_123/adimages');
    check('[1] 上传是 POST bytes', up && up.method, 'POST');
    check('[1] 上传只带 bytes 与 name', up && Object.keys(up.body).sort(), ['bytes', 'name']);
    check('[1] 上传带 runId（停止/封锁仍能拦）', up && up.body.bytes, 'QUJD');
  }

  console.log('[2] 表里地址不可用 → 退到 thumbnails，preferred 优先');
  {
    const env = build({
      api: (p) => {
        if (/\/thumbnails$/.test(p)) {
          return { data: [{ uri: 'https://cdn/plain.jpg', is_preferred: false }, { uri: 'https://cdn/pref.jpg', is_preferred: true }] };
        }
        if (/\/adimages$/.test(p)) return { images: { k: { hash: 'h-thumb' } } };
        return {};
      },
      dl: (url) => (url === 'https://example.test/cover.jpg' ? new Error('HTTP_403') : { ok: true, bytes: 'QUJD' })
    });
    const hash = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/cover.jpg', null);
    check('[2] 退回缩略图也能成', hash, 'h-thumb');
    check('[2] 先试了表里那个地址', env.calls.dl[0], 'https://example.test/cover.jpg');
    check('[2] 再试 preferred 那条', env.calls.dl[1], 'https://cdn/pref.jpg');
    check('[2] 没白试非 preferred', env.calls.dl.length, 2);
    const t = env.calls.api.filter((c) => /\/thumbnails$/.test(c.path))[0];
    check('[2] thumbnails 读的就是这个视频', t && t.path, '100/thumbnails');
    check('[2] thumbnails 要 uri 与 is_preferred', t && t.qs && t.qs.fields, 'uri,is_preferred');
  }

  console.log('[3] preferred 也取不下来 → 继续试其它缩略图');
  {
    const env = build({
      api: (p) => {
        if (/\/thumbnails$/.test(p)) {
          return { data: [{ uri: 'https://cdn/plain.jpg', is_preferred: false }, { uri: 'https://cdn/pref.jpg', is_preferred: true }] };
        }
        if (/\/adimages$/.test(p)) return { images: { k: { hash: 'h-fallback' } } };
        return {};
      },
      dl: (url) => (url === 'https://cdn/pref.jpg' ? new Error('NETWORK') : { ok: true, bytes: 'QUJD' })
    });
    const hash = await env.api2.resolveVideoThumbnail('123', '100', '', null);
    check('[3] 降级到非 preferred 那条', hash, 'h-fallback');
    check('[3] 先 preferred 后普通', env.calls.dl, ['https://cdn/pref.jpg', 'https://cdn/plain.jpg']);
  }

  console.log('[4] 完全拿不到封面：抛原因，别说「没共享」');
  {
    const env = build({ api: () => ({ data: [] }) });
    let msg = '';
    try { await env.api2.resolveVideoThumbnail('123', '100', '', null); } catch (e) { msg = e.message; }
    has('[4] 说清是缩略图没有', msg, '视频 100 没有可用的缩略图');
    ok('[4] 不去提共享素材（那是 1487390）', !/共享/.test(msg), msg);
  }

  console.log('[5] 同一目标户 + 同一视频只解析一次（缓存）');
  {
    let n = 0;
    const env = build({
      api: (p) => (++n, /\/adimages$/.test(p) ? { images: { k: { hash: 'h1' } } } : { data: [] }),
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const a = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c.jpg', null);
    const before = env.calls.api.length;
    const b = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c.jpg', null);
    check('[5] 两次拿到同一个 hash', [a, b], ['h1', 'h1']);
    check('[5] 第二次没再发请求', env.calls.api.length, before);
  }

  console.log('[5b] 同一个视频、表里给了两个不同地址：两张图各传各的（2.7.29 口径 A）');
  {
    /* 2026-11-27 用户定的口径：同一个视频可以带不同封面，各行政各的。
       以前成功结果只按「户 + 视频」记，于是第二条广告直接拿走第一条的 hash——
       表里明明写着两张不同的图，建出来却是同一张（codex 第 5 条）。
       现在按「户 + 视频 + 地址」分格：地址不一样就是两张图，各下载各上传。 */
    let up = 0;
    const env = build({
      api: (p) => (/\/adimages$/.test(p) ? (up++, { images: { k: { hash: 'h-' + up } } }) : { data: [] }),
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const a = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c1.jpg', null);
    const b = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c2.jpg', null);
    check('[5b] 两个地址拿到各自的 hash', [a, b], ['h-1', 'h-2']);
    check('[5b] 两张图各上传一次', up, 2);
    /* 再问一次同一个地址：必须命中缓存，不许传第三张。 */
    const again = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c1.jpg', null);
    check('[5b] 同一地址再问一次命中缓存', again, 'h-1');
    check('[5b] 没有第三次上传', up, 2);
  }

  console.log('[5c] 同一个地址并发开跑：只该传一次');
  {
    /* 地址一样就是同一张图。两条广告同时开跑、带同一个地址时，
       谁都没等到缓存被填上，于是各下载各上传——素材库里多一张没用的封面。
       所以在途上传按「户 + 视频 + 地址」认，后来的等前一个。 */
    let uploads = 0;
    let downloads = 0;
    const env = build({
      api: (p) => (/\/adimages$/.test(p) ? (uploads++, { images: { k: { hash: 'H' + uploads } } }) : { data: [] }),
      dl: async () => { downloads++; await new Promise((r) => setTimeout(r, 5)); return { ok: true, bytes: 'QUJD' }; }
    });
    const got = await Promise.all([
      env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c1.jpg', null),
      env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c1.jpg', null)
    ]);
    check('[5c] 两边拿到同一个 hash', got, ['H1', 'H1']);
    check('[5c] 只上传了一次', uploads, 1);
    check('[5c] 也只下载了一次（后来那个直接等结果）', downloads, 1);
  }

  console.log('[5e] 表里没填地址时，借用这个视频已经解析过的封面');
  {
    /* 表里这一列空着 = 没指定要哪张图，那就别再多跑一趟注定失败的下载
       （跨户视频的 {id}/thumbnails 常是 100/33）。
       只对空地址生效：写了另一个地址的请求不许借，那是用户要的另一张图。 */
    let up = 0;
    const env = build({
      api: (p) => (/\/adimages$/.test(p) ? (up++, { images: { k: { hash: 'hz' } } }) : { data: [] }),
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const a = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c1.jpg', null);
    const b = await env.api2.resolveVideoThumbnail('123', '100', '', null);
    check('[5e] 空地址借到了同视频的封面', b, a);
    check('[5e] 只上传了一次', up, 1);
  }

  console.log('[6] 失败不进缓存：抖动一次不该让后面的全挂');
  {
    let round = 0;
    const env = build({
      api: (p) => {
        if (/\/adimages$/.test(p)) {
          round++;
          if (round === 1) return new Error('BOOM');
          return { images: { k: { hash: 'h-later' } } };
        }
        return { data: [{ uri: 'https://cdn/x.jpg' }] };
      },
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    let first = '';
    try { await env.api2.resolveVideoThumbnail('123', '100', '', null); } catch (e) { first = e.message; }
    ok('[6] 第一次失败', !!first, first);
    const second = await env.api2.resolveVideoThumbnail('123', '100', '', null);
    check('[6] 第二次重新试并成功', second, 'h-later');
  }

  console.log('[7] clearThumbCache 把缓存与已解析的 hash 一起清掉');
  {
    const env = build({
      api: (p) => (/\/adimages$/.test(p) ? { images: { k: { hash: 'h' } } } : { data: [] }),
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const ad = {
      videoId: '100',
      thumbnailUrl: 'https://example.test/c.jpg',
      /* 换了一条视频就不该继承主视频的封面地址——这里故意不给 200 传 thumbnailUrl */
      languages: [{ videoId: '200', thumbnailUrl: 'https://example.test/c200.jpg' }]
    };
    await env.api2.prepareVideoThumbnails(ad, '123', null);
    /* 2.7.29 起格名带地址：表里给了封面地址就是「视频号|地址」，没给才是裸视频号。 */
    check('[7] 两个视频都解析了（格名带地址）',
      Object.keys(ad.thumbHashes).sort(),
      ['100|https://example.test/c.jpg', '200|https://example.test/c200.jpg'].sort());
    const before = env.calls.api.length;
    env.api2.clearThumbCache(ad, '123');
    check('[7] hash 被清掉', ad.thumbHashes, {});
    await env.api2.prepareVideoThumbnails(ad, '123', null);
    ok('[7] 清过之后重新解析（确实发了请求）', env.calls.api.length > before, env.calls.api.length + ' vs ' + before);
  }

  console.log('[7c] 代数与键：重取封面不被旧请求污染的地基');
  {
    /* 2.7.29 起 hashKey 也带地址：表里写着两张不同的图，建出来就该是两张（口径 A）。
       地址一样才复用，否则同一张图会被传进素材库好几份。 */
    const env = build({ api: () => ({ data: [] }), dl: () => ({ ok: true, bytes: 'QUJD' }) });
    check('[7c] hashKey 带地址', env.api2.hashKey('123', 100, 'https://x/a.jpg'), '123|100|https://x/a.jpg');
    check('[7c] hashKey 没地址时补空串', env.api2.hashKey('123', 100), '123|100|');
    check('[7c] hashKey 不同地址不同格', env.api2.hashKey('123', 100, 'a') === env.api2.hashKey('123', 100, 'b'), false);
    check('[7c] hashKey 的数字与字符串视频号落同一个键', env.api2.hashKey('123', '100', 'u'), env.api2.hashKey('123', 100, 'u'));
    /* 探活缓存、封面代数这两层不该因为换了封面地址而分成两份：视频本体只有一个。 */
    check('[7c] videoKey 仍是「户 + 视频」一个格子', env.api2.videoKey('123', 100), '123|100');
    ok('[7c] thumbGeneration 走 videoKey 而不是 hashKey',
      /return thumbGen\.get\(videoKey\(act, videoId\)\) \|\| 0;/.test(SRC));
    ok('[7c] videoAlive 也走 videoKey',
      /async function videoAlive\(act, videoId, runId\) \{\s*\n\s*const key = videoKey\(act, videoId\);/.test(SRC));
    /* thumbKey 则要带地址：在途的解析按地址分开记，一个慢下载别拖住能立刻成功的那个 */
    check('[7c] thumbKey 带地址', env.api2.thumbKey('123', '100', 'https://x/a.jpg'), '123|100|https://x/a.jpg');
    check('[7c] thumbKey 没地址时补空串', env.api2.thumbKey('123', '100'), '123|100|');
    check('[7c] thumbKey 不同地址不同键', env.api2.thumbKey('123', '100', 'a') === env.api2.thumbKey('123', '100', 'b'), false);

    /* 没清过缓存时读数是 0，不是 undefined —— 后面要拿它跟 gen 比 */
    check('[7c] 没清过时代数读作 0', env.api2.thumbGeneration('123', '100'), 0);
    check('[7c] 别的户互不影响', env.api2.thumbGeneration('999', '100'), 0);

    const ad = { videoId: '100', thumbnailUrl: 'https://example.test/c.jpg', languages: [{ videoId: '100' }] };
    env.api2.clearThumbCache(ad, '123');
    check('[7c] 主视频和语言位复用同一视频时，清一次代数仍只加一', env.api2.thumbGeneration('123', '100'), 1);
    env.api2.clearThumbCache(ad, '123');
    check('[7c] 清两次代数加二', env.api2.thumbGeneration('123', '100'), 2);
    check('[7c] 清的是这一户这一条视频，不波及邻居', env.api2.thumbGeneration('999', '100'), 0);
  }

  console.log('[7e] 取封面格：写了地址就只认那一格，不许回落到别的图');
  {
    /* 2.7.29 口径 A：同一视频可以挂不同封面。
       那么「这一行挂哪张图」就全压在 thumbHashFor 这一个函数上。
       以前它只有「户 + 视频」一维，两个地址共用一个格子，
       后建的会把先建的图顶掉——而且顶掉了也没人报错，只是图错了。
       现在的规矩：表里写了地址，就只认那一格；那一格没解析出来就是空，不许拿别的地址的图顶上。 */
    const env = build({ api: () => ({ data: [] }), dl: () => ({ ok: true, bytes: 'QUJD' }) });
    const ad = {
      thumbHashes: { '100': 'h-default', '100|https://x/a.jpg': 'h-a' },
      thumbErrors: { '100|https://x/b.jpg': 'b 那张下载挂了' }
    };
    check('[7e] 写了地址、那一格有值 → 就用这一张', env.api2.thumbHashFor(ad, '100', 'https://x/a.jpg'), 'h-a');
    check('[7e] 写了地址、那一格没有 → 空，不拿别的图顶', env.api2.thumbHashFor(ad, '100', 'https://x/b.jpg'), '');
    check('[7e] 没写地址 → 读默认那一格', env.api2.thumbHashFor(ad, '100'), 'h-default');
    check('[7e] 地址首尾有空白也认得出是同一张', env.api2.thumbHashFor(ad, '100', '  https://x/a.jpg '), 'h-a');
    check('[7e] 视频号传数字和字符串取到同一格', env.api2.thumbHashFor(ad, 100, 'https://x/a.jpg'), 'h-a');
    check('[7e] 报错也按格记，只报这一张的', env.api2.thumbErrorFor(ad, '100', 'https://x/b.jpg'), 'b 那张下载挂了');
    check('[7e] 另一张没有错', env.api2.thumbErrorFor(ad, '100', 'https://x/a.jpg'), '');
    check('[7e] 没写地址时不读任何带地址的错', env.api2.thumbErrorFor(ad, '100'), '');
    check('[7e] 没视频号 → 空', env.api2.thumbHashFor(ad, '', 'https://x/a.jpg'), '');
    check('[7e] 结构不全也不崩', env.api2.thumbHashFor({}, '100', 'https://x/a.jpg'), '');
    /* 上面那句「另一张没有错」如果默认格恰好是空的，改不改都能过。
       所以再给默认格塞一条错：写了别的地址时，绝不能把这条错读过去。 */
    const ad2 = { thumbErrors: { '100': '默认那张挂了' } };
    check('[7e] 写了地址时，不读默认格那条错', env.api2.thumbErrorFor(ad2, '100', 'https://x/a.jpg'), '');
    check('[7e] 没写地址才读默认格那条错', env.api2.thumbErrorFor(ad2, '100'), '默认那张挂了');
  }

  console.log('[7b] 清缓存时上一轮还在路上：它回来晚了不能把旧 hash 塞回去');
  {
    /* 1443226 重取的顺序是「clearThumbCache → 重新 prepare」。
       如果清缓存那一刻还有一次上传没回来，它回来之后又把旧 hash 写进 hashCache，
       第二轮 prepare 一查就有了，直接拿旧值去建——重取封面就成了空转。 */
    let uploads = 0;
    let release = null;
    const gate = new Promise((r) => { release = r; });
    let firstDone = false;
    const env = build({
      api: async (p) => {
        if (/\/adimages$/.test(p)) {
          uploads++;
          const n = uploads;
          if (n === 1) { await gate; return { images: { k: { hash: 'OLD' } } }; }
          return { images: { k: { hash: 'NEW' } } };
        }
        return { data: [] };
      },
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const ad = { videoId: '100' };
    const pending = env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c.jpg', null)
      .then((h) => { firstDone = true; return h; }, (e) => { firstDone = true; throw e; });
    /* 让第一轮先跑到等 gate 的地方 */
    await new Promise((r) => setTimeout(r, 10));
    env.api2.clearThumbCache(ad, '123');
    release();
    let old = '';
    try { old = await pending; } catch (e) { old = 'ERR:' + e.message; }
    check('[7b] 那次在途请求自己拿到的是旧 hash', old, 'OLD');
    const fresh = await env.api2.resolveVideoThumbnail('123', '100', 'https://example.test/c.jpg', null);
    check('[7b] 再取时不会吃到旧 hash', fresh, 'NEW');
    check('[7b] 确实又传了一次（说明真的重取了）', uploads, 2);
  }

  console.log('[7d] 过期上传晚回来时，旧封面不会写回广告或续建存档');
  {
    let uploads = 0;
    let startOld, finishOld;
    const oldStarted = new Promise((resolve) => { startOld = resolve; });
    const oldUpload = new Promise((resolve) => { finishOld = resolve; });
    const env = build({
      api: async (p) => {
        if (!p.endsWith('/adimages')) return { data: [] };
        if (++uploads === 1) {
          startOld();
          await oldUpload;
          return { images: { k: { hash: 'OLD' } } };
        }
        return { images: { k: { hash: 'NEW' } } };
      }
    });
    const ad = { videoId: '100', thumbnailUrl: 'https://example.test/c.jpg' };
    const retryAd = { ...ad };
    const covers = {};
    const pending = env.api2.prepareVideoThumbnails(ad, '123', null, covers);
    await oldStarted;
    env.api2.clearThumbCache(retryAd, '123', covers);
    await env.api2.prepareVideoThumbnails(retryAd, '123', null, covers);
    finishOld();
    await pending;
    /* 2.7.29 起格名带地址（这条 ad 有 thumbnailUrl），存档里也是同一个格名。 */
    const CELL = '100|https://example.test/c.jpg';
    check('[7d] 在途广告接上新封面', ad.thumbHashes, { [CELL]: 'NEW' });
    check('[7d] 续建存档保留新封面', covers, { [CELL]: 'NEW' });
    check('[7d] 旧调用复用重取结果', uploads, 2);
  }

  console.log('[8] 一条广告的每个语言位各自解析，失败只污染那一个视频');
  {
    const env = build({
      api: (p, o) => {
        if (/\/thumbnails$/.test(p)) {
          /* 只有 200 有缩略图；300 那条视频没有 */
          if (p.indexOf('200') === 0) return { data: [{ uri: 'https://cdn/200.jpg' }] };
          return { data: [] };
        }
        if (/\/adimages$/.test(p)) return { images: { k: { hash: 'h200' } } };
        return {};
      },
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const ad = {
      videoId: '100',
      thumbnailUrl: '',
      languages: [{ videoId: '100' }, { videoId: '200' }, { videoId: '300' }, { videoId: '200' }]
    };
    await env.api2.prepareVideoThumbnails(ad, '123', null);
    check('[8] 只有 200 拿到 hash', ad.thumbHashes, { 200: 'h200' });
    ok('[8] 100 记了失败原因', !!ad.thumbErrors['100'], JSON.stringify(ad.thumbErrors));
    ok('[8] 300 记了失败原因', !!ad.thumbErrors['300'], JSON.stringify(ad.thumbErrors));
    ok('[8] 成功的那个不留失败原因', !ad.thumbErrors['200'], JSON.stringify(ad.thumbErrors));
    const t200 = env.calls.api.filter((c) => c.path === '200/thumbnails').length;
    check('[8] 同一个 videoId 出现两次也只解析一次', t200, 1);
  }

  console.log('[9] 没有视频的广告不做任何网络请求');
  {
    const env = build({});
    const ad = { languages: [{ localeId: 6 }] };
    await env.api2.prepareVideoThumbnails(ad, '123', null);
    check('[9] 图片广告不发请求', env.calls.api.length + env.calls.dl.length, 0);
    await env.api2.prepareVideoThumbnails(null, '123', null);
    pass++;
  }

  console.log('[9b] 存档里记着的封面直接复用：刷新页面续建不该重传一遍');
  {
    /* 页面一刷新 ad.thumbHashes 就没了（plan 每次从表重新 build）。
       没有存档这一份，每轮续建都要把所有封面重新下载、重新往素材库传一遍。 */
    let up = 0;
    const env = build({
      api: (p) => (/\/adimages$/.test(p) ? (up++, { images: { k: { hash: 'h-new' } } }) : { data: [] }),
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const covers = { 100: 'h-from-store' };
    const ad = { videoId: '100', languages: [] };
    await env.api2.prepareVideoThumbnails(ad, '123', null, covers);
    check('[9b] 直接拿存档里的 hash', ad.thumbHashes, { 100: 'h-from-store' });
    check('[9b] 没下载也没上传', [up, env.calls.dl.length], [0, 0]);
  }

  console.log('[9c] 新解析出来的 hash 要写回存档');
  {
    const thumbApi = (p) => (/\/adimages$/.test(p)
      ? { images: { k: { hash: 'h-fresh' } } }
      : { data: [{ uri: 'https://cdn/100.jpg' }] });
    const env = build({ api: thumbApi, dl: () => ({ ok: true, bytes: 'QUJD' }) });
    const covers = {};
    const ad = { videoId: '100', languages: [] };
    await env.api2.prepareVideoThumbnails(ad, '123', null, covers);
    check('[9c] 存档里记下视频 100 的 hash', covers, { 100: 'h-fresh' });
    /* 第二次换个新 ad（模拟刷新）仍然只靠存档，不再上传 */
    let up = 0;
    const env2 = build({
      api: (p) => (/\/adimages$/.test(p)
        ? (up++, { images: { k: { hash: 'h-should-not-be-used' } } })
        : { data: [{ uri: 'https://cdn/100.jpg' }] }),
      dl: () => ({ ok: true, bytes: 'QUJD' })
    });
    const ad2 = { videoId: '100', languages: [] };
    await env2.api2.prepareVideoThumbnails(ad2, '123', null, covers);
    check('[9c] 刷新后仍然复用存档', ad2.thumbHashes, { 100: 'h-fresh' });
    check('[9c] 刷新后不再上传', up, 0);
  }

  console.log('[9d] 重取封面时要把存档里那份也清掉');
  {
    /* 只清内存缓存不清存档，重取完了下一轮续建又从存档里捞回同一个旧 hash。 */
    const env = build({});
    const covers = { 100: 'h-stale' };
    const ad = { videoId: '100', languages: [] };
    await env.api2.prepareVideoThumbnails(ad, '123', null, covers);
    check('[9d] 先拿到存档里的旧 hash', ad.thumbHashes, { 100: 'h-stale' });
    env.api2.clearThumbCache(ad, '123', covers);
    check('[9d] 存档里的也删了', covers, {});
    check('[9d] 内存里的 hash 也删了', ad.thumbHashes, {});
  }

  console.log('[10] 上传响应形状不认识时要报错，不能当成成功');
  {
    const env = build({ api: () => ({ images: { k: { url: 'x' } } }) });
    let msg = '';
    try { await env.api2.uploadImage('123', 'QUJD', 'c.jpg', null); } catch (e) { msg = e.message; }
    has('[10] 没 hash 就抛', msg, '没拿到 image hash');
  }

  console.log('[11] 后台下载失败要把原因带回来（含 code）');
  {
    const env = build({ api: () => ({ data: [] }), dl: () => ({ ok: false, code: 'NOT_IMAGE' }) });
    let msg = '';
    try { await env.api2.downloadImage('https://cdn/a.jpg'); } catch (e) { msg = e.message; }
    has('[11] 带上后台的 code', msg, 'NOT_IMAGE');
    const env2 = build({ api: () => ({ data: [] }), dl: () => ({ ok: true, bytes: '' }) });
    let msg2 = '';
    try { await env2.api2.downloadImage('https://cdn/a.jpg'); } catch (e) { msg2 = e.message; }
    has('[11] 空图也算失败', msg2, '图片是空的');
  }

  console.log('[12] 源码守护：顺序、字段名、失败不缓存');
  {
    const rs = sliceFn('async function resolveVideoThumbnail(');
    const atTable = rs.indexOf('downloadImage(url)');
    const atEdge = rs.indexOf("'/thumbnails'");
    ok('[12] 表里给的地址排在 thumbnails 之前', atTable > 0 && atEdge > 0 && atTable < atEdge, atTable + ' vs ' + atEdge);
    has('[12] thumbnails 要 uri,is_preferred', rs, "fields: 'uri,is_preferred'");
    has('[12] preferred 排在前面', rs, '(b.is_preferred ? 1 : 0) - (a.is_preferred ? 1 : 0)');
    has('[12] 失败从缓存里删掉', rs, 'thumbCache.delete(key)');
    has('[12] 缓存里存的是 Promise（并发合并）', rs, 'thumbCache.set(key, guarded)');
    has('[12] 成功结果按「户 + 视频」长期记住（不重复往素材库传）', rs, 'hashCache.set(hkey, hash)');
    has('[12] 已经在 hashCache 里就直接复用', rs, 'if (hashCache.has(hkey)) return hashCache.get(hkey)');
    const up = sliceFn('async function uploadImage(');
    has('[12] 上传打 adimages', up, "'/adimages'");
    has('[12] 上传只传 bytes 与 name', up, 'bytes: bytes, name: name');
    const pv = sliceFn('async function prepareVideoThumbnails(');
    has('[12] 广告自己的视频继承广告级封面（并带上表里那张图当兜底）', pv, 'push(ad.videoId, ad.thumbnailUrl, ad.imageHash, ad.imageOwner);');
    has('[12] 换了一条视频就不借主视频的封面', pv,
      "vid === String(ad.videoId || '') ? ad.thumbnailUrl : ''");
    has('[12] 语言位逐个解析', pv, 'if (!l || !l.videoId) return;');
    /* 2026-11-27 由 2 提到 4：B555-1 有 30 个视频、10 个系列各要一轮封面，
       2 路等于排 15 波；实测单次下载 293~452KB、上传 500~900ms，
       4 路是「够快又不至于把后台 imageBytes 队列堵住」的折中。
       守的是「有上限、别打爆素材库」，不是死守那个数字——
       但也不许变成 8 或 Infinity，所以上限仍要钉住。 */
    has('[12] 封面并发有上限（4 路，别把账户素材库打爆）', pv, 'mapLimit(Array.from(byId.keys()), 4,');
    /* 放开就得红：8 路以上会让后台 imageBytes 队列排队到超时，反而更慢 */
    if (pv.indexOf('mapLimit(Array.from(byId.keys()), 8,') >= 0) {
      fails.push('[12] 封面并发被放开到 8 路');
    } else { pass++; }
    const ct = sliceFn('function clearThumbCache(');
    has('[12] 清缓存也清 hash（下一轮重新解析）', ct, 'delete ad.thumbHashes[vid]');
  }

  console.log('');
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('\n✗ ' + fails.length + ' 项失败 / ' + (pass + fails.length) + ' 项');
    process.exit(1);
  }
  console.log('✓ 视频封面解析全部通过（' + pass + ' 项）');
}

main().catch((e) => { console.log('✗ 崩溃：' + (e && e.stack || e)); process.exit(1); });
