'use strict';

const MODULES = Object.freeze({
  m01: { src: '../01/workbench.html', title: '广告跨账户导出器' },
  m06: { src: '../06/popup.html', title: '上户与巡检' },
  m07: { src: '../07/popup.html', title: '批量绑卡' },
  m02: { src: '../02/popup.html', title: '列布局同步' },
  /* 素材 / 视频 / 下载中心原来是三个平级标签，点的其实都是「下载」这一件事，
     挤在一起把主标签挤成 8 个、每个只有 40px 宽，字都得省略。
     现在合成一个 hub 标签，三页在里面用 sub-tab 切（见 ui/download-hub.js）。 */
  hub: { src: 'download-hub.html', title: '下载' },
  m05: { src: '../05/popup.html', title: '标签管家' }
});
const MODULE_IDS = Object.freeze(Object.keys(MODULES));
const DEFAULT_MODULE = 'm01';
const STORAGE_KEY = 'ui.last';

/* 老版本存的是 m03 / m04 / center 这三个 id，合并后它们不存在了。
   不做映射的话，上次停在「素材」的人再打开会莫名回到导出器。 */
const LEGACY_MODULE_ALIAS = Object.freeze({
  m03: 'hub',
  m04: 'hub',
  center: 'hub'
});

function normalizeModuleId(value) {
  if (typeof value !== 'string') return '';
  if (Object.prototype.hasOwnProperty.call(MODULES, value)) return value;
  /* 别名表也要走 hasOwnProperty：直接 LEGACY[value] 会把
     'toString' / 'constructor' / '__proto__' 这些原型链上的名字当前缀命中，
     返回的不是模块名而是一个函数，后面 MODULES[函数] 会拿到 undefined。 */
  if (Object.prototype.hasOwnProperty.call(LEGACY_MODULE_ALIAS, value)) return LEGACY_MODULE_ALIAS[value];
  return '';
}

const tabs = Array.from(document.querySelectorAll('[data-module]'));
const loading = document.getElementById('loading');
const loadError = document.getElementById('loadError');
const retryButton = document.getElementById('retryLoad');
const openPanelButton = document.getElementById('openPanel');
const frameHost = document.querySelector('.frame-host');

let activeModule = DEFAULT_MODULE;

function isModuleId(value) {
  return normalizeModuleId(value) !== '';
}

function setLoadState(state) {
  loading.classList.toggle('hidden', state !== 'loading');
  loadError.classList.toggle('hidden', state !== 'error');
}
const frames = new window.FBFrameHost(frameHost, 'moduleFrame', setLoadState);

function updateTabs(moduleId) {
  for (const tab of tabs) {
    const selected = tab.dataset.module === moduleId;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  /* 所有模块都铺满 400：m01 内部有 ≤820px 的堆叠布局，不需要横向拖 */
  if (frameHost) frameHost.classList.remove('wide');
}

function beginNavigation(moduleId, forceReload = false) {
  const safeId = normalizeModuleId(moduleId) || DEFAULT_MODULE;
  const module = MODULES[safeId];

  activeModule = safeId;
  updateTabs(safeId);
  frames.show(module.src, module.title, forceReload);
}

function selectModule(value, persist = true) {
  const moduleId = normalizeModuleId(value) || DEFAULT_MODULE;
  if (moduleId === activeModule && frames.active) {
    updateTabs(moduleId);
    return;
  }

  beginNavigation(moduleId);
  if (persist) {
    chrome.storage.local.set({ [STORAGE_KEY]: moduleId }, () => {
      void chrome.runtime.lastError;
    });
  }
}


document.getElementById('moduleTabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-module]');
  if (!tab || !isModuleId(tab.dataset.module)) return;
  selectModule(tab.dataset.module);
});

document.getElementById('moduleTabs').addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const offset = event.key === 'ArrowRight' ? 1 : -1;
  const currentIndex = MODULE_IDS.indexOf(activeModule);
  const nextId = MODULE_IDS[(currentIndex + offset + MODULE_IDS.length) % MODULE_IDS.length];
  selectModule(nextId);
  tabs.find((tab) => tab.dataset.module === nextId)?.focus();
});

window.addEventListener('keydown', (event) => {
  if (!event.ctrlKey && !event.metaKey) return;
  const index = Number(event.key) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= MODULE_IDS.length) return;
  event.preventDefault();
  selectModule(MODULE_IDS[index]);
});

retryButton.addEventListener('click', () => {
  beginNavigation(activeModule, true);
});

function openPanelFallback() {
  try {
    chrome.tabs.create({ url: chrome.runtime.getURL('ui/panel.html') });
  } catch (_error) {
    window.open('panel.html', '_blank');
  }
}

/* 被嵌入的模块想关弹窗时（02/04/05 的“保存后自动关闭”）会发这个消息 */
window.addEventListener('message', (event) => {
  if (frames.ownsMessage(event) && event.data && event.data.type === 'fb:close') {
    window.close();
  }
});

openPanelButton.addEventListener('click', () => {
  if (!chrome.sidePanel || typeof chrome.sidePanel.open !== 'function') {
    openPanelFallback();
    return;
  }

  chrome.windows.getCurrent((currentWindow) => {
    if (chrome.runtime.lastError || !Number.isInteger(currentWindow?.id)) {
      openPanelFallback();
      return;
    }
    Promise.resolve(chrome.sidePanel.open({ windowId: currentWindow.id })).catch(openPanelFallback);
  });
});

/* 关于页：走 tabs.create 而不是在弹窗里再叠一层 iframe。
   弹窗一失焦就关，装不下介绍页；而且关于页需要在侧边栏拖宽时也好看，
   单独一个标签页才是它该待的地方。 */
const openAboutButton = document.getElementById('openAbout');

function openAbout() {
  const url = chrome.runtime.getURL('ui/about.html');
  try {
    chrome.tabs.create({ url: url });
  } catch (_error) {
    window.open(url, '_blank');
  }
}

openAboutButton.addEventListener('click', openAbout);

chrome.storage.local.get(STORAGE_KEY, (result) => {
  if (chrome.runtime.lastError) {
    selectModule(DEFAULT_MODULE, false);
    return;
  }
  selectModule(result?.[STORAGE_KEY], false);
});
