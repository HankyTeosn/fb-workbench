/* 04 下载中心 · 页面扫描

   跑法：node tools/verify-m04-scan.mjs

   scan.js 是「按需注入」的页面脚本：用户点下载时把这一坨塞进页面，扫一遍能下什么。
   它出错的表现特别软——列表里少一条、或者混进一堆 .ts 分片、或者把 blob: 地址当成可下载项
   点下去报错。所以这里用假 DOM 把五条来源（元素 / 网络 / meta / JSON-LD / 页面全局）挨个喂一遍。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '04', 'scan.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function el(tag, props = {}, sources = []) {
  return Object.assign({
    tagName: tag.toUpperCase(),
    currentSrc: '',
    src: '',
    poster: '',
    videoWidth: 0,
    videoHeight: 0,
    duration: 0,
    getAttribute: (k) => props[k] ?? null,
    querySelectorAll: () => sources,
  }, props);
}

/* 造一个最小可跑的页面环境，跑完 scan.js 并调用它导出的扫描函数 */
function scan(page = {}) {
  const win = {};
  const doc = {
    title: page.title || '页面标题',
    querySelector: (sel) => (page.meta || {})[sel] || null,
    querySelectorAll: (sel) => {
      if (sel === 'video, audio') return page.media || [];
      if (sel.indexOf('og:video') >= 0 || sel.indexOf('twitter:player:stream') >= 0) return page.videoMeta || [];
      if (sel.indexOf('ld+json') >= 0) return page.ldjson || [];
      return [];
    },
  };
  const perf = {
    getEntriesByType: () => (page.resources || []).map((name) => ({ name, transferSize: 100 })),
  };
  const location = { href: 'https://example.com/page' };
  new Function('window', 'document', 'performance', 'location', SRC)(win, doc, perf, location);
  if (typeof win.__FBVD_SCAN__ !== 'function') throw new Error('scan.js 没导出 __FBVD_SCAN__');
  return win.__FBVD_SCAN__();
}

const urls = (r) => r.items.map((i) => i.url);

console.log('[1] 分类与过滤');
{
  const r = scan({
    resources: [
      'https://cdn.test/a.m3u8?token=1',      /* 流：带参数也要认 */
      'https://cdn.test/b.mp4',
      'https://cdn.test/c.ts',                 /* 分片：网络来源不该收 */
      'https://cdn.test/d.webm',
      'https://cdn.test/e.mpd',
    ],
  });
  const byUrl = Object.fromEntries(r.items.map((i) => [i.url, i.kind]));
  check('m3u8 带查询串也算流', byUrl['https://cdn.test/a.m3u8?token=1'] === 'stream', JSON.stringify(byUrl));
  check('mp4 算文件', byUrl['https://cdn.test/b.mp4'] === 'file', '');
  check('mpd 算流', byUrl['https://cdn.test/e.mpd'] === 'stream', '');
  check('网络来源里的 .ts 分片不收', byUrl['https://cdn.test/c.ts'] === undefined, JSON.stringify(Object.keys(byUrl)));
}

console.log('[2] blob 与非法地址');
{
  const r = scan({
    media: [el('video', { currentSrc: 'blob:https://x/abc' })],
    resources: ['blob:https://x/def', 'ftp://x/a.mp4', 'https://ok.test/v.mp4'],
  });
  check('blob: 一律不进清单（下不了）', !urls(r).some((u) => u.indexOf('blob:') === 0), JSON.stringify(urls(r)));
  check('非 http(s) 不收', !urls(r).some((u) => u.indexOf('ftp:') === 0), '');
  check('正常地址照收', urls(r).indexOf('https://ok.test/v.mp4') >= 0, '');
}

console.log('[3] 同一个地址被多处发现时合并信息');
{
  const r = scan({
    media: [el('video', {
      currentSrc: 'https://cdn.test/same.mp4',
      poster: 'https://img.test/poster.jpg',
      videoWidth: 1920,
      videoHeight: 1080,
      duration: 92.6,
      title: '视频标题',
    })],
    resources: ['https://cdn.test/same.mp4'],
  });
  const it = r.items.find((i) => i.url === 'https://cdn.test/same.mp4');
  check('只留一条（不重复列出）', r.items.filter((i) => i.url === 'https://cdn.test/same.mp4').length === 1, '');
  check('分辨率带上来', it.res === '1920×1080', it.res);
  check('时长四舍五入', it.duration === 93, String(it.duration));
  check('标题带上来', it.title === '视频标题', it.title);
  check('元素海报优先于页面兜底图', it.poster === 'https://img.test/poster.jpg', it.poster);
}

console.log('[4] 页面分享图只是兜底');
{
  const r = scan({
    meta: { 'meta[property="og:image"], meta[property="og:image:secure_url"], meta[name="twitter:image"], meta[itemprop="thumbnailUrl"]': { content: 'https://img.test/og.jpg' } },
    media: [el('video', { currentSrc: 'https://cdn.test/noposter.mp4' })],
    videoMeta: [{ content: 'https://cdn.test/frommeta.mp4' }],
  });
  const a = r.items.find((i) => i.url === 'https://cdn.test/noposter.mp4');
  check('元素没有海报时用页面分享图', a.poster === 'https://img.test/og.jpg', a.poster);
}

console.log('[5] meta 与 JSON-LD');
{
  const r = scan({
    title: '某视频页',
    videoMeta: [{ content: 'https://cdn.test/og-video.mp4' }],
    ldjson: [
      { textContent: JSON.stringify({ contentUrl: 'https://cdn.test/ld-1.mp4', name: 'LD 标题' }) },
      { textContent: JSON.stringify([{ video: { contentUrl: 'https://cdn.test/ld-2.m3u8' } }]) },
      { textContent: '{ 这不是 JSON' },
      { textContent: '' },
    ],
  });
  check('og:video 收进来', urls(r).indexOf('https://cdn.test/og-video.mp4') >= 0, '');
  check('JSON-LD 单对象收进来', urls(r).indexOf('https://cdn.test/ld-1.mp4') >= 0, '');
  check('JSON-LD 数组 + video.contentUrl 也认', urls(r).indexOf('https://cdn.test/ld-2.m3u8') >= 0, '');
  check('坏 JSON 不抛异常', r.ok === true, '');
}

console.log('[6] 页面全局变量（限制深度、防环、只认 http）');
{
  const shared = { videoUrl: 'https://cdn.test/global.mp4' };
  const deep = { a: { b: { c: { d: { e: { url: 'https://cdn.test/too-deep.mp4' } } } } } };
  /* 自引用：walk 必须能停下来 */
  deep.self = deep;
  scan.globalState = null;
  const win = {};
  const doc = { title: 't', querySelector: () => null, querySelectorAll: () => [] };
  const perf = { getEntriesByType: () => [] };
  const shim = 'window.__INITIAL_STATE__ = arguments[4]; window.__NUXT__ = arguments[5];';
  new Function('window', 'document', 'performance', 'location', SRC + ';' + shim)(win, doc, perf, { href: 'https://e.t/' }, deep, shared);
  const r = win.__FBVD_SCAN__();
  check('页面全局里的直链被收进来', urls(r).indexOf('https://cdn.test/global.mp4') >= 0, JSON.stringify(urls(r)));
  check('太深的不挖（深度上限 4）', urls(r).indexOf('https://cdn.test/too-deep.mp4') < 0, JSON.stringify(urls(r)));
  check('自引用不会把扫描搞死', r.ok === true, '');
}

console.log('[7] 排序与上限');
{
  const resources = [];
  for (let i = 0; i < 60; i++) resources.push('https://cdn.test/f' + i + '.mp4');
  resources.push('https://cdn.test/stream.m3u8');
  const r = scan({ resources });
  check('流排在最前面（先给能直接下的）', r.items[0].kind === 'stream', r.items[0] && r.items[0].kind);
  check('最多返回 40 条', r.items.length === 40, String(r.items.length));
  check('total 是全部数量，不是截断后的', r.total === 61, String(r.total));
  const sizes = r.items.filter((i) => i.kind === 'file').slice(0, 5).map((i) => i.size);
  check('同类型按体积从大到小（同样是 100 时保持稳定）', sizes.every((s) => s === 100), JSON.stringify(sizes));
}

console.log('[8] 源码守护');
{
  check('m3u8/mpd 判流', /isStream\(u\) \{ return \/\\\.\(m3u8\|mpd\)/.test(SRC), '');
  check('网络来源只收流与直链（不收分片）', /if \(!isStream\(u\) && !isDirect\(u\)\) return;/.test(SRC), '');
  check('blob 在 add 里被挡', /if \(\/\^blob:\/i\.test\(url\)\) return;/.test(SRC), '');
  check('行走深度上限 4', /depth > 4/.test(SRC), '');
  check('清单截断 40 条', /items: items\.slice\(0, 40\)/.test(SRC), '');
  check('返回 total 用未截断的长度', /total: items\.length/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 页面扫描全部通过（${assertions} 项）`);
