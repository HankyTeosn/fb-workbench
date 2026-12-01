// 03 内容脚本 · 卡片定位 / 候选源 / 页面名 / 模型（node tools/verify-m03-collect.mjs）
// 这些函数只跑在广告资料库页面上，出错都是静默的：找到错的卡片 → 页面名取错 →
// 下载下来的文件名是一串乱码；候选源漏一条 → 用户只能拿到 360 的那条。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '03/content.js'), 'utf8');

/* ---------- 切源码 ---------- */
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('找不到函数：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (let j = i; j < SRC.length; j++) {
    const c = SRC[j];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (!depth) return SRC.slice(at, j + 1);
    }
  }
  throw new Error('花括号没配平：' + signature);
}

const BODY = [
  /* extractEmbedded 要扫整页 <script>，那是另一件事；这里只关心卡片/候选源，桩成空 */
  'function extractEmbedded() { return []; }',
  /* collectCandidates 会先问「这批地址属于哪条已抓到的广告」——那是抓包那侧的事，
     这里桩成"认不出来"，让它走 performance 那条主路。 */
  'function recordFor() { return null; }',
  'function recordSources() { return []; }',
  sliceFn('function resOf(v)'),
  sliceFn('function idTokens(u)'),
  sliceFn('function efgInfo(url)'),
  sliceFn('function qualityLabel(url)'),
  sliceFn('function findCard(video)'),
  sliceFn('function collectCandidates(video)'),
  /* collectManifests 已经删了：03/content.js:320 的注释写着「不再使用全页清单猜测
     卡片归属」，改由卡片自己带的 <video> 反推源。这里不再拼它，也不再测它。 */
  sliceFn('function extractPageName(card)'),
  sliceFn('function buildModel(video)'),
  'return { resOf, idTokens, qualityLabel, findCard, collectCandidates, extractPageName, buildModel };',
].join('\n\n');

/* ---------- 假 DOM ---------- */
function box(o) {
  const el = {
    innerText: o.text || '',
    poster: o.poster || '',
    src: o.src || '',
    currentSrc: o.currentSrc !== undefined ? o.currentSrc : (o.src || ''),
    duration: o.duration === undefined ? 30.5 : o.duration,
    width: o.width === undefined ? 320 : o.width,
    height: o.height === undefined ? 200 : o.height,
    videoWidth: o.videoWidth === undefined ? 0 : o.videoWidth,
    videoHeight: o.videoHeight === undefined ? 0 : o.videoHeight,
    parentElement: null,
    _kids: o.kids || {},
    _up: o.up || null,
    getBoundingClientRect() { return { width: el.width, height: el.height, top: 0, left: 0 }; },
    querySelectorAll(sel) { return el._kids[sel] || []; },
    closest(sel) { return sel === '[data-lynx-uri]' ? (o.lynx || null) : (o.anchor || null); },
    getAttribute(k) { return (o.attrs || {})[k] === undefined ? null : (o.attrs || {})[k]; },
  };
  return el;
}

/* chain: [video, p1, p2, ...] 由里往外串起来 */
function chain(nodes) {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].parentElement = nodes[i + 1];
  return nodes[0];
}

/* ---------- 测试框架 ---------- */
let pass = 0;
const fails = [];
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push({ name, got: a, want: b });
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push({ name, got: 'false', want: detail || 'true' });
}

/* ---------- 沙箱 ---------- */
function mkEnv(opt) {
  const o = opt || {};
  const resources = o.resources || [];
  const performance = {
    getEntriesByType(type) { return type === 'resource' ? resources : []; },
  };
  const document = {
    querySelectorAll(sel) {
      if (sel === 'script') return o.scripts || [];
      if (sel === 'a[href]') return o.anchors || [];
      return [];
    },
  };
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const fn = new Function('MAX_CLIMB', '$$', 'document', 'performance', BODY);
  const api = fn(14, $$, document, performance);
  return api;
}

/* ---------- [1] findCard：往上爬找卡片 ---------- */
{
  /* 每一层都恰好包着一个 video —— 这是真页面的形状，也是 `vids === 1` 的前提 */
  const oneVid = { video: [{}] };
  const video = box({ width: 400, height: 260, kids: oneVid });
  const inner = box({ text: '', width: 400, height: 260, kids: oneVid });
  const card = box({ text: '品牌名\n这是一条广告的正文，够长了', width: 400, height: 300, kids: oneVid });
  const outer = box({ text: 'outer', width: 1200, height: 900, kids: oneVid });
  const v = chain([video, inner, card, outer]);
  const env = mkEnv();
  check('[1] 找到有正文、高度合适的那层', env.findCard(v), card);

  /* 没有正文的层不算卡片，但会记成 lastSingle 兜底 */
  const v2 = chain([
    box({ width: 400, height: 260, kids: oneVid }),
    box({ text: '', width: 400, height: 260, kids: oneVid }),
    box({ text: '', width: 400, height: 260, kids: oneVid }),
  ]);
  const r2 = mkEnv().findCard(v2);
  ok('[1] 没有正文时退到最里面那个单视频层', r2 && r2.getBoundingClientRect().width === 400, '拿到一层');

  /* 太窄的层不算卡片。要让这条在行为上可测，得让「兜底」和「候选卡片」不是同一层：
     video.parentElement 是中性垫片，候选卡片在垫片上面一层。 */
  const pad = box({ width: 200, height: 200, kids: oneVid });
  const narrow = box({ text: '正文够长的一段话', width: 200, height: 300, kids: oneVid });
  const v3 = chain([box({ width: 200, height: 200, kids: oneVid }), pad, narrow]);
  ok('[1] 宽 200 即使有正文也不当卡片', mkEnv().findCard(v3) !== narrow, '被选中了');

  /* 正文太短也不算。要可测：把短正文那层放在「够长」那层外面 ——
     有门槛时卡片停在里层的 good，没门槛时会被外层的 short 覆盖掉。 */
  const good = box({ text: '这是一条广告的正文，够长了', width: 400, height: 300, kids: oneVid });
  const short = box({ text: '短', width: 400, height: 300, kids: oneVid });
  const v3b = chain([box({ width: 400, height: 200, kids: oneVid }), good, short]);
  check('[1] 正文只有 1 个字不覆盖里层那张卡片', mkEnv().findCard(v3b), good);

  /* 超高容器会让循环 break。注意兜底链最后一项是 video.parentElement，
     所以真断下来时拿到的仍可能是那个超高容器 —— 现状如此，钉住。 */
  const tall = box({ text: '正文够长的一段话', width: 400, height: 5000, kids: oneVid });
  const v4 = chain([box({ width: 400, height: 200, kids: oneVid }), tall]);
  const r4 = mkEnv().findCard(v4);
  ok('[1] 超高容器会被 break 掉，但兜底仍可能返回它（现状）', r4 === tall, '不是 tall');

  /* 有 [data-lynx-uri] 时优先拿它 */
  const lynx = box({ text: 'lynx' });
  const v5 = box({ width: 400, height: 260, lynx });
  ok('[1] 有 data-lynx-uri 时优先', mkEnv().findCard(v5) === lynx, '不是 lynx');
}

/* ---------- [2] collectCandidates：候选源 ---------- */
{
  const src = 'https://video.fbcdn.net/x/1234567890_abc.mp4';
  const video = box({ src, kids: { 'source[src]': [{ src: 'https://video.fbcdn.net/x/alt.mp4' }] } });
  const env = mkEnv({
    resources: [
      { initiatorType: 'media', name: 'https://video.fbcdn.net/x/1234567890_abc.mp4', transferSize: 100 },
      { initiatorType: 'media', name: 'https://video.fbcdn.net/other/999.mp4', transferSize: 999 },
      { initiatorType: 'other', name: 'https://example.com/a.png' },
    ],
  });
  const list = env.collectCandidates(video);
  ok('[2] 收 currentSrc', list.indexOf(src) >= 0, JSON.stringify(list));
  ok('[2] 收 <source> 的 src', list.indexOf('https://video.fbcdn.net/x/alt.mp4') >= 0, JSON.stringify(list));
  ok('[2] 只有含同一 token 的网络请求才收', list.indexOf('https://video.fbcdn.net/other/999.mp4') < 0, JSON.stringify(list));
}

/* ---------- [3] collectCandidates：没有 token 时按体积挑 ---------- */
{
  const video = box({ src: 'https://example.com/numberless' });
  const env = mkEnv({
    resources: [
      { initiatorType: 'media', name: 'https://video.fbcdn.net/a.mp4', transferSize: 10 },
      { initiatorType: 'media', name: 'https://video.fbcdn.net/b.mp4', transferSize: 900 },
      { initiatorType: 'media', name: 'https://video.fbcdn.net/c.mp4', transferSize: 500 },
      { initiatorType: 'media', name: 'https://video.fbcdn.net/d.mp4', transferSize: 400 },
      { initiatorType: 'media', name: 'https://video.fbcdn.net/e.mp4', transferSize: 300 },
      { initiatorType: 'media', name: 'https://video.fbcdn.net/f.mp4', transferSize: 200 },
    ],
  });
  const list = env.collectCandidates(video);
  const net = list.filter((u) => /fbcdn/.test(u));
  check('[3] 最多补 4 条', net.length, 4);
  ok('[3] 按体积从大到小', net[0].endsWith('b.mp4'), JSON.stringify(net));
}

/* ---------- [4] collectCandidates：非 http(s) 不收 ---------- */
{
  const video = box({ src: 'blob:https://www.facebook.com/abc' });
  const env = mkEnv();
  check('[4] blob: 不收', env.collectCandidates(video), []);
}

/* ---------- [5] extractPageName ---------- */
{
  const card = box({
    text: '第一条\n第二条',
    kids: {
      'a[href]': [
        { getAttribute: () => '/profile.php?id=123', innerText: '好名字' },
      ],
    },
  });
  const env = mkEnv({ anchors: [{ getAttribute: () => '/profile.php?id=123', innerText: '好名字' }] });
  check('[5] 从页面的链接里取名字', env.extractPageName(card), '好名字');

  const card2 = box({ text: '第一行就是名字\n第二行' });
  const env2 = mkEnv({ anchors: [] });
  check('[5] 没链接时取第一行', env2.extractPageName(card2), '第一行就是名字');

  const card3 = box({ text: '' });
  const env3 = mkEnv({ anchors: [] });
  check('[5] 全空给 facebook-ad', env3.extractPageName(card3), 'facebook-ad');

  const card4 = box({ text: 'x'.repeat(80) });
  const env4 = mkEnv({ anchors: [] });
  check('[5] 第一行太长也回落', env4.extractPageName(card4), 'facebook-ad');
}

/* ---------- [6] 卡片自带的候选源（原 collectManifests 已删） ---------- */
{
  /* collectCandidates 返回的是地址字符串数组，不是 {url} 对象。 */
  const env = mkEnv({ resources: [] });
  const video = box({ src: 'https://video.fbcdn.net/v/99887766.mp4', duration: 12 });
  const card = box({ text: '品牌\n正文够长', kids: {} });
  chain([video, card]);
  const list = env.collectCandidates(video);
  check('[6] 卡片里那个 <video> 能反推出来', list, ['https://video.fbcdn.net/v/99887766.mp4']);
}

/* ---------- [7] buildModel ---------- */
{
  const src = 'https://video.fbcdn.net/x/1234567890.mp4';
  const video = box({
    src,
    poster: 'https://scontent/p.jpg',
    duration: 42.7,
    videoWidth: 1280,
    videoHeight: 720,
  });
  const card = box({
    text: '品牌\n正文够长',
    width: 400,
    height: 300,
    kids: { 'a[href]': [{ getAttribute: () => '/pages/x/1', innerText: '品牌' }] },
  });
  chain([video, card]);
  const env = mkEnv({ resources: [] });
  const m = env.buildModel(video);
  ok('[7] 拿到模型', !!m, 'null');
  check('[7] 页面名', m.page, '品牌');
  check('[7] 时长四舍五入', m.duration, 43);
  check('[7] 封面', m.poster, 'https://scontent/p.jpg');
  check('[7] 分辨率', m.res, '1280×720');
  ok('[7] 至少一个源', m.sources.length >= 1, '0 个');
  check('[7] 源的 label 走画质', m.sources[0].url, src);

  /* 时长不是有限数 → null */
  const v2 = box({ src, duration: NaN });
  chain([v2, card]);
  const m2 = mkEnv({ resources: [] }).buildModel(v2);
  check('[7] 时长 NaN 给 null', m2.duration, null);

  /* 一个源都没有、但有 currentSrc → 兜底一条「当前播放」 */
  const v3 = box({ currentSrc: 'https://video.fbcdn.net/y/777.mp4', src: 'https://video.fbcdn.net/y/777.mp4' });
  chain([v3, card]);
  const m3 = mkEnv({ resources: [] }).buildModel(v3);
  ok('[7] 有 currentSrc 至少一条', m3.sources.length >= 1, '0 个');
}

/* ---------- [8] 源码守护 ---------- */
{
  ok('[8] MAX_CLIMB 是 14', /const MAX_CLIMB = 14;/.test(SRC));
  ok('[8] 卡片宽度门槛 260', /r\.width >= 260 && vids === 1/.test(SRC));
  ok('[8] 正文至少 12 字', /txt\.length >= 12/.test(SRC));
  ok('[8] 超过 4000 高就 break', /else if \(r\.height > 4000\) break;/.test(SRC));
  ok('[8] 兜底顺序里有 data-lynx-uri', /video\.closest\('\[data-lynx-uri\]'\)/.test(SRC));
  ok('[8] 只收 http(s)', /\^https\?:\/i\.test\(u\)/.test(SRC));
}

/* ---------- 汇总 ---------- */
if (fails.length) {
  fails.forEach((f) => {
    console.log('✗ ' + f.name);
    console.log('    期望 ' + f.want);
    console.log('    实际 ' + f.got);
  });
  console.log('\n' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exitCode = 1;
} else {
  console.log('✓ 03 卡片定位与候选源全部通过（' + pass + ' 过 / 0 失败）');
}
