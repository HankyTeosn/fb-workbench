import { chromium } from 'playwright';
const PORT = process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : '57151';
const EXT = 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const ctx = browser.contexts()[0];
const p = await ctx.newPage();
try {
  await p.goto(`chrome-extension://${EXT}/07/popup.html`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  const r = await p.evaluate(() => {
    const src = Array.from(document.scripts).map((s) => s.src).join(',');
    const html = document.documentElement.innerHTML;
    return {
      hasUsedWrap: !!document.getElementById('usedWrap'),
      usedTitle: (document.getElementById('usedTitle') || {}).textContent,
      hasCopyUsed: !!document.getElementById('copyUsedBtn'),
      hasCheckUsed: !!document.getElementById('checkUsedBtn'),
      pairCount: (document.getElementById('pairCount') || {}).textContent,
      scripts: src,
    };
  });
  console.log(JSON.stringify(r, null, 2));
  // 再看 popup.js 里是否含新函数
  const js = await p.evaluate(async () => {
    const resp = await fetch('popup.js');
    const t = await resp.text();
    return { hasApplyUsedCards: /function applyUsedCards\(/.test(t), hasOldFromRows: /applyUsedFromRows/.test(t) };
  });
  console.log(JSON.stringify(js, null, 2));
} finally {
  await p.close().catch(() => {});
  await browser.close().catch(() => {});
}
