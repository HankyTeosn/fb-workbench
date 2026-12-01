/* Offline regression: real coordinator snapshots and popup rendering; no browser or network. */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const bgSource = fs.readFileSync(new URL('../bg/06.js', import.meta.url), 'utf8');
const popupSource = fs.readFileSync(new URL('../06/popup.js', import.meta.url), 'utf8');
const clone = value => structuredClone(value);
function background(initial) {
  const storage = initial ? { 'm06.rebuild': clone(initial) } : {};
  let handle;
  const context = vm.createContext({
    console, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch() { throw new Error('Unexpected network request'); },
    chrome: {
      storage: { local: {
        get: async key => ({ [key]: clone(storage[key]) }),
        set: async values => Object.assign(storage, clone(values)),
        remove: async key => { delete storage[key]; },
      } },
      runtime: { sendMessage: async () => ({ ok: true, result: { alive: false } }) },
      tabs: { sendMessage: async () => ({ ok: true, result: { alive: false } }) },
    },
    FB: { reg: (_, listener) => { handle = listener; } },
  });
  vm.runInContext(bgSource, context);
  return { storage, call: message => handle(message, { tab: { id: 1 } }) };
}
function base() {
  return { runId: 'count-run', actId: 'act_123', planHash: 'count-plan', total: 1,
    entries: [], done: [], stats: { ads: 0, adsTotal: 60, bad: [] } };
}
async function save(b, result, release = false) {
  const common = { runId: 'count-run', key: 'c:0', name: 'campaign', owner: 'fixture' };
  const claim = await b.call({ ...common, type: 'rebuildClaim' });
  assert.equal(claim.ok, true);
  const response = await b.call({ ...common, type: 'rebuildSave', entry: { result }, release });
  assert.equal(response.ok, true);
  return response.saved;
}
function popup() {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', innerHTML: '',
      classList: { add() {}, remove() {} } });
    return elements.get(id);
  };
  let stored;
  const context = vm.createContext({ console,
    document: { getElementById: get },
    chrome: { storage: { local: { get: async key => ({ [key]: clone(stored) }) } } },
  });
  // Replace startup only; exports exercise production helpers and renderers unchanged.
  const startup = /  bind\(\);\s+loadIgnored\(\);\s+refresh\(\);/;
  assert.match(popupSource, startup);
  vm.runInContext(popupSource.replace(startup,
    `globalThis.subject = { showUnfinishedRebuild, renderBatchLog, rebuildFailureStats, startBatchRebuild,
      batchFailureTotals, batchFailureStats, failureCountText,
      configureBatch: function (run, park) {
        importPlan = {}; importInfo = { headers: [] }; oauthReady = async () => true;
        confirmAsk = () => true; startRebuild0 = run; parkRebuild = async () => park || 'empty';
      } };`)
    .replace(/\n  renderAuth\(\);\r?\n/, '\n'), context);
  const from = popupSource.indexOf('    const ending = saved.finished');
  const to = popupSource.indexOf("    return { fatal: '', fatalMessage: '', complete: !!saved.finished", from);
  assert.ok(from >= 0 && to > from);
  const formatter = popupSource.match(/    const failureText = Number\.isSafeInteger\(made\.failedAds\)[\s\S]*?;/)[0];
  const finish = new Function('saved', 'made', '$', 'progress', 'repaint', 'toast', 'active',
    formatter + '\n' + popupSource.slice(from, to));
  return {
    get,
    stats: saved => clone(context.subject.rebuildFailureStats(saved)),
    /* 批量汇总的两个口径 + 文案，都是纯函数（只 batchFailureStats 读一次存档）。 */
    totals: log => clone(context.subject.batchFailureTotals(log)),
    batchStats: async (act, result) => clone(await context.subject.batchFailureStats(act, result)),
    countText: stats => context.subject.failureCountText(stats),
    restore: async saved => { stored = saved; await context.subject.showUnfinishedRebuild(); return get('rbStat').textContent; },
    batch: log => { context.subject.renderBatchLog(log); return get('batchLog').innerHTML; },
    runBatch: async (run, park) => {
      get('batchActs').value = '123456\n234567';
      context.subject.configureBatch(run, park);
      await context.subject.startBatchRebuild();
      return { html: get('batchLog').innerHTML, text: get('batchHint').textContent };
    },
    finish: saved => {
      finish(saved, saved.stats || {}, get, () => '广告 0/60', () => {}, () => {}, false);
      return get('rbStat').textContent;
    },
  };
}

test('60 failed ad records retain 20 deduplicated explanations and display 60', async () => {
  const b = background(); await b.call({ type: 'rebuildBegin', base: base() });
  const ads = Array.from({ length: 60 }, (_, i) => ({ name: 'same-name', ok: false, message: 'reason-' + (i % 20) }));
  const result = { complete: false, ads, errors: ads.map(a => a.message) };
  const saved = await save(b, result, true);
  assert.equal(saved.stats.failedAds, 60);
  assert.equal(saved.stats.bad.length, 20);
  assert.equal(saved.stats.failedAdsPartial, false);
  assert.match(popup().finish(saved), /失败 60 条/);
  assert.doesNotMatch(popup().finish(saved), /失败 20 条/);
});

test('mixed outcomes use strict false; same names across groups/campaigns stay separate', async () => {
  const initial = base(); initial.total = 2;
  initial.entries = [{ key: 'c:1', result: { ads: [{ name: 'same', ok: false }], errors: ['same reason'] } }];
  const b = background(initial);
  const saved = await save(b, { ads: [{ name: 'same', ok: false }, { name: 'same', ok: false },
    { name: 'same', id: 'ok', ok: true }, { name: 'pending', ok: null }], errors: ['same reason'] });
  assert.equal(saved.stats.failedAds, 3);
  assert.equal(saved.stats.ads, 1);
  assert.equal(saved.stats.failedAdsPartial, true);
});

test('repeated checkpoints and retry replacement never accumulate prior failures', async () => {
  const b = background(); await b.call({ type: 'rebuildBegin', base: base() });
  for (let i = 0; i < 4; i++) {
    assert.equal((await save(b, { ads: [{ name: 'same', ok: false }, { name: 'same', ok: false }], errors: ['failed'] })).stats.failedAds, 2);
  }
  const saved = await save(b, { complete: true, ads: [{ id: '1', ok: true }, { id: '2', ok: true }], errors: [] }, true);
  assert.equal(saved.stats.failedAds, 0);
  assert.equal(saved.stats.bad.length, 0);
});

test('legacy archives derive from result records; errors alone remain uncounted', async () => {
  const p = popup();
  const old = base(); old.entries = [{ key: 'c:0', result: { ads: Array.from({ length: 60 }, () => ({ ok: false })), errors: ['one reason'] } }];
  old.stats.bad = ['one reason'];
  assert.match(await p.restore(old), /失败 60 条/);
  const unknown = base(); unknown.entries = [{ key: 'c:0', error: 'fatal before results' }];
  assert.match(await p.restore(unknown), /未统计/);
  assert.doesNotMatch(await p.restore(unknown), /失败 1 条/);
  const missing = { actId: 'act_123', total: 1, stats: { bad: ['a', 'b'] } };
  assert.match(await p.restore(missing), /未统计/);
  const lost = base(); lost.stats.bad = ['old summary'];
  assert.match(await p.restore(lost), /未统计/);
});

test('empty/new state is zero; partial fatal and unknown writes do not invent failed ads', async () => {
  const b = background(); const start = await b.call({ type: 'rebuildBegin', base: base() });
  assert.equal(start.saved.stats.failedAds, 0);
  const saved = await save(b, { fatal: 'RESULT_UNKNOWN', ads: [{ name: 'failed-record', ok: false },
    { name: 'unknown' }], nodes: { 's:0/a:1/p:0': { unknown: true } }, errors: ['fatal'] });
  assert.equal(saved.stats.failedAds, 1);
  assert.equal(saved.stats.failedAdsPartial, true);
  const text = popup().finish(saved);
  assert.match(text, /失败 1 条/);
  assert.doesNotMatch(text, /全部成功/);
});

test('batch output separates account outcomes from failed ad counts and marks old logs', () => {
  const html = popup().batch([{ act: '123', ok: false, error: 'partial', failedAds: 60, failedAdsPartial: false },
    { act: '456', ok: true, failedAds: 0, failedAdsPartial: false }, { act: '789', ok: false, error: 'old log' }]);
  assert.match(html, /失败 60 条/);
  assert.match(html, /未统计/);
  assert.doesNotMatch(html, /失败 1 条/);
});

test('real batch loop carries per-run counts; duplicate parking logs do not double totals', async () => {
  const p = popup();
  const r = await p.runBatch(async () => ({ runId: 'batch-run', complete: false,
    failedAds: 60, failedAdsPartial: false }), 'fail');
  assert.match(r.html.split('</div>')[0], /失败 60 条/);
  assert.match(r.text, /失败 60 条/);
  assert.doesNotMatch(r.html, /失败 120 条/);
});

test('batch legacy fallback only reads matching account and run; foreign archives stay uncounted', async () => {
  const p = popup();
  const old = base(); old.actId = 'act_123456';
  old.entries = [{ key: 'c:0', result: { ads: [{ ok: false }, { ok: false }] } }];
  await p.restore(old);
  const r = await p.runBatch(async () => ({ runId: old.runId, complete: false }));
  assert.match(r.html.split('</div>')[0], /失败 2 条（部分未统计）/);
  assert.match(r.text, /失败 2 条（部分未统计）/);
  assert.match(r.html, /act_234567[^<]*未统计/);
  const foreign = await p.runBatch(async () => ({ runId: 'different-run', complete: false }));
  assert.match(foreign.text, /失败未统计/);
  assert.doesNotMatch(foreign.text, /失败 2 条/);
});

test('UI and coordinator agree on old, partial, fatal, and strict-false snapshots', async () => {
  const p = popup();
  for (const entries of [[], [{ key: 'c:0', error: 'fatal' }], [{ key: 'c:0', result: { ads: [] } }],
    [{ key: 'c:0', result: { ads: [{ ok: false }, { ok: true }, { ok: 0 }, null] } }]]) {
    const old = base(); old.entries = entries;
    const b = background(old);
    const read = await b.call({ type: 'rebuildRead', runId: old.runId });
    assert.deepEqual(p.stats(old), { failedAds: read.saved.stats.failedAds, failedAdsPartial: read.saved.stats.failedAdsPartial });
  }
  const missing = base(); delete missing.entries;
  const read = await background(missing).call({ type: 'rebuildRead', runId: missing.runId });
  assert.equal(read.saved.stats.failedAds, null);
  assert.deepEqual(p.stats(missing), { failedAds: null, failedAdsPartial: true });
});

/* 批量汇总：同一户的停靠异常可能另记一行，按户去重后只算最后一条，
   否则「失败 2 条」会变成「失败 4 条」。 */
test('batchFailureTotals 按户去重，后一行覆盖前一行', () => {
  const p = popup();
  const one = p.totals([{ act: 'act_1', failedAds: 2, failedAdsPartial: false }]);
  assert.deepEqual(one, { failedAds: 2, failedAdsPartial: false });

  const dup = p.totals([
    { act: 'act_1', failedAds: 2, failedAdsPartial: false },
    { act: 'act_1', failedAds: 3, failedAdsPartial: false },
  ]);
  assert.equal(dup.failedAds, 3, '同户只算最后一条，不累加');
  assert.equal(dup.failedAdsPartial, false);

  const two = p.totals([
    { act: 'act_1', failedAds: 2, failedAdsPartial: false },
    { act: 'act_2', failedAds: 5, failedAdsPartial: false },
  ]);
  assert.equal(two.failedAds, 7, '不同户要累加');
  assert.equal(two.failedAdsPartial, false);
});

test('batchFailureTotals 有一户没统计就说「部分未统计」', () => {
  const p = popup();
  const oneUnknown = p.totals([
    { act: 'act_1', failedAds: 2, failedAdsPartial: false },
    { act: 'act_2', failedAds: null, failedAdsPartial: true },
  ]);
  assert.equal(oneUnknown.failedAds, 2, '能数的照数');
  assert.equal(oneUnknown.failedAdsPartial, true, '但要说清有一户没算进去');

  /* 全都不知道时不能给 0 ——「失败 0 条」和「还没统计」是两件事 */
  const noneKnown = p.totals([{ act: 'act_1', failedAds: null }]);
  assert.equal(noneKnown.failedAds, null);
  assert.equal(noneKnown.failedAdsPartial, true);

  assert.deepEqual(p.totals([]), { failedAds: null, failedAdsPartial: false });
});

test('batchFailureStats 优先用本轮结果，没有才回头读存档', async () => {
  const p = popup();
  /* 本轮自己算出来的直接信 */
  assert.deepEqual(await p.batchStats('act_1', { failedAds: 4, failedAdsPartial: false }),
    { failedAds: 4, failedAdsPartial: false });
  /* partial 缺省按 true 处理：没说是完整的，就当不完整 */
  assert.deepEqual(await p.batchStats('act_1', { failedAds: 0 }), { failedAds: 0, failedAdsPartial: true });

  /* 没有 runId 的前置退出/异常 → 不许拿上一轮存档冒充本轮 */
  assert.deepEqual(await p.batchStats('act_1', { fatal: 'PREFLIGHT' }),
    { failedAds: null, failedAdsPartial: true });
  assert.deepEqual(await p.batchStats('act_1', null), { failedAds: null, failedAdsPartial: true });
});

test('failureCountText 三种状态说三句不同的话', () => {
  const p = popup();
  assert.equal(p.countText({ failedAds: 3, failedAdsPartial: false }), '失败 3 条');
  assert.equal(p.countText({ failedAds: 3, failedAdsPartial: true }), '失败 3 条（部分未统计）');
  assert.equal(p.countText({ failedAds: null, failedAdsPartial: true }), '失败未统计');
  assert.equal(p.countText(null), '失败未统计');
  /* 0 条要说成「失败 0 条」，不能因为 0 是假值就滑进「未统计」 */
  assert.equal(p.countText({ failedAds: 0, failedAdsPartial: false }), '失败 0 条');
});
