/* 05 标签管家 · 清扫判据

   跑法：node tools/verify-m05-sweep.mjs

   sweep() 会自动回收用户没在用的标签 —— 判错一条就是替用户关东西。
   它有十几道守卫，每道都对应一种「这人还在用，别动」的理由。
   这里把 bg/05.js 的 hostOf / isWhitelisted / isInternal / sweep 原样抽出来，
   用 mock 的 chrome.windows / chrome.tabs 逐条验：该保住的都保住了，该收的收得掉。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, 'bg', '05.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

/* bg/*.js 是顶层缩进的函数，结尾是 "\n}\n" */
function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n}\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 3);
}

const BODY = [
  "let S = { enabled: true, idleMinutes: 30, keepRecent: 3, skipAudio: true, whitelist: [] };",
  'let T = {};',
  'let stats = { reclaimed: 0, bytes: 0, lastAt: 0 };',
  'let recent = [];',
  'let protectedTabs = {};',
  'const EST_BYTES = 1048576;',
  'async function load() {}',
  'function persistLocal() {}',
  'function updateBadge() {}',
  'function persistSessionSoon() {}',
  sliceFn(SRC, 'function hostOf(url)'),
  sliceFn(SRC, 'function isWhitelisted(url)'),
  sliceFn(SRC, 'function isInternal(url)'),
  sliceFn(SRC, 'async function sweep(reason)'),
  'return { hostOf, isWhitelisted, isInternal, sweep,',
  '  setS: function (v) { S = Object.assign({}, S, v); },',
  '  setT: function (v) { T = v; },',
  '  setProtected: function (v) { protectedTabs = v; },',
  '  getStats: function () { return stats; },',
  '  getRecent: function () { return recent; } };',
].join('\n');

/* 造一个窗口；每个 tab 用简短描述，id 就是下标 + 1 */
function makeTabs(specs) {
  return specs.map((s, i) => Object.assign({
    id: i + 1, active: false, pinned: false, discarded: false, audible: false,
    status: 'complete', autoDiscardable: true, title: 'T' + (i + 1), url: 'https://a.com/x',
  }, s));
}

/* 跑一次 sweep；T 里默认把所有标签都设成「很久没动」 */
async function run(specs, opts = {}) {
  const now = Date.now();
  const tabs = makeTabs(specs);
  const discarded = [];
  const chromeMock = {
    windows: { getAll: async () => [{ id: 1, incognito: !!opts.incognito, tabs }] },
    tabs: {
      discard: async (id) => { discarded.push(id); },
    },
  };
  const mod = new Function('chrome', BODY)(chromeMock);
  mod.setS(Object.assign({ enabled: true, idleMinutes: 30, keepRecent: 3, skipAudio: true, whitelist: [] }, opts.settings || {}));
  const map = {};
  tabs.forEach((t) => { map[t.id] = now - 60 * 60000; });   /* 默认一小时没动，超过 30 分钟阈值 */
  Object.keys(opts.timestamps || {}).forEach((k) => { map[k] = opts.timestamps[k](now); });
  mod.setT(map);
  if (opts.protected) mod.setProtected(opts.protected);
  const r = await mod.sweep('test');
  return { r, discarded, tabs, mod };
}

console.log('[1] 域名与内部页判定');
{
  const mod = new Function('chrome', BODY)({});
  mod.setS({ whitelist: ['example.com'] });
  check('子域也算白名单', mod.isWhitelisted('https://a.example.com/x') === true, '');
  check('白名单带 www 前缀也认', mod.isWhitelisted('https://www.example.com/') === true, '');
  check('不同域名不算', mod.isWhitelisted('https://notexample.com/') === false, '');
  check('后缀相同的钓鱼域名不算（example.com.evil.net）',
    mod.isWhitelisted('https://example.com.evil.net/') === false, '');
  check('chrome:// 是内部页', mod.isInternal('chrome://settings') === true, '');
  check('扩展页是内部页', mod.isInternal('chrome-extension://abc/x.html') === true, '');
  check('普通网页不是内部页', mod.isInternal('https://a.com/') === false, '');
  check('坏 URL 不炸，hostOf 给空串', mod.hostOf('not a url') === '', JSON.stringify(mod.hostOf('not a url')));
}

console.log('[2] 该保住的都保住了');
{
  const base = [
    { active: true, url: 'https://on.com/' },           /* 1 当前活动 */
    { pinned: true, url: 'https://pin.com/' },          /* 2 钉住的 */
    { url: 'https://sound.com/', audible: true },        /* 3 正在放声音 */
    { url: 'https://soon.com/', status: 'loading' },     /* 4 正在加载 */
    { url: 'https://auto.com/', autoDiscardable: false },/* 5 站点声明别丢 */
    { url: 'https://chrome-ok.com/' },                   /* 6 有正常时间戳 → 该收 */
  ];
  const { discarded } = await run(base);
  check('当前活动标签不动', discarded.indexOf(1) < 0, JSON.stringify(discarded));
  check('钉住的标签不动', discarded.indexOf(2) < 0, JSON.stringify(discarded));
  check('正在放声音的标签不动', discarded.indexOf(3) < 0, JSON.stringify(discarded));
  check('正在加载的标签不动', discarded.indexOf(4) < 0, JSON.stringify(discarded));
  check('autoDiscardable=false 的标签不动', discarded.indexOf(5) < 0, JSON.stringify(discarded));
  check('条件都不挡的照收', discarded.indexOf(6) >= 0, JSON.stringify(discarded));
}

console.log('[3] 白名单与内部页');
{
  const { discarded } = await run([
    { url: 'https://keep.example.com/a' },   /* 1 */
    { url: 'chrome://settings' },            /* 2 */
    { url: 'https://www.facebook.com/ads/library/?x=1' }, /* 3 工作页路径 */
    { url: 'https://kill.com/' },            /* 4 */
  ], { settings: { whitelist: ['example.com'] } });
  check('白名单域名下的不收', discarded.indexOf(1) < 0, JSON.stringify(discarded));
  check('chrome:// 不收', discarded.indexOf(2) < 0, JSON.stringify(discarded));
  check('Ads Library 工作页不收', discarded.indexOf(3) < 0, JSON.stringify(discarded));
  check('普通页面收', discarded.indexOf(4) >= 0, JSON.stringify(discarded));
}

console.log('[4] 时间戳');
{
  const now = Date.now();
  const { discarded } = await run([
    { url: 'https://recent.com/' },   /* 1 刚动过 */
    { url: 'https://old.com/' },      /* 2 很久没动 */
  ], { settings: { keepRecent: 0 }, timestamps: { 1: (n) => n - 60000 } });
  check('没超时的不收', discarded.indexOf(1) < 0, JSON.stringify(discarded));
  check('超时的收', discarded.indexOf(2) >= 0, JSON.stringify(discarded));

  /* 没有任何时间戳（我们没记，Chrome 也没记）→ 保守跳过 */
  const r2 = await run([{ url: 'https://unknown.com/' }], { settings: { keepRecent: 0 }, timestamps: { 1: () => 0 } });
  check('拿不到任何时间戳的，宁可不收', r2.discarded.length === 0, JSON.stringify(r2.discarded));
}

console.log('[5] LRU 保留最近几个');
{
  const now = Date.now();
  const { discarded } = await run([
    { url: 'https://a/' }, { url: 'https://b/' }, { url: 'https://c/' }, { url: 'https://d/' }, { url: 'https://e/' },
  ], {
    settings: { keepRecent: 3 },
    timestamps: {
      1: (n) => n - 500 * 60000,   /* 最旧 */
      2: (n) => n - 400 * 60000,
      3: (n) => n - 300 * 60000,
      4: (n) => n - 200 * 60000,   /* 第三新，保留 */
      5: (n) => n - 100 * 60000,   /* 第二新，保留 */
    },
  });
  check('最近 3 个不动', discarded.indexOf(3) < 0 && discarded.indexOf(4) < 0 && discarded.indexOf(5) < 0, JSON.stringify(discarded));
  check('更旧的被收', discarded.indexOf(1) >= 0 && discarded.indexOf(2) >= 0, JSON.stringify(discarded));
}

console.log('[6] 全局开关与窗口');
{
  const r1 = await run([{ url: 'https://a.com/' }], { settings: { enabled: false } });
  check('总开关关着就一个都不收', r1.discarded.length === 0 && r1.r.reason === 'disabled', JSON.stringify(r1.r));

  const r2 = await run([{ url: 'https://a.com/' }], { incognito: true });
  check('无痕窗口不碰', r2.discarded.length === 0, JSON.stringify(r2.discarded));

  const r3 = await run([{ url: 'https://a.com/' }], { protected: { 1: true } });
  check('手动保护过的标签不动', r3.discarded.length === 0, JSON.stringify(r3.discarded));

  const r4 = await run([{ url: 'https://a.com/', discarded: true }]);
  check('已经挂起的标签不重复处理', r4.discarded.length === 0, JSON.stringify(r4.discarded));
}

console.log('[7] 收完的记账');
{
  const { discarded, mod } = await run([{ url: 'https://x.com/' }, { url: 'https://y.com/' }], { settings: { keepRecent: 0 } });
  check('收掉的条数对得上', discarded.length === 2, JSON.stringify(discarded));
  check('stats.reclaimed 跟着加', mod.getStats().reclaimed === 2, String(mod.getStats().reclaimed));
  check('回收记录写了标题和时间（用户能回看）',
    mod.getRecent().length === 2 && !!mod.getRecent()[0].at, JSON.stringify(mod.getRecent().length));
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 清扫判据全部通过（${assertions} 项）`);
