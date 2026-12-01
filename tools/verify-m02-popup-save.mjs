// 02/popup.js · 存模板 / 批量横幅
// 跑法：node tools/verify-m02-popup-save.mjs
//
// 两个都很短。坏了的表现：存了但列表不刷新（以为没存上）、名字永远「未命名模板」、
// 批量跑着横幅不出现、横幅里的成功数把「跳过」也算进去。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', '02', 'popup.js');

const fails = [];
let n = 0;

process.on('exit', () => {
  if (!fails.length) {
    console.log('\n✓ 存模板与批量横幅全部通过（' + n + ' 项）');
    return;
  }
  console.log('\n✗ ' + fails.length + ' 项没过（共 ' + n + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exitCode = 1;
});

function ok(name, cond, extra) {
  n++;
  if (cond) return;
  fails.push(name + (extra ? '：' + extra : ''));
}
function eq(name, got, want) {
  n++;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) return;
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function has(name, hay, needle) {
  n++;
  if (String(hay).indexOf(needle) >= 0) return;
  fails.push(name + '：找不到 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const src = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
  const at = src.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let depth = 0;
  let started = false;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(at, i + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}

const FN_SAVE = sliceBalanced('function saveCurrent() {');
const FN_BANNER = sliceBalanced('function updateBanner(job) {');

function mkEl(v) {
  const set = new Set();
  const el = {
    value: v === undefined ? '' : v,
    textContent: '',
    classList: {
      toggle(c, on) {
        if (on) set.add(c);
        else set.delete(c);
        return set.has(c);
      },
      contains: (c) => set.has(c),
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      _set: set,
    },
  };
  return el;
}

function boot(o) {
  o = o || {};
  const calls = { save: 0, render: 0, toast: [] };
  const els = {
    tplName: mkEl(o.nameInput === undefined ? '' : o.nameInput),
    batchBanner: mkEl(),
    batchBannerText: mkEl(),
  };
  if (o.noBanner) delete els.batchBanner;
  if (o.noBannerText) delete els.batchBannerText;
  if (o.bannerHidden) els.batchBanner.classList.add('hidden');

  const state = {};
  if (o.noCapture) state.capture = null;
  else {
    state.capture = {
      preset: o.preset === undefined ? { name: '抓到的模板' } : o.preset,
      customMetrics: o.metrics,
      accountId: o.accountId === undefined ? 'act_9' : o.accountId,
    };
  }
  state.templates = o.templates || [];

  const now = o.now === undefined ? 1760000000000 : o.now;
  const rand = o.rand === undefined ? 0.123456 : o.rand;

  const mod = new Function(
    '$',
    'state',
    'saveTemplates',
    'renderTemplates',
    'toast',
    'Date',
    'Math',
    FN_SAVE + '\n' + FN_BANNER + '\nreturn { saveCurrent, updateBanner };'
  )(
    (id) => els[id] || null,
    state,
    () => {
      calls.save++;
    },
    () => {
      calls.render++;
    },
    (m, t) => calls.toast.push([m, t]),
    { now: () => now },
    { random: () => rand }
  );
  return { mod, state, els, calls };
}

// ── [1] 没有抓到的布局就什么都不做 ───────────────────────────────────
{
  const b = boot({ noCapture: true });
  let threw = null;
  try {
    b.mod.saveCurrent();
  } catch (e) {
    threw = e;
  }
  ok('[1] 没抓到时不该抛（不该读到空对象的属性）', threw === null, threw && threw.message);
  eq('[1] 不存', b.calls.save, 0);
  eq('[1] 不重画', b.calls.render, 0);
  eq('[1] 不提示', b.calls.toast, []);
  eq('[1] 模板列表不动', b.state.templates.length, 0);
}

// ── [2] 名字的三档回落 ───────────────────────────────────────────────
{
  const b = boot({ nameInput: '我的模板' });
  b.mod.saveCurrent();
  eq('[2] 输入框有值就用它', b.state.templates[0].name, '我的模板');
  eq('[2] 提示带名字', b.calls.toast[0], ['已保存模板「我的模板」', 'ok']);
}
{
  const b = boot({ nameInput: '   ' });
  b.mod.saveCurrent();
  eq('[2] 全是空格就去空白后回落', b.state.templates[0].name, '抓到的模板');
}
{
  const b = boot({ nameInput: '', preset: { name: '预设甲' } });
  b.mod.saveCurrent();
  eq('[2] 输入空就用布局名', b.state.templates[0].name, '预设甲');
}
{
  const b = boot({ nameInput: '', preset: {} });
  b.mod.saveCurrent();
  eq('[2] 布局也没名就给未命名', b.state.templates[0].name, '未命名模板');
}
{
  const b = boot({ nameInput: '  两侧空白  ' });
  b.mod.saveCurrent();
  eq('[2] 名字两头去空白', b.state.templates[0].name, '两侧空白');
}

// ── [3] 存下来的那个对象 ─────────────────────────────────────────────
{
  const preset = { name: '甲', columns: [] };
  const b = boot({ nameInput: 'x', preset, metrics: [{ name: 'M1' }], accountId: 'act_77', now: 1760000000000, rand: 0.123456789 });
  b.mod.saveCurrent();
  const t = b.state.templates[0];
  eq('[3] id 前缀 tpl_', t.id.split('_')[0], 'tpl');
  eq('[3] id 带时间戳', t.id.split('_')[1], '1760000000000');
  eq('[3] id 带四位随机', t.id.split('_')[2].length, 4);
  eq('[3] 存了账户号', t.accountId, 'act_77');
  eq('[3] 存了保存时间', t.savedAt, 1760000000000);
  eq('[3] 存了指标', t.customMetrics, [{ name: 'M1' }]);
  // 存模板不能把 capture 里那个对象直接挂进去：那样改名会倒着污染已抓取的布局
  ok('[3] 布局是拷出来的新对象（不回挂 capture）', t.preset !== preset && t.preset.name === 'x');
  eq('[3] 布局内容跟着模板名走', preset.name, '甲');
}
{
  const b = boot({ nameInput: 'x', metrics: undefined });
  b.mod.saveCurrent();
  eq('[3] 没指标给空数组', b.state.templates[0].customMetrics, []);
}
{
  const b = boot({ nameInput: 'x', accountId: null });
  b.mod.saveCurrent();
  eq('[3] 账户号原样照抄（不兜底）', 'accountId' in b.state.templates[0], true);
  eq('[3] 传 null 就存 null', b.state.templates[0].accountId, null);
}
{
  const b = boot({ nameInput: 'a', now: 1, rand: 0.1 });
  b.mod.saveCurrent();
  const first = b.state.templates[0].id;
  const b2 = boot({ nameInput: 'a', now: 1, rand: 0.1 });
  b2.state.templates.push({ id: 'old' });
  b2.mod.saveCurrent();
  eq('[3] 同时间同随机下 id 会撞（钉住现状）', b2.state.templates[1].id, first);
  eq('[3] 但都推得进去', b2.state.templates.length, 2);
}

// ── [4] 存完三件事 ───────────────────────────────────────────────────
{
  const b = boot({ nameInput: 'x' });
  b.mod.saveCurrent();
  eq('[4] 推进列表了', b.state.templates.length, 1);
  eq('[4] 存盘一次', b.calls.save, 1);
  eq('[4] 重画一次', b.calls.render, 1);
  eq('[4] 提示一次', b.calls.toast.length, 1);
  eq('[4] 提示是 ok', b.calls.toast[0][1], 'ok');
}
{
  const b = boot({ nameInput: 'x', templates: [{ id: 'a' }, { id: 'b' }] });
  b.mod.saveCurrent();
  eq('[4] 追加在后面不覆盖', b.state.templates.length, 3);
  eq('[4] 前面那个还在', b.state.templates[0].id, 'a');
  eq('[4] 新的在最后', b.state.templates[2].name, 'x');
}

// ── [5] 批量横幅：不跑就藏 ───────────────────────────────────────────
{
  const b = boot({});
  b.els.batchBannerText.textContent = '上一轮的旧文案';
  let threw = null;
  try {
    b.mod.updateBanner(null);
  } catch (e) {
    threw = e;
  }
  ok('[5] 没 job 时不该抛（不该读到 null 的属性）', threw === null, threw && threw.message);
  eq('[5] 没 job 藏起来', b.els.batchBanner.classList.contains('hidden'), true);
  eq('[5] 不跑就不动文案（钉住现状）', b.els.batchBannerText.textContent, '上一轮的旧文案');
}
{
  const b = boot({});
  b.mod.updateBanner({ state: 'done', accounts: [{ state: 'ok' }] });
  eq('[5] 跑完了也藏', b.els.batchBanner.classList.contains('hidden'), true);
}
{
  const b = boot({});
  let threw = null;
  try {
    b.mod.updateBanner(undefined);
  } catch (e) {
    threw = e;
  }
  ok('[5] undefined 时不该抛', threw === null, threw && threw.message);
  eq('[5] undefined 也藏', b.els.batchBanner.classList.contains('hidden'), true);
}

// ── [6] 批量横幅：跑着就露 ───────────────────────────────────────────
{
  const b = boot({ bannerHidden: true });
  b.mod.updateBanner({
    state: 'running',
    accounts: [{ state: 'ok' }, { state: 'ok' }, { state: 'pending' }],
    doneCount: 2,
  });
  eq('[6] 跑着就露出来', b.els.batchBanner.classList.contains('hidden'), false);
  eq('[6] 文案带进度', b.els.batchBannerText.textContent, '批量应用 2/3 · 成功 2');
}
{
  const b = boot({});
  b.mod.updateBanner({ state: 'running', accounts: [], doneCount: 0 });
  eq('[6] 还没开始时写成 0/0', b.els.batchBannerText.textContent, '批量应用 0/0 · 成功 0');
}
{
  const b = boot({});
  b.mod.updateBanner({ state: 'running' });
  eq('[6] 连 accounts 都没有也写得出来', b.els.batchBannerText.textContent, '批量应用 0/0 · 成功 0');
}
{
  const b = boot({});
  b.mod.updateBanner({ state: 'running', accounts: [{ state: 'ok' }] });
  eq('[6] 没有 doneCount 就写 0', b.els.batchBannerText.textContent, '批量应用 0/1 · 成功 1');
}

// ── [7] 跳过要单独数；只有「本来就有同名」才算跳过，没跑到的不算 ──────
{
  const b = boot({});
  b.mod.updateBanner({
    state: 'running',
    accounts: [
      { state: 'ok' },
      { state: 'skipped', skipKind: 'dup', reason: '同名' },
      { state: 'skipped', skipKind: 'cancelled', reason: '已停止' },
      { state: 'failed' },
    ],
    doneCount: 2,
  });
  eq('[7] 只有同名的才算跳过', b.els.batchBannerText.textContent, '批量应用 2/4 · 成功 1 · 跳过 1');
}
{
  const b = boot({});
  b.mod.updateBanner({ state: 'running', accounts: [{ state: 'skipped' }], doneCount: 1 });
  eq('[7] 没原因的跳过不写那一段', b.els.batchBannerText.textContent, '批量应用 1/1 · 成功 0');
}
{
  const b = boot({});
  b.mod.updateBanner({
    state: 'running',
    accounts: [
      { state: 'skipped', skipKind: 'dup', reason: 'a' },
      { state: 'skipped', skipKind: 'dup', reason: 'b' },
    ],
    doneCount: 2,
  });
  eq('[7] 两条同名跳过就写 2', b.els.batchBannerText.textContent, '批量应用 2/2 · 成功 0 · 跳过 2');
}
{
  const b = boot({});
  b.mod.updateBanner({
    state: 'running',
    accounts: [
      { state: 'skipped', skipKind: 'cancelled', reason: '已停止' },
      { state: 'skipped', skipKind: 'closed', reason: '页面已关闭' },
    ],
    doneCount: 2,
  });
  // 停止/关页不是「跳过」，它们根本没碰过这个户，不该混进同名计数里
  eq('[7] 停止和关页不算跳过', b.els.batchBannerText.textContent, '批量应用 2/2 · 成功 0');
}
{
  const b = boot({});
  b.mod.updateBanner({
    state: 'running',
    accounts: [{ state: 'failed', reason: '权限' }, { state: 'ok', reason: '' }],
    doneCount: 2,
  });
  eq('[7] 失败的带原因也不算跳过', b.els.batchBannerText.textContent, '批量应用 2/2 · 成功 1');
}

// ── [8] 守护 ─────────────────────────────────────────────────────────
has('[8] 没抓到就返回', FN_SAVE, 'if (!state.capture) return;');
has('[8] 名字三档回落', FN_SAVE, "($('tplName').value || '').trim() || (state.capture.preset.name || '未命名模板')");
has('[8] id 拼时间戳和随机', FN_SAVE, "'tpl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)");
has('[8] 指标兜底空数组', FN_SAVE, 'customMetrics: state.capture.customMetrics || []');
has('[8] 存完存盘', FN_SAVE, 'saveTemplates();');
has('[8] 存完重画', FN_SAVE, 'renderTemplates();');
has('[8] 存完提示', FN_SAVE, "toast('已保存模板「' + name + '」', 'ok');");
has('[8] 横幅只认 running', FN_BANNER, "job && job.state === 'running'");
has('[8] 不跑就直接返回', FN_BANNER, 'if (!running) return;');
has('[8] 跳过只认 dup', FN_BANNER, "a.state === 'skipped' && a.skipKind === 'dup'");
has('[8] 进度用 doneCount', FN_BANNER, '(job.doneCount || 0)');
n++;
