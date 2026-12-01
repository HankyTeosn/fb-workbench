/* 06/content.js 的 deleteAds：批量删广告 + 进度节流 + 回读兜底
   跑法：node tools/verify-m06-delete.mjs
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
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '    ' + String(detail)));
}
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push(name + '    期望 ' + b + '，实际 ' + a);
}
function has(name, text, part) {
  ok(name, String(text).indexOf(part) >= 0, '「' + String(text) + '」里没有「' + part + '」');
}

/* 按花括号配平切一个函数 */
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('括号没配平：' + signature);
}
function sliceConst(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  const end = SRC.indexOf(';', at);
  return SRC.slice(at, end + 1);
}

const BODY = [
  sliceConst('const DELETE_CONCURRENCY'),
  sliceFn('async function deleteAds('),
].join('\n') + '\nreturn { deleteAds: deleteAds };';

/* 假时钟：setTimeout 进队列，自己推 */
function mkClock() {
  let now = 1000000;
  let seq = 0;
  const q = [];
  const api = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++seq; q.push({ id, at: now + (ms || 0), fn, seq: id }); return id; },
    clearTimeout: (id) => { const i = q.findIndex((x) => x.id === id); if (i >= 0) q.splice(i, 1); },
    tick: (ms) => {
      const target = now + (ms || 0);
      for (;;) {
        q.sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
        if (!q.length || q[0].at > target) break;
        const t = q.shift();
        now = t.at;
        t.fn();
      }
      now = target;
    },
    pending: () => q.length,
  };
  return api;
}

/* 驱动一个 async 函数：反复推时钟直到它落定 */
async function drive(clock, promise) {
  let done = false;
  let value;
  let err = null;
  promise.then((v) => { done = true; value = v; }, (e) => { done = true; err = e; });
  for (let i = 0; i < 3000 && !done; i++) {
    await Promise.resolve();
    if (done) break;
    if (clock.pending()) clock.tick(1);
    else await Promise.resolve();
  }
  if (!done) throw new Error('假时钟卡住了：还挂着 ' + clock.pending() + ' 个定时器');
  if (err) throw err;
  return value;
}

/* 造一个沙箱 */
function boot(opts) {
  const o = opts || {};
  const clock = mkClock();
  const calls = {
    api: [],
    repair: [],
    drop: 0,
    progress: [],
  };
  const STOP = o.stop || Object.create(null);

  /* api 桩：默认 DELETE 成功 */
  const apiFn = async (p, opt) => {
    calls.api.push({ p, opt });
    if (o.api) return o.api(p, opt, calls, clock);
    return { ok: true };
  };
  const repairAndDelete = async (id) => {
    calls.repair.push(id);
    if (o.repairThrows) throw o.repairThrows;
    return true;
  };
  const dropPlaceholder = async () => { calls.drop++; };
  const FakeDate = { now: () => clock.now() };

  const make = new Function(
    'api', 'isGone', 'isUnfixable', 'isTransient', 'repairAndDelete', 'dropPlaceholder',
    'STOP', 'Date', 'setTimeout', BODY
  );
  const out = make(
    apiFn,
    o.isGone || (() => false),
    o.isUnfixable || (() => false),
    o.isTransient || (() => false),
    repairAndDelete,
    dropPlaceholder,
    STOP,
    FakeDate,
    clock.setTimeout
  );

  return {
    clock,
    calls,
    api: out,
    STOP,
    onProgress: (p) => calls.progress.push(p),
  };
}

console.log('[1] 空列表与并发数');
{
  const b = boot();
  const r = await b.api.deleteAds([], b.onProgress, 3);
  check('[1] 空列表直接返回空数组', r, []);
  check('[1] 空列表一次请求都不发', b.calls.api.length, 0);
  check('[1] 空列表也不报进度', b.calls.progress.length, 0);
}
{
  /* 并发数：不传用默认 10；传大夹到 14；传 0 / 负数 / 非数字回落默认 */
  /* 用「同时最多几条在跑」来反推 limit */
  const seen = {};
  for (const [label, val] of [['不传', undefined], ['传 2', 2], ['传 99', 99], ['传 0', 0], ['传 -5', -5], ['传 abc', 'abc']]) {
    let live = 0;
    let peak = 0;
    const b2 = boot({
      api: async (p, opt, calls, clock) => {
        live++; peak = Math.max(peak, live);
        await new Promise((r) => clock.setTimeout(r, 10));
        live--;
        return {};
      },
    });
    const p = b2.api.deleteAds(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'], null, val);
    await drive(b2.clock, p);
    seen[label] = peak;
  }
  check('[1] 传 2 就只并行 2 条', seen['传 2'], 2);
  ok('[1] 传 99 夹到 14 以内', seen['传 99'] <= 14, '峰值 ' + seen['传 99']);
  check('[1] 传 0 回落默认 10', seen['传 0'], 10);
  check('[1] 传 -5 夹到 1（不是回落默认）', seen['传 -5'], 1);
  check('[1] 传 abc 回落默认 10', seen['传 abc'], 10);
}

console.log('[2] 三种删除结果');
{
  const b = boot({ api: async () => ({ ok: true }) });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[2] 删成功 state=ok', r[0].state, 'ok');
  check('[2] 删成功 message', r[0].message, '已删除');
  check('[2] 没走修复', r[0].repaired, false);
  check('[2] 只发了一次 DELETE', b.calls.api.length, 1);
  check('[2] 用的是 DELETE 方法', b.calls.api[0].opt.method, 'DELETE');
}
{
  const b = boot({
    api: async () => { const e = new Error('not found'); e.detail = { code: 100 }; throw e; },
    isGone: () => true,
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[2] 本来就不在了也算 ok', r[0].state, 'ok');
  has('[2] 说清是不在了', r[0].message, '本来就不在了');
  check('[2] 只试一次不重试', b.calls.api.length, 1);
}
{
  const b = boot({
    api: async () => { const e = new Error('body 失效'); e.detail = { error_user_msg: '这个帖子已经没了' }; throw e; },
    isUnfixable: () => true,
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[2] 先救再删也算 ok', r[0].state, 'ok');
  check('[2] 标记 repaired', r[0].repaired, true);
  has('[2] 说清是替换创意后删的', r[0].message, '替换占位创意');
  check('[2] 调了一次 repairAndDelete', b.calls.repair, ['a']);
  check('[2] 没去回读（救成功了）', b.calls.api.length, 1);
}
{
  const b = boot({
    api: async () => { const e = new Error('body 失效'); e.detail = { error_user_msg: '这个帖子已经没了' }; throw e; },
    isUnfixable: () => true,
    repairThrows: (() => { const e = new Error('还是不行'); e.detail = { error_user_msg: '创意失效不可替换' }; return e; })(),
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[2] 救不回来算失败', r[0].state, 'fail');
  has('[2] 把 FB 的原因带上', r[0].message, '创意失效不可替换');
}

console.log('[3] 重试与回读兜底');
{
  let n = 0;
  const b = boot({
    api: async () => {
      n++;
      if (n < 3) { const e = new Error('临时故障'); e.detail = { code: 2 }; throw e; }
      return { ok: true };
    },
    isTransient: (e) => e.detail && e.detail.code === 2,
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[3] 暂时性错误重试到成功', r[0].state, 'ok');
  check('[3] 一共试了三次', n, 3);
  ok('[3] 两次重试都等了时间', b.clock.now() >= 1000000 + 400 + 800, '时钟走到 ' + b.clock.now());
}
{
  /* 重试都用完还是失败 → 回读发现已经删了 */
  let n = 0;
  const b = boot({
    api: async (p, opt) => {
      if (opt && opt.method === 'DELETE') { n++; const e = new Error('Invalid parameter'); throw e; }
      return { status: 'DELETED', effective_status: 'DELETED' };
    },
    isTransient: () => true,
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[3] 回读是 DELETED 就算删成功', r[0].state, 'ok');
  has('[3] 说清是回读确认的', r[0].message, '回读确认');
  check('[3] DELETE 试了三次', n, 3);
}
{
  const b = boot({
    api: async (p, opt) => {
      if (opt && opt.method === 'DELETE') throw new Error('Invalid parameter');
      return { status: 'ARCHIVED', effective_status: 'ARCHIVED' };
    },
    isTransient: () => true,
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[3] 归档仍算失败', r[0].state, 'fail');
  has('[3] 但要说明只是归档没真删', r[0].message, '现为归档状态');
}
{
  const b = boot({
    api: async (p, opt) => {
      if (opt && opt.method === 'DELETE') throw new Error('Invalid parameter');
      throw new Error('回读也失败了');
    },
    isTransient: () => true,
  });
  const r = await drive(b.clock, b.api.deleteAds(['a'], b.onProgress, 1));
  check('[3] 回读失败按原错误记（不吞成成功）', r[0].state, 'fail');
}

console.log('[4] 进度');
{
  const b = boot({ api: async () => ({ ok: true }) });
  await drive(b.clock, b.api.deleteAds(['a', 'b', 'c'], b.onProgress, 1));
  const phases = b.calls.progress.map((p) => p.phase);
  check('[4] 开始时报一次（phase=delete）', phases[0], 'delete');
  check('[4] 结束时再报一次', phases[phases.length - 1], 'delete');
  const items = b.calls.progress.filter((p) => p.phase === 'item');
  check('[4] 每条都单独报一次 item', items.length, 3);
  check('[4] item 带 id', items.map((x) => x.id).sort(), ['a', 'b', 'c']);
  check('[4] item 带这一条的结论', items[0].state, 'ok');
  check('[4] 计数对得上', [items[2].done, items[2].total, items[2].ok, items[2].fail], [3, 3, 3, 0]);
  check('[4] 带着并发数', b.calls.progress[0].limit, 1);
}
{
  /* 节流：两次 report 间隔不到 120ms 就不报 */
  const b = boot({ api: async () => ({ ok: true }) });
  const p = b.api.deleteAds(['a', 'b', 'c', 'd', 'e', 'f'], b.onProgress, 1);
  await drive(b.clock, p);
  const agg = b.calls.progress.filter((x) => x.phase === 'delete');
  ok('[4] 进度被节流（不是每条都报 delete）', agg.length < 8, '报了 ' + agg.length + ' 次');
  ok('[4] 但首尾必报', agg.length >= 2, '报了 ' + agg.length + ' 次');
}
{
  /* onProgress 抛错不能把删除带崩 */
  const b = boot({ api: async () => ({ ok: true }) });
  let threw = null;
  const bad = () => { throw new Error('进度回调炸了'); };
  const r = await drive(b.clock, b.api.deleteAds(['a', 'b'], bad, 1).catch((e) => { threw = e; return null; }));
  check('[4] 进度回调抛错不影响删除', threw, null);
  check('[4] 结果照样齐', r && r.length, 2);
}

console.log('[5] 停止与服务收尾');
{
  const stop = { r1: true };
  const b = boot({ stop });
  const r = await drive(b.clock, b.api.deleteAds(['a', 'b', 'c'], b.onProgress, 1, 'r1'));
  check('[5] 停止后一条都不删', b.calls.api.length, 0);
  check('[5] 结果数组长度不变（都是空洞）', r.length, 3);
}
{
  const b = boot({ api: async () => ({ ok: true }) });
  await drive(b.clock, b.api.deleteAds(['a', 'b'], b.onProgress, 1));
  check('[5] 收尾时清一次占位创意', b.calls.drop, 1);
}
{
  const b = boot();
  await drive(b.clock, b.api.deleteAds([], null, 1));
  check('[5] 空列表不碰占位创意', b.calls.drop, 0);
}

console.log('[6] 源码守护');
const guards = [
  ['deleteAds 并发上限 14', () => /Math\.min\(Number\(concurrency\) \|\| DELETE_CONCURRENCY, 14\)/.test(SRC)],
  ['进度节流 120ms', () => /now - lastAt < 120/.test(SRC)],
  ['首尾强制报进度', () => (SRC.match(/report\(true\);/g) || []).length >= 2],
  ['DELETE 用 method: DELETE', () => /api\(id, \{ method: 'DELETE' \}\)/.test(SRC)],
  ['isGone 当已删', () => /if \(isGone\(e\)\) \{ state = 'ok'/.test(SRC)],
  ['isUnfixable 先救再删', () => /await repairAndDelete\(id\);/.test(SRC)],
  ['暂时性错误退避 400ms 递增', () => /400 \* \(attempt \+ 1\)/.test(SRC)],
  ['最多试三次', () => /for \(let attempt = 0; attempt < 3; attempt\+\+\)/.test(SRC)],
  ['失败后回读 status/effective_status', () => /fields: 'status,effective_status'/.test(SRC)],
  ['回读失败不吞成成功', () => /读不到就按原错误记，别把失败吞成成功/.test(SRC)],
  ['停止看 STOP[runId]', () => /if \(runId && STOP\[runId\]\) break;/.test(SRC)],
];
guards.forEach(([name, fn]) => {
  ok('守护：' + name, fn() === true, '源码里没找到这条');
});

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('删除与回读 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exitCode = 1;
} else {
  console.log('✓ 删除与回读全部通过（' + pass + ' 项）');
}
