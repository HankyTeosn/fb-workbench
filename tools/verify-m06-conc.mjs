/* 并发额度分配：两种表形状都要能跑开，且乘积不超过 flight。

   这段代码不复制逻辑，直接从 06/content.js 切出来跑——复制一份来测，
   测的就变成「我抄得对不对」，源码真改坏了它照样绿。

   要验的事：
   1) 组很多时额度是不是真给了组间；
   2) 组只有 1 个、组内很多时额度是不是真给了组内（这是修之前掉进全串行的形状）；
   3) 乘积会不会超过 flight（超了就是撞 368 的风险）；
   4) 形状退化（0 组、组内 0 条）时会不会算出 NaN/0 把 mapLimit 打崩；
   5) popup 那个旋钮（opts.adConc）是不是真的能把它压下来。

   大多数用例显式传 flight，这样改默认值不会连带一堆断言；
   默认值本身单独在 [0] 里验。 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

/* 从 flight 那行切到 adConc 那行结束，原样执行。 */
/* 从 flight 那行切到 adConc 那行结束，原样执行。 */
const FROM = '    const concKnob = Math.max(1, Math.min(6, Number(opts.adConc == null ? 3 : opts.adConc) || 3));';
const TO = '    const adConc = Math.max(1, Math.min(Math.min(adsInSet || 1, adCap), Math.floor(flight / setConc) || 1));';
const i0 = SRC.indexOf(FROM);
const i1 = SRC.indexOf(TO);
if (i0 < 0 || i1 < i0) {
  console.error('✗ 在 06/content.js 里找不到并发分配那段代码——源码改过了，这条测试要跟着改');
  process.exit(1);
}
const CHUNK = SRC.slice(i0, i1 + TO.length);

function alloc(setsInCamp, adsInSet, opts) {
  const camp = { adsets: Array.from({ length: setsInCamp }, () => ({ ads: new Array(adsInSet).fill({}) })) };
  const body = CHUNK + '\n return { flight: flight, setConc: setConc, adConc: adConc };';
  return new Function('camp', 'opts', body)(camp, opts || {});
}
const pair = (a) => [a.setConc, a.adConc];

let n = 0;
function eq(name, got, want) {
  assert.deepStrictEqual(got, want);
  n++;
  console.log('  ✓ ' + name + '  ' + JSON.stringify(got));
}
function guard(name, ok) {
  assert.ok(ok, name);
  n++;
  console.log('  ✓ ' + name);
}

console.log('[0] 默认 flight 是 4（2.7.17：多语言内联单条 12~16 秒，3 路太慢）');
{
  /* 全局并发 = 面板「同时建几个系列」（最多 4）× flight。
     3×4=12 是能接受的上限；再高容易撞 Meta 账户级频率限制（368，整户停摆半小时）。
     原来这一层只有 2，提到 3 是 +50%。 */
  eq('默认 flight', alloc(8, 8).flight, 4);
}

console.log('[1] 真表形状一：1 个组 8 条广告（修之前这里是全串行，比重建前还慢）');
{
  const a = alloc(1, 8);
  eq('组 1 条内 8：额度全给组内', pair(a), [1, 4]);
  eq('乘积不超过 flight', a.setConc * a.adConc <= a.flight, true);
}

console.log('[2] 真表形状二：8 个组每组 1 条');
{
  const a = alloc(8, 1);
  eq('组 8 条内 1：额度全给组间', pair(a), [4, 1]);
  eq('乘积不超过 flight', a.setConc * a.adConc <= a.flight, true);
}

console.log('[3] 混合形状：3 个组每组 5 条');
{
  const a = alloc(3, 5);
  eq('组 3 条内 5：3 组并行，组内串行', pair(a), [3, 1]);
  eq('乘积不超过 flight', a.setConc * a.adConc <= a.flight, true);
}

console.log('[4] 2 个组每组 8 条：额度按组数劈开，余数给组内');
{
  const a = alloc(2, 8);
  eq('组 2 × 组内 2（4 正好劈两半）', pair(a), [2, 2]);
  eq('乘积不超过 flight', a.setConc * a.adConc <= a.flight, true);
  eq('flight=2 时只够组间', pair(alloc(2, 8, { flight: 2 })), [2, 1]);
}

console.log('[5] 退化形状不能算出 0 或 NaN');
{
  /* 组内 0 条时 adConc 落到 1 是对的：没有广告就没有组内并发的需求，
     这里只要保证不是 0/NaN（0 会让 mapLimit 一个 worker 都起不来）。 */
  eq('0 组 0 条', pair(alloc(0, 0)), [1, 1]);
  eq('5 组 0 条（组还是能并行，组内没广告）', pair(alloc(5, 0)), [4, 1]);
  const a = alloc(0, 0);
  eq('没有 NaN', Number.isFinite(a.setConc) && Number.isFinite(a.adConc), true);
  eq('都至少是 1', a.setConc >= 1 && a.adConc >= 1, true);
}

console.log('[6] flight 可调，且被夹在 1~8');
{
  eq('flight=1 全串行', pair(alloc(8, 8, { flight: 1 })), [1, 1]);
  eq('flight=6 时组 6 × 组内 1', pair(alloc(8, 8, { flight: 6 })), [6, 1]);
  eq('flight=99 被夹到 8', alloc(8, 8, { flight: 99 }).flight, 8);
  eq('flight=0 被夹到 1', alloc(8, 8, { flight: 0 }).flight, 1);
  /* 乱填的值退化成 1（最保守、全串行），不是悄悄放大到默认值：
     这是「宁慢不撞」的方向——瞎填一个字符串不该换来更大并发。 */
  eq('flight 非数字退化成 1', alloc(8, 8, { flight: 'x' }).flight, 1);
}

console.log('[7] setConc 还能手工压（上层保留控制权）');
{
  eq('setConc=1 时组内吃满', pair(alloc(8, 4, { setConc: 1, flight: 4 })), [1, 4]);
  eq('setConc 超过组数就按组数', pair(alloc(2, 4, { setConc: 9, flight: 4 })), [2, 2]);
}

console.log('[7b] opts.adConc 是天花板（popup 那个旋钮拧到 1 就该真的一个一个来）');
{
  /* 这个旋钮原来只压组内。组间也并发之后如果不把它算进去，
     用户拧到 1 想「一个一个来」，实际还是几路在飞。 */
  eq('adConc=1 时组内压到 1', pair(alloc(1, 8, { adConc: 1 })), [1, 1]);
  eq('adConc=4 时 flight 给到 6（旋钮表达了「我要快」）', alloc(1, 8, { adConc: 4 }).flight, 6);
  eq('adConc=6 时 flight 还是 6（上限就是 6，不再跟着涨）', alloc(1, 8, { adConc: 6 }).flight, 6);
  eq('adConc=9 被夹到 6', alloc(1, 8, { adConc: 9 }).flight, 6);
  eq('adConc 缺省时不额外压', alloc(1, 8).adConc, 4);
  eq('adConc 传 0 退化成不压（不是 0 路）', alloc(1, 8, { adConc: 0 }).adConc, 4);
  eq('adConc=1（一个一个来）时 flight 也压到 2，组间不该 4 路在飞', alloc(8, 8, { adConc: 1 }).flight, 2);
}

console.log('[8] 源码守护：两层并发真的都被 mapLimit 用上了');
{
  guard('组间走 setConc', /await mapLimit\(camp\.adsets, setConc, buildOneSet\);/.test(SRC));
  guard('组内走 adConc', /await mapLimit\(set\.ads, adConc, buildOneAd\);/.test(SRC));
  guard('组内不再自己另算一份 adConc', !/const adConc = Math\.max\(1, Math\.min\(2, Number\(opts\.adConc/.test(SRC));
  /* 2.7.17：默认值从 3 提到 4（多语言内联创意单条 12~16 秒，3 组并发时 15 条要 70 秒），
     上限从 6 提到 8，面板旋钮拧到 4 时给 6。 */
  guard('flight 有上下限（不能无限放大撞 368）', /Math\.min\(8, Number\(opts\.flight == null \? \(concKnob <= 1 \? 2 : concKnob >= 4 \? 6 : 4\) : opts\.flight\) \|\| 1\)/.test(SRC));
  guard('旋钮 1→2 / 2~3→4 / 4→6', /concKnob <= 1 \? 2 : concKnob >= 4 \? 6 : 4/.test(SRC));
  guard('旋钮值先夹到 1..6', /const concKnob = Math\.max\(1, Math\.min\(6, Number\(opts\.adConc == null \? 3 : opts\.adConc\) \|\| 3\)\)/.test(SRC));
  guard('传 0 不会被 || 吞成默认值', /opts\.flight == null \? \(concKnob <= 1 \? 2 : concKnob >= 4 \? 6 : 4\) : opts\.flight/.test(SRC));
  guard('setConc 传 0 也不被吞', /opts\.setConc == null \? Infinity : opts\.setConc/.test(SRC));
  guard('adConc 旋钮进了组内并发的算式', /Math\.min\(adsInSet \|\| 1, adCap\)/.test(SRC));
}

console.log('\n✓ 并发分配全部通过（' + n + ' 项）');
