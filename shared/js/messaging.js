/* ==========================================================================
   FBKit · 消息
   统一封装 chrome.runtime / chrome.tabs 消息，永远 resolve（不 reject），
   并把 chrome.runtime.lastError 转成 { ok:false, error, code }。

   为什么要超时：MV3 的 service worker 可能被回收，回调永远不触发，
   Promise 会永久挂起。默认 60s 兜底，传 { timeout: 0 } 关闭。
   ========================================================================== */
(function (global) {
  'use strict';

  var K = global.FBKit = global.FBKit || {};

  var DEFAULT_TIMEOUT = 60000;
  var NO_RECEIVER = Symbol('NO_RECEIVER');

  /* 本页属于哪个模块（module-01.js … module-05.js 里设置）。
     合并成一个扩展后，后台是共用的，消息必须自带模块号 __m，
     否则 m03 和 m04 都有 enqueue / cancel / getState，会互相抢答。 */
  function moduleId() {
    return global.__FB_MODULE || '';
  }

  function withTimeout(promise, ms) {
    if (!ms) return promise;
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve({ ok: false, error: '后台响应超时（' + Math.round(ms / 1000) + 's）', code: 'TIMEOUT' });
      }, ms);
      promise.then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      });
    });
  }

  function wrap(invoke, noTargetCode, opts) {
    var ms = opts && opts.timeout !== undefined ? opts.timeout : DEFAULT_TIMEOUT;
    return withTimeout(new Promise(function (resolve) {
      try {
        invoke(function (res) {
          var err = chrome.runtime.lastError;
          if (err) {
            var code = noTargetCode;
            if (code === 'NO_BG' && /(?:^|\s)Receiving end does not exist\.$/.test(err.message)) {
              code = NO_RECEIVER;
            }
            resolve({ ok: false, error: err.message, code: code });
            return;
          }
          resolve(res || { ok: false, error: '无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String((e && e.message) || e), code: noTargetCode });
      }
    }), ms);
  }

  /** 发给 background / service worker（自动补 __m 模块号） */
  function sendBg(msg, opts) {
    var id = moduleId();
    var payload = msg;
    if (id && payload && typeof payload === 'object' && !payload.__m) {
      payload = {};
      for (var k in msg) { if (Object.prototype.hasOwnProperty.call(msg, k)) payload[k] = msg[k]; }
      payload.__m = id;
    }
    function once() {
      return wrap(function (cb) { chrome.runtime.sendMessage(payload, cb); }, 'NO_BG', opts);
    }
    return once().then(function (r) {
      /* 仅在 Chrome 确认没有接收方时重试。回包通道关闭时，后台可能已执行写入。 */
      if (r.code !== NO_RECEIVER) return r;
      /* 等 150ms 让离屏/后台有机会醒来，再原样发一次。 */
      return new Promise(function (res) { setTimeout(res, 150); }).then(function () {
        /* 守卫问一句「还能原样再发一次吗」，由调用方决定。

           必须问在**真正重发之前**，不能在启动计时器之前：这 150ms 里世界是会变的，
           Graph 写请求的 payload 里钉着令牌，用户正好点「重新授权」换成了新的
           一枚，原样再发一次就等于拿他刚换掉的那枚去建广告——而面板上写着
           「令牌有效」，他不会想到实际用的是旧的。
           （codex 用真 FBKit.sendBg 复现过：守卫放在计时器之前时，
            等待期间换成 B，第二次消息仍携带 A。）

           守卫说不，就当「没有接收方」处理，绝不原样重发。 */
        /* 守卫允许返回 Promise：有的调用方要现读一次存储才能判断
           （授权换没换，光看一个内存里的代数是不够的——失效通知没送到时
           代数根本不变，codex 第六轮复现：首次投递明确没人接收、随后保存 B、
           通知漏掉，第二次投递仍发 A，消息序列 A → A）。 */
        var guard = Promise.resolve(true);
        if (opts && typeof opts.beforeResend === 'function') {
          try { guard = Promise.resolve(opts.beforeResend()); } catch (e) { guard = Promise.resolve(false); }
          /* 守卫内部抛错（异步那种）必须落成「不许重发」，不能让它把整个
             sendBg 变成 reject。reject 出去会被 request() 折成 NETWORK，
             写请求再变 RESULT_UNKNOWN——那句「请在 Ads Manager 按名称核对」
             会让人白翻一遍，可这一条第一次明确没人接收、第二次根本没发生。
             守卫自己出错时最保守的结论就是「别发」。 */
          guard = guard.then(function (v) { return v; }, function () { return false; });
        }
        return guard.then(function (ok) {
          if (ok !== false) return once();
          /* 用独立的码，不要复用 NO_BG：这两个结论完全不一样。
             NO_BG = 没人接收，这次可能送出过也可能没送出（不知道）；
             RESEND_BLOCKED = 第一次明确没人接收，第二次被守卫拦下，
             这一条**确定一次都没送到后台**。调用方靠这个区别决定
             是报「写入结果未知，去按名字核对」还是报「没发出去，刷新再续建」——
             前者要人去 Ads Manager 翻一遍，后者不用。 */
          r.code = 'RESEND_BLOCKED';
          return r;
        });
      });
    }).then(function (r) {
      if (r.code === NO_RECEIVER) r.code = 'NO_BG';
      return r;
    });
  }

  /** 发给某个标签页的 content script */
  function sendTab(tabId, msg, opts) {
    if (tabId == null) return Promise.resolve({ ok: false, error: '没有目标标签页', code: 'NO_TAB' });
    return wrap(function (cb) { chrome.tabs.sendMessage(tabId, msg, cb); }, 'NO_CONTENT', opts);
  }

  /**
   * 注册消息处理器，自动处理同步返回值与 Promise 返回值。
   *   onMsg((msg, sender) => ({ ok: true }))        // 同步
   *   onMsg(async (msg, sender) => ({ ok: true }))  // 异步
   */
  function onMsg(handler) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      var out;
      /* 明确发给别的模块的消息，本页不处理（同页可能并存多个模块的监听） */
      var mine = moduleId();
      if (mine && msg && msg.__m && msg.__m !== mine) return false;
      try {
        out = handler(msg, sender);
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
        return false;
      }
      if (out && typeof out.then === 'function') {
        out.then(function (r) { sendResponse(r === undefined ? { ok: true } : r); },
          function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
        return true;
      }
      if (out !== undefined) sendResponse(out);
      return false;
    });
  }

  /**
   * 单向广播（不等回包）：内容脚本把进度推给扩展页面。
   * 消息用 __m: 'mNNp'，避开模块自身的请求通道，不会被 onMsg 抢答。
   */
  function emit(msg) {
    try {
      chrome.runtime.sendMessage(msg, function () { void chrome.runtime.lastError; });
    } catch (e) { /* 没有接收方时忽略 */ }
  }

  K.sendBg = sendBg;
  K.emit = emit;
  K.sendTab = sendTab;
  K.onMsg = onMsg;
})(typeof window !== 'undefined' ? window : self);
