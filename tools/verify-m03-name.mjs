/* 03 素材下载器 · 落盘文件名

   跑法：node tools/verify-m03-name.mjs

   背景：`bg/03.js`（素材下载器）和 `bg/04.js`（下载中心）各有一份 sanitize / stamp /
   名字构造函数，是两个入口。同一份设置（模板、子目录）喂给两边，落下来的文件名
   理论上该一样。这份测试钉的就是「两边行为对齐」这件事，以及 03 原来缺的两条：
     - `/\.mp4$/` 没有 i，标题 X.MP4 会落成 X.MP4.mp4
     - 剥完扩展名不剩东西时没有兜底，标题叫 .mp4 会落成隐藏文件
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC3 = fs.readFileSync(path.join(EXT, 'bg', '03.js'), 'utf8');
const SRC4 = fs.readFileSync(path.join(EXT, 'bg', '04.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n}\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 3);
}

/* 切一条常量声明（`const X = ...;`）。按行尾切不行 —— EXT_OK 那张表跨了两行，
   只切第一行会留下没闭合的数组字面量，沙箱里直接语法错。所以切到分号。 */
function sliceConst(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf(';\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 2);
}

/* 03 的沙箱：settings 是模块级 let，靠闭包读。
   扩展名那几条（EXT_OK / EXT_STRIP / IMAGE_EXT / cleanExt / extFromUrl / extFromQuery / extOf）
   是 buildFilename 现在真正依赖的，光切 buildFilename 会在沙箱里 ReferenceError，
   所以按表里现有的常量名整块切进来；表本身也从源码切，手抄会漂。 */
function h3(cfg) {
  const body = [
    sliceFn(SRC3, 'function sanitize('),
    sliceFn(SRC3, 'function stamp('),
    sliceFn(SRC3, 'function hostOfUrl('),
    sliceConst(SRC3, 'const EXT_OK ='),
    sliceConst(SRC3, 'const EXT_STRIP ='),
    sliceConst(SRC3, 'const IMAGE_EXT ='),
    sliceFn(SRC3, 'function cleanExt('),
    sliceFn(SRC3, 'function extFromUrl('),
    sliceFn(SRC3, 'function extFromQuery('),
    sliceFn(SRC3, 'function extOf('),
    sliceFn(SRC3, 'function buildFilename('),
  ].join('\n');
  const settings = Object.assign({ template: '{page}-{quality}-{date}', subfolder: true }, cfg || {});
  return new Function(
    'settings', 'DEFAULTS', 'self',
    body + '\nreturn { buildFilename, sanitize, stamp, extOf };'
  )(
    settings,
    { template: '{page}-{quality}-{date}', subfolder: true },
    { FBKit: { fmt: { date: () => '20261108' } } }
  );
}

/* 04 的沙箱：state.settings */
function h4(cfg) {
  const body = [
    sliceFn(SRC4, 'function stamp('),
    sliceFn(SRC4, 'function sanitize('),
    sliceFn(SRC4, 'function buildName('),
  ].join('\n');
  const state = { settings: Object.assign({ template: '{title}-{quality}-{date}', subfolder: true }, cfg || {}) };
  return new Function(
    'state', 'self',
    body + '\nreturn { buildName, sanitize, stamp };'
  )(
    state,
    { FBKit: { fmt: { date: () => '20261108' } } }
  );
}

console.log('[1] 03 基本替换');
{
  const b = h3({ subfolder: false });
  const out = b.buildFilename({ page: '产品视频', quality: '1080P', seq: 1 });
  check('三个占位符都替换掉了', out === '产品视频-1080P-20261108.mp4', out);
  check('没留花括号', out.indexOf('{') < 0, out);
  check('日期走 fmt.date', out.indexOf('20261108') > 0, out);
}

console.log('[2] 03 兜底');
{
  const b = h3({ subfolder: false });
  check('页面名空着用 facebook-ad', b.buildFilename({ page: '' }).indexOf('facebook-ad') === 0, b.buildFilename({ page: '' }));
  const s = b.sanitize('a/b:c*d?e"f<g>h|i', 100);
  check('非法字符换空格', s === 'a b c d e f g h i', s);
  const s2 = b.sanitize('  多   空格  ', 100);
  check('连续空格折一个', s2 === '多 空格', s2);
}

console.log('[3] 03 扩展名（原来这两个都错）');
{
  const b = h3({ subfolder: false });
  /* 只在「末尾」剥扩展名：拼完是 X.MP4-1080P-20261108.mp4 时中间那个 .MP4 是标题的一部分，
     不该动它。真正要防的是文档末尾又叠一个 .mp4。 */
  const upper = b.buildFilename({ page: 'X.MP4', quality: '1080P' });
  check('拼完不会出现 .MP4.mp4 这种双结尾', !/\.(mp4|m4a|ts)\.mp4$/i.test(upper), upper);
  const upperEnd = h3({ template: '{page}', subfolder: false });
  check('模板只剩标题时，大写 .MP4 被剥掉再补 .mp4', upperEnd.buildFilename({ page: 'X.MP4' }) === 'X.mp4', upperEnd.buildFilename({ page: 'X.MP4' }));
  const onlyExt = h3({ template: '{page}', subfolder: false });
  check('模板只剩标题、标题就是 .mp4 时，不会落成隐藏文件', onlyExt.buildFilename({ page: '.mp4' }) === 'video.mp4', onlyExt.buildFilename({ page: '.mp4' }));
  const m4a = h3({ template: '{page}', subfolder: false });
  check('标题带 .m4a 也剥掉（不会 .m4a.mp4）', m4a.buildFilename({ page: '音频.m4a' }) === '音频.mp4', m4a.buildFilename({ page: '音频.m4a' }));
}

console.log('[4] 03 子目录');
{
  const on = h3({ subfolder: true });
  check('开着子目录时带一层', on.buildFilename({ page: '产品视频' }).indexOf('产品视频/') === 0, on.buildFilename({ page: '产品视频' }));
  const off = h3({ subfolder: false });
  check('关掉子目录时平铺', off.buildFilename({ page: '产品视频' }).indexOf('/') < 0, off.buildFilename({ page: '产品视频' }));
  const noPage = on.buildFilename({ page: '' });
  check('没有页面名时子目录用 FB素材', noPage.indexOf('FB素材/') === 0, noPage);
  /* sanitize 把 / 换成空格，所以 ../../etc 变成一坨带点的文字，不会成为路径分隔 */
  const evil = on.buildFilename({ page: '../../etc' });
  check('页面名塞 ../ 不会多出路径层级', (evil.match(/\//g) || []).length === 1, evil);
}

console.log('[5] 03 认 {title} 和 {host}（原来模板里留着字面量）');
{
  const b = h3({ template: '{title}-{host}-{index}', subfolder: false });
  const out = b.buildFilename({ page: '片子', host: 'www.facebook.com', seq: 3 });
  check('{title} 被替换', out.indexOf('{title}') < 0 && out.indexOf('片子') === 0, out);
  check('{host} 被替换', out.indexOf('{host}') < 0 && out.indexOf('facebook.com') > 0, out);
  check('{index} 用 seq', out.indexOf('3') > 0, out);
}

/* 这几个边界是 codex 复测时点出来的，逐条钉住 */
console.log('[5b] 一次性替换的边界');
{
  const dup = h3({ template: '{page}-{page}', subfolder: false });
  check('同一个占位符出现两次都替换', dup.buildFilename({ page: 'Sample' }), 'Sample-Sample.mp4');

  const pre = h3({ template: '{pagex}-{date2}', subfolder: false });
  check('不是占位符的名字保持原样', pre.buildFilename({ page: 'Sample' }), '{pagex}-{date2}.mp4');

  const mixed = h3({ template: '{pagex}-{page}-{date2}-{date}', subfolder: false });
  check('混在一起时只替换真的那两个', mixed.buildFilename({ page: 'Sample' }), '{pagex}-Sample-{date2}-20261108.mp4');

  const all = h3({ template: '{page}-{host}-{title}-{quality}-{date}-{index}', subfolder: false });
  check('六个占位符同时出现不遗漏不错位',
    all.buildFilename({ page: 'Sample', url: 'https://cdn.example.com/a.mp4', quality: '1080P', seq: 3 }),
    'Sample-cdn.example.com-Sample-1080P-20261108-3.mp4');

  /* hostOfUrl 的边界：协议相对与 blob 都拿不到域名，回空串（不抛） */
  const hv = h3({ template: '{host}', subfolder: false });
  check('协议相对 URL 拿不到域名（空）', hv.buildFilename({ url: '//cdn.example.com/a.mp4' }), 'facebook-ad.mp4');
  check('blob: 拿不到域名（空）', hv.buildFilename({ url: 'blob:https://x/1' }), 'facebook-ad.mp4');
  check('完整 URL 带查询串能拿到', hv.buildFilename({ url: 'https://cdn.example.com/a.mp4?x=1' }), 'cdn.example.com.mp4');
  check('www. 前缀被剥掉', hv.buildFilename({ url: 'https://www.cdn.example.com/a.mp4' }), 'cdn.example.com.mp4');
}

console.log('[6] 长度');
{
  const b = h3({ subfolder: false });
  const long = b.buildFilename({ page: 'x'.repeat(200), quality: '1080P' });
  const stem = long.replace(/\.mp4$/, '');
  check('主体不超过 90（模板拼完那一层）', stem.length <= 90, String(stem.length));
}

console.log('[7] 两个入口对齐');
{
  const tpl = '{title}-{quality}-{date}';
  const a = h3({ template: tpl, subfolder: false });
  const c = h4({ template: tpl, subfolder: false });
  const f3 = a.buildFilename({ page: '同一个片子', quality: '1080P' });
  const f4 = c.buildName({ title: '同一个片子', res: '1080P', kind: 'file' });
  check('同一份模板下，两个入口给出的文件名一样', f3 === f4, f3 + ' vs ' + f4);
  check('都是 20261108 结尾、.mp4 收尾', /20261108\.mp4$/.test(f3) && /20261108\.mp4$/.test(f4), f3 + ' / ' + f4);
}

console.log('[8] 源码守护');
{
  /* 这条原来是盯 `/\.(mp4|m4a|ts)$/i` 那个字面量。现在扩展名不再是固定的三条，
     而是从 EXT_OK 一张表拼出来的正则：表变了正则跟着变，才不会出现
     「加了 png 到表里，剥扩展名那条却没吃到」这种半好使的状态。
     所以守护点改成两件事：表里要有图片格式、正则必须带 i。 */
  check('03 的扩展名表里有图片格式', /const EXT_OK = new Set\(\[[^\]]*'png'/.test(SRC3) && /'jpg'/.test(SRC3), '');
  check('03 的扩展名正则带 i（X.MP4 也要剥）', /const EXT_STRIP = new RegExp\([^;]*'i'\)/.test(SRC3), '');
  check('03 标题里的 {title} 不会再被替换一次', h3().buildFilename({ page: 'A{title}', quality: '1080P' }), 'A{title}-1080P-20261108.mp4');
  check('03 有剥完为空的兜底', /if \(!safe \|\| \/\^\[\.\\s\]\+\$\/\.test\(safe\)\)/.test(SRC3), '');
  check('03 用一次性替换（回调拿 key）', /\(m, k\) => v\[k\]/.test(SRC3), '');
  check('03 没有串行 replace（会二次替换标题里的花括号）', !/\n\s*\.replace\(\/\\\{title\\\}\/g/.test(SRC3), '');
  check('04 的兜底还在', /if \(!name \|\| \/\^\[\.\\s\]\+\$\/\.test\(name\)\) name = 'video';/.test(SRC4), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 素材下载器落盘文件名全部通过（${assertions} 项）`);
