/* 真机 e2e：在真实扩展 popup 里导入一份 CSV，读体检/计划；加 --go 才真的点「重建到目标户」。
 *
 * 用法：
 *   node tools/live-e2e.mjs --port=9351 --act=1900000000000047 --csv=output/e2e-bid.csv
 *   node tools/live-e2e.mjs --port=9351 --act=1900000000000047 --csv=output/e2e-bid.csv \
 *        --page=200000000000009 --pixel=200000000000008 --go --wait=300000
 *
 * 为什么不复用 live-probe：它是「拿第一个 page target 然后 Page.navigate」，
 * 一用就把 Ads Manager 页签导航成 popup.html，popup 随后报「没找到 Ads Manager 标签页」。
 * 这里只新建页签，绝不导航已有的。
 *
 * 为什么不用 fetch：Node 26 的 undici 会把部分端口当 bad port 直接拒，
 * 报出来是 `TypeError: fetch failed` + `bad port`，看不出是端口问题。本地调试端口统一用 http.get。
 */
import http from 'node:http';
import { writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
/* --k=v 和 --k v 两种写法都认：早先只认空格形式，用 --act=xxx 跑会静默取到默认值。 */
const opt = (n, d) => {
  const eq = argv.find((a) => a.startsWith('--' + n + '='));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const has = (n) => argv.some((a) => a === '--' + n || a.startsWith('--' + n + '='));
const PORT = Number(opt('port', '9351'));
const ACT = opt('act', '').replace(/^act_/, '');
const CSV = opt('csv', '');
const PAGE = opt('page', '');
const PIXEL = opt('pixel', '');
const GO = has('go');
const TMO = Number(opt('wait', '300000'));
const EXT = opt('id', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(path, port = PORT) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: 10000 }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回不是 JSON：' + d.slice(0, 200))); } });
    });
    req.on('timeout', () => req.destroy(new Error('连 ' + port + ' 超时')));
    req.on('error', reject);
  });
}

if (!ACT || !/^\d+$/.test(ACT)) { console.error('要 --act=<纯数字户ID>'); process.exit(1); }
if (!CSV) { console.error('要 --csv=<文件路径>'); process.exit(1); }
if (!Number.isFinite(PORT)) { console.error('--port 不是数字'); process.exit(1); }

const listJson = () => httpJson('/json/list');
const ver = await httpJson('/json/version');

/* 浏览器级连接：只用来建页签 */
const bw = new WebSocket(ver.webSocketDebuggerUrl);
let bseq = 0; const bpend = new Map();
bw.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && bpend.has(m.id)) { bpend.get(m.id)(m); bpend.delete(m.id); } });
await new Promise((res, rej) => { bw.addEventListener('open', res); bw.addEventListener('error', () => rej(new Error('连不上浏览器端点'))); });
const bsend = (method, params = {}) => new Promise((res) => { const id = ++bseq; bpend.set(id, res); bw.send(JSON.stringify({ id, method, params })); });

async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0; const pend = new Map();
  ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上页签'))); });
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  /* 每条 CDP 命令都上闹钟：页面被 confirm() 阻塞时 Runtime.evaluate 会一直挂着，
     没有闹钟就只能看到「脚本不动了」，看不出卡在哪一条。 */
  const sendT = async (method, params = {}, ms = 15000) => {
    const t = Date.now();
    const r = await Promise.race([
      send(method, params),
      sleep(ms).then(() => ({ __timeout: ms, __method: method })),
    ]);
    if (r && r.__timeout) console.log('  [CDP 超时 ' + ms + 'ms] ' + method);
    else if (process.env.M06_VERBOSE) console.log('  [CDP ' + method + ' ' + (Date.now() - t) + 'ms]');
    return r;
  };
  const evaluate = async (expression, ms = 15000) => {
    const r = await sendT('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, ms);
    if (r && r.__timeout) return { __error: 'CDP 超时：页面主线程可能被 confirm() 挡住' };
    const res = r.result || {};
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      return { __error: (d.exception && d.exception.description) || d.text };
    }
    return res.result ? res.result.value : undefined;
  };
  await sendT('Page.enable'); await sendT('Runtime.enable'); await sendT('DOM.enable');
  return { send: sendT, evaluate, close: () => ws.close() };
}
async function waitTarget(id) {
  for (let i = 0; i < 80; i++) {
    await sleep(200);
    const t = (await listJson()).find((x) => x.id === id);
    if (t && t.webSocketDebuggerUrl) return t;
  }
  throw new Error('页签没起来：' + id);
}

/* 1) Ads Manager 页签：有就沿用，没有才建 */
let am = (await listJson()).find((x) => x.type === 'page' && /adsmanager\.facebook\.com\/adsmanager\//.test(x.url));
if (!am) {
  const url = 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=' + ACT;
  const r = await bsend('Target.createTarget', { url });
  am = await waitTarget(r.result.targetId);
  console.log('新建 Ads Manager 页签: ' + url);
  await sleep(9000);
} else {
  console.log('沿用 Ads Manager 页签: ' + am.url.slice(0, 110));
}
const amc = await attach(am);
let landed = await amc.evaluate('location.href');
/* popup 的目标户来自 Ads Manager 地址栏的 act（06/popup.js 的 targetAct() → currentAct，
   currentAct 是 ping 回来的 me.act）。所以「换个户重建」必须先把这个页签导航过去，
   光填输入框没用——startRebuild 只读 targetAct()，那个框是给人填主页/像素的。 */
if (has('switch')) {
  const want = 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=' + ACT;
  console.log('切户: ' + want);
  await amc.evaluate("location.href = " + JSON.stringify(want) + ", true", 10000);
  await sleep(Number(opt('switchwait', '14000')));
  landed = await amc.evaluate('location.href');
}
const logged = await amc.evaluate("document.cookie.indexOf('c_user=')>=0");
console.log('  落地: ' + String(landed).slice(0, 120));
console.log('  登录态: ' + (logged ? '有 c_user' : '没有 c_user（这次跑不成）'));
if (!logged) { amc.close(); bw.close(); process.exit(3); }

/* 2) popup 页签 */
const pr = await bsend('Target.createTarget', { url: `chrome-extension://${EXT}/06/popup.html` });
const popT = await waitTarget(pr.result.targetId);
const pop = await attach(popT);
await sleep(5000);

/* 真机上 confirm 每次都要人点；--go 时替人按确定，其余不动 */
if (GO) {
  await pop.evaluate(`(() => {
    window.__asks = [];
    window.confirm = (m) => { window.__asks.push(String(m)); return true; };
    window.alert = (m) => { window.__asks.push('[alert] ' + String(m)); };
    return true;
  })()`);
}

/* 塞文件：
   默认走 CDP 的 setFileInputFiles —— 等价于人手点选文件，会触发 change。
   加 --drop 走 DataTransfer + DragEvent —— 等价于人手拖进来，走 .dz 上的 drop。
   两条路在 popup 里共用 handleImportFile，但事件入口不同；用户报的是「拖进去建不了」，
   所以验证拖放必须真用拖放事件打一遍，不能用点选冒充。 */
let absCsv = CSV;
try { absCsv = (await import('node:path')).resolve(CSV); } catch (e) { /* 保持原样 */ }
console.log('塞文件(' + (has('drop') ? '拖放' : '点选') + '): ' + absCsv);
if (has('drop')) {
  const fsmod = await import('node:fs');
  const pathmod = await import('node:path');
  const bytes = fsmod.readFileSync(absCsv);
  const b64 = bytes.toString('base64');
  console.log('  投 ' + bytes.length + ' 字节（base64 ' + b64.length + '）');
  const dr = await pop.evaluate(`(async () => {
    const b64 = ${JSON.stringify(b64)};
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const file = new File([arr], ${JSON.stringify(pathmod.basename(absCsv))});
    const dt = new DataTransfer();
    dt.items.add(file);
    const dz = document.querySelector('.dz');
    if (!dz) return { ok: false, why: '找不到 .dz 投放区' };
    const evt = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    dz.dispatchEvent(evt);
    return { ok: true, prevented: evt.defaultPrevented, size: file.size, name: file.name };
  })()`, 60000);
  console.log('  拖放结果: ' + JSON.stringify(dr));
  if (!dr || !dr.ok || !dr.prevented) {
    console.error('拖放没被接管（defaultPrevented 必须是 true），这条路就是坏的');
    pop.close(); amc.close(); bw.close(); process.exit(6);
  }
} else {
  /* DOM.setFileInputFiles 要求绝对路径，相对路径在真机上会被静默忽略 */
  const doc = await pop.send('DOM.getDocument', { depth: -1 });
  const q = await pop.send('DOM.querySelector', { nodeId: (doc.result || {}).root ? doc.result.root.nodeId : 0, selector: '#fileInput' });
  const nodeId = (q.result || {}).nodeId;
  if (!nodeId) { console.error('popup 里找不到 #fileInput'); pop.close(); amc.close(); bw.close(); process.exit(2); }
  const setRes = await pop.send('DOM.setFileInputFiles', { nodeId, files: [absCsv] }, 10000);
  if (setRes && setRes.error) console.log('setFileInputFiles 报错: ' + JSON.stringify(setRes.error));
}
await sleep(4000);

const snapExpr = `(() => {
  const t = (id) => { const e = document.getElementById(id); return e ? String(e.textContent || '').trim() : ''; };
  const v = (id) => { const e = document.getElementById(id); return e ? String(e.value || '') : ''; };
  const box = document.getElementById('planIssues') || document.getElementById('issueList') || document.getElementById('planList');
  return {
    fileHint: t('fileHint'),
    planHint: t('planHint'),
    srcPill: t('srcPill'),
    cntPill: t('cntPill'),
    pageId: v('pageId'),
    pixelId: v('pixelId'),
    stage: t('stage'),
    rebuildCard: (document.getElementById('rebuildCard') || {}).className || '',
    issues: box ? String(box.innerText || '').slice(0, 5000) : '',
    bodyHead: String(document.body.innerText || '').slice(0, 600),
  };
})()`;
const after = await pop.evaluate(snapExpr);
console.log('--- 导入后 ---');
console.log(JSON.stringify(after, null, 1));

if (!GO) { pop.close(); amc.close(); bw.close(); process.exit(0); }

const fill = await pop.evaluate(`(() => {
  const set = (id, val) => { const e = document.getElementById(id); if (e && val) { e.value = val; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); } };
  set('pageId', ${JSON.stringify(PAGE)});
  set('pixelId', ${JSON.stringify(PIXEL)});
  return { pageId: (document.getElementById('pageId') || {}).value, pixelId: (document.getElementById('pixelId') || {}).value };
})()`);
console.log('填好主页/像素: ' + JSON.stringify(fill));

await pop.evaluate(`(() => { const b = document.getElementById('rebuildBtn'); if (b) b.click(); return !!b; })()`);
console.log('已点「重建到目标户」，开始轮询…');

const t0 = Date.now();
let last = '';
let done = false;
while (Date.now() - t0 < TMO) {
  await sleep(6000);
  const st = await pop.evaluate(`(() => {
    const t = (id) => { const e = document.getElementById(id); return e ? String(e.textContent || '').trim() : ''; };
    const list = document.getElementById('copyList');
    return {
      stat: t('rbStat'),
      lines: list ? String(list.innerText || '') : '',
      btnDisabled: !!(document.getElementById('rebuildBtn') || {}).disabled,
      asks: (window.__asks || []).slice(-3),
    };
  })()`);
  if (st && st.lines !== last) {
    last = st.lines;
    const tail = String(st.lines).split('\n').map((s) => s.trim()).filter(Boolean).slice(-8).join('\n   ');
    console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${st.stat}\n   ${tail}`);
  }
  if (st && st.asks && st.asks.length) {
    console.log('  弹窗: ' + JSON.stringify(st.asks));
  }
  const blob = String((st && st.lines) || '') + String((st && st.stat) || '');
  if (/重建完成|全部完成|建完了|已停止|重建已停|停下/.test(blob)) { done = true; break; }
}
const final = await pop.evaluate(`(() => {
  const t = (id) => { const e = document.getElementById(id); return e ? String(e.textContent || '').trim() : ''; };
  const list = document.getElementById('copyList');
  return { stat: t('rbStat'), lines: list ? String(list.innerText || '') : '', asks: (window.__asks || []).slice(-6) };
})()`);
try { writeFileSync('output/e2e-last-run.txt', String(final.stat || '') + '\n\n' + String(final.lines || '') + '\n\n--- 弹窗 ---\n' + JSON.stringify(final.asks, null, 1), 'utf8'); } catch (e) { /* 目录不在也无所谓 */ }
console.log('--- 最终 ---');
console.log(final.stat);
console.log(String(final.lines || '').slice(-4000));
console.log('--- 弹窗 ---');
console.log(JSON.stringify(final.asks, null, 1));
console.log('done=' + done + '  已写 output/e2e-last-run.txt');
pop.close(); amc.close(); bw.close();
process.exit(0);
