/* 真机验收第三步：页面缩放 + 窄视窗（侧边栏挤压）下三态判定还准不准。
 *
 *   node tools/live-unbound-zoom.mjs --port 9352
 *
 * 做法：用 CDP 的 Emulation.setPageScaleFactor / setDeviceMetricsOverride 造出
 *   ① 50% 缩放  ② 25% 缩放  ③ 窄视窗（400px，模拟侧边栏挤压）
 * 每种情况都重新读一遍 listAccounts，跟 100% 的基准比对。
 * 只读，不点任何按钮。
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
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
    if (ex) throw new Error((ex.exception && ex.exception.description) || ex.text || '抛异常');
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch (e) { /* 已关 */ } }
}

async function tabs() { return (await fetch(`${BASE}/json/list`)).json(); }

async function readAccounts() {
  const pop = (await tabs()).find((t) => t.type === 'page' && /\/07\/popup\.html/.test(t.url || ''));
  if (!pop) throw new Error('先打开 07/popup.html');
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
  return (r.result && r.result.accounts) || [];
}

const shape = (rows) => rows.map((a) => a.id + ':' + a.method).sort().join('|');

async function main() {
  const page = (await tabs()).find((t) => t.type === 'page' && /billing_hub/.test(t.url || ''));
  if (!page) { console.log('没找到账单页'); return 1; }
  const cdp = await new Cdp(page.webSocketDebuggerUrl).open();

  await cdp.send('Page.enable');

  /* 基准：100%，先确保没有任何模拟残留 */
  await cdp.send('Emulation.resetPageScaleFactor').catch(() => {});
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await sleep(2500);
  const base = await readAccounts();
  const baseShape = shape(base);
  console.log(`基准（100%）：${base.length} 个户`);
  for (const a of base) console.log('  ' + a.id + '  ' + a.method);

  const cases = [
    { name: '页面缩放 50%', apply: async () => { await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 0.5 }); } },
    { name: '页面缩放 25%', apply: async () => { await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 0.25 }); } },
    { name: '窄视窗 400px（侧边栏挤压）', apply: async () => { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 900, deviceScaleFactor: 1, mobile: false }); } },
    { name: '窄视窗 320px（极窄）', apply: async () => { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 900, deviceScaleFactor: 1, mobile: false }); } },
  ];

  let ok = true;
  for (const c of cases) {
    await cdp.send('Emulation.resetPageScaleFactor').catch(() => {});
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await sleep(600);
    await c.apply();
    await sleep(2500);
    let rows = [];
    let err = null;
    try { rows = await readAccounts(); } catch (e) { err = e.message; }
    if (err) { console.log(`✗ ${c.name}：${err}`); ok = false; continue; }
    const s = shape(rows);
    const same = s === baseShape;
    if (!same) ok = false;
    console.log(`${same ? '✓' : '✗'} ${c.name}：${rows.length} 个户${same ? '' : ' ← 判定变了'}`);
    if (!same) {
      for (const a of rows) console.log('    ' + a.id + '  ' + a.method);
    }
  }

  /* 收尾：还原 */
  await cdp.send('Emulation.resetPageScaleFactor').catch(() => {});
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  cdp.close();
  console.log(ok ? '\n✓ 缩放与窄视窗下判定都稳定' : '\n✗ 有场景判定变了');
  return ok ? 0 : 1;
}

main().then((c) => process.exit(c)).catch((e) => { console.error('✗ ' + (e && e.message || e)); process.exit(1); });
