/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 7/7：导入校验、合并、分批与打包
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  // —— 跨文件依赖（定义在更早加载的分片里，此处只取引用）——
  var decodeText = E.decodeText;   // 10-codec
  var detectDelimiter = E.detectDelimiter;   // 10-codec
  var parseCSV = E.parseCSV;   // 10-codec
  var parseLenient = E.parseLenient;   // 10-codec
  var detectBlocky = E.detectBlocky;   // 30-repair
  var parseAuto = E.parseAuto;   // 30-repair
  var repairBlocky = E.repairBlocky;   // 30-repair
  var REQUIRED_CLEAN = E.REQUIRED_CLEAN;   // 20-parse
  var KNOWN_DEFAULT = E.KNOWN_DEFAULT;   // 20-parse
  var OPTIONAL_CLEAN = E.OPTIONAL_CLEAN;   // 20-parse
  var analyze = E.analyze;   // 20-parse
  var buildCleanMap = E.buildCleanMap;   // 20-parse
  var classifyColumns = E.classifyColumns;   // 20-parse
  var cleanColumns = E.cleanColumns;   // 20-parse
  var cleanRow = E.cleanRow;   // 20-parse
  var serialize = E.serialize;   // 20-parse
  var validate = E.validate;   // 20-parse
  var parseXlsx = E.parseXlsx;   // 40-xlsx
  var buildXlsx = E.buildXlsx;   // 40-xlsx
  var zipRead = E.zipRead;   // 40-xlsx
  var zipStore = E.__.zipStore;   // 40-xlsx
  var dedupeRows = E.dedupeRows;   // 60-rename
  var ensureUniqueAdNames = E.ensureUniqueAdNames;   // 60-rename
  var applyAdvanced = E.applyAdvanced;   // 60-rename
  var findMediaColumns = E.findMediaColumns;   // 50-media
  var countMediaRefs = E.countMediaRefs;   // 50-media
  var isMediaColumn = E.__.isMediaColumn;   // 50-media

  /** 常见 Optimization Goal 枚举（FB 批量导入模板） */
  var VALID_GOALS = ['NONE', 'APP_INSTALLS', 'AD_RECALL', 'ENGAGED_USERS', 'EVENT_RESPONSES',
    'IMPRESSIONS', 'LANDING_PAGE_VIEWS', 'LEAD_GENERATION', 'LINK_CLICKS', 'OFFSITE_CONVERSIONS',
    'PAGE_LIKES', 'POST_ENGAGEMENT', 'QUALITY_LEAD', 'REACH', 'VISIT_GOOGLE_MERCHANT_PAGE',
    'CONVERSIONS', 'VALUE_OPTIMIZATION', 'THRUPLAY', 'STORE_VISITS', 'USER_LIFETIME_VALUE',
    'WEBSITE_CONVERSIONS', 'WEBSITE_LEADS'];

  /**
   * 导入前自检（模拟 FB 批量导入的常见校验），导出前提前暴露必报错问题。
   * @returns {Array<{level:string, row?:number, col?:string, message:string}>} level: 'error' | 'warn'
   */
  function validateForImport(headers, rows) {
    var idx = {};
    headers.forEach(function (h, i) { idx[h] = i; });
    var issues = [];
    /* 按「级别 + 列 + 提示原文」聚合并计数。
       原实现每行都 push 一条：5 万行缺广告名就是 5 万个问题对象，
       预览弹窗和报告都要再遍历一遍，主线程直接卡住；而渲染层本来就只显示
       「第 X 行 等 · 影响 N 行」。聚合后明细行号保留首条，数量记在 count。 */
    var bucket = Object.create(null);
    function push(level, row, col, message) {
      var k = level + '\u0000' + (col || '') + '\u0000' + message;
      var hit = bucket[k];
      if (hit) { hit.count++; return; }
      hit = { level: level, message: message, count: 1 };
      if (row != null) hit.row = row + 1;
      if (col) hit.col = col;
      bucket[k] = hit;
      issues.push(hit);
    }
    var iC = idx['Campaign Name'], iS = idx['Ad Set Name'], iA = idx['Ad Name'];
    var iGoal = idx['Optimization Goal'], iBid = idx['Bid Amount'], iAttr = idx['Attribution Spec'];
    var iLink = idx['Link'], iCta = idx['Call to Action'];
    if (iC == null) push('error', null, 'Campaign Name', '缺少列：Campaign Name（必填）');
    if (iS == null) push('error', null, 'Ad Set Name', '缺少列：Ad Set Name（必填）');
    if (iA == null) push('error', null, 'Ad Name', '缺少列：Ad Name（必填）');
    if (!rows.length) push('error', null, null, '没有可导出的广告行');
    rows.forEach(function (r, i) {
      if (iC != null && !(r[iC] || '').trim()) push('error', i, 'Campaign Name', '广告系列名称为空');
      if (iS != null && !(r[iS] || '').trim()) push('error', i, 'Ad Set Name', '广告组名称为空');
      if (iA != null && !(r[iA] || '').trim()) push('error', i, 'Ad Name', '广告名称为空');
      if (iGoal != null) {
        var g = String(r[iGoal] || '').trim();
        if (g && VALID_GOALS.indexOf(g) < 0) push('warn', i, 'Optimization Goal', '成效目标「' + g + '」不在常见枚举中，导入可能报错');
      }
      if (iBid != null) {
        var b = String(r[iBid] || '').trim();
        if (b && isNaN(Number(b))) push('warn', i, 'Bid Amount', 'Bid 金额「' + b + '」不是数字');
      }
      if (iAttr != null) {
        var a = String(r[iAttr] || '').trim();
        if (a) {
          try { JSON.parse(a); } catch (e) { push('warn', i, 'Attribution Spec', '归因设置不是有效 JSON，导入可能报错'); }
        }
      }
      // CTA 类型与落地页类型匹配预警：游戏类 CTA 配普通网站落地页时，FB 导入会自动降级为「详细了解」
      //（如 PLAY_GAME → LEARN_MORE）。插件不改 CTA，此提示帮助解释导入后按钮变化。
      if (iCta != null && iLink != null) {
        var cta = String(r[iCta] || '').trim();
        var lnk = String(r[iLink] || '').trim();
        if (/GAME/.test(cta) && lnk && !/^https?:\/\/(play\.google\.com|apps\.apple\.com|itunes\.apple\.com|store\.steampowered\.com|g\.com)/.test(lnk)) {
          push('warn', i, 'Call to Action', '行动号召「' + cta + '」为游戏类按钮，但落地页是普通网站，FB 导入时可能自动降级为「详细了解」（LEARN_MORE）。如需保持按钮请将落地页改为游戏类页面。');
        }
      }
    });
    var media = countMediaRefs(headers, rows);
    if (media.rowCount > 0) {
      push('warn', null, null, '检测到 ' + media.rowCount + ' 行带素材引用（' + media.columns.join('、') +
        '）。两个账户共享同一个商用素材库时这些 ID 通用，可以直接导入；不共享时需先把素材传到目标账户，再用「素材 Hash 映射」换成新 ID，否则会报素材库权限错误。');
    }
    // 有文件名没 hash：FB 只能按文件名去素材库 / 本地找图，找不到就报错
    var iHash = idx['Image Hash'], iFn = idx['Image File Name'];
    if (iHash != null && iFn != null) {
      var fnOnly = 0;
      for (var ri = 0; ri < rows.length; ri++) {
        if (String(rows[ri][iFn] || '').trim() && !String(rows[ri][iHash] || '').trim()) fnOnly++;
      }
      if (fnOnly) {
        push('warn', null, null, fnOnly + ' 行只有 Image File Name 没有 Image Hash。FB 会按文件名去素材库找图，找不到就报错——补回 hash，或把这一列清空。');
      }
    }
    // 目录引用：有值 → FB 会把广告建成目录广告（即使原广告不是）
    var catCols = ['Catalog ID', 'Product Set ID', 'Product Catalog ID', 'Template URL'];
    var catHit = [];
    catCols.forEach(function (c) {
      var i = idx[c];
      if (i == null) return;
      for (var ri = 0; ri < rows.length; ri++) {
        if (String(rows[ri][i] || '').trim()) { catHit.push(c); break; }
      }
    });
    if (catHit.length) {
      push('warn', null, null, '检测到目录引用列有值（' + catHit.join('、') +
        '）。FB 会据此把广告建成目录广告，导入后打开系列会看到目录已开启。非目录广告请清空，或取消勾选「保留目录引用」。');
    }
    return issues;
  }

  /**
   * 多文件合并：以第一个文件的表头为基准，其他文件按表头名对齐（缺失列填空、多余列丢弃）。
   * @returns {{headers:string[], rows:string[][], files:number, skippedColumns:number}}
   */
  function mergeFiles(headersList, rowsList) {
    if (!headersList.length) return { headers: [], rows: [], files: 0, skippedColumns: 0 };
    var base = headersList[0];
    /* 表头名 → 基准列下标。原来是 base.indexOf(name) 嵌套在文件循环里，
       N 个文件 × M 列 × 基准列数，列多时是纯浪费；这里预建一次 Map 复用。 */
    var baseIndex = new Map();
    for (var bi0 = 0; bi0 < base.length; bi0++) {
      if (!baseIndex.has(base[bi0])) baseIndex.set(base[bi0], bi0);   // 重名列取首个，与 indexOf 一致
    }
    var merged = [];
    var skipped = 0;
    for (var f = 0; f < headersList.length; f++) {
      var h = headersList[f];
      var colMap = new Array(base.length);
      var missing = [];
      h.forEach(function (name, i) {
        var bi = baseIndex.has(name) ? baseIndex.get(name) : -1;
        if (bi >= 0) colMap[bi] = i;
        else missing.push(name);
      });
      skipped += missing.length;
      (rowsList[f] || []).forEach(function (r) {
        var nr = new Array(base.length).fill('');
        colMap.forEach(function (si, bi) { if (si != null && si < r.length) nr[bi] = r[si]; });
        merged.push(nr);
      });
    }
    return { headers: base, rows: merged, files: headersList.length, skippedColumns: skipped };
  }

  /**
   * 链接批量替换：只动链接列（Link / Display Link / Additional Link N / CTA Link 等），
   * 不碰正文、标题、广告名——那里出现的 URL 是文案的一部分，改了等于改素材内容。
   * @param {string[]} headers 表头
   * @param {string[][]} rows 行
   * @param {Array<{from:string, to:string}>} pairs 替换对（from 非空才生效；from==to 跳过）
   * @param {{anyColumn?:boolean}} [opts] anyColumn=true 时才扫全表（老行为）
   * @returns {{rows:string[][], replaced:number, changed:string[], linkColumns:string[], noLinkColumns:boolean}}
   */
  function replaceLinks(headers, rows, pairs, opts) {
    var out = rows.map(function (r) { return r.slice(); });
    var list = (pairs || []).filter(function (p) {
      return p && String(p.from || '').trim() && String(p.from) !== String(p.to);
    });
    var linkColumns = [];
    (headers || []).forEach(function (hd, i) {
      if (LINK_COL_RE.test(String(hd == null ? '' : hd).trim())) linkColumns.push(i);
    });
    var anyColumn = !!(opts && opts.anyColumn);
    var cols = anyColumn ? null : linkColumns;
    if (!list.length) return { rows: out, replaced: 0, changed: [], linkColumns: linkColumns.map(function (i) { return headers[i]; }), noLinkColumns: !linkColumns.length };
    /* 表里一个链接列都没认出来：与其把正文里的 URL 一起改掉，不如老实换回全表扫 */
    var scanAll = anyColumn || !linkColumns.length;
    var replaced = 0, changedSet = {};
    out.forEach(function (r) {
      var width = scanAll ? r.length : cols.length;
      for (var k = 0; k < width; k++) {
        var ci = scanAll ? k : cols[k];
        var v = r[ci];
        var s = v == null ? '' : String(v);
        if (!s) continue;
        var n = s;
        list.forEach(function (p) {
          var from = String(p.from), to = String(p.to == null ? '' : p.to);
          if (n.indexOf(from) >= 0) {
            n = n.split(from).join(to);
            if (n !== s) { replaced++; changedSet[headers[ci]] = true; }
          }
        });
        if (n !== s) r[ci] = n;
      }
    });
    return {
      rows: out, replaced: replaced, changed: Object.keys(changedSet),
      linkColumns: linkColumns.map(function (i) { return headers[i]; }),
      noLinkColumns: !linkColumns.length
    };
  }

  /* 链接列：和 clearColumns 里清链接那一串保持一致，多语言版位（Additional Link 1-9）都算。
     注意 URL Tags 不算——那里是 utm_* 参数串，不是能替换的落地页。 */
  var LINK_COL_RE = /^(?:Link|Display Link(?: \d+)?|Additional Link(?: \d+)?|Additional Display Link(?: \d+)?|Call to Action Link|Mobile App Deep Link)$/;

  /**
   * 把文件里所有链接列的取值收成一份去重清单，给「旧链接」下拉当候选。
   * 只收链接列，不扫整张表——正文里的 URL 不该出现在替换下拉里（容易选错、一换全换）。
   * @param {string[]} headers
   * @param {string[][]} rows
   * @param {number} [limit=200] 最多返回多少条（下拉太长会卡）
   * @returns {Array<{url:string, count:number, column:string}>} 按首次出现顺序
   */
  function collectLinks(headers, rows, limit) {
    var max = limit > 0 ? limit : 200;
    var cols = [];
    (headers || []).forEach(function (hd, i) {
      if (LINK_COL_RE.test(String(hd == null ? '' : hd).trim())) cols.push(i);
    });
    if (!cols.length) return [];
    var map = Object.create(null);
    var order = [];
    (rows || []).forEach(function (r) {
      if (!r) return;
      cols.forEach(function (ci) {
        var v = String(r[ci] == null ? '' : r[ci]).trim();
        if (!v || v.length > 500) return;
        if (!map[v]) {
          map[v] = { url: v, count: 0, column: String(headers[ci] == null ? '' : headers[ci]).trim() };
          order.push(v);
        }
        map[v].count++;
      });
    });
    return order.slice(0, max).map(function (u) { return map[u]; });
  }

  /**
   * 账户级引用列：主页对象（o:...）/ 像素（tp:...）/ IG 账号（x:...）/ 受众 / 应用 / 表单。
   * 这些 ID 跟着源账户走，目标账户没见过就报「数据不匹配」；要么清（丢广告类型），
   * 要么映射成目标账户的值。清或映射由用户选，这里只负责「能映射到」。
   */
  function isRefColumn(name) {
    var n = String(name == null ? '' : name).trim().toLowerCase();
    if (!n) return false;
    var lists = [E.OBJECT_REFS, E.SHARED_REFS];
    for (var l = 0; l < lists.length; l++) {
      var arr = lists[l] || [];
      for (var k = 0; k < arr.length; k++) {
        if (String(arr[k]).toLowerCase() === n) return true;
      }
    }
    return false;
  }

  /**
   * 换素材库 / 跨账户搬广告时的 ID 替换。
   * 覆盖两类列：素材列（Image Hash / Video ID …）与账户级引用列（Link Object ID /
   * Conversion Tracking Pixels / Optimized Event / Instagram Account ID …）。
   * 整格（或逗号分隔的每一段）精确匹配，不做子串替换，避免误伤文案 / 链接。
   */
  function replaceMediaIds(headers, rows, pairs) {
    var out = rows.map(function (r) { return r.slice(); });
    var list = (pairs || []).filter(function (p) {
      return p && String(p.from == null ? '' : p.from).trim() && String(p.to == null ? '' : p.to).trim();
    });
    if (!list.length) return { rows: out, replaced: 0, changed: [], misses: [] };

    var map = new Map();
    list.forEach(function (p) { map.set(String(p.from).trim(), String(p.to).trim()); });

    var cols = [];
    headers.forEach(function (hn, i) {
      var name = String(hn).trim();
      if (isMediaColumn(name) || isRefColumn(name)) cols.push(i);
    });
    if (!cols.length) {
      return { rows: out, replaced: 0, changed: [], misses: list.map(function (p) { return String(p.from).trim(); }) };
    }

    var hit = {}, changed = [];
    out.forEach(function (r) {
      for (var c = 0; c < cols.length; c++) {
        var ci = cols[c];
        var raw = String(r[ci] == null ? '' : r[ci]);
        if (!raw.trim()) continue;
        // Image Crops 这类列可能是逗号分隔的多值，逐段替换
        var parts = raw.split(',');
        var dirty = false;
        for (var k = 0; k < parts.length; k++) {
          var key = parts[k].trim();
          if (map.has(key)) {
            /* 用 split/join 而不是 String.replace(key, to)：replace 的替换串里
               "$&"、"$1"、"$'" 都是特殊模式，目标 ID 里恰好带 $ 时会被当成模板展开。 */
            parts[k] = parts[k].split(key).join(map.get(key));
            hit[key] = true;
            dirty = true;
          }
        }
        if (dirty) {
          r[ci] = parts.join(',');
          if (changed.indexOf(headers[ci]) < 0) changed.push(headers[ci]);
        }
      }
    });

    var misses = list.map(function (p) { return String(p.from).trim(); })
      .filter(function (k) { return !hit[k]; });

    return { rows: out, replaced: Object.keys(hit).length, changed: changed, misses: misses };
  }

  /** 无 BOM 序列化（CSV 备选输出，对齐用户手动编辑可用文件的格式） */  function serializePlain(headers, rows, delim) {
    function quote(f) {
      if (f == null) return '';
      var s = String(f);
      if (s.indexOf(delim) >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    }
    var lines = [headers.map(quote).join(delim)];
    for (var i = 0; i < rows.length; i++) lines.push(rows[i].map(quote).join(delim));
    return lines.join('\r\n');
  }

  /**
   * 分批导出：把清洗后的行按「系列」或「固定条数」拆成多批。
   * @param {string[]} headers 表头
   * @param {string[][]} rows 已清洗行（名称路径已唯一化，Campaign Name 可直接作分组键）
   * @param {string} mode 'campaign' 按系列（每系列一批）| 'size' 按数量（每 N 条一批）
   * @param {number} size mode='size' 时每批条数（>=1）
   * @returns {{batches:{name:string, rows:string[][]}[], total:number, reason:string}}
   */
  function batchRows(headers, rows, mode, size) {
    if (mode !== 'campaign' && mode !== 'size') return { batches: [{ name: 'all', rows: rows }], total: rows.length, reason: '' };
    var ci = headers.indexOf('Campaign Name');
    if (mode === 'size') {
      var n = Math.max(1, parseInt(size, 10) || 10);
      var batches = [];
      for (var i = 0; i < rows.length; i += n) {
        batches.push({ name: 'batch' + (batches.length + 1), rows: rows.slice(i, i + n) });
      }
      return { batches: batches, total: rows.length, reason: '每 ' + n + ' 条一批，共 ' + batches.length + ' 批' };
    }
    // campaign 模式：按唯一化后的系列名分组（同名系列已带后缀，天然区分）
    var groups = [];
    var index = {};
    rows.forEach(function (r) {
      var name = ci >= 0 && r[ci] != null ? String(r[ci]) : '(未命名系列)';
      if (Object.prototype.hasOwnProperty.call(index, name)) groups[index[name]].rows.push(r);
      else { index[name] = groups.length; groups.push({ name: name, rows: [r] }); }
    });
    return { batches: groups, total: rows.length, reason: '按系列分批，共 ' + groups.length + ' 批' };
  }

  /** 目录广告产品集归一：同一广告组（系列+组）内的 Product Set ID 统一为第一个非空值。
   *  FB 批量导入规则：一个广告组只能挂一个产品集，官方导出文件常因每行带不同 Product Set ID 导致「数据不匹配」。
   *  @returns {{rows:string[][], changed:string[]}}
   */
  function normalizeProductSet(headers, rows) {
    var i = headers.indexOf('Product Set ID');
    if (i < 0) return { rows: rows, changed: [] };
    var iC = headers.indexOf('Campaign Name'), iS = headers.indexOf('Ad Set Name');
    var iCID = headers.indexOf('Campaign ID'), iSID = headers.indexOf('Ad Set ID');
    var iPath = headers.indexOf(E.PATH_KEY_COLUMN || 'FB Path Key');
    var out = rows.map(function (r) { return r.slice(); });
    var groups = Object.create(null), changed = [];
    out.forEach(function (r, ri) {
      var path = iPath >= 0 ? String(r[iPath] || '').split('/') : [];
      var campaign = iCID >= 0 && r[iCID] ? ['id', r[iCID]] :
        path[0] ? ['path', path[0]] : ['name', iC >= 0 ? r[iC] : ''];
      var adSet = iSID >= 0 && r[iSID] ? ['id', r[iSID]] :
        path[1] ? ['path', path[1]] : ['name', iS >= 0 ? r[iS] : ''];
      // 同名不等于同对象；先用原 ID / 路径键，名字只作最后的回退。
      var k = JSON.stringify([campaign, adSet]);
      if (!groups[k]) groups[k] = { first: '', rows: [] };
      if (!groups[k].first && String(r[i] || '').trim()) groups[k].first = r[i];
      groups[k].rows.push(ri);
    });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      if (!g.first) return;
      g.rows.forEach(function (ri) {
        if (String(out[ri][i] || '') !== g.first) {
          out[ri][i] = g.first;
          if (changed.indexOf('Product Set ID') < 0) changed.push('Product Set ID');
        }
      });
    });
    return { rows: out, changed: changed };
  }

  /** 统计同名广告组数：(系列+组+广告名) 出现多次 = 一组同名。返回 { groups: number, ads: number } */
  function countDuplicateAdNames(headers, rows) {
    var iC = headers.indexOf('Campaign Name'), iS = headers.indexOf('Ad Set Name'), iA = headers.indexOf('Ad Name');
    if (iC < 0 || iS < 0 || iA < 0) return { groups: 0, ads: 0 };
    var seen = {}, dupGroups = 0, dupAds = 0, counted = {};
    rows.forEach(function (r) {
      var k = String(r[iC] || '') + '\u0000' + String(r[iS] || '') + '\u0000' + String(r[iA] || '');
      if (seen[k]) {
        if (!counted[k]) { counted[k] = true; dupGroups++; }
        dupAds++;
      } else seen[k] = true;
    });
    return { groups: dupGroups, ads: dupAds };
  }

  /** 文件名清洗：去 Windows 非法字符，控制长度（截断时不切开代理对，避免 emoji 变乱码） */
  function safeFileName(name, maxLen) {
    var s = String(name == null ? '' : name).replace(/[\\/:*?"<>|]/g, '_').trim();
    if (!s) s = 'batch';
    var lim = maxLen || 40;
    if (s.length > lim) {
      s = s.slice(0, lim);
      var code = s.charCodeAt(s.length - 1);
      if (code >= 0xd800 && code <= 0xdbff) s = s.slice(0, -1);
    }
    return s;
  }

  /** 多文件 ZIP 打包（store 无压缩），用于分批导出：entries = [{name, data: Uint8Array}] */
  function buildZip(entries) {
    return zipStore(entries);
  }

  // —— 本分片对外暴露 ——
  E.validateForImport = validateForImport;
  E.mergeFiles = mergeFiles;
  E.replaceLinks = replaceLinks;
  E.collectLinks = collectLinks;
  E.replaceMediaIds = replaceMediaIds;
  E.serializePlain = serializePlain;
  E.batchRows = batchRows;
  E.normalizeProductSet = normalizeProductSet;
  E.countDuplicateAdNames = countDuplicateAdNames;
  E.safeFileName = safeFileName;
  E.buildZip = buildZip;
  E.__.VALID_GOALS = VALID_GOALS;
  E.__.isRefColumn = isRefColumn;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
