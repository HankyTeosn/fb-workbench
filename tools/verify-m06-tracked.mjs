/* 2.5.131 · 06 trackedRebuildCampaign：两个标签页同时点重建时谁说了算
   跑：node tools/verify-m06-tracked.mjs */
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

const FN = sliceFn('function trackedRebuildCampaign(');

/* ---------- 假时钟 ---------- */
function mkClock() {
  let now = 0;
  let seq = 0;
  let queue = [];
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const at = now + (Number(ms) || 0);
      const id = ++seq;
      queue.push({ id, at, seq: id, fn });
      return id;
    },
    clearTimeout(id) { queue = queue.filter((t) => t.id !== id); },
    pending: () => queue.length,
    async tick(ms) {
      const target = now + ms;
      for (;;) {
        queue.sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
        const t = queue[0];
        if (!t || t.at > target) break;
        queue.shift();
        now = t.at;
        t.fn();
        await Promise.resolve();
      }
      now = target;
      await Promise.resolve();
    },
  };
}

async function drive(clock, promise) {
  let done = false;
  let value;
  let err = null;
  promise.then((v) => { done = true; value = v; }, (e) => { done = true; err = e; });
  for (let i = 0; i < 2000 && !done; i++) {
    await Promise.resolve();
    if (done) break;
    if (clock.pending()) await clock.tick(1);
    else await Promise.resolve();
  }
  if (!done) throw new Error('假时钟卡住了：还挂着 ' + clock.pending() + ' 个定时器');
  if (err) throw err;
  return value;
}

const OWNER = 'owner-abc';

/* opts:
     claimSeq      —— rebuildClaim 依次返回什么
     readSeq       —— rebuildRead 依次返回什么（默认 saved.stop=false）
     run           —— rebuildCampaign 的实现
     active        —— opts.active
     planHash      —— opts.planHash（默认有）
     campaignKey   —— opts.campaignKey */
function boot(opts) {
  const o = opts || {};
  const clock = o.clock || mkClock();
  const calls = [];
  const coord = o.coord || {};

  const rebuildClaim = coord.rebuildClaim || [];
  const rebuildRead = coord.rebuildRead || [];
  const rebuildSave = coord.rebuildSave || [];
  let claimAt = 0;
  let readAt = 0;
  let saveAt = 0;

  const savedBase = o.saved || { planHash: 'H1', actId: '1' };

  const rebuildCoord = async (msg) => {
    calls.push({ type: msg.type, key: msg.key, runId: msg.runId, entry: msg.entry, release: msg.release });
    if (msg.type === 'rebuildClaim') {
      const r = rebuildClaim[claimAt++];
      if (r) return r;
      return { claimed: true, entry: { owner: OWNER, result: null, publishPending: false }, saved: savedBase };
    }
    if (msg.type === 'rebuildRead') {
      const r = rebuildRead[readAt++];
      if (r) return r;
      return { saved: Object.assign({ stop: false }, savedBase) };
    }
    if (msg.type === 'rebuildSave') {
      const r = rebuildSave[saveAt++];
      if (r) return r;
      return { ok: true };
    }
    return {};
  };

  const runCalls = [];
  const rebuildCampaign = async (camp, actId, o2) => {
    runCalls.push({ camp, actId, opts: o2 });
    if (o.run) return o.run(camp, actId, o2, { clock, calls });
    return { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] };
  };

  const actCalls = [];
  const activate = async (ids, runId) => {
    actCalls.push(ids.slice());
    if (o.activate) return o.activate(ids, runId, { clock });
    return [{ id: ids[0], ok: true }];
  };

  const dupCalls = [];
  const dupNodes = (result) => {
    dupCalls.push(result);
    return (o.dup || {})[JSON.stringify(result)] || [];
  };

  const activeRebuilds = new Map();
  const factory = new Function(
    'rebuildCampaign', 'rebuildCoord', 'dupNodes', 'activate', 'rebuildStop', 'rebuildOwner',
    'activeRebuilds', 'setTimeout',
    FN + '\n; return trackedRebuildCampaign;',
  );
  const fn = factory(rebuildCampaign, rebuildCoord, dupNodes, activate, o.stop === true, OWNER, activeRebuilds, clock.setTimeout.bind(clock));

  return {
    fn,
    clock,
    calls,
    runCalls,
    actCalls,
    dupCalls,
    activeRebuilds,
    opts: Object.assign({ runId: 'R1', planHash: 'H1' }, o.opts || {}),
  };
}

const CAMP = { name: '系列甲' };

/* ---------- [1] 没有 planHash 就不走协调层 ---------- */
console.log('[1] 没有 planHash 直接建，不碰协调层');
{
  const b = boot({ opts: { runId: 'R1', planHash: undefined } });
  let r = null;
  let threw = null;
  try { r = await drive(b.clock, b.fn(CAMP, '1', b.opts)); } catch (e) { threw = e; }
  check('[1] 不抛（没有 planHash 就是最朴素的建一遍）', threw && threw.message, null);
  check('[1] 走了 rebuildCampaign', b.runCalls.length, 1);
  check('[1] 一次协调都没调', b.calls.length, 0);
  check('[1] 返回 {result}', Object.keys(r || {}).join(','), 'result');
}

/* ---------- [2] 同一个系列并发只跑一次 ---------- */
console.log('[2] 同一系列并发只跑一次');
{
  const b = boot();
  const p1 = b.fn(CAMP, '1', b.opts);
  const p2 = b.fn(CAMP, '1', b.opts);
  check('[2] 拿到同一个 Promise', p1 === p2, true);
  await drive(b.clock, p1);
  check('[2] rebuildCampaign 只跑一次', b.runCalls.length, 1);
  check('[2] 跑完从缓存里退掉', b.activeRebuilds.size, 0);
}

/* ---------- [3] 存档与请求不匹配 ---------- */
console.log('[3] 存档与当前请求不匹配就抛');
{
  const b = boot({ saved: { planHash: 'H2', actId: '1' } });
  let err = null;
  try { await drive(b.clock, b.fn(CAMP, '1', b.opts)); } catch (e) { err = e; }
  has('[3] planHash 不一致要说明', err && err.message, '重建存档与当前请求不匹配');
  check('[3] 一个创建请求都没发', b.runCalls.length, 0);

  const b2 = boot({ saved: { planHash: 'H1', actId: '2' } });
  let err2 = null;
  try { await drive(b2.clock, b2.fn(CAMP, '1', b2.opts)); } catch (e) { err2 = e; }
  has('[3] actId 不一致也算不匹配', err2 && err2.message, '重建存档与当前请求不匹配');
}

/* ---------- [4] 没拿到执行权就等 ---------- */
console.log('[4] 没拿到执行权就等别人落盘');
{
  const b = boot({
    coord: {
      rebuildClaim: [
        { claimed: false, entry: { owner: 'other' }, saved: { planHash: 'H1', actId: '1' } },
        { claimed: true, entry: { owner: OWNER, result: { complete: true, campaign: { id: 'c9' }, adsets: [], ads: [] }, publishPending: false }, saved: { planHash: 'H1', actId: '1' } },
      ],
      /* rebuildRead 的返回形状和 claim 一样（协调层统一返回）：
         只给 { saved } 的话 claim.entry 是空，源码会当成「对方没结果」直接返回 {} */
      /* read 自己不给执行权（claimed:false）—— 必须真的再 claim 一次才拿到 */
      rebuildRead: [
        { claimed: false, entry: { owner: 'other', result: { complete: true, campaign: { id: 'c9' }, adsets: [], ads: [] }, publishPending: false }, saved: { stop: false, planHash: 'H1', actId: '1' } },
      ],
    },
  });
  const r = await drive(b.clock, b.fn(CAMP, '1', b.opts));
  /* 拿到执行权时 entry 里已经有完成的结果 —— 直接用，不重跑 */
  check('[4] 不重跑', b.runCalls.length, 0);
  check('[4] 用别人的结果', r && r.result && r.result.campaign && r.result.campaign.id, 'c9');
  check('[4] 真的重新认领了一次（不是直接信 read）', b.calls.filter((c) => c.type === 'rebuildClaim').length, 2);
  ok('[4] 中间睡过（300ms 轮询）', b.clock.now() >= 300, 'now=' + b.clock.now());
}

/* ---------- [5] 等到底也没拿到执行权 ---------- */
console.log('[5] 等到底也没拿到执行权：不落盘，只把不成立的结果打成未知');
{
  const b = boot({
    coord: {
      rebuildClaim: [
        { claimed: false, entry: { owner: 'other' }, saved: { planHash: 'H1', actId: '1' } },
        { claimed: false, entry: { owner: 'other', result: { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] } }, saved: { planHash: 'H1', actId: '1' } },
        { claimed: false, entry: { owner: null, result: { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] } }, saved: { planHash: 'H1', actId: '1' } },
      ],
      /* 等到底也没人认领：read 回来的是「owner 已经释放、但结果还在」 */
      rebuildRead: [{ claimed: false, entry: { owner: null, result: { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] } }, saved: { stop: false, planHash: 'H1', actId: '1' } }],
    },
    dup: { [JSON.stringify({ complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] })]: ['广告组 100 同时在 s:1 和 s:2'] },
  });
  const r = await drive(b.clock, b.fn(CAMP, '1', b.opts));
  const res = r && r.result;
  check('[5] 有重复就作废完成状态', res && res.complete, false);
  check('[5] 标成结果未知', res && res.fatal, 'RESULT_UNKNOWN');
  has('[5] 说清哪儿重复了', (res && res.fatalMessage) || '', '广告组 100 同时在 s:1 和 s:2');
  has('[5] 让人去核一下', (res && res.fatalMessage) || '', 'Ads Manager');
  check('[5] 这个页面不落盘', b.calls.filter((c) => c.type === 'rebuildSave').length, 0);
  check('[5] 它到底调了哪些协调动作', b.calls.map((c) => c.type).join(','), 'rebuildClaim,rebuildRead');
}

/* ---------- [6] 等到的结果干净就原样返回 ---------- */
console.log('[6] 等到的结果干净就原样用');
{
  const waited = { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] };
  const b = boot({
    coord: {
      rebuildClaim: [
        { claimed: false, entry: { owner: 'other' }, saved: { planHash: 'H1', actId: '1' } },
      ],
      rebuildRead: [
        { claimed: false, entry: { owner: null, result: waited }, saved: { planHash: 'H1', actId: '1' } },
      ],
    },
  });
  const r = await drive(b.clock, b.fn(CAMP, '1', b.opts));
  check('[6] 原样返回别人的结果', r && r.result, waited);
  check('[6] 没重复跑一遍', b.runCalls.length, 0);
}

/* ---------- [7] 存档里写着已完成但有重复 ---------- */
console.log('[7] 存档里记着已完成，但有重复 —— 这个完成状态不作数');
{
  const stale = { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] };
  const b = boot({
    coord: {
      rebuildClaim: [
        { claimed: true, entry: { owner: OWNER, result: stale, publishPending: false }, saved: { planHash: 'H1', actId: '1' } },
      ],
    },
    dup: { [JSON.stringify(stale)]: ['广告 9 同时在两个广告组'] },
    run: () => ({ complete: true, campaign: { id: 'c2' }, adsets: [], ads: [] }),
  });
  const r = await drive(b.clock, b.fn(CAMP, '1', b.opts));
  const firstSave = b.calls.filter((c) => c.type === 'rebuildSave')[0] || {};
  const savedResult = firstSave.entry && firstSave.entry.result;
  check('[7] 先把旧的完成状态打回未知并落盘', savedResult && savedResult.fatal, 'RESULT_UNKNOWN');
  has('[7] 落盘的原因说清哪儿重复', (savedResult && savedResult.fatalMessage) || '', '广告 9 同时在两个广告组');
  check('[7] 重跑之后拿到新结果', r && r.result && r.result.campaign.id, 'c2');
}

/* ---------- [8] checkpoint 落盘要带 publishPending ---------- */
console.log('[8] checkpoint 落盘带 publishPending');
{
  const b = boot({
    opts: { runId: 'R1', planHash: 'H1', active: true },
    run: async (camp, actId, o2) => {
      const v = { complete: false, campaign: { id: 'c1' }, adsets: [], ads: [] };
      await o2.checkpoint(v);
      return { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] };
    },
  });
  await drive(b.clock, b.fn(CAMP, '1', b.opts));
  const saves = b.calls.filter((c) => c.type === 'rebuildSave');
  const cp = saves.find((x) => x.entry && x.entry.result && x.entry.result.complete === false);
  ok('[8] checkpoint 落过一次盘', !!cp);
  check('[8] 未完成时 publishPending 是 false', cp && cp.entry.publishPending, false);
}

{
  /* 反过来：active + 已完成 → 这次 checkpoint 的 publishPending 必须是 true。
     后面用哨兵错误隔开，免得最终那次落盘替它作答。 */
  const b = boot({
    opts: { runId: 'R1', planHash: 'H1', active: true },
    run: async (camp, actId, o2) => {
      const v = { complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] };
      await o2.checkpoint(v);
      throw new Error('哨兵：写完就停');
    },
  });
  try { await drive(b.clock, b.fn(CAMP, '1', b.opts)); } catch (e) { /* 哨兵，忽略 */ }
  const saves = b.calls.filter((c) => c.type === 'rebuildSave');
  const cp = saves.find((x) => x.entry && x.entry.result && x.entry.result.complete === true);
  ok('[8b] checkpoint 落过一次盘', !!cp);
  check('[8b] active + 已完成时 publishPending 是 true', cp && cp.entry.publishPending, true);
}

/* ---------- [9] 完成后逐条发布 ---------- */
console.log('[9] 完成后逐条激活');
{
  const b = boot({
    opts: { runId: 'R1', planHash: 'H1', active: true },
    run: () => ({
      complete: true,
      campaign: { id: 'c1' },
      adsets: [{ id: 's1' }],
      ads: [{ id: 'a1', ok: true }, { id: 'a2', ok: false }],
    }),
  });
  const r = await drive(b.clock, b.fn(CAMP, '1', b.opts));
  const ids = b.actCalls.map((x) => x[0]);
  /* 只开系列本身。以前这里连组和成功的广告一起开——那正是「勾了『建完把系列开启』，
     表里写着 PAUSED 的组和广告也被静默改成 ACTIVE」的旧口径（codex 审查第 1 条）。
     组和广告各自该是什么状态由表里的 Ad Set Run Status / Ad Status 决定，
     发布这一步不许再覆盖它们。 */
  check('[9] 只激活系列本身，不连带组和广告', ids.join(','), 'c1');
  check('[9] 失败的广告不激活', ids.indexOf('a2') >= 0, false);
  check('[9] 结果里只记系列那一条激活结果', (r.result.activation || []).map((x) => x && x.id), ['c1']);
}

/* ---------- [10] 不是 active 就不发布 ---------- */
console.log('[10] 不是 active 就不发布');
{
  const b = boot({
    opts: { runId: 'R1', planHash: 'H1' },
    run: () => ({ complete: true, campaign: { id: 'c1' }, adsets: [], ads: [] }),
  });
  await drive(b.clock, b.fn(CAMP, '1', b.opts));
  check('[10] 一次 activate 都没调', b.actCalls.length, 0);
}

{
  /* 存档里还挂着「待发布」：外层放行了，内层必须靠 active 挡住 */
  const done = { complete: true, campaign: { id: 'c1' }, adsets: [{ id: 's1' }], ads: [{ id: 'a1', ok: true }] };
  const b = boot({
    opts: { runId: 'R1', planHash: 'H1' },
    coord: {
      rebuildClaim: [{ claimed: true, entry: { owner: OWNER, result: done, publishPending: true }, saved: { planHash: 'H1', actId: '1' } }],
    },
  });
  await drive(b.clock, b.fn(CAMP, '1', b.opts));
  check('[10b] 存着待发布但这次不是 active → 一次 activate 都没调', b.actCalls.length, 0);
}

/* ---------- [11] 建的过程抛错要落盘 ---------- */
console.log('[11] 建的过程抛错要落盘再抛');
{
  const b = boot({
    run: async () => { throw new Error('账户被临时封锁'); },
  });
  let err = null;
  try { await drive(b.clock, b.fn(CAMP, '1', b.opts)); } catch (e) { err = e; }
  has('[11] 原错抛出去', err && err.message, '账户被临时封锁');
  const saves = b.calls.filter((c) => c.type === 'rebuildSave');
  ok('[11] 抛之前落过盘', saves.length >= 1, String(saves.length));
  const last = saves[saves.length - 1] || {};
  has('[11] 落盘里记了错误', (last.entry && last.entry.error) || '', '账户被临时封锁');
  check('[11] 落盘时释放执行权', last.release, true);
}

/* ---------- [12] 成功后释放执行权 ---------- */
console.log('[12] 成功后释放执行权');
{
  const b = boot();
  await drive(b.clock, b.fn(CAMP, '1', b.opts));
  const saves = b.calls.filter((c) => c.type === 'rebuildSave');
  check('[12] 最后一次落盘 release=true', (saves[saves.length - 1] || {}).release, true);
}

/* ---------- [13] 停止标记 ---------- */
console.log('[13] 停止标记要传到 rebuildCampaign');
{
  let got = null;
  const b = boot({
    run: async (camp, actId, o2) => { got = o2; return { complete: false }; },
    coord: { rebuildRead: [{ saved: { stop: false, planHash: 'H1', actId: '1' } }] },
  });
  await drive(b.clock, b.fn(CAMP, '1', b.opts));
  ok('[13] 传了 shouldStop', got && typeof got.shouldStop === 'function', String(got && got.shouldStop));
  ok('[13] 传了 checkpoint', got && typeof got.checkpoint === 'function', String(got && got.checkpoint));
}

{
  /* 真的跑一次 shouldStop：存档里 stop:true 时必须回 true，false 时回 false */
  let got = null;
  const b = boot({
    run: async (camp, actId, o2) => { got = o2; return { complete: false }; },
    coord: {
      rebuildRead: [
        { saved: { stop: true, planHash: 'H1', actId: '1' } },
        { saved: { stop: false, planHash: 'H1', actId: '1' } },
      ],
    },
  });
  await drive(b.clock, b.fn(CAMP, '1', b.opts));
  check('[13b] 存档说停就是停', got ? await got.shouldStop() : null, true);
  check('[13b] 存档说不听就不听', got ? await got.shouldStop() : null, false);
}

/* ---------- [14] 源码守护 ---------- */
console.log('[14] 源码守护');
const guards = [
  ['没有 planHash 就不走协调层', /if \(!opts \|\| !opts\.planHash\) \{[\s\S]{0,700}?return rebuildCampaign\(camp, actId, opts\)\.then\(result => \(\{ result \}\)\)\.catch\(e => \{[\s\S]{0,300}?QUOTA_EXHAUSTED/.test(FN)],
  ['同一系列并发只跑一次', /if \(activeRebuilds\.has\(localKey\)\) return activeRebuilds\.get\(localKey\);/.test(FN)],
  ['完成后从缓存里退掉', /pending\.finally\(\(\) => activeRebuilds\.delete\(localKey\)\)/.test(FN)],
  ['校验 planHash 与 actId', /claim\.saved\.planHash !== opts\.planHash \|\| claim\.saved\.actId !== actId/.test(FN)],
  ['等别人的时候每 300ms 读一次', /await new Promise\(r => setTimeout\(r, 300\)\);/.test(FN)],
  ['等到的结果也要校验归属', /const waited = \(claim\.entry && claim\.entry\.result\) \|\| \{\};/.test(FN)],
  ['这个页面没有执行权时不落盘', /这一页没有执行权，不落盘/.test(FN)],
  ['旧完成状态不直接信', /if \(result && result\.complete\) \{\s*\r?\n\s*const stale = dupNodes\(result\);/.test(FN)],
  ['创建完成与待发布同次落盘', /publishPending: !!opts\.active && !!value\.complete/.test(FN)],
  ['发布时逐条看停止标记', /if \(rebuildStop \|\| \(await rebuildCoord\(Object\.assign\(\{ type: 'rebuildRead' \}, common\)\)\)\.saved\.stop\) break;/.test(FN)],
];
for (const [name, cond] of guards) ok('[14] ' + name, cond);

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n并发重建  ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 并发重建全部通过（' + pass + ' 项）');
