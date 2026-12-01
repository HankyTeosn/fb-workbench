/* 接口计时表：perfStart / perfNote / perfReport。

   这张表是「重建到底慢在哪」的唯一证据来源——面板上那行「N 条 HTTP / X 秒 / 平均 Y 毫秒」
   和「接口耗时分布」全靠它。所以它自己必须是对的：归并错了会把不同请求算成一类，
   排序错了会指向错误的目标，清空早了会丢掉最后一个系列的样本。

   切 06/content.js 里那三个函数的真源码来跑，不抄逻辑。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fails.push(name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra)));
}
function eq(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
}

function sliceFn(sig) {
  const i0 = SRC.indexOf(sig);
  if (i0 < 0) throw new Error('找不到：' + sig);
  let d = 0;
  let started = false;
  for (let i = i0; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') { d++; started = true; }
    else if (c === '}') {
      d--;
      if (started && d === 0) return SRC.slice(i0, i + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}

const BODY = 'let apiPerf = null;\n'
  + sliceFn('function perfStart() {') + '\n'
  + sliceFn('function perfNote(path, ms, wires) {') + '\n'
  + sliceFn('function perfReport() {') + '\n'
  + 'return { perfStart: perfStart, perfNote: perfNote, perfReport: perfReport,'
  + ' peek: () => apiPerf };';

function make() {
  // eslint-disable-next-line no-new-func
  return new Function(BODY)();
}

/* ---------- [1] 还没 start 的时候 ---------- */
{
  const m = make();
  eq('[1] 没 start 就 report 返回 null', m.perfReport(), null);
  m.perfNote('act_1/campaigns', 100, 1);
  eq('[1] 没 start 就 note 不报错、也不记账', m.peek(), null);
  eq('[1b] 之后 report 仍是 null', m.perfReport(), null);
}

/* ---------- [2] 一次调用 ---------- */
{
  const m = make();
  m.perfStart();
  eq('[2] start 之后是空表', m.peek(), { calls: 0, wires: 0, ms: 0, slow: [] });
  m.perfNote('act_1/campaigns', 200, 1);
  const r = m.perfReport();
  eq('[2] calls 计一次', r.calls, 1);
  eq('[2] wires 累计真正发出的 HTTP 数', r.wires, 1);
  eq('[2] ms 取整', r.ms, 200);
  eq('[2] 平均按 wires 算', r.avg, 200);
  eq('[2] slow 里一条', r.slow.length, 1);
  eq('[2b] slow 项带 path/n/ms/max', r.slow[0], { path: 'act_1/campaigns', n: 1, ms: 200, max: 200 });
}

/* ---------- [3] 同一类请求攒在一起 ---------- */
{
  const m = make();
  m.perfStart();
  m.perfNote('act_1/adcreatives', 300, 1);
  m.perfNote('act_1/adcreatives', 500, 1);
  m.perfNote('act_1/adcreatives', 100, 1);
  const r = m.perfReport();
  eq('[3] 三次同路径算一类', r.slow.length, 1);
  eq('[3] n 累加', r.slow[0].n, 3);
  eq('[3] ms 累加', r.slow[0].ms, 900);
  eq('[3] max 取最大而不是最后一个', r.slow[0].max, 500);
  eq('[3] 总数也对', r.calls, 3);
}

/* ---------- [4] 路径归并 ---------- */
{
  const m = make();
  m.perfStart();
  m.perfNote('act_123456789/adcreatives', 100, 1);
  m.perfNote('act_987654321/adcreatives', 100, 1);
  const r = m.perfReport();
  eq('[4] 不同户的同一种请求归成一类', r.slow.length, 1);
  ok('[4] 长数字替换成 <id>', /act_<id>\/adcreatives/.test(r.slow[0].path), r.slow[0].path);
  eq('[4] 归并后 n=2', r.slow[0].n, 2);
}

/* ---------- [5] 查询串不算路径的一部分 ---------- */
{
  const m = make();
  m.perfStart();
  m.perfNote('act_1/ads?fields=id,name&limit=10', 100, 1);
  m.perfNote('act_1/ads', 100, 1);
  const r = m.perfReport();
  eq('[5] 带查询串和不带的算同一类', r.slow.length, 1);
  eq('[5] path 里没有 ?', r.slow[0].path, 'act_1/ads');
}

/* ---------- [6] 版本重试：一次调用多发几条 HTTP ---------- */
{
  const m = make();
  m.perfStart();
  m.perfNote('act_1/adcreatives', 900, 3);
  const r = m.perfReport();
  eq('[6] wires 记真实条数', r.wires, 3);
  eq('[6] calls 仍是一次逻辑调用', r.calls, 1);
  eq('[6] 平均按 HTTP 条数摊', r.avg, 300);
}

/* ---------- [7] slow 排序与截断 ---------- */
{
  const m = make();
  m.perfStart();
  for (let i = 0; i < 15; i++) m.perfNote('act_1/p' + i, (i + 1) * 100, 1);
  const r = m.perfReport();
  eq('[7] 最多留 12 条', r.slow.length, 12);
  eq('[7] 最慢的排第一', r.slow[0].ms, 1500);
  ok('[7] 严格降序', r.slow.every((x, i, a) => i === 0 || a[i - 1].ms >= x.ms));
  ok('[7] 最慢的那条没被截掉', r.slow[0].path === 'act_1/p14', r.slow[0].path);
}

/* ---------- [8] report 之后清空 ---------- */
{
  const m = make();
  m.perfStart();
  m.perfNote('act_1/campaigns', 100, 1);
  const first = m.perfReport();
  eq('[8] 第一次有数据', first.calls, 1);
  eq('[8] 取走之后表清空', m.peek(), null);
  eq('[8] 第二次返回 null（不会把上一个系列的样本重复报一遍）', m.perfReport(), null);

  m.perfStart();
  m.perfNote('act_1/adsets', 50, 1);
  const third = m.perfReport();
  eq('[8b] 重新 start 后是新的一轮', third.calls, 1);
  eq('[8b] 只有新那条', third.slow[0].path, 'act_1/adsets');
}

/* ---------- [9] 空表 ---------- */
{
  const m = make();
  m.perfStart();
  const r = m.perfReport();
  eq('[9] start 完就 report 不崩', r.calls, 0);
  eq('[9] 平均不会 NaN（wires 为 0）', r.avg, 0);
  eq('[9] slow 是空数组', r.slow, []);
}

/* ---------- [10] 产品侧的接线 ---------- */
{
  ok('[10] api() 里真的在记（finally 分支，抛错也记）',
    /finally\s*\{[^}]{0,200}perfNote\(path, clock\(\) - t0, wires\)/.test(SRC));
  ok('[10b] 版本重试时给 wires 加数',
    /wires\+\+/.test(SRC));
  ok('[10c] 每次重建开头重置计时（不带着上一轮的样本）',
    /if \(!apiPerf\) perfStart\(\);/.test(SRC));
  ok('[10d] checkpoint 收尾时把表塞进返回值',
    /out\.perf = perfReport\(\)/.test(SRC));
  ok('[10e] 面板读的是 perf 里的字段',
    /r\.perf\.wires/.test(fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8')));
}

const TOTAL = pass + fails.length;
if (fails.length) {
  console.log('\n✗ 接口计时表：' + fails.length + ' 项失败（' + pass + ' 过 / ' + TOTAL + ' 总）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✓ 接口计时表全部通过（' + pass + ' 项）');
