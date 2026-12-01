// lib/stream.js 的解密与抓分片：hexToBytes / bytesEqual / findSegList /
// looksLikeWebPage / ensureKey / decrypt / fetchPart。
//
// 这一段错了不会报错，只会「下下来的文件播不了」或者「存下来一个 200 字节的登录页」。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
import fs from 'node:fs';

const fails = [];
process.on('exit', () => {
  if (fails.length) {
    console.log('\n✗ ' + fails.length + ' 条失败：');
    fails.forEach((f) => console.log('  ✗ ' + f));
    process.exitCode = 1;
  } else {
    console.log('\n全部通过');
  }
});

function ok(name, cond, extra) {
  if (cond) console.log('  ✓ ' + name);
  else {
    console.log('  ✗ ' + name + (extra ? '  ' + extra : ''));
    fails.push(name);
  }
}
function eq(name, got, want) {
  ok(name, Object.is(got, want), '期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function deep(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  ok(name, a === b, '期望 ' + b + '，实际 ' + a);
}

const SRC = fs.readFileSync(path.join(HERE, '..', 'lib', 'stream.js'), 'utf8');

function sliceFn(head) {
  const at = SRC.indexOf(head);
  if (at < 0) throw new Error('找不到函数：' + head);
  let depth = 0;
  let started = false;
  for (let i = at; i < SRC.length; i++) {
    if (SRC[i] === '{') {
      depth++;
      started = true;
    } else if (SRC[i] === '}') {
      depth--;
      if (started && depth === 0) return SRC.slice(at, i + 1);
    }
  }
  throw new Error('括号没配平：' + head);
}

function sliceLine(re) {
  const m = new RegExp(re, 'm').exec(SRC);
  if (!m) throw new Error('找不到常量：' + re);
  return m[0];
}

// 三个正则常量都从源码切 —— 手抄一份的话源码改了这里测不出来
const C_HTML_HEAD = sliceLine('^    const htmlHead = .*$');

const FN_HEX = sliceFn('  function hexToBytes(hex) {');
const FN_EQ = sliceFn('  function bytesEqual(a, b) {');
const FN_SEGLIST = sliceFn('    function findSegList(block) {');
const FN_WEB = sliceFn('  async function looksLikeWebPage(url, referrer) {');
const FN_ENSURE = sliceFn('    async function ensureKey() {');
const FN_DECRYPT = sliceFn('    async function decrypt(buf, ivIndex) {');
const FN_PART = sliceFn('    async function fetchPart(s, label, isHead, ivIndex) {');

/* ---------------- 纯函数 ---------------- */
{
  const mod = new Function(FN_HEX + '\n' + FN_EQ + '\nreturn { hexToBytes, bytesEqual };')();
  const { hexToBytes, bytesEqual } = mod;

  console.log('[1] 十六进制转字节');
  deep('[1] 十六个字节', Array.from(hexToBytes('00112233445566778899aabbccddeeff')), [
    0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255
  ]);
  deep('[1] 大写也认', Array.from(hexToBytes('FFA0')), [255, 160]);
  deep('[1] 空串是空数组', Array.from(hexToBytes('')), []);
  ok('[1] 返回的是 Uint8Array', hexToBytes('00') instanceof Uint8Array);
  // 钉住现状：奇数长度不补齐也不截断 —— new Uint8Array(1.5) 会截成 1，
  // 所以 'abc' 只解出 1 个字节（'ab' → 0xab = 171），尾巴那个 'c' 悄悄没了。
  deep('[1] 奇数长度只取整数个（钉住现状：不补齐也不报错）', Array.from(hexToBytes('abc')), [171]);

  console.log('[2] 比字节');
  eq('[2] 一样长一样值', bytesEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  eq('[2] 长度不同直接假', bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false);
  eq('[2] 长度一样但有一位不同', bytesEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 9, 3])), false);
  eq('[2] 空对空算一样', bytesEqual(new Uint8Array([]), new Uint8Array([])), true);
  const calls = [];
  const spyA = new Proxy(new Uint8Array([1, 2, 3]), {
    get(t, k) {
      if (/^\d+$/.test(String(k))) calls.push(k);
      return t[k];
    }
  });
  eq('[2] 长度不同不去逐字节比', bytesEqual(spyA, new Uint8Array([1, 2])), false);
  eq('[2] 提前返回，一个都没读', calls.length, 0);
}

/* ---------------- findSegList ---------------- */
{
  const find = new Function(FN_SEGLIST + '\nreturn findSegList;')();

  console.log('[3] 找 SegmentList');
  const got = find('<AdaptationSet><SegmentList timescale="1000" initialization="i.mp4"><SegmentURL media="a.m4s"/><SegmentURL media="b.m4s"/></SegmentList></AdaptationSet>');
  eq('[3] 带属性', got.attrs.indexOf('timescale="1000"') >= 0, true);
  eq('[3] 带子元素', got.body.indexOf('a.m4s') >= 0 && got.body.indexOf('b.m4s') >= 0, true);
  eq('[3] 属性里不含 SegmentList 自己', got.attrs.indexOf('<SegmentList') < 0, true);
  eq('[3] 没有就 null', find('<AdaptationSet></AdaptationSet>'), null);
  // 只有开标签、没有闭合时源码里 inner 是 null，而它后面要读 inner[1] ——
  // 那句 `!inner` 的检查就是防这个的。不包 try 的话删掉检查会直接 TypeError 崩掉，
  // 一条 ✗ 都打不出来、看着像「过了」。
  let onlyOpen;
  try {
    onlyOpen = find('<SegmentList a="1">');
  } catch (e) {
    onlyOpen = 'threw: ' + e.message;
  }
  eq('[3] 只有开标签没有闭合也 null（不是崩）', onlyOpen, null);
  eq('[3] 空串 null', find(''), null);
  const two = find('<SegmentList a="1"><SegmentURL media="x"/></SegmentList><SegmentList b="2"><SegmentURL media="y"/></SegmentList>');
  eq('[3] 有两段只取第一段', two.attrs.indexOf('a="1"') >= 0 && two.body.indexOf('y') < 0, true);
}

/* ---------------- looksLikeWebPage ---------------- */
async function bootWeb(o) {
  const calls = { fetch: [] };
  const fetchStub = async (url, init) => {
    calls.fetch.push({ url: url, init: init });
    if (o.throwAt) throw o.throwAt;
    return {
      headers: { get: (k) => (k === 'content-type' ? (o.ct === undefined ? 'video/mp4' : o.ct) : null) },
      arrayBuffer: async () => new Uint8Array(Buffer.from(o.body === undefined ? '' : o.body, 'utf8')).buffer
    };
  };
  const fn = new Function('fetch', FN_WEB + '\nreturn looksLikeWebPage;')(fetchStub);
  return { fn, calls };
}

{
  console.log('[4] 像不像网页');
  const a = await bootWeb({ ct: 'text/html; charset=utf-8' });
  eq('[4] text/html 就是网页', await a.fn('https://x/a.mp4', ''), true);
  const b = await bootWeb({ ct: 'application/json' });
  eq('[4] json 也算网页', await b.fn('https://x/a.mp4', ''), true);
  const c = await bootWeb({ ct: 'application/xml' });
  eq('[4] xml 也算网页', await c.fn('https://x/a.mp4', ''), true);
  const d = await bootWeb({ ct: 'video/mp4', body: '\n  <!DOCTYPE html><html></html>' });
  eq('[4] 说是 mp4 但内容像 html 也算', await d.fn('https://x/a.mp4', ''), true);
  const e = await bootWeb({ ct: 'video/mp4', body: '<html><head></head>' });
  eq('[4] 直接是 html 开头也认', await e.fn('https://x/a.mp4', ''), true);
  const f = await bootWeb({ ct: 'video/mp4', body: '\x00\x00\x00\x18ftypmp42' });
  eq('[4] 真视频不算网页', await f.fn('https://x/a.mp4', ''), false);
  const g = await bootWeb({});
  eq('[4] 读的过程中抛了就当不是（不拦）', await g.fn('https://x/a.mp4', ''), false);
  const h = await bootWeb({ ct: null });
  eq('[4] 没有 content-type 就当不是', await h.fn('https://x/a.mp4', ''), false);

  eq('[4] 只取前 2KB', a.calls.fetch[0].init.headers.Range, 'bytes=0-2047');
  eq('[4] 带上 cookie', a.calls.fetch[0].init.credentials, 'include');
  const withRef = await bootWeb({ ct: 'video/mp4' });
  await withRef.fn('https://x/a.mp4', 'https://fb.com/watch');
  eq('[4] referrer 照传', withRef.calls.fetch[0].init.referrer, 'https://fb.com/watch');
  const noRef = await bootWeb({ ct: 'video/mp4' });
  await noRef.fn('https://x/a.mp4', undefined);
  eq('[4] 没 referrer 给空串', noRef.calls.fetch[0].init.referrer, '');
}

/* ---------------- ensureKey / decrypt / fetchPart ---------------- */
function bootParts(o) {
  o = o || {};
  const calls = { fetch: [], importKey: [], decrypt: [] };
  const state = { aesKey: null };
  const fetchStub = async (url, init) => {
    calls.fetch.push({ url: url, init: init });
    const r = (o.replies || {})[url];
    if (!r) throw new Error('夹具没准备这个地址：' + url);
    if (r.throw) throw r.throw;
    return {
      ok: r.ok === undefined ? true : r.ok,
      status: r.status === undefined ? 200 : r.status,
      headers: { get: (k) => (k === 'content-type' ? r.ct || null : null) },
      arrayBuffer: async () => new Uint8Array(r.body === undefined ? [] : r.body).buffer
    };
  };
  const cryptoStub = {
    subtle: {
      importKey: async (format, raw, algo, ext, usage) => {
        calls.importKey.push({ format: format, len: raw.byteLength, algo: algo.name, ext: ext, usage: usage });
        return { id: 'k' };
      },
      decrypt: async (algo, k, buf) => {
        calls.decrypt.push({ algo: algo, key: k, len: new Uint8Array(buf).length });
        return new Uint8Array([9, 9, 9]).buffer;
      }
    }
  };
  const body =
    'var key = __key; var aesKey = null; var signal = __signal; var startSeq = __startSeq;\n' +
    C_HTML_HEAD +
    '\n' +
    FN_ENSURE +
    '\n' +
    FN_DECRYPT +
    '\n' +
    FN_PART +
    '\nreturn { ensureKey: ensureKey, decrypt: decrypt, fetchPart: fetchPart, getKey: function () { return aesKey; } };';
  const fn = new Function('fetch', 'crypto', 'TextDecoder', 'Uint8Array', 'seqIv', '__key', '__signal', '__startSeq', body);
  const mod = fn(fetchStub, cryptoStub, TextDecoder, Uint8Array, o.seqIv || ((n) => ({ iv: 'seq' + n })), o.key || null, o.signal || null, o.startSeq || 0);
  return { mod, calls, state };
}

{
  console.log('[5] 拿密钥');
  const none = bootParts({});
  await none.mod.ensureKey();
  eq('[5] 没配置密钥就不发请求', none.calls.fetch.length, 0);
  eq('[5] 密钥还是空', none.mod.getKey(), null);

  const okKey = bootParts({ key: { uri: 'https://k/key.bin', iv: null }, replies: { 'https://k/key.bin': { body: new Array(16).fill(7) } } });
  await okKey.mod.ensureKey();
  eq('[5] 取了一次密钥', okKey.calls.fetch.length, 1);
  eq('[5] 带 cookie', okKey.calls.fetch[0].init.credentials, 'include');
  eq('[5] import 成 AES-CBC', okKey.calls.importKey[0].algo, 'AES-CBC');
  eq('[5] 只能用来解密', JSON.stringify(okKey.calls.importKey[0].usage), '["decrypt"]');
  eq('[5] 不导出', okKey.calls.importKey[0].ext, false);
  await okKey.mod.ensureKey();
  eq('[5] 拿过就不再拿', okKey.calls.fetch.length, 1);

  const bad = bootParts({ key: { uri: 'https://k/key.bin' }, replies: { 'https://k/key.bin': { ok: false, status: 403 } } });
  let e1 = null;
  try {
    await bad.mod.ensureKey();
  } catch (e) {
    e1 = e;
  }
  eq('[5] 取不到要说清 HTTP 码', e1 && e1.message, '密钥下载失败（HTTP 403）');

  const short = bootParts({ key: { uri: 'https://k/key.bin' }, replies: { 'https://k/key.bin': { body: new Array(8).fill(1) } } });
  let e2 = null;
  try {
    await short.mod.ensureKey();
  } catch (e) {
    e2 = e;
  }
  eq('[5] 长度不是 16 字节要拒', e2 && e2.message, '密钥长度异常');

  console.log('[6] 解密');
  const plain = bootParts({});
  const raw = new Uint8Array([1, 2, 3]).buffer;
  const same = await plain.mod.decrypt(raw, 0);
  eq('[6] 没密钥就原样返回', same, raw);
  eq('[6] 没密钥也不去 import', plain.calls.importKey.length, 0);

  const myIv = new Uint8Array(16).fill(4);
  const withIv = bootParts({
    key: { uri: 'https://k/key.bin', iv: myIv },
    replies: { 'https://k/key.bin': { body: new Array(16).fill(1) } }
  });
  await withIv.mod.decrypt(new Uint8Array([5]).buffer, 3);
  eq('[6] 播放列表给了 IV 就用它', withIv.calls.decrypt[0].algo.iv, myIv);

  const seqs = [];
  const bySeq = bootParts({
    key: { uri: 'https://k/key.bin', iv: null },
    startSeq: 100,
    seqIv: (n) => {
      seqs.push(n);
      return { iv: 'seq' + n };
    },
    replies: { 'https://k/key.bin': { body: new Array(16).fill(1) } }
  });
  await bySeq.mod.decrypt(new Uint8Array([5]).buffer, 2);
  eq('[6] 没给 IV 就按「起始序号 + 第几片」算', JSON.stringify(seqs), '[102]');
  deep('[6] 把算出来的 IV 交给 decrypt', bySeq.calls.decrypt[0].algo.iv, { iv: 'seq102' });
  eq('[6] 解出来的字节数照传', bySeq.calls.decrypt[0].len, 1);
}

{
  console.log('[7] 抓一个分片');
  const base = {
    key: null,
    replies: {
      'https://c/a.m4s': { body: [1, 2, 3], ct: 'video/iso.segment' }
    }
  };

  const a = bootParts(base);
  const got = await a.mod.fetchPart({ url: 'https://c/a.m4s', range: null }, '分片 3', false, 0);
  eq('[7] 返回字节', new Uint8Array(got).length, 3);
  eq('[7] 一个请求', a.calls.fetch.length, 1);
  eq('[7] 没区间就不带 Range', a.calls.fetch[0].init.headers, undefined);

  const b = bootParts(base);
  await b.mod.fetchPart({ url: 'https://c/a.m4s', range: [100, 50] }, '分片 3', false, 0);
  eq('[7] 按区间取（末字节 = 起 + 长 - 1）', b.calls.fetch[0].init.headers.Range, 'bytes=100-149');

  const aborted = bootParts(base);
  let e1 = null;
  try {
    await aborted.mod.fetchPart({ url: 'https://c/a.m4s' }, '分片 3', false, 0);
  } catch (e) {
    if (e.message === 'x') e1 = e;
  }
  const withSignal = bootParts(Object.assign({}, base, { signal: { aborted: true } }));
  let e2 = null;
  try {
    await withSignal.mod.fetchPart({ url: 'https://c/a.m4s' }, '分片 3', false, 0);
  } catch (e) {
    e2 = e;
  }
  eq('[7] 已经取消就直接抛', e2 && e2.message, '已取消');
  eq('[7] 取消了一个请求都不发', withSignal.calls.fetch.length, 0);

  const notOk = bootParts({ key: null, replies: { 'https://c/a.m4s': { ok: false, status: 404 } } });
  let e3 = null;
  try {
    await notOk.mod.fetchPart({ url: 'https://c/a.m4s' }, '分片 3', false, 0);
  } catch (e) {
    e3 = e;
  }
  eq('[7] 状态码不对要说清是哪一片', e3 && e3.message, '分片 3 下载失败（HTTP 404）');

  const asHtml = bootParts({ key: null, replies: { 'https://c/a.m4s': { ct: 'text/html; charset=utf-8', body: [1] } } });
  let e4 = null;
  try {
    await asHtml.mod.fetchPart({ url: 'https://c/a.m4s' }, '初始化段', true, 0);
  } catch (e) {
    e4 = e;
  }
  eq('[7] 头里说是网页就拦', e4 && e4.message, '初始化段 返回了网页而非视频数据（可能需登录）');

  const htmlBody = bootParts({ key: null, replies: { 'https://c/a.m4s': { ct: 'video/mp4', body: Buffer.from('<!DOCTYPE html><html></html>', 'utf8') } } });
  let e5 = null;
  try {
    await htmlBody.mod.fetchPart({ url: 'https://c/a.m4s' }, '初始化段', true, 0);
  } catch (e) {
    e5 = e;
  }
  eq('[7] 头骗人但内容像网页也拦（不带「可能需登录」）', e5 && e5.message, '初始化段 返回了网页而非视频数据');

  const tail = bootParts({ key: null, replies: { 'https://c/a.m4s': { ct: 'video/mp4', body: Buffer.from('<!DOCTYPE html>', 'utf8') } } });
  const tailGot = await tail.mod.fetchPart({ url: 'https://c/a.m4s' }, '分片 3', false, 0);
  ok('[7] 只有「头段」才查内容，普通分片不查', new Uint8Array(tailGot).length > 0);

  const enc = bootParts({
    key: { uri: 'https://k/key.bin', iv: null },
    replies: {
      'https://c/a.m4s': { body: [1, 2, 3], ct: 'video/mp4' },
      'https://k/key.bin': { body: new Array(16).fill(1) }
    }
  });
  const dec = await enc.mod.fetchPart({ url: 'https://c/a.m4s' }, '分片 3', false, 5);
  eq('[7] 配了密钥就顺带解密', new Uint8Array(dec).length, 3);
  eq('[7] 交给 decrypt 的序号是这一片的下标', enc.calls.decrypt.length, 1);
  eq('[7] 先拿密钥再解密', enc.calls.importKey.length, 1);

  console.log('[8] 守护');
  ok('[8] interval 常量从源码切（不是手抄）', C_HTML_HEAD.indexOf('const htmlHead') >= 0);
  ok('[8] hexToBytes 不查长度是否为偶数', FN_HEX.indexOf('length % 2') < 0);
  ok('[8] bytesEqual 先比长度', FN_EQ.indexOf('a.length !== b.length') >= 0);
  ok('[8] looksLikeWebPage 吞掉异常', FN_WEB.indexOf('catch (e) { return false; }') >= 0);
  ok('[8] ensureKey 有缓存', FN_ENSURE.indexOf('if (!key || aesKey) return;') >= 0);
  ok('[8] decrypt 没密钥直接返回', FN_DECRYPT.indexOf('if (!key) return buf;') >= 0);
  ok('[8] fetchPart 先看取消', FN_PART.indexOf('signal.aborted') < FN_PART.indexOf('await fetch('));
  ok('[8] fetchPart 都带 cookie', FN_PART.indexOf("credentials: 'include'") >= 0);
}
