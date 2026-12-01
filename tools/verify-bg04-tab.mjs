// bg/04.js · 扫页面 / 找当前页 / 发通知
// 跑法：node tools/verify-bg04-tab.mjs
//
// 三个都很短，但都是「失败了用户看不到原因」的那种：
// 扫描失败只会得到「没找到媒体」，用户会以为页面里真没有视频。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'bg', '04.js');

const fails = [];
let n = 0;

process.on('exit', () => {
  if (!fails.length) {
    console.log('\n✓ 扫页与通知全部通过（' + n + ' 项）');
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

const FN_SCAN = sliceBalanced('async function scanTab(');
const FN_ACTIVE = sliceBalanced('async function activeTab(');
const FN_NOTIFY = sliceBalanced('function notify(');

function boot(o) {
  o = o || {};
  const calls = { exec: [], query: 0, queryArg: null, created: [] };
  const chrome = {
    scripting: {
      executeScript(arg) {
        calls.exec.push(arg);
        if (o.injectThrows && calls.exec.length === 1) return Promise.reject(new Error(o.injectThrows));
        if (calls.exec.length === 1) return Promise.resolve([{ result: null }]);
        if (o.runThrows) return Promise.reject(new Error(o.runThrows));
        if (o.runResult === undefined) return Promise.resolve([{ result: o.scanReply }]);
        return Promise.resolve(o.runResult);
      },
    },
    tabs: {
      query(arg) {
        calls.query++;
        calls.queryArg = arg;
        return Promise.resolve(o.tabs === undefined ? [{ id: 7, url: 'https://x' }] : o.tabs);
      },
    },
    notifications: {
      create(arg) {
        calls.created.push(arg);
        return Promise.resolve('n1');
      },
    },
  };
  const win = o.window || {};
  const mod = new Function(
    'chrome',
    'window',
    FN_SCAN + '\n' + FN_ACTIVE + '\n' + FN_NOTIFY + '\nreturn { scanTab, activeTab, notify };'
  )(chrome, win);
  return { mod, calls, chrome, win };
}

async function safeScan(b, id) {
  try {
    return { r: await b.mod.scanTab(id === undefined ? 1 : id), threw: null };
  } catch (e) {
    return { r: undefined, threw: e };
  }
}

// ── [1] scanTab 的正常链路 ───────────────────────────────────────────
{
  const b = boot({ scanReply: { ok: true, items: [{ kind: 'file', url: 'https://v/a.mp4' }], pageUrl: 'https://fb', pageTitle: 'FB' } });
  const r = await b.mod.scanTab(42);
  eq('[1] 走上页面的扫描结果', r.ok, true);
  eq('[1] 带回来一条', r.items.length, 1);
  eq('[1] 页面地址照抄', r.pageUrl, 'https://fb');
  eq('[1] 注入两次', b.calls.exec.length, 2);
  eq('[1] 第一次注入那个文件', b.calls.exec[0].files, ['04/scan.js']);
  eq('[1] 注入到指定标签页', b.calls.exec[0].target, { tabId: 42 });
  eq('[1] 第二次也是同一个标签页', b.calls.exec[1].target, { tabId: 42 });
  ok('[1] 第二次是执行函数不是文件', typeof b.calls.exec[1].func === 'function');
}

// ── [2] 注入的 func 真的能在页面里跑 ─────────────────────────────────
{
  // 注入的 func 里用的是 window 这个自由变量，所以换窗口要换沙箱
  const b1 = boot({ scanReply: null, window: {} });
  await b1.mod.scanTab(1);
  const fn1 = b1.calls.exec[1].func;
  eq('[2] 页面里没扫描器就说没就绪', fn1(), { ok: false, error: '扫描脚本未就绪' });

  const b2 = boot({ scanReply: null, window: { __FBVD_SCAN__: () => ({ ok: true, items: [1, 2, 3] }) } });
  await b2.mod.scanTab(1);
  const got = b2.calls.exec[1].func();
  eq('[2] 有扫描器就用它的结果', (got || {}).items, [1, 2, 3]);

  const b3 = boot({ scanReply: null, window: { __FBVD_SCAN__: () => null } });
  await b3.mod.scanTab(1);
  eq('[2] 扫描器返回 null 也照实带回去', b3.calls.exec[1].func(), null);
}

// ── [3] scanTab 的三条失败路 ─────────────────────────────────────────
{
  const b = boot({ scanReply: undefined });
  const r = await b.mod.scanTab(1);
  eq('[3] 页面没回结果就说没结果', r, { ok: false, error: '扫描无结果' });
}
{
  const b = boot({ runResult: [] });
  const r = await b.mod.scanTab(1);
  eq('[3] 回空数组也说没结果', r, { ok: false, error: '扫描无结果' });
}
{
  const b = boot({ runResult: [{ result: null }] });
  const r = await b.mod.scanTab(1);
  eq('[3] result 是 null 也说没结果', r, { ok: false, error: '扫描无结果' });
}
{
  const b = boot({ runResult: [{ result: 0 }] });
  const r = await b.mod.scanTab(1);
  eq('[3] result 是 0 也说没结果（钉住现状）', r, { ok: false, error: '扫描无结果' });
}
{
  const b = boot({ injectThrows: 'Cannot access contents of the page' });
  const { r, threw } = await safeScan(b);
  eq('[3] 注入失败也不同步抛', threw && threw.message, null);
  eq('[3] 注入失败也从错误里说出来', r.ok, false);
  has('[3] 原因是原始那句', r.error, 'Cannot access contents of the page');
  eq('[3] 注入失败只注入一次', b.calls.exec.length, 1);
  has('[3] 注入失败不抛给调用方', typeof r.error, 'string');
}
{
  const b = boot({ runThrows: '扫描脚本报错' });
  const { r, threw } = await safeScan(b);
  eq('[3] 执行报错也不同步抛', threw && threw.message, null);
  eq('[3] 执行报错也是 ok:false', r.ok, false);
  eq('[3] 原因是原始那句', r.error, '扫描脚本报错');
}
{
  // 抛的不是 Error 而是字符串
  const b = boot({});
  b.chrome.scripting.executeScript = () => Promise.reject('纯字符串错误');
  const { r, threw } = await safeScan(b);
  eq('[3] 抛字符串也不同步抛', threw && threw.message, null);
  eq('[3] 抛字符串也接得住', r, { ok: false, error: '纯字符串错误' });
}
{
  // 抛的对象连 message 都没有
  const b = boot({});
  b.chrome.scripting.executeScript = () => Promise.reject({ code: 9 });
  const { r, threw } = await safeScan(b);
  eq('[3] 抛对象也不同步抛', threw && threw.message, null);
  eq('[3] 抛对象接不住就给 [object Object]（钉住现状）', r, { ok: false, error: '[object Object]' });
}

// ── [4] activeTab ────────────────────────────────────────────────────
{
  const b = boot({});
  const t = await b.mod.activeTab();
  eq('[4] 拿到当前页', t.id, 7);
  eq('[4] 只查一次', b.calls.query, 1);
  eq('[4] 只查激活那个窗口', b.calls.queryArg, { active: true, currentWindow: true });
}
{
  const b = boot({ tabs: [] });
  const t = await b.mod.activeTab();
  eq('[4] 没有当前页就给 undefined（钉住现状）', t, undefined);
}
{
  const b = boot({ tabs: [undefined] });
  const t = await b.mod.activeTab();
  eq('[4] 数组里是 undefined 也原样给', t, undefined);
}

// ── [5] notify ───────────────────────────────────────────────────────
{
  const b = boot({});
  b.mod.notify('下载完成', '3 个文件已保存');
  eq('[5] 只发一条', b.calls.created.length, 1);
  const arg = b.calls.created[0];
  eq('[5] 类型是 basic', arg.type, 'basic');
  eq('[5] 带图标', arg.iconUrl, 'icons/icon128.png');
  eq('[5] 标题照抄', arg.title, '下载完成');
  eq('[5] 正文照抄', arg.message, '3 个文件已保存');
  eq('[5] 只有这四个字段', Object.keys(arg).sort(), ['iconUrl', 'message', 'title', 'type']);
}
{
  const b = boot({});
  b.mod.notify('', '');
  eq('[5] 空字符串照样发', b.calls.created.length, 1);
  eq('[5] 空标题不兜底', b.calls.created[0].title, '');
}
{
  const b = boot({});
  let threw = null;
  try {
    b.mod.notify(undefined, { a: 1 });
  } catch (e) {
    threw = e;
  }
  eq('[5] 传什么就发什么，不抛', threw && threw.message, null);
  eq('[5] 对象也原样塞进去', b.calls.created[0].message, { a: 1 });
}
{
  // create 返回的 Promise 没人接：源码里没有 .catch，被拒就是一条 unhandled rejection。
  // 这里要钉的是「不会同步抛给调用方」，同时把那条 unhandled 接住，别让 Node 直接崩。
  const b = boot({});
  b.chrome.notifications.create = () => Promise.reject(new Error('通知被系统挡了'));
  const seen = [];
  const onUnhandled = (e) => seen.push(e && e.message);
  process.on('unhandledRejection', onUnhandled);
  let threw = null;
  try {
    b.mod.notify('x', 'y');
  } catch (e) {
    threw = e;
  }
  await new Promise((r) => setTimeout(r, 30));
  process.removeListener('unhandledRejection', onUnhandled);
  eq('[5] 通知被拒也不同步抛给调用方', threw && threw.message, null);
  eq('[5] 但会留下一条 unhandled rejection（钉住现状）', seen, ['通知被系统挡了']);
}

// ── [6] 守护 ─────────────────────────────────────────────────────────
has('[6] 扫描先注入脚本文件', FN_SCAN, "files: ['04/scan.js']");
has('[6] 注入到 tabId', FN_SCAN, 'target: { tabId: tabId }');
has('[6] 没有扫描器就说没就绪', FN_SCAN, "error: '扫描脚本未就绪'");
has('[6] 取第一个结果', FN_SCAN, 'out && out[0] && out[0].result');
has('[6] 没结果就说没结果', FN_SCAN, "error: '扫描无结果'");
has('[6] 抛错接住', FN_SCAN, 'catch (e)');
has('[6] 错误带原始原因', FN_SCAN, 'String((e && e.message) || e)');
has('[6] 当前页只看激活那个窗口', FN_ACTIVE, '{ active: true, currentWindow: true }');
has('[6] 通知类型 basic', FN_NOTIFY, "type: 'basic'");
has('[6] 通知带 128 图标', FN_NOTIFY, "iconUrl: 'icons/icon128.png'");
n++;
