// 深挖：在 FB 全能工作台的 SW 上下文里逐条 create，把 lastError 原文抠出来
// 用法: node tools/cdp-menu-deep.mjs [CDP端口]
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const w = list.find((t) => t.type === 'service_worker' && t.url.includes(EXT_ID));
if (!w) { console.log('没找到工作台 SW，先打开一下扩展弹出页'); process.exit(1); }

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

const ev = async (expr, label) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) {
    console.log(`  ${label}: 异常 ${r.result.exceptionDetails.text} ${r.result.exceptionDetails.exception?.description || ''}`);
    return;
  }
  console.log(`  ${label}: ${JSON.stringify(r.result?.result?.value)}`);
};

console.log('--- 环境 ---');
await ev(`typeof self.FB`, 'FB');
await ev(`self.FB ? Array.from(self.FB.handlers.keys()).join(',') : 'none'`, '已注册模块');

console.log('\n--- 逐条 create（先删再建，看真实报错）---');
for (const [id, title, contexts] of [
  ['fbvd-download', '下载此视频', ['video', 'audio', 'page', 'frame', 'link']],
  ['fbvd-scan', '扫描本页视频…', ['page']],
  ['tm-protect', '保护此标签（不回收）', ['page', 'tab']],
  ['tm-freeze', '挂起此标签（释放内存，点开重新加载）', ['page', 'tab']],
  ['tm-sweep', '立即回收非活动标签', ['page', 'action']],
]) {
  await ev(`new Promise(r=>{
    chrome.contextMenus.remove(${JSON.stringify(id)}, ()=>{
      const e1 = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
      chrome.contextMenus.create({id:${JSON.stringify(id)},title:${JSON.stringify(title)},contexts:${JSON.stringify(contexts)}}, ()=>{
        const e2 = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
        r({remove: e1, create: e2});
      });
    });
  })`, id);
}

console.log('\n--- 建完复查 ---');
for (const id of ['fbvd-download', 'fbvd-scan', 'tm-protect', 'tm-freeze', 'tm-sweep']) {
  await ev(`new Promise(r=>{
    chrome.contextMenus.update(${JSON.stringify(id)}, {}, ()=>{
      const e=chrome.runtime.lastError;
      r(e ? '缺失: '+e.message : '在');
    });
  })`, id);
}

ws.close();
