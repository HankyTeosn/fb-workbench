/* 03/popup.js 的队列渲染（状态胶囊 + 最多 8 行 + 进度条）
   跑法：node tools/verify-m03-queue.mjs

   render() 错了不报错：进度条停在 87%、胶囊报喜不报忧（有失败却说「3 已完成」）、
   文件名里的尖括号当 HTML 执行。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '03', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '：' + detail : ''));
}
function check(name, got, want) {
  const g = fmt(got);
  const w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v && typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
  return String(v);
}

/* ---------- 从源码里切 render()（按花括号配平） ---------- */
function slice(name) {
  const sig = 'function ' + name + '(';
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + name);
}

const RENDER = slice('render');

/* ---------- 极简假 DOM ---------- */
function mkEl(cls) {
  const el = {
    _cls: new Set(String(cls || '').split(/\s+/).filter(Boolean)),
    _children: [],
    innerHTML: '',
    textContent: '',
  };
  el.classList = {
    add(c) { el._cls.add(c); },
    remove(c) { el._cls.delete(c); },
    contains(c) { return el._cls.has(c); },
    toggle(c, on) { if (on === undefined) { el._cls.has(c) ? el._cls.delete(c) : el._cls.add(c); } else if (on) el._cls.add(c); else el._cls.delete(c); },
  };
  el.appendChild = (c) => { el._children.push(c); return c; };
  Object.defineProperty(el, 'className', {
    get() { return Array.from(el._cls).join(' '); },
    set(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  return el;
}

function mkEnv(queue) {
  const el = {};
  ['statPill', 'qList', 'qEmpty'].forEach((k) => { el[k] = mkEl(k); });
  el.qEmpty._cls.add('hidden');
  const state = { queue: queue || [], settings: null, prefer: 'hd' };
  const created = [];
  const document = {
    getElementById: (id) => el[id] || null,
    createElement: () => { const d = mkEl(); created.push(d); return d; },
  };
  /* fmtSize 照 shared/js/format.js:30 —— 0 与负数返回空串，
     「下载中」那条分支就是为它写的。桩写错就测不到那条。 */
  const fmtSize = (n) => {
    const b = Number(n);
    if (!b || b <= 0) return '';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(1) + ' MB';
  };
  const esc = (s) => String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const api = new Function('document', 'state', 'fmtSize', 'esc', 'var $ = function (id) { return document.getElementById(id); };' + RENDER + '\nreturn render;')(document, state, fmtSize, esc);
  return { api, el, state, created };
}

function run(queue) {
  const e = mkEnv(queue);
  e.api();
  return e;
}

function rows(e) {
  return e.el.qList._children.map((c) => c.innerHTML);
}

/* ---------- [1] 状态胶囊 ---------- */
console.log('[1] 状态胶囊');
{
  const e = run([]);
  check('[1] 空队列写「空闲」', e.el.statPill.textContent, '空闲');
  check('[1] 空队列灰底', e.el.statPill.className, 'pill pill-line');
}
{
  const e = run([
    { state: 'running', filename: 'a' },
    { state: 'pending', filename: 'b' },
    { state: 'done', filename: 'c' },
  ]);
  check('[1] 有在跑写条数', e.el.statPill.textContent, '2 进行中');
  check('[1] 有在跑蓝底', e.el.statPill.className, 'pill pill-brand');
}
{
  const e = run([
    { state: 'failed', filename: 'a', error: 'x' },
    { state: 'failed', filename: 'b', error: 'y' },
    { state: 'done', filename: 'c' },
  ]);
  check('[1] 只有失败写失败条数', e.el.statPill.textContent, '2 失败');
  check('[1] 只有失败红底', e.el.statPill.className, 'pill pill-err');
}
{
  const e = run([
    { state: 'done', filename: 'a' },
    { state: 'done', filename: 'b' },
    { state: 'done', filename: 'c' },
  ]);
  check('[1] 全好了写完成条数', e.el.statPill.textContent, '3 已完成');
  check('[1] 全好了绿底', e.el.statPill.className, 'pill pill-ok');
}

/* ---------- [2] 优先级 ---------- */
console.log('[2] 胶囊优先级');
{
  const e = run([
    { state: 'failed', filename: 'a', error: 'x' },
    { state: 'running', filename: 'b' },
  ]);
  check('[2] 在跑的压过失败', e.el.statPill.textContent, '1 进行中');
}
{
  const e = run([
    { state: 'done', filename: 'a' },
    { state: 'failed', filename: 'b', error: 'x' },
  ]);
  check('[2] 失败压过完成（不报喜不报忧）', e.el.statPill.textContent, '1 失败');
}
{
  const e = run([
    { state: 'canceled', filename: 'a' },
    { state: 'done', filename: 'b' },
  ]);
  check('[2] 已取消不占胶囊', e.el.statPill.textContent, '1 已完成');
}
{
  const e = run([]);
  check('[2] 空队列优先于一切', e.el.statPill.textContent, '空闲');
}

/* ---------- [3] 列表 ---------- */
console.log('[3] 列表');
{
  const q = [];
  for (let i = 0; i < 11; i++) q.push({ state: 'done', filename: 'f' + i });
  const e = run(q);
  check('[3] 最多渲染 8 行', e.el.qList._children.length, 8);
  check('[3] 最新（最后加入）的在最上面', rows(e)[0].indexOf('f10') >= 0, true);
  check('[3] 第八个是 f3', rows(e)[7].indexOf('f3') >= 0, true);
}
{
  const e = run([{ state: 'done', filename: 'a' }]);
  check('[3] 有任务时藏起空状态块', e.el.qEmpty._cls.has('hidden'), true);
}
{
  const e = run([]);
  check('[3] 空队列时显示空状态块', e.el.qEmpty._cls.has('hidden'), false);
  check('[3] 空队列不渲染行', e.el.qList._children.length, 0);
}

/* ---------- [4] 进度 ---------- */
console.log('[4] 进度条');
{
  const e = run([{ state: 'done', filename: 'a', bytes: 870, total: 1000 }]);
  ok('[4] 完成的一律 100%（不看 total）', rows(e)[0].indexOf('width:100%') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'done', filename: 'a', bytes: 0, total: 0 }]);
  ok('[4] 完成且没有总量也是 100%', rows(e)[0].indexOf('width:100%') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'running', filename: 'a', bytes: 500, total: 1000 }]);
  ok('[4] 跑一半 50%', rows(e)[0].indexOf('width:50%') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'running', filename: 'a', bytes: 300, total: 0 }]);
  ok('[4] 没总量时 0%', rows(e)[0].indexOf('width:0%') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'running', filename: 'a', bytes: 1500, total: 1000 }]);
  ok('[4] 超过总量也不超过 100%', rows(e)[0].indexOf('width:100%') >= 0, '实际 ' + rows(e)[0]);
}

/* ---------- [5] 文案 ---------- */
console.log('[5] 行内文案');
{
  check('[5] 已完成', rows(run([{ state: 'done', filename: 'a' }]))[0].indexOf('已完成') >= 0, true);
  check('[5] 失败带原因', rows(run([{ state: 'failed', filename: 'a', error: '403 没权限' }]))[0].indexOf('失败 · 403 没权限') >= 0, true);
  check('[5] 已取消', rows(run([{ state: 'canceled', filename: 'a' }]))[0].indexOf('已取消') >= 0, true);
  check('[5] 排队中', rows(run([{ state: 'pending', filename: 'a' }]))[0].indexOf('排队中') >= 0, true);
}
{
  const e = run([{ state: 'running', filename: 'a', bytes: 1048576, total: 3145728 }]);
  ok('[5] 有总量时写「已下 / 总量」（单位带空格）', rows(e)[0].indexOf('1.0 MB / 3.0 MB') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'running', filename: 'a', bytes: 2048, total: 0 }]);
  ok('[5] 没总量时只写已下多少', rows(e)[0].indexOf('2.0 KB') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'running', filename: 'a', bytes: 0, total: 0 }]);
  ok('[5] 一个字节没下写「下载中」', rows(e)[0].indexOf('下载中') >= 0, '实际 ' + rows(e)[0]);
}

/* ---------- [6] 文件名与类名 ---------- */
console.log('[6] 文件名');
{
  const e = run([{ state: 'done', filename: 'a.mp4', quality: '1080P' }]);
  const html = rows(e)[0];
  ok('[6] 有 filename 用它', html.indexOf('a.mp4') >= 0, '实际 ' + html);
  ok('[6] 画质写在右下', html.indexOf('<span>1080P</span>') >= 0, '实际 ' + html);
  ok('[6] 行上带状态类名', e.el.qList._children[0].className, 'q done');
}
{
  const e = run([{ state: 'done', filename: '', page: '我的主页', quality: '' }]);
  ok('[6] 没有 filename 用 page', rows(e)[0].indexOf('我的主页') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'done', filename: '<img src=x onerror=alert(1)>.mp4' }]);
  const html = rows(e)[0];
  ok('[6] 尖括号被转义（不能当 HTML 执行）', html.indexOf('&lt;img') >= 0 && html.indexOf('<img src=x') < 0, '实际 ' + html);
}
{
  const e = run([{ state: 'failed', filename: 'x', error: '<b>炸了</b>' }]);
  ok('[6] 错误文案也转义', rows(e)[0].indexOf('&lt;b&gt;') >= 0, '实际 ' + rows(e)[0]);
}
{
  const e = run([{ state: 'done', filename: 'q"uote.mp4' }]);
  ok('[6] 引号也转义（属性里不能截断）', rows(e)[0].indexOf('q&quot;uote') >= 0, '实际 ' + rows(e)[0]);
}

/* ---------- [7] 源码守护 ---------- */
console.log('[7] 源码守护');
{
  const guard = (name, probe) => ok('[7] ' + name, probe());
  guard('空队列先判', () => /if \(!q\.length\) \{/.test(RENDER) && RENDER.indexOf("pill.textContent = '空闲'") > 0);
  guard('在跑的判断在失败之前', () => RENDER.indexOf('else if (active)') < RENDER.indexOf('else if (failed)'));
  guard('失败判断在完成之前', () => RENDER.indexOf('else if (failed)') < RENDER.indexOf('pill-ok'));
  guard('最多 8 行', () => /\.slice\(0, 8\)/.test(RENDER));
  guard('倒序（新的在上）', () => /q\.slice\(\)\.reverse\(\)/.test(RENDER));
  guard('完成的一律 100%', () => /it\.state === 'done' \? 100 :/.test(RENDER));
  guard('进度上限 100', () => /Math\.min\(100, Math\.round/.test(RENDER));
  guard('文件名走 esc', () => /esc\(it\.filename \|\| it\.page\)/.test(RENDER));
  guard('行类名带状态', () => /'q ' \+ it\.state/.test(RENDER));
}

/* ---------- 汇总 ---------- */
const total = pass + fails.length;
if (fails.length) {
  console.log('');
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('');
  console.log('队列渲染 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败 / 共 ' + total + '）');
  process.exit(1);
}
console.log('');
console.log('✓ 队列渲染全部通过（' + total + ' 项）');
