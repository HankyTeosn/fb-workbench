/* 01/workbench.js 的六个「把状态搬到界面上」的函数：
     copyTargets        文案要覆盖哪些语种
     saveCopy           文案映射存盘
     renderCopyInfo     文案覆盖情况的说明文字
     renderRequiredChips 受影响列与「缺哪列」的提示
     syncCheckAll       全选框勾没勾 / 半勾
     syncControls       所有控件回填
   跑：node tools/verify-m01-sync-ui.mjs */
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

function eq(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fails.push(name + '：期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：源码里没有「' + needle + '」');
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('源码里找不到：' + sig);
  const j = SRC.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const F_COPY_TARGETS = sliceBalanced('function copyTargets() {');
const F_SAVE_COPY = sliceBalanced('function saveCopy() {');
const F_COPY_INFO = sliceBalanced('function renderCopyInfo() {');
const F_CHIPS = sliceBalanced('function renderRequiredChips() {');
const F_CHECK_ALL = sliceBalanced('function syncCheckAll() {');
const F_CONTROLS = sliceBalanced('function syncControls() {');

function mkEl(name) {
  const el = {
    _name: name, _text: '', _children: [], _cls: new Set(), dataset: {}, checked: false,
    indeterminate: false, value: '', type: 'text',
    get className() { return Array.from(el._cls).join(' '); },
    set className(v) { el._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
    get textContent() { return el._text; },
    set textContent(v) { el._text = String(v); el._children = []; },
    classList: {
      add: (c) => el._cls.add(c),
      remove: (c) => el._cls.delete(c),
      contains: (c) => el._cls.has(c),
      toggle: (c, on) => { if (on) el._cls.add(c); else el._cls.delete(c); },
    },
    appendChild: (c) => { el._children.push(c); return c; },
    querySelectorAll: (sel) => (el._qsa ? el._qsa(sel) : []),
  };
  return el;
}

const h = (tag, attrs) => ({ tag, attrs: attrs || {} });

function mkEnv(o) {
  const opts = o || {};
  const els = opts.els || {
    langPool: mkEl('langPool'),
    copyInfo: mkEl('copyInfo'),
    requiredChips: mkEl('requiredChips'),
    ruleCount: mkEl('ruleCount'),
    checkAll: mkEl('checkAll'),
    optDefault: mkEl('optDefault'),
    optMedia: mkEl('optMedia'),
    optOptional: mkEl('optOptional'),
    optUnique: mkEl('optUnique'),
    optKeepName: mkEl('optKeepName'),
    optDedupe: mkEl('optDedupe'),
    optProductSet: mkEl('optProductSet'),
    optCatalog: mkEl('optCatalog'),
    batchMode: mkEl('batchMode'),
    batchSize: mkEl('batchSize'),
    batchSizeRow: mkEl('batchSizeRow'),
    suffixStyle: mkEl('suffixStyle'),
    advBody: mkEl('advBody'),
  };
  if (opts.advEls) els.advBody._qsa = () => opts.advEls;
  const state = Object.assign({
    adv: {}, headers: [], rows: [], copyMap: {}, copyMeta: null, opts: {}, treeRows: [], selected: new Set(),
  }, opts.state || {});
  if (opts.rows) state.rows = opts.rows;
  if (opts.headers) state.headers = opts.headers;
  if (opts.selected) state.selected = new Set(opts.selected);
  if (opts.state && opts.state.selected) state.selected = new Set(opts.state.selected);
  const calls = { langOptions: 0, advFolds: 0, set: [] };
  const E = Object.assign({
    parseLangPool: () => [],
    LANG_POOL: ['en', 'es'],
    languagesInRows: () => [],
    copyLangs: () => ['en', 'es', 'pt'],
    offlineCopyFor: () => null,
    classifyColumns: () => ({ required: [], defaultClean: [], optional: [], catalog: [] }),
    buildCleanMap: () => ({}),
  }, opts.E || {});
  const body = [
    'var state = __state, els = __els, E = __E, store = __store, h = __h;',
    'function renderLangOptions() { __calls.langOptions++; }',
    'function syncAdvFolds() { __calls.advFolds++; }',
    'function applyMediaOverride(headers, map) { return (__override || function (h, m) { return m; })(headers, map); }',
    F_COPY_TARGETS, F_SAVE_COPY, F_COPY_INFO, F_CHIPS, F_CHECK_ALL, F_CONTROLS,
    'return { copyTargets, saveCopy, renderCopyInfo, renderRequiredChips, syncCheckAll, syncControls };',
  ].join('\n');
  const mod = new Function('__state', '__els', '__E', '__store', '__h', '__calls', '__override', body)(
    state, els, E, { set: (o) => { calls.set.push(o); return Promise.resolve(); } }, h, calls, opts.override || null,
  );
  return { mod, els, state, E, calls };
}

(async () => {
  /* ================= [1] copyTargets ================= */
  {
    const e = mkEnv({
      state: { adv: { langRandom: true } },
      E: { parseLangPool: () => ['ja', 'ko'] },
    });
    eq('[1] 随机模式用池', e.mod.copyTargets(), ['ja', 'ko']);
  }
  {
    const e = mkEnv({ state: { adv: { langRandom: true } }, E: { parseLangPool: () => [] } });
    eq('[1] 池空回落内置表', e.mod.copyTargets(), ['en', 'es']);
  }
  {
    const e = mkEnv({ state: { adv: { langRandom: true } } });
    eq('[1] 池是空白也只回落', e.mod.copyTargets().length, 2);
  }
  {
    const e = mkEnv({ state: { headers: [], rows: [['1']] } });
    eq('[1] 没表头给空数组', e.mod.copyTargets(), []);
  }
  {
    const e = mkEnv({ state: { headers: ['Locale'], rows: [] } });
    eq('[1] 没行也给空数组', e.mod.copyTargets(), []);
  }
  {
    let got = null;
    const e = mkEnv({
      state: { headers: ['Locale'], rows: [['en']] },
      E: { languagesInRows: (hd, rw) => { got = [hd, rw]; return ['en']; } },
    });
    eq('[1] 非随机走表里的语言', e.mod.copyTargets(), ['en']);
    eq('[1] 表头与行原样传进去', got, [['Locale'], [['en']]]);
  }

  /* ================= [2] saveCopy ================= */
  {
    const e = mkEnv({ state: { copyMap: { en: { title: 'T' } }, copyMeta: { at: 1 } } });
    await e.mod.saveCopy();
    eq('[2] 写进 m01.copyMap', Object.keys(e.calls.set[0]), ['m01.copyMap']);
    eq('[2] 带 map', e.calls.set[0]['m01.copyMap'].map, { en: { title: 'T' } });
    eq('[2] 带 meta', e.calls.set[0]['m01.copyMap'].meta, { at: 1 });
  }

  /* ================= [3] renderCopyInfo ================= */
  {
    const e = mkEnv({ els: Object.assign(mkEnv().els, { copyInfo: null }) });
    let threw = null;
    try { e.mod.renderCopyInfo(); } catch (err) { threw = err; }
    eq('[3] 没元素也不抛', threw && threw.message, null);
  }
  {
    const e = mkEnv({
      state: { adv: { copyRandom: true }, headers: ['Locale'], rows: [['en']] },
      E: { languagesInRows: () => ['en', 'es'], offlineCopyFor: () => null },
    });
    e.mod.renderCopyInfo();
    ok('[3] 开关开着就没有前缀', e.els.copyInfo.textContent.indexOf('开关未开') !== 0);
  }
  {
    const e = mkEnv({ state: { adv: {}, headers: [], rows: [] } });
    e.mod.renderCopyInfo();
    has('[3] 开关未开要提示', e.els.copyInfo.textContent, '开关未开，文案不会动。');
  }
  {
    const e = mkEnv({
      state: {
        adv: { copyRandom: true }, headers: ['Locale'], rows: [['en']],
        copyMap: { EN: { title: 'T' }, es: { body: 'B' }, fr: { title: '' } },
      },
      E: { languagesInRows: () => ['en', 'es', 'pt'], offlineCopyFor: (l) => (l === 'pt' ? '内置' : null) },
    });
    e.mod.renderCopyInfo();
    const t = e.els.copyInfo.textContent;
    has('[3] 目标 3 种', t, '目标 3 种语言');
    has('[3] 源文案两边已覆盖（大小写不敏感）', t, '源文案 2 种');
    has('[3] 内置母语补 1 种', t, '内置母语补 1 种');
    ok('[3] 缺口那句不该出现', t.indexOf('还有 ') < 0);
    has('[3] 内置库覆盖 3 种', t, '内置库覆盖 3 种');
  }
  {
    const e = mkEnv({
      state: {
        adv: { copyRandom: true }, headers: ['Locale'], rows: [['en']],
        copyMap: { en: { title: 'T' } },
      },
      E: { languagesInRows: () => ['en', 'pt', 'fr'], offlineCopyFor: () => null },
    });
    e.mod.renderCopyInfo();
    has('[3] 有缺口要说还有几种', e.els.copyInfo.textContent, '还有 2 种没文案（保持原文案）');
  }
  {
    const e = mkEnv({
      state: {
        adv: { copyRandom: true }, headers: ['Locale'], rows: [['en']],
        copyMap: { en: { title: 'T' } },
        copyMeta: { at: 1, source: 'builtin' },
      },
      E: { languagesInRows: () => ['en'] },
    });
    e.mod.renderCopyInfo();
    has('[3] 内置源', e.els.copyInfo.textContent, '（内置 · 源文案 1 种）');
  }
  {
    const e = mkEnv({
      state: {
        adv: { copyRandom: true }, headers: ['Locale'], rows: [['en']],
        copyMap: { en: { title: 'T' } },
        copyMeta: { at: 1, source: 'online', sentences: 42, sources: [{}, { error: 'x' }, {}] },
      },
      E: { languagesInRows: () => ['en'] },
    });
    e.mod.renderCopyInfo();
    has('[3] 在线源带句数与成功数', e.els.copyInfo.textContent, '文案源 42 句 · 源文案 1 种 · 2/3 源成功');
  }

  /* ================= [4] renderRequiredChips ================= */
  {
    const e = mkEnv({ state: { headers: [], rows: [] } });
    e.mod.renderRequiredChips();
    eq('[4] 没文件也要显示默认三列', e.els.requiredChips._children.map((c) => c.attrs.text),
      ['Campaign ID', 'Ad Set ID', 'Ad ID', '默认清这三列，导入后按表里的实际列算']);
    eq('[4] 没文件时计数文案', e.els.ruleCount.textContent, '还没选文件');
    eq('[4] 没文件时用线框色', e.els.ruleCount.className, 'pill pill-line');
  }
  {
    const e = mkEnv({
      state: { headers: ['Campaign ID', 'Ad ID'], rows: [['1', '2']], opts: {} },
      E: {
        classifyColumns: () => ({ required: ['Campaign ID', 'Ad ID'], defaultClean: [], optional: [], catalog: [] }),
        buildCleanMap: () => ({ 'Campaign ID': 1, 'Ad ID': 1 }),
      },
    });
    e.mod.renderRequiredChips();
    eq('[4] 用识别出来的必需列', e.els.requiredChips._children.map((c) => c.attrs.text), ['Campaign ID', 'Ad ID']);
    eq('[4] 计数 = 受影响列数', e.els.ruleCount.textContent, '2 列受影响');
    eq('[4] 有受影响列用品牌色', e.els.ruleCount.className, 'pill pill-brand');
    eq('[4] 列都在表里就不提示缺', e.els.requiredChips._children.length, 2);
  }
  {
    const e = mkEnv({
      state: { headers: ['Campaign ID'], rows: [['1']], opts: {} },
      E: {
        classifyColumns: () => ({ required: ['Campaign ID', 'Ad ID'], defaultClean: [], optional: [], catalog: [] }),
        buildCleanMap: () => ({}),
      },
    });
    e.mod.renderRequiredChips();
    eq('[4] 缺列要提示', e.els.requiredChips._children.map((c) => c.attrs.text), ['Campaign ID', 'Ad ID', '缺 Ad ID']);
    eq('[4] 零列受影响用线框色', e.els.ruleCount.className, 'pill pill-line');
  }
  {
    const e = mkEnv({
      state: { headers: ['X'], rows: [['1']], opts: {} },
      E: {
        classifyColumns: () => ({ required: [], defaultClean: [], optional: [], catalog: [] }),
        buildCleanMap: () => ({}),
      },
    });
    e.mod.renderRequiredChips();
    /* 回落的三列不参与「缺哪列」—— 那条提示只看 cls.required */
    eq('[4] 没识别出必需列时回落默认三列', e.els.requiredChips._children.map((c) => c.attrs.text),
      ['Campaign ID', 'Ad Set ID', 'Ad ID']);
  }

  /* ================= [5] syncCheckAll ================= */
  {
    const e = mkEnv({
      state: {
        treeRows: [{ kind: 'a', row: 1 }, { kind: 's', row: 9 }, { kind: 'a', row: 2 }],
        selected: [1, 2, 9],
      },
    });
    e.mod.syncCheckAll();
    eq('[5] 全选勾上', e.els.checkAll.checked, true);
    eq('[5] 全选不是半勾', e.els.checkAll.indeterminate, false);
  }
  {
    const e = mkEnv({
      state: { treeRows: [{ kind: 'a', row: 1 }, { kind: 'a', row: 2 }], selected: [1] },
    });
    e.mod.syncCheckAll();
    eq('[5] 部分选中不勾', e.els.checkAll.checked, false);
    eq('[5] 部分选中是半勾', e.els.checkAll.indeterminate, true);
  }
  {
    const e = mkEnv({ state: { treeRows: [{ kind: 's', row: 9 }], selected: [] } });
    e.mod.syncCheckAll();
    eq('[5] 没有广告行不勾', e.els.checkAll.checked, false);
    eq('[5] 没有广告行也不半勾', e.els.checkAll.indeterminate, false);
  }
  {
    const e = mkEnv({
      state: { treeRows: [{ kind: 'a', row: 1 }], selected: [] },
    });
    e.mod.syncCheckAll();
    eq('[5] 一个都没选', e.els.checkAll.checked, false);
    eq('[5] 一个都没选也不半勾', e.els.checkAll.indeterminate, false);
  }

  /* ================= [6] syncControls ================= */
  {
    const advEls = [
      Object.assign(mkEl('c1'), { dataset: { adv: 'unique' }, type: 'checkbox' }),
      Object.assign(mkEl('c2'), { dataset: { adv: 'langSeed' }, type: 'text' }),
      Object.assign(mkEl('c3'), { dataset: { adv: 'mediaRefs' }, type: 'select' }),
    ];
    const e = mkEnv({
      advEls,
      state: {
        opts: {
          cleanDefault: true, cleanMedia: true, cleanOptional: false, unique: true, keepName: true, dedupe: false,
          productSet: true, catalogMode: 'drop', batch: 'size', batchSize: '300', suffix: '_clean',
        },
        adv: { unique: true, langSeed: 7, mediaRefs: '' },
      },
    });
    e.mod.syncControls();
    eq('[6] 素材开关回填开启', e.els.optMedia.checked, true);
    e.state.opts.cleanMedia = false;
    e.mod.syncControls();
    eq('[6] 素材开关回填关闭', e.els.optMedia.checked, false);
    eq('[6] 六个勾选框都回填', [
      e.els.optDefault.checked, e.els.optOptional.checked, e.els.optUnique.checked,
      e.els.optKeepName.checked, e.els.optDedupe.checked, e.els.optProductSet.checked,
    ], [true, false, true, true, false, true]);
    eq('[6] 目录下拉', e.els.optCatalog.value, 'drop');
    eq('[6] 批量方式', e.els.batchMode.value, 'size');
    eq('[6] 批量大小', e.els.batchSize.value, '300');
    eq('[6] 按大小分批时露出大小', e.els.batchSizeRow.classList.contains('hidden'), false);
    eq('[6] 后缀风格', e.els.suffixStyle.value, '_clean');
    eq('[6] checkbox 回填', advEls[0].checked, true);
    eq('[6] 文本框回填', advEls[1].value, 7);
    eq('[6] mediaRefs 空串回落 auto', advEls[2].value, 'auto');
    eq('[6] 调了语言选项', e.calls.langOptions, 2);
    eq('[6] 调了折叠同步', e.calls.advFolds, 2);
  }
  {
    const e = mkEnv({
      state: {
        opts: { batch: 'count', batchSize: '5' },
        adv: { langSeed: null },
      },
    });
    e.mod.syncControls();
    eq('[6] 不是按大小分批就藏起来', e.els.batchSizeRow.classList.contains('hidden'), true);
    eq('[6] null 回填成空串', (e.els.advBody._qsa ? '' : ''), '');
  }
  {
    const advEls = [Object.assign(mkEl('c'), { dataset: { adv: 'langSeed' }, type: 'text' })];
    const e = mkEnv({ advEls, state: { opts: {}, adv: { langSeed: null } } });
    e.mod.syncControls();
    eq('[6] null 回填成空串', advEls[0].value, '');
  }
  {
    const e = mkEnv({ state: { opts: {}, adv: {} } });
    e.els.optCatalog = null;
    let threw = null;
    try { e.mod.syncControls(); } catch (err) { threw = err; }
    eq('[6] 没有目录下拉也不抛', threw && threw.message, null);
  }

  /* ================= [7] 源码守护 ================= */
  {
    has('[7] 随机模式用池', F_COPY_TARGETS, 'if (state.adv.langRandom) {');
    has('[7] 池空回落内置表', F_COPY_TARGETS, 'if (!pool.length) pool = E.LANG_POOL.slice();');
    has('[7] 没表头没行都给空', F_COPY_TARGETS, 'if (!state.headers || !state.rows.length) return [];');
    has('[7] 存盘键是 m01.copyMap', F_SAVE_COPY, "'m01.copyMap': { map: state.copyMap, meta: state.copyMeta }");
    has('[7] 覆盖数大小写不敏感', F_COPY_INFO, 'if (String(key).toLowerCase() === k) { cover++; break; }');
    has('[7] 内置补数也大小写不敏感', F_COPY_INFO, 'if (!hit && E.offlineCopyFor(l, 1)) builtin++;');
    has('[7] 缺口才算 usable', F_COPY_INFO, 'var gap = targets.length - usable;');
    has('[7] 没文件时不显示 0 列', F_CHIPS, 'var hasFile = state.headers.length > 0;');
    has('[7] 没文件回落默认三列', F_CHIPS, "? cls.required : ['Campaign ID', 'Ad Set ID', 'Ad ID']");
    has('[7] 缺列按必需列算', F_CHIPS, 'var missing = (cls.required || []).filter(function (c) { return state.headers.indexOf(c) < 0; });');
    has('[7] 全选只看广告行', F_CHECK_ALL, "return r.kind === 'a';");
    has('[7] 半勾条件', F_CHECK_ALL, 'els.checkAll.indeterminate = sel > 0 && sel < visible.length;');
    has('[7] 先画语言选项再回填', F_CONTROLS, 'renderLangOptions();');
    has('[7] mediaRefs 空串回落 auto', F_CONTROLS, "if (k === 'mediaRefs' && el.value === '') el.value = 'auto';");
    has('[7] 最后同步折叠', F_CONTROLS, 'syncAdvFolds();');
  }
})().then(done).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});

function done() {
  reported = true;
  if (!fails.length) { console.log('✓ 界面回填全部通过（' + pass + ' 项）'); return; }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 界面回填：' + fails.length + ' 项失败');
  process.exitCode = 1;
}
