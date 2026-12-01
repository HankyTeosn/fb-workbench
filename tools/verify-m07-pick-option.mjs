/*
  06/billing.js 的 pickOption（点开下拉 → 按文字找 → 选中 → 回读确认）
  与 setRegionCurrencyTz（国家 / 货币 / 时区三项设完再回读）

  这两块错了不报错：pickOption 找不到就返回 false，调用方写日志继续，
  于是得到一个看起来设好、实际是页面默认的户 —— 整个户的花费按错币种结算。
  setRegionCurrencyTz 则是三项没同时对上还算成功，等于拿错地区提交一次。

  做法：pickOption / matchOption / readControl / billingProfile 真跑（它们是核心），
  只桩 DOM 层与 tripleOk 这种「读页面」的边界；假时钟推 waitFor / sleep，整段跑完不用等。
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
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/* 按花括号配平切一个函数（跳过字符串与正则里的括号） */
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  const i = SRC.indexOf('{', at + signature.length - 1);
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
      if (c === '/') inRe = false;
      continue;
    }
    if (c === '/' && (prev === '(' || prev === ',' || prev === '=' || prev === ':' || prev === '&' || prev === '|' || prev === '!' || prev === '[' || prev === '{' || prev === ';' || prev === undefined)) { inRe = true; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, j + 1); }
  }
  throw new Error('括号没配平：' + signature);
}

/* 切一整条 const 声明到行尾（正则 / 箭头函数用） */
function sliceLine(name) {
  const at = SRC.indexOf('const ' + name + ' =');
  if (at < 0) throw new Error('切不到：const ' + name);
  const end = SRC.indexOf('\n', at);
  return SRC.slice(at, end < 0 ? SRC.length : end).trim();
}

/* 切 const NAME = { ... }; 这种多行对象（别名表） */
function sliceObjectConst(name) {
  const at = SRC.indexOf('const ' + name + ' = {');
  if (at < 0) throw new Error('切不到：const ' + name);
  let depth = 0;
  let inStr = null;
  for (let j = SRC.indexOf('{', at); j < SRC.length; j++) {
    const c = SRC[j];
    if (inStr) {
      if (c === '\\') { j++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, j + 1) + ';'; }
  }
  throw new Error('括号没配平：' + name);
}

/* 常量与别名表从源码切，不手抄：手抄副本会与源码脱节，
   源码改了别名表而测试还在测老表，就是「测试绿着、线上错着」。 */
const CONSTS = [
  sliceLine('norm'),
  sliceLine('escRe'),
  sliceLine('TZ_HINT_RE'),
  sliceLine('REGION_LABEL'),
  sliceLine('CURRENCY_LABEL'),
  sliceLine('TIMEZONE_LABEL'),
  sliceObjectConst('TZ_ALIAS'),
  sliceObjectConst('REGION_NAMES'),
  sliceObjectConst('CURRENCY_NAMES'),
].join('\n');

const FNS = [
  sliceFn('function tzAliasOf('),
  sliceFn('function expandProfileValue('),
  sliceFn('function billingProfile('),
  sliceFn('function profileValueMatches('),
  sliceFn('function matchOption('),
  sliceFn('function readControl('),
  sliceFn('async function pickOption('),
  sliceFn('async function setRegionCurrencyTz('),
].join('\n');

/* 只留 DOM 层与「读页面」的边界在 ctx 里；norm 是真代码，别放进来（会重复声明） */
const NAMES = [
  'controlForLabel', 'closePopups', 'optionNodes', 'listboxOf',
  'setInput', 'clickable', 'visible', 'isDisabled', 'waitFor', 'sleep',
  'document', 'Event', 'KeyboardEvent', 'tripleOk',
];

const BODY = [
  CONSTS,
  'const {' + NAMES.join(', ') + '} = ctx;',
  FNS,
  'return { pickOption, matchOption, readControl, billingProfile, setRegionCurrencyTz };',
].join('\n');

function makeClock() {
  let now = 0;
  return {
    get now() { return now; },
    tick(ms) { now += ms || 0; },
  };
}

/* ---------------- 造一个可控的「世界」 ---------------- */
function boot(cfg) {
  const c = cfg || {};
  const clock = makeClock();
  const w = {
    clock,
    clicks: [],
    fills: [],
    notes: [],
    ctrl: c.ctrl || (() => null),
    disabled: c.disabled || (() => false),
    opts: c.opts || (() => []),
    lb: c.lb || (() => null),
    triple: c.triple || (() => ({ ok: true, now: {} })),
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

  const ctx = {
    controlForLabel: (re) => w.ctrl(re),
    closePopups: async () => {},
    optionNodes: () => w.opts(),
    listboxOf: () => w.lb(),
    setInput: (el, v) => { w.fills.push([(el && el.name) || String(el), v]); },
    clickable: (el) => { w.clicks.push((el && el.name) || String(el)); },
    visible: () => true,
    isDisabled: () => w.disabled(),
    waitFor, sleep,
    document: { querySelectorAll: () => [] },
    Event: class Ev { constructor(t) { this.type = t; } },
    KeyboardEvent: class KE { constructor(t, o) { this.type = t; this.key = (o || {}).key; } },
    tripleOk: () => w.triple(),
  };

  const api = new Function('ctx', BODY)(ctx);
  w.api = api;
  w.note = (s) => w.notes.push(s);
  return w;
}

/* 原生 <select> */
function mkSelect(name, optTexts, selectedIdx) {
  const options = optTexts.map((t, i) => ({
    textContent: t,
    value: 'v' + i,
    disabled: false,
    closest: () => null,
  }));
  const el = {
    name,
    options,
    selectedIndex: selectedIdx,
    dispatches: [],
    get textContent() { return optTexts.join(''); },
    get value() { return (options[this.selectedIndex] || {}).value; },
    set value(v) {
      const i = options.findIndex((o) => o.value === v);
      if (i >= 0) this.selectedIndex = i;
    },
    dispatchEvent(ev) { this.dispatches.push(ev.type); },
    closest: () => null,
  };
  return { kind: 'select', el };
}

/* 自绘下拉 */
function mkDiv(name, text) {
  const el = {
    name,
    textContent: text,
    dispatches: [],
    focus() {},
    dispatchEvent(ev) { this.dispatches.push(ev.type); },
    closest: () => null,
  };
  return { kind: 'div', el };
}

/* 自绘下拉 + 「点了选项才会改文字」——真站就是这样，回读才有意义 */
function mkLiveDiv(name, from, to) {
  const ctrl = mkDiv(name, from);
  let shown = from;
  Object.defineProperty(ctrl.el, 'textContent', {
    get() { return shown; },
    set(v) { shown = v; },
  });
  ctrl.settle = () => { shown = to; };
  return ctrl;
}

console.log('[1] 没找到控件 → 说清是哪一项、目标是什么');
{
  const w = boot({ ctrl: () => null });
  const r = await w.api.pickOption(/国家/, ['中国香港'], w.note, '地区');
  check('[1] 返回 false', r, false);
  ok('[1] 说清下拉名与目标值', /找不到「地区」下拉，目标是「中国香港」/.test(w.notes[0] || ''), w.notes[0]);
}

console.log('[2] 控件一直是灰的 → 不动这一项');
{
  const ctrl = mkDiv('货币', '巴西雷亚尔');
  const w = boot({ ctrl: () => ctrl, disabled: () => true });
  const r = await w.api.pickOption(/^货币$/, ['美元'], w.note, '货币');
  check('[2] 返回 false', r, false);
  ok('[2] 说清是灰的、选不了', /一直是灰的，无法选 美元/.test(w.notes[0] || ''), w.notes[0]);
  check('[2] 一次都没点', w.clicks.length, 0);
}

console.log('[2b] 置灰后解禁 → 继续改');
{
  const ctrl = mkSelect('货币', ['巴西雷亚尔', '美元'], 0);
  let n = 0;
  const w = boot({ ctrl: () => ctrl, disabled: () => (n++ < 2) });
  const r = await w.api.pickOption(/^货币$/, ['美元'], w.note, '货币');
  check('[2b] 解禁之后改成功', r, true);
  check('[2b] selectedIndex 指到美元', ctrl.el.selectedIndex, 1);
}

console.log('[3] 当前值就是要的值 → 直接算成功、零点击');
{
  const ctrl = mkSelect('国家', ['美国', '中国香港', '英国'], 1);
  const w = boot({ ctrl: () => ctrl });
  const r = await w.api.pickOption(/国家/, ['中国香港'], w.note, '地区');
  check('[3] 返回 true', r, true);
  ok('[3] 说本来就是', /本来就是 中国香港，不用改/.test(w.notes[0] || ''), w.notes[0]);
  check('[3] 零点击', w.clicks.length, 0);
}

console.log('[3b] 原生 select 不能读整串 textContent（列表里有「美元」不等于选中美元）');
{
  const ctrl = mkSelect('货币', ['请选择', '美元', '欧元'], 0);
  const w = boot({ ctrl: () => ctrl });
  const r = await w.api.pickOption(/^货币$/, ['美元'], w.note, '货币');
  check('[3b] 没被当成「已经是美元」', /本来就是/.test(w.notes.join('|')), false);
  check('[3b] 真的选了', r, true);
  check('[3b] selectedIndex 指到美元那一项', ctrl.el.selectedIndex, 1);
}

console.log('[4] 原生 select 里没有这一项 → 说清楚');
{
  const ctrl = mkSelect('国家', ['美国', '英国'], 0);
  const w = boot({ ctrl: () => ctrl });
  const r = await w.api.pickOption(/国家/, ['中国香港'], w.note, '地区');
  check('[4] 返回 false', r, false);
  ok('[4] 提示里没有这项', /里没有 中国香港/.test(w.notes[0] || ''), w.notes[0]);
  check('[4] 零点击', w.clicks.length, 0);
}

console.log('[5] 原生 select 选成功 → 换 value 并派发 input + change');
{
  const ctrl = mkSelect('国家', ['美国', '中国香港'], 0);
  const w = boot({ ctrl: () => ctrl });
  const r = await w.api.pickOption(/国家/, ['中国香港'], w.note, '地区');
  check('[5] 返回 true', r, true);
  check('[5] selectedIndex', ctrl.el.selectedIndex, 1);
  check('[5] 派发了 input 与 change', ctrl.el.dispatches.join(','), 'input,change');
  ok('[5] 日志写清选了什么', /已选「地区」= 中国香港/.test(w.notes[0] || ''), w.notes[0]);
}

console.log('[6] 自绘下拉：点开后按文字找到、选完回读确认');
{
  const ctrl = mkLiveDiv('国家', '美国', '中国香港');
  const hit = { name: 'opt-香港', textContent: '中国香港' };
  let opened = false;
  const w = boot({
    ctrl: () => ctrl,
    opts: () => (opened ? [hit, { textContent: '英国' }] : []),
  });
  w.clicks.push = function (x) {
    Array.prototype.push.call(this, x);
    if (x === '国家') opened = true;
    if (String(x).indexOf('opt-') === 0) ctrl.settle();
  };
  const r = await w.api.pickOption(/国家/, ['中国香港'], w.note, '地区');
  check('[6] 返回 true', r, true);
  ok('[6] 点了选项', w.clicks.indexOf('opt-香港') >= 0, fmt(w.clicks));
  ok('[6] 日志写清选了什么', /已选「地区」= 中国香港/.test(w.notes.join('|')), w.notes.join('|'));
}

console.log('[7] 点了但控件没变 → 第三次明确告诉用户');
{
  const ctrl = mkDiv('国家', '美国');
  const hit = { name: 'opt-香港', textContent: '中国香港' };
  const w = boot({ ctrl: () => ctrl, opts: () => [hit] });
  const r = await w.api.pickOption(/国家/, ['中国香港'], w.note, '地区');
  check('[7] 返回 false', r, false);
  ok('[7] 明说点过但没换成', /点过但没换成/.test(w.notes.join('|')), w.notes.join('|'));
  check('[7] 试了三次', w.clicks.filter((x) => x === 'opt-香港').length, 3);
}

console.log('[8] 同一偏移下有多个城市 → 顺着 timeZone 的城市名选对，不选隔壁');
{
  const ctrl = mkLiveDiv('时区', 'GMT+03:00', 'GMT+05:00 · 卡拉奇');
  const karachi = { name: 'opt-karachi', textContent: 'GMT+05:00 · 卡拉奇' };
  const tashkent = { name: 'opt-tashkent', textContent: 'GMT+05:00 · 塔什干' };
  const w = boot({ ctrl: () => ctrl, opts: () => [tashkent, karachi] });
  let picked = null;
  w.clicks.push = function (x) {
    Array.prototype.push.call(this, x);
    if (String(x).indexOf('opt-') === 0) { picked = x; ctrl.settle(); }
  };
  const r = await w.api.pickOption(/时区/, ['GMT+05:00', '卡拉奇', 'Karachi'], w.note, '时区');
  check('[8] 返回 true', r, true);
  check('[8] 选的是卡拉奇那一项', picked, 'opt-karachi');
}

console.log('[8b] 只给裸偏移时靠列表顺序 —— 所以真实流程必须传 timeZone');
{
  const ctrl = mkLiveDiv('时区', 'GMT+03:00', 'GMT+05:00 · 塔什干');
  const karachi = { name: 'opt-karachi', textContent: 'GMT+05:00 · 卡拉奇' };
  const tashkent = { name: 'opt-tashkent', textContent: 'GMT+05:00 · 塔什干' };
  const w = boot({ ctrl: () => ctrl, opts: () => [tashkent, karachi] });
  let picked = null;
  w.clicks.push = function (x) {
    Array.prototype.push.call(this, x);
    if (String(x).indexOf('opt-') === 0) { picked = x; ctrl.settle(); }
  };
  await w.api.pickOption(/时区/, ['GMT+05:00'], w.note, '时区');
  check('[8b] 裸偏移命中列表第一项（这就是局限）', picked, 'opt-tashkent');
  const prof = w.api.billingProfile({ timeZone: 'Asia/Karachi' });
  ok('[8b] 但 billingProfile 会带出城市别名，真实流程不会只剩裸偏移',
    (prof.tz || []).indexOf('卡拉奇') >= 0, fmt(prof.tz));
}

console.log('[9] 第三次还没找到 → 把列表里看到的东西报出来');
{
  const ctrl = mkDiv('时区', 'GMT+03:00');
  const w = boot({
    ctrl: () => ctrl,
    opts: () => [{ textContent: 'GMT+01:00 柏林' }, { textContent: 'GMT+02:00 开罗' }],
  });
  const r = await w.api.pickOption(/时区/, ['GMT+08:00'], w.note, '时区');
  check('[9] 返回 false', r, false);
  ok('[9] 报出列表里看到的', /列表里看到的是/.test(w.notes.join('|')), w.notes.join('|'));
  ok('[9] 报出的是真实选项', /GMT\+01:00 柏林/.test(w.notes.join('|')), w.notes.join('|'));
}

console.log('[10] setRegionCurrencyTz：三项没同时对上 → false，并说清页面现在是什么');
{
  const w = boot({
    ctrl: (re) => {
      const s = String(re && re.source ? re.source : re);
      if (s.indexOf('货币') >= 0) return mkSelect('货币', ['美元', '欧元'], 0);
      if (s.indexOf('时区') >= 0) return mkSelect('时区', ['GMT+01:00', 'GMT+08:00'], 1);
      return mkSelect('国家', ['美国', '中国香港'], 1);
    },
    triple: () => ({ ok: false, now: { region: '西班牙', currency: '欧元', tz: 'GMT+01:00' } }),
  });
  const r = await w.api.setRegionCurrencyTz({ region: '中国香港', currency: '美元' }, w.note);
  check('[10] 返回 false', r, false);
  ok('[10] 说清要什么', /中国香港 \/ 美元/.test(w.notes.join('|')), w.notes.join('|'));
  ok('[10] 说清页面现在是什么', /西班牙 \/ 欧元/.test(w.notes.join('|')), w.notes.join('|'));
  ok('[10] 明说不往下走', /免得提交错值/.test(w.notes.join('|')), w.notes.join('|'));
}

console.log('[10b] 三项都对 → true，并逐项写清设了什么');
{
  /* 控件必须是同一份实例：真站选完还是那个元素，回读才读得到新值。
     每次调用都新造一个 = 回读永远读到初始值，测试就永远假红。 */
  const region = mkSelect('国家', ['美国', '中国香港'], 1);
  const currency = mkSelect('货币', ['美元', '欧元'], 0);
  const tz = mkSelect('时区', ['GMT+01:00 · 伦敦', 'GMT+08:00 · 香港'], 0);
  const w = boot({
    ctrl: (re) => {
      const s = String(re && re.source ? re.source : re);
      if (s.indexOf('货币') >= 0) return currency;
      if (s.indexOf('时区') >= 0) return tz;
      return region;
    },
    triple: () => ({ ok: true, now: { region: '中国香港', currency: '美元', tz: 'GMT+08:00' } }),
  });
  const r = await w.api.setRegionCurrencyTz({ region: '中国香港', currency: '美元', timeZone: 'Asia/Hong_Kong' }, w.note);
  check('[10b] 返回 true', r, true);
  ok('[10b] 时区真的切到香港那一项', /已选「时区」= GMT\+08:00 · 香港/.test(w.notes.join('|')), w.notes.join('|'));
  ok('[10b] 日志写清三项', /三项都设好了：中国香港 \/ 美元 \//.test(w.notes.join('|')), w.notes.join('|'));
}

console.log('[11] 时区没设成 → 整户停下来，不往下提交');
{
  const w = boot({
    ctrl: (re) => {
      const s = String(re && re.source ? re.source : re);
      if (s.indexOf('时区') >= 0) return null;
      if (s.indexOf('货币') >= 0) return mkSelect('货币', ['美元', '欧元'], 0);
      return mkSelect('国家', ['美国', '中国香港'], 1);
    },
    triple: () => ({ ok: true, now: { region: '中国香港', currency: '美元', tz: 'GMT+08:00' } }),
  });
  const r = await w.api.setRegionCurrencyTz({ region: '中国香港', currency: '美元', timeZone: 'Asia/Hong_Kong' }, w.note);
  check('[11] 三项没齐就返回 false', r, false);
  ok('[11] 说清是时区没设成', /时区没有选成/.test(w.notes.join('|')), w.notes.join('|'));
  ok('[11] 明说停止当前户', /停止当前户/.test(w.notes.join('|')), w.notes.join('|'));
}

console.log('[12] 顺序：地区没设成就不碰货币（免得改一半）');
{
  let currencyTouched = 0;
  const w = boot({
    ctrl: (re) => {
      const s = String(re && re.source ? re.source : re);
      if (s.indexOf('货币') >= 0) { currencyTouched++; return mkSelect('货币', ['美元'], 0); }
      return null;
    },
    triple: () => ({ ok: false, now: {} }),
  });
  const r = await w.api.setRegionCurrencyTz({ region: '中国香港', currency: '美元' }, w.note);
  check('[12] 返回 false', r, false);
  check('[12] 完全没碰货币', currencyTouched, 0);
  ok('[12] 说清是地区没设成', /地区没有选成/.test(w.notes.join('|')), w.notes.join('|'));
}

console.log('[14] 完全相等优先于「包含」（列表里有「美元指数」时不能选中它）');
{
  const ctrl = mkDiv('货币', '巴西雷亚尔');
  const exact = { name: 'opt-exact', textContent: '美元' };
  const prefix = { name: 'opt-prefix', textContent: '美元指数' };
  const w = boot({ ctrl: () => ctrl, opts: () => [prefix, exact] });
  let picked = null;
  w.clicks.push = function (x) { Array.prototype.push.call(this, x); if (String(x).indexOf('opt-') === 0) picked = x; };
  await w.api.pickOption(/^货币$/, ['美元'], w.note, '货币');
  check('[14] 选的是完全相等那一项', picked, 'opt-exact');
}

console.log('[13] 源码守护');
{
  const guards = [
    ['没找到控件要说清项名与目标值', /找不到「' \+ name \+ '」下拉，目标是「' \+ wants\[0\] \+ '」/],
    ['置灰要说清一直灰着、选不了', /一直是灰的，无法选/],
    ['已经是目标值就直接成功', /本来就是 ' \+ already \+ '，不用改/],
    ['原生 select 读 selectedIndex 那一项', /c\.el\.options\[c\.el\.selectedIndex\]/],
    ['原生 select 要派发 input 与 change', /new Event\('input', \{ bubbles: true \}\)/],
    ['点过没换要明说', /点过但没换成/],
    ['失败时报出列表内容', /列表里看到的是/],
    ['三项没同时对上就不往下走', /免得提交错值/],
    ['三项设成要逐项写清', /三项都设好了/],
    ['某一项没设成就停整户', /没有选成「' \+ wants\[0\] \+ '」，停止当前户/],
    ['搜不到时用中文名缩范围', /setInput\(search, word\)/],
  ];
  for (const [name, re] of guards) ok('[13] ' + name, re.test(SRC), String(re));
}

console.log('');
if (fails.length) {
  console.log('✗ 下拉与三项设置 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  fails.forEach((f) => console.log('   - ' + f));
  process.exitCode = 1;
} else {
  console.log('✓ 下拉与三项设置全部通过（' + pass + ' 项）');
}
