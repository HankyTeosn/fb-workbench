/* 真 Chromium 扩展：开关默认/开关动作、混合类型隔离、XLSX导出与重开恢复。全离线夹具。 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { chromium } = require(path.join(os.homedir(), '.codex/tools/web-video/node_modules/@playwright/test'));

async function main() {
  const root = path.resolve(__dirname, '..');
  const Eroot = { TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView };
  vm.createContext(Eroot);
  for (const f of fs.readFileSync(path.join(root, '01/lib/engine/index.txt'), 'utf8').split(/\r?\n/).filter(s => s && !s.startsWith('#'))) {
    vm.runInContext(fs.readFileSync(path.join(root, '01/lib/engine', f), 'utf8'), Eroot);
  }
  const headers = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name',
    'Default Language', 'Additional Language 1', 'Product Set ID', 'Video ID', 'Video Thumbnail URL',
    'Additional Video 1 ID', 'Additional Video 1 Thumbnail URL', 'Body', 'Additional Body 1'];
  const kinds = [['', '', ''], ['English', '', ''], ['English', 'French', ''], ['', '', 'p:1'], ['English', 'French', 'p:2'], ['', 'French', '']];
  const rows = kinds.map(([a, b, cat], i) => ['cg:' + i, 'C' + i, 'as:' + i, 'S' + i, 'a:' + i, 'A' + i,
    a, b, cat, String(100000000000000 + i), 'https://old.test/' + i,
    b ? String(200000000000000 + i) : '', b ? 'https://old.test/extra/' + i : '', '原正文' + i, b ? 'Texte ' + i : '']);
  const data = Buffer.from(Eroot.FBAdCleaner.buildXlsx(headers, rows));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const id = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)]
    .map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-media-toggle-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || path.join(process.env.LOCALAPPDATA, 'Chromium/Application/chrome.exe'),
    headless: true, acceptDownloads: true, viewport: { width: 1440, height: 1000 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`chrome-extension://${id}/01/workbench.html`);
    await page.locator('#fileInput').setInputFiles({ name: 'mixed.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: data });
    await page.waitForFunction(() => FBWorkbench.state.result?.rows.length === 6);
    if (!await page.locator('#advBody').isVisible()) await page.locator('#advToggle').click();
    const fold = page.locator('details').filter({ has: page.locator('#mediaPool') });
    if (!await fold.evaluate(el => el.open)) await fold.locator('summary').first().click();
    const snapshot = () => page.evaluate(() => JSON.parse(JSON.stringify(FBWorkbench.state.result)));
    const original = await snapshot();
    const videos = ['900000000000001', '900000000000002', '900000000000003'];
    await page.locator('#mediaPool').fill(videos.join('\n'));
    await page.waitForFunction(() => document.getElementById('mediaPoolHint').textContent.includes('3 视频'));
    await page.locator('#mediaOnlyEmpty').uncheck();
    await page.locator('[data-adv="mediaRefs"]').selectOption('keep');
    assert.equal(await page.locator('#mediaRandom').isChecked(), false);
    assert.deepEqual((await snapshot()).rows, original.rows);
    assert.match(await page.locator('#mediaAssignHint').textContent(), /已关闭/);
    await page.locator('label[for="mediaRandom"]').click();
    await page.waitForFunction(() => FBWorkbench.state.result.mediaRandom === 1);
    const on = await snapshot();
    for (const ri of [0, 1, 3, 4, 5]) assert.deepEqual(on.rows[ri], original.rows[ri], '排除行被改：' + ri);
    assert.ok(videos.includes(on.rows[2][9]));
    assert.ok(videos.includes(on.rows[2][11]));
    assert.equal(on.rows[2][10], ''); assert.equal(on.rows[2][12], '');
    assert.equal(on.rows[2][13], rows[2][13]); assert.equal(on.rows[2][14], rows[2][14]);
    const downloading = page.waitForEvent('download');
    await page.locator('#btnExport').click(); await page.locator('#modalOk').click();
    const download = await downloading;
    const bytes = [...fs.readFileSync(await download.path())];
    const readback = await page.evaluate(async input => FBAdCleaner.parseXlsx(new Uint8Array(input)), bytes);
    assert.deepEqual(readback, { headers: on.headers, rows: on.rows });
    await page.locator('label[for="mediaRandom"]').click();
    await page.waitForFunction(() => FBWorkbench.state.result.mediaRandom === 0);
    assert.deepEqual((await snapshot()).rows, original.rows);
    await page.locator('label[for="mediaRandom"]').click();
    await page.waitForFunction(() => FBWorkbench.state.result.mediaRandom === 1);
    await page.reload();
    await page.waitForFunction(() => !!window.FBWorkbench && document.getElementById('mediaPool').value.includes('900000000000001'));
    assert.equal(await page.locator('#mediaRandom').isChecked(), false);
    await page.locator('#fileInput').setInputFiles({ name: 'mixed.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: data });
    await page.waitForFunction(() => FBWorkbench.state.result?.rows.length === 6);
    assert.deepEqual((await snapshot()).rows, original.rows);
    assert.deepEqual(errors, []);
    console.log('PASS Chromium: pool does not enable randomization; real toggle only changes non-catalog multilingual row; off restores source; XLSX download matches; reload retains pool with toggle off; 0 page errors.');
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });
