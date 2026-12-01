import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT = 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const b = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const p = await (b.contexts()[0]).newPage();
try {
  await p.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  const out = await p.evaluate((id) => {
    const mgr = document.querySelector('extensions-manager');
    if (!mgr || !mgr.shadowRoot) return { err: '没有 extensions-manager' };
    const list = mgr.shadowRoot.querySelector('extensions-item-list');
    if (!list || !list.shadowRoot) return { err: '没有 item-list' };
    const items = Array.from(list.shadowRoot.querySelectorAll('extensions-item'));
    const hit = items.find((el) => el.getAttribute('id') === id || (el.data && el.data.id === id));
    if (!hit) return { err: '没找到这个扩展', ids: items.map((e) => e.getAttribute('id')) };
    const sr = hit.shadowRoot;
    const txt = sr ? sr.textContent.replace(/\s+/g, ' ').slice(0, 600) : '';
    /* 开发者模式下的「来源」字段常常带完整路径 */
    const srcEl = sr && (sr.querySelector('#source') || sr.querySelector('.source') || sr.querySelector('#load-path'));
    return { txt, source: srcEl ? srcEl.textContent.trim() : null, data: hit.data ? Object.keys(hit.data) : null };
  }, EXT);
  console.log(JSON.stringify(out, null, 2));
} finally { await p.close().catch(()=>{}); await b.close().catch(()=>{}); }
