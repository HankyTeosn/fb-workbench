/* shared/js/ui.js · downloadBlob 的四段降级 / toast / copyText

   跑法：node tools/verify-ui-download.mjs

   downloadBlob 是一条「一条被拦就换下一条」的链：
     data URL 走 chrome.downloads
       → <a download>（页面自己的下载通道）
       → 后台 worker 用 data URL 再下一次
       → showSaveFilePicker 弹系统另存为
       → 全都不行才报失败

   正常情况第一段就成，后面三段平时跑不到 —— 而它们正是「浏览器抽风时才用」的那部分，
   真出问题时没人有心情现调。所以这里把四段都摁出来各跑一遍。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOM_SRC = fs.readFileSync(path.join(EXT, 'shared', 'js', 'dom.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.join(EXT, 'shared', 'js', 'ui.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

/* ---------------- 极简假 DOM ---------------- */
function mkEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    className: '',
    attrs: {},
    children: [],
    parentNode: null,
    style: {},
    dataset: {},
    _classes: new Set(),
    _listeners: {},
    value: '',
    textContent: '',
    innerHTML: '',
    classList: {
      add(c) { el._classes.add(c); el.className = [...el._classes].join(' '); },
      remove(c) { el._classes.delete(c); el.className = [...el._classes].join(' '); },
      contains(c) { return el._classes.has(c); },
      toggle(c, on) { on === false ? el.classList.remove(c) : el.classList.add(c); },
    },
    appendChild(c) {
      if (c && c._isFragment) { c.children.forEach((k) => el.appendChild(k)); return c; }
      el.children.push(c);
      if (c) { c.parentNode = el; }
      return c;
    },
    remove() {
      if (el.parentNode) {
        const i = el.parentNode.children.indexOf(el);
        if (i >= 0) el.parentNode.children.splice(i, 1);
        el.parentNode = null;
      }
    },
    contains(n) {
      if (n === el) return true;
      return el.children.some((c) => c && c.contains && c.contains(n));
    },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return el.attrs[k]; },
    addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
    removeEventListener(t, fn) {
      const a = el._listeners[t] || [];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    select() { el._selected = true; },
    click() {
      if (el._clickThrows) throw new Error(el._clickThrows);
      el._clicked = (el._clicked || 0) + 1;
    },
    getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 20 }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  el._classes.add('');
  return el;
}

function makeDoc() {
  const body = mkEl('body');
  const doc = {
    body,
    createElement: (t) => mkEl(t),
    createTextNode: (t) => ({ _text: String(t) }),
    createDocumentFragment: () => {
      const f = mkEl('fragment');
      f._isFragment = true;
      return f;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    execCommand: (cmd) => { doc._lastCmd = cmd; return true; },
    documentElement: mkEl('html'),
  };
  return doc;
}

/* ---------------- 假时钟 ---------------- */
function clock() {
  let now = 1700000000000;
  let seq = 0;
  const timers = [];
  return {
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.push({ id, at: now + (ms || 0), fn, dead: false });
      return id;
    },
    clearTimeout(id) {
      const t = timers.find((x) => x.id === id);
      if (t) t.dead = true;
    },
    /* 推进到指定时间，按到期顺序执行 */
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const live = timers.filter((t) => !t.dead && t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id);
        if (!live.length) break;
        const t = live[0];
        t.dead = true;
        now = t.at;
        t.fn();
      }
      now = end;
    },
    pending() { return timers.filter((t) => !t.dead).length; },
  };
}

/* ---------------- 加载 ----------------
   opts:
     blobSize         blob.size（默认 12）
     fileReader       有 FileReader（默认 true）
     readFails        读 blob 失败（onerror）
     downloader       有 chrome.downloads（默认 true）
     downloadFails    第一次 download 就 lastError
     downloadIdCb     回给回调的 id（默认 7）
     idNotNumber      回调给的不是数字
     searchItems      search 补查返回的条目
     sendBg           FBKit.sendBg（默认 'ok' / 'fail' / 不给）
     failOnComplete   收到 complete 但值不对
     picker           有 showSaveFilePicker（默认不给）
     clickThrows      <a>.click() 抛错
*/
function load(opts) {
  const o = opts || {};
  const doc = makeDoc();
  const ck = clock();
  const calls = { download: [], anchorClicks: 0, sendBg: [], picker: [], revoked: [] };
  let onChangedFn = null;
  let removed = 0;
  let clickSetup = null;

  /* FileReader：读 data URL 或 blob URL */
  class FakeFileReader {
    readAsDataURL(blob) {
      const r = o.readerResult !== undefined ? o.readerResult : 'data:application/octet-stream;base64,AAAA';
      /* 必须用假时钟：真 setTimeout 是宏任务，flush() 推不动它 */
      ck.setTimeout(() => {
        if (o.readFails) { this.onerror && this.onerror(new Error('读不了')); return; }
        this.result = r;
        this.onload && this.onload();
      }, 0);
    }
  }

  const chromeApi = o.downloader === false ? undefined : {
    runtime: { lastError: null },
    downloads: {
      download(arg, cb) {
        calls.download.push(arg);
        if (o.downloadFails) {
          chromeApi.runtime.lastError = { message: '需有下载权限' };
          cb(undefined);
          chromeApi.runtime.lastError = null;
          return;
        }
        cb(o.idNotNumber ? 'not-a-number' : (o.downloadIdCb === undefined ? 7 : o.downloadIdCb));
      },
      onChanged: {
        addListener(fn) { onChangedFn = fn; },
        removeListener(fn) { if (onChangedFn === fn) { onChangedFn = null; removed++; } },
      },
      search(q, cb) {
        if (!o.searchItems) { cb([]); return; }
        const items = typeof o.searchItems === 'function' ? o.searchItems(q) : o.searchItems;
        cb(items);
      },
    },
  };

  const win = {
    setTimeout: ck.setTimeout,
    clearTimeout: ck.clearTimeout,
    requestAnimationFrame: (fn) => { const id = ck.setTimeout(fn, 0); return id; },
    cancelAnimationFrame: ck.clearTimeout,
    addEventListener() {},
    removeEventListener() {},
    chrome: chromeApi,
    URL: {
      createObjectURL: (b) => 'blob:mock/' + (++clickSetup || 'x'),
      revokeObjectURL: (u) => calls.revoked.push(u),
    },
  };
  if (o.sendBg) {
    win.FBKit = {
      sendBg: (msg) => {
        calls.sendBg.push(msg);
        return o.sendBg === 'fail'
          ? Promise.resolve({ ok: false, error: '后台拒绝了' })
          : Promise.resolve({ ok: true, id: 99 });
      },
    };
  }
  if (o.picker) {
    win.showSaveFilePicker = (arg) => {
      calls.picker.push(arg);
      if (o.picker === 'cancel') return Promise.reject(new Error('用户取消'));
      if (o.picker === 'throws') throw new Error('没有用户手势');
      const w = {
        write: () => Promise.resolve(),
        close: () => Promise.resolve(),
      };
      return Promise.resolve({ createWritable: () => Promise.resolve(w) });
    };
  }

  const nav = { clipboard: o.clipboard ? { writeText: (t) => { calls.copied = t; return Promise.resolve(); } } : undefined };

  /* 抓住 <a> 的 click 抛错开关 */
  const origCreate = doc.createElement;
  doc.createElement = (t) => {
    const el = origCreate(t);
    if (String(t).toLowerCase() === 'a') {
      el.click = function () {
        calls.anchorClicks++;
        if (o.clickThrows) throw new Error('页面通道也没成功');
      };
    }
    return el;
  };

  const g = typeof globalThis !== 'undefined' ? globalThis : win;
  const run = new Function('window', 'document', 'navigator', 'self', 'URL', 'FileReader', 'setTimeout', 'clearTimeout', 'globalThis', DOM_SRC + '\n' + UI_SRC);
  run.call(win, win, doc, nav, win, win.URL, o.fileReader === false ? undefined : FakeFileReader, ck.setTimeout, ck.clearTimeout, win);

  return {
    K: win.FBKit,
    win,
    doc,
    ck,
    calls,
    emit(delta) { if (onChangedFn) onChangedFn(delta); },
    hasListener: () => !!onChangedFn,
    removedListeners: () => removed,
  };
}

/* 等微任务（FileReader 用的是 clock 的 0ms，要推一下）*/
const flush = async (env, rounds = 6) => {
  for (let i = 0; i < rounds; i++) {
    env.ck.advance(0);
    await Promise.resolve();
    await Promise.resolve();
  }
};

console.log('[1] 主通道：FileReader 转 data URL → chrome.downloads');
{
  const env = load();
  const p = env.K.downloadBlob('报表.xlsx', { size: 12 });
  await flush(env);
  check('发给 downloads 的是 data URL 不是 blob:', /^data:/.test(env.calls.download[0].url), env.calls.download[0].url);
  check('带上文件名', env.calls.download[0].filename === '报表.xlsx', env.calls.download[0].filename);
  check('saveAs 关着', env.calls.download[0].saveAs === false, String(env.calls.download[0].saveAs));
  check('重名加序号而不是覆盖', env.calls.download[0].conflictAction === 'uniquify', env.calls.download[0].conflictAction);
  check('挂上了完成监听', env.hasListener(), '');

  env.emit({ id: 7, state: { current: 'complete' } });
  const r = await p;
  check('收到 complete → ok + confirmed', r.ok === true && r.confirmed === true, JSON.stringify(r));
  check('收口后摘掉监听', !env.hasListener(), '');
  check('downloadId 带出来', r.downloadId === 7, String(r.downloadId));
}

console.log('[2] 别的下载的完成事件不该收口');
{
  const env = load();
  const p = env.K.downloadBlob('a.xlsx', { size: 12 });
  await flush(env);
  env.emit({ id: 999, state: { current: 'complete' } });
  let done = false;
  p.then(() => { done = true; });
  await Promise.resolve();
  check('id 不匹配时还等着', done === false, '');
  env.emit({ id: 7, state: { current: 'complete' } });
  const r = await p;
  check('匹配的那条到了才收口', r.ok === true, JSON.stringify(r));
}

console.log('[3] download 回调前文件已经下完（search 补查）');
{
  const env = load({ searchItems: [{ state: 'complete', error: undefined }] });
  const p = env.K.downloadBlob('b.xlsx', { size: 12 });
  await flush(env);
  const r = await p;
  check('补查命中 complete 就收口', r.ok === true && r.confirmed === true, JSON.stringify(r));
}

console.log('[4] download 被拦（lastError）→ <a download> 兜底');
{
  const env = load({ downloadFails: true });
  const p = env.K.downloadBlob('c.xlsx', { size: 12 });
  await flush(env);
  const r = await p;
  check('换页面通道', r.ok === true && r.via === 'anchor', JSON.stringify(r));
  check('confirmed 是 false（页面通道没法确认落盘）', r.confirmed === false, String(r.confirmed));
  check('原来那句「需有下载权限」带出来当 note', /需有下载权限/.test(r.note), r.note);
  check('<a> 真的点了一下', env.calls.anchorClicks === 1, String(env.calls.anchorClicks));
  check('<a> 点完就从 body 摘掉', env.doc.body.children.filter((c) => c.tagName === 'A').length === 0, '');
  check('下载被拦时摘掉完成监听', !env.hasListener(), '');
}

console.log('[5] 下到一半被中断 → 也换页面通道');
{
  const env = load();
  const p = env.K.downloadBlob('d.xlsx', { size: 12 });
  await flush(env);
  env.emit({ id: 7, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  const r = await p;
  check('中断后走 anchor', r.ok === true && r.via === 'anchor', JSON.stringify(r));
  check('中断原因带出来', /NETWORK_FAILED/.test(r.note), r.note);
}

console.log('[6] 页面通道也抛错 → 后台通道');
{
  const env = load({ downloadFails: true, clickThrows: true, sendBg: 'ok' });
  const p = env.K.downloadBlob('e.xlsx', { size: 12 });
  await flush(env, 10);
  const r = await p;
  check('第三条：后台通道', r.ok === true && r.via === 'backend', JSON.stringify(r));
  check('note 里说明前两条都废了', /页面下载通道也没成功/.test(r.note), r.note);
  check('后台收到的是 data URL', env.calls.sendBg.length === 1 && /^data:/.test(env.calls.sendBg[0].dataUrl), '');
  check('后台消息带 __t 标记', env.calls.sendBg[0].__t === 'fb.downloadData', env.calls.sendBg[0].__t);
  check('文件名一起带过去', env.calls.sendBg[0].filename === 'e.xlsx', env.calls.sendBg[0].filename);
  check('后台返回的下载 id 带出来', r.downloadId === 99, String(r.downloadId));
}

console.log('[7] 后台也拒绝 → 弹系统另存为');
{
  const env = load({ downloadFails: true, clickThrows: true, sendBg: 'fail', picker: true });
  const p = env.K.downloadBlob('f.xlsx', { size: 12 });
  await flush(env, 12);
  const r = await p;
  check('第四条：另存为', r.ok === true && r.via === 'picker', JSON.stringify(r));
  check('建议文件名传进去', env.calls.picker[0] && env.calls.picker[0].suggestedName === 'f.xlsx', JSON.stringify(env.calls.picker[0]));
  check('note 里说明是后台也失败了', /后台下载也没成功/.test(r.note), r.note);
}

console.log('[8] 另存为被取消 → 才算失败');
{
  const env = load({ downloadFails: true, clickThrows: true, sendBg: 'fail', picker: 'cancel' });
  const p = env.K.downloadBlob('g.xlsx', { size: 12 });
  await flush(env, 12);
  const r = await p;
  check('取消就是 ok:false', r.ok === false, JSON.stringify(r));
  check('错误里带「用户取消」', /用户取消/.test(r.error), r.error);
}

console.log('[9] 四条都不通 → 说清楚为什么');
{
  const env = load({ downloadFails: true, clickThrows: true, fileReader: false });
  const p = env.K.downloadBlob('h.xlsx', { size: 12 });
  await flush(env, 10);
  const r = await p;
  check('ok:false', r.ok === false, JSON.stringify(r));
  check('错误里有中断原因', r.error && r.error.length > 0, r.error);
}

console.log('[10] 浏览器没给数字 id');
{
  const env = load({ idNotNumber: true });
  const p = env.K.downloadBlob('i.xlsx', { size: 12 });
  await flush(env);
  const r = await p;
  check('判失败而不是假装成功', r.ok === false, JSON.stringify(r));
  check('说清楚是没拿到 id', /下载 ID/.test(r.error), r.error);
}

console.log('[11] 内容为空时退回 blob URL 老路');
{
  const env = load();
  const p = env.K.downloadBlob('j.xlsx', { size: 0 });
  await flush(env);
  check('blob 大小为 0 时不走 data URL', /^blob:/.test(env.calls.download[0].url), env.calls.download[0].url);
  env.emit({ id: 7, state: { current: 'complete' } });
  const r = await p;
  check('老路也能收口', r.ok === true, JSON.stringify(r));
  env.ck.advance(5000);
  check('blob URL 延迟 5 秒才 revoke（太早会存成 0 字节）', env.calls.revoked.length === 1, String(env.calls.revoked.length));
}

console.log('[12] 纯网页（没有 chrome.downloads）');
{
  const env = load({ downloader: false });
  const p = env.K.downloadBlob('k.xlsx', { size: 12 });
  await flush(env, 10);
  const r = await p;
  check('直接用 <a download>', r.ok === true && r.confirmed === false, JSON.stringify(r));
  check('<a> 被点了', env.calls.anchorClicks === 1, String(env.calls.anchorClicks));
}

console.log('[13] 两分钟没结果就收口');
{
  const env = load({ searchItems: [{ state: 'in_progress' }] });
  const p = env.K.downloadBlob('l.xlsx', { size: 12 });
  await flush(env);
  env.ck.advance(120000);
  const r = await p;
  check('超时给 ok:false', r.ok === false, JSON.stringify(r));
  check('提示去下载列表核对', /下载列表/.test(r.error), r.error);
}

console.log('[14] toast');
{
  const env = load();
  env.K.toast('保存好了', 'ok');
  const host = env.doc.body.children.find((c) => c.className.indexOf('toast-host') >= 0);
  check('建了 toast 容器', !!host, '');
  check('里面一条', host && host.children.length === 1, String(host && host.children.length));
  const t = host.children[0];
  check('带类型类名', /toast-ok/.test(t.className), t.className);

  env.K.toast('失败了', 'err');
  check('容器复用，没建第二个', env.doc.body.children.filter((c) => c.className.indexOf('toast-host') >= 0).length === 1, '');
  check('两条都在', host.children.length === 2, String(host.children.length));

  env.ck.advance(2600);
  check('2.6 秒后开始淡出', t.classList.contains('out'), '');
  env.ck.advance(240);
  /* 第二条 toast 也是同一刻建的，它的两个定时器与第一条同时到期，所以两条一起摘掉 */
  check('淡出结束就摘掉', host.children.length === 0, String(host.children.length));
}

console.log('[15] copyText');
{
  const env = load({ clipboard: true });
  await env.K.copyText('要复制的内容');
  check('有剪贴板 API 就用它', env.calls.copied === '要复制的内容', String(env.calls.copied));

  const env2 = load();
  await env2.K.copyText('降级路径');
  check('没有 API 时用 execCommand', env2.doc._lastCmd === 'copy', String(env2.doc._lastCmd));
  check('textarea 用完摘掉', env2.doc.body.children.filter((c) => c.tagName === 'TEXTAREA').length === 0, '');
}

console.log('[16] 源码守护');
{
  check('主通道优先 data URL（注释里写了 crbug 41439098）', /crbug 41439098/.test(UI_SRC), '');
  check('四段降级都在', ['anchorFallback', 'backendFallback', 'pickerFallback'].every((n) => UI_SRC.indexOf('function ' + n) > 0), '');
  check('blob URL 5 秒后才 revoke', /setTimeout\(function \(\) \{ URL\.revokeObjectURL\(gone\); \}, 5000\)/.test(UI_SRC), '');
  check('两分钟没结果就收口', /120000/.test(UI_SRC), '');
  check('toast 的默认时长是 2600', /ms \|\| 2600/.test(UI_SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 下载降级链与提示全部通过（${assertions} 项）`);
