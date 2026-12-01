/* 「从当前页读账户」必须把已停用的户剔出去：停用户绑上去也白绑，还会吃掉一张卡的配对位置。
 * 这里把 popup.js 里的 pickTargets 原样切出来跑，不复制逻辑。
 *
 *   node tools/verify-m07-pick.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '07', 'popup.js'), 'utf8');

/* 按大括号配平把一个函数整段抠出来 */
function cut(name) {
  const at = SRC.indexOf('function ' + name + '(');
  if (at < 0) throw new Error('popup.js 里找不到 function ' + name);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (let j = i; j < SRC.length; j++) {
    if (SRC[j] === '{') depth++;
    else if (SRC[j] === '}') { depth--; if (!depth) return SRC.slice(at, j + 1); }
  }
  throw new Error(name + ' 括号没配平');
}

const pickTargets = new Function(cut('pickTargets') + '\n return pickTargets;')();

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + JSON.stringify(extra) : '')); }
};

const ROWS = [
  { id: '1111111111111111', method: 'unbound', disabled: true },   // 停用 + 没卡
  { id: '2222222222222222', method: 'unbound', disabled: false },
  { id: '3333333333333333', method: 'bound', disabled: false },
  { id: '4444444444444444', method: 'unknown', disabled: true },   // 停用 + 未知
];

const a = pickTargets(ROWS, true);
ok('只读未绑时，停用户不进名单', a.rows.every((r) => !r.disabled), a.rows.map((r) => r.id));
ok('只读未绑时，名单只剩 1 个', a.rows.length === 1 && a.rows[0].id === '2222222222222222', a.rows.length);
ok('停用计数报 2 个', a.stopped === 2, a.stopped);
ok('未绑计数不含停用户', a.unbound === 1, a.unbound);

const b = pickTargets(ROWS, false);
ok('读全部时也剔掉停用户', b.rows.length === 2 && b.rows.every((r) => !r.disabled), b.rows.map((r) => r.id));
ok('读全部时保留了已有付款方式的户', b.rows.some((r) => r.id === '3333333333333333'), b.rows.map((r) => r.id));

const allStopped = pickTargets([{ id: '9999999999999999', method: 'unbound', disabled: true }], true);
ok('整页都停用时名单为空', allStopped.rows.length === 0, allStopped.rows.length);
ok('整页都停用时把数字报出来', allStopped.stopped === 1, allStopped.stopped);

const legacy = pickTargets([{ id: '5555555555555555' }, { id: '6666666666666666', method: 'bound' }], false);
ok('老 content script（没有 disabled 字段）照旧全收', legacy.rows.length === 2, legacy.rows.length);
ok('老 content script 不算停用', legacy.stopped === 0, legacy.stopped);

const noId = pickTargets([{ method: 'unbound' }, { id: '', method: 'unbound' }], true);
ok('没有编号的行不算账户', noId.rows.length === 0, noId.rows.length);

console.log('\n' + (fail ? '✗ ' + fail + ' 项没过' : '✓ 读账户剔除停用：' + pass + ' 项全过'));
process.exit(fail ? 1 : 0);
