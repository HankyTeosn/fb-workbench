/* 07 批量绑卡 · 任务编排

   跑法：node tools/verify-m07-bind.mjs

   startBind() 是「点一下开始，把 N 个户依次绑上」的那个循环。它出错不报错，
   只是钱会去错地方或者多绑一次：
     - 卡自检没过还继续 —— 一张过期卡挨个户试，每户都提交一次
     - 预检说「这一页没有这个户」还硬上 —— 在一个不相干的户上点「添加支付方式」
     - 中途点了停止还在往下跑
     - 抛错时分不清「失败」和「结果未知」—— 后者可能已经绑上了，不能当没发生
     - 用完不清卡信息 —— 卡号还躺在输入框里
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '07', 'popup.js'), 'utf8');
/* 页面侧那一份也要看：后台标签的等元素预算在那儿改的 */
const BILL = fs.readFileSync(path.join(EXT, '06', 'billing.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n  }\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 4);
}

const GOOD_CARD = '4111111111111111 12/30 123';
const GOOD_ACCS = '甲户 1000000000000001\n乙户 1900000000000001\n丙户 1900000000000002';

function harness(opts) {
  const o = opts || {};
  const els = {
    cards: { value: o.cards ?? (GOOD_CARD + '\n5555555555554444 12/30 123\n4000000000000002 12/30 123'), disabled: false },
    accs: { value: o.accs ?? GOOD_ACCS, disabled: false },
    bindBtn: { disabled: false },
    bindOneBtn: { disabled: false },
    abortBtn: { disabled: true },
    exportLogBtn: { disabled: true },
    cardRegion: { value: '香港' },
    cardCurrency: { value: '美元' },
    cardTz: { value: 'Asia/Kolkata', selectedOptions: [{ dataset: { label: '新德里 +5.5', offset: '+05:30' } }] },
    leftWrap: { classList: { add() {}, remove() {} } },
    leftCards: { value: '', focus() {}, select() {} },
    leftTitle: { textContent: '' },
    usedWrap: { classList: { add() {}, remove() {} } },
    usedCards: { value: '', focus() {}, select() {} },
    usedTitle: { textContent: '' },
    perCard: { value: String(o.perCard || 1), addEventListener() {} },
  };
  const log = [];
  const binds = [];
  /* 「已用卡」栏的实现也从源码切出来跑，别在测试里另写一份假逻辑 */
  const applyUsed = new Function('$', sliceFn(SRC, 'function applyUsedCards(') + '\nreturn applyUsedCards;')((id) => els[id]);
  const hints = [];
  const results = [];
  let abortFlag = false;
  let pendingBillingWrite = o.pending || null;

  const body = [
    sliceFn(SRC, 'function parseCards('),
    sliceFn(SRC, 'function parseAccounts('),
    sliceFn(SRC, 'function luhn('),
    sliceFn(SRC, 'function brandOf('),
    sliceFn(SRC, 'function cardsIssues('),
    sliceFn(SRC, 'function readPerCard('),
    sliceFn(SRC, 'async function settleAccount('),
    sliceFn(SRC, 'async function startBind('),
  ].join('\n');

  const fn = new Function(
    '$', 'bindLog', 'hint', 'results', 'HOLDERS', 'callBilling',
    'pendingBillingWrite', 'setTimeout', 'findBillingTab',
    'saveDraft', 'renderPairs', 'markDone', 'doneKeys', 'doneKey', 'applyUsedCards',
    'let abortFlag = false;\n' + body + '\nreturn { startBind, abort: function (v) { abortFlag = v; } };'
  );

  const call = fn(
    (id) => els[id],
    (line, type) => log.push({ line, type: type || '' }),
    (t) => hints.push(t),
    results,
    ['持有人甲', '持有人乙'],
    async (payload) => {
      if (payload.type === 'listAccounts') {
        if (o.precheckThrows) throw new Error('页面没连上');
        return { accounts: (o.onPage || []).map((id) => ({ id, disabled: (o.disabledIds || []).includes(id) })) };
      }
      if (payload.type === 'findAccount') {
        const hit = (o.afterAccounts || []).filter((a) => a.id === payload.actId)[0] || null;
        return { found: !!hit, account: hit };
      }
      if (payload.type === 'cardTails') {
        /* 绑完会再读一次页面刷新「已用卡」栏；默认给个空页，用例想测就自己给 */
        return { rows: (o.onPage || []).length, tails: [], accounts: o.afterAccounts || [] };
      }
      binds.push(payload);
      if (o.bind) {
        const r = o.bind(payload, binds.length);
        if (r instanceof Error) throw r;
        const out = r || {};
        /* 真实页面的 cardTouched：跳过的户走不到填卡那一步；走到填卡就一定为 true */
        if (out.skipped) return Object.assign({ cardTouched: false }, out);
        if (out.cardTouched === undefined) out.cardTouched = true;
        return out;
      }
      return { ok: true, cardTouched: true };
    },
    pendingBillingWrite,
    (cb) => { cb(); return 0; },
    async () => 1,
    () => {},          /* saveDraft */
    () => {},          /* renderPairs */
    () => {},          /* markDone */
    new Set(),         /* doneKeys */
    (a, t) => a + '|' + t,  /* doneKey */
    /* 真实的那一份：从 07/popup.js 切出来，用同一个 $ 跑，测的是真代码 */
    applyUsed
  );

  /* abortFlag 是模块级 let，闭包里读的是外面那个变量 —— 得留个后门 */
  const api = {
    els, log, binds, hints, results,
    start: (onlyFirst) => call.startBind(onlyFirst),
    setAbort: (v) => { call.abort(v); },
  };
  return api;
}

const lines = (h) => h.log.map((x) => x.line).join('\n');

console.log('[1] 输入不对就别开始');
{
  const h1 = harness({ cards: '' });
  await h1.start(false);
  check('没卡 → 提示', h1.hints.some((t) => /先粘卡信息/.test(t)), h1.hints.join(' | '));
  check('没卡 → 一次 bindCard 都没发', h1.binds.length === 0, String(h1.binds.length));

  const h2 = harness({ accs: '' });
  await h2.start(false);
  check('没户 → 提示', h2.hints.some((t) => /先粘要绑的户/.test(t)), h2.hints.join(' | '));
  check('没户 → 一次 bindCard 都没发', h2.binds.length === 0, '');
}

console.log('[2] 卡自检不过，一个户都不许碰');
{
  const h = harness({ cards: '4111111111111111 01/20 123', accs: '1000000000000001' });  // 过期卡
  await h.start(false);
  check('过期卡被拦下', h.hints.some((t) => /卡自检没过/.test(t)), h.hints.join(' | '));
  check('自检不过时零 bindCard（别拿过期卡挨户试）', h.binds.length === 0, String(h.binds.length));
  check('自检不过时不留结果行', h.results.length === 0, String(h.results.length));
  const luhnBad = harness({ cards: '4111111111111112 12/30 123', accs: '1000000000000001' });
  await luhnBad.start(false);
  check('Luhn 错的卡也被拦下', luhnBad.binds.length === 0, String(luhnBad.binds.length));
}

console.log('[3] 预检：不在这一屏的户也照样绑（往下滚着找，不再跳过）');
{
  const h = harness({ onPage: ['1000000000000001', '1900000000000002'] });
  await h.start(false);
  check('三个户都发了 bindCard', h.binds.length === 3, String(h.binds.length));
  check('不在屏上的那个也照绑了', h.binds.some((b) => b.actId === '1900000000000001'), h.binds.map((b) => b.actId).join(','));
  check('没有「这一页没有这个户」这种跳过', !h.results.some((r) => r.reason === '这一页没有这个户'), JSON.stringify(h.results.map((r) => r.reason)));
  check('日志提示会往下滚着找', /不在这一屏，绑到时往下滚着找/.test(lines(h)), lines(h));
}

console.log('[4] 预检自己挂了仍然往下走');
{
  const h = harness({ precheckThrows: true });
  await h.start(false);
  check('预检失败不阻断', h.binds.length === 3, String(h.binds.length));
  check('但会记一条警告', /预检没成功/.test(lines(h)), lines(h));
}

console.log('[5] 按位置配对，不循环且跳过不挪卡');
{
  const h = harness({ onPage: ['1000000000000001', '1900000000000001', '1900000000000002'], disabledIds: ['1900000000000001'] });
  await h.start(false);
  check('只给第 1 和第 3 户发请求', h.binds.map(b => b.actId).join(',') === '1000000000000001,1900000000000002', '');
  check('跳过第 2 户不挪用第 2 张卡', h.binds.map(b => b.card.number.slice(-4)).join(',') === '1111,0002', '');
  check('停用户在结果中保留其原卡尾号', h.results.some(x => x.state === '跳过' && x.tail === '4444' && /已停用/.test(x.reason)), '');
  /* 户比卡多：照绑，卡用完就停，不多不少正好跑 min(户, 卡) 对 */
  const mismatch = harness({ cards: GOOD_CARD });
  await mismatch.start(false);
  check('户多卡少照绑，只跑有卡的那几对', mismatch.binds.length === 1 && mismatch.binds[0].actId === '1000000000000001', JSON.stringify(mismatch.binds.map(b => b.actId)));
  check('提示里说清「卡用完就停」', /卡用完就停|这次不绑/.test(mismatch.hints.join()), mismatch.hints.join(' | '));
  check('没卡的户这次不发起请求', mismatch.binds.every(b => b.actId === '1000000000000001'), JSON.stringify(mismatch.binds.map(b => b.actId)));
  /* 卡比户多：照绑，多出来的卡不用 */
  const extra = harness({ accs: '甲户 1000000000000001' });
  await extra.start(false);
  check('卡多户少也照绑，只用第一张',
    extra.binds.length === 1 && /多出的|这次不用/.test(extra.hints.join()),
    extra.binds.map(b => b.card.number.slice(-4)).join(',') + ' | ' + extra.hints.join(' | '));
  const malformed = harness({ cards: GOOD_CARD + '\n坏行\n5555555555554444 12/30 123\n4000000000000002 12/30 123' });
  await malformed.start(false);
  check('坏行不被静默跳过', malformed.binds.length === 0 && /第 2 行/.test(lines(malformed)), '');
}

console.log('[6] 停止');
{
  const h = harness({
    bind: (p, n) => { if (n === 1) h.setAbort(true); return {}; },
  });
  await h.start(false);
  check('点了停止之后不再发新单', h.binds.length === 1, String(h.binds.length));
  check('日志说明还剩几个没跑', /已停止：剩下的 2 个户没跑/.test(lines(h)), lines(h));
}

console.log('[7] skipped 与异常分开记');
{
  const h = harness({
    bind: (p) => (p.actId === '1900000000000001' ? { skipped: true, reason: '页面要求新建广告账户' } : {}),
  });
  await h.start(false);
  check('skipped 记成「跳过」不是「成功」', h.results.some((r) => r.state === '跳过' && r.id === '1900000000000001'), JSON.stringify(h.results));
  check('成功计数不含跳过', h.results.filter((r) => r.state === '成功').length === 2, '');
  check('完成提示里分开报', /完成 2\/3，跳过 1/.test(h.hints.join(' ')), h.hints.join(' | '));
}

console.log('[8] 「失败」和「待核实」不能混');
{
  const h = harness({
    bind: (p) => {
      if (p.actId === '1900000000000001') {
        const e = new Error('点了保存但没读到结果');
        e.billingUncertain = true;
        return e;
      }
      return {};
    },
  });
  await h.start(false);
  check('不确定的记「待核实」（可能已经绑上了）', h.results.some((r) => r.state === '待核实'), JSON.stringify(h.results));
  check('不确定的绝不记「成功」', !h.results.some((r) => r.state === '成功' && r.id === '1900000000000001'), JSON.stringify(h.results));
  check('确定失败才记「失败」', h.results.filter((r) => r.state === '失败').length === 0, '');
  check('完成提示里带上「待核实」计数', /待核实 1/.test(h.hints.join(' ')), h.hints.join(' '));
  check('账单页读不出也不停批，后面那户照绑', h.binds.length === 3, String(h.binds.length));
  const h2 = harness({ bind: () => new Error('页面明确拒了') });
  await h2.start(false);
  check('没有 billingUncertain 的异常记「失败」', h2.results.every((r) => r.state === '失败'), JSON.stringify(h2.results));
}

console.log('[9] 用完清卡');
{
  const h = harness({});
  await h.start(false);
  check('输入框里的卡号被清空', h.els.cards.value === '', JSON.stringify(h.els.cards.value));
  check('结果里留着尾号（排查要用），但没有完整卡号', h.results.every((r) => !/4111111111111111/.test(JSON.stringify(r))), JSON.stringify(h.results));
  check('完成提示写明卡都用上了', /卡都用上了/.test(h.hints.join(' ')), h.hints.join(' '));
  check('全用完了就不留剩余卡', h.els.leftCards.value === '', JSON.stringify(h.els.leftCards.value));
  check('按钮恢复', h.els.bindBtn.disabled === false && h.els.abortBtn.disabled === true, '');
}

console.log('[10] 上一笔没结束不许开新任务');
{
  let release = null;
  const pending = new Promise((res) => { release = res; });
  const h = harness({ pending });
  await h.start(false);
  check('直接返回，零 bindCard', h.binds.length === 0, String(h.binds.length));
  check('提示说清「上一笔还在处理」', h.hints.some((t) => /上一笔页面操作仍在处理/.test(t)), h.hints.join(' | '));
  release();
}

console.log('[17] 结果待确认 + 账单页核对到有卡：按成功记，接着绑下一户');
{
  const h = harness({
    accs: '甲户 1000000000000001\n乙户 1900000000000001',
    cards: '4111111111111111 12/30 123\n5555555555554444 12/30 123',
    bind: (p, n) => (n === 1 ? { uncertain: true, reason: '列表没刷新' } : {}),
    afterAccounts: [{ id: '1000000000000001', method: 'bound', tail: '1111' }],
  });
  await h.start(false);
  check('核对到有卡就记成功', h.results.some((r) => r.state === '成功' && /核对/.test(r.reason || '')), JSON.stringify(h.results.map((r) => r.state + '/' + r.reason)));
  check('整批没停，第二户照样绑', h.binds.length === 2, String(h.binds.length));
  check('日志写明去账单页核对了', /去账单页核对/.test(lines(h)), '');
  check('核对到有卡不算白吃一张卡', h.els.leftCards.value === '', JSON.stringify(h.els.leftCards.value));
}

console.log('[18] 结果待确认 + 账单页确认没这张卡：记失败，继续下一户');
{
  const h = harness({
    accs: '甲户 1000000000000001\n乙户 1900000000000001',
    cards: '4111111111111111 12/30 123\n5555555555554444 12/30 123',
    bind: (p, n) => (n === 1 ? { uncertain: true, reason: '页面没回话' } : {}),
    afterAccounts: [{ id: '1000000000000001', method: 'unbound', tail: '' }],
  });
  await h.start(false);
  check('核对到没卡就记失败', h.results.some((r) => r.state === '失败' && /没有这张卡|没绑上/.test(r.reason || '')), JSON.stringify(h.results.map((r) => r.state + '/' + r.reason)));
  check('下一户继续绑', h.binds.length === 2, String(h.binds.length));
}

console.log('[19] 账单页读不出付款方式不能停批');
{
  const h = harness({
    bind: (p, n) => (n === 1 ? { uncertain: true, reason: '页面没回话' } : {}),
    afterAccounts: [],
  });
  await h.start(false);
  /* 账单页读不出（unknown）只是「认不出」，不是「没绑上」；以前这里直接停整批，
     老大看到的就是「绑一半停下」。现在记待核实，后面照绑。 */
  check('三户都跑完了，没停批', h.binds.length === 3, String(h.binds.length));
  check('读不出的那户记待核实', h.results.some((r) => r.state === '待核实'), JSON.stringify(h.results.map((r) => r.state)));
  check('没有「结果未知」这种会让人误判的状态', !h.results.some((r) => r.state === '结果未知'), JSON.stringify(h.results.map((r) => r.state)));
  check('日志说清是账单页那一格读不出', /读不出付款方式/.test(lines(h)), lines(h).split('\n').slice(-3).join(' | '));
}

console.log('[11] 源码守护');
{
  check('自检不过就 return', /if \(issues\.length\) \{[\s\S]{0,200}return;/.test(SRC), '');
  check('预检失败不阻断（catch 里继续）', /预检没成功/.test(SRC), '');
  check('一卡一户时按原下标配对', /perCard === 1 \? cards\[i\] : cards\[Math\.floor\(i \/ perCard\)\]/.test(SRC), '');
  check('一卡多户按每卡上限分组', /const cap = cards\.length \* perCard;/.test(SRC) && /Math\.floor\(i \/ perCard\)/.test(SRC), '');
  check('「已用卡」记的是卡下标，不是户下标', /usedCards\.add\(cardIdx\)/.test(SRC) && /usedPairs\.push/.test(SRC), '');
  check('verified:false 不报成功、不记账，改记待核实', /if \(r\.verified === false\) \{[\s\S]{0,500}state: '待核实'[\s\S]{0,300}continue;/.test(SRC), '');
  check('absent 记失败并且这张卡不算用掉', /if \(r\.absent\) \{[\s\S]{0,400}state: '失败'[\s\S]{0,200}thisCardUsed = false;/.test(SRC), '');
  check('验证阶段和收尾失败都要写进日志', /if \(r\.verifyPending\) bindLog\(/.test(SRC) && /if \(r\.cleanupFailed\) bindLog\(/.test(SRC), '');
  check('批末对待核实的户统一复核', /pendingCheck[\s\S]{0,200}settleAccount\(/.test(SRC), '');
  check('核对时尾号对不上不算这次成功', /!ck\.mismatch/.test(SRC) && /mismatch: true/.test(SRC), '');
  check('结果未知先去账单页核对，不再直接停批', /if \(e\.billingUncertain\) \{[\s\S]{0,80}settleAccount\(acc, batchTab/.test(SRC), '');
  check('核对读到有卡就按成功记，不重复绑', /ck\.state === 'bound'[\s\S]{0,400}state: '成功'/.test(SRC), '');
  check('核对读到没卡就记失败、继续下一户', /ck\.state === 'unbound'[\s\S]{0,400}state: '失败'/.test(SRC), '');
  check('账单页读不出付款方式不再停批', !/账单页也读不到[\s\S]{0,400}abortFlag = true/.test(SRC), '');
  check('unknown 记待核实而不是当成没卡', /读不出付款方式[\s\S]{0,300}state: '待核实'/.test(SRC), '');
  check('toState 把 unknown 单独分出来，不折成 unbound', /if \(a\.method === 'unbound'\) return \{ state: 'unbound'/.test(SRC) && /state: 'unknown', tail: tail, why:/.test(SRC), '');
  check('后台标签时 waitFor 预算放大', /document\.hidden/.test(BILL) && /\(behind \? 4 : 1\)/.test(BILL), '');
  check('绑卡有硬超时，堵不死后面', /HARD_MS/.test(SRC) && /pendingBillingWrite = null/.test(SRC), '');
  check('finally 里保留剩余卡，用掉的才抹掉', /\$\('cards'\)\.value = leftText;/.test(SRC) && /if \(used\.has\(idx\)\)/.test(SRC) && !/cards\.length = 0;/.test(SRC), '');
}

console.log('[12] 绑完把没用到的卡留在框里');
{
  /* 第 2 户已停用 → 它那张卡没发出去绑，不算用掉，应该留在剩余清单里 */
  const h = harness({ onPage: ['1000000000000001', '1900000000000001', '1900000000000002'], disabledIds: ['1900000000000001'] });
  await h.start(false);
  check('停用户那一张卡留在剩余里', /5555555555554444/.test(h.els.leftCards.value), JSON.stringify(h.els.leftCards.value));
  check('用掉的卡不在剩余里', !/4111111111111111/.test(h.els.leftCards.value) && !/4000000000000002/.test(h.els.leftCards.value), JSON.stringify(h.els.leftCards.value));
  check('卡信息框里只剩没用的那张', h.els.cards.value === h.els.leftCards.value, JSON.stringify(h.els.cards.value));
  check('完成提示说清还剩几张', /还剩 1 张卡没用/.test(h.hints.join(' ')), h.hints.join(' '));
  check('剩余卡是原文，能再贴回去', /^5555555555554444\s+12\/30\s+123$/.test(h.els.leftCards.value.trim()), JSON.stringify(h.els.leftCards.value));
}

console.log('[13] 失败的户不吃卡（老大：100 张卡被 30 个失败户白吃掉）');
{
  /* 第 2 户抛「上一户的弹窗没关掉」——页面根本没走到填卡，
     这张卡不能算用掉，否则跑一轮就少一张，100 张撑不住 90 个户。 */
  const h = harness({
    onPage: ['1000000000000001', '1900000000000001', '1900000000000002'],
    bind: (p, n) => (n === 2 ? new Error('上一户的弹窗没关掉（），先手动关掉再继续，别叠着绑') : { ok: true, cardTouched: true }),
  });
  await h.start(false);
  check('失败那一户的卡留在剩余里', /5555555555554444/.test(h.els.leftCards.value), JSON.stringify(h.els.leftCards.value));
  check('真绑成功的两张卡不在剩余里', !/4111111111111111/.test(h.els.leftCards.value) && !/4000000000000002/.test(h.els.leftCards.value), JSON.stringify(h.els.leftCards.value));
  check('日志说明这张卡没算用掉', /这张卡没进页面，不算用掉/.test(lines(h)), lines(h));
  check('失败那一户记成「失败」而不是成功', h.results.some((x) => x.state === '失败' && /弹窗没关掉/.test(x.reason)), JSON.stringify(h.results.map((x) => x.state)));
}

console.log('[14] 页面已把卡填进去、后来才失败的，算用掉（不能留给下一户复用）');
{
  const h = harness({
    onPage: ['1000000000000001', '1900000000000001', '1900000000000002'],
    disabledIds: ['1900000000000002'],
    bind: (p, n) => {
      if (n === 1) { const e = new Error('保存被 FB 拒绝'); e.cardTouched = true; return e; }
      return { ok: true, cardTouched: true };
    },
  });
  await h.start(false);
  check('填过卡的失败户，那张卡算用掉', !/4111111111111111/.test(h.els.leftCards.value), JSON.stringify(h.els.leftCards.value));
  check('2 户只用前 2 张卡拉，第 3 张没动过', /4000000000000002/.test(h.els.leftCards.value) && !/5555555555554444/.test(h.els.leftCards.value), JSON.stringify(h.els.leftCards.value));
}

console.log('[15] 已用卡列的是我填进框里的卡，带完整卡号 / 有效期 / CVV，按户的顺序');
{
  /* 老大要拿走的是原始卡信息，不是页面上那四位尾号——只有尾号没法再用。
     3 户 3 卡，第 2 户停用跳过：第 1 张给甲，第 3 张给丙，乙那张不占行也不能被算掉。 */
  const h = harness({
    onPage: ['1000000000000001', '1900000000000001', '1900000000000002'],
    disabledIds: ['1900000000000001'],
  });
  await h.start(false);
  const rows = h.els.usedCards.value.split('\n').filter(Boolean);
  check('只列这次真用掉的 2 张', rows.length === 2, JSON.stringify(rows));
  check('第 1 行：甲户 + 完整卡号 + 有效期 + CVV',
    /^1 {2}甲户 1000000000000001 {2}4111111111111111 {2}12\/30 {2}123$/.test(rows[0] || ''), rows[0]);
  check('第 2 行：丙户 + 第 3 张卡（跳过的乙不占行）',
    /^2 {2}丙户 1900000000000002 {2}4000000000000002 {2}12\/30 {2}123$/.test(rows[1] || ''), rows[1]);
  check('标题写清张数与顺序依据', /已用 2 张卡（按户的顺序）/.test(h.els.usedTitle.textContent), h.els.usedTitle.textContent);
  check('跳过那户的卡不在里面', !/乙户/.test(h.els.usedCards.value), h.els.usedCards.value);
  check('CVV 真的带出来了', /123/.test(rows[0] || '') && /123/.test(rows[1] || ''), JSON.stringify(rows));
}

console.log('[16] 一张都没用掉就把这一栏收起来');
{
  /* 唯一的户停用跳过 → 没碰过任何卡 → 已用卡栏收起 */
  const h = harness({
    onPage: ['1000000000000001', '1900000000000001', '1900000000000002'],
    disabledIds: ['1000000000000001', '1900000000000001', '1900000000000002'],
  });
  await h.start(false);
  check('已用卡框是空的', h.els.usedCards.value === '', JSON.stringify(h.els.usedCards.value));
  check('标题回到 0 张', /已用 0 张卡/.test(h.els.usedTitle.textContent), h.els.usedTitle.textContent);
}
console.log('[20] 一卡多户：不够卡时拿一张卡铺多个户');
{
  /* 老大要的：卡少户多，让一张卡绑多个户。3 户 1 卡、每卡上限 3 → 3 个户都用这一张。 */
  const h = harness({
    cards: '4111111111111111 12/30 123',
    perCard: 3,
    onPage: ['1000000000000001', '1900000000000001', '1900000000000002'],
  });
  await h.start(false);
  check('3 个户都绑了', h.binds.length === 3, String(h.binds.length));
  check('用的是同一张卡', h.binds.every((b) => b.card.number === '4111111111111111'), JSON.stringify(h.binds.map((b) => b.card.number)));
  const rows20 = h.els.usedCards.value.split('\n').filter(Boolean);
  check('已用卡按 3 个户列 3 行', rows20.length === 3, JSON.stringify(rows20));
  check('3 行都是这张卡的完整信息', rows20.every((r) => /4111111111111111 {2}12\/30 {2}123$/.test(r)), JSON.stringify(rows20));
  check('标题分别说清户数和卡数', /已用 3 个户 \/ 1 张卡/.test(h.els.usedTitle.textContent), h.els.usedTitle.textContent);
  check('这张卡不留在「没用」里', !/4111111111111111/.test(h.els.leftCards.value), h.els.leftCards.value);
}

console.log('[21] 一卡多户不会越过上限');
{
  /* 3 户 2 卡、每卡上限 2 → 前 2 户用第 1 张，第 3 户用第 2 张 */
  const h = harness({
    cards: '4111111111111111 12/30 123\n5555555555554444 12/30 123',
    perCard: 2,
    onPage: ['1000000000000001', '1900000000000001', '1900000000000002'],
  });
  await h.start(false);
  check('3 个户都绑了', h.binds.length === 3, String(h.binds.length));
  check('前两户用第 1 张、第 3 户用第 2 张',
    h.binds.map((b) => b.card.number).join(',') === '4111111111111111,4111111111111111,5555555555554444',
    h.binds.map((b) => b.card.number).join(','));
}

console.log('[22] 页面说存了但账单页没回填：先记待核实，跑完复核到有卡才改成功');
{
  /* 老大遇到的「假成功」：日志写 ✓ 完成，刷新一看还是「无支付方式」，得单独重绑。
     现在 verified:false 不报成功、不记账，跑完去账单页复核。 */
  const h = harness({
    accs: '甲户 1000000000000001',
    onPage: ['1000000000000001'],
    afterAccounts: [{ id: '1000000000000001', method: 'bound', tail: '1111' }],
    bind: () => ({ ok: true, verified: false, cardTouched: true }),
  });
  await h.start(false);
  check('没有直接报完成', !/✓ 完成/.test(lines(h)), lines(h));
  check('记了一条待核实', /待核实/.test(lines(h)), lines(h));
  check('跑完去复核了', /— 复核 1 个/.test(lines(h)), lines(h));
  check('复核到有卡 → 结果改成功', h.results[0] && h.results[0].state === '成功', JSON.stringify(h.results[0]));
  check('日志说清改记成功', /复核有卡.*改记成功/.test(lines(h)), lines(h));
}

console.log('[23] 复核到账单页还是没有：明确记失败，让人知道要重绑');
{
  const h = harness({
    accs: '甲户 1000000000000001',
    onPage: ['1000000000000001'],
    afterAccounts: [{ id: '1000000000000001', method: 'unbound', tail: '' }],
    bind: () => ({ ok: true, verified: false, cardTouched: true }),
  });
  await h.start(false);
  check('复核后记失败', h.results[0] && h.results[0].state === '失败', JSON.stringify(h.results[0]));
  check('日志说要重绑', /要重绑/.test(lines(h)), lines(h));
}

console.log('[24] 账单页有卡但尾号对不上：不算这次成功');
{
  /* 这一户原来就有一张卡（列表只显示默认那张），method=bound 很容易被误判成「绑上了」。
     尾号对不上就保留待核实，别报成功。 */
  const h = harness({
    accs: '甲户 1000000000000001',
    onPage: ['1000000000000001'],
    afterAccounts: [{ id: '1000000000000001', method: 'bound', tail: '9999' }],
    bind: () => ({ ok: true, verified: false, cardTouched: true }),
  });
  await h.start(false);
  check('尾号对不上不记成功', h.results[0] && h.results[0].state !== '成功', JSON.stringify(h.results[0]));
  check('日志指出核到的是别的尾号', /9999/.test(lines(h)) && /不是这次/.test(lines(h)), lines(h));
}
console.log('[25] 账单页明确没有这张卡（absent）→ 记失败要重绑，卡不算用掉');
{
  /* 06 现在把三态分开了：absent 是「连读两轮都只有无支付方式」，真没存上。
     这时候要记失败、让老大重绑；卡没进过任何一户的账，必须留在下面。
     以前一律走「待核实」，100 张卡会被这种户慢慢吃光。 */
  const h = harness({
    accs: '甲户 1000000000000001',
    onPage: ['1000000000000001'],
    bind: () => ({ ok: true, verified: false, absent: true, reason: '账单页明确没有目标卡，需要重绑', cardTouched: true }),
  });
  await h.start(false);
  check('absent 记失败', h.results[0] && h.results[0].state, '失败');
  check('日志说要重绑、卡还留着', /这一户要重绑/.test(lines(h)) && /卡还留着/.test(lines(h)), lines(h));
  check('不喊完成', !/✓ 完成/.test(lines(h)), lines(h));
  check('卡留在剩余里等着再用', /4111111111111111/.test(String(h.els.cards && h.els.cards.value)), String(h.els.cards && h.els.cards.value));
}
console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 批量绑卡任务编排全部通过（${assertions} 项）`);
