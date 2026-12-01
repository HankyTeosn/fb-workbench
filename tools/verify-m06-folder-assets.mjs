/* 2.5.130 · 06/content.js 的 folderAssets：从一个素材文件夹里读出素材
   跑：node tools/verify-m06-folder-assets.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = fmt(got);
  const w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：「' + text + '」里没有「' + sub + '」');
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

const FN = sliceFn('async function folderAssets(');

function boot(opts) {
  const o = opts || {};
  const calls = [];
  const progress = { running: false, stage: '', path: '', page: 0, got: 0, images: 0, videos: 0 };
  const apiFn = async (p, opt) => {
    calls.push({ kind: 'api', path: p, qs: (opt && opt.qs) || {} });
    if (o.api) return o.api(p, opt, calls);
    return { data: [] };
  };
  const getAllFn = async (p, qs, maxPages, onPage) => {
    calls.push({ kind: 'getAll', path: p, qs: qs || {}, maxPages: maxPages });
    if (onPage) onPage({ page: 1, count: 2 });
    if (o.getAll) return o.getAll(p, qs, calls);
    return [];
  };
  const refreshFn = async (fid) => { calls.push({ kind: 'refresh', fid: fid }); };
  let f2;
  try {
    f2 = new Function(
      'api', 'getAll', 'refreshCapturedFolder', 'capturedAssets', 'currentMediaFolder',
      'normalizeAsset', 'resetProgress', 'folderProgress',
      FN + '\n; return folderAssets;',
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  const fn = f2(
    apiFn, getAllFn, refreshFn,
    (fid) => (o.captured ? o.captured(fid) : { total: 0, images: [], videos: [] }),
    () => (o.currentFolder || ''),
    (a) => (o.normalize ? o.normalize(a) : defaultNormalize(a)),
    (stage) => { progress.stage = stage; progress.running = true; },
    progress,
  );
  return { fn, calls, progress };
}

/* 与真实现同语义的最小版：hash/图片 → image，video_id/数字 → video */
function defaultNormalize(a) {
  if (a.image_hash) return { type: 'image', value: String(a.image_hash) };
  if (a.hash && !a.video_id) return { type: 'image', value: String(a.hash) };
  if (a.video_id) return { type: 'video', value: String(a.video_id) };
  if (/^\d{6,20}$/.test(String(a.id || ''))) return { type: 'video', value: String(a.id) };
  if (/^[0-9a-f]{32}$/i.test(String(a.id || ''))) return { type: 'image', value: String(a.id) };
  return { type: 'other', value: '' };
}

/* ---------- [1] 没给编号也不能从页面认出来 ---------- */
console.log('[1] 只采当前文件夹、但认不出编号 → 直接报错，不发请求');
{
  const b = boot({ capturedOnly: true, currentFolder: '' });
  const r = await b.fn('', '', { capturedOnly: true });
  has('[1] 说明要打开具体文件夹', r.error, '当前页面链接未识别出文件夹编号');
  check('[1] 一个请求都没发', b.calls.length, 0);
  check('[1] 进度停下了', b.progress.running, false);
  check('[1] 图片视频都空', [r.images.length, r.videos.length], [0, 0]);
}

/* ---------- [2] 页面已经抓到就直接用 ---------- */
console.log('[2] 页面抓包已有素材 → 直接用，不调 Graph');
{
  const b = boot({
    captured: () => ({ total: 2, images: ['hhh'], videos: ['vvv'] }),
  });
  const r = await b.fn('555', '');
  check('[2] 图片来自页面', r.images, ['hhh']);
  check('[2] 视频来自页面', r.videos, ['vvv']);
  check('[2] 标记来源是页面', r.source, 'page');
  check('[2] 记了一条 attempt', r.attempts.length, 1);
  has('[2] attempt 说明是页面抓包', r.attempts[0].label, '页面抓包');
  check('[2] 只刷新了一次采集', b.calls.filter((c) => c.kind === 'refresh').length, 1);
  check('[2] 没有发 Graph 请求', b.calls.filter((c) => c.kind === 'api' || c.kind === 'getAll').length, 0);
  check('[2] 进度停下了', b.progress.running, false);
}

/* ---------- [3] 只采当前文件夹但没抓到 ---------- */
console.log('[3] 只采当前文件夹、但页面没抓到 → 报错让人重新滚动加载');
{
  const b = boot({ capturedOnly: true, captured: () => ({ total: 0, images: [], videos: [] }) });
  const r = await b.fn('555', '', { capturedOnly: true });
  has('[3] 说明要重新进入并滚动', r.error, '重新进入该文件夹并滚动加载后采集');
  has('[3] 带上文件夹编号', r.error, '555');
  check('[3] 没去调 Graph', b.calls.filter((c) => c.kind === 'api' || c.kind === 'getAll').length, 0);
}

/* ---------- [4]/[5] 反查 BM ---------- */
console.log('[4] 从文件夹节点反查 BM');
{
  const b = boot({
    api: (p) => (p === '555'
      ? { id: '555', name: '素材夹', owner_business: { id: '900', name: 'BM' } }
      : { data: [] }),
    getAll: (p) => (p === '900/images' ? [{ id: 'a'.repeat(32) }] : []),
  });
  const r = await b.fn('555', '');
  check('[4] 反查出 BM', r.bizId, '900');
  check('[4] 文件夹名记下了', r.folder.name, '素材夹');
  has('[4] 读的字段里有 owner_business',
    (b.calls.filter((c) => c.kind === 'api' && c.path === '555')[0] || {}).qs.fields, 'owner_business');
  has('[4] 读的是 BM 的图片库', b.calls.filter((c) => c.kind === 'getAll')[0]?.path || '', '900/images');
}

console.log('[5] owner_business 读不到 → 再试 business 字段');
{
  let n = 0;
  const b = boot({
    api: (p, opt) => {
      if (p !== '555') return { data: [] };
      n++;
      if (n === 1) throw new Error('Unknown field owner_business');
      return { id: '555', business: { id: '901' } };
    },
    getAll: () => [],
  });
  const r = await b.fn('555', '');
  check('[5] 退回到 business 字段', r.bizId, '901');
  check('[5] 两次都记进 attempts', r.attempts.filter((a) => a.label.indexOf('folder 节点') >= 0).length, 2);
  check('[5] 第一次是失败', r.attempts.filter((a) => a.label === 'folder 节点')[0].ok, false);
}

/* ---------- [6] 图片 + 视频合并 ---------- */
console.log('[6] BM 图片库与视频库合并，note 写清各几个');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => {
      if (p === '900/images') return [{ id: 'a'.repeat(32) }, { id: 'b'.repeat(32) }];
      if (p === '900/videos') return [{ id: '111111' }];
      return [];
    },
  });
  const r = await b.fn('555', '');
  check('[6] 两张图', r.images.length, 2);
  check('[6] 一个视频', r.videos.length, 1);
  has('[6] note 说明各几个', r.note, '2 图 / 1 视频');
  check('[6] 没有 error', r.error, undefined);
  check('[6] 进度记下了数量', [b.progress.images, b.progress.videos], [2, 1]);
}

/* ---------- [7] 没有 BM 就跳过图片/视频 ---------- */
console.log('[7] 反查不到 BM 就跳过图片/视频两条边');
{
  const b = boot({
    api: (p) => (p === '555' ? { id: '555' } : { data: [] }),
    /* 故意让「不带 BM 前缀」的路径也能返回数据 —— 真去读了就会被抓到 */
    getAll: (p) => (p === '/images' ? [{ id: 'a'.repeat(32) }] : []),
  });
  const r = await b.fn('555', '');
  check('[7] 没有图片视频', [r.images.length, r.videos.length], [0, 0]);
  /* 老路径兜底仍会发一次 555/assets，所以只查「有没有拼出不带 BM 的 /images」 */
  check('[7] 没去读 /images（没 BM 就不该拼出这个路径）',
    b.calls.filter((c) => c.kind === 'getAll' && /\/images$/.test(c.path)).length, 0);
  has('[7] 报错里说明没能反查 BM', r.error, '没能从文件夹反查出 BM 编号');
}

/* ---------- [8]/[9] 兜底链 ---------- */
console.log('[8] 图片视频都空 → 走 bm/creatives');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => {
      if (p === '900/creatives') return [{ id: 'c'.repeat(32) }];
      return [];
    },
  });
  const r = await b.fn('555', '');
  check('[8] 从创意列表拿到一张图', r.images.length, 1);
  has('[8] note 说明取的是创意列表', r.note, '整个 BM 的创意列表');
}

console.log('[9] 创意列表也空 → 再走 folder/assets');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => (p === '555/assets' ? [{ id: '111111' }] : []),
  });
  const r = await b.fn('555', '');
  check('[9] 从老路径拿到一个视频', r.videos.length, 1);
  has('[9] attempts 里记了老路径', JSON.stringify(r.attempts), 'folder/assets');
}

/* ---------- [10] 全失败 ---------- */
console.log('[10] 所有读法都失败 → error 带第一条失败与 BM 提示');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => { const e = new Error('(#100) 不支持'); e.code = 100; throw e; },
  });
  const r = await b.fn('555', '');
  has('[10] 说清没读到可用素材', r.error, '没读到可用的图片 Hash / 视频 ID');
  has('[10] 带上第一条失败的 label', r.error, '读图片库');
  has('[10] 带上错误码', r.error, '#100');
  has('[10] 带上原文', r.error, '不支持');
  has('[10] 带上 BM 编号', r.error, 'BM：900');
  check('[10] 三条读法都记了失败', r.attempts.filter((a) => !a.ok).length >= 3, true);
}

/* ---------- [11] getAll 的两种返回形状 ---------- */
console.log('[11] getAll 返回 { data: [...] } 也认');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => (p === '900/images' ? { data: [{ id: 'd'.repeat(32) }] } : { data: [] }),
  });
  const r = await b.fn('555', '');
  check('[11] 认 { data } 形状', r.images.length, 1);
}

/* ---------- [12] 去重 ---------- */
console.log('[12] 同一个 hash 只留一条');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => (p === '900/images' ? [{ id: 'e'.repeat(32) }, { id: 'e'.repeat(32) }] : []),
  });
  const r = await b.fn('555', '');
  check('[12] 图片去重', r.images.length, 1);
  check('[12] meta 里两条都留着（那是明细）', r.meta.length, 2);
}

/* ---------- [13] 收尾 ---------- */
console.log('[13] 收尾把进度停掉并写「完成」');
{
  const b = boot({
    api: () => ({ id: '555', owner_business: { id: '900' } }),
    getAll: (p) => (p === '900/images' ? [{ id: 'f'.repeat(32) }] : []),
  });
  await b.fn('555', '');
  check('[13] running 停了', b.progress.running, false);
  check('[13] stage 是完成', b.progress.stage, '完成');
}

/* ---------- [14] 源码守护 ---------- */
console.log('[14] 源码守护');
const guards = [
  ['只采当前文件夹时认不出编号就报错', /if \(o\.capturedOnly && !fid\) \{/.test(FN)],
  ['页面抓到了直接用', /if \(cap\.total\) \{/.test(FN)],
  ['先反查 owner_business', /fields: 'id,name,owner_business\{id,name\}'/.test(FN)],
  ['owner_business 失败再试 business', /fields: 'id,name,business\{id,name\}'/.test(FN)],
  ['图片与视频两条边', /out\.bizId \+ '\/images'/.test(FN) && /out\.bizId \+ '\/videos'/.test(FN)],
  ['creatives 那条边明确不带 filtering', /filtering 按 creative_folder_id 不被支持/.test(FN)],
  ['老路径兜底', /fid \+ '\/assets'/.test(FN)],
  ['收尾停进度', /folderProgress\.running = false;\n    folderProgress\.stage = '完成';/.test(FN.replace(/\r/g, ''))],
  ['没读到素材时给排查信息', /这个文件夹没读到可用的图片 Hash \/ 视频 ID/.test(FN)],
];
for (const [name, cond] of guards) ok('[14] ' + name, cond);

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n素材文件夹 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 素材文件夹全部通过（' + pass + ' 项）');
