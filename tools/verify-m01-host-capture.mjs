/* 2.5.159 · 权限申请、停止轮询、采集页面素材 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function ok(name, cond) { if (cond) { pass++; return; } fails.push(name); }
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：「' + hay + '」里没有「' + needle + '」');
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不出来：' + sig);
  let depth = 0, j = SRC.indexOf('{', i), k = j;
  while (k < SRC.length) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}') { depth--; if (depth === 0) break; }
    k++;
  }
  return SRC.slice(i, k + 1);
}

/* ========== 一、ensureHostPermission ========== */
const PERM = sliceBalanced('function ensureHostPermission(');

function bootPerm(chrome) {
  const got = [];
  const mod = new Function('chrome', PERM + '\n; return ensureHostPermission;')(chrome);
  return {
    mod,
    ask(origins) {
      let n = 0;
      mod(origins, (v) => { n++; got.push(v); });
      return { last: got[got.length - 1], n, all: got };
    },
  };
}

function testPerm() {
  eq('[1] 没有 chrome 直接放行', bootPerm(undefined).ask(['x']).last, true);
  eq('[1] 没有 permissions 也放行', bootPerm({}).ask(['x']).last, true);
  eq('[1] 没有 request 也放行', bootPerm({ permissions: {} }).ask(['x']).last, true);

  const yes = bootPerm({ permissions: { request: (_o, cb) => cb(true) } }).ask(['x']);
  eq('[1] 用户同意', yes.last, true);
  eq('[1] 只回调一次', yes.n, 1);

  eq('[1] 用户拒绝', bootPerm({ permissions: { request: (_o, cb) => cb(false) } }).ask(['x']).last, false);

  const twice = bootPerm({ permissions: { request: (_o, cb) => { cb(true); cb(false); } }, runtime: {} }).ask(['x']);
  eq('[1] 回调两次也只算第一次', twice.last, true);
  eq('[1] 回调次数', twice.n, 1);

  eq('[1] lastError 有值算失败',
    bootPerm({ permissions: { request: (_o, cb) => cb(true) }, runtime: { lastError: { message: 'x' } } }).ask(['x']).last, false);

  eq('[1] 「已经授权」的异常按成功',
    bootPerm({ permissions: { request: () => { throw new Error('This is already granted'); } } }).ask(['x']).last, true);
  eq('[1] 「no need」的异常按成功',
    bootPerm({ permissions: { request: () => { throw new Error('no need to request'); } } }).ask(['x']).last, true);
  eq('[1] 别的异常按失败',
    bootPerm({ permissions: { request: () => { throw new Error('用户手动取消'); } } }).ask(['x']).last, false);

  let reqArg = null;
  bootPerm({ permissions: { request: (o, cb) => { reqArg = o; cb(true); } } }).ask(['https://a.com/*', 'https://b.com/*']);
  eq('[1] origins 原样传下去', reqArg, { origins: ['https://a.com/*', 'https://b.com/*'] });
}

/* ========== 二、stopPoll ========== */
const STOP = sliceBalanced('function stopPoll(');

function bootStop(timer) {
  const cleared = [];
  const src = 'var pollTimer = __timer;\n' + STOP + '\n; return { stopPoll, get: function () { return pollTimer; } };';
  const mod = new Function('__timer', 'clearInterval', src)(timer, (t) => { cleared.push(t); });
  return { mod, cleared };
}

function testStop() {
  const a = bootStop(7);
  a.mod.stopPoll();
  eq('[2] 有定时器就清掉', a.cleared, [7]);
  eq('[2] 清完置空', a.mod.get(), null);

  const b = bootStop(null);
  let threw = null;
  try { b.mod.stopPoll(); } catch (e) { threw = e; }
  eq('[2] 没有定时器也不抛', threw && threw.message, null);
  eq('[2] 没有就不清', b.cleared, []);
}

/* ========== 三、useCapturedFolder ========== */
const USE = sliceBalanced('function useCapturedFolder(');

function bootUse(o) {
  const opts = o || {};
  const calls = { hint: [], snapshot: [], toast: [], find: [], sent: [], disabled: [] };
  const els = {
    mediaCaptureFolder: { value: opts.folder === undefined ? '123' : opts.folder },
    mediaCapture: {
      disabled: opts.disabled === undefined ? false : opts.disabled,
    },
    mediaCaptureHint: { textContent: '' },
  };
  const pulledMedia = { images: [], videos: [] };
  const env = {
    findOpsTab: (f, b) => {
      calls.find.push([f, b]);
      if (opts.gates && opts.gates.length) return opts.gates.shift();
      return opts.tab === undefined ? Promise.resolve({ id: 5 }) : opts.tab;
    },
    chrome: {
      tabs: {
        sendMessage: (id, msg, cb) => {
          calls.sent.push([id, msg]);
          if (opts.reply) opts.reply(msg, cb);
          else cb({ images: [{ hash: 'h1' }], videos: [{ video_id: 'v1' }], folderId: 'f_123', bizId: 'b_9' });
        },
      },
      runtime: opts.lastError ? { lastError: { message: opts.lastError } } : {},
    },
    unwrapOps: (r) => (opts.unwrap ? opts.unwrap(r) : r),
    normalizeMediaSnapshot: (s) => (opts.normalize ? opts.normalize(s) : {
      images: s.images.slice(), videos: s.videos.slice(), files: [], unknown: [], source: s.source || null,
    }),
    setMediaSnapshot: (s) => {
      calls.snapshot.push(s);
      if (s.images) pulledMedia.images = s.images;
      if (s.videos) pulledMedia.videos = s.videos;
    },
    parseFolderId: (v) => (opts.parseFolder ? opts.parseFolder(v) : (String(v || '').replace(/\D/g, '') || String(v || ''))),
    toast: (m, t) => { calls.toast.push([m, t]); },
  };
  /* 捕获 els 的写入（getter/setter 改成记账） */
  const elProxy = {
    mediaCaptureFolder: els.mediaCaptureFolder,
    mediaCapture: {
      get disabled() { return els.mediaCapture.disabled; },
      set disabled(v) { calls.disabled.push(v); els.mediaCapture.disabled = v; },
    },
    mediaCaptureHint: {
      get textContent() { return els.mediaCaptureHint.textContent; },
      set textContent(v) { calls.hint.push(v); els.mediaCaptureHint.textContent = v; },
    },
  };
  const src = 'var mediaGeneration = 0;\nvar mediaSource = null;\nvar pulledMedia = __pulled;\n'
    + USE
    + '\n; return { useCapturedFolder, getGen: function () { return mediaGeneration; } };';
  const mod = new Function(
    '__pulled', 'els', 'findOpsTab', 'chrome', 'unwrapOps', 'normalizeMediaSnapshot',
    'setMediaSnapshot', 'parseFolderId', 'toast',
    src,
  )(
    pulledMedia, elProxy, env.findOpsTab, env.chrome, env.unwrapOps, env.normalizeMediaSnapshot,
    env.setMediaSnapshot, env.parseFolderId, env.toast,
  );
  return { mod, calls, pulledMedia };
}

async function drive(p, n) {
  const times = n || 40;
  for (let i = 0; i < times; i++) {
    try { await p; } catch (e) { /* 让 catch 分支跑起来 */ }
    await Promise.resolve();
  }
  try { await p; } catch (e) { /* 同上 */ }
}

async function testUse() {
  {
    const b = bootUse({});
    const p = b.mod.useCapturedFolder();
    eq('[3] 生成号加一', b.mod.getGen(), 1);
    eq('[3] 一开始就禁用按钮', b.calls.disabled[0], true);
    eq('[3] 先给提示', b.calls.hint[0], '正在读页面抓到的素材…');
    eq('[3] 找的是这个文件夹', b.calls.find[0], ['123', true]);
    await drive(p);
    eq('[3] 发的是 capturedOnly', b.calls.sent[0], [5, { __m: 'm06', type: 'folderAssets', capturedOnly: true, folderId: '123' }]);
    eq('[3] 写进素材池', b.calls.snapshot.length, 1);
    eq('[3] 素材池的图', b.calls.snapshot[0].images, ['h1']);
    has('[3] 提示写文件夹与条数', b.calls.hint[b.calls.hint.length - 1], '文件夹 f_123 已采集 1 图 / 1 视频');
    eq('[3] 弹一句', b.calls.toast[0], ['抓到 2 个素材', 'ok']);
    eq('[3] 完事恢复按钮', b.calls.disabled[b.calls.disabled.length - 1], false);
  }
  {
    const b = bootUse({ tab: Promise.resolve(null) });
    await drive(b.mod.useCapturedFolder());
    has('[3] 找不到页面要说清', b.calls.hint[b.calls.hint.length - 1], '先打开 business.facebook.com 里那个素材文件夹');
    eq('[3] 找不到页面不写池', b.calls.snapshot.length, 0);
    eq('[3] 找不到页面也要恢复按钮', b.calls.disabled[b.calls.disabled.length - 1], false);
  }
  {
    const b = bootUse({ lastError: '收不到消息' });
    await drive(b.mod.useCapturedFolder());
    has('[3] 通信失败要写原因', b.calls.hint[b.calls.hint.length - 1], '没抓到：收不到消息');
    eq('[3] 通信失败恢复按钮', b.calls.disabled[b.calls.disabled.length - 1], false);
  }
  {
    const b = bootUse({ reply: (_m, cb) => cb(null) });
    await drive(b.mod.useCapturedFolder());
    has('[3] 没回数据要说清', b.calls.hint[b.calls.hint.length - 1], '页面没回数据');
  }
  {
    const b = bootUse({ reply: (_m, cb) => cb({ images: [], videos: [], error: '页面里没抓到素材' }) });
    await drive(b.mod.useCapturedFolder());
    has('[3] 空素材用后台给的原因', b.calls.hint[b.calls.hint.length - 1], '页面里没抓到素材');
  }
  {
    const b = bootUse({ reply: (_m, cb) => cb({ images: [], videos: [] }) });
    await drive(b.mod.useCapturedFolder());
    has('[3] 空素材没原因时给引导', b.calls.hint[b.calls.hint.length - 1], '重新进入目标文件夹，滚动加载后再采集');
  }
  {
    const b = bootUse({ normalize: () => ({ images: [], videos: [], files: [], unknown: [], source: null }) });
    await drive(b.mod.useCapturedFolder());
    has('[3] 归一后为空要说清', b.calls.hint[b.calls.hint.length - 1], '原素材池已保留');
    eq('[3] 归一后为空不写池', b.calls.snapshot.length, 0);
  }
  {
    /* 第一次采集卡在「找页面」，第二次先跑完 —— 第一次回来时必须什么都不写 */
    let release = null;
    const gate = new Promise((r) => { release = r; });
    const b = bootUse({ gates: [gate] });
    const p1 = b.mod.useCapturedFolder();
    const p2 = b.mod.useCapturedFolder();
    await drive(p2);
    const after2 = b.calls.snapshot.length;
    release({ id: 5 });
    await drive(p1);
    eq('[3] 被顶掉那次不写池', after2, 1);
    eq('[3] 放行后仍然是 1 次', b.calls.snapshot.length, 1);
    eq('[3] 生成号走到 2', b.mod.getGen(), 2);
  }
}

/* ========== 四、源码守护 ========== */
function testGuards() {
  ok('[4] 权限：catch 里按 already/granted 判成功', /already\|granted\|no need/.test(PERM) || PERM.indexOf('already|granted|no need') >= 0);
  ok('[4] 权限：done 只放行一次', PERM.indexOf('function finish(ok) { if (done) return; done = true; cb(ok); }') >= 0);
  ok('[4] 权限：try 包住 request', PERM.indexOf('try {') >= 0 && PERM.indexOf('} catch (e) {') >= 0);
  ok('[4] 停止：清完置 null', STOP.indexOf('pollTimer = null;') >= 0);
  ok('[4] 采集：生成号先加', USE.indexOf('var generation = ++mediaGeneration;') >= 0);
  ok('[4] 采集：一进来就禁用按钮', USE.indexOf('els.mediaCapture.disabled = true') >= 0);
  ok('[4] 采集：成败都恢复按钮', USE.indexOf('els.mediaCapture.disabled = false') >= 0
    && USE.lastIndexOf('.then(function () {') > USE.lastIndexOf('.catch('));
  ok('[4] 采集：先校验生成号再写', USE.indexOf('if (generation !== mediaGeneration) return;') >= 0);
  ok('[4] 采集：两处都校验生成号', USE.split('if (generation !== mediaGeneration) return;').length - 1 === 2);
  ok('[4] 采集：capturedOnly 一定是 true', USE.indexOf('capturedOnly: true') >= 0);
  ok('[4] 采集：图片取 hash 或 image_hash', USE.indexOf('it.hash || it.image_hash') >= 0);
  ok('[4] 采集：视频取 video_id / videoId / id', USE.indexOf('it.video_id || it.videoId || it.id') >= 0);
  ok('[4] 采集：空池要保底提示', USE.indexOf('原素材池已保留') >= 0);
}

testPerm();
testStop();
testGuards();
testUse().then(() => {
  reported = true;
  if (!fails.length) {
    console.log('✓ 权限与采集全部通过（' + pass + ' 项）');
    return;
  }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 权限与采集：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 测试崩了：' + (e && e.message));
  process.exitCode = 1;
});
