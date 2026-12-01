/* 06/content.js 的地区监管身份（regional_regulation_identities）。
   regionCategories：用户填的类别（可能写成「台湾金融 / 台湾通用」也可能是数组）归一成认得的键。
   identities：把它变成 Meta 要的 JSON。错了整批上户会被 Graph 拒，且提示看不懂。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

function sliceConst(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到常量：' + signature);
  const end = SRC.indexOf('\n  };', at);
  if (end < 0) throw new Error('常量没配平：' + signature);
  return SRC.slice(at, end + '\n  };'.length);
}
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  const open = SRC.indexOf('{', at + signature.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) pass++;
  else fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond, detail) {
  if (cond) pass++;
  else fails.push(name + (detail ? '：' + detail : ''));
}
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) pass++;
  else fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) pass++;
  else fails.push(name + '：「' + String(text).slice(0, 120) + '」里没有「' + sub + '」');
}

const BODY = [
  sliceConst('const REGION_ID_KEYS = {'),
  sliceFn('function regionCategories('),
  sliceFn('function identities('),
  '; return { regionCategories, identities };',
].join('\n');

function jsonOf(v) { return typeof v === 'string' ? JSON.parse(v) : v; }

function boot() {
  try {
    return new Function('j', BODY)((o) => JSON.stringify(o));
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
}

/* ---------- [1] regionCategories ---------- */

console.log('[1] regionCategories');

const api = boot();

eq('[1] set 是 null 给空数组', api.regionCategories(null), []);
eq('[1] 没填给空数组', api.regionCategories({}), []);
eq('[1] 数组原样（大写归一）', api.regionCategories({ regionalCategories: ['taiwan_finserv'] }), ['TAIWAN_FINSERV']);
eq('[1] 逗号分隔', api.regionCategories({ regionalCategories: 'TAIWAN_FINSERV,AUSTRALIA_FINSERV' }), ['TAIWAN_FINSERV', 'AUSTRALIA_FINSERV']);
eq('[1] 分号分隔', api.regionCategories({ regionalCategories: 'INDIA_FINSERV;SINGAPORE_UNIVERSAL' }), ['INDIA_FINSERV', 'SINGAPORE_UNIVERSAL']);
eq('[1] 空白分隔', api.regionCategories({ regionalCategories: 'TAIWAN_FINSERV   TAIWAN_UNIVERSAL' }), ['TAIWAN_FINSERV', 'TAIWAN_UNIVERSAL']);
eq('[1] 下面这种混着也行', api.regionCategories({ regionalCategories: ' taiwan_finserv , ;  australia_finserv ' }), ['TAIWAN_FINSERV', 'AUSTRALIA_FINSERV']);
eq('[1] 认不出的丢掉', api.regionCategories({ regionalCategories: '台湾金融,TAIWAN_FINSERV,火星' }), ['TAIWAN_FINSERV']);
eq('[1] 五个认得的都留着', api.regionCategories({ regionalCategories: 'TAIWAN_FINSERV TAIWAN_UNIVERSAL AUSTRALIA_FINSERV INDIA_FINSERV SINGAPORE_UNIVERSAL' }),
  ['TAIWAN_FINSERV', 'TAIWAN_UNIVERSAL', 'AUSTRALIA_FINSERV', 'INDIA_FINSERV', 'SINGAPORE_UNIVERSAL']);
eq('[1] 数组里混 null 也不炸', api.regionCategories({ regionalCategories: [null, 'TAIWAN_FINSERV'] }), ['TAIWAN_FINSERV']);
eq('[1] 空字符串给空数组', api.regionCategories({ regionalCategories: '' }), []);

/* ---------- [2] identities：什么都不填 ---------- */

console.log('[2] identities：什么都不填');

eq('[2] 都空给 null', api.identities({}, '9'), null);
eq('[2] 只有空格给 null', api.identities({ beneficiary: '  ', payer: ' ' }, '9'), null);
{
  /* 钉住现状：identities 不开头判 set 是否为空（调用方一定传对象），
     直接给 null 会崩。真要防得先看 set &&。 */
  let threw = null;
  try { api.identities(null, '9'); } catch (e) { threw = e; }
  has('[2] 传 null 会抛（现状：不判空）', threw && threw.message, 'null');
}

/* ---------- [3] identities：名称不能当 ID ---------- */

console.log('[3] identities：名称不能当 ID');

{
  let threw = null;
  try { api.identities({ beneficiary: '台北某某公司' }, '9'); } catch (e) { threw = e; }
  has('[3] 受益方填名字要抛', threw && threw.message, '广告主请填数字 ID');
  has('[3] 并说清名称只用于下拉', threw && threw.message, '名称只用于下拉显示');
}

{
  let threw = null;
  try { api.identities({ payer: '某公司' }, '9'); } catch (e) { threw = e; }
  has('[3] 付款方填名字要抛', threw && threw.message, '付款方请填数字 ID');
}

{
  let threw = null;
  try { api.identities({ beneficiary: '12a3' }, '9'); } catch (e) { threw = e; }
  has('[3] 掺了字母也抛', threw && threw.message, '广告主请填数字 ID');
}

/* ---------- [4] identities：没有类别走 universal ---------- */

console.log('[4] identities：没有类别走 universal');

/* 2026-11-29：只填广告主时要按同一实体补上付费方 —— Meta 在「适用通用监管」地区
   建广告组必须两个都收，只给广告主回 100 · 3858636「缺少付费方」
   （实测 act_900000000000021：只发 beneficiary 400，两个同 ID 200）。 */
eq('[4] 只有受益方 → 付费方按同一实体补齐',
  jsonOf(api.identities({ beneficiary: '111' }, '9')),
  { universal_beneficiary: '111', universal_payer: '111' });
{
  let gotNotes = null;
  try {
    const notes = [];
    api.identities({ beneficiary: '111' }, '9', notes);
    gotNotes = notes;
  } catch (e) { gotNotes = null; }
  check('[4] 补齐付费方这件事会进 notes（不许静默）',
    gotNotes && gotNotes.length === 1 && /3858636/.test(gotNotes[0]), true);
}
{
  const notes = [];
  api.identities({ beneficiary: '111', payer: '222' }, '9', notes);
  check('[4] 两个都填了就不补、也不啰嗦', notes.length, 0);
}
{
  /* 前后空格都要去掉：只去头空格的话 '222 ' 会被数字校验拒掉 */
  let got = null;
  let threw = null;
  try { got = jsonOf(api.identities({ payer: ' 222 ' }, '9')); } catch (e) { threw = e; }
  check('[4] 付款方前后空格都 trim（不会因此报错）', threw && threw.message, null);
  eq('[4] 只有付款方', got, { universal_payer: '222' });
}
eq('[4] 两个都有', jsonOf(api.identities({ beneficiary: '111', payer: '222' }, '9')), { universal_beneficiary: '111', universal_payer: '222' });
eq('[4] 前后空格会 trim', jsonOf(api.identities({ beneficiary: ' 111 ' }, '9')), { universal_beneficiary: '111', universal_payer: '111' });
eq('[4] 返回的是 JSON 字符串不是对象', typeof api.identities({ beneficiary: '111' }, '9'), 'string');
/* 注：if (!Object.keys(body).length) return null; 是冗余防御 —— 两个都空在开头就返回了，*/
/* 只有「两个 ID 都有但类别全认不出」那种组合才会走到，而那种组合下 body 一定有键。*/
/* 所以这条只有源码守护保护，行为上测不出来（同 2.5.101 的 pixelOf 噪声过滤）。*/

/* ---------- [5] identities：按类别写键 ---------- */

console.log('[5] identities：按类别写键');

eq('[5] 台湾金融一个类别',
  jsonOf(api.identities({ beneficiary: '111', payer: '222', regionalCategories: 'TAIWAN_FINSERV' }, '9')),
  { taiwan_finserv_beneficiary: '111', taiwan_finserv_payer: '222' });

eq('[5] 台湾两个类别各写一份',
  jsonOf(api.identities({ beneficiary: '111', payer: '222', regionalCategories: 'TAIWAN_FINSERV TAIWAN_UNIVERSAL' }, '9')),
  {
    taiwan_finserv_beneficiary: '111', taiwan_finserv_payer: '222',
    taiwan_universal_beneficiary: '111', taiwan_universal_payer: '222',
  });

eq('[5] 澳洲金融两侧都要写对键',
  jsonOf(api.identities({ beneficiary: '111', payer: '222', regionalCategories: ['AUSTRALIA_FINSERV'] }, '9')),
  { australia_finserv_beneficiary: '111', australia_finserv_payer: '222' });

eq('[5] 印度金融两侧都要写对键',
  jsonOf(api.identities({ beneficiary: '111', payer: '222', regionalCategories: 'INDIA_FINSERV' }, '9')),
  { india_finserv_beneficiary: '111', india_finserv_payer: '222' });

eq('[5] 新加坡两侧都要写对键',
  jsonOf(api.identities({ beneficiary: '111', payer: '222', regionalCategories: 'SINGAPORE_UNIVERSAL' }, '9')),
  { singapore_universal_beneficiary: '111', singapore_universal_payer: '222' });

eq('[5] 只有类别没有 ID 的那一边不写',
  jsonOf(api.identities({ payer: '222', regionalCategories: 'INDIA_FINSERV' }, '9')),
  { india_finserv_payer: '222' });

eq('[5] 类别认不出就退回 universal',
  jsonOf(api.identities({ beneficiary: '111', regionalCategories: '火星' }, '9')),
  { universal_beneficiary: '111', universal_payer: '111' });

eq('[5] 类别是数组也行',
  jsonOf(api.identities({ beneficiary: '111', regionalCategories: ['singapore_universal'] }, '9')),
  { singapore_universal_beneficiary: '111', singapore_universal_payer: '111' });

/* ---------- [6] 源码守护 ---------- */

console.log('[6] 源码守护');

const guards = [
  ['类别表有五个地区', () => (SRC.match(/^    [A-Z_]+: \['[a-z_]+', '[a-z_]+'\],?$/gm) || []).length >= 5],
  ['regionCategories 会 trim 并大写', () => SRC.indexOf('String(c || \'\').trim().toUpperCase()') >= 0],
  ['regionCategories 只留认得的', () => SRC.indexOf('.filter((c) => !!REGION_ID_KEYS[c]);') >= 0],
  ['identities 两边都空给 null', () => SRC.indexOf('if (!b && !p) return null;') >= 0],
  ['identities 受益方非数字要抛', () => SRC.indexOf("if (b && !/^\\d+$/.test(b)) {") >= 0],
  ['identities 付款方非数字要抛', () => SRC.indexOf("if (p && !/^\\d+$/.test(p)) {") >= 0],
  ['有类别时按类别写键', () => SRC.indexOf('if (b) body[keys[0]] = b;') >= 0 && SRC.indexOf('if (p) body[keys[1]] = p;') >= 0],
  ['没类别时退回 universal', () => SRC.indexOf('body.universal_beneficiary = b;') >= 0 && SRC.indexOf('body.universal_payer = p;') >= 0],
  ['一个键都没写时给 null', () => SRC.indexOf('if (!Object.keys(body).length) return null;') >= 0],
  ['返回的是 JSON 字符串', () => SRC.indexOf('    return j(body);') >= 0],
  /* 只填广告主时必须补付款方，否则「适用通用监管」地区的广告组整组 3858636 */
  ['只有广告主时按同一实体补付款方', () => /if \(b && !p\) \{\s*\n\s*p = b;/.test(SRC)],
  ['补齐付款方会写进 notes（不许静默）', () => SRC.indexOf("notes.push('没填付款方，按广告主同一个实体（' + b + '）一起申报了。'") >= 0],
  ['补齐后的付款方真的进 body', () => SRC.indexOf('if (p) body.universal_payer = p;') >= 0 && SRC.indexOf('if (p) body[keys[1]] = p;') >= 0],
];
for (const [name, fn] of guards) {
  let r = false;
  try { r = !!fn(); } catch (e) { r = false; }
  ok('守护：' + name, r === true, '源码里没找到');
}

/* ---------- 汇总 ---------- */

console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n' + '地区身份 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 地区身份全部通过（' + pass + ' 项）');
