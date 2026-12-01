import { chromium } from 'playwright';
const b = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.CDP_PORT || 9352}`, { timeout: 120000 });
const p = await (b.contexts()[0]).newPage();
try {
  await p.goto("chrome-extension://fnggmnngggdnhjjbjchfpkefcfoipepb/02/popup.html", { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(800);
  const r = await p.evaluate(async () => {
    const out = {};
    try {
      const res = await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now());
      const t = await res.text();
      out.manifestVersionName = (JSON.parse(t).version_name) || null;
      out.manifestBytes = t.length;
    } catch (e) { out.manifestErr = String(e.message || e); }
    try {
      const res = await fetch(chrome.runtime.getURL('02/popup.js') + '?t=' + Date.now());
      const t = await res.text();
      out.jsHasBuild = t.indexOf('__m02Build') >= 0;
      out.jsBytes = t.length;
    } catch (e) { out.jsErr = String(e.message || e); }
    return out;
  });
  console.log(JSON.stringify(r, null, 2));
} finally { await p.close().catch(()=>{}); await b.close().catch(()=>{}); }
