/* 08 · 违规通知清理（被动技能）— 网络层
 *
 * 这个模块没有界面、没有按钮、不需要谁去点。装上扩展、打开 facebook.com 就自动干活：
 * 把「垃圾信息 / 内容已移除 / 我们移除了部分内容」这类处罚通知从数据里摘掉，
 * 连「查看全部 (19)」那个计数一起减。用户看不到它们，也就不会被反复提醒。
 *
 * 为什么放在 MAIN world 并且 document_start：
 *   要抢在 Facebook 自己的脚本之前把 window.fetch 换掉，晚一步就漏掉首屏那批请求。
 *   跑在 ISOLATED world 里改不了页面的 window.fetch（两边是两个 window）。
 *
 * 为什么只匹配 www / web，不匹配 business：
 *   business.facebook.com 上已经有 06/folder-hook.js 在钩 fetch 和 XHR，
 *   两个 MAIN world 钩子叠在一起，谁后装的谁先看到响应，顺序一变就出怪问题。
 *   通知页在 www 上，business 那边不需要这个。
 *
 * 为什么排除 adsmanager / billing_hub：
 *   那两个页面的 graphql 响应又多又大，我们一条处罚通知也不会命中，
 *   白付 clone + JSON.parse 的开销。manifest 里用 exclude_matches 挡掉。
 *
 * 开关（在 facebook.com 的 console 里跑，改完刷新）：
 *   localStorage['fbw.notif.net'] = '0'     关掉网络过滤
 *   localStorage['fbw.notif.debug'] = '1'   打日志
 * 统计：window.__fbwNotifNet
 */
(function () {
  'use strict';

  var stats = { rewrote: 0, removed: 0, countFixed: 0, skipped: 0, urls: Object.create(null) };
  window.__fbwNotifNet = stats;

  function flag(name, dflt) {
    try {
      var v = window.localStorage.getItem('fbw.notif.' + name);
      return v === null ? dflt : v === '1';
    } catch (e) { return dflt; }
  }

  var DEBUG = flag('debug', false);
  function log(s) { if (DEBUG) console.log('%c[fbw·notif]', 'color:#1877f2', s); }

  if (!flag('net', true)) { log('net filter disabled by localStorage'); return; }

  /* 强命中：这几个词只有「真的被处罚」的通知里才会出现。
   * 中英文各一份，英文统一加 i —— 少一个 i 就会漏掉 "spam" / "SPAM"，
   * 用户看到的就是「有的删了有的没删」。 */
  var HIT = [
    /我们移除了/,
    /内容已移除/,
    /帖子已移除/,
    /已移除你的/,
    /违反了社群守则/,
    /违反了社区守则/,
    /\bWe removed\b/i,
    /\bwas removed\b/i
  ];

  /* 弱命中：只有出现在**标题**里才认。
   *
   * 这两个词混进来是因为通知标题常常就是「垃圾信息」四个字；
   * 但如果对正文也判，一条正常通知的正文写着「今天收到一堆垃圾信息」就会被整条摘掉。
   * 标题出现 → 基本可以确定是处罚通知；正文出现 → 八成是用户在聊这件事。 */
  var HIT_TITLE = [
    /垃圾信息/,
    /\bspam\b/i
  ];

  var TITLE_KEYS = ['title', 'headline'];
  var BODY_KEYS = ['body', 'summary', 'snippet', 'message', 'text', 'subtitle', 'description'];

  /* 只在 key 名像「通知类」的子树里动手，防止把帖子正文、评论误删 */
  var CTX_RE = /notif|inbox|support|removal|violation/i;

  /* 3MB 以上的响应不碰（这是解压后的大小） */
  var MAX_BODY = 3 * 1024 * 1024;
  /* 声明长度超过这个数，连读都不读 */
  var MAX_WIRE = MAX_BODY;

  /* 廉价预筛：整段文本里连 notif / violation / removal 都没有，
   * 就不可能包含通知节点，直接放过。
   * 这一步比 JSON.parse + 递归遍历便宜两个数量级，而 adsmanager 那种页面
   * 一秒能来十几条 graphql，全靠它把开销压到接近零。 */
  var PRESCREEN = ['notif', 'Notif', 'violation', 'Violation', 'removal', 'Removal'];
  function mightContain(body) {
    for (var i = 0; i < PRESCREEN.length; i++) {
      if (body.indexOf(PRESCREEN[i]) >= 0) return true;
    }
    return false;
  }

  function flatText(v, d) {
    if (d > 3 || v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v !== 'object') return '';
    if (Array.isArray(v)) {
      var a = [];
      for (var i = 0; i < v.length && i < 16; i++) a.push(flatText(v[i], d + 1));
      return a.join(' ');
    }
    /* FB 的文案经常塞在 { text: "..." } 里 */
    if (typeof v.text === 'string') return v.text;
    var s = '';
    for (var k in v) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
      s += ' ' + flatText(v[k], d + 1);
      if (s.length > 300) break;
    }
    return s;
  }

  function matches(list, s) {
    for (var i = 0; i < list.length; i++) if (list[i].test(s)) return true;
    return false;
  }

  function isViolation(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;

    var s = '';
    for (var i = 0; i < TITLE_KEYS.length; i++) {
      if (TITLE_KEYS[i] in o) s += ' ' + flatText(o[TITLE_KEYS[i]], 0);
    }
    for (var j = 0; j < BODY_KEYS.length; j++) {
      if (BODY_KEYS[j] in o) s += ' ' + flatText(o[BODY_KEYS[j]], 0);
    }
    if (s.length >= 2 && matches(HIT, s)) return true;

    var title = '';
    for (var k = 0; k < TITLE_KEYS.length; k++) {
      if (TITLE_KEYS[k] in o) title += ' ' + flatText(o[TITLE_KEYS[k]], 0);
    }
    return title.length >= 2 && matches(HIT_TITLE, title);
  }

  /* 「我这棵子树里还有几条」——摘几条就得减几条，
   * 否则弹窗上那句「查看全部 (19)」还挂着，用户一眼就看见。
   * 每层都减自己子树里摘掉的条数，不是重复减（实测两层同数 19/19、摘 3 → 都变 16）。 */
  var COUNT_KEYS = ['count', 'total_count', 'unread_count', 'story_count', 'num_items', 'totalCount'];

  function fixCounts(obj, n) {
    for (var i = 0; i < COUNT_KEYS.length; i++) {
      var k = COUNT_KEYS[i];
      if (typeof obj[k] === 'number') {
        obj[k] = Math.max(0, obj[k] - n);
        stats.countFixed++;
      }
    }
  }

  /* 只 splice 数组元素，绝不动结构字段（删字段比删元素更容易让 React 崩） */
  function walk(node, ctx, sb) {
    if (Array.isArray(node)) {
      var removed = 0;
      for (var i = node.length - 1; i >= 0; i--) {
        var item = node[i];
        /* Relay 的 { edges: [{ node: {...} }] } 和裸数组两种形状都照顾 */
        var target = (item && typeof item === 'object' && item.node) ? item.node : item;
        if (ctx && isViolation(target)) {
          node.splice(i, 1);
          sb.removed++;
          removed++;
          continue;
        }
        removed += walk(item, ctx, sb);
      }
      return removed;
    }
    if (node && typeof node === 'object') {
      var total = 0;
      for (var k in node) {
        if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
        total += walk(node[k], ctx || CTX_RE.test(k), sb);
      }
      if (total > 0) fixCounts(node, total);
      return total;
    }
    return 0;
  }

  function scrub(text) {
    var json;
    try { json = JSON.parse(text); } catch (e) { return null; }
    var sb = { removed: 0 };
    walk(json, false, sb);
    if (sb.removed === 0) return null;
    stats.removed += sb.removed;
    return JSON.stringify(json);
  }

  /* 重建 Response。两个坑：
   * 1) fetch 已经把 body 解压过，content-encoding / content-length 必须摘，
   *    不然浏览器按 gzip 再解一次就乱码。
   * 2) new Response() 造的响应 url 是空串、redirected 是 false、type 是 'default'。
   *    Facebook 自己的代码有读 res.url 的，拿到空串会走另一条分支。
   *    这三个只读属性只能 defineProperty 补回去。补不上最多日志里 URL 空，不至于崩。 */
  function rebuild(res, body) {
    var h = new Headers(res.headers);
    h.delete('content-encoding');
    h.delete('content-length');
    var out = new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: h
    });
    try {
      Object.defineProperty(out, 'url', { value: res.url, configurable: true, enumerable: true });
      Object.defineProperty(out, 'redirected', { value: res.redirected, configurable: true, enumerable: true });
      Object.defineProperty(out, 'type', { value: res.type, configurable: true, enumerable: true });
    } catch (e) {}
    return out;
  }

  var origFetch = window.fetch;
  if (typeof origFetch !== 'function') { log('window.fetch 不存在，放弃网络层'); return; }

  /* 统计表最多记 100 个不同 URL。SPA 开一天能刷出几百个 doc_id，
   * 每个都留一条的话这张表只涨不落。超了只累加总数、不记明细。 */
  var MAX_URL_KEYS = 100;
  var urlKeyCount = 0;

  function noteUrl(key) {
    if (key in stats.urls) { stats.urls[key]++; return; }
    if (urlKeyCount >= MAX_URL_KEYS) return;
    urlKeyCount++;
    stats.urls[key] = 1;
  }

  window.fetch = function (input) {
    var p = origFetch.apply(this, arguments);
    if (!p || typeof p.then !== 'function') return p;

    var url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || '';
    } catch (e) {}

    if (url && url.indexOf('graphql') === -1 && url.indexOf('/api/') === -1) return p;

    return p.then(function (res) {
      try {
        if (!res || !res.ok) return res;
        var ct = res.headers.get('content-type') || '';
        if (ct.indexOf('json') === -1) return res;

        /* 先看声明长度。res.clone().text() 一调用就把整块读进内存，
         * 读完再判长度等于白读 —— 4MB 的响应白白解析一遍。 */
        var wire = Number(res.headers.get('content-length') || 0);
        if (wire > MAX_WIRE) { stats.skipped++; return res; }

        return res.clone().text().then(function (body) {
          if (!body || body.length > MAX_BODY) return res;
          if (!mightContain(body)) return res;
          var out = scrub(body);
          if (!out) return res;

          stats.rewrote++;
          var key = url.split('?')[0];
          noteUrl(key);
          log('rewrote ' + key);
          return rebuild(res, out);
        }).catch(function () { return res; });

      } catch (e) {
        return res;
      }
    });
  };

  log('net filter armed');
})();
