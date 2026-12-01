/* ============================================================================
   06/plan.js —— 表里的字 → Graph 请求体的每一步转换（739 行里的纯函数）
   --------------------------------------------------------------------------
   这条链把「用户在表格里填的中文/别名/带前缀的 ID」翻译成 Graph 要的枚举与数字。
   每一步错了都是花钱或建不出东西：

     · cents 少乘 100 → 预算变成 1/100（888 元变成 8.88 元，跑一整天不动）
     · cents 多乘 100 → 预算翻 100 倍（888 → 88800 元）
     · stripId 把 act_123 当合法 → 拿账户 ID 当广告组 ID 用
     · postRef 用 stripId 的规则 → 帖子 ID 带下划线被判非法，帖子广告永远建不出来
     · gendersOf 把「不限」判成男 → 只投男性
     · optimizationGoalOf 原样发 VALUE_OPTIMIZATION → Meta 报 Invalid parameter

   跑法：node tools/verify-m06-plan-fields.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = fs.readFileSync(path.join(ROOT, '06/plan.js'), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

/* 顶层工具函数按大括号配平切出来；常量表用正则抠到下一个 var/function 为止 */
function sliceFn(name) {
  const start = src.indexOf('  function ' + name + '(');
  if (start < 0) throw new Error('找不到 function ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (!depth) return src.slice(start, i + 1);
    }
  }
  throw new Error('花括号没配平：' + name);
}

/* 常量是数组时（CN_ALIAS）不能用上面那个对象切片：它找的是 `var X = {`。
   中文表头的别名表就是数组，headerIndex 一进来就要用它。 */
function sliceArr(name) {
  const start = src.indexOf('  var ' + name + ' = [');
  if (start < 0) throw new Error('找不到 var ' + name);
  let i = src.indexOf('[', start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '[') depth += 1;
    else if (src[i] === ']') {
      depth -= 1;
      if (!depth) return src.slice(start, i + 1) + ';';
    }
  }
  throw new Error('方括号没配平：' + name);
}

function sliceConst(name) {
  const start = src.indexOf('  var ' + name + ' = {');
  if (start < 0) throw new Error('找不到 var ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (!depth) return src.slice(start, i + 1) + ';';
    }
  }
  throw new Error('花括号没配平：' + name);
}

const BODY = [
  sliceConst('SPECIAL_CATS'), sliceFn('specialCategories'),
  sliceConst('REGION_CATEGORIES'), sliceFn('regionalCategories'),
  sliceConst('OPT_GOAL_ALIAS'), sliceFn('optimizationGoalOf'),
  sliceConst('BILLING_ALIAS'), sliceFn('billingEventOf'),
  sliceConst('PLATFORM_ALIAS'),
  sliceFn('pick'), sliceFn('stripId'), sliceFn('postRef'), sliceFn('num'), sliceFn('cents'),
  sliceFn('attributionSpecOf'), sliceFn('gendersOf'), sliceFn('idList'),
  sliceFn('platformsOf'), sliceFn('positionsOf'), sliceFn('devicesOf'),
  /* isoTime 2.7.29 起会先问 timeStateOf（日期不存在就返回空串），
     所以它必须排在 timeStateOf 后面切，否则沙箱里 ReferenceError。 */
  sliceFn('timeStateOf'), sliceFn('isoTime'), sliceArr('CN_ALIAS'), sliceFn('headerIndex'), sliceFn('cell'),
].join('\n\n');

const api = new Function(BODY + `
  return { specialCategories, regionalCategories, optimizationGoalOf, billingEventOf,
    pick, stripId, postRef, num, cents, attributionSpecOf, gendersOf, idList,
    platformsOf, positionsOf, devicesOf, isoTime, headerIndex, cell };`)();

/* ==================================================================== pick */

{
  eq('[1] 大小写与前后的空白都忽略', api.pick({ abc: 'x' }, '  ABC  '), 'x');
  eq('[1] 没有这个键给空串', api.pick({ abc: 'x' }, 'zzz'), '');
  eq('[1] 值是数字时给空串（表里只认字符串）', api.pick({ abc: 0 }, 'abc'), '');
  eq('[1] null 键给空串', api.pick({ abc: 'x' }, null), '');
}

/* ================================================================= stripId */

{
  eq('[2] v:123456 → 123456', api.stripId('v:123456'), '123456');
  eq('[2] tp:987654 → 987654', api.stripId('tp:987654'), '987654');
  eq('[2] 纯数字原样', api.stripId('123456'), '123456');
  eq('[2] 不到 5 位不算 ID', api.stripId('1234'), '');
  eq('[2] 空值给空串', api.stripId(''), '');
  eq('[2] N/A 给空串', api.stripId('N/A'), '');
  /* 关键：act_ 用的是下划线不是冒号，不是 stripId 认的前缀 */
  eq('[2] act_123456 不是 stripId 认的形状', api.stripId('act_123456'), '');
  eq('[2] 前后空白去掉', api.stripId('  123456  '), '123456');
}

/* ================================================================= postRef */

{
  eq('[3] 帖子 ID 带下划线要认', api.postRef('123456_789012'), '123456_789012');
  eq('[3] o:123456_789012 → 去掉前缀', api.postRef('o:123456_789012'), '123456_789012');
  eq('[3] 只有主页 ID 也认', api.postRef('123456'), '123456');
  eq('[3] 不带下划线的短数字不认', api.postRef('1234'), '');
  eq('[3] act_123456 不认（前半不是 5 位以上数字）', api.postRef('act_123456'), '');
  eq('[3] 三段下划线不认', api.postRef('123456_789012_345678'), '');
  eq('[3] 空值给空串', api.postRef(''), '');
}

/* ==================================================================== 金额 */

{
  eq('[4] 去掉货币符号和千分位', api.num('￥1,234.5'), 1234.5);
  eq('[4] 不是数字给 0', api.num('abc'), 0);
  eq('[4] 空值给 0', api.num(''), 0);
  eq('[4] 负号保留', api.num('-12.5'), -12.5);
}

{
  eq('[5] 888 元 = 88800 分', api.cents('888'), 88800);
  eq('[5] 0.01 元 = 1 分', api.cents('0.01'), 1);
  eq('[5] 1.5 元 = 150 分', api.cents('1.5'), 150);
  eq('[5] 四舍五入', api.cents('0.015'), 2);
  eq('[5] 0 还是 0', api.cents('0'), 0);
  eq('[5] 负数不写', api.cents('-5'), 0);
  eq('[5] 空值给 0', api.cents(''), 0);
  eq('[5] 带货币符号也能算', api.cents('$1,000'), 100000);
}

/* ====================================================== optimizationGoalOf */

{
  eq('[6] VALUE_OPTIMIZATION 归一成 VALUE', api.optimizationGoalOf('VALUE_OPTIMIZATION'), 'VALUE');
  eq('[6] 中文「价值优化」也归一', api.optimizationGoalOf('价值优化'), 'VALUE');
  eq('[6] 空值默认转化', api.optimizationGoalOf(''), 'OFFSITE_CONVERSIONS');
  eq('[6] 空格与连字符变下划线', api.optimizationGoalOf('link click'), 'LINK_CLICKS');
  eq('[6] 单数 LINK_CLICK 也认', api.optimizationGoalOf('LINK_CLICK'), 'LINK_CLICKS');
  eq('[6] PAGE_ENGAGEMENT 归一成 POST_ENGAGEMENT', api.optimizationGoalOf('PAGE_ENGAGEMENT'), 'POST_ENGAGEMENT');
  eq('[6] 认不出的原样大写', api.optimizationGoalOf('SOMETHING_NEW'), 'SOMETHING_NEW');
  eq('[6] 中文「转化量最大化」', api.optimizationGoalOf('转化量最大化'), 'OFFSITE_CONVERSIONS');
}

/* ========================================================== billingEventOf */

{
  eq('[7] 展示 → IMPRESSIONS', api.billingEventOf('展示'), 'IMPRESSIONS');
  eq('[7] 曝光 → IMPRESSIONS', api.billingEventOf('曝光'), 'IMPRESSIONS');
  eq('[7] 点击 → LINK_CLICKS', api.billingEventOf('点击'), 'LINK_CLICKS');
  eq('[7] 空值默认 IMPRESSIONS', api.billingEventOf(''), 'IMPRESSIONS');
  eq('[7] link clicks 变下划线', api.billingEventOf('link clicks'), 'LINK_CLICKS');
}

/* ======================================================= attributionSpecOf */

{
  eq('[8] 空值给 null', api.attributionSpecOf(''), null);
  eq('[8] 坏 JSON 给 null', api.attributionSpecOf('{坏'), null);
  eq('[8] 空数组给 null', api.attributionSpecOf('[]'), null);
  eq('[8] 正常解析并大写事件名', api.attributionSpecOf(
    '[{"event_type":"click_through","window_days":7}]'),
    [{ event_type: 'CLICK_THROUGH', window_days: 7 }]);
  eq('[8] 天数是 0 的那条丢掉', api.attributionSpecOf(
    '[{"event_type":"CLICK_THROUGH","window_days":7},{"event_type":"X","window_days":0}]'),
    [{ event_type: 'CLICK_THROUGH', window_days: 7 }]);
  eq('[8] 没有 event_type 的丢掉', api.attributionSpecOf(
    '[{"window_days":7}]'), null);
  eq('[8] 小数天数四舍五入', api.attributionSpecOf(
    '[{"event_type":"CLICK_THROUGH","window_days":7.6}]'),
    [{ event_type: 'CLICK_THROUGH', window_days: 8 }]);
}

/* ================================================================ gendersOf */

{
  eq('[9] 空值是不限', api.gendersOf(''), []);
  eq('[9] 「不限」是不限', api.gendersOf('不限'), []);
  eq('[9] everyone 是不限', api.gendersOf('everyone'), []);
  eq('[9] 男 → [1]', api.gendersOf('男'), [1]);
  eq('[9] 女 → [2]', api.gendersOf('女'), [2]);
  eq('[9] male 也认', api.gendersOf('male'), [1]);
  eq('[9] 男,女 → [1,2]', api.gendersOf('男,女'), [1, 2]);
  eq('[9] 未指定 → [3]', api.gendersOf('未指定'), [3]);
  eq('[9] 认不出的给空（当不限）', api.gendersOf('外星人'), []);
}

/* ================================================================== idList */

{
  eq('[10] 逗号分隔', api.idList('123456,789012'), ['123456', '789012']);
  eq('[10] 带 ca: 前缀', api.idList('ca:123456'), ['123456']);
  eq('[10] 带 audience: 前缀', api.idList('audience:123456'), ['123456']);
  eq('[10] 少于 6 位不算', api.idList('12345'), []);
  eq('[10] 名称留给用户，不收', api.idList('我的自定义受众'), []);
  eq('[10] 去重', api.idList('123456,123456'), ['123456']);
  eq('[10] 空格也当分隔', api.idList('123456 789012'), ['123456', '789012']);
}

/* ========================================================= platform/position */

{
  eq('[11] Facebook, Instagram', api.platformsOf([], {}), []);
  const idx = api.headerIndex(['Publisher Platforms']);
  eq('[11] 渠道归一', api.platformsOf(['Facebook, Instagram'], idx), ['facebook', 'instagram']);
  eq('[11] 缩写也认', api.platformsOf(['fb,ig'], idx), ['facebook', 'instagram']);
  eq('[11] audience network 带空格', api.platformsOf(['Audience Network'], idx), ['audience_network']);
  eq('[11] threads 认', api.platformsOf(['Threads'], idx), ['threads']);
  eq('[11] 认不出的渠道丢掉', api.platformsOf(['Facebook, 某个新渠道'], idx), ['facebook']);
}

{
  eq('[12] 位次小写下划线', api.positionsOf('Feed,Story'), ['feed', 'story']);
  eq('[12] 「全部」等于不设', api.positionsOf('全部'), []);
  eq('[12] story 与 in-stream 都留', api.positionsOf('story,in-stream'), ['story', 'in_stream']);
  eq('[12] 去重', api.positionsOf('feed,feed'), ['feed']);
}

{
  eq('[13] 设备缩写归一', api.devicesOf('mobile,desktop'), ['mobile', 'desktop']);
  eq('[13] 中文「手机」', api.devicesOf('手机'), ['mobile']);
  eq('[13] 中文「电脑」', api.devicesOf('电脑'), ['desktop']);
  eq('[13] 中文「电视」', api.devicesOf('电视'), ['connected_tv']);
  eq('[13] ctv 也认', api.devicesOf('ctv'), ['connected_tv']);
  eq('[13] 认不出的丢掉', api.devicesOf('mobile,平板'), ['mobile']);
}

/* ================================================================== isoTime */

{
  eq('[14] 空值给空串', api.isoTime(''), '');
  eq('[14] 认不出的给空串（宁可不设排期）', api.isoTime('明天下午'), '');
  ok('[14] 2026-11-04 16:15 能解出 ISO', /^2026-11-0[45]T/.test(api.isoTime('2026-11-04 16:15')),
    api.isoTime('2026-11-04 16:15'));
  ok('[14] 10 位秒级时间戳', /^20/.test(api.isoTime('1730000000')), api.isoTime('1730000000'));
  ok('[14] 13 位毫秒时间戳', /^20/.test(api.isoTime('1730000000000')), api.isoTime('1730000000000'));
  /* 返回的是 UTC ISO：本地 +08:00 的下午 4:15 = UTC 08:15 */
  eq('[14] 美式 MM/DD/YYYY + pm', api.isoTime('11/04/2026 4:15:46 pm'), '2026-11-04T08:15:46.000Z');
}

/* ================================================= special / regional 类目 */

{
  eq('[15] none → NONE', api.specialCategories('none'), ['NONE']);
  eq('[15] 中文「就业」', api.specialCategories('就业'), ['EMPLOYMENT']);
  eq('[15] 多个用逗号分隔', api.specialCategories('housing,credit'), ['HOUSING', 'CREDIT']);
  eq('[15] 下划线写法也认', api.specialCategories('online_gambling_and_gaming'), ['ONLINE_GAMBLING_AND_GAMING']);
  eq('[15] 去重', api.specialCategories('housing,住房'), ['HOUSING']);
  eq('[15] 认不出的丢掉（不能瞎猜成某个类目）', api.specialCategories('某个新类目'), []);
  eq('[15] 空值给空数组', api.specialCategories(''), []);
}

{
  eq('[16] 中文「澳大利亚通用」', api.regionalCategories('澳大利亚通用'), ['AUSTRALIA_UNIVERSAL']);
  eq('[16] 英文小写也认', api.regionalCategories('us securities licensing'), ['US_SECURITIES_LICENSING']);
  eq('[16] 认不出的按大写替换空格（这类要透传给 Meta）', api.regionalCategories('some new region'), ['SOME_NEW_REGION']);
  eq('[16] 空值给空数组', api.regionalCategories(''), []);
}

/* ============================================================ headerIndex */

{
  const idx = api.headerIndex(['Ad Name', ' Ad ID ', '', null, 'Ad Name']);
  eq('[17] 键一律小写并去空白', Object.keys(idx).sort(), ['ad id', 'ad name']);
  eq('[17] 同名取第一次出现的位置（重名列不覆盖）', idx['ad name'], 0);
  eq('[17] 空白列名跳过', idx[''], undefined);
  eq('[17] 空表头不炸', api.headerIndex(null), {});
}

/* =================================================================== cell */

{
  const idx = api.headerIndex(['Ad Name', 'Bid']);
  const row = ['  广告一  ', 1.5];
  eq('[18] 取值时去掉前后空白', api.cell(row, idx, 'Ad Name'), '广告一');
  eq('[18] 数字转成字符串', api.cell(row, idx, 'Bid'), '1.5');
  eq('[18] 列不存在给空串', api.cell(row, idx, 'Nope'), '');
  eq('[18] 值是 null 给空串', api.cell([null], api.headerIndex(['X']), 'X'), '');
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`06/plan 字段转换：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
