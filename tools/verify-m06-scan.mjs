/* 06/content.js：scanRejected / ensurePlaceholder / repairAndDelete
   这三块是巡检链路上「去拿数据」的那一段，错了都不抛异常：
   - scanRejected 漏一页 → 报告说「已清理 12 条」，其实还有几百条没扫到
   - scanRejected 不记 errors → 某一户授权过期，界面上什么都不显示，用户以为那个户本来就干净
   - ensurePlaceholder 每次都新建 → 一个户里堆十几个 FBW_CLEANUP_ 垃圾创意
   - ensurePlaceholder 借来的创意当自己造的删掉 → 删了别人正在用的创意，那个户的广告全挂
   - repairAndDelete 不补广告主身份 → 「请提供已验证的广告主」这条永远过不去
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
let reported = false;
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function has(name, hay, needle) {
  const s = String(hay);
  if (s.indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：「' + s + '」里没有「' + needle + '」');
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号不配平：' + signature);
}
function sliceConst(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到常量：' + signature);
  const end = SRC.indexOf(';', at);
  return SRC.slice(at, end + 1);
}

/* 假时钟：repairAndDelete 里有 400/800/1200ms 与 300ms 三处等待 */
function mkClock() {
  let now = 1000000;
  let seq = 0;
  const q = [];
  const clock = {
    setTimeout(fn, ms) { q.push({ at: now + (ms || 0), seq: seq++, fn }); return seq; },
    pending() { return q.length; },
    now() { return now; },
    tick(ms) {
      now += ms;
      for (;;) {
        const due = q.filter((t) => t.at <= now).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!due) break;
        q.splice(q.indexOf(due), 1);
        due.fn();
      }
    },
  };
  return clock;
}
async function drive(clock, promise) {
  let done = false;
  let value;
  let err = null;
  promise.then((v) => { done = true; value = v; }, (e) => { done = true; err = e; });
  for (let i = 0; i < 4000 && !done; i++) {
    await Promise.resolve();
    if (done) break;
    if (clock.pending()) clock.tick(1);
    else await Promise.resolve();
  }
  if (!done) throw new Error('假时钟卡住了：还挂着 ' + clock.pending() + ' 个定时器');
  if (err) throw err;
  return value;
}

const BODY = [
  'const placeholderByAct = new Map();',
  'const borrowedCreatives = new Set();',
  sliceConst('const AD_FIELDS'),
  sliceFn('async function scanRejected('),
  sliceFn('async function ensurePlaceholder('),
  sliceFn('async function repairAndDelete('),
].join('\n');

function boot(o) {
  const opt = o || {};
  const clock = opt.clock || mkClock();
  const calls = {
    getAll: [], api: [], progress: [], isRejected: [], evidence: [], repairAdvertiser: [],
  };
  const ctx = {
    api: async (p, ops) => {
      calls.api.push({ p, ops });
      return (opt.api ? opt.api(p, ops, calls, clock) : {});
    },
    getAll: async (p, qs, maxPages) => {
      calls.getAll.push({ p, qs, maxPages });
      return (opt.getAll ? opt.getAll(p, qs, maxPages, calls) : []);
    },
    isRejected: (ad) => {
      calls.isRejected.push(ad && ad.id);
      return (opt.isRejected ? opt.isRejected(ad) : true);
    },
    rejectionEvidence: (ad) => {
      calls.evidence.push(ad && ad.id);
      return (opt.evidence ? opt.evidence(ad) : '');
    },
    currentAct: () => opt.currentAct || '777',
    repairAdvertiser: async (id, act) => { calls.repairAdvertiser.push({ id, act }); if (opt.repairAdvertiser) return opt.repairAdvertiser(id, act); },
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
  };
  const names = Object.keys(ctx);
  const api = new Function(...names, BODY + '\nreturn { scanRejected, ensurePlaceholder, repairAndDelete, placeholderByAct, borrowedCreatives, api: null };')(...names.map((n) => ctx[n]));
  return { api, ctx, clock, calls };
}

/* ============ [1] scanRejected：扫哪些户、记什么 ============ */
console.log('[1] scanRejected：一页页扫，别漏别吞');

{
  /* 两个户，各两条广告，一条被拒一条正常 */
  const b = boot({
    getAll: async (p, qs, maxPages, calls) => {
      if (/^1\//.test(p)) return [{ id: 'a1', name: '广告一', account_id: '1', status: 'ACTIVE', effective_status: 'DISAPPROVED', issues_info: [{ error_message: '违规文案' }] }, { id: 'a2', name: '广告二', account_id: '1', effective_status: 'ACTIVE' }];
      return [{ id: 'b1', name: '广告三', account_id: 'act_2', effective_status: 'WITH_ISSUES', issues_info: [{ error_summary: '政策问题' }] }];
    },
    isRejected: (ad) => ad.effective_status !== 'ACTIVE',
  });
  const r = await drive(b.clock, b.api.scanRejected(['1', '2']));
  check('[1] 两个户各扫一次', b.calls.getAll.length, 2);
  check('[1] 路径直接拼户号（不带 act_ 前缀，调用方负责）', b.calls.getAll.map((c) => c.p), ['1/ads', '2/ads']);
  check('[1] 每户最多 30 页', b.calls.getAll.map((c) => c.maxPages), [30, 30]);
  check('[1] 每页 100 条', b.calls.getAll.map((c) => c.qs.limit), ['100', '100']);
  ok('[1] 不按 effective_status 过滤（父级继承会漏）', b.calls.getAll.every((c) => !c.qs.effective_status && !/effective_status/.test(String(c.qs.filtering || ''))));
  check('[1] 只留被拒的两条', r.items.map((x) => x.id), ['a1', 'b1']);
  check('[1] 名字照抄', r.items.map((x) => x.name), ['广告一', '广告三']);
  check('[1] 没有 partial', r.partial, false);
  check('[1] 没有错误', r.errors, []);
}

{
  /* 同一页里 id 重复：只留第一条 */
  const b = boot({
    getAll: async () => [{ id: 'x', name: '第一次', account_id: '1', effective_status: 'DISAPPROVED' }, { id: 'x', name: '第二次', account_id: '1', effective_status: 'DISAPPROVED' }],
  });
  const r = await drive(b.clock, b.api.scanRejected(['1']));
  check('[1] 同一 id 只留一条', r.items.length, 1);
  check('[1] 留的是先来的', r.items[0].name, '第一次');
}

{
  /* 空/坏入参 */
  const b = boot({});
  check('[1] 不是数组当空处理', (await drive(b.clock, b.api.scanRejected(null))).items, []);
  check('[1] 空数组零请求', b.calls.getAll.length, 0);
}

{
  /* 某一户抛错：记进 errors，别的户照扫 */
  const b = boot({
    getAll: async (p) => {
      if (/^1\//.test(p)) throw new Error('(#200) 没有查看权限');
      return [{ id: 'b1', account_id: '2', effective_status: 'DISAPPROVED' }];
    },
  });
  const r = await drive(b.clock, b.api.scanRejected(['1', '2']));
  check('[1] 坏的那个户不影响别的户', r.items.map((x) => x.id), ['b1']);
  check('[1] 坏的记进 errors', r.errors.length, 1);
  check('[1] 带上是哪个户', (r.errors[0] || {}).actId, '1');
  has('[1] 带上原因', (r.errors[0] || {}).message || '', '没有查看权限');
}

{
  /* 页数上限：getAll 返回 partial 要记成不完整 */
  const b = boot({
    getAll: async (p) => {
      const rows = [{ id: 'a1', account_id: '1', effective_status: 'DISAPPROVED' }];
      rows.partial = /^1\//.test(p);
      return rows;
    },
  });
  const r = await drive(b.clock, b.api.scanRejected(['1', '2']));
  check('[1] 有户没扫完就标 partial', r.partial, true);
  check('[1] 记下是哪几个户', r.partialAccounts, ['1']);
  ok('[1] 说明「结果不完整」', /不完整/.test(r.errors.map((e) => e.message).join(' ')));
  has('[1] 提醒缩小范围', r.errors.map((e) => e.message).join(' '), '缩小账户范围');
}

{
  /* 进度：每户起手报一次、扫完累计报一次，带 done/finished/total，勾子抛错不影响扫描。
     注意执行体是并发扫的，所以 done 不再严格递增（几个 worker 同时开工会重复报同一个号），
     单调的是 finished —— 界面的百分比就跟着它走。 */
  const b = boot({
    getAll: async () => [{ id: 'a1', account_id: '1', effective_status: 'DISAPPROVED' }],
  });
  const seen = [];
  let bossed = false;
  const r = await drive(b.clock, b.api.scanRejected(['1', '2', '3'], (p) => {
    seen.push(p);
    if (!bossed && p.done === 2) { bossed = true; throw new Error('前端炸了'); }
  }));
  check('[1] 三个户都报到了', Array.from(new Set(seen.map((p) => p.actId))).sort(), ['1', '2', '3']);
  check('[1] done 从 1 起不回退到 0', Math.min.apply(null, seen.map((p) => p.done)), 1);
  ok('[1] finished 单调不减', seen.every((p, i) => i === 0 || p.finished >= seen[i - 1].finished));
  check('[1] 扫完 finished 到 3', Math.max.apply(null, seen.map((p) => p.finished)), 3);
  ok('[1] 都标 phase=scan', seen.every((p) => p.phase === 'scan'));
  check('[1] 带上总数', Array.from(new Set(seen.map((p) => p.total))), [3]);
  ok('[1] 进度里带已收集条数', seen.every((p) => typeof p.items === 'number'));
  check('[1] 进度勾子抛错也不影响扫描', r.items.length, 3);
}

{
  /* 并发：429 个户串行要十几分钟，所以执行体是 worker 池 + scanOne 逐户跑。
     要盯两头——压在 4 路以内（再高会撞应用级限流 code 2/4/17/32/613，退避反而更慢），
     但又必须真的并发（等于 1 就是原地没改）。 */
  let inflight = 0;
  let peak = 0;
  const b = boot({
    getAll: async () => {
      inflight++;
      peak = Math.max(peak, inflight);
      await Promise.resolve();
      inflight--;
      return [{ id: 'x' + Math.random(), account_id: '1', effective_status: 'DISAPPROVED' }];
    },
  });
  const many = Array.from({ length: 9 }, (_, i) => String(i + 1));
  const r = await drive(b.clock, b.api.scanRejected(many));
  ok('[1] 真的并发扫（不是一户一户排队）', peak > 1, '峰值同时 ' + peak + ' 个户');
  ok('[1] 并发压在 4 路以内（再高会撞限流）', peak <= 4, '峰值 ' + peak);
  check('[1] 并发不打乱户序（结果按传入顺序）', b.calls.getAll.map((c) => c.p), many.map((x) => x + '/ads'));
  check('[1] 9 个户一条不落', b.calls.getAll.length, 9);
  check('[1] 结果条数跟着户数走', r.items.length, 9);
}

{
  /* 明细：issues 里 error_message 优先，空则 error_summary，都没有则退回判定证据 */
  const b = boot({
    getAll: async () => [
      { id: 'a1', account_id: '1', effective_status: 'DISAPPROVED', issues_info: [{ error_message: '文案违规', error_summary: '摘要' }, { error_message: '图片违规' }] },
      { id: 'a2', account_id: '1', effective_status: 'DISAPPROVED', issues_info: [{ error_summary: '只有摘要' }] },
      { id: 'a3', account_id: '1', effective_status: 'DISAPPROVED', issues_info: [] },
      { id: 'a4', account_id: '1', effective_status: 'DISAPPROVED' },
    ],
    evidence: (ad) => (ad.id === 'a3' ? 'issues 2490468' : ''),
  });
  const r = await drive(b.clock, b.api.scanRejected(['1']));
  check('[1] error_message 优先', r.items[0].reason, '文案违规；图片违规');
  check('[1] 没有 error_message 用 error_summary', r.items[1].reason, '只有摘要');
  check('[1] issues 为空用判定证据兜底', r.items[2].reason, 'issues 2490468');
  check('[1] 连证据都没有写「无明细」', r.items[3].reason, '审核拒绝（无明细）');
  ok('[1] 多条问题用中文分号连（不是英文逗号）', r.items[0].reason.split('；').length === 2 && r.items[0].reason.indexOf(',') < 0);
}

{
  /* actId 归一：account_id 有没有前缀都补成 act_ */
  const b = boot({
    getAll: async () => [
      { id: 'a1', account_id: '42', effective_status: 'DISAPPROVED' },
      { id: 'a2', account_id: 'act_43', effective_status: 'DISAPPROVED' },
      { id: 'a3', effective_status: 'DISAPPROVED' },
    ],
  });
  const r = await drive(b.clock, b.api.scanRejected(['1']));
  check('[1] 纯数字补前缀', r.items[0].actId, 'act_42');
  check('[1] 已有前缀不重复加', r.items[1].actId, 'act_43');
  check('[1] 没有 account_id 给 act_', r.items[2].actId, 'act_');
}

{
  /* 字段照抄：campaign/adset/status/objType 都要带出去 */
  const b = boot({
    getAll: async () => [{
      id: 'a1', account_id: '1', effective_status: 'DISAPPROVED',
      campaign_id: 'c1', adset_id: 's1', status: 'PAUSED',
      creative: { object_type: 'VIDEO' },
    }],
  });
  const r = await drive(b.clock, b.api.scanRejected(['1']));
  const it = r.items[0];
  check('[1] campaignId', it.campaignId, 'c1');
  check('[1] adsetId', it.adsetId, 's1');
  check('[1] status 是广告自己的状态', it.status, 'PAUSED');
  check('[1] effectiveStatus 是继承后的', it.effectiveStatus, 'DISAPPROVED');
  check('[1] objType 从 creative 取', it.objType, 'VIDEO');
  check('[1] 没有创意给空串', (await drive(mkClock(), boot({ getAll: async () => [{ id: 'z', account_id: '1', effective_status: 'DISAPPROVED' }] }).api.scanRejected(['1']))).items[0].objType, '');
}

{
  /* 脏行：null / 没有 id 的直接跳过，不抛 */
  const b = boot({
    getAll: async () => [null, { effective_status: 'DISAPPROVED' }, { id: 'ok1', account_id: '1', effective_status: 'DISAPPROVED' }],
  });
  const r = await drive(b.clock, b.api.scanRejected(['1']));
  check('[1] 脏行跳过', r.items.map((x) => x.id), ['ok1']);
}

/* ============ [2] ensurePlaceholder：占位创意 ============ */
console.log('[2] ensurePlaceholder：造一个占位创意，同户复用');

{
  /* 正常：有可投放主页 → 建一个 FBW_CLEANUP_ 创意 */
  const b = boot({
    api: async (p, ops) => {
      /* 没权限的放前面：取第一个的实现会拿到 p2，只有真按 tasks 挑才拿得到 p1 */
      if (p === 'me/accounts') return { data: [{ id: 'p2', tasks: ['ANALYZE'] }, { id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  const cr = await drive(b.clock, b.api.ensurePlaceholder('act_9'));
  check('[2] 返回创意 id', cr, 'cr_new');
  const post = b.calls.api.find((c) => /adcreatives$/.test(c.p) && c.ops && c.ops.method === 'POST');
  ok('[2] 建在目标户下', /^act_9\/adcreatives$/.test(post.p));
  ok('[2] 名字带 FBW_CLEANUP_ 前缀', /^FBW_CLEANUP_\d+$/.test(post.ops.body.name));
  const spec = JSON.parse(post.ops.body.object_story_spec);
  check('[2] 用有 ADVERTISE 权限的主页', spec.page_id, 'p1');
  check('[2] 落地页是 example.com', spec.link_data.link, 'https://example.com/');
}

{
  /* 幂等：同一个户第二次直接拿缓存，不再造 */
  const b = boot({
    api: async (p, ops) => {
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  const a = await drive(b.clock, b.api.ensurePlaceholder('9'));
  const c = await drive(b.clock, b.api.ensurePlaceholder('act_9'));
  check('[2] 两次拿到同一个 id', [a, c], ['cr_new', 'cr_new']);
  check('[2] 只建了一次', b.calls.api.filter((x) => /adcreatives$/.test(x.p) && x.ops && x.ops.method === 'POST').length, 1);
  check('[2] 只问了一次主页列表', b.calls.api.filter((x) => x.p === 'me/accounts').length, 1);
  ok('[2] map 里存的是 act_ 前缀', b.api.placeholderByAct.has('act_9'));
}

{
  /* 并发：同时进来两次也只造一个（存的是 promise） */
  const b = boot({
    api: async (p, ops) => {
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  const [x, y] = await drive(b.clock, Promise.all([b.api.ensurePlaceholder('9'), b.api.ensurePlaceholder('9')]));
  check('[2] 并发两次同一个 id', [x, y], ['cr_new', 'cr_new']);
  check('[2] 并发也只见一个', b.calls.api.filter((q) => /adcreatives$/.test(q.p) && q.ops && q.ops.method === 'POST').length, 1);
}

{
  /* 没有可投放主页 → 退一步借户里现成的创意，并记进 borrowedCreatives */
  const b = boot({
    api: async (p) => {
      if (p === 'me/accounts') return { data: [{ id: 'p2', tasks: ['ANALYZE'] }] };
      return {};
    },
    getAll: async () => [{ id: 'cr_old', name: '别人的创意' }],
  });
  const cr = await drive(b.clock, b.api.ensurePlaceholder('9'));
  check('[3] 借到现成的创意', cr, 'cr_old');
  ok('[3] 记进 borrowedCreatives（收尾不能删）', b.api.borrowedCreatives.has('cr_old'));
  check('[3] 借的时候只读一页', b.calls.getAll.map((c) => c.maxPages), [1]);
}

{
  /* 借的时候要跳过我们自己造的占位创意 */
  const b = boot({
    api: async (p) => {
      if (p === 'me/accounts') return { data: [] };
      return {};
    },
    getAll: async () => [{ id: 'cr_mine', name: 'FBW_CLEANUP_123' }, { id: 'cr_old', name: '别人的' }],
  });
  check('[3] 不借自己的占位创意', await drive(b.clock, b.api.ensurePlaceholder('9')), 'cr_old');
}

{
  /* 连现成创意都没有 → 抛错并说清下一步 */
  const b = boot({
    api: async (p) => {
      if (p === 'me/accounts') return { data: [] };
      return {};
    },
    getAll: async () => [],
  });
  let err = null;
  try { await drive(b.clock, b.api.ensurePlaceholder('9')); } catch (e) { err = e; }
  ok('[3] 没主页也没创意就抛错', err && /没有可投放的主页/.test(err.message), err && err.message);
  has('[3] 说清得手工删', err && err.message, 'Ads Manager');
  check('[3] 失败的户不进缓存（下次还能再试）', b.api.placeholderByAct.has('act_9'), false);
}

{
  /* me/accounts 整个失败 → 走借贷分支，错误信息里带上原因 */
  const b = boot({
    api: async (p) => {
      if (p === 'me/accounts') throw new Error('(#10) 无权限');
      return {};
    },
    getAll: async () => [],
  });
  let err = null;
  try { await drive(b.clock, b.api.ensurePlaceholder('9')); } catch (e) { err = e; }
  has('[3] 带上原始错误', err && err.message, '无权限');
}

/* ============ [4] repairAndDelete：换创意再删 ============ */
console.log('[4] repairAndDelete：救回来再删');

{
  /* 顺利：读账户 → 造占位 → 换创意（PAUSED）→ DELETE 一次就成 */
  const b = boot({
    api: async (p, ops) => {
      if (/^act_\d+$|^\d+$/.test(p) && !ops) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  await drive(b.clock, b.api.repairAndDelete('ad_1'));
  const swap = b.calls.api.find((c) => c.p === 'ad_1' && c.ops && c.ops.method === 'POST' && /creative/.test(String(c.ops.body.creative)));
  ok('[4] 换创意时同时置 PAUSED（校验才过）', swap && swap.ops.body.status === 'PAUSED');
  check('[4] 换成占位创意', swap && JSON.parse(swap.ops.body.creative).creative_id, 'cr_new');
  ok('[4] 最后发了 DELETE', b.calls.api.some((c) => c.p === 'ad_1' && c.ops && c.ops.method === 'DELETE'));
  check('[4] 没走广告主补救', b.calls.repairAdvertiser.length, 0);
}

{
  /* 广告读不到 account_id → 用当前户 */
  const b = boot({
    currentAct: '888',
    api: async (p, ops) => {
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return {};
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  await drive(b.clock, b.api.repairAndDelete('ad_1'));
  ok('[4] account_id 缺失时用当前户', b.calls.api.some((c) => /^act_888\/adcreatives$/.test(c.p) && c.ops && c.ops.method === 'POST'));
}

{
  /* 换创意被「请提供已验证的广告主」挡住 → 补身份再换一次 */
  let swapped = 0;
  const b = boot({
    api: async (p, ops) => {
      if (/^ad_1$/.test(p) && ops && ops.method === 'POST' && /creative/.test(String(ops.body.creative))) {
        swapped++;
        if (swapped === 1) { const e = new Error('(#3858385) 请提供已验证的广告主'); e.detail = { error_user_msg: '请提供已验证的广告主' }; throw e; }
        return {};
      }
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  let threw = null;
  try { await drive(b.clock, b.api.repairAndDelete('ad_1')); } catch (e) { threw = e; }
  check('[4] 补完身份能继续（不抛）', threw && threw.message, null);
  check('[4] 补了一次广告主身份', b.calls.repairAdvertiser.length, 1);
  check('[4] 换创意试了两次', swapped, 2);
  check('[4] 补身份传的是这个户（剥了 act_ 前缀）', (b.calls.repairAdvertiser[0] || {}).act, '9');
}

{
  /* 别的错误直接抛，不去补身份 */
  const b = boot({
    api: async (p, ops) => {
      if (/^ad_1$/.test(p) && ops && ops.method === 'POST' && /creative/.test(String(ops.body.creative))) throw new Error('(#100) 参数错误');
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  let err = null;
  try { await drive(b.clock, b.api.repairAndDelete('ad_1')); } catch (e) { err = e; }
  ok('[4] 非广告主错误直接抛', err && /参数错误/.test(err.message));
  check('[4] 也没去补身份', b.calls.repairAdvertiser.length, 0);
}

{
  /* 换完创意还被 2446289 挡 → 退避重试 DELETE（最多 3 次） */
  let dels = 0;
  const b = boot({
    api: async (p, ops) => {
      if (p === 'ad_1' && ops && ops.method === 'DELETE') {
        dels++;
        if (dels <= 3) { const e = new Error('创意不可用'); e.detail = { error_subcode: 2446289 }; throw e; }
        return {};
      }
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  await drive(b.clock, b.api.repairAndDelete('ad_1'));
  ok('[4] 重试后删掉了', dels >= 1);
  ok('[4] 三次都被挡后走了归档那条路', b.calls.api.some((c) => c.p === 'ad_1' && c.ops && c.ops.method === 'POST' && c.ops.body && c.ops.body.status === 'ARCHIVED'));
}

{
  /* 归档后能删 → 返回，不再改 DELETED */
  let dels = 0;
  const b = boot({
    api: async (p, ops) => {
      if (p === 'ad_1' && ops && ops.method === 'DELETE') {
        dels++;
        if (dels <= 3) { const e = new Error('x'); e.detail = { error_subcode: 2446289 }; throw e; }
        return {};
      }
      if (p === 'ad_1' && ops && ops.method === 'POST' && ops.body && ops.body.status === 'ARCHIVED') return {};
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  await drive(b.clock, b.api.repairAndDelete('ad_1'));
  ok('[4] 归档后删成功就收手', !b.calls.api.some((c) => c.ops && c.ops.body && c.ops.body.status === 'DELETED'));
}

{
  /* 归档也失败 → 最后一条路：POST status=DELETED */
  const b = boot({
    api: async (p, ops) => {
      if (p === 'ad_1' && ops && ops.method === 'DELETE') { const e = new Error('x'); e.detail = { error_subcode: 2446289 }; throw e; }
      if (p === 'ad_1' && ops && ops.method === 'POST' && ops.body && ops.body.status === 'ARCHIVED') throw new Error('归档不给');
      if (p === 'ad_1' && ops && ops.method === 'POST' && ops.body && ops.body.status === 'DELETED') return {};
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  await drive(b.clock, b.api.repairAndDelete('ad_1'));
  ok('[4] 最后用 POST status=DELETED 兜底', b.calls.api.some((c) => c.p === 'ad_1' && c.ops && c.ops.body && c.ops.body.status === 'DELETED'));
}

{
  /* 三条路全死 → 抛原始错误（不是最后那个无关的） */
  const b = boot({
    api: async (p, ops) => {
      if (p === 'ad_1' && ops && ops.method === 'DELETE') { const e = new Error('原始错误 2446289'); e.detail = { error_subcode: 2446289 }; throw e; }
      if (p === 'ad_1' && ops && ops.method === 'POST' && ops.body && /ARCHIVED|DELETED/.test(ops.body.status)) throw new Error('都失败');
      if (/^ad_/.test(p) && ops && ops.qs && ops.qs.fields) return { account_id: 'act_9' };
      if (p === 'me/accounts') return { data: [{ id: 'p1', tasks: ['ADVERTISE'] }] };
      if (/\/adcreatives$/.test(p) && ops && ops.method === 'POST') return { id: 'cr_new' };
      return {};
    },
  });
  let err = null;
  try { await drive(b.clock, b.api.repairAndDelete('ad_1')); } catch (e) { err = e; }
  has('[4] 抛的是原始错误', err && err.message, '原始错误');
}

/* ============ [5] 源码守护 ============ */
console.log('[5] 源码守护');

const guards = [
  ['scanRejected 不按 effective_status 过滤', () => /不按 effective_status 过滤/.test(sliceFn('async function scanRejected('))],
  ['scanRejected 每页 100 条', () => /limit: '100'/.test(sliceFn('async function scanRejected('))],
  ['scanRejected 最多 30 页', () => /\}, 30\s*[,)]/.test(sliceFn('async function scanRejected('))],
  ['scanRejected 记 partialAccounts', () => /partialAccounts\.push/.test(sliceFn('async function scanRejected('))],
  ['scanRejected 用 rejectionEvidence 兜底', () => /const ev = rejectionEvidence\(ad\)/.test(sliceFn('async function scanRejected('))],
  ['ensurePlaceholder 缓存的是一整个 promise', () => /placeholderByAct\.set\(key, pending\)/.test(sliceFn('async function ensurePlaceholder('))],
  ['ensurePlaceholder 失败时把缓存删掉', () => /placeholderByAct\.delete\(key\)/.test(sliceFn('async function ensurePlaceholder('))],
  ['借来的创意记进 borrowedCreatives', () => /borrowedCreatives\.add/.test(sliceFn('async function ensurePlaceholder('))],
  ['借创意时跳过 FBW_CLEANUP_', () => /FBW_CLEANUP_/.test(sliceFn('async function ensurePlaceholder('))],
  ['repairAndDelete 换创意时置 PAUSED', () => /status: 'PAUSED'/.test(sliceFn('async function repairAndDelete('))],
  ['repairAndDelete 2446289 退避 400ms 递增', () => /400 \* \(i \+ 1\)/.test(sliceFn('async function repairAndDelete('))],
  ['repairAndDelete 归档后删', () => /status: 'ARCHIVED'/.test(sliceFn('async function repairAndDelete('))],
  ['repairAndDelete 最后 POST DELETED 兜底', () => /status: 'DELETED'/.test(sliceFn('async function repairAndDelete('))],
  ['repairAndDelete 抛原始错误', () => /throw lastErr \|\| e4 \|\| e5/.test(sliceFn('async function repairAndDelete('))],
];
for (const [name, fn] of guards) {
  let r = false;
  try { r = !!fn(); } catch (e) { r = false; }
  ok('守护：' + name, r, '源码里没找到');
}

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('');
  console.log('扫描与救回 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
} else {
  console.log('✓ 扫描与救回全部通过（' + pass + ' 项）');
}

