#!/usr/bin/env node
/* ==========================================================================
   算法常量锁
   01 的「多语言块状导出」列定位依赖这三个值。改任何一个，跨账户导入必失败。
   拆分/搬运 engine.js 时必须逐字保留。
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const EXT = '01';
const candidates = [
  path.join(ROOT, EXT, 'lib', 'engine.js'),
  path.join(ROOT, EXT, 'lib', 'engine')
];

function collect() {
  const out = [];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(p)) if (f.endsWith('.js')) out.push(path.join(p, f));
    } else {
      out.push(p);
    }
  }
  return out;
}

const RULES = [
  { name: 'TAIL_START = 202', re: /TAIL_START\s*=\s*202\b/, why: '列202 = Display Link，尾部行字段 k → 列 202+k' },
  { name: 'BODY_CNT = 9', re: /BODY_CNT\s*=\s*9\b/, why: '每段广告的正文行数' },
  { name: 'TAIL_MIN 系数 H * 0.05', re: /H\s*\*\s*0\.05/, why: '尾部行判定阈值（5% 容差）' }
];

const files = collect();
if (!files.length) {
  console.error(`✗ 找不到 engine 源码：${EXT}\\lib\\engine.js`);
  process.exit(1);
}

const text = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
let bad = 0;

console.log(`\n  常量锁校验（${files.length} 个文件）`);
console.log('  ' + '-'.repeat(58));
for (const r of RULES) {
  const ok = r.re.test(text);
  if (!ok) bad++;
  console.log(`  ${ok ? '✓' : '✗'} ${r.name.padEnd(24)} ${ok ? '' : '缺失或被改动 → ' + r.why}`);
}
console.log('');

if (bad) {
  console.error('✗ 常量锁校验未通过：这些值绝对不能被修改');
  process.exit(1);
}
console.log('✓ 常量锁校验通过');
