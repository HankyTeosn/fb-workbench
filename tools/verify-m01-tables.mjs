/* 2.5.160 buildTables / renderAll：表格实例与整页重画。
   测什么：narrow 列宽、幂等、emptyEl 隐藏、三个实例；renderAll 调了哪十个、按什么顺序。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 200)) + ' 里没有 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0, started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const BUILD = sliceBalanced('  function buildTables() {');
const ALL = sliceBalanced('  function renderAll() {');

function mkEl(tag) {
  const el = {
    tagName: tag || 'div', children: [], _text: '', _cls: [], dataset: {},
    classList: {
      add(c) { if (el._cls.indexOf(c) < 0) el._cls.push(c); },
      remove(c) { const i = el._cls.indexOf(c); if (i >= 0) el._cls.splice(i, 1); },
      contains(c) { return el._cls.indexOf(c) >= 0; },
      toggle(c, on) { if (on === undefined) { el._cls.indexOf(c) >= 0 ? el.classList.remove(c) : el.classList.add(c); } else if (on) el.classList.add(c); else el.classList.remove(c); },
    },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    remove() {},
    addEventListener() {},
    fire() {},
    querySelectorAll() { return []; },
  };
  Object.defineProperty(el, 'className', {
    get() { return el._cls.join(' '); },
    set(v) { el._cls = String(v).split(/\s+/).filter(Boolean); },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v); el.children.length = 0; },
  });
  if (!el.style) el.style = {};
  return el;
}

/* h 桩要真处理 class / text，否则列渲染的断言全是空串 */
function mkH() {
  return function (tag, attrs, kids) {
    const el = mkEl(tag);
    if (attrs) {
      if (attrs.class) el.className = attrs.class;
      if (attrs.text !== undefined) el.textContent = attrs.text;
      if (attrs.html !== undefined) el.innerHTML = attrs.html;
    }
    if (Array.isArray(kids)) kids.forEach((k) => el.appendChild(k));
    return el;
  };
}

/* U.VirtualTable 桩：记录每次构造的 (host, opts)，并给 emptyEl。 */
function bootBuild(o) {
  o = o || {};
  const calls = { made: [] };
  function VirtualTable(host, opts) {
    const inst = {
      host, opts, rows: [],
      setRows(r) { inst.rows = r; },
      emptyEl: mkEl('div'),
    };
    calls.made.push(inst);
    return inst;
  }
  const state = o.state || {};
  const els = { treeHost: mkEl('div'), tableHost: mkEl('div'), diffHost: mkEl('div') };
  const U = { VirtualTable };
  const win = { innerWidth: o.innerWidth === undefined ? 1200 : o.innerWidth };
  const fn = new Function('state', 'els', 'U', 'window', 'h', 'treeColumn', BUILD + '\nreturn buildTables;');
  const mod = fn(state, els, U, win, mkH(), o.treeColumn || (() => ({ key: 'tree', label: '', width: '1fr' })));
  return { fn: mod, state, els, calls, U };
}

/* ========== [1] buildTables ========== */
{
  const b = bootBuild({});
  b.fn();
  eq('[1] 建了三个表实例', b.calls.made.length, 3);
  eq('[1] 分别是树/表/diff', b.calls.made.map((x) => x.host === b.els.treeHost ? 'tree' : (x.host === b.els.tableHost ? 'table' : 'diff')), ['tree', 'table', 'diff']);
  eq('[1] 树表挂在 treeHost', b.state.treeTable, b.calls.made[0]);
  eq('[1] 表实例记到 state.tableTable', b.state.tableTable, b.calls.made[1]);
  eq('[1] diff 实例记到 state.diffTable', b.state.diffTable, b.calls.made[2]);
  eq('[1] 空状态文案', b.calls.made[0].opts.empty, '暂无数据');
  eq('[1] 行高', [b.calls.made[0].opts.rowHeight, b.calls.made[1].opts.rowHeight, b.calls.made[2].opts.rowHeight], [34, 34, 44]);
  eq('[1] 三列', b.calls.made[0].opts.columns.map((c) => c.label), ['', 'ID', '状态']);
  eq('[1] 树列来自 treeColumn', b.calls.made[0].opts.columns[0].key, 'tree');
  eq('[1] 表格与 diff 初始无列', [b.calls.made[1].opts.columns.length, b.calls.made[2].opts.columns.length], [0, 0]);
  eq('[1] 树表的空状态元素藏起来', b.calls.made[0].emptyEl.style.display, 'none');
}

{
  /* 幂等：第二次调用不再建实例 */
  const b = bootBuild({});
  b.fn();
  b.fn();
  b.fn();
  eq('[2] 连调三次只建三张表', b.calls.made.length, 3);
  const first = b.state.treeTable;
  b.fn();
  eq('[2] 还是同一个实例', b.state.treeTable, first);
}

{
  /* 窄屏：ID / 状态列压窄 */
  const b = bootBuild({ innerWidth: 560 });
  b.fn();
  const cols = b.calls.made[0].opts.columns;
  eq('[3] 窄屏 ID 宽 84px', cols[1].width, '84px');
  eq('[3] 窄屏状态宽 56px', cols[2].width, '56px');
}

{
  const b = bootBuild({ innerWidth: 561 });
  b.fn();
  const cols = b.calls.made[0].opts.columns;
  eq('[4] 宽一像素就不压窄', cols[1].width, '150px');
  eq('[4] 状态列 96px', cols[2].width, '96px');
}

{
  /* 两个渲染函数的行为 */
  const b = bootBuild({ innerWidth: 400 });
  b.fn();
  const cols = b.calls.made[0].opts.columns;
  const idCell = cols[1].render({ id: '1202100001' });
  eq('[5] ID 单元格用 mono', idCell._cls, ['mono', 'muted', 'truncate']);
  eq('[5] ID 文本', idCell.textContent, '1202100001');
  eq('[5] 没有 ID 给破折号', cols[1].render({}).textContent, '—');

  const okCell = cols[2].render({ status: 'ACTIVE' });
  has('[5] 状态 active 用绿标', okCell._cls.join(' '), 'pill-ok');
  eq('[5] 状态文本', okCell.textContent, 'ACTIVE');

  const paused = cols[2].render({ status: 'PAUSED' });
  has('[5] 非 active 用线框', paused._cls.join(' '), 'pill-line');
  ok('[5] 没有状态不画标', cols[2].render({}) === '');
}

/* ========== [6] renderAll ========== */
{
  const order = [];
  const names = ['renderFileList', 'renderRequiredChips', 'renderStats', 'renderLangInfo', 'renderCopyInfo', 'renderTree', 'renderTable', 'renderIssues', 'renderExport', 'renderStatus'];
  const api = {};
  names.forEach((n) => { api[n] = () => order.push(n); });
  const fn = new Function('renderFileList', 'renderRequiredChips', 'renderStats', 'renderLangInfo', 'renderCopyInfo', 'renderTree', 'renderTable', 'renderIssues', 'renderExport', 'renderStatus', ALL + '\nreturn renderAll;');
  const mod = fn(api.renderFileList, api.renderRequiredChips, api.renderStats, api.renderLangInfo, api.renderCopyInfo, api.renderTree, api.renderTable, api.renderIssues, api.renderExport, api.renderStatus);
  mod();
  eq('[6] 十个都调了', order.slice().sort(), names.slice().sort());
  eq('[6] 顺序：文件列表→必填→统计→语言→文案→树→表→问题→导出→状态', order, names);
}

/* ========== [7] 源码守护 ========== */
const guards = [
  ['[7] 幂等守卫', () => BUILD.indexOf('if (state.treeTable) return;') >= 0],
  ['[7] 窄屏阈值 560', () => BUILD.indexOf('window.innerWidth <= 560') >= 0],
  ['[7] 空状态藏起来', () => BUILD.indexOf("emptyEl.style.display = 'none'") >= 0],
  ['[7] 树表行高 34', () => /rowHeight:\s*34/.test(BUILD)],
  ['[7] diff 行高 44', () => /rowHeight:\s*44/.test(BUILD)],
  ['[7] 空状态文案', () => BUILD.indexOf("empty: '暂无数据'") >= 0],
  ['[7] renderAll 调十个', () => ALL.split('();').length === 11],
  ['[7] renderAll 里没有条件分支', () => ALL.indexOf('if (') < 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 表格实例与整页重画：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 表格实例与整页重画全部通过（' + pass + ' 项）');
