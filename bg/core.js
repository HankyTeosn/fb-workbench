/* ==========================================================================
   FB 全能工作台 · 后台核心（service worker 入口）
   --------------------------------------------------------------------------
   一个扩展里装了 5 个模块，原来它们各自是独立扩展、各自注册自己的
   chrome.runtime.onMessage。合并后必须解决三件事：

   1) 消息路由：页面/内容脚本发出的消息带 __m: 'm03' 这类模块号，
      这里只注册一个监听器，按模块号分发给对应处理函数。
      —— 原来 m03 和 m04 都用 enqueue / cancel / getState / setSettings
         这几个 type，同一作用域下必然互相抢答，靠 __m 才能隔开。

   2) 命名空间隔离：每个模块的后台代码整体包在 IIFE 里，
      顶层 const/let/function 不会互相覆盖（原来 03/04/05 各有一个 load()）。

   3) 存储隔离：同一个 chrome.storage 里，原来 03/04/05 都写 settings，
      合并后写 m03.settings / m04.settings / m05.settings。

   右键菜单：原来 04 和 05 安装时都会清空全部菜单，
   合并后先装的会被后装的整个清掉。改用 FB.menus() 只删自己的 ID。
   ========================================================================== */

(function () {
  'use strict';

  var handlers = new Map();
  var internals = new Map();   // __t 内部通道：模块自己的子执行体（例如 m04 的离屏文档）
  var menuEnsurers = [];       // 各模块的菜单自愈函数，见 FB.onMenus

  var FB = self.FB = {
    VERSION: '1.0.0',

    /** 已注册的模块处理函数：moduleId -> (msg, sender) => value | Promise */
    handlers: handlers,

    /** 注册模块消息处理函数 */
    reg: function (id, fn) {
      if (typeof id !== 'string' || !/^m\d{2}$/.test(id)) {
        console.error('[FB] reg 模块号不合法：', id);
        return;
      }
      if (typeof fn !== 'function') {
        console.error('[FB] reg 处理函数不是函数：', id);
        return;
      }
      handlers.set(id, fn);
    },

    /**
     * 注册「内部通道」处理函数：用于模块与其子执行体之间的消息（__t 而不是 __m）。
     * 这样仍然是全扩展唯一一个 chrome.runtime.onMessage 监听器。
     */
    onInternal: function (tag, fn) {
      if (typeof tag !== 'string' || typeof fn !== 'function') return;
      internals.set(tag, fn);
    },

    /** 存储键加模块前缀：FB.key('m03','settings') -> 'm03.settings' */
    key: function (id, name) {
      return id + '.' + name;
    },

    /**
     * 只清理并重建「自己的」右键菜单：
     *   FB.menus('m04', ['fbvd-download', 'fbvd-scan'], build)
     * 先按 id 逐个 remove，全部回调后再 build，避免 create 时旧的还没删掉。
     */
    /**
     * 探一条菜单还在不在。没有「查询菜单」这种 API，只能用 update 传空对象：
     * 在 → 回调无 lastError；不在 → lastError 是 "Cannot find menu item"。
     * 副作用只有一个空 update，不会改标题、不会触发点击。
     */
    menuExists: function (id, cb) {
      try {
        chrome.contextMenus.update(id, {}, function () {
          cb(!chrome.runtime.lastError);
        });
      } catch (e) {
        cb(false);
      }
    },

    /**
     * 注册「菜单自愈」函数：模块自己判断菜单是否完整、缺了就重建。
     * 由这里的守护闹钟和标签切换统一驱动 —— 因为菜单会被别人清掉：
     * AdsPower 認證器那类扩展启动时跑一次 contextMenus.removeAll()，
     * 那是全浏览器范围的，会把我们的一起清空，而它不会通知任何人。
     */
    onMenus: function (fn) {
      if (typeof fn === 'function') menuEnsurers.push(fn);
    },

    /** 让所有模块各自检查一遍自己的菜单 */
    ensureMenus: function () {
      for (var i = 0; i < menuEnsurers.length; i++) {
        try { menuEnsurers[i](); } catch (e) { console.error('[FB] 菜单自愈失败', e); }
      }
    },

    menus: function (id, ids, build) {
      var list = (ids || []).slice();
      var left = list.length || 1;

      function step() {
        left--;
        if (left > 0) return;
        try {
          if (build) build();
        } catch (e) {
          console.error('[FB] 菜单创建失败', id, e);
        }
      }

      if (!list.length) { step(); return; }

      list.forEach(function (menuId) {
        try {
          chrome.contextMenus.remove(menuId, function () {
            void chrome.runtime.lastError;   /* id 不存在时会有 lastError，吞掉 */
            step();
          });
        } catch (e) {
          step();
        }
      });
    }
  };

  /* ---------------- 唯一消息监听器 ---------------- */
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    var id = msg && msg.__m;
    var handler = null;

    /* 页面下载被浏览器策略拦死时的后台通道：
       页面把内容转成自包含的 data URL 发过来，这里用 downloads 权限再下一次。
       data URL 不依赖页面的 blob 生命周期，也不受页面那条下载策略管。
       放在模块路由之前：这条消息带自己的 __t，不该被 __m 分走。 */
    if (msg && msg.__t === 'fb.downloadData') {
      chrome.downloads.download({
        url: msg.dataUrl,
        filename: String(msg.filename || 'download').replace(/[\\/:*?"<>|]/g, '_'),
        saveAs: false,
        conflictAction: 'uniquify'
      }, function (downloadId) {
        var err = chrome.runtime.lastError;
        if (err) { sendResponse({ ok: false, error: String(err.message || err) }); return; }
        sendResponse({ ok: true, id: downloadId });
      });
      return true;
    }

    if (id && handlers.has(id)) {
      handler = handlers.get(id);
    } else if (!id) {
      var tag = msg && msg.__t;
      if (tag && internals.has(tag)) handler = internals.get(tag);
    }

    /* 没有模块号/内部通道号、或都没注册：不接管，也不回包 */
    if (!handler) return false;

    var out;
    try {
      out = handler(msg, sender);
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
      return false;
    }

    if (out && typeof out.then === 'function') {
      out.then(
        function (r) { sendResponse(r === undefined ? { ok: true } : r); },
        function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
      );
      return true;
    }

    sendResponse(out === undefined ? { ok: true } : out);
    return false;
  });

  /* 图标点击走弹窗（manifest.action.default_popup），
     侧边栏由弹窗里的「侧边栏」按钮显式打开，所以这里不开 openPanelOnActionClick。 */
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(function () {});
  }

  /* ---------------- 右键菜单守护 ----------------
     菜单会被别人清掉：AdsPower 認證器那类扩展启动时直接 contextMenus.removeAll()，
     那是全浏览器范围的，我们只是被顺手清空的一方，且它不会通知任何人。
     被清空后如果 SW 一直活着不重启，onStartup / onInstalled 都不会再触发，
     菜单就永久消失 —— 正是「右键里直接没有选项」的原因。
     所以这里做两层兜底：
       1) 一分钟一次的闹钟，SW 活着就走一遍 ensureMenus()；
       2) 每次切标签再补一次 —— 用户切到视频页右键，菜单必须是现成的。
     两条都只在「发现缺了」时才重建，没缺就是几次空 update，代价可以忽略。 */
  chrome.alarms.create('fb-menu-guard', { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener(function (a) {
    if (a && a.name === 'fb-menu-guard') FB.ensureMenus();
  });

  if (chrome.tabs && chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(function () { FB.ensureMenus(); });
  }
})();

/* 各模块后台（IIFE 包裹，互不干扰）。绝对路径：相对路径是相对本 worker 脚本所在目录解析的。 */
importScripts('/bg/03.js', '/bg/04.js', '/bg/05.js', '/bg/06-video.js', '/bg/06.js');
