// ui/shell.js 与 ui/panel.js 的十个函数。
// 这两个文件是顶层脚本（一加载就跑 document.querySelectorAll / addEventListener），
// 所以只能切函数出来在沙箱里跑，常量也要从源码切（手抄会漂）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SHELL = fs.readFileSync(path.join(ROOT, 'ui', 'shell.js'), 'utf8');
const PANEL = fs.readFileSync(path.join(ROOT, 'ui', 'panel.js'), 'utf8');

const fails = [];
process.on('exit', () => {
  if (fails.length) {
    console.log('  ✗ ' + fails.length + ' 条失败');
    process.exitCode = 1;
  }
});

function ok(label, cond, got) {
  if (cond) console.log('  ✓ ' + label);
  else {
    fails.push(label);
    console.log('  ✗ ' + label + (got === undefined ? '' : ' → ' + JSON.stringify(got)));
  }
}
function eq(label, a, b) {
  ok(label + (a === b ? '' : '：期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)), a === b, a);
}
function has(label, s, sub) {
  ok(label, String(s).indexOf(sub) >= 0, s);
}

// 从 sig 起按花括号配平切一个函数
function sliceFn(src, sig) {
  const i = src.indexOf(sig);
  if (i < 0) throw new Error('找不到：' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('括号没配平：' + sig);
}

// 切单行声明（`const X = 'y';`），按分号收尾，不信行号
function sliceLine(src, head) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('找不到：' + head);
  const j = src.indexOf(';', i);
  if (j < 0) throw new Error('找不到分号：' + head);
  return src.slice(i, j + 1);
}

// 切 Object.freeze({...}) 这种声明，到 `});` 为止
function sliceConst(src, head, tail) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('找不到：' + head);
  const j = src.indexOf(tail, i);
  if (j < 0) throw new Error('找不到结尾：' + tail);
  return src.slice(i, j + tail.length);
}

/* 这三个必须从源码里切，不能手抄。
   手抄过一次 `const C_KEY = "const STORAGE_KEY = 'ui.last';"`，
   于是 `eq('存盘键名', STORAGE_KEY, 'ui.last')` 比的是自己写的字面量和自己的字面量——
   把 shell.js 改成 `ui.broken` 照样全绿。那不是测试，那是自问自答。 */
const C_MODULES = sliceConst(SHELL, 'const MODULES = Object.freeze({', '\n});');
const C_MODULE_IDS = "const MODULE_IDS = Object.freeze(Object.keys(MODULES));";
const C_DEFAULT = sliceLine(SHELL, 'const DEFAULT_MODULE =');
const C_KEY = sliceLine(SHELL, 'const STORAGE_KEY =');
const C_PANELS = sliceConst(PANEL, 'const PANELS = Object.freeze({', '\n});');
const C_PANEL_ORDER = "const PANEL_ORDER = Object.freeze(Object.keys(PANELS));";

function mkClass() {
  const set = new Set();
  return {
    _set: set,
    add(...xs) {
      xs.forEach((x) => set.add(x));
    },
    remove(...xs) {
      xs.forEach((x) => set.delete(x));
    },
    contains(x) {
      return set.has(x);
    },
    toggle(x, on) {
      if (on === undefined) {
        if (set.has(x)) set.delete(x);
        else set.add(x);
      } else if (on) set.add(x);
      else set.delete(x);
    },
  };
}

function mkTab(id) {
  return {
    dataset: { module: id },
    classList: mkClass(),
    attrs: {},
    tabIndex: -1,
    focused: 0,
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    focus() {
      this.focused++;
    },
  };
}

function mkPanelTab(id) {
  return {
    dataset: { panel: id },
    classList: mkClass(),
    attrs: {},
    tabIndex: -1,
    focused: 0,
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    focus() {
      this.focused++;
    },
  };
}

const FN_IS = sliceFn(SHELL, 'function isModuleId(value) {');
const C_ALIAS = sliceConst(SHELL, 'const LEGACY_MODULE_ALIAS = Object.freeze({', '\n});');
const FN_NORM = sliceFn(SHELL, 'function normalizeModuleId(value) {');
const FN_SETLOAD = sliceFn(SHELL, 'function setLoadState(state) {');
const FN_UPDATETABS = sliceFn(SHELL, 'function updateTabs(moduleId) {');
const FN_BEGIN = sliceFn(SHELL, 'function beginNavigation(moduleId, forceReload = false) {');
const FN_SELECT = sliceFn(SHELL, 'function selectModule(value, persist = true) {');
const FN_FALLBACK = sliceFn(SHELL, 'function openPanelFallback() {');
const FN_ABOUT = sliceFn(SHELL, 'function openAbout() {');

const FN_ISPANEL = sliceFn(PANEL, 'function isPanelId(value) {');
const FN_SETPSTATE = sliceFn(PANEL, 'function setPanelState(state) {');
const FN_UPPANELTABS = sliceFn(PANEL, 'function updatePanelTabs(panelId) {');
const FN_SHOWPANEL = sliceFn(PANEL, 'function showPanel(panelId) {');
const FN_APPLY_PENDING = sliceFn(PANEL, 'function applyPendingPanel() {');
const C_PENDING_KEY = sliceConst(PANEL, "const PENDING_PANEL_KEY = '", "';");

const BODY_SHELL =
  'var MODULES = __MODULES;\n' +
  'var MODULE_IDS = __MODULE_IDS;\n' +
  'var DEFAULT_MODULE = __DEFAULT;\n' +
  'var STORAGE_KEY = __KEY;\n' +
  C_ALIAS + '\n' +
  'var tabs = __tabs;\n' +
  'var loading = __loading;\n' +
  'var loadError = __loadError;\n' +
  'var frameHost = __frameHost;\n' +
  'var frames = __frames;\n' +
  'var chrome = __chrome;\n' +
  'var window = __win;\n' +
  'var activeModule = "m01";\n' +
  FN_NORM + '\n' + FN_IS + '\n' + FN_SETLOAD + '\n' + FN_UPDATETABS + '\n' + FN_BEGIN + '\n' + FN_SELECT + '\n' + FN_FALLBACK + '\n' + FN_ABOUT + '\n' +
  'return { isModuleId, normalizeModuleId, setLoadState, updateTabs, beginNavigation, selectModule, openPanelFallback, openAbout,' +
  ' getActive: () => activeModule, setActive: (v) => { activeModule = v; } };';

const BODY_PANEL =
  'var chrome = __chrome;\n' +
  'var PANELS = __PANELS;\n' +
  'var PANEL_ORDER = __PANEL_ORDER;\n' +
  'var panelTabs = __panelTabs;\n' +
  'var panelLoading = __panelLoading;\n' +
  'var panelError = __panelError;\n' +
  'var frames = __frames;\n' +
  'var activePanel = "exporter";\n' +
  FN_ISPANEL + '\n' + FN_SETPSTATE + '\n' + FN_UPPANELTABS + '\n' + FN_SHOWPANEL + '\n' +
  C_PENDING_KEY + '\n' + FN_APPLY_PENDING + '\n' +
  'return { isPanelId, setPanelState, updatePanelTabs, showPanel, applyPendingPanel,' +
  ' getActive: () => activePanel, setActive: (v) => { activePanel = v; } };';

const MODULES = new Function(C_MODULES + '\nreturn MODULES;')();
const MODULE_IDS = new Function(C_MODULES + '\n' + C_MODULE_IDS + '\nreturn MODULE_IDS;')();
const PANELS = new Function(C_PANELS + '\nreturn PANELS;')();
const PANEL_ORDER = new Function(C_PANELS + '\n' + C_PANEL_ORDER + '\nreturn PANEL_ORDER;')();
const DEFAULT_MODULE = new Function(C_DEFAULT + '\nreturn DEFAULT_MODULE;')();
const STORAGE_KEY = new Function(C_KEY + '\nreturn STORAGE_KEY;')();

function bootShell(o) {
  const opts = o || {};
  const els = {
    tabs: opts.tabs || MODULE_IDS.map(mkTab),
    loading: opts.loading || { classList: mkClass() },
    loadError: opts.loadError || { classList: mkClass() },
    frameHost: 'frameHost' in opts ? opts.frameHost : { classList: mkClass() },
  };
  const calls = { show: [], stores: [], gets: [], creates: [], opens: [] };
  // frames.active 默认 false：iframe 还没 show 过之前它就是假的
  const frames = {
    active: 'active' in opts ? opts.active : false,
    show(...a) {
      calls.show.push(a);
      if (opts.onShow) opts.onShow();
    },
  };
  const chrome = {
    storage: {
      local: {
        set(v, cb) {
          calls.stores.push(v);
          if (cb) cb();
        },
        get(k, cb) {
          calls.gets.push(k);
          if (cb) cb({});
        },
      },
    },
    runtime: {
      lastError: null,
      getURL: (p) => 'chrome-extension://abc/' + p,
    },
    tabs: {
      create(v) {
        calls.creates.push(v);
        if (opts.createThrows) throw new Error('没有 tabs 权限');
      },
    },
  };
  const win = {
    open(...a) {
      calls.opens.push(a);
    },
  };
  const fn = new Function('__MODULES', '__MODULE_IDS', '__DEFAULT', '__KEY', '__tabs', '__loading', '__loadError',
    '__frameHost', '__frames', '__chrome', '__win', BODY_SHELL);
  const mod = fn(MODULES, MODULE_IDS, DEFAULT_MODULE, STORAGE_KEY, els.tabs, els.loading, els.loadError,
    els.frameHost, frames, chrome, win);
  return { mod, els, calls, frames, chrome, win };
}

function bootPanel(o) {
  const opts = o || {};
  const els = {
    tabs: opts.tabs || PANEL_ORDER.map(mkPanelTab),
    loading: opts.loading || { classList: mkClass() },
    error: opts.error || { classList: mkClass() },
  };
  const calls = { show: [] };
  const frames = {
    show(...a) {
      calls.show.push(a);
    },
  };
  /* applyPendingPanel 要碰 chrome.storage.session：默认给一个「什么都没存」的桩，
     单独测它的用例用 opts.chrome 换成自己那份。 */
  const chrome = 'chrome' in opts ? opts.chrome : {
    runtime: { lastError: null },
    storage: { session: { get(k, cb) { if (cb) cb({}); }, remove(k, cb) { if (cb) cb(); } } },
  };
  const fn = new Function('__PANELS', '__PANEL_ORDER', '__panelTabs', '__panelLoading', '__panelError', '__frames', '__chrome', BODY_PANEL);
  const mod = fn(PANELS, PANEL_ORDER, els.tabs, els.loading, els.error, frames, chrome);
  return { mod, els, calls, frames, chrome };
}

// ── 常量本身 ──────────────────────────────────────────────
console.log('\n[0] 模块表');
eq('六个模块（素材/视频/下载已合并成一个 hub）', MODULE_IDS.length, 6);
eq('顺序固定（m01 打头）', MODULE_IDS[0], 'm01');
eq('默认模块 m01', DEFAULT_MODULE, 'm01');
eq('存盘键名', STORAGE_KEY, 'ui.last');
eq('m06 指向 06 弹窗', MODULES.m06.src, '../06/popup.html');
eq('m06 标题', MODULES.m06.title, '上户与巡检');
/* 侧边栏比弹窗多一个 about：关于页在侧边栏里是被 iframe 装进来的一个面板，
   在弹窗里则是 chrome.tabs.create 另开标签页（弹窗太窄、失焦就关，装不下）。
   所以 TWO 边的数量本来就不同，别把这里的数字改成和上面一样。 */
eq('侧边栏七个面板（下载三页合并 + 关于）', PANEL_ORDER.length, 7);
eq('面板默认第一个是导出器', PANEL_ORDER[0], 'exporter');
eq('面板 m07 叫 battery', PANELS.billing.src, '../07/popup.html');
eq('面板最后的关于页指向 about.html', PANELS.about.src, 'about.html');

// ── shell：isModuleId ───────────────────────────────────
console.log('\n[1] isModuleId');
{
  const b = bootShell();
  ok('认得 m01', b.mod.isModuleId('m01') === true);
  ok('认得 hub', b.mod.isModuleId('hub') === true);
  /* 三个老 id 不再是独立模块（没有自己的页面），但仍然是「能选的目标」——
     它们会被 normalize 收到 hub 上，老存档因此不会失效。 */
  eq('center 没有独立页面了', MODULES.center, undefined);
  eq('m03 没有独立页面了', MODULES.m03, undefined);
  eq('m04 没有独立页面了', MODULES.m04, undefined);
  ok('老 id center 仍然能选（映射到 hub）', b.mod.isModuleId('center') === true);
  ok('老 id m03 仍然能选（映射到 hub）', b.mod.isModuleId('m03') === true);
  ok('老 id m04 仍然能选（映射到 hub）', b.mod.isModuleId('m04') === true);
  ok('不认 m99', b.mod.isModuleId('m99') === false);
  ok('不认空串', b.mod.isModuleId('') === false);
  ok('不认 null', b.mod.isModuleId(null) === false);
  ok('不认数字', b.mod.isModuleId(1) === false);
  ok('不认对象', b.mod.isModuleId({ m01: 1 }) === false);
  // hasOwnProperty 的意义：原型链上的名字不能当模块名
  ok('不认原型链上的 toString', b.mod.isModuleId('toString') === false);
  ok('不认原型链上的 constructor', b.mod.isModuleId('constructor') === false);
  ok('不认 __proto__', b.mod.isModuleId('__proto__') === false);
  ok('不认 valueOf', b.mod.isModuleId('valueOf') === false);
  ok('大小写敏感', b.mod.isModuleId('M01') === false);
}

// ── shell：normalizeModuleId（老存档迁移）───────────────
console.log('\n[1b] normalizeModuleId');
{
  const b = bootShell();
  eq('m01 原样返回', b.mod.normalizeModuleId('m01'), 'm01');
  eq('hub 原样返回', b.mod.normalizeModuleId('hub'), 'hub');
  // 上次停在「素材/视频/下载」的人，打开后不该莫名跳回导出器
  eq('m03 并到 hub', b.mod.normalizeModuleId('m03'), 'hub');
  eq('m04 并到 hub', b.mod.normalizeModuleId('m04'), 'hub');
  eq('center 并到 hub', b.mod.normalizeModuleId('center'), 'hub');
  eq('不认识的给空串（交给调用方回落默认）', b.mod.normalizeModuleId('m99'), '');
  eq('null 给空串', b.mod.normalizeModuleId(null), '');
  eq('原型链上的名字不算兜底映射', b.mod.normalizeModuleId('toString'), '');
}

// ── shell：setLoadState ─────────────────────────────────
console.log('\n[2] setLoadState');
{
  const b = bootShell();
  b.mod.setLoadState('loading');
  ok('loading 时露 loading', !b.els.loading.classList.contains('hidden'));
  ok('loading 时藏 error', b.els.loadError.classList.contains('hidden'));
  b.mod.setLoadState('error');
  ok('error 时藏 loading', b.els.loading.classList.contains('hidden'));
  ok('error 时露 error', !b.els.loadError.classList.contains('hidden'));
  b.mod.setLoadState('ready');
  ok('ready 时两个都藏（loading）', b.els.loading.classList.contains('hidden'));
  ok('ready 时两个都藏（error）', b.els.loadError.classList.contains('hidden'));
  b.mod.setLoadState('loading');
  ok('能来回切（loading 回来）', !b.els.loading.classList.contains('hidden'));
}

// ── shell：updateTabs ───────────────────────────────────
console.log('\n[3] updateTabs');
{
  const b = bootShell();
  b.mod.updateTabs('m06');
  const tabs = b.els.tabs;
  const m06 = tabs.find((t) => t.dataset.module === 'm06');
  const m01 = tabs.find((t) => t.dataset.module === 'm01');
  ok('m06 加 active', m06.classList.contains('active'));
  ok('m01 没有 active', !m01.classList.contains('active'));
  eq('m06 aria-selected true', m06.attrs['aria-selected'], 'true');
  eq('m01 aria-selected false', m01.attrs['aria-selected'], 'false');
  eq('m06 tabIndex 0', m06.tabIndex, 0);
  eq('m01 tabIndex -1', m01.tabIndex, -1);
  ok('选了别的先摘掉旧的 active', (() => {
    b.mod.updateTabs('m07');
    return !m06.classList.contains('active') && tabs.find((t) => t.dataset.module === 'm07').classList.contains('active');
  })());
  // 400 宽：所有模块都不需要横向拖
  b.els.frameHost.classList.add('wide');
  b.mod.updateTabs('m01');
  ok('frameHost 的 wide 被摘掉', !b.els.frameHost.classList.contains('wide'));
  const b2 = bootShell({ frameHost: null });
  let threw = null;
  try {
    b2.mod.updateTabs('m01');
  } catch (e) {
    threw = e;
  }
  ok('没有 frameHost 也不抛', threw === null, threw && threw.message);
}

// ── shell：beginNavigation ──────────────────────────────
console.log('\n[4] beginNavigation');
{
  const b = bootShell();
  b.mod.beginNavigation('m06');
  eq('activeModule 跟着变', b.mod.getActive(), 'm06');
  eq('show 调一次', b.calls.show.length, 1);
  eq('show 的 src', b.calls.show[0][0], '../06/popup.html');
  eq('show 的 title', b.calls.show[0][1], '上户与巡检');
  eq('默认不强制重载', b.calls.show[0][2], false);
  b.mod.beginNavigation('m07', true);
  eq('forceReload 透传', b.calls.show[1][2], true);
  // 认不出的回落默认模块，而不是抛错或留空
  b.mod.beginNavigation('nope');
  eq('认不出回落 m01（active）', b.mod.getActive(), 'm01');
  eq('认不出回落 m01（src）', b.calls.show[2][0], '../01/workbench.html');
  b.mod.beginNavigation(undefined);
  eq('undefined 也回落', b.mod.getActive(), 'm01');
}

// ── shell：selectModule ─────────────────────────────────
console.log('\n[5] selectModule');
{
  const b = bootShell({ active: true });
  b.mod.selectModule('m06');
  eq('换模块要走 show', b.calls.show.length, 1);
  eq('换模块要存盘', b.calls.stores.length, 1);
  eq('存的是当前模块', b.calls.stores[0]['ui.last'], 'm06');
  // 已经在同一个模块、frame 也活着 → 只刷 tab，不重载 iframe
  b.mod.selectModule('m06');
  eq('同模块不重载', b.calls.show.length, 1);
  eq('同模块不重复存盘', b.calls.stores.length, 1);
  // persist=false（启动恢复）→ 不写盘
  const b2 = bootShell();
  b2.mod.selectModule('m07', false);
  eq('persist=false 也导航', b2.calls.show.length, 1);
  eq('persist=false 不写盘', b2.calls.stores.length, 0);
  // 认不出的值 → 回落默认模块
  const b3 = bootShell();
  b3.mod.selectModule('nope');
  eq('认不出存成 m01', b3.calls.stores[0]['ui.last'], 'm01');
  // frame 还没起来时，同模块也要重新导航（否则白屏）
  const b4 = bootShell({ active: false });
  b4.mod.selectModule('m01');
  eq('frame 没起来时同模块也要导航', b4.calls.show.length, 1);
  // storage.set 的 lastError 要读一下，不然 Chrome 会打未捕获的错
  const b5 = bootShell();
  b5.mod.selectModule('m06');
  eq('存盘回调跑过了', b5.calls.stores.length, 1);
}

// ── shell：openPanelFallback ────────────────────────────
console.log('\n[6] openPanelFallback');
{
  const b = bootShell();
  b.mod.openPanelFallback();
  eq('开标签页一次', b.calls.creates.length, 1);
  eq('地址走 runtime.getURL', b.calls.creates[0].url, 'chrome-extension://abc/ui/panel.html');
  eq('成功时不走 window.open', b.calls.opens.length, 0);
  const b2 = bootShell({ createThrows: true });
  let threw = null;
  try {
    b2.mod.openPanelFallback();
  } catch (e) {
    threw = e;
  }
  ok('开标签页失败不往外抛', threw === null, threw && threw.message);
  eq('失败回落 window.open', b2.calls.opens.length, 1);
  eq('回落用相对地址', b2.calls.opens[0][0], 'panel.html');
  eq('回落新窗口', b2.calls.opens[0][1], '_blank');
}

// ── shell：openAbout ───────────────────────────────────
/* 关于页走 tabs.create 而不是在弹窗里叠 iframe——弹窗一失焦就关，装不下。
   这里守两件事：地址落在 ui/about.html；开标签页失败时退回 window.open 而不是抛。 */
console.log('\n[6.1] openAbout');
{
  const b = bootShell();
  b.mod.openAbout();
  eq('开标签页一次', b.calls.creates.length, 1);
  eq('地址指向关于页', b.calls.creates[0].url, 'chrome-extension://abc/ui/about.html');
  eq('成功时不走 window.open', b.calls.opens.length, 0);

  const b2 = bootShell({ createThrows: true });
  let threw = null;
  try {
    b2.mod.openAbout();
  } catch (e) {
    threw = e;
  }
  ok('开标签页失败不往外抛', threw === null, threw && threw.message);
  eq('失败回落 window.open', b2.calls.opens.length, 1);
  eq('回落用完整地址', b2.calls.opens[0][0], 'chrome-extension://abc/ui/about.html');
  eq('回落新窗口', b2.calls.opens[0][1], '_blank');
}

// ── panel：isPanelId ───────────────────────────────────
console.log('\n[7] panel 的 isPanelId');
{
  const b = bootPanel();
  ok('认得 exporter', b.mod.isPanelId('exporter') === true);
  ok('认得 tabs', b.mod.isPanelId('tabs') === true);
  ok('不认 m01（模块名不是面板名）', b.mod.isPanelId('m01') === false);
  ok('不认空串', b.mod.isPanelId('') === false);
  ok('不认原型链上的 toString', b.mod.isPanelId('toString') === false);
  ok('不认 null', b.mod.isPanelId(null) === false);
}

// ── panel：setPanelState ───────────────────────────────
console.log('\n[8] panel 的 setPanelState');
{
  const b = bootPanel();
  b.mod.setPanelState('loading');
  ok('loading 时露', !b.els.loading.classList.contains('hidden'));
  ok('loading 时藏错误', b.els.error.classList.contains('hidden'));
  b.mod.setPanelState('error');
  ok('error 时藏 loading', b.els.loading.classList.contains('hidden'));
  ok('error 时露错误', !b.els.error.classList.contains('hidden'));
  b.mod.setPanelState('');
  ok('其它值两个都藏', b.els.loading.classList.contains('hidden') && b.els.error.classList.contains('hidden'));
}

// ── panel：updatePanelTabs ─────────────────────────────
console.log('\n[9] panel 的 updatePanelTabs');
{
  const b = bootPanel();
  b.mod.updatePanelTabs('ops');
  const ops = b.els.tabs.find((t) => t.dataset.panel === 'ops');
  const exp = b.els.tabs.find((t) => t.dataset.panel === 'exporter');
  ok('ops 加 active', ops.classList.contains('active'));
  ok('exporter 摘掉 active', !exp.classList.contains('active'));
  eq('ops aria-selected true', ops.attrs['aria-selected'], 'true');
  eq('exporter aria-selected false', exp.attrs['aria-selected'], 'false');
  eq('ops tabIndex 0', ops.tabIndex, 0);
  eq('exporter tabIndex -1', exp.tabIndex, -1);
  // 侧边栏 400 宽是固定布局，这里没有 frameHost 可摘 wide
  ok('updatePanelTabs 不碰 wide', FN_UPPANELTABS.indexOf("'wide'") < 0);
}

// ── panel：showPanel ───────────────────────────────────
console.log('\n[10] panel 的 showPanel');
{
  const b = bootPanel();
  b.mod.showPanel('hub');
  eq('activePanel 跟着变', b.mod.getActive(), 'hub');
  eq('show 调一次', b.calls.show.length, 1);
  eq('show 的 src', b.calls.show[0][0], 'download-hub.html');
  eq('show 的 title', b.calls.show[0][1], '下载');
  // 老的面板 id 已经不存在：调它不该换帧，也不该崩
  const beforeOld = b.calls.show.length;
  b.mod.showPanel('center');
  eq('老 id center 不再能选', b.calls.show.length, beforeOld);
  // 只有两个实参 —— 面板没有强制重载
  eq('面板不带 forceReload', b.calls.show[0].length, 2);
  // 认不出的 id 直接不干活，也不报错
  const before = b.calls.show.length;
  let threw = null;
  try {
    b.mod.showPanel('nope');
  } catch (e) {
    threw = e;
  }
  ok('认不出不抛', threw === null, threw && threw.message);
  eq('认不出不换帧', b.calls.show.length, before);
  eq('认不出不改 activePanel', b.mod.getActive(), 'hub');
  b.mod.showPanel(undefined);
  eq('undefined 也不换帧', b.calls.show.length, before);
}

// ── panel：applyPendingPanel（右键「打开素材面板」的落点）────
console.log('\n[10b] panel 的 applyPendingPanel');
{
  /* 造一份最小 chrome.storage.session：记下读过什么、删过什么。 */
  const mk = (stored) => {
    const got = [];
    const removed = [];
    return {
      got,
      removed,
      runtime: { lastError: null },
      storage: {
        session: {
          get(k, cb) { got.push(k); cb(stored); },
          remove(k, cb) { removed.push(k); if (cb) cb(); },
        },
      },
    };
  };

  // 存了 hub：要切过去，而且读完立刻删
  {
    const c = mk({ 'ui.pendingPanel': 'hub' });
    const b = bootPanel({ chrome: c });
    b.mod.applyPendingPanel();
    eq('读的是约定的键', c.got[0], 'ui.pendingPanel');
    eq('存了 hub 就切到 hub', b.mod.getActive(), 'hub');
    eq('切到的是下载页', b.calls.show[0] && b.calls.show[0][0], 'download-hub.html');
    eq('读完就删（一次性）', c.removed[0], 'ui.pendingPanel');
  }

  // 什么都没存：停在导出器，也不去删
  {
    const c = mk({});
    const b = bootPanel({ chrome: c });
    b.mod.applyPendingPanel();
    eq('没存就停在导出器', b.mod.getActive(), 'exporter');
    eq('没存不换帧', b.calls.show.length, 0);
    eq('没存不删任何东西', c.removed.length, 0);
  }

  // 存了认不出的值：既不切也不删（删了等于替用户吃掉一条看不懂的指令）
  {
    const c = mk({ 'ui.pendingPanel': 'nope' });
    const b = bootPanel({ chrome: c });
    b.mod.applyPendingPanel();
    eq('认不出的值不换帧', b.calls.show.length, 0);
    eq('认不出的值不改 activePanel', b.mod.getActive(), 'exporter');
    eq('认不出的值不删', c.removed.length, 0);
  }

  // 原型链上的名字不能混进来（和 isPanelId 的守卫一致）
  {
    const c = mk({ 'ui.pendingPanel': 'toString' });
    const b = bootPanel({ chrome: c });
    b.mod.applyPendingPanel();
    eq('原型链名字不当面板名', b.mod.getActive(), 'exporter');
  }

  // storage 读了报错（隐私模式 / 权限被收）：停在导出器，不抛
  {
    const c = mk({});
    c.storage.session.get = (k, cb) => { c.runtime.lastError = { message: 'nope' }; cb({ 'ui.pendingPanel': 'hub' }); };
    const b = bootPanel({ chrome: c });
    let threw = null;
    try { b.mod.applyPendingPanel(); } catch (e) { threw = e; }
    ok('读盘报错不抛', threw === null, threw && threw.message);
    eq('读盘报错时停在导出器', b.mod.getActive(), 'exporter');
  }

  // 压根没有 storage.session（老环境）：try/catch 兜住，页面照常用
  {
    const b = bootPanel({ chrome: { runtime: { lastError: null }, storage: {} } });
    let threw = null;
    try { b.mod.applyPendingPanel(); } catch (e) { threw = e; }
    ok('没有 session 存储也不抛', threw === null, threw && threw.message);
    eq('没有 session 存储时停在导出器', b.mod.getActive(), 'exporter');
  }
}

// ── 守护 ───────────────────────────────────────────────
console.log('\n[11] 守护');
{
  has('shell 有模块表', SHELL, 'const MODULES = Object.freeze({');
  has('shell 的默认模块是 m01', SHELL, "const DEFAULT_MODULE = 'm01';");
  has('shell 用 hasOwnProperty 判模块名', SHELL, 'Object.prototype.hasOwnProperty.call(MODULES, value)');
  has('shell 的 updateTabs 会摘 wide', SHELL, "if (frameHost) frameHost.classList.remove('wide');");
  has('shell 同模块且 frame 活着就早退', SHELL, 'if (moduleId === activeModule && frames.active) {');
  has('shell 存盘回调里读 lastError', SHELL, 'void chrome.runtime.lastError;');
  has('shell 面板回落先开标签页', SHELL, "chrome.tabs.create({ url: chrome.runtime.getURL('ui/panel.html') });");
  has('shell 回落用 window.open', SHELL, "window.open('panel.html', '_blank');");
  has('panel 用 hasOwnProperty 判面板名', PANEL, 'Object.prototype.hasOwnProperty.call(PANELS, value)');
  has('panel 的 showPanel 认不出就返回', PANEL, 'if (!isPanelId(panelId)) return;');
  has('panel 启动无条件显示导出器', PANEL, "showPanel('exporter');");
  ok('shell 里没有把 MODULES 写成数组', SHELL.indexOf('const MODULES = Object.freeze({') >= 0 && SHELL.indexOf('const MODULES = [') < 0);
}
