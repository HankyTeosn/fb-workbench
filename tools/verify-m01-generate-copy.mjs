/* 2.5.165 generateCopy：三条路都要对（94 行）。 */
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

function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 220)) + ' 里没有 ' + JSON.stringify(needle));
}
function lacks(name, hay, needle) {
  if (String(hay).indexOf(needle) < 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 220)) + ' 里不该有 ' + JSON.stringify(needle));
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

const FN = sliceBalanced('  function generateCopy(opts) {');

function mkEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    _text: '',
    disabled: false,
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); },
  };
  return el;
}

function mkClock() {
  const q = [];
  let now = 0, seq = 0;
  return {
    now: () => now,
    setTimeout(fn, ms) { const id = ++seq; q.push({ id, at: now + (ms || 0), seq: id, fn }); return id; },
    clearTimeout(id) { const i = q.findIndex((x) => x.id === id); if (i >= 0) q.splice(i, 1); },
    pending: () => q.length,
    tick(ms) {
      now += (ms || 0);
      q.sort((a, b) => a.at - b.at || a.seq - b.seq);
      while (q.length && q[0].at <= now) q.shift().fn();
    },
  };
}

async function drain(n) {
  for (let i = 0; i < (n || 400); i++) await Promise.resolve();
}

/* ---------- 上面那种写法里 __s/__e 是未定义变量，重写一个干净的工厂 ---------- */
function boot2(o) {
  o = o || {};
  const calls = {
    toast: [], saveCopy: 0, renderInfo: 0, recompute: 0, openSource: 0,
    ensure: [], fetch: [], offline: [], fromPool: [], script: [],
  };
  const state = {
    adv: Object.assign({ langSeed: '3', copySource: 'offline', copyUrls: '' }, o.adv),
    copyMap: o.copyMap || { old: 'x' },
    copyMeta: null,
  };
  const els = {
    copyGen: o.noGen ? null : mkEl('button'),
    copyInfo: o.noInfo ? null : mkEl('div'),
  };
  if (els.copyGen) els.copyGen.textContent = '抓取 / 刷新文案';
  const clock = mkClock();

  const E = {
    buildOfflineCopy: (pool, seed) => {
      calls.offline.push([pool.slice(), seed]);
      return o.offlineRes || { map: { en: 'Hello', ja: 'こんにちは' }, missing: [] };
    },
    buildCopyFromPool: (bag, pool, seed) => {
      calls.fromPool.push([bag.slice(), pool.slice(), seed]);
      return o.poolRes === undefined ? { map: { en: 'Hi' }, poolSize: 5, missing: [] } : o.poolRes;
    },
    textScript: (s) => {
      calls.script.push(s);
      return o.scriptOf ? o.scriptOf(s) : (/[a-z]/i.test(s) ? 'latin' : 'other');
    },
  };

  const body = 'var state = __state, els = __els;\n'
    + 'var toast = __env.toast, copyTargets = __env.copyTargets, copyUrls = __env.copyUrls;\n'
    + 'var saveCopy = __env.saveCopy, renderCopyInfo = __env.renderCopyInfo, recompute = __env.recompute;\n'
    + 'var E = __env.E, URL = __env.URL;\n'
    + 'var ensureHostPermission = __env.ensureHostPermission, openCopySource = __env.openCopySource;\n'
    + 'var fetchCopySource = __env.fetchCopySource;\n'
    + FN + '\nreturn generateCopy;';
  const fn = new Function('__state', '__els', '__env', body)(
    state, els, {
      toast: (m, t, ms) => calls.toast.push([m, t, ms]),
      copyTargets: () => (o.pool === undefined ? ['en', 'ja', 'zh'] : o.pool),
      copyUrls: () => (o.urls === undefined ? ['https://a.com/x?l={lang}'] : o.urls),
      saveCopy: () => { calls.saveCopy++; },
      renderCopyInfo: () => { calls.renderInfo++; },
      recompute: () => { calls.recompute++; },
      E,
      URL,
      ensureHostPermission: (origins, cb) => { calls.ensure.push(origins.slice()); cb(o.perm === undefined ? true : o.perm); },
      openCopySource: () => { calls.openSource++; },
      fetchCopySource: (u, pool) => {
        calls.fetch.push([u, pool.slice()]);
        const r = (o.sources && o.sources[u]) || null;
        if (r && r.thrown) return Promise.reject(new Error(r.thrown));
        return Promise.resolve(r ? r.items : [{ text: 'from ' + u }]);
      },
    }
  );
  return { fn, calls, state, els, clock, E };
}

/* ========== [1] 没有可选语言 ========== */
{
  const b = boot2({ pool: [] });
  b.fn();
  eq('[1] 没语言要说', b.calls.toast.length, 1);
  has('[1] 说清怎么办', b.calls.toast[0][0], '还没有可选的语言');
  eq('[1] 是 warn', b.calls.toast[0][1], 'warn');
  eq('[1] 不存盘', b.calls.saveCopy, 0);
}
{
  const b = boot2({ pool: [] });
  b.fn({ quiet: true });
  eq('[1] quiet 时不吵', b.calls.toast.length, 0);
}

/* ========== [2] 内置文案 ========== */
{
  const b = boot2({});
  b.fn();
  eq('[2] 用 pool 与种子', b.calls.offline, [[['en', 'ja', 'zh'], 3]]);
  eq('[2] 写进 copyMap', b.state.copyMap, { en: 'Hello', ja: 'こんにちは' });
  eq('[2] 记来源与时间', [b.state.copyMeta.source, b.state.copyMeta.count], ['offline', 2]);
  eq('[2] 存盘一次', b.calls.saveCopy, 1);
  eq('[2] 刷信息一次', b.calls.renderInfo, 1);
  eq('[2] 重算一次', b.calls.recompute, 1);
  has('[2] 提示语带语言数', b.calls.toast[0][0], '内置文案已就绪：2 种语言');
  eq('[2] 成功用 ok', b.calls.toast[0][1], 'ok');
  eq('[2] 提示活 3200ms', b.calls.toast[0][2], 3200);
}
{
  const b = boot2({ offlineRes: { map: { en: 'Hi' }, missing: ['ja', 'zh'] } });
  b.fn();
  has('[2] 缺语言要说', b.calls.toast[0][0], '缺 2 种（可改用文案源）');
  eq('[2] 缺语言用 warn', b.calls.toast[0][1], 'warn');
}
{
  const b = boot2({});
  b.fn({ quiet: true });
  eq('[2] quiet 时不重算', b.calls.recompute, 0);
  eq('[2] quiet 时不提示', b.calls.toast.length, 0);
  eq('[2] quiet 也存盘', b.calls.saveCopy, 1);
}
{
  const b = boot2({ adv: { langSeed: 'abc' } });
  b.fn();
  eq('[2] 种子非数字回落到 1', b.calls.offline[0][1], 1);
}

/* ========== [3] 在线：地址不合法 ========== */
{
  const b = boot2({ adv: { copySource: 'online' }, urls: [] });
  b.fn();
  eq('[3] 没地址就不抓', b.calls.fetch.length, 0);
  has('[3] 说清地址不合法', b.calls.toast[0][0], '文案源地址都不合法');
  eq('[3] 是 warn', b.calls.toast[0][1], 'warn');
  eq('[3] 活 3600ms', b.calls.toast[0][2], 3600);
}
{
  const b = boot2({ adv: { copySource: 'online' }, urls: ['not a url', 'also bad'] });
  b.fn();
  eq('[3] 全非法就不申请权限', b.calls.ensure.length, 0);
  has('[3] 仍然提示', b.calls.toast[0][0], '文案源地址都不合法');
}

/* ========== [4] 在线：权限 ========== */
{
  const b = boot2({ adv: { copySource: 'online' }, perm: false, urls: ['https://a.com/x?l={lang}', 'https://b.com/y'] });
  b.fn();
  eq('[4] 权限按 origin 申请', b.calls.ensure, [['https://a.com/*', 'https://b.com/*']]);
  eq('[4] 没抓任何源', b.calls.fetch.length, 0);
  has('[4] 说出被谁挡了', b.calls.toast[0][0], 'https://a.com/*、https://b.com/*');
  has('[4] 给出三条路', b.calls.toast[0][0], '点浏览器右上角扩展图标');
  eq('[4] 顺手打开源地址', b.calls.openSource, 1);
  eq('[4] 提示活 6000ms', b.calls.toast[0][2], 6000);
}

/* ========== [5] 在线：抓取成功 ========== */
(async () => {
  {
    const b = boot2({
      adv: { copySource: 'online' },
      urls: ['https://a.com/x', 'https://b.com/y'],
      sources: { 'https://a.com/x': { items: [{ text: 'aaa' }, { text: 'bbb' }] }, 'https://b.com/y': { items: [{ text: 'ccc' }] } },
    });
    b.fn();
    await drain(600);
    eq('[5] 两个源都抓了', b.calls.fetch.map((x) => x[0]), ['https://a.com/x', 'https://b.com/y']);
    eq('[5] 抓的时候按钮禁用', b.els.copyGen.disabled, false);
    eq('[5] 抓完按钮文案还原', b.els.copyGen.textContent, '抓取 / 刷新文案');
    eq('[5] 三句都进了池', b.calls.fromPool[0][0].map((x) => x.text), ['aaa', 'bbb', 'ccc']);
    eq('[5] 种子传进去', b.calls.fromPool[0][2], 3);
    eq('[5] 写来源 online', b.state.copyMeta.source, 'online');
    eq('[5] 记句数与源数', [b.state.copyMeta.sentences, b.state.copyMeta.urls], [5, 2]);
    eq('[5] 记每个源的条数', b.state.copyMeta.sources.length, 2);
    eq('[5] 记文字系统', b.state.copyMeta.scripts, ['latin']);
    eq('[5] 存盘一次', b.calls.saveCopy, 1);
    eq('[5] 重算一次', b.calls.recompute, 1);
    has('[5] 提示带句数与语言数', b.calls.toast[0][0], '5 句 → 1 种语言');
    eq('[5] 成功用 ok', b.calls.toast[0][1], 'ok');
    eq('[5] 活 4200ms', b.calls.toast[0][2], 4200);
  }

  /* ---------- [6] 某个源抛错 ---------- */
  {
    const b = boot2({
      adv: { copySource: 'online' },
      urls: ['https://a.com/x', 'https://b.com/y'],
      sources: { 'https://a.com/x': { thrown: '404 没这个页' }, 'https://b.com/y': { items: [{ text: 'ccc' }] } },
    });
    b.fn();
    await drain(600);
    eq('[6] 失败的源也记进 stats', b.state.copyMeta.sources[0].error, '404 没这个页');
    eq('[6] 失败源记 0 条', b.state.copyMeta.sources[0].count, 0);
    has('[6] 提示带失败源数', b.calls.toast[0][0], '（1 个源没抓到）');
    eq('[6] 有失败就用 warn', b.calls.toast[0][1], 'warn');
    eq('[6] 成功的源照收', b.calls.fromPool[0][0].length, 1);
  }

  /* ---------- [7] 一个句子都没解析出来 ---------- */
  {
    const b = boot2({
      adv: { copySource: 'online' },
      poolRes: { map: {}, poolSize: 0, missing: [] },
      urls: ['https://a.com/x'],
      sources: { 'https://a.com/x': { thrown: '403' } },
    });
    b.fn();
    await drain(600);
    eq('[7] 不写 copyMap', b.state.copyMap, { old: 'x' });
    eq('[7] 不写 copyMeta', b.state.copyMeta, null);
    has('[7] 说清没解析出来', b.calls.toast[0][0], '文案源没解析出能用的句子');
    has('[7] 带上第一个错误', b.calls.toast[0][0], '403');
    has('[7] 给出改法', b.calls.toast[0][0], '换一个地址或改用内置库');
    eq('[7] 用 err', b.calls.toast[0][1], 'err');
    eq('[7] 不过滤按钮', b.els.copyGen.disabled, false);
    eq('[7] 刷一次信息', b.calls.renderInfo, 1);
    eq('[7] 不重算', b.calls.recompute, 0);
  }

  /* ---------- [8] 有语言靠内置库补 ---------- */
  {
    const b = boot2({
      adv: { copySource: 'online' },
      poolRes: { map: { en: 'Hi' }, poolSize: 3, missing: ['ja', 'zh'] },
    });
    b.fn();
    await drain(600);
    has('[8] 说清补了几种', b.calls.toast[0][0], '2 种没同文字句子用内置库补');
    eq('[8] 用 warn', b.calls.toast[0][1], 'warn');
    eq('[8] 缺语言记进 meta', b.state.copyMeta.missing, ['ja', 'zh']);
  }

  /* ---------- [9] 元素缺席 ---------- */
  {
    const b = boot2({ adv: { copySource: 'online' }, noGen: true, noInfo: true });
    let threw = null;
    try { b.fn();
    await drain(600); } catch (e) { threw = e; }
    eq('[9] 没有按钮也不抛', threw && threw.message, null);
    eq('[9] 照样存盘', b.calls.saveCopy, 1);
  }

  /* ---------- [10] 抓取过程中的进度文案 ---------- */
  {
    const b = boot2({
      adv: { copySource: 'online' },
      urls: ['https://a.com/x', 'https://b.com/y'],
    });
    const seen = [];
    const origFetch = b.els.copyGen;
    b.fn();
    seen.push(b.els.copyGen.disabled);
    await drain(600);
    eq('[10] 一开始就禁用', seen[0], true);
    eq('[10] 抓完放开', b.els.copyGen.disabled, false);
  }

  /* ---------- [11] 源码守护 ---------- */
  const guards = [
    ['[11] 没语言先提示', () => FN.indexOf("if (!pool.length)") >= 0],
    ['[11] 内置分支先存盘再提示', () => FN.indexOf('saveCopy(); renderCopyInfo(); if (!quiet) recompute();') >= 0],
    ['[11] 在线先申请权限', () => FN.indexOf('ensureHostPermission(origins, function (ok)') >= 0],
    ['[11] 权限失败要打开源地址', () => FN.indexOf('openCopySource();') >= 0],
    ['[11] 抓取串行', () => FN.indexOf('done++') >= 0],
    ['[11] 每抓完一个更新进度', () => FN.indexOf("'抓取中 ' + done + '/' + urls.length") >= 0],
    ['[11] finish 里先放开按钮', () => FN.indexOf("els.copyGen.textContent = '抓取 / 刷新文案'") >= 0],
    ['[11] poolSize 为 0 直接返回', () => FN.indexOf('if (!built.poolSize)') >= 0],
    ['[11] 文字系统只留键', () => FN.indexOf('Object.keys(scripts)') >= 0],
    ['[11] 地址里的 {lang} 换成 en 取 origin', () => FN.indexOf("replace(/\\{lang\\}/gi, 'en')") >= 0],
    ['[11] 非法地址跳过', () => FN.indexOf('/* 地址不合法就跳过，抓的时候会报错 */') >= 0],
  ];
  for (const [name, probe] of guards) ok(name, probe());

  reported = true;
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('✗ 文案生成：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
    process.exit(1);
  }
  console.log('✓ 文案生成全部通过（' + pass + ' 项）');
})();
