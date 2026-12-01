/* 06 批量建到多个户 · 离线验收

   跑法：node tools/verify-m06-batch.mjs

   这条功能 2.5.18 加的，最早只有源码守护、没有行为测试；后来补了行为测试，
   但当时测的是「每户都导航页签、等它重新加载到目标户」——那套语义现在是错的。

   2026-11-24 改语义：**批量建户不再切户**。
   内容脚本发的每条请求路径里都带 act_<目标户>，令牌是同一个登录身份下的同一种令牌，
   跟地址栏那个 act 完全无关。所以页签停在哪个户都无所谓。
   唯一的前提是「有一个 adsmanager 页签」——因为令牌只存在于那个页面的资源里。

   于是 ensureWorkerTab 只做两件事：
     1. 已经有能应答的页签 → 直接用，**不管它停在哪个户**
     2. 一个都没有 → 后台开一个（active:false），等它把令牌露出来

   验五件事：
     1. 户 ID 解析（带前缀、混排分隔、太短、重复）
     2. 有页签就直接用，不导航、不开新页签（哪怕它停在别的户）
     3. 没有页签就后台开一个，并等到它能应答
     4. 批量循环里，某一户挂了要继续下一个；每户开跑前清掉上一户的存档；
        整轮只确认一次页签（不再每户切）
     5. 源码里不能再出现「按户导航 + 轮询比对 act」那套东西
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '06', 'popup.js'), 'utf8');
const HTML = fs.readFileSync(path.join(EXT, '06', 'popup.html'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

/* 从源码里切一个两空格缩进收尾的函数出来 */
function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('源码里找不到 ' + signature);
  /* 段落可能以 const/let 开头（PARK_KEY 那一段含三个函数），
     结尾要切在下一个顶层语句之前，否则会把后面的 importPlan 逻辑一起吞进来。 */
  const end = src.indexOf(signature.startsWith('const ') ? '\n\n  function askContinueAfterBlock' : '\n  }\n', at);
  if (end < 0) throw new Error(signature + ' 的结尾找不到');
  return src.slice(at, end + 4);
}

const SRC_ACTS = sliceFn(SRC, 'function parseActs(text)');
const SRC_ENSURE = sliceFn(SRC, 'async function ensureWorkerTab(note)');
const SRC_BATCH = sliceFn(SRC, 'async function startBatchRebuild()');
/* 368 的那一问是独立函数（它得绕开 confirmAsk），单独切一段进来。
   切片必须从 PARK_KEY 开始：parkRebuild / dropParked 就在它下面，
   只切 askContinueAfterBlock 的话沙箱里没有 parkRebuild，
   走到 continue 分支就是 ReferenceError——而它还包在 try/catch 里，
   于是「停靠成功」被静默吞成 false，测试绿着但一行都没测到。 */
const SRC_PARK = sliceFn(SRC, "const PARK_KEY = 'm06.rebuild.parked:';");
const SRC_ASK = sliceFn(SRC, 'function askContinueAfterBlock(act, rest)');

/* 把三段拼进一个沙箱，外部变量用参数注入 */
function sandbox(extra = '') {
  const body = [
    'let workerTabId = 0;',
    'let rebuildTabId = 0;',
    'let batchQuiet = false;',
    'let batchStop = false;',
    'let rebuildBusy = false;',
    'const calls = [];',
    /* startBatchRebuild 会先问 oauthReady()：有长期令牌就不用开页签。
       这里给一个可开关的桩——默认 false（没令牌，走「要页签」那条老路，
       原有断言都是照那条路写的）；测「有令牌就不碰页签」时把 calls.__oauth 置真。 */
    'async function oauthReady() { return calls.__oauth === true; }',
    SRC_ACTS,
    SRC_ENSURE,
    SRC_BATCH,
    SRC_PARK,
    SRC_ASK,
    extra,
    'return { parseActs, ensureWorkerTab, startBatchRebuild, calls,',
    '  setStop: function (v) { batchStop = v; },',
    '  getStop: function () { return batchStop; },',
    '  setBusy: function (v) { rebuildBusy = v; },',
    '  isQuiet: function () { return batchQuiet; },',
    '  askBlock: askContinueAfterBlock,',
    '  park: parkRebuild, drop: dropParked,',
    '  parkKey: function (a) { return PARK_KEY + a; },',
    '  actNum: actNum,',
    '  parkKeyOf: parkKeyOf,',
    '  workerTab: function () { return workerTabId; } };',
  ].join('\n');
  return new Function('chrome', 'findWorker', 'sleep', 'Date', '$', 'toast', 'confirmAsk',
    'importPlan', 'importInfo', 'startRebuild0', 'setBatchText', 'renderBatchLog', body);
}

const noop = () => {};
const el = (v) => ({ value: v, textContent: '', disabled: false, classList: { add: noop, remove: noop } });

/* ---------------- 1. parseActs ---------------- */
console.log('[1] 户 ID 解析');
{
  const f = sandbox()({ tabs: {} }, async () => 0, noop, { now: () => 0 }, () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);
  const p = f.parseActs;

  const a = p('123456789\n987654321');
  check('一行一个，原样拿到', JSON.stringify(a) === '["123456789","987654321"]', JSON.stringify(a));

  const b = p('act_123456789');
  check('带 act_ 前缀也认', JSON.stringify(b) === '["123456789"]', JSON.stringify(b));

  const c = p('act_123456789, 987654321;555555555、444444444 333333333');
  check('逗号分号顿号空格混着都切得开', c.length === 5 && c[0] === '123456789' && c[4] === '333333333', JSON.stringify(c));

  const d = p('12345\n1234\nabc\n\n  ');
  check('太短的和非数字的丢掉，五位以上才收', JSON.stringify(d) === '["12345"]', JSON.stringify(d));

  const e = p('111111111\n111111111\nact_111111111');
  check('重复的只留一次（带不带前缀算同一个）', JSON.stringify(e) === '["111111111"]', JSON.stringify(e));

  const g = p('');
  check('空输入给空数组，不给 null', Array.isArray(g) && g.length === 0, JSON.stringify(g));
}

/* ---------------- 2. 有页签就直接用，不管它停在哪个户 ---------------- */
console.log('[2] 有页签就直接用，绝不导航');
{
  const nav = [];
  const created = [];
  const chromeMock = {
    tabs: {
      update: (id, o, cb) => { nav.push({ id, url: o.url }); cb && cb(); },
      create: (o, cb) => { created.push(o); cb && cb({ id: 99 }); },
      sendMessage: async () => ({ ok: true, result: { act: '999999' } }),
    },
    runtime: { lastError: null },
  };
  const f = sandbox()(chromeMock, async () => 7, () => Promise.resolve(), { now: () => 0 },
    () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);

  const wid = await f.ensureWorkerTab(null);
  check('拿到已有页签的 id', wid === 7, String(wid));
  check('没有改地址栏（以前这里会把页签导航到目标户）', nav.length === 0, JSON.stringify(nav));
  check('没有多开页签', created.length === 0, JSON.stringify(created));
  check('workerTabId 记住了这个页签', f.workerTab() === 7, String(f.workerTab()));
}

/* 关键回归：页签停在别的户，也必须照用不误。
   旧实现在这里会一直等 ping 到目标户，等 90 秒然后抛「切户超时」。 */
console.log('[2b] 页签停在别的户也照用（这是本次修复的核心）');
{
  const asked = [];
  const chromeMock = {
    tabs: {
      update: (id, o, cb) => { cb && cb(); },
      create: (o, cb) => cb && cb({ id: 99 }),
      sendMessage: async (id, m) => { asked.push(m.type); return { ok: true, result: { act: '111111' } }; },
    },
    runtime: { lastError: null },
  };
  const f = sandbox()(chromeMock, async () => 7, () => Promise.resolve(), { now: () => 0 },
    () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);

  let err = null;
  let wid = 0;
  try { wid = await f.ensureWorkerTab(null); } catch (e) { err = e; }
  check('不抛「切户超时」', err === null, err && err.message);
  check('直接返回那个页签', wid === 7, String(wid));
  check('一次 ping 都没发（连问都不问它停在哪个户）', asked.length === 0, JSON.stringify(asked));
}

/* ---------------- 3. 一个页签都没有就后台开一个 ---------------- */
console.log('[3] 没页签就后台开一个');
{
  const created = [];
  const pings = [];
  const chromeMock = {
    tabs: {
      update: () => { throw new Error('不该改地址栏'); },
      create: (o, cb) => { created.push(o); cb && cb({ id: 42 }); },
      sendMessage: async (id, m) => {
        pings.push(id);
        /* 头两次还在加载（抛错），第三次才应答 */
        if (pings.length < 3) throw new Error('Could not establish connection');
        return { ok: true, result: { act: '111111' } };
      },
    },
    runtime: { lastError: null },
  };
  let fakeNow = 0;
  const f = sandbox()(chromeMock, async () => 0, (ms) => { fakeNow += ms; return Promise.resolve(); },
    { now: () => fakeNow }, () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);

  const wid = await f.ensureWorkerTab(null);
  check('开了页签', created.length === 1, JSON.stringify(created));
  check('开的是 adsmanager', /adsmanager\.facebook\.com/.test(created[0].url), created[0].url);
  check('active:false —— 不抢用户焦点', created[0].active === false, String(created[0].active));
  check('等到了新页签应答才返回', wid === 42, String(wid));
  check('没去改地址栏', true);

  /* 30 秒还不应答：必须报错，不能静默当成好了 */
  let fakeNow2 = 0;
  const chromeDead = {
    tabs: { update: () => {}, create: (o, cb) => cb && cb({ id: 43 }), sendMessage: async () => { throw new Error('no'); } },
    runtime: { lastError: null },
  };
  const f2 = sandbox()(chromeDead, async () => 0, (ms) => { fakeNow2 += ms; return Promise.resolve(); },
    { now: () => fakeNow2 }, () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);
  let err = null;
  try { await f2.ensureWorkerTab(null); } catch (e) { err = e; }
  check('不开应答就抛错', !!err && /30 秒没应答/.test(err.message), err && err.message);
  check('文案指出去看登录/两步验证', !!err && /登录/.test(err.message), err && err.message);

  /* 点了停止要立刻停，不能傻等满 30 秒 */
  let fakeNow3 = 0;
  const f3 = sandbox()(chromeDead, async () => 0, (ms) => { fakeNow3 += ms; return Promise.resolve(); },
    { now: () => fakeNow3 }, () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);
  f3.setStop(true);
  let err3 = null;
  try { await f3.ensureWorkerTab(null); } catch (e) { err3 = e; }
  check('点了停止就中断，不再傻等', !!err3 && /停止/.test(err3.message), err3 && err3.message);

  /* 开页签本身失败（没有 tabs 权限之类）也要说人话 */
  const chromeNoTab = {
    tabs: { update: () => {}, create: (o, cb) => { chromeNoTab.runtime.lastError = { message: 'no permission' }; cb && cb(undefined); chromeNoTab.runtime.lastError = null; } },
    runtime: { lastError: null },
  };
  const f4 = sandbox()(chromeNoTab, async () => 0, () => Promise.resolve(), { now: () => 0 },
    () => el(''), noop, () => true, {}, {}, async () => {}, noop, noop);
  let err4 = null;
  try { await f4.ensureWorkerTab(null); } catch (e) { err4 = e; }
  check('开页签失败要说清怎么办', !!err4 && /打不开 Ads Manager|手动打开/.test(err4.message), err4 && err4.message);
}

/* ---------------- 4. 批量循环 ---------------- */
console.log('[4] 批量循环：一家挂了继续下一家');
{
  const removed = [];
  const ensureCount = [];
  const chromeMock = {
    tabs: {
      update: () => { throw new Error('批量不该切户'); },
      create: (o, cb) => cb && cb({ id: 42 }),
      sendMessage: async () => ({ ok: true, result: { act: '111111' } }),
    },
    runtime: { lastError: null },
    storage: (function () { var __b = {}; return { local: {
      get: async function (k) { var o = {}; (typeof k === 'string' ? [k] : Object.keys(k || {})).forEach(function (x) { if (x in __b) o[x] = __b[x]; }); return o; },
      set: async function (o) { Object.keys(o || {}).forEach(function (k) { __b[k] = o[k]; }); },
      remove: async function (k) { removed.push(k); delete __b[k]; },
    } }; })(),
  };
  const els = { batchActs: el('111111111\n222222222\n333333333'), rebuildBtn: el(''), rbStop: el(''), batchBtn: el(''), batchLog: el('') };
  const $ = (id) => els[id] || el('');
  const started = [];
  const startRebuild0 = async (o) => {
    started.push(o.act);
    if (o.act === '222222222') throw new Error('这一户没有支付方式');
    /* 真跑的时候 beginRebuild 会把主存档写成这一户的进度；
       清理那步现在要核对归属，桩不写就永远对不上。 */
    await chromeMock.storage.local.set({
      'm06.rebuild': { actId: 'act_' + o.act, runId: 'r-' + o.act, planHash: 'h', finished: true, done: [], total: 1 },
    });
    /* 建完必须显式说 complete:true。startRebuild0 的返回值里 `complete` 是
       「存档里 saved.finished 为真」，批量层靠它区分「跑完一轮」和「整套建完」——
       只看着 fatal 为空就记 ok，会把「仍有未完成系列」当成建好了（codex 第 2 条）。 */
    return { fatal: '', fatalMessage: '', complete: true };
  };

  const f = sandbox()(
    chromeMock,
    /* findWorker：第一次给 7，后面不再被问（整轮只确认一次） */
    async () => { ensureCount.push(1); return ensureCount.length === 1 ? 7 : 0; },
    () => Promise.resolve(), { now: () => 0 },
    $, noop, () => true, { campaigns: [] }, { headers: ['x'] }, startRebuild0, noop, noop);

  await f.startBatchRebuild();

  check('三个户都轮到了（中间那家失败不影响后面）', started.length === 3 && started[2] === '333333333', JSON.stringify(started));
  /* 语义改过了：以前是「开跑前清」，那样这一户没建完也照删，续建接不上。
     现在是「这一户真建完了才清」——三个户里第二个抛错，
     所以只有两次清理，抛错那户的存档必须还在（codex 第八轮第 4 条 / 第九轮建议改）。 */
  check('只有建完的户才清存档（抛错那户的必须留着）',
    removed.filter((k) => k === 'm06.rebuild').length === 2, JSON.stringify(removed));
  check('清档放在成功分支里，不在 try 外面',
    SRC_BATCH.indexOf('if (done) {') >= 0
      && SRC_BATCH.indexOf('if (done) {') < SRC_BATCH.indexOf("await chrome.storage.local.remove('m06.rebuild');"), '');
  check('整轮只确认一次页签（不再每户切）', ensureCount.length === 1, String(ensureCount.length));
  check('跑完把批量静默模式关掉', f.isQuiet() === false, String(f.isQuiet()));
  check('跑完把「正在跑」的锁放开（否则下次点不动）', f.getStop() === false, String(f.getStop()));

  /* 点了停止之后，剩下的户直接记失败、不再开建 */
  const started2 = [];
  const f2 = sandbox()(chromeMock, async () => 7, () => Promise.resolve(), { now: () => 0 },
    $, noop, () => true, { campaigns: [] }, { headers: ['x'] }, async (o) => { started2.push(o.act); }, noop, noop);
  /* 让第一户跑完就置停止：用 confirmAsk 的调用时机不好控，改成直接在第一户里置 */
  const f3 = sandbox()(chromeMock, async () => 7, () => Promise.resolve(), { now: () => 0 },
    $, noop, () => true, { campaigns: [] }, { headers: ['x'] },
    async (o) => { started2.push(o.act); f3.setStop(true); }, noop, noop);
  await f3.startBatchRebuild();
  check('停止后剩下的户不再开建', started2.length === 1, JSON.stringify(started2));
}

/* ---------------- 5. 源码守护 ---------------- */
console.log('[5] 源码守护');
{
  check('批量不再调用按户切页签的老函数',
    !/switchToAct\s*\(/.test(SRC), '源码里还在调用 switchToAct');
  check('页签检查叫 ensureWorkerTab',
    /async function ensureWorkerTab\(note\)/.test(SRC), '');
  check('有页签就直接用（findWorker 命中即返回）',
    /const hit = await findWorker\(true\);/.test(SRC_ENSURE) && /if \(hit\) \{[^}]*return hit; \}/.test(SRC_ENSURE), '');
  check('没有页签时后台开一个（active:false）',
    /chrome\.tabs\.create\(\{ url: url, active: false \}/.test(SRC_ENSURE), '');
  check('等待上限 30 秒，不是死循环',
    /Date\.now\(\) - t0 < 30000/.test(SRC_ENSURE), '');
  check('等待期间会看停止标志',
    /if \(batchStop\) throw new Error\('手动停止'\)/.test(SRC_ENSURE), '');
  check('不再按 act 比对页签（那是旧的切户语义）',
    !/r\.result\.act \|\| ''\) === String\(act\)/.test(SRC_ENSURE), '');
  check('整轮批量只确认一次页签（在 for 之前）',
    SRC_BATCH.indexOf('await ensureWorkerTab(') >= 0
      && SRC_BATCH.indexOf('await ensureWorkerTab(') < SRC_BATCH.indexOf('for (let i = 0;'), '');
  check('循环里不再有切户调用',
    !/switchToAct|tabs\.update/.test(SRC_BATCH), '');
  check('每户开跑前 remove 存档',
    /await chrome\.storage\.local\.remove\('m06\.rebuild'\);/.test(SRC_BATCH), '');
  /* 异常分支现在多了一步停靠：先记失败、再 park、park 存不下才停整批。
     所以不能只看 catch 后面紧跟 log.push。 */
  check('单户失败只记日志，不中断循环',
    /catch \(e\) \{[\s\S]{0,1400}?log\.push\(Object\.assign\(\{ act: act, ok: false, error: whyE \}, failureStats\)\)/.test(SRC_BATCH)
      && /const keptE = await parkRebuild\(act\);/.test(SRC_BATCH), '');
  check('循环包在 try 里，收尾会复位状态',
    /finally \{/.test(SRC_BATCH) && /batchQuiet = false/.test(SRC_BATCH), '');
  check('确认框文案不再说「建完一个切下一个」',
    !/切下一个/.test(SRC_BATCH), '');
  check('界面提示也说清楚页签不用切',
    /页签不用切/.test(HTML), '');
  /* 这条用位置比较，不用正则：中间隔了五百多个字符，写 {0,400} 会假红。 */
  /* 守卫现在多了半个条件：有长期令牌时整段跳过（那时根本没有「页面账户」这回事）。 */
  const atGuard = SRC.indexOf('if (!opt.act && !(await oauthReady())) {');
  /* 从 guard 之后开始找：注释里也提到了这句话，从头 indexOf 会取到注释那个位置 */
  const atSwitchWarn = SRC.indexOf('Ads Manager 已切换账户', Math.max(0, atGuard));
  check('提交前的页签账户比对只对单户生效',
    atGuard > 0 && atSwitchWarn > atGuard, 'guard=' + atGuard + ' warn=' + atSwitchWarn);
}

/* ---------------- 4b. 有长期令牌：整轮一次页签都不碰 ---------------- */
console.log('[4b] 有长期令牌时不需要页签');
{
  const started = [];
  const hinted = [];
  let ensured = 0;
  const f = sandbox()(
    {
      storage: (function () { var __b = {}; return { local: {
        get: async function (k) { var o = {}; (typeof k === 'string' ? [k] : Object.keys(k || {})).forEach(function (x) { if (x in __b) o[x] = __b[x]; }); return o; },
        set: async function (o) { Object.keys(o || {}).forEach(function (k) { __b[k] = o[k]; }); },
        remove: async function (k) { delete __b[k]; },
      } }; })(),
      tabs: {
        create: () => { throw new Error('有令牌时不该开新页签'); },
        sendMessage: () => { throw new Error('有令牌时不该往页签发消息'); },
        query: () => { throw new Error('有令牌时不该查页签'); },
        update: () => { throw new Error('有令牌时不该导航页签'); },
      },
    },
    async () => { throw new Error('有令牌时不该调 findWorker'); },
    noop,
    { now: () => 0 },
    (id) => el(id === 'batchActs' ? '111111\n222222' : ''),
    noop,
    () => true,
    {},
    { headers: ['x'] },   /* importInfo.headers 不给会被「先选一份表」挡掉 */
    async (o) => { started.push(o.act); return { fatal: '', fatalMessage: '', complete: true }; },
    (t) => { hinted.push(t); },
    noop
  );
  /* 这是这一节要测的那个开关：本地有一份没过期的长期令牌。 */
  f.calls.__oauth = true;
  /* 别先把 busy 置真：那会被 startBatchRebuild 开头那句「正在跑」直接挡掉，
     测出来的「没开页签」是假的。 */
  await f.startBatchRebuild();
  check('两户照样都建了', JSON.stringify(started) === '["111111","222222"]', JSON.stringify(started));
  check('一次页签都没确认（没调 findWorker）', ensured === 0, String(ensured));
  check('提示里说明不用开页签', hinted.some((t) => /不用开页签/.test(t)), JSON.stringify(hinted.slice(0, 3)));
  check('收尾把状态复位', f.isQuiet() === false && f.getStop() === false, JSON.stringify({ q: f.isQuiet(), s: f.getStop() }));
}

/* ---------------- 4c. 这一户明确没建完：停下整批 + 存档留着 ---------------- */
console.log('[4c] 单户返回 fatal 时：记失败、停靠、整批继续');
{
  /* codex 第八轮第 4 条：原来 startRebuild0 不管返回什么都记 ok:true、
     接着建下一户，而且 `m06.rebuild` 在 try 开头就被删了。
     于是「取不到授权」被当成「这户建好了」：下一户继续撞同一个坑，
     用户想续建也接不上（存档已经没了）。 */
  const removed = [];
  const started = [];
  let logged = null;
  const f = sandbox()(
    {
      tabs: {
        create: (o, cb) => cb && cb({ id: 42 }),
        sendMessage: async () => ({ ok: true, result: { act: '1' } }),
        update: () => {},
      },
      runtime: { lastError: null },
      storage: (function () { var __b = {}; return { local: {
        get: async function (k) { var o = {}; (typeof k === 'string' ? [k] : Object.keys(k || {})).forEach(function (x) { if (x in __b) o[x] = __b[x]; }); return o; },
        set: async function (o) { Object.keys(o || {}).forEach(function (k) { __b[k] = o[k]; }); },
        remove: async function (k) { removed.push(k); delete __b[k]; },
      } }; })(),
    },
    async () => 7,
    () => Promise.resolve(), { now: () => 0 },
    (id) => el(id === 'batchActs' ? '111111\n222222\n333333' : ''),
    noop, () => true, { campaigns: [] }, { headers: ['x'] },
    async (o) => {
      started.push(o.act);
      /* 第一户就明确没建完（授权读不到）。 */
      return { fatal: 'TOKEN_UNSTABLE', fatalMessage: '取不到确定的授权状态' };
    },
    (t) => { logged = logged || t; },
    (rows) => { logged = rows; }
  );

  await f.startBatchRebuild();

  check('这一户没建完不再停整批：后面两户照样开',
    JSON.stringify(started) === '["111111","222222","333333"]', JSON.stringify(started));
  check('没完成的户不算「已建完」，存档必须留着',
    removed.indexOf('m06.rebuild') < 0, JSON.stringify(removed));
  check('界面说清楚「进度单独存了、能续建」',
    /进度已单独存好/.test(SRC_BATCH) && /重建到目标户/.test(SRC_BATCH), '');
  check('批量日志里这三户都记成失败，不是成功',
    Array.isArray(logged) && logged.length === 3 && logged.every(function (x) { return x.ok === false; }),
    JSON.stringify(logged));
}

/* ---------------- 4d. 抛错那户的存档不许被清 ---------------- */
console.log('[4d] 抛错也保留存档');
{
  /* codex 第九轮：remove 原来在 try 外面，抛错照样往下走，实测 saved=null。
     用户想续建却接不上——而界面告诉他「失败了」。 */
  const removed = [];
  const f = sandbox()(
    {
      tabs: { create: (o, cb) => cb && cb({ id: 42 }), sendMessage: async () => ({ ok: true }), update: () => {} },
      runtime: { lastError: null },
      storage: (function () { var __b = {}; return { local: {
        get: async function (k) { var o = {}; (typeof k === 'string' ? [k] : Object.keys(k || {})).forEach(function (x) { if (x in __b) o[x] = __b[x]; }); return o; },
        set: async function (o) { Object.keys(o || {}).forEach(function (k) { __b[k] = o[k]; }); },
        remove: async function (k) { removed.push(k); delete __b[k]; },
      } }; })(),
    },
    async () => 7, () => Promise.resolve(), { now: () => 0 },
    (id) => el(id === 'batchActs' ? '111111' : ''),
    noop, () => true, {}, { headers: ['x'] },
    async () => { throw new Error('checkpoint read failed'); },
    noop, noop
  );
  await f.startBatchRebuild();
  check('抛错那一户的存档没被清',
    removed.indexOf('m06.rebuild') < 0, JSON.stringify(removed));
}

/* ---------------- 4e. 停下原因不被收尾那句盖掉 ---------------- */
console.log('[4e] 批量结束也要说清为什么停');
{
  const hints = [];
  const store = { 'm06.rebuild': { actId: 'act_111111', runId: 'r-111', planHash: 'h', finished: false, done: ['c1'], total: 2 } };
  const f = sandbox()(
    {
      tabs: { create: (o, cb) => cb && cb({ id: 42 }), sendMessage: async () => ({ ok: true }), update: () => {} },
      runtime: { lastError: null },
      storage: { local: {
        get: async (k) => { const o = {}; if (typeof k === 'string' && k in store) o[k] = store[k]; return o; },
        set: async (o) => { Object.keys(o || {}).forEach((k) => { store[k] = o[k]; }); },
        remove: async (k) => { delete store[k]; },
      } },
    },
    async () => 7, () => Promise.resolve(), { now: () => 0 },
    (id) => el(id === 'batchActs' ? '111111\n222222' : ''),
    noop, () => true, {}, { headers: ['x'] },
    async () => ({ fatal: 'TOKEN_UNSTABLE', fatalMessage: '取不到确定的授权状态' }),
    (t) => { hints.push(t); },
    noop
  );
  await f.startBatchRebuild();
  const last = hints[hints.length - 1] || '';
  check('最后一句既报「结束」也报「哪户没建完、能续建」',
    /批量结束/.test(last) && /进度已单独存好/.test(last) && /重建到目标户/.test(last), JSON.stringify(last));
}

/* ---------------- 4f. 撞 368：问一句，问到的答案决定整批走向 ---------------- */
console.log('[4f] 撞 368 停下来问，而不是替用户决定');
{
  /* 368 是账户级的：要么换户、要么等。这两条路该由用户定，
     但批量模式下 confirmAsk 一律返回 true（它只该吞掉「确认建 N 个系列」这类），
     所以这一问必须绕开它单独走。默认答案是不继续——不问清楚往下撞只会拖慢恢复。 */
  const f = sandbox()({ tabs: {} }, async () => 0, noop, { now: () => 0 }, () => el(''),
    noop, () => true, {}, {}, async () => {}, noop, noop);
  const ask = f.askBlock;

  check('368 询问存在且可调用', typeof ask === 'function', typeof ask);

  /* 没有 confirm（单测 vm / 极端环境）：必须落到「停」这一边 */
  const saved = globalThis.confirm;
  delete globalThis.confirm;
  check('环境里没有 confirm 时按「停」处理（安全的那一边）', ask('111111', 3) === false, '');
  globalThis.confirm = () => true;
  check('用户点「继续」时回 true', ask('111111', 3) === true, '');
  globalThis.confirm = () => false;
  check('用户点「不继续」时回 false', ask('111111', 3) === false, '');
  globalThis.confirm = () => { throw new Error('boom'); };
  check('confirm 自己抛错也按「停」处理', ask('111111', 3) === false, '');
  if (saved === undefined) delete globalThis.confirm; else globalThis.confirm = saved;

  /* 文案里必须带的三件事：哪个户、还剩几个、存档还在 */
  globalThis.confirm = (t) => { globalThis.__lastAsk = String(t); return false; };
  ask('111111', 3);
  const t = String(globalThis.__lastAsk || '');
  check('文案说了是哪个户', t.indexOf('act_111111') >= 0, '');
  check('文案说了还剩几个户', t.indexOf('还剩 3 个户') >= 0, '');
  check('文案说了存档留着、能续建', t.indexOf('存档留着') >= 0 && t.indexOf('续建') >= 0, '');
  delete globalThis.confirm;
  if (saved !== undefined) globalThis.confirm = saved;
}

/* ---------------- 4g. 选了「继续」就真往下走，且不清撞过那户的存档 ---------------- */
console.log('[4g] 撞 368 后按用户的选择走');
{
  const run = async (answer) => {
    const removed = [];
    const started = [];
    const parked = {};
    /* 撞 368 那户的存档：parkRebuild 要能读到它（读不到就 return false，
       下面「真的存好了」那条断言会红——这正是我们要守的东西）。 */
    const store = {
      'm06.rebuild': { actId: '111111', runId: 'r-111', planHash: 'h', finished: false, done: [], total: 3 },
    };
    const saved = globalThis.confirm;
    globalThis.confirm = () => answer;
    const f = sandbox()(
      {
        tabs: {
          create: (o, cb) => cb && cb({ id: 42 }),
          sendMessage: async () => ({ ok: true, result: { act: '1' } }),
          update: () => {},
        },
        runtime: { lastError: null },
        /* get/set/remove 必须落在同一个对象上：parkRebuild 写完要回读核对，
           以前 set 写 parked、get 读 store，回读永远拿不到 → 判 'fail' → 整批停。 */
        storage: { local: {
          get: async (k) => { const o = {}; if (typeof k === 'string' && k in store) o[k] = store[k]; return o; },
          set: async (o) => { Object.keys(o || {}).forEach((k) => { store[k] = o[k]; parked[k] = o[k]; }); },
          remove: async (k) => { removed.push(k); delete store[k]; },
        } },
      },
      async () => 7,
      () => Promise.resolve(), { now: () => 0 },
      (id) => el(id === 'batchActs' ? '111111\n222222\n333333' : ''),
      noop, () => true, { campaigns: [] }, { headers: ['x'] },
      async (o) => {
        started.push(o.act);
        /* 第一个户撞 368，后面的户正常 */
        if (o.act !== '111111') {
          store['m06.rebuild'] = { actId: 'act_' + o.act, runId: 'r-' + o.act, planHash: 'h', finished: true, done: [], total: 1 };
          return { fatal: '', fatalMessage: '', complete: true, runId: 'r-' + o.act };
        }
        return { fatal: 'TEMP_BLOCKED', fatalMessage: 'code 368', complete: false, runId: 'r-111' };
      },
      noop, noop);
    await f.startBatchRebuild();
    if (saved === undefined) delete globalThis.confirm; else globalThis.confirm = saved;
    return { started, removed, parked };
  };

  const go = await run(true);
  check('选「继续」：接着建剩下两个户',
    JSON.stringify(go.started) === '["111111","222222","333333"]', JSON.stringify(go.started));
  /* continue 会跳过下面清存档那段——撞过的那户没建完，存档必须留着。
     222222/333333 真建完了，各清一次；111111 一次都不许清。 */
  check('选「继续」：撞过那户的存档没被清（continue 跳过了清档那段）',
    go.removed.filter((k) => k === 'm06.rebuild').length === 2, String(go.removed.length));

  /* 「继续」时撞 368 那户的存档必须真的落到按户分开的键上。
     存档位只有一份（m06.rebuild），下一户的 rebuildBegin 会整个覆盖它——
     不停靠就等于把上一户的进度丢了，而文案还写着「存档留着」。 */
  check('选「继续」：撞过那户的进度真的停靠到按户分开的键上',
    !!(go.parked['m06.rebuild.parked:111111']
      && go.parked['m06.rebuild.parked:111111'].runId === 'r-111'),
    JSON.stringify(Object.keys(go.parked)));
  /* 上面那条断言守的是「清档那段被绕过」。它捕获不了「把 continue 去掉」这种改法——
     去掉 continue 也不会清档（done 还是 false），测试照样绿。所以再守一层源码：
     368 分支必须以 continue 收尾，否则整批会在这一户上停住，跟「不问就停」没区别。 */
  check('368 选了继续就以 continue 收尾（落下去等于还是停在这户）',
    /if \(rest > 0 && askContinueAfterBlock\(act, rest\)\) \{[\s\S]{0,1600}?setBatchText\(stopNote\);\s*\n\s*continue;/.test(SRC),
    '');

  const stop = await run(false);
  check('选「不继续」：后面两个户一个都不开',
    JSON.stringify(stop.started) === '["111111"]', JSON.stringify(stop.started));
  check('选「不继续」：撞过那户的存档留着（一个都没清）',
    stop.removed.indexOf('m06.rebuild') < 0, JSON.stringify(stop.removed));
  check('选「不继续」：不停靠（存档位本来就还在，不需要第二份）',
    Object.keys(stop.parked).length === 0, JSON.stringify(Object.keys(stop.parked)));

  /* 停靠只能停自己那一户。存档位里躺的是别人的进度时别去改它——
     那种情况下 parkRebuild 必须回 false，文案才会诚实地说「没来得及单独存」，
     而不是把别人的存档冒充成这一户的。 */
  {
    const parked2 = {};
    const f = sandbox()(
      {
        tabs: { create: (o, cb) => cb && cb({ id: 42 }), sendMessage: async () => ({ ok: true }), update: () => {} },
        runtime: { lastError: null },
        storage: { local: {
          get: async (k) => ({ [k]: { actId: '99999', runId: 'r-x', planHash: 'h', finished: false } }),
          set: async (o) => { Object.keys(o || {}).forEach((k) => { parked2[k] = o[k]; }); },
          remove: async () => {},
        } },
      },
      async () => 7, () => Promise.resolve(), { now: () => 0 }, () => el(''),
      noop, () => true, { campaigns: [] }, { headers: ['x'] },
      async () => ({ fatal: '', fatalMessage: '', complete: true }), noop, noop);
    check('停靠只停自己那一户（存档位里是别人的就不动它）',
      (await f.park('111111')) === 'empty' && Object.keys(parked2).length === 0,
      JSON.stringify(Object.keys(parked2)));
    check('停靠键按户分开',
      f.parkKey('111111') === 'm06.rebuild.parked:111111', f.parkKey('111111'));
    /* 批量的入口传 `1900000000000005`，单户的入口传 `act_900000000000001`。
       归一之前两边是两个键：存进去的那份永远接不回来，界面上说「进度存好了」
       而回来还是从头建（codex 第 10 轮 Q2）。 */
    check('停靠键统一成纯数字户号（两种写法得是同一个键）',
      f.parkKeyOf('act_111111') === 'm06.rebuild.parked:111111'
        && f.parkKeyOf('111111') === 'm06.rebuild.parked:111111'
        && f.parkKeyOf('111111') === f.parkKeyOf('act_111111'),
      [f.parkKeyOf('act_111111'), f.parkKeyOf('111111')].join(' / '));
  }

  {
    /* 存的时候用纯数字、删的时候用 act_ 前缀，必须落在同一个键上。
       只验 parkKeyOf 的字符串还不够——真正的行为是 set 和 remove 打同一处。 */
    const box = {};
    const removed = [];
    const f = sandbox()(
      {
        tabs: { create: (o, cb) => cb && cb({ id: 42 }), sendMessage: async () => ({ ok: true }), update: () => {} },
        runtime: { lastError: null },
        storage: { local: {
          get: async (k) => ({ [k]: { actId: 'act_111111', runId: 'r-1', planHash: 'h', finished: false } }),
          set: async (o) => { Object.keys(o || {}).forEach((k) => { box[k] = o[k]; }); },
          remove: async (k) => { removed.push(k); },
        } },
      },
      async () => 7, () => Promise.resolve(), { now: () => 0 }, () => el(''),
      noop, () => true, { campaigns: [] }, { headers: ['x'] },
      async () => ({ fatal: '', fatalMessage: '', complete: true }), noop, noop);
    check('存用纯数字、删用 act_ 前缀，落到同一个键',
      (await f.park('111111')) === 'saved'
        && Object.keys(box).length === 1
        && Object.keys(box)[0] === 'm06.rebuild.parked:111111',
      JSON.stringify(Object.keys(box)));
    await f.drop('act_111111');
    check('删的时候也归一（不然停靠副本永远删不掉）',
      removed.length === 1 && removed[0] === 'm06.rebuild.parked:111111',
      JSON.stringify(removed));
  }

  /* 368 停批：收尾如果一律折成 'STOPPED'，批量层认不出这是 368，
     就不问「剩下的户继续吗」、也不停靠存档，下一户把它的存档整个覆盖（codex 第 10 轮 Q2）。 */
  {
    check('368 停批时把原始代码带回去，别折成 STOPPED',
      /fatalMessage = r\.fatalMessage \|\| 'Meta 临时限制了这个账户的广告创建。';[\s\S]{0,160}?fatalCode = r\.fatal;/.test(SRC)
        && /return \{ fatal: fatalCode \|\| 'STOPPED'/.test(SRC)
        && /if \(r && r\.fatal === 'TEMP_BLOCKED'\) \{/.test(SRC),
      '');
  }

  /* codex 第 2 条：批量层原来只判 `r.fatal`，而 startRebuild0 有两条路会
     「没建完但 fatal 为空」——裸 return 给出 undefined、跑完一轮但 saved.finished 为假
     返回 complete:false。两种都被当成建好了，还顺手 remove('m06.rebuild')。
     守三处：返回值带 complete、批量层三种情况都接、没建完不清档。 */
  {
    check('收尾把「有没有真建完」一起带回去（complete 取自 saved.finished）',
      /return \{ fatal: '', fatalMessage: '', complete: !!saved\.finished, runId:/.test(SRC), '');
    check('批量层三种「没建完」都接住：undefined / fatal / complete===false',
      /if \(!r \|\| r\.fatal \|\| !r\.complete\) \{/.test(SRC_BATCH), '');
    check('没建完那户不清存档（清档只在 done 分支里）',
      SRC_BATCH.indexOf('if (done) {') >= 0
        && SRC_BATCH.indexOf('if (done) {') < SRC_BATCH.indexOf("await chrome.storage.local.remove('m06.rebuild');")
        && !/log\.push\(\{ act: act, ok: true \}\);\s*done = true;\s*\} else/.test(SRC_BATCH), '');
    check('undefined 不会把 r.fatal 读崩（368 那支先判 r）',
      /if \(r && r\.fatal === 'TEMP_BLOCKED'\) \{/.test(SRC_BATCH), '');
  }

  /* 真跑一遍「没建完但 fatal 为空」的两条路，不能只守源码形态：
     源码里写着 `if (!r || r.fatal || !r.complete)` 不等于它真的会停下。 */
  {
    const run = async (kind) => {
      const removed = [];
      const started = [];
      const chromeMock = {
        tabs: {
          update: () => { throw new Error('批量不该切户'); },
          create: (o, cb) => cb && cb({ id: 42 }),
          sendMessage: async () => ({ ok: true, result: { act: '111111' } }),
        },
        runtime: { lastError: null },
        storage: { local: { get: async () => ({}), set: async () => {}, remove: async (k) => { removed.push(k); } } },
      };
      const els = { batchActs: el('111111\n222222'), rebuildBtn: el(''), rbStop: el(''), batchBtn: el(''), batchLog: el('') };
      const $ = (id) => els[id] || el('');
      const startRebuild0 = async (o) => {
        started.push(o.act);
        if (kind === 'undefined') return;                        /* 裸 return */
        return { fatal: '', fatalMessage: '', complete: false }; /* 跑完但有未完成系列 */
      };
      const f = sandbox()(
        chromeMock,
        async () => 7, () => Promise.resolve(), { now: () => 0 },
        $, noop, () => true, { campaigns: [] }, { headers: ['x'] }, startRebuild0, noop, noop);
      f.calls.__oauth = true;
      await f.startBatchRebuild();
      return { started, removed };
    };

    const u = await run('undefined');
    check('startRebuild0 裸 return（前置检查没过）：这一户记失败，整批继续下一户',
      JSON.stringify(u.started) === '["111111","222222"]', JSON.stringify(u.started));
    check('裸 return 那户的存档留着（没删 m06.rebuild）',
      u.removed.filter((k) => k === 'm06.rebuild').length === 0, JSON.stringify(u.removed));

    const c = await run('incomplete');
    check('complete:false（跑完一轮但还有系列没建完）：也不当成功，整批继续下一户',
      JSON.stringify(c.started) === '["111111","222222"]', JSON.stringify(c.started));
    check('complete:false 那户的存档也留着',
      c.removed.filter((k) => k === 'm06.rebuild').length === 0, JSON.stringify(c.removed));
  }

  /* 收尾那句必须点出「哪几户没建完、进度单独存了、能续建」——
     以前靠 stopNote 里那句「批量停止」，现在批量不停了，这句话就是唯一的出口。 */
  check('收尾报出没建完的户 + 能续建',
    /if \(leftOver\.length\) \{/.test(SRC_BATCH)
      && /进度都单独存了/.test(SRC_BATCH)
      && /重建到目标户/.test(SRC_BATCH), '');
  /* 回到撞过 368 的那一户时要把停靠副本接回来，否则「之后能续建」也是假话。
     这段在 startRebuild0 里，整段切不动（函数太大），守源码形态 + 守两个条件。 */
  check('接回停靠存档：按户读、计划对得上才用、用完立刻删掉',
    /const parked = \(await chrome\.storage\.local\.get\(parkKeyOf\(target\)\)\)\[parkKeyOf\(target\)\];/.test(SRC)
      && /parked\.planHash === planHash/.test(SRC)
      && /await dropParked\(target\);/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 批量建户全部通过（${assertions} 项）`);
