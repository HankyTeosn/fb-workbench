/* ==========================================================================
   FBKit · 格式化
   注意 fmt.bytes 与 fmt.size 是两种语义，不可合并：
     bytes(0)  -> '0 B'    （01 表格里必须显示 0）
     size(0)   -> ''       （03/04 队列里 0 不显示，避免占位跳动）
   ========================================================================== */
(function (global) {
  'use strict';

  var K = global.FBKit = global.FBKit || {};

  function pad(x) { return x < 10 ? '0' + x : String(x); }

  var fmt = {
    /** 千分位整数 */
    num: function (n) {
      if (n == null || n === '' || isNaN(n)) return '0';
      return Number(n).toLocaleString('zh-CN');
    },

    /** 1024 进制，0 显示 '0 B' */
    bytes: function (n) {
      if (!n || n <= 0) return '0 B';
      var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
      while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
      return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + u[i];
    },

    /** 1024 进制，0 显示 ''（队列/进度用） */
    size: function (b) {
      if (!b || b <= 0) return '';
      if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
      if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
      return Math.round(b / 1024) + ' KB';
    },

    /** 2026-10-22 14:05 */
    time: function (ts) {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return '';
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
        ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    },

    /** 刚刚 / N 分钟前 / N 小时前 / N 天前 */
    ago: function (ts) {
      var s = Math.floor((Date.now() - ts) / 1000);
      if (!isFinite(s) || s < 0) return '';
      if (s < 60) return '刚刚';
      if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
      if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
      return Math.floor(s / 86400) + ' 天前';
    },

    /** 文件名用时间戳，默认 20261022-1405 */
    date: function (ts, sep) {
      var d = new Date(ts == null ? Date.now() : ts);
      if (isNaN(d.getTime())) return '';
      var s = sep == null ? '-' : sep;
      return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
        s + pad(d.getHours()) + pad(d.getMinutes());
    },

    /** 秒 → 1:23 / 1:02:03 */
    dur: function (sec) {
      sec = Math.max(0, Math.floor(sec || 0));
      var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
      return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
    }
  };

  K.fmt = fmt;
})(typeof window !== 'undefined' ? window : self);
