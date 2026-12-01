import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';
const PORT = cdpPort(process.argv[2]);
const EXT = process.argv[3] || 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const b = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const p = await (b.contexts()[0]).newPage();
try {
  await p.goto(`chrome-extension://${EXT}/02/popup.html`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  const info = await p.evaluate(async () => {
    const m = chrome.runtime.getManifest();
    const out = { name: m.name, version: m.version, update_url: m.update_url || null,
      url: chrome.runtime.getURL(''), id: chrome.runtime.id };
    try { out.self = await chrome.management.getSelf(); } catch (e) { out.selfErr = String(e.message || e); }
    return out;
  });
  console.log(JSON.stringify(info, null, 2));
  const hasPairs = await p.evaluate(() => !!document.getElementById('pairs'));
  console.log('02 页面上有 #pairs 吗（不是它的）：', hasPairs);
  const p7 = await (b.contexts()[0]).newPage();
  await p7.goto(`chrome-extension://${EXT}/07/popup.html`, { waitUntil: 'domcontentloaded' });
  await p7.waitForTimeout(1200);
  console.log('07 页面上有 #pairs 吗：', await p7.evaluate(() => !!document.getElementById('pairs')));
  await p7.close();
} finally { await p.close().catch(()=>{}); await b.close().catch(()=>{}); }
