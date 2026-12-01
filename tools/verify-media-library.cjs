/* 真扩展、真Chromium、真storage与抓取脚本，BM响应仅使用本地夹具。 */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { chromium } = require(path.join(os.homedir(), '.codex/tools/web-video/node_modules/@playwright/test'));

async function main() {
  const root = path.resolve(__dirname, '..');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));
  const id = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)]
    .map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'fb-library-ui-'));
  const url = `chrome-extension://${id}/01/workbench.html`;
  const folderA = '123456789012345', folderB = '123456789012346', folderC = '123456789012347';
  const videoA = '711111111111111', videoB = '722222222222222';
  const errors = [];
  const launch = () => chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || path.join(process.env.LOCALAPPDATA, 'Chromium/Application/chrome.exe'),
    headless: true, acceptDownloads: true, viewport: { width: 1440, height: 1000 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  let context = await launch();
  try {
    await context.route('https://business.facebook.com/**', async route => {
      if (route.request().resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>BM fixture</title><p>local fixture</p>' });
      const params = new URLSearchParams(route.request().postData() || '');
      const variables = JSON.parse(params.get('variables') || '{}');
      const fid = variables.folder_id;
      const assets = fid === folderA
        ? [{ hash: 'a'.repeat(32), name: 'A' }, { hash: 'c'.repeat(32), name: 'shared' }, { __typename: 'Video', id: videoA, title: 'A-video' }, { __typename: 'Image', id: '999999999999999' }]
        : fid === folderB ? [{ image_hash: 'b'.repeat(32), name: 'B' }, { hash: 'c'.repeat(32), name: 'shared' }, { video_id: videoB, title: 'B-video' }]
        : [{ hash: 'e'.repeat(32), name: 'unscoped' }];
      await route.fulfill({ contentType: 'text/plain', body: 'for (;;);' + JSON.stringify({ data: { assets } }) + '\n' + JSON.stringify({ data: { done: true } }) });
    });
    const bm = await context.newPage();
    await bm.goto(`https://business.facebook.com/asset_library/?object_id=${folderA}`);
    // 首屏与跨文件夹响应先于工作台打开，检验MAIN缓存与重复素材归属。
    for (const folder of [folderA, folderB, '']) {
      await bm.evaluate(async fid => {
        const body = new URLSearchParams({ doc_id: '999999999999999', variables: JSON.stringify(fid ? { folder_id: fid } : { business_id: '888888888888888' }) });
        await (await fetch('/api/graphql/', { method: 'POST', body })).text();
      }, folder);
    }
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => !!window.FBWorkbench);
    if (!await page.locator('#advBody').isVisible()) await page.locator('#advToggle').click();
    const fold = page.locator('details').filter({ has: page.locator('#mediaPool') });
    if (!await fold.evaluate(el => el.open)) await fold.locator('summary').first().click();
    await page.locator('#mediaCapture').click();
    await page.waitForFunction(() => document.getElementById('mediaCaptureHint').textContent.includes('已采集 2 图 / 1 视频'));
    assert.match(await page.locator('#mediaLibraryPreview').textContent(), new RegExp('a'.repeat(32)));
    assert.doesNotMatch(await page.locator('#mediaLibraryPreview').textContent(), new RegExp('b'.repeat(32) + '|' + 'e'.repeat(32)));
    await page.locator('#mediaPresetName').fill('测试素材库');
    await page.locator('#mediaPresetSave').click();
    await page.waitForFunction(() => FBWorkbench.state.mediaLibrary.presets.length === 1);
    const savedA = await page.evaluate(() => chrome.storage.local.get('m01.mediaLibrary').then(r => r['m01.mediaLibrary']));
    assert.deepEqual(savedA.presets[0].images, ['a'.repeat(32), 'c'.repeat(32)]);
    assert.deepEqual(savedA.presets[0].videos, [videoA]);
    assert.equal(savedA.presets[0].source.folderId, folderA);
    await page.reload();
    await page.waitForFunction(() => FBWorkbench.state.mediaLibrary.presets.length === 1 && document.getElementById('mediaPoolHint').textContent.includes('2 图 / 1 视频'));
    if (!await page.locator('#advBody').isVisible()) await page.locator('#advToggle').click();
    if (!await fold.evaluate(el => el.open)) await fold.locator('summary').first().click();
    await page.locator('#mediaCaptureFolder').fill(folderB);
    await page.locator('#mediaCapture').click();
    await page.waitForFunction(() => document.getElementById('mediaCaptureHint').textContent.includes('文件夹 123456789012346 已采集'));
    assert.deepEqual(await page.evaluate(() => chrome.storage.local.get('m01.mediaLibrary').then(r => r['m01.mediaLibrary'])), savedA);
    assert.match(await page.locator('#mediaLibraryPreview').textContent(), new RegExp('b'.repeat(32)));
    assert.doesNotMatch(await page.locator('#mediaLibraryPreview').textContent(), new RegExp('a'.repeat(32)));
    await page.locator('#mediaPresetUpdate').click();
    await page.waitForFunction(() => FBWorkbench.state.mediaLibrary.presets[0].source.folderId === '123456789012346');
    const savedB = await page.evaluate(() => chrome.storage.local.get('m01.mediaLibrary').then(r => r['m01.mediaLibrary']));
    assert.deepEqual(savedB.presets[0].images, ['b'.repeat(32), 'c'.repeat(32)]);
    assert.deepEqual(savedB.presets[0].videos, [videoB]);
    await page.locator('#mediaCaptureFolder').fill(folderC);
    await page.locator('#mediaCapture').click();
    await page.waitForFunction(() => document.getElementById('mediaCaptureHint').textContent.startsWith('没抓到'));
    assert.deepEqual(await page.evaluate(() => chrome.storage.local.get('m01.mediaLibrary').then(r => r['m01.mediaLibrary'])), savedB);
    assert.match(await page.locator('#mediaLibraryPreview').textContent(), new RegExp(videoB));
    // 模拟storage写入拒绝，证明失败不会覆盖已保存快照。
    await page.evaluate(() => {
      window.__realStorageSet = chrome.storage.local.set;
      chrome.storage.local.set = function (value, callback) {
        if (!Object.hasOwn(value, 'm01.mediaLibrary')) return __realStorageSet.call(chrome.storage.local, value, callback);
        const descriptor = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError');
        Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, get: () => ({ message: 'fixture storage rejected' }) });
        callback();
        if (descriptor) Object.defineProperty(chrome.runtime, 'lastError', descriptor); else delete chrome.runtime.lastError;
      };
    });
    await page.locator('#mediaPool').fill('733333333333333');
    await page.locator('#mediaPresetUpdate').click();
    await page.getByText('保存失败：fixture storage rejected', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => chrome.storage.local.get('m01.mediaLibrary').then(r => r['m01.mediaLibrary'])), savedB);
    await page.evaluate(() => { chrome.storage.local.set = __realStorageSet; });
    await context.close();
    context = await launch();
    const reopened = await context.newPage();
    reopened.on('pageerror', e => errors.push(e.message));
    await reopened.goto(url);
    await reopened.waitForFunction(() => FBWorkbench.state.mediaLibrary.presets.length === 1 && document.getElementById('mediaPoolHint').textContent.includes('2 图 / 1 视频'));
    assert.match(await reopened.locator('#mediaLibraryPreview').textContent(), new RegExp(videoB));
    assert.doesNotMatch(await reopened.locator('#mediaLibraryPreview').textContent(), /733333333333333/);
    const fixture = await reopened.evaluate(() => {
      const E = FBAdCleaner;
      const h = ['Campaign Name', 'Ad Set Name', 'Ad Name', ...[0, 1, 3].flatMap(s => E.slotBundleColumns(s))];
      const r = h.map(() => '');
      r[0] = 'test'; r[1] = 'set'; r[2] = 'ad';
      [0, 1, 3].forEach((s, i) => {
        const c = E.slotBundleColumns(s);
        r[h.indexOf(c[0])] = ['English', 'French', 'Portuguese'][i];
        r[h.indexOf(c[4])] = ['https://en.example/', 'https://fr.example/', 'https://pt.example/'][i];
        r[h.indexOf(c[6])] = i ? String(811111111111111n + BigInt(i)) : '';
        r[h.indexOf(c[7])] = i ? 'old-thumb-' + i : '';
        r[h.indexOf(c[8])] = i ? '' : 'd'.repeat(32);
      });
      return [...E.buildXlsx(h, [r])];
    });
    await reopened.locator('#fileInput').setInputFiles({ name: 'mixed-types.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(fixture) });
    await reopened.waitForFunction(() => FBWorkbench.state.result?.rows.length === 1);
    if (!await reopened.locator('#advBody').isVisible()) await reopened.locator('#advToggle').click();
    const mediaFold = reopened.locator('details').filter({ has: reopened.locator('#mediaPool') });
    if (!await mediaFold.evaluate(el => el.open)) await mediaFold.locator('summary').first().click();
    await reopened.locator('#mediaOnlyEmpty').uncheck();
    await reopened.locator('#langPin').selectOption('Portuguese');
    await reopened.locator('[data-adv="mediaRefs"]').selectOption('keep');
    const checked = await reopened.evaluate(() => {
      const s = FBWorkbench.state, p = s.result, r = p.rows[0], h = p.headers;
      return { image: r[h.indexOf('Image Hash')], blankVideo: r[h.indexOf('Video ID')],
        video: r[h.indexOf('Additional Video 1 ID')], blankImage: r[h.indexOf('Additional Image 1 Hash')],
        pinned: FBAdCleaner.slotBundleIndexes(h, 3).every(c => r[c.index] === s.rows[0][c.index]), rows: p.rows, headers: h };
    });
    assert.ok(['b'.repeat(32), 'c'.repeat(32)].includes(checked.image));
    assert.equal(checked.blankVideo, ''); assert.equal(checked.video, videoB); assert.equal(checked.blankImage, ''); assert.equal(checked.pinned, true);
    const downloaded = reopened.waitForEvent('download');
    await reopened.locator('#btnExport').click(); await reopened.locator('#modalOk').click();
    const download = await downloaded;
    assert.equal(await download.failure(), null);
    const content = [...await fs.readFile(await download.path())];
    const readback = await reopened.evaluate(data => FBAdCleaner.parseXlsx(new Uint8Array(data)), content);
    assert.deepEqual(readback.headers, checked.headers);
    assert.deepEqual(readback.rows.map(r => checked.headers.map((_, i) => r[i] ?? '')), checked.rows);
    await reopened.setViewportSize({ width: 400, height: 900 });
    assert.equal(await reopened.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    console.log('PASS 按文件夹隔离、首屏缓存、分行JSON、Video节点ID、同素材跨文件夹归属、无归属响应忽略');
    console.log('PASS 素材库保存/手动更新/真实浏览器重启恢复，采集失败与存储拒绝均保留旧库');
    console.log('PASS 混合素材按原类型随机、固定版完整保留、真实导出回读、400px布局、页面异常0');
  } finally { await context.close(); }
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });
