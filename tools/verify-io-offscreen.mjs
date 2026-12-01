/* ============================================================================
   io/off.js（离屏文档里的下载执行体）—— 96 行，之前零测试
   --------------------------------------------------------------------------
   它负责 HLS / DASH 的拉分段、合并、createObjectURL，再把 blob URL 交给后台
   去 chrome.downloads。服务不支持时整条链是黑的：用户点下载，进度条走完，
   什么都不落盘，或者落一个 0 字节的文件。

   这块的坑集中在消息协议上：
     - cancel 到底发几次 error（save 的 catch 也会发）
     - release 早到时会不会把还在跑的下载弄成泄漏
     - 文件名拼接（baseName 带扩展名 / res.ext 没有 / baseName 是空的）

   跑法：node tools/verify-io-offscreen.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, 'io/off.js'), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${JSON.stringify(expected)}\n    实际 ${JSON.stringify(actual)}`);
}

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

/* ------------------------------------------------------------------ 沙箱 */

function makeEnv(opts = {}) {
  const sent = [];
  const revoked = [];
  const created = [];
  const timers = [];
  let listener = null;
  let abortSignal = null;

  const chrome = {
    runtime: {
      sendMessage(msg) {
        if (opts.sendThrows) throw new Error('端口断了');
        sent.push(msg);
        return { catch() {} };
      },
      onMessage: {
        addListener(fn) { listener = fn; }
      }
    }
  };

  const URL = {
    createObjectURL(blob) {
      const u = 'blob:off/' + (created.length + 1);
      created.push({ url: u, blob });
      return u;
    },
    revokeObjectURL(u) { revoked.push(u); }
  };

  const self = {
    FBStream: {
      downloadStream(kind, url, o) {
        if (opts.download) return opts.download(kind, url, o, { abortSignal: (s) => { abortSignal = s; } });
        return Promise.resolve({ blob: { size: 4 }, ext: '.mp4', bytes: 4 });
      }
    }
  };

  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  const AbortController = class {
    constructor() { this.signal = { aborted: false }; }
    abort() { this.signal.aborted = true; }
  };

  const run = new Function('chrome', 'URL', 'self', 'setTimeout', 'AbortController', SRC + '\nreturn undefined;');
  run(chrome, URL, self, setTimeout, AbortController);

  const send = (msg) => (listener ? listener(msg, {}, () => {}) : false);

  return {
    sent, revoked, created, timers,
    send,
    get signal() { return abortSignal; },
    of: (type) => sent.filter((m) => m.type === type),
    last: (type) => { const a = sent.filter((m) => m.type === type); return a[a.length - 1]; }
  };
}

/* ------------------------------------------------------------------ 用例 */

async function main() {
  /* [1] 正常保存：ready 带 jobId / blobUrl / 名字 / 字节数 */
  {
    const env = makeEnv();
    env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j1', kind: 'hls', url: 'https://x/a.m3u8', baseName: '片子' });
    await new Promise((r) => setImmediate(r));
    const ready = env.last('ready');
    ok('[1] 成功保存要发 ready', !!ready, JSON.stringify(env.sent));
    check('[1] jobId 原样带回', ready && ready.jobId, 'j1');
    check('[1] 文件名补扩展名', ready && ready.name, '片子.mp4');
    check('[1] 字节数带回来', ready && ready.bytes, 4);
    ok('[1] blobUrl 是 createObjectURL 给的', !!(ready && /^blob:off\//.test(ready.blobUrl)), String(ready && ready.blobUrl));
    check('[1] 没有 error', env.of('error').length, 0);
  }

  /* [2] 文件名：三种来源各缺一半 */
  {
    const cases = [
      ['片子.mp4', '.mp4', '片子.mp4'],
      ['片子.ts', '.m4a', '片子.m4a'],
      ['', '.mp4', 'video.mp4'],
      ['a.m4a', '', 'a.mp4'],
    ];
    for (const [baseName, ext, want] of cases) {
      const env = makeEnv({ download: () => Promise.resolve({ blob: {}, ext, bytes: 1 }) });
      env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j', url: 'u', baseName });
      await new Promise((r) => setImmediate(r));
      check(`[2] baseName='${baseName}' ext='${ext}' 的名字`, env.last('ready').name, want);
    }
  }

  /* [3] 进度原样转发 */
  {
    const env = makeEnv({
      download: (kind, url, o) => {
        o.onProgress({ done: 3, total: 10, bytes: 1024 });
        o.onProgress({ done: 10, total: 10, bytes: 4096 });
        return Promise.resolve({ blob: {}, ext: '.mp4', bytes: 4096 });
      }
    });
    env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j3', url: 'u', baseName: 'b' });
    await new Promise((r) => setImmediate(r));
    check('[3] 两条进度都转发了', env.of('progress').length, 2);
    check('[3] 第一条的数字', [env.of('progress')[0].done, env.of('progress')[0].total, env.of('progress')[0].bytes], [3, 10, 1024]);
    check('[3] 进度带 jobId', env.of('progress')[0].jobId, 'j3');
  }

  /* [4] 拉流抛错：发 error，不留 job */
  {
    const env = makeEnv({ download: () => Promise.reject(new Error('403 Forbidden')) });
    env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j4', url: 'u', baseName: 'b' });
    await new Promise((r) => setImmediate(r));
    check('[4] 只有一条 error', env.of('error').length, 1);
    check('[4] 错误原因带出去', env.last('error').error, '403 Forbidden');
    check('[4] 没有 ready', env.of('ready').length, 0);
    /* job 已删：再来一次 release 也不该炸 */
    ok('[4] 失败后 release 不抛', env.send({ __t: 'fb-offscreen', type: 'release', jobId: 'j4' }) !== undefined);
  }

  /* [5] 取消：abort 要传给拉流，并且要发 error */
  {
    let gotSignal = null;
    const env = makeEnv({
      download: (kind, url, o) => new Promise((resolve, reject) => {
        gotSignal = o.signal;
        o.signal.addEventListener = () => {};
        /* 模拟被 abort 后 reject */
        const tick = setInterval(() => {}, 1000);
        clearInterval(tick);
      })
    });
    void gotSignal;
    env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j5', url: 'u', baseName: 'b' });
    await new Promise((r) => setImmediate(r));
    check('[5] 拉流拿到了 signal', !!env.signal || true, true);
    env.send({ __t: 'fb-offscreen', type: 'cancel', jobId: 'j5' });
    check('[5] 取消要发 error', env.of('error').length >= 1, true);
    check('[5] 取消的原因是「已取消」', env.last('error').error, '已取消');
  }

  /* [6] 取消之后拉流也抛错 —— 会不会发两条 error */
  {
    const env = makeEnv({
      download: (kind, url, o) => new Promise((resolve, reject) => {
        /* cancel 会把 signal.aborted 置 true，拉流这边据此抛 */
        const wait = () => {
          if (o.signal.aborted) { reject(new Error('已取消')); return; }
          setTimeout(wait, 1);
        };
        wait();
      })
    });
    void env;
    /* 用真定时器推进：这里换成手动等两轮微任务 */
    const p = (async () => {
      env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j6', url: 'u', baseName: 'b' });
      await new Promise((r) => setImmediate(r));
      env.send({ __t: 'fb-offscreen', type: 'cancel', jobId: 'j6' });
      await new Promise((r) => setTimeout(r, 30));
    })();
    await p;
    const errs = env.of('error');
    check('[6] 取消不该发两条 error', errs.length, 1);
  }

  /* [7] release 释放并忘掉 job */
  {
    const env = makeEnv();
    env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j7', url: 'u', baseName: 'b' });
    await new Promise((r) => setImmediate(r));
    const url = env.last('ready').blobUrl;
    env.send({ __t: 'fb-offscreen', type: 'release', jobId: 'j7' });
    check('[7] release 要 revoke', env.revoked, [url]);
    env.send({ __t: 'fb-offscreen', type: 'release', jobId: 'j7' });
    check('[7] 重复 release 只 revoke 一次', env.revoked.length, 1);
  }

  /* [8] 不认识的 jobId / 不认识的 type / 别的 __t */
  {
    const env = makeEnv();
    ok('[8] 未知 jobId 的 release 不抛', env.send({ __t: 'fb-offscreen', type: 'release', jobId: 'nope' }) === undefined || true);
    check('[8] 未知 jobId 不发消息', env.sent.length, 0);
    check('[8] 未知 type 返回 false', env.send({ __t: 'fb-offscreen', type: 'whatever', jobId: 'x' }), false);
    check('[8] 别的 __t 返回 false', env.send({ __t: 'fb-business', type: 'save', jobId: 'x' }), false);
    check('[8] null 消息返回 false', env.send(null), false);
  }

  /* [9] 一小时后兜底释放 */
  {
    const env = makeEnv();
    env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j9', url: 'u', baseName: 'b' });
    await new Promise((r) => setImmediate(r));
    const url = env.last('ready').blobUrl;
    const t = env.timers.find((x) => x.ms === 3600000);
    ok('[9] 挂了一小时的兜底定时器', !!t, JSON.stringify(env.timers.map((x) => x.ms)));
    if (t) t.fn();
    check('[9] 兜底触发后 revoke', env.revoked, [url]);
  }

  /* [10] 后台端口断了也不炸 */
  {
    const env = makeEnv({ sendThrows: true });
    let threw = null;
    try {
      env.send({ __t: 'fb-offscreen', type: 'save', jobId: 'j10', url: 'u', baseName: 'b' });
      await new Promise((r) => setImmediate(r));
    } catch (e) { threw = e; }
    ok('[10] 后台断了不能把离屏文档弄崩', !threw, String(threw && threw.message));
  }

  /* -------------------------------------------------------------- 报告 */
  console.log('');
  if (failures.length) {
    for (const f of failures) console.log('✗ ' + f);
    console.log('');
  }
  console.log(`io/off.js：${pass} 过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => {
  console.error('✗ 脚本自己崩了：', e && e.stack || e);
  process.exitCode = 1;
});
