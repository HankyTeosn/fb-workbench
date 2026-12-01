/* ui/download-hub.js：把「素材 / 视频 / 下载中心」三页收在一个标签下。

   这层最容易出错的不是切换本身，是两件边角：
   1) 同页重复点不该把 iframe 重新 load 一遍（会丢掉另一个子页正在跑的队列）；
   2) 老存档里存的 ui.hub 值是脏的（手改过、上一个版本残留）时不能什么都不显示。
   还有一处跨层协作：04 的「下载中心」按钮以前会去开侧边栏，在合并页里必须就地切页。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HUB = fs.readFileSync(path.join(ROOT, 'ui', 'download-hub.js'), 'utf8');
const SHELL = fs.readFileSync(path.join(ROOT, 'ui', 'shell.js'), 'utf8');
const PANEL = fs.readFileSync(path.join(ROOT, 'ui', 'panel.js'), 'utf8');
const M04 = fs.readFileSync(path.join(ROOT, '04', 'popup.js'), 'utf8');

const fails = [];
process.on('exit', () => {
  if (fails.length) {
    console.log('  ✗ ' + fails.length + ' 条失败');
    process.exitCode = 1;
  }
});
let n = 0;
function ok(label, cond, got) {
  n++;
  if (cond) console.log('  ✓ ' + label);
  else {
    fails.push(label);
    console.log('  ✗ ' + label + (got === undefined ? '' : ' → ' + JSON.stringify(got)));
  }
}
function eq(label, a, b) {
  ok(label + (a === b ? '' : '：期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)), a === b, a);
}

function sliceFn(src, sig) {
  const i = src.indexOf(sig);
  if (i < 0) throw new Error('找不到：' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k++) {
    if (src[k] === '{') { depth++; started = true; } else if (src[k] === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('括号没配平：' + sig);
}
function sliceConst(src, head, tail) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('找不到：' + head);
  const j = src.indexOf(tail, i);
  if (j < 0) throw new Error('找不到结尾：' + tail);
  return src.slice(i, j + tail.length);
}

const C_HUBS = sliceConst(HUB, 'const HUBS = Object.freeze({', '\n});');
const C_IDS = 'const HUB_IDS = Object.freeze(Object.keys(HUBS));';
const C_DEFAULT = "const DEFAULT_HUB = 'm03';";
const C_KEY = "const STORAGE_KEY = 'ui.hub';";
const FN_IS = sliceFn(HUB, 'function isHubId(value) {');
const FN_TABS = sliceFn(HUB, 'function updateTabs(hubId) {');
const FN_SHOW = sliceFn(HUB, 'function showHub(value, persist = true) {');

const BODY =
  'var HUBS = __HUBS;\n' +
  'var HUB_IDS = __IDS;\n' +
  'var DEFAULT_HUB = __DEFAULT;\n' +
  'var STORAGE_KEY = __KEY;\n' +
  'var tabs = __tabs;\n' +
  'var frames = __frames;\n' +
  'var chrome = __chrome;\n' +
  'var activeHub = "";\n' +
  FN_IS + '\n' + FN_TABS + '\n' + FN_SHOW + '\n' +
  'return { isHubId, updateTabs, showHub, getActive: () => activeHub };';

function mkTab(id) {
  const set = new Set();
  return {
    dataset: { hub: id },
    tabIndex: -1,
    attrs: {},
    classList: {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, on) => { if (on) set.add(c); else set.delete(c); },
      _set: set,
    },
    setAttribute(k, v) { this.attrs[k] = v; },
  };
}

/* 用真实常量建沙箱，但 tabs/frames/chrome 由调用方给 */
const MODULES = new Function(C_HUBS + '\n' + C_IDS + '\nreturn { HUBS, HUB_IDS };')();
const DEFAULTS = new Function(C_DEFAULT + '\n' + C_KEY + '\nreturn { DEFAULT_HUB, STORAGE_KEY };')();

function boot(opts) {
  const o = opts || {};
  const els = { tabs: o.tabs || MODULES.HUB_IDS.map(mkTab) };
  const calls = { show: [], stores: [], gets: [] };
  const frames = {
    active: 'active' in o ? o.active : false,
    show(...a) { calls.show.push(a); },
  };
  const chrome = {
    storage: {
      local: {
        set(v, cb) { calls.stores.push(v); if (o.storeThrows) throw new Error('没有 storage'); if (cb) cb(); },
        get(k, cb) { calls.gets.push(k); if (cb) cb({}); },
      },
    },
  };
  const fn = new Function('__HUBS', '__IDS', '__DEFAULT', '__KEY', '__tabs', '__frames', '__chrome', BODY);
  const mod = fn(MODULES.HUBS, MODULES.HUB_IDS, DEFAULTS.DEFAULT_HUB, DEFAULTS.STORAGE_KEY,
    els.tabs, frames, chrome);
  return { mod, els, calls, frames };
}

console.log('[0] 子页表');
eq('三个子页', MODULES.HUB_IDS.length, 3);
eq('顺序：素材打头', MODULES.HUB_IDS[0], 'm03');
eq('第二个是视频', MODULES.HUB_IDS[1], 'm04');
eq('第三个是下载中心', MODULES.HUB_IDS[2], 'center');
eq('默认停在素材', DEFAULTS.DEFAULT_HUB, 'm03');
eq('存盘键名', DEFAULTS.STORAGE_KEY, 'ui.hub');
eq('素材指向 03 弹窗', MODULES.HUBS.m03.src, '../03/popup.html');
eq('视频指向 04 弹窗', MODULES.HUBS.m04.src, '../04/popup.html');
eq('中心指向 04 center', MODULES.HUBS.center.src, '../04/center.html');

console.log('\n[1] isHubId');
{
  const b = boot();
  ok('认得 m03', b.mod.isHubId('m03') === true);
  ok('认得 center', b.mod.isHubId('center') === true);
  ok('不认 m01（那是主标签）', b.mod.isHubId('m01') === false);
  ok('不认空串', b.mod.isHubId('') === false);
  ok('不认 null', b.mod.isHubId(null) === false);
  ok('不认数字', b.mod.isHubId(3) === false);
  /* 原型链上的名字不能被当子页 id —— 否则 frames.show(函数, undefined) 会崩 */
  ok('不认 toString', b.mod.isHubId('toString') === false);
  ok('不认 __proto__', b.mod.isHubId('__proto__') === false);
}

console.log('\n[2] updateTabs');
{
  const b = boot();
  b.mod.updateTabs('m04');
  const v = b.els.tabs.find((t) => t.dataset.hub === 'm04');
  const s = b.els.tabs.find((t) => t.dataset.hub === 'm03');
  ok('视频加 active', v.classList.contains('active'));
  ok('素材摘掉 active', !s.classList.contains('active'));
  eq('视频 aria-selected', v.attrs['aria-selected'], 'true');
  eq('素材 aria-selected', s.attrs['aria-selected'], 'false');
  eq('视频可聚焦', v.tabIndex, 0);
  eq('素材不可聚焦', s.tabIndex, -1);
}

console.log('\n[3] showHub 切页');
{
  const b = boot();
  b.mod.showHub('m04');
  eq('activeHub 跟着变', b.mod.getActive(), 'm04');
  eq('show 调一次', b.calls.show.length, 1);
  eq('show 的 src', b.calls.show[0][0], '../04/popup.html');
  eq('show 的 title', b.calls.show[0][1], '视频下载');
  eq('落盘记的是子页', b.calls.stores[0]['ui.hub'], 'm04');
}

console.log('\n[3b] 同一个子页再点一次不重载 iframe');
{
  const b = boot();
  b.mod.showHub('m04');
  /* 真机上第一次 show 之后 frames.active 就是这个 iframe 了；
     桩里得手动置上，否则测的是「iframe 还没建好」那条路，不是重复点这条路。 */
  b.frames.active = { fake: 'frame' };
  b.mod.showHub('m04');
  /* 重载会丢掉那个子页正在跑的下载队列，用户看到的是「我把进度点没了」 */
  eq('只 show 了一次', b.calls.show.length, 1);
  eq('activeHub 不变', b.mod.getActive(), 'm04');
}

console.log('\n[4] 脏值回落默认，不是空白');
{
  const b = boot();
  b.mod.showHub('m99');
  eq('认不出的回落到素材', b.mod.getActive(), 'm03');
  eq('仍然 show 了一次（不是什么都不显示）', b.calls.show.length, 1);
  eq('show 的是素材页', b.calls.show[0][0], '../03/popup.html');

  const c = boot();
  c.mod.showHub(null);
  eq('null 也回落', c.mod.getActive(), 'm03');

  const d = boot();
  d.mod.showHub('m04', false);
  eq('persist=false 时不写盘', d.calls.stores.length, 0);
  eq('但照样切页', d.calls.show.length, 1);
}

console.log('\n[5] storage 不能用也不能卡住切换');
{
  const b = boot({ storeThrows: true });
  let threw = null;
  try { b.mod.showHub('center'); } catch (e) { threw = e; }
  ok('不抛出去', threw === null, threw && threw.message);
  eq('页还是切了', b.mod.getActive(), 'center');
  eq('show 也调了', b.calls.show.length, 1);
}

console.log('\n[6] 守护：合并页两头都接得上');
{
  const HTML = fs.readFileSync(path.join(ROOT, 'ui', 'download-hub.html'), 'utf8');
  eq('HTML 里有三个 sub-tab', (HTML.match(/data-hub="/g) || []).length, 3);
  ok('HTML 里有素材按钮', /data-hub="m03"[^>]*>素材</.test(HTML));
  ok('HTML 里有视频按钮', /data-hub="m04"[^>]*>视频</.test(HTML));
  ok('HTML 里有下载按钮', /data-hub="center"[^>]*>下载</.test(HTML));
  ok('HTML 载入了 frame-host', /src="frame-host\.js"/.test(HTML));

  /* 主标签两处（弹窗 shell + 侧边栏 panel）都必须指向同一个合并页，
     不然会出现「弹窗里合并了、侧边栏里没合并」的分裂。 */
  ok('shell 的 hub 指向合并页', /hub: \{ src: 'download-hub\.html', title: '下载' \}/.test(SHELL));
  ok('panel 的 hub 指向合并页', /hub: \{ src: 'download-hub\.html', title: '下载' \}/.test(PANEL));
  ok('shell 把三个老 id 映射到 hub',
    /LEGACY_MODULE_ALIAS[\s\S]{0,120}m03: 'hub'[\s\S]{0,80}m04: 'hub'[\s\S]{0,80}center: 'hub'/.test(SHELL));
  ok('panel 的 openCenter 消息落到 hub', /'fb:openCenter': 'hub'/.test(PANEL));

  /* 04 的「下载中心」按钮：嵌在合并页里要就地切页，不能把侧边栏叫出来 */
  ok('hub 对外暴露 __fbHubGo', /window\.__fbHubGo = function \(id\) \{/.test(HUB));
  ok('04 的 openCenter 先试 __fbHubGo', /typeof window\.parent\.__fbHubGo === 'function'/.test(M04));
  ok('__fbHubGo 在前，侧边栏在后',
    M04.indexOf('__fbHubGo') < M04.indexOf('chrome.sidePanel.open'));
  ok('fb:close 往上传一层', /window\.parent\.postMessage\(\{ type: 'fb:close' \}, '\*'\)/.test(HUB));
}

console.log('\n✓ 下载合并页全部通过（' + n + ' 项）');
