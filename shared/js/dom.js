/* ==========================================================================
   FBKit · DOM 基础
   零依赖。挂到 window.FBKit，必须在 format.js / messaging.js / ui.js 之前加载。
   ========================================================================== */
(function (global) {
  'use strict';

  var K = global.FBKit = global.FBKit || {};

  /** 极简 DOM 构造：h('div', { class:'x', onclick:fn }, [child, 'text']) */
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = v;          // 仅用于可信模板（内联 SVG）
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : v);
      });
    }
    (children || []).forEach(function (c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === 'string' || typeof c === 'number'
        ? document.createTextNode(String(c))
        : c);
    });
    return el;
  }

  /** HTML 转义：5 个实体（含单引号），可安全用于属性值与 innerHTML */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function qs(sel, root) { return (root || document).querySelector(sel); }

  function qsa(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  /** on(el, type, fn, opts) → off()，返回解绑函数，避免忘记 removeEventListener */
  function on(el, type, fn, opts) {
    el.addEventListener(type, fn, opts);
    return function () { el.removeEventListener(type, fn, opts); };
  }

  /** 事件委托：delegate(root, '.btn', 'click', fn) → off() */
  function delegate(root, selector, type, fn) {
    function handler(e) {
      var el = e.target;
      while (el && el !== root) {
        if (el.nodeType === 1 && el.matches && el.matches(selector)) { fn.call(el, e, el); return; }
        el = el.parentNode;
      }
    }
    root.addEventListener(type, handler);
    return function () { root.removeEventListener(type, handler); };
  }

  /* ---------------- 内联图标（统一 viewBox，随字号缩放） ---------------- */
  var PATHS = {
    check: '<path d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    x: '<path d="M6 6l8 8M14 6l-8 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    warn: '<path d="M10 3l7.5 13h-15L10 3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10 8v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    info: '<circle cx="10" cy="10" r="7.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 9v5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="10" cy="6.4" r=".9" fill="currentColor"/>',
    download: '<path d="M10 3v9m0 0l-3.4-3.4M10 12l3.4-3.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 14.5v1A1.5 1.5 0 005 17h10a1.5 1.5 0 001.5-1.5v-1" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
    trash: '<path d="M4 6h12M8 6V4.6A.6.6 0 018.6 4h2.8a.6.6 0 01.6.6V6M6 6l.7 10.1a1 1 0 001 .9h4.6a1 1 0 001-.9L14 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    refresh: '<path d="M16 10a6 6 0 11-1.8-4.3M16 3v3.2h-3.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
    copy: '<rect x="7" y="7" width="9" height="9" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M13 7V5.6A1.6 1.6 0 0011.4 4H5.6A1.6 1.6 0 004 5.6v5.8A1.6 1.6 0 005.6 13H7" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    search: '<circle cx="9" cy="9" r="5.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M13 13l3.4 3.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
    play: '<path d="M7 5.4v9.2l8-4.6z" fill="currentColor"/>',
    folder: '<path d="M3 6.5A1.5 1.5 0 014.5 5h3l1.5 2h6.5A1.5 1.5 0 0117 8.5v6A1.5 1.5 0 0115.5 16h-11A1.5 1.5 0 013 14.5v-8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    link: '<path d="M8.5 11.5a3 3 0 004.2 0l2.3-2.3a3 3 0 10-4.2-4.2l-1 1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M11.5 8.5a3 3 0 00-4.2 0L5 10.8a3 3 0 104.2 4.2l1-1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    settings: '<circle cx="10" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 3.2v1.6M10 15.2v1.6M16.8 10h-1.6M4.8 10H3.2M14.8 5.2l-1.1 1.1M6.3 13.7l-1.1 1.1M14.8 14.8l-1.1-1.1M6.3 6.3L5.2 5.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
    plus: '<path d="M10 4.5v11M4.5 10h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    chevron: '<path d="M6 8l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
  };

  function icon(name, size) {
    var p = PATHS[name];
    if (!p) return '';
    var s = size || 16;
    return '<svg viewBox="0 0 20 20" width="' + s + '" height="' + s + '" aria-hidden="true">' + p + '</svg>';
  }

  K.h = h;
  K.esc = esc;
  K.qs = qs;
  K.qsa = qsa;
  K.on = on;
  K.delegate = delegate;
  K.icon = icon;
})(typeof window !== 'undefined' ? window : self);
