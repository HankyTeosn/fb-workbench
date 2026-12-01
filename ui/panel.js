'use strict';

const PANELS = Object.freeze({
  exporter: { src: '../01/workbench.html', title: '导出器' },
  ops: { src: '../06/popup.html', title: '上户与巡检' },
  billing: { src: '../07/popup.html', title: '批量绑卡' },
  /* 下载中心 / 资料库素材 / 视频下载原来是三个平级面板，点的都是「下载」这一件事。
     合成一个 hub，三页在里面用 sub-tab 切（ui/download-hub.js，和弹窗那层共用）。 */
  hub: { src: 'download-hub.html', title: '下载' },
  columns: { src: '../02/popup.html', title: '列布局同步' },
  tabs: { src: '../05/popup.html', title: '标签管家' },
  /* 关于页放在侧边栏里是同一个文件，只是被 iframe 装进来。
     弹窗那边是另开标签页（弹窗太窄、失焦就关），两边指向同一份内容。 */
  about: { src: 'about.html', title: '关于' }
});
const PANEL_ORDER = Object.freeze(Object.keys(PANELS));
const MESSAGE_TARGETS = Object.freeze({
  'fb:openCenter': 'hub',
  'fb:openExporter': 'exporter',
  'fb:openOps': 'ops',
  'fb:openBilling': 'billing'
});

const panelHost = document.querySelector('.panel-frame-host');
const panelTabs = Array.from(document.querySelectorAll('[data-panel]'));
const panelLoading = document.getElementById('panelLoading');
const panelError = document.getElementById('panelError');

let activePanel = 'exporter';

function isPanelId(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PANELS, value);
}

function setPanelState(state) {
  panelLoading.classList.toggle('hidden', state !== 'loading');
  panelError.classList.toggle('hidden', state !== 'error');
}
const frames = new window.FBFrameHost(panelHost, 'panelFrame', setPanelState);

function updatePanelTabs(panelId) {
  for (const tab of panelTabs) {
    const selected = tab.dataset.panel === panelId;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
}

function showPanel(panelId) {
  if (!isPanelId(panelId)) return;

  const panel = PANELS[panelId];
  activePanel = panelId;
  updatePanelTabs(panelId);


  frames.show(panel.src, panel.title);
}

document.getElementById('panelTabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-panel]');
  if (!tab) return;
  showPanel(tab.dataset.panel);
});

document.getElementById('panelTabs').addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const at = PANEL_ORDER.indexOf(activePanel);
  const step = event.key === 'ArrowRight' ? 1 : -1;
  const nextId = PANEL_ORDER[(at + step + PANEL_ORDER.length) % PANEL_ORDER.length];
  showPanel(nextId);
  panelTabs.find((tab) => tab.dataset.panel === nextId)?.focus();
});

window.addEventListener('message', (event) => {
  if (!frames.ownsMessage(event)) return;
  const type = event.data && typeof event.data === 'object' ? event.data.type : null;
  const target = MESSAGE_TARGETS[type];
  if (target) showPanel(target);
});

showPanel('exporter');

/* 启动时无条件显示导出器，是为了「打开侧边栏」这个动作本身有个确定的落点。
   但别处会要求面板停在某个具体页上：右键「素材下载：打开素材面板」希望直接看到
   下载页，而不是再手点一次标签。
   所以要的东西走 session 而不是启动时发消息 —— sidePanel.open() 返回时这个页面
   可能还没加载完，那条消息会直接丢。用一次性的 session 标记，读完就删，
   免得下次手动打开侧边栏又被拽到下载页去。 */
const PENDING_PANEL_KEY = 'ui.pendingPanel';

/* 抽成函数是为了能测：这段是「读一次性的落盘标记」，错了只会表现成
   「右键打开面板却停在导出器」，肉眼看不出来是哪里坏的。 */
function applyPendingPanel() {
  try {
    chrome.storage.session.get(PENDING_PANEL_KEY, (result) => {
      const wanted = result && result[PENDING_PANEL_KEY];
      if (chrome.runtime.lastError || !isPanelId(wanted)) return;
      /* 读完就删：这是一次性指令，留着的话下次手动开侧边栏又会被拽到下载页 */
      chrome.storage.session.remove(PENDING_PANEL_KEY, () => { void chrome.runtime.lastError; });
      showPanel(wanted);
    });
  } catch (_error) { /* 没有 session 存储就停在导出器，不影响使用 */ }
}
applyPendingPanel();
