/* 真站验证「清场」：自己开一个标签，点开一户的「添加支付方式」把弹窗弄出来，
 * 再调 clearDialogs 看能不能关干净。只开不提交，不碰卡。
 *
 *   node tools/live-clear-check.mjs --port 9352
 */
import fs from 'node:fs';
import { cdpPort } from './cdp-port.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
const SRC = fs.readFileSync(path.join(ROOT, '06', 'billing.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      }
    });
  }
  static connect(url) {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => res(new CDP(ws)));
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上')));
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(method + ' 超时')); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
}

function instrumented(src) {
  const tail = '})();';
  const at = src.lastIndexOf(tail);
  const expose = `
  window.__probe = {};
  const _grab = (n, get) => { try { const f = get(); if (typeof f === 'function') window.__probe[n] = f; } catch (e) {} };
  _grab('accountRows', () => accountRows);
  _grab('rowById', () => rowById);
  _grab('findByText', () => findByText);
  _grab('clearDialogs', () => clearDialogs);
  _grab('cellText', () => cellText);
  _grab('rowCells', () => rowCells);
`;
  return src.slice(0, at) + expose + '\n' + src.slice(at);
}

const BOOT = `try {
  window.chrome = window.chrome || {};
  window.chrome.runtime = window.chrome.runtime || {};
  if (!window.chrome.runtime.onMessage) window.chrome.runtime.onMessage = { addListener: function () {} };
} catch (e) {}
window.__fbBilling06 = false; true;`;

const COUNT_DIALOGS = `(() => {
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  return Array.from(document.querySelectorAll('[aria-modal="true"],[role="dialog"],[role="alertdialog"]'))
    .filter((d) => vis(d) && (d.getBoundingClientRect().height || 0) > 120)
    .map((d) => (d.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 50));
})()`;

(async () => {
  const ver = await (await fetch(BASE + '/json/version')).json();
  console.log('浏览器：' + ver.Browser);
  const targets = await (await fetch(BASE + '/json/list')).json();

  const src = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!src) throw new Error('先打开「账单与支付 → 账户」再跑这个');
  const biz = (src.url.match(/business_id=(\d+)/) || [])[1];
  if (!biz) throw new Error('从现有账单页 URL 里取不到 business_id');

  const url = `https://business.facebook.com/latest/billing_hub/accounts/?business_id=${biz}&nav_ref=billing_hub`;
  console.log('新开标签（不占你正在用的那个）：' + url);
  const resp = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const page = await resp.json();
  await sleep(9000);

  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const rowCount = await cdp.eval('document.querySelectorAll(\'tr[role="row"]\').length');
  console.log('新标签加载完成，' + rowCount + ' 行');

  await cdp.eval(BOOT);
  await cdp.eval('try { delete window.__probe; } catch (e) {} true');
  await cdp.eval(instrumented(SRC));
  const ok = await cdp.eval('!!window.__probe && typeof window.__probe.clearDialogs === "function"');
  if (!ok) throw new Error('注入失败');

  const before0 = await cdp.eval(COUNT_DIALOGS);
  console.log('开工前弹窗：' + (before0.length ? before0.length + ' 个 ' + JSON.stringify(before0) : '无'));

  /* 点第一户的「添加支付方式」，把真弹窗弄出来 */
  const diag = await cdp.eval(`(() => {
    /* 挑一个明确「无支付方式」的户 —— 有卡的户那行是「查看详情」，没有添加按钮 */
    const accs = window.__probe.accountRows();
    const acc = accs.find((a) => a.method === 'unbound') || accs[0];
    const tr = acc ? window.__probe.rowById(acc.id) : null;
    const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
    const btns = tr ? ['button,[role="button"],a'].map((sel) => Array.from(tr.querySelectorAll(sel))).flat()
      .map((b) => ({ role: b.getAttribute('role') || '', vis: vis(b), text: (b.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 24) }))
      .filter((b) => b.text) : [];
    return { accId: acc && acc.id, method: acc && acc.method, hasRow: !!tr, btns: btns.slice(0, 8),
             findHits: tr ? window.__probe.findByText(tr, /添加支付方式|添加付款方式|Add payment method/i).length : -1 };
  })()`);
  console.log('诊断：' + JSON.stringify(diag));

  const opened = await cdp.eval(`(() => {
    const accs = window.__probe.accountRows();
    const acc = accs.find((a) => a.method === 'unbound') || accs[0];
    if (!acc) return null;
    const tr = window.__probe.rowById(acc.id);
    if (!tr) return null;
    const btn = window.__probe.findByText(tr, /添加支付方式|添加付款方式|Add payment method/i)[0];
    if (!btn) return null;
    btn.click();
    return acc.id;
  })()`);
  console.log('点了「添加支付方式」：' + opened);
  await sleep(3500);

  const before = await cdp.eval(COUNT_DIALOGS);
  console.log('弹窗数（清场前）：' + before.length + (before.length ? ' → ' + JSON.stringify(before) : ''));

  const res = await cdp.eval('window.__probe.clearDialogs(null)');
  console.log('clearDialogs 返回：' + JSON.stringify(res));
  await sleep(1200);

  const after = await cdp.eval(COUNT_DIALOGS);
  console.log('弹窗数（清场后）：' + after.length + (after.length ? ' → ' + JSON.stringify(after) : ''));

  const verdict = before.length > 0 && after.length === 0 ? '✓ 清场有效：弹窗被关干净' : (before.length === 0 ? '? 没把弹窗开出来，这次没验到' : '✗ 清场没关掉');
  console.log('\n' + verdict);

  /* 收拾：关掉自己开的标签 */
  await fetch(`${BASE}/json/close/${page.id}`).catch(() => {});
  process.exit(before.length > 0 && after.length === 0 ? 0 : 1);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
