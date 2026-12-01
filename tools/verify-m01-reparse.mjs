/* 01/workbench.js 里两个「改完要重来一遍」的入口：
     reparseAll      换了解析规则之后，把已经读进来的文件全部重解析
     scheduleCompute 防抖重算（220ms 内连点只算一次）
   错了的表现：重解析把 xlsx 丢了、改到一半被新导入顶掉还落地、防抖失效导致每次按键都重算几千行。
   跑：node tools/verify-m01-reparse.mjs */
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

const REPARSE = sliceBalanced('function reparseAll() {');
const SCHED = sliceBalanced('function scheduleCompute() {');

function mkClock() {
  let now = 0;
  let seq = 0;
  let queue = [];
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      queue.push({ id, at: now + (ms || 0), fn, seq: id });
      return id;
    },
    clearTimeout: (id) => { queue = queue.filter((t) => t.id !== id); },
    pending: () => queue.length,
    tick: (ms) => {
      now += ms || 0;
      const due = queue.filter((t) => t.at <= now).sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
      queue = queue.filter((t) => t.at > now);
      due.forEach((t) => t.fn());
    },
    drain: () => queue.sort((a, b) => (a.at - b.at) || (a.seq - b.seq)).forEach((t) => t.fn()),
  };
}

async function drive(p, n) {
  const limit = n || 200;
  let value;
  let error = null;
  p.then((v) => { value = v; }, (e) => { error = e; });
  for (let i = 0; i < limit; i++) await Promise.resolve();
  return { value, error };
}

/* ---- 沙箱 ---- */
function boot(o) {
  const opts = o || {};
  const clock = opts.clock || mkClock();
  const calls = { toast: [], rebuild: 0, decode: 0, delim: 0, parse: 0, repair: 0, recompute: 0 };
  const state = opts.state || {
    files: [
      { name: 'a.csv', size: 10, text: 'a,b\n1,2', isXlsx: false, headers: ['a', 'b'], rows: [['1', '2']] },
      { name: 'b.xlsx', size: 20, isXlsx: true, headers: ['x'], rows: [['9']] },
    ],
    mode: 'normal',
  };
  const E = {
    decodeText: (u8) => { calls.decode++; return { text: 'a,b\n1,2', encoding: 'utf-8' }; },
    detectDelimiter: (t) => { calls.delim++; return ','; },
    parseAuto: (t, d) => { calls.parse++; return { headers: ['a', 'b'], rows: [['1', '2']], warnings: ['w1'], needsRepair: false }; },
    repairBlocky: (t, d, hs) => {
      calls.repair++;
      return opts.repairReturn || { rows: null, warnings: ['修不了'] };
    },
  };
  const body = [
    'var state = __state;',
    'var importGeneration = __gen;',
    'var TextEncoder = __TE;',
    'var E = __E;',
    'var computeTimer = null;',
    'function toast(msg, type, ms) { __calls.toast.push([msg, type, ms === undefined ? null : ms]); }',
    'function rebuild() { __calls.rebuild++; }',
    'function recompute() { __calls.recompute++; }',
    'function setTimeout(fn, ms) { return __clock.setTimeout(fn, ms); }',
    'function clearTimeout(id) { __clock.clearTimeout(id); }',
    REPARSE, SCHED,
    'return { reparseAll, scheduleCompute, getTimer: () => computeTimer, getFiles: () => state.files };',
  ].join('\n');
  const fn = new Function('__state', '__gen', '__TE', '__E', '__calls', '__clock', body);
  const mod = fn(state, opts.gen === undefined ? 1 : opts.gen, TextEncoder, E, calls, clock);
  return { mod, calls, clock, state, E };
}

const OUT = (async () => {
  /* ================= [1] 没文件 ================= */
  {
    const b = boot({ state: { files: [], mode: 'normal' } });
    b.mod.reparseAll();
    eq('[1] 一个请求都不发', b.calls.decode, 0);
    eq('[1] 不重画', b.calls.rebuild, 0);
    eq('[1] 也不提示', b.calls.toast.length, 0);
  }

  /* ================= [2] 全是 xlsx ================= */
  {
    const b = boot({
      state: { files: [{ name: 'a.xlsx', size: 20, isXlsx: true }], mode: 'normal' },
    });
    b.mod.reparseAll();
    eq('[2] 不解析', b.calls.parse, 0);
    eq('[2] 提示说不用修', (b.calls.toast[0] || [])[0], 'xlsx 已是完整表格结构，无需修复模式');
    eq('[2] 类型 info', (b.calls.toast[0] || [])[1], 'info');
    eq('[2] 不重画', b.calls.rebuild, 0);
  }

  /* ================= [3] 正常重解析 ================= */
  {
    const b = boot();
    await drive(Promise.resolve(), 5);
    b.mod.reparseAll();
    await drive(Promise.resolve(), 40);
    eq('[3] 解码一次', b.calls.decode, 1);
    eq('[3] 识别分隔符一次', b.calls.delim, 1);
    eq('[3] 解析一次', b.calls.parse, 1);
    eq('[3] 重画一次', b.calls.rebuild, 1);
    const got = b.mod.getFiles();
    eq('[3] 还是两个文件', got.length, 2);
    eq('[3] 重解析的在前', got[0].name, 'a.csv');
    eq('[3] xlsx 在后', got[1].name, 'b.xlsx');
    eq('[3] 新的表头', got[0].headers, ['a', 'b']);
    eq('[3] 警告带过去', got[0].warnings, ['w1']);
    eq('[3] 原文带过去', got[0].text, 'a,b\n1,2');
    eq('[3] 编码带过去', got[0].encoding, 'utf-8');
    eq('[3] 分隔符带过去', got[0].delim, ',');
    eq('[3] 普通模式里 fixRows 是 undefined', got[0].fixRows, undefined);
    eq('[3] 普通模式不修', b.calls.repair, 0);
    eq('[3] 普通模式不提示', b.calls.toast.length, 0);
  }

  /* ================= [4] 三重合：任何一样变了就丢弃 ================= */
  {
    /* 生成号变了 */
    const b = boot();
    b.mod.reparseAll();
    b.calls.rebuild = 0;
    let setGen = null;
    /* 直接改闭包变量：用第二段沙箱不方便，改用「解析桩里同步改」的方式 */
    const b2 = boot();
    b2.E.parseAuto = null;
    const b3 = boot({
      state: { files: [{ name: 'a.csv', size: 1, text: 'x', isXlsx: false }], mode: 'normal' },
    });
    /* 在解析那一刻把 state.files 换掉（模拟「解析途中又来了新导入」） */
    const realParse = b3.E.parseAuto;
    let swapped = false;
    b3.E.parseAuto = (t, d) => {
      if (!swapped) { swapped = true; b3.state.files = [{ name: 'new.csv', size: 9, text: 'y', isXlsx: false }]; }
      return realParse(t, d);
    };
    b3.mod.reparseAll();
    await drive(Promise.resolve(), 40);
    eq('[4] files 换了就不落地', b3.mod.getFiles()[0].name, 'new.csv');
    eq('[4] 也不重画', b3.calls.rebuild, 0);
  }
  {
    /* mode 变了 */
    const b = boot({
      state: { files: [{ name: 'a.csv', size: 1, text: 'x', isXlsx: false }], mode: 'fix' },
    });
    const realParse = b.E.parseAuto;
    let swapped = false;
    b.E.parseAuto = (t, d) => {
      if (!swapped) { swapped = true; b.state.mode = 'normal'; }
      return realParse(t, d);
    };
    b.mod.reparseAll();
    await drive(Promise.resolve(), 40);
    eq('[4] mode 换了就不落地', b.mod.getFiles()[0].fixRows === undefined ? 'no-fix' : 'has-fix', 'no-fix');
    eq('[4] 也不重画', b.calls.rebuild, 0);
  }

  /* ================= [5] 修复模式 ================= */
  {
    const b = boot({
      state: {
        files: [
          { name: 'a.csv', size: 1, text: 'blocky', isXlsx: false },
          { name: 'b.xlsx', size: 2, isXlsx: true },
        ],
        mode: 'fix',
      },
      repairReturn: { rows: [['1', '2', '3']], warnings: [] },
    });
    b.mod.reparseAll();
    await drive(Promise.resolve(), 40);
    eq('[5] 修了一次', b.calls.repair, 1);
    eq('[5] fixRows 落地', b.mod.getFiles()[0].fixRows, [['1', '2', '3']]);
    eq('[5] xlsx 不带 fixRows', b.mod.getFiles()[1].fixRows, undefined);
    eq('[5] 提示带个数', (b.calls.toast[0] || [])[0], '修复模式：1 个文件已按语言位重建');
    eq('[5] 类型 ok', (b.calls.toast[0] || [])[1], 'ok');
    eq('[5] 3.6 秒', (b.calls.toast[0] || [])[2], 3600);
  }
  {
    /* 修不出行 */
    const b = boot({
      state: { files: [{ name: 'a.csv', size: 1, text: 'plain', isXlsx: false }], mode: 'fix' },
      repairReturn: { rows: [], warnings: ['没找到块'] },
    });
    b.mod.reparseAll();
    await drive(Promise.resolve(), 40);
    eq('[5b] fixRows 是 null 不是空数组', b.mod.getFiles()[0].fixRows, null);
    eq('[5b] 警告留下来了', b.mod.getFiles()[0].fixWarnings, ['没找到块']);
    eq('[5b] 提示说回退了', (b.calls.toast[0] || [])[0], '修复模式：未识别到可修复的块状结构，已回退标准解析');
    eq('[5b] 类型 warn', (b.calls.toast[0] || [])[1], 'warn');
  }

  /* ================= [6] 没 text 的文件（钉住现状） ================= */
  {
    const b = boot({
      state: {
        files: [
          { name: 'a.csv', size: 1, text: '', isXlsx: false },
          { name: 'b.csv', size: 2, text: 'x,y', isXlsx: false },
        ],
        mode: 'normal',
      },
    });
    b.mod.reparseAll();
    await drive(Promise.resolve(), 40);
    eq('[6] 只解析有原文的那个', b.calls.parse, 1);
    /* 钉住现状：state.files = parsed.concat(xlsxFiles)，没原文又不是 xlsx 的文件会被丢掉。
       正常路径下不会出现（parseBuffers 给每个非 xlsx 都带 text），但读失败的文件就是这种形状。 */
    eq('[6] 钉住现状：没原文的那个重解析后就没了', b.mod.getFiles().length, 1);
    eq('[6] 留下的是有原文的那个', b.mod.getFiles()[0].name, 'b.csv');
  }

  /* ================= [7] scheduleCompute 防抖 ================= */
  {
    const b = boot();
    b.mod.scheduleCompute();
    eq('[7] 挂了一个定时器', b.clock.pending(), 1);
    b.clock.tick(100);
    b.mod.scheduleCompute();
    b.mod.scheduleCompute();
    eq('[7] 连点也只挂一个', b.clock.pending(), 1);
    b.clock.tick(219);
    eq('[7] 还没到点', b.calls.recompute, 0);
    b.clock.tick(1);
    eq('[7] 220ms 到点算一次', b.calls.recompute, 1);
  }
  {
    const b = boot();
    b.mod.scheduleCompute();
    b.clock.tick(220);
    b.mod.scheduleCompute();
    b.clock.tick(220);
    eq('[7] 两次分开的调用算两次', b.calls.recompute, 2);
  }
  {
    const b = boot();
    eq('[7] 一开始没有定时器', b.mod.getTimer(), null);
    b.mod.scheduleCompute();
    ok('[7] 调完存了 id', b.mod.getTimer() !== null);
  }

  /* ================= [8] 源码守护 ================= */
  {
    has('[8] 抓了生成号', REPARSE, 'var generation = importGeneration');
    has('[8] 只重解析非 xlsx', REPARSE, '!f.isXlsx && f.text');
    has('[8] xlsx 原样留着', REPARSE, 'var xlsxFiles = state.files.filter(function (f) { return f.isXlsx; });');
    has('[8] 没有可解析的要说清', REPARSE, 'xlsx 已是完整表格结构，无需修复模式');
    has('[8] 三重合：生成号', REPARSE, 'generation !== importGeneration');
    has('[8] 三重合：files 引用', REPARSE, 'files !== state.files');
    has('[8] 三重合：mode', REPARSE, 'mode !== state.mode');
    has('[8] 重解析的排在 xlsx 前面', REPARSE, 'parsed.concat(xlsxFiles)');
    has('[8] 修不出行给 null', REPARSE, 'rep.rows && rep.rows.length ? rep.rows : null');
    has('[8] 防抖 220ms', SCHED, 'setTimeout(recompute, 220)');
    has('[8] 先清再挂', SCHED, 'clearTimeout(computeTimer);');
  }
})();

OUT.then(() => {
  reported = true;
  if (!fails.length) {
    console.log('✓ 重解析与防抖全部通过（' + pass + ' 项）');
    return;
  }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 重解析与防抖：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
