/* ==========================================================================
   真浏览器端到端验证
   --------------------------------------------------------------------------
   为什么需要它：静态体检和假 chrome 都证明不了「Chrome 到底认不认这个扩展」。
   这里真的启动一个 Chromium，用 --load-extension 装进临时 profile，然后：
     1) 打开弹窗外壳，验 7 个标签、iframe 指向、400×600、切换模块
     2) 在扩展页面里发真的 chrome.runtime.sendMessage，验三个模块后台的回复
     3) 逐个打开 01..05 的页面和侧边栏容器，收集 JS 异常
     4) 流媒体下载闭环：本地起一个 HLS（m3u8 + 两段 ts），验离屏文档合并落盘
        —— 这条链路原来在 service worker 里 createObjectURL 必抛 TypeError
     5) 验 service worker 起来了、三个模块都注册了

   注意：只有 Chromium / Chrome for Testing 允许 --load-extension，
   正式版 Google Chrome 会直接忽略这个参数（"--load-extension is not allowed in Google Chrome"）。

   跑法：
     node tools/e2e.mjs
     CHROME_PATH=D:\chromium\chrome.exe node tools/e2e.mjs
   ========================================================================== */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 扩展 ID = manifest.key（base64 的 SubjectPublicKeyInfo）的 SHA-256 前 16 字节，0-f 映射到 a-p */
function extensionId(dir) {
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  if (!mf.key) throw new Error('manifest.json 里没有 key，无法固定扩展 ID');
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
  console.error('✗ 找不到可用的 Chromium（正式版 Chrome 不支持 --load-extension）。');
  console.error('  装一个 Chrome for Testing：npx @puppeteer/browsers install chrome@stable');
  console.error('  或指定 CHROME_PATH=/path/to/chrome.exe');
  process.exit(1);
}

let failures = 0;
const results = [];
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { failures++; console.log('  ✗ ' + m); };
const record = (name, pass, detail = '') => {
  results.push({ name, pass });
  pass ? ok(name) : bad(name + (detail ? ' → ' + detail : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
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
      .filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
      .map((e) => e.method === 'Runtime.exceptionThrown'
        ? (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text)
        : e.params.args.map((a) => a.value ?? a.description).join(' '));
  }
}

/* ---------------- 启动 / 关闭浏览器 ---------------- */
const running = [];

async function startBrowser(extDir) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-e2e-'));
  const port = 9300 + Math.floor(Math.random() * 500);

  /* 下载目录指到临时 profile 内，别污染真实下载文件夹 */
  try {
    fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
    fs.mkdirSync(path.join(profile, 'downloads'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
      download: {
        default_directory: path.join(profile, 'downloads'),
        prompt_for_download: false,
        directory_upgrade: true,
      },
      savefile: { default_directory: path.join(profile, 'downloads') },
    }), 'utf8');
  } catch { /* 没有偏好也能跑，下载会落到默认目录 */ }

  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate,OptimizationHints',
    `--user-data-dir=${profile}`,
    `--load-extension=${extDir}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  const info = { child, profile, port, stderr: () => stderr };
  running.push(info);

  let version = null;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) { version = await r.json(); break; }
    } catch {}
    await sleep(200);
  }
  if (!version) throw new Error('CDP 没起来：\n' + stderr.slice(-1200));

  const browser = await CDP.connect(version.webSocketDebuggerUrl);
  await sleep(600);
  return { ...info, version, browser };
}

async function openPage(session, url) {
  const t = await session.browser.send('Target.createTarget', { url });
  let target;
  for (let i = 0; i < 60; i++) {
    const list = await (await fetch(`http://127.0.0.1:${session.port}/json/list`)).json();
    target = list.find((x) => x.id === t.targetId);
    if (target && target.webSocketDebuggerUrl) break;
    await sleep(100);
  }
  if (!target) throw new Error('页面没打开：' + url);
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(700);
  return cdp;
}

const EXT_ID = extensionId(EXT);

try {
  const main = await startBrowser(EXT);
  console.log('\n[0] 浏览器');
  ok(`${main.version.Browser}（${CHROME}）`);
  ok('扩展 ID ' + EXT_ID);

  console.log('\n[1] 弹窗外壳 ui/shell.html');
  const shell = await openPage(main, `chrome-extension://${EXT_ID}/ui/shell.html`);
  const info = await shell.evaluate(`({
    tabs: Array.from(document.querySelectorAll('[data-module]'), (tab) => tab.dataset.module).join(','),
    frameSrc: (document.getElementById('moduleFrame') || {}).src || '',
    w: document.body.getBoundingClientRect().width,
    h: document.body.getBoundingClientRect().height,
    id: chrome.runtime.id,
    overlayVisible: !!document.getElementById('wideHint') && getComputedStyle(document.getElementById('wideHint')).display !== 'none'
  })`);
  record('扩展真的被装载（chrome.runtime.id 与 manifest.key 一致）', info.id === EXT_ID, info.id);
  record('六个主标签按顺序显示', info.tabs === 'm01,m06,m07,m02,hub,m05', info.tabs);
  record('iframe 默认指向 01/workbench.html', /01\/workbench\.html$/.test(info.frameSrc), info.frameSrc);
  record('弹窗尺寸 400×600（与各模块 popup.css 的 400 对齐）', info.w === 400 && info.h === 600, `${info.w}x${info.h}`);
  record('m01 工作区没有遮挡内容的旧提示条', info.overlayVisible === false);

  /* 弹窗尺寸回归：Chrome 计算弹窗宽度时初始视口是 0，
     只要样式里出现 max-width:100vw 这类"依赖视口"的写法，
     整个弹窗就会被压成一条几十像素的竖缝（真实踩过）。
     这里把视口压到 1px，量文档的内容宽度，必须仍然是 400。 */
  await shell.send('Emulation.setDeviceMetricsOverride', {
    width: 1, height: 600, deviceScaleFactor: 1, mobile: false
  });
  await sleep(300);
  const intrinsic = await shell.evaluate(`({
    scrollW: document.documentElement.scrollWidth,
    htmlW: document.documentElement.getBoundingClientRect().width
  })`);
  await shell.send('Emulation.clearDeviceMetricsOverride');
  await sleep(200);
  record('视口塌到 1px 时文档宽度仍是 400（弹窗不会被压成竖缝）',
    intrinsic.scrollW === 400, JSON.stringify(intrinsic));

  const m01 = await shell.evaluate(`({
    frameW: document.getElementById('moduleFrame').getBoundingClientRect().width,
    wideClass: document.querySelector('.frame-host').className
  })`);
  record('m01 的 iframe 铺满 400（内部自己堆叠，不靠横向拖）',
    m01.frameW === 400 && !/wide/.test(m01.wideClass), JSON.stringify(m01));

  /* 真正要防的是「导出器在弹窗里横向溢出」：进 iframe 量它的文档宽度 */
  await sleep(1200);
  const inner = await shell.evaluate(`(() => {
    const f = document.getElementById('moduleFrame');
    try {
      const d = f.contentDocument;
      if (!d) return { ok: false };
      return { ok: true, docW: d.documentElement.scrollWidth, clientW: d.documentElement.clientWidth };
    } catch (e) { return { ok: false, err: String(e && e.message) }; }
  })()`);
  record('导出器在 400px iframe 里没有横向溢出', inner.ok === true && inner.docW === inner.clientW, JSON.stringify(inner));

  await shell.evaluate(`document.querySelector('[data-module="m02"]').click()`);
  await sleep(900);
  const sw = await shell.evaluate(`({
    src: (document.getElementById('moduleFrame') || {}).src || '',
    retainedExporter: Array.from(document.querySelectorAll('iframe[data-workspace-frame]')).some(f => f.src.endsWith('01/workbench.html') && f.hidden)
  })`);
  record('点「列同步」后 iframe 切到 02/popup.html', /02\/popup\.html$/.test(sw.src), sw.src);
  const narrowW = await shell.evaluate(`document.getElementById('moduleFrame').getBoundingClientRect().width`);
  record('切到 m02 后 iframe 仍是 400', narrowW === 400, String(narrowW));
  record('切到 m02 后保留隐藏的导出器会话', sw.retainedExporter === true);
  record('外壳无 JS 异常', shell.errors().length === 0, shell.errors().join(' | '));

  /* 署名：必须真的渲染出来，而且不能把页头挤坏。
     只验「元素在、文字对」是不够的——真出问题的方式是它把标题挤成省略号，
     所以顺便量标题的 scrollWidth 和 clientWidth。 */
  console.log('\n[1.2] 界面署名');
  {
    const by = await shell.evaluate(`(() => {
      const el = document.querySelector('.shell-head .byline');
      const h1 = document.querySelector('.shell-head h1');
      if (!el || !h1) return { found: false };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        found: true,
        text: el.textContent.trim(),
        title: el.getAttribute('title') || '',
        visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
        w: Math.round(r.width),
        titleClipped: h1.scrollWidth > h1.clientWidth + 1,
        headH: Math.round(document.querySelector('.shell-head').getBoundingClientRect().height),
        hasAbout: !!document.getElementById('openAbout'),
      };
    })()`);
    record('弹窗页头显示署名「王老吉团队」', by.found && by.text === '王老吉团队' && by.visible, JSON.stringify(by));
    record('署名带「王老吉团队」悬停说明', by.title.includes('王老吉团队'), by.title);
    record('署名没把标题挤成省略号', by.titleClipped === false, JSON.stringify(by));
    record('署名只占页头右侧一小块（宽度 ≤ 70px）', by.w > 0 && by.w <= 70, String(by.w));
    record('页头高度不变（54px）', by.headH === 54, String(by.headH));
    record('页头有「关于」按钮', by.hasAbout === true);
  }

  /* 真·弹窗：让扩展自己调 chrome.action.openPopup()，
     再量弹窗窗口自己的视口。这是「点图标弹出一条竖缝」那个 bug 的正面回归。 */
  console.log('\n[1.5] 真实弹窗尺寸（chrome.action.openPopup）');
  {
    const list0 = await (await fetch(`http://127.0.0.1:${main.port}/json/list`)).json();
    const swT = list0.find((x) => x.type === 'service_worker' && x.url.includes('bg/core.js'));
    let opened = null;
    if (swT) {
      const scdp = await CDP.connect(swT.webSocketDebuggerUrl);
      await scdp.send('Runtime.enable');
      opened = await scdp.evaluate(`(async () => { try { await chrome.action.openPopup(); return 'ok'; } catch (e) { return 'ERR ' + (e && e.message); } })()`);
    }
    record('能打开真实弹窗', opened === 'ok', String(opened));

    if (opened === 'ok') {
      await sleep(1200);
      const list1 = await (await fetch(`http://127.0.0.1:${main.port}/json/list`)).json();
      const popT = list1.find((x) => x.url.includes('ui/shell.html') && x.id !== (shell.__targetId || ''));
      if (!popT) {
        record('找到弹窗窗口', false, list1.map((x) => x.url).join(' , '));
      } else {
        const pcdp = await CDP.connect(popT.webSocketDebuggerUrl);
        await pcdp.send('Runtime.enable');
        await sleep(600);
        const m = await pcdp.evaluate(`({
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          docW: document.documentElement.scrollWidth,
          docH: document.documentElement.scrollHeight,
          tabs: Array.from(document.querySelectorAll('[data-module]'), (tab) => tab.dataset.module).join(',')
        })`);
        /* 窗口被系统裁短出现竖向滚动条时，Chrome 会把滚动条宽度算进视口（400→约 410），
           所以断言"文档宽度是 400、视口在 400~425 之间"，而不是死等 400 */
        record('弹窗宽度正常（docW=400，视口 400~425，不是几条像素的竖缝）',
          m.docW === 400 && m.innerW >= 400 && m.innerW <= 425, JSON.stringify(m));
        record('真实弹窗显示六个主标签', m.tabs === info.tabs, m.tabs);
        record('弹窗高度被系统裁短时可滚动（不丢内容）', m.docH === 600, JSON.stringify({ innerH: m.innerH, docH: m.docH }));
      }
    }
  }

  console.log('\n[2] 页面 → 后台 → 回复（真消息）');
  const ask = (page, msg) => page.evaluate(`new Promise((resolve) => {
    chrome.runtime.sendMessage(${JSON.stringify(msg)}, (r) => resolve({
      r: r === undefined ? null : r,
      err: chrome.runtime.lastError ? chrome.runtime.lastError.message : null
    }));
  })`);

  const a = await ask(shell, { __m: 'm03', type: 'getQueue' });
  record('m03 响应 getQueue', !!(a.r && a.r.ok && Array.isArray(a.r.queue)), JSON.stringify(a));
  const b = await ask(shell, { __m: 'm04', type: 'getState' });
  record('m04 响应 getState', !!(b.r && b.r.ok && Array.isArray(b.r.jobs)), JSON.stringify(b));
  const c = await ask(shell, { __m: 'm05', type: 'getState' });
  record('m05 响应 getState', !!(c.r && c.r.ok && !!c.r.counts), JSON.stringify(c));
  const d = await ask(shell, { type: 'getState' });
  record('不带 __m 的消息没人接管', d.r === null && !!d.err, JSON.stringify(d));
  const e = await ask(shell, { __m: 'm99', type: 'getState' });
  record('未知模块号没人接管', e.r === null, JSON.stringify(e));

  console.log('\n[3] 模块与容器页面');
  const pages = [
    ['01/workbench.html', 'm01 导出器', `!!window.FBAdCleaner && !!document.querySelector('.topbar')`],
    ['02/popup.html', 'm02 列布局同步', `window.__FB_MODULE === 'm02' && document.querySelectorAll('button').length > 0`],
    ['03/popup.html', 'm03 资料库素材下载', `window.__FB_MODULE === 'm03' && !!window.FBKit`],
    ['04/popup.html', 'm04 通用视频下载', `window.__FB_MODULE === 'm04' && !!window.FBKit`],
    ['04/center.html', 'm04 下载中心', `window.__FB_MODULE === 'm04' && !!window.UI`],
    ['05/popup.html', 'm05 标签管家', `window.__FB_MODULE === 'm05' && !!document.body`],
    ['ui/download-hub.html', '下载工作区', `(function () {
      const ids = Array.from(document.querySelectorAll('[data-hub]'), (tab) => tab.dataset.hub).join(',');
      return ids === 'm03,m04,center' && !!document.getElementById('hubFrame');
    })()`],
    ['ui/panel.html', '侧边栏容器', `(function () {
      const ids = Array.from(document.querySelectorAll('[data-panel]'), (tab) => tab.dataset.panel).join(',');
      return ids === 'exporter,ops,billing,hub,columns,tabs,about' && !!document.getElementById('panelFrame');
    })()`],
    ['ui/about.html', '关于页', `(function () {
      const mods = Array.from(document.querySelectorAll('.mod-no'), (el) => el.textContent.trim()).join(',');
      const link = document.getElementById('repoLink');
      return mods === 'm01,m02,m03,m04,m05,m06,m07'
        && !!link && link.getAttribute('href').includes('github.com')
        && /^v\\d+\\.\\d+\\.\\d+$/.test(document.getElementById('verLine').textContent.trim());
    })()`],
  ];
  for (const [file, label, expr] of pages) {
    const p = await openPage(main, `chrome-extension://${EXT_ID}/${file}`);
    let passed = false, detail = '';
    try { passed = (await p.evaluate(expr)) === true; } catch (err) { detail = err.message; }
    const errs = p.errors();
    record(label + ' 正常渲染', passed && errs.length === 0, detail || errs.join(' | '));
  }

  /* 每个「用户直接打开的页面」都得看得见署名。这是发布要求，不是装饰：
     用户装完扩展只看得到界面，界面上没名字就等于没署名。
     download-hub.html 不算：它是 hub 标签的容器，页头只有三个子页签，
     本身没有品牌行，署名由外壳和 03/04 各自负责。 */
  console.log('\n[3.1] 各页面署名');
  for (const [file, label] of pages) {
    if (file === 'ui/download-hub.html') continue;
    const p = await openPage(main, `chrome-extension://${EXT_ID}/${file}`);
    const by = await p.evaluate(`(() => {
      const el = document.querySelector('.byline');
      if (!el) return { found: false };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        found: true,
        text: el.textContent.trim(),
        visible: cs.display !== 'none' && r.width > 0 && r.height > 0,
      };
    })()`);
    record(label + ' 页面上有署名', by.found && by.visible && by.text === '王老吉团队', JSON.stringify(by));
  }

  /* 侧边栏里也要能装上户 / 绑卡：切页签后 iframe 真的指到 06 / 07 */
  {
    const pp = await openPage(main, `chrome-extension://${EXT_ID}/ui/panel.html`);
    const ops = await pp.evaluate(`new Promise((resolve) => {
      document.querySelector('[data-panel="ops"]').click();
      setTimeout(() => resolve({
        src: document.getElementById('panelFrame').src,
        title: document.getElementById('panelFrame').title,
        active: document.querySelector('[data-panel].active').dataset.panel,
        loading: !document.getElementById('panelLoading').classList.contains('hidden'),
      }), 1200);
    })`);
    record('侧边栏切到上户页签加载 06 页面',
      /\/06\/popup\.html$/.test(ops.src) && ops.active === 'ops' && ops.title === '上户与巡检',
      JSON.stringify(ops));
    const billing = await pp.evaluate(`new Promise((resolve) => {
      document.querySelector('[data-panel="billing"]').click();
      const started = Date.now();
      const snap = () => ({
        src: document.getElementById('panelFrame').src,
        active: document.querySelector('[data-panel].active').dataset.panel,
        loading: !document.getElementById('panelLoading').classList.contains('hidden'),
      });
      /* 07 页面要加载 62K 的 billing.js，写死 1200ms 偶尔会撞在加载中途 */
      (function poll() {
        const s = snap();
        if (!s.loading || Date.now() - started > 5000) { resolve(s); return; }
        setTimeout(poll, 100);
      })();
    })`);
    record('侧边栏切到绑卡页签加载 07 页面',
      /\/07\/popup\.html$/.test(billing.src) && billing.active === 'billing' && billing.loading === false,
      JSON.stringify(billing));
  }

  /* m01 的预设是写 m01.presets、读 m01.presets —— 合并时最容易把键改名只改一半。
     这里写一条预设再真刷新页面，看下拉框里有没有它。 */
  {
    const wp = await openPage(main, `chrome-extension://${EXT_ID}/01/workbench.html`);
    await wp.evaluate(`new Promise((r) => chrome.storage.local.set({ 'm01.presets': [{ name: 'e2e预设', ids: [], adv: {} }] }, r))`);
    await wp.send('Page.reload');
    await sleep(1500);
    const opts = await wp.evaluate(`Array.from(document.querySelectorAll('#presetSelect option')).map((o) => o.textContent)`);
    record('m01 预设刷新后仍能读回（键名读写一致）',
      Array.isArray(opts) && opts.some((x) => String(x).includes('e2e预设')), JSON.stringify(opts));
  }

  const p3 = await openPage(main, `chrome-extension://${EXT_ID}/03/popup.html`);
  const own = await p3.evaluate(`new Promise((resolve) => {
    chrome.runtime.sendMessage({ __m: window.__FB_MODULE, type: 'getQueue' },
      (r) => resolve({ mod: window.__FB_MODULE, ok: !!(r && r.ok) }));
  })`);
  record('m03 页面用自己的模块号发消息并被响应', own && own.mod === 'm03' && own.ok === true, JSON.stringify(own));

  /* ---------------- 4. 流媒体下载闭环 ---------------- */
  console.log('\n[4] 流媒体下载闭环（离屏文档 + HLS 分段合并）');
  {
    /* 这份夹具用扩展的一个临时副本：只多给一个 http://127.0.0.1/* 的 host 权限，
       免得为了测试往正式 manifest 里塞本地地址。其余文件逐字复制。 */
    const fork = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ext-fork-'));
    fs.cpSync(EXT, fork, { recursive: true });
    const mfPath = path.join(fork, 'manifest.json');
    const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    mf.host_permissions = (mf.host_permissions || []).concat(['http://127.0.0.1/*']);
    fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2), 'utf8');
    const forkId = extensionId(fork);
    const fk = await startBrowser(fork);

    const seg = Buffer.alloc(120000, 7);
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/v.m3u8')) {
        res.setHeader('content-type', 'application/vnd.apple.mpegurl');
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\ns1.ts\n#EXTINF:2.0,\ns2.ts\n#EXT-X-ENDLIST\n');
        return;
      }
      if (/^\/s[12]\.ts/.test(req.url)) {
        res.setHeader('content-type', 'video/mp2t');
        res.end(seg);
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    const page = await openPage(fk, `chrome-extension://${forkId}/ui/shell.html`);
    const enq = await page.evaluate(`new Promise((resolve) => {
      chrome.runtime.sendMessage({ __m: 'm04', type: 'enqueue', items: [{
        url: 'http://127.0.0.1:${port}/v.m3u8', kind: 'stream', title: 'e2e-hls', host: '127.0.0.1'
      }] }, (r) => resolve(r));
    })`);
    record('m04 接受流媒体任务', !!(enq && enq.ok && enq.added === 1), JSON.stringify(enq));

    let job = null;
    for (let i = 0; i < 80; i++) {
      const st = await page.evaluate(`new Promise((resolve) => {
        chrome.runtime.sendMessage({ __m: 'm04', type: 'getState' }, (r) => resolve(r));
      })`);
      job = ((st && st.jobs) || []).find((j) => j.title === 'e2e-hls');
      if (job && ['done', 'failed', 'canceled'].includes(job.state)) break;
      await sleep(400);
    }
    record('HLS 任务合并成功（原 createObjectURL BLOCKER 已修）', !!job && job.state === 'done',
      JSON.stringify(job && { state: job.state, error: job.error, name: job.name, progress: job.progress }));

    const dl = await page.evaluate(`new Promise((resolve) => {
      chrome.downloads.search({ query: ['e2e-hls'] }, (items) => resolve(items.map((x) => ({
        state: x.state, bytes: x.bytesReceived, name: String(x.filename).split(/[\\\\/]/).pop()
      }))));
    })`);
    record('文件真的落盘（downloads 里 state=complete 且字节数 > 20 万）',
      Array.isArray(dl) && dl.some((x) => x.state === 'complete' && x.bytes > 200000), JSON.stringify(dl));

    server.close();
    await sleep(200);
  }

  console.log('\n[5] service worker');
  const list = await (await fetch(`http://127.0.0.1:${main.port}/json/list`)).json();
  const swTarget = list.find((t) => t.type === 'service_worker' && t.url.includes('bg/core.js'));
  record('SW 已注册 bg/core.js', !!swTarget, list.map((t) => t.type + ':' + t.url).join(' , '));
  if (swTarget) {
    const s = await CDP.connect(swTarget.webSocketDebuggerUrl);
    await s.send('Runtime.enable');
    await sleep(300);
    const reg = await s.evaluate(`({
      n: FB.handlers.size,
      ids: [...FB.handlers.keys()].sort().join(','),
      internal: typeof FB.onInternal,
      hasOffscreen: typeof chrome.offscreen
    })`);
    record('SW 里四个模块都注册了（内部通道可用）',
      reg.n === 4 && reg.internal === 'function' && reg.hasOffscreen === 'object', JSON.stringify(reg));
  }
} catch (err) {
  bad('E2E 中断：' + err.message);
} finally {
  for (const s of running) { try { s.child.kill(); } catch {} }
  await sleep(400);
  for (const s of running) { try { fs.rmSync(s.profile, { recursive: true, force: true }); } catch {} }
  console.log('\n' + '─'.repeat(58));
  const passed = results.filter((r) => r.pass).length;
  console.log(`${passed}/${results.length} 项通过` + (failures ? ` · ${failures} 项失败` : ' · 全绿'));
  process.exit(failures ? 1 : 0);
}
