/* 真机：把一份表「拖」进扩展 popup 的文件投放区，验拖放这条路真的通。
 *
 * 为什么单独写：tools/live-e2e.mjs 用的是 DOM.setFileInputFiles，那是「点选文件」的等价物，
 * 走的是 input 的 change 事件。拖放走的是 .dz 上的 drop 事件，两条路不同——
 * input 能导入不代表拖进来能导入，而用户报的正是「拖进去建不了」。
 *
 * 用法：
 *   node tools/live-drop.mjs --port=9351 --act=1900000000000047 --file="<桌面>\5ZZZ.xlsx"
 *   node tools/live-drop.mjs --port=9351 --file=... --wait=8000
 *
 * 只做导入与读状态，不点重建。
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (n, d) => {
  const eq = argv.find((a) => a.startsWith('--' + n + '='));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const PORT = Number(opt('port', '9351'));
const ACT = opt('act', '').replace(/^act_/, '');
const FILE = opt('file', '');
const WAIT = Number(opt('wait', '8000'));
const EXT = opt('id', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout: 10000 }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回不是 JSON：' + d.slice(0, 200))); } });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('探测端口超时')); });
  });
}

function conn(url) {
  const ws = new WebSocket(url);
  let seq = 0;
  const pend = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', () => rej(new Error('连不上 ' + url)));
  });
  const send = (method, params = {}, ms = 20000) => new Promise((res) => {
    const id = ++seq;
    const t = setTimeout(() => { pend.delete(id); res({ __timeout: ms, __method: method }); }, ms);
    pend.set(id, (m) => { clearTimeout(t); res(m); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { ws, ready, send, close: () => ws.close() };
}

if (!FILE) { console.log('要 --file=<表的绝对路径>'); process.exit(1); }
const abs = path.resolve(FILE);
let bytes;
try { bytes = readFileSync(abs); } catch (e) { console.log('读不到文件：' + abs + ' / ' + e.message); process.exit(1); }
console.log('文件: ' + abs + ' (' + bytes.length + ' 字节)');

const ver = await httpJson('/json/version');
const bw = conn(ver.webSocketDebuggerUrl);
await bw.ready;

/* 只建新页签，绝不导航已有页签 */
const targets = await httpJson('/json/list');
const pages = targets.filter((t) => t.type === 'page');
const adsTab = pages.find((p) => /adsmanager\.facebook\.com/.test(p.url));
if (!adsTab) {
  const r = await bw.send('Target.createTarget', { url: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns' + (ACT ? '?act=' + ACT : '') });
  console.log('新建 Ads Manager 页签: ' + (r.result ? r.result.targetId : JSON.stringify(r)));
  await sleep(9000);
} else {
  console.log('沿用 Ads Manager 页签: ' + adsTab.url);
}

const popRes = await bw.send('Target.createTarget', { url: 'chrome-extension://' + EXT + '/06/popup.html' });
const popId = popRes.result && popRes.result.targetId;
if (!popId) { console.log('建不了 popup 页签: ' + JSON.stringify(popRes)); process.exit(2); }
await sleep(3000);
const list2 = await httpJson('/json/list');
const pop = list2.find((t) => t.id === popId);
if (!pop || !pop.webSocketDebuggerUrl) { console.log('popup 页签没连上: ' + JSON.stringify(pop)); process.exit(2); }

const pw = conn(pop.webSocketDebuggerUrl);
await pw.ready;
await pw.send('Runtime.enable');
await pw.send('Page.enable');

async function ev(expr, ms = 20000) {
  const r = await pw.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ms);
  if (r.__timeout) return { __error: 'CDP 超时 ' + ms + 'ms' };
  if (r.error) return { __error: JSON.stringify(r.error) };
  const res = r.result || {};
  if (res.exceptionDetails) return { __error: (res.exceptionDetails.exception || {}).description || JSON.stringify(res.exceptionDetails) };
  return res.result ? res.result.value : null;
}

const landed = await ev('String(location.href)');
console.log('popup 落地: ' + landed);
if (String(landed).indexOf('chrome-extension://') !== 0) {
  console.log('exit 4：popup 没加载起来（扩展可能被屏蔽）');
  process.exit(4);
}

/* 投放区在不在：不在就说明页面结构变了，拖放监听也就没挂上 */
const dzInfo = await ev(`(function(){
  var dz = document.querySelector('.dz');
  return dz ? { ok: true, cls: dz.className } : { ok: false, cls: '' };
})()`);
console.log('投放区: ' + JSON.stringify(dzInfo));
if (!dzInfo || !dzInfo.ok) { console.log('exit 5：找不到 .dz 投放区'); process.exit(5); }

const b64 = bytes.toString('base64');
console.log('投文件（' + b64.length + ' 字节 base64）…');
const dropRes = await ev(`(async function(){
  var b64 = ${JSON.stringify(b64)};
  var bin = atob(b64);
  var arr = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  var name = ${JSON.stringify(path.basename(abs))};
  var file = new File([arr], name, { type: '' });
  var dt = new DataTransfer();
  dt.items.add(file);
  var dz = document.querySelector('.dz');
  var evt = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
  dz.dispatchEvent(evt);
  return { dispatched: true, prevented: evt.defaultPrevented, size: file.size, name: file.name };
})()`, 40000);
console.log('drop 结果: ' + JSON.stringify(dropRes));

console.log('等 ' + WAIT + 'ms 让它读表…');
await sleep(WAIT);

const state = await ev(`(function(){
  var g = function(id){ var e = document.getElementById(id); return e ? String(e.textContent || '').trim() : ''; };
  var card = document.getElementById('rebuildCard');
  var box = document.getElementById('planIssues');
  var rows = box ? Array.prototype.map.call(box.querySelectorAll('.pi-row'), function(r){ return String(r.textContent||'').trim(); }) : [];
  var heads = box ? Array.prototype.map.call(box.querySelectorAll('.pi-head'), function(r){ return String(r.textContent||'').trim(); }) : [];
  return {
    fileHint: g('fileHint'),
    planHint: g('planHint'),
    srcPill: g('srcPill'),
    cntPill: g('cntPill'),
    pageId: (document.getElementById('pageId')||{}).value || '',
    pixelId: (document.getElementById('pixelId')||{}).value || '',
    rebuildCard: card ? card.className : '',
    issueHeads: heads,
    issueRows: rows,
    dzCls: (document.querySelector('.dz')||{}).className || ''
  };
})()`);
console.log('--- 导入后状态 ---');
console.log(JSON.stringify(state, null, 1));

bw.close();
pw.close();
