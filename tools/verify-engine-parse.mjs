/* ============================================================================
   引擎 20-parse.js（列分类 + 广告树）+ 50-media.js（素材列识别）
   --------------------------------------------------------------------------
   这两块错了都不会报错，只会「清空了不该清的列」或者「该清的没清」：
     · classifyColumns 漏认 → 跨账户导入报「对象不存在」
     · classifyColumns 多认 → 把 Campaign Name 这种要保留的也清空了
     · analyze 的 __proto__ 陷阱 → 某个系列整片消失（行数对不上）
     · countMediaRefs 数错 → 「有 120 行引用素材」的提示是假的

   跑法：node tools/verify-engine-parse.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const files = ['00-ns.js', '20-parse.js', '50-media.js'].map((f) => fs.readFileSync(path.join(NS, f), 'utf8'));

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

/* 按 index.txt 的顺序加载，共享同一个 root */
const root = {};
const src = files.join('\n;\n');
new Function('globalThis', src + '\n')(root);
const E = root.FBAdCleaner;

/* ------------------------------------------------- classifyColumns */

{
  const c = E.classifyColumns(['Campaign ID', 'Ad Set ID', 'Ad ID', 'Campaign Name', 'Ad Name']);
  eq('[1] 三个对象 ID 进必清', c.required, ['Campaign ID', 'Ad Set ID', 'Ad ID']);
  eq('[1] 名字列一个都不碰', [c.defaultClean, c.optional, c.catalog].flat().filter((x) => /Name$/.test(x)), []);
}

{
  const c = E.classifyColumns(['Product Set ID', 'Catalog ID', 'Template URL', 'Image Hash']);
  eq('[2] 目录列单独一类', c.catalog, ['Product Set ID', 'Catalog ID', 'Template URL']);
  eq('[2] 目录列不会掉进默认清空', c.defaultClean.includes('Catalog ID'), false);
  eq('[2] Image Hash 进默认清空', c.defaultClean, ['Image Hash']);
}

{
  const c = E.classifyColumns(['Beneficiary', 'Payer', 'Advertiser (Taiwan)', 'Campaign ID']);
  eq('[3] 公示实体进可选清空', c.optional, ['Beneficiary', 'Payer', 'Advertiser (Taiwan)']);
  eq('[3] 可选清空不占默认清空', c.defaultClean, []);
}

{
  /* Image File Name 必须一起清：hash 清了但文件名留着，FB 还会去素材库按名匹配 */
  const c = E.classifyColumns(['Image File Name', 'Image Hash', 'Video ID', 'Video Thumbnail URL']);
  eq('[4] 素材相关的四列都进默认清空', c.defaultClean.sort(),
    ['Image File Name', 'Image Hash', 'Video ID', 'Video Thumbnail URL'].sort());
}

{
  const c = E.classifyColumns([
    'Custom Field ID', 'Anything IDs', 'ID',
    'Foo Hash', 'Image Crops', 'X Thumbnail URL',
    'Additional Image 3 Hash', 'Product 2 - Video ID',
    'Additional Video 1 ID', 'Marketing Message 1 - Image Hash',
    'Instagram Account ID (New)',
  ]);
  eq('[5] 模式规则覆盖到的都进默认清空', c.defaultClean.length, 11);
  ok('[5] 结尾 ID 认得出', c.defaultClean.includes('Custom Field ID'));
  ok('[5] 结尾 IDs 也认', c.defaultClean.includes('Anything IDs'));
  ok('[5] 单独的 ID 也认', c.defaultClean.includes('ID'));
  ok('[5] 结尾 Hash 也认', c.defaultClean.includes('Foo Hash'));
  ok('[5] Image Crops 也认', c.defaultClean.includes('Image Crops'));
  ok('[5] Additional Image N Hash 也认', c.defaultClean.includes('Additional Image 3 Hash'));
  ok('[5] Product N - Video ID 也认', c.defaultClean.includes('Product 2 - Video ID'));
  ok('[5] Additional Video N ID 也认', c.defaultClean.includes('Additional Video 1 ID'));
  /* Instagram Account ID (New) 2026-11-17 起归 SHARED_REFS（跟素材开关走、默认保留）。
     道理：主页和它的 IG 账号是绑在一起的，用户「同一 BM 内搬广告」时两个都能用；
     一刀切清掉会让「主页互动」类广告组变成没有主页。要清的时候一起清。 */
  ok('[5] Instagram Account ID (New) 进默认清空（跟着素材开关）', c.defaultClean.includes('Instagram Account ID (New)'));
  ok('[5] Instagram Account ID (New) 不在必清里', !c.required.includes('Instagram Account ID (New)'));
}

{
  /* 2.6.2 的验收语：「我导出来是什么类型的广告，导入到别的户就要是什么样。
     多语言是多语言，目录是目录，普通系列是普通系列。素材文案主页像素事件等等等等
     都是要保留的」。
     所以账户级引用**默认全部保留**，只有用户自己勾「清空账户级引用列」才清；
     恒清的只剩 3 个对象 ID（不清就会覆盖源户的广告）。 */
  const c = E.classifyColumns([
    'Campaign ID', 'Ad Set ID', 'Ad ID',
    'Link Object ID', 'Campaign Page ID', 'Conversion Tracking Pixels',
    'Custom Audiences', 'Instagram Account ID',
    'Optimized Conversion Tracking Pixels', 'Optimized Event',
    'Application ID', 'Lead Form ID',
    'Video ID', 'Image Hash',
  ]);
  eq('[5b] 恒清的只有 3 个对象 ID', c.required.sort(), ['Ad ID', 'Ad Set ID', 'Campaign ID']);
  eq('[5b] 其余全部进默认清空组（= 默认保留，勾开关才清）', c.defaultClean.length, 11);
  for (const col of ['Link Object ID', 'Campaign Page ID', 'Optimized Conversion Tracking Pixels', 'Optimized Event', 'Custom Audiences', 'Video ID']) {
    ok('[5b] ' + col + ' 默认保留', c.defaultClean.includes(col));
  }
  /* 像素和优化事件必须同进退：只清像素不清 event，会得到
     「要按 PURCHASE 优化、但没给像素」这种建不出来的组合。 */
  ok('[5b] 优化事件与像素在同一组', c.defaultClean.includes('Optimized Event') === c.defaultClean.includes('Conversion Tracking Pixels'), true);
  eq('[5b] 同一个表头不会两边都在', c.required.filter((h) => c.defaultClean.indexOf(h) >= 0), []);
  /* 素材「声明列」必须跟素材本体同进退。
     只清 Video ID 却留着 Dynamic Creative Ad Format = "Single Video"，FB 读到的是
     「这行声明自己是单视频创意，但没有视频」→ 整行「缺少信息栏」被阻止，
     真机上就是这样被挡下来的（torun：Ad Creative Customization · 缺少信息栏）。 */
  const d = E.classifyColumns([
    'Video ID', 'Image Hash',
    'Dynamic Creative Ad Format', 'Optimized Ad Creative', 'Creative Type',
    'Ad Creative', 'Ad Creative ID', 'Ad Creative Customization',
  ]);
  for (const col of ['Dynamic Creative Ad Format', 'Optimized Ad Creative', 'Creative Type', 'Ad Creative', 'Ad Creative ID', 'Ad Creative Customization']) {
    ok('[5c] ' + col + ' 跟素材一起清', d.defaultClean.includes(col));
    ok('[5c] ' + col + ' 不在必清里（用户关掉开关就该保留）', !d.required.includes(col));
  }
  /* 反向：这一组只管「素材怎么来的」，不能把广告「类型怎么来的」吞进去 ——
     目录广告靠 Product Set ID，多语言靠语言列，那两类不在这组。 */
  const e2 = E.classifyColumns(['Product Set ID', 'Product Catalog ID', 'Default Language', 'Creative Type']);
  ok('[5c] 目录列不受素材声明影响', e2.catalog.includes('Product Set ID'));
  ok('[5c] 目录列不因 Creative Type 进默认清空', !e2.defaultClean.includes('Product Set ID'));
  ok('[5c] 语言列不因 Creative Type 进默认清空', !e2.defaultClean.includes('Default Language'));
}

{
  const c = E.classifyColumns(['campaign id', 'Image hash', '']);
  eq('[6] 模式规则大小写不敏感', c.defaultClean.sort(), ['Image hash', 'campaign id']);
  eq('[6] 空表头跳过', [c.required, c.optional, c.catalog].flat().length, 0);
}

{
  const c = E.classifyColumns(['Campaign ID', 'Campaign ID', 'Campaign ID']);
  eq('[7] 重复列名只列一次', c.required, ['Campaign ID']);
}

/* round6：独立列名 oracle；不能从 E.OBJECT_REFS 等被测数组推导期望值。 */
{
  const required = ['Campaign ID', 'Ad Set ID', 'Ad ID'];
  const objects = [
    'Creation Package Config ID', 'Campaign Page ID', 'App Destination Page ID', 'Place Page Set ID',
    'Application ID', 'Offer ID', 'Offline Event Data Set ID', 'Lead Form ID',
    'Story ID', 'Event ID', 'Call Extension Phone Data ID', 'Retailer IDs', 'Mockup ID',
    'Facebook App ID', 'iOS App Store ID', 'iPad App Store ID', 'iPhone App Store ID', 'Windows Store ID',
    'Location Cluster IDs', 'Location Set IDs', 'Excluded Location Cluster IDs',
    'Custom Audiences', 'Excluded Custom Audiences', 'Flexible Inclusions', 'Flexible Exclusions',
    'Product Audience Specs', 'Excluded Product Audience Specs',
    'Dynamic Audiences', 'Excluded Dynamic Audiences', 'Targeted Business Locations',
  ];
  const shared = [
    'Link Object ID', 'Instagram Account ID', 'Instagram Account ID (New)',
    'Optimized Conversion Tracking Pixels', 'Conversion Tracking Pixels',
    'Optimized Custom Conversion ID', 'Optimized Pixel Rule', 'Optimized Event',
  ];
  const media = [
    'Video ID', 'Image Hash', 'Image Crops', 'Video Thumbnail URL', 'Image File Name',
    'Instagram Platform Image Hash', 'Instagram Platform Image Crops', 'Instagram Platform Image URL',
  ];
  const catalog = ['Product Set ID', 'Catalog ID', 'Product Catalog ID', 'Template URL'];
  const optional = [
    'Beneficiary', 'Payer',
    'Advertiser (financial ads in Australia)', 'Payer (financial ads in Australia)',
    'Beneficiary (financial ads in Taiwan)', 'Payer (financial ads in Taiwan)',
    'Advertiser (Taiwan)', 'Payer (Taiwan)', 'Advertiser (Singapore)', 'Payer (Singapore)',
    'Advertiser (securities ads in India)', 'Payer (securities ads in India)',
    'Beneficiary (selected locations)', 'Payer (selected locations)', 'Additional Custom Tracking Specs',
  ];
  const refs = [...objects, ...shared, ...media];
  const headers = [...required, ...refs, ...catalog, ...optional];
  eq('[R6] 全部 68 个字面列按正确组分类', E.classifyColumns(headers), {
    required, defaultClean: refs, optional, catalog, media,
  });
  eq('[R6] 逆序输入按输入顺序返回，跨组无重复', E.classifyColumns(headers.slice().reverse()), {
    required: required.slice().reverse(), defaultClean: refs.slice().reverse(),
    optional: optional.slice().reverse(), catalog: catalog.slice().reverse(),
    media: media.slice().reverse(),
  });
  eq('[R6] 空格与重复不会让显式列掉进兜底组',
    E.classifyColumns(headers.flatMap((h) => [' ' + h + ' ', h])), E.classifyColumns(headers));
  const row = headers.map((h, i) => 'value-' + i);
  for (const cleanDefault of [false, true]) {
    for (const cleanOptional of [false, true]) {
      const map = E.buildCleanMap(headers, { cleanDefault, cleanOptional, catalogMode: 'keep' }, [row]);
      /* 素材不跟账户级引用那个开关走（cleanMedia 才管素材），真实是单独一组。 */
      const refsOnly = refs.filter((h) => media.indexOf(h) < 0);
      const expected = [...required, ...(cleanDefault ? refsOnly : []), ...(cleanOptional ? optional : [])];
      eq('[R6] 清列开关组合 ' + cleanDefault + '/' + cleanOptional, Object.keys(map), expected);
      const cleaned = E.cleanRow(row, E.cleanColumns(headers, map));
      eq('[R6] 实际单元格清洗 ' + cleanDefault + '/' + cleanOptional,
        cleaned, headers.map((h, i) => expected.includes(h) ? '' : row[i]));
    }
  }
  eq('[R6] cleanRow 不修改输入', row, headers.map((h, i) => 'value-' + i));
  for (const name of catalog) {
    eq('[R6] auto 保留真目录 ' + name, E.buildCleanMap([name], { catalogMode: 'auto' }, [['ref']]), {});
    eq('[R6] drop 清目录 ' + name, E.buildCleanMap([name], { catalogMode: 'drop' }, [['ref']]), { [name]: true });
  }
}

{
  const refs = [
    'Unlisted ID', 'Unlisted IDs', 'ID', 'Other Hash', 'Other Image Crops', 'Other Thumbnail URL',
    'Additional Image 9 Hash', 'Product 3 - Image Hash', 'Product 3 - Image Crops', 'Product 3 - Video ID',
    'Additional Video 9 ID', 'Additional Video 9 Thumbnail URL',
    'Marketing Message 2 - Image Hash (New)', 'Marketing Message 2 - Video ID (New)',
    'Marketing Message 2 - Video Thumbnail URL (New)', 'Instagram Account ID (Legacy)',
  ];
  const keep = [
    'Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language', 'Additional Language 1',
    'Title', 'Additional Title 1', 'Body', 'Additional Body 1', 'Link', 'Additional Link 1',
    'Optimization Goal', 'Billing Event', 'Call to Action', 'FB Path Key',
  ];
  const mediaCols = [
    'Other Hash', 'Other Image Crops', 'Other Thumbnail URL',
    'Additional Image 9 Hash', 'Product 3 - Image Hash', 'Product 3 - Image Crops', 'Product 3 - Video ID',
    'Additional Video 9 ID', 'Additional Video 9 Thumbnail URL',
    'Marketing Message 2 - Image Hash (New)', 'Marketing Message 2 - Video ID (New)',
    'Marketing Message 2 - Video Thumbnail URL (New)',
  ];
  eq('[R6] 模式列与语义列分离，目录列先于 ID 兜底',
    E.classifyColumns([...refs, ...keep, 'Product Catalog ID']),
    { required: [], defaultClean: refs, optional: [], catalog: ['Product Catalog ID'], media: mediaCols });
  /* 文案列永远不进素材组：Additional Body 2 是一段文字，跨户完全有效，
     清它没有任何理由；它只是因为对应的 Additional Video 2 ID 没了一起走才被 FB 报错。 */
  const bodyCols = E.classifyColumns(['Additional Body 2', 'Additional Title 2', 'Additional Description 2']);
  eq('[R6] 多素材文案列不算素材', bodyCols.media, []);
  eq('[R6] 多素材文案列也不算进默认清空', bodyCols.defaultClean, []);
  /* pushMedia 与 push 共用同一本 seen，所以同一个列名出现两次也只进一次 media。 */
  const dupMedia = E.classifyColumns(['Video ID', 'Video ID', 'Image Hash', 'Image Hash']);
  eq('[R6] 素材列重复只进一次 media（pushMedia 去重）', dupMedia.media, ['Video ID', 'Image Hash']);
  eq('[R6] 素材去重后 defaultClean 也不重复', dupMedia.defaultClean, ['Video ID', 'Image Hash']);
}

/* ------------------------------------------------------------- analyze */

{
  const headers = ['Campaign ID', 'Campaign Name', 'Campaign Status',
    'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name', 'Ad Status'];
  const parsed = {
    headers,
    rows: [
      ['c1', '系列一', 'ACTIVE', 's1', '组一', 'a1', '广告一', 'ACTIVE'],
      ['c1', '系列一', 'ACTIVE', 's1', '组一', 'a2', '广告二', 'PAUSED'],
      ['c1', '系列一', 'ACTIVE', 's2', '组二', 'a3', '广告三', 'ACTIVE'],
      ['c2', '系列二', 'PAUSED', 's3', '组三', 'a4', '广告四', 'ACTIVE'],
    ],
  };
  const a = E.analyze(parsed);
  eq('[8] 两个系列', a.campaigns.length, 2);
  eq('[8] 行数', a.rowCount, 4);
  eq('[8] 第一个系列两个组', a.campaigns[0].adSets.length, 2);
  eq('[8] 第一个组两条广告', a.campaigns[0].adSets[0].ads.length, 2);
  eq('[8] 状态带出来', a.campaigns[0].status, 'ACTIVE');
  eq('[8] 广告状态', a.campaigns[0].adSets[0].ads[1].status, 'PAUSED');
  eq('[8] 行号是 0 基', a.campaigns[0].adSets[0].ads[0].row, 0);
}

{
  /* 没有 ID 时按名字归组 */
  const headers = ['Campaign Name', 'Ad Set Name', 'Ad Name'];
  const parsed = { headers, rows: [['同名', '同组', 'a'], ['同名', '同组', 'b']] };
  const a = E.analyze(parsed);
  eq('[9] 没有 ID 时按名字归到同一个系列', a.campaigns.length, 1);
  eq('[9] 同一个组里两条广告', a.campaigns[0].adSets[0].ads.length, 2);
}

{
  /* 原型链陷阱：Campaign ID 恰好叫 __proto__ */
  const headers = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name'];
  const parsed = {
    headers,
    rows: [
      ['__proto__', '正常系列', 's1', '组一', 'a1', '广告一'],
      ['constructor', '另一个系列', 's2', '组二', 'a2', '广告二'],
    ],
  };
  let a = null, boom = null;
  try { a = E.analyze(parsed); } catch (e) { boom = e; }
  ok('[10] __proto__ 当 ID 时不该抛', !boom, boom && boom.message);
  if (a) {
    eq('[10] __proto__ 当 ID 不会把系列吃掉', a.campaigns.length, 2);
    eq('[10] 两个系列的名字都在', a.campaigns.map((x) => x.name).sort(), ['另一个系列', '正常系列'].sort());
  }
}

{
  /* 行比表头短：越界一律当空串 */
  const headers = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name'];
  const parsed = { headers, rows: [['c1'], ['c1', '系列一', 's1', '组一', 'a1', '广告一']] };
  const a = E.analyze(parsed);
  eq('[11] 短行不炸', a.campaigns.length, 1);
  eq('[11] 短行补成空名字', a.campaigns[0].adSets[0].ads.length >= 1, true);
}

/* --------------------------------------------------------- 50-media */

{
  ok('[12] Image Hash 是素材列', E.__.isMediaColumn('Image Hash'));
  ok('[12] Video ID 是素材列', E.__.isMediaColumn('Video ID'));
  ok('[12] Image File Name 是素材列', E.__.isMediaColumn('Image File Name'));
  ok('[12] Additional Image 7 Crops 是素材列', E.__.isMediaColumn('Additional Image 7 Crops'));
  ok('[12] 缩略图 URL 是素材列', E.__.isMediaColumn('Video Thumbnail URL'));
  ok('[12] Instagram 那几列也算', E.__.isMediaColumn('Instagram Platform Image Hash'));
  ok('[12] Campaign Name 不是素材列', !E.__.isMediaColumn('Campaign Name'));
  ok('[12] 小写不算（精确匹配）', !E.__.isMediaColumn('image hash'));
}

{
  const headers = ['Campaign Name', 'Image Hash', 'Ad Name', 'Video ID'];
  eq('[13] 找出素材列', E.findMediaColumns(headers), ['Image Hash', 'Video ID']);
}

{
  const headers = ['Campaign Name', 'Image Hash', 'Video ID', 'Additional Image 1 Hash'];
  const rows = [
    ['甲', 'h1', '', ''],
    ['乙', '', '', 'h2'],
    ['丙', 'h3', '123456', ''],
    ['丁', '', '', ''],
  ];
  const r = E.countMediaRefs(headers, rows);
  eq('[14] 三行引用了素材（丁那行什么都没有）', r.rowCount, 3);
  eq('[14] 列出实际有值的列', r.columns.sort(), ['Additional Image 1 Hash', 'Image Hash', 'Video ID'].sort());
}

{
  const headers = ['Campaign Name'];
  eq('[15] 没有素材列时是 0', E.countMediaRefs(headers, [['甲'], ['乙']]).rowCount, 0);
  eq('[15] 没有素材列时列清单为空', E.countMediaRefs(headers, [['甲']]).columns, []);
  /* 空白字符串不算引用 */
  const h2 = ['Image Hash'];
  eq('[15] 只有空格不算引用', E.countMediaRefs(h2, [['   '], ['']]).rowCount, 0);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 20-parse / 50-media：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
