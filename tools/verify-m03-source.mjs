/* 03 素材下载 · 选源与清晰度判定的纯函数

   跑法：node tools/verify-m03-source.mjs

   这几个函数决定「点下载时拿到的是 1080 还是 360」，全站没有 DOM 依赖，值直接测。
   把 03/content.js 里的 resOf / idTokens / efgInfo / qualityLabel / bestSource 原样抽出来跑。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '03', 'content.js'), 'utf8');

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
  const end = src.indexOf('\n  }\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 4);
}

const BODY = [
  sliceFn(SRC, 'function resOf(v)'),
  sliceFn(SRC, 'function idTokens(u)'),
  sliceFn(SRC, 'function efgInfo(url)'),
  sliceFn(SRC, 'function qualityLabel(url)'),
  sliceFn(SRC, 'function bestSource(model, prefer)'),
  'return { resOf, idTokens, efgInfo, qualityLabel, bestSource };',
].join('\n');

const M = new Function('TextDecoder', 'atob', BODY)(TextDecoder, atob);

/* 造一个 efg 参数：JSON → base64url */
const efgParam = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

console.log('[1] resOf —— 分辨率标签');
{
  check('正常的 1920×1080', M.resOf({ videoWidth: 1920, videoHeight: 1080 }) === '1920×1080', M.resOf({ videoWidth: 1920, videoHeight: 1080 }));
  check('还没加载出来（宽高 0）→ null，不能显示 0×0', M.resOf({ videoWidth: 0, videoHeight: 0 }) === null, String(M.resOf({ videoWidth: 0, videoHeight: 0 })));
  check('null 视频不炸', M.resOf(null) === null, String(M.resOf(null)));
  check('只有宽没高 → null', M.resOf({ videoWidth: 800, videoHeight: 0 }) === null, String(M.resOf({ videoWidth: 800, videoHeight: 0 })));
}

console.log('[2] idTokens —— 从 URL 里抠长数字');
{
  const got = M.idTokens('https://video.fxx1-1.fna.fbcdn.net/v/t39/1048576000_2097152000_n.mp4?efg=abc');
  check('抠出 10 位以上的数字串', got.indexOf('1048576000') >= 0 && got.indexOf('2097152000') >= 0, JSON.stringify(got));
  check('7 位数字不算（阈值是 10 位）', M.idTokens('/v/t39/2097152_n.mp4').length === 0, JSON.stringify(M.idTokens('/v/t39/2097152_n.mp4')));
  check('短数字不算（避免把时间戳碎片当 ID）', M.idTokens('/v/t39/12345_n.mp4').length === 0, JSON.stringify(M.idTokens('/v/t39/12345_n.mp4')));
  check('没有 URL 给空数组', Array.isArray(M.idTokens(null)) && M.idTokens(null).length === 0, '');
}

console.log('[3] efgInfo / qualityLabel —— 从 efg 参数读清晰度');
{
  const url = 'https://x/v.mp4?efg=' + efgParam({ vencode_tag: 'C3.1080' });
  const info = M.efgInfo(url);
  check('能解出 efg 里的 JSON', info && info.vencode_tag === 'C3.1080', JSON.stringify(info));
  check('C3.1080 → "1080P"', M.qualityLabel(url) === '1080P', String(M.qualityLabel(url)));

  const url2 = 'https://x/v.mp4?efg=' + efgParam({ encoding_tag: 'C3.720' });
  check('encoding_tag 也认', M.qualityLabel(url2) === '720P', String(M.qualityLabel(url2)));

  check('没有 efg 参数 → null（不能瞎猜清晰度）', M.efgInfo('https://x/v.mp4') === null, '');
  check('efg 是坏数据 → null，不抛', M.efgInfo('https://x/v.mp4?efg=!!!!') === null, '');
  check('不是 URL → null，不抛', M.efgInfo('not a url') === null, '');
  check('tag 不是 C3.x 形状 → 清晰度 null', M.qualityLabel('https://x/v.mp4?efg=' + efgParam({ vencode_tag: 'weird' })) === null, '');
}

console.log('[4] bestSource —— 按偏好挑源');
{
  const model = (labels) => ({ sources: labels.map((l, i) => ({ url: 'u' + i, label: l })) });

  const m = model(['标清SD', '高清HD', '默认']);
  check('要高清 → 高清那条', M.bestSource(m, 'hd').label === '高清HD', M.bestSource(m, 'hd').label);
  check('要标清 → 标清那条', M.bestSource(m, 'sd').label === '标清SD', M.bestSource(m, 'sd').label);

  const m2 = model(['1080P', '480P']);
  check('只有分辨率标签时，hd 也能认 1080P', M.bestSource(m2, 'hd').label === '1080P', M.bestSource(m2, 'hd').label);
  check('sd 能认 480P', M.bestSource(m2, 'sd').label === '480P', M.bestSource(m2, 'sd').label);

  const m3 = model(['默认']);
  check('都不匹配 → 回退第一个（有总比没有）', M.bestSource(m3, 'hd').label === '默认', M.bestSource(m3, 'hd').label);

  check('没有源 → null', M.bestSource({ sources: [] }, 'hd') === null, '');
  check('model 是 null → null，不抛', M.bestSource(null, 'hd') === null, '');
}

console.log('[5] 源码守护');
{
  check('水印源要单独标出来，不能混进无水的选项里',
    /watermarked/.test(SRC) && /高清HD（水印）/.test(SRC), '');
  check('bestSource 的兜底是第一个源，不会返回 undefined 让调用方炸',
    /return s\.find\(\(x\) => \/360\|480\|标清\|SD\/i\.test\(x\.label\)\) \|\| s\[0\];/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 选源与清晰度全部通过（${assertions} 项）`);
