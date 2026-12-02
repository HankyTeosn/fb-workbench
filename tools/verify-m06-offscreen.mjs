#!/usr/bin/env node
/* 第五步：把上户执行体搬进离屏文档。
 *
 * 这件事的全部意义只有一句：建广告不再需要「Ads Manager 页签」。
 * 有了 OAuth 长期令牌之后，请求不绑 cookie，页面就是纯粹的多余环节；
 * 唯一还需要页面的理由，是 content script 得有个地方跑。离屏文档就是那个地方。
 *
 * 这个脚本守三件事：
 *   1. bg 侧能把离屏文档建起来，且不会跟下载那边抢（Chrome 只允许一个）；
 *   2. popup 侧只在「有令牌 + 离屏可用」时才改走那条路，否则老老实实回老路；
 *   3. ping 永远走页签——它问的是「页签停在哪个户」，问离屏文档永远空。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BG = fs.readFileSync(path.join(ROOT, 'bg/06.js'), 'utf8');
const POPUP = fs.readFileSync(path.join(ROOT, '06/popup.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(ROOT, '06/content.js'), 'utf8');
const OFFHTML = fs.readFileSync(path.join(ROOT, 'io/off.html'), 'utf8');

let assertions = 0;
let failures = 0;
function check(name, ok, detail) {
  assertions++;
  if (ok) {
    console.log('  ✓ ' + name);
  } else {
    failures++;
    console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail));
  }
}

/* 按花括号配平切一个函数。用 indexOf('\n  }') 那种找结尾的写法，
   一旦函数体里有嵌套块就会切多或切少——这台仓库里已经踩过一次。 */
function sliceFn(src, head) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('切不到：' + head);
  let d = 0;
  let started = false;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === '{') { d++; started = true; }
    else if (ch === '}') {
      d--;
      if (started && d === 0) return src.slice(i, j + 1);
    }
  }
  throw new Error('花括号没配平：' + head);
}

/* ---------------- 1. bg 侧：ensureOpsOffscreen ---------------- */
console.log('[1] bg 侧把离屏文档建起来');
const SRC_OFF = sliceFn(BG, 'async function ensureOpsOffscreen() {');
{
  const mk = (opts) => {
    const calls = { has: 0, create: [] };
    const chrome = {};
    if (opts.offscreen !== false) {
      chrome.offscreen = {
        hasDocument: async () => { calls.has++; return !!opts.has; },
        createDocument: async (o) => {
          calls.create.push(o);
          if (opts.createThrows) throw new Error('建不了');
        },
      };
    }
    return { chrome, calls };
  };
  const run = (s) => new Function('chrome', SRC_OFF + '\nreturn ensureOpsOffscreen;')(s.chrome)();

  const noApi = mk({ offscreen: false });
  const r1 = await run(noApi);
  check('Chrome 没有 offscreen 接口 → 明确报不支持', r1.ok === false && r1.code === 'NO_OFFSCREEN', JSON.stringify(r1));

  const already = mk({ has: true });
  const r2 = await run(already);
  check('文档已经在了 → 直接复用', r2.ok === true && r2.reused === true, JSON.stringify(r2));
  check('复用时不再 createDocument（Chrome 只允许一个，重复建会抛）',
    already.calls.create.length === 0, String(already.calls.create.length));
  check('复用也回了 url，调用方不必自己拼路径', r2.url === 'io/off.html', String(r2.url));

  const fresh = mk({ has: false });
  const r3 = await run(fresh);
  check('没有就建一个', r3.ok === true && r3.reused === false, JSON.stringify(r3));
  check('建的是同一个 io/off.html（跟下载共用，不另起一份）',
    fresh.calls.create.length === 1 && fresh.calls.create[0].url === 'io/off.html',
    JSON.stringify(fresh.calls.create[0]));

  const boom = mk({ has: false, createThrows: true });
  const r4 = await run(boom);
  check('建不起来 → 返回失败而不是抛出去', r4.ok === false && /建不了/.test(r4.error), JSON.stringify(r4));
}

/* ---------------- 2. popup 侧：ensureOpsHost ---------------- */
console.log('[2] popup 侧决定走哪条路');
const SRC_HOST = 'let opsHostOk = 0;\n'
  + sliceFn(POPUP, 'function opsHostReply(r) {') + '\n'
  + sliceFn(POPUP, 'async function ensureOpsHost() {');

function hostSandbox(opts) {
  const calls = { oauth: 0, msg: [] };
  const body = SRC_HOST + '\nreturn { ensureOpsHost, opsHostReply, peek: function () { return opsHostOk; } };';
  const f = new Function('oauthReady', 'chrome', 'FBKit', body);
  const chromeStub = {
    runtime: {
      sendMessage: async (m) => {
        calls.msg.push(m);
        if (opts.throws) throw new Error('连不上');
        return opts.reply;
      },
    },
  };
  /* popup.js 里这一句从 chrome.runtime.sendMessage 换成了 FBKit.sendBg
     （shared/js/messaging.js:65）：原来那条路没有超时，离屏文档被回收时消息
     石沉大海，面板会一直停在「读取令牌中…」。换完之后这里必须也把 FBKit
     摆进沙箱，否则 ensureOpsHost 直接炸在 FBKit 未定义上。
     桩只负责把消息转给同一个 sendMessage，两条调用路径就都还被覆盖着；
     超时与重试是 messaging.js 自己的事，由它的测试管。 */
  const mod = f(
    async () => { calls.oauth++; return !!opts.oauth; },
    chromeStub,
    { sendBg: (m) => chromeStub.runtime.sendMessage(m) }
  );
  return { mod, calls };
}

{
  const s = hostSandbox({ oauth: false, reply: { ok: true } });
  const r = await s.mod.ensureOpsHost();
  check('没令牌 → 不走离屏', r === false, String(r));
  check('没令牌时连问都不问一句（省一次消息往返）', s.calls.msg.length === 0, String(s.calls.msg.length));
}

{
  const s = hostSandbox({ oauth: true, reply: { ok: true, url: 'io/off.html', reused: false } });
  const r = await s.mod.ensureOpsHost();
  check('有令牌 + 离屏建得起来 → 走离屏', r === true, String(r));
  check('问的是 bg 的 ensureOps', s.calls.msg.length === 1 && s.calls.msg[0].type === 'ensureOps',
    JSON.stringify(s.calls.msg[0]));
  await s.mod.ensureOpsHost();
  check('第二次不再问（缓存住了）', s.calls.msg.length === 1, String(s.calls.msg.length));
  check('缓存值是「可用」', s.mod.peek() === 1, String(s.mod.peek()));
}

{
  /* 离屏文档里那份 content.js 会抢答同一条消息（chrome.runtime.sendMessage 是广播），
     它回的是 { ok: true, result: { error: '未知指令：ensureOps' } } —— 外层 ok 为真。
     旧判据 `(r && r.ok)` 会把这种抢答当成功，于是 opsHostOk 永远是 1，
     「后台到底建没建离屏文档」这件事两边永远对不上。这里守的就是这条。 */
  const s = hostSandbox({ oauth: true, reply: { ok: true, result: { error: '未知指令：ensureOps' } } });
  const r = await s.mod.ensureOpsHost();
  check('离屏那份 content.js 抢答（外层 ok 真、里面是「未知指令」）→ 不认', r === false, String(r));
  check('抢答也缓存成「不可用」，不反复问', s.mod.peek() === -1, String(s.mod.peek()));
  check('opsHostReply 只认带 url 的那种回包',
    s.mod.opsHostReply({ ok: true, url: 'io/off.html' }) === true
    && s.mod.opsHostReply({ ok: true, result: { error: '未知指令：ensureOps' } }) === false
    && s.mod.opsHostReply({ ok: true }) === false,
    'url=/result=/空');
}

{
  const s = hostSandbox({ oauth: true, reply: { ok: true } });
  const r = await s.mod.ensureOpsHost();
  check('ok 为真但没有 url（后台回得不明不白）→ 也不认', r === false, String(r));
}

{
  const s = hostSandbox({ oauth: true, reply: { ok: false } });
  const r = await s.mod.ensureOpsHost();
  check('有令牌但离屏建不起来 → 回老路', r === false, String(r));
  await s.mod.ensureOpsHost();
  check('失败也缓存，不反复试', s.calls.msg.length === 1, String(s.calls.msg.length));
  check('缓存值是「不可用」', s.mod.peek() === -1, String(s.mod.peek()));
}

{
  const s = hostSandbox({ oauth: true, throws: true });
  const r = await s.mod.ensureOpsHost();
  check('消息发不出去也当成不可用，不抛给界面', r === false, String(r));
  check('异常同样缓存', s.mod.peek() === -1, String(s.mod.peek()));
}

/* ---------------- 2b. 换过令牌要让执行体重新读 ----------------
   授权卡绿了、顶部还写着「未拿到令牌」，就是这里没做：执行体那边
   readOauthRecord 有 20 秒缓存、tokenCache 认了就一直认，光写 storage 不通知它，
   它在那 20 秒里继续用旧结论。 */
console.log('[2b] 换过令牌就通知执行体重读');
{
  const SRC_DROP = sliceFn(POPUP, 'async function dropTokenCache() {');
  const mk = (opts) => {
    const hits = { off: 0, tab: 0, order: [], timeouts: [] };
    const kit = {
      sendBg: async (m, o) => {
        hits.off++;
        hits.order.push('offscreen:' + m.type);
        hits.timeouts.push(o && o.timeout);
        if (opts.offThrows) throw new Error('离屏没起来');
        return { ok: true };
      },
      /* 页签那条也走 FBKit.sendTab（不是裸 chrome.tabs.sendMessage）：
         裸调没有超时兜底，离屏那次要是有个 60 秒，页签这边就是干等。 */
      sendTab: async (id, m, o) => {
        hits.tab++;
        hits.order.push('tab:' + m.type);
        hits.timeouts.push(o && o.timeout);
        if (opts.tabThrows) throw new Error('页签没应答');
        return { ok: true };
      },
    };
    const chromeStub = {
      tabs: {
        sendMessage: async (id, m) => {
          hits.tab++;
          hits.order.push('tab:' + m.type);
          if (opts.tabThrows) throw new Error('页签没应答');
          return { ok: true };
        },
      },
    };
    const mod = new Function('FBKit', 'chrome', 'findWorker', SRC_DROP + '\nreturn { dropTokenCache };')(
      kit, chromeStub, async () => opts.tabId === undefined ? 7 : opts.tabId
    );
    return { mod, hits };
  };

  {
    const s = mk({});
    await s.mod.dropTokenCache();
    check('[2b] 两侧都通知到', s.hits.off === 1 && s.hits.tab === 1, JSON.stringify(s.hits));
    check('[2b] 用的是 dropOauth 指令', s.hits.order.every((x) => x.endsWith(':dropOauth')), JSON.stringify(s.hits.order));
    check('[2b] 离屏那条走 m06o 前缀（bg 不会抢答）',
      /__m: 'm06o', type: 'dropOauth'/.test(SRC_DROP), '');
    /* 「顺手清个缓存」不该按 60 秒兜底等着：离屏被回收时那条消息本来就
       等不到回包，等满 60 秒用户就站在那儿看标题不变。 */
    check('[2b] 两侧都用短超时（不按 60 秒默认值干等）',
      s.hits.timeouts.length === 2 && s.hits.timeouts.every((t) => t === 3000),
      JSON.stringify(s.hits.timeouts));
  }
  {
    /* 一侧不在不该把另一侧带下水：离屏没起来的时候页签那边照样要清 */
    const s = mk({ offThrows: true });
    let threw = false;
    try { await s.mod.dropTokenCache(); } catch (e) { threw = true; }
    check('[2b] 离屏那侧抛错也继续通知页签', s.hits.tab === 1, JSON.stringify(s.hits));
    check('[2b] 两侧都失败也不冒给界面', threw === false, String(threw));
  }
  {
    /* 两侧是并行的：离屏那条还没回包时，页签那条就该已经发出去了。
       串行的话，离屏一挂（被回收、或者 3 秒超时）用户就要多等一轮，
       而这两条消息互相不依赖，谁快谁慢都不影响结果。 */
    const seen = { tabStartedWhileOffPending: false };
    let releaseOff = null;
    const kit = {
      sendBg: () => new Promise((res) => { releaseOff = () => res({ ok: true }); }),
      sendTab: async () => { seen.tabStartedWhileOffPending = !!releaseOff; return { ok: true }; },
    };
    const mod = new Function('FBKit', 'chrome', 'findWorker', SRC_DROP + '\nreturn { dropTokenCache };')(
      kit, { tabs: { sendMessage: async () => ({ ok: true }) } }, async () => 7
    );
    const p = mod.dropTokenCache();
    await new Promise((r) => setTimeout(r, 0));
    check('[2b] 两侧同时发，不排着队等', seen.tabStartedWhileOffPending === true, JSON.stringify(seen));
    releaseOff();
    await p;
  }
  {
    const s = mk({ tabThrows: true });
    check('[2b] 页签那侧抛错不冒给界面', await s.mod.dropTokenCache().then(() => 'ok', () => 'boom'), 'ok');
  }
  {
    const s = mk({ tabId: 0 });
    await s.mod.dropTokenCache();
    check('[2b] 没有页签就不去碰页签', s.hits.off === 1 && s.hits.tab === 0, JSON.stringify(s.hits));
  }
}

/* ---------------- 3. call() 的分流 ---------------- */
console.log('[3] call() 怎么分流');
{
  const SRC_CALL = sliceFn(POPUP, 'async function call(payload) {');
  check('ping 明确排除在离屏之外',
    /payload\.type !== 'ping' && \(await ensureOpsHost\(\)\)/.test(SRC_CALL), '');
  check('离屏路径用 m06o 前缀（bg 只认 m06，不会抢答）',
    /__m: 'm06o'/.test(SRC_CALL), '');
  check('通道断了（抛异常 / 没应答）→ 降级去页签', /if \(boom \|\| !r\) \{\s*\n\s*opsHostOk = -1;/.test(SRC_CALL), '');
  check('业务错误（返回 ok:false 带 code）不重试，原样抛给上层',
    /if \(!r\.ok\) \{ const e = new Error\(r\.error \|\| '调用失败'\); e\.code = r\.code; throw e; \}/.test(SRC_CALL), '');
  check('回落路径还在（没令牌的用户功能不降级）',
    /chrome\.tabs\.sendMessage\(id, Object\.assign\(\{ __m: 'm06' \}, payload\)\)/.test(SRC_CALL), '');
  /* 离屏那条路必须经 FBKit.sendBg：直接打 chrome.runtime.sendMessage 的话
     没有超时，离屏文档被回收时这条消息永远不回，面板就一直转圈。 */
  check('离屏路径走 FBKit.sendBg（自带超时与 NO_BG 归一）',
    /await FBKit\.sendBg\(Object\.assign\(\{ __m: 'm06o' \}, payload\),/.test(SRC_CALL)
    && !/chrome\.runtime\.sendMessage/.test(SRC_CALL), '');
  check('ensureOpsHost 也走 FBKit.sendBg',
    /await FBKit\.sendBg\(\{ __m: 'm06', type: 'ensureOps' \}\)/.test(SRC_HOST)
    && !/chrome\.runtime\.sendMessage/.test(SRC_HOST), '');
}


/* ---------------- 3b. 真跑一遍 call() ---------------- */
console.log('[3b] 离屏断了会真的退到页签');
{
  const SRC_CALL_RUN = 'let rebuildTabId = 0;\nlet opsHostOk = 1;\n'
    + sliceFn(POPUP, 'async function call(payload) {')
    + '\nreturn { call: call, peek: function () { return opsHostOk; } };';

  const mk = (opts) => {
    const hits = { offscreen: 0, tab: 0 };
    const chromeStub = {
      runtime: {
        sendMessage: async () => {
          hits.offscreen++;
          if (opts.offThrows) throw new Error('Receiving end does not exist');
          return opts.offReply;
        },
      },
      tabs: {
        sendMessage: async (id, m) => {
          hits.tab++;
          return { ok: true, result: { via: 'tab', type: m.type } };
        },
      },
    };
    const mod = new Function('ensureOpsHost', 'chrome', 'findWorker', 'FBKit', SRC_CALL_RUN)(
      async () => opts.host !== false,
      chromeStub,
      async () => 7,
      { sendBg: (m) => chromeStub.runtime.sendMessage(m) }
    );
    return { mod, hits };
  };

  const ok = mk({ offReply: { ok: true, result: { via: 'offscreen' } } });
  const r1 = await ok.mod.call({ type: 'accounts' });
  check('离屏活着 → 只发给离屏，页签一次都不碰',
    ok.hits.offscreen === 1 && ok.hits.tab === 0 && r1.via === 'offscreen',
    JSON.stringify({ hits: ok.hits, r1: r1 }));

  for (const [label, cfg] of [
    ['抛异常（离屏文档被回收）', { offThrows: true }],
    ['返回空（没人应答）', { offReply: null }],
  ]) {
    const s = mk(cfg);
    const r = await s.mod.call({ type: 'accounts' });
    check(label + ' → 降级页签并拿到结果', s.hits.tab === 1 && r.via === 'tab',
      JSON.stringify({ hits: s.hits, r: r }));
    check(label + ' → 缓存改成不可用，后面不再陪它失败', s.mod.peek() === -1, String(s.mod.peek()));
  }

  const kit = mk({ offReply: { ok: false, error: '共享消息层没加载（重载扩展）', code: 'NO_KIT' } });
  const rk = await kit.mod.call({ type: 'accounts' });
  check('NO_KIT（离屏宿主没搭全）→ 也降级页签，不当成业务失败',
    kit.hits.tab === 1 && rk.via === 'tab', JSON.stringify({ hits: kit.hits, r: rk }));
  check('NO_KIT 之后缓存改成不可用', kit.mod.peek() === -1, String(kit.mod.peek()));

  const biz = mk({ offReply: { ok: false, error: '令牌过期', code: 'TOKEN' } });
  let caught = null;
  try { await biz.mod.call({ type: 'accounts' }); } catch (e) { caught = e; }
  check('业务错误原样抛，不去页签瞎试', !!caught && caught.code === 'TOKEN',
    JSON.stringify({ caught: caught && caught.message, hits: biz.hits }));
  check('业务错误不改缓存（离屏本身是好的）', biz.mod.peek() === 1, String(biz.mod.peek()));

  const noHost = mk({ host: false });
  const r5 = await noHost.mod.call({ type: 'accounts' });
  check('离屏不可用 → 直接走页签', noHost.hits.offscreen === 0 && noHost.hits.tab === 1 && r5.via === 'tab',
    JSON.stringify(noHost.hits));

  const ping = mk({ offReply: { ok: true, result: { via: 'offscreen' } } });
  const r6 = await ping.mod.call({ type: 'ping' });
  check('ping 永远走页签（它问的是页签停在哪个户）',
    ping.hits.offscreen === 0 && ping.hits.tab === 1 && r6.via === 'tab', JSON.stringify(ping.hits));
}

/* ---------------- 4. 两端接得上 ---------------- */
console.log('[4] 两端接线');
check('io/off.html 真的挂了 content.js（否则离屏里没人应答）',
  /\.\.\/06\/content\.js/.test(OFFHTML), '');
/* 顺序也要对：messaging 提供 FBKit.sendBg，module-06 提供 __m 模块号，
   content.js 一加载就开始用它们。漏一个 → 每条请求回 NO_KIT，
   界面表现成「未拿到令牌」「共享消息层没加载」，看着像没登录，其实是宿主没搭全。 */
check('FBKit 两个共享库在 content.js 之前加载，且顺序正确',
  /\.\.\/shared\/js\/messaging\.js[\s\S]*?\.\.\/shared\/js\/module-06\.js[\s\S]*?\.\.\/06\/content\.js/.test(OFFHTML), '');
check('content.js 的请求确实要经 FBKit.sendBg（漏加载就 NO_KIT）',
  /self\.FBKit\.sendBg/.test(CONTENT) && /NO_KIT/.test(CONTENT), '');
check('content.js 认 m06o 前缀',
  /msg\.__m !== 'm06' && msg\.__m !== 'm06o'/.test(CONTENT), '');
/* 反过来的那一半：popup 发给后台的 m06 也是广播，离屏那份 content.js 收得到。
   它要是拿 default 分支回一句「未知指令」，外层就被包成 ok:true，
   调用方以为成功、真正的接收方还没应答。所以它必须对这些指令让路。 */
check('content.js 对「只归后台」的指令不抢答（ensureOps 就是被这么盖掉的）',
  /BG_ONLY/.test(CONTENT) && /BG_ONLY\.test\(String\(msg\.type/.test(CONTENT), '');
check('让路清单里有 ensureOps / oauthToken / graph',
  ['ensureOps', 'oauthToken', 'graph', 'recoverVideo'].every(function (t) { return CONTENT.indexOf(t) >= 0; })
  && /const BG_ONLY = \/\^\(ensureOps\|oauthToken\|graph/.test(CONTENT), '');
check('让路只对 m06 生效，m06o（发给离屏自己的）照常应答',
  /msg\.__m === 'm06' && BG_ONLY\.test/.test(CONTENT), '');
/* 这条是护栏：BG_ONLY 是「这份交换机不管、让后台管」的清单，
   万一有人把本地已有的 case 名写进去，那条链就被自己在门口拦死了。
   popup 发 beginRebuild 时要先落到这里改名字转后台，拦了它整条重建哑掉，
   而且不会报错——只是永远等不到应答。所以直接拿源码里的 case 名去撞。 */
{
  const CASES = (CONTENT.match(/case\s+'([A-Za-z0-9_]+)'/g) || [])
    .map(function (s) { return s.replace(/^case\s+'|'$/g, ''); });
  /* 不能用 /\(([^)]+)\)\/$/ 去抠：清单里有嵌套分组 (Begin|Read|…)，
     第一个 ')' 就停，结果抠出 0 个名字——测试自己空转却报绿。
     改成按首尾标记切片，再按 '|' 拆、去掉内层括号。 */
  const BEG = "const BG_ONLY = /^(";
  const END = ')$/;';
  const i = CONTENT.indexOf(BEG);
  const j = i < 0 ? -1 : CONTENT.indexOf(END, i + BEG.length);
  const RAW = (i >= 0 && j > i) ? CONTENT.slice(i + BEG.length, j) : '';
  const NAMES = RAW.replace(/[()]/g, '').split('|').filter(Boolean);
  const hits = NAMES.filter(function (n) { return CASES.indexOf(n) >= 0; });
  check('让路清单里没有一个本地已有的 case（撞上就等于把那条链剁了）',
    CASES.length > 20 && NAMES.length > 0 && hits.length === 0,
    '本地 case ' + CASES.length + ' 个 / 让路 ' + NAMES.length + ' 个 / 撞车：' + (hits.join(',') || '无'));
}
check('删掉抢答就会被放行的那几个：ensureOps 确实不在本地 case 里',
  !/case\s+'ensureOps'/.test(CONTENT), '');
check('bg 把 ensureOps 分给了离屏构造函数',
  /msg\.type === 'ensureOps'\) return ensureOpsOffscreen\(\)/.test(BG), '');
check('批量建户在有令牌时跳过页签确认',
  /if \(!\(await oauthReady\(\)\)\) \{\s*\n\s*await ensureWorkerTab\(/.test(POPUP), '');
check('单户建的「页面账户」守卫在有令牌时也跳过',
  /if \(!opt\.act && !\(await oauthReady\(\)\)\) \{/.test(POPUP), '');
/* 有长期令牌 = 跟页签无关。这时候还去翻页面资源、翻不到就回「未拿到令牌」，
   界面就会一边显示「令牌有效」一边显示「未拿到令牌」——两个都是它自己说的。
   面板顶部那行状态和「诊断」都从这两个入口取数，所以两处都得先问长期令牌。 */
check('token 查询先认长期令牌（不再只看页面资源）',
  /case 'token': \{[\s\S]{0,1200}readOauthRecord\(false, !!msg\.fresh\)[\s\S]{0,400}hasToken: true, source: 'oauth'/.test(CONTENT), '');
/* 三种「没有」必须分开带回去：读不到（执行体没应答）/ 读到了但过期或被 190 判死 /
   确实没授权。混成一句的话，用户在离屏模式下会一直被叫去刷新 Ads Manager，
   而他真正缺的是一次授权。 */
check('token 查询把「读不到」和「没授权」分开带回去',
  /oauthKnown: !!oauthRecKnown[\s\S]{0,160}oauthStale: !!\(rec && rec\.token\)/.test(CONTENT), '');
/* 三处授权动作（新授权 / 粘贴 / 清除）都要通知执行体重读。
   少任何一处，都会出现「卡绿了、顶部还是未拿到令牌」那个自相矛盾的画面。 */
check('三处授权动作都通知执行体重读',
  (POPUP.match(/await dropTokenCache\(\);/g) || []).length >= 3, '');
check('授权后同步刷新顶部状态（不能只刷授权卡）',
  /await renderAuth\(\);\s*\n\s*\/\*[\s\S]{0,200}await refresh\(\);/.test(POPUP), '');
check('清除令牌后顶部也要跟着变',
  /toast\('本地令牌已清掉[^']*'[\s\S]{0,200}await refresh\(\);/.test(POPUP), '');
/* tokenCache 只缓存「页面扒来的」那一枚。长期令牌每次现读，
   否则换授权、清授权、被 190 判死之后都换不掉（codex 复现过）。 */
check('长期令牌不走 tokenCache 托底',
  /tokenCache\.source !== 'oauth'/.test(CONTENT), '');
/* 190 之后不能只清 tokenCache：storage 里那条还在，重读又把同一枚捞回来。
   而且必须传 **这次请求真正用过的那一枚**（api() 里的局部 token）——
   传 tokenCache.token 会在「请求在途、用户同时换了授权」时误杀新令牌，
   codex 用 Node VM 复现过这一点。 */
check('190 之后作废的是这次请求用过的那枚令牌（两处都是）',
  (CONTENT.match(/forgetOauthToken\(token\)/g) || []).length === 2, '');
check('死令牌存在但不再拿出来用',
  /if \(oauthDeadToken && String\(saved\.token\) === oauthDeadToken\) return '';/.test(CONTENT), '');
check('dropOauth 连死令牌一起清（用户重新授权就是重新判断）',
  /case 'dropOauth': \{[\s\S]{0,400}oauthDeadToken = '';/.test(CONTENT), '');
check('诊断把长期令牌排在第一档',
  /const viaOauth = await oauthToken\(\);[\s\S]{0,200}list\.push\(\{ token: viaOauth, source: 'oauth' \}\)/.test(CONTENT), '');

/* 离屏文档没有 chrome.storage（实测 Object.keys(chrome) 只有 csi/loadTimes/runtime）。
   在离屏里直接读 storage 一定失败 → 当成没令牌 → 抛 NO_TOKEN。
   所以读不到必须问后台。这一条是这一代最贵的 bug，别再退回去。 */
const BG06 = BG;
check('离屏文档没有 storage 时问后台要令牌',
  /if \(!rec && !localReadable\) \{[\s\S]{0,200}type: 'oauthToken'/.test(CONTENT), '');
check('后台代读令牌的指令存在',
  /msg\.type === 'oauthToken'\) return readOauthRecord\(\)/.test(BG06), '');
check('后台读的是同一份 local（m06.oauth）',
  /async function readOauthRecord\(\)[\s\S]{0,300}chrome\.storage\.local\.get\('m06\.oauth'\)/.test(BG06), '');
check('后台只回记录不判过期（判过期跟着用的地方走）',
  /if \(!saved \|\| !saved\.token\) return \{ ok: true, record: null \};[\s\S]{0,120}return \{ ok: true, record: saved \};/.test(BG06), '');

/* 离屏整条消息的默认上限是 60 秒。建一个系列要建 N 个广告组、每个组再建 N 个广告，
   单条 Graph 请求就 1.5 秒上下，60 秒根本不够——实测被掐断时执行体那边 88 秒才真建完，
   界面报「超时」而后台还在建，用户再点一次就是重复创建。长任务必须显式给宽上限。 */
check('建系列/开跑这类长任务不用默认 60 秒',
  /const LONG_TASK_MS = 30 \* 60 \* 1000;/.test(POPUP), '');
check('长任务清单里含 rebuildCampaign 与 beginRebuild',
  POPUP.indexOf('/^(rebuildCampaign|beginRebuild)$/') >= 0, '');
check('长任务把 timeout 传下去',
  /isLong \? \{ timeout: LONG_TASK_MS \} : undefined/.test(POPUP), '');
check('短指令仍走默认（不带 timeout，别把 30 分钟套给 ping/token）',
  /FBKit\.sendBg\(Object\.assign\(\{ __m: 'm06o' \}, payload\),/.test(POPUP), '');
/* 扫描也是长任务：429 个户挨个翻广告列表，实测十几分钟。挂 60 秒默认值的话
   界面报「后台响应超时」、执行体却还在扫，用户再点一次就是从头白扫。 */
check('scanRejected 也在长任务清单里',
  /payload\.type === 'scanRejected'/.test(POPUP), '');
/* 反过来也得钉住：别顺手把 ping/token 也划进长任务，那会让「没登录」这种
   立刻该报的错等满 30 分钟才浮出来。 */
check('长任务只放了建系列和扫描两种',
  /const isLong = isRebuildTask \|\| payload\.type === 'scanRejected';/.test(POPUP), '');

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 离屏执行体全部通过（${assertions} 项）`);
