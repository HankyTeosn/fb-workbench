/* 把工作目录的源码同步到 AdsPower 真正加载的那个扩展目录，并让 Chrome 重载扩展。
   关键事实：AdsPower 里「FB 全能工作台」是从 C:\.ADSPOWER_GLOBAL\ext_env\14097703 加载的
   （installType=development、location=UNPACKED），桌面上的工作目录只是个源码副本，
   改源码不往那边同步，浏览器里跑的还是老的 —— 这就是"改了没效果"的全部原因。

   用法：
     node tools/deploy-ext.mjs            同步 + 重载 + 自检
     node tools/deploy-ext.mjs --dry      只看会动哪些文件
     node tools/deploy-ext.mjs --port 9352
*/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const DST = process.env.EXT_DST || 'C:\\.ADSPOWER_GLOBAL\\ext_env\\14097703';
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const portArg = argv.indexOf('--port');

/* 端口别写死：AdsPower 每次重启都换一个，写死的那个过两天就连不上了。
   真正的端口写在 C:\.ADSPOWER_GLOBAL\cache\<环境>\DevToolsActivePort 第一行。 */
function portCandidates() {
  const base = 'C:\\.ADSPOWER_GLOBAL\\cache';
  /* CDP_PORT 优先：手动起过 start-live.mjs 时，那个实例不在 AdsPower 的 cache 里 */
  const out = process.env.CDP_PORT ? [String(process.env.CDP_PORT)] : [];
  try {
    for (const d of fs.readdirSync(base)) {
      const f = path.join(base, d, 'DevToolsActivePort');
      if (!fs.existsSync(f)) continue;
      const first = String(fs.readFileSync(f, 'utf8')).split(/\r?\n/)[0].trim();
      if (/^\d+$/.test(first) && !out.includes(first)) out.push(first);
    }
  } catch (e) { /* 目录不在就算了，下面会回落到命令行参数 */ }
  return out;
}

async function pickPort() {
  if (portArg >= 0 && argv[portArg + 1]) return argv[portArg + 1];
  const want = portCandidates();
  let fallback = '';
  for (const p of want) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) continue;
      const list = await r.json();
      const tabs = Array.isArray(list) ? list : [];
      /* 优先选有账单页的那个：那是老大干活的环境 */
      if (tabs.some((t) => String(t.url || '').includes('billing_hub'))) return p;
      if (!fallback) fallback = p;
    } catch (e) { /* 这个端口不是活着的浏览器 */ }
  }
  return fallback || cdpPort();
}

const PORT = await pickPort();
if (!portArg || portArg < 0) console.log('调试端口（自动探测）：' + PORT);

/* 开发用的东西不进扩展目录 */
const SKIP_DIRS = new Set(['tools', 'tmp', '.tmp', 'node_modules', '.backup', 'output', 'docs', '.git']);
const SKIP_FILES = /^(?:package\.json|package-lock\.json|deploy\.bat|.*\.md)$/i;

function walk(dir, base = '', out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), rel, out);
    } else if (e.isFile()) {
      if (base === '' && SKIP_FILES.test(e.name)) continue;
      out.push(rel);
    }
  }
  return out;
}

const sha = (p) => {
  try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
  catch { return null; }
};

if (!fs.existsSync(DST)) {
  console.error('找不到扩展目录：' + DST + '（AdsPower 里先装一次，或改 EXT_DST）');
  process.exit(1);
}

const files = walk(SRC);
const add = [], mod = [];
for (const rel of files) {
  const a = path.join(SRC, rel), b = path.join(DST, rel);
  const hb = sha(b);
  if (hb === null) add.push(rel);
  else if (hb !== sha(a)) mod.push(rel);
}

console.log(`源 ${SRC}\n目标 ${DST}`);
console.log(`要同步：新增 ${add.length} 个，改动 ${mod.length} 个，共 ${files.length} 个文件`);
if (mod.length) console.log('  改动：' + mod.slice(0, 12).join(', ') + (mod.length > 12 ? ` …等 ${mod.length} 个` : ''));
if (add.length) console.log('  新增：' + add.slice(0, 12).join(', '));

if (!add.length && !mod.length) console.log('已经是最新的，只做重载自检');

/* 先问 Chrome：它到底从哪加载这个扩展。
   如果它直接加载源码目录（location=UNPACKED 指过来），就不该再往 ext_env 里拷 —— 拷了也没人读，
   而且会因为目标路径不一致被误判成「同步白做了」。 */
const probe = await (async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
  try {
    const ctx = browser.contexts()[0];
    const g = await ctx.newPage();
    await g.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
    await g.waitForTimeout(1500);
    const info = await g.evaluate((id) => {
      const mgr = document.querySelector('extensions-manager');
      const list = mgr && mgr.shadowRoot.querySelector('extensions-item-list');
      if (!list) return null;
      const hit = Array.from(list.shadowRoot.querySelectorAll('extensions-item')).find((el) => el.data && el.data.id === id);
      return hit ? { path: hit.data.path, state: hit.data.state } : null;
    }, EXT_ID);
    await g.close().catch(() => {});
    return info;
  } finally {
    await browser.close().catch(() => {});
  }
})();

const loadedFrom = probe ? path.resolve(probe.path) : '';
const loadsSource = !!loadedFrom && loadedFrom.toLowerCase() === path.resolve(SRC).toLowerCase();
if (probe) console.log('Chrome 实际加载：' + loadedFrom);
if (loadsSource) console.log('  → 加载的就是源码目录，不用复制，改完直接重载');

if (!DRY && !loadsSource) {
  for (const rel of add.concat(mod)) {
    const to = path.join(DST, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(SRC, rel), to);
  }
  if (add.length || mod.length) console.log('已写入 ' + (add.length + mod.length) + ' 个文件');
}

/* 重载扩展 + 自检 */
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const ctx = browser.contexts()[0];
let ok = true;
try {
  const g = await ctx.newPage();
  await g.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
  await g.waitForTimeout(2000);
  const r = await g.evaluate(async ({ id, dry }) => {
    const mgr = document.querySelector('extensions-manager');
    const list = mgr.shadowRoot.querySelector('extensions-item-list');
    const hit = Array.from(list.shadowRoot.querySelectorAll('extensions-item')).find((el) => el.data && el.data.id === id);
    const info = hit ? { path: hit.data.path, state: hit.data.state } : null;
    if (dry) return { info, skipped: true };
    try {
      await new Promise((res, rej) => chrome.developerPrivate.reload(id, {}, () => {
        const e = chrome.runtime.lastError; e ? rej(new Error(e.message)) : res();
      }));
      return { info, reloaded: true };
    } catch (e) { return { info, error: String(e.message || e) }; }
  }, { id: EXT_ID, dry: DRY });
  console.log('扩展目录（Chrome 眼里）：' + (r.info ? r.info.path : '没找到'));
  if (r.info && !loadsSource && path.resolve(r.info.path).toLowerCase() !== path.resolve(DST).toLowerCase()) {
    console.log('  ⚠ Chrome 加载的不是这个目录，同步白做了');
    ok = false;
  }
  if (r.error) { console.log('  ✗ 重载失败：' + r.error); ok = false; }
  if (r.reloaded) console.log('  已重载');
  await g.close().catch(() => {});

  if (!DRY) {
    await new Promise((res) => setTimeout(res, 2500));
    const p = await ctx.newPage();
    await p.goto(`chrome-extension://${EXT_ID}/07/popup.html`, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(1200);
    const live = await p.evaluate(() => ({ pairs: !!document.getElementById('pairs') }));
    console.log('  自检：07 页配对视图 ' + (live.pairs ? '在' : '不在'));
    if (!live.pairs) ok = false;
    await p.close().catch(() => {});
  }
} finally {
  await browser.close().catch(() => {});
}

console.log(ok ? '✅ 部署完成' : '✗ 有问题，看上面那几行');
process.exit(ok ? 0 : 1);
