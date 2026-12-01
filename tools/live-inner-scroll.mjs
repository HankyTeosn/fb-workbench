/* 账单页的列表装在固定高度的内层滚动容器里（window 滚不动它）。
 * 这个脚本只对那个容器滚动，用来滚到底看分页、或翻页。
 *   node tools/live-inner-scroll.mjs --port 9352 [--where bottom|top] [--times 1]
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const WHERE = opt('where', 'bottom');
const BASE = `http://127.0.0.1:${PORT}`;

/* 用包含最多 tr 的 overflow 容器当列表滚动区；找不到就退回 window。 */
const PICK = `(() => {
  let best = null, bestRows = -1;
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (!/(auto|scroll)/.test(cs.overflowY)) continue;
    if (el.scrollHeight <= el.clientHeight + 40) continue;
    const n = el.querySelectorAll('tbody tr,[role="row"]').length;
    if (n > bestRows && n > 3) { bestRows = n; best = el; }
  }
  window.__listScrollEl = best;
  return best ? { rows: bestRows, h: best.scrollHeight, c: best.clientHeight, top: Math.round(best.scrollTop) } : null;
})()`;

const ROLL = WHERE === 'top'
  ? `(() => { const el = window.__listScrollEl || document.scrollingElement; el.scrollTop = 0; return { top: Math.round(el.scrollTop) }; })()`
  : `(() => { const el = window.__listScrollEl || document.scrollingElement; el.scrollTop = el.scrollHeight; return { top: Math.round(el.scrollTop), h: el.scrollHeight }; })()`;

const PROBE = `(() => {
  const PAGER = /^(下一页|下一頁|上一页|上一頁|Next|Previous|Next page|Prev|›|»|‹|«|>|<)$/i;
  const hits = [];
  for (const el of document.querySelectorAll('a,button,[role="button"],[role="link"],[aria-label],[tabindex]')) {
    const t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    const al = el.getAttribute('aria-label') || '';
    if (!PAGER.test(t) && !PAGER.test(al)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    hits.push({ text: t.slice(0, 20), aria: al, tag: el.tagName, box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], disabled: el.getAttribute('aria-disabled') === 'true' });
  }
  const rows = Array.from(document.querySelectorAll('tbody tr,[role="row"]'))
    .map((tr) => { const m = (tr.textContent || '').match(/编号[：:]\\s*(\\d{10,20})/); return m ? m[1] : ''; })
    .filter(Boolean);
  return { pagerHits: hits, rowIds: rows, n: rows.length };
})()`;

(async () => {
  const targets = await (await fetch(BASE + '/json/list')).json();
  const page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page) throw new Error('先打开「账单与支付 → 账户」');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上'))); });
  let id = 0;
  const send = (expression) => new Promise((res, rej) => {
    const my = ++id;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== my) return;
      ws.removeEventListener('message', onMsg);
      m.error ? rej(new Error(m.error.message)) : res(m.result.result.value);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    setTimeout(() => rej(new Error('超时')), 20000);
  });

  console.log('滚动容器：' + JSON.stringify(await send(PICK)));
  console.log('滚动后：' + JSON.stringify(await send(ROLL)));
  await new Promise((r) => setTimeout(r, 2500));
  const p = await send(PROBE);
  console.log('账户行数：' + p.n);
  console.log('分页命中：' + JSON.stringify(p.pagerHits, null, 2));
  console.log('这一屏的账户：' + p.rowIds.join(','));
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
