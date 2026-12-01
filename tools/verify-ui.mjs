/* shared/js/ui.js 的 VirtualTable 与两个小工具

   跑法：node tools/verify-ui.mjs

   虚拟表格这块错起来很难看：
     - 可见范围算错 → 滚到中间看到一片空白（行没渲染）
     - 行点击闭包住旧的 rows → 数据换了一批以后，点第 3 行选中的是上一批的第 3 行
       （源码里那行注释「用 that.rows 而非闭包里的 rows」就是为这个写的）
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

/* ---------- 极简假 DOM ---------- */

function mkEl(tag) {
  const el = {
    nodeType: 1,
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    innerHTML: '',
    style: {},
    dataset: {},
    attrs: {},
    children: [],
    listeners: {},
    clientHeight: 400,
    clientWidth: 800,
    scrollTop: 0,
    scrollLeft: 0,
    _text: '',
    appendChild(c) {
      if (c && c.nodeType === 11) { c.children.forEach((x) => this.children.push(x)); return c; }
      this.children.push(c);
      return c;
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    removeEventListener(t, fn) {
      const a = this.listeners[t] || [];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  Object.defineProperty(el, 'textContent', {
    get() { return this._text; },
    set(v) { this._text = String(v); if (!v) this.children.length = 0; },
    configurable: true,
  });
  return el;
}

function fakeDoc() {
  return {
    createElement: mkEl,
    createTextNode: (s) => ({ nodeType: 3, text: String(s) }),
    createDocumentFragment: () => ({ nodeType: 11, children: [], appendChild(c) { this.children.push(c); } }),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function loadUI() {
  const domSrc = fs.readFileSync(path.join(EXT, 'shared', 'js', 'dom.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(EXT, 'shared', 'js', 'ui.js'), 'utf8');
  const doc = fakeDoc();
  const win = {
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) { fn(); return 1; },
    cancelAnimationFrame() {},
    location: { href: 'https://fixture.test/' },
    navigator: { clipboard: { writeText: async () => {} } },
  };
  new Function('window', 'document', 'self', domSrc)(win, doc, win);
  new Function('window', 'document', 'self', uiSrc)(win, doc, win);
  return { K: win.FBKit, doc, win };
}

/* 造一张表：cols 有 render 时用它，没 render 时取 row[key] */
function mkTable(opts) {
  const { K } = loadUI();
  const container = mkEl('div');
  const t = new K.VirtualTable(container, Object.assign({
    columns: [
      { key: 'name', label: '名字', width: '200px' },
      { key: 'id', label: 'ID', align: 'right' },
    ],
    rowHeight: 34,
  }, opts || {}));
  return { t, container, K };
}

/* 从 tbody 里把 .vt-row 挑出来 */
function dataRows(t) {
  return (t.tbody.children || []).filter((tr) => tr.className && tr.className.indexOf('vt-row') === 0);
}
function spacerRows(t) {
  return (t.tbody.children || []).filter((tr) => tr.className === 'vt-spacer');
}

console.log('[1] 空数据走空态');
{
  const { t } = mkTable();
  t.setRows([]);
  check('空态显示成 flex', t.emptyEl.style.display === 'flex', t.emptyEl.style.display);
  check('表格藏起来', t.scroller.style.display === 'none', JSON.stringify(t.scroller.style.display));
  check('一条数据行都不渲染', dataRows(t).length === 0, String(dataRows(t).length));
  check('空态文案用默认的', t.emptyEl.textContent === '暂无数据', t.emptyEl.textContent);

  const { t: t2 } = mkTable({ empty: '还没导入文件' });
  t2.setRows([]);
  check('空态文案可以自定义', t2.emptyEl.textContent === '还没导入文件', t2.emptyEl.textContent);
}

console.log('[2] 有数据：空态收起、行出来');
{
  const { t } = mkTable();
  t.setRows([{ name: 'a', id: 1 }, { name: 'b', id: 2 }]);
  check('空态收起', t.emptyEl.style.display === 'none', t.emptyEl.style.display);
  check('表格显示出来', t.scroller.style.display === '', JSON.stringify(t.scroller.style.display));
  const rows = dataRows(t);
  check('两行都在', rows.length === 2, String(rows.length));
  check('第一行两个格子', rows[0].children.length === 2, String(rows[0].children.length));
  check('没 render 的列取 row[key]', rows[0].children[0].textContent === 'a', rows[0].children[0].textContent);
  check('数字也转成字符串', rows[0].children[1].textContent === '1', rows[0].children[1].textContent);
  check('行的 dataset 有下标', rows[1].dataset.index === 1, String(rows[1].dataset.index));
  check('短列表没有上下占位', spacerRows(t).length === 0, String(spacerRows(t).length));
}

console.log('[3] render 的三种返回值');
{
  const { t } = mkTable({
    columns: [
      { key: 'n', render: (r) => String(r.n) },
      { key: 'n2', render: (r) => (r.n > 1 ? null : r.n) },
      { key: 'n3', render: () => undefined },
    ],
  });
  t.setRows([{ n: 1 }, { n: 2 }]);
  const rows = dataRows(t);
  check('render 给字符串直接写', rows[0].children[0].textContent === '1', rows[0].children[0].textContent);
  check('render 给 null 当空串（不是 "null"）', rows[1].children[1].textContent === '', JSON.stringify(rows[1].children[1].textContent));
  check('render 给数字也能写', rows[0].children[1].textContent === '1', rows[0].children[1].textContent);
  check('render 给 undefined 也是空串', rows[0].children[2].textContent === '', JSON.stringify(rows[0].children[2].textContent));
  check('null 那格不会 append 东西', rows[1].children[1].children.length === 0, '');
}

console.log('[4] 可见范围与上下占位');
{
  const { t } = mkTable();
  const rows = [];
  for (let i = 0; i < 1000; i++) rows.push({ name: 'r' + i, id: i });
  t.setRows(rows);

  check('1000 行不会全渲染', t.tbody.children.length < 40, String(t.tbody.children.length));
  check('起手 start 是 0', t.start === 0, String(t.start));
  check('end 覆盖一屏 + buffer', t.end > 10 && t.end < 40, String(t.end));
  check('顶部没占位（在顶上）', spacerRows(t).length === 1, String(spacerRows(t).length));
  check('底部占位高度 = (n - end) * 34', spacerRows(t)[0].style.height === ((1000 - t.end) * 34) + 'px', spacerRows(t)[0].style.height);

  t.scroller.scrollTop = 34 * 100;
  t._render(true);
  check('滚到 100 行后 start 往前留 6 行 buffer', t.start === 94, String(t.start));
  const sp = spacerRows(t);
  check('现在上下都有占位', sp.length === 2, String(sp.length));
  check('顶部占位高度 = start * 34', sp[0].style.height === (94 * 34) + 'px', sp[0].style.height);
  check('第一行数据是第 94 行', dataRows(t)[0].dataset.index === 94, String(dataRows(t)[0].dataset.index));
}

console.log('[5] 同一范围不重复渲染，force 才重画');
{
  const { t } = mkTable();
  const rows = [];
  for (let i = 0; i < 200; i++) rows.push({ name: 'r' + i, id: i });
  t.setRows(rows);
  const before = t.tbody.children.length;
  t._render(false);
  check('范围没变就不动 DOM', t.tbody.children.length === before, '');
  t._render(true);
  check('force 之后还是同样的行数（重画了但内容一样）', t.tbody.children.length === before, '');
}

console.log('[6] 行点击拿的是当前这一批数据（不是闭包里的旧数组）');
{
  let got = null;
  const { t } = mkTable({ onRowClick: (row, i) => { got = { row, i }; } });
  t.setRows([{ name: 'old0' }, { name: 'old1' }]);
  const oldRows = dataRows(t);
  check('先渲染出旧的两行', oldRows.length === 2, String(oldRows.length));

  t.setRows([{ name: 'new0' }, { name: 'new1' }, { name: 'new2' }]);
  /* 拿第一批那个 tr 的点击监听（setRows 之后 DOM 已经换掉了，这里直接调旧节点上挂的回调） */
  const handler = oldRows[1].listeners.click[0];
  handler();
  check('点旧的第 2 行，回调拿到新数据的第 2 行', got && got.row && got.row.name === 'new1', JSON.stringify(got && got.row));
  check('下标也对得上', got && got.i === 1, String(got && got.i));
}

console.log('[7] 高亮与 scrollTo');
{
  const { t } = mkTable();
  const rows = [];
  for (let i = 0; i < 300; i++) rows.push({ name: 'r' + i, id: i });
  t.setRows(rows);

  t.scrollTo(150, false);
  check('scrollTo 把这一行卷到中间', t.scroller.scrollTop === Math.max(0, 150 * 34 - 400 / 2), String(t.scroller.scrollTop));
  check('flash:false 不留高亮', t.highlight === -1, String(t.highlight));
  const hit = dataRows(t).filter((tr) => tr.className.indexOf('flash') > 0);
  check('flash:false 时没有 flash 行', hit.length === 0, String(hit.length));

  t.scrollTo(200);
  check('默认留高亮', t.highlight === 200, String(t.highlight));
  const hit2 = dataRows(t).filter((tr) => tr.className.indexOf('flash') > 0);
  check('高亮那一行带 flash 类', hit2.length === 1, String(hit2.length));

  t.scrollTo(-1);
  check('越界下标直接忽略', t.highlight === 200, String(t.highlight));
  t.scrollTo(9999);
  check('超上界也忽略', t.highlight === 200, String(t.highlight));
}

console.log('[8] setRows 会把滚动条拉回顶部');
{
  const { t } = mkTable();
  const rows = [];
  for (let i = 0; i < 300; i++) rows.push({ name: 'r' + i, id: i });
  t.setRows(rows);
  t.scroller.scrollTop = 5000;
  t.setRows([{ name: 'x' }]);
  check('换数据后 scrollTop 归零', t.scroller.scrollTop === 0, String(t.scroller.scrollTop));
  check('高亮也清掉', t.highlight === -1, String(t.highlight));
}

console.log('[9] updateColumns 会重建表头');
{
  const { t, container } = mkTable();
  t.setRows([{ name: 'a', id: 1 }]);
  t.updateColumns([{ key: 'name', label: '只有名字' }]);
  check('表头只剩一列', t.table.children[1].children[0].children.length === 1, String(t.table.children[1].children[0].children.length));
  check('数据行也只剩一格', dataRows(t)[0].children.length === 1, String(dataRows(t)[0].children.length));
  check('容器里还是一套表格（没重复堆）', container.children.length === 2, String(container.children.length));
}

console.log('[10] destroy 收干净');
{
  const { t, container } = mkTable();
  t.setRows([{ name: 'a' }]);
  t.destroy();
  check('容器清空', container.children.length === 0, String(container.children.length));
  check('内部引用置空', t.scroller === null && t.tbody === null, '');
  t._render(true);
  check('destroy 之后再渲染不炸（直接返回）', true, '');
}

console.log('[11] debounce / rafThrottle');
{
  const { K } = loadUI();
  let calls = 0;
  const d = K.debounce(() => { calls++; }, 0);
  d(); d(); d();
  check('连续三次只准备跑一次', calls === 0, String(calls));

  let n = 0;
  const r = K.rafThrottle(() => { n++; });
  r(); r(); r();
  check('一帧内多次调用只跑一次', n === 1, String(n));
}

console.log('[11b] 界面上的版本号跟着 manifest 走');
{
  /* stampVersions 在 ui.js 里加载即跑，直接 loadUI 是测不到第二遍的。
     所以把那段切出来单独跑，chrome.runtime.getManifest 按用例伪造。 */
  const src = fs.readFileSync(path.join(EXT, 'shared', 'js', 'ui.js'), 'utf8');
  const from = src.indexOf('  var VERSION_RE = ');
  const to = src.indexOf('  /* ui.js 是在 body 里引的', from);
  check('ui.js 里能找到 stampVersions 那段', from >= 0 && to > from, 'from=' + from + ' to=' + to);
  const FN = src.slice(from, to);

  const mkChrome = (version) => ({
    runtime: { getManifest: () => ({ version: version }) },
  });

  /* 造几个 .ver 节点，textContent 按传入的字符串初始化 */
  function run(texts, chrome) {
    const nodes = texts.map((t) => {
      const el = mkEl('span');
      el.textContent = t;
      return el;
    });
    const doc = {
      readyState: 'complete',
      querySelectorAll: (sel) => (sel === '.ver, #ver' ? nodes : []),
      addEventListener() {},
    };
    const stampVersions = new Function('chrome', 'document', FN + '\nreturn stampVersions;')(chrome, doc);
    stampVersions();
    return nodes.map((el) => el.textContent);
  }

  const out = run(['v2.7.12 · 工作台', 'v2.7.12', '通用视频下载器 v9.9.9'], mkChrome('2.7.51'));
  check('换成了 manifest 里的版本', out[0] === 'v2.7.51 · 工作台' && out[1] === 'v2.7.51', JSON.stringify(out));
  check('前缀说明文字留着', out[2] === '通用视频下载器 v2.7.51', out[2]);

  const other = run(['v2.7.12'], mkChrome('3.0.0'));
  check('manifest 变了就跟着变（不缓存）', other[0] === 'v3.0.0', other[0]);

  const keep = run(['读取令牌中…', '—', ''], mkChrome('2.7.51'));
  check('认不出格式的一律不动', keep[0] === '读取令牌中…' && keep[1] === '—' && keep[2] === '', JSON.stringify(keep));

  const same = run(['v2.7.51'], mkChrome('2.7.51'));
  check('已经是对的就不重写', same[0] === 'v2.7.51', same[0]);

  /* 没扩展环境（比如本地直开 html）时不能炸，也别乱改 */
  const noChrome = run(['v2.7.12'], undefined);
  check('没有 chrome 就不动、也不抛', noChrome[0] === 'v2.7.12', noChrome[0]);

  const thrower = run(['v2.7.12'], { runtime: { getManifest() { throw new Error('no'); } } });
  check('getManifest 抛错就原样留着', thrower[0] === 'v2.7.12', thrower[0]);

  const junk = run(['v2.7.12'], mkChrome('probe-mx1xb8l1'));
  check('manifest 版本是脏的就别往界面上写', junk[0] === 'v2.7.12', junk[0]);

  const src2 = fs.readFileSync(path.join(EXT, 'shared', 'js', 'ui.js'), 'utf8');
  check('版本号只从 getManifest 取，不写死', /'v' \+ chrome\.runtime\.getManifest\(\)\.version/.test(src2), '');
  check('只在 DOMContentLoaded 前才等，之后就立刻跑', /document\.readyState === 'loading'/.test(src2), '');
}

console.log('[12] 源码守护');
{
  const src = fs.readFileSync(path.join(EXT, 'shared', 'js', 'ui.js'), 'utf8');
  check('行点击用 that.rows 不是闭包里的 rows', /tr\.addEventListener\('click', \(function \(idx\) \{[\s\S]{0,120}that\.opts\.onRowClick\(that\.rows\[idx\]/.test(src), '');
  check('可见范围带 buffer', /var buffer = 6;/.test(src), '');
  check('空态与表格互斥显示', /this\.emptyEl\.style\.display = n \? 'none' : 'flex'/.test(src), '');
  check('同一范围短路', /if \(!force && start === this\.start && end === this\.end\) return;/.test(src), '');
  check('destroy 会 disconnect ResizeObserver', /this\._ro\.disconnect\(\)/.test(src), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 虚拟表格全部通过（${assertions} 项）`);
