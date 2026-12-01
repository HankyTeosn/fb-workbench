/* 验证「模板卡片名」和「真正建到户里的预设名」是不是已经统一：
   老的档案里 name='9527' 但 preset.name='123'，跑批的时候会一直报「已有同名预设 123」。
   这里在真实扩展页上写一份这种老数据、刷新、再读回来，看 preset.name 有没有被拉齐成 9527。
   写完立刻恢复原来的模板数组，不留痕迹。

   用法：node tools/pw-m02-preset.mjs [--port 9352] */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const PORT = cdpPort(arg('port', ''));
const EXT_ID = arg('ext', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const POPUP = `chrome-extension://${EXT_ID}/02/popup.html`;
const KEY = 'm02.layoutTemplates';

const results = [];
const record = (name, ok, extra) => {
  results.push({ name, ok });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' → ' + extra : ''));
};

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const ctx = browser.contexts()[0];

/* 扩展改完源码不重载就还是旧逻辑，先踢一下 */
if (argv.indexOf('--reload') >= 0) {
  const kick = await ctx.newPage();
  try {
    await kick.goto(POPUP, { waitUntil: 'domcontentloaded' });
    await kick.evaluate(() => { try { chrome.runtime.reload(); } catch (e) {} });
  } catch (e) { /* 页面会随重载失效，正常 */ }
  await kick.close().catch(() => {});
  await new Promise((r) => setTimeout(r, 10000));
  console.log('已请求扩展重载');
}

const page = await ctx.newPage();
page.setDefaultTimeout(60000);
page.on('pageerror', (e) => console.log('  [页面报错] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('  [console] ' + m.text()); });

let backup = null;
try {
  await page.goto(POPUP, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  backup = await page.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k] || null), KEY);
  console.log('原有模板 ' + (backup ? backup.length : 0) + ' 个（跑完会原样恢复）');

  /* 造一份老大那种老数据：卡片名 9527，预设名还是 123 */
  const seeded = (backup || []).concat([{
    id: 'tpl_verify_' + Date.now(),
    name: '9527',
    accountId: '3070884203271704',
    savedAt: Date.now(),
    preset: { name: '123', columns: [{ column_id: 'name' }, { column_id: 'spend' }] },
    customMetrics: []
  }]);
  await page.evaluate(([k, v]) => chrome.storage.local.set({ [k]: v }), [KEY, seeded]);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  const after = await page.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k] || []), KEY);
  const mine = after.find((t) => t && t.name === '9527');
  record('老数据里 name=9527 / preset.name=123 的模板还在', !!mine, mine ? '' : '没找到');
  record('刷新后 preset.name 被拉齐成 9527', !!mine && mine.preset && mine.preset.name === '9527',
    mine && mine.preset ? mine.preset.name : '');
  record('其它模板的 preset.name 也跟卡片名一致',
    after.every((t) => !t || !t.preset || !t.name || t.preset.name === t.name),
    after.filter((t) => t && t.preset && t.name && t.preset.name !== t.name).map((t) => t.name + '/' + t.preset.name).join(',') || '');

  const shown = await page.evaluate(() => Array.from(document.querySelectorAll('.tpl .t-name')).map((e) => e.textContent));
  record('卡片上显示的是 9527', shown.indexOf('9527') >= 0, shown.join(' | '));

  const build = await page.evaluate(() => window.__m02Build || null);
  record('页面加载的是改过的那份 popup.js', build === 'preset-sync-1', String(build));

  const diag = await page.evaluate(async () => {
    const s = await chrome.storage.local.get('m02.layoutTemplates');
    const arr = s['m02.layoutTemplates'] || [];
    return {
      cards: document.querySelectorAll('.tpl').length,
      tplCount: (document.getElementById('tplCount') || {}).textContent,
      rows: arr.map((t) => [t && t.name, t && t.preset && t.preset.name]
        .concat([!!(t && t.preset && t.name && t.preset.name !== t.name)]))
    };
  });
  console.log('  诊断：卡片 ' + diag.cards + ' 张，tplCount=' + diag.tplCount);
  console.log('  诊断：storage 每项 [name, preset.name, 需修正] = ' + JSON.stringify(diag.rows));
} finally {
  try {
    await page.evaluate(([k, v]) => chrome.storage.local.set({ [k]: v }), [KEY, backup || []]);
  } catch (e) { /* 页面已经关了就算 */ }
  await page.close().catch(() => {});
  await browser.close().catch(() => {});
}

const bad = results.filter((x) => !x.ok);
console.log(bad.length ? `✗ ${bad.length} 项失败` : '✅ 预设名已统一（原有模板已恢复）');
process.exit(bad.length ? 1 : 0);
