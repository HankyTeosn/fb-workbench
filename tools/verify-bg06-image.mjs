// bg/06.js：封面下载（hostAllowed / imageBytes）。
//
// 这一对是「跨户重建视频广告」唯一的取封面通道，坏掉的方式都很安静：
//   hostAllowed 判错 → 没权限时 fetch 只抛含糊的 Failed to fetch，用户以为是地址填错；
//   hostAllowed 拦死 → 明明有权限（FB 系 + *.fbcdn.net 是固定权限）也报要授权；
//   imageBytes 不查 content-type → CDN 回一张 HTML 错误页被当成图片传进素材库，
//     最后只看到 Graph code 100，看不出是「下载回来的是网页」；
//   imageBytes 不看字节数 → 8MB 上限失效，几张大图把 memory 打满；
//   bytes 带 data: 前缀 / 带换行 → 传上去 Graph 报 Invalid parameter，没人知道是编码问题；
//   safeUrl 不脱敏 → CDN 的临时签名进日志、进界面、进用户复制出去的报错里。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'bg', '06.js');
const text = fs.readFileSync(SRC, 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '  ' + detail : ''));
}
function check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fails.push(name + '  期望 ' + JSON.stringify(want) + '  实际 ' + JSON.stringify(got));
}
function has(name, hay, needle) {
  ok(name, String(hay).indexOf(needle) >= 0, '里没有 ' + JSON.stringify(needle));
}
function hasNot(name, hay, needle) {
  ok(name, String(hay).indexOf(needle) < 0, '里不该有 ' + JSON.stringify(needle));
}

process.on('exit', () => {
  if (!fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ ' + fails.length + ' 项失败 / ' + (pass + fails.length) + ' 项');
  process.exitCode = 1;
});

function sliceFn(sig) {
  const at = text.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = text.indexOf('{', at);
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return text.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const BODY = [
  'var TIMEOUT = 20000;',
  'function keepAlive() {}',
  sliceFn('async function hostAllowed('),
  sliceFn('async function imageBytes('),
  '; return { hostAllowed, imageBytes };'
].join('\n');

/* 造一个后台环境。opts.allowedOrigins 是「已授权的站点」，opts.fetch 是网络，
   opts.noPermissions 用来模拟极端环境（chrome.permissions 不存在）。 */
function makeEnv(opts) {
  opts = opts || {};
  const allowed = opts.allowedOrigins || [];
  const calls = { fetch: [], contains: [] };
  const chromeStub = opts.noPermissions
    ? {}
    : {
      runtime: { lastError: undefined },
      permissions: {
        contains: (q, cb) => {
          calls.contains.push(q.origins);
          const yes = q.origins.every((o) => allowed.indexOf(o) >= 0);
          cb(yes);
        }
      }
    };
  const fetchImpl = async (href) => {
    calls.fetch.push(href);
    return opts.fetch(href);
  };
  const api = eval('(' +
    'function (chrome, fetch, AbortController, setTimeout, clearTimeout, btoa, URL) {' + BODY + '}' +
    ')')(
    chromeStub, fetchImpl, AbortController,
    (fn, ms) => setTimeout(fn, ms), (t) => clearTimeout(t),
    (s) => Buffer.from(s, 'binary').toString('base64'),
    URL
  );
  return { api, calls };
}

function pngResponse(bytes) {
  const data = Uint8Array.from(bytes);
  return {
    ok: true,
    status: 200,
    headers: {
      get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png'
        : k.toLowerCase() === 'content-length' ? String(data.byteLength) : null)
    },
    arrayBuffer: async () => data.buffer
  };
}

async function main() {
  console.log('[1] 连 FB CDN 不需要额外授权（那是固定权限）');
  {
    /* hostAllowed 只问「有没有授权」，不问「是不是 FB」；
       固定权限的站点浏览器一定回 true，这里模拟成已授权即可。 */
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => pngResponse([0x89, 0x50, 0x4e, 0x47])
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/cover.jpg?oh=abc&oe=1' });
    ok('[1] 下载成功', r.ok, JSON.stringify(r));
    has('[1] 返回纯 Base64', r.bytes, 'iVBORw==');
  }

  console.log('[2] 没有该站点权限时提前说清楚，不让 fetch 抛含糊的 Failed to fetch');
  {
    let fetched = 0;
    const env = makeEnv({
      allowedOrigins: [],
      fetch: () => { fetched++; return pngResponse([1, 2, 3]); }
    });
    const r = await env.api.imageBytes({ url: 'https://my-own-site.example.com/cover.png' });
    check('[2] code 是 NEED_PERMISSION', r.code, 'NEED_PERMISSION');
    ok('[2] 没真的去 fetch', fetched === 0, 'fetched=' + fetched);
    has('[2] 报错里点名要哪个站点的权限', r.error, 'my-own-site.example.com');
    /* Chrome 的扩展页没法只给某一个站授 optional_host_permissions，
       所以出路只能写成「换 FB/fbcdn 域名」或「那列留空」——不能让人去扩展设置里点一个不存在的开关。 */
    has('[2] 给出路：换 FB 域名', r.error, 'fbcdn.net');
    has('[2] 给出路：或者那列留空', r.error, '留空');
    ok('[2] 不叫人去扩展设置里点开关（那里没有这个开关）', r.error.indexOf('扩展设置') < 0, r.error);
  }

  console.log('[3] chrome.permissions 不存在时不要拦死（交给 fetch 自己说话）');
  {
    const env = makeEnv({
      noPermissions: true,
      fetch: () => pngResponse([7, 7, 7])
    });
    const r = await env.api.imageBytes({ url: 'https://x.example.com/a.png' });
    ok('[3] 照常下载', r.ok, JSON.stringify(r));
  }

  console.log('[4] CDN 签名过期：403 要说「签名过期」，不能只说 HTTP 403');
  {
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => ({ ok: false, status: 403, headers: { get: () => null } })
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/t1/cover.jpg?oh=SIGNATURE&oe=1' });
    check('[4] code 带状态码', r.code, 'HTTP_403');
    has('[4] 说明是临时签名地址', r.error, '临时签名地址');
    has('[4] 给出路：清空那列让它自动去视频里取缩略图', r.error, '自动去视频里取缩略图');
  }

  console.log('[5] 非 FB 站点的 403 不瞎猜签名过期');
  {
    const env = makeEnv({
      allowedOrigins: ['https://my.example.com/*'],
      fetch: () => ({ ok: false, status: 403, headers: { get: () => null } })
    });
    const r = await env.api.imageBytes({ url: 'https://my.example.com/cover.jpg' });
    hasNot('[5] 不说签名过期', r.error, '签名过期');
    has('[5] 仍然给状态码', r.error, 'HTTP 403');
  }

  console.log('[6] 签名不能进报错');
  {
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => ({ ok: false, status: 403, headers: { get: () => null } })
    });
    const r = await env.api.imageBytes({
      url: 'https://scontent.xx.fbcdn.net/v/t1/cover.jpg?oh=SECRETSIG&oe=DEADBEEF'
    });
    hasNot('[6] 报错里没有 oh 签名', r.error, 'SECRETSIG');
    hasNot('[6] 报错里没有 oe 时间戳', r.error, 'DEADBEEF');
    has('[6] 还留着主机和路径前段', r.error, 'scontent.xx.fbcdn.net/v/t1/cover.jpg');
  }

  console.log('[7] 下载回来的不是图片：拦住，别把 HTML 错误页传进素材库');
  {
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => ({
        ok: true, status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
        arrayBuffer: async () => Uint8Array.from([60, 104, 116, 109, 108]).buffer
      })
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/cover.jpg' });
    check('[7] code 是 NOT_IMAGE', r.code, 'NOT_IMAGE');
    has('[7] 报错里带回了实际 content-type', r.error, 'text/html');
  }

  console.log('[8] 超出上限就停，不把几 MB 读进来');
  {
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => ({
        ok: true, status: 200,
        headers: {
          get: (k) => (k.toLowerCase() === 'content-type' ? 'image/jpeg'
            : k.toLowerCase() === 'content-length' ? String(20 * 1024 * 1024) : null)
        },
        arrayBuffer: async () => { throw new Error('不该读到这一步'); }
      })
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/big.jpg' });
    check('[8] code 是 TOO_LARGE', r.code, 'TOO_LARGE');
  }

  console.log('[9] Content-Length 缺失或撒谎时，按实际字节数判');
  {
    const big = new Uint8Array(9 * 1024 * 1024);
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => ({
        ok: true, status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => big.buffer
      })
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/big.jpg' });
    check('[9] 实际超限也拦', r.code, 'TOO_LARGE');
  }

  console.log('[10] Base64 是纯 Base64：不带 data: 前缀、不带换行');
  {
    /* 88 字节，超过分块边界才看得见 chunk 拼接的问题 */
    const raw = Array.from({ length: 88 }, (_, i) => i * 2 + 1);
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => pngResponse(raw)
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/c.png' });
    ok('[10] 不是 data URL', r.bytes.indexOf('data:') !== 0, r.bytes.slice(0, 20));
    ok('[10] 没有换行', !/[\r\n]/.test(r.bytes));
    const back = Buffer.from(r.bytes, 'base64');
    check('[10] 往返一致', Array.from(back), raw);
    check('[10] size 是实际字节数', r.size, 88);
  }

  console.log('[11] 地址不是 http/https 直接拒（file: / data: 会绕过权限检查）');
  {
    const env = makeEnv({ allowedOrigins: [], fetch: () => pngResponse([1]) });
    const a = await env.api.imageBytes({ url: 'file:///C:/cover.png' });
    check('[11] file: 被拒', a.code, 'BAD_URL');
    const b = await env.api.imageBytes({ url: 'data:image/png;base64,AAA' });
    check('[11] data: 被拒', b.code, 'BAD_URL');
    const c = await env.api.imageBytes({ url: 'not a url' });
    check('[11] 非 URL 被拒', c.code, 'BAD_URL');
  }

  console.log('[12] 网络异常：原因里的 URL 也要脱敏');
  {
    const env = makeEnv({
      allowedOrigins: ['https://scontent.xx.fbcdn.net/*'],
      fetch: () => { throw new Error('Failed to fetch https://scontent.xx.fbcdn.net/v/c.jpg?oh=SIG2&oe=X'); }
    });
    const r = await env.api.imageBytes({ url: 'https://scontent.xx.fbcdn.net/v/c.jpg?oh=SIG1&oe=Y' });
    check('[12] code 是 NETWORK', r.code, 'NETWORK');
    hasNot('[12] 原始 url 的签名没漏', r.error, 'SIG1');
    hasNot('[12] 异常里的签名也没漏', r.error, 'SIG2');
  }

  console.log('[13] 源码守护');
  {
    const ib = sliceFn('async function imageBytes(');
    ok('[13] 先查权限再 fetch',
      ib.indexOf('hostAllowed(') >= 0 && ib.indexOf('hostAllowed(') < ib.indexOf('await fetch('),
      '顺序不对');
    has('[13] 只在 FB 域名上猜签名过期', ib, "fbcdn\\.net|facebook\\.com");
    has('[13] 分块转二进制串（避免调用栈超限）', ib, 'i += 32768');
    has('[13] 用 btoa 出纯 Base64', ib, 'btoa(chunks.join(');
    has('[13] finally 里清定时器', ib, 'finally {');
    const ha = sliceFn('async function hostAllowed(');
    has('[13] 权限检查失败时不静默拦死', ha, 'resolve(yes !== false)');
    has('[13] 读 lastError 免得控制台刷未检查错误', ha, 'chrome.runtime.lastError');
  }

  if (!fails.length) console.log('\n✓ 封面下载全部通过（' + pass + ' 项）');
}

main().catch((e) => {
  console.log('脚本自身崩溃：' + (e && e.stack || e));
  process.exitCode = 1;
});
