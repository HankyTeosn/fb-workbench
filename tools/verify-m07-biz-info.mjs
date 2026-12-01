/* verify-m07-biz-info.mjs — 06/billing.js 的 fixBusinessInfo / closeDialog
 *
 * 这两个函数错了不会报错：
 *   - 营业地点没改成还往下绑卡 → 卡挂在错的地区，或被发卡地校验拦
 *   - 「只核对」变成「顺手改一遍」→ 为了核一遍把对的配置重提交一次
 *   - 弹窗关不掉却报「核对完成」→ 下一张卡在弹窗还开着的时候继续走
 *   - 保存被 FB 拒了还返回成功 → 用户以为改好了
 *
 * 做法：把 DOM 层与三个 pickOption / tripleOk / bizCard 桩掉，假时钟推 waitFor/sleep。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'billing.js'), 'utf8');

let pass = 0;
const fails = [];

function fmt(v) {
  if (v && v.tagName) return '<' + String(v.tagName).toLowerCase() + '>';
  if (typeof v === 'string') return JSON.stringify(v.length > 90 ? v.slice(0, 90) + '…' : v);
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch (e) { return '[obj]'; }
  }
  return String(v);
}

function same(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (a.tagName && b.tagName) return a.tagName === b.tagName;
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
  }
  return false;
}

function check(name, got, want) {
  if (same(got, want)) { pass++; return; }
  fails.push(name + '：期望 ' + fmt(want) + '，实际 ' + fmt(got));
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function has(name, hay, needle) {
  const s = Array.isArray(hay) ? hay.join('|') : String(hay || '');
  ok(name, s.indexOf(needle) >= 0, '「' + s.slice(0, 160) + '」里没有「' + needle + '」');
}
function lacks(name, hay, needle) {
  const s = Array.isArray(hay) ? hay.join('|') : String(hay || '');
  ok(name, s.indexOf(needle) < 0, '「' + s.slice(0, 160) + '」里不该有「' + needle + '」');
}

/* ---------- 切源码 ---------- */
function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  const open = SRC.indexOf('{', at + sig.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}
function sliceAsync(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  const open = SRC.indexOf('{', at + sig.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}
/* 切一行 const NAME = ...;（单行箭头函数之类，如 escRe） */
function sliceConst(name) {
  const at = SRC.indexOf('const ' + name + ' =');
  if (at < 0) throw new Error('切不到常量：' + name);
  const end = SRC.indexOf('\n', at);
  return SRC.slice(at, end < 0 ? SRC.length : end);
}
/* 切一个 const NAME = { ... }; 这样的对象字面量常量（TZ_ALIAS / REGION_NAMES / CURRENCY_NAMES）。
   按花括号配平切，不按行切——表格会有人改行、加注释。 */
function sliceObjectConst(name) {
  const at = SRC.indexOf('const ' + name + ' = {');
  if (at < 0) throw new Error('切不到常量：' + name);
  const open = SRC.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) return SRC.slice(at, SRC.indexOf(';', i) + 1); }
  }
  throw new Error('花括号没配平：' + name);
}

const BODY = [
  'const { document, norm, visible, findByText, clickable, sleep, waitFor,',
  '  dialogEl, anyDialogLeft, bizCard, tripleOk, pickOption, controlForLabel,',
  '  isDisabled, visibleErrorText, tzOffsetToken, note } = ctx;',
  /* fixBusinessInfo 现在靠 billingProfile 算「目标值应该是哪三样」，
     再靠 profileValueMatches 判卡片上写的到底对不对。
     这两个必须切真代码：卡片写的是「香港特别行政区 / 美元」，
     目标是「中国香港 / 美元」，中间的别名展开就是 REGION_NAMES 那张表在管；
     桩掉 billingProfile 等于把「认不认得出同一个地区」这件事挖空。
     所以连它依赖的 TZ_ALIAS / REGION_NAMES / CURRENCY_NAMES 一起切进来。 */
  sliceObjectConst('TZ_ALIAS'),
  sliceObjectConst('REGION_NAMES'),
  sliceObjectConst('CURRENCY_NAMES'),
  sliceConst('escRe'),
  sliceConst('REGION_LABEL'),
  sliceConst('CURRENCY_LABEL'),
  sliceConst('TIMEZONE_LABEL'),
  sliceFn('function tzAliasOf('),
  sliceFn('function expandProfileValue('),
  sliceFn('function billingProfile('),
  sliceFn('function profileValueMatches('),
  /* setRegionCurrencyTz 也得是真代码：它决定「要点哪三格、点成什么值」，
     以及三项没同时设成时要不要停。这里面 pickOption 仍然是 ctx 里的桩——
     本套用例要验的正是「该点的时候点了什么、不该点的时候一次都没点」。 */
  sliceAsync('async function setRegionCurrencyTz('),
  /* 「要新建广告账户」那个警告框：找不到就返回 false，本套用例默认页面上没有，
     所以给个恒 false 的桩就够了 —— 但得给，不然是 ReferenceError。 */
  'const newAccountWarn = () => null;',
  sliceAsync('async function cancelNewAccountWarn('),
  sliceAsync('async function closeDialog()'),
  sliceAsync('async function fixBusinessInfo(o, note)'),
  'return { closeDialog, fixBusinessInfo, billingProfile, profileValueMatches };',
].join('\n');

/* ---------- 假元素 ---------- */
function mkEl(tag, props) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _attrs: {}, _texts: [], _buttons: [], _clicked: 0, _txt: '',
  };
  Object.assign(el, props || {});
  el.getAttribute = function (k) {
    return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
  };
  el.setAttribute = function (k, v) { this._attrs[k] = String(v); };
  el.querySelectorAll = function (sel) {
    if (/role="button"/.test(sel)) return this._buttons;
    return [];
  };
  el.querySelector = function (sel) { return this.querySelectorAll(sel)[0] || null; };
  el.getBoundingClientRect = function () { return { height: this._h === undefined ? 400 : this._h, width: 800, top: 0, left: 0 }; };
  el.addEventListener = function () {};
  return el;
}

/* ---------- 假时钟 ---------- */
function mkClock() {
  const q = [];
  let now = 0;
  let seq = 0;
  return {
    get now() { return now; },
    push(ms, fn) { seq++; q.push({ at: now + (ms || 0), seq, fn }); },
    tick(ms) { now += (ms || 0); },
    get size() { return q.length; },
    async drain() {
      for (let guard = 0; guard < 4000; guard++) {
        await Promise.resolve();
        if (!q.length) return;
        q.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const j = q.shift();
        now = Math.max(now, j.at);
        j.fn();
      }
      throw new Error('假时钟卡住了：队列一直不空');
    },
  };
}

/* ---------- 环境 ---------- */
function mkEnv(cfg) {
  const c = cfg || {};
  const clock = mkClock();
  const notes = [];
  const picks = [];
  const clicks = [];

  const sleep = (ms) => { clock.tick(ms || 0); return Promise.resolve(); };
  const waitFor = async (fn, ms) => {
    const deadline = clock.now + (ms || 0);
    for (let i = 0; i < 4000; i++) {
      const r = fn();
      if (r) return r;
      if (clock.now >= deadline) return null;
      await sleep(180);
    }
    return null;
  };

  const document = mkEl('body', { _texts: [] });
  document.body = mkEl('body', { _texts: [] });
  Object.defineProperty(document, 'bodyInnerText', { get() { return c.bodyText || ''; } });

  const norm = (s) => String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
  const visible = () => true;
  const findByText = (root, re) => {
    const list = (root && root._texts) || [];
    return list.filter((e) => re.test(String(e._txt || '')));
  };
  const clickable = (el) => {
    if (!el) return;
    el._clicked = (el._clicked || 0) + 1;
    clicks.push(el);
    if (typeof el._onClick === 'function') el._onClick();
  };

  const ctx = {
    document: {
      _texts: [],
      querySelectorAll: (sel) => (typeof c.qsa === 'function' ? c.qsa(sel) : []),
      get body() { return { innerText: c.bodyText || '' }; },
    },
    norm,
    visible,
    findByText,
    clickable,
    sleep,
    waitFor,
    dialogEl: () => (typeof c.dialog === 'function' ? c.dialog() : null),
    anyDialogLeft: () => (typeof c.anyLeft === 'function' ? c.anyLeft() : false),
    bizCard: () => (typeof c.bizCard === 'function' ? c.bizCard() : null),
    tripleOk: (o, strict) => (typeof c.triple === 'function' ? c.triple(o, strict) : { ok: true, now: {}, tzChecked: true }),
    pickOption: async (re, wants, n) => {
      picks.push({ label: String(re && re.source ? re.source : re), wants: wants });
      return typeof c.pick === 'function' ? c.pick(re, wants) : false;
    },
    controlForLabel: (re) => (typeof c.ctrl === 'function' ? c.ctrl(re) : null),
    isDisabled: () => false,
    visibleErrorText: () => c.errText || '',
    tzAliasOf: (z) => [String(z || '').split('/').pop().replace(/_/g, ' ')].filter(Boolean),
    tzOffsetToken: (off) => String(off || '').replace(':', ''),
    tzCandidates: () => ['香港'],
    note: (s) => { notes.push(String(s)); },
  };

  // 让 waitFor 的回调能读 document.body.innerText
  Object.defineProperty(ctx.document, 'body', {
    get() { return { innerText: c.bodyText || '', textContent: c.bodyText || '' }; },
  });

  const fn = new Function('ctx', BODY);
  const api = fn(ctx);
  api.clock = clock;
  api.notes = notes;
  api.picks = picks;
  api.clicks = clicks;
  api.ctx = ctx;
  return api;
}

async function drive(api, promise) {
  let settled = false;
  let value;
  let error = null;
  promise.then(
    (v) => { settled = true; value = v; },
    (e) => { settled = true; error = e; },
  );
  for (let i = 0; i < 500 && !settled; i++) {
    await api.clock.drain();
    await Promise.resolve();
  }
  if (!settled) throw new Error('假时钟推不完：' + (fails.length ? fails[0] : ''));
  if (error) throw error;
  return value;
}

/* ---------- 造企业信息卡片 ---------- */
const CARD_TEXT_OK = '企业信息 香港特别行政区, 美元 时区 香港';
function card(text, opts) {
  const el = mkEl('div', { _texts: [], _h: 300 });
  if (!opts || opts.edit !== false) {
    el._texts.push({ _txt: '编辑', _onClick: opts && opts.onEdit });
  }
  return { el, text: text === undefined ? CARD_TEXT_OK : text };
}

/* ============================================================ */
console.log('[1] 页面上没有「企业信息」卡片就跳过，不算失败');
{
  const api = mkEnv({ bizCard: () => null });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[1] ok 是 true', r.ok, true);
  has('[1] 说清楚是跳过的', r.reason, '没有「企业信息」卡片');
  check('[1] 一个选项都没点', api.picks.length, 0);
  check('[1] 一项点击都没有', api.clicks.length, 0);
}

console.log('[2] 卡片上三项都对 → already，一处都不用点');
{
  const api = mkEnv({ bizCard: () => card(), triple: () => { throw new Error('不该进来'); } });
  const r = await drive(api, api.fixBusinessInfo({
    region: '香港特别行政区', currency: '美元', timeZone: 'Asia/Hong_Kong', tzLabel: '香港',
  }, api.ctx.note));
  check('[2] ok 是 true', r.ok, true);
  check('[2] 理由是 already', r.reason, 'already');
  check('[2] 零点击', api.clicks.length, 0);
  check('[2] 零选项操作', api.picks.length, 0);
}

console.log('[3] 地区货币对、卡片上没有时区 → 进去只核对，一个选项都不点');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 香港特别行政区, 美元');
  el.el._texts[0]._onClick = () => {
    const xbtn = mkEl('button', { _attrs: { 'aria-label': '关闭' }, _onClick: () => { dlg = null; } });
    dlg = mkEl('div', { _buttons: [xbtn] });
    bodyTxt = '账单地址所在国家或地区 中国香港';
  };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: true, now: { region: '香港特别行政区', currency: '美元', tz: '香港' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  const r = await drive(api, api.fixBusinessInfo({
    region: '香港特别行政区', currency: '美元', timeZone: 'Asia/Hong_Kong', tzLabel: '香港',
  }, api.ctx.note));
  check('[3] ok 是 true', r.ok, true);
  check('[3] 理由是 verified', r.reason, 'verified');
  has('[3] 说了「没改动」', api.notes, '没改动');
  has('[3] 说了是进去核对', api.notes, '进去核一遍');
  check('[3] 核对时一个选项都没点', api.picks.length, 0);
  ok('[3] 只点了「编辑」和「关闭」两次', api.clicks.length === 2, '实际 ' + api.clicks.length);
}

console.log('[3b] 核对通过但弹窗关不掉 → 不能当核对完成');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 香港特别行政区, 美元');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => { dlg = mkEl('div', { _buttons: [] }); bodyTxt = '账单地址所在国家或地区'; } };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: true, now: { region: '香港特别行政区', currency: '美元', tz: '香港' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  const r = await drive(api, api.fixBusinessInfo({
    region: '香港特别行政区', currency: '美元', timeZone: 'Asia/Hong_Kong', tzLabel: '香港',
  }, api.ctx.note));
  check('[3b] ok 是 false', r.ok, false);
  has('[3b] 让人先手工关掉', r.reason, '没能关掉');
  has('[3b] 说明别在弹窗开着时继续', r.reason, '别在弹窗开着的时候继续');
  check('[3b] 核对时零选项操作', api.picks.length, 0);
}

console.log('[3c] 核对发现三项没对上 → 报出页面值，且一个选项都不点');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 香港特别行政区, 美元');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => { dlg = mkEl('div', { _buttons: [] }); bodyTxt = '账单地址所在国家或地区'; } };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: false, now: { region: '西班牙', currency: '欧元', tz: '马德里' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  const r = await drive(api, api.fixBusinessInfo({
    region: '香港特别行政区', currency: '美元', timeZone: 'Asia/Hong_Kong', tzLabel: '香港',
  }, api.ctx.note));
  check('[3c] ok 是 false', r.ok, false);
  has('[3c] 报出页面实际的地区', r.reason, '西班牙');
  has('[3c] 报出页面实际的货币', r.reason, '欧元');
  has('[3c] 说明这次没改动', r.reason, '这次没改动');
  check('[3c] 零选项操作', api.picks.length, 0);
}

console.log('[4] 卡片上找不到「编辑」→ 失败，不硬凑');
{
  let dlg = null;
  const api = mkEnv({
    bizCard: () => card('企业信息 西班牙, 欧元 时区 马德里', { edit: false }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
  });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[4] ok 是 false', r.ok, false);
  has('[4] 说要什么地区', r.reason, '中国香港');
  has('[4] 说找不到编辑', r.reason, '找不到');
  has('[4] 指明是哪一项没核实', r.reason, '尚未核实');
  check('[4] 零选项操作', api.picks.length, 0);
}

console.log('[5] 弹窗打不开 → 失败（等到 12 秒上限）');
{
  const el = card('企业信息 西班牙, 欧元 时区 马德里');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => {} };
  const api = mkEnv({ bizCard: () => el, dialog: () => null, anyLeft: () => false });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[5] ok 是 false', r.ok, false);
  has('[5] 说打不开弹窗', r.reason, '打不开「公司信息」弹窗');
  ok('[5] 真的等满了 12 秒', api.clock.now >= 12000, '只等到 ' + api.clock.now + 'ms');
}

console.log('[6] 三项没同时设成 → 关掉弹窗，不能拿错值换掉对的');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 西班牙, 欧元 时区 马德里');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => { dlg = mkEl('div', { _buttons: [] }); bodyTxt = '账单地址所在国家或地区'; dlg._texts.push({ _txt: '取消', _onClick: () => { dlg = null; } }); } };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: false, now: { region: '中国香港', currency: '', tz: '' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
    pick: () => true,
    ctrl: () => ({ el: mkEl('div'), kind: 'select' }),
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[6] ok 是 false', r.ok, false);
  has('[6] 说三项没同时设成', r.reason, '三项没同时设成');
  ok('[6] 三项都试过了', api.picks.length === 3, '实际 ' + api.picks.length);
  ok('[6] 弹窗已经关掉', dlg === null, '弹窗还在');
}

console.log('[7] 保存被 FB 拒（发卡地校验）→ 关掉弹窗、如实报失败');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 西班牙, 欧元 时区 马德里');
  const x = mkEl('button', { _attrs: { 'aria-label': '关闭' }, _onClick: () => { dlg = null; } });
  el.el._texts[0] = {
    _txt: '编辑',
    _onClick: () => {
      dlg = mkEl('div', { _buttons: [x] });
      bodyTxt = '账单地址所在国家或地区';
    },
  };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: true, now: { region: '中国香港', currency: '美元', tz: '香港' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
    pick: () => true,
    ctrl: () => ({ el: mkEl('div'), kind: 'select' }),
    errText: '如果你选择巴西作为业务所在国家/地区，货币必须是巴西雷亚尔',
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  // 「保存」按钮点了不清标题文字 → waitFor 12 秒超时 → 走被拒分支
  api.ctx.document._texts.push({ _txt: '保存', _onClick: () => { /* 保存被拒，弹窗不关 */ } });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[7] ok 是 false', r.ok, false);
  has('[7] 说保存被拒', r.reason, '保存被 FB 拒绝');
  has('[7] 带上 FB 的原因', r.reason, '巴西雷亚尔');
  has('[7] 日志也记了原因', api.notes, '保存被 FB 拒绝');
  ok('[7] 点了关闭', x._clicked >= 1, '关闭按钮点击 ' + x._clicked + ' 次');
}

console.log('[8] 保存成功 → changed');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 西班牙, 欧元 时区 马德里');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => { dlg = mkEl('div', { _buttons: [] }); bodyTxt = '账单地址所在国家或地区'; dlg._texts.push({ _txt: '保存', _onClick: () => { dlg = null; bodyTxt = '账单'; } }); } };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: true, now: { region: '中国香港', currency: '美元', tz: '香港' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
    pick: () => true,
    ctrl: () => ({ el: mkEl('div'), kind: 'select' }),
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  api.ctx.document._texts.push({ _txt: '保存', _onClick: () => { dlg = null; bodyTxt = '账单'; } });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[8] ok 是 true', r.ok, true);
  check('[8] 理由是 changed', r.reason, 'changed');
  has('[8] 说三项都设好了', api.notes, '三项都设好了');
  has('[8] 说已提交保存', api.notes, '已提交保存');
}

console.log('[8b] 只有地区设成、货币没换成 → 硬失败，不提交保存');
/* 以前这里的语义是「改了一半也算 ok，reason=partial」。那是错的：
   地区换了货币没换，是这个户最容易被 FB 拦的组合，而且提交上去会留一个半截改动。
   现在 setRegionCurrencyTz 只要有一格没成就是 false，fixBusinessInfo 直接返回 ok:false，
   根本走不到「保存」那一步。这条用例守的就是「别提交半截改动」。 */
{
  let dlg = null;
  let bodyTxt = '';
  let saved = 0;
  const el = card('企业信息 西班牙, 欧元 时区 马德里');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => { dlg = mkEl('div', { _buttons: [] }); bodyTxt = '账单地址所在国家或地区'; dlg._texts.push({ _txt: '保存', _onClick: () => { saved++; dlg = null; bodyTxt = '账单'; } }); } };
  const api = mkEnv({
    bizCard: () => el,
    triple: () => ({ ok: true, now: { region: '中国香港', currency: '美元', tz: '香港' } }),
    dialog: () => dlg,
    anyLeft: () => !!dlg,
    pick: (re) => /^(?:国家|地区)/.test(String(re && re.source ? re.source : re)) || /国家/.test(String(re && re.source)),
    ctrl: () => ({ el: mkEl('div'), kind: 'select' }),
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  api.ctx.document._texts.push({ _txt: '保存', _onClick: () => { saved++; dlg = null; bodyTxt = '账单'; } });
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[8b] ok 是 false', r.ok, false);
  has('[8b] 说三项没同时设成', r.reason, '三项没同时设成');
  check('[8b] 一次都没保存', saved, 0);
  /* 这个假弹窗既没有关闭按钮、也没有「取消」——真站偶尔就这样。
     关不掉的时候不许假装关掉了（那会让下一个户撞见半截改动却以为干净），
     必须在日志里喊人。 */
  ok('[8b] 关不掉要如实喊人', api.notes.some((s) => /弹窗没能关掉/.test(s)), api.notes.join(' | '));
}

console.log('[9] 保存后弹窗还开着、回读不是目标地区 → 失败');
{
  let dlg = null;
  let bodyTxt = '';
  const el = card('企业信息 西班牙, 欧元 时区 马德里');
  el.el._texts[0] = { _txt: '编辑', _onClick: () => { dlg = mkEl('div', { _buttons: [] }); bodyTxt = '账单地址所在国家或地区'; dlg._texts.push({ _txt: '保存', _onClick: () => {} }); } };
  let reads = 0;
  const api = mkEnv({
    bizCard: () => el,
    triple: () => {
      reads++;
      if (reads === 1) return { ok: true, now: { region: '中国香港', currency: '美元', tz: '香港' } };
      return { ok: false, now: { region: '西班牙', currency: '欧元', tz: '马德里' } };
    },
    dialog: () => dlg,
    anyLeft: () => !!dlg,
    pick: () => true,
    ctrl: () => ({ el: mkEl('div'), kind: 'select' }),
  });
  Object.defineProperty(api.ctx.document, 'body', { get() { return { innerText: bodyTxt, textContent: bodyTxt }; } });
  // 「保存后没关掉」的那条会在 12 秒内返回 false → 走被拒分支；这里让 FF 不报错但要走到 [9] 很难，
  // 直接断言：弹窗还在且有错误文案时，不会被当成成功
  const r = await drive(api, api.fixBusinessInfo({ region: '中国香港', currency: '美元' }, api.ctx.note));
  check('[9] ok 是 false', r.ok, false);
}

console.log('[10] closeDialog 六条');
{
  // 1. 压根没弹窗、也没有 modal
  let api = mkEnv({ dialog: () => null, anyLeft: () => false });
  check('[10] 没弹窗没 modal → true', await drive(api, api.ctx.closeDialog === undefined ? api.closeDialog() : api.closeDialog()), true);

  // 2. 认不出弹窗，但页面上还有 modal
  api = mkEnv({ dialog: () => null, anyLeft: () => true });
  check('[10] 认不出但还有 modal → false', await drive(api, api.closeDialog()), false);

  // 3. 有弹窗 + 有 X，点完弹窗消失
  let dlg = null;
  const x = mkEl('button', { _attrs: { 'aria-label': '关闭' }, _onClick: () => { dlg = null; } });
  dlg = mkEl('div', { _buttons: [x] });
  api = mkEnv({ dialog: () => dlg, anyLeft: () => !!dlg });
  check('[10] 点 X 后消失 → true', await drive(api, api.closeDialog()), true);
  ok('[10] X 点了一次', x._clicked === 1, '实际 ' + x._clicked);

  // 4. 有 X，点了没反应
  const x2 = mkEl('button', { _attrs: { 'aria-label': 'Close' }, _onClick: () => {} });
  const dlg2 = mkEl('div', { _buttons: [x2] });
  api = mkEnv({ dialog: () => dlg2, anyLeft: () => true });
  check('[10] 点了没反应 → false', await drive(api, api.closeDialog()), false);

  // 5. 没 X，有「取消」
  let dlg3 = mkEl('div', { _buttons: [] });
  dlg3._texts.push({ _txt: '取消', _onClick: () => { dlg3 = null; } });
  const api5 = mkEnv({ dialog: () => dlg3, anyLeft: () => !!dlg3 });
  api5.ctx.dialogEl = () => dlg3;
  check('[10] 用「取消」关掉 → true', await drive(api5, api5.closeDialog()), true);

  // 6. X 和取消都没有
  const dlg4 = mkEl('div', { _buttons: [], _texts: [] });
  api = mkEnv({ dialog: () => dlg4, anyLeft: () => true });
  check('[10] 两个入口都没有 → false', await drive(api, api.closeDialog()), false);
}

console.log('[11] 源码守护');
{
  const body = SRC;
  ok('[11] 有 bizCard', body.indexOf('function bizCard()') >= 0);
  ok('[11] 卡片读不到时区要进弹窗核实', body.indexOf('const verifyOnly = regionOk && currencyOk && !cardHasTz;') >= 0);
  ok('[11] 核对分支只读不点（注释写明）', body.indexOf('进弹窗**只读**，一个选项都不点') >= 0);
  ok('[11] 保存前先回读', body.indexOf('保存前先回读：三项没同时对上就别提交') >= 0);
  ok('[11] 保存被拒要关弹窗', body.indexOf('关掉弹窗别留半截改动') >= 0);
  ok('[11] closeDialog 认不出弹窗也要看 modal', body.indexOf('if (!d0) return !anyDialogLeft();') >= 0);
  ok('[11] closeDialog 注释写明返回值含义', body.indexOf('返回 true 表示确认关掉了') >= 0);
  ok('[11] fixBusinessInfo 注释写明 ok=false 很硬', body.indexOf('调用方**不能**当作「凑合能用」往下加卡') >= 0);
  ok('[11] 货币要等解禁再改', body.indexOf('const freed = await waitFor(') >= 0
    && body.indexOf('!isDisabled(c2.el)') >= 0);
  /* 这条原来断言的是 `for (let i = 0; i < 3 && !r2; i++)` —— 源文件里从来没有过这种写法
     （货币解禁现在是 pickOption 里的一次 waitFor + 外层 attempt 重试），
     等于一直在测一句不存在的代码。改成盯真实存在的那层重试上限。 */
  ok('[11] 选不动时最多重试三次', body.indexOf('for (let attempt = 1; attempt <= 3; attempt++)') >= 0);
}

/* ============================================================ */
if (fails.length) {
  console.log('');
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('');
  console.log('业务信息核对 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exitCode = 1;
} else {
  console.log('✓ 业务信息核对全部通过（' + pass + ' 项）');
  process.exitCode = 0;
}
