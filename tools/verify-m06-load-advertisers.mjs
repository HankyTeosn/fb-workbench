/* 上户弹窗拉「已验证广告主」候选（loadAdvertisers0）。
   一百行编排，管七件事：请求作废、跨页切户、没有目标户、拉取失败、
   返回的户不一致、候选为空、以及三种自动填充（已填匹配 / 上次记忆 / 账户默认）。
   错了都不报错：要么下拉里是别人户的广告主，要么上一户的记忆串到这一户。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'popup.js'), 'utf8').replace(/\r\n/g, '\n');

const fails = [];
let pass = 0;
const reported = { v: false };
process.on('exit', () => {
  if (reported.v || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function fmt(v) {
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return JSON.stringify(v);
  if (v && typeof v === 'object') {
    try { return JSON.stringify(v); } catch (e) { return '<' + (v.tagName || 'obj') + '>'; }
  }
  return String(v);
}
function same(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
  }
  return false;
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function eq(name, got, want) {
  if (same(got, want)) { pass++; return; }
  fails.push(name + '：期望 ' + fmt(want) + '，实际 ' + fmt(got));
}

/* 切函数：按花括号配平 */
function sliceFn(sig) {
  const start = SRC.indexOf(sig);
  if (start < 0) throw new Error('源码里找不到 ' + sig);
  let i = SRC.indexOf('{', start);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') {
      depth--;
      if (depth === 0) return SRC.slice(start, i + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}
function sliceAny(name) {
  const a = 'async function ' + name + '(';
  if (SRC.indexOf(a) >= 0) return sliceFn(a);
  return sliceFn('function ' + name + '(');
}

const BODY = 'var currentAct = __currentAct;\nvar advRequest = __advRequest;\n'
  + sliceAny('loadAdvertisers0') + '\n'
  + sliceFn('function applyAdvertiserSelection(') + '\n'
  + sliceFn('function opt(') + '\n'
  + '; return { run: loadAdvertisers0, apply: applyAdvertiserSelection, opt: opt,'
  + ' getAct: function () { return currentAct; }, getReq: function () { return advRequest; } };';

/* ---------- 假 DOM ---------- */
function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _cls: new Set(), children: [], parentElement: null,
    _text: '', value: '', title: '', disabled: false, dataset: {},
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    classList: {
      add: (c) => el._cls.add(c),
      remove: (c) => el._cls.delete(c),
      contains: (c) => el._cls.has(c),
      toggle: (c, on) => { if (on === undefined) { if (el._cls.has(c)) el._cls.delete(c); else el._cls.add(c); } else if (on) el._cls.add(c); else el._cls.delete(c); },
    },
  };
  Object.defineProperty(el, 'textContent', {
    get: () => el._text,
    set: (v) => { el._text = String(v == null ? '' : v); if (!el._keep) el.children.length = 0; },
  });
  return el;
}

function boot(o) {
  const opts = o || {};
  const els = {
    advHint: mkEl('div'),
    advSel: mkEl('select'),
    advWide: mkEl('button'),
    beneficiary: mkEl('input'),
    payer: mkEl('input'),
  };
  if (opts.prefill) {
    els.beneficiary.value = opts.prefill[0] || '';
    els.payer.value = opts.prefill[1] || '';
  }
  const calls = { call: [], findWorker: 0, refresh: 0, recall: [], sync: 0, load: 0, created: [] };
  const $ = (id) => els[id] || null;
  const document = { createElement: (t) => { const e = mkEl(t); calls.created.push(t); return e; } };
  const call = (msg) => {
    calls.call.push(msg);
    if (msg.type === 'ping') return Promise.resolve(opts.ping === undefined ? {} : opts.ping);
    if (msg.type === 'advertisers') {
      if (opts.apiThrows) return Promise.reject(new Error(opts.apiThrows));
      return Promise.resolve(opts.apiReply);
    }
    return Promise.resolve(null);
  };
  const findWorker = () => { calls.findWorker++; return Promise.resolve(); };
  const targetAct = () => (opts.target === undefined ? 'act_111' : opts.target);
  const refresh = () => { calls.refresh++; return Promise.resolve(); };
  /* 2.7.39 起 recallAdvertiser 返回 {beneficiary, payer} 或 null；
     夹具里允许继续写字符串，这里统一成对象，免得每处都改。 */
  const recallAdvertiser = (a) => {
    calls.recall.push(a);
    const m = opts.memo;
    if (m === undefined || m === '') return Promise.resolve(null);
    if (typeof m === 'string') return Promise.resolve({ beneficiary: m, payer: '' });
    return Promise.resolve(m);
  };
  const syncCurrentAct = () => { calls.sync++; };
  const loadAdvertisers = () => { calls.load++; return Promise.resolve(); };
  const fn = new Function('$', 'call', 'findWorker', 'targetAct', 'refresh', 'recallAdvertiser',
    'syncCurrentAct', 'document', '__currentAct', '__advRequest', 'loadAdvertisers', BODY);
  let api;
  try {
    api = fn($, call, findWorker, targetAct, refresh, recallAdvertiser, syncCurrentAct, document,
      opts.currentAct === undefined ? '' : opts.currentAct,
      opts.advRequest === undefined ? 1 : opts.advRequest,
      loadAdvertisers);
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + ((e && e.message) || e));
  }
  return { api, els, calls, opts };
}

function selOptions(sel) {
  return sel.children.map((c) => c.textContent);
}
function selValues(sel) {
  return sel.children.map((c) => c.value);
}

/* ---------- [1] 请求作废 ---------- */
(function () {
  const b = boot({ advRequest: 2, apiReply: { result: { candidates: [] } } });
  return b.api.run(1).then(function () {
    eq('[1] 过期的请求一个接口都不调', b.calls.call.length, 0);
    /* 钉住现状：确认 worker 活着这一步在作废检查之前，只是为了 ping 一下执行体，不算浪费 */
    eq('[1] 但会先确认 worker 还在（这一步在作废检查之前）', b.calls.findWorker, 1);
  });
}());

/* ---------- 后面全是异步，串起来跑 ---------- */
const cases = [];
function T(name, fn) { cases.push([name, fn]); }

T('[2] 切户', function () {
  const b = boot({ currentAct: '111', ping: { act: 'act_222' } });
  return b.api.run(1).then(function () {
    eq('[2] 当前户跟着 ping 走（act_ 剥掉）', b.api.getAct(), '222');
    eq('[2] 清了上一户的显示', b.calls.sync, 1);
    eq('[2] 重新拉一次', b.calls.load, 1);
    eq('[2] 这一轮不去拉候选', b.calls.call.filter((c) => c.type === 'advertisers').length, 0);
  });
});

T('[2b] 同一个户不重拉', function () {
  const b = boot({ currentAct: '111', ping: { act: 'act_111' }, apiReply: { result: { candidates: [] } } });
  return b.api.run(1).then(function () {
    eq('[2b] 不切户', b.calls.sync, 0);
    eq('[2b] 继续往下拉候选', b.calls.call.filter((c) => c.type === 'advertisers').length, 1);
  });
});

T('[3] 没有目标户', function () {
  const b = boot({ target: '', apiReply: { result: { candidates: [] } } });
  return b.api.run(1).then(function () {
    eq('[3] 先试着刷新一次', b.calls.refresh, 1);
    ok('[3] 提示去 Ads Manager', String(b.els.advHint.textContent).indexOf('Ads Manager') >= 0, b.els.advHint.textContent);
    eq('[3] 还是没户就不拉候选', b.calls.call.filter((c) => c.type === 'advertisers').length, 0);
  });
});

T('[4] 拉取失败', function () {
  const b = boot({ apiThrows: '网络断了' });
  return b.api.run(1).then(function () {
    eq('[4] 下拉换成失败占位', selOptions(b.els.advSel), ['— 拉取失败，看下面的原因 —']);
    ok('[4] 提示带原因', String(b.els.advHint.textContent).indexOf('网络断了') >= 0, b.els.advHint.textContent);
  });
});

T('[5] 返回的户不一致', function () {
  const b = boot({ apiReply: { result: { actId: 'act_999', candidates: [] } } });
  return b.api.run(1).then(function () {
    ok('[5] 提示刷新', String(b.els.advHint.textContent).indexOf('不一致') >= 0, b.els.advHint.textContent);
    /* 钉住现状：占位停在「正在拉取…」，界面上只能靠人刷新把坑挪走 */
    eq('[5] 下拉停在「正在拉取…」占位', selOptions(b.els.advSel), ['正在拉取…']);
  });
});

T('[6] 候选为空用 error', function () {
  const b = boot({ apiReply: { result: { candidates: [], error: '这个户没有权限' } } });
  return b.api.run(1).then(function () {
    eq('[6] 提示用 out.error', b.els.advHint.textContent, '这个户没有权限');
    eq('[6] 下拉只有占位', selOptions(b.els.advSel), ['— 选一个已验证广告主，或在下面手填 ID —']);
  });
});

T('[7] 候选为空没有 error', function () {
  const b = boot({ apiReply: { result: { candidates: [], scanned: 12 } } });
  return b.api.run(1).then(function () {
    ok('[7] 说清扫了几个广告组', String(b.els.advHint.textContent).indexOf('12 个广告组') >= 0, b.els.advHint.textContent);
  });
});

T('[8] 界面已填且能对上', function () {
  const b = boot({ prefill: ['111', '222'], apiReply: { result: { candidates: [{ beneficiary: '111', payer: '222' }, { beneficiary: '333', payer: '444' }] } } });
  return b.api.run(1).then(function () {
    eq('[8] 选中那一项', b.els.advSel.value, '["111","222"]');
    eq('[8] 不去问记忆', b.calls.recall.length, 0);
  });
});

T('[8b] 输入框已经有值就不查记忆', function () {
  const b = boot({ prefill: ['999', '888'], memo: '333', apiReply: { result: { candidates: [{ beneficiary: '111', payer: '222' }, { beneficiary: '333', payer: '444' }] } } });
  return b.api.run(1).then(function () {
    eq('[8b] 一次都不去问记忆', b.calls.recall.length, 0);
    eq('[8b] 也不自动选', b.els.advSel.value, '');
    eq('[8b] 输入框原样留着', b.els.beneficiary.value, '999');
  });
});

T('[9] 上次记忆里有用过的', function () {
  const b = boot({ memo: { beneficiary: '333', payer: '444' }, apiReply: { result: { candidates: [{ beneficiary: '111', payer: '222' }, { beneficiary: '333', payer: '444' }] } } });
  return b.api.run(1).then(function () {
    eq('[9] 按记忆问一次', b.calls.recall, ['act_111']);
    eq('[9] 选中记忆里那项', b.els.advSel.value, '["333","444"]');
    eq('[9] 顺手把广告主填进输入框', b.els.beneficiary.value, '333');
    ok('[9] 提示带回了', String(b.els.advHint.textContent).indexOf('上次在这个户用的是 333') >= 0, b.els.advHint.textContent);
    eq('[9] 付款方也跟着带回', b.els.payer.value, '444');
  });
});

T('[10] 记忆里有但候选里没有', function () {
  const b = boot({ memo: '777', apiReply: { result: { candidates: [{ beneficiary: '111', payer: '222' }] } } });
  return b.api.run(1).then(function () {
    eq('[10] 填进输入框', b.els.beneficiary.value, '777');
    eq('[10] 不自动选中', b.els.advSel.value, '');
    ok('[10] 提醒提交前确认', String(b.els.advHint.textContent).indexOf('这次候选里没读到') >= 0, b.els.advHint.textContent);
  });
});

T('[11] 账户默认公示（rank 0）', function () {
  const b = boot({ apiReply: { result: { candidates: [{ beneficiary: '111', payer: '222', rank: 0 }, { beneficiary: '333', payer: '444', rank: 1 }] } } });
  return b.api.run(1).then(function () {
    eq('[11] 自动选账户默认', b.els.advSel.value, '["111","222"]');
    eq('[11] 广告主跟着填', b.els.beneficiary.value, '111');
  });
});

T('[12] 只有一个候选且不 partial', function () {
  const b = boot({ apiReply: { result: { candidates: [{ beneficiary: '555', payer: '666', rank: 2 }] } } });
  return b.api.run(1).then(function () {
    eq('[12] 只有一个就直接选', b.els.advSel.value, '["555","666"]');
  });
});

T('[13] 多个候选都不是默认', function () {
  const b = boot({ apiReply: { result: { candidates: [{ beneficiary: '111', payer: '222', rank: 1 }, { beneficiary: '333', payer: '444', rank: 2 }] } } });
  return b.api.run(1).then(function () {
    eq('[13] 不替用户猜', b.els.advSel.value, '');
    ok('[13] 提示挑一个', String(b.els.advHint.textContent).indexOf('挑一个') >= 0, b.els.advHint.textContent);
  });
});

T('[14] partial 时只有一个也不自动选', function () {
  const b = boot({ apiReply: { result: { candidates: [{ beneficiary: '555', payer: '666', rank: 2 }], partial: true } } });
  return b.api.run(1).then(function () {
    eq('[14] 扫描不完整就不猜', b.els.advSel.value, '');
  });
});

T('[15] 候选画出来的样子', function () {
  const b = boot({ apiReply: { result: { candidates: [
    { beneficiary: '111', payer: '222', beneficiaryName: '甲公司', count: 3, source: '账户默认', sources: ['账户默认', '历史组合'] },
    { beneficiary: '333', payer: '', source: '历史组合' },
  ], sources: ['账户默认'], account: { name: '主户' }, scanned: 5, hints: ['有个提示'] } } });
  return b.api.run(1).then(function () {
    const opts2 = b.els.advSel.children;
    eq('[15] 占位 + 两条', opts2.length, 3);
    eq('[15] 第一条文案', opts2[1].textContent, '甲公司 [111] · 已用 ×3 · 账户默认');
    eq('[15] 第一条 title 是两个来源', opts2[1].title, '账户默认 + 历史组合');
    eq('[15] 第二条没有名字就用 ID', opts2[2].textContent, '333 · 历史组合');
    eq('[15] value 是成对的 JSON', opts2[1].value, '["111","222"]');
    ok('[15] 提示带目标户名', String(b.els.advHint.textContent).indexOf('目标户：主户') >= 0, b.els.advHint.textContent);
    ok('[15] 提示带来源', String(b.els.advHint.textContent).indexOf('来源：账户默认') >= 0, b.els.advHint.textContent);
    ok('[15] 提示带 hints', String(b.els.advHint.textContent).indexOf('有个提示') >= 0, b.els.advHint.textContent);
  });
});

T('[16] applyAdvertiserSelection', function () {
  const b = boot({});
  b.els.advSel.value = '["111","222"]';
  b.api.apply();
  eq('[16] 广告主写进去', b.els.beneficiary.value, '111');
  /* 2.7.39：付款方跟着候选回填。以前一律清空，于是「适用通用监管」的地区
     （巴西等）每次重建都退回「只填广告主」，整组 3858636。 */
  eq('[16] 付款方跟着候选回填', b.els.payer.value, '222');
});

T('[16b] 没选东西时不动输入框', function () {
  const b = boot({ prefill: ['已填', '已填'] });
  b.els.advSel.value = '';
  b.api.apply();
  eq('[16b] 广告主不动', b.els.beneficiary.value, '已填');
  eq('[16b] 付款方不动', b.els.payer.value, '已填');
});

/* ---------- 排序执行 ---------- */
let chain = Promise.resolve();
cases.forEach(function (c) {
  chain = chain.then(function () {
    return Promise.resolve()
      .then(c[1])
      .catch(function (e) { fails.push(c[0] + ' 崩了：' + ((e && e.message) || e)); });
  });
});

chain.then(function () {
  /* ---------- 源码守护 ---------- */
  const guards = [
    ['过期的请求要早退', () => SRC.indexOf('if (request !== advRequest) return;') >= 0],
    ['切户要重启一轮', () => /return loadAdvertisers\(\{ wide: wide \}\);/.test(SRC)],
    ['导入时默认不跨户扫（wide 要显式传）', () => /async function loadAdvertisers\(opts\)/.test(SRC)
      && SRC.indexOf('const wide = !!(opts && opts.wide);') >= 0],
    ['跨户兜底按钮默认藏着', () => /'advWide'\)\.classList\.toggle\('hidden', wide\)/.test(SRC)],
    ['ping 回来的 act_ 前缀要剥', () => /String\(page\.act \|\| ''\)\.replace\(\/\^act_\/, ''\)/.test(SRC)],
    ['返回的户不一致要拦', () => SRC.indexOf('返回的公示信息与目标账户不一致，请刷新。') >= 0],
    ['记忆只在两个输入框都空时才查', () => SRC.indexOf('else if (!b && !p) {') >= 0],
    ['只自动选账户默认公示（rank 0）', () => SRC.indexOf("cands[0].rank === 0 || (cands.length === 1 && !out.partial)") >= 0],
    ['记忆里没读到也要先填上并提醒', () => SRC.indexOf('这次候选里没读到') >= 0],
    ['付款方跟着候选回填、不再一律清空', () => /applyAdvertiserSelection[\s\S]{0,900}\$\('payer'\)\.value = String\(pair\[1\] \|\| ''\);/.test(SRC)],
    ['记忆回填时付款方一起填', () => SRC.indexOf('if (memo.payer) $(\'payer\').value = memo.payer;') >= 0],
    ['拉取失败要换占位', () => SRC.indexOf('— 拉取失败，看下面的原因 —') >= 0],
    ['候选为零要给出扫描数', () => SRC.indexOf("' 个广告组，未找到可用公示 ID。'") >= 0],
  ];
  guards.forEach(function (g) {
    ok('[17] ' + g[0], g[1](), '源码里没有对应写法');
  });
});

chain.then(function () {
  reported.v = true;
  fails.forEach((f) => console.log('✗ ' + f));
  if (fails.length) {
    console.log('✗ 拉候选流程：' + fails.length + ' 项失败');
    process.exit(1);
  }
  console.log('✓ 拉候选流程全部通过（' + pass + ' 项）');
});
