/* 01 导出器 · 高级区改版（多语言置顶 + 低频折叠）的实机检查
   起真 Chromium 装扩展 → 打开 workbench.html → 展开高级区 → 断言顺序 / 折叠块 / 跳转胶囊
   → 截图存 docs/screenshots/

   跑法：node tools/verify-adv-layout.mjs
*/
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(EXT, 'docs', 'screenshots');

function extensionId(dir) {
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const hex = createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}
function findChromium() {
  const c = [
    process.env.CHROME_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome for Testing', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  return c.find((p) => fs.existsSync(p)) || null;
}
const CHROME = findChromium();
if (!CHROME) { console.error('✗ 找不到 Chromium'); process.exit(1); }

let failures = 0;
const record = (n, p, d = '') => { p ? console.log('  ✓ ' + n) : (failures++, console.log('  ✗ ' + n + (d ? ' → ' + d : ''))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method) this.events.push(m);
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('连不上 ' + url)), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('超时 ' + method)); } }, 15000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  errors() {
    return this.events.filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  }
}

const EXT_ID = extensionId(EXT);
let child;

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-adv-'));
  const port = 9600 + Math.floor(Math.random() * 200);
  child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `--load-extension=${EXT}`, `--remote-debugging-port=${port}`, 'about:blank'],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  let version = null;
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { version = await r.json(); break; } } catch {}
    await sleep(200);
  }
  if (!version) throw new Error('CDP 没起来');
  const browser = await CDP.connect(version.webSocketDebuggerUrl);
  await sleep(500);
  const t = await browser.send('Target.createTarget', { url: `chrome-extension://${EXT_ID}/01/workbench.html` });
  let target;
  for (let i = 0; i < 80; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((x) => x.id === t.targetId);
    if (target?.webSocketDebuggerUrl) break;
    await sleep(100);
  }
  const page = await CDP.connect(target.webSocketDebuggerUrl);
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 980, deviceScaleFactor: 2, mobile: false });
  await sleep(1200);

  await page.evaluate(`(() => { const b = document.getElementById('advToggle'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); const body = document.getElementById('advBody'); body.classList.remove('hidden'); document.getElementById('advToggle').classList.add('open'); return true; })()`);
  await sleep(500);

  const info = await page.evaluate(`(() => {
    const body = document.getElementById('advBody');
    const secs = [...body.querySelectorAll('.adv-sec')].map((s) => ({ id: s.id, title: (s.querySelector('.adv-sec-hd') || {}).textContent || '' }));
    const folds = [...body.querySelectorAll('details.adv-fold')].map((d) => ({
      open: d.open,
      title: (d.querySelector('summary') || {}).textContent || '',
      keys: [...d.querySelectorAll('[data-adv]')].map((el) => el.dataset.adv)
    }));
    const nav = [...document.querySelectorAll('#advNav .adv-nav-i')].map((b) => b.dataset.jump);
    return {
      secs, folds, nav,
      navSticky: getComputedStyle(document.querySelector('.adv-nav')).position,
      firstSec: secs[0] && secs[0].id,
      dataAdvCount: body.querySelectorAll('[data-adv]').length,
      langPin: !!document.getElementById('langPin'),
      copyUrls: (document.getElementById('copyUrls') || {}).value || '',
      hiddenFieldsStillInDom: ['mediaMap', 'copyUrls', 'langPool', 'linkPairs'].every((id) => !!document.getElementById(id))
    };
  })()`);

  record('高级区第一段是多语言', info.firstSec === 'secLang', JSON.stringify(info.secs.map((s) => s.id)));
  /* 用户口径：高级选项里只留「多语言 / 链接 / 素材」，系列·广告组·广告三段已经删掉 */
  record('三段顺序：多语言→链接→素材',
    info.secs.map((s) => s.id).join(',') === 'secLang,secLink,secMedia',
    info.secs.map((s) => s.id).join(','));
  record('低频块折叠了 2 个（文案 / 素材）',
    info.folds.length === 2, String(info.folds.length));
  record('折叠块默认收起（没有任何非默认值时）',
    info.folds.every((f) => f.open === false), JSON.stringify(info.folds.map((f) => f.open)));
  record('跳转胶囊 3 个且顺序对得上',
    info.nav.join(',') === 'secLang,secLink,secMedia', info.nav.join(','));
  record('胶囊是 sticky 的', info.navSticky === 'sticky', info.navSticky);
  record('data-adv 控件都还在（≥6 个）', info.dataAdvCount >= 6, String(info.dataAdvCount));
  record('折叠起来的控件仍在 DOM 里（回填/导出不受影响）', info.hiddenFieldsStillInDom === true);
  record('四条文案源仍在 textarea 里', info.copyUrls.split('\n').filter(Boolean).length === 4, info.copyUrls);

  /* 跳转胶囊真的会滚 */
  const before = await page.evaluate(`document.getElementById('secLink').getBoundingClientRect().top`);
  await page.evaluate(`(() => { document.querySelector('#advNav [data-jump="secLink"]').click(); return true; })()`);
  await sleep(900);
  const after = await page.evaluate(`document.getElementById('secLink').getBoundingClientRect().top`);
  const vh = await page.evaluate(`window.innerHeight`);
  record('点「链接」胶囊会把那一段送到视野里', after < before && after < vh,
    Math.round(before) + ' → ' + Math.round(after) + '（视口 ' + vh + '）');

  /* 折叠块里有非默认值时要自动展开：把素材引用改成 clear，再同步一次 */
  await page.evaluate(`(() => {
    const sel = document.querySelector('[data-adv="mediaRefs"]');
    sel.value = 'clear';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(600);
  const mediaOpen = await page.evaluate(`(() => { const d = document.querySelector('#secMedia details.adv-fold'); return d ? d.open : null; })()`);
  record('素材块里出现非默认值时自动展开', mediaOpen === true, String(mediaOpen));

  const shot = path.join(SHOT_DIR, '20261104-adv-layout.png');
  await page.evaluate(`document.getElementById('advBody').scrollIntoView({ block: 'start' }); true`);
  await sleep(300);
  const r = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(shot, Buffer.from(r.data, 'base64'));
  console.log('  截图：' + shot);

  const errs = page.errors();
  record('页面没有未捕获异常', errs.length === 0, errs.join(' | ').slice(0, 300));
}

try { await main(); }
catch (e) { failures++; console.error('✗ 脚本出错：' + (e && e.stack || e)); }
finally {
  try { child && child.kill(); } catch {}
  console.log(failures ? `\n✗ ${failures} 项失败` : '\n✅ 全部通过');
  process.exit(failures ? 1 : 0);
}
