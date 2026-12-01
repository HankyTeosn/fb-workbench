/* ==========================================================================
   合并扩展的自检闸门（我这边独立于 tools/check.mjs 的第二道关）
   node tools/_guard.mjs
   1) 静态：manifest 引用、HTML 引用、语法、模块注册唯一、无 removeAll、无裸存储键
   2) 运行时：用假的 chrome 把 bg/core.js + 三个模块跑起来，验路由 / 隔离 / 未知消息
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = (...p) => path.join(ROOT, ...p);
const read = (p) => fs.readFileSync(p, 'utf8');

let hard = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { hard++; console.log('  ✗ ' + m); };

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

/* 只审扩展本体：tools/ 是构建与校验脚本，不随扩展加载；
   node_modules/ 是开发依赖（playwright-core 里就有一堆带内联脚本的演示页面），
   一起扫会把别人的 HTML 算成我们的问题。
   .tmp/ 与 .backup/ 是历次改动前的快照，和当前树不在同一层目录里，里面 HTML 的相对引用
   本来就指着它自己那份同级文件（.tmp/xxx/installed-before/06/popup.html 引 popup.css），
   walk 会把它们当我们的页面继续审 —— 结果每次都是几十条「引用了不存在的 xxx」，
   把真失败淹掉。历史快照不参与闸门，改前改后谁对谁错去看 .tmp 自己。 */
const SKIP_DIRS = ['tools/', 'node_modules/', '.tmp/', '.backup/'];
const FILES = walk(ROOT).filter((f) => !SKIP_DIRS.some((d) => f.startsWith(d)));

/* ------------------------------ 1. manifest ------------------------------ */
console.log('\n[1] manifest 与引用');
const mfRaw = fs.readFileSync(R('manifest.json'));
if (mfRaw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) bad('manifest 带 BOM');
let M;
try { M = JSON.parse(mfRaw.toString('utf8')); ok('manifest 是合法 JSON'); }
catch (e) { bad('manifest 解析失败：' + e.message); }

const refs = [];
const push = (v) => { if (typeof v === 'string') refs.push(v); };
if (M) {
  push(M.background && M.background.service_worker);
  for (const cs of M.content_scripts || []) { (cs.js || []).forEach(push); (cs.css || []).forEach(push); }
  push(M.action && M.action.default_popup);
  push(M.side_panel && M.side_panel.default_path);
  Object.values(M.icons || {}).forEach(push);
  Object.values((M.action && M.action.default_icon) || {}).forEach(push);
}
const missRef = refs.filter((r) => !fs.existsSync(R(r)));
if (missRef.length) bad('manifest 引用了不存在的文件：' + missRef.join(', '));
else ok(`manifest 的 ${refs.length} 个引用全部存在`);

/* ------------------------------ 2. HTML 引用 ------------------------------ */
console.log('\n[2] HTML 引用');
let htmlBad = 0;
for (const f of FILES.filter((x) => x.endsWith('.html'))) {
  const src = read(R(f));
  const dir = path.dirname(R(f));
  const list = [];
  for (const m of src.matchAll(/<link[^>]+href="([^"]+)"/g)) list.push(m[1]);
  for (const m of src.matchAll(/<script[^>]+src="([^"]+)"/g)) list.push(m[1]);
  for (const r of list) {
    if (/^(https?:|data:|#|\/)/.test(r)) continue;
    /* `popup.js?v=2` 这种带查询串的引用要按文件路径判存在，别把 `?v=2` 当成文件名 */
    const abs = path.resolve(dir, r.split(/[?#]/)[0]);
    if (!fs.existsSync(abs)) { bad(`${f}: 引用了不存在的 ${r}`); htmlBad++; continue; }
    if (!abs.startsWith(ROOT + path.sep)) { bad(`${f}: 引用越出扩展根 ${r}`); htmlBad++; }
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/.test(src)) { bad(`${f}: 含内联 <script>（MV3 CSP 会拦）`); htmlBad++; }
  if (/\son(click|change|input|load|error)\s*=/.test(src)) { bad(`${f}: 含内联事件属性`); htmlBad++; }
}
if (!htmlBad) ok('所有 HTML 引用可解析，无内联脚本/事件');

/* ------------------------------ 3. 语法 ------------------------------ */
console.log('\n[3] JS 语法');
let synBad = 0;
for (const f of FILES.filter((x) => x.endsWith('.js') && !x.startsWith('tools/'))) {
  try { execFileSync(process.execPath, ['--check', R(f)], { stdio: 'pipe' }); }
  catch (e) { bad(`${f}: ${String(e.stderr || '').split('\n').filter(Boolean).slice(0, 2).join(' ')}`); synBad++; }
}
if (!synBad) ok(`${FILES.filter((x) => x.endsWith('.js') && !x.startsWith('tools/')).length} 个 JS 语法通过`);

/* ------------------------------ 4. 注册与菜单 ------------------------------ */
console.log('\n[4] 模块注册 / 菜单 / 存储键');
for (const f of FILES.filter((x) => x.startsWith('bg/') && x.endsWith('.js') && x !== 'bg/core.js')) {
  const src = read(R(f));
  const stem = path.basename(f, '.js');
  /* 带后缀的（06-video.js）是模块内的辅助脚本，由 core.js 用 importScripts 带进来后
     挂到 FB 上给同模块调用，本身不接消息 —— 它不该有 FB.reg，模块号也不是 m06-video。
     只有纯数字的 bg/<mod>.js 才是「一个模块一个 handler」。 */
  if (!/^\d+$/.test(stem)) {
    if (/FB\.reg\('/.test(src)) bad(`${f}: 辅助脚本不该自己 FB.reg（模块号由 bg/${stem.split('-')[0]}.js 注册）`);
    continue;
  }
  const mod = 'm' + stem;
  const regs = [...src.matchAll(/FB\.reg\('([^']+)'/g)].map((m) => m[1]);
  if (regs.length !== 1) bad(`${f}: FB.reg 出现 ${regs.length} 次（应为 1）`);
  else if (regs[0] !== mod) bad(`${f}: 注册的模块号 ${regs[0]} 与文件名不符（应为 ${mod}）`);
}
/* 注释里提到 removeAll 是在解释「为什么不能这么做」，不是调用，所以只查真正的代码。
   这里必须是逐字符状态机，不能拿正则硬抠：
     · `x.contextMenus /*c* / . removeAll()` 这种把注释塞在成员访问中间的写法，
       两条正则都过不去，会把真调用当成注释剥掉；
     · 字符串里的 "/*" 与 "* /" 会让块注释正则一路吞到下一个注释结尾，
       中间那段真代码就凭空消失了。
   状态机同时认得 ' " ` 三种引号、模板里的 ${} 和 / 开头的正则字面量，
   遇到换行就结束 // 注释，块注释只在未闭合时才影响后面的字符。 */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  /* 用栈记模板表达式的花括号深度：`a${ b + `c${d}` }e` 这种嵌套不能靠一个布尔量 */
  const tmpl = [];
  let mode = 'code';       // code | line | block | sq | dq | tpl | regex
  let braceInTpl = 0;
  /* 正则里的字符类可以写裸 `/`（`/[\\/:*?"<>|]/` 就长这样），
     字符类里的 `/` 不结束字面量，得单独记一层。 */
  let inClass = false;
  let prevSig = '';        // 上一个非空白、非注释字符，用来判断 / 是不是正则开头
  /* 紧挨在 / 前面的那个整词。`x / y` 里是 `x`（除号），`return /re/` 里是
     `return`（正则）。只看单个字符会把 `return` 末尾的 `n` 当成标识符、把正则
     当成除号，接着正则里的引号又开出一个字符串，把后面的真代码整段吞掉。 */
  let word = '';
  const KW_BEFORE_REGEX = /^(return|case|typeof|void|delete|throw|in|of|do|else|yield|await|new)$/;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += c; }
      i++;
      continue;
    }
    if (mode === 'block') {
      if (c === '*' && c2 === '/') { mode = 'code'; i += 2; }
      else i++;
      continue;
    }
    if (mode === 'sq' || mode === 'dq') {
      out += c;
      if (c === '\\') { out += src[i + 1] || ''; i += 2; continue; }
      if ((mode === 'sq' && c === "'") || (mode === 'dq' && c === '"')) mode = 'code';
      prevSig = c;
      i++;
      continue;
    }
    if (mode === 'tpl') {
      out += c;
      if (c === '\\') { out += src[i + 1] || ''; i += 2; continue; }
      if (c === '`') { mode = tmpl.pop() || 'code'; i++; continue; }
      if (c === '$' && c2 === '{') { tmpl.push('tpl'); out += c2; braceInTpl = 1; mode = 'code'; i += 2; continue; }
      prevSig = c;
      i++;
      continue;
    }
    if (mode === 'regex') {
      out += c;
      if (c === '\\') { out += src[i + 1] || ''; i += 2; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { mode = 'code'; inClass = false; }
      i++;
      continue;
    }
    /* mode === 'code' */
    if (c === '/' && c2 === '/') { mode = 'line'; i += 2; continue; }
    if (c === '/' && c2 === '*') { mode = 'block'; i += 2; continue; }
    if (c === "'") { mode = 'sq'; out += c; word = ''; i++; continue; }
    if (c === '"') { mode = 'dq'; out += c; word = ''; i++; continue; }
    if (c === '`') { mode = 'tpl'; out += c; word = ''; i++; continue; }
    if (c === '/') {
      /* 正则字面量只在运算符位置出现；`a / b` 这种除法的左边是标识符或右括号。
         判断错一次不会漏报（顶多多扫一段），所以这里只要「看起来不像除法」就当正则。 */
      const looksDivide = /[\w$)\]'"`]$/.test(prevSig)
        && !KW_BEFORE_REGEX.test(word);
      if (!looksDivide) { mode = 'regex'; word = ''; out += c; i++; continue; }
    }
    if (braceInTpl) {
      if (c === '{') braceInTpl++;
      else if (c === '}') {
        braceInTpl--;
        if (braceInTpl === 0) { mode = 'tpl'; out += c; i++; continue; }
      }
    }
    out += c;
    if (!/\s/.test(c)) prevSig = c;
    if (/[A-Za-z0-9_$]/.test(c)) word += c; else word = '';
    i++;
  }
  return out;
}
/* 剥注释这一层自己也要有夹具：它一错，下面的 removeAll 检查就变成摆设。
   尤其是「注释塞在成员访问中间」和「正则字符类里的裸 /」这两种写法——
   前者剥完剩下 `x.contextMenus  .  removeAll()`，所以检测正则里两边的空白也要认。 */
const RM = /contextMenus\s*\.\s*removeAll/;
(function stripSelfTest() {
  const cases = [
    ['真调用', 'x.contextMenus.removeAll()', true],
    ['注释紧跟对象', 'x./*c*/contextMenus.removeAll()', true],
    ['注释夹在点和名字之间', 'x.contextMenus /*c*/ . /*c*/ removeAll()', true],
    ['行注释里提到', '// chrome.contextMenus.removeAll()\nfoo()', false],
    ['块注释里提到', '/* chrome.contextMenus.removeAll() */\nfoo()', false],
    ['两行夹着的块注释里提到', 'a()\n/* 说明：\n   contextMenus.removeAll() 会清掉别人的菜单\n*/\nb()', false],
    ['return 后面跟正则，正则里的引号不能开一个字符串', 'function f(){return /["]/;}\nx.contextMenus.removeAll()', true],
    ['正则里的引号不能让后面的代码失踪', 'var r = /[\'"]/g; x.contextMenus.removeAll()', true],
    ['正则字符类里的裸 / 不能吃掉后面的代码', 'var r = /[\\/:*?"<>|]/g\nx.contextMenus.removeAll()', true],
    ['字符串里的注释符不能吃掉后面的代码', 'var s = "/* 别剥 */"; x.contextMenus.removeAll()', true],
    ['模板里的注释符不能吃掉后面的代码', 'var t = `${"/*"} `; x.contextMenus.removeAll()', true],
  ];
  let n = 0;
  for (const [label, code, want] of cases) {
    if (RM.test(stripComments(code)) !== want) { bad(`剥注释自测失败：${label}`); n++; }
  }
  if (!n) ok(`${cases.length} 条剥注释夹具通过`);
})();
if (FILES.filter((f) => f.endsWith('.js')).some((f) => RM.test(stripComments(read(R(f)))))) bad('仍存在 contextMenus.removeAll（会清掉其它模块的菜单）');

const BARE = new Set(['settings', 'queue', 'history', 'stats', 'recent', 'snapshots', 'timestamps',
  'protectedTabs', 'jobs', 'pendingScanTabId', 'presets', 'lastConfig', 'lastExport', 'layoutTemplates', 'batchJob']);
let bareHits = 0;
for (const f of FILES.filter((x) => x.endsWith('.js') && !x.startsWith('tools/'))) {
  const src = read(R(f));
  for (const m of src.matchAll(/chrome\.storage\.(?:local|session)\.(?:get|set|remove)\(([^)]{0,200})\)/g)) {
    for (const lit of m[1].matchAll(/'([^']+)'/g)) {
      if (BARE.has(lit[1])) { bad(`${f}: 裸存储键 '${lit[1]}'`); bareHits++; }
    }
  }
}
if (!bareHits) ok('无裸存储键（全部带 mNN. 前缀）');

/* ------------------------------ 4.5 内容脚本依赖 ------------------------------ */
console.log('\n[4.5] 内容脚本的 FBKit 依赖是否都在 manifest 里按序加载');
{
  const provided = new Map();          // 成员名 -> 提供它的文件
  for (const f of FILES.filter((x) => /^shared\/js\/[^/]+\.js$/.test(x))) {
    for (const m of read(R(f)).matchAll(/\bK\.([A-Za-z_$][\w$]*)\s*=/g)) provided.set(m[1], f);
  }
  let depBad = 0;
  for (const cs of (M && M.content_scripts) || []) {
    const js = cs.js || [];
    const sharedLoaded = js.filter((p) => p.startsWith('shared/js/'));
    for (const pageFile of js.filter((p) => !p.startsWith('shared/js/'))) {
      const src = read(R(pageFile));
      const used = new Set([...src.matchAll(/\bK\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
      for (const member of used) {
        const owner = provided.get(member);
        if (!owner) { bad(`${pageFile}: 用到 K.${member}，但没有任何 shared/js 提供它`); depBad++; continue; }
        if (!sharedLoaded.includes(owner)) { bad(`${pageFile}: 用到 K.${member}（在 ${owner} 里），但 manifest 没加载该文件`); depBad++; continue; }
        if (js.indexOf(owner) > js.indexOf(pageFile)) { bad(`${pageFile}: ${owner} 必须排在它前面`); depBad++; }
      }
    }
  }
  if (!depBad) ok('内容脚本的 K.* 依赖全部满足，且加载顺序正确');
}

/* ------------------------------ 5. 运行时 ------------------------------ */
console.log('\n[5] 运行时：假的 chrome 跑真后台');

function memArea(bag, touched) {
  const pick = (keys) => {
    if (keys == null) return Object.fromEntries(Object.entries(bag));
    if (typeof keys === 'string') return keys in bag ? { [keys]: bag[keys] } : {};
    if (Array.isArray(keys)) { const o = {}; for (const k of keys) if (k in bag) o[k] = bag[k]; return o; }
    const o = {}; for (const k of Object.keys(keys)) o[k] = k in bag ? bag[k] : keys[k]; return o;
  };
  return {
    get: async (keys) => { const r = pick(keys); Object.keys(r).forEach((k) => touched.add(k)); return r; },
    set: async (obj) => { Object.keys(obj).forEach((k) => { touched.add(k); bag[k] = obj[k]; }); },
    remove: async (keys) => { (Array.isArray(keys) ? keys : [keys]).forEach((k) => { delete bag[k]; }); },
    clear: async () => { for (const k of Object.keys(bag)) delete bag[k]; },
  };
}

const localBag = {}, sessionBag = {};
const touchedLocal = new Set(), touchedSession = new Set();
const listeners = [];
const noopEvent = () => ({ addListener() {}, removeListener() {}, hasListener: () => false });

const chrome = {
  runtime: {
    lastError: undefined,
    onMessage: { addListener: (fn) => listeners.push(fn), removeListener() {}, hasListener: () => false },
    onInstalled: noopEvent(), onStartup: noopEvent(),
    sendMessage: async () => {},
    getURL: (p) => 'chrome-extension://test/' + p,
  },
  storage: { local: memArea(localBag, touchedLocal), session: memArea(sessionBag, touchedSession) },
  tabs: {
    query: async () => [], get: async (id) => ({ id, url: 'https://example.com/' }),
    sendMessage: async () => ({}), create: async () => {},
    onActivated: noopEvent(), onUpdated: noopEvent(), onRemoved: noopEvent(), onReplaced: noopEvent(),
  },
  windows: { onFocusChanged: noopEvent(), getAll: async () => [{ id: 1 }] },
  downloads: { download: async () => 1, cancel: async () => {}, onChanged: noopEvent() },
  contextMenus: {
    create: () => {}, update: () => {}, remove: (id, cb) => { cb && cb(); }, removeAll: (cb) => { cb && cb(); },
    onClicked: noopEvent(),
  },
  alarms: { create: () => {}, clear: (n, cb) => { cb && cb(); }, onAlarm: noopEvent() },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {}, setOptions: () => {} },
  permissions: { contains: async () => false, request: async () => false },
  scripting: { executeScript: async () => [{ result: { ok: true, items: [] } }] },
  notifications: { create: () => {} },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
};

const ctx = vm.createContext({ chrome, console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Promise });
ctx.self = ctx;
ctx.globalThis = ctx;

ctx.importScripts = function (...files) {
  for (const f of files) {
    const abs = R(f.replace(/^\//, ''));
    if (!fs.existsSync(abs)) throw new Error('importScripts 找不到 ' + f);
    vm.runInContext(read(abs), ctx, { filename: abs });
  }
};

const baseGlobals = new Set(Object.keys(ctx));
try {
  vm.runInContext(read(R('bg/core.js')), ctx, { filename: 'bg/core.js' });
  ok('bg/core.js 及其三个模块加载成功');
} catch (e) {
  bad('后台加载失败：' + e.message + '\n' + (e.stack || '').split('\n')[1]);
}

const leaked = Object.keys(ctx).filter((k) => !baseGlobals.has(k) && !['self', 'globalThis'].includes(k));
if (leaked.some((k) => !['FB', 'FBKit', 'FBStream'].includes(k))) bad('后台污染全局：' + leaked.join(', '));
else ok('后台只暴露 ' + leaked.join(', '));

const FB = ctx.FB;
if (!FB || typeof FB.reg !== 'function') bad('FB 未挂到 self 上');
else {
  const ids = [...FB.handlers.keys()].sort();
  const want = ['m03', 'm04', 'm05', 'm06'];
  if (ids.join(',') !== want.join(',')) bad('已注册模块：' + ids.join(',') + '（应为 ' + want.join(',') + '）');
  else ok('已注册模块：' + ids.join(', '));
}

async function dispatch(msg) {
  let responded = false, out;
  for (const l of listeners) {
    const ret = l(msg, { tab: { id: 1 } }, (v) => { if (!responded) { responded = true; out = v; } });
    if (ret === true) break;
    if (responded) break;
  }
  await new Promise((r) => setTimeout(r, 40));
  return responded ? out : '__NO_RESPONSE__';
}

const cases = [];
async function expect(name, cond, detail) {
  if (cond) { cases.push(true); ok(name); }
  else { cases.push(false); bad(name + ' → ' + detail); }
}

const r1 = await dispatch({ __m: 'm03', type: 'getQueue' });
await expect('m03.getQueue 返回队列', r1 && r1.ok === true && Array.isArray(r1.queue), JSON.stringify(r1));

const r2 = await dispatch({ __m: 'm04', type: 'getState' });
await expect('m04.getState 返回 jobs/history/settings',
  r2 && r2.ok === true && Array.isArray(r2.jobs) && Array.isArray(r2.history) && r2.settings && typeof r2.settings === 'object',
  JSON.stringify(r2));

const r3 = await dispatch({ __m: 'm05', type: 'getState' });
await expect('m05.getState 返回 counts/settings/stats',
  r3 && r3.ok === true && r3.counts && r3.settings && r3.stats, JSON.stringify(r3));

const r4 = await dispatch({ type: 'getState' });
await expect('无 __m 的消息不被任何模块接管（不抢答）', r4 === '__NO_RESPONSE__', JSON.stringify(r4));

const r5 = await dispatch({ __m: 'm99', type: 'getState' });
await expect('未注册模块号不响应', r5 === '__NO_RESPONSE__', JSON.stringify(r5));

const r6 = await dispatch({ __m: 'm03', type: 'setSettings', settings: { concurrency: 9 } });
await expect('m03.setSettings 生效', r6 && r6.ok === true && r6.settings.concurrency === 9, JSON.stringify(r6));

const [q3, q4, q5] = [await dispatch({ __m: 'm03', type: 'getQueue' }),
  await dispatch({ __m: 'm04', type: 'getState' }),
  await dispatch({ __m: 'm05', type: 'getState' })];
const cross = (q4.settings || {}).concurrency === 9 || (q5.settings || {}).concurrency === 9;
await expect('m03 的设置没有污染 m04/m05', !cross, JSON.stringify({ m04: q4.settings, m05: q5.settings }));

const keys = [...touchedLocal, ...touchedSession];
const badKeys = keys.filter((k) => !/^m0[1-5]\./.test(k));
await expect('存储访问全部带模块前缀（共 ' + new Set(keys).size + ' 个键）', badKeys.length === 0, badKeys.join(', '));

const r7 = await dispatch({ __m: 'm03', type: 'cancel', id: 'nope' });
await expect('同类型消息只落到自己模块（m03.cancel 不炸）', r7 && r7.ok === true, JSON.stringify(r7));

console.log('\n' + '─'.repeat(58));
if (hard) { console.log(`✗ 失败 ${hard} 项`); process.exit(1); }
console.log('✓ 全部通过');
