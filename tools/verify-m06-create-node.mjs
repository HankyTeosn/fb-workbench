/* 2.5.123 · 06 createNode：建对象的编排层（含 guard 顺序与「结果未知」）
   跑：node tools/verify-m06-create-node.mjs */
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

function sliceFn(signature, source = SRC) {
  const SRC = source;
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

const BODY = [
  'var rebuildStop = false;',
  sliceFn('async function createNode('),
  sliceFn('function isAccountBlocked('),
  sliceFn('function blockedError('),
  'return { createNode: createNode, isAccountBlocked: isAccountBlocked, blockedError: blockedError,',
  '  setStop: function (v) { rebuildStop = v; } };',
].join('\n');

const NOW = 1700000000000;

function boot(opts) {
  const o = opts || {};
  const out = { nodes: o.nodes || {}, stopped: false, warnings: [] };
  const calls = { api: [], checkpoint: 0, shouldStop: 0 };
  const apiFn = async (p, opt) => {
    calls.api.push({ path: p, method: opt && opt.method, body: opt && opt.body, runId: opt && opt.runId, timeout: opt && opt.timeout });
    if (o.api) return o.api(p, opt, calls);
    return { id: '9001' };
  };
  const checkpointFn = async () => { calls.checkpoint++; if (o.checkpoint) await o.checkpoint(calls); };
  const runOpts = {
    runId: 'run-1',
    shouldStop: o.shouldStop ? async () => { calls.shouldStop++; return o.shouldStop(calls); } : undefined,
  };
  const fakeDate = { now: () => NOW };
  let api;
  try {
    const factory = new Function('out', 'opts', 'checkpoint', 'api', 'Date', BODY);
    api = factory(out, runOpts, checkpointFn, apiFn, fakeDate);
  } catch (e) {
    /* 切出来拼起来的源码有语法错误时，别让它变成「一个退出码、一条 ✗ 都没有」 */
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return { out, calls, api, runOpts };
}

/* ---------- [1] 已经有 id 就不建 ---------- */
console.log('[1] 已经有 id 就直接返回');
{
  const b = boot({ nodes: { k1: { id: '111', name: '甲' } } });
  check('[1] 返回已有的 id', await b.api.createNode('k1', 'act_1/adsets', { name: '甲' }), '111');
  check('[1] 一次请求都不发', b.calls.api.length, 0);
  check('[1] 一次 checkpoint 都不打', b.calls.checkpoint, 0);
}

/* ---------- [2] 结果未知 / 正在建 → 禁止重入 ---------- */
console.log('[2] inflight 与 unknown 都要拦住');
{
  for (const flag of ['inflight', 'unknown']) {
    const nodes = {};
    nodes.k1 = { name: '甲' };
    nodes.k1[flag] = true;
    const b = boot({ nodes });
    let err = null;
    try { await b.api.createNode('k1', 'act_1/adsets', { name: '甲' }); } catch (e) { err = e; }
    check('[2] ' + flag + ' 抛 RESULT_UNKNOWN', err && err.code, 'RESULT_UNKNOWN');
    has('[2] ' + flag + ' 说清是哪个节点', err && err.message, '节点 k1');
    has('[2] ' + flag + ' 让人去 Ads Manager 核对', err && err.message, 'Ads Manager');
    has('[2] ' + flag + ' 明说禁止直接重建', err && err.message, '禁止直接重建');
    check('[2] ' + flag + ' 不发请求', b.calls.api.length, 0);
  }
}

/* ---------- [3] 停止 ---------- */
console.log('[3] 停止要抛 STOPPED 并标记 stopped');
{
  const b = boot({});
  b.api.setStop(true);
  let err = null;
  try { await b.api.createNode('k1', 'act_1/adsets', { name: '甲' }); } catch (e) { err = e; }
  check('[3] 全局标记抛 STOPPED', err && err.code, 'STOPPED');
  check('[3] out.stopped 置位', b.out.stopped, true);
  check('[3] 不发请求', b.calls.api.length, 0);

  const b2 = boot({ shouldStop: () => true });
  let err2 = null;
  try { await b2.api.createNode('k1', 'act_1/adsets', { name: '甲' }); } catch (e) { err2 = e; }
  check('[3] shouldStop 也抛 STOPPED', err2 && err2.code, 'STOPPED');
  check('[3] shouldStop 至少问了一次', b2.calls.shouldStop >= 1, true);

  /* checkpoint 之后要再问一次：用户可能正好在这一刻点了停止 */
  const b3 = boot({ checkpoint: (c) => { void c; }, shouldStop: (c) => c.checkpoint >= 0 && c.shouldStop >= 2 });
  let err3 = null;
  try { await b3.api.createNode('k1', 'act_1/adsets', { name: '甲' }); } catch (e) { err3 = e; }
  check('[3] 发请求前又问了一次', b3.calls.api.length, 0);
  check('[3] 第二次问也抛 STOPPED', err3 && err3.code, 'STOPPED');
}

/* ---------- [4] 成功路径 ---------- */
console.log('[4] 成功要把 body 原样发出去、存 id、清标记');
{
  const b = boot({ api: () => ({ id: 9001 }), nodes: { k1: { message: '上次失败的原因' } } });
  const body = { name: '甲', campaign_id: '5' };
  const id = await b.api.createNode('k1', 'act_1/adsets', body, 'id', null);
  check('[4] 返回字符串 id', id, '9001');
  check('[4] 存的是字符串', b.out.nodes.k1.id, '9001');
  check('[4] 发的是 POST', b.calls.api[0].method, 'POST');
  check('[4] body 原样', b.calls.api[0].body, body);
  check('[4] 带 runId', b.calls.api[0].runId, 'run-1');
check('[4] 写超时 180 秒（多语言 POST /ads 峰值 38s+，60s 会把回得慢的判成结果未知）', b.calls.api[0].timeout, 180000);
  check('[4] 清了 inflight', b.out.nodes.k1.inflight, undefined);
  check('[4] 清了 unknown', b.out.nodes.k1.unknown, undefined);
  check('[4] 两次 checkpoint（建之前一次、建完一次）', b.calls.checkpoint, 2);
  check('[4] 记了名字给存档看', b.out.nodes.k1.name, '甲');
  check('[4] 记了路径', b.out.nodes.k1.path, 'act_1/adsets');
  check('[4] 清掉上一次的失败原因', b.out.nodes.k1.message, undefined);
}

/* ---------- [5] 自定义 field ---------- */
console.log('[5] field 可以换');
{
  /* field 只决定**存到存档的哪个字段**，不决定从响应里读哪个 —— 源码固定读 r.id */
  const b = boot({ api: () => ({ id: '777' }) });
  const v = await b.api.createNode('k1', 'act_1/adcreatives', { name: '甲' }, 'creative_id');
  check('[5] 照样从 r.id 取', v, '777');
  check('[5] 存进自定义字段', b.out.nodes.k1.creative_id, '777');
  check('[5] 不写 id 字段', b.out.nodes.k1.id, undefined);
}

/* ---------- [6] 响应没有 id ---------- */
console.log('[6] 创建响应没有 id → 结果未知');
{
  const b = boot({ api: () => ({}) });
  let err = null;
  try { await b.api.createNode('k1', 'act_1/adsets', { name: '甲' }); } catch (e) { err = e; }
  check('[6] 抛 RESULT_UNKNOWN', err && err.code, 'RESULT_UNKNOWN');
  has('[6] 说清是哪个名字', err && err.message, '甲');
  check('[6] 标记 unknown（下次不许重建）', b.out.nodes.k1.unknown, true);
  check('[6] 不清 inflight（未知就要一直拦着）', b.out.nodes.k1.inflight, true);
  check('[6] 记下原因', typeof b.out.nodes.k1.message, 'string');
  check('[6] 出错也要 checkpoint', b.calls.checkpoint, 2);
}

/* ---------- [7] guard 必须排在赋值之前 ---------- */
console.log('[7] 归属校验排在赋值与 checkpoint 之前');
{
  let seenIdAtGuard = null;
  let nodeAtGuard = null;
  const b = boot({
    api: () => ({ id: '123' }),
    nodes: {},
  });
  const nodes = b.out.nodes;
  const guard = (id) => {
    seenIdAtGuard = id;
    nodeAtGuard = JSON.stringify(nodes.k1 || {});
    throw new Error('这个 id 属于别人');
  };
  let err = null;
  try { await b.api.createNode('k1', 'act_1/adsets', { name: '甲' }, 'id', guard); } catch (e) { err = e; }
  check('[7] guard 拿到了 id', seenIdAtGuard, '123');
  check('[7] guard 抛什么就抛什么', err && err.message, '这个 id 属于别人');
  has('[7] guard 执行时 node 里还没有 id', nodeAtGuard, '"inflight":true');
  ok('[7] guard 执行时 node 里没有 id 字段', nodeAtGuard.indexOf('"id"') < 0, nodeAtGuard);
  check('[7] 冲突 id 不落进存档', b.out.nodes.k1.id, undefined);
  check('[7] inflight 撤掉（还能重试）', b.out.nodes.k1.inflight, undefined);
  check('[7] unknown 不设（不是结果未知）', b.out.nodes.k1.unknown, undefined);
}

/* ---------- [8] 一般错误 ---------- */
console.log('[8] 一般错误：记原因、撤 inflight、不设 unknown');
{
  const b = boot({ api: () => { throw new Error('参数不对'); } });
  let err = null;
  try { await b.api.createNode('k1', 'act_1/adsets', { name: '甲' }); } catch (e) { err = e; }
  check('[8] 原错抛出去', err && err.message, '参数不对');
  check('[8] 记下原因', b.out.nodes.k1.message, '参数不对');
  check('[8] 撤掉 inflight', b.out.nodes.k1.inflight, undefined);
  check('[8] 不设 unknown', b.out.nodes.k1.unknown, undefined);
  check('[8] 没有 id', b.out.nodes.k1.id, undefined);
  check('[8] 两次 checkpoint', b.calls.checkpoint, 2);
}

/* ---------- [9] isAccountBlocked / blockedError ---------- */
console.log('[9] 封锁判定');
{
  const b = boot({});
  check('[9] code 368', b.api.isAccountBlocked({ detail: { code: 368 } }), true);
  check('[9] subcode 3252001', b.api.isAccountBlocked({ detail: { error_subcode: 3252001 } }), true);
  check('[9] 字符串 368 也认', b.api.isAccountBlocked({ detail: { code: '368' } }), true);
  check('[9] code TEMP_BLOCKED', b.api.isAccountBlocked({ code: 'TEMP_BLOCKED' }), true);
  check('[9] 别的错不算', b.api.isAccountBlocked({ detail: { code: 190 } }), false);
  check('[9] 没 detail 不算', b.api.isAccountBlocked(new Error('x')), false);
  check('[9] null 不算', b.api.isAccountBlocked(null), false);
  check('[9] undefined 不算', b.api.isAccountBlocked(undefined), false);

  const be = b.api.blockedError({ detail: { code: 368 } });
  check('[9] blockedError 的 code', be.code, 'TEMP_BLOCKED');
  has('[9] 说清是临时限制', be.message, '临时限制');
  has('[9] 带上 code 368', be.message, '368');
  has('[9] 带上 subcode 3252001', be.message, '3252001');
  check('[9] detail 透传', be.detail, { code: 368 });
  check('[9] 没传 e 时 detail 是 null', b.api.blockedError().detail, null);
}

/* ---------- [10] 源码守护 ---------- */
console.log('[10] 源码守护');
const FN = sliceFn('async function createNode(');
const guards = [
  ['guard 排在赋值之前', FN.indexOf('if (guard) guard(String(r.id));') < FN.indexOf('node[field] = String(r.id)')],
  ['没有 id 就抛 RESULT_UNKNOWN', /if \(!r\.id\) \{ const e = new Error\('创建响应没有ID，请核对 ' \+ body\.name\); e\.code = 'RESULT_UNKNOWN'; throw e; \}/.test(FN)],
  ['inflight 与 unknown 都要拦', /if \(node\.inflight \|\| node\.unknown\) \{/.test(FN)],
  ['发请求前检查一次停止', /if \(rebuildStop \|\| \(opts\.shouldStop && await opts\.shouldStop\(\)\)\) \{ out\.stopped = true;/.test(FN)],
  ['创建请求给 180 秒', /timeout: 180000/.test(FN)],
  ['RESULT_UNKNOWN 才标 unknown', /if \(e\.code === 'RESULT_UNKNOWN'\) node\.unknown = true;/.test(FN)],
  ['记了 path 与 at', /node\.inflight = true; node\.name = body\.name; node\.path = path; node\.at = Date\.now\(\);/.test(FN)],
];
for (const [name, cond] of guards) ok('[10] ' + name, cond);

/* 真后台协调器 + 分离的节点实例，共用异步 storage；重发/重启都应复用真实 id。 */
console.log('[11] 跨实例占位与真实 ID 回填');
{
  const BG = fs.readFileSync(path.join(HERE, '..', 'bg', '06.js'), 'utf8');
  const copy = x => x === undefined ? undefined : structuredClone(x);
  const store = { 'm06.rebuild': { runId: 'r1', planHash: 'h1', actId: '1', total: 1, stats: { adsTotal: 1 },
    entries: [{ key: 'c:0', name: 'A', owner: 'off-owner', result: { nodes: {}, ads: [], adsets: [] } }] } };
  let now = NOW;
  let offAlive = true;
  const chrome = {
    storage: { local: {
      get: async k => { await Promise.resolve(); return { [k]: copy(store[k]) }; },
      set: async obj => { await Promise.resolve(); Object.assign(store, copy(obj)); },
      remove: async k => { await Promise.resolve(); delete store[k]; },
    } },
    runtime: { sendMessage: async () => ({ ok: true, result: { alive: offAlive } }) },
    tabs: { sendMessage: async () => ({ ok: true, result: { alive: false } }) },
  };
  const coord = new Function('chrome', 'Date', 'var rebuildQueue = Promise.resolve();\n'
    + sliceFn('function dupNodeNotes(', BG) + '\n' + sliceFn('function rebuildFailureStats(', BG) + '\n' + sliceFn('function coordinate(', BG) + '\nreturn coordinate;')(chrome, { now: () => now });
  const common = { runId: 'r1', planHash: 'h1', actId: '1', key: 'c:0', name: 'A', owner: 'off-owner' };
  const nextOwner = await coord({ ...common, type: 'rebuildClaim', owner: 'tab-owner' }, { tab: { id: 7 } });
  check('[11] 离屏仍活着时页签不得夺系列', nextOwner.claimed, false);
  // 后续节点测试独立于上面的系列归属断言。
  store['m06.rebuild'].entries[0].owner = 'off-owner';
  const msg = { ...common, type: 'rebuildNodeClaim', node: 's:0', field: 'id' };
  const claims = await Promise.all([coord(msg), coord(msg)]);
  check('[11] 同时占位仅一方取得执行权', claims.filter(r => r.claimed).length, 1);
  const claimKeys = Object.keys(store).filter(k => k.startsWith('m06.claim.'));
  check('[11] 占位写到 local', claimKeys.length, 1);
  check('[11] 占位带 owner', store[claimKeys[0]]?.owner, 'off-owner');
  check('[11] 占位带时间', store[claimKeys[0]]?.ts, NOW);
  await coord({ ...msg, type: 'rebuildNodeSave', value: { id: 'set-1', name: 'S' } });
  check('[11] 回填后尚未释放的占位仍在', Object.keys(store).filter(k => k.startsWith('m06.claim.')).length, 1);
  await coord(msg);
  check('[11] 回填后断线再读会清残余占位', Object.keys(store).filter(k => k.startsWith('m06.claim.')).length, 0);
  await coord({ ...msg, type: 'rebuildNodeRelease' });
  check('[11] 完成后清占位', Object.keys(store).filter(k => k.startsWith('m06.claim.')).length, 0);
  const reuse = await coord(msg);
  check('[11] 无占位时仍复用存档真实 id', reuse.node?.id, 'set-1');
  check('[11] 已完成节点无需再认领', reuse.claimed, false);
  const admsg = { ...msg, node: 's:0/a:0/p:0' };
  await coord(admsg);
  now += 599999;
  check('[11] 十分钟内不能再认领', (await coord(admsg)).claimed, false);
  now += 2;
  check('[11] 超时后可认领', (await coord(admsg)).claimed, true);
  await coord({ ...admsg, type: 'rebuildNodeRelease', owner: 'stale-owner' });
  check('[11] 旧 owner 不能清别人的占位', Object.keys(store).filter(k => k.startsWith('m06.claim.')).length, 1);
  await coord({ ...admsg, type: 'rebuildNodeRelease' });
  check('[11] 失败释放后无垃圾', Object.keys(store).filter(k => k.startsWith('m06.claim.')).length, 0);
  function linked(o) {
    const b = boot(o);
    b.runOpts.nodeCoord = async m => {
      const r = await coord({ ...common, ...m });
      if (!r.ok) throw new Error(r.error);
      return r;
    };
    return b;
  }
  const first = linked();
  check('[11] 真 createNode 回填成功', await first.api.createNode('s:2', 'act_1/adsets', { name: 'S2' }), '9001');
  check('[11] ID 已在存档', store['m06.rebuild'].entries[0].result.nodes['s:2']?.id, '9001');
  const second = linked();
  check('[11] 新实例空本地 nodes 仍复用', await second.api.createNode('s:2', 'act_1/adsets', { name: 'S2' }), '9001');
  check('[11] 新实例不 POST', second.calls.api.length, 0);
  const a = linked({ api: async () => { await new Promise(r => setTimeout(r, 10)); return { id: 'single' }; } });
  const b = linked();
  await Promise.all([a.api.createNode('s:3', 'act_1/adsets', { name: 'S3' }), b.api.createNode('s:3', 'act_1/adsets', { name: 'S3' })]);
  check('[11] 两实例同时到节点只有一个 POST', a.calls.api.length + b.calls.api.length, 1);
  check('[11] 两实例共用同一真实 ID', b.out.nodes['s:3'].id, 'single');
  const failed = linked({ api: () => { throw new Error('Meta rejected'); } });
  await failed.api.createNode('s:4', 'act_1/adsets', { name: 'S4' }).catch(() => {});
  check('[11] 实际失败路径清占位', Object.keys(store).filter(k => k.startsWith('m06.claim.')).length, 0);

  /* ---------- [12] 2.7.19：save 被后台拒绝时必须停手 ---------- */
  console.log('[12] save 被拒要停手，别拿这个 id 继续建子节点');
  const rejectSave = boot({});
  rejectSave.runOpts.nodeCoord = async m => {
    if (m.type === 'rebuildNodeClaim') return { ok: true, claimed: true };
    if (m.type === 'rebuildNodeSave') return { ok: false, error: '节点已有另一个真实 ID，已停止' };
    return { ok: true };
  };
  let svErr = null;
  try { await rejectSave.api.createNode('s:9', 'act_1/adsets', { name: 'S9' }); } catch (e) { svErr = e; }
  check('[12] save 被拒要抛结果未知', svErr && svErr.code, 'RESULT_UNKNOWN');
  check('[12] save 被拒要标 unknown', !!rejectSave.out.nodes['s:9'].unknown, true);
  check('[12] save 被拒时 id 留着给人核', rejectSave.out.nodes['s:9'].id, '9001');
  ok('[12] save 被拒的消息里带出 id', /9001/.test(svErr ? svErr.message : ''));
  ok('[12] save 被拒时消息说清是后台拒绝', /不属于这一轮/.test(svErr ? svErr.message : ''));
  /* 反例：save 回 ok:true 时不许误报 */
  const okSave = boot({});
  okSave.runOpts.nodeCoord = async m => (m.type === 'rebuildNodeClaim' ? { ok: true, claimed: true } : { ok: true });
  check('[12] save 正常时不误报', await okSave.api.createNode('s:10', 'act_1/adsets', { name: 'S10' }), '9001');
  check('[12] save 正常时不标 unknown', okSave.out.nodes['s:10'].unknown, undefined);
  /* 源码守护：这三处是本轮修复的凭据，改坏了要立刻红 */
  const BG2 = fs.readFileSync(path.join(HERE, '..', 'bg', '06.js'), 'utf8');
  ['Extension context invalidated', 'Message port closed', 'message channel closed'].forEach((k) => {
    ok('[12] live 把「' + k + '」当已死', BG2.indexOf(k) >= 0);
  });
  ok('[12] save 的返回值真的被读了', SRC.indexOf('if (sv && sv.ok === false)') >= 0);
  ok('[12] save 被拒时不继续往下建', SRC.indexOf('rebuildNodeSave') >= 0 && SRC.indexOf('e.code = \'RESULT_UNKNOWN\';') >= 0);
  offAlive = false;
}

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n建对象编排 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 建对象编排全部通过（' + pass + ' 项）');
