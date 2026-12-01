/* 起一个能跑扩展的真机调试实例 —— 不用人手动点「加载已解压的扩展程序」。
 *
 * 背景：Chrome 156 对全新 profile 不认 `--load-extension`（命令行开关被策略关掉了），
 * 而 CDP 的 `Extensions.loadUnpacked` 默认也只返回 ID、不真注册。
 * 加 `--enable-unsafe-extension-debugging` 之后就能真加载 —— 这个脚本就是这么干的。
 *
 * 用法：
 *   node tools/start-live.mjs                     # 默认 9352 / %TEMP%\wbprofile3
 *   node tools/start-live.mjs --port 9353 --profile C:\tmp\p4
 *   node tools/start-live.mjs --keep              # 不清旧实例
 */
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const has = (n) => argv.includes('--' + n);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const PORT = Number(opt('port', '9352'));
const PROFILE = path.resolve(opt('profile', path.join(os.tmpdir(), 'wbprofile3')));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(opt('ext', path.resolve(HERE, '..')));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chromeExe() {
  const cands = [
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  throw new Error('找不到 chrome.exe');
}

function killOld() {
  if (has('keep')) return 0;
  let n = 0;
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='chrome.exe'\\" | Where-Object { $_.CommandLine -like '*${PROFILE.replace(/\\/g, '\\\\')}*' } | ForEach-Object { $_.ProcessId }"`,
      { encoding: 'utf8' }
    );
    out.split(/\s+/).filter(Boolean).forEach((pid) => {
      try { execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' }); n++; } catch (e) { /* 已经退了 */ }
    });
  } catch (e) { /* 一个都没有 */ }
  return n;
}

function extensionId() {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  if (!manifest.key) return null;
  const hash = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16);
  let out = '';
  for (const b of hash) out += String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15));
  return out;
}

async function cdp(wsUrl, method, params) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('连不上调试端口')), { once: true });
  });
  const reply = await new Promise((res) => {
    ws.addEventListener('message', (e) => res(JSON.parse(e.data)), { once: true });
    ws.send(JSON.stringify({ id: 1, method, params }));
  });
  ws.close();
  return reply;
}

async function main() {
  const killed = killOld();
  if (killed) console.log(`  关掉旧实例 ${killed} 个进程`);
  await sleep(1500);

  const exe = chromeExe();
  console.log(`  启动 ${path.basename(exe)} · profile ${PROFILE} · 端口 ${PORT}`);
  spawn(exe, [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--enable-unsafe-extension-debugging',   /* 没有这个，loadUnpacked 只回 ID 不真加载 */
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { detached: true, stdio: 'ignore' }).unref();

  let ver = null;
  for (let i = 0; i < 40; i++) {
    await sleep(700);
    try { ver = await (await fetch(BASE + '/json/version')).json(); break; } catch (e) { /* 还没起 */ }
  }
  if (!ver) throw new Error(`端口 ${PORT} 没起来`);
  console.log(`  ${ver.Browser}`);

  const extId = extensionId();
  if (!extId) throw new Error('manifest 里没有 key，算不出扩展 ID');
  const r = await cdp(ver.webSocketDebuggerUrl, 'Extensions.loadUnpacked', { path: EXT });
  const got = (r.result && r.result.id) || '';
  if (r.error) throw new Error('loadUnpacked 失败：' + JSON.stringify(r.error));
  console.log(`  扩展 ${got || extId}`);

  /* 开 popup 验一下扩展真在跑（被 block 的话页面里拿不到 chrome.tabs） */
  const popup = `chrome-extension://${extId}/06/popup.html`;
  await fetch(`${BASE}/json/new?${encodeURIComponent(popup)}`, { method: 'PUT' });
  await sleep(2000);
  const list = await (await fetch(BASE + '/json/list')).json();
  const page = list.find((t) => (t.url || '').indexOf('/06/popup.html') >= 0);
  if (!page) throw new Error('popup 页没开出来');

  const vm = await cdp(page.webSocketDebuggerUrl, 'Runtime.evaluate', {
    expression: 'JSON.stringify({ ok: !!(window.chrome && chrome.tabs && chrome.runtime.getManifest), ver: (window.chrome && chrome.runtime && chrome.runtime.getManifest) ? chrome.runtime.getManifest().version : null, title: document.title })',
    returnByValue: true,
  });
  const info = JSON.parse((vm.result && vm.result.result && vm.result.result.value) || '{}');
  if (!info.ok) {
    throw new Error('popup 页拿不到扩展 API（扩展没真加载）。页面上是不是 ERR_BLOCKED_BY_CLIENT？');
  }
  console.log(`  ✓ popup 正常 · 版本 ${info.ver} · 标题 ${info.title}`);

  await fetch(`${BASE}/json/new?${encodeURIComponent('https://www.facebook.com/')}`, { method: 'PUT' });
  console.log(`\n下一步：在窗口里登录 FB（第一次要手动），进 Ads Manager 挑一个有支付方式 + 有主页权限的户，`);
  console.log(`然后 node tools/live-accept.mjs --port ${PORT}`);
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => { console.error('✗ ' + e.message); process.exit(1); });
