/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 6.5/7：多语言语言位随机化
 *
 * 背景：一条多语言广告最多 10 个语言位（Default Language + Additional Language 1-9）。
 *       同一个广告组里放 8 条广告、每条都带满同样的 10 种语言，等于 8 条广告抢同一批人；
 *       这里把每条广告的语言位整组换成语言池里的另一组，让同组广告各覆盖不同语种。
 *
 * 做法：只改语言标签，不动槽位顺序和文案——多语言导出的 10 个位本来就是同一套文案，
 *       所以换标签不会出现「文案和语言对不上」的新问题。
 *
 * 固定语言（pin）默认落在**最后一个非空位**（一定是 Additional Language N）：
 * 审核首先看的是 Default Language 那一版，把要保住的那个语种挪出默认位、默认位给一个随机语种，
 * 才不会把真正的投放语种直接摊在审核眼前。需要旧行为时传 pinAt:'first'。
 *
 * 随机源：seed + 行号 派生的确定性 RNG。同样的设置重复计算得到同样的结果，
 *         预览与「变更对比」不会每次刷新都跳；点「重新洗牌」改 seed 才会变。
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});

  /* —— 语言池（FB 广告管理器真正接受的取值）——
     2026-11-04 实测校准：按广告管理器导入报错里给出的合法值清单重建。
     之前池子里塞了 Lao / Zulu / Bengali / Chinese (Traditional) 这些 FB 不收的名字，
     随机化一旦抽到就会被导入拦下（「输入值无效：你输入的 Lao 不适用于 Default Language」）。
     现在池子与 FB 枚举一一对应；不在 LANG_SUPPORTED 里的写法会被过滤并在界面上提示。 */
  var LANG_SUPPORTED = [
    'Afrikaans', 'Albanian', 'Arabic', 'Armenian', 'Azerbaijani',
    'Basque', 'Belarusian', 'Bosnian', 'Bulgarian',
    'Catalan', 'Chinese (Simplified)', 'Croatian', 'Czech',
    'Danish', 'Dutch', 'English', 'Esperanto', 'Estonian',
    'Filipino', 'Finnish', 'French', 'Frisian',
    'Georgian', 'German', 'Greek',
    'Hebrew', 'Hindi', 'Hungarian',
    'Icelandic', 'Indonesian', 'Irish', 'Italian',
    'Japanese', 'Kazakh', 'Korean', 'Kurdish (Kurmanji)',
    /* Latin 不进池：Meta 的 adlocale 里没有 la_VA 的编号，随机到它等于白扔一个语言位 */
    'Latvian', 'Lithuanian',
    'Macedonian', 'Malay', 'Malayalam', 'Marathi',
    'Nepali', 'Norwegian',
    'Persian', 'Polish', 'Portuguese',
    'Romanian', 'Russian',
    'Serbian', 'Slovak', 'Slovenian', 'Spanish', 'Swahili', 'Swedish',
    'Tamil', 'Thai', 'Traditional Chinese (Hong Kong)', 'Traditional Chinese (Taiwan)',
    'Turkish', 'Ukrainian', 'Urdu', 'Vietnamese', 'Welsh'
  ];

  /* 池子就是受支持集合；两者分开是为了让测试能单独盯住"池 ⊆ 合法值" */
  var LANG_POOL = LANG_SUPPORTED.slice();

  /* 旧版池子里有、但 FB 导入会拒绝的写法（用于给老文件/老存档出提示，不参与随机化） */
  var LANG_UNSUPPORTED = [
    'Amharic', 'Bengali', 'Burmese', 'Chinese (Traditional)', 'Galician', 'Gujarati',
    'Kannada', 'Khmer', 'Kyrgyz', 'Lao', 'Mongolian', 'Pashto', 'Punjabi',
    'Sinhala', 'Somali', 'Telugu', 'Uzbek', 'Zulu'
  ];

  /* 能替换成 FB 认的值的，给一条建议；换不了的（Lao 这类）只提示删掉 */
  var LANG_SUGGEST = {
    'Chinese (Traditional)': 'Traditional Chinese (Taiwan)'
  };


  /* —— 语言的中文名 ——
     表里写进表格的仍然是 FB 的字面值（English / Chinese (Simplified) …），
     中文名只用于界面显示、以及「用户直接粘中文进语言池」时的反查。
     别在这里改名：LANG_POOL 是 FB 广告管理器的字面值，动一个字母导出就可能对不上。 */
  var LANG_ZH = {
    'Afrikaans': '南非荷兰语',
    'Albanian': '阿尔巴尼亚语',
    'Amharic': '阿姆哈拉语',
    'Arabic': '阿拉伯语',
    'Armenian': '亚美尼亚语',
    'Azerbaijani': '阿塞拜疆语',
    'Basque': '巴斯克语',
    'Belarusian': '白俄罗斯语',
    'Bengali': '孟加拉语',
    'Bosnian': '波斯尼亚语',
    'Bulgarian': '保加利亚语',
    'Burmese': '缅甸语',
    'Catalan': '加泰罗尼亚语',
    'Chinese (Simplified)': '中文（简体）',
    'Chinese (Traditional)': '中文（繁体）',
    'Croatian': '克罗地亚语',
    'Czech': '捷克语',
    'Danish': '丹麦语',
    'Dutch': '荷兰语',
    'English': '英语',
    'Esperanto': '世界语',
    'Estonian': '爱沙尼亚语',
    'Filipino': '菲律宾语',
    'Finnish': '芬兰语',
    'French': '法语',
    'Galician': '加利西亚语',
    'Georgian': '格鲁吉亚语',
    'German': '德语',
    'Greek': '希腊语',
    'Gujarati': '古吉拉特语',
    'Hebrew': '希伯来语',
    'Hindi': '印地语',
    'Hungarian': '匈牙利语',
    'Icelandic': '冰岛语',
    'Indonesian': '印尼语',
    'Irish': '爱尔兰语',
    'Italian': '意大利语',
    'Japanese': '日语',
    'Kannada': '卡纳达语',
    'Kazakh': '哈萨克语',
    'Khmer': '高棉语',
    'Korean': '韩语',
    'Kurdish (Kurmanji)': '库尔德语（库尔曼吉）',
    'Kyrgyz': '吉尔吉斯语',
    'Lao': '老挝语',
    'Latvian': '拉脱维亚语',
    'Lithuanian': '立陶宛语',
    'Macedonian': '马其顿语',
    'Malay': '马来语',
    'Malayalam': '马拉雅拉姆语',
    'Marathi': '马拉地语',
    'Mongolian': '蒙古语',
    'Nepali': '尼泊尔语',
    'Norwegian': '挪威语',
    'Pashto': '普什图语',
    'Persian': '波斯语',
    'Polish': '波兰语',
    'Portuguese': '葡萄牙语',
    'Punjabi': '旁遮普语',
    'Romanian': '罗马尼亚语',
    'Russian': '俄语',
    'Serbian': '塞尔维亚语',
    'Sinhala': '僧伽罗语',
    'Slovak': '斯洛伐克语',
    'Slovenian': '斯洛文尼亚语',
    'Somali': '索马里语',
    'Spanish': '西班牙语',
    'Swahili': '斯瓦希里语',
    'Swedish': '瑞典语',
    'Tamil': '泰米尔语',
    'Telugu': '泰卢固语',
    'Frisian': '弗里西语',
    'Latin': '拉丁语',
    'Traditional Chinese (Hong Kong)': '中文（繁体·香港）',
    'Traditional Chinese (Taiwan)': '中文（繁体·台湾）',
    'Thai': '泰语',
    'Turkish': '土耳其语',
    'Ukrainian': '乌克兰语',
    'Urdu': '乌尔都语',
    'Uzbek': '乌兹别克语',
    'Vietnamese': '越南语',
    'Welsh': '威尔士语',
    'Zulu': '祖鲁语'
  };

  /* —— 额外的叫法 ——
     广告管理器语言下拉里偶尔带地区后缀，日常也有人直接写「英文」「简体」。
     这些只做输入侧的别名，输出永远是 LANG_POOL 里的字面值。 */
  var LANG_ALIAS = {
    '英文': 'English',
    '英语（美国）': 'English',
    '中文': 'Chinese (Simplified)',
    '简体中文': 'Chinese (Simplified)',
    '中文简体': 'Chinese (Simplified)',
    '简体': 'Chinese (Simplified)',
    '繁体中文': 'Chinese (Traditional)',
    '中文繁体': 'Chinese (Traditional)',
    '繁体': 'Chinese (Traditional)',
    '朝鲜语': 'Korean',
    '波斯语': 'Persian',
    '德文': 'German',
    '德语': 'German',
    'Deutsch': 'German',
    '法文': 'French',
    '法语': 'French',
    '日文': 'Japanese',
    '日语': 'Japanese',
    '葡萄牙语（巴西）': 'Portuguese',
    '西班牙语（西班牙）': 'Spanish',
    '西班牙语（拉美）': 'Spanish'
  };

  /* 反查表：小写字面值 / 中文名 / 别名 → 规范值 */
  var LANG_INDEX = (function () {
    var m = Object.create(null);
    function put(k, v) {
      var key = String(k == null ? '' : k).trim().toLowerCase();
      if (key && !m[key]) m[key] = v;
    }
    Object.keys(LANG_ZH).forEach(function (en) { put(en, en); put(LANG_ZH[en], en); });
    Object.keys(LANG_ALIAS).forEach(function (k) { put(k, LANG_ALIAS[k]); });
    return m;
  })();

  /* 把任意写法归一到 FB 字面值；不认识的返回原样（用户可能真的有别的叫法） */
  function langCanonical(name) {
    var raw = String(name == null ? '' : name).trim();
    if (!raw) return '';
    var hit = LANG_INDEX[raw.toLowerCase()];
    if (hit) return hit;
    // 'English (US)' / 'English(US)' 这种去掉括号再试一次
    var bare = raw.replace(/\s*[（(][^)）]*[)）]\s*$/, '').trim();
    if (bare && bare !== raw) {
      hit = LANG_INDEX[bare.toLowerCase()];
      if (hit) return hit;
    }
    return raw;
  }

  /* 显示名：能认的给中文，认不出的原样返回（别把用户自己的值改掉） */
  function langLabel(name) {
    var raw = String(name == null ? '' : name).trim();
    if (!raw) return '';
    var canon = langCanonical(raw);
    return LANG_ZH[canon] || raw;
  }

  /* —— 小工具 —— */

  /* FNV-1a 32 位，只用来把「seed + 行标识」摊成 RNG 种子 */
  function langHash(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return h >>> 0;
  }

  /* mulberry32：小而稳，同一个种子永远同一串数 */
  function mulberry32(a) {
    a = a >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 这个值 FB 收不收：先归一，再看是否落在合法枚举里 */
  function isLangSupported(name) {
    var c = langCanonical(name);
    return !!c && LANG_SUPPORTED.indexOf(c) >= 0;
  }

  /* 语言池文本 → 数组：一行一个，也吃逗号/顿号/分号；# 开头当注释，大小写不敏感去重。
     FB 不接受的名字（Lao / Zulu / Chinese (Traditional) …）会被剔除，
     剔除项放在第二个返回值里，界面据此提示「已忽略哪些」，而不是让它们混进导出再被拦。 */
  function parseLangPoolResult(text) {
    var seen = Object.create(null);
    var out = [];
    var rejected = [];
    var rejSeen = Object.create(null);
    String(text == null ? '' : text).split(/[\r\n,;；、，|]+/).forEach(function (raw) {
      var s = String(raw).trim().replace(/^[`"'\s]+|[`"'\s]+$/g, '');
      if (!s || s.charAt(0) === '#') return;
      // 中文名 / 别名 / 带地区后缀的写法都归一到 FB 字面值，认不出的原样留着
      var canon = langCanonical(s);
      var k = canon.toLowerCase();
      if (LANG_SUPPORTED.indexOf(canon) < 0) {
        if (!rejSeen[k]) {
          rejSeen[k] = 1;
          rejected.push({ value: canon, suggest: LANG_SUGGEST[canon] || '' });
        }
        return;
      }
      if (seen[k]) return;
      seen[k] = 1;
      out.push(canon);
    });
    return { list: out, rejected: rejected };
  }

  function parseLangPool(text) {
    return parseLangPoolResult(text).list;
  }

  /* 表里已经写着的语言值里，哪些 FB 会拒——导出前给红字，比导入时才炸强 */
  function unsupportedLangCells(headers, rows) {
    var slots = findLanguageColumns(headers);
    var out = [];
    var seen = Object.create(null);
    var lines = rows || [];
    for (var r = 0; r < lines.length; r++) {
      for (var s = 0; s < slots.length; s++) {
        var v = String(lines[r][slots[s].index] == null ? '' : lines[r][slots[s].index]).trim();
        if (!v) continue;
        var canon = langCanonical(v);
        if (LANG_SUPPORTED.indexOf(canon) >= 0) continue;
        var key = slots[s].column + '\u0000' + canon.toLowerCase();
        if (seen[key]) continue;
        seen[key] = 1;
        out.push({ row: r + 2, column: slots[s].column, value: v, can: canon, suggest: LANG_SUGGEST[canon] || '' });
      }
    }
    return out;
  }

  /* 表头里的语言列：Default Language + Additional Language 1..9 */
  function findLanguageColumns(headers) {
    var slots = [];
    for (var i = 0; i < 10; i++) {
      var name = i === 0 ? 'Default Language' : 'Additional Language ' + i;
      var idx = headers.indexOf(name);
      if (idx >= 0) slots.push({ slot: i, index: idx, column: name });
    }
    return slots;
  }

  /* 某个语言位对应的文案列（标题/正文：判断「各语言文案是否真的不同」够用了） */
  function slotCopyColumns(slot) {
    return slot === 0
      ? ['Title', 'Body']
      : ['Additional Title ' + slot, 'Additional Body ' + slot];
  }

  /* 语言位整版包含语言、文案、链接以及该语言的素材和裁剪信息。 */
  function slotBundleColumns(slot) {
    return slot === 0
      ? ['Default Language', 'Title', 'Body', 'Link Description', 'Link', 'Display Link',
        'Video ID', 'Video Thumbnail URL', 'Image Hash', 'Image File Name', 'Image Crops']
      : ['Additional Language ' + slot, 'Additional Title ' + slot, 'Additional Body ' + slot,
        'Additional Link Description ' + slot, 'Additional Link ' + slot, 'Additional Display Link ' + slot,
        'Additional Video ' + slot + ' ID', 'Additional Video ' + slot + ' Thumbnail URL',
        'Additional Image ' + slot + ' Hash', 'Additional Image ' + slot + ' File Name',
        'Additional Image ' + slot + ' Crops'];
  }

  /* 一个语言位在表里的实际存在的列（跳过表里没有的） */
  function slotBundleIndexes(headers, slot) {
    var cols = slotBundleColumns(slot);
    var out = [];
    for (var i = 0; i < cols.length; i++) {
      var idx = headers.indexOf(cols[i]);
      if (idx >= 0) out.push({ column: cols[i], index: idx, pos: i });
    }
    return out;
  }

  /* 按每行实际语言识别固定版本，兼容别名、稀疏列与不同位置。 */
  function pinnedLanguageSlots(headers, row, pin) {
    var key = langCanonical(pin).toLowerCase();
    if (!key) return [];
    return findLanguageColumns(headers).filter(function (s) {
      return langCanonical(row[s.index]).toLowerCase() === key;
    });
  }

  /* 处理前后行一一对应。固定版本始终以导入原表为准，包括清列后的导出边界。
     opts.skipCopy = true 时只搬语言位与素材，标题/正文/链接描述留给文案随机化写——
     否则固定语言那一版的文案永远等于原表（原表空着就一直是空，原表是日文就一直是日文）。 */
  function preservePinnedLanguage(headers, source, rows, pin, opts) {
    if (!pin) return rows;
    var skipCopy = !!(opts && opts.skipCopy);
    var COPY_COL = /(^|\s)(title|body|link\s+description)(\s|$)/i;
    return rows.map(function (r, ri) {
      var row = r.slice();
      var original = source[ri];
      var from = pinnedLanguageSlots(headers, original, pin)[0];
      if (!from) return row;
      var values = Object.create(null);
      slotBundleIndexes(headers, from.slot).forEach(function (c) {
        if (skipCopy && COPY_COL.test(c.column)) return;
        values[c.pos] = original[c.index];
      });
      pinnedLanguageSlots(headers, row, pin).forEach(function (to) {
        slotBundleIndexes(headers, to.slot).forEach(function (c) {
          if (Object.prototype.hasOwnProperty.call(values, c.pos)) row[c.index] = values[c.pos];
        });
      });
      return row;
    });
  }

  function distinctCount(list) {
    var seen = Object.create(null);
    var n = 0;
    for (var i = 0; i < list.length; i++) {
      if (!seen[list[i]]) { seen[list[i]] = 1; n++; }
    }
    return n;
  }

  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    var left = a.map(function (s) { return String(s).toLowerCase(); }).sort();
    var right = b.map(function (s) { return String(s).toLowerCase(); }).sort();
    for (var i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
    return true;
  }

  /* 从池里取 need 个互不相同、且不含固定语言的项；不够就返回空数组由调用方跳过 */
  function pickDistinct(rng, pool, need) {
    if (need <= 0) return [];
    if (pool.length < need) return [];
    var arr = pool.slice();
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr.slice(0, need);
  }

  /* 把「固定语言 + 随机语言」按位置排好：
     'last'（默认）= 随机组在前、固定语言落在最后一个非空位，也就是 Default Language 拿到的是随机语种；
     'first' = 旧行为，固定语言占第一个非空位。 */
  function assemble(picked, pin, pinAt) {
    if (!pin) return picked.slice();
    if (pinAt === 'first') return [pin].concat(picked);
    return picked.concat([pin]);
  }


  /* 同一条广告各语言位的文案是否不一致（真翻译过 → 换标签等于说谎，要报警告） */
  function copyDiffers(headers, slots, positions, row) {
    var titles = [];
    var bodies = [];
    positions.forEach(function (k) {
      var cols = slotCopyColumns(slots[k].slot);
      var ti = headers.indexOf(cols[0]);
      var bi = headers.indexOf(cols[1]);
      if (ti >= 0) titles.push(String(row[ti] == null ? '' : row[ti]).trim());
      if (bi >= 0) bodies.push(String(row[bi] == null ? '' : row[bi]).trim());
    });
    return distinctCount(titles) > 1 || distinctCount(bodies) > 1;
  }

  /* —— 主函数 ——
     opts = { pool: 数组或文本, pin: 固定语言（空串=不固定）, pinAt: 'last'(默认) | 'first',
              seed: 数字, skipCopyCheck: true 时不报「各语言位文案不一致」 }
     返回 { rows, slots, changed, rowsChanged, warnings, skipped, poolSize, pin, pinSlot } */
  function randomizeLanguages(headers, rows, opts) {
    opts = opts || {};
    var slots = findLanguageColumns(headers);
    var out = (rows || []).map(function (r) { return r.slice(); });
    var res = {
      rows: out,
      slots: slots.map(function (s) { return s.column; }),
      changed: 0,
      rowsChanged: [],
      warnings: [],
      skipped: { single: 0, pool: 0, noLang: 0, pin: 0 },
      poolSize: 0,
      pin: '',
      pinSlot: null,
      pinFilled: 0,
      bundlesMoved: 0
    };

    if (slots.length < 2) {
      res.skipped.noLang = out.length;
      return res;
    }

    var pool = Array.isArray(opts.pool) ? parseLangPool(opts.pool.join('\n')) : parseLangPool(opts.pool);
    if (!pool.length) pool = LANG_POOL.slice();

    var pin = langCanonical(opts.pin);
    var pinAt = opts.pinAt === 'first' ? 'first' : (opts.pinAt === 'keep' ? 'keep' : 'last');
    var skipCopyCheck = !!opts.skipCopyCheck;
    /* 语言位使用数：只填前 N 个非空位，其余留空（审核面更小，也更不像批量翻译） */
    var maxSlots = parseInt(opts.slotsMax, 10);
    if (!(maxSlots > 0)) maxSlots = slots.length;
    if (maxSlots > slots.length) maxSlots = slots.length;
    res.keepSlots = maxSlots;
    res.slotsUsed = [];
    var pinKey = pin.toLowerCase();
    if (pin && isLangSupported(pin) && !pool.some(function (l) { return l.toLowerCase() === pinKey; })) pool = [pin].concat(pool);
    if (pin && !isLangSupported(pin)) {
      res.warnings.push({
        level: 'error',
        message: '固定语言「' + pin + '」不在 FB 广告管理器接受的取值里，导入会被拦下' +
          (LANG_SUGGEST[langCanonical(pin)] ? '；建议改用 ' + LANG_SUGGEST[langCanonical(pin)] : '') + '。'
      });
    }
    var others = pool.filter(function (l) { return l.toLowerCase() !== pinKey; });

    res.pin = pin;
    res.poolSize = pool.length;

    var seed = (parseInt(opts.seed, 10) || 0) >>> 0;
    var iId = headers.indexOf('Ad ID');
    var iName = headers.indexOf('Ad Name');

    /* 预编译每个语言位的列索引，避免每行 headers.indexOf */
    var slotMaps = {};
    slots.forEach(function (s) {
      slotMaps[s.slot] = slotBundleIndexes(headers, s.slot);
    });

    function readBundle(row, slotNo) {
      var map = slotMaps[slotNo] || [];
      var vals = ['', '', '', '', '', ''];
      for (var i = 0; i < map.length; i++) {
        vals[map[i].pos] = String(row[map[i].index] == null ? '' : row[map[i].index]);
      }
      return vals;
    }

    function writeBundle(row, slotNo, vals) {
      var map = slotMaps[slotNo] || [];
      for (var i = 0; i < map.length; i++) {
        row[map[i].index] = vals[map[i].pos] == null ? '' : vals[map[i].pos];
      }
    }

    /* 语言「发牌」：所有广告从同一副洗好的牌里顺序取，而不是每条自己洗一次。
       独立洗牌时相邻两条广告撞上同一批语种的概率比直觉高得多（老大截图里就是
       连着好几条一样），顺序发牌则相邻两行天然不重叠，一副牌发到底再重洗。 */
    var deck = [];
    var deckPos = 0;
    function drawLangs(rng2, list, n) {
      if (n <= 0 || list.length < n) return [];
      if (!deck.length || deckPos + n > deck.length) {
        deck = list.slice();
        for (var d = deck.length - 1; d > 0; d--) {
          var q = Math.floor(rng2() * (d + 1));
          var tt = deck[d]; deck[d] = deck[q]; deck[q] = tt;
        }
        deckPos = 0;
      }
      var got = deck.slice(deckPos, deckPos + n);
      deckPos += n;
      return got;
    }

    var mismatch = 0;
    var mismatchNames = [];

    for (var i = 0; i < out.length; i++) {
      var row = out[i];
      var positions = [];
      for (var s = 0; s < slots.length; s++) {
        var v = String(row[slots[s].index] == null ? '' : row[slots[s].index]).trim();
        if (v) positions.push(s);
      }
      // 只有 1 个语言位 = 不是多语言广告，原样留着
      if (positions.length < 2) { res.skipped.single++; continue; }

      var effective = Math.min(positions.length, maxSlots);

      /* 固定语言要「整版」固定：先在这条广告里找出该语言的那一版（语言+文案+链接），
         找不到就用第一版补一版（链接先借用，记一条提示）。 */
      var pinned = null;
      var pinnedPos = -1;
      if (pin) {
        for (var b = 0; b < positions.length; b++) {
          var bun = readBundle(row, slots[positions[b]].slot);
          if (langCanonical(bun[0]).toLowerCase() === pinKey) { pinned = bun; pinnedPos = b; break; }
        }
        if (!pinned) {
          /* 这条广告原本没有固定语言这一版。
             pinFill='skip'（默认）：整行不动 —— 借别的版本的链接/素材等于篡改，宁可不固定；
             pinFill='borrow'：借第一版文案位补一版，链接和素材跟着借来（会记提示）。 */
          if (opts.pinFill === 'borrow') {
            pinned = readBundle(row, slots[positions[0]].slot);
            pinned[0] = pin;
            res.pinFilled++;
          } else {
            res.skipped.pin++;
            continue;
          }
        }
      }

      var need = pin ? effective - 1 : effective;
      /* 'keep'：固定语言留在它原来的列位（用户看着文件时位置不变，链接也不会「换到别的列」）；
         原本没有这个语言、或者它超出了本次的语言位数时退回 'last'。 */
      function buildNext(list) {
        if (!pinned) return list.slice();
        if (pinAt === 'keep' && pinnedPos >= 0 && pinnedPos < effective) {
          var arr = [];
          var pi = 0;
          for (var q = 0; q < effective; q++) arr.push(q === pinnedPos ? pin : list[pi++]);
          return arr;
        }
        return assemble(list, pin, pinAt === 'keep' ? 'last' : pinAt);
      }
      var idPart = (iId >= 0 ? String(row[iId] || '') : '') + '\u0001' + (iName >= 0 ? String(row[iName] || '') : '');
      var rng = mulberry32(langHash(seed + '\u0001' + i + '\u0001' + idPart));

      var picked = drawLangs(rng, others, need);
      if (need > 0 && !picked.length) {
        // 池子比语言位还少：摇不出不重复的一组，保留原样，最后统一报一句
        res.skipped.pool++;
        continue;
      }
      var next = buildNext(picked);

      // 恰好摇回原来那一组 → 再摇，最多 8 次；还一样就认了（池子太小）
      var curLangs = positions.map(function (p) { return String(row[slots[p].index] == null ? '' : row[slots[p].index]).trim(); });
      for (var tries = 0; tries < 8 && sameSet(next, curLangs.slice(0, effective)); tries++) {
        picked = drawLangs(rng, others, need);
        if (!picked.length) break;
        next = buildNext(picked);
      }

      if (!skipCopyCheck && copyDiffers(headers, slots, positions.slice(0, effective), row)) {
        mismatch++;
        if (mismatchNames.length < 5) mismatchNames.push(iName >= 0 ? (row[iName] || ('第 ' + (i + 1) + ' 行')) : ('第 ' + (i + 1) + ' 行'));
      }

      var before = [];
      var after = [];
      var pinAtPos = -1;
      if (pinned) {
        for (var q = 0; q < positions.length; q++) if (next[q] === pin) { pinAtPos = q; break; }
        if (pinAtPos >= 0 && pinAtPos < effective) res.bundlesMoved++;
      }
      /* 固定语言那一版要整版搬到目标位；目标位原来的那一版挪回它的原位，谁也不丢链接 */
      var swapped = null;
      if (pinAtPos >= 0 && pinAtPos < effective && pinnedPos >= 0 && pinnedPos < effective && pinnedPos !== pinAtPos) {
        swapped = readBundle(row, slots[positions[pinAtPos]].slot);
      }
      for (var k = 0; k < positions.length; k++) {
        var slotNo = slots[positions[k]].slot;
        var langIdx = slots[positions[k]].index;
        before.push(String(row[langIdx] == null ? '' : row[langIdx]).trim());
        if (k < effective) {
          if (k === pinAtPos) {
            /* 固定语言这一版整版搬过来：语言标签 + 标题/正文/链接描述 + 投放链接。
               它本来就在这个列位时一个字都不写 —— 用户的原版链接和素材引用必须原封不动。 */
            if (pinAtPos !== pinnedPos) writeBundle(row, slotNo, pinned);
          } else if (swapped && k === pinnedPos) {
            writeBundle(row, slotNo, swapped);
            row[langIdx] = next[k];
          } else {
            row[langIdx] = next[k];
          }
          after.push(next[k]);
        } else {
          /* 超出的语言位整版清空：语言 + 文案 + 链接一起清，避免残留外语文案或外链 */
          writeBundle(row, slotNo, ['', '', '', '', '', '']);
          after.push('');
        }
      }

      /* 其余有效版本在同条广告内洗牌链接，投放链接与展示链接始终成对。 */
      var links = [];
      var linksChanged = false;
      for (var lk = 0; lk < effective; lk++) {
        if (lk === pinAtPos) continue;
        var linkCols = slotBundleColumns(slots[positions[lk]].slot);
        var li = headers.indexOf(linkCols[4]);
        var di = headers.indexOf(linkCols[5]);
        if (li >= 0 && String(row[li] || '').trim()) {
          links.push({ linkIndex: li, displayIndex: di, values: [row[li], di >= 0 ? row[di] : ''] });
        }
      }
      var linkValues = links.map(function (l) { return l.values; });
      for (var sh = linkValues.length - 1; sh > 0; sh--) {
        var other = Math.floor(rng() * sh);
        var temp = linkValues[sh];
        linkValues[sh] = linkValues[other];
        linkValues[other] = temp;
      }
      links.forEach(function (l, n) {
        if (row[l.linkIndex] !== linkValues[n][0] || (l.displayIndex >= 0 && row[l.displayIndex] !== linkValues[n][1])) linksChanged = true;
        row[l.linkIndex] = linkValues[n][0];
        if (l.displayIndex >= 0) row[l.displayIndex] = linkValues[n][1];
      });

      if (linksChanged || before.join('\u0001') !== after.join('\u0001')) res.changed++;
      if (pin && res.pinSlot == null) {
        // 固定语言实际落在哪一个语言位：'last' 一定不是 Default Language（slot 0）
        res.pinSlot = pinAt === 'first' ? slots[positions[0]].slot
        : (pinAt === 'keep' && pinnedPos >= 0 && pinnedPos < effective ? slots[positions[pinnedPos]].slot : slots[positions[effective - 1]].slot);
      }
      if (!res.slotsUsed.length) {
        for (var u = 0; u < effective; u++) res.slotsUsed.push(slots[positions[u]].column);
      }
      if (res.rowsChanged.length < 200) {
        res.rowsChanged.push({
          row: i + 1,
          adName: iName >= 0 ? String(row[iName] || '') : '',
          from: before,
          to: after
        });
      }
    }

    if (mismatch) {
      res.warnings.push({
        level: 'warn',
        message: '有 ' + mismatch + ' 条广告各语言位的标题/正文并不相同（' + mismatchNames.join('、') +
          ' …），随机化只换语言标签，会把真翻译的文案标成别的语言。这类广告请关掉随机化单独处理。'
      });
    }
    if (res.skipped.pin) {
      res.warnings.push({
        level: 'warn',
        message: '有 ' + res.skipped.pin + ' 条广告原本没有「' + pin + '」这一版，已跳过语言随机，其他功能按各自开关处理。'
      });
    }
    if (res.skipped.pool) {
      res.warnings.push({
        level: 'warn',
        message: '有 ' + res.skipped.pool + ' 条广告的语言位比语言池里的语言还多（或池子太小），摇不出不重复的一组，这几条保持原样。把语言池加长，或勾掉固定语言再试。'
      });
    }
    if (res.pinFilled) {
      res.warnings.push({
        level: 'info',
        message: '有 ' + res.pinFilled + ' 条广告原本没有「' + pin + '」这一版，已补一个语言位（链接和文案先借该广告第一版）；开「文案随机化」后文案会换成 ' + pin + ' 的随机文案，链接请自己确认一遍。'
      });
    }
    return res;
  }

  E.LANG_POOL = LANG_POOL;
  E.LANG_SUPPORTED = LANG_SUPPORTED;
  E.LANG_UNSUPPORTED = LANG_UNSUPPORTED;
  E.LANG_SUGGEST = LANG_SUGGEST;
  E.isLangSupported = isLangSupported;
  E.parseLangPoolResult = parseLangPoolResult;
  E.unsupportedLangCells = unsupportedLangCells;
  E.LANG_POOL_TEXT = LANG_POOL.join('\n');
  E.parseLangPool = parseLangPool;
  E.langCanonical = langCanonical;
  E.langLabel = langLabel;
  E.LANG_ZH = LANG_ZH;
  E.findLanguageColumns = findLanguageColumns;
  E.slotCopyColumns = slotCopyColumns;
  E.slotBundleColumns = slotBundleColumns;
  E.slotBundleIndexes = slotBundleIndexes;
  E.pinnedLanguageSlots = pinnedLanguageSlots;
  E.preservePinnedLanguage = preservePinnedLanguage;
  E.randomizeLanguages = randomizeLanguages;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
