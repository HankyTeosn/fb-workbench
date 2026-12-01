/* 02 报表助手 · 把模板应用到一个户

   跑法：node tools/verify-m02-apply.mjs

   applyToAccount 是整条链：查同名 → 建/复用自定义指标 → 等同步 → 换 ID → 上传 → 设默认。
   它错了不报错，只会：
     - 已经有同名预设还建一份（户里堆五六个「888」）
     - 指标没同步完就上传，报表里那几列入空
     - 建指标失败还继续上传（得到一个引用不存在指标的预设）
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '02', 'content.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function lineOf(src, re) {
  const m = src.match(re);
  if (!m) throw new Error('找不到 ' + re);
  return m[0];
}

function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n  }\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 4);
}

const BODY = [
  lineOf(SRC, /const CUSTOM_PREFIX = [^\n]+;/),
  lineOf(SRC, /const norm = \(s\) => [^\n]+;/),
  sliceFn(SRC, 'function replaceCustomIds('),
  sliceFn(SRC, 'async function ensureMetrics('),
  sliceFn(SRC, 'async function applyToAccount('),
  'return { applyToAccount, ensureMetrics, replaceCustomIds };',
].join('\n');

function harness(plan = {}) {
  const calls = [];
  const env = {
    calls,
    sameName: plan.sameName || null,
    existingMetrics: plan.existingMetrics || [],
    createAnswers: plan.createAnswers || [],
    waitAnswer: plan.waitAnswer !== false,
    createIdx: 0,
  };
  const sb = new Function(
    'findSameNamePreset', 'fetchCustomMetrics', 'createCustomMetric', 'waitForMetrics',
    'getOrCreateUserSettings', 'uploadPreset', 'setDefaultPreset',
    BODY + '\nreturn { applyToAccount, ensureMetrics, replaceCustomIds };'
  )(
    async (acc, name) => { calls.push(['findSameName', acc, name]); return env.sameName; },
    async (acc) => { calls.push(['fetchMetrics', acc]); return env.existingMetrics; },
    async (acc, m) => {
      calls.push(['createMetric', acc, m.name]);
      const a = env.createAnswers[env.createIdx++];
      return a === undefined ? 'NEW-' + (env.createIdx) : a;
    },
    async (acc, ids) => { calls.push(['waitMetrics', acc, ids.slice()]); return env.waitAnswer; },
    async (acc) => { calls.push(['userSettings', acc]); return 'US-1'; },
    async (usId, preset) => { calls.push(['upload', usId, preset]); return 'P-1'; },
    async (acc, pid) => { calls.push(['setDefault', acc, pid]); }
  );
  return { ...sb, env };
}

const TEMPLATE = {
  preset: { name: '日报', columns: ['campaign_name', 'custom_derived_metrics:111'] },
  customMetrics: [{ id: '111', name: 'ROAS', formula: 'spend/revenue' }],
};

console.log('[1] 已有同名预设：整户跳过，一个写请求都不发');
{
  const { applyToAccount, env } = harness({ sameName: { preset: { id: 'P-OLD', name: '日报' }, count: 1 } });
  const r = await applyToAccount('act_1', TEMPLATE, { skipIfExists: true });
  check('标记为跳过', r.skipped === true, JSON.stringify(r));
  check('给出原来的预设 ID', r.presetId === 'P-OLD', r.presetId);
  check('说明里带了名字', /日报/.test(r.reason), r.reason);
  check('没有建指标', !env.calls.some((c) => c[0] === 'createMetric'), JSON.stringify(env.calls.map((c) => c[0])));
  check('没有上传', !env.calls.some((c) => c[0] === 'upload'), JSON.stringify(env.calls.map((c) => c[0])));
}

console.log('[2] 已有同名但多个：说明里报个数');
{
  const { applyToAccount } = harness({ sameName: { preset: { id: 'P-OLD', name: '日报' }, count: 4 } });
  const r = await applyToAccount('act_1', TEMPLATE, { skipIfExists: true });
  check('带上「共 4 个」', /共 4 个/.test(r.reason), r.reason);
  check('sameNameCount 是 4', r.sameNameCount === 4, String(r.sameNameCount));
}

console.log('[3] force 时不查同名');
{
  const { applyToAccount, env } = harness({ sameName: { preset: { id: 'P-OLD', name: '日报' }, count: 1 } });
  const r = await applyToAccount('act_1', TEMPLATE, { skipIfExists: false });
  check('没有跳过', !r.skipped, JSON.stringify(r));
  check('压根没查同名', !env.calls.some((c) => c[0] === 'findSameName'), JSON.stringify(env.calls.map((c) => c[0])));
  check('正常上传', env.calls.some((c) => c[0] === 'upload'), '');
}

console.log('[4] 指标已在户里：复用，不重复建');
{
  const { applyToAccount, env } = harness({ existingMetrics: [{ id: 'M-OLD', name: 'ROAS', formula: 'spend/revenue' }] });
  const r = await applyToAccount('act_1', TEMPLATE, { skipIfExists: false });
  check('没建新指标', !env.calls.some((c) => c[0] === 'createMetric'), JSON.stringify(env.calls.map((c) => c[0])));
  check('metricsReused 记 1', r.metricsReused === 1, String(r.metricsReused));
  check('metricsCreated 记 0', r.metricsCreated === 0, String(r.metricsCreated));
  const up = env.calls.find((c) => c[0] === 'upload');
  check('上传的预设用的是户里已有的指标 ID', JSON.stringify(up[2]).indexOf('M-OLD') > 0, JSON.stringify(up[2]));
  check('没有用模板里那个 111', JSON.stringify(up[2]).indexOf('111') < 0, JSON.stringify(up[2]));
}

console.log('[5] 指标不存在：建 + 等同步');
{
  const { applyToAccount, env } = harness({ existingMetrics: [] });
  const r = await applyToAccount('act_1', TEMPLATE, { skipIfExists: false });
  check('建了一次', env.calls.filter((c) => c[0] === 'createMetric').length === 1, '');
  check('等了一次同步', env.calls.some((c) => c[0] === 'waitMetrics'), '');
  check('metricsCreated 记 1', r.metricsCreated === 1, String(r.metricsCreated));
  const up = env.calls.find((c) => c[0] === 'upload');
  check('上传用的是新建的指标 ID', JSON.stringify(up[2]).indexOf('NEW-1') > 0, JSON.stringify(up[2]));
}

console.log('[6] 建指标失败：整户失败，不能上传');
{
  const { applyToAccount, env } = harness({ existingMetrics: [], createAnswers: [null] });
  let err = '';
  try { await applyToAccount('act_1', TEMPLATE, { skipIfExists: false }); } catch (e) { err = e.message; }
  check('抛错了', /创建自定义指标失败/.test(err), err);
  check('没上传', !env.calls.some((c) => c[0] === 'upload'), JSON.stringify(env.calls.map((c) => c[0])));
  check('没设默认', !env.calls.some((c) => c[0] === 'setDefault'), '');
}

console.log('[7] 同步超时：整户失败，不能拿没生效的 ID 上传');
{
  const { applyToAccount, env } = harness({ existingMetrics: [], waitAnswer: false });
  let err = '';
  try { await applyToAccount('act_1', TEMPLATE, { skipIfExists: false }); } catch (e) { err = e.message; }
  check('抛超时', /同步超时/.test(err), err);
  check('没上传', !env.calls.some((c) => c[0] === 'upload'), JSON.stringify(env.calls.map((c) => c[0])));
}

console.log('[8] 不动传进来的模板');
{
  const { applyToAccount } = harness({
    existingMetrics: [{ id: 'M-OLD', name: 'ROAS', formula: 'spend/revenue' }],
  });
  const tpl = JSON.parse(JSON.stringify(TEMPLATE));
  const before = JSON.stringify(tpl);
  await applyToAccount('act_1', tpl, { skipIfExists: false });
  check('模板对象没被改（深拷贝过）', JSON.stringify(tpl) === before, JSON.stringify(tpl));
  check('模板里还是原来那个 111', JSON.stringify(tpl).indexOf('111') > 0, '');
}

console.log('[9] 全套顺序');
{
  const { applyToAccount, env } = harness({ sameName: null, existingMetrics: [] });
  await applyToAccount('act_1', TEMPLATE, { skipIfExists: true });
  const seq = env.calls.map((c) => c[0]);
  check('先查同名', seq[0] === 'findSameName', JSON.stringify(seq));
  check('再读已有指标', seq.indexOf('fetchMetrics') > seq.indexOf('findSameName'), JSON.stringify(seq));
  check('同步在换 ID 之前', seq.indexOf('waitMetrics') < seq.indexOf('upload'), JSON.stringify(seq));
  check('上传后设默认', seq.indexOf('upload') < seq.indexOf('setDefault'), JSON.stringify(seq));
}

console.log('[10] 源码守护');
{
  check('跳过时不碰后面的链', /if \(same\) \{\s*\n\s*return \{/.test(SRC), '');
  check('模板是深拷贝的', /JSON\.parse\(JSON\.stringify\(template\.preset\)\)/.test(SRC), '');
  check('建指标失败要抛错', /创建自定义指标失败/.test(SRC), '');
  check('同步失败要抛错', /自定义指标同步超时/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 报表应用收尾全部通过（${assertions} 项）`);
