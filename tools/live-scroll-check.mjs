/* 取证：账单页到底能不能滚出更多账户行。
 * 有些 FB 账单页一屏只画一部分，滚到底才加载 —— 这决定了「这一页上找不到账户」是真没有，还是没滚出来。
 *
 *   node tools/live-scroll-check.mjs --port 9352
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

const PAGER = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 2 && r.height > 2 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const hits = [];
  for (const el of document.querySelectorAll('button,[role="button"],a')) {
    if (!vis(el)) continue;
    const t = norm(el.textContent || el.getAttribute('aria-label') || '');
    if (!t || t.length > 20) continue;
    if (/下一页|下一頁|上—页|上一页|Next|Previous|^\\d{1,3}$|第\\s*\\d+\\s*页/.test(t)) {
      hits.push({ text: t, label: norm(el.getAttribute('aria-label') || ''), disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true', role: el.getAttribute('role') || el.tagName });
    }
  }
  /* 行数统计 + 编号 */
  const ids = [];
  for (const tr of document.querySelectorAll('tbody tr,[role="row"]')) {
    const r = tr.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const m = (tr.textContent || '').match(/\\b(\\d{10,20})\\b/);
    if (m) ids.push(m[1]);
  }
  return { hits: hits.slice(0, 14), rowIds: ids };
})()`;

const SCROLL_DOWN = (px) => `(() => {
  let moved = 0;
  const els = [];
  for (const el of document.querySelectorAll('div,main,section')) {
    const st = getComputedStyle(el);
    if (!/(auto|scroll)/.test(st.overflowY)) continue;
    if (el.scrollHeight <= el.clientHeight + 40) continue;
    els.push(el);
  }
  for (const el of els) { const before = el.scrollTop; el.scrollTop = Math.min(el.scrollHeight, el.scrollTop + ${px}); if (el.scrollTop !== before) moved++; }
  if (!moved) { window.scrollBy(0, ${px}); moved = window.scrollY > 0 ? 1 : 0; }
  return moved;
})()`;

const NEXT = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 2 && r.height > 2 && st.visibility !== 'hidden' && st.display !== 'none'; };
  for (const el of document.querySelectorAll('button,[role="button"],a')) {
    if (!vis(el)) continue;
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') continue;
    const t = norm(el.textContent || '') + ' ' + norm(el.getAttribute('aria-label') || '');
    if (/下一页|下一頁|Next|下一组/i.test(t)) { el.click(); return t.trim(); }
  }
  return null;
})()`;

(async () => {
  const targets = await (await fetch(BASE + '/json/list')).json();
  const page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  if (!page) throw new Error('先打开「账单与支付 → 账户」');
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const first = await cdp.eval(PAGER);
  console.log('第 1 页：' + first.rowIds.length + ' 个编号');

  /* 分页控件常常在表格底部，先滚到底再挑 */
  await cdp.eval('(() => { window.scrollTo(0, document.documentElement.scrollHeight); for (const el of document.querySelectorAll("div,main,section")) { const st = getComputedStyle(el); if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 40) el.scrollTop = el.scrollHeight; } return 1; })()');
  await sleep(1500);

  const allBtn = await cdp.eval(`(() => {
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 2 && r.height > 2 && st.visibility !== 'hidden' && st.display !== 'none'; };
    return Array.from(document.querySelectorAll('button,[role="button"],a,[role="link"]'))
      .filter(vis)
      .map((el) => ({ t: norm(el.textContent || '').slice(0, 24), lab: norm(el.getAttribute('aria-label') || '').slice(0, 24), dis: el.disabled === true || el.getAttribute('aria-disabled') === 'true', y: Math.round(el.getBoundingClientRect().top) }))
      .filter((b) => b.t || b.lab);
  })()`);
  const bottom = allBtn.filter((b) => b.y > 0).sort((a, b) => b.y - a.y).slice(0, 18);
  console.log('页面下部按钮（按 y 倒序）：' + JSON.stringify(bottom));

  const all = new Set(first.rowIds);
  for (let p = 2; p <= 6; p++) {
    const clicked = await cdp.eval(NEXT);
    if (!clicked) { console.log('没有「下一页」了（或已禁用）'); break; }
    await sleep(2600);
    const s = await cdp.eval(PAGER);
    const fresh = s.rowIds.filter((x) => !all.has(x));
    s.rowIds.forEach((x) => all.add(x));
    console.log(`点「${clicked}」→ 第 ${p} 页：${s.rowIds.length} 个编号，新增 ${fresh.length} 个` + (fresh.length ? '：' + fresh.slice(0, 4).join(',') : ''));
    if (!fresh.length) { console.log('  这页没有新编号，可能翻到头了'); break; }
  }

  console.log('\n翻页累计拿到 ' + all.size + ' 个不同账户编号');
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
