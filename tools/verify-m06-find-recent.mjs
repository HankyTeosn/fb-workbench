/* 2.5.122 · 06 rebuildCampaign 里的 findRecentByName：认领刚建出来的对象
   跑：node tools/verify-m06-find-recent.mjs */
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

const BODY = sliceFn('async function findRecentByName(');
const NOW = 1700000000000;

function boot(opts) {
  const o = opts || {};
  const calls = [];
  const apiFn = async (p, opt) => {
    calls.push({ path: p, qs: (opt && opt.qs) || {} });
    if (o.api) return o.api(p, opt, calls);
    return { data: [] };
  };
  const fakeDate = {
    now: () => (o.now === undefined ? NOW : o.now),
    parse: (s) => globalThis.Date.parse(s),
  };
  const factory = new Function('api', 'Date', 'isNaN', BODY + '; return findRecentByName;');
  const fn = factory(apiFn, fakeDate, globalThis.isNaN);
  return { fn, calls };
}

function iso(ms) { return new Date(ms).toISOString(); }

/* ---------- [1] 没有名字 ---------- */
console.log('[1] 没有名字不查');
{
  const b = boot();
  const extra = {};
  const r = await b.fn('act_1/ads', '', null, extra);
  check('[1] 给空串', r, '');
  check('[1] 一次请求都不发', b.calls.length, 0);
  check('[1] 不标 ambiguous', extra.ambiguous, undefined);
}

/* ---------- [2] 名字与时间窗 ---------- */
console.log('[2] 只认 5 分钟内的，读不到时间不认');
{
  const fresh = { id: 'a1', name: 'X', created_time: iso(NOW - 60 * 1000) };
  const old = { id: 'a2', name: 'X', created_time: iso(NOW - 6 * 60 * 1000) };
  const noTime = { id: 'a3', name: 'X' };

  let b = boot({ api: () => ({ data: [fresh] }) });
  check('[2] 一分钟前建的认', await b.fn('act_1/ads', 'X', null, {}), 'a1');

  b = boot({ api: () => ({ data: [old] }) });
  check('[2] 六分钟前的不认', await b.fn('act_1/ads', 'X', null, {}), '');

  b = boot({ api: () => ({ data: [noTime] }) });
  check('[2] 没有 created_time 不认', await b.fn('act_1/ads', 'X', null, {}), '');

  b = boot({ api: () => ({ data: [fresh] }) });
  const cl = new Set();
  check('[2] 认出来就返回 id', await b.fn('act_1/ads', 'X', cl, {}), 'a1');
  check('[2] 立刻占住（并发不会双双认领）', Array.from(cl).join(','), 'a1');

  b = boot({ api: () => ({ data: [{ id: 'a4', name: 'Y', created_time: iso(NOW) }] }) });
  check('[2] 名字不一样不认', await b.fn('act_1/ads', 'X', null, {}), '');
}

/* ---------- [3] 父级约束 ---------- */
console.log('[3] 带父级约束');
{
  const right = { id: 'a1', name: 'X', adset_id: '222', created_time: iso(NOW) };
  const wrong = { id: 'a9', name: 'X', adset_id: '111', created_time: iso(NOW) };

  const b = boot({ api: () => ({ data: [wrong, right] }) });
  check('[3] 只认同一广告组下的', await b.fn('act_1/ads', 'X', null, { adsetId: '222' }), 'a1');
  has('[3] 过滤条件带 adset_id', String(b.calls[0] && b.calls[0].qs.filtering), 'adset_id');
  has('[3] fields 带 adset_id', String(b.calls[0] && b.calls[0].qs.fields), 'adset_id');

  const b2 = boot({ api: () => ({ data: [wrong, right] }) });
  check('[3] 不带约束时两条同名 → 歧义', await b2.fn('act_1/ads', 'X', null, {}), '');
}

/* ---------- [4] 已认领的不重复认 ---------- */
console.log('[4] 已认领的跳过');
{
  const b = boot({ api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW) }] }) });
  const claimed = new Set(['a1']);
  check('[4] 已被别人占住的 id 不认', await b.fn('act_1/ads', 'X', claimed, {}), '');
  check('[4] 认领集合不变', Array.from(claimed).join(','), 'a1');
}

/* ---------- [5] 歧义 ---------- */
console.log('[5] 命中不止一条就不认');
{
  const two = [
    { id: 'a1', name: 'X', created_time: iso(NOW) },
    { id: 'a2', name: 'X', created_time: iso(NOW) },
  ];
  const b = boot({ api: () => ({ data: two }) });
  const claimed = new Set();
  const extra = {};
  check('[5] 两条都同名同时间 → 不认领', await b.fn('act_1/ads', 'X', claimed, extra), '');
  check('[5] 记下歧义的条数', extra.ambiguous, 2);
  check('[5] 一条都没占住', claimed.size, 0);
}

/* ---------- [6] 歧义不能被后面的查询「洗掉」 ---------- */
console.log('[6] 见过歧义之后，第二页只有一条也不能认');
{
  let round = 0;
  const b = boot({
    api: () => {
      round++;
      if (round === 1) return { data: [] };          // 带 filtering 那次：没有
      return { data: [{ id: 'a1', name: 'X', created_time: iso(NOW) }] };  // 全量：有一条
    },
  });
  /* 先让第一次（带 filtering）看到两条 → 产生歧义；第二次只剩一条 */
  let n = 0;
  const b2 = boot({
    api: () => {
      n++;
      if (n === 1) {
        /* 第一页就是歧义：两条同名 */
        return {
          data: [
            { id: 'a1', name: 'X', created_time: iso(NOW) },
            { id: 'a2', name: 'X', created_time: iso(NOW) },
          ],
        };
      }
      return { data: [{ id: 'a1', name: 'X', created_time: iso(NOW) }] };
    },
  });
  /* 让第一次查询抛错 → 走全量；全量回来两条 → 歧义；但只有一次全量，拿不到「第二次」 */
  const b3 = boot({
    api: (p, opt) => {
      cnt++;
      if (opt.qs.filtering) return { data: [ { id: 'a1', name: 'X', created_time: iso(NOW) }, { id: 'a2', name: 'X', created_time: iso(NOW) } ] };
      return { data: [{ id: 'a1', name: 'X', created_time: iso(NOW) }] };
    },
  });
  var cnt = 0;
  check('[6] 带 filtering 那次看到两条 → 直接不认', await b3.fn('act_1/ads', 'X', null, {}), '');
  void b; void b2;
}

/* ---------- [7] 没查全就不认 ---------- */
console.log('[7] 有下一页 / 顶到 limit 都不认');
{
  const one = { id: 'a1', name: 'X', created_time: iso(NOW) };

  let b = boot({ api: () => ({ data: [one], paging: { next: 'https://x' } }) });
  check('[7] 有下一页不认', await b.fn('act_1/ads', 'X', null, {}), '');

  /* 25 条里只有 1 条叫 X —— 否则「命中多条同名」也会返回空串，这条就测不到 hasMore */
  b = boot({ api: () => ({ data: Array.from({ length: 25 }, (_, i) => ({ id: 'a' + i, name: i === 0 ? 'X' : 'Y' + i, created_time: iso(NOW) })) }) });
  check('[7] 第一页顶到 25 条不认', await b.fn('act_1/ads', 'X', null, {}), '');

  b = boot({ api: () => ({ data: [one] }) });
  check('[7] 只有一条就够了', await b.fn('act_1/ads', 'X', null, {}), 'a1');
}

/* ---------- [8] covers：标量与类型 ---------- */
console.log('[8] 内容比对：类型要一致');
{
  const mk = (want, got) => boot({
    api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW), object_story_spec: got }] }),
  });
  let b = mk({ story: { link_data: { message: 'hi' } } }, { link_data: { message: 'hi' } });
  check('[8] 完全一致 → 认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: { link_data: { message: 'hi' } } } }), 'a1');

  b = mk({ story: { link_data: { message: 'hi' } } }, { link_data: { message: 'bye' } });
  check('[8] 值不一样 → 不认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: { link_data: { message: 'hi' } } } }), '');

  b = mk({ story: { link_data: { message: '' } } }, { link_data: { message: [] } });
  check('[8] 空串 vs 空数组 → 不认（不做 String 转换）', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: { link_data: { message: '' } } } }), '');

  b = mk({ story: { link_data: { n: 1 } } }, { link_data: { n: '1' } });
  check('[8] 数字 1 与字符串 "1" 算一致', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: { link_data: { n: 1 } } } }), 'a1');
}

/* ---------- [9] covers：服务端补的键放过，别的不放过 ---------- */
console.log('[9] 只放过 Graph 会回填的那几个键');
{
  const wantStory = { link_data: { message: 'hi' } };

  let b = boot({ api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW), object_story_spec: { link_data: { message: 'hi', link_display_text: '看看' } } }] }) });
  check('[9] link_display_text 是服务端补的 → 放过', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: wantStory } }), 'a1');

  b = boot({ api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW), object_story_spec: { link_data: { message: 'hi', image_crops: { x: 1 } } } }] }) });
  check('[9] image_crops 不在清单里 → 不认（裁剪不是必回填，内容还能变）', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: wantStory } }), '');

  b = boot({ api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW), object_story_spec: { link_data: { message: 'hi' }, degrees_of_freedom_spec: { a: 1 } } }] }) });
  check('[9] degrees_of_freedom_spec 在清单里 → 放过', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: wantStory } }), 'a1');
}

/* ---------- [10] adlabels 只放过空数组 ---------- */
console.log('[10] adlabels 只放过空数组');
{
  const want = { kind: 'creative', story: { link_data: { message: 'hi' } } };
  const mkAd = (adlabels) => boot({
    api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW), object_story_spec: { link_data: { message: 'hi' }, adlabels: adlabels } }] }),
  });

  let b = mkAd([]);
  check('[10] 空数组放过', await b.fn('act_1/ads', 'X', null, { want: want }), 'a1');

  b = mkAd([{ name: 'foreign' }]);
  check('[10] 非空数组不放过（有人给它打标签了）', await b.fn('act_1/ads', 'X', null, { want: want }), '');

  b = mkAd({ name: 'foreign' });
  check('[10] 类型不对（对象不是数组）也不放过', await b.fn('act_1/ads', 'X', null, { want: want }), '');
}

/* ---------- [11] 数组长度必须一致 ---------- */
console.log('[11] 数组长度不一致就不是同一条');
{
  const want = { kind: 'creative', feed: { images: [{ hash: 'h1' }] } };
  const mkFeed = (images) => boot({
    api: () => ({ data: [{ id: 'a1', name: 'X', created_time: iso(NOW), asset_feed_spec: { images: images } }] }),
  });

  let b = mkFeed([{ hash: 'h1' }]);
  check('[11] 一张对一张 → 认', await b.fn('act_1/ads', 'X', null, { want: want }), 'a1');

  b = mkFeed([{ hash: 'h1' }, { hash: 'h2' }]);
  check('[11] 多一张 → 不认', await b.fn('act_1/ads', 'X', null, { want: want }), '');
}

/* ---------- [12] 广告：创意 id 与投放状态 ---------- */
console.log('[12] 广告要比创意 id 与状态');
{
  const want = { kind: 'ad', creativeId: 'c9', status: 'PAUSED' };
  const mkAd = (row) => boot({ api: () => ({ data: [Object.assign({ id: 'a1', name: 'X', created_time: iso(NOW) }, row)] }) });

  let b = mkAd({ creative: { id: 'c9' }, status: 'PAUSED' });
  check('[12] 创意与状态都对 → 认', await b.fn('act_1/ads', 'X', null, { want: want }), 'a1');

  b = mkAd({ creative: { id: 'c8' }, status: 'PAUSED' });
  check('[12] 创意 id 不对 → 不认', await b.fn('act_1/ads', 'X', null, { want: want }), '');

  b = mkAd({ creative: { id: 'c9' }, status: 'ACTIVE' });
  check('[12] 要暂停的结果在跑 → 不认（以为停了其实在投）', await b.fn('act_1/ads', 'X', null, { want: want }), '');

  b = mkAd({ creative: { id: 'c9' } });
  check('[12] 没有 status 当空串，与 PAUSED 不等 → 不认', await b.fn('act_1/ads', 'X', null, { want: want }), '');
}

/* ---------- [13] 创意：请求了的证据必须都读到 ---------- */
console.log('[13] 请求了的证据，回读没有就算没证据');
{
  const mk = (row) => boot({ api: () => ({ data: [Object.assign({ id: 'a1', name: 'X', created_time: iso(NOW) }, row)] }) });

  let b = mk({ object_story_id: 'p1' });
  check('[13] 要帖子 id，回来的也对 → 认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', storyId: 'p1' } }), 'a1');

  b = mk({});
  check('[13] 要帖子 id，回来没有 → 不认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', storyId: 'p1' } }), '');

  b = mk({ product_set_id: 'ps1' });
  check('[13] 目录广告比 product_set_id', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', productSetId: 'ps1' } }), 'a1');

  b = mk({ object_story_id: 'p1' });
  check('[13] 要 story 但只有 object_story_id → 不认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: { link_data: { message: 'hi' } } } }), '');
}

/* ---------- [14] 多广告主开关 ---------- */
console.log('[14] 多广告主开关');
{
  const mk = (row) => boot({ api: () => ({ data: [Object.assign({ id: 'a1', name: 'X', created_time: iso(NOW), object_story_spec: { link_data: { message: 'hi' } } }, row)] }) });
  const story = { link_data: { message: 'hi' } };

  let b = mk({});
  check('[14] 要 OPT_IN（默认）读不到 → 放过', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: story, multi: { enroll_status: 'OPT_IN' } } }), 'a1');

  b = mk({});
  check('[14] 要 OPT_OUT 读不到 → 不认（否则「关掉」会静默变「开着」）', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: story, multi: { enroll_status: 'OPT_OUT' } } }), '');

  b = mk({ contextual_multi_ads: { enroll_status: 'OPT_OUT' } });
  check('[14] 读到了且一致 → 认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: story, multi: { enroll_status: 'OPT_OUT' } } }), 'a1');

  b = mk({ contextual_multi_ads: { enroll_status: 'OPT_IN' } });
  check('[14] 读到了但不一致 → 不认', await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: story, multi: { enroll_status: 'OPT_OUT' } } }), '');
}

/* ---------- [15] 两段查询与兜底 ---------- */
console.log('[15] 带 filtering 不行就走全量，全量也不行给空');
{
  const one = { id: 'a1', name: 'X', created_time: iso(NOW) };

  let b = boot({
    api: (p, opt) => {
      if (opt.qs.filtering) throw new Error('这个对象不支持 name 过滤');
      return { data: [one] };
    },
  });
  check('[15] filtering 抛错 → 走全量并认出', await b.fn('act_1/ads', 'X', null, {}), 'a1');
  check('[15] 一共发了两次', b.calls.length, 2);
  check('[15] 第二次没有 filtering', b.calls[1].qs.filtering, undefined);

  b = boot({ api: () => { throw new Error('全挂了'); } });
  check('[15] 两次都抛 → 空串不抛出去', await b.fn('act_1/ads', 'X', null, {}), '');
}

/* ---------- [16] 查询形状 ---------- */
console.log('[16] 查询形状');
{
  const b = boot({ api: () => ({ data: [] }) });
  await b.fn('act_1/ads', 'X', null, { want: { kind: 'creative', story: { a: 1 } } });
  check('[16] 第一页 25 条', b.calls[0].qs.limit, '25');
  has('[16] 按名字过滤', b.calls[0].qs.filtering, '"value":"X"');
  has('[16] 创意要比内容证据', b.calls[0].qs.fields, 'object_story_spec');
  has('[16] 创意要比 asset_feed_spec', b.calls[0].qs.fields, 'asset_feed_spec');
  check('[16] 第二页 200 条', b.calls[1].qs.limit, '200');

  const b2 = boot({ api: () => ({ data: [] }) });
  await b2.fn('act_1/ads', 'X', null, { want: { kind: 'ad' } });
  has('[16] 广告要带回 creative{id}', b2.calls[0].qs.fields, 'creative{id}');
  has('[16] 广告要带回 status', b2.calls[0].qs.fields, 'status');
  ok('[16] 广告不必带回 asset_feed_spec', String(b2.calls[0].qs.fields).indexOf('asset_feed_spec') < 0);
}

/* ---------- [17] 源码守护 ---------- */
console.log('[17] 源码守护');
const guards = [
  ['认领后就占住（并发不会双双认领）', /if \(claimed\) claimed\.add\(String\(hit\.id\)\);/.test(BODY)],
  ['命中不止一条就不认', /if \(hits\.length !== 1\)/.test(BODY)],
  ['见过歧义就一直不认', /let sawAmbiguous = false;/.test(BODY)],
  ['没查全就不认', /if \(sawAmbiguous \|\| hasMore\(js, 25\)\) return '';/.test(BODY)],
  ['读不到创建时间不认', /return !isNaN\(t\) && t >= since;/.test(BODY)],
  ['image_crops 不在放过清单里', BODY.indexOf("'image_crops'") < 0],
  ['adlabels 只放过空数组', /if \(gkeys\[e\] === 'adlabels' && \(!Array\.isArray\(got\.adlabels\) \|\| got\.adlabels\.length\)\) return false;/.test(BODY)],
  ['OPT_OUT 读不到不能放过', /if \(mWant !== 'OPT_IN'\) return false;/.test(BODY)],
  ['比 spec 用 contains 而不是严格相等', /const covers = \(got, sent\) => \{/.test(BODY)],
  ['按 adset_id 约束（同名不同组不认）', /const wantAdset = extra && extra\.adsetId \? String\(extra\.adsetId\) : '';/.test(BODY)],
];
for (const [name, cond] of guards) ok('[17] ' + name, cond);

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n认领逻辑 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 认领逻辑全部通过（' + pass + ' 项）');
