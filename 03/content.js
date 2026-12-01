// FB 资料库素材下载器 v2 · 内容脚本
// 在广告资料库每条视频卡片上注入勾选框与下载按钮，并提供批量下载 + 队列抽屉。
// 优先使用被动采集记录匹配素材，未命中时沿用旧视频源探测。
(() => {
  'use strict';
  if (window.__FBADL_V2__) return;
  window.__FBADL_V2__ = true;

  var adStore = new Map();
  var mediaIndex = new Map();
  // document_start 即开始收包，DOM 挂载仍等到 DOMContentLoaded。
  window.addEventListener('message', (event) => {
    try {
      const m = event.data;
      if (event.source !== window || event.origin !== location.origin || !m ||
        m.source !== 'fbworkbench-ad-bridge' || m.kind !== 'ad-graphql' ||
        typeof m.body !== 'string' || m.body.length >= 8 * 1024 * 1024) return;
      window.FBAdParse.parse(m.body).forEach((record) => {
        const merged = window.FBAdParse.merge(adStore.get(record.adArchiveId), record);
        adStore.set(record.adArchiveId, merged);
        merged.media.forEach((media) => {
          [media.url, media.hd, media.sd, media.cover].filter(Boolean).forEach((url) => {
            // 同一素材被多个广告复用时归属不唯一，保持未知。
            if (mediaIndex.has(url) && mediaIndex.get(url) !== merged.adArchiveId) mediaIndex.set(url, null);
            else mediaIndex.set(url, merged.adArchiveId);
          });
        });
      });
      if (document.body) scanDebounced();
    } catch (e) { /* 非预期消息或解析失败不影响下载 */ }
  });

  function collectPage() {
    return Array.from(adStore.values()).sort((a, b) => a.adArchiveId < b.adArchiveId ? -1 : a.adArchiveId > b.adArchiveId ? 1 : 0);
  }
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m && m.__m === 'm03' && m.type === 'collectPage') respond({ ok: true, records: collectPage() });
  });

  function recordFor(urls) {
    if (urls.some((u) => mediaIndex.has(u) && mediaIndex.get(u) === null)) return null;
    const ids = new Set(urls.map((u) => mediaIndex.get(u)).filter(Boolean));
    return ids.size === 1 ? adStore.get(Array.from(ids)[0]) : null;
  }
  function recordSources(record) {
    const out = [];
    record.media.filter((m) => m.type === 'video').forEach((m) => {
      if (m.hd) out.push({ url: m.hd, label: '高清HD' });
      if (m.sd) out.push({ url: m.sd, label: '标清SD' });
      out.push({ url: m.url, label: '视频' });
    });
    return out;
  }

  const MAX_CLIMB = 14;
  const selected = new Set();
  let drawerOpen = false;
  let queueCache = [];
  let pollTimer = null;
  let panel = null;

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* 公共库（shared/js，由 manifest 在本脚本之前注入） */
  const K = window.FBKit;
  const debounce = K.debounce;
  const esc = K.esc;
  const fmtSize = K.fmt.size;

  function resOf(v) {
    return v && v.videoWidth > 0 && v.videoHeight > 0 ? v.videoWidth + '×' + v.videoHeight : null;
  }
  function idTokens(u) {
    return u ? (u.match(/\d{10,}/g) || []) : [];
  }
  function efgInfo(url) {
    try {
      const u = new URL(url);
      let efg = u.searchParams.get('efg');
      if (!efg) return null;
      let b64 = efg.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    } catch (e) {
      return null;
    }
  }
  function qualityLabel(url) {
    const info = efgInfo(url);
    const tag = info && (info.vencode_tag || info.encoding_tag);
    if (tag) {
      const m = String(tag).match(/C3\.(\d{2,4})/i);
      if (m) return m[1] + 'P';
    }
    return null;
  }

  /* ---------------- 卡片定位 ---------------- */
  function findCard(video) {
    const anchor = video.closest('[data-testid="ad-content-body-video-container"]');
    let el = anchor || video.parentElement;
    let card = null;
    let lastSingle = null;
    for (let i = 0; i < MAX_CLIMB && el; i++) {
      const r = el.getBoundingClientRect();
      const vids = el.querySelectorAll('video').length;
      if (r.width >= 260 && vids === 1) {
        lastSingle = el;
        const txt = (el.innerText || '').trim();
        if (txt.length >= 12 && r.height >= 120 && r.height <= 2400) card = el;
      } else if (r.height > 4000) break;
      el = el.parentElement;
    }
    return card || lastSingle || video.closest('[data-lynx-uri]') || video.parentElement || null;
  }

  /* ---------------- 视频源 ---------------- */
  function collectCandidates(video) {
    const set = new Set();
    const add = (u) => { if (u && /^https?:/i.test(u)) set.add(u); };
    if (video.currentSrc) add(video.currentSrc);
    if (video.src) add(video.src);
    $$('source[src]', video).forEach((s) => add(s.src));
    const record = recordFor(Array.from(set));
    if (record) {
      recordSources(record).forEach((s) => add(s.url));
      return Array.from(set);
    }

    const tokens = idTokens(video.currentSrc || video.src || '');
    let matched = 0;
    performance.getEntriesByType('resource').forEach((e) => {
      if (e.initiatorType !== 'media' && !/video\..*?\.fbcdn\.net|scontent.*?\.fbcdn\.net/i.test(e.name)) return;
      if (!/\.mp4|\.m4v|video/i.test(e.name)) return;
      if (tokens.length && tokens.some((t) => e.name.indexOf(t) >= 0)) { add(e.name); matched++; }
    });
    if (!tokens.length && matched === 0) {
      performance.getEntriesByType('resource')
        .filter((e) => e.initiatorType === 'media' && /\.mp4/i.test(e.name))
        .sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0))
        .slice(0, 4)
        .forEach((e) => add(e.name));
    }
    return Array.from(set);
  }

  function extractEmbedded(tokens, record) {
    if (record) return recordSources(record);
    // FB 页面 script 总量可达数 MB，同步拼接 + 正则扫全文会阻塞主线程。
    // 先用 token 预过滤：只保留真正含目标视频 ID 的 script（通常 <100KB）。
    const scripts = $$('script').filter((s) => s.textContent);
    let picked = scripts;
    if (tokens && tokens.length) {
      const hit = scripts.filter((s) => {
        const t = s.textContent;
        return tokens.some((k) => t.indexOf(k) >= 0);
      });
      if (hit.length) picked = hit;
    }
    const hay = picked.map((s) => s.textContent).join('\n');
    const re = /"(video_hd_url|video_sd_url|watermarked_video_hd_url|watermarked_video_sd_url|playable_url_quality_hd|playable_url_quality_sd|playable_url|hd_src|sd_src)"\s*:\s*"([^"]+)"/g;
    const out = [];
    let m;
    while ((m = re.exec(hay))) {
      let url;
      try { url = JSON.parse('"' + m[2] + '"'); } catch (e) { continue; }
      if (!/^https?:/i.test(url)) continue;
      const key = m[1];
      let label = '默认';
      if (/watermarked/.test(key)) label = /hd|1080|720/.test(key) ? '高清HD（水印）' : '标清SD（水印）';
      else if (/hd|1080|720/.test(key)) label = '高清HD';
      else if (/sd|480|360/.test(key)) label = '标清SD';
      out.push({ url, label });
    }
    // 同一视频的多种地址：用视频 ID 过滤；过滤不到就全给
    if (tokens && tokens.length) {
      const hit = out.filter((o) => tokens.some((t) => o.url.indexOf(t) >= 0));
      if (hit.length) return hit;
    }
    return out;
  }

  function extractPageName(card) {
    for (const a of $$('a[href]', card)) {
      const href = a.getAttribute('href') || '';
      const txt = (a.innerText || '').trim();
      if (txt && txt.length >= 2 && txt.length <= 60 && /(page_id=|pages\/|profile\.php|facebook\.com\/[a-zA-Z0-9._-]+)/.test(href)) {
        return txt;
      }
    }
    const first = (card.innerText || '').trim().split('\n')[0];
    return first && first.length <= 60 ? first : 'facebook-ad';
  }

  function buildModel(video) {
    const card = findCard(video);
    if (!card) return null;
    const tokens = idTokens(video.currentSrc || video.src || '');
    const cands = collectCandidates(video);
    let record = recordFor([video.currentSrc, video.src].concat($$('source[src]', video).map((s) => s.src)));
    if (!record && tokens.length) record = recordFor(cands.filter((u) => tokens.some((t) => u.indexOf(t) >= 0)));
    let embedded = extractEmbedded(tokens, record);
    if (!record && tokens.length) {
      record = recordFor(embedded.map((s) => s.url).filter((u) => tokens.some((t) => u.indexOf(t) >= 0)));
      if (record) embedded = extractEmbedded(tokens, record);
    }
    const page = record && record.pageName || extractPageName(card);
    const list = [];
    const seen = new Set();
    const push = (url, label, res) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      list.push({ url, label: label || qualityLabel(url) || '视频', res: res || null });
    };
    embedded.forEach((e) => push(e.url, e.label));
    cands.filter((u) => !record || mediaIndex.get(u) === record.adArchiveId).forEach((u) => push(u, qualityLabel(u), null));
    if (!list.length && video.currentSrc) push(video.currentSrc, '当前播放', resOf(video));
    return {
      card, page,
      adArchiveId: record ? record.adArchiveId : null,
      pageName: record ? record.pageName : null,
      startDate: record ? record.startDate : null,
      duration: video.duration && isFinite(video.duration) ? Math.round(video.duration) : null,
      poster: video.poster || null,
      res: resOf(video),
      sources: list
    };
  }

  function bestSource(model, prefer) {
    if (!model || !model.sources.length) return null;
    const s = model.sources;
    if (prefer === 'hd') {
      return s.find((x) => /1080|720|高清|HD/i.test(x.label)) || s[0];
    }
    return s.find((x) => /360|480|标清|SD/i.test(x.label)) || s[0];
  }

  /* ---------------- 卡片 UI ---------------- */
  function markCard(card) {
    if (card.dataset.fbadlMounted) return;
    card.dataset.fbadlMounted = '1';
    card.classList.add('fbadl-card');

    const pick = document.createElement('label');
    pick.className = 'fbadl-pick';
    pick.title = '勾选后批量下载';
    pick.innerHTML = '<input type="checkbox" class="fbadl-check"><span class="fbadl-tick"></span>';
    const input = pick.querySelector('input');
    input.addEventListener('change', () => {
      if (input.checked) selected.add(card); else selected.delete(card);
      card.classList.toggle('fbadl-selected', input.checked);
      syncBatchBar();
    });
    pick.addEventListener('click', (e) => e.stopPropagation());

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fbadl-btn';
    btn.title = '下载该视频';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17"><path d="M12 3v11m0 0l-4-4m4 4l4-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 18.5h14" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const video = card.querySelector('video');
      if (!video) return;
      openQualityPanel(btn, video);
    });

    card.appendChild(pick);
    card.appendChild(btn);
  }

  /** 撤销标记：SPA 重渲染后旧节点会残留按钮/勾选态，必须能清干净 */
  function unmarkCard(card) {
    if (!card) return;
    selected.delete(card);
    card.classList.remove('fbadl-card', 'fbadl-selected');
    delete card.dataset.fbadlMounted;
    Array.from(card.children).forEach((el) => {
      if (el.classList && (el.classList.contains('fbadl-pick') || el.classList.contains('fbadl-btn'))) el.remove();
    });
  }

  /* ---------------- 清晰度面板 ---------------- */
  function closePanel() {
    if (panel) { panel.remove(); panel = null; }
  }

  /* 面板头：页面名 + 分辨率 / 时长 */
  function panelHead(model) {
    const head = document.createElement('div');
    head.className = 'fbadl-p-head';
    /* 用 model.page：buildModel 里它是「抓到的包优先、抓不到就从卡片文字里提」（:208），
       已经兜过底。model.pageName 只在有包时才有值，用它面板头会常年显示「归属未知」。 */
    head.innerHTML = '<b>' + esc(model.page || '归属未知') + '</b><span>' +
      (model.res ? model.res : '画质未知') + (model.duration ? ' · ' + model.duration + 's' : '') + '</span>';
    return head;
  }

  /* 面板列表：每个可用源一行，点击即入队 */
  function panelList(model) {
    const list = document.createElement('div');
    list.className = 'fbadl-p-list';
    model.sources.forEach((s) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'fbadl-p-row';
      row.innerHTML = '<span class="q">' + esc(s.label) + '</span>' +
        '<span class="d">' + (s.res ? esc(s.res) : '点击下载') + '</span>';
      row.addEventListener('click', () => {
        enqueue([{ url: s.url, page: model.page, quality: s.label, res: s.res }]);
        closePanel();
        openDrawer();
      });
      list.appendChild(row);
    });
    return list;
  }

  /* 面板脚：可用清晰度计数；不再使用全页清单猜测卡片归属。 */
  function panelFoot(model) {
    const foot = document.createElement('div');
    foot.className = 'fbadl-p-foot';
    foot.innerHTML = '<span>' + model.sources.length + ' 个可用清晰度</span>';
    return foot;
  }

  /* 定位：默认贴按钮右下；下方放不下就翻到上方；左右各留 12px 边距 */
  function placePanel(anchor) {
    const r = anchor.getBoundingClientRect();
    const pw = 268;
    let left = r.right - pw;
    left = Math.max(12, Math.min(left, window.innerWidth - pw - 12));
    let top = r.bottom + 8;
    if (top + 260 > window.innerHeight) top = Math.max(12, r.top - 268);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  function openQualityPanel(anchor, video) {
    closePanel();
    const model = buildModel(video);
    panel = document.createElement('div');
    panel.className = 'fbadl-panel';
    if (!model || !model.sources.length) {
      panel.innerHTML = '<div class="fbadl-p-empty">未检测到可下载的视频源。让视频播放几秒后重试。</div>';
    } else {
      panel.appendChild(panelHead(model));
      panel.appendChild(panelList(model));
      panel.appendChild(panelFoot(model));
    }
    document.body.appendChild(panel);
    placePanel(anchor);
  }

  // 常驻监听（只在 boot 里注册一次）：打开面板的点击已被 stopPropagation 拦下，
  // 不会自己把自己关掉，因此不需要每次 open 都重新 addEventListener。
  function onDocClick(e) {
    if (panel && !panel.contains(e.target)) closePanel();
  }

  /* ---------------- 批量条 ---------------- */
  let batchBar = null;
  function syncBatchBar() {
    if (!selected.size) {
      if (batchBar) { batchBar.remove(); batchBar = null; }
      return;
    }
    if (!batchBar) {
      batchBar = document.createElement('div');
      batchBar.className = 'fbadl-batch';
      batchBar.innerHTML =
        '<span class="cnt">已选 <b>0</b> 条</span>' +
        '<button type="button" class="primary" data-a="hd">下载高清</button>' +
        '<button type="button" data-a="sd">下载标清</button>' +
        '<button type="button" data-a="clear">清空</button>';
      batchBar.addEventListener('click', (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        if (a.dataset.a === 'clear') {
          selected.forEach((c) => {
            c.classList.remove('fbadl-selected');
            const i = c.querySelector('.fbadl-check');
            if (i) i.checked = false;
          });
          selected.clear();
          syncBatchBar();
          return;
        }
        batchDownload(a.dataset.a);
      });
      document.body.appendChild(batchBar);
    }
    batchBar.querySelector('b').textContent = selected.size;
  }

  function batchDownload(prefer) {
    const items = [];
    selected.forEach((card) => {
      const video = card.querySelector('video');
      if (!video) return;
      const model = buildModel(video);
      const src = bestSource(model, prefer);
      if (src && model) {
        items.push({ url: src.url, page: model.page, quality: src.label, res: src.res });
      }
    });
    if (!items.length) { toast('没找到可下载的视频源'); return; }
    enqueue(items);
    openDrawer();
  }

  /* ---------------- 队列抽屉 ---------------- */
  function ensureFab() {
    if ($('.fbadl-fab')) return;
    const fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'fbadl-fab';
    fab.title = '下载队列';
    fab.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 4v9m0 0l-3.2-3.2M12 13l3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 17.5h14" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg><span class="badge" hidden>0</span>';
    fab.addEventListener('click', () => (drawerOpen ? closeDrawer() : openDrawer()));
    document.body.appendChild(fab);
    refreshFab();
  }

  function refreshFab() {
    const fab = $('.fbadl-fab');
    if (!fab) return;
    const active = queueCache.filter((q) => q.state === 'pending' || q.state === 'running').length;
    const badge = fab.querySelector('.badge');
    if (active) {
      badge.hidden = false;
      badge.textContent = active;
      fab.classList.add('busy');
    } else {
      badge.hidden = true;
      fab.classList.remove('busy');
    }
  }

  function openDrawer() {
    drawerOpen = true;
    let d = $('.fbadl-drawer');
    if (!d) {
      d = document.createElement('div');
      d.className = 'fbadl-drawer';
      d.innerHTML =
        '<div class="fbadl-d-head"><b>下载队列</b><span class="sub"></span><button type="button" class="x" title="收起">×</button></div>' +
        '<div class="fbadl-d-list"></div>' +
        '<div class="fbadl-d-foot"><button type="button" data-a="retry">重试失败</button><button type="button" data-a="clear">清空已完成</button></div>';
      d.querySelector('.x').addEventListener('click', closeDrawer);
      d.querySelector('[data-a="retry"]').addEventListener('click', () => send({ type: 'retryFailed' }));
      d.querySelector('[data-a="clear"]').addEventListener('click', () => send({ type: 'clearDone' }));
      d.addEventListener('click', (e) => {
        const c = e.target.closest('[data-cancel]');
        if (c) send({ type: 'cancel', id: c.dataset.cancel });
      });
      document.body.appendChild(d);
    }
    d.classList.add('open');
    renderQueue();
    // 首次拉一次，之后靠 background 的 queueUpdate 推送（不再 900ms 轮询）
    pollQueue();
  }

  function closeDrawer() {
    drawerOpen = false;
    const d = $('.fbadl-drawer');
    if (d) d.classList.remove('open');
  }

  function renderQueue() {
    const d = $('.fbadl-drawer');
    if (!d) return;
    const list = d.querySelector('.fbadl-d-list');
    const done = queueCache.filter((q) => q.state === 'done').length;
    const active = queueCache.filter((q) => q.state === 'running' || q.state === 'pending').length;
    d.querySelector('.sub').textContent = queueCache.length ? (done + ' 完成 · ' + active + ' 进行中') : '';
    if (!queueCache.length) {
      list.innerHTML = '<div class="fbadl-d-empty">队列是空的。勾选卡片或点右上角按钮开始下载。</div>';
      return;
    }
    list.innerHTML = '';
    queueCache.slice().reverse().forEach((q) => {
      /* 完成的就画满：total 是 HEAD 报的，跟实际字节数经常对不上，
         按 bytes/total 算会出现「已完成 87%」。下拉窗那边也是这么做的。 */
      const pct = q.state === 'done' ? 100 : (q.total ? Math.min(100, Math.round(q.bytes / q.total * 100)) : 0);
      const stateText = q.state === 'done' ? '已完成'
        : q.state === 'failed' ? ('失败 · ' + (q.error || ''))
          : q.state === 'canceled' ? '已取消'
            : q.state === 'running' ? (q.total ? fmtSize(q.bytes) + ' / ' + fmtSize(q.total) : fmtSize(q.bytes) || '下载中')
              : '排队中';
      const row = document.createElement('div');
      row.className = 'fbadl-q ' + q.state;
      row.innerHTML =
        '<div class="q-top"><span class="q-name" title="' + esc(q.filename) + '">' + esc(q.filename || q.page) + '</span>' +
        (q.state === 'running' ? '<button type="button" class="q-x" data-cancel="' + q.id + '" title="取消">×</button>' : '') +
        '</div>' +
        '<div class="q-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="q-meta"><span>' + esc(stateText) + '</span><span>' + esc(q.quality || '') + '</span></div>';
      list.appendChild(row);
    });
  }

  function pollQueue() {
    send({ type: 'getQueue' }).then((r) => {
      if (!r || !r.ok) return;
      queueCache = r.queue || [];
      refreshFab();
      if (drawerOpen) renderQueue();
    });
  }

  /* ---------------- 消息 ---------------- */
  const send = K.sendBg;

  function enqueue(items) {
    if (!items || !items.length) return;
    send({ type: 'enqueue', items }).then((r) => {
      if (r && r.ok) {
        queueCache = r.queue || [];
        refreshFab();
        if (drawerOpen) renderQueue();
        toast('已加入队列 ' + r.added + ' 条');
      } else {
        toast('加入队列失败：' + ((r && r.error) || '未知错误'));
      }
    });
  }

  function toast(msg) {
    let t = $('.fbadl-toast');
    if (!t) {
      t = document.createElement('div');
      t.className = 'fbadl-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  /* ---------------- 扫描 ---------------- */
  function scanImageAds() {
    $$('[data-fbadl-collected]').forEach((card) => {
      delete card.dataset.fbadlCollected;
      Array.from(card.children).filter((n) => n.classList.contains('fbadl-collected')).forEach((n) => n.remove());
    });
    $$('img[src*="scontent"]').forEach((img) => {
      const record = recordFor([img.currentSrc, img.src]);
      if (!record || !record.media.some((m) => m.type === 'image' && (m.url === img.src || m.url === img.currentSrc))) return;
      const card = img.closest('div[role="article"]') || img.parentElement;
      if (!card || card.dataset.fbadlCollected) return;
      card.dataset.fbadlCollected = record.adArchiveId;
      const badge = document.createElement('span');
      badge.className = 'fbadl-collected';
      badge.textContent = '已采集 · ' + (record.pageName || '主页未知') + ' · ' + record.adArchiveId;
      card.appendChild(badge);
    });
  }

  function scan() {
    if (!/\/ads\/library/i.test(location.pathname)) return;

    $$('video').forEach((v) => {
      const card = findCard(v);
      if (!card) return;
      // 被标记过但按钮已随 SPA 重渲染丢失 → 先清标记，否则永远不会重新挂载
      if (card.dataset.fbadlMounted && !card.querySelector('.fbadl-btn')) unmarkCard(card);
      markCard(card);
    });

    // 不再是视频卡片的旧节点：把残留按钮与勾选态清掉
    $$('.fbadl-card').forEach((c) => {
      if (!c.querySelector('video')) unmarkCard(c);
    });

    // 已从 DOM 移除的卡片
    Array.from(selected).forEach((c) => {
      if (!document.contains(c)) selected.delete(c);
    });

    ensureFab();
    syncBatchBar();
    scanImageAds();
  }

  const scanDebounced = debounce(scan, 400);

  function boot() {
    scan();
    document.addEventListener('click', onDocClick, true);

    // 只对「新增节点里含 video」的变更做出反应，不再每次 DOM 变动都全量扫描
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') { scanDebounced(); return; }
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'VIDEO' || node.tagName === 'IMG' || (node.querySelector && node.querySelector('video, img[src*="scontent"]'))) {
            scanDebounced();
            return;
          }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

    // 兜底：只在 video 数量变化时才真正扫描（比全量 scan 便宜一个数量级）
    let lastCount = -1;
    setInterval(() => {
      if (!/\/ads\/library/i.test(location.pathname)) return;
      const c = document.querySelectorAll('video').length;
      if (c !== lastCount) { lastCount = c; scanDebounced(); }
    }, 3000);

    // SPA 路由变化（FB 用 pushState 切页）
    ['pushState', 'replaceState'].forEach((k) => {
      const orig = history[k];
      history[k] = function () {
        const r = orig.apply(this, arguments);
        lastCount = -1;
        scanDebounced();
        return r;
      };
    });
    window.addEventListener('popstate', () => { lastCount = -1; scanDebounced(); });

    // 队列改事件推送，删掉 5s 轮询与抽屉 900ms 轮询
    chrome.runtime.onMessage.addListener((m) => {
      if (!m || m.__m !== 'm03' || m.type !== 'queueUpdate') return;
      queueCache = m.queue || [];
      refreshFab();
      if (drawerOpen) renderQueue();
    });

    pollQueue();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
