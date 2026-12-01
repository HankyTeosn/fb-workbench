import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT = process.argv[3] || 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const b = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const p = await (b.contexts()[0]).newPage();
try {
  await p.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  const out = await p.evaluate(async (id) => {
    const has = typeof chrome !== 'undefined' && chrome.developerPrivate;
    if (!has) return { ok: false, why: '没有 developerPrivate（这个页面不是 chrome://extensions 主框架）' };
    try {
      await new Promise((res, rej) => {
        chrome.developerPrivate.reload(id, { failQuietly: false }, () => {
          const err = chrome.runtime.lastError;
          err ? rej(new Error(err.message)) : res();
        });
      });
      return { ok: true };
    } catch (e) { return { ok: false, why: String(e.message || e) }; }
  }, EXT);
  console.log(JSON.stringify(out));
} finally { await p.close().catch(()=>{}); await b.close().catch(()=>{}); }
