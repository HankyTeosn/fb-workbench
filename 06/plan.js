/* 06/plan.js — 用「去标识符」的广告表重建投放结构
 *
 * 背景：跨户导入时用户会故意清掉 Ad ID / Campaign ID 这些标识符，
 * 那种表没法走 adcopies（没有可复制的对象），只能按表里的文案、语言位、
 * 定向、预算从零重建：系列 → 广告组 → 创意 → 广告。
 *
 * 本文件只做纯数据变换，不碰 chrome.*，方便用 node 直接单测。
 * 挂到 window.FBImportPlan（popup 用）。
 */
(function (root) {
  'use strict';

  /* 语言名 → 显示用 locale code；请求使用下方的数字 adlocale ID。 */
  var LOCALE = {
    'afrikaans': 'af_ZA', 'albanian': 'sq_AL', 'arabic': 'ar_AR', 'armenian': 'hy_AM',
    'azerbaijani': 'az_AZ', 'basque': 'eu_ES', 'belarusian': 'be_BY', 'bengali': 'bn_IN',
    'bosnian': 'bs_BA', 'bulgarian': 'bg_BG', 'burmese': 'my_MM', 'catalan': 'ca_ES',
    'chinese (simplified)': 'zh_CN', 'chinese (traditional)': 'zh_TW', 'chinese simplified': 'zh_CN',
    'chinese traditional': 'zh_TW', 'chinese (hong kong)': 'zh_HK', 'chinese (taiwan)': 'zh_TW',
    /* FB 导出里写的是「Traditional Chinese (Taiwan)/(Hong Kong)」，不是「Chinese (…)」；
       少这一条整位会被跳过，10 个语言位变 9 个 */
    'traditional chinese (taiwan)': 'zh_TW', 'traditional chinese (hong kong)': 'zh_HK',
    'traditional chinese': 'zh_TW', 'chinese (traditional, taiwan)': 'zh_TW',
    'chinese (traditional, hong kong)': 'zh_HK',
    'croatian': 'hr_HR', 'czech': 'cs_CZ', 'danish': 'da_DK', 'dutch': 'nl_NL',
    'english (us)': 'en_US', 'english (uk)': 'en_GB', 'english (all)': 'en_US', 'english': 'en_US',
    'estonian': 'et_EE', 'filipino': 'tl_PH', 'finnish': 'fi_FI', 'french (canada)': 'fr_CA',
    'french (france)': 'fr_FR', 'french': 'fr_FR', 'georgian': 'ka_GE', 'german': 'de_DE',
    'greek': 'el_GR', 'gujarati': 'gu_IN', 'hebrew': 'he_IL', 'hindi': 'hi_IN',
    'hungarian': 'hu_HU', 'icelandic': 'is_IS', 'indonesian': 'id_ID', 'irish': 'ga_IE',
    'italian': 'it_IT', 'japanese': 'ja_JP', 'kazakh': 'kk_KZ', 'khmer': 'km_KH',
    'korean': 'ko_KR', 'kurdish': 'ku_TR', 'lao': 'lo_LA', 'latvian': 'lv_LV',
    'kurdish (kurmanji)': 'ku_TR', 'kurmanji': 'ku_TR',
    'kurdish (sorani)': 'ckb_IQ', 'sorani': 'ckb_IQ',
    'lithuanian': 'lt_LT', 'macedonian': 'mk_MK', 'malay': 'ms_MY', 'malayalam': 'ml_IN',
    'marathi': 'mr_IN', 'mongolian': 'mn_MN', 'nepali': 'ne_NP', 'norwegian': 'nb_NO',
    'persian': 'fa_IR', 'polish': 'pl_PL', 'portuguese (brazil)': 'pt_BR', 'portuguese': 'pt_PT',
    'punjabi': 'pa_IN', 'romanian': 'ro_RO', 'russian': 'ru_RU', 'serbian': 'sr_RS',
    'sinhala': 'si_LK', 'slovak': 'sk_SK', 'slovenian': 'sl_SI', 'spanish (spain)': 'es_ES',
    'spanish': 'es_LA', 'swahili': 'sw_KE', 'swedish': 'sv_SE', 'tamil': 'ta_IN',
    'telugu': 'te_IN', 'thai': 'th_TH', 'turkish': 'tr_TR', 'ukrainian': 'uk_UA',
    'urdu': 'ur_PK', 'uzbek': 'uz_UZ', 'vietnamese': 'vi_VN', 'welsh': 'cy_GB',
    'zulu': 'zu_ZA', 'frisian': 'fy_NL', 'latin': 'la_VA'
  };

  /* Meta adlocale ID。与本机已使用的广告语言表对齐；不能把 en_US 等字符串
     塞入 customization_spec.locales，也不能使用定向专用的 1001+ 集合 ID。 */
  var LOCALE_ID = {
    ca_ES: 1, cs_CZ: 2, cy_GB: 3, da_DK: 4, de_DE: 5, en_US: 6,
    es_ES: 7, fi_FI: 8, fr_FR: 9, it_IT: 10, ja_JP: 11, ko_KR: 12,
    nb_NO: 13, nl_NL: 14, pl_PL: 15, pt_BR: 16, ru_RU: 17, sv_SE: 18,
    tr_TR: 19, zh_CN: 20, zh_HK: 21, zh_TW: 22, es_LA: 23, en_GB: 24,
    id_ID: 25, tl_PH: 26, vi_VN: 27, ar_AR: 28, he_IL: 29, hu_HU: 30,
    pt_PT: 31, ro_RO: 32, sk_SK: 33, sl_SI: 34, th_TH: 35, af_ZA: 36,
    bg_BG: 37, hr_HR: 38, el_GR: 39, lt_LT: 40, ms_MY: 41, sr_RS: 42,
    fr_CA: 44, bn_IN: 45, hi_IN: 46, pa_IN: 47, ta_IN: 48, te_IN: 49,
    ml_IN: 50, uk_UA: 52, az_AZ: 53, be_BY: 54, bs_BA: 55, et_EE: 58,
    eu_ES: 59, fa_IR: 60, fy_NL: 63, ga_IE: 64, gu_IN: 67, hy_AM: 68,
    is_IS: 69, ka_GE: 72, kk_KZ: 73, km_KH: 74, ku_TR: 76, lv_LV: 78,
    mk_MK: 79, mn_MN: 80, mr_IN: 81, ne_NP: 82, si_LK: 86, sq_AL: 87,
    sw_KE: 88, ur_PK: 90, uz_UZ: 91
  };

  /* 特殊广告类别：金融/信贷/就业/住房/政治/赌博必须如实声明。
     原来内容侧硬编码 ['NONE']，台湾金融户照 NONE 建会被判违规或被拒；
     表里有「Special Ad Categories」列就按列走，没有才回落到 NONE。 */
  var SPECIAL_CATS = {
    'none': 'NONE',
    'employment': 'EMPLOYMENT', '就业': 'EMPLOYMENT',
    'housing': 'HOUSING', '住房': 'HOUSING',
    'credit': 'CREDIT', '信贷': 'CREDIT', '信用': 'CREDIT',
    'issues elections politics': 'ISSUES_ELECTIONS_POLITICS',
    'issues, elections or politics': 'ISSUES_ELECTIONS_POLITICS',
    '社会议题、选举或政治': 'ISSUES_ELECTIONS_POLITICS',
    '社会议题选举或政治': 'ISSUES_ELECTIONS_POLITICS',
    'online gambling and gaming': 'ONLINE_GAMBLING_AND_GAMING',
    '在线赌博和游戏': 'ONLINE_GAMBLING_AND_GAMING',
    'financial products and services': 'FINANCIAL_PRODUCTS_SERVICES',
    'financial products services': 'FINANCIAL_PRODUCTS_SERVICES',
    '金融产品和服务': 'FINANCIAL_PRODUCTS_SERVICES',
    '金融服务': 'FINANCIAL_PRODUCTS_SERVICES',
  };
  function specialCategories(raw) {
    var list = String(raw || '').split(/[,;|、]+/);
    var out = [];
    list.forEach(function (item) {
      var key = String(item || '').trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/^ | $/g, '');
      if (!key) return;
      var hit = SPECIAL_CATS[key] || SPECIAL_CATS[key.replace(/ /g, '')];
      if (hit && out.indexOf(hit) < 0) out.push(hit);
    });
    return out;
  }

  var OBJECTIVE = {
    'outcome sales': 'OUTCOME_SALES',    'outcome traffic': 'OUTCOME_TRAFFIC',
    'outcome leads': 'OUTCOME_LEADS',
    'outcome engagement': 'OUTCOME_ENGAGEMENT',
    'outcome awareness': 'OUTCOME_AWARENESS',
    'outcome app promotion': 'OUTCOME_APP_PROMOTION',
    'conversions': 'OUTCOME_SALES',
    'sales': 'OUTCOME_SALES',
    'traffic': 'OUTCOME_TRAFFIC',
    'link clicks': 'OUTCOME_TRAFFIC',
    'leads': 'OUTCOME_LEADS',
    'lead generation': 'OUTCOME_LEADS',
    'post engagement': 'OUTCOME_ENGAGEMENT',
    'page likes': 'OUTCOME_ENGAGEMENT',
    'messages': 'OUTCOME_ENGAGEMENT',
    'reach': 'OUTCOME_AWARENESS',
    'brand awareness': 'OUTCOME_AWARENESS',
    'video views': 'OUTCOME_ENGAGEMENT',
    'app installs': 'OUTCOME_APP_PROMOTION',
    'product catalog sales': 'OUTCOME_SALES',
    'store visits': 'OUTCOME_AWARENESS'
  };

  var BID_STRATEGY = {
    'bid cap': 'LOWEST_COST_WITH_BID_CAP',
    /* 「Cost per result goal」是 Meta 后台「单次成效费用目标」的英文原文，
       官方导出与手工表都这么写。2026-11-30 用户表（khelo.xlsx）整列写的就是它，
       因为没认出来 → 系列不发 bid_strategy → Meta 默认按 BID_CAP 建 →
       广告组不带 bid_amount 被拒 100/1815857「缺少竞价金额：必须在 bid_amount
       字段中提供竞价上限或目标费用」，整个系列一条组都建不出来。真机对照见
       .tmp/20261130-khelo/ 下的 A~E 五组请求。 */
    'cost per result goal': 'COST_CAP',
    'cost per result': 'COST_CAP',
    'target cost per result': 'COST_CAP',
    '单次成效费用目标': 'COST_CAP',
    '单次成效费用': 'COST_CAP',
    '每次成效费用目标': 'COST_CAP',
    'cost cap': 'COST_CAP',
    'lowest cost': 'LOWEST_COST_WITHOUT_CAP',
    'minimum roas': 'LOWEST_COST_WITH_MIN_ROAS',
    'min roas': 'LOWEST_COST_WITH_MIN_ROAS',
    'target roas': 'LOWEST_COST_WITH_MIN_ROAS',
    'target cost': 'COST_CAP',
    /* ROAS 目标在后台叫「广告花费回报 (ROAS) 目标」，导出里几种写法都见过 */
    'roas goal': 'LOWEST_COST_WITH_MIN_ROAS',
    'minimum roas goal': 'LOWEST_COST_WITH_MIN_ROAS',
    '广告花费回报目标': 'LOWEST_COST_WITH_MIN_ROAS',
    /* 「最高成交量 / 最高价值」是 FB 官方导出里对「不设上限」的说法。
       认不出来就等于空策略——行为上碰巧一样（不设上限），但会丢掉 bidStrategyOrigin，
       面板上看不出「表里写的是最高成交量」，用户以为自己填了策略却没生效。 */
    'highest volume': 'LOWEST_COST_WITHOUT_CAP',
    'highest volume or value': 'LOWEST_COST_WITHOUT_CAP',
    'highest value': 'LOWEST_COST_WITHOUT_CAP',
    'maximum volume': 'LOWEST_COST_WITHOUT_CAP',
    '最高成交量': 'LOWEST_COST_WITHOUT_CAP',
    '最高价值': 'LOWEST_COST_WITHOUT_CAP',
    /* 已经是 Meta 枚举值的表（官方导出、或我们自己导出的回环）原样认 */
    'lowest_cost_with_bid_cap': 'LOWEST_COST_WITH_BID_CAP',
    'lowest_cost_without_cap': 'LOWEST_COST_WITHOUT_CAP',
    'lowest_cost_with_min_roas': 'LOWEST_COST_WITH_MIN_ROAS',
    'cost_cap': 'COST_CAP'
  };

  /* 广告主公示的区域类别：Meta 按类别分键（universal_* / taiwan_finserv_* 等）。
     表里写了就照它发，没写就走 universal_* 老路径。 */
  var REGION_CATEGORIES = {
    'australia universal': 'AUSTRALIA_UNIVERSAL', 'australia finserv': 'AUSTRALIA_FINSERV',
    'brazil regulation': 'BRAZIL_REGULATION',
    'india finserv': 'INDIA_FINSERV',
    'malaysia universal': 'MALAYSIA_UNIVERSAL',
    'singapore universal': 'SINGAPORE_UNIVERSAL',
    'taiwan finserv': 'TAIWAN_FINSERV', 'taiwan universal': 'TAIWAN_UNIVERSAL',
    'thailand universal': 'THAILAND_UNIVERSAL',
    'us securities licensing': 'US_SECURITIES_LICENSING',
    '澳大利亚通用': 'AUSTRALIA_UNIVERSAL', '澳大利亚金融服务': 'AUSTRALIA_FINSERV',
    '巴西监管': 'BRAZIL_REGULATION', '印度金融服务': 'INDIA_FINSERV',
    '马来西亚通用': 'MALAYSIA_UNIVERSAL', '新加坡通用': 'SINGAPORE_UNIVERSAL',
    '台湾金融服务': 'TAIWAN_FINSERV', '台湾通用': 'TAIWAN_UNIVERSAL',
    '泰国通用': 'THAILAND_UNIVERSAL', '美国证券牌照': 'US_SECURITIES_LICENSING'
  };
  function regionalCategories(raw) {
    var out = [];
    String(raw || '').split(/[,;|、]+/).forEach(function (item) {
      var key = String(item || '').trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/^ | $/g, '');
      if (!key) return;
      var hit = REGION_CATEGORIES[key] || key.toUpperCase().replace(/ /g, '_');
      if (hit && out.indexOf(hit) < 0) out.push(hit);
    });
    return out;
  }

  /* 键一律小写：pick() 会把输入压成小写再查 */
  var CTA = {
    'download': 'DOWNLOAD', 'shop_now': 'SHOP_NOW', 'learn_more': 'LEARN_MORE',
    'sign_up': 'SIGN_UP', 'contact_us': 'CONTACT_US', 'subscribe': 'SUBSCRIBE',
    'buy_now': 'SHOP_NOW', 'play_game': 'PLAY_GAME', 'get_offer': 'GET_OFFER',
    'book_travel': 'BOOK_TRAVEL', 'apply_now': 'APPLY_NOW', 'watch_more': 'WATCH_MORE',
    'message_page': 'MESSAGE_PAGE', 'whatsapp_message': 'WHATSAPP_MESSAGE',
    'install_mobile_app': 'INSTALL_MOBILE_APP', 'use_app': 'USE_APP',
    'send_message': 'MESSAGE_PAGE', 'order_now': 'SHOP_NOW', 'get_quote': 'GET_QUOTE',
    /* 这几个是 Meta 自己的枚举值，中文导出里也可能原样出现 */
    'see_details': 'SEE_DETAILS', 'learn_more_about_offer': 'LEARN_MORE',
    'get_directions': 'GET_DIRECTIONS', 'call_now': 'CALL_NOW',
    'donate_now': 'DONATE_NOW', 'request_a_quote': 'GET_QUOTE',
    'book_now': 'BOOK_TRAVEL', 'open_link': 'LEARN_MORE'
  };

  /* 表里的状态列（Campaign Status / Ad Set Run Status / Ad Status）。
     官方导出的值就是 PAUSED / ACTIVE，也见过 ARCHIVED 和中文「投放中 / 已暂停」。
     认不出就回落到调用方给的缺省值，并且**不要静默**：调用方会把原值拿去报警。
     这里只负责把认得出的翻成 Meta 的两个值。 */
  function adStatusOf(v, dflt) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return dflt;
    if (/^(active|on|run|running|enable|enabled|投放中|启用|开启|开)$/i.test(s)) return 'ACTIVE';
    if (/^(paused|off|stop|stopped|disable|disabled|已暂停|暂停|关闭|关)$/i.test(s)) return 'PAUSED';
    return dflt;
  }

  function pick(obj, k) {
    var key = String(k == null ? '' : k).trim().toLowerCase();
    /* FB 官方导出把枚举值写成 OUTCOME_TRAFFIC / LINK_CLICKS 这种下划线形，
       而我们的映射表按人话（"outcome traffic"）建键。两种写法都得认，
       否则自己导出的表导回来反而认不出投放目标。 */
    return obj[key]
      || obj[key.replace(/_/g, ' ')]
      || obj[key.replace(/\s+/g, '_')]
      || '';
  }

  /* 表里的 ID 带类型前缀：v:123 视频、o:123 主页、tp:123 像素、x:123 IG */
  function stripId(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    var m = /^[a-z]{1,3}:(\d{5,})$/i.exec(s);
    if (m) return m[1];
    return /^\d{5,}$/.test(s) ? s : '';
  }

  /* FB 官方导出的 Image Hash 带账户前缀：「<账户ID>:<32 位 hash>」。
     原样发出去 Meta 认不出这串（创意报 code 100），而截掉整段又会把 hash 也丢掉，
     所以只认「冒号 + 32 位十六进制」，其余情况原样返回。 */
  function hashOf(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    var m = /^(?:\d+:)?([0-9a-f]{32})$/i.exec(s);
    return m ? m[1].toLowerCase() : s;
  }

  /* `Image Hash` 那一列在导出表里是 `<源账户ID>:<32位hash>` 的形式。
     前缀就是这枚素材最初上传到的那个广告户——2.7.13 用它当「去哪儿把图捞回来」的线索：
     目标户里没有这张图时，去源户的 adimages 里查一次，拿到 CDN 地址再下载上传。 */
  function imageOwnerOf(v) {
    var m = /^(\d{5,}):[0-9a-f]{32}$/i.exec(String(v == null ? '' : v).trim());
    return m ? m[1] : '';
  }

  /* 帖子 ID 不是纯数字：FB 的 object_story_id 形如「主页ID_帖ID」，
     拿 stripId 会把整条判成非法，帖子广告就永远建不出来。 */
  function postRef(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    s = s.replace(/^[a-z]{1,3}:\s*/i, '');
    return /^\d{5,}(?:_\d{5,})?$/.test(s) ? s : '';
  }

  /* 帖子归属：Permalink 的 /<ownerId>/videos/<id> 或 /<ownerId>/posts/<id>
     才表示帖子真正挂在谁名下；Link Object ID 可能是另一个主页，不能优先拿它补。 */
  function permalinkOwner(url) {
    try {
      var u = new URL(String(url == null ? '' : url).trim());
      if (!/^https?:$/.test(u.protocol) || !/(^|\.)facebook\.com$/i.test(u.hostname)) return '';
      var m = /^\/(\d{5,})\/(?:videos|posts)\/[^/]+\/?$/.exec(u.pathname);
      return m ? m[1] : '';
    } catch (_) {
      return '';
    }
  }

  /* Permalink 里的视频 ID：https://www.facebook.com/<主页号>/videos/<视频号>。
     为什么需要它（2026-11-26 实测，30/30 一致）：
     这批导出的表里 Video ID 那一列写成 v:29561700333424674 这种，拿它去 Graph
     问 30 个全部 code 100 · subcode 33（对象不存在或没有权限）；
     而同一行 Permalink 尾巴上那个视频号 30 个全部能读到。也就是导出器把
     「视频 ID」和「帖子/视频对象的 ID」搞混了，写进去的那一串不是视频号。
     用 Permalink 的号在目标户真建创意实测 200 建成（video_data 带 video_id +
     image_hash 即可），所以这里把它当第二来源，主来源问不通时顶上。
     只认 /videos/<数字>：/posts/ 那些是帖子不是视频，别混用。 */
  function permalinkVideoId(url) {
    try {
      var u = new URL(String(url == null ? '' : url).trim());
      if (!/^https?:$/.test(u.protocol) || !/(^|\.)facebook\.com$/i.test(u.hostname)) return '';
      var m = /^\/[^/]+\/videos\/(\d{5,})\/?$/.exec(u.pathname);
      return m ? m[1] : '';
    } catch (_) {
      return '';
    }
  }

  /* 像素列在 FB 导出里有好几个可能的名字，值可能是 tp:123、N/A，也可能是一串逗号。
     老写法是「取第一个非空的格子再 stripId」——遇到 N/A 就被非空挡住，
     遇到多像素串整条被判非法，最后整组没像素，Meta 直接拒建。
     这里改成「跳过占位值、逐个切分、取第一个真正能用的 ID」。 */
  function pixelOf(row, idx, override, warnings, rn) {
    var ov = String(override == null ? '' : override).trim();
    if (ov) {
      var ovId = stripId(ov);
      if (ovId) return ovId;
      if (warnings) warnings.push('第 ' + (rn + 1) + ' 行：面板填的像素「' + ov + '」不是数字 ID，已忽略，改按表里的列读');
    }
    var cols = ['Optimized Conversion Tracking Pixels', 'Conversion Tracking Pixels', 'Pixel ID', 'Pixel IDs'];
    for (var i = 0; i < cols.length; i++) {
      var raw = String(cell(row, idx, cols[i]) || '').trim();
      if (!raw || /^(n\/?a|none|null|-|—)$/i.test(raw)) continue;
      var parts = raw.split(/[,;、\s]+/);
      for (var k = 0; k < parts.length; k++) {
        var id = stripId(parts[k]);
        if (id) return id;
      }
    }
    return '';
  }

  function num(v) {
    var s = String(v == null ? '' : v).replace(/[^0-9.\-]/g, '');
    var n = parseFloat(s);
    return isFinite(n) ? n : 0;
  }

  /* 金额统一按「分」传 Graph：888 → 88800 */
  function cents(v) {
    var n = num(v);
    return n > 0 ? Math.round(n * 100) : 0;
  }

  /* roas_average_floor 是「倍数 × 10000」的整数（2.0 → 20000），不是分。
     Meta 认的范围是 100~10000000（0.01~1000 倍）。
     表里人一般写倍数（2 或 2.5），也有人直接贴接口里的原始整数（20000）。
     用 1000 做分界：倍数上限就是 1000，所以 ≤1000 一律按倍数换算，>1000 才是贴的原始值。
     （早先按 100 分界会把「100 倍」误读成 0.01 倍——一个人不可能想投 0.01 倍却写成 100） */
  function roasFloor(v) {
    var n = num(v);
    if (!(n > 0)) return 0;
    var raw = n > 1000 ? Math.round(n) : Math.round(n * 10000);
    return Math.max(100, Math.min(10000000, raw));
  }

  /* Ads Manager 导出里「价值优化」写作 VALUE_OPTIMIZATION，Graph 的 optimization_goal
     只认 VALUE——原样发会被判 Invalid parameter (code 100)。其它写法顺手归一。 */
  var OPT_GOAL_ALIAS = {
    VALUE_OPTIMIZATION: 'VALUE',
    VALUEOPTIMIZATION: 'VALUE',
    '价值优化': 'VALUE',
    VALUE: 'VALUE',
    CONVERSION_OPTIMIZATION: 'OFFSITE_CONVERSIONS',
    OFFSITE_CONVERSION: 'OFFSITE_CONVERSIONS',
    '转化量最大化': 'OFFSITE_CONVERSIONS',
    '转化优化': 'OFFSITE_CONVERSIONS',
    LINK_CLICK: 'LINK_CLICKS',
    POST_ENGAGEMENT: 'POST_ENGAGEMENT',
    PAGE_ENGAGEMENT: 'POST_ENGAGEMENT'
  };

  function optimizationGoalOf(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return 'OFFSITE_CONVERSIONS';
    var key = s.toUpperCase().replace(/[\s\-]+/g, '_');
    if (OPT_GOAL_ALIAS[key]) return OPT_GOAL_ALIAS[key];
    if (OPT_GOAL_ALIAS[s]) return OPT_GOAL_ALIAS[s];
    return key;
  }

  /* 计费事件同理：表里写成「展示」/「impressions」都归一到大写下划线 */
  var BILLING_ALIAS = { '展示': 'IMPRESSIONS', '曝光': 'IMPRESSIONS', '点击': 'LINK_CLICKS', '转化': 'OFFSITE_CONVERSIONS' };
  function billingEventOf(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return 'IMPRESSIONS';
    var key = s.toUpperCase().replace(/[\s\-]+/g, '_');
    return BILLING_ALIAS[s] || BILLING_ALIAS[key] || key;
  }

  /* 归因设置：01 的「高级」把 Attribution Spec 写成 JSON 字符串，06 原来完全不读，
     重建出来的广告组一律退回默认归因。这里解析成 Graph 要的数组。 */
  function attributionSpecOf(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    try {
      var v = JSON.parse(s);
      if (!Array.isArray(v) || !v.length) return null;
      var out = [];
      v.forEach(function (it) {
        if (!it || !it.event_type) return;
        var days = Number(it.window_days);
        if (!isFinite(days) || days <= 0) return;
        out.push({ event_type: String(it.event_type).toUpperCase(), window_days: Math.round(days) });
      });
      return out.length ? out : null;
    } catch (e) { return null; }
  }

  /* 性别：FB 只认 1 男 2 女，空数组＝不限（默认）。 */
  function gendersOf(raw) {
    var s = String(raw || '').trim().toLowerCase();
    if (!s || /^(all|不限|全部|everyone)$/.test(s)) return [];
    var out = [];
    if (/(^|[,;|\s])(male|men|man|男)([,;|\s]|$)/.test(s) || /^男/.test(s)) out.push(1);
    if (/(^|[,;|\s])(female|women|woman|女)([,;|\s]|$)/.test(s) || /^女/.test(s)) out.push(2);
    if (/(^|[,;|\s])(undisclosed|未指定)([,;|\s]|$)/.test(s)) out.push(3);
    return out;
  }

  /* 自定义受众：表里一般是 123456789 或「123,456」，也可能是名称。
     只收能当 ID 的，名称留给 popup 提示用户手查。 */
  function idList(raw) {
    var out = [];
    String(raw || '').split(/[,;\s]+/).forEach(function (t) {
      var m = /^(?:ca:|audience:)?(\d{6,})$/.exec(String(t || '').trim());
      if (m && out.indexOf(m[1]) < 0) out.push(m[1]);
    });
    return out;
  }

  var PLATFORM_ALIAS = {
    'facebook': 'facebook', 'fb': 'facebook',
    'instagram': 'instagram', 'ig': 'instagram',
    'audience network': 'audience_network', 'audience_network': 'audience_network', 'an': 'audience_network',
    'messenger': 'messenger', 'msg': 'messenger',
    'threads': 'threads'
  };
  /* 版位列：真实导出里有 Publisher Platforms（渠道）、Facebook / Instagram Positions（位次）、
     Device Platforms（设备）。分开读，别混成一个数组。 */
  function platformsOf(row, idx) {
    var list = [];
    String(cell(row, idx, 'Publisher Platforms') || cell(row, idx, 'Placements') || cell(row, idx, 'Platforms') || '')
      .split(/[,;|]+/).forEach(function (t) {
        var k = String(t || '').trim().toLowerCase();
        var hit = PLATFORM_ALIAS[k];
        if (hit && list.indexOf(hit) < 0) list.push(hit);
      });
    return list;
  }
  function positionsOf(raw) {
    var out = [];
    String(raw || '').split(/[,;|]+/).forEach(function (t) {
      var k = String(t || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (!k || /^(all|全部|自动)$/.test(k)) return;
      if (out.indexOf(k) < 0) out.push(k);
    });
    return out;
  }
  function devicesOf(raw) {
    var out = [];
    String(raw || '').split(/[,;|]+/).forEach(function (t) {
      var k = String(t || '').trim().toLowerCase();
      if (/^(mobile|移动|手机)$/.test(k)) k = 'mobile';
      else if (/^(desktop|电脑|桌面)$/.test(k)) k = 'desktop';
      else if (/^(connected_tv|ctv|电视)$/.test(k)) k = 'connected_tv';
      else return;
      if (out.indexOf(k) < 0) out.push(k);
    });
    return out;
  }

  /* 表里的时间：'11/04/2026 4:15:46 pm'、'2026-11-04 16:15'、Unix 毫秒。
     返回 ISO8601；认不出返回空串（宁可不设排期，也不要传垃圾让 Meta 拒建）。 */
  /* Advantage Audience（赋能型受众）列：官方导出里是 1 / 0。
     表里没这一列就返回 null，发送端按 0 兜（保持老行为，不影响老表）。 */
  function advAudienceOf(raw) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!s) return null;
    if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return 1;
    if (s === '0' || s === 'false' || s === 'no' || s === 'off') return 0;
    return null;
  }

  /* Location Types：Home / Recently visited / Frequently visited / Travelled in。
     导出表写的是 frequently_in, home, recent 这种小写逗号串。

     认不出的值**不发**（发一个 Meta 不认的枚举会整组建不出来），
     但也不能悄悄丢掉 —— 用户写了「家+最近到访」，只投了「家」，
     钱花在没有排除的位置上，界面上还是一片绿。
     所以解析结果把 `dropped` 一并带出来，由调用方报成那一行的提示。 */
  function locationTypesParse(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return { ok: [], dropped: [] };
    /* 白名单**只有三个**，前两个有官方文档，第三个有真表。
       Meta 官方原文（basic-targeting 的 location_types 一栏）：
       "The array ['home', 'recent'] is the only option available.
        If no location_types array is provided, it will default to ['home', 'recent']."
       也就是官方只认这两个，而且不给就默认两个都要 —— 所以表里没写这一列，
       什么都不发才是对的（发了反而可能少投）。
       `frequently_in` 不在文档里，但用户四份官方导出表全写着
       `frequently_in, home, recent`，且那些广告组都真建出来了，所以留着。
       以前这里还挂着 `recently_visited` / `travel_in` / `travel_out` /
       `residence` / `local` 五个按后台界面文案猜的值 —— 2026-11-26 对着文档查证，
       官方明确说只有两个，那五个发过去 Meta 不认。删掉之后它们会落进
       「没认出来的值」被报出来，比静默发一个非法枚举好。 */
    var ok = ['home', 'recent', 'frequently_in'];
    function norm(x) { return String(x).trim().toLowerCase().replace(/[\s\-]+/g, '_'); }
    var out = [];
    /* 先按逗号/分号/顿号/换行切段，**整段**归一化后命中就收。
       为什么不能一上来就按空白切：'Recently Visited' 这种值本身带空格，
       先按空白切会把它拆成 'recently' + 'visited'，两个都不在白名单，整段丢掉。
       真表里现在写的是下划线形式（frequently_in），但别的导出器/别的语言会写
       人类可读形式，丢掉等于悄悄少投一类位置。 */
    var dropped = [];
    /* 全角逗号也要认：中文输入法下 `home，recent` 很常见，不认就整段丢掉。 */
    s.split(/[,;、；，\n]+/).forEach(function (seg) {
      var showed = String(seg || '').trim();
      if (!showed) return;
      var whole = norm(seg);
      if (ok.indexOf(whole) >= 0) { if (out.indexOf(whole) < 0) out.push(whole); return; }
      /* 整段不认识时才退回按空白切：'home recent' 这种整段是个拼接串、没有分隔符，
         只能靠这一步还原。 */
      var got = false;
      seg.split(/\s+/).forEach(function (w) {
        var v = norm(w);
        if (v && ok.indexOf(v) >= 0) {
          got = true;
          if (out.indexOf(v) < 0) out.push(v);
        }
      });
      /* 整段拆开以后一个都不认识 —— 这一段整个丢了，记下来 */
      if (!got && dropped.indexOf(showed) < 0) dropped.push(showed);
    });
    return { ok: out, dropped: dropped };
  }

  /* 老调用点还在用这个名字，只取值不要 dropped。 */
  function locationTypesOf(raw) {
    return locationTypesParse(raw).ok;
  }

  /* Individual Setting：`age: On, gender: On` —— 单独控制某一项要不要扩量。
     只认 age / gender 两个键，别的键 Meta 不认。 */
  function individualSettingOf(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    var out = {};
    s.split(/[,;、]/).forEach(function (part) {
      var m = /^\s*([a-z_]+)\s*[:：]\s*(\S+)\s*$/i.exec(part);
      if (!m) return;
      var k = m[1].toLowerCase();
      if (k !== 'age' && k !== 'gender') return;
      var v = m[2].toLowerCase();
      if (v === 'on' || v === '1' || v === 'true' || v === 'yes') out[k] = 1;
      else if (v === 'off' || v === '0' || v === 'false' || v === 'no') out[k] = 0;
    });
    return Object.keys(out).length ? out : null;
  }

  /* 排期这一列有三种「不对」，行为必须分开（2026-11-27 用户定口径）：
       empty      —— 没填。就是不排期，正常，什么都不说。
       impossible —— 日期本身不存在（02/30、13/45、2026-02-30）。这是填错了，
                     以前 `new Date(2026, 1, 30)` 会自动进位成 3 月 2 日，
                     然后一声不响地按 3 月 2 日建出去——错的排期比不排期更贵，
                     所以要卡住不建。
       garbage    —— 一眼不是时间（`bad-timeZ`、`明天上午`）。当没填处理，
                     但要报出来：静默丢掉等于用户以为自己排了期。
     只有 ok 才拿去换算。 */
  function timeStateOf(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return 'empty';
    if (/^\d{10}$/.test(s) || /^\d{13}$/.test(s)) return 'ok';
    var m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?$/i.exec(s);
    if (m) {
      var mo = Number(m[1]), da = Number(m[2]), yr = Number(m[3]);
      var hh0 = Number(m[4] || 0);
      if (m[7] && /pm/i.test(m[7]) && hh0 < 12) hh0 += 12;
      if (m[7] && /am/i.test(m[7]) && hh0 === 12) hh0 = 0;
      /* 逐项核对，别用 Date 回读——Date 会把 2 月 30 日变成 3 月 2 日，
         回读出来当然"合法"，错就错在这里。 */
      if (mo < 1 || mo > 12) return 'impossible';
      if (da < 1 || da > 31) return 'impossible';
      if (yr < 1970 || yr > 2200) return 'impossible';
      var dim = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
      if (da > dim) return 'impossible';
      if (hh0 > 23) return 'impossible';
      if (Number(m[5] || 0) > 59) return 'impossible';
      if (Number(m[6] || 0) > 59) return 'impossible';
      return 'ok';
    }
    /* 表里自己标了偏移或 Z 的 ISO：交给 Date 判，认不出才算 garbage */
    if (/[+-]\d{2}:?\d{2}$/.test(s) || /Z$/i.test(s)) {
      return isNaN(Date.parse(s)) ? 'garbage' : 'ok';
    }
    return isNaN(Date.parse(s)) ? 'garbage' : 'ok';
  }

  function isoTime(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d{10}$/.test(s)) return new Date(Number(s) * 1000).toISOString();
    if (/^\d{13}$/.test(s)) return new Date(Number(s)).toISOString();
    var m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?$/i.exec(s);
    if (m) {
      /* 日期不存在就别进位。timeStateOf 已经判过，这里再挡一道：
         万一有人直接调 isoTime，也不许把 02/30 变成 03/02。 */
      if (timeStateOf(s) !== 'ok') return '';
      var hh = Number(m[4] || 0);
      if (m[7] && /pm/i.test(m[7]) && hh < 12) hh += 12;
      if (m[7] && /am/i.test(m[7]) && hh === 12) hh = 0;
      var dt = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), hh, Number(m[5] || 0), Number(m[6] || 0));
      return isNaN(dt.getTime()) ? '' : dt.toISOString();
    }
    var t = Date.parse(s);
    return isNaN(t) ? '' : new Date(t).toISOString();
  }

  /* 中文界面的 FB 导出表，列名是「广告 ID（Ad ID）」「广告名称」「广告系列名称」这种。
     headerIndex 原来只按原始列名建索引，于是 plan 里所有 cell(row, idx, 'Ad Name')
     全是空——popup 的 extractFromTable 认得中文，能数出「1 条广告」，
     但 buildPlan 交回 stats.ads=0，一条都建不出来（2026-11-27 测试抓到）。
     这里给一层中文别名：**只在英文键缺失时补**，英文表一个字符都不受影响。
     别名一律写成归一后的形式（去掉括号里的英文、去掉空白、小写）。 */
  var CN_ALIAS = [
    ['Campaign Name', ['广告系列名称', '系列名称', '广告系列名']],
    ['Campaign ID', ['广告系列id', '系列id', '广告系列编号']],
    ['Ad Set Name', ['广告组名称', '组名称', '广告组名']],
    ['Ad Set ID', ['广告组id', '组id', '广告组编号']],
    ['Ad Name', ['广告名称', '广告名', '广告标题']],
    ['Ad ID', ['广告id', '广告编号', '广告号']],
    ['Account ID', ['广告账户id', '账户id', '广告账户编号']],
    ['Campaign Status', ['广告系列投放状态', '系列投放状态']],
    ['Ad Set Run Status', ['广告组投放状态', '组投放状态']],
    ['Ad Status', ['广告投放状态', '投放状态']],
    ['Title', ['标题']],
    ['Body', ['正文', '文案']],
    ['Link', ['链接', '目标网址', '网址']],
    ['Display Link', ['显示链接']],
    ['Video ID', ['视频id', '视频编号']],
    ['Image Hash', ['图片hash', '图像哈希', '图片哈希']],
    ['Age Min', ['年龄下限', '最小年龄']],
    ['Age Max', ['年龄上限', '最大年龄']],
    ['Daily Budget', ['每日预算', '组预算']],
  ];

  function headerIndex(headers) {
    var idx = {};
    (headers || []).forEach(function (h, i) {
      var k = String(h == null ? '' : h).trim().toLowerCase();
      if (k && idx[k] == null) idx[k] = i;
    });
    /* 再走一遍中文别名（见上面 CN_ALIAS 的说明）。只在英文键缺失时补。 */
    (headers || []).forEach(function (h, i) {
      var raw = String(h == null ? '' : h).trim();
      if (!raw) return;
      var cn = raw.replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, '').trim().toLowerCase();
      if (!cn) return;
      CN_ALIAS.forEach(function (pair) {
        if (pair[1].indexOf(cn) < 0) return;
        var key = String(pair[0]).toLowerCase();
        if (idx[key] == null) idx[key] = i;
      });
    });
    return idx;
  }

  function cell(row, idx, name) {
    var i = idx[String(name).toLowerCase()];
    if (i == null) return '';
    var v = row[i];
    return v == null ? '' : String(v).trim();
  }

  /* 一条表行 = 一条广告，带 10 个语言位（Default + Additional 1..9） */
  function languagesOf(row, idx, warnings, adName) {
    var out = [];
    var slots = ['Default Language'];
    for (var i = 1; i <= 9; i++) slots.push('Additional Language ' + i);
    slots.forEach(function (slot, n) {
      var name = cell(row, idx, slot);
      if (!name) return;
      var title = cell(row, idx, n === 0 ? 'Title' : 'Additional Title ' + n);
      var body = cell(row, idx, n === 0 ? 'Body' : 'Additional Body ' + n);
      var link = cell(row, idx, n === 0 ? 'Link' : 'Additional Link ' + n);
      var disp = cell(row, idx, n === 0 ? 'Display Link' : 'Additional Display Link ' + n);
      var desc = cell(row, idx, n === 0 ? 'Link Description' : 'Additional Link Description ' + n);
      var video = stripId(cell(row, idx, n === 0 ? 'Video ID' : 'Additional Video ' + n + ' ID'));
      var thumbnail = cell(row, idx, n === 0 ? 'Video Thumbnail URL' : 'Additional Video ' + n + ' Thumbnail URL');
      /* 图片广告没有视频 ID，素材靠 image hash；漏读这一列会建出没图片的空创意。
         FB 导出的这一列带账户前缀（<账户ID>:<hash>），要剥掉，否则创意被拒。 */
      var imageHash = hashOf(cell(row, idx, n === 0 ? 'Image Hash' : 'Additional Image ' + n + ' Hash')
        || cell(row, idx, 'Additional Image Hash ' + n)   /* 老导出器写过的顺序，兼容一下 */
        || cell(row, idx, 'Image Hash'));
      var locale = pick(LOCALE, name);
      var localeId = LOCALE_ID[locale] || (name.trim().toLowerCase() === 'esperanto' ? 57 : 0);
      if (!localeId) {
        /* 同一个语种说一遍就够——56 条广告都说一遍，面板会被刷屏 */
        var langKey = '语言「' + name + '」';
        var already = warnings.some(function (w) { return w.indexOf(langKey) >= 0; });
        if (!already) {
          warnings.push(langKey + '在 FB 广告语言里没有对应的 adlocale（Meta 不收这个语种，不是拼错），' +
            '相关广告的这一位会被跳过——10 个语言位会变成 9 个。要保留这一位，把表里这一列换成 Meta 支持的语种。');
        }
        return;
      }
      out.push({
        name: name, locale: locale, localeId: localeId, title: title, body: body,
        link: link || cell(row, idx, 'Link'),
        displayLink: disp, description: desc, videoId: video, thumbnailUrl: thumbnail,
        imageHash: imageHash
      });
    });
    /* 目录广告、帖子广告、单语言普通广告都没有语言列。
       没有语言位不等于建不出创意——补一个「不带语言」的位，localeId 留 0，
       上层看到只有 1 位就走单语言创意，不会去碰多语言的那套 asset_feed_spec。 */
    if (!out.length) {
      out.push({
        name: '', locale: '', localeId: 0,
        title: cell(row, idx, 'Title'),
        body: cell(row, idx, 'Body'),
        link: cell(row, idx, 'Link') || cell(row, idx, 'Destination URL'),
        displayLink: cell(row, idx, 'Display Link'),
        description: cell(row, idx, 'Link Description'),
        videoId: stripId(cell(row, idx, 'Video ID')),
        thumbnailUrl: cell(row, idx, 'Video Thumbnail URL'),
        imageHash: hashOf(cell(row, idx, 'Image Hash')),
        implicit: true
      });
    }
    return out;
  }

  /**
   * 把一张（去标识符的）广告表解析成可重建的结构。
   * @param {{headers: string[], rows: string[][]}} sheet
   * @param {{pageId?: string, pixelId?: string}} overrides
   */
  function buildPlan(sheet, overrides) {
    var ov = overrides || {};
    var idx = headerIndex(sheet.headers);
    var warnings = [];
    var campaigns = [];
    var byCampaign = Object.create(null);
    var rows = sheet.rows || [];
    var usedRows = 0;
    var warned = Object.create(null);
    /* 帖子归属要按整表汇总，不能边读边喊：一张表里可能同时挂着好几个主页的帖子，
       只在第一行喊一句「挂在 A 名下」，用户照着把面板改成 A，
       结果另一半帖子还是挂在 B/C 上，照样失败——这跟原来完全不提示没多大区别。
       postMismatch 只记实际走帖子分支且归属不同的行；
       比较有效的行级 pageId：面板填写时覆盖整表，留空才使用本行 Link Object ID。 */
    var postMismatch = Object.create(null);
    /* 整表级别的提醒只说一遍：表里 56 行都说「没有国家」会淹掉真正的问题 */
    function warnOnce(key, msg) {
      if (warned[key]) return;
      warned[key] = 1;
      warnings.push(msg);
    }
    /* 01 导出时会多写一列 FB Path Key（清 ID 之前算好的层级路径），
       有它就按路径认「这行原本属于哪个系列、哪个组」，同名的两个系列不会被合并；
       没有这一列的老表退回按名字分组，行为跟以前一样。 */
    function pathOf(row) {
      var raw = String(cell(row, idx, 'FB Path Key') || '').trim();
      if (!raw) return null;
      var p = raw.split('/');
      /* 路径键也带自己的前缀：路径首段理论上可以是一串长得像 ID 键的东西
         （比如导出器哪天把 `\u0003id:12345` 写进路径），不加前缀就会和 ID 键撞上、
         把两个系列合成一个。`\u0005` 只由这里插入，正常数据里不会出现。 */
      return {
        camp: '\u0005p:' + (p[0] || ''),
        set: '\u0005p:' + (p[0] || '') + '\u0001' + (p[1] || ''),
      };
    }

    /* 分组依据的覆盖率：先数一遍，再决定按 ID 还是按名字分组。
       半覆盖时不能按 ID 分组——同一个系列里一半行有 Campaign ID、一半没有，
       会变成两个系列（Meta 那边就是两条同名系列，用户以为自己建了一份）。
       所以只有整表都有 ID 才切到按 ID；部分有就只提醒一句，让人去补齐。 */
    var seen = { rows: 0, campId: 0, setId: 0, pk: 0 };
    rows.forEach(function (row) {
      if (!row || !row.length) return;
      if (!cell(row, idx, 'Campaign Name') && !cell(row, idx, 'Ad Name')) return;
      seen.rows++;
      if (stripId(cell(row, idx, 'Campaign ID'))) seen.campId++;
      if (stripId(cell(row, idx, 'Ad Set ID'))) seen.setId++;
      if (pathOf(row)) seen.pk++;
    });
    var groupByCampId = seen.rows > 0 && seen.campId === seen.rows;
    var groupBySetId = seen.rows > 0 && seen.setId === seen.rows;
    /* FB Path Key 也一样，得整表都有才敢用。一半行走路径、一半行按名字，
       同一个系列就会被切成两条（Meta 那边看起来就是两条同名系列）。
       混合表统一退回 ID／名字，口径一致，只提醒一句让人重导。 */
    var pathKeyFull = seen.rows > 0 && seen.pk === seen.rows;
    if (seen.pk > 0 && !pathKeyFull) {
      warnOnce('pathkey', '这张表只有 ' + seen.pk + '/' + seen.rows + ' 行带 FB Path Key：'
        + '一半按层级路径、一半按' + (groupByCampId ? ' Campaign ID ' : '名字') + '分组的话，同一个系列会被拆成两条。'
        + '这一轮统一按' + (groupByCampId ? ' Campaign ID ' : '名字') + '分组；用导出器重导一次会把这一列补齐。');
    }
    if (seen.rows && seen.setId && seen.setId < seen.rows) {
      warnOnce('setid', '表里只有 ' + seen.setId + '/' + seen.rows + ' 行带 Ad Set ID，'
        + '缺的那些行只能按名字分组：同一个系列里若有两个叫「Ad Set 1」的广告组，'
        + '它们会被并成一个（组里的方向、预算跟着串）。'
        + '把 Ad Set ID 补齐，或者用导出器重导一次——它会写 FB Path Key 列，按层级路径分组就不会并错。');
    }

    /* 视频第二来源（Permalink 尾巴上的视频号）的自检。
       为什么要有这一段：这批导出表里 Video ID 那一列写的是别的对象的号，30/30 都读不到，
       全靠 Permalink 兜回来。兜底链路一旦整体失效（导出器把 /videos/ 改成 /reel/ 或 /share/，
       或者干脆没填），表现是「所有广告一条都建不出来」，而界面只能说某条视频读不到，
       看不出根因在表里。所以在建之前先把这件事摆到体检里。 */
    (function checkPermalink() {
      var plRows = 0;
      var plOk = 0;
      var vidRows = 0;
      var vidNoPl = 0;
      var vidBadPl = 0;
      rows.forEach(function (row) {
        if (!row || !row.length) return;
        if (!cell(row, idx, 'Campaign Name') && !cell(row, idx, 'Ad Name')) return;
        var raw = String(cell(row, idx, 'Permalink') || '').trim();
        var hasVid = !!stripId(cell(row, idx, 'Video ID'));
        if (hasVid) vidRows++;
        if (!raw) { if (hasVid) vidNoPl++; return; }
        plRows++;
        if (permalinkVideoId(raw)) plOk++;
        else if (hasVid) vidBadPl++;
      });
      /* 2026-11-28 二次改口径（推翻当天早些时候那一版）。
          早些时候我写过「Video ID 那一列够用，Permalink 只是备用」，依据是
          「创意 POST 回 200」。后来做了回读验货，发现那个判据不成立：
            · 同户对照（唯一变量是视频号，等 25 秒回读）：
              可读视频 → IN_PROCESS；读不到的视频 → WITH_ISSUES + 2013004 HARD_ERROR。
            · b555-1 的 Video ID 列 30 个号全读不到，但它有 Permalink 列，
              尾部 34 个号 34/34 都能读，拿其中一个建广告 → 回读 IN_PROCESS。
            · b555-2 没有 Permalink 列，Video ID 43 个号全读不到 → 45 条全挂 2013004。
          所以 Permalink 不是「备用」，它是这一批表的救命列：
          Video ID 那一列常常整列都是别的对象的号，能读的那枚往往只在 Permalink 里。
          两列都读不到时，封面过了也没用，Meta 审核期会判 2013004。
          文案按这个讲，别再给「那一列够用」的错觉。 */
      if (plRows && !plOk) {
        warnOnce('permalink', '表里有 ' + plRows + ' 行填了 Permalink，但一行都读不出视频号'
          + '（这一列只认 /<主页>/videos/<数字>；/reel/、/share/、/watch/?v= 和主页链接都不认）。'
          + 'Video ID 那一列读得到的话，这条可以不管。'
          + '它要紧的场合是另一头：Video ID 那一列整列读不到时（这批导出表常这样），'
          + 'Permalink 尾部那枚就是唯一还能用的号——真机见过一份表 Video ID 30 个全读不到、'
          + 'Permalink 尾部 34 个全读得到，全靠它才建成。'
          + '所以这列要是填错了格式，先按 https://www.facebook.com/<主页号>/videos/<视频号> 改过来。');
      } else if (vidNoPl || vidBadPl) {
        var why = [];
        if (vidNoPl) why.push(vidNoPl + ' 行没填 Permalink');
        if (vidBadPl) why.push(vidBadPl + ' 行的 Permalink 读不出视频号');
        warnOnce('permalinkpart', '有 ' + (vidNoPl + vidBadPl) + ' 行是视频广告，但没有可用的 Permalink（'
          + why.join('，') + '）。'
          + '这不是必填列，Video ID 那一列读得到就能建。'
          + '风险在于另一头：这批导出表的 Video ID 常常整列都是别的对象的号、一个都读不到，'
          + '那时 Permalink 尾部那枚就是唯一还能用的号——真机见过一份表 Video ID 30 个全读不到、'
          + 'Permalink 尾部 34 个全读得到，有它才建成，没它的另一份表 45 条全挂审核期 2013004。'
          + '所以建完记得看一眼回读：要是这批广告报 2013004，就得把这些行的 Permalink 补上'
          + '（形如 https://www.facebook.com/<主页号>/videos/<视频号>）再重建。');
      }
      if (!vidRows && !plRows) return;
      if (!plOk && !vidRows) {
        warnOnce('novideo', '表里一行视频素材都没有（Video ID 和 Permalink 都是空的），'
          + '但 Creative Type 写着视频广告：这些行没有视频号可用，建创意时会被拒。');
      }
    })();

    /* 表里有值、但工作台这一版没发出去的列。不说出来，用户会以为「照原表建的」。 */
    (function checkUnsent() {
      var list = [];
      function hasCol(name) {
        var v = '';
        for (var i = 0; i < rows.length; i++) {
          v = String(cell(rows[i], idx, name) || '').trim();
          if (v && v !== '[]' && v !== 'NONE') return v;
        }
        return '';
      }
      var bs = hasCol('Brand Safety Inventory Filtering Levels');
      if (bs) list.push('品牌安全（' + bs + '）');
      var to = hasCol('Targeting Optimization');
      /* Meta 官方中文叫「赋能型细分定位」（Advantage Detailed Targeting），
         不是「详细定向扩展」——后者是旧叫法，用户在现在的后台里搜不到。
         它跟 targeting_automation.advantage_audience（进阶赋能型受众）是两个字段：
         那个管整个受众宽不宽，这个只管手填的兴趣 / 行为要不要向外扩。 */
      if (to) list.push('赋能型细分定位（' + to + '）');
      /* 系列状态 2.7.26 起真发了（statusOf 派上用场），不再列进「没发出去」。
         认不出的值由 camp.status 那条 warnOnce('campaignstatus') 单独说。 */
      if (!list.length) return;
      warnOnce('unsent', '这几列表里有值，但工作台这一版没有发出去：' + list.join('、')
        + '。建出来的东西不会带这些设置——需要的话去 Meta 后台手改，'
        + '或者把这几列告诉我，我按你的口径补上。');
    })();

    /* 表里写着 No 的开关列：分清「真发得出去」和「压根没发」两拨。

       2026-11-28 改：以前三个列一锅端，全说「工作台这一版不发这几个开关」。
       实际查下来 not all 一样：

         · Optimize text per person → **发得出去**。它对应
           degrees_of_freedom_spec.creative_features_spec.text_optimizations.enroll_status，
           06/content.js 的 withEnhance() 在「Optimized Ad Creative」那列有值时会把这个键
           但 2026-11-29 起这一列不再管开关：12 项全恒 OPT_IN，「文案改进」也是开的。
           （以前是「两列联动」：Optimized Ad Creative 有值才发，写 No 就显式关掉。已废。）
         · Use Page as Actor → 对得上 use_page_actor_override，但全代码没有发送点，真没发。
         · Video Retargeting → 连对应的字段名都查不到，真没发。

       为什么不能断言「省略等于开着」：codex 审计 2.7.6 时对过 Meta 文档，
       这两个的「省略时默认值」查不到。查不到的事不能写进提示，所以只说
       「没发出去、需要你去后台核一眼」，不说「Meta 默认是开」。

       Optimized Ad Creative 不在这里：它不是开关，是导出器写的描述列，
       01/lib/engine/20-parse.js 的 KNOWN_DEFAULT 把它当素材声明列清空。 */
    (function checkOptOutColumns() {
      var isOff = function (v) { return /^(no|false|0|off|否|关|关闭)$/i.test(String(v || '').trim()); };
      var firstVal = function (name) {
        for (var i = 0; i < rows.length; i++) {
          var v = String(cell(rows[i], idx, name) || '').trim();
          if (v && v !== '[]' && v !== 'NONE') return v;
        }
        return '';
      };
      /* 只报「明确写着关」的。空值不报 —— 空表示用户没表态，不是要关。 */
      var textOff = isOff(firstVal('Optimize text per person'));
      var enhanceCol = String(firstVal('Optimized Ad Creative') || '').trim();
      var offList = ['Use Page as Actor', 'Video Retargeting'].filter(function (n) {
        return isOff(firstVal(n));
      });
      if (offList.length) {
        warnOnce('optout', '这几列表里写着 No（你要求关掉），但 Graph 上没有地方接这两项：'
          + offList.join('、')
          + '。2026-11-28 真机逐个试过：'
          + '「Use Page as Actor」对应的 use_page_actor_override 能提交也能回读（值 false），'
          + '可它管的是「用主页身份说话」这个身份绑定，不是界面上的素材增强开关，'
          + '写 false 跟不写没区别；'
          + '「Video Retargeting」提交 200 但回读里根本不出现，Meta 直接丢掉。'
          + '这两项都不影响广告能不能投出去，也会在回读比对里标成「和表里不一致」——'
          + '真要关掉，去 Ads Manager 把广告组点开手设。');
      }
      /* text_optimizations 走的是另一条路，单独说，别跟上面两个混成一句。
         2026-11-29 起「文案改进」不再跟这一列 —— 它属于「进阶赋能型素材增强」那 3 项，
         默认开启（用户明确要求）。所以这一列写 No 也不会把它关掉，必须说清楚。 */
      if (textOff) {
        warnOnce('optout-text', '「Optimize text per person」写着 No，但这一项**不会**照办：'
          + '它对应的「文案改进」现在默认开启（和视频润色、为广告布局添加详情一起，'
          + '属于界面上「进阶赋能型素材增强」那 3 项），不再看这一列'
          + (enhanceCol ? '，也不看「Optimized Ad Creative」' : '') + '。'
          + '这一轮建出来的广告，「文案改进」会是开的。'
          + '要关掉它，去 Ads Manager 把广告的素材增强手动关 —— 表里这两列都管不着了。');
      }
    })();
    /* ── 素材增强到底开没开：两列互相打架时说明白 ──
       2026-11-28 实测结论（Graph v21.0，act_900000000000002 / page 100000000000001）：
         · degrees_of_freedom_type 这个字段 Meta 完全不接 —— 发 USER_ENROLLED_AUTOFLOW
           与不发，Meta 返回的 creative id 一模一样（1900000000000057 两次），
           回读永远是 undefined。它是官方导出器写的元数据，不是开关。
         · 真正决定创意里那 12 项增强开关的是 degrees_of_freedom_spec.creative_features_spec，
           2026-11-29 起 12 项一律 OPT_IN，不再看「Optimized Ad Creative」那一列。
       所以用户按「开」建、导出成 No 很常见：导出的是广告对象上的值，不是素材增强这一组的值。
       他看表里 Degrees of Freedom Type 写着 USER_ENROLLED_AUTOFLOW，会以为这一列决定了什么。
       2026-11-29 起 12 项全恒开，这两列都不再管开关，提醒只为说明「写不写都一样」。 */
    (function checkEnhanceConflict() {
      var pick = function (name) {
        for (var i = 0; i < rows.length; i++) {
          var v = String(cell(rows[i], idx, name) || '').trim();
          if (v && v !== '[]' && v !== 'NONE') return v;
        }
        return '';
      };
      var enh = String(pick('Optimized Ad Creative') || '').trim();
      var dof = String(pick('Degrees of Freedom Type') || '').trim();
      if (!dof || !/^USER_ENROLLED/i.test(dof)) return;
      /* Optimized Ad Creative 明确写着开，两列不打架 */
      if (/^(yes|true|1)$/i.test(enh)) return;
      /* 2026-11-29 起 12 项全恒开，这一列彻底不管开关了。
         但它写 No 的表现在已经被用户看到过、会以为「我关了」，所以照旧提醒一句，
         只说清「写不写都一样」。空值不报 —— 没表态不是要关。 */
      if (!enh) return;
      warnOnce('enhconflict',
        '这张表的「Degrees of Freedom Type」写着 ' + dof + '，看着像「素材增强已开启」，'
        + '但那一列只是导出的一个标记，Meta 的接口根本不接它 —— 2026-11-28 实测：'
        + '发不发这个字段，建出来的创意一模一样（同一个 creative id），回读永远是空的。'
        + '另一列「Optimized Ad Creative」现在是「' + enh + '」，但 2026-11-29 起它也不管开关了：'
        + '「进阶赋能型素材增强」那 3 项（视频润色 / 文案改进 / 为广告布局添加详情）恒开，'
        + '「必要的增强功能」那 8 项（相关评论 / 增强行动号召 / 显示焦点信息 / 添加视频特效 / '
        + '叠加文字 / 添加音乐 / 添加动画 / 调整亮度和对比度）也恒开。'
        + '所以这一轮建出来的广告，12 项全是开的，跟这两列写什么都不相干。'
        + '要关掉某一项，只能去 Ads Manager 手动关。');
    })();
    /* Instagram 身份：表里那一列可能是 Meta 早已废弃的旧版账号 ID。
       2026-11-28 实测（act_900000000000002 / page 100000000000001）：
         · 旧式号 39532947916349432（手工表那种，w2/w3/b555 三张表都写这个形态）
           GET 直接回 (#36106) This legacy Instagram endpoint/object is deprecated
           拿它建创意回 100 (#100) Param instagram_user_id must be a valid Instagram account id
         · 新号 17841449569326273（官方导出写在 Instagram Account ID (New) 列）
           建创意 200
       所以「表里填了 IG 号」不等于「这个号还能用」。这一列整列不生效的时候，
       创意会退回「只投 Facebook 版位」，广告照样建得出来 —— 只是少了 IG 那块版位，
       回读比对也不会标红（IG 绑不上时 Meta 不报错，静默按无 IG 处理）。
       这种「静默少一半版位」比报错更该提醒一句。 */
    (function checkIgColumn() {
      var newV = '';
      var oldV = '';
      for (var i = 0; i < rows.length && (!newV || !oldV); i++) {
        if (!newV) newV = stripId(cell(rows[i], idx, 'Instagram Account ID (New)')) || '';
        if (!oldV) oldV = stripId(cell(rows[i], idx, 'Instagram Account ID')) || '';
      }
      if (!oldV || newV) return;   /* 没有这一列，或者 New 列已经能给值 —— 不用管 */
      /* 新式 IG 用户 ID 是 1784 开头的一串。旧式页面级 ID 是 3~5 开头。
         这里不下判决，只在形态看起来是旧式的时候提醒一句。 */
      if (/^1784/.test(oldV)) return;
      warnOnce('igid', '表里的「Instagram Account ID」是 ' + oldV + ' 这种形态，'
        + '它很可能是 Meta 早就废弃的旧版账号 ID —— 现在能用的是 17841 开头的新号'
        + '（实测 3953… / 3752… / 2902… 这一批 GET 直接回 #36106 deprecated，'
        + '拿去建创意回「must be a valid Instagram account id」）。'
        + '这一列失效不会有任何报错：创意照样建成，只是静默退成「只投 Facebook 版位」，'
        + 'Instagram 那块版位一条都拿不到。要挂 IG 就把官方导出里那列 '
        + '「Instagram Account ID (New)」补进表里（形如 x:17841449569326273），再重建。');
    })();
    /* 地区监管类别（Regional Regulated Categories）：单独一条，不并进上面那堆。
       两组话的下一步不一样 —— 上面那几列是「去后台手改一下就行」，这一条是
       「不声明可能过不了审、上线后被下架」，严重程度差一个量级。

       两个分支各自报警，因为它们要做的事不同：
         · 类别不认识 → 这一版没有那个类别的 identity 键映射，发不出去；
         · 类别认识但缺受益方 / 付款方数字 ID → identities() 直接 return null，也发不出去。
       四份真表实测：类别是 VOLUNTARY_VERIFICATION（4/4）与 BRAZIL_REGULATION（多语言表），
       两个都不在白名单里； Beneficiary / Payer 全空。所以这两条今天都会响。 */
    (function checkRegionRegulation() {
      var RC_COLS = ['Regional Regulated Categories', 'Regional Regulation Categories',
        'Regional Categories', 'Regional Regulation Identity Categories'];
      /* 导出器给「没设」的几种写法。以前只认 [] 和 NONE，实测 N/A / - / 未设置
         会被当成一个「认不出的类别」报出来 —— 那是假警告，比不报更糟。 */
      var BLANK = ['[]', 'NONE', 'N/A', 'NA', '-', '—', '未设置', '无', 'NULL'];
      function isBlank(v) {
        var u = String(v || '').trim().toUpperCase();
        return !u || BLANK.indexOf(u) >= 0;
      }
      /* 有专用身份键的类别。其余受监管地区不是「发不出去」，而是统一走
         universal_beneficiary / universal_payer 这一对键 —— 见 06/content.js 的
         REGION_ID_KEYS 与 identities()：categories 过滤后为空就直接落 universal_*。
         所以「只认五个类别」是错的，这一版以前就是这么写的，真把用户往后台赶。 */
      var known = ['TAIWAN_FINSERV', 'TAIWAN_UNIVERSAL', 'AUSTRALIA_FINSERV', 'INDIA_FINSERV',
        'SINGAPORE_UNIVERSAL'];
      /* 走 universal_* 的那批（06/content.js:2342 的原注释）。 */
      var universal = ['AUSTRALIA_UNIVERSAL', 'BRAZIL_REGULATION', 'MALAYSIA_UNIVERSAL',
        'THAILAND_UNIVERSAL', 'US_SECURITIES_LICENSING'];

      /* 这一列在整张表里出现的情况：有值的行数、行总数。
         为什么数它：真正的取值是按行走的（下面 set 构造用的是 cell(row, idx, …)），
         表里只有一部分行写了这一列时，没写的那几行建出来的广告组就是「不声明」，
         而表级的提示看不出来。半覆盖要单独说一句。 */
      var rcSeen = { rows: 0, withVal: 0 };
      var unknown = [];
      var knownSeen = [];
      rows.forEach(function (row) {
        var raw = String(cell.apply(null, [row, idx].concat(RC_COLS)) || '').trim();
        if (!raw && !cell(row, idx, 'Campaign Name') && !cell(row, idx, 'Ad Name')) return;
        rcSeen.rows++;
        if (isBlank(raw)) return;
        rcSeen.withVal++;
        raw.split(/[,;、；]+/).forEach(function (x) {
          var c = String(x || '').trim().toUpperCase();
          if (!c) return;
          var bucket = (known.indexOf(c) >= 0 || universal.indexOf(c) >= 0) ? knownSeen : unknown;
          if (bucket.indexOf(c) < 0) bucket.push(c);
        });
      });

      if (unknown.length) {
        warnOnce('regcat-unknown', '「Regional Regulated Categories」里有这一版认不出的类别（'
          + unknown.join('、') + '）。这一版认识的是：台湾金融 / 台湾通用 / 澳洲金融 / '
          + '印度金融 / 新加坡通用（各有专用身份键），以及澳洲通用 / 巴西监管 / 马来西亚通用 / '
          + '泰国通用 / 美国证券牌照（统一走 universal_beneficiary、universal_payer 这一对键）。'
          + '不在上面的类别没有键映射，发了 Meta 也不认 —— 那就建完去 Meta 后台的「地区监管」里手设，'
          + '不声明的广告可能过不了审，或者上线之后被下架。');
      }

      /* 半覆盖：这一列只有一部分行写了。按行取值，没写的行建出来的组就不声明。 */
      if (rcSeen.withVal && rcSeen.withVal < rcSeen.rows) {
        warnOnce('regcat-partial', '这张表只有 ' + rcSeen.withVal + '/' + rcSeen.rows
          + ' 行写了「Regional Regulated Categories」：这一列是按行读的，没写的那几行'
          + '建出来的广告组不会带地区监管声明。要整批都声明，就把这一列补齐（导出器重导'
          + '一次会写全）；只声明一部分的话，注意哪几行有值。');
      }

      /* 类别一个都不认识时，缺 ID 这条就别说第二遍了：上面已经说过「发不出去」，
         再提一遍受益方 ID 只会让用户以为补上 ID 就能发。 */
      if (!knownSeen.length) return;
      var b = '';
      var p = '';
      for (var j = 0; j < rows.length; j++) {
        if (!b) b = String(cell(rows[j], idx, 'Beneficiary') || cell(rows[j], idx, 'DSA Beneficiary') || '').trim();
        if (!p) p = String(cell(rows[j], idx, 'Payer') || cell(rows[j], idx, 'DSA Payor') || '').trim();
        if (b && p) break;
      }
      var missing = [];
      if (!b) missing.push('受益方');
      if (!p) missing.push('付款方');
      if (missing.length) {
        warnOnce('regcat-noid', '表里写了地区监管类别（' + knownSeen.join('、') + '），但没有' + missing.join(' / ')
          + '的数字 ID —— 缺 ID 时不发地区监管声明（发了 Meta 会直接拒）。'
          + '补上这一列（填数字 ID，名称只用于下拉显示）就真能发出去，不用去后台手设；'
          + '不想补就在建完去 Meta 后台的「地区监管」里手设。');
      }
    })();

    rows.forEach(function (row, rn) {
      if (!row || !row.length) return;
      var cName = cell(row, idx, 'Campaign Name');
      var aName = cell(row, idx, 'Ad Name');
      if (!cName && !aName) return;
      /* 输入框有值＝用户显式指定，覆盖整表；留空才按行取。
         popup 侧已经做到「全表同一个主页才预填」，所以多主页表不会被抹平；
         这里保留覆盖语义，是为了让用户能主动把整表钉到某个主页/像素上。 */
      var pageId = stripId(ov.pageId || cell(row, idx, 'Link Object ID') || '');
      var pixelId = pixelOf(row, idx, ov.pixelId, warnings, rn);
      /* 优化目标一律照表读。
         2026-11-28 用户定口径并落成实现：**不许替用户改义**。
         以前这里有个 dropPixel 分支（目标户没有像素时把 Sales 改成 Traffic、
         OFFSITE_CONVERSIONS 改成 LINK_CLICKS、把 pixelId 清空），看着是「让广告建得出来」，
         实际是把用户要的转化广告变成点击广告——跑起来数据正常，
         但和表里写的不是同一条广告，事后没人会去核对。
         真机结论（2026-11-28，三户实测）：像素不在目标户时 Meta 回
         code 200 · subcode 1815045「没有访问 Pixel 像素代码的权限」，
         这条能救的路只有「换成本户自己的像素」或「先给本户授权」，
         两条都得用户表态，不能在这里静默动手。归属判定在 popup 侧做（它才知道本户有哪些像素）。 */
      var optGoal = optimizationGoalOf(cell(row, idx, 'Optimization Goal'));
      var noPixelMode = false;

      var pk = pathKeyFull ? pathOf(row) : null;
      /* 前缀带上 id: 是为了不跟 Path Key 撞键——Path Key 首段是用户起过的系列名，
         理论上可能长得跟纯数字 ID 一样，撞上就会把两个系列并成一个。 */
      var cKey = (pk && pk.camp) ? pk.camp
        : (groupByCampId ? '\u0003id:' + stripId(cell(row, idx, 'Campaign ID')) : cName);
      var camp = byCampaign[cKey];
      if (!camp) {
        var objRaw = cell(row, idx, 'Campaign Objective');
        camp = {
          key: cKey,
          name: cName || ('未命名系列 ' + (campaigns.length + 1)),
          /* 目标照表。以前会在「没像素」时降成 OUTCOME_TRAFFIC，现已删除（见上面 noPixelMode 处的说明）。 */
          objective: (pick(OBJECTIVE, objRaw) || 'OUTCOME_SALES'),
          dailyBudget: cents(cell(row, idx, 'Campaign Daily Budget')),
          /* FB 官方导出的列名是「Ad Set Bid Strategy」——表里没有 Campaign Bid Strategy 时，
             用户写在那儿的策略就是他的真实意图，不能当没看见（以前只读系列列，
             整列策略被静默丢掉，建出来全是默认最低成本，而面板上一句提示都没有）。 */
          bidStrategy: pick(BID_STRATEGY, cell(row, idx, 'Campaign Bid Strategy'))
            || pick(BID_STRATEGY, cell(row, idx, 'Ad Set Bid Strategy')),
          specialAdCategories: specialCategories(cell(row, idx, 'Special Ad Categories')),
          /* 表里的系列状态。以前一律当 PAUSED 发（怕误上线），可用户手建/官方导出的表
             本来就写着 PAUSED 或 ACTIVE，一律改写等于没复原原表。
             空值仍然按 PAUSED —— 没表态时不替用户开。 */
          status: (function () {
            var raw = cell(row, idx, 'Campaign Status');
            var got = adStatusOf(raw, '');
            if (raw && !got) {
              warnOnce('campaignstatus', '表里「Campaign Status」的值「' + String(raw).slice(0, 40)
                + '」没认出来（只认 active / paused），这些系列按暂停建；'
                + '想按原表就写成 active / paused。');
            }
            return got || 'PAUSED';
          })(),
          adsets: []
        };
        var catsRaw = cell(row, idx, 'Special Ad Categories');
        if (catsRaw && !camp.specialAdCategories.length) {
          warnings.push('系列「' + camp.name + '」的特殊广告类别「' + catsRaw + '」没认出来，按 NONE 建；金融/信贷类务必在表里写清楚');
        }
        /* 策略是从「Ad Set Bid Strategy」降格读来的：那是组级口径，而 Meta 的策略字段是系列级。
           一个系列里各组写了不同策略时，只能按第一个组的值用，得让人知道。 */
        if (!pick(BID_STRATEGY, cell(row, idx, 'Campaign Bid Strategy'))
          && pick(BID_STRATEGY, cell(row, idx, 'Ad Set Bid Strategy'))) {
          /* 2026-11-27 起逐组读策略（口径 A）。文案也跟着改：
             以前说「只会用第一行的那个」，现在 ABO 下每组发各的；
             CBO（系列有预算）时 Meta 只认系列级一个值，那时才统一。 */
          warnOnce('adsetstrat', '这张表没有 Campaign Bid Strategy 列，竞价策略是按「Ad Set Bid Strategy」读的。'
            + '预算在广告组（ABO）时每个组各发各的策略，跟表一致；'
            + '只有系列自己也设了预算（CBO）时，Meta 只认系列级那一个值，'
            + '那时同一个系列里写了不同策略的组会统一按第一行来——要按组分别设就别填 Campaign Daily Budget。');
        }
        if (objRaw && !pick(OBJECTIVE, objRaw)) {
          warnings.push('系列「' + camp.name + '」的投放目标「' + objRaw + '」没认出来，按 OUTCOME_SALES 建');
        }
        byCampaign[cKey] = camp;
        campaigns.push(camp);
      }

      var langs = languagesOf(row, idx, warnings, aName);
      var adVideo = stripId(cell(row, idx, 'Video ID'));
      var catalogId = stripId(cell(row, idx, 'Product Catalog ID'));
      var productSetId = stripId(cell(row, idx, 'Product Set ID'));
      var postId = postRef(cell(row, idx, 'Post ID'));
      var postSrc = postId ? 'Post ID' : '';
      if (!postId) {
        postId = postRef(cell(row, idx, 'Object Story ID'));
        postSrc = postId ? 'Object Story ID' : '';
      }
      if (!postId) {
        postId = postRef(cell(row, idx, 'Story ID'));
        postSrc = postId ? 'Story ID' : '';
      }
      /* 视频帖广告的导出形态：Story ID 和 Video ID 是同一个号。
         表里 30 行全是 s:1420369536842726 / v:1420369536842726，Creative Type 写
         Video Page Post Ad —— 这不是「引用一条现成的帖子」，而是「用主页发一条
         视频帖，再拿它当广告」，帖子号压根还没生成，导出只能先填视频号占位。
         当帖子用时：postOwner 只能从 Permalink 抠（数字跟 Link Object ID 不是一个），
         于是 pageId 被顶成 Permalink 里那个号，而这个号往往读不到 ——
         整轮 0/30 停在「主页读不到」，可表里 Link Object ID 明明是自己的主页。
         所以同号就退回 video：把 Video ID 当素材，主页用本行自己的 Link Object ID，
         由 Meta 在目标主页下新建帖子。代价是接不上原帖的互动数据——
         但原帖本来就不存在，谈不上丢。 */
      if (postId && adVideo && postId === adVideo) {
        warnOnce('video-as-post:' + postSrc,
          '表里「' + postSrc + '」和「Video ID」是同一个号（' + adVideo + '）：'
          + '这类行是「用主页发一条视频帖」，不是引用已有帖子，'
          + '所以按视频素材建（主页取「Link Object ID」或面板里填的那个），'
          + '由 Facebook 在目标主页下新发一条帖子。');
        postId = '';
        postSrc = '';
      }
      /* Post ID > Object Story ID > Story ID，三列都可能只给帖子段。
         Meta 的 object_story_id 要 <主页号>_<帖子号> 全形，只有后段建不出来：
           · 完整引用（自带下划线）——最可信，owner 直接取它的，任何来源都不许覆盖；
           · 只给后段——先从 Permalink 的 /<owner>/videos|posts/<id> 补真实归属，
             补不到才退回本行主页（Link Object ID）。后者不一定对：帖子 owner
             跟 Link Object ID 不是同一个号（帖子表 10 行实测全是这样）。
         注意这里必须真的把 owner 拼进 postId。只记下 postOwner 不拼，
         到了 postCreative 那边还是单段，照样建不出来——补 Permalink 也白补。 */
      var postOwner = postId.indexOf('_') >= 0 ? postId.split('_')[0] : '';
      var ownerNote = '';
      if (postId && !postOwner) {
        var linkRaw = String(cell(row, idx, 'Permalink') || '').trim();
        var linkOwner = permalinkOwner(linkRaw);
        postOwner = linkOwner || pageId;
        if (postOwner) postId = postOwner + '_' + postId;
        if (!postOwner) {
          ownerNote = '第 ' + (rn + 1) + ' 行「' + aName + '」这条帖子的 ' + postSrc
            + ' 只有帖子号、没写主页号，面板也没填主页，Meta 会拒。'
            + '表里补一列 Permalink（形如 https://www.facebook.com/<主页号>/posts/<帖子号>），'
            + '或者在面板填帖子的归属主页号。';
        } else if (!linkOwner) {
          /* 两种不同的「补不到」分开说：有 Permalink 但解析不出来，和根本没有 Permalink。
             混成一句「没有 Permalink」，用户会把同一个地址反复往表里贴。 */
          ownerNote = '第 ' + (rn + 1) + ' 行「' + aName + '」的 ' + postSrc
            + ' 只有帖子号，' + (linkRaw
              ? 'Permalink（' + linkRaw.slice(0, 80) + '）里也没解析出数字主页号，'
              : '表里又没有 Permalink，')
            + '按当前主页 ' + postOwner + ' 拼成了 ' + postId + '。'
            + '帖子的归属主页不一定就是这个（表里的 Link Object ID 跟帖子 owner 可能是两个号），'
            + '拼错了 Meta 会回「无权使用这个帖子对象」。'
            + '表里补一列 Permalink，形如 https://www.facebook.com/<主页号>/posts/<帖子号>。';
        }
      }
      var imgHash = hashOf(cell(row, idx, 'Image Hash')) || (langs[0] && langs[0].imageHash) || '';
      /* 创意形态：目录 > 帖子 > 视频 > 图片。
         目录和帖子都不吃视频/图片素材，不能再用「没素材」把整条广告毙掉。 */
      var kind = (productSetId || catalogId) ? 'catalog'
        : postId ? 'post'
        : adVideo ? 'video'
        : imgHash ? 'image' : '';
      /* 帖子归属的提示要等 kind 定了再报：目录行也可能带 Story ID 和 Link Object ID，
         那些字段压根不会被目录创意读，提前报就是拿一个不成立的前提吓人。
         实测「Product Set ID + Story ID + Link Object ID、无 Permalink」的行
         最终是 catalog，本来跟帖子无关。 */
      if (kind === 'post' && ownerNote) warnings.push(ownerNote);
      /* 帖子广告的主页只能是帖子自己的 owner：object_story_id 就是 <owner>_<post>，
         预览、引用权限、IG 版位全按 owner 算。
         而 Link Object ID 跟帖子的 owner 不是同一个号（帖子表 10 行实测全是这样），
         拿它当主页会让 pageInstagram() 去查一个跟这条帖子无关的户，
         查不到就把 IG 版位静默排除掉。面板没覆盖时按帖子自己的归属走。 */
      if (kind === 'post' && postOwner && !ov.pageId) pageId = postOwner;
      /* 目录优先：残留的帖子字段不会被引用，不能算作帖子归属冲突。
         没指定主页时也不报身份差异；这不是权限校验，引用权限由 Meta 判断。
         上面把 pageId 对齐到 postOwner 之后，这条只在「面板覆盖了别的主页」时才成立。 */
      if (kind === 'post' && postOwner && pageId && postOwner !== pageId) {
        postMismatch[postOwner] = (postMismatch[postOwner] || 0) + 1;
      }
      var ad = {
        name: aName || ('未命名广告 ' + (rn + 1)),
        kind: kind,
        catalogId: catalogId,
        productSetId: productSetId,
        postId: postId,
        postOwner: postOwner,
        templateUrl: cell(row, idx, 'Template URL'),
        formatOption: cell(row, idx, 'Format Option'),
        languages: langs,
        videoId: adVideo || (langs[0] && langs[0].videoId) || '',
        /* 第二来源：Permalink 尾巴上的视频号。Video ID 那一列如果是错的
           （实测这批表 30/30 都读不到），这个还能救回来。 */
        videoIdAlt: permalinkVideoId(cell(row, idx, 'Permalink')),
        videoFileName: cell(row, idx, 'Video File Name'),
        imageHash: imgHash,
        /* 这张封面最初上传到哪个户（`Image Hash` 的前缀）。目标户里没有这张图时，
           靠它回源户把图捞回来再上传（2.7.13）。 */
        imageOwner: imageOwnerOf(cell(row, idx, 'Image Hash'))
          || imageOwnerOf((langs[0] && langs[0].imageHashRaw) || ''),
        /* 素材增强（进阶赋能型素材）。表里是「Optimized Ad Creative」这一列：
           写 Yes 就开、写 No 就显式关、**没有这一列就一个字都不发**（沿用 Meta 默认，
           不替用户做主）。三态：true / false / null。 */
        enhance: (function () {
          var ev = String(cell(row, idx, 'Optimized Ad Creative') || '').trim();
          if (!ev) return null;
          return /^(yes|true|1)$/i.test(ev);
        })(),
        thumbnailUrl: cell(row, idx, 'Video Thumbnail URL'),
        link: cell(row, idx, 'Link') || (langs[0] && langs[0].link) || '',
        cta: pick(CTA, cell(row, idx, 'Call to Action')) || 'LEARN_MORE',
        ctaRaw: cell(row, idx, 'Call to Action'),
        /* 主页挂在创意上，一个广告组里可以有不同的主页——
           按行取，别让「组里第一行」把后面的吞掉 */
        pageId: pageId,
        /* 表里指定的 Instagram 身份。两列都见过：
             `Instagram Account ID`        ← 手工表常写 x:2900000000006151
             `Instagram Account ID (New)`  ← 官方导出写 x:17841449569326273
           以前两列一次都没读，挂哪个 IG 完全由「这个主页绑了哪个」现查决定，
           于是表里指定了某个 IG 会被静默忽略、主页没绑 IG 就一个都不挂
           （codex 审查第 9 条）。用户手建的 120 条广告全都带着 IG 身份。
           读的时候剥掉 `x:`（stripId 只认字母前缀 + 纯数字，正好合用）。
           空值仍然回落到 pageInstagram() 现查——不替用户做主，也不放弃原表。 */
        igId: stripId(cell(row, idx, 'Instagram Account ID (New)'))
          || stripId(cell(row, idx, 'Instagram Account ID')),
        /* 表里的广告状态。老口径是「广告组和广告建好就是开启」，一律发 ACTIVE；
           官方导出的表里「Ad Status」写的是这一条广告的真实状态。
           空值仍回落到 ACTIVE（面板 #rbLive 的默认语义），不替用户改原表。 */
        status: (function () {
          var raw = cell(row, idx, 'Ad Status');
          var got = adStatusOf(raw, '');
          if (raw && !got) {
            warnOnce('adstatus', '表里「Ad Status」的值「' + String(raw).slice(0, 40)
              + '」没认出来（只认 active / paused），这些广告按面板上的开关建；'
              + '想按原表就写成 active / paused。');
          }
          return got;
        })(),
        row: rn + 1
      };
      if (!ad.kind) {
        /* 认不出形态时，先看 Creative Type 说了什么——照着它给的建议才对得上用户的表 */
        var ct = String(cell(row, idx, 'Creative Type') || '').trim();
        if (/post/i.test(ct)) {
          warnings.push('第 ' + ad.row + ' 行「' + ad.name + '」是帖子广告（Creative Type=「' + ct + '」），但表里没有有效的 Post ID / Object Story ID / Story ID，'
            + 'Meta 引用不到帖子就建不出来。在 FB 导出时把「Post ID」勾上重导一次，或者补一列 Post ID（形如 123456789_987654）。');
        } else {
          warnings.push('第 ' + ad.row + ' 行「' + ad.name + '」认不出创意形态：表里 Video ID / Image Hash / Product Set ID / Post ID 一个都没有。'
            + '如果这是帖子广告，导出时要勾上「Post ID」；如果用主页已有帖子，补一列 Post ID（形如 123456789_987654）再导入。');
        }
      } else if (ad.kind === 'catalog' && !ad.productSetId) {
        warnings.push('第 ' + ad.row + ' 行「' + ad.name + '」只给了 Product Catalog ID，没有 Product Set ID；Meta 建目录创意要的是商品集，这条会被拒');
        /* 目录广告的 Link 是「整套素材共用的落地页」。FB 导出的往往是一个具体商品页
           （带着 gad_campaignid / gclid 这类来源参数），照发的话这个商品集里所有商品
           都跳到那一个页面。要用每个商品自己的页面，Link 得写成 {{product.url}}。
           这里只提醒不改：写死落地页也是合法用法，替用户改会把他的意图改掉。 */
      } else if (ad.kind === 'catalog' && ad.link && ad.link.indexOf('{{') < 0) {
        warnOnce('catalogl:', '部分目录广告的落地链接是写死的，例如「' + ad.link.slice(0, 80) + '」。'
          + '当前计划会将对应广告的链接写入 template_data.link；确认是否有意使用固定落地页。想让每个商品跳到自己的商品页，'
          + '把 Link 列写成 {{product.url}}。');
      } else if (ad.kind === 'video' && !ad.videoId) {
        warnings.push('第 ' + ad.row + ' 行「' + ad.name + '」是视频广告但没读到视频 ID');
      }
      /* 只有确定是视频/图片创意才要求落地链接；目录和帖子不吃这条 */
      if (ad.kind && ad.kind !== 'catalog' && ad.kind !== 'post' && !ad.link) {
        warnings.push('第 ' + ad.row + ' 行「' + ad.name + '」没有落地链接');
      }
      if (ad.ctaRaw && !pick(CTA, ad.ctaRaw)) {
        warnings.push('第 ' + ad.row + ' 行「' + ad.name + '」的行动按钮「' + ad.ctaRaw + '」没认出来，按 LEARN_MORE 建');
      }

      /* 组名叫不出来的行不能并到一组：一行一条广告，各建各的组 */
      var setName = cell(row, idx, 'Ad Set Name');
      var setId = stripId(cell(row, idx, 'Ad Set ID'));
      /* 优先级：FB Path Key（导出器算好的层级路径）> 全表都有 Ad Set ID 时按 ID > 按名字。
         按名字是最后的退路，也是「Ad Set 1」这类默认名会并错的地方。 */
      var sKey = (pk && pk.set) ? pk.set
        : (groupBySetId && setId ? '\u0004id:' + setId
          : (cKey + '\u0001' + (setName || ('\u0002' + ad.row))));
      var set = camp.adsets.filter(function (s) {
        return s.key === sKey;
      })[0];
      if (!set) {
        var countries = cell(row, idx, 'Countries').split(/[,;\s]+/).filter(Boolean);
        if (!countries.length) {
          warnOnce('countries', '表里没有 Countries 列（或整列为空），所有广告组会按「只投美国」建；要投别的地区就在表里补一列 Countries');
        }
        var setDaily = cents(cell(row, idx, 'Ad Set Daily Budget'));
        var setLifetime = cents(cell(row, idx, 'Ad Set Lifetime Budget'));
        if ((setDaily || setLifetime) && camp.dailyBudget) {
          warnOnce('cbo', '系列已经设了预算（相当于 CBO），广告组预算会被忽略；要按广告组控预算就把 Campaign Daily Budget 清空');
          setDaily = 0;
          setLifetime = 0;
        }
        /* Bid cap / Cost cap 必须带出价金额，Min ROAS 必须带 ROAS 下限，Meta 不给默认值。
           缺了就整组被拒（subcode 2490487「Bid amount or bid constraints required」）。
           这里只负责把值读出来、把问题标出来，降级裁决在广告组都读完以后统一做——
           系列级策略只有一个值，得先知道这个系列里有没有哪一组把参数给全了。 */
        var bidAmt = cents(cell(row, idx, 'Bid Amount'));
        var roasRaw = cell(row, idx, 'Roas Average Floor')
          || cell(row, idx, 'ROAS Average Floor')
          || cell(row, idx, 'Minimum ROAS')
          || cell(row, idx, 'Min ROAS')
          || cell(row, idx, 'Target ROAS');
        var roasFloorVal = roasFloor(roasRaw);
        /* 位置类型里认不出的值会被丢掉（不发会建不出组），但必须说出来：
           用户写了三种、只投了一种，钱花在他本来排除掉的位置上。 */
        var locTypes = locationTypesParse(cell(row, idx, 'Location Types'));
        if (locTypes.dropped.length) {
          warnings.push('第 ' + (rn + 1) + ' 行：「Location Types」里有没认出来的值（' +
            locTypes.dropped.join('、') + '）——这些位置类型不会被投，钱可能花在你本来排除的位置上。' +
            '核一下是不是写法不同（Meta 认 home / recent / frequently_in），或者这一列换了新枚举');
        }
        set = {
          key: sKey,
          name: cell(row, idx, 'Ad Set Name') || '广告组',
          countries: countries.length ? countries : ['US'],
          ageMin: Math.max(13, Math.round(num(cell(row, idx, 'Age Min'))) || 18),
          ageMax: Math.min(65, Math.round(num(cell(row, idx, 'Age Max'))) || 65),
          genders: gendersOf(cell(row, idx, 'Gender')),
          platforms: platformsOf(row, idx),
          /* 赋能型受众 / 位置类型 / 单项扩量开关：以前整组没读，导致表里写着
             Advantage Audience=1（开）也被产品硬发成 0，跟原表不是一回事。 */
          advAudience: advAudienceOf(cell(row, idx, 'Advantage Audience')),
          individualSetting: individualSettingOf(cell(row, idx, 'Individual Setting')),
          locationTypes: locTypes.ok,
          targetingOpt: String(cell(row, idx, 'Targeting Optimization') || '').trim(),
          facebookPositions: positionsOf(cell(row, idx, 'Facebook Positions')),
          instagramPositions: positionsOf(cell(row, idx, 'Instagram Positions')),
          devices: devicesOf(cell(row, idx, 'Device Platforms')),
          customAudiences: idList(cell(row, idx, 'Custom Audiences')),
          excludedAudiences: idList(cell(row, idx, 'Excluded Custom Audiences')),
          optimizationGoal: optGoal,
          billingEvent: billingEventOf(cell(row, idx, 'Billing Event')),
          /* 表里的广告组状态。以前一律按面板的 #rbLive 开关决定（组=ACTIVE、广告=同组），
             而用户手建/官方导出的表里「Ad Set Run Status」本来就写着 ACTIVE / PAUSED，
             一律改写等于没复原原表。空值才回落到调用方的缺省。 */
          status: (function () {
            var raw = cell(row, idx, 'Ad Set Run Status');
            var got = adStatusOf(raw, '');
            if (raw && !got) {
              warnOnce('adsetstatus', '表里「Ad Set Run Status」的值「' + String(raw).slice(0, 40)
                + '」没认出来（只认 active / paused），这些广告组按面板上的开关建；'
                + '想按原表就别改这一列，或者写成 active / paused。');
            }
            return got;
          })(),
          bidAmount: bidAmt,
          /* 竞价策略逐组读（2026-11-27 用户定口径 A）。
             Meta 的 bid_strategy 在 CBO（系列有预算）时只有系列级一个值，
             ABO（预算在广告组）时是**每个组各自的**——发送端本来就逐组发
             （06/content.js: `if (!cbo) sBody.bid_strategy = set.bidStrategy || …`），
             以前 plan 把系列那个值一律盖下来，于是「第一组 Bid cap、第二组 Cost cap」
             里的第二组会被静默改成第一组的策略（codex 审查第 6 条）。
             现在：表里这一行写了策略就用它，没写才继承系列（保持老行为）。
             CBO 的合流在下面「参数够不够」那一轮之后统一处理。 */
          bidStrategy: pick(BID_STRATEGY, cell(row, idx, 'Ad Set Bid Strategy')) || camp.bidStrategy,
          roasFloor: roasFloorVal,
          /* 出价参数到底能不能满足这个策略，裁决在下面所有广告组读完以后做。
             这里必须按**这一组自己的策略**算：组里写 Cost cap、系列写 Bid cap 时，
             拿系列的去算会把这一组误判成「缺 bid_amount」。 */
          bidNeed: (function (st) {
            return /(BID_CAP|COST_CAP)$/.test(st) ? 'amount' : /MIN_ROAS/.test(st) ? 'roas' : '';
          })(pick(BID_STRATEGY, cell(row, idx, 'Ad Set Bid Strategy')) || camp.bidStrategy || ''),
          dailyBudget: setDaily,
          lifetimeBudget: setLifetime,
          startTime: isoTime(cell(row, idx, 'Ad Set Time Start')),
          endTime: isoTime(cell(row, idx, 'Ad Set Time End')),
          /* 排期到底哪一档不对，见 timeStateOf 的注释。
             这一份要跟着广告组走：发送端和面板都要据此决定「能不能建」和「怎么报」。 */
          startTimeState: timeStateOf(cell(row, idx, 'Ad Set Time Start')),
          endTimeState: timeStateOf(cell(row, idx, 'Ad Set Time End')),
          /* 原始串留下来：isoTime 是按**这台电脑**的时区解释的，而目标广告户
             通常不在同一个时区（A 表那户是 America/Argentina/San_Luis，UTC-3，
             表里写 23:55 会被解成阿根廷 12:55，差 11 小时）。建组时拿到账户时区
             再重算一遍，这里只是兜底。 */
          startTimeRaw: String(cell(row, idx, 'Ad Set Time Start') || '').trim(),
          endTimeRaw: String(cell(row, idx, 'Ad Set Time End') || '').trim(),
          event: (cell(row, idx, 'Optimized Event') || 'PURCHASE').toUpperCase(),
          /* 加速投放。Meta 只允许「竞价上限 + pacing_type=['no_pacing']」这一种组合，
             能不能真发由发送端裁决（这里只如实读表）。 */
          accelerated: /^(yes|true|1)$/i.test(String(cell(row, idx, 'Use Accelerated Delivery') || '').trim()),
          pixelId: pixelId,
          pageId: pageId,
          beneficiary: String(ov.beneficiary || cell(row, idx, 'Beneficiary') || cell(row, idx, 'DSA Beneficiary') || '').trim(),
          payer: String(ov.payer || cell(row, idx, 'Payer') || cell(row, idx, 'DSA Payor') || '').trim(),
          /* 列名跟 01 对齐：01 的「披露」写的是 FB 官方导出的 Regional Regulated Categories，
             这里原来只读另外三种写法，等于自己写的自己读不回来 */
          regionalCategories: regionalCategories(cell(row, idx, 'Regional Regulated Categories')
            || cell(row, idx, 'Regional Regulation Categories')
            || cell(row, idx, 'Regional Categories')
            || cell(row, idx, 'Regional Regulation Identity Categories')),
          /* 归因窗口照表。以前 noPixelMode 时会整项丢掉（因为降成 LINK_CLICKS 后
             7 天点击这类窗口不兼容，Meta 回 subcode 1885501）；现在不再降目标了，
             也就不该再替用户删这一列。真不兼容让 Meta 自己说，面板照它的原话报。 */
          attributionSpec: attributionSpecOf(cell(row, idx, 'Attribution Spec')),
          ads: []
        };
        if (/OFFSITE_CONVERSIONS|VALUE/i.test(set.optimizationGoal) && !set.pixelId) {
          warnOnce('pixel', '广告组「' + set.name + '」按转化目标（' + set.optimizationGoal + '）建，但没读到像素 ID，Meta 会拒；补 Optimized Conversion Tracking Pixels 列或在上户面板填像素');
        }
        /* 排期时间不带时区时，plan 这里只能按本机时区算一个「兜底值」（set.startTime）。
           2026-11-27 起：真建的时候**不会**用它——发送端拿到目标户时区后按当地时间重算，
           拿不到时区就干脆不发（见 06/content.js 建组那段）。所以这里不再报「按本机时区解释」，
           那句话现在会误导人：用户会以为建出去的时间就是本机时区那个。
           只有一种情况仍要说：表里写了偏移但写坏了。 */
        var startRaw = String(cell(row, idx, 'Ad Set Time Start') || '').trim();
        var endRaw = String(cell(row, idx, 'Ad Set Time End') || '').trim();
        var ZONE_RE = /(?:Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC)\b)/i;
        var looksZoned = function (v) { return !!v && /[+-]\d{2}:?\d{2}$|Z$/.test(v); };
        if ((looksZoned(startRaw) && timeStateOf(startRaw) !== 'ok')
          || (looksZoned(endRaw) && timeStateOf(endRaw) !== 'ok')) {
          warnings.push('排期里写了时区偏移但读不出来：「' + (startRaw || endRaw) + '」。'
            + '这一组的时间会按「没有偏移」处理，也就是当目标户当地时间。'
            + '写成 2026-11-26T18:53:29-05:00 这种再重建。');
        }
        camp.adsets.push(set);
      }
      if (!set.pageId && pageId) set.pageId = pageId;
      /* 广告组层面只需要一个「默认主页」给面板显示；每条广告自己的主页在 ad.pageId 上，
         不再因为组里出现第二个主页就报「一个广告组只能挂一个主页」——那是错的，
         主页在创意上，同组多个主页是合法的。 */
      /* 同一个广告组里重名的广告：Meta 允许建，但 Ads Manager 里根本分不清，续建和超时回查也容易认错。
         第 2 条起补（2）（3），跟 Ads Manager 自己导出的写法一致。 */
      var dupN = 2;
      var baseName = ad.name;
      while (set.ads.some(function (x) { return x.name === ad.name; })) {
        ad.name = baseName + '（' + dupN + '）';
        dupN += 1;
      }
      /* 同一个广告组里像素常常只有第一行写；后面几行空着不代表没有。
         组里还没像素、这一行有 → 补上，别让整组因为「没读到像素」被 Meta 拒。
         2026-11-28 起不再有 dropPixel 这个旁路：像素一律照表。 */
      if (!set.pixelId && pixelId) {
        set.pixelId = pixelId;
      } else if (pixelId && set.pixelId !== pixelId) {
        warnOnce('pixelconf:' + set.key, '广告组「' + set.name + '」里出现了两个不同的像素（'
          + set.pixelId + ' 和 ' + pixelId + '）；Meta 一个广告组只能挂一个，这里按第一个建。');
      }
      set.ads.push(ad);
      usedRows++;
    });

    /* 帖子归属汇总：一张表混多个主页是常见情况（官方导出的帖子表就这样）。
       说清「有哪几个、各几条」，别让人以为只要把面板主页改一个号就全都好了。
       所有帖子都挂在各自那行的主页上时一句都不说——那是正常用法。 */
    (function reportPostOwners() {
      var bad = Object.keys(postMismatch);
      if (!bad.length) return;
      var detail = bad.map(function (id) { return id + ' ×' + postMismatch[id]; }).join('、');
      warnOnce('postowner', '这张表有 ' + bad.reduce(function (n, id) { return n + postMismatch[id]; }, 0)
        + ' 条帖子的归属主页跟这一行指定的有效主页对不上：' + detail + '。'
        + '帖子广告的有效主页优先取面板覆盖值，否则取本行 Link Object ID。身份差异不等于没有权限；'
        + '目标身份缺少归属主页或帖子的引用权限时，Meta 可能回「无权使用这个帖子对象」，对应广告会失败。'
        + '无面板覆盖时可逐行修正 Link Object ID；有覆盖时仅改表无效，多主页应按归属拆批并分别选择主页。'
        + '若改成视频/图片创意，清掉 Post ID、Object Story ID、Story ID，补 Video ID 或 Image Hash 和落地链接；'
        + '改图片还要清掉 Video ID，否则仍优先按视频建。');
    })();

    var stats = { rows: rows.length, usedRows: usedRows, campaigns: campaigns.length, adsets: 0, ads: 0, langs: 0 };

    /* 出价参数裁决：策略是系列级、参数是广告组级，必须等这一系列所有组都读完才知道能不能发。
       线上那条「Bid amount or bid constraints required」（subcode 2490487）就是这么来的：
       系列带 bid_strategy，广告组却一个参数都没带，Meta 把整组打回。

       缺参数时降级成 LOWEST_COST_WITHOUT_CAP（最低成本，不设上限）：广告能建、能投，
       只是没有出价上限的保护。比「建不出来」强得多，而且降级之后面板上能看见，
       用户想精确控价就补表里的 Bid Amount / ROAS 下限再来一遍。

       只要有一个广告组把参数给了，就不降级——那说明这是「有的组设了上限、有的没设」，
       属于 Meta 允许的配置（bid_amount 逐个组发，系列策略共用）。 */
    /* 降级裁决：CBO 与 ABO 分开处理（2026-11-27 逐组策略之后）。
         CBO —— 系列自己有预算，Meta 只认系列级那一个策略，所以还是一次裁决整系列；
         ABO —— 预算在广告组，每组各发各的策略，缺参数只该废掉那一组，
                以前拿系列策略一刀切、把整个系列的组都降成最低成本，
                等于把「只有一组没填金额」放大成「全系列没有出价上限」（codex 第 6 条）。 */
    campaigns.forEach(function (c) {
      var seriesStrat = String(c.bidStrategy || '');
      var cbo = !!c.dailyBudget;
      if (!cbo) {
        /* ABO：逐组。 */
        var downgradedSets = [];
        (c.adsets || []).forEach(function (s) {
          var st = String(s.bidStrategy || '');
          var nd = /(BID_CAP|COST_CAP)$/.test(st) ? 'amount' : /MIN_ROAS/.test(st) ? 'roas' : '';
          if (!nd) return;
          /* Min ROAS 的第二个硬条件：优化目标必须是 VALUE，否则一样 2490487 */
          if (nd === 'roas' && !/^(VALUE|ADVERTISER_SILOED_VALUE)$/.test(String(s.optimizationGoal || ''))) {
            s.bidStrategyOrigin = st;
            s.bidStrategy = 'LOWEST_COST_WITHOUT_CAP';
            s.bidDowngraded = 'roas-goal';
            s.bidNeed = '';
            s.bidAmount = 0;
            s.roasFloor = 0;
            downgradedSets.push({ set: s, why: 'roas-goal', from: st });
            return;
          }
          var have = nd === 'amount' ? s.bidAmount > 0 : s.roasFloor > 0;
          if (have) return;
          s.bidStrategyOrigin = st;
          s.bidStrategy = 'LOWEST_COST_WITHOUT_CAP';
          s.bidDowngraded = nd;
          s.bidNeed = '';
          /* 降级成最低成本后 bid_amount 反而不能再发：Meta 只允许 Bid cap / Cost cap 带它 */
          s.bidAmount = 0;
          s.roasFloor = 0;
          downgradedSets.push({ set: s, why: nd, from: st });
        });
        if (downgradedSets.length) {
          /* 同一系列里可能几种原因都有，按原因分组说清楚，别合成一句含糊的话。 */
          var byWhy = {};
          downgradedSets.forEach(function (x) { (byWhy[x.why] = byWhy[x.why] || []).push(x); });
          Object.keys(byWhy).forEach(function (why) {
            var list = byWhy[why];
            var names = list.map(function (x) { return x.set.name; }).slice(0, 3).join('、')
              + (list.length > 3 ? '…' : '');
            var froms = Array.from(new Set(list.map(function (x) { return x.from; })));
            if (why === 'roas-goal') {
              warnings.push('系列「' + c.name + '」里的 ' + list.length + ' 个广告组（' + names
                + '）用的是「最低 ROAS」，但优化目标不是「转化价值」（VALUE）。'
                + 'Meta 要求 ROAS 目标必须配 VALUE 优化，否则一样拒建（subcode 2490487 后半句说的就是这条），'
                + '这几组已按「最低成本」建，其余组不受影响。'
                + '要用 ROAS 就把这些行的 Optimization Goal 写成「VALUE_OPTIMIZATION」或「价值优化」再重建。');
              return;
            }
            var col = why === 'amount' ? 'Bid Amount' : 'ROAS 下限（Roas Average Floor 列）';
            warnings.push('系列「' + c.name + '」里有 ' + list.length + ' 个广告组（' + names + '）用的是「'
              + (why === 'amount' ? 'Bid cap / Cost cap' : '最低 ROAS') + '」，但表里的 ' + col + ' 是空的。'
              + 'Meta 缺这个参数会直接拒建（subcode 2490487），这几组已按「最低成本」建，'
              + '广告能投，只是没有' + (why === 'amount' ? '出价上限' : ' ROAS 目标') + '约束；其余组照常带上。'
              + '要精确控价就补上这一列再重建这几条。');
          });
        }
        return;
      }
      var strat = seriesStrat;
      var need = /(BID_CAP|COST_CAP)$/.test(strat) ? 'amount' : /MIN_ROAS/.test(strat) ? 'roas' : '';
      if (!need) return;

      /* Min ROAS 还有第二个硬条件：优化目标必须是 VALUE（转化价值）。
         Meta 的原文：「请在 bid_constraints 中提供 roas_average_floor，并使用优化目标：
         VALUE，或 ADVERTISER_SILOED_VALUE」。用 OFFSITE_CONVERSIONS 建等于白建。 */
      if (need === 'roas') {
        var notValue = (c.adsets || []).filter(function (s) {
          return !/^(VALUE|ADVERTISER_SILOED_VALUE)$/.test(String(s.optimizationGoal || ''));
        });
        if (notValue.length) {
          c.bidStrategyOrigin = strat;
          c.bidStrategy = 'LOWEST_COST_WITHOUT_CAP';
          c.bidDowngraded = 'roas-goal';
          c.adsets.forEach(function (s) { s.bidStrategy = c.bidStrategy; s.bidNeed = ''; s.bidAmount = 0; s.roasFloor = 0; });
          warnings.push('系列「' + c.name + '」用的是「最低 ROAS」，但广告组的优化目标不是「转化价值」（VALUE）'
            + '（现在是 ' + (notValue[0].optimizationGoal || '默认值') + '）。Meta 要求 ROAS 目标必须配 VALUE 优化，'
            + '否则一样拒建（subcode 2490487 后半句说的就是这条），已按「最低成本」建。'
            + '要用 ROAS 就把 Optimization Goal 列写成「VALUE_OPTIMIZATION」或「价值优化」再重建。');
          return;
        }
      }

      var good = (c.adsets || []).filter(function (s) {
        return need === 'amount' ? s.bidAmount > 0 : s.roasFloor > 0;
      });
      if (good.length) {
        /* 参数齐全，什么都不用做；有组缺参数就单独说一句，那一组不会带出价 */
        var lack = (c.adsets || []).filter(function (s) {
          return need === 'amount' ? !(s.bidAmount > 0) : !(s.roasFloor > 0);
        });
        if (lack.length) {
          warnings.push('系列「' + c.name + '」里有 ' + lack.length + ' 个广告组没填'
            + (need === 'amount' ? ' Bid Amount' : ' ROAS 下限')
            + '（' + lack.map(function (s) { return s.name; }).slice(0, 3).join('、')
            + (lack.length > 3 ? '…' : '') + '），这几组会按「最低成本」建，不带'
            + (need === 'amount' ? '出价上限' : ' ROAS 目标') + '；其余组照常带上。');
        }
        return;
      }
      c.bidStrategyOrigin = strat;
      c.bidStrategy = 'LOWEST_COST_WITHOUT_CAP';
      c.bidDowngraded = need;
      c.adsets.forEach(function (s) {
        s.bidStrategy = c.bidStrategy;
        s.bidNeed = '';
        /* 降级成最低成本后 bid_amount 反而不能再发：Meta 只允许 Bid cap / Cost cap 带它 */
        s.bidAmount = 0;
      });
      warnings.push('系列「' + c.name + '」用的是「' + (need === 'amount' ? 'Bid cap / Cost cap' : '最低 ROAS')
        + '」，但表里的 ' + (need === 'amount' ? 'Bid Amount' : 'ROAS 下限（Roas Average Floor 列）')
        + ' 整列都是空的。Meta 缺这个参数会直接拒建（subcode 2490487），已按「最低成本」建——'
        + '广告能投，只是没有' + (need === 'amount' ? '出价上限' : ' ROAS 目标') + '约束。'
        + '要精确控价就补上这一列再重建一次。');
    });

    /* 排期检查（2026-11-27 用户定口径「拆开」）：
         impossible —— 日期不存在（02/30）：这一组不许建，标记 skip，面板上要看得到；
         garbage    —— 一眼不是时间：当没填（startTime 已是空串），但必须报出来。
       以前两种情况都被 isoTime 静默吞成空串，用户以为排了期，实际没排；
       更糟的是 02/30 会被 Date 进位成 03/02，排期整体错一个月。 */
    campaigns.forEach(function (c) {
      (c.adsets || []).forEach(function (s) {
        var bad = [];
        if (s.startTimeState === 'impossible') bad.push(['start', s.startTimeRaw]);
        if (s.endTimeState === 'impossible') bad.push(['end', s.endTimeRaw]);
        if (bad.length) {
          s.skip = true;
          s.skipReason = '排期日期不存在（' + bad.map(function (x) { return x[1]; }).join(' / ')
            + '），这一组没有建。请把表里「Ad Set Time Start / Ad Set Time End」改成真实存在的日期'
            + '（比如 2 月只有 28 或 29 天）再重建这一组。';
          warnings.push('系列「' + c.name + '」的广告组「' + s.name + '」：' + s.skipReason);
        }
        var soft = [];
        if (s.startTimeState === 'garbage') soft.push(['开始', s.startTimeRaw]);
        if (s.endTimeState === 'garbage') soft.push(['结束', s.endTimeRaw]);
        if (soft.length) {
          warnings.push('系列「' + c.name + '」的广告组「' + s.name + '」的排期'
            + soft.map(function (x) { return '「' + x[0] + '」时间是「' + x[1] + '」'; }).join('、')
            + '，认不出是什么时间——这一项按「没填」建（不排期），广告会立即可以投放。'
            + '要按时上线就把这一列写成 11/26/2026 6:53:29 pm 这种，或者带时区的 2026-11-26T18:53:29-05:00。');
        }
      });
    });

    campaigns.forEach(function (c) {
      stats.adsets += c.adsets.length;
      c.adsets.forEach(function (s) {
        stats.ads += s.ads.length;
        s.ads.forEach(function (a) { stats.langs += a.languages.length; });
      });
    });

    /* 预填只看第一个广告组会漏：那个组恰好没写像素，整页就空着。
       扫全部广告组，只有一个不同的像素才预填；多个就让用户自己选。 */
    var allPixels = Object.create(null);
    var allPages = Object.create(null);
    campaigns.forEach(function (c) {
      (c.adsets || []).forEach(function (s) {
        if (s.pixelId) allPixels[s.pixelId] = 1;
        if (s.pageId) allPages[s.pageId] = 1;
      });
    });
    var pixelKeys = Object.keys(allPixels);
    var pageKeys = Object.keys(allPages);
    var first = campaigns[0] && campaigns[0].adsets[0];
    return {
      campaigns: campaigns,
      stats: stats,
      warnings: warnings,
      defaults: {
        pageId: (first && first.pageId) || '',
        pixelId: pixelKeys.length === 1 ? pixelKeys[0] : ((first && first.pixelId) || ''),
        beneficiary: (first && first.beneficiary) || '',
        payer: (first && first.payer) || '',
        specialAdCategories: (campaigns[0] && campaigns[0].specialAdCategories) || []
      }
    };
  }

  root.FBImportPlan = {
    buildPlan: buildPlan,
    stripId: stripId,
    hashOf: hashOf,
    postRef: postRef,
    cents: cents,
    optimizationGoalOf: optimizationGoalOf,
    billingEventOf: billingEventOf,
    attributionSpecOf: attributionSpecOf,
    specialCategories: specialCategories,
    regionalCategories: regionalCategories,
    gendersOf: gendersOf,
    idList: idList,
    isoTime: isoTime,
    timeStateOf: timeStateOf,
    adStatusOf: adStatusOf,
    platformsOf: platformsOf,
    LOCALE: LOCALE,
    OBJECTIVE: OBJECTIVE,
    BID_STRATEGY: BID_STRATEGY,
    CTA: CTA
  };
})(typeof window !== 'undefined' ? window : globalThis);
