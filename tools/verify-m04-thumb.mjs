/* 04 视频下载 · 缩略图与预览的实机验证
   起真 Chromium 装扩展 → 用请求拦截把 https://www.facebook.com 下的假地址换成本地夹具页
   （facebook.com 在 host_permissions 里，脚本才能注入；扩展自身页面不允许被注入）
   → 用 ?tab= 让弹窗扫那一页 → 断言缩略图 / 预览层 / 图标兜底 → 截图存 docs/screenshots/

   跑法：node tools/verify-m04-thumb.mjs
*/
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(EXT, 'docs', 'screenshots');

const POSTER_OG = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%231b6ef3'/%3E%3Cstop offset='1' stop-color='%237c4dff'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='320' height='180' fill='url(%23g)'/%3E%3Ccircle cx='160' cy='90' r='34' fill='rgba(255,255,255,.92)'/%3E%3Cpath d='M148 74l34 16-34 16z' fill='%231b6ef3'/%3E%3C/svg%3E";
const POSTER_V = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='%23f59e0b'/%3E%3Cpath d='M140 70l44 20-44 20z' fill='%23fff'/%3E%3C/svg%3E";

const FIXTURE_WITH_POSTER = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>视频下载夹具 · 有封面</title>
<meta property="og:image" content="${POSTER_OG}">
<style>body{font:14px system-ui;margin:24px;background:#111;color:#eee}</style></head><body>
<h1>夹具页 · 有封面</h1>
<video id="v1" width="320" height="180" controls poster="${POSTER_V}"
  src="https://www.facebook.com/fb-fixture/clip-a.mp4"></video>
<a href="https://www.facebook.com/fb-fixture/playlist-b.m3u8">m3u8</a>
<a href="https://www.facebook.com/fb-fixture/clip-c.mp4">mp4</a>
</body></html>`;

const FIXTURE_NO_POSTER = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>视频下载夹具 · 无封面</title>
<style>body{font:14px system-ui;margin:24px;background:#111;color:#eee}</style></head><body>
<h1>夹具页 · 无封面（走图标兜底）</h1>
<video id="v1" width="320" height="180" controls src="https://www.facebook.com/fb-fixture/clip-d.mp4"></video>
</body></html>`;

function extensionId(dir) {
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const hex = createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome for Testing', 'Application', 'chrome.exe'),
    path.join(os.homedir(), '.cache', 'puppeteer', 'chrome', 'chrome-win64', 'chrome.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

const CHROME = findChromium();
if (!CHROME) {
  console.error('✗ 找不到 Chromium（正式版 Chrome 忽略 --load-extension）');
  process.exit(1);
}

let failures = 0;
const record = (name, pass, detail = '') => {
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
        const hs = this.handlers.get(msg.method);
        if (hs) hs.forEach((h) => { try { h(msg.params); } catch {} });
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上：' + url)), { once: true });
    });
    return new CDP(ws);
  }
  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }
      }, 15000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  errors() {
    return this.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  }
}

const EXT_ID = extensionId(EXT);
const running = [];

async function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-m04-'));
  const port = 9800 + Math.floor(Math.random() * 150);
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    `--load-extension=${EXT}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  running.push(child);
  let version = null;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) { version = await r.json(); break; }
    } catch {}
    await sleep(200);
  }
  if (!version) throw new Error('CDP 没起来');
  const browser = await CDP.connect(version.webSocketDebuggerUrl);
  await sleep(600);
  return { browser, port, profile };
}

async function openPage(session, url) {
  const t = await session.browser.send('Target.createTarget', { url });
  let target;
  for (let i = 0; i < 80; i++) {
    const list = await (await fetch(`http://127.0.0.1:${session.port}/json/list`)).json();
    target = list.find((x) => x.id === t.targetId);
    if (target && target.webSocketDebuggerUrl) break;
    await sleep(100);
  }
  if (!target) throw new Error('页面没打开：' + url);
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(600);
  return cdp;
}

/* 打开一个「facebook.com 域名、内容是我们自己的」夹具页：请求拦截直接回本地 HTML。
   这样扩展的 host_permissions 覆盖它，chrome.scripting 才肯注入 scan.js。 */
async function openFixture(session, url, html) {
  const page = await openPage(session, 'about:blank');
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  const body = Buffer.from(html, 'utf8').toString('base64');
  page.on('Fetch.requestPaused', (p) => {
    page.send('Fetch.fulfillRequest', {
      requestId: p.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
      body,
    }).catch(() => {});
  });
  await page.send('Page.navigate', { url });
  await sleep(1200);
  return page;
}

async function tabIdOf(session, urlPart) {
  const shell = await openPage(session, `chrome-extension://${EXT_ID}/ui/shell.html`);
  return shell.evaluate(`(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => String(x.url || '').includes(${JSON.stringify(urlPart)}));
    return t ? t.id : 0;
  })()`);
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const s = await startBrowser();
  const FIX_URL = 'https://www.facebook.com/fb-fixture-media-test.html';
  const FIX_URL2 = 'https://www.facebook.com/fb-fixture-noposter-test.html';

  console.log('\n[1] 有封面的一页');
  await openFixture(s, FIX_URL, FIXTURE_WITH_POSTER);
  const tabId = await tabIdOf(s, 'fb-fixture-media-test.html');
  record('能定位到夹具标签页', tabId > 0, 'tabId=' + tabId);

  const pop = await openPage(s, `chrome-extension://${EXT_ID}/04/popup.html?tab=${tabId}`);
  await pop.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 760, deviceScaleFactor: 2, mobile: false });
  await sleep(2200);

  const info = await pop.evaluate(`(() => {
    const items = [...document.querySelectorAll('#list .item')];
    return {
      count: items.length,
      thumbs: items.map((el) => {
        const t = el.querySelector('.thumb');
        const img = el.querySelector('.thumb img');
        return {
          hasThumb: !!t,
          hasImg: !!img,
          ph: t ? t.classList.contains('ph') : false,
          title: (el.querySelector('.t') || {}).textContent || '',
          kind: (el.querySelector('.s') || {}).textContent || ''
        };
      }),
      hint: (document.getElementById('scanHint') || {}).textContent || ''
    };
  })()`);
  record('列表渲染出媒体项', info.count > 0, JSON.stringify(info).slice(0, 240));
  record('每一项都有缩略图位', info.thumbs.length > 0 && info.thumbs.every((t) => t.hasThumb));
  record('有封面时贴的是 <img>（不是图标块）', info.thumbs.some((t) => t.hasImg && !t.ph),
    JSON.stringify(info.thumbs.map((t) => ({ img: t.hasImg, ph: t.ph }))));
  record('扫描提示正常', /共 \d+ 个/.test(info.hint), info.hint);

  console.log('\n[2] 点击缩略图 → 预览层');
  await pop.evaluate(`(() => { const t = document.querySelector('#list .thumb'); if (t) t.click(); return true; })()`);
  await sleep(800);
  const pv = await pop.evaluate(`(() => {
    const pv = document.getElementById('pv');
    const v = pv ? pv.querySelector('video') : null;
    const img = pv ? pv.querySelector('.pv-media img') : null;
    return {
      open: !!pv && !pv.classList.contains('hidden'),
      hasVideo: !!v,
      videoSrc: v ? v.getAttribute('src') : '',
      hasPosterImg: !!img,
      note: (pv.querySelector('.pv-note') || {}).textContent || '',
      title: (pv.querySelector('.pv-t') || {}).textContent || ''
    };
  })()`);
  record('预览层打开了', pv.open, JSON.stringify(pv).slice(0, 200));
  record('预览层里有播放器或封面', pv.hasVideo || pv.hasPosterImg, JSON.stringify(pv).slice(0, 200));
  record('预览标题跟着条目走', (pv.title || '').length > 0, pv.title);

  const shotPv = path.join(SHOT_DIR, '20261104-m04-preview.png');
  const rPv = await pop.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(shotPv, Buffer.from(rPv.data, 'base64'));
  console.log('  截图：' + shotPv);

  await pop.evaluate(`document.getElementById('pv').dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
  await sleep(400);
  const closed = await pop.evaluate(`document.getElementById('pv').classList.contains('hidden')`);
  record('点遮罩能关掉预览', closed === true);

  const shot1 = path.join(SHOT_DIR, '20261104-m04-thumb.png');
  const r1 = await pop.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(shot1, Buffer.from(r1.data, 'base64'));
  console.log('  截图：' + shot1);

  console.log('\n[3] 无封面的一页 → 图标兜底');
  await openFixture(s, FIX_URL2, FIXTURE_NO_POSTER);
  const tab2 = await tabIdOf(s, 'fb-fixture-noposter-test.html');
  const pop2 = await openPage(s, `chrome-extension://${EXT_ID}/04/popup.html?tab=${tab2}`);
  await pop2.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 620, deviceScaleFactor: 2, mobile: false });
  await sleep(2200);
  const info2 = await pop2.evaluate(`(() => {
    const items = [...document.querySelectorAll('#list .item')];
    return {
      count: items.length,
      ph: items.map((el) => { const t = el.querySelector('.thumb'); return t ? t.classList.contains('ph') : false; }),
      svg: items.map((el) => { const t = el.querySelector('.thumb'); return !!(t && t.querySelector('svg')); })
    };
  })()`);
  record('无封面时渲染出条目', info2.count > 0, JSON.stringify(info2));
  record('无封面时走图标兜底（.thumb.ph + svg）',
    info2.ph.length > 0 && info2.ph.every(Boolean) && info2.svg.every(Boolean), JSON.stringify(info2));

  const shot2 = path.join(SHOT_DIR, '20261104-m04-thumb-fallback.png');
  const r2 = await pop2.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(shot2, Buffer.from(r2.data, 'base64'));
  console.log('  截图：' + shot2);

  const errs = [...pop.errors(), ...pop2.errors()];
  record('两个页面都没有未捕获异常', errs.length === 0, errs.join(' | ').slice(0, 300));
}

try {
  await main();
} catch (e) {
  failures++;
  console.error('✗ 验证脚本本身出错：' + (e && e.stack || e));
} finally {
  for (const c of running) { try { c.kill(); } catch {} }
  console.log(failures ? `\n✗ ${failures} 项失败` : '\n✅ 全部通过');
  process.exit(failures ? 1 : 0);
}
