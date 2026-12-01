/* m03 · FB 资料库素材下载：下载队列 / 清晰度探测 / 清单解析
   由原独立扩展的后台合并而来，整体包在 IIFE 里：
   - 不与其它模块的顶层 const/let/function 撞名（原来 03/04/05 各有一个 load()）
   - 消息统一走 FB.reg(模块号, handler)，由 /bg/core.js 按 msg.__m 路由
   - 存储键统一带模块前缀 mNN.，与页面侧一致 */
(function () {
'use strict';

// FB 资料库素材下载器 v2 · 后台队列
// 用 chrome.downloads 原生下载（内存安全），带并发、重试、进度、持久化到 session。
'use strict';

importScripts('/shared/js/format.js');

const DEFAULTS = {
  template: '{page}-{quality}-{date}',
  subfolder: true,
  concurrency: 2,
  prefer: 'hd'
};
const MAX_RETRY = 3;
const QUALITY_MAP = {
  oep_hd: '高清HD', oep_sd: '标清SD', oep_1080: '1080P', oep_720: '720P',
  oep_480: '480P', oep_360: '360P', oep_240: '240P', oep_144: '144P', oep_vod: '视频'
};

let queue = [];
let settings = Object.assign({}, DEFAULTS);
let loaded = false;
let loading = null;
let pumping = false;
const subscribers = new Set();
let timer = null;

/* ---------------- 持久化 ---------------- */
async function load() {
  if (loaded) return;
  if (loading) return loading;
  loading = (async () => {
  const s = await chrome.storage.session.get(['m03.queue', 'm03.settings']);
  const l = await chrome.storage.local.get(['m03.settings']);
  queue = s['m03.queue'] || [];
  settings = Object.assign({}, DEFAULTS, l['m03.settings'] || {}, s['m03.settings'] || {});
  // 原生下载可跨 SW 生命周期继续，已有 ID 的只恢复跟踪。
  for (const it of queue) {
    if (it.tabId != null) subscribers.add(it.tabId);
    if (!['running', 'pending'].includes(it.state) || it.downloadId == null) {
      if (it.state === 'running') { it.state = 'failed'; it.error = '原下载结果未知，请核对下载记录后重试'; it.finishedAt = Date.now(); }
      continue;
    }
    let info;
    try { info = (await chrome.downloads.search({ id: it.downloadId }))[0]; }
    catch (e) {
      // 查询失败无法证明原下载已结束，保留名额，后续tick继续核对。
      it.state = 'running';
      it.error = '正在重新确认原下载状态';
      continue;
    }
    if (info && info.state === 'in_progress') it.state = 'running';
    else {
      it.state = info && info.state === 'complete' ? 'done' : 'failed';
      it.error = it.state === 'done' ? '' : ((info && info.error) || '原下载状态未知，请核对下载记录后重试');
      it.finishedAt = Date.now();
    }
  }
  loaded = true;
  persist(); broadcast();
  pump();
  })();
  return loading;
}
function persist() {
  chrome.storage.session.set({ 'm03.queue': queue }).catch(() => {});
}
function saveSettings() {
  chrome.storage.local.set({ 'm03.settings': settings });
  chrome.storage.session.set({ 'm03.settings': settings }).catch(() => {});
}

/* ---------------- 文件名 ---------------- */
function sanitize(s, max) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 60) || 'facebook-ad';
}
function stamp() {
  return self.FBKit.fmt.date();
}
/* 队列项里没有 host 字段（03/content.js 只给 url / page / quality / res），
   所以从头算。这样连存档里的老队列项也能用上 {host}。 */
function hostOfUrl(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

/* ---------------- 扩展名 ----------------
   原来不管存什么，末尾一律拼 .mp4。视频下载这条路看不出问题，
   但素材下载会存图片：右键把一张 jpg 存下来，落盘就成了打不开的 .mp4。
   所以扩展名要按素材本身定，定不下来才退回 mp4。 */
/* 能当扩展名用的白名单。这个值最终拼进文件名，不在表里的一律不收 ——
   否则调用方传什么就写什么后缀。 */
const EXT_OK = new Set(['mp4', 'm4v', 'webm', 'mov', 'flv', 'mkv', 'm4a', 'mp3', 'ts',
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);
/* 剥扩展名用同一张表拼，加格式只改上面一处 */
const EXT_STRIP = new RegExp('\\.(' + Array.from(EXT_OK).join('|') + ')$', 'i');
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);

function cleanExt(value) {
  const s = String(value || '').toLowerCase().replace(/^\./, '').trim();
  return EXT_OK.has(s) ? s : '';
}
/* 地址路径尾的扩展名。只认 pathname：查询串里的点不是扩展名。 */
function extFromUrl(url) {
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
    return m ? cleanExt(m[1]) : '';
  } catch (e) { return ''; }
}
/* FB 的 CDN 常把格式写在查询串里：?stp=dst-jpg_s600x600 或 ?format=webp。
   这类地址 pathname 里没有扩展名，只看路径会把一张图存成 .mp4。 */
function extFromQuery(url) {
  try {
    const u = new URL(url);
    const m = /dst-([a-z0-9]{2,5})/i.exec(u.searchParams.get('stp') || '');
    if (m && cleanExt(m[1])) return cleanExt(m[1]);
    return cleanExt(u.searchParams.get('format') || u.searchParams.get('fm') || '');
  } catch (e) { return ''; }
}
function extOf(it) {
  const url = (it && it.url) || '';
  return cleanExt(it && it.ext) || extFromUrl(url) || extFromQuery(url);
}

function buildFilename(it) {
  /* 一次性替换所有占位符。
     不能串行 replace：标题里如果本来就带 {title} 或 {host}，
     前面换进去的值会被后面几行再换一遍（模板 {page}、标题 A{title} 会变成 AA{title}）。 */
  const v = {
    page: sanitize(it.page, 40),
    title: sanitize(it.page, 40),
    host: sanitize(it.host || hostOfUrl(it.url), 24),
    quality: sanitize(it.quality || '视频', 12),
    date: stamp(),
    index: String(it.seq || 1),
  };
  const base = (settings.template || DEFAULTS.template)
    .replace(/\{(page|title|host|quality|date|index)\}/g, (m, k) => v[k]);
  /* 末尾的扩展名一律剥掉再重拼，免得到 X.mp4.mp4 / pic.jpg.jpg 这种双结尾。
     正则带 i：原来的 /\.mp4$/ 没有 i，标题里写 X.MP4 会落成 X.MP4.mp4。 */
  let safe = sanitize(base, 90).replace(EXT_STRIP, '');
  /* 剥完之后可能什么都不剩（标题直接叫「.mp4」），不加这句会落成一个隐藏文件。
     兜底名跟着素材类型走，图片叫 image、其余叫 video。 */
  if (!safe || /^[.\s]+$/.test(safe)) safe = IMAGE_EXT.has(extOf(it)) ? 'image' : 'video';
  const dir = settings.subfolder ? sanitize(it.page || 'FB素材', 30) + '/' : '';
  return dir + safe + '.' + (extOf(it) || 'mp4');
}

/* ---------------- efg 画质 ---------------- */
function decodeEfg(url) {
  try {
    const u = new URL(url);
    let efg = u.searchParams.get('efg');
    if (!efg) return null;
    let b64 = efg.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    const tag = json.vencode_tag || json.encoding_tag || json.vcodec || '';
    if (!tag) return null;
    const m = String(tag).match(/C3\.(\d{2,4})/i);
    if (m) return m[1] + 'P';
    return QUALITY_MAP[tag] || String(tag).slice(0, 12);
  } catch (e) {
    return null;
  }
}

/* ---------------- 探测 ---------------- */
async function probeUrl(url) {
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-2047' }, credentials: 'include' });
    if (res.status !== 200 && res.status !== 206) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (/text\/html|application\/json|text\/plain/i.test(ct)) return null;
    let size = null;
    const cr = res.headers.get('content-range');
    if (cr) {
      const m = cr.match(/\/(\d+)\s*$/);
      if (m) size = Number(m[1]);
    }
    return { url, ok: true, size, label: decodeEfg(url) || '视频' };
  } catch (e) {
    return null;
  }
}

function parseAttrs(str) {
  const out = {};
  const re = /([\w:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(str))) out[m[1]] = m[2];
  return out;
}
async function parseMpd(text, baseUrl) {
  const out = [];
  const repRe = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g;
  let m;
  while ((m = repRe.exec(text))) {
    const attrs = parseAttrs(m[1]);
    const bm = m[2].match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/);
    if (!bm) continue;
    let mediaUrl = bm[1].trim();
    if (!/^https?:/i.test(mediaUrl)) {
      try { mediaUrl = new URL(mediaUrl, baseUrl).href; } catch (e) { continue; }
    }
    const h = parseInt(attrs.height, 10);
    const w = parseInt(attrs.width, 10);
    out.push({ url: mediaUrl, label: h ? h + 'P' : (attrs.id ? 'ID ' + attrs.id : '视频'), res: w && h ? w + '×' + h : null });
  }
  return out;
}
async function parseManifest(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return [];
    const text = await res.text();
    if (/<MPD\b|<Representation\b/i.test(text)) return parseMpd(text, url);
    return [];
  } catch (e) {
    return [];
  }
}

/* ---------------- 队列 ---------------- */
function newItem(payload) {
  return {
    id: 'dl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    url: payload.url,
    page: payload.page || 'facebook-ad',
    quality: payload.quality || decodeEfg(payload.url) || '视频',
    res: payload.res || null,
    /* 落盘扩展名：内容脚本在页面上认得出就带过来（图片会比视频准），
       认不出就留空，buildFilename 再按地址推。
       这里只照收不清洗 —— buildFilename 的 extOf() 会过一遍白名单，
       把清洗放在落盘唯一那一处，就不会出现两套判断。 */
    ext: payload.ext || '',
    state: 'pending',          // pending | running | done | failed | canceled
    retries: 0,
    bytes: 0,
    total: payload.size || 0,
    downloadId: null,
    error: '',
    addedAt: Date.now(),
    finishedAt: null,
    filename: ''
  };
}

async function pump() {
  await load();
  if (pumping) return;
  pumping = true;
  try {
  const running = queue.filter((q) => q.state === 'running').length;
  /* 并发数夹在 1..10：填 0 或负数原来会算出 slots = 0，
     于是队列永远停在 pending、还每秒重试一次，看起来就是「点了没反应」。 */
  const want = Math.min(10, Math.max(1, Math.floor(Number(settings.concurrency) || 2)));
  const slots = Math.max(0, want - running);
  if (!slots) { scheduleTick(); return; }
  const next = queue.filter((q) => q.state === 'pending').slice(0, slots);
  for (const it of next) {
    if (it.state !== 'pending') continue;
    it.state = 'running';
    it.error = '';
    try {
      it.filename = buildFilename(it);
      const id = await chrome.downloads.download({
        url: it.url,
        filename: it.filename,
        conflictAction: 'uniquify',
        saveAs: false
      });
      it.downloadId = id;
      if (it.state === 'canceled') await chrome.downloads.cancel(id).catch(() => {});
    } catch (e) {
      if (it.state !== 'canceled') {
        it.state = 'failed';
        it.error = String((e && e.message) || e);
        it.finishedAt = Date.now();
      }
    }
  }
  persist();
  broadcast();
  scheduleTick();
  } finally { pumping = false; }
}

function scheduleTick() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; tick(); }, 900);
}

async function tick() {
  await load();
  const active = queue.filter((q) => q.state === 'running' && q.downloadId != null);
  for (const it of active) {
    let info;
    try {
      const arr = await chrome.downloads.search({ id: it.downloadId });
      info = arr && arr[0];
    } catch (e) { info = null; }
    if (it.state !== 'running') continue;
    if (!info) continue;
    it.error = '';
    it.bytes = info.bytesReceived || 0;
    it.total = info.totalBytes > 0 ? info.totalBytes : it.total;
    if (info.state === 'complete') {
      it.state = 'done';
      it.finishedAt = Date.now();
    } else if (info.state === 'interrupted') {
      it.error = info.error || '中断';
      if (it.retries < MAX_RETRY) {
        it.retries++;
        it.state = 'pending';
        it.downloadId = null;
        it.error = '第 ' + it.retries + ' 次重试（' + (info.error || '中断') + '）';
      } else {
        it.state = 'failed';
        it.finishedAt = Date.now();
      }
    }
  }
  persist();
  broadcast();
  if (queue.some((q) => q.state === 'pending' || q.state === 'running')) {
    pump();
  }
}

function broadcast() {
  const msg = { __m: 'm03', type: 'queueUpdate', queue: publicQueue() };
  chrome.runtime.sendMessage(msg).catch(() => {});
  subscribers.forEach((tabId) => chrome.tabs.sendMessage(tabId, msg).catch(() => subscribers.delete(tabId)));
}

function publicQueue() {
  return queue.map((q) => ({
    id: q.id, page: q.page, quality: q.quality, res: q.res, state: q.state,
    bytes: q.bytes, total: q.total, error: q.error, retries: q.retries,
    filename: q.filename, url: q.url, addedAt: q.addedAt, finishedAt: q.finishedAt
  }));
}

/* ---------------- 消息 ---------------- */
FB.reg('m03', function (msg, sender) {
  return (async () => {
    if (sender && sender.tab && sender.tab.id != null) subscribers.add(sender.tab.id);
    await load();
    switch (msg && msg.type) {
      case 'enqueue': {
        const added = enqueueItems(msg.items, sender && sender.tab ? sender.tab.id : null);
        return { ok: true, added: added, queue: publicQueue() };
      }
      case 'getQueue':
        return { ok: true, queue: publicQueue(), settings: settings };
      case 'clearDone':
        queue = queue.filter((q) => q.state !== 'done' && q.state !== 'failed' && q.state !== 'canceled');
        persist(); broadcast();
        return { ok: true, queue: publicQueue() };
      case 'retryFailed':
        queue.forEach((q) => {
          if (q.state === 'failed') { q.state = 'pending'; q.retries = 0; q.error = ''; q.downloadId = null; }
        });
        persist(); pump();
        return { ok: true, queue: publicQueue() };
      case 'cancel': {
        const it = queue.find((q) => q.id === msg.id);
        if (it) { it.state = 'canceled'; it.finishedAt = Date.now(); }
        if (it && it.downloadId != null) {
          try { await chrome.downloads.cancel(it.downloadId); } catch (e) {}
        }
        persist(); broadcast();
        pump();
        return { ok: true };
      }
      case 'probe': {
        const urls = Array.isArray(msg.urls) ? msg.urls.slice(0, 8) : [];
        const results = [];
        for (const u of urls) {
          const r = await probeUrl(u);
          if (r) results.push(r);
        }
        return { ok: true, results };
      }
      case 'probe-manifest':
        return { ok: true, results: msg.url ? await parseManifest(msg.url) : [] };
      case 'getSettings':
        return { ok: true, settings: settings };
      case 'setSettings': {
        settings = Object.assign({}, settings, msg.settings || {});
        saveSettings();
        return { ok: true, settings: settings };
      }
      default:
        return { ok: false, error: '未知消息类型' };
    }
  })();
});

/* ---------------- 入队（消息与右键菜单共用） ---------------- */
/* 右键菜单和页面消息走的是同一条入队路径：两边都只是「给一批地址」，
   分成两套迟早会出现「页面上能加、右键加的没反应」这种只有一半好使的状态。 */
function enqueueItems(items, tabId) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && /^https?:/i.test(i.url));
  if (!list.length) return 0;
  const seq0 = queue.length;
  list.forEach((i, k) => {
    const it = newItem(i);
    it.tabId = tabId == null ? null : tabId;
    it.seq = seq0 + k + 1;
    queue.push(it);
  });
  persist();
  pump();
  return list.length;
}

function notify(title, message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: title,
      message: message
    }, () => { void chrome.runtime.lastError; });
  } catch (e) { /* 通知被系统关掉不影响入队本身 */ }
}

/* ---------------- 右键菜单 ----------------
   素材下载这个模块原来一条菜单都没注册：用户右键只能看到视频下载（m04）和
   标签管家（m05），在 adsmanager 上右键一张素材图，找不到任何「素材下载」入口。
   这里补两条：
     · 素材上右键 → 直接把它塞进本模块的下载队列（不跳页面，最省一步）
     · 页面空白处右键 → 打开侧边栏的「下载 → 素材」面板，去调模板/看队列
   自愈方式和 m04/m05 一致：buildMenus 幂等，ensureMenus 只补缺的那几条，
   交给 core.js 的守护闹钟与切标签事件驱动 —— 菜单会被别的扩展 removeAll 清掉。 */
const MENU_IDS = ['fbadl-grab', 'fbadl-open'];
const MENU_DEFS = {
  'fbadl-grab': {
    title: '素材下载：存这条素材',
    /* 没有 'media' 这个关键字；图片、视频、音频、链接各挂一次才都能命中 */
    contexts: ['image', 'video', 'audio', 'link']
  },
  'fbadl-open': {
    title: '素材下载：打开素材面板',
    /* 也挂在 image/video 上：在素材图上右键时，「存这一张」和「打开面板看队列」
       是两个都会想到的动作，只把面板放在 page 上就得先挪到空白处右键。 */
    contexts: ['page', 'image', 'video']
  }
};

function buildMenus() {
  FB.menus('m03', MENU_IDS, () => {
    MENU_IDS.forEach((id) => {
      chrome.contextMenus.create({
        id: id,
        title: MENU_DEFS[id].title,
        contexts: MENU_DEFS[id].contexts
      }, () => { void chrome.runtime.lastError; });
    });
  });
}

function ensureMenus() {
  const missing = [];
  let left = MENU_IDS.length;
  MENU_IDS.forEach((id) => {
    FB.menuExists(id, (ok) => {
      if (!ok) missing.push(id);
      if (--left) return;
      if (!missing.length) return;
      console.warn('[m03] 右键菜单缺失，重建：', missing.join(', '));
      missing.forEach((mid) => {
        chrome.contextMenus.create({
          id: mid,
          title: MENU_DEFS[mid].title,
          contexts: MENU_DEFS[mid].contexts
        }, () => { void chrome.runtime.lastError; });
      });
    });
  });
}
FB.onMenus(ensureMenus);

/* 打开侧边栏并停在「下载」面板。
   面板页自己启动时无条件显示导出器，所以这里先把目标面板记进 session，
   由 ui/panel.js 启动时读走 —— 和 m04 用 m04.pendingScanTabId 是同一套办法：
   sidePanel.open() 返回时面板页可能还没加载完，发消息会丢，落盘不会。 */
async function openPanel() {
  /* 两处都要写：
       ui.pendingPanel 让 ui/panel.js 停在「下载」这个主标签；
       ui.hub 让 ui/download-hub.js 停在「素材」这个子页。
     面板页启动时无条件显示导出器、下载 hub 启动时读上次的子页，
     所以只开侧边栏不带这两项，用户点「素材下载」会落到别处去。 */
  try {
    await chrome.storage.session.set({ 'ui.pendingPanel': 'hub' });
    await chrome.storage.local.set({ 'ui.hub': 'm03' });
  } catch (e) {}
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const windowId = tab && tab.windowId != null ? tab.windowId : null;
  if (chrome.sidePanel && chrome.sidePanel.open && windowId != null) {
    try { await chrome.sidePanel.open({ windowId: windowId }); return; } catch (e) {}
  }
  chrome.tabs.create({ url: chrome.runtime.getURL('ui/panel.html') });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!info) return;
  if (info.menuItemId === 'fbadl-open') { await openPanel(); return; }
  if (info.menuItemId !== 'fbadl-grab') return;

  /* image / video / audio 给的是 srcUrl，链接右键给的是 linkUrl。
     两者都没有就没有可存的东西，说清楚而不是静默失败。 */
  const url = info.srcUrl || info.linkUrl || '';
  if (!/^https?:/i.test(url)) {
    notify('这条不能直接存', '在图片或视频上右键，或在链接上右键；纯文字选区没有素材地址。');
    return;
  }
  await load();
  const kind = info.mediaType === 'image' ? '图片' : (info.mediaType === 'video' ? '视频' : '素材');
  const added = enqueueItems([{
    url: url,
    page: (tab && tab.title) || '',
    quality: kind
  }], tab && tab.id);
  if (added) {
    notify('已加入素材下载队列', '共 ' + queue.length + ' 条，进度在侧边栏「下载 → 素材」。');
  }
});

chrome.runtime.onInstalled.addListener(() => { load(); buildMenus(); });
chrome.runtime.onStartup.addListener(() => { load(); buildMenus(); });
buildMenus();
load();

})();
