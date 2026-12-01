(function () {
  'use strict';
  // 仅白名单字段进入记录；敏感键连同其子树直接跳过。
  var blocked = new Set(['access_token', 'fb_dtsg', 'lsd', 'jazoest', 'session_id', 'c_user', 'xs', 'datr', 'cookie', 'token']);
  var LIMIT = 400000;
  function text(v) { return typeof v === 'string' && v.length ? v : undefined; }
  function id(v) { return text(v) || (typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : undefined); }
  function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : undefined; }
  function url(v) {
    if (!text(v)) return undefined;
    try {
      var u = new URL(v);
      if (!/^https?:$/.test(u.protocol)) return undefined;
      Array.from(u.searchParams.keys()).forEach(function (k) { if (blocked.has(k.toLowerCase())) u.searchParams.delete(k); });
      return u.href;
    } catch (e) { return undefined; }
  }
  function strings(v) {
    return (Array.isArray(v) ? v : []).map(function (x) {
      return text(x) || (x && typeof x === 'object' ? text(x.country_code) || text(x.name) : undefined);
    }).filter(Boolean);
  }
  function adId(o) {
    return id(o.ad_archive_id) || id(o.adArchiveID) ||
      (o.__typename === 'AdArchive' && Object.keys(o).some(function (k) { return /^(snapshot|page)_/.test(k); }) ? id(o.id) : undefined);
  }
  function merge(a, b) {
    if (!a) return b;
    Object.keys(b).forEach(function (k) {
      if (Array.isArray(b[k])) {
        if (k === 'media') {
          b[k].forEach(function (m) {
            var old = a.media.find(function (x) { return x.url === m.url; });
            if (old) Object.keys(m).forEach(function (p) { if (old[p] === undefined) old[p] = m[p]; });
            else a.media.push(m);
          });
        } else a[k] = Array.from(new Set((a[k] || []).concat(b[k])));
      } else if (a[k] === undefined) a[k] = b[k];
    });
    return a;
  }
  function normalize(o, archiveId, budget) {
    var s = o.snapshot && typeof o.snapshot === 'object' ? o.snapshot : {};
    // 商店型广告在经验流里不带 snapshot_url，官方库的详情页固定是这个形状，缺就按 ID 拼一个。
    var snap = url(o.snapshot_url) || url(o.ad_snapshot_url) ||
      ('https://www.facebook.com/ads/archive/render_ad/?id=' + encodeURIComponent(archiveId));
    var r = {
      adArchiveId: archiveId, pageId: id(o.page_id) || id(s.page_id), pageName: text(o.page_name) || text(s.page_name),
      startDate: num(o.start_date), endDate: num(o.end_date), isActive: typeof o.is_active === 'boolean' ? o.is_active : undefined,
      platforms: strings(o.publisher_platform || o.publisher_platforms || o.platforms), countries: strings(o.countries || o.targeted_or_reached_countries),
      bodies: [], title: text(s.title) || text(o.title), caption: text(s.caption) || text(o.caption),
      ctaText: text(s.cta_text) || text(o.cta_text), linkUrl: url(s.link_url) || url(o.link_url), media: [],
      // 曝光在真实响应里叫 impressions_with_index.impressions_text；顶层 impressions_text 通常为 null。
      impressionsText: text(o.impressions_text) || text(o.impressions && o.impressions.text) ||
        text(o.impressions_with_index && o.impressions_with_index.impressions_text),
      euTotalReach: id(o.eu_total_reach),
      // 政治/议题广告才有：花费是区间字符串（"US$ 5 万 - US$ 6 万"），覆盖是"超过/少于 N"这类估算。
      spendText: text(o.spend), currency: text(o.currency), reachEstimate: text(o.reach_estimate),
      snapshotUrl: snap
    };
    var stack = [o];
    while (stack.length && budget.left-- > 0) {
      var n = stack.pop();
      if (!n || typeof n !== 'object') continue;
      if (n !== o && adId(n)) continue; // 嵌套的另一条广告由外层单独处理。
      var body = text(n.body) || (n.body && text(n.body.text));
      if (body && r.bodies.indexOf(body) < 0) r.bodies.push(body);
      if (Array.isArray(n.bodies)) strings(n.bodies).forEach(function (b) { if (r.bodies.indexOf(b) < 0) r.bodies.push(b); });
      var hd = url(n.video_hd_url) || url(n.playable_url_quality_hd) || url(n.hd_src) || url(n.watermarked_video_hd_url);
      var sd = url(n.video_sd_url) || url(n.playable_url_quality_sd) || url(n.sd_src) || url(n.watermarked_video_sd_url);
      var playable = url(n.playable_url);
      if (hd || sd || playable) r.media.push({ type: 'video', url: hd || sd || playable, hd: hd, sd: sd,
        cover: url(n.video_preview_image_url) || url(n.preview_image_url) });
      var image = url(n.original_image_url) || url(n.resized_image_url) || url(n.image_url);
      if (image) r.media.push({ type: 'image', url: image });
      if (r.title === undefined) r.title = text(n.title);
      if (r.caption === undefined) r.caption = text(n.caption);
      if (r.ctaText === undefined) r.ctaText = text(n.cta_text);
      if (r.linkUrl === undefined) r.linkUrl = url(n.link_url);
      Object.keys(n).reverse().forEach(function (k) {
        if (!blocked.has(k.toLowerCase()) && n[k] && typeof n[k] === 'object' && stack.length < LIMIT) stack.push(n[k]);
      });
    }
    var unique = new Map();
    r.media.forEach(function (m) { if (!unique.has(m.url)) unique.set(m.url, m); });
    r.media = Array.from(unique.values());
    return r;
  }
  function parse(body) {
    if (typeof body !== 'string' || body.length >= 8 * 1024 * 1024) return [];
    var clean = function (v) { return v.replace(/^\s*for\s*\(\s*;;\s*\)\s*;\s*/, ''); };
    var roots;
    try { roots = [JSON.parse(clean(body))]; }
    catch (e) {
      roots = [];
      body.split(/\r?\n/).forEach(function (line) { try { roots.push(JSON.parse(clean(line))); } catch (ignored) { /* 忽略非 JSON 行 */ } });
    }
    var records = new Map(), budget = { left: LIMIT }, stack = roots.reverse();
    while (stack.length && budget.left-- > 0) {
      var n = stack.pop();
      if (!n || typeof n !== 'object') continue;
      var archiveId = adId(n);
      if (archiveId) records.set(archiveId, merge(records.get(archiveId), normalize(n, archiveId, budget)));
      Object.keys(n).reverse().forEach(function (k) {
        if (!blocked.has(k.toLowerCase()) && n[k] && typeof n[k] === 'object' && stack.length < LIMIT) stack.push(n[k]);
      });
    }
    return Array.from(records.values());
  }
  window.FBAdParse = Object.freeze({ parse: parse, merge: merge });
})();
