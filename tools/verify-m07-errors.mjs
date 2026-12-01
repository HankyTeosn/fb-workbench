/*
  verify-m07-errors.mjs · 绑卡的「读页面提示」这几块

  绑卡失败时，用户看到的全部信息来自这里：

    fail('保存失败')  →  '保存失败（页面提示：卡号无效；请检查安全码）'

  读错的表现，用户完全无法自救：
    - visibleErrorText 把整个弹窗的文字都算成错误 → 提示变成一大坨条款
    - 反过来一条都读不到 → 只显示「保存失败」，用户不知道该改哪
    - 把「安全可靠地保存」这类固定文案当错误 → 每次失败都带上它
    - waitFor 把 fn 抛的错当「还没好」→ 一直等到超时，慢且没信息
    - saveSuccessTip 认不出成功 → 卡其实存上了，日志写「失败」，用户重试就存两张
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '06', 'billing.js'), 'utf8');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail)); }
}
function check(name, got, want) {
  const same = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
    }
    return false;
  };
  if (same(got, want)) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

/* ---------- 切源码 ---------- */
function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('源码里找不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}
function sliceConst(name) {
  const at = SRC.indexOf('const ' + name + ' ');
  if (at < 0) throw new Error('找不到常量：' + name);
  const end = SRC.indexOf('\n', at);
  return SRC.slice(at, end + 1);
}

/* ---------- 假 DOM ---------- */
let order = 0;
function mkEl(tag, o) {
  o = o || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    _attrs: o.attrs || {},
    _text: o.text === undefined ? '' : o.text,
    _children: [],
    _style: Object.assign({ visibility: 'visible', display: 'block', opacity: '1' }, o.style),
    _rect: o.rect || { left: 10, top: 10, width: 120, height: 30 },
    _order: ++order,
    parentElement: null,
    _listeners: [],
    _clicks: 0,
    get children() { return el._children; },
    get textContent() {
      return el._children.length ? el._text + el._children.map((c) => c.textContent).join('') : el._text;
    },
    set textContent(v) { el._text = String(v == null ? '' : v); el._children = []; },
    getBoundingClientRect() { return el._rect; },
    /* verifyPayDialog 的兜底那一路读的是 innerText 不是 textContent
       （06/billing.js:481，页面里藏着的模板文案会污染 textContent）。假元素得给这个口。 */
    get innerText() { return el.textContent; },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(el._attrs, n) ? el._attrs[n] : null; },
    setAttribute(n, v) { el._attrs[n] = String(v); },
    appendChild(c) { c.parentElement = el; el._children.push(c); return c; },
    contains(n) { for (let p = n; p; p = p.parentElement) if (p === el) return true; return false; },
    closest(sel) { for (let p = el; p; p = p.parentElement) if (matchOne(p, sel)) return p; return null; },
    focus() {},
    scrollIntoView() {},
    click() { el._clicks++; },
    addEventListener(t, fn) { el._listeners.push([t, fn]); },
    querySelectorAll(sel) {
      const out = [];
      (function walk(n) { n._children.forEach((c) => { if (matchOne(c, sel)) out.push(c); walk(c); }); })(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
  };
  return el;
}

function matchOne(el, sel) {
  return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((s) => {
    let rest = s;
    const m = /^([a-zA-Z]+)?/.exec(rest);
    const tag = m && m[1];
    rest = rest.slice(tag ? tag.length : 0);
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    const attrs = rest.match(/\[[^\]]+\]/g) || [];
    for (const a of attrs) {
      const inner = a.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq < 0) { if (el.getAttribute(inner) == null) return false; }
      else {
        const k = inner.slice(0, eq).trim();
        const v = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        if (String(el.getAttribute(k)) !== v) return false;
      }
    }
    const starred = rest.replace(/\[[^\]]+\]/g, '').trim();
    if (starred === '*' && !attrs.length) return true;
    return !starred || starred === '*';
  });
}

function mkDoc(nodes) {
  const root = mkEl('body');
  nodes.forEach((n) => root.appendChild(n));
  return {
    body: root,
    querySelectorAll(sel) {
      const out = [];
      if (matchOne(root, sel)) out.push(root);
      (function walk(n) { n._children.forEach((c) => { if (matchOne(c, sel)) out.push(c); walk(c); }); })(root);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    getElementById() { return null; },
    createElement(t) { return mkEl(t); },
  };
}

const getComputedStyle = (el) => el._style;

/* ---------- 拼沙箱 ---------- */
/* sleep 与 norm 是箭头函数常量，从参数注入；async 函数要连 async 一起切 */
function sliceAny(name) {
  const a = SRC.indexOf('async function ' + name + '(');
  const b = SRC.indexOf('function ' + name + '(');
  const at = a >= 0 ? a : b;
  if (at < 0) throw new Error('源码里找不到函数：' + name);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

/* dismissSaveSuccess 第一件事就是 dismissVerifyPay（06/billing.js:513）：
   验证弹窗里也写着「支付卡保存成功」，得先按它自己的样子收掉，别拿去找「完成」。
   这两个函数都要切进来，只切 dismissSaveSuccess 会在运行时抛 ReferenceError。 */
const FN = [
  'visible', 'findByText', 'waitFor',
  'visibleErrorText', 'fail', 'saveSuccessTip',
  'verifyPayDialog', 'dismissVerifyPay', 'dismissSaveSuccess',
].map(sliceAny).join('\n');

const BODY = [
  sliceConst('ERR_RE'),
  sliceConst('SAVE_OK_RE'),
  sliceConst('VERIFY_PAY_RE'),
  sliceConst('CARD_VERIFY_RE'),
  sliceConst('isVerifyDialog'),
  FN,
  '\nreturn { visible, visibleErrorText, fail, waitFor, saveSuccessTip, verifyPayDialog, dismissVerifyPay, dismissSaveSuccess, ERR_RE };',
].join('\n');

function mkEnv(o) {
  o = o || {};
  const doc = mkDoc(o.nodes || []);
  let clock = 1000;
  const sleeps = [];
  const notes = [];
  const clicked = [];
  const api = new Function(
    'document', 'getComputedStyle', 'Date', 'sleep', 'clickable', 'norm',
    BODY
  )(
    doc, getComputedStyle,
    { now: () => clock },
    (ms) => { sleeps.push(ms); clock += (ms || 0); return Promise.resolve(); },
    (el) => { clicked.push(el); },
    (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  );
  return { api, doc, sleeps, notes, clicked, tick: (ms) => { clock += ms; } };
}

/* ================= [1] visibleErrorText ================= */
console.log('\n[1] 读页面上的错误提示');
{
  /* 一条末端文案 + 一个容器（容器有子元素，不算） */
  const box = mkEl('div', { text: '' });
  const leaf = mkEl('div', { text: '卡号无效' });
  box.appendChild(leaf);
  const env = mkEnv({ nodes: [box] });
  check('[1] 只收末端节点的错误文案', env.api.visibleErrorText(), '卡号无效');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '保存失败，请检查安全码' })] });
  check('[1] 命中一条就返回它', env.api.visibleErrorText(), '保存失败，请检查安全码');
}
{
  const env = mkEnv({ nodes: [
    mkEl('div', { text: '卡号无效' }),
    mkEl('div', { text: '安全码必填' }),
    mkEl('div', { text: '第三个错误不该出现' }),
  ] });
  check('[1] 最多收两条（弹窗文字太长会把面板挤爆）', env.api.visibleErrorText(), '卡号无效；安全码必填');
}
{
  const env = mkEnv({ nodes: [
    mkEl('div', { text: '卡号无效' }),
    mkEl('div', { text: '卡号无效' }),
  ] });
  check('[1] 同样的文案只留一次', env.api.visibleErrorText(), '卡号无效');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '一经设置便无法更改' })] });
  check('[1] 固定条款文案不算错误', env.api.visibleErrorText(), '');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '安全可靠地保存你的付款信息' })] });
  check('[1] 「安全可靠地保存」不算错误', env.api.visibleErrorText(), '');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '按城市、国家或地区设置' })] });
  check('[1] 「按城市、国家」不算错误', env.api.visibleErrorText(), '');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '错' })] });
  check('[1] 太短的不收（不足 3 字）', env.api.visibleErrorText(), '');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '错误'.repeat(60) })] });
  check('[1] 太长的不收（超过 90 字）', env.api.visibleErrorText(), '');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '卡号无效', rect: { left: 0, top: 0, width: 0, height: 0 } })] });
  check('[1] 不可见的节点不收', env.api.visibleErrorText(), '');
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '全部设置正确' })] });
  check('[1] 没有错误字样时返回空串', env.api.visibleErrorText(), '');
}

/* ================= [2] fail() ================= */
console.log('\n[2] 拼错误消息');
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '卡号无效' })] });
  const e = env.api.fail('保存失败');
  check('[2] 把页面提示拼进消息', e.message, '保存失败（页面提示：卡号无效）');
}
{
  const env = mkEnv({ nodes: [] });
  const e = env.api.fail('保存失败');
  check('[2] 没有页面提示时只留原话', e.message, '保存失败');
}

/* ================= [3] waitFor ================= */
console.log('\n[3] 轮询等待');
{
  const env = mkEnv();
  let n = 0;
  const v = await env.api.waitFor(() => { n++; return '好了'; });
  check('[3] 第一次就有值直接返回', v, '好了');
  check('[3] 不睡', env.sleeps.length, 0);
}
{
  const env = mkEnv();
  let n = 0;
  const v = await env.api.waitFor(() => { n++; return n >= 3 ? '出现了' : null; });
  check('[3] 前两次没有、第三次有', v, '出现了');
  check('[3] 每次等 180ms', env.sleeps, [180, 180]);
}
{
  const env = mkEnv();
  const v = await env.api.waitFor(() => null, 300);
  check('[3] 超时返回 null', v, null);
  ok('[3] 超时前一直在试（300ms 里两次）', env.sleeps.length === 2, '睡了 ' + env.sleeps.length + ' 次');
}
{
  const env = mkEnv();
  let n = 0;
  const v = await env.api.waitFor(() => { n++; if (n === 1) throw new Error('还没渲染完'); return 'ok'; });
  check('[3] fn 抛错当成「还没有」，不中断', v, 'ok');
}
{
  const env = mkEnv();
  const v = await env.api.waitFor(() => null);
  ok('[3] 默认等 8000ms（每 180ms 一次，约 44 次）',
    v === null && env.sleeps.length >= 44 && env.sleeps.length <= 45,
    '睡了 ' + env.sleeps.length + ' 次');
}

/* ================= [4] saveSuccessTip ================= */
console.log('\n[4] 认保存成功');
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '卡已保存成功 ·· 4242' });
  const env = mkEnv({ nodes: [dlg] });
  const tip = env.api.saveSuccessTip();
  check('[4] 弹窗里的成功提示', tip && tip.text, '卡已保存成功 ·· 4242');
  check('[4] 保存回执解析尾号', env.api.saveSuccessTip('4242').tail, '4242');
  check('[4] 本次尾号匹配', env.api.saveSuccessTip('4242').tailMatches, true);
  check('[4] 他卡尾号不匹配', env.api.saveSuccessTip('1111').tailMatches, false);
}
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '保存成功 Visa ·· 4242 MasterCard ·· 1111' });
  const env = mkEnv({ nodes: [dlg] });
  check('[4] 同一提示混入多个尾号不当作匹配回执', env.api.saveSuccessTip('4242').tailMatches, false);
}
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '请填写卡号' });
  const loose = mkEl('div', { text: '已添加到你的账户' });
  const env = mkEnv({ nodes: [dlg, loose] });
  const tip = env.api.saveSuccessTip();
  check('[4] 弹窗里没有时在 div 里兜底找', tip && tip.text, '已添加到你的账户');
  check('[4] 缺尾号不算匹配回执', env.api.saveSuccessTip('4242').tailMatches, false);
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '请填写卡号' })] });
  check('[4] 都没有时给 null', env.api.saveSuccessTip(), null);
}
{
  const big = mkEl('div', { text: '已添加到你的账户' });
  for (let i = 0; i < 7; i++) big.appendChild(mkEl('span', { text: 'x' }));
  const env = mkEnv({ nodes: [big] });
  check('[4] div 里子元素超过 6 个的兜底不算（那是个整块容器）', env.api.saveSuccessTip(), null);
}
{
  const env = mkEnv({ nodes: [mkEl('div', { text: '已添加到你的账户' + '很长的说明'.repeat(40) })] });
  check('[4] div 里超过 200 字的不算', env.api.saveSuccessTip(), null);
}

/* ================= [5] dismissSaveSuccess ================= */
console.log('\n[5] 关掉成功提示');
{
  const env = mkEnv({ nodes: [] });
  const r = await env.api.dismissSaveSuccess((m) => env.notes.push(m));
  check('[5] 没有成功提示时返回 false', r, false);
  check('[5] 不点任何东西', env.clicked.length, 0);
  check('[5] 不写日志', env.notes, []);
}
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '卡已保存成功 ·· 4242' });
  const btn = mkEl('button', { text: '完成' });
  dlg.appendChild(btn);
  const env = mkEnv({ nodes: [dlg] });
  const r = await env.api.dismissSaveSuccess((m) => env.notes.push(m));
  check('[5] 找到提示返回 true', r, true);
  check('[5] 点了「完成」', env.clicked.length, 1);
  check('[5] 日志带尾号与按钮名', env.notes[0], '保存成功（尾号 4242），点了「完成」');
}
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '保存成功 ·· 4242' });
  dlg.appendChild(mkEl('button', { text: '完成' }));
  const env = mkEnv({ nodes: [dlg] });
  await env.api.dismissSaveSuccess((m) => env.notes.push(m), '1111');
  check('[5] 他卡回执仍关闭避免挡住下一户', env.clicked.length, 1);
  ok('[5] 他卡回执关闭日志不宣称本次保存成功', /未匹配/.test(env.notes[0]) && !/保存成功/.test(env.notes[0]));
}
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '已添加到你的账户' });
  const env = mkEnv({ nodes: [dlg] });
  const r = await env.api.dismissSaveSuccess((m) => env.notes.push(m));
  check('[5] 没有「完成」按钮也返回 true', r, true);
  check('[5] 日志说明没找到按钮', env.notes[0], '保存成功，没找到「完成」按钮');
}

/* 验证弹窗优先：它里面也写着「保存成功」，先按它自己的样子收掉（06/billing.js:513），
   否则会去点「完成」，用户以为完事了，卡其实还卡在验证里。 */
{
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '验证支付方式 ·· 4242' });
  const close = mkEl('button', { attrs: { 'aria-label': '关闭' }, text: '' });
  dlg.appendChild(close);
  const env = mkEnv({ nodes: [dlg] });
  const r = await env.api.dismissSaveSuccess((m) => env.notes.push(m));
  /* 假 DOM 里点了 × 弹窗也不会真消失，所以 dismissVerifyPay 返回 false，
     流程继续往下走成功提示那一路——但那条路也认不出「验证支付方式」，
     最终返回 false。这就是源码的诚实行为：收不干净不能报成功。 */
  check('[5] 弹窗关不掉时不谎称成功', r, false);
  check('[5] 点的是验证弹窗的 ×', env.clicked.length, 1);
  check('[5] 点到的就是那个 ×', env.clicked[0] === close, true);
  check('[5] 日志说清是「要求验证这张卡」', env.notes[0], '页面要求验证这张卡（尾号 4242），点了 × 但弹窗还在');
}

/* ================= [6] 源码守护 ================= */
console.log('\n[6] 源码守护');
{
  ok('[6] 错误文案要排除条款文字', /一经设置便无法更改/.test(SRC));
  ok('[6] 只收末端节点', /if \(el\.children\.length > 0\) continue;/.test(SRC));
  ok('[6] 最多两条', /hits\.length >= 2/.test(SRC));
  ok('[6] 长度上限 90', /t\.length > 90/.test(SRC));
  ok('[6] waitFor 里 fn 抛错当 null', /catch \(e\) \{ v = null; \}/.test(SRC));
  ok('[6] 轮询间隔 180ms', /await sleep\(180\)/.test(SRC));
  ok('[6] 成功提示先在弹窗里找', /\[role="alertdialog"\]'\)\)\.filter\(visible\)/.test(SRC));
  ok('[6] 兜底 div 子元素上限 6', /e\.children\.length > 6/.test(SRC));
}

console.log('\n' + (fails.length ? '✗ 绑卡错误读取：' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）' : '✓ 绑卡错误读取全部通过（' + pass + ' 过 / 0 失败）'));
process.exit(fails.length ? 1 : 0);
