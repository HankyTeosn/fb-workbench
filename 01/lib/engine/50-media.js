/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 5/7：素材列识别
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  var MEDIA_PATTERNS = [
    /^Image Hash$/, /^Image File Name$/, /^Image Crops$/,
    /^Additional Image \d+ Hash$/, /^Additional Image \d+ Crops$/,
    /^Video ID$/, /^Instagram Platform Image Hash$/, /^Instagram Platform Image Crops$/,
    /^Video Thumbnail URL$/, /^Instagram Platform Image URL$/
  ];
  function isMediaColumn(name) {
    for (var m = 0; m < MEDIA_PATTERNS.length; m++) {
      if (MEDIA_PATTERNS[m].test(name)) return true;
    }
    return false;
  }


  function findMediaColumns(headers) {
    return headers.filter(function (h) { return isMediaColumn(h); });
  }

  /**
   * 素材引用统计：检测导出数据里有多少行引用了素材（Image Hash / Video ID 等）。
   * FB 素材库是账户级的，目标账户无这些素材时导入会报错，需提前提示。
   * @returns {{rowCount:number, columns:string[]}}
   */
  function countMediaRefs(headers, rows) {
    var cols = findMediaColumns(headers);
    var idx = {};
    headers.forEach(function (h, i) { idx[h] = i; });
    var rowsWith = 0;
    var perCol = {};
    rows.forEach(function (r) {
      var has = false;
      cols.forEach(function (c) {
        var v = idx[c] != null ? r[idx[c]] : '';
        if (v && String(v).trim()) {
          has = true;
          perCol[c] = (perCol[c] || 0) + 1;
        }
      });
      if (has) rowsWith++;
    });
    return { rowCount: rowsWith, columns: Object.keys(perCol) };
  }


  // —— 本分片对外暴露 ——
  E.findMediaColumns = findMediaColumns;
  E.countMediaRefs = countMediaRefs;
  E.__.MEDIA_PATTERNS = MEDIA_PATTERNS;
  E.__.isMediaColumn = isMediaColumn;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
