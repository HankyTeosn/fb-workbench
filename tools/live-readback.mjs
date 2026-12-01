/* 真机回读：通过扩展自己的令牌通道（content script 的 gv 消息）读 Graph，
 * 核对刚建出来的系列/广告组/广告到底长什么样。
 *
 * 为什么不直接打 graph.facebook.com：页面里的 access_token 是绑定会话的一次性令牌，
 * 拿出来重放一律 code 190。只有扩展后台那条路能用。
 *
 * 用法：node tools/live-readback.mjs --port=9351 --act=1900000000000047 [--campaigns=2]
 */
import http from 'node:http';

const argv = process.argv.slice(2);
const opt = (n, d) => {
  const eq = argv.find((a) => a.startsWith('--' + n + '='));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const PORT = Number(opt('port', '9351'));
const ACT = opt('act', '').replace(/^act_/, '');
const EXT = opt('id', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const LIMIT = Number(opt('limit', '5'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout: 10000 }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('不是 JSON')); } });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('超时')); });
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
  const ready = new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上'))); });
  const send = (method, params = {}, ms = 30000) => new Promise((res) => {
    const id = ++seq;
    const t = setTimeout(() => { pend.delete(id); res({ __timeout: true }); }, ms);
    pend.set(id, (m) => { clearTimeout(t); res(m); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { ready, send, close: () => ws.close() };
}

if (!ACT) { console.log('要 --act=<纯数字户ID>'); process.exit(1); }

const ver = await httpJson('/json/version');
const bw = conn(ver.webSocketDebuggerUrl);
await bw.ready;

/* 必须有 Ads Manager 页签：gv 消息只在那里的 content script 上 */
const list = await httpJson('/json/list');
let am = list.find((t) => t.type === 'page' && /adsmanager\.facebook\.com\/adsmanager\//.test(t.url || ''));
if (!am) {
  const r = await bw.send('Target.createTarget', { url: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=' + ACT });
  console.log('新建 Ads Manager 页签（要等它加载完才有 content script）');
  await sleep(12000);
  am = (await httpJson('/json/list')).find((t) => t.id === (r.result || {}).targetId);
}
if (!am) { console.log('没有 Ads Manager 页签，读不了'); process.exit(2); }

const aw = conn(am.webSocketDebuggerUrl);
await aw.ready;
await aw.send('Runtime.enable');

/* 读 Graph 的通道：不能在页面主世界拿 access_token 重放（那是绑定会话的一次性令牌，
   拿出来一律 code 190）。唯一能用的是扩展自己的消息通道 —— popup 有 chrome.tabs 权限，
   找到 Ads Manager 页签，发 {__m:'m06', type:'gv', path} 给 content script，
   它用自己拿到的令牌去打 Graph。 */

/* 改成在 popup 里发：popup 有 chrome.tabs 权限，也拿得到 workerTabId */
const pr = await bw.send('Target.createTarget', { url: 'chrome-extension://' + EXT + '/06/popup.html' });
await sleep(4000);
const pop = (await httpJson('/json/list')).find((t) => t.id === (pr.result || {}).targetId);
if (!pop) { console.log('popup 起不来'); process.exit(2); }
const pw = conn(pop.webSocketDebuggerUrl);
await pw.ready;
await pw.send('Runtime.enable');

async function ev(expr, ms = 60000) {
  const r = await pw.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ms);
  if (r.__timeout) return { __error: 'CDP 超时' };
  const res = r.result || {};
  if (res.exceptionDetails) return { __error: (res.exceptionDetails.exception || {}).description || 'eval 异常' };
  return res.result ? res.result.value : null;
}

/* 让 popup 先把 workerTabId 找出来（findWorker 是 popup.js 内部的，靠点刷新触发） */
await ev(`(function(){ var b = document.getElementById('refreshBtn'); if (b) b.click(); return !!b; })()`);
await sleep(6000);

/* popup.js 的 call() 也是内部的；直接从 content script 拿消息通道：
   chrome.tabs.query 找到 Ads Manager 页签，sendMessage {__m:'m06', type:'gv', path} */
const read = async (path) => ev(`new Promise(function(res){
  chrome.tabs.query({}, function(tabs){
    var t = (tabs || []).filter(function(x){ return /adsmanager\\.facebook\\.com\\/adsmanager\\//.test(x.url || ''); })[0];
    if (!t) { res({ __error: '没有 Ads Manager 页签' }); return; }
    chrome.tabs.sendMessage(t.id, { __m: 'm06', type: 'gv', path: ${JSON.stringify(path)} }, function(r){
      if (chrome.runtime.lastError) { res({ __error: chrome.runtime.lastError.message }); return; }
      res(r || { __error: '没有响应' });
    });
  });
})`, 60000);

/* gv 的返回是 {ok, result:{r:{data,...}}} —— 别写成 list2.r，少一层就没有数据 */
const unwrap = (x) => {
  if (!x || x.__error) return null;
  if (x.result && x.result.r) return x.result.r;
  if (x.r) return x.r;
  return null;
};

const cResp = await read('act_' + ACT + '/campaigns?fields=id,name,status,objective,bid_strategy,daily_budget&limit=' + LIMIT);
const cData = unwrap(cResp);
console.log('=== 系列 ===');
if (!cData) { console.log('读失败: ' + JSON.stringify(cResp)); process.exit(3); }
cData.data.forEach((c) => {
  console.log('  ' + c.id + ' | ' + c.name + ' | ' + c.status + ' | ' + c.objective
    + ' | bid_strategy=' + (c.bid_strategy || '（没设，正常：预算在广告组就是 ABO）'));
});

for (const c of cData.data) {
  if (!/E2E/.test(c.name)) continue;
  const sResp = await read('act_' + ACT + '/adsets?fields=id,name,status,daily_budget,bid_strategy,bid_amount,bid_constraints,optimization_goal&limit=25'
    + '&filtering=' + encodeURIComponent(JSON.stringify([{ field: 'campaign.id', operator: 'EQUAL', value: String(c.id) }])));
  const sData = unwrap(sResp);
  console.log('\n=== 系列「' + c.name + '」(' + c.id + ') 的广告组 ===');
  if (!sData) { console.log('  读失败: ' + JSON.stringify(sResp)); continue; }
  /* 关键回读项：带出价的组必须真有 bid_amount=250 且策略是 BID_CAP；
     缺出价的组必须已降级成 WITHOUT_CAP 且**没有** bid_amount（降级后发这个会被拒）。 */
  sData.data.forEach((s) => {
    console.log('  ' + s.id + ' | ' + s.name + ' | ' + s.status
      + ' | bid_strategy=' + (s.bid_strategy || '-')
      + ' | bid_amount=' + (s.bid_amount === undefined ? '-' : s.bid_amount)
      + ' | bid_constraints=' + (s.bid_constraints ? JSON.stringify(s.bid_constraints) : '-')
      + ' | goal=' + (s.optimization_goal || '-')
      + ' | daily=' + (s.daily_budget || '-'));
  });
  const aResp = await read('act_' + ACT + '/ads?fields=id,name,status,effective_status,creative{id}&limit=25'
    + '&filtering=' + encodeURIComponent(JSON.stringify([{ field: 'campaign.id', operator: 'EQUAL', value: String(c.id) }])));
  const aData = unwrap(aResp);
  console.log('  --- 广告 ---');
  if (!aData) { console.log('  读失败: ' + JSON.stringify(aResp)); continue; }
  aData.data.forEach((a) => {
    console.log('  ' + a.id + ' | ' + a.name + ' | ' + a.status + '/' + a.effective_status + ' | creative=' + ((a.creative || {}).id || '-'));
  });
}
bw.close(); aw.close(); pw.close();
