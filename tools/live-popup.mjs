/* 在真机浏览器里：保住 Ads Manager 页签，另开一个扩展 popup 页签，在那里跑表达式。
 *
 * 为什么不能直接用 live-probe：它是「拿第一个 page target 然后 Page.navigate」，
 * 一用就把 Ads Manager 页签导航成 popup.html，popup 随后就报
 * 「没找到 Ads Manager 标签页」——环境是被工具自己弄坏的。
 *
 * 用法：
 *   node tools/live-popup.mjs --port 9351 --act=1900000000000090 --eval "document.title"
 *   node tools/live-popup.mjs --port 9351 --act=... --refresh --wait 12000
 *   node tools/live-popup.mjs --port 9351 --act=... --text
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const ACT = opt('act', '');
const EXPR = opt('eval', '');
const WAIT = Number(opt('wait', '12000'));
const EXT = opt('id', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listJson = async () => await (await fetch(BASE + '/json/list')).json();

/* 浏览器级连接：只用来建页签，不导航任何已有页签 */
const ver = await (await fetch(BASE + '/json/version')).json();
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
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const res = r.result || {};
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      return { __error: (d.exception && d.exception.description) || d.text };
    }
    return res.result ? res.result.value : undefined;
  };
  await send('Page.enable'); await send('Runtime.enable');
  return { send, evaluate, close: () => ws.close() };
}
async function waitTarget(id) {
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    const t = (await listJson()).find((x) => x.id === id);
    if (t && t.webSocketDebuggerUrl) return t;
  }
  throw new Error('页签没起来：' + id);
}

/* 1) Ads Manager 页签：有就用，没有才新建；绝不导航已有的 */
let am = (await listJson()).find((x) => x.type === 'page' && /adsmanager\.facebook\.com\/adsmanager\//.test(x.url));
if (!am) {
  const url = ACT
    ? 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=' + ACT
    : 'https://adsmanager.facebook.com/adsmanager/manage/campaigns';
  const r = await bsend('Target.createTarget', { url });
  am = await waitTarget(r.result.targetId);
  console.log('新建 Ads Manager 页签: ' + url);
  await sleep(WAIT);
} else {
  console.log('沿用 Ads Manager 页签: ' + am.url.slice(0, 110));
}
const amc = await attach(am);
console.log('  落地: ' + await amc.evaluate('location.href'));
console.log('  内容脚本: ' + await amc.evaluate("JSON.stringify({c_user: document.cookie.indexOf('c_user=')>=0})"));

/* 2) popup 页签：每次新开，用完不关（方便人看） */
const pr = await bsend('Target.createTarget', { url: `chrome-extension://${EXT}/06/popup.html` });
const popT = await waitTarget(pr.result.targetId);
const pop = await attach(popT);
await sleep(Number(opt('popwait', '9000')));

if (has('refresh')) {
  console.log('点刷新…');
  await pop.evaluate("(()=>{const b=document.getElementById('refreshBtn');if(b)b.click();return !!b})()");
  await sleep(Number(opt('afterwait', '12000')));
}
const snap = await pop.evaluate(`JSON.stringify({
  title: document.title,
  whoami: (document.getElementById('whoami')||{}).textContent||'',
  accPill: (document.getElementById('accPill')||{}).textContent||'',
  accHint: (document.getElementById('accHint')||{}).textContent||'',
  targetPill: (document.getElementById('targetPill')||{}).textContent||'',
  ver: (document.getElementById('verTag')||{}).textContent||''
}, null, 1)`);
console.log('--- popup 状态 ---');
console.log(typeof snap === 'string' ? snap : JSON.stringify(snap));

if (has('text')) {
  const t = await pop.evaluate("(document.body.innerText||'').replace(/\\n{2,}/g,'\\n').slice(0,2000)");
  console.log('--- 正文 ---');
  console.log(t);
}
if (EXPR) console.log('eval:  ' + JSON.stringify(await pop.evaluate(EXPR), null, 1));
amc.close(); pop.close(); bw.close();
process.exit(0);
