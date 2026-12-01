/* 06/popup.js 的 readExport：把用户拖进来的表格读成 { kind, headers, rows, ... }。
   错了的表现：.xls 静默读成乱码、空文件被当成「没有广告」、TSV 被当 CSV 拆成一列、
   xlsx 解析器没加载时报一句看不懂的错。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8');

function sliceAny(name) {
  const a = SRC.indexOf('async function ' + name + '(');
  if (a >= 0) return sliceFnAt('async function ' + name + '(');
  return sliceFnAt('function ' + name + '(');
}
function sliceFnAt(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  const open = SRC.indexOf('{', at + signature.length - 1);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) pass++;
  else fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond, detail) {
  if (cond) pass++;
  else fails.push(name + (detail ? '：' + detail : ''));
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) pass++;
  else fails.push(name + '：「' + String(text).slice(0, 120) + '」里没有「' + sub + '」');
}

const BODY = [
  sliceAny('readExport'),
  sliceAny('extractFromTable'),
  sliceAny('splitRows'),
  '; return { readExport, extractFromTable, splitRows };',
].join('\n');

/* 由于 readExport 内部直接调 extractFromTable / splitRows（自由变量），
   上面把 q 传 null 会崩，所以改成把真实现一起切进来、只把 extractFromTable 换成桩。 */
const REAL_BODY = [
  sliceAny('readExport'),
  sliceAny('splitRows'),
  '; return { readExport, splitRows };',
].join('\n');

function bootReal(opts) {
  const o = opts || {};
  const calls = [];
  let api;
  try {
    api = new Function('window', 'Uint8Array', 'extractFromTable', REAL_BODY)(
      o.window === undefined ? {} : o.window,
      Uint8Array,
      (headers, rows) => {
        calls.push({ headers, rows });
        return { ids: rows.map((r) => String(r[0])), srcAct: '111', names: {}, emptyIdRows: 0 };
      },
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return { api, calls };
}

function mkFile(name, text) {
  return {
    name,
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
}

const api = bootReal({});

/* ---------- [1] 文件名的分支 ---------- */

console.log('[1] 文件名的分支');

{
  let threw = null;
  try { await api.api.readExport(mkFile('table.xls', 'a,b')); } catch (e) { threw = e; }
  has('[1] .xls 直接拒绝', threw && threw.message, '老式 .xls 读不了');
  has('[1] 并告诉用户怎么办', threw && threw.message, '另存为 .xlsx');
}

{
  let threw = null;
  try { await api.api.readExport(mkFile('table.XLS', 'a,b')); } catch (e) { threw = e; }
  has('[1] 大写后缀也认', threw && threw.message, '老式 .xls 读不了');
}

{
  const b = bootReal({ window: {} });
  let threw = null;
  try { await b.api.readExport(mkFile('table.xlsx', 'binary')); } catch (e) { threw = e; }
  has('[1] xlsx 解析器没加载要说清楚', threw && threw.message, 'xlsx 解析器没加载');
  has('[1] 并让人重载扩展', threw && threw.message, '重载一次扩展再试');
  eq('[1] 这时候一次 extract 都没调', b.calls.length, 0);
}

/* ---------- [2] xlsx ---------- */

console.log('[2] xlsx');

{
  const b = bootReal({
    window: {
      FBAdCleaner: {
        parseXlsx: async () => ({ headers: ['广告 ID', 'Account ID'], rows: [['1', '111'], ['2', '111']] }),
      },
    },
  });
  const r = await b.api.readExport(mkFile('t.xlsx', 'x'));
  eq('[2] kind 是 xlsx', r.kind, 'xlsx');
  eq('[2] sheets 记 1', r.sheets, 1);
  eq('[2] headers 带上', r.headers, ['广告 ID', 'Account ID']);
  eq('[2] rows 带上', r.rows.length, 2);
  eq('[2] 交给 extractFromTable 的是 headers 与 rows', b.calls.length, 1);
  eq('[2] extract 的 ids 带出来', r.ids, ['1', '2']);
}

{
  const b = bootReal({
    window: { FBAdCleaner: { parseXlsx: async () => { throw new Error('zip 坏了'); } } },
  });
  let threw = null;
  try { await b.api.readExport(mkFile('t.xlsx', 'x')); } catch (e) { threw = e; }
  has('[2] 解析失败要说清', threw && threw.message, '这个 xlsx 读不动');
  has('[2] 带原始原因', threw && threw.message, 'zip 坏了');
}

{
  const b = bootReal({
    window: { FBAdCleaner: { parseXlsx: async () => ({ headers: ['a'], rows: [] }) } },
  });
  let threw = null;
  try { await b.api.readExport(mkFile('t.xlsx', 'x')); } catch (e) { threw = e; }
  has('[2] 没有数据行要拒绝', threw && threw.message, '这个 xlsx 里没有数据行');
}

{
  const b = bootReal({
    window: { FBAdCleaner: { parseXlsx: async () => ({ headers: ['a'] }) } },
  });
  let threw = null;
  try { await b.api.readExport(mkFile('t.xlsx', 'x')); } catch (e) { threw = e; }
  has('[2] 连 rows 都没有也要拒绝', threw && threw.message, '这个 xlsx 里没有数据行');
}

{
  const b = bootReal({ window: { FBAdCleaner: { parseXlsx: () => Promise.resolve({ headers: ['a'], rows: [['1']] }) } } });
  const r = await b.api.readExport(mkFile('t.xlsm', 'x'));
  eq('[2] .xlsm 也走 xlsx 分支', r.kind, 'xlsx');
}

/* ---------- [3] csv / tsv ---------- */

console.log('[3] csv / tsv');

{
  const b = bootReal({});
  const r = await b.api.readExport(mkFile('t.csv', '广告 ID,Account ID\n1,111\n2,111\n'));
  eq('[3] kind 是 csv', r.kind, 'csv');
  eq('[3] headers 是表头', r.headers, ['广告 ID', 'Account ID']);
  eq('[3] rows 是数据行', r.rows.length, 2);
  eq('[3] 交给 extractFromTable 的行数', b.calls[0].rows.length, 2);
}

{
  const b = bootReal({});
  const r = await b.api.readExport(mkFile('t.txt', '广告 ID\tAccount ID\n1\t111\n'));
  eq('[3] 第一行有 tab 就走 tsv', r.kind, 'tsv');
  eq('[3] tab 分隔拆成两列', r.headers, ['广告 ID', 'Account ID']);
}

{
  const b = bootReal({});
  const r = await b.api.readExport(mkFile('t.csv', 'a,b\r\n1,2\r\n'));
  eq('[3] CRLF 也认', r.headers, ['a', 'b']);
  eq('[3] CRLF 的行数', r.rows.length, 1);
}

{
  const b = bootReal({});
  const r = await b.api.readExport(mkFile('t.csv', '\ufeffa,b\n1,2\n'));
  eq('[3] BOM 被去掉', r.headers, ['a', 'b']);
}

{
  const b = bootReal({});
  // 第一行里没有 tab，但后面有 → 仍按 csv 拆（只看第一行）
  const r = await b.api.readExport(mkFile('t.csv', 'a,b\n1\t2,3\n'));
  eq('[3] 分隔符只看第一行', r.kind, 'csv');
}

{
  const b = bootReal({});
  let threw = null;
  try { await b.api.readExport(mkFile('t.csv', '')); } catch (e) { threw = e; }
  has('[3] 空文件要拒绝', threw && threw.message, '文件是空的');
}

{
  const b = bootReal({});
  const r = await b.api.readExport(mkFile('t.csv', '"a,1",b\n'));
  eq('[3] 引号里的逗号不拆', r.headers, ['a,1', 'b']);
}

/* ---------- [4] 源码守护 ---------- */

console.log('[4] 源码守护');

const guards = [
  ['文件名转小写再判', () => SRC.indexOf("const name = String(file.name || '').toLowerCase();") >= 0],
  ['xlsx 后缀含 xlsm', () => SRC.indexOf('/\\.(xlsx|xlsm)$/.test(name)') >= 0],
  ['.xls 单独拒绝且给出出路', () => SRC.indexOf('请在 Excel / WPS 里另存为 .xlsx 再导入') >= 0],
  ['xlsx 解析器缺失要抛', () => SRC.indexOf('xlsx 解析器没加载') >= 0],
  ['xlsx 解析要包 try/catch', () => SRC.indexOf('这个 xlsx 读不动') >= 0],
  ['xlsx 没数据行要抛', () => SRC.indexOf('这个 xlsx 里没有数据行') >= 0],
  ['分隔符只看第一行', () => SRC.indexOf("const firstLine = text.slice(0, text.indexOf('\\n') + 1 || text.length);") >= 0],
  ['空文件要抛', () => SRC.indexOf("if (!rows.length) throw new Error('文件是空的');") >= 0],
  ['kind 区分 tsv 与 csv', () => SRC.indexOf("out.kind = delim === '\\t' ? 'tsv' : 'csv';") >= 0],
  ['splitRows 去掉 BOM', () => SRC.indexOf("const src = text.replace(/^\\ufeff/, '');") >= 0],
];
for (const [name, fn] of guards) {
  let r = false;
  try { r = !!fn(); } catch (e) { r = false; }
  ok('守护：' + name, r === true, '源码里没找到');
}

/* ---------- 汇总 ---------- */

console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n' + '读导出表 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 读导出表全部通过（' + pass + ' 项）');
