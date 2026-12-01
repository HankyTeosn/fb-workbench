// 通用视频下载器 v2 · 页面扫描（按需注入，不在页面常驻）
// 返回本页可下载的媒体清单：DOM 元素 / 网络资源 / og:video / JSON-LD / 页面全局
(function () {
  if (window.__FBVD_SCAN__) return;

  function host(u) {
    try { return new URL(u).host; } catch (e) { return ''; }
  }
  function ext(u) {
    try {
      const p = new URL(u).pathname;
      const m = /\.([a-z0-9]{2,5})$/i.exec(p);
      return m ? m[1].toLowerCase() : '';
    } catch (e) { return ''; }
  }
  function isStream(u) { return /\.(m3u8|mpd)(\?|#|$)/i.test(u) || /[?&](playlist|manifest)=/i.test(u); }
  function isDirect(u) { return /\.(mp4|webm|m4v|mov|flv|mkv|ogv)(\?|#|$)/i.test(u); }
  function isSegment(u) { return /\.(ts|m4s|aac|m4a|mp3|ogg|weba)(\?|#|$)/i.test(u); }

  window.__FBVD_SCAN__ = function () {
    const map = new Map();

    /* 缩略图兜底：页面的分享图（og:image / twitter:image）。
       DOM 视频自带的 poster 更准，命中时会被后面的合并规则覆盖上去。 */
    let pagePoster = '';
    try {
      const m = document.querySelector('meta[property="og:image"], meta[property="og:image:secure_url"], meta[name="twitter:image"], meta[itemprop="thumbnailUrl"]');
      pagePoster = (m && m.content) ? m.content : '';
    } catch (e) { /* ignore */ }

    function add(url, info) {
      if (!url || !/^(https?:|blob:)/i.test(url)) return;
      if (/^blob:/i.test(url)) return; // blob 无法直接下载，交给元素/网络候选
      const prev = map.get(url);
      const item = Object.assign({
        url: url,
        host: host(url),
        ext: ext(url),
        kind: isStream(url) ? 'stream' : (isDirect(url) ? 'file' : (isSegment(url) ? 'segment' : 'other')),
        source: 'page',
        title: '',
        res: '',
        duration: 0,
        size: 0,
        poster: pagePoster || ''
      }, info || {});
      /* info 里常带一个空 poster（元素没有 poster 属性），Object.assign 会把它盖到兜底图上，
         结果页面明明有 og:image，列表里却是空图。空值一律回落。 */
      if (!item.poster) item.poster = pagePoster || '';
      if (!prev) map.set(url, item);
      else {
        // 合并更丰富的信息
        if (!prev.res && item.res) prev.res = item.res;
        if (!prev.duration && item.duration) prev.duration = item.duration;
        if (!prev.title && item.title) prev.title = item.title;
        if (item.size > prev.size) prev.size = item.size;
        if (prev.kind === 'other' && item.kind !== 'other') prev.kind = item.kind;
        // 元素自带的 poster 比页面分享图准：只在当前还是兜底图时替换
        if (item.poster && (!prev.poster || prev.poster === pagePoster)) prev.poster = item.poster;
      }
    }

    // 1) DOM 媒体元素
    document.querySelectorAll('video, audio').forEach((el, i) => {
      const src = el.currentSrc || el.src;
      const info = {
        source: 'element',
        title: (el.getAttribute('title') || document.title || '').slice(0, 80),
        res: el.videoWidth ? el.videoWidth + '×' + el.videoHeight : '',
        duration: el.duration && isFinite(el.duration) ? Math.round(el.duration) : 0,
        poster: el.poster || '',
        tag: el.tagName.toLowerCase()
      };
      if (src && !/^blob:/i.test(src)) add(src, info);
      el.querySelectorAll('source[src]').forEach((s) => add(s.src, info));
    });

    // 2) 网络资源（页面上下文可见的请求）
    try {
      performance.getEntriesByType('resource').forEach((e) => {
        const u = e.name;
        if (!u) return;
        if (!isStream(u) && !isDirect(u)) return;
        add(u, { source: 'network', size: e.transferSize || 0 });
      });
    } catch (err) { /* ignore */ }

    // 3) og:video / twitter:player:stream
    document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').forEach((m) => {
      add(m.content, { source: 'meta', title: document.title.slice(0, 80) });
    });

    // 4) JSON-LD
    document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try {
        const json = JSON.parse(s.textContent);
        const list = Array.isArray(json) ? json : [json];
        list.forEach((o) => {
          if (!o) return;
          const u = o.contentUrl || (o.video && o.video.contentUrl);
          if (u) add(u, { source: 'jsonld', title: (o.name || document.title || '').slice(0, 80) });
        });
      } catch (e) { /* ignore */ }
    });

    // 5) 页面全局里常见的 video 字段（FB / 通用站点）
    try {
      const seen = new Set();
      const walk = (obj, depth) => {
        if (!obj || depth > 4 || seen.has(obj)) return;
        seen.add(obj);
        if (typeof obj === 'string') return;
        if (Array.isArray(obj)) { obj.slice(0, 30).forEach((x) => walk(x, depth + 1)); return; }
        if (typeof obj !== 'object') return;
        Object.keys(obj).forEach((k) => {
          const v = obj[k];
          if (typeof v === 'string' && /^https?:/.test(v) && (isDirect(v) || isStream(v))) {
            add(v, { source: 'page-global' });
          } else if (v && typeof v === 'object') walk(v, depth + 1);
        });
      };
      walk(window.__INITIAL_STATE__, 0);
      walk(window.__NUXT__, 0);
      walk(window.__NEXT_DATA__, 0);
      walk(window.BootloaderData, 0);
    } catch (e) { /* ignore */ }

    const items = Array.from(map.values());
    const rank = { stream: 0, file: 1, other: 2, segment: 3 };
    items.sort((a, b) => (rank[a.kind] - rank[b.kind]) || (b.size - a.size));
    return {
      ok: true,
      title: document.title,
      url: location.href,
      items: items.slice(0, 40),
      total: items.length
    };
  };
})();
