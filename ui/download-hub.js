'use strict';

/* 「素材 / 视频 / 下载」三页合到一个标签下面，靠这一层 sub-tab 切换。

   为什么不把三页真的拼成一页：03/popup.js、04/popup.js、04/center.js 各自有一整套
   绑定和回归测试，拼页要动它们全家（id 冲突、CSS 互相覆盖、测试全得改）。
   这里只做「外壳 + 按需换 src」，三页一行不动，各自的测试照跑。

   为什么是同一个 iframe 换 src 而不是三个常驻：三页都带着自己的轮询/定时器，
   常驻等于一开工作台就起三套后台活动，而用户同一时刻只看得到其中一个。
   frame-host 会按 url 缓存 iframe，所以来回切不会重新加载，状态还在。 */

const HUBS = Object.freeze({
  m03: { src: '../03/popup.html', title: '素材下载' },
  m04: { src: '../04/popup.html', title: '视频下载' },
  center: { src: '../04/center.html', title: '下载中心' }
});
const HUB_IDS = Object.freeze(Object.keys(HUBS));
const DEFAULT_HUB = 'm03';
const STORAGE_KEY = 'ui.hub';

const tabs = Array.from(document.querySelectorAll('[data-hub]'));
const host = document.querySelector('.hub-frame-host');

/* 加载骨架屏归外面那层管（shell 自己的 loading 层），这里不需要再画一个：
   两层骨架叠在一起会闪两下，看着像卡了。 */
const frames = new window.FBFrameHost(host, 'hubFrame', function () {});

let activeHub = '';

function isHubId(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HUBS, value);
}

function updateTabs(hubId) {
  for (const tab of tabs) {
    const on = tab.dataset.hub === hubId;
    tab.classList.toggle('active', on);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
}

function showHub(value, persist = true) {
  const hubId = isHubId(value) ? value : DEFAULT_HUB;
  if (hubId === activeHub && frames.active) {
    updateTabs(hubId);
    return;
  }
  activeHub = hubId;
  updateTabs(hubId);
  frames.show(HUBS[hubId].src, HUBS[hubId].title);
  if (persist) {
    try {
      chrome.storage.local.set({ [STORAGE_KEY]: hubId }, () => {
        void chrome.runtime.lastError;
      });
    } catch (_error) { /* 没有 storage 也不影响切换 */ }
  }
}

document.getElementById('hubTabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-hub]');
  if (!tab || !isHubId(tab.dataset.hub)) return;
  showHub(tab.dataset.hub);
});

document.getElementById('hubTabs').addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const offset = event.key === 'ArrowRight' ? 1 : -1;
  const index = HUB_IDS.indexOf(activeHub);
  const next = HUB_IDS[(index + offset + HUB_IDS.length) % HUB_IDS.length];
  showHub(next);
  tabs.find((tab) => tab.dataset.hub === next)?.focus();
});

/* 子页想「跳到下载中心」时叫这个（04/popup.js 的 openCenter 会先试它）。
   在合并页里点下载中心，应该是就地切一下子页；
   原来它会去 open 侧边栏，等于把用户从正在看的页面里拽走。 */
window.__fbHubGo = function (id) {
  showHub(id);
};

/* 子页（04 的「保存后自动关闭」）想让窗口关掉时会发 fb:close。
   它现在在第二层 iframe 里，消息只会到这一层 —— 得由我们往上传，
   否则 shell 的 frames.ownsMessage 永远等不到这个事件。 */
window.addEventListener('message', (event) => {
  if (!frames.ownsMessage(event)) return;
  if (!event.data || event.data.type !== 'fb:close') return;
  try {
    window.parent.postMessage({ type: 'fb:close' }, '*');
  } catch (_error) { /* 没有父窗口就什么都不做 */ }
});

/* 记住上次停在哪个子页。读不到就用默认的「素材」——
   读不到不该变成「什么都不显示」。 */
try {
  chrome.storage.local.get(STORAGE_KEY, (result) => {
    if (chrome.runtime.lastError) {
      showHub(DEFAULT_HUB, false);
      return;
    }
    showHub(result?.[STORAGE_KEY], false);
  });
} catch (_error) {
  showHub(DEFAULT_HUB, false);
}
