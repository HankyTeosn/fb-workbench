/* 06/popup.js 的 loadPages（:745-791）—— 主页下拉。
   错了的表现：连点两次发两次请求、切了户还把旧户主页填进新户下拉、
   没有主页时下拉停在一个空选项上让用户以为页面坏了。 */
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

/* ---------- 切函数 ---------- */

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

const BODY = 'var pagesBusy = false;\nvar pagesRequest = 0;\n' + sliceFn('async function loadPages(');

/* ---------- 假 DOM ---------- */

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _cls: new Set(),
    children: [],
    dataset: {},
    _value: '',
    _text: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; },
    get className() { return Array.from(this._cls).join(' '); },
    set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
    classList: {
      add(c) { el._cls.add(c); },
      remove(c) { el._cls.delete(c); },
      contains(c) { return el._cls.has(c); },
      toggle(c, on) { if (on === undefined) { el._cls.has(c) ? el._cls.delete(c) : el._cls.add(c); } else if (on) el._cls.add(c); else el._cls.delete(c); },
    },
    appendChild(c) { el.children.push(c); return c; },
  };
  Object.defineProperty(el, 'value', {
    get() { return el._value; },
    set(v) { el._value = String(v == null ? '' : v); },
  });
  return el;
}

/* ---------- 工厂 ---------- */

function boot(o) {
  const opts = o || {};
  const els = {
    pageSel: mkEl('select'),
    pageHint: mkEl('div'),
    pageId: mkEl('input'),
  };
  if (opts.pageId !== undefined) els.pageId.value = opts.pageId;

  const calls = { findWorker: 0, call: [], opt: [] };
  let busy = false;

  const mod = new Function(
    '$', 'targetAct', 'opt', 'findWorker', 'call', '__busy', '__req', '__set',
    BODY + '\n; return { run: loadPages, getBusy: function () { return pagesBusy; }, getReq: function () { return pagesRequest; } };'
  )(
    (id) => els[id] || null,
    opts.targetAct || (() => 'act_1'),
    (value, label) => { const e = mkEl('option'); e.value = value; e.textContent = label; calls.opt.push([value, label]); return e; },
    () => { calls.findWorker++; return Promise.resolve(); },
    (msg) => {
      calls.call.push(msg);
      if (opts.callImpl) return opts.callImpl(msg);
      return Promise.resolve(opts.reply || { result: { pages: [] } });
    },
    busy,
    0,
    (v) => { busy = v; }
  );

  return { mod, els, calls };
}

function drive(fn) {
  return Promise.resolve(fn).then(() => undefined, () => undefined);
}

const tests = [];
function T(name, fn) { tests.push([name, fn]); }

/* ---------- [1] 没目标户 ---------- */

T('[1] 没目标户就只给一句引导', function () {
  const b = boot({ targetAct: () => '' });
  return drive(b.mod.run()).then(function () {
    eq('[1] 一个接口都不打', b.calls.call.length, 0);
    eq('[1] 也不去叫醒后台', b.calls.findWorker, 0);
    eq('[1] 下拉只有一个占位', b.els.pageSel.children.length, 1);
    eq('[1] 占位文案', b.els.pageSel.children[0].textContent, '— 先在 Ads Manager 打开一个户 —');
    has('[1] 提示要带 act=', b.els.pageHint.textContent, 'act=');
    eq('[1] 收尾放开重入锁', b.mod.getBusy(), false);
  });
});

/* ---------- [2] 重入 ---------- */

T('[2] 连点两次只发一次请求', function () {
  let release;
  const gate = new Promise((r) => { release = r; });
  const b = boot({
    callImpl: () => gate.then(() => ({ result: { pages: [{ id: 'p1', name: '主页甲' }] } })),
  });
  const first = b.mod.run();
  b.mod.run();
  return Promise.resolve().then(function () {
    eq('[2] 只发了一次', b.calls.call.length, 1);
    release();
    return drive(first);
  }).then(function () {
    eq('[2] 完事以后锁放开了', b.mod.getBusy(), false);
  });
});

/* ---------- [3] 切户 ---------- */

T('[3] 拉的过程中切了户，旧户的主页不能填进来', function () {
  let act = 'act_1';
  let release;
  const gate = new Promise((r) => { release = r; });
  const b = boot({
    targetAct: () => act,
    callImpl: () => gate.then(() => ({ result: { pages: [{ id: 'p1', name: '旧户的主页' }] } })),
  });
  const p = b.mod.run();
  act = 'act_2';
  return Promise.resolve().then(function () {
    release();
    return drive(p);
  }).then(function () {
    /* 停在「正在拉取」那句占位 —— 不清空也不填旧户的东西 */
    eq('[3] 下拉没被旧户数据污染', b.els.pageSel.children.length, 1);
    eq('[3] 还是拉取中的占位', b.els.pageSel.children[0].textContent, '正在拉取主页…');
    eq('[3] 锁照样放开', b.mod.getBusy(), false);
  });
});

/* ---------- [4] 没有主页 ---------- */

T('[4] 这个户没有可投主页', function () {
  const b = boot({ reply: { result: { pages: [] } } });
  return drive(b.mod.run()).then(function () {
    eq('[4] 一个引导项', b.els.pageSel.children.length, 1);
    eq('[4] 文案', b.els.pageSel.children[0].textContent, '— 这个户没有可投主页，请手填 —');
    has('[4] 提示检查业务资产', b.els.pageHint.textContent, '业务资产');
  });
});

/* ---------- [5] 正常填充 ---------- */

T('[5] 主页列表要能看出有没有绑 IG', function () {
  const b = boot({
    reply: {
      result: {
        pages: [
          { id: 'p1', name: '主页甲', igId: 'ig1', igName: 'jia' },
          { id: 'p2', name: '主页乙' },
        ],
      },
    },
  });
  return drive(b.mod.run()).then(function () {
    const kids = b.els.pageSel.children;
    eq('[5] 第一个是总占位', kids[0].textContent, '— 选一个主页（2 个可选）—');
    eq('[5] 绑了 IG 的写法', kids[1].textContent, '主页甲 · IG @jia');
    eq('[5] 没绑 IG 的写法', kids[2].textContent, '主页乙 · 无 IG');
    eq('[5] dataset 记了 IG', kids[1].dataset.ig, 'ig1');
    eq('[5] 没 IG 的记空串', kids[2].dataset.ig, '');
    has('[5] 提示说清几个绑了 IG', b.els.pageHint.textContent, '其中 1 个绑了 Instagram');
    has('[5] 也提醒没绑的只投 FB', b.els.pageHint.textContent, '只会投 Facebook 版位');
  });
});

/* ---------- [6] 回填已选 ---------- */

T('[6] 已经选过的主页要回填', function () {
  const b = boot({
    pageId: 'p2',
    reply: { result: { pages: [{ id: 'p1', name: '甲' }, { id: 'p2', name: '乙' }] } },
  });
  return drive(b.mod.run()).then(function () {
    eq('[6] 下拉选中了那个主页', b.els.pageSel.value, 'p2');
  });
});

T('[6b] 选过的主页不在列表里就不动', function () {
  const b = boot({
    pageId: 'p9',
    reply: { result: { pages: [{ id: 'p1', name: '甲' }] } },
  });
  return drive(b.mod.run()).then(function () {
    eq('[6b] 下拉没被设成不存在的主页', b.els.pageSel.value, '');
  });
});

/* ---------- [7] 失败 ---------- */

T('[7] 拉取失败要说清原因', function () {
  const b = boot({ callImpl: () => Promise.reject(new Error('令牌过期')) });
  return drive(b.mod.run()).then(function () {
    eq('[7] 一个引导项', b.els.pageSel.children.length, 1);
    eq('[7] 文案', b.els.pageSel.children[0].textContent, '— 拉取失败，请手填 —');
    has('[7] 带上原始原因', b.els.pageHint.textContent, '令牌过期');
    eq('[7] 失败也要放开锁', b.mod.getBusy(), false);
  });
});

/* ---------- [8] 顺序 ---------- */

T('[8] 先清空再放占位', function () {
  const b = boot({ reply: { result: { pages: [{ id: 'p1', name: '甲' }] } } });
  return drive(b.mod.run()).then(function () {
    const labels = b.calls.opt.map((x) => x[1]);
    has('[8] 先出现过「正在拉取」', labels.join('|'), '正在拉取主页…');
    eq('[8] 最后是真正的主页项', labels[labels.length - 1], '甲 · 无 IG');
  });
});

/* ---------- [9] 请求形状 ---------- */

T('[9] 请求发给当前户', function () {
  const b = boot({ targetAct: () => 'act_77', reply: { result: { pages: [] } } });
  return drive(b.mod.run()).then(function () {
    eq('[9] 类型', b.calls.call[0].type, 'pages');
    eq('[9] 户号', b.calls.call[0].actId, 'act_77');
    eq('[9] 先叫醒后台', b.calls.findWorker, 1);
  });
});

/* ---------- 跑 ---------- */

(async function () {
  for (const [name, fn] of tests) {
    try {
      await fn();
    } catch (e) {
      fails.push(name + ' 崩了：' + ((e && e.message) || e));
    }
  }
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('\n✗ 主页下拉：' + fails.length + ' 项失败');
    process.exitCode = 1;
    return;
  }
  console.log('\n✓ 主页下拉全部通过（' + pass + ' 项）');
})();
