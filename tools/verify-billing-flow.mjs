/* 07 批量绑卡 · 端到端实机验证（本地夹具）

   为什么要有这个文件：真站的账单弹窗是自绘下拉，脚本点错一个控件就会
   「列表悬着不关 + 选到隔壁字段」，光看日志看不出来。夹具 `fixture-billing.html`
   是按真站 DOM 抄的：
     · 地区 / 货币是 div[role=combobox]，时区是 div[role=button][aria-haspopup=dialog]
     · 下拉浮层是 role=listbox，选项是没有 role 的叶子节点
     · 时区未过滤时文案是 IANA 名 + 偏移，按中文城市搜索之后才变成中文名
     · 搜索框 placeholder 等于当前选中值
     · 卡表单输入框没有 placeholder，只有 name=firstName/cardNumber/expiration/securityCode
     · 已经设过营业地点的户，开场是「营业地点和货币 … 编辑」摘要页，没有时区
     · 按 Escape 会关掉整个弹窗（所以脚本绝不能拿 Escape 关下拉）
   用真的扩展、真的 content script、真的 popup 跑一遍，验证：
   地区 / 货币 / 时区 各自选中不串行、同偏移不同城市能换对、摘要页不瞎改、能走到保存。

   跑法：node tools/verify-billing-flow.mjs */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(EXT, 'docs', 'screenshots');
const FIXTURE = fs.readFileSync(path.join(EXT, 'tools', 'fixture-billing.html'), 'utf8');
const BILLING_URL = 'https://adsmanager.facebook.com/adsmanager/billing_hub/accounts?asset_id=1&business_id=2';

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
const record = (name, pass, detail = '') => {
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
        if (hs) hs.forEach((h) => { try { h(msg.params); } catch { /* 忽略 */ } });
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
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }
      }, 20000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  errors() {
    return this.events.filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  }
}

const EXT_ID = extensionId(EXT);
const children = [];

async function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-bind-'));
  const port = 9700 + Math.floor(Math.random() * 120);
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    /* 账单页在后台标签时 Chrome 会把 setTimeout 节流到 1s/60s，脚本的等待会被拉长到超时 */
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    /* 页面被放进 bfcache 时 chrome.tabs.sendMessage 的通道会断（报 message channel closed），
       测试里不需要前进后退缓存，直接关掉 */
    '--disable-features=BackForwardCache',
    `--user-data-dir=${profile}`,
    `--load-extension=${EXT}`,
    '--disable-extensions-except=' + EXT,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let version = null;
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) { version = await r.json(); break; }
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  if (!version) throw new Error('CDP 没起来');
  return { browser: await CDP.connect(version.webSocketDebuggerUrl), port, profile };
}

async function openPage(session, url, hook) {
  const t = await session.browser.send('Target.createTarget', { url });
  let target;
  for (let i = 0; i < 100; i++) {
    const list = await (await fetch(`http://127.0.0.1:${session.port}/json/list`)).json();
    target = list.find((x) => x.id === t.targetId);
    if (target && target.webSocketDebuggerUrl) break;
    await sleep(100);
  }
  if (!target) throw new Error('页面没打开：' + url);
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  if (hook) await hook(cdp);
  await sleep(600);
  return cdp;
}

/* 请求发出之前用本地夹具响应，不访问 Facebook。 */
async function serveFixture(cdp) {
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'http*://*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', async (p) => {
    try {
      if (!p.request.url.startsWith(BILLING_URL.split('?')[0])) {
        await cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' });
        return;
      }
      await cdp.send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(FIXTURE, 'utf8').toString('base64'),
      });
    } catch { /* 页面已关 */ }
  });
}

/* 「✓ 完成」那一行是先写日志、再进 finally 清卡开按钮的，
   只等日志会读到还没清空的输入框，所以这里等按钮恢复可用 */
async function waitIdle(pop) {
  for (let i = 0; i < 60; i++) {
    const busy = await pop.evaluate(`document.getElementById('bindOneBtn').disabled`);
    if (!busy) return true;
    await sleep(200);
  }
  return false;
}

/* 跑一次「只绑第一个」：填卡 → 填户 → 选时区 → 点按钮 → 等日志收尾 */
async function bindOnce(pop, { card = '卡号: 5273750000000009 有效期: 12/28 CVV: 096', acc, tz }) {
  await waitIdle(pop);
  const before = await pop.evaluate(`document.getElementById('bindLog').innerText.length`);
  await pop.evaluate(`(() => {
    const cards = document.getElementById('cards');
    cards.value = ${JSON.stringify(card)};
    cards.dispatchEvent(new Event('input', { bubbles: true }));
    const accs = document.getElementById('accs');
    accs.value = ${JSON.stringify(acc)};
    accs.dispatchEvent(new Event('input', { bubbles: true }));
    const t = document.getElementById('cardTz');
    t.value = ${JSON.stringify(tz)};
    t.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await pop.evaluate(`document.getElementById('bindOneBtn').click()`);
  let log = '';
  for (let i = 0; i < 90; i++) {
    await sleep(500);
    const full = await pop.evaluate(`document.getElementById('bindLog').innerText`);
    log = full.slice(before);
    if (/(✓|✗)\s/.test(log) || /完成 \d+\/\d+/.test(log)) break;
  }
  await waitIdle(pop);
  return log;
}

async function main() {
  const session = await startBrowser();

  /* 1) 账单页（夹具替身） */
  const bill = await openPage(session, 'about:blank', serveFixture);
  await bill.send('Page.navigate', { url: BILLING_URL });
  await sleep(2000);
  /* 原断言守护夹具是否完整加载，固定行数抓不到「漏一户又多一户」。
     独立列出准确身份集合，既不放宽为 >=5，也不从夹具数据自证正确。 */
  const unboundIds = ['190000000000084', '1900000000000072', '2211483109747585', '1900000000000093',
    '7788990011223344', '3272782166246192'];
  const expectedIds = [...unboundIds, '3344556677889900', '4455667788990011'];
  const rowsOk = await bill.evaluate(`Array.from(document.querySelectorAll('tbody tr')).map(r => r.getAttribute('data-id')).sort()`);
  record('账单页夹具加载：账户身份完整、无重复无多余', JSON.stringify(rowsOk) === JSON.stringify([...expectedIds].sort()), JSON.stringify(rowsOk));
  const hasTzButton = await bill.evaluate(`!!document.querySelector('#cTz[role="button"]:not([aria-haspopup]):not([aria-label])')`);
  record('时区夹具没有 aria-haspopup 和 aria-label，靠「设置时区」标题定位', hasTzButton === true, String(hasTzButton));

  /* 2) 扩展弹窗 */
  const decoy = await openPage(session, 'about:blank', serveFixture);
  await decoy.send('Page.navigate', { url: BILLING_URL.replace('asset_id=1&', 'asset_id=99&') });
  const pop = await openPage(session, `chrome-extension://${EXT_ID}/07/popup.html`);
  await bill.send('Page.bringToFront');
  await sleep(900);
  const readAccounts = () => pop.evaluate(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(t => /billing_hub/.test(t.url || ''));
    const r = await chrome.tabs.sendMessage(tab.id, { __m: 'm06b', type: 'listAccounts' });
    if (!r.ok) throw new Error(r.error);
    return r.result.accounts;
  })()`);
  const initial = await readAccounts();
  const expectedStates = Object.fromEntries(expectedIds.map((id) => [id,
    id === '3344556677889900' ? 'bound' : id === '4455667788990011' ? 'unknown' : 'unbound']));
  record('真实 content script：每户三态准确且没有漏户', initial.length === expectedIds.length
    && initial.every(r => r.method === expectedStates[r.id]) && new Set(initial.map(r => r.id)).size === expectedIds.length, JSON.stringify(initial.map(r => [r.id, r.method])));
  async function pick(only) {
    await pop.evaluate(`(() => {
      document.getElementById('pickUnboundOnly').checked = ${only};
      document.getElementById('accs').value = '旧名单 999999999999999';
      document.getElementById('cardHint').textContent = '等待读取';
      document.getElementById('pickFromPage').click();
    })()`);
    for (let i = 0; i < 50; i++) {
      const result = await pop.evaluate(`({ text: document.getElementById('accs').value, hint: document.getElementById('cardHint').textContent })`);
      if (result.hint !== '等待读取') return result;
      await sleep(100);
    }
    throw new Error('读户 UI 未结束');
  }
  const picked = await pick(true);
  record('默认读户只含六个明确未绑卡账户', JSON.stringify(picked.text.split('\n').sort()) === JSON.stringify([...unboundIds].sort()), picked.text);
  record('未知户单独提示、不混进未绑名单', /未知 1/.test(picked.hint) && /未知未读入/.test(picked.hint), picked.hint);
  const allPicked = await pick(false);
  record('关闭开关读入全部八户', JSON.stringify(allPicked.text.split('\n').sort()) === JSON.stringify([...expectedIds].sort()), allPicked.hint);
  for (const [mode, expected] of [['empty', 'unbound'], ['bound', 'bound'], ['loading', 'unknown']]) {
    await bill.evaluate(`showDetails('4455667788990011', ${JSON.stringify(mode)})`);
    const accounts = await readAccounts();
    record('真实详情 DOM 三态：' + mode, accounts.length === 1 && accounts[0].id === '4455667788990011' && accounts[0].method === expected, JSON.stringify(accounts));
    const selected = await pick(true);
    record('详情读户及零结果清空旧名单：' + mode, selected.text === (expected === 'unbound' ? '4455667788990011' : ''), selected.text);
  }
  await bill.evaluate('showAccountList()');
  record('读户操作没有保存卡或打开添加弹窗', await bill.evaluate(`!(window.__billingSaved || []).length && !document.getElementById('mask').classList.contains('on')`), '');
  if (process.env.BILL_DEBUG) {
    const pingR = await pop.evaluate(`(async () => {
      const ts = await chrome.tabs.query({});
      const t = ts.find((x) => /billing_hub/.test(x.url || ''));
      if (!t) return 'no-tab';
      try { return JSON.stringify(await chrome.tabs.sendMessage(t.id, { __m: 'm06b', type: 'ping' })); }
      catch (e) { return 'ERR ' + e.message; }
    })()`);
    console.log('ping:', pingR);
  }

  await bill.evaluate(`document.querySelector('[data-id="190000000000084"] .tag').textContent = '已停用'`);
  const stopped = await readAccounts();
  record('从实际状态列识别已停用', stopped.find(a => a.id === '190000000000084')?.disabled === true, '');
  const stoppedLog = await bindOnce(pop, { acc: '编号：190000000000084', tz: 'Asia/Karachi' });
  record('停用户没有打开支付弹窗或提交', /账户已停用/.test(stoppedLog) && await bill.evaluate(`!(window.__billingSaved || []).length && !document.getElementById('mask').classList.contains('on')`), stoppedLog);
  await bill.evaluate(`document.querySelector('[data-id="190000000000084"] .tag').textContent = '使用中'`);

  /* ---------- 第一轮：向导开场，时区选 +5 卡拉奇 ---------- */
  await bill.evaluate(`sessionStorage.setItem('__billTraceOn','1'); sessionStorage.setItem('__billTrace','')`);
  const log1 = await bindOnce(pop, { acc: '编号：190000000000084', tz: 'Asia/Karachi' });
  if (process.env.BILL_DEBUG) {
    console.log('---- 第一轮日志 ----\n' + log1 + '\n----');
    console.log('页面轨迹:', await bill.evaluate(`sessionStorage.getItem('__billTrace') || '(空)'`));
    console.log('页面 URL:', await bill.evaluate('location.href'));
  }
  const saved1 = JSON.parse(await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`));
  const s1 = saved1.find((x) => x.act === '190000000000084');
  record('有两个账单标签时，只对当前账单标签提交', !!s1 && await decoy.evaluate('!(window.__billingSaved || []).length'), '');
  record('第一轮：走完向导并保存成功', !!s1, saved1.length + ' 条保存记录');
  if (s1) {
    record('第一轮：地区选成 中国香港', /中国香港/.test(s1.region), s1.region);
    record('第一轮：货币选成 美元', /美元/.test(s1.currency), s1.currency);
    record('第一轮：时区选成 亚洲卡拉奇(GMT+05:00)', /卡拉奇/.test(s1.tz), s1.tz);
    record('第一轮：持卡人姓名已填', !!s1.name, s1.name);
    record('第一轮：卡号原样写入', s1.no === '5273750000000009', s1.no);
    record('第一轮：有效期原样写入', s1.exp === '12/28', s1.exp);
    record('第一轮：CVV 原样写入', s1.cvv === '096', s1.cvv);
  }
  record('第一轮：日志里没有「点过但没换成」', !/点过但没换成/.test(log1), (log1.match(/.*点过但没换成.*/) || [''])[0]);
  record('第一轮：日志里没有「没找到」', !/没找到/.test(log1), (log1.match(/.*没找到.*/) || [''])[0]);
  record('第一轮：卡信息用完已清空', (await pop.evaluate(`document.getElementById('cards').value`)) === '', '');

  /* 保存成功后真站会弹「支付卡保存成功 … 完成」，插件必须自己把它点掉 */
  const okShown = await bill.evaluate('window.__billingOkShown || 0');
  const okDone = await bill.evaluate('window.__billingOkDone || 0');
  record('第一轮：保存后弹出了成功提示', okShown >= 1, okShown + ' 次');
  record('第一轮：成功提示被自动点了「完成」', okDone >= 1 && okShown === okDone, '点了 ' + okDone + ' 次');
  record('第一轮：日志写明保存成功', /保存成功/.test(log1), (log1.match(/.*保存成功.*/) || [''])[0].trim());
  /* ---------- 第二轮：同偏移不同城市（页面已经是上海 +08:00，要换成新加坡 +08:00） ---------- */
  const log2 = await bindOnce(pop, { acc: '编号：1900000000000072', tz: 'Asia/Singapore' });
  const saved2 = JSON.parse(await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`));
  const s2 = saved2.find((x) => x.act === '1900000000000072');
  record('第二轮：保存成功', !!s2, saved2.length + ' 条保存记录');
  if (s2) {
    record('第二轮：上海 +08:00 换成了 新加坡 +08:00（不是「本来就是」跳过）', /新加坡/.test(s2.tz), s2.tz);
  }

  /* ---------- 第三轮：已经设过营业地点的户，开场是摘要页 ---------- */
  const log3 = await bindOnce(pop, { acc: '编号：2211483109747585', tz: 'America/Sao_Paulo' });
  const saved3 = JSON.parse(await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`));
  const s3 = saved3.find((x) => x.act === '2211483109747585');
  record('第三轮：摘要页开场也能走到保存', !!s3, saved3.length + ' 条保存记录');
  record('第三轮：摘要没有时区时，打开编辑核实', /摘要未确认全部设置/.test(log3), log3);
  record('第三轮：最终是中国香港 / 美元 / 圣保罗，不保留默认上海', !!s3 && /中国香港/.test(s3.region)
    && /美元/.test(s3.currency) && /圣保罗/.test(s3.tz), s3 ? [s3.region, s3.currency, s3.tz].join(' / ') : '没有保存记录');

  /* ---------- 第四轮：页面要求「新建广告账户」的户 → 点取消、跳过 ---------- */
  const log4 = await bindOnce(pop, { acc: '编号：1900000000000093', tz: 'Asia/Singapore' });
  const skipped = JSON.parse(await bill.evaluate(`JSON.stringify(window.__billingSkipped || [])`));
  const savedAll = JSON.parse(await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`));
  record('第四轮：认出「要求新建广告账户」并点了取消', /取消|跳过/.test(log4) && skipped.indexOf('1900000000000093') >= 0, log4.trim().split('\n').slice(-2).join(' / '));
  record('第四轮：这个户没有被提交保存', !savedAll.some((x) => x.act === '1900000000000093'), savedAll.length + ' 条保存记录');
  record('第四轮：日志里写明跳过原因', /新建广告账户|跳过/.test(log4), (log4.match(/.*(新建广告账户|跳过).*/) || [''])[0]);
  /* ---------- 第五轮：老大那次事故的复现（户本来 西班牙/欧元/马德里，要改成 香港/美元/圣保罗） ---------- */
  const log5 = await bindOnce(pop, { acc: '编号：7788990011223344', tz: 'America/Sao_Paulo' });
  const saved5 = JSON.parse(await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`));
  const s5 = saved5.find((x) => x.act === '7788990011223344');
  const got5 = s5 ? [s5.region, s5.currency, s5.tz].join(' / ') : '没有保存记录';
  record('第五轮：西班牙户改成了香港 / 美元 / 圣保罗', !!s5
    && /中国香港/.test(s5.region) && /美元/.test(s5.currency) && /圣保罗/.test(s5.tz), got5);
  record('第五轮：没把西班牙 / 欧元 / 马德里提交上去', !s5 || !/西班牙|欧元|马德里/.test(got5), got5);
  if (process.env.BILL_DEBUG) console.log('---- 第五轮日志 ----\n' + log5 + '\n----');

  // 这一户第一轮已经有 0009；第六轮单独复现“刷新后仍无卡”，先显式恢复空状态。
  await bill.evaluate(`window.__hideBillingRowUpdate = true; window.__delayBillingSuccess = true;
    document.querySelector('[data-id="190000000000084"] .pm').textContent = '无支付方式'`);
  const unconfirmed = await bindOnce(pop, { acc: '编号：190000000000084', tz: 'America/Sao_Paulo', card: '卡号: 4111111111111111 有效期: 12/28 CVV: 123' });
  record('第六轮：卡表单先消失，仍等到延迟的成功弹窗并关掉', /点了「完成」/.test(unconfirmed) && await bill.evaluate('window.__billingOkShown === window.__billingOkDone'), unconfirmed);
  /* 老大实测：这一户刷新后根本没有卡。所以「页面说存上了」不能直接喊成功——
     先记待核实、不进 ✓ 完成；批末再读一次账单页，读不到卡就改记失败、要求重绑。 */
  record('第六轮：列表滞后但页面已提示尾号 → 先记「待核实」，不喊完成',
    /页面说存上了/.test(unconfirmed) && /待核实/.test(unconfirmed) && !/✓ 完成/.test(unconfirmed) && !/结果待确认/.test(unconfirmed), unconfirmed);
  record('第六轮：批末复核读账单页没有卡 → 改记失败，这一户要重绑',
    /复核 1 个/.test(unconfirmed) && /账单页还是「无支付方式」/.test(unconfirmed), unconfirmed);

  /* ---------- 第七轮：保存后弹「验证支付方式」→ 点 × 关掉，不点「验证」 ---------- */
  await bill.evaluate('window.__hideBillingRowUpdate = false; window.__delayBillingSuccess = false; window.__verifyPayMode = true');
  const log7 = await bindOnce(pop, { acc: '编号：1900000000000072', tz: 'America/Sao_Paulo', card: '卡号: 5555555555554444 有效期: 12/28 CVV: 123' });
  const verifyState = JSON.parse(await bill.evaluate(`JSON.stringify({
    closed: window.__verifyPayClosed || 0,
    clicked: window.__verifyClicked || 0,
    open: document.getElementById('verifyPay').style.display !== 'none'
  })`));
  record('第七轮：验证弹窗被点 × 关掉', verifyState.closed >= 1 && verifyState.open === false, JSON.stringify(verifyState));
  record('第七轮：没有点「验证」', verifyState.clicked === 0, String(verifyState.clicked));
  record('第七轮：日志写明要求验证并按 × 收掉', /页面要求验证这张卡/.test(log7) && /点 × 关掉/.test(log7), (log7.match(/.*页面要求验证.*/) || [''])[0]);
  const saved7 = await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`);
  record('第七轮：卡确实加上了（不是被当成失败跳过）', saved7.indexOf('1900000000000072') >= 0, '');
  await bill.evaluate('window.__verifyPayMode = false');

  /* ---------- 第七轮之二：另一种验证样式（标题「验证MasterCard ····XXXX」+「验证步骤」+「下一页」）
     没有「保存成功」字样，也不叫「验证方式」。老大要求同样点 × 跳过。 ---------- */
  await bill.evaluate('window.__delayBillingSuccess = false; window.__verifyCardMode = true');
  const log7b = await bindOnce(pop, { acc: '编号：2211483109747585', tz: 'America/Sao_Paulo', card: '卡号: 4111111111111111 有效期: 12/28 CVV: 789' });
  const vcState = JSON.parse(await bill.evaluate(`JSON.stringify({
    closed: window.__verifyCardClosed || 0,
    nextClicked: window.__verifyCardNextClicked || 0,
    open: document.getElementById('verifyCard').style.display !== 'none'
  })`));
  record('第七轮之二：验证MasterCard 弹窗被点 × 关掉', vcState.closed >= 1 && vcState.open === false, JSON.stringify(vcState));
  record('第七轮之二：没有点「下一页」', vcState.nextClicked === 0, String(vcState.nextClicked));
  record('第七轮之二：日志写明要求验证这张卡并按 × 收掉', /页面要求验证这张卡/.test(log7b) && /点 × 关掉/.test(log7b), log7b.slice(-300));
  const saved7b = await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`);
  record('第七轮之二：卡确实加上了', /4111111111111111/.test(saved7b), (saved7b.match(/.*4111111111111111.*/) || [''])[0]);
  await bill.evaluate('window.__verifyCardMode = false');

  /* ---------- 第八轮：弹窗这一屏根本没有地区/货币/时区（这户早就设过）→ 直接往下填卡 ----------
     老大 m01721 那次 5 个户全跳过，就是因为这里把「读不到」当成了「没对上」。 */
  await bill.evaluate('window.__delayBillingSuccess = false');
  const log8 = await bindOnce(pop, {
    acc: '编号：3272782166246192',
    tz: 'America/Sao_Paulo',
    card: '卡号: 4000000000000002 有效期: 11/29 CVV: 321'
  });
  const saved8 = await bill.evaluate(`JSON.stringify(window.__billingSaved || [])`);
  record('第八轮：这一屏没有地区/货币/时区就直接往下填卡，不报「没确认地区」',
    !/没确认地区/.test(log8) && /没有地区 \/ 货币 \/ 时区/.test(log8),
    (log8.match(/.*没有地区.*/) || [''])[0]);
  record('第八轮：卡确实加上了（整户没被扔掉）', saved8.indexOf('3272782166246192') >= 0,
    saved8.indexOf('3272782166246192') >= 0 ? '' : '这户被当成失败跳过了');
  record('第八轮：这一户没有失败行', !/✗/.test(log8), (log8.match(/.*✗.*/) || [''])[0]);

  // 直接通过真实消息入口触发详情页的早期异常，验证 finally 在错误响应前退回列表。
  const beforeCleanup = await bill.evaluate('(window.__billingSaved || []).length');
  await bill.evaluate(`history.pushState({}, '', ${JSON.stringify(BILLING_URL.split('?')[0] + '/details?asset_id=3272782166246192')})`);
  const cleanupError = await pop.evaluate(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(t => /accounts\\/details/.test(t.url || '') && /3272782166246192/.test(t.url || ''));
    return chrome.tabs.sendMessage(tab.id, { __m: 'm06b', type: 'bindCard', actId: '3272782166246192',
      card: { number: '4111111111111111', expiry: '12/28' } });
  })()`);
  record('详情页异常：保留卡信息不完整的原始错误', cleanupError.ok === false && /卡信息不完整/.test(cleanupError.error), JSON.stringify(cleanupError));
  record('详情页异常：响应回来前已退回账户列表', !/accounts\/details/.test(await bill.evaluate('location.href')), await bill.evaluate('location.href'));
  record('详情页异常：没有额外提交卡', await bill.evaluate('(window.__billingSaved || []).length') === beforeCleanup, '');

  /* 源码守护：这三条是「不能拿半吊子配置提交」的硬约束，缺一条就等于又会绑错地区 */
  const billingSrc = fs.readFileSync(path.join(EXT, '06', 'billing.js'), 'utf8');
  record('三项回读不齐就不往下走（不只判国家+货币）', /三项没同时设成/.test(billingSrc), '');
  record('营业地点没改成时整户跳过，不拿原地区硬绑', /营业地点没能改成/.test(billingSrc), '');
  record('弹窗定位提到了 IIFE 顶层（fixBusinessInfo 也能用）', /^  function dialogEl\(\) \{/m.test(billingSrc), '');
/* 认不出弹窗 ≠ 弹窗不在：换一层弹窗（例如「公司信息 / 账单地址所在国家或地区」）时
   dialogEl() 会返回 null，若把 null 当作「已经关了」，没核过的配置就会被记成 verified。 */
record('认不出的弹窗也算「还开着」', /function anyDialogLeft/.test(billingSrc) && /return !anyDialogLeft\(\)/.test(billingSrc), '');
record('公司信息那层弹窗的文案也认得出来', /公司信息/.test(billingSrc) && /账单地址/.test(billingSrc), '');
/* 弹窗刚出来、文案还没渲染时 dialogEl() 返回 null，这时再点一次「添加支付方式」
   正好把刚开的弹窗关掉，然后一路等到超时。补点判据必须看 anyDialogLeft()。 */
record('没等到弹窗时补点一次，但页面上还有任何弹窗就不点', /if \(!stage && !dialogEl\(\) && !anyDialogLeft\(\)\) \{/.test(billingSrc), '');
/* 批到第 N 户时，页面上可能还挂着上一户的结果卡片。开工拍快照、收尾对比，
   多出来的那张才算这次加上的——不靠成功提示，也不靠尾号满页乱搜。 */
record('每户开工时给卡列表拍快照，收尾按快照对账', /const snap0 = \{/.test(billingSrc) && /对账：这一户新增/.test(billingSrc), '');
/* 详情路径：开工快照要换成详情页读到的这一户的卡，收尾也在退回列表之前读同一份。
   两边范围不一致时，退回去以后读到的是整张列表页，上一户的卡会被算成「这次新加」。 */
record('详情路径前后快照用同一范围，对完账再退回列表',
  /snap0\.tails = existingTails\.slice\(\);/.test(billingSrc)
  && billingSrc.indexOf('const reconciled = await reconcileCards();') > 0
  && billingSrc.indexOf('const reconciled = await reconcileCards();') < billingSrc.indexOf('if (!(await ensureListPage(note)))'), '');
/* 一次 clickable() 只能冒一次 click：真站按钮里全是 span，坐标命中 span 时
   旧写法对 top 和 target 各点一次，冒泡到按钮就是两次 —— 保存按钮点两次就提交两张卡。 */
record('一次点击只派发一次 click（按钮里有 span 也是）',
  /if \(typeof target\.click === 'function'\) target\.click\(\);/.test(billingSrc)
  && !/\[top, target\]\.forEach/.test(billingSrc), '');

  const errs = pop.errors().concat(bill.errors());
  if (process.env.BILL_DEBUG) console.log('页面异常:', JSON.stringify(errs).slice(0, 600));
  record('两个页面都没有未捕获异常', errs.length === 0, errs[0] || '');

  try {
    const shot = await bill.send('Page.captureScreenshot', { format: 'png' });
    if (process.env.BILL_DEBUG) fs.writeFileSync(path.join(SHOT_DIR, '20261104-bind-flow.png'), Buffer.from(shot.data, 'base64'));
  } catch { /* headless 截图偶尔超时，不影响结论 */ }

  console.log(failures ? `\n✗ ${failures} 项失败` : '\n✅ 全部通过');
  children.forEach((c) => { try { c.kill(); } catch { /* 忽略 */ } });
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  children.forEach((c) => { try { c.kill(); } catch { /* 忽略 */ } });
  process.exit(1);
});
