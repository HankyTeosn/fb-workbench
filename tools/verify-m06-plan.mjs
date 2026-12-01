/* tools/verify-m06-plan.mjs — 「去标识符」的广告表 → 重建计划的纯逻辑测试
 *
 * 场景来源：跨户导入时用户会先清掉 Ad ID / Campaign ID，那种表走不了 adcopies，
 * 必须照表里的文案、语言位、定向、预算重建。这里验证解析结果对得上真表结构。
 *
 * 跑法：node tools/verify-m06-plan.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let fails = 0;
function check(name, ok, detail) {
  if (ok) { console.log('  ✓ ' + name); return; }
  fails++;
  console.log('  ✗ ' + name + (detail === undefined ? '' : '  ← ' + String(detail)));
}

/* plan.js 是纯函数，直接在 node 里挂到 globalThis */
const src = fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8');
new Function('globalThis', src)(globalThis);
const P = globalThis.FBImportPlan;

console.log('\n[1] 基础工具函数');
check('stripId 去掉 v:/o:/tp:/x: 前缀', P.stripId('v:1900000000000035') === '1900000000000035');
check('stripId 认纯数字', P.stripId('200000000000005') === '200000000000005');
check('stripId 认空值', P.stripId('') === '');
check('stripId 拒绝非 ID 文本', P.stripId('netflix.com') === '');
check('cents 元转分', P.cents('888') === 88800);
check('cents 带货币符号', P.cents('$13.01') === 1301);
check('cents 空值给 0', P.cents('') === 0);
/* FB 官方导出的 Image Hash 带账户前缀（<账户ID>:<hash>）。原样发给 Meta，
   创意会报 code 100；把整串截断又会丢掉 hash。只剥前缀。 */
check('hashOf 剥掉账户前缀', P.hashOf('1900000000000062:c3d4dae0af79b16b16730cbd5bdf9828')
  === 'c3d4dae0af79b16b16730cbd5bdf9828');
check('hashOf 纯 hash 原样保留', P.hashOf('c3d4dae0af79b16b16730cbd5bdf9828')
  === 'c3d4dae0af79b16b16730cbd5bdf9828');
check('hashOf 大写也归一成小写', P.hashOf('ABCDEF0123456789ABCDEF0123456789')
  === 'abcdef0123456789abcdef0123456789');
check('hashOf 空值给空串', P.hashOf('') === '' && P.hashOf(null) === '');

console.log('\n[1b] 竞价策略的官方写法都要认（认不出来就等于静默丢策略）');
{
  const HB = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Link', 'Campaign Bid Strategy', 'Bid Amount'];
  const rowB = (strat, amt) => {
    const r = new Array(HB.length).fill('');
    r[0] = 'B-' + strat; r[1] = '组'; r[2] = '广告'; r[3] = 'https://x.example.com/p';
    r[4] = strat; r[5] = amt;
    return r;
  };
  const one = (strat, amt) => {
    const p = P.buildPlan({ headers: HB, rows: [rowB(strat, amt)] }, {});
    return p.campaigns[0];
  };
  /* FB 官方导出「不设上限」写的是 Highest volume or value，不是 Meta 的枚举名。
     以前只查人话键，这一串查不到 → bidStrategy 空 → 面板上看不出策略被丢掉。 */
  check("'Highest volume or value'（FB 官方写法）→ LOWEST_COST_WITHOUT_CAP",
    one('Highest volume or value', '').bidStrategy === 'LOWEST_COST_WITHOUT_CAP',
    one('Highest volume or value', '').bidStrategy);
  check("'Highest volume' 也认",
    one('Highest volume', '').bidStrategy === 'LOWEST_COST_WITHOUT_CAP');
  check("'最高成交量' 也认",
    one('最高成交量', '').bidStrategy === 'LOWEST_COST_WITHOUT_CAP');
  check('「最高成交量」本来就不需要出价参数，不该降级也不该报 2490487', (() => {
    const p = P.buildPlan({ headers: HB, rows: [rowB('Highest volume or value', '')] }, {});
    return !p.campaigns[0].bidDowngraded && !p.warnings.some((w) => /2490487/.test(w));
  })());
  check("'Bid cap' 配上出价金额仍保住策略",
    (() => { const c = one('Bid cap', '2.5'); return c.bidStrategy === 'LOWEST_COST_WITH_BID_CAP' && !c.bidDowngraded; })(),
    one('Bid cap', '2.5').bidStrategy);

  /* 2026-11-30 用户表 khelo.xlsx：Campaign Bid Strategy 整列写「Cost per result goal」
     （Meta 后台「单次成效费用目标」的英文原文）。当时映射表里没有这个词 → 策略空 →
     系列不发 bid_strategy → Meta 默认按 LOWEST_COST_WITH_BID_CAP 建 →
     广告组不带 bid_amount → 100/1815857「缺少竞价金额」→ 整个系列一条组都建不出来。
     真机对照见 .tmp/20261130-khelo/（A~E 五组请求）。 */
  check("'Cost per result goal'（单次成效费用目标）→ COST_CAP",
    (() => { const c = one('Cost per result goal', '12'); return c.bidStrategy === 'COST_CAP'; })(),
    one('Cost per result goal', '12').bidStrategy);
  check("'Cost per result goal' 带金额时不降级",
    one('Cost per result goal', '12').bidDowngraded === undefined,
    String(one('Cost per result goal', '12').bidDowngraded));
  check("'单次成效费用目标' 中文写法也认",
    one('单次成效费用目标', '12').bidStrategy === 'COST_CAP');
  /* 金额空时不能让 COST_CAP 裸奔：Meta 回 2490487，整系列/整组被拒。
     ABO（预算在广告组）只废掉那一组，CBO（预算在系列）才整系列降级——两条路都要验。 */
  check("'Cost per result goal' 但金额空 → ABO 下这一组降级成最低成本",
    (() => {
      const c = one('Cost per result goal', '');
      const s0 = c.adsets[0];
      return s0.bidStrategy === 'LOWEST_COST_WITHOUT_CAP' && s0.bidDowngraded === 'amount' && s0.bidAmount === 0;
    })(),
    JSON.stringify(one('Cost per result goal', '').adsets[0].bidStrategy));
  check("'Cost per result goal' 但金额空 → CBO 下整系列降级成最低成本",
    (() => {
      const HC = HB.concat(['Campaign Daily Budget']);
      const r = new Array(HC.length).fill('');
      r[0] = 'CBO系列'; r[1] = '组'; r[2] = '广告'; r[3] = 'https://x.example.com/p';
      r[HB.indexOf('Campaign Bid Strategy')] = 'Cost per result goal';
      r[HB.indexOf('Bid Amount')] = '';
      r[HC.length - 1] = '200';
      const c = P.buildPlan({ headers: HC, rows: [r] }, {}).campaigns[0];
      return c.bidStrategy === 'LOWEST_COST_WITHOUT_CAP' && c.bidDowngraded === 'amount'
        && c.bidStrategyOrigin === 'COST_CAP';
    })(),
    'CBO 降级');

  /* FB 官方导出（也是 5ZZZ.xlsx 那种表）根本没有 Campaign Bid Strategy 列，
     只有 Ad Set Bid Strategy。以前整列策略被静默丢掉，建出来全是默认最低成本。 */
  const HAS = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Link', 'Ad Set Bid Strategy', 'Bid Amount'];
  const rowAS = (strat, amt) => {
    const r = new Array(HAS.length).fill('');
    r[0] = 'AS系列'; r[1] = '组'; r[2] = '广告'; r[3] = 'https://x.example.com/p';
    r[4] = strat; r[5] = amt;
    return r;
  };
  const asPlan = P.buildPlan({ headers: HAS, rows: [rowAS('Bid cap', '2.5')] }, {});
  check('没有 Campaign Bid Strategy 列时按 Ad Set Bid Strategy 读策略',
    asPlan.campaigns[0].bidStrategy === 'LOWEST_COST_WITH_BID_CAP', asPlan.campaigns[0].bidStrategy);
  check('组级列当系列级用要说一句（同系列不同组会只取第一行）',
    asPlan.warnings.some((w) => /Ad Set Bid Strategy/.test(w) && /系列级/.test(w)),
    JSON.stringify(asPlan.warnings));
  check('广告组也带上这个策略（ABO 下要发到组上）',
    asPlan.campaigns[0].adsets[0].bidStrategy === 'LOWEST_COST_WITH_BID_CAP');
  const emptyAS = P.buildPlan({ headers: HAS, rows: [rowAS('', '')] }, {});
  check('两列都空时不凭 Ad Set 列编出策略', emptyAS.campaigns[0].bidStrategy === '', emptyAS.campaigns[0].bidStrategy);
}

console.log('\n[1b] 三层状态按表复原（系列 / 广告组 / 广告）');
{
  /* 用户要求「最大程度复原原表」。官方导出的表本来就有 Campaign Status /
     Ad Set Run Status / Ad Status 三列，以前一列都没读：系列写死 PAUSED、
     组和广告一起看面板开关，建出来跟原表不是一回事（2026-11-27）。 */
  const HS = [
    'Campaign Name', 'Campaign Status', 'Campaign Objective',
    'Ad Set Name', 'Ad Set Run Status', 'Ad Name', 'Ad Status',
    'Link Object ID', 'Optimized Conversion Tracking Pixels', 'Link', 'Countries',
    'Default Language', 'Title', 'Body', 'Video ID',
  ];
  const mk = (camp, set, ad) => [
    'S1', camp, 'Outcome Sales',
    '组1', set, '广告1', ad,
    'o:190000000000006', 'tp:200000000000005', 'https://x.example.com/p', 'BR',
    'Latvian', '标题', '正文', 'v:1900000000000035',
  ];
  const mine = (camp, set, ad) => {
    const pl = P.buildPlan({ headers: HS, rows: [mk(camp, set, ad)] }, {});
    const c = pl.campaigns[0], s0 = c.adsets[0], a = s0.ads[0];
    return { c: c.status, s: s0.status, a: a.status, w: pl.warnings };
  };

  let r = mine('ACTIVE', 'ACTIVE', 'ACTIVE');
  check('三列都写 ACTIVE → 三层全 ACTIVE', r.c === 'ACTIVE' && r.s === 'ACTIVE' && r.a === 'ACTIVE',
    JSON.stringify([r.c, r.s, r.a]));
  r = mine('PAUSED', 'ACTIVE', 'ACTIVE');
  check('系列 PAUSED、组和广告 ACTIVE → 各按各的',
    r.c === 'PAUSED' && r.s === 'ACTIVE' && r.a === 'ACTIVE', JSON.stringify([r.c, r.s, r.a]));
  r = mine('PAUSED', 'PAUSED', 'PAUSED');
  check('三列都写 PAUSED → 三层全 PAUSED', r.c === 'PAUSED' && r.s === 'PAUSED' && r.a === 'PAUSED',
    JSON.stringify([r.c, r.s, r.a]));
  r = mine('', '', '');
  check('三列都空 → 系列 PAUSED（不替用户上线）、组和广告留空交给面板',
    r.c === 'PAUSED' && r.s === '' && r.a === '', JSON.stringify([r.c, r.s, r.a]));
  check('三列都空时不刷状态告警', !r.w.some((x) => /状态/.test(x)), JSON.stringify(r.w.slice(0, 2)));
  r = mine('ARCHIVED', '', '');
  check('认不出的系列状态 → 回落 PAUSED（不猜 ACTIVE）', r.c === 'PAUSED', r.c);
  check('认不出的系列状态要告警（不静默改写原表）',
    r.w.some((x) => /Campaign Status/.test(x)), JSON.stringify(r.w.slice(0, 2)));
  r = mine('', 'ARCHIVED', '');
  check('认不出的组状态 → 留空并告警', r.s === '' && r.w.some((x) => /Ad Set Run Status/.test(x)),
    JSON.stringify([r.s, r.w.slice(0, 2)]));
  r = mine('', '', 'ARCHIVED');
  check('认不出的广告状态 → 留空并告警', r.a === '' && r.w.some((x) => /Ad Status/.test(x)),
    JSON.stringify([r.a, r.w.slice(0, 2)]));
  r = mine('', '投放中', '已暂停');
  check('中文状态也认（投放中 / 已暂停）', r.s === 'ACTIVE' && r.a === 'PAUSED',
    JSON.stringify([r.s, r.a]));

  /* 直接测这个翻译器本身：它是三条状态列唯一的口径，认错一个词就会静默改表。 */
  const st = P.adStatusOf;
  check('adStatusOf 认得官方几个写法',
    st('ACTIVE', '') === 'ACTIVE' && st('PAUSED', '') === 'PAUSED'
    && st('active', '') === 'ACTIVE' && st(' PAUSED ', '') === 'PAUSED'
    && st('enabled', '') === 'ACTIVE' && st('disabled', '') === 'PAUSED');
  check('adStatusOf 空值走缺省', st('', 'PAUSED') === 'PAUSED' && st(null, 'ACTIVE') === 'ACTIVE');
  check('adStatusOf 认不出也走缺省（不猜 ACTIVE）',
    st('ARCHIVED', '') === '' && st('随便写点什么', 'PAUSED') === 'PAUSED');
}

console.log('\n[2] 真表结构：8 系列 × 7 广告，每条 10 个语言位');
const H = [
  'Campaign Name', 'Campaign Status', 'Campaign Objective', 'Campaign Daily Budget', 'Campaign Bid Strategy',
  'Ad Set Name', 'Optimization Goal', 'Billing Event', 'Bid Amount', 'Optimized Event',
  'Link Object ID', 'Optimized Conversion Tracking Pixels', 'Link', 'Countries', 'Age Min', 'Age Max',
  'Ad Name', 'Default Language', 'Additional Language 1', 'Additional Language 2',
  'Title', 'Additional Title 1', 'Additional Title 2',
  'Body', 'Additional Body 1', 'Additional Body 2',
  'Display Link', 'Link Description', 'Call to Action', 'Video ID', 'Permalink',
];
function mkRow(ci, ai) {
  return [
    '39V-17016117-FB-PWA-4 - 多语言' + (ci ? '（' + (ci + 1) + '）' : ''),
    'PAUSED', 'Outcome Sales', '888', 'Bid cap',
    '新销量广告组', 'OFFSITE_CONVERSIONS', 'IMPRESSIONS', '13.01', 'PURCHASE',
    'o:190000000000006', 'tp:200000000000005', 'https://www.netflix.com/', 'BR', '18', '65',
    '新销量广告' + (ai ? '（' + (ai + 1) + '）' : ''),
    'Latvian', 'Danish', 'Chinese (Simplified)',
    'Nakts ķiršu ziedu līgums', 'Pagten om de natblomstrende', '夜樱の契约',
    'Kādā vecā templī...', 'I et gammelt tempel...', '在这座城市的古寺里...',
    'netflix.com', '⭐⭐⭐⭐⭐', 'DOWNLOAD', 'v:1900000000000035',
    /* 每行都带一个能解析出视频号的 Permalink：真表里这一列是第二来源，
       缺了就该被告警（那是另一条用例的事），这里给全，别让「没有孤儿警告」被它顶红。 */
    'https://www.facebook.com/100000000000001/videos/1900000000000035',
  ];
}
const rows = [];
for (let c = 0; c < 8; c++) for (let a = 0; a < 7; a++) rows.push(mkRow(c, a));

const plan = P.buildPlan({ headers: H, rows }, {});
check('8 个系列', plan.stats.campaigns === 8, plan.stats.campaigns);
check('每个系列 7 条广告', plan.campaigns.every((c) => c.adsets.reduce((n, s) => n + s.ads.length, 0) === 7), plan.campaigns.map((c) => c.adsets.length).join(','));
check('8 个广告组（同名的 7 条广告并在一个广告组里）', plan.stats.adsets === 8, plan.stats.adsets);
check('56 条广告', plan.stats.ads === 56, plan.stats.ads);
check('168 个语言位', plan.stats.langs === 168, plan.stats.langs);
check('没有孤儿警告', plan.warnings.length === 0, JSON.stringify(plan.warnings.slice(0, 2)));

const c0 = plan.campaigns[0];
check('系列名保留原文', c0.name === '39V-17016117-FB-PWA-4 - 多语言', c0.name);
check('目标映射 Outcome Sales → OUTCOME_SALES', c0.objective === 'OUTCOME_SALES', c0.objective);
check('预算 888 → 88800 分', c0.dailyBudget === 88800, c0.dailyBudget);
check('竞价策略 Bid cap → LOWEST_COST_WITH_BID_CAP', c0.bidStrategy === 'LOWEST_COST_WITH_BID_CAP', c0.bidStrategy);

const s0 = c0.adsets[0];
check('国家码大写数组', JSON.stringify(s0.countries) === '["BR"]', JSON.stringify(s0.countries));
check('年龄 18–65', s0.ageMin === 18 && s0.ageMax === 65, s0.ageMin + '-' + s0.ageMax);
check('主页 ID 从 o: 剥出来', s0.pageId === '190000000000006', s0.pageId);
check('像素 ID 从 tp: 剥出来', s0.pixelId === '200000000000005', s0.pixelId);
check('事件 PURCHASE', s0.event === 'PURCHASE', s0.event);

const a0 = s0.ads[0];
check('广告 3 个语言位', a0.languages.length === 3, a0.languages.length);
check('Latvian → lv_LV', a0.languages[0].locale === 'lv_LV', a0.languages[0].locale);
check('Danish → da_DK', a0.languages[1].locale === 'da_DK', a0.languages[1].locale);
check('Chinese (Simplified) → zh_CN', a0.languages[2].locale === 'zh_CN', a0.languages[2].locale);
check('每条语言带自己的标题', a0.languages[1].title === 'Pagten om de natblomstrende', a0.languages[1].title);
check('第一条语言的正文没串位', /Kādā vecā templī/.test(a0.languages[0].body));
check('CTA 认 DOWNLOAD', a0.cta === 'DOWNLOAD', a0.cta);
check('视频 ID 去掉 v: 前缀', a0.videoId === '1900000000000035', a0.videoId);

console.log('\n[3] 覆盖值优先：面板填了就是显式指定，留空才按行取');
const plan2 = P.buildPlan({ headers: H, rows }, { pageId: '999888777666', pixelId: '111222333444' });
check('主页 ID 用覆盖值', plan2.campaigns[0].adsets[0].pageId === '999888777666',
  plan2.campaigns[0].adsets[0].pageId);
check('像素 ID 用覆盖值', plan2.campaigns[0].adsets[0].pixelId === '111222333444',
  plan2.campaigns[0].adsets[0].pixelId);
/* 覆盖值也要落到每条广告自己身上，不然创意还是组默认 */
check('广告跟着用覆盖的主页', plan2.campaigns[0].adsets[0].ads[0].pageId === '999888777666',
  plan2.campaigns[0].adsets[0].ads[0].pageId);
check('不填覆盖值时按行取主页', plan.campaigns[0].adsets[0].ads[0].pageId === '190000000000006',
  plan.campaigns[0].adsets[0].ads[0].pageId);
check('默认值也从表里带出来', plan.defaults.pageId === '190000000000006', plan.defaults.pageId);

console.log('\n[4] 缺语言 / 缺视频 / 没认出目标时的兜底');
const bad = [
  ['C', 'PAUSED', 'Outcome Traffic', '', '', 'S', '', '', '', '', '', '', 'https://a.com/', 'US', '', '',
    'A', 'Klingon', '', '', 'T', '', '', 'B', '', '', '', '', 'NOT_A_CTA', ''],
];
const plan3 = P.buildPlan({ headers: H, rows: bad }, {});
check('陌生语言不会让整条报废', plan3.warnings.some((w) => /Klingon/.test(w)) && plan3.stats.ads === 1, JSON.stringify(plan3.warnings));
check('缺素材时警告说清差哪一列', plan3.warnings.some((w) => /认不出创意形态/.test(w)), JSON.stringify(plan3.warnings));

const noObj = [['C2', 'PAUSED', 'Whatever New Thing', '', '', 'S', '', '', '', '', '', '', 'https://a.com/', 'US', '', '',
  'A2', 'English (US)', '', '', 'T', '', '', 'B', '', '', '', '', 'LEARN_MORE', 'v:1234567']];
const plan4 = P.buildPlan({ headers: H, rows: noObj }, {});
check('没认出的目标按 OUTCOME_SALES 兜底', plan4.campaigns[0].objective === 'OUTCOME_SALES', plan4.campaigns[0].objective);
check('兜底时给警告', plan4.warnings.some((w) => /投放目标/.test(w)), JSON.stringify(plan4.warnings));
check('单语言广告也能建', plan4.stats.ads === 1 && plan4.campaigns[0].adsets[0].ads[0].languages.length === 1);
console.log('\n[4c] 语言位细节');
{
  /* 同一个认不出的语种，两条广告都说一遍 → 警告只能出现一次（面板会被刷屏） */
  const HL = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language', 'Additional Language 1',
    'Title', 'Body', 'Link', 'Video ID'];
  const r1 = ['C', 'S', 'A1', 'Klingon', 'Klingon', 'T', 'B', 'https://a.com/', 'v:1234567'];
  const r2 = ['C', 'S', 'A2', 'Klingon', 'Klingon', 'T', 'B', 'https://a.com/', 'v:1234567'];
  const pL = P.buildPlan({ headers: HL, rows: [r1, r2] }, {});
  const kl = pL.warnings.filter((w) => /Klingon/.test(w));
  check('同一个认不出的语种只警告一次（两条广告不刷两遍）', kl.length === 1, JSON.stringify(pL.warnings));
  check('警告里说明这一位会被跳过', /跳过/.test(kl[0] || ''), kl[0]);
  check('认不出的语言位被跳过，广告仍然建', pL.stats.ads === 2, pL.stats.ads);

  /* Esperanto 在 Meta 那边有 adlocale 57，是个特例分支 */
  const pE = P.buildPlan({ headers: HL, rows: [['C', 'S', 'A', 'Esperanto', '', 'T', 'B', 'https://a.com/', 'v:1234567']] }, {});
  const eLang = pE.campaigns[0].adsets[0].ads[0].languages[0];
  check('Esperanto 走特例给 localeId 57', eLang && eLang.localeId === 57, JSON.stringify(eLang));

  /* 老导出器把图片 hash 写在 Additional Image Hash N，要兼容 */
  const HI = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language', 'Additional Language 1',
    'Image Hash', 'Additional Image Hash 1', 'Additional Image 1 Hash',
    'Title', 'Body', 'Link'];
  const pH = P.buildPlan({ headers: HI, rows: [['C', 'S', 'A', 'English (US)', 'Danish', 'h-default', 'h-old-order', 'h-new-order', 'T', 'B', 'https://a.com/']] }, {});
  const hAd = pH.campaigns[0].adsets[0].ads[0];
  check('默认语言位用 Image Hash', hAd.languages[0].imageHash === 'h-default', JSON.stringify(hAd.languages[0].imageHash));
  check('第 1 位认 Additional Image 1 Hash（新顺序）', hAd.languages[1] && hAd.languages[1].imageHash === 'h-new-order', JSON.stringify(hAd.languages[1] && hAd.languages[1].imageHash));

  const pH2 = P.buildPlan({ headers: ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language',
    'Image Hash', 'Additional Image Hash 1', 'Additional Language 1',
    'Title', 'Body', 'Link'], rows: [['C', 'S', 'A', 'English (US)', 'h-default', 'h-old', 'Danish', 'T', 'B', 'https://a.com/']] }, {});
  const hAd2 = pH2.campaigns[0].adsets[0].ads[0];
  check('第 1 位认 Additional Image Hash 1（老导出器顺序）', hAd2.languages[1] && hAd2.languages[1].imageHash === 'h-old', JSON.stringify(hAd2.languages[1] && hAd2.languages[1].imageHash));
}

console.log('\n[4b] 广告主 / 付款方从表里带出来');
const H2 = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Beneficiary', 'Payer', 'Default Language', 'Title', 'Body', 'Link', 'Video ID'];
const planB = P.buildPlan({ headers: H2, rows: [['C1', 'S1', 'A1', 'Phung Thi Hue', 'Phung Thi Hue', 'Vietnamese', 'T', 'B', 'https://x.test/', 'v:123']] }, {});
const setB = planB.campaigns[0].adsets[0];
check('广告组带出 beneficiary', setB.beneficiary === 'Phung Thi Hue', setB.beneficiary);
check('广告组带出 payer', setB.payer === 'Phung Thi Hue', setB.payer);
check('defaults 里也有', planB.defaults.beneficiary === 'Phung Thi Hue', planB.defaults.beneficiary);
const planC = P.buildPlan({ headers: H2, rows: [['C1', 'S1', 'A1', '表里的', '表里的', 'Vietnamese', 'T', 'B', 'https://x.test/', 'v:123']] }, { beneficiary: '输入的', payer: '输入的' });
check('输入框的值优先于表里', planC.campaigns[0].adsets[0].beneficiary === '输入的', planC.campaigns[0].adsets[0].beneficiary);

console.log('\n[5] 真文件（存在就验，不存在跳过）');
const real = process.env.M06_XLSX || '';
if (fs.existsSync(real)) {
  const eng = path.join(ROOT, '01', 'lib', 'engine');
  new Function(fs.readFileSync(path.join(eng, '00-ns.js'), 'utf8'))();
  new Function(fs.readFileSync(path.join(eng, '40-xlsx.js'), 'utf8'))();
  const parsed = await globalThis.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(real)));
  const rp = P.buildPlan(parsed, {});
  check('真文件 8 个系列', rp.stats.campaigns === 8, rp.stats.campaigns);
  check('真文件 56 条广告', rp.stats.ads === 56, rp.stats.ads);
  check('真文件 560 个语言位', rp.stats.langs === 560, rp.stats.langs);
  check('真文件主页 ID 剥出来了', rp.defaults.pageId === '190000000000006', rp.defaults.pageId);
  check('真文件像素 ID 剥出来了', rp.defaults.pixelId === '200000000000005', rp.defaults.pixelId);
  check('真文件没有陌生语言', !rp.warnings.some((w) => /locale/.test(w)), JSON.stringify(rp.warnings.slice(0, 3)));
} else {
  console.log('  · 跳过（本机没有 ' + real + '）');
}

console.log('\n[6] 创意的实现约束（源码守护，防止回退成单语言）');
const contentSrc = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');
check('有 creativeBodies 拆分函数', /function creativeBodies\s*\(/.test(contentSrc));
check('不再按 5 个语言位拆广告', !/i \+= 5\b(?!\d)/.test(contentSrc));
// 语言 ID、默认规则、素材标签、同组多广告及真实工作簿由
// verify-m06-creative.mjs 执行真实生产函数验证，不用源码字符串固化旧协议。
check('不再偷偷退成单语言', !/已退成单语言/.test(contentSrc));
check('多语言创意必须挂视频', /多语言创意必须挂在视频上/.test(contentSrc));
check('建组带广告主公示（regional_regulation_identities）', /regional_regulation_identities/.test(contentSrc) && /universal_beneficiary/.test(contentSrc) && /universal_payer/.test(contentSrc));
check('广告带多广告主开关（创意上的 contextual_multi_ads）', /contextual_multi_ads/.test(contentSrc) && !/multi_advertiser_ads/.test(contentSrc));
check('有广告主候选接口（advertisers）', /case 'advertisers'/.test(contentSrc));
check('候选失败原因带回界面（out.debug）', /out\.debug\.push/.test(contentSrc));
// 公示候选的来源、分页与提交值由 verify-m06-advertisers.mjs 执行真实流程验证。

console.log('\n[7] 特殊广告类别（金融/信贷必须如实声明，不能硬编码 NONE）');
check('中文金融 → FINANCIAL_PRODUCTS_SERVICES', JSON.stringify(P.specialCategories('金融产品和服务')) === '["FINANCIAL_PRODUCTS_SERVICES"]');
check('英文 Credit → CREDIT', JSON.stringify(P.specialCategories('Credit')) === '["CREDIT"]');
check('多值逗号分隔', JSON.stringify(P.specialCategories('Housing, Employment')) === '["HOUSING","EMPLOYMENT"]');
check('中文顿号分隔', JSON.stringify(P.specialCategories('信贷、住房')) === '["CREDIT","HOUSING"]');
check('None → NONE', JSON.stringify(P.specialCategories('None')) === '["NONE"]');
check('空值 → 空数组（由内容侧回落 NONE）', P.specialCategories('').length === 0);
check('认不出的值 → 空数组', P.specialCategories('something else').length === 0);

const HCAT = ['Campaign Name', 'Special Ad Categories', 'Campaign Daily Budget', 'Campaign Bid Strategy',
  'Ad Set Name', 'Optimization Goal', 'Billing Event', 'Link Object ID', 'Optimized Conversion Tracking Pixels',
  'Link', 'Countries', 'Age Min', 'Age Max', 'Ad Name', 'Default Language', 'Title', 'Body', 'Video ID', 'Call to Action'];
const rowCat = ['金融系列', '金融产品和服务', '500', 'Bid cap', '组A', 'OFFSITE_CONVERSIONS', 'IMPRESSIONS',
  'o:190000000000006', 'tp:200000000000005', 'https://example.test/', 'TW', '18', '65',
  '广告A', 'Chinese (Traditional)', '標題', '文案', 'v:1900000000000035', 'LEARN_MORE'];
const rpCat = P.buildPlan({ headers: HCAT, rows: [rowCat] }, {});
check('表里写了金融 → 系列带 FINANCIAL_PRODUCTS_SERVICES', (rpCat.campaigns[0].specialAdCategories || []).join(',') === 'FINANCIAL_PRODUCTS_SERVICES',
  JSON.stringify(rpCat.campaigns[0].specialAdCategories));
check('defaults 也带出特殊类别', (rpCat.defaults.specialAdCategories || []).join(',') === 'FINANCIAL_PRODUCTS_SERVICES');
check('系列预算仍是元转分', rpCat.campaigns[0].dailyBudget === 50000, rpCat.campaigns[0].dailyBudget);
/* Bid cap / Cost cap 缺 Bid Amount 时不能只喊一句「Meta 会拒」就照发：
   那样每次重建都被 subcode 2490487 整组打回。正确动作是降级成最低成本，广告照样能建。 */
check('Bid cap 但表里没有 Bid Amount → 降级成最低成本',
  rpCat.campaigns[0].bidStrategy === 'LOWEST_COST_WITHOUT_CAP', rpCat.campaigns[0].bidStrategy);
check('降级时记住原来的策略', rpCat.campaigns[0].bidStrategyOrigin === 'LOWEST_COST_WITH_BID_CAP',
  rpCat.campaigns[0].bidStrategyOrigin);
check('降级原因标成缺出价', rpCat.campaigns[0].bidDowngraded === 'amount', rpCat.campaigns[0].bidDowngraded);
check('广告组跟着降级，且不再发 bid_amount',
  rpCat.campaigns[0].adsets[0].bidStrategy === 'LOWEST_COST_WITHOUT_CAP' && rpCat.campaigns[0].adsets[0].bidAmount === 0,
  rpCat.campaigns[0].adsets[0].bidStrategy + '/' + rpCat.campaigns[0].adsets[0].bidAmount);
check('警告里说清为什么降级（带 subcode）',
  rpCat.warnings.some((w) => /2490487/.test(w) && /最低成本/.test(w)), JSON.stringify(rpCat.warnings));

const HCAT2 = HCAT.concat(['Bid Amount']);
const rpBid = P.buildPlan({ headers: HCAT2, rows: [rowCat.concat(['13.01'])] }, {});
check('补上 Bid Amount 就不再报缺出价', !rpBid.warnings.some((w) => /2490487/.test(w)), JSON.stringify(rpBid.warnings));
check('补上 Bid Amount 就保住 Bid cap，不降级',
  rpBid.campaigns[0].bidStrategy === 'LOWEST_COST_WITH_BID_CAP' && !rpBid.campaigns[0].bidDowngraded,
  rpBid.campaigns[0].bidStrategy);
check('出价按分转', rpBid.campaigns[0].adsets[0].bidAmount === 1301, rpBid.campaigns[0].adsets[0].bidAmount);
check('广告组 bidNeed 标成缺额度', rpBid.campaigns[0].adsets[0].bidNeed === 'amount',
  rpBid.campaigns[0].adsets[0].bidNeed);

const rowCat3 = rowCat.slice();
rowCat3[1] = '理财推广';   /* 认不出的中文写法 */
const rpCat3 = P.buildPlan({ headers: HCAT, rows: [rowCat3] }, {});
check('认不出的类别不瞎猜，回落空数组', (rpCat3.campaigns[0].specialAdCategories || []).length === 0);
check('认不出的类别给警告', rpCat3.warnings.some((w) => /特殊广告类别/.test(w)), JSON.stringify(rpCat3.warnings));

const rowCat4 = rowCat.slice();
rowCat4[1] = '';
const rpCat4 = P.buildPlan({ headers: HCAT, rows: [rowCat4] }, {});
check('没写这一列不报警告', !rpCat4.warnings.some((w) => /特殊广告类别/.test(w)));

console.log('\n[8] 建系列/建组参数（源码守护）');
check('系列按计划写 special_ad_categories', /special_ad_categories:\s*j\(\(camp\.specialAdCategories/.test(contentSrc));
/* Meta 只允许「有系列预算」的系列挂 bid_strategy；ABO（预算在广告组）下挂系列上就是
   subcode 1885737。所以判据不能写成「系列有策略就不在组里发」，得写成「只有 CBO 才由系列发」。 */
check('CBO 时广告组不再与系列重复 bid_strategy', /const cbo = !!camp\.dailyBudget;/.test(contentSrc)
  && /if \(cbo\) cBody\.bid_strategy = camp\.bidStrategy \|\| 'LOWEST_COST_WITHOUT_CAP';/.test(contentSrc));
/* 2026-11-30 真机（act_900000000000026）：CBO 系列不发 bid_strategy 时，Meta 的默认是
   LOWEST_COST_WITH_BID_CAP，不是「最高成交量」。它一转成竞价上限，广告组就必须带
   bid_amount；而「系列没策略 ⇒ 组也不带金额」→ 整组被 100/1815857 打回，
   一个系列一条组都建不出来。所以 CBO 下必须显式表态，不能把字段留空交给 Meta 选。 */
check('CBO 没策略时显式发最低成本（不留空让 Meta 选成竞价上限）',
  /if \(cbo\) cBody\.bid_strategy = camp\.bidStrategy \|\| 'LOWEST_COST_WITHOUT_CAP';/.test(contentSrc));
check('ABO（预算在广告组）时策略必须发到广告组',
  /if \(!cbo\) sBody\.bid_strategy = set\.bidStrategy \|\| 'LOWEST_COST_WITHOUT_CAP';/.test(contentSrc));
/* 实测三个户：ABO 广告组不给 bid_strategy 一律 100/2490487。所以「表里两列都空」不能等于
   「不发这个字段」，必须兜一个最低成本，否则整组被拒而面板上一句提示都没有。 */
check('表里没填策略时兜一个最低成本（不给就 2490487）',
  /set\.bidStrategy \|\| 'LOWEST_COST_WITHOUT_CAP'/.test(contentSrc));
check('广告组带 bid_constraints（ROAS 目标只认这个字段）', /bid_constraints/.test(contentSrc) && /roas_average_floor/.test(contentSrc));
check('bid_constraints 只在该组需要 ROAS 时才发（别的策略发了会被拒）',
  /set\.bidNeed === 'roas' && set\.roasFloor/.test(contentSrc));
/* FB 导出的 Image Hash 带 <账户ID>: 前缀。三处取值口子（语言位、补齐位、广告主对象）
   都得走 hashOf，漏一处那一路就会把带前缀的串发出去，图片创意必被拒。 */
check('Image Hash 三处取值都剥了账户前缀', (src.match(/hashOf\(/g) || []).length >= 4
  && /var imageHash = hashOf\(/.test(src)
  && /imageHash: hashOf\(cell\(row, idx, 'Image Hash'\)\)/.test(src)
  && /var imgHash = hashOf\(/.test(src));

console.log('\n[9] 广告组的定向 / 预算 / 排期 / 素材（真表里最容易丢的几列）');
const HT = ['Campaign Name', 'Campaign Objective', 'Campaign Daily Budget', 'Campaign Bid Strategy',
  'Ad Set Name', 'Optimization Goal', 'Billing Event', 'Bid Amount', 'Optimized Event',
  'Link Object ID', 'Optimized Conversion Tracking Pixels', 'Link', 'Countries', 'Age Min', 'Age Max',
  'Gender', 'Publisher Platforms', 'Facebook Positions', 'Instagram Positions', 'Device Platforms',
  'Custom Audiences', 'Excluded Custom Audiences', 'Ad Set Daily Budget', 'Ad Set Lifetime Budget',
  'Ad Set Time Start', 'Ad Set Time End', 'Ad Name', 'Default Language', 'Title', 'Body', 'Video ID',
  'Image Hash', 'Call to Action'];
function rowT(over) {
  const base = {
    'Campaign Name': '系列T', 'Campaign Objective': 'Outcome sales', 'Campaign Daily Budget': '',
    'Campaign Bid Strategy': '', 'Ad Set Name': '组T', 'Optimization Goal': 'OFFSITE_CONVERSIONS',
    'Billing Event': 'IMPRESSIONS', 'Bid Amount': '', 'Optimized Event': 'PURCHASE',
    'Link Object ID': 'o:190000000000006', 'Optimized Conversion Tracking Pixels': 'tp:200000000000005',
    'Link': 'https://example.test/', 'Countries': 'TW, HK', 'Age Min': '23', 'Age Max': '50',
    'Gender': 'Women', 'Publisher Platforms': 'Facebook, Instagram',
    'Facebook Positions': 'feed, story', 'Instagram Positions': 'stream', 'Device Platforms': 'Mobile',
    'Custom Audiences': '123456789, 987654321', 'Excluded Custom Audiences': '555555555',
    'Ad Set Daily Budget': '120.5', 'Ad Set Lifetime Budget': '', 'Ad Set Time Start': '',
    'Ad Set Time End': '', 'Ad Name': '广告T', 'Default Language': 'English', 'Title': 'T',
    'Body': 'B', 'Video ID': 'v:1001', 'Image Hash': '', 'Call to Action': 'LEARN_MORE',
  };
  Object.assign(base, over || {});
  return HT.map((h) => base[h] == null ? '' : base[h]);
}
const rpT = P.buildPlan({ headers: HT, rows: [rowT()] }, {});
const setT = rpT.campaigns[0].adsets[0];
check('国家按逗号拆成数组', setT.countries.join(',') === 'TW,HK', JSON.stringify(setT.countries));
check('性别 Women → [2]', JSON.stringify(setT.genders) === '[2]', JSON.stringify(setT.genders));
check('Gender=All 不限制', JSON.stringify(P.buildPlan({ headers: HT, rows: [rowT({ Gender: 'All' })] }, {}).campaigns[0].adsets[0].genders) === '[]');
check('渠道读 Publisher Platforms', setT.platforms.join(',') === 'facebook,instagram', JSON.stringify(setT.platforms));
check('Facebook 位次单独保留', setT.facebookPositions.join(',') === 'feed,story', JSON.stringify(setT.facebookPositions));
check('Instagram 位次单独保留', setT.instagramPositions.join(',') === 'stream', JSON.stringify(setT.instagramPositions));
check('设备平台归一成 mobile', setT.devices.join(',') === 'mobile', JSON.stringify(setT.devices));
check('自定义受众提取成 ID 数组', setT.customAudiences.join(',') === '123456789,987654321', JSON.stringify(setT.customAudiences));
check('排除受众提取成 ID 数组', setT.excludedAudiences.join(',') === '555555555', JSON.stringify(setT.excludedAudiences));
check('广告组日预算元转分', setT.dailyBudget === 12050, setT.dailyBudget);
check('广告组有预算、系列没预算 → 保留', rpT.campaigns[0].dailyBudget === 0);

const rpCbo = P.buildPlan({ headers: HT, rows: [rowT({ 'Campaign Daily Budget': '800' })] }, {});
check('系列已设 CBO → 广告组预算清空', rpCbo.campaigns[0].adsets[0].dailyBudget === 0);
check('CBO 覆盖给警告', rpCbo.warnings.some((w) => /CBO/.test(w)), JSON.stringify(rpCbo.warnings));

const rpLife = P.buildPlan({ headers: HT, rows: [rowT({ 'Ad Set Daily Budget': '', 'Ad Set Lifetime Budget': '2000', 'Ad Set Time End': '12/31/2026 11:59:00 pm' })] }, {});
check('终身预算读出来', rpLife.campaigns[0].adsets[0].lifetimeBudget === 200000);
check('结束时间转成 ISO', /^2026-12-31T/.test(rpLife.campaigns[0].adsets[0].endTime), rpLife.campaigns[0].adsets[0].endTime);

check('美式时间转 ISO', /^2026-11-04T/.test(P.isoTime('11/04/2026 4:15:46 pm')), P.isoTime('11/04/2026 4:15:46 pm'));
check('认不出的时间给空串，不传垃圾', P.isoTime('下周一开始') === '');

const rpNoC = P.buildPlan({ headers: HT.filter((h) => h !== 'Countries'), rows: [HT.filter((h) => h !== 'Countries').map((h) => rowT()[HT.indexOf(h)])] }, {});
check('没有 Countries 列 → 回落 US 并警告', rpNoC.campaigns[0].adsets[0].countries.join(',') === 'US' && rpNoC.warnings.some((w) => /Countries/.test(w)), JSON.stringify(rpNoC.warnings));
check('多行只警告一次 Countries', rpNoC.warnings.filter((w) => /Countries/.test(w)).length === 1);

const rpImg = P.buildPlan({ headers: HT, rows: [rowT({ 'Video ID': '', 'Image Hash': 'hash001' })] }, {});
check('图片 hash 写进广告对象', rpImg.campaigns[0].adsets[0].ads[0].imageHash === 'hash001');
check('有图片 hash 不再报「创意建不出来」', !rpImg.warnings.some((w) => /图片 hash/.test(w)), JSON.stringify(rpImg.warnings));
check('既无视频也无图片 → 明确警告', P.buildPlan({ headers: HT, rows: [rowT({ 'Video ID': '', 'Image Hash': '' })] }, {}).warnings.some((w) => /认不出创意形态/.test(w)));

console.log('\n[10] 内容侧把新字段真的发给 Graph（源码守护）');
check('链接数据带 image_hash', /data\.image_hash = imageHash/.test(contentSrc));
check('多语言图片走 SINGLE_IMAGE', /isVideo \? 'SINGLE_VIDEO' : 'SINGLE_IMAGE'/.test(contentSrc));
check('定向写性别', /targeting\.genders = set\.genders/.test(contentSrc));
check('定向写渠道', /targeting\.publisher_platforms = set\.platforms/.test(contentSrc));
check('定向写受众', /targeting\.custom_audiences = set\.customAudiences/.test(contentSrc));
/* v18+ 建广告组必须显式声明赋能型受众标记，不传部分广告户整组建不出来
   （鲸投 campaign.ts:52-54 真机踩过）。
   原来是死写 0，理由是「表里没有要不要扩量这个意图」——那句是错的：官方导出
   有 Advantage Audience 列。现在按表发，表里没有才兜 0。 */
check('显式声明赋能型受众标记（否则整组建不出来）',
  /targeting\.targeting_automation\.advantage_audience =/.test(contentSrc));
check('赋能型受众按表发，表里没有才兜 1（与鲸投口径一致）',
  /\(set\.advAudience === 1 \|\| set\.advAudience === 0\) \? set\.advAudience : 1/.test(contentSrc));
check('表里有 Individual Setting 就发出去',
  /targeting\.targeting_automation\.individual_setting = set\.individualSetting/.test(contentSrc));
check('表里有 Location Types 就发出去',
  /targeting\.geo_locations\.location_types = set\.locationTypes\.slice\(\)/.test(contentSrc));
check('没开扩量，就不许往 targeting 里塞精细兴趣（两者互斥会报 #100）',
  !/targeting\.flexible_spec/.test(contentSrc));
check('广告组带预算', /sBody\.daily_budget = String\(set\.dailyBudget\)/.test(contentSrc));
/* 2026-11-27 起排期不再拿本机时区顶上：拿到账户偏移才发，拿不到就不发并报出来。
   所以这里守的不再是「有 startTime 就发」，而是「按目标户时区算出来的那个才发」。 */
check('广告组按目标户时区发排期', /const stFixed = isoTimeIn\(set\.startTimeRaw, tzOff\);/.test(contentSrc)
  && /if \(stFixed\) sBody\.start_time = stFixed;/.test(contentSrc));
check('拿不到账户时区就不发排期（不拿本机时区顶上）', !/else if \(set\.startTime\) sBody\.start_time = set\.startTime;/.test(contentSrc)
  && /没读到这个广告户的时区偏移/.test(contentSrc));
check('日期不存在的那一组不建', /if \(set\.skip\) \{/.test(contentSrc) && /set\.skipReason/.test(contentSrc));
/* 2026-11-27 用户口径：「日期一般情况导出的表里是不会错的」——
   所以这里不是常态校验，是防手改 / 防异常导出的保险。三档语义要分清：
     impossible  日期根本不存在（2 月 30 日）→ 这一组不建，别让 Meta 替你进位成 3 月 2 日
     garbage     一眼不是时间（bad-timeZ）   → 当没填，但要报出来
     empty       没填                        → 正常，不排期
   真跑而不是守源码：进位这种错，只有拿真值跑才看得出来。 */
check('timeStateOf 认正常时间', P.timeStateOf('12/10/2026 8:00:00 am') === 'ok');
check('timeStateOf 认 2 月 29 日的闰年', P.timeStateOf('02/29/2028 8:00:00 am') === 'ok');
check('timeStateOf 把 2 月 30 日判成不存在', P.timeStateOf('02/30/2027 8:00:00 am') === 'impossible');
check('timeStateOf 把 2 月 29 日平年判成不存在', P.timeStateOf('02/29/2027 8:00:00 am') === 'impossible');
check('timeStateOf 把 13 月判成不存在', P.timeStateOf('13/01/2026 8:00:00 am') === 'impossible');
check('timeStateOf 把 25 点判成不存在', P.timeStateOf('12/10/2026 25:00:00 am') === 'impossible');
check('timeStateOf 把 61 秒判成不存在', P.timeStateOf('12/10/2026 8:00:61 am') === 'impossible');
check('timeStateOf 把认不出的字判成 garbage', P.timeStateOf('bad-timeZ') === 'garbage');
check('timeStateOf 空值当没填', P.timeStateOf('') === 'empty');
check('timeStateOf 纯空白也当没填', P.timeStateOf('   ') === 'empty');
/* 进位防护也要落在 isoTime 上：timeStateOf 判死之后 isoTime 不许再把它变成合法时间 */
check('isoTime 不给不存在的日期编时间', P.isoTime('02/30/2027 8:00:00 am') === '');
check('isoTime 正常时间照旧', P.isoTime('12/10/2026 8:00:00 am').slice(0, 10) === '2026-12-10');
check('CBO 时不再重复发广告组预算', /set\.dailyBudget && !camp\.dailyBudget/.test(contentSrc));
/* 368「过度使用此功能」是账户级封锁，六档降级全都会撞同一堵墙，只会把恢复时间往后推 */
check('368 立刻停，不再走完降级链', /function isAccountBlocked/.test(contentSrc) && /=== 368/.test(contentSrc) && /3252001/.test(contentSrc));
check('封锁抛 TEMP_BLOCKED 而不是普通 API_ERROR', /code = 'TEMP_BLOCKED'/.test(contentSrc));
check('封锁让整批停下（fatal）', /out\.fatal = 'TEMP_BLOCKED'/.test(contentSrc));
/* 主页不能只读 promote_pages —— 户里没加过主页时它是空的，而 Ads Manager 下拉照样列全部主页 */
check('主页读 me/accounts（不只 promote_pages）', /getAll\('me\/accounts'/.test(contentSrc) && /promote_pages/.test(contentSrc));

console.log('\n[11] 枚举归一与跨模块列契约');
/* Ads Manager 导出里的写法直接发 Graph 会被判 Invalid parameter */
check('VALUE_OPTIMIZATION 映射成 VALUE', P.optimizationGoalOf('VALUE_OPTIMIZATION') === 'VALUE');
check('中文「价值优化」映射成 VALUE', P.optimizationGoalOf('价值优化') === 'VALUE');
check('optimization goal 大小写/空格归一', P.optimizationGoalOf('offsite conversions') === 'OFFSITE_CONVERSIONS');
check('空 optimization goal 回落转化目标', P.optimizationGoalOf('') === 'OFFSITE_CONVERSIONS');
check('billing event 中文归一到 IMPRESSIONS', P.billingEventOf('展示') === 'IMPRESSIONS');
check('billing event 空格归一', P.billingEventOf('link clicks') === 'LINK_CLICKS');
{
  const rp = P.buildPlan({ headers: HT, rows: [rowT({ 'Optimization Goal': 'VALUE_OPTIMIZATION' })] }, {});
  check('计划里存的已经是 VALUE', rp.campaigns[0].adsets[0].optimizationGoal === 'VALUE');
}
/* 01 的「披露」写的是 Regional Regulated Categories，06 得读得回来 */
{
  const HR = HT.concat(['Regional Regulated Categories']);
  const rowR = rowT().concat(['AUSTRALIA_UNIVERSAL']);
  const rp = P.buildPlan({ headers: HR, rows: [rowR] }, {});
  check('读得回 01 写的 Regional Regulated Categories',
    JSON.stringify(rp.campaigns[0].adsets[0].regionalCategories) === JSON.stringify(['AUSTRALIA_UNIVERSAL']),
    JSON.stringify(rp.campaigns[0].adsets[0].regionalCategories));
}
/* 归因窗口：01 写成 JSON 字符串，06 要解析成数组再发 */
check('Attribution Spec 解析成数组',
  JSON.stringify(P.attributionSpecOf('[{"event_type":"CLICK_THROUGH","window_days":7}]')) ===
  JSON.stringify([{ event_type: 'CLICK_THROUGH', window_days: 7 }]));
check('Attribution Spec 空值返回 null', P.attributionSpecOf('') === null);
check('Attribution Spec 坏 JSON 不炸', P.attributionSpecOf('{oops') === null);
check('内容侧把归因发出去', /sBody\.attribution_spec = j\(set\.attributionSpec\)/.test(contentSrc));

console.log('\n[12] 目录 / 帖子 / 单语言：没有语言列也得能建');
/* 目录表和帖子表都没有 Default Language / Additional Language 列，
   老逻辑在 languagesOf 里就返回空数组，整条广告被「一个语言位都没解析出来」毙掉。 */
const HC = ['Campaign Name', 'Campaign Objective', 'Campaign Daily Budget', 'Ad Set Name',
  'Optimization Goal', 'Billing Event', 'Link Object ID', 'Optimized Conversion Tracking Pixels',
  'Countries', 'Ad Name', 'Title', 'Body', 'Link', 'Call to Action',
  'Product Catalog ID', 'Product Set ID', 'Format Option', 'Post ID', 'Video ID', 'Image Hash'];
function rowC(over) {
  const base = {
    'Campaign Name': '系列C', 'Campaign Objective': 'Outcome sales', 'Campaign Daily Budget': '',
    'Ad Set Name': '组C', 'Optimization Goal': 'OFFSITE_CONVERSIONS', 'Billing Event': 'IMPRESSIONS',
    'Link Object ID': 'o:190000000000006', 'Optimized Conversion Tracking Pixels': 'tp:200000000000005',
    'Countries': 'BR', 'Ad Name': '目录广告', 'Title': '商品标题', 'Body': '商品描述',
    'Link': '', 'Call to Action': 'SHOP_NOW',
    'Product Catalog ID': '', 'Product Set ID': '', 'Format Option': '', 'Post ID': '',
    'Video ID': '', 'Image Hash': '',
  };
  const row = Object.assign({}, base, over);
  return HC.map((h) => row[h] ?? '');
}
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({
    'Product Catalog ID': 'p:1900000000000065', 'Product Set ID': 'p:1900000000000068', 'Format Option': 'Single Video',
  })] }, {});
  const ad = rp.campaigns[0].adsets[0].ads[0];
  check('目录广告不再因为没有语言列被跳过', rp.stats.ads === 1, JSON.stringify(rp.stats));
  check('目录广告识别成 catalog', ad.kind === 'catalog', ad.kind);
  check('目录广告带 Product Set ID（p: 前缀剥掉）', ad.productSetId === '1900000000000068', ad.productSetId);
  check('目录广告保留 Format Option', ad.formatOption === 'Single Video', ad.formatOption);
  check('目录广告不再报「没有落地链接」', !rp.warnings.some((w) => /没有落地链接/.test(w)), JSON.stringify(rp.warnings));
}
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({ 'Product Catalog ID': 'p:1900000000000065' })] }, {});
  check('只有 Catalog ID 没有 Product Set ID → 明确警告', rp.warnings.some((w) => /没有 Product Set ID/.test(w)), JSON.stringify(rp.warnings));
}
/* 目录广告的落地链接：写死一个商品页是合法用法（整套素材跳同一个落地页），
   但用户多半以为是「每个商品跳自己的页」。只提醒不改——替人改会把意图改掉。 */
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({
    'Product Catalog ID': 'p:1900000000000065', 'Product Set ID': 'p:1900000000000068',
    Link: 'https://shop.test/products/hat?gclid=abc',
  })] }, {});
  const w = rp.warnings.filter((x) => /落地链接是写死的/.test(x));
  check('目录广告用固定商品页 → 提醒所有商品都跳这一个', w.length === 1, JSON.stringify(rp.warnings));
  check('提醒里给出 {{product.url}} 这个改法', /product\.url/.test(w[0] || ''), w[0]);
  check('提醒不阻断：广告照样建出来', rp.stats.ads === 1, JSON.stringify(rp.stats));
}
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({
    'Product Catalog ID': 'p:1900000000000065', 'Product Set ID': 'p:1900000000000068',
    Link: '{{product.url}}',
  })] }, {});
  check('已经写成 {{product.url}} 时不再啰嗦', !rp.warnings.some((x) => /落地链接是写死的/.test(x)), JSON.stringify(rp.warnings));
}
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({ 'Post ID': '190000000000006_987654321' })] }, {});
  const ad = rp.campaigns[0].adsets[0].ads[0];
  check('帖子广告识别成 post', ad.kind === 'post', ad.kind);
  check('帖子 ID 带下划线也保留完整', ad.postId === '190000000000006_987654321', ad.postId);
  check('帖子广告不报「没有落地链接」', !rp.warnings.some((w) => /没有落地链接/.test(w)));
}
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({ 'Video ID': 'v:1900000000000035' })] }, {});
  const ad = rp.campaigns[0].adsets[0].ads[0];
  check('单语言视频广告识别成 video', ad.kind === 'video', ad.kind);
  check('没有语言列时给一个隐式默认位', ad.languages.length === 1 && ad.languages[0].implicit === true, String(ad.languages.length));
  check('隐式默认位带上标题和正文', ad.languages[0].title === '商品标题' && ad.languages[0].body === '商品描述');
}
{
  const rp = P.buildPlan({ headers: HC, rows: [rowC({})] }, {});
  const ad = rp.campaigns[0].adsets[0].ads[0];
  check('什么素材都没有 → kind 为空', ad.kind === '', ad.kind);
  check('认不出形态时告诉用户补哪一列', rp.warnings.some((w) => /认不出创意形态/.test(w) && /Post ID/.test(w)), JSON.stringify(rp.warnings));
}
check('postRef 认「页_帖」', P.postRef('190000000000006_987654321') === '190000000000006_987654321');
check('postRef 认 o: 前缀', P.postRef('o:190000000000006') === '190000000000006');
check('postRef 拒非法值', P.postRef('abc') === '');

console.log('\n[13] FB Path Key：同名不同系列不合并，名字不用改');
{
  const HK = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'FB Path Key', 'Link'];
  const rowK = (c, s, a, k) => {
    const r = new Array(HK.length).fill('');
    r[0] = c; r[1] = s; r[2] = a; r[3] = k; r[4] = 'https://x.example.com/p';
    return r;
  };
  const withKey = P.buildPlan({ headers: HK, rows: [
    rowK('同名系列', '同名组', '广告1', 'cg:1/c:10/a:100'),
    rowK('同名系列', '同名组', '广告2', 'cg:2/c:20/a:200'),
  ] }, {});
  check('有 Path Key：同名不同 ID 的系列不会被合并', withKey.campaigns.length === 2, String(withKey.campaigns.length));
  check('有 Path Key：名字保持原样，不加后缀',
    withKey.campaigns.every((c) => c.name === '同名系列'), withKey.campaigns.map((c) => c.name).join('|'));
  check('有 Path Key：同名不同 ID 的广告组也分开',
    withKey.campaigns.every((c) => c.adsets.length === 1), JSON.stringify(withKey.campaigns.map((c) => c.adsets.length)));

  const HK2 = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Link'];
  const rowN = (c, s, a) => {
    const r = new Array(HK2.length).fill('');
    r[0] = c; r[1] = s; r[2] = a; r[3] = 'https://x.example.com/p';
    return r;
  };
  const noKey = P.buildPlan({ headers: HK2, rows: [
    rowN('同名系列', '同名组', '广告1'),
    rowN('同名系列', '同名组', '广告2'),
  ] }, {});
  check('没有 Path Key 的老表仍按名字分组（向后兼容）', noKey.campaigns.length === 1, String(noKey.campaigns.length));

  const mixed = P.buildPlan({ headers: HK, rows: [
    rowK('甲', '组', '广告1', 'cg:9/c:90/a:900'),
    rowK('甲', '组', '广告2', ''),
  ] }, {});
  check('Path Key 部分为空时不丢行（两行都进了计划）',
    mixed.campaigns.reduce((n, c) => n + c.adsets.reduce((m, s) => m + s.ads.length, 0), 0) === 2,
    JSON.stringify(mixed.campaigns.map((c) => [c.name, c.adsets.length])));
  check('Path Key 部分为空时退回按名字分组，并提醒重导一次',
    mixed.warnings.some((w) => /FB Path Key/.test(w) && /1\/2/.test(w)), JSON.stringify(mixed.warnings));
  /* 半覆盖时如果一行按路径、一行按名字，同一个系列会变成两条同名系列——
     Meta 那边看起来就是「建重了」。所以混合表统一退回名字。 */
  check('Path Key 半覆盖时同一个系列不能被拆成两条',
    mixed.campaigns.length === 1 && mixed.campaigns[0].adsets.length === 1,
    JSON.stringify(mixed.campaigns.map((c) => [c.name, c.adsets.length])));
}

/* ---------- [14] 批量建到多个户（源码守护） ---------- */
{
  const popupSrc = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(ROOT, '06', 'popup.html'), 'utf8');

  check('批量入口按行解析账户 ID（去 act_ 前缀、只留纯数字、去重）',
    /function parseActs\s*\(/.test(popupSrc) && /replace\(\/\^act_\/i/.test(popupSrc));
  /* 2026-11-24 改语义：批量建户不再切户。请求按 act_<目标户> 自己走，令牌跟地址栏的 act 无关。
     所以「按户导航 + 清 tab 缓存 + 轮询比对 act」这一整套都不该再存在。 */
  check('批量不按户导航页签（改语义后不该再切户）', !/switchToAct\s*\(/.test(popupSrc));
  check('没有页签时才后台新开一个，且不抢焦点',
    /chrome\.tabs\.create\(\{ url: url, active: false \}/.test(popupSrc));
  check('每户开始前清掉上一户的重建存档',
    /chrome\.storage\.local\.remove\('m06\.rebuild'\)/.test(popupSrc));
  check('批量模式下确认框一律放行，不逐户弹窗', /function confirmAsk/.test(popupSrc) && /batchQuiet \? true : confirm\(msg\)/.test(popupSrc));
  check('停止按钮会拦住下一户', /batchStop = true;/.test(popupSrc));
  check('页面上有批量目标户输入框与按钮',
    /id="batchActs"/.test(popupHtml) && /id="batchBtn"/.test(popupHtml) && /id="batchLog"/.test(popupHtml));

  /* 帖子广告的主页跟着帖子自己的 owner 走（plan.js 里 kind=post 时 pageId=postOwner），
     同一组里可能出现两个。面板预填只看组级（s.pageId）会把它当成「全表一个主页」，
     预填第一条的值；提交时那又成了整表显式覆盖，第二条广告被悄悄改成第一条的主页——
     用户没指定过，界面上也看不出来。 */
  const twoOwners = P.buildPlan({
    headers: ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Story ID', 'Permalink', 'Link Object ID'],
    rows: [
      ['系列', '组', '广告1', 's:999999', 'https://facebook.com/111111/posts/999999', 'o:555555'],
      ['系列', '组', '广告2', 's:888888', 'https://facebook.com/222222/posts/888888', 'o:555555'],
    ],
  }, {});
  const groupPages = new Set();
  const adPages = new Set();
  twoOwners.campaigns.forEach((c) => c.adsets.forEach((s) => {
    if (s.pageId) groupPages.add(s.pageId);
    (s.ads || []).forEach((a) => { if (a && a.pageId) adPages.add(a.pageId); });
  }));
  check('同组两个帖子主人：只看组级会误判成一个主页，组内第二条跟着错',
    groupPages.size === 1 && adPages.size === 2,
    JSON.stringify({ groupPages: [...groupPages], adPages: [...adPages] }));
  check('面板预填的主页判重也收广告级（否则预填变成整表覆盖）',
    /\(s\.ads \|\| \[\]\)\.forEach\(\(a\) => \{ if \(a && a\.pageId\) pageSet\.add\(a\.pageId\); \}\);/.test(popupSrc));
}

/* ---------- [15] 未知写入的认领证据（源码守护） ---------- */
{
  const contentSrc = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');
  const bgSrc = fs.readFileSync(path.join(ROOT, 'bg', '06.js'), 'utf8');

  check('回查创意要比帖子 ID（帖子广告没有 object_story_spec）',
    /want\.storyId !== undefined/.test(contentSrc) && /object_story_id/.test(contentSrc));
  check('回查创意要比商品集（目录广告的身份在顶层 product_set_id）',
    /want\.productSetId !== undefined/.test(contentSrc) && /product_set_id/.test(contentSrc));
  check('回查创意要比多广告主开关', /want\.multi !== undefined/.test(contentSrc));
  check('账户封锁在重试循环里也查一遍（退避一次绕不过去）',
    /for \(let attempt = 0; attempt < 4; attempt\+\+\) \{\s*\n\s*assertNotBlocked\(\);/.test(contentSrc));
  check('同一个户的写请求也拦（覆盖不带 runId 的删除/补公示）',
    /blockedActs/.test(contentSrc) && /method0 !== 'GET' && actKey/.test(contentSrc));
  check('降级不算「按计划完成」，且标记落存档',
    /out\.complete = allBuilt && !out\.degraded/.test(contentSrc) && /nd\.degraded = true/.test(contentSrc));
  check('任何一档非「原样」的写法都算降级',
    /const degraded = !\/\^原样\/\.test\(t\.label\)/.test(contentSrc));
  check('后台删除路径的广告主救援不再借同户高频公示',
    !/topOf\s*\(/.test(bgSrc) && /default_dsa_beneficiary/.test(bgSrc));
  check('后台删除碰到 368 整批停下，不是这条失败下条照撞',
    /function isAccountBlocked/.test(bgSrc)
    && /JOB\.stopped = true;[\s\S]{0,600}?JOB\.blocked = isTokenDead/.test(bgSrc));
  check('回查命中多条同名对象时不认领（歧义保持未知）',
    /hits\.length !== 1/.test(contentSrc));
  check('后台删除的 worker 撞 368 之后连重试都不发（guard 在重试循环里）',
    /var guard = \{ blocked: false \};/.test(bgSrc) && /guard && guard\.blocked/.test(bgSrc) && /guard\.blocked = true/.test(bgSrc));
  check('救援链（占位创意 / 补公示 / 换创意 / 重删）也过 guard，不绕开封锁',
    (bgSrc.match(/blockedNow\(guard\)/g) || []).length >= 4 && /repairAndDelete\(token, id, trace, guard\)/.test(bgSrc));
  check('救援里撞 368 / 80004 / 429 会往外抛，不被包成普通失败吞掉',
    /if \(isGate\(e2\)\) throw e2;/.test(bgSrc) && /function isGate\(e\) \{/.test(bgSrc));
  check('补公示读不到账户默认时也不吞封禁',
    /if \(isGate\(e\)\) throw e;\s*\n\s*acct = null;/.test(bgSrc));
  check('收尾删占位创意在已封锁时不再发',
    /if \(blocked \|\| guard\.blocked\) break;/.test(bgSrc));
  check('多广告主读的是 enroll_status，不是把对象当字符串',
    /const mRaw = \(want\.multi && typeof want\.multi === 'object'\) \? want\.multi\.enroll_status : want\.multi;/.test(contentSrc)
    && /if \(mWant !== 'OPT_IN'\) return false;/.test(contentSrc));
  check('账户封锁在后台发送入口统一检查，并存进 chrome.storage.session（跨标签页）',
    /BLOCK_STORE = 'm06\.blocked'/.test(bgSrc)
    && /chrome\.storage\.session\.get\(BLOCK_STORE\)/.test(bgSrc)
    && /if \(method !== 'GET' && actKey\)/.test(bgSrc)
    && /await blockedSet\(actKey\)/.test(bgSrc));
  check('内容页把所属账户显式传给后台（对象 ID 的路径里没有 act_）',
    /act: actKey \|\| ''/.test(contentSrc));
  check('任何路径抛出的 368 都带 TEMP_BLOCKED 编码（救援里撞上也一样）',
    /e\.code = 'TEMP_BLOCKED';/.test(bgSrc) && /Number\(d\.code\) === 368/.test(bgSrc));
  check('封锁表冷启动用 promise 去重，不是布尔标志（否则并发那一条漏拦）',
    /let blockedLoading = null;/.test(bgSrc) && /if \(!blockedLoading\)/.test(bgSrc)
    && !/let blockedLoaded = false;/.test(bgSrc));
  check('多个户同时撞 368 时封锁落盘是串行的，不会覆盖掉前一个键',
    /let blockWrite = Promise\.resolve\(\);/.test(bgSrc) && /blockWrite = blockWrite\.then/.test(bgSrc));
  check('后台删除的原始 DELETE 也带所属户（裸对象 ID 认不出账户）',
    /removeOne\(job\.token, id, guard, actMap\[id\] \|\| ''\)/.test(bgSrc)
    && /method: 'DELETE', act: act \|\| ''/.test(bgSrc)
    && /acts: \(msg\.acts && typeof msg\.acts === 'object'\)/.test(bgSrc));
  check('查完封锁到真正 fetch 之间再核一次（中间有读存档的 await）',
    /if \(method !== 'GET' && actKey && blockedLoading\) \{\s*var leftNow = blockedLeft\(actKey\);\s*if \(leftNow > 0\) return blockedReply\(actKey, leftNow\);/.test(bgSrc));
  check('后台拦下来的请求带 code，错误分类也认这个 code',
    /if \(r && r\.code\) e\.code = r\.code;/.test(bgSrc)
    && /if \(e\.code === 'TEMP_BLOCKED'\) return true;/.test(bgSrc));
  check('弹窗把 id→户 的映射传给删除任务',
    /const acts = \{\};/.test(fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8'))
    && /concurrency: 10, acts \}/.test(fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8')));
  check('spec 回查用「包含」语义，不用严格相等（Graph 回读会补默认字段）',
    /const covers = \(got, sent\)/.test(contentSrc)
    && /covers\(x\.object_story_spec, want\.story\)/.test(contentSrc)
    && /covers\(x\.asset_feed_spec, want\.feed\)/.test(contentSrc));
}

/* ---------- [16] 开跑前体检（源码守护） ---------- */
{
  const popupSrc = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(ROOT, '06', 'popup.html'), 'utf8');

  check('导入页有「开跑前体检」按钮和结果区',
    /id="preflightBtn"/.test(popupHtml) && /id="preflightOut"/.test(popupHtml) && /id="preflightHint"/.test(popupHtml));
  check('体检三件事都查：支付方式 / 主页 / 像素',
    /type: 'billing', actId: actId/.test(popupSrc)
    && /type: 'pages', actId: actId/.test(popupSrc)
    && /path: actId \+ '\/adspixels'/.test(popupSrc));
  check('体检传的 actId 已经带 act_ 前缀，不再重复拼',
    /const actId = targetAct\(\)/.test(popupSrc)
    && !/actId: 'act_' \+/.test(popupSrc)
    && !/path: 'act_' \+/.test(popupSrc));
  check('体检把 content 那层 {result:…} 拆开（拆错会「有卡却打 ✗」）',
    /const bi = \(bi0 && bi0\.result\) \|\| null;/.test(popupSrc)
    && /const pg = \(pg0 && pg0\.result\) \|\| null;/.test(popupSrc));
  check('主页接口自己报错时不判「没有主页」', /pgErr\.length/.test(popupSrc));
  check('像素只读了一页时不断言「不属于这个户」', /pxMore/.test(popupSrc));
  check('停用的户不能算「能建广告」（codex: 预付户余额 0 曾被判 ✓）',
    /Number\(d\.account_status\) === 1 \|\| d\.account_status == null/.test(contentSrc)
    && /Number\(d\.balance \|\| 0\) > 0/.test(contentSrc));
  check('回查多出来的键只放过服务端补的默认值（其余当内容差异）',
    /const SERVER_FILLED = \[/.test(contentSrc)
    && /SERVER_FILLED\.indexOf\(gkeys\[e\]\) >= 0/.test(contentSrc));
  check('缺 spec 时不认领（不许退回只看名字）',
    /!hasSpec\(x\.object_story_spec\) \|\| !covers\(x\.object_story_spec, want\.story\)/.test(contentSrc));
  check('歧义一旦发现就不再认领（不能被更窄的查询洗掉）',
    /let sawAmbiguous = false;/.test(contentSrc) && /if \(sawAmbiguous\) return '';/.test(contentSrc) && /sawAmbiguous = true/.test(contentSrc));
  check('候选没查全时不认领，而且判断排在 pick 之前',
    /const hasMore = \(js, lim\) =>/.test(contentSrc)
    && contentSrc.indexOf('if (sawAmbiguous || hasMore(js, 25)) return') < contentSrc.indexOf('const got = pick(js.data);'));
  check('image_crops 不在豁免清单里（codex 用它打穿过：同 hash 同标签、只换裁剪也被认领）',
    /const SERVER_FILLED = \[/.test(contentSrc) && !/SERVER_FILLED = \[[^\]]*image_crops/.test(contentSrc));
  check('adlabels 只放过空数组（对象 / 字符串 / 带标签都算差异）',
    /gkeys\[e\] === 'adlabels' && \(!Array\.isArray\(got\.adlabels\) \|\| got\.adlabels\.length\)\) return false;/.test(contentSrc));
  /* 以前这里钉的是 status: childStatus。现在广告状态可以来自表里「Ad Status」，
     回查必须拿**这条广告实际要提的状态**去比，不是组的状态——拿组的状态去比，
     一条按表建 ACTIVE 的广告会被当成「不是我建的那条」被丢掉。 */
  /* 回查要比的是「这条广告实际发出去的投放状态」。以前直接读 `adBody.status`，
     而 `adBody` 声明在 try 里、回查在 catch 里 —— 广告写入超时那条路径第一步就
     抛 ReferenceError，回查一次都发不出去（codex 审查第 11 条）。
     现在状态先存进 try 外的 `adStatusSent`，catch 里读它。 */
  check('广告回查要比投放状态（拿这条广告实际要提的状态，不是组的）',
    /want: \{ kind: 'ad', creativeId: crId, status: adStatusSent \}/.test(contentSrc)
    && /let adStatusSent = '';/.test(contentSrc)
    && /adStatusSent = adBody\.status;/.test(contentSrc)
    && /if \(want\.status !== undefined\)/.test(contentSrc)
    && /fields \+= ',creative\{id\},status'/.test(contentSrc));
  check('续建恢复时把创意 ID 也占位，并检测存档里已有的重复归属',
    /if \(n && n\.creativeId\) claimed\.add/.test(contentSrc)
    && /usedAdIds\.set\(id, \(prev && prev !== k\) \? AD_DUP : k\);/.test(contentSrc));
  check('广告 ID 的归属占位在 createNode 返回之前就做掉（并发下不然两人都查不到占用）',
    /if \(guard\) guard\(String\(r\.id\)\);/.test(contentSrc)
    && contentSrc.indexOf('if (guard) guard(String(r.id));') < contentSrc.indexOf('node[field] = String(r.id);')
    && /usedAdIds\.set\(id, nodeKey\);/.test(contentSrc));
  check('旧存档迁移不会把同一条旧记录分给两个同名节点',
    /usedOldAds\.has\(String\(a\.id\)\)/.test(contentSrc) && /usedOldSets\.has\(String\(s\.id\)\)/.test(contentSrc));
  check('不同广告节点指向同一个 ID 时不算建成',
    /new Set\(adIds\)\.size === adIds\.length/.test(contentSrc));
  check('广告组层的重复归属也要拦，而且要报出是哪两个节点',
    /notes\.push\('广告组 ' \+ id \+ ' 同时算在节点 '/.test(contentSrc)
    && /notes\.push\('广告 ' \+ id \+ ' 同时算在节点 '/.test(contentSrc)
    && /if \(dupNotes\.length\) \{/.test(contentSrc));
  check('广告组 id 也做唯一性检查（两个组共用一个 id 不算建成）',
    /new Set\(setIds\)\.size === setIds\.length/.test(contentSrc));
  check('续建时存档里已建好的节点 id 也要算已认领（否则同名第二条会认领第一条）',
    /Object\.keys\(out\.nodes \|\| \{\}\)\.forEach\(function \(k\) \{/.test(contentSrc)
    && /claimed\.add\(String\(n\.id\)\)/.test(contentSrc));
  check('同一个广告 id 不许落到两个节点上（新建和回查两条路都拦）',
    /const usedAdIds = new Map\(\);/.test(contentSrc)
    && /usedAdIds\.get\(id\)/.test(contentSrc)
    && (contentSrc.match(/usedAdIds\.get\(String\(/g) || []).length >= 1);
  check('像素分页只看 next，不拿 cursors 当「还有下一页」',
    /pxResp\.paging\.next\)/.test(popupSrc) && /pxData\.paging\.next\)/.test(popupSrc) && !/paging\.cursors/.test(popupSrc));
  check('全是「…」时不说「三项都满足」',
    /rows\.filter\(function \(r\) \{ return r\.ok === true; \}\)\.length === rows\.length/.test(popupSrc));
  check('体检每项单独包超时，读不到不拖住整页',
    /const slow = function \(p, ms\)/.test(popupSrc)
    && (popupSrc.match(/await slow\(/g) || []).length >= 3);
  check('按钮绑上体检',
    /if \(\$\('preflightBtn'\)\) \$?\$?\('preflightBtn'\)\.addEventListener/.test(popupSrc)
    || /preflightBtn'\)\) \$\('preflightBtn'\)\.addEventListener\('click', \(\) => \{ runPreflight\(\); \}\)/.test(popupSrc));

  /* ---------- [17] 旧存档的「已完成」不作数 ---------- */
  const bgSrc17 = fs.readFileSync(path.join(ROOT, 'bg', '06.js'), 'utf8');
  check('归属判定只有一份（dupNodes），续建入口和重建入口共用',
    /function dupNodes\(result\)/.test(contentSrc)
    && /const dupNotes = dupNodes\(out\);/.test(contentSrc)
    && /const stale = dupNodes\(result\);/.test(contentSrc));
  check('缓存里 complete:true 也要先核归属，不能直接交出去',
    /if \(result && result\.complete\) \{\s*\n\s*const stale = dupNodes\(result\);/.test(contentSrc)
    && /result = Object\.assign\(\{\}, result, \{[\s\S]{0,200}complete: false,[\s\S]{0,200}built: false,/.test(contentSrc));
  check('打回的结果立刻落盘、且不发布',
    /await save\(result, false, \{ error: result\.fatalMessage, publishPending: false \}\)/.test(contentSrc));
  check('冲突早停时 built 也要置 false（不能同时说建好了又说不成立）',
    /if \(dupNotes\.length\) \{\s*\n[\s\S]{0,200}out\.built = false;/.test(contentSrc));
  check('等待分支拿到的旧结果也要核归属（别的标签页可能还在跑旧判据）',
    /const stale2 = waited\.complete \? dupNodes\(waited\) : \[\];/.test(contentSrc)
    && /if \(stale2\.length\) \{/.test(contentSrc));
  check('rebuildForget 把 complete 明确置 false，不留 undefined 给补真逻辑',
    /entry\.result\.complete = false;/.test(bgSrc17) && !/entry\.result\.complete = undefined;/.test(bgSrc17));
  check('后台汇总时已有的 complete:true 也要核归属（历史完成不是免检通行证）',
    /if \(r\.complete === true\) \{[\s\S]{0,400}dupNodeNotes\(r\)/.test(bgSrc17)
    && /r\.complete = false;[\s\S]{0,200}r\.built = false;/.test(bgSrc17));
  check('后台「补回完成状态」也要看归属（旧 done 不能把重复节点反推成完成）',
    /function dupNodeNotes\(result\)/.test(bgSrc17) && /&& !dupNodeNotes\(r\)\.length\) r\.complete = true;/.test(bgSrc17));
  check('popup 跳过已完成的系列前也要按现口径核一遍归属',
    /const dupInResult = \(result\) => \{/.test(popupSrc)
    && /&& !\(entry && dupInResult\(entry\.result\)\)\) \{/.test(popupSrc));
}

/* ---------- [18] 分组依据：Path Key > 全表有 ID > 名字 ----------
 * 场景来源：鲸投 0.99.54 的实测——旧实现只要一行没有 Ad Set ID 就整表退回按名字，
 * 而「Ad Set 1」这种默认名到处都是，跨系列的同名组被并成一组，方向和预算跟着串。
 * 这边同理：半覆盖时按 ID 分组反而会把一个系列拆成两个，所以只在全覆盖时切到 ID，
 * 半覆盖时保持按名字但必须明确提醒。
 */
console.log('\n[18] 分组依据的覆盖率');
{
  const H18 = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Video ID', 'Link', 'Campaign ID', 'Ad Set ID'];
  const mk = (camp, set, ad, cid, sid) => [camp, set, ad, 'v:1234567', 'https://x.test/p', cid || '', sid || ''];
  /* 半覆盖：两行同名组，只有一行带 Ad Set ID → 只能按名字，必须提示「1/2 行」 */
  const half = P.buildPlan({
    headers: H18,
    rows: [mk('C1', 'Ad Set 1', 'A1', '111111', '90001'), mk('C1', 'Ad Set 1', 'A2', '111111', '')],
  }, {});
  const halfWarn = half.warnings.find((w) => /带 Ad Set ID/.test(w));
  check('半覆盖要有「N/M 行带 Ad Set ID」的提醒', !!halfWarn, half.warnings.join(' | '));
  check('提醒里带具体数字', !!halfWarn && /1\/2/.test(halfWarn), halfWarn);
  check('提醒要说到同名组会被并成一个', !!halfWarn && /并成一个/.test(halfWarn), halfWarn);
  /* 组只在它自己的系列里找（sKey 带着 cKey），跨系列同名组根本不会相遇。
     旧文案说「不同系列里的同名广告组会被并成一个」，那是错的，会让人白查半天。 */
  check('提醒不能说成「不同系列之间会并组」', !!halfWarn && !/不同系列/.test(halfWarn), halfWarn);
  check('半覆盖时仍按名字并成一组（不能被拆成两个系列/组）',
    half.campaigns.length === 1 && half.campaigns[0].adsets.length === 1,
    JSON.stringify({ camps: half.campaigns.length, sets: half.campaigns[0] && half.campaigns[0].adsets.length }));

  /* 全覆盖：同名组但 ID 不同 → 必须分成两组，且不再提示 */
  const full = P.buildPlan({
    headers: H18,
    rows: [mk('C1', 'Ad Set 1', 'A1', '111111', '90001'), mk('C1', 'Ad Set 1', 'A2', '111111', '90002')],
  }, {});
  check('全表有 Ad Set ID 时按 ID 分组：同名两个组要分开',
    full.campaigns.length === 1 && full.campaigns[0].adsets.length === 2,
    JSON.stringify({ camps: full.campaigns.length, sets: full.campaigns[0] && full.campaigns[0].adsets.length }));
  check('全覆盖时不再提示 Ad Set ID 覆盖不全',
    !full.warnings.some((w) => /带 Ad Set ID/.test(w)), full.warnings.join(' | '));

  /* 全覆盖 + 同名系列不同 Campaign ID → 系列层也要按 ID 分开（同名系列不能并） */
  const twoCamp = P.buildPlan({
    headers: H18,
    rows: [mk('Camp 1', 'S1', 'A1', '111111', '90001'), mk('Camp 1', 'S1', 'A2', '222222', '90002')],
  }, {});
  check('同名系列但 Campaign ID 不同时不能并成一个系列',
    twoCamp.campaigns.length === 2,
    JSON.stringify(twoCamp.campaigns.map((c) => [c.key, c.name])));

  /* Path Key 优先：表里有 FB Path Key 时，ID 全覆盖也不该改变分组口径 */
  const H18P = H18.concat(['FB Path Key']);
  const withPk = P.buildPlan({
    headers: H18P,
    rows: [
      mk('Camp 1', 'S1', 'A1', '111111', '90001').concat(['P/Camp 1/Set One']),
      mk('Camp 1', 'S1', 'A2', '111111', '90002').concat(['P/Camp 1/Set One']),
    ],
  }, {});
  check('有 FB Path Key 时按路径分组（两条不同 Ad Set ID 仍是一组）',
    withPk.campaigns.length === 1 && withPk.campaigns[0].adsets.length === 1,
    JSON.stringify({ camps: withPk.campaigns.length, sets: withPk.campaigns[0] && withPk.campaigns[0].adsets.length }));
}

console.log('\n[19] 限流提醒');
{
  const popupSrc = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');
  // 执行真实重建入口，到读主页字段时截断，避免发出重建请求。
  const entry = popupSrc.replace(/\n  bind\(\);\r?\n[\s\S]+$/, `
  importPlan = { campaigns: [] };
  importInfo = { headers: ['Campaign Name'] };
  return startRebuild0({ act: 'act_123' });
})();`).replace('(() => {', 'return (() => {');
  const run = new Function('chrome', 'document', 'confirm', entry);
  const now = Date.now();
  const block = { act: 'act_123', at: now - 125000, until: now + 60000, msg: 'original error (368)' };
  async function attempt(noBlockWarn, record) {
    const reads = [], removals = [], prompts = [];
    const storage = { 'm06.noBlockWarn': noBlockWarn, 'm06.blocked': record };
    const next = new Error('到达下一步');
    let continued = false;
    try {
      await run({ storage: { local: {
        async get(key) { reads.push(...[].concat(key)); return Object.fromEntries([].concat(key).map((k) => [k, storage[k]])); },
        async remove(key) { removals.push(key); },
      } } }, { getElementById(id) { if (id === 'pageId') throw next; } }, (msg) => {
        prompts.push(msg);
        return false;
      });
    } catch (e) {
      if (e !== next) throw e;
      continued = true;
    }
    return { reads, removals, prompts, continued };
  }
  const muted = await attempt(true, block);
  check('关闭限流提醒时跳过整段：不读、不清记录、不弹窗并继续重建',
    !muted.reads.includes('m06.blocked') && !muted.removals.length && !muted.prompts.length && muted.continued);
  const active = await attempt(false, block);
  const prompt = active.prompts[0] || '';
  check('限流提醒显示本地记录时间、原始错误、已过分钟和关闭路径',
    active.prompts.length === 1 && prompt.includes(new Date(block.at).toLocaleString())
    && prompt.includes(block.msg) && prompt.includes('距记录时间过了 2 分钟')
    && prompt.includes('这不是 Meta 的原话') && prompt.includes('不再提示限流警告'));
  check('取消限流提醒时停止本次重建并保留记录', !active.continued && !active.removals.length);
  const missing = await attempt(false, { ...block, msg: undefined });
  check('旧记录缺少原文时明确提示没存下原文', (missing.prompts[0] || '').includes('没存下原文'));
  const old = await attempt(false, { ...block, at: now - 6 * 60000 });
  check('旧记录的冷却已过五分钟时直接继续重建', !old.prompts.length && old.continued);
}

/* ---------- [16] 视频第二来源自检（Permalink 兜底链路） ---------- */
{
  /* 真表实测：Video ID 那一列 25 行全读不到，全靠 Permalink 尾巴上的号兜回来。
     兜底链路整体失效时表现是「所有广告一条都建不出来」，界面只能怪到某条视频头上。
     所以要在建之前把「这一列到底能不能用」摆到体检里。 */
  const H2 = H.concat(['Creative Type']);

  const noPl = mkRow(0, 0);
  noPl[noPl.length - 1] = '';                 /* 清掉 Permalink */
  noPl.push('Video Page Post Ad');            /* 有 Video ID，没有 Permalink */
  const p1 = P.buildPlan({ headers: H2, rows: [noPl] }, {});
  const w1 = p1.warnings.join(' | ');
  /* 2026-11-28：口径变了。Permalink 不再是「第二来源」这种可选兜底，
     而是这批导出表唯一还救得回来的那列（真机：Video ID 30 个全读不到、
     Permalink 尾部 34 个全读得到）。文案相应改成「没有可用的备用视频来源」。 */
  check('视频广告没填 Permalink 时提醒没有可用的备用视频来源',
    w1.indexOf('没有可用的 Permalink') >= 0 && w1.indexOf('2013004') >= 0, w1);

  const badPl = mkRow(0, 0);
  badPl[badPl.length - 1] = 'https://www.facebook.com/reel/1900000000000035';
  badPl.push('Video Page Post Ad');           /* Permalink 是 /reel/，解析不出 */
  const p2 = P.buildPlan({ headers: H2, rows: [badPl] }, {});
  const w2 = p2.warnings.join(' | ');
  check('Permalink 换成 /reel/ 之后要说明这一列废了、只认 /videos/',
    w2.indexOf('一行都读不出视频号') >= 0 && w2.indexOf('/reel/') >= 0, w2);

  const okRow = mkRow(0, 0);
  okRow.push('Video Page Post Ad');
  const p3 = P.buildPlan({ headers: H2, rows: [okRow] }, {});
  check('Permalink 能解析出视频号时不报这一条',
    p3.warnings.join(' | ').indexOf('第二来源') < 0, JSON.stringify(p3.warnings));

  const imgRow = mkRow(0, 0);
  imgRow[imgRow.length - 2] = '';             /* 清掉 Video ID */
  imgRow[imgRow.length - 1] = '';             /* 清掉 Permalink */
  imgRow.push('Image Page Post Ad');
  const p4 = P.buildPlan({ headers: H2, rows: [imgRow] }, {});
  check('图片广告没有视频号是正常的，不报第二来源',
    p4.warnings.join(' | ').indexOf('第二来源') < 0, JSON.stringify(p4.warnings));
}


/* ================= [n] 地区监管类别：认不出的要说出是哪个 =================
 *
 * 为什么单独一段：上一版这条只有「源码里有没有那句话」的守护，把
 * `if (unknown.length)` 改成 `if (false)` 是测不出来的——字符串还在，逻辑不跑了。
 * 这里跑真 buildPlan，从 warnings 里读，才钉得住「到底会不会说出来」。
 */
console.log('\n[n] 地区监管类别');
{
  const HR = H.concat(['Regional Regulated Categories', 'Beneficiary', 'Payer']);
  const mkRegRow = (rc, ben, pay) => {
    const r = mkRow(0, 0).slice();
    r.push(rc, ben, pay);
    return r;
  };

  /* 真表实测值：四份表全是 VOLUNTARY_VERIFICATION（多语言那份还多一个 BRAZIL_REGULATION）。
     这一版只认五个类别，这两个都发不出去，必须说出来。 */
  const p1 = P.buildPlan({ headers: HR, rows: [mkRegRow('VOLUNTARY_VERIFICATION', '', '')] }, {});
  const w1 = p1.warnings.join(' | ');
  /* 2026-11-28：措辞从「发不出去的类别」改成「认不出的类别」——
     巴西监管 / 澳洲通用 / 马来西亚通用 / 泰国通用 / 美国证券牌照这五类
     其实能发（走 universal_beneficiary / universal_payer 那对键），
     真认不出的才落到这条。 */
  check('认不出的类别要说出是哪个词', w1.indexOf('认不出的类别（VOLUNTARY_VERIFICATION）') >= 0, w1);
  check('认不出的类别要说明后果（过不了审 / 被下架）',
    w1.indexOf('过不了审') >= 0 && w1.indexOf('下架') >= 0, w1);

  /* 2026-11-28 纠正：BRAZIL_REGULATION 不是「认不出」。它在 REGION_CATEGORIES 里，
     走 universal_beneficiary / universal_payer 这一对键（见 06/content.js 的
     REGION_ID_KEYS 注释）。所以它不该出现在「认不出的类别」那句里，
     而应该走「认得、但缺 ID」那句。这里两条都验。 */
  const p2 = P.buildPlan({ headers: HR, rows: [mkRegRow('BRAZIL_REGULATION', '', '')] }, {});
  const w2r = p2.warnings.join(' | ');
  check('巴西监管不再算「认不出」', w2r.indexOf('认不出的类别') < 0, w2r);
  check('巴西监管认得，缺 ID 时要说缺', w2r.indexOf('BRAZIL_REGULATION') >= 0 && w2r.indexOf('数字 ID') >= 0, w2r);

  const p3 = P.buildPlan({ headers: HR, rows: [mkRegRow('TAIWAN_FINSERV', '1001', '1002')] }, {});
  const w3 = p3.warnings.join(' | ');
  check('认得出的类别且 ID 齐了，不该说发不出去', w3.indexOf('发不出去的类别') < 0, w3);
  check('认得出的类别且 ID 齐了，也不该再提缺 ID', w3.indexOf('没有数字 ID') < 0, w3);

  const p4 = P.buildPlan({ headers: HR, rows: [mkRegRow('TAIWAN_FINSERV', '', '')] }, {});
  const w4 = p4.warnings.join(' | ');
  check('认得出但缺 ID，要说缺哪个',
    w4.indexOf('没有') >= 0 && w4.indexOf('100') < 0 && w4.indexOf('数字 ID') >= 0, w4);

  /* 一个类别都不认识时只说「发不出去」，不再叠一句「缺 ID」——
     叠上去用户会以为补上 ID 就能发。 */
  const p5 = P.buildPlan({ headers: HR, rows: [mkRegRow('VOLUNTARY_VERIFICATION', '', '')] }, {});
  check('一个类别都不认识时不要再说缺 ID',
    p5.warnings.join(' | ').indexOf('的数字 ID') < 0, p5.warnings.join(' | '));

  const p6 = P.buildPlan({ headers: H, rows: [mkRow(0, 0)] }, {});
  check('表里没这一列就不说话', p6.warnings.join(' | ').indexOf('地区监管') < 0,
    p6.warnings.join(' | '));

  const p7 = P.buildPlan({ headers: HR, rows: [mkRegRow('[]', '', '')] }, {});
  check('[] 是「没设」，不是值，不该说', p7.warnings.join(' | ').indexOf('地区监管') < 0,
    p7.warnings.join(' | '));

  /* 导出器给「没设」的写法不止 [] 和 NONE。实测 N/A / - / 未设置 以前会被当成一个
     「认不出的类别」报出来 —— 假警告比不报更糟。 */
  for (const mark of ['N/A', 'n/a', '-', '未设置', 'NONE']) {
    const pm = P.buildPlan({ headers: HR, rows: [mkRegRow(mark, '', '')] }, {});
    check('「' + mark + '」是没设的写法，不该报', pm.warnings.join(' | ').indexOf('发不出去的类别') < 0,
      pm.warnings.join(' | '));
  }

  /* 一张表里可能在不同行出现好几个认不出的类别。以前只取第一行第一条，
     用户会以为只有一个词有问题，改完一个还有一个。 */
  const p8 = P.buildPlan({ headers: HR, rows: [mkRegRow('UNKNOWN_X', '', ''), mkRegRow('UNKNOWN_Y', '', '')] }, {});
  const w8 = p8.warnings.join(' | ');
  check('两行各一个认不出，两个都要说', w8.indexOf('UNKNOWN_X') >= 0 && w8.indexOf('UNKNOWN_Y') >= 0, w8);

  const p9 = P.buildPlan({ headers: HR, rows: [mkRegRow('UNKNOWN_X, UNKNOWN_Z', '', '')] }, {});
  const w9 = p9.warnings.join(' | ');
  check('一行里两个认不出，两个都要说', w9.indexOf('UNKNOWN_X') >= 0 && w9.indexOf('UNKNOWN_Z') >= 0, w9);

  /* 这一列是按行读的（set 构造用 cell(row, idx, …)）：只有一部分行写了，
     没写的行建出来就不声明。表级提示看不出来，所以要单独一句。 */
  const p10 = P.buildPlan({ headers: HR, rows: [mkRegRow('', '', ''), mkRegRow('VOLUNTARY_VERIFICATION', '', '')] }, {});
  check('只有部分行写了这一列，要说出来是几行', /只有 1\/2 行写了/.test(p10.warnings.join(' | ')),
    p10.warnings.join(' | '));

  const p11 = P.buildPlan({ headers: HR, rows: [mkRegRow('TAIWAN_FINSERV', '1', '2'), mkRegRow('TAIWAN_FINSERV', '1', '2')] }, {});
  check('每行都写了就不说半覆盖', p11.warnings.join(' | ').indexOf('行写了') < 0, p11.warnings.join(' | '));

  /* 认识 + 不认识混在一起：两句都要出 —— 一句说那个词发不出去，
     一句说认识的这个缺 ID。它们指向两个不同的动作。 */
  const p12 = P.buildPlan({ headers: HR, rows: [mkRegRow('TAIWAN_FINSERV, UNKNOWN_X', '', '')] }, {});
  const w12 = p12.warnings.join(' | ');
  check('认识和认不出混写时两句都要出',
    w12.indexOf('认不出的类别（UNKNOWN_X）') >= 0 && w12.indexOf('没有受益方 / 付款方的数字 ID') >= 0, w12);
  check('[] 是「没设」，不是值，不该说', p7.warnings.join(' | ').indexOf('地区监管') < 0,
    p7.warnings.join(' | '));
}


/* ================= [o] 表里写着 No 的开关：说了和没说差一个后台核对 =================
 *
 * 用户 2026-11-26 的原话是「我导入的广告文件是什么样就给我导入什么样」——
 * 这话有两面：表里没写的别替他填（2.7.8 的版位就是那一面），
 * 表里写了的别装没看见（就是这一段）。
 *
 * 三个列在工作台源码里零命中，也就是用户写 No 关掉它们，工具一句话都没有。
 * 省略时 Meta 默认是开是关查不到，所以这里不测「会不会发」，只测「会不会说」。
 */
console.log('\n[o] 表里写着 No 的开关');
{
  const HO = H.concat(['Optimize text per person', 'Use Page as Actor', 'Video Retargeting']);
  const mkOffRow = (a, b, c) => {
    const r = mkRow(0, 0).slice();
    r.push(a, b, c);
    return r;
  };
  const off = (plan) => (plan.warnings || []).join(' | ');

  /* 四份真表实测：三列全是 No。 */
  const q1 = P.buildPlan({ headers: HO, rows: [mkOffRow('No', 'No', 'No')] }, {});
  const w1 = off(q1);
  check('三列都写 No 要说出来', w1.indexOf('这几列表里写着 No') >= 0, w1);
  check('三个列名都要点到',
    w1.indexOf('Optimize text per person') >= 0 && w1.indexOf('Use Page as Actor') >= 0
      && w1.indexOf('Video Retargeting') >= 0, w1);
  /* 2026-11-28：原来这里要求出现「文档没写清」。现在不用猜默认值了 ——
     真机逐个试过这两个开关的落点：use_page_actor_override 能提交但管的是身份绑定、
     video_retargeting 提交就被丢掉。所以文案改成「Graph 上没有地方接」。
     守的仍是同一件事：不许说「Meta 默认是开」这种查不到的断言。 */
  check('不能说成「Meta 默认是开」——查不到的事不能写进提示',
    w1.indexOf('默认是开') < 0 && w1.indexOf('Graph 上没有地方接') >= 0, w1);

  /* 只写一列 No：只点那一列，不许把没写的也列上去。 */
  const q2 = P.buildPlan({ headers: HO, rows: [mkOffRow('No', '', '')] }, {});
  const w2 = off(q2);
  check('只写一列就只点这一列',
    w2.indexOf('Optimize text per person') >= 0 && w2.indexOf('Use Page as Actor') < 0, w2);

  /* 写 Yes 不报：Yes 是「要开」，不发这个开关时默认若也开着，那正好；
     这条判据只盯「明确要求关、却没说」的那一面，否则每份表都会多一条噪音。 */
  const q3 = P.buildPlan({ headers: HO, rows: [mkOffRow('Yes', 'Yes', 'Yes')] }, {});
  check('写 Yes 不报', off(q3).indexOf('这几列表里写着 No') < 0, off(q3));
  const q4 = P.buildPlan({ headers: HO, rows: [mkOffRow('', '', '')] }, {});
  check('三列全空不报', off(q4).indexOf('这几列表里写着 No') < 0, off(q4));

  /* 大小写与中文写法：导出器换语言时会写「否 / 关」。 */
  const q5 = P.buildPlan({ headers: HO, rows: [mkOffRow('no', 'FALSE', '关')] }, {});
  check('小写 no / FALSE / 关 都认', off(q5).indexOf('这几列表里写着 No') >= 0, off(q5));

  /* Optimized Ad Creative 不在这一组：它是描述列不是开关，
     01/lib/engine/20-parse.js 的 KNOWN_DEFAULT 把它当素材声明列清空。 */
  const q6 = P.buildPlan({ headers: H.concat(['Optimized Ad Creative']), rows: [(() => {
    const r = mkRow(0, 0).slice();
    r.push('No');
    return r;
  })()] }, {});
  check('Optimized Ad Creative 写着 No 也不报（它是描述列，不是开关）',
    off(q6).indexOf('这几列表里写着 No') < 0, off(q6));
}

/* ================= [p] 赋能型细分定位：名字要对得上后台 =================
 *
 * Targeting Optimization 这个列的值是 expansion_all / none，对应的字段是
 * targeting_optimization，Meta 官方中文叫「赋能型细分定位」
 * （Advantage Detailed Targeting，developers.facebook.com 的 advantage-detailed-targeting 那页）。
 *
 * 以前这里叫「受众扩展模式」—— 不算错，但用户在现在的后台里搜不到这个名字，
 * 拿着提示去核对会找不到地方。提示的价值取决于「用户能不能照着做」。
 *
 * 另一件事：它不是 advantage_audience。那个管整个受众宽不宽，
 * 这个只管手填的兴趣 / 行为要不要向外扩。两个字段、两种粒度。
 */
console.log('\n[p] 赋能型细分定位');
{
  const HT = H.concat(['Targeting Optimization']);
  const mkToRow = (v) => {
    const r = mkRow(0, 0).slice();
    r.push(v);
    return r;
  };
  const pt = P.buildPlan({ headers: HT, rows: [mkToRow('expansion_all')] }, {});
  const wt = (pt.warnings || []).join(' | ');
  check('提示里用的是 Meta 官方中文名', wt.indexOf('赋能型细分定位') >= 0, wt);
  check('不再用旧叫法「受众扩展模式」', wt.indexOf('受众扩展模式') < 0, wt);
  check('值照原文写出来', wt.indexOf('expansion_all') >= 0, wt);
}
console.log('\n[q] 加速投放（Use Accelerated Delivery）');
{
  const HA = H.concat(['Use Accelerated Delivery']);
  const mkAcc = (v) => {
    const r = mkRow(0, 0).slice();
    r.push(v);
    return r;
  };
  const accOf = (v) => {
    const p = P.buildPlan({ headers: HA, rows: [mkAcc(v)] }, {});
    return ((p.campaigns[0] || {}).adsets || [])[0] || {};
  };
  check('Yes → accelerated', accOf('Yes').accelerated === true);
  check('小写 yes 也认', accOf('yes').accelerated === true);
  check('TRUE 也认', accOf('TRUE').accelerated === true);
  check('1 也认', accOf('1').accelerated === true);
  check('No → false', accOf('No').accelerated === false);
  check('空 → false', accOf('').accelerated === false);
  check('乱写 → false', accOf('加速').accelerated === false);
  /* 这一列以前只在 checkUnsent 的「没发出去」清单里出现，现在会真发了，清单里不能再提它 */
  const p2 = P.buildPlan({ headers: HA, rows: [mkAcc('Yes')] }, {});
  check('不再出现在「没发出去」清单里', (p2.warnings || []).join(' | ').indexOf('加速投放') < 0,
    (p2.warnings || []).join(' | '));
}
console.log('\n[r] 素材增强（Optimized Ad Creative）');
{
  const HE = H.concat(['Optimized Ad Creative']);
  const mkEnh = (v) => {
    const r = mkRow(0, 0).slice();
    r.push(v);
    return r;
  };
  const enhOf = (v) => {
    const p = P.buildPlan({ headers: HE, rows: [mkEnh(v)] }, {});
    const set = ((p.campaigns[0] || {}).adsets || [])[0] || {};
    return ((set.ads || [])[0] || {}).enhance;
  };
  check('Yes → true（表里开了就开）', enhOf('Yes') === true);
  check('yes 也认', enhOf('yes') === true);
  check('1 也认', enhOf('1') === true);
  check('No → false（表里关了才关）', enhOf('No') === false);
  check('FALSE 也认', enhOf('FALSE') === false);
  /* 没有这一列 = null，发送端一个字都不发，沿用 Meta 默认。不替用户做主。 */
  const pNo = P.buildPlan({ headers: H, rows: [mkRow(0, 0)] }, {});
  const adNo = ((((pNo.campaigns[0] || {}).adsets || [])[0] || {}).ads || [])[0] || {};
  check('没这一列 → null（不替用户做主）', adNo.enhance === null, String(adNo.enhance));
  check('空串 → null', enhOf('') === null, String(enhOf('')));
  /* 它是广告级，不是广告组级 */
  check('挂在广告上而不是广告组上', (() => {
    const p = P.buildPlan({ headers: HE, rows: [mkEnh('Yes')] }, {});
    const set = ((p.campaigns[0] || {}).adsets || [])[0] || {};
    return set.enhance === undefined && ((set.ads || [])[0] || {}).enhance === true;
  })());
}
console.log('\n[1c] 表里的 Instagram 身份要进计划');

{
  /* 口径 A（2026-11-27 用户定）：表里写了就照表，没写才回落到「主页现查」。
     以前两列一次都没读（codex 审查第 9 条），表里指定的 IG 被静默忽略。 */
  const HI = H.concat(['Instagram Account ID', 'Instagram Account ID (New)']);
  const withIg = (v1, v2) => {
    const r = mkRow(0, 0).slice();
    r.push(v1 === undefined ? '' : v1);
    r.push(v2 === undefined ? '' : v2);
    return r;
  };
  const igOf = (r) => {
    const p = P.buildPlan({ headers: HI, rows: [r] }, {});
    const set = ((p.campaigns[0] || {}).adsets || [])[0] || {};
    return ((set.ads || [])[0] || {}).igId;
  };
  check('读 Instagram Account ID（剥掉 x:）', igOf(withIg('x:2900000000006151')) === '2900000000006151',
    String(igOf(withIg('x:2900000000006151'))));
  check('读 Instagram Account ID (New)（剥掉 x:）', igOf(withIg('', 'x:17841449569326273')) === '17841449569326273',
    String(igOf(withIg('', 'x:17841449569326273'))));
  /* (New) 优先：官方导出把它写在右边那列，是新的、更准的那个 */
  check('两列都有值时 (New) 优先', igOf(withIg('x:1111111111111111', 'x:2222222222222222')) === '2222222222222222',
    String(igOf(withIg('x:1111111111111111', 'x:2222222222222222'))));
  /* 纯数字也认：手写表常常不写 x: 前缀 */
  check('不带 x: 的纯数字也认', igOf(withIg('2900000000006151')) === '2900000000006151',
    String(igOf(withIg('2900000000006151'))));
  /* 两列都空 = 空串，发送端据此回落到「主页现查」，不是「挂个空 IG」 */
  check('两列都空 → 空串（发送端回落到主页现查）', igOf(withIg('', '')) === '',
    String(igOf(withIg('', ''))));
  /* 解析不出数字（写了个用户名 / 乱码）也不能原样发出去：Meta 只认数字 id */
  check('解析不出数字 → 空串，不原样发', igOf(withIg('@some_ig_name')) === '',
    String(igOf(withIg('@some_ig_name'))));
  /* 它是广告级字段：一张表里不同行可以挂不同 IG */
  {
    const p = P.buildPlan({ headers: HI, rows: [withIg('x:1111111111111111'), withIg('x:2222222222222222')] }, {});
    const ads = ((((p.campaigns[0] || {}).adsets || [])[0] || {}).ads) || [];
    check('是广告级：两组不同行各挂各的', ads.length === 2 && ads[0].igId === '1111111111111111' && ads[1].igId === '2222222222222222',
      JSON.stringify(ads.map((a) => a.igId)));
  }
  /* 没有这两列的老表：一律空串，行为与以前完全一致 */
  check('老表没有这两列 → 空串', (() => {
    const p = P.buildPlan({ headers: H, rows: [mkRow(0, 0)] }, {});
    const set = ((p.campaigns[0] || {}).adsets || [])[0] || {};
    return (((set.ads || [])[0] || {}).igId) === '';
  })());
}
console.log(fails ? '\n✗ ' + fails + ' 项失败' : '\n✓ 重建计划逻辑全部通过');
process.exit(fails ? 1 : 0);
