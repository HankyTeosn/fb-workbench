/* 06/content.js 的令牌读取链（tokenFromLocalStorage / tokensFromPerformance /
   tokensFromInlineScripts / tokensFromPage / fp / candidateTokens / probeToken /
   getToken / tokenInfo / isVersionError / sendToBackground）

   这层错了是什么样：
   - 只读 localStorage 不读页面 → 新版 Ads Manager 早就不往 localStorage 写了，报「没露出令牌」
   - 读了不探活 → 拿一个过期令牌往下跑，560 条广告全报 err190，用户以为号被封
   - 探活把 368 当「令牌坏了」→ 提示「重新登录」，实际是账户级封锁，等几十分钟就好
   - 去重漏了 → 同一个令牌试三遍，每次多等一个来回
   - sendToBackground 超时不给够 → 建创意那种大请求被客户端先放弃，整条广告卡在「结果未知」
*/
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) pass++;
  else fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) pass++;
  else fails.push(name + '：期望 ' + w + '，实际 ' + g);
}

/* 按花括号配平切出一个函数（含 async / function 两种写法） */
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  const start = i;
  for (; i < SRC.length; i++) {
    const ch = SRC[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return SRC.slice(at, i + 1);
    }
  }
  throw new Error('花括号没配平：' + signature + ' @' + start);
}

const FILES = [
  /* 写缓存的统一入口。readOauthRecord 现在末尾调它，不切片就 ReferenceError。
     顺序也要对：它定义在 readOauthRecord 之前，切出来也得排在前面。 */
  'function commitOauthRecord(seq, rec, known) {',
  'function tokenFromLocalStorage() {',
  'function tokensFromPerformance() {',
  'function tokensFromInlineScripts() {',
  'async function tokensFromPage() {',
  'function fp(token) {',
  'async function candidateTokens() {',
  'async function probeToken(token, version) {',
  'async function readOauthRecord(retried, fresh) {',
  'async function oauthToken(fresh) {',
  'function forgetOauthToken(dead) {',
  'async function pickOauthOnly() {',
  'async function getTokenEx(retried) {',
  'async function getToken(retried) {',
  'function tokenInfo() {',
  'function isVersionError(js) {',
  'function sendToBackground(payload, timeout, guard) {',
];

/* 单行常量：从 `const X = ...;` 切到行尾分号。
   必须从源码切，不能手抄 —— 手抄的副本改了源码也不会变，守护就只能靠 [12] 那几条正则。 */
function sliceConst(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到常量：' + signature);
  const end = SRC.indexOf(';', at);
  if (end < 0) throw new Error('常量没找到分号：' + signature);
  return SRC.slice(at, end + 1);
}

const BODY = [
  'var VERSIONS = ["v21.0", "v20.0", "v19.0"];',
  'var HOST = "https://graph.facebook.com/";',
  'var apiVersion = "";',
  sliceConst('const TOKEN_IN_URL'),
  'var tokenCache = null;',
  'var probeLog = [];',
  /* readOauthRecord 的缓存变量声明在函数外面，切函数切不到，得单独带上。 */
  'var oauthRecCache = null;',
  'var oauthRecCachedAt = 0;',
  /* commitOauthRecord 用到的两个计数器与「读没读到」标记，与产品同名同形。 */
  'var oauthReadSeq = 0;',
  'var oauthWroteSeq = 0;',
  'var oauthRecKnown = false;',
  /* oauthRecKnown 分的是「读到了但是空」和「根本没读到」，两个结论不一样；
     oauthDeadToken 记的是被 190 判死的那一枚，不清它就会一直重试死令牌。 */
  'var oauthRecKnown = false;',
  "var oauthDeadToken = '';",
  /* lastOauthToken 记「上一次从长期令牌那条路取出来的那一枚」，
     用来区分某个 190 说的是不是长期令牌（页面令牌撞 190 不该写 oauthDeadToken）。
     oauthGen 是读记录的代数，防止迟到的旧回包把新令牌缓存盖回去。 */
  "var lastOauthToken = '';",
  'var oauthGen = 0;',
  sliceConst('const OAUTH_REC_CACHE_MS'),
].concat(FILES.map(sliceFn)).join('\n');

/* ---- 假环境 ---- */
const LONG = 'EAAB' + 'x'.repeat(40);        // 44 字符，够长
const LONG2 = 'EAAC' + 'y'.repeat(30);

function mkEnv(o) {
  const cfg = Object.assign({
    ls: null,            // { 键: 值 } 或 null（表示 localStorage 抛错）
    resources: [],       // [{ name }]
    scripts: [],         // [{ textContent }]
    send: null,          // (payload, opts) => Promise
    perfThrows: false,
    oauth: null,         // { token, expiresAt } —— 模拟 chrome.storage 里存着的 OAuth 令牌
    noStorage: false,    // true = 模拟离屏文档（没有 chrome.storage）
    bgRecord: null,      // 后台 oauthToken 指令回的 record（离屏文档走这条）
  }, o || {});
  const calls = { send: [], lsGet: [] };
  const win = {
    localStorage: {
      getItem(k) {
        calls.lsGet.push(k);
        if (cfg.ls === null) throw new Error('SecurityError');
        return Object.prototype.hasOwnProperty.call(cfg.ls, k) ? cfg.ls[k] : null;
      },
    },
  };
  const perf = {
    getEntriesByType(t) {
      if (cfg.perfThrows) throw new Error('no performance');
      if (t !== 'resource') return [];
      return cfg.resources;
    },
  };
  const doc = {
    querySelectorAll(sel) {
      if (String(sel).indexOf('script') < 0) return [];
      return cfg.scripts;
    },
  };
  const sendDefault = (payload, opts) => {
    calls.send.push({ payload, opts });
    /* 后台代读令牌那条指令，默认按 cfg.bgRecord 回 —— 离屏文档没有 storage，
       只能走这条路。别的指令照旧回一个空 data。 */
    if (payload && payload.type === 'oauthToken') {
      return Promise.resolve({ ok: true, record: cfg.bgRecord || null });
    }
    return Promise.resolve({ ok: true, data: {} });
  };
  const fn = new Function('window', 'performance', 'document', 'self', 'chrome', 'location',
    BODY + '\n; return { apiVersion: () => apiVersion, setVersion: (v) => { apiVersion = v; },'
    + ' tokenFromLocalStorage, tokensFromPerformance, tokensFromInlineScripts, tokensFromPage, fp,'
    + ' candidateTokens, probeToken, getToken, oauthToken, tokenInfo, isVersionError, sendToBackground,'
    + ' setSend: (f) => { sendToBackground = f; },'
    + ' cache: () => tokenCache, setCache: (c) => { tokenCache = c; },'
    + ' forget: forgetOauthToken, oauthKnown: () => oauthRecKnown, dead: () => oauthDeadToken,'
    + ' log: () => probeLog, sent: () => calls.send };');
  /* chrome 桩只服务 oauthToken()：cfg.oauth 有值就当本地存着那个令牌，
     没有就当从没授权过 —— 这样老用例（走页面扒令牌那条路）行为不变。
     cfg.noStorage 模拟离屏文档：那边 Object.keys(chrome) 只有
     [csi, loadTimes, runtime]，压根没有 storage。 */
  const chromeStub = cfg.noStorage ? { runtime: { sendMessage() { } } } : {
    storage: {
      local: {
        async get(k) { return cfg.oauth ? { [k]: cfg.oauth } : {}; },
        async set() { },
        async remove() { },
      },
    },
  };
  const api = fn(win, perf, doc, {
    FBKit: cfg.send ? { sendBg: cfg.send } : (cfg.noKit ? undefined : { sendBg: sendDefault }),
  }, chromeStub, { protocol: 'https:' });
  return { api, cfg, calls, win };
}

console.log('[1] tokenFromLocalStorage：五个键按序、长度要过 20');
{
  {
    const { api, calls } = mkEnv({ ls: { __accessToken: LONG } });
    check('[1] 第一个键命中', api.tokenFromLocalStorage(), LONG);
    check('[1] 命中后就停，不再往下试', calls.lsGet, ['__accessToken']);
  }
  {
    const { api, calls } = mkEnv({ ls: { ACCESS_TOKEN: LONG } });
    check('[1] 前面的键为空时继续往下', api.tokenFromLocalStorage(), LONG);
    check('[1] 试了三个键', calls.lsGet, ['__accessToken', 'ACT_ACCESS_TOKEN', 'ACCESS_TOKEN']);
  }
  check('[1] 太短的不用（21 位才算）', mkEnv({ ls: { __accessToken: 'E' + 'x'.repeat(20) } }).api.tokenFromLocalStorage(), 'E' + 'x'.repeat(20));
  check('[1] 正好 20 位不算', mkEnv({ ls: { __accessToken: 'E' + 'x'.repeat(19) } }).api.tokenFromLocalStorage(), null);
  check('[1] 一个都没有', mkEnv({ ls: {} }).api.tokenFromLocalStorage(), null);
  check('[1] 无痕模式抛错时给 null（不冒出去）', mkEnv({ ls: null }).api.tokenFromLocalStorage(), null);
  {
    const { api, calls } = mkEnv({ ls: null });
    api.tokenFromLocalStorage();
    check('[1] 抛错时只试了第一个键', calls.lsGet, ['__accessToken']);
  }
}

console.log('[2] tokensFromPerformance：从资源地址里抠 access_token');
{
  {
    const { api } = mkEnv({
      resources: [
        { name: 'https://graph.facebook.com/v21.0/me?fields=id&access_token=' + LONG },
        { name: 'https://example.com/a.js' },
        { name: 'https://graph.facebook.com/v21.0/act_1/ads?access_token=' + LONG2 + '&limit=200' },
      ],
    });
    check('[2] 抠出两条（顺序按资源顺序）', api.tokensFromPerformance(), [
      { token: LONG, source: 'performance' },
      { token: LONG2, source: 'performance' },
    ]);
  }
  {
    const { api } = mkEnv({ resources: [{ name: 'https://x/?access_token=EAAtooShort' }] });
    check('[2] 太短的令牌不认（至少 23 位）', api.tokensFromPerformance(), []);
  }
  {
    const { api } = mkEnv({ resources: [{ name: 'https://x/?not_token=' + LONG }] });
    check('[2] 不是 access_token 参数的不认', api.tokensFromPerformance(), []);
  }
  {
    const { api } = mkEnv({ resources: [{ name: 'https://x/?access_token=' + LONG }] });
    check('[2] 大写开头必须是 EAA', api.tokensFromPerformance().length, 1);
    const r = mkEnv({ resources: [{ name: 'https://x/?access_token=' + 'XYZ' + 'z'.repeat(30) }] });
    check('[2] 不是 EAA 开头的不算', r.api.tokensFromPerformance(), []);
  }
  check('[2] 没有 performance 时给空数组（不抛）', mkEnv({ perfThrows: true }).api.tokensFromPerformance(), []);
  check('[2] 没有资源条目', mkEnv({ resources: [] }).api.tokensFromPerformance(), []);
}

console.log('[3] tokensFromInlineScripts：内联 script 里的 "access_token":"EAA…"');
{
  {
    const { api } = mkEnv({
      scripts: [
        { textContent: 'window.__cfg = {"access_token":"' + LONG + '","app_id":"1"}; // 够长够长够长够长够长' },
        { textContent: 'console.log(1)' },
      ],
    });
    check('[3] 抠出一条', api.tokensFromInlineScripts(), [{ token: LONG, source: 'inline' }]);
  }
  {
    /* 能匹配的最短文本 = `"access_token":"`（16 字符）+ 23 位令牌 + 结尾引号 = 正好 40。
       所以 `text.length < 40` 这个门槛永远拦不到任何能匹配的样本 —— 它是冗余防御，
       行为层测不出来，只由源码守护保证（和 2.5.101 里 pixelOf 的噪声过滤同一种情况）。
       这里把这条数学事实钉住，免得以后有人以为这条断言在测门槛。 */
    const shortest = '"access_token":"' + 'EAA' + 'x'.repeat(20) + '"';
    check('[3] 钉住：能匹配的最短文本正好 40 字符', shortest.length, 40);
    const { api } = mkEnv({ scripts: [{ textContent: shortest }] });
    check('[3] 40 字符的样本仍然收（门槛是 < 40 才跳）', api.tokensFromInlineScripts().length, 1);
  }
  {
    const { api } = mkEnv({ scripts: [{ textContent: 'a'.repeat(60) + ' no token here' }] });
    check('[3] 文本里没有 access_token 就跳过', api.tokensFromInlineScripts(), []);
  }
  {
    const { api } = mkEnv({
      scripts: [{ textContent: '{"access_token":"' + LONG + '"} and {"access_token":"' + LONG2 + '"} padding padding' }],
    });
    check('[3] 一条 script 里多个令牌全收（正则带 g）', api.tokensFromInlineScripts().length, 2);
  }
  {
    const { api } = mkEnv({ scripts: [{ textContent: '{"access_token": "' + LONG + '"} padding padding padding' }] });
    check('[3] 冒号后有空格也认', api.tokensFromInlineScripts().length, 1);
  }
  {
    const { api } = mkEnv({ scripts: [{ textContent: "{\"access_token\":'" + LONG + "'} padding padding padding" }] });
    check('[3] 单引号不认（Graph 那边是 JSON）', api.tokensFromInlineScripts(), []);
  }
}

console.log('[4] tokensFromPage：performance 在前，inline 在后');
{
  const { api } = mkEnv({
    resources: [{ name: 'https://g/?access_token=' + LONG }],
    scripts: [{ textContent: '{"access_token":"' + LONG2 + '"} padding padding padding padding' }],
  });
  await api.tokensFromPage().then((r) => {
    check('[4] 两条都在，performance 在前', r.map((x) => x.source), ['performance', 'inline']);
  });
}

console.log('[5] fp：只留前 6 位和长度');
{
  const { api } = mkEnv({});
  check('[5] 长令牌', api.fp(LONG), 'EAABxx…(44)');
  check('[5] 短令牌', api.fp('EAA'), 'EAA…(3)');
  check('[5] 空值', api.fp(''), '…(0)');
  check('[5] null 不抛', api.fp(null), '…(0)');
  ok('[5] 不含完整令牌', api.fp(LONG).indexOf('x'.repeat(10)) < 0);
}

console.log('[6] candidateTokens：localStorage 优先、去重、缺 source 给 page');
{
  {
    const { api } = mkEnv({ ls: { __accessToken: LONG }, resources: [{ name: 'https://g/?access_token=' + LONG2 }] });
    const r = await api.candidateTokens();
    check('[6] 两个来源', r.map((x) => x.source), ['localStorage', 'performance']);
    check('[6] 令牌顺序', r.map((x) => x.token), [LONG, LONG2]);
  }
  {
    const { api } = mkEnv({ ls: { __accessToken: LONG }, resources: [{ name: 'https://g/?access_token=' + LONG }] });
    check('[6] 同一个令牌只留一条（localStorage 那条）', await api.candidateTokens(), [{ token: LONG, source: 'localStorage' }]);
  }
  {
    const { api } = mkEnv({
      resources: [{ name: 'https://g/?access_token=' + LONG }, { name: 'https://h/?access_token=' + LONG }],
    });
    check('[6] 页面里重复的也去重', (await api.candidateTokens()).length, 1);
  }
  {
    const { api } = mkEnv({ scripts: [{ textContent: '{"access_token":"' + LONG + '"} padding padding padding' }] });
    check('[6] inline 来源', (await api.candidateTokens())[0].source, 'inline');
  }
  check('[6] 一个都没有给空数组', await mkEnv({ ls: {} }).api.candidateTokens(), []);
}

console.log('[7] probeToken：368 / 3252001 是账户封锁，不是令牌坏了');
{
  {
    const env = mkEnv({ send: () => Promise.resolve({ ok: true, data: {} }) });
    check('[7] 正常令牌', await env.api.probeToken(LONG, 'v21.0'), { ok: true });
  }
  {
    const env = mkEnv({ send: () => Promise.resolve({ ok: true, data: { error: { code: 368, message: 'blocked' } } }) });
    check('[7] code 368 当可用 + 标 blocked', await env.api.probeToken(LONG), { ok: true, blocked: true });
  }
  {
    const env = mkEnv({ send: () => Promise.resolve({ ok: true, data: { error: { code: 1, error_subcode: 3252001 } } }) });
    check('[7] subcode 3252001 也算封锁', await env.api.probeToken(LONG), { ok: true, blocked: true });
  }
  /* 80004 = 这个户的 Graph 额度用完了，令牌本身没坏。以前落进最后那条分支，
     界面显示「这个号没有广告接口权限，或令牌已过期」，人就被引去重新登录了。 */
  {
    const env = mkEnv({ send: () => Promise.resolve({ ok: true, data: { error: { code: 80004, message: 'There have been too many calls to this ad-account. Wait a bit and try again.' } } }) });
    check('[7] 80004 当可用 + 标 quota', await env.api.probeToken(LONG), { ok: true, quota: true });
  }
  {
    const env = mkEnv({ send: () => Promise.resolve({ ok: true, data: { error: { code: 190, message: 'Error validating access token' } } }) });
    check('[7] 过期令牌带原因', await env.api.probeToken(LONG), { ok: false, why: 'Error validating access token（code 190）' });
  }
  {
    const env = mkEnv({ send: () => Promise.resolve({ ok: false, error: '超时' }) });
    check('[7] 请求层失败', await env.api.probeToken(LONG), { ok: false, why: '超时' });
  }
  {
    const env = mkEnv({ send: () => Promise.resolve(null) });
    check('[7] 没回包', await env.api.probeToken(LONG), { ok: false, why: '请求失败' });
  }
  {
    const env = mkEnv({});
    await env.api.probeToken(LONG, 'v20.0');
    const p = env.calls.send[0].payload;
    check('[7] 探的是 me/adaccounts', p.path, 'me/adaccounts');
    check('[7] 版本照传', p.version, 'v20.0');
    check('[7] 只取一条', p.qs, { fields: 'id,account_status', limit: '1' });
    check('[7] 令牌照传', p.token, LONG);
  }
  {
    const env = mkEnv({});
    await env.api.probeToken(LONG);
    check('[7] 不给版本时用 v21.0', env.calls.send[0].payload.version, 'v21.0');
  }
}

console.log('[8] getToken：缓存、逐个探、全失败抛错');
{
  {
    const env = mkEnv({ ls: { __accessToken: LONG } });
    env.api.setCache({ token: 'cached', source: 'localStorage', verified: true });
    check('[8] 有验证过的缓存直接返回', await env.api.getToken(), 'cached');
    check('[8] 缓存命中时不发请求', env.calls.send.length, 0);
  }
  {
    const env = mkEnv({ ls: { __accessToken: LONG } });
    env.api.setCache({ token: 'unverified', source: 'localStorage', verified: false });
    await env.api.getToken();
    ok('[8] 没验证过的缓存不作数（还是去探了）', env.calls.send.length === 1, '发了 ' + env.calls.send.length + ' 次');
  }
  {
    const env = mkEnv({ ls: {} });
    let err = null;
    try { await env.api.getToken(); } catch (e) { err = e; }
    check('[8] 一个令牌都没有时的错误码', err && err.code, 'NO_TOKEN');
    ok('[8] 提示里说刷新 Ads Manager', err && err.message.indexOf('刷新一次 Ads Manager') >= 0, err && err.message);
  }
  {
    let n = 0;
    const env = mkEnv({
      ls: { __accessToken: LONG },
      resources: [{ name: 'https://g/?access_token=' + LONG2 }],
      send: () => {
        n++;
        return Promise.resolve(n === 1
          ? { ok: true, data: { error: { code: 190, message: 'expired' } } }
          : { ok: true, data: {} });
      },
    });
    check('[8] 第一个不行就试第二个', await env.api.getToken(), LONG2);
    check('[8] 试了两次', n, 2);
    check('[8] 缓存里记的是第二个', env.api.cache(), { token: LONG2, source: 'performance', verified: true });
    check('[8] 探活日志两条', env.api.log().map((x) => x.ok), [false, true]);
    ok('[8] 日志里只有指纹不是整串', env.api.log()[0].fp.indexOf('x'.repeat(10)) < 0, env.api.log()[0].fp);
  }
  {
    const env = mkEnv({
      ls: { __accessToken: LONG },
      send: () => Promise.resolve({ ok: true, data: { error: { code: 190, message: 'expired' } } }),
    });
    let err = null;
    try { await env.api.getToken(); } catch (e) { err = e; }
    check('[8] 全失败也是 NO_TOKEN', err && err.code, 'NO_TOKEN');
    ok('[8] 说的是「页面里的 1 个令牌都用不了」', err && err.message.indexOf('页面里的 1 个令牌都用不了') === 0, err && err.message);
    check('[8] 带上逐个探的详情', err && err.detail && err.detail.probe.length, 1);
  }
}

/* ── [8b] 有 OAuth 令牌时优先用它，不再去页面里扒 ─────────────────── */
console.log('[8b] 有 OAuth 令牌时优先用它');
{
  const OA = 'OAUTH' + 'z'.repeat(70);
  {
    const env = mkEnv({ oauth: { token: OA, expiresAt: Date.now() + 864e5 } });
    check('[8b] 直接用 OAuth 令牌', await env.api.getToken(), OA);
    check('[8b] 一次页面资源都没读', env.calls.lsGet.length, 0);
    check('[8b] 缓存标了来源 oauth', (env.api.cache() || {}).source, 'oauth');
    check('[8b] 探测记录只有 oauth 一条', env.api.log().length, 1);
    check('[8b] 没有去探页面的令牌（不发多余请求）', env.calls.send.length, 0);
  }
  {
    /* 过期了要静悄悄退回老路：不许抛错，用户还得能用 */
    const OLD = 'EXPIRED' + 'e'.repeat(70);
    const env = mkEnv({
      oauth: { token: OLD, expiresAt: Date.now() - 1000 },
      ls: { __accessToken: LONG },
    });
    const t = await env.api.getToken();
    ok('[8b] 过期的 OAuth 令牌不采用，退回页面令牌', t !== OLD, '拿到 ' + String(t).slice(0, 16) + '…');
    ok('[8b] 确实回去读了页面', env.calls.lsGet.length > 0, '读了 ' + env.calls.lsGet.length + ' 次');
  }
  {
    /* 只有 token 没有 expiresAt：等同于过期（宁可按老的走，也不拿一个不知道什么时候失效的东西长期用） */
    const env = mkEnv({ oauth: { token: OA }, ls: { __accessToken: LONG } });
    const t = await env.api.getToken();
    ok('[8b] 没记过期时间的不用', t !== OA);
  }
}

/* ── [8c] 离屏文档里没有 chrome.storage，只能问后台 ────────────────
   这条是用户真机撞出来的：面板一边显示「令牌有效 · 长期令牌」
   （那个读 popup 自己的 storage），一边显示「未拿到令牌」
   （那个在离屏里读 storage 失败 → 当成没令牌 → 抛 NO_TOKEN）。 */
console.log('[8c] 离屏文档：没有 chrome.storage 就问后台要');
{
  const OA = 'OAUTH' + 'z'.repeat(70);
  {
    const env = mkEnv({ noStorage: true, bgRecord: { token: OA, expiresAt: Date.now() + 864e5 } });
    check('[8c] 从后台拿到令牌', await env.api.oauthToken(), OA);
    check('[8c] 发了且只发了 oauthToken 一条',
      env.calls.send.filter((x) => x.payload && x.payload.type === 'oauthToken').length, 1);
    check('[8c] 问的是 m06 模块', env.calls.send[0] && env.calls.send[0].payload.__m, 'm06');
  }
  {
    /* 有令牌就不该再去扒页面 —— 离屏里也扒不到，扒就是白抛 NO_TOKEN */
    const env = mkEnv({ noStorage: true, bgRecord: { token: OA, expiresAt: Date.now() + 864e5 } });
    check('[8c] getToken 直接用后台给的令牌', await env.api.getToken(), OA);
    check('[8c] 没去读 localStorage', env.calls.lsGet.length, 0);
  }
  {
    const env = mkEnv({ noStorage: true });
    check('[8c] 后台也没有就回空字符串（不抛）', await env.api.oauthToken(), '');
  }
  {
    const env = mkEnv({ noStorage: true, bgRecord: { token: 'expired' + 'e'.repeat(60), expiresAt: Date.now() - 1000 } });
    check('[8c] 后台给的是过期的也回空', await env.api.oauthToken(), '');
  }
  {
    /* 后台那边炸了/回 ok:false，不该把整个取令牌流程打断 */
    const env = mkEnv({ noStorage: true, send: () => Promise.resolve({ ok: false, error: 'STORAGE_FAILED' }) });
    check('[8c] 后台报错也是回空，不冒出去', await env.api.oauthToken(), '');
  }
  {
    /* 本地读得到且是空的 → 说明真的没授权过，不该再问后台（同一份 local，问了也空） */
    const env = mkEnv({ ls: {} });
    await env.api.oauthToken();
    check('[8c] 本地读得到空就不问后台', env.calls.send.length, 0);
  }
  {
    /* 20 秒缓存：一轮重建里 case token / diag / 每轮 getToken 都会问，别每次都往返 */
    const env = mkEnv({ noStorage: true, bgRecord: { token: OA, expiresAt: Date.now() + 864e5 } });
    await env.api.oauthToken();
    await env.api.oauthToken();
    await env.api.oauthToken();
    check('[8c] 连着问三次只走一次消息', env.calls.send.length, 1);
  }
}

/* ── [8d] 换了授权 / 令牌被判死之后，别再拿旧的用 ────────────────────
   用户点「重新授权」拿到新令牌，或者旧令牌被 Meta 回 190 判死之后，
   下一步必须立刻换人。原来有两层缓存各自认自己那份：
     tokenCache  认了 A 就一直返回 A，连 oauthToken() 都不问
     oauthRecCache 清掉 tokenCache 之后又把 A 从缓存里捞回来
   于是「重试」等于「拿同一枚死令牌再发一遍」。 */
console.log('[8d] 换授权 / 判死之后立刻换人');
{
  const A = 'EAAB' + 'a'.repeat(60);
  const B = 'EAAC' + 'b'.repeat(60);
  {
    /* 清掉记录缓存之后，读到的就是新那一枚 */
    const env = mkEnv({ oauth: { token: A, expiresAt: Date.now() + 864e5 } });
    check('[8d] 先拿到 A', await env.api.oauthToken(), A);
    env.cfg.oauth = { token: B, expiresAt: Date.now() + 864e5 };
    env.api.forget();
    check('[8d] 清过缓存后就换成 B', await env.api.oauthToken(), B);
  }
  {
    /* 判死的那一枚不再拿出来，哪怕 storage 里还躺着它 */
    const env = mkEnv({ oauth: { token: A, expiresAt: Date.now() + 864e5 } });
    await env.api.getToken();
    env.api.forget(A);
    check('[8d] 判死的那枚不再用', await env.api.oauthToken(), '');
    check('[8d] 记下是哪一枚死的', env.api.dead(), A);
  }
  {
    /* 用户重新授权拿到新的，就不是死的那一枚了，照用 */
    const env = mkEnv({ oauth: { token: A, expiresAt: Date.now() + 864e5 } });
    env.api.forget(A);
    env.cfg.oauth = { token: B, expiresAt: Date.now() + 864e5 };
    check('[8d] 换成新的就能用', await env.api.oauthToken(), B);
  }
  {
    /* 关键回归：getToken 认过 A 之后换授权，下一次 getToken 必须是 B。
       以前这里会一直返回 A，因为它先看 tokenCache 就直接 return 了。 */
    const env = mkEnv({ oauth: { token: A, expiresAt: Date.now() + 864e5 } });
    check('[8d] 第一次 getToken 是 A', await env.api.getToken(), A);
    env.cfg.oauth = { token: B, expiresAt: Date.now() + 864e5 };
    env.api.forget();
    check('[8d] 换授权后 getToken 是 B', await env.api.getToken(), B);
  }
  {
    /* 页面扒来的令牌仍然认缓存 —— 那一枚每次页面刷新都会变，
       每次都去扒一遍等于每发一条请求都重新读一次页面资源。 */
    const env = mkEnv({ ls: { __accessToken: LONG }, send: () => Promise.resolve({ ok: true, data: { id: 'me' } }) });
    await env.api.getToken();
    const before = env.calls.lsGet.length;
    await env.api.getToken();
    check('[8d] 页面令牌照旧走缓存（不重新扒）', env.calls.lsGet.length, before);
  }
  {
    /* 记录缓存有 20 秒，但「是不是真的没有」这个判断不能被缓存糊住：
       先读一次（后台没应答，known=false），再问必须是 known=false 而不是 true。 */
    const env = mkEnv({ noStorage: true, send: () => Promise.reject(new Error('没有后台')) });
    await env.api.oauthToken();
    check('[8d] 后台没应答时不算「确认没有」', env.api.oauthKnown(), false);
  }
  {
    const env = mkEnv({ noStorage: true, bgRecord: null });
    await env.api.oauthToken();
    check('[8d] 后台明确回空才算「确认没有」', env.api.oauthKnown(), true);
  }
}

/* ── [8e] 换授权现场的三个竞态（codex 复审用 Node VM 复现的那三条）────
   都发生在「一个请求在途，用户同时换了授权」这个窗口里：
     1) 请求发出去用的是 A，190 回来时缓存里已经是 B —— 不能拿 B 陪葬；
     2) 一次读记录还没回包，期间清过缓存 —— 迟到的旧回包不能把新令牌盖回去；
     3) 页面令牌撞 190 时不能覆盖「已判死的长期令牌」，否则那枚死的会被放出来。 */
console.log('[8e] 换授权期间的竞态');
{
  const A = 'EAAB' + 'a'.repeat(60);
  const B = 'EAAC' + 'b'.repeat(60);
  {
    /* 1) 旧请求的 190 不该误杀新令牌 */
    const env = mkEnv({ oauth: { token: A, expiresAt: Date.now() + 864e5 } });
    check('[8e] 先拿到 A', await env.api.getToken(), A);
    env.cfg.oauth = { token: B, expiresAt: Date.now() + 864e5 };
    env.api.forget();                                  // dropOauth：用户动过授权
    check('[8e] 换成 B', await env.api.getToken(), B);
    check('[8e] 旧 A 的 190 不动 B 的缓存', env.api.forget(A), false);
    check('[8e] B 还在缓存里', env.api.cache() && env.api.cache().token, B);
    check('[8e] B 没被记成死的', env.api.dead(), '');
    check('[8e] B 照用', await env.api.getToken(), B);
  }
  {
    /* 2) 迟到的旧回包不能用：重读当前那一代，拿到的是新令牌
       原来这条断言「在途那次返回旧 A，调用方用完就丢」——codex 指出那样不成立：
       调用方（getToken → 建广告的 POST）根本不知道手上这枚是过期的，
       它会照样发出去。所以正确语义是「代数变了就丢弃旧结果、重读」，
       这次读到的必须是 B。 */
    const env = mkEnv({ noStorage: true });
    let release = null;
    let round = 0;
    env.api.setSend((payload) => {
      if (payload && payload.type === 'oauthToken') {
        round += 1;
        /* 只有第一次（那枚注定要被替换掉的旧读取）挂成可控的 promise，
           重读那次立刻回新令牌——否侧「重读」会再挂住一次，用例自己卡死。 */
        if (round === 1) {
          return new Promise((res) => {
            release = () => res({ ok: true, record: { token: A, expiresAt: Date.now() + 864e5 } });
          });
        }
        return Promise.resolve({ ok: true, record: { token: B, expiresAt: Date.now() + 864e5 } });
      }
      return Promise.resolve({ ok: true, data: {} });
    });
    const inflight = env.api.oauthToken();
    env.api.forget();                                  // 回包之前用户就换了授权
    release();
    check('[8e] 迟到的旧回包被丢掉，重读拿到新的', await inflight, B);
  }
  {
    /* 3) 页面令牌的 190 不能覆盖已判死的长期令牌 */
    const PAGE = 'PAGE' + 'p'.repeat(56);
    const env = mkEnv({ oauth: { token: A, expiresAt: Date.now() + 864e5 } });
    await env.api.getToken();
    env.api.forget(A);                                 // A 被 190 判死
    check('[8e] A 确实被记死了', env.api.dead(), A);
    env.api.setCache({ token: PAGE, source: 'page', verified: true });
    env.api.forget(PAGE);                              // 页面令牌也撞 190
    check('[8e] 页面令牌的 190 不覆盖已判死的那枚', env.api.dead(), A);
    check('[8e] 死令牌仍然拿不出来', await env.api.oauthToken(), '');
  }
}

console.log('[9] tokenInfo：没缓存 / 有缓存');
{
  const { api } = mkEnv({});
  check('[9] 没缓存', api.tokenInfo(), { hasToken: false, source: 'none' });
}
{
  const { api } = mkEnv({});
  api.setCache({ token: 't', source: 'inline', verified: true });
  const r = api.tokenInfo();
  check('[9] 有缓存：来源', r.source, 'inline');
  check('[9] 有缓存：已验证', r.verified, true);
  check('[9] 有缓存：带探活日志', Array.isArray(r.probe), true);
}

console.log('[10] isVersionError：2635 / version / deprecat');
{
  const { api } = mkEnv({});
  ok('[10] code 2635', api.isVersionError({ error: { code: 2635 } }) === true);
  ok('[10] 消息里带 version', api.isVersionError({ error: { code: 1, message: 'Unsupported version' } }) === true);
  ok('[10] 消息里带 deprecated', api.isVersionError({ error: { message: 'This call is deprecated' } }) === true);
  ok('[10] 字符串 2635 不认（要数字）', api.isVersionError({ error: { code: '2635' } }) === false);
  ok('[10] 别的错误不算', api.isVersionError({ error: { code: 190, message: 'expired' } }) === false);
  ok('[10] 没有 error 字段', api.isVersionError({}) === false);
  ok('[10] null 不抛', api.isVersionError(null) === false);
}

console.log('[11] sendToBackground：没加载共享层 / 超时余量');
{
  {
    const env = mkEnv({ noKit: true });
    check('[11] 没加载共享层', await env.api.sendToBackground({ a: 1 }), {
      ok: false, code: 'NO_KIT', error: '共享消息层没加载（重载扩展）',
    });
  }
  {
    const env = mkEnv({});
    await env.api.sendToBackground({ a: 1 });
    check('[11] 默认超时 25s + 5s 余量', env.calls.send[0].opts.timeout, 30000);
  }
  {
    const env = mkEnv({});
    await env.api.sendToBackground({ a: 1 }, 60000);
    check('[11] 写请求给 60s + 5s', env.calls.send[0].opts.timeout, 65000);
  }
  {
    const env = mkEnv({});
    await env.api.sendToBackground({ a: 1 });
    check('[11] 原样把 payload 交给共享层', env.calls.send[0].payload, { a: 1 });
  }
}

console.log('[12] 源码守护');
{
  const guards = [
    ['[12] 五个 localStorage 键都在', SRC.indexOf("'__accessToken', 'ACT_ACCESS_TOKEN', 'ACCESS_TOKEN', 'accessToken', 'token'") >= 0],
    ['[12] 令牌长度要过 20', SRC.indexOf('if (v && v.length > 20) return v;') >= 0],
    ['[12] performance 正则要求 EAA 开头', SRC.indexOf('/[?&]access_token=(EAA[A-Za-z0-9_-]{20,})/') >= 0],
    ['[12] 内联 script 只看没有 src 的', SRC.indexOf("querySelectorAll('script:not([src])')") >= 0],
    ['[12] 368 与 3252001 都判封锁', SRC.indexOf('Number(e0.code) === 368 || Number(e0.error_subcode) === 3252001') >= 0],
    ['[12] 探活日志只记指纹', SRC.indexOf('fp: fp(c.token)') >= 0],
    ['[12] 客户端比后台多留 5 秒', SRC.indexOf('(timeout || 25000) + 5000') >= 0],
    ['[12] 不往主世界注入脚本', SRC.indexOf('executeScript') < 0],
  ];
  guards.forEach(([n, c]) => ok(n, c));
}

console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('令牌读取链 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
} else {
  console.log('✓ 令牌读取链全部通过（' + pass + ' 项）');
}
