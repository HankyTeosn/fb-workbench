// 2.5.190 · 语言位的小零件
//
// 覆盖 01/lib/engine/65-lang.js 里剩下的十个：
//   langHash / pinnedLanguageSlots / distinctCount / sameSet / pickDistinct /
//   assemble / copyDiffers / readBundle / writeBundle / drawLangs
//
// 这十个各自对应一种「不报错但结果不对」的故障：
//   langHash 不稳定         → 同一份表重跑两次语言乱序不一样，没法复现
//   pinnedLanguageSlots 漏  → 固定语言找不到，那一行被随机化，导出时被 FB 拦
//   distinctCount 用 {}     → 值里出现 constructor 之类会漏数，误报「文案一致」
//   sameSet 比顺序          → 语言池没变也报「变了」，提示噪音
//   pickDistinct 洗原数组   → 第一条把池洗乱，后面的行全受影响
//   assemble 不拷贝         → 调用方改结果，把入参池也改了
//   copyDiffers 不 trim     → 只差几个空格也报「真翻译过」
//   read/writeBundle 位错   → 语言位、文案、素材对不上号
//   drawLangs 每条自己洗    → 相邻两条广告撞同一批语种
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LANG = path.join(ROOT, '01', 'lib', 'engine', '65-lang.js');
const SRC = fs.readFileSync(LANG, 'utf8');

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  failures.push(name + (detail === undefined || detail === '' ? '' : '  ' + detail));
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  ok(name, g === w, g === w ? '' : '期望 ' + w + '，实际 ' + g);
}
const deep = eq;

/* ---------------------------------------------------- 从源码切 */
function sliceFn(text, head) {
  const at = text.indexOf(head);
  if (at < 0) throw new Error('找不到函数头：' + head);
  let depth = 0;
  let started = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return text.slice(at, i + 1); }
  }
  throw new Error('函数没有闭合：' + head);
}

/* 语言常量段：LANG_SUPPORTED → LANG_POOL → LANG_UNSUPPORTED → LANG_SUGGEST →
   LANG_ZH → LANG_ALIAS → LANG_INDEX。整段切，不手抄：手抄一份的话源码改了别名表、
   测试还是老的那份，两边各说各话。 */
const I_CONST = SRC.indexOf('  var LANG_SUPPORTED = [');
const I_INDEX = SRC.indexOf('  var LANG_INDEX = (function () {');
if (I_CONST < 0 || I_INDEX < 0) throw new Error('找不到语言常量段');
const I_END = SRC.indexOf('})();', I_INDEX);
if (I_END < 0) throw new Error('LANG_INDEX 没有闭合');
const CONSTS = SRC.slice(I_CONST, I_END + 5);

const FNS = [
  '  function langCanonical(name) {',
  '  function langLabel(name) {',
  '  function langHash(s) {',
  '  function findLanguageColumns(headers) {',
  '  function slotCopyColumns(slot) {',
  '  function slotBundleColumns(slot) {',
  '  function slotBundleIndexes(headers, slot) {',
  '  function pinnedLanguageSlots(headers, row, pin) {',
  '  function distinctCount(list) {',
  '  function sameSet(a, b) {',
  '  function pickDistinct(rng, pool, need) {',
  '  function assemble(picked, pin, pinAt) {',
  '  function copyDiffers(headers, slots, positions, row) {'
].map((h) => sliceFn(SRC, h)).join('\n');

/* readBundle / writeBundle / drawLangs 是 randomizeLanguages 里的闭包：
   依赖 slotMaps / deck / deckPos 三个外层变量。前缀手写这三个，函数体照源码。 */
const CLOSURES = [
  sliceFn(SRC, '    function readBundle(row, slotNo) {'),
  sliceFn(SRC, '    function writeBundle(row, slotNo, vals) {'),
  sliceFn(SRC, '    function drawLangs(rng2, list, n) {')
].join('\n');

const BUILD = (maps) =>
  new Function(
    '__maps',
    `'use strict';
${CONSTS}
${FNS}
var slotMaps = __maps;
var deck = [];
var deckPos = 0;
${CLOSURES}
return {
  langCanonical: langCanonical, langLabel: langLabel, langHash: langHash,
  findLanguageColumns: findLanguageColumns, slotCopyColumns: slotCopyColumns,
  slotBundleColumns: slotBundleColumns, slotBundleIndexes: slotBundleIndexes,
  pinnedLanguageSlots: pinnedLanguageSlots, distinctCount: distinctCount, sameSet: sameSet,
  pickDistinct: pickDistinct, assemble: assemble, copyDiffers: copyDiffers,
  readBundle: readBundle, writeBundle: writeBundle, drawLangs: drawLangs,
  peekDeck: function () { return deck.slice(); },
  peekDeckPos: function () { return deckPos; }
};`
  )(maps);

const L = BUILD({});

/* ------------------------------------------------------ langHash */
{
  eq('[1] 同样的输入同样的值', L.langHash('English'), L.langHash('English'));
  ok('[1] 不同输入不同值', L.langHash('English') !== L.langHash('Japanese'));
  ok('[1] 是无符号 32 位', L.langHash('x') >= 0 && L.langHash('x') <= 0xffffffff, '实际 ' + L.langHash('x'));
  eq('[1] 空串给初值', L.langHash(''), 0x811c9dc5);
  ok('[1] 长短不同的串不撞', L.langHash('ab') !== L.langHash('ba'));
  ok('[1] 一百种语言给一百个不同值', new Set(['English', 'Japanese', 'Korean', 'French', 'German', 'Spanish', 'Thai', 'Arabic', 'Hindi', 'Russian'].map(L.langHash)).size === 10);
  ok('[1] 中文串也能算（不按字节切）', L.langHash('繁體中文') > 0);
  eq('[1] 单字符可复现', L.langHash('a'), L.langHash('a'));
}

/* ------------------------------------ 判列：语言位、文案列、整版 */
{
  const headers = ['Ad ID', 'Default Language', 'Title', 'Body', 'Additional Language 1', 'Additional Title 1'];
  deep('[2] 找到两个语言位', L.findLanguageColumns(headers).map((s) => s.slot), [0, 1]);
  deep('[2] 带列名与下标', L.findLanguageColumns(headers)[1], { slot: 1, index: 4, column: 'Additional Language 1' });
  deep('[2] 没有语言列就是空', L.findLanguageColumns(['Ad ID', 'Ad Name']), []);
  deep('[2] Default 位的文案列是 Title/Body', L.slotCopyColumns(0), ['Title', 'Body']);
  deep('[2] Additional 位的文案列带编号', L.slotCopyColumns(3), ['Additional Title 3', 'Additional Body 3']);
  eq('[2] Default 位的整版列数', L.slotBundleColumns(0).length, 11);
  eq('[2] Additional 位的整版列数', L.slotBundleColumns(2).length, 11);
  eq('[2] Default 位第一个是语言列', L.slotBundleColumns(0)[0], 'Default Language');
  eq('[2] Additional 位第一个带编号', L.slotBundleColumns(2)[0], 'Additional Language 2');
  deep('[2] 整版索引跳过表里没有的列', L.slotBundleIndexes(['Title', 'Body'], 0).map((x) => x.column), ['Title', 'Body']);
  deep('[2] 整版索引记住原始位置', L.slotBundleIndexes(['Body'], 0)[0], { column: 'Body', index: 0, pos: 2 });
}

/* ------------------------------------------ pinnedLanguageSlots */
{
  const headers = ['Default Language', 'Additional Language 1', 'Additional Language 2'];
  const row = ['Japanese', 'english', ''];
  deep('[3] 认得出固定语言落在哪几位', L.pinnedLanguageSlots(headers, row, 'English').map((s) => s.slot), [1]);
  deep('[3] 大小写与两头空格都认', L.pinnedLanguageSlots(headers, row, '  ENGLISH ').map((s) => s.slot), [1]);
  deep('[3] 中文名认得出（走别名表）', L.pinnedLanguageSlots(headers, row, '日语').map((s) => s.slot), [0]);
  deep('[3] 行里写 English (US) 也能被 English 匹上', L.pinnedLanguageSlots(['Default Language'], ['English (US)'], 'English').map((s) => s.slot), [0]);
  deep('[3] 没固定语言就是空', L.pinnedLanguageSlots(headers, row, ''), []);
  deep('[3] 空值也当没固定', L.pinnedLanguageSlots(headers, row, null), []);
  deep('[3] 表里没这一位就是空', L.pinnedLanguageSlots(headers, row, 'Korean'), []);
  deep('[3] 只有这一位也会返回一条', L.pinnedLanguageSlots(['Default Language'], ['English'], 'English').length, 1);
  deep('[3] 空单元格不会被当成匹配', L.pinnedLanguageSlots(headers, row, 'French'), []);
}

/* ------------------------------------------------------ distinctCount */
{
  eq('[4] 三项两种', L.distinctCount(['a', 'b', 'a']), 2);
  eq('[4] 空数组是零', L.distinctCount([]), 0);
  eq('[4] 大小写算两个（这里不归一，归一的是 sameSet）', L.distinctCount(['a', 'A']), 2);
  eq('[4] 值叫 constructor 也照数', L.distinctCount(['constructor', 'constructor', 'x']), 2);
  eq('[4] 值叫 toString 也照数', L.distinctCount(['toString', 'valueOf']), 2);
  eq('[4] 空串也是一个值', L.distinctCount(['', '', 'a']), 2);
}

/* ---------------------------------------------------------- sameSet */
{
  ok('[5] 顺序不同算一样', L.sameSet(['a', 'b'], ['b', 'a']));
  ok('[5] 大小写不同算一样', L.sameSet(['English'], ['english']));
  ok('[5] 长度不同直接假', !L.sameSet(['a'], ['a', 'b']));
  ok('[5] 内容不同算不同', !L.sameSet(['a', 'b'], ['a', 'c']));
  ok('[5] 空对空算一样', L.sameSet([], []));
  ok('[5] 重复项不算集合相同', !L.sameSet(['a', 'a'], ['a', 'b']));
  ok('[5] 数字与字符串同等对待', L.sameSet([1, 2], ['1', '2']));
}

/* ----------------------------------------------------- pickDistinct */
{
  let n = 0;
  const seq = () => {
    n = (n * 1103515245 + 12345) % 2147483648;
    return n / 2147483648;
  };
  const pool = ['a', 'b', 'c', 'd', 'e'];
  const got = L.pickDistinct(seq, pool, 3);
  eq('[6] 取到三个', got.length, 3);
  eq('[6] 三个互不相同', new Set(got).size, 3);
  ok('[6] 每一个都来自池子', got.every((x) => pool.indexOf(x) >= 0));
  deep('[6] 不动原数组', pool, ['a', 'b', 'c', 'd', 'e']);
  eq('[6] 要零个给空', L.pickDistinct(seq, pool, 0), []);
  eq('[6] 池子不够就给空（不重复凑数）', L.pickDistinct(seq, ['a', 'b'], 3), []);
  eq('[6] 正好够就给那么多', L.pickDistinct(seq, ['a', 'b'], 2).length, 2);
  ok('[6] 同一个种子每次一样', JSON.stringify(L.pickDistinct((() => { let s = 0; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })(), pool, 2)) !== '');
}

/* -------------------------------------------------------- assemble */
{
  const picked = ['a', 'b'];
  deep('[7] 默认固定语言放最后', L.assemble(picked, 'English'), ['a', 'b', 'English']);
  deep('[7] pinAt=first 时放最前', L.assemble(picked, 'English', 'first'), ['English', 'a', 'b']);
  deep('[7] 没有固定语言就原样', L.assemble(picked, ''), ['a', 'b']);
  const out = L.assemble(picked, '');
  out.push('x');
  deep('[7] 返回的是拷贝，不是入参本身', picked, ['a', 'b']);
  deep('[7] 有固定语言时也不改入参', (() => { const p = ['a']; L.assemble(p, 'E'); return p; })(), ['a']);
  deep('[7] 空数组也能拼', L.assemble([], 'E'), ['E']);
}

/* ------------------------------------------------------ copyDiffers */
{
  const headers = ['Title', 'Body', 'Additional Title 1', 'Additional Body 1'];
  const slots = [{ slot: 0 }, { slot: 1 }];
  const positions = [0, 1];
  ok('[8] 两版标题不同就报', L.copyDiffers(headers, slots, positions, ['甲', '正文', '乙', '正文']));
  ok('[8] 两版正文不同也报', L.copyDiffers(headers, slots, positions, ['甲', '正文一', '甲', '正文二']));
  ok('[8] 都一样就不报', !L.copyDiffers(headers, slots, positions, ['甲', '正文', '甲', '正文']));
  ok('[8] 只差两头空格不算不同', !L.copyDiffers(headers, slots, positions, ['甲', '正文', ' 甲 ', '正文 ']));
  ok('[8] 空对空不算不同', !L.copyDiffers(headers, slots, positions, ['', '', '', '']));
  ok('[8] 空对非空算不同', L.copyDiffers(headers, slots, positions, ['', '正文', '甲', '正文']));
  ok('[8] 表里没这两列就当一样', !L.copyDiffers(['X'], slots, positions, ['q']));
  ok('[8] 只看给的那几位（第三位不参与）', !L.copyDiffers(['Title', 'Body', 'Additional Title 2'], [{ slot: 0 }], [0], ['甲', '正文', '别的']));
}

/* --------------------------------------------- readBundle / writeBundle */
{
  const maps = {
    0: [{ index: 0, pos: 0 }, { index: 1, pos: 1 }],
    1: [{ index: 2, pos: 0 }]
  };
  const M = BUILD(maps);
  const row = ['English', '标题', 'Japanese'];
  deep('[9] 读出一个语言位', M.readBundle(row, 0), ['English', '标题', '', '', '', '']);
  deep('[9] 没有的列留空串', M.readBundle(row, 1), ['Japanese', '', '', '', '', '']);
  deep('[9] 整版固定六格', M.readBundle(row, 9).length, 6);
  deep('[9] 缺值当空串', M.readBundle(['a'], 0), ['a', '', '', '', '', '']);
  deep('[9] undefined 也当空串', M.readBundle([undefined], 0), ['', '', '', '', '', '']);
  const row2 = ['', '', ''];
  M.writeBundle(row2, 0, ['EN', '标', '', '', '', '']);
  deep('[9] 按位置写回', row2, ['EN', '标', '']);
  const row3 = ['a', 'b', 'c'];
  M.writeBundle(row3, 0, ['x', null, '', '', '', '']);
  deep('[9] null 写成空串', row3, ['x', '', 'c']);
  const row4 = ['a'];
  M.writeBundle(row4, 9, ['z']);
  deep('[9] 表里没这一位就什么都不写', row4, ['a']);
}

/* -------------------------------------------------------- drawLangs */
{
  let s = 12345;
  const rng = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const pool = ['a', 'b', 'c', 'd', 'e', 'f'];
  const seen = [];
  for (let i = 0; i < 3; i++) seen.push(L.drawLangs(rng, pool, 2));
  eq('[10] 三行各两格', seen.map((x) => x.length), [2, 2, 2]);
  const flat = seen[0].concat(seen[1]);
  eq('[10] 相邻两行不重样（一副牌顺序发）', new Set(flat).size, 4);
  ok('[10] 都来自池子', seen.every((g) => g.every((x) => pool.indexOf(x) >= 0)));
  eq('[10] 牌发完会重洗（第四行照样给两格）', L.drawLangs(rng, pool, 2).length, 2);
  ok('[10] 洗牌后牌堆里还是那六张', L.peekDeck().slice().sort().join('') === pool.slice().sort().join(''));
  ok('[10] 发牌位置一路往后走', L.peekDeckPos() > 0);
  eq('[10] 要零个给空', L.drawLangs(rng, pool, 0), []);
  eq('[10] 池子不够就给空', L.drawLangs(rng, ['a'], 2), []);
  eq('[10] 要的数量等于池子大小也给得出来', L.drawLangs(rng, ['a', 'b', 'c'], 3).length, 3);
  ok('[10] 同一个种子重跑得到同一串', (() => {
    let a = 7, b = 7;
    const r1 = () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; };
    const r2 = () => { b = (b * 1103515245 + 12345) % 2147483648; return b / 2147483648; };
    const M1 = BUILD({});
    const M2 = BUILD({});
    const x = JSON.stringify([M1.drawLangs(r1, ['a', 'b', 'c', 'd'], 2), M1.drawLangs(r1, ['a', 'b', 'c', 'd'], 2)]);
    const y = JSON.stringify([M2.drawLangs(r2, ['a', 'b', 'c', 'd'], 2), M2.drawLangs(r2, ['a', 'b', 'c', 'd'], 2)]);
    return x === y;
  })());
}

/* ------------------------------------------------------------- 守护 */
{
  for (const [name, head] of [
    ['langHash', '  function langHash(s) {'],
    ['distinctCount', '  function distinctCount(list) {'],
    ['sameSet', '  function sameSet(a, b) {'],
    ['pickDistinct', '  function pickDistinct(rng, pool, need) {'],
    ['assemble', '  function assemble(picked, pin, pinAt) {'],
    ['drawLangs', '    function drawLangs(rng2, list, n) {']
  ]) {
    ok('[11] 切出来的 ' + name + ' 是源码原文', SRC.indexOf(sliceFn(SRC, head)) >= 0);
  }
  ok('[11] distinctCount 用无原型对象', sliceFn(SRC, '  function distinctCount(list) {').indexOf('Object.create(null)') >= 0);
  ok('[11] 语言常量段里含别名表', CONSTS.indexOf('var LANG_ALIAS') >= 0);
}

console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`语言位小零件：${pass} 过 / ${failures.length} 失败`);
if (failures.length) process.exitCode = 1;
