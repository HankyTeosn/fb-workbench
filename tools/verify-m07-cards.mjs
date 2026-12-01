/* 06/billing.js 的「读账户现状」这几个函数
 *
 *   cardEntries   —— 页面上有哪几张卡、尾号多少、哪张是默认
 *   unpaidBalance —— 这个户有没有欠款没付
 *   readTriple    —— 回读国家 / 货币 / 时区三格当前的值
 *
 * 错了都不报错，只会做错事：
 *   - cardEntries 把两张卡的容器搞混 → 「设为默认」设在错的卡上
 *   - unpaidBalance 把说明文字当欠款 → 一个本来能用的户被跳过
 *   - readTriple 读错格子 → 后面 tripleOk 判成「设好了」，实际还是页面默认
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06/billing.js'), 'utf8');

let assertions = 0;
let failures = 0;
function ok(name, cond, detail) {
  assertions++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail === undefined ? '' : '    ' + detail)); }
}
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !a.tagName && !b.tagName) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return false;
}
function fmtv(v) {
  if (v && v.tagName) return '<' + v.tagName.toLowerCase() + '>';
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}
function check(name, got, want) {
  assertions++;
  if (same(got, want)) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + '\n      期望 ' + fmtv(want) + '\n      实际 ' + fmtv(got)); }
}

/* ---------- 假 DOM ---------- */
function mkEl(tag, o) {
  o = o || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    _text: o.text === undefined ? '' : String(o.text),
    _children: [],
    _attrs: o.attrs || {},
    _style: Object.assign({ visibility: 'visible', display: 'block', opacity: '1' }, o.style),
    _rect: o.rect || { left: 10, top: 10, width: 120, height: 30 },
    parentElement: null,
    get children() { return el._children; },
    get textContent() { return el._text + el._children.map((c) => c.textContent).join(''); },
    set textContent(v) { el._text = String(v); el._children = []; },
    get innerText() { return el.textContent; },
    getBoundingClientRect() { return el._rect; },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(el._attrs, n) ? el._attrs[n] : null; },
    setAttribute(n, v) { el._attrs[n] = String(v); },
    appendChild(c) { c.parentElement = el; el._children.push(c); return c; },
    querySelectorAll(sel) {
      const hits = [];
      const wantTags = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const hit = (n) => wantTags.some((s) => {
        if (s.startsWith('[')) {
          const inner = s.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq < 0) return n.getAttribute(inner) != null;
          return String(n.getAttribute(inner.slice(0, eq))) === inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        }
        return n.tagName === s.toUpperCase();
      });
      const walk = (n) => n._children.forEach((c) => { if (hit(c)) hits.push(c); walk(c); });
      walk(el);
      return hits;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
  };
  return el;
}

function mkDoc(nodes) {
  const body = mkEl('body');
  nodes.forEach((n) => body.appendChild(n));
  return {
    body: body,
    querySelectorAll(sel) { return body.querySelectorAll(sel); },
    querySelector(sel) { return body.querySelector(sel); },
    getElementById() { return null; },
  };
}

const getComputedStyle = (el) => el._style;

/* ---------- 切函数 ---------- */
function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

const BODY = [
  sliceFn('function visible('),
  sliceFn('function hasOtherTail('),
  sliceFn('function cardEntries('),
  sliceFn('function unpaidBalance('),
].join('\n');

function boot(nodes) {
  const doc = mkDoc(nodes || []);
  const api = new Function('document', 'getComputedStyle', 'norm', BODY +
    '\nreturn { visible, cardEntries, unpaidBalance };'
  )(doc, getComputedStyle, (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return { api, doc };
}

/* ================= [1] cardEntries ================= */

console.log('[1] 读卡片');
{
  /* 一张卡：容器里带「默认」，叶子是尾号 */
  const card = mkEl('div', { text: '默认支付方式 · ' });
  const tail = mkEl('span', { text: 'Visa ·· 4242' });
  card.appendChild(tail);
  const { api } = boot([card]);
  const list = api.cardEntries();
  check('[1] 认出这张卡', list.length, 1);
  check('[1] 尾号取后四位', list[0].tail, '4242');
  /* 外层容器（文字含子节点）与叶子 span 会各命中一次，同尾号去重后留下先来的那条（外层）。
     真实 DOM 也是这样：cardEntries 按「同尾号保留信息更全的」处理。 */
  check('[1] 记下的文字是整块（外层先被命中）', list[0].text, '默认支付方式 · Visa ·· 4242');
  check('[1] 认出是默认卡', list[0].isDefault, true);
}
{
  /* 两张卡，各包三层，免得爬到 body 把别人的「默认」算进来 */
  function wrap3(inner, headText) {
    let node = mkEl('div', { text: headText || '' });
    node.appendChild(inner);
    for (let i = 0; i < 3; i++) {
      const up = mkEl('div');
      up.appendChild(node);
      node = up;
    }
    return node;
  }
  const c1 = wrap3(mkEl('span', { text: 'Mastercard ·· 1111' }), 'Mastercard · ');
  const c2 = wrap3(mkEl('span', { text: 'Visa ·· 9999' }), '默认 到期日 12/28 · ');
  const { api } = boot([c1, c2]);
  const list = api.cardEntries();
  check('[1] 两张卡都认出来', list.map((x) => x.tail), ['1111', '9999']);
  check('[1] 只有第二张是默认', list.map((x) => x.isDefault), [false, true]);
}
{
  /* 同一个尾号被外层容器与叶子各命中一次：只留一条，且要留带「默认」的那条 */
  const outer = mkEl('div', { text: '默认 · 到期日 01/29 · ' });
  const mid = mkEl('div', { text: 'Visa ·· 4242 · ' });
  const leaf = mkEl('span', { text: 'Visa ·· 4242' });
  outer.appendChild(mid);
  mid.appendChild(leaf);
  const { api } = boot([outer]);
  const list = api.cardEntries();
  check('[1] 同尾号只留一条', list.length, 1);
  check('[1] 留下的是信息更全（带默认）的那条', list[0].isDefault, true);
}
{
  /* 没有卡 */
  const { api } = boot([mkEl('div', { text: '这里没有卡片' })]);
  check('[1] 页面上没卡时给空数组', api.cardEntries(), []);
}
{
  /* 星号与圆点两种写法都认 */
  const a = mkEl('span', { text: 'Visa •••• 1234' });
  const b = mkEl('span', { text: 'Visa **** 5678' });
  const { api } = boot([a, b]);
  check('[1] • 与 * 两种掩码都认', api.cardEntries().map((x) => x.tail), ['1234', '5678']);
}
{
  /* codex 复核的 P1：两张卡同挂在一个共用的「支付方式」面板里（真实页面必然如此）。
     那个面板的文字同时有「默认」和两张卡号 —— 上爬进去就会把两张都判成默认卡。
     原来的测试给每张卡单独包三层，正好绕过了这一层。 */
  const shared = mkEl('div', { text: '支付方式 · 默认 ' });
  const a = mkEl('div', { text: 'Mastercard · ' });
  a.appendChild(mkEl('span', { text: 'Mastercard ·· 1111' }));
  const b = mkEl('div', { text: '默认 到期日 12/28 · ' });
  b.appendChild(mkEl('span', { text: 'Visa ·· 9999' }));
  shared.appendChild(a);
  shared.appendChild(b);
  const { api } = boot([shared]);
  const list = api.cardEntries();
  check('[1] 共享容器里的两张卡都认出来', list.map((x) => x.tail), ['1111', '9999']);
  check('[1] 共享容器的「默认」不能把两张都算成默认', list.map((x) => x.isDefault), [false, true]);
}

/* ================= [2] unpaidBalance ================= */

console.log('[2] 有没有欠款');
{
  /* 弹窗里有「支付」按钮 + 「未支付」字样 → 返回那个弹窗 */
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '你有未支付的金额 ' });
  const btn = mkEl('div', { attrs: { role: 'button' }, text: '支付' });
  dlg.appendChild(btn);
  const { api } = boot([dlg]);
  check('[2] 弹窗里有支付按钮且提到未支付 → 认定有欠款', api.unpaidBalance(), dlg);
}
{
  /* 弹窗里只有支付按钮，没有欠款字样 → 不算 */
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '添加支付方式 ' });
  dlg.appendChild(mkEl('div', { attrs: { role: 'button' }, text: '支付' }));
  const { api } = boot([dlg]);
  check('[2] 只有支付按钮、没提欠款 → 不算', api.unpaidBalance(), null);
}
{
  /* 正文里写着「未结余额 12.34」→ true */
  const { api } = boot([mkEl('div', { text: '未结余额 12.34 美元' })]);
  check('[2] 正文里未结余额 > 0 → true', api.unpaidBalance(), true);
}
{
  const { api } = boot([mkEl('div', { text: '未结余额 0.00 美元' })]);
  check('[2] 未结余额是 0 → null', api.unpaidBalance(), null);
}
{
  /* 说明文字里带「当你的应付余额达到…」不该被当成欠款 */
  const { api } = boot([mkEl('div', { text: '当你的应付余额达到 100 美元时，我们会自动扣款' })]);
  check('[2] 说明文字里的「应付余额达到 100」不算欠款', api.unpaidBalance(), null);
}
{
  /* 但真的写着「应付余额 12.34」还是要认 */
  const { api } = boot([mkEl('div', { text: '应付余额 12.34 美元' })]);
  check('[2] 真写「应付余额 12.34」时仍算欠款', api.unpaidBalance(), true);
}
{
  const { api } = boot([mkEl('div', { text: '应付余额超过 50 美元时会暂停投放' })]);
  check('[2] 「应付余额超过 50」也算说明文字', api.unpaidBalance(), null);
}
{
  /* codex 复核的 P3：同一句说明的另外两种写法 */
  const { api } = boot([mkEl('div', { text: '应付余额：达到 100 美元时自动扣款' })]);
  check('[2] 「应付余额：达到 100」也不算欠款', api.unpaidBalance(), null);
}
{
  const { api } = boot([mkEl('div', { text: '应付余额累积达到 100 美元时自动扣款' })]);
  check('[2] 「应付余额累积达到 100」也不算欠款', api.unpaidBalance(), null);
}
{
  /* codex 复核的 P5：账单页到处都是「支付设置」这种按钮，它不是欠款信号。
     这条只测「按钮收紧」—— 正文里给的是新关键词「欠款」，
     所以只有按钮那条被回退时它才会红。 */
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '你有欠款' });
  dlg.appendChild(mkEl('div', { attrs: { role: 'button' }, text: '支付设置' }));
  const { api } = boot([dlg]);
  check('[2] 按钮写「支付设置」不算欠款信号', api.unpaidBalance(), null);
}
{
  /* 反过来：按钮是明确的行动词，正文只有旧的宽泛词「应付」。
     这条只测「正文关键词收紧」—— 单独回退按钮那条不会让它红。 */
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '支付方式管理 · 应付余额说明' });
  dlg.appendChild(mkEl('div', { attrs: { role: 'button' }, text: '去支付' }));
  const { api } = boot([dlg]);
  check('[2] 正文只有「应付」这种宽泛说法时不算欠款', api.unpaidBalance(), null);
}
{
  /* 但「去支付」是明确的行动词 */
  const dlg = mkEl('div', { attrs: { role: 'dialog' }, text: '你有欠款' });
  dlg.appendChild(mkEl('div', { attrs: { role: 'button' }, text: '去支付' }));
  const { api } = boot([dlg]);
  check('[2] 按钮写「去支付」+ 欠款字样 → 认定有欠款', api.unpaidBalance(), dlg);
}
{
  const { api } = boot([mkEl('div', { text: '未支付余额：1,234.56' })]);
  check('[2] 带千分位也能读出来', api.unpaidBalance(), true);
}
{
  const dlgHidden = mkEl('div', { attrs: { role: 'dialog' }, text: '你有未支付的金额', style: { display: 'none' } });
  dlgHidden.appendChild(mkEl('div', { attrs: { role: 'button' }, text: '支付' }));
  const { api } = boot([dlgHidden]);
  check('[2] 弹窗不可见时不算', api.unpaidBalance(), null);
}

/* ================= [3] 源码守护 ================= */

console.log('[3] 源码守护');
{
  ok('[3] cardEntries 往上最多找 5 层', /i < 5 && box\.parentElement/.test(SRC));
  ok('[3] cardEntries 遇到「默认/到期日」就停', /默认\|到期日\|Set as default\|Default/.test(SRC));
  ok('[3] 同尾号重复时保留带默认的那条', /if \(!old\.isDefault && rec\.isDefault\) out\[seen\[tail\] - 1\] = rec;/.test(SRC));
  ok('[3] unpaidBalance 只认弹窗里有支付按钮 + 明确欠款字样', /hasPay && \/未支付\|欠款\|待支付\|balance due\/i\.test\(dt\)/.test(SRC));
  ok('[3] unpaidBalance 要求金额大于 0', /if \(n > 0\) return true;/.test(SRC));
  ok('[3] readTriple 的 select 读 selectedOptions 而不是 textContent', /ctrl\.kind === 'select'\s*\n?\s*\? String\(\(c\.el\.options\[c\.el\.selectedIndex\] \|\| \{\}\)\.textContent \|\| ''\)/.test(SRC) || /c\.el\.options\[c\.el\.selectedIndex\]/.test(SRC));
}

console.log('');
if (failures) {
  console.log(`✗ 06 读账户现状：${failures} 项失败（${assertions - failures} 过 / ${failures} 失败）`);
  process.exit(1);
}
console.log(`✓ 06 读账户现状全部通过（${assertions} 项）`);
