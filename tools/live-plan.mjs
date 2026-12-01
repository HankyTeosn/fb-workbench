#!/usr/bin/env node
/* 拿一份真表在真户里整套建一遍，看它到底能不能建成、哪几条会被拒。
 *
 * 为什么要有这个：`live-smoke.mjs` 只建「1 个系列 + 1 个组 + 1 条广告」，用的是现查的素材。
 * 它证明的是「接口这条路通」，证明不了「用户手上这份表能建成」——
 * 真表里的坑（视频号那一列写错、封面 hash 是别的户的、主页不在可投列表、像素不匹配…）
 * 只有拿真表跑才会露出来。
 *
 * 用法：
 *   FB_TOKEN=... node tools/live-plan.mjs <adAccountId> <sheet.json> [--limit=N] [--keep]
 *
 * <sheet.json> 是 { headers: [...], rows: [[...], ...] }，用 Excel 表转成 JSON 即可
 * （本仓库的扩展自己读 xlsx，node 侧没有 xlsx 依赖，所以这里收 JSON）。
 *
 * --limit=N  只建前 N 个系列（默认全建）；先用 1 试水再全量。
 * --keep     建完不删，留在户里人工看（默认删干净）。
 *
 * 退出码：有失败项就是 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');
const TOKEN = process.env.FB_TOKEN || '';
const ACCOUNT = String(process.argv[2] || '').replace(/^act_/, '');
const SHEET = String(process.argv[3] || '');
const LIMIT = (() => {
  const a = process.argv.find((x) => /^--limit=\d+$/.test(x));
  return a ? Number(a.split('=')[1]) : 0;
})();
const KEEP = process.argv.indexOf('--keep') >= 0;
const VERSION = 'v22.0';
const HOST = 'https://graph.facebook.com/';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ✗ ' + name + '  ← ' + (extra == null ? '' : extra)); }
  return !!cond;
}
const j = (v) => JSON.stringify(v);

/* 把 06/content.js 里造 body 的那几段切出来原样跑。
   切而不是抄：抄一遍就等于测我自己写的那份，产品改了这里不会红。 */
function sliceOnce(from, to, label) {
  const i = SRC.indexOf(from);
  if (i < 0) throw new Error('切不出「' + label + '」：找不到起点 ' + j(from));
  const k = SRC.indexOf(to, i);
  if (k < 0) throw new Error('切不出「' + label + '」：找不到终点 ' + j(to));
  return SRC.slice(i, k + to.length);
}
const CHUNK_C = sliceOnce('    const cBody = {', "    cBody.is_adset_budget_sharing_enabled = 'false';", '建系列 body');
/* 终点要包到 bid_amount 那一行：原来切到 if (!cbo) bid_strategy 为止，
   于是造出来的 sBody 从来不带 bid_amount——用 bid cap 的表全被拒在 1815857，
   而那看起来像产品 bug，其实是测试脚本切少了。 */
/* 终点再往后延到 pacing_type 那段（加速投放）：2.7.22 起建组会按表发
   pacing_type=['no_pacing']，切少了就验不到它到底有没有落到 Meta。 */
const CHUNK_S = sliceOnce('      const sBody = {',
  "      const setKey = 's:' + setIndex;", '建广告组 body')
  .replace("      const setKey = 's:' + setIndex;", '');
/* 切片一直切到 creativeBodies 结尾。它按形态和语言位数分派：
   目录 → catalogCreative、帖子 → postCreative、一个语言位 → singleCreative、
   多个语言位 → multiCreative（asset_feed_spec）。
   以前只切到 singleCreative 结尾，多语言表永远走不到 asset_feed_spec，
   「多语言建不出来」在冒烟里也就永远绿着。 */
const CHUNK_CR = sliceOnce('  function thumbHashFor(ad, videoId, url) {',
  "    return [{ body: body, suffix: '', ad: ad, langs: langs }];\n  }", '创意 body');
/* 终点不能钉在 status 那一行上：2.7.26 把 `status: childStatus` 改成了
   `status: statusOf(ad.status, '', childStatus)`，锚点一断整个脚本启动就抛。
   钉在收尾的 `};` 上更稳——中间加字段不会把切片打断。 */
/* 2.7.26 起三处 body 都用 statusOf 裁决表里的状态。这一层也切出来原样跑：
   产品怎么裁决「表里写没写」和「面板怎么兜底」，在这里重写一遍就等于验我自己那份。 */
const CHUNK_ST = sliceOnce('  function statusOf(tableVal, panelVal, fallback) {',
  '\n  }', '状态裁决');
const statusOf = new Function(CHUNK_ST + '\nreturn statusOf;')();
const CHUNK_AD = sliceOnce('            const adBody = {', '\n            };', '广告 body');

function buildCampaignBody(camp) {
  /* cBody 里 2.7.26 起有 status: statusOf(camp.status, '', 'PAUSED')，
     不给这个形参就 ReferenceError。 */
  // eslint-disable-next-line no-new-func
  const body = new Function('camp', 'j', 'statusOf', CHUNK_C + '\n return cBody;')(camp, j, statusOf);
  if (process.env.DUMP_SET) console.log('[CAMPAIGN] ' + JSON.stringify({ name: body.name, daily_budget: body.daily_budget, bid_strategy: body.bid_strategy, pacing_type: body.pacing_type }));
  return body;
}
/* 产品的 isoTimeIn：表里的墙上时间 + 目标户时区偏移 → UTC。
   直接从 06/content.js 切出来用，免得本地测跟线上不是同一份逻辑。 */
const CHUNK_TZ = (() => {
  const i = SRC.indexOf('function isoTimeIn(');
  const j = SRC.indexOf('async function accDetail(act) {');
  if (i < 0 || j < i) throw new Error('切不到 isoTimeIn');
  return SRC.slice(i, j);
})();
const isoTimeIn = new Function(CHUNK_TZ + '\nreturn isoTimeIn;')();

/* 目标户的时区偏移（小时）。表里的排期是墙上时间，产品那边按这个户的时区解释；
   这里要给它跟产品一样的值，否则本地测出来的 start_time 跟线上不一样。 */
let TZ_OFF = null;

function buildAdsetBody(set, camp, cbo, out, childStatus, targeting) {
  const identities = function () { return ''; };
  // eslint-disable-next-line no-new-func
  const body = new Function('set', 'camp', 'cbo', 'out', 'childStatus', 'targeting', 'j', 'identities', 'act', 'tzOff', 'isoTimeIn',
    CHUNK_S + '\n return sBody;')(set, camp, cbo, out, childStatus, targeting, j, identities, ACCOUNT, TZ_OFF, isoTimeIn);
  /* DUMP_SET=1 时把将要发出去的广告组 body 打出来：加速投放（pacing_type）
     到底发没发、竞价策略是什么，光看建成功是看不出来的。 */
  if (process.env.DUMP_SET) console.log('[SET] ' + JSON.stringify({ name: body.name, bid_strategy: body.bid_strategy, bid_amount: body.bid_amount, daily_budget: body.daily_budget, pacing_type: body.pacing_type }));
  return body;
}
function buildCreativeBody(set, ad, pageId, igId) {
  // eslint-disable-next-line no-new-func
  const list = new Function('set', 'ad', 'pageId', 'igId', 'j',
    CHUNK_CR + '\n return creativeBodies(set, ad, pageId, igId);')(set, ad, pageId, igId, j);
  return (list && list[0]) || null;
}
function buildAdBody(adName, setId, crId, childStatus, adStatus) {
  // eslint-disable-next-line no-new-func
  return new Function('adName', 'setId', 'crId', 'childStatus', 'statusOf', 'ad', 'j',
    CHUNK_AD + '\n return adBody;')(adName, setId, crId, childStatus, statusOf, { status: adStatus || '' }, j);
}

/* 06/plan.js 在浏览器里挂 globalThis.FBImportPlan；这里给它一个最小上下文。
   必须给 URL：permalinkVideoId 里 new URL(...) 抛错会被 catch 吞成空串，
   于是 25 条全都没有第二来源——看起来像产品 bug，其实是沙箱缺东西。 */
function loadPlan() {
  const g = { console, URL, URLSearchParams, Date, Math, JSON, String, Number, RegExp };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8'), g);
  if (!g.FBImportPlan || typeof g.FBImportPlan.buildPlan !== 'function') {
    throw new Error('06/plan.js 没挂上 buildPlan');
  }
  return g.FBImportPlan;
}

async function graph(p, opts) {
  opts = opts || {};
  const qs = Object.assign({ access_token: TOKEN }, opts.qs || {});
  const url = HOST + VERSION + '/' + String(p).replace(/^\/+/, '') + '?' + new URLSearchParams(qs);
  const init = { method: opts.method || 'GET', headers: { accept: '*/*' } };
  if (opts.body) {
    init.headers['content-type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(opts.body).toString();
  }
  const t0 = Date.now();
  const r = await fetch(url, init);
  const ms = Date.now() - t0;
  const js = await r.json().catch(function () { return null; });
  return { ok: r.ok, status: r.status, data: js, ms: ms, error: js && js.error };
}
function errOf(r) {
  const e = (r && r.error) || {};
  return [e.code, e.error_subcode, e.error_user_title || e.error_user_msg || e.message]
    .filter(Boolean).join(' · ').slice(0, 220);
}

/* 视频号：主列读不到就试 Permalink 里那个（真表实测就是这样兜回来的）。 */
async function pickVideo(ad) {
  const main = String((ad && ad.videoId) || '');
  const alt = String((ad && ad.videoIdAlt) || '');
  /* 2.7.13：不再探活。产品代码也已经不探了（2.7.12 撤了建广告那处、2.7.13 撤了缩略图那处）。
     素材库共享进来的视频常常 GET 不到、建创意却能用；拿「GET 不到」当判据，会把整表剪光。
     真不能用的话 Meta 会回 2013004，那时候再换 alt 或判失败。 */
  if (main) return { vid: main, used: 0, dead: [], alt: alt && alt !== main ? alt : '' };
  if (alt) return { vid: alt, used: 1, dead: [], alt: '' };
  return { vid: '', used: -1, dead: [], alt: '' };
}

/* 封面：先看目标户有没有这张图（hash 是内容 md5，跨户一致），
   没有就现取缩略图上传。表里那个 hash 直接发过去会被拒 2446386「找不到图片」——
   不是因为 hash 错，是因为这个户还没上传过这张图。 */
/* 备封面。三条路，顺序跟产品（06/content.js 的 resolveVideoThumbnail）一致：
   ① 表里 `Video Thumbnail URL` 那一列 —— B555-2 这种表**只有这一列有封面**，
      没有 Image Hash。漏了它，整张表就全卡在「拿不到缩略图（100·33）」。
   ② 表里 `Image Hash` 在目标户里已有 → 直接用。
   ③ 回源户捞那张图，下载再上传。
   最后才去 GET {videoId}/thumbnails（跨户/共享视频常常 100·33 读不到）。 */
async function ensureImage(vid, tableHash, owner, tableUrl) {
  const h = String(tableHash || '');
  const u0 = String(tableUrl || '');
  if (u0) {
    try {
      const got = await fetch(u0);
      if (got.ok) {
        const buf = Buffer.from(await got.arrayBuffer());
        const up = await graph('act_' + ACCOUNT + '/adimages', {
          method: 'POST', body: { bytes: buf.toString('base64'), name: 'cover-' + vid + '.jpg' },
        });
        const images = ((up.data || {}).images) || {};
        const first = Object.keys(images).map(function (k) { return images[k]; })[0] || {};
        if (up.ok && first.hash) return { hash: String(first.hash), how: '表里封面地址' };
      }
    } catch (e) { /* 落到下一条路 */ }
  }
  if (h) {
    const r = await graph('act_' + ACCOUNT + '/adimages', { qs: { hashes: j([h]) } });
    const got = ((r.data || {}).data) || [];
    if (r.ok && got.length && String(got[0].hash) === h) return { hash: h, how: '户里已有这张图' };
  }
  /* 目标户没有这张图时去源户捡：Image Hash 前缀就是它最初上传的户。
     实测（2026-11-26）同一份 5ZZZ.xlsx，act_900000000000001 里 24/24 全有、
     act_900000000000010 里 0/24——一个能建一个全灭，差的就是这张图。 */
  if (h && owner && String(owner) !== String(ACCOUNT)) {
    const src = await graph('act_' + owner + '/adimages', { qs: { hashes: j([h]), fields: 'hash,url' } });
    const row = (((src.data || {}).data) || []).filter(function (x) { return x && x.url; })[0];
    if (src.ok && row) {
      const got = await fetch(String(row.url));
      if (got.ok) {
        const buf = Buffer.from(await got.arrayBuffer());
        const up = await graph('act_' + ACCOUNT + '/adimages', {
          method: 'POST', body: { bytes: buf.toString('base64') },
        });
        const images = ((up.data || {}).images) || {};
        const first = Object.keys(images).map(function (k) { return images[k]; })[0] || {};
        if (up.ok && first.hash) return { hash: String(first.hash), how: '从源户 ' + owner + ' 捡回再传' };
      }
    }
  }
  const th = await graph(vid + '/thumbnails', { qs: { fields: 'uri,is_preferred,width,height' } });
  const list = ((th.data || {}).data) || [];
  if (!th.ok || !list.length) return { hash: '', how: '拿不到缩略图' + (th.ok ? '' : '（' + errOf(th) + '）') };
  const pick = list.filter(function (d) { return d.is_preferred; })[0] || list[0];
  const img = await fetch(pick.uri);
  if (!img.ok) return { hash: '', how: '缩略图下载失败 HTTP ' + img.status };
  const buf = Buffer.from(await img.arrayBuffer());
  const up = await graph('act_' + ACCOUNT + '/adimages', {
    method: 'POST',
    body: { bytes: buf.toString('base64') },
  });
  const images = ((up.data || {}).images) || {};
  const first = Object.keys(images).map(function (k) { return images[k]; })[0] || {};
  if (!up.ok || !first.hash) return { hash: '', how: '封面上传失败' + (up.ok ? '' : '（' + errOf(up) + '）') };
  return { hash: String(first.hash), how: '现取缩略图上传（' + buf.length + ' 字节）' };
}

const created = [];   /* {kind, id} 按创建顺序，清理时倒着删 */

async function main() {
  if (!TOKEN) { console.error('没有 FB_TOKEN'); process.exit(1); }
  if (!ACCOUNT) { console.error('用法：node tools/live-plan.mjs <actId> <sheet.json> [--limit=N] [--keep]'); process.exit(1); }
  if (!SHEET || !fs.existsSync(SHEET)) { console.error('读不到表：' + SHEET); process.exit(1); }

  const sheet = JSON.parse(fs.readFileSync(SHEET, 'utf8'));
  if (!sheet.headers || !sheet.rows) { console.error('表 json 要有 headers 和 rows'); process.exit(1); }

  console.log('户：act_' + ACCOUNT + ' · 表：' + path.basename(SHEET) + ' · 行数 ' + sheet.rows.length);

  const me = await graph('me', { qs: { fields: 'id,name' } });
  ok('令牌可用', me.ok && me.data && me.data.id, me.ok ? String(me.data.name) : j(me.error));
  if (!me.ok) process.exit(1);

  const P = loadPlan();
  const plan = P.buildPlan(sheet, {});
  console.log('\n[0] 表解析');
  ok('解析出系列', plan.campaigns.length > 0, String(plan.campaigns.length) + ' 个');
  const adsN = plan.campaigns.reduce(function (n, c) {
    return n + c.adsets.reduce(function (m, s) { return m + (s.ads || []).length; }, 0);
  }, 0);
  console.log('  共 ' + plan.campaigns.length + ' 系列 / ' + adsN + ' 条广告');
  if (plan.warnings.length) {
    console.log('  体检提示 ' + plan.warnings.length + ' 条：');
    plan.warnings.slice(0, 5).forEach(function (w) { console.log('    ! ' + String(w).slice(0, 160)); });
  }

  /* 目标户的能力盘点：缺什么先说出来，省得到第 20 条才炸。 */
  console.log('\n[1] 目标户能力');
  {
    const tz = await graph('act_' + ACCOUNT, { qs: { fields: 'timezone_name,timezone_offset_hours_utc' } });
    if (tz.ok && tz.data && tz.data.timezone_offset_hours_utc != null) {
      TZ_OFF = Number(tz.data.timezone_offset_hours_utc);
      console.log('  ✓ 户时区 ' + (tz.data.timezone_name || '?') + '（UTC' + (TZ_OFF >= 0 ? '+' : '') + TZ_OFF + '）· 表里排期按这个时区解释');
    } else {
      console.log('  ! 读不到户时区，排期按本机时区算');
    }
  }
  /* 这个户真正能用哪些 IG 业务账户。产品的 2.7.30 就是拿这个清单去裁表里的号：
     单查某一号可能 200，但建创意时 Meta 只认清单里的（2026-11-28 B555-3 实测）。
     这个脚本以前一律传 igId=''，等于只验了「不挂 IG」那条容易路。 */
  const IGOK = new Set();
  {
    const ia = await graph('act_' + ACCOUNT + '/instagram_accounts', { qs: { fields: 'id,username', limit: '100' } });
    const rows = ((ia.data || {}).data) || [];
    rows.forEach(function (x) { if (x && x.id) IGOK.add(String(x.id)); });
    console.log('  ' + (rows.length ? '✓ 这户能用 ' + rows.length + ' 个 IG 业务账户：' + Array.from(IGOK).join('、') : '! 这户一个 Instagram 业务账户都没有（表里的 IG 列会被裁掉）'));
  }
  const pp = await graph('act_' + ACCOUNT + '/promote_pages', { qs: { fields: 'id,name' } });
  const pages = ((pp.data || {}).data) || [];
  ok('户里能推的主页', pages.length > 0, pages.map(function (p) { return p.id + ' ' + p.name; }).join(' / ').slice(0, 160));
  const pixelIds = new Set();
  plan.campaigns.forEach(function (c) {
    (c.adsets || []).forEach(function (s) { if (s.pixelId) pixelIds.add(String(s.pixelId)); });
  });
  if (pixelIds.size) {
    const px = await graph('act_' + ACCOUNT + '/adspixels', { qs: { fields: 'id,name', limit: '50' } });
    const have = new Set(((((px.data || {}).data) || [])).map(function (x) { return String(x.id); }));
    const miss = Array.from(pixelIds).filter(function (x) { return !have.has(x); });
    ok('表里的像素这个户都有', miss.length === 0,
      miss.length ? '缺 ' + miss.join('、') + '（建广告组时会被拒）' : Array.from(pixelIds).join('、'));
  }

  const cams = LIMIT ? plan.campaigns.slice(0, LIMIT) : plan.campaigns;
  console.log('\n[2] 真建（' + cams.length + ' 个系列' + (LIMIT ? '，--limit=' + LIMIT : '') + '）');

  const report = [];
  /* 建东西这一段必须包在 try/finally 里：脚本崩了、被 Ctrl+C 掐了、被 shell 超时杀了，
     已经建出来的系列/组/广告都会留在真户里。第一次全量跑就因为 shell 超时被掐，
     留下 5 个系列 + 6 个创意，删了半小时。 */
  try {
  for (const camp of cams) {
    const cRow = { name: camp.name, campaignId: '', adsets: [] };
    report.push(cRow);
    const cBody = buildCampaignBody(camp);
    const c = await graph('act_' + ACCOUNT + '/campaigns', { method: 'POST', body: cBody });
    if (!c.ok) {
      ok('建系列「' + camp.name + '」', false, errOf(c));
      continue;
    }
    cRow.campaignId = String(c.data.id);
    created.push({ kind: 'campaign', id: cRow.campaignId });
    console.log('  系列 ' + cRow.campaignId + ' · ' + c.ms + 'ms · ' + camp.name);

    const cbo = !!camp.dailyBudget;
    for (const set of camp.adsets) {
      const sRow = { name: set.name, adsetId: '', ads: [] };
      cRow.adsets.push(sRow);
      /* targeting 必须跟产品（06/content.js）一致，按表发。
         以前这里硬编码 advantage_audience: 0，于是「表里 Advantage Audience=1」
         在测试里永远回读成 0，看着像产品没发——其实是我的测试脚本自己覆盖掉的。
         产品那段在 const sBody 之前（不在 CHUNK_S 切片范围内），所以这里是唯一来源。 */
      const targeting = {
        geo_locations: { countries: (set.countries || ['US']).map(function (x) { return String(x).toUpperCase(); }) },
        age_min: set.ageMin || 18,
        age_max: set.ageMax || 65,
      };
      if (set.locationTypes && set.locationTypes.length) {
        targeting.geo_locations.location_types = set.locationTypes.slice();
      }
      if (set.genders && set.genders.length) targeting.genders = set.genders.slice();
      targeting.targeting_automation = {};
      targeting.targeting_automation.advantage_audience =
        (set.advAudience === 1 || set.advAudience === 0) ? set.advAudience : 1;
      if (set.individualSetting) {
        targeting.targeting_automation.individual_setting = set.individualSetting;
      }
      /* 自检：真建之前对一遍，别让脚本自己的硬编码盖掉表里的意图。
         2026-11-27 就踩过——这里曾经写死 advantage_audience: 0，
         于是「表里 Advantage Audience=1」在测试里永远回读成 0，
         我差点当成产品没发去改产品代码。 */
      {
        const want = (set.advAudience === 1 || set.advAudience === 0) ? set.advAudience : 1;
        const got = targeting.targeting_automation.advantage_audience;
        if (got !== want) {
          throw new Error('测试脚本的 targeting 和表不一致：表里 advAudience=' + JSON.stringify(set.advAudience)
            + '，脚本要发 ' + JSON.stringify(got) + '。先修 targets 构造，别拿它验产品。');
        }
      }
      const out = { campaign: { id: cRow.campaignId }, errors: [] };
      const sBody = buildAdsetBody(set, camp, cbo, out, 'PAUSED', targeting);
      const s = await graph('act_' + ACCOUNT + '/adsets', { method: 'POST', body: sBody });
      if (!s.ok) {
        ok('建广告组「' + set.name + '」', false, errOf(s));
        sRow.error = errOf(s);
        continue;
      }
      sRow.adsetId = String(s.data.id);
      created.push({ kind: 'adset', id: sRow.adsetId });
      console.log('    组 ' + sRow.adsetId + ' · ' + s.ms + 'ms · ' + set.name);

      for (const ad of (set.ads || [])) {
        const aRow = { name: ad.name, adId: '', creativeId: '', video: '', cover: '', error: '' };
        sRow.ads.push(aRow);

        const pick = await pickVideo(ad);
        aRow.video = pick.vid ? (pick.vid + (pick.used === 1 ? '（第二来源）' : '（主列）')) : '';
        if (!pick.vid) {
          aRow.error = '视频两个来源都读不到：' + (pick.dead.join('、') || '表里没填');
          ok('广告「' + ad.name + '」的视频可达', false, aRow.error);
          continue;
        }
        /* 多语言一条广告挂好几个视频：asset_feed_spec.videos[] 里每位都要自己在目标户里的封面，
           字段叫 thumbnail_hash（不是 object_story_spec 的 image_hash）。
           少备一位就是那个语言位没封面——Meta 有时自选帧、有时黑屏。 */
        const vids = [];
        if (ad.videoId) vids.push(String(ad.videoId));
        (ad.languages || []).forEach(function (l) {
          if (l && l.videoId && vids.indexOf(String(l.videoId)) < 0) vids.push(String(l.videoId));
        });
        if (!vids.length) vids.push(pick.vid);
        ad.thumbHashes = ad.thumbHashes || {};
        const coverNotes = [];
        let anyCover = false;
        for (const v of vids) {
          /* 只有这一位用的就是主视频时才借广告级的封面地址（跟产品同一口径）。 */
          const tUrl = (ad.languages || []).filter(function (l) { return l && String(l.videoId) === String(v); })
            .map(function (l) { return l.thumbnailUrl; }).filter(Boolean)[0]
            || (String(v) === String(ad.videoId || '') ? ad.thumbnailUrl : '');
          const iv = await ensureImage(v, ad.imageHash, ad.imageOwner, tUrl);
          if (iv.hash) {
            ad.thumbHashes[v] = iv.hash;
            anyCover = true;
            coverNotes.push(v + '→' + String(iv.hash).slice(0, 8));
          } else {
            coverNotes.push(v + '→没备上(' + String(iv.how).slice(0, 50) + ')');
          }
        }
        aRow.cover = coverNotes.join(' | ');
        /* 单语言单视频：封面是硬要求（video_data 必须带 image_hash）；
           多语言：Meta 那边可选，缺了也能建，只记一笔不拦。 */
        const multi = vids.length > 1;
        if (!anyCover && !multi) {
          aRow.error = aRow.cover;
          ok('广告「' + ad.name + '」的封面', false, aRow.cover);
          continue;
        }
        if (ad.videoIdAlt && String(ad.videoId) !== pick.vid) ad.videoId = pick.vid;

        /* 2.7.29 起产品从表里读 Instagram 身份。这个测试脚本以前一律传空串，
           B555-3 那种「表里有号但这户不认」的路径在这里根本复现不出来——
           等于验的是「不挂 IG」那条容易路。传上去才是真实路径。 */
        /* 跟产品同一套裁决：表里的号不在这户的清单里就当没填（广告照建，只是不挂 IG）。
           不裁的话 B555-2/B555-3 这两张表在这个脚本里永远是 15/15 失败，
           而真实产品已经能建——那验的是脚本的旧口径，不是产品。 */
        const rawIg = String(ad.igId || '');
        const testIg = rawIg && IGOK.has(rawIg) ? rawIg : '';
        if (rawIg && !testIg) console.log('    ! 「' + ad.name + '」表里的 IG ' + rawIg + ' 这户不认，按不挂 IG 建');
        const cr = buildCreativeBody(set, ad, String(ad.pageId || set.pageId || (pages[0] || {}).id || ''), testIg);
        if (!cr || !cr.body) {
          aRow.error = '创意 body 没造出来（creativeBodies 返回空）';
          ok('建创意「' + ad.name + '」', false, aRow.error);
          continue;
        }
        aRow.langN = (cr.langs || []).length;
        if (process.env.DUMP_CR) {
          const b = cr.body;
          try { fs.writeFileSync('.tmp/cr_dump.json', JSON.stringify(b, null, 2), 'utf8'); } catch (e0) { }
          const afs = b.asset_feed_spec ? JSON.parse(b.asset_feed_spec) : null;
          const oss = b.object_story_spec ? JSON.parse(b.object_story_spec) : null;
          const cut = function (v) {
            if (typeof v === 'string') return v.length > 40 ? v.slice(0, 40) + '…(' + v.length + '字)' : v;
            if (Array.isArray(v)) return v.map(cut);
            if (v && typeof v === 'object') {
              const o = {};
              Object.keys(v).forEach(function (k) { o[k] = cut(v[k]); });
              return o;
            }
            return v;
          };
          console.log('\n=== 创意 body 结构（' + aRow.langN + ' 个语言位）===');
          console.log('顶层键: ' + Object.keys(b).join(', '));
          console.log('object_story_spec: ' + JSON.stringify(cut(oss)));
          console.log('asset_feed_spec 键: ' + (afs ? Object.keys(afs).join(', ') : '(无)'));
          if (afs) {
            ['ad_formats', 'optimization_type', 'call_to_action_types'].forEach(function (k) {
              if (afs[k] !== undefined) console.log('  ' + k + ' = ' + JSON.stringify(afs[k]));
            });
            ['bodies', 'titles', 'descriptions', 'videos', 'images', 'link_urls'].forEach(function (k) {
              if (afs[k]) console.log('  ' + k + ': ' + afs[k].length + ' 条 → ' + JSON.stringify(cut(afs[k].map(function (x) {
                const o = Object.assign({}, x);
                delete o.text; delete o.name; delete o.website_url; delete o.display_url; delete o.description;
                return o;
              }))));
            });
            if (afs.asset_customization_rules) {
              console.log('  asset_customization_rules:');
              afs.asset_customization_rules.forEach(function (r, n) {
                console.log('    [' + n + '] ' + JSON.stringify(cut(r)));
              });
            }
          }
          console.log('=== end ===');
          /* 这里以前是 return —— 只为看一眼 body 就把整条链路掐断了，广告一条都建不出来。
             dump 只是「顺便看一眼」，看完继续建。 */
        }
        /* 多语言创意不单独建：直接内联进 POST /ads 的 creative。
           2026-11-26 实测：先 POST /adcreatives 建创意 → 200，但随后 POST /ads
           带 creative_id 会被要 IG 业务账户（100 · 1772103）；
           同一个 body 内联进 /ads 的 creative → 200，语言规则完整保留。
           产品代码 06/content.js 的 buildOneAd 走的是同一条路。 */
        const isInline = !!(cr.body && cr.body.asset_feed_spec);
        let creativeRef = null;
        if (isInline) {
          creativeRef = cr.body;
        } else {
          const crRes = await graph('act_' + ACCOUNT + '/adcreatives', { method: 'POST', body: cr.body });
          if (!crRes.ok) {
            aRow.error = errOf(crRes) + (aRow.langN > 1 ? '（多语言 ' + aRow.langN + ' 位）' : '');
            ok('建创意「' + ad.name + '」', false, aRow.error);
            continue;
          }
          aRow.creativeId = String(crRes.data.id);
          aRow.crMs = crRes.ms;
          created.push({ kind: 'creative', id: aRow.creativeId });
          creativeRef = { creative_id: aRow.creativeId };
        }

        const adBody = {
          name: ad.name + (cr.suffix || ''),
          adset_id: sRow.adsetId,
          status: 'PAUSED',
          creative: JSON.stringify(creativeRef),
        };
        const a = await graph('act_' + ACCOUNT + '/ads', { method: 'POST', body: adBody });
        if (!a.ok) {
          aRow.error = errOf(a) + (isInline ? '（多语言已内联创意，仍被拒）' : '');
          ok('建广告「' + ad.name + '」', false, aRow.error);
          continue;
        }
        aRow.adId = String(a.data.id);
        created.push({ kind: 'ad', id: aRow.adId });
        if (process.env.DUMP_SPEC && isInline) {
          /* 回读校验：Ads Manager「管理语言」按 adlabels.name == 语言代码 归位素材，
             回读确认每一份素材的 label 名、每条规则的 customization_spec 都对。 */
          const back = await graph(aRow.adId, { qs: { fields: 'creative{id,asset_feed_spec}' } });
          const fb = (back.ok && back.data && back.data.creative && back.data.creative.asset_feed_spec) || {};
          /* 回读里素材是 {adlabels:[{name}]}，规则里的 *_label 是 {name,id}（没有 adlabels） */
          const nm = (x) => {
            if (!x) return '';
            if (x.name) return String(x.name);
            return ((x.adlabels) || []).map((l) => l.name).join(',');
          };
          console.log('        [回读] optimization_type=' + JSON.stringify(fb.optimization_type)
            + ' 顶层键=' + JSON.stringify(Object.keys(fb)));
          ['bodies', 'titles', 'descriptions', 'link_urls', 'videos'].forEach((k) => {
            if (fb[k]) console.log('        [回读] ' + k + ' = ' + fb[k].map(nm).join(' | '));
          });
          (fb.asset_customization_rules || []).forEach((r, i) => {
            console.log('        [回读] rule[' + i + '] spec=' + JSON.stringify(r.customization_spec)
              + ' body=' + nm(r.body_label) + ' title=' + nm(r.title_label)
              + ' video=' + nm(r.video_label) + ' is_default=' + JSON.stringify(r.is_default));
          });
          console.log('        [回读] additional_data=' + JSON.stringify(fb.additional_data));
        }
        console.log('      广告 ' + aRow.adId
          + ' · ' + (isInline ? '创意内联' : '创意 ' + (aRow.crMs || '?') + 'ms') + ' / 广告 ' + a.ms + 'ms'
          + ' · 视频 ' + aRow.video + (aRow.langN > 1 ? ' · 多语言 ' + aRow.langN + ' 位' : ''));
      }
    }
  }

  } catch (boom) {
    console.error('\n建的过程中炸了：' + ((boom && boom.message) || boom));
  } finally {
    if (!KEEP && created.length) {
      console.log('\n[清理] 倒序删 ' + created.length + ' 个对象');
      for (let i = created.length - 1; i >= 0; i--) {
        const x = created[i];
        const d = await graph(x.id, { method: 'DELETE' });
        if (!d.ok) console.log('  ! 删 ' + x.kind + ' ' + x.id + ' 失败 ' + errOf(d));
      }
    }
  }

  /* ---------- 汇总 ---------- */
  let okN = 0;
  let badN = 0;
  report.forEach(function (c) {
    c.adsets.forEach(function (s) {
      s.ads.forEach(function (a) { if (a.adId) okN++; else if (a.error) badN++; });
    });
  });
  console.log('\n[3] 结果：建成 ' + okN + ' 条，失败 ' + badN + ' 条');
  const reasons = {};
  report.forEach(function (c) {
    c.adsets.forEach(function (s) {
      if (s.error) { reasons[s.error] = (reasons[s.error] || 0) + 1; }
      s.ads.forEach(function (a) { if (a.error) reasons[a.error] = (reasons[a.error] || 0) + 1; });
    });
  });
  Object.keys(reasons).forEach(function (k) { console.log('  ×' + reasons[k] + '  ' + k); });

  const outFile = path.join(ROOT, '.tmp', 'live-plan-' + Date.now() + '.json');
  try {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({ account: ACCOUNT, sheet: SHEET, report: report }, null, 2), 'utf8');
    console.log('  明细：' + outFile);
  } catch (e) { /* 写不进去不影响结论 */ }

  if (KEEP) {
    console.log('\n[4] --keep：留在户里不删。清理用：');
    created.slice().reverse().forEach(function (x) { console.log('  DELETE ' + x.id + '  (' + x.kind + ')'); });
  } else {
    console.log('\n[4] 回读确认删干净');
    let left = 0;
    for (const c of report) {
      if (!c.campaignId) continue;
      const chk = await graph(c.campaignId, { qs: { fields: 'id,status' } });
      const st = String((chk.data || {}).status || '');
      if (!chk.ok || st !== 'DELETED') { left++; console.log('  ! 系列 ' + c.campaignId + ' 没确认删掉（' + (st || errOf(chk)) + '）'); }
    }
    ok('清理已确认（全部 DELETED）', left === 0, left ? left + ' 个没确认' : '');
  }

  console.log('\n' + (fail ? '✗ ' + fail + ' 项失败，' + pass + ' 项通过' : '✓ 整表建完通过（' + pass + ' 项）'));
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error('\n炸了：' + ((e && e.message) || e));
  console.error(String((e && e.stack) || '').split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
