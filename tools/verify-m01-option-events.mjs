/* 2.5.163 bindOptionEvents：高级选项区的所有事件（141 行）。
   这一层的错法全部是「勾了没反应」或「改了要等下一次别的操作才生效」，
   没有一处会抛错、没有一处会写日志。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});
function check(name, got, want) {
  const g = got && got.tagName ? '<' + got.tagName + '>' : JSON.stringify(got);
  const w = want && want.tagName ? '<' + want.tagName + '>' : JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 200)) + ' 里没有 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0, started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}
const FN = sliceBalanced('  function bindOptionEvents() {');

/* ---------- 假时钟 ---------- */
function mkClock() {
  let now = 0;
  let seq = 0;
  const q = [];
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq;
      q.push({ id, at: now + (Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      const i = q.findIndex((x) => x.id === id);
      if (i >= 0) q.splice(i, 1);
    },
    pending: () => q.length,
    tick(ms) {
      now += Number(ms) || 0;
      for (;;) {
        q.sort((a, b) => a.at - b.at || a.id - b.id);
        if (!q.length || q[0].at > now) break;
        const job = q.shift();
        job.fn();
      }
    },
  };
}

/* ---------- 假元素 ---------- */
function mkEl(tag, opts) {
  opts = opts || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    type: opts.type || '',
    value: opts.value === undefined ? '' : opts.value,
    checked: !!opts.checked,
    files: opts.files || null,
    dataset: Object.assign({}, opts.dataset),
    children: [],
    listeners: {},
    _cls: new Set(opts.cls ? String(opts.cls).split(/\s+/).filter(Boolean) : []),
    _text: opts.text || '',
    click() { this.__clicked = (this.__clicked || 0) + 1; },
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    },
    fire(type, ev) {
      const e = Object.assign({ target: this, preventDefault() {}, stopPropagation() {} }, ev);
      return Promise.all((this.listeners[type] || []).map((fn) => fn(e)));
    },
    closest(sel) {
      let cur = this;
      const m = /^([a-z]*)\[([a-z-]+)\]$/.exec(sel);
      while (cur) {
        if (m) {
          const want = m[1] === '' || cur.tagName === m[1].toUpperCase();
          const hasAttr = Object.prototype.hasOwnProperty.call(cur.dataset, m[2].replace(/^data-/, ''));
          if (want && hasAttr) return cur;
        } else if (sel.indexOf('.') === 0) {
          if (cur.classList.contains(sel.slice(1))) return cur;
        } else if (cur.tagName === sel.toUpperCase()) {
          return cur;
        }
        cur = cur.parentEl || null;
      }
      return null;
    },
  };
  el.classList = {
    add: (c) => el._cls.add(c),
    remove: (c) => el._cls.delete(c),
    contains: (c) => el._cls.has(c),
    toggle(c, force) {
      const on = force === undefined ? !el._cls.has(c) : !!force;
      if (on) el._cls.add(c); else el._cls.delete(c);
      return on;
    },
  };
  Object.defineProperty(el, 'className', {
    get() { return Array.from(el._cls).join(' '); },
    set(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v == null ? '' : v); },
  });
  return el;
}

function boot(o) {
  o = o || {};
  const clock = mkClock();
  const calls = {
    saveLast: 0, recompute: 0, reparseAll: 0, renderCopyInfo: 0, syncAdvFolds: 0,
    refreshMediaPool: 0, syncMediaMode: [], setOnlyEmpty: [], loadMediaDir: [],
    pull: 0, diag: 0, capture: 0, presetApply: 0, presetSave: [], presetDelete: 0,
    renderLangOptions: 0, generateCopy: [], openCopySource: 0, toast: [], bindAdvNav: 0,
    clicks: [],
  };

  const ids = ['modeSeg', 'outFormat', 'batchMode', 'batchSize', 'batchSizeRow', 'suffixStyle',
    'optDefault', 'optMedia', 'optOptional', 'optUnique', 'optKeepName', 'optDedupe', 'optProductSet',
    'optCatalog', 'ruleToggle', 'ruleBody', 'advToggle', 'advBody', 'mediaMap', 'mediaPool',
    'mediaMode', 'mediaOnlyEmpty', 'mediaOnlyEmptyB', 'mediaPickDir', 'mediaDir', 'mediaPull',
    'mediaDiag', 'mediaCapture', 'mediaPresetApply', 'mediaPresetSave', 'mediaPresetUpdate',
    'mediaPresetDelete', 'mediaPresetSelect', 'mediaPresetName', 'langPool', 'copyUrls',
    'langReshuffle', 'copyGen', 'copyOpen'];
  const els = {};
  for (const id of ids) {
    const kind = {
      modeSeg: 'div', batchSizeRow: 'div', ruleToggle: 'button', ruleBody: 'div',
      advToggle: 'button', advBody: 'div', optCatalog: 'select', batchMode: 'select',
      batchSize: 'input', outFormat: 'select', suffixStyle: 'select', mediaMap: 'textarea',
      mediaPool: 'textarea', langPool: 'textarea', copyUrls: 'input', mediaMode: 'select',
      mediaPresetSelect: 'select', mediaPresetName: 'input',
    }[id] || 'button';
    els[id] = mkEl(kind);
  }
  els.batchSize.value = '20';
  els.mediaDir.type = 'file';
  els.mediaDir.files = ['f1'];
  els.mediaPool = o.noPool ? undefined : els.mediaPool;
  els.mediaMode = o.noMediaMode ? undefined : els.mediaMode;
  els.mediaOnlyEmpty = o.noOnlyEmpty ? undefined : els.mediaOnlyEmpty;
  els.mediaOnlyEmptyB = o.noOnlyEmptyB ? undefined : els.mediaOnlyEmptyB;
  els.mediaPickDir = o.noPickDir ? undefined : els.mediaPickDir;
  els.mediaDir = o.noPickDir ? undefined : els.mediaDir;
  els.mediaPull = o.noPull ? undefined : els.mediaPull;
  els.mediaDiag = o.noDiag ? undefined : els.mediaDiag;
  els.mediaCapture = o.noCapture ? undefined : els.mediaCapture;
  els.optCatalog = o.noCatalog ? undefined : els.optCatalog;
  els.ruleToggle = o.noRule ? undefined : els.ruleToggle;
  els.ruleBody = o.noRule ? undefined : els.ruleBody;
  els.copyUrls = o.noCopyUrls ? undefined : els.copyUrls;
  els.copyGen = o.noCopyGen ? undefined : els.copyGen;
  els.copyOpen = o.noCopyOpen ? undefined : els.copyOpen;
  /* 预设那组整块在一起 */
  const noPresets = !!o.noPresets;
  for (const k of ['mediaPresetApply', 'mediaPresetSave', 'mediaPresetUpdate', 'mediaPresetDelete', 'mediaPresetSelect', 'mediaPresetName']) {
    if (noPresets) els[k] = undefined;
  }

  const state = {
    mode: 'fix',
    opts: { batch: 'off', batchSize: 20, suffix: '_2', cleanDefault: false, cleanOptional: false, unique: false, keepName: false, dedupe: false, productSet: false, catalogMode: 'auto' },
    adv: { langSeed: 1, copyRandom: false, copySource: 'offline', copyUrls: '' },
    mediaLibrary: { presets: [{ id: 'p1', name: '预设一' }, { id: 'p2', name: '预设二' }] },
  };
  let mediaGeneration = 5;
  let mediaSource = 'folder';

  const api = {
    debounce(fn, ms) {
      let t = null;
      return function () {
        const args = arguments;
        const self = this;
        if (t) clock.clearTimeout(t);
        t = clock.setTimeout(function () { t = null; fn.apply(self, args); }, ms);
      };
    },
  };

  const ctx = {
    els, state, U: api,
    saveLast: () => calls.saveLast++,
    recompute: () => calls.recompute++,
    reparseAll: () => calls.reparseAll++,
    renderCopyInfo: () => calls.renderCopyInfo++,
    syncAdvFolds: () => calls.syncAdvFolds++,
    refreshMediaPool: () => calls.refreshMediaPool++,
    syncMediaMode: (x) => calls.syncMediaMode.push(x),
    setOnlyEmpty: (x) => calls.setOnlyEmpty.push(x),
    loadMediaDir: (f) => calls.loadMediaDir.push(f),
    pullMediaFolder: () => { calls.pull++; },
    diagnoseMediaFolder: () => { calls.diag++; },
    useCapturedFolder: () => { calls.capture++; },
    applyMediaPreset: () => { calls.presetApply++; },
    saveMediaPreset: (x) => calls.presetSave.push(x),
    deleteMediaPreset: () => { calls.presetDelete++; },
    renderLangOptions: () => calls.renderLangOptions++,
    generateCopy: (o2) => calls.generateCopy.push(o2 || null),
    openCopySource: () => { calls.openCopySource++; },
    toast: (m, t, ms) => calls.toast.push([m, t, ms]),
    bindAdvNav: () => { calls.bindAdvNav++; },
  };

  const body = 'var els = __ctx.els, state = __ctx.state, U = __ctx.U;\n'
    + 'var saveLast = __ctx.saveLast, recompute = __ctx.recompute, reparseAll = __ctx.reparseAll;\n'
    + 'var renderCopyInfo = __ctx.renderCopyInfo, syncAdvFolds = __ctx.syncAdvFolds;\n'
    + 'var refreshMediaPool = __ctx.refreshMediaPool, syncMediaMode = __ctx.syncMediaMode;\n'
    + 'var setOnlyEmpty = __ctx.setOnlyEmpty, loadMediaDir = __ctx.loadMediaDir;\n'
    + 'var pullMediaFolder = __ctx.pullMediaFolder, diagnoseMediaFolder = __ctx.diagnoseMediaFolder;\n'
    + 'var useCapturedFolder = __ctx.useCapturedFolder, applyMediaPreset = __ctx.applyMediaPreset;\n'
    + 'var saveMediaPreset = __ctx.saveMediaPreset, deleteMediaPreset = __ctx.deleteMediaPreset;\n'
    + 'var renderLangOptions = __ctx.renderLangOptions, generateCopy = __ctx.generateCopy;\n'
    + 'var openCopySource = __ctx.openCopySource, toast = __ctx.toast, bindAdvNav = __ctx.bindAdvNav;\n'
    + 'var mediaGeneration = __gen, mediaSource = __src;\n'
    + FN.replace('function bindOptionEvents()', 'function bindOptionEvents()')
    + '\nreturn { bind: bindOptionEvents, getGen: () => mediaGeneration, getSrc: () => mediaSource };';
  const mod = new Function('__ctx', '__gen', '__src', body)(ctx, mediaGeneration, mediaSource);
  return { mod, els, state, calls, clock, bind: () => mod.bind() };
}

/* ========== [1] 模式切换 ========== */
{
  const b = boot();
  const seg = b.els.modeSeg;
  const b1 = mkEl('button', { dataset: { mode: 'fix' }, cls: 'on' });
  const b2 = mkEl('button', { dataset: { mode: 'direct' } });
  seg.children = [b1, b2];
  b.bind();
  b.calls.reparseAll = 0;
  seg.fire('click', { target: b2 });
  check('[1] 切到 direct', b.state.mode, 'direct');
  check('[1] 高亮跟着走', [b1.classList.contains('on'), b2.classList.contains('on')], [false, true]);
  check('[1] 切模式要重解析', b.calls.reparseAll, 1);
}
{
  const b = boot();
  b.bind();
  b.els.modeSeg.fire('click', { target: mkEl('div') });
  check('[1] 点空白不动模式', b.state.mode, 'fix');
  check('[1] 点空白不重解析', b.calls.reparseAll, 0);
}

/* ========== [2] 格式与分批：都要防抖重算 ========== */
{
  const b = boot();
  b.bind();
  b.calls.saveLast = 0; b.calls.recompute = 0;
  b.els.outFormat.value = 'xlsx';
  b.els.outFormat.fire('change');
  check('[2] 换格式先存盘', b.calls.saveLast, 1);
  check('[2] 换格式还不到点不重算', b.calls.recompute, 0);
  b.clock.tick(150);
  check('[2] 150ms 后重算一次', b.calls.recompute, 1);
}
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.els.batchMode.value = 'size';
  b.els.batchMode.fire('change');
  check('[2b] 分批方式写进 opts', b.state.opts.batch, 'size');
  check('[2b] 露出批大小输入', b.els.batchSizeRow.classList.contains('hidden'), false);
  b.els.batchMode.value = 'off';
  b.els.batchMode.fire('change');
  check('[2b] 关掉就藏起来', b.els.batchSizeRow.classList.contains('hidden'), true);
  b.clock.tick(150);
  check('[2b] 两次改动只重算一次', b.calls.recompute, 1);
}

/* ========== [3] 批大小夹范围 ========== */
{
  for (const [raw, want] of [['50', 50], ['0', 10], ['999', 200], ['abc', 10], ['-5', 1], ['1', 1]]) {
    const b = boot();
    b.bind();
    b.els.batchSize.value = raw;
    b.els.batchSize.fire('input');
    check('[3] 批大小 ' + raw + ' → ' + want, b.state.opts.batchSize, want);
  }
}

/* ========== [4] 后缀样式立即重算（不防抖） ========== */
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.els.suffixStyle.value = '_v2';
  b.els.suffixStyle.fire('change');
  check('[4] 后缀写进 opts', b.state.opts.suffix, '_v2');
  check('[4] 后缀立即重算', b.calls.recompute, 1);
}

/* ========== [5] 六个复选框一次读回 ========== */
{
  const b = boot();
  b.els.optDefault.checked = true;
  b.els.optOptional.checked = false;
  b.els.optUnique.checked = true;
  b.els.optKeepName.checked = false;
  b.els.optDedupe.checked = true;
  b.els.optProductSet.checked = false;
  b.bind();
  b.calls.recompute = 0;
  b.els.optUnique.fire('change');
  check('[5] 一次读回六项', [b.state.opts.cleanDefault, b.state.opts.cleanOptional, b.state.opts.unique, b.state.opts.keepName, b.state.opts.dedupe, b.state.opts.productSet], [true, false, true, false, true, false]);
  check('[5] 勾选立即重算', b.calls.recompute, 1);
}
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.els.optProductSet.checked = true;
  b.els.optDedupe.checked = false;
  b.els.optDedupe.fire('change');
  check('[5b] 点 dedupe 也把 productSet 带过来', b.state.opts.productSet, true);
  check('[5b] 点 dedupe 把 dedupe 清掉', b.state.opts.dedupe, false);
}

{
  /* 默认清空开着、唯一化关着：只改被点那个复选框的实现会把 cleanDefault 读成 false */
  const b = boot();
  b.els.optDefault.checked = true;
  b.els.optUnique.checked = false;
  b.els.optDedupe.checked = false;
  b.bind();
  b.els.optDedupe.fire('change');
  check('[5c] 点 dedupe 不影响 cleanDefault', b.state.opts.cleanDefault, true);
  check('[5c] 点 dedupe 不影响 unique', b.state.opts.unique, false);
}
{
  /* 唯一化开着、清空关着：反向再验一次 */
  const b = boot();
  b.els.optDefault.checked = false;
  b.els.optUnique.checked = true;
  b.bind();
  b.els.optProductSet.fire('change');
  check('[5d] 点 productSet 不影响 unique', b.state.opts.unique, true);
  check('[5d] 点 productSet 不影响 cleanDefault', b.state.opts.cleanDefault, false);
}

/* 素材开关应独立生效；漏绑定、漏读值、漏保存或漏重算都要失败。 */
{
  const b = boot();
  b.bind();
  b.els.optDefault.checked = false;
  const saves = b.calls.saveLast;
  const computes = b.calls.recompute;
  b.els.optMedia.checked = true;
  b.els.optMedia.fire('change');
  check('[5e] 素材开关独立开启', b.state.opts.cleanMedia, true);
  check('[5e] 不连带开启账户清理', b.state.opts.cleanDefault, false);
  check('[5e] 保存配置', b.calls.saveLast, saves + 1);
  check('[5e] 重算预览', b.calls.recompute, computes + 1);
  b.els.optMedia.checked = false;
  b.els.optMedia.fire('change');
  check('[5e] 素材开关可以关闭', b.state.opts.cleanMedia, false);
}

/* ========== [6] 目录模式与规则折叠 ========== */
{
  const b = boot();
  b.bind();
  b.els.optCatalog.value = 'force';
  b.els.optCatalog.fire('change');
  check('[6] 目录模式写进 opts', b.state.opts.catalogMode, 'force');
}
{
  const b = boot();
  b.bind();
  b.els.ruleBody.classList.remove('folded');
  b.els.ruleToggle.fire('click');
  check('[6b] 折起来', b.els.ruleBody.classList.contains('folded'), true);
  check('[6b] 按钮变「展开」', b.els.ruleToggle.textContent, '展开');
  b.els.ruleToggle.fire('click');
  check('[6b] 再点展开', b.els.ruleBody.classList.contains('folded'), false);
  check('[6b] 按钮变「收起」', b.els.ruleToggle.textContent, '收起');
}

/* ========== [7] 高级区折叠与导航 ========== */
{
  const b = boot();
  b.bind();
  check('[7] 绑定时调一次 bindAdvNav', b.calls.bindAdvNav, 1);
  b.els.advBody.classList.add('hidden');
  b.els.advToggle.fire('click');
  check('[7] 展开高级区', b.els.advBody.classList.contains('hidden'), false);
  check('[7] 按钮加 open', b.els.advToggle.classList.contains('open'), true);
  b.els.advToggle.fire('click');
  check('[7] 再点收起', b.els.advBody.classList.contains('hidden'), true);
  check('[7] 按钮去掉 open', b.els.advToggle.classList.contains('open'), false);
}

/* ========== [8] 高级区 change：类型决定取值 ========== */
{
  const b = boot();
  b.bind();
  const cb = mkEl('input', { type: 'checkbox', checked: true, dataset: { adv: 'copyRandom' } });
  b.els.advBody.fire('change', { target: cb });
  check('[8] checkbox 读 checked', b.state.adv.copyRandom, true);
  check('[8] copyRandom 要刷文案信息', b.calls.renderCopyInfo, 1);
  check('[8] change 要同步折叠状态', b.calls.syncAdvFolds, 1);
}
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  const sel = mkEl('select', { value: 'fixed', dataset: { adv: 'langPin' } });
  b.els.advBody.fire('change', { target: sel });
  check('[8b] 下拉读 value', b.state.adv.langPin, 'fixed');
  check('[8b] 不是文案项不刷文案信息', b.calls.renderCopyInfo, 0);
  check('[8b] 立即重算', b.calls.recompute, 1);
}
{
  const b = boot();
  b.bind();
  b.els.advBody.fire('change', { target: mkEl('div') });
  check('[8c] 不是 [data-adv] 就什么都不做', b.calls.syncAdvFolds, 0);
}

/* ========== [9] 高级区 input：防抖且只收文本框 ========== */
{
  const b = boot();
  b.bind();
  const inp = mkEl('input', { value: '8', dataset: { adv: 'langPoolRows' } });
  b.calls.recompute = 0;
  b.els.advBody.fire('input', { target: inp });
  check('[9] input 要防抖', b.calls.recompute, 0);
  b.clock.tick(260);
  check('[9] 260ms 后重算', b.calls.recompute, 1);
  check('[9] 值写进 adv', b.state.adv.langPoolRows, '8');
}
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.els.advBody.fire('input', { target: mkEl('input', { type: 'checkbox', dataset: { adv: 'copyRandom' } }) });
  b.clock.tick(300);
  check('[9b] checkbox 走 input 不算', b.calls.recompute, 0);
  b.els.advBody.fire('input', { target: mkEl('select', { value: 'x', dataset: { adv: 'k' } }) });
  b.clock.tick(300);
  check('[9b] 非 INPUT 不算', b.calls.recompute, 0);
}

/* ========== [10] 素材映射与素材池 ========== */
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.els.mediaMap.fire('input');
  check('[10] 素材映射防抖', b.calls.recompute, 0);
  b.clock.tick(400);
  check('[10] 400ms 后重算', b.calls.recompute, 1);
}
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.calls.refreshMediaPool = 0;
  b.els.mediaPool.fire('input');
  check('[10b] 池一变立刻作废生成号', b.mod.getGen(), 6);
  check('[10b] 池一变立刻丢掉来源', b.mod.getSrc(), null);
  check('[10b] 池一变立刻不重算', b.calls.recompute, 0);
  b.clock.tick(400);
  check('[10b] 400ms 后刷池并重算', [b.calls.refreshMediaPool, b.calls.recompute], [1, 1]);
}
{
  const b = boot();
  b.bind();
  b.els.mediaMode.value = 'follow';
  b.els.mediaMode.fire('change');
  check('[10c] 素材模式要同步', b.calls.syncMediaMode, [true]);
}
{
  const b = boot();
  b.bind();
  b.els.mediaOnlyEmpty.checked = true;
  b.els.mediaOnlyEmpty.fire('change');
  check('[10d] 只填空素材', b.calls.setOnlyEmpty, [true]);
  b.els.mediaOnlyEmptyB.checked = false;
  b.els.mediaOnlyEmptyB.fire('change');
  check('[10d] 两个开关都能设', b.calls.setOnlyEmpty, [true, false]);
  check('[10d] 每次都要刷池并重算', [b.calls.refreshMediaPool >= 2, b.calls.recompute >= 2], [true, true]);
}

/* ========== [11] 素材库按钮 ========== */
{
  const b = boot();
  b.bind();
  b.els.mediaPickDir.fire('click');
  check('[11] 选目录走隐藏 file', b.els.mediaDir.__clicked, 1);
  b.els.mediaDir.fire('change');
  check('[11] 选完目录要读', b.calls.loadMediaDir, [['f1']]);
  b.els.mediaPull.fire('click');
  b.els.mediaDiag.fire('click');
  b.els.mediaCapture.fire('click');
  check('[11] 采集 / 诊断 / 抓取各一次', [b.calls.pull, b.calls.diag, b.calls.capture], [1, 1, 1]);
  b.els.mediaPresetApply.fire('click');
  b.els.mediaPresetSave.fire('click');
  b.els.mediaPresetUpdate.fire('click');
  b.els.mediaPresetDelete.fire('click');
  check('[11] 四个预设按钮', [b.calls.presetApply, b.calls.presetSave, b.calls.presetDelete], [1, [false, true], 1]);
}
{
  const b = boot();
  b.bind();
  b.els.mediaPresetSelect.value = 'p2';
  b.els.mediaPresetSelect.fire('change');
  check('[11b] 选中预设回填名字', b.els.mediaPresetName.value, '预设二');
  b.els.mediaPresetSelect.value = 'nope';
  b.els.mediaPresetSelect.fire('change');
  check('[11b] 找不到就清空', b.els.mediaPresetName.value, '');
}
{
  const b = boot();
  b.bind();
  check('[11c] 绑完就刷一次池', b.calls.refreshMediaPool >= 1, true);
}

/* ========== [12] 多语言与文案 ========== */
{
  const b = boot();
  b.bind();
  b.calls.recompute = 0;
  b.els.langPool.fire('input');
  check('[12] 语言池防抖', b.calls.recompute, 0);
  b.clock.tick(320);
  check('[12] 320ms 后重算并重画语言位', [b.calls.recompute, b.calls.renderLangOptions], [1, 1]);
}
{
  const b = boot();
  b.bind();
  b.els.copyUrls.value = 'https://x';
  b.calls.recompute = 0;
  b.els.copyUrls.fire('input');
  b.clock.tick(320);
  check('[12b] 文案地址只存盘不重算', [b.state.adv.copyUrls, b.calls.recompute], ['https://x', 0]);
}
{
  const b = boot();
  b.bind();
  b.els.langReshuffle.fire('click');
  check('[12c] 洗牌种子 +1', b.state.adv.langSeed, 2);
  check('[12c] 洗牌要重算', b.calls.recompute >= 1, true);
  has('[12c] 洗完提示种子', JSON.stringify(b.calls.toast), '已重新洗牌（种子 2）');
}
{
  const b = boot();
  b.state.adv.copyRandom = true;
  b.state.adv.copySource = 'offline';
  b.bind();
  b.els.langReshuffle.fire('click');
  check('[12d] 离线随机时顺手换一版文案', b.calls.generateCopy, [{ quiet: true }]);
}
{
  const b = boot();
  b.state.adv.copyRandom = true;
  b.state.adv.copySource = 'online';
  b.bind();
  b.els.langReshuffle.fire('click');
  check('[12d] 在线源不自己换文案', b.calls.generateCopy, []);
}
{
  const b = boot();
  b.bind();
  b.els.copyUrls.value = 'https://y';
  b.els.copyGen.fire('click');
  check('[12e] 生成前先把地址落进 state', b.state.adv.copyUrls, 'https://y');
  check('[12e] 调一次生成', b.calls.generateCopy.length, 1);
  check('[12e] 生成不传 quiet', b.calls.generateCopy[0], null);
}
{
  const b = boot();
  b.bind();
  b.els.copyUrls.value = 'https://z';
  b.els.copyOpen.fire('click');
  check('[12f] 打开来源前也先落地址', b.state.adv.copyUrls, 'https://z');
  check('[12f] 调一次打开', b.calls.openCopySource, 1);
}

/* ========== [13] 可选元素缺席时不炸 ========== */
{
  const b = boot({ noCatalog: true, noRule: true, noPool: true, noMediaMode: true, noOnlyEmpty: true, noOnlyEmptyB: true, noPickDir: true, noPull: true, noDiag: true, noCapture: true, noPresets: true });
  let threw = null;
  try { b.bind(); } catch (e) { threw = e; }
  check('[13] 一整排可选元素都没有也不抛', threw && threw.message, null);
  check('[13] 该绑的照绑', b.calls.bindAdvNav, 1);
}
{
  const b = boot({ noCopyUrls: true, noCopyGen: true, noCopyOpen: true });
  let threw = null;
  try { b.bind(); } catch (e) { threw = e; }
  check('[13b] 文案那组都没有也不抛', threw && threw.message, null);
}

/* ========== [14] 源码守护 ========== */
const guards = [
  ['[14] 格式改完要防抖重算', () => FN.indexOf('recomputeSoon()') >= 0 && FN.indexOf('U.debounce(function () { recompute(); }, 150)') >= 0],
  ['[14] 批大小夹在 1..200', () => FN.indexOf('Math.min(200, Math.max(1, parseInt(els.batchSize.value, 10) || 10))') >= 0],
  ['[14] 六个复选框一次读回', () => FN.indexOf('state.opts.dedupe = els.optDedupe.checked;') >= 0],
  ['[14] 高级区 change 按类型取值', () => FN.indexOf("el.type === 'checkbox' ? el.checked : el.value") >= 0],
  ['[14] 高级区 input 要防抖 260', () => FN.indexOf('}, 260))') >= 0],
  ['[14] 池一变先作废生成号', () => FN.indexOf('mediaGeneration++; mediaSource = null;') >= 0],
  ['[14] 文案地址只存盘不重算', () => FN.indexOf("state.adv.copyUrls = els.copyUrls.value;\n      saveLast();") >= 0],
  ['[14] 洗牌只换种子', () => FN.indexOf('state.adv.langSeed = (parseInt(state.adv.langSeed, 10) || 1) + 1;') >= 0],
  ['[14] 生成前先落地址', () => FN.indexOf('if (els.copyUrls) state.adv.copyUrls = els.copyUrls.value;') >= 0],
  ['[14] 绑完刷一次池', () => FN.indexOf('      refreshMediaPool();\n    }') >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 高级选项事件：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 高级选项事件全部通过（' + pass + ' 项）');
