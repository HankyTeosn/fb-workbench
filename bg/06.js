/* 06 · 上户与巡检 · 后台代发请求 + 后台删除任务
   --------------------------------------------------------------------------
   为什么要把请求挪到后台：MV3 里内容脚本的 fetch 仍受页面 CORS 约束，
   直接在 adsmanager 页面里请求 graph.facebook.com 会得到 "Failed to fetch"。
   后台 service worker 有 host_permissions，可以跨域取数。

   删除任务也放在这里跑：关掉弹窗、切到别的标签页都不会中断，
   进度通过 runtime 广播（__m:'m06p'）发给弹窗，重新打开弹窗也能接上。
   ========================================================================== */
(function () {
  'use strict';

  var HOST = 'https://graph.facebook.com/';
  var TIMEOUT = 20000;
  var DELETE_CONCURRENCY = 8;

  function encode(params) {
    var qs = new URLSearchParams();
    Object.keys(params || {}).forEach(function (k) {
      if (params[k] !== undefined && params[k] !== null) qs.set(k, params[k]);
    });
    return qs;
  }

  /* MV3 的 service worker 空转 30 秒就会被回收。批量重建时一条广告要发两次请求，
     中间夹着 UI 刷新和确认，很容易让后台在两条广告之间睡着，醒来就是
     "Failed to fetch"/"message port closed"。这里在有请求活动时每 20 秒戳一下
     chrome API（任何扩展 API 调用都会重置空闲计时器），60 秒没活动就停。 */
  var lastActivity = 0;
  var keepTimer = null;
  /* 还有几条请求没回来。codex 第 10 轮报的 T1：
     原来只看 lastActivity（最后一条请求「开始」的时刻），于是一个 180 秒的
     POST 开始之后没人再调 keepAlive，20/40/60 秒各戳一下，到 80 秒
     Date.now()-lastActivity 已经 > 60000，心跳自己把自己停了 ——
     可那条 POST 还在飞。MV3 是「没活动就回收」，心跳一停就等于把正在
     等响应的请求交出去，结果落成 RESULT_UNKNOWN，只能人工去核对。
     现在只要有请求在途就一直按 20 秒戳下去，全回完了才开始数空闲。 */
  var activeReqs = 0;

  function keepAlive() {
    lastActivity = Date.now();
    if (keepTimer) return;
    keepTimer = setInterval(function () {
      if (activeReqs <= 0 && Date.now() - lastActivity > 60000) {
        clearInterval(keepTimer);
        keepTimer = null;
        return;
      }
      try { chrome.runtime.getPlatformInfo(function () {}); } catch (e) {}
    }, 20000);
  }

  /* ---------------------------------------------------------------- 账户级封锁（跨页共享）
     内容页各自有一份 Map，两个标签页 / 两个内容上下文之间互相看不见。
     chrome.storage.session 随浏览器关闭清空、service worker 回收后仍在，
     放这里做权威副本，后台内存 Map 只当缓存。
     codex 复现过：A 页收到 368 之后，B 页用同账户同 runId 照样发出第二次 POST。 */
  const BLOCK_STORE = 'm06.blocked';
  const BLOCK_TTL = 60 * 60 * 1000;
  const blockedCache = new Map();
  let blockedLoading = null;
  let blockWrite = Promise.resolve();

  function blockedLoad() {
    /* 缓存「正在加载」的 promise，别用布尔标志：
       两个并发请求同时进来时，布尔标志会在第一个 await 之前就置位，
       第二个直接放行——冷启动那一条就漏拦了（codex 的冷启动并发探针）。 */
    if (!blockedLoading) {
      blockedLoading = (async function () {
        try {
          const got = await chrome.storage.session.get(BLOCK_STORE);
          const obj = got[BLOCK_STORE] || {};
          Object.keys(obj).forEach(function (k) {
            if (Date.now() - Number(obj[k] || 0) < BLOCK_TTL) blockedCache.set(k, Number(obj[k]));
          });
        } catch (e) { /* 没有 storage.session 的版本就退化成只有内存 */ }
      })();
    }
    return blockedLoading;
  }

  function blockedLeft(key) {
    if (!key) return 0;
    const ts = blockedCache.get(key);
    if (!ts) return 0;
    const age = Date.now() - ts;
    if (age >= BLOCK_TTL) { blockedCache.delete(key); return 0; }
    return Math.max(1, Math.ceil((BLOCK_TTL - age) / 60000));
  }

  async function blockedSet(key) {
    if (!key) return;
    const now = Date.now();
    blockedCache.set(key, now);
    /* 串行化落盘：两个户几乎同时撞 368 时，两个 blockedSet 会各自
       读→改→写一次，后写的把先写的那个键覆盖掉（codex 的
       parallel-block-persistence 探针只剩一个键）。队列化以后每次都在
       上一次写完的基础上合并；storage 读的仍是真实内容，所以不会丢。 */
    blockWrite = blockWrite.then(async function () {
      try {
        const got = await chrome.storage.session.get(BLOCK_STORE);
        const obj = got[BLOCK_STORE] || {};
        blockedCache.forEach(function (v, k) {
          if (Date.now() - Number(v || 0) < BLOCK_TTL) obj[k] = v;
        });
        Object.keys(obj).forEach(function (k) { if (Date.now() - Number(obj[k] || 0) >= BLOCK_TTL) delete obj[k]; });
        await chrome.storage.session.set({ [BLOCK_STORE]: obj });
      } catch (e) {}
    });
    return blockWrite;
  }

  function blockedReply(key, leftMin) {
    return {
      ok: false, code: 'TEMP_BLOCKED', act: key,
      error: 'act_' + key + ' 刚被 Meta 临时限制（code 368 · 过度使用），大约还要等 '
        + leftMin + ' 分钟。这段时间别再往这个户写东西——越试恢复越久。',
    };
  }

  async function graph(msg) {
    keepAlive();
    var token = String(msg.token || '');
    if (!token) return { ok: false, code: 'NO_TOKEN', error: '请求没带令牌' };

    var version = msg.version || 'v21.0';
    var path = String(msg.path || '').replace(/^\/+/, '');
    var qsIn = Object.assign({}, msg.qs || {});
    /* 前端偶尔会把查询串拼在 path 里，这里兜一层，别让 URL 出现第二个 ? */
    var qi = path.indexOf('?');
    if (qi >= 0) {
      new URLSearchParams(path.slice(qi + 1)).forEach(function (v, k) { if (qsIn[k] === undefined) qsIn[k] = v; });
      path = path.slice(0, qi);
    }
    if (!path) return { ok: false, code: 'BAD_PATH', error: '缺接口路径' };

    var method = (msg.method || 'GET').toUpperCase();
    /* 封锁键：调用方显式带的 act 优先（对象 ID 的写请求路径里没有 act_），
       其次从路径认 act_数字。 */
    var actKey = String(msg.act || '').replace(/^act_/, '')
      || ((/^act_(\d+)/.exec(path) || [])[1] || '');
    if (method !== 'GET' && actKey) {
      await blockedLoad();
      var leftMin = blockedLeft(actKey);
      if (leftMin > 0) return blockedReply(actKey, leftMin);
    }
    if (msg.runId && method !== 'GET') {
      var savedRun = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
      if (!savedRun || savedRun.runId !== msg.runId || savedRun.stop) return { ok: false, code: 'STOPPED', error: '任务已停止，未提交下一次写入' };
    }
    var url = HOST + version + '/' + path;
    var init = { method: method, headers: { accept: '*/*' } };

    if (method === 'GET' || method === 'DELETE') {
      var qs = encode(qsIn);
      qs.set('access_token', token);
      url += '?' + qs.toString();
    } else {
      /* access_token 最后写：这样它永远是**这一次投递实际用的**那一枚。
         原来放在最前面，msg.body / qsIn 里万一带着一个 access_token
         （页面里扒的、上一次拼的、诊断工具传进来的），就会把它盖掉——
         于是请求层以为发的是 B，线上发的却是 A，出了 190 怎么查都对不上
         （codex 第九轮 VM：POST 的 wire=BODY / QUERY 压过 payload）。
         GET/DELETE 那条路本来就是 qs.set('access_token', token)，不用改。 */
      var body = encode(Object.assign({}, msg.body || {}, qsIn, { access_token: token }));
      init.headers['content-type'] = 'application/x-www-form-urlencoded';
      init.body = body.toString();
    }

    /* 封顶从 60s 抬到 180s，与 06/content.js 里 createNode 的写超时对齐：
       多语言 POST /ads 峰值能到 38s 以上，60s 会把「建出来了但还没回」
       直接判成结果未知。读请求本来就不带 timeout，走 TIMEOUT。 */
    var useTimeout = Number(msg.timeout) > 0 ? Math.min(Number(msg.timeout), 180000) : TIMEOUT;

    /* 上面读 m06.rebuild 是个 await：查封锁之后到真正发出去之间有空档，
       这期间别的 worker 可能已经把户封了。临发前再核一次内存表（不读盘）。
       注意 abort 的定时器要在这道检查之后再建 —— 建在前面直接 return 的话，
       clearTimeout 一条都走不到，控制器和闭包白留 180 秒（codex T2）。 */
    if (method !== 'GET' && actKey && blockedLoading) {
      var leftNow = blockedLeft(actKey);
      if (leftNow > 0) return blockedReply(actKey, leftNow);
    }

    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, useTimeout);
    init.signal = ctrl.signal;

    var res, text;
    activeReqs++;
    try {
      res = await fetch(url, init);
      text = await res.text();
    } catch (e) {
      activeReqs--;
      clearTimeout(timer);
      var reason = String((e && e.message) || e);
      var safeUrl = url.replace(/access_token=[^&]+/, 'access_token=***');
      return {
        ok: false,
        code: 'NETWORK',
        url: safeUrl,
        error: /abort/i.test(reason)
          ? '请求超时（' + Math.round(useTimeout / 1000) + ' 秒）：' + method + ' ' + safeUrl
          : '请求发不出去：' + method + ' ' + safeUrl + ' → ' + reason,
      };
    }
    activeReqs--;
    clearTimeout(timer);

    var js;
    var emptyBody = false;
    /* 2xx 配一页 HTML：这不是 Graph 在回答，是打到了登录页 / 错误页 / 网关页。
       以前照常往下走：2xx 分支判 ok，正文里的 not found 被 isGone 吃掉，
       于是一条**没删掉**的对象记成「已删除」（codex 第六轮夹具
       `200 <html>route not found</html>` → ok / 已删除，批次 ok=2 fail=0）。
       判据只认「正文去掉前导空白后第一个字符是 <」：JSON 永远不会这么开头。 */
    if (String(text || "").replace(/^\s+/, "").charAt(0) === "<") {
      return {
        ok: false,
        code: 'BAD_RESPONSE',
        status: res.status,
        error: '接口回了一页 HTML 而不是 JSON（HTTP ' + res.status + '）：这次操作不知道成没成',
      };
    }
    try {
      js = JSON.parse(text);
    } catch (e) {
      /* 2xx 配一个空正文是合法的（HTTP 204 就是「办完了，没什么好说的」）。
         2026-11-25 之前这里一律判 BAD_RESPONSE，删除链看到它会把一次**成功**的删除
         记成失败；反过来更糟的情况见下一段的注释。 */
      if (res.status >= 200 && res.status < 300) {
        js = null;
        emptyBody = true;
      } else {
        return {
          ok: false,
          code: 'BAD_RESPONSE',
          status: res.status,
          error: '接口返回的不是 JSON（HTTP ' + res.status + '）：' + String(text || '').slice(0, 120),
        };
      }
    }
    /* Graph 的 error 有时是字符串（{"error":"route not found"}）。原样往下传，
       errOf 里的 `d.code = 17` 会在严格模式下抛 TypeError，而那个异常文案恰好带
       "not found" —— 它会被 isGone 当成「对象不在了」，一条没删掉的广告记成已删除。
       在这里统一折成对象，下游只面对一种形状。 */
    if (js && js.error != null && typeof js.error !== "object") {
      /* Graph 的 error 有时是字符串（{"error":"route not found"}），
         有时干脆是个数字（{"error":123}，codex 第六轮夹具）。
         原样往下传，errOf 里的 d.code = 17 会在严格模式下抛 TypeError。
         数字不能直接当文案：那样用户看到的是「123」，
         既认不出是限流也不知道下一步做什么。 */
      var rawErr = js.error;
      js = {
        error: {
          message: typeof rawErr === "number"
            ? ("接口只回了一个错误码 " + rawErr + "，没有文字说明")
            : String(rawErr),
        },
      };
    }
    /* 这个户已经被限流：记下来，别的标签页 / 别的 runId 再写也要被拦住 */
    if (js && js.error && actKey) {
      var e0 = js.error;
      if (Number(e0.code) === 368 || Number(e0.error_subcode) === 3252001) await blockedSet(actKey);
    }
    /* 非 2xx 一律不算成功。以前只拦 429，503 配一个空对象正文照样走 ok:true，
       删除链看到 data.error 不存在就当成功——一条**没删掉**的对象被记成「已删除」。
       429 单独给 code，别的给 HTTP_xxx：识别得出是限流还是服务器出错，才好决定停不停。 */
    if (res.status < 200 || res.status >= 300) {
      var is429 = res.status === 429;
      return {
        ok: false,
        code: is429 ? 'RATE_LIMITED' : ('HTTP_' + res.status),
        status: res.status,
        data: js,
        error: (js && js.error && (js.error.message || js.error))
          || (is429 ? 'HTTP 429 Too Many Requests（接口限流）'
            : 'HTTP ' + res.status + '（接口没返回 2xx，这次操作没有成功）'),
      };
    }
    /* 状态码不是数字（沙箱假 fetch 才会这样）：既判不了成败、也没有可信的 status
       给 isGone 用。当成没成功，别让下游按「没报错就是成了」处理。 */
    if (!(Number(res.status) >= 200)) {
      return {
        ok: false,
        code: 'BAD_STATUS',
        status: res.status,
        data: js,
        error: '接口没给出可用的状态码（' + String(res.status) + '），这次操作不知道成没成',
      };
    }
    return { ok: true, data: js, status: res.status, emptyBody: emptyBody };
  }

  /* 内容脚本读不到 CDN 的跨域响应，封面必须在有 host 权限的后台下载；
     只返回纯 Base64，现有 graph 通道就能把 bytes 作为表单字段上传。 */
  /* fetch 能不能发出去取决于扩展有没有这个站点的权限：
     FB 系和 *.fbcdn.net 是固定权限，别的站点要靠 optional <all_urls>。
     没有权限时 fetch 只会抛一个含糊的 Failed to fetch，
     这里提前判掉，免得用户把「没授权」当成「地址填错了」。 */
  async function hostAllowed(href) {
    try {
      var origin = new URL(href).origin + '/*';
      if (!chrome || !chrome.permissions || !chrome.permissions.contains) return true;
      return await new Promise(function (resolve) {
        chrome.permissions.contains({ origins: [origin] }, function (yes) {
          /* 报错时不要静默放行成「无权限」，也不要拦死；交给 fetch 自己说话。 */
          void chrome.runtime.lastError;
          resolve(yes !== false);
        });
      });
    } catch (e) {
      return true;
    }
  }

  async function imageBytes(msg) {
    keepAlive();
    var url;
    try {
      url = new URL(String(msg.url || ''));
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    } catch (e) {
      return { ok: false, code: 'BAD_URL', error: '封面地址必须是有效的 http/https URL' };
    }
    if (!await hostAllowed(url.href)) {
      return {
        ok: false,
        code: 'NEED_PERMISSION',
        error: '下载封面要访问 ' + url.host + '，这个站点不在扩展的站点权限里，所以这条地址取不到图。'
          + '想省事就用 FB 域名或 fbcdn.net 上的图片地址（这些是默认权限）；'
          + '或者把表里 Video Thumbnail URL 那列留空，改成用视频自己的缩略图。'
      };
    }
    /* CDN 查询串带签名，报错只留主机和路径的前 60 字符，避免签名进入日志。 */
    var safeUrl = (url.host + url.pathname).slice(0, 60) + '…';
    var maxBytes = Number(msg.maxBytes) > 0 ? Math.min(Number(msg.maxBytes), 10 * 1024 * 1024) : 8 * 1024 * 1024;
    var useTimeout = Number(msg.timeout) > 0 ? Math.min(Number(msg.timeout), 60000) : TIMEOUT;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, useTimeout);
    try {
      var res = await fetch(url.href, { signal: ctrl.signal });
      if (!res.ok) {
        /* CDN 上的封面地址是带签名的临时地址，过期或被换了密钥都会 403。
           这时候「HTTP 403」本身没法指导人怎么办，补一句。 */
        var expired = (res.status === 403 || res.status === 401)
          && /(^|\.)(fbcdn\.net|facebook\.com)$/i.test(url.hostname);
        return {
          ok: false,
          code: 'HTTP_' + res.status,
          error: '下载封面失败：HTTP ' + res.status + ' ' + safeUrl
            + (expired ? '（这是 FB CDN 的临时签名地址，签名过期或被拒就会 403；'
              + '把表里那列换成一张新拿到的封面地址，或者清空让它自动去视频里取缩略图）' : '')
        };
      }
      var contentType = res.headers.get('content-type') || '';
      /* FB 有时返回 HTML 错误页，提前报清楚，避免上传后只看到 Graph code 100。 */
      if (!/^image\//i.test(contentType)) return { ok: false, code: 'NOT_IMAGE', error: '下载封面返回的不是图片：' + contentType };
      if (Number(res.headers.get('content-length')) > maxBytes) {
        return { ok: false, code: 'TOO_LARGE', error: '封面大小超过上限：' + maxBytes + ' 字节' };
      }
      var buffer = await res.arrayBuffer();
      /* Content-Length 可能缺失或不准确，最终以实际下载的字节数为准。 */
      if (buffer.byteLength > maxBytes) return { ok: false, code: 'TOO_LARGE', error: '封面大小超过上限：' + maxBytes + ' 字节' };
      var data = new Uint8Array(buffer);
      var chunks = [];
      /* 分块转二进制字符串，避免大图展开参数时超过 JS 调用栈上限。 */
      for (var i = 0; i < data.length; i += 32768) {
        chunks.push(String.fromCharCode.apply(null, data.subarray(i, i + 32768)));
      }
      return { ok: true, bytes: btoa(chunks.join('')), contentType: contentType, size: data.byteLength };
    } catch (e) {
      /* 浏览器异常也可能带原始 URL，原因文本里的地址同样去掉签名。 */
      var reason = String((e && e.message) || e).replace(/https?:\/\/[^\s<>"']+/gi, function (value) {
        try { var parsed = new URL(value); return (parsed.host + parsed.pathname).slice(0, 60) + '…'; }
        catch (ignored) { return '[URL]'; }
      });
      return { ok: false, code: 'NETWORK', error: '下载封面发不出去：' + safeUrl + ' → ' + reason };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------------------------------------------------------------- 后台删除 */

  function errOf(r) {
    var d = (r && r.data && r.data.error) || {};
    /* HTTP 429 有时候不带 data.error，Meta 只在状态行上表示限流。那时 d 是空的：
       message 退成「请求失败」、isTransient 也认不出限流，删除链会把一条**没删掉**的
       对象记成「已删除」（g 里 r.ok 为 true、data.error 不存在）。补成结构化限流。 */
    if (Number(r && r.status) === 429) {
      if (!Number(d.code)) d.code = 17;
      if (!d.message) d.message = 'HTTP 429 Too Many Requests（接口限流）';
    }
    var e = new Error(d.message || (r && r.error) || '请求失败');
    e.detail = d;
    /* 状态码本身也是结构化信息：503/500 这种「服务器没处理完」不能算「对象不在了」，
       下游 isGone 要靠它否掉；BAD_RESPONSE 那条路也带着 status。 */
    if (r && r.status != null) e.status = Number(r.status);
    /* 后台自己拦下来的请求（已封锁的户）不带 data.error，只带 code —— 
       不保留它，worker 就看不出这是限流，会继续发下一条 */
    if (r && r.code) e.code = r.code;
    /* 368 从任何路径抛出来都要带对编码：救援链（补公示 / 换创意 / 重删）里撞上时，
       以前这里只是一个普通 Error，worker 的 `e.code === 'TEMP_BLOCKED'` 判不到，
       guard 不会置位，后面的广告照样往下删（codex 的 368-inside-repair 探针）。 */
    if (Number(d.code) === 368 || Number(d.error_subcode) === 3252001
      || Number((r && r.detail && r.detail.code)) === 368) {
      e.code = 'TEMP_BLOCKED';
    }
    /* 80004 同理：worker 靠 e.code 判「整批停」，不能只是一个普通 Error，
       否则它会把配额用完当成「这条删不掉」，接着派发下一条去撞。 */
    if (Number(d.code) === 80004) e.code = 'QUOTA_EXHAUSTED';
    return e;
  }

  async function g(token, path, opts) {
    opts = opts || {};
    var r = await graph({
      token: token,
      version: opts.version || 'v21.0',
      path: path,
      method: opts.method || 'GET',
      qs: opts.qs,
      body: opts.body,
      timeout: opts.timeout,
      /* 对象 ID 的写请求路径里没有 act_，把所属户显式带上，
         后台那层封锁才认得出来是哪个户在撞 368 */
      act: opts.act,
    });
    if (!r.ok) throw errOf(r);
    if (r.data && r.data.error) throw errOf(r);
    /* 200 也可能是「没办成」。只对写请求判——读接口不返回这几个字段。
       走过的坑：
         - `success` 只认布尔 false 会漏 `"false"` / `0` 这两种写法，一起判；
         - 响应不是对象（`{}` / `null` / `[{...}]`）时上面两条都看不出来，
           而删除链只看「有没有 error」——一条没删掉的广告就被记成「已删除」；
         - 原文取 `error_message`，Meta 有时只给 `error_user_msg`。 */
    if (String(opts.method || 'GET').toUpperCase() !== 'GET') {
      /* 2xx 配空正文（HTTP 204 就是它）：服务端已经用状态码说清楚了，不用猜 body */
      if (r.emptyBody) return {};
      var body = r.data;
      var notObj = !body || typeof body !== 'object' || Object.prototype.toString.call(body) === '[object Array]';
      if (notObj) {
        var ne = new Error('写请求回了 ' + (body === null ? 'null' : Object.prototype.toString.call(body))
          + '，看不出这次操作成没成');
        ne.detail = {};
        ne.status = r.status;
        ne.code = 'BAD_BODY';
        throw ne;
      }
      var suc = body.success;
      if (suc === false || suc === 'false' || suc === 0) {
        var fe = new Error('接口回了 success:false，这次操作没有成功');
        fe.detail = {
          code: Number(body.error_code) || null,
          error_user_msg: String(body.error_message || body.error_user_msg || ''),
        };
        fe.status = r.status;
        fe.code = 'NOT_SUCCESS';
        throw fe;
      }
      /* 200 但 body 是个空对象：既没 `success` 也没有新建出来的 `id`。
         Meta 的写接口回执就这两种形状（`{"success":true}` / `{"id":"..."}`），
         空对象说明这次请求没被正常处理完。删除是不可逆操作，
         这里判「不知道成没成」比判成功安全：多一行红字让人核对，
         比进度条显示成功、广告还在账户里强。 */
      if (!body.success && body.id == null) {
        var be2 = new Error('写请求回了空对象，看不出这次操作成没成');
        be2.detail = {};
        be2.status = r.status;
        be2.code = 'BAD_BODY';
        throw be2;
      }
    }
    return r.data || {};
  }

  var JOB = null;
  var PLACEHOLDER = { byAct: {}, pending: {} };

  function emit(data) {
    if (!JOB) return;
    try {
      var p = chrome.runtime.sendMessage({
        __m: 'm06p',
        type: 'deleteProgress',
        runId: JOB.runId,
        data: data,
      });
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }

  function snapshot() {
    if (!JOB) return { job: null };
    return {
      job: {
        runId: JOB.runId,
        total: JOB.total,
        done: JOB.done,
        ok: JOB.ok,
        fail: JOB.fail,
        running: JOB.running,
        repaired: JOB.repaired,
        stopped: JOB.stopped,
        finished: JOB.finished,
        /* 停批原因要能活过弹窗重开：以前只存在于收尾那一条广播里，
           关掉弹窗再打开就只剩「完成：成功 3 / 10」——用户看不出为什么停了。 */
        blocked: JOB.blocked || '',
        tokenDead: !!(JOB.blocked && /授权已失效/.test(String(JOB.blocked))),
        ms: Date.now() - JOB.startedAt,
        results: JOB.results.filter(Boolean),
      },
    };
  }

  function brief(e) {
    var d = e.detail || {};
    return { code: d.code, sub: d.error_subcode, msg: String(d.error_user_msg || e.message || '').slice(0, 160) };
  }

  /* 「这个对象本来就不在了」——**只在能确认的时候才返回 true**。
     这一支判错的代价不对称：判成「已删」= 进度条显示成功、广告还在账户里，
     用户不会再去核对；判成「失败」= 多一行红字，用户自己看一眼就明白。
     所以判据只认「Meta 明确说了这件事」的形状，不认「文案里恰好有 not found」。

     走过的坑（都实测过，结果都是把没删掉的对象记成已删除）：
       - `429` 的正文有时正是 `route not found`（Meta 路由在限流时就这么回）
       - `429` 带 `{"error":"route not found"}` —— 字符串 error 让 errOf 抛 TypeError，
         而那个异常文案恰好带 not found
       - `fetch` 抛 `TypeError("endpoint not found")` —— 网络层，对象在不在根本不知道
       - `404` 回一页 HTML，里面写着 `route not found`（BAD_RESPONSE）
       - `200 + {"success":false,"error_message":"route not found"}` —— NOT_SUCCESS 已判失败
       - `400 + code 100`：`does not exist, cannot be loaded due to missing permissions,
         or does not support this operation` —— 这句是**三种可能并列**，Meta 分不出来，
         我们也分不出来，只能当不知道。

     做法：先按 code / status 把「根本不可能是已删」的类别全排除，
     再要求文案是**单独说这件事**的措辞（带 missing permissions / unsupported 一律不算）。 */
  function isGone(e) {
    var d = e.detail || {};
    var msg = String(e.message || '') + ' ' + String(d.error_user_msg || '');
    /* 一、这些是我们自己判定的失败，不是 Meta 对对象状态的说法 */
    if (e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'BAD_RESPONSE'
      || e.code === 'BAD_STATUS' || e.code === 'BAD_BODY' || e.code === 'NOT_SUCCESS'
      || e.code === 'NO_BG' || e.code === 'STOPPED' || e.code === 'NO_TOKEN'
      || e.code === 'BAD_PATH') return false;
    /* 二、限流 / 配额 / 封禁都不是「对象不在了」 */
    if (e.code === 'RATE_LIMITED' || isQuotaExhausted(e) || isAccountBlocked(e)) return false;
    /* 三、5xx 不能算：服务器根本没处理完，503 配一个空正文就真发生过。
       4xx 要留着看文案 —— Meta 拿 400 + code 100 回「does not exist」是家常便饭，
       一刀切成失败会让「本来就不在了」这条正常路径再也走不出来。 */
    if (e.status != null && Number(e.status) >= 500) return false;
    /* 四、这几个码是「等会儿就好」或「参数不对」，都不是对象状态 */
    if (Number(d.code) === 17 || Number(d.code) === 32 || Number(d.code) === 613) return false;
    if (Number(d.error_subcode) === 2446289) return false;
    if (/invalid parameter/i.test(String(e.message || ''))) return false;
    if (/帖子不可用|创意未完成|没有查看权限/.test(msg)) return false;
    /* 五、Meta 那句三选一的歧义文案：只要同一句里还并列着「缺权限 / 不支持该操作」，
       就不能认定是「不在了」。这是最常见的一种误判来源。 */
    if (/missing permissions|does not support this operation|unsupported (get|post|request)/i.test(msg)) return false;
    /* 六、到这里才认「对象确实不在了」的说法。
       **`not found` 一个字都不能用**——它太泛，Meta 和中间层到处都这么写：
         - `404 {"error":{"code":100,"message":"route not found"}}`（路由没匹配上）
         - `400 {"error":{"code":2,"message":"Backend route not found"}}`（后端路由）
         - `200 <html>route not found</html>`（打到错误页，根本不是 Graph 在回答）
         - `fetch` 抛的 `TypeError("endpoint not found")`（网络层）
       这四个都实测过：只要正则里有 not found，一条**没删掉**的对象就会被记成「已删除」，
       而且批次统计还把 ok 加一，用户看到的是「全绿」。
       真正说「对象没了」的只有这两句：`does not exist` / `unknown object`。 */
    return /does not exist|unknown object|已删除|不存在/i.test(msg);
  }

  function isUnfixable(e) {
    var d = e.detail || {};
    if (Number(d.error_subcode) === 2446289) return true;
    return /帖子不可用|创意未完成/.test(String(d.error_user_msg || '') + ' ' + String(e.message || ''));
  }

  /* 80004：账户按小时的 Graph 调用额度（buc:call_count）用完了。
     它跟「请求太快」是两件事，而且**失败的那次也计入额度**——
     重试只会把 call_count 顶得更高、把恢复时间往后推（真机实测重试 5 次 101% → 108%）。
     Meta 给这句话是 "There have been too many calls to this ad-account. Wait a bit and try again."，
     里面带 try again，会命中下面 isTransient 的正则，所以必须在它前面先认出来。 */
  function isQuotaExhausted(e) {
    if (e.code === 'QUOTA_EXHAUSTED') return true;
    var d = e.detail || {};
    return Number(d.code) === 80004;
  }

  /* 认得的码表（口径取自鲸投 src/main/fb/errors.ts，它把这几个坑写在注释里）：
     结构化码在场时它就是唯一依据，文案只在认不出码时兜底。
     为什么要这样分：Meta 的原文一句多用——「请稍后再试 / try again」出现在限流里，
     也出现在令牌过期、权限不足、参数错误里。只看文案就会把
     190（令牌过期）和 10（权限不足）判成「过一会儿再试就能过」，
     于是在 removeOne 的重试链里白重试 3 次、每次 sleep（实测每次 400/800/1200ms），
     190 还会把配额一起烧掉。鲸投记的同类误判：17+「暂时被阻止」被当成账户封禁、
     190+「请稍后再试」被当成限速、31/3858385+「请稍后再试」被当成限速。 */
  var TOKEN_CODES = [190, 102, 104];
  var PERMISSION_CODES = [10, 200];
  var MISSING_CODES = [100];
  var RETRY_CODES = [1, 2, 4, 17, 32, 613, 341];

  function isTransient(e) {
    var d = e.detail || {};
    /* 配额用完不是「过一会儿再试就能过」，一次都不重试 */
    if (isQuotaExhausted(e)) return false;
    var code = Number(d.code);
    /* 码在场、而且是我们认得的不该重试那几类 —— 直接否掉，别让文案说了算 */
    if (TOKEN_CODES.indexOf(code) >= 0) return false;
    if (PERMISSION_CODES.indexOf(code) >= 0) return false;
    if (MISSING_CODES.indexOf(code) >= 0) return false;
    if (code === 368 || Number(d.error_subcode) === 3252001) return false;
    return RETRY_CODES.indexOf(code) >= 0
      || /rate|limit|temporar|try again|请稍后再试/i.test(String(e.message || ''));
  }

  /* 账户级临时限制：再删下去只会把恢复时间往后推（鲸投源码注释：实测锁过一个多小时还在锁）。
     撞上就整批停，不是这一条失败、下一条照撞。 */
  function isAccountBlocked(e) {
    /* 后台拦截（blockedReply）只回 code，没有 Graph 的 data.error，
       以前这里判不到，worker 就把它当成普通失败继续往下删（codex 第七轮第 2 条） */
    if (e.code === 'TEMP_BLOCKED') return true;
    var d = e.detail || {};
    if (Number(d.code) === 368 || Number(d.error_subcode) === 3252001) return true;
    /* 封禁的结构化信号只有 368 / 3252001 两个，上面已经判完。
       码在场、而且是**我们认得出来的别的原因**（限流 1/2/4/17/32/613/341、
       令牌 190/102/104、权限 10/200、缺参 100）就不许再靠文案判成封禁：
       17+「操作暂时被阻止」其实是限流，等一下就能过，误判成账户封禁会让整批白停一小时。
       注意这里不能写成「有码就否」——未知码 + 「过度使用此功能」这种组合，
       确实可能是真封禁，只是主码换了；有码一律否决会把它漏成一个不停批，
       然后一条接一条往下撞（比白停一小时糟）。 */
    var code = Number(d.code);
    if (RETRY_CODES.indexOf(code) >= 0 || TOKEN_CODES.indexOf(code) >= 0
      || PERMISSION_CODES.indexOf(code) >= 0 || MISSING_CODES.indexOf(code) >= 0) return false;
    return /过度使用此功能|暂时被阻止|temporarily blocked/i
      .test(String(e.message || '') + ' ' + String(d.error_user_msg || ''));
  }

  /* 「整批必须停」的几种错误，合成一个判据。
     以前救援链里每个 catch 各写一遍，写漏一处就吞掉一次封禁——
     补公示那段 `catch (e) { acct = null; }` 就是这么把 `You're Temporarily Blocked`
     当成「读不到账户默认公示」，接着往下发下一条 DELETE（codex 第八轮探针
     `C calls=[... "GET act_7", "DELETE 102", "DELETE 401"] stopped=false`）。
     现在凡是要往外抛的 catch，一律先过这个函数。 */
  /* 令牌失效（190 / 102 / 104）。
     以前它被故意排除在 isGate 之外，理由写的是「换令牌才能解，停批没用」——
     那句话只对了一半：停批确实不能让令牌自己变好，但它的价值从来不是「让它好」，
     是「别把 N 条注定失败的请求全发完」。删除任务整批用的是同一枚 token
     （`job.token` 开跑就固定），令牌一掉，后面每一条都必然以同样的方式失败，
     发下去只是白烧配额、白占并发。
     鲸投删除链 0.99.66 修的正是这一个洞；这次是它反过来提醒了这边。
     注意它和 368 停批的「下一步」是反的：368 等它自己解除，令牌要人去刷新授权，
     所以文案不能共用（见 runJob 的 catch）。 */
  function isTokenDead(e) {
    var d = (e && e.detail) || {};
    var code = Number(d.code);
    return TOKEN_CODES.indexOf(code) >= 0;
  }

  function isGate(e) {
    if (!e) return false;
    return e.code === 'TEMP_BLOCKED' || e.code === 'QUOTA_EXHAUSTED'
      || e.code === 'RATE_LIMITED'
      || isAccountBlocked(e) || isQuotaExhausted(e) || isTokenDead(e);
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* 救援链（建占位创意 / 补公示 / 换创意 / 重删）以前绕开了并发 guard：
     一个 worker 在等主页查询，另一个已经撞上 368，前者恢复后照样往外发。
     这里统一一个检查，任何写请求之前都先过一遍。 */
  function blockedNow(guard) {
    if (!guard || !guard.blocked) return null;
    var e = new Error('这个账户刚被 Meta 限流，剩下的请求不再发');
    e.code = 'TEMP_BLOCKED';
    return e;
  }

  async function ensurePlaceholder(token, act, guard) {
    var key = /^act_/.test(act) ? act : 'act_' + act;
    /* 一个户一条占位创意，别每来一条广告就重建一次 */
    if (PLACEHOLDER.byAct[key]) return PLACEHOLDER.byAct[key];
    if (PLACEHOLDER.pending[key]) return PLACEHOLDER.pending[key];
    var pending = (async function () {
    var pages = await g(token, 'me/accounts', { qs: { fields: 'id,tasks', limit: '100' } });
    var page = (pages.data || []).filter(function (p) {
      return (p.tasks || []).some(function (t) { return /ADVERTISE/.test(t); });
    })[0];
    if (!page) throw new Error('这个授权下没有可投放的主页，补不了占位创意');
    var bg1 = blockedNow(guard); if (bg1) throw bg1;
    var cr = await g(token, key + '/adcreatives', {
      act: String(key).replace(/^act_/, ''),
      method: 'POST',
      body: {
        name: 'FBW_CLEANUP_' + Date.now(),
        object_story_spec: JSON.stringify({
          page_id: page.id,
          link_data: {
            link: 'https://example.com/',
            message: 'placeholder',
            name: 'placeholder',
            call_to_action: { type: 'LEARN_MORE' },
          },
        }),
      },
    });
    if (!cr.id) throw new Error('占位创意创建失败');
    PLACEHOLDER.byAct[key] = cr.id;
    return cr.id;
    })();
    PLACEHOLDER.pending[key] = pending;
    try { return await pending; } finally { delete PLACEHOLDER.pending[key]; }
  }

  /* 广告主被拒（subcode 3858634）：只补这个广告组缺的那一半，或用账户自己存的默认公示。
     以前这里「借同系列里其它广告组用的那组，再不行取全户出现最多的那组」——
     那等于替整个广告组换身份，同组其它本来没问题的广告跟着一起变。
     content.js 那边早就改成保守版了，界面删除走的是这条后台路径，这里一直没跟上。 */
  async function repairAdvertiser(token, adId, act, guard) {
    var ad = await g(token, adId, { qs: { fields: 'adset_id' } });
    var adset = ad.adset_id;
    if (!adset) throw new Error('定位不到这条广告所属广告组');
    var group = await g(token, adset, { qs: { fields: 'id,campaign_id,regional_regulation_identities' } });
    var key = /^act_/.test(act) ? act : 'act_' + act;

    /* 只认数字 ID——名称不是这个字段能收的值 */
    function onlyDigits(b, p) {
      var out = {};
      var bb = String(b == null ? '' : b).trim();
      var pp = String(p == null ? '' : p).trim();
      if (/^\d+$/.test(bb)) out.universal_beneficiary = bb;
      if (/^\d+$/.test(pp)) out.universal_payer = pp;
      return out;
    }

    var cur = onlyDigits(
      group.regional_regulation_identities && group.regional_regulation_identities.universal_beneficiary,
      group.regional_regulation_identities && group.regional_regulation_identities.universal_payer
    );
    var target = null;
    if (cur.universal_beneficiary || cur.universal_payer) {
      /* 组里自己配过：原样再提交一次，不掺别的身份进来 */
      target = cur;
    } else {
      var acct = null;
      try {
        acct = await g(token, key, { qs: { fields: 'id,default_dsa_beneficiary,default_dsa_payor' } });
      } catch (e) {
        /* 读不到就用「组里自己配过 + 账户默认」两条路收尾；但限流 / 配额 / 封禁不是
           「读不到」，那是整批都该停的信号，吞掉它下一条照发。 */
        if (isGate(e)) throw e;
        acct = null;
      }
      var def = onlyDigits(acct && acct.default_dsa_beneficiary, acct && acct.default_dsa_payor);
      if (def.universal_beneficiary || def.universal_payer) target = def;
    }
    if (!target) {
      throw new Error('读不到可用的公示实体 ID：这个广告组自己没配，账户也没有默认公示。'
        + '去 Ads Manager 手动删这条，或者先在「账户设置 → 广告主信息公示」里设一个默认值再回来重试。');
    }
    var bc = blockedNow(guard); if (bc) throw bc;
    await g(token, adset, { method: 'POST', act: String(key).replace(/^act_/, ''), body: { regional_regulation_identities: JSON.stringify(target) } });
    return target;
  }

  /* 换创意绕过 2446289（帖子已失效的广告）：
     造占位创意 → creative 指过去 + status=PAUSED → 再 DELETE。 */
  async function repairAndDelete(token, id, trace, guard) {
    trace = trace || [];
    var ad = await g(token, id, { qs: { fields: 'account_id' } });
    var act = String(ad.account_id || '');
    var cr = await ensurePlaceholder(token, act, guard);
    trace.push('cr=' + cr);
    var swap = function () {
      var bs = blockedNow(guard); if (bs) return Promise.reject(bs);
      return g(token, id, {
        method: 'POST',
        act: act,
        body: { creative: JSON.stringify({ creative_id: cr }), status: 'PAUSED' },
        timeout: 45000,
      });
    };
    try {
      await swap();
      trace.push('swap ok');
    } catch (e) {
      var say = String(e.message || '') + ' ' + String((e.detail || {}).error_user_msg || '');
      trace.push('swap fail ' + ((e.detail || {}).error_subcode || '') + ' ' + say.slice(0, 60));
      /* 限流 / 配额 / 封禁先走：它们的文案里也可能捎带 advertiser 字样，
         那就白跑一趟 repairAdvertiser，还多撞一次接口。 */
      if (isGate(e)) throw e;
      if (!/广告主|advertiser/i.test(say)) throw e;
      await repairAdvertiser(token, id, act, guard);
      trace.push('advertiser fixed');
      await swap();
      trace.push('swap ok2');
    }
    /* 换完创意给它几秒让 Meta 那边生效，再删 */
    await sleep(1200);
    var lastErr = null;
    for (var i = 0; i < 5; i++) {
      var bd = blockedNow(guard); if (bd) throw bd;
      try {
        await g(token, id, { method: 'DELETE', act: act, timeout: 45000 });
        trace.push('del ok#' + i);
        return;
      } catch (e3) {
        lastErr = e3;
        trace.push('del fail#' + i + ' ' + ((e3.detail || {}).error_subcode || ''));
        /* 先看是不是整批该停的信号：429 有时恰好带着同一个 subcode，
           照着 subcode 判就会 Sleep 一下再删，白撞一次限流。 */
        if (isGate(e3)) throw e3;
        if (Number((e3.detail || {}).error_subcode) !== 2446289) throw e3;
        await sleep(1200 * (i + 1));
      }
    }
    throw lastErr;
  }

  async function removeOne(token, id, guard, act) {
    var state = 'fail';
    var message = '';
    var repaired = false;
    for (var attempt = 0; attempt < 3; attempt++) {
      /* 并发 8～10 时，第一条撞 368 之后别的 worker 可能还在重试队列里。
         这里再看一眼 guard：账户已经被限流就一条都不许再发。
         撞配额（80004）走的是同一个闸门——两种都是「整批停」，只是原因和等待时间不同，
         所以把真正那条错误原样再抛一次，别用限流文案去盖掉配额原因。 */
      if (guard && guard.blocked) {
        if (guard.blockedError) throw guard.blockedError;
        var se = new Error('这个账户刚被 Meta 限流，这批剩下的不再发');
        se.code = 'TEMP_BLOCKED';
        throw se;
      }
      try {
        await g(token, id, { method: 'DELETE', act: act || '' });
        return { id: id, state: 'ok', message: '已删除', repaired: false };
      } catch (e) {
        if (isAccountBlocked(e)) {
          var be = new Error('Meta 临时限制了这个账户的删除操作（code 368 · 过度使用）。整批已停下，等 30～60 分钟再试。');
          be.code = 'TEMP_BLOCKED';
          be.detail = e.detail || null;
          throw be;
        }
        /* 80004：额度用完。删不下去不是这一条的问题，是整户的额度没了，
           而且每多试一次就多花一次额度，所以一条都不重试、整批停下。 */
        if (isQuotaExhausted(e)) {
          var qe = new Error('这个账户的 Graph 接口额度用完了（code 80004 · buc:call_count）。'
            + '失败的那次请求也计入额度，重试只会把恢复时间往后推，所以整批已经停下。'
            + '等 10～30 分钟再删；已经删掉的不会重复处理。');
          qe.code = 'QUOTA_EXHAUSTED';
          qe.detail = e.detail || null;
          throw qe;
        }
        /* 限流（含 429 折出来的 RATE_LIMITED）和非 2xx 都是「这一批别再往下发了」，
           不能当成这一条删不掉：多派一条就多烧一次额度、多撞一次限流。 */
        if (isGate(e)) throw e;
        if (isGone(e)) return { id: id, state: 'ok', message: '本来就不在了（视为已删）', repaired: false };
        if (isUnfixable(e)) {
          var trace = [];
          try {
            await repairAndDelete(token, id, trace, guard);
            return { id: id, state: 'ok', message: '创意已失效，替换占位创意后删除', repaired: true };
          } catch (e2) {
            /* 救援里也可能撞上 368 / 80004 / 429：这种必须往外抛，让 worker 记成
               TEMP_BLOCKED / QUOTA_EXHAUSTED 并把 guard 打上，别包成一条普通的
               「这条删不掉」继续派发下一条——多派一条就多烧一次额度。 */
            if (isGate(e2)) throw e2;
            var d = e2.detail || e.detail || {};
            return {
              id: id, state: 'fail', repaired: false,
              message: '替换创意后仍删不掉：' + (d.error_user_msg || e2.message || '') + ' [' + trace.join(' / ') + ']',
            };
          }
        }
        message = e.message;
        if (!isTransient(e)) break;
        await sleep(400 * (attempt + 1));
      }
    }
    return { id: id, state: 'fail', message: message, repaired: false };
  }

  async function runJob(job) {
    var total = job.ids.length;
    var limit = Math.max(1, Math.min(Number(job.concurrency) || DELETE_CONCURRENCY, 14));
    var cursor = 0;
    var lastAt = 0;
    var blocked = null;
    var guard = { blocked: false };
    /* id -> 户：删除用的是裸对象 ID，后台从路径认不出账户，封锁就漏了 */
    var actMap = job.acts || {};
    var context = job.context || {};

    function report(force) {
      var now = Date.now();
      if (!force && now - lastAt < 150) return;
      lastAt = now;
      emit({
        phase: 'delete',
        done: JOB.done, total: total, ok: JOB.ok, fail: JOB.fail,
        running: JOB.running, ms: now - JOB.startedAt, limit: limit,
      });
    }

    async function worker() {
      while (cursor < total) {
        if (JOB.stopped || blocked) break;
        var i = cursor++;
        var id = job.ids[i];
        JOB.running++;
        var r;
        try {
          r = await removeOne(job.token, id, guard, actMap[id] || '');
        } catch (e) {
          /* 认「额度用完 / 被封 / 被限流」按错误本身判，不按它挂的 code 字段判：
             救援链里拿到的可能是一条还没经过 errOf 规范化的原始响应
             （只剩 detail.code=80004 或一句 Temporarily Blocked），
             那时 e.code 是空的，照着 code 判就会漏掉、继续派下一条。
             429 也算：它和 368 一样是「这一批别再往下发了」。 */
          if (isGate(e)) {
            var isQuota = isQuotaExhausted(e);
            var isToken = isTokenDead(e);
            blocked = e;
            guard.blocked = true;
            guard.blockedError = e;
            r = {
              id: id, state: 'fail', blocked: true, quota: isQuota, token: isToken, repaired: false,
              /* 令牌这条不能借 368 那句「等 30～60 分钟」：等一辈子也不会好，
                 得人去刷新授权。同一种「停」，下一步是反的。 */
              message: isQuota ? e.message
                : isToken ? ('授权已失效（' + ((e.detail && e.detail.code) || '190') + '），整批已停下：后面的请求都会以同样的方式失败。去 Meta 后台重新登录刷新授权，回来只继续没删掉的那些；已经删掉的不受影响。')
                : (e.code === 'TEMP_BLOCKED' || e.code === 'RATE_LIMITED' ? e.message : 'Meta 临时限制了这个账户的删除操作（整批已停下，等 30～60 分钟再试）'),
            };
          } else {
            r = { id: id, state: 'fail', message: e.message || String(e), repaired: false };
          }
        }
        JOB.running--;
        JOB.results[i] = r;
        JOB.done++;
        if (r.state === 'ok') JOB.ok++; else JOB.fail++;
        if (r.repaired) JOB.repaired++;
        emit({
          phase: 'item', id: r.id, state: r.state, message: r.message, repaired: !!r.repaired,
          done: JOB.done, total: total, ok: JOB.ok, fail: JOB.fail,
          running: JOB.running, ms: Date.now() - JOB.startedAt, context: context,
        });
        report(false);
      }
    }

    report(true);
    await Promise.all(Array.from({ length: Math.min(limit, total) }, worker));
    JOB.running = 0;
    if (blocked) {
      JOB.stopped = true;
      /* 停批原因会一路传回弹窗（snapshot 里那个 blocked），所以这里也得是人话：
         原来直接存 Meta 原文（`Error validating access token: Session has expired`），
         用户看到的是英文，看不出「去重新登录」是唯一出路。 */
      JOB.blocked = isTokenDead(blocked)
        ? ('授权已失效（' + ((blocked.detail && blocked.detail.code) || '190') + '），整批已停下：后面的请求都会以同样的方式失败。去 Meta 后台重新登录刷新授权，回来只继续没删掉的那些。')
        : blocked.message;
    }
    /* 占位创意用完就删，不留垃圾 */
    var phKeys = Object.keys(PLACEHOLDER.byAct);
    var phs = phKeys.map(function (k) { return PLACEHOLDER.byAct[k]; });
    PLACEHOLDER.byAct = {};
    for (var pi = 0; pi < phs.length; pi++) {
      /* 已经被限流就别再补删占位创意了——这几条 DELETE 同样会吃 368，
         而且它们属于「确认受限之后的新增派发」。留着不影响任何东西。 */
      if (blocked || guard.blocked) break;
      /* 占位创意也是对象 ID，带上它所属的户，后台封锁才认得出来 */
      var phAct = String(phKeys[pi] || '').replace(/^act_/, '');
      if (phAct && blockedLeft(phAct)) { JOB.blocked = JOB.blocked || ('act_' + phAct + ' 已被限流，占位创意先留着'); continue; }
      /* 占位创意删不掉本来不影响任何结果，但它同样是「确认受限之后的新增派发」：
         429 之后还接着删下一条，会把恢复时间往后推。撞到闸就停手。 */
      try { await g(job.token, phs[pi], { method: 'DELETE', act: phAct }); }
      catch (e) { if (isGate(e)) { blocked = blocked || e; guard.blocked = true; guard.blockedError = e; break; } }
    }
    JOB.finished = true;
    emit({
      phase: 'delete', done: JOB.done, total: total, ok: JOB.ok, fail: JOB.fail,
      running: 0, ms: Date.now() - JOB.startedAt, finished: true,
      blocked: JOB.blocked || '', stopped: !!JOB.stopped,
    });
  }

  function startJob(msg) {
    var ids = Array.isArray(msg.ids) ? msg.ids.filter(Boolean) : [];
    if (!ids.length) return { ok: false, error: '没有要删的广告' };
    if (JOB && !JOB.finished) return { ok: false, error: '上一批还没跑完（' + JOB.done + '/' + JOB.total + '）' };
    JOB = {
      runId: msg.runId || ('r' + Date.now().toString(36)),
      ids: ids,
      total: ids.length,
      done: 0, ok: 0, fail: 0, running: 0, repaired: 0,
      results: new Array(ids.length),
      stopped: false,
      finished: false,
      startedAt: Date.now(),
      /* id -> 户：删除用的是裸对象 ID（900001），后台从路径认不出账户，
         不带着这个映射就没法在发送前判断该户是不是已经被 368 封了 */
      acts: (msg.acts && typeof msg.acts === 'object') ? msg.acts : {},
    };
    runJob({ ids: ids, token: String(msg.token || ''), concurrency: msg.concurrency, context: msg.context, acts: JOB.acts });
    return { ok: true, runId: JOB.runId, job: true };
  }

  // 认领与检查点均由后台串行化；关弹窗、跨标签页也只允许一个系列owner。
  var rebuildQueue = Promise.resolve();
  /* 存档里节点归属重复的判定（和 content 里那份同口径）。
     后台在「补回完成状态」时也要看它：旧存档的 done 里还留着名字，
     光凭「没有 fatal/errors」就补成 true，会把归属不清的系列当成建好了。 */
  function dupNodeNotes(result) {
    var notes = [];
    var setSeen = {}, adSeen = {};
    var nodes = (result && result.nodes) || {};
    Object.keys(nodes).forEach(function (k) {
      var n = nodes[k];
      if (!n || !n.id) return;
      var id = String(n.id);
      if (/^s:\d+$/.test(k)) {
        if (setSeen[id] && setSeen[id] !== k) notes.push('广告组 ' + id + ' 同时算在节点 ' + setSeen[id] + ' 和 ' + k + ' 上');
        else setSeen[id] = k;
        return;
      }
      if (!/\/a:/.test(k)) return;
      if (adSeen[id] && adSeen[id] !== k) notes.push('广告 ' + id + ' 同时算在节点 ' + adSeen[id] + ' 和 ' + k + ' 上');
      else adSeen[id] = k;
    });
    return notes;
  }
  /* 只数最新系列快照中的明确失败记录；错误摘要、未执行和未知节点都不是广告数。
     popup 的旧存档读取保持同一口径（受独立执行环境限制，各保留一个纯函数）。 */
  function rebuildFailureStats(saved) {
    var entries = saved && saved.entries;
    if (!Array.isArray(entries)) return { failedAds: null, failedAdsPartial: true };
    var historical = (saved.done || []).length || (saved.stats && (saved.stats.ads > 0 || (saved.stats.bad || []).length));
    var failed = 0, known = entries.length === 0 && !historical, partial = entries.length === 0 && !!historical;
    entries.forEach(function (entry) {
      var result = entry && entry.result;
      if (!result || !Array.isArray(result.ads)) { partial = true; return; }
      known = true;
      result.ads.forEach(function (ad) {
        if (ad && ad.ok === false) failed++;
        else if (!ad || ad.ok !== true) partial = true;
      });
      if (Object.values(result.nodes || {}).some(function (node) { return node && (node.unknown || node.inflight); })) partial = true;
    });
    return { failedAds: known ? failed : null, failedAdsPartial: partial };
  }
  function coordinate(msg, sender) {
    var task = rebuildQueue.catch(function () {}).then(async function () {
      var saved = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
      async function live(entry) {
        if (!entry.owner) return false;
        var msg = { __m: 'm06', type: 'rebuildOwner', owner: entry.owner };
        // 离屏没有 tabId。只问页签会把活着的离屏 owner 错判成死掉。
        var probes = await Promise.allSettled([
          Promise.resolve().then(() => chrome.runtime.sendMessage(Object.assign({}, msg, { __m: 'm06o' }))),
          entry.tabId ? chrome.tabs.sendMessage(entry.tabId, msg) : Promise.resolve({ ok: true, result: { alive: false } }),
        ]);
        return probes.some(function (p) {
          if (p.status === 'rejected') return !/Receiving end does not exist|No tab with id|tab was closed|Could not establish connection|Extension context invalidated|Message port closed|message channel closed/i.test(String(p.reason && p.reason.message));
          return !(p.value && p.value.ok && p.value.result && p.value.result.alive === false);
        });
      }
      if (msg.type === 'rebuildBegin') {
        if (saved && !saved.finished && saved.actId === msg.base.actId && saved.planHash === msg.base.planHash) {
          saved.stats = Object.assign({}, saved.stats, rebuildFailureStats(saved));
          return { ok: true, saved: saved };
        }
        for (var old of (saved && saved.entries || [])) {
          if (await live(old)) return { ok: false, error: '上一轮仍有系列在执行，请先停止并等在途节点结束。' };
        }
        saved = msg.base;
        saved.stats = Object.assign({}, saved.stats, rebuildFailureStats(saved));
        await chrome.storage.local.set({ 'm06.rebuild': saved });
        return { ok: true, saved: saved };
      }
      if (!saved || saved.runId !== msg.runId) return { ok: false, error: '重建存档已变更，已停止' };
      if (msg.planHash && (saved.planHash !== msg.planHash || saved.actId !== msg.actId)) return { ok: false, error: '重建存档与当前请求不匹配' };
      var entries = Array.isArray(saved.entries) ? saved.entries : [];
      var entry = entries.find(function (e) { return e.key === msg.key || (!e.key && e.name === msg.name); });
      if (msg.type === 'rebuildRead') {
        saved.stats = Object.assign({}, saved.stats, rebuildFailureStats(saved));
        return { ok: true, saved: saved, entry: entry };
      }
      saved.entries = entries; saved.failures = saved.failures || [];
      if (/^rebuildNode(Claim|Save|Release)$/.test(msg.type)) {
        // storage 没有 CAS：所有实例经同一个后台队列认领，真实 ID 留在存档而非临时锁里。
        var claimKey = 'm06.claim.' + encodeURIComponent([msg.actId, msg.runId, msg.planHash, msg.key, msg.node, msg.field].join('/'));
        var held = (await chrome.storage.local.get(claimKey))[claimKey];
        if (msg.type === 'rebuildNodeRelease') {
          if (held && held.owner === msg.owner) await chrome.storage.local.remove(claimKey);
          return { ok: true };
        }
        if (!entry || entry.owner !== msg.owner) return { ok: false, error: '系列执行权已变化，已停止' };
        var node = entry.result && entry.result.nodes && entry.result.nodes[msg.node];
        if (msg.type === 'rebuildNodeClaim') {
          if (saved.stop) return { ok: false, code: 'STOPPED', error: '任务已停止，可续建' };
          if (node && node[msg.field]) {
            if (held && (held.owner === msg.owner || Date.now() - held.ts >= 10 * 60 * 1000)) await chrome.storage.local.remove(claimKey);
            return { ok: true, claimed: false, node: node };
          }
          if (held && Date.now() - held.ts < 10 * 60 * 1000) return { ok: true, claimed: false };
          if (node && (node.inflight || node.unknown)) return { ok: true, claimed: false, node: node };
          await chrome.storage.local.set({ [claimKey]: { owner: msg.owner, ts: Date.now() } });
          return { ok: true, claimed: true };
        }
        if (!held || held.owner !== msg.owner) return { ok: false, error: '节点执行权已变化，已停止' };
        if (!msg.value || !msg.value[msg.field]) return { ok: false, error: '节点回填缺少真实 ID' };
        entry.result = entry.result || { nodes: {}, adsets: [], ads: [], errors: [] };
        entry.result.nodes = entry.result.nodes || {};
        var prior = entry.result.nodes[msg.node] || {};
        if (prior[msg.field] && prior[msg.field] !== msg.value[msg.field]) return { ok: false, error: '节点已有另一个真实 ID，已停止' };
        entry.result.nodes[msg.node] = Object.assign({}, prior, msg.value);
        delete entry.result.nodes[msg.node].inflight;
        delete entry.result.nodes[msg.node].unknown;
        delete entry.result.nodes[msg.node].message;
        saved.stats = Object.assign({}, saved.stats, rebuildFailureStats(saved));
        // 必须先回填 ID，后续 checkpoint/释放占位即使断线，下一实例也会复用。
        await chrome.storage.local.set({ 'm06.rebuild': saved });
        return { ok: true, node: entry.result.nodes[msg.node] };
      }
      if (msg.type === 'rebuildStop') saved.stop = true;
      if (msg.type === 'rebuildClear') {
        if (saved.stop) for (var active of saved.entries) {
          if (await live(active)) return { ok: false, error: '上一轮正在停止，请等待在途节点落盘后续建。' };
        }
        saved.stop = false;
      }
      if (msg.type === 'rebuildForget') {
        var nodes = entry && entry.result && entry.result.nodes;
        if (!entry || !nodes || !nodes[msg.node]) return { ok: false, error: '存档里没有这个待核对节点（可能已经清过）' };
        delete nodes[msg.node].unknown; delete nodes[msg.node].inflight; delete nodes[msg.node].message;
        var nm = String(nodes[msg.node].name || '');
        entry.result.errors = (entry.result.errors || []).filter(function (m) {
          return !nm || String(m).indexOf(nm) !== 0;
        });
        /* 明确置 false，不留 undefined：undefined 会被下面「旧 done 补回完成」的逻辑反推成 true，        归属不清的系列就又变回「已完成」了。 */
        entry.result.complete = false;
      }
      if (msg.type === 'rebuildClaim') {
        if (saved.stop) return { ok: false, error: '任务已停止，请重新续建' };
        if (entry && await live(entry)) return { ok: true, claimed: false, entry: entry, saved: saved };
        if (!entry) { entry = { key: msg.key, name: msg.name }; saved.entries.push(entry); }
        entry.key = msg.key; entry.owner = msg.owner; entry.tabId = sender && sender.tab && sender.tab.id;
        entry.documentId = sender && sender.documentId; entry.claimedAt = Date.now();
      }
      if (msg.type === 'rebuildSave') {
        if (!entry || entry.owner !== msg.owner) return { ok: false, error: '系列执行权已变化，已停止' };
        Object.assign(entry, msg.entry); entry.key = msg.key;
        if (msg.release) { delete entry.owner; delete entry.tabId; delete entry.documentId; }
      }
      saved.entries.forEach(function (e) {
        var r = e.result;
        if (!r) return;
        /* 历史值本来就写着 complete:true 的，也要过一遍归属 —— 这是最后一道汇总，
           不过就等于「旧版本判过的完成谁都不用再看」。冲突时降级成未知，再重算下面的
           doneKeys / stats / finished，别让它继续被算成完成项。 */
        if (r.complete === true) {
          var dupes = dupNodeNotes(r);
          if (dupes.length) {
            r.complete = false;
            r.built = false;
            r.fatal = 'RESULT_UNKNOWN';
            r.fatalMessage = '存档里记着「已完成」，但节点归属有重复，这个完成状态不作数：' + dupes.join('；')
              + '。去 Ads Manager 核一下这些 id 到底属于哪一条，把存档里对不上的那条清掉再点重建。';
            r.errors = (r.errors || []).concat(r.fatalMessage);
          }
        }
        if (r.complete === undefined && (saved.done || []).includes(e.name) && r.campaign && !r.fatal && !r.stopped && !(r.errors || []).length && !dupNodeNotes(r).length) r.complete = true;
      });
      var complete = saved.entries.filter(function (e) { return e.result && e.result.complete; });
      saved.done = complete.map(function (e) { return e.name; });
      saved.doneKeys = complete.map(function (e) { return e.key; });
      var bad = []; var ads = 0;
      saved.entries.forEach(function (e) {
        var r = e.result || {};
        ads += (r.ads || []).filter(function (a) { return a.ok; }).length;
        (r.errors || []).forEach(function (m) { bad.push(m); });
        (r.activation || []).filter(function (a) { return !a.ok; }).forEach(function (a) { bad.push('发布失败 ' + a.id + '：' + a.message); });
        if (e.error) bad.push(e.name + '：' + e.error);
      });
      saved.stats = Object.assign({ campaigns: complete.length, ads: ads, adsTotal: (saved.stats || {}).adsTotal, bad: Array.from(new Set(bad)) }, rebuildFailureStats(saved));
      saved.finished = complete.length === saved.total && saved.entries.every(function (e) { return !e.publishPending && !e.owner; });
      saved.at = Date.now();
      if (saved.finished) saved.finishedAt = saved.at; else delete saved.finishedAt;
      await chrome.storage.local.set({ 'm06.rebuild': saved });
      return { ok: true, claimed: msg.type === 'rebuildClaim', saved: saved, entry: entry };
    });
    rebuildQueue = task.catch(function () {}); return task;
  }

  /* 离屏文档：上户执行体的宿主。
     下载那边（bg/04.js）建的是同一个文档，所以必须先 hasDocument()——
     Chrome 同一时间只允许一个离屏文档，重复 createDocument 会抛错，
     那个错误会把「上户本来能用」这件事一起带走。
     reasons 也必须跟那边一致（BLOBS）：文档已经在了就直接复用，
     不会再走 createDocument，所以这里写什么其实只在「06 先建」时才生效。 */
  async function ensureOpsOffscreen() {
    if (!chrome.offscreen) {
      return { ok: false, code: 'NO_OFFSCREEN', error: '当前 Chrome 不支持离屏文档（需要 116+）' };
    }
    try {
      const has = await chrome.offscreen.hasDocument();
      if (has) return { ok: true, url: 'io/off.html', reused: true };
      await chrome.offscreen.createDocument({
        url: 'io/off.html',
        reasons: ['BLOBS'],
        justification: '上户执行体与流媒体合并共用离屏文档：这里不会休眠，也没有能被手滑关掉的标签页',
      });
      return { ok: true, url: 'io/off.html', reused: false };
    } catch (e) {
      return { ok: false, code: 'NO_OFFSCREEN', error: '建不了离屏文档：' + ((e && e.message) || e) };
    }
  }

  /* 长期令牌：离屏文档读不到 chrome.storage，所以由这里代读。
     只回记录本身，不在这里判过期——判过期跟着用它的地方走，
     否则「差几秒」这种边界会在两处各判一遍、结论不一致。 */
  async function readOauthRecord() {
    try {
      const got = await chrome.storage.local.get('m06.oauth');
      const saved = got && got['m06.oauth'];
      if (!saved || !saved.token) return { ok: true, record: null };
      return { ok: true, record: saved };
    } catch (e) {
      return { ok: false, code: 'STORAGE_FAILED', error: '读不到令牌记录：' + ((e && e.message) || e) };
    }
  }

  FB.reg('m06', function (msg, sender) {
    if (!msg) return { ok: false, error: '空指令' };
    /* 把上户执行体的宿主换到离屏文档：有了 OAuth 令牌之后，请求已经不需要
       借任何 Facebook 页面，唯一还需要页面的理由是「content script 得有个地方跑」。
       离屏文档就是这个「地方」——不会休眠，也没有标签栏图标让人手滑关掉。 */
    if (msg.type === 'ensureOps') return ensureOpsOffscreen();
    /* 离屏文档里没有 chrome.storage（只有 csi / loadTimes / runtime），
       但它要读长期令牌。所以就由这里代读一次——后台是 service worker，
       跟 popup 读的是同一份 local。 */
    if (msg.type === 'oauthToken') return readOauthRecord();
    if (/^rebuild(Begin|Read|Claim|Save|Stop|Clear|Forget|NodeClaim|NodeSave|NodeRelease)$/.test(msg.type)) return coordinate(msg, sender);
    if (msg.type === 'graph') return graph(msg);
    if (msg.type === 'imageBytes') return imageBytes(msg);
    if (msg.type === 'recoverVideo') {
      keepAlive();
      return FB.m06RecoverVideo(msg, async function (act, detail) {
        if (detail && Number(detail.code) === 368) await blockedSet(act);
        await blockedLoad();
        const left = blockedLeft(act);
        return left > 0 ? blockedReply(act, left) : null;
      });
    }
    if (msg.type === 'deleteJob') return startJob(msg);
    if (msg.type === 'jobState') return snapshot();
    if (msg.type === 'stopJob') {
      if (JOB && !JOB.finished) JOB.stopped = true;
      return { ok: true, job: JOB ? true : false };
    }
    return { ok: false, error: '后台不认识这个指令：' + msg.type };
  });
})();
