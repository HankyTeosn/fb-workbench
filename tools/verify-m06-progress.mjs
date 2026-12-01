/* 06 重建进度回归：
   content 侧 —— report() 把「建到哪了」广播出去，countDone() 数得对；
   popup 侧  —— onRebuildProgress() 接住广播把话写进 rbStat，beat() 拼那一行，
                tickLive() 每 500ms 补一拍、没 rebuildBusy 就一次都不排。
   这一层测的是「人能不能看见进度」，不是重建本身对不对（那个在 verify-m06-rebuild-*）。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { webcrypto, createHash } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CONTENT = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');
const POPUP = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');

let n = 0;
const fails = [];
function ok(name, cond, detail) {
  n++;
  if (cond) return;
  fails.push(name + (detail ? '：' + detail : ''));
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), '期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)); }

process.on('exit', () => {
  if (!fails.length) { console.log('\n✓ 重建进度全部通过（' + n + ' 项）'); return; }
  console.log('\n✗ ' + fails.length + ' 项没过（共 ' + n + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exitCode = 1;
});

/* 按花括号配平切函数体（tools/ 下各脚本都是这个套路）。 */
function sliceFn(src, sig) {
  const at = src.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = src.indexOf('{', at);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) return src.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

/* ───────────── content 侧：countDone / report ───────────── */
console.log('[1] countDone 数的是「真建成」的广告组和广告');
{
  const BODY = sliceFn(CONTENT, 'function countDone(') + '\n' + sliceFn(CONTENT, 'function report(stage, extra)') + '\n; return { countDone: countDone, report: report };';
  const mk = (out, emit) => new Function('out', 'self', 'opts', 'camp', 'adsTotal', 'setsTotal', BODY)(
    out, { FBKit: { emit } }, { runId: 'run-1', campaignKey: 'c:0' }, { name: '系列A' }, 5, 2
  );

  const out1 = { ads: [{ ok: true }, { ok: false }, { ok: true }], nodes: { 's:0': { id: '1' }, 's:1': { inflight: true }, campaign: { id: '9' } } };
  const a = mk(out1, () => {}).countDone();
  eq('[1] 只数 ok 的广告', a.adsOk, 2);
  eq('[1] 只数有 id 的广告组（inflight 不算）', a.setsOk, 1);

  const out2 = { ads: [], nodes: {} };
  eq('[1] 空 out 不炸', mk(out2, () => {}).countDone(), { adsOk: 0, setsOk: 0 });

  const out3 = { ads: [{ ok: true }], nodes: { 's:0': { id: '1' }, 's:1': { id: '2' }, 'a:0/p:0': { id: 'x' } } };
  const c = mk(out3, () => {}).countDone();
  eq('[1] 广告节点不算进广告组', c.setsOk, 2);
}

console.log('[2] report 广播的形状');
{
  const BODY = sliceFn(CONTENT, 'function countDone(') + '\n' + sliceFn(CONTENT, 'function report(stage, extra)') + '\n; return { countDone: countDone, report: report };';
  const sent = [];
  const out = { ads: [{ ok: true }], nodes: {} };
  const api = new Function('out', 'self', 'opts', 'camp', 'adsTotal', 'setsTotal', BODY)(
    out, { FBKit: { emit: (m) => sent.push(m) } }, { runId: 'run-9', campaignKey: 'c:3' }, { name: '系列Z' }, 7, 3
  );
  api.report('ad', { phase: 'ok', ad: '广告A', id: '77' });
  eq('[2] 只发了一条', sent.length, 1);
  const m = sent[0];
  eq('[2] 频道是 m06p', m.__m, 'm06p');
  eq('[2] 类型是 rebuildProgress', m.type, 'rebuildProgress');
  eq('[2] 带 runId（popup 靠它挡别的轮次）', m.runId, 'run-9');
  eq('[2] stage 原样带出', m.data.stage, 'ad');
  eq('[2] phase 原样带出', m.data.phase, 'ok');
  eq('[2] 广告名叫得出来', m.data.ad, '广告A');
  eq('[2] 系列名带上（多系列并发时才知道是哪条）', m.data.campaign, '系列Z');
  eq('[2] campaignKey 也带上', m.data.campaignKey, 'c:3');
  eq('[2] 已完成广告数', m.data.adsOk, 1);
  eq('[2] 总广告数', m.data.adsTotal, 7);
  eq('[2] 总广告组数', m.data.setsTotal, 3);
  ok('[2] 有时间戳（popup 用它算「几秒没动静」）', typeof m.data.at === 'number' && m.data.at > 0);

  /* 广播只是给人看的：emit 自己炸了不能把重建带崩 */
  const boom = new Function('out', 'self', 'opts', 'camp', 'adsTotal', 'setsTotal', BODY)(
    out, { FBKit: { emit: () => { throw new Error('no receiver'); } } }, {}, { name: 'X' }, 1, 1
  );
  let threw = '';
  try { boom.report('ad', { phase: 'start' }); } catch (e) { threw = e.message; }
  eq('[2] emit 抛错被吞掉（不影响建广告）', threw, '');

  const none = new Function('out', 'self', 'opts', 'camp', 'adsTotal', 'setsTotal', BODY)(
    out, {}, {}, { name: 'X' }, 1, 1
  );
  let threw2 = '';
  try { none.report('ad', { phase: 'start' }); } catch (e) { threw2 = e.message; }
  eq('[2] 没有 FBKit.emit 时什么都不做', threw2, '');
}

/* ───────────── popup 侧：beat / tickLive / onRebuildProgress ───────────── */
class Element {
  constructor() {
    this.value = ''; this.checked = false; this.disabled = false; this.children = [];
    this.events = {}; this.style = {}; this.classList = { add() {}, remove() {}, toggle() {} };
  }
  set textContent(v) { this.text = v; this.children = []; }
  get textContent() { return this.text || ''; }
  appendChild(v) { this.children.push(v); }
  addEventListener(k, v) { this.events[k] = v; }
}

function fixture() {
  const elements = new Map();
  const get = (id) => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const storage = {};
  const sent = [];
  const tasks = [];
  const listeners = [];
  const timers = [];
  const cleared = [];
  const plan = { campaigns: Array.from({ length: 3 }, (_, i) => ({ name: 'C' + i, adsets: [] })), stats: { campaigns: 3, adsets: 3, ads: 6 } };
  get('rbConc').value = '3'; get('rbLive').checked = true; get('rbStop').disabled = true;
  get('pageId').value = '1234567'; get('beneficiary').value = '1001'; get('payer').value = '2001';

  const ctx = vm.createContext({
    console: { log() {} }, TextEncoder, crypto: webcrypto, confirm: () => true,
    document: { getElementById: get, createElement: () => new Element(), querySelectorAll: () => [], addEventListener() {} },
    /* 定时器要「记账」；但 startRebuild 里还有用 setTimeout 做竞速的 sleep，
       真等 2500ms 会把测试拖死，所以非心跳的定时器到点就自己跑掉。
       心跳那条（500ms）故意不自动重跑：它每拍都会再排下一拍，
       放它自己转就是一个永远不停的循环，这层由测试显式调用某一拍来验。 */
    setTimeout: (fn, ms) => {
      const id = { fn: fn, ms: ms, done: false };
      timers.push(id);
      if (ms !== 500) setImmediate(() => { if (!id.done && typeof fn === 'function') fn(); });
      return id;
    },
    clearTimeout: (id) => { cleared.push(id); if (id) id.done = true; },
    chrome: {
      runtime: {
        getManifest: () => ({ version: '2.6.12' }),
        onMessage: {
          addListener: (fn) => listeners.push(fn),
          removeListener: (fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
        },
      },
      storage: { local: {
        get: async (key) => ({ [key]: storage[key] === undefined ? undefined : structuredClone(storage[key]) }),
        set: async (values) => { Object.assign(storage, structuredClone(values)); },
      } },
      tabs: {
        query: async () => [{ id: 1 }],
        sendMessage: async (_, msg) => {
          sent.push(structuredClone(msg));
          if (msg.type === 'beginRebuild') { if (!storage['m06.rebuild'] || storage['m06.rebuild'].finished) storage['m06.rebuild'] = structuredClone(msg.base); return { ok: true, result: { saved: structuredClone(storage['m06.rebuild']) } }; }
          if (msg.type === 'ping') return { ok: true, result: { act: '123' } };
          if (msg.type !== 'rebuildCampaign') return { ok: true, result: {} };
          return new Promise((resolve) => tasks.push({ msg, finish() {
            const s = storage['m06.rebuild'];
            if (s && !s.done.includes(msg.campaign.name)) s.done.push(msg.campaign.name);
            if (s) { s.stats.ads = s.done.length; s.stats.campaigns = s.done.length; }
            resolve({ ok: true, result: { runId: msg.opts.runId, result: { complete: true, campaign: { id: msg.campaign.name }, ads: [{ name: 'A', ok: true }] } } });
          } }));
        },
      },
    },
  });
  ctx.window = ctx; ctx.FBImportPlan = { buildPlan: () => plan };
  vm.runInContext(POPUP.replace(/  bind\(\);\s+loadIgnored\(\);\s+refresh\(\);/, `
    currentAct = '123'; importInfo = { headers: [], rows: [] }; importPlan = {};
    globalThis.start = startRebuild; bind();
  `), ctx);
  return { get, storage, sent, tasks, listeners, timers, cleared, start: ctx.start };
}

const tick = () => new Promise((r) => setImmediate(r));
/* 等的是「假定时器驱动的那几步走完」，不是真实时间。按次数等（原 200 次 setImmediate）
   在单独跑时够用，但 48 个脚本一起跑抢 CPU 时就不够——同一个脚本单跑三次全过、
   整批跑却偶发超时。改成按时间封顶，既不会无限等，也不受当时机器忙不忙影响。 */
async function until(fn, why) {
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) { if (fn()) return; await tick(); }
  throw new Error('等不到：' + why);
}

async function main() {
  console.log('[3] 起一轮重建后接上广播，进度写进 rbStat');
  {
    const f = fixture();
    const run = f.start();
    await until(() => f.tasks.length >= 1, '系列开建');
    eq('[3] 注册了 onMessage 监听', f.listeners.length, 1);
    const runId = f.storage['m06.rebuild'].runId;
    ok('[3] 存档里有 runId', typeof runId === 'string' && runId.length > 10);

    const fire = (data) => f.listeners.forEach((fn) => fn({ __m: 'm06p', type: 'rebuildProgress', runId: runId, data: data }));

    fire({ stage: 'campaign', phase: 'start', campaign: 'C0', adsOk: 0, adsTotal: 6 });
    ok('[3] 系列开建时说出系列名', /正在建系列 C0/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[3] 同时带上「系列 x/y」', /系列 \d+\/3/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[3] 带上「广告 x/6」', /广告 \d+\/6/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'adset', phase: 'start', set: '组一', setsOk: 0, setsTotal: 2 });
    ok('[3] 广告组开建时说出组名', /正在建广告组「组一」/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[3] 广告组带「第几个/共几个」', /（1\/2）/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'ad', phase: 'start', ad: '广告甲', adsOk: 1 });
    ok('[3] 开建某条广告时点名', /正在建「广告甲」/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'ad', phase: 'ok', ad: '广告甲', adsOk: 2, ms: 3200 });
    ok('[3] 建成时说「刚建成」', /刚建成「广告甲」/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    /* 「已跑 N 秒」只说明在等。带上单条耗时，人才看得出是这条本身重（封面要下载上传、
       多语言要塞 asset_feed）还是全网都慢（该把并发调小）。 */
    ok('[3] 建成时报出这条花了多久', /刚建成「广告甲」（3\.2s）/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[3] 建成数跟着广播往前走', /广告 2\/6/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'ad', phase: 'fail', ad: '广告乙', message: 'subcode 2490487 出价参数缺失', adsOk: 2, ms: 12000 });
    ok('[3] 失败时说「这条挂了」并带原因', /这条挂了「广告乙」/.test(f.get('rbStat').textContent) && /2490487/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[3] 失败也报耗时', /这条挂了「广告乙」（12\.0s）/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'ad', phase: 'ok', ad: '广告丁', adsOk: 3 });
    ok('[3] 没给耗时时不留空括号', !/广告丁」（）/.test(f.get('rbStat').textContent) && /刚建成「广告丁」/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'ad', phase: 'fail', ad: '广告丙', message: 'x'.repeat(200) });
    ok('[3] 失败原因太长会截断（不把整行冲垮）', f.get('rbStat').textContent.length < 260, String(f.get('rbStat').textContent.length));

    fire({ stage: 'campaign', phase: 'done', complete: true, campaign: 'C0' });
    ok('[3] 系列收尾时改口', /系列建好了/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    fire({ stage: 'campaign', phase: 'done', complete: false, campaign: 'C0' });
    ok('[3] 有告警时如实说', /系列建完但有告警/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    f.tasks.forEach((t) => { if (!t.done) { t.done = true; t.finish(); } }); await run;
  }

  console.log('[3b] 预检搬视频也要出话（原来这几十秒面板一片空白）');
  {
    const f = fixture();
    const run = f.start();
    await until(() => f.tasks.length >= 1, '系列开建');
    const runId = f.storage['m06.rebuild'].runId;
    const fire = (data) => f.listeners.forEach((fn) => fn({ __m: 'm06p', type: 'rebuildProgress', runId: runId, data: data }));

    fire({ stage: 'preflight', phase: 'video', videoDone: 0, videoTotal: 20, campaign: 'C0', campaignKey: 'c:0' });
    ok('[3b] 预检时顶部写「搬视频」', /搬视频/.test(f.get('rbPhase').textContent), f.get('rbPhase').textContent);
    ok('[3b] 说清在搬视频并给出 0/20', /正在把源视频搬进目标户 0\/20/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'preflight', phase: 'video', videoDone: 7, videoTotal: 20, campaign: 'C0', campaignKey: 'c:0' });
    ok('[3b] 数字跟着走', /正在把源视频搬进目标户 7\/20/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    /* 多系列并发时 content 各报一份，面板该显示总和而不是最后一份 */
    fire({ stage: 'preflight', phase: 'video', videoDone: 5, videoTotal: 20, campaign: 'C1', campaignKey: 'c:1' });
    ok('[3b] 多系列并发时把各系列加起来', /正在把源视频搬进目标户 12\/40/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'preflight', phase: 'video', videoDone: 1, videoTotal: 20, campaign: 'C0', campaignKey: 'c:0' });
    ok('[3b] 晚到的旧包不把数字往回画', /12\/40/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    /* 同一个 preflight 还兼「核对主页授权」，两件事不能混成一句话 */
    fire({ stage: 'preflight', phase: 'pages', pages: 3 });
    ok('[3b] 核对主页那句不混进搬视频', /正在核对主页授权（3 个）/.test(f.get('rbStat').textContent) && !/搬进目标户/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    fire({ stage: 'campaign', phase: 'start', campaign: 'C0', adsOk: 0, adsTotal: 6 });
    ok('[3b] 搬到建系列时能交棒', /正在建系列 C0/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    /* 几个系列是并发的：第 1 个已经在建广告时，第 2 个可能才刚起预检。
       实测面板会「搬视频 → 查主页 → 建系列 → 搬视频」来回跳，所以按阶段挡回退。 */
    fire({ stage: 'preflight', phase: 'video', videoDone: 20, videoTotal: 20, campaign: 'C2', campaignKey: 'c:2' });
    ok('[3b] 后到的预检包不许把阶段拉回去', !/搬进目标户/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    fire({ stage: 'adset', phase: 'start', set: '组一', setsOk: 0, setsTotal: 2 });
    fire({ stage: 'preflight', phase: 'pages', pages: 5 });
    ok('[3b] 建组之后再来的查主页也不回退', !/核对主页/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    f.tasks.forEach((t) => { if (!t.done) { t.done = true; t.finish(); } }); await run;
  }

  console.log('[4] 广播只许往前，不许把数字往回画');
  {
    const f = fixture();
    const run = f.start();
    await until(() => f.tasks.length >= 1, '开建');
    const runId = f.storage['m06.rebuild'].runId;
    const fire = (data) => f.listeners.forEach((fn) => fn({ __m: 'm06p', type: 'rebuildProgress', runId: runId, data: data }));
    fire({ stage: 'ad', phase: 'ok', ad: 'A', adsOk: 4 });
    ok('[4] 先涨到 4', /广告 4\/6/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    fire({ stage: 'ad', phase: 'start', ad: 'B', adsOk: 1 });
    ok('[4] 迟到的旧包把 adsOk 报回 1，界面仍是 4', /广告 4\/6/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    f.tasks.forEach((t) => { if (!t.done) { t.done = true; t.finish(); } }); await run;
  }

  console.log('[5] 别人的轮次不认');
  {
    const f = fixture();
    const run = f.start();
    await until(() => f.tasks.length >= 1, '开建');
    f.listeners.forEach((fn) => fn({ __m: 'm06p', type: 'rebuildProgress', runId: 'other-run', data: { stage: 'ad', phase: 'ok', ad: '别人的广告', adsOk: 9 } }));
    ok('[5] runId 不符的广播不写界面', !/别人的广告/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[5] 也不动广告计数', !/广告 9\//.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    f.listeners.forEach((fn) => fn({ __m: 'm06p', type: 'deleteProgress', runId: f.storage['m06.rebuild'].runId, data: { stage: 'ad' } }));
    ok('[5] 别的类型（删除模块的）不串台', !/deleteProgress/.test(f.get('rbStat').textContent));
    f.listeners.forEach((fn) => fn({ __m: 'scan', type: 'rebuildProgress', runId: f.storage['m06.rebuild'].runId, data: { stage: 'ad', phase: 'ok', ad: 'X' } }));
    ok('[5] 别的频道不串台', !/X/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    /* 真的接住异常再判：写死 `true` 的断言永远通过，等于没测 */
    let threw = '';
    try {
      f.listeners.forEach((fn) => fn({}));
      f.listeners.forEach((fn) => fn(null));
    } catch (e) {
      threw = String((e && e.message) || e);
    }
    ok('[5] 空消息不炸', !threw, threw);
    f.tasks.forEach((t) => { if (!t.done) { t.done = true; t.finish(); } }); await run;
  }

  console.log('[6] 跑的时候每 500ms 补一拍，跑完把监听和定时器都停掉');
  {
    const f = fixture();
    const run = f.start();
    await until(() => f.tasks.length >= 1, '开建');
    const beatsOf = (arr) => arr.filter((x) => x.ms === 500);
    ok('[6] 起跑后排了心跳', beatsOf(f.timers).length >= 1, '实际定时器 ' + f.timers.map((x) => x.ms).join(','));
    eq('[6] 心跳间隔 500ms', beatsOf(f.timers)[0].ms, 500);
    ok('[6] 心跳文案里有已跑秒数或「没动静」', /已跑 \d+ 秒|没动静/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);

    /* 心跳回调要真能把进度再画一遍 */
    f.get('rbStat').textContent = '';
    beatsOf(f.timers)[0].fn();
    ok('[6] 心跳跑起来会重画', /系列 \d+\/3/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
    ok('[6] 重画之后又排下一拍', beatsOf(f.timers).length >= 2, '实际 ' + beatsOf(f.timers).length);
    eq('[6] 第二拍也是 500ms', beatsOf(f.timers)[1].ms, 500);

    f.tasks.forEach((t) => { if (!t.done) { t.done = true; t.finish(); } });
    while (f.get('rebuildBtn').disabled) {
      for (const t of f.tasks) if (!t.done) { t.done = true; t.finish(); }
      await tick();
    }
    await run;
    eq('[6] 跑完把监听摘掉', f.listeners.length, 0);
    ok('[6] 跑完把定时器清掉', f.cleared.length >= 1, '实际 ' + f.cleared.length);
    ok('[6] 最终那句汇总没被心跳盖掉', /重建完成|本轮结束/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
  }

  console.log('[7] 环境里没有 setTimeout / onMessage 也不能把重建带崩');
  {
    const f = fixture();
    const run = f.start();
    await until(() => f.tasks.length >= 1, '开建');
    f.tasks.forEach((t) => { if (!t.done) { t.done = true; t.finish(); } });
    while (f.get('rebuildBtn').disabled) {
      for (const t of f.tasks) if (!t.done) { t.done = true; t.finish(); }
      await tick();
    }
    await run;
    ok('[7] 没有定时器也跑完了', /重建完成|本轮结束/.test(f.get('rbStat').textContent), f.get('rbStat').textContent);
  }

  console.log('[8] 源码守护');
  {
    const C = CONTENT;
    ok('[8] content 侧广播走 m06p/rebuildProgress', /__m: 'm06p', type: 'rebuildProgress'/.test(C));
    ok('[8] 广播里带 runId（防止串到别的轮次）', /runId: opts\.runId \|\| ''/.test(C));
    ok('[8] report 有 try 包着（广播失败不影响建）', /function report\(stage, extra\) \{[\s\S]{0,200}?try \{/.test(C));
    ok('[8] 广告开始处播 start', /report\('ad', \{ phase: 'start'/.test(C));
    ok('[8] 广告建成处播 ok', /report\('ad', \{ phase: 'ok'/.test(C));
    ok('[8] 广告失败处播 fail', /report\('ad', \{ phase: 'fail'/.test(C));
    ok('[8] 广告组开建/收尾都播', /report\('adset', \{ phase: 'start'/.test(C) && /report\('adset', \{ phase: 'done'/.test(C));
    ok('[8] 系列开建/收尾都播', /report\('campaign', \{ phase: 'start'/.test(C) && /report\('campaign', \{ phase: 'done'/.test(C));

    const P = POPUP;
    ok('[8] popup 侧只认 rebuildProgress', /msg\.type !== 'rebuildProgress'/.test(P));
    ok('[8] popup 侧按 runId 挡别的轮次', /if \(msg\.runId !== runId\) return;/.test(P));
    ok('[8] 广告计数取「存盘值」和「广播值」里大的那个', /Math\.max\(Number\(made\.ads\) \|\| 0, liveAds\)/.test(P));
    ok('[8] 心跳间隔 500ms', /setTimeout\(tickLive, 500\)/.test(P));
    ok('[8] 没有 rebuildBusy 就不排心跳', /if \(!rebuildBusy\) return;/.test(P));
    ok('[8] 沙箱里没有 setTimeout 就退化成只靠广播', /typeof setTimeout !== 'function'/.test(P));
    ok('[8] 收摊时摘监听', /removeListener\(onRebuildProgress\)/.test(P));
    ok('[8] 收摊时清定时器', /clearTimeout\(rebuildTicker\)/.test(P));
    ok('[8] 「几秒没动静」两档提示都在', /20/.test(P) && /秒没动静，可能在重试或撞限流/.test(P) && /⏳ '/.test(P));
    /* 单条耗时：有它才看得出「慢」是某条本身重，还是全网都慢该调小并发。
       两端都要有——只在一端加等于没加。 */
    ok('[8] content 侧每条广告开始计时', /const tAd = Date\.now\(\);/.test(C));
    ok('[8] content 侧建成/失败都带上耗时', (C.match(/ms: Date\.now\(\) - tAd/g) || []).length >= 4);
    ok('[8] popup 侧把耗时显示出来', /Number\(d\.ms\) > 0/.test(P) && /toFixed\(1\)/.test(P));
    /* 预检搬视频：这几十秒原来是全空白，面板数秒数到 20 就报「可能在重试或撞限流」。
       两端都要有，只在一端加等于没加。 */
    ok('[8] content 侧预检开工先报一次', /report\('preflight', \{ phase: 'video', videoDone: 0, videoTotal: probe\.length \}\)/.test(C));
    ok('[8] content 侧每探完一条报一次', /probeDone\+\+;[\s\S]{0,120}?report\('preflight', \{ phase: 'video', videoDone: probeDone/.test(C));
    ok('[8] content 侧还有 2 秒心跳（快路下一批同时收尾，中间没有包）', /setInterval\(function \(\) \{[\s\S]{0,200}?\}, 2000\)/.test(C));
    ok('[8] content 侧收尾清掉心跳', /clearInterval\(probeTick\)/.test(C));
    ok('[8] popup 侧认 preflight 这个 stage', /d\.stage === 'preflight'/.test(P));
    ok('[8] popup 侧多系列按系列累加（不是只看最后一份）', /videoProg\.forEach\(function \(v\) \{ sumDone \+= v\.done/.test(P));
    ok('[8] popup 侧「核对主页」和「搬视频」不混成一句', /d\.phase === 'pages'/.test(P) && /正在核对主页授权/.test(P));
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
