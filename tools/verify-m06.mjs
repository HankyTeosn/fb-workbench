/* 06 上户与巡检 · 实机验证

   跑法：node tools/verify-m06.mjs

   本机没有 FB 登录态，所以这里验的是「没令牌/没标签页时也不崩，且把原因说清楚」，
   以及导出表的解析与界面切换。真机接口要在装了扩展、打开 Ads Manager 的浏览器里点。 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(EXT, 'docs', 'screenshots');

function extensionId(dir) {
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const hex = createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome for Testing', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

const CHROME = findChromium();
if (!CHROME) { console.error('✗ 找不到 Chromium'); process.exit(1); }

let failures = 0;
let assertions = 0;
const record = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
        const hs = this.handlers.get(msg.method);
        if (hs) hs.forEach((h) => { try { h(msg.params); } catch {} });
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上：' + url)), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }
      }, 15000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  errors() {
    return this.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  }
}

const EXT_ID = extensionId(EXT);
const children = [];

async function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-m06-'));
  const port = 9950 + Math.floor(Math.random() * 40);
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    `--load-extension=${EXT}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let version = null;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) { version = await r.json(); break; }
    } catch {}
    await sleep(200);
  }
  if (!version) throw new Error('CDP 没起来');
  return { browser: await CDP.connect(version.webSocketDebuggerUrl), port, profile };
}

async function openPage(session, url) {
  const t = await session.browser.send('Target.createTarget', { url });
  let target;
  for (let i = 0; i < 80; i++) {
    const list = await (await fetch(`http://127.0.0.1:${session.port}/json/list`)).json();
    target = list.find((x) => x.id === t.targetId);
    if (target && target.webSocketDebuggerUrl) break;
    await sleep(100);
  }
  if (!target) throw new Error('页面没打开：' + url);
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(700);
  return cdp;
}

/* 一份本插件格式的导出夹具：两账户、三条广告 */
const CSV = '\ufeffAd ID,Ad Name,Account ID,Campaign ID,Ad Set ID,Status,Effective Status\r\n'
  + '120210000000001,广告 A,act_111111111111,120210000000900,120210000000800,ACTIVE,DISAPPROVED\r\n'
  + '120210000000002,"广告 B, 带逗号",act_111111111111,120210000000900,120210000000800,ACTIVE,WITH_ISSUES\r\n'
  + '120210000000003,广告 C,act_222222222222,120210000000901,120210000000801,PAUSED,DISAPPROVED\r\n';

async function main() {
  const session = await startBrowser();
  const page = await openPage(session, `chrome-extension://${EXT_ID}/06/popup.html`);
  await sleep(1200);

  const title = await page.evaluate(`document.querySelector('h1').textContent`);
  record('06 页面能打开', String(title).startsWith('上户与巡检'), title);
  record('页头显示版本号（重载没重载一眼看得出）', /^上户与巡检 v\d+\.\d+\.\d+$/.test(String(title).trim()), title);

  const tabs = await page.evaluate(`Array.from(document.querySelectorAll('.seg-i')).map(b => b.textContent.trim()).join('|')`);
  record('两个页签都在', tabs === '被拒巡检|导入上户', tabs);

  /* 没有 Ads Manager 标签页时，扫描应该给出人话提示而不是抛异常 */
  await page.evaluate(`document.getElementById('scanBtn').click()`);
  await sleep(900);
  const hint = await page.evaluate(`document.getElementById('scanHint').textContent`);
  record('无标签页时给出可执行提示', /Ads Manager|刷新|没有存活户/.test(hint), hint);

  const who = await page.evaluate(`document.getElementById('whoami').textContent`);
  record('顶部状态说明连没连上', /未连上|已登录|已连上|读取/.test(who), who);

  /* 切到导入页并塞一份导出表 */
  await page.evaluate(`document.querySelector('[data-tab="import"]').click()`);
  await sleep(200);
  const importVisible = await page.evaluate(`!document.getElementById('paneImport').classList.contains('hidden')`);
  record('切到导入页后面板显示', importVisible);

  /* 删除进度：元素齐全、初始不占位 */
  const prog = await page.evaluate(`(() => {
    const g = (s) => document.querySelector(s);
    return JSON.stringify({
      hasBar: !!g('#progFill'),
      hidden: g('#prog') ? g('#prog').classList.contains('hidden') : false,
      hasRetry: !!g('#retryBtn'),
      failHidden: g('#failBox') ? g('#failBox').classList.contains('hidden') : false,
    });
  })()`);
  const pj = JSON.parse(prog);
  record('删除进度条元素在', pj.hasBar && pj.hidden);
  record('失败区默认收起、带重试按钮', pj.failHidden && pj.hasRetry);

  const csvPath = path.join(os.tmpdir(), 'm06-fixture-' + Date.now() + '.csv');
  fs.writeFileSync(csvPath, CSV, 'utf8');
  const doc = await page.send('DOM.getDocument', { depth: -1 });
  const q = await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' });
  await page.send('DOM.setFileInputFiles', { files: [csvPath], nodeId: q.nodeId });
  await sleep(900);

  const cnt = await page.evaluate(`document.getElementById('cntPill').textContent`);
  /* 2.7.x 起 cntPill 的文案是「N 条待重建」（popup.js 里那句），老断言还在按
     「N 条广告」比，三条全红——不是产品坏了，是断言没跟上改文案（2026-11-27）。 */
  record('认出三条广告', cnt === '3 条待重建', cnt);
  const src = await page.evaluate(`document.getElementById('srcPill').textContent`);
  record('源户取出现次数最多的那个', /111111111111/.test(src), src);
  const fh = await page.evaluate(`document.getElementById('fileHint').textContent`);
  record('文件提示写清条数', /广告 3(\D|$)/.test(fh), fh);

  /* xlsx：用引擎自己的 buildXlsx 造一份真的 xlsx，再让页面读 */
  const engineNs = path.join(EXT, '01', 'lib', 'engine');
  new Function(fs.readFileSync(path.join(engineNs, '00-ns.js'), 'utf8'))();
  new Function(fs.readFileSync(path.join(engineNs, '40-xlsx.js'), 'utf8'))();
  const xlsxBytes = globalThis.FBAdCleaner.buildXlsx(
    ['Ad ID', 'Ad Name', 'Account ID', 'Status'],
    [['120210000000011', '广告 X1', 'act_333333333333', 'ACTIVE'],
      ['120210000000012', '广告 X2', 'act_333333333333', 'PAUSED']]
  );
  const xlsxPath = path.join(os.tmpdir(), 'm06-fixture-' + Date.now() + '.xlsx');
  fs.writeFileSync(xlsxPath, Buffer.from(xlsxBytes));
  await page.send('DOM.setFileInputFiles', { files: [xlsxPath], nodeId: q.nodeId });
  await sleep(1200);
  const cntX = await page.evaluate(`document.getElementById('cntPill').textContent`);
  const srcX = await page.evaluate(`document.getElementById('srcPill').textContent`);
  record('xlsx 也能导入（认出两条）', cntX === '2 条待重建', cntX);
  record('xlsx 里认出源户', /333333333333/.test(srcX), srcX);

  /* 中文表头的 FB 导出表：「广告 ID（Ad ID）」「广告名称」「广告账户编号」 */
  const xlsxCn = globalThis.FBAdCleaner.buildXlsx(
    ['广告 ID（Ad ID）', '广告名称', '广告账户 ID', '投放状态'],
    [['120210000000021', '中文头 A', 'act_444444444444', 'ACTIVE']]
  );
  const cnPath = path.join(os.tmpdir(), 'm06-fixture-cn-' + Date.now() + '.xlsx');
  fs.writeFileSync(cnPath, Buffer.from(xlsxCn));
  await page.send('DOM.setFileInputFiles', { files: [cnPath], nodeId: q.nodeId });
  await sleep(1200);
  const cntCn = await page.evaluate(`document.getElementById('cntPill').textContent`);
  const srcCn = await page.evaluate(`document.getElementById('srcPill').textContent`);
  record('中文表头也认（广告 ID（Ad ID））', cntCn === '1 条待重建', cntCn);
  record('中文表头下源户仍能认出', /444444444444/.test(srcCn), srcCn);

  /* ID 整列为空（只能当模板的表）：要说清楚为什么不能导，而不是干巴巴「格式不对」 */
  const xlsxNoId = globalThis.FBAdCleaner.buildXlsx(
    ['Campaign ID', 'Campaign Name', 'Ad ID', 'Ad Name', 'Video ID', 'Default Language', 'Body', 'Link Object ID'],
    [['', '39V-17016117', '', '新销量广告', '', 'Vietnamese', 'Accept advice.', 'o:190000000000006']]
  );
  const noIdPath = path.join(os.tmpdir(), 'm06-fixture-noid-' + Date.now() + '.xlsx');
  fs.writeFileSync(noIdPath, Buffer.from(xlsxNoId));
  await page.send('DOM.setFileInputFiles', { files: [noIdPath], nodeId: q.nodeId });
  await sleep(1200);
  const noIdHint = await page.evaluate(`document.getElementById('fileHint').textContent`);
  const planShown = await page.evaluate(`!document.getElementById('rebuildCard').classList.contains('hidden')`);
  record('去标识符的表转成「按表重建」', /按表重建/.test(noIdHint) && planShown, noIdHint + ' | 卡片=' + planShown);
  const planText = await page.evaluate(`document.getElementById('planHint').textContent`);
  record('重建计划给出系列/广告数', /系列 1/.test(planText) && /广告 1/.test(planText), planText);
  const pageIdVal = await page.evaluate(`document.getElementById('pageId').value`);
  record('主页 ID 自动从表里带出来', pageIdVal === '190000000000006', pageIdVal);

  /* 目标户改成跟随当前页：胶囊在位、手选下拉退居幕后 */
  const pillTxt = await page.evaluate("document.getElementById('targetPill').textContent");
  /* 这一格有三种合法取值，对应三种真实处境：
       act_xxx   → 页签（或 OAuth 令牌）读到了当前户
       没有页签   → 走过一次同步，但没读到户（syncCurrentAct 的 else 分支）
       未识别     → 还没走过同步（HTML 里的初始占位）
     本机没 FB 登录态，也没有令牌，refresh 在读到 me 之前就断了，所以这里就是「未识别」。
     不能断言它一定是 act_（离屏执行体 + OAuth 长期令牌时根本不开页签），
     也不能只认「没有页签」（那要求 refresh 走到 syncCurrentAct，本环境走不到）。
     真正要守的是：它得是这三个之一，说明渲染没被写坏成别的字符串。 */
  record('目标账户显示为跟随当前页',
    /^(act_\d+|没有页签|未识别)$/.test(String(pillTxt || '').trim()),
    pillTxt);
  const selHidden = await page.evaluate("document.getElementById('targetSel').classList.contains('hidden')");
  record('手选下拉已隐藏', selHidden === true, String(selHidden));

  /* 重建进度条在位，没户时点重建拦得住 */
  const barOk = await page.evaluate("!!document.getElementById('rbFill') && !!document.getElementById('rbStat')");
  record('重建进度条与状态行在位', barOk === true, String(barOk));
  const rebuildControls = await page.evaluate(`(() => {
    const conc = document.getElementById('rbConc');
    const live = document.getElementById('rbLive');
    const stop = document.getElementById('rbStop');
    return { conc: conc?.tagName === 'SELECT' && conc.value === '6'
      && Array.from(conc.options).map(o => o.value).join(',') === '1,2,3,4,5,6',
      live: live?.type === 'checkbox' && live.checked,
      stop: stop?.tagName === 'BUTTON' && stop.disabled,
      active: document.getElementById('rbActive')?.checked === false };
  })()`);
  record('系列并发可选 1–6，默认 6', rebuildControls.conc);
  record('广告组和广告默认建好就开启', rebuildControls.live);
  record('停止按钮存在且初始禁用', rebuildControls.stop);
  record('建完开启系列默认不勾选', rebuildControls.active);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 700, deviceScaleFactor: 1, mobile: false });
  const rebuildLayout = await page.evaluate(`(() => {
    const card = document.getElementById('rebuildCard');
    const start = document.getElementById('rebuildBtn').getBoundingClientRect();
    const stop = document.getElementById('rbStop')?.getBoundingClientRect();
    return { fits: card.scrollWidth <= card.clientWidth && document.body.scrollWidth <= 400,
      sameRow: !!stop && Math.abs(start.top - stop.top) < 1 && stop.left >= start.right };
  })()`);
  record('重建控件适配 400px 布局', rebuildLayout.fits);
  record('停止按钮在重建按钮同一行右侧', rebuildLayout.sameRow);
  await page.evaluate("document.getElementById('rebuildBtn').click()");
  await sleep(400);
  const rbStat = await page.evaluate("document.getElementById('rbStat').textContent");
  record('没当前户时重建会拦住', /未开始/.test(rbStat), rbStat);

  /* 广告主公示下拉 + 多广告主开关都在 */
  const advOk = await page.evaluate(
    "!!document.getElementById('beneficiary') && !!document.getElementById('payer') && !!document.getElementById('advSel')"
    + " && !!document.getElementById('advRefresh') && !!document.getElementById('advHint')"
  );
  record('广告主与付款方独立输入框 + 候选下拉在位', advOk === true, String(advOk));
  const advSelTag = await page.evaluate(
    "document.getElementById('advSel').tagName + ':' + document.getElementById('advSel').options.length"
  );
  record('广告主是下拉框且有占位项', /^SELECT:[1-9]/.test(advSelTag), String(advSelTag));
  const multiOk = await page.evaluate("!!document.getElementById('multiAdv')");
  record('广告层多广告主开关在位', multiOk === true, String(multiOk));
  await page.evaluate("document.getElementById('advRefresh').click()");
  await sleep(500);
  const advHint = await page.evaluate("document.getElementById('advHint').textContent");
  record('没户时刷新候选给可执行提示', /act=|先打开一个|Ads Manager/.test(advHint), advHint);

  if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shotPath = path.join(SHOT_DIR, '20261104-m06-import.png');
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  record('截图落盘', fs.existsSync(shotPath), shotPath);

  /* 巡检页也截一张：空态 + 按钮条件 */
  await page.evaluate(`document.querySelector('[data-tab="scan"]').click()`);
  await sleep(300);
  const shot2 = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(SHOT_DIR, '20261104-m06-scan.png'), Buffer.from(shot2.data, 'base64'));

  /* 弹窗外壳：380 宽下 6 个标签必须都在一行且不被裁 */
  const shell = await openPage(session, `chrome-extension://${EXT_ID}/ui/shell.html`);
  await shell.send('Emulation.setDeviceMetricsOverride', { width: 380, height: 620, deviceScaleFactor: 1, mobile: false });
  await sleep(900);
  const tabGeom = await shell.evaluate(`(() => {
    const bar = document.querySelector('.module-tabs');
    const box = bar.getBoundingClientRect();
    const items = Array.from(bar.querySelectorAll('button')).map(b => {
      const r = b.getBoundingClientRect();
      return { t: b.textContent.trim(), top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right) };
    });
    return { barH: Math.round(box.height), left: Math.round(box.left), right: Math.round(box.right), items };
  })()`);
  const rows = new Set(tabGeom.items.map((i) => i.top));
  /* 数量跟 ui/shell.html 走：下载三页合并后从 8 个变 6 个。
     写死数字是有意的——以后再加模块，这条会提醒你回来看 380px 宽还排不排得下。 */
  record('6 个标签都在一行', tabGeom.items.length === 6 && rows.size === 1,
    tabGeom.items.map((i) => i.t + '@' + i.top).join(','));
  record('没有标签被挤出可视区', tabGeom.items.every((i) => i.right <= tabGeom.right + 1 && i.left >= tabGeom.left - 1),
    JSON.stringify(tabGeom));
  const shotTabs = await shell.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOT_DIR, '20261104-m06-tabs.png'), Buffer.from(shotTabs.data, 'base64'));

  const errs = page.errors();
  record('页面没有未捕获异常', errs.length === 0, errs[0] || '');

  console.log(failures === 0 ? `\n✅ ${assertions}/${assertions} 全部通过` : `\n✗ ${failures}/${assertions} 项失败`);
  for (const c of children) { try { c.kill(); } catch {} }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  for (const c of children) { try { c.kill(); } catch {} }
  process.exit(1);
});
