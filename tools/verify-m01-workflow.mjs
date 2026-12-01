/** m01 行为回归：真实共享控件 + 隔离扩展页面，不访问业务账户。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const uiSource = fs.readFileSync(path.join(ROOT, 'shared/js/ui.js'), 'utf8');
let failed = 0;
async function test(name, run) {
  try { await run(); console.log('✓ ' + name); }
  catch (e) { failed++; console.error('✗ ' + name + ': ' + e.message); }
}
function sharedFixture(extra) {
  const resize = new Set(), observers = new Set(), changes = new Set(), revoked = [];
  const node = () => ({ style: {}, dataset: {}, clientHeight: 400, scrollTop: 0,
    appendChild() {}, addEventListener() {}, removeEventListener() {}, click() {}, remove() {} });
  const window = { FBKit: { h: node }, addEventListener: (t, fn) => resize.add(fn),
    removeEventListener: (t, fn) => resize.delete(fn), requestAnimationFrame: () => 1,
    cancelAnimationFrame() {}, ResizeObserver: class {
      constructor() { observers.add(this); } observe() {} disconnect() { observers.delete(this); }
    } };
  const chrome = { runtime: {}, downloads: {
    onChanged: { addListener: (fn) => changes.add(fn), removeListener: (fn) => changes.delete(fn) },
    search: (q, cb) => cb([{ id: q.id, state: 'in_progress' }]),
    download: (opts, cb) => cb(7)
  } };
  const body = node();
  window.chrome = chrome;
  const context = { window, chrome, document: { body, createDocumentFragment: node },
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: (url) => revoked.push(url) },
    setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return timer; }, clearTimeout };
  if (extra) { Object.assign(context, extra); Object.assign(window, extra); }
  vm.runInNewContext(uiSource, context);
  return { UI: window.FBKit, chrome, changes, resize, observers, revoked, node, body };
}

await test('换列十次仍只有一个 resize 和 observer，destroy 全部释放', () => {
  const f = sharedFixture(), table = new f.UI.VirtualTable(f.node(), { columns: [] });
  for (let i = 0; i < 10; i++) table.updateColumns([{ key: 'x', label: 'X' }]);
  assert.equal(f.resize.size, 1); assert.equal(f.observers.size, 1);
  table.destroy(); assert.equal(f.resize.size, 0); assert.equal(f.observers.size, 0);
});
await test('下载被拒时改走页面通道，如实标注 via:anchor 且不记 confirmed', async () => {
  const f = sharedFixture();
  f.chrome.downloads.download = (opts, cb) => {
    f.chrome.runtime.lastError = { message: 'USER_CANCELED' }; cb(); delete f.chrome.runtime.lastError;
  };
  const pending = f.UI.downloadBlob('test.csv', {});
  assert.equal(typeof pending?.then, 'function', 'downloadBlob 必须返回 Promise');
  const result = await pending;
  assert.equal(result.ok, true, '一条通道被拦不等于文件存不下来');
  assert.equal(result.via, 'anchor');
  assert.equal(result.confirmed, false, '页面通道确认不了落盘');
  assert.match(result.note, /USER_CANCELED/);
  assert.equal(f.changes.size, 0, '换通道后必须摘掉 downloads 监听');
});
await test('两条通道都失败才报失败', async () => {
  const f = sharedFixture();
  f.chrome.downloads.download = (opts, cb) => {
    f.chrome.runtime.lastError = { message: 'USER_CANCELED' }; cb(); delete f.chrome.runtime.lastError;
  };
  f.body.appendChild = () => { throw new Error('blocked by client'); };
  const result = await f.UI.downloadBlob('test.csv', {});
  assert.equal(result.ok, false);
  assert.match(result.error, /USER_CANCELED/);
  assert.match(result.error, /blocked by client/);
});
await test('页面两条通道都被拦时交给后台用 data URL 下载', async () => {
  let sent = null;
  const f = sharedFixture({
    FileReader: class {
      readAsDataURL() { setTimeout(() => { this.result = 'data:application/vnd.ms-excel;base64,QUJD'; this.onload(); }, 0); }
    }
  });
  f.UI.sendBg = (msg) => { sent = msg; return Promise.resolve({ ok: true, id: 42 }); };
  f.chrome.downloads.download = (opts, cb) => {
    f.chrome.runtime.lastError = { message: 'DOWNLOAD_NOT_ALLOWED' }; cb(); delete f.chrome.runtime.lastError;
  };
  f.body.appendChild = () => { throw new Error('blocked by client'); };
  const result = await f.UI.downloadBlob('清理结果.xlsx', {});
  assert.equal(result.ok, true);
  assert.equal(result.via, 'backend');
  assert.equal(result.downloadId, 42);
  assert.match(sent.dataUrl, /^data:/);
  assert.equal(sent.filename, '清理结果.xlsx');
  assert.equal(sent.__t, 'fb.downloadData');
  assert.match(result.note, /DOWNLOAD_NOT_ALLOWED/);
});
await test('连后台都被拦时退到系统「另存为」，用户点了才成功', async () => {
  const f = sharedFixture({
    FileReader: class {
      readAsDataURL() { setTimeout(() => { this.result = 'data:text/csv;base64,QUJD'; this.onload(); }, 0); }
    },
    showSaveFilePicker: () => Promise.resolve({
      createWritable: () => Promise.resolve({ write: () => Promise.resolve(), close: () => Promise.resolve() })
    })
  });
  f.UI.sendBg = () => Promise.resolve({ ok: false, error: '后台也被拦' });
  f.chrome.downloads.download = (opts, cb) => {
    f.chrome.runtime.lastError = { message: 'DOWNLOAD_NOT_ALLOWED' }; cb(); delete f.chrome.runtime.lastError;
  };
  f.body.appendChild = () => { throw new Error('blocked by client'); };
  const result = await f.UI.downloadBlob('清理结果.csv', {});
  assert.equal(result.ok, true);
  assert.equal(result.via, 'picker');
  assert.match(result.note, /后台也被拦/);
});
await test('下载只有 complete 才成功，中断改走页面通道，查询覆盖完成事件竞态', async () => {
  const f = sharedFixture(); let settled = false;
  const pending = f.UI.downloadBlob('test.csv', {});
  assert.equal(typeof pending?.then, 'function');
  pending.then(() => { settled = true; }); await Promise.resolve();
  assert.equal(settled, false, '接受 downloadId 不等于完成');
  for (const onChanged of [...f.changes]) onChanged({ id: 7, state: { current: 'complete' } });
  assert.equal((await pending).confirmed, true); assert.equal(f.changes.size, 0);
  const interrupted = f.UI.downloadBlob('test.csv', {});
  for (const onChanged of [...f.changes]) onChanged({ id: 7, state: { current: 'interrupted' }, error: { current: 'FILE_FAILED' } });
  const ir = await interrupted;
  assert.equal(ir.ok, true);
  assert.equal(ir.via, 'anchor');
  assert.match(ir.note, /FILE_FAILED/);
  f.chrome.downloads.search = (q, cb) => cb([{ id: 7, state: 'complete' }]);
  assert.equal((await f.UI.downloadBlob('test.csv', {})).confirmed, true);
});

const chromePath = [process.env.CHROME_PATH,
  path.join(process.env.LOCALAPPDATA || '', 'Chromium/Application/chrome.exe')].find((f) => f && fs.existsSync(f));
assert.ok(chromePath, '需要可加载扩展的 Chromium');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-m01-workflow-'));
const mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const id = [...createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const port = 10300 + Math.floor(Math.random() * 300);
const child = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--user-data-dir=${profile}`, `--load-extension=${ROOT}`,
  `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sockets = [];
async function connect(url) {
  const ws = new WebSocket(url); sockets.push(ws);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let next = 0; const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data), p = pending.get(msg.id); if (!p) return;
    pending.delete(msg.id); clearTimeout(p.timer); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
}
try {
  let version;
  for (let i = 0; i < 100; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { await sleep(100); }
  }
  assert.ok(version, 'Chromium CDP 启动');
  const browser = await connect(version.webSocketDebuggerUrl);
  const target = await browser('Target.createTarget', { url: `chrome-extension://${id}/01/workbench.html` });
  let targetInfo;
  for (let i = 0; i < 50; i++) {
    targetInfo = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.id === target.targetId);
    if (targetInfo?.webSocketDebuggerUrl) break; await sleep(100);
  }
  const page = await connect(targetInfo.webSocketDebuggerUrl);
  const evaluate = async (expression) => {
    const result = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  for (let i = 0; i < 100; i++) { if (await evaluate('Boolean(window.FBWorkbench?.state?.treeTable)')) break; await sleep(100); }
  const csv = 'Campaign ID,Campaign Name,Ad Set ID,Ad Set Name,Ad ID,Ad Name,Website URL,Probe\nc1,Campaign,s1,Adset,a1,Ad,https://old.test,unchanged\n';
  await test('隐藏 diff 导入不全表扫描；打开和切换筛选复用同计划差异', async () => {
    await evaluate(`window.diffRebuilds = 0; window.diffTable = FBWorkbench.state.diffTable;
      window.realColumns = diffTable.updateColumns; diffTable.updateColumns = function(c) { diffRebuilds++; return realColumns.call(this,c); };
      FBWorkbench.loadText('first.csv', ${JSON.stringify(csv)});`);
    await sleep(100);
    assert.equal(await evaluate('diffRebuilds'), 0, '隐藏差异表不应重建');
    const result = await evaluate(`(() => {
      const plan = FBWorkbench.state.result; let reads = 0; const probe = plan.headers.indexOf('Probe');
      for (const row of plan.rows) { const value = row[probe]; Object.defineProperty(row, probe, { get() { reads++; return value; } }); }
      document.querySelector('#tabs button[data-tab="diff"]').click(); const first = reads;
      const only = document.querySelector('#onlyChanged'); only.checked = !only.checked; only.dispatchEvent(new Event('change'));
      return { first, second: reads };
    })()`);
    assert.ok(result.first > 0); assert.equal(result.second, result.first, '同计划切换筛选不重复全表扫描');
    await evaluate(`document.querySelector('#tabs button[data-tab="tree"]').click()`);
  });
  await test('快速两次导入 B 先完成后，旧 A 读取不能覆盖 B', async () => {
    await evaluate(`window.RealReader = FileReader; window.FileReader = class {
      readAsArrayBuffer(f) { setTimeout(() => { this.result = new TextEncoder().encode(f.text).buffer; this.onload(); }, f.delay); }
    };
    window.pick = (files) => { const el = document.querySelector('#fileInput'); Object.defineProperty(el, 'files', { configurable: true, value: files }); el.dispatchEvent(new Event('change')); };
    pick([{ name:'slow-A.csv', size:20, text:${JSON.stringify(csv)}, delay:180 }]);
    pick([{ name:'fast-B.csv', size:20, text:${JSON.stringify(csv)}, delay:5 }]);`);
    await sleep(280);
    assert.deepEqual(await evaluate('FBWorkbench.state.files.map(f => f.name)'), ['fast-B.csv']);
    await evaluate('window.FileReader = RealReader');
  });
  await test('同批读取失败保留成功文件，旧 XLSX 解析完成不覆盖新文件', async () => {
    await evaluate(`window.FileReader = class { readAsArrayBuffer(f) { setTimeout(() => {
      if(f.bad) this.onerror(); else { this.result = new TextEncoder().encode(${JSON.stringify(csv)}).buffer; this.onload(); }
    }, 1); } }; pick([{name:'bad.csv',size:1,bad:true},{name:'good.csv',size:20}]);`);
    await sleep(80);
    assert.deepEqual(await evaluate('FBWorkbench.state.files.map(f => f.name)'), ['good.csv']);
    await evaluate(`window.FileReader = RealReader; window.realXlsx = FBAdCleaner.parseXlsx;
      FBAdCleaner.parseXlsx = () => new Promise(r => { window.finishXlsx = r; });
      chrome.runtime.sendMessage; // 不发送消息，仅用已有 loadFile 接口的二进制解析入口
      FBWorkbench.loadText('slow.xlsx', String.fromCharCode(80,75,3,4));
      FBWorkbench.loadText('latest.csv', ${JSON.stringify(csv)});
      finishXlsx({headers:['Campaign Name'],rows:[['obsolete']]});`);
    await sleep(60);
    assert.deepEqual(await evaluate('FBWorkbench.state.files.map(f => f.name)'), ['latest.csv']);
    await evaluate('FBAdCleaner.parseXlsx = realXlsx');
  });
  await test('新文件读取入口即作废旧导出确认，直接解析入口同样作废', async () => {
    await evaluate(`document.querySelector('#btnExport').click();
      window.FileReader = class { readAsArrayBuffer(f) {
        window.finishNewRead = () => { this.result = new TextEncoder().encode(${JSON.stringify(csv)}).buffer; this.onload(); };
      } };
      pick([{name:'new-confirm.csv',size:20}]);`);
    assert.equal(await evaluate('FBWorkbench.state.pendingExport'), null, '读取完成前就必须废弃旧计划');
    assert.equal(await evaluate(`document.querySelector('#modal').classList.contains('hidden')`), true);
    await evaluate('finishNewRead(); window.FileReader = RealReader');
    await sleep(60);
    await evaluate(`document.querySelector('#btnExport').click();
      FBWorkbench.loadText('direct-confirm.csv', ${JSON.stringify(csv)});`);
    assert.equal(await evaluate('FBWorkbench.state.pendingExport'), null, '直接二进制解析入口也必须废弃旧计划');
    assert.equal(await evaluate(`document.querySelector('#modal').classList.contains('hidden')`), true);
  });
  await test('导出拒绝不记成功、不清规则；完成前单飞且不清新编辑规则', async () => {
    await evaluate(`window.realDownload = UI.downloadBlob; window.downloadCalls = 0;
      UI.downloadBlob = () => { downloadCalls++; return new Promise(resolve => window.finishDownload = resolve); };
      FBWorkbench.state.linkPairs = [{from:'https://old.test',to:'https://new.test'}];
      document.querySelector('#outFormat').value='csv';
      document.querySelector('#btnExport').click(); document.querySelector('#modalOk').click();`);
    assert.equal(await evaluate('Boolean(FBWorkbench.state.lastExport)'), false, '完成前不记录 lastExport');
    await evaluate(`document.querySelector('#btnExport').click(); document.querySelector('#modalOk').click(); finishDownload({ok:false,error:'FILE_ACCESS_DENIED'});`);
    await sleep(50);
    assert.equal(await evaluate('downloadCalls'), 1, '重复确认不得再次下载');
    assert.equal(await evaluate('FBWorkbench.state.linkPairs.length'), 1);
    assert.equal(await evaluate('Boolean(FBWorkbench.state.lastExport)'), false);
    assert.equal(await evaluate(`[...document.querySelectorAll('.toast-ok')].some(x=>x.textContent.includes('已保存'))`), false);
    await evaluate(`document.querySelector('#btnExport').click(); document.querySelector('#modalOk').click();
      FBWorkbench.state.linkPairs[0].to='https://edited.test'; finishDownload({ok:true,confirmed:true,downloadId:7});`);
    await sleep(50);
    assert.equal(await evaluate('FBWorkbench.state.linkPairs[0]?.to'), 'https://edited.test', '下载期间编辑的新规则保留');
    await evaluate(`document.querySelector('#btnExport').click(); document.querySelector('#modalOk').click(); finishDownload({ok:true,confirmed:true,downloadId:8});`);
    await sleep(50);
    assert.equal(await evaluate('FBWorkbench.state.linkPairs.length'), 0, '完成后清理已导出的规则');
    await evaluate('UI.downloadBlob = realDownload');
  });
} finally {
  for (const socket of sockets) socket.close();
  child.kill();
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
console.log(failed ? `${failed} 项失败` : 'm01 工作流回归全部通过');
process.exitCode = failed ? 1 : 0;
