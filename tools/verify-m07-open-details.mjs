/* 06/billing.js 的 openDetails —— 把「当前页」带到某一个账户的详情页
 *
 * 这是绑卡流程的第一道门。走错了整条链就废了，而且不报错：
 *   - 找不到行还硬点 → 点在别的户上，卡绑到上一个户
 *   - 没有「查看详情」却去点列表页的弹窗 → 弹窗不带账户身份，实测会把卡绑到上一个户
 *     （源码注释：「必须走 URL：列表页的弹窗不带账户身份，实测会把卡绑到上一个户上」）
 *   - 点了没跳转就当作成功 → 后面每一步都在错的页面上做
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
    parentElement: null,
    get children() { return el._children; },
    get textContent() { return el._text + el._children.map((c) => c.textContent).join(''); },
    set textContent(v) { el._text = String(v); el._children = []; },
    get innerText() { return el.textContent; },
    getBoundingClientRect() { return el._rect; },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(el._attrs, n) ? el._attrs[n] : null; },
    appendChild(c) { c.parentElement = el; el._children.push(c); return c; },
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
  sliceFn('function visibleErrorText('),
  sliceFn('function fail('),
  sliceFn('async function openDetails('),
].join('\n');

/* ---------- 假时钟 + 假 location ---------- */
function bootstrap(o) {
  o = o || {};
  let now = 0;
  let seq = 0;
  const queue = [];
  const body = mkEl('body');
  const doc = { body, documentElement: mkEl('html'), querySelectorAll: (s) => body.querySelectorAll(s), querySelector: (s) => body.querySelector(s) };
  const loc = {
    origin: 'https://business.facebook.com',
    _href: o.href || 'https://business.facebook.com/adsmanager/billing_hub/accounts?act=1',
    get href() { return loc._href; },
    set href(v) { loc._href = String(v); },
  };
  const clicks = [];
  const notes = [];
  const clickable = (el) => {
    if (!el) return false;
    clicks.push(el);
    if (typeof el._onClick === 'function') el._onClick();
    return true;
  };
  const sleep = (ms) => new Promise((r) => { queue.push({ at: now + (ms || 0), fn: r, id: ++seq }); });
  const rowById = o.rowById || (() => (o.row === undefined ? null : o.row));
  const api = new Function(
    'document', 'getComputedStyle', 'norm', 'clickable', 'sleep', 'Date', 'location', 'rowById',
    BODY + '\nreturn { openDetails, fail, visible, findByText };'
  )(doc, getComputedStyle, norm, clickable, sleep, { now: () => now }, loc, rowById);
  return { api, doc, loc, clicks, notes, queue, get now() { return now; }, tick() {
    queue.sort((a, b) => a.at - b.at || a.id - b.id);
    const t = queue.shift();
    now = Math.max(now, t.at);
    t.fn();
  } };
}

async function drive(promise, box) {
  let settled = false;
  let value;
  let error;
  promise.then((v) => { settled = true; value = v; }, (e) => { settled = true; error = e; });
  for (let guard = 0; guard < 5000 && !settled; guard++) {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    if (settled) break;
    if (!box.queue.length) throw new Error('假时钟卡住了：没有待触发的定时器，但 Promise 还没结束');
    box.tick();
  }
  if (error) throw error;
  return value;
}

/* ================= [1] 找不到这一行 ================= */
console.log('[1] 找不到这一行');
{
  const box = bootstrap({ row: null });
  let err = null;
  try { await drive(box.api.openDetails('123456', () => {}), box); } catch (e) { err = e; }
  ok('[1] 抛错', !!err, '没抛');
  ok('[1] 错误里带 actId', /123456/.test(err && err.message || ''), err && err.message);
  check('[1] URL 没被动过', box.loc.href, 'https://business.facebook.com/adsmanager/billing_hub/accounts?act=1');
  check('[1] 一次都没点', box.clicks.length, 0);
}

/* ================= [2] 没有「查看详情」→ 拼 URL 直达 ================= */
console.log('[2] 没有「查看详情」→ 拼 URL 直达');
{
  const row = mkEl('div', { text: '广告账户 123456 · 没卡的户' });
  const box = bootstrap({ row: row });
  /* 页面「跳转」：href 一改，waitFor 就命中 */
  const p = box.api.openDetails('123456', (s) => box.notes.push(s));
  /* 实现里先改 href 再等，所以这里等一次 tick 让 href 变 */
  await Promise.resolve(); await Promise.resolve();
  const r = await drive(p, box);
  check('[2] 返回 true', r, true);
  ok('[2] URL 拼成了详情页', /\/adsmanager\/billing_hub\/accounts\/details\?asset_id=123456$/.test(box.loc.href), box.loc.href);
  ok('[2] 用的是 origin 不是写死域名', box.loc.href.indexOf('https://business.facebook.com/') === 0, box.loc.href);
  check('[2] 提示说用链接直接打开', box.notes[0], '用链接直接打开这个户的详情页');
  check('[2] 没点任何东西', box.clicks.length, 0);
}

/* ================= [3] URL 直达也打不开 ================= */
console.log('[3] URL 直达也打不开');
{
  const row = mkEl('div', { text: '广告账户 123456' });
  const box = bootstrap({ row: row });
  /* 把 origin 变成一个不会匹配详情页正则的地址 —— 模拟跳转被弹窗吃掉 */
  box.loc._href = 'https://business.facebook.com/adsmanager/billing_hub/accounts?act=1';
  const origSet = Object.getOwnPropertyDescriptor(box.loc, 'href');
  /* 拦下 href 赋值：页面不跳，href 保持原样 */
  Object.defineProperty(box.loc, 'href', {
    get() { return 'https://business.facebook.com/adsmanager/billing_hub/accounts?act=1'; },
    set() { /* 跳转失败 */ },
  });
  let err = null;
  try { await drive(box.api.openDetails('123456', () => {}), box); } catch (e) { err = e; }
  Object.defineProperty(box.loc, 'href', origSet);
  ok('[3] 抛错（不假装成功）', !!err, '没抛');
  ok('[3] 错误里说打不开详情页', /打不开账户 123456 的详情页/.test(err && err.message || ''), err && err.message);
  ok('[3] 错误里带上当前地址方便排查', /当前 https:\/\//.test(err && err.message || ''), err && err.message);
}

/* ================= [4] 有「查看详情」，点一次就跳 ================= */
console.log('[4] 有「查看详情」，点一次就跳');
{
  const row = mkEl('div', { text: '广告账户 123456' });
  const btn = mkEl('div', { text: '查看详情', attrs: { role: 'button' } });
  row.appendChild(btn);
  const box = bootstrap({ row: row });
  btn._onClick = () => { box.loc.href = 'https://business.facebook.com/adsmanager/billing_hub/accounts/details?asset_id=123456'; };
  const r = await drive(box.api.openDetails('123456', (s) => box.notes.push(s)), box);
  check('[4] 返回 true', r, true);
  check('[4] 点的就是那个按钮', box.clicks.length, 1);
  ok('[4] 点了那个按钮', box.clicks[0] === btn);
  check('[4] 提示已打开详情', box.notes[0], '已打开账户详情');
  ok('[4] 只点了一次（没多补那一下）', box.notes.indexOf('第一次没跳转，又点了一次「查看详情」') < 0, JSON.stringify(box.notes));
}

/* ================= [5] 第一次没跳，再点一次 ================= */
console.log('[5] 第一次没跳，再点一次');
{
  const row = mkEl('div', { text: '广告账户 123456' });
  const btn = mkEl('div', { text: '查看详情', attrs: { role: 'button' } });
  row.appendChild(btn);
  const box = bootstrap({ row: row });
  let n = 0;
  btn._onClick = () => {
    n++;
    if (n === 1) return;  /* 第一次被浮层吃掉 */
    box.loc.href = 'https://business.facebook.com/adsmanager/billing_hub/accounts/details?asset_id=123456';
  };
  let r = null;
  let err = null;
  try { r = await drive(box.api.openDetails('123456', (s) => box.notes.push(s)), box); } catch (e) { err = e; }
  ok('[5] 没有抛错', err === null, err && err.message);
  check('[5] 返回 true', r, true);
  check('[5] 点了两次', box.clicks.length, 2);
  ok('[5] 记下了补点', (box.notes || []).indexOf('第一次没跳转，又点了一次「查看详情」') >= 0, JSON.stringify(box.notes));
}

/* ================= [6] 两次都没跳 ================= */
console.log('[6] 两次都没跳');
{
  const row = mkEl('div', { text: '广告账户 123456' });
  const btn = mkEl('div', { text: '查看详情', attrs: { role: 'button' } });
  row.appendChild(btn);
  const box = bootstrap({ row: row });
  let err = null;
  try { await drive(box.api.openDetails('123456', () => {}), box); } catch (e) { err = e; }
  ok('[6] 抛错', !!err, '没抛');
  ok('[6] 错误里说没进到详情页', /点了「查看详情」但没进到账户详情页/.test(err && err.message || ''), err && err.message);
  check('[6] 点了两次就停手（不无限重试）', box.clicks.length, 2);
}

/* ================= [7] actId 里的特殊字符要编码 ================= */
console.log('[7] actId 里的特殊字符要编码');
{
  const row = mkEl('div', { text: '广告账户 123&x=1' });
  const box = bootstrap({ row: row });
  await Promise.resolve(); await Promise.resolve();
  await drive(box.api.openDetails('123&x=1', () => {}), box);
  ok('[7] & 与 = 都被编码了', box.loc.href.indexOf('asset_id=123%26x%3D1') > 0, box.loc.href);
  ok('[7] 没有裸的 &x=1', box.loc.href.indexOf('&x=1') < 0, box.loc.href);
}

/* ================= [8] 源码守护 ================= */
console.log('[8] 源码守护');
const guards = [
  ['没「查看详情」时必须走 URL（列表页弹窗不带账户身份）',
    /const base = location\.origin \+ '\/adsmanager\/billing_hub\/accounts\/details\?asset_id=' \+ encodeURIComponent/],
  ['URL 里的 actId 要编码', /encodeURIComponent\(String\(actId/],
  ['点完之后要等 URL 真的变了才算数', /await waitFor\(\(\) => \(\/\\\/accounts\\\/details/],
  ['第一次没跳要再点一次', /const again = findByText\(rowById\(String\(actId \|\| ''\)\) \|\| document/],
  ['两次都不跳就抛错，不往下走', /if \(!ok\) throw fail\('点了「查看详情」但没进到账户详情页/],
  /* 这条一开始写成 /await sleep\(1500\);/ —— 结果 setDefaultCard 里也有同一句，
     openDetails 里删掉之后正则照样匹配，守护是绿的。改成只看这个函数体。 */
  ['进到详情页后要等页面渲染',
    () => /await sleep\(1500\);/.test(sliceFn('async function openDetails('))],
];
for (const [name, re] of guards) {
  ok('[8] ' + name, typeof re === 'function' ? re() : re.test(SRC));
}

console.log('');
if (failures) {
  console.log('✗ ' + failures + ' 项失败（' + (assertions - failures) + ' 过 / ' + failures + ' 失败）');
  process.exit(1);
} else {
  console.log('✓ 打开详情页全部通过（' + assertions + ' 项）');
}
