// 单独验路径 A：切到「另一个」标签，看 onActivated 能否触发菜单自愈
// 用法: node tools/cdp-tabheal.mjs [CDP端口]
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const IDS = ['fbvd-download', 'fbvd-scan', 'tm-protect', 'tm-freeze', 'tm-sweep'];

const open = async (url) => (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
const findSW = async () => {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  return list.find((t) => t.type === 'service_worker' && t.url.includes(EXT_ID));
};
const connect = async (w) => {
  const ws = new WebSocket(w.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let seq = 0; const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const call = (method, params) => new Promise((res) => { const i = ++seq; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ws, call };
};
const run = async (call, expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return '异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
const check = (call) => run(call, `Promise.all(${JSON.stringify(IDS)}.map(id=>new Promise(r=>
  chrome.contextMenus.update(id,{},()=>{const e=chrome.runtime.lastError;r((e?'✗':'✓')+id)})))).then(a=>a.join(' '))`);

// 开两个页面，保证有「另一个」可切
const tab1 = await open(`chrome-extension://${EXT_ID}/ui/shell.html`);
await new Promise((r) => setTimeout(r, 2500));
const tab2 = await open('data:text/html,<h1>tab2</h1>');
await new Promise((r) => setTimeout(r, 800));

const sw = await findSW();
if (!sw) { console.log('SW 没起来'); process.exit(1); }
const { ws, call } = await connect(sw);

console.log('基线:', await check(call));
await run(call, `new Promise(r=>chrome.contextMenus.removeAll(()=>{void chrome.runtime.lastError;r(1)}))`);
console.log('清空后:', await check(call));

// 激活一个「不是当前激活」的标签
console.log('切到另一个标签…');
console.log('  tab 列表:', await run(call, `new Promise(r=>chrome.tabs.query({},ts=>
  r(ts.map(t=>(t.id)+(t.active?'*':'')+':'+(t.url||'').slice(-24)).join(' | '))))`));
console.log('  update 结果:', await run(call, `new Promise(r=>{
  chrome.tabs.query({},ts=>{
    const target = ts.find(t=>!t.active) || ts[0];
    if(!target){ r('没有标签'); return; }
    chrome.tabs.update(target.id,{active:true},()=>{
      r((chrome.runtime.lastError? '失败: '+chrome.runtime.lastError.message : '已激活 tab '+target.id));
    });
  });
})`));
await new Promise((r) => setTimeout(r, 1500));
console.log('切标签后:', await check(call));

ws.close();
await fetch(`http://127.0.0.1:${PORT}/json/close/${tab1.id}`);
await fetch(`http://127.0.0.1:${PORT}/json/close/${tab2.id}`);
