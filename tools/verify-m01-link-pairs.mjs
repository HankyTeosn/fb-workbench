// 01/workbench.js · 链接替换规则的事件接线（bindLinkPairEvents / renderLinkPairs）
// 跑法：node tools/verify-m01-link-pairs.mjs
//
// 这层错了的表现只有两种：「点了没反应」和「删错了那条」。
// 没有一处会抛错、没有一处写日志——用户看到的是列表少了一条，但少的是不是他点的那条，没人知道。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', '01', 'workbench.js');

const fails = [];
let n = 0;

process.on('exit', () => {
  if (!fails.length) {
    console.log('\n✓ 链接替换规则全部通过（' + n + ' 项）');
    return;
  }
  console.log('\n✗ ' + fails.length + ' 项没过（共 ' + n + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exitCode = 1;
});

function ok(name, cond, extra) {
  n++;
  if (cond) return;
  fails.push(name + (extra ? '：' + extra : ''));
}
function eq(name, got, want) {
  n++;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) return;
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function has(name, hay, needle) {
  n++;
  if (String(hay).indexOf(needle) >= 0) return;
  fails.push(name + '：找不到 ' + JSON.stringify(needle));
}

// ── 切源码：花括号配平 ───────────────────────────────────────────────
function sliceBalanced(sig) {
  const src = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
  const at = src.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let depth = 0;
  let started = false;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(at, i + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}

const FN_PAIRS = sliceBalanced('function bindLinkPairEvents() {');
const FN_RENDER = sliceBalanced('function renderLinkPairs() {');

// ── 假 DOM ───────────────────────────────────────────────────────────
function mkClassList(el) {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach((c) => c && set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, on) => (on === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : on ? set.add(c) : set.delete(c)),
    _set: set,
  };
}

function mkEl(tag) {
  const attrs = {};
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    dataset: {},
    listeners: {},
    value: '',
    _text: '',
    _cls: '',
    attrs,
    appendChild(c) {
      this.children.push(c);
      c.parentElement = this;
      return c;
    },
    addEventListener(t, fn) {
      (this.listeners[t] = this.listeners[t] || []).push(fn);
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in attrs ? attrs[k] : null;
    },
    querySelector(sel) {
      const all = allOf(this, sel);
      return all.length ? all[0] : null;
    },
    querySelectorAll(sel) {
      return allOf(this, sel);
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchOne(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    click() {
      (this.listeners.click || []).forEach((fn) => fn({ target: this }));
    },
    fire(t, ev) {
      (this.listeners[t] || []).forEach((fn) => fn(Object.assign({ target: this }, ev || {})));
    },
  };
  el.classList = mkClassList(el);
  Object.defineProperty(el, 'textContent', {
    get() {
      return el._text;
    },
    set(v) {
      el._text = String(v == null ? '' : v);
      el.children.length = 0;
    },
  });
  Object.defineProperty(el, 'className', {
    get() {
      return el._cls;
    },
    set(v) {
      el._cls = String(v || '');
      el.classList._set.clear();
      el._cls.split(/\s+/).filter(Boolean).forEach((c) => el.classList._set.add(c));
    },
  });
  return el;
}

function matchOne(el, sel) {
  const s = String(sel || '').trim();
  if (!s) return false;
  if (s[0] === '.') return el.classList.contains(s.slice(1));
  if (s[0] === '#') return el.attrs.id === s.slice(1);
  if (s[0] === '[') {
    const m = /^\[([A-Za-z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(s);
    if (!m) return false;
    if (m[2] === undefined) return m[1] in el.attrs || m[1] in el.dataset;
    return String(el.attrs[m[1]] || el.dataset[m[1]] || '') === m[2];
  }
  const parts = s.split(/(?=[.#[])/);
  const tag = parts[0].toLowerCase();
  if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false;
  return parts.slice(1).every((p) => matchOne(el, p));
}

function allOf(root, sel) {
  const out = [];
  const walk = (node) => {
    (node.children || []).forEach((c) => {
      if (matchOne(c, sel)) out.push(c);
      walk(c);
    });
  };
  walk(root);
  return out;
}

// h 桩：真造元素，class / dataset / id / value / title / html 都落上去
function mkH() {
  return function h(tag, attrs, kids) {
    const el = mkEl(tag);
    attrs = attrs || {};
    if (attrs.class) el.className = attrs.class;
    if (attrs.id) el.attrs.id = attrs.id;
    if (attrs.title !== undefined) el.attrs.title = attrs.title;
    if (attrs.placeholder !== undefined) el.attrs.placeholder = attrs.placeholder;
    if (attrs.list !== undefined) el.attrs.list = attrs.list;
    if (attrs.text !== undefined) el.textContent = attrs.text;
    if (attrs.value !== undefined) {
      el.value = attrs.value;
      el.attrs.value = attrs.value;
    }
    if (attrs.html) el.attrs.html = attrs.html;
    if (attrs.style) el.attrs.style = attrs.style;
    if (attrs.dataset) Object.assign(el.dataset, attrs.dataset);
    (kids || []).forEach((k) => el.appendChild(k));
    return el;
  };
}

// ── 沙箱 ─────────────────────────────────────────────────────────────
const PREFIX = [
  'var els = __els;',
  'var state = __state;',
  'var h = __h;',
  'var fileLinkOptions = __links;',
  'var renderLinkDomains = __domains;',
  'var renderLinkHit = __hit;',
  'var saveLast = __save;',
  'var recompute = __recompute;',
  'var document = __doc;',
  'var linkListSeq = __seq;',
].join('\n');

function boot(o) {
  o = o || {};
  const calls = { add: 0, domains: 0, hit: 0, save: 0, recompute: 0, render: 0 };
  const els = {
    addPair: mkEl('button'),
    linkPairs: mkEl('div'),
  };
  if (!o.noScan) els.linkScan = mkEl('button');
  els.linkScanHint = mkEl('p');
  if (o.hintText !== undefined) els.linkScanHint.textContent = o.hintText;

  const state = { linkPairs: (o.pairs || []).map((p) => Object.assign({}, p)) };
  const links = o.links || [];

  const mod = new Function(
    '__els',
    '__state',
    '__h',
    '__links',
    '__domains',
    '__hit',
    '__save',
    '__recompute',
    '__doc',
    '__seq',
    '__calls',
    PREFIX +
      '\n' +
      FN_RENDER +
      '\n' +
      FN_PAIRS +
      '\n' +
      'return { render: renderLinkPairs, bind: bindLinkPairEvents, getSeq: function () { return linkListSeq; } };'
  )(
    els,
    state,
    mkH(),
    () => links,
    () => {
      calls.domains++;
    },
    () => {
      calls.hit++;
    },
    () => {
      calls.save++;
    },
    () => {
      calls.recompute++;
    },
    {
      getElementById(id) {
        return allOf(els.linkPairs, '#' + id)[0] || null;
      },
    },
    0,
    calls
  );

  return { mod, els, state, calls, links };
}

// ── [1] 添加一条 ─────────────────────────────────────────────────────
{
  const b = boot({ pairs: [{ from: 'a.com', to: 'b.com' }] });
  b.mod.bind();
  eq('[1] 先有一行', b.state.linkPairs.length, 1);
  b.els.addPair.click();
  eq('[1] 点添加多一条空对', b.state.linkPairs.length, 2);
  eq('[1] 新那条两边都空', b.state.linkPairs[1], { from: '', to: '' });
  eq('[1] 原来那条不动', b.state.linkPairs[0], { from: 'a.com', to: 'b.com' });
  eq('[1] 重画过一次', allOf(b.els.linkPairs, '.pair-row').length, 2);
  eq('[1] 再点一次三条', (b.els.addPair.click(), b.state.linkPairs.length), 3);
}

// ── [2] 扫描按钮 ─────────────────────────────────────────────────────
{
  const b = boot({ noScan: true });
  let threw = null;
  try {
    b.mod.bind();
    b.els.linkPairs.fire('input');
  } catch (e) {
    threw = e;
  }
  eq('[2] 没有扫描按钮也不抛', threw && threw.message, null);
  eq('[2] 没有扫描按钮就不扫', b.calls.domains, 0);
}
{
  const b = boot({ hintText: '' });
  b.mod.bind();
  b.els.linkScan.click();
  eq('[2] 点扫描先刷域名', b.calls.domains, 1);
  eq('[2] 提示空着才写', b.els.linkScanHint.textContent, '先导入文件再点这个');
}
{
  const b = boot({ hintText: '文件里有 12 个链接' });
  b.mod.bind();
  b.els.linkScan.click();
  eq('[2] 扫了', b.calls.domains, 1);
  eq('[2] 已经有内容就不覆盖', b.els.linkScanHint.textContent, '文件里有 12 个链接');
}
{
  const b = boot({ hintText: '' });
  b.mod.bind();
  b.els.linkScan.click();
  b.els.linkScan.click();
  eq('[2] 点两次扫两次', b.calls.domains, 2);
  eq('[2] 第二次也还是那句', b.els.linkScanHint.textContent, '先导入文件再点这个');
}

// ── [3] 输入框：从 DOM 反读 ──────────────────────────────────────────
{
  const b = boot({ pairs: [{ from: 'a.com', to: 'b.com' }], links: [{ url: 'https://a.com/x', column: 'Link', count: 3 }] });
  b.mod.bind();
  b.mod.render();
  const rows = allOf(b.els.linkPairs, '.pair-row');
  eq('[3] 画出一行', rows.length, 1);
  eq('[3] 旧链接带值', rows[0].querySelector('.p-from').value, 'a.com');
  eq('[3] 新链接带值', rows[0].querySelector('.p-to').value, 'b.com');
  eq('[3] 旧链接带 title', rows[0].querySelector('.p-from').attrs.title, 'a.com');
  eq('[3] 删除按钮带序号', rows[0].querySelector('.p-del').dataset.idx, 0);
  eq('[3] 造了下拉候选', allOf(rows[0], 'option').length, 1);
  eq('[3] 候选值是链接地址', allOf(rows[0], 'option')[0].attrs.value, 'https://a.com/x');

  // 改两行，触发 input
  b.state.linkPairs = [
    { from: 'x.com', to: 'y.com' },
    { from: 'p.com', to: 'q.com' },
  ];
  b.mod.render();
  const r2 = allOf(b.els.linkPairs, '.pair-row');
  eq('[3] 重画两行', r2.length, 2);
  r2[0].querySelector('.p-from').value = '改过的';
  r2[1].querySelector('.p-to').value = '也改过';
  b.els.linkPairs.fire('input');
  eq('[3] 从 DOM 反读第一行', b.state.linkPairs[0], { from: '改过的', to: 'y.com' });
  eq('[3] 从 DOM 反读第二行', b.state.linkPairs[1], { from: 'p.com', to: '也改过' });
  eq('[3] 存一次盘', b.calls.save, 1);
  eq('[3] 重算一次', b.calls.recompute, 1);

  // 只给一行时反读只有一行（不是追加）
  b.state.linkPairs = [{ from: 'z.com', to: '' }];
  b.mod.render();
  b.els.linkPairs.fire('input');
  eq('[3] 反读不会凭空多行', b.state.linkPairs.length, 1);
  eq('[3] 反读不会丢', b.state.linkPairs[0].from, 'z.com');
}

// ── [4] 删除 ─────────────────────────────────────────────────────────
{
  const b = boot({
    pairs: [
      { from: 'a', to: 'A' },
      { from: 'b', to: 'B' },
      { from: 'c', to: 'C' },
    ],
  });
  b.mod.bind();
  b.mod.render();
  const rows = allOf(b.els.linkPairs, '.pair-row');
  eq('[4] 三行', rows.length, 3);
  b.els.linkPairs.fire('click', { target: rows[0].querySelector('.p-del') });
  eq('[4] 删掉第一条', b.state.linkPairs, [
    { from: 'b', to: 'B' },
    { from: 'c', to: 'C' },
  ]);
  eq('[4] 删完重画', allOf(b.els.linkPairs, '.pair-row').length, 2);
  eq('[4] 删完重算一次', b.calls.recompute, 1);
}
{
  // 点 SVG 里的 path 也能删：按钮自己的监听挂在容器上，靠 closest 找
  const b = boot({
    pairs: [
      { from: 'a', to: 'A' },
      { from: 'b', to: 'B' },
    ],
  });
  b.mod.bind();
  b.mod.render();
  const rows = allOf(b.els.linkPairs, '.pair-row');
  const btn = rows[1].querySelector('.p-del');
  const svg = mkEl('svg');
  btn.appendChild(svg);
  const inner = mkEl('path');
  svg.appendChild(inner);
  b.els.linkPairs.fire('click', { target: inner });
  eq('[4] 点图标内部也能删', b.state.linkPairs, [{ from: 'a', to: 'A' }]);
}
{
  // 点到别的元素不删
  const b = boot({
    pairs: [
      { from: 'a', to: 'A' },
      { from: 'b', to: 'B' },
    ],
  });
  b.mod.bind();
  b.mod.render();
  const rows = allOf(b.els.linkPairs, '.pair-row');
  b.els.linkPairs.fire('click', { target: rows[0].querySelector('.p-from') });
  eq('[4] 点输入框不删', b.state.linkPairs.length, 2);
  b.els.linkPairs.fire('click', { target: b.els.linkPairs });
  eq('[4] 点空白不删', b.state.linkPairs.length, 2);
}
{
  // 钉住现状：dataset.idx 不是数字时 parseInt 得 NaN，splice(NaN, 1) 删的是第一条
  const b = boot({
    pairs: [
      { from: 'a', to: 'A' },
      { from: 'b', to: 'B' },
    ],
  });
  b.mod.bind();
  b.mod.render();
  const btn = allOf(b.els.linkPairs, '.p-del')[1];
  btn.dataset.idx = 'abc';
  b.els.linkPairs.fire('click', { target: btn });
  eq('[4] 序号不是数字时删的是第一条（钉住现状）', b.state.linkPairs, [{ from: 'b', to: 'B' }]);
}

// ── [5] 重画的各种形态 ───────────────────────────────────────────────
{
  const b = boot({ pairs: [] });
  b.mod.render();
  const hint = allOf(b.els.linkPairs, 'p')[0];
  ok('[5] 空表有提示', !!hint);
  eq('[5] 没链接时只说留空', hint.textContent, '未添加替换规则。留空 = 不替换。');
  eq('[5] 空表没有行', allOf(b.els.linkPairs, '.pair-row').length, 0);
}
{
  const b = boot({
    pairs: [],
    links: [
      { url: 'https://a.com/1', column: 'Link', count: 2 },
      { url: 'https://a.com/2', column: 'Caption', count: 1 },
    ],
  });
  b.mod.render();
  const hint = allOf(b.els.linkPairs, 'p')[0];
  has('[5] 有链接时告诉个数', hint.textContent, '2 个链接可以选');
}
{
  const b = boot({
    pairs: [{ from: '', to: '' }],
    links: [{ url: 'https://a.com/1', column: 'Link', count: 2 }],
  });
  b.mod.render();
  const hints = allOf(b.els.linkPairs, 'p');
  has('[5] 有行又有链接时说明下拉怎么用', hints[0].textContent, '下拉');
  has('[5] 说明可以手打域名', hints[0].textContent, 'example.com');
  eq('[5] 有链接时占位换成下拉那版', allOf(b.els.linkPairs, '.p-from')[0].attrs.placeholder, '从下拉选文件里的链接，或手打域名片段');
}
{
  const b = boot({ pairs: [{ from: '', to: '' }], links: [] });
  b.mod.render();
  const hints = allOf(b.els.linkPairs, 'p');
  eq('[5] 有行没链接时只有隐藏的命中提示', hints.length, 1);
  eq('[5] 那一条是命中提示', hints[0].attrs.id, 'linkHit');
  eq('[5] 没链接时占位是手打那版', allOf(b.els.linkPairs, '.p-from')[0].attrs.placeholder, '旧链接 / 域名片段');
  eq('[5] 命中提示先藏着', allOf(b.els.linkPairs, '#linkHit')[0].classList.contains('hidden'), true);
}
{
  const b = boot({ pairs: [{ from: 'a', to: 'A' }] });
  b.mod.render();
  const before = b.mod.getSeq();
  b.mod.render();
  const after = b.mod.getSeq();
  ok('[5] 每画一次 datalist 序号都涨', after > before, before + ' → ' + after);
  eq('[5] 重画后只留本行那个 datalist', allOf(b.els.linkPairs, 'datalist').length, 1);
  const row = allOf(b.els.linkPairs, '.pair-row')[0];
  const dl = row.querySelector('datalist');
  eq('[5] 输入框指向本行的下拉', row.querySelector('.p-from').attrs.list, dl.attrs.id);
}
{
  // 重画前先清空：先三行再一行，不能剩两条
  const b = boot({ pairs: [{ from: '1', to: '' }, { from: '2', to: '' }, { from: '3', to: '' }] });
  b.mod.render();
  eq('[5] 先三行', allOf(b.els.linkPairs, '.pair-row').length, 3);
  b.state.linkPairs = [{ from: '9', to: '' }];
  b.mod.render();
  eq('[5] 重画后只剩一条', allOf(b.els.linkPairs, '.pair-row').length, 1);
  eq('[5] 剩下的是新的那条', b.state.linkPairs[0].from, '9');
}
{
  const b = boot({ pairs: [{ from: 'a', to: 'A' }] });
  b.mod.render();
  eq('[5] 重画时会刷一下域名', b.calls.domains, 1);
  ok('[5] 重画时会刷命中提示', b.calls.hit >= 1);
}

// ── [6] 守护 ─────────────────────────────────────────────────────────
const pairsText = fnText(FN_PAIRS);
const renderText = fnText(FN_RENDER);
function fnText(t) {
  return t;
}
has('[6] 添加走 push 空对', pairsText, "state.linkPairs.push({ from: '', to: '' });");
has('[6] 添加后重画', pairsText, 'renderLinkPairs();');
has('[6] 扫描按钮先判存在', pairsText, 'if (els.linkScan) {');
has('[6] 提示空着才写', pairsText, 'if (els.linkScanHint && !els.linkScanHint.textContent) {');
has('[6] 输入从 DOM 反读整组', pairsText, "Array.from(els.linkPairs.querySelectorAll('.pair-row')).map(");
has('[6] 反读取 p-from', pairsText, "r.querySelector('.p-from').value");
has('[6] 反读取 p-to', pairsText, "r.querySelector('.p-to').value");
has('[6] 反读后存盘', pairsText, 'saveLast();');
has('[6] 反读后重算', pairsText, 'recompute();');
has('[6] 删除靠 closest 找按钮', pairsText, "var b = e.target.closest('.p-del');");
has('[6] 找不到就不动', pairsText, 'if (!b) return;');
has('[6] 序号用 parseInt', pairsText, 'parseInt(b.dataset.idx, 10)');
has('[6] 删除后重画并重算', pairsText, 'renderLinkPairs(); recompute();');
has('[6] 重画先清空', renderText, "els.linkPairs.textContent = '';");
n++;
