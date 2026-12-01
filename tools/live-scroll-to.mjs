/* 把账单页滚到底（或还原），只为截图取证。
 *   node tools/live-scroll-to.mjs --port 9352 --to bottom|restore --y 0
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const TO = opt('to', 'bottom');
const Y = Number(opt('y', '0'));
const BASE = `http://127.0.0.1:${PORT}`;

const EXPR = TO === 'restore'
  ? `(() => { window.scrollTo(0, ${Y}); return { y: Math.round(window.scrollY) }; })()`
  : `(() => {
      const before = Math.round(window.scrollY);
      window.scrollTo(0, document.body.scrollHeight);
      const el = document.scrollingElement || document.documentElement;
      const maxY = Math.round(el.scrollHeight - window.innerHeight);
      window.scrollTo(0, maxY);
      return { before, maxY, y: Math.round(window.scrollY) };
    })()`;

(async () => {
  const targets = await (await fetch(BASE + '/json/list')).json();
  const page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page) throw new Error('先打开「账单与支付 → 账户」');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上'))); });
  const v = await new Promise((res, rej) => {
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === 1) m.error ? rej(new Error(m.error.message)) : res(m.result.result.value);
    });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: EXPR, returnByValue: true } }));
    setTimeout(() => rej(new Error('超时')), 20000);
  });
  console.log(JSON.stringify(v));
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
