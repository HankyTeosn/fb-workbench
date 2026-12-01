/* 取证：账单页到底有没有「下一页」，以及它在哪。
 *   node tools/live-pager-find.mjs --port 9352
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;

const EXPR = `(() => {
  const out = { url: location.href, rows: 0, pagerLike: [], clickableCount: 0, tail: [], scrollers: [], tableBox: null };
  out.rows = document.querySelectorAll('tbody tr,[role="row"]').length;
  /* 列表可能装在固定高度的内层滚动容器里：滚 window 是滚不动它的。 */
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (!/(auto|scroll)/.test(cs.overflowY)) continue;
    if (el.scrollHeight <= el.clientHeight + 40) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 100 || r.height < 60) continue;
    out.scrollers.push({
      tag: el.tagName,
      cls: String(el.className || '').slice(0, 50),
      box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      scroll: [el.scrollHeight, el.clientHeight, Math.round(el.scrollTop)],
      rowsInside: el.querySelectorAll('tbody tr,[role="row"]').length,
    });
  }
  const tb = document.querySelector('table,[role="grid"]');
  if (tb) { const r = tb.getBoundingClientRect(); out.tableBox = [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }
  const all = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"],[tabindex]'));
  out.clickableCount = all.length;
  for (const el of all) {
    const t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    const al = el.getAttribute('aria-label') || '';
    const tip = el.getAttribute('title') || '';
    const blob = t + ' | ' + al + ' | ' + tip;
    if (/下一页|下一頁|Next|上一页|Previous|第\\s*\\d+\\s*页|Page|更多|More/i.test(blob)) {
      const r = el.getBoundingClientRect();
      out.pagerLike.push({
        tag: el.tagName, text: t.slice(0, 40), aria: al, title: tip,
        cls: String(el.className || '').slice(0, 60),
        box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      });
    }
  }
  /* 页面最底部 10 个可点元素，看有没有纯图标的分页箭头 */
  const bottom = all
    .map((el) => { const r = el.getBoundingClientRect(); return { el, r }; })
    .filter((x) => x.r.width > 4 && x.r.height > 4 && x.r.top > window.innerHeight * 0.55)
    .sort((a, b) => b.r.top - a.r.top)
    .slice(0, 12);
  out.tail = bottom.map(({ el, r }) => ({
    tag: el.tagName,
    text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 30),
    aria: el.getAttribute('aria-label') || '',
    box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
  }));
  return out;
})()`;

(async () => {
  const targets = await (await fetch(BASE + '/json/list')).json();
  const page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page) throw new Error('先打开「账单与支付 → 账户」');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上'))); });
  const r = await new Promise((res, rej) => {
    const id = 1;
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === id) m.error ? rej(new Error(m.error.message)) : res(m.result);
    });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: EXPR, returnByValue: true } }));
    setTimeout(() => rej(new Error('超时')), 20000);
  });
  console.log(JSON.stringify(r.result.value, null, 2));
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
