/* 2.5.171 02 弹窗的导入流程：startApply / doApply。
   同名预设检测、skipped 后的强制路径、NO_TOKEN 的补一句、成功后的自关。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '02', 'popup.js'), 'utf8').replace(/\r\n/g, '\n');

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
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 300)) + ' 里没有 ' + JSON.stringify(needle));
}
function lacks(name, hay, needle) {
  if (String(hay).indexOf(needle) < 0) { pass++; return; }
  fails.push(name + '：不该有 ' + JSON.stringify(needle));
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

const APPLY = sliceBalanced('  function startApply(tpl) {');
const DO = sliceBalanced('  function doApply(force) {');

/* ---------- 假 DOM ---------- */
function mkClassList(el) {
  return {
    add(c) { const s = new Set(el._cls.split(/\s+/).filter(Boolean)); s.add(c); el._cls = Array.from(s).join(' '); },
    remove(c) { el._cls = el._cls.split(/\s+/).filter((x) => x && x !== c).join(' '); },
    contains(c) { return el._cls.split(/\s+/).indexOf(c) >= 0; },
    toggle(c, on) { if (on === undefined) on = !this.contains(c); if (on) this.add(c); else this.remove(c); },
  };
}

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [], _cls: '', _text: '', _html: '',
    disabled: false, title: '', style: {},
    appendChild(c) { this.children.push(c); return c; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  el.classList = mkClassList(el);
  Object.defineProperty(el, 'className', { get() { return el._cls; }, set(v) { el._cls = String(v); } });
  Object.defineProperty(el, 'innerHTML', { get() { return el._html; }, set(v) { el._html = String(v); } });
  Object.defineProperty(el, 'textContent', { get() { return el._text; }, set(v) { el._text = String(v); } });
  return el;
}

function boot(o) {
  o = o || {};
  const els = {};
  const ids = [];
  const el = (id) => {
    if (!els[id]) els[id] = mkEl('div');
    return els[id];
  };
  const $ = (id) => { ids.push(id); return el(id); };
  const calls = { send: [], esc: [], close: 0, time: [], fmt: [] };
  const state = { tabId: o.tabId === undefined ? 7 : o.tabId, pending: o.pending };

  const body = 'var state = __state; var modalMode = __modal;\n'
    + 'var $ = __dollar, send = __send, escapeHtml = __esc, metricCount = __metric, fmtTime = __fmt, closeSelf = __close;\n'
    + 'var setTimeout = __st;\n'
    + APPLY + '\n' + DO
    + '\nreturn { startApply: startApply, doApply: doApply, getMode: function () { return modalMode; } };';

  const mod = new Function(
    '__state', '__modal', '__dollar', '__send', '__esc', '__metric', '__fmt', '__close', '__st',
    body
  )(
    state, o.mode || '',
    $,
    (type, payload) => {
      calls.send.push([type, payload]);
      const key = 'send_' + type;
      return Promise.resolve(o[key] === undefined ? { ok: true } : o[key]);
    },
    (s) => { calls.esc.push(String(s)); return String(s); },
    () => (o.metric === undefined ? 0 : o.metric),
    (ms) => { calls.fmt.push(ms); return 'T' + ms; },
    () => { calls.close++; },
    (fn, ms) => { calls.time.push(ms); calls.timers = calls.timers || []; calls.timers.push(fn); }
  );
  return { mod, els, ids, calls, state, $ };
}

function drain(n) {
  let p = Promise.resolve();
  for (let i = 0; i < (n || 80); i++) p = p.then(() => {});
  return p;
}

const TPL = {
  name: '我的布局',
  preset: { name: '我的布局', columns: [{ column_id: 'c1' }, { column_id: 'c2' }, { column_id: 'c3' }] },
  customMetrics: [{ id: 'm1' }],
};

const PROBE_OK = {
  ok: true,
  accountId: '123',
  current: { name: '当前布局', columns: ['c1', 'x1', 'x2'] },
  presets: [{ name: '别的' }],
};

/* ========== [1] startApply：没连上就不动 ========== */
{
  const b = boot({ tabId: 0 });
  b.mod.startApply(TPL);
  eq('[1] 没 tabId 就什么都不做', b.calls.send.length, 0);
  eq('[1] 也不碰界面', b.ids.length, 0);
}

/* ========== [2] 打开模态框 ========== */
{
  const b = boot({ send_probe: PROBE_OK });
  b.mod.startApply(TPL);
  eq('[2] 标题', b.$('mTitle')._text, '导入前确认');
  eq('[2] 先写正在读', b.$('mBody')._html, '<div class="empty-mini">正在读取目标账户当前布局…</div>');
  eq('[2] 露出来', b.$('modal').classList.contains('hidden'), false);
  eq('[2] 确认按钮露出来', b.$('mOk').classList.contains('hidden'), false);
  eq('[2] 确认按钮文案', b.$('mOk')._text, '确认导入并刷新');
  eq('[2] 确认按钮先禁用', b.$('mOk').disabled, true);
  eq('[2] 停止按钮藏起来', b.$('mStop').classList.contains('hidden'), true);
  eq('[2] 取消按钮文案', b.$('mCancel')._text, '取消');
  eq('[2] 发了 probe', b.calls.send[0][0], 'probe');
}

/* ========== [3] probe 失败 ========== */
{
  const b = boot({ send_probe: { ok: false, error: '读不到页面' } });
  b.mod.startApply(TPL);
  await drain();
  has('[3] 报错误', b.$('mBody')._html, 'note-err');
  has('[3] 带原因', b.$('mBody')._html, '读不到页面');
  eq('[3] 确认按钮仍禁用', b.$('mOk').disabled, true);
  eq('[3] 没记待导入', b.state.pending, undefined);
}
{
  const b = boot({ send_probe: { ok: false } });
  b.mod.startApply(TPL);
  await drain();
  has('[3b] 没给原因也有兜底', b.$('mBody')._html, '读取目标账户失败');
}

/* ========== [4] 正常：差异清单 ========== */
{
  const b = boot({ send_probe: PROBE_OK, metric: 2 });
  b.mod.startApply(TPL);
  await drain();
  const html = b.$('mBody')._html;
  has('[4] 目标账户', html, '目标账户：act_123');
  has('[4] 当前预设名', html, '当前预设：当前布局');
  has('[4] 相同列数', html, '<b class="num">1</b>');
  has('[4] 新增列数', html, '+2');
  has('[4] 缺失列数', html, '-2');
  has('[4] 三条色带', html, '<i class="same" style="width:20%"></i>');
  has('[4] 图例', html, '相同');
  has('[4] 新增列清单', html, 'c2、c3');
  has('[4] 缺失列清单', html, 'x1、x2');
  has('[4] 指标提醒', html, '模板含 2 个自定义指标');
  has('[4] 刷新提醒', html, '导入后页面会自动刷新');
  eq('[4] 确认按钮可点了', b.$('mOk').disabled, false);
  eq('[4] 记下待导入', b.state.pending && b.state.pending.name, '我的布局');
  eq('[4] 模式还是 apply', b.mod.getMode(), 'apply');
}
{
  /* 目标为空：全是新增，分母兜底成 1 */
  const b = boot({ send_probe: { ok: true, current: null } });
  b.mod.startApply(TPL);
  await drain();
  const html = b.$('mBody')._html;
  has('[5] 目标户没预设', html, '当前预设：无');
  has('[5] 新增 3 个', html, '+3');
  has('[5] 一个都没有时宽度是 0', html, '<i class="same" style="width:0%"></i>');
  has('[5] 户号缺省用问号', html, 'act_?');
}
{
  /* 新增超过 10 个：只列前 10 个 */
  const many = { name: '多列', preset: { columns: Array.from({ length: 13 }, (_, i) => ({ column_id: 'c' + i })) }, customMetrics: [] };
  const b = boot({ send_probe: { ok: true, current: null } });
  b.mod.startApply(many);
  await drain();
  const html = b.$('mBody')._html;
  has('[6] 只列前 10 个', html, 'c9');
  lacks('[6] 第 11 个不出现', html, 'c10');
  has('[6] 加省略号', html, '…');
  lacks('[6] 没有指标就不提', html, '自定义指标，导入时');
}

{
  /* 三项全是 0：分母必须兜底成 1，否则 0/0 变 NaN% */
  const b = boot({ send_probe: { ok: true, current: null } });
  b.mod.startApply({ name: '空模板', preset: { columns: [] }, customMetrics: [] });
  await drain();
  const html = b.$('mBody')._html;
  has('[5b] 三项全 0 时分母兜底', html, '<i class="same" style="width:0%"></i>');
  lacks('[5b] 不出 NaN', html, 'NaN');
}

/* ========== [7] 同名预设 ========== */
{
  const b = boot({ send_probe: Object.assign({}, PROBE_OK, { presets: [{ name: ' 我的布局 ' }] }) });
  b.mod.startApply(TPL);
  await drain();
  const html = b.$('mBody')._html;
  has('[7] 先说已经有', html, '这个户里已经有 1 份同名预设');
  has('[7] 说明默认不新建', html, '默认不再新建');
  eq('[7] 按钮换文案', b.$('mOk')._text, '仍然新建一份');
  eq('[7] 切到强制模式', b.mod.getMode(), 'applyForce');
  eq('[7] 警告在最前面', html.indexOf('同名预设') < html.indexOf('目标账户'), true);
}
{
  /* 名字大小写与前后空格不影响判重 */
  const b = boot({ send_probe: Object.assign({}, PROBE_OK, { presets: [{ name: '我的布局' }] }) });
  const tpl = { name: '  我的布局  ', preset: { columns: [] }, customMetrics: [] };
  b.mod.startApply(tpl);
  await drain();
  has('[8] 去掉空格仍算同名', b.$('mBody')._html, '同名预设');
}

/* ========== [9] doApply：没待导入就不动 ========== */
{
  const b = boot({});
  b.mod.doApply(false);
  eq('[9] 没 pending 不发请求', b.calls.send.length, 0);
}

/* ========== [10] doApply：进行中 ========== */
{
  const b = boot({ pending: TPL, metric: 1 });
  b.mod.doApply(false);
  eq('[10] 按钮禁用', b.$('mOk').disabled, true);
  eq('[10] 按钮文案', b.$('mOk')._text, '正在导入…');
  has('[10] 说明会建指标', b.$('mBody')._html, '正在创建预设与自定义指标');
  has('[10] 提醒别关', b.$('mBody')._html, '请勿关闭页面');
  const req = b.calls.send[0];
  eq('[10] 请求类型', req[0], 'apply');
  eq('[10] 只传预设与指标', Object.keys(req[1]).sort(), ['force', 'template']);
  eq('[10] template 里只有两项', Object.keys(req[1].template).sort(), ['customMetrics', 'preset']);
  eq('[10] force 传 false', req[1].force, false);
}
{
  const b = boot({ pending: TPL, metric: 0 });
  b.mod.doApply(true);
  has('[10b] 没有指标就不提', b.$('mBody')._html, '正在创建预设…');
  eq('[10b] force 传 true', b.calls.send[0][1].force, true);
}

/* ========== [11] doApply：skipped ========== */
{
  const b = boot({ pending: TPL, send_apply: { ok: true, skipped: true } });
  b.mod.doApply(false);
  await drain();
  const html = b.$('mBody')._html;
  has('[11] 说清没建', html, '这次没有再建一份');
  has('[11] 给两条路', html, '仍然新建一份');
  eq('[11] 按钮换文案', b.$('mOk')._text, '仍然新建一份');
  eq('[11] 按钮可点', b.$('mOk').disabled, false);
  eq('[11] 切到强制模式', b.mod.getMode(), 'applyForce');
  eq('[11] 不关窗', b.calls.close, 0);
}

/* ========== [12] doApply：失败 ========== */
{
  const b = boot({ pending: TPL, send_apply: { ok: false, error: '令牌过期', code: 'NO_TOKEN' } });
  b.mod.doApply(false);
  await drain();
  const html = b.$('mBody')._html;
  has('[12] 报错误', html, 'note-err');
  has('[12] 带原因', html, '令牌过期');
  has('[12] 没令牌补一句', html, '请刷新 Ads Manager 页面后重试');
  eq('[12] 按钮恢复', [b.$('mOk')._text, b.$('mOk').disabled], ['确认导入并刷新', false]);
  eq('[12] 诊断标红', b.$('diagPill')._text, '有错误');
  eq('[12] 错误条露出来', b.$('dErr').classList.contains('hidden'), false);
  eq('[12] 错误条内容', b.$('dErr')._text, '令牌过期');
  eq('[12] 不关窗', b.calls.close, 0);
}
{
  const b = boot({ pending: TPL, send_apply: { ok: false, error: '别的原因' } });
  b.mod.doApply(false);
  await drain();
  lacks('[13] 别的原因不补刷新提示', b.$('mBody')._html, '请刷新 Ads Manager');
  has('[13] 照样报出来', b.$('mBody')._html, '别的原因');
}

/* ========== [14] doApply：成功 ========== */
{
  const b = boot({ pending: TPL, send_apply: { ok: true, metricsCreated: 3 } });
  b.mod.doApply(false);
  await drain();
  const html = b.$('mBody')._html;
  has('[14] 说成功', html, 'note-ok');
  has('[14] 报指标数', html, '已处理 3 个自定义指标');
  has('[14] 说明会刷新', html, '页面将在 1 秒后刷新');
  has('[14] 记最近一次', b.$('dLast')._text, '导入成功 T');
  eq('[14] 等一会再关窗', b.calls.time, [1400]);
  eq('[14] 记了当前时间', b.calls.fmt.length, 1);
}
{
  const b = boot({ pending: TPL, send_apply: { ok: true } });
  b.mod.doApply(false);
  await drain();
  lacks('[15] 没指标就不提括号', b.$('mBody')._html, '已处理');
  has('[15] 照样说成功', b.$('mBody')._html, '导入成功');
}

/* ========== [16] 源码守护 ========== */
const guards = [
  ['[16] 没连上就不动', () => APPLY.indexOf('if (!state.tabId) return;') >= 0],
  ['[16] 先禁用确认按钮', () => APPLY.indexOf("$('mOk').disabled = true;") >= 0],
  ['[16] 分母兜底成 1', () => APPLY.indexOf('Math.max(1, same + added.length + missing.length)') >= 0],
  ['[16] 新增列只列前 10', () => APPLY.indexOf('added.slice(0, 10)') >= 0],
  ['[16] 缺失列只列前 10', () => APPLY.indexOf('missing.slice(0, 10)') >= 0],
  ['[16] 同名判断去空格转小写', () => APPLY.indexOf("String(p.name || '').trim().toLowerCase() === wantName") >= 0],
  ['[16] 同名时切强制模式', () => APPLY.indexOf("modalMode = 'applyForce';") >= 0],
  ['[16] 有同名把警告插到最前', () => APPLY.indexOf("html = '<div class=\"note note-warn\"") >= 0],
  ['[16] 没 pending 就返回', () => DO.indexOf('if (!state.pending) return;') >= 0],
  ['[16] 只传两项', () => DO.indexOf('template: { preset: tpl.preset, customMetrics: tpl.customMetrics }') >= 0],
  ['[16] skipped 单独处理', () => DO.indexOf('if (r.ok && r.skipped) {') >= 0],
  ['[16] NO_TOKEN 补一句', () => DO.indexOf("r.code === 'NO_TOKEN'") >= 0],
  ['[16] 成功后 1400ms 关窗', () => DO.indexOf('setTimeout(closeSelf, 1400)') >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 导入流程：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 导入流程全部通过（' + pass + ' 项）');
