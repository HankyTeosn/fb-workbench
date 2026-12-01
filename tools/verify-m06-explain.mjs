/*
  verify-m06-explain.mjs · 06 里「把结果讲给用户听」的那几个函数

  错了不报错，只会让用户看到错误的信息：
    - explainReason 认错错误码 → 把「频率限制」说成「没有权限」，用户去改权限白折腾
    - groupFails 不归组 → 800 条失败平铺 800 行，用户根本看不出是同一个原因
    - fmtSec 算错 → 「预计 2 分 30 秒」实际要 5 分钟
    - escHtml 漏转义 → 广告名里的 < > 把布局冲乱
    - splitIssues 把提醒当硬问题 → 用户以为表建不出来，不敢点
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail)); }
}
function check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

function sliceFn(name) {
  const a = SRC.indexOf('async function ' + name + '(');
  const b = SRC.indexOf('function ' + name + '(');
  const at = a >= 0 ? a : b;
  if (at < 0) throw new Error('源码里找不到：' + name);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

/* 2.7.33：splitIssues 改成四档结构化分级（block / warn / deferred / unknown），
   判档的规则是三个正则常量 + classifyIssue，都定义在函数外面，sliceFn 切不到。
   这里按「IV_BLOCK 那行」到「function classifyIssue」之前切一块原样搬过来，
   保证测的就是源码里那份规则，而不是测试里另抄一份。 */
function sliceIssueRules() {
  const at = SRC.indexOf('const IV_BLOCK');
  if (at < 0) throw new Error('源码里找不到：const IV_BLOCK');
  const end = SRC.indexOf('function classifyIssue', at);
  if (end < at) throw new Error('源码里找不到：function classifyIssue');
  return SRC.slice(at, end);
}

const FN = sliceIssueRules() + [sliceFn('classifyIssue')].concat([
  'normGroups',
  'explainReason', 'groupFails', 'fmtSec', 'escHtml', 'splitIssues', 'issuesSummary', 'renderPlanIssues',
].map(sliceFn)).join('\n');

/* 极简假 DOM：只需要 innerHTML / textContent / classList / 属性。
   注意 sum 那几个元素必须造出来：renderPlanIssues 的「明细默认收起」
   是靠 sum.getAttribute('aria-expanded') 判的，$ 一律返回 null 的话
   永远走 else 分支，「默认收起」这条断言就成了永远真的空断言
   （2026-11-27 抓到：那条断言当时是假绿）。 */
function mkEl() {
  const cls = new Set();
  const attrs = {};
  return {
    innerHTML: '',
    textContent: '',
    classList: {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      toggle: (c, v) => (v ? cls.add(c) : cls.delete(c)),
      contains: (c) => cls.has(c),
    },
    setAttribute: (k, v) => { attrs[String(k)] = String(v); },
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    _cls: cls,
    _attrs: attrs,
  };
}
const mkBox = mkEl;

function mkEnv(o) {
  o = o || {};
  const els = {
    planIssues: mkEl(),
    planIssuesSum: mkEl(),
    planIssuesSumTxt: mkEl(),
    planIssuesMore: mkEl(),
  };
  const api = new Function('items', 'accountList', '$', 'accounts', FN +
    '\nreturn { explainReason, groupFails, fmtSec, escHtml, splitIssues, issuesSummary, renderPlanIssues };'
  )(
    o.items || [],
    [],
    (id) => els[id] || null,
    o.accounts || [],
  );
  return { api, box: els.planIssues, sum: els.planIssuesSum, sumTxt: els.planIssuesSumTxt, more: els.planIssuesMore, els };
}

/* ================= [1] explainReason ================= */
console.log('\n[1] 把错误翻成人话');
{
  const { api } = mkEnv();
  const cases = [
    ['替换创意后仍删不掉', '帖子已失效且替换创意也没救回来，只能去 Ads Manager 手动处理'],
    ['帖子/创意已失效', '帖子已失效且替换创意也没救回来，只能去 Ads Manager 手动处理'],
    ['There is a pending action on this account', '该账户有待处理事项：去 Ads Manager 顶部把提示/条款处理掉，再来删'],
    ['(#17) User request limit reached', '触发频率限制：等几分钟再删这一批'],
    ['error 613 rate limit', '触发频率限制：等几分钟再删这一批'],
    ['(#200) Permissions error', '当前身份没有这个账户的删除权限'],
    ['OAuthException', '令牌失效：刷新 Ads Manager 页重新取令牌'],
    ['(#190) access token expired', '令牌失效：刷新 Ads Manager 页重新取令牌'],
    ['object does not exist', '广告已经不存在了（可以直接当已删）'],
    ['unknown object', '广告已经不存在了（可以直接当已删）'],
    ['ad is in review', '广告在审核流程里，暂时删不掉'],
  ];
  let allOk = true;
  for (const [input, want] of cases) {
    const got = api.explainReason(input);
    if (got !== want) { allOk = false; console.log('      差：' + input + ' → ' + got); }
  }
  ok('[1] 十一种错误各翻成人话（含 #17 / #613 / #200 / #190 带括号写法）', allOk);
  check('[1] 认不出的原样返回', api.explainReason('some weird error'), 'some weird error');
  ok('[1] 认不出的截断到 120 字', api.explainReason('x'.repeat(300)).length === 120);
  check('[1] null 不炸', api.explainReason(null), '');
  check('[1] undefined 不炸', api.explainReason(), '');
  ok('[1] 空串给空串', api.explainReason('') === '');
}

/* ================= [2] groupFails ================= */
console.log('\n[2] 失败归组');
{
  const items = [
    { id: 'ad1', actId: 'act_111' },
    { id: 'ad2', actId: 'act_111' },
    { id: 'ad3', actId: 'act_111' },
    { id: 'ad4', actId: 'act_222' },
    { id: 'ad5', actId: 'act_222' },
  ];
  const { api } = mkEnv({ items });
  /* 刻意把「两个成员」那组放前面：不排序的话 Map 会按插入顺序给出来，
     排行第一的就是 2 个那组，断言才抓得住「按成员数倒序」。 */
  const g = api.groupFails([
    { id: 'ad4', message: '(#200) Permissions error' },
    { id: 'ad5', message: '(#200) Permissions error' },
    { id: 'ad1', message: '(#17) rate limit' },
    { id: 'ad2', message: '(#17) rate limit' },
    { id: 'ad3', message: '(#17) rate limit' },
  ]);
  check('[2] 同户同原因合成一组', g.length, 2);
  check('[2] 排第一的是成员最多的那组（3 个）', g[0].actId, 'act_111');
  check('[2] 组里记了成员', g[0].ids, ['ad1', 'ad2', 'ad3']);
  check('[2] 原因翻成人话', g[0].reason, '触发频率限制：等几分钟再删这一批');
  ok('[2] 按成员数从多到少排', g[0].ids.length === 3 && g[1].ids.length === 2, JSON.stringify(g.map((x) => x.ids.length)));

  /* 不同户、同一个原因 → 不能合并 */
  const g2 = api.groupFails([
    { id: 'ad1', message: '(#17) rate limit' },
    { id: 'ad4', message: '(#17) rate limit' },
  ]);
  check('[2] 不同户同原因分开成两组', g2.length, 2);

  /* 找不到对应的 item */
  const g3 = api.groupFails([{ id: 'nope', message: 'boom' }]);
  check('[2] 找不到对应广告时账户写成 act_?', g3[0].actId, 'act_?');

  /* 不同错误文案但翻出来一样 → 也该合并 */
  const g4 = api.groupFails([
    { id: 'ad1', message: '(#17) rate limit' },
    { id: 'ad2', message: 'error 613 rate limit' },
  ]);
  check('[2] 两种原文翻成同一句就合并', g4.length, 1);
  check('[2] 合并后两个 id 都在', g4[0].ids, ['ad1', 'ad2']);

  check('[2] 空列表给空数组', mkEnv().api.groupFails([]), []);
}

/* ================= [3] fmtSec ================= */
console.log('\n[3] 秒数');
{
  const { api } = mkEnv();
  check('[3] 0 秒', api.fmtSec(0), '0 秒');
  check('[3] 59 秒', api.fmtSec(59), '59 秒');
  check('[3] 60 秒 → 1 分', api.fmtSec(60), '1 分');
  check('[3] 61 秒', api.fmtSec(61), '1 分 1 秒');
  check('[3] 120 秒 → 2 分', api.fmtSec(120), '2 分');
  check('[3] 负数当 0', api.fmtSec(-5), '0 秒');
  check('[3] 非数字当 0', api.fmtSec('abc'), '0 秒');
  check('[3] 小数四舍五入', api.fmtSec(59.6), '1 分');
  check('[3] 一小时以上只按分钟（现状）', api.fmtSec(3720), '62 分');
}

/* ================= [4] escHtml ================= */
console.log('\n[4] 转义');
{
  const { api } = mkEnv();
  check('[4] 四个实体', api.escHtml('<b>&"x"</b>'), '&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;');
  check('[4] null 给空串', api.escHtml(null), '');
  /* 钉住现状：escHtml 不转单引号（只用于插进 innerHTML 的文本节点，不用于拼属性） */
  check('[4] 单引号不转（现状）', api.escHtml("it's"), "it's");
}

/* ================= [5] splitIssues ================= */
console.log('\n[5] 硬问题与提醒分开');
{
  const { api } = mkEnv();
  const g = api.splitIssues([
    '素材 5 建不出来（没有图片 hash）',
    '账户素材库里没直接列出这一段',
    '这条会被拒：没有落地链接',
    '顺手提一句别的',
  ]);
  check('[5] 硬问题两条', g.hard.length, 2);
  check('[5] 提醒两条', g.soft.length, 2);
  ok('[5] 素材库那句进提醒', g.soft.indexOf('账户素材库里没直接列出这一段') >= 0, JSON.stringify(g.soft));
  /* 「没有」出现在「账户素材库里没直接列出」里，但它必须先被判成提醒 */
  ok('[5] 素材库那句没被硬问题关键词抓走', g.hard.indexOf('账户素材库里没直接列出这一段') < 0);

  const g2 = api.splitIssues(null);
  check('[5] 传 null 给两个空数组', [g2.hard.length, g2.soft.length], [0, 0]);
  const g3 = api.splitIssues([]);
  check('[5] 传空数组也一样', [g3.hard.length, g3.soft.length], [0, 0]);
}

/* ================= [5b] 摘要一句话 ================= */
console.log('\n[5b] 体检摘要只给一句结论');
{
  const { api } = mkEnv();
  /* 2.7.33：splitIssues 改成四档（block / warn / deferred / unknown），
     摘要也跟着按四档说。老形状（只有 hard/soft）仍然认，见 [5c]。 */
  ok('[5b] 没问题时返回空串', api.issuesSummary({ block: [], warn: [], deferred: [], unknown: [] }) === '');
  check('[5b] 只有提醒时说「都不挡建」',
    api.issuesSummary({ block: [], warn: ['a', 'b'], deferred: [], unknown: [] }),
    '2 处和表里不一致——都不挡建，可以跑。');
  check('[5b] 有硬问题时先说条数再说别的',
    api.issuesSummary({ block: ['x'], warn: ['a', 'b'], deferred: [], unknown: [] }),
    '1 处会建不出来，2 处和表里不一致——先把「建不出来」这几条处理掉。');
  check('[5b] 只有硬问题',
    api.issuesSummary({ block: ['x'], warn: [], deferred: [], unknown: [] }),
    '1 处会建不出来——先把「建不出来」这几条处理掉。');
  check('[5b] 四档都有时全说出来',
    api.issuesSummary({ block: ['x'], warn: ['a'], deferred: ['b'], unknown: ['c'] }),
    '1 处会建不出来，1 处和表里不一致，1 处建到那一步才知道，1 处没查成——先把「建不出来」这几条处理掉。');
  check('[5b] 没有硬问题时结尾说可以跑',
    api.issuesSummary({ block: [], warn: [], deferred: ['b'], unknown: [] }),
    '1 处建到那一步才知道——都不挡建，可以跑。');
}

/* ================= [5c] 老形状还能读 ================= */
console.log('\n[5c] 只带 hard/soft 的老形状不炸');
{
  /* 存档反序列化出来的、或者别处老代码传进来的，只有两个键。
     这里抛错等于整个体检面板白屏，比文案少一句严重得多。 */
  const { api } = mkEnv();
  let threw = null;
  let out = '';
  try { out = api.issuesSummary({ hard: ['x'], soft: ['a'] }); } catch (e) { threw = e; }
  ok('[5c] 老形状不抛', threw === null, threw && threw.message);
  check('[5c] 老形状照样说得出来', out, '1 处会建不出来，1 处和表里不一致——先把「建不出来」这几条处理掉。');
  check('[5c] 传 null 给空串', api.issuesSummary(null), '');
  check('[5c] 传 undefined 给空串', api.issuesSummary(undefined), '');
}

/* ================= [6] renderPlanIssues ================= */
console.log('\n[6] 画到面板上');
{
  const { api, box, sum, sumTxt, more } = mkEnv();
  api.renderPlanIssues([]);
  check('[6] 没有问题时不写 innerHTML', box.innerHTML, '');
  ok('[6] 没有问题时明细加 hidden', box._cls.has('hidden'));
  ok('[6] 没有问题时摘要那行也藏着', sum._cls.has('hidden'));

  api.renderPlanIssues(['没有视频 ID']);
  /* 2.7.26 起语义变了：有硬问题时**明细仍然默认收起**，露出来的是摘要那一行。
     老断言「有硬问题时不加 hidden」是「明细直接摊开」时代的，改成盯摘要行。 */
  ok('[6] 有硬问题时摘要行露出来', !sum._cls.has('hidden'), sum._cls);
  ok('[6] 有硬问题时摘要行标红', sum._cls.has('has-hard'), sum._cls);
  ok('[6] 摘要行写结论', sumTxt.textContent.indexOf('会建不出来') >= 0, sumTxt.textContent);
  ok('[6] 标题带条数', box.innerHTML.indexOf('会建不出来 · 1 条') >= 0, box.innerHTML);
  ok('[6] 明细默认收起（innerHTML 有了但 hidden 还戴着）', box._cls.has('hidden'), box._cls);
  ok('[6] 收起时按钮写「展开」', more.textContent === '展开', more.textContent);
  ok('[6] 只列硬问题时没有提醒那块', box.innerHTML.indexOf('提醒 · ') < 0, box.innerHTML);

  /* 用户点了展开，下一次渲染不能把它又收回去（每次体检都会重画）。 */
  const envU = mkEnv();
  envU.sum.setAttribute('aria-expanded', 'true');
  envU.api.renderPlanIssues(['没有视频 ID']);
  ok('[6] 已展开时重画保持展开', !envU.box._cls.has('hidden'), envU.box._cls);
  ok('[6] 已展开时按钮写「收起」', envU.more.textContent === '收起', envU.more.textContent);

  const env2 = mkEnv();
  env2.api.renderPlanIssues(['没有视频 ID', '顺手提一句']);
  /* 2.7.33 起第二块不叫「提醒」了，叫「和表里不一致」——分得更细：
     warn 是和表不一样，deferred 是建到那一步才知道，unknown 是没查成。 */
  ok('[6] 两块都有时按「会建不出来」在前',
    env2.box.innerHTML.indexOf('会建不出来') < env2.box.innerHTML.indexOf('和表里不一致'), env2.box.innerHTML);

  const env3 = mkEnv();
  env3.api.renderPlanIssues(['名字里有 <script>alert(1)</script>']);
  ok('[6] 插进 innerHTML 的内容被转义', env3.box.innerHTML.indexOf('&lt;script&gt;') >= 0, env3.box.innerHTML);
  ok('[6] 没有活的 script 标签', env3.box.innerHTML.indexOf('<script') < 0);

  /* 面板元素不存在时不炸 */
  const api2 = new Function('items', '$', FN + '\nreturn { renderPlanIssues };')([], () => null);
  let threw = null;
  try { api2.renderPlanIssues(['x']); } catch (e) { threw = e; }
  ok('[6] 面板元素不存在时不炸', threw === null, threw && threw.message);
}

/* ================= [7] 源码守护 ================= */
console.log('\n[7] 源码守护');
{
  ok('[7] explainReason 兜底截 120 字', /return m\.slice\(0, 120\);/.test(SRC));
  ok('[7] 素材库那句优先判成延后项（不是硬问题）',
    /const IV_DEFERRED = \/\([^/]*素材库里没直接列出/.test(SRC) && !/const IV_BLOCK = \/[^/]*素材库里没直接列出/.test(SRC));
  ok('[7] groupFails 按成员数倒序', /sort\(\(a, b\) => b\.ids\.length - a\.ids\.length\)/.test(SRC));
  ok('[7] renderPlanIssues 内容一律过 escHtml', /'<div class="pi-row">' \+ escHtml\(t\)/.test(SRC));
  ok('[7] 没有问题时也把 hidden 加回去', /if \(!line\) \{[\s\S]{0,120}?box\.classList\.add\('hidden'\);/.test(SRC));
  /* 2.7.26：体检明细默认收起，摘要那一行先说结论。 */
  ok('[7] 明细默认收起（aria-expanded 不是 true 就 hidden）',
    /getAttribute\('aria-expanded'\) !== 'true'\) \{[\s\S]{0,80}?box\.classList\.add\('hidden'\);/.test(SRC));
  ok('[7] 摘要摘要有硬问题时标红', /sum\.classList\.add\('has-hard'\)/.test(SRC));
  ok('[7] 摘要文案先给对方回「会不会建不出来」',
    /if \(g\.block\.length\) parts\.push\(g\.block\.length \+ ' 处会建不出来'\)/.test(SRC));
  ok('[7] 点摘要那行才展开', /\$\('planIssuesSum'\)\.addEventListener\('click'/.test(SRC));
}

console.log('\n' + (fails.length ? '✗ 把结果讲清楚：' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）' : '✓ 把结果讲清楚全部通过（' + pass + ' 过 / 0 失败）'));
process.exit(fails.length ? 1 : 0);
