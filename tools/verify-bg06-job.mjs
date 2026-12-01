// bg/06.js：批量删除的后台执行体 —— keepAlive / errOf / onlyDigits / startJob / runJob。
//
// 这一组是「删除」真正发生的地方。坏掉的方式全部是静默的：
//   keepAlive 不续命 → MV3 的 service worker 30 秒后被回收，跑到一半的批次没了；
//   errOf 不保留 code → 368 限流变成普通失败，worker 继续往下发，越撞越久；
//   onlyDigits 放行名字 → 把「某某公司」写进 DSA 公示字段，接口 100 拒掉；
//   startJob 不挡重入 → 两批共用一个 JOB，进度条上两个批次互相覆盖；
//   runJob 不复查 stopped → 用户点了停止，后面几十条照样删。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'bg', '06.js');
const text = fs.readFileSync(SRC, 'utf8');

const fails = [];
function ok(name, cond, detail) {
  if (!cond) fails.push(name + (detail ? '：' + detail : ''));
  console.log('  ' + (cond ? '✓' : '✗') + ' ' + name + (cond || !detail ? '' : '  ' + detail));
}
function eq(name, got, want) {
  ok(name, got === want, '期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function has(name, hay, needle) {
  ok(name, String(hay).indexOf(needle) >= 0, '里没有 ' + JSON.stringify(needle));
}
function deep(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want), '期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}

process.on('exit', () => {
  if (fails.length) {
    console.log('\n✗ ' + fails.length + ' 条失败：');
    fails.forEach((f) => console.log('   - ' + f));
    process.exitCode = 1;
  } else {
    console.log('\n全部通过');
  }
});

function sliceFn(src, head) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('找不到函数：' + head);
  let d = 0;
  let started = false;
  let end = i;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') {
      d++;
      started = true;
    } else if (c === '}') {
      d--;
      if (started && d === 0) {
        end = k + 1;
        break;
      }
    }
  }
  return src.slice(i, end);
}

const FNS = [
  sliceFn(text, 'function keepAlive() {'),
  sliceFn(text, 'function errOf(r) {'),
  sliceFn(text, 'function onlyDigits(b, p) {'),
  sliceFn(text, 'async function runJob(job) {'),
  sliceFn(text, 'function startJob(msg) {'),
  sliceFn(text, 'function isQuotaExhausted(e) {'),
  sliceFn(text, 'function isTransient(e) {'),
  /* 追加在末尾：上面 [1]/[3]/[4] 的守护段用固定下标取 FNS，插在中间会让它们整体错位。 */
  sliceFn(text, 'function isAccountBlocked(e) {'),
  sliceFn(text, 'function isGone(e) {'),
  sliceFn(text, 'function isGate(e) {'),
  sliceFn(text, 'function encode(params) {'),
  sliceFn(text, 'async function graph(msg) {'),
  /* 追加在末尾，同上：前面段用固定下标取 FNS，插在中间会整体错位。
     函数声明会 hoisting，所以它在数组里排在 isGate 之后也照样能被 isGate 调用。 */
  sliceFn(text, 'function isTokenDead(e) {'),
  sliceFn(text, 'function snapshot() {'),
];

/* isTransient / isAccountBlocked 现在按结构化码分类，码表是函数外面的 var。
   切函数的时候得把这几张表一起搬进来，否则 new Function 里会 ReferenceError。 */
const CODE_TABLES = (text.match(/^ {2}var (?:TOKEN_CODES|PERMISSION_CODES|MISSING_CODES|RETRY_CODES) = \[[^\]]*\];$/gm) || []).join('\n');
if (CODE_TABLES.indexOf('TOKEN_CODES') < 0) throw new Error('bg/06.js 里找不到 TOKEN_CODES（错误分类的码表被改名或挪走了？）');

const BODY =
  [
    'var JOB = __JOB;',
    'var DELETE_CONCURRENCY = __CC;',
    'var PLACEHOLDER = __PH;',
    'var lastActivity = 0;',
    'var keepTimer = null;',
    /* 「有请求在途就一直戳心跳」的并发计数（bg/06.js:38）。别省这一行：
       keepAlive 里 activeReqs <= 0 是停不停心跳的唯一判据，缺了它整个
       沙箱在第一次 tick 就 ReferenceError，后面的用例一条都跑不到。 */
    'var activeReqs = 0;',
    'function emit(x) { __emit(x); }',
    'function removeOne() { return __removeOne.apply(null, arguments); }',
    'function g() { return __g.apply(null, arguments); }',
    'function blockedLeft(a) { return __blockedLeft(a); }',
    'var setInterval = __setInterval;',
    'var clearInterval = __clearInterval;'
  ].join('\n') +
  '\n' +
  CODE_TABLES +
  '\n' +
  FNS.join('\n') +
  '\nreturn { keepAlive: keepAlive, errOf: errOf, onlyDigits: onlyDigits, runJob: runJob, startJob: startJob,' +
    ' isQuotaExhausted: isQuotaExhausted, isTransient: isTransient, isAccountBlocked: isAccountBlocked,' +
    ' isGone: isGone, isGate: isGate,' +
  ' snapshot: snapshot,' +
  ' getJOB: function () { return JOB; }, setJOB: function (v) { JOB = v; },' +
  ' getTimer: function () { return keepTimer; }, getLast: function () { return lastActivity; } };';

function mkClock(o) {
  o = o || {};
  let now = o.now || 1700000000000;
  const timers = [];
  let seq = 0;
  return {
    now: () => now,
    set: (fn, ms) => {
      const id = ++seq;
      timers.push({ id: id, fn: fn, at: now + ms, every: ms });
      return id;
    },
    clear: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    pending: () => timers.length,
    /* 醒一次：跑最早的那个定时器，时间推到它的触发点 */
    tick: () => {
      if (!timers.length) return false;
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const t = timers.shift();
      now = t.at;
      if (t.every) timers.push({ id: t.id, fn: t.fn, at: now + t.every, every: t.every });
      t.fn();
      return true;
    },
    tickFor: (ms) => {
      const until = now + ms;
      let n = 0;
      while (timers.length && timers.slice().sort((a, b) => a.at - b.at)[0].at <= until) {
        if (!this.tick()) break;
        n++;
        if (n > 500) break;
      }
      return n;
    }
  };
}

function boot(o) {
  o = o || {};
  const clock = mkClock({ now: o.now });
  const calls = { emit: [], remove: [], g: [], blockedLeft: [], platform: 0 };
  const state = { JOB: o.JOB || null };
  const PH = o.PH || { byAct: {} };
  const fn = new Function(
    '__JOB',
    '__CC',
    '__PH',
    '__emit',
    '__removeOne',
    '__g',
    '__blockedLeft',
    '__setInterval',
    '__clearInterval',
    'chrome',
    'Date',
    BODY
  );
  const mod = fn(
    state.JOB,
    o.cc === undefined ? 10 : o.cc,
    PH,
    (x) => calls.emit.push(x),
    o.removeOne || (async (token, id) => ({ id: id, state: 'ok' })),
    o.g ||
      function () {
        calls.g.push(Array.prototype.slice.call(arguments));
        return Promise.resolve();
      },
    o.blockedLeft || (() => false),
    clock.set,
    clock.clear,
    o.chrome || { runtime: { getPlatformInfo: () => calls.platform++ } },
    { now: clock.now }
  );
  /* startJob 会重新赋值沙箱里的 JOB —— 每次读都从 mod 拿 */
  return { mod: mod, calls: calls, clock: clock, state: state, PH: PH };
}

// ───────────────────────────── [1] keepAlive
{
  console.log('[1] 续命心跳');
  const b = boot({ now: 1700000000000 });
  b.mod.keepAlive();
  eq('[1] 记下这次活动时间', b.mod.getLast(), 1700000000000);
  eq('[1] 起了一个定时器', b.clock.pending(), 1);

  const id1 = b.mod.getTimer();
  b.mod.keepAlive();
  eq('[1] 再调一次不重排（还是同一个）', b.mod.getTimer(), id1);
  eq('[1] 定时器还是一个', b.clock.pending(), 1);

  /* 20 秒后醒一次：距上次活动才 20 秒，不到 60，应该去调 getPlatformInfo */
  b.clock.tick();
  eq('[1] 20 秒到了就问一次平台信息', b.calls.platform, 1);

  b.clock.tick();
  eq('[1] 40 秒再问一次', b.calls.platform, 2);

  b.clock.tick();
  eq('[1] 60 秒整还不算超时（要 > 60）', b.calls.platform, 3);

  b.clock.tick();
  eq('[1] 80 秒超了，不再问', b.calls.platform, 3);
  eq('[1] 定时器自己停掉', b.clock.pending(), 0);
  eq('[1] keepTimer 清空', b.mod.getTimer(), null);

  const b2 = boot();
  b2.mod.keepAlive();
  b2.clock.tick();
  b2.mod.keepAlive(); /* 40 秒处又有活动 */
  b2.clock.tick();
  b2.clock.tick();
  eq('[1] 中间有活动就一直续着（60 秒后再醒也不会停）', b2.calls.platform, 3);
  eq('[1] 定时器还在', b2.clock.pending(), 1);
}

// ───────────────────────────── [2] errOf
{
  console.log('[2] 把响应变成异常');
  const e1 = boot().mod.errOf({ data: { error: { message: '广告不存在', code: 100 } } });
  eq('[2] 取 data.error.message', e1.message, '广告不存在');
  deep('[2] detail 挂的是 data.error', e1.detail, { message: '广告不存在', code: 100 });
  eq('[2] 普通错误不带 code', e1.code, undefined);

  const e2 = boot().mod.errOf({ error: '网络断了' });
  eq('[2] 没有 data.error 就用 r.error', e2.message, '网络断了');

  const e3 = boot().mod.errOf({});
  eq('[2] 什么都没有就给「请求失败」', e3.message, '请求失败');
  deep('[2] detail 是空对象', e3.detail, {});

  const e4 = boot().mod.errOf({ code: 'RATE_LIMIT', data: { error: { message: '太频繁' } } });
  eq('[2] 后台自己的 code 要保留', e4.code, 'RATE_LIMIT');

  const e5 = boot().mod.errOf({ data: { error: { message: '限流', code: 368 } } });
  eq('[2] 368 变成 TEMP_BLOCKED', e5.code, 'TEMP_BLOCKED');

  const e6 = boot().mod.errOf({ data: { error: { message: '限流', error_subcode: 3252001 } } });
  eq('[2] 3252001 也是 TEMP_BLOCKED', e6.code, 'TEMP_BLOCKED');

  const e7 = boot().mod.errOf({ detail: { code: 368 }, error: '外层说失败' });
  eq('[2] 只有 r.detail.code 是 368 也认', e7.code, 'TEMP_BLOCKED');

  const e8 = boot().mod.errOf({ data: { error: { message: '限流', code: '368' } } });
  eq('[2] 字符串 "368" 也认（Number 转）', e8.code, 'TEMP_BLOCKED');

  const e9 = boot().mod.errOf(null);
  eq('[2] 传 null 也给一句人话', e9.message, '请求失败');

  const e10 = boot().mod.errOf({ data: {}, code: 'NO_TOKEN' });
  eq('[2] 保留 code 也保留默认文案', e10.code, 'NO_TOKEN');
  eq('[2] 文案回落', e10.message, '请求失败');
  ok('[2] 是 Error 实例', e10 instanceof Error);

  /* 80004：Meta 原话是 "There have been too many calls to this ad-account.
     Wait a bit and try again."，带 try again，所以以前会被 isTransient 判成「值得再试」，
     一条 DELETE 最多撞 3 次、撞完还接着派发下一条。这几条把它钉住。 */
  const e11 = boot().mod.errOf({ data: { error: { message: 'There have been too many calls to this ad-account. Wait a bit and try again.', code: 80004 } } });
  eq('[2] 80004 变成 QUOTA_EXHAUSTED', e11.code, 'QUOTA_EXHAUSTED');
  eq('[2] 80004 不再算「值得重试」', boot().mod.isTransient(e11), false);
  eq('[2] 文案里带 try again 也不重试', boot().mod.isTransient({ detail: { code: 80004 }, message: 'try again' }), false);
  eq('[2] 认得出配额（只看 detail.code）', boot().mod.isQuotaExhausted({ detail: { code: 80004 } }), true);
  eq('[2] 368 不是配额', boot().mod.isQuotaExhausted({ detail: { code: 368 } }), false);
  eq('[2] 真限流仍然值得重试', boot().mod.isTransient({ detail: { code: 2 }, message: 'rate limit' }), true);

  /* 结构化码优先：Meta 的原文「请稍后再试 / try again」一句多用——
     令牌过期、权限不足、参数错误的回执里也带这句话。以前只看文案，
     190 和 10 会被判成「过一会儿再试就能过」，在 removeJob 的重试链里白重试 3 次。
     这批用例钉住「码在场就按码判，文案只在认不出码时兜底」。 */
  const T = (e) => boot().mod.isTransient(e);
  const B = (e) => boot().mod.isAccountBlocked(e);
  eq('[2b] 190 令牌过期 + 请稍后再试 → 不重试', T({ detail: { code: 190 }, message: '会话已过期，请稍后再试' }), false);
  eq('[2b] 102 会话失效 + try again → 不重试', T({ detail: { code: 102 }, message: 'try again' }), false);
  eq('[2b] 104 token 无效 + try again → 不重试', T({ detail: { code: 104 }, message: 'try again' }), false);
  eq('[2b] 10 权限不足 + 请稍后再试 → 不重试', T({ detail: { code: 10 }, message: '请稍后再试' }), false);
  eq('[2b] 200 权限不足 + try again → 不重试', T({ detail: { code: 200 }, message: 'try again' }), false);
  eq('[2b] 100 参数错 + try again → 不重试', T({ detail: { code: 100 }, message: 'try again' }), false);
  /* 每组限流码都要有一条「文案一个字都不像」的用例：否则把 RETRY_CODES 砍成只剩 341，
     这些用例靠 message 里的「请稍后再试」照样绿，测试就成了摆设（codex 的 341-only 变异）。
     判据的举证责任在码表上，文案只该由专门的「码认不出时」用例来验。 */
  [
  ['[2b] 2 照旧重试（文案不像也算）', 2],
  ['[2b] 4 照旧重试（文案不像也算）', 4],
  ['[2b] 17 照旧重试（文案不像也算）', 17],
  ['[2b] 32 照旧重试（文案不像也算）', 32],
  ['[2b] 613 照旧重试（文案不像也算）', 613],
  ['[2b] 341 照旧重试（文案不像也算）', 341],
  ['[2b] 1 照旧重试（文案不像也算）', 1]
].forEach(([name, code]) => eq(name, T({ detail: { code }, message: 'busy' }), true));
  eq('[2b] 码认不出时才看文案（999999 + rate limit）', T({ detail: { code: 999999 }, message: 'rate limit' }), true);
  eq('[2b] 码认不出、文案也不像 → 不重试（999999 + busy）', T({ detail: { code: 999999 }, message: 'busy' }), false);
  eq('[2b] 没有码也没有文案 → 不重试', T({ message: 'something odd' }), false);
  eq('[2b] 190 不是账户封禁', B({ detail: { code: 190 }, message: '请稍后再试' }), false);
  eq('[2b] 10 不是账户封禁', B({ detail: { code: 10 }, message: '请稍后再试' }), false);
  eq('[2b] 17 + 暂时被阻止 不算封禁（限流而已）',
    B({ detail: { code: 17, error_user_msg: '操作暂时被阻止' } }), false);
  eq('[2b] 368 仍然是封禁', B({ detail: { code: 368, error_user_msg: '过度使用此功能' } }), true);
  eq('[2b] 3252001 子码仍然是封禁', B({ detail: { code: 1, error_subcode: 3252001 } }), true);
  eq('[2b] 没有码时文案兜底认封禁', B({ detail: { error_user_msg: '操作暂时被阻止' } }), true);
  eq('[2b] 后台只回 TEMP_BLOCKED 也认', B({ code: 'TEMP_BLOCKED' }), true);
  eq('[2b] 80004 既不是封禁也不重试', [B({ detail: { code: 80004 } }), T({ detail: { code: 80004 } })].join(), 'false,false');
  /* 未知码 + 中文「过度使用」：主码换了但确实是封禁。这里不能一刀切成「有码就否」， */
  /* 否则会漏成一个不停批，一条接一条往下撞——比白停一小时糟。 */
  eq('[2b] 未知码 + 过度使用文案 仍然算封禁', B({ detail: { code: 999999, error_user_msg: '操作暂时被阻止' } }), true);
  eq('[2b] 无码英文 Temporarily Blocked 也算封禁', B({ message: "You're Temporarily Blocked" }), true);
  eq('[2b] 限流码 + 过度使用文案 不算封禁', B({ detail: { code: 17, error_user_msg: '操作暂时被阻止' } }), false);

  /* HTTP 429 有时不带 data.error，Meta 只在状态行上表示限流。
     以前 g() 看到没有 data.error 就当成功，删除链会把一条**没删掉**的记成「已删除」。 */
  const E = (r) => boot().mod.errOf(r);
  eq('[2b] 429 空对象 → 折成可重试的限流', T(E({ status: 429, data: {} })), true);
  eq('[2b] 429 空对象 → 文案说清是限流', E({ status: 429, data: {} }).message.indexOf('429') >= 0, true);
  eq('[2b] 429 空对象 → 不是封禁', B(E({ status: 429, data: {} })), false);
  eq('[2b] 429 已带 code 17 时不重复补码', Number(E({ status: 429, data: { error: { code: 17, message: 'busy' } } }).detail.code), 17);
  eq('[2b] 200 不会被误补成 429', Number(E({ status: 200, data: {} }).detail.code) || 0, 0);
}

/* graph() 单独拉一个沙箱：它是 g() 的底座，[2b] 里所有 errOf 用例都是喂「响应对象」，
   从来没走过它。codex 的第八轮变异把 graph 的整段 429 拦截删掉，[2b]/[6] 仍然 51/51 全绿，
   正是因为它压根没被切进来测（当时 BODY 里的 g 是 `__g` 桩）。 */
function bootGraph(reply) {
  const src = [
    "var HOST = 'https://graph.facebook.com/';",
    'var TIMEOUT = 20000;',
    'var blockedCache = new Map();',
    'var blockedLoading = null;',
    'var blockWrite = Promise.resolve();',
    'function blockedLoad() { return Promise.resolve(); }',
    'function blockedLeft() { return 0; }',
    'function blockedSet() { return Promise.resolve(); }',
    'function blockedReply(k, m) { return { ok: false, code: "TEMP_BLOCKED", act: k, error: "blocked " + m }; }',
    'function keepAlive() {}',
    /* graph/g 每次都 activeReqs++ 记一笔在途、回来才减（bg/06.js:189/194/207）。
       这里是独立沙箱、keepAlive 被换成空桩，但计数器本身不是心跳专属的，
       缺了它 graph 第一行就 ReferenceError，后面整节用例一条都跑不到。 */
    'var activeReqs = 0;',
    FNS[10],
    FNS[11],
    'return { graph: graph };',
  ].join('\n');
  const fn = new Function('__fetch', 'chrome', 'var fetch = __fetch;\n' + src);
  return fn(
    async (url, init) => {
      const r = reply(url, init) || {};
      /* 网络层失败（连不上 / abort / DNS）：直接抛，走 graph 的 catch */
      if (r.throw) throw r.throw;
      const out = { text: async () => (r.body === undefined ? '' : r.body) };
      /* noStatus：模拟「响应对象上没有 status」的形态 —— 那种情况既判不了成败、
         也没有可信的 status 给 isGone 用，必须当没成功 */
      if (!r.noStatus) out.status = r.status === undefined ? 200 : r.status;
      return out;
    },
    { storage: { local: { get: async () => ({}) } } }
  );
}

// ───────────────────────────── [2c] isGone / isGate
{
  console.log('[2c] 「本来就不在了」和「这一批必须停」');
  /* isGone 决定一条 DELETE 失败是不是可以记成「已经没了」。
     判错的代价是两个方向的：判成 gone 会把**还在的对象**记成已删除（进度条说谎），
     判成 not-gone 只是多重试一次。所以 429 / 配额 / 封禁必须一律排除。 */
  const G = (e) => boot().mod.isGone(e);
  const K = (e) => boot().mod.isGate(e);
  eq('[2c] 2446289 子码不是 gone', G({ detail: { error_subcode: 2446289 } }), false);
  eq('[2c] 真 not found 是 gone', G({ message: 'Object does not exist' }), true);
  /* Meta 那句三选一（does not exist / missing permissions / does not support this
     operation）分不出「对象没了」还是「当前身份读不到它」，只能当不知道。
     判成 gone 的代价是进度条显示成功、广告还在账户里。 */
  eq('[2c] 三选一的歧义句不算 gone',
    G({ message: 'Unsupported get request. Object does not exist, cannot be loaded due to missing permissions, or does not support this operation' }), false);
  eq('[2c] 只提缺权限不算 gone',
    G({ message: 'Object does not exist. requires missing permissions' }), false);
  /* 429 的正文有时正是 "route not found"：光看文案会把没删掉的记成已删。 */
  eq('[2c] 429 + route not found 不算 gone', G({ code: 'RATE_LIMITED', message: 'HTTP 429 route not found' }), false);
  eq('[2c] 429 折出来的 17 也不算 gone', G({ detail: { code: 17 }, message: 'not found' }), false);
  eq('[2c] 32 不算 gone', G({ detail: { code: 32 }, message: 'not found' }), false);
  eq('[2c] 613 不算 gone', G({ detail: { code: 613 }, message: 'not found' }), false);
  eq('[2c] 80004 不算 gone', G({ detail: { code: 80004 }, message: 'not found' }), false);
  eq('[2c] 368 封禁不算 gone', G({ detail: { code: 368, error_user_msg: '过度使用此功能' }, message: 'not found' }), false);
  eq('[2c] 无码封禁文案也不算 gone', G({ message: "You're Temporarily Blocked" }), false);

  /* isGate 是救援链每个 catch 的统一闸门：写漏一处就吞一次封禁。 */
  eq('[2c] TEMP_BLOCKED 是闸', K({ code: 'TEMP_BLOCKED' }), true);
  eq('[2c] QUOTA_EXHAUSTED 是闸', K({ code: 'QUOTA_EXHAUSTED' }), true);
  eq('[2c] RATE_LIMITED 是闸', K({ code: 'RATE_LIMITED' }), true);
  eq('[2c] 80004 是闸', K({ detail: { code: 80004 } }), true);
  eq('[2c] 无码封禁是闸', K({ message: "You're Temporarily Blocked" }), true);
  /* 这一条以前写的是「190 不是闸（换令牌才能解，停批没用）」——理由只对了一半。
     停批确实不能让令牌自己变好，但它的价值不是「让它好」，是「别把 N 条注定失败的
     请求全发完」。删除任务整批用同一枚 token（job.token 开跑就固定），令牌一掉，
     后面每一条都必然以同样的方式失败。鲸投删除链 0.99.66 修的正是这个洞。 */
  eq('[2c] 190 是闸（整批同一枚令牌，后面每条都会同样失败）', K({ detail: { code: 190 }, message: '请稍后再试' }), true);
  eq('[2c] 102 也是闸', K({ detail: { code: 102 } }), true);
  eq('[2c] 104 也是闸', K({ detail: { code: 104 } }), true);
  eq('[2c] 文案里带令牌字样但码不认识时不算闸', K({ detail: { code: 999 }, message: 'token expired' }), false);
  eq('[2c] 10 不是闸', K({ detail: { code: 10 }, message: '请稍后再试' }), false);
  eq('[2c] 100 不是闸', K({ detail: { code: 100 }, message: 'busy' }), false);
  eq('[2c] 空错误不是闸', K(null), false);
}

// ───────────────────────────── [2d] graph() 自己的 429 拦截
{
  console.log('[2d] graph() 把 429 当失败返回（不交给调用方当成功）');
  /* 这一段必须走真的 graph()：errOf 只处理「已经解析出来的响应」，
     429 可能正文是 {} —— 那时根本走不到 errOf，得 graph 自己拦。 */
  const one = async (status, body, extra) => {
    const mod = bootGraph(() => ({ status: status, body: body }));
    return mod.graph(Object.assign({ token: 'tk', path: 'act_1/ads', method: 'DELETE', act: 'act_1' }, extra || {}));
  };
  const r1 = await one(429, '{}');
  eq('[2d] 429 + 空正文 → ok:false', r1.ok, false);
  eq('[2d] 429 + 空正文 → code 是 RATE_LIMITED', r1.code, 'RATE_LIMITED');
  eq('[2d] 429 + 空正文 → 留着 429 状态码', r1.status, 429);
  has('[2d] 429 + 空正文 → 文案说清是限流', r1.error, '429');
  const r2 = await one(429, JSON.stringify({ error: { message: 'busy' } }));
  eq('[2d] 429 + 带 error → 用的是 Meta 那句话', r2.error, 'busy');
  eq('[2d] 429 + 带 error → 仍然是 ok:false', r2.ok, false);
  const r3 = await one(200, JSON.stringify({ id: '9' }));
  eq('[2d] 200 照常成功', r3.ok, true);
  eq('[2d] 200 带回 data', r3.data.id, '9');
  /* 非 2xx 一律不算成功：以前只拦 429，503 配空正文照样 ok:true。 */
  const r4 = await one(400, JSON.stringify({ error: { code: 368, message: '过度使用此功能' } }));
  eq('[2d] 400 也不算成功', r4.ok, false);
  eq('[2d] 400 的 code 是 HTTP_400（不是空）', r4.code, 'HTTP_400');
  has('[2d] 400 文案带上状态码', r4.error, '过度使用此功能');
  const r5 = await one(503, '{}');
  eq('[2d] 503 + 空正文 → ok:false', r5.ok, false);
  eq('[2d] 503 的 code 是 HTTP_503', r5.code, 'HTTP_503');
  eq('[2d] 503 留着状态码', r5.status, 503);
  has('[2d] 503 文案说清没成功', r5.error, '503');
  const r6 = await one(200, JSON.stringify({ success: false, error_message: 'nope' }));
  eq('[2d] 200 + success:false 仍是 ok:true（g 才管这一步）', r6.ok, true);
}

// ───────────────────────────── [2dg] 投出去的令牌必须是这一次的那一枚
{
  console.log('[2dg] 表单里的 access_token 以 msg.token 为准');
  /* codex 第九轮 VM：POST 的 wire=BODY / wire=QUERY 会压过 payload 里的令牌。
     合起来看就是——请求层以为发的是 B，线上发的却是 A，出 190 怎么查都对不上。
     做法是把 access_token 放在合并的最后，谁也别想盖它。 */
  const send = async (msg) => {
    let body = '';
    const mod = bootGraph((url, init) => {
      body = String((init && init.body) || '');
      return { status: 200, body: '{}' };
    });
    await mod.graph(Object.assign({ token: 'PAYLOAD', path: 'act_1/ads', method: 'POST' }, msg));
    return new URLSearchParams(body).get('access_token');
  };
  eq('[2dg] 普通 POST 用 msg.token', await send({ body: { name: 'x' } }), 'PAYLOAD');
  eq('[2dg] body 里带 access_token 也盖不掉', await send({ body: { name: 'x', access_token: 'BODY' } }), 'PAYLOAD');
  eq('[2dg] qs 里带 access_token 也盖不掉',
    await send({ body: { name: 'x' }, qs: { access_token: 'QUERY' } }), 'PAYLOAD');
  eq('[2dg] body 与 qs 同时带也盖不掉',
    await send({ body: { access_token: 'BODY' }, qs: { access_token: 'QUERY' } }), 'PAYLOAD');
  /* GET 走的是 qs.set('access_token', token)，本来就压得住；守一条免得以后被改回去。 */
  const getWire = async (msg) => {
    let wire = '';
    const mod = bootGraph((url) => {
      wire = new URL(url).searchParams.get('access_token');
      return { status: 200, body: '{}' };
    });
    await mod.graph(Object.assign({ token: 'PAYLOAD', path: 'act_1/ads', method: 'GET' }, msg));
    return wire;
  };
  eq('[2dg] GET 也用 msg.token', await getWire({ qs: { access_token: 'QUERY' } }), 'PAYLOAD');
  eq('[2dg] DELETE 也用 msg.token', await getWire({ method: 'DELETE', qs: { access_token: 'QUERY' } }), 'PAYLOAD');
}

// ───────────────────────────── [2e] 真链路：graph → g → removeOne
/* codex 第九轮给的四个夹具都落在「本该失败却被记成 ok」这一条上。
   前面几段只测单点（graph 返回什么、isGone 判什么），这里把三段接起来跑，
   看 removeOne 最后给的是 state:'ok' 还是 'fail'——那才是用户看到的进度条。 */
function bootChain(reply) {
  const src = [
    "var HOST = 'https://graph.facebook.com/';",
    'var TIMEOUT = 20000;',
    'var blockedCache = new Map();',
    'var blockedLoading = null;',
    'var blockWrite = Promise.resolve();',
    'function blockedLoad() { return Promise.resolve(); }',
    'function blockedLeft() { return 0; }',
    'function blockedSet() { return Promise.resolve(); }',
    'function blockedReply(k, m) { return { ok: false, code: "TEMP_BLOCKED", act: k, error: "blocked " + m }; }',
    'function keepAlive() {}',
    /* graph/g 每次都 activeReqs++ 记一笔在途、回来才减（bg/06.js:189/194/207）。
       这里是独立沙箱、keepAlive 被换成空桩，但计数器本身不是心跳专属的，
       缺了它 graph 第一行就 ReferenceError，后面整节用例一条都跑不到。 */
    'var activeReqs = 0;',
    /* 重试链里的 sleep 是 400/800ms，这里换成空转，测的是判定不是时长 */
    'function sleep() { return Promise.resolve(); }',
    /* 救援链不在这一段的范围里；真被走到就说明前面的闸漏了，直接抛出来 */
    'async function repairAndDelete() { throw new Error("不该走到救援链"); }',
    CODE_TABLES,
    FNS[1],           /* errOf —— 少了它 g 会直接 ReferenceError，所有用例都变成普通失败 */
    FNS[10],          /* encode */
    FNS[11],          /* graph */
    FNS[12],          /* isTokenDead */
    FNS[13],          /* snapshot */
    sliceFn(text, 'async function g(token, path, opts) {'),
    FNS[5],           /* isQuotaExhausted */
    FNS[6],           /* isTransient */
    FNS[7],           /* isAccountBlocked */
    FNS[8],           /* isGone */
    FNS[9],           /* isGate */
    sliceFn(text, 'function isUnfixable(e) {'),
    sliceFn(text, 'async function removeOne(token, id, guard, act) {'),
    'return { removeOne: removeOne, g: g, graph: graph };',
  ].join('\n');
  const fn = new Function('__fetch', 'chrome', 'var fetch = __fetch;\n' + src);
  return fn(
    async (url, init) => {
      const r = reply(url, init) || {};
      /* 网络层失败（连不上 / abort / DNS）：直接抛，走 graph 的 catch */
      if (r.throw) throw r.throw;
      const out = { text: async () => (r.body === undefined ? '' : r.body) };
      /* noStatus：模拟「响应对象上没有 status」的形态 —— 那种情况既判不了成败、
         也没有可信的 status 给 isGone 用，必须当没成功 */
      if (!r.noStatus) out.status = r.status === undefined ? 200 : r.status;
      return out;
    },
    { storage: { local: { get: async () => ({}) } } }
  );
}

{
  console.log('[2e] 一条 DELETE 走完整链路，失败就不能记成成功');
  const once = async (status, body) => {
    const mod = bootChain(() => ({ status: status, body: body }));
    return mod.removeOne('tk', '102', { blocked: false }, 'act_7');
  };

  /* 429 的正文恰好是 "route not found"：文案像「不在了」，实质是限流。 */
  const q1 = await once(429, 'route not found');
  ok('[2e] 429 + route not found 不记成 ok', q1.state !== 'ok', '实际 ' + q1.state);
  eq('[2e] 429 + route not found 是失败', q1.state, 'fail');

  /* 503 配一个空对象正文：以前 graph 返回 ok:true，删除链看到没有 error 就当成功。 */
  const q2 = await once(503, '{}');
  eq('[2e] 503 + 空正文 是失败', q2.state, 'fail');

  /* 200 但 success:false：没有 error 字段，也不代表删掉了。 */
  const q3 = await once(200, JSON.stringify({ success: false, error_message: 'nope' }));
  eq('[2e] 200 + success:false 是失败', q3.state, 'fail');

  /* 400 + code 100 的「Unsupported get request」：那是缺权限，对象还在。 */
  const q4 = await once(400, JSON.stringify({
    error: { code: 100, message: 'Unsupported get request. Object cannot be loaded due to missing permissions.' },
  }));
  eq('[2e] 缺权限不是已删除', q4.state, 'fail');

  /* 真删掉的那条要照旧记 ok —— 上面的收紧不能把正常路径一起打死。 */
  const q5 = await once(200, JSON.stringify({ success: true }));
  eq('[2e] 真删掉照旧记 ok', q5.state, 'ok');

  /* 真不在了（原文只说 does not exist）仍按「视为已删」处理。 */
  const q6 = await once(400, JSON.stringify({
    error: { code: 100, error_subcode: 33, message: 'Object does not exist' },
  }));
  eq('[2e] 真的不在了仍然记 ok', q6.state, 'ok');
  has('[2e] 措辞说清是「本来就不在」', q6.message, '不在了');

  /* Meta 把三种可能写在一句里时，不能替它选「对象没了」 —— 判 fail 比判成功安全。 */
  const q7 = await once(400, JSON.stringify({
    error: {
      code: 100, error_subcode: 33,
      message: 'Unsupported get request. Object does not exist, cannot be loaded due to missing permissions, or does not support this operation',
    },
  }));
  eq('[2e] 三选一的歧义句判失败', q7.state, 'fail');
  eq('[2e] 歧义句不算「已删掉」', q7.message.includes('不在了'), false);
}

// ───────────────────────────── [2f] 响应形态：还有哪些能骗过「已删掉」
{
  console.log('[2f] 响应形态（网络层 / 非 JSON / 空 body / 没有状态码）');
  const once6 = async (spec) => {
    const mod = bootChain(() => spec);
    return mod.removeOne('tk', '102', { blocked: false }, 'act_7');
  };

  /* 网络层抛的文案里带 not found —— 对象在不在根本不知道，只能判失败 */
  const n1 = await once6({ throw: new TypeError('endpoint not found') });
  eq('[2f] 网络层文案带 not found 不算已删', n1.state, 'fail');
  eq('[2f] 网络层文案带 not found 不写成「不在了」', n1.message.includes('不在了'), false);

  const n2 = await once6({ throw: new TypeError('Failed to fetch') });
  eq('[2f] 普通网络失败是失败', n2.state, 'fail');

  /* 404 回一页 HTML，正文里写着 route not found —— 不是 JSON，也不是对象状态 */
  const n3 = await once6({ status: 404, body: '<html><body>route not found</body></html>' });
  eq('[2f] 404 的 HTML 页不算已删', n3.state, 'fail');

  /* 200 配空 body：2xx 的空正文是合法的（204 就长这样），得算成功 */
  const n4 = await once6({ status: 200, body: '' });
  eq('[2f] 200 + 空正文算成功', n4.state, 'ok');
  const n4b = await once6({ status: 204, body: '' });
  eq('[2f] 204 空正文也算成功', n4b.state, 'ok');

  /* 200 配非对象 body：看不出成没成，不能算成功 */
  const n5 = await once6({ status: 200, body: '[{"success":false}]' });
  eq('[2f] 200 + 数组 body 不算成功', n5.state, 'fail');
  const n6 = await once6({ status: 200, body: '{}' });
  eq('[2f] 200 + 空对象 body 不算成功', n6.state, 'fail');
  const n7 = await once6({ status: 200, body: 'null' });
  eq('[2f] 200 + null body 不算成功', n7.state, 'fail');

  /* 响应对象上没有 status：判不了成败 */
  const n8 = await once6({ noStatus: true, body: JSON.stringify({ success: true }) });
  eq('[2f] 没有状态码不算成功', n8.state, 'fail');

  /* 503 的正文恰好是 route not found：状态码在先，文案不作数 */
  const n9 = await once6({ status: 503, body: JSON.stringify({ error: { message: 'route not found' } }) });
  eq('[2f] 503 + route not found 是失败', n9.state, 'fail');

  /* ── 下面四条是「变异全绿」补的 ──────────────────────────────────
     把 isGone 正则里的 not found 加回去、把 graph 的 HTML 拦截删掉、
     把 error 折对象的判据删掉，这三种改动之前跑 228 项**一条都不红**：
       · 404 只测过 HTML（先被 BAD_RESPONSE 拦了），从没测过 JSON 路由错误；
       · 200 只测过空正文（合法），从没测过 200 配一页 HTML；
       · 429 只测过 {"error":{"message":...}}，从没测过 error 是数字。
     一条一条钉住，别再让这三处变成只写在注释里的规矩。 */

  /* 404 + JSON 路由错误：状态码是 4xx，isGone 第三段故意不否 4xx，全靠第六段正则。
     正则里只要还有 not found，这条就会被记成「本来就不在了」。 */
  const r404 = await once6({ status: 404, body: JSON.stringify({ error: { code: 100, message: 'route not found' } }) });
  eq('[2f] 404 + JSON 路由错误 是失败', r404.state, 'fail');
  eq('[2f] 404 + JSON 路由错误 不写成「不在了」', r404.message.includes('不在了'), false);

  /* 400 + Backend route not found（code 2）：换个说法，同样的坑 */
  const rBackend = await once6({ status: 400, body: JSON.stringify({ error: { code: 2, message: 'Backend route not found' } }) });
  eq('[2f] 400 + Backend route not found 是失败', rBackend.state, 'fail');
  eq('[2f] 400 + Backend route not found 不写成「不在了」', rBackend.message.includes('不在了'), false);

  /* 200 + HTML：最危险的一条。删掉 graph 的 HTML 拦截之后，2xx 解析失败会走
     「空正文」分支，g() 直接 return {} —— 一条**没删掉**的广告被记成「已删除」，
     批次还把 ok 加一，用户看到的是全绿。 */
  const rHtml = await once6({ status: 200, body: '<html><body>route not found</body></html>' });
  eq('[2f] 200 + HTML 是失败（不是 2xx 就必然成功）', rHtml.state, 'fail');
  eq('[2f] 200 + HTML 不写成「已删除」', rHtml.message === '已删除', false);
  has('[2f] 200 + HTML 说清打到了 HTML', rHtml.message, 'HTML');

  /* 429 + {"error":123}：error 是数字时，errOf 会给数字写 d.code 抛 TypeError，
     用户只看到「123」。要求折成对象后给一句人话。
     注意这里**必须抛**而不是记单条失败：429 是闸门（removeOne 里 isGate 先抛），
     整批要停下来 —— 一条接一条撞限流只会把恢复时间往后推。 */
  let rNum = null;
  try { rNum = await once6({ status: 429, body: JSON.stringify({ error: 123 }) }); }
  catch (e) { rNum = { state: 'throw', message: String(e && e.message) }; }
  eq('[2f] 429 + error 是数字 整批停（不是记一条失败）', rNum.state, 'throw');
  has('[2f] 429 + error 是数字 文案说清只有错误码', rNum.message, '没有文字说明');
  eq('[2f] 429 + error 是数字 文案不能只是「123」', rNum.message.trim() === '123', false);
}

// ───────────────────────────── [3] onlyDigits
{
  console.log('[3] 公示字段只要数字');
  const m = boot().mod;
  deep('[3] 两个都给数字', m.onlyDigits('123', '456'), { universal_beneficiary: '123', universal_payer: '456' });
  deep('[3] 只给受益方', m.onlyDigits('123', ''), { universal_beneficiary: '123' });
  deep('[3] 只给付款方', m.onlyDigits(null, '456'), { universal_payer: '456' });
  deep('[3] 都不给就是空对象', m.onlyDigits('', ''), {});
  deep('[3] 名字不写进去（有字母）', m.onlyDigits('某某公司', '某某公司'), {});
  deep('[3] 数字里夹字母也不写', m.onlyDigits('12a3', '45-6'), {});
  deep('[3] 两头空格 trim 掉还能用', m.onlyDigits(' 789 ', ' 012 '), {
    universal_beneficiary: '789',
    universal_payer: '012'
  });
  deep('[3] undefined 当空', m.onlyDigits(undefined, undefined), {});
  deep('[3] 数字类型也行', m.onlyDigits(123, 456), { universal_beneficiary: '123', universal_payer: '456' });
  deep('[3] 小数不算（有小数点）', m.onlyDigits('12.5', ''), {});
}

// ───────────────────────────── [4] startJob
{
  console.log('[4] 开一批删除');
  const b = boot({ JOB: null });
  const r0 = b.mod.startJob({ ids: [] });
  eq('[4] 没有 id 不开', r0.ok, false);
  eq('[4] 说清没东西可删', r0.error, '没有要删的广告');
  const r0b = b.mod.startJob({});
  eq('[4] 连 ids 都没有也不开', r0b.ok, false);

  const b2 = boot({ JOB: { finished: false, done: 1, total: 3 } });
  const r2 = b2.mod.startJob({ ids: ['a'] });
  eq('[4] 上一批没跑完不开', r2.ok, false);
  has('[4] 说清跑到哪了', r2.error, '上一批还没跑完（1/3）');

  const b3 = boot({ JOB: { finished: true } });
  const r3 = b3.mod.startJob({ ids: ['900001', null, '900002', ''], token: 'T', acts: { 900001: '111' } });
  eq('[4] 正常开起来', r3.ok, true);
  ok('[4] 回 runId', typeof r3.runId === 'string' && r3.runId.length > 0);
  const J = b3.mod.getJOB();
  deep('[4] 假值被过滤掉', J.ids, ['900001', '900002']);
  eq('[4] total 按过滤后算', J.total, 2);
  deep('[4] results 先占位', J.results.length, 2);
  /* startJob 起手就把两个 worker 拉起来了，它们同步跑到 removeOne 的 await 才停，
     所以此刻 running 已经是 2 —— 但一条都还没算完成 */
  eq('[4] 起手就跑起来了（两条 worker）', J.running, 2);
  eq('[4] 一条都还没算完成', J.done, 0);
  eq('[4] ok/fail/repaired 都是零', J.ok + J.fail + J.repaired, 0);
  eq('[4] 没停', J.stopped, false);
  eq('[4] 没完成', J.finished, false);
  deep('[4] id→户 映射照抄', J.acts, { 900001: '111' });

  const b4 = boot({});
  b4.mod.startJob({ ids: ['1'], acts: 'not-an-object' });
  deep('[4] acts 不是对象就当空', b4.mod.getJOB().acts, {});

  const b5 = boot({});
  b5.mod.startJob({ ids: ['1'] });
  ok('[4] 没给 runId 自己造一个', /^r/.test(b5.mod.getJOB().runId));
  eq('[4] 记了开始时间', typeof b5.mod.getJOB().startedAt, 'number');
}

// ───────────────────────────── [5] runJob
{
  console.log('[5] 跑一批删除（本轮）');
  const run = async (o) => {
    const b = boot(o);
    const JOB = {
      ids: o.ids,
      total: o.ids.length,
      done: 0,
      ok: 0,
      fail: 0,
      running: 0,
      repaired: 0,
      results: new Array(o.ids.length),
      stopped: false,
      finished: false,
      startedAt: 1700000000000,
      acts: o.acts || {}
    };
    b.mod.setJOB(JOB);
    if (o.stopBefore) JOB.stopped = true;
    await b.mod.runJob({
      ids: o.ids,
      token: 'T',
      concurrency: o.concurrency,
      acts: o.acts || {},
      context: o.context || {}
    });
    return { b: b, JOB: b.mod.getJOB() };
  };

  const { b, JOB } = await run({
    ids: ['a', 'b', 'c'],
    removeOne: async (t, id) => ({ id: id, state: 'ok' })
  });
  eq('[5] 三条都删成', JOB.ok, 3);
  eq('[5] 没有失败', JOB.fail, 0);
  eq('[5] 跑完了', JOB.finished, true);
  eq('[5] 收尾 running 归零', JOB.running, 0);
  deep('[5] 每条结果按序号放', JOB.results.map((r) => r.id), ['a', 'b', 'c']);
  ok('[5] 每条都发了 item 广播', b.calls.emit.filter((x) => x.phase === 'item').length === 3);
  ok('[5] 还发了 delete 汇总', b.calls.emit.some((x) => x.phase === 'delete' && x.finished === true));

  /* 映射存进 JOB 只是一半 —— 真发删除时得把户号一起带下去。
     原来替身是 `async (t, id) => ...`、不看第四个实参，于是
     `removeOne(job.token, id, guard, actMap[id] || '')` 里的 actMap 手误成 `''`
     照样全绿（codex B2）。这里用记录实参的替身直接看透传。 */
  {
    const seen = [];
    const { b: bp } = await run({
      ids: ['900001', '900002'],
      acts: { 900001: '111', 900002: '222' },
      removeOne: async (t, id, guard, act) => { seen.push({ id: id, act: act }); return { id: id, state: 'ok' }; }
    });
    deep('[5] 发删除时把户号透传下去', seen, [{ id: '900001', act: '111' }, { id: '900002', act: '222' }]);
    eq('[5] 两条都跑完了', bp.calls.emit.filter((x) => x.phase === 'item').length, 2);
  }

  const { JOB: JB } = await run({
    ids: ['a', 'b'],
    removeOne: async (t, id) => {
      if (id === 'a') {
        const e = new Error('368 了');
        e.code = 'TEMP_BLOCKED';
        throw e;
      }
      return { id: id, state: 'ok' };
    }
  });
  eq('[5] 撞限流后整批停下', JB.stopped, true);
  eq('[5] 记下被限流的原因', JB.blocked, '368 了');
  eq('[5] 撞上那条记成失败', JB.fail, 1);

  /* 令牌失效：整批用同一枚 token（run() 里传的 'T'），令牌一掉，后面每一条都必然
     以同样的方式失败。改之前这里会把 5 条全发完、5 条全记失败，界面上看起来像
     「这个账户的广告全都删不掉」，真正的原因（授权过期）反而被埋在里面。
     鲸投删除链 0.99.66 修的是同一个洞。 */
  {
    const seen = [];
    const { JOB: JT, b: bt } = await run({
      ids: ['t1', 't2', 't3', 't4', 't5'],
      /* 用 1 并发测严格语义：并发 10 时前 5 条会同时起跑，挡不住「在途的」，
         那属于并发的固有代价，不该拿它来测「闸门生不生效」。 */
      concurrency: 1,
      removeOne: async (t, id) => {
        seen.push(id);
        const e = new Error('Error validating access token: Session has expired');
        e.detail = { code: 190, error_subcode: 463 };
        throw e;
      }
    });
    deep('[5] 令牌失效只发第一条，不再往下烧', seen, ['t1']);
    eq('[5] 令牌失效整批停下', JT.stopped, true);
    eq('[5] 其它四条没被记成同一种失败', JT.fail, 1);
    ok('[5] 停批原因里写的是授权失效', /授权已失效/.test(String(JT.blocked)));
    ok('[5] 令牌那条文案不能借用「等 30～60 分钟」', !/30～60|30-60/.test(String(JT.blocked)));
    /* JOB.blocked 是「整批为什么停」，item 的 message 是「这一条为什么没删掉」，
       两处都得是人话 —— 只钉住一个，另一处改成 Meta 原文照样全绿。 */
    const firstMsg = String((JT.results[0] && JT.results[0].message) || '');
    ok('[5] 那一条自己的 message 也说授权失效', /授权已失效/.test(firstMsg));
    ok('[5] 那一条自己的 message 也不许说等 30～60 分钟', !/30～60|30-60/.test(firstMsg));
    eq('[5] 结果里标出这是令牌问题', JT.results[0] && JT.results[0].token, true);
    eq('[5] 结果里不把它算成配额', JT.results[0] && JT.results[0].quota, false);
  }

  /* 反过来钉住边界：瞬时错误（code 1）不该被当成闸 —— 它重试几次就过去了，
     整批停下会让剩下九条本来能删的跟着白等。 */
  {
    const seen = [];
    const { JOB: JX } = await run({
      ids: ['x1', 'x2', 'x3'],
      removeOne: async (t, id) => {
        seen.push(id);
        const e = new Error('An unknown error occurred');
        e.detail = { code: 1 };
        throw e;
      }
    });
    eq('[5] 瞬时错误三条都试过', seen.length, 3);
    eq('[5] 瞬时错误不停批', JX.stopped, false);

  /* 并发挡不住「已经在途的」，但必须挡住「撞闸之后的下一轮」。
     20 条、并发 10：第一批 10 条撞令牌，剩下的 10 条一条都不该再发。 */
  {
    const seen = [];
    const ids = [];
    for (let n = 1; n <= 20; n++) ids.push('p' + n);
    const { JOB: JP } = await run({
      ids: ids,
      concurrency: 10,
      removeOne: async (t, id) => {
        seen.push(id);
        const e = new Error('Error validating access token');
        e.detail = { code: 190 };
        throw e;
      }
    });
    ok('[5] 撞闸后不再开新的一轮（10 条在途，后 10 条不发）', seen.length === 10);
    eq('[5] 剩下的没被记成失败', JP.fail, 10);

  /* 停批原因必须活过弹窗重开：只在收尾那条广播里带一次是不够的，
     用户关了弹窗再打开走的是 jobState → snapshot()。以前 snapshot 里
     根本没有 blocked 这个键，界面上只剩「完成：成功 0 / 20」。 */
  {
    const { b: bs } = await run({
      ids: ['s1', 's2'],
      concurrency: 1,
      removeOne: async () => {
        const e = new Error('Error validating access token');
        e.detail = { code: 190 };
        throw e;
      }
    });
    const snap = bs.mod.snapshot();
    ok('[5] jobState 里带得出停批原因', /授权已失效/.test(String(snap.job.blocked)));
    eq('[5] jobState 里能认出这是令牌问题', snap.job.tokenDead, true);
    eq('[5] 停批也确实标了 stopped', snap.job.stopped, true);
  }
    eq('[5] 整批标成停下', JP.stopped, true);
  }
  }

  const { b: b3, JOB: JC } = await run({
    ids: ['a', 'b'],
    concurrency: 1,
    removeOne: async (t, id) => {
      if (id === 'a') throw new Error('普通错误');
      return { id: id, state: 'ok' };
    }
  });
  eq('[5] 普通错误不算限流', JC.stopped, false);
  eq('[5] 普通错误记一条失败', JC.fail, 1);
  eq('[5] 后面的继续跑', JC.ok, 1);
  has('[5] 失败原因带原文', JC.results[0].message, '普通错误');
  void b3;

  /* 并发上限 */
  let peak = 0;
  let live = 0;
  const { JOB: JD } = await run({
    ids: ['1', '2', '3', '4', '5', '6', '7', '8'],
    concurrency: 3,
    removeOne: async (t, id) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setImmediate(r));
      live--;
      return { id: id, state: 'ok' };
    }
  });
  ok('[5] 并发不超过设定的 3（实际峰值 ' + peak + '）', peak <= 3);
  eq('[5] 八条都跑完', JD.ok, 8);

  let peak2 = 0;
  let live2 = 0;
  const many = Array.from({ length: 30 }, (_, i) => String(i + 1));
  const { JOB: JE } = await run({
    ids: many,
    concurrency: 99,
    removeOne: async (t, id) => {
      live2++;
      peak2 = Math.max(peak2, live2);
      await new Promise((r) => setImmediate(r));
      live2--;
      return { id: id, state: 'ok' };
    }
  });
  ok('[5] 并发填 99 也只开 14 个（实际峰值 ' + peak2 + '）', peak2 <= 14, '峰值 ' + peak2);
  eq('[5] 三十条都跑完', JE.ok, 30);

  const { JOB: JF } = await run({
    ids: ['1'],
    removeOne: async (t, id) => ({ id: id, state: 'ok', repaired: true })
  });
  eq('[5] 救援成功的计数', JF.repaired, 1);

  const { JOB: JG } = await run({
    ids: ['1'],
    removeOne: async () => ({ id: '1', state: 'fail', message: '删不掉' })
  });
  eq('[5] 返回失败也计入 fail', JG.fail, 1);
  eq('[5] 失败不算 ok', JG.ok, 0);

  const { JOB: JK } = await run({
    ids: ['1', '2', '3'],
    stopBefore: true,
    removeOne: async (t, id) => ({ id: id, state: 'ok' })
  });
  eq('[5] 已经点了停止就一条都不跑', JK.ok + JK.fail, 0);
  eq('[5] 但收尾还是要走完', JK.finished, true);

  /* 占位创意清理 */
  const PH = { byAct: { '111': 'ph1', '222': 'ph2' } };
  const { b: bh } = await run({ ids: ['1'], PH: PH, removeOne: async (t, id) => ({ id: id, state: 'ok' }) });
  deep('[5] 占位创意用完清空', PH.byAct, {});
  /* 只数次数是不够的：把 method 从 DELETE 手误成 POST、或者把 act 传空，
     次数照样是 2。要读实参。 */
  deep('[5] 第一条占位创意按 DELETE + 自己的户发',
    { method: (bh.calls.g[0] || [])[2] && bh.calls.g[0][2].method, act: (bh.calls.g[0] || [])[2] && bh.calls.g[0][2].act },
    { method: 'DELETE', act: '111' });
  deep('[5] 第二条占位创意按 DELETE + 自己的户发',
    { method: (bh.calls.g[1] || [])[2] && bh.calls.g[1][2].method, act: (bh.calls.g[1] || [])[2] && bh.calls.g[1][2].act },
    { method: 'DELETE', act: '222' });

  const PH2 = { byAct: { '111': 'ph1' } };
  const { b: bi } = await run({
    ids: ['1'],
    PH: PH2,
    removeOne: async () => {
      const e = new Error('限流');
      e.code = 'TEMP_BLOCKED';
      throw e;
    }
  });
  eq('[5] 被限流就不补删占位创意', bi.calls.g.length, 0);

  const PH3 = { byAct: { '111': 'ph1' } };
  const { b: bj, JOB: JJ } = await run({
    ids: ['1'],
    PH: PH3,
    blockedLeft: (a) => a === '111',
    removeOne: async (t, id) => ({ id: id, state: 'ok' })
  });
  eq('[5] 该户已被限流的占位创意留着', bj.calls.g.length, 0);
  has('[5] 并在汇总里说清', JJ.blocked, '已被限流，占位创意先留着');
}

// ───────────────────────────── [6] 守护
{
  console.log('[6] 守护');
  has('[6] keepAlive 的检查间隔是 20 秒', FNS[0], '}, 20000)');
  has('[6] keepAlive 的超时阈值是 60 秒', FNS[0], '> 60000');
  has('[6] errOf 的 368 子码', FNS[1], '3252001');
  has('[6] errOf 落成 TEMP_BLOCKED', FNS[1], "e.code = 'TEMP_BLOCKED'");
  has('[6] onlyDigits 用纯数字正则', FNS[2], '/^\\d+$/');
  has('[6] startJob 判上一批', FNS[4], 'if (JOB && !JOB.finished)');
  has('[6] runJob 并发上限 14', FNS[3], '14)');
  has('[6] runJob 每轮复查 stopped', FNS[3], 'if (JOB.stopped || blocked) break;');
  has('[6] runJob 收尾清空占位表', FNS[3], 'PLACEHOLDER.byAct = {};');
  eq('[6] runJob 是 async', FNS[3].indexOf('async function runJob') === 0, true);

  /* 配额这条容易回退：Meta 原话带 try again，只要 isTransient 先于配额判断，
     删除链就会当成限流重试 3 次。三条守护钉住「先认码、再谈重试」。 */
  has('[6] errOf 把 80004 折成 QUOTA_EXHAUSTED', FNS[1], "Number(d.code) === 80004");
  has('[6] isQuotaExhausted 认 detail.code 80004', FNS[5], 'return Number(d.code) === 80004;');
  eq('[6] isTransient 先判配额', FNS[6].indexOf('isQuotaExhausted(e)') > -1
    && FNS[6].indexOf('isQuotaExhausted(e)') < FNS[6].indexOf('rate|limit'), true);
  /* 判据必须按错误本身判（isQuotaExhausted / isAccountBlocked），不能只看 e.code：
     救援链里拿到的可能是还没经过 errOf 规范化的原始响应，e.code 是空的。
     现在统一收进 isGate，runJob 只认它一个。 */
  has('[6] runJob 用 isGate 判停批（含救援链里的封禁）', FNS[3], 'if (isGate(e))');
  has('[6] runJob 没退回去只看 e.code', FNS[3].indexOf("e.code === 'TEMP_BLOCKED' || isQuotaExhausted(e)") < 0, true);
  has('[6] runJob 标出这一条是配额', FNS[3], 'var isQuota = isQuotaExhausted(e)');
  has('[6] runJob 用 isQuota 标结果', FNS[3], 'quota: isQuota');
  /* removeOne 不进 BODY（测试用桩替换它），所以这两条查整份源码 */
  has('[6] removeOne 有一条配额分支', text, "qe.code = 'QUOTA_EXHAUSTED'");
  has('[6] removeOne 撞闸重抛真实错误', text, 'guard.blockedError');

  /* 救援链的每个 catch 都要过 isGate。写漏一处就是「吞掉一次封禁、接着发下一条」——
     补公示那段曾经就是无条件 `catch (e) { acct = null; }`（codex 第八轮探针）。 */
  has('[6] 补公示读不到账户默认时不吞封禁', text, 'if (isGate(e)) throw e;\n        acct = null;');
  has('[6] 换创意救援失败也过同一道闸', text, 'if (isGate(e2)) throw e2;');
  has('[6] worker 用同一条闸判停批', FNS[3], 'if (isGate(e))');
  has('[6] isGate 认三种显式 code', FNS[9],
    "e.code === 'TEMP_BLOCKED' || e.code === 'QUOTA_EXHAUSTED'");
  has('[6] isGone 不把限流当已删', FNS[8], "e.code === 'RATE_LIMITED'");
  has('[6] isGone 排除 17/32/613', FNS[8], 'Number(d.code) === 17');
  has('[6] isGone 不把 5xx 当已删', FNS[8], 'Number(e.status) >= 500');
  has('[6] isGone 把三选一的歧义句排除掉', FNS[8], 'does not support this operation');
  has('[6] isGone 也排除只提缺权限的句子', FNS[8], 'missing permissions');
  has('[6] isGone 认得我们自己判的失败码', FNS[8], "e.code === 'NOT_SUCCESS'");
  /* 这条是 codex 上一轮点名的「全绿盲区」：把 errOf 里那行删掉，201 条没有一条会红。
     单独加一条源码断言兜住 —— 它没有行为断言能够覆盖（[2e] 的 503+{} 缺文案）。 */
  has('[6] errOf 把状态码传给下游', FNS[1], 'e.status = Number(r.status)');
  has('[6] 换创意的 swap 失败也先过闸', text, 'if (isGate(e)) throw e;\n      if (!/广告主|advertiser/i.test(say)) throw e;');
  has('[6] 重删循环也先过闸', text, 'if (isGate(e3)) throw e3;');
  has('[6] 收尾删占位创意撞闸也停手', text, 'if (isGate(e)) { blocked = blocked || e;');
  has('[6] removeOne 撞闸先抛再判 gone', text, 'if (isGate(e)) throw e;\n        if (isGone(e))');
  has('[6] 写请求 200 + success:false 不算成功', text, 'suc === false');
  has('[6] success 写成字符串 false 也算失败', text, "suc === 'false'");
  has('[6] success 写成 0 也算失败', text, 'suc === 0');
  has('[6] 写请求回空对象/null/数组都算没办成', FNS[8].length > 0 && text.indexOf("ne.code = 'BAD_BODY'") > -1, true);
  /* graph 自己那一层：429 正文常常是 {}，不拦就等于把没删掉的记成成功。
     [2d] 走真函数验行为，这里钉住源码，防它被顺手删掉。 */
  has('[6] graph 拦掉非 2xx', FNS[11], 'if (res.status < 200 || res.status >= 300)');
  has('[6] graph 的 429 落成 RATE_LIMITED', FNS[11], "code: is429 ? 'RATE_LIMITED'");

  /* isGone 的最后一行正则里**不许出现 not found**。
     注释里写满了 not found（那是踩坑记录，要留着），所以只查 return 那一行。 */
  const gTail = (FNS[8].match(/return \/[^\n]*\/i?\.test\(msg\)/) || [''])[0];
  eq('[6] isGone 的正则里没有 not found', /not found/.test(gTail), false);
  has('[6] isGone 的正则认 does not exist', gTail, 'does not exist');
  has('[6] isGone 的正则认 unknown object', gTail, 'unknown object');

  /* 2xx 也要能认出「这不是 Graph 在回答」。删掉这条，200 + HTML 会被当成功。 */
  has('[6] graph 把 2xx 的 HTML 正文当失败', FNS[11], 'charAt(0) === "<"');
  has('[6] graph 的 HTML 拦截在解析 JSON 之前', FNS[11],
    FNS[11].indexOf('charAt(0) === "<"') < FNS[11].indexOf('JSON.parse'));

  /* error 不是对象时要折成对象，否则 errOf 给数字写属性会抛 TypeError。 */
  has('[6] graph 把非对象的 error 折成对象', FNS[11], 'typeof js.error !== "object"');
  has('[6] 数字 error 给人话文案', FNS[11], '没有文字说明');
}
