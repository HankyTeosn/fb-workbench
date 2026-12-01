// 端到端验收：清空菜单 → 触发自愈路径 → 复查
// 用法: node tools/cdp-selfheal.mjs [CDP端口]
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const IDS = ['fbvd-download', 'fbvd-scan', 'tm-protect', 'tm-freeze', 'tm-sweep'];

const open = async (url) => (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
const closeTab = (id) => fetch(`http://127.0.0.1:${PORT}/json/close/${id}`);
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

// ---- 重载扩展，让新代码生效 ----
let tab = await open(`chrome-extension://${EXT_ID}/ui/shell.html`);
await new Promise((r) => setTimeout(r, 2000));
let sw = await findSW();
if (!sw) { console.log('SW 没起来'); process.exit(1); }
{
  const { ws, call } = await connect(sw);
  console.log('重载扩展…');
  call('Runtime.evaluate', { expression: 'chrome.runtime.reload()' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  ws.close();
}
await closeTab(tab.id);
await new Promise((r) => setTimeout(r, 1500));
tab = await open(`chrome-extension://${EXT_ID}/ui/shell.html`);
await new Promise((r) => setTimeout(r, 3000));
sw = await findSW();
if (!sw) { console.log('重载后 SW 没起来'); process.exit(1); }

let { ws, call } = await connect(sw);
console.log('\n[1] 新代码启动后:', await check(call));

// ---- 模拟 AdsPower 認證器：别的扩展 removeAll ----
await run(call, `new Promise(r=>chrome.contextMenus.removeAll(()=>{void chrome.runtime.lastError;r(1)}))`);
console.log('[2] 被别人 removeAll 后:', await check(call));

// ---- 自愈路径 A：切标签 ----
await run(call, `new Promise(r=>chrome.tabs.query({},ts=>{
  const t=ts.find(x=>x.id!=null)||ts[0];
  chrome.tabs.update(t.id,{active:true},()=>{void chrome.runtime.lastError;r(1)});
}))`);
await new Promise((r) => setTimeout(r, 1200));
console.log('[3] 切标签自愈后:', await check(call));

// ---- 自愈路径 B：再清一次，走 core 的 FB.ensureMenus ----
await run(call, `new Promise(r=>chrome.contextMenus.removeAll(()=>{void chrome.runtime.lastError;r(1)}))`);
console.log('[4] 再次清空后:', await check(call));
await run(call, `(self.FB.ensureMenus(),1)`);
await new Promise((r) => setTimeout(r, 800));
console.log('[5] FB.ensureMenus() 后:', await check(call));

// ---- 自愈路径 C：闹钟守卫是否已注册 ----
console.log('\n[6] 守护闹钟:', await run(call, `new Promise(r=>chrome.alarms.getAll(a=>{
  void chrome.runtime.lastError; r((a||[]).map(x=>x.name+'/'+x.periodInMinutes+'min').join(', ')||'无');
}))`));

ws.close();
await closeTab(tab.id);
