/* 停用户面板：Meta 只给两个数字，界面上必须翻成人话。

   这块的风险全在「翻译」上——码认错了比不显示更糟，用户会照错的方向去申诉。
   所以这里验的是：
   1) 认得的码翻对，不认得的码原样带出来（不瞎猜成「广告诚信政策」）；
   2) null（没读到）和 0（读到了，Meta 说没原因）必须区分开；
   3) 列表只列不能用的户，计数和列表一致；
   4) 点「为什么」能把详情铺开，失败时也把原话显示出来，不能静默什么都不发生；
   5) 每条原因都配了处理方向（漏一条就补一条，别让人盯着数字发呆）。

   和 verify-m06-conc 一样，从真实源码切出这段来跑，不复制逻辑。 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POPUP = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

/* 从 ACC_STATUS 表切到 scan() 之前：这一段就是整套停用户逻辑，一个都不落。 */
const FROM = 'const ACC_STATUS = {';
const TO = 'async function scan()';
const i0 = POPUP.indexOf(FROM);
const i1 = POPUP.indexOf(TO);
if (i0 < 0 || i1 < i0) {
  console.error('✗ 06/popup.js 里找不到停用户那段代码——源码改过了，这条测试要跟着改');
  process.exit(1);
}
const CHUNK = POPUP.slice(i0, i1);

let n = 0;
function eq(name, got, want) {
  assert.deepStrictEqual(got, want);
  n++;
  console.log('  ✓ ' + name);
}
function ok(name, cond, extra) {
  assert.ok(cond, name + (extra ? '（实际：' + extra + '）' : ''));
  n++;
  console.log('  ✓ ' + name + (extra !== undefined && extra !== true ? '  ' + extra : ''));
}

/* 够用的 DOM 桩：textContent 一赋值就清子节点，跟真浏览器一致——
   renderDead 依赖这个行为来清空列表。 */
function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    dataset: {},
    className: '',
    hidden: false,
    _cls: new Set(),
    _text: '',
  };
  el.classList = {
    add: (c) => el._cls.add(c),
    remove: (c) => el._cls.delete(c),
    contains: (c) => el._cls.has(c),
    toggle: (c, on) => {
      if (on === undefined) { if (el._cls.has(c)) el._cls.delete(c); else el._cls.add(c); return; }
      if (on) el._cls.add(c); else el._cls.delete(c);
    },
  };
  el.appendChild = (c) => { el.children.push(c); return c; };
  el.addEventListener = () => {};
  el.querySelector = () => null;
  Object.defineProperty(el, 'textContent', {
    get: () => el._text,
    set: (v) => { el._text = String(v); el.children.length = 0; },
  });
  return el;
}

function fixture(accountList) {
  const els = {
    deadList: mkEl('div'),
    deadCount: mkEl('span'),
    deadCard: mkEl('div'),
    deadHint: mkEl('p'),
  };
  const calls = [];
  const doc = { createElement: (t) => mkEl(t) };
  const $ = (id) => {
    const el = els[id];
    if (!el) throw new Error('桩里没有这个 id：' + id);
    return el;
  };
  const call = async (payload) => {
    calls.push(payload);
    const r = call.result;
    if (r instanceof Error) throw r;
    return r;
  };
  const body = CHUNK
    + '\n return { ACC_STATUS: ACC_STATUS, DISABLE_REASON: DISABLE_REASON, REASON_ADVICE: REASON_ADVICE,'
    + ' accStatusText: accStatusText, reasonText: reasonText, detailBox: detailBox,'
    + ' renderDead: renderDead, explainAct: explainAct };';
  const mod = new Function('$', 'accounts', 'call', 'document', body)($, accountList, call, doc);
  return { mod, els, calls, call };
}

const ALIVE = { id: '111', actId: 'act_111', name: '好的户', status: 1, alive: true, disableReason: '0' };
const DEAD1 = { id: '222', actId: 'act_222', name: '被停的户', status: 2, alive: false, disableReason: '1' };
const DEAD2 = { id: '333', actId: 'act_333', name: '未知原因的户', status: 7, alive: false, disableReason: '' };

console.log('[1] 状态码翻译');
{
  const f = fixture([]);
  eq('1 是正常', f.mod.accStatusText(1), '正常');
  eq('2 是已停用', f.mod.accStatusText(2), '已停用');
  eq('7 是风控审核中', f.mod.accStatusText(7), '风控审核中');
  eq('100 是待你操作', f.mod.accStatusText(100), '待你操作');
  /* 没收录的码不能默认成「正常」——那是最危险的错译 */
  eq('没收录的码原样带出来', f.mod.accStatusText(999), '未知状态 999');
  eq('null 说没读到，不说 0', f.mod.accStatusText(null), '状态没读到');
}

console.log('[2] 原因码翻译');
{
  const f = fixture([]);
  eq('1 是广告诚信政策', f.mod.reasonText(1), '广告诚信政策');
  eq('3 是支付风险', f.mod.reasonText(3), '支付风险');
  eq('11 是 BM 诚信政策', f.mod.reasonText(11), 'BM 诚信政策');
  /* 0 和 null 是两件事：0 = Meta 读了但说没原因，null = 根本没读到 */
  eq('0 说 Meta 没写原因', f.mod.reasonText(0), 'Meta 没写原因');
  eq('null 说没有原因码', f.mod.reasonText(null), '没有原因码');
  eq('没收录的码原样带出来', f.mod.reasonText(4242), '未知原因 4242');
}

console.log('[3] 每个原因码都配了处理方向（漏了这里会红）');
{
  const f = fixture([]);
  const missing = Object.keys(f.mod.DISABLE_REASON)
    .filter((k) => Number(k) !== 0)
    .filter((k) => !f.mod.REASON_ADVICE[k]);
  eq('1~12 全都有建议，只有 0（没原因）不需要', missing, []);
  ok('每条建议都不是空串', Object.values(f.mod.REASON_ADVICE).every((s) => String(s).trim().length > 6));
}

console.log('[4] 列表只列不能用的户');
{
  const f = fixture([ALIVE, DEAD1, DEAD2]);
  f.mod.renderDead();
  eq('计数 = 停用户数', f.els.deadCount.textContent, '2');
  eq('列表行数 = 停用户数', f.els.deadList.children.length, 2);
  const firstName = f.els.deadList.children[0].children[0].children[0].textContent;
  ok('第一行是那个停用户', /被停的户/.test(firstName) && /act_222/.test(firstName), firstName);
  ok('活跃户不在列表里', !f.els.deadList.children.some((r) => /act_111/.test(JSON.stringify(r.children[0].children.map((c) => c.textContent)))));
  const pill = f.els.deadList.children[0].children[0].children[1].textContent;
  eq('状态用翻译过的说法', pill, '已停用');
  ok('详情块默认收起', f.els.deadList.children[0].children[1].hidden === true);
  eq('详情块带 actId 方便回查', f.els.deadList.children[0].children[1].dataset.detail, 'act_222');
}

console.log('[4b] 全是好户时给一句人话，不给空列表');
{
  const f = fixture([ALIVE]);
  f.mod.renderDead();
  eq('列表里是一条提示', f.els.deadList.children.length, 1);
  ok('提示说都是正常的', /都是正常状态/.test(f.els.deadList.children[0].textContent), f.els.deadList.children[0].textContent);
  eq('计数是 0', f.els.deadCount.textContent, '0');
}

console.log('[4c] 一个户都没读到时不冒充「都正常」');
{
  const f = fixture([]);
  f.mod.renderDead();
  ok('提示先点刷新', /先点右上角刷新/.test(f.els.deadList.children[0].textContent), f.els.deadList.children[0].textContent);
}

console.log('[5] detailBox 能顺着 children 找回那一行');
{
  const f = fixture([ALIVE, DEAD1, DEAD2]);
  f.mod.renderDead();
  eq('找得到 act_333 的详情块', f.mod.detailBox('act_333').dataset.detail, 'act_333');
  eq('找不到的返回 null', f.mod.detailBox('act_999'), null);
}

console.log('[6] 点「为什么」把详情铺开');
{
  const f = fixture([ALIVE, DEAD1]);
  f.mod.renderDead();
  f.call.result = {
    result: {
      actId: 'act_222', accountStatus: 2, disableReason: 1, reviewStatus: '',
      hasFunding: false, prepay: false, createdTime: '2026-03-04T10:00:00+0000',
      country: 'BR', warnings: [],
    },
  };
  await f.mod.explainAct('act_222');
  eq('只发了一条 accDetail', f.calls.length, 1);
  eq('问的是这个户', f.calls[0].type, 'accDetail');
  eq('带上 actId', f.calls[0].actId, 'act_222');
  const txt = f.mod.detailBox('act_222').textContent;
  ok('详情块展开了', f.mod.detailBox('act_222').hidden === false);
  ok('写出状态和原始码', /已停用/.test(txt) && /account_status=2/.test(txt), txt.split('\n')[0]);
  ok('写出原因和原始码', /广告诚信政策/.test(txt) && /disable_reason=1/.test(txt), txt.split('\n')[1]);
  ok('给出处理方向', /怎么处理/.test(txt) && /账户质量/.test(txt));
  ok('没有支付方式时说清楚', /没有有效支付方式/.test(txt));
  ok('开户时间截到日', /开户时间：2026-03-04/.test(txt));
  ok('注册地区写出来', /注册地区：BR/.test(txt));
  eq('顶部提示换成户号', f.els.deadHint.textContent, 'act_222');
}

console.log('[6b] Meta 没给原因码时给一句「去哪儿看」');
{
  const f = fixture([ALIVE, DEAD2]);
  f.mod.renderDead();
  f.call.result = { result: { accountStatus: 7, disableReason: null, warnings: [] } };
  await f.mod.explainAct('act_333');
  const txt = f.mod.detailBox('act_333').textContent;
  ok('说原因是没拿到码', /没有原因码/.test(txt));
  ok('指向「账户质量」页', /账户质量/.test(txt) && /更准/.test(txt), txt.split('\n').slice(-2).join(' / '));
}

console.log('[6c] 查询失败也要说话，不能静默');
{
  const f = fixture([ALIVE, DEAD1]);
  f.mod.renderDead();
  f.call.result = new Error('令牌不可用');
  await f.mod.explainAct('act_222');
  const txt = f.mod.detailBox('act_222').textContent;
  ok('详情块里写着失败原话', /读不到原因/.test(txt) && /令牌不可用/.test(txt), txt);
  ok('顶部提示也是失败', /读不到原因/.test(f.els.deadHint.textContent));
  ok('详情块仍然展开（不然用户以为没点到）', f.mod.detailBox('act_222').hidden === false);
}

console.log('[6d] 附加字段读不到只降级，不把整块详情搞挂');
{
  const f = fixture([ALIVE, DEAD1]);
  f.mod.renderDead();
  f.call.result = {
    result: {
      accountStatus: 2, disableReason: 11, hasFunding: null, reviewStatus: '',
      warnings: ['账户审核状态读不到：权限不足'],
    },
  };
  await f.mod.explainAct('act_222');
  const txt = f.mod.detailBox('act_222').textContent;
  ok('主结论还在（状态 + 原因）', /已停用/.test(txt) && /BM 诚信政策/.test(txt));
  ok('附加字段的警告照样带出来', /权限不足/.test(txt));
  ok('读不到的支付方式不瞎说「没有」', !/没有有效支付方式/.test(txt), txt);
}

console.log('[7] 源码守护：两端必须接得上');
{
  ok('content 侧加了 accDetail', /async function accDetail\(act\)/.test(CONTENT));
  ok('onMessage 认得 accDetail', /case 'accDetail': return \{ result: await accDetail\(msg\.actId\) \};/.test(CONTENT));
  /* 基础字段一次读全；读不到就 null，不填 0 */
  ok('disable_reason 拿不到时是 null', /disableReason: d\.disable_reason == null \? null : Number\(d\.disable_reason\)/.test(CONTENT));
  ok('account_status 拿不到时是 null', /accountStatus: d\.account_status == null \? null : Number\(d\.account_status\)/.test(CONTENT));
  ok('附加字段各走各的 try（一个挂了不连累整块）',
    (CONTENT.match(/out\.warnings\.push\(/g) || []).length >= 2);

  ok('popup 侧按钮存在', /id="deadBtn"/.test(fs.readFileSync(path.join(ROOT, '06', 'popup.html'), 'utf8')));
  ok('popup 侧面板存在', /id="deadCard"/.test(fs.readFileSync(path.join(ROOT, '06', 'popup.html'), 'utf8')));
  ok('刷新时更新停用户计数', /\$\('deadCount'\)\.textContent = String\(accounts\.length - alive\)/.test(POPUP));
  ok('面板开着时刷新会重渲染', /classList\.contains\('hidden'\)\) renderDead\(\)/.test(POPUP));
  ok('「为什么」走事件代理', /closest\('\[data-act\]'\)/.test(POPUP));
}

console.log('\n✓ 停用户原因面板全部通过（' + n + ' 项）');
