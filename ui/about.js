'use strict';

/* 关于页：只做两件事——把版本号换成真的、让仓库链接真的能点开。

   版本号不写死在 HTML 里等谁记得改：这里读 manifest 覆盖显示，
   和 shared/js/ui.js 的 stampVersions() 同一个思路。HTML 里那份字面量
   是给 tools/check.mjs 与 bump-version.mjs 用的，两边一起改才对。 */

/* 版本号以 manifest 为准。拿不到 manifest（比如这页被当成普通网页打开）
   就什么都不动，留着 HTML 里那份字面量——宁可显示一个可能过时的数字，
   也不要把它清空。 */
function stampVersion() {
  var el = document.getElementById('verLine');
  if (!el) return;
  try {
    var ver = chrome.runtime.getManifest().version;
    if (ver) el.textContent = 'v' + ver;
  } catch (_error) { /* 不是扩展环境，留字面量 */ }
}

/* 扩展页里 <a target="_blank"> 点不动（弹窗一失焦就关了），
   所以仓库链接走 chrome.tabs.create。没有 tabs API 时退回普通跳转。 */
function openRepo(link) {
  var url = link.getAttribute('href');
  if (!url) return;
  try {
    chrome.tabs.create({ url: url });
  } catch (_error) {
    window.open(url, '_blank', 'noopener');
  }
}

function wireRepoLink() {
  var link = document.getElementById('repoLink');
  if (!link) return;
  link.addEventListener('click', function (event) {
    event.preventDefault();
    openRepo(link);
  });
}

stampVersion();
wireRepoLink();
