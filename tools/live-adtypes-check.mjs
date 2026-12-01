/* 真机：验证三种形态在目标户里到底能不能用。

   为什么要有它：帖子/目录/多语言三种形态的 body，本地只能验「结构拼得对不对」，
   验不了「Meta 认不认」。用户遇到的那次失败（帖子被建成普通视频广告）
   恰恰是结构错、本地测试全绿也没发现的那一类。

   一个绕不开的坑（实测出来的，不是我猜的）：
   同一个 access_token，从 Node 里直接 fetch graph.facebook.com 会得到
   `[1] Invalid request`；从 Ads Manager 页面的 JS 里 fetch 同样的地址却是 200。
   差别是 cookie —— 这个令牌是跟 c_user / xs 绑定的，光有令牌串不算「登录着」。
   所以请求必须在页面里发（credentials:'include'），不能在 Node 里发。
   扩展的后台 service worker 能发，也是因为它在 host_permissions 下照样带 cookie。

   它只做只读请求，不建任何对象：
     1) 从本机已登录的 Ads Manager 页签里取 access_token（跟扩展同一套取法：
        读 performance 资源条目里的 access_token，不注入主世界）；
     2) 查登录身份、目标户状态、这个户可用的主页；
     3) 帖子：逐条 GET /<owner>_<post>，看帖子可读、owner 是否在本户可用主页里；
     4) 目录：GET /<productSet> 与 GET /<catalog>，看商品集与目录在不在；
     5) 多语言：GET /<video> 看视频在不在、以及每条的语言位数。

   用法：
     node tools/live-adtypes-check.mjs --port=57151 --act=1900000000000047
     node tools/live-adtypes-check.mjs --port=57151 --act=1900000000000047 \
       --post="<桌面>\帖子.xlsx" --catalog="<桌面>\巴铁.xlsx" \
       --lang="<桌面>\多语言.xlsx"

   只报结论和 Meta 的原始错误码，不改任何东西。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : dflt;
};

const PORT = Number(arg('port', '57151'));
const act = String(arg('act', '')).replace(/^act_/, '');
if (!act) {
  console.error('要 --act=<广告账户 id>');
  process.exit(1);
}
const FILES = {
  post: arg('post', '<桌面>\\帖子.xlsx'),
  catalog: arg('catalog', '<桌面>\\巴铁.xlsx'),
  lang: arg('lang', '<桌面>\\多语言.xlsx'),
};

/* ---------- CDP ---------- */

function cdpEval(wsUrl, expression, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const timer = setTimeout(() => {
      try { ws.close(); } catch (_) {}
      reject(new Error('CDP 超时'));
    }, timeoutMs);
    ws.addEventListener('open', () => {
      id += 1;
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true },
      }));
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg.id) return;
      clearTimeout(timer);
      try { ws.close(); } catch (_) {}
      if (msg.error) { reject(new Error(msg.error.message || 'CDP 错误')); return; }
      if (msg.result && msg.result.exceptionDetails) {
        const d = msg.result.exceptionDetails;
        reject(new Error((d.exception && d.exception.description) || d.text || '页面里抛错了'));
        return;
      }
      const r = msg.result && msg.result.result;
      resolve(r ? r.value : undefined);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP 连不上 ' + wsUrl));
    });
  });
}

async function adsManagerPages() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const all = await res.json();
  const pages = all.filter((t) => t.type === 'page' && /adsmanager\.facebook\.com/.test(t.url || ''));
  /* 先把 webSocketDebuggerUrl 为空的剔掉：有些版本的同进程页签没有独立调试通道 */
  return pages.filter((p) => p.webSocketDebuggerUrl);
}

/* 跟 06/content.js 同一套取法：只读 performance 条目与内联 script，不注入主世界。 */
const GRAB_TOKEN = `(() => {
  try {
    for (const e of (performance.getEntriesByType('resource') || [])) {
      const m = String(e.name || '').match(/[?&]access_token=(EAA[A-Za-z0-9_-]{20,})/);
      if (m) return m[1];
    }
  } catch (e) {}
  try {
    for (const n of document.querySelectorAll('script:not([src])')) {
      const t = n.textContent || '';
      if (t.length < 40 || t.indexOf('access_token') < 0) continue;
      const re = /"access_token"\\s*:\\s*"(EAA[A-Za-z0-9_-]{20,})"/g;
      let m;
      while ((m = re.exec(t))) return m[1];
    }
  } catch (e) {}
  return '';
})()`;

/* ---------- 读表：跟 tools/check-ad-types.mjs 完全一样，共用一套解析 ---------- */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CTX = {
  TextDecoder, TextEncoder, Promise, console, Uint8Array, ArrayBuffer, DataView,
  Math, JSON, String, Number, Object, Array, parseInt, parseFloat, isNaN, Date, RegExp, Error,
  URL, setTimeout, clearTimeout,
};
CTX.globalThis = CTX;
vm.createContext(CTX);
for (const rel of ['01/lib/engine/00-ns.js', '01/lib/engine/40-xlsx.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), CTX, { filename: rel });
}
new Function('globalThis', fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8'))(CTX);

async function loadPlan(file) {
  const parsed = await CTX.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(file)));
  return CTX.FBImportPlan.buildPlan({ headers: parsed.headers, rows: parsed.rows }, {});
}

function collect(plan, want, n) {
  const ads = [];
  if (!plan || !Array.isArray(plan.campaigns)) return ads;
  for (const c of plan.campaigns) {
    for (const s of (c.adsets || [])) {
      for (const a of (s.ads || [])) {
        if (want && a.kind !== want) continue;
        ads.push({ camp: c.name, set: s, ad: a });
        if (ads.length >= n) return ads;
      }
    }
  }
  return ads;
}

/* ---------- 收集要查的 id ---------- */

const want = { postIds: [], setIds: [], catIds: [], videoIds: [], langCounts: [] };

if (fs.existsSync(FILES.post)) {
  const plan = await loadPlan(FILES.post);
  collect(plan, 'post', 10).forEach((r) => {
    const sid = String(r.ad.postId || '').trim();
    if (sid.indexOf('_') > 0 && want.postIds.indexOf(sid) < 0) want.postIds.push(sid);
  });
}
if (fs.existsSync(FILES.catalog)) {
  const plan = await loadPlan(FILES.catalog);
  collect(plan, 'catalog', 10).forEach((r) => {
    const set = String(r.set.productSetId || r.ad.productSetId || '').trim();
    const cat = String(r.set.catalogId || r.ad.catalogId || '').trim();
    if (set && want.setIds.indexOf(set) < 0) want.setIds.push(set);
    if (cat && want.catIds.indexOf(cat) < 0) want.catIds.push(cat);
  });
}
if (fs.existsSync(FILES.lang)) {
  const plan = await loadPlan(FILES.lang);
  collect(plan, 'video', 10).forEach((r) => {
    const v = String(r.ad.videoId || '').trim();
    if (v && want.videoIds.indexOf(v) < 0) want.videoIds.push(v);
    want.langCounts.push((r.ad.languages || []).length);
  });
}

/* ---------- 在页面里跑一遍只读查询 ---------- */

const IN_PAGE = `(async () => {
  const T = __T__;
  const ACT = __ACT__;
  const WANT = __WANT__;
  const V = 'v22.0';
  const calls = [];
  async function j(p, qs) {
    const u = new URL('https://graph.facebook.com/' + V + '/' + p);
    Object.keys(qs || {}).forEach(function (k) { u.searchParams.set(k, String(qs[k])); });
    u.searchParams.set('access_token', T);
    let status = 0;
    try {
      /* credentials:'include' 是关键：这个令牌跟 c_user/xs 绑定，
         不带 cookie 就是 [1] Invalid request（Node 里复现过）。 */
      const r = await fetch(u, { credentials: 'include' });
      status = r.status;
      let b;
      try { b = await r.json(); } catch (_) { b = { error: { message: '不是 JSON' } }; }
      calls.push(p);
      return { ok: r.ok && !b.error, status: status, body: b };
    } catch (e) {
      return { ok: false, status: status, body: { error: { message: String(e && e.message || e) } } };
    }
  }
  const out = { identity: null, account: null, pages: null, posts: [], sets: [], cats: [], vids: [], calls: calls };
  out.identity = await j('me', { fields: 'id,name' });
  out.account = await j('act_' + ACT, { fields: 'id,name,account_status,currency,disable_reason' });
  out.pages = await j('act_' + ACT + '/promote_pages', { fields: 'id,name', limit: '100' });
  for (const sid of WANT.postIds) out.posts.push({ id: sid, r: await j(sid, { fields: 'id,created_time,permalink_url' }) });
  for (const sid of WANT.setIds) out.sets.push({ id: sid, r: await j(sid, { fields: 'id,name,product_count' }) });
  for (const cid of WANT.catIds) out.cats.push({ id: cid, r: await j(cid, { fields: 'id,name' }) });
  for (const vid of WANT.videoIds) out.vids.push({ id: vid, r: await j(vid, { fields: 'id,status' }) });
  return JSON.stringify(out);
})()`;

function errOf(body) {
  const e = body && body.error;
  if (!e) return '';
  return '[' + e.code + (e.error_subcode ? '/' + e.error_subcode : '') + '] ' + (e.message || '');
}

/* ---------- 主流程 ---------- */

const pages = await adsManagerPages();
if (!pages.length) {
  console.error('这个端口上没有可调试的 Ads Manager 页签（端口 ' + PORT + '）');
  process.exit(1);
}

let token = '';
let usedPage = '';
for (const p of pages) {
  try {
    const t = await cdpEval(p.webSocketDebuggerUrl, GRAB_TOKEN, 8000);
    if (t) { token = t; usedPage = p; break; }
  } catch (_) { /* 试下一个 */ }
}
if (!token) {
  console.error('连了 ' + pages.length + ' 个 Ads Manager 页签，都取不到令牌——先在那个页面上刷新一次');
  process.exit(1);
}

console.log('令牌：' + token.slice(0, 6) + '…(' + token.length + ')');
console.log('取自：' + usedPage.url.slice(0, 100));

const expr = IN_PAGE
  .replace('__T__', JSON.stringify(token))
  .replace('__ACT__', JSON.stringify(act))
  .replace('__WANT__', JSON.stringify(want));

const raw = await cdpEval(usedPage.webSocketDebuggerUrl, expr, 120000);
const got = JSON.parse(raw);

const me = got.identity;
console.log('登录身份：' + (me.ok ? (me.body.name || '') + ' (' + me.body.id + ')' : errOf(me.body)));

const acc = got.account;
if (!acc.ok) {
  console.log('✗ 目标户读不到：' + errOf(acc.body) + '（HTTP ' + acc.status + '）');
  process.exit(1);
}
console.log('目标户：' + acc.body.name + '  状态 ' + acc.body.account_status
  + '  原因码 ' + (acc.body.disable_reason == null ? '未返回' : acc.body.disable_reason)
  + '  ' + acc.body.currency);

const pg = got.pages;
const usable = pg.ok && Array.isArray(pg.body.data) ? pg.body.data : [];
const usableIds = new Set(usable.map((p) => String(p.id)));
console.log('可用主页：' + (pg.ok ? usable.length + ' 个' : '读不到 ' + errOf(pg.body)));
if (usable.length) {
  console.log('  ' + usable.slice(0, 8).map((p) => p.id + ' ' + String(p.name || '').slice(0, 14)).join(' | '));
}

let bad = 0;

if (want.postIds.length) {
  console.log('');
  console.log('== 帖子（' + want.postIds.length + ' 条）==');
  for (const it of got.posts) {
    const owner = it.id.split('_')[0];
    const ownerOk = usableIds.has(owner);
    if (!it.r.ok || !ownerOk) bad += 1;
    console.log('  ' + it.id
    + '  归属=' + owner + (ownerOk ? '（本户可用）' : '（⚠ 不在这 ' + usable.length + ' 个主页里）')
    + '  ' + (it.r.ok ? '✓ 帖子可读 ' + String(it.r.body.created_time || '').slice(0, 10) : '✗ ' + errOf(it.r.body)));
  }
} else {
  console.log('');
  console.log('== 帖子：表里没读到 kind=post 的广告，跳过 ==');
}

if (want.setIds.length || want.catIds.length) {
  console.log('');
  console.log('== 目录 ==');
  for (const it of got.sets) {
    if (!it.r.ok) bad += 1;
    console.log('  商品集 ' + it.id + '  ' + (it.r.ok
      ? '✓ ' + (it.r.body.name || '') + '（' + it.r.body.product_count + ' 个商品）'
      : '✗ ' + errOf(it.r.body)));
  }
  for (const it of got.cats) {
    if (!it.r.ok) bad += 1;
    console.log('  目录 ' + it.id + '  ' + (it.r.ok ? '✓ ' + (it.r.body.name || '') : '✗ ' + errOf(it.r.body)));
  }
} else {
  console.log('');
  console.log('== 目录：表里没读到 kind=catalog 的广告，跳过 ==');
}

if (want.videoIds.length) {
  console.log('');
  console.log('== 多语言 ==');
  for (const it of got.vids) {
    if (!it.r.ok) bad += 1;
    console.log('  视频 ' + it.id + '  ' + (it.r.ok ? '✓ ' + String(it.r.body.status || '') : '✗ ' + errOf(it.r.body)));
  }
  const multi = want.langCounts.filter((n) => n > 1).length;
  console.log('  语言位：' + want.langCounts.join('、')
    + '（' + multi + '/' + want.langCounts.length + ' 条 >1 语言位，走 asset_feed_spec）');
}

console.log('');
console.log(bad === 0 ? '全部可读，没发现权限/存在性缺口。' : '有 ' + bad + ' 项不通，上面标 ✗ 的就是。');
console.log('共 ' + got.calls.length + ' 次只读请求，没建任何对象。');
process.exit(bad === 0 ? 0 : 2);
