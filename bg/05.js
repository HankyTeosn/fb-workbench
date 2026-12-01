/* m05 · 标签管家：按真实闲置时长回收后台标签 / 白名单 / 快照 / 挂起
   由原独立扩展的后台合并而来，整体包在 IIFE 里：
   - 不与其它模块的顶层 const/let/function 撞名（原来 03/04/05 各有一个 load()）
   - 消息统一走 FB.reg(模块号, handler)，由 /bg/core.js 按 msg.__m 路由
   - 存储键统一带模块前缀 mNN.，与页面侧一致 */
(function () {
'use strict';

// 标签管家 v2 · 后台
// 内存回收（tabs.discard）+ 真实闲置计时 + LRU 保留 + 白名单 + 工作集快照
// 冻结模式为可选模块：默认不申请 debugger，用户在设置里显式开启才生效。
'use strict';

const DEFAULTS = {
  enabled: true,
  idleMinutes: 30,
  keepRecent: 3,
  skipAudio: true,
  /* 默认不回收投放工作页：02 的批量任务跑在 adsmanager 标签里，
     03 的批次跑在广告资料库标签里，标签被 discard 等于任务中途死亡。
     用户仍可在设置里自己删掉这条。 */
  whitelist: ['adsmanager.facebook.com', 'business.facebook.com', 'facebook.com/ads/library'],
  intervalMinutes: 5,
  sweepOnSwitch: true,
  freezeEnabled: false
};

let S = Object.assign({}, DEFAULTS);   // settings
let T = {};                             // tabId -> lastActive ts
let stats = { reclaimed: 0, bytes: 0, lastAt: 0 };
let recent = [];                        // [{title,url,at}]
let protectedTabs = {};                 // tabId -> true（本次会话保护）
let snapshots = [];                     // 工作集快照（必须在 load() 之前声明）
let loaded = false;

const EST_BYTES = 90 * 1024 * 1024;     // 单个标签页的粗略内存估算

/* ---------------- 存储 ---------------- */
async function load() {
  if (loaded) return;
  const local = await chrome.storage.local.get(['m05.settings', 'm05.stats', 'm05.recent', 'm05.snapshots']);
  const session = await chrome.storage.session.get(['m05.timestamps', 'm05.protectedTabs']);
  S = Object.assign({}, DEFAULTS, local['m05.settings'] || {});
  stats = Object.assign({ reclaimed: 0, bytes: 0, lastAt: 0 }, local['m05.stats'] || {});
  recent = local['m05.recent'] || [];
  snapshots = local['m05.snapshots'] || [];
  T = session['m05.timestamps'] || {};
  protectedTabs = session['m05.protectedTabs'] || {};
  loaded = true;
}

function persistLocal() {
  chrome.storage.local.set({ 'm05.settings': S, 'm05.stats': stats, 'm05.recent': recent.slice(0, 30), 'm05.snapshots': snapshots });
}
function persistSession() {
  chrome.storage.session.set({ 'm05.timestamps': T, 'm05.protectedTabs': protectedTabs }).catch(() => {});
}
let persistTimer = null;
function persistSessionSoon() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => { persistTimer = null; persistSession(); }, 800);
}

/* ---------------- 工具 ---------------- */
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}
function isWhitelisted(url) {
  const h = hostOf(url);
  if (!h) return false;
  return (S.whitelist || []).some((d) => {
    const x = String(d || '').trim().toLowerCase().replace(/^www\./, '');
    return x && (h === x || h.endsWith('.' + x));
  });
}
function isInternal(url) {
  return /^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(url || '');
}

/* ---------------- 计时 ---------------- */
function touch(tabId) {
  if (tabId == null || tabId < 0) return;
  T[tabId] = Date.now();
  persistSessionSoon();
}

chrome.tabs.onActivated.addListener(async (info) => {
  await load();
  touch(info.tabId);
  if (S.sweepOnSwitch) {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    if (tabs.length >= 15) sweep('switch');
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await load();
  if (changeInfo.status === 'complete') touch(tabId);
  if (changeInfo.status === 'loading' && tab.active) touch(tabId);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await load();
  delete T[tabId];
  delete protectedTabs[tabId];
  persistSessionSoon();
});

chrome.tabs.onReplaced.addListener(async (added, removed) => {
  await load();
  T[added] = T[removed] || Date.now();
  delete T[removed];
  persistSessionSoon();
});

chrome.windows.onFocusChanged.addListener(async (winId) => {
  if (winId === chrome.windows.WINDOW_ID_NONE) return;
  await load();
  const [tab] = await chrome.tabs.query({ active: true, windowId: winId });
  if (tab) touch(tab.id);
});

/* ---------------- 清扫 ---------------- */
async function sweep(reason) {
  await load();
  if (!S.enabled) return { ok: true, discarded: 0, reason: 'disabled' };
  const windows = await chrome.windows.getAll({ populate: true });
  const now = Date.now();
  const idleMs = Math.max(1, S.idleMinutes) * 60000;
  let discarded = 0;
  const touched = [];

  for (const win of windows) {
    if (win.incognito) continue;
    const tabs = win.tabs || [];
    const active = tabs.find((t) => t.active);
    // LRU：按最近激活时间倒序，保留前 N 个
    const ordered = tabs.slice().sort((a, b) => (T[b.id] || 0) - (T[a.id] || 0));
    const keep = new Set(ordered.slice(0, Math.max(0, S.keepRecent)).map((t) => t.id));
    if (active) keep.add(active.id);

    for (const tab of tabs) {
      if (tab.active || tab.pinned || tab.discarded) continue;
      if (keep.has(tab.id)) continue;
      if (tab.audible && S.skipAudio) continue;
      if (tab.status === 'loading') continue;
      if (tab.autoDiscardable === false) continue;
      if (protectedTabs[tab.id]) continue;
      if (isInternal(tab.url) || isWhitelisted(tab.url)) continue;
      /* 工作页路径白名单（host 级白名单覆盖不到 /ads/library 这种同域不同路径） */
      if (/^https:\/\/(www\.)?facebook\.com\/ads\/library/i.test(tab.url || '')) continue;
      /* 没有我们自己的时间戳就退回到 Chrome 记录的 lastAccessed；
         两个都没有就保守跳过，绝不"没有时间戳就立刻回收" */
      const last = T[tab.id] || tab.lastAccessed || 0;
      if (!last) continue;
      if (now - last < idleMs) continue;
      try {
        await chrome.tabs.discard(tab.id);
        discarded++;
        stats.reclaimed++;
        stats.bytes += EST_BYTES;
        recent.unshift({ title: tab.title || tab.url, url: tab.url, at: Date.now() });
        recent = recent.slice(0, 30);
        touched.push(tab.id);
      } catch (e) { /* 忽略单个失败 */ }
    }
  }

  if (discarded) {
    stats.lastAt = Date.now();
    persistLocal();
    updateBadge();
  }
  persistSessionSoon();
  return { ok: true, discarded: discarded, reason: reason || 'manual' };
}

async function updateBadge() {
  const n = stats.reclaimed;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#1B6EF3' });
    await chrome.action.setBadgeText({ text: n ? String(n > 999 ? '999+' : n) : '' });
  } catch (e) { /* ignore */ }
}

/* ---------------- 挂起（原「冻结」） ----------------
   原来走 chrome.debugger + Page.setWebLifecycleState 保状态冻结，但 Chrome 明确不允许
   把 debugger 声明在 optional_permissions 里（manifest 一直报
   "Permission 'debugger' cannot be listed as optional. This permission will be omitted."），
   那条路从来就没通过——权限申请必失败，冻结按钮点了没反应。
   改用 chrome.tabs.discard：同样是把这个标签的内存放掉，不需要额外权限，
   也不会往页面里挂调试器（Meta 后台对调试器很敏感）。代价是点回来会重新加载。 */
async function freezeTab(tabId) {
  let tab = null;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { throw new Error('标签页已经不在了'); }
  if (!tab) throw new Error('标签页已经不在了');
  if (tab.discarded) return true;
  if (tab.active) throw new Error('当前正在看的标签页不能挂起，先切到别的标签再点');
  if (tab.pinned) throw new Error('固定住的标签不能挂起，先取消固定');
  /* 有些标签会被页面自己的 beforeunload 挡住，先确保它是可回收的 */
  try {
    if (tab.autoDiscardable === false) await chrome.tabs.update(tabId, { autoDiscardable: true });
  } catch (e) { /* ignore */ }
  const ok = await chrome.tabs.discard(tabId);
  if (!ok) throw new Error('Chrome 拒绝挂起这个标签（可能有未保存的内容或正被调试）');
  return true;
}

async function unfreezeTab(tabId) {
  try {
    await chrome.tabs.reload(tabId);
  } catch (e) { /* ignore */ }
}

/* ---------------- 工作集 ---------------- */
async function saveSnapshot(name) {
  const win = await chrome.windows.getCurrent({ populate: true });
  const tabs = (win.tabs || []).filter((t) => !isInternal(t.url)).map((t) => ({
    title: t.title || t.url,
    url: t.url,
    pinned: !!t.pinned
  }));
  if (!tabs.length) throw new Error('当前窗口没有可保存的标签页');
  const item = {
    id: 'ws_' + Date.now().toString(36),
    name: name || ('工作集 ' + (snapshots.length + 1)),
    tabs: tabs,
    createdAt: Date.now()
  };
  snapshots.unshift(item);
  snapshots = snapshots.slice(0, 20);
  persistLocal();
  return item;
}

async function restoreSnapshot(id) {
  const item = snapshots.find((s) => s.id === id);
  if (!item) throw new Error('工作集不存在');
  /* 存档可能是旧版本写的、或者手改过 —— url 缺一个都不能直接丢给 chrome.windows.create，
     否则要么整窗开不出来，要么开出一堆空白标签让人以为「恢复成功」 */
  const urls = (item.tabs || []).map((t) => (t && t.url ? String(t.url) : '')).filter(Boolean);
  if (!urls.length) throw new Error('这个工作集里没有可打开的页面');
  await chrome.windows.create({ url: urls, focused: true });
  return urls.length;
}

/* ---------------- 消息 ---------------- */
FB.reg('m05', function (msg, sender) {
  return (async () => {
    await load();
    switch (msg && msg.type) {
      case 'getState': {
        const tabs = await chrome.tabs.query({});
        const alive = tabs.filter((t) => !t.discarded);
        const discarded = tabs.filter((t) => t.discarded);
        return {
          ok: true,
          settings: S,
          stats: stats,
          recent: recent.slice(0, 12),
          snapshots: snapshots,
          counts: { total: tabs.length, alive: alive.length, discarded: discarded.length },
          protectedCount: Object.keys(protectedTabs).length,
          canFreeze: true
        };
      }
      case 'sweep':
        return await sweep('manual');
      case 'saveSettings': {
        const prevInterval = S.intervalMinutes;
        S = Object.assign({}, S, msg.settings || {});
        persistLocal();
        // 改了清扫间隔必须重建 alarm，否则要等 SW 重启才生效
        if (S.intervalMinutes !== prevInterval) scheduleAlarm();
        return { ok: true, settings: S };
      }
      case 'toggleProtect': {
        const id = msg.tabId;
        if (protectedTabs[id]) delete protectedTabs[id];
        else protectedTabs[id] = true;
        persistSession();
        return { ok: true, protected: !!protectedTabs[id] };
      }
      case 'protectActive': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab) return { ok: false, error: '没有活动标签页' };
        if (protectedTabs[tab.id]) delete protectedTabs[tab.id];
        else protectedTabs[tab.id] = true;
        persistSession();
        return { ok: true, protected: !!protectedTabs[tab.id], title: tab.title };
      }
      case 'saveSnapshot':
        return { ok: true, snapshot: await saveSnapshot(msg.name) };
      case 'restoreSnapshot':
        return { ok: true, count: await restoreSnapshot(msg.id) };
      case 'deleteSnapshot':
        snapshots = snapshots.filter((s) => s.id !== msg.id);
        persistLocal();
        return { ok: true };
      case 'freezeActive': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab) return { ok: false, error: '没有活动标签页' };
        try { await freezeTab(tab.id); return { ok: true }; } catch (e) { return { ok: false, error: String(e.message || e) }; }
      }
      case 'unfreeze': {
        await unfreezeTab(msg.tabId);
        return { ok: true };
      }
      case 'requestFreezePermission': {
        /* 保留这个消息类型免得旧页面报「未知消息类型」，但已经不需要任何权限了 */
        return { ok: true, granted: true };
      }
      default:
        return { ok: false, error: '未知消息类型' };
    }
  })();
});

/* ---------------- 菜单 / 闹钟 ---------------- */
/* buildMenus 幂等：菜单会在浏览器 profile 里丢（扩展重载 / SW 回收 / 别的扩展 removeAll），
   所以不止 onInstalled 要建，启动和 SW 拉起时也要建。
   ensureMenus 走 FB.onMenus 注册，由 core.js 的守护闹钟和切标签驱动。 */
var TM_MENUS = [
  ['tm-protect', '保护此标签（不回收）', ['page', 'tab']],
  ['tm-freeze', '挂起此标签（释放内存，点开重新加载）', ['page', 'tab']],
  ['tm-sweep', '立即回收非活动标签', ['page', 'action']]
];

function buildMenus() {
  FB.menus('m05', TM_MENUS.map(function (m) { return m[0]; }), () => {
    TM_MENUS.forEach(function (m) {
      chrome.contextMenus.create({ id: m[0], title: m[1], contexts: m[2] }, function () { void chrome.runtime.lastError; });
    });
  });
}

function ensureMenus() {
  var missing = [];
  var ids = TM_MENUS.map(function (m) { return m[0]; });
  var left = ids.length;
  ids.forEach(function (id) {
    FB.menuExists(id, function (ok) {
      if (!ok) missing.push(id);
      if (--left) return;
      if (!missing.length) return;
      console.warn('[m05] 右键菜单缺失，重建：', missing.join(', '));
      TM_MENUS.forEach(function (m) {
        if (missing.indexOf(m[0]) < 0) return;
        chrome.contextMenus.create({ id: m[0], title: m[1], contexts: m[2] }, function () { void chrome.runtime.lastError; });
      });
    });
  });
}
FB.onMenus(ensureMenus);

chrome.runtime.onInstalled.addListener(async () => {
  await load();
  buildMenus();
  scheduleAlarm();
  updateBadge();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  await load();
  if (info.menuItemId === 'tm-sweep') { sweep('menu'); return; }
  if (!tab) return;
  if (info.menuItemId === 'tm-protect') {
    if (protectedTabs[tab.id]) delete protectedTabs[tab.id];
    else protectedTabs[tab.id] = true;
    persistSession();
  }
  if (info.menuItemId === 'tm-freeze') {
    try { await freezeTab(tab.id); } catch (e) {
      chrome.notifications && chrome.notifications.create({
        type: 'basic', iconUrl: 'icons/icon128.png', title: '挂起失败', message: String(e.message || e)
      });
    }
  }
});

function scheduleAlarm() {
  chrome.alarms.clear('tm-sweep');
  const mins = Math.max(1, Math.min(60, S.intervalMinutes || 5));
  chrome.alarms.create('tm-sweep', { periodInMinutes: mins });
}
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'tm-sweep') sweep('alarm');
});
chrome.runtime.onStartup.addListener(() => { buildMenus(); load().then(scheduleAlarm); });
buildMenus();
load().then(() => { scheduleAlarm(); updateBadge(); });

})();
