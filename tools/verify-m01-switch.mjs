/* ============================================================================
   01/workbench.js 里几个「纯数据、但错了会静默做错事」的小函数
   --------------------------------------------------------------------------
   挑的是这种：
     · isXlsx       —— 认错就把 xlsx 当 csv 解析，用户看到一整页乱码
     · selectedRows —— 序号错位就会导出/覆盖到别的行
     · cellDiff     —— 变更预览画错，用户以为改了一堆实际没改
     · onlyEmpty    —— 两个勾选框不同步，切来源后「只补空白」丢了 → 覆盖已有素材
     · rank         —— 挑标签页的排序错，重建会跑到别的户上

   跑法：node tools/verify-m01-ui-helpers.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '01', 'workbench.js'), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

/* 按花括号配平切函数（01 里的函数层层嵌套，只能靠配平） */
function sliceFn(name) {
  const start = SRC.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('找不到函数 ' + name);
  let depth = 0;
  let i = SRC.indexOf('{', start);
  const from = i;
  for (; i < SRC.length; i++) {
    const ch = SRC[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) { i++; break; }
    }
  }
  return SRC.slice(start, i);
}

/* ------------------------------------------------------------ isXlsx */

{
  const isXlsx = new Function(sliceFn('isXlsx') + '\nreturn isXlsx;')();
  const xlsx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  ok('[1] 正常 xlsx 认得出', isXlsx(xlsx));
  ok('[1] 空 zip（PK\\x05\\x06）不是 xlsx', !isXlsx(new Uint8Array([0x50, 0x4b, 0x05, 0x06])));
  ok('[1] csv 文本不是 xlsx', !isXlsx(new TextEncoder().encode('a,b,c')));
  ok('[1] 只有 3 字节不算', !isXlsx(new Uint8Array([0x50, 0x4b, 0x03])));
  ok('[1] 只有 PK 不算', !isXlsx(new Uint8Array([0x50, 0x4b])));
  ok('[1] 前两字节对但第三字节错不算', !isXlsx(new Uint8Array([0x50, 0x4b, 0x09, 0x04])));
}

/* ------------------------------------------------------- selectedRows */

{
  const selectedRows = new Function('state', sliceFn('selectedRows') + '\nreturn selectedRows;');
  const state = { rows: ['a', 'b', 'c', 'd'], selected: new Set([0, 2]) };
  const fn = selectedRows(state);
  eq('[2] 返回选中的两条', fn().map((x) => x.index), [0, 2]);
  eq('[2] 带上原行内容', fn().map((x) => x.row), ['a', 'c']);
  state.selected = new Set();
  eq('[2] 一条没选时为空', fn().length, 0);
  /* 选中集合里可能有越界的历史值（数据重新解析过） */
  state.selected = new Set([1, 99]);
  eq('[2] 越界的序号不会带出 undefined 行', fn().length, 1);
  eq('[2] 留下的那条是 1', fn()[0].index, 1);
}

/* ------------------------------------------------------------ cellDiff */

{
  const h = (tag, props, kids) => ({ tag, props: props || {}, kids: kids || [] });
  const cellDiff = new Function('h', sliceFn('cellDiff') + '\nreturn cellDiff;')(h);

  const same = cellDiff('abc', 'abc');
  eq('[3] 相同只画一格', same.kids.length, 1);
  eq('[3] 相同的类名带 truncate', same.kids[0].props.class, 'same truncate');
  eq('[3] 相同的文字原样显示', same.kids[0].props.text, 'abc');

  const blank = cellDiff('', '');
  eq('[3] 两个空显示「—」', blank.kids[0].props.text, '—');

  const diff = cellDiff('旧', '新');
  eq('[3] 不同画两格', diff.kids.length, 2);
  eq('[3] 旧值', diff.kids[0].props.text, '旧');
  eq('[3] 新值', diff.kids[1].props.text, '新');
  eq('[3] 旧值类名 old', diff.kids[0].props.class, 'old truncate');
  eq('[3] 新值类名 new', diff.kids[1].props.class, 'new truncate');

  const cleared = cellDiff('有值', '');
  eq('[3] 被清空时新值写「(清空)」', cleared.kids[1].props.text, '(清空)');
  eq('[3] 清空时不画旧值那一格？—— 旧值仍要画', cleared.kids.length, 2);

  const added = cellDiff('', '新填');
  /* 原来空的时候旧值那一格是 null（占位），实际画出来只有一格 */
  eq('[3] 原来空时只画新的一格', added.kids.filter(Boolean).length, 1);
  eq('[3] 新值内容', added.kids[added.kids.length - 1].props.text, '新填');
  eq('[3] 旧值那一格是 null', added.kids[0], null);

  const long = 'x'.repeat(80);
  const cut = cellDiff(long, 'y');
  eq('[3] 超过 60 字截断并加省略号', cut.kids[0].props.text.length, 61);
  ok('[3] 截断后末尾是省略号', cut.kids[0].props.text.endsWith('…'));

  eq('[3] null 与空串算相同', cellDiff(null, '').kids.length, 1);
  eq('[3] undefined 与空串算相同', cellDiff(undefined, '').kids.length, 1);
  eq('[3] 数字与字符串同值算相同', cellDiff(12, '12').kids.length, 1);
}

/* --------------------------------------------------------- onlyEmpty */

{
  const lookup = (name) => { const m = SRC.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}')); return m ? m[0] : null; };
  const body = (name) => {
    const start = SRC.indexOf('function ' + name + '(');
    const end = SRC.indexOf('\n  }', start);
    if (start < 0 || end < 0) throw new Error('找不到 ' + name);
    return SRC.slice(start, end + 4);
  };
  void lookup;

  const mk = (a, b) => ({ mediaOnlyEmpty: { checked: a }, mediaOnlyEmptyB: { checked: b } });
  const env1 = mk(false, false);
  const fn1 = new Function('els', body('onlyEmptyChecked') + '\nreturn onlyEmptyChecked;')(env1);
  eq('[4] 两个都没勾是 false', fn1(), false);
  env1.mediaOnlyEmpty.checked = true;
  eq('[4] 只勾 A 也是 true', fn1(), true);
  env1.mediaOnlyEmpty.checked = false;
  env1.mediaOnlyEmptyB.checked = true;
  eq('[4] 只勾 B 也是 true', fn1(), true);

  const env2 = mk(false, false);
  const fn2 = new Function('els', body('onlyEmptyChecked'), );
  void fn2;
  const both = new Function('els', body('onlyEmptyChecked') + '\n' + body('setOnlyEmpty') + '\nreturn { onlyEmptyChecked, setOnlyEmpty };')(env2);
  both.setOnlyEmpty(true);
  eq('[4] setOnlyEmpty(true) 两个都勾上', [env2.mediaOnlyEmpty.checked, env2.mediaOnlyEmptyB.checked], [true, true]);
  both.setOnlyEmpty(0);
  eq('[4] setOnlyEmpty(0) 两个都取消', [env2.mediaOnlyEmpty.checked, env2.mediaOnlyEmptyB.checked], [false, false]);
  both.setOnlyEmpty('yes');
  eq('[4] 真值都当勾上', both.onlyEmptyChecked(), true);
}

/* -------------------------------------------------------------- rank */

{
  const rank = new Function('folderId', 'URL', sliceFn('rank') + '\nreturn rank;')('1234567890', globalThis.URL);

  eq('[5] 同文件夹 + 活动页 = 7',
    rank({ url: 'https://business.facebook.com/x?object_id=1234567890', active: true }), 7);
  eq('[5] 同文件夹但不在前台 = 6',
    rank({ url: 'https://business.facebook.com/x?object_id=1234567890', active: false }), 6);
  eq('[5] 别的文件夹 + 活动页 = 3',
    rank({ url: 'https://business.facebook.com/x?object_id=999', active: true }), 3);
  eq('[5] 有文件夹 id 但不在前台 = 2',
    rank({ url: 'https://business.facebook.com/x?creative_folder_id=999', active: false }), 2);
  eq('[5] 没有文件夹线索但活动 = 1',
    rank({ url: 'https://business.facebook.com/x', active: true }), 1);
  eq('[5] 什么都没有 = 0',
    rank({ url: 'https://business.facebook.com/x', active: false }), 0);
  eq('[5] folder_id 也算线索',
    rank({ url: 'https://b.facebook.com/x?folder_id=1234567890', active: true }), 7);
  eq('[5] 坏 URL 不抛', rank({ url: '::::', active: true }), 1);
  eq('[5] 没有 url 也不抛', rank({ active: false }), 0);

  const sorted = [
    { url: 'https://b/x', active: true, lastAccessed: 5 },
    { url: 'https://b/x?object_id=1234567890', active: false, lastAccessed: 1 },
    { url: 'https://b/x', active: false, lastAccessed: 9 },
  ].slice().sort((a, b) => rank(b) - rank(a) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
  eq('[6] 排序把同文件夹的排最前', sorted[0].url.includes('object_id'), true);
  eq('[6] 剩下按最后访问时间倒序（A 是 5、C 是 9）', [sorted[1].lastAccessed, sorted[2].lastAccessed], [5, 9]);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`01 小函数：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
