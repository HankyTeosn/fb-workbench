import { chromium } from 'playwright';
const b = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.CDP_PORT || 9352}`, { timeout: 120000 });
const p = await (b.contexts()[0]).newPage();
p.on('pageerror', e => console.log('[pageerror]', e.message));
try {
  const r = await p.goto("chrome-extension://fnggmnngggdnhjjbjchfpkefcfoipepb/02/popup.html", { waitUntil: 'domcontentloaded' });
  console.log('状态码', r && r.status(), 'url', p.url());
  await p.waitForTimeout(1500);
  const info = await p.evaluate(() => ({
    scripts: Array.from(document.scripts).map(s => s.src),
    build: typeof window.__m02Build === 'undefined' ? 'undefined' : window.__m02Build,
    title: document.title,
    hasTplList: !!document.getElementById('tplList'),
    bodyStart: (document.body.innerText || '').slice(0, 80)
  }));
  console.log(JSON.stringify(info, null, 2));
} finally { await p.close().catch(()=>{}); await b.close().catch(()=>{}); }
