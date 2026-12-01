/* 真站干跑：把 06/billing.js 整段注入真实账单页（主 world），只调用它的只读函数，
 * 用真页面的 DOM 验证「认账户 / 认付款方式 / 认停用」在实站上到底判成什么。
 *
 * 不点任何按钮、不提交、不开弹窗。注入只在页面主 world，碰不到扩展的 isolated world。
 *
 * 用法：
 *   node tools/live-dry-run.mjs --port 9352
 *   node tools/live-dry-run.mjs --port 9352 --account 1900000000000063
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
const WANT = opt('account', '');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'billing.js'), 'utf8');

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

/* 把 billing.js 的收尾改成"顺手把只读函数交出来"，方便在真页面上直接调。 */
function instrumented(src) {
  const tail = '})();';
  const at = src.lastIndexOf(tail);
  if (at < 0) throw new Error('找不到 billing.js 的收尾 })()');
  const expose = `
  window.__probe = {};
  /* 用 getter 包起来：函数名万一不在这层作用域，ReferenceError 也在 try 里抛，不会打断整段注入 */
  const _grab = (n, get) => { try { const f = get(); if (typeof f === 'function') window.__probe[n] = f; } catch (e) {} };
  _grab('accountRows', () => accountRows);
  _grab('rowById', () => rowById);
  _grab('stoppedBillingRow', () => stoppedBillingRow);
  _grab('methodState', () => methodState);
  _grab('payColumnIndex', () => payColumnIndex);
  _grab('rowCells', () => rowCells);
  _grab('cellText', () => cellText);
  _grab('unpaidBalance', () => unpaidBalance);
  _grab('findByText', () => findByText);
  _grab('clearDialogs', () => clearDialogs);
  _grab('dismissSaveSuccess', () => dismissSaveSuccess);
  _grab('pageCardTails', () => pageCardTails);
  window.__probeUrl = location.href;
`;
  return src.slice(0, at) + expose + '\n' + src.slice(at);
}

const BOOT = `
try {
  window.chrome = window.chrome || {};
  window.chrome.runtime = window.chrome.runtime || {};
  if (!window.chrome.runtime.onMessage) window.chrome.runtime.onMessage = { addListener: function () {} };
} catch (e) {}
window.__fbBilling06 = false;
true;
`;

(async () => {
  const ver = await (await fetch(BASE + '/json/version')).json();
  console.log('浏览器：' + ver.Browser);
  const targets = await (await fetch(BASE + '/json/list')).json();
  const page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page) throw new Error('没有账单页标签，先打开「账单与支付 → 账户」');

  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.eval(BOOT);

  /* 注入前先清掉可能残留的旧探针，避免直接 return 跳过整段 */
  await cdp.eval('try { delete window.__probe; } catch (e) {} true');
  await cdp.eval(instrumented(SRC).replace(/^/, ''));
  const has = await cdp.eval('typeof window.__probe === "object" && !!window.__probe');
  if (!has) throw new Error('注入失败：页面里没有 __probe（可能被 CSP 拦了）');

  const probeKeys = await cdp.eval('Object.keys(window.__probe)');
  console.log('可用只读函数：' + probeKeys.join(', '));

  const rows = await cdp.eval('JSON.stringify(window.__probe.accountRows())');
  const accs = JSON.parse(rows);
  console.log(`\n识别到 ${accs.length} 个账户（真页面 tr[role=row] 见 live-probe 的 21 行含表头）`);
  const tally = { bound: 0, unbound: 0, unknown: 0, disabled: 0 };
  for (const a of accs) {
    tally[a.method] = (tally[a.method] || 0) + 1;
    if (a.disabled) tally.disabled++;
  }
  console.log('判定分布：' + JSON.stringify(tally));
  for (const a of accs.slice(0, 6)) {
    console.log(`  ${a.id}  状态=${a.method}  尾号=${a.tail || '-'}  停用=${a.disabled}  有按钮=${a.hasButton}  名字="${a.name}"`);
  }

  /* 逐个反查：拿 id 能不能找回同一行，找回来的行判定是否一致 */
  console.log('\n逐户反查 rowById：');
  let miss = 0, mismatch = 0;
  for (const a of accs) {
    const cell = await cdp.eval(`(() => {
      const tr = window.__probe.rowById(${JSON.stringify(a.id)});
      if (!tr) return null;
      const cells = window.__probe.rowCells(tr).map((c) => window.__probe.cellText(c));
      const method = window.__probe.methodState(tr, tr.textContent || '', window.__probe.payColumnIndex(tr));
      return { id: (tr.textContent || '').match(/\\b(\\d{10,20})\\b/)?.[1] || '', method, cells, stopped: window.__probe.stoppedBillingRow(tr) };
    })()`);
    if (!cell) { miss++; console.log(`  ✗ ${a.id} 找不到行`); continue; }
    if (cell.method !== a.method || cell.id !== a.id) {
      mismatch++;
      console.log(`  ⚠ ${a.id} 列表判定=${a.method}，反查判定=${cell.method}，反查到 id=${cell.id}  ← 这里会影响会不会绑错户`);
    }
  }
  console.log(`反查结果：${accs.length} 户，找不到 ${miss}，判定不一致 ${mismatch}`);

  const tails = await cdp.eval('JSON.stringify(window.__probe.readTails ? window.__probe.readTails() : null)');
  console.log('\n当前页可见尾号：' + tails);
  /* 对照已用卡用的就是这个：整页所有行里出现过的尾号 */
  const pg = await cdp.eval('JSON.stringify(window.__probe.pageCardTails ? window.__probe.pageCardTails() : null)');
  console.log('整页尾号（对照已用卡）：' + pg);
  if (WANT) {
    const one = await cdp.eval(`(() => {
      const tr = window.__probe.rowById(${JSON.stringify(WANT)});
      if (!tr) return null;
      return { cells: window.__probe.rowCells(tr).map((c) => window.__probe.cellText(c)),
               payIdx: window.__probe.payColumnIndex(tr),
               method: window.__probe.methodState(tr, tr.textContent || '', window.__probe.payColumnIndex(tr)),
               stopped: window.__probe.stoppedBillingRow(tr) };
    })()`);
    console.log(`\n指定户 ${WANT}：` + JSON.stringify(one, null, 2));
  }

  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
