/* 真站只读探针：连一个已经跑着的调试实例（AdsPower/SunBrowser 或 start-live 起的 Chrome），
 * 把账单页的真实 DOM 结构抓成 JSON —— 账户行、付款方式列、状态列、弹窗壳子。
 *
 * 只读：不点按钮、不开弹窗、不改任何东西。唯一副作用是可能新开一个标签页（--new 时）。
 *
 * 用法：
 *   node tools/live-billing-probe.mjs                       # 用现有账单页标签
 *   node tools/live-billing-probe.mjs --port 9352
 *   node tools/live-billing-probe.mjs --out tmp/live.json
 *   node tools/live-billing-probe.mjs --new                 # 没有账单页时自己开一个
 */
import fs from 'node:fs';
import { cdpPort } from './cdp-port.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (n) => argv.includes('--' + n);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = opt('out', path.join(ROOT, 'tmp', `live-billing-${Date.now()}.json`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p) {
  const r = await fetch(BASE + p);
  if (!r.ok) throw new Error(`${p} → HTTP ${r.status}`);
  return r.json();
}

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
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上：' + url)));
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(method + ' 超时')); } }, 20000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true, userGesture: false,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
}

/* 页面里跑的采集脚本：只用真实站点的 DOM 事实，不猜。 */
const PROBE = String.raw`
(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const out = { url: location.href, title: document.title, at: new Date().toISOString() };

  /* 1) 找账户行：真站是一行一个 tr[role=row]，编号写在某一格里 */
  const rows = Array.from(document.querySelectorAll('tr[role="row"]'));
  out.rowCount = rows.length;
  out.rows = rows.map((r) => {
    const cells = Array.from(r.querySelectorAll('[role="cell"],[role="gridcell"],td'))
      .map((c) => norm(c.innerText)).filter(Boolean);
    const text = norm(r.innerText);
    return {
      id: r.getAttribute('data-id') || '',
      cellCount: cells.length,
      cells,
      hasAdd: /添加支付方式|添加付款方式|Add payment method/i.test(text),
      hasDetails: /查看详情|View details/i.test(text),
      tail: (text.match(/[·•*]{2,}\s*\d{4}/g) || []),
      sample: text.slice(0, 200),
    };
  });

  /* 2) 状态那一格到底写了什么（停用判定的真实取值） */
  const statusWords = {};
  for (const s of ['使用中', '已停用', '已禁用', '已关闭', '停用', '无效']) {
    statusWords[s] = (document.body.innerText.match(new RegExp(s, 'g')) || []).length;
  }
  out.statusWords = statusWords;

  /* 3) 付款方式这一列的真实形态 */
  out.payMethodCells = out.rows.map((r) => r.cells.find((c) => /无支付方式|MasterCard|VISA|Visa|PayPal/i.test(c)) || '').filter(Boolean).slice(0, 20);

  /* 4) 表格容器：怎么看它是不是列表页 */
  out.tables = Array.from(document.querySelectorAll('[role="grid"],[role="table"],table'))
    .map((t) => ({ role: t.getAttribute('role') || t.tagName.toLowerCase(), rows: t.querySelectorAll('tr[role="row"]').length })).slice(0, 5);

  /* 5) 有没有「添加支付方式」的实心按钮（真实标签文本） */
  out.addButtons = Array.from(document.querySelectorAll('[role="button"],button'))
    .map((b) => norm(b.innerText))
    .filter((t) => /添加支付方式|添加付款方式|查看详情|Add payment/i.test(t))
    .slice(0, 10);

  return out;
})()
`;

(async () => {
  const ver = await api('/json/version').catch(() => null);
  if (!ver) throw new Error(`连不上 ${BASE}，调试端口没开`);
  console.log('浏览器：' + ver.Browser);

  const targets = await api('/json/list');
  let page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page && has('new')) {
    const biz = (targets.find((t) => /business\.facebook\.com/.test(t.url)) || {}).url || '';
    const id = (biz.match(/business_id=(\d+)/) || [])[1];
    if (!id) throw new Error('找不到 business_id，没法自己开账单页');
    const url = `https://business.facebook.com/latest/billing_hub/accounts/?business_id=${id}&nav_ref=billing_hub`;
    const r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).catch(async () => fetch(`${BASE}/json/new?${encodeURIComponent(url)}`));
    page = await r.json();
    console.log('新开标签：' + url);
    await sleep(6000);
  }
  if (!page) throw new Error('没有账单页标签。先打开「账单与支付 → 账户」，或加 --new');

  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const data = await cdp.eval(PROBE);
  data.tab = { id: page.id, title: page.title, url: page.url };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2), 'utf8');

  console.log(`采集完成：${data.rowCount} 行 → ${OUT}`);
  console.log('状态字样：' + JSON.stringify(data.statusWords));
  const sample = data.rows.slice(0, 3);
  for (const r of sample) console.log(`  行 ${r.id || '(无 data-id)'}：${r.cells.join(' | ').slice(0, 150)}`);
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
