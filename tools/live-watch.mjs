/* 绑卡全过程监视：一边读插件侧边栏的日志，一边盯账单页的弹窗/付款方式列。
 * 日志里一出现「✗ / ⚠ / 待确认 / 失败」就立刻把现场（弹窗结构 + 目标行）抓下来存盘。
 *
 * 只读，不点任何东西。Ctrl+C 结束。
 *
 *   node tools/live-watch.mjs --port 9352
 *   node tools/live-watch.mjs --port 9352 --account 1900000000000063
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(method + ' 超时')); } }, 8000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

/* 侧边栏里的日志：每条一个子节点 */
const READ_LOG = `(() => {
  const box = document.querySelector('#bindLog');
  if (!box) return null;
  return Array.from(box.children).map((n) => (n.innerText || n.textContent || '').replace(/\\s+/g, ' ').trim()).filter(Boolean);
})()`;

/* 账单页现场：弹窗标题、有没有卡表单、目标行的付款方式 */
const probePage = (want) => `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  const dlgs = Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(vis);
  const out = { url: location.href, dialogs: [], cardInputs: 0, row: null, at: new Date().toISOString() };
  out.cardInputs = Array.from(document.querySelectorAll('input')).filter((i) => vis(i) && /card|卡号|cvv|安全码|expir|有效/i.test((i.name || '') + (i.placeholder || '') + (i.getAttribute('aria-label') || '') + (i.autocomplete || ''))).length;
  for (const d of dlgs) {
    const t = norm(d.innerText).slice(0, 400);
    out.dialogs.push({ label: d.getAttribute('aria-label') || '', head: t.slice(0, 60), text: t, buttons: Array.from(d.querySelectorAll('[role="button"],button')).map((b) => norm(b.innerText || b.getAttribute('aria-label'))).filter(Boolean).slice(0, 12) });
  }
  const want = ${JSON.stringify(want)};
  if (want) {
    for (const tr of document.querySelectorAll('tbody tr,[role="row"]')) {
      if (!vis(tr)) continue;
      const txt = tr.textContent || '';
      if (!(txt.match(/\\d{6,}/g) || []).some((n) => n === want)) continue;
      out.row = { text: norm(tr.innerText).slice(0, 200), cells: Array.from(tr.querySelectorAll('[role="cell"],[role="gridcell"],td')).map((c) => norm(c.innerText)).filter(Boolean) };
      break;
    }
  }
  return out;
})()`;

const BAD = /✗|⚠|待确认|失败|绑错|没找到|超时/;

(async () => {
  const targets = await (await fetch(BASE + '/json/list')).json();
  const side = targets.find((t) => /^chrome-extension:\/\//.test(t.url) && /全能工作台/.test(t.title))
    || targets.find((t) => /^chrome-extension:\/\//.test(t.url) && /popup\.html/.test(t.url));
  if (!side) throw new Error('找不到插件侧边栏标签 —— 先把插件侧边栏打开');
  let page = targets.find((t) => /business\.facebook\.com\/.*billing_hub/.test(t.url));
  console.log('侧边栏：' + side.title);
  console.log('账单页：' + (page ? page.title : '（没找到，只盯日志）'));

  const c1 = await CDP.connect(side.webSocketDebuggerUrl);
  await c1.send('Runtime.enable');
  const c2 = page ? await CDP.connect(page.webSocketDebuggerUrl) : null;
  if (c2) await c2.send('Runtime.enable');

  let seen = 0;
  let lastDigest = '';
  let n = 0;
  const outDir = path.join(ROOT, 'tmp');
  fs.mkdirSync(outDir, { recursive: true });

  console.log('\n开始盯屏（只读）。Ctrl+C 结束。\n');
  for (;;) {
    await sleep(1000);
    n++;
    const lines = await c1.eval(READ_LOG).catch(() => null);
    if (Array.isArray(lines)) {
      for (const ln of lines.slice(seen)) {
        console.log(`[${new Date().toLocaleTimeString('zh-CN')}] ${ln}`);
        if (BAD.test(ln)) {
          const snap = { log: ln, when: new Date().toISOString() };
          try { snap.page = c2 ? await c2.eval(probePage(WANT)) : null; } catch (e) { snap.pageError = e.message; }
          const f = path.join(outDir, `live-bad-${Date.now()}.json`);
          fs.writeFileSync(f, JSON.stringify(snap, null, 2), 'utf8');
          console.log(`    ↳ 现场已存：${f}`);
          if (snap.page) {
            for (const d of snap.page.dialogs) console.log(`    ↳ 弹窗「${d.head}」按钮：${d.buttons.join(' / ')}`);
          }
        }
      }
      seen = lines.length;
    }
    /* 每 3 秒打一行页面态，日志不动也能看出卡在哪一屏 */
    if (c2 && n % 3 === 0) {
      try {
        const p = await c2.eval(probePage(WANT));
        const digest = JSON.stringify({ d: p.dialogs.map((d) => d.head), card: p.cardInputs, row: p.row && p.row.cells });
        if (digest !== lastDigest) {
          lastDigest = digest;
          const dHead = p.dialogs.length ? p.dialogs.map((d) => d.head).join(' | ') : '无弹窗';
          console.log(`    · 页面：${dHead}${p.cardInputs ? ' ｜ 卡表单已开' : ''}${p.row ? ' ｜ 目标行：' + p.row.cells.join(' / ') : ''}`);
        }
      } catch (e) { /* 导航瞬间读不到，下一次再来 */ }
    }
  }
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
