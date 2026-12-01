#!/usr/bin/env node
/* 素材种子、受保护列、行指纹、整列覆盖 / 清空 —— 这五个都是「静默出错」型的：
   种子错了不报错，只是每次随机的都是同一批；受保护列算错了不报错，
   只是用户勾了「别动素材」但素材还是被换掉；整列覆盖只看首行的话，
   第一行恰好等于目标值时整列一半没改。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MEDIA = fs.readFileSync(path.join(HERE, '..', '01', 'lib', 'engine', '68-media.js'), 'utf8');
const RENAME = fs.readFileSync(path.join(HERE, '..', '01', 'lib', 'engine', '60-rename.js'), 'utf8');

const fails = [];
function report(ok, msg) {
  if (ok) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fail++;
    fails.push(msg);
    console.log('  ✗ ' + msg);
  }
}

let pass = 0;
let fail = 0;
const eq = (msg, got, want) => report(got === want, msg + (got === want ? '' : '  期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got)));
const ok = (msg, cond) => report(!!cond, msg);
const deep = (msg, got, want) => eq(msg, JSON.stringify(got), JSON.stringify(want));

function sliceBalanced(src, from) {
  const i = src.indexOf(from);
  if (i < 0) throw new Error('找不到片段：' + from);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k++) {
    if (src[k] === '{') {
      depth++;
      started = true;
    } else if (src[k] === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('括号没配平：' + from);
}

/* ------------------------------------------------------------ 68-media */
const FN_SEED = sliceBalanced(MEDIA, 'function seedOf(');
const FN_PROTECT = sliceBalanced(MEDIA, 'function protectedIndexes(');
const FN_SLOTS = sliceBalanced(MEDIA, 'function slotMediaColumns(');

const mediaMod = new Function(FN_SLOTS + '\n' + FN_SEED + '\n' + FN_PROTECT + '\nreturn { seedOf, protectedIndexes, slotMediaColumns };')();

/* ----------------------------------------------------------- 60-rename */
const FN_FP = sliceBalanced(RENAME, 'function rowFingerprint(');

function bootRename(o) {
  const state = { out: o.out || [], touched: {}, changed: [] };
  const idx = {};
  (o.headers || []).forEach((h, i) => {
    idx[h] = i;
  });
  const body = `
    var idx = __idx, out = __out, touched = __touched, changed = __changed;
    ${sliceBalanced(RENAME, '    function setCol(name, value) {')}
    ${sliceBalanced(RENAME, '    function clearCol(name) {')}
    return { setCol: setCol, clearCol: clearCol, dump: function () { return { out: out, touched: touched, changed: changed }; } };
  `;
  const mod = new Function('__idx', '__out', '__touched', '__changed', body)(idx, state.out, state.touched, state.changed);
  return { mod, state };
}

/* ================================================================ seedOf */
console.log('[1] 素材种子');
{
  const a = mediaMod.seedOf('abc', 0, 0);
  eq('[1] 同输入同结果', mediaMod.seedOf('abc', 0, 0), a);
  ok('[1] 是一个 32 位无符号整数', Number.isInteger(a) && a >= 0 && a <= 0xffffffff, '得到 ' + a);
  ok('[1] 换种子就变', mediaMod.seedOf('abd', 0, 0) !== a);
  ok('[1] 换行号就变', mediaMod.seedOf('abc', 1, 0) !== a);
  ok('[1] 换列号就变', mediaMod.seedOf('abc', 0, 1) !== a);
  eq('[1] 数字与字符串等价（都先 String）', mediaMod.seedOf(1, 2, 3), mediaMod.seedOf('1', '2', '3'));
  eq('[1] 空种子也能算', typeof mediaMod.seedOf('', 0, 0), 'number');
  /* 拼接里必须有 # 分隔：没有的话 seed='1'/row=23 与 seed='12'/row=3 拼出同一串 */
  ok('[1] 拼接里带分隔符（不然 1+23 与 12+3 会撞）', mediaMod.seedOf('1', 23, 1) !== mediaMod.seedOf('12', 3, 1));
  const many = new Set();
  for (let i = 0; i < 100; i++) many.add(mediaMod.seedOf('s', i, 0));
  ok('[1] 一百个行号给一百个不同种子', many.size >= 99, '实际 ' + many.size);
}

/* ====================================================== protectedIndexes */
console.log('[2] 受保护列');
{
  const headers = ['Ad Name', 'Image Hash', 'Video ID', 'Additional Image 1 Hash', 'Additional Video 1 ID'];

  deep('[2] 没给 skipSlots 就一个都不保护', Object.keys(mediaMod.protectedIndexes(headers, null)), []);
  deep('[2] 空数组同上', Object.keys(mediaMod.protectedIndexes(headers, [])), []);

  /* slot 0（默认那五列）里命中的是 Image Hash / Video ID 两列 */
  const base = mediaMod.protectedIndexes(headers, [0]);
  deep('[2] 默认素材位保护 Image Hash 与 Video ID', Object.keys(base).map(Number).sort(), [1, 2]);

  const slot1 = mediaMod.protectedIndexes(headers, [1]);
  deep('[2] 第 1 语言位保护它自己那两列', Object.keys(slot1).map(Number).sort(), [3, 4]);

  const both = mediaMod.protectedIndexes(headers, [0, 1]);
  deep('[2] 两个位一起保护四列', Object.keys(both).map(Number).sort(), [1, 2, 3, 4]);

  deep('[2] 大小写与两头空格都认', Object.keys(mediaMod.protectedIndexes(['  image hash  ', 'VIDEO id'], [0])).map(Number).sort(), [0, 1]);
  deep('[2] 表里没有那几列就什么都不保护', Object.keys(mediaMod.protectedIndexes(['Ad Name', 'Body'], [0])), []);
  deep('[2] 表头里有 null 也不抛', Object.keys(mediaMod.protectedIndexes([null, 'Image Hash'], [0])).map(Number).sort(), [1]);

  const set = mediaMod.protectedIndexes(headers, [0]);
  eq('[2] 返回值没有原型链（toString 取不到）', set.toString, undefined);
  ok('[2] 命中的记 1', set[1] === 1);
}

/* ========================================================= rowFingerprint */
console.log('[3] 行指纹');
{
  const init = 0x811c9dc5;
  /* 钉住现状：源码不判空，不给参数会直接抛（调用方永远传数组） */
  let noArg = null;
  try {
    new Function(FN_FP + '\nreturn rowFingerprint();')();
  } catch (e) {
    noArg = e.message;
  }
  ok('[3] 不给参数直接抛（钉住现状：不判空）', /length/.test(String(noArg)));
  const fp = new Function(FN_FP + '\nreturn rowFingerprint;')();
  eq('[3] 空数组也是初值', fp([]), init);
  ok('[3] 字段分隔符：["ab","c"] 与 ["a","bc"] 不同', fp(['ab', 'c']) !== fp(['a', 'bc']));
  eq('[3] null 与空串等价', fp([null]), fp(['']));
  eq('[3] undefined 与空串等价', fp([undefined]), fp(['']));
  eq('[3] 数字与字符串等价', fp([1]), fp(['1']));
  ok('[3] 多一列就变', fp(['a']) !== fp(['a', '']));
  ok('[3] 结果是非负整数', fp(['x', 'y']) >= 0 && Number.isInteger(fp(['x', 'y'])));
  ok('[3] 两行不同内容不一样', fp(['a', 'b']) !== fp(['b', 'a']));
}

/* ================================================================ setCol */
console.log('[4] 整列覆盖');
{
  const b = bootRename({ headers: ['Ad Name', 'Body'], out: [['a', 'x'], ['b', 'y']] });
  b.mod.setCol('Nope', 'z');
  deep('[4] 列不存在什么都不动', b.mod.dump().out, [['a', 'x'], ['b', 'y']]);
  deep('[4] 列不存在不记 changed', b.mod.dump().changed, []);

  const c = bootRename({ headers: ['Ad Name', 'Body'], out: [['a', 'same'], ['b', 'same']] });
  c.mod.setCol('Body', 'same');
  deep('[4] 整列已经是目标值就不改', c.mod.dump().out, [['a', 'same'], ['b', 'same']]);
  deep('[4] 整列已是目标值不记 changed', c.mod.dump().changed, []);

  const d = bootRename({ headers: ['Ad Name', 'Body'], out: [['a', 'same'], ['b', 'other']] });
  d.mod.setCol('Body', 'same');
  deep('[4] 只有后面一行不同也要整列覆盖（只看首行会漏）', d.mod.dump().out, [['a', 'same'], ['b', 'same']]);
  deep('[4] 改了要记进 changed', d.mod.dump().changed, ['Body']);

  const e = bootRename({ headers: ['Body'], out: [['1'], ['2']] });
  e.mod.setCol('Body', 7);
  deep('[4] 数字目标值写成字符串', e.mod.dump().out, [['7'], ['7']]);

  const f = bootRename({ headers: ['Body'], out: [['1'], ['2']] });
  f.mod.setCol('Body', 'z');
  f.mod.setCol('Body', 'z2');
  deep('[4] 同一个列名改两次只记一条', f.mod.dump().changed, ['Body']);

  const g = bootRename({ headers: ['Body'], out: [] });
  g.mod.setCol('Body', 'z');
  deep('[4] 空表不动也不记', g.mod.dump().changed, []);

  const h = bootRename({ headers: ['Body'], out: [[null], [undefined]] });
  h.mod.setCol('Body', '');
  deep('[4] 全是空值、目标是空串 → 算一样，不改', h.mod.dump().changed, []);
}

/* ============================================================== clearCol */
console.log('[5] 整列清空');
{
  const b = bootRename({ headers: ['Ad Name', 'Body'], out: [['a', 'x']] });
  b.mod.clearCol('Nope');
  deep('[5] 列不存在什么都不动', b.mod.dump().out, [['a', 'x']]);
  deep('[5] 列不存在不记 changed', b.mod.dump().changed, []);

  const c = bootRename({ headers: ['Body'], out: [[''], [null]] });
  c.mod.clearCol('Body');
  deep('[5] 整列本来就空就不改', c.mod.dump().changed, []);

  const d = bootRename({ headers: ['Body'], out: [[''], ['x']] });
  d.mod.clearCol('Body');
  deep('[5] 有一格非空就全列清空', d.mod.dump().out, [[''], ['']]);
  deep('[5] 清了要记进 changed', d.mod.dump().changed, ['Body']);

  const e = bootRename({ headers: ['Body'], out: [['   '], [null]] });
  e.mod.clearCol('Body');
  deep('[5] 只有空格算空，不动', e.mod.dump().changed, []);

  const f = bootRename({ headers: ['Body'], out: [['   '], ['x']] });
  f.mod.clearCol('Body');
  deep('[5] 一格有字一格全空格 → 还是清', f.mod.dump().out, [[''], ['']]);

  const g = bootRename({ headers: ['Body'], out: [['1']] });
  g.mod.clearCol('Body');
  g.mod.clearCol('Body');
  deep('[5] 同一个列名清两次只记一条', g.mod.dump().changed, ['Body']);

  const h = bootRename({ headers: ['A', 'B'], out: [['1', '2']] });
  h.mod.clearCol('A');
  deep('[5] 只清这一列，别的列不动', h.mod.dump().out, [['', '2']]);
}

/* ================================================================== 守护 */
console.log('[6] 守护');
{
  ok('[6] seedOf 里用了 imul（不然大数乘法会丢精度）', /Math\.imul\(/.test(FN_SEED));
  ok('[6] seedOf 最后是 >>> 0（保证无符号）', />>> 0;\s*\n\s*\}/.test(FN_SEED));
  ok('[6] rowFingerprint 里有字段分隔符那一步', /h \^= 0x1f;/.test(FN_FP));
  ok('[6] protectedIndexes 用的是 Object.create(null)', /Object\.create\(null\)/.test(FN_PROTECT));
  ok('[6] setCol 里循环判整列（不是只看首行）', /for \(var r0 = 0; r0 < out\.length; r0\+\+\)/.test(sliceBalanced(RENAME, '    function setCol(name, value) {')));
  ok('[6] clearCol 判定用的是 trim 之后的', /String\(out\[r\]\[i\]\)\.trim\(\)/.test(sliceBalanced(RENAME, '    function clearCol(name) {')));
}

console.log('');
if (fails.length) {
  for (const f of fails) console.log('✗ ' + f);
  console.log('');
}
console.log(`素材种子与整列操作：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
