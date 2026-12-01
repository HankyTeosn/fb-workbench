/* 取证：用真实滚轮事件滚账单列表，看能不能滚出更多账户行（虚拟列表只认真实 wheel）。
 *
 *   node tools/live-wheel-check.mjs --port 9352
 */
import path from 'node:path';
import { cdpPort } from './cdp-port.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(method + ' 超时')); } }, 25000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

const COUNT = `(() => {
  const ids = [];
  for (const tr of document.querySelectorAll('tbody tr,[role="row"]')) {
    const r = tr.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const m = (tr.textContent || '').match(/\\b(\\d{10,20})\\b/);
    if (m) ids.push(m[1]);
  }
  return { n: ids.length, ids, y: Math.round(window.scrollY) };
})()`;

(async () => {
  const targets = await (await fetch(BASE + '/json/list')).json();
  const page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page) throw new Error('先打开「账单与支付 → 账户」');
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const a = await cdp.eval(COUNT);
  console.log(`起始：${a.n} 行，scrollY=${a.y}`);
  const seen = new Set(a.ids);

  /* 在列表中间位置发真实滚轮事件 */
  const box = await cdp.eval(`(() => { const r = document.querySelector('tbody tr,[role="row"]');  const b = r ? r.getBoundingClientRect() : { left: 600, top: 400, width: 400, height: 20 }; return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + 200) }; })()`);

  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: Math.min(box.y, 700), deltaX: 0, deltaY: 900, pointerType: 'mouse' });
    await sleep(1400);
    const s = await cdp.eval(COUNT);
    const fresh = s.ids.filter((x) => !seen.has(x));
    s.ids.forEach((x) => seen.add(x));
    console.log(`滚 ${i}：${s.n} 行，scrollY=${s.y}，新增 ${fresh.length}` + (fresh.length ? '：' + fresh.slice(0, 3).join(',') : ''));
    if (!fresh.length && i > 3) { console.log('  连续没有新行，到头了'); break; }
  }

  console.log(`\n合计看到 ${seen.size} 个不同账户编号`);
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
