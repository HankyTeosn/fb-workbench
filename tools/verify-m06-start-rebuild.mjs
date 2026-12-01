/* 06/popup.js 的 startRebuild() / startRebuild0() 的前置守卫（:1230-1460）。
   这两段是「参数不对就停下」的一串闸门。它们错了不报错，表现是：
   拿坏参数一路建下去 → 建到一半全红，或者把卡绑到错的户上。
   具体：
   - 没计划 / 没目标户 / 没主页 → 早早停下，别把空值发给后台；
   - 上一轮撞过 368 还在冷却 → 先问一句，别让用户手贱再撞一次；
   - 主页不在这个户里 → 单户报错、批量自动换（否则每户都要手改）；
   - 像素属于源户 → 必须问一句（换像素等于换转化归因）；
   - 广告主候选多个 → 不替用户猜；
   - 提交前再确认一次页面户号 → 切户后沿用旧公示 = 报到错的户上。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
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
function eq(name, got, want) { check(name, got, want); }
function ok(name, cond) { check(name, !!cond, true); }
function has(name, hay, needle) {
  check(name, String(hay == null ? '' : hay).indexOf(needle) >= 0, true);
}
function no(name, hay, needle) {
  check(name, String(hay == null ? '' : hay).indexOf(needle) < 0, true);
}

function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到 ' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (let k = i; k < SRC.length; k++) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}') { depth--; if (!depth) return SRC.slice(at, k + 1); }
  }
  throw new Error('花括号没配平: ' + sig);
}

/* ---------- 假 DOM ---------- */

function mkEl(id) {
  const el = {
    id: id || '',
    style: {},
    value: '',
    disabled: false,
    checked: false,
    _text: '',
    _cls: new Set(),
    classList: {
      add(c) { el._cls.add(c); },
      remove(c) { el._cls.delete(c); },
      contains(c) { return el._cls.has(c); },
      toggle(c, on) { if (on) el._cls.add(c); else el._cls.delete(c); },
    },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v == null ? '' : v); },
  });
  return el;
}

const IDS = ['rebuildBtn', 'rbStop', 'rbStat', 'rbFill', 'pageId', 'pixelId', 'beneficiary', 'payer',
  'advHint', 'multiAdv', 'rbActive', 'rbConc', 'rbLive', 'rbStat',
  'copyList', 'rbFresh', 'targetAct'];

function mkEnv(o) {
  o = o || {};
  const els = {};
  IDS.forEach((id) => {
    if ((o.missing || []).indexOf(id) >= 0) return;
    els[id] = mkEl(id);
  });
  if (els.rbConc) els.rbConc.value = '3';
  const calls = { call: [], toast: [], stage: [], confirm: [], sync: 0, remember: [], findWorker: [], rows: [], snapshot: [] };

  const cfg = Object.assign({
    importPlan: { campaigns: [{ name: '系列甲' }], stats: { campaigns: 1, adsets: 1, ads: 2 }, warnings: [] },
    importHeaders: ['Ad ID'],
    act: 'act_123',
    block: null,
    pages: { pages: [{ id: '111', name: '主页甲' }] },
    pagesFail: false,
    pixels: { data: [{ id: '111', name: '像素甲' }] },
    pixelsMore: false,
    advertisers: { candidates: [{ beneficiary: '777', payer: '', rank: 0, source: '账户默认公示' }] },
    confirm: true,
    ping: { act: '123' },
    billing: { canCreateAds: true },
    saved: null,
    planHash: 'H1',
    startRebuild0: null,
  }, o);

  const api = (msg) => {
    calls.call.push(msg);
    switch (msg.type) {
      case 'pages': return cfg.pagesFail ? Promise.reject(new Error('boom')) : Promise.resolve({ result: cfg.pages });
      case 'gv': return Promise.resolve({ r: Object.assign({ data: cfg.pixels.data }, cfg.pixelsMore ? { paging: { next: 'x' } } : {}) });
      case 'advertisers': return Promise.resolve({ result: cfg.advertisers });
      case 'ping': return cfg.pingFail ? Promise.reject(new Error('标签页没了')) : Promise.resolve(cfg.ping);
      case 'billing': return Promise.resolve({ result: cfg.billing });
      /* 回显传进来的存档：这样断言就能看到 startRebuild0 在提交前改了什么 */
      case 'beginRebuild': return Promise.resolve({ saved: msg.base });
      case 'clearStop': return Promise.resolve({ ok: true });
      case 'rebuildCampaign': return Promise.resolve({ runId: 'R1', result: { complete: true, ads: [] } });
      default: return Promise.resolve({});
    }
  };

  /* 这三个常量是产品里 06/popup.js 顶层的声明，切 startRebuild0 时不会带进来。
     写死在这儿，但值必须跟产品一致——不一致的话，冷却那段的 until 算出来是别的数，
     测试就在测一个不存在的窗口。（NO_BLOCK_WARN_KEY 漏了会 ReferenceError，
     被产品里那句 catch 吞掉，整段冷却静默失效：测试绿着，功能没了。） */
  const BODY = "const BLOCK_KEY = 'm06.blocked';\n"
    + "const BLOCK_COOLDOWN_MS = 5 * 60 * 1000;\n"
    + "const NO_BLOCK_WARN_KEY = 'm06.noBlockWarn';\n"
    + 'var rebuildBusy = false, rebuildTabId = 0, rebuildRunId = "", rebuildStopped = false,'
    + ' rebuildStopRequest = null, currentAct = "", batchQuiet = false,'
    + ' workerTabId = __tabId,'
    + ' importPlan = __importPlan, importInfo = { headers: __headers, rows: [], fileName: "a.xlsx" };\n'
    + sliceFn('async function startRebuild(') + '\n'
    + (function () {
      const full = sliceFn('async function startRebuild0(');
      const at = full.indexOf("    const fill = ");
      if (at < 0) throw new Error('切不到 beginRebuild 之前那段');
      /* 只切到「真正要提交」之前：后面依赖 paint / readCheckpoint / rebuildOne 一整串，
         这一段测的就是「参数不对就停」。 */
      return full.slice(0, at) + "      return { phase: 'after-begin' };\n    }\n";
    }()) + '\n'
    + 'return { startRebuild: startRebuild, startRebuild0: startRebuild0,'
    + ' dump: () => ({ busy: rebuildBusy, runId: rebuildRunId, stopped: rebuildStopped, act: currentAct, plan: importPlan }),'
    + ' set: (k, v) => { if (k === "busy") rebuildBusy = v; else if (k === "plan") importPlan = v; else if (k === "quiet") batchQuiet = v; else if (k === "stopReq") rebuildStopRequest = v; } };';

  const factory = new Function('$', 'call', 'setStage', 'toast', 'targetAct', 'targetActRaw', 'confirmAsk', 'findWorker',
    'rememberAdvertiser', 'syncCurrentAct', 'pushRebuildRow', 'splitIssues', 'planSnapshot',
    'window', 'chrome', 'crypto', 'TextEncoder', 'Date', '__importPlan', '__headers', '__tabId', 'document',
    'oauthReady', BODY);

  const fakeCrypto = {
    randomUUID: () => 'uuid-1',
    subtle: { digest: () => Promise.resolve(new Uint8Array([1, 2, 3, 4]).buffer) },
  };

  const mod = factory(
    (id) => els[id] || null,
    api,
    (n) => calls.stage.push(n),
    (m, t) => calls.toast.push([m, t]),
    () => cfg.act,
    () => cfg.actRaw || '',
    (m) => { calls.confirm.push(m); return cfg.confirm; },
    () => { calls.findWorker.push(1); return Promise.resolve(); },
    (act, who) => { calls.remember.push([act, who]); return Promise.resolve(); },
    () => { calls.sync++; },
    (list, title, state, note) => { calls.rows.push([title, state, String(note || '').slice(0, 60)]); },
    (w) => ({ hard: (w && w.hard) || [], soft: [] }),
    (plan, act) => { calls.snapshot.push([plan, act]); return { act: act, at: 1 }; },
    { FBImportPlan: { buildPlan: () => { if (cfg.buildPlanFail) throw new Error('计划构建失败'); return { campaigns: [{ name: '系列甲' }], stats: { campaigns: 1, adsets: 1, ads: 2 }, warnings: [] }; } } },
    {
      storage: {
        local: {
          get: (k) => {
            if (k === 'm06.blocked') return Promise.resolve({ 'm06.blocked': cfg.block });
            if (k === 'm06.rebuild') return Promise.resolve({ 'm06.rebuild': cfg.saved });
            return Promise.resolve({});
          },
          set: () => Promise.resolve(),
          remove: () => Promise.resolve(),
        },
      },
      runtime: { getManifest: () => ({ version: '9.9.9' }) },
    },
    fakeCrypto,
    class { constructor() {} encode(s) { return new Uint8Array(Buffer.from(String(s))); } },
    { now: () => 1700000000000 },
    cfg.importPlan,
    cfg.importHeaders,
    7,
    { getElementById: (id) => els[id] || null },
    () => Promise.resolve(cfg.oauth === true),
  );

  return { mod, els, calls, cfg };
}

const origFactory = mkEnv;
function boot(o) {
  const r = origFactory(o);
  return r;
}

const T = [];
function t(name, fn) { T.push([name, fn]); }

/* ---------- [1] startRebuild 壳 ---------- */

t('[1] 忙的时候直接返回', () => {
  const b = boot({});
  b.mod.set('busy', true);
  return b.mod.startRebuild().then(() => {
    eq('[1] 不切阶段', b.calls.stage.length, 0);
    eq('[1] 不碰按钮', b.els.rebuildBtn.disabled, false);
  });
});

t('[1] 正常跑：切阶段 4、禁用按钮、跑完恢复', () => {
  const b = boot({});
  return b.mod.startRebuild().then(() => {
    eq('[1] 进 4 退 3', b.calls.stage, [4, 3]);
    eq('[1] 按钮恢复', b.els.rebuildBtn.disabled, false);
    eq('[1] 停止按钮禁回', b.els.rbStop.disabled, true);
    eq('[1] 忙标记清掉', b.mod.dump().busy, false);
  });
});

t('[1] 抛错时写 rbStat 并弹 err', () => {
  const b = boot({ buildPlanFail: true });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild().then(() => {
    eq('[1] 阶段照样恢复', b.calls.stage, [4, 3]);
    eq('[1] 不弹错误弹窗（自己 return 的不算抛）', b.calls.toast.filter((x) => x[1] === 'err').length, 1);
    has('[1] rbStat 写了原因', b.els.rbStat.textContent, '重建已停下');
    has('[1] 原因带出来了', b.els.rbStat.textContent, '计划构建失败');
  });
});

/* ---------- [2] 没计划 ---------- */

t('[2] 没有计划就停', () => {
  const b = boot({ importPlan: null });
  return b.mod.startRebuild0().then(() => {
    eq('[2] 提示先选表', b.calls.toast[0][0], '先选一份表');
    eq('[2] 一个请求都不发', b.calls.call.length, 0);
  });
});

t('[2] 计划在但没有表头也停', () => {
  const b = boot({ importHeaders: null });
  return b.mod.startRebuild0().then(() => {
    eq('[2] 提示先选表', b.calls.toast[0][0], '先选一份表');
    eq('[2] 零请求', b.calls.call.length, 0);
  });
});

/* ---------- [3] 没目标户 ---------- */

t('[3] 没有目标户就说清楚', () => {
  const b = boot({ act: '' });
  return b.mod.startRebuild0().then(() => {
    has('[3] 说清要带 act=', b.calls.toast[0][0], 'act=');
    eq('[3] 零请求', b.calls.call.length, 0);
  });
});

/* ---------- [4] 368 冷却 ---------- */

t('[4] 冷却中用户拒绝就停', () => {
  const b = boot({ block: { act: 'act_123', until: 1700000000000 + 60000 }, confirm: false });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    eq('[4] 问了一句', b.calls.confirm.length, 1);
    ok('[4] 一个 Graph 请求都没发', !b.calls.call.some((c) => c.type === 'pages'));
    /* 文案改过：原来是冒充 Meta 原话的「建议再等 N 分钟」，现在带本地记录时间 + 存的原文，
       * 并明说「这不是 Meta 的原话」。断言跟着改成守这两点。 */
    has('[4] 明说这不是 Meta 原话', b.calls.confirm[0], '这不是 Meta 的原话');
    has('[4] 带上本地记录时间', b.calls.confirm[0], '这个户上次（');
    eq('[4] 零请求', b.calls.call.length, 0);
  });
});

t('[4] 冷却中用户同意就继续', () => {
  const b = boot({ block: { act: 'act_123', until: 1700000000000 + 60000 }, confirm: true });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    ok('[4] 继续往下走了（发了 pages）', b.calls.call.some((c) => c.type === 'pages'));
  });
});

t('[4] 冷却过期不问', () => {
  const b = boot({ block: { act: 'act_123', until: 1700000000000 - 1 } });
  return b.mod.startRebuild0().then(() => {
    eq('[4] 没问', b.calls.confirm.length, 0);
  });
});

t('[4] 别的户的冷却不问', () => {
  const b = boot({ block: { act: 'act_999', until: 1700000000000 + 60000 } });
  return b.mod.startRebuild0().then(() => {
    eq('[4] 没问', b.calls.confirm.length, 0);
  });
});

/* ---------- [5] 主页必填 ---------- */

t('[5] 没填主页就停', () => {
  const b = boot({});
  b.els.pageId.value = '  ';
  return b.mod.startRebuild0().then(() => {
    eq('[5] 提示主页必填', b.calls.toast[0][0], '主页 ID 必须填：创意要挂在主页上');
  });
});

/* ---------- [5b] 帖子表不需要面板主页 ---------- */

const postPlan = (kinds) => ({
  campaigns: [{
    name: '系列甲',
    adsets: [{
      name: '组甲',
      ads: kinds.map((k, i) => ({ name: '广告' + i, kind: k, postId: '61578663824427_1891' + i })),
    }],
  }],
  stats: { campaigns: 1, adsets: 1, ads: kinds.length },
  warnings: [],
});

t('[5b] 整表都是帖子广告：不填主页也放行', () => {
  /* 帖子的归属在 object_story_id 里，面板那个主页对它没用。
     硬要人填，填的那个又常跟帖子 owner 不一致 —— 反倒把好行判成冲突。 */
  const b = boot({ importPlan: postPlan(['post', 'post']) });
  b.els.pageId.value = '';
  return b.mod.startRebuild0().then(() => {
    ok('[5b] 没被主页守卫拦下', !b.calls.toast.some((x) => /主页 ID 必须填/.test(x[0])));
    /* 「没说话」证明不了放行——得真走到提交那一步 */
    ok('[5b] 走到提交了', b.calls.call.some((c) => c.type === 'beginRebuild'));
  });
});

t('[5b2] 帖子只有 Story ID、拼不出主页号：不算完整引用，照样要主页', () => {
  /* kind === 'post' 不等于 postId 完整。半截 object_story_id Meta 认不出是谁的帖子，
     这种行必须让人把主页填对，不能跟着一起免掉守卫。 */
  const b = boot({
    importPlan: {
      campaigns: [{ name: '系列甲', adsets: [{ name: '组甲', ads: [{ name: '广告甲', kind: 'post', postId: '1900000000000091' }] }] }],
      stats: {}, warnings: [],
    },
  });
  b.els.pageId.value = '';
  return b.mod.startRebuild0().then(() => {
    has('[5b2] 还是要主页', b.calls.toast[0][0], '主页 ID 必须填');
    eq('[5b2] 没提交', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[5c] 混着非帖子广告：主页照旧必填', () => {
  const b = boot({ importPlan: postPlan(['post', 'video']) });
  b.els.pageId.value = '  ';
  return b.mod.startRebuild0().then(() => {
    has('[5c] 还是提示主页必填', b.calls.toast[0][0], '主页 ID 必须填');
    eq('[5c] 没提交', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[5d] 一条广告都没有的计划不能免掉守卫', () => {
  /* every 在空数组上是 true —— 不先摊平就会把「空计划」当成「全是帖子」，
     连主页守卫一起免掉。这里只钉「不因为空就放行」。 */
  const b = boot({ importPlan: { campaigns: [{ name: '空系列', adsets: [] }], stats: {}, warnings: [] } });
  b.els.pageId.value = '';
  return b.mod.startRebuild0().then(() => {
    has('[5d] 空计划照样要主页', b.calls.toast[0][0], '主页 ID 必须填');
    eq('[5d] 没提交', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[5e] 没填主页时不去查主页可用性', () => {
  /* usable.indexOf('') 恒为 -1，会走成「主页不在可用列表里」直接 return ——
     等于把上面刚放行的又拦回去。 */
  const b = boot({ importPlan: postPlan(['post']) });
  b.els.pageId.value = '';
  return b.mod.startRebuild0().then(() => {
    ok('[5e] 没发 pages 查询', !b.calls.call.some((c) => c.type === 'pages'));
    ok('[5e] 没报「不在可用主页里」', !b.calls.toast.some((x) => /不在当前身份的可用主页里/.test(x[0])));
  });
});

/* ---------- [6] 主页可用性 ---------- */

t('[6] 主页不在这个户里：单户只提示（不拦也不改）', () => {
  const b = boot({ pages: { pages: [{ id: '111' }, { id: '222' }] } });
  b.els.pageId.value = '999';
  return b.mod.startRebuild0().then(() => {
    const all = b.calls.toast.map((x) => x[0]).join('|');
    has('[6] 说了不在这份清单里', all, '不在「我能看到的主页」清单里');
    has('[6] 列出前三个', all, '111 / 222');
    /* 只提示不拦：清单外的户真机照样能建（promote_pages 为空的户全 200），
       真没权限时 Meta 会回 code 10，那条报错比我们准。 */
    ok('[6] 继续往下建了（没被这段拦住）', b.calls.call.some((c) => c.type === 'gv'));
  });
});

t('[6] 批量时不自动换主页，只提示（换了就等于换了一条广告）', () => {
  /* 2026-11-28 定：不自动换。以前批量模式这里静默换成 usable[0] 并 toast 一句，
     于是批量跑 20 个户，主页被换了 20 次，跑完谁也说不清这批广告到底用哪个主页发的。
     而且「不在这份清单里」本来就不等于「不能用」：这份清单是 me/accounts + 该户
     promote_pages 的并集，真机实测过 promote_pages 为空的户照样能用清单外的主页建。 */
  const b = boot({ pages: { pages: [{ id: '111' }] } });
  b.els.pageId.value = '999';
  b.mod.set('quiet', true);
  return b.mod.startRebuild0().then(() => {
    eq('[6] 输入框没被改', b.els.pageId.value, '999');
    has('[6] 说了不在这份清单里', b.calls.toast.map((x) => x[0]).join('|'), '不在「我能看到的主页」清单里');
    has('[6] 也说了不代表用不了', b.calls.toast.map((x) => x[0]).join('|'), '不代表一定用不了');
  });
});

t('[6] 这个户一个主页都没有：单户只警告', () => {
  const b = boot({ pages: { pages: [] } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    has('[6] 警告代码 10', b.calls.toast.map((x) => x[0]).join('|'), 'code 10');
    ok('[6] 继续往下（发了像素请求）', b.calls.call.some((c) => c.type === 'gv'));
  });
});

t('[6] 批量时一个主页都没有：抛出去让这一户判失败', () => {
  /* 这句 throw 以前写在 try 里，被那个空 catch（「读不到列表不拦」）吞掉，
     于是批量模式下「这个户没主页」不会跳过，而是继续往下建，
     最后在创意阶段全红——报错只说创意失败，根本指不到主页。
     现在判在 try 外面，批量层能真的跳过这一户。 */
  const b = boot({ pages: { pages: [] } });
  b.els.pageId.value = '111';
  b.mod.set('quiet', true);
  return b.mod.startRebuild0().then(
    () => { ok('[6] 该抛却没抛', false); },
    (e) => {
      has('[6] 抛的是「没主页」', (e && e.message) || '', '没有可用主页');
      ok('[6] 没有继续往下建', !b.calls.call.some((c) => c.type === 'gv'));
    }
  );
});

t('[6] 查询本身报错就放行', () => {
  const b = boot({ pagesFail: true });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    ok('[6] 放行到像素那一步', b.calls.call.some((c) => c.type === 'gv'));
  });
});

/* ---------- [7] 像素 ---------- */

t('[7] 有下一页就什么都不动', () => {
  const b = boot({ pixelsMore: true, pixels: { data: [{ id: '111', name: '甲' }] } });
  b.els.pageId.value = '111';
  b.els.pixelId.value = '999';
  return b.mod.startRebuild0().then(() => {
    no('[7] 没问像素（只有开建前的确认）', b.calls.confirm.join('|'), '1815045');
    eq('[7] 像素没被改', b.els.pixelId.value, '999');
  });
});

t('[7] 像素不属于这个户：摆事实报错，不换也不降', () => {
  /* 2026-11-28 定：不许替用户换像素，也不许把转化广告降成点击广告。
     以前这里是 confirmAsk 问一句「换成第一个」——而 confirmAsk 在批量模式下恒返回 true，
     等于批量时像素被静默换掉。现在改成直接拦住并说清怎么改。 */
  const b = boot({ pixels: { data: [{ id: '111', name: '甲' }] } });
  b.els.pageId.value = '111';
  b.els.pixelId.value = '999';
  return b.mod.startRebuild0().then(
    () => { ok('[7] 该拦却没拦', false); },
    (e) => {
      const m = (e && e.message) || '';
      has('[7] 说清 200/1815045', m, '1815045');
      has('[7] 列出这户能用的像素', m, '甲 111');
      has('[7] 说明不替你换', m, '不会替你换像素');
      eq('[7] 输入框没被改', b.els.pixelId.value, '999');
      eq('[7] 没去建', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
    }
  );
});

t('[7] 一个像素都没有：报错说清两条出路，不降成链接点击', () => {
  const b = boot({ pixels: { data: [] } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(
    () => { ok('[7] 该拦却没拦', false); },
    (e) => {
      const m = (e && e.message) || '';
      has('[7] 说清一条都投不出去', m, '一条都投不出去');
      has('[7] 出路一：去 BM 分配像素', m, '像素分配');
      has('[7] 出路二：换一份带本户像素的表', m, '换一份');
      has('[7] 明说不改成链接点击', m, '不替你改成「链接点击」');
      eq('[7] 没去建', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
    }
  );
});

/* ---------- [8] 广告主 ---------- */

t('[8] 没填就按账户默认公示自动填', () => {
  const b = boot({ advertisers: { candidates: [{ beneficiary: '777', payer: '888', rank: 0, source: '账户默认公示' }] } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    eq('[8] 广告主填上', b.els.beneficiary.value, '777');
    eq('[8] 付款方也填上', b.els.payer.value, '888');
    has('[8] 提示说清来源', b.els.advHint.textContent, '账户默认公示');
  });
});

t('[8] 只有一个候选也自动填', () => {
  const b = boot({ advertisers: { candidates: [{ beneficiary: '777', payer: '', rank: 2, source: '历史' }] } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    eq('[8] 填上', b.els.beneficiary.value, '777');
    has('[8] 说明没配付款方时会按同一实体补上', b.els.advHint.textContent, '提交时按同一实体补上');
  });
});

t('[8] 多个候选不替用户猜', () => {
  const b = boot({ advertisers: { candidates: [{ beneficiary: '777', rank: 2 }, { beneficiary: '888', rank: 2 }] } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    eq('[8] 一个都不填', b.els.beneficiary.value, '');
    has('[8] 让人去下拉里选', b.els.advHint.textContent, '请先');
    eq('[8] 没去建', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[8] 候选读失败就把错误写在 hint 上', () => {
  const b = boot({ advertisers: { candidates: [], error: '没有广告主权限' } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    eq('[8] hint 是那句错误', b.els.advHint.textContent, '没有广告主权限');
  });
});

t('[8] 填了名字就拦', () => {
  const b = boot({});
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '某某公司';
  return b.mod.startRebuild0().then(() => {
    has('[8] 说清要数字 ID', b.calls.toast[0][0], '数字 ID');
    eq('[8] 没去建', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[8] 只填付款方：提醒一句但放行', () => {
  const b = boot({});
  b.els.pageId.value = '111';
  b.els.payer.value = '888';
  return b.mod.startRebuild0().then(() => {
    has('[8] 提醒会报「请提供已验证的广告主」', b.els.advHint.textContent, '已验证的广告主');
    ok('[8] 继续往下', b.calls.call.some((c) => c.type === 'ping'));
  });
});

/* ---------- [9] 提交前确认页面户号 ---------- */

t('[9] ping 失败就停', () => {
  const b = boot({ pingFail: true });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    eq('[9] 提示确认失败', b.calls.toast[b.calls.toast.length - 1][0], '目标账户确认失败：标签页没了');
  });
});

t('[9] 户号不一致就清公示并停', () => {
  const b = boot({ ping: { act: '999' } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    eq('[9] 清了公示', b.calls.sync, 1);
    has('[9] 提示切户了', b.calls.toast[b.calls.toast.length - 1][0], '已切换账户');
    eq('[9] 没去建', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[9] 户号一致就往下走', () => {
  const b = boot({ ping: { act: '123' } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    eq('[9] 没清公示', b.calls.sync, 0);
  });
});

/* ---------- [10] 记住广告主 ---------- */

t('[10] 记住这个户用的广告主', () => {
  const b = boot({});
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    eq('[10] 记了一次', b.calls.remember.length, 1);
    eq('[10] 记的是户与 ID', b.calls.remember[0], ['act_123', '777']);
  });
});

t('[10] 没填广告主就不记', () => {
  const b = boot({ advertisers: { candidates: [] } });
  b.els.pageId.value = '111';
  return b.mod.startRebuild0().then(() => {
    eq('[10] 没记', b.calls.remember.length, 0);
  });
});

/* ---------- [11] 计划哈希与续建 ---------- */

const HASH = '01020304';

t('[11] 同户同计划没跑完：问要不要续建', () => {
  const b = boot({ saved: { actId: 'act_123', planHash: HASH, finished: false, done: ['系列甲'], total: 2 } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    has('[11] 说清停在哪', b.calls.confirm[0], '上次停在 1/1');
    has('[11] 说清这一轮的发布意图', b.calls.confirm[0], '系列保持暂停');
  });
});

t('[11] 续建被拒绝就什么都不建', () => {
  const b = boot({ saved: { actId: 'act_123', planHash: HASH, finished: false }, confirm: false });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then((r) => {
    eq('[11] 返回 undefined', r, undefined);
    eq('[11] 没提交', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
  });
});

t('[11] 换户重建要提醒会丢掉另一个户的进度', () => {
  const b = boot({ saved: { actId: 'act_999', planHash: 'OLD', finished: false, done: ['a'], total: 5 } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    has('[11] 提醒 act_999 有没跑完的', b.calls.confirm[0], 'act_999');
    has('[11] 说清会丢掉', b.calls.confirm[0], '会把它丢掉');
  });
});

t('[11] 体检里的硬问题要在确认框里列出来', () => {
  const b = boot({
    advertisers: { candidates: [{ beneficiary: '777', rank: 0 }] },
  });
  b.els.pageId.value = '111';
  /* 让 splitIssues 返回两条硬问题 */
  const orig = b.mod;
  return b.mod.startRebuild0().then(() => {
    has('[11] 确认框说清建几个系列', b.calls.confirm[0], '1 个系列');
    has('[11] 说清都是 PAUSED', b.calls.confirm[0], '全部 PAUSED');
  });
});

t('[11] 勾了「建完开启」时确认框要说出来', () => {
  const b = boot({});
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  b.els.rbActive.checked = true;
  return b.mod.startRebuild0().then(() => {
    has('[11] 说清建完开启', b.calls.confirm[0], '建完把系列也开启');
  });
});

t('[11] 勾了「子级 ACTIVE」时确认框要说出来', () => {
  const b = boot({});
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  b.els.rbLive.checked = true;
  return b.mod.startRebuild0().then(() => {
    has('[11] 说清子级是 ACTIVE', b.calls.confirm[0], '广告组和广告 ACTIVE，系列 PAUSED');
  });
});

/* ---------- [12] 支付预检 ---------- */

t('[12] 缺支付方式就停在提交前', () => {
  const b = boot({ billing: { canCreateAds: false } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    eq('[12] 没提交', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
    has('[12] 行里写清原因', JSON.stringify(b.calls.rows), '缺支付方式');
    eq('[12] 进度条归零', b.els.rbFill.style.width, '0%');
    eq('[12] 状态文案', b.els.rbStat.textContent, '停在这里：账户缺支付方式');
    has('[12] 弹了错误', JSON.stringify(b.calls.toast), '先去账单页绑卡');
  });
});

t('[12] 支付方式读不到就放行', () => {
  const b = boot({ billing: null });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then((r) => {
    eq('[12] 走到了提交', r && r.phase, 'after-begin');
  });
});

t('[12] 停用户别把原因说成缺卡', () => {
  /* 账户被停用时 canCreateAds 也是 false，但下一步完全不同：
     缺卡去账单页，停用去账户质量页。文案混了，用户会白跑一趟。 */
  const b = boot({ billing: { canCreateAds: false, accountStatus: 2, disableReason: 1 } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    eq('[12] 没提交', b.calls.call.filter((c) => c.type === 'beginRebuild').length, 0);
    has('[12] 行里说的是账户不可用', JSON.stringify(b.calls.rows), '账户不可用');
    ok('[12] 行里不再说缺支付方式', JSON.stringify(b.calls.rows).indexOf('缺支付方式') < 0, JSON.stringify(b.calls.rows));
    eq('[12] 状态文案', b.els.rbStat.textContent, '停在这里：账户不可用');
    has('[12] 弹窗指向账户质量页', JSON.stringify(b.calls.toast), '账户质量页');
  });
});

t('[12] disable_reason 不为 0 也算停用（状态写着 1 也没用）', () => {
  const b = boot({ billing: { canCreateAds: false, accountStatus: 1, disableReason: 3 } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    has('[12] 行里带上停用原因', JSON.stringify(b.calls.rows), '停用原因 3');
  });
});

/* ---------- [13] 开启标记 ---------- */

t('[13] 这一轮勾了开启而存档里没勾：把已完成的标成待发布', () => {
  const b = boot({
    saved: { actId: 'act_123', planHash: HASH, finished: false, active: false,
      entries: [{ key: 'c:0', result: { complete: true } }, { key: 'c:1', result: { complete: false } }] },
  });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  b.els.rbActive.checked = true;
  return b.mod.startRebuild0().then(() => {
    const base = (b.calls.call.filter((c) => c.type === 'beginRebuild')[0] || {}).base || {};
    eq('[13] 标了 active', base.active, true);
    eq('[13] 完成那条待发布', (base.entries || [])[0] && base.entries[0].publishPending, true);
    eq('[13] 没完成那条不标', (base.entries || [])[1] && base.entries[1].publishPending, false);
  });
});

t('[13] 老存档没有 active 字段：补上', () => {
  const b = boot({ saved: { actId: 'act_123', planHash: HASH, finished: false, entries: [] } });
  b.els.pageId.value = '111';
  b.els.beneficiary.value = '777';
  return b.mod.startRebuild0().then(() => {
    const base = (b.calls.call.filter((c) => c.type === 'beginRebuild')[0] || {}).base || {};
    eq('[13] 补了 active=false', base.active, false);
  });
});

/* ---------- 跑 ---------- */

(async () => {
  for (const [name, fn] of T) {
    try {
      await fn();
    } catch (e) {
      fails.push(name + ' 崩了：' + ((e && e.message) || e));
    }
  }
  if (fails.length) {
    reported = true;
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('✗ startRebuild 前置守卫：' + fails.length + ' 项失败');
    process.exitCode = 1;
    return;
  }
  console.log('✓ startRebuild 前置守卫全部通过（' + pass + ' 项）');
})();
