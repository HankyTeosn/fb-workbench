/* 06/content.js 的三个「读现状」函数：
   pageInstagram（主页绑的 IG）、actPages（这个户能投哪些主页）、billingState（能不能建广告）。
   错了的表现：IG 绑定读不到 → 创意建一半失败；主页拉不到 → 「没拉到可投主页」；
   账单状态判错 → 报告写「余额可用」，真去建一条一条被拒。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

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
  'var pageIgCache = new Map();',
  sliceFn('function errText('),
  sliceFn('async function pageInstagram('),
  sliceFn('async function checkPages('),
  sliceFn('async function actPages('),
  sliceFn('async function billingState('),
  '; return { pageInstagram, checkPages, actPages, billingState, pageIgCache };',
].join('\n');

function boot(opts) {
  const o = opts || {};
  const calls = [];
  let api;
  try {
    api = new Function('api', 'getAll', BODY)(
      (p, opt) => {
        calls.push({ kind: 'api', p, opt });
        if (o.api) return o.api(p, opt);
        return Promise.resolve({ data: {} });
      },
      (p, qs, pages) => {
        calls.push({ kind: 'getAll', p, qs, pages });
        if (o.getAll) return o.getAll(p, qs, pages);
        return Promise.resolve([]);
      },
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return { api, calls };
}

/* ---------- [1] pageInstagram ---------- */

console.log('[1] pageInstagram');

{
  const b = boot({});
  eq('[1] 非数字给空串', await b.api.pageInstagram('abc'), '');
  eq('[1] 空值给空串', await b.api.pageInstagram(), '');
  eq('[1] 一次请求都没发', b.calls.length, 0);
}

{
  const b = boot({
    api: (p) => (p === '111'
      ? Promise.resolve({ data: { instagram_business_account: { id: '17841400000', username: 'shop' } } })
      : Promise.reject(new Error('请求打到了 ' + p))),
  });
  let ig = null;
  let igThrew = null;
  try { ig = await b.api.pageInstagram('111'); } catch (e) { igThrew = e; }
  check('[1] 请求发对了节点（不该抛）', igThrew && igThrew.message, null);
  eq('[1] 读得出 IG 账号 id', ig, '17841400000');
  eq('[1] 请求发给主页本身（不是 act_ 那种节点）', b.calls[0].p, '111');
  eq('[1] 读的字段里有 IG 绑定', b.calls[0].opt.qs.fields.indexOf('instagram_business_account') >= 0, true);
}

{
  /* 裸响应（没有 data 包一层）也要认：Graph 有些节点直接返回对象 */
  const b = boot({ api: () => Promise.resolve({ instagram_business_account: { id: '123456' } }) });
  eq('[1] 裸响应里的 IG 也读得出', await b.api.pageInstagram('111'), '123456');
}

{
  const b = boot({ api: () => Promise.resolve({ id: '111', name: '某主页' }) });
  eq('[1] 没绑 IG 给空串', await b.api.pageInstagram('111'), '');
}

{
  let n = 0;
  const b = boot({ api: () => { n++; return Promise.resolve({ data: { instagram_business_account: { id: '9' } } }); } });
  await b.api.pageInstagram('111');
  await b.api.pageInstagram('111');
  eq('[1] 第二次走缓存（只请求一次）', n, 1);
  eq('[1] 缓存里记下了', b.api.pageIgCache.get('111'), '9');
}

{
  let n = 0;
  const b = boot({ api: () => { n++; return Promise.resolve({ data: {} }); } });
  await b.api.pageInstagram('111');
  await b.api.pageInstagram('111');
  eq('[1] 没绑 IG 的结果也缓存', n, 1);
}

{
  const b = boot({ api: () => Promise.reject(new Error('没有查看权限')) });
  let threw = null;
  try { await b.api.pageInstagram('111'); } catch (e) { threw = e; }
  eq('[1] 读失败抛 IG_UNKNOWN', threw && threw.code, 'IG_UNKNOWN');
  has('[1] 消息带主页 id', threw && threw.message, '主页 111');
  has('[1] 消息带原始原因', threw && threw.message, '没有查看权限');
  has('[1] 说清是 IG 绑定没读到', threw && threw.message, 'Instagram 绑定没读到');
  eq('[1] 失败不进缓存', b.api.pageIgCache.has('111'), false);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { instagram_business_account: { id: 17841400000 } } }) });
  eq('[1] 数字 id 也转成字符串', await b.api.pageInstagram('111'), '17841400000');
}

/* ---------- [2] actPages ---------- */

console.log('[2] actPages');

{
  const b = boot({});
  let threw = null;
  try { await b.api.actPages('abc'); } catch (e) { threw = e; }
  has('[2] 户号无效要抛', threw && threw.message, '缺少有效的目标广告账户 ID');
}

{
  const b = boot({ getAll: () => Promise.resolve([]) });
  const r = await b.api.actPages('9');
  eq('[2] 户号归一成 act_9', r.actId, 'act_9');
  eq('[2] 已经带前缀也不重复加', (await b.api.actPages('act_9')).actId, 'act_9');
  eq('[2] 没主页给空数组', r.pages, []);
  eq('[2] 没错误给空数组', r.errors, []);
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.resolve([{ id: '111', name: '个人主页' }]);
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] me/accounts 的主页收进来', r.pages.length, 1);
  eq('[2] 记下来源是「账号名下」', r.pages[0].sources, ['账号名下']);
  eq('[2] 名字照抄', r.pages[0].name, '个人主页');
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.resolve([{ id: '111', name: '个人主页' }]);
      if (/promote_pages$/.test(p)) return Promise.resolve([{ id: '222', name: '户里加的' }]);
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] 两个来源共两个主页', r.pages.length, 2);
  eq('[2] 「该户已添加」的排前面', r.pages.map((p) => p.id), ['222', '111']);
  eq('[2] 该户已添加的来源标对', r.pages[0].sources, ['该户已添加']);
  eq('[2] 请求了 activate_9/promote_pages', b.calls.some((c) => c.p === 'act_9/promote_pages'), true);
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.resolve([{ id: '111', name: '个人主页' }]);
      if (/promote_pages$/.test(p)) return Promise.reject(new Error('权限不足 400'));
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] promote_pages 失败不记为错误', r.errors, []);
  eq('[2] 但主页还是拿到了', r.pages.length, 1);
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.reject(new Error('这个登录态读不到'));
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] me/accounts 失败要记进 errors', r.errors.length, 1);
  has('[2] 并注明是账号主页那条', r.errors[0], '账号主页');
  has('[2] 带上原始原因', r.errors[0], '这个登录态读不到');
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.resolve([{ id: '111' }, { id: 'abc' }, {}, { name: '没 id' }]);
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] 没有 id 或 id 不是数字的都跳过', r.pages.length, 1);
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.resolve([{ id: '111', name: '甲' }]);
      if (/promote_pages$/.test(p)) return Promise.resolve([{ id: '111', name: '甲', instagram_business_account: { id: '777', username: 'shop' } }]);
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] 同一个主页两源合成一条', r.pages.length, 1);
  eq('[2] 两个来源都记着', r.pages[0].sources, ['账号名下', '该户已添加']);
  eq('[2] 补上了 IG 绑定', r.pages[0].igId, '777');
  eq('[2] 也补了 IG 用户名', r.pages[0].igName, 'shop');
  eq('[2] 两个来源的请求都取了 IG 字段', b.calls.map((c) => c.qs.fields.indexOf('instagram_business_account') >= 0), [true, true]);
}

{
  const b = boot({
    getAll: (p) => {
      if (p === 'me/accounts') return Promise.resolve([]);
      return Promise.resolve([]);
    },
  });
  const r = await b.api.actPages('9');
  eq('[2] 两次请求的页数上限', b.calls.map((c) => c.pages), [20, 2]);
  eq('[2] me/accounts 每页 200 条', b.calls[0].qs.limit, 200);
}

/* ---------- [2b] checkPages：建链前的主页守卫 ---------- */

console.log('[2b] checkPages');

{
  /* 一个主页都没有：一次请求都不该发（表里没填主页时不该凭空打接口） */
  const b = boot({});
  const r = await b.api.checkPages([]);
  eq('[2b] 没主页 → 不发请求', b.calls.length, 0);
  eq('[2b] 没主页 → 算通过', r.ok, true);
  eq('[2b] 检查数 0', r.checked, 0);
}

{
  /* 空值 = 这条不需要主页，不算错；但「写了东西又认不出」必须报出来——
     静默跳过等于这道闸悄悄失效，用户还以为检查过了。 */
  const b = boot({ api: () => Promise.resolve({ data: { id: '88', name: '甲' } }) });
  const r = await b.api.checkPages([null, '', '   ', '  88  ']);
  eq('[2b] 空值跳过、正常 id 照查', b.calls.map((c) => c.p), ['88']);
  eq('[2b] 只剩一个有效 id', r.checked, 1);
  eq('[2b] 空值不算错', r.ok, true);
}

{
  /* 认不出的 id 要报错，不能悄悄当「没填」 */
  const b = boot({});
  const r = await b.api.checkPages([null, '', 'abc', '12ab']);
  eq('[2b] 认不出的 id 一次请求都不发', b.calls.length, 0);
  eq('[2b] 认不出的 id 让整体不通过', r.ok, false);
  eq('[2b] 两个认不出的各报一条', r.bad.length, 2);
  has('[2b] 报错里带原始值', r.bad[0], '「abc」');
  has('[2b] 说清不是纯数字', r.bad[0], '不是纯数字');
}

{
  /* act_ / page: 前缀是同一个号：plan.js 的 stripId 也认这种写法，两处口径要一致 */
  const b = boot({ api: (p) => Promise.resolve({ data: { id: p, name: p } }) });
  const r = await b.api.checkPages(['act_111', 'page:222', '333']);
  eq('[2b] 前缀被剥掉再查', b.calls.map((c) => c.p), ['111', '222', '333']);
  eq('[2b] 三个都通过', r.ok, true);
  eq('[2b] 检查数按剥完的算', r.checked, 3);
}

{
  /* 剥完前缀还是同一个号：只查一次 */
  const b = boot({ api: (p) => Promise.resolve({ data: { id: p, name: '甲' } }) });
  const r = await b.api.checkPages(['act_111', '111', ' page:111 ']);
  eq('[2b] act_111 与 111 是同一个号', b.calls.length, 1);
  eq('[2b] 去重后一条', r.pages.length, 1);
}

{
  /* 同一个主页出现三次（表里每条广告都填了同一个）：只查一次 */
  const b = boot({ api: () => Promise.resolve({ data: { id: '111', name: '甲' } }) });
  const r = await b.api.checkPages(['111', '111', 111]);
  eq('[2b] 同一个主页只查一次', b.calls.length, 1);
  eq('[2b] 去重后只有一条', r.pages.length, 1);
  eq('[2b] 读到名字', r.pages[0].name, '甲');
  eq('[2b] 算通过', r.ok, true);
}

{
  /* 返回的 id 不是它自己：Meta 对「读不到的对象」有时给另一个 id，
     拿它继续建广告就是把创意挂到别的主页上 */
  const b = boot({ api: () => Promise.resolve({ data: { id: '999', name: '别人的主页' } }) });
  const r = await b.api.checkPages(['111']);
  eq('[2b] id 不符 → 不通过', r.ok, false);
  has('[2b] 说清 id 不符', r.bad[0], '不是它自己');
}

{
  const b = boot({ api: () => Promise.reject(Object.assign(new Error('(#200) 权限不足'), { detail: { code: 200 } })) });
  const r = await b.api.checkPages(['111']);
  eq('[2b] 请求失败 → 不通过', r.ok, false);
  has('[2b] 出错原因带上了 Graph 原话', r.bad[0], '权限不足');
  has('[2b] 也带上了 code', r.bad[0], 'code 200');
}

{
  /* 一个读得到、一个读不到：只要有一个读不到就不通过 —— 这一轮一条都不该建。
     建一半再发现主页不对，比一条不建更贵：用户得手删已经建出来的系列和组。 */
  const b = boot({
    api: (p) => (p === '111'
      ? Promise.resolve({ data: { id: '111', name: '甲' } })
      : Promise.reject(new Error('boom'))),
  });
  const r = await b.api.checkPages(['111', '222']);
  eq('[2b] 有一个读不到就整体不通过', r.ok, false);
  eq('[2b] 读到的那个仍记下来', r.pages.map((p) => p.id), ['111']);
  eq('[2b] 只有读不到的那个进 bad', r.bad.length, 1);
}

{
  /* 裸响应（没有 data 包一层）也要认 */
  const b = boot({ api: () => Promise.resolve({ id: '111', name: '裸的' }) });
  const r = await b.api.checkPages(['111']);
  eq('[2b] 裸响应也认', r.ok, true);
  eq('[2b] 名字读到了', r.pages[0].name, '裸的');
}

/* ---------- [3] billingState ---------- */

console.log('[3] billingState');

{
  const b = boot({});
  let threw = null;
  try { await b.api.billingState(''); } catch (e) { threw = e; }
  has('[3] 户号无效要抛', threw && threw.message, '缺少有效的目标广告账户 ID');
}

{
  const b = boot({
    api: (p) => (p === 'act_9'
      ? Promise.resolve({ data: { account_status: 1, funding_source_details: { id: '55' } } })
      : Promise.reject(new Error('请求打到了 ' + p))),
  });
  let r = null;
  let billThrew = null;
  try { r = await b.api.billingState('9'); } catch (e) { billThrew = e; }
  check('[3] 请求发对了户（不该抛）', billThrew && billThrew.message, null);
  eq('[3] 账户正常 + 有支付方式 → 能建', r && r.canCreateAds, true);
  eq('[3] 户号归一', r.actId, 'act_9');
  eq('[3] 请求发给这个户（不是 act_0）', b.calls[0].p, 'act_9');
  eq('[3] 读了这些字段', b.calls[0].opt.qs.fields, 'account_status,disable_reason,funding_source_details,balance,currency,is_prepay_account');
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 2, is_prepay_account: true, balance: '0' } }) });
  const r = await b.api.billingState('9');
  eq('[3] 账户停用时预付户余额 0 → 不能建（codex 复现过的那条）', r.canCreateAds, false);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, is_prepay_account: true, balance: '5' } }) });
  eq('[3] 预付户有余额 → 能建', (await b.api.billingState('9')).canCreateAds, true);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, is_prepay_account: true, balance: '0' } }) });
  eq('[3] 预付户余额 0 → 也不能建（余额用完了）', (await b.api.billingState('9')).canCreateAds, false);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, is_prepay_account: true, balance: null } }) });
  eq('[3] 预付户余额读不到 → 放行（预付费户不用绑卡）', (await b.api.billingState('9')).canCreateAds, true);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1 } }) });
  eq('[3] 非预付又没支付方式 → 不能建', (await b.api.billingState('9')).canCreateAds, false);
}

{
  /* 空对象不算有支付方式：光有 funding_source_details 这个键没用，里面得有 id 或 type */
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, funding_source_details: {} } }) });
  eq('[3] 支付方式是空对象 → 也不能建', (await b.api.billingState('9')).canCreateAds, false);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { funding_source_details: { type: 'VISA' } } }) });
  eq('[3] account_status 缺省当 1', (await b.api.billingState('9')).canCreateAds, true);
  eq('[3] disable_reason 缺省是 0', (await b.api.billingState('9')).disableReason, 0);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 3, funding_source_details: { id: '1' } } }) });
  eq('[3] 账户不是 1 就不能建（有支付方式也不行）', (await b.api.billingState('9')).canCreateAds, false);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, currency: 'USD', balance: 12.5, is_prepay_account: true, disable_reason: 5 } }) });
  const r = await b.api.billingState('9');
  eq('[3] 其余字段照抄', [r.currency, r.balance, r.prepay, r.disableReason], ['USD', 12.5, true, 5]);
}

{
  /* account_status 写着 1、disable_reason 却不为 0：两个字段会各自单独出现，
     只看一个就会漏掉这种户 —— 建出来是一条一条被拒。 */
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, disable_reason: 2, funding_source_details: { id: '55' } } }) });
  eq('[3] 状态是 1 但停用原因不为 0 → 不能建', (await b.api.billingState('9')).canCreateAds, false);
}

{
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, disable_reason: 0, funding_source_details: { id: '55' } } }) });
  eq('[3] 停用原因是 0 → 照常能建', (await b.api.billingState('9')).canCreateAds, true);
}

{
  /* 字段没给（不是给了 0）：当「没有停用原因」，别把 undefined 当停用 */
  const b = boot({ api: () => Promise.resolve({ data: { account_status: 1, funding_source_details: { id: '55' } } }) });
  eq('[3] disable_reason 缺省 → 不影响能建', (await b.api.billingState('9')).canCreateAds, true);
}

/* ---------- [4] 源码守护 ---------- */

console.log('[4] 源码守护');

const guards = [
  ['pageInstagram 只看纯数字主页 id', () => SRC.indexOf("if (!/^\\d+$/.test(id)) return '';") >= 0],
  ['pageInstagram 命中缓存直接返回', () => SRC.indexOf('if (pageIgCache.has(id)) return pageIgCache.get(id);') >= 0],
  ['pageInstagram 失败标 IG_UNKNOWN', () => SRC.indexOf("err.code = 'IG_UNKNOWN';") >= 0],
  ['actPages 三源合并用 Map 去重', () => SRC.indexOf('const seen = new Map();') >= 0],
  ['actPages 跳过没有数字 id 的主页', () => SRC.indexOf("if (!/^\\d+$/.test(pid)) return;") >= 0],
  ['actPages 已有条目会补 IG 绑定', () => SRC.indexOf('if (!old.igId && ig.id)') >= 0],
  ['actPages 把「该户已添加」排前面', () => SRC.indexOf("a.sources.indexOf('该户已添加') >= 0 ? 0 : 1") >= 0],
  ['billingState 先看账户状态再看钱', () => SRC.indexOf('(Number(d.account_status) === 1 || d.account_status == null)') >= 0],
  ['billingState 的预付判据要 balance > 0', () => SRC.indexOf("Number(d.balance || 0) > 0") >= 0],
  ['billingState 余额读不到时放行预付户', () => SRC.indexOf('d.balance == null') >= 0],
  ['billingState 也看 disable_reason（状态 1 也可能是停用户）',
    () => SRC.indexOf('!(d.disable_reason != null && Number(d.disable_reason) !== 0)') >= 0],
  /* 主页守卫：建链前先确认主页读得到。顺序错了就白建 ——
     campaign 已经建出来才发现主页不可读，用户得手删。 */
  ['checkPages 在 api 层判断，不碰 actPages 的列表',
    () => SRC.indexOf('async function checkPages(') >= 0
      && SRC.indexOf("if (got !== id) {") >= 0],
  ['rebuildCampaign 建系列之前先过主页守卫',
    () => {
      const at = SRC.indexOf('async function rebuildCampaign(');
      if (at < 0) return false;
      /* 2026-11-25：守卫外面包了 try —— checkPages 现在会把环境性错误往上抛
         （令牌/封锁/配额/共享消息层/版本），调用处得接住并按类型落 fatal。
         所以这里认「守卫调用」而不是原来那行带 const 的字面量。 */
      const guardAt = SRC.indexOf('pg = await checkPages(wantPages);', at);
      const campAt = SRC.indexOf("const campaignId = await createNode('campaign'", at);
      return guardAt > 0 && campAt > 0 && guardAt < campAt;
    }],
  ['主页守卫失败时一个对象都不建（先返回）',
    () => SRC.indexOf("out.fatal = 'PAGE_UNREADABLE';") >= 0
      && /out\.fatal = 'PAGE_UNREADABLE';[\s\S]{0,400}?await checkpoint\(\);[\s\S]{0,120}?return out;/.test(SRC)],
  ['主页守卫把组和广告上的主页都收齐（帖子广告的主页跟帖子走）',
    () => SRC.indexOf('const wantPages = [];') >= 0
      && SRC.indexOf('if (s && s.pageId) wantPages.push(s.pageId);') >= 0
      && /if \(a\.pageId\) wantPages\.push\(a\.pageId\);[\s\S]{0,200}?a\.kind === 'post' && a\.postOwner\) wantPages\.push\(a\.postOwner\);/.test(SRC)],
  /* 面板覆盖了主页时，plan.js 只在「没覆盖」时才把 pageId 对齐到 postOwner，
     帖子那条路真正发帖用的是 postOwner —— 漏收它就等于漏了守卫。 */
  ['帖子广告的 postOwner 也进守卫（面板覆盖主页时靠它兜底）',
    () => /a\.kind === 'post' && a\.postOwner[\s\S]{0,40}?wantPages\.push\(a\.postOwner\)/.test(SRC)],
  ['认不出的主页 ID 要报错，不能静默跳过',
    () => SRC.indexOf("bad.push('主页 ID「' + raw + '」不是纯数字") >= 0],
  ['act_ / page: 前缀要剥掉再查（与 plan.js 的 stripId 口径一致）',
    () => SRC.indexOf("raw.replace(/^(act_|page:)/i, '')") >= 0],
  /* 版位是组级一次性的决策：一个组里可能有好几个主页（帖子广告的主页跟帖子 owner 走）。
     只问组默认主页的话，「第一条没 IG、第二条有 IG」的组会被整个排除 Instagram，
     后面的广告查到了自己的 IG 也补不回来 —— 组早就建好了。 */
  ['组内每个主页都问一遍 IG（决定版位）', () => SRC.indexOf('(set.ads || []).forEach(function (a) {') >= 0
    && SRC.indexOf('const p = (a && a.pageId) || set.pageId;') >= 0],
  /* 2026-11-26 用户要求「表里什么样就导什么样」：表里没写版位就不许手填。
     以前这里兜底发 ['facebook','audience_network','messenger']，等于替用户
     关掉了进阶赋能型版位，Meta 后台版位区块会显示「进阶赋能型功能已关」。 */
  ['表里写了版位就按表发', () => SRC.indexOf('targeting.publisher_platforms = set.platforms;') >= 0],
  ['表里没写版位就不手填（不再 else 兜底三家）', () => SRC.indexOf('} else if (!anyIg) {') < 0],
  ['主页没绑 IG 时只提示、不改版位', () => SRC.indexOf('这一组的页主都没绑 Instagram 商业账户') >= 0],

  /* 上面三条只证明字在对的地方；这一条真的把它跑一遍。
     截取「版位」那两段（表里有值就发 / 没值只提示），用 new Function 分别喂三种输入，
     看 targeting 里到底有没有 publisher_platforms —— 源码守护防不了被短路。 */
  ['版位三种输入的实跑结果', () => {
    const a = SRC.indexOf("if (set.platforms && set.platforms.length) {")
    const b = SRC.indexOf("if (set.facebookPositions && set.facebookPositions.length)")
    if (a < 0 || b < a) return false
    const seg = SRC.slice(a, b)
    const run = (set, anyIg) => {
      const targeting = {}
      const out = { warnings: [] }
      new Function("targeting", "set", "anyIg", "out", seg)(targeting, set, anyIg, out)
      return { targeting: targeting, warnings: out.warnings }
    }
    const withTable = run({ name: "A", platforms: ["facebook", "instagram"] }, false)
    if (JSON.stringify(withTable.targeting.publisher_platforms) !== JSON.stringify(["facebook", "instagram"])) return false
    const noTable = run({ name: "B", platforms: [] }, false)
    if (noTable.targeting.publisher_platforms !== undefined) return false
    if (!noTable.warnings.some((w) => w.indexOf("都没绑 Instagram") >= 0)) return false
    const noTableWithIg = run({ name: "C", platforms: [] }, true)
    if (noTableWithIg.targeting.publisher_platforms !== undefined) return false
    if (noTableWithIg.warnings.length !== 0) return false
    return true
  }],
  /* 2.7.29 起广告级 IG 分两步：先看表里给没给（口径 A），没给才回落「自己的主页」。
     这条要守的意图没变——**不许借组里别的主页查到的 IG**。
     所以判据从「那一行长得一样」改成「回落那段仍带 adPage === set.pageId 这个闸」。 */
  ['创意的 IG 只用自己的主页，不借组里别人的',
    () => /if \(!adIg\) \{[\s\S]{0,700}?adIg = adPage && adPage === set\.pageId \? igId : '';/.test(SRC)],
  ['表里给了 IG 就先用表里的', () => /let adIg = String\(ad\.igId \|\| ''\);/.test(SRC)],
  /* checkPages 会把环境性错误原样往上抛（令牌/封锁/配额/共享消息层/版本/没送达/读不到），
     白名单漏一个，那条错误就会被套上「主页 X 读不到」的外衣报出去，
     而用户真的会去换主页——2026-11-25 就为这个白查了一轮。
     NOT_SENT / TOKEN_UNREADABLE 是授权竞态那两个码，同样不是主页的问题。 */
  ['checkPages 的环境错误白名单收全（别把授权/通道问题说成主页问题）',
    () => {
      /* 从 catch 里取码那一行切到「主页读不到」那行：白名单就在这两者之间。
         不能从 checkPages( 切起——函数前半段还有一个 bad.push（前缀不是纯数字那条），
         会把它当结尾，切出来的是空的。 */
      const at = SRC.indexOf('const c = (e && e.code) || \'\';');
      if (at < 0) return false;
      const end = SRC.indexOf("bad.push('主页 ' + id + ' 读不到", at);
      if (end < 0) return false;
      const seg = SRC.slice(at, end);
      return ['NO_TOKEN', 'TOKEN_EXPIRED', 'RATE_LIMIT', 'QUOTA_EXHAUSTED',
        'TEMP_BLOCKED', 'NO_KIT', 'VERSION', 'NOT_SENT', 'TOKEN_UNREADABLE']
        .every((c) => seg.indexOf("'" + c + "'") >= 0);
    }],
  /* preflight 的 catch 要把「授权状态拿不准」单独归类，
     否则每条广告各自再等一次十秒的消息超时。 */
  ['preflight 把授权竞态归成 TOKEN_UNSTABLE（不是主页问题、不是表问题）',
    () => SRC.indexOf("out.fatal = 'TOKEN_UNSTABLE';") >= 0
      && /c === 'TOKEN_UNREADABLE' \|\| c === 'NOT_SENT' \|\| c === 'TOKEN_EXPIRED'/.test(SRC)],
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
  console.log('\n' + '主页与账单 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 主页与账单全部通过（' + pass + ' 项）');
