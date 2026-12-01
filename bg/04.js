/* m04 · 通用视频下载：右键菜单 / 按需注入扫描 / HLS·DASH 合并队列
   由原独立扩展的后台合并而来，整体包在 IIFE 里：
   - 不与其它模块的顶层 const/let/function 撞名（原来 03/04/05 各有一个 load()）
   - 消息统一走 FB.reg(模块号, handler)，由 /bg/core.js 按 msg.__m 路由
   - 存储键统一带模块前缀 mNN.，与页面侧一致 */
(function () {
'use strict';

// 通用视频下载器 v2 · 后台
// 职责：右键菜单、按需注入扫描、下载队列（直链 / HLS / DASH 合并）、进度与历史。
importScripts('/shared/js/format.js', '/lib/stream.js');

const MAX_HISTORY = 120;
const TERMINAL = ['done', 'failed', 'canceled'];
const state = {
  jobs: [],          // 进行中 + 本次会话
  history: [],       // 持久化历史
  settings: { template: '{title}-{quality}-{date}', subfolder: false, concurrency: 1 }
};
let seq = 0;
let loaded = false;
let loading = null;
/* jobs 持久化节流句柄 */
let persistTimer = 0;

/* ---------------- 存储 ---------------- */
async function load() {
  if (loaded) return;
  if (loading) return loading;
  loading = (async () => {
  const r = await chrome.storage.local.get(['m04.history', 'm04.settings']);
  state.history = r['m04.history'] || [];
  state.settings = Object.assign({}, state.settings, r['m04.settings'] || {});

  /* SW 被回收后恢复未完成任务。
     注意：不能简单把 running/saving 一律退回 pending —— 那会把同一个文件重新下载一遍。
     有 downloadId 的先问 chrome.downloads 真实状态：
       complete → 直接标 done；in_progress → 接着跟踪；其余才算失败。 */
  const revive = [];
  try {
    const s = await chrome.storage.session.get(['m04.jobs']);
    if (s && Array.isArray(s['m04.jobs']) && s['m04.jobs'].length) {
      const restored = [];
      for (const j of s['m04.jobs']) {
        if (['probing', 'streaming', 'saving'].indexOf(j.state) < 0) {
          restored.push(j);
          continue;
        }
        let handled = false;
        if (j.downloadId != null) {
          try {
            const info = (await chrome.downloads.search({ id: j.downloadId }))[0];
            if (info && info.state === 'complete') {
              j.state = 'done';
              j.progress = 100;
              j.finishedAt = j.finishedAt || Date.now();
              pushHistory(j);
              handled = true;
            } else if (info && info.state === 'in_progress') {
              j.state = 'saving';
              revive.push(j);
              handled = true;
            }
          } catch (e) { /* 查不到就当失败处理 */ }
        }
        if (!handled) {
          j.state = 'failed';
          j.error = '浏览器重启，任务已中断（没有自动重下，避免重复文件）';
          j.finishedAt = Date.now();
          pushHistory(j);
        }
        restored.push(j);
      }
      state.jobs = restored;
      seq = state.jobs.reduce((m, j) => Math.max(m, j.seq || 0), seq);
    }
  } catch (e) { /* storage.session 不可用时忽略 */ }

  loaded = true;

  /* 还没下载完的，恢复事件跟踪（不重新下载） */
  revive.forEach((j) => { trackDownload(j).catch(() => {}); });
  pump();
  })();
  return loading;
}

/** 把未完成任务写进 session，SW 重启后队列不丢（600ms 节流） */
function persistJobs() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = 0;
    const live = state.jobs.filter((j) => TERMINAL.indexOf(j.state) < 0);
    try { chrome.storage.session.set({ 'm04.jobs': live }); } catch (e) { /* ignore */ }
  }, 600);
}
function persistHistory() {
  chrome.storage.local.set({ 'm04.history': state.history.slice(0, MAX_HISTORY) });
}
function saveSettings() {
  chrome.storage.local.set({ 'm04.settings': state.settings });
}

/* ---------------- 命名 ---------------- */
function stamp() {
  return self.FBKit.fmt.date();
}
function sanitize(s, n) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n || 70) || 'video';
}
function buildName(job) {
  const tpl = state.settings.template || '{title}-{quality}-{date}';
  const title = sanitize(job.title || job.pageTitle || 'video', 50);
  const quality = job.kind === 'stream' ? '视频' : (job.res || '视频');
  /* 一次性替换：串行 replace 会让标题里本来就带的花括号被二次替换 */
  const v = {
    title: title,
    /* 03 那边的模板用 {page} 表示标题，这里同一个意思叫 {title}；两个入口吃同一份设置，都认 */
    page: title,
    quality: sanitize(quality, 14),
    date: stamp(),
    host: sanitize(job.host || '', 24),
    index: String(job.seq || 1),
  };
  let name = tpl.replace(/\{(title|page|quality|date|host|index)\}/g, (m, k) => v[k]);
  name = sanitize(name, 88).replace(/\.(mp4|m4a|ts)$/i, '');
  /* 剥掉扩展名之后可能什么都不剩（标题直接叫「.mp4」），不加这句会落成一个隐藏文件 */
  if (!name || /^[.\s]+$/.test(name)) name = 'video';
  const dir = state.settings.subfolder ? sanitize(job.host || 'videos', 30) + '/' : '';
  return dir + name + (job.audioOnly ? '.m4a' : '.mp4');
}

/* ---------------- 队列 ---------------- */
function newJob(item, tabInfo) {
  seq++;
  return {
    id: 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    seq: seq,
    url: item.url,
    kind: item.kind || 'file',
    title: item.title || '',
    res: item.res || '',
    host: item.host || '',
    pageTitle: tabInfo && tabInfo.title || '',
    pageUrl: tabInfo && tabInfo.url || '',
    state: 'pending',      // pending | probing | streaming | saving | done | failed | canceled
    progress: 0,
    done: 0,
    total: 0,
    bytes: 0,
    error: '',
    name: '',
    createdAt: Date.now(),
    finishedAt: 0,
    downloadId: null
  };
}

function pub(j) {
  return {
    id: j.id, url: j.url, kind: j.kind, title: j.title, res: j.res, host: j.host,
    state: j.state, progress: j.progress, done: j.done, total: j.total, bytes: j.bytes,
    error: j.error, name: j.name, createdAt: j.createdAt, finishedAt: j.finishedAt,
    pageTitle: j.pageTitle, pageUrl: j.pageUrl
  };
}

function broadcast() {
  persistJobs();
  chrome.runtime.sendMessage({ type: 'jobsUpdate', jobs: state.jobs.map(pub) }).catch(() => {});
}

async function pump() {
  await load();
  const running = state.jobs.filter((j) => ['probing', 'streaming', 'saving'].indexOf(j.state) >= 0).length;
  if (running >= (state.settings.concurrency || 1)) return;
  const next = state.jobs.find((j) => j.state === 'pending');
  if (!next) return;
  run(next);
  if (state.jobs.filter((j) => j.state === 'pending').length) setTimeout(pump, 400);
}

async function run(job) {
  if (job.state === 'canceled') return;
  job.state = 'probing';
  broadcast();
  try {
    if (job.kind === 'stream') {
      await runStream(job);
    } else {
      await runDirect(job);
    }
  } catch (e) {
    // 用户主动取消的不要被覆盖成"失败"
    if (!TERMINAL.includes(job.state)) {
      job.state = 'failed';
      job.error = String((e && e.message) || e);
      job.finishedAt = Date.now();
      pushHistory(job);
    }
    broadcast();
  }
  setTimeout(pump, 300);
}

async function runDirect(job) {
  // 先确认不是网页（避免存下登录页）
  const probe = await FBStream.probeSize(job.url);
  if (TERMINAL.includes(job.state)) return;
  if (probe && probe.ok === false && probe.reason === 'html') {
    throw new Error('该地址返回的是网页而不是视频（可能需要登录）');
  }
  if (probe && probe.size) job.total = probe.size;
  job.state = 'saving';
  job.name = buildName(job);
  job.progress = 5;
  broadcast();
  const id = await chrome.downloads.download({
    url: job.url,
    filename: job.name,
    conflictAction: 'uniquify',
    saveAs: false
  });
  job.downloadId = id;
  if (TERMINAL.includes(job.state)) {
    await chrome.downloads.cancel(id).catch(() => {});
    return;
  }
  await trackDownload(job);
}

/* 下载进度：事件驱动（chrome.downloads.onChanged），不再每 800ms 轮询。
   轮询 2 小时 = 9000 次 downloads.search，纯浪费；事件版只在真正变化时触发。 */
const trackers = new Map();   // downloadId -> { job, settle }
let lastBcast = 0;

function throttledBroadcast() {
  const now = Date.now();
  if (now - lastBcast < 250) return;
  lastBcast = now;
  broadcast();
}

function settleDownload(job, error) {
  if (TERMINAL.includes(job.state)) return;
  if (error) {
    job.state = 'failed';
    job.error = error;
  } else {
    job.state = 'done';
    job.progress = 100;
  }
  job.finishedAt = Date.now();
  pushHistory(job);
  broadcast();
  pump();
}

chrome.downloads.onChanged.addListener((delta) => {
  const t = trackers.get(delta.id);
  if (!t) return;
  const job = t.job;

  if (delta.bytesReceived) job.bytes = delta.bytesReceived.current || 0;
  if (delta.totalBytes && delta.totalBytes.current > 0) job.total = delta.totalBytes.current;
  job.progress = job.total ? Math.min(99, Math.round(job.bytes / job.total * 100)) : 10;

  if (delta.state) {
    const st = delta.state.current;
    if (st === 'complete' || st === 'interrupted') {
      trackers.delete(delta.id);
      settleDownload(job, st === 'interrupted' ? ((delta.error && delta.error.current) || '下载中断') : '');
      t.settle();
      return;
    }
  }
  throttledBroadcast();
});

function trackDownload(job) {
  return new Promise((resolve) => {
    const id = job.downloadId;
    if (id == null) { resolve(); return; }

    // 2 小时兜底：必须置 failed，否则任务永久卡在 saving
    const timer = setTimeout(() => {
      if (!trackers.has(id)) return;
      trackers.delete(id);
      settleDownload(job, '下载超时（2 小时）');
      resolve();
    }, 2 * 60 * 60 * 1000);

    trackers.set(id, {
      job: job,
      settle: function () { clearTimeout(timer); resolve(); }
    });

    // 兜底：极小的文件可能在监听注册前就下载完了，补查一次状态
    chrome.downloads.search({ id: id }, (arr) => {
      const info = arr && arr[0];
      if (!info || !trackers.has(id)) return;
      if (info.state !== 'complete' && info.state !== 'interrupted') return;
      const t = trackers.get(id);
      trackers.delete(id);
      settleDownload(job, info.state === 'interrupted' ? (info.error || '下载中断') : '');
      t.settle();
    });
  });
}

/* ---------------- 流媒体：交给离屏文档 ---------------- */
/* service worker 里没有 URL.createObjectURL，Blob 下载必须在 DOM 上下文里做，
   所以真正的合并与落盘在 io/off.html；这里只负责派活、收进度、跟踪下载。 */
const streamWaiters = new Map();   // jobId -> { resolve, reject }

async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('当前 Chrome 不支持离屏文档（需要 116+）');
  const has = await chrome.offscreen.hasDocument();
  if (has) return;
  await chrome.offscreen.createDocument({
    url: 'io/off.html',
    reasons: ['BLOBS'],
    justification: '把 HLS/DASH 分段合并成文件（service worker 里不能创建 blob URL）'
  });
}

async function runStream(job) {
  job.state = 'streaming';
  job.progress = 2;
  broadcast();

  await ensureOffscreen();
  if (TERMINAL.includes(job.state)) return;

  const kind = job.kind === 'stream' ? guessStreamKind(job.url) : 'hls';
  const baseName = buildName(job).replace(/\.(mp4|m4a)$/i, '');

  const wait = new Promise(function (resolve, reject) {
    streamWaiters.set(job.id, { resolve: resolve, reject: reject });
  });

  try {
    await chrome.runtime.sendMessage({
      __t: 'fb-offscreen',
      type: 'save',
      jobId: job.id,
      kind: kind,
      url: job.url,
      baseName: baseName
    });
  } catch (e) {
    streamWaiters.delete(job.id);
    throw new Error('离屏下载没起来：' + String((e && e.message) || e));
  }

  try {
    await wait;              // 'ready' 里已经把 downloadId / 文件名写回 job
  } finally {
    streamWaiters.delete(job.id);
  }
  if (TERMINAL.includes(job.state)) { releaseOffscreen(job.id); return; }

  try {
    await trackDownload(job);
  } finally {
    releaseOffscreen(job.id);   // 下载结束（或被中断）才释放 blob URL，早了会把文件截断
  }
}

function guessStreamKind(url) {
  return /\.mpd(\?|#|$)/i.test(url) ? 'dash' : 'hls';
}

function pushHistory(job) {
  const item = pub(job);
  state.history.unshift(item);
  state.history = state.history.slice(0, MAX_HISTORY);
  persistHistory();
}

/* ---------------- 扫描 ---------------- */
async function scanTab(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['04/scan.js'] });
    const out = await chrome.scripting.executeScript({
      target: { tabId: tabId },
      func: () => (window.__FBVD_SCAN__ ? window.__FBVD_SCAN__() : { ok: false, error: '扫描脚本未就绪' })
    });
    const r = out && out[0] && out[0].result;
    return r || { ok: false, error: '扫描无结果' };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/* ---------------- 菜单 ---------------- */
/* 只在 onInstalled 里建菜单是不够的：菜单项存在浏览器 profile 里，但会丢。
   实测丢法有三种——扩展被重新加载、SW 被回收后 menu 状态没回写、
   别的扩展（AdsPower 認證器那类）跑一次 contextMenus.removeAll。
   丢了以后 onInstalled 不会再触发，菜单就永久消失。所以改成：
     buildMenus() 幂等，任何时刻都可以安全调用；
     ensureMenus() 先探再建，缺才动；
     onInstalled / onStartup / SW 每次启动 都调一遍；
     core.js 的守护闹钟和切标签也会调 FB.ensureMenus() → 走到这里；
     popup 打开时还能通过 ensureMenus 消息补一次。 */
var MENU_IDS = ['fbvd-download', 'fbvd-scan'];

function buildMenus() {
  FB.menus('m04', MENU_IDS, () => {
    chrome.contextMenus.create({
      id: 'fbvd-download',
      title: '下载此视频',
      contexts: ['video', 'audio', 'page', 'frame', 'link']
    }, () => { void chrome.runtime.lastError; });
    chrome.contextMenus.create({
      id: 'fbvd-scan',
      title: '扫描本页视频…',
      contexts: ['page']
    }, () => { void chrome.runtime.lastError; });
  });
}

/* 只补缺的那几条，不动已经好的——重建会让菜单顺序跳，而且没必要。 */
function ensureMenus() {
  var missing = [];
  var left = MENU_IDS.length;
  MENU_IDS.forEach(function (id) {
    FB.menuExists(id, function (ok) {
      if (!ok) missing.push(id);
      if (--left) return;
      if (!missing.length) return;
      console.warn('[m04] 右键菜单缺失，重建：', missing.join(', '));
      missing.forEach(function (mid) {
        if (mid === 'fbvd-download') {
          chrome.contextMenus.create({ id: mid, title: '下载此视频', contexts: ['video', 'audio', 'page', 'frame', 'link'] }, function () { void chrome.runtime.lastError; });
        } else {
          chrome.contextMenus.create({ id: mid, title: '扫描本页视频…', contexts: ['page'] }, function () { void chrome.runtime.lastError; });
        }
      });
    });
  });
}
FB.onMenus(ensureMenus);

chrome.runtime.onInstalled.addListener(async () => {
  await load();
  buildMenus();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'fbvd-scan') {
    /* 不再新开标签页：记下要扫描的 tab，直接在侧边栏打开下载中心 */
    try { await chrome.storage.session.set({ 'm04.pendingScanTabId': tab.id }); } catch (e) {}
    if (chrome.sidePanel && chrome.sidePanel.open && tab.windowId != null) {
      try { await chrome.sidePanel.open({ windowId: tab.windowId }); return; } catch (e) {}
    }
    chrome.tabs.create({ url: chrome.runtime.getURL('ui/panel.html') });
    return;
  }
  const r = await scanTab(tab.id);
  if (!r.ok || !r.items || !r.items.length) {
    const err = String((r && r.error) || '');
    /* 权限没给够时 Chrome 的原文是 "Cannot access contents of url …"，
       直接吞成"没找到视频"会让人以为页面上真没有，所以照实说 */
    if (/Cannot access|must request permission|Cannot access contents/i.test(err)) {
      notify('需要授权这个站点', '点扩展图标 → 视频下载 → 授权本站点后再试。');
      return;
    }
    notify('没找到可下载的视频', err ? err.slice(0, 160) : '换个页面或先让视频播放几秒再试。');
    return;
  }
  // 优先：流 > 完整文件
  const pick = r.items.find((x) => x.kind === 'stream') || r.items.find((x) => x.kind === 'file') || r.items[0];
  const job = newJob(pick, tab);
  state.jobs.push(job);
  broadcast();
  pump();
});

function notify(title, message) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: title,
    message: message
  });
}

/* ---------------- 离屏文档回传 ---------------- */
/* 离屏文档只有 chrome.runtime（实测没有 chrome.downloads），所以分工是：
   离屏文档合并出 Blob + blob URL，这里负责 chrome.downloads.download。
   这些消息带 __t 而不是 __m，属于 m04 内部通道。 */
function releaseOffscreen(jobId) {
  try {
    chrome.runtime.sendMessage({ __t: 'fb-offscreen', type: 'release', jobId: jobId }).catch(function () {});
  } catch (e) { /* ignore */ }
}

FB.onInternal('fb-offscreen', function (msg) {
  const job = state.jobs.find(function (j) { return j.id === msg.jobId; }) ||
    state.history.find(function (j) { return j.id === msg.jobId; });

  if (msg.type === 'progress' && job && !TERMINAL.includes(job.state)) {
    job.done = msg.done || 0;
    job.total = msg.total || 0;
    job.bytes = msg.bytes || 0;
    job.progress = Math.min(95, Math.round(job.done / Math.max(1, job.total) * 95));
    throttledBroadcast();
    return false;
  }

  if (msg.type === 'ready') {
    if (!job || TERMINAL.includes(job.state)) { releaseOffscreen(msg.jobId); return false; }
    if (job.state !== 'streaming' || !streamWaiters.has(job.id)) return false;
    // 先占用保存阶段，重复的 ready 不能再次创建原生下载。
    job.state = 'saving';
    (async () => {
      try {
        const id = await chrome.downloads.download({
          url: msg.blobUrl,
          filename: msg.name || (job && job.name) || 'video.mp4',
          conflictAction: 'uniquify',
          saveAs: false
        });
        if (job) {
          job.downloadId = id;
          if (TERMINAL.includes(job.state)) {
            await chrome.downloads.cancel(id).catch(() => {});
            releaseOffscreen(msg.jobId);
            return;
          }
          if (msg.name) job.name = msg.name;
          job.state = 'saving';
          job.progress = 96;
          if (msg.bytes) job.bytes = msg.bytes;
          broadcast();
        }
        const w = streamWaiters.get(msg.jobId);
        if (w) { streamWaiters.delete(msg.jobId); w.resolve(job); }
      } catch (e) {
        const text = '无法保存文件：' + String((e && e.message) || e);
        if (job && !TERMINAL.includes(job.state)) {
          job.state = 'failed';
          job.error = text;
          job.finishedAt = Date.now();
          pushHistory(job);
          broadcast();
        }
        const w = streamWaiters.get(msg.jobId);
        if (w) { streamWaiters.delete(msg.jobId); w.reject(new Error(text)); }
        releaseOffscreen(msg.jobId);
      }
    })();
    return false;
  }

  if (msg.type === 'error') {
    const text = String(msg.error || '流媒体下载失败');
    /* 用户点了取消：不要再把 canceled 覆盖成 failed */
    if (job && !TERMINAL.includes(job.state)) {
      job.state = 'failed';
      job.error = text;
      job.finishedAt = Date.now();
      pushHistory(job);
      broadcast();
    }
    const w = streamWaiters.get(msg.jobId);
    if (w) { streamWaiters.delete(msg.jobId); w.reject(new Error(text)); }
    releaseOffscreen(msg.jobId);
    return false;
  }

  return false;
});

/* ---------------- 消息 ---------------- */
FB.reg('m04', function (msg, sender) {
  return (async () => {
    await load();
    switch (msg && msg.type) {
      case 'scan': {
        const tab = msg.tabId ? await chrome.tabs.get(msg.tabId) : await activeTab();
        if (!tab) return { ok: false, error: '没有活动标签页' };
        const r = await scanTab(tab.id);
        return Object.assign({ tabId: tab.id, pageTitle: tab.title, pageUrl: tab.url }, r);
      }
      case 'enqueue': {
        const tab = await activeTab();
        const items = (msg.items || []).filter((x) => x && /^https?:/i.test(x.url));
        if (!items.length) return { ok: false, error: '没有可下载的地址' };
        const jobs = items.map((it) => newJob(it, tab));
        state.jobs.push.apply(state.jobs, jobs);
        broadcast();
        pump();
        return { ok: true, added: jobs.length, jobs: state.jobs.map(pub) };
      }
      case 'getState':
        return { ok: true, jobs: state.jobs.map(pub), history: state.history, settings: state.settings };
      case 'cancel': {
        const job = state.jobs.find((j) => j.id === msg.id);
        if (!job) return { ok: false, error: '任务不存在' };
        if (TERMINAL.includes(job.state)) return { ok: true };
        job.state = 'canceled';
        job.finishedAt = Date.now();
        const waiter = streamWaiters.get(job.id);
        if (waiter) { streamWaiters.delete(job.id); waiter.resolve(); }
        const tracker = trackers.get(job.downloadId);
        if (tracker) { trackers.delete(job.downloadId); tracker.settle(); }
        /* 流媒体任务没有 downloadId，真正中断要通知离屏文档 */
        try { chrome.runtime.sendMessage({ __t: 'fb-offscreen', type: 'cancel', jobId: job.id }).catch(function () {}); } catch (e) {}
        if (job.downloadId != null) {
          try { await chrome.downloads.cancel(job.downloadId); } catch (e) { /* ignore */ }
        }
        broadcast();
        pump();
        return { ok: true };
      }
      case 'retry': {
        const job = state.jobs.find((j) => j.id === msg.id) || state.history.find((j) => j.id === msg.id);
        if (!job) return { ok: false, error: '任务不存在' };
        const again = newJob({ url: job.url, kind: job.kind, title: job.title, res: job.res, host: job.host }, null);
        state.jobs.push(again);
        broadcast();
        pump();
        return { ok: true, id: again.id };
      }
      case 'clearHistory':
        state.history = [];
        persistHistory();
        return { ok: true };
      case 'clearFinished':
        state.jobs = state.jobs.filter((j) => ['pending', 'probing', 'streaming', 'saving'].indexOf(j.state) >= 0);
        broadcast();
        return { ok: true };
      case 'getSettings':
        return { ok: true, settings: state.settings };
      case 'setSettings':
        state.settings = Object.assign({}, state.settings, msg.settings || {});
        saveSettings();
        return { ok: true, settings: state.settings };
      /* popup / 侧边栏打开时补一次菜单。菜单丢了用户是不知道的（右键里就是没有），
         所以每次打开面板都顺手确保一遍，比让他去 chrome://extensions 重载靠谱。 */
      case 'ensureMenus':
        /* 走 core 的统一入口：一次把 m04 和 m05 的菜单都检查一遍 */
        FB.ensureMenus();
        return { ok: true };
      default:
        return { ok: false, error: '未知消息类型' };
    }
  })();
});

chrome.runtime.onStartup.addListener(() => { buildMenus(); load(); });
/* SW 每次被唤醒都会走到这里。MV3 的 SW 会被回收再拉起，
   拉起时菜单如果已经丢了，只有这一步能救回来。 */
buildMenus();
load();

})();
