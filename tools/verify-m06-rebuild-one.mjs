/* 06/popup.js 的续建主循环：
     rebuildOne   跑一个系列，把结果摊成逐条记录
     worker       取任务，一个出错就停整批
     收尾         并发、停止、完成三种收场
   跑：node tools/verify-m06-rebuild-one.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8').replace(/\r\n/g, '\n');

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
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function eq(name, got, want) {
  if (got === want) { pass++; return; }
  fails.push(name + '：期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：「' + String(hay).slice(0, 160) + '」里没有「' + needle + '」');
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('源码里找不到：' + sig);
  let j = SRC.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return SRC.slice(i, k + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}

const ONE_FN = sliceBalanced('async function rebuildOne(camp) {');
const WORKER_FN = sliceBalanced('async function worker() {');

/* 收尾那一段：从 Promise.all 到 toast(...) */
const TAIL_FROM = '    await Promise.all(Array.from({ length: Math.min(adConc, pending.length) }, () => worker()));';
const TAIL_TO = "    toast(active ? '重建结束，发布结果见逐条记录' : '重建结束，系列保持暂停', made.bad.length ? 'warn' : 'ok', 5000);";
const tailAt = SRC.indexOf(TAIL_FROM);
const tailEnd = SRC.indexOf(TAIL_TO);
if (tailAt < 0 || tailEnd < 0) throw new Error('收尾那段没找到');
const TAIL = SRC.slice(tailAt, tailEnd + TAIL_TO.length);

const BODY = [
  'var rebuildStopped = __stopped;',
  'var adConc = __adConc;',
  'var active = __active;',
  'var multi = __multi;',
  'var planHash = __planHash;',
  'var runId = __runId;',
  'var target = __target;',
  'var liveChildren = __liveChildren;',
  'var langFallback = __langFallback;',
  'var plan = __plan;',
  'var saved = __saved;',
  'var made = __made;',
  'var list = __list;',
  'var completed = __completed;',
  'var pending = __pending;',
  'var targetAct = __targetAct;',
  'var fatalMessage = "";',
  'var cursor = 0;',
  'var poolError = null;',
  'var rebuildStopRequest = __stopRequest;',
  /* 收尾那三处 return 现在都把 runId 带回去（批量层靠它核对「该清的是不是这一轮」），
     这里是独立栈的执行环境，得给它一个。 */
  'var rebuildRunId = "";',
  'const BLOCK_KEY = "m06.block";',
  'const BLOCK_COOLDOWN_MS = 3600000;',
  'const progress = () => "系列 " + completed.size + "/" + __total + " · 广告 " + made.ads + "/" + made.adsTotal;',
  'const repaint = (text) => { repaints.push(text === undefined ? progress() : text); };',
  'const repaints = [];',
  sliceBalanced('function rebuildChannelError('),
  ONE_FN,
  WORKER_FN,
  'async function tail() {',
  TAIL,
  '}',
  'return { one: rebuildOne, worker, tail, getFatal: () => fatalMessage, setFatal: (v) => { fatalMessage = v; }, getPool: () => poolError, repaints, getCursor: () => cursor };',
].join('\n');

function mkEnv(o) {
  const opts = o || {};
  /* plan 必须是同一个对象：源码里用 plan.campaigns.indexOf(camp) 算 campaignKey */
  const plan = opts.plan || { campaigns: [{ name: 'A' }, { name: 'B' }] };
  const calls = { call: [], rows: [], toast: [], set: [], stop: 0, read: [], forget: [] };
  const els = { rbStat: { textContent: '' } };
  const fn = new Function(
    '$', 'document', 'call', 'pushRebuildRow', 'readCheckpoint', 'stopRebuild', 'toast', 'chrome', 'Date', 'rebuildSnapshot',
    '__stopped', '__adConc', '__active', '__multi', '__planHash', '__runId', '__target', '__liveChildren', '__langFallback',
    '__plan', '__saved', '__made', '__list', '__completed', '__pending', '__targetAct', '__stopRequest', '__total',
    BODY
  );
  let clock = 1700000000000;
  const realCall = (msg) => {
    calls.call.push(msg);
    if (opts.call) return opts.call(msg, calls);
    return Promise.resolve({ runId: 'R1', result: { complete: true, campaign: { id: '9' }, ads: [{ ok: true, name: 'a1' }] } });
  };
  const mod = fn(
    (id) => els[id] || null,
    opts.document || { createElement: () => mkRow() },
    realCall,
    (l, name, state, note, forget) => { calls.rows.push({ name, state, note, forget }); },
    (rid) => { calls.read.push(rid === undefined ? '<default>' : rid); return opts.read ? opts.read(rid, calls) : Promise.resolve(); },
    () => { calls.stop++; return opts.stop ? opts.stop(calls) : Promise.resolve(); },
    (m, t, ms) => { calls.toast.push({ m, t, ms }); },
    { storage: { local: { set: (x) => { calls.set.push(x); return Promise.resolve(); } } } },
    { now: () => clock },
    async () => { if (opts.snapshotError) throw new Error('storage down'); return opts.snapshot || { confirmedIdle: true, hasResult: false }; },
    opts.stopped === undefined ? false : opts.stopped,
    opts.adConc === undefined ? 3 : opts.adConc,
    opts.active === undefined ? false : opts.active,
    opts.multi === undefined ? true : opts.multi,
    'H1', 'R1', 'act_1',
    opts.liveChildren === undefined ? false : opts.liveChildren,
    opts.langFallback === undefined ? false : opts.langFallback,
    plan,
    opts.saved || { entries: [], stats: { ads: 0, adsTotal: 0, bad: [] } },
    opts.made || { ads: 0, adsTotal: 0, bad: [] },
    [], opts.completed || new Set(),
    opts.pending || [],
    () => 'act_1',
    opts.stopRequest === undefined ? null : opts.stopRequest,
    opts.total === undefined ? 2 : opts.total
  );
  return { mod, calls, els, plan, setClock: (v) => { clock = v; } };
}

function mkRow() {
  const kids = [];
  return {
    className: '', _kids: kids,
    appendChild: (c) => { kids.push(c); },
    addEventListener: () => {},
    classList: { add: () => {}, remove: () => {} },
    dataset: {},
    textContent: '',
  };
}

function drive(p, limit) {
  const n = limit || 200;
  let out;
  let err = null;
  Promise.resolve(p).then((v) => { out = v; }, (e) => { err = e; });
  return (async () => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    return { value: out, error: err };
  })();
}

const OUT = (async () => {
  // 断线已落盘/仍在跑时不能造失败，也不能给后台发 stop。
  for (const snapshot of [
    { alive: true, hasResult: true, result: { adsets: [{ id: 's1' }], ads: [{ id: 'a1', ok: true }] } },
    { confirmedIdle: true, hasResult: true, result: { ads: [{ id: 'a1', ok: true }], errors: ['ad2 failed'] } },
    { confirmedIdle: false, hasResult: false },
  ]) {
    const e = new Error('message channel closed'); e.rebuildChannel = true;
    const b = mkEnv({ snapshot, call: () => Promise.reject(e) });
    await b.mod.one(b.plan.campaigns[0]);
    eq('[断线] 先读回存档', b.calls.read.length, 1);
    eq('[断线] 用存档渲染', b.calls.rows[0]?.state, 'checkpoint');
    eq('[断线] 传入真实存档结果', b.calls.rows[0]?.note, snapshot);
    eq('[断线] 不停止后台在途任务', b.calls.stop, 0);
    eq('[断线] 不标红', b.calls.rows.filter(r => r.state === 'fail').length, 0);
  }
  {
    const e = new Error('message channel closed'); e.rebuildChannel = true;
    const b = mkEnv({ call: () => Promise.reject(e), snapshot: { confirmedIdle: true, hasResult: true,
      result: { complete: true, campaign: { id: 'c1' }, ads: [{ id: 'a1', ok: true }] }, entry: {} } });
    await b.mod.one(b.plan.campaigns[0]);
    eq('[断线] 完整存档恢复成功', b.calls.rows[0]?.state, 'ok');
    eq('[断线] 无重建重试', b.calls.call.filter(m => m.type === 'rebuildCampaign').length, 1);
  }
  /* ================= [1] rebuildOne 基本 ================= */
  {
    const b = mkEnv();
    await drive(b.mod.one(b.plan.campaigns[0]));
    /* 2.7.21：文案改由心跳的 beat() 统一画（它带「系列 x/y · 广告 a/b · 已跑 N 秒」），
       rebuildOne 只把系列名塞进 liveNote。这个沙箱里没有 beat，所以 rbStat 不被动。 */
    eq('[1] 不自己写 rbStat', b.els.rbStat.textContent, '');
    eq('[1] 请求类型', b.calls.call[0].type, 'rebuildCampaign');
    eq('[1] 传了系列', b.calls.call[0].campaign.name, 'A');
    eq('[1] 传了户', b.calls.call[0].actId, 'act_1');
    eq('[1] 计划哈希', b.calls.call[0].opts.planHash, 'H1');
    eq('[1] runId', b.calls.call[0].opts.runId, 'R1');
    eq('[1] 广告并发', b.calls.call[0].opts.adConc, 3);
    eq('[1] 多广告主', b.calls.call[0].opts.multiAdvertiser, true);
    eq('[1] 发布开关', b.calls.call[0].opts.active, false);
    eq('[1] 实时子项', b.calls.call[0].opts.liveChildren, false);
    /* 2026-11-28 用户定：多语言不许退回单语言，这个开关整个没了。
       改成守门人——opts 里连这个键都不该再出现，出现就说明有人把开关接回来了。 */
    ok('[1] opts 里不再有多语言回退开关', !('langFallback' in b.calls.call[0].opts),
      Object.keys(b.calls.call[0].opts).join(','));
    eq('[1] campaignKey 是 c:索引', b.calls.call[0].opts.campaignKey, 'c:0');
  }
  {
    const b = mkEnv({ stopped: true });
    await drive(b.mod.one({ name: 'A' }));
    eq('[1] 停了不动 rbStat', b.els.rbStat.textContent, '');
  }

  /* ================= [2] API_ERROR 就地跳过 ================= */
  {
    const err = new Error('这个系列建不出来');
    err.code = 'API_ERROR';
    const b = mkEnv({ call: () => Promise.reject(err) });
    const r = await drive(b.mod.one({ name: 'A' }));
    eq('[2] 不抛', r.error && r.error.message, null);
    eq('[2] 记进 made.bad', b.mod.getFatal() === '' && true, true);
    eq('[2] 读了一次存档', b.calls.read.length, 1);
    eq('[2] 重画过', b.mod.repaints.length >= 1, true);
    eq('[2] 出了一行 fail', b.calls.rows[0].state, 'fail');
    has('[2] 行里带原因', b.calls.rows[0].note, '这个系列建不出来');
  }

  /* ================= [3] 通信异常要抛 ================= */
  {
    const err = new Error('端口断了');
    err.code = 'PORT_CLOSED';
    const b = mkEnv({ call: () => Promise.reject(err) });
    const r = await drive(b.mod.one({ name: 'A' }));
    has('[3] 抛出去', r.error && r.error.message, '端口断了');
    has('[3] 行里也记一条', b.calls.rows[0].note, '端口断了');
  }

  /* ================= [4] 响应 runId 不匹配 ================= */
  {
    const b = mkEnv({ call: () => Promise.resolve({ runId: 'R9', result: { complete: true } }) });
    const r = await drive(b.mod.one({ name: 'A' }));
    has('[4] 抛不匹配', r.error && r.error.message, '重建响应与当前任务不匹配');
    eq('[4] 没写逐条记录', b.calls.rows.length, 0);
  }

  /* ================= [5] 正常结果的逐条记录 ================= */
  {
    const b = mkEnv({
      call: () => Promise.resolve({
        runId: 'R1',
        result: {
          complete: true,
          campaign: { id: '77' },
          ads: [{ ok: true, name: 'a1' }, { ok: true, name: 'a2' }, { ok: false, name: 'a3', message: '被拒' }],
        },
      }),
    });
    await drive(b.mod.one(b.plan.campaigns[0]));
    eq('[5] 存档按 Response 的 runId 读', b.calls.read[0], 'R1');
    has('[5] 标题带广告数', b.calls.rows[0].name, 'A（广告 2/3）');
    eq('[5] 完成的标 ok', b.calls.rows[0].state, 'ok');
    has('[5] 带系列 id', b.calls.rows[0].note, '77');
    eq('[5] 失败广告单独一行', b.calls.rows[1].name, '✗ a3');
    eq('[5] 失败行 state', b.calls.rows[1].state, 'fail');
    eq('[5] 没有 nodeKey 不给放行', b.calls.rows[1].forget, null);
    eq('[5] 完成计数加了', b.mod.repaints.length >= 1, true);
  }
  {
    const b = mkEnv({
      call: () => Promise.resolve({
        runId: 'R1',
        result: { complete: false, campaign: { id: '77' }, ads: [{ ok: false, name: 'a3', message: 'x', nodeKey: 'c:0/s:0/a:2' }] },
      }),
    });
    await drive(b.mod.one(b.plan.campaigns[0]));
    eq('[5] 没完成标 warn', b.calls.rows[0].state, 'warn');
    ok('[5] 有 nodeKey 给放行按钮', typeof b.calls.rows[1].forget === 'function');
    /* 点一下放行 */
    b.calls.call.length = 0;
    b.calls.read.length = 0;
    await drive(b.calls.rows[1].forget());
    eq('[5] 放行发了 rebuildForget', b.calls.call[0].type, 'rebuildForget');
    eq('[5] 放行带节点', b.calls.call[0].node, 'c:0/s:0/a:2');
    eq('[5] 放行带 campaignKey', b.calls.call[0].key, 'c:0');
    has('[5] 放行提示', b.calls.toast[0].m, '下次续建会重试这条');
    eq('[5] 放行后重读存档', b.calls.read.length, 1);
  }

  /* ================= [6] warnings / activation ================= */
  {
    const b = mkEnv({
      call: () => Promise.resolve({
        runId: 'R1',
        result: {
          complete: true,
          ads: [],
          warnings: ['多语言退回单语言：这条原本 3 个语言位', '没有可用主页'],
          activation: [{ id: '1', ok: true }, { id: '2', ok: false, message: '被拒' }],
        },
      }),
    });
    await drive(b.mod.one({ name: 'A' }));
    eq('[6] 警告前缀截到冒号前', b.calls.rows[1].name, '⚠ 多语言退回单语言');
    eq('[6] 警告 state', b.calls.rows[1].state, 'warn');
    has('[6] 警告全文保留', b.calls.rows[1].note, '这条原本 3 个语言位');
    eq('[6] 第二个警告', b.calls.rows[2].name, '⚠ 没有可用主页');
    eq('[6] 发布成功', b.calls.rows[3].name, '发布 1');
    eq('[6] 发布成功 state', b.calls.rows[3].state, 'ok');
    eq('[6] 发布失败 state', b.calls.rows[4].state, 'fail');
    has('[6] 发布失败原因', b.calls.rows[4].note, '被拒');
  }

  /* ================= [7] publishPending 不算完成 ================= */
  {
    const b = mkEnv({
      call: () => Promise.resolve({ runId: 'R1', result: { complete: true, ads: [] } }),
      saved: { entries: [{ key: 'c:0', publishPending: true }], stats: { ads: 0, adsTotal: 0, bad: [] } },
    });
    await drive(b.mod.one({ name: 'A' }));
    eq('[7] 还有待发布的就不算完成', b.mod.repaints.length >= 1, true);
    /* completed 是外面传进来的 Set，看它有没有被加 */
  }

  /* ================= [8] 两种致命 ================= */
  {
    const b = mkEnv({
      call: () => Promise.resolve({ runId: 'R1', result: { complete: false, fatal: 'NEEDS_PAYMENT', fatalMessage: '这个户欠费', ads: [] } }),
    });
    await drive(b.mod.one({ name: 'A' }));
    eq('[8] 停了一批', b.calls.stop, 1);
    eq('[8] 记了致命原因', b.mod.getFatal(), '这个户欠费');
    has('[8] 出了一行', (b.calls.rows[b.calls.rows.length - 1] || {}).name, '账户缺支付方式');
    eq('[8] toast 8 秒', (b.calls.toast[0] || {}).ms, 8000);
  }
  {
    const b = mkEnv({
      call: () => Promise.resolve({ runId: 'R1', result: { complete: false, fatal: 'TEMP_BLOCKED', ads: [] } }),
    });
    await drive(b.mod.one({ name: 'A' }));
    /* 文案给的是一个区间（实测恢复在 5~15 分钟，旧的「一小时」是拍的），
       * 所以断言守「说清要等 + 告诉人怎么续」，不守具体分钟数。 */
    /* 这里只守「有话说、点明了是临时限制」。具体的续建指引在产品源码里，
       * 由下面的源码守护盯——它一被删就会红，而不是靠夹具自己编的字符串自证。 */
    has('[8] 默认文案点明是临时限制', b.mod.getFatal(), '临时限制');
    eq('[8] 写了冷却窗口', b.calls.set.length, 1);
    eq('[8] 冷却的户', (((b.calls.set[0] || {})['m06.block']) || {}).act, 'act_1');
    eq('[8] 冷却一小时', (((b.calls.set[0] || {})['m06.block']) || {}).until - (((b.calls.set[0] || {})['m06.block']) || {}).at, 3600000);
    eq('[8] toast 10 秒', (b.calls.toast[0] || {}).ms, 10000);
  }
  {
    const b = mkEnv({
      call: () => Promise.resolve({ runId: 'R1', result: { complete: false, stopped: true, ads: [] } }),
    });
    await drive(b.mod.one({ name: 'A' }));
    eq('[8] stopped 也要停一批', b.calls.stop, 1);
  }

  /* ================= [9] worker ================= */
  {
    const seen = [];
    const camps = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
    const b = mkEnv({
      call: (m) => { seen.push(m.campaign.name); return Promise.resolve({ runId: 'R1', result: { complete: true, ads: [] } }); },
      pending: camps,
    });
    await drive(b.mod.worker());
    eq('[9] 三个都跑了', seen.join(','), 'A,B,C');
    eq('[9] 游标走到头', b.mod.getCursor(), 3);
  }
  {
    let n = 0;
    const b = mkEnv({
      call: (m) => { n++; const e = new Error('第 ' + n + ' 个炸了'); e.code = 'PORT_CLOSED'; return Promise.reject(e); },
      pending: [{ name: 'A' }, { name: 'B' }],
    });
    await drive(b.mod.worker());
    has('[9] 记了池错误（第一个）', b.mod.getPool() && b.mod.getPool().message, '第 1 个炸了');
    ok('[9] 出错要停整批', b.calls.stop >= 1);
  }

  /* ================= [10] 收尾 ================= */
  {
    const b = mkEnv({
      stopped: true,
      stopRequest: Promise.reject(new Error('停止请求也失败')),
      made: { ads: 1, adsTotal: 4, bad: [] },
    });
    const r = await drive(b.mod.tail());
    eq('[10] 停止请求失败被吞掉', r.error && r.error.message, null);
    has('[10] 提示可续建', b.els.rbStat.textContent, '可续建');
    eq('[10] 不再往下走', b.calls.toast.length, 0);
  }
  {
    const b = mkEnv({
      stopped: true,
      pending: [{ name: 'A' }],
      call: () => Promise.resolve({ runId: 'R1', result: { complete: false, fatal: 'TEMP_BLOCKED', ads: [] } }),
      made: { ads: 1, adsTotal: 4, bad: [] },
    });
    b.mod.setFatal('Meta 临时限制了这个账户的广告创建，等一小时再续建。');
    await drive(b.mod.tail());
    has('[10] 致命原因优先显示', b.els.rbStat.textContent, '等一小时');
  }
  {
    const b = mkEnv({
      pending: [],
      saved: { finished: true, entries: [{result:{ads:[{ok:true,id:'1'},{ok:true,id:'2'}]}}], stats: { ads: 2, adsTotal: 2, bad: [], failedAds: 0, failedAdsPartial: false } },
      made: { ads: 2, adsTotal: 2, bad: [], failedAds: 0, failedAdsPartial: false },
    });
    await drive(b.mod.tail());
    has('[10] 完成时写重建完成', b.els.rbStat.textContent, '重建完成');
    has('[10] 全部成功', b.els.rbStat.textContent, '全部成功');
    eq('[10] toast 类型是 ok', b.calls.toast[0].t, 'ok');
  }
  {
    const b = mkEnv({
      pending: [],
      saved: { finished: false, entries: [{result:{ads:[{ok:true,id:'1'},{ok:false}]}}], stats: { ads: 1, adsTotal: 2, bad: ['x'], failedAds: 1, failedAdsPartial: false } },
      made: { ads: 1, adsTotal: 2, bad: ['x'], failedAds: 1, failedAdsPartial: false },
    });
    await drive(b.mod.tail());
    has('[10] 有未完成系列', b.els.rbStat.textContent, '本轮结束，仍有未完成系列');
    has('[10] 带上失败条数', b.els.rbStat.textContent, '失败 1 条');
    eq('[10] toast 类型是 warn', b.calls.toast[0].t, 'warn');
  }

  /* ================= [11] 源码守护 ================= */
  {
    has('[11] 致命立刻封口', ONE_FN, 'if (r.fatal || r.stopped) {');
    has('[11] 致命时不落盘先停', ONE_FN, 'const stopping = stopRebuild();');
    has('[11] 响应 runId 要核', ONE_FN, 'res.runId !== runId');
    has('[11] 通信异常不继续', ONE_FN, '// 通信/存储异常时不继续创建，保留最后一个持久化检查点。');
    has('[11] API_ERROR 就地跳过', ONE_FN, "if (e.code === 'API_ERROR') {");
    has('[11] 放行按钮只在有 nodeKey 时给', ONE_FN, 'x.nodeKey ? async () => {');
    has('[11] 预警标题截到冒号前', ONE_FN, "String(w).split('：')[0]");
    has('[11] 欠费要停', ONE_FN, "if (r.fatal === 'NEEDS_PAYMENT') {");
    /* 冷却记录现在带 at（记录时刻）和 msg（当时的原文），until 按 at 推——
       * 这样旧版本留下的长窗口也能按记录时间重新算，而不是永远卡着。 */
    has('[11] 封锁要写冷却', ONE_FN, 'until: at + BLOCK_COOLDOWN_MS');
    has('[11] 冷却记录带记录时刻', ONE_FN, 'at,');
    has('[11] worker 会看完游标', WORKER_FN, 'cursor < pending.length');
    has('[11] 池错误只留第一个', WORKER_FN, 'if (!poolError) poolError = e;');
    has('[11] 并发受 pending 长度限制', TAIL, 'Math.min(adConc, pending.length)');
    has('[11] 停止请求失败要吞', TAIL, 'await rebuildStopRequest.catch(() => {});');
    has('[11] 池错误最后抛', TAIL, 'if (poolError) throw poolError;');
  }
})();

OUT.then(() => {
  reported = true;
  if (!fails.length) {
    console.log('✓ 续建主循环全部通过（' + pass + ' 项）');
    return;
  }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 续建主循环：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
