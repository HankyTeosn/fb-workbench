// 通过 CDP 连到 AdsPower 里正在跑的扩展 service worker，探测 contextMenus 实际状态
// 用法: node tools/cdp-menu-probe.mjs [CDP端口]
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT = {
  'fnggmnngggdnhjjbjchfpkefcfoipepb': 'FB 全能工作台',
  'gcaiimgaiohlnlflkjjmcohobkpbbnfi': 'AdsPower Assistant',
  'chcmmdbpbocmnmbhpbjchdgjjhbnfige': 'AdsPower 認證器',
  'enlmiekhnkolkcidbpfcpkldcgmopdpb': 'fbspider',
  'edgmpjbbgfcajgakdhnfddbakdgpmlog': '页面修改工具',
  'gffflneddlnjgknmfmeakbflmbejfjja': 'FB 广告跨账户导出器',
};

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const workers = list.filter((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'));
console.log('扩展 SW 数量:', workers.length);

for (const w of workers) {
  const id = w.url.split('/')[2];
  const name = EXT[id] || id;
  console.log(`\n===== ${name}  ${id} =====`);
  console.log('  url:', w.url);
  if (!w.webSocketDebuggerUrl) { console.log('  没有 ws'); continue; }

  const ws = new WebSocket(w.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error('ws error')); });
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

  // 1) 这个 SW 有没有 contextMenus 权限
  const probe = async (expr, label) => {
    const r = await call('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.error) { console.log(`  ${label}: CDP错误 ${JSON.stringify(r.error)}`); return; }
    const d = r.result?.result;
    if (r.result?.exceptionDetails) {
      console.log(`  ${label}: 异常 ${r.result.exceptionDetails.text} ${r.result.exceptionDetails.exception?.description || ''}`);
      return;
    }
    console.log(`  ${label}: ${JSON.stringify(d?.value ?? d?.description)}`);
  };

  await probe(`typeof chrome.contextMenus`, 'API');
  // 2) 试着重复创建一个已存在的 id —— duplicate id 说明它还活着
  await probe(`new Promise(r=>{
    try{
      chrome.contextMenus.create({id:'__probe_dup_'+Date.now(),title:'probe',contexts:['page']},()=>{
        const err = chrome.runtime.lastError;
        if(err){ try{chrome.contextMenus.remove('__probe_dup_'+Date.now())}catch(e){} r('create失败: '+err.message); }
        else r('create ok（可以创建菜单）');
      });
    }catch(e){ r('抛错: '+e.message); }
  })`, '创建测试菜单');

  await probe(`new Promise(r=>{
    chrome.contextMenus.update('fbvd-download',{title:'下载此视频'},()=>{
      const err=chrome.runtime.lastError;
      r(err? 'fbvd-download 不存在: '+err.message : 'fbvd-download 存在且可更新');
    });
  })`, 'fbvd-download');
  await probe(`new Promise(r=>{
    chrome.contextMenus.update('fbvd-scan',{title:'扫描本页视频…'},()=>{
      const err=chrome.runtime.lastError;
      r(err? 'fbvd-scan 不存在: '+err.message : 'fbvd-scan 存在且可更新');
    });
  })`, 'fbvd-scan');

  // 3) 其他模块的菜单
  for (const mid of ['tm-protect', 'tm-freeze', 'tm-sweep', 'autoLogin']) {
    await probe(`new Promise(r=>{
      chrome.contextMenus.update('${mid}',{},()=>{
        const err=chrome.runtime.lastError;
        r(err? '不存在' : '存在');
      });
    })`, mid);
  }

  ws.close();
}
