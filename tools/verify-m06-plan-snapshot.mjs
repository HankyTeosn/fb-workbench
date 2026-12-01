/* 2.5.126 · 06/popup.js planSnapshot：重建计划的快照
   跑：node tools/verify-m06-plan-snapshot.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'popup.js'), 'utf8');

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

const NOW = 1700000000000;
const SRC_FN = sliceFn('function planSnapshot(');

let factory;
try {
  factory = new Function('Date', SRC_FN + '\n; return planSnapshot;');
} catch (e) {
  throw new Error('切出来的源码拼不起来：' + e.message);
}
const planSnapshot = factory({ now: () => NOW });

/* ---------- [1] 没有计划 ---------- */
console.log('[1] 没有计划就给 null');
{
  check('[1] null → null', planSnapshot(null, 'act_1'), null);
  check('[1] undefined → null', planSnapshot(undefined, 'act_1'), null);
}

/* ---------- [2] 顶层 ---------- */
console.log('[2] 顶层字段');
{
  const s = planSnapshot({ campaigns: [] }, 'act_123456');
  check('[2] at 是当前时间', s.at, NOW);
  check('[2] act 剥掉 act_ 前缀', s.act, '123456');
  check('[2] 没有系列给空数组', s.campaigns, []);
}

/* ---------- [3] 三层映射 ---------- */
console.log('[3] 系列 → 组 → 广告');
{
  const plan = {
    campaigns: [
      {
        name: '系列甲', objective: 'OUTCOME_SALES',
        adsets: [
          {
            name: '组一', pageId: '777', pixelId: '999', optimizationGoal: 'OFFSITE_CONVERSIONS',
            dailyBudget: 5000,
            ads: [
              { name: '广告一', kind: 'video', link: 'https://a.test', cta: 'SHOP_NOW', videoId: 'v1' },
            ],
          },
        ],
      },
    ],
  };
  const s = planSnapshot(plan, 'act_1');
  check('[3] 系列名', s.campaigns[0].name, '系列甲');
  check('[3] 系列目标', s.campaigns[0].objective, 'OUTCOME_SALES');
  check('[3] 组名', s.campaigns[0].adsets[0].name, '组一');
  check('[3] 组的 pageId', s.campaigns[0].adsets[0].pageId, '777');
  check('[3] 组的 pixelId', s.campaigns[0].adsets[0].pixelId, '999');
  check('[3] 组的优化目标', s.campaigns[0].adsets[0].optimizationGoal, 'OFFSITE_CONVERSIONS');
  check('[3] 组的日预算', s.campaigns[0].adsets[0].dailyBudget, 5000);
  check('[3] 广告名', s.campaigns[0].adsets[0].ads[0].name, '广告一');
  check('[3] 广告类型', s.campaigns[0].adsets[0].ads[0].kind, 'video');
  check('[3] 广告链接', s.campaigns[0].adsets[0].ads[0].link, 'https://a.test');
  check('[3] 广告 CTA', s.campaigns[0].adsets[0].ads[0].cta, 'SHOP_NOW');
  check('[3] 广告 videoId', s.campaigns[0].adsets[0].ads[0].videoId, 'v1');
}

/* ---------- [4] 缺字段的默认值 ---------- */
console.log('[4] 缺字段给空串 / null，不给 undefined');
{
  const s = planSnapshot({ campaigns: [{ name: 'C', adsets: [{ name: 'S', ads: [{}] }] }] }, 'act_1');
  const c = s.campaigns[0];
  const st = c.adsets[0];
  const a = st.ads[0];
  check('[4] 系列目标给空串', c.objective, '');
  check('[4] 组 pageId 给空串', st.pageId, '');
  check('[4] 组 pixelId 给空串', st.pixelId, '');
  check('[4] 组优化目标给空串', st.optimizationGoal, '');
  check('[4] 组日预算给 null', st.dailyBudget, null);
  /* 钉住现状：name 是原样取的（没有 || '' 兜底），缺了就进不了 JSON */
  check('[4] 广告名原样（缺了就是 undefined）', a.name, undefined);
  check('[4] 广告 type 给空串', a.kind, '');
  check('[4] 广告链接给空串', a.link, '');
  check('[4] 广告 CTA 给空串', a.cta, '');
  check('[4] 广告 videoId 给空串', a.videoId, '');
  check('[4] 广告 imageHash 给空串', a.imageHash, '');
  check('[4] 广告 postId 给空串', a.postId, '');
  check('[4] 广告 productSetId 给空串', a.productSetId, '');
  check('[4] 没有 languages 给空数组', a.langs, []);
}

/* ---------- [5] 广告层的 pageId 继承组的 ---------- */
console.log('[5] 广告没写 pageId 就继承组的');
{
  const s = planSnapshot({
    campaigns: [{ name: 'C', adsets: [{ name: 'S', pageId: '777', ads: [{}, { pageId: '888' }] }] }],
  }, 'act_1');
  const ads = s.campaigns[0].adsets[0].ads;
  check('[5] 没写就继承组', ads[0].pageId, '777');
  check('[5] 写了就用自己的', ads[1].pageId, '888');
}

/* ---------- [6] 语言位 ---------- */
console.log('[6] 语言位取 locale，没有就取 name');
{
  const s = planSnapshot({
    campaigns: [{
      name: 'C',
      adsets: [{
        name: 'S',
        ads: [{ languages: [{ locale: 'en_US' }, { name: 'English' }, { locale: '' }, {}] }],
      }],
    }],
  }, 'act_1');
  check('[6] 有 locale 用 locale', s.campaigns[0].adsets[0].ads[0].langs[0], 'en_US');
  check('[6] 没有 locale 用 name', s.campaigns[0].adsets[0].ads[0].langs[1], 'English');
  check('[6] 空值被筛掉（只剩两条）', s.campaigns[0].adsets[0].ads[0].langs.length, 2);
}

/* ---------- [7] 值类型归一 ---------- */
console.log('[7] 数字类型的 id 要转成字符串');
{
  const s = planSnapshot({
    campaigns: [{ name: 'C', adsets: [{ name: 'S', pageId: 777, ads: [{ videoId: 123, imageHash: 456 }] }] }],
  }, 'act_1');
  check('[7] pageId 数字转字符串', s.campaigns[0].adsets[0].pageId, '777');
  check('[7] videoId 数字转字符串', s.campaigns[0].adsets[0].ads[0].videoId, '123');
  check('[7] imageHash 数字转字符串', s.campaigns[0].adsets[0].ads[0].imageHash, '456');
}

/* ---------- [8] dailyBudget 的 0 不能被当成「没有」 ---------- */
console.log('[8] 日预算是 0 要留着，不能当「没填」');
{
  const s = planSnapshot({ campaigns: [{ name: 'C', adsets: [{ name: 'S', dailyBudget: 0, ads: [] }] }] }, 'act_1');
  check('[8] 0 保留', s.campaigns[0].adsets[0].dailyBudget, 0);

  const s2 = planSnapshot({ campaigns: [{ name: 'C', adsets: [{ name: 'S', dailyBudget: undefined, ads: [] }] }] }, 'act_1');
  check('[9] undefined 变 null（能进 JSON、能区分）', s2.campaigns[0].adsets[0].dailyBudget, null);
}

/* ---------- [10] 空数组不抛 ---------- */
console.log('[10] 各层是空数组也不抛');
{
  let threw = null;
  let s = null;
  try {
    s = planSnapshot({ campaigns: [{ name: 'C' }, { name: 'D', adsets: [] }] }, 'act_1');
  } catch (e) { threw = e; }
  check('[10] 不抛', threw && threw.message, null);
  check('[10] 没有 adsets 给空数组', (s || { campaigns: [{ adsets: [] }] }).campaigns[0].adsets, []);
  check('[10] 两个系列都在', ((s || {}).campaigns || []).length, 2);
}

/* ---------- [11] 不改入参 ---------- */
console.log('[11] 不改传进来的计划');
{
  const plan = { campaigns: [{ name: 'C', adsets: [{ name: 'S', ads: [{ name: 'A' }] }] }] };
  const before = JSON.stringify(plan);
  planSnapshot(plan, 'act_1');
  check('[11] 原计划没被改', JSON.stringify(plan), before);
}

/* ---------- [12] 源码守护 ---------- */
console.log('[12] 源码守护');
const guards = [
  ['act 剥掉 act_ 前缀', /const num = \(v\) => String\(v \|\| ''\)\.replace\(\/\^act_\//.test(SRC_FN)],
  ['日预算用 == null 判空（0 保留）', /dailyBudget: s\.dailyBudget == null \? null : s\.dailyBudget/.test(SRC_FN)],
  ['广告的 pageId 继承组的', /pageId: String\(a\.pageId \|\| s\.pageId \|\| ''\)/.test(SRC_FN)],
  ['语言位 locale 优先、name 兜底', /String\(l\.locale \|\| l\.name \|\| ''\)/.test(SRC_FN)],
  ['语言位筛掉空值', /\.filter\(Boolean\)/.test(SRC_FN)],
  ['快照只留字段白名单（不带原始对象）', SRC_FN.indexOf('...') < 0],
];
for (const [name, cond] of guards) ok('[12] ' + name, cond);

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n计划快照 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 计划快照全部通过（' + pass + ' 项）');
