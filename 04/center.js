/* 下载中心 */
(function () {
  'use strict';
  var h = UI.h, fmt = UI.fmt, toast = UI.toast;
  var $ = function (id) { return document.getElementById(id); };
  var state = { jobs: [], history: [], settings: {} };

  var send = window.FBKit.sendBg;

  function statePill(j) {
    var map = {
      pending: ['pill-line', '排队中'],
      probing: ['pill-brand', '探测中'],
      streaming: ['pill-brand', '抓取分片'],
      saving: ['pill-brand', '写入文件'],
      done: ['pill-ok', '已完成'],
      failed: ['pill-err', '失败'],
      canceled: ['pill-line', '已取消']
    };
    var m = map[j.state] || ['pill-line', j.state];
    return h('span', { class: 'pill ' + m[0], text: m[1] });
  }

  function jobCols(isHistory) {
    return [
      {
        key: 'name', label: '文件 / 来源', width: 'auto',
        render: function (j) {
          return h('div', { class: 'job-name' }, [
            h('span', { class: 'nm', title: j.url || '', text: j.name || j.title || (j.url || '').split('/').pop() }),
            j.kind === 'stream' ? h('span', { class: 'pill pill-violet', text: '流' }) : null
          ]);
        }
      },
      { key: 'host', label: '域名', width: '150px', render: function (j) { return h('span', { class: 'muted truncate', text: j.host || '—' }); } },
      {
        key: 'p', label: '进度', width: '190px',
        render: function (j) {
          var pct = j.progress || 0;
          if (j.state === 'done') pct = 100;
          return h('div', { class: 'progress' }, [
            h('div', { class: 'bar' }, [h('i', { style: { width: pct + '%' } })]),
            h('span', { class: 'pct', text: pct + '%' })
          ]);
        }
      },
      {
        key: 'state', label: '状态', width: '150px',
        render: function (j) {
          return h('div', { class: 'row gap-6' }, [
            statePill(j),
            j.error ? h('span', { class: 'hint truncate', title: j.error, text: j.error.slice(0, 24) }) : null
          ]);
        }
      },
      {
        key: 'time', label: isHistory ? '完成时间' : '创建时间', width: '140px',
        render: function (j) { return h('span', { class: 'muted', text: fmt.time(j.finishedAt || j.createdAt) }); }
      },
      {
        key: 'act', label: '操作', width: '120px',
        render: function (j) {
          var box = h('div', { class: 'acts' });
          var active = ['pending', 'probing', 'streaming', 'saving'].indexOf(j.state) >= 0;
          if (active) {
            box.appendChild(h('button', {
              class: 'btn btn-sm btn-ghost', text: '取消',
              onclick: function () { send({ type: 'cancel', id: j.id }).then(load); }
            }));
          } else {
            box.appendChild(h('button', {
              class: 'btn btn-sm btn-ghost', text: '重试',
              onclick: function () { send({ type: 'retry', id: j.id }).then(load); }
            }));
          }
          return box;
        }
      }
    ];
  }

  var activeTable, histTable;

  function build() {
    activeTable = new UI.VirtualTable($('activeHost'), { columns: jobCols(false), rowHeight: 46, empty: '没有进行中的下载' });
    histTable = new UI.VirtualTable($('histHost'), { columns: jobCols(true), rowHeight: 46, empty: '还没有下载记录' });
  }

  function load() {
    send({ type: 'getState' }).then(function (r) {
      if (!r.ok) return;
      state.jobs = r.jobs || [];
      state.history = r.history || [];
      state.settings = r.settings || {};
      var active = state.jobs.filter(function (j) {
        return ['pending', 'probing', 'streaming', 'saving'].indexOf(j.state) >= 0;
      });
      var finished = state.jobs.filter(function (j) {
        return ['pending', 'probing', 'streaming', 'saving'].indexOf(j.state) < 0;
      });
      $('activeCount').textContent = active.length;
      $('histCount').textContent = state.history.length;
      activeTable.setRows(active);
      histTable.setRows(state.history);
      applySettings();
    });
  }

  function applySettings() {
    var s = state.settings || {};
    if (document.activeElement !== $('tpl')) $('tpl').value = s.template || '{title}-{quality}-{date}';
    $('subfolder').checked = !!s.subfolder;
    $('conc').value = String(s.concurrency || 1);
  }

  function saveSettings() {
    send({
      type: 'setSettings',
      settings: {
        template: $('tpl').value,
        subfolder: $('subfolder').checked,
        concurrency: parseInt($('conc').value, 10) || 1
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    build();
    load();
    /* 下载进度改为事件驱动：background 的 broadcast() 会推 jobsUpdate，
       下面的 onMessage 已在监听，原来的 setInterval(load, 1200) 是纯重复劳动。
       这里只补一个「重新可见时校准」，防止面板挂起期间漏掉广播。 */
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load();
    });

    $('openFolder').addEventListener('click', function () {
      chrome.downloads.showDefaultFolder();
    });
    $('clearHistory').addEventListener('click', function () {
      if (!confirm('清空全部下载历史？（不会删除已下载的文件）')) return;
      send({ type: 'clearHistory' }).then(load);
    });
    $('clearFinished').addEventListener('click', function () {
      send({ type: 'clearFinished' }).then(load);
    });
    $('tpl').addEventListener('change', saveSettings);
    $('subfolder').addEventListener('change', saveSettings);
    $('conc').addEventListener('change', saveSettings);
    document.querySelectorAll('.chip[data-tag]').forEach(function (c) {
      c.addEventListener('click', function () {
        var input = $('tpl');
        var pos = input.selectionStart == null ? input.value.length : input.selectionStart;
        input.value = input.value.slice(0, pos) + c.dataset.tag + input.value.slice(pos);
        input.focus();
        saveSettings();
      });
    });

    chrome.runtime.onMessage.addListener(function (msg) {
      if (msg && msg.type === 'jobsUpdate') load();
    });

    // 右键「扫描本页视频」→ 后台记下 tabId 并打开侧边栏 → 这里直接开扫，不用再回弹窗点一次
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get('m04.pendingScanTabId', function (r) {
        var tabId = r && r['m04.pendingScanTabId'];
        if (tabId == null) return;
        chrome.storage.session.remove('m04.pendingScanTabId');
        send({ type: 'scan', tabId: tabId }).then(function (res) {
          if (res && res.ok) toast('已扫描当前页面，勾选后即可下载', 'ok', 4000);
          else toast('扫描失败：' + ((res && res.error) || '未知原因'), 'err', 5000);
        });
      });
    }
  });
})();
