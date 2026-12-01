/* 2.5.168 parseBuffers：拖进来的文件怎么变成表（55 行）。 */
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
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 240)) + ' 里没有 ' + JSON.stringify(needle));
}
function lacks(name, hay, needle) {
  if (String(hay).indexOf(needle) < 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 240)) + ' 里不该有 ' + JSON.stringify(needle));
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

const FN = sliceBalanced('  function parseBuffers(items, generation) {');

function mkEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    _html: '',
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); },
  };
  return el;
}

async function drain(n) {
  for (let i = 0; i < (n || 300); i++) await Promise.resolve();
}

function boot(o) {
  o = o || {};
  const calls = {
    toast: [], rebuild: 0, setPane: [], beginImport: 0,
    parseXlsx: [], decode: [], detect: [], parseAuto: [], repair: [],
  };
  const state = { mode: o.mode || 'direct', files: o.files || null };
  const els = { tbStatus: mkEl('div') };
  let gen = o.gen === undefined ? 5 : o.gen;

  const E = {
    parseXlsx: (u8) => {
      calls.parseXlsx.push(u8);
      const r = (o.xlsx && o.xlsx[u8]) || null;
      if (r && r.thrown) return Promise.reject(new Error(r.thrown));
      return Promise.resolve(r || { headers: ['H'], rows: [[1], [2]] });
    },
    decodeText: (u8) => {
      calls.decode.push(u8);
      return { text: (o.texts && o.texts[u8]) || 'a,b\n1,2', encoding: 'utf-8' };
    },
    detectDelimiter: (t) => { calls.detect.push(t); return o.delim || ','; },
    parseAuto: (t, d) => {
      calls.parseAuto.push([t, d]);
      return o.auto || { headers: ['a', 'b'], rows: [[1, 2], [3, 4]], warnings: [] };
    },
    repairBlocky: (t, d, h) => {
      calls.repair.push([t, d, h.slice()]);
      return o.repair || { rows: [[9, 9]], warnings: [] };
    },
  };

  const body = 'var state = __state, els = __els, importGeneration = __gen;\n'
    + 'var toast = __env.toast, fmt = __env.fmt, rebuild = __env.rebuild, setPane = __env.setPane;\n'
    + 'var E = __env.E, isXlsx = __env.isXlsx, beginImport = __env.beginImport;\n'
    + FN + '\nreturn parseBuffers;';
  const fn = new Function('__state', '__els', '__gen', '__env', body)(state, els, gen, {
    toast: (m, t, ms) => calls.toast.push([m, t, ms]),
    fmt: { num: (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') },
    rebuild: () => { calls.rebuild++; },
    setPane: (p) => { calls.setPane.push(p); },
    E,
    isXlsx: (u8) => String(u8).indexOf('XLSX') === 0,
    beginImport: () => { calls.beginImport++; return gen; },
  });
  /* beginImport 会改闭包里的 importGeneration，但沙箱里它是 var 形参，改不到
     —— 用 setGen 在下次调用前手动同步 */
  return { fn, calls, state, els, E, getGen: () => gen };
}

/* ========== [1] 生成号 ========== */
(async () => {
  {
    const b = boot({ gen: 5 });
    await drain();
    const p = b.fn([{ name: 'a.csv', u8: 'A' }]);
    await p; await drain();
    eq('[1] 缺省调 beginImport', b.calls.beginImport, 1);
    eq('[1] 用返回的生成号继续解析', b.calls.parseAuto.length, 1);
  }
  {
    const b = boot({ gen: 5 });
    b.fn([{ name: 'a.csv', u8: 'A' }], 3);
    await drain();
    eq('[1] 生成号对不上直接返回', b.state.files, null);
    eq('[1] 不写状态条', b.els.tbStatus.innerHTML, '');
    eq('[1] 不解析', b.calls.parseAuto.length, 0);
  }

  /* ========== [2] 状态条 ========== */
  {
    const b = boot({ gen: 5 });
    b.fn([{ name: 'a.csv', u8: 'A' }], 5);
    has('[2] 解析中提示', b.els.tbStatus.innerHTML, '正在解析…');
    has('[2] 用的是 brand 样式', b.els.tbStatus.innerHTML, 'pill-brand');
    await drain();
  }

  /* ========== [3] 已带错误的条目 ========== */
  {
    const b = boot({ gen: 5 });
    await b.fn([{ name: 'a.csv', u8: 'A', error: '读不进来' }], 5);
    await drain();
    eq('[3] 带错的不再解析', b.calls.parseAuto.length, 0);
    has('[3] 错的说出来', (b.calls.toast[0] || [''])[0], 'a.csv：读不进来');
    eq('[3] 全失败给解析失败', b.els.tbStatus.innerHTML.indexOf('解析失败') >= 0, true);
    eq('[3] 全失败不写 files', b.state.files, null);
  }

  /* ========== [4] xlsx ========== */
  {
    const b = boot({ gen: 5, xlsx: { XLSX1: { headers: ['A'], rows: [[1]] } } });
    await b.fn([{ name: 'x.xlsx', u8: 'XLSX1', size: 99 }], 5);
    await drain();
    eq('[4] 走 parseXlsx', b.calls.parseXlsx, ['XLSX1']);
    eq('[4] 不走文本解析', b.calls.parseAuto.length, 0);
    const f = b.state.files[0];
    eq('[4] 结果字段', [f.headers, f.rows, f.isXlsx, f.needsRepair], [['A'], [[1]], true, false]);
    eq('[4] 文本字段是 null', [f.text, f.delim], [null, null]);
    eq('[4] 没有 fixRows', f.fixRows, undefined);
  }
  {
    const b = boot({ gen: 5, xlsx: { XLSX1: { thrown: '坏文件' } } });
    await b.fn([{ name: 'x.xlsx', u8: 'XLSX1' }], 5);
    await drain();
    has('[4] xlsx 失败带原因', b.calls.toast[0][0], 'xlsx 解析失败：坏文件');
  }

  /* ========== [5] 文本 ========== */
  {
    const b = boot({ gen: 5, texts: { T1: 'x,y\n1,2' }, delim: '\t' });
    await b.fn([{ name: 'a.tsv', u8: 'T1', size: 7 }], 5);
    await drain();
    eq('[5] 解码一次', b.calls.decode, ['T1']);
    eq('[5] 探测分隔符', b.calls.detect, ['x,y\n1,2']);
    eq('[5] parseAuto 收文本与分隔符', b.calls.parseAuto, [['x,y\n1,2', '\t']]);
    const f = b.state.files[0];
    eq('[5] 结果字段', [f.isXlsx, f.text, f.delim, f.encoding], [false, 'x,y\n1,2', '\t', 'utf-8']);
    eq('[5] 非 fix 模式不修块', f.fixRows, undefined);
  }
  {
    const b = boot({ gen: 5, auto: { headers: ['a'], rows: [[1]], warnings: ['列数不一致'], needsRepair: true } });
    await b.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain();
    const f = b.state.files[0];
    eq('[5] 警告带出来', f.warnings, ['列数不一致']);
    eq('[5] needsRepair 带出来', f.needsRepair, true);
  }

  /* ========== [6] fix 模式 ========== */
  {
    const b = boot({ gen: 5, mode: 'fix', repair: { rows: [[9, 9]], warnings: ['补了 2 行'] } });
    await b.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain();
    eq('[6] 修块被调用', b.calls.repair.length, 1);
    eq('[6] 传了表头', b.calls.repair[0][2], ['a', 'b']);
    const f = b.state.files[0];
    eq('[6] 修出来的行进 fixRows', f.fixRows, [[9, 9]]);
    eq('[6] 修块警告', f.fixWarnings, ['补了 2 行']);
  }
  {
    const b = boot({ gen: 5, mode: 'fix', repair: { rows: [], warnings: ['一行都没修出来'] } });
    await b.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain();
    const f = b.state.files[0];
    eq('[6] 没修出来就是 null', f.fixRows, null);
    eq('[6] 但警告留着', f.fixWarnings, ['一行都没修出来']);
  }
  {
    const b = boot({ gen: 5, mode: 'direct' });
    await b.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain();
    eq('[6] direct 模式不修块', b.calls.repair.length, 0);
  }

  /* ========== [7] 解析抛异常 ========== */
  {
    const b = boot({ gen: 5 });
    b.E.decodeText = () => { throw new Error('编码认不出'); };
    /* 直接换掉沙箱里的 E 不可行（已闭包），改成夹具：给 decodeText 一个会抛的桩 */
    const b2 = boot({ gen: 5 });
    const origDecode = b2.E.decodeText;
    b2.E.decodeText = () => { throw new Error('编码认不出'); };
    await b2.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain();
    has('[7] 单个文件抛错进 toast', b2.calls.toast[0][0], 'a.csv：编码认不出');
  }

  /* ========== [8] 汇总 ========== */
  {
    const b = boot({ gen: 5 });
    await b.fn([
      { name: 'a.csv', u8: 'T1' },
      { name: 'b.csv', u8: 'T2' },
    ], 5);
    await drain();
    eq('[8] 写 state.files', b.state.files.length, 2);
    eq('[8] 重画一次', b.calls.rebuild, 1);
    eq('[8] 切到表格页', b.calls.setPane, ['table']);
    has('[8] 报总行数', (b.calls.toast[0] || [''])[0], '已加载 2 个文件 · 4 行');
    eq('[8] 用 ok', b.calls.toast[0][1], 'ok');
  }
  {
    const b = boot({ gen: 5, auto: { headers: ['a'], rows: new Array(1234).fill([1]), warnings: [] } });
    await b.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain();
    has('[8] 行数带千分位', (b.calls.toast[0] || [''])[0], '1,234 行');
  }
  {
    const b = boot({ gen: 5 });
    await b.fn([
      { name: 'ok.csv', u8: 'T1' },
      { name: 'bad.csv', u8: 'T2', error: '空的' },
    ], 5);
    await drain();
    eq('[8] 好的才进 files', b.state.files.length, 1);
    has('[8] 坏的照样提示', (b.calls.toast[0] || [''])[0], 'bad.csv：空的');
  }

  /* ========== [9] 汇总时已作废 ========== */
  {
    const b = boot({ gen: 5 });
    const p = b.fn([{ name: 'a.csv', u8: 'T1' }], 5);
    await drain(4);
    /* 模拟解析过程中用户又拖了一批 */
    b.state.mode = 'direct';
    await p;
    await drain();
    /* 沙箱里的 importGeneration 没变，所以这条只能靠源码守护保证 */
    ok('[9] 正常路径下会写 files', b.state.files !== null);
  }

  /* ========== [10] 源码守护 ========== */
  const guards = [
    ['[10] 缺省时自己拿生成号', () => FN.indexOf('if (generation == null) generation = beginImport();') >= 0],
    ['[10] 进来先比生成号', () => FN.indexOf('if (generation !== importGeneration) return Promise.resolve();') >= 0],
    ['[10] 汇总前再比一次', () => FN.indexOf('      if (generation !== importGeneration) return;') >= 0],
    ['[10] xlsx 失败兜住', () => FN.indexOf("'xlsx 解析失败：' + e.message") >= 0],
    ['[10] 文本解析抛错兜住', () => FN.indexOf('error: err.message') >= 0],
    ['[10] fix 模式才修块', () => FN.indexOf("if (state.mode === 'fix') {") >= 0],
    ['[10] 修不出行也给 null', () => FN.indexOf('f.fixRows = null;') >= 0],
    ['[10] 全失败写解析失败', () => FN.indexOf('解析失败') >= 0],
    ['[10] 成功后切表格页', () => FN.indexOf("setPane('table')") >= 0],
    ['[10] 状态条先写解析中', () => FN.indexOf('正在解析…') < FN.indexOf('Promise.all(items.map')],
  ];
  for (const [name, probe] of guards) ok(name, probe());

  reported = true;
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('✗ 文件解析：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
    process.exit(1);
  }
  console.log('✓ 文件解析全部通过（' + pass + ' 项）');
})();
