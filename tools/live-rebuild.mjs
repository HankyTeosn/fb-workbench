/* 真机会话：用你自己那个登录着 FB 的浏览器配置起一个带调试端口的实例，
   把本扩展以解压方式装进去，停在目标户的广告管理页，等你按「重建到目标户」。

   用法：
     node tools/live-rebuild.mjs --act=1234567890
     node tools/live-rebuild.mjs --act=1234567890 --profile="Profile 17"
     node tools/live-rebuild.mjs --act=1234567890 --browser=chromium --profile="Profile 4"

   它会自己处理三件容易踩的事（都是实测出来的，不是猜的）：
     1) 同一个配置目录不能开两个实例 —— 目标浏览器还在跑就直接告诉你，不去强关。
     2) --load-extension 在中文路径下会被静默跳过 —— 自动建一个 ASCII 目录联接来加载。
     3) 起完要确认「扩展的 service worker 真的在」和「FB 登录态真的带上了」——
        两个都验过才报「会话就绪」，省得你对着登录页点半天。

   退出码：0 就绪 / 1 前置条件不满足 / 2 扩展没加载 / 3 没登录
*/
import { spawn, execFileSync } from 'node:child_process';
import { cdpPort } from './cdp-port.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : dflt;
};

const act = String(arg('act', '')).replace(/^act_/, '');
const browser = arg('browser', 'chrome');
const profileDir = arg('profile', browser === 'chromium' ? 'Profile 4' : 'Profile 17');
const linkDir = arg('link', 'C:\\m06ext');
const PORT = Number(cdpPort(arg('port')));

function die(msg, extra) {
  console.error('起不来：' + msg);
  if (extra) console.error(extra);
  process.exit(1);
}

if (!/^\d{6,}$/.test(act)) die('--act 要填纯数字的目标广告账户 ID（不带 act_）',
  '例：node tools/live-rebuild.mjs --act=1234567890');

/* 目标浏览器与配置目录 */
const laDir = path.join(os.homedir(), 'AppData', 'Local');
const pick = (name) => [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(laDir, 'Google', 'Chrome', 'Application', 'chrome.exe'),
].find((p) => fs.existsSync(p));
const chromiumExe = path.join(laDir, 'Chromium', 'Application', 'chrome.exe');

let exe, userDataDir;
if (browser === 'chromium') {
  exe = chromiumExe;
  userDataDir = path.join(laDir, 'Chromium', 'User Data');
} else if (browser === 'chrome') {
  exe = pick();
  userDataDir = path.join(laDir, 'Google', 'Chrome', 'User Data');
} else {
  die('--browser 只认 chrome 或 chromium');
}
if (!exe || !fs.existsSync(exe)) die('找不到 ' + browser + ' 的 chrome.exe');
if (!fs.existsSync(path.join(userDataDir, profileDir))) die(userDataDir + ' 里没有 ' + profileDir);
console.log('浏览器：' + exe);
console.log('配置目录：' + userDataDir + '\\' + profileDir);

/* 1) 该配置目录不能被别的进程占着。
      要认两种启动方式：带 --user-data-dir= 指到这个目录的，以及**没带这个参数**的
      —— 不带参数时浏览器用的默认目录就是 %LOCALAPPDATA%\<厂商>\User Data，
      日常双击图标拉起来的就是这种。
      注意「没带参数」要算成**这一个浏览器家族**的默认目录，不能算成任意 want：
      否则开着 Google Chrome 会把 Chromium 的目录也判成被占。 */
const defaultDirOf = (procLine) => {
  if (/Chromium\\Application/i.test(procLine)) return path.join(laDir, 'Chromium', 'User Data').toLowerCase();
  if (/Google\\Chrome\\Application/i.test(procLine)) return path.join(laDir, 'Google', 'Chrome', 'User Data').toLowerCase();
  return '';
};
const squatters = (() => {
  try {
    const script = "Get-CimInstance Win32_Process -Filter \"name='chrome.exe'\" | "
      + 'Where-Object { $_.CommandLine -and $_.CommandLine -notmatch \'--type=\' } | '
      + 'ForEach-Object { $_.CommandLine }';
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
    const want = userDataDir.toLowerCase();
    return out.split(/\r?\n/).filter((line) => {
      if (!line.trim()) return false;
      const m = line.match(/--user-data-dir=("([^"]+)"|(\S+))/i);
      const used = m ? String(m[2] || m[3] || '').toLowerCase() : defaultDirOf(line);
      return used === want;
    });
  } catch { return []; }
})();
if (squatters.length) {
  die('这个配置目录已经被另一个 ' + browser + ' 实例占着（' + squatters.length + ' 个进程）。',
    '同一个 user-data-dir 不允许两个实例同时开。把那个浏览器整个关掉（含托盘/后台残留）再重跑这条命令。');
}

/* 2) ASCII 目录联接：中文路径下 --load-extension 会被静默跳过 */
if (!fs.existsSync(linkDir)) {
  try {
    execFileSync('cmd', ['/c', 'mklink', '/J', linkDir, ROOT], { stdio: 'pipe' });
    console.log('建好目录联接：' + linkDir + ' -> ' + ROOT);
  } catch (e) {
    die('建不了目录联接 ' + linkDir, String(e.stderr || e.message));
  }
}
if (!fs.existsSync(path.join(linkDir, 'manifest.json'))) {
  die(linkDir + ' 下没有 manifest.json，说明这个联接指的是别的地方', '先删掉它再重跑：rmdir "' + linkDir + '"');
}

/* 3) 起窗口 */
const child = spawn(exe, [
  '--user-data-dir=' + userDataDir,
  '--profile-directory=' + profileDir,
  '--load-extension=' + linkDir,
  '--remote-debugging-port=' + PORT,
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1500,950',
  'about:blank',
], { detached: true, stdio: 'ignore' });
child.unref();
console.log('已启动，端口 ' + PORT + '，等它起来…');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = async (p) => {
  const r = await fetch('http://127.0.0.1:' + PORT + p, { signal: AbortSignal.timeout(3000) });
  return r.json();
};

let up = false;
for (let i = 0; i < 40; i++) {
  await sleep(500);
  try { await json('/json/version'); up = true; break; } catch {}
}
if (!up) die('调试端口 ' + PORT + ' 没起来。',
  '可能被企业策略禁了，或者窗口直接崩了。手动开一次那个浏览器看看能不能正常启动。');

/* 4) 扩展的 service worker 必须真的在，否则后面点按钮就是空的 */
let sw = null;
for (let i = 0; i < 40; i++) {
  sw = (await json('/json/list')).find((t) => /^chrome-extension:\/\/[a-p]{32}\/bg\/core\.js$/.test(String(t.url || '')));
  if (sw) break;
  await sleep(500);
}
if (!sw) {
  console.error('端口通了，但没看到本扩展的 service worker —— 扩展没被加载。');
  console.error('窗口还开着（端口 ' + PORT + '），可以打开 chrome://extensions 看一眼是不是被拦了；');
  console.error('确认完关掉窗口重跑，或者告诉我它报了什么。');
  process.exit(2);
}
const extId = sw.url.split('/')[2];
console.log('扩展已加载：' + extId);

/* 5) 登录态与落地页：没登录的话 adsmanager 会跳去 business 登录页 */
const page = (await json('/json/list')).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const send = (method, params = {}) => new Promise((res) => {
  const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=' + act });
await sleep(9000);

const where = String(await evaluate('location.href'));
console.log('落地：' + where);
console.log('标题：' + await evaluate('document.title'));
const hasCUser = await evaluate("document.cookie.indexOf('c_user=') >= 0");
ws.close();

if (!/adsmanager\.facebook\.com/.test(where) || !hasCUser) {
  console.error('');
  console.error('这次没带上 FB 登录态（落到了 ' + where + '）。');
  console.error('窗口还开着：在那个窗口里登录一次 FB，然后直接用 chrome://extensions 刷新扩展就行，');
  console.error('或者关掉窗口重跑本命令 —— 登录态落进这个配置目录后下次就有了。');
  process.exit(3);
}

console.log('');
console.log('会话就绪。');
console.log('  广告管理页已打开：目标户 act_' + act);
console.log('  扩展页面：chrome-extension://' + extId + '/06/popup.html?act=' + act);
console.log('在那个窗口里打开扩展、按「重建到目标户」就行；也可以让我连端口 ' + PORT + ' 直接驱动。');
console.log('收尾：关掉窗口，再 rmdir "' + linkDir + '"（只删联接，项目文件不动）。');
