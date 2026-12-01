/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 2/7：列分类、广告树分析、清洗与序列化
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  // ============ 4. 列分类（识别"标识符"类列） ============
  // 必清：对象级标识符 —— 这正是跨账户导入报错的直接原因（留空=新建）
  var REQUIRED_CLEAN = ['Campaign ID', 'Ad Set ID', 'Ad ID'];

  /**
   * 账户级「对象引用」，换户以后这个 ID 在目标账户里不存在 —— 留着必报错，而且没有补救办法。
   *
   * 和素材列的区别：
   *   · 素材（Image Hash / Video ID / Image File Name）清掉以后还能用「素材 Hash 映射」换成目标账户的值，
   *     所以它们交给「清空账户 / 素材引用列」那个开关，默认保留、让用户决定。
   *   · 这一批是主页、像素、受众、目录、应用、表单这些「对象」，目标账户里各有一套自己的，
   *     表里的旧 ID 既不能映射也没法自动替换 —— 只能清掉，让导入时按新账户重新选。
   *
   * 实测事故（2026-11-17）：`Link Object ID` 留着源户的 `o:1900000000000040`，
   * 导入报「已被阻止 · 广告组 · Link Object ID · 数据不匹配」，整批广告组全被拦下。
   */
  /* 跨户必错、且没有地方填的「别的账户才有的对象」。
     这一组恒清：目标户里根本不存在，留着只会让 FB 报「数据不匹配」，
     而且表里没有任何别的列能让用户把它换成目标户的对象。
     注意这组里**不放**主页、像素、IG 账号 —— 见下面的 SHARED_REFS。 */
  var OBJECT_REFS = [
    'Creation Package Config ID', 'Campaign Page ID', 'App Destination Page ID', 'Place Page Set ID',
    'Application ID', 'Offer ID', 'Offline Event Data Set ID', 'Lead Form ID',
    'Story ID', 'Event ID', 'Call Extension Phone Data ID', 'Retailer IDs', 'Mockup ID',
    'Facebook App ID', 'iOS App Store ID', 'iPad App Store ID', 'iPhone App Store ID', 'Windows Store ID',
    'Location Cluster IDs', 'Location Set IDs', 'Excluded Location Cluster IDs',
    'Custom Audiences', 'Excluded Custom Audiences', 'Flexible Inclusions', 'Flexible Exclusions',
    'Product Audience Specs', 'Excluded Product Audience Specs',
    'Dynamic Audiences', 'Excluded Dynamic Audiences', 'Targeted Business Locations'
  ];

  /* 同一 BM / 同一主页下常常是共用的对象：主页、像素、IG 账号。
     它们的值一清，「广告组」的语义就变了 —— 主页互动的广告组变成没有主页，
     购买转化的广告组变成「是 PURCHASE 但没有像素」。用户的话是
     「导出来是什么类型的广告，导入到别的户就要是什么样」，
     所以这一组跟着「清空素材引用列」开关走，**默认保留**：
       · 同一 BM 内搬广告：主页和像素本来就能用，留着最省事；
       · 跨 BM、或目标户确实没有这些对象：才去勾那个开关，让它一起清
         （这时 FB 会按账户默认重建，代价是要在界面上重选主页和像素）。
     Optimized Event 必须跟像素同进退：只清像素不清 event，会得到
     「要按 PURCHASE 优化、但没给像素」这种建不出来的组合。 */
  var SHARED_REFS = [
    'Link Object ID',
    'Instagram Account ID', 'Instagram Account ID (New)',
    'Optimized Conversion Tracking Pixels', 'Conversion Tracking Pixels',
    'Optimized Custom Conversion ID', 'Optimized Pixel Rule', 'Optimized Event'
  ];

  // 默认清空：素材类标识（账户级，但可以靠「素材 Hash 映射」换成目标账户的值）
  // 注意：Image Hash / Video ID 是「账户级」标识，不是跨账户通用值。
  // 目标账户素材库里没有这些 hash 时，FB 批量导入会报「没有广告素材库权限」之类的误导文案。
  var KNOWN_DEFAULT = [
    'Video ID',
    'Image Hash', 'Image Crops', 'Video Thumbnail URL',
    // Image File Name 是素材库「按文件名找图」的入口：hash 清掉了但文件名留着，
    // FB 仍会去素材库按名匹配，找不到同样报错，所以必须一起清。
    'Image File Name',
    'Instagram Platform Image Hash', 'Instagram Platform Image Crops', 'Instagram Platform Image URL',
    /* 素材「声明列」必须跟素材一起清。
       只清 Video ID 留着 Dynamic Creative Ad Format = "Single Video"，FB 读到的是
       「这行声明自己是单视频创意，但没有视频」→ 整行「缺少信息栏」被阻止。
       同理 Creative Type / Ad Creative 那几列都是素材的另一种写法（ID、JSON、格式名），
       素材本体清了它们就是悬空的。注意这是「素材声明」不是「广告类型声明」：
       目录广告靠 Product Set ID，多语言靠语言列，那两类不在这一组里。 */
    'Dynamic Creative Ad Format', 'Optimized Ad Creative', 'Creative Type',
    'Ad Creative', 'Ad Creative ID', 'Ad Creative Customization',
  ];

  // 目录 / 产品集引用列：跨账户必错（A 账户的目录 ID 在 B 账户不存在），
  // 且一旦有值，FB 会把广告识别成「目录广告」建出来——即使原广告不是目录广告。
  // 默认清空；只有原广告确实是目录广告、且目标账户已建好同款目录时才勾「保留目录引用」。
  var CATALOG_COLS = ['Product Set ID', 'Catalog ID', 'Product Catalog ID', 'Template URL'];

  // 可选清空（默认不勾选）：仅在特定市场/特殊场景可能引用账户对象
  var OPTIONAL_CLEAN = [
    'Beneficiary', 'Payer',
    'Advertiser (financial ads in Australia)', 'Payer (financial ads in Australia)',
    'Beneficiary (financial ads in Taiwan)', 'Payer (financial ads in Taiwan)',
    'Advertiser (Taiwan)', 'Payer (Taiwan)',
    'Advertiser (Singapore)', 'Payer (Singapore)',
    'Advertiser (securities ads in India)', 'Payer (securities ads in India)',
    'Beneficiary (selected locations)', 'Payer (selected locations)',
    'Additional Custom Tracking Specs'
  ];

  /**
   * 对表头分类，返回每类列名列表（保序、去重）。
   * @param {string[]} headers
   * @returns {{required: string[], defaultClean: string[], optional: string[], catalog: string[]}}
   */
  function classifyColumns(headers) {
    var required = [], def = [], opt = [], cat = [], media = [];
    var seen = {};
    function push(list, name) {
      if (!seen[name]) { seen[name] = 1; list.push(name); }
    }
    /* 素材列同时进 def（保留兼容：defaultClean 仍是「默认这一组」的完整视图）
       和 media（真正用来决定「跟不跟素材一起清」的名单）。
       为什么必须分出来：只清 Video ID 会把多素材广告的变体组拆散 ——
       第 2 组以后只剩 Additional Body 2 / Additional Title 2 这些文案列，
       没有对应的 Additional Video 2 ID，FB 逐列报「数据不匹配」。
       素材 ID 在同一 BM 的户之间是共享的，默认根本不该清。 */
    function pushMedia(list, name) {
      if (!seen[name]) { seen[name] = 1; list.push(name); media.push(name); }
    }
    for (var i = 0; i < headers.length; i++) {
      var t = String(headers[i] || '').trim();
      if (!t) continue;
      // 目录引用列：单独一类，由「保留目录引用」开关决定，不再无条件放过
      if (CATALOG_COLS.indexOf(t) >= 0) { push(cat, t); continue; }
      if (REQUIRED_CLEAN.indexOf(t) >= 0) { push(required, t); continue; }
      /* 账户级引用（对象 / 主页 / 像素 / 受众 / 应用 / 表单 / 素材）默认**全部保留**，
         由「清空账户级引用列」那个开关决定清不清。用户的验收语是
         「我导出来是什么类型的广告，导入到别的户就要是什么样。素材文案主页像素事件
         等等等等都是要保留的」—— 一刀切清掉会让广告组的语义漂移（主页互动的广告组
         没有主页、购买转化的广告组「要 PURCHASE 但没像素」），也会把目录广告的
         参数拆散。只有真的跨 BM、目标户没有这些对象时，才去勾那个开关一起清。 */
      if (OBJECT_REFS.indexOf(t) >= 0) { push(def, t); continue; }
      if (SHARED_REFS.indexOf(t) >= 0) { push(def, t); continue; }
      if (OPTIONAL_CLEAN.indexOf(t) >= 0) { push(opt, t); continue; }
      if (KNOWN_DEFAULT.indexOf(t) >= 0) { pushMedia(def, t); continue; }
      /* 凡是「素材本体」一律进 media：清了它们，同一行里对应的
         Additional Body N / Additional Title N / Additional Description N
         就变成没有载体的孤儿，FB 会逐列报「数据不匹配」。 */
      if (/^Additional (Video \d+ ID|Video \d+ Thumbnail URL|Image \d+ (Hash|Crops))$/i.test(t)) { pushMedia(def, t); continue; }
      if (/^Product \d+ - (Image Hash|Image Crops|Video ID)$/i.test(t)) { pushMedia(def, t); continue; }
      if (/Marketing Message .*(Image Hash|Video ID|Video Thumbnail URL)/i.test(t)) { pushMedia(def, t); continue; }
      if (/Hash$/i.test(t) || /Image Crops$/i.test(t) || /Thumbnail URL$/i.test(t)) { pushMedia(def, t); continue; }
      // 模式规则：以 " ID"/" IDs" 结尾（这些是账户级对象引用，不是素材本体）
      if (/ ID$/i.test(t) || / IDs$/i.test(t) || /^ID$/i.test(t)) { push(def, t); continue; }
      if (/Instagram Account ID/i.test(t)) { push(def, t); continue; }
    }
    return { required: required, defaultClean: def, optional: opt, catalog: cat, media: media };
  }

  // ============ 5. 分组分析（广告树） ============
  /**
   * @param {{headers: string[], rows: string[][]}} parsed
   * @returns {{colIdx: Object, rowCount: number, campaigns: Array}}
   * campaigns: [{key, id, name, status, adSets: [{key, id, name, ads: [{row, name, status}]}]}]
   */
  function analyze(parsed) {
    var headers = parsed.headers, rows = parsed.rows;
    var need = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID', 'Ad ID', 'Campaign Status', 'Ad Status'];
    var colIdx = {};
    for (var ni = 0; ni < need.length; ni++) colIdx[need[ni]] = headers.indexOf(need[ni]);

    /* 原实现把 cell(name) 定义在行循环里：5 万行会新建 5 万个闭包对象，且每次调用
       都要走一遍 map 查找。这里把下标提出来、用同一个 pick() 直接取值，
       语义完全不变（列不存在或越界一律当空串）。 */
    var iCName = colIdx['Campaign Name'], iSName = colIdx['Ad Set Name'], iAName = colIdx['Ad Name'];
    var iCID = colIdx['Campaign ID'], iSID = colIdx['Ad Set ID'], iAID = colIdx['Ad ID'];
    var iCStatus = colIdx['Campaign Status'], iAStatus = colIdx['Ad Status'];
    function pick(r, i) { return (i >= 0 && i < r.length) ? (r[i] || '') : ''; }

    var campaigns = [];
    /* Object.create(null)：Campaign ID 恰好是 "__proto__"/"constructor" 时普通对象会取到
       原型上的真值，导致「系列被吃掉」。空原型表没有这个问题。 */
    var campMap = Object.create(null), asMap = Object.create(null);
    for (var ri = 0; ri < rows.length; ri++) {
      var r = rows[ri];
      var cid = pick(r, iCID), cname = pick(r, iCName);
      var asid = pick(r, iSID), asname = pick(r, iSName);
      var aid = pick(r, iAID), aname = pick(r, iAName);
      var ckey = cid || ('__cname__' + cname);
      var askey = asid || ('__asname__' + asname);
      var camp = campMap[ckey];
      if (!camp) {
        camp = { key: ckey, id: cid, name: cname, status: pick(r, iCStatus), adSets: [] };
        campMap[ckey] = camp;
        campaigns.push(camp);
      }
      /* 广告组原先在每个行上线性扫一遍本系列的 adSets：一个系列挂 200 个组、
         5 万行时要比较上千万次。按 "系列键\0组键" 建索引，直接命中。 */
      var akey = ckey + '\u0000' + askey;
      var as = asMap[akey];
      if (!as) {
        as = { key: askey, id: asid, name: asname, ads: [] };
        asMap[akey] = as;
        camp.adSets.push(as);
      }
      as.ads.push({ row: ri, id: aid, name: aname || ('(无广告名称) #' + (ri + 2)), status: pick(r, iAStatus) });
    }
    return { colIdx: colIdx, rowCount: rows.length, campaigns: campaigns };
  }

  /**
   * 判断这份表到底是「目录广告」还是「普通广告」。
   * 依据：目录引用列（Product Set ID / Catalog ID / Template URL）有多少行是真有值的。
   * 目录广告几乎每行都带 Product Set ID（p:xxxx）；普通广告即使残留几行也当普通处理——
   * 只要留下一个有值的目录引用，FB 就会把整条广告建成目录广告，打开系列就看到「目录已开启」。
   * @param {string[]} headers
   * @param {string[][]} rows
   * @returns {{isCatalog: boolean, ratio: number, rows: number, total: number, columns: string[], filled: Object}}
   */
  function detectCatalog(headers, rows) {
    var cls = classifyColumns(headers);
    /* 目录列名在 classifyColumns 里是 trim 过的，而 headers 是原始表头。
       CSV 存出来带尾空格时（'Product Set ID '），indexOf 找不到 → 整张表的目录检测
       退化成 false，auto 清列却没受影响（它按 trim 名匹配）→ 目录引用被清而自检不报。
       这里用同口径的规范化表头找索引。 */
    var norm = [];
    for (var h = 0; h < headers.length; h++) {
      norm.push(String(headers[h] == null ? '' : headers[h]).trim());
    }
    var pairs = [];
    for (var i = 0; i < cls.catalog.length; i++) {
      var ci = norm.indexOf(cls.catalog[i]);
      if (ci >= 0) pairs.push({ name: cls.catalog[i], idx: ci });
    }
    var filled = {};
    var hitRows = 0;
    var list = rows || [];
    for (var r = 0; r < list.length; r++) {
      var hit = false;
      for (var k = 0; k < pairs.length; k++) {
        var v = list[r][pairs[k].idx];
        if (v != null && String(v).trim()) {
          filled[pairs[k].name] = (filled[pairs[k].name] || 0) + 1;
          hit = true;
        }
      }
      if (hit) hitRows++;
    }
    var total = list.length;
    var ratio = total ? hitRows / total : 0;
    return {
      isCatalog: hitRows > 0 && ratio >= 0.2,
      ratio: ratio,
      rows: hitRows,
      total: total,
      columns: cls.catalog,
      filled: filled
    };
  }

  // ============ 6. 清洗 ============
  /**
   * 根据用户勾选生成"列名 → 是否清空"映射。
   * @param {string[]} headers
   * @param {{cleanDefault: boolean, cleanOptional: boolean, keepCatalog?: boolean, catalogMode?: 'auto'|'keep'|'drop'}} opts required 恒为 true
   * @param {string[][]} [rows] catalogMode=auto 时用来判定这份表是不是目录广告
   */
  function buildCleanMap(headers, opts, rows) {
    var cls = classifyColumns(headers);
    var map = {};
    cls.required.forEach(function (c) { map[c] = true; });
    if (opts && opts.cleanDefault) {
      /* 素材本体不跟着「账户级引用」那个开关走。两件事的后果不一样：
         主页 / 像素 / 受众跨户必错（对象不共享），必须清；
         素材 ID 在同一 BM 的各户之间是共享的，清了反而把多素材广告的
         变体组拆散 —— 第 2 组只剩 Additional Body 2 却没了 Additional Video 2 ID。
         要清素材是另一回事，走 cleanMedia，默认关。 */
      cls.defaultClean.forEach(function (c) {
        if (cls.media.indexOf(c) < 0) map[c] = true;
      });
    }
    if (opts && opts.cleanMedia) cls.media.forEach(function (c) { map[c] = true; });
    if (opts && opts.cleanOptional) cls.optional.forEach(function (c) { map[c] = true; });
    /* 目录引用：跨账户必错，且留一个有值就会把广告建成目录广告。
       auto＝只要有一行带目录引用就原样保留；一行都没有才清干净。
       以前这里是 det.isCatalog（要求 ≥ 20% 的行有值）—— 那个比例是「判断整张表
       是不是目录表」的启发式，拿来决定清不清，会把只有一两行目录广告的混合表
       整列清空，源表信息就这么没了。
       没给 rows 时 auto 退化成 drop，宁可清掉也不误建目录广告。 */
    var mode = (opts && opts.catalogMode) || ((opts && opts.keepCatalog) ? 'keep' : 'drop');
    var keep = mode === 'keep';
    if (mode === 'auto') {
      var det = detectCatalog(headers, rows || []);
      keep = det.rows > 0;
    }
    if (!keep) cls.catalog.forEach(function (c) { map[c] = true; });
    return map;
  }

  /** 返回列下标集合 */
  function cleanColumns(headers, cleanMap) {
    var set = {};
    for (var i = 0; i < headers.length; i++) {
      var h = String(headers[i] || '').trim();
      if (cleanMap[h]) set[i] = true;
    }
    return set;
  }

  /** 清空一行中指定列的值 */
  function cleanRow(row, colSet) {
    var r = row.slice();
    for (var ci in colSet) {
      if (Object.prototype.hasOwnProperty.call(colSet, ci)) {
        var i = parseInt(ci, 10);
        if (i >= 0 && i < r.length) r[i] = '';
      }
    }
    return r;
  }

  // ============ 7. 序列化（UTF-8 BOM + 引号转义） ============
  function serialize(headers, rows, delim) {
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
    // BOM：保证 Excel 与 FB 导入都能正确识别 UTF-8
    return '\uFEFF' + lines.join('\r\n');
  }

  // ============ 8. 文件健康检查（识别损坏/混入内容） ============
  /**
   * 检测常见"坏文件"特征，返回问题列表（空数组=基本正常）。
   * 典型坏文件：表头完好但数据行字段数严重不一致（如被其他内容覆盖/拼接）。
   * @param {{headers: string[], rows: string[][]}} parsed
   * @returns {{issues: string[], dominantFields: number}}
   */
  function validate(parsed) {
    var issues = [];
    var h = parsed.headers.length;
    if (h < 5) issues.push('表头只有 ' + h + ' 列，不像 Facebook 广告导出文件');
    var counts = {};
    parsed.rows.forEach(function (r) { var c = r.length; counts[c] = (counts[c] || 0) + 1; });
    var keys = Object.keys(counts).map(Number);
    keys.sort(function (a, b) { return counts[b] - counts[a]; });
    var main = keys[0] || 0;
    if (parsed.rows.length > 0) {
      var odd = parsed.rows.filter(function (r) {
        return Math.abs(r.length - main) > Math.max(2, main * 0.2);
      }).length;
      if (odd / parsed.rows.length > 0.3) {
        issues.push('数据行字段数与表头差异巨大（' + odd + '/' + parsed.rows.length + ' 行异常），文件可能已损坏或被混入其他内容');
      }
      var blank = parsed.rows.filter(function (r) { return r.every(function (c) { return !c.trim(); }); }).length;
      if (parsed.rows.length > 2 && blank / parsed.rows.length > 0.5) {
        issues.push('超过一半的数据行是空行');
      }
    }
    return { issues: issues, dominantFields: main };
  }


  // —— 本分片对外暴露 ——
  E.classifyColumns = classifyColumns;
  E.analyze = analyze;
  E.buildCleanMap = buildCleanMap;
  E.detectCatalog = detectCatalog;
  E.cleanColumns = cleanColumns;
  E.cleanRow = cleanRow;
  E.serialize = serialize;
  E.validate = validate;
  E.REQUIRED_CLEAN = REQUIRED_CLEAN;
  E.KNOWN_DEFAULT = KNOWN_DEFAULT;
  E.OPTIONAL_CLEAN = OPTIONAL_CLEAN;
  E.CATALOG_COLS = CATALOG_COLS;
  E.OBJECT_REFS = OBJECT_REFS;
  E.SHARED_REFS = SHARED_REFS;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
