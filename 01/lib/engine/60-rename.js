/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 6/7：去重、广告名唯一化、高级改写
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  // —— 跨文件依赖（定义在更早加载的分片里，此处只取引用）——
  var isMediaColumn = E.__.isMediaColumn;   // 50-media

  /* 整行指纹（FNV-1a，32 位）。用途只是把"逐列比较"的候选集缩小：
     命中同指纹后再做一次真正的逐列比较，所以哈希碰撞不会导致误删。 */
  function rowFingerprint(r) {
    var h = 0x811c9dc5;
    for (var i = 0; i < r.length; i++) {
      var s = r[i] == null ? '' : String(r[i]);
      for (var k = 0; k < s.length; k++) {
        h ^= s.charCodeAt(k);
        h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
      }
      // 字段分隔符：避免 ['ab','c'] 与 ['a','bc'] 拼出同一个指纹
      h ^= 0x1f;
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return h;
  }

  function sameRow(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (String(a[i] == null ? '' : a[i]) !== String(b[i] == null ? '' : b[i])) return false;
    }
    return true;
  }

  /**
   * 行级去重：FB 官方导出偶发将同一广告完整复制为多行（同一 Ad ID、全部列完全相同，
   * 例如 1-N-1 多语言导出时整批广告平铺两次）。此类重复行会让导入后的广告条数翻倍。
   * 判定条件：Ad ID 非空且相同 + 全部列逐列完全一致 → 保留首行删除其余。
   * 同 ID 但内容不同（真正的多语言头行+扩展行）不会被误删。
   * @returns {{rows: string[][], removed: number}}
   */
  function dedupeRows(headers, rows) {
    var idx = {};
    headers.forEach(function (h, i) { idx[h] = i; });
    var iAID = idx['Ad ID'];
    if (iAID == null || !rows.length) return { rows: rows, removed: 0 };
    /* 原实现把整行 map+join('\u0001') 成一个巨型字符串再进 Map：550 列 × 5 万行
       等于在内存里额外堆出几千万字符，还要为每行分配一次数组。改成先算 32 位指纹，
       Map 里只放「指纹 → 行引用」，碰撞时再逐列确认。 */
    var seen = new Map(); // AdID -> Map(fingerprint -> 行数组)
    var out = [];
    var removed = 0;
    for (var ri = 0; ri < rows.length; ri++) {
      var r = rows[ri];
      var aid = String(r[iAID] || '').trim();
      if (!aid) { out.push(r); continue; }
      var fp = rowFingerprint(r);
      var bucket = seen.get(aid);
      if (!bucket) { bucket = new Map(); seen.set(aid, bucket); }
      var cand = bucket.get(fp);
      if (cand) {
        var dup = false;
        for (var c = 0; c < cand.length; c++) { if (sameRow(cand[c], r)) { dup = true; break; } }
        if (dup) { removed++; continue; }
        cand.push(r);
      } else {
        bucket.set(fp, [r]);
      }
      out.push(r);
    }
    return { rows: out, removed: removed };
  }

  /**
   * 层级路径键：给每一行写一个「原始层级身份」的键，跨户导入时不用改名字也能分辨
   * 「这是另一个系列/广告组/广告，只是恰好同名」。
   *
   * 为什么需要它：跨户导入必须清空 Campaign ID / Ad Set ID / Ad ID，清完之后下游
   * 只剩名字可以认层级，同名的两个系列会被当成同一个合并掉。以前的办法是给名字
   * 加「（2）」后缀，代价是导出的表跟原表名字对不上，核对时很难看。
   *
   * 这一列在清 ID 之前算好（有 ID 用 ID，没 ID 用「名字 + 出现序号」），下游按它
   * 分组，名字一个都不用动。列名固定为 `FB Path Key`，只给本插件重建用；喂给
   * FB 官方导入器时它不认识这列，会被忽略。
   * @returns {{headers: string[], rows: string[][], column: string}}
   */
  var PATH_KEY_COLUMN = 'FB Path Key';

  function ensurePathKey(headers, rows) {
    var hs = headers.slice();
    var iC = hs.indexOf('Campaign Name'), iS = hs.indexOf('Ad Set Name'), iA = hs.indexOf('Ad Name');
    var iCID = hs.indexOf('Campaign ID'), iSID = hs.indexOf('Ad Set ID'), iAID = hs.indexOf('Ad ID');
    var col = hs.indexOf(PATH_KEY_COLUMN);
    if (col < 0) { col = hs.length; hs.push(PATH_KEY_COLUMN); }
    var seq = Object.create(null);
    var taken = new Set(rows.map(function (r) { return String(r[col] == null ? '' : r[col]); }).filter(Boolean));
    var out = rows.map(function (r) {
      var row = r.slice();
      while (row.length < hs.length) row.push('');
      var cid = iCID >= 0 ? String(r[iCID] == null ? '' : r[iCID]).trim() : '';
      var sid = iSID >= 0 ? String(r[iSID] == null ? '' : r[iSID]).trim() : '';
      var aid = iAID >= 0 ? String(r[iAID] == null ? '' : r[iAID]).trim() : '';
      var key;
      if (cid || sid || aid) {
        key = [cid, sid, aid].join('/');
      } else if (String(r[col] == null ? '' : r[col]).trim()) {
        // 清过 ID 的导出表再处理时保留原始身份，不能退化成名称路径。
        key = r[col];
      } else {
        var cn = iC >= 0 ? String(r[iC] == null ? '' : r[iC]).trim() : '';
        var sn = iS >= 0 ? String(r[iS] == null ? '' : r[iS]).trim() : '';
        var an = iA >= 0 ? String(r[iA] == null ? '' : r[iA]).trim() : '';
        var base = [cn, sn, an].join('/');
        do {
          seq[base] = (seq[base] || 0) + 1;
          key = base + '#' + seq[base];
        } while (taken.has(key));
        taken.add(key);
      }
      row[col] = key;
      return row;
    });
    return { headers: hs, rows: out, column: PATH_KEY_COLUMN };
  }

  /**
   * 名称路径唯一化：清空对象 ID 后，FB 批量导入按
   * "系列名 → 广告组名 → 广告名" 的名称路径识别并创建对象。
   * 因此必须保证三层名称在各自的路径范围内唯一：
   *   1. 系列名全局唯一：同名但 ID 不同的系列（FB 允许）清 ID 后会被
   *      FB 合并为同一系列，必须改名区分（有 Campaign ID 时才可判定）；
   *   2. 广告组名在同一系列内唯一（同名但 ID 不同，有 Ad Set ID 才判定）；
   *   3. 广告名在同一系列+广告组内唯一（1-N-1 同名广告 → 报"数据不匹配"）。
   * 逐层为重复名称追加「（N）」后缀。注意：需在清空对象 ID 之前调用，
   * 否则无法用 ID 判定同名系列/广告组。
   * @returns {{rows: string[][], renamed: Array<{level:string,from:string,to:string,campaign?:string,adSet?:string}>}}
   */
  function ensureUniqueAdNames(headers, rows, opts) {
    opts = opts || {};
    var idx = {};
    headers.forEach(function (h, i) { idx[h] = i; });
    var iC = idx['Campaign Name'], iS = idx['Ad Set Name'], iA = idx['Ad Name'];
    var iCID = idx['Campaign ID'], iSID = idx['Ad Set ID'];
    if (iC == null || iS == null || iA == null) return { rows: rows, renamed: [] };

    var renamed = [];
    var out = rows.map(function (r) { return r.slice(); });
    var sfx = opts.suffix || 'paren';
    var suffix = function (base, n) {
      if (sfx === 'underscore') return base + '_' + n;
      if (sfx === 'dash') return base + '-' + n;
      return base + '（' + n + '）';
    };

    // 第 1 层：系列名全局去重（仅当存在 Campaign ID 时可判定同名系列）
    if (iCID != null) {
      var campIds = new Map(); // 系列名 -> 有序出现的 ID 列表
      out.forEach(function (r) {
        var c = r[iC] || '', id = r[iCID] || '';
        if (!campIds.has(c)) campIds.set(c, []);
        if (campIds.get(c).indexOf(id) < 0) campIds.get(c).push(id);
      });
      var idToName = new Map(); // 系列名\u0000ID -> 新系列名
      /* 预占这一层已经存在的所有名字：表里本来就有 C（2） 这种带后缀的系列时，
         新造的名字不能又撞上它，否则改名等于没改。 */
      var campTaken = new Set(Array.from(campIds.keys()));
      campIds.forEach(function (ids, name) {
        if (ids.length > 1) {
          var taken = new Set([name]);
          ids.forEach(function (id, j) {
            if (j === 0) {
              idToName.set(name + '\u0000' + id, name);
            } else {
              var n = 2, nn = suffix(name, n);
              while (taken.has(nn) || campTaken.has(nn)) { n++; nn = suffix(name, n); }
              taken.add(nn); campTaken.add(nn);
              idToName.set(name + '\u0000' + id, nn);
              renamed.push({ level: 'campaign', from: name, to: nn });
            }
          });
        }
      });
      out.forEach(function (r) {
        var c = r[iC] || '', id = r[iCID] || '';
        var nn = idToName.get(c + '\u0000' + id);
        if (nn) r[iC] = nn;
      });
    }

    // 第 2 层：广告组名在同一系列内去重（仅当存在 Ad Set ID 时可判定同名组）
    if (iSID != null) {
      var setIds = new Map(); // 系列名 -> Map(组名 -> 有序 ID)
      out.forEach(function (r) {
        var c = r[iC] || '', s = r[iS] || '', id = r[iSID] || '';
        if (!setIds.has(c)) setIds.set(c, new Map());
        var byName = setIds.get(c);
        if (!byName.has(s)) byName.set(s, []);
        if (byName.get(s).indexOf(id) < 0) byName.get(s).push(id);
      });
      var sidToName = new Map(); // 系列名\u0000组名\u0000ID -> 新组名
      setIds.forEach(function (byName, camp) {
        /* 同一个系列下所有组名先占位，理由同上 */
        var setTaken = new Set(Array.from(byName.keys()));
        byName.forEach(function (ids, sname) {
          if (ids.length > 1) {
            var taken = new Set([sname]);
            ids.forEach(function (id, j) {
              if (j === 0) {
                sidToName.set(camp + '\u0000' + sname + '\u0000' + id, sname);
              } else {
                var n = 2, nn = suffix(sname, n);
                while (taken.has(nn) || setTaken.has(nn)) { n++; nn = suffix(sname, n); }
                taken.add(nn); setTaken.add(nn);
                sidToName.set(camp + '\u0000' + sname + '\u0000' + id, nn);
                renamed.push({ level: 'adset', from: sname, to: nn, campaign: camp });
              }
            });
          }
        });
      });
      out.forEach(function (r) {
        var c = r[iC] || '', s = r[iS] || '', id = r[iSID] || '';
        var nn = sidToName.get(c + '\u0000' + s + '\u0000' + id);
        if (nn) r[iS] = nn;
      });
    }

    // 第 3 层：广告名在同一系列+广告组内去重（默认执行；keepAdNames=true 保持原名）
    if (opts.keepAdNames) return { rows: out, renamed: renamed };
    var adSeen = new Map(); // 系列名\u0000组名 -> Set(广告名)
    for (var k = 0; k < out.length; k++) {
      var c3 = out[k][iC] || '', s3 = out[k][iS] || '', a3 = out[k][iA] || '';
      var key = c3 + '\u0000' + s3;
      if (!adSeen.has(key)) adSeen.set(key, new Set());
      var aset = adSeen.get(key);
      if (aset.has(a3)) {
        var p = 2, na = suffix(a3, p);
        while (aset.has(na)) { p++; na = suffix(a3, p); }
        out[k][iA] = na;
        renamed.push({ level: 'ad', from: a3, to: na, campaign: c3, adSet: s3 });
        aset.add(na);
      } else {
        aset.add(a3);
      }
    }

    return { rows: out, renamed: renamed };
  }

  /**
   * 高级自定义（可选功能，默认不启用）：批量覆盖/清空系列、广告组、广告层字段。
   * 所有操作按列名匹配，列不存在则自动跳过，兼容 550/514/457/124 列等任意导出格式。
   * adv.bidStrategy: '' | FB 显示文本（'Highest volume or value' / 'Highest value' / 'Cost per result goal' /
   *     'Bid cap' / 'Target cost'）-> Campaign Bid Strategy（FB 导出该列存显示文本，非英文枚举）
   * adv.delivery: '' | 'Yes' | 'No' -> Use Accelerated Delivery
   * adv.optimizationGoal: '' | 'CONVERSIONS' | 'OFFSITE_CONVERSIONS' | 'VALUE_OPTIMIZATION' -> Optimization Goal
   * adv.bidAmount: '' | 数字 -> Bid Amount
   * adv.attributionClick: 0 | 1 | 7 | 28 -> 点击归因天数；浏览/参与观看归因 FB 规则恒为 1 天
   * adv.ageMin / adv.ageMax: '' | 数字 -> Age Min / Age Max
   * adv.placements: '' | 'facebook' | 'instagram' | 'facebook_instagram' -> 关闭对应 Positions 系列列（留空）
   * adv.removePixel / removePage / removeAdvertiser / removeUrl / removeCta: 清空对应列
   * adv.disclosure: '' | 'set' | 'clear' -> Regional Regulated Categories（set=追加 VOLUNTARY_VERIFICATION 不覆盖已有值）
   * @returns {{rows: string[][], changed: string[]}}
   */
  function applyAdvanced(headers, rows, adv) {
    var out = rows.map(function (r) { return r.slice(); });
    var idx = {};
    headers.forEach(function (h, i) { idx[h] = i; });
    var changed = [];
    var touched = {};
    function setCol(name, value) {
      var i = idx[name];
      if (i == null) return;
      var want = String(value);
      /* 整列都是这个值才算「没必要改」。只看首行会漏掉后面的旧值：
         第一行恰好等于目标值时直接 return，整列其实还有一半没覆盖。 */
      var same = true;
      for (var r0 = 0; r0 < out.length; r0++) {
        var cur0 = out[r0][i] == null ? '' : String(out[r0][i]);
        if (cur0 !== want) { same = false; break; }
      }
      if (same) return;
      for (var r = 0; r < out.length; r++) out[r][i] = want;
      if (!touched[name]) { touched[name] = true; changed.push(name); }
    }
    function clearCol(name) {
      var i = idx[name];
      if (i == null) return;
      var empty = true;
      for (var r = 0; r < out.length; r++) { if (out[r][i] != null && String(out[r][i]).trim()) { empty = false; break; } }
      if (!empty) {
        for (var k = 0; k < out.length; k++) out[k][i] = '';
        if (!touched[name]) { touched[name] = true; changed.push(name); }
      }
    }

    // 系列层面
    if (adv.bidStrategy) setCol('Campaign Bid Strategy', adv.bidStrategy);
    if (adv.delivery) setCol('Use Accelerated Delivery', adv.delivery);

    // 广告组层面
    if (adv.optimizationGoal) setCol('Optimization Goal', adv.optimizationGoal);
    if (adv.bidAmount && !isNaN(Number(adv.bidAmount))) setCol('Bid Amount', String(Number(adv.bidAmount)));
    if (adv.attributionClick) {
      // FB 归因规则（2026）：点击归因可选 1/7/28 天，浏览归因与参与观看归因恒为 1 天
      // 与 FB 官方导出一致：7 天点击+1 天浏览+1 天参与观看（印尼 7/1/1，巴西 1/1/1）
      var spec = JSON.stringify([
        { event_type: 'CLICK_THROUGH', window_days: adv.attributionClick },
        { event_type: 'VIEW_THROUGH', window_days: 1 },
        { event_type: 'ENGAGED_VIDEO_VIEW', window_days: 1 }
      ]);
      setCol('Attribution Spec', spec);
    }
    if (adv.ageMin && !isNaN(Number(adv.ageMin))) setCol('Age Min', String(Math.max(13, Math.min(65, Math.floor(Number(adv.ageMin))))));
    if (adv.ageMax && !isNaN(Number(adv.ageMax))) setCol('Age Max', String(Math.max(13, Math.min(65, Math.floor(Number(adv.ageMax))))));
    if (adv.placements) {
      // FB Positions 系列列：未启用的平台在官方导出中为空字符串（巴西版位.xlsx 证据）
      var offMap = {
        'facebook': ['Instagram Positions', 'Audience Network Positions', 'Messenger Positions', 'Oculus Positions', 'WhatsApp Positions'],
        'instagram': ['Facebook Positions', 'Audience Network Positions', 'Messenger Positions', 'Oculus Positions', 'WhatsApp Positions'],
        'facebook_instagram': ['Audience Network Positions', 'Messenger Positions', 'Oculus Positions', 'WhatsApp Positions']
      };
      (offMap[adv.placements] || []).forEach(clearCol);
    }
    if (adv.removePixel) {
      clearCol('Optimized Conversion Tracking Pixels');
      clearCol('Conversion Tracking Pixels');
    }
    if (adv.removeMedia === 'clear' || adv.removeMedia === 'clear_url') {
      headers.forEach(function (h) {
        if (isMediaColumn(h)) clearCol(h);
      });
    }
    if (adv.removeMedia === 'clear_url' || adv.removeUrl) {
      // 清全部投放链接（含多语言 Additional Link/Display Link），但保留 Display Link Description 描述文字
      headers.forEach(function (h) {
        if (/^Link$|^Link Object ID$|^Display Link( \d+)?$|^Additional Link( \d+)?$|^Additional Display Link( \d+)?$|^Call to Action Link$|^URL Tags$|^Mobile App Deep Link$/.test(h)) clearCol(h);
      });
    }

    // 广告层面
    if (adv.removeCta) {
      headers.forEach(function (h) {
        if (/^Call to Action Type$|^Call to Action$|^行动号召类型$|^行动号召$/.test(String(h).trim())) clearCol(h);
      });
    }
    if (adv.removePage) {
      clearCol('Campaign Page ID');
      clearCol('App Destination Page ID');
    }
    if (adv.removeAdvertiser) {
      headers.forEach(function (h) {
        if (/^(Advertiser|Payer|Beneficiary)/.test(h)) clearCol(h);
      });
    }
    if (adv.disclosure === 'set') {
      var ri = idx['Regional Regulated Categories'];
      if (ri != null) {
        var flag = false;
        for (var r3 = 0; r3 < out.length; r3++) {
          var cur = String(out[r3][ri] || '').trim();
          if (!cur) { out[r3][ri] = 'VOLUNTARY_VERIFICATION'; flag = true; }
          else if (cur.split(',').indexOf('VOLUNTARY_VERIFICATION') < 0) {
            out[r3][ri] = cur + ',VOLUNTARY_VERIFICATION'; flag = true;
          }
        }
        if (flag && !touched['Regional Regulated Categories']) {
          touched['Regional Regulated Categories'] = true; changed.push('Regional Regulated Categories');
        }
      }
    }
    if (adv.disclosure === 'clear') clearCol('Regional Regulated Categories');

    return { rows: out, changed: changed };
  }


  // —— 本分片对外暴露 ——
  E.dedupeRows = dedupeRows;
  E.ensurePathKey = ensurePathKey;
  E.PATH_KEY_COLUMN = PATH_KEY_COLUMN;
  E.ensureUniqueAdNames = ensureUniqueAdNames;
  E.applyAdvanced = applyAdvanced;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
