// 04/scan.js 的 isSegment 与 06/folder-hook.js 的 idsFrom。
//
// isSegment 决定「这条 URL 算不算分片」：分片在列表里排最后（rank 3），
// 因为单独一段 ts 下下来是放不出来的。判错了用户会下一个 800KB 的碎片，
// 双击打不开，还以为是下载坏了。
//
// idsFrom 决定「这次请求里提到了哪些素材文件夹」：漏了 → 抓包结果空、
// 插件说「没抓到」；多认了 → 把别的文件夹的素材算进来，导出的清单是错的。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SCAN = fs.readFileSync(path.join(ROOT, '04', 'scan.js'), 'utf8');
const HOOK = fs.readFileSync(path.join(ROOT, '06', 'folder-hook.js'), 'utf8');

const fails = [];
process.on('exit', () => {
  if (fails.length) {
    console.log('  ✗ ' + fails.length + ' 条失败');
    process.exitCode = 1;
  }
});

function ok(label, cond, got) {
  if (cond) console.log('  ✓ ' + label);
  else {
    fails.push(label);
    console.log('  ✗ ' + label + (got === undefined ? '' : ' → ' + JSON.stringify(got)));
  }
}
function eq(label, a, b) {
  ok(label + (a === b ? '' : '：期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)), a === b, a);
}
function deep(label, a, b) {
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  ok(label + (ja === jb ? '' : '：期望 ' + jb + '，实际 ' + ja), ja === jb, a);
}

function sliceFn(src, sig) {
  const i = src.indexOf(sig);
  if (i < 0) throw new Error('找不到：' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('括号没配平：' + sig);
}

/* ---------------- [1] isSegment ---------------- */

const FN_SEGMENT = sliceFn(SCAN, '  function isSegment(u) {');
const isSegment = new Function(FN_SEGMENT + '\nreturn isSegment;')();

console.log('[1] 分片判定');
{
  eq('[1] .ts 是分片', isSegment('https://v.cdn.com/a/b/index.ts'), true);
  eq('[1] .m4s 是分片', isSegment('https://v.cdn.com/a/seg-1.m4s'), true);
  eq('[1] .aac 是分片', isSegment('https://v.cdn.com/a/audio.aac'), true);
  eq('[1] .m4a 是分片', isSegment('https://v.cdn.com/a/b.m4a'), true);
  eq('[1] .mp3 是分片', isSegment('https://v.cdn.com/a/b.mp3'), true);
  eq('[1] .ogg 是分片', isSegment('https://v.cdn.com/a/b.ogg'), true);
  eq('[1] .weba 是分片', isSegment('https://v.cdn.com/a/b.weba'), true);
  eq('[1] 带查询串也算', isSegment('https://v.cdn.com/a/index.ts?token=abc'), true);
  eq('[1] 带锚点也算', isSegment('https://v.cdn.com/a/index.ts#t=10'), true);
  eq('[1] 大写也算', isSegment('https://v.cdn.com/a/INDEX.TS'), true);

  // 真的视频文件不能当成分片
  eq('[1] .mp4 不是分片', isSegment('https://v.cdn.com/a/movie.mp4'), false);
  eq('[1] .m3u8 不是分片（那是清单）', isSegment('https://v.cdn.com/a/index.m3u8'), false);
  eq('[1] .mpd 不是分片', isSegment('https://v.cdn.com/a/index.mpd'), false);
  eq('[1] 没有扩展名不是分片', isSegment('https://v.cdn.com/a/segment1'), false);
  eq('[1] 空串不是分片', isSegment(''), false);
  // 名字里带 ts 但不是扩展名
  eq('[1] tab.tsx 不是分片（扩展名要顶到结尾或 ? / #）', isSegment('https://x.com/page.tsx'), false);
  eq('[1] 路径里的 .ts 不算（只有结尾算）', isSegment('https://x.com/a.ts/b.mp4'), false);
}

/* ---------------- [2] idsFrom ---------------- */

// 两个正则是 idsFrom 的判据，必须从源码切 —— 手抄一份的话，源码把 6 位改成 4 位，
// 测试里那份还是 6 位，两边各说各话（2.5.166 栽过这个）。
const C_HASH = /^[ \t]*var HASH_RE = .*$/m.exec(HOOK)[0];
const C_VID = /^[ \t]*var VID_RE = .*$/m.exec(HOOK)[0];
const FN_IDS = sliceFn(HOOK, '  function idsFrom(s) {');

const idsSandbox = new Function(
  'location',
  'URL',
  'URLSearchParams',
  [C_HASH, C_VID, FN_IDS, 'return idsFrom;'].join('\n')
);

function idsFrom(s, href) {
  const fn = idsSandbox(
    { href: href || 'https://business.facebook.com/latest/ads/manager' },
    URL,
    URLSearchParams
  );
  return fn(s);
}

console.log('[2] 从请求里捡文件夹编号');
{
  deep('[2] 空串什么都没有', idsFrom(''), []);
  deep('[2] 认 creative_folder_id', idsFrom('creative_folder_id=123456789'), ['123456789']);
  deep('[2] 认 creative_folder_ids', idsFrom('creative_folder_ids=123456789'), ['123456789']);
  deep('[2] 认 folder_id', idsFrom('folder_id=234567890'), ['234567890']);
  deep('[2] 认 asset_folder_id', idsFrom('asset_folder_id=345678901'), ['345678901']);
  deep('[2] 认 collection_ids', idsFrom('collection_ids=456789012'), ['456789012']);
  deep('[2] 认 object_id', idsFrom('object_id=567890123'), ['567890123']);
  deep('[2] 大写键名也认', idsFrom('CREATIVE_FOLDER_ID=678901234'), ['678901234']);

  // 字数不够 / 太多 / 不是数字，都不是素材编号
  deep('[2] 五位数字不认', idsFrom('folder_id=12345'), []);
  deep('[2] 二十一位数字不认', idsFrom('folder_id=123456789012345678901'), []);
  deep('[2] 带字母不认', idsFrom('folder_id=abc123456'), []);
  deep('[2] 空的也不认', idsFrom('folder_id='), []);
  deep('[2] 不相干的键不认', idsFrom('user_id=123456789&page_id=987654321'), []);

  // 前端最常发的形状：冒号分隔的一串
  deep('[2] 逗号拼的一串当整串看（钉住现状：不拆）', idsFrom('folder_ids=123456789,234567890'), []);
  deep('[2] 同编号出现两次只留一条', idsFrom('folder_id=123456789&creative_folder_id=123456789'), ['123456789']);
  deep('[2] 两个不同编号都留', idsFrom('folder_id=123456789&object_id=234567890'), ['123456789', '234567890']);
}

console.log('[2] 从 JSON 里挖');
{
  deep('[2] 扁平 JSON 里的编号', idsFrom('{"creative_folder_id":"123456789"}'), ['123456789']);
  deep('[2] 数字类型也认', idsFrom('{"folder_id":123456789}'), ['123456789']);
  deep('[2] 嵌套两层', idsFrom('{"data":{"asset":{"folder_id":"234567890"}}}'), ['234567890']);
  deep('[2] 数组里的都挖出来', idsFrom('{"folder_ids":[111111,222222]}'), ['111111', '222222']);
  deep('[2] 值是 JSON 字符串也会再挖一层', idsFrom('{"payload":"{\\"folder_id\\":\\"345678901\\"}"}'), ['345678901']);
  deep('[2] 坏 JSON 不抛', idsFrom('{"a":'), []);
}

console.log('[2] 与当前页面对上');
{
  // 请求里只有 {"id": "123456789"}，页面地址上 object_id 正好是它 → 认这个
  const href = 'https://business.facebook.com/latest/creative_folders/123456789?asset_id=1';
  deep('[2] 裸 id 键与页面上的编号一致才认', idsFrom('{"id":"123456789"}', href), ['123456789']);
  deep('[2] 裸 id 键对不上就不认', idsFrom('{"id":"999999999"}', href), []);
  // 下面这条永远成立：current 是空串时 String(v[key]) === '' 只有空值能满足，
  // 而空值过不了 VID_RE。所以源码里那句 `current &&` 是冗余防御 —— 删掉它这里也不红。
  // 留着当行为文档，别指望它守住那半句。
  deep('[2] 页面上取不到编号时裸 id 一律不认', idsFrom('{"id":"123456789"}', 'https://business.facebook.com/latest/ads'), []);

  const href2 = 'https://business.facebook.com/x?object_id=234567890';
  deep('[2] 页面从查询串取编号', idsFrom('{"id":"234567890"}', href2), ['234567890']);
  const href3 = 'https://business.facebook.com/folders/345678901';
  deep('[2] 页面从路径取编号', idsFrom('{"id":"345678901"}', href3), ['345678901']);
}

console.log('[2] 入参是 URLSearchParams');
{
  const p = new URLSearchParams('creative_folder_id=123456789&other=1');
  deep('[2] 带 forEach 的对象直接遍历', idsFrom(p), ['123456789']);

  // 传整个 URL 字符串时只取查询段 —— 路径里的数字不能被当成文件夹编号
  deep('[2] 整个 URL 只取查询段', idsFrom('https://x.com/folders/999999999?folder_id=123456789'), ['123456789']);
}

console.log('[2] 递归上限');
{
  // 层级太深的不再往下挖（源码 depth > 12 就停）
  let deepJson = '{"folder_id":"123456789"}';
  for (let i = 0; i < 20; i++) deepJson = '{"a":' + deepJson + '}';
  deep('[2] 二十层深的不挖（depth > 12 就停）', idsFrom(deepJson), []);

  let shallow = '{"folder_id":"123456789"}';
  for (let i = 0; i < 5; i++) shallow = '{"a":' + shallow + '}';
  deep('[2] 五层深的挖得到', idsFrom(shallow), ['123456789']);
}

console.log('[2] 守护');
{
  eq('[2] 编号正则从 6 位起', /^\d{6,20}$/.test('123456'), true);
  eq('[2] 编号正则到 20 位止', /^\d{6,20}$/.test('1'.repeat(21)), false);
  eq('[1] 分片正则带 i 标志，大小写都认', isSegment('A.TS'), true);
  ok('[2] idsFrom 形参只有一个', FN_IDS.trim().indexOf('function idsFrom(s)') === 0, FN_IDS.slice(0, 40));
  ok('[2] idsFrom 里没有发请求', FN_IDS.indexOf('fetch(') < 0 && FN_IDS.indexOf('XMLHttpRequest') < 0);
}

console.log(fails.length ? '\n共 ' + fails.length + ' 条失败' : '\n全部通过');
