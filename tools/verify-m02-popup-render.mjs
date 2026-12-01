/* 2.5.170 02/popup.js 的三块渲染：
   renderTemplates（列模板列表）/ renderPick（批量应用选户）/ renderJob（批量进度）。
   innerHTML 要能被解析出子元素，否则 querySelector('[data-act=...]') 永远拿不到。 */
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

const TPL = sliceBalanced('  function renderTemplates() {');
const PICK = sliceBalanced('  function renderPick(res) {');
const JOB = sliceBalanced('  function renderJob(job) {');

/* ---------- 假 DOM ---------- */
function mkClassList(el) {
  return {
    _set: new Set(),
    add(c) { this._set.add(c); el._cls = Array.from(this._set).join(' '); },
    remove(c) { this._set.delete(c); el._cls = Array.from(this._set).join(' '); },
    contains(c) { return this._set.has(c); },
    toggle(c, force) {
      const want = force === undefined ? !this._set.has(c) : !!force;
      if (want) this._set.add(c); else this._set.delete(c);
      el._cls = Array.from(this._set).join(' ');
      return want;
    },
  };
}

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    attrs: {},
    _cls: '',
    _text: '',
    _html: '',
    _listeners: {},
    _checked: false,
    disabled: false,
    style: {},
    classList: null,
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    remove() { this.__removed = true; },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    fire(t, ev) {
      const list = this._listeners[t] || [];
      const e = Object.assign({}, ev);
      list.forEach((fn) => fn(e));
      return e;
    },
    getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    querySelector(sel) { return allOf(this, sel)[0] || null; },
    querySelectorAll(sel) { return allOf(this, sel); },
    click() { this.__clicked = (this.__clicked || 0) + 1; this.__inDom = !!this.parentElement; },
  };
  el.classList = mkClassList(el);
  Object.defineProperty(el, 'className', {
    get() { return this._cls; },
    set(v) { this._cls = v; el.classList._set = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return this._text; },
    set(v) { this._text = String(v); this.children.length = 0; this._html = ''; },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._html; },
    set(v) {
      this._html = String(v);
      this.children.length = 0;
      /* 只认三种：带 data-act 的按钮、带 data-id 的复选框、带 data-pick 的按钮 */
      const re = /<button[^>]*data-act="([^"]+)"[^>]*>|<input[^>]*data-id="([^"]*)"[^>]*>|<button[^>]*data-pick="([^"]+)"[^>]*>|<input[^>]*id="([^"]+)"[^>]*>/g;
      let m;
      while ((m = re.exec(this._html))) {
        let el;
        if (m[1]) { el = mkEl('button'); el.setAttribute('data-act', m[1]); }
        else if (m[2] !== undefined) { el = mkEl('input'); el.setAttribute('data-id', m[2]); el.checked = /checked/.test(m[0]); }
        else if (m[3]) { el = mkEl('button'); el.setAttribute('data-pick', m[3]); }
        else { el = mkEl('input'); el.id = m[4]; el.checked = /checked/.test(m[0]); }
        this.appendChild(el);
      }
    },
  });
  Object.defineProperty(el, 'checked', {
    get() { return this._checked; },
    set(v) { this._checked = !!v; },
  });
  return el;
}

function allOf(root, sel) {
  const out = [];
  const want = sel.trim();
  const walk = (n) => {
    (n.children || []).forEach((c) => {
      let hit = false;
      if (want[0] === '[') {
        const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(want);
        if (m) {
          const v = c.getAttribute(m[1]);
          hit = m[2] === undefined ? v !== null : v === m[2];
        }
      } else {
        const m2 = /^([a-z]+)\[([\w-]+)(?:="([^"]*)")?\]$/.exec(want);
        if (m2) {
          const v = c.getAttribute(m2[2]);
          hit = c.tagName === m2[1].toUpperCase()
            && (m2[3] === undefined ? v !== null : v === m2[3]);
        } else if (want.indexOf('.') === 0) {
          hit = (' ' + c._cls + ' ').indexOf(' ' + want.slice(1) + ' ') >= 0;
        } else {
          hit = c.tagName === want.toUpperCase();
        }
      }
      if (hit) out.push(c);
      walk(c);
    });
  };
  walk(root);
  return out;
}

/* ---------- 沙箱 ---------- */
// 直接从源码里切出来，别再手抄一份：手抄的副本改了源码也不会跟着变，测了等于没测。
function sliceConst(name) {
  const i = SRC.indexOf('var ' + name + ' = {');
  if (i < 0) throw new Error('切不到常量：' + name);
  const end = SRC.indexOf('};', i);
  if (end < 0) throw new Error('常量没收尾：' + name);
  return SRC.slice(i + ('var ' + name + ' = ').length, end + 1);
}
const JOB_PILL = sliceConst('JOB_STATE_PILL');
const JOB_TEXT = sliceConst('JOB_STATE_TEXT');

function boot(o) {
  o = o || {};
  const calls = { save: 0, renders: 0, apply: [], batch: [], blobs: [], revoked: [], appended: 0, esc: [] };
  const els = {};
  const state = { templates: (o.templates || []).slice() };
  const batch = { tpl: null, accounts: [], sel: {}, job: null, view: 'pick' };
  const $ = (id) => {
    if (!els[id]) els[id] = mkEl('div');
    return els[id];
  };
  const doc = {
    createElement(t) { return mkEl(t); },
    body: mkEl('body'),
  };
  const mod = new Function(
    '$', 'state', 'batch', 'document', 'prompt', 'confirm', 'Blob', 'URL', 'setTimeout',
    'escapeHtml', 'fmtTime', 'colCount', 'metricCount', 'saveTemplates',
    'startApply', 'startBatch', 'modalModeSet',
    'var modalMode = ' + JSON.stringify(o.modalMode || 'list') + ';\n'
    + 'var JOB_STATE_PILL = ' + JOB_PILL + ';\n'
    + 'var JOB_STATE_TEXT = ' + JOB_TEXT + ';\n'
    + TPL + '\n' + PICK + '\n' + JOB + '\n'
    + 'return { renderTemplates, renderPick, renderJob, getModal: function () { return modalMode; } };'
  )(
    $, state, batch, doc,
    (msg, def) => (o.prompt === undefined ? def : o.prompt),
    (msg) => (o.confirm === undefined ? true : o.confirm),
    function Blob(parts, opt) { this.parts = parts; this.type = opt && opt.type; calls.blobs.push(this); },
    {
      createObjectURL(b) { calls.lastUrl = 'blob:x'; return 'blob:x'; },
      revokeObjectURL(u) { calls.revoked.push(u); },
    },
    (fn, ms) => calls.timer = { fn, ms },
    (s) => { calls.esc.push(String(s)); return String(s); },
    (n) => 'T' + n,
    (p) => (p && p.columns ? p.columns.length : 0),
    (t) => (t.customMetrics || []).length,
    () => { calls.save++; },
    (t) => calls.apply.push(t),
    (t) => calls.batch.push(t),
    (m) => { calls.modalMode = m; },
    o.modalMode || 'list'
  );
  /* modalMode 是闭包里的 var，用 setter 记录；返回值里 getModal 读的是它 */
  return { mod, els, state, batch, calls, $ , doc };
}

function tpl(name, o) {
  o = o || {};
  return {
    name: name,
    accountId: o.accountId === undefined ? '123' : o.accountId,
    savedAt: o.savedAt || 1700000000000,
    customMetrics: o.metrics || [],
    preset: { columns: (o.columns || ['a', 'b', 'c']).map((c) => ({ column_id: c })) },
  };
}

/* ========== [1] renderTemplates ========== */
{
  const b = boot({ templates: [] });
  b.mod.renderTemplates();
  eq('[1] 计数写 0', b.$('tplCount').textContent, '0');
  eq('[1] 没模板就露空状态', b.$('tplEmpty').classList.contains('hidden'), false);
  eq('[1] 列表是空的', b.$('tplList').children.length, 0);
}
{
  const b = boot({ templates: [] });
  const list = b.$('tplList');
  list.appendChild(mkEl('div'));
  b.mod.renderTemplates();
  eq('[2] 每次重画先清空', list.children.length, 0);
}
{
  const b = boot({ templates: [tpl('老', { savedAt: 100 }), tpl('新', { savedAt: 300 }), tpl('中', { savedAt: 200 })] });
  b.mod.renderTemplates();
  const list = b.$('tplList');
  eq('[3] 有模板就藏空状态', b.$('tplEmpty').classList.contains('hidden'), true);
  eq('[3] 三张卡', list.children.length, 3);
  eq('[3] 新的排前面', list.children.map((c) => (c._html.match(/t-name" title="([^"]*)"/) || [])[1]), ['新', '中', '老']);
}
{
  const b = boot({ templates: [tpl('甲', { columns: ['a', 'b'], metrics: ['x', 'y'] })] });
  b.mod.renderTemplates();
  const html = b.$('tplList').children[0]._html;
  has('[4] 显示列数', html, '2 列');
  has('[4] 显示指标数', html, '2 指标');
  has('[4] 来源户', html, '来自 act_123');
  has('[4] 保存时间', html, 'T1700000000000');
}
{
  const b = boot({ templates: [tpl('空的', { metrics: [] })] });
  b.mod.renderTemplates();
  lacks('[5] 没指标就不画那个 pill', b.$('tplList').children[0]._html, '指标');
}
{
  const b = boot({ templates: [tpl('缺户号', { accountId: '' })] });
  b.mod.renderTemplates();
  has('[6] 没有户号用问号', b.$('tplList').children[0]._html, '来自 act_?');
}
{
  const t = tpl('甲');
  const b = boot({ templates: [t] });
  b.mod.renderTemplates();
  const card = b.$('tplList').children[0];
  card.querySelector('[data-act="apply"]').fire('click');
  card.querySelector('[data-act="applyAll"]').fire('click');
  eq('[7] 应用到当前户', b.calls.apply, [t]);
  eq('[7] 批量应用', b.calls.batch, [t]);
}
{
  const t = tpl('甲');
  const b = boot({ templates: [t], prompt: '新名字' });
  b.mod.renderTemplates();
  b.$('tplList').children[0].querySelector('[data-act="rename"]').fire('click');
  eq('[8] 改名写进对象', t.name, '新名字');
  eq('[8] 改名要存盘', b.calls.save, 1);
  eq('[8] 改名后重画', b.$('tplList').children[0]._html.indexOf('新名字') >= 0, true);
}
{
  const t = tpl('甲');
  const b = boot({ templates: [t], prompt: '' });
  b.mod.renderTemplates();
  b.$('tplList').children[0].querySelector('[data-act="rename"]').fire('click');
  eq('[9] 取消改名不动', t.name, '甲');
  eq('[9] 也不存盘', b.calls.save, 0);
}
{
  const t = tpl('甲');
  const b = boot({ templates: [t] });
  b.mod.renderTemplates();
  b.$('tplList').children[0].querySelector('[data-act="del"]').fire('click');
  eq('[10] 确认后删掉', b.state.templates.length, 0);
  eq('[10] 删除要存盘', b.calls.save, 1);
  eq('[10] 删完列表空', b.$('tplList').children.length, 0);
}
{
  const t = tpl('甲');
  const b = boot({ templates: [t], confirm: false });
  b.mod.renderTemplates();
  b.$('tplList').children[0].querySelector('[data-act="del"]').fire('click');
  eq('[11] 取消删除不动', b.state.templates.length, 1);
}
{
  const t = tpl('甲/乙:丙');
  const b = boot({ templates: [t] });
  b.mod.renderTemplates();
  b.$('tplList').children[0].querySelector('[data-act="export"]').fire('click');
  const data = JSON.parse(b.calls.blobs[0].parts[0]);
  eq('[12] 导出形状', [data.type, data.version], ['fb-layout-template', 2]);
  eq('[12] 带模板本体', data.template.name, '甲/乙:丙');
  eq('[12] MIME 是 json', b.calls.blobs[0].type, 'application/json');
  const a = b.doc.body.children[0] || {};
  eq('[12] 点的时候已经在 DOM 里', a.__inDom, true);
  eq('[12] 下载名过滤非法字符', a.download, '甲_乙_丙.layout.json');
  eq('[12] 点完就从 DOM 移除', a.__removed, true);
  eq('[12] 五秒后才回收', b.calls.timer && b.calls.timer.ms, 5000);
  b.calls.timer.fn();
  eq('[12] 回收的是同一个地址', b.calls.revoked, ['blob:x']);
}
{
  const b = boot({ templates: [tpl('转义<b>')] });
  b.mod.renderTemplates();
  ok('[13] 名字过了 escapeHtml', b.calls.esc.indexOf('转义<b>') >= 0);
}

/* ========== [2] renderPick ========== */
{
  const b = boot();
  b.batch.tpl = tpl('模板甲', { columns: ['a', 'b', 'c'], metrics: ['m'] });
  b.mod.renderPick({
    accounts: [
      { id: '1', name: '户一', statusLabel: '正常', active: true },
      { id: '2', name: '户二', statusLabel: '停用', active: false },
    ],
    current: '1',
  });
  const body = b.$('mBody');
  eq('[14] 写进 batch', [b.batch.accounts.length, b.batch.current], [2, '1']);
  eq('[14] 正常户默认选上', b.batch.sel, { 1: 1 });
  has('[15] 模板信息', body._html, '模板甲');
  has('[15] 列数', body._html, '3 列');
  has('[15] 指标数', body._html, '1 个自定义指标');
  has('[16] 总户数', body._html, '2</b> 个账户');
  eq('[17] 放开确认按钮', b.$('mOk').disabled, false);
  eq('[18] 两个账户各一行', allOf(body, 'input[data-id]').length, 2);
  eq('[18] 当前户标记', (body._html.match(/class="acc is-cur"/g) || []).length, 1);
  has('[19] 已选的勾上', body._html, 'data-id="1" checked');
  has('[19] 没选的不勾', body._html, 'data-id="2">');
  has('[19] 状态 pill', body._html, 'pill-ok');
  has('[19] 停用 pill', body._html, 'pill-line');
  has('[20] 跳过同名默认勾上', body._html, 'id="skipExist" checked');
  lacks('[20] 切当前户默认不勾', body._html, 'id="reloadCur" checked');
  has('[21] 说清频率限制', body._html, '接口有频率限制');
}
{
  const b = boot();
  b.batch.tpl = tpl('甲', { metrics: [] });
  b.mod.renderPick({ accounts: [{ id: '1', name: 'a', statusLabel: 'ok', active: true }], current: '1' });
  lacks('[22] 没指标就不写那句', b.$('mBody')._html, '自定义指标');
}
{
  const b = boot();
  b.batch.tpl = tpl('甲');
  b.mod.renderPick({
    accounts: [
      { id: '1', name: 'a', statusLabel: 'ok', active: true },
      { id: '2', name: 'b', statusLabel: 'ok', active: false },
      { id: '3', name: 'c', statusLabel: 'ok', active: true },
    ],
    current: '1',
  });
  const body = b.$('mBody');
  const btns = allOf(body, 'button[data-pick]');
  eq('[23] 三个快捷按钮', btns.length, 3);
  btns[0].fire('click');
  eq('[23] 只选正常户', Object.keys(b.batch.sel).sort(), ['1', '3']);
  eq('[23] 复选框跟着变', allOf(body, 'input[data-id]').map((c) => c.checked), [true, false, true]);
  btns[1].fire('click');
  eq('[24] 全选', Object.keys(b.batch.sel).sort(), ['1', '2', '3']);
  btns[2].fire('click');
  eq('[25] 全不选', Object.keys(b.batch.sel), []);
  eq('[25] 复选框全清', allOf(body, 'input[data-id]').map((c) => c.checked), [false, false, false]);
}
{
  const b = boot();
  b.batch.tpl = tpl('甲');
  b.mod.renderPick({ accounts: [{ id: '7', name: 'a', statusLabel: 'ok', active: false }], current: '1' });
  const cb = allOf(b.$('mBody'), 'input[data-id]')[0];
  cb.checked = true;
  cb.fire('change');
  eq('[26] 勾上就进选中集', b.batch.sel, { 7: 1 });
  cb.checked = false;
  cb.fire('change');
  eq('[26] 取消就删掉', b.batch.sel, {});
}
{
  const b = boot();
  b.batch.tpl = tpl('甲');
  b.mod.renderPick({ accounts: [], current: '1' });
  has('[27] 一个户都没有也说清', b.$('mBody')._html, '0</b> 个账户');
  eq('[27] 照样放开确认', b.$('mOk').disabled, false);
}

/* ========== [3] renderJob ========== */
function job(o) {
  return Object.assign({ state: 'running', doneCount: 0, accounts: [] }, o);
}
{
  const b = boot();
  b.mod.renderJob(job({
    doneCount: 2,
    accounts: [
      { id: '1', name: 'a', state: 'ok' },
      { id: '2', name: 'b', state: 'ok' },
      { id: '3', name: 'c', state: 'pending' },
      { id: '4', name: 'd', state: 'pending' },
    ],
  }));
  const body = b.$('mBody');
  eq('[28] 记进 batch', b.batch.job.state, 'running');
  eq('[28] 标题说进行中', b.$('mTitle').textContent, '批量应用进行中');
  has('[28] 进度数字', body._html, '<b>2</b> / 4');
  has('[28] 成功计数', body._html, '成功 2');
  has('[28] 进度条 50%', body._html, 'width:50%');
  lacks('[28] 跑着的时候进度条不加 done', body._html, 'class="done"');
  eq('[29] 跑着只留停止与关闭', [b.$('mOk').classList.contains('hidden'), b.$('mStop').classList.contains('hidden'), b.$('mCancel').classList.contains('hidden')], [true, false, false]);
  eq('[29] 取消按钮写关闭', b.$('mCancel').textContent, '关闭');
  eq('[29] 关闭按钮文案', b.$('mOk').textContent, '关闭');
  lacks('[30] 跑着不写总结', body._html, 'note-ok');
}
{
  const b = boot();
  b.mod.renderJob(job({
    state: 'done',
    doneCount: 4,
    accounts: [
      { id: '1', name: 'a', state: 'ok' },
      { id: '2', name: 'b', state: 'fail', error: '没权限' },
      { id: '3', name: 'c', state: 'skipped', reason: '已有同名预设' },
      { id: '4', name: 'd', state: 'skipped' },
    ],
  }));
  const body = b.$('mBody');
  eq('[31] 完成标题', b.$('mTitle').textContent, '批量应用完成');
  has('[31] 失败计数', body._html, '失败 1');
  has('[31] 跳过计数', body._html, '跳过 1');
  has('[31] 失败带原因', body._html, '没权限');
  has('[31] 跳过带原因', body._html, '已有同名预设');
  has('[32] 总结四种', body._html, '1 个账户已套用该布局');
  has('[32] 说清跳过', body._html, '1 个已有同名预设、跳过没动');
  has('[32] 说清没跑到', body._html, '1 个没跑到就停了');
  has('[32] 说清失败', body._html, '1 个失败');
  has('[33] 有失败用警告色', body._html, 'note-warn mt-8');
  lacks('[33] 不用成功色', body._html, 'note-ok mt-8');
  eq('[34] 完成只留关闭', [b.$('mOk').classList.contains('hidden'), b.$('mStop').classList.contains('hidden')], [false, true]);
  has('[34] 进度条加 done', body._html, 'class="done"');
}
{
  const b = boot();
  b.mod.renderJob(job({
    state: 'done',
    doneCount: 2,
    accounts: [{ id: '1', name: 'a', state: 'ok' }, { id: '2', name: 'b', state: 'ok' }],
  }));
  has('[35] 全成功用成功色', b.$('mBody')._html, 'note-ok mt-8');
  has('[35] 总结', b.$('mBody')._html, '2 个账户已套用该布局');
  lacks('[35] 不提失败', b.$('mBody')._html, '失败');
}
{
  const b = boot();
  b.mod.renderJob(job({
    state: 'done',
    doneCount: 2,
    accounts: [{ id: '1', name: 'a', state: 'skipped' }],
  }));
  eq('[36] 停止标题', b.$('mTitle').textContent, '批量应用完成');
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'cancelled', doneCount: 1, accounts: [{ id: '1', name: 'a' }] }));
  eq('[37] 取消标题', b.$('mTitle').textContent, '已停止');
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'interrupted', doneCount: 1, accounts: [{ id: '1', name: 'a' }] }));
  eq('[38] 中断标题', b.$('mTitle').textContent, '任务被中断');
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'done', doneCount: 0, accounts: [] }));
  has('[39] 没有账户时说没有', b.$('mBody')._html, '没有需要处理的账户');
  has('[39] 分母兜底成 1', b.$('mBody')._html, 'width:0%');
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'running', doneCount: 9, accounts: [{ id: '1', name: 'a' }] }));
  has('[40] 完成数不超总数', b.$('mBody')._html, '<b>1</b> / 1');
  has('[40] 进度不超 100', b.$('mBody')._html, 'width:100%');
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'done', doneCount: 1, accounts: [{ id: '1', name: 'a', state: 'weird' }] }));
  has('[41] 认不出的状态照原样显示', b.$('mBody')._html, '>weird<');
  has('[41] 用默认 pill', b.$('mBody')._html, 'pill pill-line">weird');
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'done', doneCount: 1, accounts: [{ id: '1', name: 'a<b>', state: 'ok' }] }));
  ok('[42] 名字过了 escapeHtml', b.calls.esc.indexOf('a<b>') >= 0);
}
{
  const b = boot();
  b.mod.renderJob(job({ state: 'done', doneCount: 0, accounts: [] }));
  eq('[43] 关闭按钮可点', b.$('mOk').disabled, false);
}

/* 并发化后新增的中间状态：检测中 / 待同步。这两个状态以前会显示成英文原样，现在必须有中文 */
{
  const b = boot();
  b.mod.renderJob(job({
    state: 'running',
    doneCount: 1,
    accounts: [
      { id: '1', name: 'a', state: 'checking' },
      { id: '2', name: 'b', state: 'queued' },
      { id: '3', name: 'c', state: 'running' },
      { id: '4', name: 'd', state: 'pending' },
    ],
  }));
  const body = b.$('mBody')._html;
  has('[43b] 检测中有中文', body, '>检测中<');
  has('[43c] 待同步有中文', body, '>待同步<');
  has('[43d] 进行中照旧', body, '>进行中<');
  has('[43e] 排队中照旧', body, '>排队中<');
  lacks('[43f] 不再漏出英文状态名', body, '>checking<');
  lacks('[43g] 不再漏出 queued', body, '>queued<');
  has('[43h] 检测中用小品牌色', body, 'pill-brand">检测中');
}

/* skipKind 才是跳过的真实原因：同名跳过 vs 没跑到就停，不能再靠 reason 猜 */
{
  const b = boot();
  b.mod.renderJob(job({
    state: 'done',
    doneCount: 2,
    accounts: [
      { id: '1', name: 'a', state: 'skipped', skipKind: 'dup', reason: '已有同名预设「X」' },
      { id: '2', name: 'b', state: 'skipped', skipKind: 'cancelled', reason: '已停止' },
      { id: '3', name: 'c', state: 'skipped', skipKind: 'closed', reason: '页面已关闭' },
    ],
  }));
  const body = b.$('mBody')._html;
  has('[43i] 同名算跳过', body, '跳过 1');
  has('[43j] 总结里同名 1 个', body, '1 个已有同名预设、跳过没动');
  has('[43k] 停止和关页算没跑到', body, '2 个没跑到就停了');
}

/* ========== [4] 源码守护 ========== */
const guards = [
  ['[44] 模板列表重画先清空', () => TPL.indexOf("list.textContent = '';") >= 0],
  ['[44] 模板按保存时间倒序', () => TPL.indexOf('return b.savedAt - a.savedAt;') >= 0],
  ['[44] 导出先入 DOM 再点', () => TPL.indexOf('document.body.appendChild(a);') >= 0 && TPL.indexOf('a.click();') > TPL.indexOf('document.body.appendChild(a);')],
  ['[44] 导出五秒后回收地址', () => TPL.indexOf('URL.revokeObjectURL(a.href); }, 5000);') >= 0],
  ['[44] 导出名过滤非法字符', () => TPL.indexOf("[\\\\/:*?\"<>|]") >= 0],
  ['[44] 删除要二次确认', () => TPL.indexOf("if (!confirm('删除模板「' + t.name + '」？')) return;") >= 0],
  ['[44] 改名要二次确认口头', () => TPL.indexOf("var name = prompt('模板名称', t.name);") >= 0],
  ['[44] 选户默认勾正常户', () => PICK.indexOf('if (a.active) batch.sel[a.id] = 1;') >= 0],
  ['[44] 当前户有单独样式', () => PICK.indexOf("(a.id === batch.current ? ' is-cur' : '')") >= 0],
  ['[44] 跳过同名默认勾上', () => PICK.indexOf('id="skipExist" checked') >= 0],
  ['[44] 频率限制要提醒', () => PICK.indexOf('接口有频率限制') >= 0],
  ['[44] 进度百分比有下限兜底', () => JOB.indexOf('Math.max(1, total)') >= 0],
  ['[44] 跑着藏关闭留停止', () => JOB.indexOf("$('mOk').classList.toggle('hidden', running);") >= 0],
  ['[44] 完成数不超总数', () => JOB.indexOf('Math.min(job.doneCount || 0, total)') >= 0],
];
for (const [name, probe] of guards) ok(name, probe());

reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 02 弹窗渲染：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exit(1);
}
console.log('✓ 02 弹窗渲染全部通过（' + pass + ' 项）');
