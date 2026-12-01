/*
  verify-m02-apply-flow.mjs · 02 的「应用到一个户」这层壳

  apply() 只有十四行，但里面有两个容易写错的地方：

    1. skipIfExists 是 !force —— 用户点「覆盖」时不能跳过，点普通应用时才能跳过
    2. 先回包、再刷新（setTimeout 700ms）。反过来的话，页面跳转会把响应吃掉，
       面板上永远显示「正在应用…」，用户再点一次就重复建了一轮指标

  这层错了的表现：
    - 应用成功但页面没切到新预设 → 用户以为没生效，再点一次
    - 以为没生效 → 重复建自定义指标 → 户里堆一串同名的
    - 该跳过的没跳过 → 明明已经有同名预设，还是建了第二份
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '02', 'content.js'), 'utf8');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail)); }
}
function check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

function slice(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('源码里找不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

const BODY = slice('async function apply(') + '\nreturn { apply };';

/* 假时钟：定时器进队列，测试自己推 */
function mkClock() {
  let t = 0;
  let seq = 0;
  const q = [];
  return {
    setTimeout(fn, ms) { q.push({ at: t + (ms || 0), seq: ++seq, fn }); return seq; },
    clearTimeout() {},
    now: () => t,
    async tick(ms) {
      const target = t + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at || a.seq - b.seq);
        if (!q.length || q[0].at > target) break;
        const j = q.shift();
        t = j.at;
        j.fn();
        await Promise.resolve();
      }
      t = target;
    },
    pending: () => q.length,
  };
}

function mkEnv(o) {
  o = o || {};
  const clock = mkClock();
  const calls = [];
  const fn = new Function(
    'getAccountId', 'applyToAccount', 'reloadWithPreset', 'setTimeout', 'apiVersion',
    BODY
  );
  const api = fn(
    () => (o.act === undefined ? '123456789' : o.act),
    async (id, tpl, opt) => { calls.push(['applyToAccount', id, opt]); return o.result || { skipped: false, presetId: '77', metricsCreated: 2, metricsReused: 1 }; },
    (id) => { calls.push(['reload', id]); },
    (fn2, ms) => clock.setTimeout(fn2, ms),
    'v21.0'
  );
  return { api, calls, clock };
}

/* ================= [1] 正常路径 ================= */
console.log('\n[1] 正常路径');
{
  const env = mkEnv();
  let r;
  const p = env.api.apply({ id: 'tpl' }, false);
  /* apply 内部第一个 await 之后才会走到 setTimeout，先把微任务跑完 */
  await Promise.resolve();
  r = await p;
  check('[1] 回包带新预设 id', r.presetId, '77');
  check('[1] 回包带账户 id', r.accountId, '123456789');
  check('[1] 回包带版本号', r.version, 'v21.0');
  check('[1] metricsCreated 是「新建 + 复用」之和', r.metricsCreated, 3);
  ok('[1] 回包时还没刷新（先回包、再刷新）', env.calls.every((c) => c[0] !== 'reload'), JSON.stringify(env.calls));
  ok('[1] 定时器已经挂上', env.clock.pending() === 1, '待执行 ' + env.clock.pending() + ' 个');

  /* 700ms 之后才刷新 */
  await env.clock.tick(699);
  ok('[1] 699ms 时还没刷新', env.calls.every((c) => c[0] !== 'reload'), JSON.stringify(env.calls));
  await env.clock.tick(2);
  check('[1] 700ms 后刷新到新预设', env.calls.filter((c) => c[0] === 'reload'), [['reload', '77']]);
}

/* ================= [2] 该跳过的时候跳过 ================= */
console.log('\n[2] 跳过');
{
  const env = mkEnv({ result: { skipped: true, reason: '已经有一模一样的预设了', presetId: '55', metricsCreated: 0, metricsReused: 0 } });
  const r = await env.api.apply({ id: 'tpl' }, false);
  check('[2] skipped 为 true', r.skipped, true);
  check('[2] 说明原样带回来', r.reason, '已经有一模一样的预设了');
  check('[2] 给回已有那份预设的 id', r.presetId, '55');
  ok('[2] 跳过时不刷新页面', env.calls.every((c) => c[0] !== 'reload'), JSON.stringify(env.calls));
  ok('[2] 跳过时不挂定时器', env.clock.pending() === 0, '待执行 ' + env.clock.pending() + ' 个');
}

/* ================= [3] force 与 skipIfExists ================= */
console.log('\n[3] force 的语义');
{
  const env1 = mkEnv();
  await env1.api.apply({ id: 'tpl' }, false);
  check('[3] 不 force 时 skipIfExists 是 true', env1.calls[0][2], { skipIfExists: true });

  const env2 = mkEnv();
  await env2.api.apply({ id: 'tpl' }, true);
  check('[3] force 时 skipIfExists 是 false', env2.calls[0][2], { skipIfExists: false });
}

/* ================= [4] 没有账户 ================= */
console.log('\n[4] 没有账户');
{
  const env = mkEnv({ act: null });
  let e = null;
  try { await env.api.apply({ id: 'tpl' }, false); } catch (err) { e = err; }
  ok('[4] 抛错', e && /无法从 URL 识别广告账户/.test(e.message), e && e.message);
  ok('[4] 一个请求都不发', env.calls.length === 0, JSON.stringify(env.calls));
}

/* ================= [5] 源码守护 ================= */
console.log('\n[5] 源码守护');
{
  const fn = slice('async function apply(');
  ok('[5] skipIfExists 是 !force', /skipIfExists: !force/.test(fn));
  ok('[5] 刷新放在 setTimeout 里（先回包）', /setTimeout\(\(\) => reloadWithPreset\(r\.presetId\), 700\)/.test(fn));
  ok('[5] 跳过时早返回，不走到刷新', /if \(r\.skipped\) \{[\s\S]*?return \{[\s\S]*?\};\s*\}\s*\/\//.test(fn));
  ok('[5] metricsCreated 把复用算进去', /r\.metricsCreated \+ r\.metricsReused/.test(fn));
}

console.log('\n' + (fails.length ? '✗ 2 应用流程：' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）' : '✓ 2 应用流程全部通过（' + pass + ' 过 / 0 失败）'));
process.exit(fails.length ? 1 : 0);
