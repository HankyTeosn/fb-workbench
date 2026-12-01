import { chromium } from 'playwright';
const b = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.CDP_PORT || 9352}`, { timeout: 120000 });
const p = await (b.contexts()[0]).newPage();
try {
  await p.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  const out = await p.evaluate((id) => {
    const mgr = document.querySelector('extensions-manager');
    const list = mgr.shadowRoot.querySelector('extensions-item-list');
    const items = Array.from(list.shadowRoot.querySelectorAll('extensions-item'));
    const hit = items.find((el) => el.data && el.data.id === id);
    return hit ? { path: hit.data.path, pretty: hit.data.prettifiedPath, loc: hit.data.location, state: hit.data.state } : null;
  }, 'fnggmnngggdnhjjbjchfpkefcfoipepb');
  console.log(JSON.stringify(out, null, 2));
} finally { await p.close().catch(()=>{}); await b.close().catch(()=>{}); }
