// 让扩展自己重载自己，然后复探菜单是否由代码建出来
// 用法: node tools/cdp-reload.mjs [CDP端口]
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';

const open = async (url) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  return r.json();
};

const findSW = async () => {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  return list.find((t) => t.type === 'service_worker' && t.url.includes(EXT_ID));
};

const connect = async (w) => {
  const ws = new WebSocket(w.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const call = (method, params) => new Promise((res) => {
    const i = ++seq;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  return { ws, call };
};

// 1) 唤醒 SW（打开扩展页面）
let tab = await open(`chrome-extension://${EXT_ID}/ui/shell.html`);
await new Promise((r) => setTimeout(r, 2000));

let sw = await findSW();
if (!sw) { console.log('SW 没起来'); process.exit(1); }

// 2) 在 SW 里先清空自己的菜单，再 reload —— 这样重载后看到的菜单只能是代码建的
{
  const { ws, call } = await connect(sw);
  const r = await call('Runtime.evaluate', {
    expression: `new Promise(res=>{
      const ids=['fbvd-download','fbvd-scan','tm-protect','tm-freeze','tm-sweep'];
      let left=ids.length;
      ids.forEach(id=>chrome.contextMenus.remove(id,()=>{void chrome.runtime.lastError; if(--left===0) res('cleared');}));
    })`,
    awaitPromise: true, returnByValue: true,
  });
  console.log('清空现有菜单:', r.result?.result?.value);
  console.log('触发扩展重载…');
  call('Runtime.evaluate', { expression: 'chrome.runtime.reload()' }).catch(() => {});
  await new Promise((r2) => setTimeout(r2, 500));
  ws.close();
}

// 3) 关掉唤醒页，重新打开一次让新代码的 SW 起来
await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`);
await new Promise((r) => setTimeout(r, 1200));
tab = await open(`chrome-extension://${EXT_ID}/ui/shell.html`);
await new Promise((r) => setTimeout(r, 3000));

// 4) 复查
sw = await findSW();
if (!sw) { console.log('重载后 SW 没起来'); process.exit(1); }
{
  const { ws, call } = await connect(sw);
  console.log('\n--- 重载后菜单状态（应全部由代码自动建出）---');
  for (const id of ['fbvd-download', 'fbvd-scan', 'tm-protect', 'tm-freeze', 'tm-sweep']) {
    const r = await call('Runtime.evaluate', {
      expression: `new Promise(r=>{chrome.contextMenus.update(${JSON.stringify(id)},{},()=>{
        const e=chrome.runtime.lastError; r(e?'缺失: '+e.message:'在');
      });})`,
      awaitPromise: true, returnByValue: true,
    });
    console.log(`  ${id}: ${r.result?.result?.value}`);
  }
  ws.close();
}
await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`);
