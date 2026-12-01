/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 0：命名空间
 *
 * E          = 公开 API（与拆分前 lib/engine.js 的导出对象逐字一致）
 * E.__       = 分片之间共享的内部工具，不属于对外契约，业务代码不要直接用
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});
  E.__ = E.__ || {};
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
