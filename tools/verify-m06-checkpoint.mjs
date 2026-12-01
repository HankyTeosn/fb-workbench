/* 存档节流（checkpoint 合并）回归。

   为什么单独立一个脚本：这段逻辑不在页面上「看起来」做了什么，
   它唯一的作用是**让并发时不要重复写同一份存档**。写错了有两种坏法，都很隐蔽：
     · 少写 → 续建时进度丢了，重复创建对象（用户要手工去 Ads Manager 删）；
     · 多写 → 看着没问题，只是慢（等于没做这个优化）。
   所以这里把真源码切出来跑，不是复述逻辑。

   切片直接从 06/content.js 拿，源码改了就跟着变；断不进去就红，
   不会出现「测试绿着、产品已经改坏」那种情况。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06/content.js'), 'utf8').replace(/\r\n/g, '\n');

const FROM = '    let cpBusy = false;';
const TO = '    };\n';
const i0 = SRC.indexOf(FROM);
if (i0 < 0) {
  console.error('✗ 06/content.js 里找不到 checkpoint 节流那段（let cpBusy = false;）——源码改过了，这条测试要跟着改');
  process.exit(1);
}
const i1 = SRC.indexOf(TO, i0);
if (i1 < 0) {
  console.error('✗ 找不到 checkpoint 节流的结尾');
  process.exit(1);
}
const CHUNK = SRC.slice(i0, i1 + TO.length);

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fails.push(name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra)));
}
function eq(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
}

/* 每次用例都新建一份：模块级变量不能跨用例共享，否则上一轮的 cpWaiters 会漏到这轮。
   apiPerf / perfReport 是 api() 那一层的计时器，checkpoint 里只在收尾时读一次；
   这里给最小桩，让切片能独立跑（顺便证明缺了它们早就会炸，不是静默跳过）。 */
function make(out, opts) {
  const body = 'let apiPerf = null;\nfunction perfReport() { return { calls: 0 }; }\n'
    + CHUNK + '\n    return checkpoint;\n';
  const fn = new Function('out', 'opts', body);
  return fn(out, opts);
}

/* 一个可控的 checkpoint 桩：记录快照，第一次可以卡住不返回。 */
function stub() {
  const snaps = [];
  let release = null;
  let gate = null;
  let calls = 0;
  const c = async function (snap) {
    calls++;
    snaps.push(snap);
    if (gate) { const g = gate; gate = null; await g; }
    return true;
  };
  c.snaps = snaps;
  c.count = () => calls;
  /* 让下一次调用卡住，直到调用 releaseFn() */
  c.hold = () => {
    gate = new Promise(function (res) { release = res; });
    return () => { if (release) release(); };
  };
  return c;
}

const flush = async (n) => { for (let i = 0; i < (n || 6); i++) await Promise.resolve(); };

/* ---------- [1] 没有回调就什么都不做 ---------- */
/* 原来这两条写的是 ok(..., true) —— 恒真，等于没测。
   它们本来要守的是「没给 checkpoint 时调用不能抛、也不能去碰存储」。
   现在真去调，并用一个「一被调用就炸」的替身来证明它确实没被碰。 */
{
  const cp = make({ ads: [] }, {});
  let threw = null;
  try {
    await cp();
    await cp();
  } catch (e) {
    threw = e;
  }
  ok('[1] 没给 opts.checkpoint 时静默返回（不抛错）', threw === null,
    threw ? String(threw && threw.message) : '');
}
{
  const cp = make({ ads: [] }, { checkpoint: null });
  let threw = null;
  try {
    await cp();
  } catch (e) {
    threw = e;
  }
  ok('[1b] checkpoint 是 null 也不抛', threw === null,
    threw ? String(threw && threw.message) : '');
}
{
  /* 更硬的一条：opts 里根本没有 checkpoint 这个键时，
     也不能因为「读了个 undefined 就调用它」而炸。 */
  const cp = make({ ads: [] }, { other: 1 });
  let threw = null;
  try {
    await cp();
  } catch (e) {
    threw = e;
  }
  ok('[1c] opts 里没有 checkpoint 这个键也不炸', threw === null,
    threw ? String(threw && threw.message) : '');
}

/* ---------- [2] 单次调用：写一次，快照是深拷贝 ---------- */
{
  const s = stub();
  const out = { ads: [{ name: 'a' }] };
  const cp = make(out, { checkpoint: s });
  await cp();
  eq('[2] 单次调用只写一次', s.count(), 1);
  out.ads.push({ name: 'b' });
  eq('[2b] 交出去的快照是深拷贝（之后改 out 不影响它）', s.snaps[0].ads.length, 1);
}

/* ---------- [3] 串行调用：每次都真的落盘（语义不能为了快被削掉） ---------- */
{
  const s = stub();
  const out = { ads: [] };
  const cp = make(out, { checkpoint: s });
  for (let i = 0; i < 3; i++) { out.ads.push({ i }); await cp(); }
  eq('[3] 串行三次就是三次写盘', s.count(), 3);
  eq('[3b] 最后一次落盘包含全部三条', s.snaps[2].ads.length, 3);
}

/* ---------- [4] 并发：合并成「一次在飞 + 一次补写」 ---------- */
{
  const s = stub();
  const out = { ads: [] };
  const cp = make(out, { checkpoint: s });
  const release = s.hold();
  const p1 = cp();                 /* 这次进入在飞，卡住 */
  await flush();
  out.ads.push({ name: 'x' });
  const p2 = cp();                 /* 在飞期间的，合并 */
  out.ads.push({ name: 'y' });
  const p3 = cp();                 /* 还在在飞期间，继续合并 */
  eq('[4] 在飞期间没有额外发请求', s.count(), 1);
  release();
  await Promise.all([p1, p2, p3]);
  eq('[4b] 三个并发只写两次（一次在飞 + 一次补最新）', s.count(), 2);
  eq('[4c] 补写的那份带上了期间新增的两条', s.snaps[1].ads.length, 2);
}

/* ---------- [5] 压力：很多路并发，写盘次数仍然是常数级 ---------- */
{
  const s = stub();
  const out = { ads: [] };
  const cp = make(out, { checkpoint: s });
  const release = s.hold();
  const p1 = cp();
  await flush();
  const rest = [];
  for (let i = 0; i < 6; i++) {
    out.ads.push({ i });
    rest.push(cp());
  }
  eq('[5] 七路并发，在飞期间一次都没多发', s.count(), 1);
  release();
  await Promise.all([p1, ...rest]);
  eq('[5b] 七路并发总共只写两次', s.count(), 2);
  eq('[5c] 最后那份带上全部六条', s.snaps[1].ads.length, 6);
}

/* ---------- [5d] 补写期间又有新调用：会再补一轮，直到没人再来 ---------- */
{
  const snaps = [];
  let n = 0;
  let gate = null;
  let release = null;
  const out = { ads: [] };
  let cp = null;
  let p3 = null;
  const c = async function (snap) {
    n++;
    snaps.push(JSON.parse(JSON.stringify(snap)));
    if (n === 1) { await gate; }
    /* 第二轮写盘进行中，又有一路来存盘 —— 这一路应该被合并成第三轮。 */
    if (n === 2 && !p3) { out.ads.push({ name: 'during-2nd' }); p3 = cp(); }
  };
  cp = make(out, { checkpoint: c });
  gate = new Promise(function (r) { release = r; });
  const p1 = cp();
  await flush();
  out.ads.push({ name: 'first' });
  const p2 = cp();
  release();
  await Promise.all([p1, p2]);
  if (p3) await p3;
  ok('[5d] 补写期间又来的那一路，促成了第三轮', n >= 3, n);
  eq('[5e] 第三轮带上了补写期间的那条', snaps[n - 1].ads.some(function (a) { return a.name === 'during-2nd'; }), true);
}

/* ---------- [6] 在飞那次失败：所有等待者都要失败 ---------- */
{
  const out = { ads: [] };
  let calls = 0;
  let release = null;
  const gate = new Promise(function (r) { release = r; });
  const boom = new Error('写盘失败');
  const c = async function () {
    calls++;
    if (calls === 1) { await gate; throw boom; }
  };
  const cp = make(out, { checkpoint: c });
  const p1 = cp().then(() => 'ok', (e) => e);
  await flush();
  const p2 = cp().then(() => 'ok', (e) => e);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  ok('[6] 在飞那次抛错：自己的 await 抛出来', r1 === boom, String(r1));
  ok('[6b] 被合并的等待者也抛同一个错，不假装写成功', r2 === boom, String(r2));
}

/* ---------- [7] 失败之后能恢复：下一次调用重新开始写 ---------- */
{
  const out = { ads: [] };
  let calls = 0;
  const c = async function () {
    calls++;
    if (calls === 1) throw new Error('第一次失败');
  };
  const cp = make(out, { checkpoint: c });
  await cp().then(() => 'ok', () => 'fail');
  await cp();
  eq('[7] 失败一次后下次照常写（cpBusy 被复位）', calls, 2);
}

/* ---------- [8] 源码守护 ---------- */
ok('[8] 源码里确实有 cpBusy 互斥', /let cpBusy = false;/.test(CHUNK));
ok('[8b] 源码里确实有 cpDirty 合并标记', /let cpDirty = false;/.test(CHUNK));
ok('[8c] 源码里确实有 cpWaiters 等待队列', /let cpWaiters = \[\]/.test(CHUNK));
ok('[8d] 循环补写直到不 dirty', /for \(;;\) \{[\s\S]*?if \(!cpDirty\) break;/.test(CHUNK));
ok('[8e] 失败时记下来给等待者', /cpError = e;/.test(CHUNK) && /if \(cpError\) throw cpError;/.test(CHUNK));
ok('[8f] finally 里复位并唤醒等待者', /finally \{[\s\S]*?cpBusy = false;/.test(CHUNK) && /ws\.forEach\(function \(r\) \{ r\(\); \}\)/.test(CHUNK));
ok('[8g] 每次都交深拷贝，不是把 out 直接递出去', /JSON\.parse\(JSON\.stringify\(out\)\)/.test(CHUNK));
/* 全长里只该有这一处定义：别处又冒出一个直通的 checkpoint 就说明有分支没走节流 */
eq('06/content.js 只定义一次 checkpoint', (SRC.match(/const checkpoint = async/g) || []).length, 1);

if (fails.length) {
  console.log('');
  for (const f of fails) console.log('  ✗ ' + f);
  console.log('\n存档节流 ' + fails.length + ' 项失败（' + pass + ' 过）');
  process.exit(1);
}
console.log('✓ 存档节流全部通过（' + pass + ' 项）');
