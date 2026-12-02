/* 2.5.125 · 06 creativeAttempts：创意的降级链怎么生成
   跑：node tools/verify-m06-creative.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = fmt(got);
  const w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：「' + text + '」里没有「' + sub + '」');
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

/* 2.7.33：`dropKeys` 和 `pruneLabels` 连同它们服务的那两档一起删掉了，
   这里换成新降级链真正依赖的两个函数（都是函数声明，顺序不影响提升）。 */
const PARTS = [
  'function j(',
  'function thumbHashFor(',
  'function thumbErrorFor(',
  'function singleCreative(',
  'function specOf(',
  'function mapCreative(',
  'function withHashCovers(',
  'function withVideoPick(',
  'function videoIdsOf(',
  'function creativeAttempts(',
].map(sliceFn);

let factory;
try {
  factory = new Function(PARTS.join('\n') + '\n; return { creativeAttempts: creativeAttempts, singleCreative: singleCreative };');
} catch (e) {
  throw new Error('切出来的源码拼不起来：' + e.message);
}
const api = factory();

/* 一条「什么都有」的创意请求体 */
function richBody() {
  return {
    name: '创意 A',
    object_story_spec: JSON.stringify({
      page_id: '777',
      instagram_user_id: 'ig9',
      link_data: {
        message: '正文',
        link: 'https://example.test',
        thumbnail_url: 'https://img/t.jpg',
        image_url: 'https://img/i.jpg',
        picture: 'https://img/p.jpg',
        descriptions: ['副标题'],
        titles: ['标题'],
        display_url: 'example.test',
        link_urls: ['https://example.test'],
        call_to_action: { type: 'LEARN_MORE' },
      },
    }),
    asset_feed_spec: JSON.stringify({
      bodies: [{ text: '正文', adlabels: [] }],
      titles: [{ text: '标题', adlabels: [] }],
      descriptions: [{ text: '副标题', adlabels: [] }],
      link_urls: [{ website_url: 'https://example.test', adlabels: [] }],
      images: [{ hash: 'h1', adlabels: [] }],
      asset_customization_rules: [
        { customization_spec: { age_min: 18 }, title_label: 't1', description_label: 'd1', link_url_label: 'l1' },
      ],
    }),
  };
}

const AD = { videoId: '100', link: 'https://example.test', videoThumbnail: '' };
const LANGS = [{ body: '正文', title: '标题', description: '副标题', displayLink: 'example.test' }];

/* ---------- [1] 没有可降级的东西时只有一档 ---------- */
console.log('[1] 干净的创意只有「原样」一档');
{
  const body = { name: 'X', object_story_spec: JSON.stringify({ page_id: '7', link_data: { message: 'm' } }) };
  const list = api.creativeAttempts(body, AD, '777', LANGS, '');
  check('[1] 只有一档', list.length, 1);
  check('[1] label 是「原样」', list[0].label, '原样');
  check('[1] body 就是传进来的那份内容', JSON.parse(list[0].body.object_story_spec).link_data.message, 'm');
}

/* ---------- [2]/[3]/[4] 三档逐级删字段 ---------- */
console.log('[2] 不再有「删缩略图」这一档（删了就是自己造 1443226）');
{
  /* 老版本第一档是「去掉缩略图」，把 image_url 删掉再提交 —— 正是线上那条
     「video_data 栏位中指定 image_hash 或 image_url」报错的成因。
     现在封面只补不删：有目标户 hash 才换成 hash，没有就原样留着。 */
  const list = api.creativeAttempts(richBody(), AD, '777', LANGS, '');
  const labels = list.map((x) => x.label);
  ok('[2] 没有「去掉缩略图」这一档', labels.indexOf('去掉缩略图') < 0, labels.join('|'));

  const plain = list.find((x) => x.label === '原样');
  const oss = JSON.parse(plain.body.object_story_spec);
  check('[2] 原样档保留 thumbnail_url', oss.link_data.thumbnail_url, 'https://img/t.jpg');
  check('[2] 原样档保留 image_url', oss.link_data.image_url, 'https://img/i.jpg');
  check('[2] 原样档保留 picture', oss.link_data.picture, 'https://img/p.jpg');

  /* AD 没有 thumbHashes → 换封面那档跟「原样」内容一样，被去重掉了，这是对的 */
  ok('[2] 没有目标户 hash 时不凭空造「封面改用目标户图片」一档',
    labels.indexOf('封面改用目标户图片') < 0, labels.join('|'));

  /* 有 hash 时才多这一档，且是把 URL 换成 hash，不是把字段删空。
     注意：封面只长在视频上（video_data / asset_feed 的 videos），
     图片创意（link_data）没有封面这回事，给它加这一档是错的。 */
  const videoBody = () => ({
    name: '视频创意',
    object_story_spec: JSON.stringify({
      page_id: '777',
      video_data: { video_id: '100', message: '正文', image_url: 'https://img/i.jpg', call_to_action: { type: 'LEARN_MORE' } },
    }),
  });
  /* 2.7.29 起封面按「视频号 + 地址」分格：同一个视频在表里可以挂不同的图（口径 A）。
     所以夹具也要写成真实形状——body 里 image_url 是哪个地址，
     成功解析出来的 hash 就记在「视频号|那个地址」那一格。
     只塞裸 `100` 格是改之前的老形状，那时一次解析对全视频生效。 */
  const vidAd = { videoId: '100', thumbHashes: { '100|https://img/i.jpg': 'h9' } };
  const withHash = api.creativeAttempts(videoBody(), vidAd, '777', LANGS, '');
  const hb = withHash.find((x) => x.label === '封面改用目标户图片');
  ok('[2] 有目标户 hash 就加这一档', !!hb, withHash.map((x) => x.label).join('|'));
  if (hb) {
    const vd = JSON.parse(hb.body.object_story_spec).video_data;
    check('[2] 换成 image_hash', vd.image_hash, 'h9');
    ok('[2] 换封面不留 image_url（避免签名 URL 过期）', vd.image_url === undefined, JSON.stringify(vd.image_url));
    check('[2] 正文还在', vd.message, '正文');
    check('[2] 视频 id 不动', vd.video_id, '100');
  }

  /* 图片创意不该被塞封面档 */
  const imgList = api.creativeAttempts(richBody(), vidAd, '777', LANGS, '');
  ok('[2] 图片创意（link_data）不加封面档',
    !imgList.find((x) => x.label === '封面改用目标户图片'),
    imgList.map((x) => x.label).join('|'));
}

console.log('[3] 那两档删字段的降级已经不存在了');
{
  /* 2026-11-28 用户定：删字段的降级一律删除。
     真机（3 户 × 5 表）证明它们救不了任何真实失败——能过的原样也能过，
     真过不去的删了也一样过不去，只是把一条残缺的广告建出来。 */
  const list = api.creativeAttempts(richBody(), AD, '777', LANGS, '');
  const labels = list.map((x) => x.label);
  ok('[3] 没有「再去掉副标题与显示链接」', labels.indexOf('再去掉副标题与显示链接') < 0, labels.join('|'));
  ok('[3] 没有「只留视频、正文和链接」', labels.indexOf('只留视频、正文和链接') < 0, labels.join('|'));
  /* 每一档的标题、描述、图片、落地链接都得原封不动 */
  list.forEach(function (x) {
    const s = JSON.parse(x.body.object_story_spec);
    const ld = s.link_data || {};
    ok('[3] 「' + x.label + '」没动标题', (ld.titles || []).join() === '标题', JSON.stringify(ld.titles));
    ok('[3] 「' + x.label + '」没动描述', (ld.descriptions || []).join() === '副标题', JSON.stringify(ld.descriptions));
    ok('[3] 「' + x.label + '」没动图片', ld.image_url === 'https://img/i.jpg', JSON.stringify(ld.image_url));
    ok('[3] 「' + x.label + '」没动落地链接',
      (ld.link_urls || []).join() === 'https://example.test', JSON.stringify(ld.link_urls));
  });
}

console.log('[4] 语言位视频统一改引（副语言位视频读不到时的救法）');
{
  /* 2026-11-28 真机 w2：主语言位视频 36/36 可读，副语言位 36/36 全 100/33，
     照原样发必回 1885395「视频不存在或不属于该账户」；把两位都指到主视频后
     三个测试户创意全 200。这是**降级**（副语言位的受众看到主语言位的视频），
     所以只在原样被拒之后才试，并且要标 degraded。 */
  const feed = () => ({
    name: '多语言创意',
    object_story_spec: JSON.stringify({ page_id: '777' }),
    asset_feed_spec: JSON.stringify({
      bodies: [{ text: '正文', adlabels: [{ name: 'ml_IN' }] }],
      videos: [
        { video_id: '100', adlabels: [{ name: 'ml_IN' }], thumbnail_hash: 'hA' },
        { video_id: '200', adlabels: [{ name: 'ur_PK' }], thumbnail_hash: 'hB' },
      ],
      asset_customization_rules: [{ is_default: true, video_label: { name: 'ml_IN' } }],
    }),
  });
  /* 只给主视频解析出封面，副视频那条故意不给（真机上它也读不到） */
  const ad = { videoId: '100', languages: [{ videoId: '100' }, { videoId: '200' }], thumbHashes: { '100|': 'hA' } };
  const list = api.creativeAttempts(feed(), ad, '777', [{ body: '一' }, { body: '二' }], '');
  const labels = list.map((x) => x.label);
  ok('[4] 没有统一改引主视频档', labels.indexOf('语言位视频统一改引主视频 100') < 0, labels.join('|'));
  ok('[4] 没有统一改引备用视频档', labels.indexOf('语言位视频统一改引备用视频 200') < 0, labels.join('|'));
  ok('[4] 每一档都保留各自语言视频', list.every(x => JSON.stringify(JSON.parse(x.body.asset_feed_spec).videos.map(v=>v.video_id)) === JSON.stringify(['100','200'])), labels.join('|'));

  const main = list[0];
  const vids = JSON.parse(main.body.asset_feed_spec).videos;
  check('[4] 两个语言位保留原视频对应', vids.map((v) => v.video_id), ['100', '200']);
  check('[4] 副语言视频自己的封面仍在',
    vids[1].thumbnail_hash, 'hB');
  check('[4] 原本就指主视频的那位封面还在', vids[0].thumbnail_hash, 'hA');
  check('[4] 语言标签一个没动', vids.map((v) => v.adlabels[0].name), ['ml_IN', 'ur_PK']);
  check('[4] 正文还在', (JSON.parse(main.body.asset_feed_spec).bodies || []).length, 1);
  check('[4] 定制规则还在', (JSON.parse(main.body.asset_feed_spec).asset_customization_rules || []).length, 1);

  /* 广告和 asset_feed 里都只有一条视频时，这一档等于原样，去重会自动吃掉 */
  const oneFeed = () => ({
    name: '多语言创意',
    object_story_spec: JSON.stringify({ page_id: '777' }),
    asset_feed_spec: JSON.stringify({
      bodies: [{ text: '正文', adlabels: [{ name: 'ml_IN' }] }, { text: '二', adlabels: [{ name: 'ur_PK' }] }],
      videos: [
        { video_id: '100', adlabels: [{ name: 'ml_IN' }], thumbnail_hash: 'hA' },
        { video_id: '100', adlabels: [{ name: 'ur_PK' }], thumbnail_hash: 'hA' },
      ],
      asset_customization_rules: [{ is_default: true, video_label: { name: 'ml_IN' } }],
    }),
  });
  const oneVid = { videoId: '100', languages: [{ videoId: '100' }], thumbHashes: { '100|': 'hA' } };
  const one = api.creativeAttempts(oneFeed(), oneVid, '777', [{ body: '一' }, { body: '二' }], '').map((x) => x.label);
  ok('[4] 只有一条视频时不加改引这一档',
    !one.some((l) => l.indexOf('语言位视频统一改引') === 0), one.join('|'));

  /* 单语言的 object_story_spec 创意里没有 asset_feed_spec.videos，不改任何东西 */
  const single = api.creativeAttempts(richBody(), ad, '777', LANGS, '').map((x) => x.label);
  ok('[4] 没有 asset_feed.videos 时不加改引这一档',
    !single.some((l) => l.indexOf('语言位视频统一改引') === 0), single.join('|'));
}

/* ---------- [5] Instagram 绑定 ---------- */
console.log('[5] 有 Instagram 绑定才加「去掉 Instagram 绑定」');
{
  const withIg = api.creativeAttempts(richBody(), AD, '777', LANGS, '');
  const b = withIg.find((x) => x.label === '去掉 Instagram 绑定');
  ok('[5] 有 ig 就有这一档', !!b);
  if (b) {
    const oss = JSON.parse(b.body.object_story_spec);
    check('[5] instagram_user_id 删掉', oss.instagram_user_id, undefined);
    check('[5] page_id 留着', oss.page_id, '777');
  }

  const body = richBody();
  const oss = JSON.parse(body.object_story_spec);
  delete oss.instagram_user_id;
  body.object_story_spec = JSON.stringify(oss);
  const noIg = api.creativeAttempts(body, AD, '777', LANGS, '');
  ok('[5] 没 ig 就不加这一档', !noIg.find((x) => x.label === '去掉 Instagram 绑定'));
}

/* ---------- [6] 多语言才加「退回单语言」 ---------- */
console.log('[6] 多语言才退回单语言');
{
  const one = api.creativeAttempts(richBody(), AD, '777', [{ body: '只有一个' }], '');
  ok('[6] 单语言不加这一档', !one.find((x) => x.label === '退回单语言'));

  /* 2026-11-28 用户定：多语言建不成不许退回单语言。
     以前这里有两条「勾了开关就加这一档 / 默认不加」的断言，现在这一档整个不存在了，
     这里改成守门人：**不管语言位几个、开关怎么传，链里都不许出现它**。
     第六个参数已经不从函数签名上接了，多传一个 true 也只是被忽略。 */
  const vidAd = { videoId: '100', link: 'https://example.test', thumbHashes: { '100|': 'h7' } };
  const twoLangs = api.creativeAttempts(richBody(), vidAd, '777', [
    { body: '第一个语种' }, { body: '第二个语种' },
  ], '');
  ok('[6] 两语言位没有这一档', !twoLangs.find((x) => x.label === '退回单语言'),
    twoLangs.map((x) => x.label).join('|'));
  const threeLangs = api.creativeAttempts(richBody(), vidAd, '777', [
    { body: '第一个语种', title: '标题一' },
    { body: '第二个语种', title: '标题二' },
    { body: '第三个语种', title: '标题三' },
  ], '');
  ok('[6] 三语言位也没有这一档', !threeLangs.find((x) => x.label === '退回单语言'),
    threeLangs.map((x) => x.label).join('|'));
  /* 就算调用方还硬塞第六个参数 true（老调用点、别处代码），也不许冒出这一档。
     传多一个实参对 JS 无害，关键是函数体里已经没有那段了。 */
  const forced = api.creativeAttempts(richBody(), vidAd, '777', [
    { body: '第一个语种' }, { body: '第二个语种' },
  ], '', true);
  ok('[6] 硬塞 true 也加不出这一档', !forced.find((x) => x.label === '退回单语言'),
    forced.map((x) => x.label).join('|'));
  ok('[6] 三语言位那条链里不许出现第二个/第三个语种的文案',
    threeLangs.every((x) => JSON.stringify(x.body).indexOf('第三个语种') < 0),
    threeLangs.map((x) => x.label).join('|'));

  /* 帖子 / 目录的形态本身是 object_story_id / product_set_id。
     「退回单语言」走的是 singleCreative，会造出普通视频或图片创意——
     帖子引用、商品集一起丢掉，用户拿到一条「建成了」的普通广告，比拿到报错糟得多。 */
  for (const kind of ['post', 'catalog']) {
    /* 第六个参数给 true（开关打开），帖子/目录仍然不该出现这一档：
       它们退单语言不是「少几个语种」，是变成另一种广告。 */
    const k = api.creativeAttempts(richBody(), Object.assign({}, vidAd, { kind }), '777',
      [{ body: '一' }, { body: '二' }], '', true);
    ok('[6] ' + kind + ' 不加退回单语言（那一档会变成另一种广告）',
      !k.find((x) => x.label === '退回单语言'), k.map((x) => x.label).join('|'));
  }
}

/* ---------- [7] 兜底档造不出来就不加 ---------- */
console.log('[7] 造不出单语言创意就不加这一档（不因为兜底失败连累整条链）');
{
  /* 图片广告没有 image_hash → singleCreative 会抛 */
  const ad = { link: 'https://example.test' };
  let threw = null;
  let list = null;
  try {
    list = api.creativeAttempts(richBody(), ad, '777', [{ body: '一' }, { body: '二' }], '', true);
  } catch (e) { threw = e; }
  check('[7] 兜底档造不出来也不抛（不连累整条链）', threw && threw.message, null);
  ok('[7] 没有这一档', !(list || []).find((x) => x.label === '退回单语言'));
  ok('[7] 别的档还在', (list || []).length >= 1);
}

/* ---------- [8] 去重 ---------- */
console.log('[8] 两档内容一模一样只留一档');
{
  const body = { name: 'X', object_story_spec: JSON.stringify({ link_data: { message: 'm', titles: ['t'] } }) };
  const list = api.creativeAttempts(body, AD, '777', LANGS, '');
  const sigs = list.map((x) => JSON.stringify(x.body));
  check('[8] 没有重复的 body', new Set(sigs).size, sigs.length);
}

/* ---------- [9] 不改入参 ---------- */
console.log('[9] 不改传进来的 body');
{
  const body = richBody();
  const before = JSON.stringify(body);
  api.creativeAttempts(body, AD, '777', LANGS, 'ig9');
  check('[9] 原 body 没被改', JSON.stringify(body), before);
}

/* ---------- [10] 封面只补不删 ---------- */
console.log('[10] 两种 spec 的封面字段任何一档都不删');
{
  const body = {
    name: 'X',
    object_story_spec: JSON.stringify({ link_data: { message: 'm', thumbnail_url: 'https://t' } }),
    asset_feed_spec: JSON.stringify({ bodies: [{ text: 'm' }], images: [{ hash: 'h' }] }),
  };
  const list = api.creativeAttempts(body, AD, '777', LANGS, '');
  /* 以前这里验的是「一路降到底 images 才收」，那两档删掉了，改成守门：
     不管几档，封面和图片资产都得原样在。 */
  ok('[10] 每一档都留着 asset_feed 的 images',
    list.every((x) => ((JSON.parse(x.body.asset_feed_spec).images) || []).length === 1),
    list.map((x) => x.label).join('|'));
  ok('[10] 每一档都留着 bodies',
    list.every((x) => (JSON.parse(x.body.asset_feed_spec).bodies || []).length === 1));
  ok('[10] 每一档都留着缩略图',
    list.every((x) => JSON.parse(x.body.object_story_spec).link_data.thumbnail_url === 'https://t'));
}

/* ---------- [11] 源码守护 ---------- */
console.log('[11] 源码守护');
const BODY = PARTS[PARTS.length - 1];
const guards = [
  ['降级链有「原样」这一档', /add\('原样', body\);/.test(BODY)],
  ['去重按 JSON 签名', /if \(seen\.has\(sig\)\) return;/.test(BODY)],
  ['删字段的两档已经不在了', BODY.indexOf('再去掉副标题与显示链接') < 0 && BODY.indexOf('只留视频、正文和链接') < 0],
  ['删字段的辅助函数也删干净了', BODY.indexOf('SUBTITLE_KEYS') < 0 && BODY.indexOf('SUBTITLE_LABELS') < 0],
  ['Instagram 那档在 hashed 上删（封面跟着走）', /mapCreative\(hashed, \(s, key\) => \{/.test(BODY) && /delete s\.instagram_user_id;/.test(BODY)],
  ['禁止 creativeAttempts 把不同语言统一换主视频', !/withVideoPick\(hashed, vid\)/.test(BODY)],
  /* 2026-11-28 用户定：多语言建不成不许退回单语言，这一档整个删掉。
     下面三条就是「删干净了」的守门人——任何一条变红都说明这一档又长回来了。 */
  ['降级链里没有「退回单语言」这一档', BODY.indexOf("add('退回单语言'") < 0],
  ['降级链里不再出现 allowLangFallback', BODY.indexOf('allowLangFallback') < 0],
  ['降级链里不再出现 singleCreative(ad, pageId, langs[0]', BODY.indexOf('singleCreative(ad, pageId, langs[0]') < 0],
  ['尾部注释写明为什么不许加回来',
    /没有\*\*「退回单语言」这[一那]档/.test(BODY) && /会把一条广告悄悄变成另一条/.test(BODY)],
  /* 封面只补不删：这三条一破，1443226 就会回来 */
  ['降级链不再删 thumbnail_url', !/delete [a-z.]*thumbnail_url/.test(BODY.replace(/delete v\.thumbnail_url;/g, ''))],
  ['降级链不再删 image_url', BODY.indexOf('delete ') < 0 || !/delete [^;\n]*image_url/.test(BODY)],
  ['降级链不再删 picture', !/delete [^;\n]*\bpicture\b/.test(BODY)],
  ['封面换 hash 走 withHashCovers', BODY.indexOf('withHashCovers(body, ad)') >= 0],
];
for (const [name, cond] of guards) ok('[11] ' + name, cond);

/* ---------- [12] 单语言视频：显示链接与描述是两个字段 ----------
   2026-12-02 更正。以前这里把「显示链接」写进 video_data.link_description，
   依据是 2026-11-27 观察到手建的广告 60/60 都把这个字段填成网址。
   那次观察只说明 Meta 自家 UI 的写入习惯，不代表字段语义——
   Meta 官方对 video_data.link_description 的定义是
   "Link description of the video. Overwrites the description in the video post on Facebook"，
   它是**描述**。于是每条视频广告的描述栏里都被塞了一个网址（用户当场看到的症状）。

   现在两列各归各的：
     Display Link      → call_to_action.value.link_caption（原生界面「显示链接」读的就是它）
     Link Description  → video_data.link_description（但像网址的不发、太长的不发）
   这一段把六种组合都钉住，别再改回去。 */
console.log('[12] 视频创意的显示链接与描述各归各的');
{
  const AD2 = { videoId: '100', link: 'https://example.test', thumbHashes: { 100: 'h1' }, cta: 'DOWNLOAD' };
  function oss(one) {
    const out = api.singleCreative(AD2, '777', one, '');
    return JSON.parse(out.object_story_spec).video_data;
  }
  const capOf = (v) => (v.call_to_action && v.call_to_action.value && v.call_to_action.value.link_caption) || '';

  const onlyDl = oss({ body: 'b', title: 't', displayLink: 'netflix.com', description: '' });
  check('[12] 只有 Display Link 时进 link_caption', capOf(onlyDl), 'netflix.com');
  ok('[12] 只有 Display Link 时不往描述栏里写地址',
    !('link_description' in onlyDl), onlyDl);

  const bothSame = oss({ body: 'b', displayLink: 'play.google.com/store', description: 'play.google.com/store' });
  check('[12] 两列同值时 link_caption 照写', capOf(bothSame), 'play.google.com/store');
  ok('[12] 两列同值时不重复写进描述栏', !('link_description' in bothSame), bothSame);

  const bothDiff = oss({ body: 'b', displayLink: '4399.com', description: '限时下载，点开就送' });
  check('[12] 显示链接与描述不同时，显示链接进 link_caption', capOf(bothDiff), '4399.com');
  check('[12] 描述进 link_description（它本来就是描述）', bothDiff.link_description, '限时下载，点开就送');

  const descOnly = oss({ body: 'b', displayLink: '', description: '新一代小游戏，免安装' });
  ok('[12] 没有 Display Link 时 link_caption 不写（写空串会顶掉 Meta 默认）',
    !capOf(descOnly), JSON.stringify(descOnly));
  check('[12] 描述照样发', descOnly.link_description, '新一代小游戏，免安装');

  const descUrl = oss({ body: 'b', displayLink: '', description: 'https://evil.test/x' });
  ok('[12] Link Description 列里塞的是网址时不进描述栏',
    !('link_description' in descUrl), descUrl);

  const descTooLong = oss({ body: 'b', displayLink: '', description: '啊'.repeat(220) });
  ok('[12] 描述过长不发（那是正文，不是描述）', !('link_description' in descTooLong));

  const empty = oss({ body: 'b', displayLink: '', description: '' });
  ok('[12] 两列都空时两个字段都不发',
    !('link_description' in empty) && !capOf(empty));

  const noSlashDot = oss({ body: 'b', displayLink: '', description: '限时优惠' });
  check('[12] 不带点也不带斜杠的短词当描述发', noSlashDot.link_description, '限时优惠');

  check('[12] 图片广告的显示链接还是走 caption（这条没改）',
    JSON.parse(api.singleCreative({ link: 'https://e.test', imageHash: 'ih' }, '777',
      { body: 'b', displayLink: 'shown.test', description: 'desc' }, '').object_story_spec).link_data.caption,
    'shown.test');
}

/* ---------- [13] 显示链接与描述的源码守护 ---------- */
console.log('[13] 显示链接与描述的源码守护');
{
  const at = SRC.indexOf('function singleCreative(');
  const body = SRC.slice(at, SRC.indexOf('\n  function multiCreative('));
  /* 图片分支还在发 caption（那侧 Meta 认这个名字），所以只能盯**视频那段**：
     从 `if (videoId) {` 到 `} else {` 之间不许出现裸 caption 键。 */
  const vAt = body.indexOf('if (videoId) {');
  const vEnd = body.indexOf('} else {', vAt);
  const vSeg = vAt >= 0 && vEnd > vAt ? body.slice(vAt, vEnd) : '';
  /* 注释里会写到 caption / link_description（解释为什么不那么用），先剥掉注释再判代码。 */
  const vCode = vSeg.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  ok('[13] 视频分支没有把 caption 当显示链接使',
    vCode.length > 0 && vCode.indexOf('data.caption') < 0, vCode.slice(-160));
  ok('[13] 显示链接写进 cta.value.link_caption（原生界面读的就是这里）',
    /value: Object\.assign\(\{\}, cta\.value, \{ link_caption: dl \}\)/.test(vCode), vCode.slice(-200));
  ok('[13] link_description 只装描述，不再装显示链接',
    /data\.link_description = desc;/.test(vCode) && !/data\.link_description = dl;/.test(vCode),
    vCode.slice(-300));
  ok('[13] 描述是网址时不发（同值 / 带斜杠点 / 无空格都算网址）',
    /const looksLikeLink = !!desc && \(/.test(body) && /desc === dl/.test(body));
  ok('[13] 描述有长度上限',
    /const DESC_MAX = \d+;/.test(body) && /desc\.length <= DESC_MAX/.test(body));
  ok('[13] 图片分支仍然发 caption', /if \(l\.displayLink\) data\.caption = l\.displayLink;/.test(body));
}

/* ---------- 汇总 ---------- */
/* [14] 表里指定的 Instagram 身份要真的发进创意（codex 第 9 条 + 口径 A）
   以前 06/plan.js 两列一次都没读，挂哪个 IG 完全由「主页绑了哪个」现查决定。
   口径 A（2026-11-27 用户定）：表里写了就照表，没写才回落到现查。
   这里验「传进来的 igId 真的落在请求体里」这一段。 */
{
  const ADI = { name: 'A', videoId: '100', link: 'https://example.test', thumbHashes: { 100: 'h1' }, cta: 'DOWNLOAD' };
  const oneI = { body: '正文', title: '标题', videoId: '100' };
  const specWith = (ig) => JSON.parse(api.singleCreative(ADI, '777', oneI, ig).object_story_spec);
  check('[14] 视频创意带上表里给的 instagram_user_id', specWith('2900000000006151').instagram_user_id, '2900000000006151');
  check('[14] IG 与 page_id 并列在 object_story_spec 顶层', specWith('2900000000006151').page_id, '777');
  check('[14] 没给 IG 时请求体里没有这个键', 'instagram_user_id' in specWith(''), false);

  /* 用真实形状：singleCreative 返回的 object_story_spec 是 JSON 字符串，
     不是对象。测试里手搓一个对象进去，specOf/dropKeys 那一套按字符串走，
     「去掉 Instagram 绑定」这一档就永远加不上——那是测试的错，不是产品的错。 */
  const body = api.singleCreative(ADI, '777', oneI, 'ig9');
  const tries = api.creativeAttempts(body, ADI, '777', [oneI], 'ig9', false);
  const labels = tries.map((x) => x.label);
  /* 口径 A 的代价：表里的 IG 可能不属于这条广告的主页，Meta 会回 1772103。
     必须有这一档兜住，否则一条 IG 写错的广告会整条建不出来。 */
  check('[14] 降级链里有「去掉 Instagram 绑定」这一档', labels.indexOf('去掉 Instagram 绑定') >= 0, true);
  const noIg = JSON.parse(tries.filter((x) => x.label === '去掉 Instagram 绑定')[0].body.object_story_spec);
  check('[14] 去掉 IG 那一档确实没有 instagram_user_id', 'instagram_user_id' in noIg, false);
  check('[14] 去掉 IG 那一档保留了 page_id', noIg.page_id, '777');

  const adImg = { name: 'A', link: 'https://example.test', imageHash: 'h1', cta: 'DOWNLOAD' };
  const specImg = (ig) => JSON.parse(api.singleCreative(adImg, '777', { body: '正文', title: '标题' }, ig).object_story_spec);
  check('[14] 图片创意也带 instagram_user_id', specImg('ig5').instagram_user_id, 'ig5');
}
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n创意降级链 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 创意降级链全部通过（' + pass + ' 项）');
