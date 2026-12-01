/* 04 下载中心 · 落盘文件名

   跑法：node tools/verify-m04-name.mjs

   buildName 决定下载下来的文件叫什么。它错了不会报错，只会：
     - 两个视频互相覆盖（名字一样）
     - 文件名里带 / 或 : 导致存不进去
     - 变成 .mp4.mp4
     - 变成只有扩展名的隐藏文件
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, 'bg', '04.js'), 'utf8');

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

const BODY = [
  sliceFn(SRC, 'function stamp()'),
  sliceFn(SRC, 'function sanitize(s, n)'),
  sliceFn(SRC, 'function buildName(job)'),
  sliceFn(SRC, 'function guessStreamKind(url)'),
  'return { stamp, sanitize, buildName, guessStreamKind };',
].join('\n');

function make(settings = {}) {
  const state = { settings: Object.assign({ template: '{title}-{quality}-{date}', subfolder: false }, settings) };
  const self = { FBKit: { fmt: { date: () => '20261107' } } };
  const sb = new Function('state', 'self', BODY)(state, self);
  return { ...sb, state };
}

const job = (extra = {}) => Object.assign({ kind: 'file', title: '普通视频', res: '1920×1080', host: 'cdn.test', seq: 1 }, extra);

console.log('[1] sanitize：文件名里不能有的东西');
{
  const { sanitize } = make();
  check('斜杠冒号星号问号引号尖括号竖线都换掉', sanitize('a/b\\c:d*e?f"g<h>i|j') === 'a b c d e f g h i j', sanitize('a/b\\c:d*e?f"g<h>i|j'));
  check('换行与制表也换掉', sanitize('a\nb\tc\r') === 'a b c', JSON.stringify(sanitize('a\nb\tc\r')));
  check('连续空白折成一个', sanitize('a    b') === 'a b', sanitize('a    b'));
  check('首尾空白去掉', sanitize('  a  ') === 'a', JSON.stringify(sanitize('  a  ')));
  check('空值回落到 video', sanitize('') === 'video' && sanitize(null) === 'video', '');
  check('按给定长度截断', sanitize('abcdefghij', 4) === 'abcd', sanitize('abcdefghij', 4));
  check('默认长度 70', sanitize('x'.repeat(200)).length === 70, String(sanitize('x'.repeat(200)).length));
}

console.log('[2] 模板占位符');
{
  const { buildName } = make({ template: '{title}-{quality}-{host}-{index}-{date}' });
  const n = buildName(job());
  check('title / quality / host / index / date 全替换掉', n === '普通视频-1920×1080-cdn.test-1-20261107.mp4', n);
  check('不留下没替换的花括号', !/[{}]/.test(n), n);

  const streamName = make({ template: '{title}-{quality}-{date}' }).buildName(job({ kind: 'stream', res: '' }));
  check('流按固定「视频」算质量', streamName === '普通视频-视频-20261107.mp4', streamName);
  const noRes = make({ template: '{title}-{quality}-{date}' }).buildName(job({ res: '' }));
  check('没有分辨率时用「视频」', noRes === '普通视频-视频-20261107.mp4', noRes);

  /* 03 那边的默认模板是 {page}-{quality}-{date}，两个入口吃同一份设置，
     04 不认 {page} 的话文件名里会原样留着 {page} */
  const paged = make({ template: '{page}-{quality}' }).buildName(job({ res: '720P' }));
  check('04 也认 {page}（和 03 共用一份模板）', paged === '普通视频-720P.mp4', paged);
  check('{page} 替换后不留花括号', !/[{}]/.test(paged), paged);
  const braces = make({ template: '{page}' }).buildName(job({ title: 'A{title}' }));
  check('标题里的 {title} 不会再被替换一次', braces === 'A{title}.mp4', braces);
}

console.log('[3] 扩展名');
{
  const { buildName } = make({ template: '{title}' });
  check('模板自带 .mp4 不会变成 .mp4.mp4', buildName(job({ title: '片子.mp4' })) === '片子.mp4', buildName(job({ title: '片子.mp4' })));
  check('自带 .m4a 也不重复', buildName(job({ title: '音乐.m4a' })) === '音乐.mp4', buildName(job({ title: '音乐.m4a' })));
  check('自带 .ts 也不重复', buildName(job({ title: '分片.ts' })) === '分片.mp4', buildName(job({ title: '分片.ts' })));
  check('只认音频时存成 .m4a', buildName(job({ audioOnly: true })) === '普通视频.m4a', buildName(job({ audioOnly: true })));
  check('普通情况是 .mp4', /\.mp4$/.test(buildName(job())), buildName(job()));
}

console.log('[4] 名字不能变成只有扩展名');
{
  const { buildName } = make({ template: '{title}' });
  const n = buildName(job({ title: '.mp4' }));
  /* 纯扩展名当标题时，剥掉扩展名就什么都不剩了 —— 落盘会成一个隐藏文件 */
  check('标题就是 .mp4 时给出可用文件名', /^[^./]/.test(n) && n !== '.mp4', JSON.stringify(n));
}

console.log('[5] 子目录（按域名分文件夹）');
{
  const on = make({ subfolder: true });
  check('打开时前面加 域名/', on.buildName(job()) === 'cdn.test/普通视频-1920×1080-20261107.mp4', on.buildName(job()));
  const off = make({ subfolder: false });
  check('关掉时是平铺的', off.buildName(job()).indexOf('/') < 0, off.buildName(job()));
  const noHost = make({ subfolder: true });
  check('没域名时用 videos/', noHost.buildName(job({ host: '' })).indexOf('videos/') === 0, noHost.buildName(job({ host: '' })));

  const evil = make({ subfolder: true });
  const p = evil.buildName(job({ host: '../../etc' }));
  check('域名里塞路径也不会跳出目录', p.split('/').filter((x) => x === '..').length === 0, JSON.stringify(p));
}

console.log('[6] 长度');
{
  const { buildName } = make({ template: '{title}' });
  const n = buildName(job({ title: '很'.repeat(300) }));
  check('文件名主体不超过 88 字（不含扩展名）', n.replace(/\.mp4$/, '').length <= 88, String(n.length));
}

console.log('[7] 流类型');
{
  const { guessStreamKind } = make();
  check('.mpd 判成 dash', guessStreamKind('https://a/b.mpd') === 'dash', guessStreamKind('https://a/b.mpd'));
  check('.m3u8 判成 hls', guessStreamKind('https://a/b.m3u8?x=1') === 'hls', guessStreamKind('https://a/b.m3u8?x=1'));
  check('没有扩展名的地址默认 hls', guessStreamKind('https://a/live') === 'hls', guessStreamKind('https://a/live'));
}

console.log('[8] 源码守护');
{
  check('文件名非法字符清单', /replace\(\/\[\\\\\/:\*\?"<>|\\r\\n\\t\]\/g, ' '\)/.test(SRC), '');
  check('剥掉模板自带的扩展名', /replace\(\/\\\.\(mp4\|m4a\|ts\)\$\/i, ''\)/.test(SRC), '');
  check('域名先清洗再当目录', /sanitize\(job\.host \|\| 'videos', 30\)/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 落盘文件名全部通过（${assertions} 项）`);
