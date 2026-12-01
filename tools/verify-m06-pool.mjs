/* popup 工作池回归：执行真实 popup，消息/存档边界用可控离线执行体。 */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { webcrypto, createHash } from 'node:crypto';
import { test } from 'node:test';

const source = fs.readFileSync(new URL('../06/popup.js', import.meta.url), 'utf8');
const clone = (v) => structuredClone(v);
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(fn) {
  for (let i = 0; i < 100; i++) { if (fn()) return; await tick(); }
  assert.fail('等待工作池状态超时');
}
class Element {
  constructor() {
    this.value = ''; this.checked = false; this.disabled = false; this.children = [];
    this.events = {}; this.style = {}; this.classList = { add() {}, remove() {}, toggle() {} };
  }
  set textContent(v) { this.text = v; this.children = []; }
  get textContent() { return this.text || ''; }
  appendChild(v) { this.children.push(v); }
  addEventListener(k, v) { this.events[k] = v; }
}
function fixture({ conc = 3, resume = [], publishPending = [], fault = '', live = true } = {}) {
  const elements = new Map();
  const get = (id) => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const storage = {};
  const sent = [], tasks = [];
  const plan = { campaigns: Array.from({ length: 8 }, (_, i) => ({ name: 'C' + i, adsets: [] })),
    stats: { campaigns: 8, adsets: 8, ads: 8 } };
  if (resume.length) storage['m06.rebuild'] = {
    actId: 'act_123', runId: 'resume-run', total: 8, finished: false,
    /* 2.7.28 起 planHash 里还有 liveChildren：勾不勾「广告组和广告建好就开启」
       会决定组/广告建出来是 ACTIVE 还是 PAUSED，那是两套东西，不能算同一份计划续建。
       夹具要跟着产品的算盘走，否则永远判「不是同一份计划」，续建用例全跑不起来。 */
    planHash: createHash('sha256').update(JSON.stringify({ campaigns: plan.campaigns, multiAdvertiser: false, liveChildren: live })).digest('hex'),
    done: [...resume], entries: resume.map((name) => ({ name, publishPending: publishPending.includes(name) })),
    stats: { campaigns: resume.length, ads: resume.length, adsTotal: 8, bad: [] },
  };
  let inFlight = 0, max = 0;
  get('rbConc').value = String(conc); get('rbLive').checked = live; get('rbStop').disabled = true;
  get('pageId').value = '1234567'; get('beneficiary').value = '1001'; get('payer').value = '2001';
  const ctx = vm.createContext({
    console: { log() {} }, TextEncoder, crypto: webcrypto, confirm: () => true,
    document: { getElementById: get, createElement: () => new Element(), querySelectorAll: () => [] },
    chrome: {
      runtime: { getManifest: () => ({ version: '2.3.2' }) },
      storage: { local: {
        get: async (key) => ({ [key]: clone(storage[key]) }),
        set: async (values) => {
          Object.assign(storage, clone(values));
        },
      } },
      tabs: {
        query: async () => [{ id: 1 }],
        sendMessage: async (_, msg) => {
          sent.push(clone(msg));
          if (msg.type === 'rebuildOwner') return { ok: true, result: { alive: false } };
          if (msg.type === 'beginRebuild') { if (!storage['m06.rebuild'] || storage['m06.rebuild'].finished) storage['m06.rebuild'] = clone(msg.base); return { ok: true, result: { saved: clone(storage['m06.rebuild']) } }; }
          if (msg.type === 'ping') return { ok: true, result: { act: '123' } };
          if (msg.type === 'clearStop' && fault === 'clear') throw new Error('clear failed');
          if (msg.type !== 'rebuildCampaign') return { ok: true, result: {} };
          inFlight++; max = Math.max(max, inFlight);
          return new Promise((resolve, reject) => tasks.push({ msg, finish(kind = '') {
            inFlight--;
            if (kind === 'transport') { reject(new Error('transport failed')); return; }
            const s = storage['m06.rebuild'];
            if (kind === 'archive') { s.runId = 'other'; }
            if (kind !== 'stopped' && kind !== 'fatal' && kind !== 'api') {
              if (!s.done.includes(msg.campaign.name)) s.done.push(msg.campaign.name);
              s.stats.ads = s.done.length; s.stats.campaigns = s.done.length;
              s.entries = s.entries.filter((e) => e.name !== msg.campaign.name);
              s.entries.push({ name: msg.campaign.name });
            }
            s.finished = s.done.length === 8;
            if (kind === 'api') {
              s.stats.bad.push(msg.campaign.name + '：API failed');
              resolve({ ok: false, code: 'API_ERROR', error: 'API failed' }); return;
            }
            resolve({ ok: true, result: { runId: msg.opts.runId, result: {
              complete: !['stopped','fatal'].includes(kind), campaign: { id: msg.campaign.name }, ads: [{ name: 'A', ok: true }],
              stopped: kind === 'stopped', fatal: kind === 'fatal' ? 'NEEDS_PAYMENT' : undefined,
            } } });
          } }));
        },
      },
    },
  });
  ctx.window = ctx; ctx.FBImportPlan = { buildPlan: () => plan };
  // 这套夹具只有页签执行体；离屏探活明确回「未运行」，不是通道未知。
  ctx.FBKit = { sendBg: async msg => {
    if (msg.type === 'rebuildOwner') return { ok: true, result: { alive: false } };
    throw new Error('unexpected background message: ' + msg.type);
  } };
  vm.runInContext(source.replace(/  bind\(\);\s+loadIgnored\(\);\s+refresh\(\);/, `
    currentAct = '123'; importInfo = { headers: [], rows: [] }; importPlan = {};
    globalThis.start = startRebuild; bind();
  `), ctx);
  return { get, sent, tasks, storage, start: ctx.start, max: () => max };
}
async function drain(f) {
  let index = 0;
  while (f.get('rebuildBtn').disabled) {
    while (index < f.tasks.length) f.tasks[index++].finish();
    await tick();
  }
}

test('默认 3 worker，乱序完成立即补位，opts 与完成计数正确', async () => {
  const f = fixture(); const run = f.start();
  await until(() => f.tasks.length === 3);
  assert.equal(f.get('rbStop').disabled, false);
  assert.equal(f.sent.findIndex((m) => m.type === 'clearStop') < f.sent.findIndex((m) => m.type === 'rebuildCampaign'), true);
  assert.equal(f.tasks[0].msg.opts.adConc, 3);
  assert.equal(f.tasks[0].msg.opts.liveChildren, true);
  assert.equal(f.tasks[0].msg.opts.active, false);
  f.tasks[2].finish(); await until(() => f.tasks.length === 4);
  assert.match(f.get('rbStat').textContent, /系列 1\/8 · 广告 1\/8/);
  f.tasks[0].finish(); f.tasks[1].finish();
  let index = 3;
  while (f.get('rebuildBtn').disabled) {
    while (index < f.tasks.length) f.tasks[index++].finish();
    await tick();
  }
  await run;
  assert.equal(f.max(), 3); assert.equal(new Set(f.tasks.map((t) => t.msg.campaign.name)).size, 8);
  assert.equal(f.get('rbFill').style.width, '100%'); assert.equal(f.get('rbStop').disabled, true);
});

test('停止封住取任务入口，等待在途完成，保留存档与续建进度', async () => {
  const f = fixture(); const run = f.start(); await until(() => f.tasks.length === 3);
  f.get('rbStop').events.click();
  assert.equal(f.get('rbStat').textContent, '正在停止…（已建好的会保留，下次可续建）');
  assert.equal(f.get('rebuildBtn').disabled, true);
  f.tasks[0].finish(); f.tasks[1].finish('stopped'); f.tasks[2].finish(); await run;
  assert.equal(f.tasks.length, 3); assert.equal(f.sent.filter((m) => m.type === 'stopRebuild').length, 1);
  assert.equal(f.storage['m06.rebuild'].done.length, 2);
  assert.equal(f.get('rbStat').textContent, '已停止：系列 2/8 · 广告 2/8（可续建） · 失败未统计');
  assert.equal(f.get('rbStop').disabled, true);
});

test('支付 fatal 停掉整个池，已完成系列仍留存', async () => {
  const f = fixture(); const run = f.start(); await until(() => f.tasks.length === 3);
  f.tasks[0].finish('fatal'); await until(() => f.sent.some((m) => m.type === 'stopRebuild'));
  f.tasks[1].finish(); f.tasks[2].finish(); await run;
  assert.equal(f.tasks.length, 3); assert.equal(f.storage['m06.rebuild'].done.length, 2);
  assert.match(f.get('rbStat').textContent, /^已停止：/); assert.equal(f.get('rbStop').disabled, true);
});

test('续建跳过 done，但 publishPending 仍提交；关闭 liveChildren 透传', async () => {
  const f = fixture({ resume: ['C0', 'C1'], publishPending: ['C1'], live: false, conc: 1 });
  const run = f.start(); await until(() => f.tasks.length === 1);
  assert.equal(f.tasks[0].msg.campaign.name, 'C1'); assert.equal(f.tasks[0].msg.opts.liveChildren, false);
  assert.equal(f.get('copyList').children[0].children[0].children[1].textContent, '已完成，续建跳过');
  await drain(f); await run; assert.equal(f.tasks.length, 7); assert.equal(f.max(), 1);
});

for (const failure of ['transport', 'archive']) test(failure + ' 异常停止池并等在途收尾恢复按钮', async () => {
  const f = fixture(); const run = f.start(); await until(() => f.tasks.length === 3);
  f.tasks[0].finish(failure); await until(() => f.sent.some((m) => m.type === 'stopRebuild'));
  assert.equal(f.get('rebuildBtn').disabled, true);
  f.tasks[1].finish('stopped'); f.tasks[2].finish('stopped'); await run;
  assert.equal(f.tasks.length, 3); assert.equal(f.get('rbStop').disabled, true);
  assert.equal(f.get('rebuildBtn').disabled, false); assert.match(f.get('rbStat').textContent, /重建已停下/);
});

test('API_ERROR 保留失败并继续；4 worker 不越界', async () => {
  const f = fixture({ conc: 4 }); const run = f.start(); await until(() => f.tasks.length === 4);
  f.tasks[0].finish('api'); await until(() => f.tasks.length === 5);
  let index = 1;
  while (f.get('rebuildBtn').disabled) {
    while (index < f.tasks.length) f.tasks[index++].finish();
    await tick();
  }
  await run; assert.equal(f.tasks.length, 8); assert.equal(f.max(), 4);
  assert.equal(f.storage['m06.rebuild'].stats.bad.length, 1);
  assert.match(f.get('rbStat').textContent, /系列 7\/8/);
});

test('clearStop 失败不提交创建且恢复按钮', async () => {
  const f = fixture({ fault: 'clear' }); await f.start();
  assert.equal(f.tasks.length, 0); assert.equal(f.get('rbStop').disabled, true);
  assert.equal(f.get('rebuildBtn').disabled, false);
});

test('完成节点遗留owner时续建仍认领并释放该系列', async () => {
  const f = fixture({ resume: ['C0'], conc: 1 });
  f.storage['m06.rebuild'].entries[0].owner = { tabId: 9, token: 'stale-owner' };
  const run = f.start();
  await until(() => f.tasks.length === 1);
  assert.equal(f.tasks[0].msg.campaign.name, 'C0', 'owner尚未释放的系列必须先回到执行者确认');
  await drain(f); await run;
});
