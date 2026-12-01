/* 真机验收第二步：逐个账户的原始单元格文字 + 详情页三态。
 *
 *   node tools/live-unbound.mjs --port 9352 --cells      # 打每行的付款方式格原文
 *   node tools/live-unbound.mjs --port 9352 --detail     # 挑一个 unbound、一个 bound 进详情页核
 *
 * 只读：不点「添加支付方式」、不填卡、不保存。
 */
const argv = process.argv.slice(2);
const has = (n) => argv.includes('--' + n);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
const URL_ = opt('url', 'https://business.facebook.com/latest/billing_hub/accounts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.seq = 0; }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', () => rej(new Error('连不上 ' + this.wsUrl)), { once: true });
    });
    return this;
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((res) => {
      const h = (e) => { const d = JSON.parse(e.data); if (d.id === id) { this.ws.removeEventListener('message', h); res(d); } };
      this.ws.addEventListener('message', h);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.error) throw new Error(JSON.stringify(r.error));
    const ex = r.result && r.result.exceptionDetails;
    if (ex) throw new Error((ex.exception && ex.exception.description) || ex.text || '页面里抛异常');
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch (e) { /* 已关 */ } }
}

async function tabs() { return (await fetch(`${BASE}/json/list`)).json(); }

async function listAccounts() {
  const pop = (await tabs()).find((t) => t.type === 'page' && /\/07\/popup\.html/.test(t.url || ''));
  if (!pop) throw new Error('先打开扩展的 07/popup.html（批量绑卡面板）');
  const p = await new Cdp(pop.webSocketDebuggerUrl).open();
  const raw = await p.eval(`(async () => {
    const ts = await chrome.tabs.query({});
    const t = ts.find(x => /billing_hub/.test(x.url || ''));
    if (!t) return JSON.stringify({ ok: false, error: '没有 billing_hub 标签页' });
    return JSON.stringify(await chrome.tabs.sendMessage(t.id, { __m: 'm06b', type: 'listAccounts' }));
  })()`);
  p.close();
  const r = JSON.parse(raw);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return (r.result && r.result.accounts) || r.accounts || [];
}

/* 把每一行的付款方式格原文抠出来，跟 methodState 的判定并排看 */
async function dumpCells() {
  const page = (await tabs()).find((t) => t.type === 'page' && /billing_hub/.test(t.url || ''));
  if (!page) throw new Error('没找到账单页标签页');
  const cdp = await new Cdp(page.webSocketDebuggerUrl).open();
  const out = await cdp.eval(`(() => {
    const PAY = /付款方式|支付方式|payment\\s*method/i;
    const rows = Array.from(document.querySelectorAll('tbody tr, [role="row"]'));
    const heads = Array.from(document.querySelectorAll('thead th, [role="columnheader"]')).map(h => h.textContent.trim());
    const payIdx = heads.findIndex(h => PAY.test(h));
    return JSON.stringify({
      heads,
      payIdx,
      rows: rows.map(tr => {
        const cells = Array.from(tr.querySelectorAll('td, [role="cell"], [role="gridcell"]'));
        const idm = (tr.textContent.match(/\\b(\\d{10,20})\\b/) || [])[1] || '';
        return {
          id: idm,
          payCell: payIdx >= 0 && cells[payIdx] ? cells[payIdx].textContent.trim().replace(/\\s+/g, ' ') : null,
          allCells: cells.map(c => c.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40))
        };
      })
    });
  })()`);
  cdp.close();
  const d = JSON.parse(out);
  console.log('表头：' + JSON.stringify(d.heads));
  console.log('付款方式列号：' + d.payIdx);
  console.log('');
  for (const r of d.rows) {
    console.log(r.id.padEnd(20) + '  格=' + JSON.stringify(r.payCell));
    if (!r.payCell) console.log(''.padEnd(20) + '  全格=' + JSON.stringify(r.allCells));
  }
}

/* 进详情页读三态，读完退回列表。
 * zoom 非空时，进详情页后先造出缩放/窄视窗再读——卡条目那个 0x0 包装层
 * 只在视窗被挤压时才容易塌，必须在这种条件下核一遍。 */
async function checkDetail(id, expect, zoom) {
  const page = (await tabs()).find((t) => t.type === 'page' && /billing_hub/.test(t.url || ''));
  if (!page) throw new Error('没找到账单页标签页');
  const cdp = await new Cdp(page.webSocketDebuggerUrl).open();
  const before = page.url;
  const detailUrl = new URL(before);
  detailUrl.pathname = detailUrl.pathname.replace(/\/accounts\/?$/, '/accounts/details');
  detailUrl.searchParams.set('asset_id', id);
  await cdp.send('Page.navigate', { url: detailUrl.toString() });
  await sleep(4500);

  if (zoom) await zoom.apply(cdp);
  if (zoom) await sleep(2000);

  const pop = (await tabs()).find((t) => t.type === 'page' && /\/07\/popup\.html/.test(t.url || ''));
  const p = await new Cdp(pop.webSocketDebuggerUrl).open();
  const raw = await p.eval(`(async () => {
    const ts = await chrome.tabs.query({});
    const t = ts.find(x => /billing_hub/.test(x.url || ''));
    if (!t) return JSON.stringify({ ok: false, error: '没有 billing_hub 标签页' });
    return JSON.stringify(await chrome.tabs.sendMessage(t.id, { __m: 'm06b', type: 'listAccounts' }));
  })()`);
  p.close();
  const r = JSON.parse(raw);
  const accs = (r.result && r.result.accounts) || [];
  const hit = accs.find((a) => a.id === id);
  const mark = hit && hit.method === expect ? '✓' : '✗';
  const tag = zoom ? '  [' + zoom.name + ']' : '';
  console.log(`${mark} ${id}  详情页判定=${hit ? hit.method : '(没读到)'}  期望=${expect}${tag}`);

  if (zoom) {
    await cdp.send('Emulation.resetPageScaleFactor').catch(() => {});
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  }
  await cdp.send('Page.navigate', { url: before });
  await sleep(3000);
  cdp.close();
  return hit && hit.method === expect;
}

/* 详情页要核的视窗场景：跟列表页那套一致，另加一个「窄到卡条目换行」的 500px */
const ZOOM_CASES = [
  { name: '缩放 50%', apply: (c) => c.send('Emulation.setPageScaleFactor', { pageScaleFactor: 0.5 }) },
  { name: '缩放 25%', apply: (c) => c.send('Emulation.setPageScaleFactor', { pageScaleFactor: 0.25 }) },
  { name: '窄视窗 500px', apply: (c) => c.send('Emulation.setDeviceMetricsOverride', { width: 500, height: 900, deviceScaleFactor: 1, mobile: false }) },
  { name: '窄视窗 360px', apply: (c) => c.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: false }) },
];

async function main() {
  if (has('cells')) { await dumpCells(); return 0; }
  if (has('detail') || has('zoom')) {
    const rows = await listAccounts();
    const unb = rows.find((a) => a.method === 'unbound');
    const bnd = rows.find((a) => a.method === 'bound');
    const scenes = has('zoom') ? ZOOM_CASES : [null];
    let ok = true;
    for (const scene of scenes) {
      if (unb) ok = (await checkDetail(unb.id, 'unbound', scene)) && ok;
      else console.log('没有 unbound 的户可核');
      if (bnd) ok = (await checkDetail(bnd.id, 'bound', scene)) && ok;
      else console.log('没有 bound 的户可核');
    }
    console.log(ok ? '\n✓ 详情页三态与列表页一致' : '\n✗ 详情页判定与列表页不一致');
    return ok ? 0 : 1;
  }
  console.log('用法：--cells 看原始单元格 / --detail 核详情页三态 / --zoom 再叠加缩放与窄视窗');
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => { console.error('✗ ' + (e && e.message || e)); process.exit(1); });
