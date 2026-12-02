/* 06/content.js 的运行期小件：
   mapLimit（并发器）、mediaIndex（目标户素材清单缓存）、
   progressSnapshot（进度快照）、absorbCap（页面抓包收纳）。
   这些错了都不报错：并发器漏跑几条、素材清单缓存串户、进度永远 0、抓包素材丢了。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8').replace(/\r\n/g, '\n');

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  const open = SRC.indexOf('{', at + signature.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) pass++;
  else fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond, detail) {
  if (cond) pass++;
  else fails.push(name + (detail ? '：' + detail : ''));
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) pass++;
  else fails.push(name + '：「' + String(text).slice(0, 120) + '」里没有「' + sub + '」');
}

/* ---------- 沙箱 ---------- */

const BODY = [
  'var folderProgress = { running: false, stage: "", path: "", page: 0, got: 0, images: 0, videos: 0, startedAt: 0, error: "" };',
  'var mediaCache = new Map();',
  'var captured = { assets: [], byFolder: {}, total: 0, hook: false, at: 0 };',
  'var captureWaiters = new Map();',
  sliceFn('async function mapLimit('),
  sliceFn('function mediaIndex('),
  sliceFn('function progressSnapshot('),
  sliceFn('function absorbCap('),
  '; return { mapLimit, mediaIndex, progressSnapshot, absorbCap, folderProgress, mediaCache, captured, captureWaiters };',
].join('\n');

function boot(opts) {
  const o = opts || {};
  const calls = [];
  let api;
  try {
    api = new Function('getAll', 'Date', BODY)((p, qs, pages) => {
      calls.push({ p, qs, pages });
      if (o.getAll) return o.getAll(p, qs, pages);
      return Promise.resolve([]);
    }, { now: () => 1700000000000 });
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return { api, calls };
}

/* ---------- [1] mapLimit：并发器 ---------- */

console.log('[1] mapLimit：并发器');

{
  const b = boot({});
  let n = 0;
  await b.api.mapLimit([], 3, async () => { n++; });
  eq('[1] 空列表一次都不跑', n, 0);
}

{
  const b = boot({});
  const seen = [];
  await b.api.mapLimit([1, 2, 3, 4, 5], 2, async (x, i) => { seen.push([x, i]); });
  eq('[1] 每个元素都跑了一次', seen.length, 5);
  eq('[1] 传进去的 index 是对的', seen.map((p) => p[1]).sort(), [0, 1, 2, 3, 4]);
  eq('[1] 传进去的元素是对的', seen.map((p) => p[0]).sort(), [1, 2, 3, 4, 5]);
}

{
  const b = boot({});
  let live = 0;
  let peak = 0;
  await b.api.mapLimit([1, 2, 3, 4, 5, 6], 3, async () => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 1));
    live--;
  });
  ok('[1] 并发不超过 3', peak <= 3, '峰值 ' + peak);
  ok('[1] 也确实并行（不是串行）', peak >= 2, '峰值 ' + peak);
}

{
  const b = boot({});
  let live = 0;
  let peak = 0;
  await b.api.mapLimit([1, 2, 3], 'abc', async () => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 1));
    live--;
  });
  eq('[1] limit 非数字时串行（peak=1）', peak, 1);
}

{
  const b = boot({});
  let live = 0;
  let peak = 0;
  await b.api.mapLimit([1, 2, 3], 99, async () => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 1));
    live--;
  });
  eq('[1] limit 超过长度时按长度开（peak=3）', peak, 3);
}

{
  const b = boot({});
  let threw = null;
  try {
    await b.api.mapLimit([1, 2, 3], 2, async (x) => { if (x === 2) throw new Error('第 2 条坏了'); });
  } catch (e) { threw = e; }
  has('[1] 有一条抛错整批就抛（不吞）', threw && threw.message, '第 2 条坏了');
}

/* ---------- [2] mediaIndex：目标户素材清单 ---------- */

console.log('[2] mediaIndex：目标户素材清单');

{
  /* 桩按请求的 fields 投影响应：没取 id / hash 的请求什么都拿不到 */
  const b = boot({
    getAll: (p, qs) => {
      const fields = String((qs && qs.fields) || '');
      if (/advideos$/.test(p)) return Promise.resolve(fields.indexOf('id') >= 0 ? [{ id: '111' }, { id: '222' }, {}] : []);
      return Promise.resolve(fields.indexOf('hash') >= 0 ? [{ hash: 'aaa' }, {}] : []);
    },
  });
  const r = await b.api.mediaIndex('9');
  eq('[2] 视频收进 Set', Array.from(r.videos).sort(), ['111', '222']);
  eq('[2] 图片收进 Set', Array.from(r.images), ['aaa']);
  eq('[2] ok 是 true', r.ok, true);
  eq('[2] 视频请求的路径', b.calls[0].p, 'act_9/advideos');
  eq('[2] 图片请求的路径', b.calls[1].p, 'act_9/adimages');
  eq('[2] 视频请求取了 id 字段', b.calls[0].qs.fields.indexOf('id') >= 0, true);
  eq('[2] 图片请求取了 hash 字段', b.calls[1].qs.fields.indexOf('hash') >= 0, true);
  eq('[2] 每页 500 条（视频）', b.calls[0].qs.limit, '500');
  eq('[2] 每页 500 条（图片）', b.calls[1].qs.limit, '500');
}

{
  const b = boot({
    getAll: (p) => (/advideos$/.test(p) ? Promise.reject(new Error('没权限')) : Promise.resolve([{ hash: 'bbb' }])),
  });
  let r = null; let threw = null;
  try { r = await b.api.mediaIndex('9'); } catch (e) { threw = e; }
  eq('[2] 读失败不抛（只记 ok=false）', threw && threw.message, null);
  eq('[2] 视频读失败不影响图片', r ? Array.from(r.images) : null, ['bbb']);
  eq('[2] 有一个失败就 ok=false', r ? r.ok : null, false);
}

{
  const b = boot({ getAll: () => Promise.reject(new Error('都没权限')) });
  let r = null; let threw = null;
  try { r = await b.api.mediaIndex('9'); } catch (e) { threw = e; }
  eq('[2] 都失败也不抛', threw && threw.message, null);
  eq('[2] 都失败给空清单', r ? [r.videos.size, r.images.size] : null, [0, 0]);
  eq('[2] ok=false', r ? r.ok : null, false);
}

{
  const b = boot({ getAll: () => Promise.resolve([{ id: '333' }]) });
  const a = b.api.mediaIndex('9');
  const c = b.api.mediaIndex('9');
  ok('[2] 同一个户拿的是同一个 Promise（不重复请求）', a === c, '');
  await a;
  eq('[2] 缓存之后只请求了两次', b.calls.length, 2);
  await b.api.mediaIndex('8');
  eq('[2] 换个户会重新读', b.calls.length, 4);
}

/* ---------- [3] progressSnapshot：进度快照 ---------- */

console.log('[3] progressSnapshot：进度快照');

{
  const b = boot({});
  const s = b.api.progressSnapshot();
  eq('[3] 没开始 elapsed 是 0', s.elapsed, 0);
  eq('[3] 字段齐全', Object.keys(s).sort(), ['elapsed', 'error', 'got', 'images', 'page', 'path', 'running', 'stage', 'videos']);
}

{
  /* 12355ms：四舍五入是 12.4，向下取整是 12.3 —— 能区分两种实现 */
  const b = boot({});
  b.api.folderProgress.startedAt = 1700000000000 - 12355;
  b.api.folderProgress.stage = '读图片';
  b.api.folderProgress.got = 7;
  const s = b.api.progressSnapshot();
  eq('[3] elapsed 是秒、四舍五入保留一位小数', s.elapsed, 12.4);
  eq('[3] stage 透传', s.stage, '读图片');
  eq('[3] got 透传', s.got, 7);
}

{
  /* 除了 elapsed 之外每个字段都要真的是从进度对象读出来的，不能是硬编码默认值 */
  const b = boot({});
  b.api.folderProgress.startedAt = 1700000000000 - 5000;
  b.api.folderProgress.running = true;
  b.api.folderProgress.path = 'folder-X';
  b.api.folderProgress.page = 3;
  b.api.folderProgress.images = 4;
  b.api.folderProgress.videos = 5;
  b.api.folderProgress.error = 'boom';
  const s = b.api.progressSnapshot();
  eq('[3] 其余字段都是真读出来的', [s.running, s.path, s.page, s.images, s.videos, s.error], [true, 'folder-X', 3, 4, 5, 'boom']);
}

/* ---------- [4] absorbCap：页面抓包收纳 ---------- */

console.log('[4] absorbCap：页面抓包收纳');

{
  const b = boot({});
  b.api.absorbCap({ __m: 'm06', type: 'assets', folderIds: ['123456'], assets: [{ hash: 'a'.repeat(32) }] });
  eq('[4] 不是 m06cap 的消息不理', b.api.captured.assets.length, 0);
}

{
  const b = boot({});
  b.api.absorbCap({ __m: 'm06cap', type: 'ready' });
  eq('[4] ready 只是标 hook 已就位', [b.api.captured.hook, b.api.captured.assets.length], [true, 0]);
}

{
  const b = boot({});
  b.api.absorbCap({ __m: 'm06cap', type: 'assets', folderIds: ['123456'], assets: 'nope' });
  eq('[4] assets 不是数组就不理', b.api.captured.assets.length, 0);
}

{
  const b = boot({});
  b.api.absorbCap({ __m: 'm06cap', type: 'assets', folderIds: ['123456', '654321'], assets: [{ hash: 'a'.repeat(32) }] });
  eq('[4] 文件夹不唯一就不收', b.api.captured.assets.length, 0);
  eq('[4] 但 hook 还是标成已就位', b.api.captured.hook, true);
}

{
  const b = boot({});
  b.api.absorbCap({
    __m: 'm06cap',
    type: 'assets',
    folderIds: ['123456'],
    assets: [
      { hash: 'a'.repeat(32), name: '图一' },
      { videoId: '999888', name: '视频一' },
      { hash: 'zz' },
      { videoId: '12' },
      { hash: 'z'.repeat(32) },
      { hash: 'a'.repeat(33) },
      { videoId: 'abcdef' },
      { videoId: '1'.repeat(21) },
      null,
    ],
  });
  eq('[4] 只收合法的两种（hash 32 位十六进制 / videoId 6-20 位数字）', b.api.captured.assets.length, 2);
  eq('[4] 记下了名字', b.api.captured.assets[0].name, '图一');
  eq('[4] 标识真的存下来了（不是 null）', b.api.captured.assets.map((x) => [x.hash || null, x.videoId || null]), [['a'.repeat(32), null], [null, '999888']]);
  eq('[4] total 等于条数', b.api.captured.total, 2);
  eq('[4] 也进了 byFolder', b.api.captured.byFolder['123456'].length, 2);
  ok('[4] 记了抓包时间', b.api.captured.at > 0, '');
}

{
  const b = boot({});
  const one = { __m: 'm06cap', type: 'assets', folderIds: ['123456'], assets: [{ hash: 'b'.repeat(32), name: '同一张' }] };
  b.api.absorbCap(one);
  b.api.absorbCap(one);
  eq('[4] 同一个素材重复递也只留一条', b.api.captured.assets.length, 1);
  eq('[4] byFolder 里也不重复', b.api.captured.byFolder['123456'].length, 1);
}

{
  /* 两个文件夹各收一条：全局两条、每个文件夹各一条（不能共用同一个数组） */
  const b = boot({});
  b.api.absorbCap({ __m: 'm06cap', type: 'assets', folderIds: ['111111'], assets: [{ hash: 'e'.repeat(32), name: 'A' }] });
  b.api.absorbCap({ __m: 'm06cap', type: 'assets', folderIds: ['222222'], assets: [{ hash: 'f'.repeat(32), name: 'B' }] });
  eq('[4] 全局是两条', b.api.captured.assets.length, 2);
  eq('[4] 两个文件夹各一条（不是共用数组）', [b.api.captured.byFolder['111111'].length, b.api.captured.byFolder['222222'].length], [1, 1]);
}

{
  const b = boot({});
  let resolved = false;
  b.api.captureWaiters.set('R1', { folderId: '123456', resolve: () => { resolved = true; } });
  b.api.absorbCap({ __m: 'm06cap', requestId: 'R1', type: 'assets', folderIds: ['999999'], assets: [{ hash: 'c'.repeat(32) }] });
  eq('[4] 文件夹对不上就唤醒等待者', resolved, false);
  b.api.absorbCap({ __m: 'm06cap', requestId: 'R1', type: 'assets', folderIds: ['123456'], assets: [{ hash: 'd'.repeat(32) }] });
  eq('[4] 对上了才唤醒', resolved, true);
}

/* ---------- [5] 源码守护 ---------- */

console.log('[5] 源码守护');

const guards = [
  ['mapLimit 的 index 是 i++（不重复不跳过）', () => SRC.indexOf('const idx = i++;') >= 0],
  ['mapLimit 并发数至少 1', () => SRC.indexOf('Math.max(1, Math.min(Number(limit) || 1, list.length || 1))') >= 0],
  ['mapLimit 等所有 worker 跑完', () => SRC.indexOf('await Promise.all(workers);') >= 0],
  ['mediaIndex 缓存整个 Promise（并发也不会重复读）', () => SRC.indexOf('mediaCache.set(act, task);') >= 0],
  ['mediaIndex 读失败只记 xxxOk=false，不抛',
    () => (SRC.match(/catch \(e\) \{ (videosOk|imagesOk) = false; \}/g) || []).length >= 2],
  ['mediaIndex 区分视频/图片两边各自的成败',
    () => SRC.indexOf('ok: videosOk && imagesOk') >= 0],
  ['mediaIndex 记下「没翻完」（partial 不能当成完整清单）',
    () => SRC.indexOf('videosPartial = !!vs.partial;') >= 0 && SRC.indexOf('imagesPartial = !!is.partial;') >= 0],
  ['progressSnapshot 的 elapsed 保留一位小数', () => SRC.indexOf('/ 100) / 10 : 0') >= 0],
  ['absorbCap 只认 m06cap', () => SRC.indexOf("if (!d || d.__m !== 'm06cap') return;") >= 0],
  ['absorbCap 文件夹必须恰好一个', () => SRC.indexOf('if (fids.length !== 1) return;') >= 0],
  ['absorbCap 按 key 去重', () => SRC.indexOf('if (!captured.assets.some((x) => x.__k === key))') >= 0],
  ['absorbCap 唤醒等待者要比 folderId', () => SRC.indexOf('if (waiter && waiter.folderId === String(fids[0])) waiter.resolve();') >= 0],
];
for (const [name, fn] of guards) {
  let r = false;
  try { r = !!fn(); } catch (e) { r = false; }
  ok('守护：' + name, r === true, '源码里没找到');
}

/* ---------- [9] ping：空正文不许说成「已登录 undefined」 ---------- */

console.log('[9] ping：空正文与读不到账户名');

{
  /* api() 在「2xx 配空正文」时返回 {}（`const js = r.data || {};`）。
     ping 原来只判 ok，于是把 {id: undefined, name: ''} 当成功报上去，
     面板渲染成字面的「已登录 undefined」——用户以为登录坏了，其实令牌好好的。 */
  const PING = sliceFn('async function ping(');
  function bootPing(apiImpl) {
    return new Function('getToken', 'tokenInfo', 'api', 'currentAct',
      PING + '; return { ping };')(
      async () => 'EAAtoken',
      () => ({ hasToken: true, source: 'oauth' }),
      apiImpl,
      () => '123',
    );
  }

  const b1 = bootPing(async () => ({ id: '2875521392819520', name: 'Ramista' }));
  const r1 = await b1.ping();
  eq('[9] 正常回包照旧带上账户', r1.me, { id: '2875521392819520', name: 'Ramista' });

  const b2 = bootPing(async () => ({}));
  const r2 = await b2.ping();
  eq('[9] 空正文不能返回 me（否则渲染成 undefined）', r2.me, null);
  ok('[9] 空正文要说清「令牌本身可用」', /令牌本身可用|读不到账户信息/.test(String(r2.warning)), r2.warning);
  eq('[9] 空正文不算失败（还是 ok:true）', r2.ok, true);

  const b3 = bootPing(async () => ({ name: '只有名字没有 id' }));
  const r3 = await b3.ping();
  eq('[9] 没有 id 也不许当成功', r3.me, null);

  const b4 = bootPing(async () => { const e = new Error('没有 public_profile'); throw e; });
  const r4 = await b4.ping();
  eq('[9] 抛错仍然是 warning 不是失败', [r4.ok, r4.me], [true, null]);
  has('[9] 抛错的原因要带回去', r4.warning, '没有 public_profile');
}

/* ---------- [9b] resolveVideo：主列读不到就试第二来源（行为，不是守护） ---------- */

console.log('[9b] resolveVideo 第二来源');

{
  /* 2026-11-26 实测：这批表 Video ID 列 30/30 读不到（code 100 · subcode 33），
     同行 Permalink 里的视频号 30/30 都能用，拿它建创意 200 建成。
     所以「读不到」要先去问第二来源，问通了就把号换掉——
     不换的话后面解析封面、建创意用的还是那个死号，广告照样建不出来。 */
  const PARTS = [
    'var videoAliveCache = new Map();',
    sliceFn('function hashKey('),
    /* 2.7.29 起「户+视频」那一层单独抽成 videoKey（探活缓存 / 封面代数用它，
       封面 hash 才按「户+视频+地址」分格）。videoAlive 已经改走 videoKey，
       这里不一起切出来，夹具里就是 ReferenceError。 */
    sliceFn('function videoKey('),
    sliceFn('function errText('),
    sliceFn('function needsIgAccount('),
    sliceFn('function videoDenied('),
    sliceFn('async function videoAlive('),
    sliceFn('function adVideoIds('),
    sliceFn('function adVideoAlt('),
    sliceFn('function swapVideoId('),
    sliceFn('async function resolveVideo('),
  ].join('\n');

  function boot(answers) {
    /* answers: { '<videoId>': 'ok' | 'denied' | 'unknown' } */
    return new Function('api', 'sleep', 'sendToBackground',
      PARTS + '\nreturn { resolveVideo, adVideoIds, adVideoAlt, swapVideoId, videoAlive, needsIgAccount };')(
      async (p) => {
        const k = String(p);
        const a = answers[k] || 'denied';
        if (a === 'ok') return { id: k };
        if (a === 'unknown') throw Object.assign(new Error('网络抖了'), { code: 'NETWORK' });
        throw Object.assign(new Error('对象不存在或没有权限'),
          { code: 'API_ERROR', detail: { code: 100, error_subcode: 33 } });
      },
      async () => {},
      async () => ({ok:false,code:'VIDEO_RECOVERY_UNAVAILABLE',error:'fixture: no native page'}),
    );
  }

  /* 主列就能用：不该去碰第二来源，也不该改号 */
  {
    const t = boot({ 111: 'ok', 222: 'ok' });
    const ad = { name: 'a', videoId: '111', videoIdAlt: '222' };
    const r = await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 主列能用就主列能用', [r.ok, r.state, r.vid, r.swapped], [true, 'ok', '111', false]);
    eq('[9b] 主列能用时不改号', ad.videoId, '111');
  }

  /* 主列读不到、第二来源能用：换号并报 swapped */
  {
    const t = boot({ 111: 'denied', 222: 'ok' });
    const ad = { name: 'a', videoId: '111', videoIdAlt: '222' };
    const r = await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 主列死了就换第二来源', [r.ok, r.state, r.vid, r.swapped], [true, 'ok', '222', true]);
    eq('[9b] 换完号留在广告上（后面解析封面、建创意都用它）', ad.videoId, '222');
  }

  /* 换号要连语言位一起换：那一列是同一个错误来源 */
  {
    const t = boot({ 111: 'denied', 222: 'ok' });
    const ad = { name: 'a', videoId: '111', videoIdAlt: '222', languages: [{ videoId: '111' }, { videoId: '' }] };
    await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 语言位相同的死号一起换', ad.languages[0].videoId, '222');
  }

  /* 换号要清掉按旧号缓存的封面，否则旧 hash 挂到新视频上 */
  {
    const t = boot({ 111: 'denied', 222: 'ok' });
    const ad = { name: 'a', videoId: '111', videoIdAlt: '222', thumbHashes: { 111: 'old' }, thumbErrors: { 111: 'boom' } };
    await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 换号清掉旧封面缓存', [ad.thumbHashes[111], ad.thumbErrors[111]], [undefined, undefined]);
  }

  /* 两个都读不到：才是真的死，报 denied 并带上是哪一枚 */
  {
    const t = boot({ 111: 'denied', 222: 'denied' });
    const ad = { name: 'a', videoId: '111', videoIdAlt: '222' };
    const r = await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 两枚都读不到才是 denied', [r.ok, r.state], [false, 'denied']);
    ok('[9b] denied 时要带原因', !!r.why, r.why);
  }

  /* 主列 unknown（这次没问出来）：不许拿第二来源去硬判死，也不许改成 ok */
  {
    const t = boot({ 111: 'unknown', 222: 'ok' });
    const ad = { name: 'a', videoId: '111', videoIdAlt: '222' };
    const r = await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 主列没问出来就报 unknown，不硬判', [r.ok, r.state], [false, 'unknown']);
    eq('[9b] unknown 时不动号（还没确定它坏）', ad.videoId, '111');
  }

  /* 没有第二来源：主列死了就是死了 */
  {
    const t = boot({ 111: 'denied' });
    const ad = { name: 'a', videoId: '111' };
    const r = await t.resolveVideo(ad, 'acct', 'run');
    eq('[9b] 没有第二来源时主列死了就 denied', [r.ok, r.state], [false, 'denied']);
  }

  /* 第二来源与主列同号：adVideoAlt 返回空，不该白探一遍 */
  {
    const t = boot({ 111: 'denied' });
    eq('[9b] 第二来源与主列同号时视为没有', t.adVideoAlt({ videoId: '111', videoIdAlt: '111' }), '');
    eq('[9b] 有第二来源时要给出来', t.adVideoAlt({ videoId: '111', videoIdAlt: '222' }), '222');
    eq('[9b] 没有第二来源给空串', t.adVideoAlt({ videoId: '111' }), '');
  }

  /* 一条视频都没有（纯图片广告）：直接算 ok，不该报错 */
  {
    const t = boot({});
    const r = await t.resolveVideo({ name: 'img', videoId: '' }, 'acct', 'run');
    eq('[9b] 没有视频的广告直接 ok', [r.ok, r.state], [true, 'ok']);
  }
}

/* ---------- [10] 视频读不到：跳过用到它的那条广告，不拖停整批 ---------- */

/* ================= [9c] 排期按目标户时区解释 ================= */
console.log('[9c] 排期时区：表里的墙上时间按目标户的时区算');
{
  const i = SRC.indexOf('function isoTimeIn(');
  const j = SRC.indexOf('async function accDetail(act) {');
  ok('[9c] 找得到 isoTimeIn 和它的结尾', i > 0 && j > i, 'i=' + i + ' j=' + j);
  const isoTimeIn = new Function(SRC.slice(i, j).replace(/\n\s*$/, '') + '\n return isoTimeIn;')();

  /* A 表那户是 America/Argentina/San_Luis（UTC-3）。表里写 23:55，
     正确答案是阿根廷当地 23:55 = UTC 次日 02:55，不是本机时区猜出来的 15:55。 */
  eq('[9c] UTC-3 的户：23:55 解成当地 23:55',
    isoTimeIn('11/25/2026 11:55:00 pm', -3), '2026-11-26T02:55:00.000Z');
  eq('[9c] 同一串按 UTC+8 解（老行为，差 11 小时）',
    isoTimeIn('11/25/2026 11:55:00 pm', 8), '2026-11-25T15:55:00.000Z');
  eq('[9c] 表里自己写了偏移就信表里的',
    isoTimeIn('2026-11-04 16:15:46-08:00', -3), '2026-11-05T00:15:46.000Z');
  eq('[9c] 12am 是当天 0 点', isoTimeIn('11/25/2026 12:00:00 am', 0), '2026-11-25T00:00:00.000Z');
  eq('[9c] 12pm 是当天中午', isoTimeIn('11/25/2026 12:00:00 pm', 0), '2026-11-25T12:00:00.000Z');
  eq('[9c] 空串返回空串', isoTimeIn('', -3), '');
  eq('[9c] 秒级时间戳照旧当 UTC', isoTimeIn('1732557300', -3), '2024-11-25T17:55:00.000Z');

  ok('[9c] 建组时先查目标户时区偏移',
    SRC.indexOf("fields: 'timezone_offset_hours_utc'") >= 0, '');
  /* 2026-11-27 口径：拿不到账户时区就**不发**排期，不拿本机时区顶上
     （机器 UTC+8、户 UTC-3 会差 11 小时，而且一声不响）。这两条从
     「有 raw 就重算」改成「重算；算不出来 / 没偏移就不发并报出来」。 */
  ok('[9c] 查得到账户时区就按它重算开始时间',
    /if \(set\.startTimeRaw\) \{[\s\S]{0,200}?const stFixed = isoTimeIn\(set\.startTimeRaw, tzOff\);/.test(SRC), '');
  ok('[9c] 拿不到账户时区时开始时间不发并报出来',
    /没读到这个广告户的时区偏移/.test(SRC) && !/else if \(set\.startTime\) sBody\.start_time = set\.startTime;/.test(SRC), '');
  ok('[9c] 结束时间也一起重算',
    /if \(set\.endTimeRaw\) \{[\s\S]{0,200}?const enFixed = isoTimeIn\(set\.endTimeRaw, tzOff\);/.test(SRC), '');
  ok('[9c] 日期不存在（02/30）不会被进位', (function () {
    const at = SRC.indexOf('function isoTimeIn(');
    if (at < 0) return false;
    let i = SRC.indexOf('{', at), d = 0, j = i;
    for (; j < SRC.length; j++) { const c = SRC[j]; if (c === '{') d++; else if (c === '}') { d--; if (d === 0) break; } }
    const fn = new Function(SRC.slice(at, j + 1) + '\nreturn isoTimeIn;')();
    return fn('2027-02-30 08:00:00', -3) === '' && fn('02/30/2027 8:00 am', -3) === '';
  })(), '');
  ok('[9c] ISO 与 M/D/YYYY 两种写法换算结果一致', (function () {
    const at = SRC.indexOf('function isoTimeIn(');
    if (at < 0) return false;
    let i = SRC.indexOf('{', at), d = 0, j = i;
    for (; j < SRC.length; j++) { const c = SRC[j]; if (c === '{') d++; else if (c === '}') { d--; if (d === 0) break; } }
    const fn = new Function(SRC.slice(at, j + 1) + '\nreturn isoTimeIn;')();
    const a1 = fn('12/10/2026 8:00:00 am', -3);
    const a2 = fn('2026-12-10 08:00:00', -3);
    const a3 = fn('2026-12-10T08:00:00', -3);
    return a1 === '2026-12-10T11:00:00.000Z' && a1 === a2 && a2 === a3;
  })(), '');
}

console.log('[9d] 多语言创意内联进 POST /ads：不需要 IG，也不降级');

{
  /* 2026-11-26 实测（act_900000000000017，多语言 asset_feed_spec）：
       · 先 POST /adcreatives 建创意 → 200，但随后 POST /ads 带 creative_id
         被要「Instagram 业务账户」（100 · 1772103）；
       · 同一个 body 内联进 POST /ads 的 creative → 200，回读 asset_feed_spec
         的 asset_customization_rules 两条完整保留。
     所以多语言改成内联，不建创意；撞 1772103 也不降级——降级会悄悄少语言位。 */
  const PARTS2 = [
    sliceFn('function needsIgAccount('),
  ].join('\n');
  const ig = new Function(PARTS2 + '\nreturn { needsIgAccount };')();
  const mk = (code, sub) => ({ code: 'API_ERROR', detail: { code: code, error_subcode: sub } });
  eq('[9d] 100·1772103 认得出', ig.needsIgAccount(mk(100, 1772103)), true);
  eq('[9d] 100·33（视频读不到）不算缺 IG', ig.needsIgAccount(mk(100, 33)), false);
  eq('[9d] 100·2013004 不算缺 IG', ig.needsIgAccount(mk(100, 2013004)), false);
  eq('[9d] 别的 code 不算', ig.needsIgAccount(mk(2, 1772103)), false);
  eq('[9d] 没有 detail 不算', ig.needsIgAccount(new Error('网络抖了')), false);
  eq('[9d] null 不算', ig.needsIgAccount(null), false);

  const i = SRC.indexOf('function needsIgAccount(e) {');
  ok('[9d] needsIgAccount 在源码里', i > 0);

  /* ── 表里那个 IG 号在这个户上挂不上（2026-11-28 B555-3 实测）──
     截图里两条广告都是 (#100) Param instagram_user_id must be a valid Instagram account id，
     **不带 error_subcode**，所以 needsIgAccount（专认 1772103）接不住。
     真机对照：单查 17841432781286864 得 200，带它建创意 400，
     而 /act_X/instagram_accounts 返回 {"data":[]} —— 「读得到」不等于「挂得上」。
     这里要锁三件事：认得出、别跟 1772103 混、清单查不到时不乱裁。 */
  const igBad = new Function(sliceFn('function isBadInstagram(') + '\nreturn isBadInstagram;')();
  const badMsg = '(#100) Param instagram_user_id must be a valid Instagram account id';
  const mkBad = (code, msg, sub) => ({ code: 'API_ERROR', detail: { code: code, message: msg, error_subcode: sub } });
  ok('[9dj] 100 + 那句原文 → 认得出', igBad(mkBad(100, badMsg)) === true);
  ok('[9dj] 小写 / 多空格也认', igBad(mkBad(100, '(#100) param  instagram_user_id must be a valid instagram account id')) === true);
  ok('[9dj] 没有 subcode 也认（这条本来就没有）', igBad(mkBad(100, badMsg, undefined)) === true);
  /* 2026-11-28 字段名换代：新名 instagram_user_id 才认，旧名 instagram_actor_id 一律 400。
     但老版本 Graph / 老响应体里还会出现旧名，正则两个都得认，否则老报错会被当成「换个写法试试」。 */
  ok('[9dj] 旧字段名 instagram_actor_id 的报错也认',
    igBad(mkBad(100, '(#100) Param instagram_actor_id must be a valid Instagram account id')) === true);
  ok('[9dj] code 不是 100 → 不算', igBad(mkBad(2, badMsg)) === false);
  ok('[9dj] 1772103「主页没绑 IG」不算这一类', igBad(mkBad(100, '需要 Instagram 业务账户', 1772103)) === false);
  ok('[9dj] 别的 100 报错（如视频读不到）不算', igBad(mkBad(100, 'Unsupported get request. Object does not exist', 33)) === false);
  ok('[9dj] 没有 detail 不算', igBad(new Error(badMsg)) === false);
  ok('[9dj] null 不算', igBad(null) === false);
  /* 两个判据必须分得开：以前只有 needsIgAccount，这条 400 一路穿到 notes 里被当成「换个写法试试」 */
  ok('[9dj] 它和 needsIgAccount 是两个判据', ig.needsIgAccount(mkBad(100, badMsg)) === false);

  /* accountInstagram：清单读到了才裁，读不到（null）保持乐观 */
  {
    const mkAcc = (impl) => new Function(
      'const acctIgCache = new Map();\nvar __api = null;\n'
      + 'function api(p, o) { return __api(p, o); }\n'
      + sliceFn('async function accountInstagram(')
      + '\nreturn function (a, r, impl) { __api = impl; return accountInstagram(a, r); };'
    )();
    const run = mkAcc();
    const calls = [];
    const inst = await run('123', 'r1', async (p, o) => {
      calls.push(p);
      return { data: [{ id: '17841432781286864' }, { id: 9 }, {}] };
    });
    ok('[9dj] 清单读到了就是 Set', inst instanceof Set);
    ok('[9dj] 只收有 id 的项', inst.size === 2 && inst.has('17841432781286864') && inst.has('9'));
    ok('[9dj] 打的是 instagram_accounts', calls[0] === 'act_123/instagram_accounts');
    const again = await run('123', 'r1', async () => { throw new Error('不该再问一次'); });
    ok('[9dj] 同一个户第二次走缓存', again === inst);
    const boom = await run('456', 'r1', async () => { throw new Error('网络抖了'); });
    ok('[9dj] 查失败返回 null（不裁）', boom === null);
    let tries = 0;
    const after = await run('456', 'r1', async () => { tries++; return { data: [] }; });
    ok('[9dj] 失败不缓存，下次还问', tries === 1 && after instanceof Set && after.size === 0);
    const noAct = await run('', 'r1', async () => { throw new Error('不该打'); });
    ok('[9dj] 没有户号直接 null', noAct === null);
  }
  /* 广告级那一层的源码守护：挂不上就清空 adIg 并留痕，不许静默 */
  const igAdAt = SRC.indexOf('if (eligible && eligible.size && !eligible.has(String(adIg))) {');
  ok('[9dj] 广告级有「挂不上就清空」的判断', igAdAt > 0);
  const igAdSeg = igAdAt > 0 ? SRC.slice(igAdAt, igAdAt + 900) : '';
  /* 2026-11-28：清单「读到了但空的」不能当成「这个户没有能用的 IG」。
     实测三个户的 act_X/instagram_accounts 全回 {"data":[]}，而 17841449569326273
     在那个户上建创意照样 200 —— 空清单只能当「没查着」，照它裁会把本来能挂的号剪掉。 */
  ok('[9dj] 空清单不当判据（否则会把能挂的号剪掉）', /eligible && eligible\.size && !eligible\.has/.test(SRC));
  ok('[9dj] 清空之后留一条 warning（不静默）', /adIg = '';/.test(igAdSeg) && igAdSeg.indexOf('不在这个户的 IG 清单里') >= 0);
  ok('[9dj] 清单是 null 时不裁', SRC.indexOf('const eligible = acctIg === null ? await accountInstagram(act, opts.runId) : acctIg;') >= 0);
  ok('[9dj] 组级 anyIg 只认「能挂上的号」', SRC.indexOf('const usableTableIg = (acctIg && acctIg.size)') >= 0 && SRC.indexOf('if (usableTableIg.length) anyIg = true;') >= 0);
  ok('[9dj] 组级也把空清单当「没查着」（否则版位白挂 IG）',
    SRC.indexOf('const usableTableIg = (acctIg && acctIg.size)') >= 0);
  /* 并发闸的漏睡：拿到闸的那条若提前 return（续建时「这条广告已经建好」最常踩），
     原来一次 settle 都不走，等待方各自干等满 IG_PROBE_WAIT_MS（90 秒）。
     现在靠 drain 兜：每组广告跑完把还挂在表里的强制放成 unknown。 */
  ok('[9dj] 有 drain 兜住「拿到闸却没交结论」的路径', SRC.indexOf('function igPairProbeDrain()') > 0);
  ok('[9dj] 每组广告跑完就 drain', SRC.indexOf('igPairProbeDrain();') > 0);
  ok('[9dj] drain 只放 unknown，不猜 ok',
    (function () {
      const a = SRC.indexOf('function igPairProbeDrain()');
      if (a < 0) return false;
      const b = SRC.indexOf('async function accountInstagram', a);
      const seg = SRC.slice(a, b > a ? b : a + 800);
      return seg.indexOf("'unknown'") > 0 && seg.indexOf("'ok'") < 0;
    })());
  /* settle 必须用 take 时那个原始号：try 里 adIg 会被清空，
     清空后拿空串去查 box 什么也查不到，等于白 settle。 */
  /* settle 必须用 take 时那个原始号：try 里 adIg 会被清空，
     清空后拿空串去查 box 什么也查不到，等于白 settle。
     后来结论改成算出来的（bad/badid/ok 三种，见 codex I2/I3），
     这里断言的是「三处 settle 传的都是 igProbeIg」，不再要求字面量是 'bad'。 */
  /* 匹配到的第一条是函数自己的定义（pageId, igId, verdict），要排掉 */
  const settleCalls = (SRC.match(/igPairProbeSettle\([^)]*\)/g) || [])
    .filter(function (c) { return c.indexOf('pageId, igId, verdict') < 0; });
  ok('[9dj] settle 用原始号而不是被改过的 adIg',
    SRC.indexOf('igProbeIg = adIg;') > 0
    && settleCalls.length >= 3
    && settleCalls.every(function (c) { return c.indexOf('igProbePage, igProbeIg') >= 0; })
    && SRC.indexOf('igPairProbeSettle(igProbePage, adIg') < 0);
  ok('[9dj] 坏号直接跳到「去掉 Instagram 绑定」那一档', SRC.indexOf("const fixed = tries.filter(function (x) { return /^去掉 Instagram 绑定/.test(x.label); })[0];") >= 0);
  ok('[9dj] hintFor 里这条有专属文案', SRC.indexOf('must be a valid Instagram account id/i.test(t)') >= 0);
  /* 判据：body 里有 asset_feed_spec 就是多语言（creativeBodies 只在这一种情况下给这个键） */
  ok('[9d] 多语言用「body 里有没有 asset_feed_spec」来认',
    SRC.indexOf("inlineCreative = (part.body && part.body.asset_feed_spec) ? part.body : null;") >= 0);
  /* 多语言不建创意：createCreative 必须在 if (!inlineCreative) 里面 */
  const crAt = SRC.indexOf('const built = await createCreative(nodeKey, part, adPage, adIg');
  ok('[9d] createCreative 在源码里', crAt > 0);
  const before = SRC.slice(Math.max(0, crAt - 700), crAt);
  ok('[9d] 只有非多语言才建创意（createCreative 在 if (!inlineCreative) 里）',
    /if \(!inlineCreative\) \{[\s\S]{0,400}$/.test(before));
  /* 广告 body 的 creative 用三元：有 inlineCreative 就整块塞，否则 creative_id */
  ok('[9d] 广告的 creative 多语言内联、其余用 creative_id',
    SRC.indexOf('creative: inlineCreative ? j(inlineCreative) : j({ creative_id: crId }),') >= 0);
  /* 撞 1772103 不降级：不能再出现 singleCreative(part.ad || ad, adPage, firstLang, adIg) */
  ok('[9d] 不再降级单语言（没有拿第一个语种重建创意那段）',
    SRC.indexOf('singleCreative(part.ad || ad, adPage, firstLang, adIg)') < 0);
  ok('[9d] 也不再写「已退回单语言」这种话',
    SRC.indexOf('已退回单语言') < 0);
  /* 2026-11-28 用户定：多语言建不成不许退回单语言，这一档从产品里整个删掉。
     下面两条是「删干净了」的守门人——正文里一旦再出现这两样东西就会红。 */
  ok('[9d] 降级链里没有「退回单语言」这一档', SRC.indexOf("add('退回单语言'") < 0);
  ok('[9d] 降级链不再收 allowLangFallback 参数',
    SRC.indexOf('allowLangFallback') < 0
    || /allowLangFallback 参数在 2026-11-28 去掉了/.test(SRC));
  /* 真撞上了要抛一条说得清的错，而不是静默吞掉 */
  const igAt = SRC.indexOf('} catch (eIg) {');
  /* 切到这段自己的收尾，别按固定字节数切：这段一路加注释、加分支，
     2400 字节早就不够了，会让「语言位减成 1」掉到窗口外假红
     （2026-11-28 踩过；之前 resolveVideoThumbnail 也踩过同一类坑）。 */
  const igEndAt = igAt > 0 ? SRC.indexOf('usedAdIds.set(String(adId), nodeKey);', igAt) : -1;
  const igSeg = igAt > 0 ? SRC.slice(igAt, igEndAt > igAt ? igEndAt : igAt + 4000) : '';
  /* 2.7.30 起这段多了一个分支：坏 IG 号先去掉 IG 重发一次，重发不成功才轮到 1772103 那条。
     所以不能要求 `if (!needsIgAccount(eIg)) throw eIg;` 紧跟 catch —— 它现在在 else 分支里。 */
  ok('[9d] 撞 1772103 时抛明确错误（不静默）',
    /if \(!needsIgAccount\(eIg\)\) throw eIg;[\s\S]{0,600}?1772103/.test(igSeg));
  ok('[9d] 错误里给出路：绑 IG 或把语言位减成 1',
    igSeg.indexOf('Instagram 业务账户') >= 0 && igSeg.indexOf('语言位减成 1') >= 0);
  /* 坏 IG 号那一支：去掉 IG 重发，用同一个 nodeKey（换 key 会让续建查不到这一条） */
  ok('[9d] 坏 IG 号去掉 IG 重发一次（不是直接失败）',
    igSeg.indexOf('delete spec.object_story_spec.instagram_user_id') >= 0);
  ok('[9d] 重发沿用同一个 nodeKey（续建才查得到这一条）',
    igSeg.indexOf("createNode(nodeKey, 'act_' + act + '/ads', noIgBody") >= 0);
  /* 重发的判据要认两类：号不合法（isBadInstagram）、号合法但跟主页配不上（igPageMismatch）。 */
  ok('[9d] 重发也挂了才按原始那条错报出去',
    /if \(isBadInstagram\(eR\) \|\| igPageMismatch\(eR\)\) throw eIg;/.test(igSeg));

  /* ── 语言内容在 Ads Manager「管理语言」里显示不出来（2026-11-26）──
     实测对照：同一个户里用户手动建的多语言广告，bodies/titles/descriptions/
     link_urls/videos 每份素材的 adlabels.name 都是**语言代码**（ml_IN / ur_PK），
     五条 *_label 也全指向同一个语言代码；customization_spec 是
     {age_min:13, age_max:65, locales:[50]}。我们原来按「每类素材一个自己的名字」
     编 label（body_1 / title_1 / video_1），回读数据是全的，但编辑器认不出
     哪份素材属于哪个语言，于是每个语言的标题正文编辑框全空。 */
  const mcAt = SRC.indexOf('function multiCreative(ad, pageId, langs, label, igId, set) {');
  ok('[9d] multiCreative 收到了广告组（年龄段要用）', mcAt > 0);
  const mcSeg = mcAt > 0 ? SRC.slice(mcAt, mcAt + 7000) : '';
  ok('[9d] 素材的 adlabels.name 用语言代码，不再自己编号',
    /const langLabel = String\(l\.locale \|\| \('lang_' \+ l\.localeId\)\);/.test(mcSeg));
  ok('[9d] labeled 把语言代码当 label 名塞进 adlabels',
    /arr\.push\(Object\.assign\(\{\}, value, \{ adlabels: \[\{ name: name \}\] \}\)\)/.test(mcSeg));
  ok('[9d] 不再按 kind_N 编 label 名',
    SRC.indexOf("const name = kind + '_' + (arr.length + 1);") < 0);
  ok('[9d] 五个 *_label 全传同一个 langLabel', [
    "labeled('body', bodies, { text: l.body || l.title }, langLabel)",
    "labeled('title', titles, { text: l.title || l.body }, langLabel)",
    "labeled('description', descriptions, { text: l.description || '' }, langLabel)",
    "labeled('video', videos, video, langLabel)",
    "labeled('link', links, lu, langLabel)",
  ].every(function (x) { return mcSeg.indexOf(x) >= 0; }));
  /* 2026-11-28：descriptions 无条件发、文本可以为空串。
     真机依据 —— Ads Manager「管理语言」中间编辑区能不能渲染，取决于
     asset_feed_spec.descriptions 在不在、规则里的 description_label 有没有指回去。
     手动建的多语言广告，那两条 description 的 text 本身就是空串，键在就渲染得出来；
     插件原来按「表里 Link Description 有没有值」决定发不发，于是整块不发 → 编辑区空白。 */
  ok('[9d] descriptions 不是按「表里有没有这一列」决定发不发',
    !/if \(l\.description\) rule\.description_label = labeled\('description'/.test(mcSeg)
    && /rule\.description_label = labeled\('description', descriptions, \{ text: l\.description \|\| '' \}, langLabel\);/.test(mcSeg));
  ok('[9d] descriptions 只要有一条就整块发出去',
    /if \(descriptions\.length\) spec\.descriptions = descriptions;/.test(mcSeg));
  ok('[9d] 规则里年龄段写全量 13/65（拿表里的 18 会被拒 1885923）',
    /customization_spec: \{ locales: \[l\.localeId\], age_min: 13, age_max: 65 \}/.test(mcSeg));
  ok('[9d] 不带表里的 ageMin/ageMax（默认规则一旦有限制就不算默认）',
    mcSeg.indexOf('set.ageMin') < 0 && mcSeg.indexOf('set.ageMax') < 0);
  ok('[9d] spec 带 additional_data 两个开关',
    /additional_data: \{ multi_share_end_card: false, is_click_to_message: false \}/.test(mcSeg));
}

/* 2.7.20：多语言是内联创意，不走 createCreative，所以那些档位补的 contextual_multi_ads 到不了它。
   2026-11-27 实测：内联 body 顶层带 {"enroll_status":"OPT_IN"} → 200，回读原样保留。
   2026-12-02 改口径：**恒写**，不再只在传了 boolean 时写。
   不传 = Meta 默认纳入多广告主，于是「面板没勾」等于「没说话」，
   开关形同虚设。现在没勾就是 OPT_OUT。 */
ok('[9d] 内联创意无条件补多广告主开关（不传也要写成 OPT_OUT）',
  SRC.indexOf('if (inlineCreative) {') >= 0
  && SRC.indexOf("if (inlineCreative && typeof opts.multiAdvertiser === 'boolean')") < 0);
ok('[9d] 补的时候复制一份别改原 body', SRC.indexOf('const withFlag = {};') >= 0 && SRC.indexOf('inlineCreative = withFlag;') >= 0);
ok('[9d] OPT_IN 与 OPT_OUT 两种状态都写', SRC.indexOf("enroll_status: on ? 'OPT_IN' : 'OPT_OUT'") >= 0);
ok('[9d] 没传开关当成关（on 只认 === true）', SRC.indexOf('const on = opts.multiAdvertiser === true;') >= 0);

console.log('[9e] 像素不在这个户：建系列之前就拦，别留空系列');

{
  /* 2026-11-26 实测：巴铁.xlsx 的像素 200000000000002、帖子.xlsx 的 200000000000003
     在手上 26 个活着的户里一个都没有。不先拦的话系列会照建、到广告组那步才被拒
     100 · 1487429「Pixel 像素代码无法使用」，真户里留一个空系列。 */
  const i = SRC.indexOf('const wantPixels = [];');
  ok('[9e] 像素预检在源码里', i > 0);
  const seg = SRC.slice(i > 0 ? i - 400 : 0, (i > 0 ? i : 0) + 3600);
  ok('[9e] 拦在建系列（createNode(…/campaigns)）之前',
    i > 0 && i < SRC.indexOf("'act_' + act + '/campaigns'"));
  ok('[9e] 收集表里所有 pixelId 并去重',
    /wantPixels\.indexOf\(p\) < 0\) wantPixels\.push\(p\);/.test(seg));
  ok('[9e] 读这个户的 adspixels', /getAll\('act_' \+ act \+ '\/adspixels'/.test(seg));
  ok('[9e] 读不到就放行（别把取数失败说成没这个像素）', /catch \(e\) \{ havePixels = null; \}/.test(seg));
  ok('[9e] 缺了就 fatal，一个对象都不建',
    /out\.fatal = 'PIXEL_MISSING';/.test(seg) && /out\.built = false;/.test(seg));
  ok('[9e] 拦之前先 checkpoint（存档别记成「建了一半」）',
    /out\.errors\.push\(out\.fatalMessage\);\s*\n\s*await checkpoint\(\);\s*\n\s*return out;/.test(seg));
  ok('[9e] 说清两条出路：共享像素 / 换表里的 ID',
    seg.indexOf('分配广告账户') >= 0 && seg.indexOf('换成这个户自己的像素 ID') >= 0);
  ok('[9e] 带上 Meta 的原始子码 1487429',
    seg.indexOf('1487429') >= 0 && seg.indexOf('Pixel 像素代码无法使用') >= 0);
}

console.log('[10] 视频读不到：只登记，照建（让 Meta 说才算）');

{
  /* 2026-11-25 实测（真令牌，act_900000000000001），四条对照：
       A. 目标户自己的 video + 随便一张已有 image_hash   → 创意 200 建成（14.7s）
       C. 同上 + 刚上传的 1200x628 占位图                → 创意 200 建成（14.3s）
       D. 源户的 video 拿到目标户 + 同一张图             → 创意 200 建成（4.9s，跨户可用）
       E. 表里读不到的 29561700333424674 + 同一张图      → 400 code 100 · subcode 2013004
          「广告创意中的视频无效：视频编号 … 可能不是视频的编号，或者你没有查看权限」
     结论：image_hash 从来不是障碍（随便给一张都行），视频 ID 本身访问不到才是死的。
     所以 2.7.1 起「跳过用到它的那条广告」，不停整批。

     2026-11-26 又改回来一半（用户：「白天早些时候的版本还能建好，越改越坏」）：
     「跳过」这一步也是错的。判据是 GET /{videoId}?fields=id 带上 act 上下文读不到，
     但它比 Meta 严——**素材库共享进来的视频常常不挂在 act 的 advideos 下，读不到却能用**。
     工具自己在素材清单那段注释里就写着这句话（「素材在库里能看到、只是不挂在 act 的
     advideos/adimages 下，所以这里只提示可能报错，不当成一定缺」），可这一处又拿同一个
     「读不到」去判死，前后矛盾。现在照建：Meta 回 2013004 才是真凭据，建成了就说明是
     预检多疑。代价只是每个读不到的视频多一次建创意请求。 */
  const guards10 = [
    ['视频探活有独立函数（读不到和没缩略图是两件事）', () => /async function videoAlive\(act, videoId, runId\)/.test(SRC)],
    ['探活探的是视频本体（fields=id），不是缩略图', () => /qs: \{ fields: 'id' \}, act: act, runId: runId/.test(SRC)],
    ['探活结果进缓存，一条广告不会重复请求同一枚视频', () => /const videoAliveCache = new Map\(\);/.test(SRC)],
    ['取全一条广告会用到的视频（广告级 + 每个语言位）', () => {
      const i = SRC.indexOf('function adVideoIds(ad) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 600);
      return seg.indexOf('if (ad.videoId) ids.add') >= 0 && seg.indexOf('if (l && l.videoId) ids.add') >= 0;
    }],
    /* 2.7.13：这一处也撤了。2.7.12 只撤了建广告那处，漏了封面这处，
       于是导入照样全灭、报错还指向封面。 */
    ['解析封面不再探活（视频 GET 不到不代表创意里不能用）', () => {
      const i = SRC.indexOf('async function resolveVideoThumbnail(act, videoId, suppliedUrl, runId');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3000);
      return seg.indexOf('const alive = await videoAlive(') < 0
        && seg.indexOf("e.code = 'VIDEO_UNREADABLE';") < 0
        && seg.indexOf('视频 GET 全 100/33') >= 0;
    }],
    ['封面兜底一：表里那张图（Image Hash）目标户里在就直接用', () => {
      const i = SRC.indexOf('async function resolveVideoThumbnail(act, videoId, suppliedUrl, runId');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 6000);
      return seg.indexOf("qs: { hashes: JSON.stringify([fb]), fields: 'hash' }") >= 0
        && seg.indexOf('if (hit) return fb;') >= 0;
    }],
    ['封面兜底二：目标户没有就回源户捞（下载再上传）', () => {
      const i = SRC.indexOf('async function resolveVideoThumbnail(act, videoId, suppliedUrl, runId');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 6000);
      return seg.indexOf("api('act_' + owner + '/adimages'") >= 0
        && seg.indexOf('await downloadImage(String(row.url))') >= 0
        && seg.indexOf('await uploadImage(act, bytes, coverName, runId)') >= 0;
    }],
    /* 2.7.33：表里没写源户（裸 md5）时不再拦，直接把 hash 交给 Meta。
       原来这里断言的是「要报一句『表里也没写它从哪个户导出的』」——
       真机（2026-11-28）测过：裸 md5 直接当 video_data.image_hash 发给
       从没见过这张图的目标户，Meta 照样认，创意 200。所以那句话连同这条守门一起换了。 */
    ['表里没写源户时，裸 md5 直接放行（真机验证过 Meta 认）', () => {
      const i = SRC.indexOf('async function resolveVideoThumbnail(act, videoId, suppliedUrl, runId');
      if (i < 0) return false;
      /* 这个函数 2.7.33 之后长到 7000 字以上了，固定切 6000 会切掉尾巴。
         改成切到下一个函数头，长度跟着源码走。 */
      const j = SRC.indexOf('function prepareVideoThumbnails(', i);
      const seg = SRC.slice(i, j > i ? j : i + 9000);
      /* 裸 md5（没有 `<源户act>:` 前缀）那条分支：不再放弃，直接把 hash 交出去。
         断言三件事：分支在、分支里 return 的是 fb 本身、注释写明了 2446386 会被回。 */
      return seg.indexOf('} else if (!owner) {') >= 0
        && /else if \(!owner\) \{[\s\S]{0,1200}?return fb;/.test(seg)
        && /else if \(!owner\) \{[\s\S]{0,1200}?2446386/.test(seg);
    }],
    /* 2026-11-28 口径翻转：denied（主列和 Permalink 备用号都读不到）现在**这条不建**。
       以前这里是「只登记、照建」，理由是「也许预检判据太严」。
       真机把这理由推翻了——同户对照实验（唯一变量是视频号，等 25 秒回读）：
         · 可读的 1900000000000049 → IN_PROCESS（正常审核）；
         · 读不到的 1900000000000085 → WITH_ISSUES + code 100 · subcode 2013004
           · HARD_ERROR「广告创意中的视频无效」。
       用户实机跑 B555-2 撞的就是这个：面板报「建成 45/45」，
       Ads Manager 里 45 条全是「未投放」。建一堆注定投不出去的广告
       比少建几条更糟——它占位、进 Ads Manager、要人工一条条删。
       所以现在：登记 unreadableVideos、推一条 ok:false、那条 return 掉。 */
    ['denied 就跳过这条广告（不建注定投不出去的）', () => {
      const i = SRC.indexOf("            if (rv.state === 'denied') {");
      if (i < 0) return false;
      let depth = 0, k = i;
      for (; k < SRC.length; k++) {
        if (SRC[k] === '{') depth++;
        else if (SRC[k] === '}') { depth--; if (depth === 0) { k++; break; } }
      }
      const block = SRC.slice(i, k);
      return block.indexOf('out.unreadableVideos') >= 0 && block.indexOf('.push(vid)') >= 0
        && block.indexOf('out.badVideos') < 0
        && block.indexOf('out.ads.push') >= 0
        && block.indexOf('videoUnreadable: true') >= 0
        && /^ *return; *$/m.test(block);
    }],
    ['denied 真跑：登记视频、推一条失败、然后 return', () => {
      const i = SRC.indexOf("            if (rv.state === 'denied') {");
      if (i < 0) return false;
      let depth = 0, k = i;
      for (; k < SRC.length; k++) {
        if (SRC[k] === '{') depth++;
        else if (SRC[k] === '}') { depth--; if (depth === 0) { k++; break; } }
      }
      const block = SRC.slice(i, k);
      /* tAd 是外层的时间戳变量，切出来跑时必须一起喂进去 —— 少了它
         报告那一行会 ReferenceError，而 ads / errors 已经 push 过了，
         断言就会看到「看着对但其实抛了」的假绿。 */
      const fn = new Function('rv', 'ad', 'adVideoIds', 'out', 'adVideoAlt', 'report', 'tAd', block);
      const out = { warnings: [], ads: [], errors: [] };
      fn({ state: 'denied', vid: '111', why: '无权限', detail: {code:100,error_subcode:33} }, { name: 'A1' }, () => ['111'], out, () => '', () => {}, Date.now());
      return out.ads.length === 1
        && out.ads[0].ok === false
        && out.ads[0].videoUnreadable === true
        && out.errors.length === 1
        && !!out.unreadableVideos && out.unreadableVideos.length === 1 && out.unreadableVideos[0] === '111'
        && !out.badVideos
        && out.ads[0].message.indexOf('2013004') < 0 && out.ads[0].detail.error_subcode === 33 && out.ads[0].phase === 'preflight';
    }],
    ['那段 denied 处理真的在跑（不是被常量关掉的死代码）', () => {
      const i = SRC.indexOf('            const rv = await resolveVideo(ad, act, opts.runId);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2600);
      return /if \(rv\.state === 'denied'\) \{/.test(seg);
    }],
    ['预检只登记 unreadableVideos，不再设 fatal 停整轮',
      () => SRC.indexOf("out.unreadableVideos = Array.from(new Set((out.unreadableVideos || []).concat(dead)));") >= 0],
    /* 2026-11-27：真凭据只有一个 —— 建创意被拒且判词是 2013004。 */
    ['badVideos 只由「建创意被拒」来填，不由探活填', () => {
      const i = SRC.indexOf('if (videoDenied(e1)) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 520);
      return seg.indexOf('out.badVideos.push(v)') >= 0;
    }],
    ['全仓不该再有 MEDIA_UNREACHABLE 的 fatal', () => SRC.indexOf("out.fatal = 'MEDIA_UNREACHABLE'") < 0],
    ['清单没看全时不探活（不能拿不完整的清单断言没有）', () => SRC.indexOf('if (missV.size && media.videosOk && !media.videosPartial) {') >= 0],
    ['超过探活上限会说清「剩下的建到才知」', () => /它们能不能用要等建到那一条才知道/.test(SRC)],
    ['文案要说是权限/归属问题，不是封面问题', () => /不是封面图的问题/.test(SRC)],
    ['文案要给出处理办法（换成当前授权读得到的号）', () =>
      /后台原视频恢复/.test(SRC) && /当前授权\/通路不可读/.test(SRC)],
    /* 2026-11-26：预检不再判死，文案也得跟着改 —— 还写「会被跳过」就是谎话 */
    /* 2026-11-28：预检现在照建（预检只做提示，不据此跳），
       但真正建到那条时 denied 会跳过。两件事分开守。 */
    /* 2026-11-28：预检这一步只提示不拦（照建），
       真建到那一条时 denied 才跳过。两件事分开守。 */
    ['预检文案说清「这一步只提示、真建到那几条会跳过」', () =>
      /主号、可用的 Permalink 及后台原视频恢复均未取得可用结果/.test(SRC) && /其他广告照建/.test(SRC)
        && /这条停在预检，未提交创建/.test(SRC)],
    ['文案点名 Meta 的真实错误码 2013004', () => SRC.indexOf('2013004') >= 0],
    /* 2.7.27：预检从「一条一条排队」改成 mapLimit(probe, 6, …)。
       循环体从 for 体变成回调，`break` 也就跟着变成 `return`——断言要认新的写法，
       但守的还是同一件事：点停止时不许继续探下去。 */
    ['探活能被打断（停止请求不被探测拖住）', () => {
      const i = SRC.indexOf('const probe = adsAll.slice(0, 20);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3000);
      const body = seg.indexOf('await mapLimit(probe, ');
      if (body < 0) return false;
      const inner = seg.slice(body, body + 220);
      return inner.indexOf('if (rebuildStop) return;') >= 0;
    }],

    /* ---- 三态：只有 Meta 明确说读不到才算死 ----
       codex 点出来的：原来所有异常和空正文都被记成「读不到」，
       于是网络抖一下、令牌正刷新、配额刚用完，都会让一条好广告被剪掉，
       用户看到「视频读不到」而视频其实好好的。 */
    ['探活是三态（ok / denied / unknown），不是布尔', () => /state: 'unknown'/.test(SRC) && /state: 'denied'/.test(SRC) && /state: 'ok'/.test(SRC)],
    ['只有 subcode 33 / 2013004 算「读不到」（这两个是 Meta 的明确措辞）', () => {
      const i = SRC.indexOf('function videoDenied(e) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 500);
      return seg.indexOf('sc === 33') >= 0 && seg.indexOf('sc === 2013004') >= 0;
    }],
    ['网络/超时/空正文不判死（走 unknown 再问一次）', () => {
      const i = SRC.indexOf('async function videoAlive(act, videoId, runId) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 1400);
      return seg.indexOf('if (videoDenied(e))') >= 0
        && seg.indexOf("r = { ok: false, state: 'unknown', why: errText(e) };") >= 0;
    }],
    ['没问出来会再问一次（单次抖动不判死刑）', () => {
      const i = SRC.indexOf('async function videoAlive(act, videoId, runId) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 1400);
      return /for \(let attempt = 0; attempt < 2; attempt\+\+\)/.test(seg) && seg.indexOf('if (attempt === 0) await sleep(300);') >= 0;
    }],
    ['unknown 不进缓存（缓存住等于把一次抖动变成整轮黑名单）', () => {
      const i = SRC.indexOf('async function videoAlive(act, videoId, runId) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 1400);
      return /if \(r\.ok \|\| r\.state === 'denied'\) videoAliveCache\.set\(key, r\);/.test(seg);
    }],
    ['封面那一步彻底不判死了（没有 denied 拦截，三步兜底都在）', () => {
      const i = SRC.indexOf('async function resolveVideoThumbnail(act, videoId, suppliedUrl, runId');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 6000);
      return seg.indexOf("if (alive.state === 'denied') {") < 0
        && seg.indexOf('fallbackHash') >= 0
        && seg.indexOf('if (!alive.ok) {') < 0;
    }],
    ['只对 denied 做这个判断（unknown 不碰）', () => {
      const i = SRC.indexOf('            const rv = await resolveVideo(ad, act, opts.runId);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2600);
      return seg.indexOf("if (rv.state === 'denied') {") >= 0
        && seg.indexOf("if (rv.state === 'unknown')") < 0;
    }],
    /* 同上：循环体是回调整了，continue 也就成了 return。
       守的两件事没变：unknown 归 unsure（不是 dead），只有 denied 才进 dead。 */
    ['预检把 unknown 单独记，只有 denied 进 dead', () => {
      const i = SRC.indexOf('const probe = adsAll.slice(0, 20);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3000);
      return seg.indexOf("if (r.state === 'unknown') { unsure.push(r.vid || ''); return; }") >= 0
        && seg.indexOf('if (r.vid && dead.indexOf(r.vid) < 0) dead.push(r.vid);') >= 0;
    }],
    /* ---- 2026-11-27 提速三处 ----
       用户报「B555-1 建得太慢」时实测出来的三个纯浪费，各钉一条，
       免得下次重构时又悄悄退回去。 */
    ['预检一次探完全部对象（2026-11-29：并发不是瓶颈，但分波次会让后几波白等一整波）', () => {
      const i = SRC.indexOf('const probe = adsAll.slice(0, 20);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3000);
      if (/await mapLimit\(probe, (\d+), async function \(ad\) \{/.test(seg)) {
        return Number(/await mapLimit\(probe, (\d+)/.exec(seg)[1]) >= 6;
      }
      return /await mapLimit\(probe, Math\.min\(probe\.length \|\| 1, (\d+)\), async function \(ad\) \{/.test(seg)
        && Number(/Math\.min\(probe\.length \|\| 1, (\d+)\)/.exec(seg)[1]) >= 6;
    }],
    ['预检不再逐条 await（回到串行就会慢四倍）', () => {
      const i = SRC.indexOf('const probe = adsAll.slice(0, 20);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3000);
      /* 旧写法就长这样：留着它等于把 mapLimit 白加了 */
      return seg.indexOf('for (const ad of probe) {') < 0;
    }],
    ['户时区本轮只查一次（10 个系列问同一件事，实测 386ms 一次）', () => {
      const i = SRC.indexOf('async function rebuildCampaign(camp, actId, opts) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3000);
      return seg.indexOf("const tzKey = act + '|' + String(opts.runId || '');") >= 0
        && seg.indexOf('if (tzCache.has(tzKey)) {') >= 0
        && seg.indexOf('tzCache.set(tzKey, tzOff);') >= 0;
    }],
    ['时区只缓存查成功的结果（查失败要留给下一个系列再试）', () => {
      const i = SRC.indexOf("const tzKey = act + '|' + String(opts.runId || '');");
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 900);
      /* tzCache.set 必须在「值有效」的分支里，不能写在 catch 后面 */
      const setAt = seg.indexOf('tzCache.set(tzKey, tzOff);');
      const guardAt = seg.indexOf("if (v !== undefined && v !== null && v !== '' && !isNaN(Number(v))) {");
      return guardAt >= 0 && setAt > guardAt;
    }],
    ['封面 4 路并发（原来是 2 路，30 个视频要排 15 波）', () => {
      const i = SRC.indexOf('async function prepareVideoThumbnails(ad, act, runId, covers) {');
      if (i < 0) return false;
      /* 2.7.29 起 byId 的键是「视频号|地址」，循环变量也从 vid 改名 slotKey。
         只钉并发数 4，不钉参数叫什么。 */
      return SRC.slice(i, i + 2600).indexOf('await mapLimit(Array.from(byId.keys()), 4, async function (') >= 0;
    }],
    ['存档落盘失败会往上抛，不会被当成「这条广告失败」', () => {
      /* 2026-11-26 改：标记从「视频读不到」那一处搬进 checkpoint 自己身上。
         原来只在 deni 那条提前 return 的路上包了 try/catch 打标记，
         别处的 checkpoint 失败照样被记成「这条广告失败 + 原因」，
         存档坏了这件事就被吃掉。现在由 checkpoint 抛之前统一打标记。 */
      const i = SRC.indexOf('const checkpoint = async function () {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 1400);
      return seg.indexOf("if (e && typeof e === 'object' && !e.checkpointFailed) e.checkpointFailed = true;") >= 0
        && seg.indexOf('throw e;') >= 0;
    }],
    ['一路上的 catch 都放行 checkpoint 的失败（e0 建广告前、e3 建广告后）', () =>
      SRC.indexOf('if (e0 && e0.checkpointFailed) throw e0;') >= 0
        && SRC.indexOf('if (e3 && e3.checkpointFailed) throw e3;') >= 0],
    ['那条 checkpoint 的失败真的能穿过 catch (e0)', () => {
      const i = SRC.indexOf('          /* 存档落盘失败不是「这条广告的问题」，往上抛：');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 300);
      return seg.indexOf('if (e0 && e0.checkpointFailed) throw e0;') >= 0;
    }],
    /* ---- 第二来源：表里 Video ID 那一列可能是错的 ----
       2026-11-26 实测（真令牌，30 条广告逐条对比）：
         · GET /{表里 Video ID}?fields=id      → 30/30 全失败，code 100 · subcode 33
         · GET /{Permalink 里的视频号}?fields=id → 30/30 全成功
         · 拿 Permalink 那个号在目标户建创意 → 200 建成
       所以「读不到」不等于「这枚视频死了」，很可能只是表写错了列。
       认 Permalink 那条路之后，这批表才建得出来。 */
    ['认第二来源：广告上存着 Permalink 里的视频号', () => /function adVideoAlt\(ad\)/.test(SRC)
      && /ad\.videoIdAlt/.test(SRC)],
    ['第二来源和主列同号时不算第二来源（不然会白探一遍）', () => {
      const i = SRC.indexOf('function adVideoAlt(ad) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 400);
      return /if \(a === String\(\(ad && ad\.videoId\) \|\| ''\)\) return '';/.test(seg);
    }],
    ['换号时语言位一起换（那一列是同一个错误来源）', () => {
      const i = SRC.indexOf('function swapVideoId(ad, from, to, sameSource) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 900);
      return seg.indexOf("if (String(ad.videoId || '') === f) { ad.videoId = t; hit = true; }") >= 0
        && seg.indexOf("if (l && String(l.videoId || '') === f) { l.videoId = t; hit = true; }") >= 0;
    }],
    ['换号后清掉按旧号缓存的封面（不然旧 hash 挂到新视频上）', () => {
      const i = SRC.indexOf('function swapVideoId(ad, from, to, sameSource) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 900);
      return seg.indexOf('delete ad.thumbHashes[k]') >= 0 && SRC.slice(i, i + 3000).indexOf('delete ad.thumbErrors[f]') >= 0;
    }],
    ['resolveVideo 先主列、再第二来源，通了就地换号', () => {
      const i = SRC.indexOf('async function resolveVideo(ad, act, runId) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2200);
      const main = seg.indexOf('const ids = adVideoIds(ad);');
      const alt = seg.indexOf("const alt = vid === main ? adVideoAlt(ad) : '';");
      const swap = seg.indexOf('swapVideoId(ad, vid, alt)');
      return main >= 0 && alt > main && swap > alt;
    }],
    ['主列 unknown 时不拿第二来源硬判死（这次没问到而已）', () => {
      const i = SRC.indexOf('async function resolveVideo(ad, act, runId) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2200);
      return /if \(r\.state === 'unknown'\) \{[\s\S]{0,180}?failure = failure \|\| Object\.assign\(\{\}, r, \{ vid: vid \}\);[\s\S]{0,60}?continue;/.test(seg);
    }],
    ['换成功会写下 swapped，让上层能说清用了哪一枚', () => {
      const i = SRC.indexOf('async function resolveVideo(ad, act, runId) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2200);
      return seg.indexOf('swapped = true;') >= 0 && sliceFn('async function resolveVideo(').indexOf('swapped: swapped') >= 0;
    }],
    ['建广告处会给用了第二来源的广告留一条说明', () => {
      const i = SRC.indexOf('            const rv = await resolveVideo(ad, act, opts.runId);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 1200);
      return seg.indexOf('if (rv.swapped && rv.vid)') >= 0
        && seg.indexOf('已改用 Permalink 里的视频号') >= 0;
    }],
    ['预检也用 resolveVideo（只用主列探活会把能救的广告判死）', () => {
      const i = SRC.indexOf('const probe = adsAll.slice(0, 20);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2600);
      return seg.indexOf('const r = await resolveVideo(ad, act, opts.runId);') >= 0
        && seg.indexOf('const swapped = [];') >= 0;
    }],
    ['预检把「换了号」和「读不到」分开报', () => {
      const i = SRC.indexOf('const probe = adsAll.slice(0, 20);');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 3400);
      return seg.indexOf('if (r.swapped) swapped.push(ad.name') >= 0
        && seg.indexOf('if (r.vid && dead.indexOf(r.vid) < 0) dead.push(r.vid);') >= 0;
    }],
    ['预检摊平了广告列表（resolveVideo 是逐条广告的事）', () => SRC.indexOf('const adsAll = [];') >= 0],
    /* 2026-11-28：这句话原来长这样「如果表里 Video ID 这一列本来就不对」。
       现在换成更直白的一版，守的还是同一件事：用户要能想到「可能是表里那列写错了」。 */
    ['报错文案告诉人「可能是表里那列写错了」',
      () => /这一列本来是另一个视频，说明导出时写错了列/.test(SRC)],
    ['不可读时提示保留后台同源恢复证据', () => /Permalink 和后台恢复各自保留来源证据/.test(SRC)],
    ['预检取视频用 adVideoIds，跟建创意的取值规则一致', () => {
      const before = SRC.indexOf('const missV = new Set();');
      const after = SRC.indexOf('const bits = [];');
      if (before < 0 || after < before) return false;
      const seg = SRC.slice(before, after);
      return seg.indexOf('const vids = adVideoIds(ad);') >= 0
        && seg.indexOf('(l && l.videoId) || ad.videoId') < 0;
    }],
  ];
  for (const [name, fn] of guards10) {
    let r = false;
    try { r = !!fn(); } catch (e) { r = false; }
    ok('守护：' + name, r === true, '源码里没找到');
  }
}

/* ---------- [9f] 加速投放（pacing_type）发在哪个层级 ---------- */
console.log('\n[9f] 加速投放');
{
  const guardsAcc = [
    ['CBO 时发在系列上', () => SRC.indexOf("cBody.pacing_type = j(['no_pacing']);") >= 0],
    ['系列上只允许竞价上限', () => SRC.indexOf("if (cbo && /BID_CAP$/.test(String(camp.bidStrategy || '')) && accelAll) {") >= 0],
    ['系列级要求全系列都加速', () => SRC.indexOf('const accelAll = (camp.adsets || []).length > 0') >= 0],
    ['ABO 时发在广告组上', () => {
      const i = SRC.indexOf('} else if (/BID_CAP$/.test(strat)) {');
      if (i < 0) return false;
      return SRC.slice(i, i + 200).indexOf("sBody.pacing_type = j(['no_pacing']);") >= 0;
    }],
    ['CBO 分支里不再往组上发', () => {
      const i = SRC.indexOf('if (set.accelerated) {');
      if (i < 0) return false;
      const seg = SRC.slice(i, i + 2000);
      const b = seg.indexOf('if (cbo) {');
      const e = seg.indexOf('} else if (/BID_CAP$/.test(strat)) {');
      if (b < 0 || e < b) return false;
      return seg.slice(b, e).indexOf('sBody.pacing_type') < 0;
    }],
    ['策略不是竞价上限要说话', () => SRC.indexOf('Meta 只允许「竞价上限」配加速投放') >= 0],
    ['同系列只有部分组加速要说话', () => SRC.indexOf('而加速是**系列级**的开关') >= 0],
    ['把 1885616 那条实测写进注释', () => SRC.indexOf('1885616') >= 0],
  ];
  for (const [name, fn] of guardsAcc) {
    let r = false;
    try { r = !!fn(); } catch (e) { r = false; }
    ok('守护：' + name, r === true, '源码里没找到');
  }
}

/* ---------- 汇总 ---------- */

console.log('');
reported = true;
/* ---------- [9g] 三层状态（系列 / 广告组 / 广告）按表复原 ---------- */
console.log('\n[9gi] 状态三层');
{
  /* 以前系列写死 PAUSED、组和广告一起看面板开关。用户表里三列都写着真实状态
     （Campaign Status / Ad Set Run Status / Ad Status），一律改写等于没复原原表。 */
  const seg = sliceFn('function statusOf(');
  ok('[9gi] 能切出 statusOf', seg.length > 60, String(seg.length));
  const statusOf = new Function('return (' + seg + ')')();

  ok('[9gi] 表里写 ACTIVE 就按 ACTIVE', statusOf('ACTIVE', 'PAUSED', 'PAUSED') === 'ACTIVE');
  ok('[9gi] 表里写 PAUSED 就按 PAUSED', statusOf('PAUSED', 'ACTIVE', 'ACTIVE') === 'PAUSED');
  ok('[9gi] 表里没写就用面板给的', statusOf('', 'PAUSED', 'ACTIVE') === 'PAUSED');
  ok('[9gi] 面板也没有就用兜底', statusOf('', '', 'PAUSED') === 'PAUSED');
  ok('[9gi] 表里写了认不出的值不算数', statusOf('ARCHIVED', 'PAUSED', 'ACTIVE') === 'PAUSED');
  ok('[9gi] undefined 不炸', statusOf(undefined, undefined, 'ACTIVE') === 'ACTIVE');

  /* 三处都真的走它。漏一处就是「系列按表、广告组不按表」这种半复原。 */
  ok('[9gi] 系列 cBody 走 statusOf', /status: statusOf\(camp\.status, '', 'PAUSED'\)/.test(SRC));
  ok('[9gi] 组 childStatus 走 statusOf',
    /const childStatus = statusOf\(set\.status, opts\.liveChildren === false \? 'PAUSED' : '', 'ACTIVE'\);/.test(SRC));
  ok('[9gi] 广告 adBody 走 statusOf 且以组的状态兜底',
    /status: statusOf\(ad\.status, '', childStatus\)/.test(SRC));
  ok('[9gi] 系列不再写死 PAUSED', !/objective: camp\.objective \|\| 'OUTCOME_SALES',\s*status: 'PAUSED'/.test(SRC));
}

/* ---------- [9g] 素材增强（degrees_of_freedom_spec）跟随表 ---------- */
console.log('\n[9g] 素材增强');
{
  const seg = (function () {
    const b = SRC.indexOf('  function withEnhance(body, ad) {');
    const e = SRC.indexOf('  function creativeBodies(set, ad, pageId, igId) {', b);
    if (b < 0 || e < b) return '';
    return SRC.slice(b, e);
  })();
  ok('[9g] 能切出 withEnhance', seg.length > 100, String(seg.length));
  let withEnhance = null;
  try {
    withEnhance = new Function('j', seg + '\n return withEnhance;')(function (o) { return JSON.stringify(o); });
  } catch (e) { withEnhance = null; }
  ok('[9g] withEnhance 可执行', typeof withEnhance === 'function');

  const ON = 'OPT_IN', OFF = 'OPT_OUT';
  const run = (enhance) => { const body = { name: 'x' }; withEnhance(body, { enhance: enhance }); return body; };
  const specOf = (body) => {
    if (!body || !body.degrees_of_freedom_spec) return null;
    try { return (JSON.parse(body.degrees_of_freedom_spec).creative_features_spec) || null; } catch (e) { return null; }
  };

  const sYes = specOf(run(true));
  ok('[9g] Yes → 发了 degrees_of_freedom_spec', !!sYes);
  ok('[9g] Yes → 十二项全 OPT_IN', !!sYes && Object.keys(sYes).length === 12
    && Object.keys(sYes).every((k) => sYes[k].enroll_status === ON),
    sYes ? JSON.stringify(sYes).slice(0, 200) : 'null');

  /* 2026-11-29 用户改口径（原话「我要默认开启进阶那3项」，截图 sha256:5fb7d7b0…）：
       界面上「进阶赋能型素材增强」那 3 项（视频润色 / 文案改进 / 为广告布局添加详情）
       **恒开**，不看「Optimized Ad Creative」；「必要的增强功能」那组 2026-11-29 也改成恒开。
     视频润色在接口上是两个 key（video_auto_crop 正片 + video_uncrop 补边），
     所以 4 + 8 = 12 个 key 全部恒 OPT_IN。 */
  /* 关键：界面「为广告布局添加详情」= ads_with_benefits，不是 show_destination_blurbs。
     2026-11-29 从原生界面 React fiber 上读到 pluginKey：
       视频润色 videoAutoCrop / 文案改进 textOptimization / 为广告布局添加详情 aPlusCAdsWithBenefits。
     之前按 show_destination_blurbs 写，回读 OPT_IN 但界面仍「已关闭」（2/3）。 */
  const ADV = ['video_auto_crop', 'video_uncrop', 'text_optimizations', 'ads_with_benefits'];
  const REST = ['add_text_overlay', 'music_generation', 'image_animation', 'inline_comment',
    'enhance_cta', 'image_brightness_and_contrast', 'video_filtering', 'show_destination_blurbs'];

  const sNo = specOf(run(false));
  ok('[9g] No → 十二项仍然全 OPT_IN（表里写 No 不再关掉必要增强）',
    !!sNo && REST.every((k) => sNo[k] && sNo[k].enroll_status === ON)
    && ADV.every((k) => sNo[k] && sNo[k].enroll_status === ON),
    sNo ? JSON.stringify(sNo).slice(0, 240) : 'null');

  /* 这一列没表态时也照发到底：用户要的是「默认全开」，跟表里写不写没关系。 */
  const sNull = specOf(run(null));
  ok('[9g] 没这一列 → 十二项也全 OPT_IN',
    !!sNull && ADV.every((k) => sNull[k] && sNull[k].enroll_status === ON)
    && REST.every((k) => sNull[k] && sNull[k].enroll_status === ON),
    sNull ? JSON.stringify(sNull).slice(0, 240) : 'null');
  const sUndef = specOf(run(undefined));
  ok('[9g] undefined 同样十二项全 OPT_IN',
    !!sUndef && ADV.every((k) => sUndef[k] && sUndef[k].enroll_status === ON)
    && REST.every((k) => sUndef[k] && sUndef[k].enroll_status === ON),
    sUndef ? JSON.stringify(sUndef).slice(0, 240) : 'null');
  ok('[9g] 四种入参发出去的键数都正好 12（不许夹带别的）',
    Object.keys(sYes || {}).length === 12 && Object.keys(sNo || {}).length === 12
    && Object.keys(sNull || {}).length === 12 && Object.keys(sUndef || {}).length === 12);

  const guardsEnh = [
    ['两个总开关都不许用（一个已废弃、一个不生效）', () =>
      SRC.indexOf("'standard_enhancements'") < 0],
    ['把「请选择设置单个功能」写进注释', () => SRC.indexOf('3858504') >= 0],
    ['说明 STANDARD_ENHANCEMENTS_CATALOG 不生效', () => SRC.indexOf('STANDARD_ENHANCEMENTS_CATALOG') >= 0],
    /* 教训：这些名字不能从官方文档推。第一版按官方定义把 add_text_overlay 判成
       「目录商品叠加层」、image_animation 判成「静态图转动画」，于是排除了它们；
       实际上界面那两项就叫「叠加文字」「添加动画」，发上去就亮了。
       唯一可靠的来源是「网页端亲手建的广告」+「界面逐项对照」。 */
    /* 下面十个名字全部在 act_900000000000005 的三条对照广告上、
       由用户看 Ads Manager 界面逐项确认过（2026-11-27）：
       图片广告 3/6+3/3、视频广告 3/3+3/3。 */
    ['界面上验收过的十个 key 都在', () => ['add_text_overlay', 'video_auto_crop',
      'video_uncrop', 'music_generation', 'text_optimizations', 'ads_with_benefits',
      'image_animation', 'inline_comment', 'enhance_cta', 'image_brightness_and_contrast',
      'video_filtering']
      .every((k) => SRC.indexOf("'" + k + "'") >= 0)],
    /* 2026-11-29 真机：写 show_destination_blurbs:OPT_IN 回读也是 OPT_IN，
       但原生界面仍显示「已关闭」（进阶赋能 2/3）。它管的是别的展示位，
       不是「为广告布局添加详情」。所以这个名字不许再出现在开启清单里。 */
    ['不为「为广告布局添加详情」写 show_destination_blurbs（界面不读它）', () => {
      const at = SRC.indexOf('const ADVANCED_KEYS = [');
      const seg = at < 0 ? '' : SRC.slice(at, at + 400);
      return seg.indexOf('show_destination_blurbs') < 0
        && seg.indexOf("'ads_with_benefits'") >= 0;
    }],
    ['profile_card 不许用（界面不读它）', () =>
      SRC.indexOf("'profile_card'") < 0],
    ['advantage_plus_creative 不许当总开关塞进清单', () =>
      SRC.indexOf("'advantage_plus_creative',") < 0],
    /* 这条以前断言「ad.enhance !== true && ad.enhance !== false 就整段 return」，
       那句话正是 3 项全关的原因（表里全写 No → 什么都不发 → Meta 默认关）。
       现在改成盯新语义：进阶那组恒 OPT_IN，且入口守卫不许再按三态早退。 */
    ['进阶那组写死 OPT_IN，不看表', () =>
      /const ADVANCED_KEYS = \[[\s\S]*?\];[\s\S]{0,200}?spec\[k\] = \{ enroll_status: 'OPT_IN' \};/.test(SRC)],
    ['入口守卫只剩 !body（不许再按 ad.enhance 三态早退）', () => {
      const at = SRC.indexOf('function withEnhance(body, ad) {');
      const head = at < 0 ? '' : SRC.slice(at, at + 400);
      return head.indexOf('if (!body) return body;') >= 0
        && head.indexOf('ad.enhance !== true') < 0;
    }],
    ['没有恒定开启那一组以外的偷懒写法（表里写了就必须逐项照办）', () =>
      SRC.indexOf('const ALWAYS_ON = [') < 0 && SRC.indexOf('const tableKeys = [') < 0],
    ['creativeBodies 真的套上了', () =>
      SRC.indexOf('list.forEach(function (x) { if (x && x.body) withEnhance(x.body, ad); });') >= 0],
    ['内联那条也走同一份 body', () =>
      SRC.indexOf('inlineCreative = (part.body && part.body.asset_feed_spec) ? part.body : null;') >= 0],
    /* bodiesFor 是 creativeBodies 拆出来的一半：只认素材形态、不认增强。
       拆开是为了让「素材」和「增强」两件事各自能单测。 */
    ['素材本体拆在 bodiesFor 里', () =>
      SRC.indexOf('function bodiesFor(set, ad, pageId, igId) {') >= 0
      && SRC.indexOf('const list = bodiesFor(set, ad, pageId, igId);') >= 0],
  ];
  for (const [name, fn] of guardsEnh) {
    let r = false;
    try { r = !!fn(); } catch (e) { r = false; }
    ok('[9g] ' + name, r);
  }
}

/* ---------- [9h] 建完回读验货 ----------
   POST 200 只说明 Meta 收下了，不代表能跑。2026-11-27 用户在 Ads Manager 里抓到
   45 条「全部成功」实际全是 WITH_ISSUES + 2013004（未投放）。
   这一段就是把那一眼补上：建完必须自己回读，带硬错的如实报，并且不许算「按计划完成」。 */
{
  const VF_SRC = sliceFn('async function verifyBuiltAds(');

  function bootVerify(rowsByChunk, throwOn) {
    const calls = [];
    let n = 0;
    const api = function (p, o) {
      calls.push({ p: p, qs: (o || {}).qs || {}, act: (o || {}).act, runId: (o || {}).runId });
      if (throwOn && throwOn(n)) { n++; return Promise.reject(throwOn(n - 1)); }
      const rows = rowsByChunk[n++] || [];
      return Promise.resolve({ data: rows });
    };
    const fn = new Function('api', 'j', 'errText', VF_SRC + '\n return verifyBuiltAds;')(
      api,
      (v) => JSON.stringify(v),
      (e) => String((e && e.message) || e || ''),
    );
    return { fn: fn, calls: calls };
  }

  const mkAds = (k) => Array.from({ length: k }, (_, i) => ({ id: String(1000 + i), name: '广告' + i, ok: true }));

  /* 一条都没建成的系列不该发回读请求：省一趟，也别把 verify 写成 0/0 的空壳。 */
  {
    const b = bootVerify([[]]);
    const out = { ads: [] };
    await b.fn('123', out, 'r1');
    ok('[9h] 一条没建成时不发回读请求', b.calls.length === 0, '实际 ' + b.calls.length + ' 次');
    ok('[9h] 一条没建成时不写 verify', out.verify === undefined);
  }

  /* 全部正常：verify 记下查了多少，bad=0，不许多嘴加警告。 */
  {
    const ads = mkAds(3);
    const b = bootVerify([ads.map((a) => ({ id: a.id, effective_status: 'ACTIVE', issues_info: [] }))]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] 全部正常：bad=0', out.verify.bad, 0);
    eq('[9h] 全部正常：记下查了 3 条', out.verify.checked, 3);
    eq('[9h] 全部正常：不加警告', out.warnings.length, 0);
    eq('[9h] 请求带上 act 上下文', b.calls[0].act, '123');
    /* filtering 必须是 IN + id + 数组，写错了 Meta 直接 100/33 */
    const f = JSON.parse(b.calls[0].qs.filtering);
    eq('[9h] filtering 是 id IN 数组', [f[0].field, f[0].operator, f[0].value.length], ['id', 'IN', 3]);
    ok('[9h] 回读要 fields=effective_status,issues_info',
      String(b.calls[0].qs.fields).indexOf('issues_info') >= 0
      && String(b.calls[0].qs.fields).indexOf('effective_status') >= 0);
  }

  /* 带硬错的那一条必须被点出来，而且要说清「建出来了但跑不了」和下一步。 */
  {
    const ads = mkAds(4);
    const rows = ads.map((a, i) => (i === 2
      ? { id: a.id, effective_status: 'WITH_ISSUES', issues_info: [{ error_code: 2013004, error_summary: '广告创意中的视频无效', error_type: 'HARD_ERROR' }] }
      : { id: a.id, effective_status: 'ACTIVE', issues_info: [] }));
    const b = bootVerify([rows]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] 硬错算进 bad', out.verify.bad, 1);
    eq('[9h] 硬错按错误码归并', out.verify.codes['2013004'], 1);
    eq('[9h] 硬错留一条明细（带名字）', out.verify.items[0].name, '广告2');
    eq('[9h] 明细记 hard 标记', out.verify.items[0].hard, true);
    const w = out.warnings.join('\n');
    ok('[9h] 警告说清「回读发现」', w.indexOf('回读发现') >= 0);
    ok('[9h] 警告点明 2013004 是视频不是封面', w.indexOf('视频本体访问不到') >= 0);
    ok('[9h] 警告说不会自动开启', w.indexOf('不会自动开启') >= 0);
    ok('[9h] 警告给出补 Permalink 的出路', w.indexOf('Permalink') >= 0);
  }

  /* 55 条要切成 50 + 5 两趟：Meta 那边 filtering IN 的上限就在 50 附近，
     一次塞 200 个 id 会 100/33，回读整段就白跑了。 */
  {
    const ads = mkAds(55);
    const flat = ads.map((a) => ({ id: a.id, effective_status: 'ACTIVE', issues_info: [] }));
    const b = bootVerify([flat.slice(0, 50), flat.slice(50)]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] 55 条分两趟', b.calls.length, 2);
    eq('[9h] 第一趟 50 个', JSON.parse(b.calls[0].qs.filtering)[0].value.length, 50);
    eq('[9h] 第二趟 5 个', JSON.parse(b.calls[1].qs.filtering)[0].value.length, 5);
    eq('[9h] 两趟合计 55', out.verify.checked, 55);
  }

  /* 回读本身失败：广告是建出来的，只是没看到。
     不许抛（那会把整轮判成失败），也不许写成「全部正常」——要留一句「没验过」。 */
  {
    const ads = mkAds(2);
    const b = bootVerify([[]], (n) => new Error('boom'));
    const out = { ads: ads, warnings: [] };
    let threw = null;
    try { await b.fn('123', out, 'r1'); } catch (e) { threw = e; }
    ok('[9h] 回读失败不抛', !threw, threw ? '抛了：' + threw.message : '');
    ok('[9h] 回读失败留一句「没验过」', /没验过/.test(String(out.verify.note || '')));
    eq('[9h] 回读失败不硬说建成的有问题', out.verify.bad, 0);
  }

  /* DISAPPROVED 也要算：那是审核拒了，比 WITH_ISSUES 更明确。 */
  {
    const ads = mkAds(1);
    const b = bootVerify([[{ id: ads[0].id, effective_status: 'DISAPPROVED', issues_info: [{ error_code: 2490468, error_summary: '广告被拒' }] }]]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] DISAPPROVED 也算', out.verify.bad, 1);
  }

  /* 只查建成的：失败的那几条没有 id，塞进 filtering 会变成空串。 */
  {
    const out = { ads: [{ id: '2001', name: 'ok', ok: true }, { name: 'fail', ok: false }], warnings: [] };
    const b = bootVerify([[{ id: '2001', effective_status: 'ACTIVE', issues_info: [] }]]);
    await b.fn('123', out, 'r1');
    eq('[9h] 只回读建成的那几条', JSON.parse(b.calls[0].qs.filtering)[0].value, ['2001']);
  }

  /* 回读没验全（漏回 / 某批请求挂了）与「验过没问题」是两件事。
     codex 2026-11-27 审查第 4 条：原来的 catch 把累计结果整个换成
     `{checked:0, bad:0}`，于是「第一批已发现 1 条硬错、第二批请求失败」会变成
     「零问题」；而且从不核对返回的 id 是否覆盖了请求的 id，
     漏回一条也照样 complete=true。下面四条把这个洞钉住。 */
  {
    /* 第一批 50 条里有 1 条硬错，第二批直接失败 */
    const ads = mkAds(51);
    const first = ads.slice(0, 50).map((a, i) => ({
      id: a.id,
      effective_status: i === 0 ? 'WITH_ISSUES' : 'ACTIVE',
      issues_info: i === 0 ? [{ error_code: 2013004, error_type: 'HARD_ERROR', error_summary: '广告创意中的视频无效' }] : [],
    }));
    const b = bootVerify([first], (n) => (n === 1 ? new Error('fixture second batch failed') : null));
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] 第二批失败不抹掉第一批的硬错', out.verify.bad, 1);
    eq('[9h] 第二批失败也保留已验条数', out.verify.checked, 50);
    ok('[9h] 漏 1 条记 partial + missing=1', out.verify.partial === true && out.verify.missing === 1);
    ok('[9h] 有漏就不算按计划完成', /!\(out\.verify && out\.verify\.partial\)/.test(SRC));
    ok('[9h] 漏回要单独说一句',
      (out.warnings || []).some((w) => w.indexOf('有 1 条没验到') >= 0));
  }

  /* 少回一条、回重复行、回无关行 —— 都不能拿别的行抵掉漏回的那条 */
  {
    const ads = mkAds(3);
    const b = bootVerify([[{ id: ads[0].id, effective_status: 'ACTIVE', issues_info: [] }]]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] 少回两条如实记 missing', out.verify.missing, 2);
    ok('[9h] 少回也算 partial', out.verify.partial === true);
  }
  {
    const ads = mkAds(3);
    const rows = [{ id: ads[0].id }, { id: ads[0].id }, { id: 'foreign' }];
    const b = bootVerify([rows]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    eq('[9h] 重复行只算一次', out.verify.checked, 1);
    eq('[9h] 无关行不算验过', out.verify.missing, 2);
  }

  /* 全部验到：不许乱标 partial（把正常当异常，用户会以为每次都有问题） */
  {
    const ads = mkAds(3);
    const flat = ads.map((a) => ({ id: a.id, effective_status: 'ACTIVE', issues_info: [] }));
    const b = bootVerify([flat]);
    const out = { ads: ads, warnings: [] };
    await b.fn('123', out, 'r1');
    ok('[9h] 全验到时没有 partial、没有 missing',
      !out.verify.partial && out.verify.missing === undefined);
  }

  /* 源码守护：收尾那两行必须真的接上 verify，否则 verifyBuiltAds 就是个摆设。 */
  ok('[9h] 收尾真的调了 verifyBuiltAds',
    SRC.indexOf('await verifyBuiltAds(act, out, opts.runId);') >= 0);
  ok('[9h] 有硬错就不算按计划完成',
    /out\.complete = allBuilt && !out\.degraded && !\(out\.verify && out\.verify\.bad > 0\)/.test(SRC));
  /* codex 第 4 条：回读有漏（partial）也不能算按计划完成 —— 没验过和验过没问题不是一回事。 */
  ok('[9h] 回读有漏（partial）也不算按计划完成',
    /out\.complete = allBuilt[\s\S]{0,160}?!\(out\.verify && out\.verify\.partial\)/.test(SRC));
}

if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n' + '运行期小件 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 运行期小件全部通过（' + pass + ' 项）');
