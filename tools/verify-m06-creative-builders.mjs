/* 06/content.js 的三种创意构建：
   multiCreative（多语言）、catalogCreative（目录广告）、postCreative（帖子广告）。
   错了的表现：多语言创意把同一个文案存成 N 份、首语言不是 default、
   目录广告把 product_set_id 塞进 object_story_spec、帖子广告漏了 object_story_id。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  const open = SRC.indexOf('{', at + signature.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) pass++;
  else fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond, detail) {
  if (cond) pass++;
  else fails.push(name + (detail ? '：' + detail : ''));
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) pass++;
  else fails.push(name + '：「' + String(text).slice(0, 120) + '」里没有「' + sub + '」');
}

const BODY = [
  /* 封面取值口子得一起切进来：multiCreative 的视频分支现在从 ad.thumbHashes 拿
     thumbnail_hash（目标户的图片 hash），缺了这两个函数就整块跑不起来。 */
  sliceFn('function thumbHashFor('),
  sliceFn('function thumbErrorFor('),
  sliceFn('function multiCreative('),
  sliceFn('function catalogCreative('),
  sliceFn('function postCreative('),
  '; return { multiCreative, catalogCreative, postCreative };',
].join('\n');

let api;
try {
  api = new Function('j', BODY)((o) => JSON.stringify(o));
} catch (e) {
  throw new Error('切出来的源码拼不起来：' + e.message);
}

const AD = {
  name: '广告甲',
  videoId: '1001',
  thumbnailUrl: 'https://img/t.jpg',
  imageHash: 'h'.repeat(32),
  link: 'https://shop.example.com/a',
  cta: 'SHOP_NOW',
};

/* ---------- [1] multiCreative：入口与拒绝 ---------- */

console.log('[1] multiCreative：什么情况下不建');

eq('[1] 没有语言位给 null', api.multiCreative(AD, 'p1', [], '标签'), null);
eq('[1] 语言位全是空给 null', api.multiCreative(AD, 'p1', [null, {}], '标签'), null);
eq('[1] 只有 locale 没有文案给 null', api.multiCreative(AD, 'p1', [{ localeId: 6, locale: 'en_US' }], '标签'), null);

/* ---------- [2] multiCreative：校验 ---------- */

console.log('[2] multiCreative：缺东西要说清楚');

{
  let threw = null;
  try {
    api.multiCreative(AD, 'p1', [{ locale: 'en_US', title: 'T', body: 'B' }], '标签');
  } catch (e) { threw = e; }
  has('[2] 缺 adlocale ID 要抛', threw && threw.message, '缺少有效的数字 adlocale ID');
  has('[2] 并让人重新导入表格', threw && threw.message, '请重新导入表格');
}

{
  let threw = null;
  try {
    api.multiCreative(AD, 'p1', [{ localeId: 6, title: 'T', body: 'B' }, { localeId: 6, title: 'T2', body: 'B2' }], '标签');
  } catch (e) { threw = e; }
  has('[2] 语言重复要抛', threw && threw.message, '重复');
}

{
  /* 首语言带视频 → 整条按视频建；第二条没给 videoId、广告级也没有 → 要抛 */
  let threw = null;
  try {
    api.multiCreative(
      { name: 'x', link: 'https://a' },
      'p1',
      [
        { localeId: 6, title: 'T', body: 'B', videoId: '111' },
        { localeId: 7, title: 'T2', body: 'B2' },
      ],
      '标签',
    );
  } catch (e) { threw = e; }
  has('[2] 后面某条语言缺视频 ID 要抛', threw && threw.message, '没有视频 ID');
  has('[2] 并说清多语言必须挂视频', threw && threw.message, '多语言创意必须挂在视频上');
}

{
  let threw = null;
  try {
    api.multiCreative({ name: 'x' }, 'p1', [{ localeId: 6, title: 'T', body: 'B' }], '标签');
  } catch (e) { threw = e; }
  has('[2] 图片广告缺 hash 要抛', threw && threw.message, '没有图片 hash');
}

{
  let threw = null;
  try {
    api.multiCreative({ name: 'x', imageHash: 'h' }, 'p1', [{ localeId: 6, title: 'T', body: 'B' }], '标签');
  } catch (e) { threw = e; }
  has('[2] 缺落地链接要抛', threw && threw.message, '没有落地链接');
}

/* ---------- [3] multiCreative：正常建 ---------- */

console.log('[3] multiCreative：正常建');

{
  const r = api.multiCreative(
    { name: '广告甲', imageHash: 'h1', link: 'https://a.example.com', cta: 'SHOP_NOW' },
    'p1',
    [
      { localeId: 6, title: 'Buy', body: 'Great', description: 'desc' },
      { localeId: 7, title: '购买', body: '很好' },
    ],
    '另一个标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[3] 有标签就用标签（不是广告名）', r.name, '另一个标签 创意');
  eq('[3] 是图片格式', spec.ad_formats, ['SINGLE_IMAGE']);
  eq('[3] 优化目标是语言', spec.optimization_type, 'LANGUAGE');
  eq('[3] cta 照抄', spec.call_to_action_types, ['SHOP_NOW']);
  eq('[3] 两条语言两条规则', spec.asset_customization_rules.length, 2);
  eq('[3] 第一条是默认', spec.asset_customization_rules[0].is_default, true);
  eq('[3] 第二条不是默认', spec.asset_customization_rules[1].is_default, undefined);
  eq('[3] 第一条的 locale', spec.asset_customization_rules[0].customization_spec.locales, [6]);
  eq('[3] 第二条的 locale', spec.asset_customization_rules[1].customization_spec.locales, [7]);
  /* 2026-11-28：descriptions 改成一门语言一份、无条件发（表里没这一列时文本是空串）。
     真机依据：Ads Manager「管理语言」中间编辑区能不能渲染，取决于 asset_feed_spec
     里有没有 descriptions + 规则里的 description_label 指回去；手动建的多语言广告
     那两条 description 的 text 本身就是空串，键在就渲染得出来。 */
  eq('[3] 每条语言一份描述（空也算）', spec.descriptions.length, 2);
  eq('[3] 没有描述的位是空串', spec.descriptions[1].text, '');
  eq('[3] 规则都带 description_label', [
    (spec.asset_customization_rules[0].description_label || {}).name,
    (spec.asset_customization_rules[1].description_label || {}).name,
  ], ['lang_6', 'lang_7']);
  /* 2.7.16：每条语言各存一份（label 名就是语言代码），不再按内容去重。
     真数据佐证：用户手动建的 45 条多语言广告，langs=2 时 bodies/titles/videos 全是 2 份，
     videos = ml_IN:… | ur_PK:…，每条规则引自己的语言代码。 */
  eq('[3] 图片每条语言一份', spec.images.length, 2);
  eq('[3] 图片带 adlabels', Array.isArray(spec.images[0].adlabels), true);
  eq('[3] 图片 label 是语言代码', [
    ((spec.images[0].adlabels || [])[0] || {}).name,
    ((spec.images[1].adlabels || [])[0] || {}).name,
  ], ['lang_6', 'lang_7']);
  eq('[3] object_story_spec 只有 page_id', JSON.parse(r.object_story_spec), { page_id: 'p1' });
}

{
  const r = api.multiCreative(AD, 'p1', [{ localeId: 6, title: 'T', body: 'B' }], '', 'ig9');
  eq('[3] 没有标签就用广告名', r.name, '广告甲 创意');
  /* 2026-11-28 字段名换代：instagram_actor_id 现在一律被拒
     （(#100) Param instagram_actor_id must be a valid Instagram account id），
     认的是 instagram_user_id。实测同一条创意：旧名 400、新名 200。 */
  eq('[3] 有 IG 就加 instagram_user_id', JSON.parse(r.object_story_spec), { page_id: 'p1', instagram_user_id: 'ig9' });
}

{
  const r = api.multiCreative(AD, 'p1', [{ localeId: 6, title: 'T', body: 'B', thumbnailUrl: 'https://t/1.jpg' }], '标签');
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[3] 视频广告是 SINGLE_VIDEO', spec.ad_formats, ['SINGLE_VIDEO']);
  eq('[3] 视频带缩略图', spec.videos[0].thumbnail_url, 'https://t/1.jpg');
  eq('[3] 视频 id 对', spec.videos[0].video_id, '1001');
}

{
  /* 语言没指定视频 → 用广告那条，缩略图也回落 */
  const r = api.multiCreative(
    { name: 'x', videoId: '2002', thumbnailUrl: 'https://t/ad.jpg', link: 'https://a' },
    'p1',
    [{ localeId: 6, title: 'T', body: 'B' }],
    '标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[3] 同一条视频才回落缩略图', spec.videos[0].thumbnail_url, 'https://t/ad.jpg');
}

{
  /* 语言换了一条视频、且没给缩略图 → 不能借用广告那条的缩略图 */
  const r = api.multiCreative(
    { name: 'x', videoId: '1001', thumbnailUrl: 'https://t/ad.jpg', link: 'https://a' },
    'p1',
    [{ localeId: 6, title: 'T', body: 'B', videoId: '9999' }],
    '标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[3] 换了一条视频时不借用广告的缩略图', spec.videos[0].thumbnail_url, undefined);
  eq('[3] 视频用的是语言里那条（不是广告那条）', spec.videos[0].video_id, '9999');
}

/* ---------- [4] multiCreative：相同内容只存一份 ---------- */

console.log('[4] multiCreative：相同内容只存一份');

{
  const r = api.multiCreative(
    { name: 'x', imageHash: 'h1', link: 'https://a' },
    'p1',
    [
      { localeId: 6, title: 'T', body: '同一个文案' },
      { localeId: 7, title: 'T2', body: '同一个文案' },
      { localeId: 8, title: 'T3', body: '另一个文案' },
    ],
    '标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  /* 2.7.16：文案相同也各存一份——label 名是「这份素材属于哪个语言」，
     一份素材只能声明一个语言，共用会让编辑器认不出来。 */
  eq('[4] 每条语言各存一份 body', spec.bodies.length, 3);
  eq('[4] 每条规则引自己的语言代码', [
    spec.asset_customization_rules[0].body_label.name,
    spec.asset_customization_rules[1].body_label.name,
    spec.asset_customization_rules[2].body_label.name,
  ], ['lang_6', 'lang_7', 'lang_8']);
  eq('[4] 图片也是每条一份', spec.images.length, 3);
  eq('[4] 链接也是每条一份', spec.link_urls.length, 3);
  eq('[4] 素材的 adlabels 与规则的 label 同名', [
    ((spec.bodies[0].adlabels || [])[0] || {}).name,
    spec.asset_customization_rules[0].body_label.name,
  ], ['lang_6', 'lang_6']);
}

{
  /* body 为空时用 title 顶上，反过来也一样 */
  const r = api.multiCreative(
    { name: 'x', imageHash: 'h1', link: 'https://a' },
    'p1',
    [{ localeId: 6, title: '只有标题' }],
    '标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[4] body 用标题顶上', spec.bodies[0].text, '只有标题');
  eq('[4] title 用标题', spec.titles[0].text, '只有标题');
}

/* ---------- [4b] 语言级值优先于广告级 ---------- */

console.log('[4b] 语言级值优先于广告级');

{
  const r = api.multiCreative(
    { name: 'x', imageHash: 'ad-hash', link: 'https://ad', cta: 'SHOP_NOW' },
    'p1',
    [{ localeId: 6, title: 'T', body: 'B', imageHash: 'lang-hash', link: 'https://lang' }],
    '标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[4b] 图片 hash 用语言级的', spec.images[0].hash, 'lang-hash');
  eq('[4b] 链接用语言级的', spec.link_urls[0].website_url, 'https://lang');
}

{
  const r = api.multiCreative(
    { name: 'x', imageHash: 'ad-hash', link: 'https://ad' },
    'p1',
    [{ localeId: 6, title: 'T', body: 'B', imageHash: 'lang-hash' }],
    '标签',
  );
  const spec = JSON.parse(r.asset_feed_spec);
  eq('[4b] 语言没给链接时才用广告级', spec.link_urls[0].website_url, 'https://ad');
  eq('[4b] 图片还是语言级那条', spec.images[0].hash, 'lang-hash');
}

/* ---------- [5] catalogCreative ---------- */

console.log('[5] catalogCreative');

{
  const r = api.catalogCreative({ name: '目录甲', productSetId: 'ps1' }, 'p1', '');
  eq('[5] 返回的是 { body } 形状', Object.keys(r).sort(), ['ad', 'body', 'langs', 'suffix']);
  eq('[5] 名字带「创意」', r.body.name, '目录甲 创意');
  eq('[5] product_set_id 在顶层', r.body.product_set_id, 'ps1');
  eq('[5] 不在 object_story_spec 里', JSON.parse(r.body.object_story_spec).product_set_id, undefined);
  eq('[5] 默认是单图', JSON.parse(r.body.object_story_spec).template_data.format_option, 'single_image');
}

{
  const r = api.catalogCreative({ name: 'x', formatOption: 'SINGLE_VIDEO' }, 'p1', '');
  eq('[5] formatOption 含 video 走单品视频', JSON.parse(r.body.object_story_spec).template_data.format_option, 'single_video');
}

{
  const r = api.catalogCreative({ name: 'x', formatOption: 'Carousel' }, 'p1', '');
  eq('[5] formatOption 含 carousel 走轮播', JSON.parse(r.body.object_story_spec).template_data.format_option, 'carousel');
}

{
  const r = api.catalogCreative({ name: 'x', formatOption: '古怪的东西' }, 'p1', '');
  eq('[5] 认不出的当成单图', JSON.parse(r.body.object_story_spec).template_data.format_option, 'single_image');
}

{
  const r = api.catalogCreative(
    { name: 'x', link: 'https://ad', languages: [{ link: 'https://lang', body: '正文', title: '标题', description: '描述' }], cta: 'SHOP_NOW', templateUrl: 'https://tpl' },
    'p1',
    'ig9',
  );
  const tpl = JSON.parse(r.body.object_story_spec).template_data;
  eq('[5] 广告级链接优先', tpl.link, 'https://ad');
  eq('[5] 正文进 message', tpl.message, '正文');
  eq('[5] 标题进 name', tpl.name, '标题');
  eq('[5] 描述进 description', tpl.description, '描述');
  eq('[5] cta 只写 type', tpl.call_to_action, { type: 'SHOP_NOW' });
  eq('[5] 模板链接照抄', tpl.template_url, 'https://tpl');
  eq('[5] 有 IG 就加 instagram_user_id', JSON.parse(r.body.object_story_spec).instagram_user_id, 'ig9');
  eq('[5] 多商品卡关掉', tpl.multi_share_end_card, false);
}

{
  const languages = [{ localeId: 6, body: '正文' }, { localeId: 7, body: '正文2' }];
  const r = api.catalogCreative({ name: 'x', languages: languages }, 'p1', '');
  eq('[5] 返回的 langs 就是输入的语言数组', r.langs, languages);
}

{
  const r = api.catalogCreative({ name: 'x', languages: [{ link: 'https://lang' }] }, 'p1', '');
  eq('[5] 没有广告级链接时用语言的', JSON.parse(r.body.object_story_spec).template_data.link, 'https://lang');
}

{
  const r = api.catalogCreative({ name: 'x' }, 'p1', '');
  const tpl = JSON.parse(r.body.object_story_spec).template_data;
  eq('[5] 没有链接就不写 link', tpl.link, undefined);
  eq('[5] 没有 cta 就不写 call_to_action', tpl.call_to_action, undefined);
}

/* ---------- [6] postCreative ---------- */

console.log('[6] postCreative');

{
  const r = api.postCreative({ name: '帖子甲', postId: '123_456' });
  eq('[6] 名字带「创意」', r.body.name, '帖子甲 创意');
  eq('[6] 引用帖子 id', r.body.object_story_id, '123_456');
  eq('[6] 没有 object_story_spec', r.body.object_story_spec, undefined);
  eq('[6] 没语言位给空数组', r.langs, []);
}

{
  const langs = [{ localeId: 6 }];
  const r = api.postCreative({ name: 'x', postId: '123_1', languages: langs });
  eq('[6] 有语言位就带上', r.langs, langs);
}

/* ---------- [7] 源码守护 ---------- */

console.log('[7] 源码守护');

const guards = [
  /* 2.7.16：按 kind 做桶去重已经删了——label 名必须是语言代码，一份素材只能声明
     一个语言，去重会让两个语言共用一份，Ads Manager「管理语言」认不出来。 */
  ['多语言 label 用语言代码（不再按 kind 做桶）',
    () => SRC.indexOf('const langLabel = String(l.locale') >= 0
      && SRC.indexOf("const key = kind + ':' + JSON.stringify(value);") < 0],
  ['多语言第一条标 is_default', () => SRC.indexOf('if (i === 0) rule.is_default = true;') >= 0],
  ['多语言校验 adlocale 范围', () => SRC.indexOf('l.localeId <= 0 || l.localeId >= 1001') >= 0],
  ['多语言查重复 locale', () => SRC.indexOf('if (locales.has(l.localeId)) throw new Error') >= 0],
  ['视频与图片按首语言决定', () => SRC.indexOf('const isVideo = !!((list[0].videoId || ad.videoId));') >= 0],
  ['多语言默认 cta 是 LEARN_MORE', () => SRC.indexOf("ad.cta || 'LEARN_MORE'") >= 0],
  ['目录广告 product_set_id 在顶层', () => SRC.indexOf('if (ad.productSetId) body.product_set_id = ad.productSetId;') >= 0],
  ['目录广告 cta 只写 type', () => SRC.indexOf('tpl.call_to_action = { type: ad.cta };') >= 0],
  ['目录广告不硬塞落地链接进 cta', () => SRC.indexOf('value 由商品链接提供') >= 0],
  ['帖子广告只有 object_story_id', () => SRC.indexOf('object_story_id: sid') >= 0],
];
for (const [name, fn] of guards) {
  let r = false;
  try { r = !!fn(); } catch (e) { r = false; }
  ok('守护：' + name, r === true, '源码里没找到');
}

/* ---------- 汇总 ---------- */

console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n' + '创意构建 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 创意构建全部通过（' + pass + ' 项）');
