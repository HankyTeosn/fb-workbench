/* 公共库 · format.js / dom.js

   跑法：node tools/verify-shared.mjs

   这两个文件是全部七个模块的底座：
     - format.js 里 fmt.bytes 与 fmt.size **语义不同**（0 显示 '0 B' vs ''），
       合并过一次就会让 01 表格里的 0 变成空白
     - dom.js 的 h() 里 text 走 textContent、html 走 innerHTML，
       这一条是防注入的底线，改错了就是「用户粘个标题就能执行脚本」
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

function fakeDoc() {
  function el(tag) {
    return {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      innerHTML: '',
      style: {},
      dataset: {},
      attrs: {},
      children: [],
      listeners: {},
      appendChild(c) { this.children.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
      removeEventListener() {},
    };
  }
  return {
    createElement: el,
    createTextNode: (s) => ({ nodeType: 3, text: s }),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function load(file, doc) {
  const src = fs.readFileSync(path.join(EXT, 'shared', 'js', file), 'utf8');
  const win = {};
  new Function('window', 'document', 'self', src)(win, doc || fakeDoc(), win);
  return win.FBKit;
}

console.log('[1] fmt.num：千分位，坏值给 0');
{
  const { fmt } = load('format.js');
  check('1234567 有千分位', fmt.num(1234567) === '1,234,567', fmt.num(1234567));
  check('0 是 0', fmt.num(0) === '0', fmt.num(0));
  check('null 是 0', fmt.num(null) === '0', fmt.num(null));
  check('空串是 0', fmt.num('') === '0', fmt.num(''));
  check('abc 是 0', fmt.num('abc') === '0', fmt.num('abc'));
  check('数字字符串能算', fmt.num('2048') === '2,048', fmt.num('2048'));
}

console.log('[2] fmt.bytes 与 fmt.size 是两种语义');
{
  const { fmt } = load('format.js');
  check('bytes(0) 显示 0 B（表格里不能空）', fmt.bytes(0) === '0 B', fmt.bytes(0));
  check('size(0) 显示空（队列里不占位）', fmt.size(0) === '', JSON.stringify(fmt.size(0)));
  check('bytes(null) 也是 0 B', fmt.bytes(null) === '0 B', fmt.bytes(null));
  check('bytes(-1) 也是 0 B', fmt.bytes(-1) === '0 B', fmt.bytes(-1));

  check('bytes(1023) 还是字节', fmt.bytes(1023) === '1023 B', fmt.bytes(1023));
  check('bytes(1500) 一位小数', fmt.bytes(1500) === '1.5 KB', fmt.bytes(1500));
  check('bytes(1048576) 是 1.0 MB', fmt.bytes(1048576) === '1.0 MB', fmt.bytes(1048576));
  check('bytes(15728640) 十以上不要小数', fmt.bytes(15728640) === '15 MB', fmt.bytes(15728640));
  check('bytes(1099511627776) 到 TB', fmt.bytes(1099511627776) === '1.0 TB', fmt.bytes(1099511627776));

  check('size(1500) 取整到 KB', fmt.size(1500) === '1 KB', fmt.size(1500));
  check('size(2560) 四舍五入到 3 KB', fmt.size(2560) === '3 KB', fmt.size(2560));
  check('size(1048576) 是 1.0 MB', fmt.size(1048576) === '1.0 MB', fmt.size(1048576));
  check('size(1073741824) 是 1.0 GB', fmt.size(1073741824) === '1.0 GB', fmt.size(1073741824));

  check('两者在 0 上确实不同（合并就会坏）', fmt.bytes(0) !== fmt.size(0), '');
}

console.log('[3] fmt.time / fmt.date');
{
  const { fmt } = load('format.js');
  const t = new Date(2026, 9, 22, 14, 5, 33).getTime();
  check('time 补零', fmt.time(t) === '2026-10-22 14:05', fmt.time(t));
  check('time 坏值给空串', fmt.time('nope') === '', JSON.stringify(fmt.time('nope')));
  check('date 默认用横杠', fmt.date(t) === '20261022-1405', fmt.date(t));
  check('date 可以换分隔符', fmt.date(t, '') === '202610221405', fmt.date(t, ''));
  check('date 坏值给空串', fmt.date('nope') === '', JSON.stringify(fmt.date('nope')));
  check('date 不给参数就当现在', /^\d{8}-\d{4}$/.test(fmt.date()), fmt.date());
}

console.log('[4] fmt.ago：边界与未来时间');
{
  const { fmt } = load('format.js');
  const now = Date.now();
  check('刚刚', fmt.ago(now - 5000) === '刚刚', fmt.ago(now - 5000));
  check('59 秒还是刚刚', fmt.ago(now - 59000) === '刚刚', fmt.ago(now - 59000));
  check('60 秒变分钟', fmt.ago(now - 60000) === '1 分钟前', fmt.ago(now - 60000));
  check('125 秒是 2 分钟前', fmt.ago(now - 125000) === '2 分钟前', fmt.ago(now - 125000));
  check('一小时', fmt.ago(now - 3600000) === '1 小时前', fmt.ago(now - 3600000));
  check('一天', fmt.ago(now - 86400000) === '1 天前', fmt.ago(now - 86400000));
  check('未来时间给空串（时钟偏差不该显示「-1 天前」）', fmt.ago(now + 600000) === '', JSON.stringify(fmt.ago(now + 600000)));
  check('坏值给空串', fmt.ago('nope') === '', JSON.stringify(fmt.ago('nope')));
}

console.log('[5] fmt.dur');
{
  const { fmt } = load('format.js');
  check('0 秒', fmt.dur(0) === '0:00', fmt.dur(0));
  check('83 秒', fmt.dur(83) === '1:23', fmt.dur(83));
  check('一小时零三分三秒', fmt.dur(3723) === '1:02:03', fmt.dur(3723));
  check('负数当 0', fmt.dur(-5) === '0:00', fmt.dur(-5));
  check('null 当 0', fmt.dur(null) === '0:00', fmt.dur(null));
  check('小数向下取整', fmt.dur(9.9) === '0:09', fmt.dur(9.9));
}

console.log('[6] dom.esc：五个实体全转');
{
  const K = load('dom.js');
  check('& < > " \' 全转', K.esc('a&b<c>d"e\'f') === 'a&amp;b&lt;c&gt;d&quot;e&#39;f', K.esc('a&b<c>d"e\'f'));
  check('null 给空串', K.esc(null) === '', JSON.stringify(K.esc(null)));
  check('数字也能转', K.esc(42) === '42', K.esc(42));
  check('已转义的不重复转', K.esc('&amp;') === '&amp;amp;', K.esc('&amp;'));
}

console.log('[7] dom.h：text 与 html 必须分开');
{
  const K = load('dom.js');
  const a = K.h('div', { class: 'x' }, ['hello']);
  check('class 落到 className', a.className === 'x', a.className);
  check('子节点进去了', a.children.length === 1 && a.children[0].text === 'hello', JSON.stringify(a.children));

  const b = K.h('span', { text: '<img src=x onerror=alert(1)>' }, []);
  check('text 走 textContent（不当 HTML 解析）', b.textContent === '<img src=x onerror=alert(1)>', b.textContent);
  check('text 不会写进 innerHTML', b.innerHTML === '', b.innerHTML);

  const c = K.h('span', { html: '<b>粗</b>' }, []);
  check('html 才走 innerHTML', c.innerHTML === '<b>粗</b>', c.innerHTML);

  const d = K.h('i', { title: 'x', hidden: true, skip: null, off: false }, [null, false, 'z']);
  check('true 属性写成空串', d.attrs.hidden === '', JSON.stringify(d.attrs));
  check('null / false 属性跳过', !('skip' in d.attrs) && !('off' in d.attrs), JSON.stringify(d.attrs));
  check('null / false 子节点跳过', d.children.length === 1 && d.children[0].text === 'z', JSON.stringify(d.children));
}

console.log('[8] dom.h：事件、style、dataset');
{
  const K = load('dom.js');
  let hit = 0;
  const a = K.h('button', { onclick: () => { hit++; } }, []);
  check('on* 绑到 addEventListener', (a.listeners.click || []).length === 1, JSON.stringify(Object.keys(a.listeners)));
  a.listeners.click[0]();
  check('回调真的能跑', hit === 1, String(hit));

  const b = K.h('div', { style: { color: 'red' }, dataset: { p: '1080' } }, []);
  check('style 合进去', b.style.color === 'red', JSON.stringify(b.style));
  check('dataset 合进去', b.dataset.p === '1080', JSON.stringify(b.dataset));

  const c = K.h('div', { onclick: 'alert(1)' }, []);
  check('on* 不是函数时当普通属性（不能执行字符串）', !(c.listeners.click) && c.attrs.onclick === 'alert(1)', JSON.stringify(c.attrs));
}

console.log('[9] dom.icon');
{
  const K = load('dom.js');
  check('认识的图标出 svg', /^<svg /.test(K.icon('check')), K.icon('check').slice(0, 20));
  check('默认 16 号', K.icon('check').indexOf('width="16"') > 0, '');
  check('可以指定大小', K.icon('check', 24).indexOf('width="24"') > 0, '');
  check('不认识的给空串（不是 undefined）', K.icon('nope') === '', JSON.stringify(K.icon('nope')));
  check('每个图标都带 aria-hidden', K.icon('trash').indexOf('aria-hidden="true"') > 0, '');
}

console.log('[10] 源码守护');
{
  const fmtSrc = fs.readFileSync(path.join(EXT, 'shared', 'js', 'format.js'), 'utf8');
  const domSrc = fs.readFileSync(path.join(EXT, 'shared', 'js', 'dom.js'), 'utf8');
  check('format 里 bytes 和 size 是两个函数', /bytes: function/.test(fmtSrc) && /size: function/.test(fmtSrc), '');
  check('size(0) 返回空串', /size: function \(b\) \{\s*if \(!b \|\| b <= 0\) return '';/.test(fmtSrc), '');
  check('bytes(0) 返回 0 B', /bytes: function \(n\) \{\s*if \(!n \|\| n <= 0\) return '0 B';/.test(fmtSrc), '');
  check('dom 的 text 分支是 textContent', /k === 'text'\) el\.textContent = v/.test(domSrc), '');
  check('dom 的 html 分支限制在可信模板（有注释）', /仅用于可信模板/.test(domSrc), '');
  check('esc 覆盖五个实体', /\[&<>"'\]\/g/.test(domSrc), '');
  check('delegate 沿 parentNode 往上找', /el = el\.parentNode/.test(domSrc), '');
  check('on 返回解绑函数', /return function \(\) \{ el\.removeEventListener/.test(domSrc), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 公共库全部通过（${assertions} 项）`);
