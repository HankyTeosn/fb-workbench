/* ============================================================================
   06/billing.js —— 填表那一层（setInput / 找控件 / 读三项 / 认弹窗）
   --------------------------------------------------------------------------
   绑卡这条链上「填错一个格子」不会报错，只会：
     · 卡号填进去了但 React 的 state 没跟上，保存时提交的是空串
     · 「国家/地区」和「货币」并排时的区，取到的是前一个下拉（列表悬着不关，看着乱跳）
     · 时区那一格不是 combobox 而是 role="button"，只认 combobox 就永远停在页面默认
     · 关弹窗判断写松了，把刚弹出来的弹窗又关掉

   跑法：node tools/verify-m07-billing-input.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '06', 'billing.js'), 'utf8');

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

/* ------------------------------------------------------------ 从源码切函数 */

function sliceFn(name) {
  const start = SRC.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('找不到函数 ' + name);
  const lines = SRC.slice(start).split('\n');
  let depth = 0;
  const out = [];
  for (const ln of lines) {
    out.push(ln);
    for (const ch of ln) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
    }
    if (depth === 0 && out.length > 1) break;
  }
  return out.join('\n');
}

function sliceConst(name) {
  const re = new RegExp('const ' + name + ' = [^\\n]+');
  const m = SRC.match(re);
  if (!m) throw new Error('找不到常量 ' + name);
  return m[0];
}

const NEED = ['visible', 'findByText', 'setInput', 'inputMatches', 'findInputByPlaceholder',
  'mask', 'controlForLabel', 'dialogEl', 'anyDialogLeft', 'readControl', 'readTriple'];
const BODY = [
  sliceConst('norm'),
  ...['PROFILE_WIZARD_RE', 'PROFILE_SUMMARY_RE', 'ADD_PAYMENT_RE', 'DIALOG_TEXT_RE',
    'REGION_LABEL', 'CURRENCY_LABEL', 'TIMEZONE_LABEL'].map(sliceConst),
  ...NEED.map(sliceFn),
].join('\n\n');

/* --------------------------------------------------------------- 假 DOM */

let docOrder = 0;

function mkEl(tag, props = {}) {
  const el = {
    tagName: String(tag).toUpperCase(),
    attrs: props.attrs || {},
    textContent: props.text || '',
    innerText: props.text || '',
    children: [],
    parentElement: null,
    /* value 必须走 getter/setter：setInput 会拿原型上的 setter 直接 call 到元素上，
       如果这里是普通自有属性，写完读到的还是旧值（这个坑第一次就踩了）。 */
    get value() { return this.__v === undefined ? '' : this.__v; },
    set value(v) { this.__v = v; },
    selectedIndex: props.selectedIndex || 0,
    options: props.options || [],
    dispatched: [],
    focused: 0,
    order: docOrder++,
    rect: props.rect || { width: 300, height: 40 },
    style: props.style || {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    getBoundingClientRect() { return this.rect; },
    focus() { this.focused += 1; },
    blur() { this.focused -= 1; },
    dispatchEvent(ev) { this.dispatched.push(ev.type); return true; },
    appendChild(child) { child.parentElement = this; this.children.push(child); return child; },
    contains(node) {
      if (node === this) return true;
      for (const c of this.children) if (c.contains && c.contains(node)) return true;
      return false;
    },
    compareDocumentPosition(other) {
      if (other === this) return 0;
      return other.order > this.order ? 4 : 2;
    },
    matches(sel) { return matchesSelector(this, sel); },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { const a = this.querySelectorAll(sel); return a.length ? a[0] : null; },
  };
  el.textContent = props.text || '';
  return el;
}

/* 宽松选择器匹配：支持 tag、[attr]、[attr="v"]、tag[attr="v"]，逗号分隔 */
function matchesSelector(el, sel) {
  const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
  return parts.some((p) => {
    if (p === 'input,textarea') return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    const m = /^([a-zA-Z][\w-]*)?((?:\[[^\]]+\])*)$/.exec(p);
    if (!m) return false;
    const tag = m[1];
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    const attrSpecs = m[2] ? m[2].match(/\[[^\]]+\]/g) || [] : [];
    for (const spec of attrSpecs) {
      const am = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(spec);
      if (!am) return false;
      const val = el.getAttribute(am[1]);
      if (val === null) return false;
      if (am[2] !== undefined && val !== am[2]) return false;
    }
    return true;
  });
}

function makeDoc(all) {
  return {
    querySelectorAll(sel) { return all.filter((e) => matchesSelector(e, sel)); },
    querySelector(sel) { const a = this.querySelectorAll(sel); return a.length ? a[0] : null; },
  };
}

function makeProfileSandbox(elements, outside = []) {
  const modal = mkEl('div', { attrs: { role: 'dialog' }, text: '添加支付信息 选择所在地和货币', rect: { width: 400, height: 300 } });
  elements.filter(e => !e.parentElement).forEach(e => modal.appendChild(e));
  return makeSandbox([...outside, modal, ...elements]);
}
function makeSandbox(elements) {
  const document = makeDoc(elements);
  const getComputedStyle = (el) => ({
    visibility: el.style.visibility || 'visible',
    display: el.style.display || 'block',
    opacity: el.style.opacity === undefined ? '1' : String(el.style.opacity),
  });

  /* 模拟浏览器：value 有个原型上的 setter（setInput 会优先走它） */
  class HTMLInputElement {}
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    get() { return this.__v === undefined ? '' : this.__v; },
    set(v) { this.__v = v; this.__viaProto = (this.__viaProto || 0) + 1; },
  });
  class HTMLTextAreaElement extends HTMLInputElement {}

  class Event {
    constructor(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles); }
  }

  const sb = new Function('document', 'getComputedStyle', 'HTMLInputElement', 'HTMLTextAreaElement', 'Event',
    BODY + '\nreturn { ' + NEED.join(', ') + ' };')(
    document, getComputedStyle, HTMLInputElement, HTMLTextAreaElement, Event);
  return { sb, document };
}

/* ------------------------------------------------------------------ 用例 */

function main() {
  /* [1] mask 脱敏 */
  {
    const { sb } = makeSandbox([]);
    eq('[1] 16 位卡号留前 6 后 4', sb.mask('5273750000000009'), '527375 **** **** 0009');
    eq('[1] 中间的空格不影响', sb.mask('5273 7500 0000 0009'), '527375 **** **** 0009');
    eq('[1] 太短就整个遮住', sb.mask('1234567'), '****');
    eq('[1] 空值', sb.mask(''), '****');
    eq('[1] null 不炸', sb.mask(null), '****');
  }

  /* [2] visible 四条件 */
  {
    const el = mkEl('input', { rect: { width: 300, height: 40 } });
    const { sb } = makeSandbox([el]);
    ok('[2] 正常元素算可见', sb.visible(el));
    eq('[2] null 不可见', sb.visible(null), false);
    ok('[2] 宽高 < 2 不可见', !sb.visible(mkEl('input', { rect: { width: 1, height: 1 } })));
    ok('[2] display:none 不可见', !sb.visible(mkEl('input', { style: { display: 'none' } })));
    ok('[2] visibility:hidden 不可见', !sb.visible(mkEl('input', { style: { visibility: 'hidden' } })));
    ok('[2] opacity:0 不可见', !sb.visible(mkEl('input', { style: { opacity: 0 } })));
    ok('[2] opacity:0.5 可见', sb.visible(mkEl('input', { style: { opacity: 0.5 } })));
  }

  /* [3] setInput：走原生 setter 并派发 input/change */
  {
    const el = mkEl('input');
    const { sb } = makeSandbox([el]);
    const r = sb.setInput(el, '5273750000000009');
    eq('[3] 返回 true', r, true);
    eq('[3] 值真的写进去了', el.value, '5273750000000009');
    ok('[3] 走的是原型上的 setter', (el.__viaProto || 0) === 1, String(el.__viaProto));
    eq('[3] 派发了 input 与 change', el.dispatched, ['input', 'change']);
    eq('[3] 结束要 blur', el.focused, 0);
    eq('[3] 传 null 返回 false', sb.setInput(null, 'x'), false);
  }

  /* [4] setInput 对 textarea 用另一套原型；没有 descriptor 时回落直接赋值 */
  {
    const ta = mkEl('textarea');
    ta.tagName = 'TEXTAREA';
    const { sb } = makeSandbox([ta]);
    sb.setInput(ta, '备注');
    eq('[4] textarea 也能写', ta.value, '备注');

    /* 换一个没有 value setter 的对象 */
    const plain = { tagName: 'INPUT', focus() {}, blur() {}, dispatched: [], dispatchEvent(e) { this.dispatched.push(e.type); } };
    const { sb: sb2 } = makeSandbox([]);
    /* 用 Object.create(null) 当原型链断开的情况不好造，这里直接验「函数不抛」 */
    ok('[4] 没有 descriptor 时也不抛', sb2.setInput(plain, 'v') === true);
    eq('[4] 回落路径也派发了事件', plain.dispatched, ['input', 'change']);
  }

  /* [5] inputMatches：placeholder / aria-label / name / id / autocomplete 都认 */
  {
    const { sb } = makeSandbox([]);
    eq('[5] 按 placeholder', sb.inputMatches(mkEl('input', { attrs: { placeholder: '卡号' } }), /卡号/), true);
    eq('[5] 按 aria-label', sb.inputMatches(mkEl('input', { attrs: { 'aria-label': 'Card number' } }), /card/i), true);
    eq('[5] 按 name', sb.inputMatches(mkEl('input', { attrs: { name: 'securityCode' } }), /security/i), true);
    eq('[5] 按 id', sb.inputMatches(mkEl('input', { attrs: { id: 'exp-input' } }), /exp/), true);
    eq('[5] 按 autocomplete', sb.inputMatches(mkEl('input', { attrs: { autocomplete: 'cc-number' } }), /cc-number/), true);
    eq('[5] 都不沾给 false', sb.inputMatches(mkEl('input', { attrs: {} }), /卡号/), false);
  }

  /* [6] inputMatches 的兜底：看紧挨着的容器文字（≤ 2 个输入框且文字不长） */
  {
    const box = mkEl('div', { text: '安全码' });
    const inp = mkEl('input', { attrs: {} });
    box.appendChild(inp);
    makeSandbox([box, inp]);
    const { sb } = makeSandbox([box, inp]);
    eq('[6] 容器文字能当线索', sb.inputMatches(inp, /安全码/), true);

    /* 容器里塞了 3 个输入框就不该用文字猜 */
    const box2 = mkEl('div', { text: '安全码' });
    const i1 = mkEl('input'); const i2 = mkEl('input'); const i3 = mkEl('input');
    box2.appendChild(i1); box2.appendChild(i2); box2.appendChild(i3);
    const { sb: sb2 } = makeSandbox([box2, i1, i2, i3]);
    eq('[6] 一个容器三个框时不猜', sb2.inputMatches(i1, /安全码/), false);

    /* 容器文字太长也不猜 */
    const box3 = mkEl('div', { text: '这里有一大段说明文字，安全码在下面那个格子里' });
    const i4 = mkEl('input');
    box3.appendChild(i4);
    const { sb: sb3 } = makeSandbox([box3, i4]);
    eq('[6] 容器文字超过 20 字不猜', sb3.inputMatches(i4, /安全码/), false);
  }

  /* [7] findInputByPlaceholder 跳过不可见的 */
  {
    const hidden = mkEl('input', { attrs: { placeholder: '卡号' }, style: { display: 'none' } });
    const shown = mkEl('input', { attrs: { placeholder: '卡号' } });
    const { sb } = makeSandbox([hidden, shown]);
    eq('[7] 取第一个可见的', sb.findInputByPlaceholder(/卡号/), shown);
    const { sb: sb2 } = makeSandbox([hidden]);
    eq('[7] 全都不可见时给 null', sb2.findInputByPlaceholder(/卡号/), null);
  }

  /* [8] dialogEl：先按 role 找，找不到再从标题往上爬 */
  {
    const dlg = mkEl('div', { attrs: { 'aria-modal': 'true' }, text: '添加支付信息 卡号 有效期 安全码', rect: { width: 400, height: 300 } });
    const { sb } = makeSandbox([dlg]);
    eq('[8] 认得出带 role 的弹窗', sb.dialogEl(), dlg);
  }
  {
    /* 没有 role：标题叶子 + 祖先里有「保存」且高度 > 200 */
    const leaf = mkEl('div', { text: '添加支付信息' });
    const inner = mkEl('div', { text: '页脚 保存' });
    inner.rect = { width: 400, height: 300 };
    const outer = mkEl('div', { text: '添加支付信息 卡号 页脚 保存 下一页' });
    outer.rect = { width: 400, height: 500 };
    outer.appendChild(leaf);
    outer.appendChild(inner);
    const { sb } = makeSandbox([leaf, inner, outer]);
    const got = sb.dialogEl();
    ok('[8] 没有 role 时从标题往上爬', got === outer || got === outer.parentElement, got && got.textContent);
  }
  {
    const { sb } = makeSandbox([]);
    eq('[8] 什么都没有时给 null', sb.dialogEl(), null);
  }
  {
    /* 文案不沾的弹窗不算 */
    const dlg = mkEl('div', { attrs: { 'aria-modal': 'true' }, text: '确认删除？这个操作无法撤销，请谨慎' });
    const { sb } = makeSandbox([dlg]);
    eq('[8] 文案不沾支付信息的不算', sb.dialogEl(), null);
  }

  /* [9] anyDialogLeft */
  {
    const small = mkEl('div', { attrs: { 'aria-modal': 'true' }, rect: { width: 300, height: 80 } });
    const { sb } = makeSandbox([small]);
    eq('[9] 太矮的弹窗不算（可能是 tooltip）', sb.anyDialogLeft(), false);

    const big = mkEl('div', { attrs: { 'aria-modal': 'true' }, rect: { width: 600, height: 400 } });
    const { sb: sb2 } = makeSandbox([big]);
    eq('[9] 正常的弹窗算', sb2.anyDialogLeft(), true);

    const hidden = mkEl('div', { attrs: { 'aria-modal': 'true' }, rect: { width: 600, height: 400 }, style: { display: 'none' } });
    const { sb: sb3 } = makeSandbox([hidden]);
    eq('[9] 不可见的弹窗不算', sb3.anyDialogLeft(), false);
  }

  /* [10] controlForLabel：A 段（标签长在控件里） */
  {
    const combo = mkEl('div', { attrs: { role: 'combobox' } });
    const lab = mkEl('span', { text: '国家/地区' });
    combo.appendChild(lab);
    const { sb } = makeProfileSandbox([combo, lab]);
    const got = sb.controlForLabel(/国家\s*\/?\s*地区/);
    ok('[10] 标签在控件里时直接用它', got && got.el === combo, JSON.stringify(got && got.kind));
    eq('[10] 认成自定义控件', got && got.kind, 'custom');
    eq('[10] 带了标签文字', got && got.labelText, '国家/地区');
  }

  /* [11] controlForLabel：B 段（标签在控件外面，按文档顺序取紧随其后的） */
  {
    const lab = mkEl('span', { text: '时区' });
    const btn = mkEl('div', { attrs: { role: 'button', 'aria-haspopup': 'dialog' }, text: 'GMT+08:00 新加坡' });
    const { sb } = makeProfileSandbox([lab, btn]);
    const got = sb.controlForLabel(/时区|Time zone/i);
    ok('[11] 时区那种 role=button 也认', got && got.el === btn, JSON.stringify(got && got.kind));
  }

  {
    const heading = mkEl('div', { text: '设置时区' });
    const unrelated = mkEl('button', { text: '帮助' });
    const current = mkEl('div', { attrs: { role: 'button', tabindex: '0' }, text: '亚洲上海(GMT+08:00)' });
    const { sb } = makeProfileSandbox([heading, unrelated, current]);
    eq('[11] 设置时区标题 + 无 aria-haspopup 的时区按钮', sb.readTriple().tz, '亚洲上海(GMT+08:00)');
    const orphan = makeProfileSandbox([heading, unrelated]);
    eq('[11] 找不到时区控件时别拿相邻按钮代替', orphan.sb.readTriple().tz, '');
  }

  /* [12] controlForLabel：两个下拉并排时不能拿错（这是当初的真 bug） */
  {
    const labRegion = mkEl('span', { text: '国家/地区' });
    const selRegion = mkEl('select', { option: true });
    const labCur = mkEl('span', { text: '货币' });
    const selCur = mkEl('select');
    /* 文档顺序：国家标签、国家下拉、货币标签、货币下拉 */
    const { sb } = makeProfileSandbox([labRegion, selRegion, labCur, selCur]);
    const got = sb.controlForLabel(/^货币$/);
    ok('[12] 认「货币」拿到的是货币那个下拉', got && got.el === selCur, JSON.stringify(got && got.labelText));
    eq('[12] 认成原生 select', got && got.kind, 'select');
  }

  /* [13] controlForLabel 找不到给 null */
  {
    const { sb } = makeProfileSandbox([mkEl('span', { text: '别的字' })]);
    eq('[13] 没有匹配的标签给 null', sb.controlForLabel(/时区/), null);
    const { sb: sb2 } = makeProfileSandbox([mkEl('span', { text: '时区' })]);
    eq('[13] 有标签但没控件也给 null', sb2.controlForLabel(/时区/), null);
  }

  /* [14] readTriple：select 读选中项，不读整串 textContent */
  {
    const labR = mkEl('span', { text: '国家/地区' });
    const selR = mkEl('select', {
      options: [{ textContent: '美国' }, { textContent: '中国香港' }],
      selectedIndex: 1,
    });
    selR.textContent = '美国 中国香港';   /* 整串里有「美国」，读错就会当成美国 */
    const labC = mkEl('span', { text: '货币' });
    const selC = mkEl('select', { options: [{ textContent: '港币' }], selectedIndex: 0 });
    const labT = mkEl('span', { text: '时区' });
    const btnT = mkEl('div', { attrs: { role: 'button', 'aria-haspopup': 'dialog' }, text: 'GMT+08:00 新加坡' });
    const { sb } = makeProfileSandbox([labR, selR, labC, selC, labT, btnT]);
    const got = sb.readTriple();
    eq('[14] 地区读选中项', got.region, '中国香港');
    eq('[14] 货币读选中项', got.currency, '港币');
    eq('[14] 时区读按钮文字', got.tz, 'GMT+08:00 新加坡');
  }

  /* [15] readTriple：读不到就是空串，不抛 */
  {
    const { sb } = makeProfileSandbox([]);
    eq('[15] 什么都没有时三项都是空串', sb.readTriple(), { region: '', currency: '', tz: '' });
  }

  /* [16] 读完整的值，避免截掉末尾币种代码。 */
  {
    const labR = mkEl('span', { text: '国家/地区' });
    const selR = mkEl('select', { options: [{ textContent: 'x'.repeat(200) }], selectedIndex: 0 });
    const { sb } = makeProfileSandbox([labR, selR]);
    eq('[16] 读完整文字', sb.readTriple().region.length, 200);
  }

  {
    const outside = mkEl('select', { attrs: { 'aria-label': 'Currency' } });
    const inside = mkEl('select', { attrs: { 'aria-label': 'Currency' } });
    const { sb } = makeProfileSandbox([inside], [outside]);
    ok('[16] 同名控件只取支付弹窗内的', sb.controlForLabel(/^Currency$/)?.el === inside);
  }

  /* [17] 源码守护：这几条是当初踩过的坑 */
  {
    ok('[17] setInput 优先走原型 setter', /Object\.getOwnPropertyDescriptor\(proto, 'value'\)/.test(SRC));
    ok('[17] 派发的是 bubbles 事件', /new Event\('input', \{ bubbles: true \}\)/.test(SRC));
    ok('[17] 时区认 role=button + aria-haspopup=dialog', /\[aria-haspopup="dialog"\]/.test(SRC));
    ok('[17] controlForLabel 先处理「标签在控件里」', /controls\.find\(\(el\) => el\.contains\(lab\)\)/.test(SRC));
    ok('[17] readTriple 对 select 读 options[selectedIndex]', /options\[c\.el\.selectedIndex\]/.test(SRC));
    ok('[17] anyDialogLeft 要求高度 > 120', /height \|\| 0\) > 120/.test(SRC));
  }

  /* -------------------------------------------------------------- 报告 */
  console.log('');
  if (failures.length) {
    for (const f of failures) console.log('✗ ' + f);
    console.log('');
  }
  console.log(`06/billing.js 填表层：${pass} 过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
}

main();
