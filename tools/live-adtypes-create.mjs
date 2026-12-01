/* 真机：拿表里的真实数据，用 06/content.js 的真函数拼出创意，实际建一条再删掉。

   这是 tools/live-adtypes-check.mjs 的「后半步」：那个只查「东西在不在、有没有权限」，
   这个真的发 POST /adcreatives，看 Meta 收不收。为什么要真发一次——帖子被建成普通
   视频广告那次，本地结构和回归全绿，用户那边是三条全红；结构对不等于 Meta 认。

   四条硬规矩（都是实测踩出来的）：
     1) 请求必须在页面里发。同一个 token，Node 里 fetch graph.facebook.com 回
        `[1] Invalid request`，页面里 fetch 同一个地址 200 —— 令牌跟 c_user/xs 绑定，
        不带 cookie 就不算登录着。扩展的后台能发，是因为它在 host_permissions 下照样带 cookie。
     2) body 用 content.js 的真函数生成，不在这抄一份。抄的那份改坏了也不会红。
     3) 默认只「拼出来看一眼」，加 --apply 才真发 POST。真发的一定会 DELETE 掉；
        删不掉会明确报出来，不假装干净。
     4) 每条只建一条。这是自测，不是重建。

   用法：
     # 只看拼出来的 body（不发任何写请求）
     node tools/live-adtypes-create.mjs --port=57151 --act=1900000000000047 \
       --post="<桌面>\帖子.xlsx" --lang="<桌面>\多语言.xlsx"

     # 真建一条、验完删掉
     node tools/live-adtypes-create.mjs --port=57151 --act=1900000000000047 \
       --post="<桌面>\帖子.xlsx" --apply

   退出码：0 全部通过 / 2 有条目失败 / 1 环境问题（连不上、取不到令牌） */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const flag = (name) => argv.indexOf('--' + name) >= 0;

const PORT = Number(arg('port', '57151'));
const ACT = String(arg('act', '')).replace(/^act_/, '');
const APPLY = flag('apply');
if (!ACT) {
  console.error('要 --act=<广告账户 id>');
  process.exit(1);
}
const FILES = {
  post: arg('post', '<桌面>\\帖子.xlsx'),
  catalog: arg('catalog', '<桌面>\\巴铁.xlsx'),
  lang: arg('lang', '<桌面>\\多语言.xlsx'),
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------- 从 content.js 切真函数 ---------- */

const CSRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

function sliceFn(sig) {
  const i = CSRC.indexOf(sig);
  if (i < 0) throw new Error('content.js 里找不到 ' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < CSRC.length; k += 1) {
    const c = CSRC[k];
    if (c === '{') { depth += 1; started = true; }
    else if (c === '}') {
      depth -= 1;
      if (started && depth === 0) return CSRC.slice(i, k + 1);
    }
  }
  throw new Error('content.js 里 ' + sig + ' 的花括号没配平');
}

/* 按依赖顺序。multiCreative 要用 thumbHashFor / thumbErrorFor / labeled（在函数体内定义），
   catalogCreative 和 singleCreative 要用 j。漏一个就是 ReferenceError。 */
const PARTS = [
  'function j(v) {',
  'function thumbHashFor(ad, videoId) {',
  'function thumbErrorFor(ad, videoId) {',
  'function postCreative(ad) {',
  'function catalogCreative(ad, pageId, igId) {',
  'function singleCreative(ad, pageId, one, igId) {',
  'function multiCreative(ad, pageId, langs, label, igId) {',
];
const CREATIVE_CTX = {};
CREATIVE_CTX.globalThis = CREATIVE_CTX;
new Function('globalThis', PARTS.map(sliceFn).join('\n') + '\n'
  + ' globalThis.__post = postCreative;'
  + ' globalThis.__catalog = catalogCreative;'
  + ' globalThis.__single = singleCreative;'
  + ' globalThis.__multi = multiCreative;')(CREATIVE_CTX);

/* ---------- 读表 ---------- */

const PLAN_CTX = {
  TextDecoder, TextEncoder, Promise, console, Uint8Array, ArrayBuffer, DataView,
  Math, JSON, String, Number, Object, Array, parseInt, parseFloat, isNaN, Date, RegExp, Error,
  URL, setTimeout, clearTimeout,
};
PLAN_CTX.globalThis = PLAN_CTX;
vm.createContext(PLAN_CTX);
for (const rel of ['01/lib/engine/00-ns.js', '01/lib/engine/40-xlsx.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), PLAN_CTX, { filename: rel });
}
new Function('globalThis', fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8'))(PLAN_CTX);

async function loadPlan(file) {
  const parsed = await PLAN_CTX.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(file)));
  return PLAN_CTX.FBImportPlan.buildPlan({ headers: parsed.headers, rows: parsed.rows }, {});
}

function firstOf(plan, kind) {
  if (!plan || !Array.isArray(plan.campaigns)) return null;
  for (const c of plan.campaigns) {
    for (const s of (c.adsets || [])) {
      for (const a of (s.ads || [])) {
        if (a.kind === kind) return { set: s, ad: a };
      }
    }
  }
  return null;
}

/* ---------- CDP ---------- */

function cdpEval(wsUrl, expression, timeoutMs = 90000) {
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
      const m = re.exec(t);
      if (m) return m[1];
    }
  } catch (e) {}
  return '';
})()`;

/* ---------- 建一条创意，验完删掉 ---------- */

const POST_ONE = `(async () => {
  const T = __T__, ACT = __ACT__, BODY = __BODY__;
  const fd = new URLSearchParams();
  Object.keys(BODY).forEach(function (k) {
    fd.set(k, typeof BODY[k] === 'string' ? BODY[k] : JSON.stringify(BODY[k]));
  });
  fd.set('access_token', T);
  const r = await fetch('https://graph.facebook.com/v22.0/act_' + ACT + '/adcreatives',
    { method: 'POST', credentials: 'include', body: fd });
  const j = await r.json();
  const out = { status: r.status, id: '', error: '' };
  if (j.id) {
    out.id = j.id;
    try {
      const d = await fetch('https://graph.facebook.com/v22.0/' + j.id + '?access_token=' + T,
        { method: 'DELETE', credentials: 'include' });
      const dt = await d.text();
      out.deleted = d.status === 200 && dt.indexOf('"success":true') >= 0;
      out.deleteRaw = dt.slice(0, 160);
    } catch (e) {
      out.deleted = false;
      out.deleteRaw = String((e && e.message) || e);
    }
  } else if (j.error) {
    out.error = '[' + j.error.code + (j.error.error_subcode ? '/' + j.error.error_subcode : '') + '] '
      + (j.error.message || '');
  } else {
    out.error = JSON.stringify(j).slice(0, 300);
  }
  return JSON.stringify(out);
})()`;

/* ---------- 主流程 ---------- */

const pagesAll = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
const pages = pagesAll.filter((t) => t.type === 'page'
  && /adsmanager\.facebook\.com/.test(t.url || '') && t.webSocketDebuggerUrl);
if (!pages.length) {
  console.error('这个端口上没有可调试的 Ads Manager 页签（端口 ' + PORT + '）');
  process.exit(1);
}

let token = '';
let page = null;
for (const p of pages) {
  try {
    const t = await cdpEval(p.webSocketDebuggerUrl, GRAB_TOKEN, 8000);
    if (t) { token = t; page = p; break; }
  } catch (_) { /* 试下一个 */ }
}
if (!token) {
  console.error('取不到令牌——先在 Ads Manager 页签上刷新一次');
  process.exit(1);
}

console.log('目标户 act_' + ACT + '  令牌 ' + token.slice(0, 6) + '…(' + token.length + ')');
console.log(APPLY ? '模式：真建（验完删）' : '模式：只拼不建（加 --apply 才发 POST）');

const todo = [];

if (fs.existsSync(FILES.post)) {
  const hit = firstOf(await loadPlan(FILES.post), 'post');
  if (hit) todo.push({ tag: '帖子', kind: 'post', ad: hit.ad, set: hit.set });
  else console.log('帖子表里没有 kind=post 的广告，跳过');
}
if (fs.existsSync(FILES.catalog)) {
  const hit = firstOf(await loadPlan(FILES.catalog), 'catalog');
  if (hit) todo.push({ tag: '目录', kind: 'catalog', ad: hit.ad, set: hit.set });
  else console.log('目录表里没有 kind=catalog 的广告，跳过');
}
if (fs.existsSync(FILES.lang)) {
  const hit = firstOf(await loadPlan(FILES.lang), 'video');
  if (hit && (hit.ad.languages || []).length > 1) {
    todo.push({ tag: '多语言', kind: 'video', ad: hit.ad, set: hit.set });
  } else {
    console.log('多语言表里没读到「视频 + 多于 1 个语言位」的广告，跳过');
  }
}

if (!todo.length) {
  console.error('没有可验的条目——检查 --post / --catalog / --lang 的路径');
  process.exit(1);
}

let failed = 0;

for (const item of todo) {
  const ad = item.ad;
  const pageId = String(ad.pageId || item.set.pageId || '');
  if (!pageId) {
    console.log('✗ ' + item.tag + '：这条广告没有主页，按理不会走到这（plan 应该已经拦了）');
    failed += 1;
    continue;
  }
  let body = null;
  try {
    if (item.kind === 'post') body = CREATIVE_CTX.__post(ad);
    else if (item.kind === 'catalog') body = CREATIVE_CTX.__catalog(ad, pageId, '');
    else if ((ad.languages || []).length > 1) body = CREATIVE_CTX.__multi(ad, pageId, ad.languages, ad.name, '');
    else body = CREATIVE_CTX.__single(ad, pageId, (ad.languages || [])[0] || {}, '');
  } catch (e) {
    console.log('✗ ' + item.tag + '：拼不出创意 —— ' + ((e && e.message) || e));
    failed += 1;
    continue;
  }
  if (!body) {
    console.log('✗ ' + item.tag + '：函数返回空（素材缺字段）');
    failed += 1;
    continue;
  }
  /* 函数返回的可能是 { body } 也可能是 body 本身，两种都吃 */
  const payload = body.body && typeof body.body === 'object' ? body.body : body;

  const brief = Object.keys(payload).filter((k) => k !== 'name').join('+');
  console.log('');
  console.log('== ' + item.tag + ' ==  主页 ' + pageId + '  字段 ' + brief);
  console.log('  ' + JSON.stringify(payload).slice(0, 600));

  if (!APPLY) continue;

  const expr = POST_ONE
    .replace('__T__', JSON.stringify(token))
    .replace('__ACT__', JSON.stringify(ACT))
    .replace('__BODY__', JSON.stringify(payload));
  let res;
  try {
    res = JSON.parse(await cdpEval(page.webSocketDebuggerUrl, expr, 120000));
  } catch (e) {
    console.log('  ✗ 请求没发出去：' + ((e && e.message) || e));
    failed += 1;
    continue;
  }
  if (res.id) {
    console.log('  ✓ 建成了 id=' + res.id + (res.deleted ? '（已删掉）' : ' ⚠ 没删掉：' + (res.deleteRaw || '')));
    if (!res.deleted) failed += 1;
  } else {
    console.log('  ✗ Meta 拒了：' + res.error);
    failed += 1;
  }
}

console.log('');
console.log(failed === 0
  ? (APPLY ? '全部通过：拼得出、Meta 收、删干净。' : '全部拼得出（没发写请求）。')
  : '有 ' + failed + ' 项没过，上面标 ✗ 的就是。');
process.exit(failed === 0 ? 0 : 2);
