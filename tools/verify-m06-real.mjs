/* 用真实导出表跑 06/plan.js 的 buildPlan，核对分组规模。

   这几份是用户真实用过的表（工作台 01 清洗导出后的 xlsx）：ID 三列被清空，
   层级靠 FB Path Key 保留。合成夹具能测判据，测不出「真实表里到底长什么样」——
   比如 5ZZZ 那张 30 行是 5 个同名系列，只有 Path Key 能把它们分开；这种表
   一旦退回按名字，5 个系列会并成 1 个，而合成夹具永远不会自然长出这种形状。

   默认去桌面找，找不到就跳过（不判失败）——它依赖用户本机的私有素材，
   不能成为别人那边「全绿」的前提。用法：
     node tools/verify-m06-real.mjs
     node tools/verify-m06-real.mjs --dir=D:\\导出
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const NS = path.join(ROOT, '01/lib/engine');

const argDir = (process.argv.find((a) => a.startsWith('--dir=')) || '').slice(6);
const DIR = argDir || process.env.M06_DIR || '';

/* 期望值来自 2026-11-25 实测，每份表后面那句是它的「看点」——
   写期望而不是写「和上次一样」，是为了改坏分组时能直接看出坏在哪一档。 */
/* altDiff / altSame / noAlt 三档是 2026-11-26 实测的真实分布，用来钉住
   「Permalink 第二来源」这条在真表上的形状：
     altDiff —— 主列和 Permalink 是两个不同的号（5ZZZ 全部 30 条都是这样，
                也正是这批表催生了 2.7.2：主列 30/30 读不到，Permalink 30/30 能用）
     altSame —— 两个号一样（帖子表），resolveVideo 里 adVideoAlt 会返空，不该白探一遍
     noAlt   —— 表里根本没有 Permalink 列（巴铁 / 多语言），只能靠主列和语言位
   合成夹具能测判据，测不出「真表里到底哪一档占多数」——这三档一旦变了，
   说明解析口径或 permalinkVideoId 的判据动了，值得挡一下。 */
const CASES = [
  { file: '5ZZZ - 666.xlsx', camps: 5, sets: 30, ads: 30, note: '5 个系列（名字已被导出器加上（2）…（5）），Path Key 是抗改名的那道保险', altDiff: 30, altSame: 0, noAlt: 0 },
  { file: '巴铁.xlsx', camps: 2, sets: 2, ads: 10, note: '没有 Path Key、ID 全空，退回按名字', altDiff: 0, altSame: 0, noAlt: 10 },
  { file: '多语言.xlsx', camps: 1, sets: 1, ads: 8, note: '9 个 Additional Body，1 系列 1 组', altDiff: 0, altSame: 0, noAlt: 8 },
  { file: '帖子.xlsx', camps: 2, sets: 2, ads: 10, note: 'Body 带换行，2 系列', altDiff: 0, altSame: 10, noAlt: 0 },
];

let pass = 0;
let fail = 0;
const bad = [];
function check(name, cond, detail) {
  if (cond) {
    pass++;
    return true;
  }
  fail++;
  bad.push(name + (detail ? ' — ' + detail : ''));
  return false;
}

/* 引擎是 IIFE，挂到 globalThis.FBAdCleaner；plan.js 挂到 globalThis.FBImportPlan。
   只装这三份：parseXlsx 依赖的 xmlUnescape 在 40-xlsx.js 里自带。 */
const g = {};
for (const f of ['00-ns.js', '10-codec.js', '40-xlsx.js']) {
  const src = fs.readFileSync(path.join(NS, f), 'utf8');
  new Function('globalThis', src)(g);
}
const E = g.FBAdCleaner;
if (!E || typeof E.parseXlsx !== 'function') {
  console.error('✗ 01 引擎没载入（parseXlsx 缺失）');
  process.exit(1);
}
new Function('globalThis', fs.readFileSync(path.join(ROOT, '06/plan.js'), 'utf8'))(g);
const P = g.FBImportPlan;
if (!P || typeof P.buildPlan !== 'function') {
  console.error('✗ 06/plan.js 没载入（buildPlan 缺失）');
  process.exit(1);
}

let skipped = 0;
for (const c of CASES) {
  const p = path.join(DIR, c.file);
  if (!fs.existsSync(p)) {
    skipped++;
    console.log('· 跳过 ' + c.file + '（' + DIR + ' 里没有）');
    continue;
  }
  const u8 = new Uint8Array(fs.readFileSync(p));
  const sheet = await E.parseXlsx(u8);
  const plan = P.buildPlan(sheet, {});
  const camps = plan.campaigns || [];
  const sets = camps.reduce((n, x) => n + (x.adsets || []).length, 0);
  const ads = camps.reduce(
    (n, x) => n + (x.adsets || []).reduce((m, s) => m + (s.ads || []).length, 0),
    0
  );
  const tag = '[' + c.file + '] ';
  check(tag + '系列数 ' + c.camps, camps.length === c.camps, '实际 ' + camps.length + '（' + c.note + '）');
  check(tag + '广告组数 ' + c.sets, sets === c.sets, '实际 ' + sets);
  check(tag + '广告数 ' + c.ads, ads === c.ads, '实际 ' + ads);

  /* 真表是全覆盖的：不该冒出「只有 N/M 行带 xx」这类降级提示。
     冒出来说明判据把干净数据也当成半覆盖了——那是最难发现的一类回归。 */
  const text = (plan.warnings || []).join('\n');
  check(tag + '没有 ID 半覆盖提示', !/行带 Ad Set ID|行带 Campaign ID/.test(text));
  check(tag + '没有 Path Key 半覆盖提示', !/行带 FB Path Key/.test(text));

  /* 视频号的第二来源在真表上的分布（不联网，只看 buildPlan 的产物）。 */
  const adsAll = [];
  for (const x of camps) for (const s of x.adsets || []) for (const a of s.ads || []) adsAll.push(a);
  const altDiff = adsAll.filter((a) => a.videoId && a.videoIdAlt && String(a.videoIdAlt) !== String(a.videoId)).length;
  const altSame = adsAll.filter((a) => a.videoId && a.videoIdAlt && String(a.videoIdAlt) === String(a.videoId)).length;
  const noAlt = adsAll.filter((a) => !a.videoIdAlt).length;
  check(tag + '主列与 Permalink 是两个号的 ' + c.altDiff, altDiff === c.altDiff, '实际 ' + altDiff + '（这批是 2.7.2 的起因：主列读不到、Permalink 能用）');
  check(tag + '两列同号的 ' + c.altSame, altSame === c.altSame, '实际 ' + altSame + '（同号时 adVideoAlt 返空，不该白探一遍）');
  check(tag + '没有第二来源的 ' + c.noAlt, noAlt === c.noAlt, '实际 ' + noAlt + '（表里没 Permalink 列）');

  /* 明细留一行，失败时能立刻看出是哪一档塌的 */
  const shape = camps
    .map((x) => (x.adsets || []).map((s) => (s.ads || []).length).join('+'))
    .join(' | ');
  console.log('· ' + c.file + ' → ' + camps.length + '/' + sets + '/' + ads + '  [' + shape + ']'
    + '  视频号 主列≠Permalink ' + altDiff + ' / 同号 ' + altSame + ' / 无备选 ' + noAlt);
}

if (skipped === CASES.length) {
  console.log('· 一份真实表都没找到，跳过（用 --dir= 指定目录）');
  process.exit(0);
}

if (fail) {
  console.error('\n✗ 真实表回归失败 ' + fail + ' 项：');
  for (const b of bad) console.error('   · ' + b);
  process.exit(1);
}
console.log('\n✓ 真实表回归全部通过（' + pass + ' 项' + (skipped ? '，跳过 ' + skipped + ' 份' : '') + '）');
