/* 真机验收：在真实 Facebook 账单页上跑 06/billing.js 的三态识别，把每一行的判定和原始单元格文字一起打出来。
 *
 * 用法：
 *   node tools/live-unbound.mjs --port 9352
 *   node tools/live-unbound.mjs --port 9352 --url "https://business.facebook.com/latest/billing_hub/accounts"
 *
 * 它只读不写：调 listAccounts，不点任何按钮、不绑卡、不改设置。
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
const URL_ = opt('url', 'https://business.facebook.com/latest/billing_hub/accounts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tabs() {
  return (await fetch(`${BASE}/json/list`)).json();
}

async function openTab(url) {
  const r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  return r.json();
}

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

async function main() {
  let page = (await tabs()).find((t) => t.type === 'page' && /billing_hub/.test(t.url || ''));
  if (!page) {
    console.log('没找到账单页，开一个：' + URL_);
    page = await openTab(URL_);
    await sleep(1000);
    page = (await tabs()).find((t) => t.id === page.id) || page;
  }
  console.log('标签页：' + page.url);

  const cdp = await new Cdp(page.webSocketDebuggerUrl).open();
  await cdp.send('Runtime.enable');

  /* 等页面把账户行渲染出来 */
  let ready = null;
  for (let i = 0; i < 40; i++) {
    ready = await cdp.eval(`document.querySelectorAll('tbody tr, [role="row"]').length`);
    if (ready > 0) break;
    await sleep(750);
  }
  console.log(`行数：${ready}`);
  if (!ready) {
    console.log('页面还没出账户行。确认已登录、已进「账单与支付 → 账户」页，再跑一次。');
    cdp.close();
    return 1;
  }

  /* 直接调 content script 的 listAccounts，走的就是弹窗那条路 */
  const res = await cdp.eval(`(async () => {
    try {
      const r = await chrome.runtime.sendMessage({ __m: 'm06b', type: 'listAccounts' });
      return JSON.stringify(r);
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e && e.message || e) });
    }
  })()`);
  let parsed;
  try { parsed = JSON.parse(res); } catch (e) { console.log('返回不是 JSON：' + res); cdp.close(); return 1; }

  if (!parsed || !parsed.ok) {
    /* content script 在页面里，不是扩展页里 —— 从页面侧发消息可能拿不到，改从扩展 popup 发 */
    console.log('页面侧发消息失败：' + JSON.stringify(parsed && parsed.error || parsed));
    console.log('改从扩展弹窗侧发……');
    const pop = (await tabs()).find((t) => t.type === 'page' && /chrome-extension:\/\/[a-z]+\/07\/popup\.html/.test(t.url || ''));
    if (!pop) {
      console.log('没开 07/popup.html。先打开扩展的「批量绑卡」面板再跑。');
      cdp.close();
      return 1;
    }
    const p2 = await new Cdp(pop.webSocketDebuggerUrl).open();
    const r2 = await p2.eval(`(async () => {
      const ts = await chrome.tabs.query({});
      const t = ts.find(x => /billing_hub/.test(x.url || ''));
      if (!t) return JSON.stringify({ ok: false, error: '没有 billing_hub 标签页' });
      const r = await chrome.tabs.sendMessage(t.id, { __m: 'm06b', type: 'listAccounts' });
      return JSON.stringify(r);
    })()`);
    p2.close();
    parsed = JSON.parse(r2);
  }
  cdp.close();

  if (!parsed.ok) { console.log('✗ ' + JSON.stringify(parsed)); return 1; }

  const rows = (parsed.result && parsed.result.accounts) || parsed.accounts || [];
  const cnt = { unbound: 0, bound: 0, unknown: 0 };
  console.log('\n账户                        判定      按钮    名字');
  console.log('─'.repeat(78));
  for (const a of rows) {
    cnt[a.method] = (cnt[a.method] || 0) + 1;
    console.log(
      String(a.id).padEnd(24) + '  ' +
      String(a.method).padEnd(8) + '  ' +
      (a.hasButton ? '有' : '—').padEnd(4) + '  ' +
      (a.name || '')
    );
  }
  console.log('─'.repeat(78));
  console.log(`共 ${rows.length} 个户：未绑 ${cnt.unbound || 0} · 已有付款方式 ${cnt.bound || 0} · 认不出 ${cnt.unknown || 0}`);
  const unknown = rows.filter((a) => a.method === 'unknown');
  if (unknown.length) {
    console.log('\n认不出的户（需要看原始单元格）：');
    for (const a of unknown) console.log('  ' + a.id + '  文本：' + JSON.stringify(a.text || ''));
  }
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => { console.error('✗ ' + (e && e.message || e)); process.exit(1); });
