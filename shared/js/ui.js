/* ==========================================================================
   FBKit · UI 基础库
   提供：Toast / 虚拟滚动表格 / 下载 / 复制 / 防抖 / rAF 节流
   依赖 dom.js（h）。末尾把 window.UI 指向 FBKit，兼容旧代码 var U = window.UI。
   ========================================================================== */
(function (global) {
  'use strict';

  var K = global.FBKit = global.FBKit || {};
  var h = K.h;

  /* ---------------- Toast ---------------- */
  var toastHost = null;
  /* 同一句话短时间重复弹，就在屏幕上叠成一摞——批量建的时候每一户都会把
     同一条提示再报一遍（"有 6 个视频读不到…"），两户就是两条，三户就是三条，
     而且它们内容一模一样、位置还互相压着，看着像界面卡了。
     这里记一句"刚才弹过什么"，WINDOW 内的相同内容直接吞掉。 */
  var TOAST_DEDUPE_MS = 4000;
  var lastToast = { key: '', at: 0 };

  function toast(msg, type, ms) {
    if (!document.body) return;
    var key = String(type || 'info') + '\u0001' + String(msg || '');
    var now = Date.now();
    if (key === lastToast.key && now - lastToast.at < TOAST_DEDUPE_MS) return;
    lastToast.key = key;
    lastToast.at = now;
    if (!toastHost || !document.body.contains(toastHost)) {
      toastHost = h('div', { class: 'toast-host' });
      document.body.appendChild(toastHost);
    }
    type = type || 'info';
    var icoName = type === 'ok' ? 'check' : (type === 'err' ? 'x' : type);
    var el = h('div', { class: 'toast toast-' + type }, [
      h('span', { class: 'toast-ico', html: K.icon(icoName, 16) }),
      h('span', { class: 'toast-msg', text: msg })
    ]);
    toastHost.appendChild(el);
    var life = ms || 2600;
    setTimeout(function () { el.classList.add('out'); }, life);
    setTimeout(function () { el.remove(); }, life + 240);
  }

  /* ---------------- 虚拟滚动表格 ----------------
     用法：
       var vt = new VirtualTable(container, {
         columns: [{ key:'name', label:'名称', width:'1fr', render:(row,i)=>Node }],
         rowHeight: 34,
         empty: '空状态文案',
         onRowClick: (row, i) => {}
       });
       vt.setRows(rows);
       vt.updateColumns(cols);   // 需要换列时用这个，不要手调 _build()
       vt.destroy();             // 容器要重建时先销毁，避免监听叠加
  */
  function VirtualTable(container, opts) {
    this.container = container;
    this.opts = opts || {};
    this.rowHeight = this.opts.rowHeight || 34;
    this.rows = [];
    this.start = -1;
    this.end = -1;
    this.highlight = -1;
    this._raf = 0;
    this._build();
  }

  VirtualTable.prototype._build = function () {
    if (this.scroller) this.destroy();

    var that = this;
    var cols = this.opts.columns || [];

    var colgroup = h('colgroup', {}, cols.map(function (c) {
      return h('col', { style: { width: c.width || 'auto' } });
    }));
    var headRow = h('tr', {}, cols.map(function (c) {
      return h('th', { class: c.align === 'right' ? 'ta-r' : (c.align === 'center' ? 'ta-c' : '') }, [c.label || '']);
    }));

    this.tbody = h('tbody');
    this.table = h('table', { class: 'vt-table' }, [colgroup, h('thead', {}, [headRow]), this.tbody]);
    this.scroller = h('div', { class: 'vt-scroll' }, [this.table]);
    this.emptyEl = h('div', { class: 'vt-empty', text: this.opts.empty || '暂无数据' });

    this.container.appendChild(this.scroller);
    this.container.appendChild(this.emptyEl);

    // 单一 scroll 监听：同时负责空状态横向跟随与重渲染
    this._onScroll = function () {
      that.emptyEl.style.transform = 'translateX(' + that.scroller.scrollLeft + 'px)';
      that._schedule();
    };
    this._onResize = function () { that._schedule(true); };

    this.scroller.addEventListener('scroll', this._onScroll, { passive: true });
    global.addEventListener('resize', this._onResize);

    // 侧边栏可拖动变宽 → 容器尺寸变化也要重算可见行
    if (global.ResizeObserver) {
      this._ro = new global.ResizeObserver(function () { that._schedule(true); });
      this._ro.observe(this.container);
    }
  };

  VirtualTable.prototype._schedule = function (force) {
    var that = this;
    if (force) this._forceNext = true;
    if (this._raf) return;
    this._raf = global.requestAnimationFrame(function () {
      that._raf = 0;
      var f = that._forceNext;
      that._forceNext = false;
      that._render(f);
    });
  };

  VirtualTable.prototype.setRows = function (rows) {
    this.rows = rows || [];
    this.start = -1;
    this.end = -1;
    this.highlight = -1;
    if (this.scroller) this.scroller.scrollTop = 0;
    this._render(true);
  };

  VirtualTable.prototype.scrollTo = function (index, flash) {
    if (index < 0 || index >= this.rows.length) return;
    var top = index * this.rowHeight;
    var view = this.scroller.clientHeight;
    if (top < this.scroller.scrollTop || top > this.scroller.scrollTop + view - this.rowHeight * 2) {
      this.scroller.scrollTop = Math.max(0, top - view / 2);
    }
    this.highlight = flash === false ? -1 : index;
    this._render(true);
    if (flash !== false) {
      var that = this;
      setTimeout(function () { that.highlight = -1; that._render(true); }, 1600);
    }
  };

  /** 换列（列数/表头变了），内部重建表头并强制重渲染 */
  VirtualTable.prototype.updateColumns = function (cols) {
    this.opts.columns = cols || [];
    this.destroy();
    this._build();
    this.start = -1;
    this.end = -1;
    this._render(true);
  };

  VirtualTable.prototype._render = function (force) {
    if (!this.scroller) return;
    var that = this;
    var rows = this.rows;
    var rh = this.rowHeight;
    var n = rows.length;

    this.emptyEl.style.display = n ? 'none' : 'flex';
    this.scroller.style.display = n ? '' : 'none';
    if (!n) return;

    var view = this.scroller.clientHeight || 400;
    var buffer = 6;
    var start = Math.max(0, Math.floor(this.scroller.scrollTop / rh) - buffer);
    var visible = Math.ceil(view / rh) + buffer * 2;
    var end = Math.min(n, start + visible);
    if (!force && start === this.start && end === this.end) return;
    this.start = start;
    this.end = end;

    var cols = this.opts.columns || [];
    var frag = document.createDocumentFragment();

    if (start > 0) {
      frag.appendChild(h('tr', { class: 'vt-spacer', style: { height: (start * rh) + 'px' } }, [
        h('td', { colspan: cols.length })
      ]));
    }

    for (var i = start; i < end; i++) {
      var row = rows[i];
      var tr = h('tr', { class: 'vt-row' + (i === this.highlight ? ' flash' : '') });
      tr.dataset.index = i;
      for (var c = 0; c < cols.length; c++) {
        var col = cols[c];
        var td = h('td', {
          class: (col.align === 'right' ? 'ta-r' : (col.align === 'center' ? 'ta-c' : '')) + (col.cls ? ' ' + col.cls : '')
        });
        var content = col.render ? col.render(row, i) : String(row[col.key] == null ? '' : row[col.key]);
        if (content == null) content = '';
        if (typeof content === 'string' || typeof content === 'number') td.textContent = String(content);
        else td.appendChild(content);
        tr.appendChild(td);
      }
      if (this.opts.onRowClick) {
        // 用 that.rows 而非闭包里的 rows：setRows 后行数组会被替换
        tr.addEventListener('click', (function (idx) {
          return function () { that.opts.onRowClick(that.rows[idx], idx); };
        })(i));
      }
      frag.appendChild(tr);
    }

    if (end < n) {
      frag.appendChild(h('tr', { class: 'vt-spacer', style: { height: ((n - end) * rh) + 'px' } }, [
        h('td', { colspan: cols.length })
      ]));
    }

    this.tbody.textContent = '';
    this.tbody.appendChild(frag);
  };

  VirtualTable.prototype.destroy = function () {
    if (this._raf) { global.cancelAnimationFrame(this._raf); this._raf = 0; }
    if (this.scroller && this._onScroll) this.scroller.removeEventListener('scroll', this._onScroll);
    if (this._onResize) global.removeEventListener('resize', this._onResize);
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this.container) this.container.textContent = '';
    this.scroller = this.table = this.tbody = this.emptyEl = null;
    this._onScroll = this._onResize = null;
  };

  /* ---------------- 下载 ---------------- */
  function downloadBlob(name, blob) {
    // 返回结果而非抛出拒绝，兼容不关心结果的旧调用方。
    return new Promise(function (resolve) {
      var url, downloadId, timer, settled = false, watching = false;
      var api = global.chrome && global.chrome.downloads;
      function finish(result) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (watching && api && api.onChanged) api.onChanged.removeListener(onChanged);
        /* 别立刻 revoke：<a download> 通道是异步落盘的，链接提前失效会存成 0 字节。
           data URL 不是活对象，不需要也没法 revoke。 */
        if (url && url.indexOf('blob:') === 0) {
          var gone = url;
          url = '';
          setTimeout(function () { URL.revokeObjectURL(gone); }, 5000);
        }
        resolve(result);
      }
      function fail(error) {
        finish({ ok: false, confirmed: false, downloadId: downloadId, error: String(error && error.message || error) });
      }
      function onChanged(delta) {
        if (delta.id !== downloadId) return;
        if (delta.state && delta.state.current === 'complete') {
          finish({ ok: true, confirmed: true, downloadId: downloadId });
        } else if (delta.state && delta.state.current === 'interrupted') {
          var why = String(delta.error && delta.error.current || '下载已中断');
          /* 「需有下载权限」这类是浏览器的自动下载拦截，不是文件本身有问题。
             换 <a download> 走页面自己的下载通道，通常能绕过去。 */
          anchorFallback(why);
        }
      }
      /* 扩展页里 <a download> 与 chrome.downloads 是两条不同的通道：
         前者跟着页面权限走，后者受扩展下载策略管。
         一条被拦就换另一条，别直接把「失败」丢给用户。 */
      function anchorFallback(why) {
        if (settled) return;
        if (watching && api && api.onChanged) { api.onChanged.removeListener(onChanged); watching = false; }
        if (timer) { clearTimeout(timer); timer = null; }
        try {
          var a = h('a', { href: url, download: name });
          document.body.appendChild(a);
          try { a.click(); } finally { a.remove(); }
          finish({ ok: true, confirmed: false, via: 'anchor', note: why });
        } catch (e) {
          /* 前两条都被拦时，把内容交给后台 worker 再下一次。
             后台拿到的是自包含的 data URL，不依赖本页面的 blob 生命周期。 */
          backendFallback(why + '；页面下载通道也没成功：' + (e && e.message || e));
        }
      }
      /* 后台通道：data URL 自包含，不受页面 blob 存活期与页面下载策略影响。 */
      function backendFallback(why) {
        if (settled) return;
        var sendBg = global.FBKit && global.FBKit.sendBg;
        if (typeof FileReader === 'undefined' || typeof sendBg !== 'function') {
          pickerFallback(why + '；后台通道不可用');
          return;
        }
        try {
          var reader = new FileReader();
          reader.onerror = function () { pickerFallback(why + '；读取待下载内容失败'); };
          reader.onload = function () {
            var dataUrl = String(reader.result || '');
            sendBg({ __t: 'fb.downloadData', dataUrl: dataUrl, filename: name }).then(function (r) {
              if (settled) return;
              if (r && r.ok) { finish({ ok: true, confirmed: false, via: 'backend', note: why, downloadId: r.id }); return; }
              pickerFallback(why + '；后台下载也没成功：' + String((r && r.error) || '未知原因'));
            }, function (e) {
              pickerFallback(why + '；后台下载也没成功：' + (e && e.message || e));
            });
          };
          reader.readAsDataURL(blob);
        } catch (e) { pickerFallback(why + '；后台下载也没成功：' + (e && e.message || e)); }
      }
      /* 最后一条：弹系统的「另存为」。绕开一切下载策略，代价是要用户点一次对话框。 */
      function pickerFallback(why) {
        if (settled) return;
        var picker = global.showSaveFilePicker;
        if (typeof picker !== 'function') { fail(why); return; }
        try {
          picker({ suggestedName: name }).then(function (handle) {
            return handle.createWritable().then(function (w) {
              return w.write(blob).then(function () { return w.close(); });
            });
          }).then(function () {
            finish({ ok: true, confirmed: false, via: 'picker', note: why });
          }, function (e) {
            fail(why + '；另存为被取消或失败：' + String(e && e.message || e));
          });
        } catch (e) { fail(why + '；另存为不可用：' + (e && e.message || e)); }
      }
      /* 真正发起下载。target 可能是 data: 也可能是 blob:。 */
      function startDownload(target) {
        url = target;
        if (api && api.download) {
          if (api.onChanged && api.onChanged.addListener) {
            api.onChanged.addListener(onChanged);
            watching = true;
          }
          // downloadId 仅表示已接受，完成事件或查询才是落盘确认。
          timer = setTimeout(function () { fail('下载结果尚未确认，请在浏览器下载列表核对'); }, 120000);
          api.download({ url: target, filename: name, saveAs: false, conflictAction: 'uniquify' }, function (id) {
            var error = global.chrome.runtime && global.chrome.runtime.lastError;
            if (error) { anchorFallback(String(error.message || error)); return; }
            if (typeof id !== 'number') { fail('浏览器未返回下载 ID'); return; }
            downloadId = id;
            if (!api.search || !watching) {
              finish({ ok: true, confirmed: false, downloadId: id });
              return;
            }
            // 文件可能在 download 回调前已完成，补查一次关闭事件竞态。
            try {
              api.search({ id: id }, function (items) {
                var searchError = global.chrome.runtime && global.chrome.runtime.lastError;
                if (settled || searchError) return;
                var item = items && items[0];
                if (item) onChanged({ id: id, state: { current: item.state }, error: { current: item.error } });
              });
            } catch (e) { /* 仍由完成事件或超时收口 */ }
          });
        } else {
          var a = h('a', { href: target, download: name });
          document.body.appendChild(a);
          try { a.click(); } finally { a.remove(); }
          // 普通网页无法确认下载完成，调用方不能据此清理一次性状态。
          timer = setTimeout(function () { if (url && url.indexOf('blob:') === 0) URL.revokeObjectURL(url); }, 10000);
          settled = true;
          resolve({ ok: true, confirmed: false });
        }
      }
      function legacyBlob() {
        try { startDownload(URL.createObjectURL(blob)); } catch (e) { fail(e); }
      }
      try {
        /* 主通道优先走 data URL。
           Chrome 开了 network service 时，chrome.downloads.download 对 blob: 会报
           DOWNLOAD_NOT_ALLOWED（中文界面就显示「需有下载权限」），这是 chromium 的
           已知问题（crbug 41439098：blob URL 下载与 network service 不兼容）。
           data URL 自带内容，不依赖页面的 blob 存储与页面下载策略，那条路能过。
           拿不到 FileReader 或内容为空时才退回 blob URL 的老路子。 */
        if (typeof FileReader !== 'undefined' && blob && blob.size > 0) {
          var prep = new FileReader();
          prep.onerror = legacyBlob;
          prep.onload = function () {
            var dataUrl = String(prep.result || '');
            if (dataUrl) startDownload(dataUrl); else legacyBlob();
          };
          prep.readAsDataURL(blob);
        } else {
          legacyBlob();
        }
      } catch (e) { fail(e); }
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    var ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* 忽略：降级失败不影响主流程 */ }
    ta.remove();
    return Promise.resolve();
  }

  /* ---------------- 调度 ---------------- */
  function debounce(fn, ms) {
    var t;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, ms || 160);
    };
  }

  /** 合并到下一帧执行，scroll/resize 密集回调用 */
  function rafThrottle(fn) {
    var queued = 0, lastArgs = null, ctx = null;
    return function () {
      lastArgs = arguments; ctx = this;
      if (queued) return;
      queued = global.requestAnimationFrame(function () {
        queued = 0;
        fn.apply(ctx, lastArgs);
      });
    };
  }

  /* ---------------- 版本号回填 ----------------
     各模块的 HTML 头部都写着一行 <span class="ver">v2.7.12 · 工作台</span>，
     那个版本号是**写死的字面量**。改了 manifest 的 version，界面上的数字
     不动——2026-11-30 用户就是看着侧边栏还写着 2.7.12 报的 bug（扩展卡片
     那边是另一件事：Chrome 缓存的 version_name 残留）。

     写死的数字永远会漂。这里在页面起来时，把 .ver 里的版本号段换成
     chrome.runtime.getManifest().version，只换 v1.2.3 那一段，后面的
     说明（"· 工作台"、"· 广告资料库"、"通用视频下载器 " 前缀）原样留着。
     认不出模式的就别动——宁可显示旧数字，也不要吃掉人家写的话。 */
  var VERSION_RE = /v\d+(?:\.\d+){1,3}/;

  function stampVersions() {
    var ver = '';
    try { ver = 'v' + chrome.runtime.getManifest().version; } catch (e) { return; }
    if (!/^v\d/.test(ver)) return;
    var nodes = document.querySelectorAll('.ver, #ver');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var txt = el.textContent || '';
      if (!VERSION_RE.test(txt)) continue;   // "读取令牌中…" 这种别碰
      var next = txt.replace(VERSION_RE, ver);
      if (next !== txt) el.textContent = next;
    }
  }

  /* ui.js 是在 body 里引的，脚本执行时后面的 DOM 可能还没解析完，
     所以挂到 DOMContentLoaded；如果已经过了那个点就直接跑。 */
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', stampVersions);
    } else {
      stampVersions();
    }
  }

  K.toast = toast;
  K.VirtualTable = VirtualTable;
  K.downloadBlob = downloadBlob;
  K.copyText = copyText;
  K.debounce = debounce;
  K.rafThrottle = rafThrottle;

  // 兼容：旧代码用 window.UI（01/workbench.js:9、04/center.js:3）
  global.UI = K;
})(typeof window !== 'undefined' ? window : self);
