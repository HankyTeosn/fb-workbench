// 唤醒全能工作台的 service worker，然后在它自己的上下文里探测右键菜单状态
// 用法: node tools/cdp-wake-probe.mjs [端口]
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const BASE = `http://127.0.0.1:${PORT}`;

// 1) 开一个扩展页面，把 SW 叫醒
const newTab = await (await fetch(`${BASE}/json/new?chrome-extension://${EXT_ID}/ui/shell.html`, { method: 'PUT' })).json();
console.log('打开唤醒页:', newTab.id, newTab.url);
await new Promise((r) => setTimeout(r, 2500));

// 2) 找 SW
const list = await (await fetch(`${BASE}/json/list`)).json();
const sw = list.find((t) => t.type === 'service_worker' && t.url.includes(EXT_ID));
console.log('SW:', sw ? sw.url : '没找到');

// 3) 任何 chrome-extension 页面的控制台错误也一并看看
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); });
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method) events.push(m);
  };
  const call = (method, params) => new Promise((res) => {
    const i = ++seq; pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evalIn = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return 'EXC: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value ?? r.result?.result?.description;
  };
  return { ws, call, evalIn, events };
}

if (sw) {
  const c = await connect(sw.webSocketDebuggerUrl);
  await c.call('Runtime.enable');
  await c.call('Log.enable');

  const check = (id) => `new Promise(r=>{chrome.contextMenus.update(${JSON.stringify(id)},{},()=>{const e=chrome.runtime.lastError;r(e?'缺失':'存在')})})`;
  for (const id of ['fbvd-download', 'fbvd-scan', 'tm-protect', 'tm-freeze', 'tm-sweep']) {
    console.log(`  ${id}:`, await c.evalIn(check(id)));
  }

  console.log('\n-- 直接重建一次菜单，看会不会报错 --');
  console.log(await c.evalIn(`new Promise(r=>{
    chrome.contextMenus.removeAll(()=>{
      chrome.contextMenus.create({
        id:'fbvd-download',
        title:'下载此视频',
        contexts:['video','audio','page','frame','link']
      },()=>{ r('重建 fbvd-download: '+(chrome.runtime.lastError? ('失败 '+chrome.runtime.lastError.message):'成功')) });
    });
  })`));
  console.log(`  fbvd-download 现在:`, await c.evalIn(check('fbvd-download')));

  console.log('\n=== 刚才这段期间 SW 的日志 ===');
  for (const e of c.events) {
    if (e.method === 'Runtime.consoleAPICalled') {
      console.log(' [console]', e.params.type, e.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (e.method === 'Log.entryAdded') {
      console.log(' [log]', e.params.entry.level, e.params.entry.text);
    }
  }
  c.ws.close();
}

// 4) 关掉唤醒页
await fetch(`${BASE}/json/close/${newTab.id}`);
console.log('\n已关闭唤醒页');
