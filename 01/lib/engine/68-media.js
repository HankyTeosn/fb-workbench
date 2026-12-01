/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 6.8：素材随机分配
 *
 * 背景：语言位和文案已经随机化，但素材（图片 / 视频）还是每条广告原来那一套。
 *       从素材池给每条广告的有效语言位分配素材。
 *
 * 关键边界（写进 UI 提示，别让用户踩空）：
 *   1) Additional Video N / Image N 对应语言位 N，固定语言整版保留。
 *   2) 这里写进去的是 **Hash / Video ID**，不是本地文件。FB 的 Excel 导入只认账户
 *      素材库里已存在的 hash；本地文件夹里的 jpg 必须先在目标账户上传成 hash 才有用。
 *      所以「选文件夹」只是读里面的清单文件（.txt/.csv/.json）和文件名，不上传任何字节。
 *
 * 加载顺序：66-copy.js 之后、70-io.js 之前（见 lib/engine/index.txt）。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});

  var IMG_RE = /^(?:Image Hash|Additional Image \d+ Hash|Product \d+ - Image Hash)$/i;
  var VID_RE = /^(?:Video ID|Additional Video \d+ ID|Product \d+ - Video ID)$/i;
  var NAME_RE = /^Image File Name$/i;

  var VIDEO_FILE_RE = /\.(?:mp4|mov|m4v|webm|avi|mkv)$/i;
  var IMAGE_FILE_RE = /\.(?:jpe?g|png|gif|webp|bmp|heic|avif)$/i;

  /* 找出这份表里哪些列是素材引用列 */
  function mediaColumns(headers) {
    var out = { images: [], videos: [], names: [] };
    (headers || []).forEach(function (h, i) {
      var s = String(h == null ? '' : h).trim();
      if (!s) return;
      if (IMG_RE.test(s)) out.images.push({ column: s, index: i });
      else if (VID_RE.test(s)) out.videos.push({ column: s, index: i });
      else if (NAME_RE.test(s)) out.names.push({ column: s, index: i });
    });
    return out;
  }

  /* 判断一个 token 是图片 hash、视频 ID，还是本地文件名 */
  function classifyToken(tok) {
    var s = String(tok == null ? '' : tok).trim();
    if (!s) return null;
    if (VIDEO_FILE_RE.test(s)) return 'videoFile';
    if (IMAGE_FILE_RE.test(s)) return 'imageFile';
    if (/^\d{6,20}$/.test(s)) return 'video';
    if (/^[0-9a-f]{32}$/i.test(s)) return 'image';
    return null;
  }

  /* 解析素材池文本：每行一条；允许 "文件名,hash"、也接受 Tab / 分号分隔；# 开头当注释 */
  function parseMediaPool(text) {
    var pool = { images: [], videos: [], files: { images: [], videos: [] }, unknown: [] };
    var seen = Object.create(null);
    String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach(function (line) {
      var s = line.trim();
      if (!s || /^(?:#|\/\/)/.test(s)) return;
      s.split(/[,;\t]/).forEach(function (part) {
        var p = part.trim().replace(/^["']|["']$/g, '');
        if (/^v:\d{6,20}$/i.test(p)) p = p.slice(2);
        if (!p) return;
        var kind = classifyToken(p);
        if (!kind) { pool.unknown.push(p); return; }
        var key = kind + '\u0000' + p.toLowerCase();
        if (seen[key]) return;
        seen[key] = 1;
        if (kind === 'image') pool.images.push(p);
        else if (kind === 'video') pool.videos.push(p);
        else if (kind === 'imageFile') pool.files.images.push(p);
        else pool.files.videos.push(p);
      });
    });
    return pool;
  }

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seedOf(seed, row, col) {
    var s = String(seed) + '#' + row + '#' + col;
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /**
   * 给每条广告随机分配素材。
   * @param {string[]} headers
   * @param {Array<Array>} rows
   * @param {{images:string[],videos:string[]}} pool
   * @param {{seed?:string, onlyEmpty?:boolean, eligibleRows?:boolean[]}} opts
   * @returns {{rows:Array, changed:number, rowsChanged:number[], perRow:number,
   *            pool:{images:number,videos:number}, warnings:Array}}
   */
  /* 语言位 ↔ 素材列：FB 的多语言版位各自可以带自己的视频/图片，
   * Additional Video N ID 与 Additional Language N 一一对应。 */
  function slotMediaColumns(slot) {
    if (!slot) return ['Image Hash', 'Image File Name', 'Image Crops', 'Video ID', 'Video Thumbnail URL'];
    /* 列号与语言位同号：slot 1 <-> Additional Language 1 <-> Additional Video 1 ID */
    var n2 = slot;
    return [
      'Additional Image ' + n2 + ' Hash',
      'Additional Image ' + n2 + ' File Name',
      'Additional Video ' + n2 + ' ID',
      'Additional Video ' + n2 + ' Thumbnail URL',
    ];
  }

  /* 这些列不许动（固定语言那一版） */
  function protectedIndexes(headers, skipSlots) {
    var set = Object.create(null);
    (skipSlots || []).forEach(function (s) {
      var idx = slotMediaColumns(s);
      headers.forEach(function (name, i) {
        if (idx.some(function (c) { return String(name || '').trim().toLowerCase() === c.toLowerCase(); })) set[i] = 1;
      });
    });
    return set;
  }

  function randomizeMedia(headers, rows, pool, opts) {
    opts = opts || {};
    var cols = mediaColumns(headers);
    var allColumns = cols.images.concat(cols.videos);
    var indexes = Object.create(null);
    headers.forEach(function (name, i) { indexes[String(name || '').trim().toLowerCase()] = i; });
    allColumns.forEach(function (c) {
      var additional = c.column.match(/^Additional (Image|Video) (\d+) (?:Hash|ID)$/i);
      var isProduct = /^Product /i.test(c.column);
      var language = additional ? 'additional language ' + additional[2] : 'default language';
      c.languageIndex = isProduct ? null : indexes[language];
      var related;
      if (VID_RE.test(c.column)) {
        related = [c.column.replace(/ID$/i, 'Thumbnail URL')];
      } else {
        related = [c.column.replace(/Hash$/i, 'File Name'), c.column.replace(/Hash$/i, 'Crops')];
      }
      c.relatedIndexes = related.map(function (name) { return indexes[name.toLowerCase()]; })
        .filter(function (i) { return i != null; });
      var other = VID_RE.test(c.column)
        ? c.column.replace(/Video( \d+)? ID$/i, 'Image$1 Hash')
        : c.column.replace(/Image( \d+)? Hash$/i, 'Video$1 ID');
      c.otherReferenceIndex = indexes[other.toLowerCase()];
      c.groupIndex = c.otherReferenceIndex == null ? c.index : Math.min(c.index, c.otherReferenceIndex);
      c.otherIndexes = [other, other.replace(/Hash$/i, 'File Name').replace(/ID$/i, 'Thumbnail URL')]
        .map(function (name) { return indexes[name.toLowerCase()]; })
        .filter(function (i) { return i != null; });
    });
    var blocked = protectedIndexes(headers, opts.skipSlots);
    if (Object.keys(blocked).length) {
      cols.images = cols.images.filter(function (c) { return !blocked[c.index]; });
      cols.videos = cols.videos.filter(function (c) { return !blocked[c.index]; });
    }
    var out = {
      rows: rows, changed: 0, rowsChanged: [], perRow: 0,
      pool: { images: (pool && pool.images ? pool.images.length : 0), videos: (pool && pool.videos ? pool.videos.length : 0) },
      warnings: []
    };

    if (opts.eligibleRows && !opts.eligibleRows.some(function (allowed) { return allowed === true; })) {
      out.warnings.push({ level: 'info', message: '本表没有可随机替换的非目录多语言广告，本次随机影响 0 条；普通广告和目录广告保留原素材。' });
      return out;
    }
    if (!cols.images.length && !cols.videos.length) {
      out.warnings.push({ level: 'info', message: '这份文件没有 Image Hash / Video ID 列，素材随机用不上（只会影响带素材引用的广告）。' });
      return out;
    }
    var imgPool = (pool && pool.images ? pool.images : []).slice();
    var vidPool = (pool && pool.videos ? pool.videos : []).slice();
    if (!imgPool.length && !vidPool.length) {
      out.warnings.push({ level: 'warn', message: '素材池是空的：先填素材 Hash / Video ID，或选一个放清单的文件夹。' });
      return out;
    }
    if ((!cols.images.length || !imgPool.length) && (!cols.videos.length || !vidPool.length)) {
      out.warnings.push({ level: 'warn', message: '素材池类型与表格不匹配：表格有 ' + cols.images.length +
        ' 个图片列、' + cols.videos.length + ' 个视频列，素材池有 ' + imgPool.length + ' 图、' + vidPool.length + ' 视频，本次随机影响 0 条。' });
      return out;
    }

    var onlyEmpty = !!opts.onlyEmpty;
    var seedBase = opts.seed || 'media';
    out.perRow = cols.images.length + cols.videos.length;
    var repeatedRows = 0;
    var unknownSlots = 0;
    var missingImages = 0;
    var missingVideos = 0;

    /* 跨行的素材游标：每列各自推进一格，相邻两条广告就不会抽到同一张图。
       原来每行独立随机，撞车概率比直觉高——老大截图里连着好几条用同一段视频。 */
    var mediaCursor = Object.create(null);

    out.rows = rows.map(function (r, ri) {
      var row = r.slice ? r.slice() : r;
      if (opts.eligibleRows && opts.eligibleRows[ri] !== true) return row;
      var touched = false;
      var repeated = false;
      var unknown = Object.create(null);
      var pinned = protectedIndexes(headers, E.pinnedLanguageSlots(headers, row, opts.skipLanguage).map(function (s) { return s.slot; }));
      function active(c) {
        return c.languageIndex == null || String(row[c.languageIndex] || '').trim() !== '';
      }
      function hasValue(i) { return String(r[i] == null ? '' : r[i]).trim() !== ''; }
      function eligible(c, list, video) {
        if (!active(c) || pinned[c.index]) return false;
        if (!hasValue(c.index) && c.otherReferenceIndex != null && hasValue(c.otherReferenceIndex)) return false;
        var original = hasValue(c.index) || c.relatedIndexes.some(hasValue);
        if (!original && c.otherIndexes.some(hasValue)) return false;
        if (!original && c.otherIndexes.length) {
          var key = c.groupIndex;
          if (!unknown[key]) { unknown[key] = 1; unknownSlots++; }
          return false;
        }
        if (onlyEmpty && hasValue(c.index)) return false;
        if (!list.length) {
          if (video) missingVideos++; else missingImages++;
          return false;
        }
        return true;
      }

      function draw(list, used, colIndex, current) {
        if (!list.length) return null;
        var rng = mulberry32(seedOf(seedBase, ri, colIndex));
        /* 游标按 1 顺次推进（步长跟池大小不互质会只用到一半素材），
           起点用随机数给每列一个偏移，所以看起来不是从头开始。 */
        var step = 1;
        var base = mediaCursor[colIndex];
        if (base == null) { base = Math.floor(rng() * list.length); mediaCursor[colIndex] = base; }
        var start = base % list.length;
        var original = null;
        var hit = null;
        for (var offset = 0; offset < list.length; offset++) {
          var value = list[(start + offset) % list.length];
          if (used[value]) continue;
          if (value === current) { original = value; continue; }
          hit = value;
          break;
        }
        if (hit == null && original != null) hit = original;
        if (hit == null) {
          // 可用素材已经全部使用，池不足时才重新使用。
          hit = list[start];
          if (list.length > 1 && hit === current) hit = list[(start + 1) % list.length];
          repeated = true;
        }
        used[hit] = 1;
        mediaCursor[colIndex] = (base + step) % Math.max(1, list.length);
        return hit;
      }

      var usedImg = Object.create(null);
      var usedVid = Object.create(null);
      allColumns.forEach(function (c) {
        var value = String(row[c.index] || '').trim();
        if (value && active(c) && (blocked[c.index] || pinned[c.index] || onlyEmpty)) {
          (VID_RE.test(c.column) ? usedVid : usedImg)[value] = 1;
        }
      });

      cols.images.forEach(function (c) {
        if (!eligible(c, imgPool, false)) return;
        var cur = String(row[c.index] == null ? '' : row[c.index]).trim();
        if (onlyEmpty && cur) return;
        var v = draw(imgPool, usedImg, c.index, cur);
        if (v == null || v === cur) return;
        row[c.index] = v;
        c.relatedIndexes.forEach(function (i) { row[i] = ''; });
        touched = true;
      });
      cols.videos.forEach(function (c) {
        if (!eligible(c, vidPool, true)) return;
        var cur = String(row[c.index] == null ? '' : row[c.index]).trim();
        if (onlyEmpty && cur) return;
        var v = draw(vidPool, usedVid, c.index, cur);
        if (v == null || v === cur) return;
        row[c.index] = v;
        c.relatedIndexes.forEach(function (i) { row[i] = ''; });
        touched = true;
      });

      if (touched) { out.changed++; out.rowsChanged.push(ri); }
      if (repeated) repeatedRows++;
      return row;
    });

    if (out.changed) {
      out.warnings.push({
        level: 'info',
        message: '已给 ' + out.changed + ' 条广告随机分配素材（' + cols.images.length + ' 个图片列 / ' +
          cols.videos.length + ' 个视频列，池里 ' + imgPool.length + ' 图 / ' + vidPool.length + ' 视频）。' +
          '按有效语言位分别分配，固定语言整版保留；更换素材时清理原素材的封面、文件名及裁剪信息。'
      });
    } else {
      /* 一条都没换 —— 用户最容易把它当成「功能坏了」，这里必须说清为什么 */
      var occupied = 0;
      var liveCols = cols.images.concat(cols.videos);
      rows.forEach(function (row) {
        liveCols.forEach(function (c) {
          if (String(row[c.index] == null ? '' : row[c.index]).trim()) occupied++;
        });
      });
      out.warnings.push({
        level: 'warn',
        message: onlyEmpty && occupied
          ? '一条都没换：勾着「只补空白，不动已有素材」，而表里这 ' + occupied + ' 个素材位已经有值。'
            + '要整批换掉，把这个勾去掉再点一次。'
          : '一条都没换：池里没有可用的素材（' + imgPool.length + ' 图 / ' + vidPool.length + ' 视频），'
            + '或者表里认不出图片/视频列（要看得到 Image Hash、Video ID 这类列名）。'
      });
    }
    if (repeatedRows) out.warnings.push({ level: 'warn', message: '素材池不足以覆盖全部语言位，' + repeatedRows + ' 条广告需要重复使用池内素材。' });
    if (missingImages) out.warnings.push({ level: 'warn', message: missingImages + ' 个图片位缺少图片素材池，已保留原图片。' });
    if (missingVideos) out.warnings.push({ level: 'warn', message: missingVideos + ' 个视频位缺少视频素材池，已保留原视频。' });
    if (unknownSlots) out.warnings.push({ level: 'warn', message: unknownSlots + ' 个素材位的图片和视频引用均为空，类型无法判定，已保持空白。' });
    return out;
  }

  E.mediaColumns = mediaColumns;
  /* 合并两个池（文本框里的 + 从 BM 拉下来的），按值去重 */
  function mergeMediaPools(a, b) {
    var out = { images: [], videos: [], files: { images: [], videos: [] }, unknown: [] };
    var seen = Object.create(null);
    [a, b].forEach(function (src) {
      if (!src) return;
      ['images', 'videos'].forEach(function (k) {
        (src[k] || []).forEach(function (v) {
          var key = k + '\u0000' + String(v).toLowerCase();
          if (seen[key]) return;
          seen[key] = 1; out[k].push(v);
        });
      });
      ['images', 'videos'].forEach(function (k) {
        var list = (src.files && src.files[k]) || [];
        list.forEach(function (v) {
          var key = 'f' + k + '\u0000' + String(v).toLowerCase();
          if (seen[key]) return;
          seen[key] = 1; out.files[k].push(v);
        });
      });
      (src.unknown || []).forEach(function (v) { out.unknown.push(v); });
    });
    return out;
  }

  E.slotMediaColumns = slotMediaColumns;
  E.mergeMediaPools = mergeMediaPools;  E.parseMediaPool = parseMediaPool;
  E.randomizeMedia = randomizeMedia;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
