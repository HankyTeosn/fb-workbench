/* 2.5.132 · 06/popup.js 的忽略名单、导出、上次广告主、阶段切换
   跑：node tools/verify-m06-popup-flows.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = fmt(got);
  const w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：「' + text + '」里没有「' + sub + '」');
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

function sliceConst(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到常量：' + signature);
  const end = SRC.indexOf(';', at);
  return SRC.slice(at, end + 1);
}

/* ---------- 假的元素与文档 ---------- */
function mkEl(tag, opts) {
  const o = opts || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    _cls: new Set(String(o.class || '').split(/\s+/).filter(Boolean)),
    _children: [],
    _listeners: {},
    dataset: o.dataset || {},
    style: {},
    textContent: o.text === undefined ? '' : o.text,
    title: '',
    /* className 与 classList 联动：源码里两种写法都有（`row.className = 'item'` 与 `classList.add`） */
    get className() { return Array.from(el._cls).join(' '); },
    set className(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
    get classList() {
      const self = el;
      return {
        add: (c) => self._cls.add(c),
        remove: (c) => self._cls.delete(c),
        contains: (c) => self._cls.has(c),
        toggle: (c, on) => { if (on === undefined) { self._cls.has(c) ? self._cls.delete(c) : self._cls.add(c); } else if (on) self._cls.add(c); else self._cls.delete(c); },
      };
    },
    appendChild(c) { el._children.push(c); return c; },
    addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
    fire(t, ev) { (el._listeners[t] || []).forEach((fn) => fn(ev || {})); },
    querySelector() { return null; },
  };
  return el;
}

/* ---------- [1] onlyCurrent ---------- */
console.log('[1] 只看当前户');
{
  const f = new Function('currentAct', 'D', 'return ' + sliceFn('function onlyCurrent()').replace(/[$]/g, 'D') + '; onlyCurrent;');
  /* $ 只认 onlyCur：把选择器写错成别的 id 时必须拿不到元素 */
  const run = (act, checked) => f(act, (id) => (id === 'onlyCur' ? (checked === undefined ? null : { checked }) : null))();
  check('[1] 没有当前户 → false', run('', true), false);
  check('[1] 有当前户但没勾 → false', run('123', false), false);
  check('[1] 有当前户且勾了 → true', run('123', true), true);
  check('[1] 没有那个勾选框 → false', run('123', undefined), false);
}

/* ---------- [2]/[3]/[4]/[5] 忽略名单 ---------- */
const IGN_FNS = ['saveIgnored', 'syncIgnoreBtn', 'ignoreLastFails', 'clearIgnored'].map((n) => sliceFn('function ' + n + '(') || sliceFn('async function ' + n + '('));
const IGN_FNS2 = ['async function saveIgnored(', 'function syncIgnoreBtn(', 'async function ignoreLastFails(', 'async function clearIgnored('].map(sliceFn);
/* IGNORE_KEY 从源码切：测试里重写一遍字面量的话，生产常量改坏也测不到 */
const IGNORE_KEY_VAL = new Function(sliceConst('const IGNORE_KEY') + '\nreturn IGNORE_KEY;')();

function bootIgn(opts) {
  const o = opts || {};
  const els = o.els || {};
  const $ = (id) => els[id] || null;
  const store = o.store || {};
  const calls = { set: [], toast: [], render: 0 };
  const chrome = {
    /* set 桩要真的异步：不 await 的实现当场看不到写入，才测得出漏掉的 await */
    storage: { local: { set: (obj) => new Promise((r) => setImmediate(() => { calls.set.push(obj); Object.assign(store, obj); r(); })) } },
  };
  let ign = new Set(o.ignored || []);
  let items = o.items || [];
  const selected = new Set(o.selected || []);
  const lastFails = o.lastFails || [];
  let factory;
  try {
    factory = new Function(
      'chrome', '$', 'items', 'selected', 'lastFails', 'IGNORE_KEY', 'toast', 'renderItems', 'ignored',
      'let itemsV = items; let selectedV = selected;'
      + IGN_FNS2.join('\n') + '\n'
      + 'ignored = new Set(ignored);'
      + '; return {'
      + ' saveIgnored: saveIgnored, syncIgnoreBtn: syncIgnoreBtn, ignoreLastFails: ignoreLastFails, clearIgnored: clearIgnored,'
      + ' getItems: () => itemsV, getIgnored: () => ignored, getSelected: () => selectedV,'
      + ' };',
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  /* 这几个函数直接写模块级 items / selected，所以让它们在沙箱里也变成可赋值的本地变量 */
  return { api: null, els, calls, store, items, selected, lastFails, get ign() { return ign; }, set ign(v) { ign = v; }, build: () => factory(chrome, $, items, selected, lastFails, IGNORE_KEY_VAL, (m) => calls.toast.push(m), () => { calls.render++; }, ign) };
}

console.log('[2] 存忽略名单');
{
  const b = bootIgn({ ignored: ['a', 'b'] });
  const a = b.build();
  await a.saveIgnored();
  check('[2] 写的是 m06.ignored', Object.keys(b.calls.set[0] || {})[0], 'm06.ignored');
  check('[2] 内容是数组（不是 Set）', Array.isArray(b.calls.set[0]['m06.ignored']), true);
  check('[2] 两项都在', (b.calls.set[0]['m06.ignored'] || []).join(','), 'a,b');
}

console.log('[3] 忽略按钮的显隐与文案');
{
  const u = mkEl('button');
  const b = bootIgn({ ignored: [], els: { unignoreBtn: u } });
  const a = b.build();
  a.syncIgnoreBtn();
  check('[3] 空的时候藏起来', u._cls.has('hidden'), true);
  check('[3] 文案写 0 条', u.textContent, '恢复忽略的 0 条');

  const u2 = mkEl('button');
  u2.classList.add('hidden');   /* 一开始是藏着的，只写隐藏不写显示的实现会露馅 */
  const b2 = bootIgn({ ignored: ['x', 'y'], els: { unignoreBtn: u2 } });
  b2.build().syncIgnoreBtn();
  check('[3] 有内容就露出来', u2._cls.has('hidden'), false);
  check('[3] 文案写 2 条', u2.textContent, '恢复忽略的 2 条');

  const b3 = bootIgn({ ignored: ['x'] });
  ok('[3] 没有那个按钮也不抛', (() => { try { b3.build().syncIgnoreBtn(); return true; } catch (e) { return false; } })());
}


console.log('[4] 把删不掉的移出列表（干净版）');
{
  function mk(opts) {
    const els = { scanHint: mkEl('div') };
    const store = {};
    const toasts = [];
    const calls = { renders: 0, sets: [] };
    const chrome = { storage: { local: { set: (o) => new Promise((r) => setImmediate(() => { calls.sets.push(o); Object.assign(store, o); r(); })) } } };
    const itemsIn = opts.items;
    const selIn = new Set(opts.selected || []);
    let items = itemsIn.slice();
    let selected = new Set(selIn);
    let ignored = new Set(opts.ignored || []);
    const lastFails = opts.lastFails || [];
    const fn = new Function(
      'chrome', '$', 'IGNORE_KEY', 'toast', 'renderItems',
      'let items, selected, ignored, lastFails;'
      + 'return function (init) {'
      + ' items = init.items; selected = init.selected; ignored = init.ignored; lastFails = init.lastFails;'
      + IGN_FNS2.join('\n')
      + '; return { ignoreLastFails: ignoreLastFails, clearIgnored: clearIgnored, syncIgnoreBtn: syncIgnoreBtn, saveIgnored: saveIgnored,'
      + '  get items() { return items; }, get selected() { return selected; }, get ignored() { return ignored; } };'
      + '};',
    );
    const build = fn(chrome, (id) => els[id] || null, 'm06.ignored', (m, t) => toasts.push({ m, t }), () => { calls.renders++; });
    const api = build({ items, selected, ignored, lastFails });
    return { api, calls, toasts, els, store };
  }

  const b = mk({
    items: [{ id: 'a', state: 'fail' }, { id: 'b', state: 'ok' }, { id: 'c', state: 'fail' }],
    selected: ['a', 'c'],
    lastFails: [],
  });
  await b.api.ignoreLastFails();
  check('[4] 两条失败的进了忽略名单', Array.from(b.api.ignored).sort().join(','), 'a,c');
  check('[4] 从列表里移出', b.api.items.map((x) => x.id).join(','), 'b');
  check('[4] 从选中里去掉', Array.from(b.api.selected).join(','), '');
  check('[4] 重绘了一次', b.calls.renders, 1);
  check('[4] 存了盘', b.calls.sets.length, 1);
  has('[4] 提示条数', b.els.scanHint.textContent, '已把 2 条移出列表');
  has('[4] 说清它们还在账户里', b.els.scanHint.textContent, '仍在账户里');
  check('[4] toast', b.toasts[0] && b.toasts[0].m, '已忽略 2 条');

  const b2 = mk({ items: [{ id: 'a', state: 'fail' }], lastFails: ['z1'], selected: [] });
  await b2.api.ignoreLastFails();
  check('[4] lastFails 优先', Array.from(b2.api.ignored).join(','), 'z1');

  const b3 = mk({ items: [{ id: 'a', state: 'ok' }], selected: [] });
  await b3.api.ignoreLastFails();
  check('[4] 没有失败项什么都不做', b3.calls.sets.length, 0);
  check('[4] toast 说这次没有失败项', b3.toasts[0] && b3.toasts[0].m, '这次没有失败项');
}

console.log('[5] 恢复忽略');
{
  function mk(ignored) {
    const store = {};
    const toasts = [];
    const sets = [];
    const chrome = { storage: { local: { set: (o) => new Promise((r) => setImmediate(() => { sets.push(o); Object.assign(store, o); r(); })) } } };
    const u = mkEl('button');
    const els = { unignoreBtn: u };
    let ign = new Set(ignored);
    const fn = new Function(
      'chrome', '$', 'IGNORE_KEY', 'toast',
      'let ignored;'
      + 'return function (init) { ignored = init;'
      + IGN_FNS2.join('\n')
      + '; return { clearIgnored: clearIgnored, syncIgnoreBtn: syncIgnoreBtn, get ignored() { return ignored; } }; };',
    );
    const api = fn(chrome, (id) => els[id] || null, 'm06.ignored', (m, t) => toasts.push({ m, t }))(ign);
    return { api, sets, toasts, u };
  }

  const b = mk(['a', 'b', 'c']);
  await b.api.clearIgnored();
  check('[5] 清空', b.api.ignored.size, 0);
  check('[5] 写了一次', b.sets.length, 1);
  check('[5] 存的是空数组（不是没写）', JSON.stringify((b.sets[0] || {})['m06.ignored']), '[]');
  check('[5] 按钮藏起来', b.u._cls.has('hidden'), true);
  has('[5] 提示恢复了几条', b.toasts[0] && b.toasts[0].m, '已恢复 3 条');
  has('[5] 说清会再出现', b.toasts[0] && b.toasts[0].m, '重新扫描会再次出现');
}

/* ---------- [6] 导出 CSV ---------- */
console.log('[6] 导出清单');
{
  const EXPORT_FNS = ['function csv(', 'function stamp(', 'function exportList('].map(sliceFn);
  function bootExport(opts) {
    const o = opts || {};
    const toasts = [];
    const blobs = [];
    const clicks = [];
    const revoked = [];
    const timers = [];
    const doc = {
      createElement(tag) {
        const el = mkEl(tag);
        if (tag === 'a') { el.click = () => clicks.push(el); }
        return el;
      },
    };
    class FakeBlob {
      constructor(parts, opt) { this.parts = parts; this.type = (opt || {}).type; blobs.push(this); }
    }
    const urlArgs = [];
    const fakeURL = {
      createObjectURL: (b) => { urlArgs.push(b); return 'blob:fake'; },
      revokeObjectURL: (u) => { revoked.push(u); },
    };
    const D = o.Date || globalThis.Date;
    const fn = new Function(
      'items', 'toast', 'document', 'Blob', 'URL', 'setTimeout', 'Date',
      EXPORT_FNS.join('\n') + '\n; return { exportList: exportList, csv: csv };',
    );
    return {
      api: fn(o.items || [], (m, t) => toasts.push({ m, t }), doc, FakeBlob, fakeURL, (f, ms) => { timers.push({ f, ms }); return 1; }, D),
      toasts, blobs, clicks, revoked, timers, urlArgs,
    };
  }

  const empty = bootExport({ items: [] });
  empty.api.exportList();
  check('[6] 没数据不导出', empty.blobs.length, 0);
  check('[6] 提示还没扫描', empty.toasts[0] && empty.toasts[0].m, '还没扫描');

  const b = bootExport({
    items: [
      { id: '111', name: '带,逗号', actId: 'act_1', campaignId: 'c1', adsetId: 's1', status: 'ACTIVE', effectiveStatus: 'DISAPPROVED', reason: '说"引号"', state: 'ok' },
      { id: '222', name: '普通', actId: 'act_1', campaignId: 'c2', adsetId: 's2', status: 'PAUSED', effectiveStatus: 'WITH_ISSUES', reason: '文案', state: 'fail', message: '删除被拒' },
      { id: '333', name: '第一行\n第二行', actId: 'act_2', campaignId: 'c3', adsetId: 's3', status: 'ACTIVE', effectiveStatus: 'DISAPPROVED', reason: '理由', state: '' },
    ],
    Date: class extends globalThis.Date { static now() { return 1700000000000; } constructor() { super(1700000000000); } },
  });
  b.api.exportList();
  check('[6] 生成了一个 blob', b.blobs.length, 1);
  check('[6] 类型是 csv', b.blobs[0].type, 'text/csv;charset=utf-8');
  const text = b.blobs[0].parts.join('');
  has('[6] 有 BOM（Excel 才认 UTF-8）', text, '\ufeff');
  has('[6] 表头九列', text, 'Ad ID,Ad Name,Account ID,Campaign ID,Ad Set ID,Status,Effective Status,Reason,Result');
  has('[6] 用 CRLF 换行', text, '\r\n');
  has('[6] 名字里的逗号被包起来', text, '"带,逗号"');
  has('[6] 理由里的引号双写', text, '"说""引号"""');
  has('[6] 删成功写 deleted', text, ',deleted');
  has('[6] 失败写 failed: 原因', text, ',failed: 删除被拒');
  has('[6] 没处理写 pending', text, ',pending');
  /* 整行深比：任何一列写错（比如把 actId 写成 id）立刻能看出来 */
  check('[6] 第一行整行对得上', text.split('\r\n')[1],
    '111,"带,逗号",act_1,c1,s1,ACTIVE,DISAPPROVED,"说""引号""",deleted');
  /* 只含换行、没有逗号和引号的字段也必须被包起来 */
  check('[6] 只含换行的字段也包起来了', text.indexOf('"第一行\n第二行"') >= 0, true);
  check('[6] 点了一次下载', b.clicks.length, 1);
  check('[6] 文件名精确到分钟', b.clicks[0] && b.clicks[0].download, '被拒广告清单-20231115-0613.csv');
  check('[6] createObjectURL 收到的是导出的那个 Blob', b.urlArgs.length === 1 && b.urlArgs[0] === b.blobs[0], true);
  check('[6] 下载链接指向同一个 URL', b.clicks[0] && b.clicks[0].href, 'blob:fake');
  check('[6] 4 秒后回收 URL', b.timers[0] && b.timers[0].ms, 4000);
}

/* ---------- [7] 上次的广告主 ---------- */
console.log('[7] 记住上次选的广告主');
{
  const sliceAny = (n) => {
    const a = SRC.indexOf('async function ' + n + '(');
    if (a >= 0) return sliceFn('async function ' + n + '(');
    return sliceFn('function ' + n + '(');
  };
  const ADV = [sliceConst("const LASTADV_KEY"), sliceAny('recallAdvertiser'), sliceAny('rememberAdvertiser')];
  function bootAdv(opts) {
    const o = opts || {};
    const store = Object.assign({}, o.store || {});
    const sets = [];
    const chrome = {
      storage: { local: {
        get: async (k) => ({ [k]: store[k] }),
        set: (obj) => new Promise((r) => setImmediate(() => { sets.push(obj); Object.assign(store, obj); r(); })),
      } },
    };
    const D = o.Date || { now: () => 1700000000000 };
    const fn = new Function('chrome', 'Date', ADV.join('\n') + '\n; return { recallAdvertiser: recallAdvertiser, rememberAdvertiser: rememberAdvertiser };');
    return { api: fn(chrome, D), store, sets };
  }

  /* 2.7.39 起 recallAdvertiser 返回 {beneficiary, payer} 而不是裸字符串：
     某些地区建广告组必须同时给付款方，只记广告主会让每次重建都退回 3858636。 */
  let b = bootAdv({ store: { 'm06.lastAdv': { 123: { beneficiary: '甲公司', at: 1 } } } });
  check('[7] 认得的户取回来', await b.api.recallAdvertiser('123'), { beneficiary: '甲公司', payer: '' });
  check('[7] 旧存档只有广告主也能读（payer 补空串）',
    (await b.api.recallAdvertiser('123')).payer, '');
  check('[7] 不认得的户返回 null', await b.api.recallAdvertiser('999'), null);
  /* 存档里故意放一个空串键：只看『拿不到』的话，删掉判空也照样通过 */
  {
    const e = bootAdv({ store: { 'm06.lastAdv': { '': { beneficiary: '串户公司', at: 0 } } } });
    check('[7] 没有户也返回 null（存档里有个空串键）', await e.api.recallAdvertiser(''), null);
  }
  {
    const f = bootAdv({ store: { 'm06.lastAdv': { 77: { beneficiary: '戊公司', payer: '己公司', at: 2 } } } });
    check('[7] 付款方一起记起来了', await f.api.recallAdvertiser('77'), { beneficiary: '戊公司', payer: '己公司' });
  }

  b = bootAdv();
  await b.api.rememberAdvertiser('123', '乙公司', '');
  check('[7] 写了一次', b.sets.length, 1);
  check('[7] 没给付款方就存空串（不是 undefined）',
    ((b.sets[0] || {})['m06.lastAdv'] || {})['123'].payer, '');
  {
    const g = bootAdv();
    await g.api.rememberAdvertiser('88', '庚公司', '辛公司');
    check('[7] 付款方一起存下来',
      ((g.sets[0] || {})['m06.lastAdv'] || {})['88'], { beneficiary: '庚公司', payer: '辛公司', at: 1700000000000 });
  }
  check('[7] 按户存', ((b.sets[0] || {})['m06.lastAdv'] || {})['123'] instanceof Object ? b.sets[0]['m06.lastAdv']['123'].beneficiary : undefined, '乙公司');
  check('[7] 带时间', ((b.sets[0] || {})['m06.lastAdv'] || {})['123'] instanceof Object ? b.sets[0]['m06.lastAdv']['123'].at : undefined, 1700000000000);

  b = bootAdv();
  await b.api.rememberAdvertiser('', '丙公司');
  check('[7] 没户不存', b.sets.length, 0);
  await b.api.rememberAdvertiser('123', '');
  check('[7] 没名字不存', b.sets.length, 0);

  /* 只留最近 20 个户 */
  const bag = {};
  /* at 与插入顺序故意相反：按插入倒序不再等于按时间倒序 */
  for (let i = 0; i < 25; i++) bag['k' + i] = { beneficiary: 'x', at: 24 - i };
  b = bootAdv({ store: { 'm06.lastAdv': bag } });
  await b.api.rememberAdvertiser('new', '丁公司');
  const kept = Object.keys(b.sets[0]['m06.lastAdv']);
  check('[7] 只留 20 个户', kept.length, 20);
  ok('[7] 新加的那个还在', kept.indexOf('new') >= 0);
  ok('[7] 最老的那个被删了（k24 的 at 最小）', kept.indexOf('k24') < 0);
}

/* ---------- [8] 阶段切换 ---------- */
console.log('[8] 四步导航');
{
  const fn = new Function('$', 'return ' + sliceFn('function setStage(') + '; setStage;');
  const pane = mkEl('div');
  const set = fn((id) => (id === 'paneImport' ? pane : null));
  set(1); check('[8] 1', pane.dataset.stage, '1');
  set(3); check('[8] 3', pane.dataset.stage, '3');
  set(9); check('[8] 超过 4 夹到 4', pane.dataset.stage, '4');
  set(0); check('[8] 小于 1 夹到 1', pane.dataset.stage, '1');
  set('abc'); check('[8] 非数字当 1', pane.dataset.stage, '1');
  const none = fn(() => null);
  ok('[8] 没有那个元素也不抛', (() => { try { none(2); return true; } catch (e) { return false; } })());
  const noDs = mkEl('div');
  noDs.dataset = null;
  ok('[8] 元素没有 dataset 也不抛', (() => { try { fn(() => noDs)(2); return true; } catch (e) { return false; } })());
}

/* ---------- [9] 重建结果行 ---------- */
console.log('[9] 重建结果行');
{
  const fn = new Function('document', 'return ' + sliceFn('function pushRebuildRow(') + '; pushRebuildRow;');
  const doc = { createElement: (t) => mkEl(t) };
  const push = fn(doc);

  const list = mkEl('div');
  push(list, '系列 A', 'ok', '建了 3 条');
  const row = list._children[0];
  check('[9] 加了一行', list._children.length, 1);
  check('[9] 行有 item 类', row._cls.has('item'), true);
  const meta = row._children[0];
  check('[9] 标题', meta._children[0].textContent, '系列 A');
  check('[9] 说明', meta._children[1].textContent, '建了 3 条');
  const pill = row._children[1];
  check('[9] 成功是 pill-ok', pill.className, 'pill pill-ok');
  check('[9] 文案「已建」', pill.textContent, '已建');
  check('[9] 没有放行按钮', row._children.length, 2);

  const list2 = mkEl('div');
  push(list2, '系列 B', 'fail', '');
  const row2 = list2._children[0];
  check('[9] 失败是 pill-err', row2._children[1].className, 'pill pill-err');
  check('[9] 文案「失败」', row2._children[1].textContent, '失败');
  check('[9] 说明空也是空串', row2._children[0]._children[1].textContent, '');

  const list3 = mkEl('div');
  push(list3, '系列 C', 'partial', '部分');
  check('[9] 部分失败是 pill-warn', list3._children[0]._children[1].className, 'pill pill-warn');
  check('[9] 文案「部分失败」', list3._children[0]._children[1].textContent, '部分失败');

  /* warn 是「整批成功、有东西被跳过」，不能说成失败：
     视频读不到时那几条广告确实没建，但另外五条建好了，
     写「部分失败」会让人去 Ads Manager 里翻哪几条失败了。 */
  const list3b = mkEl('div');
  push(list3b, '系列 D', 'warn', '跳过了 2 条');
  check('[9b] warn 用同一套配色', list3b._children[0]._children[1].className, 'pill pill-warn');
  check('[9b] warn 文案是「注意」不是「部分失败」', list3b._children[0]._children[1].textContent, '注意');

  const list4 = mkEl('div');
  let forgot = 0;
  push(list4, '系列 D', 'ok', '', () => { forgot++; });
  const btn = list4._children[0]._children[2];
  check('[9] 有回调就有放行按钮', btn && btn.textContent, '核对后放行');
  has('[9] 按钮说明写清后果', btn && btn.title, '下次续建会重试');
  btn.fire('click');
  check('[9] 点了会回调', forgot, 1);
}

/* ---------- [10] 未完成的重建 ---------- */
console.log('[10] 上次没建完要提一句');
{
  /* 这个函数现在读两个 key：存档和「每次都从头建」的勾选。
     mock 必须按 key 分答，否则第二个 key 永远拿到 null，等于没测到。 */
  function mk(stored, busy, fresh) {
    const card = mkEl('div', { class: 'hidden' });
    const stat = mkEl('div');
    const els = { rebuildCard: card, rbStat: stat };
    const chrome = {
      storage: {
        local: {
          get: async (k) => ({
            [k]: k === 'm06.freshBuild' ? (fresh === true) : ((stored && stored[k]) || null),
          }),
        },
      },
    };
    const fn = new Function(
      'chrome', '$', 'rebuildBusy', 'FRESH_BUILD_KEY',
      sliceFn('function rebuildFailureStats(') + '\n' + sliceFn('function failureCountText(') + '\nreturn ' + sliceFn('async function showUnfinishedRebuild(') + '; showUnfinishedRebuild;',
    );
    return { run: fn(chrome, (id) => els[id] || null, busy, 'm06.freshBuild'), card, stat };
  }

  const wrap = (v) => (v === null ? null : { 'm06.rebuild': v });
  let b = mk(wrap({ finished: false, actId: 'act_9', done: ['c1', 'c2'], total: 5 }), false);
  await b.run();
  check('[10] 卡片露出来', b.card._cls.has('hidden'), false);
  has('[10] 说清是哪个户', b.stat.textContent, 'act_9');
  has('[10] 说清进度', b.stat.textContent, '2/5');
  has('[10] 说清下一步', b.stat.textContent, '重新选择同一份表后点重建继续');

  b = mk(wrap({ finished: true, actId: 'act_9', done: [], total: 5 }), false);
  await b.run();
  check('[10] 已经建完就不提', b.card._cls.has('hidden'), true);
  check('[10] 也不写文案', b.stat.textContent, '');

  b = mk(wrap({ finished: false, actId: 'act_9', done: [], total: 5 }), true);
  await b.run();
  check('[10] 正在建的时候不提', b.card._cls.has('hidden'), true);

  b = mk(null, false);
  await b.run();
  check('[10] 没有存档不提', b.card._cls.has('hidden'), true);

  const card = mkEl('div', { class: 'hidden' });
  const stat = mkEl('div');
  const chrome = { storage: { local: { get: async () => { throw new Error('storage 挂了'); } } } };
  const fn = new Function('chrome', '$', 'rebuildBusy', 'FRESH_BUILD_KEY', sliceFn('function rebuildFailureStats(') + '\n' + sliceFn('function failureCountText(') + '\nreturn ' + sliceFn('async function showUnfinishedRebuild(') + '; showUnfinishedRebuild;');
  await fn(chrome, (id) => ({ rebuildCard: card, rbStat: stat })[id] || null, false, 'm06.freshBuild')();
  has('[10] 读存档失败要说出来', stat.textContent, '读取重建存档失败：storage 挂了');

  /* 勾着「每次都从头建」时要换个说法：不能再催人去「点重建继续」，
     那会让他以为还会接着建，实际会把存档清掉重来。 */
  b = mk(wrap({ finished: false, actId: 'act_9', done: ['c1', 'c2'], total: 5 }), false, true);
  await b.run();
  has('[10] 勾了从头建就说会清掉重来', b.stat.textContent, '当前勾着「每次都从头建」');
  check('[10] 勾了从头建就不再劝「继续」', b.stat.textContent.indexOf('点重建继续') < 0, true);
}

/* ---------- [11] 源码守护 ---------- */
console.log('[11] 源码守护');
const guards = [
  ['忽略名单只存数组', /\[IGNORE_KEY\]: Array\.from\(ignored\)/.test(SRC)],
  ['忽略按钮文案带条数', /u\.textContent = '恢复忽略的 ' \+ ignored\.size \+ ' 条';/.test(SRC)],
  ['忽略后从选中里去掉', /ids\.forEach\(\(id\) => selected\.delete\(id\)\);/.test(SRC)],
  ['导出用 BOM', /'\\ufeff' \+ lines\.join\('\\r\\n'\)/.test(SRC)],
  ['导出 4 秒后回收 URL', /setTimeout\(\(\) => URL\.revokeObjectURL\(a\.href\), 4000\);/.test(SRC)],
  ['广告主记忆只留 20 个户', /keys\.slice\(20\)\.forEach\(\(k\) => \{ delete bag\[k\]; \}\);/.test(SRC)],
  ['阶段夹在 1..4', /Math\.max\(1, Math\.min\(4, Number\(n\) \|\| 1\)\)/.test(SRC)],
  ['回放行按钮有 title', /我已在 Ads Manager 看过：这条确实没建成/.test(SRC)],
  ['未完成的判定要两个条件', /if \(saved && !saved\.finished && !rebuildBusy\)/.test(SRC)],
  /* 「重新建不要续上上次的」：勾了就得真清，光让 resume 不命中不够——
     停靠副本还在的话，回到那一户又会接回来 */
  ['从头建读勾选', /const freshBuild = !!\(\$\('rbFresh'\) \|\| \{\}\)\.checked;/.test(SRC)],
  ['从头建要删存档', /if \(freshBuild\) \{[\s\S]{0,200}?remove\('m06\.rebuild'\)/.test(SRC)],
  ['从头建要清停靠副本', /saved = null;\s*\n\s*await dropParked\(target\);/.test(SRC)],
  ['从头建时不接回停靠', /if \(!freshBuild\) \{\s*\n\s*try \{\s*\n\s*const parked/.test(SRC)],
  ['续建确认里给出换成从头建的办法', /要从头重新建：点取消，勾上「每次都从头建」，再点一次。/.test(SRC)],
  ['勾选要记住', /chrome\.storage\.local\.set\(\{ \[FRESH_BUILD_KEY\]: rbFresh\.checked \}\)/.test(SRC)],
  ['读存档失败不抛出去', /catch \(e\) \{ \$\('rbStat'\)\.textContent = '读取重建存档失败：' \+ e\.message; \}/.test(SRC)],
  /* 额度用完（80004）不能显示成「未连上」「复制失败」——那是让人去查网络和登录 */
  ['令牌探测撞额度不算「未连上」', /if \(e\.code === 'QUOTA_EXHAUSTED'\) \{\s*\$\('whoami'\)\.textContent = '接口额度用完（code 80004）';/.test(SRC)],
  ['额度分支不走诊断面板', (function () {
    const i = SRC.indexOf("$('whoami').textContent = '接口额度用完（code 80004）'");
    if (i < 0) return false;
    /* 只看到 return 为止：再往后就是通用 catch 的 runDiag，那本来就该走 */
    const seg = SRC.slice(i, i + 250);
    return seg.indexOf('return;') > 0 && seg.indexOf('runDiag()') < 0;
  })()],
  ['建组前探测撞额度就停', /if \(e\.code === 'QUOTA_EXHAUSTED'\) \{\s*pushRebuildRow\(\$\('copyList'\), '✗ 接口额度用完（code 80004）'/.test(SRC)],
  ['建组前探测撞额度会放开入口', /接口额度用完（code 80004）'[\s\S]{0,700}?stopRebuild\(\)\.catch/.test(SRC)],
];
for (const [name, cond] of guards) ok('[11] ' + name, cond);

/* ---------- 整批停下时，弹窗要说清「为什么停」 ----------
   后台 jobState 早就把 blocked / tokenDead 带回来了（2.7.4 补的），
   但弹窗 merge 只留进度数字，中段就把原因丢了：用户看到「失败 7 条」，
   以为这些广告删不掉，其实是一条令牌过期、后面根本没法试。 */
ok('[12] 弹窗 merge 里留住了停批原因', /blocked:\s*d\.blocked \|\| last\.blocked/.test(SRC));
ok('[12] 弹窗 merge 里留住了「是不是令牌」', /tokenDead:\s*d\.tokenDead === true/.test(SRC));
ok('[12] 收尾先判「整批停下」而不是只说失败条数', /if \(snap && snap\.stopped && snap\.blocked\)/.test(SRC));
ok('[12] 令牌那条给的是「去重新登录」', /授权失效，后面的请求都会以同样的方式失败/.test(SRC));
ok('[12] 令牌那条不把原因推给广告本身', /不是这些广告删不掉/.test(SRC));

/* ---------- 像素不在这个户：单独一档，别混进「主页读不到」 ----------
   2026-11-26 实测：巴铁.xlsx 缺 200000000000002、帖子.xlsx 缺 200000000000003，
   26 个活户里一个都没有。处理方式跟主页完全不同——主页是换号，像素是共享或改表里的 ID。 */
ok('[13] 像素缺失单独一档', /r\.fatal === 'PIXEL_MISSING'/.test(SRC));
ok('[13] 标题说清「一个对象都没建」', /像素不在这个户（一个对象都没建）/.test(SRC));
ok('[13] 把原始 fatalCode 带上（批量层靠它决定停不停）', /fatalCode = r\.fatal;/.test(SRC));
ok('[13] toast 给出够长的原因', /r\.fatal === 'PIXEL_MISSING'[\s\S]{0,600}?toast\(fatalMessage\.slice\(0, 260\)/.test(SRC));

/* 断线后重发会制造第二套对象：运行真正的 call()，检查创建消息次数及宿主缓存。 */
console.log('[14] 长任务断线禁止盲降级');
{
  const helpers = ['async function rebuildSnapshot(', 'function rebuildChannelError(']
    .filter(sig => SRC.includes(sig)).map(sliceFn).join('\n');
  function bootCall(o = {}) {
    const sent = [];
    const entry = { key: 'c:0', name: 'A', owner: 'off-owner', tabId: 7, result: o.result };
    const saved = { runId: 'r1', planHash: 'h1', actId: '1', entries: [entry] };
    const chrome = {
      storage: { local: { get: async () => { if (o.storageError) throw new Error('storage down'); return { 'm06.rebuild': saved }; } } },
      tabs: { sendMessage: async (id, msg) => {
        sent.push(['tab', msg]);
        if (msg.type === 'rebuildOwner') {
          if (o.tabUnknown) throw new Error('probe channel closed');
          return { ok: true, result: { alive: !!o.tabAlive } };
        }
        return { ok: true, result: { result: { complete: true }, runId: 'r1' } };
      } },
    };
    const FBKit = { sendBg: async msg => {
      sent.push(['off', msg]);
      if (msg.type === 'rebuildOwner') return { ok: true, result: { alive: !!o.offAlive } };
      if (o.business) return { ok: false, code: 'API_ERROR', error: 'Meta rejected' };
      if (o.noKit) return { ok: false, code: 'NO_KIT' };
      if (o.empty) return undefined;
      throw new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received');
    } };
    const make = new Function('chrome', 'FBKit', `let opsHostOk = 1; let rebuildTabId = 7;
      const ensureOpsHost = async () => true; const findWorker = async () => 7;
      ${helpers}\n${sliceFn('async function call(')}
      return { call, snapshot: typeof rebuildSnapshot === 'function' ? rebuildSnapshot : null, peek: () => opsHostOk };`);
    return { ...make(chrome, FBKit), sent, saved };
  }
  const payload = { type: 'rebuildCampaign', campaign: { name: 'A' }, actId: '1', opts: { runId: 'r1', planHash: 'h1', campaignKey: 'c:0' } };
  for (const type of ['rebuildCampaign', 'beginRebuild']) {
    for (const host of ['off', 'tab']) {
      const b = bootCall({ [host + 'Alive']: true });
      let e;
      try { await b.call({ ...payload, type, base: b.saved }); } catch (err) { e = err; }
      has(`[14] ${type}/${host} 提示仍在建`, e?.message, '后台还在建，去 Meta 看');
      check(`[14] ${type}/${host} 无页签重发`, b.sent.filter(([h, m]) => h === 'tab' && m.type === type).length, 0);
      check(`[14] ${type}/${host} 宿主缓存不变`, b.peek(), 1);
      check(`[14] ${type}/${host} 两个执行体都探测`, b.sent.filter(([, m]) => m.type === 'rebuildOwner').length, 2);
    }
  }
  const dead = bootCall(); await dead.call(payload);
  check('[14] 双方明确不在跑才重发一次', dead.sent.filter(([h, m]) => h === 'tab' && m.type === payload.type).length, 1);
  check('[14] 确认停了才改缓存', dead.peek(), -1);
  const unknown = bootCall({ tabUnknown: true });
  await unknown.call(payload).catch(() => {});
  check('[14] 探测异常不当成已停', unknown.sent.filter(([h, m]) => h === 'tab' && m.type === payload.type).length, 0);
  check('[14] 未知状态保留宿主', unknown.peek(), 1);
  const empty = bootCall({ empty: true, offAlive: true });
  await empty.call(payload).catch(() => {});
  check('[14] 空响应也不盲重发', empty.sent.filter(([h, m]) => h === 'tab' && m.type === payload.type).length, 0);
  const biz = bootCall({ business: true });
  let err; try { await biz.call(payload); } catch (e) { err = e; }
  check('[14] 业务异常原样返回', err?.code, 'API_ERROR');
  check('[14] 业务异常不重发', biz.sent.length, 1);
  const short = bootCall(); await short.call({ type: 'token' });
  check('[14] 短指令仍可降级', short.sent.filter(([h, m]) => h === 'tab' && m.type === 'token').length, 1);
  for (const option of ['storageError', 'noKit']) {
    const b = bootCall({ [option]: true, offAlive: true });
    await b.call(payload).catch(() => {});
    check('[14] ' + option + ' 不盲重发', b.sent.filter(([h, m]) => h === 'tab' && m.type === payload.type).length, 0);
    check('[14] ' + option + ' 不改缓存', b.peek(), 1);
  }
  const scoped = bootCall({ result: { campaign: { id: 'correct' } } });
  check('[14] 存档按 run/户/计划/节点命中', (await scoped.snapshot(payload)).result?.campaign.id, 'correct');
  for (const changed of [
    { ...payload, actId: '2' },
    { ...payload, opts: { ...payload.opts, runId: 'old-run' } },
    { ...payload, opts: { ...payload.opts, planHash: 'old-plan' } },
    { ...payload, opts: { ...payload.opts, campaignKey: 'c:1' } },
  ]) check('[14] 同名系列不借用另一任务结果', (await scoped.snapshot(changed)).hasResult, false);
}

console.log('[15] 通道断线结果行以存档为准');
{
  const push = new Function('document', 'return ' + sliceFn('function pushRebuildRow('))({ createElement: mkEl });
  const result = { campaign: { id: 'c1' }, nodes: { campaign: { id: 'c1' }, 's:0': { id: 's1' }, 's:1': { id: 's2' },
    's:0/a:0/p:0': { id: 'a1' }, 's:0/a:1/p:0': { id: 'a2' } },
    ads: [{ id: 'a1', ok: true }, { id: 'a2', ok: true }, { name: '失败广告', ok: false, message: 'Meta 拒了' }], errors: ['失败广告：Meta 拒了'] };
  for (const [state, label] of [[{ alive: true }, '后台执行中'], [{ confirmedIdle: true }, '部分失败'], [{}, '待确认']]) {
    const list = mkEl('div');
    push(list, 'A', 'checkpoint', { ...state, result, hasResult: true, entry: {} });
    const row = list._children[0];
    has('[15] 存档真实组数', row._children[0]._children[0].textContent, '广告组 2');
    has('[15] 存档真实广告数', row._children[0]._children[0].textContent, '广告 2');
    has('[15] 失败具体原因', row._children[0]._children[1].textContent, '失败广告：Meta 拒了');
    check('[15] 状态区分运行/部分/未知', row._children[1].textContent, label);
  }
  const list = mkEl('div');
  push(list, 'A', 'checkpoint', { confirmedIdle: true, hasResult: false, entry: {} });
  check('[15] 确认无人执行且无结果才红', list._children[0]._children[1].textContent, '失败');
}

/* ---------- 建完回读：硬错与「这一步读不到」要分开说 ----------
   2026-11-27 用户抓到两条自相矛盾的 toast：「15 个视频不让用、跳过 0 条」。
   根因是 content 把「GET 读不到」也写进 badVideos，而面板按「Meta 明确不让用」讲。
   现在 content 分两个字段，面板必须各说各的，而且硬错（verify）要排在前面。 */
ok('[16] 面板认 verify（建完回读）', /if \(r\.verify && r\.verify\.bad > 0\) \{/.test(SRC));
ok('[16] 硬错那条说「建出来了但跑不了」', /建出来了但跑不了/.test(SRC));
ok('[16] 硬错那条不会自动开启', /不会自动开启投放/.test(SRC));
ok('[16] 硬错那条给 2013004 的出路', /r\.verify && r\.verify\.bad > 0[\s\S]{0,1400}?Permalink/.test(SRC));
ok('[16] 面板认 unreadableVideos', /if \(r\.unreadableVideos && r\.unreadableVideos\.length\) \{/.test(SRC));
/* 2026-11-28 口径改了：以前写「照建了，没有因此跳过任何一条广告」。
   真机推翻——同户对照（唯一变量是视频号，等 25 秒回读）：
     可读的 1900000000000049 → IN_PROCESS；读不到的 1900000000000085 → 2013004 HARD_ERROR。
   用户实机那 45 条就是这么来的：面板报「建成 45/45」，Ads Manager 里全是「未投放」。
   所以现在读到就跳过，不建注定投不出去的广告。 */
ok('[16] 「读不到」那条明说相关广告没建', /用到它们的广告没有建/.test(SRC));
ok('[16] 「读不到」那条说清不建的理由是审核期会判 2013004', /2013004/.test(SRC));
ok('[16] 「读不到」排在「不让用」前面讲', (function () {
  const a = SRC.indexOf("if (r.unreadableVideos && r.unreadableVideos.length) {");
  const b = SRC.indexOf("if (r.badVideos && r.badVideos.length) {");
  return a > 0 && b > 0 && a < b;
})());
ok('[16] 两个字段不再混用', /r\.badVideos\.length[\s\S]{0,200}?明确不让用/.test(SRC)
  && !/r\.unreadableVideos[\s\S]{0,120}?明确不让用/.test(SRC));

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n上户弹窗流程 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 上户弹窗流程全部通过（' + pass + ' 项）');
