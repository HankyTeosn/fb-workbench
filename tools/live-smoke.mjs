/* 实机冒烟：拿真令牌、真户，把「建系列 / 建广告组」这两层的 body 从 06/content.js 切出来真发。

   不是手抄字段——切的是产品源码那两段，源码一改这两段（或挪了位置）这个脚本会立刻显式失败，
   而不是拿着一份抄来的旧字段继续「通过」。

   广告那一层（含 creative）没进来：它的 body 依赖 pageId / igId / 素材哈希 / 语言位，
   在本地凑不出一组能真发的东西，硬凑就会变成「测我自己编的字段」。

   用法：
     FB_TOKEN=EAA... node tools/live-smoke.mjs [act_1234567890]
   没给户号就用 act_900000000000010。建完的系列一律删掉（广告组级联）。
   令牌只从环境变量读，不落盘、不打印。中途 Ctrl+C 不再建新对象，已建的照样走清理。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');
const TOKEN = process.env.FB_TOKEN || '';
const ACT = (process.argv[2] || 'act_900000000000010').replace(/^act_/, '');
const VERSION = 'v22.0';
const HOST = 'https://graph.facebook.com/';

if (!TOKEN) {
  console.error('缺 FB_TOKEN。用法：FB_TOKEN=EAA... node tools/live-smoke.mjs [act_1234567890]');
  process.exit(2);
}

/* Ctrl+C：不再建新对象，但已建的要走同一个 finally 清掉。
   Node 里注册了 SIGINT 处理器就不会立刻退出，主流程会继续跑到 finally。 */
let interrupted = false;
process.on('SIGINT', function () {
  if (interrupted) { console.log('\n再按一次，直接退出（可能留下没删的对象）'); process.exit(130); }
  interrupted = true;
  console.log('\n收到 Ctrl+C：不再建新对象，开始清理已建的…');
});

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}

const j = (v) => JSON.stringify(v);

/* 两段锚点必须唯一。indexOf 找到后还要确认「只有一个」，同名锚点出现两次时会切错段，
   而切错段的结果可能仍然跑得通——那就是静默误测，比直接崩更坏。 */
function sliceOnce(from, to, label) {
  const i0 = SRC.indexOf(from);
  if (i0 < 0) { console.error('✗ 找不到「' + label + '」的起点：' + from.trim()); process.exit(1); }
  if (SRC.indexOf(from, i0 + 1) >= 0) {
    console.error('✗「' + label + '」的起点在 06/content.js 里出现不止一次，切不准，这个工具要换锚点');
    process.exit(1);
  }
  const i1 = SRC.indexOf(to, i0);
  if (i1 < 0) { console.error('✗ 找不到「' + label + '」的终点：' + to.trim()); process.exit(1); }
  const chunk = SRC.slice(i0, i1 + to.length);
  if (chunk.indexOf(from) !== 0) { console.error('✗「' + label + '」切出来的片段不从头开始，锚点有问题'); process.exit(1); }
  return chunk;
}

const C_FROM = '    const cBody = {';
const C_TO = "    cBody.is_adset_budget_sharing_enabled = 'false';";
const CHUNK_C = sliceOnce(C_FROM, C_TO, '建系列 body');

const S_FROM = '      const sBody = {';
const S_TO = "      if (!cbo) sBody.bid_strategy = set.bidStrategy || 'LOWEST_COST_WITHOUT_CAP';";
const CHUNK_S = sliceOnce(S_FROM, S_TO, '建广告组 body');

/* 创意和广告这两层以前完全没进来，于是「系列和组建出来了、广告一条都没有」
   在自动化里永远是绿的。这里连封面的两个取值口子一起切——单切 singleCreative
   会缺 thumbHashFor/thumbErrorFor，跑起来才炸，等于没测。 */
const CR_FROM = '  function thumbHashFor(ad, videoId) {';
const CR_TO = '        videoId ? { video_data: data } : { link_data: data }\n      )),\n    };\n  }';
const CHUNK_CR = sliceOnce(CR_FROM, CR_TO, '创意 body');

const AD_FROM = '            const adBody = {';
const AD_TO = '              status: childStatus,\n            };';
const CHUNK_AD = sliceOnce(AD_FROM, AD_TO, '广告 body');

/* 切出来的两段结尾正好都把「必填的那个字段」补上了，
   直接 return 就是产品这一层真正会发出去的 payload。 */
function buildCampaignBody(camp) {
  // eslint-disable-next-line no-new-func
  return new Function('camp', 'j', CHUNK_C + '\n return cBody;')(camp, j);
}
function buildAdsetBody(set, camp, cbo, out, childStatus, targeting) {
  const identities = function () { return ''; };
  const src = CHUNK_S + '\n return sBody;';
  // eslint-disable-next-line no-new-func
  return new Function('set', 'camp', 'cbo', 'out', 'childStatus', 'targeting', 'j', 'identities', src)(
    set, camp, cbo, out, childStatus, targeting, j, identities);
}
function buildCreativeBody(ad, pageId, one, igId) {
  // eslint-disable-next-line no-new-func
  return new Function('ad', 'pageId', 'one', 'igId', 'j',
    CHUNK_CR + '\n return singleCreative(ad, pageId, one, igId);')(ad, pageId, one, igId, j);
}
function buildAdBody(adName, setId, crId, childStatus) {
  // eslint-disable-next-line no-new-func
  return new Function('adName', 'setId', 'crId', 'childStatus', 'j',
    CHUNK_AD + '\n return adBody;')(adName, setId, crId, childStatus, j);
}

/* ── Graph 调用 ────────────────────────────────────────────────────── */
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

async function main() {
  console.log('户：act_' + ACT + ' · 接口 ' + VERSION);

  const me = await graph('me', { qs: { fields: 'id,name' } });
  ok('令牌可用', me.ok && me.data && me.data.id, me.ok ? String(me.data.name) : JSON.stringify(me.error));
  if (!me.ok) { console.log('\n令牌不通，后面的都不用跑了。'); process.exit(1); }

  const acc = await graph('act_' + ACT, { qs: { fields: 'id,name,account_status' } });
  ok('户可读且可用', acc.ok && acc.data && Number(acc.data.account_status) === 1,
    acc.ok ? String(acc.data.name) + ' · status ' + acc.data.account_status : JSON.stringify(acc.error));
  if (!acc.ok) process.exit(1);

  /* ---------- [1] 产品这两层会发的 body ---------- */
  console.log('\n[1] body（从 06/content.js 切出来真跑）');
  const aboBody = buildCampaignBody({ name: 'm06 smoke ABO ' + Date.now(), objective: 'OUTCOME_SALES', specialAdCategories: [] });
  ok('ABO 系列带 is_adset_budget_sharing_enabled=false', aboBody.is_adset_budget_sharing_enabled === 'false');
  ok('ABO 系列没有 bid_strategy（策略要发到广告组上）', aboBody.bid_strategy === undefined);
  ok('ABO 系列没有 daily_budget', aboBody.daily_budget === undefined);
  ok('status 是 PAUSED（不会误投）', aboBody.status === 'PAUSED');
  ok('special_ad_categories 是 JSON 数组串', aboBody.special_ad_categories === '["NONE"]');

  const cboBody = buildCampaignBody({
    name: 'x', objective: 'OUTCOME_SALES', specialAdCategories: [], dailyBudget: 10000, bidStrategy: 'LOWEST_COST_WITHOUT_CAP',
  });
  ok('CBO 系列带 daily_budget', cboBody.daily_budget === '10000');
  ok('CBO 系列带 bid_strategy', cboBody.bid_strategy === 'LOWEST_COST_WITHOUT_CAP');
  ok('CBO 系列同样带 is_adset_budget_sharing_enabled=false', cboBody.is_adset_budget_sharing_enabled === 'false');

  const geo = { geo_locations: { countries: ['US'] }, age_min: 18, age_max: 65 };
  const emptySet = { name: 'set', dailyBudget: 2000, optimizationGoal: 'REACH', billingEvent: 'IMPRESSIONS' };
  const setBodyEmptyStrategy = buildAdsetBody(emptySet, { dailyBudget: 0 }, false, { campaign: { id: '0' }, errors: [] }, 'PAUSED', geo);
  ok('表里没填策略时，广告组照样带上最低成本',
    setBodyEmptyStrategy.bid_strategy === 'LOWEST_COST_WITHOUT_CAP', String(setBodyEmptyStrategy.bid_strategy));
  ok('广告组 body 里有 targeting', typeof setBodyEmptyStrategy.targeting === 'string' && setBodyEmptyStrategy.targeting.indexOf('geo_locations') > 0);
  const setBodyCbo = buildAdsetBody(emptySet, { dailyBudget: 10000 }, true, { campaign: { id: '0' }, errors: [] }, 'PAUSED', geo);
  ok('CBO 时广告组不发 bid_strategy（策略在系列上，重复会冲突）', setBodyCbo.bid_strategy === undefined);

  if (interrupted) { console.log('\n已中断，不建对象。'); process.exit(130); }

  /* ---------- [2] 真发一次 ABO ---------- */
  console.log('\n[2] 真发系列（ABO，验完就删）');
  let campId = '';
  let setId = '';
  let crId = '';
  let adId = '';
  try {
    const c = await graph('act_' + ACT + '/campaigns', { method: 'POST', body: aboBody });
    ok('建系列 200', c.ok && c.data && c.data.id, c.ok ? 'id ' + c.data.id + ' · ' + c.ms + 'ms' : JSON.stringify(c.error));
    if (!c.ok) throw new Error('建系列失败，后面跳过');
    campId = String(c.data.id);

    const back = await graph(campId, { qs: { fields: 'id,name,status,is_adset_budget_sharing_enabled,daily_budget' } });
    ok('回读 is_adset_budget_sharing_enabled=false', back.ok && back.data
      && String(back.data.is_adset_budget_sharing_enabled) === 'false', back.ok ? String(back.data.is_adset_budget_sharing_enabled) : '');
    ok('回读 status=PAUSED', back.ok && back.data && String(back.data.status) === 'PAUSED', back.ok ? String(back.data.status) : '');
    ok('回读 daily_budget 为空（确认是 ABO）', back.ok && back.data && !back.data.daily_budget, String(back.data && back.data.daily_budget));

    if (!interrupted) {
      /* ---------- [3] 广告组：用产品切出来的 body 真发 ---------- */
      console.log('\n[3] 真发广告组（body 来自 06/content.js，验完就删）');
      const set = Object.assign({}, emptySet, { name: 'm06 smoke adset ' + Date.now() });
      const out = { campaign: { id: campId }, errors: [] };
      const sBody = buildAdsetBody(set, { dailyBudget: 0 }, false, out, 'PAUSED', geo);
      ok('这个 body 带 campaign_id', sBody.campaign_id === campId, String(sBody.campaign_id));
      const s = await graph('act_' + ACT + '/adsets', { method: 'POST', body: sBody });
      ok('建广告组 200', s.ok && s.data && s.data.id, s.ok ? 'id ' + s.data.id + ' · ' + s.ms + 'ms' : JSON.stringify(s.error));
      if (s.ok) setId = String(s.data.id);

      /* ---------- [3b] 前提复验：为什么产品必须兜一个 bid_strategy ---------- */
      if (!interrupted) {
        console.log('\n[3b] 前提复验：广告组不给 bid_strategy 会怎样');
        const rawBody = Object.assign({}, sBody, { name: 'm06 smoke nobid ' + Date.now() });
        delete rawBody.bid_strategy;
        const raw = await graph('act_' + ACT + '/adsets', { method: 'POST', body: rawBody });
        const sub = Number((raw.error && raw.error.error_subcode) || 0);
        ok('不给 bid_strategy 会被拒在 2490487（所以产品兜 LOWEST_COST_WITHOUT_CAP）',
          !raw.ok && sub === 2490487,
          raw.ok ? '※ Meta 现在允许不给了——产品那个兜底可以重新评估' : String(sub));
        if (raw.ok) await graph(raw.data.id, { method: 'DELETE' });
      }

      /* ---------- [3c] 创意 + 广告 ---------- */
      /* 素材全部从目标户里现查，不手编：视频 ID 和目标户没有关系的那些，
         Meta 会回 2013004「广告创意中的视频无效」，跟 body 形状无关。
         现查的好处是「这个户建不建得出来」和「body 对不对」两件事不会混在一起。 */
      if (!interrupted && setId) {
        console.log('\n[3c] 真发创意 + 广告（body 来自 06/content.js，验完就删）');
        const pages = await graph('act_' + ACT + '/promote_pages', { qs: { fields: 'id,name' } });
        const vids = await graph('act_' + ACT + '/advideos', { qs: { fields: 'id', limit: '2' } });
        const imgs = await graph('act_' + ACT + '/adimages', { qs: { fields: 'hash', limit: '1' } });
        const page = ((pages.data && pages.data.data) || [])[0];
        const vid = ((vids.data && vids.data.data) || [])[0];
        const img = ((imgs.data && imgs.data.data) || [])[0];
        const missing = [page ? '' : '可投主页', vid ? '' : '视频', img ? '' : '图片'].filter(Boolean);
        if (missing.length) {
          console.log('  跳过：这个户没有 ' + missing.join('、')
            + '，素材凑不出来（这一层不编假 ID，编出来的 ID 一定被 Meta 拒，测了也没意义）');
        } else {
          const adName = 'm06 smoke ad ' + Date.now();
          /* 封面走 thumbHashes：prepareVideoThumbnails 解析成功后就是把它挂在这里，
             singleCreative 从那个口子取。直接把表里的 hash 塞进去等于跳过解析那一步，
             测的是「有封面之后创意对不对」——解析本身另外单独验。 */
          const adObj = {
            name: adName,
            videoId: String(vid.id),
            imageHash: String(img.hash),
            link: 'https://www.example.com/smoke',
            cta: 'LEARN_MORE',
            thumbHashes: { [String(vid.id)]: String(img.hash) },
          };
          const one = { body: 'm06 smoke', title: 'm06 smoke', localeId: 0 };
          const crBody = buildCreativeBody(adObj, String(page.id), one, '');
          ok('创意 body 带 object_story_spec.video_data',
            typeof crBody.object_story_spec === 'string' && crBody.object_story_spec.indexOf('"video_id"') > 0);
          ok('创意 body 带封面（缺了 Meta 回 1443226）',
            crBody.object_story_spec.indexOf('"image_hash"') > 0);
          const cr = await graph('act_' + ACT + '/adcreatives', { method: 'POST', body: crBody });
          ok('建创意 200', cr.ok && cr.data && cr.data.id,
            cr.ok ? 'id ' + cr.data.id + ' · ' + cr.ms + 'ms' : JSON.stringify(cr.error));
          if (cr.ok) {
            crId = String(cr.data.id);
            const adBody = buildAdBody(adName, setId, crId, 'PAUSED');
            ok('广告 body 带 adset_id', String(adBody.adset_id) === String(setId));
            ok('广告 body 的 creative 指向刚建的创意', String(adBody.creative).indexOf(crId) > 0, String(adBody.creative));
            const ad = await graph('act_' + ACT + '/ads', { method: 'POST', body: adBody });
            ok('建广告 200', ad.ok && ad.data && ad.data.id,
              ad.ok ? 'id ' + ad.data.id + ' · ' + ad.ms + 'ms' : JSON.stringify(ad.error));
            if (ad.ok) {
              adId = String(ad.data.id);
              const back = await graph(adId, { qs: { fields: 'id,status,effective_status,creative{id}' } });
              ok('回读广告 status=PAUSED', back.ok && back.data && String(back.data.status) === 'PAUSED',
                back.ok ? String(back.data && back.data.status) : JSON.stringify(back.error));
              ok('回读广告挂的是这个创意', back.ok && back.data
                && String((back.data.creative || {}).id) === crId, String(((back.data || {}).creative || {}).id));
            }
          }
        }
      }
    }
  } finally {
    /* 清理一律跑，不管上面怎么失败、有没有被 Ctrl+C 打断。
       删不掉要让它红：留在真户里的垃圾对象比测试红更难收拾。 */
    console.log('\n[4] 清理');
    if (adId) {
      const d = await graph(adId, { method: 'DELETE' });
      ok('删广告', d.ok, d.ok ? '' : JSON.stringify(d.error));
    }
    if (crId) {
      const d = await graph(crId, { method: 'DELETE' });
      ok('删创意', d.ok, d.ok ? '' : JSON.stringify(d.error));
    }
    if (setId) {
      const d = await graph(setId, { method: 'DELETE' });
      ok('删广告组', d.ok, d.ok ? '' : JSON.stringify(d.error));
    }
    if (campId) {
      const d = await graph(campId, { method: 'DELETE' });
      ok('删系列', d.ok, d.ok ? '' : JSON.stringify(d.error));
    }
    if (campId) {
      /* 删除是软删：回读还能读到，status 变 DELETED。
         「读不到」不等于删干净——503、超时、权限都可能让回读失败。
         只有明确看到 DELETED 才算确认。 */
      const check = await graph(campId, { qs: { fields: 'id,status' } });
      const status = String((check.data || {}).status || '');
      if (!check.ok) {
        ok('清理已确认', false,
          '回读失败（HTTP ' + check.status + ' ' + JSON.stringify(check.error || {}) + '），去 Ads Manager 按名字核一下');
      } else {
        ok('清理已确认（status=DELETED）', status === 'DELETED', status);
      }
    }
  }

  console.log('\n' + (fail ? '✗ ' + fail + ' 项失败，' + pass + ' 项通过' : '✓ 实机冒烟通过（' + pass + ' 项）'));
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error('\n炸了：' + ((e && e.message) || e));
  console.error(String((e && e.stack) || '').split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
