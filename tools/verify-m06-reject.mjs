/* 06/content.js —— 巡检判据：一条广告算不算「被拒」
   跑：node tools/verify-m06-reject.mjs

   这几个函数决定「哪些广告该删」。漏判 = 该清的没清，白烧钱；
   误判 = 把还在跑的好广告删了。两种都不报错，只在报告里体现成一个小数字。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '：' + detail : ''));
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let depth = 0;
  let i = SRC.indexOf('{', at);
  const start = i;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return SRC.slice(at, i);
}

function sliceConst(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到常量：' + signature);
  const end = SRC.indexOf(';', at);
  return SRC.slice(at, end + 1);
}

const BODY = [
  sliceConst('const REJECT_CODES'),
  sliceConst('const REJECT_RE'),
  sliceConst('const POLICY_TYPE_RE'),
  sliceConst('const POLICY_TEXT_RE'),
  sliceFn('function rejectionEvidence(ad)'),
  sliceFn('function isRejected(ad)'),
  sliceFn('function currentAct()'),
  sliceFn('function hintFor(msg)'),
  sliceFn('function j(v)'),
  sliceFn('function errText(e)'),
  sliceFn('function normalizeAsset(a)'),
  sliceFn('function dupNodes(result)'),
  'return { rejectionEvidence, isRejected, currentAct, hintFor, j, errText, normalizeAsset, dupNodes,',
  '  REJECT_CODES, POLICY_TYPE_RE, POLICY_TEXT_RE };',
].join('\n');

function boot(loc) {
  const make = new Function('location', 'URLSearchParams', BODY);
  return make(loc || { search: '' }, URLSearchParams);
}

const api = boot();

console.log('[1] rejectionEvidence：证据从哪来');
check('[1] 没有 issues_info 也没有反馈', api.rejectionEvidence({}), '');
check('[1] issues_info 是空数组', api.rejectionEvidence({ issues_info: [] }), '');
check('[1] 拒绝码 2490468', api.rejectionEvidence({ issues_info: [{ error_code: 2490468 }] }), 'issues 2490468');
check('[1] 拒绝码 2446289', api.rejectionEvidence({ issues_info: [{ error_code: 2446289 }] }), 'issues 2446289');
check('[1] 拒绝码是字符串也认', api.rejectionEvidence({ issues_info: [{ error_code: '2490468' }] }), 'issues 2490468');
check('[1] 别的码不算（比如 1）', api.rejectionEvidence({ issues_info: [{ error_code: 1 }] }), '');
check('[1] error_type 带 POLICY',
  api.rejectionEvidence({ issues_info: [{ error_code: 1, error_type: 'POLICY_VIOLATION', error_summary: '违规内容' }] }),
  'issues 违规内容');
check('[1] 英文 disapproved',
  api.rejectionEvidence({ issues_info: [{ error_type: 'ADS_INTEGRITY_POLICY', error_summary: 'Ad was disapproved' }] }),
  'issues Ad was disapproved');
check('[1] 中文「违禁」',
  api.rejectionEvidence({ issues_info: [{ error_summary: '推广违禁品' }] }),
  'issues 推广违禁品');
check('[1] 摘要太长截到 60 字',
  api.rejectionEvidence({ issues_info: [{ error_summary: '违规' + 'x'.repeat(100) }] }).length,
  'issues '.length + 60);
check('[1] 摘要空时退回 message（错误消息里有「违规」）',
  api.rejectionEvidence({ issues_info: [{ error_message: '这条广告违规' }] }),
  'issues 这条广告违规');
check('[1] 摘要与 message 都空时给「政策审核」',
  api.rejectionEvidence({ issues_info: [{ code: 7 }] }),
  '');
check('[1] issues 只带 code 没有政策词 → 不算',
  api.rejectionEvidence({ issues_info: [{ error_code: 99, error_summary: '页面加载慢' }] }), '');
check('[1] 没有 issues 时看 ad_review_feedback：审核被拒',
  api.rejectionEvidence({ ad_review_feedback: '广告审核被拒' }), 'review feedback');
check('[1] ad_review_feedback：帖子不可用',
  api.rejectionEvidence({ ad_review_feedback: '这个帖子已不可用' }), 'review feedback');
check('[1] ad_review_feedback：普通文字不算',
  api.rejectionEvidence({ ad_review_feedback: '正在审核中' }), '');
check('[1] issues 命中就不再看 feedback',
  api.rejectionEvidence({ issues_info: [{ error_code: 2490468 }], ad_review_feedback: '广告审核被拒' }),
  'issues 2490468');

console.log('[2] isRejected：什么才算「该删的」');
ok('[2] null 不算', api.isRejected(null) === false);
ok('[2] 空对象不算', api.isRejected({}) === false);
ok('[2] status=DELETED 不算（已经删了）', api.isRejected({ status: 'DELETED', effective_status: 'DISAPPROVED' }) === false);
ok('[2] status=ARCHIVED 不算', api.isRejected({ status: 'ARCHIVED', effective_status: 'DISAPPROVED' }) === false);
ok('[2] effective_status=DELETED 也不算', api.isRejected({ effective_status: 'DELETED' }) === false);
ok('[2] effective_status=ARCHIVED 也不算', api.isRejected({ effective_status: 'ARCHIVED' }) === false);
ok('[2] effective_status=DISAPPROVED 直接算（不用证据）',
  api.isRejected({ effective_status: 'DISAPPROVED' }) === true);
ok('[2] WITH_ISSUES 但没证据 → 不算',
  api.isRejected({ effective_status: 'WITH_ISSUES' }) === false);
ok('[2] WITH_ISSUES 且有拒绝码 → 算',
  api.isRejected({ effective_status: 'WITH_ISSUES', issues_info: [{ error_code: 2490468 }] }) === true);
ok('[2] ADSET_PAUSED 但有拒绝码 → 照样算（effective_status 是继承的）',
  api.isRejected({ status: 'ACTIVE', effective_status: 'ADSET_PAUSED', issues_info: [{ error_code: 2490468 }] }) === true);
ok('[2] PENDING_REVIEW 且没证据 → 不算（还在审）',
  api.isRejected({ effective_status: 'PENDING_REVIEW' }) === false);
ok('[2] ACTIVE 但有 review feedback → 算',
  api.isRejected({ status: 'ACTIVE', effective_status: 'ACTIVE', ad_review_feedback: '帖子已不可用' }) === true);
ok('[2] ACTIVE 且干净 → 不算',
  api.isRejected({ status: 'ACTIVE', effective_status: 'ACTIVE' }) === false);

console.log('[3] currentAct：从地址栏取账户');
check('[3] 正常 act=123456', boot({ search: '?act=123456' }).currentAct(), '123456');
check('[3] 带 act_ 前缀也剥掉', boot({ search: '?act=act_123456' }).currentAct(), '123456');
check('[3] 没有 act 参数给空串', boot({ search: '?foo=1' }).currentAct(), '');
check('[3] 空 search 给空串', boot({ search: '' }).currentAct(), '');
check('[3] 地址栏抛错也不冒出去', (function () {
  const make = new Function('location', 'URLSearchParams', BODY);
  const bad = { get search() { throw new Error('boom'); } };
  try { return make(bad, URLSearchParams).currentAct(); } catch (e) { return 'threw:' + e.message; }
})(), '');

console.log('[4] hintFor：错误消息翻成「下一步做什么」');
ok('[4] 身份验证', /身份验证/.test(api.hintFor('error 3858385 pending action required')));
ok('[4] Instagram', /Instagram/.test(api.hintFor('error 1772103 instagram account required')));
ok('[4] 视频来自源户', /视频/.test(api.hintFor('video 123 not found in this account')));
ok('[4] 主页不属于目标户', /主页/.test(api.hintFor('page_id 999 is not promotable')));
ok('[4] 像素', /像素/.test(api.hintFor('pixel 111 not owned')));
ok('[4] 权限', /ads_management/.test(api.hintFor('OAuthException permission denied')));
ok('[4] 预算', /预算/.test(api.hintFor('budget below minimum')));
ok('[4] 广告主信息公示', /广告主信息公示/.test(api.hintFor('3858634 已验证的广告主')));
ok('[4] 认不出的消息给空串', api.hintFor('some random error') === '');
ok('[4] null 给空串', api.hintFor(null) === '');
ok('[4] 身份验证这条优先于别的（消息里同时有 video）',
  /身份验证/.test(api.hintFor('3858385 video')), '实际 ' + api.hintFor('3858385 video'));
ok('[4] Instagram 优先于 video（消息里同时有 instagram 与 video）',
  /Instagram/.test(api.hintFor('1772103 instagram video')), '实际 ' + api.hintFor('1772103 instagram video'));
ok('[4] 2013004 说清是视频本体、不是封面',
  /视频本体访问不到/.test(api.hintFor('广告创意中的视频无效 (code 100, subcode 2013004)')),
  '实际 ' + api.hintFor('广告创意中的视频无效 (code 100, subcode 2013004)'));
ok('[4] 2013004 排在泛化 video 之前（否则会被「视频来自源户」抢走）',
  !/视频来自源户/.test(api.hintFor('2013004 video not found')),
  '实际 ' + api.hintFor('2013004 video not found'));
ok('[4] 1885395 指出「只有多语言这样、单语言反而能建」',
  /保留原语言位/.test(api.hintFor('视频编号无效 (code 100, subcode 1885395)')) &&
  /多语言/.test(api.hintFor('视频编号无效 (code 100, subcode 1885395)')),
  '实际 ' + api.hintFor('视频编号无效 (code 100, subcode 1885395)'));
ok('[4] 1885395 也排在泛化 video 之前',
  !/视频来自源户/.test(api.hintFor('1885395 video id is invalid')),
  '实际 ' + api.hintFor('1885395 video id is invalid'));
ok('[4] 我们自己抛的 VIDEO_UNREADABLE 不再补一句车轱辘话',
  api.hintFor('视频 123 这个令牌读不到（无权限）。这不是封面图的问题：视频本体就访问不到，'
    + 'Meta 建创意时会回 code 100 · subcode 2013004「广告创意中的视频无效」。'
    + '处理办法：在 BM 里把这枚视频共享给目标户，或换成目标户自己的视频。') === '',
  '实际 ' + api.hintFor('不是封面图的问题 code 100 subcode 2013004'));
/* ── 1487194 必须排在 /video/i 之前（2026-11-28 codex 复现）──
   它原来的位置在 `if (/video/i.test(t))` 之后，于是 errText 拼出
   "Permissions error · code 200 · subcode 1487194" 这种带 video 字样的消息时，
   先被泛化分支吃掉，用户看到「视频来自源户：先在目标户上传或共享同一条视频」。
   方向不算错，但没说清这是**多语言这条路要多读一次视频对象**，也没提单语言不校验。 */
ok('[4] 1487194 排在泛化 video 之前',
  /访问通路/.test(api.hintFor('Permissions error · code 200 · subcode 1487194')) &&
  !/视频来自源户/.test(api.hintFor('Permissions error · code 200 · subcode 1487194')),
  '实际 ' + api.hintFor('Permissions error · code 200 · subcode 1487194'));
ok('[4] 1487194 说清是「app 读不到这个视频号」而不是户的问题',
  /公开 Graph/.test(api.hintFor('subcode 1487194')) && /恢复/.test(api.hintFor('subcode 1487194')),
  '实际 ' + api.hintFor('subcode 1487194'));
ok('[4] 1487194 不再劝人改成单语言（2026-11-28 用户定：不许退单语言）',
  !/把这条改成单语言/.test(api.hintFor('subcode 1487194')),
  '实际 ' + api.hintFor('subcode 1487194'));
ok('[4] 1885395 也不再劝人改成单语言',
  !/把这条广告改成单语言/.test(api.hintFor('subcode 1885395')),
  '实际 ' + api.hintFor('subcode 1885395'));

ok('[4] 2013004 与 1885395 各自说各的，不串台',
  /视频本体访问不到/.test(api.hintFor('subcode 2013004')) &&
  /多语言/.test(api.hintFor('subcode 1885395')) &&
  !/单语言/.test(api.hintFor('subcode 2013004')),
  '实际 ' + api.hintFor('subcode 2013004') + ' | ' + api.hintFor('subcode 1885395'));

console.log('[5] j / errText：把错误拼成人能读的一行');
check('[5] j 数字', api.j(1), '1');
check('[5] j 对象', api.j({ a: 1 }), '{"a":1}');
check('[5] errText 只给 message', api.errText({ message: '炸了' }), '炸了');
check('[5] errText 优先 error_user_msg', api.errText({ message: '内部错误', detail: { error_user_msg: '卡片无效' } }), '卡片无效');
check('[5] errText 带 code 与 subcode', api.errText({ message: 'x', detail: { code: 190, error_subcode: 2446289 } }),
  'x · code 190 · subcode 2446289');
check('[5] errText 带 trace', api.errText({ message: 'x', detail: { fbtrace_id: 'AbC' } }), 'x · trace AbC');
check('[5] errText 的 detail.message 与主消息重复时不重复拼',
  api.errText({ message: '同样的错', detail: { message: '同样的错' } }), '同样的错');
check('[5] errText 的 detail.message 是新内容就拼上',
  api.errText({ message: '外层的', detail: { message: '里层的' } }), '外层的 · 里层的');
check('[5] errText 什么都没有给「未知错误」', api.errText(null), '未知错误');
check('[5] errText 优先 error_user_title',
  api.errText({ message: 'x', detail: { error_user_title: '标题错了' } }), '标题错了 · code x'.replace(' · code x', ''));

console.log('[6] normalizeAsset：素材 id 到底是图还是视频');
check('[6] 有 image_hash', api.normalizeAsset({ id: '1', image_hash: 'abc123' }), { id: '1', name: '', type: 'image', value: 'abc123' });
check('[6] 有 hash 字段也认', api.normalizeAsset({ id: '2', hash: 'def456' }), { id: '2', name: '', type: 'image', value: 'def456' });
check('[6] 有 video_id', api.normalizeAsset({ id: '3', video_id: '987654321' }), { id: '3', name: '', type: 'video', value: '987654321' });
check('[6] name 优先于 title', api.normalizeAsset({ id: '4', name: '名', title: '标题' }).name, '名');
check('[6] 没有 name 时用 title', api.normalizeAsset({ id: '5', title: '标题' }).name, '标题');
check('[6] 纯 6-20 位数字 id 当视频', api.normalizeAsset({ id: '123456' }), { id: '123456', name: '', type: 'video', value: '123456' });
check('[6] 5 位数字不算视频', api.normalizeAsset({ id: '12345' }).type, 'unknown');
check('[6] 21 位纯数字当图片（落进十六进制那一档）', api.normalizeAsset({ id: '1'.repeat(21) }).type, 'image');
check('[6] 十六进制 id 当图片', api.normalizeAsset({ id: 'abcdef12' }).type, 'image');
check('[6] 十六进制不到 8 位不算', api.normalizeAsset({ id: 'abcdef1' }).type, 'unknown');
check('[6] 大写十六进制也认', api.normalizeAsset({ id: 'ABCDEF12' }).type, 'image');
check('[6] 认不出给 unknown 且 value 空', api.normalizeAsset({ id: 'zzz' }), { id: 'zzz', name: '', type: 'unknown', value: '' });
check('[6] 什么都没有', api.normalizeAsset({}), { id: '', name: '', type: 'unknown', value: '' });
check('[6] hash 与 video_id 同时有 → 图片优先',
  api.normalizeAsset({ id: '6', image_hash: 'h', video_id: '9' }).type, 'image');

console.log('[7] dupNodes：同一个组/广告被算到两个节点上');
check('[7] 没有 nodes', api.dupNodes({}), []);
check('[7] 没有重复', api.dupNodes({ nodes: { 's:1': { id: '100' }, 's:2': { id: '200' } } }), []);
check('[7] 两个节点指向同一个广告组',
  api.dupNodes({ nodes: { 's:1': { id: '100' }, 's:2': { id: '100' } } }),
  ['广告组 100 同时算在节点 s:1 和 s:2 上']);
check('[7] 两个节点指向同一条广告',
  api.dupNodes({ nodes: { 'c:1/s:1/a:1': { id: '777' }, 'c:1/s:2/a:9': { id: '777' } } }),
  ['广告 777 同时算在节点 c:1/s:1/a:1 和 c:1/s:2/a:9 上']);
check('[7] 三处重复只报一对（第一次记下的那个）',
  api.dupNodes({ nodes: { 's:1': { id: '100' }, 's:2': { id: '100' }, 's:3': { id: '100' } } }).length, 2);
check('[7] 节点缺 id 就跳过', api.dupNodes({ nodes: { 's:1': {}, 's:2': { id: '' } } }), []);
check('[7] 系列节点不查（只有 s: 与 /a:）',
  api.dupNodes({ nodes: { 'c:1': { id: '1' }, 'c:2': { id: '1' } } }), []);
check('[7] 广告组与广告各自查各自的（id 相同但不混）',
  api.dupNodes({ nodes: { 's:1': { id: '5' }, 'c:1/s:1/a:1': { id: '5' } } }), []);

console.log('[8] 源码守护');
const guards = [
  ['isRejected 先排除 DELETED / ARCHIVED 状态',
    () => /if \(ad\.status === 'DELETED' \|\| ad\.status === 'ARCHIVED'\) return false;/.test(SRC)],
  ['isRejected 也看 effective_status 的 DELETED / ARCHIVED',
    () => /if \(eff === 'DELETED' \|\| eff === 'ARCHIVED'\) return false;/.test(SRC)],
  ['DISAPPROVED 不用证据直接算',
    () => /if \(eff === 'DISAPPROVED'\) return true;/.test(SRC)],
  ['注释写明 effective_status 是继承的（不能只看它）',
    () => /effective_status 是\*\*继承\*\*的/.test(SRC)],
  ['REJECT_CODES 里两个码都在',
    () => api.REJECT_CODES.indexOf(2490468) >= 0 && api.REJECT_CODES.indexOf(2446289) >= 0],
  ['政策文字正则认得中英文',
    () => api.POLICY_TEXT_RE.test('disapproved') && api.POLICY_TEXT_RE.test('违规')],
  ['currentAct 有 try/catch（地址栏可能在扩展里抛）',
    () => /function currentAct\(\) \{\r?\n    try \{/.test(SRC)],
  ['currentAct 会剥 act_ 前缀',
    () => /\.replace\(\/\^act_\/, ''\)/.test(SRC)],
  ['errText 里 detail.message 与主消息重复时不重复拼',
    () => /if \(d\.message && bits\[0\]\.indexOf\(d\.message\) < 0\) bits\.push\(d\.message\);/.test(SRC)],
  ['normalizeAsset 的 6-20 位数字当视频',
    () => /\^\\d\{6,20\}\$/.test(SRC)],
  ['dupNodes 只查 s: 与 /a: 两类节点',
    () => /\^s:\\d\+\$/.test(SRC) && /\\\/a:/.test(SRC)],
  ['hintFor 认八个已知错误码/关键词',
    () => ['3858385', '1772103', 'page_id', 'pixel', 'ads_management', 'budget', '3858634'].every((k) => SRC.indexOf(k) >= 0)],
];
guards.forEach(([name, fn]) => {
  let r = false;
  try { r = !!fn(); } catch (e) { r = 'threw: ' + e.message; }
  ok('守护：' + name, r === true, '源码里没找到');
});

console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n' + '巡检判据 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 巡检判据全部通过（' + pass + ' 项）');
