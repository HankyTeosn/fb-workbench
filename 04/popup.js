/* 通用视频下载器 v2 · popup */
(function () {
  'use strict';

  /* 被外壳 iframe 嵌进来时，window.close() 是无效的（iframe 不允许自关），
     所以先请外壳关掉弹窗；单独在标签页里打开时再回落到 window.close()。 */
  function closeSelf() {
    try { window.parent.postMessage({ type: 'fb:close' }, '*'); } catch (e) { /* ignore */ }
    try { window.close(); } catch (e) { /* ignore */ }
  }
  var $ = function (id) { return document.getElementById(id); };
  var state = { tab: null, scan: null, jobs: [] };

  /* 公共库（shared/js） */
  var K = window.FBKit;
  var send = K.sendBg;
  var esc = K.esc;
  var fmtSize = K.fmt.size;
  function kindLabel(k) {
    return k === 'stream' ? '流媒体' : k === 'file' ? '视频文件' : k === 'segment' ? '分片' : '媒体';
  }

  var PLAY_BADGE = '<span class="play"><svg viewBox="0 0 16 16" width="12" height="12"><path d="M5.6 3.4l7 4.6-7 4.6z" fill="currentColor"/></svg></span>';

  /* 缩略图：有 poster 就贴图（页面 og:image 或 <video poster>），没有就退回图标块。
     两种都能点开预览——图只是让你在列表里认得出是哪个视频。 */
  function thumbFor(it, kind) {
    var poster = it.poster ? String(it.poster) : '';
    if (poster) {
      return '<button class="thumb" data-pv type="button" title="点击预览">' +
        '<img alt="" loading="lazy" referrerpolicy="no-referrer" src="' + esc(poster) + '">' + PLAY_BADGE + '</button>';
    }
    return '<button class="thumb ph ' + kind + '" data-pv type="button" title="点击预览">' +
      iconFor(it.kind) + PLAY_BADGE + '</button>';
  }

  function renderItems() {
    var list = $('list');
    list.textContent = '';
    var items = (state.scan && state.scan.items) || [];
    $('empty').classList.toggle('hidden', items.length > 0);
    items.forEach(function (it) {
      var title = it.title || (it.url.split('/').pop() || '').split('?')[0] || '视频';
      var sub = [];
      if (it.res) sub.push(it.res);
      if (it.duration) sub.push(it.duration + 's');
      if (it.size) sub.push(fmtSize(it.size));
      sub.push(it.host);
      var el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = thumbFor(it, esc(it.kind)) +
        '<div class="meta"><div class="t" title="' + esc(title) + '">' + esc(title) + '</div>' +
        '<div class="s" title="' + esc(sub.join(' · ')) + '">' + esc([kindLabel(it.kind)].concat(sub).join(' · ')) + '</div></div>' +
        '<div class="acts">' +
        '<button class="btn btn-sm btn-primary" data-dl>下载</button>' +
        '<button class="btn btn-sm btn-ghost" data-copy title="复制直链">' +
        '<svg viewBox="0 0 16 16" width="12" height="12"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>' +
        '</button></div>';
      /* 图挂了（防盗链 / 已过期）就退回图标块，别留一个破图 */
      var img = el.querySelector('.thumb img');
      if (img) {
        img.addEventListener('error', function () {
          var b = el.querySelector('.thumb');
          if (!b) return;
          b.classList.add('ph', esc(it.kind));
          b.innerHTML = iconFor(it.kind) + PLAY_BADGE;
        });
      }
      el.querySelector('[data-pv]').addEventListener('click', function () { openPreview(it); });
      el.querySelector('[data-dl]').addEventListener('click', function (e) { download(it, e.currentTarget); });
      el.querySelector('[data-copy]').addEventListener('click', function () {
        navigator.clipboard.writeText(it.url);
        var b = el.querySelector('[data-copy]');
        b.textContent = '已复制';
        setTimeout(function () { b.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>'; }, 1200);
      });
      list.appendChild(el);
    });
    $('scanHint').textContent = items.length ? (state.scan.total > items.length ? ('共 ' + state.scan.total + ' 个，显示前 ' + items.length + ' 个') : '共 ' + items.length + ' 个可下载') : '没找到媒体，试试让视频播放几秒';
  }

  /* ── 预览层 ─────────────────────────────────────────────
     mp4/webm 这类直链直接丢进 <video> 播；m3u8/mpd 分片流浏览器放不了，
     给封面 + 一句说明 + 「下载」入口（下载后合并成 mp4 才有得看）。 */
  var pvItem = null;

  function pvEl() { return $('pv'); }

  function closePreview() {
    var pv = pvEl();
    if (!pv || pv.classList.contains('hidden')) return;
    var v = pv.querySelector('video');
    if (v) { try { v.pause(); } catch (e) { /* ignore */ } v.removeAttribute('src'); v.load(); }
    pv.classList.add('hidden');
    pvItem = null;
  }

  function openPreview(it) {
    var pv = pvEl();
    if (!pv) return;
    pvItem = it;
    var title = it.title || (it.url.split('/').pop() || '').split('?')[0] || '视频';
    pv.querySelector('.pv-t').textContent = title;
    pv.querySelector('.pv-t').title = it.url;
    var media = pv.querySelector('.pv-media');
    var note = pv.querySelector('.pv-note');
    media.textContent = '';
    note.textContent = '';

    if (it.kind === 'file') {
      var v = document.createElement('video');
      v.controls = true;
      v.autoplay = true;
      v.playsInline = true;
      if (it.poster) v.poster = it.poster;
      v.src = it.url;
      v.addEventListener('error', function () {
        note.textContent = '这个直链不能直接播（可能需要登录 / 防盗链）。可以点「新标签打开」或直接下载。';
      });
      media.appendChild(v);
    } else {
      if (it.poster) {
        var img = document.createElement('img');
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.src = it.poster;
        media.appendChild(img);
      }
      note.textContent = it.kind === 'stream'
        ? '这是流媒体清单（m3u8 / mpd），浏览器不能直接播。点「下载」抓完分片会自动合并成 mp4，那时就能看了。'
        : '这是媒体分片，单独一段放不出来。点「下载」会拼成完整视频。';
    }
    pv.querySelector('#pvOpen').href = it.url;
    pv.classList.remove('hidden');
    var dl = pv.querySelector('#pvDl');
    dl.disabled = false;
    dl.textContent = '下载';
  }

  function bindPreview() {
    var pv = pvEl();
    if (!pv) return;
    pv.querySelector('#pvClose').addEventListener('click', closePreview);
    pv.addEventListener('click', function (e) { if (e.target === pv) closePreview(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePreview(); });
    pv.querySelector('#pvDl').addEventListener('click', function (e) {
      if (pvItem) download(pvItem, e.currentTarget);
    });
    pv.querySelector('#pvCopy').addEventListener('click', function (e) {
      if (!pvItem) return;
      navigator.clipboard.writeText(pvItem.url);
      e.currentTarget.textContent = '已复制';
      setTimeout(function () { e.currentTarget.textContent = '复制直链'; }, 1200);
    });
  }

  function iconFor(kind) {
    if (kind === 'stream') return '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 5.5h12M2 10.5h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="5" cy="8" r="1.2" fill="currentColor"/><circle cx="11" cy="8" r="1.2" fill="currentColor"/></svg>';
    if (kind === 'file') return '<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2.5" y="4" width="11" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.6 6.2l3.4 1.8-3.4 1.8z" fill="currentColor"/></svg>';
    return '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 4.5h4l1.5 2H13v6H3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  }

  async function download(item, btn) {
    btn.disabled = true;
    btn.textContent = '…';
    /* 整段包起来：下面任何一步抛出去，按钮就永远停在「…」且点不动，
       用户只能关掉弹窗重开才知道发生了什么 */
    try {
      if (item.kind === 'stream') {
        var has = await chrome.permissions.contains({ origins: ['<all_urls>'] });
        if (!has) {
          var granted = await chrome.permissions.request({ origins: ['<all_urls>'] });
          if (!granted) {
            btn.textContent = '下载';
            alert('下载流媒体需要访问视频服务器地址的权限，否则无法抓取分片。');
            return;
          }
        }
      }
      var r = await send({
        type: 'enqueue',
        items: [{
          url: item.url, kind: item.kind, title: item.title, res: item.res, host: item.host
        }]
      });
      btn.textContent = r && r.ok ? '已加入' : '失败';
      if (r && r.ok) {
        setTimeout(function () { btn.textContent = '下载'; }, 1500);
        refreshQueue();
      } else {
        alert('加入队列失败：' + ((r && r.error) || '后台没回话'));
      }
    } catch (e) {
      btn.textContent = '下载';
      alert('加入队列失败：' + (e && e.message ? e.message : e));
    } finally {
      btn.disabled = false;
    }
  }

  /* 允许 ?tab=<id> 指定要扫的标签页：下载中心 / 自动化脚本里打开弹窗时用得上，
     不传就还是扫当前活动标签页。 */
  function queryTabId() {
    try {
      var v = Number(new URLSearchParams(location.search).get('tab'));
      return v > 0 ? v : 0;
    } catch (e) { return 0; }
  }

  async function doScan() {
    $('scanHint').textContent = '正在扫描…';
    var want = queryTabId();
    var r = await send(want ? { type: 'scan', tabId: want } : { type: 'scan' });
    if (!r.ok) {
      $('scanHint').textContent = r.error || '扫描失败';
      return;
    }
    state.scan = r;
    $('pageTitle').textContent = r.pageTitle || r.title || '—';
    $('pageTitle').title = r.pageUrl || '';
    $('pagePill').textContent = r.tabId ? '当前页面' : '页面';
    renderItems();
  }

  /* 把「渲染进度条」和「取数据」拆开：广播里已经带了 jobs，
     收到推送直接画即可，不必再回一次 getState。 */
  function paintStrip(jobs) {
    state.jobs = jobs || [];
    var active = state.jobs.filter(function (j) {
      return ['probing', 'streaming', 'saving', 'pending'].indexOf(j.state) >= 0;
    });
    var strip = $('queueStrip');
    if (!active.length) { strip.classList.add('hidden'); return; }
    var j = active[0];
    strip.classList.remove('hidden');
    $('qTitle').textContent = j.name || j.title || String(j.url || '').split('/').pop() || '下载中';
    $('qPct').textContent = (j.progress || 0) + '%';
    $('qBar').style.width = (j.progress || 0) + '%';
  }

  async function refreshQueue() {
    var r = await send({ type: 'getState' });
    if (!r.ok) return;
    paintStrip(r.jobs);
  }

  /* 打开下载中心：优先用侧边栏（不新开标签页），不支持时回退 */
  function openCenter() {
    /* 嵌在合并页（ui/download-hub.html）里的时候，点「下载中心」应该就地切到那个子页。
       原来这里是「打开侧边栏并把当前页关掉」——在合并页里用会把人从正在看的地方拽走，
       而且侧边栏里那个「下载」也还是同一个合并页。 */
    try {
      if (window.parent && window.parent !== window && typeof window.parent.__fbHubGo === 'function') {
        window.parent.__fbHubGo('center');
        return;
      }
    } catch (e) { /* 跨域读不到 parent 就按原来的路走 */ }
    chrome.windows.getCurrent(function (w) {
      if (chrome.sidePanel && chrome.sidePanel.open && w && w.id != null) {
        chrome.sidePanel.open({ windowId: w.id })
          .then(function () { closeSelf(); })
          .catch(function () { chrome.tabs.create({ url: 'ui/panel.html' }); });
      } else {
        chrome.tabs.create({ url: 'ui/panel.html' });
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      state.tab = tabs[0];
      if (state.tab) $('pageTitle').textContent = state.tab.title || state.tab.url;
      doScan();
    });
    $('scanBtn').addEventListener('click', doScan);
    bindPreview();
    $('centerBtn').addEventListener('click', openCenter);
    $('centerBtn2').addEventListener('click', openCenter);

    /* 进度条走推送：background 的 broadcast() 已带完整 jobs 列表，
       原来「收到 jobsUpdate 再 refreshQueue 拉一次 + 1500ms 轮询」是三重重复。 */
    chrome.runtime.onMessage.addListener(function (msg) {
      if (msg && msg.type === 'jobsUpdate') paintStrip(msg.jobs);
    });
    refreshQueue();
    window.addEventListener('focus', refreshQueue);
  });
})();
