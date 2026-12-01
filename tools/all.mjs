/* 全量回归跑手。串行跑 tools 下的自检脚本，失败自动重跑一次，最后汇总。
 *
 *   node tools/all.mjs                    # 全部（跳过 live-accept：那个要真机实例）
 *   node tools/all.mjs --only m06         # 只跑名字里带 m06 的
 *   node tools/all.mjs --retries 0        # 不重试
 *   node tools/all.mjs --timeout 600000   # 每个脚本 10 分钟超时
 *
 * 为什么要重试：verify-exporter / e2e 这类会自己拉一个 headless Chrome，串着跑十几个之后
 * 偶尔会撞上系统资源紧张（profile 目录没删干净、进程还没退），表现为中途抛异常、exit 1，
 * 单独跑必定通过。重试一次能把这类噪音摘掉；重试后仍失败就是真失败。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = path.join(ROOT, 'tools');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const ONLY = opt('only', '');
const RETRIES = Number(opt('retries', '1'));
const TIMEOUT = Number(opt('timeout', '300000'));

/* 要额外参数的脚本 */
const EXTRA = { 'engine-baseline.mjs': ['--compare'], 'live-accept.mjs': ['--selftest'] };
/* 不进回归的：这几个要么是它自己、要么是跑别人的批量跑手、要么只是被 import 的模块。
   把它们当测试跑会重复跑一遍真机族（all-live 就是干这个的），白等五分钟还报超时。 */
const SKIP = new Set([
  'all.mjs',
  'all-live.mjs',
  'start-live.mjs',
  'live-unbound.mjs',
  'live-unbound-detail.mjs',
  'live-unbound-zoom.mjs',
  /* 不是测试，是被别的脚本 import 的辅助模块 */
  'cdp-port.mjs',
  'which-port.mjs',
  /* 不是测试，是往 AdsPower 装副本的部署脚本：会复制文件、还会让浏览器重载扩展。
     混在回归里等于每跑一次测试就动一次真环境；干净机器上还会因为找不到目录而红。 */
  'deploy-ext.mjs',
]);

/* 需要外部条件才能跑的脚本族：真机 Chrome、CDP 端点、FB_TOKEN、或者一个 xlsx 实参。
 * 它们默认不跑，加 --live 才跑。理由：回归门槛必须是一个"在这台机器上裸跑就该全绿"
 * 的东西。把这些混进去，真正的红点会被 47 条"没有令牌"淹掉——那正是最难看的假红。
 * 想单独验某一个，用 --only 点名，它照样能被选中。 */
const NEED_ENV = /^(cdp-|live-|pw-|check-ad-types|check-bid-cols|check-bid-plan|check-creative-body|bump-version)/;
const LIVE = argv.includes('--live');

const files = fs.readdirSync(TOOLS)
  .filter((f) => f.endsWith('.mjs') && !SKIP.has(f))
  .filter((f) => LIVE || ONLY || !NEED_ENV.test(f))
  .filter((f) => !ONLY || new RegExp(ONLY).test(f))
  .sort();
const envSkipped = LIVE ? 0 : fs.readdirSync(TOOLS)
  .filter((f) => f.endsWith('.mjs') && !SKIP.has(f) && NEED_ENV.test(f)).length;

function run(file) {
  return new Promise((res) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [path.join(TOOLS, file)].concat(EXTRA[file] || []),
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) {} }, TIMEOUT);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      res({ file, code: timedOut ? -1 : code, timedOut, out, err, ms: Date.now() - t0 });
    });
  });
}

const fails = [];
console.log(`跑 ${files.length} 个脚本 · 每个上限 ${Math.round(TIMEOUT / 1000)}s · 失败重试 ${RETRIES} 次`);
if (envSkipped) console.log(`（另有 ${envSkipped} 个要真机/令牌/实参的脚本没跑，加 --live 才跑）`);
console.log('');

/* 重试成功时把第一次为什么挂留一句话，别让「第 2 次才过」变成无声的噪音 */
const why = (r) => {
  const t = ((r.err || '').trim() || (r.out || '').trim()).split('\n').map((s) => s.trim()).filter(Boolean);
  const hit = t.find((l) => /✗|Error|error|失败|超时/.test(l)) || t[t.length - 1] || '';
  return hit.slice(0, 120);
};

/* 脚本 exit 0 但输出里有 ✗ 行 = 它忘了 exit 1。
   回归门槛只看退出码的话，一个漏了 process.exit(1) 的脚本会让失败无声通过 ——
   而「新写了一个测试、断言全绿、其实失败被吃掉」正是最难受的那种假绿。 */
const silentFail = (r) => r.code === 0 && /^\s*✗/m.test(r.out || '');
const bad = (r) => r.code !== 0 || silentFail(r);

for (const f of files) {
  let r = await run(f);
  let tried = 1;
  const first = bad(r) ? r : null;
  while (bad(r) && tried <= RETRIES) { tried++; r = await run(f); }
  const mark = bad(r) ? '✗' : '✓';
  const extra = tried > 1 ? `（第 ${tried} 次才过：${why(first)}）` : '';
  console.log(`${mark} ${f.padEnd(30)} ${(r.ms / 1000).toFixed(1)}s${extra}`);
  if (bad(r)) fails.push(Object.assign({ tried, silent: silentFail(r) }, r));
}

console.log('\n' + '─'.repeat(60));
if (!fails.length) {
  console.log(`✓ ${files.length} 个脚本全部通过`);
  process.exit(0);
}
console.log(`✗ ${fails.length}/${files.length} 个脚本失败：\n`);
fails.forEach((r) => {
  const why0 = r.silent ? '（退出码是 0，但输出里有 ✗ 行 —— 这个脚本没 exit 1）' : r.timedOut ? '（超时）' : '';
  console.log(`【${r.file}】exit=${r.code}${why0} 跑了 ${r.tried} 次`);
  const tail = (r.err.trim() || r.out.trim()).split('\n');
  tail.slice(-25).forEach((l) => console.log('  ' + l));
  console.log('');
});
process.exit(1);
