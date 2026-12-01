/* ============================================================================
   lib/stream.js —— HLS / DASH 解析与合并（441 行）
   --------------------------------------------------------------------------
   整个下载功能的地基，之前零测试。它错了从来不报错，只是：
     · 下载下来的视频只有前 10 秒（分段漏了）
     · 花屏（分段顺序错 / AES 的 IV 算错）
     · 播不了（init 段没拼在最前面）
     · m3u8 里写着「暂不支持」，用户只看到一句莫名的话

   跑法：node tools/verify-stream.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, 'lib/stream.js'), 'utf8');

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

function throws(name, fn, expectRe) {
  try {
    fn();
    fail += 1;
    failures.push(`${name}\n    期望抛出 ${expectRe}，实际没抛`);
  } catch (e) {
    if (expectRe && !expectRe.test(String(e.message))) {
      fail += 1;
      failures.push(`${name}\n    期望错误匹配 ${expectRe}\n    实际「${e.message}」`);
      return;
    }
    pass += 1;
  }
}

/* ------------------------------------------------------------------ 沙箱 */

function makeApi(fetchImpl) {
  const self = {};
  const fetch = fetchImpl || (() => { throw new Error('测试没给 fetch'); });
  new Function('self', 'fetch', SRC)(self, fetch);
  return self.FBStream;
}

const api = makeApi();

/* ------------------------------------------------------------------ 用例 */

/* [1] 地址与文件名 */
{
  eq('[1] 相对地址解析', api.resolveUrl('https://a.com/x/y.m3u8', 'seg1.ts'), 'https://a.com/x/seg1.ts');
  eq('[1] 绝对地址原样用', api.resolveUrl('https://a.com/x/y.m3u8', 'https://b.com/s.ts'), 'https://b.com/s.ts');
  eq('[1] 协议相对地址', api.resolveUrl('https://a.com/x/y.m3u8', '//b.com/s.ts'), 'https://b.com/s.ts');
  eq('[1] 清单目录', api.deriveBase('https://a.com/x/y.m3u8'), 'https://a.com/x/');
  eq('[1] 不是清单就保留末段', api.deriveBase('https://a.com/x/video.mp4'), 'https://a.com/x/video.mp4');
  eq('[1] 非法 URL 原样返回', api.deriveBase('::::'), '::::');

  eq('[1] 文件名去扩展名', api.deriveFilename('https://a.com/x/%E7%89%87%E5%AD%90.m3u8', 'hls'), '片子.mp4');
  eq('[1] 音频给 m4a', api.deriveFilename('https://a.com/x/a.mpd', 'audio'), 'a.m4a');
  eq('[1] 没有文件名退回 video', api.deriveFilename('https://a.com/', 'hls'), 'video.mp4');
  eq('[1] 文件名里的非法字符换掉', api.sanitizeName('a/b:c*d'), 'a b c d');
  eq('[1] 空白折成一个', api.sanitizeName('a   \n\t b'), 'a b');
  eq('[1] 截到 90 个字', api.sanitizeName('x'.repeat(200)).length, 90);
  eq('[1] 空名字给 video', api.sanitizeName(''), 'video');
}

/* [2] master playlist 选最高码率 */
{
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
    'mid/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080',
    'high/index.m3u8',
  ].join('\n');
  eq('[2] 挑最高带宽那条', api.resolvePlaylist('https://a.com/hls/master.m3u8', master), 'https://a.com/hls/high/index.m3u8');
  eq('[2] 不是 master 就原样返回', api.resolvePlaylist('https://a.com/hls/index.m3u8', '#EXTM3U\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST'), 'https://a.com/hls/index.m3u8');

  const one = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500\nonly/a.m3u8';
  eq('[2] 只有一条也认', api.resolvePlaylist('https://a.com/x/m.m3u8', one), 'https://a.com/x/only/a.m3u8');
}

/* [3] 普通 HLS */
{
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:4',
    '#EXT-X-MEDIA-SEQUENCE:7',
    '#EXTINF:4.000,',
    's0.ts',
    '#EXTINF:4.000,',
    's1.ts',
    '#EXTINF:2.500,',
    's2.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const p = api.parseHls('https://a.com/x/index.m3u8', text);
  eq('[3] 三段都认出来', p.segs.map((s) => s.url), ['https://a.com/x/s0.ts', 'https://a.com/x/s1.ts', 'https://a.com/x/s2.ts']);
  eq('[3] 带 media sequence', p.mediaSequence, 7);
  eq('[3] 没有 init 段', p.map, null);
  eq('[3] 没有加密', p.key, null);

  throws('[3] 没 ENDLIST 当直播流拒掉', () => api.parseHls('https://a.com/i.m3u8', '#EXTM3U\n#EXTINF:4,\na.ts\n'), /直播/);
  throws('[3] 空清单要报错', () => api.parseHls('https://a.com/i.m3u8', '#EXTM3U\n#EXT-X-ENDLIST'), /没有可下载的分段/);
}

/* [4] BYTERANGE 两种写法 */
{
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:4',
    '#EXTINF:4,',
    '#EXT-X-BYTERANGE:1000@0',
    'all.ts',
    '#EXTINF:4,',
    '#EXT-X-BYTERANGE:2000',
    'all.ts',
    '#EXTINF:4,',
    '#EXT-X-BYTERANGE:3000@9000',
    'all.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const p = api.parseHls('https://a.com/x/i.m3u8', text);
  eq('[4] 三段同一个文件', p.segs.map((s) => s.url), ['https://a.com/x/all.ts', 'https://a.com/x/all.ts', 'https://a.com/x/all.ts']);
  eq('[4] 第一段 0..1000', p.segs[0].range, [0, 1000]);
  /* 不带 @ 时 offset 接上一个的末尾（1000），不是从 0 开始 */
  eq('[4] 不带 offset 接上一次末尾', p.segs[1].range, [1000, 2000]);
  eq('[4] 带 offset 用它', p.segs[2].range, [9000, 3000]);
}

/* [5] EXT-X-MAP（init 段） */
{
  const text = [
    '#EXTM3U',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:4,',
    'a.m4s',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const p = api.parseHls('https://a.com/x/i.m3u8', text);
  eq('[5] init 段地址', p.map, 'https://a.com/x/init.mp4');
  eq('[5] 分段是 m4s', p.segs[0].url, 'https://a.com/x/a.m4s');
}

/* [6] AES-128 的三种情形 */
{
  const withIv = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="k.key",IV=0x0000000000000000000000000000000a',
    '#EXTINF:4,',
    'a.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const k = api.parseHls('https://a.com/x/i.m3u8', withIv).key;
  eq('[6] 密钥地址要解析成绝对地址', k.uri, 'https://a.com/x/k.key');
  eq('[6] 带 IV 时按 IV 走', Array.from(k.iv).slice(-2), [0, 10]);

  const noIv = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="k.key"',
    '#EXTINF:4,',
    'a.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  eq('[6] 不带 IV 时 iv 是 null（按序号算）', api.parseHls('https://a.com/x/i.m3u8', noIv).key.iv, null);

  const none = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="k.key"',
    '#EXTINF:4,',
    'a.ts',
    '#EXT-X-KEY:NONE',
    '#EXTINF:4,',
    'b.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  eq('[6] KEY:NONE 之后不再解密', api.parseHls('https://a.com/x/i.m3u8', none).key, null);

  throws('[6] SAMPLE-AES 要明确说不支持',
    () => api.parseHls('https://a.com/i.m3u8', '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST'), /暂不支持/);

  throws('[6] 中途换密钥要拒绝',
    () => api.parseHls('https://a.com/i.m3u8', ['#EXTM3U', '#EXT-X-KEY:METHOD=AES-128,URI="k1"', '#EXTINF:4,', 'a.ts',
      '#EXT-X-KEY:METHOD=AES-128,URI="k2"', '#EXTINF:4,', 'b.ts', '#EXT-X-ENDLIST'].join('\n')), /多个不同密钥/);
}

/* [7] DASH：SegmentTemplate + $Number$ */
{
  const mpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT12S">
  <Period>
    <AdaptationSet>
      <Representation id="v0" bandwidth="900000" width="640" height="360"/>
      <Representation id="v1" bandwidth="3000000" width="1920" height="1080">
        <SegmentTemplate media="seg-$Number$.m4s" initialization="init.mp4" timescale="1000" duration="4000" startNumber="1"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
  const p = api.parseDash('https://a.com/dash/manifest.mpd', mpd);
  eq('[7] 选最高带宽的代表', p.segUrls.length, 3);
  eq('[7] $Number$ 从 startNumber 起', p.segUrls[0], 'https://a.com/dash/seg-1.m4s');
  eq('[7] 最后一段', p.segUrls[2], 'https://a.com/dash/seg-3.m4s');
  eq('[7] init 段', p.initUrl, 'https://a.com/dash/init.mp4');
}

/* [8] DASH：$Time$ + SegmentTimeline（含 r 重复） */
{
  const mpd = `<MPD><Period><AdaptationSet>
  <Representation id="v" bandwidth="100">
    <SegmentTemplate media="t-$Time$.m4s" initialization="init.mp4">
      <SegmentTimeline>
        <S t="0" d="4000" r="2"/>
        <S d="2000"/>
      </SegmentTimeline>
    </SegmentTemplate>
  </Representation>
</AdaptationSet></Period></MPD>`;
  const p = api.parseDash('https://a.com/m.mpd', mpd);
  eq('[8] r=2 展开成 3 段 + 后面 1 段 = 4 段', p.segUrls.length, 4);
  eq('[8] 第一段 t=0', p.segUrls[0], 'https://a.com/t-0.m4s');
  eq('[8] 第二段 t=4000', p.segUrls[1], 'https://a.com/t-4000.m4s');
  eq('[8] 第四段接上一次的末尾 12000', p.segUrls[3], 'https://a.com/t-12000.m4s');
}

/* [9] DASH：SegmentList + BaseURL */
{
  const mpd = `<MPD>
  <BaseURL>https://cdn.a.com/media/</BaseURL>
  <Period><AdaptationSet>
    <Representation id="r" bandwidth="500">
      <SegmentList initialization="init.mp4">
        <SegmentURL media="s1.m4s"/>
        <SegmentURL media="s2.m4s"/>
      </SegmentList>
    </Representation>
  </AdaptationSet></Period>
</MPD>`;
  const p = api.parseDash('https://a.com/m.mpd', mpd);
  eq('[9] 两段走 BaseURL', p.segUrls, ['https://cdn.a.com/media/s1.m4s', 'https://cdn.a.com/media/s2.m4s']);
  eq('[9] init 也走 BaseURL', p.initUrl, 'https://cdn.a.com/media/init.mp4');
}

/* [10] DASH 的坏输入 */
{
  throws('[10] 没有 Representation 要报错', () => api.parseDash('https://a.com/m.mpd', '<MPD></MPD>'), /未找到可用码率/);
  throws('[10] 没有分段信息要报错', () => api.parseDash('https://a.com/m.mpd',
    '<MPD><Representation id="v" bandwidth="1"></Representation></MPD>'), /不支持的 DASH 分段方式/);
  throws('[10] 算不出分段数量要报错', () => api.parseDash('https://a.com/m.mpd',
    '<MPD><Representation id="v" bandwidth="1"><SegmentTemplate media="a-$Number$.m4s"/></Representation></MPD>'), /无法确定/);
}

/* [11] fetchSegmentsAndMerge：顺序必须按分片号，不按完成顺序 */
{
  const bodies = { a: 'AAA', b: 'BBB', c: 'CCC' };
  const api2 = makeApi(async (url) => {
    /* 让先发的后回：a 最慢 */
    await new Promise((r) => setTimeout(r, url.includes('a') ? 30 : 1));
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'video/mp2t' },
      arrayBuffer: async () => new TextEncoder().encode(bodies[url.slice(-1)]).buffer,
    };
  });
  const r = await api2.fetchSegmentsAndMerge(
    ['https://a.com/a', 'https://a.com/b', 'https://a.com/c'], null, { segmentConcurrency: 3 });
  const txt = await r.blob.text();
  eq('[11] 合出来的顺序跟分片号一致', txt, 'AAABBBCCC');
  eq('[11] 字节数', r.bytes, 9);
  eq('[11] 段数', r.parts, 3);
}

/* [12] init 段要排在最前面 */
{
  const api2 = makeApi(async (url) => ({
    ok: true,
    status: 200,
    headers: { get: () => 'video/mp4' },
    arrayBuffer: async () => new TextEncoder().encode(url.endsWith('init.mp4') ? 'HEAD' : 'SEG').buffer,
  }));
  const r = await api2.fetchSegmentsAndMerge(['https://a.com/1.m4s', 'https://a.com/2.m4s'], 'https://a.com/init.mp4', {});
  eq('[12] init 段在最前', await r.blob.text(), 'HEADSEGSEG');
  eq('[12] 段数含 init', r.parts, 3);
}

/* [13] 进度回调 */
{
  const api2 = makeApi(async () => ({
    ok: true, status: 200, headers: { get: () => 'video/mp2t' },
    arrayBuffer: async () => new Uint8Array(2).buffer,
  }));
  const seen = [];
  const segs = Array.from({ length: 12 }, (_, i) => 'https://a.com/' + i);
  await api2.fetchSegmentsAndMerge(segs, null, { onProgress: (p) => seen.push([p.done, p.total, p.bytes]), segmentConcurrency: 1 });
  ok('[13] 每 5 段报一次 + 收尾报一次', seen.length >= 3, JSON.stringify(seen));
  eq('[13] 最后一次是满的', seen[seen.length - 1].slice(0, 2), [12, 12]);
  eq('[13] 字节数是累加的', seen[seen.length - 1][2], 24);
}

/* [14] 取消 */
{
  const api2 = makeApi(async (url, o) => {
    if (o && o.signal && o.signal.aborted) throw new Error('已取消');
    return { ok: true, status: 200, headers: { get: () => 'video/mp2t' }, arrayBuffer: async () => new Uint8Array(1).buffer };
  });
  const ac = new AbortController();
  ac.abort();
  let msg = '';
  try {
    await api2.fetchSegmentsAndMerge(['https://a.com/1'], null, { signal: ac.signal });
  } catch (e) { msg = e.message; }
  eq('[14] 取消要抛「已取消」', msg, '已取消');
}

/* [15] 服务器给了网页 */
{
  const api2 = makeApi(async () => ({
    ok: true, status: 200, headers: { get: () => 'text/html; charset=utf-8' },
    arrayBuffer: async () => new Uint8Array(1).buffer,
  }));
  let msg = '';
  try { await api2.fetchSegmentsAndMerge(['https://a.com/1.ts'], null, {}); } catch (e) { msg = e.message; }
  ok('[15] 拿到网页要报「可能需登录」', /网页/.test(msg), msg);
}

/* [16] BYTERANGE 要发 Range 头 */
{
  let sentRange = '';
  const api2 = makeApi(async (url, o) => {
    sentRange = (o.headers && o.headers.Range) || '';
    return { ok: true, status: 206, headers: { get: () => 'video/mp2t' }, arrayBuffer: async () => new Uint8Array(1).buffer };
  });
  await api2.fetchSegmentsAndMerge([{ url: 'https://a.com/all.ts', range: [1000, 500] }], null, {});
  eq('[16] Range 头按 [起点, 长度] 算', sentRange, 'bytes=1000-1499');
}

/* [17] AES-128 真解密（IV 按分片序号） */
{
  const KEY = crypto.randomBytes(16);
  /* 每段各用「序号」当 IV 加密，明文各不相同 —— 解码后应当按分片顺序拼回去。
     注意每次都要给新的 ArrayBuffer：WebCrypto 解密会消费/detach 传入的 buffer，
     四段共用一块内存的话第二段开始读到的是脏数据（这个坑踩过一次）。 */
  const encOf = (i) => {
    const iv = Buffer.alloc(16);
    iv.writeBigUInt64BE(BigInt(i), 8);
    const c = crypto.createCipheriv('aes-128-cbc', KEY, iv);
    const out = Buffer.concat([c.update(Buffer.from('SEG-' + i)), c.final()]);
    return new Uint8Array(out).buffer;
  };
  const api2 = makeApi(async (url) => {
    if (url.endsWith('k.key')) {
      return { ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, arrayBuffer: async () => new Uint8Array(KEY).buffer };
    }
    const i = Number(/seg(\d)/.exec(url)[1]);
    return { ok: true, status: 200, headers: { get: () => 'video/mp2t' }, arrayBuffer: async () => encOf(i) };
  });
  const r = await api2.fetchSegmentsAndMerge(
    ['https://a.com/seg0', 'https://a.com/seg1', 'https://a.com/seg2', 'https://a.com/seg3'],
    null, { key: { uri: 'https://a.com/k.key', iv: null }, startSeq: 0, segmentConcurrency: 4 });
  const out = Buffer.from(await r.blob.arrayBuffer()).toString('utf8');
  eq('[17] 每段按自己的序号算 IV 解出来', out, 'SEG-0SEG-1SEG-2SEG-3');

  /* 再来一次，起始序号不是 0：IV 要跟着整体平移 */
  const api3 = makeApi(async (url) => {
    if (url.endsWith('k.key')) {
      return { ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, arrayBuffer: async () => new Uint8Array(KEY).buffer };
    }
    const i = Number(/seg(\d)/.exec(url)[1]) + 7;
    return { ok: true, status: 200, headers: { get: () => 'video/mp2t' }, arrayBuffer: async () => encOf(i) };
  });
  const r2 = await api3.fetchSegmentsAndMerge(
    ['https://a.com/seg0', 'https://a.com/seg1'],
    null, { key: { uri: 'https://a.com/k.key', iv: null }, startSeq: 7, segmentConcurrency: 1 });
  eq('[17] media-sequence 不是 0 时 IV 跟着平移', Buffer.from(await r2.blob.arrayBuffer()).toString('utf8'), 'SEG-7SEG-8');
}

/* [18] 密钥长度不对要报错 */
{
  const api2 = makeApi(async () => ({
    ok: true, status: 200, headers: { get: () => 'application/octet-stream' },
    arrayBuffer: async () => new Uint8Array(8).buffer,
  }));
  let msg = '';
  try {
    await api2.fetchSegmentsAndMerge(['https://a.com/1.ts'], null, { key: { uri: 'https://a.com/k', iv: null } });
  } catch (e) { msg = e.message; }
  ok('[18] 密钥不是 16 字节要明确报', /密钥长度异常/.test(msg), msg);
}

/* [19] downloadStream 走 HLS（清单文本直接给，不打网络） */
{
  const seg = {
    ok: true, status: 200, headers: { get: () => 'video/mp2t' },
    arrayBuffer: async () => new Uint8Array(3).buffer,
  };
  const api2 = makeApi(async () => seg);
  const r = await api2.downloadStream('hls', 'https://a.com/x/%E7%89%87%E5%AD%90.m3u8', {
    manifestText: '#EXTM3U\n#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n#EXT-X-ENDLIST',
  });
  eq('[19] 两段', r.segments, 2);
  eq('[19] ts 流的扩展名', r.ext, '.ts');
  eq('[19] 文件名来自清单地址', r.name, '片子.mp4');
  eq('[19] 字节数', r.bytes, 6);

  const api3 = makeApi(async () => seg);
  const r2 = await api3.downloadStream('hls', 'https://a.com/x/i.m3u8', {
    manifestText: '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\na.m4s\n#EXT-X-ENDLIST',
  });
  eq('[19] m4s 流的扩展名是 mp4', r2.ext, '.mp4');
}

/* [20] downloadStream 拿到网页要拒 */
{
  const api2 = makeApi(async () => ({
    ok: true, status: 200, headers: { get: () => 'text/html' },
    text: async () => '<html><body>登录</body></html>',
  }));
  let msg = '';
  try { await api2.downloadStream('hls', 'https://a.com/i.m3u8', {}); } catch (e) { msg = e.message; }
  ok('[20] 清单是网页时明确说需登录', /网页/.test(msg), msg);

  const api3 = makeApi(async () => ({
    ok: true, status: 200, headers: { get: () => 'application/octet-stream' },
    text: async () => '<!DOCTYPE html><html></html>',
  }));
  let msg2 = '';
  try { await api3.downloadStream('hls', 'https://a.com/i.m3u8', {}); } catch (e) { msg2 = e.message; }
  ok('[20] content-type 不对但内容是 html 也要拒', /网页/.test(msg2), msg2);
}

/* [21] downloadStream 走 DASH */
{
  const mpd = `<MPD mediaPresentationDuration="PT8S"><Period><AdaptationSet>
    <Representation id="v" bandwidth="100">
      <SegmentTemplate media="s-$Number$.m4s" timescale="1000" duration="4000" startNumber="1"/>
    </Representation>
  </AdaptationSet></Period></MPD>`;
  const api2 = makeApi(async () => ({
    ok: true, status: 200, headers: { get: () => 'video/mp4' },
    arrayBuffer: async () => new Uint8Array(2).buffer,
    text: async () => mpd,
  }));
  const r = await api2.downloadStream('dash', 'https://a.com/x/m.mpd', {});
  eq('[21] DASH 两段', r.segments, 2);
  eq('[21] DASH 扩展名 mp4', r.ext, '.mp4');
}

/* [22] 源码守护 */
{
  ok('[22] MAX_SEGMENTS 有上限', /const MAX_SEGMENTS = \d+;/.test(SRC));
  ok('[22] MAX_BYTES 是 2GB', /const MAX_BYTES = 2 \* 1024 \* 1024 \* 1024;/.test(SRC));
  ok('[22] 并发上限 6', /Math\.min\(6, opt\.segmentConcurrency \|\| 4\)/.test(SRC));
  ok('[22] 槽位按下标落位（保证顺序）', /slots\[i \+ offset\] = buf;/.test(SRC));
  ok('[22] IV 按分片序号而不是完成顺序', /seqIv\(startSeq \+ ivIndex\)/.test(SRC));
  ok('[22] 每段发请求前检查取消', /if \(signal && signal\.aborted\) throw new Error\('已取消'\);/.test(SRC));
}

/* ------------------------------------------------------------------ 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`lib/stream.js：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
