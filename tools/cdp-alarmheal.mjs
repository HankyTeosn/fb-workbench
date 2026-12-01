// 验闹钟守卫：清空菜单后什么都不做，只等 70 秒，看 fb-menu-guard 能否自己救回来
// 用法: node tools/cdp-alarmheal.mjs [CDP端口]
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

let tab = await open(`chrome-extension://${EXT_ID}/ui/shell.html`);
await new Promise((r) => setTimeout(r, 2500));
const sw = await findSW();
if (!sw) { console.log('SW 没起来'); process.exit(1); }
const { ws, call } = await connect(sw);

console.log('基线:', await check(call));
await run(call, `new Promise(r=>chrome.contextMenus.removeAll(()=>{void chrome.runtime.lastError;r(1)}))`);
console.log('清空后:', await check(call));
console.log('\n什么都不做，等闹钟（70 秒）…');
const t0 = Date.now();
for (let i = 1; i <= 7; i++) {
  await new Promise((r) => setTimeout(r, 10000));
  const s = await check(call);
  const ok = !s.includes('✗');
  console.log(`  +${Math.round((Date.now() - t0) / 1000)}s  ${s}${ok ? '   ← 已自愈' : ''}`);
  if (ok) break;
}
ws.close();
await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`);
