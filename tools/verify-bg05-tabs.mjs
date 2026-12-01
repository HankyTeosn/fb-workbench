// bg/05.js：标签管家的四个小件 —— touch / freezeTab / unfreezeTab / scheduleAlarm。
//
// 这四个都是「用户点了才有反应」的东西，坏掉的方式都很安静：
//   touch 记错了活标签的时间 → 空闲回收把正在用的标签判定成旧标签，回收掉；
//   freezeTab 不拦当前页 → 用户点了一下，自己正在看的页面变成白板；
//   unfreezeTab 抛错没吞 → 一个已经关掉的标签让整个列表刷新失败；
//   scheduleAlarm 的分钟数不夹 → 填 0 变成每 5 分钟扫一次（`|| 5` 的坑），填 999 变成 16 小时一次。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'bg', '05.js');
const text = fs.readFileSync(SRC, 'utf8');

const fails = [];
function ok(name, cond, detail) {
  if (!cond) fails.push(name + (detail ? '：' + detail : ''));
  console.log('  ' + (cond ? '✓' : '✗') + ' ' + name + (cond || !detail ? '' : '  ' + detail));
}
function eq(name, got, want) {
  ok(name, got === want, '期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function has(name, hay, needle) {
  ok(name, String(hay).indexOf(needle) >= 0, '里没有 ' + JSON.stringify(needle));
}
function deep(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want), '期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}

process.on('exit', () => {
  if (fails.length) {
    console.log('\n✗ ' + fails.length + ' 条失败：');
    fails.forEach((f) => console.log('   - ' + f));
    process.exitCode = 1;
  } else {
    console.log('\n全部通过');
  }
});

function sliceFn(src, head) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('找不到函数：' + head);
  let d = 0;
  let started = false;
  let end = i;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') {
      d++;
      started = true;
    } else if (c === '}') {
      d--;
      if (started && d === 0) {
        end = k + 1;
        break;
      }
    }
  }
  return src.slice(i, end);
}

const FN_TOUCH = sliceFn(text, 'function touch(tabId) {');
const FN_FREEZE = sliceFn(text, 'async function freezeTab(tabId) {');
const FN_UNFREEZE = sliceFn(text, 'async function unfreezeTab(tabId) {');
const FN_ALARM = sliceFn(text, 'function scheduleAlarm() {');

const BODY =
  'var T = __T;\n' +
  'var S = __S;\n' +
  'var persistSessionSoon = __persist;\n' +
  FN_TOUCH +
  '\n' +
  FN_FREEZE +
  '\n' +
  FN_UNFREEZE +
  '\n' +
  FN_ALARM +
  '\nreturn { touch: touch, freeze: freezeTab, unfreeze: unfreezeTab, alarm: scheduleAlarm };';

function mkChrome(o) {
  const calls = { get: [], update: [], discard: [], reload: [], clear: [], create: [] };
  const chrome = {
    tabs: {
      get: async (id) => {
        calls.get.push(id);
        if (o.getThrows) throw new Error('No tab with id');
        if (o.tab === null) return null;
        if (o.tab !== undefined) return o.tab;
        return { id: id, active: false, pinned: false, discarded: false, autoDiscardable: true };
      },
      update: async (id, props) => {
        calls.update.push([id, props]);
        if (o.updateThrows) throw new Error('update 被拒');
      },
      discard: async (id) => {
        calls.discard.push(id);
        return o.discardOk !== false;
      },
      reload: async (id) => {
        calls.reload.push(id);
        if (o.reloadThrows) throw new Error('reload 被拒');
      }
    },
    alarms: {
      clear: (name) => {
        calls.clear.push(name);
      },
      create: (name, info) => {
        calls.create.push([name, info]);
      }
    }
  };
  return { chrome: chrome, calls: calls };
}

function boot(o) {
  o = o || {};
  const c = mkChrome(o);
  const calls = { persist: 0, now: [] };
  let clock = o.now || 1700000000000;
  const T = o.T || {};
  const S = o.S || { intervalMinutes: 5 };
  const DateStub = function () {};
  DateStub.now = () => clock;
  const fn = new Function(
    '__T',
    '__S',
    '__persist',
    'chrome',
    'Date',
    BODY
  );
  const mod = fn(T, S, () => {
    calls.persist++;
  }, c.chrome, DateStub);
  return { mod: mod, calls: calls, T: T, S: S, chromeCalls: c.calls, next: (v) => (clock = v) };
}

async function safe(fn) {
  try {
    return { r: await fn(), threw: null };
  } catch (e) {
    return { r: undefined, threw: e };
  }
}

// ───────────────────────────── [1] touch
{
  console.log('[1] 记一次活动');
  const b = boot({ now: 1700000000123 });
  b.mod.touch(7);
  eq('[1] 记下这个标签的时间', b.T[7], 1700000000123);
  eq('[1] 顺手排一次存盘', b.calls.persist, 1);

  const b2 = boot();
  b2.mod.touch(null);
  b2.mod.touch(undefined);
  b2.mod.touch(-1);
  deep('[1] 没有编号 / 负数都不记', Object.keys(b2.T), []);
  eq('[1] 不记也不排存盘', b2.calls.persist, 0);

  const b3 = boot();
  b3.mod.touch(0);
  eq('[1] 编号 0 是合法的（第一个标签）', b3.T[0], 1700000000000);

  const b4 = boot({ now: 1700000000001 });
  b4.mod.touch(3);
  b4.next(1700000000999);
  b4.mod.touch(3);
  eq('[1] 同一个标签记最后一次', b4.T[3], 1700000000999);
  eq('[1] 记两次排两次存盘', b4.calls.persist, 2);
}

// ───────────────────────────── [2] freezeTab
{
  console.log('[2] 挂起一个标签');
  const b = boot();
  const r = await safe(() => b.mod.freeze(42));
  eq('[2] 正常挂起不抛', r.threw, null);
  eq('[2] 返回 true', r.r, true);
  deep('[2] 先查这个标签', b.chromeCalls.get, [42]);
  deep('[2] 再挂起它', b.chromeCalls.discard, [42]);

  const bd = boot({ tab: { id: 1, active: false, pinned: false, discarded: true } });
  const rd = await safe(() => bd.mod.freeze(1));
  eq('[2] 已经挂起的不再挂', rd.threw, null);
  deep('[2] 已经挂起就不再调 discard', bd.chromeCalls.discard, []);

  const bg = boot({ getThrows: true });
  const rg = await safe(() => bg.mod.freeze(9));
  has('[2] 标签不存在要说清', rg.threw && rg.threw.message, '标签页已经不在了');

  const bn = boot({ tab: null });
  const rn = await safe(() => bn.mod.freeze(9));
  has('[2] 查出来是空也要说清', rn.threw && rn.threw.message, '标签页已经不在了');

  const ba = boot({ tab: { id: 1, active: true, pinned: false, discarded: false } });
  const ra = await safe(() => ba.mod.freeze(1));
  has('[2] 当前正在看的不能挂', ra.threw && ra.threw.message, '当前正在看的标签页不能挂起');
  deep('[2] 拦下就不去挂', ba.chromeCalls.discard, []);

  const bp = boot({ tab: { id: 1, active: false, pinned: true, discarded: false } });
  const rp = await safe(() => bp.mod.freeze(1));
  has('[2] 固定住的不能挂', rp.threw && rp.threw.message, '固定住的标签不能挂起');
  deep('[2] 拦下就不去挂', bp.chromeCalls.discard, []);

  const bu = boot({ tab: { id: 1, active: false, pinned: false, discarded: false, autoDiscardable: false } });
  await safe(() => bu.mod.freeze(1));
  deep('[2] 先把它改成可回收', bu.chromeCalls.update, [[1, { autoDiscardable: true }]]);

  const bt = boot({ tab: { id: 1, active: false, pinned: false, discarded: false, autoDiscardable: true } });
  await safe(() => bt.mod.freeze(1));
  deep('[2] 本来就可回收就不多改一次', bt.chromeCalls.update, []);

  const bue = boot({ tab: { id: 1, active: false, pinned: false, discarded: false, autoDiscardable: false }, updateThrows: true });
  const rue = await safe(() => bue.mod.freeze(1));
  eq('[2] 改可回收失败不拦（只是尽力）', rue.threw, null);
  deep('[2] 还是照样去挂', bue.chromeCalls.discard, [1]);

  const bk = boot({ discardOk: false });
  const rk = await safe(() => bk.mod.freeze(1));
  has('[2] Chrome 拒绝要说清', rk.threw && rk.threw.message, 'Chrome 拒绝挂起这个标签');
  has('[2] 顺带给出两条可能的原因', rk.threw && rk.threw.message, '未保存的内容');
}

// ───────────────────────────── [3] unfreezeTab
{
  console.log('[3] 唤醒一个标签');
  const b = boot();
  const r = await safe(() => b.mod.unfreeze(5));
  eq('[3] 正常唤醒不抛', r.threw, null);
  deep('[3] 靠 reload 唤醒', b.chromeCalls.reload, [5]);

  const be = boot({ reloadThrows: true });
  const re = await safe(() => be.mod.unfreeze(5));
  eq('[3] reload 失败也不抛（那标签可能已经关了）', re.threw, null);
  eq('[3] 但确实试过一次', be.chromeCalls.reload.length, 1);

  const bn = boot();
  const rn = await safe(() => bn.mod.unfreeze(null));
  eq('[3] 没有编号也不抛', rn.threw, null);
}

// ───────────────────────────── [4] scheduleAlarm
{
  console.log('[4] 排扫描闹钟');
  const b = boot({ S: { intervalMinutes: 5 } });
  b.mod.alarm();
  deep('[4] 先清掉旧的', b.chromeCalls.clear, ['tm-sweep']);
  deep('[4] 再建一个', b.chromeCalls.create, [['tm-sweep', { periodInMinutes: 5 }]]);

  const cases = [
    [0, 5, '填 0 当没填（0 是假值，不是「每分钟」）'],
    [-3, 1, '负数压到 1'],
    [1, 1, '1 就是 1'],
    [60, 60, '60 是上限'],
    [61, 60, '超过 60 压到 60'],
    [999, 60, '999 也压到 60'],
    [7, 7, '正常值原样']
  ];
  for (const [input, want, label] of cases) {
    const c = boot({ S: { intervalMinutes: input } });
    c.mod.alarm();
    eq('[4] ' + label, c.chromeCalls.create[0][1].periodInMinutes, want);
  }

  const bm = boot({ S: {} });
  bm.mod.alarm();
  eq('[4] 没设过就给 5 分钟', bm.chromeCalls.create[0][1].periodInMinutes, 5);

  const bn = boot({ S: { intervalMinutes: '12' } });
  bn.mod.alarm();
  eq('[4] 字符串数字也能用', bn.chromeCalls.create[0][1].periodInMinutes, 12);
}

// ───────────────────────────── [5] 守护
{
  console.log('[5] 守护');
  eq('[5] touch 先判空再记', FN_TOUCH.indexOf('if (tabId == null || tabId < 0) return;') >= 0, true);
  eq('[5] freezeTab 是 async', FN_FREEZE.indexOf('async function freezeTab') === 0, true);
  eq('[5] unfreezeTab 是 async', FN_UNFREEZE.indexOf('async function unfreezeTab') === 0, true);
  has('[5] freezeTab 用 tabs.discard', FN_FREEZE, 'chrome.tabs.discard(tabId)');
  has('[5] 闹钟名固定是 tm-sweep', FN_ALARM, "'tm-sweep'");
  has('[5] 间隔夹在 1–60', FN_ALARM, 'Math.max(1, Math.min(60');
}
