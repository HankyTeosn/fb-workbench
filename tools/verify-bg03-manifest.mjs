/* 2.5.176 HLS/DASH 清单解析与文件名
 *
 * 为什么值得测：
 *   - decodeEfg 解析错 → 用户看到的全是「视频」，不知道该下哪个
 *   - parseMpd 拼错 URL → 下下来是个 404 的 HTML
 *   - buildFilename 串行 replace → 标题里本来就带 {title} 会被换两遍
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'bg', '03.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 200)) + ' 里没有 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0, started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const DECODE_EFG = sliceBalanced('function decodeEfg(url) {');
const PARSE_ATTRS = sliceBalanced('function parseAttrs(str) {');
const PARSE_MPD = sliceBalanced('async function parseMpd(text, baseUrl) {');
const PARSE_MANIFEST = sliceBalanced('async function parseManifest(url) {');
const HOST_OF = sliceBalanced('function hostOfUrl(u) {');
const BUILD_NAME = sliceBalanced('function buildFilename(it) {');

/* buildFilename 现在靠 extOf 定扩展名，光切它会在沙箱里 ReferenceError。
   常量表跨行，不能按行切，按分号切。 */
function sliceConst(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  const end = SRC.indexOf(';\n', i);
  if (end < 0) throw new Error('分号找不到：' + sig);
  return SRC.slice(i, end + 2);
}
const EXT_OK_SRC = sliceConst('const EXT_OK =');
const EXT_STRIP_SRC = sliceConst('const EXT_STRIP =');
const IMAGE_EXT_SRC = sliceConst('const IMAGE_EXT =');
const CLEAN_EXT = sliceBalanced('function cleanExt(value) {');
const EXT_FROM_URL = sliceBalanced('function extFromUrl(url) {');
const EXT_FROM_QUERY = sliceBalanced('function extFromQuery(url) {');
const EXT_OF = sliceBalanced('function extOf(it) {');

/* QUALITY_MAP / DEFAULTS 从源码里抄出来（常量，改动会被 check.mjs 抓到） */
const QUALITY_MAP_SRC = SRC.slice(SRC.indexOf('const QUALITY_MAP = {'), SRC.indexOf('};', SRC.indexOf('const QUALITY_MAP = {')) + 2);
const DEFAULTS_SRC = SRC.slice(SRC.indexOf('const DEFAULTS = {'), SRC.indexOf('};', SRC.indexOf('const DEFAULTS = {')) + 2);

const BODY = [
  QUALITY_MAP_SRC,
  DEFAULTS_SRC,
  'var settings = __settings;',
  'function stamp() { return __stamp; }',
  'function sanitize(s, max) {',
  '  var t = String(s == null ? "" : s).replace(/[\\\\/:*?"<>|\\r\\n\\t]/g, " ").replace(/\\s+/g, " ").trim();',
  '  return t.slice(0, max || 70) || "";',
  '}',
  DECODE_EFG, PARSE_ATTRS, PARSE_MPD, PARSE_MANIFEST, HOST_OF,
  EXT_OK_SRC, EXT_STRIP_SRC, IMAGE_EXT_SRC,
  CLEAN_EXT, EXT_FROM_URL, EXT_FROM_QUERY, EXT_OF, BUILD_NAME,
  'return { decodeEfg: decodeEfg, parseAttrs: parseAttrs, parseMpd: parseMpd,',
  '  parseManifest: parseManifest, hostOfUrl: hostOfUrl, buildFilename: buildFilename,',
  '  extOf: extOf };',
].join('\n');

function boot(o) {
  o = o || {};
  const calls = { fetch: [] };
  const mod = new Function(
    '__settings', '__stamp', 'TextDecoder', 'Uint8Array', 'atob', 'URL', 'JSON', 'Math', 'String', 'parseInt', 'fetch',
    BODY
  )(
    o.settings || { template: '{page}-{quality}-{date}', subfolder: true, concurrency: 2, prefer: 'hd' },
    o.stamp === undefined ? '2024-01-02' : o.stamp,
    TextDecoder, Uint8Array,
    (s) => Buffer.from(s, 'base64').toString('binary'),
    URL, JSON, Math, String, parseInt,
    (url, opt) => {
      calls.fetch.push([url, opt]);
      return Promise.resolve(o.fetchReply ? o.fetchReply(url) : { ok: false, status: 404, text: async () => '' });
    }
  );
  return { mod, calls };
}

const b64u = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ========== [1] decodeEfg ========== */
{
  const b = boot({});
  eq('[1] 没有 efg 参数给 null', b.mod.decodeEfg('https://v.fb.com/x.mp4'), null);
  eq('[1] efg 是空串给 null', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg='), null);
  eq('[1] 坏 base64 给 null', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=!!!!'), null);
  eq('[1] 不是 URL 也给 null', b.mod.decodeEfg('not a url'), null);
}

{
  /* C3.720 → 720P */
  const efg = b64u(JSON.stringify({ vencode_tag: 'C3.720' }));
  const b = boot({});
  eq('[1] C3 标签转成清晰度', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=' + efg), '720P');
}

{
  const efg = b64u(JSON.stringify({ vencode_tag: 'C3.1080' }));
  const b = boot({});
  eq('[1] 四位数也认', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=' + efg), '1080P');
}

{
  const efg = b64u(JSON.stringify({ vencode_tag: 'C3.7' }));
  const b = boot({});
  eq('[1] 不足两位不认（退回原文）', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=' + efg), 'C3.7');
}

{
  /* 走 QUALITY_MAP */
  const efg = b64u(JSON.stringify({ vencode_tag: 'oep_hd' }));
  const b = boot({});
  eq('[1] 查表', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=' + efg), '高清HD');
}

{
  /* 三个字段名的优先顺序 */
  const b = boot({});
  const mk = (o) => 'https://v.fb.com/x.mp4?efg=' + b64u(JSON.stringify(o));
  eq('[1] vencode_tag 优先', b.mod.decodeEfg(mk({ vencode_tag: 'oep_720', encoding_tag: 'oep_480' })), '720P');
  eq('[1] 没有 vencode_tag 用 encoding_tag', b.mod.decodeEfg(mk({ encoding_tag: 'oep_480' })), '480P');
  eq('[1] 再退 vcodec', b.mod.decodeEfg(mk({ vcodec: 'oep_360' })), '360P');
}

{
  /* 表里没有的标签截 12 位 */
  const efg = b64u(JSON.stringify({ vencode_tag: 'unknown_tag_is_long_long' }));
  const b = boot({});
  eq('[1] 认不出截 12 位', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=' + efg), 'unknown_tag_');
}

{
  const efg = b64u(JSON.stringify({ other: 1 }));
  const b = boot({});
  eq('[1] 三个字段都没有给 null', b.mod.decodeEfg('https://v.fb.com/x.mp4?efg=' + efg), null);
}

/* ========== [2] parseAttrs ========== */
{
  const b = boot({});
  eq('[2] 两个属性', b.mod.parseAttrs(' id="a" height="720"'), { id: 'a', height: '720' });
  eq('[2] 单引号不认', b.mod.parseAttrs(" id='a'"), {});
  eq('[2] 空值也给', b.mod.parseAttrs(' id=""'), { id: '' });
  eq('[2] 带冒号的键', b.mod.parseAttrs(' xlink:href="u"'), { 'xlink:href': 'u' });
  eq('[2] 空串给空对象', b.mod.parseAttrs(''), {});
}

/* ========== [3] parseMpd ========== */
{
  const mpd = '<MPD><Period><AdaptationSet>'
    + '<Representation id="1" width="1280" height="720"><BaseURL>https://cdn/a.mp4</BaseURL></Representation>'
    + '<Representation id="2" width="1920" height="1080"><BaseURL>https://cdn/b.mp4</BaseURL></Representation>'
    + '</AdaptationSet></Period></MPD>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/x.mpd');
  eq('[3] 两条', out.length, 2);
  eq('[3] 绝对地址照抄', out[0].url, 'https://cdn/a.mp4');
  eq('[3] 720P 标签', out[0].label, '720P');
  eq('[3] 分辨率', out[0].res, '1280×720');
  eq('[3] 1080P', out[1].label, '1080P');
}

{
  /* 相对地址按 baseUrl 拼 */
  const mpd = '<Representation id="1" height="480"><BaseURL>./seg/a.mp4</BaseURL></Representation>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/dir/x.mpd');
  eq('[3] 相对地址拼成绝对', out[0].url, 'https://v.fb.com/dir/seg/a.mp4');
}

{
  /* 没有 height 用 id */
  const mpd = '<Representation id="R7"><BaseURL>https://cdn/a.mp4</BaseURL></Representation>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/x.mpd');
  eq('[3] 没高用 id', out[0].label, 'ID R7');
  eq('[3] 没高没宽分辨率为 null', out[0].res, null);
}

{
  /* 没有 id 也没有高 */
  const mpd = '<Representation><BaseURL>https://cdn/a.mp4</BaseURL></Representation>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/x.mpd');
  eq('[3] 都没有写「视频」', out[0].label, '视频');
}

{
  /* 没有 BaseURL 的跳过 */
  const mpd = '<Representation id="1" height="720"></Representation>'
    + '<Representation id="2" height="480"><BaseURL>https://cdn/b.mp4</BaseURL></Representation>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/x.mpd');
  eq('[3] 没 BaseURL 的跳过', out.length, 1);
  eq('[3] 留下的是有条地址的', out[0].url, 'https://cdn/b.mp4');
}

{
  /* 只有宽没有高 */
  const mpd = '<Representation id="1" width="1280"><BaseURL>https://cdn/a.mp4</BaseURL></Representation>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/x.mpd');
  eq('[3] 只有宽不给分辨率', out[0].res, null);
  eq('[3] 只有宽用 id 当标签', out[0].label, 'ID 1');
}

{
  /* BaseURL 有前后空白 */
  const mpd = '<Representation id="1" height="720"><BaseURL>\n  https://cdn/a.mp4  \n</BaseURL></Representation>';
  const b = boot({});
  const out = await b.mod.parseMpd(mpd, 'https://v.fb.com/x.mpd');
  eq('[3] 地址 trim', out[0].url, 'https://cdn/a.mp4');
}

{
  /* 空 MPD */
  const b = boot({});
  eq('[3] 没有 Representation 给空数组', await b.mod.parseMpd('<MPD></MPD>', 'https://v.fb.com/x.mpd'), []);
}

/* ========== [4] parseManifest ========== */
{
  const b = boot({
    fetchReply: () => ({
      ok: true,
      text: async () => '<MPD><Representation id="1" height="720"><BaseURL>https://cdn/a.mp4</BaseURL></Representation></MPD>',
    }),
  });
  const out = await b.mod.parseManifest('https://v.fb.com/x.mpd');
  eq('[4] 认 MPD 并解析', out.length, 1);
  eq('[4] 带 cookie', b.calls.fetch[0][1], { credentials: 'include' });
}

{
  const b = boot({ fetchReply: () => ({ ok: true, text: async () => '<Representation id="1" height="480"><BaseURL>https://cdn/a.mp4</BaseURL></Representation>' }) });
  const out = await b.mod.parseManifest('https://v.fb.com/x.mpd');
  eq('[4] 只有 Representation 也当 MPD', out.length, 1);
}

{
  /* 不是 MPD（比如直接返回 m3u8 或 HTML）→ 空数组 */
  const b = boot({ fetchReply: () => ({ ok: true, text: async () => '#EXTM3U\n#EXT-X-VERSION:3\n' }) });
  eq('[4] m3u8 不归这里管', await b.mod.parseManifest('https://v.fb.com/x.m3u8'), []);
}

{
  const b = boot({ fetchReply: () => ({ ok: true, text: async () => '<html>login</html>' }) });
  eq('[4] HTML 给空数组', await b.mod.parseManifest('https://v.fb.com/x.mpd'), []);
}

{
  const b = boot({ fetchReply: () => ({ ok: false, status: 403, text: async () => '' }) });
  eq('[4] HTTP 不通给空数组', await b.mod.parseManifest('https://v.fb.com/x.mpd'), []);
}

{
  const b = boot({ fetchReply: () => { throw new Error('net'); } });
  eq('[4] 网络错不往外抛', await b.mod.parseManifest('https://v.fb.com/x.mpd'), []);
}

{
  const b = boot({ fetchReply: () => ({ ok: true, text: async () => { throw new Error('read fail'); } }) });
  eq('[4] 读 body 失败也不抛', await b.mod.parseManifest('https://v.fb.com/x.mpd'), []);
}

/* ========== [5] hostOfUrl ========== */
{
  const b = boot({});
  eq('[5] 去 www', b.mod.hostOfUrl('https://www.facebook.com/v/1'), 'facebook.com');
  eq('[5] 保留子域', b.mod.hostOfUrl('https://video.fbcdn.net/a.mp4'), 'video.fbcdn.net');
  eq('[5] 坏地址给空串', b.mod.hostOfUrl('nope'), '');
  eq('[5] 空串给空串', b.mod.hostOfUrl(''), '');
  eq('[5] http 也认', b.mod.hostOfUrl('http://x.com/a'), 'x.com');
}

/* ========== [6] buildFilename ========== */
const IT = { page: '我的主页', host: 'facebook.com', url: 'https://www.facebook.com/v/1', quality: '720P', seq: 3 };

{
  const b = boot({});
  eq('[6] 默认模板', b.mod.buildFilename(IT), '我的主页/我的主页-720P-2024-01-02.mp4');
}

{
  /* 不留子目录 */
  const b = boot({ settings: { template: '{page}-{quality}-{date}', subfolder: false } });
  eq('[6] 不要子目录', b.mod.buildFilename(IT), '我的主页-720P-2024-01-02.mp4');
}

{
  /* 占位符全认识 */
  const b = boot({ settings: { template: '{page}_{host}_{quality}_{date}_{index}', subfolder: false } });
  eq('[6] 六个占位符', b.mod.buildFilename(IT), '我的主页_facebook.com_720P_2024-01-02_3.mp4');
}

{
  /* 不认识的占位符原样留着 */
  const b = boot({ settings: { template: '{page}-{unknown}', subfolder: false } });
  eq('[6] 不认识的占位符不动', b.mod.buildFilename(IT), '我的主页-{unknown}.mp4');
}

{
  /* 一次性替换：标题里带 {title} 不会被换第二遍 */
  const b = boot({ settings: { template: '{page}', subfolder: false } });
  const it = Object.assign({}, IT, { page: 'A{title}B' });
  eq('[6] 不串行替换', b.mod.buildFilename(it), 'A{title}B.mp4');
}

{
  /* 原标题带 .MP4 要剥掉（大小写不敏感） */
  const b = boot({ settings: { template: '{page}', subfolder: false } });
  eq('[6] 剥大写扩展名', b.mod.buildFilename(Object.assign({}, IT, { page: 'X.MP4' })), 'X.mp4');
  eq('[6] 剥 m4a', b.mod.buildFilename(Object.assign({}, IT, { page: 'X.m4a' })), 'X.mp4');
  eq('[6] 剥 ts', b.mod.buildFilename(Object.assign({}, IT, { page: 'X.ts' })), 'X.mp4');
}

{
  /* 剥完什么都不剩 → video */
  const b = boot({ settings: { template: '{page}', subfolder: false } });
  eq('[6] 只剩扩展名时给 video', b.mod.buildFilename(Object.assign({}, IT, { page: '.mp4' })), 'video.mp4');
}

{
  /* 非法字符换空格 */
  const b = boot({ settings: { template: '{page}', subfolder: false } });
  eq('[6] 斜杠换空格', b.mod.buildFilename(Object.assign({}, IT, { page: 'A/B' })), 'A B.mp4');
}

{
  /* 没 quality 给「视频」 */
  const b = boot({ settings: { template: '{quality}', subfolder: false } });
  eq('[6] 没清晰度写视频', b.mod.buildFilename({ page: 'p', url: 'https://x.com/a' }), '视频.mp4');
}

{
  /* host 从 url 反推 */
  const b = boot({ settings: { template: '{host}', subfolder: false } });
  eq('[6] 没给 host 从 url 取', b.mod.buildFilename({ page: 'p', url: 'https://www.facebook.com/v/1', quality: 'HD' }), 'facebook.com.mp4');
}

{
  /* 没有 template 用 DEFAULTS（subfolder 显式给 true：真机上 settings 是 DEFAULTS 的副本） */
  const b = boot({ settings: { subfolder: true }, stamp: 'D1' });
  eq('[6] 没模板用默认', b.mod.buildFilename(IT), '我的主页/我的主页-720P-D1.mp4');
}

{
  /* 子目录名用 page，没有就用 FB素材 */
  const b = boot({ settings: { template: '{quality}', subfolder: true } });
  eq('[6] 没 page 用 FB素材 当目录', b.mod.buildFilename({ quality: 'HD', url: 'https://x.com/a' }), 'FB素材/HD.mp4');
}

{
  /* seq 缺省 1 */
  const b = boot({ settings: { template: '{index}', subfolder: false } });
  eq('[6] seq 缺省 1', b.mod.buildFilename({ page: 'p', url: 'https://x.com/a' }), '1.mp4');
}

/* ========== [7] 源码守护 ========== */
const guards = [
  ['[7] efg 认三个字段名', () => DECODE_EFG.indexOf('json.vencode_tag || json.encoding_tag || json.vcodec') >= 0],
  ['[7] efg 补 base64 补位', () => DECODE_EFG.indexOf("while (b64.length % 4) b64 += '=';") >= 0],
  ['[7] C3 正则要两位以上', () => DECODE_EFG.indexOf('/C3\\.(\\d{2,4})/i') >= 0],
  ['[7] 认不出截 12 位', () => DECODE_EFG.indexOf('String(tag).slice(0, 12)') >= 0],
  ['[7] MPD 必须带 BaseURL', () => PARSE_MPD.indexOf('if (!bm) continue;') >= 0],
  ['[7] 相对地址按 base 拼', () => PARSE_MPD.indexOf('new URL(mediaUrl, baseUrl).href') >= 0],
  ['[7] 清单请求带 cookie', () => PARSE_MANIFEST.indexOf("credentials: 'include'") >= 0],
  ['[7] 只看 MPD 不看 m3u8', () => PARSE_MANIFEST.indexOf('/<MPD\\b|<Representation\\b/i') >= 0],
  ['[7] 一次性替换占位符', () => BUILD_NAME.indexOf('.replace(/\\{(page|title|host|quality|date|index)\\}/g,') >= 0],
  ['[7] 剥扩展名走 EXT_STRIP（表驱动，带 i）', () => BUILD_NAME.indexOf('.replace(EXT_STRIP,') >= 0 && EXT_STRIP_SRC.indexOf("'i')") >= 0],
  ['[7] 扩展名表里有图片格式', () => EXT_OK_SRC.indexOf("'png'") >= 0 && EXT_OK_SRC.indexOf("'jpg'") >= 0],
  ['[7] 剥完为空图片叫 image', () => BUILD_NAME.indexOf("IMAGE_EXT.has(extOf(it)) ? 'image' : 'video'") >= 0],
  ['[7] 子目录在文件名前面', () => BUILD_NAME.indexOf("const dir = settings.subfolder ? sanitize(it.page || 'FB素材', 30) + '/' : '';") >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ HLS/DASH 清单解析：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ HLS/DASH 清单解析全部通过（' + pass + ' 项）');
