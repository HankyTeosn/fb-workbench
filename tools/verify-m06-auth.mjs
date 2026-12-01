// 账户令牌：OAuth 链接、跳转解析、存取、授权窗口流程。
//
// 这里跑的是 06/auth.js 的真源码（不是抄一份），断不进去就直接红。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06/auth.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, '06/popup.html'), 'utf8');
const POPUP = fs.readFileSync(path.join(ROOT, '06/popup.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(ROOT, '06/content.js'), 'utf8');

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
};
const ok = (name, cond, why) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (why ? '\n      ' + why : '')); }
};

/* ── 沙箱 ───────────────────────────────────────────────────────────── */
function sandbox() {
  const tabsL = [], winL = [];
  const st = {};
  const created = [], removed = [];
  const ctx = {
    window: {},
    chrome: {
      runtime: { lastError: null },
      tabs: {
        onUpdated: {
          addListener(fn) { tabsL.push(fn); },
          removeListener(fn) { const i = tabsL.indexOf(fn); if (i >= 0) tabsL.splice(i, 1); },
        },
      },
      windows: {
        create(opts, cb) { created.push(opts); setTimeout(() => cb({ id: 9 }), 0); },
        remove(id, cb) { removed.push(id); if (cb) cb(); },
        onRemoved: {
          addListener(fn) { winL.push(fn); },
          removeListener(fn) { const i = winL.indexOf(fn); if (i >= 0) winL.splice(i, 1); },
        },
      },
      storage: {
        local: {
          async get(k) { const o = {}; if (st[k] !== undefined) o[k] = st[k]; return o; },
          async set(obj) { Object.assign(st, obj); },
          async remove(k) { delete st[k]; },
        },
      },
    },
    URL, URLSearchParams, setTimeout, clearTimeout, Date,
  };
  new Function('window', 'chrome', 'URL', 'URLSearchParams', 'setTimeout', 'clearTimeout', 'Date',
    SRC + '\n')(ctx.window, ctx.chrome, URL, URLSearchParams, setTimeout, clearTimeout, Date);
  return {
    A: ctx.window.FBAuth,
    chrome: ctx.chrome,
    created, removed, st,
    fire(url) { tabsL.slice().forEach((fn) => fn(9, { url }, { url })); },
    listeners: () => tabsL.length,
    closeWin(id) { winL.slice().forEach((fn) => fn(id)); },
    winListeners: () => winL.length,
  };
}

const REDIRECT = 'https://tm-ac.mobvista.com/xmp/facebook/auth';
const LONG = 'EAAJPVgM3nhMBTLWkpG3jaQFThO0bP7Sx3LONGLONGTOKEN'.padEnd(80, 'x');
const SHORT = 'EAAJPVgM3nhMBTLWkpG3jaQFThO0bP7Sx3SHORTTOKEN'.padEnd(80, 'y');

/* ── [1] OAuth 链接 ─────────────────────────────────────────────────── */
console.log('[1] OAuth 链接');
{
  const b = sandbox();
  const u = new URL(b.A.oauthUrl());
  eq('域名是 FB 的授权页', u.hostname, 'www.facebook.com');
  eq('client_id 是 Mobvista 的 app', u.searchParams.get('client_id'), '650180793179667');
  eq('redirect 指向他们的域名', u.searchParams.get('redirect_uri'), REDIRECT);
  eq('隐式授权（token 回在 fragment）', u.searchParams.get('response_type'), 'token');
  const scope = String(u.searchParams.get('scope') || '').split(',');
  ok('scope 含 catalog_management（目录广告要）', scope.includes('catalog_management'), scope.join(','));
  ok('scope 含 business_management（读 BM 下的户要）', scope.includes('business_management'));
  ok('scope 含 ads_management', scope.includes('ads_management'));
  ok('scope 含 pages_manage_ads', scope.includes('pages_manage_ads'));
  eq('scope 一共 12 项', scope.length, 12);
}

/* ── [2] 跳转解析 ───────────────────────────────────────────────────── */
console.log('[2] 跳转解析');
{
  const b = sandbox();
  const p = b.A.parseRedirect(REDIRECT + '#access_token=' + SHORT + '&long_lived_token=' + LONG
    + '&expires_in=6141&data_access_expiration_time=1803341859');
  eq('优先取 long_lived_token', p.token, LONG);
  eq('标成长期令牌', p.longLived, true);
  ok('长期令牌的过期时间在 40 天以上', p.expiresAt - Date.now() > 40 * 864e5,
    '差了 ' + Math.round((p.expiresAt - Date.now()) / 864e5) + ' 天');

  const q = b.A.parseRedirect(REDIRECT + '#access_token=' + SHORT + '&expires_in=600');
  eq('没有长期令牌时用短的', q.token, SHORT);
  eq('短的不标长期', q.longLived, false);
  const left = q.expiresAt - Date.now();
  ok('短的按 expires_in 算过期（约 10 分钟）', left > 8 * 60e3 && left < 12 * 60e3,
    '还剩 ' + Math.round(left / 1000) + ' 秒');

  const r = b.A.parseRedirect(REDIRECT + '#access_token=' + SHORT);
  const l2 = r.expiresAt - Date.now();
  ok('没给 expires_in 时按两小时兜底', l2 > 100 * 60e3 && l2 < 140 * 60e3,
    '还剩 ' + Math.round(l2 / 60000) + ' 分钟');

  const fragment = 'access_token=' + SHORT + '&expires_in=6141';
  eq('粘贴完整回调仍优先取长期令牌', b.A.parseRedirect(REDIRECT + '#' + fragment + '&long_lived_token=' + LONG).token, LONG);
  eq('粘贴仅含井号的片段', b.A.parseRedirect('#' + fragment).token, SHORT);
  eq('粘贴不含井号的裸片段', b.A.parseRedirect(fragment).token, SHORT);
  eq('粘贴时去掉外层空白、换行和引号', b.A.parseRedirect(' \n"\n' + REDIRECT + '#' + fragment + '\n"\n ').token, SHORT);
  eq('回调片段允许额外的 state 参数', b.A.parseRedirect(REDIRECT + '#' + fragment + '&state=%3Ffrom%3Dhistory').token, SHORT);
  eq('粘贴完整 URL 时忽略查询串令牌', b.A.parseRedirect(REDIRECT + '?access_token=' + LONG + '#state=history').token, '');
  eq('粘贴纯查询串时不读令牌', b.A.parseRedirect('?' + fragment).token, '');
  eq('粘贴其他域名的完整 URL 时不读令牌', b.A.parseRedirect('https://example.test/xmp/facebook/auth#' + fragment).token, '');
  eq('粘贴同域其他路径的完整 URL 时不读令牌', b.A.parseRedirect('https://tm-ac.mobvista.com/other#' + fragment).token, '');
  eq('粘贴去掉协议的 URL 时不当成裸片段', b.A.parseRedirect('tm-ac.mobvista.com/xmp/facebook/auth#' + fragment).token, '');
  eq('粘贴非 HTTPS 的回调 URL 时不读令牌', b.A.parseRedirect('http://tm-ac.mobvista.com/xmp/facebook/auth#' + fragment).token, '');
  eq('完整回调取片段中的令牌，忽略查询串中的长期令牌', b.A.parseRedirect(REDIRECT + '?long_lived_token=' + LONG + '#' + fragment).token, SHORT);
  eq('自动取 URL 的入口不接受裸片段', b.A.tokenFromUrl(fragment), '');
}

/* ── [3] 不该采信的地址 ─────────────────────────────────────────────── */
console.log('[3] 不该采信的地址');
{
  const b = sandbox();
  eq('没有 hash', b.A.tokenFromUrl(REDIRECT), '');
  eq('hash 是空的', b.A.tokenFromUrl(REDIRECT + '#'), '');
  eq('域名不对', b.A.tokenFromUrl('https://evil.example.com/xmp/facebook/auth#access_token=' + LONG), '');
  eq('路径不对', b.A.tokenFromUrl('https://tm-ac.mobvista.com/other#access_token=' + LONG), '');
  eq('令牌太短（占位符）', b.A.tokenFromUrl(REDIRECT + '#access_token=abc'), '');
  eq('只有 query 没有 hash', b.A.tokenFromUrl(REDIRECT + '?access_token=' + LONG), '');
  eq('空串', b.A.tokenFromUrl(''), '');
  eq('null', b.A.tokenFromUrl(null), '');
  eq('不是 URL', b.A.tokenFromUrl('不是地址'), '');
  const denied = b.A.parseRedirect(REDIRECT + '#error=access_denied&error_description=User+denied');
  eq('用户拒绝授权时没有令牌', denied.token, '');
}

/* ── [4] 存取 ───────────────────────────────────────────────────────── */
console.log('[4] 存取');
{
  const b = sandbox();
  eq('一开始没有', await b.A.read(), null);
  const saved = await b.A.save({ token: LONG, expiresAt: Date.now() + 30 * 864e5, longLived: true });
  eq('存下来带 token', saved.token, LONG);
  eq('标了来源', saved.src, 'oauth');
  const back = await b.A.read();
  eq('读得回来', back.token, LONG);
  ok('有存下来时 isFresh 为真', b.A.isFresh(back));
  await b.A.clear();
  eq('清掉之后读不到', await b.A.read(), null);
  eq('clear 后 isFresh 为假', b.A.isFresh(null), false);
}

/* ── [5] isFresh 的边界 ─────────────────────────────────────────────── */
console.log('[5] isFresh 的边界');
{
  const b = sandbox();
  const now = Date.now();
  ok('还剩 1 小时算新鲜', b.A.isFresh({ token: LONG, expiresAt: now + 3600e3 }));
  ok('还剩 1 分钟算不新鲜（留了 3 分钟余量）', !b.A.isFresh({ token: LONG, expiresAt: now + 60e3 }));
  ok('已过期', !b.A.isFresh({ token: LONG, expiresAt: now - 1000 }));
  ok('没有 token', !b.A.isFresh({ token: '', expiresAt: now + 864e5 }));
  ok('null', !b.A.isFresh(null));
}

/* ── [6] 授权窗口 ───────────────────────────────────────────────────── */
console.log('[6] 授权窗口');
{
  // 正常：开窗 → 跳到 redirect → 拿到 → 关窗
  const b = sandbox();
  const p = b.A.authorize();
  await new Promise((r) => setTimeout(r, 5));
  eq('开了一个弹窗', b.created.length, 1);
  eq('弹窗类型是 popup', b.created[0].type, 'popup');
  ok('弹窗打开的是授权页', String(b.created[0].url).startsWith('https://www.facebook.com/dialog/oauth?'));
  b.fire(REDIRECT + '#access_token=' + SHORT + '&long_lived_token=' + LONG);
  const got = await p;
  eq('拿到长期令牌', got.token, LONG);
  ok('关掉了弹窗', b.removed.includes(9), '关过 ' + JSON.stringify(b.removed));
  eq('监听器都摘干净了', b.listeners(), 0);
  eq('窗口监听也摘了', b.winListeners(), 0);

  // 中间跳几次无关页面不该误采
  const b2 = sandbox();
  const p2 = b2.A.authorize();
  await new Promise((r) => setTimeout(r, 5));
  b2.fire('https://www.facebook.com/login');
  b2.fire('https://www.facebook.com/dialog/oauth?client_id=1');
  let settled = false;
  p2.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((r) => setTimeout(r, 20));
  eq('中间的页面不会让它提前结束', settled, false);
  b2.fire(REDIRECT + '#access_token=' + SHORT);
  eq('最后那条才算', (await p2).token, SHORT);

  // 用户点叉关窗
  const b3 = sandbox();
  const p3 = b3.A.authorize();
  await new Promise((r) => setTimeout(r, 5));
  b3.closeWin(9);
  const e3 = await p3.then(() => null, (e) => e);
  ok('关掉窗口会立刻报错，不干等 5 分钟', e3 && /关掉/.test(e3.message), e3 && e3.message);

  // 超时
  const b4 = sandbox();
  const p4 = b4.A.authorize({ timeoutMs: 60 });
  const e4 = await p4.then(() => null, (e) => e);
  ok('超时会报错并说清几分钟', e4 && /授权超时/.test(e4.message), e4 && e4.message);
  eq('超时也把监听器摘了', b4.listeners(), 0);
}

/* ── [7] ensure 的「没到期不弹」 ────────────────────────────────────── */
console.log('[7] ensure 的「没到期不弹」');
{
  const b = sandbox();
  await b.A.save({ token: LONG, expiresAt: Date.now() + 20 * 864e5, longLived: true });
  const got = await b.A.ensure();
  eq('有能用的就原样返回', got.token, LONG);
  eq('不该开窗口', b.created.length, 0);

  const b2 = sandbox();
  const silent = await b2.A.ensure({ silent: true });
  eq('silent 且没有令牌时返回 null', silent, null);
  eq('silent 时不弹窗', b2.created.length, 0);

  const b3 = sandbox();
  await b3.A.save({ token: LONG, expiresAt: Date.now() - 1000 });
  const p3 = b3.A.ensure();
  await new Promise((r) => setTimeout(r, 5));
  eq('过期了才会开窗口', b3.created.length, 1);
  b3.fire(REDIRECT + '#long_lived_token=' + LONG);
  const got3 = await p3;
  eq('拿到并保存', got3.token, LONG);
  ok('存进了 storage', b3.st['m06.oauth'] && b3.st['m06.oauth'].token === LONG);
}

/* ── [8] 内容脚本优先用 OAuth 令牌 ──────────────────────────────────── */
console.log('[8] 内容脚本优先用 OAuth 令牌');
{
  const i0 = CONTENT.indexOf('async function oauthToken(fresh) {');
  /* getToken 现在薄包装在 getTokenEx 外面；要看「先查 OAuth」得看 getTokenEx。 */
  const i1 = CONTENT.indexOf('async function getTokenEx(retried) {');
  ok('content.js 里有 oauthToken()', i0 >= 0);
  ok('它定义在 getToken 之前', i0 >= 0 && i1 > i0);
  /* 切 2600：getToken 开头那段注释在讲「为什么要记代数」，比原来长了不少，
     900 切不到 candidateTokens 那一行，会误判成「没先查 OAuth」。 */
  const fn = CONTENT.slice(i1, i1 + 2600);
  const oa = fn.indexOf('await oauthToken()');
  const cand = fn.indexOf('await candidateTokens()');
  ok('getToken 先查 OAuth', oa > 0 && cand > oa, 'oauth@' + oa + ' cand@' + cand);
  ok('拿到就标 source=oauth', /source:\s*'oauth'/.test(fn));
  ok('读的是 m06.oauth', /chrome\.storage\.local\.get\('m06\.oauth'\)/.test(CONTENT));
  ok('过期就不返回', /Number\(saved\.expiresAt \|\| 0\) <= Date\.now\(\)/.test(CONTENT));
}

/* ── [9] 界面接线 ───────────────────────────────────────────────────── */
console.log('[9] 界面接线');
{
  ok('popup.html 引了 auth.js', /<script src="auth\.js"><\/script>/.test(HTML));
  ok('auth.js 在 popup.js 之前', HTML.indexOf('src="auth.js"') < HTML.indexOf('src="popup.js"'));
  ok('有令牌状态胶囊', /id="authPill"/.test(HTML));
  ok('有授权按钮', /id="authBtn"/.test(HTML));
  ok('有清除按钮', /id="authClearBtn"/.test(HTML));
  ok('提示里写明了默认存 50 天', /50 天/.test(HTML));
  ok('提示里写明了令牌会送到对方服务器', /送到他们的服务器/.test(HTML));
  ok('提示里写了怎么换成自己的 App', /clientId/.test(HTML) && /redirect/.test(HTML));
  ok('popup 有 renderAuth', /async function renderAuth\(\)/.test(POPUP));
  ok('popup 有 fmtLeft', /function fmtLeft\(ms\)/.test(POPUP));
  ok('授权按钮接了 authorize', /A\.authorize\(\)/.test(POPUP));
  ok('清除按钮接了 clear', /A\.clear\(\)/.test(POPUP));
  ok('初始化时画一次令牌状态', /renderAuth\(\);\n\}\)\(\);/.test(POPUP));
}

/* 用真实 popup 事件处理验证粘贴和设置写入，只替换 DOM 与 Chrome 的外部接口。 */
console.log('[10] 粘贴和设置交互');
{
  const b = sandbox();
  const elements = new Map();
  const handlers = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) {
      const classes = new Set(id === 'authPasteBox' ? ['hidden'] : []);
      elements.set(id, {
        value: '', classList: {
          contains: (name) => classes.has(name),
          remove: (name) => classes.delete(name),
          toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
        },
        addEventListener(event, fn) { handlers.set(id + ':' + event, fn); },
        setAttribute(name, value) { this[name] = value; },
        focus() {},
      });
    }
    return elements.get(id);
  };
  b.chrome.runtime.getManifest = () => ({ version: '0' });
  const bindOnly = POPUP.replace(/\n  loadIgnored\(\);\r?\n[\s\S]+$/, '\n})();');
  new Function('window', 'document', 'chrome', bindOnly)(
    { FBAuth: b.A, UI: { toast() {} } }, { getElementById, querySelectorAll: () => [] }, b.chrome);

  const click = (id) => handlers.get(id + ':click')();
  ok('粘贴区默认收起且标明折叠状态', /class="hidden mt-6" id="authPasteBox"/.test(HTML)
    && /id="authPasteToggle" aria-expanded="false"/.test(HTML));
  click('authPasteToggle');
  const input = getElementById('authPaste');
  input.value = REDIRECT + '?access_token=' + LONG;
  await click('authPasteBtn');
  eq('粘贴查询串后没有写入 OAuth 存储', b.st['m06.oauth'], undefined);
  input.value = '#access_token=' + LONG + '&long_lived_token=' + LONG;
  await click('authPasteBtn');
  eq('点击粘贴保存写入 m06.oauth 并更新令牌状态',
    [b.st['m06.oauth']?.token, b.st['m06.oauth']?.src, getElementById('authPill').textContent],
    [LONG, 'paste', '令牌 有效']);
  eq('保存后清空文本并收起粘贴区',
    [input.value, getElementById('authPasteBox').classList.contains('hidden'), getElementById('authPasteToggle')['aria-expanded']],
    ['', true, 'false']);

  const box = getElementById('noBlockWarn');
  const change = handlers.get('noBlockWarn:change');
  box.checked = true;
  await change();
  const checked = b.st['m06.noBlockWarn'];
  box.checked = false;
  await change();
  eq('限流提醒复选框将勾选和取消写为布尔值', [checked, b.st['m06.noBlockWarn']], [true, false]);
}

console.log(fail ? `\n✗ ${fail} 项失败，${pass} 项通过` : `\n✓ 账户令牌全部通过（${pass} 项）`);
process.exit(fail ? 1 : 0);
