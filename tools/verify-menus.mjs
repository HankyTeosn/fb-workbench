/* bg/03.js / bg/04.js / bg/05.js 的右键菜单注册
 *
 *   buildMenus —— 把自己那几条菜单建出来（走 FB.menus，先删自己的 id 再建）
 *
 * 这条链路错了，用户右键根本看不到入口，而且不会报错：
 *   - 菜单 id 跟 MENU_IDS 对不上 → 自愈逻辑（ensureMenus）永远认为菜单缺失，
 *     每分钟重建一次，菜单顺序一直在跳
 *   - contexts 少写了 video → 视频上右键看不到「下载此视频」，那正是主要用法
 *   - 建菜单时没吞 lastError → 重复 id 会在 SW 里抛未捕获错误
 *   - 两个模块的 id 撞车 → 后装的把先装的整条菜单顶掉（这正是改用 FB.menus 的原因）
 *
 * m03（素材下载）原来一条菜单都没注册，在 adsmanager 上右键图片什么也看不到，
 * 这条也钉在这里：它的两条菜单必须真的建出来，且 id 与另两个模块不撞。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC03 = fs.readFileSync(path.join(ROOT, 'bg', '03.js'), 'utf8');
const SRC04 = fs.readFileSync(path.join(ROOT, 'bg', '04.js'), 'utf8');
const SRC05 = fs.readFileSync(path.join(ROOT, 'bg', '05.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
  console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail));
}
function check(name, got, want) {
  const same = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
    }
    return false;
  };
  if (same(got, want)) { pass++; console.log('  ✓ ' + name); return; }
  fails.push(name);
  console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got));
}

function sliceFn(src, sig) {
  const at = src.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = src.indexOf('{', at);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return src.slice(at, i) + '\n';
}
function sliceConst(src, name) {
  const at = src.indexOf('var ' + name + ' =') >= 0 ? src.indexOf('var ' + name + ' =') : src.indexOf('const ' + name + ' =');
  if (at < 0) throw new Error('找不到常量：' + name);
  /* 值可能是数组字面量，要配平方括号；只取到 `];` 或行尾 */
  const semi = src.indexOf(';\n', at);
  return src.slice(at, semi + 2) + '\n';
}

/* ---------- 沙箱：FB.menus 与 chrome.contextMenus 都是外部边界，桩掉 ---------- */
function boot03() {
  const created = [];
  const removed = [];
  const menusCalls = [];
  const body = [
    sliceConst(SRC03, 'MENU_IDS'),
    sliceConst(SRC03, 'MENU_DEFS'),
    sliceFn(SRC03, 'function buildMenus('),
  ].join('\n');
  const api = new Function(
    'FB', 'chrome',
    body + '\nreturn { buildMenus, MENU_IDS, MENU_DEFS };'
  )(
    {
      menus: (id, ids, build) => {
        menusCalls.push({ id: id, ids: (ids || []).slice() });
        build();
      },
      menuExists: () => {},
      onMenus: () => {},
    },
    {
      contextMenus: {
        create: (props, cb) => { created.push(props); if (cb) cb(); },
        remove: (id, cb) => { removed.push(id); if (cb) cb(); },
      },
      runtime: { lastError: null },
    }
  );
  return { api, created, removed, menusCalls };
}

function boot04() {
  const created = [];
  const removed = [];
  const menusCalls = [];
  const body = [
    sliceConst(SRC04, 'MENU_IDS'),
    sliceFn(SRC04, 'function buildMenus('),
  ].join('\n');
  const api = new Function(
    'FB', 'chrome',
    body + '\nreturn { buildMenus, MENU_IDS };'
  )(
    {
      menus: (id, ids, build) => {
        menusCalls.push({ id: id, ids: (ids || []).slice() });
        build();
      },
      menuExists: () => {},
      onMenus: () => {},
    },
    {
      contextMenus: {
        create: (props, cb) => { created.push(props); if (cb) cb(); },
        remove: (id, cb) => { removed.push(id); if (cb) cb(); },
      },
      runtime: { lastError: null },
    }
  );
  return { api, created, removed, menusCalls };
}

function boot05() {
  const created = [];
  const removed = [];
  const menusCalls = [];
  const body = [
    sliceConst(SRC05, 'TM_MENUS'),
    sliceFn(SRC05, 'function buildMenus('),
  ].join('\n');
  const api = new Function(
    'FB', 'chrome',
    body + '\nreturn { buildMenus, TM_MENUS };'
  )(
    {
      menus: (id, ids, build) => {
        menusCalls.push({ id: id, ids: (ids || []).slice() });
        build();
      },
      menuExists: () => {},
      onMenus: () => {},
    },
    {
      contextMenus: {
        create: (props, cb) => { created.push(props); if (cb) cb(); },
        remove: (id, cb) => { removed.push(id); if (cb) cb(); },
      },
      runtime: { lastError: null },
    }
  );
  return { api, created, removed, menusCalls };
}

/* ================= [0] m03 素材下载 ================= */
console.log('\n[0] m03 素材下载菜单');
{
  const { api, created, menusCalls } = boot03();
  api.buildMenus();

  check('[0] 走 FB.menus 报的是 m03', menusCalls.length, 1);
  check('[0] 模块号正确', menusCalls[0].id, 'm03');
  check('[0] 交给 FB.menus 的 id 与 MENU_IDS 一致', menusCalls[0].ids, ['fbadl-grab', 'fbadl-open']);

  check('[0] 建了两条菜单', created.length, 2);
  check('[0] 第一条是存素材', created[0].id, 'fbadl-grab');
  check('[0] 标题带「素材下载」前缀', /^素材下载：/.test(created[0].title), true);
  /* 图片是主战场：adsmanager 上右键的就是素材图，少写 image 这条菜单等于没加 */
  check('[0] 存素材菜单要出现在 image 上', created[0].contexts.indexOf('image') >= 0, true);
  check('[0] 也要出现在 video / audio / link 上',
    ['video', 'audio', 'link'].every((c) => created[0].contexts.indexOf(c) >= 0), true);

  check('[0] 第二条是打开面板', created[1].id, 'fbadl-open');
  check('[0] 标题带「素材下载」前缀', /^素材下载：/.test(created[1].title), true);
  /* 在素材图上右键时，「存这一张」和「打开面板看队列」都是会想到的动作。
     面板如果只挂 page，用户得先挪到空白处右键。 */
  check('[0] 打开面板挂在 page 上，也在 image 上',
    created[1].contexts.indexOf('page') >= 0 && created[1].contexts.indexOf('image') >= 0, true);

  ok('[0] 建菜单时吞掉 lastError', /void chrome\.runtime\.lastError/.test(SRC03));
  ok('[0] 两个监听里都调了 buildMenus', (SRC03.match(/buildMenus\(\)/g) || []).length >= 3);
}

/* ================= [0b] m03 右键点击之后 ================= */
/* 菜单建出来只是第一步：点下去得真能入队，路径断了用户看到的是「点了没反应」。 */
console.log('\n[0b] m03 右键点击之后');
{
  /* 把 onClicked 的回调捞出来单独跑。它依赖的东西全在这一段里：
     load / enqueueItems / newItem / notify / queue / openPanel。
     不切真 load（它要读 chrome.storage），换成「已加载完」的空函数。 */
  const body = [
    'var queue = [];',
    'var settings = {};',
    'function persist() {}',
    'function pump() {}',
    'function load() { return Promise.resolve(); }',
    /* newItem 里会按地址推清晰度（decodeEfg），少了它整段 ReferenceError；
       推不出来就回落「视频」，不影响这里要验的入队行为。 */
    sliceConst(SRC03, 'QUALITY_MAP'),
    sliceFn(SRC03, 'function decodeEfg('),
    sliceFn(SRC03, 'function newItem('),
    sliceFn(SRC03, 'function enqueueItems('),
    sliceFn(SRC03, 'function notify('),
    sliceFn(SRC03, 'async function openPanel('),
    'return { enqueueItems, newItem, notify, openPanel, getQueue: function () { return queue; } };',
  ].join('\n');

  const mk = (opts) => {
    const o = opts || {};
    const created = [];
    const sessionWrites = [];
    const localWrites = [];
    const tabsCreated = [];
    let sideOpened = 0;
    const openedWith = [];
    const chrome = {
      notifications: { create: (props, cb) => { created.push(props); if (cb) cb(); } },
      storage: {
        session: { set: async (v) => { sessionWrites.push(v); } },
        local: { set: async (v) => { localWrites.push(v); } },
      },
      tabs: {
        query: async () => [{ id: 7, windowId: 42, title: '广告管理' }],
        create: (v) => { tabsCreated.push(v); },
      },
      sidePanel: {
        open: async (arg) => {
          if (o.sidePanelFails) throw new Error('没有 side panel 权限');
          sideOpened++;
          openedWith.push(arg);
          if (o.onOpen) o.onOpen(arg);
        },
      },
      runtime: { lastError: null, getURL: (p2) => 'chrome-extension://abc/' + p2 },
    };
    const mod = new Function('chrome', body)(chrome);
    return { mod, created, sessionWrites, localWrites, tabsCreated, openedWith, get sideOpened() { return sideOpened; } };
  };

  /* 用户右键一张素材图 —— 这是 adsmanager 上最常见的那一下 */
  {
    const b = mk();
    const added = b.mod.enqueueItems([{ url: 'https://scontent.xx.fbcdn.net/v/t45/a.jpg', page: '广告管理', quality: '图片' }], 7);
    check('[0b] 存的是一条', added, 1);
    check('[0b] 队列里有一条', b.mod.getQueue().length, 1);
    check('[0b] 记下了来源标签页', b.mod.getQueue()[0].tabId, 7);
    check('[0b] 记下了页面标题', b.mod.getQueue()[0].page, '广告管理');
    check('[0b] 扩展名留空交给落盘时推', b.mod.getQueue()[0].ext, '');
    check('[0b] 状态是 pending', b.mod.getQueue()[0].state, 'pending');
  }

  /* 非 http(s) 的一律不收：data: / blob: / chrome-extension: 都下不了 */
  {
    const b = mk();
    check('[0b] data: 不收', b.mod.enqueueItems([{ url: 'data:image/png;base64,AAA' }], 1), 0);
    check('[0b] blob: 不收', b.mod.enqueueItems([{ url: 'blob:https://x/y' }], 1), 0);
    check('[0b] 空数组不收', b.mod.enqueueItems([], 1), 0);
    check('[0b] 不是数组也不收', b.mod.enqueueItems(null, 1), 0);
    check('[0b] 队列还是空的', b.mod.getQueue().length, 0);
  }

  /* 批量：编号要连续，不能每条都从 1 开始 */
  {
    const b = mk();
    b.mod.enqueueItems([{ url: 'https://a/1.jpg' }, { url: 'https://a/2.jpg' }], 3);
    b.mod.enqueueItems([{ url: 'https://a/3.jpg' }], 3);
    check('[0b] 三条的 seq 连续', b.mod.getQueue().map((x) => x.seq).join(','), '1,2,3');
  }

  /* openPanel：两处存储都要写，然后开侧边栏 */
  {
    const b = mk();
    await b.mod.openPanel();
    check('[0b] 写了 pendingPanel', b.sessionWrites[0]['ui.pendingPanel'], 'hub');
    check('[0b] 也写了 ui.hub（不然 hub 会停在别的子页）', b.localWrites[0]['ui.hub'], 'm03');
    check('[0b] 侧边栏开了', b.sideOpened, 1);
    /* openPanel 必须把 windowId 传下去：不传的话 Chrome 开在「最后聚焦的窗口」，
       用户从 A 窗口点的右键，侧边栏弹到 B 窗口去，看着就是「点了没反应」。 */
    check('[0b] 开的是当前窗口', b.openedWith[0] && b.openedWith[0].windowId, 42);
  }

  /* 侧边栏开不了（权限被收 / 旧 Chrome）：退回开标签页，不能什么都不做 */
  {
    const b = mk({ sidePanelFails: true });
    await b.mod.openPanel();
    check('[0b] 开不了就退回标签页', b.tabsCreated.length, 1);
    check('[0b] 开的是 panel.html', b.tabsCreated[0].url, 'chrome-extension://abc/ui/panel.html');
  }

  /* 通知本身失败（系统关了通知）：不影响入队这件事 */
  {
    const b = mk();
    b.created.length = 0;
    let threw = null;
    try { b.mod.notify('标题', '内容'); } catch (e) { threw = e; }
    ok('[0b] 通知不抛', threw === null, threw && threw.message);
    check('[0b] 通知带标题', b.created[0].title, '标题');
    check('[0b] 通知带内容', b.created[0].message, '内容');
    check('[0b] 通知用扩展图标', b.created[0].iconUrl, 'icons/icon128.png');
  }

  /* 源码守护：点击回调必须真的把两条菜单都接上 */
  ok('[0b] onClicked 认 fbadl-open', /info\.menuItemId === 'fbadl-open'/.test(SRC03));
  ok('[0b] onClicked 认 fbadl-grab', /info\.menuItemId !== 'fbadl-grab'/.test(SRC03));
  /* 图片右键给 srcUrl，链接右键给 linkUrl，两个都要收 */
  ok('[0b] 素材地址取 srcUrl 或 linkUrl', /info\.srcUrl \|\| info\.linkUrl/.test(SRC03));
  /* 拿不到地址时必须说一声，不能静默失败 */
  ok('[0b] 没地址会提示而不是静默', /notify\('这条不能直接存'/.test(SRC03));
}

/* ================= [1] m04 通用视频下载 ================= */
console.log('\n[1] m04 下载器菜单');
{
  const { api, created, menusCalls } = boot04();
  api.buildMenus();

  check('[1] 走 FB.menus 报的是 m04', menusCalls.length, 1);
  check('[1] 模块号正确', menusCalls[0].id, 'm04');
  check('[1] 交给 FB.menus 的 id 与 MENU_IDS 一致', menusCalls[0].ids, ['fbvd-download', 'fbvd-scan']);

  check('[1] 建了两条菜单', created.length, 2);
  check('[1] 第一条是下载', created[0].id, 'fbvd-download');
  check('[1] 标题是「下载此视频」', created[0].title, '下载此视频');
  /* video 是主要用法：少了它，在视频上右键就看不到这一条 */
  check('[1] 下载菜单要出现在 video 上', created[0].contexts.indexOf('video') >= 0, true);
  check('[1] 也要出现在 audio / page / frame / link 上',
    ['audio', 'page', 'frame', 'link'].every((c) => created[0].contexts.indexOf(c) >= 0), true);

  check('[1] 第二条是扫描', created[1].id, 'fbvd-scan');
  check('[1] 标题是「扫描本页视频…」', created[1].title, '扫描本页视频…');
  /* 扫描是整页动作，挂在具体元素上没意义 */
  check('[1] 扫描只挂在 page 上', created[1].contexts, ['page']);

  /* 关闭回调里要吞 lastError：重复 id 会在 SW 里抛未捕获错误 */
  ok('[1] 建菜单时吞掉 lastError', /void chrome\.runtime\.lastError/.test(SRC04));
}

console.log('\n[1b] 三个模块的菜单 id 不能撞车');
{
  /* FB.menus 只删自己的 id。id 撞了的话，后建的会把先建的顶掉，
     而且两边都以为自己建好了，自愈也发现不了。 */
  const a = boot04();
  const b = boot05();
  const c = boot03();
  const idsA = a.api.MENU_IDS;
  const idsB = b.api.TM_MENUS.map((m) => m[0]);
  const idsC = c.api.MENU_IDS;
  check('[1b] m04 与 m05 的菜单 id 没有重叠', idsA.filter((x) => idsB.indexOf(x) >= 0), []);
  check('[1b] m03 与 m04 的菜单 id 没有重叠', idsC.filter((x) => idsA.indexOf(x) >= 0), []);
  check('[1b] m03 与 m05 的菜单 id 没有重叠', idsC.filter((x) => idsB.indexOf(x) >= 0), []);
  /* 三个模块的 id 前缀各走一套：fbadl- / fbvd- / tm-。
     新加菜单时前缀混了，就说明有人的 id 是抄来的。 */
  check('[1b] m03 的 id 都带 fbadl- 前缀', idsC.every((x) => /^fbadl-/.test(x)), true);
}

/* ================= [2] m05 标签管家 ================= */
console.log('\n[2] m05 标签管家菜单');
{
  const { api, created, menusCalls } = boot05();
  api.buildMenus();

  const want = [
    ['tm-protect', '保护此标签（不回收）', ['page', 'tab']],
    ['tm-freeze', '挂起此标签（释放内存，点开重新加载）', ['page', 'tab']],
    ['tm-sweep', '立即回收非活动标签', ['page', 'action']],
  ];
  check('[2] 走 FB.menus 报的是 m05', menusCalls[0].id, 'm05');
  check('[2] 交给 FB.menus 的 id 是 TM_MENUS 那几条',
    menusCalls[0].ids, want.map((m) => m[0]));
  check('[2] 建了三条菜单', created.length, 3);
  want.forEach((w, i) => {
    check('[2] 第 ' + (i + 1) + ' 条 id 与标题', [created[i].id, created[i].title], [w[0], w[1]]);
    check('[2] 第 ' + (i + 1) + ' 条 contexts', created[i].contexts, w[2]);
  });
  ok('[2] 建菜单时吞掉 lastError', /void chrome\.runtime\.lastError/.test(SRC05));
}

console.log('\n[2b] 三个模块的自愈都挂上了');
{
  /* 菜单会被 AdsPower 認證器那类扩展 removeAll 清掉，而它不通知任何人。
     每个模块都必须把自己那份自愈函数交给 FB.onMenus，否则菜单永远回不来。 */
  ok('[2b] m03 挂了 onMenus', /FB\.onMenus\(ensureMenus\)/.test(SRC03));
  ok('[2b] m04 挂了 onMenus', /FB\.onMenus\(ensureMenus\)/.test(SRC04));
  ok('[2b] m05 挂了 onMenus', /FB\.onMenus\(ensureMenus\)/.test(SRC05));
}

console.log('');
if (fails.length) {
  console.log('✗ ' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✓ 右键菜单注册全部通过（' + pass + ' 项）');
