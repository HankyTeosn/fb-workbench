/* FB 资料库素材下载器 v2 · popup */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var state = { queue: [], settings: null, prefer: 'hd' };

  /* 公共库（shared/js） */
  var K = window.FBKit;
  var send = K.sendBg;
  var fmtSize = K.fmt.size;
  var esc = K.esc;

  var adRecords = [];
  var csvColumns = 'adArchiveId,pageId,pageName,startDate,endDate,isActive,platforms,countries,title,bodies,ctaText,linkUrl,mediaCount,mediaUrls,impressionsText,euTotalReach,spendText,currency,reachEstimate,snapshotUrl'.split(',');
  function csvCell(v) {
    var s = v === undefined || v === null ? '' : Array.isArray(v) ? v.join('\n') : String(v);
    return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function adsCsv(records) {
    return '\uFEFF' + [csvColumns.join(',')].concat(records.map(function (r) {
      return csvColumns.map(function (key) {
        return csvCell(key === 'mediaCount' ? r.media.length : key === 'mediaUrls' ? r.media.map(function (m) { return m.url; }) : r[key]);
      }).join(',');
    })).join('\r\n');
  }
  async function collectAds() {
    try {
      var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      var tab = tabs[0];
      if (!tab || !/^https:\/\/(www\.)?facebook\.com\/ads\/library/.test(tab.url || '')) throw new Error('切换到广告资料库页面后采集');
      var r = await K.sendTab(tab.id, { __m: 'm03', type: 'collectPage' });
      if (!r || !r.ok) throw new Error('刷新广告资料库页面，再滚动加载');
      adRecords = r.records || [];
      var videos = adRecords.filter(function (x) { return x.media.some(function (m) { return m.type === 'video'; }); }).length;
      var images = adRecords.filter(function (x) { return x.media.some(function (m) { return m.type === 'image'; }); }).length;
      $('adStats').textContent = '已采集 ' + adRecords.length + ' 条（视频 ' + videos + ' / 图片 ' + images + '）';
      $('adHint').textContent = adRecords.length ? '已读取本页已加载的广告；轮播可同时计入视频和图片。' : '到广告资料库页面滚动一下，让它自己加载';
      return adRecords;
    } catch (e) {
      adRecords = [];
      $('adStats').textContent = '已采集 0 条（视频 0 / 图片 0）';
      $('adHint').textContent = e.message;
      return [];
    }
  }
  async function exportAds(format) {
    var records = await collectAds();
    if (!records.length) return;
    var blob = new Blob([format === 'csv' ? adsCsv(records) : JSON.stringify(records, null, 2)],
      { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    try {
      await chrome.downloads.download({ url: url, filename: 'fb-ads-' + new Date().toISOString().slice(0, 10) + '.' + format, saveAs: true });
      $('adHint').textContent = '曝光/花费/覆盖只有政治与议题类广告才有，euTotalReach 只有欧盟广告才有；普通商业广告这几列一律为空，不补值。';
    } catch (e) { $('adHint').textContent = '导出未完成：' + e.message; }
    finally { setTimeout(function () { URL.revokeObjectURL(url); }, 60000); }
  }

  function render() {
    var q = state.queue;
    var active = q.filter(function (x) { return x.state === 'running' || x.state === 'pending'; }).length;
    var done = q.filter(function (x) { return x.state === 'done'; }).length;
    var failed = q.filter(function (x) { return x.state === 'failed'; }).length;

    var pill = $('statPill');
    if (!q.length) {
      pill.className = 'pill pill-line';
      pill.textContent = '空闲';
    } else if (active) {
      pill.className = 'pill pill-brand';
      pill.textContent = active + ' 进行中';
    } else if (failed) {
      pill.className = 'pill pill-err';
      pill.textContent = failed + ' 失败';
    } else {
      pill.className = 'pill pill-ok';
      pill.textContent = done + ' 已完成';
    }

    var list = $('qList');
    list.textContent = '';
    $('qEmpty').classList.toggle('hidden', q.length > 0);
    q.slice().reverse().slice(0, 8).forEach(function (it) {
      /* 完成的就画满：total 是 HEAD 报的，跟实际字节数经常对不上，
         按 bytes/total 算会出现「已完成 87%」。下载中心那边也是这么做的。 */
      var pct = it.state === 'done' ? 100 : (it.total ? Math.min(100, Math.round(it.bytes / it.total * 100)) : 0);
      var txt = it.state === 'done' ? '已完成'
        : it.state === 'failed' ? ('失败 · ' + (it.error || ''))
          : it.state === 'running' ? (it.total ? fmtSize(it.bytes) + ' / ' + fmtSize(it.total) : (fmtSize(it.bytes) || '下载中'))
            : it.state === 'canceled' ? '已取消' : '排队中';
      var el = document.createElement('div');
      el.className = 'q ' + it.state;
      el.innerHTML =
        '<div class="q-top"><span class="q-name" title="' + esc(it.filename || it.page) + '">' + esc(it.filename || it.page) + '</span></div>' +
        '<div class="q-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="q-meta"><span>' + esc(txt) + '</span><span>' + esc(it.quality || '') + '</span></div>';
      list.appendChild(el);
    });
  }

  function load() {
    send({ type: 'getQueue' }).then(function (r) {
      if (!r.ok) return;
      state.queue = r.queue || [];
      state.settings = r.settings || {};
      applySettings();
      render();
    });
  }

  function applySettings() {
    var s = state.settings || {};
    $('tpl').value = s.template || '{page}-{quality}-{date}';
    $('subfolder').checked = s.subfolder !== false;
    $('conc').value = String(s.concurrency || 2);
    state.prefer = s.prefer || 'hd';
    Array.prototype.forEach.call($('preferSeg').children, function (b) {
      b.classList.toggle('on', b.dataset.p === state.prefer);
    });
  }

  function save() {
    send({
      type: 'setSettings',
      settings: {
        template: $('tpl').value || '{page}-{quality}-{date}',
        subfolder: $('subfolder').checked,
        /* 夹在 1..10：输 0 或负数会让后台算不出槽位，队列就永远不动了 */
        concurrency: Math.min(10, Math.max(1, parseInt($('conc').value, 10) || 2)),
        prefer: state.prefer
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    load();
    collectAds();
    $('collectAds').addEventListener('click', collectAds);
    $('exportCsv').addEventListener('click', function () { exportAds('csv'); });
    $('exportJson').addEventListener('click', function () { exportAds('json'); });

    /* 队列改为推送：background 每次状态变化都会广播 queueUpdate，
       原来这里 setInterval(load, 1000) 相当于每秒发一次消息 + 重绘整个列表。
       广播里已带完整队列，直接落状态即可，不必再回一次 getQueue。 */
    chrome.runtime.onMessage.addListener(function (msg) {
      if (!msg || msg.type !== 'queueUpdate') return;
      state.queue = msg.queue || [];
      render();
    });
    /* 兜底：popup 被挂起或广播丢失时，重新可见就拉一次 */
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load();
    });

    $('tpl').addEventListener('input', save);
    $('subfolder').addEventListener('change', save);
    $('conc').addEventListener('change', save);
    $('preferSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-p]');
      if (!b) return;
      state.prefer = b.dataset.p;
      Array.prototype.forEach.call($('preferSeg').children, function (x) { x.classList.toggle('on', x === b); });
      save();
    });
    $('retry').addEventListener('click', function () {
      send({ type: 'retryFailed' }).then(load);
    });
    $('clear').addEventListener('click', function () {
      send({ type: 'clearDone' }).then(load);
    });
    $('go').addEventListener('click', function () {
      chrome.tabs.create({ url: 'https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&media_type=video' });
    });
    document.querySelectorAll('.chip[data-tag]').forEach(function (c) {
      c.addEventListener('click', function () {
        var input = $('tpl');
        var tag = c.dataset.tag;
        var pos = input.selectionStart == null ? input.value.length : input.selectionStart;
        input.value = input.value.slice(0, pos) + tag + input.value.slice(pos);
        input.focus();
        input.selectionStart = input.selectionEnd = pos + tag.length;
        save();
      });
    });
  });
})();
