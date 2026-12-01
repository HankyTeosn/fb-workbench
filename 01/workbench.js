/* ==========================================================================
   FB 广告跨账户导出器 v2 · 工作台
   引擎：lib/engine.js（沿用 v1.8.3 实测逻辑）
   界面/交互/预览/自检/预设/队列：本文件
   ========================================================================== */
(function () {
  'use strict';

  var E = window.FBAdCleaner;
  var U = window.UI;
  var h = U.h, fmt = U.fmt, toast = U.toast;

  /* ---------------- 存储（file:// 预览时降级 localStorage） ---------------- */
  var store = (function () {
    var hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
    function get(keys) {
      return new Promise(function (res, reject) {
        if (hasChrome) chrome.storage.local.get(keys, function (value) {
          var err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message)); else res(value);
        });
        else {
          var out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach(function (k) {
            try { out[k] = JSON.parse(localStorage.getItem(k)); } catch (e) { out[k] = undefined; }
          });
          res(out);
        }
      });
    }
    function set(obj) {
      return new Promise(function (res, reject) {
        if (hasChrome) chrome.storage.local.set(obj, function () {
          var err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message)); else res();
        });
        else {
          Object.keys(obj).forEach(function (k) { localStorage.setItem(k, JSON.stringify(obj[k])); });
          res();
        }
      });
    }
    return { get: get, set: set };
  })();

  /* 存档代次：清洗默认对齐 v1.8.0。升级时丢掉旧版自动清账户、关闭去重、
     自动归一产品集的组合，避免恢复配置后又把默认清洗变成内容改写。 */
  var CONFIG_EPOCH = 8;

  /* ---------------- 状态 ---------------- */
  var state = {
    files: [],
    headers: [],
    rows: [],
    tree: null,
    treeRows: [],
    selected: new Set(),
    collapsed: new Set(),
    mode: 'std',
    search: '',
    tab: 'tree',
    mediaSeed: 'm' + Date.now().toString(36),
    colView: 'key',
    onlyChanged: false,
    opts: {
      cleanDefault: false,
      cleanMedia: false,
      cleanOptional: false,
      unique: true,
      keepName: false,
      dedupe: true,
      productSet: false,
      catalogMode: 'auto',
      batch: 'off',
      batchSize: 10,
      suffix: 'paren'
    },
    adv: {
      bidStrategy: '', delivery: '', optimizationGoal: '', bidAmount: '',
      attributionClick: '', ageMin: '', ageMax: '', placements: '',
      removePage: false, removeAdvertiser: false, removeUrl: false, removeCta: false,
      disclosure: '', mediaRefs: 'auto',
      mediaRandom: false,
      langRandom: false, langPin: '', langSeed: 1, langSlots: 10,
      copyRandom: false, copySource: 'offline',
      copyUrls: E.COPY_SOURCE_DEFAULT
    },
    copyMap: {},      // { 语言: {title, body} }，离线生成或联网拉回来的通用文案
    copyMeta: null,   // { source, at, count, missing }
    linkPairs: [],
    presets: [],
    mediaLibrary: { presets: [], activeId: '' },
    result: null,
    issues: [],
    stats: null,
    pendingExport: null
  };

  var MEDIA_MODE_KEY = 'm01.mediaMode';
  var importGeneration = 0;
  var diffCache = null;
  var exporting = false;
  var $ = function (id) { return document.getElementById(id); };
  var els = {};

  /* ---------------- 初始化 ---------------- */
  function init() {
    [
      'tbStatus', 'drop', 'fileInput', 'fileList', 'modeSeg', 'modeHint', 'outFormat',
      'requiredChips', 'ruleCount', 'optDefault', 'optMedia', 'optOptional', 'optUnique', 'optKeepName',
      'optDedupe', 'optProductSet', 'optCatalog', 'ruleToggle', 'ruleBody', 'batchMode', 'batchSizeRow', 'batchSize', 'suffixStyle',
      'advToggle', 'advBody', 'linkPairs', 'linkHit', 'addPair', 'linkScan', 'linkScanHint', 'linkDomains', 'presetSelect', 'presetSave', 'presetApply',
      'presetDel', 'presetExport', 'presetImport', 'presetFile', 'tabs', 'treeTools', 'diffTools', 'tableTools', 'colViewSeg', 'tableCount',
      'search', 'checkAll', 'selCount', 'onlyChanged', 'diffCount', 'treeHost', 'treeEmpty',
      'tableHost', 'tableEmpty', 'diffHost', 'diffEmpty', 'reportBody', 'ovFiles', 'ovRows',
      'ovCols', 'ovCampaigns', 'ovAdsets', 'ovAds', 'ovSel', 'issueList', 'cntErr', 'cntWarn',
      'outName', 'expRows', 'expBatches', 'btnExport', 'btnPreview', 'btnReport', 'btnMedia', 'mediaMap', 'queue',
      'mediaPool', 'mediaPickDir', 'mediaDir', 'mediaOnlyEmpty', 'mediaPoolHint', 'mediaAssignHint', 'mediaFillRow', 'mediaFilter', 'mediaCapture', 'mediaCaptureHint', 'mediaMode', 'mediaRowCapture', 'mediaRowList', 'mediaRowBm', 'mediaOnlyEmptyB', 'mediaListHint',
      'mediaFolder', 'mediaBiz', 'mediaPull', 'mediaPullHint', 'mediaDiag',
      'mediaCaptureFolder', 'mediaPresetSelect', 'mediaPresetName', 'mediaPresetApply', 'mediaPresetSave', 'mediaPresetUpdate', 'mediaPresetDelete', 'mediaLibraryHint', 'mediaLibraryPreview',
      'langPool', 'langPin', 'langReshuffle', 'langInfo', 'copyOpen',
      'copyGen', 'copyInfo', 'copyUrls',
      'dropOverlay', 'modal', 'modalTitle', 'modalBody', 'modalClose', 'modalCancel', 'modalOk',
      'btnHelp', 'paneReport', 'emptyPick', 'emptyDemo', 'searchClear', 'ovEmpty', 'ovGrid', 'paneSwitch'
    ].forEach(function (id) { els[id] = $(id); });

    // 语言池默认给一份，存档里有值就以存档为准（applyConfig 会覆盖）
    if (els.langPool) els.langPool.value = E.LANG_POOL_TEXT;  // 内置池，不给用户改
    // 文案源地址同理：state 里早有默认的几条，但输入框是空的，不填回去用户会以为没配源
    if (els.copyUrls && !els.copyUrls.value) els.copyUrls.value = state.adv.copyUrls;
    // 素材来源默认为 A（页面抓包），上次选过就按上次的
    try {
      var mm = localStorage.getItem(MEDIA_MODE_KEY);
      if (mm && els.mediaMode && /^(capture|list|bm)$/.test(mm)) els.mediaMode.value = mm;
    } catch (e) {}
    syncMediaMode(false);
    renderLangOptions();

    buildTables();
    bindEvents();
    setPane('file');
    loadPresets();
    restoreLast();
    renderAll();

    // popup 交接：把文件传进来
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(function (msg) {
        if (msg && msg.type === 'loadFile' && msg.buffer) {
          var u8 = new Uint8Array(msg.buffer);
          parseBuffers([{ name: msg.name || 'export.csv', size: u8.length, u8: u8 }]);
        }
        if (msg && msg.type === 'openHelp') openHelp();
      });
    }
  }

  /* ---------------- 事件 ---------------- */
  /* 文件选择与整页拖放 */
  function bindFileEvents() {
    els.drop.addEventListener('click', function () { els.fileInput.click(); });
    els.fileInput.addEventListener('change', function (e) {
      if (e.target.files && e.target.files.length) readFiles(Array.from(e.target.files));
      e.target.value = '';
    });
    els.emptyPick.addEventListener('click', function () { els.fileInput.click(); });
    els.emptyDemo.addEventListener('click', loadDemo);

    // 整页拖放
    var dragDepth = 0;
    window.addEventListener('dragenter', function (e) {
      if (!e.dataTransfer || Array.from(e.dataTransfer.types).indexOf('Files') < 0) return;
      dragDepth++;
      els.dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) els.dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', function (e) {
      e.preventDefault();
      dragDepth = 0;
      els.dropOverlay.classList.add('hidden');
      if (e.dataTransfer.files && e.dataTransfer.files.length) readFiles(Array.from(e.dataTransfer.files));
    });
  }

  /* 模式 / 输出格式 / 分批 / 清洗开关 / 高级改写 */
  function bindOptionEvents() {
    els.modeSeg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]');
      if (!b) return;
      state.mode = b.dataset.mode;
      Array.from(els.modeSeg.children).forEach(function (x) { x.classList.toggle('on', x === b); });
      reparseAll();
    });

    /* 输出格式 / 分批不改表格数据，但都会进导出计划（单文件还是 ZIP、批次数、包内格式），
       而 pill 和预览读的是 state.result —— 原来这里只 renderExport() 不重算，
       切成「按系列分批」后卡片还显示「单文件」，选 CSV 也照样显示旧格式，
       直到下一次别的操作触发重算才变。这里补一次防抖重算。 */
    var recomputeSoon = U.debounce(function () { recompute(); }, 150);
    els.outFormat.addEventListener('change', function () { saveLast(); recomputeSoon(); });
    els.batchMode.addEventListener('change', function () {
      state.opts.batch = els.batchMode.value;
      els.batchSizeRow.classList.toggle('hidden', state.opts.batch !== 'size');
      saveLast(); recomputeSoon();
    });
    els.batchSize.addEventListener('input', function () {
      state.opts.batchSize = Math.min(200, Math.max(1, parseInt(els.batchSize.value, 10) || 10));
      saveLast(); recomputeSoon();
    });
    els.suffixStyle.addEventListener('change', function () {
      state.opts.suffix = els.suffixStyle.value; saveLast(); recompute();
    });

    ['optDefault', 'optMedia', 'optOptional', 'optUnique', 'optKeepName', 'optDedupe', 'optProductSet'].forEach(function (id) {
      els[id].addEventListener('change', function () {
        state.opts.cleanDefault = els.optDefault.checked;
        state.opts.cleanMedia = els.optMedia.checked;
        state.opts.cleanOptional = els.optOptional.checked;
        state.opts.unique = els.optUnique.checked;
        state.opts.keepName = els.optKeepName.checked;
        state.opts.dedupe = els.optDedupe.checked;
        state.opts.productSet = els.optProductSet.checked;
        saveLast(); recompute();
      });
    });
    if (els.optCatalog) {
      els.optCatalog.addEventListener('change', function () {
        state.opts.catalogMode = els.optCatalog.value;
        saveLast(); recompute();
      });
    }
    if (els.ruleToggle && els.ruleBody) {
      els.ruleToggle.addEventListener('click', function () {
        var folded = els.ruleBody.classList.toggle('folded');
        els.ruleToggle.textContent = folded ? '展开' : '收起';
      });
    }

    els.advToggle.addEventListener('click', function () {
      var open = els.advBody.classList.toggle('hidden') === false;
      els.advToggle.classList.toggle('open', open);
    });
    bindAdvNav();

    els.advBody.addEventListener('change', function (e) {
      var el = e.target.closest('[data-adv]');
      if (!el) return;
      var key = el.dataset.adv;
      state.adv[key] = el.type === 'checkbox' ? el.checked : el.value;
      if (key === 'copyRandom' || key === 'copySource') renderCopyInfo();
      syncAdvFolds();
      saveLast(); recompute();
    });
    els.advBody.addEventListener('input', U.debounce(function (e) {
      var el = e.target.closest('[data-adv]');
      if (!el || el.tagName !== 'INPUT' || el.type === 'checkbox') return;
      state.adv[el.dataset.adv] = el.value;
      saveLast(); recompute();
    }, 260));

    // 素材 Hash 映射：边输边重算，改完立刻能在「变更对比」里看到
    els.mediaMap.addEventListener('input', U.debounce(function () {
      saveLast(); recompute();
    }, 400));

    /* 素材随机池：同样边输边重算（池变了，分配结果就变） */
    if (els.mediaPool) {
      els.mediaPool.addEventListener('input', function () { mediaGeneration++; mediaSource = null; });
      els.mediaPool.addEventListener('input', U.debounce(function () {
        refreshMediaPool();
        saveLast(); recompute();
      }, 400));
      if (els.mediaMode) els.mediaMode.addEventListener('change', function () { syncMediaMode(true); saveLast(); });
  if (els.mediaOnlyEmpty) els.mediaOnlyEmpty.addEventListener('change', function () { setOnlyEmpty(!!els.mediaOnlyEmpty.checked); refreshMediaPool(); saveLast(); recompute(); });
  if (els.mediaOnlyEmptyB) els.mediaOnlyEmptyB.addEventListener('change', function () { setOnlyEmpty(!!els.mediaOnlyEmptyB.checked); refreshMediaPool(); saveLast(); recompute(); });
      if (els.mediaPickDir && els.mediaDir) {
        els.mediaPickDir.addEventListener('click', function () { els.mediaDir.click(); });
        els.mediaDir.addEventListener('change', function () { loadMediaDir(els.mediaDir.files); });
      }
      if (els.mediaPull) els.mediaPull.addEventListener('click', pullMediaFolder);
      if (els.mediaDiag) els.mediaDiag.addEventListener('click', diagnoseMediaFolder);
  if (els.mediaCapture) els.mediaCapture.addEventListener('click', useCapturedFolder);
      els.mediaPresetApply.addEventListener('click', applyMediaPreset);
      els.mediaPresetSave.addEventListener('click', function () { saveMediaPreset(false); });
      els.mediaPresetUpdate.addEventListener('click', function () { saveMediaPreset(true); });
      els.mediaPresetDelete.addEventListener('click', deleteMediaPreset);
      els.mediaPresetSelect.addEventListener('change', function () {
        var item = state.mediaLibrary.presets.find(function (p) { return p.id === els.mediaPresetSelect.value; });
        els.mediaPresetName.value = item ? item.name : '';
      });
      refreshMediaPool();
    }

    /* 多语言：语言池是 textarea，走不到上面 [data-adv] 的 input 逻辑，单独绑 */
    els.langPool.addEventListener('input', U.debounce(function () {
      renderLangOptions();
      saveLast(); recompute();
    }, 320));

    /* 文案源地址也是 textarea，同样单独绑 */
    if (els.copyUrls) els.copyUrls.addEventListener('input', U.debounce(function () {
      state.adv.copyUrls = els.copyUrls.value;
      saveLast();
    }, 320));

    /* 重新洗牌：只换 RNG 种子，不动语言池和固定语言 */
    els.langReshuffle.addEventListener('click', function () {
      state.adv.langSeed = (parseInt(state.adv.langSeed, 10) || 1) + 1;
      // 内置文案是按 seed 抽的，洗牌后顺手换一版，别让每次洗牌都是同一句话
      if (state.adv.copyRandom && (state.adv.copySource || 'offline') === 'offline') {
        generateCopy({ quiet: true });
      }
      saveLast(); recompute();
      toast('已重新洗牌（种子 ' + state.adv.langSeed + '）', 'ok', 1800);
    });

    /* 生成 / 刷新语言位文案 */
    if (els.copyGen) els.copyGen.addEventListener('click', function () {
      /* 防抖还没到点就点了按钮：先把输入框里的地址落进 state，避免抓到上一版地址 */
      if (els.copyUrls) state.adv.copyUrls = els.copyUrls.value;
      generateCopy();
    });
    if (els.copyOpen) els.copyOpen.addEventListener('click', function () {
      if (els.copyUrls) state.adv.copyUrls = els.copyUrls.value;
      openCopySource();
    });
  }

  /* 链接替换对 */
  function bindLinkPairEvents() {
    els.addPair.addEventListener('click', function () {
      state.linkPairs.push({ from: '', to: '' });
      renderLinkPairs();
    });
    if (els.linkScan) {
      els.linkScan.addEventListener('click', function () {
        renderLinkDomains();
        if (els.linkScanHint && !els.linkScanHint.textContent) {
          els.linkScanHint.textContent = '先导入文件再点这个';
        }
      });
    }
    els.linkPairs.addEventListener('input', function () {
      state.linkPairs = Array.from(els.linkPairs.querySelectorAll('.pair-row')).map(function (r) {
        return { from: r.querySelector('.p-from').value, to: r.querySelector('.p-to').value };
      });
      saveLast();
      recompute();
    });
    els.linkPairs.addEventListener('click', function (e) {
      var b = e.target.closest('.p-del');
      if (!b) return;
      var idx = parseInt(b.dataset.idx, 10);
      state.linkPairs.splice(idx, 1);
      renderLinkPairs(); recompute();
    });
  }

  /* 标签页 / 搜索 / 勾选 / 列视图 / 只看变更 */
  function clearSearch() {
    els.search.value = '';
    els.searchClear.classList.add('hidden');
    state.search = '';
    buildTreeRows();
    renderTree();
  }

  function bindViewEvents() {
    els.tabs.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-tab]');
      if (b) switchTab(b.dataset.tab);
    });

    var doSearch = U.debounce(function () {
      state.search = els.search.value.trim().toLowerCase();
      buildTreeRows();
      renderTree();
    }, 160);

    els.search.addEventListener('input', function () {
      els.searchClear.classList.toggle('hidden', !els.search.value);
      doSearch();
    });
    els.searchClear.addEventListener('click', clearSearch);

    els.checkAll.addEventListener('change', function () {
      var visible = visibleTreeRows().filter(function (r) { return r.kind === 'a'; });
      visible.forEach(function (r) {
        if (els.checkAll.checked) state.selected.add(r.row);
        else state.selected.delete(r.row);
      });
      renderTree(); renderStats(); renderExport(); recompute();
    });

    els.colViewSeg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-view]');
      if (!b) return;
      state.colView = b.dataset.view;
      Array.from(els.colViewSeg.children).forEach(function (x) { x.classList.toggle('on', x === b); });
      renderTable();
    });

    els.onlyChanged.addEventListener('change', function () {
      state.onlyChanged = els.onlyChanged.checked;
      renderDiff();
    });
  }

  /* 预览与导出弹窗、报告、帮助 */
  function bindModalEvents() {
    els.btnPreview.addEventListener('click', function () {
      var plan = computePlan();
      if (!plan) return;
      openPreview(plan);
    });
    els.btnExport.addEventListener('click', function () {
      var plan = computePlan();
      if (!plan) return;
      openPreview(plan, true);
    });
    els.modalClose.addEventListener('click', closeModal);
    els.modalCancel.addEventListener('click', closeModal);
    els.modal.addEventListener('click', function (e) { if (e.target === els.modal) closeModal(); });
    els.modalOk.addEventListener('click', function () {
      if (!state.pendingExport) return;
      doExport(state.pendingExport);
      closeModal();
    });

    els.btnReport.addEventListener('click', function () { switchTab('report'); });
    els.btnMedia.addEventListener('click', exportMediaList);
    els.btnHelp.addEventListener('click', openHelp);
  }

  /* 预设与快捷键 */
  function bindPresetEvents() {
    els.presetSave.addEventListener('click', savePreset);
    els.presetApply.addEventListener('click', applyPreset);
    els.presetDel.addEventListener('click', deletePreset);
    els.presetExport.addEventListener('click', exportPresets);
    els.presetImport.addEventListener('click', function () { els.presetFile.click(); });
    els.presetFile.addEventListener('change', importPresets);

    document.addEventListener('keydown', function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); els.btnExport.click(); }
      if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); els.fileInput.click(); }
      if (e.key === 'Escape') {
        // 弹窗优先关；没弹窗时清搜索
        if (!els.modal.classList.contains('hidden')) { closeModal(); return; }
        if (els.search.value) clearSearch();
      }
    });
  }

  /* 只做分发：各分组函数只注册监听，不承载业务逻辑 */
  function bindEvents() {
    /* 窄屏步骤切换条（宽屏 CSS 里隐藏，点了也只会改 dataset，不影响三栏布局） */
    if (els.paneSwitch) {
      els.paneSwitch.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('button[data-pane]') : null;
        if (b) setPane(b.dataset.pane);
      });
    }
    bindFileEvents();
    bindOptionEvents();
    bindLinkPairEvents();
    bindViewEvents();
    bindModalEvents();
    bindPresetEvents();
  }

  /* ---------------- 示例数据 ---------------- */
  /* 内置一份结构真实的 FB 导出样本：3 个系列、6 个广告组、14 条广告 + 1 条完全重复行，
     含素材列 / 目录列 / 同组同名广告，点一下就能把解析→自检→对比→报告整条链路走完。 */
  var DEMO_HEADERS = [
    'Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name',
    'Campaign Status', 'Ad Set Status', 'Ad Status', 'Optimization Goal', 'Budget',
    'Image Hash', 'Image File Name', 'Video ID', 'Product Set ID', 'Catalog ID',
    'Title', 'Body', 'Link', 'Call to Action'
  ];

  function buildDemoRows() {
    var camp = [
      { name: '夏季促销 · 泰国', adsets: ['兴趣-美妆', '兴趣-服饰', '再营销-7天'], ads: 2, goal: 'OFFSITE_CONVERSIONS', budget: '150000' },
      { name: 'Autumn Sale · 马来', adsets: ['宽泛定向', 'Lookalike 1%'], ads: 3, goal: 'LINK_CLICKS', budget: '80000' },
      { name: '品牌认知 · 越南', adsets: ['全量'], ads: 2, goal: 'REACH', budget: '50000' }
    ];
    var rows = [], seq = 0;
    camp.forEach(function (c, ci) {
      c.adsets.forEach(function (asName, si) {
        for (var a = 0; a < c.ads; a++) {
          seq++;
          // 第二个系列的第一个广告组：三条广告同名，用来演示名称唯一化
          var adName = (ci === 1 && si === 0) ? 'Autumn 主推' : ('广告 ' + seq);
          rows.push([
            '12021000' + (100 + ci), c.name,
            '12022000' + (200 + ci * 10 + si), asName,
            '12023000' + (300 + seq), adName,
            'ACTIVE', 'ACTIVE', 'ACTIVE',
            c.goal, c.budget,
            'a1b2c3d4e5f6' + (1000 + seq), 'banner_' + seq + '.jpg', '',
            'ps_' + (ci + 1) + '_01', 'cat_' + (ci + 1),
            '标题 ' + seq + ' · 限时', '正文 ' + seq + '，今天下单立减 20%。',
            'https://example.com/lp?utm_campaign=c' + (ci + 1), 'SHOP_NOW'
          ]);
        }
      });
    });
    rows.push(rows[rows.length - 1].slice());   // 完全重复行，演示行级去重
    return rows;
  }

  function loadDemo() {
    try {
      var csv = E.serializePlain(DEMO_HEADERS, buildDemoRows(), ',');
      var u8 = new TextEncoder().encode(csv);
      parseBuffers([{ name: '示例_FB广告导出.csv', size: u8.length, u8: u8 }]);
      toast('已载入示例：14 条广告 + 1 条重复行，含素材与目录引用');
    } catch (err) {
      toast('示例加载失败：' + err.message, 'err');
    }
  }

  /* ---------------- 读文件 ---------------- */
  /* ---------------- 窄屏步骤切换 ---------------- */
  function setPane(name) {
    if (['file', 'table', 'export'].indexOf(name) < 0) name = 'file';
    document.body.dataset.pane = name;
    if (!els.paneSwitch) return;
    Array.prototype.forEach.call(els.paneSwitch.querySelectorAll('button[data-pane]'), function (b) {
      var on = b.dataset.pane === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
  }

  function beginImport() {
    if (state.pendingExport) closeModal();
    return ++importGeneration;
  }

  function readFiles(files) {
    var generation = beginImport();
    return Promise.all(files.map(function (f) {
      return new Promise(function (resolve) {
        var r = new FileReader();
        r.onload = function () { resolve({ name: f.name, size: f.size, u8: new Uint8Array(r.result) }); };
        r.onerror = r.onabort = function () { resolve({ name: f.name, size: f.size, error: '读取失败' }); };
        try { r.readAsArrayBuffer(f); } catch (e) { resolve({ name: f.name, size: f.size, error: e.message }); }
      });
    })).then(function (items) {
      if (generation !== importGeneration) return;
      return parseBuffers(items, generation);
    }).catch(function (err) { if (generation === importGeneration) toast(err.message, 'err'); });
  }

  function isXlsx(u8) {
    return u8.length > 3 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04;
  }

  function parseBuffers(items, generation) {
    if (generation == null) generation = beginImport();
    if (generation !== importGeneration) return Promise.resolve();
    els.tbStatus.innerHTML = '<span class="pill pill-brand"><span class="dot"></span>正在解析…</span>';
    return Promise.all(items.map(function (it) {
      return new Promise(function (resolve) {
        try {
          if (it.error) { resolve(it); return; }
          if (isXlsx(it.u8)) {
            E.parseXlsx(it.u8).then(function (res) {
              resolve({
                name: it.name, size: it.size, headers: res.headers, rows: res.rows,
                isXlsx: true, warnings: [], needsRepair: false, text: null, delim: null
              });
            }, function (e) {
              resolve({ name: it.name, size: it.size, error: 'xlsx 解析失败：' + e.message });
            });
          } else {
            var dec = E.decodeText(it.u8);
            var delim = E.detectDelimiter(dec.text);
            var pa = E.parseAuto(dec.text, delim);
            var f = {
              name: it.name, size: it.size, headers: pa.headers, rows: pa.rows,
              isXlsx: false, warnings: pa.warnings || [], needsRepair: !!pa.needsRepair,
              text: dec.text, delim: delim, encoding: dec.encoding
            };
            if (state.mode === 'fix') {
              var rep = E.repairBlocky(dec.text, delim, pa.headers);
              if (rep.rows && rep.rows.length) {
                f.fixRows = rep.rows;
                f.fixWarnings = rep.warnings || [];
              } else {
                f.fixRows = null;
                f.fixWarnings = rep.warnings || [];
              }
            }
            resolve(f);
          }
        } catch (err) {
          resolve({ name: it.name, size: it.size, error: err.message });
        }
      });
    })).then(function (parsed) {
      if (generation !== importGeneration) return;
      var bad = parsed.filter(function (p) { return p.error; });
      bad.forEach(function (b) { toast(b.name + '：' + b.error, 'err', 4000); });
      var good = parsed.filter(function (p) { return !p.error; });
      if (!good.length) { els.tbStatus.innerHTML = '<span class="pill pill-err"><span class="dot"></span>解析失败</span>'; return; }
      state.files = good;
      rebuild();
      setPane('table');   // 窄屏：文件读进来就直接看表格，不用自己切
      var total = good.reduce(function (n, f) { return n + f.rows.length; }, 0);
      toast('已加载 ' + good.length + ' 个文件 · ' + fmt.num(total) + ' 行', 'ok');
    });
  }

  function reparseAll() {
    if (!state.files.length) return;
    var generation = importGeneration, files = state.files, mode = state.mode;
    var need = state.files.filter(function (f) { return !f.isXlsx && f.text; })
      .map(function (f) { return { name: f.name, size: f.size, u8: new TextEncoder().encode(f.text) }; });
    var xlsxFiles = state.files.filter(function (f) { return f.isXlsx; });
    if (!need.length) {
      toast('xlsx 已是完整表格结构，无需修复模式', 'info');
      return;
    }
    Promise.all(need.map(function (it) {
      return new Promise(function (resolve) {
        var dec = E.decodeText(it.u8);
        var delim = E.detectDelimiter(dec.text);
        var pa = E.parseAuto(dec.text, delim);
        var f = {
          name: it.name, size: it.size, headers: pa.headers, rows: pa.rows,
          isXlsx: false, warnings: pa.warnings || [], needsRepair: !!pa.needsRepair,
          text: dec.text, delim: delim, encoding: dec.encoding
        };
        if (state.mode === 'fix') {
          var rep = E.repairBlocky(dec.text, delim, pa.headers);
          f.fixRows = rep.rows && rep.rows.length ? rep.rows : null;
          f.fixWarnings = rep.warnings || [];
        }
        resolve(f);
      });
    })).then(function (parsed) {
      if (generation !== importGeneration || files !== state.files || mode !== state.mode) return;
      state.files = parsed.concat(xlsxFiles);
      rebuild();
      if (state.mode === 'fix') {
        var ok = state.files.filter(function (f) { return f.fixRows; }).length;
        toast(ok ? '修复模式：' + ok + ' 个文件已按语言位重建' : '修复模式：未识别到可修复的块状结构，已回退标准解析', ok ? 'ok' : 'warn', 3600);
      }
    });
  }

  /* ---------------- 重建 ---------------- */
  function rebuild() {
    var okFiles = state.files.filter(function (f) { return !f.error; });
    if (!okFiles.length) { state.headers = []; state.rows = []; state.tree = null; state.selected.clear(); renderAll(); return; }

    var headersList = [], rowsList = [];
    okFiles.forEach(function (f) {
      headersList.push(f.headers);
      rowsList.push((f.fixRows && state.mode === 'fix') ? f.fixRows : f.rows);
    });
    var merged = E.mergeFiles(headersList, rowsList);
    state.headers = merged.headers;
    state.rows = merged.rows;
    state.mergeInfo = merged;

    // 行级去重（开关控制；默认开）
    state.dedupeRemoved = 0;
    if (state.opts.dedupe) {
      var dd = E.dedupeRows(state.headers, state.rows);
      state.dedupeRemoved = dd.removed;
      state.rows = dd.rows;
    }

    state.tree = E.analyze({ headers: state.headers, rows: state.rows });
    state.selected = new Set();
    for (var i = 0; i < state.rows.length; i++) state.selected.add(i);

    buildTreeRows();
    state.collapsed = new Set();
    renderFileList();
    renderAll();
    /* 换了文件 → 「旧链接」下拉的候选也要换（固定语言下拉同理） */
    renderLinkPairs();
    renderLangOptions();
    recompute();
  }

  /* ---------------- 广告树 ---------------- */
  function buildTreeRows() {
    var t = state.tree;
    if (!t) { state.treeRows = []; return; }
    var kw = state.search;
    var out = [];
    function match(s) { return !kw || String(s || '').toLowerCase().indexOf(kw) >= 0; }

    t.campaigns.forEach(function (c) {
      var cHit = match(c.name) || match(c.id);
      var adsets = [];
      var totalAds = 0;
      c.adSets.forEach(function (s) {
        var sHit = cHit || match(s.name) || match(s.id);
        var ads = s.ads.filter(function (a) { return sHit || match(a.name) || match(a.id); });
        if (ads.length) { adsets.push({ s: s, ads: ads }); totalAds += ads.length; }
      });
      if (!adsets.length) return;

      var cCollapsed = state.collapsed.has(c.key);
      out.push({ kind: 'c', depth: 0, name: c.name || '(未命名系列)', id: c.id, status: c.status, key: c.key, count: totalAds, row: -1 });
      if (cCollapsed) return;
      adsets.forEach(function (grp) {
        var s = grp.s;
        var sCollapsed = state.collapsed.has(s.key);
        out.push({ kind: 's', depth: 1, name: s.name || '(未命名广告组)', id: s.id, status: '', key: s.key, count: grp.ads.length, row: -1 });
        if (sCollapsed) return;
        grp.ads.forEach(function (a) {
          out.push({ kind: 'a', depth: 2, name: a.name, id: a.id, status: a.status, row: a.row });
        });
      });
    });
    state.treeRows = out;
  }

  function visibleTreeRows() { return state.treeRows; }

  function treeColumn() {
    return {
      key: 'name', label: '名称', width: 'auto',
      render: function (r) {
        var isAd = r.kind === 'a';
        var hasKids = r.kind !== 'a';
        var collapsed = hasKids && state.collapsed.has(r.key);
        var cb = h('input', { type: 'checkbox', class: 'check' });
        if (isAd) {
          cb.checked = state.selected.has(r.row);
          cb.addEventListener('click', function (e) { e.stopPropagation(); });
          cb.addEventListener('change', function () {
            if (cb.checked) state.selected.add(r.row); else state.selected.delete(r.row);
            syncCheckAll(); renderStats(); renderExport(); scheduleCompute();
          });
        } else {
          var rows = collectAdRows(r);
          var sel = rows.filter(function (x) { return state.selected.has(x); }).length;
          cb.checked = sel > 0 && sel === rows.length;
          cb.indeterminate = sel > 0 && sel < rows.length;
          cb.addEventListener('click', function (e) { e.stopPropagation(); });
          cb.addEventListener('change', function () {
            rows.forEach(function (x) { if (cb.checked) state.selected.add(x); else state.selected.delete(x); });
            renderTree(); renderStats(); renderExport(); scheduleCompute();
          });
        }
        var tw = h('span', {
          class: 'tw' + (hasKids ? '' : ' leaf'),
          html: hasKids
            ? '<svg viewBox="0 0 12 12" width="10" height="10"><path d="' + (collapsed ? 'M4.5 2.5L8 6l-3.5 3.5' : 'M2.5 4.5L6 8l3.5-3.5') + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            : ''
        });
        if (hasKids) {
          tw.addEventListener('click', function (e) {
            e.stopPropagation();
            if (state.collapsed.has(r.key)) state.collapsed.delete(r.key); else state.collapsed.add(r.key);
            buildTreeRows(); renderTree();
          });
        }
        var badge = h('span', { class: 'tree-badge ' + r.kind });
        var nm = h('span', {
          class: 'nm' + (r.kind === 'c' ? ' b' : (r.kind === 's' ? ' dim2' : '')),
          title: r.name, text: r.name
        });
        var kids = [badge, cb, tw, nm];
        if (r.kind !== 'a' && r.count) kids.push(h('span', { class: 'id', text: '· ' + r.count }));
        return h('div', {
          class: 'tree-name',
          style: { paddingLeft: (r.depth * 18) + 'px' }
        }, kids);
      }
    };
  }

  function collectAdRows(node) {
    var out = [];
    var t = state.tree;
    if (!t) return out;
    if (node.kind === 'a') { out.push(node.row); return out; }
    if (node.kind === 'c') {
      t.campaigns.forEach(function (c) {
        if (c.key !== node.key) return;
        c.adSets.forEach(function (s) { s.ads.forEach(function (a) { out.push(a.row); }); });
      });
    } else {
      t.campaigns.forEach(function (c) {
        c.adSets.forEach(function (s) {
          if (s.key !== node.key) return;
          s.ads.forEach(function (a) { out.push(a.row); });
        });
      });
    }
    return out;
  }

  function buildTables() {
    if (state.treeTable) return;   // 幂等：重复调用不再叠加实例与监听
    /* 400px 弹窗里三列平分会让「名称」只剩 120px，全是「系…」「视…」。
       窄屏把 ID / 状态列压窄，名称拿回来；宽屏（侧边栏拖宽）保持原样。 */
    var narrow = window.innerWidth <= 560;
    state.treeTable = new U.VirtualTable(els.treeHost, {
      columns: [
        treeColumn(),
        { key: 'id', label: 'ID', width: narrow ? '84px' : '150px', render: function (r) { return h('span', { class: 'mono muted truncate', text: r.id || '—' }); } },
        { key: 'status', label: '状态', width: narrow ? '56px' : '96px', render: function (r) { return r.status ? h('span', { class: 'pill ' + (/active/i.test(r.status) ? 'pill-ok' : 'pill-line'), text: r.status }) : ''; } }
      ],
      rowHeight: 34,
      empty: '暂无数据'
    });
    state.treeTable.emptyEl.style.display = 'none';

    state.tableTable = new U.VirtualTable(els.tableHost, { columns: [], rowHeight: 34 });
    state.diffTable = new U.VirtualTable(els.diffHost, { columns: [], rowHeight: 44 });
  }

  /* ---------------- 渲染 ---------------- */
  function renderAll() {
    renderFileList();
    renderRequiredChips();
    renderStats();
    renderLangInfo();
    renderCopyInfo();
    renderTree();
    renderTable();
    renderIssues();
    renderExport();
    renderStatus();
  }

  function renderStatus() {
    if (!state.rows.length) {
      els.tbStatus.innerHTML = '<span class="pill pill-line"><span class="dot" style="background:#C6CCD6"></span>等待文件</span>';
      return;
    }
    var warn = (state.files[0] && state.files[0].warnings.length) || 0;
    var enc = (state.files[0] && state.files[0].encoding) || '';
    var parts = ['<span class="pill pill-ok"><span class="dot"></span>已加载 ' + fmt.num(state.rows.length) + ' 行 · ' + fmt.num(state.headers.length) + ' 列</span>'];
    if (enc) parts.push('<span class="pill pill-line">' + enc + '</span>');
    if (state.mode === 'fix') parts.push('<span class="pill pill-violet">修复模式</span>');
    if (state.dedupeRemoved) parts.push('<span class="pill pill-warn">已去重 ' + state.dedupeRemoved + ' 行</span>');
    if (warn) parts.push('<span class="pill pill-warn">' + warn + ' 条解析提示</span>');
    els.tbStatus.innerHTML = parts.join('');
  }

  function renderFileList() {
    els.fileList.textContent = '';
    state.files.forEach(function (f, i) {
      var rows = f.fixRows && state.mode === 'fix' ? f.fixRows.length : f.rows.length;
      var item = h('div', { class: 'file-item' }, [
        h('span', { class: 'fi-ico', html: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 2.5h5l3 3v8H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9 2.5v3h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>' }),
        h('div', { class: 'grow', style: { minWidth: 0 } }, [
          h('div', { class: 'fi-name', title: f.name, text: f.name }),
          h('div', { class: 'fi-meta', text: fmt.num(rows) + ' 行 · ' + fmt.bytes(f.size) + (f.isXlsx ? ' · XLSX' : '') + (f.fixRows && state.mode === 'fix' ? ' · 已修复' : '') })
        ]),
        h('button', {
          class: 'fi-x', title: '移除',
          html: '<svg viewBox="0 0 14 14" width="12" height="12"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
          onclick: function () { state.files.splice(i, 1); rebuild(); }
        })
      ]);
      els.fileList.appendChild(item);
    });
  }

  /* 高级选项「素材引用」对清列映射的覆盖：
     auto = 跟随主开关（默认）；keep = 强制保留；clear = 强制清空。

    引擎那边（`01/lib/engine/60-rename.js` 的 applyAdvanced）还有一档
    更狠的「清素材 + 清全部投放网址」，界面不提供：清链接会把多语言广告的
    每个 Additional Link 一起清掉，误选一次整批广告就没有落地页了。
    引擎保留那档是为了老存档还能按原样跑。

    两条路清的是同一批素材列：collectAdv() 把这里的值映射成引擎的
    adv.removeMedia，这里改的是喂给 cleanColumns 的清列映射。
      - keep  → 从映射里摘掉素材列；引擎收到 keep，不清
      - clear → 塞进映射；引擎收到 clear，也清一遍（重复但幂等）
    两边结论必须一致，所以这里的白名单要和引擎的判据对齐。 */
  function applyMediaOverride(headers, map) {
    var mode = state.adv.mediaRefs || 'auto';
    /* 只认两档明确的操作：keep（强制保留）/ clear（强制清空）。
       'auto' 和任何认不出的值一律不动 map —— 未知值当成「跟随开关」是安全的，
       当成「清空」会让一次下拉框残留把整列素材洗掉，那种错没法靠肉眼发现。 */
    if (mode !== 'keep' && mode !== 'clear') return map;
    // 与 buildCleanMap 用同一份素材组，附加视频和创意声明也必须同进退。
    var cols = E.classifyColumns(headers).media;
    if (mode === 'keep') cols.forEach(function (c) { delete map[c]; });
    else cols.forEach(function (c) { map[c] = true; });
    return map;
  }

  function renderRequiredChips() {
    /* 没载入文件时不能显示「0 列受影响」——那看着像规则失效了。
       这时 state.headers 是空的，buildCleanMap 只会返回空对象。 */
    var hasFile = state.headers.length > 0;
    var cls = hasFile ? E.classifyColumns(state.headers) : { required: [], defaultClean: [], optional: [], catalog: [] };
    els.requiredChips.textContent = '';
    (cls.required.length ? cls.required : ['Campaign ID', 'Ad Set ID', 'Ad ID']).forEach(function (c) {
      els.requiredChips.appendChild(h('span', { class: 'chip', text: c }));
    });
    if (!hasFile) {
      els.ruleCount.textContent = '还没选文件';
      els.ruleCount.className = 'pill pill-line';
      els.requiredChips.appendChild(h('span', { class: 'chip muted', text: '默认清这三列，导入后按表里的实际列算' }));
      return;
    }
    var map = applyMediaOverride(state.headers, E.buildCleanMap(state.headers, { cleanDefault: state.opts.cleanDefault, cleanMedia: state.opts.cleanMedia, cleanOptional: state.opts.cleanOptional, catalogMode: state.opts.catalogMode }, state.rows));
    var n = Object.keys(map).length;
    els.ruleCount.textContent = n + ' 列受影响';
    els.ruleCount.className = 'pill ' + (n ? 'pill-brand' : 'pill-line');
    // 未在文件中出现的分类提示
    var missing = (cls.required || []).filter(function (c) { return state.headers.indexOf(c) < 0; });
    if (state.headers.length && missing.length) {
      els.requiredChips.appendChild(h('span', { class: 'chip muted', text: '缺 ' + missing.join('/') }));
    }
  }

  function renderStats() {
    var t = state.tree;
    var adsets = 0, ads = 0;
    if (t) {
      t.campaigns.forEach(function (c) { adsets += c.adSets.length; c.adSets.forEach(function (s) { ads += s.ads.length; }); });
    }
    els.ovFiles.textContent = state.files.length + ' 个文件';
    els.ovRows.textContent = state.rows.length ? fmt.num(state.rows.length) : '—';
    els.ovCols.textContent = state.headers.length ? fmt.num(state.headers.length) : '—';
    els.ovCampaigns.textContent = t ? fmt.num(t.campaigns.length) : '—';
    els.ovAdsets.textContent = t ? fmt.num(adsets) : '—';
    els.ovAds.textContent = t ? fmt.num(ads) : '—';
    els.ovSel.textContent = state.rows.length ? fmt.num(state.selected.size) : '—';
    els.selCount.textContent = fmt.num(state.selected.size) + ' / ' + fmt.num(state.rows.length);

    // 空状态：概览只留一行提示，搜索 / 全选 / 列视图全部禁用
    var has = state.rows.length > 0;
    els.ovGrid.classList.toggle('hidden', !has);
    els.ovEmpty.classList.toggle('hidden', has);
    els.search.disabled = !has;
    els.checkAll.disabled = !has;
    els.colViewSeg.classList.toggle('is-off', !has);
  }

  function renderTree() {
    if (!state.rows.length) {
      els.treeHost.classList.add('hidden');
      els.treeEmpty.classList.remove('hidden');
      return;
    }
    els.treeHost.classList.remove('hidden');
    els.treeEmpty.classList.add('hidden');
    state.treeTable.setRows(state.treeRows);
    syncCheckAll();
  }

  function syncCheckAll() {
    var visible = state.treeRows.filter(function (r) { return r.kind === 'a'; }).map(function (r) { return r.row; });
    var sel = visible.filter(function (r) { return state.selected.has(r); }).length;
    els.checkAll.checked = visible.length > 0 && sel === visible.length;
    els.checkAll.indeterminate = sel > 0 && sel < visible.length;
  }

  var KEY_COLS = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign Status', 'Ad Status',
    'Campaign Daily Budget', 'Campaign Lifetime Budget', 'Link', 'Call to Action', 'Image Hash', 'Video ID'];
  var KEY_WIDTH = {
    'Campaign Name': '210px', 'Ad Set Name': '170px', 'Ad Name': '170px',
    'Campaign Status': '104px', 'Ad Status': '92px',
    'Campaign Daily Budget': '128px', 'Campaign Lifetime Budget': '136px',
    'Link': '250px', 'Call to Action': '120px', 'Image Hash': '132px', 'Video ID': '120px'
  };

  function tableColumns() {
    var headers = state.headers;
    var idxs = [];
    if (state.colView === 'key') {
      KEY_COLS.forEach(function (n) { var i = headers.indexOf(n); if (i >= 0) idxs.push(i); });
      if (!idxs.length) for (var i = 0; i < Math.min(headers.length, 10); i++) idxs.push(i);
    } else {
      for (var j = 0; j < headers.length; j++) idxs.push(j);
    }
    var cols = [{ key: '_n', label: '#', width: '56px', render: function (r, i) { return h('span', { class: 'mono muted', text: String(i + 1) }); } }];
    idxs.forEach(function (ci) {
      var name = headers[ci];
      cols.push({
        key: 'c' + ci,
        label: name,
        width: state.colView === 'key' ? (KEY_WIDTH[name] || '150px') : '150px',
        render: function (row) {
          var v = row[ci] == null ? '' : String(row[ci]);
          return h('span', { title: v, text: v });
        }
      });
    });
    return cols;
  }

  function renderTable() {
    if (!state.rows.length) {
      els.tableHost.classList.add('hidden');
      els.tableEmpty.classList.remove('hidden');
      return;
    }
    els.tableHost.classList.remove('hidden');
    els.tableEmpty.classList.add('hidden');
    els.tableCount.textContent = fmt.num(state.rows.length) + ' 行 · ' + (state.colView === 'key' ? '关键列' : state.headers.length + ' 列');
    var cols = tableColumns();
    state.tableTable.updateColumns(cols);
    state.tableTable.setRows(state.rows);
  }

  /* ---------------- 计算管线 ---------------- */
  var computeTimer = null;
  function scheduleCompute() {
    clearTimeout(computeTimer);
    computeTimer = setTimeout(recompute, 220);
  }

  function selectedRows() {
    var out = [];
    state.rows.forEach(function (r, i) { if (state.selected.has(i)) out.push({ row: r, index: i }); });
    return out;
  }

  function collectAdv() {
    var a = state.adv;
    return {
      bidStrategy: a.bidStrategy, delivery: a.delivery,
      optimizationGoal: a.optimizationGoal, bidAmount: a.bidAmount,
      attributionClick: a.attributionClick ? parseInt(a.attributionClick, 10) : 0,
      ageMin: a.ageMin, ageMax: a.ageMax, placements: a.placements,
      removePage: a.removePage, removeAdvertiser: a.removeAdvertiser,
      removeUrl: a.removeUrl, removeCta: a.removeCta,
      disclosure: a.disclosure, removeMedia: a.mediaRefs
    };
  }

  /* 链接替换对：两格都要有值才生效；前后空格一律砍掉——「新链接」只敲了个空格，
     拿它去替换等于把链接清空，这不是用户想要的。 */
  function collectPairs() {
    return state.linkPairs
      .map(function (p) {
        return {
          from: String(p.from == null ? '' : p.from).trim(),
          to: String(p.to == null ? '' : p.to).trim()
        };
      })
      .filter(function (p) { return p.from && p.to; });
  }

  /* 素材映射表：每行 "源ID,目标ID"，也接受 -> / => / Tab 分隔；# 开头当注释 */
  /* 语言池 textarea → 数组；空就回落引擎默认池
     开了文案随机化就不再报「各语言位文案不一致」——文案马上会被整片换掉，警告没意义 */
  /* 语言池不再让用户填：内置池就是权威清单，input 里存一份只为存档兼容。
     语言位数量也不设上限——导入文件里有几个语言位就用几个，不再按 N 截断。 */
  function collectLang() {
    return {
      pool: E.parseLangPool(E.LANG_POOL_TEXT || ''),
      pin: state.adv.langPin || '',
      pinAt: 'keep',
      seed: parseInt(state.adv.langSeed, 10) || 1,
      slotsMax: 999,
      skipCopyCheck: !!state.adv.copyRandom
    };
  }

  /* 固定语言下拉：选项就只有这份文件里真实出现的语言，按文件里的顺序排。
     没有文件的时候不列内置池——列一堆文件里根本没有的语种，选了也没东西可固定。
     当前固定值即使文件里已经没有，也留在第一项，不然会被静默重置。 */
  function renderLangOptions() {
    if (!els.langPin) return;
    var cur = state.adv.langPin || '';
    var inFile = (state.headers && state.headers.length && state.rows && state.rows.length)
      ? E.languagesInRows(state.headers, state.rows).map(function (l) { return E.langCanonical(l); })
      : [];
    var seen = Object.create(null);
    var list = [];
    function push(name) {
      var k = String(name == null ? '' : name).trim().toLowerCase();
      if (!k || seen[k]) return;
      seen[k] = 1;
      list.push(String(name).trim());
    }
    inFile.forEach(push);
    var dangling = !!cur && !seen[String(cur).toLowerCase()];
    if (dangling) list.unshift(cur);
    els.langPin.textContent = '';
    els.langPin.appendChild(h('option', { value: '', text: '不固定（整组全随机）' }));
    if (!inFile.length) {
      els.langPin.appendChild(h('option', {
        value: '', disabled: 'disabled',
        text: '先导入文件 —— 这里只列文件里出现的语言'
      }));
    }
    list.forEach(function (name) {
      els.langPin.appendChild(h('option', {
        value: name,
        text: E.langLabel(name) + (dangling && name === cur ? '（文件里已没有）' : ''),
        title: name
      }));
    });
    els.langPin.value = cur;
  }

  /* 语言位提示：这份文件到底有几个语言位、命中多少条多语言广告 */
  function renderLangInfo() {
    if (!els.langInfo) return;
    var slots = state.headers && state.headers.length ? E.findLanguageColumns(state.headers) : [];
    if (slots.length < 2) {
      els.langInfo.textContent = '这份文件没有多语言列（Default Language / Additional Language 1-9 都没找到），开关开了也不会动。';
      return;
    }
    var n = 0;
    if (state.rows && state.rows.length) {
      state.rows.forEach(function (r) {
        var c = 0;
        slots.forEach(function (s) { if (String(r[s.index] == null ? '' : r[s.index]).trim()) c++; });
        if (c >= 2) n++;
      });
    }
    var langs = (state.rows && state.rows.length) ? E.languagesInRows(state.headers, state.rows) : [];
    els.langInfo.textContent = '检测到 ' + slots.length + ' 个语言位，其中 ' + n + ' 条是多语言广告（有 ≥2 个语言位）。' +
      (langs.length ? '文件里实际出现 ' + langs.length + ' 种语言，「固定语言」下拉就列这些。' : '文件里没读到语言值，「固定语言」下拉现在是空的。');
    // 语言池里被剔除的写法要说出来，不能默默吞掉
    if (false) {
      var pr = E.parseLangPoolResult('');
      var rejects = pr.rejected || [];
      if (rejects.length) {
        var names = rejects.slice(0, 4).map(function (x) {
          return x.value + (x.suggest ? '→' + x.suggest : '');
        }).join('、');
        els.langInfo.textContent += ' 语言池里有 ' + rejects.length + ' 个写法 FB 不接受，已忽略：' + names +
          (rejects.length > 4 ? ' 等' : '') + '。';
      }
    }
    // 表里已经写着的坏值也要当场说出来
    var bad = (state.rows && state.rows.length) ? E.unsupportedLangCells(state.headers, state.rows) : [];
    if (bad.length) {
      els.langInfo.textContent += ' 表里已有 ' + bad.length + ' 处语言值 FB 不接受（如「' + bad[0].value + '」），' +
        '导入会被拦，处理报告里会逐条列出。';
    }
  }

  /* ---------------- 语言位文案（过审用） ---------------- */

  /* 文案表：state.copyMap 是 { 语言: {title, body} }，按语言存，洗牌不影响它 */
  function collectCopy() {
    return {
      map: state.copyMap || {},
      seed: parseInt(state.adv.langSeed, 10) || 1,
      fallback: true,
      /* 缓存里的旧文案（上一版抓来的一句式）在导出时顶成该语言的长文案；
         用户手写并显式传入的文案表不受影响（applyCopy 内部只认这个开关） */
      topUpShort: true
    };
  }

  /* 要覆盖哪些语言：开了语言随机化就是整个语言池，否则只覆盖文件里实际用到的语言 */
  function copyTargets() {
    if (state.adv.langRandom) {
      var pool = E.parseLangPool(els.langPool.value);
      if (!pool.length) pool = E.LANG_POOL.slice();
      return pool;
    }
    if (!state.headers || !state.rows.length) return [];
    return E.languagesInRows(state.headers, state.rows);
  }

  function renderCopyInfo() {
    if (!els.copyInfo) return;
    var on = !!state.adv.copyRandom;
    var targets = copyTargets();
    var have = 0;
    (Object.keys(state.copyMap || {})).forEach(function (k) {
      var v = state.copyMap[k];
      if (v && (v.title || v.body)) have++;
    });
    var cover = 0;
    targets.forEach(function (l) {
      var k = String(l).toLowerCase();
      for (var key in state.copyMap) {
        if (String(key).toLowerCase() === k) { cover++; break; }
      }
    });
    var offlineCount = E.copyLangs().length;
    var head = on ? '' : '开关未开，文案不会动。';
    var meta = '';
    var cm = state.copyMeta;
    if (cm && cm.at) {
      meta = '（' + (cm.source === 'online'
        ? '文案源 ' + (cm.sentences || 0) + ' 句'
        : '内置') + ' · 源文案 ' + cover + ' 种';
      if (cm.source === 'online' && cm.sources && cm.sources.length) {
        var bad = cm.sources.filter(function (s) { return s.error; }).length;
        meta += ' · ' + (cm.sources.length - bad) + '/' + cm.sources.length + ' 源成功';
      }
      meta += '）';
    }
    /* 抓来的句子按文字系统分桶；桶里没有该语种的句子，就用内置库的母语文案顶上 */
    var builtin = 0;
    targets.forEach(function (l) {
      var k = String(l).toLowerCase();
      var hit = false;
      for (var key in state.copyMap) {
        if (String(key).toLowerCase() === k) { hit = true; break; }
      }
      if (!hit && E.offlineCopyFor(l, 1)) builtin++;
    });
    var usable = cover + builtin;
    var gap = targets.length - usable;
    els.copyInfo.textContent = head + '目标 ' + targets.length + ' 种语言：源文案 ' + cover +
      ' 种 · 内置母语补 ' + builtin + ' 种' + meta +
      (gap ? '；还有 ' + gap + ' 种没文案（保持原文案）' : '') +
      '。内置库覆盖 ' + offlineCount + ' 种。';
  }

  function saveCopy() {
    return store.set({ 'm01.copyMap': { map: state.copyMap, meta: state.copyMeta } });
  }
  /* 文案源地址：一行一个，允许 {lang} 占位（会换成该语言名，按语言分别抓） */
  function copyUrls() {
    var out = [];
    String(state.adv.copyUrls || '').split(/\r?\n/).forEach(function (line) {
      var s = line.trim();
      if (!s || s.charAt(0) === '#') return;
      if (!/^https?:\/\//i.test(s)) return;
      if (out.indexOf(s) < 0) out.push(s);
    });
    if (!out.length) {
      String(E.COPY_SOURCE_DEFAULT || '').split(/\r?\n/).forEach(function (s) { if (s.trim()) out.push(s.trim()); });
    }
    return out;
  }

  /* 域名权限：MV3 跨域 fetch 必须先拿到该 origin 的 host 权限（一次申请全部） */
  /* 申请文案源域名的访问权限。
     坑：把 request 放进 contains 的回调里就丢了用户手势，Chrome 会静默拒绝（不弹窗、不报错），
     用户点「抓取」看着像没反应。所以必须同步发起 request——已授权时它直接返回 true 且不弹窗。 */
  function ensureHostPermission(origins, cb) {
    if (typeof chrome === 'undefined' || !chrome.permissions || !chrome.permissions.request) { cb(true); return; }
    var done = false;
    function finish(ok) { if (done) return; done = true; cb(ok); }
    try {
      chrome.permissions.request({ origins: origins }, function (granted) {
        var err = chrome.runtime && chrome.runtime.lastError;
        finish(!!granted && !err);
      });
    } catch (e) {
      /* 「已经授权」这类异常按成功处理，别让用户卡在权限上 */
      finish(/already|granted|no need/i.test(String((e && e.message) || e)));
    }
  }

  /* 把第一个文案源在浏览器里打开：用户想先看一眼这个地址到底出什么 */
  function openCopySource() {
    var urls = copyUrls();
    if (!urls.length) { toast('还没填文案源地址', 'warn'); return; }
    var u = urls[0].replace(/\{lang\}/gi, 'en');
    try { window.open(u, '_blank', 'noopener'); } catch (e) { toast('打不开：' + u, 'warn', 4000); }
  }

  /* 抓一个文案源：普通地址抓一次；带 {lang} 的按语言逐个抓 */
  function fetchCopySource(url, langs) {
    var hasLang = /\{lang\}/i.test(url);
    var targets = hasLang ? (langs || []).slice(0, 80) : [''];
    var out = [];
    var chain = Promise.resolve();
    targets.forEach(function (lang) {
      chain = chain.then(function () {
        var u = hasLang ? url.replace(/\{lang\}/gi, encodeURIComponent(lang)) : url;
        return fetch(u, { cache: 'no-store', credentials: 'omit' }).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        }).then(function (t) {
          E.extractCopyCandidates(t).items.forEach(function (x) { out.push(x); });
        });
      });
    });
    return chain.then(function () { return out; });
  }

  /* 生成文案：offline 走内置库；online 去文案源网站抓句子再随机分给每个语言位 */
  function generateCopy(opts) {
    opts = opts || {};
    var quiet = !!opts.quiet;
    var pool = copyTargets();
    if (!pool.length) {
      if (!quiet) toast('还没有可选的语言：先导入文件，或打开「每条广告换一组语言」', 'warn', 3000);
      return;
    }
    var seed = parseInt(state.adv.langSeed, 10) || 1;
    var source = state.adv.copySource || 'offline';

    if (source !== 'online') {
      var r = E.buildOfflineCopy(pool, seed);
      state.copyMap = r.map;
      state.copyMeta = { source: 'offline', at: Date.now(), count: Object.keys(r.map).length, missing: r.missing };
      saveCopy(); renderCopyInfo(); if (!quiet) recompute();
      if (!quiet) {
        toast('内置文案已就绪：' + Object.keys(r.map).length + ' 种语言' +
          (r.missing.length ? '，缺 ' + r.missing.length + ' 种（可改用文案源）' : ''),
          r.missing.length ? 'warn' : 'ok', 3200);
      }
      return;
    }

    var urls = copyUrls();
    var origins = [];
    urls.forEach(function (u) {
      try {
        var o = new URL(u.replace(/\{lang\}/gi, 'en')).origin + '/*';
        if (origins.indexOf(o) < 0) origins.push(o);
      } catch (err) { /* 地址不合法就跳过，抓的时候会报错 */ }
    });
    if (!origins.length) { toast('文案源地址都不合法，检查一下是不是以 http(s):// 开头', 'warn', 3600); return; }

    ensureHostPermission(origins, function (ok) {
      if (!ok) {
        toast('没拿到 ' + origins.join('、') + ' 的访问权限。点浏览器右上角扩展图标 → 详细 → 站点访问权限里放开这些域名，或点「打开源地址」先确认地址能出内容', 'warn', 6000);
        openCopySource();
        return;
      }

      var bag = [];
      var errors = [];
      var sourceStats = [];
      var done = 0;

      if (els.copyGen) { els.copyGen.disabled = true; els.copyGen.textContent = '抓取中 0/' + urls.length; }
      if (els.copyInfo) els.copyInfo.textContent = '正在抓取 ' + urls.length + ' 个文案源…';

      function step() {
        if (done >= urls.length) return finish();
        var u = urls[done];
        fetchCopySource(u, pool).then(function (items) {
          items.forEach(function (x) { bag.push(x); });
          sourceStats.push({ url: u, count: items.length });
        }).catch(function (err) {
          var msg = (err && err.message) || String(err);
          errors.push(u + '：' + msg);
          sourceStats.push({ url: u, count: 0, error: msg });
        }).then(function () {
          done++;
          if (els.copyGen) els.copyGen.textContent = '抓取中 ' + done + '/' + urls.length;
          step();
        });
      }

      function finish() {
        if (els.copyGen) { els.copyGen.disabled = false; els.copyGen.textContent = '抓取 / 刷新文案'; }
        var built = E.buildCopyFromPool(bag, pool, seed);
        if (!built.poolSize) {
          renderCopyInfo();
          toast('文案源没解析出能用的句子' + (errors.length ? '（' + errors[0] + '）' : '') +
            '，换一个地址或改用内置库', 'err', 6000);
          return;
        }
        /* 抓到的句子按文字系统分了几桶：只有拉丁句时，非拉丁语种就得靠内置库 */
        var scripts = {};
        bag.forEach(function (s) { scripts[E.textScript(s)] = 1; });
        state.copyMap = built.map;
        state.copyMeta = {
          source: 'online', at: Date.now(), count: Object.keys(built.map).length,
          sentences: built.poolSize, urls: urls.length, missing: built.missing,
          sources: sourceStats, scripts: Object.keys(scripts)
        };
        saveCopy(); renderCopyInfo(); recompute();
        var fallbackN = built.missing.length;
        toast('文案源已就绪：' + built.poolSize + ' 句 → ' + Object.keys(built.map).length + ' 种语言' +
          (fallbackN ? '，' + fallbackN + ' 种没同文字句子用内置库补' : '') +
          (errors.length ? '（' + errors.length + ' 个源没抓到）' : ''), errors.length || fallbackN ? 'warn' : 'ok', 4200);
      }

      step();
    });
  }
  function collectMediaMap() {
    var out = [];
    String(els.mediaMap.value || '').split(/\r?\n/).forEach(function (line) {
      var s = line.trim();
      if (!s || s.charAt(0) === '#') return;
      var parts = s.split(/\s*(?:,|->|=>|\t)\s*/);
      if (parts.length >= 2 && parts[0] && parts[1]) out.push({ from: parts[0], to: parts[1] });
    });
    return out;
  }

  /* —— 素材随机池 —— */
  /* 从 BM 拉下来的池单独存，不塞进文本框（上千条会把输入框拖死） */
  var pulledMedia = { images: [], videos: [], files: { images: [], videos: [] }, unknown: [] };
  var mediaSource = null;
  var mediaGeneration = 0;
  var mediaLibraryBusy = false;

  function normalizeMediaSnapshot(value) {
    var src = value || {};
    var images = E.parseMediaPool((Array.isArray(src.images) ? src.images : []).filter(function (v) { return typeof v === 'string'; }).join('\n')).images;
    var videos = E.parseMediaPool((Array.isArray(src.videos) ? src.videos : []).filter(function (v) { return typeof v === 'string'; }).join('\n')).videos;
    var meta = src.source || {};
    var source = { folderId: /^\d{6,20}$/.test(String(meta.folderId || '')) ? String(meta.folderId) : '',
      bizId: /^\d{6,20}$/.test(String(meta.bizId || '')) ? String(meta.bizId) : '' };
    return { images: images, videos: videos, source: source };
  }

  function normalizeMediaLibrary(value) {
    var src = value || {};
    var seen = Object.create(null);
    var presets = (Array.isArray(src.presets) ? src.presets : []).filter(function (p) {
      if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || !p.name.trim() || seen[p.id]) return false;
      seen[p.id] = true;
      return true;
    }).map(function (p) {
      return Object.assign({ id: p.id, name: p.name.trim().slice(0, 100), updatedAt: Number(p.updatedAt) || 0 }, normalizeMediaSnapshot(p));
    });
    return { presets: presets, activeId: presets.some(function (p) { return p.id === src.activeId; }) ? src.activeId : '' };
  }

  function setMediaSnapshot(snapshot) {
    var clean = normalizeMediaSnapshot(snapshot);
    mediaGeneration++;
    pulledMedia = { images: clean.images, videos: clean.videos, files: { images: [], videos: [] }, unknown: [] };
    mediaSource = clean.source;
    els.mediaPool.value = '';
    refreshMediaPool(); saveLast(); recompute();
  }

  function renderMediaLibrary() {
    if (!els.mediaPresetSelect) return;
    var selected = els.mediaPresetSelect.value || state.mediaLibrary.activeId;
    els.mediaPresetSelect.textContent = '';
    els.mediaPresetSelect.appendChild(h('option', { value: '', text: '— 选择素材库 —' }));
    state.mediaLibrary.presets.forEach(function (p) {
      els.mediaPresetSelect.appendChild(h('option', { value: p.id, text: p.name + '（' + p.images.length + '图 / ' + p.videos.length + '视频）' }));
    });
    els.mediaPresetSelect.value = selected;
    var active = state.mediaLibrary.presets.find(function (p) { return p.id === state.mediaLibrary.activeId; });
    var pool = currentMediaPool();
    els.mediaLibraryHint.textContent = (active ? '默认素材库「' + active.name + '」，保存于 ' + new Date(active.updatedAt).toLocaleString() + '。' : '尚未设置默认素材库。') +
      (mediaSource && mediaSource.folderId ? '当前来源文件夹 ' + mediaSource.folderId + '。' : '') + '采集和编辑仅改变当前素材池，点击更新后才替换已保存快照。';
    els.mediaLibraryPreview.textContent = '图片 Hash（' + pool.images.length + '）\n' + pool.images.slice(0, 100).join('\n') +
      '\n视频 ID（' + pool.videos.length + '）\n' + pool.videos.slice(0, 100).join('\n') +
      (pool.images.length > 100 || pool.videos.length > 100 ? '\n每类仅显示前100项，保存时包含全部编号。' : '');
  }

  function mutateMediaLibrary(change) {
    if (mediaLibraryBusy) return Promise.reject(new Error('素材库正在保存，请稍候'));
    mediaLibraryBusy = true;
    ['mediaPresetApply', 'mediaPresetSave', 'mediaPresetUpdate', 'mediaPresetDelete'].forEach(function (id) { els[id].disabled = true; });
    function run() {
      return store.get(['m01.mediaLibrary']).then(function (r) {
        var next = normalizeMediaLibrary(r['m01.mediaLibrary']);
        change(next);
        return store.set({ 'm01.mediaLibrary': next }).then(function () {
          state.mediaLibrary = next;
          renderMediaLibrary();
        });
      });
    }
    var result = navigator.locks ? navigator.locks.request('m01.mediaLibrary', run) : run();
    return result.finally(function () {
      mediaLibraryBusy = false;
      ['mediaPresetApply', 'mediaPresetSave', 'mediaPresetUpdate', 'mediaPresetDelete'].forEach(function (id) { els[id].disabled = false; });
    });
  }

  function applyMediaPreset() {
    var id = els.mediaPresetSelect.value;
    var item;
    var generation = mediaGeneration;
    mutateMediaLibrary(function (lib) {
      item = lib.presets.find(function (p) { return p.id === id; });
      if (!item) throw new Error('先选择一个素材库');
      lib.activeId = id;
    }).then(function () {
      if (generation !== mediaGeneration) return;
      setMediaSnapshot(item);
      toast('已使用素材库「' + item.name + '」', 'ok');
    }).catch(function (e) { toast(e.message, 'err'); });
  }

  function saveMediaPreset(update) {
    var pool = currentMediaPool();
    var snapshot = normalizeMediaSnapshot({ images: pool.images, videos: pool.videos, source: mediaSource });
    if (!snapshot.images.length && !snapshot.videos.length) { toast('当前没有可保存的图片 Hash / 视频 ID', 'warn'); return; }
    var name = String(els.mediaPresetName.value || '').trim().slice(0, 100);
    var selected = els.mediaPresetSelect.value;
    if (!name) { toast('填写素材库名称', 'warn'); return; }
    var id = update ? selected : 'lib-' + crypto.randomUUID();
    mutateMediaLibrary(function (lib) {
      var index = lib.presets.findIndex(function (p) { return p.id === id; });
      if (update && index < 0) throw new Error('先选择要更新的素材库');
      if (lib.presets.some(function (p) { return p.name === name && p.id !== id; })) throw new Error('已有同名素材库，请选择它后点击更新');
      var item = Object.assign({ id: id, name: name, updatedAt: Date.now() }, snapshot);
      if (update) lib.presets[index] = item; else lib.presets.push(item);
      lib.activeId = id;
    }).then(function () {
      els.mediaPresetSelect.value = id;
      toast(update ? '素材库快照已更新' : '已保存素材库，下次启动直接使用', 'ok');
    }).catch(function (e) { toast('保存失败：' + e.message, 'err'); });
  }

  function deleteMediaPreset() {
    var id = els.mediaPresetSelect.value;
    if (!id) { toast('先选择一个素材库', 'warn'); return; }
    mutateMediaLibrary(function (lib) {
      lib.presets = lib.presets.filter(function (p) { return p.id !== id; });
      if (lib.activeId === id) lib.activeId = '';
    }).then(function () {
      els.mediaPresetSelect.value = ''; els.mediaPresetName.value = '';
      toast('素材库预设已删除', 'ok');
    }).catch(function (e) { toast('删除失败：' + e.message, 'err'); });
  }

  function mediaPoolText() {
    return els.mediaPool ? String(els.mediaPool.value || '') : '';
  }

  function currentMediaPool() {
    var typed = E.parseMediaPool(mediaPoolText());
    if (!pulledMedia.images.length && !pulledMedia.videos.length) return typed;
    return E.mergeMediaPools(typed, pulledMedia);
  }


  /* 三种素材来源：A 页面抓包（默认）/ B 自己的清单 / C 整个 BM */
  function mediaMode() {
    var v = els.mediaMode ? String(els.mediaMode.value || '') : '';
    return (v === 'list' || v === 'bm') ? v : 'capture';
  }

  function syncMediaMode(save) {
    var m = mediaMode();
    if (els.mediaRowCapture) els.mediaRowCapture.classList.toggle('hidden', m !== 'capture');
    if (els.mediaRowList) els.mediaRowList.classList.toggle('hidden', m !== 'list');
    if (els.mediaRowBm) els.mediaRowBm.classList.toggle('hidden', m !== 'bm');
    if (els.mediaFillRow) els.mediaFillRow.classList.toggle('hidden', m === 'list');
    try { localStorage.setItem(MEDIA_MODE_KEY, m); } catch (e) {}
    if (save) { refreshMediaPool(); recompute(); }
  }

  /* 「只补空白」两个勾选框联动，切换来源不丢状态 */
  function onlyEmptyChecked() {
    var a = els.mediaOnlyEmpty && els.mediaOnlyEmpty.checked;
    var b = els.mediaOnlyEmptyB && els.mediaOnlyEmptyB.checked;
    return !!(a || b);
  }

  function setOnlyEmpty(v) {
    if (els.mediaOnlyEmpty) els.mediaOnlyEmpty.checked = !!v;
    if (els.mediaOnlyEmptyB) els.mediaOnlyEmptyB.checked = !!v;
  }

  function refreshMediaPool() {
    if (!els.mediaPoolHint) return;
    var pool = currentMediaPool();
    var extra = pool.files.images.length + pool.files.videos.length;
    els.mediaPoolHint.textContent = '池：' + pool.images.length + ' 图 / ' + pool.videos.length + ' 视频' +
      (pulledMedia.images.length || pulledMedia.videos.length ? '（其中已载入素材库快照 ' + pulledMedia.images.length + ' 图 / ' + pulledMedia.videos.length + ' 视频，不占编辑框）' : '') +
      (extra ? '（另有 ' + extra + ' 个本地文件名，只用于对照，不会写进 Hash 列）' : '') +
      (pool.unknown.length ? '；' + pool.unknown.length + ' 条看不懂已忽略' : '') +
      '。按每个有效语言位的原素材类型分配：图片换图片，视频换视频，固定语言整版保留。更换视频后清理旧视频封面，导入时使用新视频对应封面。' +
      (!state.adv.mediaRandom ? '随机替换已关闭，素材池只保存、不参与分配。' :
        '随机替换已开启，仅影响非目录多语言广告；普通广告和目录广告保持原样。' +
        (onlyEmptyChecked() ? '当前为「只补空白」：已有素材不替换。' : '当前会替换符合条件的已有素材。')) +
      '导出前可将「素材引用」设为「强制保留」，避免清列选项清掉已分配素材。' +
      '本地文件夹只读清单（.txt/.csv/.json）和文件名，不上传任何字节。';
    if (els.mediaAssignHint) {
      var plan = state.result;
      var messages = plan ? (plan.issues || []).filter(function (issue) {
        return /素材池|素材随机|随机分配素材/.test(issue.message || '');
      }).map(function (issue) { return issue.message; }) : [];
      els.mediaAssignHint.textContent = !state.adv.mediaRandom ? '随机替换已关闭：保留原素材。需要替换非目录多语言广告时手动开启上方开关。' :
        !state.rows.length ? '先上传广告文件，再检查本表的实际分配结果。' :
        '仅处理非目录多语言广告。本表预览随机影响 ' + (plan ? plan.mediaRandom || 0 : 0) + ' 条广告。' +
        (onlyEmptyChecked() ? '当前只补空白，已有素材保持原值。' : '') + messages.join(' ');
    }
    renderMediaLibrary();
  }

  /* 选文件夹：只读里面的清单文本和文件名，不读图片/视频字节 */
  function loadMediaDir(files) {
    if (!files || !files.length) return;
    var generation = ++mediaGeneration;
    var list = Array.prototype.slice.call(files);
    var manifests = list.filter(function (f) { return /\.(?:txt|csv|json)$/i.test(f.name); });
    var names = list
      .filter(function (f) { return /\.(?:jpe?g|png|gif|webp|bmp|heic|avif|mp4|mov|m4v|webm|avi|mkv)$/i.test(f.name); })
      .map(function (f) { return f.name; });

    var reads = manifests.map(function (f) {
      return f.text().then(stripBom, function () { return ''; });
    });

    Promise.all(reads).then(function (texts) {
      if (generation !== mediaGeneration) return;
      var add = texts.filter(Boolean).join('\n');
      var cur = mediaPoolText().trim();
      var next = [cur, add, names.join('\n')].filter(Boolean).join('\n');
      if (els.mediaPool) els.mediaPool.value = next.trim();
      mediaSource = null;
      refreshMediaPool();
      saveLast(); recompute();
      toast('已读入 ' + texts.filter(Boolean).length + ' 份清单、' + names.length + ' 个文件名', 'ok');
    });
  }

  function stripBom(s) {
    return String(s == null ? '' : s).replace(/^\uFEFF/, '');
  }

  /* —— 从 BM 商用素材文件夹拉素材（Graph，令牌在 Ads Manager 页面里） —— */
  function parseFolderId(s) {
    var t = String(s == null ? '' : s).trim();
    if (!t) return '';
    if (/^\d{6,20}$/.test(t)) return t;
    /* URL 里优先认 object_id / folder_id，最后才看裸数字；
       ad_account 是账户编号，绝不能当文件夹编号用 */
    var scrubbed = t.replace(/[?&]ad_account=\d+/g, '');
    var keys = ['object_id', 'creative_folder_id', 'folder_id', 'id'];
    for (var i = 0; i < keys.length; i++) {
      var m = scrubbed.match(new RegExp('[?&]' + keys[i] + '=(\\d{6,20})'));
      if (m) return m[1];
    }
    var m2 = scrubbed.match(/(?:creative_folders?|folders?)\/(\d{6,20})/);
    if (m2) return m2[1];
    var m3 = scrubbed.match(/(?:^|[^\d])(\d{10,20})(?:[^\d]|$)/);
    return m3 ? m3[1] : '';
  }

  /* 诊断：把每条读法的真实返回摊出来，好定位是权限还是路径不对 */
  function diagnoseMediaFolder() {
    var fid = parseFolderId(els.mediaFolder && els.mediaFolder.value);
    if (!fid) { toast('先填文件夹编号或链接', 'warn'); return; }
    var biz = parseFolderId(els.mediaBiz && els.mediaBiz.value);
    if (els.mediaDiag) els.mediaDiag.disabled = true;
    if (els.mediaPullHint) els.mediaPullHint.textContent = '诊断中：逐个端点试一次……';

    findOpsTab().then(function (tab) {
      if (!tab) throw new Error('没找到 Facebook 标签页：先打开 business.facebook.com 或 adsmanager.facebook.com 的素材/广告页。');
      return new Promise(function (resolve, reject) {
        chrome.tabs.sendMessage(tab.id, { __m: 'm06', type: 'folderProbe', folderId: fid, bizId: biz }, function (r) {
          var err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!r) return reject(new Error('页面没回诊断数据'));
          resolve(unwrapOps(r));
        });
      });
    }).then(function (r) {
      var lines = [];
      lines.push('文件夹 ' + r.folderId + (r.bizId ? ' / BM ' + r.bizId : ' / BM 未识别'));
      lines.push('令牌 ' + (r.token ? r.token : ('不可用：' + (r.tokenError || ''))));
      (r.tokenCandidates || []).forEach(function (c) {
        lines.push('  · 候选令牌 ' + c.source + ' ' + c.fp + ' → ' + (c.ok ? '可用' : ('不行：' + c.why)));
      });
      (r.probes || []).forEach(function (p) {
        if (p.ok) lines.push('✓ ' + p.label + ' → ' + p.n + ' 条 ' + (p.sample || ''));
        else lines.push('✗ ' + p.label + ' → ' + (p.code ? ('#' + p.code + ' ') : '') + (p.msg || ''));
      });
      var report = lines.join('\n');
      if (els.mediaPullHint) {
        els.mediaPullHint.textContent = report;
        els.mediaPullHint.style.whiteSpace = 'pre-wrap';
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(report).then(function () { toast('诊断结果已复制', 'ok'); }, function () {});
      }
    }).catch(function (e) {
      if (els.mediaPullHint) els.mediaPullHint.textContent = '诊断失败（文件夹 ' + fid + '）：' + ((e && e.message) || e);
    }).then(function () {
      if (els.mediaDiag) els.mediaDiag.disabled = false;
    });
  }

  function findOpsTab(folderId, capture) {
    if (typeof chrome === 'undefined' || !chrome.tabs) return Promise.resolve(null);
    var tabsQuery = chrome.tabs.query({ url: ['https://adsmanager.facebook.com/*', 'https://business.facebook.com/*'] });
    return tabsQuery.then(function (tabs) {
      var list = (tabs || []).slice();
      if (capture) list.sort(function (a, b) {
        function rank(tab) {
          var id = '';
          try {
            var u = new URL(tab.url);
            id = u.searchParams.get('object_id') || u.searchParams.get('creative_folder_id') || u.searchParams.get('folder_id') || '';
          } catch (e) {}
          return (folderId && id === folderId ? 4 : 0) + (id ? 2 : 0) + (tab.active ? 1 : 0);
        }
        return rank(b) - rank(a) || (b.lastAccessed || 0) - (a.lastAccessed || 0);
      });
      var i = 0;
      function next() {
        if (i >= list.length) return null;
        var tab = list[i++];
        return new Promise(function (resolve) {
          chrome.tabs.sendMessage(tab.id, { __m: 'm06', type: 'ping' }, function (r) {
            var err = chrome.runtime.lastError;
            if (err || !r) return resolve(next());
            resolve(tab);
          });
        });
      }
      return Promise.resolve(next());
    }).catch(function () { return null; });
  }

  /* 页面侧统一回 {ok, result} / {ok:false, error, code}，这里拆一层，
     免得每个调用点都记住这层壳（之前就是忘拆，导致 images 永远是 undefined） */
  function unwrapOps(res) {
    if (res && res.ok === false) {
      var err = new Error(res.error || '页面侧报错');
      err.code = res.code || '';
      throw err;
    }
    if (res && res.ok === true && res.result !== undefined) return res.result;
    return res;
  }

  function pullMediaFolder() {
    var fid = parseFolderId(els.mediaFolder && els.mediaFolder.value);
    if (!fid) { toast('先填文件夹编号或链接', 'warn'); return; }
    var generation = ++mediaGeneration;
    var biz = parseFolderId(els.mediaBiz && els.mediaBiz.value);
    if (els.mediaPull) els.mediaPull.disabled = true;
    if (els.mediaPullHint) els.mediaPullHint.textContent = '正在读取文件夹 ' + fid + ' …';

    var pollTimer = null;
    function stopPoll() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }
    function pollOnce(tabId) {
      chrome.tabs.sendMessage(tabId, { __m: 'm06', type: 'folderStatus' }, function (st) {
        var err = chrome.runtime.lastError;
        if (err || !st || !els.mediaPullHint) return;
        var s = (st.ok && st.result) ? st.result : st;
        if (!s || !s.running) return;
        var line = '读取中 · ' + (s.stage || '准备') + (s.page ? (' · 第 ' + s.page + ' 页') : '') +
          (s.got ? (' · 已 ' + s.got + ' 条') : '') +
          (s.images || s.videos ? ('（图 ' + s.images + ' / 视频 ' + s.videos + '）') : '') +
          ' · ' + s.elapsed + 's';
        els.mediaPullHint.textContent = line;
      });
    }

    findOpsTab().then(function (tab) {
      if (!tab) throw new Error('没找到 Ads Manager 标签页：先打开 adsmanager.facebook.com 并确认能看到数据，再回来点。');
      pollTimer = setInterval(function () { pollOnce(tab.id); }, 800);
      pollOnce(tab.id);
      return new Promise(function (resolve, reject) {
        chrome.tabs.sendMessage(tab.id, { __m: 'm06', type: 'folderAssets', folderId: fid, bizId: biz }, function (r) {
          var err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!r) return reject(new Error('页面没回数据（可能令牌还没就绪，刷新一次 Ads Manager 再试）'));
          resolve(unwrapOps(r));
        });
      });
    }).then(function (r) {
      window.__lastMediaPull = r;
      if (generation !== mediaGeneration) return;
      var imgs = r.images || [];
      var vids = r.videos || [];
      if (!imgs.length && !vids.length) {
        var det = (r.attempts || []).map(function (a) {
          if (a.ok) return '✓' + a.label + '(' + (a.n || 0) + ')';
          return '✗' + a.label + (a.code ? '#' + a.code : '') + ' ' + String(a.err || '').slice(0, 48);
        }).join(' / ');
        throw new Error((r.error || '这个文件夹没读到素材') + '｜' + det.slice(0, 500));
      }
      /* 只保留文件名命中过滤词的（留空=全部），避免把整个 BM 的几千条都灌进池 */
      var kw = String((els.mediaFilter && els.mediaFilter.value) || '')
        .split(/[,，\s]+/).map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean);
      var keep = function (name) {
        if (!kw.length) return true;
        var n = String(name || '').toLowerCase();
        return kw.some(function (k) { return n.indexOf(k) >= 0; });
      };
      var imgs2 = imgs.filter(function (it) { return keep(it && (it.name || it.title)); });
      var vids2 = vids.filter(function (it) { return keep(it && (it.title || it.name)); });

      var snapshot = normalizeMediaSnapshot({
        images: imgs2.map(function (it) { return it.hash || it.image_hash; }).filter(Boolean),
        videos: vids2.map(function (it) { return it.video_id || it.videoId || it.id; }).filter(Boolean),
        source: { folderId: r.source === 'page' ? fid : '', bizId: r.bizId }
      });
      if (!snapshot.images.length && !snapshot.videos.length) throw new Error('返回的素材没有可用图片Hash或视频ID，原素材池已保留');
      setMediaSnapshot(snapshot);
      if (els.mediaPullHint) {
        els.mediaPullHint.textContent = '文件夹 ' + fid + (r.folder && r.folder.name ? ('（' + r.folder.name + '）') : '') + '：' +
          imgs2.length + ' 张图 / ' + vids2.length + ' 个视频' +
          (kw.length ? ('（按「' + kw.join('、') + '」筛过，原始 ' + imgs.length + ' 图 / ' + vids.length + ' 视频）') : '') +
          '，已放进素材池。' +
          (r.bizId ? ('BM ' + r.bizId) : '') +
          (r.note ? ('；' + r.note) : '');
        els.mediaPullHint.title = JSON.stringify(r.attempts || []);
      }
      toast('拉到 ' + (imgs2.length + vids2.length) + ' 个素材', 'ok');
    }).catch(function (e) {
      if (generation !== mediaGeneration) return;
      if (els.mediaPullHint) els.mediaPullHint.textContent = '拉取失败（文件夹 ' + fid + '）：' + ((e && e.message) || e);
    }).then(function () {
      stopPoll();
      if (els.mediaPull) els.mediaPull.disabled = false;
    });
  }

  /* 精确模式：只用「刚在 BM 里打开的那个文件夹」被页面抓到的素材 */
  function useCapturedFolder() {
    var generation = ++mediaGeneration;
    var folder = parseFolderId(els.mediaCaptureFolder.value);
    if (els.mediaCapture) els.mediaCapture.disabled = true;
    var setHint = function (s) { if (els.mediaCaptureHint) els.mediaCaptureHint.textContent = s; };
    setHint('正在读页面抓到的素材…');
    findOpsTab(folder, true).then(function (tab) {
      if (!tab) throw new Error('先打开 business.facebook.com 里那个素材文件夹，再回来点。');
      return new Promise(function (resolve, reject) {
        chrome.tabs.sendMessage(tab.id, { __m: 'm06', type: 'folderAssets', capturedOnly: true, folderId: folder }, function (r) {
          var err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!r) return reject(new Error('页面没回数据'));
          resolve(unwrapOps(r));
        });
      });
    }).then(function (r) {
      if (generation !== mediaGeneration) return;
      var imgs = r.images || [];
      var vids = r.videos || [];
      if (!imgs.length && !vids.length) {
        throw new Error(r.error || '还没抓到素材。重新进入目标文件夹，滚动加载后再采集。');
      }
      var snapshot = normalizeMediaSnapshot({ images: imgs.map(function (it) { return it.hash || it.image_hash; }).filter(Boolean),
        videos: vids.map(function (it) { return it.video_id || it.videoId || it.id; }).filter(Boolean), source: { folderId: r.folderId, bizId: r.bizId } });
      if (!snapshot.images.length && !snapshot.videos.length) throw new Error('未识别到可用的图片Hash或视频ID，原素材池已保留');
      setMediaSnapshot(snapshot);
      setHint('文件夹 ' + (r.folderId || folder) + ' 已采集 ' + pulledMedia.images.length + ' 图 / ' + pulledMedia.videos.length + ' 视频。可另存为新库或更新所选素材库。');
      toast('抓到 ' + (pulledMedia.images.length + pulledMedia.videos.length) + ' 个素材', 'ok');
    }).catch(function (e) {
      if (generation !== mediaGeneration) return;
      setHint('没抓到：' + ((e && e.message) || e));
    }).then(function () {
      if (els.mediaCapture) els.mediaCapture.disabled = false;
    });
  }

  /* 这份表到底该不该保留目录引用。
     auto：看目录列有多少行真有值——目录广告几乎每行都带 Product Set ID，
           普通广告即使残留几行也按普通清掉，否则会被 FB 建成目录广告。 */
  /**
   * 类型保真自检：源表是什么类型的广告，导出后必须还是同一种。
   *
   * 三个类别的判据（源表与导出表用同一套，所以漂了一定能被发现）：
   *   目录广告   —— detectCatalog 认出目录引用列（Product Set ID / Catalog ID …）有值
   *   多语言广告 —— Default Language 或 Additional Language N 有值
   *   普通广告   —— 两者都没有
   *
   * 为什么值得单独一条：FB 判定广告类型的依据就是这两组列。目录引用列被清空，
   * 目录广告会被建成普通广告（白建一遍，素材和落地页都还在，能救）；
   * 语言列被清空，多语言广告会掉成单语言（版位少一层）。反过来更糟 ——
   * 普通广告凭空多出目录引用，FB 会按目录广告建，参数缺一个就直接拦。
   * @returns {Array<{level:string,column:string,message:string}>}
   */
  function sameAdTypeIssues(headers, before, after) {
    /* 每一行独立判两个维度 —— 不能只判「全表是什么类型」：
       · 一条还留着目录值的行，会遮住另一条被清空的行（旧的 kindOf(全表) 就这么漏的）
       · 目录行同时带语言位时，用 catalog 提前 return 会让语言维度永远比不到
       detectCatalog 的比例阈值是 ≥ 0.2；单行喂进去时比例非 0 即 1，
       所以这里问的是「这一行自己算不算目录行」，不受其他行影响。 */
    function flagsOf(row) {
      var f = { catalog: false, lang: false };
      if (!row) return f;
      f.catalog = !!E.detectCatalog(headers, [row]).isCatalog;
      var langCols = E.findLanguageColumns ? E.findLanguageColumns(headers) : [];
      for (var i = 0; i < langCols.length; i++) {
        /* 真实接口返回 {slot, index, column}，这里只认 .index。
           以前把 langCols[i] 整个当索引用，普通数组会去读 row['[object Object]']，
           永远 undefined —— 多语言那一路从来没生效过。 */
        var ci = langCols[i] && langCols[i].index;
        if (ci == null || ci < 0) continue;
        if (String(row[ci] == null ? '' : row[ci]).trim()) { f.lang = true; break; }
      }
      return f;
    }
    function kindOf(f) {
      if (f.catalog) return 'catalog';
      if (f.lang) return 'lang';
      return 'plain';
    }
    function rowsText(list) {
      if (list.length <= 5) return list.join(' / ');
      return list.slice(0, 5).join(' / ') + ' 等 ' + list.length + ' 行';
    }
    var NAME = { catalog: '目录广告', lang: '多语言广告', plain: '普通广告' };
    /* 目录对象的限定条件。不要求值完全相同 —— 换户本来就该换成目标户的对象，
       只抓「源表非空、导出后空了」这一种丢法。
       用规范化表头找索引：CSV 存出来可能带尾空格（'Product Set ID '），
       裸 indexOf 找不到，这一列就会被漏检。 */
    var CATALOG_REFS = ['Product Set ID', 'Catalog ID', 'Product Catalog ID'];
    var normHeaders = [];
    for (var nh = 0; nh < headers.length; nh++) {
      normHeaders.push(String(headers[nh] == null ? '' : headers[nh]).trim());
    }
    var lostCatalog = [];
    var gainedCatalog = [];
    var lostLang = [];
    var gainedLang = [];
    var lostRefs = [];
    var n = Math.min(before.length, after.length);
    for (var r = 0; r < n; r++) {
      var fb = flagsOf(before[r]);
      var fa = flagsOf(after[r]);
      if (fb.catalog && !fa.catalog) lostCatalog.push(r + 2);
      if (!fb.catalog && fa.catalog) gainedCatalog.push(r + 2);
      if (fb.lang && !fa.lang) lostLang.push(r + 2);
      if (!fb.lang && fa.lang) gainedLang.push(r + 2);
      for (var k = 0; k < CATALOG_REFS.length; k++) {
        var ix = normHeaders.indexOf(CATALOG_REFS[k]);
        if (ix < 0) continue;
        var was = String(before[r][ix] == null ? '' : before[r][ix]).trim();
        var now = String(after[r][ix] == null ? '' : after[r][ix]).trim();
        if (was && !now) lostRefs.push({ row: r + 2, col: CATALOG_REFS[k] });
      }
    }
    var issues = [];
    /* 行数对不上：少掉的行根本没进文件，这不是「类型变了」，是丢了。 */
    if (before.length !== after.length) {
      issues.push({
        level: 'error',
        column: '行数',
        message: '源表 ' + before.length + ' 行，导出后只有 ' + after.length + ' 行 —— 少掉的行没进文件。' +
          '（下面按行号的类型对比只覆盖两边都有的前 ' + n + ' 行）'
      });
    }
    if (lostCatalog.length) {
      issues.push({
        level: 'error',
        column: '广告类型',
        message: '源表第 ' + rowsText(lostCatalog) + ' 行是' + NAME.catalog + '，导出后变成' + NAME.plain +
          ' —— 导入到别的户会被建成普通广告。把「目录」那项改回「自动」或「保留」。'
      });
    }
    if (gainedCatalog.length) {
      issues.push({
        level: 'error',
        column: '广告类型',
        message: '源表第 ' + rowsText(gainedCatalog) + ' 行是' + NAME.plain + '，导出后变成' + NAME.catalog +
          ' —— 凭空多出目录引用，FB 会按目录广告建，参数缺一个就直接拦。把「目录」那项改回「自动」或「保留」。'
      });
    }
    if (lostLang.length) {
      issues.push({
        level: 'error',
        column: '广告类型',
        message: '源表第 ' + rowsText(lostLang) + ' 行有语言位，导出后语言位空了，' + NAME.lang +
          '会掉成单语言。检查语言位文案或多语言随机是不是把这个位写成了空。'
      });
    }
    if (gainedLang.length) {
      issues.push({
        level: 'error',
        column: '广告类型',
        message: '源表第 ' + rowsText(gainedLang) + ' 行是' + NAME.plain + '，导出后多出了语言位，' + NAME.lang +
          '会多一层版位。检查语言随机或多语言文案是不是往本该空的位上写了东西。'
      });
    }
    if (lostRefs.length) {
      var cols = [];
      var rowsHit = [];
      for (var q = 0; q < lostRefs.length; q++) {
        if (cols.indexOf(lostRefs[q].col) < 0) cols.push(lostRefs[q].col);
        if (rowsHit.indexOf(lostRefs[q].row) < 0) rowsHit.push(lostRefs[q].row);
      }
      issues.push({
        level: 'error',
        column: '目录引用',
        message: '源表第 ' + rowsText(rowsHit) + ' 行的目录对象引用被清空了（' + cols.join(' / ') +
          '）—— 目录广告的限定条件丢了，导进去会变成不限定商品集的目录广告。'
      });
    }
    return issues;
  }

  /* 这张表算不算目录广告：auto 时只要有任意一行带目录引用就保留 ——
     0.2 的比例是「判断整张表是不是目录表」的启发式，拿它决定清不清会把
     只有一两行目录广告的混合表整列清空，源表信息就这么没了。
     keep / drop 是用户手动指定。 */
  function catalogKeep(headers, rows) {
    var mode = state.opts.catalogMode || 'auto';
    if (mode === 'keep') return true;
    if (mode === 'drop') return false;
    return E.detectCatalog(headers, rows || []).rows > 0;
  }

  function computePlan() {
    if (!state.selected.size) { toast('请先选择要导出的广告', 'warn'); return null; }
    var sel = selectedRows();
    if (!sel.length) { toast('请先选择要导出的广告', 'warn'); return null; }
    var headers = state.headers.slice();
    var rows = sel.map(function (s) { return s.row; });

    /* 0) 层级路径键：趁 ID 还没被清掉先写一列「这行原本是谁」。
       下游（本插件重建）按它分组，同名的系列/组/广告不会因为清 ID 被合并；
       名字一个都不用动，导出的表跟原表名字一致。 */
    var pathRes = E.ensurePathKey(headers, rows);
    headers = pathRes.headers;
    rows = pathRes.rows;

    // 1) 名称路径唯一化（必须在清 ID 之前）
    var uniq = { rows: rows, renamed: [] };
    if (state.opts.unique) {
      uniq = E.ensureUniqueAdNames(headers, rows, {
        suffix: state.opts.suffix,
        keepAdNames: state.opts.keepName
      });
    }

    // 2) 高级选项
    var advApplied = E.applyAdvanced(headers, uniq.rows, collectAdv());

    // 3) 链接替换
    var pairs = collectPairs();
    var linkRes = pairs.length ? E.replaceLinks(headers, advApplied.rows, pairs) : { rows: advApplied.rows, replaced: 0, changed: [] };

    // 4) 产品集归一（仅保留目录引用时才有意义，否则这列马上会被清空）
    var psRes = (state.opts.productSet && catalogKeep(headers, rows)) ? E.normalizeProductSet(headers, linkRes.rows) : { rows: linkRes.rows, changed: [] };

    // 4.5) 素材 Hash 映射：共享素材库场景通常用不上；换库 / 重新上传过素材时才需要
    var mediaMap = collectMediaMap();
    var mediaRes = mediaMap.length
      ? E.replaceMediaIds(headers, psRes.rows, mediaMap)
      : { rows: psRes.rows, replaced: 0, changed: [], misses: [] };

    // 固定版本以导入原表为准，显式替换规则也不能覆盖它。
    var pinnedLanguage = state.adv.langPin || '';
    var languageRows = E.preservePinnedLanguage(headers, rows, mediaRes.rows, pinnedLanguage);

    // 4.6) 多语言随机，固定语言优先保留原位，超出使用范围时整版移动。
    var langRes = state.adv.langRandom
      ? E.randomizeLanguages(headers, languageRows, collectLang())
      : { rows: languageRows, changed: 0, rowsChanged: [], warnings: [], skipped: { single: 0, pool: 0, noLang: 0 }, slots: [], poolSize: 0, pin: pinnedLanguage, pinSlot: null };

    // 4.65) 素材随机必须手动开启。按源表逐行判定，目录优先排除；
    // 不因同表存在多语言行、语言随机新增了位、目录引用被清而扩大替换范围。
    var pool = currentMediaPool();
    var sourceLanguageColumns = E.findLanguageColumns(headers);
    var mediaEligibleRows = state.adv.mediaRandom ? rows.map(function (r) {
      if (E.detectCatalog(headers, [r]).rows > 0) return false;
      return sourceLanguageColumns.filter(function (c) {
        return String(r[c.index] == null ? '' : r[c.index]).trim() !== '';
      }).length >= 2;
    }) : [];
    var mediaRand = state.adv.mediaRandom && (pool.images.length || pool.videos.length)
      ? E.randomizeMedia(headers, langRes.rows, pool, {
        seed: state.mediaSeed,
        onlyEmpty: onlyEmptyChecked(),
        skipLanguage: pinnedLanguage,
        eligibleRows: mediaEligibleRows
      })
      : { rows: langRes.rows, changed: 0, rowsChanged: [], perRow: 0, pool: { images: 0, videos: 0 }, warnings: [] };

    // 4.7) 语言位文案随机化：语言位现在是什么语言，就写那一语的通用文案（过审看这一版）
    var copyOpt = collectCopy();
    var copyRes = state.adv.copyRandom
      ? E.applyCopy(headers, mediaRand.rows, copyOpt.map, {
          seed: copyOpt.seed,
          fallback: copyOpt.fallback,
          topUpShort: true,
          /* 标题也走该语言的标题池：抓来的句子常常是英文短句，落到别的语种版位上会被 FB 判成没翻译 */
          titleFromPool: true,
          /* 注意：这里**不传** skipLanguage。固定语言只固定「这一位是哪种语言」，
             文案本身仍要随机——传了会让那一版的标题永远等于原表（原表空着就一直是空）。 */
        })
      : { rows: mediaRand.rows, changed: 0, slotsWritten: 0, missing: [], warnings: [], langs: [] };

    // 5) 清列
    var map = applyMediaOverride(headers, E.buildCleanMap(headers, { cleanDefault: state.opts.cleanDefault, cleanMedia: state.opts.cleanMedia, cleanOptional: state.opts.cleanOptional, catalogMode: state.opts.catalogMode }, rows));
    var set = E.cleanColumns(headers, map);
    var mappedRefs = new Map();
    mediaMap.forEach(function (p) { mappedRefs.set(String(p.from).trim(), String(p.to).trim()); });
    var refClears = state.opts.cleanDefault && mappedRefs.size
      ? Object.keys(set).map(Number).filter(function (ci) { return E.__.isRefColumn(headers[ci]); }) : [];
    var cleaned = copyRes.rows.map(function (r, ri) {
      var out = E.cleanRow(r, set);
      // 清账户引用时，显式映射到目标户的值仍要带走。同列未映射行继续清；
      // 逗号多值只带已映射部分，避免为了保一个新 ID 又夹带源户旧 ID。
      refClears.forEach(function (ci) {
        var parts = String(psRes.rows[ri][ci] == null ? '' : psRes.rows[ri][ci]).split(',');
        var kept = [];
        parts.forEach(function (part) {
          var key = part.trim();
          if (mappedRefs.has(key)) kept.push(part.split(key).join(mappedRefs.get(key)));
        });
        if (kept.length) out[ci] = kept.join(',');
      });
      return out;
    });
    /* 固定语言那一版：语言位和素材必须跟原表一致，但标题/正文/链接描述要让文案随机化来写。
       整版照搬会把刚生成的文案又盖回去——原表那一位空着就永远空，是日文就永远是日文。 */
    cleaned = E.preservePinnedLanguage(headers, rows, cleaned, pinnedLanguage, { skipCopy: true });

    // 6) 自检
    var issues = E.validateForImport(headers, cleaned);
    /* 类型保真：源表是目录广告 / 多语言广告 / 普通广告，导出后必须还是同一类。
       用户的验收语原话是「我导出来是什么类型的广告，导入到别的户就要是什么样的。
       多语言是多语言，目录是目录，普通系列是普通系列」。
       会漂的原因只有两种：目录引用列被清空（catalogMode 判错或用户手动选了「丢掉」）、
       语言列被清空（语言位文案覆盖时整列写空）。两种都让 FB 把广告建成另一类 ——
       目录广告变普通广告最多是白建一遍，普通广告被当成目录广告会直接建不出来。 */
    sameAdTypeIssues(headers, rows, cleaned).forEach(function (it) { issues.push(it); });
    /* 链接替换：只填旧链接不填新链接的规则不会生效；填了规则却一处没命中，也要说出来——
       不然用户看着「规则都填了」，导出结果却没变，只能猜。 */
    var halfPairs = (state.linkPairs || []).filter(function (p) {
      var f = String(p.from == null ? '' : p.from).trim();
      var t = String(p.to == null ? '' : p.to).trim();
      return f && !t;
    });
    halfPairs.forEach(function (p) {
      issues.push({
        level: 'error',
        column: '链接批量替换',
        message: '替换规则「' + String(p.from).trim() + '」只填了旧链接，新链接空着，这条不会生效。补上新链接，或者把这条删掉。'
      });
    });
    if (pairs.length && linkRes.replaced) {
      /* 只改链接列是默认行为；表里没有链接列时会退回全表扫，得说一声 */
      if (linkRes.noLinkColumns) {
        issues.push({
          level: 'warn',
          column: '链接批量替换',
          message: '这张表里没认出链接列（Link / Display Link / Additional Link N / CTA Link），替换会扫整张表——正文和广告名里同样的字串也会被改掉。'
        });
      }
    }
    if (pairs.length && !linkRes.replaced) {
      issues.push({
        level: 'warn',
        column: '链接批量替换',
        message: '填了 ' + pairs.length + ' 组替换，但勾选的 ' + rows.length + ' 条广告里一处都没匹配上。' +
          '检查旧链接是不是跟表里完全一致（协议 http/https、结尾斜杠、查询参数都算），也可以只填域名片段。'
      });
    }
    // 语言值必须是 FB 广告管理器接受的枚举，否则导入会整行被拦（"输入值无效"）
    var badLangs = E.unsupportedLangCells(headers, cleaned);
    if (badLangs.length) {
      var byValue = {};
      badLangs.forEach(function (b) {
        var k = b.column + '\u0000' + b.value;
        if (!byValue[k]) byValue[k] = { column: b.column, value: b.value, suggest: b.suggest, count: 0, row: b.row };
        byValue[k].count++;
      });
      Object.keys(byValue).forEach(function (k) {
        var b = byValue[k];
        issues.push({
          level: 'error',
          row: b.row,
          column: b.column,
          count: b.count,
          message: '「' + b.value + '」不是 FB 接受的' + b.column + '取值，导入时这一行会被拦下' +
            (b.suggest ? '；建议改用 ' + b.suggest : '；FB 没有对应语种，请删掉这个语言位')
        });
      });
    }
    if (langRes.warnings && langRes.warnings.length) {
      langRes.warnings.forEach(function (w) { issues.push(w); });
    }
    if (copyRes.warnings && copyRes.warnings.length) {
      copyRes.warnings.forEach(function (w) { issues.push(w); });
    }
    if (mediaRes.misses && mediaRes.misses.length) {
      issues.push({
        level: 'warn',
        message: '素材映射有 ' + mediaRes.misses.length + ' 条没命中（' + mediaRes.misses.slice(0, 3).join('、') +
          (mediaRes.misses.length > 3 ? ' 等' : '') + '），可能是 ID 拼错，或这份文件里没有该素材。'
      });
    }
    var clearingMedia = state.adv.mediaRefs === 'clear' ||
      (state.opts.cleanMedia && state.adv.mediaRefs !== 'keep');
    var mappedMedia = (mediaRes.changed || []).some(function (c) { return E.classifyColumns([c]).media.length > 0; });
    if (mappedMedia && clearingMedia) {
      issues.push({
        level: 'error',
        message: '「素材 Hash 映射」已生效，但同时又勾了清空素材引用，映射结果会被清掉。要带素材导入就把「素材引用」改成「强制保留」，或在跟随模式下关闭「清空素材引用列」。'
      });
    }
    if (mediaRand.changed > 0 && clearingMedia) {
      issues.push({
        level: 'error',
        message: '「素材随机」已生效（' + mediaRand.changed + ' 条），但清空素材引用已开启，随机出来的素材会被一起清掉。' +
          '把「素材引用」改成「强制保留」，或在跟随模式下关闭「清空素材引用列」。'
      });
    }
    (mediaRand.warnings || []).forEach(function (w) { issues.push(w); });

    // 7) 分批
    var batch = null;
    if (state.opts.batch !== 'off') {
      batch = E.batchRows(headers, cleaned, state.opts.batch, state.opts.batchSize);
    }

    var dupNames = E.countDuplicateAdNames(headers, cleaned);

    var plan = {
      headers: headers,
      importGeneration: importGeneration,
      linkPairs: pairs.map(function (p) { return { from: p.from, to: p.to }; }),
      rows: cleaned,
      rawRows: rows,
      mapIndex: sel.map(function (s) { return s.index; }),
      clearedColumns: Object.keys(map).filter(function (name) { return headers.indexOf(name) >= 0; }),
      clearedSet: set,
      renamed: uniq.renamed || [],
      advChanged: advApplied.changed || [],
      linkReplaced: linkRes.replaced || 0,
      linkColumns: linkRes.changed || [],
      psChanged: psRes.changed || [],
      mediaReplaced: mediaRes.replaced || 0,
      mediaChanged: mediaRes.changed || [],
      mediaRandom: mediaRand.changed || 0,
      mediaPoolSize: (mediaRand.pool && (mediaRand.pool.images + mediaRand.pool.videos)) || 0,
      mediaMisses: mediaRes.misses || [],
      langChanged: langRes.changed || 0,
      langRows: langRes.rowsChanged || [],
      langSlots: langRes.slots || [],
      langPin: langRes.pin || '',
      langPoolSize: langRes.poolSize || 0,
      langSkipped: langRes.skipped || { single: 0, pool: 0, noLang: 0, pin: 0 },
      langPinSlot: langRes.pinSlot == null ? null : langRes.pinSlot,
      langPinFilled: langRes.pinFilled || 0,
      langBundlesMoved: langRes.bundlesMoved || 0,
      langKeepSlots: langRes.keepSlots || 0,
      copyChanged: copyRes.changed || 0,
      copySlots: copyRes.slotsWritten || 0,
      copyLangs: copyRes.langs || [],
      copyBuiltin: (function () {
        var out = [];
        (copyRes.langs || []).forEach(function (l) {
          var k = String(l).toLowerCase();
          var hit = false;
          for (var key in state.copyMap) {
            if (String(key).toLowerCase() === k) { hit = true; break; }
          }
          if (!hit) out.push(l);
        });
        return out;
      })(),
      copyMissing: copyRes.missing || [],
      issues: issues,
      batch: batch,
      dupNames: dupNames,
      format: els.outFormat.value,
      fileName: (els.outName.value || 'clean_ads').trim()
    };
    return plan;
  }

  function recompute() {
    diffCache = null;
    renderStats();
    renderLangInfo();
    renderCopyInfo();
    if (!state.rows.length) { state.result = null; renderIssues(); renderExport(); renderDiff(); return; }
    if (!state.selected.size) { state.result = null; renderIssues(); renderExport(); renderDiff(); return; }
    var plan = computePlan();
    if (!plan) { state.result = null; renderExport(); return; }
    state.result = plan;
    state.issues = plan.issues;
    renderIssues();
    renderLinkHit();
    renderExport();
    renderDiff();
    renderRequiredChips();
    renderStatus();
    refreshMediaPool();
  }

  /* ---------------- 自检 ---------------- */
  function renderIssues() {
    var issues = state.issues || [];
    var errs = issues.filter(function (i) { return i.level === 'error'; });
    var warns = issues.filter(function (i) { return i.level === 'warn'; });
    els.cntErr.textContent = errs.length + ' 错误';
    els.cntWarn.textContent = warns.length + ' 警告';
    els.cntErr.classList.toggle('hidden', !errs.length);
    els.cntWarn.classList.toggle('hidden', !warns.length);

    els.issueList.textContent = '';
    if (!issues.length) {
      els.issueList.appendChild(h('div', { class: 'note note-ok' }, [
        h('span', { html: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.2 8.2l2 2 3.6-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
        h('span', { text: state.result ? '未发现会阻断导入的问题' : '解析后自动模拟 FB 批量导入校验，提前暴露必报错的问题。' })
      ]));
      return;
    }
    // 同一条问题命中多行时合并成一项，避免 5000 行刷屏
    var groups = [], gmap = {};
    issues.forEach(function (it) {
      var key = it.level + '|' + (it.col || '') + '|' + it.message;
      if (!gmap[key]) {
        gmap[key] = { level: it.level, message: it.message, col: it.col, rows: [], count: 0 };
        groups.push(gmap[key]);
      }
      // validateForImport 已经按同一句话聚合过（count>1），这里不能只 +1
      gmap[key].count += (it.count || 1);
      if (it.row && gmap[key].rows.length < 5) gmap[key].rows.push(it.row);
    });
    groups.sort(function (x, y) {
      if (x.level !== y.level) return x.level === 'error' ? -1 : 1;
      return y.count - x.count;
    });

    groups.slice(0, 30).forEach(function (g) {
      var icon = g.level === 'error'
        ? '<svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.8v3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11" r=".8" fill="currentColor"/></svg>'
        : '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M8 2.6l6 10.8H2L8 2.6z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.4v3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="11.2" r=".7" fill="currentColor"/></svg>';
      var loc = g.rows.length
        ? ('第 ' + g.rows[0] + ' 行' + (g.rows.length > 1 ? ' 等' : ''))
        : (g.col || '');
      var meta = [];
      if (loc) meta.push(loc);
      if (g.count > 1) meta.push('影响 ' + g.count + ' 行');
      var btn = h('button', { class: 'issue ' + (g.level === 'error' ? 'err' : 'warn') }, [
        h('span', { class: 'ico', html: icon }),
        h('span', { class: 'grow' }, [
          h('span', { class: 'msg', text: g.message }),
          meta.length ? h('span', { class: 'meta', text: meta.join(' · ') }) : null
        ])
      ]);
      if (g.rows.length) {
        btn.addEventListener('click', function () {
          var orig = state.result && state.result.mapIndex[g.rows[0] - 1];
          if (orig == null) return;
          var ti = -1;
          state.treeRows.forEach(function (row, k) { if (row.kind === 'a' && row.row === orig) ti = k; });
          if (ti >= 0) { switchTab('tree'); state.treeTable.scrollTo(ti); }
          else { switchTab('table'); state.tableTable.scrollTo(orig); }
        });
      }
      els.issueList.appendChild(btn);
    });
    if (groups.length > 30) {
      els.issueList.appendChild(h('p', { class: 'hint', text: '还有 ' + (groups.length - 30) + ' 类问题，完整清单见处理报告。' }));
    }
  }

  /* ---------------- 导出卡片 ---------------- */
  function renderExport() {
    var has = !!state.result;
    els.btnExport.disabled = !has || exporting;
    els.btnPreview.disabled = !has;
    els.btnReport.disabled = !has;
    // 素材清单只依赖原始行，有选中就能导
    els.btnMedia.disabled = !state.selected.size;
    els.expRows.textContent = has ? fmt.num(state.result.rows.length) : '0';
    if (has && state.result.batch) {
      els.expBatches.textContent = state.result.batch.batches.length + ' 批 · ZIP · ' + state.result.format.toUpperCase();
      els.expBatches.className = 'pill pill-violet';
    } else {
      els.expBatches.textContent = '单文件';
      els.expBatches.className = 'pill pill-line';
    }
  }

  /* ---------------- 预览弹层 ---------------- */
  function openPreview(plan, direct) {
    state.pendingExport = plan;
    var errs = plan.issues.filter(function (i) { return i.level === 'error'; });
    var warns = plan.issues.filter(function (i) { return i.level === 'warn'; });

    var body = document.createDocumentFragment();

    var kv = h('div', { class: 'kv' }, [
      h('span', { class: 'k', text: '导出条数' }), h('span', { class: 'num', text: fmt.num(plan.rows.length) + ' 条' }),
      h('span', { class: 'k', text: '输出格式' }), h('span', { text: plan.format === 'xlsx' ? 'Excel (.xlsx)' : plan.format === 'csv' ? 'CSV（无 BOM）' : 'TSV' }),
      h('span', { class: 'k', text: '清空列' }), h('span', { text: plan.clearedColumns.length + ' 列' + (plan.clearedColumns.length ? '：' + plan.clearedColumns.slice(0, 4).join('、') + (plan.clearedColumns.length > 4 ? ' …' : '') : '') }),
      h('span', { class: 'k', text: '名称改名' }), h('span', { text: plan.renamed.length ? plan.renamed.length + ' 个' : '无' }),
      h('span', { class: 'k', text: '高级改写' }), h('span', { text: plan.advChanged.length ? plan.advChanged.length + ' 列' : '未启用' })
    ]);
    if (plan.linkReplaced) {
      kv.appendChild(h('span', { class: 'k', text: '链接替换' }));
      kv.appendChild(h('span', { text: plan.linkReplaced + ' 处' }));
    }
    if (plan.psChanged && plan.psChanged.length) {
      kv.appendChild(h('span', { class: 'k', text: '产品集归一' }));
      kv.appendChild(h('span', { text: '已统一 ' + plan.psChanged.length + ' 列' }));
    }
    if (plan.mediaReplaced) {
      kv.appendChild(h('span', { class: 'k', text: '素材映射' }));
      kv.appendChild(h('span', { text: plan.mediaReplaced + ' 个 ID' }));
    }
    if (plan.mediaRandom) {
      kv.appendChild(h('span', { class: 'k', text: '素材随机' }));
      kv.appendChild(h('span', { text: plan.mediaRandom + ' 条 · 池 ' + plan.mediaPoolSize + ' 个（创意级共享，所有语言位同一套）' }));
    }
    if (plan.langChanged) {
      kv.appendChild(h('span', { class: 'k', text: '语言随机化' }));
      kv.appendChild(h('span', {
        text: plan.langChanged + ' 条 · ' + (plan.langSlots || []).length + ' 个语言位' +
          (plan.langKeepSlots && plan.langKeepSlots < (plan.langSlots || []).length ? '（用了 ' + plan.langKeepSlots + ' 个，其余留空）' : '') +
          (plan.langPin ? ' · 固定 ' + E.langLabel(plan.langPin) + '（逐行保留原版链接、文案和素材）' : '') +
          ' · 池 ' + plan.langPoolSize
      }));
    }
    if (plan.copyChanged) {
      kv.appendChild(h('span', { class: 'k', text: '文案随机化' }));
      kv.appendChild(h('span', {
        text: plan.copyChanged + ' 条 · ' + plan.copySlots + ' 个语言位（标题/正文/链接描述） · ' + plan.copyLangs.length + ' 种语言' +
          (plan.copyMissing && plan.copyMissing.length ? ' · 缺 ' + plan.copyMissing.length : '')
      }));
    }
    if (plan.batch) {
      kv.appendChild(h('span', { class: 'k', text: '分批' }));
      kv.appendChild(h('span', { text: plan.batch.reason + '（' + plan.batch.batches.length + ' 个 ' + plan.format.toUpperCase() + ' 打包成 ZIP）' }));
    }
    body.appendChild(h('div', { class: 'preview-block' }, [h('h4', { text: '本次改动' }), kv]));

    if (plan.renamed.length) {
      /* 同名重名在多个系列/广告组里会重复出现，原来会列出一串一模一样的东西。
         这里按 from→to+层级聚合，只显示「名字 → 新名字 ×N」。 */
      var groups = [];
      var gmap = {};
      plan.renamed.forEach(function (r) {
        var key = (r.from || '') + '\u0001' + (r.to || '') + '\u0001' + (r.level || '');
        if (!gmap[key]) {
          gmap[key] = { from: r.from, to: r.to, level: r.level, n: 0 };
          groups.push(gmap[key]);
        }
        gmap[key].n++;
      });

      var ul = h('ul', { class: 'preview-list' });
      groups.slice(0, 8).forEach(function (g) {
        ul.appendChild(h('li', {
          text: (g.from || '') + ' → ' + (g.to || '') +
            (g.level ? '（' + g.level + '）' : '') +
            (g.n > 1 ? ' ×' + g.n : '')
        }));
      });
      if (groups.length > 8) ul.appendChild(h('li', { text: '… 共 ' + groups.length + ' 种改名 / ' + plan.renamed.length + ' 处' }));
      body.appendChild(h('div', { class: 'preview-block' }, [h('h4', { text: '改名清单' }), ul]));
    }

    if (errs.length || warns.length) {
      var box = h('div', { class: 'col gap-6' });
      if (errs.length) box.appendChild(h('div', { class: 'note note-err', text: errs.length + ' 个错误：' + errs.slice(0, 2).map(function (e) { return e.message; }).join('；') + (errs.length > 2 ? ' …' : '') }));
      if (warns.length) box.appendChild(h('div', { class: 'note note-warn', text: warns.length + ' 个警告：' + warns.slice(0, 2).map(function (e) { return e.message; }).join('；') + (warns.length > 2 ? ' …' : '') }));
      body.appendChild(h('div', { class: 'preview-block' }, [h('h4', { text: '导入自检' }), box]));
    } else {
      body.appendChild(h('div', { class: 'note note-ok', text: '自检通过：没有发现会阻断导入的问题。' }));
    }

    if (plan.dupNames && plan.dupNames.groups) {
      body.appendChild(h('div', { class: 'note note-warn', style: { marginTop: '10px' }, text: '检测到 ' + plan.dupNames.groups + ' 组同名广告（' + plan.dupNames.ads + ' 条）。若导入时报「重复广告名」，请取消勾选「广告名保持原名」后重导。' }));
    }

    els.modalBody.textContent = '';
    els.modalBody.appendChild(body);
    els.modalTitle.textContent = direct ? '确认导出' : '导出前预览';
    els.modalOk.textContent = plan.batch ? '确认并下载 ZIP' : '确认导出';
    els.modalOk.classList.remove('hidden');
    els.modal.classList.remove('hidden');
  }

  function closeModal() {
    els.modal.classList.add('hidden');
    state.pendingExport = null;
  }

  /* ---------------- 写盘 ---------------- */
  /**
   * 素材清单：把所选广告的素材引用导出成 CSV，含空白的「目标账户 ID」列。
   * 用途：① 排查导入报错到底卡在哪一列；② 换素材库 / 重新上传后，填好新 ID 再贴回「素材 Hash 映射」。
   */
  async function exportMediaList() {
    var sel = selectedRows();
    if (!sel.length) { toast('请先选择要导出的广告', 'warn'); return; }
    var H = state.headers;
    var cols = E.findMediaColumns(H);
    if (!cols.length) { toast('这份文件里没有素材列', 'warn'); return; }
    var iC = H.indexOf('Campaign Name'), iS = H.indexOf('Ad Set Name'), iA = H.indexOf('Ad Name');
    var head = ['广告系列', '广告组', '广告名'].concat(cols).concat(['目标账户 ID（填这里）']);
    var rows = sel.map(function (s) {
      var r = s.row;
      return [iC >= 0 ? r[iC] : '', iS >= 0 ? r[iS] : '', iA >= 0 ? r[iA] : '']
        .concat(cols.map(function (c) { return r[H.indexOf(c)] || ''; }))
        .concat(['']);
    });
    var csv = E.serialize(head, rows, ',');
    var result = await U.downloadBlob('素材清单.csv', new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    if (!result.ok) { toast('素材清单导出失败：' + result.error, 'err', 5000); return; }
    toast((result.confirmed ? '已导出素材清单：' : '已发起素材清单下载：') + rows.length + ' 条广告 / ' + cols.length + ' 个素材列', result.confirmed ? 'ok' : 'info', 3600);
  }

  /* 分批包内文件名：扩展名跟随输出格式，并用 used 表给撞名的批次补 _2/_3。
     单拎出来是因为处理报告也要列这批文件名——不能为了拿个名字真去生成一遍 xlsx。 */
  function batchEntryNames(plan) {
    var ext = plan.format === 'tsv' ? '.tsv' : (plan.format === 'csv' ? '.csv' : '.xlsx');
    var used = Object.create(null);
    return plan.batch.batches.map(function (b) {
      var stem = E.safeFileName(b.name, 36);
      var name = stem + '_clean' + ext;
      for (var n = 2; used[name]; n++) name = stem + '_clean_' + n + ext;
      used[name] = true;
      return name;
    });
  }

  /* 分批导出的每个文件都按用户选定的格式生成。
     原来不管选 CSV 还是 TSV，分批一律吐 xlsx，格式选择被静默忽略；
     另外 safeFileName 会把 "/" ":" 等非法字符统一换成 "_"，
     两个不同系列名清洗后可能撞成同一个文件名，ZIP 里同名条目解压时会互相覆盖。 */
  function buildBatchEntries(plan) {
    var fmt = plan.format;
    var delim = fmt === 'tsv' ? '\t' : ',';
    var names = batchEntryNames(plan);
    return plan.batch.batches.map(function (b, i) {
      var data = fmt === 'xlsx'
        ? E.buildXlsx(plan.headers, b.rows)
        : new TextEncoder().encode(E.serializePlain(plan.headers, b.rows, delim));
      return { name: names[i], data: data };
    });
  }

  async function doExport(plan) {
    if (exporting) return;
    exporting = true;
    renderExport();
    try {
      var base = plan.fileName.replace(/[\\/:*?"<>|]/g, '_') || 'clean_ads';
      var blob, fname;
      if (plan.batch) {
        var entries = buildBatchEntries(plan);
        blob = new Blob([E.buildZip(entries)], { type: 'application/zip' });
        fname = base + '_分批' + entries.length + '批_' + plan.format.toUpperCase() + '.zip';
      } else if (plan.format === 'xlsx') {
        blob = new Blob([E.buildXlsx(plan.headers, plan.rows)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        fname = base + '_clean.xlsx';
      } else {
        var delim = plan.format === 'tsv' ? '\t' : ',';
        /* MIME 必须写对：Chrome 下载时会按 MIME 校正扩展名，
           text/plain 会把 clean_ads_clean.csv 存成 clean_ads_clean.txt。
           文件内容不变（仍然无 BOM），只是名字对了。 */
        var mime = plan.format === 'tsv'
          ? 'text/tab-separated-values;charset=utf-8'
          : 'text/csv;charset=utf-8';
        blob = new Blob([E.serializePlain(plan.headers, plan.rows, delim)], { type: mime });
        fname = base + '_clean.' + (plan.format === 'tsv' ? 'tsv' : 'csv');
      }
      var result = await U.downloadBlob(fname, blob);
      if (!result.ok) throw new Error(result.error || '下载失败');
      if (!result.confirmed) {
        toast('已发起下载：' + fname + '；浏览器未提供完成确认，一次性规则已保留', 'info', 5000);
        return;
      }
      state.lastExport = plan;
      store.set({ 'm01.lastExport': { name: fname, rows: plan.rows.length, at: Date.now() } }).catch(function () {});
      addQueueItem(fname, plan);
      toast('已保存到下载目录：' + fname, 'ok', 3600);
      if (plan.batch) {
        toast('分批导入请间隔 20-30 分钟，避免触发 Meta 风控（#1487470）', 'warn', 6000);
      }
      /* 替换规则是一次性的：导出成功就把这组规则清掉，
         免得下次打开（或者换一份文件）还挂着上一次的旧链接，悄悄替换掉别的东西。 */
      if (plan.importGeneration === importGeneration && state.linkPairs.length && plan.linkPairs.length) {
        // 仅清理这份导出实际使用且仍未被编辑的规则。
        state.linkPairs = state.linkPairs.filter(function (p) {
          return !plan.linkPairs.some(function (used) { return used.from === p.from && used.to === p.to; });
        });
        renderLinkPairs();
        /* 必须立刻落盘，不能走 saveLast()：那是 400ms 防抖，用户导出完直接关页面或刷新，
           定时器被卸载掉、store.set 从来没发出去，旧规则留在存档里，下次打开又挂回来。 */
        store.set({ 'm01.lastConfig': currentConfig() }).catch(function () {});
        setTimeout(recompute, 150);
      }
    } catch (e) {
      toast('导出失败：' + e.message, 'err', 5000);
    } finally {
      exporting = false;
      renderExport();
    }
  }

  function addQueueItem(fname, plan) {
    var item = h('div', { class: 'qitem' }, [
      h('div', { class: 'qname' }, [
        h('span', { class: 'grow truncate', text: fname, title: fname }),
        h('span', { class: 'pill pill-ok', text: fmt.num(plan.rows.length) + ' 条' })
      ]),
      h('div', { class: 'bar' }, [h('i', { style: { width: '100%' } })]),
      h('button', {
        class: 'btn btn-sm btn-ghost',
        text: '打开文件夹',
        onclick: function () {
          if (chrome && chrome.downloads && chrome.downloads.showDefaultFolder) chrome.downloads.showDefaultFolder();
          else toast('浏览器不支持直接打开下载目录', 'warn', 2600);
        }
      })
    ]);
    els.queue.prepend(item);
    while (els.queue.children.length > 4) els.queue.lastChild.remove();
  }

  /* ---------------- 变更对比 ---------------- */
  function renderDiff() {
    if (state.tab !== 'diff') return;
    var plan = state.result;
    if (!plan) {
      els.diffHost.classList.add('hidden');
      els.diffEmpty.classList.remove('hidden');
      els.diffCount.textContent = '0 处变更';
      return;
    }
    var headers = plan.headers;
    var nameIdx = ['Campaign Name', 'Ad Set Name', 'Ad Name'].map(function (n) { return headers.indexOf(n); })
      .filter(function (i) { return i >= 0; });

    function cellDiff(before, after) {
      var b = before == null ? '' : String(before);
      var a = after == null ? '' : String(after);
      if (b === a) return h('span', { class: 'cell-diff' }, [h('span', { class: 'same truncate', text: a || '—' })]);
      return h('span', { class: 'cell-diff' }, [
        b ? h('span', { class: 'old truncate', text: b.length > 60 ? b.slice(0, 60) + '…' : b }) : null,
        h('span', { class: 'new truncate', text: a ? (a.length > 60 ? a.slice(0, 60) + '…' : a) : '(清空)' })
      ]);
    }

    /* 单遍扫描 + 位图标记：原实现每格都 String() 一次并做 indexOf 线性查找，
       5 万行 × 40 列会产出 400 万临时字符串、几百万次数组查找，主线程直接卡死。
       这里只在「引用不相等」时才做一次规范化比较，列是否变化用 Uint8Array 打点。 */
    var cached = diffCache && diffCache.plan === plan ? diffCache : null;
    var rawRows = plan.rawRows || [];
    var nRows = plan.rows.length;
    var nCols = headers.length;
    var changedFlag = cached ? null : new Uint8Array(nCols);
    var rowHasChange = cached ? cached.rowHasChange : new Uint8Array(nRows);
    var cells = cached ? cached.cells : 0;
    if (!cached) for (var r = 0; r < nRows; r++) {
      var rawRow = rawRows[r];
      var row = plan.rows[r];
      if (!rawRow || !row) continue;
      for (var c = 0; c < nCols; c++) {
        var b = rawRow[c];
        var a = row[c];
        if (b === a) continue;
        /* 绝大多数单元格是字符串，直接比；只有非字符串（数字/null）才走规范化 */
        var bs = typeof b === 'string' ? b : (b == null ? '' : String(b));
        var as = typeof a === 'string' ? a : (a == null ? '' : String(a));
        if (bs === as) continue;
        cells++;
        rowHasChange[r] = 1;
        changedFlag[c] = 1;
      }
    }
    var changedCols = cached ? cached.changedCols : [];
    if (!cached) {
      for (var cf = 0; cf < nCols; cf++) if (changedFlag[cf]) changedCols.push(cf);
      diffCache = { plan: plan, cells: cells, rowHasChange: rowHasChange, changedCols: changedCols };
    }
    els.diffCount.textContent = cells + ' 处变更';

    if (!cells) {
      els.diffHost.classList.add('hidden');
      els.diffEmpty.classList.remove('hidden');
      return;
    }
    els.diffHost.classList.remove('hidden');
    els.diffEmpty.classList.add('hidden');

    var cols = [{
      key: '_n', label: '行', width: '52px',
      render: function (wrap) { return h('span', { class: 'mono muted', text: String(wrap.idx + 1) }); }
    }];
    nameIdx.forEach(function (ci) {
      cols.push({
        key: 'n' + ci, label: headers[ci], width: '190px',
        render: function (wrap) { return cellDiff(wrap.raw[ci], wrap.row[ci]); }
      });
    });
    changedCols.filter(function (ci) { return nameIdx.indexOf(ci) < 0; }).slice(0, 14).forEach(function (ci) {
      cols.push({
        key: 'd' + ci, label: headers[ci], width: '230px',
        render: function (wrap) { return cellDiff(wrap.raw[ci], wrap.row[ci]); }
      });
    });

    var rows = [];
    for (var ri = 0; ri < plan.rows.length; ri++) {
      if (state.onlyChanged && !rowHasChange[ri]) continue;
      rows.push({ row: plan.rows[ri], raw: plan.rawRows[ri], idx: ri });
    }

    var table = state.diffTable;
    table.opts.rowHeight = 46;
    table.rowHeight = 46;
    table.updateColumns(cols);
    table.setRows(rows);

    var shown = cols.length - 1 - nameIdx.length;
    if (changedCols.length - nameIdx.length > shown) {
      toast('变更列较多，仅展示前 ' + shown + ' 列，完整内容见处理报告', 'info', 3600);
    }
  }

  /* ---------------- 报告 ---------------- */
  function buildReport() {
    var p = state.result;
    if (!p) return '';
    var errs = p.issues.filter(function (i) { return i.level === 'error'; });
    var warns = p.issues.filter(function (i) { return i.level === 'warn'; });
    var L = [];
    L.push('# FB 广告跨账户导出 · 处理报告');
    L.push('');
    L.push('- 生成时间：' + fmt.time(Date.now()));
    L.push('- 源文件：' + state.files.map(function (f) { return f.name; }).join('、'));
    L.push('- 解析模式：' + (state.mode === 'fix' ? '修复导出（多语言块状重建）' : '标准解析'));
    L.push('- 导出条数：' + p.rows.length + ' 条 / ' + p.headers.length + ' 列');
    // 分批的文件扩展名由输出格式决定（CSV/TSV 分批不再冒充 xlsx），报告里必须跟着写对
    L.push('- 输出格式：' + (p.batch
      ? 'ZIP（' + p.batch.batches.length + ' 批，每批 ' + p.format.toUpperCase() + '）'
      : p.format.toUpperCase()));
    L.push('');
    L.push('## 清空的列（' + p.clearedColumns.length + '）');
    L.push('');
    L.push(p.clearedColumns.length ? p.clearedColumns.map(function (c) { return '`' + c + '`'; }).join('、') : '无');
    L.push('');
    L.push('## 名称改名（' + p.renamed.length + '）');
    L.push('');
    if (p.renamed.length) {
      p.renamed.slice(0, 100).forEach(function (r) {
        L.push('- ' + (r.level || '') + '：' + r.from + ' → ' + r.to);
      });
      if (p.renamed.length > 100) L.push('- … 共 ' + p.renamed.length + ' 项');
    } else L.push('无');
    L.push('');
    L.push('## 高级选项改写（' + p.advChanged.length + ' 列）');
    L.push('');
    L.push(p.advChanged.length ? p.advChanged.map(function (c) { return '`' + c + '`'; }).join('、') : '未启用');
    if (p.linkReplaced) {
      L.push('');
      L.push('## 链接替换');
      L.push('');
      L.push('共替换 ' + p.linkReplaced + ' 处，涉及列：' + p.linkColumns.join('、'));
    }
    if (p.psChanged && p.psChanged.length) {
      L.push('');
      L.push('## 产品集归一');
      L.push('');
      L.push('同一广告组内 Product Set ID 已统一，涉及列：' + p.psChanged.join('、'));
    }
    if (p.mediaReplaced) {
      L.push('');
      L.push('## 素材 Hash 映射');
      L.push('');
      L.push('已替换 ' + p.mediaReplaced + ' 个素材 ID，涉及列：' + (p.mediaChanged || []).join('、'));
      if (p.mediaMisses && p.mediaMisses.length) {
        L.push('');
        L.push('未命中 ' + p.mediaMisses.length + ' 条：' + p.mediaMisses.slice(0, 10).join('、'));
      }
    }
    if (p.mediaRandom) {
      L.push('');
      L.push('## 素材随机（过审用）');
      L.push('');
      L.push('已给 ' + p.mediaRandom + ' 条广告从素材池（' + p.mediaPoolSize + ' 个）里随机分配素材。');
      L.push('');
      L.push('素材是创意级共享：一条广告只有一套 Image Hash / Video ID，所有语言位（含固定语言位）共用同一套，不存在按语言位换素材。');
      L.push('');
    L.push('导入前确认：这些 Hash / Video ID 在目标账户素材库里存在；「素材引用」设为「强制保留」，或在跟随模式下关闭「清空素材引用列」。');
    }
    if (p.langChanged) {
      L.push('');
      L.push('## 多语言随机化（' + p.langChanged + ' 条）');
      L.push('');
      L.push('- 语言位：' + (p.langSlots || []).join('、'));
      if (p.langKeepSlots && p.langKeepSlots < (p.langSlots || []).length) {
        L.push('- 语言位使用数：' + p.langKeepSlots + ' / ' + (p.langSlots || []).length + '（其余位整版清空：语言、标题、正文、链接描述、投放链接）');
      }
      L.push('- 语言池：' + p.langPoolSize + ' 个候选');
      L.push('- 固定语言：' + (p.langPin ? E.langLabel(p.langPin) + '（' + p.langPin + '）' : '未固定'));
      var langSkip = p.langSkipped || {};
      if (langSkip.single) L.push('- 跳过单语言广告：' + langSkip.single + ' 条');
      if (p.langPin && p.langPinSlot != null) {
        L.push('- 固定语言位置：逐行识别，原位在使用范围内时保留，超出范围时整版移动到最后一个使用位。');
        L.push('- 固定的范围：整版原地不动（语言标签 + 标题/正文/链接描述 + 该位投放链接一字不改），素材为创意级共享，不随语言移动');
        if (langSkip.pin) L.push('- 原本没有该语言、已跳过固定的广告：' + langSkip.pin + ' 条（整条保持原样，不借别的语种的链接）');
        if (p.langPinFilled) L.push('- 原本没有该语言、已补位的广告：' + p.langPinFilled + ' 条（链接借该广告第一版，请复核）');
      }
      L.push('');
      L.push('| 行 | 广告名 | 原语言组 | 新语言组 |');
      L.push('| --- | --- | --- | --- |');
      var langRows = p.langRows || [];
      langRows.slice(0, 200).forEach(function (r) {
        L.push('| ' + r.row + ' | ' + String(r.adName || '').replace(/\|/g, '/') + ' | ' +
          (r.from || []).join(' / ') + ' | ' + (r.to || []).join(' / ') + ' |');
      });
      if (langRows.length > 200) L.push('| … | 共 ' + langRows.length + ' 条 |  |  |');
    }
    if (p.copyChanged) {
      L.push('');
      L.push('## 语言位文案随机化（' + p.copyChanged + ' 条 · ' + p.copySlots + ' 个语言位）');
      L.push('');
      L.push('- 覆盖语言：' + p.copyLangs.length + ' 种' + (p.copyLangs.length ? '（' + p.copyLangs.slice(0, 12).join('、') + (p.copyLangs.length > 12 ? ' 等' : '') + '）' : ''));
      L.push('- 文案来源：' + ((state.copyMeta && state.copyMeta.source) === 'online' ? ('文案源网站（' + (state.copyMeta.sentences || 0) + ' 句随机分配）') : '内置通用文案库'));
      if (state.copyMeta && state.copyMeta.source === 'online' && state.copyMeta.scripts) {
        L.push('- 抓到句子的文字系统：' + state.copyMeta.scripts.join('、'));
      }
      if (p.copyBuiltin && p.copyBuiltin.length) {
        L.push('- 这批广告里没抓到同文字句子的语言、已用内置库补母语文案：' +
          p.copyBuiltin.slice(0, 12).join('、') + (p.copyBuiltin.length > 12 ? ' 等' : ''));
      }
      if (p.copyMissing && p.copyMissing.length) {
        L.push('- 缺文案（保持原文案）：' + p.copyMissing.slice(0, 12).join('、') + (p.copyMissing.length > 12 ? ' 等' : ''));
      }
      L.push('');
      L.push('> 这些语言位的标题/正文/链接描述已换成与该广告内容无关的中性文案，按语言位当前语言书写，条与条之间不重复。');
    }
    L.push('');
    L.push('## 导入自检');
    L.push('');
    L.push('- 错误：' + errs.length + ' 条');
    L.push('- 警告：' + warns.length + ' 条');
    if (p.issues.length) {
      L.push('');
      L.push('| 级别 | 行 | 影响行数 | 列 | 说明 |');
      L.push('| --- | --- | --- | --- | --- |');
      p.issues.slice(0, 200).forEach(function (i) {
        L.push('| ' + (i.level === 'error' ? '错误' : '警告') + ' | ' + (i.row || '') + ' | ' +
          (i.count > 1 ? i.count : 1) + ' | ' + (i.col || '') + ' | ' + i.message.replace(/\|/g, '/') + ' |');
      });
    }
    if (p.batch) {
      L.push('');
      L.push('## 分批清单');
      L.push('');
      var entryNames = batchEntryNames(p);
      p.batch.batches.forEach(function (b, i) {
        L.push('- `' + entryNames[i] + '`：' + b.rows.length + ' 条（' + b.name + '）');
      });
      L.push('');
      L.push('> 逐批导入，批与批之间间隔 20-30 分钟。');
    }
    L.push('');
    L.push('## 备注');
    L.push('');
    L.push('- 默认清空 Campaign ID / Ad Set ID / Ad ID 与目录引用（Catalog ID / Product Set ID / Template URL），其余内容逐字保留。');
    L.push('- 素材引用（Image Hash / Video ID）默认保留。两个账户共享同一个商用素材库时这些 ID 通用，可以直接导入；不共享时用「素材 Hash 映射」换成目标账户的 ID。');
    L.push('- 目录引用（Catalog ID / Product Set ID / Template URL）默认清空，否则广告会被建成目录广告。原广告确为目录广告时，勾「保留目录引用」。');
    return L.join('\n');
  }

  function renderReport() {
    var md = buildReport();
    els.reportBody.innerHTML = mdToHtml(md);
  }

  function mdToHtml(md) {
    var lines = md.split('\n');
    var out = [], inList = false, inTable = false;
    function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    lines.forEach(function (ln) {
      if (/^\|/.test(ln)) {
        if (!inTable) { out.push('<table>'); inTable = true; }
        if (/^\|[\s-:|]+\|$/.test(ln)) return;
        var cells = ln.split('|').slice(1, -1).map(function (c) {
          return '<td>' + esc(c.trim()).replace(/`([^`]+)`/g, '<code>$1</code>') + '</td>';
        });
        out.push('<tr>' + cells.join('') + '</tr>');
        return;
      } else if (inTable) { out.push('</table>'); inTable = false; }

      if (/^-\s/.test(ln)) {
        if (!inList) { out.push('<ul>'); inList = true; }
        out.push('<li>' + esc(ln.slice(2)).replace(/`([^`]+)`/g, '<code>$1</code>') + '</li>');
        return;
      } else if (inList) { out.push('</ul>'); inList = false; }

      if (/^#\s/.test(ln)) out.push('<h1>' + esc(ln.slice(2)) + '</h1>');
      else if (/^##\s/.test(ln)) out.push('<h2>' + esc(ln.slice(3)) + '</h2>');
      else if (/^>\s/.test(ln)) out.push('<p class="muted">' + esc(ln.slice(2)) + '</p>');
      else if (ln.trim()) out.push('<p>' + esc(ln) + '</p>');
    });
    if (inList) out.push('</ul>');
    if (inTable) out.push('</table>');
    return out.join('\n');
  }

  /* ---------------- 标签页 ---------------- */
  function switchTab(tab) {
    state.tab = tab;
    Array.from(els.tabs.children).forEach(function (b) { b.classList.toggle('on', b.dataset.tab === tab); });
    ['tree', 'table', 'diff', 'report'].forEach(function (t) {
      var pane = document.getElementById('pane' + t.charAt(0).toUpperCase() + t.slice(1));
      if (pane) pane.classList.toggle('hidden', t !== tab);
    });
    els.treeTools.classList.toggle('hidden', tab !== 'tree');
    els.diffTools.classList.toggle('hidden', tab !== 'diff');
    els.tableTools.classList.toggle('hidden', tab !== 'table');
    if (tab === 'table') renderTable();
    if (tab === 'diff') renderDiff();
    if (tab === 'report') renderReport();
    if (tab === 'tree') renderTree();
  }

  /* ---------------- 链接替换行 ---------------- */
  /* 文件里所有链接列的取值（Link / Additional Link 1-9 / Display Link / CTA Link 等），
     给「旧链接」当候选；文件没导或者没有链接列时返回空数组 */
  function fileLinkOptions() {
    if (!state.headers || !state.headers.length || !state.rows || !state.rows.length) return [];
    try { return E.collectLinks(state.headers, state.rows, 200); } catch (e) { return []; }
  }

  var linkListSeq = 0;

  /* 替换规则到底命中了几处：光看两个输入框看不出效果，这里直接报数 */
  function renderLinkHit() {
    var el = els.linkHit;
    if (!el) return;
    var r = state.result;
    var cnt = (r && r.linkPairs && r.linkPairs.length) || 0;
    var n = (r && r.linkReplaced) || 0;
    if (!cnt) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.textContent = n
      ? '已替换 ' + n + ' 处（' + cnt + ' 组规则生效）'
      : '规则填了，但这 ' + cnt + ' 组在勾选的行里一处都没匹配上——检查协议、结尾斜杠、查询参数，或只填域名片段';
    el.classList.toggle('warn', !n);
  }

  /* 把文件里出现过的链接按域名归堆，点一下就变成一条替换规则的「旧链接」。
     老大原话：「链接要能自动识别导入文件里已有的链接」——先让人看见文件里到底有哪些域名，
     再决定换哪个，比让人对着空输入框手打靠谱。 */
  function hostOfLink(u) {
    var s = String(u == null ? '' : u).trim();
    if (!s) return '';
    try {
      var withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s;
      return new URL(withProto).hostname.replace(/^www\./i, '').toLowerCase();
    } catch (e) { return ''; }
  }

  function renderLinkDomains() {
    if (!els.linkDomains) return;
    els.linkDomains.textContent = '';
    if (els.linkScanHint) els.linkScanHint.textContent = '';
    if (!state.rows.length || !state.headers.length) return;
    var opts = fileLinkOptions();
    var tally = Object.create(null);
    opts.forEach(function (o) {
      var host = hostOfLink(o.url);
      if (!host) return;
      tally[host] = (tally[host] || 0) + (o.count || 1);
    });
    var hosts = Object.keys(tally).sort(function (a, b) { return tally[b] - tally[a]; });
    if (els.linkScanHint) {
      els.linkScanHint.textContent = hosts.length
        ? '文件里出现 ' + hosts.length + ' 个域名，点一下就把「旧链接」填成它'
        : '文件里没读到 http(s) 链接（' + state.rows.length + ' 行 / 链接候选 ' + opts.length + ' 个）';
    }
    if (!hosts.length) return;
    els.linkDomains.appendChild(h('p', {
      class: 'hint',
      text: '点域名就加一条替换规则，新链接自己填。只改链接列，正文和广告名不动。'
    }));
    hosts.slice(0, 12).forEach(function (host) {
      var used = state.linkPairs.some(function (p) { return (p.from || '') === host; });
      var btn = h('button', {
        class: used ? 'chip on' : 'chip',
        type: 'button',
        title: used ? '已经在规则里了' : '把 ' + host + ' 加成替换规则的「旧链接」',
        text: host + ' ×' + tally[host]
      });
      btn.addEventListener('click', function () {
        if (state.linkPairs.some(function (p) { return (p.from || '') === host; })) return;
        state.linkPairs.push({ from: host, to: '' });
        renderLinkPairs();
        recompute();
      });
      els.linkDomains.appendChild(btn);
    });
  }

  function renderLinkPairs() {
    renderLinkDomains();
    els.linkPairs.textContent = '';
    var links = fileLinkOptions();
    if (!state.linkPairs.length) {
      els.linkPairs.appendChild(h('p', {
        class: 'hint',
        text: links.length
          ? '未添加替换规则。留空 = 不替换。文件里有 ' + links.length + ' 个链接可以选。'
          : '未添加替换规则。留空 = 不替换。'
      }));
      return;
    }
    if (links.length) {
      els.linkPairs.appendChild(h('p', {
        class: 'hint',
        text: '「旧链接」点一下就是下拉，列的是这份文件里出现过的 ' + links.length + ' 个链接；也可以直接手打域名片段（例：example.com）。只改链接列，正文和广告名不动。'
      }));
    }
    state.linkPairs.forEach(function (p, i) {
      var listId = 'linkPick' + (++linkListSeq);
      var dl = h('datalist', { id: listId }, links.map(function (l) {
        return h('option', { value: l.url, label: l.column + ' ×' + l.count });
      }));
      var row = h('div', { class: 'pair-row col gap-4', style: { padding: '6px', border: '1px solid var(--line)', borderRadius: '8px' } }, [
        h('div', { class: 'row gap-6' }, [
          h('input', {
            class: 'input p-from',
            list: listId,
            placeholder: links.length ? '从下拉选文件里的链接，或手打域名片段' : '旧链接 / 域名片段',
            value: p.from || '',
            title: p.from || ''
          }),
          h('button', {
            class: 'btn btn-sm btn-ghost p-del', dataset: { idx: i }, title: '删除',
            html: '<svg viewBox="0 0 14 14" width="12" height="12"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
          })
        ]),
        h('input', { class: 'input p-to', placeholder: '新链接', value: p.to || '' }),
        dl
      ]);
      els.linkPairs.appendChild(row);
    });
    els.linkPairs.appendChild(h('p', { class: 'hint hidden', id: 'linkHit' }));
    els.linkHit = document.getElementById('linkHit');
    renderLinkHit();
  }

  /* ---------------- 预设 ---------------- */
  function currentConfig() {
    /* mediaRandom / langRandom / copyRandom 不写进存档：它们是一次性的改动，
       存进去下次打开又自动开，想导默认语言或目录广告时就报错。 */
    var adv = JSON.parse(JSON.stringify(state.adv));
    delete adv.mediaRandom;
    delete adv.langRandom;
    delete adv.copyRandom;
    return {
      epoch: CONFIG_EPOCH,
      opts: JSON.parse(JSON.stringify(state.opts)),
      adv: adv,
      linkPairs: JSON.parse(JSON.stringify(state.linkPairs)),
      mediaMap: els.mediaMap.value,
    mediaPool: els.mediaPool ? els.mediaPool.value : '',
    mediaOnlyEmpty: onlyEmptyChecked(),
    mediaMode: mediaMode(),
    mediaSnapshot: Object.assign({}, pulledMedia, { source: mediaSource }),
      langPool: els.langPool.value,
      format: els.outFormat.value
    };
  }

  function applyConfig(cfg) {
    if (!cfg) return;
    mediaGeneration++;
    var snapshot = normalizeMediaSnapshot(cfg.mediaSnapshot);
    pulledMedia = { images: snapshot.images, videos: snapshot.videos, files: { images: [], videos: [] }, unknown: [] };
    mediaSource = snapshot.source;
    Object.assign(state.opts, cfg.opts || {});
    /* 清理开关缺失时也回落默认，避免套用不完整预设时继承上一次的清空选择。 */
    state.opts.cleanDefault = !!(cfg.opts && cfg.opts.cleanDefault);
    state.opts.cleanMedia = !!(cfg.opts && cfg.opts.cleanMedia);
    state.opts.cleanOptional = !!(cfg.opts && cfg.opts.cleanOptional);
    if (cfg.epoch !== CONFIG_EPOCH) {
      // v1.8.0 保真基准：只清三个对象 ID，三层重名自动区分，目录值原样保留。
      state.opts.cleanDefault = false;
      state.opts.cleanMedia = false;
      state.opts.cleanOptional = false;
      state.opts.unique = true;
      state.opts.keepName = false;
      state.opts.productSet = false;
      state.opts.catalogMode = 'auto';
    }
    Object.assign(state.adv, cfg.adv || {});
    /* 素材随机 / 语言随机 / 语言位文案每次开新会话都强制关。
       开着的时候导出的是「带语言位的块状结构」：想导默认语言的普通广告、
       或者目录广告，结构对不上，导入直接报错。这两个属于「这一次特意要做的改动」，
       不该跨文件、跨天继承 —— 上一次开着，下一次忘了关就是这个结果。 */
    state.adv.mediaRandom = false;
    state.adv.langRandom = false;
    state.adv.copyRandom = false;
    /* 素材引用的强制档（keep / clear）也不跨代次继承。
       它比语言位更危险：选过一次 clear，之后每个文件都会把素材列洗掉，
       而界面上那个下拉框只是安安静静显示「清空素材引用」，不显眼。
       代次变了就退回 auto（跟随素材开关），用户要清再自己选一次。 */
    if (cfg.epoch !== CONFIG_EPOCH) state.adv.mediaRefs = 'auto';
    // 老存档迁移：地址列表如果还停留在老默认那两条（用户从没自己加过源），
    // 换成新的四条。用户改动过的列表一律原样保留，不硬塞。
    if (E.isLegacyCopySource(state.adv.copyUrls)) state.adv.copyUrls = E.COPY_SOURCE_DEFAULT;
    state.linkPairs = (cfg.linkPairs || []).slice();
    if (cfg.mediaMap) els.mediaMap.value = cfg.mediaMap;
    if (els.mediaPool) els.mediaPool.value = cfg.mediaPool || '';
    if (cfg.mediaOnlyEmpty != null) setOnlyEmpty(!!cfg.mediaOnlyEmpty);
    if (cfg.mediaMode && els.mediaMode) els.mediaMode.value = cfg.mediaMode;
    syncMediaMode(false);
    if (els.langPool) els.langPool.value = E.LANG_POOL_TEXT;  // 语言池固定内置，旧存档里的自定义池不再生效
    if (cfg.format) els.outFormat.value = cfg.format;
    syncControls();
    renderLinkPairs();
    recompute();
  }

  function syncControls() {
    els.optDefault.checked = state.opts.cleanDefault;
    els.optMedia.checked = state.opts.cleanMedia;
    els.optOptional.checked = state.opts.cleanOptional;
    els.optUnique.checked = state.opts.unique;
    els.optKeepName.checked = state.opts.keepName;
    els.optDedupe.checked = state.opts.dedupe;
    els.optProductSet.checked = state.opts.productSet;
    if (els.optCatalog) els.optCatalog.value = state.opts.catalogMode || 'auto';
    els.batchMode.value = state.opts.batch;
    els.batchSize.value = state.opts.batchSize;
    els.batchSizeRow.classList.toggle('hidden', state.opts.batch !== 'size');
    els.suffixStyle.value = state.opts.suffix;
    // 固定语言下拉的选项要先生成，否则下面按 [data-adv] 回填时值会被空选项吃掉
    renderLangOptions();
    Array.from(els.advBody.querySelectorAll('[data-adv]')).forEach(function (el) {
      var k = el.dataset.adv;
      if (el.type === 'checkbox') el.checked = !!state.adv[k];
      else {
        el.value = state.adv[k] == null ? '' : state.adv[k];
        // 旧存档里 mediaRefs 存的是 ''（没有 auto 这个选项），回落到跟随开关
        if (k === 'mediaRefs' && el.value === '') el.value = 'auto';
      }
    });
    syncAdvFolds();
  }

  /* 高级区：折叠块里有非默认值时自动展开（别让人猜参数藏在哪），
     顶部胶囊负责跳段——多语言排第一，其他段点一下就滚过去。 */
  function syncAdvFolds() {
    var folds = els.advBody.querySelectorAll('details.adv-fold');
    Array.prototype.forEach.call(folds, function (d) {
      var keys = Array.prototype.map.call(d.querySelectorAll('[data-adv]'), function (el) { return el.dataset.adv; });
      var touched = keys.some(function (k) {
        if (k === 'copyUrls') return false;              // 有默认源，不算"用户动过"
        var v = state.adv[k];
        if (k === 'mediaRefs') return !!v && v !== 'auto';
        if (k === 'copySource') return v === 'online';
        return v !== '' && v !== false && v != null;
      });
      if (!touched) {
        var mm = d.querySelector('#mediaMap');
        if (mm && mm.value.trim()) touched = true;
      }
      if (touched) d.open = true;
    });
    var hint = document.getElementById('copyFoldHint');
    if (hint) hint.textContent = state.adv.copyRandom ? '开' : '关';
  }

  function bindAdvNav() {
    var nav = document.getElementById('advNav');
    if (!nav) return;
    nav.addEventListener('click', function (e) {
      var b = e.target.closest('[data-jump]');
      if (!b) return;
      var sec = document.getElementById(b.dataset.jump);
      if (!sec) return;
      var fold = sec.querySelector('details.adv-fold');
      if (fold) fold.open = true;
      sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      Array.prototype.forEach.call(nav.querySelectorAll('.adv-nav-i'), function (x) {
        x.classList.toggle('on', x === b);
      });
    });
  }

  function loadPresets() {
    store.get(['m01.presets', 'm01.lastConfig', 'm01.copyMap', 'm01.mediaLibrary']).then(function (r) {
      state.presets = r['m01.presets'] || [];
      var cm = r['m01.copyMap'];
      if (cm && cm.map) { state.copyMap = cm.map; state.copyMeta = cm.meta || null; }
      renderPresets();
      if (r['m01.lastConfig']) applyConfig(r['m01.lastConfig']);
      state.mediaLibrary = normalizeMediaLibrary(r['m01.mediaLibrary']);
      var active = state.mediaLibrary.presets.find(function (p) { return p.id === state.mediaLibrary.activeId; });
      if (active) {
        setMediaSnapshot(active);
        els.mediaPresetName.value = active.name;
      }
      renderMediaLibrary();
      renderCopyInfo();
    }).catch(function (e) { toast('读取预设失败：' + e.message, 'err'); });
  }

  function renderPresets() {
    var cur = els.presetSelect.value;
    els.presetSelect.textContent = '';
    els.presetSelect.appendChild(h('option', { value: '', text: '— 选择已保存的预设 —' }));
    state.presets.forEach(function (p) {
      els.presetSelect.appendChild(h('option', { value: p.name, text: p.name }));
    });
    if (cur) els.presetSelect.value = cur;
  }

  function savePreset() {
    var name = prompt('预设名称', '我的预设 ' + (state.presets.length + 1));
    if (!name) return;
    var cfg = currentConfig();
    var next = state.presets.slice();
    var idx = next.findIndex(function (p) { return p.name === name; });
    var item = { name: name, config: cfg, savedAt: Date.now() };
    if (idx >= 0) next[idx] = item; else next.push(item);
    store.set({ 'm01.presets': next }).then(function () {
      state.presets = next;
      renderPresets();
      els.presetSelect.value = name;
      toast('已保存预设「' + name + '」', 'ok');
    }).catch(function (e) { toast('预设保存失败：' + e.message, 'err'); });
  }

  function applyPreset() {
    var name = els.presetSelect.value;
    if (!name) { toast('先选择一个预设', 'warn'); return; }
    var p = state.presets.find(function (x) { return x.name === name; });
    if (!p) return;
    applyConfig(p.config);
    saveLast();
    toast('已套用预设「' + name + '」', 'ok');
  }

  function deletePreset() {
    var name = els.presetSelect.value;
    if (!name) return;
    var next = state.presets.filter(function (p) { return p.name !== name; });
    store.set({ 'm01.presets': next }).then(function () {
      state.presets = next;
      renderPresets();
      toast('已删除「' + name + '」', 'ok');
    }).catch(function (e) { toast('预设删除失败：' + e.message, 'err'); });
  }

  function exportPresets() {
    var data = JSON.stringify({ type: 'fb-ad-exporter-presets', version: 2, presets: state.presets }, null, 2);
    return U.downloadBlob('fb_exporter_presets.json', new Blob([data], { type: 'application/json' })).then(function (result) {
      if (!result.ok) toast('预设导出失败：' + result.error, 'err', 5000);
    });
  }

  function importPresets(e) {
    var f = e.target.files[0];
    if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      try {
        var obj = JSON.parse(r.result);
        var list = obj.presets || obj;
        if (!Array.isArray(list)) throw new Error('格式不正确');
        var next = state.presets.slice();
        list.forEach(function (p) {
          if (!p || !p.name) return;
          var idx = next.findIndex(function (x) { return x.name === p.name; });
          if (idx >= 0) next[idx] = p; else next.push(p);
        });
        store.set({ 'm01.presets': next }).then(function () {
          state.presets = next;
          renderPresets();
          toast('已导入 ' + list.length + ' 个预设', 'ok');
        }).catch(function (e) { toast('预设导入失败：' + e.message, 'err'); });
      } catch (err) { toast('导入失败：' + err.message, 'err'); }
    };
    r.readAsText(f);
    e.target.value = '';
  }

  var saveTimer = null;
  function saveLast() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      store.set({ 'm01.lastConfig': currentConfig() }).catch(function (e) { toast('保存最近配置失败：' + e.message, 'err'); });
    }, 400);
  }

  function restoreLast() {
    // loadPresets 里已恢复
  }

  /* ---------------- 帮助 ---------------- */
  function openHelp() {
    var body = h('div', { class: 'col gap-10' }, [
      h('div', { class: 'note note-brand', text: '默认清空对象 ID 和目录引用，素材引用保留——共享同一个商用素材库的账户之间素材 ID 通用，可以直接带过去。' }),
      h('div', { class: 'preview-block' }, [
        h('h4', { text: '为什么官方文件导入会报错' }),
        h('ul', { class: 'preview-list' }, [
          h('li', { text: '对象 ID 带着原账户身份 → 清空后 FB 才按「新建」处理。' }),
          h('li', { text: '多语言（语言开关）导出是块状结构，不带引号 → 任何标准 CSV 解析都会串列，需要「修复导出」。' }),
          h('li', { text: '素材 ID 是账户级的 → 共享同一个商用素材库时通用，不共享就要用「素材 Hash 映射」换成目标账户的 ID。' }),
          h('li', { text: '目录引用有值 → FB 把广告识别成目录广告，打开系列就看到目录被开启。' }),
          h('li', { text: '同一广告组下同名广告会被合并 → 需要名称唯一化。' }),
          h('li', { text: '目录广告每行 Product Set ID 不同 → 需要产品集归一。' })
        ])
      ]),
      h('div', { class: 'preview-block' }, [
        h('h4', { text: '推荐流程' }),
        h('ul', { class: 'preview-list' }, [
          h('li', { text: '① 从广告管理器导出（建议带语言开关列）' }),
          h('li', { text: '② 拖进左侧，确认「导入自检」为 0 错误' }),
          h('li', { text: '③ 在广告树里勾选要带走的广告' }),
          h('li', { text: '④ 导出 xlsx → 在目标账户走批量导入（新建模式）' }),
          h('li', { text: '⑤ 超过 100 条时用「分批导出」，逐批导入、间隔 20-30 分钟' })
        ])
      ]),
      h('div', { class: 'note note-warn', text: '快捷键：Ctrl/Cmd + S 直接导出；Esc 关闭弹层。' }),
      h('div', { class: 'preview-block' }, [
        h('h4', { text: '关于' }),
        h('ul', { class: 'preview-list' }, [
          h('li', { text: 'FB 全能工作台 · 王老吉团队 · MIT License' }),
          h('li', { text: '项目主页：https://github.com/HankyTeosn/fb-workbench' })
        ])
      ])
    ]);
    els.modalBody.textContent = '';
    els.modalBody.appendChild(body);
    els.modalTitle.textContent = '使用说明';
    els.modalOk.classList.add('hidden');
    els.modal.classList.remove('hidden');
  }

  document.addEventListener('DOMContentLoaded', init);

  /* 供 popup / 预览 harness 调用的最小接口 */
  window.FBWorkbench = {
    loadText: function (name, text) {
      var u8 = new TextEncoder().encode(text);
      return parseBuffers([{ name: name, size: u8.length, u8: u8 }]);
    },
    openHelp: openHelp,
    state: state
  };
})();
