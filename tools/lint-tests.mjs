/*
  lint-tests.mjs · 检查测试脚本自己有没有「假断言」

  比没有断言更糟的是【永远会通过的断言】—— 它让「全部通过」这句话没有意义。
  这一路走过来踩过三次：

    1. verify-m04-settle 里 ok('还给整轮广播了一次', true, '')   → 恒真
    2. verify-m02-batch 里 P === P && true                        → 恒真
    3. verify-m06-explain 的排序断言，fixture 恰好与不修时一样     → 抓不到 bug

  前两种能静态查出来。第三种查不出来，只能在写 fixture 的时候自己想
  「不修的话结果会不会恰好一样」。

  这里查四件事：
    A. ok(..., true) / ok(..., !0)            —— 直接恒真
    B. check(name, X, X)                       —— 两边同一个表达式
    C. if (false) 包住的断言块                 —— 死代码
    D. 一个脚本没有任何失败路径（没有 fails.push / process.exit / exitCode）
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOOLS = path.join(ROOT, 'tools');

const files = fs.readdirSync(TOOLS).filter((f) => /^verify-.*\.mjs$/.test(f)).sort();

const problems = [];

function lineAt(text, idx) {
  let n = 1;
  for (let i = 0; i < idx && i < text.length; i++) if (text[i] === '\n') n++;
  return n;
}

/* 把注释内容换成等长空格，代码保持原样 —— 这样下标和行号都不变。
   为什么需要这一步：注释里写「把这段挪到 if (false) 后面就抓不到了」
   是在解释这条规则本身，不是死代码；不跳过注释的话，越认真写解释越被自己绊倒。
   字符串里的 // 不能当注释（测试里到处是 https://graph.facebook.com），
   所以要真的扫一遍引号状态，不能拿正则一把梭。 */
function blankComments(text) {
  const out = text.split('');
  let i = 0;
  let state = 'code'; // code | line | block | sq | dq | tpl
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (c === '/' && n === '*') { state = 'block'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; i++; continue; }
      out[i] = ' '; i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') { out[i] = ' '; out[i + 1] = ' '; state = 'code'; i += 2; continue; }
      if (c !== '\n') out[i] = ' '; // 保留换行，行号才对得上
      i++; continue;
    }
    /* 字符串里：只关心转义和收尾引号 */
    if (c === '\\') { i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code';
    i++;
  }
  return out.join('');
}

for (const f of files) {
  const text = fs.readFileSync(path.join(TOOLS, f), 'utf8');
  /* 所有判据都跑在「注释被抹成空格」的版本上：注释里提到某条写法是在解释规则，
     不是在犯这个错。长度不变，所以下标和行号仍然对得上原文。 */
  const code = blankComments(text);

  /* E. process.on('exit') 兜底必须在文件前 1/3
        写在末尾等于没写：中途崩了就永远轮不到它，
        输出只剩一个退出码、一条 ✗ 都看不到 —— 这比「没兜底」更坑，
        因为「红 0 条」看着像通过。 */
  const exitAt = code.indexOf("process.on('exit'");
  if (exitAt >= 0 && exitAt / code.length > 1 / 3) {
    problems.push({
      file: f,
      line: lineAt(text, exitAt),
      what: '兜底写在文件后 2/3（中途崩了轮不到它）：挪到 const fails 声明后面',
      src: '',
    });
  }

  /* A. ok(name, true) —— 恒真 */
  const reA = /\bok\(\s*(['"`])(?:(?!\1).)*\1\s*,\s*(?:true|!0)\s*[,)]/g;
  for (const m of code.matchAll(reA)) {
    problems.push({ file: f, line: lineAt(text, m.index), what: '恒真断言：ok(..., true)', src: m[0].slice(0, 70) });
  }

  /* B. check(name, X, X) —— 两边字面量一样 */
  const reB = /\bcheck\(\s*(['"`])(?:(?!\1).)*\1\s*,\s*([^,()'\n]+?)\s*,\s*\2\s*[,)]/g;
  for (const m of code.matchAll(reB)) {
    problems.push({ file: f, line: lineAt(text, m.index), what: '两边同一个表达式：check(..., ' + m[2].trim() + ', ' + m[2].trim() + ')', src: m[0].slice(0, 70) });
  }

  /* C. if (false) —— 只认代码里的，注释里解释这条规则不算 */
  for (const m of code.matchAll(/\bif\s*\(\s*false\s*\)/g)) {
    problems.push({ file: f, line: lineAt(text, m.index), what: 'if (false) 包住的死代码', src: m[0].slice(0, 40) });
  }

  /* C2. assert.ok(true) —— 同样恒真（用 node:assert 的那批脚本） */
  for (const m of code.matchAll(/\bassert\.ok\(\s*(?:true|!0)\s*[,)]/g)) {
    problems.push({ file: f, line: lineAt(text, m.index), what: '恒真断言：assert.ok(true)', src: m[0] });
  }

  /* D. 有没有失败路径：自己写的 fails.push、process.exit、exitCode，
        或者 node:assert / node:test（assert 抛错就是非零退出） */
  const hasFail = /fails\.push\(|process\.exit\(\s*[^0)]|exitCode\s*=|assert\.(?:ok|equal|strictEqual|deepEqual|deepStrictEqual|fail|throws|rejects)\(|[^.\w]test\(/.test(code);
  if (!hasFail) {
    problems.push({ file: f, line: 1, what: '这个脚本跑不出失败（没有 fails.push / process.exit / exitCode / assert / test）', src: '' });
  }
}

console.log('扫了 ' + files.length + ' 个测试脚本');

if (!problems.length) {
  console.log('✓ 测试脚本自检全部通过（没有恒真断言 / 死代码 / 沉默的失败）');
  process.exit(0);
}

for (const p of problems) {
  console.log('✗ ' + p.file + ':' + p.line + '  ' + p.what);
  if (p.src) console.log('    ' + p.src);
}
console.log('\n✗ 测试脚本自检：' + problems.length + ' 个问题');
process.exit(1);
