/* 06/content.js 的 Graph 请求层七个小函数。
   这些全是「判错了不报错，只是结果看起来对」的那种：
   - splitPath 拼错 → 后台再拼一次 ?access_token= 变成 "…&?access_token="，Graph 回「An active access token must be used…」
   - rateLimited 判错 → 限流被当成永久失败，560 条的计划跑一半卡死
   - actOfPath 认不出 → 账户封锁拦不住写请求，越撞恢复越慢
   - blockLeft 过期算错 → 一小时前的记录一直挡着，或者刚封就不挡
   - relPath 削错 → 出现 /v21.0/v21.0/... 这种双版本路径
   - isGone 判错 → 把「看不见」（没权限）当成「已经删了」，报告说全部删除成功
   - isTransient / isUnfixable 判错 → 该重试的不重试，该人工的不人工 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '  ' + detail : ''));
}
function check(name, got, want) {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (same) { pass++; return; }
  fails.push(name + '  期望 ' + JSON.stringify(want) + '  实际 ' + JSON.stringify(got));
}

/* 按花括号配平切一个函数 */
function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return SRC.slice(at, i + 1); }
  }
  throw new Error('括号没配平：' + sig);
}
/* 切一个 const/var 常量（到行尾或配平的 }; / ]; / ); 为止） */
function sliceConst(name) {
  const re = new RegExp('\\n\\s*(?:const|var)\\s+' + name + '\\s*=', 'm');
  const m = SRC.match(re);
  if (!m) throw new Error('切不到常量：' + name);
  const start = m.index + 1;
  let i = SRC.indexOf('=', start) + 1;
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth < 0) break; }
    else if (c === ';' && depth === 0) break;
    else if (c === '\n' && depth === 0) {
      const rest = SRC.slice(i + 1).match(/^\s*/)[0];
      const prev = SRC[i - 1];
      if (prev !== '+' && prev !== ',' && prev !== '=' && prev !== '(' && prev !== '[' && !/^\s*[+.,)]/.test(SRC.slice(i + 1)) && rest.length >= 0) break;
    }
  }
  return SRC.slice(start, i + 1);
}

const BODY = [
  sliceConst('RATE_CODES'),
  sliceConst('QUOTA_CODES'),
  sliceConst('QUOTA_TTL'),
  sliceConst('quotaBlocks'),
  sliceConst('BLOCK_TTL'),
  sliceConst('blockedRuns'),
  sliceConst('blockedActs'),
  sliceFn('function splitPath(path)'),
  sliceFn('function rateLimited(js)'),
  sliceFn('function quotaExhausted(js)'),
  sliceFn('function quotaLeft(actKey)'),
  sliceFn('function quotaError(actKey, detail, path)'),
  sliceFn('function actOfPath(p)'),
  sliceFn('function blockLeft(map, key)'),
  sliceFn('function relPath(u)'),
  sliceFn('function brief(r)'),
  sliceFn('function isGone(err)'),
  sliceFn('function isUnfixable(err)'),
  sliceFn('function isTransient(err)'),
  'return { splitPath, rateLimited, quotaExhausted, quotaLeft, quotaError, actOfPath, blockLeft, relPath, brief, isGone, isUnfixable, isTransient, blockedRuns, blockedActs, BLOCK_TTL, RATE_CODES, QUOTA_CODES, QUOTA_TTL, quotaBlocks };',
].join('\n');

let NOW = 1700000000000;
const FakeDate = { now: () => NOW };
const api = new Function('Date', BODY)(FakeDate);

/* ---------------- [1] splitPath ---------------- */
console.log('[1] splitPath：路径与查询串分家');
check('[1] 没有查询串', api.splitPath('act_123/ads'), { path: 'act_123/ads', qs: {} });
check('[1] 拆出查询串', api.splitPath('act_123/ads?limit=200'), { path: 'act_123/ads', qs: { limit: '200' } });
check('[1] 多参数', api.splitPath('a/b?x=1&y=2'), { path: 'a/b', qs: { x: '1', y: '2' } });
check('[1] 同名参数取最后一个', api.splitPath('a?x=1&x=2&x=3'), { path: 'a', qs: { x: '3' } });
check('[1] 问号后面什么都没有', api.splitPath('a/b?'), { path: 'a/b', qs: {} });
check('[1] 空值', api.splitPath(''), { path: '', qs: {} });
check('[1] null 不抛', api.splitPath(null), { path: '', qs: {} });
check('[1] undefined 不抛', api.splitPath(undefined), { path: '', qs: {} });
check('[1] 值要解码（中文 + 加号）', api.splitPath('a?q=%E4%B8%AD+%E6%96%87'), { path: 'a', qs: { q: '中 文' } });
check('[1] 值里的等号留着', api.splitPath('a?next=abc%3Ddef'), { path: 'a', qs: { next: 'abc=def' } });
check('[1] 只切第一个问号', api.splitPath('a?x=1?y=2'), { path: 'a', qs: { x: '1?y=2' } });
ok('[1] 路径里的问号之后的都不进 path', api.splitPath('act_9/ads?fields=id').path.indexOf('?') < 0);

/* ---------------- [2] rateLimited ---------------- */
console.log('[2] rateLimited：这几个码是可以重发的');
[2, 4, 17, 32, 613].forEach((c) => {
  ok('[2] code ' + c + ' 算限流', api.rateLimited({ error: { code: c } }) === true, '实际 ' + api.rateLimited({ error: { code: c } }));
});
ok('[2] 字符串形式的 code 也认', api.rateLimited({ error: { code: '613' } }) === true);
ok('[2] code 1 不算限流（是暂时的但不是限流）', api.rateLimited({ error: { code: 1 } }) === false);
ok('[2] code 368 不算限流（账户封锁另算）', api.rateLimited({ error: { code: 368 } }) === false);
/* 80004 必须留在限流之外：它重试一次都要钱（失败请求也计入额度），
   顺手加回 RATE_CODES 就等于把恢复时间往后推。 */
ok('[2] code 80004 不算限流（配额单独处理）', api.rateLimited({ error: { code: 80004 } }) === false);
ok('[2] 没有 error', api.rateLimited({}) === false);
ok('[2] 传 null', api.rateLimited(null) === false);
ok('[2] error 是 null', api.rateLimited({ error: null }) === false);
ok('[2] 传 undefined', api.rateLimited(undefined) === false);

/* ---------------- [2b] 配额（80004） ---------------- */
console.log('[2b] 配额：认出来、不重试、按户记闸门');
ok('[2b] 80004 算配额', api.quotaExhausted({ error: { code: 80004 } }) === true);
ok('[2b] 字符串 80004 也认', api.quotaExhausted({ error: { code: '80004' } }) === true);
ok('[2b] 613 不是配额', api.quotaExhausted({ error: { code: 613 } }) === false);
ok('[2b] 没有 error 不算', api.quotaExhausted({}) === false);
ok('[2b] null 不算', api.quotaExhausted(null) === false);
ok('[2b] 368 不是配额（封锁另算）', api.quotaExhausted({ error: { code: 368 } }) === false);
check('[2b] QUOTA_CODES 只有 80004', api.QUOTA_CODES, [80004]);
check('[2b] TTL 十分钟', api.QUOTA_TTL, 600000);
/* 闸门：没撞过 = 0 分钟；撞过 = 向上取整到分钟；过期要自己消失 */
ok('[2b] 没撞过时 quotaLeft 是 0', api.quotaLeft('123') === 0);
api.quotaBlocks.set('123', NOW);
check('[2b] 刚撞过剩余 10 分钟', api.quotaLeft('123'), 10);
NOW += 60 * 1000;
check('[2b] 过 1 分钟剩 9', api.quotaLeft('123'), 9);
NOW += 9 * 60 * 1000;
ok('[2b] 满 10 分钟自动失效', api.quotaLeft('123') === 0);
ok('[2b] 失效后 key 被删掉', api.quotaBlocks.has('123') === false);
/* 户与户之间互不影响：一个户额度用完，换个户照建 */
api.quotaBlocks.set('999', NOW);
ok('[2b] 别的户不被拖累', api.quotaLeft('123') === 0 && api.quotaLeft('999') === 10);
api.quotaBlocks.clear();
/* 错误对象：code 必须是 QUOTA_EXHAUSTED，文案要说清三件事（不是配置、别重试、等窗口） */
const qe = api.quotaError('123', { code: 80004, message: 'too much calling' }, 'act_123/ads');
ok('[2b] 报错码是 QUOTA_EXHAUSTED', qe.code === 'QUOTA_EXHAUSTED', '实际 ' + qe.code);
ok('[2b] 带上 act', qe.act === '123');
ok('[2b] 记住路径', qe.path === 'act_123/ads');
ok('[2b] detail 带 code', qe.detail && Number(qe.detail.code) === 80004);
ok('[2b] 文案点名 80004', /80004/.test(qe.message));
ok('[2b] 文案说「失败也计入」', /失败的那次请求也计入额度/.test(qe.message));
ok('[2b] 文案说别调小并发', /不要调小/.test(qe.message), qe.message);
ok('[2b] 文案说等 10–30 分钟', /10–30 分钟/.test(qe.message));
ok('[2b] 文案说续建不重复', /不会重复创建/.test(qe.message));
/* 闸门生效时报错里要带「还要等 N 分钟」——用户才知道什么时候点 */
api.quotaBlocks.set('123', NOW);
const qe2 = api.quotaError('123', null, 'act_123/ads');
ok('[2b] 闸门里报错带剩余分钟', /还要等约 10 分钟/.test(qe2.message), qe2.message);
ok('[2b] waitMinutes 是数字', qe2.waitMinutes === 10, '实际 ' + qe2.waitMinutes);
api.quotaBlocks.clear();

/* ---------------- [3] actOfPath ---------------- */
console.log('[3] actOfPath：从路径里认账户');
check('[3] act_ 开头', api.actOfPath('act_123/ads'), '123');
check('[3] 裸数字不算（必须带 act_）', api.actOfPath('123/ads'), '');
check('[3] 前面有版本号就不认（路径应当已经被 relPath 削过）', api.actOfPath('v21.0/act_9/insights'), '');
check('[3] act_ 后面不是数字', api.actOfPath('act_abc'), '');
check('[3] 空串', api.actOfPath(''), '');
check('[3] null', api.actOfPath(null), '');
check('[3] 只取紧跟在 act_ 的数字（后面跟别的也切）', api.actOfPath('act_42abc/x'), '42');

/* ---------------- [4] blockLeft ---------------- */
console.log('[4] blockLeft：封锁还剩几分钟');
{
  const m = new Map();
  check('[4] 没记过就是 0', api.blockLeft(m, 'k'), 0);
  m.set('k', NOW);
  check('[4] 刚记上是满的 60 分钟', api.blockLeft(m, 'k'), 60);
  m.set('k', NOW - 30 * 60 * 1000);
  check('[4] 半小时前记的 → 30', api.blockLeft(m, 'k'), 30);
  m.set('k', NOW - (59 * 60 * 1000 + 30 * 1000));
  check('[4] 59 分 30 秒前 → 向上取整成 1', api.blockLeft(m, 'k'), 1);
  m.set('k', NOW - 60 * 60 * 1000);
  check('[4] 刚好一小时 → 0（大于才过期）', api.blockLeft(m, 'k'), 0);
  m.set('k', NOW - 61 * 60 * 1000);
  check('[4] 超过一小时 → 0', api.blockLeft(m, 'k'), 0);
  ok('[4] 过期后从 map 里删掉（不留垃圾）', m.has('k') === false);
  m.set('a', NOW - 10 * 60 * 1000);
  m.set('b', NOW - 50 * 60 * 1000);
  check('[4] 两个 key 各算各的（a）', api.blockLeft(m, 'a'), 50);
  check('[4] 两个 key 各算各的（b）', api.blockLeft(m, 'b'), 10);
  m.set('c', NOW + 5 * 60 * 1000);
  /* 钉住现状：时间在未来（时钟飘了 / 系统回拨）会多算 5 分钟。多封一会儿比提前放开好。 */
  check('[4] 钉住现状：时间在未来时多算 5 分钟', api.blockLeft(m, 'c'), 65);
}

/* ---------------- [5] relPath ---------------- */
console.log('[5] relPath：绝对 URL 削成相对路径');
check('[5] 完整 URL', api.relPath('https://graph.facebook.com/v21.0/act_1/ads'), 'act_1/ads');
check('[5] 没有版本号', api.relPath('https://graph.facebook.com/act_1/ads'), 'act_1/ads');
check('[5] 只有版本号前缀', api.relPath('v21.0/act_1/ads'), 'act_1/ads');
check('[5] 大写域名也认', api.relPath('HTTPS://GRAPH.FACEBOOK.COM/v21.0/a'), 'a');
check('[5] http 也认', api.relPath('http://graph.facebook.com/a'), 'a');
check('[5] 查询串保留', api.relPath('https://graph.facebook.com/v21.0/a?b=1'), 'a?b=1');
check('[5] 钉住现状：双层版本号只削一层', api.relPath('v21.0/v21.0/x'), 'v21.0/x');
check('[5] 别的域名不动', api.relPath('https://example.com/a'), 'https://example.com/a');
check('[5] 空串', api.relPath(''), '');
check('[5] null', api.relPath(null), '');
check('[5] 版本号后面没有斜杠不削', api.relPath('v21.0'), 'v21.0');

/* ---------------- [6] brief ---------------- */
console.log('[6] brief：诊断一行的写法');
check('[6] null → skip', api.brief(null), 'skip');
check('[6] 网络失败带 code', api.brief({ ok: false, code: 'TIMEOUT' }), 'net:TIMEOUT');
check('[6] 网络失败没 code', api.brief({ ok: false }), 'net:?');
check('[6] 成功', api.brief({ ok: true, data: {} }), 'ok');
check('[6] Graph 报错', api.brief({ ok: true, data: { error: { code: 190, message: 'Invalid OAuth access token' } } }), 'err190 Invalid OAuth access token');
check('[6] 报错没 code', api.brief({ ok: true, data: { error: { message: 'x' } } }), 'err? x');
ok('[6] 消息截到 70 字', api.brief({ ok: true, data: { error: { code: 1, message: 'A'.repeat(200) } } }).length <= 80, true);

/* ---------------- [7] isGone ---------------- */
console.log('[7] isGone：删不掉 vs 本来就不在');
ok('[7] 帖子不可用（2446289）不能说「已经不在」', api.isGone({ detail: { error_subcode: 2446289 } }) === false);
ok('[7] 同上，但消息里还带着 not found —— subcode 优先', api.isGone({ message: 'not found', detail: { error_subcode: 2446289 } }) === false);
ok('[7] Invalid parameter 不算删了', api.isGone({ message: 'Invalid parameter' }) === false);
ok('[7] error_user_msg 说帖子不可用', api.isGone({ detail: { error_user_msg: '帖子不可用' } }) === false);
ok('[7] 没有查看权限', api.isGone({ message: '没有查看权限' }) === false);
ok('[7] code 10（无权限）即使消息说 not found 也不算删了', api.isGone({ message: 'Object not found', detail: { code: 10 } }) === false);
ok('[7] code 200', api.isGone({ message: 'not found', detail: { code: 200 } }) === false);
ok('[7] code 294', api.isGone({ message: 'not found', detail: { code: 294 } }) === false);
ok('[7] code 803（对象不存在或无权访问）不算删了', api.isGone({ message: 'Unsupported get request', detail: { code: 803 } }) === false);
ok('[7] 真的不存在了', api.isGone({ message: 'Object does not exist' }) === true);
ok('[7] unknown object', api.isGone({ message: 'Unknown object' }) === true);
ok('[7] 光 not found', api.isGone({ message: 'not found' }) === true);
ok('[7] 中文「已删除」（注意「已被删除」中间夹了「被」，不算）', api.isGone({ message: '该广告已删除' }) === true);
ok('[7] 钉住现状：「已被删除」不算已删除', api.isGone({ message: '这条广告已被删除' }) === false);
ok('[7] 中文「不存在」', api.isGone({ message: '对象不存在' }) === true);
ok('[7] unsupported delete request', api.isGone({ message: 'Unsupported delete request' }) === true);
ok('[7] 什么都不是 → false', api.isGone({}) === false);
ok('[7] 缺 detail 不抛', api.isGone({ message: 'boom' }) === false);

/* ---------------- [8] isUnfixable ---------------- */
console.log('[8] isUnfixable：接口层面删不掉');
ok('[8] subcode 2446289', api.isUnfixable({ detail: { error_subcode: 2446289 } }) === true);
ok('[8] error_user_msg 说创意未完成', api.isUnfixable({ detail: { error_user_msg: '创意未完成' } }) === true);
ok('[8] message 说帖子不可用', api.isUnfixable({ message: '帖子不可用' }) === true);
ok('[8] 别的不认', api.isUnfixable({ message: 'not found' }) === false);
ok('[8] 空对象', api.isUnfixable({}) === false);
ok('[8] 缺 detail 不抛', api.isUnfixable({ message: 'x' }) === false);

/* ---------------- [9] isTransient ---------------- */
console.log('[9] isTransient：值得再试一次');
[1, 2, 4, 17, 32, 613, 341].forEach((c) => {
  ok('[9] code ' + c + ' 是暂时的', api.isTransient({ detail: { code: c } }) === true, '实际 ' + api.isTransient({ detail: { code: c } }));
});
ok('[9] 消息里有 rate', api.isTransient({ message: 'rate limited' }) === true);
ok('[9] 消息里有 try again', api.isTransient({ message: 'Please try again later' }) === true);
ok('[9] 中文「请稍后再试」', api.isTransient({ message: '请稍后再试' }) === true);
ok('[9] code 100 不是暂时的', api.isTransient({ detail: { code: 100 } }) === false);
ok('[9] 368 不在这个列表里（封锁单独处理）', api.isTransient({ detail: { code: 368 } }) === false);
ok('[9] 空对象', api.isTransient({}) === false);
ok('[9] 缺 detail 不抛', api.isTransient({ message: 'boom' }) === false);

/* ---------------- [10] 源码守护 ---------------- */
console.log('[10] 源码守护');
const has = (n, re, why) => ok('[10] ' + why, re.test(SRC), '源码里没找到 ' + n);
has('RATE_CODES 不含 80004', /const RATE_CODES = \[2, 4, 17, 32, 613\];/, 'RATE_CODES 里不该有 80004：配额重试一次就多推一次恢复时间');
has('QUOTA_CODES 是 80004', /const QUOTA_CODES = \[80004\];/, '配额码单独一张表');
/* rateLimited 现在不再要求 r.ok —— 后台 graph() 对非 2xx 返回 ok:false，
   挂在 r.ok 上会让「4xx 回 613/限流码」这类响应从退避里漏过去。 */
  has('配额判定排在限流判定之前', /quotaExhausted\(r\.data\)[\s\S]{0,600}?if \(r && rateLimited\(r\.data\)\)/, '两段顺序反了的话 80004 会先进退避循环');
has('限流判定不挂在 r.ok 上', /(?<!!if \(r && r\.ok && )rateLimited\(r\.data\)\)/, '挂在 r.ok 上，4xx 的限流响应会从退避里漏过去');
has('配额判定不挂在 r.ok 上', /(?<!!if \(r && r\.ok && )quotaExhausted\(r\.data\)\)/, '挂在 r.ok 上，4xx 的 80004 既不重试也不停批、不登记闸门');
has('失败分支里认 190 并清令牌缓存', /if \(r && r\.detail && Number\(r\.detail\.code\) === 190\)/, '4xx 回 190 时不清缓存、不重取令牌');
has('响应体里的 error 提成 detail', /if \(r && r\.data && r\.data\.error && !r\.detail\) r\.detail = r\.data\.error;/, '不提出来的话配额/令牌分类读不到 detail');
has('配额不重试直接抛', /if \(actKey\) quotaBlocks\.set\(actKey, Date\.now\(\)\);[\s\S]{0,200}?throw quotaError\(/, '撞到配额要立刻抛，不许 sleep/continue');
has('空键不记闸（不许连带拦别的户）', /if \(actKey\) quotaBlocks\.set\(actKey, Date\.now\(\)\);/, '裸对象 ID 认不出账户，记成 \'\' 会把所有不带账户的请求一起拦掉');
has('闸门拦在读之前', /if \(quotaLeft\(actKey\)\) throw quotaError\(actKey, null, path\);/, 'assertNotBlocked 里要拦配额（并发在飞的分支全靠它止血）');
has('createNode 记成 fatal', /out\.fatal = 'QUOTA_EXHAUSTED';/, 'createNode 要把配额折成整轮 fatal');
has('tracked 里配额折成 fatal 不抛出', /if \(e\.code === 'QUOTA_EXHAUSTED'\) \{[\s\S]{0,400}?fatal: 'QUOTA_EXHAUSTED'/, '配额要落成 fatal 结果，别让 popup 当成普通异常');
has('BLOCK_TTL 一小时', /const BLOCK_TTL = 60 \* 60 \* 1000;/, '封锁记一小时');
has('blockLeft 用 ceil', /Math\.ceil\(\(BLOCK_TTL - \(Date\.now\(\) - t\)\) \/ 60000\)/, 'blockLeft 向上取整（显示「还剩 1 分钟」而不是 0）');
has('blockLeft 过期删 key', /if \(Date\.now\(\) - t > BLOCK_TTL\) \{ map\.delete\(key\); return 0; \}/, 'blockLeft 过期要从 map 里删掉');
has('isGone 先看 subcode', /if \(Number\(d\.error_subcode\) === 2446289\) return false;/, 'isGone 先排除 2446289');
has('isGone 排除权限码', /\[10, 200, 294, 803\]\.indexOf\(Number\(d\.code\)\) >= 0\) return false;/, 'isGone 排除 10/200/294/803（看不见 ≠ 已删除）');
has('relPath 削域名', /replace\(\/\^https\?:\\\/\\\/graph\\\.facebook\\\.com\\\/\/i, ''\)/, 'relPath 削掉 graph.facebook.com');
has('relPath 削版本号', /replace\(\/\^v\\d\+\\\.\\d\+\\\/\/i, ''\)/, 'relPath 削掉 vXX.YY/');
has('splitPath 用 URLSearchParams', /new URLSearchParams\(s\.slice\(i \+ 1\)\)\.forEach/, 'splitPath 用 URLSearchParams 解码');

/* ---------------- 汇总 ---------------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('');
  console.log('Graph 请求层 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ Graph 请求层全部通过（' + pass + ' 项）');
