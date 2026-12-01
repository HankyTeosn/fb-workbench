/* 2.5.127 · 06/popup.js 的解析与显示层
   跑：node tools/verify-m06-popup-parse.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function check(name, got, want) {
  const g = fmt(got);
  const w = fmt(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：「' + text + '」里没有「' + sub + '」');
}
function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

function sliceFn(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('花括号没配平：' + signature);
}

/* 纯函数：不需要 DOM */
const PURE = ['csv', 'stamp', 'normHead', 'extractFromTable', 'splitRows', 'parseActs', 'metaLine', 'aliveActs'].map(
  (n) => sliceFn('function ' + n + '('),
);

function bootPure(opts) {
  const o = opts || {};
  const fakeDate = o.Date || class extends globalThis.Date {};
  const accounts = o.accounts || [];
  if (o.now !== undefined) {
    fakeDate.now = () => o.now;
  }
  let factory;
  try {
    factory = new Function('Date', 'accounts', PURE.join('\n') + '\n; return { csv: csv, stamp: stamp, normHead: normHead,'
      + ' extractFromTable: extractFromTable, splitRows: splitRows, parseActs: parseActs, metaLine: metaLine, aliveActs: aliveActs };');
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return factory(fakeDate, accounts);
}

/* ---------- [1] csv ---------- */
console.log('[1] csv 转义');
{
  const a = bootPure();
  check('[1] 空串', a.csv(''), '');
  check('[1] null', a.csv(null), '');
  check('[1] undefined', a.csv(undefined), '');
  check('[1] 普通不包引号', a.csv('abc'), 'abc');
  check('[1] 数字', a.csv(123), '123');
  check('[1] 有逗号要包', a.csv('a,b'), '"a,b"');
  check('[1] 有引号要包并双写', a.csv('say "hi"'), '"say ""hi"""');
  check('[1] 有换行要包', a.csv('a\nb'), '"a\nb"');
  check('[1] 只有空格不包', a.csv(' a '), ' a ');
}

/* ---------- [2] stamp ---------- */
console.log('[2] stamp 时间戳');
{
  const A = class extends globalThis.Date {
    constructor() { super(2026, 10, 8, 5, 7, 9); }  // 2026-11-08 05:07:09 本地
  };
  const a = bootPure({ Date: A });
  check('[2] 格式 YYYYMMDD-HHmm', a.stamp(), '20261108-0507');

  const B = class extends globalThis.Date {
    constructor() { super(2026, 0, 2, 13, 45, 0); }
  };
  check('[2] 月和日补零', bootPure({ Date: B }).stamp(), '20260102-1345');
}

/* ---------- [3] normHead ---------- */
console.log('[3] 表头归一');
{
  const a = bootPure();
  check('[3] 小写', a.normHead('Ad ID'), 'adid');
  check('[3] 去空格下划线', a.normHead('ad_account_id'), 'adaccountid');
  check('[3] 中英混排', a.normHead('广告 ID（Ad ID）'), '广告idadid');
  check('[3] 去方括号与点', a.normHead('[Ad.ID]'), 'adid');
  check('[3] 去横线与破折号', a.normHead('Ad-ID—No'), 'adidno');
  check('[3] null', a.normHead(null), '');
  check('[3] 前后空白', a.normHead('  Ad ID  '), 'adid');
}

/* ---------- [4] extractFromTable ---------- */
console.log('[4] 表格提取');
{
  const a = bootPure();

  const r1 = a.extractFromTable(['Ad ID', 'Ad Name', 'Account ID'], [
    ['123456', 'A', 'act_9'],
    ['234567', 'B', 'act_9'],
  ]);
  check('[4] 认 Ad ID 列', r1.ids.join(','), '123456,234567');
  check('[4] 名字照取', r1.names['123456'], 'A');
  check('[4] srcAct 带 act_', r1.srcAct, 'act_9');
  check('[4] 没有空 id', r1.emptyIdRows, 0);

  /* 中英混排表头 */
  const r2 = a.extractFromTable(['广告 ID（Ad ID）', '广告名称'], [['1234567', 'A']]);
  check('[4] 中英混排也能认', r2.ids.join(','), '1234567');

  /* 包含匹配 */
  const r3 = a.extractFromTable(['Ad ID (FB)', 'Name'], [['1234567', 'A']]);
  check('[4] 包含匹配', r3.ids.join(','), '1234567');

  /* Instagram Account ID 不能被当账户 */
  const r4 = a.extractFromTable(['Ad ID', 'Instagram Account ID'], [['1234567', 'act_wrong']]);
  check('[4] Instagram Account ID 不算账户', r4.srcAct, '');

  /* srcAct 取出现最多的 */
  const r5 = a.extractFromTable(['Ad ID', 'Account ID'], [
    ['111111', 'act_1'], ['222222', 'act_2'], ['333333', 'act_2'],
  ]);
  check('[4] srcAct 取最多的那个', r5.srcAct, 'act_2');

  /* 重复 id 去重 */
  const r6 = a.extractFromTable(['Ad ID'], [['111111'], ['111111'], ['222222']]);
  check('[4] 重复 id 去重', r6.ids.length, 2);

  /* 非法 id 计入 emptyIdRows */
  const r7 = a.extractFromTable(['Ad ID'], [['111111'], ['abc'], ['123'], [''], [null]]);
  check('[4] 合法 id', r7.ids.join(','), '111111');
  check('[4] 非法行计数', r7.emptyIdRows, 4);

  /* 找不到广告 ID 列要抛，且报出前几个表头 */
  let threw = null;
  try { a.extractFromTable(['Name', 'Spend'], []); } catch (e) { threw = e; }
  check('[4] 没有广告 ID 列要抛', threw && threw.message.indexOf('没找到广告 ID 列') >= 0, true);
  has('[4] 报出表头', threw && threw.message, 'Name / Spend');

  /* 整表没有 id：noIds */
  const r8 = a.extractFromTable(['Ad ID', 'Campaign ID', 'Video ID'], [['', 'c1', '']]);
  check('[4] 整表没 id 标 noIds', r8.noIds, true);
  check('[4] 行数', r8.rowCount, 1);
  check('[4] 有系列 id', r8.hasCampaignId, true);
  check('[4] 没有视频 id', r8.hasVideoId, false);
  check('[4] ids 空', r8.ids.length, 0);

  /* 只有 5 位数字不算 id（要求 6 位以上） */
  const r9 = a.extractFromTable(['Ad ID'], [['12345']]);
  check('[4] 5 位数字不算', r9.ids.length, 0);
  const r10 = a.extractFromTable(['Ad ID'], [['123456']]);
  check('[4] 6 位数字算', r10.ids.length, 1);
}

/* ---------- [5] splitRows ---------- */
console.log('[5] CSV 拆行');
{
  const a = bootPure();
  check('[5] 空文本', JSON.stringify(a.splitRows('', ',')), '[]');
  check('[5] 两行', JSON.stringify(a.splitRows('a,b\nc,d', ',')), '[["a","b"],["c","d"]]');
  check('[5] 引号里的逗号不拆', JSON.stringify(a.splitRows('"a,b",c', ',')), '[["a,b","c"]]');
  check('[5] 双引号转义', JSON.stringify(a.splitRows('"say ""hi""",x', ',')), '[["say \\"hi\\"","x"]]');
  check('[5] BOM 去掉', JSON.stringify(a.splitRows('\ufeffa,b', ',')), '[["a","b"]]');
  check('[5] CRLF', JSON.stringify(a.splitRows('a,b\r\nc,d', ',')), '[["a","b"],["c","d"]]');
  check('[5] 引号里的换行保留', JSON.stringify(a.splitRows('"a\nb",c', ',')), '[["a\\nb","c"]]');
  check('[5] 制表符分隔', JSON.stringify(a.splitRows('a\tb', '\t')), '[["a","b"]]');
  check('[5] 末尾换行不多出一行', a.splitRows('a,b\n', ',').length, 1);
  check('[5] 中间空行算一行', JSON.stringify(a.splitRows('a\n\nb', ',')), '[["a"],[""],["b"]]');
}

/* ---------- [6] parseActs ---------- */
console.log('[6] 批量户号解析');
{
  const a = bootPure();
  check('[6] 逗号分隔', a.parseActs('123456,234567').join(','), '123456,234567');
  check('[6] 空格与分号换行', a.parseActs('123456 234567;345678\n456789').join(','), '123456,234567,345678,456789');
  check('[6] act_ 剥掉', a.parseActs('act_123456').join(','), '123456');
  check('[6] ACT_ 大写也剥', a.parseActs('ACT_123456').join(','), '123456');
  check('[6] 去重', a.parseActs('123456,123456').join(','), '123456');
  check('[6] 少于 5 位丢掉', a.parseActs('1234,12345').join(','), '12345');
  check('[6] 空串给空数组', a.parseActs('').length, 0);
  check('[6] null 给空数组', a.parseActs(null).length, 0);
  check('[6] 顿号也算分隔', a.parseActs('123456、234567').join(','), '123456,234567');
}

/* ---------- [7] metaLine ---------- */
console.log('[7] 列表副标题');
{
  const accounts = [{ id: '9', name: '甲户', actId: 'act_9' }];
  const a = bootPure({ accounts });
  const base = { actId: 'act_9', effectiveStatus: 'DISAPPROVED', reason: '违禁内容', objType: 'AD', state: 'pending' };
  check('[7] 账户名 + 状态 + 原因', a.metaLine(base), '甲户 · DISAPPROVED · 违禁内容');
  check('[7] 找不到账户就不带名字', a.metaLine(Object.assign({}, base, { actId: 'act_8' })), 'DISAPPROVED · 违禁内容');
  check('[7] actId 不带前缀也认', a.metaLine(Object.assign({}, base, { actId: '9' })), '甲户 · DISAPPROVED · 违禁内容');
  has('[7] 帖子已失效要提示', a.metaLine(Object.assign({}, base, { objType: 'POST_DELETED' })), '创意帖子已失效');
  has('[7] 成功追加「已删除」', a.metaLine(Object.assign({}, base, { state: 'ok' })), '已删除');
  has('[7] 失败追加原因', a.metaLine(Object.assign({}, base, { state: 'fail', message: '权限不足' })), '失败：权限不足');
}

/* ---------- [8] aliveActs ---------- */
console.log('[8] 活着的户');
{
  const a = bootPure({ accounts: [{ actId: 'act_1', alive: true }, { actId: 'act_2', alive: false }, { actId: 'act_3', alive: true }] });
  check('[8] 只取 alive', a.aliveActs ? a.aliveActs().join(',') : '', 'act_1,act_3');
}

/* ---------- 带 DOM 的那几个 ---------- */
const DOM_FNS = ['metaLine', 'patchRow', 'syncSelInfo'].map((n) => sliceFn('function ' + n + '('));
const MERGE_FN = sliceFn('function merge(');

function mkEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _cls: new Set(),
    _text: '',
    _attrs: {},
    children: [],
    dataset: {},
    style: {},
    classList: null,
    appendChild(c) { el.children.push(c); c.parentElement = el; return c; },
    get className() { return Array.from(el._cls).join(' '); },
    set className(v) { el._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
    get textContent() { return el._text; },
    set textContent(v) { el._text = String(v); el.children.length = 0; },
    setAttribute(k, v) { el._attrs[k] = String(v); },
    getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) { return matchAll(el, sel); },
  };
  el.classList = {
    add(c) { el._cls.add(c); },
    remove(c) { el._cls.delete(c); },
    contains(c) { return el._cls.has(c); },
    toggle(c, on) { if (on === undefined) { el._cls.has(c) ? el._cls.delete(c) : el._cls.add(c); } else if (on) el._cls.add(c); else el._cls.delete(c); },
  };
  return el;
}

function matchOne(el, sel) {
  const s = String(sel).trim();
  /* 复合选择器要先试：.item[data-id="111"] 不是「类名恰好叫 item[data-id="111"]」 */
  const m = s.match(/^\.([\w-]+)\[data-id="([^"]*)"\]$/);
  if (m) return el._cls.has(m[1]) && el.dataset.id === m[2];
  if (s.charAt(0) === '.') return el._cls.has(s.slice(1));
  return el.tagName === s.toUpperCase();
}

function matchAll(root, sel) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children) { if (matchOne(c, sel)) out.push(c); walk(c); }
  };
  walk(root);
  return out;
}

function bootDom(opts) {
  const o = opts || {};
  const els = o.els || {};
  const $ = (id) => els[id] || null;
  const items = o.items || [];
  const selected = o.selected || new Set();
  const accounts = o.accounts || [];
  const D = o.Date || globalThis.Date;
  const lastInit = o.last || { done: 0, ok: 0, fail: 0, running: 0, ms: 0, at: 0 };
  let f2;
  try {
    f2 = new Function(
      '$', 'items', 'selected', 'accounts', 'Date', 'lastInit',
      'let last = lastInit;'
      + DOM_FNS.join('\n') + '\n' + MERGE_FN + '\n'
      + '; return { patchRow: patchRow, syncSelInfo: syncSelInfo, merge: function (d) { merge(d); return last; }, setLast: function (v) { last = v; } };',
    );
  } catch (e) {
    throw new Error('切出来的源码拼不起来：' + e.message);
  }
  return f2($, items, selected, accounts, D, lastInit);
}

/* ---------- [9] patchRow ---------- */
console.log('[9] 只改一行');
{
  const list = mkEl('div');
  list._cls.add('list');
  const row = mkEl('div');
  row._cls.add('item');
  row.dataset.id = '111';
  const s = mkEl('div');
  s._cls.add('s');
  row.appendChild(s);
  list.appendChild(row);

  const items = [{ id: '111', name: 'A', actId: 'act_9', effectiveStatus: 'DISAPPROVED', reason: '违禁', state: 'pending' }];
  const accounts = [{ id: '9', name: '甲户' }];
  const api = bootDom({ els: { list }, items, accounts });

  api.patchRow('111', 'ok');
  check('[9] 状态改成功', items[0].state, 'ok');
  ok('[9] 行加了 gone', row._cls.has('gone'));
  has('[9] 文案追加了「已删除」', s.textContent, '已删除');

  api.patchRow('111', 'fail', '网络断了');
  check('[9] 失败原因写进 item', items[0].message, '网络断了');
  ok('[9] 失败去掉了 gone', !row._cls.has('gone'));
  ok('[9] 失败加了 bad', s._cls.has('bad'));

  /* message 传空时保留上一次的 */
  const items2 = [{ id: '222', name: 'B', actId: 'act_9', effectiveStatus: 'X', reason: 'y', state: 'fail', message: '旧原因' }];
  const api2 = bootDom({ els: { list: mkEl('div') }, items: items2, accounts });
  api2.patchRow('222', 'fail', '');
  check('[9] 空 message 不覆盖旧原因', items2[0].message, '旧原因');

  /* 找不到行不抛 */
  let threw = null;
  try { api2.patchRow('999', 'ok'); } catch (e) { threw = e; }
  check('[9] 找不到 id 不抛', threw && threw.message, null);
}

/* ---------- [10] syncSelInfo ---------- */
console.log('[10] 选中计数');
{
  const selInfo = mkEl('span');
  const selAll = mkEl('input');
  const items = [{ id: '1' }, { id: '2' }, { id: '3' }];
  const api = bootDom({ els: { selInfo, selAll }, items, selected: new Set(['1', '2']) });
  api.syncSelInfo();
  check('[10] 计数文案', selInfo.textContent, '2 / 3 条已选');
  check('[10] 没全选时不勾全选', selAll.checked, false);

  const api2 = bootDom({ els: { selInfo, selAll }, items, selected: new Set(['1', '2', '3']) });
  api2.syncSelInfo();
  check('[10] 全选时勾上', selAll.checked, true);

  const api3 = bootDom({ els: { selInfo, selAll }, items: [], selected: new Set() });
  api3.syncSelInfo();
  check('[10] 空列表不算全选', selAll.checked, false);
  check('[10] 空列表文案', selInfo.textContent, '0 / 0 条已选');
}

/* ---------- [11] merge ---------- */
console.log('[11] 进度只许前进');
{
  const NOW = 1700000000000;
  const A = class extends globalThis.Date { };
  A.now = () => NOW;
  const api = bootDom({ Date: A });
  api.setLast({ done: 5, ok: 4, fail: 1, running: 2, ms: 1000, at: 0 });

  const r1 = api.merge({ done: 3, ok: 2, fail: 1, running: 1, ms: 500 });
  check('[11] done 取大', r1.done, 5);
  check('[11] ok 取大', r1.ok, 4);
  check('[11] fail 取大', r1.fail, 1);
  check('[11] running 用新值（不是取大）', r1.running, 1);
  check('[11] ms 取大', r1.ms, 1000);
  check('[11] at 是当前时间', r1.at, NOW);

  const r2 = api.merge({ done: 9, ok: 8, fail: 1 });
  check('[11] done 变大', r2.done, 9);
  check('[11] 没给 running 时保留旧的', r2.running, 1);

  api.setLast({ done: 9, ok: 8, fail: 1, running: 0, ms: 2000, at: 0 });
  const r3 = api.merge(null);
  check('[11] 传 null 不动', r3.done, 9);
  check('[11] 传 null 保持原对象', r3.ms, 2000);
}

/* ---------- [12] 源码守护 ---------- */
console.log('[12] 源码守护');
const CSV = PURE[0];
const NORM = PURE[2];
const EXTRACT = PURE[3];
const SPLIT = PURE[4];
const PARSE = PURE[5];
const guards = [
  ['csv 只在这几种字符时加引号', /\/\[",\\r\\n\]\/\.test\(s\)/.test(CSV)],
  ['csv 把引号双写', /s\.replace\(\/"\/g, '""'\)/.test(CSV)],
  ['表头归一去掉括号与方括号', /replace\(\/\[\\s_\\-—\(\)（）\[\]【】\.\]\/g, ''\)/ .test(NORM) || NORM.indexOf('／') < 0 && NORM.indexOf('[\\s_\\-—()（）[\\]【】.]') >= 0],
  ['广告 ID 列先精确再包含', /head\.findIndex\(\(h\) => exact\.indexOf\(h\) >= 0\)/.test(EXTRACT)],
  ['账户列必须全等（不误认 Instagram Account ID）', /h === 'accountid' \|\| h === '广告账户id'/.test(EXTRACT)],
  ['提取按 6 位以上数字', /\^\\d\{6,\}\$/.test(EXTRACT)],
  ['拆行处理双引号转义', /if \(src\[i \+ 1\] === '"'\)/.test(SPLIT)],
  ['拆行去掉 BOM', /text\.replace\(\/\^\\ufeff\/, ''\)/.test(SPLIT)],
  ['批量户号要求 5 位以上', /\^\\d\{5,\}\$/.test(PARSE)],
  ['批量户号去重', /a\.indexOf\(s\) === i/.test(PARSE)],
  ['merge 取较大值防回跳', /Math\.max\(Number\(last\.done\) \|\| 0, Number\(d\.done\) \|\| 0\)/.test(MERGE_FN)],
];
for (const [name, cond] of guards) ok('[12] ' + name, cond);

/* ---------- 汇总 ---------- */
console.log('');
reported = true;
if (fails.length) {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('\n上户弹窗解析层 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
  process.exit(1);
}
console.log('✓ 上户弹窗解析层全部通过（' + pass + ' 项）');
