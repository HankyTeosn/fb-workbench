/* FB 列布局同步器 v2 · popup */
(function () {
  'use strict';
  /* 构建标记：真机排查用，能一眼看出页面加载的是不是这份源码 */
  window.__m02Build = 'preset-sync-1';

  /* 被外壳 iframe 嵌进来时，window.close() 是无效的（iframe 不允许自关），
     所以先请外壳关掉弹窗；单独在标签页里打开时再回落到 window.close()。 */
  function closeSelf() {
    try { window.parent.postMessage({ type: 'fb:close' }, '*'); } catch (e) { /* ignore */ }
    try { window.close(); } catch (e) { /* ignore */ }
  }
  var $ = function (id) { return document.getElementById(id); };
  var state = { tabId: null, ping: null, capture: null, templates: [], pending: null };
  var batch = { tpl: null, accounts: [], sel: {}, job: null, view: 'pick' };
  var modalMode = 'apply';   // apply | pick | job | help

  var ADSMANAGER = /adsmanager/i;

  /* 公共库（shared/js）：toast / 消息 / 格式化统一走 FBKit */
  var K = window.FBKit;
  var toast = K.toast;
  var fmtTime = K.fmt.time;
  var escapeHtml = K.esc;

  function send(type, extra, opts) {
    const tabId = type === 'batchCancel' && batch.jobTabId ? batch.jobTabId : state.tabId;
    return K.sendTab(tabId, Object.assign({ type: type }, extra || {}), opts);
  }

  function colCount(preset) { return (preset && preset.columns ? preset.columns.length : 0); }
  function metricCount(t) { return (t.customMetrics || []).length; }

  /* 找要操作的那个 Ads Manager 标签页。
     侧边栏是常驻的：用户把侧边栏开着，再切到别的标签去看别的东西时，
     `active:true` 拿到的就不是 Ads Manager 了，后面每条消息都发错地方。
     所以先在整窗里找 url 命中的，再退回当前活动标签。 */
  function pickTab(cb) {
    chrome.tabs.query({}, function (all) {
      var hits = (all || []).filter(function (t) {
        return t && t.id != null && t.url && ADSMANAGER.test(t.url);
      });
      if (hits.length) {
        chrome.tabs.query({ active: true, currentWindow: true }, function (act) {
          var a = (act || [])[0];
          var hit = null;
          if (a) {
            for (var i = 0; i < hits.length; i++) { if (hits[i].id === a.id) { hit = hits[i]; break; } }
          }
          cb(hit || hits[0]);
        });
        return;
      }
      chrome.tabs.query({ active: true, currentWindow: true }, function (act) {
        cb((act || [])[0] || null);
      });
    });
  }

  function init() {
    pickTab(function (tab) {
      state.tabId = tab && tab.id;
      var onPage = tab && tab.url && ADSMANAGER.test(tab.url);
      $('offPage').classList.toggle('hidden', !!onPage);
      if (!onPage) {
        $('connPill').innerHTML = '<span class="dot" style="background:#C6CCD6"></span>未在 Ads Manager';
        $('curPreset').innerHTML = '<div class="empty-mini">打开 Ads Manager 后回来，这里会显示当前账户正在用的列预设。</div>';
        loadTemplates();
        return;
      }
      pingAndLoad();
      syncBatch();
    });
  }

  function pingAndLoad() {
    send('ping').then(function (r) {
      state.ping = r;
      if (!r.ok) {
        $('connPill').className = 'pill pill-err';
        $('connPill').innerHTML = '<span class="dot"></span>未连接';
        $('curPreset').innerHTML = '<div class="empty-mini">' + (r.error || '无法连接页面') + '<br>请刷新 Ads Manager 页面后重试。</div>';
        $('dErr').classList.remove('hidden');
        $('dErr').textContent = r.error || '';
        loadTemplates();
        return;
      }
      $('connPill').className = 'pill ' + (r.hasToken ? 'pill-ok' : 'pill-warn');
      $('connPill').innerHTML = '<span class="dot"></span>' + (r.hasToken ? '已连接' : '无令牌');
      $('acct').textContent = r.accountId ? 'act_' + r.accountId : '—';
      $('dAcct').textContent = r.accountId ? 'act_' + r.accountId : '—';
      $('dVer').textContent = r.version || '待探测';
      $('dToken').textContent = r.hasToken ? '已获取' : '缺失';
      if (!r.hasToken) {
        $('dErr').classList.remove('hidden');
        $('dErr').textContent = '未获取到页面访问令牌。刷新 Ads Manager 页面（F5）后再打开本弹窗。';
      }
      loadCurrent();
      loadTemplates();
    });
  }

  function loadCurrent() {
    $('curPreset').innerHTML = '<div class="empty-mini">正在读取当前布局…</div>';
    send('capture').then(function (r) {
      if (!r.ok) {
        $('curPreset').innerHTML = '<div class="empty-mini">' + (r.error || '读取失败') + '</div>';
        $('saveBtn').disabled = true;
        $('dErr').classList.remove('hidden');
        $('dErr').textContent = r.error || '';
        $('diagPill').className = 'pill pill-err';
        $('diagPill').textContent = '有错误';
        return;
      }
      state.capture = r;
      $('dVer').textContent = r.version || '—';
      $('dErr').classList.add('hidden');
      $('diagPill').className = 'pill pill-ok';
      $('diagPill').textContent = '正常';
      var cols = colCount(r.preset);
      $('curPreset').innerHTML =
        '<div class="pname">' +
        '<svg viewBox="0 0 16 16" width="13" height="13" style="color:var(--brand)"><rect x="2.5" y="3.5" width="11" height="9" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 7h11M7 3.5v9" stroke="currentColor" stroke-width="1.4"/></svg>' +
        escapeHtml(r.preset.name || '未命名预设') + '</div>' +
        '<div class="pmeta">' + cols + ' 列 · ' + (r.customMetrics || []).length + ' 个自定义指标 · ' +
        (r.presets ? r.presets.length : 1) + ' 个预设可选</div>';
      $('saveBtn').disabled = false;
      if (!$('tplName').value) $('tplName').value = r.preset.name || '';
      $('dLast').textContent = '读取成功 ' + fmtTime(Date.now());
    });
  }

  /* ---------------- 模板 ---------------- */
  function loadTemplates() {
    chrome.storage.local.get(['m02.layoutTemplates'], function (r) {
      state.templates = r['m02.layoutTemplates'] || [];
      /* 卡片名（t.name）和真正建到户里的预设名（t.preset.name）以前是两套：
         导入或重命名只改前者，结果户里建的还是老名字，查重也按老名字查，
         明明换了「9527」还一直报「已有同名预设 123」。这里统一按卡片名走。 */
      var fixed = false;
      state.templates.forEach(function (t) {
        if (t && t.preset && t.name && t.preset.name !== t.name) {
          t.preset.name = t.name;
          fixed = true;
        }
      });
      if (fixed) saveTemplates();
      renderTemplates();
    });
  }

  function saveTemplates() {
    chrome.storage.local.set({ 'm02.layoutTemplates': state.templates });
  }

  function renderTemplates() {
    var list = $('tplList');
    list.textContent = '';
    $('tplCount').textContent = state.templates.length;
    $('tplEmpty').classList.toggle('hidden', state.templates.length > 0);
    state.templates.slice().sort(function (a, b) { return b.savedAt - a.savedAt; }).forEach(function (t) {
      var el = document.createElement('div');
      el.className = 'tpl';
      el.innerHTML =
        '<div class="t-hd">' +
        '<span class="t-name" title="' + escapeHtml(t.name) + '">' + escapeHtml(t.name) + '</span>' +
        '<span class="pill pill-line">' + colCount(t.preset) + ' 列</span>' +
        (metricCount(t) ? '<span class="pill pill-violet">' + metricCount(t) + ' 指标</span>' : '') +
        '</div>' +
        '<div class="t-meta">来自 act_' + escapeHtml(String(t.accountId || '?')) + ' · ' + fmtTime(t.savedAt) + '</div>' +
        '<div class="t-acts">' +
        '<button class="btn btn-sm btn-primary" data-act="apply">导入到当前账户</button>' +
        '<button class="btn btn-sm btn-batch" data-act="applyAll">批量应用到所有户</button>' +
        '</div>' +
        '<div class="t-acts t-acts-sub">' +
        '<button class="btn btn-sm" data-act="rename">重命名</button>' +
        '<button class="btn btn-sm" data-act="export" title="导出 JSON">导出</button>' +
        '<button class="btn btn-sm btn-danger" data-act="del" title="删除">删除</button>' +
        '</div>';
      el.querySelector('[data-act="apply"]').addEventListener('click', function () { startApply(t); });
      el.querySelector('[data-act="applyAll"]').addEventListener('click', function () { startBatch(t); });
      el.querySelector('[data-act="rename"]').addEventListener('click', function () {
        var name = prompt('模板名称', t.name);
        if (!name) return;
        t.name = name;
        /* 预设名跟着改：不然户里建的还是旧名字，查重也按旧名字查，白改 */
        if (t.preset) t.preset.name = name;
        saveTemplates();
        renderTemplates();
      });
      el.querySelector('[data-act="export"]').addEventListener('click', function () {
        var data = JSON.stringify({ type: 'fb-layout-template', version: 2, template: t }, null, 2);
        var blob = new Blob([data], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = t.name.replace(/[\\/:*?"<>|]/g, '_') + '.layout.json';
        // 必须先入 DOM 再 click，否则部分环境不触发下载
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      });
      el.querySelector('[data-act="del"]').addEventListener('click', function () {
        if (!confirm('删除模板「' + t.name + '」？')) return;
        state.templates = state.templates.filter(function (x) { return x !== t; });
        saveTemplates();
        renderTemplates();
      });
      list.appendChild(el);
    });
  }

  /* ---------------- 保存 ---------------- */
  function saveCurrent() {
    if (!state.capture) return;
    var name = ($('tplName').value || '').trim() || (state.capture.preset.name || '未命名模板');
    var preset = Object.assign({}, state.capture.preset);
    /* 深一层的 name 也要跟模板名一致：查重和建预设都按 preset.name 走 */
    preset.name = name;
    var t = {
      id: 'tpl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: name,
      preset: preset,
      customMetrics: state.capture.customMetrics || [],
      accountId: state.capture.accountId,
      savedAt: Date.now()
    };
    state.templates.push(t);
    saveTemplates();
    renderTemplates();
    toast('已保存模板「' + name + '」', 'ok');
  }

  /* ---------------- 导入（含差异预览） ---------------- */
  function startApply(tpl) {
    if (!state.tabId) return;
    modalMode = 'apply';
    $('mTitle').textContent = '导入前确认';
    $('mBody').innerHTML = '<div class="empty-mini">正在读取目标账户当前布局…</div>';
    $('modal').classList.remove('hidden');
    $('mOk').classList.remove('hidden');
    $('mOk').textContent = '确认导入并刷新';
    $('mOk').disabled = true;
    $('mStop').classList.add('hidden');
    $('mCancel').classList.remove('hidden');
    $('mCancel').textContent = '取消';

    send('probe').then(function (r) {
      if (!r.ok) {
        $('mBody').innerHTML = '<div class="note note-err">' + escapeHtml(r.error || '读取目标账户失败') + '</div>';
        return;
      }
      var target = (r.current && r.current.columns) || [];
      var src = (tpl.preset.columns || []).map(function (c) { return c.column_id; }).filter(Boolean);
      var srcSet = {}, tgtSet = {};
      src.forEach(function (c) { srcSet[c] = 1; });
      target.forEach(function (c) { tgtSet[c] = 1; });
      var added = src.filter(function (c) { return !tgtSet[c]; });
      var missing = target.filter(function (c) { return !srcSet[c]; });
      var same = src.filter(function (c) { return tgtSet[c]; }).length;

      var total = Math.max(1, same + added.length + missing.length);
      var pctSame = (same / total * 100).toFixed(0);
      var pctAdd = (added.length / total * 100).toFixed(0);
      var pctMiss = (missing.length / total * 100).toFixed(0);

      var html = '';
      html += '<div class="note note-brand" style="margin-bottom:10px">目标账户：act_' + escapeHtml(r.accountId || '?') +
        ' · 当前预设：' + escapeHtml((r.current && r.current.name) || '无') + '</div>';
      html += '<div class="diff-row"><span class="grow">相同列</span><b class="num">' + same + '</b></div>';
      html += '<div class="diff-row"><span class="grow">导入后新增</span><b class="num" style="color:var(--ok)">+' + added.length + '</b></div>';
      html += '<div class="diff-row"><span class="grow">目标账户有、模板没有</span><b class="num" style="color:var(--warn)">-' + missing.length + '</b></div>';
      html += '<div class="diff-row"><div class="bar">' +
        '<i class="same" style="width:' + pctSame + '%"></i>' +
        '<i class="add" style="width:' + pctAdd + '%"></i>' +
        '<i class="miss" style="width:' + pctMiss + '%"></i>' +
        '</div></div>';
      html += '<div class="diff-legend">' +
        '<span><i style="background:var(--brand)"></i>相同</span>' +
        '<span><i style="background:var(--ok)"></i>新增</span>' +
        '<span><i style="background:var(--warn)"></i>缺失</span></div>';

      if (added.length) {
        html += '<div style="margin-top:12px"><div class="hint" style="margin-bottom:4px">将新增的列（前 10 个）</div><div class="cols-list">' +
          added.slice(0, 10).map(escapeHtml).join('、') + (added.length > 10 ? ' …' : '') + '</div></div>';
      }
      if (missing.length) {
        html += '<div style="margin-top:10px"><div class="hint" style="margin-bottom:4px">导入后目标账户会失去的列（前 10 个）</div><div class="cols-list">' +
          missing.slice(0, 10).map(escapeHtml).join('、') + (missing.length > 10 ? ' …' : '') + '</div></div>';
      }
      if (metricCount(tpl)) {
        html += '<div class="note note-warn" style="margin-top:12px">模板含 ' + metricCount(tpl) +
          ' 个自定义指标，导入时会在目标账户重建同名同公式的指标并替换引用，可能多等几秒。</div>';
      }
      html += '<div class="note" style="margin-top:10px">导入后页面会自动刷新并套用新布局。</div>';

      /* 目标户已经有同名预设：先说清楚，别让用户以为点了没反应 */
      var wantName = String(tpl.name || '').trim().toLowerCase();
      var dups = (r.presets || []).filter(function (p) {
        return String(p.name || '').trim().toLowerCase() === wantName;
      });
      if (dups.length) {
        html = '<div class="note note-warn" style="margin-bottom:10px">这个户里已经有 ' + dups.length +
          ' 份同名预设「' + escapeHtml(tpl.name) + '」。默认不再新建，避免又堆一个重复的。</div>' + html;
        modalMode = 'applyForce';
        $('mOk').textContent = '仍然新建一份';
      }

      $('mBody').innerHTML = html;
      $('mOk').disabled = false;
      state.pending = tpl;
    });
  }

  function doApply(force) {
    if (!state.pending) return;
    var tpl = state.pending;
    $('mOk').disabled = true;
    $('mOk').textContent = '正在导入…';
    $('mBody').innerHTML = '<div class="empty-mini">正在创建预设' + (metricCount(tpl) ? '与自定义指标' : '') + '…请勿关闭页面。</div>';
    send('apply', { template: { preset: tpl.preset, customMetrics: tpl.customMetrics }, force: !!force }).then(function (r) {
      $('mOk').textContent = '确认导入并刷新';
      if (r.ok && r.skipped) {
        modalMode = 'applyForce';
        $('mBody').innerHTML = '<div class="note note-warn">这个户里已经有一份同名预设「' +
          escapeHtml(tpl.name) + '」，这次没有再建一份，避免又堆一个重复的。</div>' +
          '<div class="note mt-8">要么就这么用现有的那份（关掉窗口即可），要么点下面「仍然新建一份」强行再加一个。</div>';
        $('mOk').textContent = '仍然新建一份';
        $('mOk').disabled = false;
        return;
      }
      if (!r.ok) {
        $('mBody').innerHTML = '<div class="note note-err">' + escapeHtml(r.error || '导入失败') +
          (r.code === 'NO_TOKEN' ? '<br>请刷新 Ads Manager 页面后重试。' : '') + '</div>';
        $('mOk').disabled = false;
        $('diagPill').className = 'pill pill-err';
        $('diagPill').textContent = '有错误';
        $('dErr').classList.remove('hidden');
        $('dErr').textContent = r.error || '';
        return;
      }
      $('mBody').innerHTML = '<div class="note note-ok">导入成功' +
        (r.metricsCreated ? '（已处理 ' + r.metricsCreated + ' 个自定义指标）' : '') +
        '。页面将在 1 秒后刷新并套用布局。</div>';
      $('dLast').textContent = '导入成功 ' + fmtTime(Date.now());
      setTimeout(closeSelf, 1400);
    });
  }

  /* ---------------- 批量应用到所有账户 ---------------- */
  var JOB_STATE_TEXT = {
    pending: '排队中', checking: '检测中', queued: '待同步',
    running: '进行中', ok: '成功', fail: '失败', skipped: '已跳过'
  };
  var JOB_STATE_PILL = {
    pending: 'pill-line', checking: 'pill-brand', queued: 'pill-line',
    running: 'pill-brand', ok: 'pill-ok', fail: 'pill-err', skipped: 'pill-line'
  };

  function startBatch(tpl) {
    batch.tpl = tpl;
    batch.view = 'pick';
    batch.sel = {};
    modalMode = 'pick';
    $('mTitle').textContent = '批量应用到所有账户';
    $('mBody').innerHTML = '<div class="empty-mini">正在获取账号列表…</div>';
    $('modal').classList.remove('hidden');
    $('mOk').classList.remove('hidden');
    $('mOk').textContent = '开始应用';
    $('mOk').disabled = true;
    $('mStop').classList.add('hidden');
    $('mCancel').classList.remove('hidden');
    $('mCancel').textContent = '取消';

    // 已经在跑的任务优先显示进度，避免重复启动
    send('batchStatus', {}, { timeout: 15000 }).then(function (s) {
      if (s && s.ok && s.job && s.job.state === 'running') {
        batch.view = 'job';
        renderJob(s.job);
        return;
      }
      loadPickList();
    });
  }

  function loadPickList() {
    send('listAccounts', {}, { timeout: 120000 }).then(function (r) {
      if (!r.ok) {
        modalMode = 'info';
        $('mBody').innerHTML = '<div class="note note-err">' + escapeHtml(r.error || '获取账号列表失败') +
          (r.code === 'NO_TOKEN' ? '<br>请刷新 Ads Manager 页面后重试。' : '') + '</div>';
        $('mOk').textContent = '关闭';
        $('mOk').disabled = false;
        return;
      }
      if (!r.accounts || !r.accounts.length) {
        modalMode = 'info';
        $('mBody').innerHTML = '<div class="note note-warn">没取到任何广告账户。可能是令牌权限不足，或当前账号下没有可见的户。</div>';
        $('mOk').textContent = '关闭';
        $('mOk').disabled = false;
        return;
      }
      renderPick(r);
    });
  }

  function renderPick(res) {
    batch.accounts = res.accounts || [];
    batch.current = res.current;
    batch.accounts.forEach(function (a) { if (a.active) batch.sel[a.id] = 1; });

    var html = '';
    html += '<div class="note note-brand" style="margin-bottom:8px">模板：<b>' + escapeHtml(batch.tpl.name) + '</b> · ' +
      colCount(batch.tpl.preset) + ' 列' +
      (metricCount(batch.tpl) ? ' · ' + metricCount(batch.tpl) + ' 个自定义指标' : '') + '</div>';
    html += '<div class="pick-toolbar">' +
      '<span class="hint">共 <b id="pickTotal">' + batch.accounts.length + '</b> 个账户</span>' +
      '<span class="grow"></span>' +
      '<button class="btn btn-sm" data-pick="active">只选正常户</button>' +
      '<button class="btn btn-sm" data-pick="all">全选</button>' +
      '<button class="btn btn-sm" data-pick="none">全不选</button>' +
      '</div>';
    html += '<div class="pick-list">' + batch.accounts.map(function (a) {
      var cls = 'acc' + (a.id === batch.current ? ' is-cur' : '');
      return '<label class="' + cls + '">' +
        '<input type="checkbox" data-id="' + escapeHtml(a.id) + '"' + (batch.sel[a.id] ? ' checked' : '') + '>' +
        '<span class="a-name grow" title="' + escapeHtml(a.name) + '">' + escapeHtml(a.name) + '</span>' +
        '<span class="a-id">' + escapeHtml(a.id) + '</span>' +
        '<span class="pill ' + (a.active ? 'pill-ok' : 'pill-line') + '">' + escapeHtml(a.statusLabel) + '</span>' +
        '</label>';
    }).join('') + '</div>';
    html += '<label class="row gap-6 mt-8" style="font-size:11.5px;cursor:pointer">' +
      '<input type="checkbox" id="skipExist" checked style="accent-color:var(--brand)">' +
      '<span>跳过已有同名预设的户（推荐，避免户里堆一堆重复布局）</span></label>';
    html += '<label class="row gap-6 mt-6" style="font-size:11.5px;cursor:pointer">' +
      '<input type="checkbox" id="reloadCur" style="accent-color:var(--brand)">' +
      '<span>完成后把当前账户也切到该预设（会刷新页面）</span></label>';
    html += '<div class="note note-warn mt-8">勾了「跳过同名」的会先并发查一遍各户现有的列预设，名字一样当场就不建了——不会像以前那样跑到一半才发现该跳过。没同名的才真正开始写，写入也并发跑（接口有频率限制，别中途关掉 Ads Manager 标签页）。</div>';

    $('mBody').innerHTML = html;
    $('mOk').disabled = false;

    $('mBody').querySelectorAll('[data-pick]').forEach(function (b) {
      b.addEventListener('click', function () {
        var mode = b.getAttribute('data-pick');
        batch.sel = {};
        batch.accounts.forEach(function (a) {
          if (mode === 'all' || (mode === 'active' && a.active)) batch.sel[a.id] = 1;
        });
        $('mBody').querySelectorAll('input[data-id]').forEach(function (cb) {
          cb.checked = !!batch.sel[cb.getAttribute('data-id')];
        });
      });
    });
    $('mBody').querySelectorAll('input[data-id]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        var id = cb.getAttribute('data-id');
        if (cb.checked) batch.sel[id] = 1; else delete batch.sel[id];
      });
    });
  }

  function runBatch() {
    var picks = batch.accounts.filter(function (a) { return batch.sel[a.id]; })
      .map(function (a) { return { id: a.id, name: a.name }; });
    if (!picks.length) { toast('至少选一个账户', 'err'); return; }
    var reloadCur = $('reloadCur') && $('reloadCur').checked;
    var skipExist = $('skipExist') ? $('skipExist').checked : true;

    $('mOk').disabled = true;
    $('mOk').textContent = '正在应用…';
    $('mBody').innerHTML = '<div class="empty-mini">正在启动批量任务…</div>';

    send('applyAll', {
      accounts: picks,
      reloadCurrent: reloadCur,
      skipIfExists: skipExist,
      template: { preset: batch.tpl.preset, customMetrics: batch.tpl.customMetrics }
    }).then(function (r) {
      if (!r.ok) {
        modalMode = 'info';
        $('mBody').innerHTML = '<div class="note note-err">' + escapeHtml(r.error || '启动失败') + '</div>';
        $('mOk').disabled = false;
        $('mOk').textContent = '关闭';
        return;
      }
      batch.view = 'job';
      syncBatch();
    });
  }

  function renderJob(job) {
    batch.job = job;
    modalMode = 'job';
    var total = (job.accounts || []).length;
    var done = Math.min(job.doneCount || 0, total);
    var ok = 0, fail = 0, dup = 0, cancelled = 0;
    (job.accounts || []).forEach(function (a) {
      if (a.state === 'ok') ok++;
      else if (a.state === 'fail') fail++;
      else if (a.state === 'skipped') {
        // skipKind 才是准的：dup=本来就有同名预设（没动），cancelled=没轮到就停了，closed=页面关了
        var kind = a.skipKind || (/已有同名预设/.test(a.reason || '') ? 'dup' : (a.reason ? 'closed' : 'cancelled'));
        if (kind === 'dup') dup++; else cancelled++;
      }
    });
    var running = job.state === 'running';
    var pct = Math.round(done / Math.max(1, total) * 100);

    $('mTitle').textContent = running ? '批量应用进行中'
      : (job.state === 'cancelled' ? '已停止'
        : (job.state === 'interrupted' ? '任务被中断' : '批量应用完成'));
    var html = '';
    html += '<div class="row gap-6" style="font-size:12px">' +
      '<span class="grow">已处理 <b>' + done + '</b> / ' + total + '</span>' +
      '<span class="pill pill-ok">成功 ' + ok + '</span>' +
      (dup ? '<span class="pill pill-line">跳过 ' + dup + '</span>' : '') +
      (fail ? '<span class="pill pill-err">失败 ' + fail + '</span>' : '') + '</div>';
    html += '<div class="prog"><i class="' + (running ? '' : 'done') + '" style="width:' + pct + '%"></i></div>';

    html += '<div class="job-list">' + (job.accounts || []).map(function (a) {
      var st = a.state || 'pending';
      return '<div class="job state-' + st + '">' +
        '<span class="j-name grow" title="' + escapeHtml(a.name + ' · act_' + a.id) + '">' +
        '<span class="n">' + escapeHtml(a.name) + '<span class="a-id"> · ' + escapeHtml(a.id) + '</span></span>' +
        (st === 'fail' && a.error ? '<span class="j-err" title="' + escapeHtml(a.error) + '">' + escapeHtml(a.error) + '</span>' : '') +
        (st === 'skipped' && a.reason ? '<span class="j-err" title="' + escapeHtml(a.reason) + '">' + escapeHtml(a.reason) + '</span>' : '') +
        '</span>' +
        '<span class="pill ' + (JOB_STATE_PILL[st] || 'pill-line') + '">' + (JOB_STATE_TEXT[st] || st) + '</span>' +
        '</div>';
    }).join('') + '</div>';

    if (!running) {
      var parts = [];
      if (ok) parts.push(ok + ' 个账户已套用该布局');
      if (dup) parts.push(dup + ' 个已有同名预设、跳过没动');
      if (cancelled) parts.push(cancelled + ' 个没跑到就停了');
      if (fail) parts.push(fail + ' 个失败（鼠标放上去看原因）');
      html += '<div class="note ' + (fail ? 'note-warn' : 'note-ok') + ' mt-8">' +
        (parts.length ? parts.join('；') + '。' : '没有需要处理的账户。') + '</div>';
    }

    $('mBody').innerHTML = html;
    // 跑着的时候只留「停止 / 关闭」，跑完只留一个「关闭」，避免两个一样的按钮
    $('mOk').classList.toggle('hidden', running);
    $('mOk').textContent = '关闭';
    $('mOk').disabled = false;
    $('mStop').classList.toggle('hidden', !running);
    $('mCancel').classList.toggle('hidden', !running);
    $('mCancel').textContent = '关闭';
  }

  function updateBanner(job) {
    var running = job && job.state === 'running';
    $('batchBanner').classList.toggle('hidden', !running);
    if (!running) return;
    var total = (job.accounts || []).length;
    var ok = 0, dup = 0;
    (job.accounts || []).forEach(function (a) { if (a.state === 'ok') ok++; if (a.state === 'skipped' && a.skipKind === 'dup') dup++; });
    $('batchBannerText').textContent = '批量应用 ' + (job.doneCount || 0) + '/' + total + ' · 成功 ' + ok + (dup ? ' · 跳过 ' + dup : '');
  }

  // 从页面读取任务状态（页面是任务的真正执行者，popup 只负责显示）
  function syncBatch() {
    if (!state.tabId) return;
    send('batchStatus', {}, { timeout: 15000 }).then(function (r) {
      if (!r.ok) return;
      state.batchKey = r.batchKey;
      state.batchOwner = r.batchOwner;
      if (r.job) batch.jobTabId = state.tabId;
      updateBanner(r.job);
      if (batch.view === 'job' && r.job) renderJob(r.job);
    });
  }

  function closeModal() {
    $('modal').classList.add('hidden');
    if (modalMode === 'job' && batch.job && batch.job.state === 'running') {
      toast('任务在页面后台继续跑，可点顶部提示条查看进度', 'ok');
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    init();
    $('saveBtn').addEventListener('click', saveCurrent);
    $('refresh').addEventListener('click', pingAndLoad);
    $('mClose').addEventListener('click', closeModal);
    $('mCancel').addEventListener('click', closeModal);
    $('mOk').addEventListener('click', function () {
      if (modalMode === 'pick') return runBatch();
      if (modalMode === 'job') return closeModal();
      if (modalMode === 'apply') return doApply();
      if (modalMode === 'applyForce') return doApply(true);
      closeModal();
    });
    $('mStop').addEventListener('click', function () {
      $('mStop').disabled = true;
      $('mStop').textContent = '正在停止…';
      send('batchCancel', { owner: batch.job && batch.job.owner || state.batchOwner }, { timeout: 15000 }).then(function (r) {
        toast(r.ok ? '已请求停止，当前这个户跑完就停' : (r.error || '停止失败'), r.ok ? 'ok' : 'err');
        setTimeout(function () {
          $('mStop').disabled = false;
          $('mStop').textContent = '停止';
        }, 3000);
      });
    });
    $('batchBanner').addEventListener('click', function () {
      modalMode = 'job';
      batch.view = 'job';
      $('modal').classList.remove('hidden');
      $('mOk').classList.remove('hidden');
      syncBatch();
    });
    // 页面把任务进度写进 storage，popup 只做展示，关掉弹窗任务也不中断
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !state.batchKey || !changes[state.batchKey]) return;
      var job = changes[state.batchKey].newValue;
      updateBanner(job);
      if (modalMode === 'job' && job) {
        $('modal').classList.remove('hidden');
        renderJob(job);
      }
    });
    $('diagToggle').addEventListener('click', function () {
      var open = $('diagBody').classList.toggle('hidden') === false;
      $('diagToggle').classList.toggle('open', open);
    });
    $('ioBtn').addEventListener('click', function () {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = function () {
        var f = input.files[0];
        if (!f) return;
        var fr = new FileReader();
        fr.onload = function () {
          try {
            var obj = JSON.parse(fr.result);
            var t = obj.template || obj;
            if (!t.preset || !t.preset.columns) throw new Error('不是有效的布局模板文件');
            t.id = 'tpl_' + Date.now();
            t.savedAt = Date.now();
            t.name = t.name || (t.preset && t.preset.name) || '导入的模板';
            /* 户里建的预设名 = 卡片名。只改外层 name 的话，导入「9527」建的还是「123」 */
            t.preset.name = t.name;
            state.templates.push(t);
            saveTemplates();
            renderTemplates();
            toast('已导入模板「' + t.name + '」', 'ok');
          } catch (e) { toast('导入失败：' + e.message, 'err'); }
        };
        fr.readAsText(f);
      };
      input.click();
    });
    $('helpLink').addEventListener('click', function (e) {
      e.preventDefault();
      modalMode = 'help';
      $('mTitle').textContent = '原理与限制';
      $('mBody').innerHTML =
        '<div class="note note-brand" style="margin-bottom:10px">新版 Ads Manager 把列布局存在账户级的「列预设」里，URL 用 <code>column_preset=</code> 引用。预设属于账户，换户就丢。</div>' +
        '<ul class="preview-list">' +
        '<li>保存：读取当前账户的列预设（含自定义指标定义），存成本机模板。</li>' +
        '<li>导入：在目标账户重建预设（自定义指标会重建并映射 ID），设为默认并刷新页面。</li>' +
        '<li>批量应用：拉出你名下所有广告账户，逐个建同名预设并设为默认，不用挨个切换账户。</li>' +
        '<li>不模拟点击、不碰账号密码，模板只存本机。</li>' +
        '</ul>' +
        '<div class="note note-warn" style="margin-top:10px">依赖 Meta 内部接口（adsmanager-graph）。v2 会在 v23/v22/v21/v20 之间自动降级；若全部失效，说明接口路径变了，需要按新版本适配。</div>';
      $('mOk').classList.add('hidden');
      $('mStop').classList.add('hidden');
      $('mCancel').classList.remove('hidden');
      $('mCancel').textContent = '关闭';
      $('modal').classList.remove('hidden');
    });
  });
})();
