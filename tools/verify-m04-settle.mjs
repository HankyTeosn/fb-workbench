/* 04 下载中心 · 任务收尾判定

   跑法：node tools/verify-m04-settle.mjs

   settleDownload 决定「这条下载算完成还是失败」。它错了不会报错：
     - 完成的下一次事件被 interrupts 覆盖成失败（看着像下坏了）
     - 中断的停在 saving 永远不动（进度条卡死）
     - 极小的文件在监听注册前就下完，永远等不到事件 → 卡在 saving 两小时
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, 'bg', '04.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n}\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 3);
}

function sliceListener(src) {
  const at = src.indexOf('chrome.downloads.onChanged.addListener(');
  if (at < 0) throw new Error('找不到 onChanged 监听器');
  const end = src.indexOf('\n});\n', at);
  if (end < 0) throw new Error('onChanged 监听器结尾找不到');
  return src.slice(at, end + 4);
}

const BODY = [
  sliceFn(SRC, 'function settleDownload(job, error)'),
  sliceFn(SRC, 'function trackDownload(job)'),
  sliceListener(SRC),
  'return { settleDownload, trackDownload };',
].join('\n');

function harness() {
  const env = {
    history: [],
    broadcasts: 0,
    pumps: 0,
    trackers: new Map(),
    timers: [],
    cleared: [],
    onChanged: null,
    throttle: 0,
  };
  const chrome = {
    downloads: {
      onChanged: { addListener: (fn) => { env.onChanged = fn; } },
      search: (q, cb) => { env.searchResult = q; setImmediate(() => cb(env.searchAnswer || [])); },
    },
  };
  const fakeSetTimeout = (fn, ms) => { const id = env.timers.length + 1; env.timers.push({ id, fn, ms }); return id; };
  const fakeClearTimeout = (id) => { env.cleared.push(id); };
  const sb = new Function(
    'chrome', 'TERMINAL', 'trackers', 'pushHistory', 'broadcast', 'pump', 'setTimeout', 'clearTimeout', 'throttledBroadcast', 'Date', 'Math',
    BODY + '\nreturn { settleDownload, trackDownload };'
  )(
    chrome,
    ['done', 'failed', 'canceled'],
    env.trackers,
    (j) => env.history.push(j),
    () => { env.broadcasts++; },
    () => { env.pumps++; },
    fakeSetTimeout,
    fakeClearTimeout,
    () => { env.throttle++; },
    { now: () => 1700000000000 },
    Math
  );
  return { ...sb, env, chrome };
}

const job = (extra = {}) => Object.assign({ id: 'j1', state: 'saving', url: 'https://a/b.mp4', name: 'b.mp4', progress: 42, error: '', finishedAt: 0, downloadId: 1, bytes: 0, total: 0 }, extra);

console.log('[1] settleDownload：正常完成');
{
  const { settleDownload, env } = harness();
  const j = job();
  settleDownload(j, '');
  check('状态变 done', j.state === 'done', j.state);
  check('进度拉到 100', j.progress === 100, String(j.progress));
  check('记了完成时间', j.finishedAt === 1700000000000, String(j.finishedAt));
  check('进了历史', env.history.length === 1, String(env.history.length));
  check('广播了一次', env.broadcasts === 1, String(env.broadcasts));
  check('叫了一次 pump 接下一单', env.pumps === 1, String(env.pumps));
}

console.log('[2] settleDownload：失败');
{
  const { settleDownload } = harness();
  const j = job();
  settleDownload(j, 'NETWORK_FAILED');
  check('状态变 failed', j.state === 'failed', j.state);
  check('错误原因写进去', j.error === 'NETWORK_FAILED', j.error);
  check('进度不假装满', j.progress === 42, String(j.progress));
}

console.log('[3] settleDownload：已经结束的不许改');
{
  const { settleDownload, env } = harness();
  const done = job({ state: 'done', progress: 100 });
  settleDownload(done, '下载中断');
  check('done 之后来一条中断，不改状态', done.state === 'done', done.state);
  check('错误原因也不会被写进去', done.error === '', JSON.stringify(done.error));
  check('不会重复进历史', env.history.length === 0, String(env.history.length));

  const canceled = job({ state: 'canceled' });
  settleDownload(canceled, '');
  check('用户取消过的不会变成 done', canceled.state === 'canceled', canceled.state);

  const failed = job({ state: 'failed' });
  settleDownload(failed, '');
  check('失败过的不会变成 done', failed.state === 'failed', failed.state);
}

console.log('[4] trackDownload：没有 downloadId 就直接结束');
{
  const { trackDownload, env } = harness();
  const j = job({ downloadId: null });
  let settled = false;
  trackDownload(j).then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  check('不注册跟踪、立刻 resolve', settled && env.trackers.size === 0, String(env.trackers.size));
}

console.log('[5] trackDownload：收到 complete');
{
  const { trackDownload, env } = harness();
  const j = job();
  let settled = false;
  const p = trackDownload(j).then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  check('注册进跟踪表', env.trackers.has(1), String(env.trackers.size));

  env.onChanged({ id: 1, state: { current: 'complete' }, bytesReceived: { current: 900 }, totalBytes: { current: 1000 } });
  await p;
  check('任务标成 done', j.state === 'done', j.state);
  check('进度 100', j.progress === 100, String(j.progress));
  check('跟踪表清掉', !env.trackers.has(1), String(env.trackers.size));
  check('Promise 放行（不会一直等）', settled, '');
  check('定时器被清掉', env.cleared.indexOf(1) >= 0, JSON.stringify(env.cleared));
}

console.log('[6] trackDownload：收到 interrupted');
{
  const { trackDownload, env } = harness();
  const j = job();
  const p = trackDownload(j);
  await new Promise((r) => setImmediate(r));
  env.onChanged({ id: 1, state: { current: 'interrupted' }, error: { current: 'FILE_NO_SPACE' } });
  await p;
  check('任务标成 failed', j.state === 'failed', j.state);
  check('错误原因带出来', j.error === 'FILE_NO_SPACE', j.error);
  check('跟踪表清掉', !env.trackers.has(1), String(env.trackers.size));
}

console.log('[7] trackDownload：注册前就下完了（极小文件）');
{
  const { trackDownload, env } = harness();
  const j = job();
  env.searchAnswer = [{ id: 1, state: 'complete' }];
  let settled = false;
  const p = trackDownload(j).then(() => { settled = true; });
  await p;
  check('补查一次状态', env.searchResult && env.searchResult.id === 1, JSON.stringify(env.searchResult));
  check('已经是 complete 就标 done', j.state === 'done', j.state);
  check('Promise 放行', settled, '');
  check('跟踪表清掉', !env.trackers.has(1), String(env.trackers.size));
}

console.log('[8] trackDownload：两小时没动静');
{
  const { trackDownload, env } = harness();
  const j = job();
  const p = trackDownload(j);
  await new Promise((r) => setImmediate(r));
  check('挂了一个 2 小时的兜底定时器', env.timers.length === 1 && env.timers[0].ms === 7200000, JSON.stringify(env.timers.map((t) => t.ms)));
  env.timers[0].fn();
  await p;
  check('超时标成 failed', j.state === 'failed', j.state);
  check('错误说明是超时', /超时/.test(j.error), j.error);
  check('不会永久卡在 saving', j.state !== 'saving', j.state);
}

console.log('[9] trackDownload：进度事件只更新数字，不结束任务');
{
  const { trackDownload, env } = harness();
  const j = job();
  let settled = false;
  trackDownload(j).then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  env.onChanged({ id: 1, bytesReceived: { current: 250 }, totalBytes: { current: 1000 } });
  await new Promise((r) => setImmediate(r));
  check('字节数与总量更新', j.bytes === 250 && j.total === 1000, j.bytes + '/' + j.total);
  check('进度到 25%', j.progress === 25, String(j.progress));
  check('任务还没结束', !settled && j.state === 'saving', j.state);
  check('进度事件会触发一次节流广播', env.throttle === 1, String(env.throttle));
}

console.log('[10] 源码守护');
{
  check('终态不许改', /if \(TERMINAL.includes\(job\.state\)\) return;/.test(SRC), '');
  check('两小时兜底要标 failed', /下载超时（2 小时）/.test(SRC), '');
  check('注册后补查一次状态', /chrome\.downloads\.search\(\{ id: id \}/.test(SRC), '');
  check('complete 与 interrupted 都收尾', /st === 'complete' \|\| st === 'interrupted'/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 任务收尾判定全部通过（${assertions} 项）`);
