/* 06/popup.js 的 runDiag（:1748-1766）—— 诊断面板。
   错了的表现：截图发给人看，人家照着查半天。
   比如「页面上没带 act」写成空、某个候选的三个端点结果串行、或者失败时面板停在
   「正在逐个试令牌…」让用户以为还在跑。 */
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
function has(name, hay, needle) {
  check(name, String(hay == null ? '' : hay).indexOf(needle) >= 0, true);
}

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

const BODY = sliceFn('async function runDiag(');

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    hidden: false,
    _text: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v == null ? '' : v); },
  };
  return el;
}

function boot(o) {
  const opts = o || {};
  const els = { diagBox: mkEl('pre') };
  els.diagBox.hidden = true;
  const calls = { call: [] };

  const mod = new Function('$', 'call', BODY + '\n; return runDiag;')(
    (id) => els[id] || null,
    (msg) => {
      calls.call.push(msg);
      if (opts.callImpl) return opts.callImpl(msg);
      return Promise.resolve(opts.reply);
    }
  );

  return { fn: mod, els, calls };
}

function drive(fn) {
  return Promise.resolve(fn).then(() => undefined, () => undefined);
}

const tests = [];
function T(name, fn) { tests.push([name, fn]); }

/* ---------- [1] 开头 ---------- */

T('[1] 先把面板露出来再写「正在试」', function () {
  let seenHidden = null;
  let seenText = null;
  const b = boot({
    callImpl: () => { seenHidden = b.els.diagBox.hidden; seenText = b.els.diagBox.textContent; return Promise.resolve({ candidates: 0, rows: [] }); },
  });
  return drive(b.fn()).then(function () {
    eq('[1] 发请求前面板已经露出来了', seenHidden, false);
    eq('[1] 发请求前写的是「正在逐个试令牌…」', seenText, '正在逐个试令牌…');
    eq('[1] 发的就是 diag', b.calls.call[0].type, 'diag');
  });
});

/* ---------- [2] 首行 ---------- */

T('[2] 首行说清候选数与当前户', function () {
  const b = boot({ reply: { candidates: 3, act: '123', rows: [] } });
  return drive(b.fn()).then(function () {
    const first = b.els.diagBox.textContent.split('\n')[0];
    eq('[2] 首行', first, '候选 3 个 · 当前户 act_123');
  });
});

T('[2b] 没带 act 时要说页面没带', function () {
  const b = boot({ reply: { candidates: 1, act: '', rows: [] } });
  return drive(b.fn()).then(function () {
    has('[2b] 说清页面上没带 act', b.els.diagBox.textContent, '页面上没带 act');
    check('[2b] 不能把空户号写成 act_', b.els.diagBox.textContent.indexOf('act_ '), -1);
  });
});

/* ---------- [3] 每个候选四行 ---------- */

T('[3] 每个候选摊四行（序号 + 来源 + 指纹 + 三个端点）', function () {
  const b = boot({
    reply: {
      candidates: 2,
      act: '9',
      rows: [
        { source: 'localStorage', fp: 'ab12cd34', me: 'ok: 张三', acc: '3 个', act: 'ok' },
        { source: 'inline', fp: 'ef56gh78', me: 'err 190', acc: 'err 190', act: 'err 190' },
      ],
    },
  });
  return drive(b.fn()).then(function () {
    const lines = b.els.diagBox.textContent.split('\n');
    eq('[3] 第一行是首行', lines[0], '候选 2 个 · 当前户 act_9');
    eq('[3] 候选一的标题', lines[1], '#1 localStorage ab12cd34');
    eq('[3] 候选一的 me', lines[2], '   me        ok: 张三');
    eq('[3] 候选一的 accounts', lines[3], '   accounts  3 个');
    eq('[3] 候选一的 act', lines[4], '   act       ok');
    eq('[3] 候选二的标题', lines[5], '#2 inline ef56gh78');
    eq('[3] 候选二的 me', lines[6], '   me        err 190');
    eq('[3] 候选二的 act', lines[8], '   act       err 190');
    eq('[3] 一共九行', lines.length, 9);
  });
});

T('[3b] 端点结果是空串也要占位', function () {
  const b = boot({ reply: { candidates: 1, act: '1', rows: [{ source: 'ls', fp: 'ff', me: '', acc: '', act: '' }] } });
  return drive(b.fn()).then(function () {
    has('[3b] me 那行照样有', b.els.diagBox.textContent, '   me        \n');
    check('[3b] 不是把整行吞掉', b.els.diagBox.textContent.split('\n').length, 5);
  });
});

/* ---------- [4] 没有候选 ---------- */

T('[4] 一个都没扫到要直说', function () {
  const b = boot({ reply: { candidates: 0, act: '', rows: [] } });
  return drive(b.fn()).then(function () {
    has('[4] 直说没扫到', b.els.diagBox.textContent, '页面里一个令牌都没扫到');
  });
});

T('[4b] rows 缺省也当没有', function () {
  const b = boot({ reply: { candidates: 0 } });
  return drive(b.fn()).then(function () {
    has('[4b] 仍然直说没扫到', b.els.diagBox.textContent, '页面里一个令牌都没扫到');
  });
});

/* ---------- [5] 失败 ---------- */

T('[5] 失败要说清原因', function () {
  const b = boot({ callImpl: () => Promise.reject(new Error('后台没响应')) });
  return drive(b.fn()).then(function () {
    eq('[5] 面板内容', b.els.diagBox.textContent, '诊断失败：后台没响应');
    eq('[5] 面板仍然露着', b.els.diagBox.hidden, false);
  });
});

T('[5b] 抛字符串时只会显示 undefined（钉住现状）', function () {
  const b = boot({ callImpl: () => Promise.reject('字符串错误') });
  return drive(b.fn()).then(function () {
    /* 源码直接读 e.message，字符串异常没有这个属性 —— 记在这里，改它要动产品代码 */
    eq('[5b] 面板内容', b.els.diagBox.textContent, '诊断失败：undefined');
    has('[5b] 前缀还在', b.els.diagBox.textContent, '诊断失败：');
  });
});

/* ---------- [6] 多次调用 ---------- */

T('[6] 第二次诊断先把上一次的清掉再开始', function () {
  let n = 0;
  let seen = null;
  const b = boot({
    callImpl: () => {
      n++;
      if (n === 2) seen = b.els.diagBox.textContent;
      return Promise.resolve(n === 1
        ? { candidates: 1, act: '1', rows: [{ source: 'ls', fp: 'aa', me: 'a', acc: 'b', act: 'c' }] }
        : { candidates: 0, act: '', rows: [] });
    },
  });
  return drive(b.fn()).then(() => drive(b.fn())).then(function () {
    /* 只在发第二次请求的那一刻看 —— 跑完以后整块都会被新结果覆盖，那时看不出有没有清 */
    check('[6] 第二次开始时旧候选已经没了', String(seen || '').indexOf('aa'), -1);
    has('[6] 第二次开始时是「正在试」', String(seen || ''), '正在逐个试令牌');
    has('[6] 跑完是新结果', b.els.diagBox.textContent, '页面里一个令牌都没扫到');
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
    console.log('\n✗ 诊断面板：' + fails.length + ' 项失败');
    process.exitCode = 1;
    return;
  }
  console.log('\n✓ 诊断面板全部通过（' + pass + ' 项）');
})();
