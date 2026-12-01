/* 2.5.166 pullMediaFolder：从业务后台抓素材（87 行）。
   一次调用里有：前置校验、生成号、按钮锁定、800ms 轮询、主请求、过滤、归一、收尾。 */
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

function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 240)) + ' 里没有 ' + JSON.stringify(needle));
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('切不到：' + sig);
  let depth = 0, started = false;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const FN = sliceBalanced('  function pullMediaFolder() {');
const FN_PARSE = sliceBalanced('  function parseFolderId(s) {');

function mkEl(tag, val) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    _text: '', _title: '',
    value: val === undefined ? '' : val,
    disabled: false,
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); },
    get title() { return this._title; },
    set title(v) { this._title = String(v); },
  };
  return el;
}

function mkClock() {
  const q = [];
  let now = 0, seq = 0;
  const clock = {
    now: () => now,
    setInterval(fn, ms) { const id = ++seq; q.push({ id, at: now + (ms || 0), every: ms || 0, seq: id, fn }); return id; },
    clearInterval(id) { const i = q.findIndex((x) => x.id === id); if (i >= 0) q.splice(i, 1); },
    pending: () => q.length,
    tick(ms) {
      now += (ms || 0);
      for (;;) {
        q.sort((a, b) => a.at - b.at || a.seq - b.seq);
        if (!q.length || q[0].at > now) break;
        const job = q.shift();
        job.fn();
        if (job.every) { job.at = now + job.every; job.seq = ++seq; q.push(job); }
      }
    },
  };
  return clock;
}

async function drain(n) {
  for (let i = 0; i < (n || 400); i++) await Promise.resolve();
}

function boot(o) {
  o = o || {};
  const calls = {
    toast: [], setSnap: [], norm: [], findTab: 0, send: [], unwrap: 0,
  };
  const clock = mkClock();
  const els = {
    mediaFolder: o.noFolder ? null : mkEl('input', o.folder === undefined ? 'f_456789' : o.folder),
    mediaBiz: o.noBiz ? null : mkEl('input', o.biz === undefined ? '900100' : o.biz),
    mediaPull: o.noPull ? null : mkEl('button'),
    mediaPullHint: o.noHint ? null : mkEl('div'),
    mediaFilter: o.noFilter ? null : mkEl('input', o.filter === undefined ? '' : o.filter),
  };
  let mediaGeneration = o.gen === undefined ? 0 : o.gen;
  const win = {};

  const parseFolderId = (v) => {
    const s = String(v || '').trim();
    if (!s) return '';
    const m = /(\d{6,})/.exec(s);
    return m ? m[1] : '';
  };

  const chrome = {
    tabs: {
      sendMessage: (tabId, msg, cb) => {
        calls.send.push({ tabId, msg });
        if (msg.type === 'folderStatus') {
          const st = o.status ? o.status(calls.send.filter((x) => x.msg.type === 'folderStatus').length) : null;
          if (st === 'lastError') { chrome.runtime.lastError = { message: '接收端不存在' }; cb(undefined); chrome.runtime.lastError = null; return; }
          cb(st);
          return;
        }
        /* folderAssets */
        if (o.assetLastError) { chrome.runtime.lastError = { message: '端口关了' }; cb(undefined); chrome.runtime.lastError = null; return; }
        cb(o.assetReply === undefined ? { images: [], videos: [] } : o.assetReply);
      },
    },
    runtime: { lastError: null },
  };

  const env = {
    toast: (m, t, ms) => calls.toast.push([m, t, ms]),
    findOpsTab: () => { calls.findTab++; return Promise.resolve(o.tab === undefined ? { id: 77 } : o.tab); },
    unwrapOps: (r) => { calls.unwrap++; return o.unwrapped === undefined ? r : o.unwrapped; },
    normalizeMediaSnapshot: (x) => {
      calls.norm.push(x);
      if (o.normalize) return o.normalize(x);
      return {
        images: Array.from(new Set((x.images || []).filter(Boolean))),
        videos: Array.from(new Set((x.videos || []).filter(Boolean))),
        source: x.source,
      };
    },
    setMediaSnapshot: (s) => { calls.setSnap.push(s); },
    parseFolderId,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    window: win,
  };

  const body = 'var mediaGeneration = __gen.g;\n'
    + 'var parseFolderId = __env.parseFolderId, findOpsTab = __env.findOpsTab, unwrapOps = __env.unwrapOps;\n'
    + 'var normalizeMediaSnapshot = __env.normalizeMediaSnapshot, setMediaSnapshot = __env.setMediaSnapshot;\n'
    + 'var toast = __env.toast, setInterval = __env.setInterval, clearInterval = __env.clearInterval;\n'
    + 'var window = __env.window, chrome = __chrome, els = __els;\n'
    + FN + '\nreturn { run: pullMediaFolder, getGen: function () { return mediaGeneration; }, setGen: function (v) { mediaGeneration = v; } };';
  const mod = new Function('__gen', '__env', '__chrome', '__els', body)(
    { g: mediaGeneration }, env, chrome, els
  );
  return { mod, els, calls, clock, win, chrome };
}

(async () => {
  /* ========== [1] 没填文件夹 ========== */
  {
    const b = boot({ folder: '' });
    b.mod.run();
    eq('[1] 提示先填编号', b.calls.toast, [['先填文件夹编号或链接', 'warn', undefined]]);
    eq('[1] 不发请求', b.calls.send.length, 0);
    eq('[1] 不找标签页', b.calls.findTab, 0);
    eq('[1] 不锁按钮', b.els.mediaPull.disabled, false);
    eq('[1] 生成号不动', b.mod.getGen(), 0);
  }
  {
    const b = boot({ folder: 'abc' });
    b.mod.run();
    eq('[1] 认不出数字也拦', b.calls.send.length, 0);
  }

  /* ========== [2] 正常流转 ========== */
  {
    const b = boot({
      folder: 'https://business.facebook.com/xxx?folder_id=f_456789',
      biz: 'https://x/biz?id=900100',
      filter: '',
      assetReply: {
        images: [{ name: 'a.jpg', hash: 'H1' }, { name: 'b.jpg', image_hash: 'H2' }],
        videos: [{ title: 'v1.mp4', video_id: 'V1' }, { name: 'v2.mp4', id: 'V2' }],
        bizId: '9001', folder: { name: '春季素材' }, note: '走 BM 全量', attempts: [{ ok: true, label: 'images', n: 2 }],
      },
    });
    b.mod.run();
    eq('[2] 生成号加一', b.mod.getGen(), 1);
    eq('[2] 按钮锁住', b.els.mediaPull.disabled, true);
    eq('[2] 提示正在读', b.els.mediaPullHint.textContent, '正在读取文件夹 456789 …');
    await drain(600);
    eq('[2] 找了标签页', b.calls.findTab, 1);
    const send = b.calls.send.map((x) => x.msg.type);
    eq('[2] 先问一次状态再拉素材', send.slice(0, 2), ['folderStatus', 'folderAssets']);
    const as = b.calls.send.filter((x) => x.msg.type === 'folderAssets')[0];
    eq('[2] 带的参数', [as.msg.folderId, as.msg.bizId, as.msg.__m], ['456789', '900100', 'm06']);
    eq('[2] 拉了两次图两个视频', [b.calls.setSnap[0].images.length, b.calls.setSnap[0].videos.length], [2, 2]);
    eq('[2] 图片取 hash 或 image_hash', b.calls.setSnap[0].images, ['H1', 'H2']);
    eq('[2] 视频取 video_id 或 id', b.calls.setSnap[0].videos, ['V1', 'V2']);
    eq('[2] 记来源（不是从页面抓的就不写 folderId）', b.calls.setSnap[0].source, { folderId: '', bizId: '9001' });
    has('[2] 提示带文件夹名与数量', b.els.mediaPullHint.textContent, '文件夹 456789（春季素材）：2 张图 / 2 个视频');
    has('[2] 提示说进了池', b.els.mediaPullHint.textContent, '已放进素材池');
    has('[2] 提示带 BM', b.els.mediaPullHint.textContent, 'BM 9001');
    has('[2] 提示带备注', b.els.mediaPullHint.textContent, '走 BM 全量');
    eq('[2] title 是尝试明细', b.els.mediaPullHint.title, '[{"ok":true,"label":"images","n":2}]');
    eq('[2] toast 报数量', b.calls.toast[b.calls.toast.length - 1].slice(0, 2), ['拉到 4 个素材', 'ok']);
    eq('[2] 收尾放开按钮', b.els.mediaPull.disabled, false);
    eq('[2] 收尾停轮询', b.clock.pending(), 0);
    eq('[2] 留了一份原始回包', b.win.__lastMediaPull.bizId, '9001');
  }

  /* ========== [3] 找不到标签页 ========== */
  {
    const b = boot({ tab: null });
    b.mod.run();
    await drain(600);
    has('[3] 说清要先去开页面', b.els.mediaPullHint.textContent, '没找到 Ads Manager 标签页');
    has('[3] 带上文件夹号', b.els.mediaPullHint.textContent, '文件夹 456789');
    eq('[3] 放开按钮', b.els.mediaPull.disabled, false);
    eq('[3] 没轮询残留', b.clock.pending(), 0);
    eq('[3] 没写池', b.calls.setSnap.length, 0);
  }

  /* ========== [4] 主请求 lastError ========== */
  {
    const b = boot({ assetLastError: true });
    b.mod.run();
    await drain(600);
    has('[4] 说出通信错误', b.els.mediaPullHint.textContent, '端口关了');
    eq('[4] 放开按钮', b.els.mediaPull.disabled, false);
  }

  /* ========== [5] 页面没回数据 ========== */
  {
    const b = boot({ assetReply: null });
    b.mod.run();
    await drain(600);
    has('[5] 说清可能令牌没就绪', b.els.mediaPullHint.textContent, '页面没回数据');
    has('[5] 给出改法', b.els.mediaPullHint.textContent, '刷新一次 Ads Manager 再试');
  }

  /* ========== [6] 轮询进度 ========== */
  {
    const b = boot({
      status: () => ({ ok: true, result: { running: true, stage: '翻页', page: 3, got: 120, images: 100, videos: 20, elapsed: 7 } }),
      assetReply: { images: [{ hash: 'H1' }], videos: [] },
    });
    b.mod.run();
    await drain(1);
    eq('[6] 一开始就问一次', b.calls.send.filter((x) => x.msg.type === 'folderStatus').length, 1);
    eq('[6] 进度行拼全', b.els.mediaPullHint.textContent, '读取中 · 翻页 · 第 3 页 · 已 120 条（图 100 / 视频 20） · 7s');
    const before = b.calls.send.filter((x) => x.msg.type === 'folderStatus').length;
    b.clock.tick(800);
    await drain(200);
    eq('[6] 800ms 后再问一次', b.calls.send.filter((x) => x.msg.type === 'folderStatus').length, before + 1);
    await drain(400);
    eq('[6] 收尾停轮询', b.clock.pending(), 0);
  }
  {
    const b = boot({
      status: () => ({ running: false, stage: '完成' }),
      assetReply: { images: [{ hash: 'H1' }], videos: [] },
    });
    b.mod.run();
    await drain(1);
    eq('[6] 不在跑就不写进度', b.els.mediaPullHint.textContent, '正在读取文件夹 456789 …');
  }
  {
    const b = boot({ status: () => 'lastError', assetReply: { images: [{ hash: 'H1' }], videos: [] } });
    b.mod.run();
    let threw = null;
    try { await drain(400); } catch (e) { threw = e; }
    eq('[6] lastError 时轮询静默', threw && threw.message, null);
    eq('[6] 照样写池', b.calls.setSnap.length, 1);
  }

  /* ========== [7] 过滤词 ========== */
  {
    const b = boot({
      filter: '春, 夏　秋',
      assetReply: {
        images: [{ name: '春季banner.jpg', hash: 'H1' }, { name: '冬季.jpg', hash: 'H2' }],
        videos: [{ title: '夏季视频.mp4', video_id: 'V1' }, { title: '冬季视频.mp4', video_id: 'V2' }],
      },
    });
    b.mod.run();
    await drain(600);
    eq('[7] 只留命中的图', b.calls.setSnap[0].images, ['H1']);
    eq('[7] 只留命中的视频', b.calls.setSnap[0].videos, ['V1']);
    has('[7] 提示说筛过', b.els.mediaPullHint.textContent, '按「春、夏、秋」筛过，原始 2 图 / 2 视频');
  }
  {
    const b = boot({
      filter: '  ，  ',
      assetReply: { images: [{ name: '任意.jpg', hash: 'H1' }], videos: [] },
    });
    b.mod.run();
    await drain(600);
    eq('[7] 全是分隔符等于不过滤', b.calls.setSnap[0].images, ['H1']);
  }
  {
    const b = boot({
      filter: 'BANNER',
      assetReply: { images: [{ name: 'Spring-Banner.jpg', hash: 'H1' }], videos: [] },
    });
    b.mod.run();
    await drain(600);
    eq('[7] 大小写不敏感', b.calls.setSnap[0].images, ['H1']);
  }

  /* ========== [8] 一条素材都没有 ========== */
  {
    const b = boot({
      assetReply: {
        images: [], videos: [],
        attempts: [{ ok: true, label: 'images', n: 0 }, { ok: false, label: 'videos', code: 100, err: '参数不对，这个字段读不了' }],
      },
    });
    b.mod.run();
    await drain(600);
    has('[8] 说清没读到', b.els.mediaPullHint.textContent, '这个文件夹没读到素材');
    has('[8] 列出每次尝试', b.els.mediaPullHint.textContent, '✓images(0)');
    has('[8] 失败的带错误码', b.els.mediaPullHint.textContent, '✗videos#100');
    has('[8] 失败的带原因', b.els.mediaPullHint.textContent, '参数不对');
    eq('[8] 不写池', b.calls.setSnap.length, 0);
  }
  {
    const b = boot({ assetReply: { images: [], videos: [], error: '权限不足' } });
    b.mod.run();
    await drain(600);
    has('[8] 用回包里的错误', b.els.mediaPullHint.textContent, '权限不足');
  }

  /* ========== [9] 归一后为空 ========== */
  {
    const b = boot({
      assetReply: { images: [{ name: 'a.jpg' }], videos: [] },
      normalize: () => ({ images: [], videos: [], source: {} }),
    });
    b.mod.run();
    await drain(600);
    has('[9] 说清没有可用 ID', b.els.mediaPullHint.textContent, '没有可用图片Hash或视频ID');
    has('[9] 说清池没动', b.els.mediaPullHint.textContent, '原素材池已保留');
    eq('[9] 不写池', b.calls.setSnap.length, 0);
  }
  {
    const b = boot({
      assetReply: { images: [{ name: '只有名字.jpg' }], videos: [] },
    });
    b.mod.run();
    await drain(600);
    has('[9] 没有 hash 也拦', b.els.mediaPullHint.textContent, '原素材池已保留');
  }

  /* ========== [10] 被新的请求顶掉 ========== */
  {
    const b = boot({
      assetReply: { images: [{ hash: 'H1' }], videos: [] },
      filter: '',
    });
    b.mod.run();
    await drain(1);
    b.mod.setGen(99);
    await drain(400);
    eq('[10] 被顶掉不写池', b.calls.setSnap.length, 0);
    eq('[10] 被顶掉不提示成功', b.calls.toast.length, 0);
    eq('[10] 但按钮要放开', b.els.mediaPull.disabled, false);
    eq('[10] 轮询也要停', b.clock.pending(), 0);
  }

  /* ========== [11] 元素缺席 ========== */
  {
    const b = boot({ noHint: true, noPull: true, noFilter: true, assetReply: { images: [{ hash: 'H1' }], videos: [] } });
    let threw = null;
    try { b.mod.run(); await drain(600); } catch (e) { threw = e; }
    eq('[11] 没有提示框也不抛', threw && threw.message, null);
    eq('[11] 照样写池', b.calls.setSnap.length, 1);
  }
  {
    const b = boot({ noFolder: true });
    b.mod.run();
    eq('[11] 没有输入框按空处理', b.calls.toast.length, 1);
    eq('[11] 不发请求', b.calls.send.length, 0);
  }

  /* ========== [12] 源码守护 ========== */
  const guards = [
    ['[12] 先校验文件夹号', () => FN.indexOf("if (!fid) { toast('先填文件夹编号或链接', 'warn'); return; }") >= 0],
    ['[12] 生成号在拿 id 之后', () => FN.indexOf('++mediaGeneration') > FN.indexOf('if (!fid)')],
    ['[12] 先锁按钮再发请求', () => FN.indexOf('els.mediaPull.disabled = true') < FN.indexOf('findOpsTab()')],
    ['[12] 轮询间隔 800ms', () => FN.indexOf('}, 800);') >= 0],
    ['[12] 先问一次状态', () => FN.indexOf('pollOnce(tab.id);') >= 0],
    ['[12] 轮询里看 lastError', () => FN.indexOf('var err = chrome.runtime.lastError;') >= 0],
    ['[12] 不在跑就不写进度', () => FN.indexOf('if (!s || !s.running) return;') >= 0],
    ['[12] 收尾一定停轮询', () => FN.indexOf('stopPoll();') > FN.indexOf('.catch(function (e)')],
    ['[12] 收尾一定放开按钮', () => FN.lastIndexOf('els.mediaPull.disabled = false') > FN.indexOf('.catch(function (e)')],
    ['[12] 被顶掉就不写界面', () => FN.indexOf('if (generation !== mediaGeneration) return;') >= 0 && FN.split('if (generation !== mediaGeneration) return;').length - 1 === 2],
    ['[12] 过滤词按中英逗号与空白拆', () => FN.indexOf('/[,，\\s]+/') >= 0],
    ['[12] 原始回包留一份', () => FN.indexOf('window.__lastMediaPull = r;') >= 0],
  ];
  for (const [name, probe] of guards) ok(name, probe());

  reported = true;
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('✗ 抓素材文件夹：' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
    process.exit(1);
  }
  console.log('✓ 抓素材文件夹全部通过（' + pass + ' 项）');
})();
