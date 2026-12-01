#!/usr/bin/env node
/* 把「需要真机/令牌/实参」的那批脚本逐个跑一遍，出一张表。
   ----------------------------------------------------------------------------
   node tools/all.mjs 默认不跑它们（NEED_ENV 那一族），因为回归门槛要的是
   "在这台机器上裸跑就该全绿"。但真到了要上真机的时候，得有个东西一次跑完
   并告出「哪几个挂了、挂在哪」——就是它。

   判绿的口径和 all.mjs 一致：退出码 0，且输出里没有以 ✗ 开头的行
   （有脚本忘了 process.exit(1)，只看退出码会被骗）。

   跑法：
     node tools/all-live.mjs                 跑全部
     node tools/all-live.mjs --only live-    只跑名字匹配的
     node tools/all-live.mjs --timeout 120000
*/
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const ONLY = opt('only', '');
const TIMEOUT = Number(opt('timeout', '120000'));

/* 需要外部条件的那一族，和 all.mjs 的 NEED_ENV 对齐 */
const NEED_ENV = /^(cdp-|live-|pw-|check-ad-types|check-bid-cols|check-bid-plan|check-creative-body|bump-version)/;
/* all.mjs 自己、以及必须人工在旁边看着的（会真的提交广告/绑卡）不在这里跑 */
const MANUAL = new Set(['all.mjs', 'all-live.mjs', 'start-live.mjs', 'which-port.mjs', 'cdp-port.mjs']);

const files = fs.readdirSync(HERE)
  .filter((f) => f.endsWith('.mjs') && NEED_ENV.test(f) && !MANUAL.has(f))
  .filter((f) => !ONLY || new RegExp(ONLY).test(f))
  .sort();

if (!files.length) {
  console.log('没有匹配的脚本。');
  process.exit(0);
}

function run(file) {
  return new Promise((res) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [path.join(HERE, file)], { cwd: ROOT, windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* 已经退了 */ }
    }, TIMEOUT);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      const killed = Date.now() - t0 >= TIMEOUT - 500;
      res({ file, code, out, err, ms: Date.now() - t0, killed });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      res({ file, code: -1, out, err: String(e.message), ms: Date.now() - t0, killed: false });
    });
  });
}

/* 一个失败到底算「脚本坏了」还是「这台机器没条件」，要能分开——
   分不开的话，真红点会被一堆"没装 AdsPower"淹掉，正是最难看的那种。 */
function reason(r) {
  if (r.killed) return '超时';
  const all = (r.out + '\n' + r.err).trim();
  if (/连不上|ECONNREFUSED|找不到|ERR_BLOCKED_BY_CLIENT|没有这列|用法：|用法:/.test(all)) return '缺条件';
  const m = all.match(/^\s*✗.*$/m);
  if (m) return '失败: ' + m[0].trim().slice(0, 60);
  const e = all.match(/^\s*(?:Error|TypeError|ReferenceError|SyntaxError)[^\n]*$/m);
  if (e) return '抛错: ' + e[0].trim().slice(0, 60);
  if (r.code !== 0) return '退出码 ' + r.code;
  return '';
}

const silentFail = (r) => r.code === 0 && /^\s*✗/m.test(r.out || '');

const rows = [];
for (const f of files) {
  const r = await run(f);
  const ok = r.code === 0 && !silentFail(r);
  rows.push({ ...r, ok, why: ok ? '' : reason(r) });
  const mark = ok ? '✓' : '✗';
  const secs = (r.ms / 1000).toFixed(1) + 's';
  console.log(`${mark} ${f.padEnd(32)} ${secs.padStart(7)}  ${rows[rows.length - 1].why}`);
}

const pass = rows.filter((r) => r.ok).length;
const fail = rows.filter((r) => !r.ok && r.why !== '缺条件').length;
const skip = rows.filter((r) => !r.ok && r.why === '缺条件').length;

console.log('\n' + '─'.repeat(72));
console.log(`${pass} 通过 · ${fail} 失败 · ${skip} 缺条件（这台机器上跑不了）· 共 ${rows.length}`);
if (fail) {
  console.log('\n需要看的：');
  rows.filter((r) => !r.ok && r.why !== '缺条件').forEach((r) => console.log(`  ${r.file}: ${r.why}`));
}
process.exit(fail ? 1 : 0);
