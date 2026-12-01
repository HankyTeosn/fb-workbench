/* 标签管家 v2 · popup */
(function () {
  'use strict';

  /* 被外壳 iframe 嵌进来时，window.close() 是无效的（iframe 不允许自关），
     所以先请外壳关掉弹窗；单独在标签页里打开时再回落到 window.close()。 */
  function closeSelf() {
    try { window.parent.postMessage({ type: 'fb:close' }, '*'); } catch (e) { /* ignore */ }
    try { window.close(); } catch (e) { /* ignore */ }
  }
  var $ = function (id) { return document.getElementById(id); };
  var state = { settings: {}, stats: {}, snapshots: [], recent: [], counts: {} };

  /* 公共库（shared/js） */
  var K = window.FBKit;
  var send = K.sendBg;
  var fmtBytes = K.fmt.bytes;
  var fmtAgo = K.fmt.ago;
  var esc = K.esc;

  function render() {
    var c = state.counts || {};
    $('sAlive').textContent = c.alive == null ? '—' : c.alive;
    $('sSleep').textContent = c.discarded == null ? '—' : c.discarded;
    $('sRecl').textContent = state.stats.reclaimed || 0;
    $('sMem').textContent = fmtBytes(state.stats.bytes || 0);

    $('enabled').checked = state.settings.enabled !== false;
    $('idle').value = String(state.settings.idleMinutes || 30);
    $('keep').value = String(state.settings.keepRecent == null ? 3 : state.settings.keepRecent);
    $('interval').value = String(state.settings.intervalMinutes || 5);
    $('skipAudio').checked = state.settings.skipAudio !== false;
    $('sweepOnSwitch').checked = state.settings.sweepOnSwitch !== false;
    $('whitelist').value = (state.settings.whitelist || []).join('\n');
    $('freezeEnabled').checked = !!state.settings.freezeEnabled;
    $('setPill').textContent = (state.settings.idleMinutes || 30) + ' 分钟 · 保留 ' + (state.settings.keepRecent == null ? 3 : state.settings.keepRecent);

    // 工作集
    var list = $('wsList');
    list.textContent = '';
    $('wsCount').textContent = state.snapshots.length;
    $('wsEmpty').classList.toggle('hidden', state.snapshots.length > 0);
    state.snapshots.forEach(function (s) {
      var el = document.createElement('div');
      el.className = 'ws';
      el.innerHTML =
        '<div class="grow" style="min-width:0"><div class="nm">' + esc(s.name) + '</div>' +
        '<div class="mt">' + s.tabs.length + ' 个标签 · ' + fmtAgo(s.createdAt) + '</div></div>' +
        '<div class="acts">' +
        '<button class="btn btn-sm" data-restore>恢复</button>' +
        '<button class="btn btn-sm btn-ghost" data-del>删</button>' +
        '</div>';
      el.querySelector('[data-restore]').addEventListener('click', function () {
        send({ type: 'restoreSnapshot', id: s.id }).then(function (r) {
          if (r.ok) closeSelf();
        });
      });
      el.querySelector('[data-del]').addEventListener('click', function () {
        send({ type: 'deleteSnapshot', id: s.id }).then(load);
      });
      list.appendChild(el);
    });

    // 最近回收
    var rec = $('recentList');
    rec.textContent = '';
    $('recentEmpty').classList.toggle('hidden', (state.recent || []).length > 0);
    (state.recent || []).forEach(function (r) {
      var el = document.createElement('div');
      el.className = 'rec';
      el.innerHTML = '<span class="dot"></span><span class="t" title="' + esc(r.title) + '">' + esc(r.title || r.url) + '</span>' +
        '<span class="tm">' + fmtAgo(r.at) + '</span>';
      rec.appendChild(el);
    });
  }

  function load() {
    send({ type: 'getState' }).then(function (r) {
      if (!r.ok) return;
      // 合并而不是整体覆盖：后端少返回一个字段时不会把前端结构打空
      state = Object.assign({}, state, r);
      render();
    });
  }

  function saveSettings(patch) {
    var next = Object.assign({}, state.settings, patch);
    state.settings = next;
    send({ type: 'saveSettings', settings: next }).then(load);
  }

  document.addEventListener('DOMContentLoaded', function () {
    load();

    $('enabled').addEventListener('change', function () {
      saveSettings({ enabled: $('enabled').checked });
    });
    $('sweepBtn').addEventListener('click', function () {
      var btn = $('sweepBtn');
      btn.disabled = true;
      btn.textContent = '正在回收…';
      send({ type: 'sweep' }).then(function (r) {
        btn.disabled = false;
        btn.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 8a5 5 0 0 1 8.5-3.5M13 8a5 5 0 0 1-8.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M11.5 2v3h-3M4.5 14v-3h3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>立即回收非活动标签';
        if (r.ok) {
          btn.textContent = '已回收 ' + r.discarded + ' 个标签';
          setTimeout(load, 600);
          setTimeout(function () { location.reload(); }, 1600);
        }
      });
    });
    $('protectBtn').addEventListener('click', function () {
      send({ type: 'protectActive' }).then(function (r) {
        if (r.ok) {
          $('protectBtn').textContent = r.protected ? '已保护（点此取消）' : '保护当前标签';
          $('protectBtn').classList.toggle('btn-primary', !!r.protected);
        }
      });
    });
    $('freezeBtn').addEventListener('click', function () {
      send({ type: 'freezeActive' }).then(function (r) {
        if (r.ok) {
          $('freezeBtn').textContent = '已挂起';
          setTimeout(function () { $('freezeBtn').textContent = '挂起当前标签'; }, 1500);
        } else {
          alert(r.error || '挂起失败');
        }
      });
    });
    $('wsSave').addEventListener('click', function () {
      var name = prompt('工作集名称', '工作集 ' + (state.snapshots.length + 1));
      if (!name) return;
      send({ type: 'saveSnapshot', name: name }).then(load);
    });

    $('setToggle').addEventListener('click', function () {
      var open = $('setBody').classList.toggle('hidden') === false;
      $('setToggle').classList.toggle('open', open);
    });
    $('idle').addEventListener('change', function () { saveSettings({ idleMinutes: parseInt($('idle').value, 10) }); });
    $('keep').addEventListener('change', function () { saveSettings({ keepRecent: parseInt($('keep').value, 10) }); });
    $('interval').addEventListener('change', function () { saveSettings({ intervalMinutes: parseInt($('interval').value, 10) }); });
    $('skipAudio').addEventListener('change', function () { saveSettings({ skipAudio: $('skipAudio').checked }); });
    $('sweepOnSwitch').addEventListener('change', function () { saveSettings({ sweepOnSwitch: $('sweepOnSwitch').checked }); });
    $('whitelist').addEventListener('change', function () {
      var list = $('whitelist').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      saveSettings({ whitelist: list });
    });
    $('freezeEnabled').addEventListener('change', function () {
      /* 挂起走 chrome.tabs.discard，不需要申请任何权限（debugger 也不允许做成可选权限） */
      saveSettings({ freezeEnabled: $('freezeEnabled').checked });
      $('freezeHint').textContent = $('freezeEnabled').checked ? '已开启。用「挂起」把标签的内存放掉，点开时重新加载。' : '';
    });

    /* 统计 / 工作集 / 回收记录改为存储变更推送。
       原来 setInterval(load, 2000) 每 2 秒回一次 getState 并整体重绘，
       popup 开着就一直空转；现在 background 落盘时写 chrome.storage.local，
       这里只认这几个键。注意：正在输入时不能重绘（会丢光标），先挂起再补刷。 */
    var pendingRefresh = false;
    function isTyping() {
      var a = document.activeElement;
      if (!a) return false;
      if (a.tagName === 'TEXTAREA') return true;
      if (a.tagName === 'INPUT') {
        var t = String(a.type || 'text').toLowerCase();
        return t === 'text' || t === 'search' || t === 'number' || t === 'url' || t === 'email';
      }
      return false;
    }
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (!changes['m05.stats'] && !changes['m05.recent'] && !changes['m05.snapshots'] &&
          !changes['m05.settings'] && !changes['m05.timestamps']) return;
      if (isTyping()) { pendingRefresh = true; return; }
      load();
    });
    document.addEventListener('focusout', function () {
      if (!pendingRefresh) return;
      setTimeout(function () {
        if (pendingRefresh && !isTyping()) { pendingRefresh = false; load(); }
      }, 0);
    });
  });
})();
