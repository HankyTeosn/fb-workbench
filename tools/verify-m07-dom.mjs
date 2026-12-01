/* verify-m07-dom.mjs
 *
 * 06/billing.js 里「怎么在脏 DOM 里找到那个输入框」的那一层。
 *
 * 这些函数错了不报错，只会把内容填到别的字段里：
 *   - `inputMatches` 认错 → 卡号填进 CVV
 *   - `controlForLabel` 认错 → 点开货币列表却以为在选地区（列表悬着不关）
 *   - `visible` 判错 → 看得见的按钮当成看不见，流程卡在「找不到」
 *   - `setInput` 不走原型 setter → React 受控组件收到 null，输入框看起来填了、状态里还是空
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '06/billing.js'), 'utf8');

let pass = 0;
const fails = [];
/* 元素之间用 === 比；对象（数组）逐项比；只有这样才能避免把带 parentElement 的树 stringify 爆掉 */
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => same(x, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !a.tagName && !b.tagName) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return false;
}
function fmt(v) {
  if (v && v.tagName) return '<' + v.tagName.toLowerCase() + (v.getAttribute('id') ? '#' + v.getAttribute('id') : '') + '>';
  if (Array.isArray(v)) return '[' + v.map(fmt).join(', ') + ']';
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}
function check(name, got, want) {
  if (same(got, want)) { pass++; return; }
  fails.push({ name, got: fmt(got), want: fmt(want) });
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push({ name, got: detail || 'false', want: 'true' });
}

/* ---------- 从 billing.js 里切函数（按花括号配平） ---------- */
function sliceFn(name) {
  const sig = 'function ' + name + '(';
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('找不到函数 ' + name);
  const braceAt = SRC.indexOf('{', at);
  let depth = 0;
  for (let i = braceAt; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + name);
}

/* labelBox 与 controlIn 已经拆了（职责合进 controlForLabel，06/billing.js:620-649），
   别再切它们，切不到会直接抛「找不到函数」。 */
const FN_NAMES = [
  'visible', 'isDisabled', 'inputMatches', 'findInputByPlaceholder', 'findByText',
  'controlForLabel', 'readControl', 'setInput', 'readTriple',
];

/* controlForLabel 靠这三个正则区分「这是地区 / 货币 / 时区的标签」，
   还有「时区那种裸 button 要不要算候选」也按它判。从源码切，别手抄。 */
const CONST_LINES = ['const REGION_LABEL =', 'const CURRENCY_LABEL =', 'const TIMEZONE_LABEL =']
  .map((head) => {
    const line = SRC.split('\n').find((l) => l.trim().startsWith(head));
    if (!line) throw new Error('找不到常量 ' + head);
    return line.trim();
  })
  .join('\n');

const BODY = CONST_LINES + '\n' + FN_NAMES.map(sliceFn).join('\n\n');

/* ---------- 假 DOM ---------- */
let order = 0;
const ALL = [];

function mkEl(tag, o) {
  o = o || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    _order: ++order,
    _attrs: Object.assign({}, o.attrs || {}),
    _text: o.text === undefined ? '' : String(o.text),
    _children: [],
    _style: Object.assign({ visibility: 'visible', display: 'block', opacity: '1' }, o.style || {}),
    _rect: o.rect || { width: 200, height: 40, top: 0, left: 0, bottom: 40, right: 200 },
    parentElement: null,
    disabled: !!o.disabled,
    offsetParent: o.offsetParent === undefined ? {} : o.offsetParent,
    value: o.value === undefined ? '' : o.value,
    listeners: {},
  };
  if (o.id) el._attrs.id = o.id;

  el.getAttribute = (k) => (k in el._attrs ? el._attrs[k] : null);
  el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
  el.removeAttribute = (k) => { delete el._attrs[k]; };
  el.getBoundingClientRect = () => el._rect;
  el.contains = (node) => {
    let p = node;
    while (p) { if (p === el) return true; p = p.parentElement; }
    return false;
  };
  el.closest = (sel) => {
    let p = el;
    while (p) { if (matches(sel, p)) return p; p = p.parentElement; }
    return null;
  };
  /* controlForLabel 会用 el.matches(selector) 把「本身就是控件」的标签排除掉
     （06/billing.js:632），假元素不带它就直接抛。 */
  el.matches = (sel) => matches(sel, el);
  el.compareDocumentPosition = (other) => (el._order < other._order ? 4 : el._order > other._order ? 2 : 0);
  el.focus = () => { el.focused = true; };
  el.blur = () => { el.focused = false; };
  el.addEventListener = (t, fn) => { (el.listeners[t] = el.listeners[t] || []).push(fn); };
  el.dispatchEvent = (ev) => { (el.listeners[ev.type] || []).forEach((fn) => fn(ev)); return true; };
  el.querySelectorAll = (sel) => descendants(el).filter((e) => matches(sel, e));
  el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;

  Object.defineProperty(el, 'children', { get: () => el._children });
  Object.defineProperty(el, 'childElementCount', { get: () => el._children.length });
  Object.defineProperty(el, 'textContent', {
    get() { return el._text + el._children.map((c) => c.textContent).join(''); },
    set(v) { el._text = String(v == null ? '' : v); el._children.length = 0; },
  });
  Object.defineProperty(el, 'className', {
    get() { return Object.keys(el._cls || {}).filter((k) => el._cls[k]).join(' '); },
    set(v) { el._cls = {}; String(v || '').split(/\s+/).filter(Boolean).forEach((c) => { el._cls[c] = true; }); },
  });

  if (o.kids) o.kids.forEach((c) => { c.parentElement = el; el._children.push(c); });
  ALL.push(el);
  return el;
}

function descendants(root) {
  const out = [];
  const walk = (n) => { n._children.forEach((c) => { out.push(c); walk(c); }); };
  walk(root);
  return out.sort((a, b) => a._order - b._order);
}

/* 简易选择器匹配：支持 `tag`、`[attr]`、`[attr="v"]`、`tag[attr="v"]` 与逗号分隔 */
function matchOne(sel, e) {
  let rest = sel.trim();
  const tagM = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tagM) {
    if (e.tagName !== tagM[0].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  const attrRe = /\[([\w-]+)(?:="([^"]*)")?\]/g;
  let m;
  let consumed = 0;
  while ((m = attrRe.exec(rest))) {
    consumed += m[0].length;
    const v = e.getAttribute(m[1]);
    if (m[2] === undefined) { if (v === null) return false; }
    else if (String(v) !== m[2]) return false;
  }
  return !rest.replace(attrRe, '').trim();
}
function matches(sel, e) {
  return String(sel).split(',').some((s) => s.trim() && matchOne(s, e));
}

/* ---------- 沙箱 ---------- */
const docRoot = mkEl('body');

function mkDoc() {
  return {
    body: docRoot,
    querySelectorAll: (sel) => docRoot.querySelectorAll(sel),
    querySelector: (sel) => docRoot.querySelector(sel),
    getElementById: (id) => descendants(docRoot).filter((e) => e.getAttribute('id') === id)[0] || null,
  };
}

class FakeEvent {
  constructor(type, o) { this.type = type; this.bubbles = !!(o && o.bubbles); }
}

function mkEnv(normImpl) {
  const document = mkDoc();
  const getComputedStyle = (el) => el._style;
  /* controlForLabel 第一步就是 dialogEl()：真实现要在整页里认出「添加支付信息」那个弹窗
     （06/billing.js:981，靠 role / 文案 / 高度三关），那属于另一套逻辑。
     这里把它桩成「弹窗就是 docRoot」，让测试专注在「标签怎么配到控件」。 */
  const dialogEl = () => (document.body._dialogOverride || document.body);
  /* 默认这个桩会转小写（老用例的期望是按小写写的）。
     真实现的 norm 不转小写（06/billing.js:16），要测大小写敏感的返回值时传自己的。 */
  const norm = normImpl || ((s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase());
  const fn = new Function(
    'document', 'getComputedStyle', 'norm', 'Event',
    'HTMLInputElement', 'HTMLTextAreaElement', 'sleep', 'dialogEl',
    /* 常量也要导出来：controlForLabel 用 `labelRe === TIMEZONE_LABEL` 这种**引用相等**
       开车时区那个裸按钮的后门（06/billing.js:612），测试自己造一个 /^时区$/i 永远进不去。 */
    BODY + '\nreturn { ' + FN_NAMES.join(', ') + ', REGION_LABEL, CURRENCY_LABEL, TIMEZONE_LABEL };'
  );

  /* setInput 走原型 setter —— Node 里没有这俩类，造出来让 desc.set 真的存在 */
  class FakeInput { }
  Object.defineProperty(FakeInput.prototype, 'value', {
    get() { return this._v; },
    set(v) { this._v = String(v); this._viaProto = true; },
  });
  class FakeTextArea extends FakeInput { }

  const api = fn(document, getComputedStyle, norm, FakeEvent, FakeInput, FakeTextArea, async () => {}, dialogEl);
  return { document, api, norm };
}

function reset() {
  docRoot._children.length = 0;
  order = 0;
}

/* ================= 用例 ================= */

/* ---------- [1] visible ---------- */
{
  const env = mkEnv();
  const v = env.api.visible;
  check('[1] 正常元素可见', v(mkEl('div')), true);
  check('[1] null 不可见', v(null), false);
  check('[1] 宽 1 不可见', v(mkEl('div', { rect: { width: 1, height: 40 } })), false);
  check('[1] 高 1 不可见', v(mkEl('div', { rect: { width: 200, height: 1 } })), false);
  check('[1] visibility:hidden 不可见', v(mkEl('div', { style: { visibility: 'hidden' } })), false);
  check('[1] display:none 不可见', v(mkEl('div', { style: { display: 'none' } })), false);
  check('[1] opacity:0 不可见', v(mkEl('div', { style: { opacity: '0' } })), false);
  check('[1] opacity:0.04 不可见（阈值 0.05）', v(mkEl('div', { style: { opacity: '0.04' } })), false);
  check('[1] opacity:0.06 可见', v(mkEl('div', { style: { opacity: '0.06' } })), true);
  check('[1] opacity 读成空串时不可见（Number("")=0）', v(mkEl('div', { style: { opacity: '' } })), false);
}

/* ---------- [2] isDisabled ---------- */
{
  const env = mkEnv();
  const d = env.api.isDisabled;
  check('[2] null 当禁用', d(null), true);
  check('[2] 带 [disabled] 属性的元素也算禁用', d(mkEl('input', { attrs: { disabled: 'true' } })), true);
  const el1 = mkEl('button', { disabled: true });
  check('[2] el.disabled === true', d(el1), true);
  check('[2] aria-disabled="true"', d(mkEl('div', { attrs: { 'aria-disabled': 'true' } })), true);
  const parent = mkEl('div', { attrs: { 'aria-disabled': 'true' } });
  const child = mkEl('span', { kids: [] });
  child.parentElement = parent;
  check('[2] 祖先禁用也算禁用', d(child), true);
  const parent2 = mkEl('div', { attrs: { disabled: '' } });
  const child2 = mkEl('span');
  child2.parentElement = parent2;
  check('[2] 祖先有 [disabled] 也算', d(child2), true);
  check('[2] 普通元素不禁用', d(mkEl('div')), false);
}

/* ---------- [3] inputMatches：真站没 placeholder，只有 name ---------- */
{
  const env = mkEnv();
  const m = env.api.inputMatches;
  const re = /cardnumber|card number|卡号/;
  check('[3] 靠 name 认卡号', m(mkEl('input', { attrs: { name: 'cardNumber' } }), re), true);
  check('[3] 靠 placeholder 认', m(mkEl('input', { attrs: { placeholder: '卡号' } }), re), true);
  check('[3] 靠 aria-label 认', m(mkEl('input', { attrs: { 'aria-label': 'Card number' } }), re), true);
  check('[3] 靠 autocomplete 认', m(mkEl('input', { attrs: { autocomplete: 'cc-number' } }), /cc-number/), true);
  check('[3] 靠 id 认', m(mkEl('input', { id: 'cardNumber' }), re), true);
  check('[3] 什么都没对上', m(mkEl('input'), re), false);

  /* 浮动 label：字段名在紧挨着的容器里 */
  const lab = mkEl('div', { text: '卡号' });
  const inp = mkEl('input');
  lab._children.push(inp);
  inp.parentElement = lab;
  check('[3] 靠紧挨着的容器文字认', m(inp, re), true);

  /* 容器里输入框太多就不看容器文字（一整张表单，怎么看都是它） */
  const big = mkEl('div', { text: '卡号' });
  const kids = [mkEl('input'), mkEl('input'), mkEl('input')];
  kids.forEach((k) => { k.parentElement = big; big._children.push(k); });
  check('[3] 容器里超过 2 个输入框就不看容器文字', m(kids[0], re), false);

  /* 容器文字太长也不看（整段说明里带「卡号」不算） */
  const long = mkEl('div', { text: '卡号 请填写你信用卡正面的十六位数字，不要有空格' });
  const inp2 = mkEl('input');
  long._children.push(inp2);
  inp2.parentElement = long;
  check('[3] 容器文字超过 20 字不算', m(inp2, re), false);
}

/* ---------- [4] findInputByPlaceholder：跳过看不见的 ---------- */
{
  reset();
  const env = mkEnv();
  const hidden = mkEl('input', { attrs: { name: 'cardNumber' }, style: { display: 'none' } });
  const shown = mkEl('input', { attrs: { name: 'cardNumber' } });
  docRoot._children.push(hidden, shown);
  hidden.parentElement = docRoot;
  shown.parentElement = docRoot;
  check('[4] 跳过看不见的，拿可见的那个', env.api.findInputByPlaceholder(/cardnumber/), shown);
  check('[4] 找不到给 null', env.api.findInputByPlaceholder(/不存在的字段/), null);
}

/* ---------- [5] findByText ---------- */
{
  reset();
  const env = mkEnv();
  const btn1 = mkEl('button', { text: '保存' });
  const btn2 = mkEl('button', { text: '保存并关闭' });
  const longBtn = mkEl('button', { text: '保存'.repeat(20) });
  docRoot._children.push(btn1, btn2, longBtn);
  [btn1, btn2, longBtn].forEach((b) => { b.parentElement = docRoot; });
  const hits = env.api.findByText(null, /^保存$/);
  check('[5] 只命中完全匹配的那个', hits.length, 1);
  check('[5] 命中的是 btn1', hits[0], btn1);
  check('[5] 文字超过 30 字不算', env.api.findByText(null, /保存/).indexOf(longBtn), -1);
  check('[5] 空文字不算', env.api.findByText(null, /^$/).length, 0);
  /* 限定 root 时不去别处找 */
  const box2 = mkEl('div');
  const inner = mkEl('button', { text: '保存' });
  inner.parentElement = box2;
  box2._children.push(inner);
  check('[5] 限定 root 就只在它里面找', env.api.findByText(box2, /^保存$/)[0], inner);
}

/* ---------- [6] controlForLabel：标签怎么配到控件 ----------
   以前这儿测 labelBox（先往上爬找容器）和 controlIn（在容器里挑控件），
   两个函数现在都没了，职责并进 controlForLabel。所以改测它真正走的三条路。 */
{
  reset();
  const env = mkEnv();

  /* 路一：控件自己带 aria-label，直接认 */
  const selA = mkEl('select', { attrs: { 'aria-label': '货币' } });
  docRoot._children.push(selA);
  selA.parentElement = docRoot;
  const rA = env.api.controlForLabel(/^货币$/i);
  ok('[6] 控件自带 aria-label 时直接认出来', rA && rA.el === selA, '拿到 ' + (rA ? rA.el.tagName : 'null'));
  check('[6] 原生 select 记成 select', rA.kind, 'select');

  /* 路二：控件由 aria-labelledby 指向别处的一段文字 */
  reset();
  const env2 = mkEnv();
  const labelEl = mkEl('span', { text: '货币', attrs: { id: 'lab-cur' } });
  const comboB = mkEl('div', { attrs: { role: 'combobox', 'aria-labelledby': 'lab-cur' } });
  docRoot._children.push(labelEl, comboB);
  labelEl.parentElement = docRoot;
  comboB.parentElement = docRoot;
  const rB = env2.api.controlForLabel(/^货币$/i);
  ok('[6] aria-labelledby 指向的文字也认', rB && rB.el === comboB, '拿到 ' + (rB ? rB.el.tagName : 'null'));
  check('[6] 自绘下拉记成 custom', rB.kind, 'custom');

  /* 路三：既没 aria-label 也没 labelledby —— 按文档顺序找「标签后面紧跟的那个控件」 */
  reset();
  const env3 = mkEnv();
  const lab3 = mkEl('span', { text: '时区' });
  const tzBtn3 = mkEl('div', { attrs: { role: 'button', 'aria-haspopup': 'dialog' } });
  docRoot._children.push(lab3, tzBtn3);
  lab3.parentElement = docRoot;
  tzBtn3.parentElement = docRoot;
  const rC = env3.api.controlForLabel(/^时区$/i);
  ok('[6] 只靠文字时取紧随其后的控件', rC && rC.el === tzBtn3, '拿到 ' + (rC ? rC.el.tagName : 'null'));

  /* 找不到就是 null，别乱配 */
  ok('[6] 页面上没有这个标签给 null', env3.api.controlForLabel(/^货币$/i) === null, '不是 null');
}

/* ---------- [7] controlForLabel：时区那个裸按钮 ---------- */
{
  reset();
  const env = mkEnv();
  /* 时区选择器在真站上是个普通 button，只有文字里带 GMT 偏移。
     源码只给「显示着 GMT/UTC 偏移」的按钮开后门（06/billing.js:626-630），
     别的普通按钮不许混进候选，否则会抢走「国家/地区」这类真下拉。 */
  const lab = mkEl('span', { text: '时区' });
  const tzBtn = mkEl('div', { attrs: { role: 'button' }, text: 'GMT+08:00 香港' });
  const plainBtn = mkEl('div', { attrs: { role: 'button' }, text: '保存' });
  /* 顺序有讲究：把「保存」排在时区前面，一旦后门把普通按钮也收进候选，
     它就会先被 pending 取走 → 这条断言才抓得住。 */
  docRoot._children.push(lab, plainBtn, tzBtn);
  [lab, plainBtn, tzBtn].forEach((e) => { e.parentElement = docRoot; });

  /* 必须传源码里那个 TIMEZONE_LABEL 常量本身：后门是靠 `labelRe === TIMEZONE_LABEL`
     的引用相等开的，另造一个 /^时区$/i 走不进去（06/billing.js:612）。 */
  const r = env.api.controlForLabel(env.api.TIMEZONE_LABEL);
  ok('[7] 带 GMT 偏移的裸按钮能当选', r && r.el === tzBtn, '拿到 ' + (r ? r.el.textContent : 'null'));
  ok('[7] 没偏移的普通按钮不许混进来', r && r.el !== plainBtn, '错选了「保存」');

  ok('[7] 只给带偏移的按钮开后门',
    /value\.length <= 100 && \/\(\?:GMT\|UTC\)/.test(sliceFn('controlForLabel')));
  ok('[7] 候选控件只认 aria-haspopup 那几种',
    /\[aria-haspopup="listbox"\]/.test(sliceFn('controlForLabel'))
    && /\[aria-haspopup="dialog"\]/.test(sliceFn('controlForLabel')));
}

/* ---------- [8] controlForLabel：文档顺序 ---------- */
{
  reset();
  const env = mkEnv();

  /* A 路：标签长在控件里（FB 把「国家/地区」和「美国」塞进同一个 combobox） */
  const labA = mkEl('span', { text: '国家/地区' });
  const comboA = mkEl('div', { attrs: { role: 'combobox', 'aria-haspopup': 'listbox' }, kids: [labA] });
  labA.parentElement = comboA;
  docRoot._children.push(comboA);
  comboA.parentElement = docRoot;
  const rA = env.api.controlForLabel(/国家\/地区/);
  ok('[8] 标签在控件内部时直接用那个控件', rA && rA.el === comboA, '拿到 ' + (rA ? rA.el.tagName : 'null'));

  /* B 路：标签在控件外面（时区）→ 取文档顺序里紧随其后的控件 */
  reset();
  const env2 = mkEnv();
  const labB = mkEl('span', { text: '时区' });
  const tzBtn = mkEl('div', { attrs: { role: 'button', 'aria-haspopup': 'dialog' } });
  docRoot._children.push(labB, tzBtn);
  labB.parentElement = docRoot;
  tzBtn.parentElement = docRoot;
  const rB = env2.api.controlForLabel(/时区/);
  ok('[8] 标签在控件外面时取紧随其后的控件', rB && rB.el === tzBtn, '拿到 ' + (rB ? rB.el.tagName : 'null'));

  /* 时区那种按钮必须能认出来：<div role="button" aria-haspopup="dialog"> */
  const plainBtn = mkEl('div', { attrs: { role: 'button' } });
  ok('[8] 光有 role=button 不算候选控件', env2.api.controlForLabel(/时区/).el === tzBtn, '不该是 plainBtn');

  /* 并排两个下拉那条（标签后面第一个 vs 往上爬 3 层）在这个假 DOM 上测不出差异，
     改成源码守护：必须走「labels 与 controls 混排后按文档顺序取紧随其后的那个」。 */
  ok('[8] 走文档顺序混排（不是往上爬 3 层）', /labels\.concat\(controls\)\.sort\(/.test(sliceFn('controlForLabel')));
  ok('[8] 取的是标签后面第一个控件', /if \(pending\) return wrap\(el, pending\);/.test(sliceFn('controlForLabel')));
}

/* ---------- [9] setInput：必须走原型 setter ---------- */
{
  const env = mkEnv();
  const inp = mkEl('input');
  const events = [];
  inp.dispatchEvent = (ev) => { events.push(ev.type); return true; };
  const done = env.api.setInput(inp, '4111111111111111');
  check('[9] 返回 true', done, true);
  check('[9] 值真的进去了', String(inp._v), '4111111111111111');
  check('[9] 走的是原型 setter', inp._viaProto, true);
  check('[9] 派发了 input 与 change', events, ['input', 'change']);
  check('[9] 结束后失焦', inp.focused, false);
  check('[9] null 元素返回 false', env.api.setInput(null, 'x'), false);
}

/* ---------- [10] optionNodes 只能靠源码守护 ----------
   optionNodes 先调 listboxOf()，listboxOf 又要 dialogEl()、dialogEl 又要 DIALOG_TEXT_RE
   与文档顺序扫描 —— 把整条链拖进来就不是「测这几个函数」了。
   matchOption 那边已经用桩 optionNodes 单独测过，这里只钉源码。 */
{
  ok('[10] optionNodes 先问 listboxOf', /const lb = listboxOf\(\);/.test(sliceFn('optionNodes')));
  ok('[10] optionNodes 只收没有子元素的叶子', /e\.children\.length > 0/.test(sliceFn('optionNodes')));
}

/* ---------- [10b] readTriple：三个格子各自现在显示什么 ---------- */
{
  reset();
  /* 真实现的 norm 不转小写（06/billing.js:16），这一段的期望里有大小写混合 */
  const env = mkEnv((s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim());

  /* 国家/地区：原生 select。真 DOM 的 select.textContent 是所有选项拼起来，
     读它就会拿到「请选择美国中国香港」—— 那正是 setRegionCurrencyTz 后面判不出来的原因。 */
  const labR = mkEl('span', { text: '国家/地区' });
  const selR = mkEl('select', { text: '请选择美国中国香港' });
  selR.options = [{ textContent: '请选择' }, { textContent: '美国' }, { textContent: '中国香港' }];
  selR.selectedIndex = 2;
  docRoot._children.push(labR, selR);
  labR.parentElement = docRoot;
  selR.parentElement = docRoot;

  /* 货币：自定义下拉（div[role=combobox]），文字就是当前值，还带换行要折叠 */
  const labC = mkEl('span', { text: '货币' });
  const combo = mkEl('div', { attrs: { role: 'combobox' }, text: '美元 USD\n   1.00' });
  docRoot._children.push(labC, combo);
  labC.parentElement = docRoot;
  combo.parentElement = docRoot;

  /* 时区：div[role=button][aria-haspopup=dialog] */
  const labT = mkEl('span', { text: '时区' });
  const tzBtn = mkEl('div', { attrs: { role: 'button', 'aria-haspopup': 'dialog' }, text: 'GMT+08:00 香港' });
  docRoot._children.push(labT, tzBtn);
  labT.parentElement = docRoot;
  tzBtn.parentElement = docRoot;

  const t = env.api.readTriple();
  check('[10b] 国家读选中的那一项，不是所有选项拼起来', t.region, '中国香港');
  check('[10b] 自定义下拉读文字（空白折叠成一个空格）', t.currency, '美元 USD 1.00');
  check('[10b] 时区按钮读文字', t.tz, 'GMT+08:00 香港');

  /* 一个都没选中：给空串，不要给「请选择」 */
  selR.selectedIndex = -1;
  check('[10b] select 没有选中项时给空串', env.api.readTriple().region, '');

  /* 早先 readControl 里有一刀 slice(0, 60)，现在没有（06/billing.js:1014-1020 全文就四行）。
     这里改成守住「不截断」：原样返回，别偷偷砍掉后半截让 tripleOk 比对时永远不等。 */
  combo._text = 'x'.repeat(80);
  check('[10b] readControl 不截断，原样返回', env.api.readTriple().currency.length, 80);

  /* 三个格子一个都没有 */
  reset();
  const env2 = mkEnv();
  const empty = env2.api.readTriple();
  check('[10b] 页面上没有这三个格子时全给空串', [empty.region, empty.currency, empty.tz], ['', '', '']);
}

/* ---------- [11] 源码守护 ---------- */
{
  ok('[11] visible 拿 getBoundingClientRect 判尺寸', /getBoundingClientRect\(\)/.test(sliceFn('visible')));
  ok('[11] visible 判三种样式', /visibility !== 'hidden'/.test(sliceFn('visible')) && /display !== 'none'/.test(sliceFn('visible')) && /opacity\) > 0\.05/.test(sliceFn('visible')));
  ok('[11] inputMatches 认五个属性', ['placeholder', 'aria-label', 'name', 'id', 'autocomplete'].every((a) => sliceFn('inputMatches').includes(a)));
  ok('[11] inputMatches 的容器兜底限制输入框数', /querySelectorAll\('input,textarea'\)\.length <= 2/.test(sliceFn('inputMatches')));
  ok('[11] setInput 用原型 setter 绕过受控组件', /getOwnPropertyDescriptor\(proto, 'value'\)/.test(sliceFn('setInput')));
  ok('[11] controlForLabel 认 aria-haspopup="dialog"', sliceFn('controlForLabel').includes('[aria-haspopup="dialog"]'));
  ok('[11] controlForLabel A 路先查 contains', /controls\.find\(\(el\) => el\.contains\(lab\)\)/.test(sliceFn('controlForLabel')));
  ok('[11] findByText 限长度 30', /t\.length > 30/.test(sliceFn('findByText')));
  ok('[11] controlForLabel 按文档顺序混排标签与控件', /labels\.concat\(controls\)\.sort\(/.test(sliceFn('controlForLabel')));
}

/* ---------- 汇总 ---------- */
console.log('');
if (fails.length) {
  for (const f of fails) {
    console.log('✗ ' + f.name);
    console.log('    期望 ' + JSON.stringify(f.want));
    console.log('    实际 ' + JSON.stringify(f.got));
  }
  console.log('\n' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 绑卡 DOM 查找全部通过（' + pass + ' 过 / 0 失败）');
process.exit(0);
