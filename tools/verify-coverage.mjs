// 覆盖率闸门：每个源文件里的每个函数名，至少要在某个 tools/verify-*.mjs 里出现过。
//
// 这不是行覆盖率，是「有没有人测过这个函数」的最粗一道闸。
// 它挡的是最容易被忽略的倒退：加了个新函数、忘了写测试、回归照样全绿。
//
// 源文件不用手写清单 —— 自动扫仓库里所有 .js（跳过 tools / docs / node_modules / dist / .git）。
// 存量缺口写在下面的 PENDING 里，并有三条断言盯着这张表：
//   · PENDING 里写的名字必须真在源文件里（改名之后忘了改表 → 红）
//   · PENDING 里写的名字必须真没被提到（补了测试忘了删表 → 红）
//   · PENDING 总数必须正好是 PENDING_TOTAL（多一个少一个都要改这个数字，改的时候顺手想一下）
// 所以这张表只能往下缩，缩不动就是有东西没测。
//
// 跑法：node tools/verify-coverage.mjs
//      node tools/verify-coverage.mjs --list     # 额外列出每个文件的所有函数名

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIST = process.argv.indexOf('--list') >= 0;

const fails = [];
let n = 0;

process.on('exit', () => {
  if (!fails.length) {
    console.log('\n✓ 覆盖率闸门通过（' + n + ' 项）');
    return;
  }
  console.log('\n✗ ' + fails.length + ' 项没过（共 ' + n + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exitCode = 1;
});

function ok(name, cond, extra) {
  n++;
  if (cond) return;
  fails.push(name + (extra ? '：' + extra : ''));
}

/* 所有测试脚本的正文拼在一起 —— 只看「函数名有没有出现过」，不解析语义。
   会误判（比如注释里提到也算），但这一层是防倒退的粗筛，不是精确证明。
   注意要把自己排除掉：PENDING 表就在这个文件里，算进去的话每个名字都「被提到」了。 */
const testFiles = fs
  .readdirSync(HERE)
  .filter((f) => /^verify-.*\.mjs$/.test(f) && f !== 'verify-coverage.mjs')
  .map((f) => ({ name: f, body: fs.readFileSync(path.join(HERE, f), 'utf8') }));
const testBodies = testFiles.map((t) => t.body).join('\n');

/* 存量缺口：这些函数还没人测。每补一个就从这里删掉那个名字（整条空了就删整行），
   PENDING_TOTAL 是当场算出来的，不用手改。
   写清「为什么还没测」，免得下一个人以为是漏了。
   2026-11-09：**这张表现在是空的** —— 全仓 732 个函数都有测试提到了。
   以后再有「先上线、后补测」的情况往这里加，闸门照样会盯着它不肯忘。 */
const PENDING = {};
const PENDING_TOTAL = Object.keys(PENDING).reduce((s, k) => s + PENDING[k].length, 0);

/* .backup 是历史快照，不是本份代码：扫进来会让「源文件里有函数」对老版本的
   箭头函数文件误报（.backup/20261118-223033/core.js 一个 function 声明都没有）。
   这和 tools/check.mjs 的 walk() 是同一条规矩。 */
/* .tmp 也要跳过：那是探针脚本和变异体（mut1.js 之类）的落脚处，
   扫进来会让「函数总数」凭空翻一倍，看着像仓库突然多了七百个函数——
   2026-11-27 就是被自己的变异文件打红过一次。 */
const SKIP_DIR = /(^|[\\/])(node_modules|tools|docs|dist|\.git|\.backup|\.tmp)([\\/]|$)/;

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (SKIP_DIR.test(p)) continue;
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(path.relative(ROOT, p).replace(/\\/g, '/'));
  }
  return out;
}

const SOURCES = walk(ROOT, []).sort();

/* 这几个文件里一个 function 声明都没有 —— 全是箭头函数 / 常量表 / 两行的自执行壳。
   不列出来的话「源文件里有函数」这条会对它们误报。反过来也断言：列在这里的确实没声明，
   别拿它当垃圾桶把真有函数的文件藏进来。 */
const NO_FN = /^(01\/lib\/engine\/00-ns\.js|bg\/core\.js|shared\/js\/module-0\d\.js|ui\/frame-host\.js)$/;

/* 只认「行首缩进 ≤ 4 空格」的 function 声明：源文件里的内部函数（嵌套很深的）
   通常是以 const 箭头函数形式写的，不会被这条抓进来。 */
function listFns(src) {
  const out = [];
  const re = /(?:^|\n)\s{0,4}(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return Array.from(new Set(out));
}

function lineCount(src, name) {
  const re = new RegExp('(?:^|\\n)\\s{0,4}(?:async\\s+)?function\\s+' + name.replace(/\$/g, '\\$') + '\\s*\\(');
  const m = re.exec(src);
  if (!m) return 0;
  const at = m.index + (m[0].startsWith('\n') ? 1 : 0);
  let depth = 0;
  let started = false;
  for (let i = at; i < src.length; i++) {
    if (src[i] === '{') {
      depth++;
      started = true;
    } else if (src[i] === '}') {
      depth--;
      if (started && depth === 0) return src.slice(at, i + 1).split('\n').length;
    }
  }
  return 0;
}

let fnTotal = 0;
let missTotal = 0;
const seenFns = new Set();

for (const rel of SOURCES) {
  const p = path.join(ROOT, rel);
  ok('源文件存在：' + rel, fs.existsSync(p));
  if (!fs.existsSync(p)) continue;

  const src = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  const fns = listFns(src);
  fns.forEach((f) => seenFns.add(f));
  fnTotal += fns.length;
  if (NO_FN.test(rel)) ok('纯箭头/常量的文件确实没有 function 声明：' + rel, fns.length === 0, '扫到 ' + fns.join('、'));
  else ok('源文件里有函数：' + rel, fns.length > 0, '一个都没扫到，正则该修');
  if (LIST) console.log(rel + ' → ' + fns.join(' '));

  const pending = PENDING[rel] || [];
  const miss = fns.filter((f) => testBodies.indexOf(f) < 0);
  const unexpected = miss.filter((f) => pending.indexOf(f) < 0);
  missTotal += miss.length;
  const detail = unexpected.map((f) => f + '(' + lineCount(src, f) + ' 行)').join('、');
  ok(
    '每个函数都被测试提到（或有登记在 PENDING）：' + rel,
    unexpected.length === 0,
    unexpected.length ? '没提到也没登记 ' + detail : ''
  );

  // 表要保鲜：登记了但已经补上测试的，必须从表里删掉
  const stale = pending.filter((f) => testBodies.indexOf(f) >= 0);
  ok('PENDING 里没有已经补上测试的：' + rel, stale.length === 0, stale.length ? '该删：' + stale.join('、') : '');

  // 表要保鲜：登记的名字必须还在源文件里
  const gone = pending.filter((f) => fns.indexOf(f) < 0);
  ok('PENDING 里的函数名都还在源文件里：' + rel, gone.length === 0, gone.length ? '改了名或删了：' + gone.join('、') : '');
}

// PENDING 表里的每个文件都得真存在（写错了路径 → 红，而不是悄悄没生效）
for (const rel of Object.keys(PENDING)) {
  ok('PENDING 指向的源文件存在：' + rel, SOURCES.indexOf(rel) >= 0);
}

/* 这条不是精确值，是「扫描器没坏」的哨兵：文件没被漏读、也没把注释里的
   文字当成函数。功能长一批就往上抬一档，别为了凑数去拆函数。 */
ok('整个仓库的函数总数在合理范围（600–1000）', fnTotal >= 600 && fnTotal <= 1000, '实际 ' + fnTotal + ' 个');
ok('扫到的源文件数在合理范围（30–60）', SOURCES.length >= 30 && SOURCES.length <= 60, '实际 ' + SOURCES.length + ' 个');
ok('没被提到的函数数正好等于 PENDING_TOTAL（' + PENDING_TOTAL + '）', missTotal === PENDING_TOTAL, '实际 ' + missTotal + ' 个');
n++;

/* 提到名字 ≠ 测到东西。一个测试文件里至少得有 3 条断言调用，否则很可能是
   「在一句注释里提了这个函数」或者空壳文件顶了名字，让上面的覆盖检查假绿。
   三种方言都算：ok(/eq(/deep(/has(/lacks(/check( 这套、实机脚本的 record(、
   以及 node:assert 的 assert.。
   唯一一个例外是 verify-constants.mjs —— 它把结果打在日志里、用 bad++ 加
   process.exit(1) 报失败，下面单独盯它有没有那条出口。 */
const ASSERT_CALL = /\b(ok|eq|deep|has|lacks|check|record)\(|\bassert\./g;
const NO_ASSERT = ['verify-constants.mjs'];
const thin = [];
for (const t of testFiles) {
  if (NO_ASSERT.indexOf(t.name) >= 0) continue;
  const cnt = (t.body.match(ASSERT_CALL) || []).length;
  if (cnt < 3) thin.push(t.name + '(' + cnt + ')');
}
ok('每个测试文件至少 3 条断言', thin.length === 0, thin.length ? '太薄：' + thin.join('、') : '');
for (const name of NO_ASSERT) {
  const t = testFiles.find((x) => x.name === name);
  ok('例外文件自己会报失败退出：' + name, !!t && t.body.indexOf('process.exit(1)') >= 0);
}
