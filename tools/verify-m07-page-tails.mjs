/* 06/billing.js 的两个「把这一页看一遍」的小件
 *
 *   pageCardTails  —— 这一页出现过哪些卡尾号（「对照已用卡」那一栏的依据）
 *   findCloseButton —— 在当前容器里找那个 × ，用来关掉堆着的弹窗
 *
 * 错了都不报错，只会做错事：
 *   - pageCardTails 认裸四位数字 → 金额、日期、编号尾巴全被当成卡尾号，
 *     于是「这几张分不清」变成永远分不清，用户永远不敢删
 *   - pageCardTails 漏掉掩码写法 → 明明页面上有这张卡，却说没有
 *   - findCloseButton 把「保存」认成关闭 → 该关的弹窗没关，反而把改动提交了
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06/billing.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
  console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail));
}
function check(name, got, want) {
  const same = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (a && b && typeof a === 'object' && typeof b === 'object' && !a.tagName && !b.tagName) {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
    }
    return false;
  };
  if (same(got, want)) { pass++; console.log('  ✓ ' + name); return; }
  fails.push(name);
  console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got));
}

/* ---------- 切源码 ---------- */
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

/* ---------- 假 DOM ---------- */
function mkEl(tag, o) {
  o = o || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    _text: o.text === undefined ? '' : String(o.text),
    _children: [],
    _attrs: o.attrs || {},
    _style: Object.assign({ visibility: 'visible', display: 'block', opacity: '1' }, o.style),
    _rect: o.rect || { left: 10, top: 10, width: 200, height: 40 },
    parentElement: null,
    get children() { return el._children; },
    get textContent() { return el._text + el._children.map((c) => c.textContent).join(''); },
    set textContent(v) { el._text = String(v); el._children = []; },
    get innerText() { return el.textContent; },
    getBoundingClientRect() { return el._rect; },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(el._attrs, n) ? el._attrs[n] : null; },
    setAttribute(n, v) { el._attrs[n] = String(v); },
    appendChild(c) { c.parentElement = el; el._children.push(c); return c; },
    closest(sel) { let p = el.parentElement; while (p) { if (p._matches(sel)) return p; p = p.parentElement; } return null; },
    _matches(sel) {
      return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((s) => {
        if (s.startsWith('[')) {
          const inner = s.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq < 0) return el.getAttribute(inner) != null;
          return String(el.getAttribute(inner.slice(0, eq))) === inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        }
        return el.tagName === s.toUpperCase();
      });
    },
    querySelectorAll(sel) {
      const hits = [];
      const walk = (n) => n._children.forEach((c) => { if (c._matches(sel)) hits.push(c); walk(c); });
      walk(el);
      return hits;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
  };
  return el;
}

function mkDoc(nodes) {
  const body = mkEl('body');
  (nodes || []).forEach((n) => body.appendChild(n));
  return {
    body,
    querySelectorAll(sel) { return body.querySelectorAll(sel); },
    querySelector(sel) { return body.querySelector(sel); },
    getElementById() { return null; },
  };
}

const getComputedStyle = (el) => el._style;
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

/* pageCardTails 里要调 rowCells 与 accountRows。
   rowCells 走真代码（它就是「哪些格子算一列」那条规则）；accountRows 桩掉——
   那是另一套「读账户表」的逻辑，有它自己的测试（verify-m07-unbound / verify-m07-cards）。 */
const BODY = [
  sliceFn('function visible('),
  sliceFn('function rowCells('),
  sliceFn('function pageCardTails('),
  sliceFn('function findCloseButton('),
].join('\n');

function boot(o) {
  o = o || {};
  const doc = mkDoc(o.nodes || []);
  const loc = o.location || { href: 'https://business.facebook.com/billing_hub/payment_settings', pathname: '/billing_hub/payment_settings' };
  const api = new Function(
    'document', 'getComputedStyle', 'norm', 'location', 'accountRows',
    BODY + '\nreturn { pageCardTails, findCloseButton, rowCells };'
  )(doc, getComputedStyle, norm, loc, o.accountRows || (() => []));
  return { api, doc, loc };
}

/* ================= [1] pageCardTails：认哪些写法 ================= */
console.log('\n[1] 认卡尾号');
{
  /* 三种掩码写法真站都出现过：·· 4242 / •••• 5175 / **** 1234 */
  const row1 = mkEl('tr', { attrs: { role: 'row' } });
  row1.appendChild(mkEl('td', { text: '11.19大黑-1 编号：3143280912544726 MasterCard ·· 4242' }));
  const row2 = mkEl('tr', { attrs: { role: 'row' } });
  row2.appendChild(mkEl('td', { text: '11.19大黑-2 VISA •••• 5175' }));
  const row3 = mkEl('tr', { attrs: { role: 'row' } });
  row3.appendChild(mkEl('td', { text: '11.19大黑-3 **** 1234' }));
  const { api } = boot({ nodes: [row1, row2, row3] });
  const r = api.pageCardTails();
  check('[1] 三行都数到了', r.rows, 3);
  check('[1] 三种掩码都能认出来', r.tails.map((t) => t.tail).sort(), ['1234', '4242', '5175']);
  check('[1] 每个尾号各一次', r.tails.map((t) => t.count), [1, 1, 1]);
}

console.log('\n[1b] 裸四位数字不算证据');
{
  /* 金额、日期、编号尾巴到处都是四位数。只认「前面带掩码符号」的那种，
     否则「这几张分不清」会变成永远分不清，老大永远不敢删卡。 */
  const row = mkEl('tr', { attrs: { role: 'row' } });
  row.appendChild(mkEl('td', { text: '花费 1234 元 2026-11-24 编号：3143280912544726' }));
  const { api } = boot({ nodes: [row] });
  const r = api.pageCardTails();
  check('[1b] 裸四位不记', r.tails, []);
}

console.log('\n[1c] 同一个尾号出现两次要记次数');
{
  const row1 = mkEl('tr', { attrs: { role: 'row' } });
  row1.appendChild(mkEl('td', { text: 'MasterCard ·· 4242' }));
  const row2 = mkEl('tr', { attrs: { role: 'row' } });
  row2.appendChild(mkEl('td', { text: 'VISA ·· 4242' }));
  const { api } = boot({ nodes: [row1, row2] });
  const r = api.pageCardTails();
  check('[1c] 一个尾号', r.tails.length, 1);
  check('[1c] 记到两次', r.tails[0].count, 2);
}

console.log('\n[1d] 表头那行不算（没有单元格）');
{
  const head = mkEl('tr', { attrs: { role: 'row' } });
  head.appendChild(mkEl('th', { text: '账户 ·· 9999' }));
  const body = mkEl('tr', { attrs: { role: 'row' } });
  body.appendChild(mkEl('td', { text: 'MasterCard ·· 4242' }));
  const { api } = boot({ nodes: [head, body] });
  const r = api.pageCardTails();
  check('[1d] 只数有 td 的那行', r.rows, 1);
  check('[1d] 表头里的尾号不算', r.tails.map((t) => t.tail), ['4242']);
}

console.log('\n[1e] 看不见的行不算');
{
  const shown = mkEl('tr', { attrs: { role: 'row' } });
  shown.appendChild(mkEl('td', { text: 'MasterCard ·· 4242' }));
  const hidden = mkEl('tr', { attrs: { role: 'row' }, style: { display: 'none' } });
  hidden.appendChild(mkEl('td', { text: 'VISA ·· 5175' }));
  const { api } = boot({ nodes: [shown, hidden] });
  const r = api.pageCardTails();
  check('[1e] 隐藏行不数', r.rows, 1);
  check('[1e] 隐藏行的尾号也不记', r.tails.map((t) => t.tail), ['4242']);
}

console.log('\n[1f] 详情页没有表格行：退回扫整页');
{
  /* 详情页没有 tr，卡尾号直接写在正文里。不兜这一手就永远说「页面上没卡」。 */
  const box = mkEl('div', { text: '支付方式 MasterCard ·· 4242 使用中' });
  const { api } = boot({ nodes: [box] });
  const r = api.pageCardTails();
  check('[1f] 没有表格行时 rows 是 0', r.rows, 0);
  check('[1f] 但整页文字照样扫出尾号', r.tails.map((t) => t.tail), ['4242']);
}

console.log('\n[1g] 顺带把账户行和地址带回去');
{
  const fakeRows = [{ id: '3143280912544726', name: '11.19大黑-1', unbound: false }];
  const { api } = boot({ nodes: [], accountRows: () => fakeRows });
  const r = api.pageCardTails();
  check('[1g] accounts 直接用 accountRows 的结果（省一次往返）', r.accounts, fakeRows);
  check('[1g] url 带上当前地址', r.url, 'https://business.facebook.com/billing_hub/payment_settings');
}

/* ================= [2] findCloseButton ================= */
console.log('\n[2] 找那个 ×');
{
  const dlg = mkEl('div');
  const btn = mkEl('div', { attrs: { role: 'button', 'aria-label': '关闭' } });
  dlg.appendChild(btn);
  const { api } = boot();
  check('[2] 按 aria-label 认出关闭键', api.findCloseButton(dlg), btn);
}
{
  const dlg = mkEl('div');
  const btn = mkEl('button', { text: '关闭' });
  dlg.appendChild(btn);
  const { api } = boot();
  check('[2] 按文字认出关闭键', api.findCloseButton(dlg), btn);
}
{
  const dlg = mkEl('div');
  const btn = mkEl('button', { text: '×' });
  dlg.appendChild(btn);
  const { api } = boot();
  check('[2] 裸 × 也算', api.findCloseButton(dlg), btn);
}
{
  const dlg = mkEl('div');
  const btn = mkEl('div', { attrs: { role: 'button', 'aria-label': 'Close' } });
  dlg.appendChild(btn);
  const { api } = boot();
  check('[2] 英文 Close 也算', api.findCloseButton(dlg), btn);
}
{
  /* 这是最要紧的一条：保存按钮排在关闭键前面，认错了就会把改动提交出去，
     而调用方还以为自己只是「关了个弹窗」。 */
  const dlg = mkEl('div');
  const save = mkEl('button', { text: '保存' });
  dlg.appendChild(save);
  const { api } = boot();
  check('[2] 只有「保存」时不许认成关闭', api.findCloseButton(dlg), null);
}
{
  const dlg = mkEl('div');
  const save = mkEl('button', { text: '保存' });
  const close = mkEl('button', { text: '关闭' });
  dlg.appendChild(save);
  dlg.appendChild(close);
  const { api } = boot();
  check('[2] 有保存也有关闭时取关闭那个', api.findCloseButton(dlg), close);
}
{
  const dlg = mkEl('div');
  const hidden = mkEl('button', { text: '关闭', style: { display: 'none' } });
  dlg.appendChild(hidden);
  const { api } = boot();
  check('[2] 看不见的关闭键不算', api.findCloseButton(dlg), null);
}
{
  const dlg = mkEl('div');
  const { api } = boot();
  check('[2] 空容器给 null', api.findCloseButton(dlg), null);
}
{
  /* 「关闭弹窗并保存」这种长文案不能被当成关闭键——它其实会提交。 */
  const dlg = mkEl('div');
  const btn = mkEl('button', { text: '关闭弹窗并保存修改' });
  dlg.appendChild(btn);
  const { api } = boot();
  check('[2] 「关闭并保存」这种长文案不算纯关闭键', api.findCloseButton(dlg), null);
}

/* ================= [3] 源码守护 ================= */
console.log('\n[3] 源码守护');
{
  const p = sliceFn('function pageCardTails(');
  ok('[3] 尾号只认带掩码的', /\[·•\*\]\{2,\}\\s\*\(\\d\{4\}\)/.test(p));
  ok('[3] 四位后面不许再接数字（金额 12345 不能截成 1234）', /\(\?!\\d\)/.test(p));
  ok('[3] 表头那行按单元格数排除', /if \(!rowCells\(tr\)\.length\) return;/.test(p));
  ok('[3] 没有表格行时退回扫整页', /if \(!rows\) scan\(document\.body/.test(p));

  const c = sliceFn('function findCloseButton(');
  ok('[3] 关闭键文案是整串匹配（不是包含）', /\^\(\?:关闭\|關閉\|Close\|Dismiss\|×\|✕\|✖\)\$/i.test(c));
}

console.log('');
if (fails.length) {
  console.log('✗ ' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✓ 读页尾号与关闭键全部通过（' + pass + ' 项）');
