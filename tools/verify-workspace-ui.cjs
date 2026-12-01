const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(path.join(os.homedir(), '.codex/tools/web-video/node_modules/@playwright/test')); }
const { chromium } = playwright;
const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.FB_UI_ARTIFACTS || path.join(ROOT, 'output/playwright');
const FILE = process.env.M06_XLSX_FIXTURE || path.join(os.homedir(), 'Desktop/39V多语言随机.xlsx');

async function main() {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'manifest.json'), 'utf8'));
  const hash = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32);
  const id = [...hash].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
  await fs.mkdir(OUT, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'fb-workspace-ui-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || path.join(process.env.LOCALAPPDATA, 'Chromium/Application/chrome.exe'), headless: true,
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
    viewport: { width: 400, height: 600 }, acceptDownloads: true,
  });
  const results = { version: manifest.version, environment: 'Playwright + real extension, isolated local profile; no Meta login or remote writes', pages: [], errors: [] };
  context.on('page', p => p.on('pageerror', e => results.errors.push({ page: p.url(), message: e.message })));
  const page = await context.newPage();
  const url = file => `chrome-extension://${id}/${file}`;
  const frame = async () => {
    await page.waitForFunction(() => {
      const f = document.getElementById('moduleFrame');
      return f?.contentDocument?.readyState === 'complete' && f.contentWindow.location.href === f.src && f.contentDocument.body?.children.length > 0;
    });
    const handle = await page.locator('#moduleFrame').elementHandle();
    return handle.contentFrame();
  };
  try {
    await page.goto(url('ui/shell.html'));
    let f = await frame();
    await f.locator('#fileInput').waitFor({ state: 'attached' });
    const start = performance.now();
    await f.locator('#fileInput').setInputFiles(FILE);
    await f.locator('#fileList').getByText('39V多语言随机.xlsx', { exact: false }).first().waitFor({ state: 'attached' });
    const before = await f.locator('#fileList').textContent();
    results.import = { milliseconds: Math.round(performance.now() - start), fileList: before, status: await f.locator('#tbStatus').innerText() };
    await page.screenshot({ path: path.join(OUT, 'popup-export-loaded.png') });
    await page.locator('[data-module=m06]').click();
    await frame();
    await page.locator('[data-module=m01]').click();
    f = await frame();
    const after = await f.locator('#fileList').textContent();
    results.moduleSwitch = { before, after, fileRetained: after.includes('39V多语言随机.xlsx') };
    console.log('FILE_SWITCH', JSON.stringify(results.moduleSwitch));
    assert.equal(results.moduleSwitch.fileRetained, true, '切换模块返回后文件应保留');
    for (const module of ['m01', 'm06', 'm07', 'm02', 'm03', 'm04', 'center', 'm05']) {
      const start = performance.now();
      await page.locator(`[data-module=${module}]`).click();
      f = await frame();
      const metrics = await f.evaluate(() => ({
        width: innerWidth, documentWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        buttons: [...document.querySelectorAll('button')].filter(e => e.getBoundingClientRect().width && e.getBoundingClientRect().height).length,
        text: document.body.innerText.slice(0, 950),
      }));
      results.pages.push({ module, loadMilliseconds: Math.round(performance.now() - start), ...metrics });
      assert.ok(metrics.documentWidth <= metrics.width, module + ' 不应横向溢出：' + metrics.documentWidth + '/' + metrics.width);
      await page.screenshot({ path: path.join(OUT, `popup-${module}.png`) });
    }
    const panel = await context.newPage();
    await panel.goto(url('ui/panel.html'));
    results.panel = [];
    for (const width of [360, 400, 560, 1440]) {
      await panel.setViewportSize({ width, height: 900 });
      const metrics = await panel.evaluate(() => ({
        width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        tabs: [...document.querySelectorAll('[data-panel]')].map(e => ({ text: e.textContent.trim(), width: e.getBoundingClientRect().width, clipped: e.scrollWidth > e.clientWidth })),
      }));
      results.panel.push(metrics);
      assert.equal(metrics.tabs.length, 8, '侧栏能访问全部原有模块');
      assert.ok(metrics.scrollWidth <= width, '侧栏外壳不横向溢出');
      assert.ok(metrics.tabs.every(t => !t.clipped), '模块名称完整显示');
      await panel.screenshot({ path: path.join(OUT, `panel-${width}.png`) });
    }
    const panelFrame = async () => {
      await panel.waitForFunction(() => { const f=document.getElementById('panelFrame'); return f?.contentWindow?.location.href===f.src && f.contentDocument?.readyState==='complete'; });
      return (await panel.locator('#panelFrame').elementHandle()).contentFrame();
    };
    await panel.setViewportSize({ width: 360, height: 900 });
    for (const key of ['ops', 'billing', 'columns', 'library', 'video', 'center', 'tabs']) {
      await panel.locator(`[data-panel=${key}]`).click();
      const pf = await panelFrame();
      const size = await pf.evaluate(() => ({width:innerWidth, scroll:document.documentElement.scrollWidth}));
      assert.ok(size.scroll <= size.width, '窄侧栏 '+key+' 不横向溢出：'+JSON.stringify(size));
    }
    await panel.locator('[data-panel=ops]').click();
    let pf = await panelFrame();
    await pf.locator('[data-tab=import]').click();
    await pf.locator('#fileInput').setInputFiles(FILE);
    await pf.locator('#rebuildCard').waitFor({state:'visible'});
    await pf.locator('#pageId').fill('123456789');
    await panel.locator('[data-panel=billing]').click();
    await panelFrame();
    await panel.locator('[data-panel=ops]').click();
    pf = await panelFrame();
    assert.equal(await pf.locator('#pageId').inputValue(), '123456789', '侧栏切换保留已编辑参数');
    await panel.setViewportSize({ width: 1440, height: 1000 });
    await panel.locator('[data-panel=exporter]').click();
    pf = await panelFrame();
    await pf.locator('#fileInput').setInputFiles(FILE);
    await pf.locator('#fileList').getByText('39V多语言随机.xlsx',{exact:false}).first().waitFor({state:'attached'});
    await panel.screenshot({path:path.join(OUT,'workspace-desktop-loaded.png')});
    await panel.emulateMedia({colorScheme:'dark'});
    await panel.screenshot({path:path.join(OUT,'workspace-desktop-dark.png')});
    const ops = await context.newPage();
    await ops.setViewportSize({ width: 400, height: 900 });
    await ops.goto(url('06/popup.html'));
    await ops.locator('[data-tab=import]').click();
    await ops.locator('#fileInput').setInputFiles(FILE);
    await ops.locator('#rebuildCard').waitFor({ state: 'visible' });
    results.rebuildFile = {
      file: await ops.locator('#fileHint').innerText(), plan: await ops.locator('#planHint').innerText(),
      conc: await ops.locator('#rbConc').inputValue(), liveChildren: await ops.locator('#rbLive').isChecked(),
    };
    await ops.screenshot({ path: path.join(OUT, 'ops-import-real-file.png'), fullPage: true });
    console.log('IMPORT', JSON.stringify(results.import));
    console.log('OPS_FILE', JSON.stringify(results.rebuildFile));
    console.log('LAYOUT', JSON.stringify(results.pages.map(({module,width,documentWidth,loadMilliseconds}) => ({module,width,documentWidth,loadMilliseconds}))));
    console.log('ERRORS', JSON.stringify(results.errors));
    assert.equal(results.errors.length, 0, '扩展页面无未捕获异常');
  } finally {
    await fs.writeFile(path.join(OUT, 'browser-results.json'), JSON.stringify(results, null, 2));
    await context.close();
  }
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });
