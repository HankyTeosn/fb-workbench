/* 06/billing.js 的 setDefaultCard —— 把新加的卡设成默认
 *
 * 为什么单独测：绑完一张卡之后，「这张卡是不是默认」决定后面扣款走哪张。
 * 设错了不报错，只会安静地扣到另一张卡上。
 *
 * 七个分支：
 *   1) 页面上找不到这个尾号      → 不动作、报一句
 *   2) 已经是默认                → 零点击直接 true
 *   3) 找不到「更多选项」        → 不动作、报一句
 *   4) 「更多选项」在这张卡内部  → 用 hit.box 找，不是满页找
 *   5) 菜单里没有「设为默认」    → 关掉菜单（不关会挡住后续）、false
 *   6) 点完页面标记变了          → true
 *   7) 点完页面标记没变          → false + 让人手工确认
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
function check(name, got, want) {
  assertions++;
  if (got === want) { console.log('  ✓ ' + name); return; }
  /* 元素不能 JSON.stringify（parentElement 成环），比引用够了 */
  if (got && want && got.tagName && want.tagName) {
    failures++;
    console.log('  ✗ ' + name + '\n      期望 <' + want.tagName.toLowerCase() + '> 实际 <' + got.tagName.toLowerCase() + '>');
    return;
  }
  let g;
  let w;
  try { g = JSON.stringify(got); } catch (e) { g = '<不可序列化>'; }
  try { w = JSON.stringify(want); } catch (e) { w = '<不可序列化>'; }
  if (g === w) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + '\n      期望 ' + w + '\n      实际 ' + g); }
}
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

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
    _role: o.role || '',
    parentElement: null,
    get children() { return el._children; },
    get textContent() { return el._text + el._children.map((c) => c.textContent).join(''); },
    set textContent(v) { el._text = String(v); el._children = []; },
    get innerText() { return el.textContent; },
    getBoundingClientRect() { return el._rect; },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(el._attrs, n) ? el._attrs[n] : null; },
    setAttribute(n, v) { el._attrs[n] = String(v); },
    appendChild(c) { c.parentElement = el; el._children.push(c); return c; },
    /* 源码里用 contains 判「这个菜单项属于哪张卡」，假 DOM 必须也有 */
    contains(other) {
      if (!other) return false;
      if (other === el) return true;
      return el._children.some((c) => c.contains && c.contains(other));
    },
    removeChild(c) {
      const i = el._children.indexOf(c);
      if (i >= 0) el._children.splice(i, 1);
      c.parentElement = null;
    },
    querySelectorAll(sel) {
      const hits = [];
      const want = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const hit = (n) => want.some((s) => {
        if (s.startsWith('[')) {
          const inner = s.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq < 0) return n.getAttribute(inner) != null;
          return String(n.getAttribute(inner.slice(0, eq))) === inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        }
        /* div[role="radio"] 这类合写的暂不支持，返 false 即可（真实现也扫不到它） */
        if (/\[/.test(s)) return false;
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
  (nodes || []).forEach((n) => body.appendChild(n));
  return {
    body: body,
    documentElement: mkEl('html'),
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
  sliceFn('function findByText('),
  sliceFn('async function waitFor('),
  sliceFn('function hasOtherTail('),
  sliceFn('function cardEntries('),
  sliceFn('async function setDefaultCard('),
].join('\n');

/* ---------- 假时钟 ---------- */
let now = 0;
let timerSeq = 0;
let queue = [];
function bootstrap(nodes) {
  now = 0;
  timerSeq = 0;
  queue = [];
  const doc = mkDoc(nodes);
  const clicks = [];
  const notes = [];
  const FakeDate = { now: () => now };
  const clickable = (el) => {
    if (!el) return false;
    clicks.push(el);
    if (typeof el._onClick === 'function') el._onClick();
    return true;
  };
  const sleep = (ms) => new Promise((r) => { queue.push({ at: now + (ms || 0), fn: r, id: ++timerSeq }); });
  const api = new Function(
    'document', 'getComputedStyle', 'norm', 'clickable', 'sleep', 'Date',
    BODY + '\nreturn { visible, findByText, waitFor, cardEntries, setDefaultCard };'
  )(doc, getComputedStyle, norm, clickable, sleep, FakeDate);
  return { api, doc, clicks, notes };
}

/* 把 setDefaultCard 这个 Promise 推到结束：推假时钟，直到它 settle */
async function drive(promise) {
  let settled = false;
  let value;
  let error;
  promise.then((v) => { settled = true; value = v; }, (e) => { settled = true; error = e; });
  for (let guard = 0; guard < 5000 && !settled; guard++) {
    /* 让已经排好的微任务跑掉。20 次是够的：waitFor 里套 waitFor 时
       「await fn() → await sleep()」会跨好几层微任务，推 3 次会被误判成「队列空」。 */
    for (let k = 0; k < 20 && !settled; k++) await Promise.resolve();
    if (settled) break;
    if (!queue.length) throw new Error('假时钟卡住了：没有待触发的定时器，但 Promise 还没结束（now=' + now + '）');
    queue.sort((a, b) => a.at - b.at || a.id - b.id);
    const t = queue.shift();
    now = Math.max(now, t.at);
    t.fn();
  }
  if (error) throw error;
  return value;
}

/* 造一张卡：包三层，免得 cardEntries 爬到 body 把别人的「默认」算进来 */
function card(tail, isDefault, extra) {
  const head = mkEl('div', { text: (isDefault ? '默认 到期日 12/28 · ' : '到期日 12/28 · ') + (extra || '') });
  const leaf = mkEl('span', { text: 'Visa ·· ' + tail });
  head.appendChild(leaf);
  let node = head;
  for (let i = 0; i < 3; i++) {
    const up = mkEl('div');
    up.appendChild(node);
    node = up;
  }
  return node;
}

/* ================= [1] 找不到这个尾号 ================= */
console.log('[1] 找不到这个尾号');
{
  const { api, clicks } = bootstrap([card('1111', true)]);
  const notes = [];
  const r = await drive(api.setDefaultCard('7777', (s) => notes.push(s)));
  check('[1] 返回 false', r, false);
  ok('[1] 提示里带尾号', notes.length === 1 && notes[0].indexOf('7777') >= 0, JSON.stringify(notes));
  ok('[1] 提示说默认卡没动', /默认卡没动/.test(notes[0]), notes[0]);
  check('[1] 一次都没点', clicks.length, 0);
}

/* ================= [2] 已经是默认卡 ================= */
console.log('[2] 已经是默认卡');
{
  const { api, clicks } = bootstrap([card('4242', true)]);
  const notes = [];
  const r = await drive(api.setDefaultCard('4242', (s) => notes.push(s)));
  check('[2] 返回 true', r, true);
  check('[2] 提示说已经是默认', notes[0], '尾号 4242 已经是默认卡了');
  check('[2] 零点击（不该去点菜单）', clicks.length, 0);
}

/* ================= [3] 找不到「更多选项」 ================= */
console.log('[3] 找不到「更多选项」');
{
  const { api, clicks } = bootstrap([card('1111', true), card('9999', false)]);
  const notes = [];
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[3] 返回 false', r, false);
  ok('[3] 提示说没找到更多选项', /更多选项/.test(notes[0] || ''), notes[0]);
  check('[3] 一次都没点', clicks.length, 0);
}

/* ================= [4] 更多选项在这张卡内部 ================= */
console.log('[4] 更多选项在这张卡内部');
{
  /* 页面上两张卡各有一个「更多选项」。整页顺序上第一张（1111）在前。
     只看整页的写法会先拿到第一张那个 —— 点错菜单，可能把别人的卡设成默认。 */
  const c1 = card('1111', true);
  const more1 = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  c1._children[0]._children[0]._children[0].appendChild(more1);
  let wrong = 0;
  more1._onClick = () => { wrong++; };

  const c2 = card('9999', false);
  const inner = c2._children[0]._children[0]._children[0];
  const more = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  inner.appendChild(more);

  const { api, doc, clicks } = bootstrap([c1, c2]);
  const notes = [];
  more._onClick = () => {
    const item = mkEl('div', { text: '设为默认', attrs: { role: 'button' }, role: 'item' });
    item._onClick = () => { notes.push('(点了设为默认)'); };
    doc.body.appendChild(item);
  };
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[4] 第一次点的是这张卡的「更多选项」，不是前一张卡的', clicks[0], more);
  check('[4] 没碰到别的卡的菜单', wrong, 0);
  ok('[4] 菜单项弹出后也被点了', clicks.length >= 2, '点了 ' + clicks.length + ' 次');
  ok('[4] 记下了点击「设为默认」', notes.indexOf('(点了设为默认)') >= 0, notes);
  check('[4] 页面没变成默认 → 返回 false', r, false);
  ok('[4] 末了让人手工确认', /手工确认/.test(notes[notes.length - 1] || ''), notes[notes.length - 1]);
}

/* ================= [5] 菜单里没有「设为默认」 ================= */
console.log('[5] 菜单里没有「设为默认」');
{
  const c = card('9999', false);
  const inner = c._children[0]._children[0]._children[0];
  const more = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  inner.appendChild(more);
  const { api, doc, clicks } = bootstrap([card('1111', true), c]);
  const notes = [];
  let cancel = null;
  more._onClick = () => {
    /* 菜单弹出来，但里面只有「移除」和一个「取消」 */
    const menu = mkEl('div', { text: '移除这张卡' });
    cancel = mkEl('div', { text: '取消', attrs: { role: 'button' }, role: 'cancel' });
    menu.appendChild(cancel);
    doc.body.appendChild(menu);
  };
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[5] 返回 false', r, false);
  ok('[5] 提示说菜单里没有设为默认', /菜单里没有/.test(notes[0] || ''), notes[0]);
  ok('[5] 点了「取消」把菜单关掉（不关会挡住后面）', clicks.indexOf(cancel) >= 0,
    '点了 ' + clicks.length + ' 次');
}

/* ================= [6] 成功 ================= */
console.log('[6] 成功');
{
  const c = card('9999', false);
  const inner = c._children[0]._children[0]._children[0];
  const more = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  inner.appendChild(more);
  const oldCard = card('1111', true);
  const { api, doc, clicks } = bootstrap([oldCard, c]);
  const notes = [];
  let itemNode = null;
  more._onClick = () => {
    const item = mkEl('div', { text: '设为默认', attrs: { role: 'button' }, role: 'item' });
    itemNode = item;
    item._onClick = () => {
      /* 模拟 FB 把默认标记挪过来：旧卡的「默认」字样去掉，新卡加上 */
      const oldHead = oldCard._children[0]._children[0]._children[0];
      oldHead._text = '到期日 12/28 · ';
      inner._text = '默认 到期日 12/28 · ';
    };
    doc.body.appendChild(item);
  };
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[6] 返回 true', r, true);
  check('[6] 提示说设好了', notes[notes.length - 1], '已把尾号 9999 设为默认卡');
  /* 原来这里是一条 `ok(..., r === true)` —— 和上一行重复，等于没测。
     换成「只点了一次」：轮询回读如果写成「没变就再点一遍」就会点两次。 */
  check('[6] 「设为默认」只点一次（轮询不能重复点）',
    clicks.filter((x) => x === itemNode).length, 1);
}

/* ================= [7] 点了但页面没变 ================= */
console.log('[7] 点了但页面没变');
{
  const c = card('9999', false);
  const inner = c._children[0]._children[0]._children[0];
  const more = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  inner.appendChild(more);
  const { api, doc, clicks } = bootstrap([card('1111', true), c]);
  const notes = [];
  more._onClick = () => {
    const item = mkEl('div', { text: '设为默认', attrs: { role: 'button' }, role: 'item' });
    item._onClick = () => { /* 什么都不改 */ };
    doc.body.appendChild(item);
  };
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[7] 返回 false', r, false);
  ok('[7] 提示让人手工确认', /手工确认/.test(notes[notes.length - 1] || ''), notes[notes.length - 1]);
  /* 没成功也不能反复点：整轮就两次点击（一次「更多选项」、一次「设为默认」）。
     codex 复核时给轮询加了「没变就再点一次」，当时这条没断言，探针记到 10 次点击全绿。 */
  check('[7] 没成功也只点一次「设为默认」（不重试）', clicks.length, 2);
}

/* ================= [9] 目标卡没有「更多选项」时不能点别人的 ================= */
console.log('[9] 目标卡没有更多选项时不点别人的');
{
  /* codex 复核的 P2：目标卡（9999）自己还没有「更多选项」，而另一张卡（1111）有。
     整页兜底如果不管归属，就会点开别人的菜单，接着「设为默认」设到别人头上。 */
  const c = card('9999', false);
  const other = card('1111', true);
  const otherInner = other._children[0]._children[0]._children[0];
  const otherMore = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  otherInner.appendChild(otherMore);
  const { api, clicks } = bootstrap([other, c]);
  const notes = [];
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[9] 返回 false', r, false);
  check('[9] 一次都没点（没去点别人那张卡的菜单）', clicks.length, 0);
  ok('[9] 提示说没找到这张卡的更多选项', /没找到这张卡的「更多选项」/.test(notes[0] || ''), notes[0]);
}

/* ================= [9b] 别人那张卡整个就是一个按钮，自己带「更多选项」 ================= */
console.log('[9b] 别人那张卡的容器自己带「更多选项」也不点');
{
  /* codex 第二轮的反例：另一张卡的容器本身是 role=button，文字里就有「更多选项」，
     findByText 直接返回容器本身。这时 inOther 如果写成「o.box !== el && contains」，
     正好把 el === o.box 放过去 —— 照样误点。 */
  const otherBox = mkEl('div', { attrs: { role: 'button' }, text: '默认 Visa ·· 1111 更多选项' });
  const c = card('9999', false);
  const { api, clicks } = bootstrap([otherBox, c]);
  const notes = [];
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[9b] 返回 false', r, false);
  check('[9b] 一次都没点（没点别人那张卡自己）', clicks.length, 0);
  ok('[9b] 提示说没找到这张卡的更多选项', /没找到这张卡的「更多选项」/.test(notes[0] || ''), notes[0]);
}

/* ================= [10] 页面更新慢（1.6 秒才变）也要等到 ================= */
console.log('[10] 页面更新慢也能等到');
{
  /* codex 复核的 P6：一次性等 1500ms，DOM 1600ms 才更新时函数已经返回 false，
     用户看到「没设成功」会再点一次 —— 最后绑两张卡。 */
  const c = card('9999', false);
  const inner = c._children[0]._children[0]._children[0];
  const more = mkEl('div', { text: '更多选项', attrs: { role: 'button' }, role: 'more' });
  inner.appendChild(more);
  const oldCard = card('1111', true);
  const { api, doc } = bootstrap([oldCard, c]);
  const notes = [];
  more._onClick = () => {
    const item = mkEl('div', { text: '设为默认', attrs: { role: 'button' }, role: 'item' });
    item._onClick = () => {
      const oldHead = oldCard._children[0]._children[0]._children[0];
      /* 晚 1.6 秒才重绘（真站实测有这个量级） */
      queue.push({
        at: now + 1600,
        id: ++timerSeq,
        fn: () => {
          oldHead._text = '到期日 12/28 · ';
          inner._text = '默认 到期日 12/28 · ';
        },
      });
    };
    doc.body.appendChild(item);
  };
  const r = await drive(api.setDefaultCard('9999', (s) => notes.push(s)));
  check('[10] 1.6 秒后才更新也算成功', r, true);
  check('[10] 提示说设好了', notes[notes.length - 1], '已把尾号 9999 设为默认卡');
}

/* ================= [8] 源码守护 ================= */
console.log('[8] 源码守护');
const guards = [
  ['先判 isDefault 早退（已经是默认就别去点菜单）',
    /if\s*\(hit\.isDefault\)\s*\{\s*note\([^)]*已经是默认卡了[^)]*\);\s*return true;/],
  ['「更多选项」先在 hit.box 里找，找不到才满页找',
    /findByText\(hit\.box,[^)]*\)\[0\]\s*\|\|\s*findByText\(document,/],
  ['没找到更多选项就返回，不硬点',
    /if\s*\(!more\)\s*\{\s*note\([^)]*\);\s*return false;/],
  ['点完更多选项要等一会儿再找菜单项',
    /clickable\(more\);\s*\n\s*await sleep\(700\);/],
  /* 这条原来写成正则，[^\n]* 怎么都匹配不上（子串明明在），
     干脆逐字比源码那一行 —— 它不长，也不该随便动。 */
  ['菜单项用 waitFor 等（页面是异步渲染的）',
    () => SRC.indexOf('await waitFor(() => findByText(document, /设为默认|设为预设|Set as default/i)[0], 3500)') >= 0],
  ['点完「设为默认」要有上限地轮询回读（不能一次性等死）',
    /clickable\(item\);[\s\S]{0,300}?const after = await waitFor\(/],
  ['回读的上限是 3000ms（页面 1.6 秒才更新也能等到）',
    () => /await waitFor\(\(\) => \{[\s\S]{0,200}?\}, 3000\)/.test(SRC)],
  ['菜单里没有「设为默认」时要把菜单关掉',
    /const close = findByText\(document,\s*\/\^取消\$|\^关闭\$\/i\)\[0\];/],
];
for (const [name, probe] of guards) {
  const hit = typeof probe === 'function' ? probe() : probe.test(SRC);
  ok('[8] ' + name, hit);
}

/* ---------- 汇总 ---------- */
console.log('');
if (failures) {
  console.log('✗ ' + failures + ' 项失败（' + (assertions - failures) + ' 过 / ' + failures + ' 失败）');
  process.exit(1);
} else {
  console.log('✓ 设默认卡全部通过（' + assertions + ' 项）');
}
