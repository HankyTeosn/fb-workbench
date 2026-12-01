/*
  06/billing.js 的 bindCard 编排层（445 行）

  这块错了不是「显示不对」，是「卡绑到别人户上」或「拿错地区提交」。
  它碰的每个子函数都已经单独测过（cards / default-card / open-details / errors / dom），
  所以这里把所有子函数都换成桩，只验一件事：**哪一步该停、停下来给什么话**。

  假时钟推进 waitFor 与 sleep，整段 445 行跑完不到一秒。
*/
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(path.join(ROOT, '06', 'billing.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name + (detail === undefined ? '' : '    ' + detail)); console.log('  ✗ ' + name + (detail === undefined ? '' : '    ' + detail)); }
}
function check(name, got, want) {
  const same = (a, b) => {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a && b && typeof a === 'object') {
      try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
    }
    return false;
  };
  ok(name, same(got, want), '期望 ' + JSON.stringify(want) + ' 实际 ' + JSON.stringify(got));
}
function fmt(v) {
  if (v && typeof v === 'object') return Array.isArray(v) ? '[…]' : '{…}';
  return String(v);
}

/* 按花括号配平切一个函数 */
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at + signature.length - 1);
  let depth = 0;
  let inStr = null;
  let inRe = false;
  for (let j = i; j < SRC.length; j++) {
    const c = SRC[j];
    const prev = SRC[j - 1];
    if (inStr) {
      if (c === '\\') { j++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (inRe) {
      if (c === '\\') { j++; continue; }
      if (c === '[') { /* 字符类里 */ }
      if (c === '/' && prev !== '\\') inRe = false;
      continue;
    }
    if (c === '/' && (prev === '(' || prev === ',' || prev === '=' || prev === ':' || prev === '&' || prev === '|' || prev === '!' || prev === '[' || prev === '{' || prev === ';' || prev === undefined)) { inRe = true; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '/' && (prev === '/' || prev === '*')) continue;
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, j + 1); }
  }
  throw new Error('括号没配平：' + signature);
}

/* 按行切一个单行 const（这些正则常量都在 IIFE 顶层，bindCard 直接用） */
function sliceConst(name) {
  const at = SRC.indexOf('const ' + name + ' =');
  if (at < 0) throw new Error('切不到 const：' + name);
  const end = SRC.indexOf('\n', at);
  return SRC.slice(at, end);
}

/* bindCard 引用的 IIFE 顶层正则常量。少切一个就是 ReferenceError：
   「弹窗认不出是哪一屏」和「发卡地被拦」这两条分支全靠它们判。 */
const CONSTS = [
  'REGION_LABEL', 'CURRENCY_LABEL', 'TIMEZONE_LABEL',
  'PROFILE_WIZARD_RE', 'PROFILE_SUMMARY_RE', 'ADD_PAYMENT_RE',
].map(sliceConst).join('\n');

const BODY = CONSTS + '\n' + sliceFn('async function bindCard(') + '\nreturn bindCard;';

/* ---------------- 假时钟 ---------------- */
function makeClock() {
  let now = 0;
  const q = [];
  return {
    get now() { return now; },
    push(at, fn) { q.push({ at, fn }); },
    tick(ms) {
      const until = now + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at);
        if (!q.length || q[0].at > until) break;
        const it = q.shift();
        now = it.at;
        it.fn();
      }
      now = until;
    },
    reset() { now = 0; q.length = 0; },
  };
}

/* ---------------- 世界 ---------------- */
function boot(cfg) {
  const c = cfg || {};
  const clock = makeClock();
  const w = {
    href: c.href || 'https://business.facebook.com/billing_hub/accounts/list',
    clicks: [],
    fills: [],
    calls: { openDetails: 0, setDefault: 0, ensureList: 0, fixBiz: 0 },
    clock,
    /* 各桩的默认值，场景可以逐个覆盖 */
    row: c.row === undefined ? { textContent: '账户 123456 Visa ·· 9999' } : c.row,
    dialog: c.dialog || (() => null),
    anyDialog: c.anyDialog || (() => false),
    cardInput: c.cardInput || (() => null),
    find: c.find || (() => []),
    cardEntries: c.cardEntries || (() => []),
    unpaid: c.unpaid || (() => null),
    saveTip: c.saveTip || (() => null),
    biz: c.biz || (() => ({ ok: true })),
    setRegion: c.setRegion || (() => true),
    cancelWarn: c.cancelWarn || (() => false),
    newWarn: c.newWarn || (() => null),
    triple: c.triple || (() => ({ ok: true, regionOk: true, currencyOk: true, tzOk: true, tzChecked: false })),
    docText: c.docText || (() => ''),
    bodyText: c.bodyText || (() => ''),
    tailsNow: c.tailsNow || (() => []),
    qsa: c.querySelectorAll || null,
    /* bindCard 后来多用了这五个页面读取器（accountRows / stoppedBillingRow /
       clearDialogs / controlForLabel / verifyPayDialog）。它们都由别的套件单测过，
       这里照旧打桩，只验 bindCard 的编排：哪一步该停、停下来给什么话。 */
    accountRows: c.accountRows || (() => []),
    stoppedRow: c.stoppedRow || (() => false),
    clearDialogs: c.clearDialogs || (() => ({ ok: true, pending: [] })),
    controlForLabel: c.controlForLabel || (() => null),
    verifyPayDialog: c.verifyPayDialog || (() => null),
    /* bindCard 找不到行时会自己滚下去找（locateRow）。它是 IIFE 顶层函数，
       不在 new Function 的作用域里，以前没打桩 → 一走到这条分支就
       「locateRow is not defined」，两条断言红在 ReferenceError 上，
       看起来像产品坏了，其实是夹具缺一个桩（2026-11-27）。 */
    locateRow: c.locateRow || (async () => null),
  };

  const sleep = (ms) => { clock.tick(ms || 0); return Promise.resolve(); };
  const waitFor = async (fn, ms) => {
    const deadline = clock.now + (ms || 0);
    for (;;) {
      const r = fn();
      if (r) return r;
      if (clock.now >= deadline) return null;
      await sleep(180);
    }
  };

  const doc = {
    body: {
      get innerText() { return w.bodyText(); },
      get textContent() { return w.bodyText(); },
    },
    querySelectorAll(sel) { return w.qsa ? w.qsa(sel) : []; },
  };
  const loc = {
    get href() { return w.href; },
    set href(v) { w.href = v; },
    get origin() { return 'https://business.facebook.com'; },
    get pathname() { return (w.href.split('?')[0] || ''); },
  };

  const mk = new Function(
    'document', 'location', 'window', 'sessionStorage', 'Date',
    'sleep', 'waitFor', 'findByText', 'findInputByPlaceholder', 'clickable', 'setInput', 'mask', 'fail',
    'cardEntries', 'unpaidBalance', 'rowById', 'dialogEl', 'anyDialogLeft',
    'openDetails', 'fixBusinessInfo', 'setRegionCurrencyTz',
    'cancelNewAccountWarn', 'newAccountWarn', 'tripleOk', 'tzAliasOf',
    'saveSuccessTip', 'dismissSaveSuccess', 'setDefaultCard', 'ensureListPage',
    'norm', 'visible', 'accountRows', 'stoppedBillingRow', 'clearDialogs',
    'controlForLabel', 'verifyPayDialog', 'locateRow', 'location_unused',
    'methodState', 'payColumnIndex', 'rowCells', 'cellText',
    'paymentMethodsSection', 'detailMethodState', 'closeDialog', 'URL', BODY
  );

  const bindCard = mk(
    doc, loc,
    { __billLog: null },
    { getItem: () => null, setItem: () => {} },
    { now: () => 1000 + clock.now },
    sleep, waitFor,
    (root, re) => w.find(root, re) || [],
    (re) => w.cardInput(re),
    (el) => { w.clicks.push((el && el.name) || String(el)); if (c.onClick) c.onClick(el); },
    (el, v) => { w.fills.push([(el && el.name) || String(el), v]); },
    (no) => '尾号 ' + String(no).slice(-4),
    (msg) => new Error(msg),
    (root) => w.cardEntries(root),
    () => w.unpaid(),
    (id) => w.row,
    () => w.dialog(),
    () => w.anyDialog(),
    async (actId, note) => { w.calls.openDetails++; if (w.onOpenDetails) w.onOpenDetails(actId); },
    async (o, note) => { w.calls.fixBiz++; return w.biz(); },
    async (o, note) => w.setRegion(),
    async (note) => w.cancelWarn(),
    () => w.newWarn(),
    (o, strict) => w.triple(),
    () => [],
    () => w.saveTip(),
    async (note) => { if (c.dismissSave) c.dismissSave(); },
    async (tail, note) => { w.calls.setDefault++; },
    async (note) => {
      w.calls.ensureList++;
      if (c.cleanupThrows) throw new Error('cleanup exploded');
      if (c.cleanupList === false) return false;
      w.href = 'https://business.facebook.com/billing_hub/accounts/list';
      return true;
    },
    (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim(),
    () => true,
    () => w.accountRows(),
    () => (w.row ? w.stoppedRow() : false),
    () => w.clearDialogs(),
    () => w.controlForLabel(),
    () => w.verifyPayDialog(),
    (actId) => w.locateRow(actId),
    loc,
    () => c.method ? c.method() : 'unknown',
    () => 0,
    (row) => [{ textContent: row.paymentText === undefined ? row.textContent : row.paymentText }],
    (el) => el.textContent || '',
    () => c.section === undefined ? null : c.section,
    () => c.method ? c.method() : 'unknown',
    async () => true,
    URL
  );
  w.bindCard = bindCard;
  return w;
}

async function run(cfg) {
  const w = boot(cfg);
  let r = null;
  let err = null;
  try {
    r = await w.bindCard(cfg.opts || {});
  } catch (e) {
    err = e;
  }
  return { w, r, err };
}

const CARD = { number: '4111 1111 1111 1111', expiry: '12/28', cvv: '123', holder: 'Alex Chen' };

console.log('[1] 参数不全就停下，不碰页面');
{
  const a = await run({ opts: { actId: 'act_1', card: { number: '4111111111111111', expiry: '12/28' } } });
  ok('[1] 缺 CVV 抛错', a.err && /卡信息不完整/.test(a.err.message), a.err && a.err.message);
  check('[1] 一次点击都没有', a.w.clicks.length, 0);

  const b = await run({ opts: { actId: 'act_1', card: { expiry: '12/28', cvv: '123' } } });
  ok('[1] 缺卡号抛错', b.err && /卡信息不完整/.test(b.err.message), b.err && b.err.message);
}

console.log('[2] 找不到账户行、又不在详情页 → 抛错（不然会绑错户）');
{
  const a = await run({ row: null, opts: { actId: 'act_9', card: CARD } });
  ok('[2] 报错里带账户号', a.err && /act_9/.test(a.err.message), a.err && a.err.message);
  /* 2.7.x 起 bindCard 会先自己滚下去找整张表，找不到才抛，
     所以话术从「先翻到它所在的那一页」变成「整张表滚到底也没找到这一户」。 */
  ok('[2] 提示整张表都滚过了', a.err && /整张表滚到底也没找到这一户/.test(a.err.message), a.err && a.err.message);
  check('[2] 一次点击都没有', a.w.clicks.length, 0);
}

console.log('[3] 这一户已经有同尾号的卡 → 跳过、零点击');
{
  const a = await run({
    row: { textContent: '账户 123456 Visa ·· 1111 查看详情' },
    opts: { actId: 'act_1', card: CARD },
  });
  check('[3] 返回 skipped', a.r && a.r.skipped, true);
  ok('[3] 原因说清尾号', a.r && /尾号 1111/.test(a.r.reason), a.r && a.r.reason);
  check('[3] 零点击', a.w.clicks.length, 0);
  check('[3] 没去开详情页', a.w.calls.openDetails, 0);
}

console.log('[4] 详情页路径：打开后看不到这个户 → 停下');
{
  const a = await run({
    row: null,
    href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456',
    docText: () => '营业地点和货币 中国香港 美元',
    opts: { actId: 'act_777', card: CARD },
    bodyText: () => '账户资产 123456 营业地点和货币',
  });
  ok('[4] 抛错说看不到账户', a.err && /看不到账户/.test(a.err.message), a.err && a.err.message);
  ok('[4] 明说是为了防绑错户', a.err && /绑到别的户/.test(a.err.message), a.err && a.err.message);
  check('[4] 没点「添加支付方式」', a.w.clicks.filter((x) => /添加支付/.test(x)).length, 0);
}

console.log('[4b] actId 带 act_ 前缀也认得出（上游现在是纯数字，这条是防御）');
{
  /* rowById 两边都认 act_ 前缀，核「页面上有没有这个户」时也必须用剥过的那一段；
     否则 act_123456 在页面文字里永远搜不到，每个详情页的户都白跳一次。 */
  const a = await run({
    row: null,
    href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456',
    bodyText: () => '账户资产 123456 营业地点 中国香港',
    cardEntries: () => [{ tail: '9999', isDefault: true }],
    unpaid: () => ({ node: true }),
    opts: { actId: 'act_123456', card: CARD },
  });
  ok('[4b] 没被当成「看不到账户」', !(a.err && /看不到账户/.test(a.err.message)), a.err && a.err.message);
  check('[4b] 一路走到「有欠款就跳过」', a.r && a.r.skipped, true);
}

console.log('[5] 详情页有未支付余额 → 跳过（要先付清才能加卡）');
{
  const a = await run({
    row: null,
    href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456',
    bodyText: () => '账户资产 123456 营业地点 中国香港',
    cardEntries: () => [{ tail: '9999', isDefault: true }],
    unpaid: () => ({ node: true }),
    opts: { actId: '123456', card: CARD },
  });
  check('[5] 跳过', a.r && a.r.skipped, true);
  ok('[5] 原因说未支付余额', a.r && /未支付余额/.test(a.r.reason), a.r && a.r.reason);
  check('[5] 没点「添加支付方式」', a.w.clicks.length, 0);
}

console.log('[6] 营业地点改不成 → 跳过，不拿原地区硬绑');
{
  const a = await run({
    row: null,
    href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456',
    bodyText: () => '账户资产 123456 营业地点 中国香港',
    cardEntries: () => [{ tail: '9999', isDefault: true }],
    unpaid: () => null,
    biz: () => ({ ok: false, reason: '找不到「编辑」' }),
    opts: { actId: '123456', card: CARD },
  });
  check('[6] 跳过', a.r && a.r.skipped, true);
  ok('[6] 原因带原地区', a.r && /中国香港 \/ 美元/.test(a.r.reason), a.r && a.r.reason);
  ok('[6] 原因带具体卡点', a.r && /找不到「编辑」/.test(a.r.reason), a.r && a.r.reason);
  ok('[6] 明说不硬绑', a.r && /不拿原地区硬绑/.test(a.r.reason), a.r && a.r.reason);
}

console.log('[7] 弹窗出来了但认不出是哪一屏 → 抛错');
{
  const a = await run({
    row: { textContent: '账户 123456 添加支付方式' },
    rowHasAdd: true,
    find(root, re) {
      if (String(re).indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      return [];
    },
    dialog: () => ({ innerText: '正在加载…', querySelectorAll: () => [] }),
    opts: { actId: '123456', card: CARD },
  });
  ok('[7] 抛错说没识别到弹窗', a.err && /弹窗没出来/.test(a.err.message), a.err && a.err.message);
}

console.log('[8] 地区/货币没设上 → 抛错（不拿错地区提交）');
{
  const a = await run({
    find(root, re) {
      if (String(re).indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => false,
    opts: { actId: '123456', card: CARD },
  });
  ok('[8] 抛错', a.err && /地区 \/ 货币 \/ 时区/.test(a.err.message), a.err && a.err.message);
  ok('[8] 明说不提交', a.err && /未提交/.test(a.err.message), a.err && a.err.message);
}

console.log('[9] 冒出「要新建广告账户」→ 点取消、整户跳过（不重建账户）');
{
  const a = await run({
    find(root, re) {
      if (String(re).indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => true,
    cancelWarn: () => true,
    opts: { actId: '123456', card: CARD },
  });
  check('[9] 跳过', a.r && a.r.skipped, true);
  ok('[9] 原因说旧户会被关闭', a.r && /旧户会被关闭/.test(a.r.reason), a.r && a.r.reason);
}

console.log('[10] dryRun：卡填好但不点保存');
{
  const a = await run({
    find(root, re) {
      const s = String(re);
      if (s.indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      if (s.indexOf('持卡人姓名') >= 0) return [{ name: 'name' }];
      if (s.indexOf('下一页') >= 0) return [];
      if (s.indexOf('保存') >= 0) return [{ name: 'save' }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => true,
    cancelWarn: () => false,
    cardInput(re) {
      const s = String(re);
      if (s.indexOf('持卡人姓名') >= 0) return { name: 'name' };
      if (s.indexOf('卡号') >= 0) return { name: 'cardno' };
      if (s.indexOf('有效期') >= 0) return { name: 'exp' };
      if (s.indexOf('安全码') >= 0) return { name: 'cvv' };
      return null;
    },
    opts: { actId: '123456', card: CARD, dryRun: true },
  });
  check('[10] 标记 dryRun', a.r && a.r.dryRun, true);
  ok('[10] 卡号填的是纯数字', a.w.fills.some((f) => f[0] === 'cardno' && f[1] === '4111111111111111'), fmt(a.w.fills));
  ok('[10] 有效期和 CVV 都填了', a.w.fills.some((f) => f[0] === 'exp') && a.w.fills.some((f) => f[0] === 'cvv'), fmt(a.w.fills));
  check('[10] 一次都没点「保存」', a.w.clicks.filter((x) => x === 'save').length, 0);
}

console.log('[11] 保存后页面拦住（发卡地不匹配）→ 只关掉、什么都不改');
{
  const warnBox = {
    name: 'loc-warn',
    innerText: '无法验证位置 这张卡的发卡地似乎不在你选定的营业地点',
    querySelectorAll() {
      return [
        { name: 'change-region', getAttribute: () => '', textContent: '更改业务地区' },
        { name: 'close-x', getAttribute: () => '关闭', textContent: 'X' },
      ];
    },
  };
  const a = await run({
    find(root, re) {
      const s = String(re);
      if (s.indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      if (s.indexOf('持卡人姓名') >= 0) return [{ name: 'name' }];
      if (s.indexOf('保存') >= 0) return [{ name: 'save' }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => true,
    cancelWarn: () => false,
    cardInput(re) {
      const s = String(re);
      if (s.indexOf('持卡人姓名') >= 0) return { name: 'name' };
      if (s.indexOf('卡号') >= 0) return { name: 'cardno' };
      if (s.indexOf('有效期') >= 0) return { name: 'exp' };
      if (s.indexOf('安全码') >= 0) return { name: 'cvv' };
      return null;
    },
    opts: { actId: '123456', card: CARD },
    querySelectorAll: (sel) => (String(sel).indexOf('aria-modal') >= 0 ? [warnBox] : []),
  });
  if (a.err) console.log('    [11] 抛了：' + a.err.message);
  check('[11] 返回 ok:false', a.r && a.r.ok, false);
  check('[11] 标成 blocked', a.r && a.r.blocked, true);
  ok('[11] 原因说发卡地不匹配', a.r && /发卡地不匹配/.test(a.r.reason), a.r && a.r.reason);
  ok('[11] 点了关闭', a.w.clicks.indexOf('close-x') >= 0, fmt(a.w.clicks));
  ok('[11] 没点「更改业务地区」', a.w.clicks.indexOf('change-region') < 0, fmt(a.w.clicks));
  ok('[11] 日志里明说没改任何设置', (a.r.log || []).some((l) => /没有改任何设置/.test(l)), fmt(a.r && a.r.log));
}

console.log('[12] 保存后弹窗还开着 → 抛错');
{
  const a = await run({
    find(root, re) {
      const s = String(re);
      if (s.indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      if (s.indexOf('持卡人姓名') >= 0) return [{ name: 'name' }];
      if (s.indexOf('保存') >= 0) return [{ name: 'save' }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => true,
    cancelWarn: () => false,
    cardInput(re) {
      const s = String(re);
      if (s.indexOf('持卡人姓名') >= 0) return { name: 'name' };
      if (s.indexOf('卡号') >= 0) return { name: 'cardno' };
      if (s.indexOf('有效期') >= 0) return { name: 'exp' };
      if (s.indexOf('安全码') >= 0) return { name: 'cvv' };
      return null;
    },
    opts: { actId: '123456', card: CARD },
  });
  ok('[12] 抛错说保存没成功', a.err && /保存没有成功/.test(a.err.message), a.err && a.err.message);
  ok('[12] 点了保存', a.w.clicks.indexOf('save') >= 0, fmt(a.w.clicks));
}

console.log('[13] 卡表单一直没出来 → 抛错');
{
  const a = await run({
    find(root, re) {
      const s = String(re);
      if (s.indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      if (s.indexOf('下一页') >= 0) return [{ name: 'next', getAttribute: () => null }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => true,
    cancelWarn: () => false,
    cardInput: () => null,
    opts: { actId: '123456', card: CARD },
  });
  ok('[13] 抛错说卡表单没出来', a.err && /卡表单一直没出来/.test(a.err.message), a.err && a.err.message);
  ok('[13] 至少点过一次「下一页」', a.w.clicks.filter((x) => x === 'next').length >= 1, fmt(a.w.clicks));
}

console.log('[14] 详情页进来的户，收尾时有欠款 → 不改默认卡');
{
  const a = await run({
    row: null,
    href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456',
    bodyText: () => '账户资产 123456 营业地点 中国香港',
    cardEntries: () => [{ tail: '9999', isDefault: true }],
    unpaid: () => null,
    biz: () => ({ ok: true }),
    find(root, re) {
      const s = String(re);
      if (s.indexOf('添加支付方式') >= 0) return [{ name: 'add-btn' }];
      if (s.indexOf('持卡人姓名') >= 0) return [{ name: 'name' }];
      if (s.indexOf('保存') >= 0) return [{ name: 'save' }];
      return [];
    },
    dialog: () => ({ innerText: '选择所在地和货币', querySelectorAll: () => [] }),
    setRegion: () => true,
    cancelWarn: () => false,
    cardInput: () => ({ name: 'cardno' }),
    opts: { actId: '123456', card: CARD },
  });
  /* 保存后弹窗还开着 → 抛错，收尾没走到。这条钉的是「不静默成功」。 */
  ok('[14] 没静默成功', !(a.r && a.r.ok), fmt(a.r && a.r.ok));
  check('[14] 没设默认卡', a.w.calls.setDefault, 0);
}

console.log('[15] 源码守护');
{
  const guards = [
    ['卡信息不全要抛错', /if \(!card\.number \|\| !card\.expiry \|\| !card\.cvv\) throw new Error\('卡信息不完整/],
    /* 这三条原来守的字符串在源文件里从来没有过（'这一页上找不到账户'、
       '避免用错地区提交'、'弹窗关了不等于加上了'），一直"通过"是因为压根没跑到，
       或者被前面的 ReferenceError 提前短路。改成盯现在真写着的措辞。 */
    ['找不到行且不在详情页要抛错（滚到底也找不到才抛）', /整张表滚到底也没找到这一户/],
    ['详情页打开后核对 actId', /绑到别的户上/],
    ['有未支付余额不加卡', /未支付余额，要先付清才能加卡\/设默认卡/],
    ['fixBusinessInfo 失败就跳过', /不拿原地区硬绑/],
    ['地区没设上就抛错', /地区 \/ 货币 \/ 时区核对失败[\s\S]{0,40}未提交/],
    ['要新建账户就跳过', /旧户会被关闭/],
    ['dryRun 不点保存', /if \(o\.dryRun\)/],
    ['发卡地拦截只关掉不改设置', /我没有改任何设置/],
    ['弹窗关了要回查尾号', /对账：这一户新增尾号/],
    ['收尾对账用同一读取范围', /前后必须用同一个读取范围/],
    ['有欠款不改默认卡', /有未支付余额，默认卡没改/],
  ];
  for (const [name, re] of guards) ok('[15] ' + name, re.test(SRC), String(re));
}

// 保存分支：页面动作改变可观测状态，结果来自真实 bindCard，不替它实现对账。
async function savedCase(cfg = {}) {
  let submitted = false;
  let dismissed = false;
  const row = {
    get textContent() { return '账户 123456 ' + this.paymentText; },
    get paymentText() { return submitted ? (cfg.payment || '无支付方式') : '无支付方式'; },
  };
  return run({
    row,
    href: cfg.details ? 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456'
      : 'https://business.facebook.com/billing_hub/accounts/list',
    bodyText: () => '账户资产 123456',
    dialog: () => submitted ? null : { innerText: '选择所在地和货币', querySelectorAll: () => [] },
    cardInput: () => submitted ? null : { name: 'input' },
    find(root, re) {
      if (cfg.details && root === row) return [];
      if (/添加支付方式/.test(re.source)) return [{ name: 'add' }];
      if (/保存/.test(re.source)) return [{ name: 'save' }];
      return [];
    },
    onClick: (el) => { if (el.name === 'save') submitted = true; },
    saveTip: () => submitted && !dismissed && cfg.receipt ? { text: cfg.receipt } : null,
    verifyPayDialog: () => submitted && !dismissed && cfg.verify ? { text: cfg.verify, node: {} } : null,
    dismissSave: () => { dismissed = true; },
    method: () => cfg.method || 'unbound',
    section: cfg.section === undefined ? {} : cfg.section,
    cardEntries: () => submitted && cfg.detailTail ? [{ tail: cfg.detailTail }] : [],
    cleanupList: cfg.cleanupList,
    cleanupThrows: cfg.cleanupThrows,
    opts: { actId: '123456', card: CARD },
  });
}

console.log('[16] 三态对账：回执不能代替目标户的目标卡');
{
  const a = await savedCase({ payment: 'Visa ·· 1111', method: 'bound' });
  check('[16] 新增目标卡明确 verified:true', a.r && a.r.verified, true);
  check('[16] present 不带 absent', !!(a.r && a.r.absent), false);
  check('[16] 成功统一退回列表一次', a.w.calls.ensureList, 1);

  const b = await savedCase({ receipt: '保存成功 Visa ·· 1111' });
  check('[16] 匹配回执但列表空，仍待核实', b.r && b.r.verified, false);
  check('[16] 回执与空状态冲突不宣称 absent', !!(b.r && b.r.absent), false);

  const c = await savedCase();
  check('[16] 持续明确空状态返回 absent:true', c.r && c.r.absent, true);
  check('[16] absent 仍是正常响应', c.r && c.r.ok, true);

  const d = await savedCase({ payment: 'Visa ·· 9999', method: 'bound', receipt: '保存成功 Visa ·· 9999' });
  check('[16] 他卡回执和他卡条目不算本次成功', d.r && d.r.verified, false);
  check('[16] 他卡也不等于明确没有目标卡', !!(d.r && d.r.absent), false);
  ok('[16] 他卡回执日志标出不匹配', (d.r && d.r.log || []).some(x => /尾号.*不匹配/.test(x)));

  const e = await savedCase({ method: 'unknown' });
  check('[16] unknown 不是 absent', !!(e.r && e.r.absent), false);
  check('[16] unknown 待核实', e.r && e.r.verified, false);

  const f = await savedCase({ receipt: '保存成功 Visa ·· 9999' });
  check('[16] 他卡回执不能抵消明确空状态', f.r && f.r.absent, true);

  const g = await savedCase({ details: true, method: 'bound', detailTail: '1111' });
  check('[16] 详情支付区块新增目标卡才成功', g.r && g.r.verified, true);
  check('[16] 详情确认后才设默认', g.w.calls.setDefault, 1);
  check('[16] 详情成功统一回列表', g.w.calls.ensureList, 1);

  const h = await savedCase({ details: true, section: null, method: 'bound', detailTail: '1111' });
  check('[16] 未识别支付区块不能借全页卡片报成功', h.r && h.r.verified, false);
  check('[16] 支付区块缺失不等于空', !!(h.r && h.r.absent), false);

  const i = await savedCase({ details: true });
  check('[16] 详情明确空状态也返回 absent', i.r && i.r.absent, true);
}

console.log('[17] 验证弹窗：只标阶段，保存结果仍靠页面');
for (const verify of ['验证支付方式 MasterCard ·· 1111', '验证MasterCard ····1111 验证步骤']) {
  const a = await savedCase({ verify });
  check('[17] 验证阶段标记透传', a.r && a.r.verifyPending, true);
  check('[17] 仅验证回执不当保存完成', a.r && a.r.verified, false);
  check('[17] 验证阶段与空状态冲突不判 absent', !!(a.r && a.r.absent), false);
  ok('[17] 日志说明提交后的验证阶段', (a.r && a.r.log || []).some(x => /已进入提交后的验证阶段/.test(x)));
}
{
  const a = await savedCase({ verify: '验证MasterCard ·· 1111', method: 'bound', payment: 'MasterCard ·· 1111' });
  check('[17] 验证待完成与保存成功可同时存在', a.r && a.r.verified, true);
  check('[17] 成功也保留验证标记', a.r && a.r.verifyPending, true);
}

console.log('[18] 所有终态统一收尾，保留原结果');
{
  const a = await run({ row: null, href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=123456',
    bodyText: () => '账户 123456', unpaid: () => true, opts: { actId: '123456', card: CARD } });
  check('[18] 详情页跳过仍回列表', a.w.calls.ensureList, 1);
  ok('[18] 详情页跳过后位置是列表', !/accounts\/details/.test(a.w.href));

  const b = await run({ row: null, href: 'https://business.facebook.com/billing_hub/accounts/details?asset_id=999999',
    opts: { actId: '123456', card: CARD } });
  check('[18] 异常仍回列表', b.w.calls.ensureList, 1);
  ok('[18] 保留原始身份错误', b.err && /看不到账户/.test(b.err.message));

  const c = await savedCase({ method: 'bound', payment: 'Visa ·· 1111', cleanupList: false });
  check('[18] 收尾失败保留已确认保存结果', c.r && c.r.verified, true);
  check('[18] 收尾失败显式标记', c.r && c.r.cleanupFailed, true);

  const d = await run({ row: null, cleanupThrows: true, opts: { actId: '123456', card: CARD } });
  ok('[18] 收尾异常不覆盖原始异常', d.err && /没找到这一户/.test(d.err.message));
  check('[18] 原异常携带收尾失败标记', d.err && d.err.cleanupFailed, true);

  const e = await run({ clearDialogs: () => { throw new Error('dialog cleanup exploded'); },
    opts: { actId: '123456', card: CARD } });
  check('[18] 关弹窗抛错也继续尝试返回列表', e.w.calls.ensureList, 1);
  ok('[18] 保留关弹窗的原始异常', e.err && /dialog cleanup exploded/.test(e.err.message));
}

console.log('');
if (fails.length) {
  console.log('✗ 绑卡编排 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  fails.forEach((f) => console.log('   - ' + f));
  process.exitCode = 1;
} else {
  console.log('✓ 绑卡编排全部通过（' + pass + ' 项）');
}
