/* 2.5.128 · 06 repairAdvertiser / dropPlaceholder：补公示身份与清理占位创意
   跑：node tools/verify-m06-repair-advertiser.mjs */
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
/* 源码正常时这里是个 JSON 字符串；但自证把 POST 改成传对象时也不能让测试崩 */
function sentOf(post) {
  const raw = ((post || {}).body || {}).regional_regulation_identities;
  if (typeof raw !== 'string') return raw || {};
  try { return JSON.parse(raw); } catch (e) { return {}; }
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

const BODY = 'var placeholderByAct = new Map();\nvar borrowedCreatives = new Set();\n'
  + sliceFn('async function repairAdvertiser(') + '\n'
  + sliceFn('async function dropPlaceholder(')
  + '\n; return { repairAdvertiser: repairAdvertiser, dropPlaceholder: dropPlaceholder, placeholderByAct: placeholderByAct, borrowedCreatives: borrowedCreatives };';

function boot(opts) {
  const o = opts || {};
  const calls = [];
  const apiFn = async (p, opt) => {
    calls.push({ path: p, method: (opt && opt.method) || 'GET', qs: (opt && opt.qs) || {}, body: (opt && opt.body) || null });
    if (o.api) return o.api(p, opt, calls);
    return {};
  };
  let factory;
  try {
    factory = new Function('api', BODY);
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return { api: factory(apiFn), calls };
}

/* 一个「组里有配置」的环境 */
function envOwn() {
  return boot({
    api: (p) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1') return { regional_regulation_identities: { universal_beneficiary: '111', universal_payer: '222' } };
      if (p === 'act_1') return { default_dsa_beneficiary: '999', default_dsa_payor: '888' };
      return {};
    },
  });
}

/* ---------- [1] 定位不到广告组 ---------- */
console.log('[1] 定位不到广告组就抛');
{
  const b = boot({ api: () => ({}) });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  has('[1] 抛出并说清楚', threw && threw.message, '定位不到失效广告所属广告组');
  check('[1] 一次 POST 都没发', b.calls.filter((c) => c.method === 'POST').length, 0);
}

/* ---------- [2] 用广告组原有配置 ---------- */
console.log('[2] 组里有就先用组里的');
{
  const b = envOwn();
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  check('[2] 不抛', threw && threw.message, null);
  const post = b.calls.filter((c) => c.method === 'POST');
  check('[2] 发了一次 POST', post.length, 1);
  check('[2] POST 到广告组', post[0] && post[0].path, 'as1');
  check('[2] body 是 JSON 字符串', typeof (post[0] && post[0].body && post[0].body.regional_regulation_identities), 'string');
  check('[2] 用的是组里的受益方', sentOf(post[0]).universal_beneficiary, '111');
  check('[2] 用的是组里的付款方', sentOf(post[0]).universal_payer, '222');
}

/* ---------- [3] 组里没有就用账户默认 ---------- */
console.log('[3] 组里没有就用账户默认公示');
{
  const b = boot({
    api: (p) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1') return { regional_regulation_identities: {} };
      if (p === 'act_1') return { default_dsa_beneficiary: '999', default_dsa_payor: '888' };
      return {};
    },
  });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  check('[3] 不抛', threw && threw.message, null);
  const post = b.calls.filter((c) => c.method === 'POST')[0];
  check('[3] 用账户的受益方', sentOf(post).universal_beneficiary, '999');
  check('[3] 用账户的付款方', sentOf(post).universal_payer, '888');
}

/* ---------- [4] 两边都有时用组里的 ---------- */
console.log('[4] 两边都有 → 组里的优先');
{
  const b = envOwn();
  await b.api.repairAdvertiser('ad_1', '1');
  const post = b.calls.filter((c) => c.method === 'POST')[0];
  check('[4] 不是账户的 999', sentOf(post).universal_beneficiary, '111');
}

/* ---------- [5] 只有一半也够 ---------- */
console.log('[5] 只有付款方也够');
{
  const b = boot({
    api: (p) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1') return { regional_regulation_identities: { universal_payer: '222' } };
      if (p === 'act_1') return {};
      return {};
    },
  });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  check('[5] 不抛', threw && threw.message, null);
  const post = b.calls.filter((c) => c.method === 'POST')[0];
  check('[5] 只写了付款方', sentOf(post).universal_beneficiary, undefined);
  check('[5] 付款方正确', sentOf(post).universal_payer, '222');
}

/* ---------- [6]/[7] 一边读失败不影响另一边 ---------- */
console.log('[6] 读组失败还能用账户的');
{
  const b = boot({
    api: (p, opt) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1' && !(opt && opt.method)) throw new Error('这个组没权限');
      if (p === 'act_1') return { default_dsa_beneficiary: '999' };
      return {};
    },
  });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  check('[6] 不抛', threw && threw.message, null);
  const post = b.calls.filter((c) => c.method === 'POST')[0];
  check('[6] 用了账户的', sentOf(post).universal_beneficiary, '999');
}

console.log('[7] 读账户失败还能用组里的');
{
  const b = boot({
    api: (p) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1') return { regional_regulation_identities: { universal_beneficiary: '111' } };
      if (p === 'act_1') throw new Error('账户读不到');
      return {};
    },
  });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  check('[7] 不抛', threw && threw.message, null);
  const post = b.calls.filter((c) => c.method === 'POST')[0];
  check('[7] 用了组里的', sentOf(post).universal_beneficiary, '111');
}

/* ---------- [8] 两边都没有 ---------- */
console.log('[8] 两边都读不到 → 抛错并给出路');
{
  const b = boot({
    api: (p) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1') return { regional_regulation_identities: {} };
      if (p === 'act_1') return {};
      return {};
    },
  });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  has('[8] 说清要改公示', threw && threw.message, '要改广告组公示才删得掉');
  has('[8] 给出第一条路（手动删）', threw && threw.message, 'Ads Manager 手动删这条');
  has('[8] 给出第二条路（先设默认公示）', threw && threw.message, '先给这个户设一个默认公示');
  check('[8] 没有 POST', b.calls.filter((c) => c.method === 'POST').length, 0);
}

/* ---------- [9] 非纯数字的 ID 不能写进 body ---------- */
console.log('[9] 不是纯数字的公示 ID 不写');
{
  const b = boot({
    api: (p) => {
      if (p === 'ad_1') return { adset_id: 'as1' };
      if (p === 'as1') return { regional_regulation_identities: { universal_beneficiary: 'abc', universal_payer: '' } };
      if (p === 'act_1') return { default_dsa_beneficiary: ' 777 ' };
      return {};
    },
  });
  let threw = null;
  try { await b.api.repairAdvertiser('ad_1', '1'); } catch (e) { threw = e; }
  check('[9] 不抛', threw && threw.message, null);
  const post = b.calls.filter((c) => c.method === 'POST')[0];
  const sent = sentOf(post);
  check('[9] 组里的 abc 不认，退回账户那个', sent.universal_beneficiary, '777');
  check('[9] 带空格的 777 也能用（trim 后是数字）', sent.universal_payer, undefined);
}

/* ---------- [10] act 带不带前缀都行 ---------- */
console.log('[10] act 带不带 act_ 前缀都对');
{
  for (const act of ['1', 'act_1']) {
    const b = envOwn();
    await b.api.repairAdvertiser('ad_1', act);
    const acc = b.calls.find((c) => String(c.path).indexOf('act_') === 0);
    check('[10] 读的是 act_1（传 ' + act + '）', acc && acc.path, 'act_1');
  }
}

/* ---------- [11] dropPlaceholder ---------- */
console.log('[11] 收尾清占位创意');
{
  const b = boot({ api: () => ({}) });
  b.api.placeholderByAct.set('act_1', Promise.resolve('cr1'));
  b.api.placeholderByAct.set('act_2', Promise.resolve('cr2'));
  b.api.placeholderByAct.set('act_3', Promise.reject(new Error('建的时候超时')));
  b.api.borrowedCreatives.add('cr2');
  let threw = null;
  try { await b.api.dropPlaceholder(); } catch (e) { threw = e; }
  check('[11] 不抛（删不掉也无所谓）', threw && threw.message, null);
  check('[11] map 清空了', b.api.placeholderByAct.size, 0);
  const dels = b.calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
  check('[11] 只删自己建的', dels.join(','), 'cr1');
  ok('[11] 借来的不删', dels.indexOf('cr2') < 0);
  ok('[11] 建失败的那个不删', dels.indexOf('cr3') < 0);
}

console.log('[11] 删占位创意本身失败也不抛');
{
  const b = boot({ api: (p, opt) => { if (opt && opt.method === 'DELETE') throw new Error('删不掉'); return {}; } });
  b.api.placeholderByAct.set('act_1', Promise.resolve('cr1'));
  let threw = null;
  try { await b.api.dropPlaceholder(); } catch (e) { threw = e; }
  check('[11] 不抛', threw && threw.message, null);
  check('[11] 一次 DELETE 试过', b.calls.filter((c) => c.method === 'DELETE').length, 1);
}

/* ---------- [12] 源码守护 ---------- */
console.log('[12] 源码守护');
const BODY_ADV = sliceFn('async function repairAdvertiser(');
const BODY_DROP = sliceFn('async function dropPlaceholder(');
const guards = [
  ['读广告组失败不抛（只当没读到）', /} catch \(e\) \{ own = null; \}/.test(BODY_ADV)],
  ['读账户失败不抛', /} catch \(e\) \{ acct = null; \}/.test(BODY_ADV)],
  ['组里的优先于账户默认', BODY_ADV.indexOf("used = '该广告组原有配置'") >= 0 && BODY_ADV.indexOf("used = '该广告组原有配置'") < BODY_ADV.indexOf("used = '账户默认公示'")],
  ['公示 ID 必须是纯数字', /const isId = function \(v\) \{ return \/\^\\d\+\$\/\.test\(String\(v \|\| ''\)\.trim\(\)\); \};/.test(BODY_ADV)],
  ['POST 的是 JSON 字符串', /regional_regulation_identities: JSON\.stringify\(body\)/.test(BODY_ADV)],
  ['act 缺前缀会补上', /const key = \/\^act_\/\.test\(act\) \? act : 'act_' \+ act;/.test(BODY_ADV)],
  ['收尾先清 map 再删（避免并发重复删）', /placeholderByAct\.clear\(\);/.test(BODY_DROP)],
  ['只删 fulfilled 的', /if \(item\.status !== 'fulfilled'\) continue;/.test(BODY_DROP)],
  ['借来的创意不删', /if \(borrowedCreatives\.has\(String\(item\.value\)\)\) continue;/.test(BODY_DROP)],
];
for (const [name, cond] of guards) ok('[12] ' + name, cond);

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n补公示与清理 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 补公示与清理全部通过（' + pass + ' 项）');
