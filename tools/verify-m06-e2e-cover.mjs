/* 06「导入到户（重建）」全链路：从 CSV 到 adcreatives，
   看第一次提交出去的创意 body 里到底带不带封面。

   线上那条 1443226 的原话是「请在 object_story_spec 的 video_data 栏位中
   指定 image_hash 或 image_url」。所以这里不看代码意图，只看发出去的字节：
   单语言视频、多语言视频两条都要在**第一次**提交时就有封面字段。

   跑：node tools/verify-m06-e2e-cover.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');
const PLAN = fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：「' + String(text).slice(0, 200) + '」里没有「' + sub + '」');
}
function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = src.indexOf('{', at);
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

/* ---------- 只把「造创意」这一层搬出来跑 ---------- */
const j = (v) => JSON.stringify(v);
const CACHE = 'const thumbCache = new Map();\nconst hashCache = new Map();\n'
  + 'function hashKey(a, v) { return a + "|" + String(v); }\n'
  + 'function thumbKey(a, v, u) { return a + "|" + String(v) + "|" + String(u || ""); }\n'
  + 'const uploadInFlight = new Map();\nconst thumbGen = new Map();\n'
  + 'function thumbGeneration(a, v) { return thumbGen.get(hashKey(a, v)) || 0; }\n';

const CRE_BODY = [
  CACHE,
  sliceFn(SRC, 'function thumbHashFor('),
  sliceFn(SRC, 'function thumbErrorFor('),
  sliceFn(SRC, 'function specOf('),
  sliceFn(SRC, 'function mapCreative('),
  /* 2.7.33：`dropKeys` / `pruneLabels` 连同它们服务的那两档一起删掉了，
     换成新降级链真正依赖的两个函数。 */
  sliceFn(SRC, 'function withVideoPick('),
  sliceFn(SRC, 'function videoIdsOf('),
  /* labeled 是 multiCreative 内部的闭包，切不出来也不用切：
     下面 multiCreative 整段搬进来，它自己的 labeled 就在里面。 */
  sliceFn(SRC, 'function singleCreative('),
  sliceFn(SRC, 'function multiCreative('),
  sliceFn(SRC, 'function catalogCreative('),
  sliceFn(SRC, 'function postCreative('),
  sliceFn(SRC, 'function withHashCovers('),
  sliceFn(SRC, 'function creativeAttempts('),
  sliceFn(SRC, 'function withEnhance('),
  sliceFn(SRC, 'function creativeBodies('),
  sliceFn(SRC, 'function bodiesFor('),
  '; return { singleCreative, multiCreative, creativeAttempts, creativeBodies, withHashCovers };'
].join('\n');

function makers() {
  const fn = eval('(' + 'function (j) { ' + CRE_BODY + ' }' + ')');
  return fn(j);
}

/* ---------- 只把「从表格行到计划」这一层搬出来跑 ---------- */
/* plan.js 是 IIFE 挂到 globalThis.FBImportPlan 上的，整份跑最省事，
   也不会漏掉 buildPlan 依赖的小函数（pixelOf、optimizationGoalOf…）。 */
function planner() {
  new Function('globalThis', PLAN)(globalThis);
  return globalThis.FBImportPlan;
}

function sheetWith(headers, row) {
  return { headers: headers, rows: [row] };
}

async function main() {
  console.log('[1] 单语言视频广告：第一次提交就带 image_hash，不是先失败一次再补');
  {
    const m = makers();
    /* prepareVideoThumbnails 已经跑过，ad 上挂着目标户拿到的 hash */
    const ad = { name: 'A', videoId: '100', imageHash: '', thumbnailUrl: '', cta: 'LEARN_MORE', link: 'https://example.test/', languages: [{ localeId: 6, body: '正文', title: '', description: '', link: 'https://example.test/', videoId: '' }], thumbHashes: { 100: 'HASH_TARGET' } };
    const parts = m.creativeBodies({ pageId: '777', name: 'S' }, ad, '777', '');
    const first = JSON.parse(parts[0].body.object_story_spec);
    check('[1] video_id 在', first.video_data.video_id, '100');
    check('[1] 第一次就有 image_hash（目标户的）', first.video_data.image_hash, 'HASH_TARGET');
    check('[1] 同一份里不该同时有 image_url', first.video_data.image_url, undefined);
  }

  console.log('[2] 没有 hash 但有表内地址：第一次发的是 image_url，不是空着');
  {
    const m = makers();
    const ad = { name: 'A', videoId: '100', thumbnailUrl: 'https://example.test/cover.jpg', cta: 'LEARN_MORE', link: 'https://example.test/', languages: [{ localeId: 6, body: '正文', link: 'https://example.test/', videoId: '' }] };
    const parts = m.creativeBodies({ pageId: '777', name: 'S' }, ad, '777', '');
    const first = JSON.parse(parts[0].body.object_story_spec);
    check('[2] 用表里那列当 image_url', first.video_data.image_url, 'https://example.test/cover.jpg');
  }

  console.log('[3] 两样都没有：本地就拦住，不发一个必然被 1443226 拒的请求');
  {
    const m = makers();
    const ad = { name: 'A', videoId: '100', cta: 'LEARN_MORE', link: 'https://example.test/', thumbErrors: { 100: '视频 100 没有可用的缩略图' }, languages: [{ localeId: 6, body: '正文', link: 'https://example.test/', videoId: '' }] };
    let msg = '';
    try { m.creativeBodies({ pageId: '777', name: 'S' }, ad, '777', ''); } catch (e) { msg = e.message; }
    has('[3] 说清是封面', msg, '拿不到封面');
    has('[3] 带上自动解析失败的原因', msg, '没有可用的缩略图');
    ok('[3] 不该把「视频要共享」当成原因', msg.indexOf('共享') < 0, msg);
  }

  console.log('[4] 多语言视频广告：videos[] 用 thumbnail_hash（不是 image_hash）');
  {
    const m = makers();
    const ad = {
      name: 'A', videoId: '100', cta: 'LEARN_MORE', link: 'https://example.test/',
      thumbHashes: { 100: 'HASH_TARGET' },
      languages: [
        { localeId: 6, body: 'b1', title: 't1', link: 'https://example.test/', videoId: '' },
        { localeId: 7, body: 'b2', title: 't2', link: 'https://example.test/', videoId: '' }
      ]
    };
    const parts = m.creativeBodies({ pageId: '777', name: 'S' }, ad, '777', '');
    const feed = JSON.parse(parts[0].body.asset_feed_spec);
    check('[4] 是 SINGLE_VIDEO', feed.ad_formats, ['SINGLE_VIDEO']);
    const vids = feed.videos || [];
    ok('[4] 有 videos 资产', vids.length >= 1, JSON.stringify(vids));
    check('[4] videos 里用 thumbnail_hash', vids[0].thumbnail_hash, 'HASH_TARGET');
    check('[4] 同时不该有 thumbnail_url', vids[0].thumbnail_url, undefined);
    ok('[4] videos 里不该出现 image_hash（那是 video_data 的字段）', vids[0].image_hash === undefined, JSON.stringify(vids[0]));
    const rules = feed.asset_customization_rules || [];
    ok('[4] 规则里的 video_label 指向真实存在的资产',
      rules.every((r) => !r.video_label || vids.some((v) => (v.adlabels || []).some((x) => x.name === r.video_label.name))),
      JSON.stringify(rules));
  }

  console.log('[5] 降级链里不再有「删封面」这一档（那是自己造 1443226）');
  {
    const m = makers();
    const ad = { name: 'A', videoId: '100', cta: 'LEARN_MORE', link: 'https://example.test/', thumbnailUrl: 'https://example.test/cover.jpg', languages: [{ localeId: 6, body: '正文', link: 'https://example.test/', videoId: '' }] };
    const list = m.creativeAttempts(m.creativeBodies({ pageId: '777', name: 'S' }, ad, '777', '')[0].body, ad, '777', ad.languages, '');
    const labels = list.map((t) => t.label);
    ok('[5] 没有「去掉缩略图」这一档', labels.every((x) => x !== '去掉缩略图'), labels.join(','));
    for (const t of list) {
      const oss = t.body.object_story_spec ? JSON.parse(t.body.object_story_spec) : null;
      const vd = oss && oss.video_data;
      if (!vd) continue;
      ok('[5] 每一档的 video_data 都还有封面（' + t.label + '）',
        !!(vd.image_hash || vd.image_url), JSON.stringify(vd));
    }
  }

  console.log('[6] 任何一档都不许毁掉 adlabels 的名字');
  {
    /* 2.7.33：「再去掉副标题与显示链接」和「只留视频、正文和链接」两档删掉了，
       因为它们救不了任何真实失败。但它们当年守着的这条铁律还得有人守：
       asset_feed_spec.bodies[].adlabels 里那个 name 是标签名，删掉它，
       规则里的 body_label 就指向不存在的标签，Meta 必拒（1885985 一类）。
       所以改成对**整条降级链的每一档**都验一遍。 */
    const m = makers();
    const ad = {
      name: 'A', videoId: '100', cta: 'LEARN_MORE', link: 'https://example.test/',
      thumbHashes: { 100: 'H' },
      languages: [
        { localeId: 6, body: 'b1', title: 't1', link: 'https://example.test/', videoId: '' },
        { localeId: 7, body: 'b2', title: 't2', link: 'https://example.test/', videoId: '' }
      ]
    };
    const list = m.creativeAttempts(m.creativeBodies({ pageId: '777', name: 'S' }, ad, '777', '')[0].body, ad, '777', ad.languages, '');
    ok('[6] 降级链不是空的', list.length > 0, list.map((t) => t.label).join(','));
    ok('[6] 那两档删字段的降级确实不在了',
      !list.find((t) => t.label === '再去掉副标题与显示链接' || t.label === '只留视频、正文和链接'),
      list.map((t) => t.label).join(','));
    for (const t of list) {
      const feed = JSON.parse(t.body.asset_feed_spec || '{}');
      ok('[6] 「' + t.label + '」bodies 的标签名还在',
        (feed.bodies || []).every((b) => (b.adlabels || []).every((x) => !!x.name)), JSON.stringify(feed.bodies));
      ok('[6] 「' + t.label + '」videos 的标签名还在',
        (feed.videos || []).every((v) => (v.adlabels || []).every((x) => !!x.name)), JSON.stringify(feed.videos));
      const rules = feed.asset_customization_rules || [];
      ok('[6] 「' + t.label + '」规则里剩下的 label 都能在资产里找到', rules.every((r) => {
        const keys = ['body_label', 'title_label', 'description_label', 'video_label', 'link_url_label', 'image_label', 'call_to_action_type_label'];
        return keys.every((k) => {
          if (!r[k] || !r[k].name) return true;
          const pool = k === 'body_label' ? feed.bodies : k === 'title_label' ? feed.titles
            : k === 'description_label' ? feed.descriptions : k === 'video_label' ? feed.videos
              : k === 'image_label' ? feed.images : k === 'link_url_label' ? feed.link_urls : null;
          if (!pool) return true;
          return pool.some((x) => (x.adlabels || []).some((y) => y.name === r[k].name));
        });
      }), JSON.stringify(rules));
    }
  }

  console.log('[7] 表里没填 Video Thumbnail URL 也照样能走：封面靠自动解析');
  {
    /* 这一段是用户原始诉求的那条路：01 导出的表里根本没有 Video Thumbnail URL 列，
       所以「缺这一列」不能当成拦路条件，只能是「到时候自动去取」。 */
    const p = planner();
    const headers = ['Campaign Name', 'Ad ID', 'Ad Set Name', 'Ad Name', 'Default Language', 'Title', 'Body', 'Link', 'Video ID'];
    const row = ['C', '', 'S', 'A', 'English (US)', '标题', '正文', 'https://example.test/', 'v:1234567'];
    const plan = p.buildPlan(sheetWith(headers, row), { pixelId: 'O' });
    const ad = plan.campaigns[0].adsets[0].ads[0];
    check('[7] 认出是视频广告', ad.kind, 'video');
    check('[7] 记下了视频 ID', ad.videoId, '1234567');
    check('[7] 表里没有封面地址就是空着（不是报错）', ad.thumbnailUrl, '');
    ok('[7] 计划阶段不该因为缺封面拦住', (plan.warnings || []).every((w) => w.indexOf('封面') < 0), JSON.stringify(plan.warnings));
  }

  console.log('[8] 源码守护：这几个字面量一没，线上就会退回「先失败一次」');
  {
    has('[8] 第二轮先把新封面写回基准 body', SRC, 'withHashCovers(part.body, ad || part.ad)');
    has('[8] 换语言位不借主视频封面', SRC, "vid === String(ad.videoId || '') ? ad.thumbnailUrl : ''");
    has('[8] 撞封面错就跳出内层循环（别盲试）', SRC, 'if (isCoverMissing(e)) {');
    has('[8] 重取封面时连存档一起清', SRC, 'clearThumbCache(ad || part.ad, act, out.covers)');
    /* 2.7.29 起封面的格名带地址（`视频号|地址`），存档里那一格的键从 vid 变成 cell。
       断言的意图没变：续建时要先去存档里翻已经解析好的那一格。 */
    has('[8] 续建复用存档里的 hash', SRC, 'if (store && store[cell]) {');
    has('[8] 封面 hash 跟着 checkpoint 走', SRC, 'if (!out.covers || typeof out.covers !== \'object\') out.covers = {};');
  }

  console.log('');
  if (fails.length) {
    for (const f of fails) console.log('✗ ' + f);
    console.log('\n✗ ' + fails.length + ' 项失败 / ' + (pass + fails.length) + ' 项');
    process.exitCode = 1;
  } else {
    console.log('✓ 导入到户全链路全部通过（' + pass + ' 项）');
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
