/* 06/folder-hook.js —— 跑在 business.facebook.com 的 MAIN world
 *
 * Graph API 没有「按商用素材文件夹读资产」的边（/{folder}/assets 不存在，
 * /creatives 也不支持 creative_folder_id 过滤），所以文件夹里到底有什么，
 * 只有页面自己的请求知道。
 *
 * 这里做的事很窄：拦 fetch / XHR，只挑出「带 hash / video_id 的 JSON」，
 * 把里面的 {hash, videoId, name} 通过 postMessage 交给隔离世界的 content.js。
 * 不读 cookie、不发请求、不改任何请求内容。
 */
(function () {
  if (window.__fb06FolderHook) return;
  window.__fb06FolderHook = 1;

  var seen = Object.create(null);
  var folders = Object.create(null);
  var total = 0;
  var HASH_RE = /^[0-9a-f]{32}$/i;
  var VID_RE = /^\d{6,20}$/;

  function idsFrom(s) {
    var out = [];
    var keys = /^(?:creative_?folder_?ids?|asset_?folder_?ids?|folder_?ids?|asset_?collection_?ids?|collection_?ids?|object_id)$/i;
    var current = '';
    try {
      var u = new URL(location.href);
      current = u.searchParams.get('object_id') || u.searchParams.get('creative_folder_id') || u.searchParams.get('folder_id') ||
        ((u.pathname.match(/\/(?:creative_folders?|folders?)\/(\d{6,20})/) || [])[1]) || '';
    } catch (e) {}
    function add(v) {
      if (Array.isArray(v)) { v.forEach(add); return; }
      var id = String(v == null ? '' : v);
      if (VID_RE.test(id) && out.indexOf(id) < 0) out.push(id);
    }
    function walk(v, depth) {
      if (!v || depth > 12) return;
      if (typeof v === 'string') {
        try { walk(JSON.parse(v), depth + 1); } catch (e) {}
      } else if (Array.isArray(v)) {
        v.forEach(function (x) { walk(x, depth + 1); });
      } else if (typeof v === 'object') {
        Object.keys(v).forEach(function (key) {
          if (keys.test(key)) add(v[key]);
          if (/^ids?$/i.test(key) && current && String(v[key]) === current) add(current);
          walk(v[key], depth + 1);
        });
      }
    }
    if (s && typeof s.forEach === 'function') {
      s.forEach(function (v, k) { if (keys.test(k)) add(v); walk(v, 0); });
    } else {
      var text = String(s || '');
      try { if (/^https?:/i.test(text)) text = new URL(text).search; } catch (e) {}
      new URLSearchParams(text).forEach(function (v, k) { if (keys.test(k)) add(v); walk(v, 0); });
      walk(text, 0);
    }
    return out;
  }

  function pick(node, out, depth) {
    if (!node || depth > 18 || out.length >= 4000) return;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) pick(node[i], out, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    var hash = node.hash || node.image_hash || null;
    var vid = node.video_id || node.videoId ||
      ((/video/i.test(node.__typename || '') || /^video$/i.test(node.type || node.media_type || '')) ? node.id : null);
    var name = node.name || node.title || '';
    var okHash = hash && HASH_RE.test(String(hash));
    var okVid = vid && VID_RE.test(String(vid));
    if (okHash || okVid) {
      out.push({
        hash: okHash && !okVid ? String(hash) : null,
        videoId: okVid ? String(vid) : null,
        name: String(name || '')
      });
    }
    var keys = Object.keys(node);
    for (var k = 0; k < keys.length; k++) pick(node[keys[k]], out, depth + 1);
  }

  function scan(text, hint) {
    if (!text || text.length > 20000000 || !hint || hint.length !== 1) return;
    var clean = text.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '');
    var chunks;
    try { chunks = [JSON.parse(clean)]; }
    catch (e) {
      chunks = clean.split(/\r?\n/).map(function (line) {
        try { return JSON.parse(line); } catch (err) { return null; }
      });
    }
    var found = [];
    chunks.forEach(function (node) { pick(node, found, 0); });
    if (!found.length) return;

    var fresh = [];
    for (var i = 0; i < found.length; i++) {
      var a = found[i];
      var key = hint[0] + '|' + (a.hash || '') + '|' + (a.videoId || '');
      if (seen[key]) continue;
      seen[key] = 1;
      fresh.push(a);
      (folders[hint[0]] || (folders[hint[0]] = [])).push(a);
    }
    if (!fresh.length) return;
    total += fresh.length;
    try {
      window.postMessage({ __m: 'm06cap', type: 'assets', assets: fresh, total: total, folderIds: hint || [] }, '*');
    } catch (e) {}
  }

  /* ---- fetch ---- */
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : ((input && input.url) || '');
      var body = (init && init.body) || '';
      var hint = idsFrom(body || url);
      var p = origFetch.apply(this, arguments);
      try {
        p.then(function (res) {
          try {
            var ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
            if (ct.indexOf('json') < 0 && ct.indexOf('text') < 0) return;
            res.clone().text().then(function (t) {
              scan(t, hint);
            }, function () {});
          } catch (e) {}
        }, function () {});
      } catch (e) {}
      return p;
    };
  }

  /* ---- XHR ---- */
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__m06url = url;
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    var self = this;
    var hint = idsFrom(body || self.__m06url);
    try {
      self.addEventListener('load', function () {
        try {
          var rt = self.responseType;
          if (rt && rt !== 'text' && rt !== 'json') return;
          var text = rt === 'json' ? JSON.stringify(self.response) : self.responseText;
          scan(text, hint);
        } catch (e) {}
      }, { once: true });
    } catch (e) {}
    return origSend.apply(this, arguments);
  };

  /* 文档首屏可能早于content脚本就绪，按文件夹补发缓存快照。 */
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== window || !d || d.__m !== 'm06cap' || d.type !== 'snapshotRequest') return;
    var id = String(d.folderId || '');
    if (!VID_RE.test(id)) return;
    window.postMessage({ __m: 'm06cap', type: 'assets', assets: folders[id] || [],
      folderIds: [id], requestId: String(d.requestId || '') }, '*');
  });

  /* 让隔离世界知道钩子活着 */
  try {
    window.postMessage({ __m: 'm06cap', type: 'ready' }, '*');
  } catch (e) {}
})();
