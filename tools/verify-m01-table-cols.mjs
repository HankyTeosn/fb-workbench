/* 01/workbench.js 的表格列定义与素材来源选择：
     tableColumns      表格列（全列 / 关键列两套）
     mediaMode         三种素材来源
     syncMediaMode     切来源时哪些行露出来 + 记住选择
     mediaPoolText     素材池输入框的原文
     currentMediaPool  输入框 + 页面抓包合起来
     fileLinkOptions   文件里出现过的链接
   跑：node tools/verify-m01-table-cols.mjs */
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
function sliceLines(from, until) {
  const i = SRC.indexOf(from);
  if (i < 0) throw new Error('源码里找不到：' + from);
  const j = SRC.indexOf(until, i);
  if (j < 0) throw new Error('源码里找不到结尾：' + until);
  return SRC.slice(i, j + until.length);
}

const KEY_COLS = sliceLines('var KEY_COLS = [', '];');
const KEY_WIDTH = sliceLines('var KEY_WIDTH = {', '};');
const COLS_FN = sliceBalanced('function tableColumns() {');
const MODE_FN = sliceBalanced('function mediaMode() {');
const SYNC_FN = sliceBalanced('function syncMediaMode(save) {');
const POOL_TEXT_FN = sliceBalanced('function mediaPoolText() {');
const POOL_FN = sliceBalanced('function currentMediaPool() {');
const FILE_LINKS_FN = sliceBalanced('function fileLinkOptions() {');

/* h() 桩：把 tag / attrs 原样记下来 */
function h(tag, attrs) { return { tag, attrs: attrs || {} }; }

function bootCols(o) {
  const opts = o || {};
  const state = { headers: opts.headers || [], rows: opts.rows || [], colView: opts.colView || 'all' };
  const body = [
    KEY_COLS, KEY_WIDTH,
    'var state = __state;',
    'var h = __h;',
    COLS_FN,
    'return tableColumns;',
  ].join('\n');
  return new Function('__state', '__h', body)(state, h);
}

function mkEl(init) {
  const cls = new Set(init && init.hidden ? ['hidden'] : []);
  return {
    value: (init && init.value) || '',
    classList: {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
      toggle: (c, on) => { if (on) cls.add(c); else cls.delete(c); },
    },
  };
}

function bootMode(o) {
  const opts = o || {};
  const els = {
    mediaMode: opts.noMode ? null : { value: opts.mode === undefined ? '' : opts.mode },
    mediaRowCapture: mkEl({ hidden: true }),
    mediaRowList: mkEl({ hidden: true }),
    mediaRowBm: mkEl({ hidden: true }),
    mediaFillRow: mkEl({ hidden: true }),
    mediaPool: opts.noPool ? null : { value: opts.pool === undefined ? '' : opts.pool },
  };
  const calls = { set: [] };
  const localStorage = { setItem: (k, v) => calls.set.push([k, v]), getItem: () => null };
  const body = [
    'var els = __els;',
    'var localStorage = __ls;',
    'var MEDIA_MODE_KEY = "m01.mediaMode";',
    MODE_FN, SYNC_FN, POOL_TEXT_FN,
    'return { mediaMode, syncMediaMode, mediaPoolText };',
  ].join('\n');
  const mod = new Function('__els', '__ls', 'refreshMediaPool', 'recompute', body)(
    els, localStorage,
    () => { calls.refresh = (calls.refresh || 0) + 1; },
    () => { calls.recompute = (calls.recompute || 0) + 1; });
  return { mod, els, calls };
}

function bootPool(o) {
  const opts = o || {};
  const els = { mediaPool: opts.noPool ? null : { value: opts.pool === undefined ? '' : opts.pool } };
  const calls = { parse: [], merge: [] };
  const E = {
    parseMediaPool: (s) => { calls.parse.push(s); return { images: opts.typedImages || [], videos: opts.typedVideos || [] }; },
    mergeMediaPools: (a, b) => { calls.merge.push([a, b]); return { merged: true, from: a, pulled: b }; },
  };
  const body = [
    'var els = __els;',
    'var E = __E;',
    'var pulledMedia = __pulled;',
    POOL_TEXT_FN, POOL_FN,
    'return currentMediaPool;',
  ].join('\n');
  const fn = new Function('__els', '__E', '__pulled', body);
  return { fn: fn(els, E, opts.pulled || { images: [], videos: [] }), calls };
}

function bootFileLinks(o) {
  const opts = o || {};
  const state = { headers: opts.headers || [], rows: opts.rows || [] };
  const calls = { collect: [] };
  const E = {
    collectLinks: (hd, rw, n) => {
      calls.collect.push([hd, rw, n]);
      if (opts.throws) throw new Error('解析炸了');
      return opts.links || [];
    },
  };
  const body = [
    'var state = __state;',
    'var E = __E;',
    FILE_LINKS_FN,
    'return fileLinkOptions;',
  ].join('\n');
  return { fn: new Function('__state', '__E', body)(state, E), calls };
}

const OUT = (async () => {
  /* ================= [1] 全列视图 ================= */
  {
    const f = bootCols({ headers: ['Campaign Name', 'Ad Name', 'Budget'], colView: 'all' });
    const cols = f();
    eq('[1] 第一列是行号', cols[0].key, '_n');
    eq('[1] 第一列标题', cols[0].label, '#');
    eq('[1] 第一列宽度', cols[0].width, '56px');
    eq('[1] 列数 = 表头数 + 1', cols.length, 4);
    eq('[1] 第二列 key', cols[1].key, 'c0');
    eq('[1] 第二列标题是表头名', cols[1].label, 'Campaign Name');
    eq('[1] 全列视图宽度统一 150', cols[2].width, '150px');
    eq('[1] 第三列 key', cols[2].key, 'c1');
    eq('[1] 最后一列', cols[3].label, 'Budget');
  }
  {
    const f = bootCols({ headers: [], colView: 'all' });
    eq('[1] 没有表头只剩行号列', f().length, 1);
  }

  /* ================= [2] 关键列视图 ================= */
  {
    /* 表头顺序故意与 KEY_COLS 不同 */
    const f = bootCols({
      headers: ['Ad Name', 'Budget', 'Campaign Name', 'Link'],
      colView: 'key',
    });
    const cols = f();
    eq('[2] 只留关键列', cols.length, 4);
    eq('[2] 顺序按 KEY_COLS 不按表头', cols.slice(1).map((c) => c.label).join('|'),
      'Campaign Name|Ad Name|Link');
    eq('[2] key 指向真实列号', cols[1].key, 'c2');
    eq('[2] 第二列 key', cols[2].key, 'c0');
    eq('[2] 关键列用 KEY_WIDTH', cols[1].width, '210px');
    eq('[2] 另一个也对', cols[2].width, '170px');
    eq('[2] 宽度表里没有的给 150', cols[3].width, '250px');
  }
  {
    const f = bootCols({ headers: ['Foo', 'Bar', 'Baz'], colView: 'key' });
    const cols = f();
    eq('[2] 一个关键列都没认出 → 取前 10 列', cols.length, 4);
    eq('[2] 取的是前几列', cols.slice(1).map((c) => c.label).join('|'), 'Foo|Bar|Baz');
    eq('[2] 这时宽度仍是 150', cols[1].width, '150px');
  }
  {
    const many = [];
    for (let i = 0; i < 15; i++) many.push('X' + i);
    const f = bootCols({ headers: many, colView: 'key' });
    eq('[2] 兜底最多 10 列', f().length, 11);
  }

  /* ================= [3] 单元格渲染 ================= */
  {
    const f = bootCols({ headers: ['A', 'B'], colView: 'all' });
    const cols = f();
    const r0 = cols[1].render(['第一格', '第二格'], 0);
    eq('[3] 渲染成 span', r0.tag, 'span');
    eq('[3] text 是原值', r0.attrs.text, '第一格');
    eq('[3] title 也是原值（长了能悬停看）', r0.attrs.title, '第一格');
    eq('[3] 列索引对得上', cols[2].render(['第一格', '第二格'], 0).attrs.text, '第二格');
    eq('[3] null 变空串', cols[1].render([null, 'x'], 0).attrs.text, '');
    eq('[3] 数字转字符串', cols[1].render([42, 'x'], 0).attrs.text, '42');
    const r1 = cols[0].render([], 4);
    eq('[3] 行号列显示 i+1', r1.attrs.text, '5');
    eq('[3] 行号列是 mono 样式', r1.attrs.class, 'mono muted');
  }

  /* ================= [4] 素材来源 ================= */
  {
    const b = bootMode({ mode: '' });
    eq('[4] 没选过默认页面抓包', b.mod.mediaMode(), 'capture');
    b.els.mediaMode.value = 'list';
    eq('[4] list 认', b.mod.mediaMode(), 'list');
    b.els.mediaMode.value = 'bm';
    eq('[4] bm 认', b.mod.mediaMode(), 'bm');
    b.els.mediaMode.value = 'nonsense';
    eq('[4] 认不出的回落抓包', b.mod.mediaMode(), 'capture');
  }
  {
    const b = bootMode();
    b.mod.syncMediaMode(true);
    eq('[4] 抓包行露出来', b.els.mediaRowCapture.classList.contains('hidden'), false);
    eq('[4] 清单行藏着', b.els.mediaRowList.classList.contains('hidden'), true);
    eq('[4] BM 行藏着', b.els.mediaRowBm.classList.contains('hidden'), true);
    eq('[4] 抓包模式下补素材那行露出来', b.els.mediaFillRow.classList.contains('hidden'), false);
    eq('[4] 记住了选择', JSON.stringify(b.calls.set), JSON.stringify([['m01.mediaMode', 'capture']]));
    eq('[4] 传了 save 就重算一次', b.calls.recompute, 1);
    eq('[4] 也刷了一次素材池', b.calls.refresh, 1);
  }
  {
    const b = bootMode({ mode: 'list' });
    b.mod.syncMediaMode(false);
    eq('[4] 清单行露出来', b.els.mediaRowList.classList.contains('hidden'), false);
    eq('[4] 抓包行藏着', b.els.mediaRowCapture.classList.contains('hidden'), true);
    eq('[4] 清单模式下不显示补素材那行', b.els.mediaFillRow.classList.contains('hidden'), true);
    eq('[4] 不传 save 也记住选择（下次打开还是这个来源）', JSON.stringify(b.calls.set), JSON.stringify([['m01.mediaMode', 'list']]));
    eq('[4] 但不重算', b.calls.recompute, undefined);
  }
  {
    const b = bootMode({ mode: 'bm' });
    b.mod.syncMediaMode(true);
    eq('[4] BM 行露出来', b.els.mediaRowBm.classList.contains('hidden'), false);
    eq('[4] 另两行藏着', [b.els.mediaRowCapture.classList.contains('hidden'), b.els.mediaRowList.classList.contains('hidden')].join(','), 'true,true');
    eq('[4] BM 模式下补素材那行还露着', b.els.mediaFillRow.classList.contains('hidden'), false);
  }

  /* ================= [5] 素材池 ================= */
  {
    const b = bootMode({ noPool: true });
    eq('[5] 输入框不在给空串', b.mod.mediaPoolText(), '');
  }
  {
    const b = bootMode({ pool: '  abc  ' });
    eq('[5] 原样返回（trim 交给解析）', b.mod.mediaPoolText(), '  abc  ');
  }
  {
    const b = bootPool({ pool: 'img1\nimg2', typedImages: ['i1'], typedVideos: [] });
    const r = b.fn();
    eq('[5] 没抓包时直接用输入的', JSON.stringify(r), JSON.stringify({ images: ['i1'], videos: [] }));
    eq('[5] 解析的是输入框原文', b.calls.parse[0], 'img1\nimg2');
    eq('[5] 没抓包就不合并', b.calls.merge.length, 0);
  }
  {
    const pulled = { images: ['p1'], videos: [] };
    const b = bootPool({ pool: 'x', typedImages: ['i1'], pulled });
    const r = b.fn();
    eq('[5] 有抓包就合并', r.merged, true);
    eq('[5] 合并顺序：输入在前、抓包在后', JSON.stringify(b.calls.merge[0][1]), JSON.stringify(pulled));
  }
  {
    const b = bootPool({ pool: 'x', pulled: { images: [], videos: ['v1'] } });
    const r = b.fn();
    eq('[5] 只有视频也算抓包', r.merged, true);
  }

  /* ================= [6] 文件里的链接 ================= */
  {
    const b = bootFileLinks({ headers: [], rows: [] });
    eq('[6] 没表就给空数组', JSON.stringify(b.fn()), '[]');
    eq('[6] 没表就不去解析', b.calls.collect.length, 0);
  }
  {
    const b = bootFileLinks({ headers: ['Link'], rows: [['a']], links: ['https://a'] });
    eq('[6] 有表就解析', JSON.stringify(b.fn()), JSON.stringify(['https://a']));
    eq('[6] 最多要 200 条', b.calls.collect[0][2], 200);
  }
  {
    const b = bootFileLinks({ headers: ['Link'], rows: [['a']], throws: true });
    let got = null;
    let threw = null;
    try { got = b.fn(); } catch (e) { threw = e; }
    eq('[6] 解析炸了也接住（不把整页带崩）', threw && threw.message, null);
    eq('[6] 接住之后给空数组', JSON.stringify(got), '[]');
  }
  {
    const b = bootFileLinks({ headers: ['Link'], rows: [] });
    eq('[6] 有表头没数据也算没表', JSON.stringify(b.fn()), '[]');
  }

  /* ================= [7] 源码守护 ================= */
  {
    has('[7] 关键列包含广告名', KEY_COLS, "'Ad Name'");
    has('[7] 关键列包含链接', KEY_COLS, "'Link'");
    has('[7] 关键列包含素材 id', KEY_COLS, "'Image Hash'");
    has('[7] 关键列包含视频 id', KEY_COLS, "'Video ID'");
    has('[7] 列宽表有 Campaign Name', KEY_WIDTH, "'Campaign Name': '210px'");
    has('[7] 兜底取前 10 列', COLS_FN, 'Math.min(headers.length, 10)');
    has('[7] 全列视图也走 150', COLS_FN, ": '150px'");
    has('[7] 行号列 56px', COLS_FN, "'56px'");
    has('[7] 素材来源只认三种', MODE_FN, "(v === 'list' || v === 'bm') ? v : 'capture'");
    has('[7] 清单模式藏补素材行', SYNC_FN, "m === 'list'");
    has('[7] 存配置包了 try', SYNC_FN, 'try {');
    has('[7] 抓包为空就用输入的', POOL_FN, 'if (!pulledMedia.images.length && !pulledMedia.videos.length) return typed;');
    has('[7] 链接最多 200 条', FILE_LINKS_FN, 'collectLinks(state.headers, state.rows, 200)');
    has('[7] 链接解析出错给空', FILE_LINKS_FN, 'catch (e) { return []; }');
  }
})();

OUT.then(() => {
  reported = true;
  if (!fails.length) {
    console.log('✓ 表格列与素材来源全部通过（' + pass + ' 项）');
    return;
  }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 表格列与素材来源：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
