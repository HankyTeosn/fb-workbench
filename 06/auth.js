'use strict';
/* 账户令牌：用 OAuth 拿一个标准 token，让 Graph 请求不再依赖 adsmanager 页签。

   为什么需要它。现在所有 Graph 请求都借页面里的令牌——那是从 adsmanager 页面的
   资源里扒出来的，绑在 c_user / xs 这两个 cookie 上。同一个 token 拿到 Node 里
   直接请求会回 `code 1 Invalid request`，只有在那个页面里发才通（实测：页面上
   20 条带 token 的请求全在 adsmanager-graph.facebook.com，不是 graph.facebook.com）。
   于是「批量建到多个户」就被页签绑住了：必须先有一个 adsmanager 页签，还得操心
   它停在哪个户。

   OAuth 拿到的 token 是标准的：不绑 cookie，能在任何地方直接发。这才有可能做到
   「不管页签停在哪、甚至没有页签」也能建。

   代价：令牌属于签发它的那个 App。现在借的是 Mobvista 的（client_id 650180793179667），
   他们改 scope 或者下架，这条路就断。想彻底自主就自己注册一个 FB App，只改下面
   的 clientId 与 redirect 两行，别的代码一行不动。

   注意 redirect 指向的是 Mobvista 的域名，不是我们的扩展页。代价是授权完成那一刻，
   同一个 token 也会被送到他们的服务器上。这一点写在 UI 提示里，不藏着。 */

(function () {
  const OAUTH = Object.freeze({
    clientId: '650180793179667',
    redirect: 'https://tm-ac.mobvista.com/xmp/facebook/auth',
    redirectHost: 'tm-ac.mobvista.com',
    redirectPath: '/xmp/facebook/auth',
    /* catalog_management 是目录广告要的；business_management 是读 BM 下的户要的。
       少一个，对应的功能就会在运行时报「没有权限」，而那时候报错点离这里很远。 */
    scope: [
      'public_profile',
      'ads_management',
      'ads_read',
      'pages_read_engagement',
      'pages_show_list',
      'business_management',
      'pages_manage_ads',
      'catalog_management',
      'pages_manage_metadata',
      'pages_manage_engagement',
      'pages_read_user_content',
      'pages_manage_posts',
    ].join(','),
  });

  const TOKEN_KEY = 'm06.oauth';
  /* 提前 3 分钟算过期：卡在边角上过期，比提前问一次烦人得多。 */
  const SKEW_MS = 3 * 60 * 1000;
  /* long_lived_token 是 60 天的。不知道它确切何时失效（返回里没有它的过期时间），
     按 50 天估——估早了只是多问一次授权，估晚了是用户建到一半突然全红。 */
  const LONG_MS = 50 * 24 * 60 * 60 * 1000;

  function oauthUrl() {
    return 'https://www.facebook.com/dialog/oauth'
      + '?client_id=' + encodeURIComponent(OAUTH.clientId)
      + '&redirect_uri=' + encodeURIComponent(OAUTH.redirect)
      + '&scope=' + encodeURIComponent(OAUTH.scope)
      + '&response_type=token';
  }

  /* 完整地址必须是指定的 HTTPS 回调，只读 fragment，因为隐式授权不会把令牌放进 query。
     只有用户主动粘贴的非 URL 形状才可当作裸 fragment，自动监听跳转时不走这个兜底。 */
  function parseRedirect(url, allowBare = true) {
    const out = { token: '', expiresAt: 0, longLived: false, userId: '' };
    const input = String(url == null ? '' : url).trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
    let u;
    try { u = new URL(input); } catch (e) { /* 裸片段不是 URL，下面单独校验其形状 */ }
    let fragment;
    if (u) {
      if (u.origin !== 'https://' + OAUTH.redirectHost || u.pathname !== OAUTH.redirectPath) return out;
      fragment = u.hash.slice(1);
    } else {
      // 逐个参数校验，避免把相对地址、查询串或混在文本里的 token 当成授权片段。
      if (!allowBare || !/^#?[\w.-]+=[^&#?\s]*(?:&[\w.-]+=[^&#?\s]*)*$/.test(input)) return out;
      fragment = input.replace(/^#/, '');
    }
    if (!fragment) return out;
    const q = new URLSearchParams(fragment);

    /* 优先 long_lived_token：同一个跳转里 access_token 是短命的（一两小时），
       long_lived_token 才是能存起来慢慢用的那个。 */
    const long = q.get('long_lived_token') || '';
    const short = q.get('access_token') || '';
    const usable = function (t) { return typeof t === 'string' && t.length >= 60; };

    if (usable(long)) {
      out.token = long;
      out.longLived = true;
      out.expiresAt = Date.now() + LONG_MS;
    } else if (usable(short)) {
      out.token = short;
      const n = Number(q.get('expires_in'));
      /* 没有 expires_in 就当它两小时后过期——短令牌不会比这更长寿。 */
      out.expiresAt = Date.now() + (Number.isFinite(n) && n > 0 ? n * 1000 : 2 * 60 * 60 * 1000);
    }
    return out;
  }

  /* 只挑令牌，别的都不要。UI 上「拿到没有」只关心这一件事。 */
  function tokenFromUrl(url) {
    return parseRedirect(url, false).token;
  }

  function isFresh(saved) {
    if (!saved || !saved.token) return false;
    return Number(saved.expiresAt || 0) > Date.now() + SKEW_MS;
  }

  async function read() {
    try {
      const got = await chrome.storage.local.get(TOKEN_KEY);
      const saved = got && got[TOKEN_KEY];
      return saved && saved.token ? saved : null;
    } catch (e) {
      return null;
    }
  }

  async function save(info) {
    const rec = {
      token: info.token,
      expiresAt: Number(info.expiresAt) || 0,
      longLived: !!info.longLived,
      at: Date.now(),
      src: info.src || 'oauth',
    };
    await chrome.storage.local.set({ [TOKEN_KEY]: rec });
    return rec;
  }

  async function clear() {
    try { await chrome.storage.local.remove(TOKEN_KEY); } catch (e) { /* 清不掉也不影响下次覆盖 */ }
  }

  /* 开一个授权弹窗，等它跳到 redirect 那一瞬间把令牌捞出来，然后关窗。
     这条路能走通，是因为我们有 tabs 权限，能读到窗口里那次跳转的完整地址。 */
  async function authorize(opts) {
    const o = opts || {};
    const url = oauthUrl();
    let winId = 0;
    try {
      const win = await new Promise(function (resolve, reject) {
        chrome.windows.create({ url: url, type: 'popup', width: 560, height: 760 }, function (w) {
          const e = chrome.runtime.lastError;
          if (e) reject(new Error(String(e.message || e))); else resolve(w);
        });
      });
      winId = (win && win.id) || 0;
    } catch (e) {
      throw new Error('打不开授权窗口：' + ((e && e.message) || e));
    }
    if (!winId) throw new Error('打不开授权窗口');

    const timeoutMs = Number(o.timeoutMs) || 5 * 60 * 1000;
    try {
      const got = await new Promise(function (resolve, reject) {
        let settled = false;
        let timer = 0;
        function finish(fn, val) {
          if (settled) return;
          settled = true;
          try { clearTimeout(timer); } catch (e) { /* ignore */ }
          try { chrome.tabs.onUpdated.removeListener(onUpdated); } catch (e) { /* ignore */ }
          try { chrome.windows.onRemoved.removeListener(onRemoved); } catch (e) { /* ignore */ }
          fn(val);
        }
        function look(u) {
          const hit = parseRedirect(u, false);
          if (hit.token) finish(resolve, hit);
        }
        function onUpdated(tabId, info, tab) {
          look((info && info.url) || (tab && tab.url) || '');
        }
        /* 用户手动关掉授权窗（点叉）时，跳转事件永远不会来——别在这儿干等 5 分钟。 */
        function onRemoved(id) {
          if (id === winId) finish(reject, new Error('授权窗口被关掉了'));
        }
        timer = setTimeout(function () {
          finish(reject, new Error('授权超时（' + Math.round(timeoutMs / 60000) + ' 分钟没拿到令牌）。'
            + '可能是卡在登录或两步验证上，重新点一次授权再试。'));
        }, timeoutMs);
        chrome.tabs.onUpdated.addListener(onUpdated);
        chrome.windows.onRemoved.addListener(onRemoved);
      });
      return got;
    } finally {
      try { chrome.windows.remove(winId, function () { void chrome.runtime.lastError; }); } catch (e) { /* 已经关了 */ }
    }
  }

  /* 「没到期就别弹」的唯一入口：有能用的就返回，没有才去授权。
     真用起来发现令牌失效（401 / OAuthException）时，调用方应该 clear() 后再来一次。 */
  async function ensure(opts) {
    const o = opts || {};
    const saved = await read();
    if (saved && isFresh(saved)) return saved;
    if (o.silent) return null;
    const got = await authorize(o);
    return await save(got);
  }

  window.FBAuth = {
    OAUTH: OAUTH,
    TOKEN_KEY: TOKEN_KEY,
    oauthUrl: oauthUrl,
    parseRedirect: parseRedirect,
    tokenFromUrl: tokenFromUrl,
    isFresh: isFresh,
    read: read,
    save: save,
    clear: clear,
    authorize: authorize,
    ensure: ensure,
  };
})();
