/* 06/popup.js 的 bind()（:1777-1909）—— 整个弹窗的接线。
   它错了不报错，表现是「按钮点了没反应」：
   绑定漏了 → 那个按钮永远没反应；绑到错的函数 → 点了干别的事；
   缺元素时不保护 → 一个按钮不在 DOM 里整页崩、后面所有绑定全丢；
   `selAll` 不看 `checked` → 勾上了反而清空；
   `retryBtn` 不清 `failBox` → 重试完红块还在；
   `pageSel` 不管空值 → 清空下拉会把 pageId 一并清掉。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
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

/* splitIssues 依赖三个正则常量（IV_BLOCK / IV_DEFERRED / IV_WARN），
   它们在函数外定义，只切函数体会 ReferenceError。这里连常量一起切过来。 */
function sliceIssueRules() {
  const at = SRC.indexOf('const IV_BLOCK');
  if (at < 0) throw new Error('切不到 IV_BLOCK');
  const end = SRC.indexOf('function normGroups', at);
  if (end < 0) throw new Error('切不到 IV_BLOCK 那段常量的结尾');
  return SRC.slice(at, end);
}

/* ---------- 假 DOM ---------- */

function mkEl(id) {
  const el = {
    id: id || '',
    dataset: {},
    listeners: {},
    value: '',
    placeholder: '',
    disabled: false,
    checked: false,
    files: null,
    _text: '',
    _cls: new Set(),
    classList: {
      add(c) { el._cls.add(c); },
      remove(c) { el._cls.delete(c); },
      contains(c) { return el._cls.has(c); },
      toggle(c, on) { if (on === undefined) { el._cls.has(c) ? el._cls.delete(c) : el._cls.add(c); } else if (on) el._cls.add(c); else el._cls.delete(c); },
    },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v == null ? '' : v); },
  });
  Object.defineProperty(el, 'className', {
    get() { return Array.from(el._cls).join(' '); },
    set(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  el.addEventListener = function (type, fn) {
    (el.listeners[type] || (el.listeners[type] = [])).push(fn);
  };
  el.fire = function (type, ev) {
    const list = el.listeners[type] || [];
    const e = ev || {};
    e.target = e.target || el;
    return Promise.all(list.map((fn) => fn.call(el, e)));
  };
  return el;
}

const IDS = [
  'refreshBtn', 'verTag', 'diagBtn', 'scanBtn', 'pickAlive', 'selAll', 'ignoreBtn', 'unignoreBtn',
  'expBtn', 'delBtn', 'confirmText', 'confirm', 'stopDelBtn', 'retryBtn', 'failBox', 'confirmNo',
  'confirmYes', 'paneScan', 'paneImport', 'fileInput', 'fileHint', 'srcPill', 'cntPill', 'pageId',
  'pixelId', 'beneficiary', 'payer', 'planHint', 'rebuildCard', 'rebuildBtn', 'batchBtn',
  'preflightBtn', 'rbStop', 'rbStat', 'advRefresh', 'advSel', 'pageRefresh', 'pageSel',
  /* 2.7.53：本户没读到公示时露出来的跨户兜底按钮 */
  'advWide',
  /* 2.7.33：像素也做成了「下拉 + 刷新」，和主页那组一样 */
  'pixelRefresh', 'pixelSel', 'pixelHint',
  'accHint',
];

function mkEnv(o) {
  const opts = o || {};
  const els = {};
  IDS.forEach((id) => { els[id] = mkEl(id); });
  (opts.missing || []).forEach((id) => { delete els[id]; });

  const segs = [mkEl('seg-scan'), mkEl('seg-import')];
  segs[0].dataset.tab = 'scan';
  segs[1].dataset.tab = 'import';
  /* 文件投放区：拖放监听挂在这上面 */
  const dz = mkEl('dz');
  dz._cls.add('dz');
  segs[0].classList.add('on');
  els.paneScan.classList.remove('hidden');
  els.paneImport.classList.add('hidden');
  /* 确认框初始是藏着的（页面上就是 class="hidden"） */
  els.confirm.classList.add('hidden');

  const calls = { refresh: 0, scan: 0, ignore: 0, unignore: 0, exp: 0, stopDel: 0, doDelete: 0,
    rebuild: 0, batch: 0, preflight: 0, advRefresh: 0, advApply: 0, pageRefresh: 0,
    pageApply: 0, diag: 0, stopRebuild: 0, readExport: [], setStage: [],
    render: 0, loadAdv: 0, loadPages: 0, loadPixels: 0, toast: [], planIssues: [] };

  const state = {
    workerTabId: 77,
    selected: new Set(['a1', 'a2']),
    items: [{ id: 'a1', state: 'fail' }, { id: 'a2', state: 'ok' }, { id: 'a3', state: 'fail' }],
    importInfo: null,
    importPlan: null,
    rebuildBusy: false,
    batchStop: false,
  };

  const ctx = {
    $: (id) => els[id] || null,
    document: {
      querySelectorAll: (sel) => (sel === '.seg-i' ? segs : []),
      /* 拖放区：bind() 里靠 querySelector('.dz') 找投放区，桩得给一个真元素，
         否则 bindDropZone 直接 return，drag 那几条测试等于没测 */
      querySelector: (sel) => (sel === '.dz' ? dz : null),
      addEventListener: () => {},
    },
    chrome: { runtime: { getManifest: () => ({ version: '2.5.145' }) } },
    toast: (...a) => { calls.toast.push(a); },
    refresh: () => { calls.refresh++; },
    scan: () => { calls.scan++; },
    aliveActs: () => [{}, {}, {}],
    renderItems: () => { calls.render++; },
    ignoreLastFails: () => { calls.ignore++; },
    clearIgnored: () => { calls.unignore++; },
    exportList: () => { calls.exp++; },
    stopDelete: () => { calls.stopDel++; },
    doDelete: () => { calls.doDelete++; },
    readExport: (f) => { calls.readExport.push(f); return opts.readExport ? opts.readExport(f) : Promise.resolve({ ids: ['a1'], srcAct: 'act_9' }); },
    setStage: (n) => { calls.setStage.push(n); },
    loadAdvertisers: () => { calls.loadAdv++; },
    loadPages: () => { calls.loadPages++; },
    loadPixels: () => { calls.loadPixels++; },
    startRebuild: () => { calls.rebuild++; },
    startBatchRebuild: () => { calls.batch++; },
    runPreflight: () => { calls.preflight++; },
    stopRebuild: () => { calls.stopRebuild++; return opts.stopRebuild ? opts.stopRebuild() : Promise.resolve(); },
    applyAdvertiserSelection: () => { calls.advApply++; },
    runDiag: () => { calls.diag++; },
    renderPlanIssues: (w) => { calls.planIssues.push(w); },
  };

  const decls = 'var workerTabId = __s.workerTabId;\n'
    + 'var selected = __s.selected;\n'
    + 'var items = __s.items;\n'
    + 'var importInfo = __s.importInfo;\n'
    + 'var importPlan = __s.importPlan;\n'
    + 'var rebuildBusy = __s.rebuildBusy;\n'
    + 'var batchStop = __s.batchStop;\n';

  const names = Object.keys(ctx).join(', ');
  /* handleImportFile 里会调 splitIssues 给 planHint 下结论（2.7.33 起），
     所以绑测试也得带上它——否则点「选表」就抛 ReferenceError，
     表现正好是「文件读了但卡片没出来」。 */
  const body = 'const { ' + names + ' } = ctx;\n' + decls
    + sliceIssueRules() + '\n' + sliceFn('function splitIssues(') + '\n'
    + sliceFn('function bind(')
    + '\n; return { bind, dump: () => ({ workerTabId, selected, items, importInfo, importPlan, rebuildBusy, batchStop }),'
    + ' set: (k, v) => { if (k === "workerTabId") workerTabId = v; else if (k === "rebuildBusy") rebuildBusy = v;'
    + ' else if (k === "batchStop") batchStop = v; else if (k === "importInfo") importInfo = v;'
    + ' else if (k === "importPlan") importPlan = v; } };';

  let mod;
  try {
    mod = new Function('ctx', '__s', 'window', body)(ctx, state, {
      FBImportPlan: {
        buildPlan: (tbl) => (opts.plan || {
          stats: { usedRows: 5, campaigns: 1, adsets: 2, ads: 3, langs: 4 },
          campaigns: [{ adsets: [{ pageId: 'p1', pixelId: 'x1', ads: [{ languages: [{ localeId: 1, title: 't' }, { localeId: 2, title: 't2' }] }] }] }],
          defaults: { pageId: 'p1', pixelId: 'x1', beneficiary: 'B1', payer: 'P1' },
          warnings: ['缺落地页'],
        }),
      },
    });
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + ((e && e.message) || e));
  }

  mod.bind();
  return { mod, els, segs, dz, calls, state };
}

function drive(fn) { return Promise.resolve(fn).then(() => null, () => null); }

const tests = [];
function T(name, fn) { tests.push([name, fn]); }

/* ---------- [1] 基础接线 ---------- */

T('[1] 常用按钮绑到了对应函数', function () {
  const b = mkEnv();
  return drive(Promise.all([
    b.els.refreshBtn.fire('click'),
    b.els.scanBtn.fire('click'),
    b.els.expBtn.fire('click'),
    b.els.ignoreBtn.fire('click'),
    b.els.unignoreBtn.fire('click'),
    b.els.stopDelBtn.fire('click'),
    b.els.rebuildBtn.fire('click'),
    b.els.batchBtn.fire('click'),
    b.els.preflightBtn.fire('click'),
    b.els.advRefresh.fire('click'),
    b.els.pageRefresh.fire('click'),
    b.els.pixelRefresh.fire('click'),
    b.els.diagBtn.fire('click'),
  ])).then(function () {
    eq('[1] scan', b.calls.scan, 1);
    eq('[1] exportList', b.calls.exp, 1);
    eq('[1] ignoreLastFails', b.calls.ignore, 1);
    eq('[1] clearIgnored', b.calls.unignore, 1);
    eq('[1] stopDelete', b.calls.stopDel, 1);
    eq('[1] startRebuild', b.calls.rebuild, 1);
    eq('[1] startBatchRebuild', b.calls.batch, 1);
    eq('[1] runPreflight', b.calls.preflight, 1);
    eq('[1] loadAdvertisers（刷新按钮）', b.calls.loadAdv, 1);
    eq('[1] loadPages（刷新按钮）', b.calls.loadPages, 1);
    eq('[1] loadPixels（刷新按钮）', b.calls.loadPixels, 1);
    eq('[1] runDiag', b.calls.diag, 1);
  });
});

/* 像素下拉和主页下拉一样：选了一个就把 ID 填进输入框。
   它关乎归因，所以「只填不建」是刻意设计——这里也钉住：
   换了选择不许触发重建。 */
T('[1a] 像素下拉选完只填 ID，不重建', function () {
  const b = mkEnv();
  b.els.pixelSel.value = '200000000000001';
  return drive(b.els.pixelSel.fire('change')).then(function () {
    eq('[1a] pixelId 填进去了', b.els.pixelId.value, '200000000000001');
    eq('[1a] 没有触发重建', b.calls.rebuild, 0);
    eq('[1a] 也没有触发批量', b.calls.batch, 0);
  });
});

T('[1a-空] 像素下拉选空值不动输入框', function () {
  const b = mkEnv();
  b.els.pixelId.value = '原来的';
  b.els.pixelSel.value = '';
  return drive(b.els.pixelSel.fire('change')).then(function () {
    eq('[1a-空] pixelId 保持原值', b.els.pixelId.value, '原来的');
  });
});

T('[1b] 刷新按钮先把 workerTabId 清掉再刷新', function () {
  const b = mkEnv();
  return drive(b.els.refreshBtn.fire('click')).then(function () {
    eq('[1b] workerTabId 归零', b.mod.dump().workerTabId, 0);
    eq('[1b] 调了 refresh', b.calls.refresh, 1);
  });
});

T('[1c] 版本号写进 verTag', function () {
  mkEnv();
  /* 版本号在 bind 里同步写，mkEnv 返回时就该写好 */
  const b = mkEnv();
  eq('[1c] verTag 文案', b.els.verTag.textContent, 'v2.5.145');
});

T('[1d] pickAlive 只报存活数', function () {
  const b = mkEnv();
  return drive(b.els.pickAlive.fire('click')).then(function () {
    eq('[1d] 提示', b.els.accHint.textContent, '只扫存活户：3 个');
    eq('[1d] 不触发扫描', b.calls.scan, 0);
  });
});

/* ---------- [2] 可选元素的保护 ---------- */

T('[2] 可选的按钮不在 DOM 里也不抛', function () {
  let threw = null;
  let b = null;
  try {
    b = mkEnv({ missing: ['diagBtn', 'ignoreBtn', 'unignoreBtn', 'batchBtn', 'preflightBtn', 'verTag'] });
  } catch (e) { threw = e; }
  eq('[2] 不抛', threw && threw.message, null);
  return drive(b.els.scanBtn.fire('click')).then(function () {
    eq('[2] 其余按钮照样能用', b.calls.scan, 1);
  });
});

/* ---------- [3] 全选 ---------- */

T('[3] selAll 勾上成全选', function () {
  const b = mkEnv();
  b.els.selAll.checked = true;
  return drive(b.els.selAll.fire('change')).then(function () {
    eq('[3] 三条都选中', Array.from(b.mod.dump().selected).sort(), ['a1', 'a2', 'a3']);
    eq('[3] 重绘了一次', b.calls.render, 1);
  });
});

T('[3b] selAll 取消勾选清空', function () {
  const b = mkEnv();
  b.els.selAll.checked = false;
  return drive(b.els.selAll.fire('change')).then(function () {
    eq('[3b] 清空', b.mod.dump().selected.size, 0);
  });
});

/* ---------- [4] 删除确认 ---------- */

T('[4] 没勾选时点删除只提示', function () {
  const b = mkEnv();
  /* selected 是同一个 Set 对象，清它就是清闭包里那份 */
  b.state.selected.clear();
  return drive(b.els.delBtn.fire('click')).then(function () {
    eq('[4] 提示「先勾选要删的广告」', b.calls.toast[0][0], '先勾选要删的广告');
    eq('[4] 类型是 err', b.calls.toast[0][1], 'err');
    eq('[4] 没把确认框露出来', b.els.confirm.classList.contains('hidden'), true);
  });
});

T('[4b] 有勾选时点删除弹确认框', function () {
  const b = mkEnv();
  b.els.confirm.classList.add('hidden');
  return drive(b.els.delBtn.fire('click')).then(function () {
    eq('[4b] 确认文案带条数', b.els.confirmText.textContent, '要删除 2 条广告？删除后不可恢复。');
    eq('[4b] 确认框露出来', b.els.confirm.classList.contains('hidden'), false);
    eq('[4b] 还没真删', b.calls.doDelete, 0);
  });
});

T('[4c] 确认框「取消」只是藏起来', function () {
  const b = mkEnv();
  /* 先让它露着 —— 初始就是藏着的，不先露出来测不到「有没有藏」 */
  b.els.confirm.classList.remove('hidden');
  return drive(b.els.confirmNo.fire('click')).then(function () {
    eq('[4c] 藏起来', b.els.confirm.classList.contains('hidden'), true);
    eq('[4c] 不删', b.calls.doDelete, 0);
  });
});

T('[4d] 确认框「确定」先藏再删', function () {
  const b = mkEnv();
  b.els.confirm.classList.remove('hidden');
  return drive(b.els.confirmYes.fire('click')).then(function () {
    eq('[4d] 藏起来', b.els.confirm.classList.contains('hidden'), true);
    eq('[4d] 真的删', b.calls.doDelete, 1);
  });
});

/* ---------- [5] 重试 ---------- */

T('[5] 没有失败项时点重试只提示', function () {
  const b = mkEnv();
  /* items 是同一个数组，就地换成「全是成功的」 */
  b.state.items.splice(0, b.state.items.length, { id: 'a1', state: 'ok' });
  return drive(b.els.retryBtn.fire('click')).then(function () {
    eq('[5] 提示「没有失败项可重试」', b.calls.toast[0][0], '没有失败项可重试');
    eq('[5] 类型是 info', b.calls.toast[0][1], 'info');
    eq('[5] 没删', b.calls.doDelete, 0);
  });
});

T('[5b] 有失败项时选中它们并弹确认框', function () {
  const b = mkEnv();
  b.els.failBox.classList.remove('hidden');
  return drive(b.els.retryBtn.fire('click')).then(function () {
    eq('[5b] 只选中失败的', Array.from(b.mod.dump().selected).sort(), ['a1', 'a3']);
    eq('[5b] 重绘一次', b.calls.render, 1);
    eq('[5b] 红块藏起来', b.els.failBox.classList.contains('hidden'), true);
    eq('[5b] 确认文案', b.els.confirmText.textContent, '重试 2 条失败的广告？');
    eq('[5b] 确认框露出来', b.els.confirm.classList.contains('hidden'), false);
  });
});

/* ---------- [6] 分段切换 ---------- */

T('[6] 点分段按钮切面板', function () {
  const b = mkEnv();
  return drive(b.segs[1].fire('click')).then(function () {
    eq('[6] 只亮一个', b.segs.map((s) => s.classList.contains('on')), [false, true]);
    eq('[6] 两个面板显隐', [b.els.paneScan.classList.contains('hidden'), b.els.paneImport.classList.contains('hidden')], [true, false]);
  });
});

T('[6b] 切回扫描页', function () {
  const b = mkEnv();
  return drive(b.segs[1].fire('click')).then(() => drive(b.segs[0].fire('click'))).then(function () {
    eq('[6b] 只亮一个', b.segs.map((s) => s.classList.contains('on')), [true, false]);
    eq('[6b] 两个面板显隐', [b.els.paneScan.classList.contains('hidden'), b.els.paneImport.classList.contains('hidden')], [false, true]);
  });
});

/* ---------- [7] 选表 ---------- */

T('[7] 没选文件直接返回', function () {
  const b = mkEnv();
  b.els.fileInput.files = [];
  return drive(b.els.fileInput.fire('change')).then(function () {
    eq('[7] 没读文件', b.calls.readExport.length, 0);
  });
});

T('[7b] 读表失败写进 fileHint 并弹错', function () {
  const b = mkEnv({ readExport: () => Promise.reject(new Error('这个 xlsx 读不动')) });
  b.els.fileInput.files = [{ name: 'a.xlsx' }];
  return drive(b.els.fileInput.fire('change')).then(function () {
    eq('[7b] fileHint 写原因', b.els.fileHint.textContent, '这个 xlsx 读不动');
    eq('[7b] 也弹了 toast', b.calls.toast[0][0], '这个 xlsx 读不动');
    eq('[7b] 没切阶段', b.calls.setStage.length, 0);
  });
});

T('[7c] 有广告 ID 的表走复制分支', function () {
  const b = mkEnv();
  b.els.fileInput.files = [{ name: 'a.xlsx' }];
  return drive(b.els.fileInput.fire('change')).then(function () {
    /* 2026-11-27：复制功能已删（跨户没有公开 API），有 ID 的表也走重建 */
    has('[7c] 说明走了重建', b.els.fileHint.textContent, '（按表重建）');
    eq('[7c] 源户照样认出来', b.els.srcPill.textContent, '源户 9');
    /* 2026-11-27：复制功能已删（跨户没有公开 API），有 ID 的表也走重建 */
    eq('[7c] 直接进第三步', b.calls.setStage[0], 3);
  });
});

T('[7d] 去标识符的表走重建分支', function () {
  const b = mkEnv({
    readExport: () => Promise.resolve({ noIds: true, headers: ['h'], rows: [[]], fileName: 'b.xlsx' }),
  });
  b.els.fileInput.files = [{ name: 'b.xlsx' }];
  return drive(b.els.fileInput.fire('change')).then(function () {
    has('[7d] 文件提示说清走了重建', b.els.fileHint.textContent, '（按表重建）');
    eq('[7d] 没有账户列时说清楚', b.els.srcPill.textContent, '源户 —（表里没有账户列）');
    eq('[7d] 计数是待重建', b.els.cntPill.textContent, '3 条待重建');
    eq('[7d] 进第三步', b.calls.setStage[0], 3);
    eq('[7d] 重建卡片露出来', b.els.rebuildCard.classList.contains('hidden'), false);
  });
});

T('[7e] 重建分支会预填单值主页与像素', function () {
  const b = mkEnv({
    readExport: () => Promise.resolve({ noIds: true, headers: [], rows: [] }),
  });
  b.els.fileInput.files = [{ name: 'b.xlsx' }];
  return drive(b.els.fileInput.fire('change')).then(function () {
    eq('[7e] 主页预填', b.els.pageId.value, 'p1');
    eq('[7e] 像素预填', b.els.pixelId.value, 'x1');
    eq('[7e] 占位是「请手填」', b.els.pageId.placeholder, '表里没读到，请手填');
    eq('[7e] 受益方预填', b.els.beneficiary.value, 'B1');
    eq('[7e] 付款方预填', b.els.payer.value, 'P1');
    eq('[7e] 拉了候选广告主', b.calls.loadAdv, 1);
    eq('[7e] 拉了主页', b.calls.loadPages, 1);
  });
});

T('[7f] 多主页时不预填、占位改成按行', function () {
  const b = mkEnv({
    readExport: () => Promise.resolve({ noIds: true, headers: [], rows: [] }),
    plan: {
      stats: { usedRows: 9, campaigns: 1, adsets: 2, ads: 2, langs: 2 },
      campaigns: [{ adsets: [{ pageId: 'p1', pixelId: 'x1', ads: [{ languages: [] }] }, { pageId: 'p2', pixelId: 'x2', ads: [{ languages: [] }] }] }],
      defaults: { pageId: 'p1', pixelId: 'x1' },
      warnings: [],
    },
  });
  b.els.fileInput.files = [{ name: 'c.xlsx' }];
  return drive(b.els.fileInput.fire('change')).then(function () {
    eq('[7f] 主页留空', b.els.pageId.value, '');
    eq('[7f] 像素留空', b.els.pixelId.value, '');
    eq('[7f] 主页占位按行来', b.els.pageId.placeholder, '表里有多个主页，留空＝按每行的来');
    eq('[7f] 像素占位按行来', b.els.pixelId.placeholder, '表里有多个像素，留空＝按每行的来');
  });
});

T('[7g] planHint 说清多语言位与体检问题', function () {
  const b = mkEnv({
    readExport: () => Promise.resolve({ noIds: true, headers: [], rows: [] }),
  });
  b.els.fileInput.files = [{ name: 'b.xlsx' }];
  return drive(b.els.fileInput.fire('change')).then(function () {
    has('[7g] 说了多语言位', b.els.planHint.textContent, '1 条广告带多个语言位');
    /* 2.7.33：摘要从「体检发现 N 条要处理的问题」改成「先回答能不能跑」。
       夹具那条「缺落地页」不命中 block 正则（真实文案是「没有落地链接…」，那个命中），
       所以结论落在「可以建，N 条要留意」。 */
    has('[7g] 先回答能不能跑', b.els.planHint.textContent, '可以建');
    has('[7g] 再说有几条要留意', b.els.planHint.textContent, '1 条要留意');
    eq('[7g] 体检结果传下去了', b.calls.planIssues[0], ['缺落地页']);
  });
});

/* ---------- [7h] 拖放导入 ---------- */

/* 拖放事件对象：真事件有 preventDefault / stopPropagation，
   少了这两个，拖进来浏览器会把 popup 导航走（用户看到的就是「拖进去建不了」） */
function dragEv(files) {
  const hit = [];
  return {
    dataTransfer: files === null ? null : { files: files || [] },
    preventDefault: () => hit.push('prevent'),
    stopPropagation: () => hit.push('stop'),
    hit: hit,
  };
}

T('[7h] 拖文件到投放区走同一条读表路径', function () {
  const b = mkEnv();
  const ev = dragEv([{ name: 'a.xlsx' }]);
  return drive(b.dz.fire('drop', ev)).then(function () {
    eq('[7h] 读了那个文件', (b.calls.readExport[0] || {}).name, 'a.xlsx');
    eq('[7h] 拦掉了默认动作', ev.hit.indexOf('prevent') >= 0, true);
    eq('[7h] 也没让事件冒泡出去', ev.hit.indexOf('stop') >= 0, true);
  });
});

T('[7h2] 拖进来时投放区高亮，松手后恢复', function () {
  const b = mkEnv();
  return b.dz.fire('dragenter', dragEv([]))
    .then(function () {
      eq('[7h2] 拖到上面加 over', b.dz.classList.contains('over'), true);
      return b.dz.fire('dragleave', dragEv([]));
    })
    .then(function () { eq('[7h2] 拖走就撤掉', b.dz.classList.contains('over'), false); });
});

T('[7h3] 松手后一定撤掉高亮（不管是成功还是没文件）', function () {
  const b = mkEnv();
  return b.dz.fire('dragover', dragEv([]))
    .then(function () {
      eq('[7h3] 先亮起来', b.dz.classList.contains('over'), true);
      return b.dz.fire('drop', dragEv([]));
    })
    .then(function () {
      eq('[7h3] 没文件也灭掉', b.dz.classList.contains('over'), false);
      eq('[7h3] 没文件不读表', b.calls.readExport.length, 0);
    });
});

T('[7h4] dataTransfer 缺失时不炸（有些拖拽源不给 files）', function () {
  const b = mkEnv();
  return drive(b.dz.fire('drop', dragEv(null))).then(function () {
    eq('[7h4] 不读表', b.calls.readExport.length, 0);
    eq('[7h4] 也没进下一步', b.calls.setStage.length, 0);
  });
});

T('[7h5] 拖进来的读表失败也走同一条错误路径', function () {
  const b = mkEnv({ readExport: () => Promise.reject(new Error('这个 xlsx 读不动')) });
  return drive(b.dz.fire('drop', dragEv([{ name: 'a.xlsx' }]))).then(function () {
    eq('[7h5] fileHint 写原因', b.els.fileHint.textContent, '这个 xlsx 读不动');
    eq('[7h5] 弹了 toast', b.calls.toast[0][0], '这个 xlsx 读不动');
  });
});

/* ---------- [7i] 点选与拖放共用同一个入口（源码守护） ---------- */

T('[7i] 点选和拖放都走 handleImportFile，不许各写一套', function () {
  /* 两套实现必然往两个方向漂：拖放那边忘了读 xlsx、点选那边忘了清 value。
     共用一个函数，改一处两边都生效。 */
  has('[7i] 有共用的 handleImportFile', SRC, 'async function handleImportFile(');
  has('[7i] 点选那侧调它', SRC, 'await handleImportFile(e.target.files && e.target.files[0]);');
  has('[7i] 拖放那侧也调它', SRC, 'await handleImportFile(f);');
  has('[7i] 拖完清 value，同一个文件能再选', SRC, "e.target.value = '';");
  has('[7i] dragover 一定要 preventDefault', SRC, "['dragenter', 'dragover'].forEach");
  has('[7i] 拖到区外也不让浏览器导航走', SRC, "document.addEventListener('dragover', (e) => e.preventDefault());");
  has('[7i] 落在面板别处也当导入', SRC, "document.addEventListener('drop', async (e) => {");
});

/* ---------- [7j] 找执行体只查一遍（源码守护） ----------
   导入时 loadAdvertisers / loadPages / loadPixels 三条链各自都会 findWorker(true)，
   而一次 findWorker(true) 要 chrome.tabs.query 三遍再串行 ping。实测 44 个标签页时
   单次 1~8ms 不算致命，但三条同时开就是三倍，而且第二个还在路上时第一个的结果白扔。
   所以拆成 findWorker（闸门，带单飞）+ findWorker0（真正去查）。 */
T('[7j] 找执行体的单飞闸门', function () {
  has('[7j] 拆出了真正去查的那段', SRC, 'async function findWorker0(');
  has('[7j] 单飞变量在', SRC, 'let workerFinding = null;');
  has('[7j] 在途时后来者复用同一个 Promise', SRC, 'if (workerFinding) return workerFinding;');
  has('[7j] 结束后一定要清掉，否则失败会被永久缓存', SRC, 'workerFinding = null;');
  ok('[7j] 清空写在 finally 里（成功失败都清）',
    /try\s*\{\s*\n\s*return await workerFinding;\s*\n\s*\}\s*finally\s*\{\s*\n\s*workerFinding = null;/.test(SRC),
    '没找到 try/finally 包裹');
  ok('[7j] 已经有 id 且没 force 就直接用，不再查',
    /if \(workerTabId && !force\) return workerTabId;/.test(SRC));
  return Promise.resolve();
});

/* ---------- [8] 下拉与输入 ---------- */

T('[8] 主页下拉选中后写进 pageId', function () {
  const b = mkEnv();
  b.els.pageSel.value = '  p9  ';
  return drive(b.els.pageSel.fire('change')).then(function () {
    eq('[8] 写进去并 trim', b.els.pageId.value, 'p9');
  });
});

T('[8b] 主页下拉清空时不动 pageId', function () {
  const b = mkEnv();
  b.els.pageId.value = 'keep';
  b.els.pageSel.value = '';
  return drive(b.els.pageSel.fire('change')).then(function () {
    eq('[8b] pageId 保持原样', b.els.pageId.value, 'keep');
  });
});

T('[8c] 手改公示身份会清掉候选下拉', function () {
  const b = mkEnv();
  b.els.advSel.value = 'old';
  return drive(b.els.beneficiary.fire('input')).then(function () {
    eq('[8c] 受益方输入清掉 advSel', b.els.advSel.value, '');
    b.els.advSel.value = 'old2';
    return drive(b.els.payer.fire('input'));
  }).then(function () {
    eq('[8c] 付款方输入也清掉', b.els.advSel.value, '');
  });
});

T('[8d] 候选下拉变化会应用选择', function () {
  const b = mkEnv();
  return drive(b.els.advSel.fire('change')).then(function () {
    eq('[8d] 调了 applyAdvertiserSelection', b.calls.advApply, 1);
  });
});

/* ---------- [9] 停止重建 ---------- */

T('[9] 没在跑的时候点停止什么都不做', function () {
  const b = mkEnv();
  b.mod.set('rebuildBusy', false);
  return drive(b.els.rbStop.fire('click')).then(function () {
    eq('[9] 没发停止请求', b.calls.stopRebuild, 0);
    eq('[9] 没置批量停止', b.mod.dump().batchStop, false);
  });
});

T('[9b] 在跑的时候点停止：置批量停止 + 发请求 + 提示', function () {
  const b = mkEnv();
  b.mod.set('rebuildBusy', true);
  return drive(b.els.rbStop.fire('click')).then(function () {
    eq('[9b] 置了批量停止', b.mod.dump().batchStop, true);
    eq('[9b] 发了停止请求', b.calls.stopRebuild, 1);
    has('[9b] 提示说清已建好的会保留', b.els.rbStat.textContent, '已建好的会保留');
  });
});

T('[9c] 按钮已禁用时不再发请求', function () {
  const b = mkEnv();
  b.mod.set('rebuildBusy', true);
  b.els.rbStop.disabled = true;
  return drive(b.els.rbStop.fire('click')).then(function () {
    eq('[9c] 没发请求', b.calls.stopRebuild, 0);
  });
});

T('[9d] 停止请求失败要弹错', function () {
  const b = mkEnv({ stopRebuild: () => Promise.reject(new Error('后台没响应')) });
  b.mod.set('rebuildBusy', true);
  return drive(b.els.rbStop.fire('click')).then(() => new Promise((r) => setImmediate(r))).then(function () {
    const t = b.calls.toast;
    eq('[9d] 弹了错', t.length, 1);
    has('[9d] 带原始原因', t[0][0], '后台没响应');
    eq('[9d] 类型是 err', t[0][1], 'err');
  });
});

/* ---------- 跑 ---------- */

(async function () {
  for (const [name, fn] of tests) {
    let threw = null;
    try {
      await fn();
    } catch (e) {
      threw = e;
      fails.push(name + ' 崩了：' + ((e && e.message) || e));
    }
    if (threw) continue;
  }
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('\n✗ 弹窗接线：' + fails.length + ' 项失败');
    process.exitCode = 1;
    return;
  }
  console.log('\n✓ 弹窗接线全部通过（' + pass + ' 项）');
})();
