/* 2.5.175 02 弹窗剩下的三块：startBatch / loadPickList / pingAndLoad
 *
 * startBatch 的关键是「已经在跑的任务优先显示进度」——不判的话用户连点两次
 * 就会起第二个批量任务，两个任务同时改同一批账户的布局。
 */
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
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 200)) + ' 里没有 ' + JSON.stringify(needle));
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

const START_BATCH = sliceBalanced('  function startBatch(tpl) {');
const LOAD_PICK = sliceBalanced('  function loadPickList() {');
const LOAD_PICK_REAL = LOAD_PICK.replace('function loadPickList() {', 'function loadPickListReal() {');
const PING = sliceBalanced('  function pingAndLoad() {');

function mkClassList(el) {
  return {
    add(c) { if (!this.contains(c)) el._cls = (el._cls + ' ' + c).trim(); },
    remove(c) { el._cls = el._cls.split(/\s+/).filter((x) => x && x !== c).join(' '); },
    contains(c) { return el._cls.split(/\s+/).indexOf(c) >= 0; },
    toggle(c, on) { if (on === undefined) on = !this.contains(c); if (on) this.add(c); else this.remove(c); },
  };
}

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _cls: '', _text: '', _html: '', disabled: false, style: {},
    appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; },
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
  const $ = (id) => {
    if (!els[id]) els[id] = mkEl('div');
    return els[id];
  };
  const calls = { send: [], renderJob: [], loadPick: 0, loadTpl: 0, loadCur: 0, esc: [] };
  const state = { ping: null };
  const batch = { tpl: null, accounts: [], sel: {}, job: null, view: 'pick' };

  const body = 'var state = __state; var batch = __batch; var modalMode = "";\n'
    + 'var $ = __dollar, send = __send, escapeHtml = __esc;\n'
    + 'var renderJob = __rj, loadPickList = __lp, renderPick = __rp, loadTemplates = __lt, loadCurrent = __lc;\n'
    + START_BATCH + '\n' + LOAD_PICK_REAL + '\n' + PING
    + '\nreturn { startBatch: startBatch, loadPickList: loadPickListReal, pingAndLoad: pingAndLoad,'
    + ' getMode: function () { return modalMode; } };';

  const mod = new Function(
    '__state', '__batch', '__dollar', '__send', '__esc', '__rj', '__lp', '__rp', '__lt', '__lc',
    body
  )(
    state, batch, $,
    (type, payload, opt) => {
      calls.send.push([type, payload, opt]);
      const key = 'send_' + type;
      return Promise.resolve(o[key] === undefined ? { ok: true } : o[key]);
    },
    (s) => { calls.esc.push(String(s)); return String(s); },
    (j) => calls.renderJob.push(j),
    () => { calls.loadPick++; },
    () => { calls.renderPick = (calls.renderPick || 0) + 1; },
    () => { calls.loadTpl++; },
    () => { calls.loadCur++; }
  );
  return { mod, els, calls, state, batch, $ };
}

const drain = async (n) => {
  for (let i = 0; i < (n || 40); i++) await Promise.resolve();
};

const TPL = { name: '我的布局', preset: { columns: [{ column_id: 'c1' }] }, customMetrics: [] };

/* ========== [1] startBatch 的界面 ========== */
{
  const b = boot({ send_batchStatus: { ok: true, job: null } });
  b.mod.startBatch(TPL);
  eq('[1] 记下模板', b.batch.tpl, TPL);
  eq('[1] 视图是 pick', b.batch.view, 'pick');
  eq('[1] 清空上次的选择', b.batch.sel, {});
  eq('[1] 模式进 pick', b.mod.getMode(), 'pick');
  eq('[1] 标题', b.$('mTitle')._text, '批量应用到所有账户');
  eq('[1] 先写正在取列表', b.$('mBody')._html, '<div class="empty-mini">正在获取账号列表…</div>');
  eq('[1] 露出来', b.$('modal').classList.contains('hidden'), false);
  eq('[1] 按钮文案', b.$('mOk')._text, '开始应用');
  eq('[1] 按钮先禁用', b.$('mOk').disabled, true);
  eq('[1] 停止藏起来', b.$('mStop').classList.contains('hidden'), true);
  eq('[1] 取消按钮文案', b.$('mCancel')._text, '取消');
}

/* ========== [2] 已经有一个在跑 ========== */
{
  const job = { state: 'running', doneCount: 1, accounts: [] };
  const b = boot({ send_batchStatus: { ok: true, job: job } });
  b.mod.startBatch(TPL);
  await drain();
  eq('[2] 切到 job 视图', b.batch.view, 'job');
  eq('[2] 直接画进度', b.calls.renderJob, [job]);
  eq('[2] 不去拉账户列表', b.calls.send.filter((x) => x[0] === 'listAccounts').length, 0);
  eq('[2] 也不 loadPickList', b.calls.loadPick, 0);
}

{
  /* job 存在但已经不在 running → 正常走选户 */
  const b = boot({ send_batchStatus: { ok: true, job: { state: 'done' } } });
  b.mod.startBatch(TPL);
  await drain();
  eq('[2] 跑完的不复用', b.calls.renderJob, []);
  eq('[2] 走 loadPickList', b.calls.loadPick, 1);
}

{
  /* batchStatus 失败 → 也走正常流程 */
  const b = boot({ send_batchStatus: { ok: false, error: 'x' } });
  b.mod.startBatch(TPL);
  await drain();
  eq('[2] 查不到进度也拉列表', b.calls.loadPick, 1);
}

{
  /* batchStatus 挂了超时参数 15 秒 */
  const b = boot({ send_batchStatus: { ok: true, job: null } });
  b.mod.startBatch(TPL);
  eq('[2] 查询带 15 秒超时', b.calls.send[0][2], { timeout: 15000 });
  await drain();
}

/* ========== [3] loadPickList ========== */
{
  const b = boot({ send_listAccounts: { ok: true, accounts: [{ id: '1', name: 'a' }], current: '1' } });
  b.mod.loadPickList();
  eq('[3] 拉列表带 120 秒超时', b.calls.send[0][2], { timeout: 120000 });
  await drain();
  eq('[3] 拿到就画选户', b.calls.renderPick, 1);
  eq('[3] 模式不变', b.mod.getMode(), '');
}

{
  const b = boot({ send_listAccounts: { ok: false, error: '令牌过期', code: 'NO_TOKEN' } });
  b.mod.loadPickList();
  await drain();
  eq('[3] 失败进 info 模式', b.mod.getMode(), 'info');
  has('[3] 报错误', b.$('mBody')._html, 'note-err');
  has('[3] 带原因', b.$('mBody')._html, '令牌过期');
  has('[3] NO_TOKEN 补一句', b.$('mBody')._html, '请刷新 Ads Manager 页面后重试');
  eq('[3] 按钮变关闭', b.$('mOk')._text, '关闭');
  eq('[3] 按钮可点', b.$('mOk').disabled, false);
  eq('[3] 不画选户', b.calls.renderPick || 0, 0);
}

{
  const b = boot({ send_listAccounts: { ok: false, error: '别的错' } });
  b.mod.loadPickList();
  await drain();
  has('[3] 照样报错', b.$('mBody')._html, '别的错');
  lacks('[3] 别的错不补刷新提示', b.$('mBody')._html, '请刷新 Ads Manager');
}

{
  const b = boot({ send_listAccounts: { ok: false } });
  b.mod.loadPickList();
  await drain();
  has('[3] 没给原因用兜底', b.$('mBody')._html, '获取账号列表失败');
}

{
  const b = boot({ send_listAccounts: { ok: true, accounts: [] } });
  b.mod.loadPickList();
  await drain();
  eq('[3] 空列表进 info 模式', b.mod.getMode(), 'info');
  has('[3] 说清可能的原因', b.$('mBody')._html, '没取到任何广告账户');
  has('[3] 提到令牌权限', b.$('mBody')._html, '令牌权限不足');
  eq('[3] 按钮变关闭', b.$('mOk')._text, '关闭');
}

{
  const b = boot({ send_listAccounts: { ok: true } });
  b.mod.loadPickList();
  await drain();
  eq('[3] 没有 accounts 字段也当空', b.mod.getMode(), 'info');
}

/* ========== [4] pingAndLoad：连不上 ========== */
{
  const b = boot({ send_ping: { ok: false, error: '页面没响应' } });
  b.mod.pingAndLoad();
  await drain();
  eq('[4] 记下 ping 结果', (b.state.ping || {}).error, '页面没响应');
  eq('[4] 连接标红', b.$('connPill')._cls, 'pill pill-err');
  has('[4] 写未连接', b.$('connPill')._html, '未连接');
  has('[4] 当前布局区写原因', b.$('curPreset')._html, '页面没响应');
  has('[4] 给出改法', b.$('curPreset')._html, '请刷新 Ads Manager 页面后重试');
  eq('[4] 错误条露出来', b.$('dErr').classList.contains('hidden'), false);
  eq('[4] 错误条内容', b.$('dErr')._text, '页面没响应');
  eq('[4] 照样加载模板', b.calls.loadTpl, 1);
  eq('[4] 不去读当前布局', b.calls.loadCur, 0);
}

{
  const b = boot({ send_ping: { ok: false } });
  b.mod.pingAndLoad();
  await drain();
  has('[4] 没给原因用兜底', b.$('curPreset')._html, '无法连接页面');
}

/* ========== [5] pingAndLoad：连上了 ========== */
{
  const b = boot({ send_ping: { ok: true, hasToken: true, accountId: '123', version: '2024.1' } });
  b.mod.pingAndLoad();
  await drain();
  eq('[5] 连接标绿', b.$('connPill')._cls, 'pill pill-ok');
  has('[5] 写已连接', b.$('connPill')._html, '已连接');
  eq('[5] 账户', b.$('acct')._text, 'act_123');
  eq('[5] 诊断面板里也写账户', b.$('dAcct')._text, 'act_123');
  eq('[5] 版本', b.$('dVer')._text, '2024.1');
  eq('[5] 令牌已获取', b.$('dToken')._text, '已获取');
  eq('[5] 读当前布局', b.calls.loadCur, 1);
  eq('[5] 加载模板', b.calls.loadTpl, 1);
  eq('[5] 不显错误条', b.$('dErr').classList.contains('hidden'), b.$('dErr')._cls.indexOf('hidden') >= 0);
}

{
  const b = boot({ send_ping: { ok: true, hasToken: false, accountId: '' } });
  b.mod.pingAndLoad();
  await drain();
  eq('[5] 没令牌标黄', b.$('connPill')._cls, 'pill pill-warn');
  has('[5] 写无令牌', b.$('connPill')._html, '无令牌');
  eq('[5] 没有户号用破折号', b.$('acct')._text, '—');
  eq('[5] 令牌缺失', b.$('dToken')._text, '缺失');
  eq('[5] 露错误条', b.$('dErr').classList.contains('hidden'), false);
  has('[5] 说清怎么拿到令牌', b.$('dErr')._text, '刷新 Ads Manager 页面（F5）');
  eq('[5] 照样读布局', b.calls.loadCur, 1);
}

{
  const b = boot({ send_ping: { ok: true, hasToken: true } });
  b.mod.pingAndLoad();
  await drain();
  eq('[5] 没有版本写待探测', b.$('dVer')._text, '待探测');
}

/* ========== [6] 源码守护 ========== */
const guards = [
  ['[6] 批量先查有没有在跑', () => START_BATCH.indexOf("send('batchStatus', {}, { timeout: 15000 })") >= 0],
  ['[6] 在跑就复用进度', () => START_BATCH.indexOf("s.job && s.job.state === 'running'") >= 0],
  ['[6] 拿到列表前按钮禁用', () => START_BATCH.indexOf("$('mOk').disabled = true;") >= 0],
  ['[6] 清空上次选择', () => START_BATCH.indexOf('batch.sel = {};') >= 0],
  ['[6] 拉账户 120 秒超时', () => LOAD_PICK.indexOf('{ timeout: 120000 }') >= 0],
  ['[6] 失败与空列表都进 info', () => (LOAD_PICK.match(/modalMode = 'info';/g) || []).length === 2],
  ['[6] NO_TOKEN 补一句', () => LOAD_PICK.indexOf("r.code === 'NO_TOKEN'") >= 0],
  ['[6] 空列表说清原因', () => LOAD_PICK.indexOf('没取到任何广告账户') >= 0],
  ['[6] 连不上也要加载模板', () => PING.indexOf("$('dErr').textContent = r.error || '';\n        loadTemplates();") >= 0],
  ['[6] 连上才读当前布局', () => PING.indexOf('loadCurrent();') > PING.indexOf("if (!r.ok) {")],
  ['[6] 没令牌要提示刷新', () => PING.indexOf('刷新 Ads Manager 页面（F5）') >= 0],
  ['[6] 记录 ping 结果', () => PING.indexOf('state.ping = r;') >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 02 批量入口与连接：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 02 批量入口与连接全部通过（' + pass + ' 项）');
