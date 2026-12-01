const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(path.join(os.homedir(), '.codex/tools/web-video/node_modules/@playwright/test')); }

async function main() {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, 'output/playwright');
  await fs.mkdir(output, { recursive: true });
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));
  const id = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)]
    .map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'fb-media-ui-'));
  const context = await playwright.chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || path.join(process.env.LOCALAPPDATA, 'Chromium/Application/chrome.exe'),
    headless: true, viewport: { width: 1440, height: 1000 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`chrome-extension://${id}/01/workbench.html`);
    await page.locator('#fileInput').setInputFiles(process.env.M06_XLSX_FIXTURE || path.join(os.homedir(), 'Desktop/39V多语言随机.xlsx'));
    await page.waitForFunction(() => window.FBWorkbench?.state.result?.rows.length === 56);
    if (!await page.locator('#advBody').isVisible()) await page.locator('#advToggle').click();
    const fold = page.locator('details').filter({ has: page.locator('#mediaPool') });
    if (!await fold.evaluate(el => el.open)) await fold.locator('summary').first().click();
    const videos = Array.from({ length: 12 }, (_, i) => String(900000000000001n + BigInt(i)));
    await page.locator('#mediaPool').fill(videos.join('\n'));
    await page.waitForFunction(() => document.getElementById('mediaPoolHint').textContent.includes('12 视频'));
    assert.equal(await page.evaluate(() => FBWorkbench.state.result.mediaRandom), 0);
    assert.match(await page.locator('#mediaAssignHint').innerText(), /已关闭/);
    await page.locator('#mediaOnlyEmpty').uncheck();
    await page.locator('[data-adv="mediaRefs"]').selectOption('keep');
    // 随机素材改成显式开关：填池不再自动替换，必须手动打开。
    await page.locator('label.switch-row').filter({ has: page.locator('#mediaRandom') }).click();
    await page.waitForFunction(() => FBWorkbench.state.result.mediaRandom === 56);
    const result = await page.evaluate(() => {
      const p = FBWorkbench.state.result;
      const videoCols = p.headers.map((h, i) => /^(Video ID|Additional Video \d+ ID)$/.test(h) ? i : -1).filter(i => i >= 0);
      const thumbnails = p.headers.map((h, i) => /^(Video Thumbnail URL|Additional Video \d+ Thumbnail URL)$/.test(h) ? i : -1).filter(i => i >= 0);
      return { random: p.mediaRandom, rows: p.rows, headers: p.headers,
        picks: p.rows.map(r => videoCols.map(i => r[i])), oldThumbnails: p.rows.some(r => thumbnails.some(i => r[i])),
        summary: document.getElementById('mediaAssignHint').textContent };
    });
    assert.equal(result.random, 56);
    assert.equal(result.oldThumbnails, false);
    for (const picked of result.picks) {
      assert.equal(picked.length, 10);
      assert.equal(new Set(picked).size, 10);
      assert.ok(picked.every(v => videos.includes(v)));
    }
    // 无关界面重算不能让素材重新洗牌。
    await page.locator('#outName').fill('media-random-offline-fixture');
    await page.locator('#outName').dispatchEvent('change');
    assert.deepEqual(await page.evaluate(() => FBWorkbench.state.result.rows), result.rows);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#btnExport').click();
    await page.locator('#modalOk').click();
    const download = await downloadPromise;
    const artifact = path.join(output, 'media-random-offline-fixture.xlsx');
    await download.saveAs(artifact);
    assert.equal(await download.failure(), null);
    const bytes = [...await fs.readFile(artifact)];
    const exported = await page.evaluate(async data => FBAdCleaner.parseXlsx(new Uint8Array(data)), bytes);
    assert.deepEqual(exported, { headers: result.headers, rows: result.rows });

    await page.locator('#langPin').selectOption('Portuguese');
    const checkPinned = async () => {
      const checked = await page.evaluate(() => {
        const s = FBWorkbench.state;
        const p = s.result;
        const E = FBAdCleaner;
        let preserved = 0, randomized = 0;
        p.rows.forEach((row, ri) => {
          const from = E.pinnedLanguageSlots(s.headers, s.rows[ri], 'Portuguese')[0];
          const to = E.pinnedLanguageSlots(p.headers, row, 'Portuguese')[0];
          if (!from || !to) throw new Error('Fixed language missing');
          const original = E.slotBundleIndexes(s.headers, from.slot).map(c => s.rows[ri][c.index]);
          const current = E.slotBundleIndexes(p.headers, to.slot).map(c => row[c.index]);
          if (JSON.stringify(original) !== JSON.stringify(current)) throw new Error('Fixed bundle changed at row ' + ri);
          preserved++;
          E.findLanguageColumns(p.headers).forEach(slot => {
            if (slot.slot === to.slot || !row[slot.index]) return;
            const cols = E.slotBundleColumns(slot.slot);
            if (!String(row[p.headers.indexOf(cols[6])]).startsWith('9000000000000')) throw new Error('Other video not randomized');
            if (row[p.headers.indexOf(cols[7])]) throw new Error('Old thumbnail remained');
            randomized++;
          });
        });
        return { preserved, randomized, headers: p.headers, rows: p.rows };
      });
      assert.equal(checked.preserved, 56);
      assert.equal(checked.randomized, 504);
      return checked;
    };
    // 语言随机关闭时，固定选择仍保护素材。
    await checkPinned();
    await page.locator('label.switch-row').filter({ has: page.locator('[data-adv="langRandom"]') }).click();
    assert.equal(await page.locator('[data-adv="langRandom"]').isChecked(), true);
    const copyFold = page.locator('details').filter({ has: page.locator('[data-adv="copyRandom"]') });
    if (!await copyFold.evaluate(el => el.open)) await copyFold.locator('summary').first().click();
    await page.locator('label.switch-row').filter({ has: page.locator('[data-adv="copyRandom"]') }).click();
    assert.equal(await page.locator('[data-adv="copyRandom"]').isChecked(), true);
    const pinnedResult = await checkPinned();
    await page.locator('#langReshuffle').click();
    const reshuffled = await checkPinned();
    assert.notDeepEqual(reshuffled.rows, pinnedResult.rows);
    // 清素材引用也必须保留固定语言的原版。
    await page.locator('[data-adv="mediaRefs"]').selectOption('clear');
    assert.equal(await page.evaluate(() => {
      const s = FBWorkbench.state;
      return s.result.rows.every((r, ri) => {
        const source = FBAdCleaner.pinnedLanguageSlots(s.headers, s.rows[ri], 'Portuguese')[0];
        const target = FBAdCleaner.pinnedLanguageSlots(s.headers, r, 'Portuguese')[0];
        return FBAdCleaner.slotBundleIndexes(s.headers, source.slot).every(c => {
          const dest = FBAdCleaner.slotBundleIndexes(s.headers, target.slot).find(d => d.pos === c.pos);
          return !dest || r[dest.index] === s.rows[ri][c.index];
        });
      });
    }), true);
    await page.locator('[data-adv="mediaRefs"]').selectOption('keep');
    const finalPinned = await checkPinned();
    const fixedDownloadPromise = page.waitForEvent('download');
    await page.locator('#btnExport').click();
    await page.locator('#modalOk').click();
    const fixedDownload = await fixedDownloadPromise;
    const fixedPath = path.join(output, 'media-pinned-offline-fixture.xlsx');
    await fixedDownload.saveAs(fixedPath);
    assert.equal(await fixedDownload.failure(), null);
    const fixedReadback = await page.evaluate(async data => FBAdCleaner.parseXlsx(new Uint8Array(data)), [...await fs.readFile(fixedPath)]);
    assert.deepEqual(fixedReadback, { headers: finalPinned.headers, rows: finalPinned.rows });
    await page.locator('#mediaMode').selectOption('bm');
    assert.equal(await page.locator('#mediaOnlyEmpty').isVisible(), true);
    await page.screenshot({ path: path.join(output, 'media-random-verified.png'), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('PASS Playwright 原表上传 → 只补空白0条 → 替换56条/560语言位 → 真实XLSX下载回读一致');
    console.log('PASS 同广告去重、旧封面清理、重算稳定、BM来源可见分配方式、页面异常0');
    console.log('PASS 固定葡萄牙语56版链接/文案/视频/封面逐格保留，其他504语言位素材随机，重洗牌和清列保护，导出回读一致');
  } finally { await context.close(); }
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });
