/* 帖子导入回归：执行 plan.js 的真实源码，不复制解析逻辑。 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(fileURLToPath(new URL('../06/plan.js', import.meta.url)), 'utf8');
function sliceFn(name, source = src) {
  source = source.replace(/\r\n/g, '\n');
  const start = source.indexOf('  function ' + name + '(');
  assert.ok(start >= 0, '找不到真实函数 ' + name);
  /* 结尾认「两个空格缩进的右花括号 + 换行」：函数体都是四个空格缩进，
     里面不会出现这种形状。别按花括号配平——函数体里的正则就有 {5,}，
     数括号会数错，而且错得很安静。 */
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end > start, '找不到函数结束 ' + name);
  return source.slice(start, end + 4);
}
const scope = {};
new Function('globalThis', src)(scope);
const buildPlan = scope.FBImportPlan.buildPlan;
const postRef = new Function(sliceFn('postRef') + '\nreturn postRef;')();
const headers = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Countries', 'Post ID',
  'Object Story ID', 'Story ID', 'Permalink', 'Link Object ID', 'Video ID', 'Creative Type'];
function plan(records, overrides = {}) {
  return buildPlan({ headers, rows: records.map(r => headers.map(h => ({
    'Campaign Name': '系列', 'Ad Set Name': '组', 'Ad Name': '帖子', Countries: 'US',
    'Creative Type': 'Video Page Post Ad', ...r
  })[h] || '')) }, overrides);
}
const ads = p => p.campaigns.flatMap(c => c.adsets.flatMap(s => s.ads));
let count = 0;
function test(name, fn) { fn(); count++; console.log('  ✓ ' + name); }

/* 2026-12-03 改口径：Story ID 与 Video ID 同号 = 「用主页发一条视频帖」，
   不是引用已有帖子。旧行为是当帖子、并从 Permalink 抠 owner 去拼 object_story_id，
   结果主页被顶成 Permalink 里那个号（真机 30/30 行全这样，那个号根本读不到，
   整轮停在「主页读不到」建出 0 条），而表里 Link Object ID 明明是自己有权限的主页。
   现在的行为：退回 video，主页用本行 Link Object ID，让 Meta 在目标主页下新发帖。 */
test('Story ID 与 Video ID 同号时不当作帖子，按视频素材建、主页用 Link Object ID', () => {
  const p = plan([{ 'Story ID': 's:1900000000000091', 'Video ID': 'v:1900000000000091',
    Permalink: 'https://www.facebook.com/61578663824427/videos/1900000000000091',
    'Link Object ID': 'o:1900000000000004' }]);
  const ad = ads(p)[0];
  assert.equal(ad.kind, 'video');
  assert.equal(ad.postId, '', '同号不该再拼 object_story_id');
  assert.equal(ad.postOwner, '');
  assert.equal(ad.videoId, '1900000000000091');
  assert.equal(ad.pageId, '1900000000000004', '主页要取 Link Object ID，不能取 Permalink 的 owner');
  assert.equal(p.defaults.pageId, '1900000000000004', '整表默认主页也不该被 Permalink 顶掉');
  assert.equal(p.warnings.filter(w => /「Story ID」和「Video ID」是同一个号/.test(w)).length, 1,
    '要说清为什么按视频建：' + JSON.stringify(p.warnings));
});
/* 面板填了主页时，同号行走 video 之后主页就用面板那个，不再看 Link Object ID。 */
test('同号走 video 时面板主页优先于 Link Object ID', () => {
  const ad = ads(plan([{ 'Story ID': 's:1900000000000091', 'Video ID': 'v:1900000000000091',
    'Link Object ID': 'o:1900000000000004' }], { pageId: '888888' }))[0];
  assert.equal(ad.kind, 'video');
  assert.equal(ad.pageId, '888888');
});
/* 反过来也要守：两个号不一样时，帖子身份必须原样保留，别被这条新规则误伤。 */
test('Story ID 与 Video ID 不同号时照旧当帖子', () => {
  const ad = ads(plan([{ 'Story ID': 's:1900000000000091', 'Video ID': 'v:1900000000000077',
    'Link Object ID': 'o:1900000000000004' }]))[0];
  assert.equal(ad.kind, 'post');
  assert.equal(ad.postId, '1900000000000004_1900000000000091');
});
/* 只写了 Video ID、Story ID 空的行本来就是 video，不能被同号判断拦下来。 */
test('Story ID 为空时不受同号规则影响', () => {
  const ad = ads(plan([{ 'Video ID': 'v:1900000000000091',
    'Link Object ID': 'o:1900000000000004' }]))[0];
  assert.equal(ad.kind, 'video');
  assert.equal(ad.pageId, '1900000000000004');
});

const permalinkOwner = new Function(sliceFn('permalinkOwner') + '\nreturn permalinkOwner;')();
test('permalinkOwner 解析 videos/posts、查询串、子域及尾斜线', () => {
  for (const url of ['https://www.facebook.com/123456/videos/987654',
    'https://facebook.com/123456/posts/987654/?ref=feed#top',
    'https://m.facebook.com/123456/videos/987654?x=1',
    'https://www.FACEBOOK.com/123456/posts/987654']) {
    assert.equal(permalinkOwner(url), '123456', url);
  }
});
test('permalinkOwner 不把外域、伪域名、用户名及非帖子路径当 owner', () => {
  for (const url of ['', null, undefined, 'bad url', 'https://example.com/123456/posts/987654',
    'https://facebook.com.evil.test/123456/videos/987654',
    'https://evil.test/facebook.com/123456/posts/987654',
    'https://facebook.com/name/posts/987654', 'https://facebook.com/123456/about',
    'ftp://facebook.com/123456/posts/987654']) assert.equal(permalinkOwner(url), '', String(url));
});
test('postRef 处理 s:/v:/全形/空/非法', () => {
  for (const [input, want] of [['s:123456', '123456'], ['v:987654', '987654'],
    ['  s: 123456_987654  ', '123456_987654'], ['', ''], [null, ''],
    ['invalid', ''], ['1234', ''], ['s:123456_bad', '']]) assert.equal(postRef(input), want);
});
test('sliceFn 对 Windows CRLF 源码也能截出真实函数', () => {
  const ref = new Function(sliceFn('postRef', src.replace(/\r?\n/g, '\r\n')) + '\nreturn postRef;')();
  assert.equal(ref('s:123456_987654'), '123456_987654');
});
test('Post ID > Object Story ID > Story ID；完整 ID 自带 owner 优先于 Permalink', () => {
  const base = { 'Story ID': 's:999999', Permalink: 'https://facebook.com/444444/posts/999999',
    'Link Object ID': 'o:555555' };
  const p = plan([{ ...base, 'Post ID': '111111_666666', 'Object Story ID': '222222_777777' },
    { ...base, 'Object Story ID': '222222_777777' }, base]);
  assert.deepEqual(ads(p).map(a => [a.postId, a.postOwner]), [
    ['111111_666666', '111111'], ['222222_777777', '222222'], ['444444_999999', '444444']]);
});
/* 显式单段 Post ID（Post ID 列只写了帖子段）以前是原样保留，结果到了 postCreative
   那边因为缺 <owner>_ 前缀被拦下，用户按提示补 Permalink 也没有用——代码只拿 owner
   算了个 postOwner，根本没拼进 postId。现在补 Permalink 真能救回来。 */
test('显式单段 Post ID 用 Permalink 的 owner 补齐', () => {
  const one = ads(plan([{ 'Post ID': '123456', 'Story ID': 's:999999',
    Permalink: 'https://facebook.com/444444/posts/999999' }]))[0];
  assert.equal(one.postId, '444444_123456');
  assert.equal(one.postOwner, '444444');
});
test('显式单段 Post ID 没 Permalink 时用面板主页补，并说清是猜的', () => {
  const p = plan([{ 'Post ID': '123456' }], { pageId: '444444' });
  assert.equal(ads(p)[0].postId, '444444_123456');
  const note = p.warnings.filter(w => /只有帖子号，表里又没有 Permalink/.test(w));
  assert.equal(note.length, 1, '要说清这是按本行主页拼的：' + JSON.stringify(p.warnings));
  assert.ok(note[0].includes('Post ID'), '要指明是哪一列只给了帖子段：' + note[0]);
});
test('Story ID 无 Permalink 时回退到面板主页，面板覆盖 Link Object ID', () => {
  const p = plan([{ 'Story ID': 's:999999', 'Link Object ID': 'o:555555' }], { pageId: '444444' });
  assert.equal(ads(p)[0].postId, '444444_999999');
  assert.equal(ads(p)[0].postOwner, '444444');
  assert.equal(ads(plan([{ 'Story ID': 'v:999999', 'Link Object ID': 'o:555555' }]))[0].postId,
    '555555_999999');
});
test('完整 Story ID 也不重复拼 owner', () => {
  assert.equal(ads(plan([{ 'Story ID': 's:123456_987654',
    'Link Object ID': 'o:555555' }]))[0].postId, '123456_987654');
});
test('缺 owner 保留帖子段并明确告警；无链接/图片/视频仍是帖子', () => {
  const p = plan([{ 'Story ID': 's:999999' }]);
  assert.equal(ads(p)[0].postId, '999999');
  assert.equal(ads(p)[0].postOwner, '');
  assert.equal(ads(p)[0].kind, 'post');
  assert.equal(p.warnings.filter(w => /没写主页号.*Meta/.test(w)).length, 1);
  assert.ok(!p.warnings.some(w => /没有落地链接|认不出创意形态|视频广告但/.test(w)));
});
/* 归属告警是整表汇总的：官方导出的帖子表里一行一个帖子、主页可能各不相同，
   只在第一行喊一句「挂在 A 名下」会让人以为改一个地方就全好，实际只修好一部分。

   注意这里必须填面板主页（overrides.pageId）：面板不填时，每行的有效主页就跟着帖子
   自己的 owner 走，压根不存在「指定主页和帖子归属对不上」这回事，报冲突反而是误报。 */
const ownerWarn = p => p.warnings.filter(w => /归属主页跟这一行指定/.test(w));
const WITH_PAGE = { pageId: '999999' };
test('多个主人各不同：一次把全部主人和条数都报出来', () => {
  const p = plan(['111111', '222222', '333333'].map(owner => ({
    'Story ID': 's:999999', Permalink: `https://facebook.com/${owner}/posts/999999`,
    'Link Object ID': 'o:555555'
  })), WITH_PAGE);
  const warnings = ownerWarn(p);
  assert.equal(warnings.length, 1, '只该说一遍');
  for (const id of ['111111', '222222', '333333']) {
    assert.ok(warnings[0].includes(id + ' ×1'), '要写明 ' + id + ' 各几条：' + warnings[0]);
  }
  assert.match(warnings[0], /无权使用这个帖子对象/);
  assert.match(warnings[0], /Link Object ID/);
  assert.equal(ads(p).length, 3);
  assert.ok(ads(p).every(a => a.kind === 'post'));
});
test('同一个主人出现多次时报的是总条数', () => {
  const p = plan(['111111', '111111', '222222'].map(owner => ({
    'Story ID': 's:999999', Permalink: `https://facebook.com/${owner}/posts/999999`,
    'Link Object ID': 'o:555555'
  })), WITH_PAGE);
  const w = ownerWarn(p)[0];
  assert.ok(w.includes('111111 ×2'), w);
  assert.ok(w.includes('222222 ×1'), w);
  assert.ok(w.includes('3 条帖子'), '开头要说总数：' + w);
});
test('归属跟本行主页一致时一声不吭', () => {
  const p = plan([{ 'Story ID': 's:999999',
    Permalink: 'https://facebook.com/111111/posts/999999', 'Link Object ID': 'o:111111' }]);
  assert.equal(ownerWarn(p).length, 0);
});
test('本行没指定主页时不拿「跟谁都不一样」冤枉人', () => {
  /* 表里没有 Link Object ID 列、面板也没填主页 —— 帖子归属就是唯一依据，照它建是对的 */
  const p = plan([{ 'Story ID': 's:999999',
    Permalink: 'https://facebook.com/111111/posts/999999' }]);
  assert.equal(ads(p)[0].postId, '111111_999999');
  assert.equal(ownerWarn(p).length, 0);
});

test('面板覆盖参与判据，提示说明改表无效及拆批办法，不断言整组失败', () => {
  const p = plan([{ 'Story ID': 's:999999',
    Permalink: 'https://facebook.com/111111/posts/999999', 'Link Object ID': 'o:111111' }],
  { pageId: '555555' });
  assert.equal(ads(p)[0].pageId, '555555');
  const w = ownerWarn(p)[0];
  assert.ok(w, '即使表中主页匹配，面板覆盖导致的差异也要报告');
  assert.match(w, /面板.*覆盖/);
  assert.match(w, /拆批/);
  assert.ok(!/整个广告组跟着失败|对不上的那些会被 Meta 回/.test(w));
  assert.match(w, /Post ID.*Object Story ID.*Story ID/);
});

test('目录优先于帖子时，不把未使用的帖子引用统计成帖子归属冲突', () => {
  const p = buildPlan({ headers: ['Campaign Name', 'Ad Name', 'Product Set ID', 'Story ID',
    'Permalink', 'Link Object ID'], rows: [['系列', '目录', 'p:888888', 's:999999',
    'https://facebook.com/111111/posts/999999', 'o:555555']] }, {});
  assert.equal(ads(p)[0].kind, 'catalog');
  assert.equal(ownerWarn(p).length, 0);
});
/* 目录行常常残留 Story ID / Link Object ID（导出里带的，跟目录创意无关）。
   归属提示要等 kind 定了再报，否则会拿一个目录根本不读的字段吓人。 */
test('目录行带 Story ID 又没 Permalink 时，不报帖子归属的猜测警告', () => {
  const p = buildPlan({ headers: ['Campaign Name', 'Ad Name', 'Product Set ID', 'Story ID',
    'Link Object ID'], rows: [['系列', '目录', 'p:888888', 's:999999', 'o:555555']] }, {});
  assert.equal(ads(p)[0].kind, 'catalog');
  assert.equal(p.warnings.filter(w => /只有帖子号/.test(w)).length, 0,
    '目录不读帖子引用，不该报：' + JSON.stringify(p.warnings));
  /* 同一条数据当成普通帖子时，这个警告还是要有 —— 说明只是延后，不是删掉 */
  const q = buildPlan({ headers: ['Campaign Name', 'Ad Name', 'Story ID', 'Link Object ID'],
    rows: [['系列', '帖子', 's:999999', 'o:555555']] }, {});
  assert.equal(ads(q)[0].kind, 'post');
  assert.equal(q.warnings.filter(w => /只有帖子号/.test(w)).length, 1);
});

test('目录固定链接提醒只描述对应广告，不把首条链接说成整表所有商品的链接', () => {
  const p = buildPlan({ headers: ['Campaign Name', 'Ad Name', 'Product Set ID', 'Link'], rows: [
    ['系列', '固定', 'p:888888', 'https://example.test/fixed'],
    ['系列', '动态', 'p:888888', '{{product.url}}']
  ] }, {});
  const ws = p.warnings.filter(w => /目录广告.*落地链接/.test(w));
  assert.equal(ws.length, 1);
  assert.match(ws[0], /部分目录广告/);
  assert.match(ws[0], /template_data.link/);
  assert.equal(ads(p).length, 2);
});
console.log(`\n✓ 帖子导入全部通过（${count} 项）`);
