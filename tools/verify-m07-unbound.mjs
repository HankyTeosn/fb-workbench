/* 06 账单页 · 认「这个户到底绑没绑卡」

   跑法：node tools/verify-m07-unbound.mjs

   为什么单独测：accountRows() 原来用「整行文本里有没有『无支付方式』」判有没有卡，
   两个方向都会错：
     - 已绑卡的户，行上还挂着别的字样时被判成「没卡」→ 给已经绑过的户再绑一张
     - 行里出现「添加支付方式」按钮的同名字样时，反过来把没卡的户判成「有卡」→ 整页漏户
   真站（2026-11 实测）列表页长这样：
     MasterCard ••••0988 ｜ $0.00 ｜ 查看详情      ← 已绑卡
     无支付方式           ｜ $0     ｜ 添加支付方式  ← 没绑卡
   所以判据必须落在「付款方式」那一格里，而且必须三态：认不出就报 unknown，
   不能拿猜测替用户决定绑不绑。

   这里自带一个迷你 DOM（支持后代选择器、textContent 聚合、closest），
   不去动 verify-m07-billing-input.mjs 的假 DOM —— 那套有 58 项断言压着，加能力风险太大。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '06', 'billing.js'), 'utf8');
const POP = fs.readFileSync(path.join(EXT, '07', 'popup.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};
const eq = (name, actual, expected) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(name, a === b, `期望 ${b} 实际 ${a}`);
};

/* ------------------------------------------------------------ 从源码切函数 */

function sliceFn(name) {
  const start = SRC.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('06/billing.js 里找不到函数 ' + name);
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
  if (!m) throw new Error('06/billing.js 里找不到常量 ' + name);
  return m[0];
}

/* --------------------------------------------------------------- 迷你 DOM */

let docOrder = 0;

function mkEl(tag, props = {}) {
  const el = {
    tagName: String(tag).toUpperCase(),
    attrs: props.attrs || {},
    kids: [],
    parentElement: null,
    order: docOrder++,
    rect: props.rect || { width: 300, height: 40 },
    style: props.style || {},
    _text: props.text || '',
    get children() { return this.kids; },
    /* textContent 要像浏览器那样把子节点的文字拼起来 —— 假 DOM 里最常见的就是
       父节点写死一段 text 而子节点是空的，于是「按单元格判」的代码全看不出问题。 */
    get textContent() {
      if (!this.kids.length) return this._text;
      return this._text + this.kids.map((c) => c.textContent).join('');
    },
    set textContent(v) { this._text = v; this.kids = []; },
    get innerText() { return this.textContent; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    getBoundingClientRect() { return this.rect; },
    appendChild(c) { c.parentElement = this; this.kids.push(c); return c; },
    contains(n) {
      if (n === this) return true;
      return this.kids.some((c) => c.contains(n));
    },
    closest(sel) {
      let n = this;
      while (n) {
        if (n.matches && n.matches(sel)) return n;
        n = n.parentElement;
      }
      return null;
    },
    matches(sel) { return matchesSelector(this, sel); },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.kids) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { const a = this.querySelectorAll(sel); return a.length ? a[0] : null; },
  };
  return el;
}

/* 选择器：支持 tag、[attr]、[attr="v"]、tag[attr="v"]、后代组合 "tbody tr"、逗号分组。
   真站的行是 table>tbody>tr，代码里写的就是 'tbody tr' —— 不支持后代组合的话，
   原生表格那条分支会被静默漏掉，测试就白跑了。 */
function matchesOne(el, part) {
  const tokens = part.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  const last = tokens[tokens.length - 1];
  if (!matchSimple(el, last)) return false;
  /* 剩下的祖先要求：任意祖先按顺序满足即可（够用，不追求完整 CSS 语义） */
  let node = el.parentElement;
  for (let i = tokens.length - 2; i >= 0; i--) {
    let found = null;
    while (node) {
      if (matchSimple(node, tokens[i])) { found = node; break; }
      node = node.parentElement;
    }
    if (!found) return false;
    node = found.parentElement;
  }
  return true;
}

function matchSimple(el, p) {
  if (p === '*') return true; /* readableBox 会问 querySelectorAll('*') */
  const m = /^([a-zA-Z][\w-]*)?((?:\[[^\]]+\])*)$/.exec(p);
  if (!m) return false;
  const tag = m[1];
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  const specs = m[2] ? m[2].match(/\[[^\]]+\]/g) || [] : [];
  for (const spec of specs) {
    const am = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(spec);
    if (!am) return false;
    const val = el.getAttribute(am[1]);
    if (val === null) return false;
    if (am[2] !== undefined && val !== am[2]) return false;
  }
  return true;
}

function matchesSelector(el, sel) {
  return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((p) => matchesOne(el, p));
}

/* 造一张真站那样的表：表头 + 若干行，每行 5 格 */
function buildPage(rows, opts) {
  const o = opts || {};
  const table = mkEl('table');
  const thead = mkEl('thead');
  const htr = mkEl('tr');
  (o.heads || ['账户', '状态', '付款方式', '未结余额', '']).forEach((h) => {
    const th = mkEl('th', { text: h });
    htr.appendChild(th);
  });
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = mkEl('tbody');
  table.appendChild(tbody);

  rows.forEach((r) => {
    const tr = mkEl('tr', { attrs: { role: 'row', 'data-id': r.id } });
    /* 第 1 格：真站是「户名 / 编号：<id> / 所有者：<人名>」三行（2026-11 截图）。
       name 和 owner 都给了才算是同一行上有两个名字——只给编号时是老用例的形态。 */
    const c0 = mkEl('td');
    if (r.name) c0.appendChild(mkEl('div', { text: r.name }));
    c0.appendChild(mkEl('div', { text: '编号：' + r.id }));
    if (r.owner) c0.appendChild(mkEl('div', { text: '所有者：' + r.owner }));
    tr.appendChild(c0);
    /* 第 2 格：状态 */
    tr.appendChild(mkEl('td', { text: '使用中' }));
    /* 第 3 格：付款方式（真站里卡组织是图标，文字只有尾号） */
    const c2 = mkEl('td');
    if (r.img) c2.appendChild(mkEl('img', { attrs: { alt: r.img } }));
    if (r.pm) c2.appendChild(mkEl('span', { text: r.pm }));
    tr.appendChild(c2);
    /* 第 4 格：余额 */
    tr.appendChild(mkEl('td', { text: r.balance === undefined ? '$0' : r.balance }));
    /* 第 5 格：操作 */
    const c4 = mkEl('td');
    if (r.action) c4.appendChild(mkEl('button', { attrs: { 'data-add': r.id }, text: r.action }));
    tr.appendChild(c4);
    tbody.appendChild(tr);
  });

  const root = mkEl('div');
  root.appendChild(table);
  return root;
}

function makeSandbox(root, href = 'https://business.facebook.com/latest/billing_hub/accounts') {
  const document = {
    body: root,
    documentElement: root,
    querySelectorAll(sel) { return root.querySelectorAll(sel); },
    querySelector(sel) { return root.querySelector(sel); },
  };
  const getComputedStyle = (el) => ({
    visibility: el.style.visibility || 'visible',
    display: el.style.display || 'block',
    opacity: el.style.opacity === undefined ? '1' : String(el.style.opacity),
  });
  /* accountRows() 现在按「付款方式」那一格判（methodState），行 id 走 rowIdOf，
     停用行走 stoppedBillingRow —— 这三个都得切进来，少一个就 ReferenceError。 */
  const NEED = ['visible', 'findByText', 'cellText', 'payColumnIndex', 'rowCells', 'methodState', 'rowIdOf', 'stoppedBillingRow', 'accountRows',
    ...['styledHidden', 'readableBox', 'sectionCandidates', 'climbSection', 'paymentMethodsSection', 'detailMethodState', 'hasOtherTail', 'cardEntries'].filter((n) => SRC.includes('function ' + n + '('))];
  const CONST_OPT = ['NAV_SCOPE', 'SEC_TITLE_RE', 'SEC_NEIGHBOR_RE'].filter((n) => SRC.includes('const ' + n + ' = '));
  const body = [
    sliceConst('norm'),
    sliceConst('BILL_ID_RE'),
    sliceConst('PAY_HEAD_RE'),
    sliceConst('UNBOUND_CELL_RE'),
    sliceConst('ADD_BTN_RE'),
    sliceConst('BOUND_CELL_RE'),
    ...CONST_OPT.map(sliceConst),
    ...NEED.map(sliceFn),
  ].join('\n\n');
  const sb = new Function('document', 'getComputedStyle', 'location', 'URL', body + '\nreturn { ' + NEED.join(', ') + ' };')(document, getComputedStyle, new URL(href), URL);
  return { sb, document, root };
}

/* 真站 2026-11 实测的两种行 */
const BOUND_ROW = { id: '3710171005805435', img: 'MasterCard', pm: '••••0988', balance: '$0.00', action: '查看详情' };
const UNBOUND_ROW = { id: '1900000000000011', pm: '无支付方式', balance: '$0', action: '添加支付方式' };

/* -------------------------------------------------------------- 列表页用例 */

console.log('[1] 真站两种行：判得对');
{
  const { sb } = makeSandbox(buildPage([BOUND_ROW, UNBOUND_ROW]));
  const rows = sb.accountRows();
  eq('[1] 两个户都读出来', rows.length, 2);
  const a = rows.find((r) => r.id === '3710171005805435');
  const b = rows.find((r) => r.id === '1900000000000011');
  eq('[1] 已绑卡的户判 bound', a && a.method, 'bound');
  eq('[1] 没绑卡的户判 unbound', b && b.method, 'unbound');
  eq('[1] unbound 布尔跟 method 一致', [a && a.unbound, b && b.unbound], [false, true]);
  eq('[1] 老字段 hasMethod 只认明确的 bound', [a && a.hasMethod, b && b.hasMethod], [true, false]);
}

console.log('[2] 认不出就报 unknown，不猜');
{
  /* 骨架屏/加载失败：付款方式那一格是空的 */
  const { sb } = makeSandbox(buildPage([{ id: '4455667788990011', pm: '', balance: '$0' }]));
  const r = sb.accountRows()[0];
  eq('[2] 空白格 → unknown', r && r.method, 'unknown');
  eq('[2] unknown 不算没卡', r && r.unbound, false);
  eq('[2] unknown 也不算有卡', r && r.hasMethod, false);
}
{
  /* 整张表都没有 role="cell"、也没有 td，只剩 div 网格：代码要退化成按整行认，
     而整行只有编号和状态 → 认不出，不能瞎判成没卡 */
  const row = mkEl('div', { attrs: { role: 'row' } });
  row.appendChild(mkEl('div', { text: '1900000000000011' }));
  row.appendChild(mkEl('div', { text: '使用中' }));
  const root = mkEl('div');
  root.appendChild(row);
  const { sb } = makeSandbox(root);
  const r = sb.accountRows()[0];
  eq('[2] div 网格认不出付款方式 → unknown', r && r.method, 'unknown');
}

console.log('[3] 整行兜底：结构认不出时也认得出「无支付方式」');
{
  /* 没有 td 也没有 role=cell，但行文字里明写着「无支付方式」 */
  const row = mkEl('div', { attrs: { role: 'row' } });
  row.appendChild(mkEl('div', { text: '1900000000000011' }));
  row.appendChild(mkEl('div', { text: '使用中' }));
  row.appendChild(mkEl('div', { text: '无支付方式' }));
  row.appendChild(mkEl('div', { text: '$0' }));
  const root = mkEl('div');
  root.appendChild(row);
  const { sb } = makeSandbox(root);
  eq('[3] 整行兜底认 unbound', sb.accountRows()[0].method, 'unbound');
}

console.log('[4] 已绑卡的户不会被误判成没卡');
{
  /* 有卡的户行里同时有「添加支付方式」的字样（真站某些户两者并存）：
     付款方式那格明写着尾号，必须判 bound */
  const r = { id: '1900000000000029', img: 'MasterCard', pm: '••••1358', balance: '$0.00', action: '查看详情' };
  const root = buildPage([r]);
  /* 在操作格里再塞一个「添加支付方式」——模拟两种按钮并存 */
  const tbody = root.querySelector('tbody');
  const tr = tbody.children[0];
  tr.children[4].appendChild(mkEl('button', { text: '添加支付方式' }));
  const { sb } = makeSandbox(root);
  const got = sb.accountRows()[0];
  eq('[4] 有卡优先，按钮字样不能翻盘', got.method, 'bound');
  eq('[4] 有卡的户照样记着它带按钮（别的地方要用）', got.hasButton, true);
}

console.log('[5] 名字里带关键词也不污染判定');
{
  /* 账户名叫「无支付方式测试户」这种，不能被当成付款方式的证据 */
  const r = { id: '190000000000038', img: 'Visa', pm: '••••6019', balance: '$0.00', action: '查看详情' };
  const root = buildPage([r]);
  const tbody = root.querySelector('tbody');
  tbody.children[0].children[0].appendChild(mkEl('div', { text: '所有者：无支付方式测试户' }));
  const { sb } = makeSandbox(root);
  eq('[5] 所有者那格的文字不参与判定', sb.accountRows()[0].method, 'bound');
}
{
  /* 反过来：没卡的户，名字里带「MasterCard」也不能判成有卡 */
  const r = { id: '1900000000000089', pm: '无支付方式', balance: '$0', action: '添加支付方式' };
  const root = buildPage([r]);
  root.querySelector('tbody').children[0].children[0].appendChild(mkEl('div', { text: '所有者：MasterCard 代理商' }));
  const { sb } = makeSandbox(root);
  eq('[5] 名字里的卡组织不算证据', sb.accountRows()[0].method, 'unbound');
}

console.log('[6] 余额里的数字不会被当成卡尾号');
{
  const r = { id: '2999953957008764', pm: '无支付方式', balance: '$1,234.00', action: '添加支付方式' };
  const { sb } = makeSandbox(buildPage([r]));
  eq('[6] $1,234.00 不是卡号', sb.accountRows()[0].method, 'unbound');
}

console.log('[7] PayPal / 余额支付也算已绑卡');
{
  const { sb } = makeSandbox(buildPage([
    { id: '1900000000000076', pm: 'PayPal', balance: '$0.00', action: '查看详情' },
  ]));
  eq('[7] PayPal 没有尾号也判 bound', sb.accountRows()[0].method, 'bound');
}
{
  const { sb } = makeSandbox(buildPage([
    { id: '1900000000000076', pm: '账户余额', balance: '$0.00', action: '查看详情' },
  ]));
  eq('[7] 余额支付判 bound', sb.accountRows()[0].method, 'bound');
}

console.log('[8] 卡组织只有图标、文字里没名字');
{
  /* 真站就是这个样子：图标 <img alt="MasterCard"> + 文字「••••0988」 */
  const r = { id: '4025163011124418', img: 'MasterCard', pm: '••••0988', balance: '$0.00', action: '查看详情' };
  const { sb } = makeSandbox(buildPage([r]));
  eq('[8] 只靠尾号也判 bound', sb.accountRows()[0].method, 'bound');
}
{
  /* 更狠：文字里连尾号都没有，只有图标 */
  const r = { id: '4025163011124418', img: 'Visa', pm: '', balance: '$0.00', action: '查看详情' };
  const { sb } = makeSandbox(buildPage([r]));
  eq('[8] 只有图标 alt 也判 bound', sb.accountRows()[0].method, 'bound');
}

console.log('[9] 表头认不出时按格内文字兜底');
{
  /* 没有表头（真站虚拟滚动时表头可能还没渲染） */
  const { sb } = makeSandbox(buildPage([BOUND_ROW, UNBOUND_ROW], { heads: ['', '', '', '', ''] }));
  const rows = sb.accountRows();
  eq('[9] 没表头也判得出 bound', rows.find((r) => r.id === BOUND_ROW.id).method, 'bound');
  eq('[9] 没表头也判得出 unbound', rows.find((r) => r.id === UNBOUND_ROW.id).method, 'unbound');
}

console.log('[10] 同 id 多行（展开子行）去重');
{
  const root = buildPage([UNBOUND_ROW]);
  const tbody = root.querySelector('tbody');
  /* 再来一行：只有编号，付款方式空 —— 子行 */
  const sub = mkEl('tr', { attrs: { role: 'row' } });
  sub.appendChild(mkEl('td', { text: '1900000000000011' }));
  tbody.appendChild(sub);
  const { sb } = makeSandbox(root);
  const rows = sb.accountRows();
  eq('[10] 去重后只剩一行', rows.length, 1);
  eq('[10] 留下判定明确的那一行', rows[0].method, 'unbound');
}

/* ---------------------------------------------------- 07 弹窗的过滤逻辑 */

console.log('[11] 弹窗「只读还没绑卡的」过滤');
{
  const start = POP.indexOf('function pickTargets(');
  if (start < 0) throw new Error('07/popup.js 里找不到 pickTargets');
  let depth = 0;
  const lines = POP.slice(start).split('\n');
  const out = [];
  for (const ln of lines) {
    out.push(ln);
    for (const ch of ln) { if (ch === '{') depth += 1; else if (ch === '}') depth -= 1; }
    if (depth === 0 && out.length > 1) break;
  }
  const pickTargets = new Function(out.join('\n') + '\nreturn pickTargets;')();

  const rows = [
    { id: '111', method: 'unbound' },
    { id: '222', method: 'bound' },
    { id: '333', method: 'unknown' },
  ];
  const only = pickTargets(rows, true);
  /* 开关承诺「只读」，unknown 混入会把加载失败的已有卡户带去绑卡；计数仍保留。 */
  eq('[11] 只挑明确没绑卡的：bound 和 unknown 都排掉', only.rows.map((r) => r.id), ['111']);
  eq('[11] 认不出的单独计数', only.unknown, 1);
  eq('[11] 报出跳过了几个', only.bound, 1);
  const all = pickTargets(rows, false);
  eq('[11] 关掉开关就全读', all.rows.map((r) => r.id), ['111', '222', '333']);
  eq('[11] 关掉开关不报跳过', all.bound, 1);
}
{
  const start = POP.indexOf('function pickTargets(');
  let depth = 0;
  const out = [];
  for (const ln of POP.slice(start).split('\n')) {
    out.push(ln);
    for (const ch of ln) { if (ch === '{') depth += 1; else if (ch === '}') depth -= 1; }
    if (depth === 0 && out.length > 1) break;
  }
  const pickTargets = new Function(out.join('\n') + '\nreturn pickTargets;')();

  /* 老版本 content script 没有 method 字段：不能把「读不到」当成「都绑过了」 */
  const legacy = pickTargets([{ id: '111' }, { id: '222' }], true);
  eq('[11] 老 content script 没有 method → 只读模式不猜', legacy.rows.map((r) => r.id), []);
  eq('[11] 老版本的两行仍计入 unknown', legacy.unknown, 2);
  eq('[11] 也不谎报跳过', legacy.bound, 0);
  eq('[11] knows=false', legacy.knows, false);

  const allBound = pickTargets([{ id: '222', method: 'bound' }], true);
  eq('[11] 全是已绑卡 → 读入 0 个', allBound.rows.length, 0);
  eq('[11] 但知道有几个', allBound.bound, 1);
}

console.log('[13] 反例：占位、按钮、冲突、局部表头');
for (const pm of ['-', '—', '支付方式', '添加支付方式', '']) {
  const { sb } = makeSandbox(buildPage([{ ...UNBOUND_ROW, pm }]));
  eq('[13] 只有占位或按钮仍 unknown：' + pm, sb.accountRows()[0].method, 'unknown');
}
{
  const root = buildPage([BOUND_ROW]);
  root.querySelector('tbody').children[0].children[2].appendChild(mkEl('span', { text: '无支付方式' }));
  eq('[13] 同格卡尾号与空状态冲突 → unknown', makeSandbox(root).sb.accountRows()[0].method, 'unknown');
}
{
  const root = buildPage([UNBOUND_ROW]);
  const decoy = mkEl('table');
  const head = mkEl('thead');
  head.appendChild(mkEl('th', { text: '支付方式' }));
  decoy.appendChild(head);
  root.kids.unshift(decoy); decoy.parentElement = root;
  eq('[13] 其他表头不污染目标表列号', makeSandbox(root).sb.accountRows()[0].method, 'unbound');
}
{
  const root = buildPage([UNBOUND_ROW]);
  const decoy = mkEl('table');
  const head = decoy.appendChild(mkEl('thead'));
  ['账户', '支付方式'].forEach((text) => head.appendChild(mkEl('th', { text })));
  root.kids.unshift(decoy); decoy.parentElement = root;
  root.querySelector('tbody').children[0].children[1].textContent = 'MasterCard';
  eq('[13] 前表列号不能把本表状态列当成卡', makeSandbox(root).sb.accountRows()[0].method, 'unbound');
}
for (const [pm, expected] of [['无支付方式', 'unbound'], ['MasterCard ••••0988', 'bound']]) {
  const root = buildPage([{ ...UNBOUND_ROW, pm }]);
  const row = root.querySelector('tbody').children[0];
  row.kids.forEach((c) => { c.tagName = 'DIV'; });
  eq('[13] 普通 div 单元格回退：' + pm, makeSandbox(root).sb.accountRows()[0].method, expected);
}
{
  const root = buildPage([BOUND_ROW]);
  root.querySelector('tbody').children[0].children[2].children[0].style.display = 'none';
  root.querySelector('tbody').children[0].children[2].children[1].style.display = 'none';
  eq('[13] 隐藏旧卡不能判 bound', makeSandbox(root).sb.accountRows()[0].method, 'unknown');
}

/* 详情夹具保留三个相似标题；自动支付里放别的尾号，专门抓全页误扫。
   navTitle：真站左侧导航里也有一个「支付方式」（<NAV> 内 role=listitem），
   2026-11 实测就是它把标题数顶成 2，让整个区块定位失效。 */
function detailsPage({ empty = false, card = false, busy = false, title = '支付方式', duplicate = false, navTitle = false, navInside = false, squashed = false } = {}) {
  const root = mkEl('main');
  if (navTitle && !navInside) {
    const nav = root.appendChild(mkEl('nav'));
    const list = nav.appendChild(mkEl('div', { attrs: { role: 'list' } }));
    const item = list.appendChild(mkEl('div', { attrs: { role: 'listitem' } }));
    item.appendChild(mkEl('div', { text: '支付方式' }));
  }
  for (const heading of ['付款方式', '自动支付']) {
    const section = root.appendChild(mkEl('section'));
    section.appendChild(mkEl('h2', { text: heading }));
    section.appendChild(mkEl('div', { text: '系统将从MasterCard ••••9999收取未结余额。' }));
  }
  const section = root.appendChild(mkEl('section', { attrs: busy ? { 'aria-busy': 'true' } : {} }));
  /* 侧边栏挤压 / 页面缩小：元素还是可见的，只是框变小了（真站实测视窗 996x991、dpr 1.25，
     rect 一律是 CSS 像素，所以判定只看「框还在不在」，不看像素绝对值大小）。 */
  if (squashed) section.rect = { width: 9, height: 9 };
  section.appendChild(mkEl('h2', { text: title }));
  section.appendChild(mkEl('button', { text: '添加支付方式' }));
  if (empty) section.appendChild(mkEl('p', { text: '你尚未添加任何支付方式。' }));
  if (card) {
    /* 真站实测（1900000000000025）：卡条目挂在一个 0x0 的 SPAN 包装层后面，
       该层自己没盒子、子节点正常渲染。按尺寸剪枝就会把整块读成空。 */
    const entry = section.appendChild(mkEl('div'));
    const wrap = entry.appendChild(mkEl('span', { rect: { width: 0, height: 0 } }));
    wrap.appendChild(mkEl('span', { text: 'MasterCard ••••0988' }));
    wrap.appendChild(mkEl('span', { text: '默认 到期日：11/29' }));
  }
  if (duplicate) {
    const other = root.appendChild(mkEl('section'));
    other.appendChild(mkEl('h2', { text: '支付方式' }));
  }
  if (navTitle && navInside) {
    /* 更狠的一种：导航被塞在 main 里（真站没有 <main>，兜底是 body，导航必然同域） */
    const nav = section.appendChild(mkEl('nav'));
    const item = nav.appendChild(mkEl('div', { attrs: { role: 'listitem' } }));
    item.appendChild(mkEl('div', { text: '支付方式' }));
  }
  return root;
}
console.log('[14] 详情页：区块三态与当前账户身份');
check('[14] 实现了详情页三态', SRC.includes('function detailMethodState('));
if (SRC.includes('function detailMethodState(')) {
  const url = 'https://business.facebook.com/latest/billing_hub/accounts/details?asset_id=1900000000000011&business_id=2';
  for (const [opts, want, name] of [
    [{ empty: true }, 'unbound', 'B 明确空状态'],
    [{ card: true }, 'bound', 'C 卡条目'],
    [{}, 'unknown', '只有添加按钮'],
    [{ empty: true, busy: true }, 'unknown', '加载中仍残留空状态'],
    [{ empty: true, card: true }, 'unknown', '卡与空状态冲突'],
    [{ empty: true, title: '付款方式' }, 'unknown', '不串付款方式'],
    [{ empty: true, duplicate: true }, 'unknown', '重复同名区块不猜'],
    /* 2026-11 真站实测（1900000000000013）：左侧导航里也有「支付方式」，不排除导航就判 unknown */
    [{ empty: true, navTitle: true }, 'unbound', '导航里也有「支付方式」：B 仍能认出没卡'],
    [{ card: true, navTitle: true }, 'bound', '导航里也有「支付方式」：C 仍能认出有卡'],
    [{ navTitle: true }, 'unknown', '导航干扰 + 只有添加按钮：仍 unknown'],
    [{ empty: true, navTitle: true, navInside: true }, 'unbound', '导航嵌在正文里也不串'],
    /* 侧边栏挤压 / 页面缩小：区块框被压到很小，判定不能被「框太小」带偏 */
    [{ empty: true, squashed: true }, 'unbound', '视窗被挤压（区块框 9x9）仍能认出没卡'],
    [{ card: true, squashed: true }, 'bound', '视窗被挤压（区块框 9x9）仍能认出有卡'],
  ]) {
    const { sb } = makeSandbox(detailsPage(opts), url);
    eq('[14] ' + name, sb.detailMethodState(), want);
    eq('[14] 当前详情账户可由 listAccounts 读取：' + name, sb.accountRows().map((r) => [r.id, r.method]), [['1900000000000011', want]]);
  }
  const { sb } = makeSandbox(detailsPage({ card: true }), url);
  const entries = sb.cardEntries(sb.paymentMethodsSection());
  eq('[14] 不把自动支付的 9999 当卡条目', entries.map((c) => c.tail), ['0988']);
  eq('[14] 卡条目默认标签可识别', entries.map((c) => c.isDefault), [true]);
  eq('[14] 缺失 asset_id 不冒认其他数字', makeSandbox(detailsPage({ empty: true }), url.replace('asset_id=', 'other=')).sb.accountRows(), []);
  {
    const root = detailsPage({ empty: true, card: true });
    const section = root.children[2];
    section.children[3].style.display = 'none';
    eq('[14] 隐藏旧卡不压过 B 的当前空状态', makeSandbox(root, url).sb.detailMethodState(), 'unbound');
  }
  {
    const root = detailsPage({ empty: true });
    root.children[2].appendChild(mkEl('div', { attrs: { role: 'progressbar' }, text: '47%' }));
    eq('[14] 可见进度条期间保留 unknown', makeSandbox(root, url).sb.detailMethodState(), 'unknown');
  }
  for (const label of ['PayPal', '账户余额', '余额支付', 'Account balance']) {
    const root = detailsPage();
    root.children[2].appendChild(mkEl('div', { text: label }));
    eq('[14] 非银行卡付款方式也不能列入未绑名单：' + label, makeSandbox(root, url).sb.detailMethodState(), 'bound');
  }
  {
    const root = detailsPage({ card: true });
    /* 卡条目的结构：section > div(entry) > span(0x0 包装) > span(尾号) / span(默认 到期日)
       把「默认」那格改掉，验证没有默认标签也算有卡。 */
    const entry = root.children[2].children[2];
    const wrap = entry.children[0];
    wrap.children[1].textContent = '到期日：11/29';
    eq('[14] 没默认标签也是已有卡', makeSandbox(root, url).sb.detailMethodState(), 'bound');
  }
  {
    const root = detailsPage({ empty: true });
    root.children[2].tagName = 'DIV';
    root.children[2].children[0].tagName = 'SPAN';
    eq('[14] 普通 div 区块与 span 标题也能定位 B', makeSandbox(root, url).sb.detailMethodState(), 'unbound');
  }
  {
    const root = detailsPage();
    root.kids.forEach((s) => { s.tagName = 'DIV'; s.children[0].tagName = 'SPAN'; });
    const sections = root.kids.slice();
    root.kids = [];
    const wrapper = root.appendChild(mkEl('div'));
    sections.forEach((s) => wrapper.appendChild(s));
    eq('[14] 普通 div 标题不能爬到含自动支付尾号的共同祖先', makeSandbox(root, url).sb.detailMethodState(), 'unknown');
  }
  {
    const root = detailsPage({ empty: true });
    root.children[2].children[0].textContent = 'Payment methods';
    root.children[2].children[2].textContent = "You haven't added any payment methods.";
    eq('[14] 英文精确标题与完整空状态', makeSandbox(root, url).sb.detailMethodState(), 'unbound');
  }
  eq('[14] 显式缺失区块不会退回全页', sb.cardEntries(null), []);
}

/* ------------------------------------------------------------- 源码守护 */

console.log('[15] 户名在行首，所有者是另一个字段（真站 2026-11）');
{
  /* 截图原样：户名 示例代理商-01，所有者 示例持有人，四个户都是同一个所有者。
     之前把「所有者」后面那段当户名，于是整页都叫「示例持有人」，分不清谁是谁。 */
  const OWNER = '示例持有人';
  const page = buildPage([
    { id: '1900000000000096', name: '示例代理商-01', owner: OWNER, pm: '无支付方式', balance: '$0.00', action: '添加支付方式' },
    { id: '1900000000000053', name: '示例代理商-02', owner: OWNER, pm: '无支付方式', balance: '$0.00', action: '添加支付方式' },
  ]);
  const { sb } = makeSandbox(page);
  const rows = sb.accountRows();
  eq('[15] 户名读的是行首那个', rows.map((r) => r.name), ['示例代理商-01', '示例代理商-02']);
  eq('[15] 所有者单独留着，混进 name 就全叫一个名字',
    rows.map((r) => r.owner), [OWNER, OWNER]);
  check('[15] 两个户的名字不一样（这正是截图里错掉的地方）', rows[0].name !== rows[1].name);
  eq('[15] 判卡不受影响', rows.map((r) => r.method), ['unbound', 'unbound']);
}
{
  /* 未命名户：行首没有名字、所有者也是空 → 名字留空，别拿编号顶上 */
  const { sb } = makeSandbox(buildPage([{ id: '3143280912544726', pm: '无支付方式', balance: '$0' }]));
  const r = sb.accountRows()[0];
  eq('[15] 没有名字就留空，不拿编号冒充', r && r.name, '');
  eq('[15] 所有者空就是空', r && r.owner, '');
}
{
  /* 只有所有者、行首没名字（另一种排版）→ 才轮到所有者兜底 */
  const page = buildPage([{ id: '1900000000000096', owner: '示例持有人', pm: '无支付方式', balance: '$0' }]);
  const { sb } = makeSandbox(page);
  const r = sb.accountRows()[0];
  eq('[15] 行首读不到时，所有者顶上当兜底', r && r.name, '示例持有人');
}

console.log('[12] 源码守护');
{
  check('不再用整行文本判有没有卡', !/hasMethod: \/无支付方式\|No payment method\/i\.test\(txt\)/.test(SRC), '');
  check('付款方式有独立的判定函数', /function methodState\(/.test(SRC), '');
  check('三态齐全（unbound / bound / unknown）',
    /return 'unbound'/.test(SRC) && /return 'bound'/.test(SRC) && /return 'unknown'/.test(SRC), '');
  check('先认表头列号再按格找', /function payColumnIndex\(/.test(SRC), '');
  check('否定前缀不是可选的（详情页标题「支付方式」不能被当成没卡）',
    /\(\?:无\|暂无\|没有\|未添加\|尚未添加\|未绑定\|未设置\)\\s\*\(\?:支付\|付款\)方式\$/.test(SRC), '');
  check('listAccounts 透出 method', /case 'listAccounts': return \{ accounts: accountRows\(\) \};/.test(SRC), '');
  /* 户名不能从「所有者」抠：那整页都会叫成同一个人的名字（真机截图） */
  check('户名从行首读，不从所有者读',
    /const head = txt\.match\(\/\^\(\[\\s\\S\]\*\?\)\(\?:编号\|編號\)\[：:\]\/\);/.test(SRC), '');
  check('所有者只做兜底（if (!name) name = owner）', /if \(!name\) name = owner;/.test(SRC), '');
  check('所有者单独存 owner 字段', /owner: owner,/.test(SRC), '');
  check('弹窗有过滤函数', /function pickTargets\(/.test(POP), '');
  check('弹窗不再无条件全读', !/\$\('accs'\)\.value = rows\.map\(\(a\) => \(a\.name \? a\.name \+ ' ' : ''\) \+ a\.id\)\.join\('\\n'\);/.test(POP), '');
  check('预检会报「可能已经绑过卡」', /可能已经绑过卡/.test(POP), '');
  const html = fs.readFileSync(path.join(EXT, '07', 'popup.html'), 'utf8');
  check('弹窗有「只读还没绑卡的」开关', /id="pickUnboundOnly"/.test(html), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 未绑卡账户识别全部通过（${assertions} 项）`);
