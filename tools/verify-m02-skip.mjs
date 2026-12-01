/* verify-m02-skip.mjs — 列布局同步器：同名列预设不重复建
 *
 * 真实故障：批量应用跑过几轮后，很多户里堆了五六个都叫「888」的预设。
 * 现在 applyToAccount 会先读目标户的 column_presets，名字相同就直接跳过。
 *
 * 做法：真 Chromium 打开一个假 adsmanager 页（域名真、内容假），
 * 用 Fetch.fulfillRequest 把 adsmanager-graph 的响应换成夹具，
 * 把 02/content.js 原文件注入进去，再通过 chrome.runtime.onMessage 的桩驱动它。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONTENT = path.join(ROOT, '02', 'content.js');

/* ---------------- 找 Chromium ---------------- */
function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright', 'chromium-1200', 'chrome-win', 'chrome.exe'),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ } }
  const base = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(base)) {
      const p = path.join(base, d, 'chrome-win', 'chrome.exe');
      if (fs.existsSync(p)) return p;
    }
  } catch (e) { /* ignore */ }
  throw new Error('没找到 Chromium，请设置 CHROME_PATH');
}

/* ---------------- CDP 最小客户端 ---------------- */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method && this.handlers.has(msg.method)) {
        this.handlers.get(msg.method).forEach((fn) => fn(msg.params));
      }
    });
  }

  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 超时：' + method));
        }
      }, 20000);
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败')), { once: true });
  });
  const cdp = new CDP(ws);
  cdp.ws = ws;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*adsmanager.facebook.com/*' },
      { urlPattern: '*adsmanager-graph.facebook.com/*' }
    ]
  });
  return cdp;
}

/* ---------------- 断言 ---------------- */
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ← ' + detail : ''));
}

/* ---------------- 夹具 ---------------- */
const PRESETS_WITH_888 = [
  { id: '900', name: '888', columns: [{ column_id: 'name' }], time_created: 1, time_updated: 5 },
  { id: '901', name: '888', columns: [{ column_id: 'name' }], time_created: 2, time_updated: 9 },
  { id: '902', name: '别的', columns: [{ column_id: 'name' }], time_created: 3, time_updated: 4 }
];

const TEMPLATE = {
  name: '888',
  attribution_windows: {},
  columns: [{ column_id: 'name' }, { column_id: 'spend' }]
};

function graphBody(scenario) {
  return (url, method) => {
    const q = decodeURIComponent(url);
    if (method === 'GET' && /user_settings/.test(q)) {
      const presets = scenario === 'has-888' ? PRESETS_WITH_888 : [{ id: '800', name: '老布局', columns: [], time_updated: 1 }];
      return { user_settings: { id: '555', column_presets: { data: presets } } };
    }
    if (method === 'POST' && /\/column_presets/.test(q)) return { id: 'new_preset_' + Date.now() };
    if (method === 'POST' && /user_settings/.test(q)) return { id: '555' };  // user_settings 创建
    if (method === 'POST') return { success: true, id: '555' };
    if (method === 'GET' && /\/act_\d+$/.test(q)) return { user_settings: { id: '555' } };
    return {};
  };
}

async function main() {
  const chrome = findChrome();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm02-skip-'));
  const port = 9300 + Math.floor(Math.random() * 200);
  const proc = spawn(chrome, [
    '--headless=new',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + userDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank'
  ], { stdio: 'ignore' });

  let cdp = null;
  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(250);
      try {
        const r = await fetch('http://127.0.0.1:' + port + '/json/list');
        const list = await r.json();
        target = list.find((t) => t.type === 'page');
      } catch (e) { /* 还没起来 */ }
    }
    if (!target) throw new Error('Chromium 没起来');
    cdp = await connect(target.webSocketDebuggerUrl);

    const state = { scenario: 'has-888', requests: [] };

    cdp.on('Fetch.requestPaused', async (p) => {
      const method = p.request.method;
      state.requests.push(method + ' ' + p.request.url);
      if (/adsmanager\.facebook\.com/.test(p.request.url)) {
        const html = '<!doctype html><html><head><meta charset="utf-8"><title>fixture</title></head>'
          + '<body><p>fixture</p></body></html>';
        await cdp.send('Fetch.fulfillRequest', {
          requestId: p.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
          body: Buffer.from(html).toString('base64')
        });
        return;
      }
      const CORS = [
        { name: 'access-control-allow-origin', value: 'https://adsmanager.facebook.com' },
        { name: 'access-control-allow-credentials', value: 'true' },
        { name: 'access-control-allow-methods', value: 'GET,POST,DELETE,OPTIONS' },
        { name: 'access-control-allow-headers', value: '*' },
        { name: 'content-type', value: 'application/json' }
      ];
      if (method === 'OPTIONS') {
        await cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204, responseHeaders: CORS, body: '' });
        return;
      }
      const body = graphBody(state.scenario)(p.request.url, method);
      await cdp.send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: 200,
        responseHeaders: CORS,
        body: Buffer.from(JSON.stringify(body)).toString('base64')
      });
    });

    const nav = await cdp.send('Page.navigate', {
      url: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=111111111111'
    });
    await sleep(1200);

    /* 注入桩 + 源码 */
    const src = fs.readFileSync(CONTENT, 'utf8');
    const boot = `
      (() => {
        try { localStorage.setItem('__accessToken', 'EAA' + 'x'.repeat(60)); } catch (e) {}
        window.__listeners = [];
        window.__store = {};
        window.chrome = window.chrome || {};
        window.chrome.runtime = {
          onMessage: { addListener: function (fn) { window.__listeners.push(fn); } },
          sendMessage: function () {}
        };
        window.chrome.storage = { local: {
          get: function (k, cb) { cb(window.__store); },
          set: function (o, cb) { Object.assign(window.__store, o); if (cb) cb(); }
        } };
        window.__ask = function (msg) {
          return new Promise(function (resolve) {
            const fn = window.__listeners[0];
            if (!fn) return resolve({ ok: false, error: '没有监听器' });
            const t = setTimeout(function () { resolve({ ok: false, error: 'timeout' }); }, 15000);
            fn(msg, {}, function (r) { clearTimeout(t); resolve(r); });
          });
        };
      })();
    `;
    await cdp.send('Runtime.evaluate', { expression: boot });
    await cdp.send('Runtime.evaluate', { expression: src });
    const loaded = await cdp.send('Runtime.evaluate', { expression: 'window.__listeners.length', returnByValue: true });
    const here = await cdp.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
    check('content.js 注入并被接管', loaded.result.value === 1, 'listeners=' + loaded.result.value + ' · href=' + here.result.value);

    /* 场景 1：户里已有同名「888」→ 不建新的 */
    const r1 = await cdp.send('Runtime.evaluate', {
      expression: 'window.__ask({ type: "apply", template: ' + JSON.stringify({ preset: TEMPLATE, customMetrics: [] }) + ' })',
      awaitPromise: true, returnByValue: true
    });
    const v1 = r1.result.value || {};
    check('同名预设存在时返回 skipped', v1.ok === true && v1.skipped === true, JSON.stringify(v1).slice(0, 160));
    check('跳过原因说清是「888」', /888/.test(String(v1.reason || '')), String(v1.reason || ''));
    check('复用的是最近更新的那份（id 901）', String(v1.presetId) === '901', String(v1.presetId));
    const postsAfterSkip = state.requests.filter((r) => r.startsWith('POST'));
    check('跳过时没有发任何 POST（没建重复预设）', postsAfterSkip.length === 0, postsAfterSkip.join(' | '));

    /* 场景 2：户里没有同名 → 正常建一份 */
    state.scenario = 'no-888';
    state.requests.length = 0;
    const r2 = await cdp.send('Runtime.evaluate', {
      expression: 'window.__ask({ type: "apply", template: ' + JSON.stringify({ preset: TEMPLATE, customMetrics: [] }) + ' })',
      awaitPromise: true, returnByValue: true
    });
    const v2 = r2.result.value || {};
    check('没有同名预设时正常创建', v2.ok === true && !v2.skipped && !!v2.presetId, JSON.stringify(v2).slice(0, 160));
    const created = state.requests.filter((r) => r.startsWith('POST') && /column_presets/.test(r));
    check('确实发出了一次创建预设的请求', created.length === 1, created.join(' | '));

    /* 场景 3：force 覆盖（用户就是要再加一个） */
    state.scenario = 'has-888';
    state.requests.length = 0;
    const r3 = await cdp.send('Runtime.evaluate', {
      expression: 'window.__ask({ type: "apply", force: true, template: ' + JSON.stringify({ preset: TEMPLATE, customMetrics: [] }) + ' })',
      awaitPromise: true, returnByValue: true
    });
    const v3 = r3.result.value || {};
    check('force 时即使同名也照建', v3.ok === true && !v3.skipped, JSON.stringify(v3).slice(0, 160));
    const forced = state.requests.filter((r) => r.startsWith('POST') && /column_presets/.test(r));
    check('force 时确实创建了一次', forced.length === 1, forced.join(' | '));

    /* 场景 4：只查不建（checkPreset） */
    const r4 = await cdp.send('Runtime.evaluate', {
      expression: 'window.__ask({ type: "checkPreset", name: "888" })',
      awaitPromise: true, returnByValue: true
    });
    const v4 = r4.result.value || {};
    check('checkPreset 报出重名数量', v4.exists === true && v4.count === 2, JSON.stringify(v4));

    const r5 = await cdp.send('Runtime.evaluate', {
      expression: 'window.__ask({ type: "checkPreset", name: "不存在的名字" })',
      awaitPromise: true, returnByValue: true
    });
    check('checkPreset 对不存在的名字返回 false', (r5.result.value || {}).exists === false, JSON.stringify(r5.result.value));
  } finally {
    try { if (cdp) await cdp.send('Browser.close'); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  const fails = results.filter((r) => !r.ok);
  console.log('');
  if (fails.length) {
    console.log('✗ ' + fails.length + ' 项失败');
    process.exit(1);
  }
  console.log('✅ 全部通过');
}

main().catch((e) => {
  console.error('✗ 运行出错：' + (e && e.stack || e));
  process.exit(1);
});




