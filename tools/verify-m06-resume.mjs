/* 真 Chromium + 真扩展存储/消息/content script；仅 Graph 边界使用离线夹具。 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function extensionId(dir) {
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const hex = createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}
const ID = extensionId(ROOT);
const CHROME = [process.env.CHROME_PATH,
  path.join(process.env.LOCALAPPDATA || '', 'Chromium/Application/chrome.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome for Testing/Application/chrome.exe'),
].find((p) => p && fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function check(name, ok, detail = '') {
  if (!ok) throw new Error(name + '：' + JSON.stringify(detail));
  passed++; console.log('✓ ' + name);
}
async function until(fn, label) {
  for (let i = 0; i < 150; i++) { const r = await fn(); if (r) return r; await sleep(100); }
  throw new Error('等待超时：' + label);
}
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) {
        const p = this.pending.get(m.id); if (!p) return;
        clearTimeout(p.timer); this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      } else { this.events.push(m); this.onEvent?.(m); }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }, 20000);
      this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, contextId) {
    const r = await this.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}
let child, browser, profile, port;
const pages = [];
async function open(url) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.id === targetId), 'target');
  const page = await CDP.connect(target.webSocketDebuggerUrl); page.targetId = targetId; pages.push(page);
  await page.send('Runtime.enable'); await page.send('Page.enable');
  if (url) { await page.send('Page.navigate', { url }); await until(() => page.eval('document.readyState === "complete"'), '页面'); }
  return page;
}
/* Video Thumbnail URL 这一列是视频广告的封面。线上 1443226 就是这一列空着、
   自动解析也拿不到时炸出来的；这里填一条地址，走 video_data.image_url 这条路，
   不必让 headless 去真的下载图片上传素材库。 */
const csv = 'Campaign Name,Ad ID,Ad Set Name,Ad Name,Default Language,Title,Body,Link,Video ID,Video Thumbnail URL,Link Object ID\n'
  + 'A,,S,A-ad,English (US),title,body,https://example.test/,v:1234567,https://example.test/cover.jpg,o:100001\n'
  + 'B,,S,B-ad,English (US),title,body,https://example.test/,v:1234567,https://example.test/cover.jpg,o:100001\n';
async function popup(importFile = true) {
  const p = await open(`chrome-extension://${ID}/06/popup.html`);
  await until(() => p.eval('document.getElementById("targetPill").textContent.includes("act_123")'), '当前账户');
  await p.eval(`document.querySelector('[data-tab="import"]').click()`);
  if (importFile) await importFixture(p);
  return p;
}
async function importFixture(p, content = csv) {
  await p.eval(`(async () => {
    const input = document.getElementById('fileInput'); const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(content)}], 'resume.csv', { type: 'text/csv' }));
    input.files = dt.files; input.dispatchEvent(new Event('change'));
  })()`);
  await until(() => p.eval('!document.getElementById("rebuildCard").classList.contains("hidden") && !document.getElementById("advRefresh").disabled'), '导入');
  await p.eval(`document.getElementById('beneficiary').value = '2001'; document.getElementById('payer').value = '2002'`);
}
async function archive(p) { return p.eval(`chrome.storage.local.get('m06.rebuild').then(x => x['m06.rebuild'])`); }
async function click(p, answer = true) {
  // 这套测的是「续建/落盘/发布」的顺序语义，串行才可复现；并发走 verify-m06-pool.mjs。
  await p.eval(`(function(){var c=document.getElementById('rbConc'); if(c) c.value='1';})()`);
  await p.eval(`globalThis.__confirms = []; globalThis.confirm = (s) => { __confirms.push(s); return ${answer}; }; document.getElementById('rebuildBtn').click()`);
}
async function main() {
  if (!CHROME) throw new Error('找不到 Chromium');
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'm06-resume-'));
  child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `--load-extension=${ROOT}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  child.on('error', (e) => console.error(e.message));
  await until(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')), 'Chromium');
  port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
  browser = await CDP.connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
  const worker = await open();
  await worker.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] });
  worker.onEvent = (m) => {
    if (m.method === 'Fetch.requestPaused') worker.send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from('<html><body><script>var fixture={"access_token":"EAA_offline_fixture_token_123456789012345"}</script></body></html>').toString('base64') }).catch(() => {});
  };
  await worker.send('Page.navigate', { url: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=123' });
  const contextId = await until(() => worker.events.find((m) => m.method === 'Runtime.executionContextCreated'
    && m.params.context.origin === `chrome-extension://${ID}`)?.params.context.id, 'content 隔离世界');
  await until(() => worker.eval('!!globalThis.FBKit && !!globalThis.__fbOps06', contextId), 'content 加载');
  await worker.eval(`globalThis.__calls = []; globalThis.__hold = true; globalThis.__failActive = false; globalThis.__noPayment = false; globalThis.__failCampaignA = false; globalThis.__fatalAds = false;
    globalThis.__originalBg = FBKit.sendBg;
    FBKit.sendBg = async (msg) => {
      if (msg.type !== 'graph') return __originalBg(msg);
      __calls.push(msg); const p = msg.path;
      if (p === 'me') return {ok:true, data:{id:'1', name:'fixture'}};
      if (p === 'me/adaccounts') return {ok:true, data:{data:[{id:'act_123',account_id:'123',name:'fixture',account_status:1}]}};
      if (p === 'act_123' && msg.qs.fields.includes('funding')) return {ok:true, data:{account_status:1,funding_source_details:__noPayment ? null : {id:'1'}}};
      /* 建链前的主页守卫会 GET 主页本身（fields=id,name）。夹具必须回一个「id 就是它自己」
         的对象 —— 兜底的 {data:[]} 会让守卫判「id 不符」，整轮一个对象都不建。
         注意：这段代码在模板字符串里，正则里的 \\d 必须写双反斜杠，否则会被 JS 转义成 d。 */
      if (String(msg.method || '').toUpperCase() === 'GET' && /^[0-9]+$/.test(String(p))) return {ok:true, data:{id:String(p), name:'page'}};
      if (p.indexOf('adspixels') > 0) return {ok:true, data:{data:[{id:'999000111', name:'fixture pixel'}]}};
      if (p === 'act_123/campaigns') {
        if (__failCampaignA && msg.body.name === 'A') return {ok:true,data:{error:{code:100,message:'fixture campaign failure'}}};
        globalThis.__campaign = msg.body.name;
        return {ok:true,data:{id:'c-'+__campaign}};
      }
      if (p === 'act_123/adsets' && msg.method === 'POST') return {ok:true,data:{id:'s-'+__campaign}};
      if (p === 'act_123/adcreatives') return {ok:true,data:{id:'cr-'+__campaign}};
      /* 建完回读验货（2.7.25）走的是 GET + filtering IN，跟建广告同一个路径。
         不分开的话会掉进下面 __hold 那个等待里，整轮永远跑不完；
         而且它回的是 {id:…} 不是 {data:[…]}，回读会当成「一条都没查到」。
         夹具里所有广告都算正常（effective_status=ACTIVE，无 issues）。 */
      if (p === 'act_123/ads' && String(msg.method || '').toUpperCase() === 'GET') {
        let want = [];
        try { want = JSON.parse(msg.qs.filtering)[0].value || []; } catch (e) { want = []; }
        return {ok:true, data:{data: want.map(id => ({id: String(id), effective_status: 'ACTIVE', issues_info: []}))}};
      }
      if (p === 'act_123/ads') {
        /* 组内/组间现在是并发的，可能同时有好几条广告挂在这里等放行。
           只留一个 resolver 的话，第一条等不到、整轮永远跑不完——
           夹具要按「多个同时在途」来写。 */
        if (__hold) await new Promise(r => { (globalThis.__holds = globalThis.__holds || []).push(r); globalThis.__release = () => { const q = globalThis.__holds || []; globalThis.__holds = []; q.forEach(f => f()); }; });
        if (__fatalAds) return {ok:true,data:{error:{code:100,error_subcode:1359188,message:'fixture payment method'}}};
        globalThis.__adSeq = (globalThis.__adSeq || 0) + 1;
        return {ok:true,data:{id:'a-' + __campaign + '-' + __adSeq}};
      }
      if (msg.body.status === 'ACTIVE' && __failActive && p === 'c-A') return {ok:true,data:{error:{code:100,message:'fixture activation failure'}}};
      return {ok:true,data:{data:[]}};
    }`, contextId);

  let p = await popup();
  check('rbActive 存在且默认未勾', await p.eval(`!!document.getElementById('rbActive') && !document.getElementById('rbActive').checked`));
  await click(p);
  try { await until(() => worker.eval('typeof __release === "function"', contextId), '系列 A 建广告'); }
  catch (e) {
    console.error(await p.eval(`({stat:document.getElementById('rbStat').textContent, hint:document.getElementById('rbStat').textContent, confirms:__confirms, page:document.getElementById('pageId').value, disabled:document.getElementById('rebuildBtn').disabled, text:document.body.innerText})`));
    console.error(await worker.eval('__calls.map(m=>({path:m.path,method:m.method,body:m.body}))', contextId));
    console.error('PAGEHITS', await worker.eval('JSON.stringify({hit:globalThis.__pageHit||null})', contextId));
    console.error(await archive(p)); throw e;
  }
  const initial = await archive(p);
  check('存档键 m06.rebuild，含账户、文件和 hash', initial?.actId === 'act_123' && initial.fileName === 'resume.csv' && /^[a-f0-9]{64}$/.test(initial.planHash), initial);
  await browser.send('Target.closeTarget', { targetId: p.targetId });
  await worker.eval('__hold = false; __release()', contextId);
  p = await popup(false);
  await until(() => p.eval(`/上次有未完成的重建/.test(document.getElementById('rbStat').textContent)`), '未完成提示');
  check('未选文件时未完成提示也可见', await p.eval(`!document.getElementById('rebuildCard').classList.contains('hidden')`));
  await importFixture(p);
  await until(async () => (await archive(p))?.done?.includes('A'), 'done 落盘');
  check('关闭弹窗期间完成的系列仍写入 done', (await archive(p)).done.join() === 'A');
  check('重开提示未完成重建', await p.eval(`/上次有未完成的重建/.test(document.getElementById('rbStat').textContent)`));
  await click(p, false); await sleep(250);
  check('取消续建保留存档，不创建新系列', (await archive(p)).done.join() === 'A'
    && await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').length===1`, contextId));
  await click(p);
  await until(async () => (await archive(p))?.finished, '续建完成');
  check('同 planHash 确认 X/Y 续建', await p.eval(`__confirms.some(s=>s.includes('1/2') && s.includes('继续剩下的'))`));
  check('续建跳过 A，只创建 B', await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').map(m=>m.body.name).join() === 'A,B'`, contextId));
  const finished = await archive(p);
  check('完成存档保留 finishedAt 和累计统计', finished.finished === true && finished.finishedAt > 0 && finished.stats.campaigns === 2 && finished.stats.ads === 2, finished);
  check('系列恒为 PAUSED，广告组与广告默认建好就开启', await worker.eval(String.raw`__calls.filter(m=>m.method==='POST' && /\/campaigns$/.test(m.path)).every(m=>m.body.status==='PAUSED') && __calls.filter(m=>m.method==='POST' && /\/(adsets|ads)$/.test(m.path)).every(m=>m.body.status==='ACTIVE')`, contextId));
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), 'UI 完成');

  await worker.eval('__calls = []; __failActive = true', contextId);
  await p.eval(`document.getElementById('rbActive').checked = true`);
  await click(p); await until(async () => await worker.eval('__calls.some(m=>m.path === "c-B" && m.body.status === "ACTIVE")', contextId) && await p.eval(`!document.getElementById('rebuildBtn').disabled`), '发布结束');
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '发布 UI 完成');
  // 只取「发布」这一步的调用（建出来的广告组/广告本身也带 ACTIVE，用 act_ 前缀排除掉）
  const activeOrder = await worker.eval(`__calls.filter(function(m){return m.body && m.body.status === 'ACTIVE' && m.path.indexOf('act_') !== 0;}).map(function(m){return m.path;}).join(',')`, contextId);
  check('ACTIVE 按系列→广告组→广告排序', activeOrder.replace(/-\d+/g, '') === 'c-A,c-B', activeOrder);
  check('单条发布失败不连坐，逐条落盘', (await archive(p)).stats.bad.some(x=>x.includes('c-A') && x.includes('fixture activation failure')));
  check('发布结果显示失败', await p.eval(`/发布失败|失败/.test(document.getElementById('rbStat').textContent)`));
  check('发布失败保留待补状态，不标记整轮完成', !(await archive(p)).finished && (await archive(p)).entries.some(e=>e.publishPending));
  await worker.eval('__calls = []; __failActive = false', contextId);
  await click(p); await until(async () => (await archive(p))?.finished, '补发布完成');
  check('发布重试仅补失败对象，不重复创建或发布成功项', await worker.eval(`__calls.filter(m=>m.method === 'POST').map(m=>m.path).join() === 'c-A'`, contextId));
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '补发布 UI 完成');

  // 同户不同覆盖参数必须重建，不可套用旧 hash；支付闸门继续优先拦截。
  const old = await archive(p);
  await p.eval(`chrome.storage.local.set({'m06.rebuild': ${JSON.stringify({ ...old, finished: false, finishedAt: undefined, done: ['A'] })}})`);
  await p.eval(`document.getElementById('pageId').value = '100009'; document.getElementById('rbActive').checked = false`);
  await worker.eval('__calls = []; __failActive = false', contextId);
  await click(p); await until(async () => (await archive(p))?.finished && (await archive(p)).planHash !== old.planHash, '新计划完成');
  check('更改覆盖参数产生不同 hash，不误跳过旧系列', await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').length===2`, contextId));
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '新计划 UI 完成');
  const base = await archive(p);
  const pending = { ...base, finished: false, finishedAt: undefined, done: ['A'], doneKeys: ['c:0'],
    entries: [{ ...base.entries[0], publishPending: true }],
    stats: { campaigns: 1, ads: 1, adsTotal: 2, bad: [] } };
  await p.eval(`chrome.storage.local.set({'m06.rebuild':${JSON.stringify(pending)}})`);
  await worker.eval('__calls = []', contextId);
  await p.eval(`document.getElementById('rbActive').checked = true`);
  await click(p);
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '补发布完成');
  check('发布中断续建只补状态，不重复建 A', await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns' && m.body).map(m=>m.body.name).join()==='B'
    && __calls.filter(m=>m.body && m.body.status==='ACTIVE' && m.path.indexOf('act_')!==0).map(m=>m.path).join().replace(/-\\d+/g,'')==='c-A,c-B'`, contextId));
  await p.eval(`chrome.storage.local.set({'m06.rebuild':${JSON.stringify(pending)}}); document.getElementById('rbActive').checked = false`);
  await worker.eval('__calls = []', contextId);
  await click(p);
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '取消补发布完成');
  check('取消勾选会关闭待补发布，仍跳过已建 A', await worker.eval(`!__calls.some(m=>m.body && m.body.status==='ACTIVE' && m.path.indexOf('act_')!==0)
    && __calls.filter(m=>m.path==='act_123/campaigns' && m.body).map(m=>m.body.name).join()==='B'`, contextId));
  check('取消待补发布后正常完成存档', (await archive(p)).finished === true && !(await archive(p)).entries.some(e=>e.publishPending));

  await p.eval(`chrome.storage.local.set({'m06.rebuild':${JSON.stringify({ ...pending, actId: 'act_999' })}})`);
  await worker.eval('__calls = []', contextId);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '跨户计划完成');
  check('不同 actId 不沿用相同 hash 的 done', await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').map(m=>m.body.name).join()==='A,B'`, contextId));
  check('不同账户走新建确认', await p.eval(`__confirms.length===1 && !__confirms[0].includes('继续剩下的')`));

  await worker.eval('__calls = []; __failCampaignA = true', contextId);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '系列失败');
  check('创建系列失败不阻断后续系列，失败保留未完成', (await archive(p)).done.join() === 'B' && !(await archive(p)).finished);
  check('创建失败原因持久化', (await archive(p)).stats.bad.some(s=>s.includes('A') && s.includes('fixture campaign failure')));
  await worker.eval('__calls = []; __failCampaignA = false', contextId);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '重试失败系列');
  check('重试只补失败系列，累计统计不重复', (await archive(p)).finished && (await archive(p)).stats.ads === 2
    && (await archive(p)).stats.bad.length === 0
    && await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').map(m=>m.body.name).join()==='A'`, contextId));

  await worker.eval('__calls = []; __fatalAds = true', contextId);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '支付子码停止');
  check('1359188 中途停止后续系列并保存已创建系列及失败', (await archive(p)).done.length === 0 && !(await archive(p)).finished
    && (await archive(p)).entries.some(e=>e.result?.campaign?.id === 'c-A')
    && (await archive(p)).stats.bad.some(s=>s.includes('1359188'))
    && await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').map(m=>m.body.name).join()==='A'`, contextId));
  await worker.eval('__fatalAds = false', contextId);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '支付恢复后续建');
  check('支付恢复补失败广告及剩余系列，清除已解决失败', (await archive(p)).finished && (await archive(p)).stats.bad.length === 0
    && await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').map(m=>m.body.name).join()==='A,B'`, contextId));

  await worker.eval('__calls = []; __noPayment = true', contextId);
  const beforeBilling = await archive(p);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '支付闸门');
  check('缺支付方式时停止，零创建/发布请求', await worker.eval(`!__calls.some(m=>m.method==='POST')`, contextId)
    && await p.eval(`document.getElementById('rbStat').textContent.includes('账户缺支付方式')`));
  check('支付预检拦截不覆盖旧存档', JSON.stringify(await archive(p)) === JSON.stringify(beforeBilling));
  await worker.eval('__calls = []; __noPayment = false', contextId);
  await worker.eval(`globalThis.__realSend = FBKit.sendBg; FBKit.sendBg = async (m) => { if (m.type === 'rebuildBegin') throw new Error('fixture storage full'); return __realSend(m); }`, contextId);
  await click(p); await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '存储失败');
  await worker.eval(`FBKit.sendBg = __realSend`, contextId);
  check('存档写失败时停止且恢复按钮，零创建请求', await worker.eval(`!__calls.some(m=>m.method==='POST')`, contextId)
    && await p.eval(`document.getElementById('rbStat').textContent.includes('fixture storage full')`));
  // 一个系列内暂停在首条广告的响应阶段，第二条尚未提交；续建复用已有节点。
  const partialCsv = csv + 'A,,S,A-ad-2,English (US),title2,body2,https://example.test/,v:1234567,o:100001\n';
  await importFixture(p, partialCsv);
  await worker.eval('__calls = []; __hold = true; globalThis.__release = null', contextId);
  await click(p); await until(() => worker.eval('typeof __release === "function"', contextId), '系列内第一广告');
  await p.eval(`document.getElementById('rbStop').click()`);
  await until(async () => (await archive(p))?.stop, '持久化停止');
  await worker.eval('__hold = false; __release()', contextId);
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '系列内停止');
  check('系列内部分停止未记done，保留已创建广告及创意ID', (await archive(p)).done.length === 0
    && (await archive(p)).entries[0].result.ads.filter(a=>a.ok).length === 1
    && await worker.eval(`__calls.filter(m=>m.method==='POST' && m.path==='act_123/ads').length === 1`, contextId));
  await worker.eval('__calls = []', contextId);
  await click(p); await until(async () => (await archive(p))?.finished, '系列内补建完成');
  check('部分续建只补第二广告和B，A系列/广告组/首广告均不重复', await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').map(m=>m.body.name).join() === 'B'
    && __calls.filter(m=>m.method==='POST' && m.path==='act_123/ads').map(m=>m.body.name).join() === 'A-ad-2,B-ad'`, contextId));
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '补建UI完成');

  await importFixture(p);
  await worker.eval('__calls = []; __hold = true; globalThis.__release = null', contextId);
  await click(p); await until(() => worker.eval('typeof __release === "function"', contextId), '关窗前在途广告');
  await browser.send('Target.closeTarget', { targetId: p.targetId });
  p = await popup(); await click(p); await sleep(250);
  check('关窗后在途重开续建保持单飞，没有重复系列/广告请求', await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').length === 1
    && __calls.filter(m=>m.method==='POST' && m.path==='act_123/ads').length === 1`, contextId));
  await worker.eval('__hold = false; __release()', contextId);
  await until(async () => (await archive(p))?.finished, '在途关窗续建完成');
  check('在途关窗重开累计2系列2广告，没有重复节点', (await archive(p)).stats.ads === 2
    && await worker.eval(`__calls.filter(m=>m.path==='act_123/campaigns').length === 2 && __calls.filter(m=>m.method==='POST' && m.path==='act_123/ads').length === 2`, contextId));
  await until(() => p.eval(`!document.getElementById('rebuildBtn').disabled`), '在途关窗UI完成');
  check('无未捕获页面异常', pages.every(pg => !pg.events.some(e=>e.method==='Runtime.exceptionThrown')));
  console.log(`\n${passed}/${passed} 项通过`);
}
try { await main(); } catch (e) { console.error('✗ ' + e.stack); process.exitCode = 1; }
finally {
  if (browser) await browser.send('Browser.close').catch(() => {});
  pages.forEach(p => p.ws.close()); browser?.ws.close(); child?.kill();
  // profile 是本脚本 mkdtemp 创建的目录；浏览器退出后再清理。
  if (child && child.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(2000)]);
  if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
