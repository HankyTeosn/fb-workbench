/* bg/core.js · 后台唯一那个消息监听器

   跑法：node tools/verify-bg-core.mjs

   这个文件只干一件事：决定一条消息该交给谁。
     - 带 __m 的按模块号分给 m03 / m04 / m05 / m06
     - 带 __t 的走模块自己的内部通道（离屏文档那种）
     - 两个都带时 **模块号优先** —— 反了就是内部通道把模块的请求抢走
     - 两个都不认识的，不回包（别的监听器可能还要处理）

   错了的症状是「某个模块偶尔没反应」，没有报错。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, 'bg', 'core.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

const tick = () => new Promise((r) => process.nextTick(r));

function load(opts) {
  const o = opts || {};
  const menusRemoved = [];
  const menusCreated = [];
  const logs = [];
  let listener = null;
  let panelBehavior = null;
  let guardAlarm = null;         // core.js 顶层建的那个闹钟
  let alarmListener = null;      // chrome.alarms.onAlarm
  let tabActivatedListener = null; // chrome.tabs.onActivated

  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { listener = fn; } },
      lastError: null,
    },
    /* core.js 在 SW 顶层就 create 了菜单守护闹钟，并在 onAlarm 里跑 FB.ensureMenus()。
       这里缺 alarms 会直接 TypeError，整个套件在加载期就死。 */
    alarms: {
      create: (name, info) => { guardAlarm = { name, info }; },
      onAlarm: { addListener: (fn) => { alarmListener = fn; } },
    },
    tabs: {
      onActivated: { addListener: (fn) => { tabActivatedListener = fn; } },
    },
    downloads: {
      download: (arg, cb) => {
        o.onDownload && o.onDownload(arg);
        o.downloadFails
          ? (chrome.runtime.lastError = { message: 'DOWNLOAD_NOT_ALLOWED' }, cb(undefined))
          : cb(o.downloadId === undefined ? 42 : o.downloadId);
        chrome.runtime.lastError = null;
      },
    },
    contextMenus: {
      remove: (id, cb) => {
        menusRemoved.push(id);
        if (o.removeThrows && id === o.removeThrows) throw new Error('remove 挂了');
        o.removeFails && id === o.removeFails
          ? (chrome.runtime.lastError = { message: 'Cannot find menu item' }, cb())
          : cb();
        chrome.runtime.lastError = null;
      },
      create: (arg) => menusCreated.push(arg),
    },
    sidePanel: {
      setPanelBehavior: (arg) => {
        panelBehavior = arg;
        return { catch: () => {} };
      },
    },
  };

  const win = {};
  const fn = new Function('self', 'chrome', 'console', 'importScripts', SRC);
  fn(
    win,
    chrome,
    {
      error: (...a) => logs.push(a.join(' ')),
      log: () => {},
      warn: () => {},
    },
    () => { /* importScripts 不去真的加载模块 */ }
  );

  return {
    FB: win.FB,
    listener: () => listener,
    menusRemoved,
    menusCreated,
    logs,
    panelBehavior: () => panelBehavior,
    guardAlarm: () => guardAlarm,
    fireAlarm: (name) => alarmListener && alarmListener({ name }),
    fireTabActivated: () => tabActivatedListener && tabActivatedListener({ tabId: 1 }),
  };
}

/* 发一条消息，拿到「回包 / 没回包 / 同步还是异步」 */
function send(env, msg, sender) {
  const calls = [];
  let returned;
  const isAsync = (() => {
    returned = env.listener()(msg, sender || {}, (r) => calls.push(r));
    return returned === true;
  })();
  return {
    isAsync,
    returned,
    calls,
    /* 等异步回包落地 */
    async settle() {
      for (let i = 0; i < 5 && !calls.length; i++) await tick();
      return calls[0];
    },
  };
}

console.log('[1] reg / key / onInternal 的参数校验');
{
  const env = load();
  check('FB 挂到 self 上', !!env.FB, '');
  check('默认 VERSION 是 1.0.0', env.FB.VERSION === '1.0.0', env.FB.VERSION);
  check('key 加模块前缀', env.FB.key('m03', 'settings') === 'm03.settings', env.FB.key('m03', 'settings'));
  check('key 对别的名字也一样', env.FB.key('m06', 'rebuild') === 'm06.rebuild', env.FB.key('m06', 'rebuild'));

  env.FB.reg('m03', () => 'ok');
  check('合法模块号能注册', env.FB.handlers.has('m03'), '');
  env.FB.reg('foo', () => 'x');
  check('不合法模块号不注册', !env.FB.handlers.has('foo'), '');
  env.FB.reg('m04', 'not a function');
  check('处理函数不是函数不注册', !env.FB.handlers.has('m04'), '');
  check('两种非法都打了 console.error', env.logs.length === 2, String(env.logs.length));

  env.FB.onInternal('t1', () => 1);
  check('内部通道能注册', env.FB.handlers.size === 1, String(env.FB.handlers.size));
}

console.log('[2] 消息按 __m 分给对应模块');
{
  const env = load();
  env.FB.reg('m03', (msg) => ({ from: 'm03', type: msg.type }));
  env.FB.reg('m04', (msg) => ({ from: 'm04', type: msg.type }));
  const r = send(env, { __m: 'm03', type: 'enqueue' });
  check('m03 的 enqueue 给 m03', r.calls[0] && r.calls[0].from === 'm03', JSON.stringify(r.calls[0]));
  check('同步返回时回包且 return false', r.isAsync === false, String(r.isAsync));

  const r2 = send(env, { __m: 'm04', type: 'enqueue' });
  check('同一个 type 给 m04 时不被 m03 抢走', r2.calls[0] && r2.calls[0].from === 'm04', JSON.stringify(r2.calls[0]));
}

console.log('[3] 没有模块号的走内部通道');
{
  const env = load();
  env.FB.reg('m03', () => 'module');
  env.FB.onInternal('m04.offscreen', () => 'internal');
  const r = send(env, { __t: 'm04.offscreen', type: 'stream' });
  check('__t 走内部通道', r.calls[0] === 'internal', JSON.stringify(r.calls[0]));

  const r2 = send(env, { __m: 'm03', __t: 'm04.offscreen' });
  check('两个都带时模块号优先', r2.calls[0] === 'module', JSON.stringify(r2.calls[0]));
}

console.log('[4] 认不出的消息不回包（别的监听器还要处理）');
{
  const env = load();
  env.FB.reg('m03', () => 'x');
  const r = send(env, { type: 'nothing' });
  check('什么号都没有 → 不接管', r.isAsync === false && r.calls.length === 0, String(r.calls.length));

  const r2 = send(env, { __m: 'm99' });
  check('模块号没注册 → 不接管', r2.calls.length === 0, String(r2.calls.length));

  const r3 = send(env, { __t: 'unknown' });
  check('内部通道号没注册 → 不接管', r3.calls.length === 0, String(r3.calls.length));

  const r4 = send(env, null);
  check('null 消息不炸也不接管', r4.calls.length === 0, String(r4.calls.length));
}

console.log('[5] handler 抛错要转成 ok:false');
{
  const env = load();
  env.FB.reg('m03', () => { throw new Error('模块里炸了'); });
  const r = send(env, { __m: 'm03' });
  check('同步抛错回 ok:false', r.calls[0] && r.calls[0].ok === false, JSON.stringify(r.calls[0]));
  check('错误文案带出来', /模块里炸了/.test(r.calls[0].error), r.calls[0].error);
  check('抛错时 return false（不占用通道）', r.isAsync === false, String(r.isAsync));
}

console.log('[6] handler 返回 Promise');
{
  const env = load();
  env.FB.reg('m03', async () => ({ ok: true, value: 7 }));
  const r = send(env, { __m: 'm03' });
  check('异步 handler 要 return true 保持通道', r.isAsync === true, String(r.isAsync));
  const out = await r.settle();
  check('resolve 的值原样回包', out && out.value === 7, JSON.stringify(out));

  const env2 = load();
  env2.FB.reg('m03', async () => { throw new Error('异步炸了'); });
  const r2 = send(env2, { __m: 'm03' });
  const out2 = await r2.settle();
  check('reject 转成 ok:false', out2 && out2.ok === false, JSON.stringify(out2));
  check('reject 文案带出来', /异步炸了/.test(out2.error), out2.error);

  const env3 = load();
  env3.FB.reg('m03', async () => undefined);
  const r3 = send(env3, { __m: 'm03' });
  const out3 = await r3.settle();
  check('异步给 undefined 补 ok:true', out3 && out3.ok === true, JSON.stringify(out3));

  const env4 = load();
  env4.FB.reg('m03', () => undefined);
  const r4 = send(env4, { __m: 'm03' });
  check('同步给 undefined 也补 ok:true', r4.calls[0] && r4.calls[0].ok === true, JSON.stringify(r4.calls[0]));
}

console.log('[7] sender 要原样交给模块');
{
  const env = load();
  let got = null;
  env.FB.reg('m06', (msg, sender) => { got = sender; return { ok: true }; });
  const s = { tab: { id: 99 }, url: 'https://adsmanager.facebook.com/x' };
  send(env, { __m: 'm06', type: 'ping' }, s);
  check('sender 原样传入', got === s, JSON.stringify(got));
}

console.log('[8] fb.downloadData 内部通道');
{
  let arg = null;
  const env = load({ onDownload: (a) => { arg = a; } });
  const r = send(env, { __t: 'fb.downloadData', dataUrl: 'data:text/csv;base64,AAAA', filename: 'a/b:c*.xlsx' });
  check('这条要 return true（异步回包）', r.isAsync === true, String(r.isAsync));
  check('交给 chrome.downloads', !!arg, '');
  check('文件名里的路径符号被换掉', arg.filename === 'a_b_c_.xlsx', arg.filename);
  check('saveAs 关着', arg.saveAs === false, String(arg.saveAs));
  check('重名时改名字而不是覆盖', arg.conflictAction === 'uniquify', arg.conflictAction);
  check('回包带下载 id', r.calls[0] && r.calls[0].ok === true && r.calls[0].id === 42, JSON.stringify(r.calls[0]));

  const env2 = load({ downloadFails: true });
  const r2 = send(env2, { __t: 'fb.downloadData', dataUrl: 'data:,', filename: 'x.csv' });
  check('下载失败回 ok:false', r2.calls[0] && r2.calls[0].ok === false, JSON.stringify(r2.calls[0]));
  check('失败也带原因', /DOWNLOAD_NOT_ALLOWED/.test(r2.calls[0].error), r2.calls[0].error);

  const env3 = load();
  env3.FB.reg('m03', () => ({ from: 'm03' }));
  const r3 = send(env3, { __m: 'm03', __t: 'fb.downloadData', dataUrl: 'data:,', filename: 'x' });
  check('downloadData 走在自己那条上，不被 __m 分走', r3.calls[0] && r3.calls[0].ok === true, JSON.stringify(r3.calls[0]));
}

console.log('[9] menus 只动自己的那几条');
{
  const env = load();
  let built = 0;
  env.FB.menus('m04', ['fbvd-download', 'fbvd-scan'], () => { built++; });
  check('两条菜单都先删', env.menusRemoved.length === 2, JSON.stringify(env.menusRemoved));
  check('删完之后才创建一次', built === 1, String(built));

  const env2 = load();
  let built2 = 0;
  env2.FB.menus('m05', [], () => { built2++; });
  check('没有要删的也照样创建', built2 === 1, String(built2));

  const env3 = load({ removeFails: 'fbvd-scan' });
  let built3 = 0;
  env3.FB.menus('m04', ['fbvd-download', 'fbvd-scan'], () => { built3++; });
  check('某条删不掉（lastError）也继续', built3 === 1, String(built3));
}

console.log('[10] 侧边栏行为关掉');
{
  const env = load();
  check('不把图标点击设成开侧边栏', env.panelBehavior() && env.panelBehavior().openPanelOnActionClick === false, JSON.stringify(env.panelBehavior()));
}

console.log('[11] 源码守护');
{
  check('只注册一个 onMessage 监听器', (SRC.match(/onMessage\.addListener/g) || []).length === 1, String((SRC.match(/onMessage\.addListener/g) || []).length));
  check('downloadData 在模块路由之前', SRC.indexOf("msg.__t === 'fb.downloadData'") < SRC.indexOf('if (id && handlers.has(id))'), '');
  check('模块号优先于内部通道（else if (!id)）', /if \(id && handlers\.has\(id\)\)[\s\S]{0,120}else if \(!id\)/.test(SRC), '');
  check('认不出就 return false 不接管', /if \(!handler\) return false;/.test(SRC), '');
  /* importScripts 的顺序有意义：06-video.js 是 06 的辅助脚本，必须排在 06.js 前面，
     否则 06.js 一加载就去摸 FB.m06RecoverVideo 会是 undefined。
     所以这里钉的是「五个都在、且 06-video 在 06 之前」，不是把字面量抄一遍。 */
  check('五个模块的顺序导入', (() => {
    const m = /importScripts\(([^)]*)\)/.exec(SRC);
    if (!m) return false;
    const files = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    const want = ['/bg/03.js', '/bg/04.js', '/bg/05.js', '/bg/06-video.js', '/bg/06.js'];
    if (files.length !== want.length) return false;
    if (!want.every((f) => files.indexOf(f) >= 0)) return false;
    return files.indexOf('/bg/06-video.js') < files.indexOf('/bg/06.js');
  })(), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 后台路由全部通过（${assertions} 项）`);
