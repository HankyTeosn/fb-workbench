/* 2.5.124 · 06 rebuildCampaign 里的 createCreative：创意降级链与超时认领
   跑：node tools/verify-m06-creative.mjs */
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

/* createCreative 引用的 opts 是 rebuildCampaign 的形参（闭包里的那一个），
   切出来单独跑就得补上同名变量，否则重取封面那句会 ReferenceError。
   第二轮重建基准 body 还要用 withHashCovers，一并切进来（它依赖 specOf/mapCreative/thumbHashFor）。 */
const BODY = 'var act = \'1\';\n'
  + 'var runStartMs = 1700000000000;\n'
  + 'var opts = { runId: undefined };\n'
  + sliceFn('function thumbHashFor(')
  + '\n'
  + sliceFn('function specOf(')
  + '\n'
  + sliceFn('function mapCreative(')
  + '\n'
  + sliceFn('function withHashCovers(')
  + '\n'
  + sliceFn('async function createCreative(')
  + '\n; return createCreative;';

const NOW = 1700000000000;

function boot(opts) {
  const o = opts || {};
  const calls = {
    createNode: [], findRecent: [], checkpoint: 0, blocked: [], errText: [],
  };
  const out = o.out || { nodes: {}, errors: [] };
  const nodes = out.nodes;
  const claimed = new Set(o.claimed || []);

  const createNode = async (key, p, body, field) => {
    calls.createNode.push({ key, path: p, body, field });
    if (o.createNode) return o.createNode(key, p, body, field, calls);
    return 'cr1';
  };
  const findRecentByName = async (p, name, cl, ev) => {
    calls.findRecent.push({ path: p, name, claimed: cl, ev });
    if (o.findRecent) return o.findRecent(p, name, cl, ev, calls);
    return '';
  };
  const checkpoint = async () => { calls.checkpoint++; };
  const isAccountBlocked = (e) => (o.blocked ? o.blocked(e) : false);
  const blockedError = (e) => {
    calls.blocked.push(e);
    const b = new Error('账户被临时封锁：' + ((e && e.message) || e));
    b.code = 'ACCOUNT_BLOCKED';
    return b;
  };
  const errText = (e) => { calls.errText.push(e); return String((e && e.message) || e); };
  const j = (v) => (v === undefined ? undefined : JSON.stringify(v));

  const attempts = o.attempts || ((body) => [{ label: '原样', body: JSON.parse(JSON.stringify(body)) }]);
  const creativeAttempts = (body, ad, pageId, langs, igId) => attempts(body, ad, pageId, langs, igId);

  /* 封面这一环的四个依赖：createCreative 现在会判 1443226、清封面缓存、重取封面。
     默认桩做成「没有封面信息、重取也不变」，这样既有断言照旧，
     想测封面分支的用例再用 opts 覆盖。 */
  /* 2.7.30：表里那个 IG 号挂不上时，createCreative 要直接跳到「去掉 Instagram 绑定」那一档。
     默认桩回 false（当成没这回事），要测这一支的用例用 opts.igBad 覆盖。 */
  const isBadInstagram = (e) => (o.igBad ? o.igBad(e) : false);
  /* 1815202「号合法但跟这条广告的主页配不上」是另一个判据，走同一档降级。
     默认桩回 false，要测这一支的用例用 opts.igMismatch 覆盖。 */
  const igPageMismatch = (e) => (o.igMismatch ? o.igMismatch(e) : false);
  const isCoverMissing = (e) => (o.coverMissing ? o.coverMissing(e) : false);
  const thumbErrorFor = (ad, vid) => ((ad && ad.thumbErrors && ad.thumbErrors[String(vid)]) || '');
  const prepareVideoThumbnails = async (ad) => {
    calls.prepare = (calls.prepare || 0) + 1;
    if (o.prepare) return o.prepare(ad, calls);
    return undefined;
  };
  const clearThumbCache = (ad) => {
    calls.clearThumb = (calls.clearThumb || 0) + 1;
    if (o.clearThumb) return o.clearThumb(ad, calls);
    /* 真实现是 delete ad.thumbHashes[vid]：清掉键、留下对象。
       桩一开始顺手把整个对象删了，导致紧接着的 prepare 桩无处可写，
       反而让「第二轮拿到新 hash」这条断言永远失败——这是桩的错，不是代码的错。 */
    if (ad && ad.thumbHashes) Object.keys(ad.thumbHashes).forEach((k) => { delete ad.thumbHashes[k]; });
    return undefined;
  };

  let factory;
  try {
    factory = new Function(
      'out', 'nodes', 'claimed', 'createNode', 'findRecentByName', 'checkpoint',
      'isAccountBlocked', 'blockedError', 'errText', 'j', 'creativeAttempts',
      'isCoverMissing', 'isBadInstagram', 'igPageMismatch', 'thumbErrorFor', 'prepareVideoThumbnails', 'clearThumbCache', BODY
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  const fn = factory(out, nodes, claimed, createNode, findRecentByName, checkpoint,
    isAccountBlocked, blockedError, errText, j, creativeAttempts,
    isCoverMissing, isBadInstagram, igPageMismatch, thumbErrorFor, prepareVideoThumbnails, clearThumbCache);

  return { fn, out, nodes, claimed, calls };
}

const PART = () => ({ body: { name: '创意甲', object_story_spec: '{"link_data":{"message":"hi"}}' }, ad: {}, langs: ['en'] });

/* ---------- [1] 第一档就成功 ---------- */
console.log('[1] 第一档就成功：不算降级');
{
  const b = boot();
  const r = await b.fn('cr', PART(), 'p1', '', undefined);
  check('[1] 返回 id', r.id, 'cr1');
  check('[1] 不是降级', r.degraded, false);
  check('[1] 没有说明', r.note, '');
  check('[1] 只建了一次', b.calls.createNode.length, 1);
  check('[1] 建的是 adcreatives', b.calls.createNode[0].path, 'act_1/adcreatives');
  check('[1] 存档字段是 creativeId', b.calls.createNode[0].field, 'creativeId');
  check('[1] 认领集合里加上了它', Array.from(b.claimed).join(','), 'cr1');
}

/* ---------- [2] 降级档 ---------- */
console.log('[2] 走降级档：标 degraded 并说清降到哪一档');
{
  let n = 0;
  const b = boot({
    attempts: () => [{ label: '原样', body: { name: '创意甲' } }, { label: '去掉缩略图', body: { name: '创意甲' } }],
    createNode: () => {
      n++;
      if (n === 1) { const e = new Error('缩略图无效'); e.code = 'API_ERROR'; throw e; }
      return 'cr2';
    },
  });
  const r = await b.fn('cr', PART(), 'p1', '', undefined);
  check('[2] 拿到第二档的 id', r.id, 'cr2');
  check('[2] 标成降级', r.degraded, true);
  has('[2] 说清是第几档、前几次被拒', r.note, '创意按「去掉缩略图」建成功（前 1 次被拒）');
  check('[2] 建了两次', b.calls.createNode.length, 2);
}

/* ---------- [2b] 坏 IG 号：直接跳到「去掉 Instagram 绑定」那一档 ----------
   2026-11-28 B555-3 实测：表里写 17841432781286864，这个户 /instagram_accounts 是空的，
   带它建创意回 (#100) Param instagram_actor_id must be a valid Instagram account id（没有 subcode）。
   同一个坏号会让后面每一档同样被拒，所以中间那些「删副标题」的档位不该白打出去。 */
console.log('[2b] 坏 IG 号直接跳到「去掉 Instagram 绑定」');
{
  const seen = [];
  const b = boot({
    attempts: () => [
      { label: '原样', body: { name: '甲' } },
      { label: '删副标题', body: { name: '甲' } },
      { label: '只留正文', body: { name: '甲' } },
      { label: '去掉 Instagram 绑定', body: { name: '甲' } },
      { label: '全删', body: { name: '甲' } },
    ],
    igBad: (e) => /valid Instagram account id/.test(String((e && e.message) || '')),
    createNode: (k, p, body, f, calls) => {
      seen.push(calls.createNode.length);
      if (calls.createNode.length <= 1) {
        const e = new Error('(#100) Param instagram_actor_id must be a valid Instagram account id');
        e.code = 'API_ERROR';
        throw e;
      }
      return 'cr-fixed';
    },
  });
  const r = await b.fn('cr', PART(), 'p1', 'ig9', undefined);
  check('[2b] 拿到「去掉 IG」那一档的 id', r.id, 'cr-fixed');
  check('[2b] 只打了两趟（原样 + 去掉 IG），没白撞中间两档', b.calls.createNode.length, 2);
  has('[2b] 说明里写清降到了哪一档', r.note, '去掉 Instagram 绑定');
  /* 2026-11-29 改口径：IG 降级单记 igDropped，不算 degraded。
     理由：它不动文案/标题/语言位/受众，只少一个展示身份；并进 degraded 会让
     「60 条全建成」的系列显示「3/4 · 收尾 75%」，用户看不出哪条没成。 */
  check('[2b] 不算 degraded（IG 降级不拦系列完成）', r.degraded, false);
  check('[2b] 单记成 igDropped', r.igDropped, true);
}
/* 已经是最后一档、后面没有「去掉 IG」时不能死循环 */
{
  const b = boot({
    attempts: () => [
      { label: '原样', body: { name: '甲' } },
      { label: '删副标题', body: { name: '甲' } },
    ],
    igBad: () => true,
    createNode: () => {
      const e = new Error('(#100) Param instagram_actor_id must be a valid Instagram account id');
      e.code = 'API_ERROR';
      throw e;
    },
  });
  let threw = '';
  try { await b.fn('cr', PART(), 'p1', 'ig9', undefined); } catch (e) { threw = String((e && e.message) || e); }
  has('[2b] 没有那一档时照旧抛错（不死循环）', threw, 'valid Instagram account id');
  check('[2b] 两档都打过了才放弃', b.calls.createNode.length, 2);
}

/* ---------- [3] 多语言失败就如实报，不许退成单语言 ----------
   2026-11-28 用户定：多语言导入必须是多语言，退回单语言等于把表里的 N 个语言位
   悄悄砍成 1 个，建出来的已经是另一条广告。所以这一档从降级链里彻底删掉了，
   这里改成守门人：多语言三档全被拒时，抛的就是最后一个错，note 里不许出现
   「原本 N 个语言位 / 只按第一个语种」这种「降级成功」的说法。 */
console.log('[3] 多语言失败不许退成单语言');
{
  const b = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }, { label: '去掉副标题', body: { name: 'X' } }],
    createNode: () => { const e = new Error('语言位不支持'); e.code = 'API_ERROR'; throw e; },
  });
  const part = PART();
  part.langs = ['en', 'ja', 'de'];
  let err = null;
  try { await b.fn('cr', part, 'p1', '', undefined); } catch (e) { err = e; }
  has('[3] 抛的是最后一个错（没有兜底档接住）', err && err.message, '语言位不支持');
  check('[3] 两档都试过了才放弃', b.calls.createNode.length, 2);
  /* 不能拿 b.lastNote 断言：boot() 根本不返回 note（note 只在成功路径上写进 out.errors），
     那样写永远是 undefined → 永远真，是假绿。改成直接守源码：
     那个专门算「丢了几个语言位」的 lostLangs 必须已经不存在。 */
  ok('[3] 源码里已经没有 lostLangs（那个变量只为「退回单语言」的文案服务）', SRC.indexOf('lostLangs') < 0);
}

/* ---------- [4] 全部被拒 ---------- */
console.log('[4] 所有档都被拒');
{
  const b = boot({
    attempts: () => [
      { label: '原样', body: { name: 'X' } },
      { label: '去掉缩略图', body: { name: 'X' } },
    ],
    createNode: () => { const e = new Error('页面不支持'); e.code = 'API_ERROR'; throw e; },
  });
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
  ok('[4] 抛错了', !!err, '没抛');
  check('[4] 错误码是 API_ERROR', err && err.code, 'API_ERROR');
  has('[4] 说起试了几种写法', err && err.message, '创意试了 2 种写法都被拒');
  has('[4] 列出第一档的原因', err && err.message, '原样：页面不支持');
  has('[4] 列出第二档的原因', err && err.message, '去掉缩略图：页面不支持');
  check('[4] 两种写法都试过', b.calls.createNode.length, 2);
}

/* ---------- [5] 多广告主开关 ---------- */
console.log('[5] 多广告主开关加在创意上');
{
  let n5 = 0;
  const b = boot({
    attempts: () => [{ label: '原样', body: { name: 'X', object_story_spec: '{}' } }],
    createNode: () => {
      n5++;
      if (n5 === 1) { const e = new Error('不收这个字段'); e.code = 'API_ERROR'; throw e; }
      return 'cr5';
    },
  });
  await b.fn('cr', PART(), 'p1', '', true);
  check('[5] 原样一档 + 不带开关一档 = 两次建', b.calls.createNode.length, 2);
  const first = JSON.parse(b.calls.createNode[0].body.contextual_multi_ads || 'null');
  check('[5] 第一档带 OPT_IN', first && first.enroll_status, 'OPT_IN');
  check('[5] 第一档的名字还在', b.calls.createNode[0].body.name, 'X');
  check('[5] 第二档去掉开关', b.calls.createNode[1].body.contextual_multi_ads, undefined);
  check('[5] 第二档名字还在', b.calls.createNode[1].body.name, 'X');

  const b2 = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }],
  });
  await b2.fn('cr', PART(), 'p1', '', false);
  const off = JSON.parse(b2.calls.createNode[0].body.contextual_multi_ads || 'null');
  check('[5] false 走 OPT_OUT', off && off.enroll_status, 'OPT_OUT');

  const b3 = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }],
  });
  await b3.fn('cr', PART(), 'p1', '', undefined);
  /* 2026-12-02 改口径：没传也当成「关」。
     原来这里是「不是布尔就不加这个字段」，而 Meta 2024-08-19 起不显式传就默认纳入——
     等于面板开关没勾的时候按开着办，开关形同虚设。 */
  const undef = JSON.parse(b3.calls.createNode[0].body.contextual_multi_ads || 'null');
  check('[5] 没传开关也写成 OPT_OUT（不说话等于默认开，不能留空）',
    undef && undef.enroll_status, 'OPT_OUT');
}

/* ---------- [6] 降级档成功时也要说清多广告主状态 ---------- */
console.log('[6] 降级档的 label 带多广告主状态');
{
  let n = 0;
  const b = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }, { label: '去掉缩略图', body: { name: 'X' } }],
    createNode: () => {
      n++;
      if (n === 1) { const e = new Error('不下这个字段'); e.code = 'API_ERROR'; throw e; }
      return 'cr6';
    },
  });
  const r = await b.fn('cr', PART(), 'p1', '', true);
  has('[6] note 里带多广告主 OPT_IN', r.note, '多广告主 OPT_IN');
}

/* ---------- [7] 超时后按名字认领 ---------- */
console.log('[7] RESULT_UNKNOWN 之后回头认领');
{
  const b = boot({
    createNode: () => { const e = new Error('创建创意超时'); e.code = 'RESULT_UNKNOWN'; throw e; },
    findRecent: (p, name, cl, ev, calls) => { calls.found = true; return 'cr7'; },
  });
  const r = await b.fn('cr', PART(), 'p1', '', undefined);
  check('[7] 复用认领到的 id', r.id, 'cr7');
  check('[7] 回查用的是 adcreatives', b.calls.findRecent[0].path, 'act_1/adcreatives');
  check('[7] 回查用的名字就是请求体里的', b.calls.findRecent[0].name, '创意甲');
  check('[7] since 是这一轮开始的时刻', b.calls.findRecent[0].ev.since, NOW);
  check('[7] 认领集合里加上了它', Array.from(b.claimed).join(','), 'cr7');
  check('[7] 存档里写了 creativeId', b.nodes.cr && b.nodes.cr.creativeId, 'cr7');
  check('[7] 清掉 unknown', b.nodes.cr && b.nodes.cr.unknown, undefined);
  check('[7] 存了一次档', b.calls.checkpoint, 1);
  has('[7] 说明是复用', r.note, '写入超时后按名字回查命中，已复用创意 cr7');

  const want = b.calls.findRecent[0].ev.want;
  check('[7] want.kind 是 creative', want.kind, 'creative');
  check('[7] want.story 来自请求体', want.story && want.story.link_data && want.story.link_data.message, 'hi');
}

/* ---------- [8] 认领要带内容证据 ---------- */
console.log('[8] 认领请求带的内容证据');
{
  const b = boot({
    createNode: () => { const e = new Error('超时'); e.code = 'RESULT_UNKNOWN'; throw e; },
    findRecent: () => 'cr8',
  });
  const part = PART();
  part.body.object_story_id = 12345;
  part.body.product_set_id = 678;
  await b.fn('cr', part, 'p1', '', true);
  const want = b.calls.findRecent[0].ev.want;
  check('[8] storyId 转成字符串', want.storyId, '12345');
  check('[8] productSetId 转成字符串', want.productSetId, '678');
  check('[8] multi 用用户意图（OPT_IN）', want.multi && want.multi.enroll_status, 'OPT_IN');
}

/* ---------- [9] 关掉的时候不许偷偷退回「不带这个字段」 ---------- */
console.log('[9] 关多广告主时不推「不带开关」那一档');
{
  /* 2026-12-02 改口径：不带这个字段 = Meta 默认纳入（开着），
     所以「我要关」时推这一档等于把用户的关悄悄变成开。
     现在关着时只有一档，账户真不收这个字段就直接报错让人看见。 */
  let n = 0;
  const b = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }],
    createNode: () => {
      n++;
      const e = new Error('不收字段');
      e.code = 'API_ERROR';
      throw e;
    },
  });
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', false); } catch (e) { err = e; }
  check('[9] 关着时只试一档', b.calls.createNode.length, 1);
  check('[9] 这一档带的是 OPT_OUT', JSON.parse(b.calls.createNode[0].body.contextual_multi_ads || 'null').enroll_status, 'OPT_OUT');
  check('[9] 不许冒出第二档「不带开关」', b.calls.createNode[1], undefined);
  check('[9] 收不了就如实抛错，不静默降级', err && err.code, 'API_ERROR');
  has('[9] 错误里说清试了几种写法', err && err.message, '试了 1 种写法');

  /* 开着的时候那一档还在（旧版账户不收这个字段的兜底） */
  let m = 0;
  const b2 = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }],
    createNode: () => {
      m++;
      if (m === 1) { const e = new Error('不收字段'); e.code = 'API_ERROR'; throw e; }
      return 'cr9';
    },
  });
  await b2.fn('cr', PART(), 'p1', '', true);
  check('[9] 开着时还是两档', b2.calls.createNode.length, 2);
  check('[9] 第二档确实去掉了字段', b2.calls.createNode[1].body.contextual_multi_ads, undefined);
}

/* ---------- [10] 歧义：多条同名同内容 ---------- */
console.log('[10] 歧义要说清下一步');
{
  const b = boot({
    createNode: () => { const e = new Error('超时'); e.code = 'RESULT_UNKNOWN'; throw e; },
    findRecent: (p, name, cl, ev) => { ev.ambiguous = 3; return ''; },
  });
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
  check('[10] 抛 RESULT_UNKNOWN', err && err.code, 'RESULT_UNKNOWN');
  has('[10] 说清命中几条', err && err.message, '命中 3 条');
  has('[10] 指到具体动作（Ads Manager）', err && err.message, 'Ads Manager');
  has('[10] 说清之后怎么办', err && err.message, '再点「重建到目标户」续建');
}

/* ---------- [11] 没找到也没歧义：原错抛出去 ---------- */
console.log('[11] 认领不到就把原错抛出去');
{
  const b = boot({
    createNode: () => { const e = new Error('创建创意超时'); e.code = 'RESULT_UNKNOWN'; throw e; },
    findRecent: () => '',
  });
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
  check('[11] 错误码还是 RESULT_UNKNOWN', err && err.code, 'RESULT_UNKNOWN');
  has('[11] 错误消息是原文', err && err.message, '创建创意超时');
}

/* ---------- [12] 账户级封锁：立刻停，不许把 6 档全试一遍 ---------- */
console.log('[12] 账户被临时封锁就立刻停');
{
  const b = boot({
    attempts: () => [
      { label: '原样', body: { name: 'X' } },
      { label: '去掉缩略图', body: { name: 'X' } },
      { label: '去掉副标题', body: { name: 'X' } },
    ],
    createNode: () => { const e = new Error('似乎你过度使用了此功能'); e.code = 'API_ERROR'; throw e; },
    blocked: () => true,
  });
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
  check('[12] 抛的是封锁错误', err && err.code, 'ACCOUNT_BLOCKED');
  has('[12] 说明这不是写法问题', err && err.message, '这不是表里写错，也不是创意格式问题');
  has('[12] 说明继续重试的后果', err && err.message, '继续重试只会让封锁更久');
  check('[12] 只试了一次就停', b.calls.createNode.length, 1);
  check('[12] blockedError 被调用一次', b.calls.blocked.length, 1);
}

/* ---------- [13] 别的错误码直接抛，不重试 ---------- */
console.log('[13] 不是 API_ERROR 的错误直接抛');
{
  const b = boot({
    attempts: () => [{ label: '原样', body: { name: 'X' } }, { label: '去掉缩略图', body: { name: 'X' } }],
    createNode: () => { const e = new Error('存档写不进去'); e.code = 'STORE_ERROR'; throw e; },
  });
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
  check('[13] 原错抛出', err && err.code, 'STORE_ERROR');
  check('[13] 没有试第二档', b.calls.createNode.length, 1);
}

/* ---------- [15] 1443226 缺封面：不盲试降级档，先重取一次封面 ---------- */
console.log('[15] 缺封面（1443226）先重取封面，不盲试删字段的档');
{
  /* 场上真实情况：video_data 里 image_hash / image_url 都没有，Meta 回 1443226。
     此时后面那些「删副标题」「删链接」的档一样缺封面，试它们只是白打请求。
     桩要按真判据来（detail.error_subcode），只认 message 会漏判成「继续试下一档」。 */
  const coverError = () => {
    const e = new Error('请在 object_story_spec 的 video_data 栏位中指定 image_hash 或 image_url');
    e.code = 'API_ERROR';
    e.detail = { error_subcode: 1443226, code: 100 };
    return e;
  };
  let n = 0;
  const seen = [];
  const b = boot({
    attempts: (body) => {
      /* 记下每轮 creativeAttempts 真正拿到的 body：第二轮必须是换过封面的那一份 */
      seen.push(body && body.object_story_spec);
      return [
        { label: '原样', body: { name: 'X', object_story_spec: body && body.object_story_spec } },
        { label: '封面改用目标户图片', body: { name: 'X', object_story_spec: body && body.object_story_spec } },
        { label: '再去掉副标题与显示链接', body: { name: 'X', object_story_spec: body && body.object_story_spec } },
      ];
    },
    coverMissing: (e) => Number(e && e.detail && e.detail.error_subcode) === 1443226,
    /* 重取封面的真实效果：ad.thumbHashes 里换成新 hash */
    prepare: (ad) => { if (ad && ad.thumbHashes) ad.thumbHashes['1001'] = 'NEW'; },
    createNode: () => {
      n++;
      if (n === 1) throw coverError();
      return 'cr15';
    },
  });
  const ad15 = { videoId: '1001', thumbHashes: { 1001: 'OLD' } };
  /* 夹具必须是带 video_data 的视频创意：封面就挂在那个字段上。
     第一轮用旧 hash 发出去被拒；重取把 ad.thumbHashes 换成 NEW 之后，
     第二轮必须先重建基准 body，才可能把 NEW 发出去。 */
  const videoPart = () => ({
    body: {
      name: '视频创意',
      object_story_spec: JSON.stringify({
        page_id: 'p1',
        video_data: { video_id: '1001', image_hash: 'OLD', message: '正文' },
      }),
    },
    ad: ad15,
    langs: ['en'],
  });
  const r = await b.fn('cr', videoPart(), 'p1', '', undefined, ad15);
  check('[15] 重取封面后建成了', r.id, 'cr15');
  check('[15] 第一轮撞上就跳出，只打了 2 次请求', b.calls.createNode.length, 2);
  check('[15] 第一轮发的是旧 hash', JSON.parse(seen[0] || '{}').video_data.image_hash, 'OLD');
  /* 这条是 codex 对抗审计查出的确定性故障：不重建基准 body 的话
     两张请求都是 OLD（submitted=["OLD","OLD"]），重取封面等于白做。 */
  check('[15] 第二轮发的是重取到的 hash', JSON.parse(seen[1] || '{}').video_data.image_hash, 'NEW');
  ok('[15] 第二轮不再带源户的 image_url', JSON.parse(seen[1] || '{}').video_data.image_url === undefined,
    JSON.stringify(JSON.parse(seen[1] || '{}').video_data));
  check('[15] 重取过封面', b.calls.prepare, 1);
  check('[15] 清过封面缓存', b.calls.clearThumb, 1);
  ok('[15] 第二轮的档位标签回到「原样」以便算成功不算降级', r.degraded === false, '实际 ' + r.degraded);
}

/* ---------- [16] 两次都缺封面：报封面本身，不再说「试了 N 种写法」 ---------- */
console.log('[16] 重取也拿不到封面：报封面问题并说清下一步');
{
  const b = boot({
    attempts: () => [
      { label: '原样', body: { name: 'X', object_story_spec: '{}' } },
      { label: '封面改用目标户图片', body: { name: 'X', object_story_spec: '{}' } },
    ],
    coverMissing: (e) => Number((e && e.detail && e.detail.error_subcode)) === 1443226,
    createNode: () => {
      const e = new Error('请在 object_story_spec 的 video_data 栏位中指定 image_hash 或 image_url');
      e.code = 'API_ERROR';
      e.detail = { error_subcode: 1443226 };
      throw e;
    },
  });
  const ad = { videoId: '1001', thumbErrors: { 1001: '视频 1001 没有可用的缩略图' } };
  let err = null;
  try { await b.fn('cr', PART(), 'p1', '', undefined, ad); } catch (e) { err = e; }
  ok('[16] 抛错了', !!err, '没抛');
  check('[16] 还归为 API_ERROR', err && err.code, 'API_ERROR');
  has('[16] 说的是封面', err && err.message, '封面');
  has('[16] 引用取封面的失败原因', err && err.message, '没有可用的缩略图');
  has('[16] 说明视频本体不一定是问题', err && err.message, '1443226 只说封面这个字段空着');
  has('[16] 给出人工兜底（填 Video Thumbnail URL）', err && err.message, 'Video Thumbnail URL');
  ok('[16] 没有再说「试了 N 种写法都被拒」',
    String(err && err.message).indexOf('种写法都被拒') < 0,
    String(err && err.message));
  check('[16] 每轮撞上就跳出，两轮共 2 次请求', b.calls.createNode.length, 2);
  check('[16] 两轮之间重取了一次封面', b.calls.prepare, 1);
  check('[16] 只清过一次封面缓存（第二轮失败直接抛，不再清）', b.calls.clearThumb, 1);
}

/* ---------- [14] 源码守护 ---------- */
console.log('[14] 源码守护');
const guards = [
  ['只要不是「原样」且不是「去掉 IG」就标降级',
    /const degraded = !\/\^原样\/\.test\(t\.label\) && !igDropped;/.test(BODY)],
  ['IG 降级单记 igDropped，不混进 degraded',
    /const igDropped = \/\^去掉 Instagram 绑定\/\.test\(t\.label\);/.test(BODY)],
  /* 2026-11-28 用户定：多语言不许退成单语言。这条守门人保证那一档不会被加回来。 */
  ['降级链里没有「退回单语言」这一档', BODY.indexOf("'退回单语言'") < 0],
  ['降级链不再收 allowLangFallback 参数', BODY.indexOf('allowLangFallback') < 0 || /allowLangFallback 参数在 2026-11-28 去掉了/.test(BODY)],
  ['旧版账户把字段判非法时最后一档去掉它（仅开着的时候）',
    /if \(on\) \{[\s\S]{0,300}?tries\.push\(\{ label: '不带多广告主开关', body: plain \}\);/.test(BODY)],
  ['关着时不推「不带开关」那一档（去掉字段 = Meta 默认开着，正好反了）',
    /if \(on\) \{[\s\S]{0,300}?不带多广告主开关/.test(BODY)
    && /const on = multi === true;/.test(BODY)],
  ['降级档的 multi 用意图而不是请求体', /: \{ enroll_status: multi === true \? 'OPT_IN' : 'OPT_OUT' \}/.test(BODY)],
  ['认领命令带 since 与 want', /const ev = \{ since: runStartMs, want: wantSpec \};/.test(BODY)],
  ['歧义要指到 Ads Manager', BODY.indexOf('Ads Manager') >= 0],
  ['账户封锁立刻停整批', /if \(isAccountBlocked\(e\)\) \{/.test(BODY)],
  ['只有 API_ERROR 才继续试下一档', /if \(e\.code !== 'API_ERROR'\) throw e;/.test(BODY)],
  ['存档字段叫 creativeId', BODY.indexOf("'creativeId'") >= 0],
  /* --- 封面这一环的守护：这几条一破，1443226 就会重新变成「试了 N 种写法都被拒」 --- */
  ['撞上缺封面是 break 而不是 continue（后面每档都一样缺，试下去只是白打请求）',
    /if \(isCoverMissing\(e\)\) \{[\s\S]{0,400}?break;/.test(BODY)
    && !/if \(isCoverMissing\(e\)\) \{[\s\S]{0,400}?continue;/.test(BODY)],
  ['缺封面会清缓存重取一次封面再来一轮',
    /clearThumbCache\([\s\S]{0,80}?\);[\s\S]{0,120}?prepareVideoThumbnails\(/.test(BODY)],
  ['重取过还缺就报封面本身，不再说「试了 N 种写法」',
    BODY.indexOf('封面（image_hash / image_url）没拿到') >= 0],
];
for (const [name, cond] of guards) ok('[14] ' + name, cond);

/* ---------- [17] 降级链本身不再删封面 ---------- */
console.log('[17] 降级链不再删封面字段');
{
  /* 老版本第一档就是「去掉缩略图」，直接把 image_url 删了 —— 那是把 1443226 自己造出来。
     现在任何一档都不许删这几个键。查的是 creativeAttempts 本体，不是 createCreative。 */
  const ATTEMPTS = sliceFn('function creativeAttempts(');
  const bad = ['thumbnail_url', 'image_url', 'picture'];
  const dropped = [];
  let at = 0;
  while ((at = ATTEMPTS.indexOf('dropKeys(', at)) >= 0) {
    const seg = ATTEMPTS.slice(at, at + 240);
    bad.forEach((k) => {
      if (seg.indexOf("'" + k + "'") >= 0 && dropped.indexOf(k) < 0) dropped.push(k);
    });
    at += 9;
  }
  ok('[17] 降级链里没有一档删 thumbnail_url / image_url / picture',
    dropped.length === 0, '还在删：' + dropped.join(', '));
  ok('[17] 有一档专门把封面换成目标户的 hash', ATTEMPTS.indexOf('封面改用目标户图片') >= 0);
  ok('[17] 换封面走 withHashCovers', ATTEMPTS.indexOf('withHashCovers(') >= 0);
  ok('[17] 保留了「去掉 Instagram 绑定」这一档（它跟封面无关，仍可能要救）',
    ATTEMPTS.indexOf('去掉 Instagram 绑定') >= 0);
}

/* ---------- [18] 聚合错误必须带上原始 detail（codex 2026-11-28 第 1 条） ----------
   降级链试完全部档位后抛的是「试了 N 种写法都被拒」这句聚合话。
   外层 videoDenied / needsIgAccount / isBadInstagram / isCoverMissing 全靠
   detail.error_subcode 认原因；这里不带，2013004（视频无效）就会被当成普通失败，
   面板于是显示「跳过 0 条」而不是「N 个视频 Meta 不让用」。
   真机取证：act_900000000000005 的 45 条广告全是 WITH_ISSUES + 2013004。 */
console.log('[18] 聚合错误带上原始 detail');
{
  const mk = (sub, msg) => {
    const e = new Error(msg || ('错误 ' + sub));
    e.code = 'API_ERROR';
    e.detail = { code: 100, error_subcode: sub };
    return e;
  };
  const TWO = () => [
    { label: '原样', body: { name: 'X', object_story_spec: '{}' } },
    { label: '去掉 Instagram 绑定', body: { name: 'X', object_story_spec: '{}' } },
  ];

  /* 18a：两档各错一个子码 —— 挂在聚合错误上的应该是**最后一档**那个（最接近真因） */
  {
    let n = 0;
    const b = boot({
      attempts: TWO,
      createNode: () => { n++; throw mk(n === 1 ? 1443226 : 2013004); },
    });
    let err = null;
    try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
    ok('[18] 全档被拒时抛了错', !!err, '没抛');
    check('[18] 抛的是聚合那句', err && err.code, 'API_ERROR');
    has('[18] 聚合句还在', err && err.message, '种写法都被拒');
    check('[18] 带上最后一档的 detail', err && err.detail && err.detail.error_subcode, 2013004);
    check('[18] detail 里同时留着 code', err && err.detail && err.detail.code, 100);
  }

  /* 18b：最后一档是 API_ERROR 但 detail 缺了（有些错误 Meta 只回一句话、不带结构化字段）——
     要退回到前面那个有 detail 的，不能因为末档是空的整条就丢了。
     这才是「倒着找第一个非空」而不是「取最后一个」的理由。 */
  {
    let n = 0;
    const b = boot({
      attempts: TWO,
      createNode: () => {
        n++;
        if (n === 1) throw mk(2013004);
        const e = new Error('An unknown error occurred');
        e.code = 'API_ERROR';
        throw e;
      },
    });
    let err = null;
    try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
    ok('[18] 18b 抛了错', !!err, '没抛');
    has('[18] 18b 抛的仍是聚合那句', err && err.message, '种写法都被拒');
    check('[18] 末档没 detail 时退回前一个', err && err.detail && err.detail.error_subcode, 2013004);
  }

  /* 18c：一个 detail 都没有 —— 不许凭空造一个，宁可没有 */
  {
    const b = boot({
      attempts: TWO,
      createNode: () => { const e = new Error('纯文本错'); e.code = 'API_ERROR'; throw e; },
    });
    let err = null;
    try { await b.fn('cr', PART(), 'p1', '', undefined); } catch (e) { err = e; }
    ok('[18] 18c 抛了错', !!err, '没抛');
    ok('[18] 没有 detail 时不硬造', !(err && err.detail), err && JSON.stringify(err.detail));
  }

  /* 源码守护：这三句是这条修复的全部机制，缺一句就等于没修 */
  ok('[18] 每档被拒都记下原始 detail', BODY.indexOf('detailList.push((e && e.detail) || null);') >= 0);
  ok('[18] 聚合前倒着找第一个非空 detail',
    /for \(let bi = detailList\.length - 1; bi >= 0; bi--\)/.test(BODY));
  ok('[18] 找到就挂到 err.detail 上并跳出',
    /if \(detailList\[bi\]\) \{ err\.detail = detailList\[bi\]; break; \}/.test(BODY));
}

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n创意降级链 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 创意降级链全部通过（' + pass + ' 项）');
