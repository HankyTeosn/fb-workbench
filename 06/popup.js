/* 06 · 上户与巡检
   界面只做三件事：挑账户、看清单、下指令。
   真正的 Graph 请求跑在 Ads Manager 那个标签页里（06/content.js），因为令牌只在那儿。 */
(() => {
  const $ = (id) => document.getElementById(id);
  const WORKER_URLS = [
    'https://adsmanager.facebook.com/adsmanager/*',
    'https://business.facebook.com/*',
    'https://www.facebook.com/adsmanager/*',
  ];

  let workerTabId = 0;
  let accounts = [];
  let items = [];
  let currentRunId = '';
  let lastFails = [];
  /* 忽略名单：Graph 删不掉的广告（帖子/创意已失效），扫描时不再列出来 */
  let ignored = new Set();
  const IGNORE_KEY = 'm06.ignored';
  const BLOCK_KEY = 'm06.blocked';
  const NO_BLOCK_WARN_KEY = 'm06.noBlockWarn';
  const FRESH_BUILD_KEY = 'm06.freshBuild';
  // 实测零间隔连建 20 个系列均为 HTTP 200，配额始终 1%，estimated_time_to_regain_access 始终为 0。
  // 这里只留 5 分钟用于提示刚记下的错误，Meta 的恢复时刻由接口结果决定。
  const BLOCK_COOLDOWN_MS = 5 * 60 * 1000;
  let selected = new Set();
  let currentAct = '';        /* 当前 Ads Manager 打开的户（地址栏 act=…） */
  let advertiserAct = '';
  let importInfo = { srcAct: '', ids: [], names: {} };
let importPlan = null;
  let rebuildBusy = false;
  /* 批量建到多个户时，每户都会问一遍确认；批量模式下统一按「是」走，
     但只对「这户上次被限流 / 续建 / 开始建 N 个系列」这类，不放过真错误。 */
  let batchQuiet = false;
  let batchStop = false;
  function confirmAsk(msg) { return batchQuiet ? true : confirm(msg); }
  /* 撞 368 时的那一问。它不走 confirmAsk——批量模式下 confirmAsk 一律返回 true，
     而这一问恰恰是批量里唯一必须问人的地方：368 是账户级的，撞上了要么换户、
     要么等，两条路都该由用户定。
     默认答案选「不继续」：不问清楚就往下撞，只会让恢复更慢，
     而「继续」本来也不亏——存档留着，恢复后随时续建。
     环境里没有 confirm（单测的 vm）就当用户说「停」，那是安全的那一边。 */
  /* 撞了 368 的那一户，存档要真的留着。但存档是单份的（`m06.rebuild`），
     批量继续建下一户时 `bg/06.js` 的 rebuildBegin 会拿新存档整个覆盖它——
     那么「这一户的存档留着，之后能续建」就是一句假话。
     所以继续之前先把它停靠到按户分开的键上，回到这一户时再接回来。 */
  const PARK_KEY = 'm06.rebuild.parked:';
  /* 停靠键按「纯数字户号」统一。
     批量的入口传进来的是 `1900000000000005`，单户的入口传的是 `act_900000000000001`，
     原来两边各写各的键：存进去的是 `parked:1018…`，回来找的是 `parked:act_1018…`，
     于是那份存档永远接不回来——用户看到的就是「说我进度存好了，回来却从头建」
     （codex 第 10 轮 Q2 用内存夹具实测过）。
     比较 actId 时也走同一个归一，否则 `cur.actId` 是哪种形态全看它从哪儿来。 */
  function actNum(v) {
    return String(v == null ? '' : v).replace(/^act_/, '');
  }
  function parkKeyOf(act) {
    return PARK_KEY + actNum(act);
  }
  // 与 bg/06.js 的快照计数同口径；旧存档直接读 entries，不把 bad.length 当广告数。
  function rebuildFailureStats(saved) {
    const entries = saved && saved.entries;
    if (!Array.isArray(entries)) return { failedAds: null, failedAdsPartial: true };
    const historical = (saved.done || []).length || (saved.stats && (saved.stats.ads > 0 || (saved.stats.bad || []).length));
    let failed = 0, known = entries.length === 0 && !historical, partial = entries.length === 0 && !!historical;
    entries.forEach(function (entry) {
      const result = entry && entry.result;
      if (!result || !Array.isArray(result.ads)) { partial = true; return; }
      known = true;
      result.ads.forEach(function (ad) {
        if (ad && ad.ok === false) failed++;
        else if (!ad || ad.ok !== true) partial = true;
      });
      if (Object.values(result.nodes || {}).some(function (node) { return node && (node.unknown || node.inflight); })) partial = true;
    });
    return { failedAds: known ? failed : null, failedAdsPartial: partial };
  }
  function failureCountText(stats) {
    if (!stats || !Number.isSafeInteger(stats.failedAds) || stats.failedAds < 0) return '失败未统计';
    return '失败 ' + stats.failedAds + ' 条' + (stats.failedAdsPartial ? '（部分未统计）' : '');
  }
  function batchFailureTotals(log) {
    // 同一户的停靠异常可能另记一行，不能将同一份广告快照累加两次。
    const latest = Array.from(new Map(log.map(function (x) { return [x.act, x]; })).values());
    const known = latest.filter(function (x) { return Number.isSafeInteger(x.failedAds) && x.failedAds >= 0; });
    return { failedAds: known.length ? known.reduce(function (n, x) { return n + x.failedAds; }, 0) : null,
      failedAdsPartial: known.length !== latest.length || known.some(function (x) { return x.failedAdsPartial !== false; }) };
  }
  async function batchFailureStats(act, result) {
    if (result && Number.isSafeInteger(result.failedAds) && result.failedAds >= 0) {
      return { failedAds: result.failedAds, failedAdsPartial: result.failedAdsPartial !== false };
    }
    // 没有 runId 的前置退出/异常，不能拿该户上一轮存档冒充本轮结果。
    if (result && result.runId) {
      try {
        const saved = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
        if (saved && saved.runId === result.runId && actNum(saved.actId) === actNum(act)) return rebuildFailureStats(saved);
      } catch (e) { /* 计数读取失败只影响统计，不影响停靠/续建。 */ }
    }
    return { failedAds: null, failedAdsPartial: true };
  }
  /* 返回值分三种，不能只给 true/false（codex B2）：
     'saved' —— 这一户确实有未完成进度，已经存成单独一份；
     'empty' —— 主槽里压根没有这一户的未完成进度（还没开始，或者已经建完），
                不需要存，也不该在汇总里说「进度都单独存了」；
     'fail'  —— 有进度但存不下来。这是真要命的一种：下一户一旦 beginRebuild，
                唯一那份主存档就被覆盖了。 */
  async function parkRebuild(act) {
    try {
      const cur = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
      if (!cur || cur.finished) return 'empty';
      if (actNum(cur.actId) !== actNum(act)) return 'empty';
      const o = {};
      o[parkKeyOf(act)] = cur;
      await chrome.storage.local.set(o);
      /* 写完回读一次：storage 写失败有时不抛异常，只是没落下 */
      const back = (await chrome.storage.local.get(parkKeyOf(act)))[parkKeyOf(act)];
      return (back && back.runId === cur.runId) ? 'saved' : 'fail';
    } catch (e) {
      return 'fail';
    }
  }
  async function dropParked(act) {
    try { await chrome.storage.local.remove(parkKeyOf(act)); } catch (e) { /* 清不掉不影响重建 */ }
  }

  function askContinueAfterBlock(act, rest) {
    const t = 'act_' + act + ' 撞上 Meta 的频率限制（code 368 · 过度使用）。\n\n'
      + '整批已经停在这里，这一户的存档留着，恢复后点「重建到目标户」能接着建。\n\n'
      + '还剩 ' + rest + ' 个户没开始。现在继续建它们吗？\n'
      + '（继续 = 换下一个户接着建；不继续 = 整批停在这里，等你处理完再手动点。）';
    try {
      return typeof confirm === 'function' ? !!confirm(t) : false;
    } catch (e) {
      return false;
    }
  }
  let rebuildStopped = false;
  let rebuildStopRequest = null;
  let rebuildTabId = 0;
  let rebuildRunId = '';

  function stopRebuild() {
    rebuildStopped = true;
    if (!rebuildStopRequest) rebuildStopRequest = call({ type: 'stopRebuild', runId: rebuildRunId });
    return rebuildStopRequest;
  }

  async function showUnfinishedRebuild() {
    try {
      const saved = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
      if (saved && !saved.finished && !rebuildBusy) {
        $('rebuildCard').classList.remove('hidden');
        const fresh = (await chrome.storage.local.get(FRESH_BUILD_KEY))[FRESH_BUILD_KEY] === true;
        $('rbStat').textContent = '上次有未完成的重建：' + saved.actId + ' · '
          + (saved.done || []).length + '/' + saved.total + ' 个系列 · ' + failureCountText(rebuildFailureStats(saved)) + '；'
          + (fresh
            ? '当前勾着「每次都从头建」，再点重建会清掉它、整套重来。'
            : '重新选择同一份表后点重建继续（想从头建就勾上「每次都从头建」）。');
      }
    } catch (e) { $('rbStat').textContent = '读取重建存档失败：' + e.message; }
  }

  /* ---------------- 与页面侧通信 ---------------- */
  /* 一次导入会同时发起三条链（广告主 / 主页 / 像素），每条开头都 `findWorker(true)`。
     三个 force 各扫一遍 44 个标签页 = 三倍的 tabs.query，谁也没比谁快，
     只是把「找执行体」这件事做了三遍。这里让同一时刻只有一次在途查找，
     后来者复用它——force 的语义是「别吃上次的结果」，不是「再查一遍」。 */
  let workerFinding = null;
  async function findWorker(force, timeoutMs) {
    if (workerTabId && !force) return workerTabId;
    if (workerFinding) return workerFinding;
    workerFinding = findWorker0(timeoutMs);
    try {
      return await workerFinding;
    } finally {
      workerFinding = null;
    }
  }
  async function findWorker0(timeoutMs) {
    const candidates = new Map();
    for (const pattern of WORKER_URLS) {
      const tabs = await chrome.tabs.query({ url: pattern });
      tabs.forEach((tab) => candidates.set(tab.id, tab));
    }
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const activeIds = new Set(activeTabs.map((tab) => tab.id));
    const ordered = Array.from(candidates.values()).sort((a, b) =>
      Number(activeIds.has(b.id)) - Number(activeIds.has(a.id)) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
    /* 那句 ping 默认是裸的 chrome.tabs.sendMessage：页签在、脚本也在，但正忙着
       跑一整轮重建时，回包可能要等很久。调用方（dropTokenCache）只看「这侧还在不在」，
       等那么久没有意义——所以按调用方给的时限掐断，超时就当这侧不在。
       （codex 指出的就是这条：外面套的 3 秒超时管不到里面这句 ping。） */
    const ask = async (tabId) => {
      const p = chrome.tabs.sendMessage(tabId, { __m: 'm06', type: 'ping' });
      if (!timeoutMs) return p;
      return Promise.race([
        p,
        new Promise((res, rej) => setTimeout(() => rej(new Error('ping timeout')), timeoutMs)),
      ]);
    };
    for (const tab of ordered) {
      try {
        const r = await ask(tab.id);
        if (r && r.ok) { workerTabId = tab.id; return tab.id; }
        if (r && !r.ok) { workerTabId = tab.id; return tab.id; }
      } catch (e) { /* 这个页签没装脚本、或者忙着没应，换下一个 */ }
    }
    workerTabId = 0;
    return 0;
  }

  /* 有没有能用的 OAuth 令牌。有的话整条请求链都不再需要 Facebook 页面。 */
  async function oauthReady() {
    try {
      const A = window.FBAuth;
      if (!A) return false;
      const saved = await A.read();
      return !!(saved && A.isFresh(saved));
    } catch (e) {
      return false;
    }
  }

  /* 上户执行体的宿主从「adsmanager 页签」换成「离屏文档」。
     开关只有一个：本地有没有没过期的 OAuth 令牌。
       有 → 请求全都由离屏文档里的 content.js 发，页签彻底不参与；
       没有 → 退回老路（借页面令牌 + 页面当宿主），功能不降级。

     为什么要换：借页面令牌的时候，令牌绑 c_user/xs 两个 cookie，只有在那个页面里
     发才通，于是「建到多个户」被页签绑死。OAuth 令牌不绑 cookie，后台那条 fetch
     本来就不带 cookie —— 页面于是成了纯粹的多余环节。 */
  let opsHostOk = 0;          // 0 未知 / 1 可用 / -1 不可用
  /* 后台建离屏文档成功时回的是 { ok: true, url: 'io/off.html', reused: bool }，
     没有 result 这一层。而离屏文档里那份 content.js 会抢答同一条消息，
     回的是 { ok: true, result: { error: '未知指令：ensureOps' } } —— 外层 ok 也是 true。
     所以只看 r.ok 会把抢答当成功：功能照样能跑（真正的宿主确实建起来了），
     但「到底建没建」这个判断永远失真，坏的那天也看不出来。
     判据换成 url：那是只有后台那条路才会有的字段。 */
  function opsHostReply(r) {
    if (!r || !r.ok) return false;
    if (r.result) return false;      // 抢答：外层包了 result，里面是「未知指令」
    return !!r.url;
  }
  async function ensureOpsHost() {
    if (!(await oauthReady())) return false;
    if (opsHostOk === 1) return true;
    if (opsHostOk === -1) return false;
    try {
      const r = await FBKit.sendBg({ __m: 'm06', type: 'ensureOps' });
      opsHostOk = opsHostReply(r) ? 1 : -1;
      return opsHostOk === 1;
    } catch (e) {
      opsHostOk = -1;
      return false;
    }
  }

  function rebuildChannelError(e) {
    return !!(e && (e.rebuildChannel || /message (channel|port) closed|receiving end does not exist|could not establish connection|timed?\s*out|超时|没有响应|没有应答/i.test(e.message || '')));
  }
  async function rebuildSnapshot(payload) {
    // 只读当前任务；同名系列、其他账户及旧 run 的结果都不能拿来充数。
    const saved = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
    const opts = payload.opts || payload.base || {};
    const match = saved && saved.runId === opts.runId && saved.planHash === opts.planHash
      && saved.actId === (payload.actId || opts.actId);
    const entries = match ? (saved.entries || []) : [];
    const entry = payload.type === 'beginRebuild' ? null : entries.find(e =>
      e.key === opts.campaignKey || (!e.key && e.name === (payload.campaign || {}).name));
    const targets = payload.type === 'beginRebuild' ? entries.filter(e => e.owner) : (entry ? [entry] : []);
    if (!targets.length) targets.push({});
    const replies = await Promise.all(targets.map(async e => {
      const msg = { __m: 'm06', type: 'rebuildOwner', owner: e.owner || '' };
      const id = e.tabId || rebuildTabId || await findWorker();
      return Promise.allSettled([
        FBKit.sendBg(Object.assign({}, msg, { __m: 'm06o' })),
        id ? chrome.tabs.sendMessage(id, msg) : Promise.resolve({ ok: true, result: { alive: false } }),
      ]);
    }));
    const probes = replies.flat();
    const alive = probes.some(p => p.status === 'fulfilled' && p.value?.ok && p.value.result?.alive === true);
    const confirmedIdle = probes.every(p => p.status === 'fulfilled' && p.value?.ok && p.value.result?.alive === false);
    const result = entry && entry.result;
    const hasResult = !!(result && (result.campaign || Object.keys(result.nodes || {}).length
      || (result.adsets || []).length || (result.ads || []).length || (result.errors || []).length || result.fatal || result.complete));
    return { saved: match ? saved : null, entry, result, hasResult, alive, confirmedIdle };
  }

  async function call(payload) {
    /* 有令牌 + 离屏文档在 → 直接把消息发给离屏执行体。
       这条路不存在「找不到 Ads Manager 标签页」，也不需要页签停在目标户。
       前缀用 m06o：后台的 FB.reg('m06') 只认 m06，不会抢着回一句「不认识这个指令」。 */
    /* ping 是例外：它回答的是「页签现在停在哪个户」，只能问页签。
       离屏文档里没有 location.search，问它永远回空，会把当前户读丢。 */
    if (payload.type !== 'ping' && (await ensureOpsHost())) {
      /* 离屏文档和页签是**同时存在**的两份 content.js，各自独立的 window、
         独立的令牌缓存。共存没有问题，问题在「一条消息只能发给一个人」：
         同一个 POST 发两遍就是两个广告对象。所以这里只能挑一个。

         挑离屏的原因是它不绑 cookie、也不受页签导航影响。但它有一个已知的
         失效方式：Chrome 在内存压力下会回收离屏文档，扩展重载也会。那时
         opsHostOk 还是 1，消息却没人接。所以要分清两种失败：
           通道断了（抛异常 / 没应答）→ 长任务先查存档和两个执行体，再决定是否换宿主；
           业务错误（返回 ok:false 带 code）→ 原样抛给上层，不重试
         —— 重试一次「令牌过期」只会白挨一遍，还可能撞出重复创建。 */
      /* 离屏那条消息的默认上限是 60 秒（FBKit 的 DEFAULT_TIMEOUT）。
         建一个系列不是 60 秒能干完的活：它要建 N 个广告组、每个广告组再建 N 个广告，
         单条 Graph 请求就要 1.5 秒左右。实测过 60 秒整条被掐断，而执行体那边
         88 秒才真正建完——界面报「超时」，后台却还在建，用户以为失败了又点一次，
         就成了重复创建。长任务给它显式的宽上限，别用默认值。 */
      const LONG_TASK_MS = 30 * 60 * 1000;
      /* scanRejected 也是长任务：要挨个户翻广告列表，429 个户串行跑实测十几分钟，
         60 秒必掐断——界面报「后台响应超时」，执行体那边却还在扫，用户再点一次
         就是从头白扫。给它同样的宽上限。 */
      const isRebuildTask = /^(rebuildCampaign|beginRebuild)$/.test(payload.type);
      const isLong = isRebuildTask || payload.type === 'scanRejected';
      let r = null;
      let boom = null;
      try {
        r = await FBKit.sendBg(Object.assign({ __m: 'm06o' }, payload),
          isLong ? { timeout: LONG_TASK_MS } : undefined);
      } catch (e) {
        boom = e;
      }
      /* 「通道断了该不该重发」只有建系列要问：重复建广告是不可逆的。
         扫描是只读的，断了下到页签那条路重试一次就是了，不该去查建系列的存档。 */
      if (isRebuildTask && (boom || !r || (!r.ok && r.code === 'NO_KIT'))) {
        let state;
        try { state = await rebuildSnapshot(payload); } catch (e) { /* 读不到也不能重发 */ }
        if (!state || !state.confirmedIdle) {
          const e = new Error(state && state.alive ? '后台还在建，去 Meta 看' : '后台状态待确认，去 Meta 看；存档保留，暂不重发');
          e.code = state && state.alive ? 'REBUILD_RUNNING' : 'REBUILD_CHANNEL_UNKNOWN';
          e.rebuildChannel = true;
          throw e;
        }
      }
      if (boom || !r) {
        opsHostOk = -1;
      } else if (!r.ok && r.code === 'NO_KIT') {
        /* NO_KIT = 离屏宿主没搭全（漏了共享库这类）。这是通道问题，不是业务问题：
           换页签那条路多半还能跑，降级重试一次比直接报错有用。
           真实踩过：io/off.html 一开始只挂了 content.js，没挂 FBKit 的两个共享库，
           于是每条请求都回 NO_KIT，界面表现成「未拿到令牌」，看着像没登录。 */
        opsHostOk = -1;
      } else {
        if (!r.ok) { const e = new Error(r.error || '调用失败'); e.code = r.code; throw e; }
        return r.result;
      }
    }
    const isRebuild = /^(rebuildCampaign|stopRebuild|clearStop|beginRebuild)$/.test(payload.type);
    const id = isRebuild && rebuildTabId ? rebuildTabId : await findWorker();
    if (!id) throw new Error('没找到 Ads Manager 标签页：先打开 adsmanager.facebook.com 并刷新一次，或者在上户面板里授权一次。');
    let r;
    try { r = await chrome.tabs.sendMessage(id, Object.assign({ __m: 'm06' }, payload)); }
    catch (e) { if (/^(rebuildCampaign|beginRebuild)$/.test(payload.type)) e.rebuildChannel = true; throw e; }
    if (!r) { const e = new Error('页面侧没有响应，刷新 Ads Manager 再试。'); e.rebuildChannel = true; throw e; }
    if (!r.ok) { const e = new Error(r.error || '调用失败'); e.code = r.code; throw e; }
    return r.result;
  }

  /* ---------------- 顶部状态 ---------------- */
  async function refresh() {
    $('whoami').textContent = '读取令牌中…';
    let step = 'token';
    try {
      /* 先只问令牌：拿到了但 me 读不了（广告专用令牌没有 public_profile）不该被当成没连上。

         fresh：不让执行体吃那 20 秒缓存。这里问的从来不是「随便看看」——
         用户点完「授权」、点完「清除」、或者刚打开面板，都走这一句，
         而缓存恰好在这种时刻最不该信（codex 复现过：保存 B、失效通知没送到时，
         状态仍报有令牌，下一条 POST 仍用 A）。 */
      const tk = await call({ type: 'token', fresh: true });
      if (!tk.hasToken) {
        /* 三种情况说三句话。原来一律写「这个标签页没露出访问令牌，刷新一次 Ads Manager」，
           可如果有人已经授权过（只是授权卡那边说「有效」），用户看到的就是自相矛盾：
           一边绿着「令牌有效」，一边叫你刷新页面。而他要做的其实不是刷新。 */
        $('whoami').textContent = '未拿到令牌';
        if (!tk.oauthKnown) {
          $('accHint').textContent = '读不到授权记录（执行体那边没应答）。先点上面「授权」一次；'
            + '已经授过就把扩展重载一遍再刷新。';
        } else if (tk.oauthStale) {
          $('accHint').textContent = '授权记录在，但已经过期或被 Meta 判死了。点上面「授权」续一次。';
        } else {
          $('accHint').textContent = '还没有授权。点上面「授权」拿一次长期令牌——'
            + '之后建广告就不用再借 Ads Manager 页面了。（也可以照旧刷新 Ads Manager 借页面令牌。）';
        }
        return;
      }
      $('whoami').textContent = '令牌已拿到 · 来源 ' + (tk.source || '未知');
      step = 'ping';
      /* ping 问的是「页签现在停在哪个户」，所以它必须走页签、不能走离屏文档
         （离屏文档的 location 里没有 act，问它永远回空，会把当前户读丢）。
         没有页签的时候它当然会失败——那不是错误，是「这次没有当前户」：
         令牌和账户列表都还在，批量建也不看当前户，不该让整个面板空着。 */
      let me = null;
      try {
        me = await call({ type: 'ping' });
      } catch (e) {
        me = null;
      }
      if (me && !me.ok) {
        /* 令牌在，但 Graph 说它不可用 —— 把探测明细摊开，别让用户对着英文报错猜 */
        const probes = (me && me.detail && me.detail.probe) || [];
        $('whoami').textContent = '令牌可用性未通过';
        $('accHint').textContent = ((me && me.error) || '令牌验证失败')
          + (probes.length ? ' · 试过 ' + probes.length + ' 个：' + probes.map((x) => x.source + ' ' + x.fp + (x.ok ? '✓' : '✗')).join('，') : '');
        toast((me && me.error) || '令牌验证失败', 'err');
        return;
      }
      if (me) {
        currentAct = String(me.act || '').replace(/^act_/, '');
        syncCurrentAct();
        if (me.me) $('whoami').textContent = '已登录 ' + (me.me.name || me.me.id) + ' · 令牌 ' + (me.source || tk.source || '');
        else if (me.warning) {
          /* 只说「账户名读不到」等于什么都没说：可能是空正文、也可能是 190、
             也可能是这个户正被限流拦住。三种处理方式完全不同，所以原因要露出来。 */
          $('whoami').textContent = '令牌已拿到（' + (me.source || tk.source || '未知') + '）· 账户名读不到';
          $('accHint').textContent = '读账户名的请求失败了：' + me.warning
            + ' —— 令牌本身在，账户列表和建广告不受影响；想知道详情点右上角「诊断」。';
        }
      } else {
        currentAct = '';
        syncCurrentAct();
        $('whoami').textContent = '令牌已拿到 · 没有 Ads Manager 页签';
        $('accHint').textContent = '这次没有页签，读不出「当前户」——批量建到多个户不受影响；'
          + '要单户建，去 Ads Manager 打开那个户再刷新一次。';
      }
      step = 'accounts';
      const res = await call({ type: 'accounts' });
      accounts = (res.accounts || []).slice().sort((a, b) => (b.alive - a.alive) || a.name.localeCompare(b.name));
      const alive = accounts.filter((a) => a.alive).length;
      $('accPill').textContent = '账户 ' + accounts.length + ' 个';
      $('accHint').textContent = '存活 ' + alive + ' 个 · 其余停用/未激活';
      if ($('deadCount')) $('deadCount').textContent = String(accounts.length - alive);
      /* 面板开着的时候刷新，列表要跟着变，别留着上一轮的尸位 */
      if ($('deadCard') && !$('deadCard').classList.contains('hidden')) renderDead();
      /* 令牌状态只跟本地存储有关，不依赖网络；放这儿是为了「刷新」按钮也能同步它 */
      await renderAuth();
      const sel = $('targetSel');
      sel.textContent = '';
      sel.appendChild(opt('', '— 选择目标账户 —'));
      accounts.filter((a) => a.alive).forEach((a) => {
        sel.appendChild(opt(a.actId, a.name + ' · act_' + a.id + (a.currency ? ' · ' + a.currency : '')));
      });
      /* 账户一到位就把广告主候选也拉一遍，省得用户回来还要记得点「刷新」 */
      if (!advBusy) loadAdvertisers();
    } catch (e) {
      const where = (e.path ? '[' + e.path + '] ' : '') + '(' + step + ') ';
      /* 额度用完不是「没连上」：令牌、账户都好好的，只是 Meta 这一小时的调用量用光了。
         写成「未连上 · 卡在 accounts」会让人去查网络和登录。 */
      if (e.code === 'QUOTA_EXHAUSTED') {
        $('whoami').textContent = '接口额度用完（code 80004）';
        $('accHint').textContent = where + e.message;
        toast(e.message, 'err', 10000);
        return;   /* finally 里还会 showUnfinishedRebuild，这里不用重复 */
      }
      $('whoami').textContent = '未连上 · 卡在 ' + step;
      $('accHint').textContent = where + e.message;
      toast(where + e.message, 'err', 6000);
      runDiag();   /* 失败时自动摊开诊断，一张截图就够定位 */
    } finally {
      await showUnfinishedRebuild();
    }
  }

  function opt(value, text) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  }

  /* ---------------- 巡检 ---------------- */
  /* 只处理当前账户：把「当前户」显示出来，识别不到就禁用这个开关 */
  function syncCurrentAct() {
    if (advertiserAct && advertiserAct !== currentAct) {
      advRequest++;
      advBusy = false;
      $('beneficiary').value = '';
      $('payer').value = '';
      $('advSel').textContent = '';
      $('advSel').appendChild(opt('', '— 账户已切换，请刷新公示信息 —'));
      $('advHint').textContent = '已清除上一账户的广告主和付款方。';
    }
    advertiserAct = currentAct;
    const tag = $('curActTag');
    const box = $('onlyCur');
    /* 这个框有两种内容：我们替人填的（dataset.auto='1'），和用户自己敲的。
       只有前者可以被页签更新覆盖。混在一起会出真事：自动填了 A，用户切到 B 户，
       输入框里还留着 A，targetAct() 读到 A 就去建 A，而旁边的 pill 明明显示 B——
       人以为建的是 B。 */
    const tBox = $('targetAct');
    if (tBox) {
      const auto = !!(tBox.dataset && tBox.dataset.auto === '1');
      const cur = String(tBox.value || '').trim();
      if (!cur || auto) {
        tBox.value = currentAct;
        if (tBox.dataset) tBox.dataset.auto = '1';
      }
    }
    if (!tag || !box) return;
    if (currentAct) {
      tag.textContent = 'act_' + currentAct;
      if ($('targetPill')) $('targetPill').textContent = 'act_' + currentAct;
      box.disabled = false;
    } else {
      tag.textContent = '未识别';
      if ($('targetPill')) $('targetPill').textContent = '没有页签';
      box.disabled = true;
      box.checked = false;
    }
  }

  /* 目标户：用户手填的那个优先，没填（或还是我们替填的）才跟当前打开的 Ads Manager 户。
     原先这里只认页签。离屏执行体一上来，页签就是可选的——有 OAuth 长期令牌时
     根本不碰页面，那时 currentAct 永远是空，只认页签的话「重建到目标户」直接废掉。

     手填但格式不对时返回空，**不回落页签**。回落等于「你填的东西被悄悄丢掉，
     建到另一个户上」——那是所有结果里最不该发生的。返回空，让上层拦住并说清楚。 */
  function targetAct() {
    const box = $('targetAct');
    const auto = !!(box && box.dataset && box.dataset.auto === '1');
    const typed = box ? String(box.value || '').trim() : '';
    if (typed && !auto) {
      const m = /^(?:act_)?(\d{5,})$/i.exec(typed.replace(/\s+/g, ''));
      return m ? 'act_' + m[1] : '';
    }
    return currentAct ? 'act_' + currentAct : '';
  }

  /* 手填的户号看着像不像话——只用来决定提示怎么写，判断本身在 targetAct 里。 */
  function targetActRaw() {
    const box = $('targetAct');
    return box ? String(box.value || '').trim() : '';
  }

  function onlyCurrent() {
    return !!(currentAct && $('onlyCur') && $('onlyCur').checked);
  }

  /* ── 账户令牌 ────────────────────────────────────────────────────────
     用 OAuth 拿一个标准令牌，让 Graph 请求不再借 adsmanager 页面的令牌。
     逻辑在 06/auth.js，这里只管显示和按钮。 */

  function fmtLeft(ms) {
    const s = Math.max(0, Math.floor(Number(ms) / 1000));
    if (s < 60) return s + ' 秒';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' 分钟';
    const h = Math.floor(m / 60);
    if (h < 48) return h + ' 小时';
    return Math.floor(h / 24) + ' 天';
  }

  async function renderAuth() {
    const pill = $('authPill');
    const hint = $('authHint');
    if (!pill || !hint) return;
    const A = window.FBAuth;
    if (!A) { hint.textContent = 'auth.js 没加载，授权不可用'; return; }
    const saved = await A.read();
    const btn = $('authBtn');
    const clr = $('authClearBtn');
    if (!saved) {
      pill.textContent = '令牌 未授权';
      pill.className = 'pill pill-line';
      hint.textContent = '点「授权」或粘贴授权链接';
      if (btn) btn.textContent = '授权';
      if (clr) clr.classList.add('hidden');
      return;
    }
    const left = Number(saved.expiresAt || 0) - Date.now();
    if (A.isFresh(saved)) {
      pill.textContent = '令牌 有效';
      pill.className = 'pill pill-ok';
      hint.textContent = (saved.longLived ? '长期令牌' : '短期令牌') + ' · 还剩 ' + fmtLeft(left);
      if (btn) btn.textContent = '重新授权';
    } else {
      pill.textContent = '令牌 过期';
      pill.className = 'pill pill-warn';
      hint.textContent = left > 0 ? '快到期了（还剩 ' + fmtLeft(left) + '）' : '已过期，点「授权」重新拿';
      if (btn) btn.textContent = '重新授权';
    }
    if (clr) clr.classList.remove('hidden');
  }

  /* 授权刚被换掉（新拿一个 / 粘贴一个 / 清掉）之后叫一遍。

     不叫的话有两个看得见的坑：
       1. 执行体那边 readOauthRecord 有 20 秒缓存。用户点完「授权」、这张卡
          已经变绿了，标题下那行却还是「未拿到令牌」——两句话又互相打脸，
          而这正是上一轮用户报的那个 bug 的同一个形状，只是换了个触发方式。
       2. tokenCache 认了老令牌就一直认。换了新令牌（或清掉了）它还拿着旧的，
          直到撞 401 才换，中间那些请求白搭。

     清缓存不发请求、不该失败；失败也不该拦住用户，所以吞掉。
     离屏文档和页签是两份独立的执行体，都要叫——两边各自有独立的缓存。

     两侧同时叫，不排着队：原来先等离屏、再问页签，离屏要是不在，
     光那条消息就要等满 60 秒的默认超时（FBKit 的 DEFAULT_TIMEOUT），
     用户点完「授权」站在那儿看标题一直不变，还以为没生效。
     这种「顺手清一下缓存」的消息不值得等那么久，3 秒不到就当那侧不在。 */
  async function dropTokenCache() {
    const targets = [
      () => FBKit.sendBg({ __m: 'm06o', type: 'dropOauth' }, { timeout: 3000 }),
      async () => {
        const id = await findWorker(true, 2500);
        if (!id) return null;
        return FBKit.sendTab(id, { __m: 'm06', type: 'dropOauth' }, { timeout: 3000 });
      },
    ];
    /* 并行，而且两边各自吞错：一侧挂了另一侧照样通知到。
       但结果要留下来——见下面那句 return。 */
    const results = await Promise.all(targets.map((send) => Promise.resolve()
      .then(send)
      .catch(() => null)));
    /* 至少要有一侧明确回了 ok:true，才算「失效通知送到了」。
       全是 null / ok:false（离屏在忙、3 秒到点、页签不在）就等于没送到，
       执行体那边仍会命中原来的缓存。

       这里不当作错误抛出去（清缓存本来就不该拦住用户），但要如实回答「送到了没有」，
       让调用方决定要不要告诉用户，以及靠写入侧那道现读兜住最后一条路：
       request() 在每次写请求前不吃缓存地复核一次令牌，送到了没送到都不会用旧的。 */
    return results.some((r) => r && r.ok);
  }

  function aliveActs() {
    return accounts.filter((a) => a.alive).map((a) => a.actId);
  }

  /* ---------------- 停用户：这户为什么不能用 ---------------- */
  /* Meta 只给两个数字：account_status（现在什么状态）和 disable_reason（被按哪条规矩关的）。
     这两张表把它们翻成人话。没收录的码原样显示「未知（N）」，不硬猜 ——
     猜错了比不显示更耽误事，用户会按错的方向去申诉。 */
  const ACC_STATUS = {
    1: '正常',
    2: '已停用',
    3: '未结清',
    7: '风控审核中',
    8: '待结算',
    9: '宽限期内',
    100: '待你操作',
    101: '待关闭',
    201: '已关闭',
  };
  const DISABLE_REASON = {
    0: 'Meta 没写原因',
    1: '广告诚信政策',
    2: '知识产权审核',
    3: '支付风险',
    4: '灰色账户关停',
    5: '广告账户审核',
    6: '商家诚信（RAR）',
    7: '永久关闭',
    8: '未使用的经销商账户',
    9: '未使用的账户',
    10: '伞形账户',
    11: 'BM 诚信政策',
    12: '账户信息不实',
  };
  /* 「怎么处理」是我按常见情况写的方向，**不是 Meta 的官方说明**。
     目的只有一个：让人知道这户还能不能救、下一步该点哪儿，而不是盯着一个数字发呆。 */
  const REASON_ADVICE = {
    1: '多半跟落地页、文案或素材有关。去「账户质量」看具体哪条被判违规，改完再申诉；同一个落地页别继续用在别的户上。',
    2: '素材涉侵权（图片/视频/品牌）。换掉涉事素材后申诉，同素材在别的户里也要一起换。',
    3: '支付方式有问题（卡被拒、欠款、验证没过）。换卡或补齐付款资料；这个原因通常还有救。',
    4: '被判定成灰色账户，基本救不回来，直接换户。',
    5: '账户资料还在审核或审核没过。等结果，或按提示补营业执照/身份资料。',
    6: '商家诚信问题，通常牵扯 BM 或主页，先查 BM 里的主页有没有被限制，别只盯这个户。',
    7: '永久关闭，没有申诉通道，换户。',
    8: '长期没用的经销商账户被回收了，找代理重新开。',
    9: '长期没用的账户被回收了，找代理重新开。',
    10: '上层 BM 出问题连带到这个户，先看 BM 本身的状态。',
    11: 'BM 被按诚信政策处理，名下子户会连带失效；先处理 BM 的申诉。',
    12: '注册资料和实际对不上（名称、地址、主体）。补真实资料后申诉。',
  };

  function accStatusText(v) {
    if (v == null) return '状态没读到';
    return ACC_STATUS[v] || ('未知状态 ' + v);
  }
  function reasonText(v) {
    /* 说「没有原因码」而不是「原因没读到」：这一句下面还要跟
       「disable_reason 字段为空」，两处都写「没读到」会读成一句话说两遍。 */
    if (v == null) return '没有原因码';
    return DISABLE_REASON[v] || ('未知原因 ' + v);
  }

  /* 从列表里按 actId 找回那一行下面的详情块。
     不用 document.querySelector —— 单测桩环境里 document 可能只有一个 getElementById，
     这里顺着 children 找，桩和真浏览器都能跑。 */
  function detailBox(actId) {
    const list = $('deadList');
    if (!list || !list.children) return null;
    for (let i = 0; i < list.children.length; i++) {
      const row = list.children[i];
      const kids = (row && row.children) || [];
      for (let k = 0; k < kids.length; k++) {
        const el = kids[k];
        if (el && el.dataset && el.dataset.detail === actId) return el;
      }
    }
    return null;
  }

  function renderDead() {
    const box = $('deadList');
    if (!box) return;
    box.textContent = '';
    const dead = accounts.filter((a) => !a.alive);
    if ($('deadCount')) $('deadCount').textContent = String(dead.length);
    if (!dead.length) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = accounts.length ? '读到的户都是正常状态。' : '还没读到账户，先点右上角刷新。';
      box.appendChild(p);
      return;
    }
    dead.forEach((a) => {
      const row = document.createElement('div');
      row.className = 'item';
      const head = document.createElement('div');
      head.className = 'row gap-6';
      const nm = document.createElement('span');
      nm.className = 'grow truncate';
      nm.textContent = (a.name || '(没名字)') + ' · ' + a.actId;
      const st = document.createElement('span');
      st.className = 'pill pill-line';
      st.textContent = accStatusText(a.status);
      const why = document.createElement('button');
      why.className = 'btn btn-sm btn-ghost';
      why.type = 'button';
      why.textContent = '为什么';
      why.dataset.act = a.actId;
      head.appendChild(nm);
      head.appendChild(st);
      head.appendChild(why);
      const body = document.createElement('pre');
      body.className = 'diag mt-4';
      body.dataset.detail = a.actId;
      body.hidden = true;
      row.appendChild(head);
      row.appendChild(body);
      box.appendChild(row);
    });
  }

  async function explainAct(actId) {
    const body = detailBox(actId);
    const hint = $('deadHint');
    const short = String(actId).replace(/^act_/, '');
    if (body) { body.hidden = false; body.textContent = '正在读 act_' + short + ' …'; }
    if (hint) hint.textContent = '正在读 act_' + short + ' …';
    try {
      const r = await call({ type: 'accDetail', actId: actId });
      const d = (r && r.result) || {};
      const lines = [];
      lines.push('状态：' + accStatusText(d.accountStatus)
        + '（account_status=' + (d.accountStatus == null ? '没读到' : d.accountStatus) + '）');
      lines.push('原因：' + reasonText(d.disableReason)
        + '（disable_reason=' + (d.disableReason == null ? '字段为空' : d.disableReason) + '）');
      if (d.reviewStatus) lines.push('账户审核：' + d.reviewStatus);
      if (d.hasFunding === false) lines.push('支付方式：这个户没有有效支付方式');
      else if (d.hasFunding === true) lines.push('支付方式：有');
      if (d.prepay === true) lines.push('预付户：是' + (d.balance != null ? '，余额 ' + d.balance : ''));
      if (d.createdTime) lines.push('开户时间：' + String(d.createdTime).slice(0, 10));
      if (d.country) lines.push('注册地区：' + d.country);
      const adv = REASON_ADVICE[d.disableReason];
      if (adv) lines.push('怎么处理：' + adv);
      if (d.disableReason == null) lines.push('Meta 没返回原因码。有些户只在「账户质量」页面上写原因，去那里看更准。');
      if (d.warnings && d.warnings.length) lines.push('（' + d.warnings.join('；') + '）');
      if (body) { body.hidden = false; body.textContent = lines.join('\n'); }
      if (hint) hint.textContent = 'act_' + short;
    } catch (e) {
      const m = '读不到原因：' + ((e && e.message) || e);
      if (body) { body.hidden = false; body.textContent = m; }
      if (hint) hint.textContent = m;
    }
  }

  async function scan() {
    if (!accounts.length) {
      /* 刚重载扩展时账户表是空的：先自己拉一次，别让用户猜 */
      $('scanHint').textContent = '先读账户…';
      await refresh();
    }
    /* refresh() 之后才认账，别用刷新前算好的空列表 */
    const acts = onlyCurrent() ? ['act_' + currentAct] : aliveActs();
    if (!acts.length) {
      const msg = '没有可用账户：先打开一次 Ads Manager（adsmanager.facebook.com）并刷新，再点右上角刷新按钮。';
      $('scanHint').textContent = msg;
      toast(msg, 'err', 4500);
      return;
    }
    $('scanBtn').disabled = true;
    $('scanBar').classList.remove('hidden');
    $('scanBarFill').style.width = '8%';
    /* 这一轮已经连上了，上一轮残留的报错别挂着 */
    const dg = $('diagBox');
    if (dg) { dg.textContent = ''; dg.hidden = true; }
    $('scanHint').textContent = onlyCurrent() ? ('扫描当前账户 act_' + currentAct + '…') : ('扫描 ' + acts.length + ' 个户…');
    /* 扫描进度：每个户扫完报一次，界面能看见扫到第几个 */
    /* 本轮扫描的 id：上一轮（或另一个标签页发起的那一轮）的进度广播晚到时，
       进度条会被拉回去，看起来就是「来回横跳」。只认本轮的。 */
    const scanId = 'scan_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    /* 进度只认「扫完的户数」，而且只许往前走。
       以前是拿 done 算百分比，可执行体现在是并发扫、一个户每翻一页就报一次：
       done 在同一户上反复取同一个数、下一户又从头数，条子自然来回弹。
       finished 是完成户数（单调），页内再补半户，让它动但绝不倒退。 */
    let scanFinished = 0;
    let scanPct = 8;
    const onScan = (msg) => {
      if (!msg || msg.__m !== 'm06p' || msg.type !== 'scanProgress') return;
      const d = msg.data || {};
      if (d.scanId !== scanId) return;
      const totalN = Number(d.total) || acts.length || 1;
      const fin = Math.max(scanFinished, Number(d.finished) || 0);
      scanFinished = fin;
      const page = Number(d.page) || 0;
      /* 户内翻页只补半户：目的是让条子在一个户翻三十页时不至于死住，
         而不是让它在半路冲到这一户的终点。 */
      const partial = page > 0 ? 0.5 : 0;
      const pct = Math.max(scanPct, Math.max(8, Math.min(96, Math.round(((fin + partial) / totalN) * 100))));
      scanPct = pct;
      $('scanBarFill').style.width = pct + '%';
      const who = String(d.actId || '').replace(/^act_/, '');
      $('scanHint').textContent = '扫描中 ' + fin + ' / ' + totalN + ' 个户'
        + (page > 0 ? ' · act_' + who + ' 翻到第 ' + page + ' 页' : '')
        + ' · 已找到 ' + (Number(d.items) || 0) + ' 条';
    };
    chrome.runtime.onMessage.addListener(onScan);
    let scanOk = false;
    try {
      const r = await call({ type: 'scanRejected', actIds: acts, scanId: scanId });
      const raw = (r.items || []).slice();
      const hiddenN = raw.filter((it) => ignored.has(it.id)).length;
      items = raw.filter((it) => !ignored.has(it.id));
      /* 扫完不自动全选：删除是不可逆动作，必须人点「全选」或逐条勾 */
      selected = new Set();
      renderItems();
      const errs = r.errors || [];
      $('scanHint').textContent = '找到 ' + items.length + ' 条被拒' + (hiddenN ? '（另有 ' + hiddenN + ' 条在忽略名单里）' : '') + (errs.length ? '，' + errs.length + ' 个户读取失败' : '');
      syncIgnoreBtn();
      if (errs.length) toast(errs[0].actId + ' 读取失败：' + errs[0].message, 'err', 4000);
      await chrome.storage.local.set({ 'm06.lastScan': { at: Date.now(), items: items.slice(0, 500) } });
      scanOk = true;
      $('scanBarFill').style.width = '100%';
    } catch (e) {
      toast(e.message, 'err', 4000);
      $('scanHint').textContent = '扫描失败：' + e.message;
    } finally {
      chrome.runtime.onMessage.removeListener(onScan);
      $('scanBtn').disabled = false;
      /* 失败时别把条子冲到 100%：那看着像「扫完了」，用户会以为清单是空的。
         停在哪就是哪，600 毫秒后收起，提示文案里已经写了失败原因。 */
      if (scanOk) $('scanBarFill').style.width = '100%';
      setTimeout(() => $('scanBar').classList.add('hidden'), scanOk ? 600 : 1500);
    }
  }

  /* 一行里那句状态文案；渲染和增量更新共用，避免两处口径不一致 */
  function metaLine(it) {
    const who = String(it.actId || '').replace(/^act_/, '');
    const acc = accounts.find((a) => a.id === who);
    const dead = it.objType === 'POST_DELETED' ? ' · 创意帖子已失效（会自动替换创意再删）' : '';
    return (acc ? acc.name + ' · ' : '') + it.effectiveStatus + ' · ' + it.reason + dead +
      (it.state === 'ok' ? ' · 已删除' : (it.state === 'fail' ? ' · 失败：' + it.message : ''));
  }

  /* 删除过程中只改这一行的状态，不整表重绘（847 行重绘会卡） */
  function patchRow(id, state, message) {
    const it = items.find((x) => x.id === id);
    if (it) { it.state = state; it.message = message || it.message; }
    const row = $('list').querySelector('.item[data-id="' + id + '"]');
    if (!row || !it) return;
    row.classList.toggle('gone', state === 'ok');
    const s = row.querySelector('.s');
    if (s) {
      s.textContent = metaLine(it);
      if (it.state === 'fail') s.classList.add('bad');
      s.classList.toggle('bad', state === 'fail');
    }
  }

  function renderItems() {
    const list = $('list');
    list.textContent = '';
    $('empty').classList.toggle('hidden', items.length > 0);
    const frag = document.createDocumentFragment();
    items.forEach((it) => {
      const row = document.createElement('div');
      row.className = 'item' + (it.state === 'ok' ? ' gone' : '');
      row.dataset.id = it.id;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = selected.has(it.id);
      box.addEventListener('change', () => {
        box.checked ? selected.add(it.id) : selected.delete(it.id);
        syncSelInfo();
      });
      const meta = document.createElement('div');
      meta.className = 'meta';
      const t = document.createElement('div');
      t.className = 't';
      t.textContent = it.name;
      const s = document.createElement('div');
      s.className = 's';
      s.textContent = metaLine(it);
      if (it.state === 'fail') s.classList.add('bad');
      meta.appendChild(t);
      meta.appendChild(s);
      row.appendChild(box);
      row.appendChild(meta);
      frag.appendChild(row);
    });
    list.appendChild(frag);
    syncSelInfo();
  }

  function syncSelInfo() {
    $('selInfo').textContent = selected.size + ' / ' + items.length + ' 条已选';
    $('selAll').checked = items.length > 0 && selected.size === items.length;
  }

  /* Graph 的报错原文对用户没意义，翻成人话并给出下一步 */
  function explainReason(msg) {
    const m = String(msg || '');
    if (/替换创意后仍删不掉|帖子\/创意已失效|帖子不可用|创意未完成/.test(m)) return '帖子已失效且替换创意也没救回来，只能去 Ads Manager 手动处理';
    if (/pending action/i.test(m)) return '该账户有待处理事项：去 Ads Manager 顶部把提示/条款处理掉，再来删';
    if (/#?\b(17|613|4)\b|rate limit|too many/i.test(m)) return '触发频率限制：等几分钟再删这一批';
    if (/#?\b200\b|permission/i.test(m)) return '当前身份没有这个账户的删除权限';
    if (/OAuthException|#?\b190\b|access token/i.test(m)) return '令牌失效：刷新 Ads Manager 页重新取令牌';
    if (/does not exist|unknown object|not found/i.test(m)) return '广告已经不存在了（可以直接当已删）';
    if (/pending|review/i.test(m)) return '广告在审核流程里，暂时删不掉';
    return m.slice(0, 120);
  }

  /* 失败按账户归组：同一户同一个原因只显示一行 */
  function groupFails(list) {
    const map = new Map();
    list.forEach((f) => {
      const it = items.find((x) => x.id === f.id);
      const actId = (it && it.actId) || 'act_?';
      const key = actId + '|' + explainReason(f.message);
      const g = map.get(key) || { actId: actId, reason: explainReason(f.message), ids: [] };
      g.ids.push(f.id);
      map.set(key, g);
    });
    return Array.from(map.values()).sort((a, b) => b.ids.length - a.ids.length);
  }

  function fmtSec(n) {
    const s2 = Math.max(0, Math.round(Number(n) || 0));
    if (s2 < 60) return s2 + ' 秒';
    const m = Math.floor(s2 / 60);
    const r = s2 % 60;
    return r ? m + ' 分 ' + r + ' 秒' : m + ' 分';
  }

  async function doDelete() {
    /* 勾了「只处理当前账户」就只删这个户的广告，别的户即使被选中也跳过 */
    /* items 在扫描阶段已经按「拒绝证据」筛过一遍（包括没在跑的、状态被父级继承成
       ADSET_PAUSED / CAMPAIGN_PAUSED 的），这里不能再按 effective_status 二次筛，
       否则又会把那些漏掉。 */
    const rejected = items;
    const pool = onlyCurrent()
      ? rejected.filter((x) => String(x.actId || '').replace(/^act_/, '') === currentAct)
      : rejected;
    const ids = Array.from(selected).filter((id) => {
      const it = pool.find((x) => x.id === id);
      return it && it.state !== 'ok';
    });
    const skipped = onlyCurrent() ? selected.size - ids.length : 0;
    if (!ids.length) {
      toast(onlyCurrent() ? '选中的都不是当前账户的广告' : '没有要删的', 'info');
      return;
    }

    const total = ids.length;
    const runId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    currentRunId = runId;
    const t0 = Date.now();
    const fails = [];
    lastFails = [];
    let last = { done: 0, ok: 0, fail: 0, running: 0, ms: 0, at: Date.now() };
    let stopped = false;

    $('delBtn').disabled = true;
    $('stopDelBtn').classList.remove('hidden');
    stopped = false;
    $('prog').classList.remove('hidden', 'done', 'warn');
    $('progFill').style.width = '2%';
    $('progMain').textContent = '准备中… 共 ' + total + ' 条';
    $('progEta').textContent = '';
    $('progStat').textContent = '成功 0 · 失败 0';
    $('progPulse').textContent = '';
    $('failBox').classList.add('hidden');
    $('failList').textContent = '';
    $('delHint').textContent = '删除中…';

    function paint() {
      const dn = Number(last.done) || 0;
      const ok = Number(last.ok) || 0;
      const bad = Number(last.fail) || 0;
      const pct = Math.max(2, Math.min(100, Math.round((dn / total) * 100)));
      $('progFill').style.width = pct + '%';
      $('progMain').textContent = '已处理 ' + dn + ' / ' + total + ' 条（' + pct + '%）';
      const ms = Number(last.ms) || (Date.now() - t0);
      if (dn >= total) {
        $('progEta').textContent = '用时 ' + fmtSec(ms / 1000);
      } else if (dn > 0) {
        const left = ((total - dn) * (ms / dn)) / 1000;
        $('progEta').textContent = '剩余约 ' + fmtSec(left);
      } else {
        $('progEta').textContent = '估算中…';
      }
      $('progStat').textContent = '成功 ' + ok + ' · 失败 ' + bad + ' · 处理中 ' + (Number(last.running) || 0) + ' 条';
    }

    /* 进度只许前进：广播消息和 600ms 轮询是两条通道，晚到的旧广播会把数字往回画，
       用户看到的就是「来回横跳」。这里统一取两者较大的那个。 */
    function merge(d) {
      if (!d) return;
      last = {
        done: Math.max(Number(last.done) || 0, Number(d.done) || 0),
        ok: Math.max(Number(last.ok) || 0, Number(d.ok) || 0),
        fail: Math.max(Number(last.fail) || 0, Number(d.fail) || 0),
        running: d.running === undefined ? (Number(last.running) || 0) : (Number(d.running) || 0),
        ms: Math.max(Number(last.ms) || 0, Number(d.ms) || 0),
        at: Date.now(),
        /* 停批原因：整批停下是因为令牌失效还是被限流，界面上要说清楚。
           以前 merge 只留进度数字，jobState 里明明带回来了 blocked，
           到中段就丢了 —— 用户看到「失败 7 条」，不知道是为啥停的。 */
        blocked: d.blocked || last.blocked || '',
        tokenDead: d.tokenDead === true ? true : last.tokenDead === true,
      };
    }

    function onProgress(msg) {
      if (!msg || msg.__m !== 'm06p' || msg.type !== 'deleteProgress') return;
      if (msg.runId !== runId) return;
      const d = msg.data || {};
      merge(d);
      if (d.phase === 'item' && d.id) {
        patchRow(d.id, d.state, d.message);
        if (d.state !== 'ok') { fails.push({ id: d.id, message: d.message || '未说明' }); lastFails.push(d.id); }
      }
      paint();
    }
    chrome.runtime.onMessage.addListener(onProgress);

    const tick = setInterval(() => {
      const idle = Math.round((Date.now() - last.at) / 1000);
      if (idle >= 20) {
        $('progPulse').textContent = '⚠ ' + idle + 's 没进展，可能在重试或撞限流';
        $('prog').classList.add('warn');
      } else if (idle >= 6) {
        $('progPulse').textContent = '⏳ ' + idle + ' 秒没动静';
      } else {
        $('progPulse').textContent = '';
      }
      $('delHint').textContent = '删除中 · 已跑 ' + Math.round((Date.now() - t0) / 1000) + ' 秒';
    }, 500);

    try {
      /* 带上 id -> 户 的映射：后台删的是裸对象 ID，路径里没有 act_，
         不带这个映射它认不出该户是不是已经被 368 封了（codex 的原始删除探针）。 */
      const acts = {};
      ids.forEach((id) => {
        const it = pool.find((x) => x.id === id);
        if (it && it.actId) acts[id] = String(it.actId).replace(/^act_/, '');
      });
      const started = await call({ type: 'deleteAds', ids, runId, concurrency: 10, acts });
      if (!started || !started.started) throw new Error((started && started.error) || '后台没接上删除任务');
      $('delHint').textContent = '删除中（后台跑，关掉这个窗口也不会停）…';

      /* 轮询后台任务：弹窗中途关掉再打开也能接上同一条进度 */
      let snap = null;
      for (;;) {
        await new Promise((r) => setTimeout(r, 600));
        const st = await call({ type: 'jobState' });
        const job = st && st.job;
        if (!job) break;
        merge(job);
        paint();
        if (job.finished) { snap = job; break; }
      }

      const results = (snap && snap.results) || [];
      const map = new Map(results.map((x) => [x.id, x]));
      items.forEach((it) => {
        const res = map.get(it.id);
        if (!res) return;
        it.state = res.state;
        it.message = res.message;
      });
      /* 删掉的从列表里摘掉：剩下的就是还没删成的，不用在几百行里找哪条还红着 */
      const gone = new Set(results.filter((x) => x.state === 'ok').map((x) => String(x.id)));
      if (gone.size) {
        items = items.filter((it) => !gone.has(String(it.id)));
        gone.forEach((id) => selected.delete(id));
      }
      renderItems();
      /* 关窗期间错过的失败项，这里补回来 */
      const seenFail = new Set(fails.map((f) => f.id));
      results.forEach((r) => {
        if (r.state === 'ok' || seenFail.has(r.id)) return;
        fails.push({ id: r.id, message: r.message || '未说明' });
        lastFails.push(r.id);
      });

      const ok = results.filter((x) => x.state === 'ok').length;
      const bad = total - ok;
      $('progFill').style.width = '100%';
      $('prog').classList.add(bad ? 'warn' : 'done');
      $('progMain').textContent = '完成：成功 ' + ok + ' / ' + total + ' 条' + (bad ? '，失败 ' + bad + ' 条' : '');
      $('progEta').textContent = '用时 ' + fmtSec((Date.now() - t0) / 1000);
      const dead = results.filter((x) => x.state === 'fail' && /帖子|创意/.test(String(x.message || ''))).length;
      const fixed = results.filter((x) => x.repaired).length;
      $('progStat').textContent = '失败 ' + bad + ' 条'
        + (fixed ? ' · 其中 ' + fixed + ' 条替换失效创意后删掉' : '')
        + (dead ? '（' + dead + ' 条帖子已失效，Meta 拒绝删除）' : '')
        + (skipped ? ' · 跳过非当前账户 ' + skipped + ' 条' : '');
      $('progPulse').textContent = bad ? '可展开下面看失败原因' : '';
      $('delHint').textContent = '完成：成功 ' + ok + ' / ' + total + (skipped ? '（跳过其他账户 ' + skipped + ' 条）' : '');

      if (fails.length) {
        const groups = groupFails(fails);
        $('failBox').classList.remove('hidden');
        $('failSum').textContent = '失败 ' + fails.length + ' 条 · 涉及 ' + groups.length + ' 种情况（点开看）';
        $('failList').textContent = '';
        groups.slice(0, 20).forEach((g) => {
          const div = document.createElement('div');
          const b = document.createElement('b');
          const who = String(g.actId).replace(/^act_/, '');
          const acc = accounts.find((a) => a.id === who);
          b.textContent = (acc ? acc.name + ' · ' : '') + who;
          div.appendChild(b);
          div.appendChild(document.createTextNode('（' + g.ids.length + ' 条）：' + g.reason));
          $('failList').appendChild(div);
        });
        const top = groups[0];
        $('progPulse').textContent = '主要卡在 ' + (top.reason.length > 26 ? top.reason.slice(0, 26) + '…' : top.reason);
      }
      /* 整批停下和「逐条失败」是两件事：前者要人去处理一个账户级状态，
         后者只要重试某几条。共用一句「失败 N 条」会让人拿着失败清单一条条试。 */
      if (snap && snap.stopped && snap.blocked) {
        $('delHint').textContent = snap.tokenDead ?
          '整批已停下：授权失效，后面的请求都会以同样的方式失败。去 Meta 后台重新登录刷新授权，回来只继续没删掉的那些（已删除的不受影响）。' :
          '整批已停下：' + snap.blocked;
        $('progPulse').textContent = snap.tokenDead ? '⚠ 授权失效（不是这些广告删不掉）' : '⚠ ' + snap.blocked;
      }
      toast('删除完成 ' + ok + '/' + total, ok === total ? 'ok' : 'warn', 3500);
    } catch (e) {
      toast(e.message, 'err', 4000);
      $('delHint').textContent = '删除失败：' + e.message;
      $('prog').classList.add('warn');
      $('progPulse').textContent = '⚠ 中断：' + e.message;
    } finally {
      clearInterval(tick);
      chrome.runtime.onMessage.removeListener(onProgress);
      $('delBtn').disabled = false;
      $('stopDelBtn').classList.add('hidden');
    }
  }

  /* 用户点「停止」：只停本轮 runId，不误伤下一轮 */
  async function stopDelete() {
    try { await call({ type: 'stopDelete', runId: currentRunId }); } catch (e) {}
    $('progPulse').textContent = '⏹ 已请求停止，正在收尾…';
    $('prog').classList.add('warn');
  }

  async function saveIgnored() {
    await chrome.storage.local.set({ [IGNORE_KEY]: Array.from(ignored) });
  }

  function syncIgnoreBtn() {
    const u = $('unignoreBtn');
    if (u) {
      u.classList.toggle('hidden', ignored.size === 0);
      u.textContent = '恢复忽略的 ' + ignored.size + ' 条';
    }
  }

  /* 把删不掉的移出列表：不是假装删掉了，是下次扫描不再烦你 */
  async function ignoreLastFails() {
    const ids = (lastFails.length ? lastFails : items.filter((it) => it.state === 'fail').map((it) => it.id));
    if (!ids.length) { toast('这次没有失败项', 'info'); return; }
    ids.forEach((id) => ignored.add(id));
    await saveIgnored();
    items = items.filter((it) => !ignored.has(it.id));
    ids.forEach((id) => selected.delete(id));
    renderItems();
    syncIgnoreBtn();
    $('scanHint').textContent = '已把 ' + ids.length + ' 条移出列表（它们仍在账户里，只是这次没删成功）';
    toast('已忽略 ' + ids.length + ' 条', 'ok');
  }

  async function clearIgnored() {
    const n = ignored.size;
    ignored = new Set();
    await saveIgnored();
    syncIgnoreBtn();
    toast('已恢复 ' + n + ' 条，重新扫描会再次出现', 'info');
  }

  function exportList() {
    if (!items.length) { toast('还没扫描', 'err'); return; }
    const head = ['Ad ID', 'Ad Name', 'Account ID', 'Campaign ID', 'Ad Set ID', 'Status', 'Effective Status', 'Reason', 'Result'];
    const lines = [head.join(',')];
    items.forEach((it) => {
      lines.push([
        it.id, csv(it.name), it.actId, it.campaignId, it.adsetId, it.status, it.effectiveStatus,
        csv(it.reason), it.state === 'ok' ? 'deleted' : (it.state === 'fail' ? csv('failed: ' + it.message) : 'pending'),
      ].join(','));
    });
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '被拒广告清单-' + stamp() + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function csv(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  /* ---------------- 导入上户 ---------------- */
  /* 表头归一：小写、去空格/下划线/括号，中英文都能对上（"广告 ID（Ad ID）" → "广告idadid"） */
  function normHead(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/[\s_\-—()（）[\]【】.]/g, '')
      .trim();
  }

  /* 表格 → 广告 ID / 源户。csv、tsv、xlsx 走同一套提取逻辑 */
  function extractFromTable(headers, dataRows) {
    const head = headers.map(normHead);
    /* 先精确、再包含：FB 的导出表头有时是「广告 ID（Ad ID）」这种中英混排 */
    const findCol = (exact, loose) => {
      let i = head.findIndex((h) => exact.indexOf(h) >= 0);
      if (i < 0) i = head.findIndex((h) => h && loose.some((w) => h.indexOf(w) >= 0));
      return i;
    };
    const iAd = findCol(['adid', '广告id', '广告编号', 'ad编号', 'adnumber'], ['adid', '广告id', '广告编号']);
    const iName = findCol(['adname', '广告名称', '广告名'], ['adname', '广告名称']);
    /* 只认「Account ID / 广告账户 ID」，别把 Instagram Account ID 当账户 */
    const iAcc = head.findIndex((h) => h === 'accountid' || h === '广告账户id' || h === '账户id' || h === 'adaccountid');
    const iCampaign = head.findIndex((h) => h === 'campaignid' || h === '广告系列id' || h === '系列id');
    const iVideo = head.findIndex((h) => h === 'videoid' || h === '视频id');
    if (iAd < 0) {
      throw new Error('没找到广告 ID 列（认「Ad ID / 广告 ID / 广告编号」）。当前表头：'
        + headers.slice(0, 8).map((h) => String(h).trim()).filter(Boolean).join(' / '));
    }

    const ids = [];
    const names = {};
    const acts = {};
    let emptyIdRows = 0;
    dataRows.forEach((r) => {
      if (!r) return;
      const id = String(r[iAd] == null ? '' : r[iAd]).trim();
      if (!/^\d{6,}$/.test(id)) { emptyIdRows++; return; }
      ids.push(id);
      names[id] = iName >= 0 ? String(r[iName] || '').trim() : '';
      if (iAcc >= 0) {
        const act = String(r[iAcc] || '').trim().replace(/^act_/, '');
        if (act) acts[act] = (acts[act] || 0) + 1;
      }
    });

    /* 整张表的 ID 都是空的：这是「去标识符」的表，没法走 adcopies，
       但可以照表里剩下的东西重建。这里把「为什么不能复制」记下来，
       真正的判断交给 readExport（它会尝试 buildPlan）。 */
    if (!ids.length) {
      return {
        srcAct: '', ids: [], names: {}, emptyIdRows: emptyIdRows,
        noIds: true, rowCount: dataRows.length,
        hasCampaignId: iCampaign >= 0 && dataRows.some((r) => String(r && r[iCampaign] || '').trim() !== ''),
        hasVideoId: iVideo >= 0 && dataRows.some((r) => String(r && r[iVideo] || '').trim() !== ''),
      };
    }

    const srcAct = Object.keys(acts).sort((a, b) => acts[b] - acts[a])[0] || '';
    return { srcAct: srcAct ? 'act_' + srcAct : '', ids: Array.from(new Set(ids)), names, emptyIdRows };
  }

  async function readExport(file) {
    const name = String(file.name || '').toLowerCase();
    const isXlsx = /\.(xlsx|xlsm)$/.test(name);
    if (/\.xls$/.test(name)) {
      throw new Error('老式 .xls 读不了：请在 Excel / WPS 里另存为 .xlsx 再导入');
    }
    if (isXlsx) {
      const cleaner = window.FBAdCleaner;
      if (!cleaner || typeof cleaner.parseXlsx !== 'function') {
        throw new Error('xlsx 解析器没加载：重载一次扩展再试');
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      let parsed;
      try {
        parsed = await cleaner.parseXlsx(buf);
      } catch (e) {
        throw new Error('这个 xlsx 读不动：' + ((e && e.message) || e));
      }
      if (!parsed.rows || !parsed.rows.length) throw new Error('这个 xlsx 里没有数据行');
      const out = extractFromTable(parsed.headers, parsed.rows);
      out.kind = 'xlsx';
      out.sheets = 1;
      out.headers = parsed.headers;
      out.rows = parsed.rows;
      return out;
    }

    const text = await file.text();
    const firstLine = text.slice(0, text.indexOf('\n') + 1 || text.length);
    const delim = firstLine.indexOf('\t') >= 0 ? '\t' : ',';
    const rows = splitRows(text, delim);
    if (!rows.length) throw new Error('文件是空的');
    const out = extractFromTable(rows[0], rows.slice(1));
    out.kind = delim === '\t' ? 'tsv' : 'csv';
    out.headers = rows[0];
    out.rows = rows.slice(1);
    return out;
  }

  /* 极简 CSV/TSV 解析：够用即可，支持双引号包裹与 "" 转义 */
  function splitRows(text, delim) {
    const rows = [];
    let row = [];
    let cell = '';
    let q = false;
    const src = text.replace(/^\ufeff/, '');
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (q) {
        if (c === '"') {
          if (src[i + 1] === '"') { cell += '"'; i++; } else q = false;
        } else cell += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c === '\r') { /* 跳过 */ }
      else cell += c;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /* 历史公示组合按 ID 选择；名称只用于显示，不推断验证状态。 */
  let advBusy = false;
  let advRequest = 0;
  /* 这个户能投的主页：表里的主页常来自源户，结果每条广告都被 Meta 拒掉。
     这里把户里真正能投的主页列出来，选一个就自动填上面的主页 ID。 */
  let pagesBusy = false;
  let pagesRequest = 0;
  /* 像素下拉用的是同一套防竞态：连点刷新、切户时旧结果丢掉 */
  let pixelsBusy = false;
  let pixelsRequest = 0;
  async function loadPages() {
    if (pagesBusy) return;
    pagesBusy = true;
    const request = ++pagesRequest;
    const sel = $('pageSel');
    const hint = $('pageHint');
    try {
      const target = targetAct();
      if (!target) {
        sel.textContent = '';
        sel.appendChild(opt('', '— 先在 Ads Manager 打开一个户 —'));
        hint.textContent = '地址栏要带 act=…，再点右上角刷新。';
        return;
      }
      sel.textContent = '';
      sel.appendChild(opt('', '正在拉取主页…'));
      await findWorker(true);
      const res = await call({ type: 'pages', actId: target });
      /* 拉的过程中用户可能已经切户：旧户的主页不能填进新户的下拉 */
      if (request !== pagesRequest || target !== targetAct()) return;
      const pages = (res && res.result && res.result.pages) || [];
      sel.textContent = '';
      if (!pages.length) {
        sel.appendChild(opt('', '— 这个户没有可投主页，请手填 —'));
        hint.textContent = '没拉到可投主页。检查这个户是否已把主页加到业务资产里。';
        return;
      }
      sel.appendChild(opt('', '— 选一个主页（' + pages.length + ' 个可选）—'));
      pages.forEach(function (p) {
        const label = p.name + (p.igName ? ' · IG @' + p.igName : ' · 无 IG');
        const o = opt(p.id, label);
        o.dataset.ig = p.igId || '';
        sel.appendChild(o);
      });
      const cur = String($('pageId').value || '').trim();
      const hit = pages.find((p) => p.id === cur);
      if (hit) sel.value = hit.id;
      const withIg = pages.filter((p) => p.igId).length;
      hint.textContent = '这个户能投 ' + pages.length + ' 个主页，其中 ' + withIg + ' 个绑了 Instagram；没绑 IG 的主页只会投 Facebook 版位。';
    } catch (e) {
      sel.textContent = '';
      sel.appendChild(opt('', '— 拉取失败，请手填 —'));
      hint.textContent = '拉主页出错：' + ((e && e.message) || e);
    } finally {
      pagesBusy = false;
    }
  }

  /* 这个户的像素清单：下拉让人自己挑，**不自动替换**。
     跨户导入时表里带的是源户的像素，目标户没权限就 code 200 · subcode 1815045。
     2026-11-28 之前的做法是「表里那个不在清单里 → 问一句要不要换成第一个」，
     可那句 confirmAsk 在批量模式下恒为 true（见本文件顶部），等于静默换掉归因。
     现在只把清单摆出来：换不换、换成哪个，由人在这里选或去表里改。 */
  async function loadPixels() {
    if (pixelsBusy) return;
    pixelsBusy = true;
    const request = ++pixelsRequest;
    const sel = $('pixelSel');
    const hint = $('pixelHint');
    try {
      const target = targetAct();
      if (!target) {
        sel.textContent = '';
        sel.appendChild(opt('', '— 先在 Ads Manager 打开一个户 —'));
        hint.textContent = '地址栏要带 act=…，再点右上角刷新。';
        return;
      }
      sel.textContent = '';
      sel.appendChild(opt('', '正在拉取像素…'));
      await findWorker(true);
      const res = await call({ type: 'gv', path: target + '/adspixels', qs: { fields: 'id,name,last_fired_time', limit: '100' } });
      /* 拉的过程中切了户：旧户的像素不能填进新户的下拉 */
      if (request !== pixelsRequest || target !== targetAct()) return;
      const rows = (res && res.r && Array.isArray(res.r.data)) ? res.r.data : [];
      const more = !!(res && res.r && res.r.paging && res.r.paging.next);
      sel.textContent = '';
      if (!rows.length) {
        sel.appendChild(opt('', '— 这个户一个像素都没有 —'));
        hint.textContent = '转化目标（Offsite Conversions / Value）必须挂在像素上，没有像素一条都投不出去。去 BM → 数据源 → 像素，把这个户该用的像素分配给这个户。';
        return;
      }
      sel.appendChild(opt('', '— 选一个像素（' + rows.length + (more ? '+' : '') + ' 个）—'));
      rows.forEach(function (p2) {
        const label = String(p2.name || '（没名字）') + ' ' + String(p2.id || '');
        sel.appendChild(opt(String(p2.id || ''), label));
      });
      const cur = String($('pixelId').value || '').trim();
      const hit = rows.some(function (p2) { return String(p2.id) === cur; });
      if (hit) sel.value = cur;
      hint.textContent = '这个户有 ' + rows.length + (more ? '+（还有下一页没读完）' : '') + ' 个像素'
        + (cur ? (hit ? '；表里带的 ' + cur + ' 在里面。' : '；表里带的 ' + cur + ' 不在这一页里。') : '；表里没带像素。');
    } catch (e) {
      sel.textContent = '';
      sel.appendChild(opt('', '— 拉取失败 —'));
      hint.textContent = '拉像素出错：' + ((e && e.message) || e);
    } finally {
      pixelsBusy = false;
    }
  }

  /* 导入体检：把 buildPlan 的提醒按「会建不出来」和「只是提醒」分开列。
     原来只在 planHint 里露前两条，素材缺失这种致命项根本看不到，用户点下去才发现全红。 */
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  /* 体检分级：把 buildPlan 的提醒翻成「挡不挡得住」的四档。
     2026-11-28 之前是按中文正则猜 hard/soft（/建不出来|会被拒|拒建|.../），
     猜错的代价很实在：一条「视频读不到」被当硬伤，人就不敢跑了，
     可那批视频明明能建（真机：GET 全 100/33 的视频照样建出创意）；
     反过来一条「系列用的是最低 ROAS 但组不是转化价值」被当软提醒，
     跑下去整系列被打回。现在按「这句话在说什么事」分级，不按措辞猜。

     block    —— 不改就必然建不出来（缺视频号、缺落地链接、缺像素、认不出形态）
     deferred —— 现在判不了，建到那一步 Meta 才会回话（视频归属、素材在不在库里）
     warn     —— 建得出来，但和表里写的不是一回事（降级、有值没发、认不出的值）
     unknown  —— 我们自己没查到（接口报错、超时），不当成结论 */
  const IV_BLOCK = /(建不出来|会被拒|会被拒建|拒建|没有视频 ID|没有落地链接|没有图片 hash|缺素材|一个都没有|认不出创意形态|会被拒）|没有像素|没读到像素)/;
  const IV_DEFERRED = /(账户素材库里没直接列出|素材库里没直接列出|视频.*读不到|读不到.*视频|视频.*不可读|Permalink|FB Path Key|Ad Set ID)/;
  const IV_WARN = /(没认出来|按 .+ 建|降级|没发出去|写着 No|会被忽略|按每行的来|没填|为空)/;
  function classifyIssue(w) {
    const t = String(w || '');
    if (IV_BLOCK.test(t)) return 'block';
    if (IV_DEFERRED.test(t)) return 'deferred';
    if (IV_WARN.test(t)) return 'warn';
    return 'warn';
  }
  function splitIssues(warn) {
    const g = { block: [], warn: [], deferred: [], unknown: [] };
    (warn || []).forEach((w) => { g[classifyIssue(w)].push(String(w)); });
    /* 老调用点还在读 hard / soft，用 getter 兜着，免得漏改一处就 undefined.length 崩 */
    Object.defineProperty(g, 'hard', { get: function () { return g.block; } });
    Object.defineProperty(g, 'soft', { get: function () { return g.warn.concat(g.deferred, g.unknown); } });
    return g;
  }
  /* 体检摘要一句话：先说「挡不挡得住」，再说条数。
     明细默认收起来——2026-11-27 用户反馈「提示太多太占位置」，
     五条长句把「这份表能不能建」的结论挤没了。
     deferred 单独说一句：那一类是「现在判不了、建到那一步才有答案」，
     混进「提醒」会让人以为可以无视，混进「建不出来」又会让人不敢跑。 */
  /* splitIssues 的返回值本来就是四档齐全的对象；这里再兜一层，
     是为了让「只有 hard/soft 两个键」的老调用点（存档反序列化、旧缓存）不至于抛错——
     抛在渲染上等于整个体检面板白屏，比文案少一句严重得多。 */
  function normGroups(g) {
    const src = g || {};
    const pick = function (a, b) {
      if (Array.isArray(src[a])) return src[a];
      if (b && Array.isArray(src[b])) return src[b];
      return [];
    };
    return {
      block: pick('block', 'hard'),
      warn: pick('warn', 'soft'),
      deferred: pick('deferred'),
      unknown: pick('unknown'),
    };
  }
  function issuesSummary(g0) {
    const g = normGroups(g0);
    const total = g.block.length + g.warn.length + g.deferred.length + g.unknown.length;
    if (!total) return '';
    const parts = [];
    if (g.block.length) parts.push(g.block.length + ' 处会建不出来');
    if (g.warn.length) parts.push(g.warn.length + ' 处和表里不一致');
    if (g.deferred.length) parts.push(g.deferred.length + ' 处建到那一步才知道');
    if (g.unknown.length) parts.push(g.unknown.length + ' 处没查成');
    if (g.block.length) return parts.join('，') + '——先把「建不出来」这几条处理掉。';
    return parts.join('，') + '——都不挡建，可以跑。';
  }
  function renderPlanIssues(warn) {
    const box = $('planIssues');
    const sum = $('planIssuesSum');
    const sumTxt = $('planIssuesSumTxt');
    const more = $('planIssuesMore');
    if (!box) return;
    const g = splitIssues(warn);
    const line = issuesSummary(g);
    if (!line) {
      box.innerHTML = '';
      box.classList.add('hidden');
      if (sum) { sum.classList.add('hidden'); sum.classList.remove('has-hard'); sum.setAttribute('aria-expanded', 'false'); }
      if (sumTxt) sumTxt.textContent = '';
      if (more) more.textContent = '展开';
      return;
    }
    const block = (title, list, cls) => (list.length
      ? '<div class="pi-head ' + cls + '">' + title + ' · ' + list.length + ' 条</div>'
        + list.map((t) => '<div class="pi-row">' + escHtml(t) + '</div>').join('')
      : '');
    box.innerHTML = block('会建不出来', g.block, 'hard')
      + block('和表里不一致', g.warn, 'soft')
      + block('建到那一步才知道', g.deferred, 'soft')
      + block('没查成', g.unknown, 'soft');
    if (sum) {
      sum.classList.remove('hidden');
      if (g.block.length) sum.classList.add('has-hard'); else sum.classList.remove('has-hard');
    }
    if (sumTxt) sumTxt.textContent = line;
    /* 默认收起：有硬问题时也不自动展开，摘下摘要那一行就够判断了。
       想逐条看的人点一下，展开状态记在 aria-expanded 上。 */
    if (sum && sum.getAttribute('aria-expanded') !== 'true') {
      box.classList.add('hidden');
      if (more) more.textContent = '展开';
    } else {
      box.classList.remove('hidden');
      if (more) more.textContent = '收起';
    }
  }

  /* 四步导航：1 选表 / 2 目标户 / 3 公示 / 4 执行。
     只改 data-stage，亮哪一格交给 CSS，JS 不碰样式细节。 */
  function setStage(n) {
    const pane = $('paneImport');
    /* 单测里的 DOM 桩不一定给 dataset，缺就跳过，别让纯逻辑测试因为样式挂掉 */
    if (!pane || !pane.dataset) return;
    const s = Math.max(1, Math.min(4, Number(n) || 1));
    pane.dataset.stage = String(s);
  }

  /* 上次在这个户提交成功过的广告主 / 付款方：同一户反复建，每次从下拉里重挑一遍很烦。
     只按户 ID 记，不跨户串——别的户验过的实体在这儿不一定认。
     2.7.39 起连 payer 一起记：某些地区（巴西等「适用通用监管」）建广告组必须同时给
     广告主和付费方，只记 beneficiary 会让每次重建都退回到「只填广告主——被 3858636 拒」
     这一步。字段名沿用 beneficiary/payer，旧存档只有 beneficiary 也能读。 */
  const LASTADV_KEY = 'm06.lastAdv';

  async function recallAdvertiser(act) {
    if (!act) return null;
    try {
      const bag = (await chrome.storage.local.get(LASTADV_KEY))[LASTADV_KEY] || {};
      const hit = bag[act];
      if (!hit) return null;
      const b = String(hit.beneficiary || '');
      if (!b) return null;
      return { beneficiary: b, payer: String(hit.payer || '') };
    } catch (e) { return null; }
  }

  async function rememberAdvertiser(act, beneficiary, payer) {
    if (!act || !beneficiary) return;
    try {
      const bag = (await chrome.storage.local.get(LASTADV_KEY))[LASTADV_KEY] || {};
      bag[act] = { beneficiary: String(beneficiary), payer: String(payer || ''), at: Date.now() };
      /* 只留最近 20 个户，别把 storage 撑大 */
      const keys = Object.keys(bag).sort((a, b) => (bag[b].at || 0) - (bag[a].at || 0));
      keys.slice(20).forEach((k) => { delete bag[k]; });
      await chrome.storage.local.set({ [LASTADV_KEY]: bag });
    } catch (e) { /* 记不住不影响主流程 */ }
  }

  /* wide：要不要跨户兜底找公示（见 06/content.js 里 advertiserCandidates 源 3 的注释）。
     默认 false —— 那条链要串行 3.3 秒，而 99% 的户本来就没配过公示，
     换来 0 个候选。只有用户主动点「其他户找一次」才走。
     导入时那三条链一律 false：等着的 3.3 秒全是白等。 */
  async function loadAdvertisers(opts) {
    const wide = !!(opts && opts.wide);
    const request = ++advRequest;
    advBusy = true;
    try { await loadAdvertisers0(request, wide); } catch (e) {
      if (request === advRequest) $('advHint').textContent = '拉候选出错：' + ((e && e.message) || e);
    }
    finally { if (request === advRequest) advBusy = false; }
  }

  async function loadAdvertisers0(request, wide) {
    const hint = $('advHint');
    const sel = $('advSel');
    await findWorker(true);
    if (request !== advRequest) return;
    /* Ads Manager 会在同一页切户，不能沿用上次 ping 的账户。 */
    const page = await call({ type: 'ping' });
    if (request !== advRequest) return;
    if (page && Object.prototype.hasOwnProperty.call(page, 'act')) {
      const act = String(page.act || '').replace(/^act_/, '');
      if (act !== currentAct) {
        currentAct = act;
        syncCurrentAct();
        return loadAdvertisers({ wide: wide });
      }
    }
    let target = targetAct();
    if (!target) {
      /* 刚打开弹窗时刷新还没跑完，或者本页地址没有 act= —— 先试着补一次 */
      hint.textContent = '正在确认当前账户…';
      await refresh();
      if (request !== advRequest) return;
      target = targetAct();
    }
    if (!target) {
      hint.textContent = '没拿到当前账户：先在 Ads Manager 里打开一个户（地址栏带 act=…）再点右上角刷新；'
        + '或者直接在下面手填已验证广告主和付款方的 ID。';
      return;
    }
    hint.textContent = '正在读取 ' + target + ' 的广告主信息公示…';
    sel.textContent = '';
    sel.appendChild(opt('', '正在拉取…'));
    let r;
    try {
      r = await call({ type: 'advertisers', actId: target, wide: wide });
    } catch (e) {
      if (request !== advRequest || target !== targetAct()) return;
      sel.textContent = '';
      sel.appendChild(opt('', '— 拉取失败，看下面的原因 —'));
      hint.textContent = '拉候选失败：' + ((e && e.message) || e);
      return;
    }
    if (request !== advRequest || target !== targetAct()) return;
    const out = (r && r.result) || {};
    if (out.actId && out.actId !== target) {
      hint.textContent = '返回的公示信息与目标账户不一致，请刷新。';
      return;
    }
    const cands = out.candidates || [];
    sel.textContent = '';
    sel.appendChild(opt('', '— 选一个已验证广告主，或在下面手填 ID —'));
    cands.forEach(function (c) {
      const o1 = document.createElement('option');
      o1.value = JSON.stringify([c.beneficiary, c.payer]);
      const b = c.beneficiaryName ? c.beneficiaryName + ' [' + c.beneficiary + ']' : (c.beneficiary || '未填广告主');
      const used = c.count ? ' · 已用 ×' + c.count : '';
      o1.textContent = b + used + ' · ' + (c.source || '该户公示');
      o1.title = (c.sources || [c.source]).join(' + ');
      sel.appendChild(o1);
    });
    if (!cands.length) {
      sel.value = '';
      hint.textContent = out.error || ('扫描 ' + (out.scanned || 0) + ' 个广告组，未找到可用公示 ID。'
        + '在目标户手动保存一组公示后刷新，或手填广告主的数字 ID。');
      if ((out.debug || []).length) hint.textContent += ' ' + out.debug.join('；');
      /* 本户没读到、且这次没跨户找过，才把兜底按钮露出来。
         已经跨户找过还没有，就没必要再给一次同样的机会。 */
      $('advWide').classList.toggle('hidden', wide);
      return;
    }
    $('advWide').classList.add('hidden');
    const b = $('beneficiary').value.trim();
    const p = $('payer').value.trim();
    const match = cands.find((c) => c.beneficiary === b && c.payer === p);
    let memoLine = '';
    if (match) sel.value = JSON.stringify([match.beneficiary, match.payer]);
    else if (!b && !p) {
      /* 先看这个户上次用的是谁，再考虑账户默认公示 */
      const memo = await recallAdvertiser(target);
      const memoB = memo ? memo.beneficiary : '';
      const hit = memoB ? cands.find((c) => c.beneficiary === memoB) : null;
      if (hit) {
        sel.value = JSON.stringify([hit.beneficiary, hit.payer]);
        applyAdvertiserSelection();
        memoLine = '上次在这个户用的是 ' + memoB + (hit.payer ? ' / 付款方 ' + hit.payer : '') + '，已经带回。';
      } else if (memoB) {
        $('beneficiary').value = memoB;
        if (memo.payer) $('payer').value = memo.payer;
        memoLine = '上次在这个户用的是 ' + memoB + (memo.payer ? ' / 付款方 ' + memo.payer : '')
          + '，这次候选里没读到' + (memoB ? '它' : '') + '——先替你填上，提交前确认它还验得过。';
      } else if (cands[0].rank === 0 || (cands.length === 1 && !out.partial)) {
        /* 只自动选「账户默认公示」（户里真实配置）；历史组合不替用户猜 */
        sel.value = JSON.stringify([cands[0].beneficiary, cands[0].payer]);
        applyAdvertiserSelection();
      } else sel.value = '';
    } else sel.value = '';
    const srcLine = (out.sources || []).length ? '来源：' + out.sources.join(' / ') + '。' : '';
    const accLine = out.account && out.account.name ? '目标户：' + out.account.name + '。' : '';
    hint.textContent = accLine + srcLine + '共 ' + cands.length + ' 个可选项（扫描 ' + (out.scanned || 0)
      + ' 个广告组）。付款方一般留空——有些地区（巴西等「适用通用监管」）建广告组要同时给广告主和付费方，'
      + '那种户留空会自动按广告主同一个实体申报，并在结果里说明。'
      + (memoLine ? ' ' + memoLine : '')
      + (cands.length > 1 && !sel.value && !memoLine ? '在上面的下拉里挑一个。' : '')
      + ((out.hints || []).length ? ' ' + out.hints.join('；') : '')
      + ((out.debug || []).length ? ' ' + out.debug.join('；') : '');
  }

  function applyAdvertiserSelection() {
    const value = $('advSel').value;
    if (!value) return;
    const pair = JSON.parse(value);
    $('beneficiary').value = pair[0];
    /* 候选里带付款方就一起回填。以前这里一律清空，理由是「界面上去掉这个字段、
       多数地区只认广告主」——但「适用通用监管」的地区（巴西等）建广告组时
       两个都要，清空等于每次都退回到会被 3858636 拒的那一步。
       界面仍然不单独露这个输入框；它只是跟着「该户已配置的组合」走。 */
    $('payer').value = String(pair[1] || '');
  }
  /* 表里没有 ID 时：照表重建。工作池提交，执行体持有系列检查点。 */
  /* ---------------- 批量建到多个户 ---------------- */
  function parseActs(text) {
    return String(text || '')
      .split(/[\s,;、]+/)
      .map(function (s) { return s.replace(/^act_/i, '').trim(); })
      .filter(function (s) { return /^\d{5,}$/.test(s); })
      .filter(function (s, i, a) { return a.indexOf(s) === i; });
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function setBatchText(t) {
    const el = $('batchHint');
    if (el) { el.classList.remove('hidden'); el.textContent = t; }
  }

  /* ---------------- 开跑前体检 ----------------
     建之前把三件会挡住重建的事一次查清：支付方式、主页权限、像素。
     每一项都单独包超时，读不到就说读不到，不拖住整页。 */
  async function runPreflight() {
    const btn = $('preflightBtn');
    const out = $('preflightOut');
    const hint = $('preflightHint');
    /* targetAct() 返回的是 act_数字（不是裸 ID），拼 Graph 路径直接用；
       再加一层 act_ 会变成 act_act_123，接口查不到就成了「读失败」。 */
    const actId = targetAct();
    if (!actId) { toast('先切到目标广告户', 'err'); return; }
    btn.disabled = true;
    btn.textContent = '体检中…';
    out.classList.remove('hidden');
    hint.textContent = '';
    const rows = [];
    const draw = function () {
      const bad = rows.filter(function (r) { return r.ok === false; }).length;
      out.innerHTML = '<div class="pi-head ' + (bad ? 'hard' : 'soft') + '">'
        + (bad ? bad + ' 项会挡住重建'
          : (rows.filter(function (r) { return r.ok === true; }).length === rows.length && rows.length === 3
            ? '三项都满足，可以跑'
            : '查到 ' + rows.filter(function (r) { return r.ok === true; }).length + ' 项满足 / 共 3 项'))
        + '</div>'
        + rows.map(function (r) {
          return '<div class="pi-row">' + (r.ok === true ? '✓ ' : r.ok === false ? '✗ ' : '… ')
            + escHtml(r.title)
            + (r.detail ? '<br><span class="hint">' + escHtml(r.detail) + '</span>' : '')
            + '</div>';
        }).join('');
    };
    const slow = function (p, ms) {
      return Promise.race([
        p.catch(function () { return null; }),
        new Promise(function (res) { setTimeout(function () { res(null); }, ms); }),
      ]);
    };

    /* billing / pages 的 content 侧都套了一层 {result: …}，call() 取的是外层 r.result，
       所以这里还要再拆一层；gv 是 {r: …}。拆错的表现是「明明有卡却打 ✗」。 */
    rows.push({ ok: null, title: '支付方式', detail: '查询中…' }); draw();
    const bi0 = await slow(call({ type: 'billing', actId: actId }), 6000);
    const bi = (bi0 && bi0.result) || null;
    if (!bi) {
      rows[0] = { ok: null, title: '账户与支付方式', detail: '没读到（页面侧超时或报错），重建时会由节点预检再拦一次' };
    } else if (bi.canCreateAds) {
      rows[0] = { ok: true, title: '账户与支付方式', detail: bi.hasFunding ? ('已绑 ' + ((bi.funding && bi.funding.display_string) || '支付方式')) : '预付账户，余额可用' };
    } else if ((bi.accountStatus != null && Number(bi.accountStatus) !== 1) || Number(bi.disableReason || 0)) {
      rows[0] = { ok: false, title: '账户与支付方式', detail: '这个户被停用/限制了（状态 ' + (bi.accountStatus == null ? '未知' : bi.accountStatus) + '，停用原因 ' + (Number(bi.disableReason || 0) || '未知') + '）。有卡也建不出来，先去 Ads Manager 看账户质量页。' };
    } else {
      rows[0] = { ok: false, title: '账户与支付方式', detail: '这个户没有有效支付方式，Meta 会拒掉每条广告。先去「账单与支付」加卡。' };
    }
    draw();

    rows.push({ ok: null, title: '主页权限', detail: '查询中…' }); draw();
    const pg0 = await slow(call({ type: 'pages', actId: actId }), 6000);
    const pg = (pg0 && pg0.result) || null;
    const pgList = (pg && Array.isArray(pg.pages)) ? pg.pages : null;
    const pgErr = (pg && Array.isArray(pg.errors)) ? pg.errors : [];
    const want = String(($('pageId') && $('pageId').value) || '').trim();
    if (!pgList) {
      rows[1] = { ok: null, title: '主页权限', detail: '没读到主页列表（页面侧超时或报错），重建时会由主页守卫再拦一次' };
    } else if (!pgList.length && pgErr.length) {
      /* 查询自己报错时把空数组当成「确实没有主页」是误判 —— 那是没查成 */
      rows[1] = { ok: null, title: '主页权限', detail: '主页接口报错，没查成：' + pgErr.slice(0, 2).join('；') };
    } else if (!pgList.length) {
      /* 清单为空只说明「me/accounts 与该户 promote_pages 都没给东西」，不等于建不出来：
         2026-11-28 真机实测，promote_pages 是空数组的户（act_900000000000019、act_900000000000028）
         照样能用不在清单里的主页建出创意和广告，全 200。所以这里只提示，判 ✗ 会把人拦在门外。 */
      rows[1] = { ok: null, title: '主页权限', detail: '没读到可用主页清单（me/accounts 与该户 promote_pages 都是空的）。这不代表一定建不出来——真机实测过清单为空的户照样能建。真没权限时 Meta 会回 code 10。' };
    } else if (!want) {
      rows[1] = { ok: null, title: '主页权限', detail: pgList.length + ' 个可用主页，但「主页 ID」还空着 —— 点重建会先让你填' };
    } else if (pgErr.length) {
      /* 列表里有一部分 + 接口还在报错 = 没查全，这时候说「填的不在列表里」是在倒因为果 */
      rows[1] = { ok: null, title: '主页权限', detail: '主页接口报了错，只读到 ' + pgList.length + ' 个，没查全：' + pgErr.slice(0, 2).join('；') };
    } else if (pgList.map(function (p) { return String(p.id || ''); }).indexOf(want) < 0) {
      /* 不在清单里 ≠ 用不了。2026-11-28 真机实测：promote_pages 是空数组的户
         （act_900000000000019、act_900000000000028）照样能用清单外的主页建出创意和广告，全 200。
         这里判 ✗ 会把人拦在门外，判 ✓ 又是替 Meta 保证，所以只能记「未知」。 */
      rows[1] = { ok: null, title: '主页权限', detail: '填的 ' + want + ' 不在读到的 ' + pgList.length + ' 个主页里。这不代表一定用不了——真机实测过清单外的主页照样能建，真没权限时 Meta 会回 code 10。要保险就从下拉里挑一个。' };
    } else {
      rows[1] = { ok: true, title: '主页权限', detail: pgList.length + ' 个可用主页，填的 ' + want + ' 在里面' };
    }
    draw();

    rows.push({ ok: null, title: '像素', detail: '查询中…' }); draw();
    const px = await slow(call({ type: 'gv', path: actId + '/adspixels', qs: { fields: 'id,name', limit: '100' } }), 6000);
    const pxResp = (px && px.r) || null;
    const pxList = (pxResp && Array.isArray(pxResp.data)) ? pxResp.data : null;
    /* 分页：只拿了一页就断言「不属于这个户」会误伤（100 个像素以上的户不少见） */
    const pxMore = !!(pxResp && pxResp.paging && pxResp.paging.next);
    const wantPx = String(($('pixelId') && $('pixelId').value) || '').trim();
    if (!pxList) {
      rows[2] = { ok: null, title: '像素', detail: '没读到像素列表（页面侧超时或报错）' };
    } else if (!pxList.length) {
      /* 一个像素都没有就是建不出来：转化目标必须挂像素（code 200 · subcode 1815045）。
         不再提供「降成链接点击」这个选项——那是把表里的转化广告改成点击广告。 */
      rows[2] = { ok: false, title: '像素', detail: '这个户一个像素都没有。「转化量」目标必须挂像素，否则 code 200 · subcode 1815045，一条都投不出去。去 BM → 数据源 → 像素，把这个户该用的像素分配给它，或者换一份像素属于这个户的表。' };
    } else if (wantPx && pxList.map(function (p) { return String(p.id || ''); }).indexOf(wantPx) < 0) {
      const mid = pxList.map(function (p) { return p.id + (p.name ? '（' + p.name + '）' : ''); }).join('、');
      rows[2] = pxMore
        ? { ok: null, title: '像素', detail: '这一页里没有 ' + wantPx + '，但还有下一页没读完，没法说它不属于这个户。这一页有：' + mid }
        : { ok: false, title: '像素', detail: '填的像素 ' + wantPx + ' 不属于这个户（code 200 · subcode 1815045）。这里能用：' + mid };
    } else {
      rows[2] = { ok: true, title: '像素', detail: pxList.length + ' 个可用像素' + (wantPx ? '，填的 ' + wantPx + ' 在里面' : '') };
    }
    draw();

    const bad = rows.filter(function (r) { return r.ok === false; }).length;
    const unk = rows.filter(function (r) { return r.ok !== true && r.ok !== false; }).length;
    hint.textContent = bad
      ? '先处理上面打 ✗ 的，再点重建。'
      : (unk ? '还有 ' + unk + ' 项没查成（… 那些）—— 直接跑也行，重建时会由那一道守卫再拦一次。'
             : '三项都查到了、都满足，可以跑。');
    btn.disabled = false;
    btn.textContent = '开跑前体检';
  }

  function renderBatchLog(log) {
    const el = $('batchLog');
    if (!el) return;
    const okN = log.filter(function (x) { return x.ok; }).length;
    const failed = batchFailureTotals(log);
    el.classList.remove('hidden');
    el.innerHTML = '<div class="pi-head ' + (okN === log.length ? 'soft' : 'hard') + '">批量结果：' + okN + ' / ' + log.length + ' 个户建完 · 广告' + failureCountText(failed) + '</div>'
      + log.map(function (x) {
        return '<div class="pi-row">act_' + escHtml(x.act) + '：' + (x.ok ? '已建完' : escHtml(x.error || '失败'))
          + ' · 广告' + failureCountText(x) + '</div>';
      }).join('');
  }

  /* 确认有一个能应答的 Ads Manager 页签，返回它的 id。没有就自己开一个。

     这里以前叫 switchToAct：改地址栏把页签导航到目标户，再轮询等它重新加载、
     重新取令牌。那是把「页签停在哪个户」当成了建广告的前提，而它其实不是——
     内容脚本发的每一条请求路径里都带 act_<目标户>（见 06/content.js 的 api()），
     令牌是同一个登录身份下的同一种令牌，跟地址栏那个 act 毫无关系。
     副作用却很大：每换一个户就要整页重载一次，重载期间页面里的令牌还没露出来，
     于是干等；等不到就当失败——批量建 5 个户，光这一项就是好几分钟。

     现在只做两件事：有页签就用它（停在哪个户都无所谓）；
     一个都没有就后台开一个（不抢焦点），等它把令牌露出来。

     为什么非得有一个 adsmanager 页签：令牌只存在于那个页面的资源里
     （performance 条目 + 内联脚本），扩展自己发不出 Graph 请求。
     这是唯一需要页面的地方，但页面停在哪个户完全无关。 */
  async function ensureWorkerTab(note) {
    const hit = await findWorker(true);
    /* 命中就记下来。findWorker 自己也会记，但它可能被换掉/被桩掉，
       这里再记一次是让「这一轮就用这个页签」这件事有唯一出口。 */
    if (hit) { workerTabId = hit; if (note) note(); return hit; }
    const url = 'https://adsmanager.facebook.com/adsmanager/manage/campaigns';
    let tabId = 0;
    try {
      tabId = await new Promise(function (res, rej) {
        /* active:false —— 后台开，不把用户的窗口抢走。他只是想建广告，不是想看这个页 */
        chrome.tabs.create({ url: url, active: false }, function (tab) {
          const e = chrome.runtime.lastError;
          if (e) rej(new Error(String(e.message || e))); else res((tab && tab.id) || 0);
        });
      });
    } catch (e) {
      throw new Error('打不开 Ads Manager 页签：' + ((e && e.message) || e)
        + '。手动打开 adsmanager.facebook.com 再试一次。');
    }
    if (!tabId) throw new Error('打不开 Ads Manager 页签：手动打开 adsmanager.facebook.com 再试一次。');
    /* 新页签要跑完脚本、把令牌写进资源里，才能应答 ping。
       30 秒足够一次冷加载；超了多半是被拦在登录/两步验证上，那种情况等也没用。 */
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      await sleep(1500);
      if (batchStop) throw new Error('手动停止');
      if (note) note(Math.round((Date.now() - t0) / 1000));
      try {
        /* 能应答就算可用：内容脚本 ping 回来可能带 ok:false（令牌还没探通），
           但它已经在那个页面上跑起来了，后面的请求会自己重取令牌。 */
        const r = await chrome.tabs.sendMessage(tabId, { __m: 'm06', type: 'ping' });
        if (r) { workerTabId = tabId; rebuildTabId = 0; return tabId; }
      } catch (e) { /* 页面还在加载，下一次再试 */ }
    }
    throw new Error('新开的 Ads Manager 页签 30 秒没应答：可能卡在登录或两步验证上。'
      + '去那个页签看一眼，登录好再回来点重建。');
  }

  async function startBatchRebuild() {
    if (!importPlan || !importInfo.headers) { toast('先选一份表', 'err'); return; }
    if (rebuildBusy) { toast('正在跑，先等这一轮结束', 'warn'); return; }
    const acts = parseActs($('batchActs') ? $('batchActs').value : '');
    if (!acts.length) { toast('在「批量目标户」里一行填一个广告账户 ID（可以带 act_ 前缀）', 'err', 6000); return; }
    const go = confirmAsk('会把这份表依次建进 ' + acts.length + ' 个户：' + acts.slice(0, 5).join(' / ')
      + (acts.length > 5 ? ' 等' : '') + '。\n\n主页和像素都按表里的走，不自动换。'
      + '一户没建完不会停整批：它的进度会单独存好，整批跑完再逐个续。'
      + '页签不用切，停在哪个户都行——请求本来就按目标户发。中途可以点「停止」。确定开始？');
    if (!go) return;
    batchQuiet = true;
    batchStop = false;
    rebuildBusy = true;
    $('rebuildBtn').disabled = true;
    $('rbStop').disabled = false;
    if ($('batchBtn')) $('batchBtn').disabled = true;
    if ($('batchLog')) $('batchLog').classList.add('hidden');
    const log = [];
    /* 中途停下时的那句话：finally 里要把它接在「批量结束」后面，
       否则「存档留着，修好后可以续建」会被收尾那句直接盖掉。 */
    let stopNote = '';
    /* 没建完的户：进度已经停靠成单独一份，整批继续往下跑。 */
    const leftOver = [];
    try {
      /* 页签只确认一次：整轮批量都复用它，不再按户导航。
         以前每户都导航一次，页签一重载就有一段「令牌还没露出来」的空窗，
         轮询等它的那段时间纯粹是白等。
         现在多了一个前提：有 OAuth 令牌时根本不需要页签——
         请求由离屏文档里那份 content.js 发，页签有没有、停在哪都无所谓。
         只有没令牌（还在借页面令牌那条老路）时，才需要一个 adsmanager 页签当宿主。 */
      if (!(await oauthReady())) {
        await ensureWorkerTab(function () {
          setBatchText('页签就绪，开始按户建 …');
        });
      } else {
        setBatchText('不用开页签（已有长期令牌），开始按户建 …');
      }
      for (let i = 0; i < acts.length; i++) {
        const act = acts[i];
        if (batchStop) { log.push({ act: act, ok: false, error: '手动停止' }); continue; }
        setBatchText('[' + (i + 1) + '/' + acts.length + '] act_' + act + ' 开始建 …');
        let done = false;
        let doneRunId = '';
        let failureStats = { failedAds: null, failedAdsPartial: true };
        try {
          /* 存档是单户的，上一户跑完就清掉，免得下一户把别人的进度当成自己的。
             但**下一户一开始就不许删**：这一户可能没建完（见下面 r.fatal 那段），
             删了续建就接不上了。 */
          const r = await startRebuild0({ act: act });
          if (r && r.runId) doneRunId = r.runId;
          failureStats = await batchFailureStats(act, r);
          /* 三种「没建完」都要接住，不能只看 r.fatal：
             ① r 是 undefined —— startRebuild0 里一堆守卫是裸 `return;`
                （拾表前、主页不可用、广告主没选、账户确认失败、缺支付方式…）；
             ② r.fatal 有值 —— 368 / 配额 / 令牌 / 请求停止；
             ③ r.fatal 为空但 r.complete === false —— 这一轮跑完，但存档里
                仍有未完成系列（`saved.finished` 才是权威，见 bg/06.js:1145）。
             以前只判 ② 的反面，于是 ①③ 都被当成「这一户建好了」，
             下一户接着建、还把 `m06.rebuild` 删掉，用户想续建也接不上（codex 第 2 条）。 */
          if (!r || r.fatal || !r.complete) {
            /* 这一户没建完：记失败、保留存档、停下整批。
               原来这里不管返回什么都记 ok:true、接着建下一户，
               于是「取不到授权」被当成「这户建好了」，下一户继续撞同一个坑，
               而且 `m06.rebuild` 早被删掉，用户想续建也接不上（codex 第八轮第 4 条）。 */
            const why = !r
              ? '这一户没开始建（面板上的前置检查没过，看面板里那句提示）'
              : (r.fatalMessage || r.fatal || '这一轮跑完，但存档里还有系列没建完');
            log.push(Object.assign({ act: act, ok: false, error: why }, failureStats));
            /* 368 是账户级的，不是这一户的错，也不是后面那些户的错。
               撞上之后默认停（越撞恢复越慢），但要给用户一个明确的岔口：
               剩下的户要不要继续。不问就一律停，等于把「换个户还能建」也堵死了；
               不问就一律继续，等于让用户以为程序替他决定了。
               注意 continue 会跳过下面清存档那段——这一户没建完，存档必须留着。 */
            if (r && r.fatal === 'TEMP_BLOCKED') {
              const rest = acts.length - i - 1;
              if (rest > 0 && askContinueAfterBlock(act, rest)) {
                /* 先停靠再继续：不 park 的话下一户会把这份存档整个覆盖掉，
                   下面那句话就成了假话（存档是单份的，见 PARK_KEY 那段注释）。 */
                const kept = await parkRebuild(act);
                if (kept === 'fail') {
                  /* 存不下就别往下换了：下一户 beginRebuild 会把主槽整个覆盖，
                     这一户的进度就真没了。停在这里，让人先腾出空间/修好 storage。 */
                  log.push(Object.assign({ act: act, ok: false, error: '进度没存下来（本地存储写不进去）' }, failureStats));
                  stopNote = '批量收在这里：act_' + act + ' 撞上 368，'
                    + '而且这一户的进度没能单独存下来。'
                    + '现在换下一户会把这份进度覆盖掉，所以先停下——'
                    + '清点一下浏览器存储空间再重试。';
                  setBatchText(stopNote);
                  break;
                }
                stopNote = 'act_' + act + ' 撞上 368，按你的选择继续建剩下的户；'
                  + (kept === 'saved'
                    ? '这一户的进度已经单独存好，等它恢复后回来点「重建到目标户」能接着建。'
                    : '（这一户还没建出东西，没什么可续的。）');
                setBatchText(stopNote);
                continue;
              }
              /* 用户选择「剩下的先不建」：整批就收在这里。
                 这里不需要停靠——循环马上 break，m06.rebuild 这份存档位本身就还在，
                 再存一份只会多出一份可能过期的副本。 */
              stopNote = '批量收在这里：act_' + act + ' 撞上 Meta 的频率限制（code 368）。'
                + '存档留着——等 30～60 分钟，点「重建到目标户」就能接着建这一户。';
              setBatchText(stopNote);
              break;
            }
            /* 以前这里 break，一户出问题整批停摆——填十个户只能建成前两个。
               现在把这一户的进度停靠成单独一份，整批继续往下跑；
               收尾时把「哪几户没建完」一次报清楚，逐个点「重建到目标户」就能续。 */
            const keptC = await parkRebuild(act);
            leftOver.push({ act: act, why: why, kept: keptC });
            if (keptC === 'fail') {
              log.push(Object.assign({ act: act, ok: false, error: why }, failureStats));
              stopNote = '批量收在这里：act_' + act + ' 没建完，而且这一户的进度没能单独存下来。'
                + '现在换下一户会把它覆盖掉，所以先停下——清点一下浏览器存储空间再重试。';
              setBatchText(stopNote);
              break;
            }
            setBatchText('act_' + act + ' 没建完（' + why + '）'
              + (keptC === 'saved' ? '，进度已单独存，继续下一户 …' : '，这一户还没建出东西，继续下一户 …'));
            continue;
          }
          log.push(Object.assign({ act: act, ok: true }, failureStats));
          done = true;
        } catch (e) {
          /* 异常不等于「没进度」：startRebuild0 里有一堆 throw 的口子
             （poolError、beginRebuild、readCheckpoint…），抛出来的时候
             主存档里很可能已经有这一户建好的东西了。不 park 就换下一户，
             下一户 beginRebuild 会把它整个覆盖（codex B1 实测 keys=[]）。 */
          const whyE = (e && e.message) || String(e);
          log.push(Object.assign({ act: act, ok: false, error: whyE }, failureStats));
          const keptE = await parkRebuild(act);
          leftOver.push({ act: act, why: whyE, kept: keptE });
          if (keptE === 'fail') {
            stopNote = '批量收在这里：act_' + act + ' 抛异常退出，'
              + '而且这一户的进度没能单独存下来。现在换下一户会把它覆盖掉，'
              + '所以先停下——清点一下浏览器存储空间再重试。';
            setBatchText(stopNote);
            break;
          }
        }
        /* 只有这一户真建完了，才轮到清存档给下一户用。
           放在 try 外面的老写法有个洞：抛错时也往下走，照样把存档删了
           （codex 第九轮：throw 分支实测 saved=null）。
           而且这条 remove 自己失败也不该把整批带崩——它只是清理，不是结果。 */
        if (done) {
          /* 只清「这一户刚建完的那一份」。另一个 popup/侧栏实例可能已经在同一个
             主槽里开了新一轮（旧的 owner 一释放，后台就允许切换），
             无脑 remove 会把人家未完成的进度删掉（codex B4 实测删到 run=NEW）。
             runId 从 startRebuild0 的返回里带回来。 */
          try {
            const cur = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
            if (cur && (!doneRunId || cur.runId === doneRunId) && actNum(cur.actId) === actNum(act)) {
              await chrome.storage.local.remove('m06.rebuild');
            }
          } catch (e) { /* 清不掉不影响下一户 */ }
        }
      }
    } finally {
      batchQuiet = false;
      rebuildBusy = false;
      $('rebuildBtn').disabled = false;
      $('rbStop').disabled = true;
      if ($('batchBtn')) $('batchBtn').disabled = false;
      /* 收尾这句会盖掉上面那句「存档留着」——那是唯一告诉用户该去续建的话。
         停下过就把它接在后面，别只留一句「已结束」。 */
      const failed = batchFailureTotals(log);
      let tail = '批量结束：' + log.filter(function (x) { return x.ok; }).length + ' / ' + log.length + ' 个户建完 · 广告' + failureCountText(failed);
      if (leftOver.length) {
        /* 不能一律说「进度都单独存了」——还没建出东西的户没有进度可续，
           存失败的户更是要人先去处理（codex B2）。 */
        const keptOk = leftOver.filter(function (x) { return x.kept === 'saved'; });
        const keptNo = leftOver.filter(function (x) { return x.kept === 'empty'; });
        const keptBad = leftOver.filter(function (x) { return x.kept === 'fail'; });
        let msg = ' · ' + leftOver.length + ' 个没建完（'
          + leftOver.map(function (x) { return 'act_' + x.act; }).join('、') + '）';
        if (keptOk.length) {
          msg += '：' + keptOk.map(function (x) { return 'act_' + x.act; }).join('、')
            + ' 的进度已单独存好，切到那户点「重建到目标户」能接着建';
        }
        if (keptNo.length) {
          msg += (keptOk.length ? '；' : '：') + keptNo.map(function (x) { return 'act_' + x.act; }).join('、')
            + ' 还没建出东西，重来一遍就行';
        }
        if (keptBad.length) {
          msg += (keptOk.length || keptNo.length ? '；' : '：')
            + keptBad.map(function (x) { return 'act_' + x.act; }).join('、')
            + ' 的进度没存下来（本地存储写不进去），要先清点浏览器存储空间';
        }
        tail += msg + '。';
      }
      setBatchText(stopNote ? (tail + ' · ' + stopNote) : tail);
      renderBatchLog(log);
    }
  }

  /* 把这一轮「打算建什么」留一份精简快照。
     真机验收要拿计划跟账户回读逐条对（素材/语言/链接/像素/主页/父级/状态），
     光有 m06.rebuild 对不出来——那里面只有 id 和成败，没有内容。 */
  function planSnapshot(plan, act) {
    if (!plan) return null;
    const num = (v) => String(v || '').replace(/^act_/, '');
    return {
      at: Date.now(),
      act: num(act),
      campaigns: (plan.campaigns || []).map((c) => ({
        name: c.name,
        objective: c.objective || '',
        adsets: (c.adsets || []).map((s) => ({
          name: s.name,
          pageId: String(s.pageId || ''),
          pixelId: String(s.pixelId || ''),
          optimizationGoal: s.optimizationGoal || '',
          dailyBudget: s.dailyBudget == null ? null : s.dailyBudget,
          ads: (s.ads || []).map((a) => ({
            name: a.name,
            kind: a.kind || '',
            pageId: String(a.pageId || s.pageId || ''),
            link: String(a.link || ''),
            cta: a.cta || '',
            videoId: String(a.videoId || ''),
            imageHash: String(a.imageHash || ''),
            postId: String(a.postId || ''),
            productSetId: String(a.productSetId || ''),
            langs: (a.languages || []).map((l) => String(l.locale || l.name || '')).filter(Boolean),
          })),
        })),
      })),
    };
  }

  async function startRebuild() {
    if (rebuildBusy) return;
    rebuildBusy = true;
    setStage(4);
    $('rebuildBtn').disabled = true;
    try { await startRebuild0(); }
    catch (e) {
      $('rbStat').textContent = '重建已停下：' + e.message;
      toast(e.message, 'err', 6000);
    } finally {
      if (rebuildStopRequest) await rebuildStopRequest.catch(() => {});
      rebuildBusy = false;
      setStage(3);
      $('rebuildBtn').disabled = false;
      $('rbStop').disabled = true;
    }
  }

  async function startRebuild0(opt) {
    opt = opt || {};
    if (!importPlan || !importInfo.headers) { toast('先选一份表', 'err'); return; }
    const target = opt.act || targetAct();
    if (!target) {
      /* 分成三种情况说，因为下一步该做的事完全不同：
         填了但格式不对 → 改这个框；没填且没令牌 → 开个 Ads Manager 页签；没填但有令牌 → 填框。 */
      const raw = targetActRaw();
      const auto = !!($('targetAct') && $('targetAct').dataset && $('targetAct').dataset.auto === '1');
      if (raw && !auto) {
        toast('目标户「' + raw + '」不是有效户号：填纯数字，或者 act_ 加数字。'
          + '（不会拿页签上的户顶替——那样你会以为建的是这个户。）', 'err', 7000);
      } else if (await oauthReady()) {
        toast('没有 Ads Manager 页签，读不出当前户。把户号填进上面的「目标户」，或者填进「批量目标户」用批量建', 'err', 6000);
      } else {
        toast('先在 Ads Manager 打开一个户（地址栏要带 act=…），再刷新；或者在上面「目标户」直接填户号', 'err', 5000);
      }
      return;
    }
    try {
      if ((await chrome.storage.local.get(NO_BLOCK_WARN_KEY))[NO_BLOCK_WARN_KEY] !== true) {
        const blk = (await chrome.storage.local.get(BLOCK_KEY))[BLOCK_KEY];
        if (blk && blk.act === target) {
          const now = Date.now();
          const at = Number(blk.at);
          const hasTime = Number.isFinite(at) && at > 0;
          // 旧版本存的 until 可能比新窗口长，按原记录时间应用五分钟上限。
          const until = hasTime ? Math.min(Number(blk.until), at + BLOCK_COOLDOWN_MS) : Number(blk.until);
          if (until > now) {
            const time = hasTime ? new Date(at).toLocaleString() : '时间未记录';
            const elapsed = hasTime ? '距记录时间过了 ' + Math.max(0, Math.floor((now - at) / 60000)) + ' 分钟。' : '';
            const go = confirmAsk('这个户上次（' + time + '）撞过 Meta 的频率限制，我们记的是：'
              + (blk.msg || '没存下原文') + '。' + elapsed + '现在再试一次？'
              + '\n\n这不是 Meta 的原话。上面是工作台的提示，错误文本取自当时的记录。'
              + '\n\n不想再看到这个提示就点取消，然后去「开跑前体检」下面勾「不再提示限流警告」。');
            if (!go) return;
            await chrome.storage.local.remove(BLOCK_KEY);
          }
        }
      }
    } catch (e) { /* 读不到冷却记录不影响正常重建 */ }
    let pageId = String($('pageId').value || '').trim();
    let pixelId = String($('pixelId').value || '').trim();
    /* 帖子广告不需要面板主页：object_story_id 自带 <owner>_<post>，主页归属是帖子自己说的。
       以前这里一刀切「必须填」，于是「整表都是帖子、每行都自带归属」也得先编一个主页；
       而那个编出来的主页一旦跟某条帖子的 owner 不一致，反倒把本来能建的行判成冲突——
       用户按提示去改主页，改完还是错几行，因为错的根本不是那一行。
       只有「有非帖子广告」时才真的需要 page_id（目录、视频、图片的创意都挂在主页上）。

       先把广告摊平再判：`every` 在空数组上是 true，
       「一条广告都没有的计划」会被当成「全是帖子」，那就把守卫一起免掉了。 */
    const planAds = [];
    if (importPlan && Array.isArray(importPlan.campaigns)) {
      importPlan.campaigns.forEach(function (c) {
        (c.adsets || []).forEach(function (s) {
          (s.ads || []).forEach(function (a) { planAds.push(a); });
        });
      });
    }
    /* planAllPost 这个中间变量已经并入下面 planPageMissing 的判据：
       「完整帖子自带归属」不再是一个单独为真的条件，而只是逐行判断里的一条免责。 */
    /* 面板留空不等于「没有主页」，但也不是「一律放行」。一句话判据：
       **这一行自己有没有说清它挂在哪个主页上**。
         · 完整帖子（`object_story_id` 是 `<主页>_<帖子>`，postId 里带下划线）→ 它自己说了，不用面板；
         · 其余（视频 / 图片 / 目录 / 只有半截 Story ID 的帖子）→ 用本行自己的「Link Object ID」，
           这里对应 `a.pageId`（06/plan.js:925 `var pageId = stripId(ov.pageId || cell(row, idx, 'Link Object ID') || '');`
           —— 面板值优先，留空才用本行的）。
       以前只盯输入框，于是界面上写着「表里有多个主页，留空＝按每行的来」，照做却被整批拦住
       （codex 审查第 10 条）。改判据时又差点走到另一个反面：`kind === 'post'` 就当成自带归属，
       可只有 Story ID、拼不出主页号的行，`object_story_id` 是半截，Meta 认不出是谁的帖子
       ——那种行仍然得让人把主页填对（工单 [5b2] 守的就是这个）。
       一条广告都没有的计划照样拦：那种计划本来也建不出东西。 */
    const planPageMissing = !planAds.length || planAds.some(function (a) {
      if (!a) return true;
      if (a.kind === 'post' && String(a.postId || '').indexOf('_') > 0) return false;
      return !String(a.pageId || '').trim();
    });
    if (!pageId && planPageMissing) {
      toast('主页 ID 必须填：创意要挂在主页上', 'err');
      return;
    }
    /* target 来自 opt.act（批量时是纯数字）或 targetAct()（已经带 act_）。
       拼 Graph 路径前先归一成 act_数字，否则会出现 act_act_123 这种查不到的路径
       —— 守卫「查不到就放行」，等于这道守卫根本没生效。 */
    const actOfTarget = /^act_/.test(String(target)) ? String(target) : 'act_' + String(target);
    /* 主页得在当前登录身份名下：换了号之后，表里带的是原号的主页，新号没被授权就会
       被 code 10 · subcode 3858749 拒（「联系管理员以获取广告主或更高级别身份」）。
       提前查一遍可用主页，比建到一半全红好。
       没填主页（整表都是帖子广告）就整段跳过：这种情况下 usable.indexOf('') 必然返回 -1，
       会走成「主页不在可用列表里」直接 return，等于白放行了上面那道守卫。 */
    let pgList = null;
    let usable = [];
    if (pageId) {
      try {
        /* 只看输入框里这一个：下面 buildPlan 会用覆盖值盖掉表里每行的主页，
           拿文件解析时的旧 plan 去校验会误报「主页不可用」。
           读不到列表（形状不对 / 请求失败）就放行，别把没数据当成没权限。 */
        const pgRes = await Promise.race([
          call({ type: 'pages', actId: actOfTarget }).catch(function () { return null; }),
          new Promise(function (res) { setTimeout(function () { res(null); }, 2500); }),
        ]);
        const pgData = (pgRes && pgRes.result) || null;
        pgList = (pgData && Array.isArray(pgData.pages)) ? pgData.pages : null;
        usable = (pgList || []).map(function (p) { return String(p.id || ''); });
        /* 查询本身报错（没登录 / 没权限 / 页面不对）时不算「没主页」，放行让 Graph 自己判 */
        if (pgData && (pgData.errors || []).length) pgList = null;
      } catch (e) { /* 读不到主页列表不拦，让 Graph 自己说话 */ }
    }
    /* 「这个户一个主页都没有」必须判在 try 外面：批量模式下这是「跳过这一户」的信号，
       跟「接口读不到」共用同一个空 catch 会被吞掉，然后继续往下建，
       在更远的地方炸——报错还指不到主页，只看得到一堆创意失败。 */
    if (pgList && !usable.length) {
      /* 批量时这一户直接判失败、跳过，别拿上一户的主页硬建 */
      if (batchQuiet) throw new Error('这个户里没有可用主页，创意建不出来');
      /* 单户只提醒不拦：读不到主页有时是接口形状变了，硬拦会让整条链路假死；
         真没权限的话 Graph 建创意时会回 code 10 · subcode 3858749，那边报得比我们准。 */
      toast('这个户里没读到任何可用主页——创意大概率会被 Meta 拒（code 10）。先去 BM 里给当前身份分配主页的广告主权限，再回来。', 'warn', 8000);
    }
    if (pgList && usable.length && pageId && usable.indexOf(pageId) < 0) {
      /* 表里/面板填的主页不在这份「我能看到的主页」清单里。
         2026-11-28 定：**不自动换**。以前批量模式这里会静默换成 usable[0] 并 toast 一句，
         于是批量跑 20 个户，主页被换了 20 次，跑完谁也说不清这批广告到底用哪个主页发的——
         而主页是投放主体，换它就等于换了一条广告。
         而且「不在这份清单里」本来就不等于「不能用」：这份清单是 me/accounts + 该户
         promote_pages 的并集，真机实测过 promote_pages 为空数组的户（act_900000000000019、
         act_900000000000028）照样能用不在 promote_pages 里的主页建出创意和广告（全 200）。
         所以这里只提示，不拦也不改：真没权限时 Graph 建创意会回 code 10 · subcode 3858749，
         那条报错指得比我们准。 */
      toast('主页 ' + pageId + ' 不在「我能看到的主页」清单里（这份清单是 me/accounts 与该户 promote_pages 的并集）。'
        + '这不代表一定用不了——清单外的户也可能照建。真用不了时 Meta 会回 code 10。'
        + (usable.length ? '这份清单里有：' + usable.slice(0, 3).join(' / ') + (usable.length > 3 ? ' 等 ' + usable.length + ' 个' : '') : ''),
        'warn', 8000);
    }
    /* 像素：跨户导入时表里带的是源户的像素，目标户没权限就 code 200 · subcode 1815045。
       2026-11-28 用户定口径：**不许替用户换像素，也不许把转化广告降成点击广告**。
       以前这里有两处自作主张：
         · pxList 不含表里像素 → confirmAsk 问一句「换成第一个」，点了确定就换；
         · pxList 是空的 → confirmAsk 问「用链接点击先建」，点了就 dropPixel。
       两处都有同一个毛病：confirmAsk 在批量模式（batchQuiet）下**恒返回 true**
       （见本文件顶部 confirmAsk 的定义），所以批量跑的时候这两个确认框等于不存在，
       像素被静默换掉、转化目标被静默改掉，事后没人知道这条广告跟表里不是一回事。
       现在改成：不换、不降，把「表里是哪个、这户有哪几个」摆出来让人自己改。
       表里没写像素也一样不猜；真要没有像素就只能去 BM 建，或者换一份带本户像素的表。 */
    try {
      const pxRes = await Promise.race([
        call({ type: 'gv', path: actOfTarget + '/adspixels', qs: { fields: 'id,name', limit: '100' } }).catch(function () { return null; }),
        new Promise(function (res) { setTimeout(function () { res(null); }, 2500); }),
      ]);
      const pxData = (pxRes && pxRes.r) || null;
      const pxRows = (pxData && Array.isArray(pxData.data)) ? pxData.data : null;
      const pxList = pxRows ? pxRows.map(function (p) { return String(p.id || ''); }) : null;
      /* 只读了一页就断言「不属于这个户」会误伤（100 个像素以上的户不少见）。
         有下一页就什么都不断言，原值交给 Graph 判：真没权限它会回 1815045。 */
      const pxMore = !!(pxData && pxData.paging && pxData.paging.next);
      if (pxList && !pxMore) {
        const names = (pxRows || []).slice(0, 8)
          .map(function (p) { return '· ' + String(p.name || '（没名字）') + ' ' + String(p.id || ''); })
          .join('\n');
        if (!pxList.length) {
          throw new Error('目标户 ' + actOfTarget + ' 里一个像素都没有。'
            + '表里的转化目标（Offsite Conversions / Value）必须挂在像素上，没有像素 Meta 会回 '
            + 'code 200 · subcode 1815045，一条都投不出去。'
            + '两个办法：去 BM → 数据源 → 像素，把某个像素分配给这个户；'
            + '或者换一份「像素属于这个户」的表。这里不替你改成「链接点击」——'
            + '那会把表里的转化广告变成点击广告，跑起来数据正常，但跟表里写的不是同一条。');
        }
        if (pixelId && pxList.indexOf(pixelId) < 0) {
          throw new Error('表里的像素 ' + pixelId + ' 不属于目标户 ' + actOfTarget
            + '（Meta 会回 code 200 · subcode 1815045）。这个户能用的像素：\n' + names
            + '\n把表里「Optimized Conversion Tracking Pixels」那一列改成这里的一个再导入；'
            + '或者去 BM → 数据源 → 像素，把 ' + pixelId + ' 分配给这个户。'
            + '\n工作台不会替你换像素——换了就等于换了归因口径，跑起来数据正常，但和表里要的不是一回事。');
        }
      }
    } catch (e) {
      /* 自己判出来的（像素缺失 / 不属于本户）要往上抛，让它停在「一个对象都没建」这一步；
         读不到列表（形状不对 / 请求超时）才放行，别把「没数据」当成「没权限」。 */
      if (e && /表里的像素|里一个像素都没有/.test(String(e.message || ''))) throw e;
    }
    let who = String($('beneficiary').value || '').trim();
    /* 没填就按该户真实公示自动取一组：账户默认公示优先，其次高频组合，最后只填广告主。
       付款方不再默认等于广告主——那是两个不同实体，硬填等于申报错的付款方。 */
    if (!who && !String($('payer').value || '').trim()) {
      try {
        const aRes = await call({ type: 'advertisers', actId: target });
        const disclosure = (aRes && aRes.result) || {};
        const cands = (disclosure.candidates || []).filter((c) => !!c.beneficiary);
        /* 只认「账户默认公示」或唯一候选；历史多组不替用户猜，免得建错户 */
        const strong = cands.find((c) => c.rank === 0);
        const pick = strong || (cands.length === 1 && !disclosure.partial ? cands[0] : null);
        if (pick) {
          who = String(pick.beneficiary || '');
          $('beneficiary').value = who;
          $('payer').value = String(pick.payer || '');
          $('advHint').textContent = '已自动填 ' + (pick.source || '该户公示') + ' 的广告主 ' + who
            + (pick.payer ? ' / 付款方 ' + pick.payer : '（没配付款方，提交时按同一实体补上）');
        } else if (cands.length) {
          $('advHint').textContent = '该户有 ' + cands.length + ' 个可选广告主，请先在「广告主与付款方」下拉里选择一个（付款方可留空）。';
          toast('请先选择广告主', 'err', 5000);
          return;
        } else if (disclosure.error) {
          $('advHint').textContent = disclosure.error;
        }
      } catch (e) { /* 拿不到就让 Meta 报错，下面会显示原因 */ }
    }
    const payer = String($('payer').value || '').trim();
    const badId = [['广告主', who], ['付款方', payer]].find((it) => it[1] && !/^\d+$/.test(it[1]));
    if (badId) {
      toast(badId[0] + '请填写数字 ID，不能填写账户名或姓名', 'err', 5000);
      return;
    }
    if (!who && payer) {
      /* 只填付款方：技术上能提交，但多数地区认 beneficiary，先提示一句再放行 */
      $('advHint').textContent = '只填了付款方，没填广告主；多数地区会报「请提供已验证的广告主」。';
    }
    /* 单户模式下再确认一次页面账户，避免用户中途自己切了户、而表单里还留着旧户的公示信息。
       批量模式（opt.act 显式给了目标户）跳过这段：那种情况下页签停在别处是正常的，
       target 本来就不是页签那个户——以前这里会把每一户都判成「Ads Manager 已切换账户」
       然后直接 return，批量跑到第二户就再也建不动，用户看到的就是「批量有问题」。
       有 OAuth 令牌时也跳过：这时根本没有「页面账户」这回事，请求不经过任何页签，
       ping 回来的是哪个户都跟这一轮无关。 */
    if (!opt.act && !(await oauthReady())) {
      let page;
      try {
        await findWorker(true);
        page = await call({ type: 'ping' });
      } catch (e) {
        toast('目标账户确认失败：' + ((e && e.message) || e), 'err', 5000);
        return;
      }
      if (page && Object.prototype.hasOwnProperty.call(page, 'act') && 'act_' + String(page.act || '').replace(/^act_/, '') !== target) {
        currentAct = String(page.act || '').replace(/^act_/, '');
        syncCurrentAct();
        toast('Ads Manager 已切换账户，公示信息已清除，请刷新后选择', 'err', 5000);
        return;
      }
    }
    /* 账户确认过了，这才是真要提交：记住这个户用的广告主 + 付款方，下次自动带回 */
    if (who) await rememberAdvertiser(target, who, payer);
    const multi = !!$('multiAdv').checked;
    const active = !!$('rbActive').checked;
    /* 2026-11-29 默认从 3 提到 6。原因：60 条 4 个系列的表，3 并发时第 4 个系列
       要等前面某个跑完才开（实测白等 68 秒，c:3 直到 00:24:02 才起跑，
       而 c:0 在 00:22:55 就开了）。提到 6 之后 4 个系列一开局全部起跑。
       这个数同时兼作 content 侧 `flight` 的旋钮（见 06/content.js 的 concKnob），
       所以它既改「几个系列并行」也间接放开「每个系列内部几路」。 */
    const adConc = Math.max(1, Math.min(6, Number($('rbConc').value || 6)));
    const liveChildren = !!$('rbLive').checked;
    /* 这里原来读 #rbLangFallback（多语言建不成退回单语言）。2026-11-28 用户定：
       多语言建不成就是建不成，这一档整个从产品里去掉了（见 06/content.js 的
       creativeAttempts 尾部注释）。开关本身也已从 06/popup.html 删掉。 */
    const plan = window.FBImportPlan.buildPlan(
      { headers: importInfo.headers, rows: importInfo.rows },
      /* 不再传 dropPixel：plan.js 那边已经把「像素不在本户就降成流量/点击」整条删掉了
         （06/plan.js 的 noPixelMode 恒 false）。像素到底能不能用，归 popup 前面的
         adspixels 体检判，判不过就在建任何东西之前停下，而不是建出一批改过目标的广告。 */
      { pageId: pageId, pixelId: pixelId, beneficiary: who, payer: payer }
    );
    /* 指纹只装「会让已建对象长得不一样」的东西。`liveChildren` 必须在内：
       勾着它建出来的组/广告是 ACTIVE，不勾是 PAUSED。以前它不在指纹里，
       于是「先不勾建了一半 → 勾上点重建」被判成同一份计划、走续建，
       已经 ACTIVE 的那半套留着，新补的那半套是另一种状态，
       最后 `saved.finished` 还是 true，面板照样报「重建完成」（codex 第 12 条）。
       `active` 故意不入指纹：它只影响「建完之后有没有把它们开启」，
       已建对象的身份不变，所以 summary 走的是补发布（publishOnly）那条路（见 2131 起）。 */
    const bytes = new TextEncoder().encode(JSON.stringify({
      campaigns: plan.campaigns, multiAdvertiser: multi, liveChildren: liveChildren,
    }));
    const planHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      (b) => b.toString(16).padStart(2, '0')).join('');
    const freshBuild = !!($('rbFresh') || {}).checked;
    let saved = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
    /* 这一轮把哪个停靠副本接回来了。接回来时**不删**它——下面还有续建确认、
       billing 预检、beginRebuild 三道口，任何一道没过都要留着这份唯一证据。
       真删在主存档确认落盘之后（见 beginRebuild 之后那段，codex B3）。 */
    let parkedRestored = '';
    /* 勾了「每次都从头建」：存档和停靠副本一起清掉，当新计划走。
       不清的话下面 resume 会命中，又弹一句「继续剩下的？」——用户要的「重新建」
       根本走不到，点确定反而接着上次建。 */
    if (freshBuild) {
      if (saved) {
        try { await chrome.storage.local.remove('m06.rebuild'); } catch (e) { }
      }
      saved = null;
      await dropParked(target);
    }
    /* 撞 368 时被停靠的那一份（见 parkRebuild）。批量「继续」只有一份存档位，
       不停靠就留不住上一户的进度；回到这一户、计划还对得上就把它接回来。
       接回来之后立刻删掉停靠副本——两份同时存在，下次读到的可能是旧的那份。 */
    if (!freshBuild) {
      try {
        const parked = (await chrome.storage.local.get(parkKeyOf(target)))[parkKeyOf(target)];
        if (parked && actNum(parked.actId) === actNum(target) && parked.planHash === planHash) {
          saved = parked;
          /* **这里不许删停靠副本**（codex B3）：
             下面还有续建确认（用户可能点取消）、billing 预检（可能判缺支付而 return）、
             beginRebuild（可能抛）三道口。先删的话，任何一道没过，
             这个户唯一的续建证据就没了——主槽里还是别户的存档。
             删的动作挪到「主存档确认落盘之后」，见下面 dropParked 那一处。 */
          parkedRestored = parkKeyOf(target);
        }
      } catch (e) { /* 停靠副本读不到就当没有，按新的一轮走 */ }
    }
    /* 计划没变、只是这一轮勾了「建完把系列也开启」：不算新计划，走补发布。
       否则会重新建一整套（系列名重复），已建好的那些也不会被开启。 */
    const publishOnly = !!(saved && saved.finished && saved.actId === target
      && saved.planHash === planHash && active && !saved.active);
    const resume = saved && saved.actId === target && saved.planHash === planHash
      && (!saved.finished || publishOnly);
    if (resume) {
      if (!confirmAsk('上次停在 ' + (saved.done || []).length + '/' + plan.campaigns.length + '，继续剩下的？'
        + (active ? '（建完把系列也开启 ACTIVE）' : '（系列保持暂停）')
        + '\n\n要从头重新建：点取消，勾上「每次都从头建」，再点一次。')) return;
    } else {
      /* 换户重建会把另一个户没跑完的进度覆盖掉，必须说清楚再动手 */
      const orphan = (saved && !saved.finished && saved.actId && saved.actId !== target)
        ? '\n\n注意：act_' + saved.actId + ' 还有没跑完的重建（'
          + (saved.done || []).length + '/' + (saved.total || 0) + '），开新一轮会把它丢掉。'
        : '';
      const hardList = splitIssues(plan.warnings).hard;
      const hardText = hardList.length
        ? '\n\n体检里有 ' + hardList.length + ' 条会直接建失败的问题：\n· '
          + hardList.slice(0, 5).join('\n· ')
          + (hardList.length > 5 ? '\n…（还有 ' + (hardList.length - 5) + ' 条，见面板里的体检块）' : '')
        : '';
      if (!confirmAsk('会在目标户里建 ' + plan.stats.campaigns + ' 个系列、' + plan.stats.adsets
        + ' 个广告组、' + plan.stats.ads + ' 条广告（'
        + (liveChildren ? '广告组和广告 ACTIVE，系列 PAUSED' : '全部 PAUSED')
        + (active ? '，建完把系列也开启 ACTIVE' : '') + '）。' + orphan + hardText + '\n继续？')) return;
      saved = {
        at: Date.now(), actId: target, fileName: importInfo.fileName || '', planHash,
        runId: crypto.randomUUID(), total: plan.campaigns.length, done: [], entries: [], failures: [],
        stats: { campaigns: 0, ads: 0, adsTotal: plan.stats.ads, bad: [] }, finished: false,
      };
    }

    /* 没有支付方式的户，Meta 会挡掉每一条广告（subcode 1359188）；先说清楚再动手 */
    let bill = null;
    try {
      const bRes = await call({ type: 'billing', actId: target });
      bill = (bRes && bRes.result) || null;
    } catch (e) {
      /* 这里以前把所有异常都吞成 bill=null 继续往下走：撞上额度用完（80004）时，
         后面每一条广告都会再撞一次配额，把窗口推得更远。配额必须在这儿就停。 */
      if (e.code === 'QUOTA_EXHAUSTED') {
        pushRebuildRow($('copyList'), '✗ 接口额度用完（code 80004）', 'fail', e.message);
        $('rbStat').textContent = '接口额度用完，已停下';
        {
          const f = document.getElementById('rbFill');
          const s2 = document.getElementById('rbStat');
          if (f) f.style.width = '0%';
          if (s2) s2.textContent = '停在这里：接口额度用完（等 10–30 分钟）';
        }
        toast(e.message, 'err', 10000);
        stopRebuild().catch(() => {});
        return;
      }
      bill = null;
    }
    if (bill && bill.canCreateAds === false) {
      /* 不能建的原因不止「缺卡」：账户被停用/被限制（account_status 不是 1，
         或者 disable_reason 不为 0）时，有卡也建不出来。
         两种原因给的下一步完全不同 —— 缺卡去账单页，停用去申诉 —— 文案不能混。 */
      const st = bill.accountStatus == null ? 1 : Number(bill.accountStatus);
      const reason = Number(bill.disableReason || 0);
      if (st !== 1 || reason) {
        pushRebuildRow($('copyList'), '✗ 账户不可用（状态 ' + (bill.accountStatus == null ? '未知' : bill.accountStatus)
          + '，停用原因 ' + (reason || '未知') + '）', 'fail',
          '这个户本身被停用/限制了，跟有没有卡无关：Meta 会对每条广告直接拒。'
          + '先去 Ads Manager 看这个户的账户质量页，确认能恢复再回来重建。');
        $('rbStat').textContent = '账户不可用，已停下';
        {
          const f = document.getElementById('rbFill');
          const s = document.getElementById('rbStat');
          if (f) f.style.width = '0%';
          if (s) s.textContent = '停在这里：账户不可用';
        }
        toast('这个户被停用/限制了，跟支付方式无关，先去账户质量页看原因', 'err', 9000);
        return;
      }
      pushRebuildRow($('copyList'), '✗ 账户缺支付方式', 'fail',
        '这个户还没有有效支付方式，Meta 会拒掉每条广告。先去「账单与支付」加卡，再回来点重建。');
      $('rbStat').textContent = '账户缺支付方式，已停下';
      /* 这里 paint() 还不可用（它依赖后面的 fill/stat 常量），直接写 DOM */
      {
        const f = document.getElementById('rbFill');
        const s = document.getElementById('rbStat');
        if (f) f.style.width = '0%';
        if (s) s.textContent = '停在这里：账户缺支付方式';
      }
      toast('这个户没有有效支付方式，先去账单页绑卡', 'err', 8000);
      return;
    }

    /* 这一轮勾了「建完开启」、而存档里上一轮没勾：把已建好的系列标成待发布，
       续建时只补 ACTIVE，不重新创建。只改内存，落盘交给 beginRebuild——
       在支付预检之前写盘会覆盖另一个户的存档（测试锁过这条）。 */
    if (active && saved && !saved.active) {
      const entries = (saved.entries || []).map((e) => Object.assign({}, e, {
        publishPending: !!(e.result && e.result.complete),
      }));
      saved = Object.assign({}, saved, { entries, active: true, finished: false });
    } else if (saved && typeof saved.active !== 'boolean') {
      /* 老存档没这个字段：补上，下一轮才知道上一轮是不是开了发布 */
      saved = Object.assign({}, saved, { active: !!active });
    }

    // 先确认存档可写，再发送任何创建请求；续建沿用 runId，旧响应不会覆盖新计划。
    rebuildTabId = workerTabId;
    try { await chrome.storage.local.set({ 'm06.lastPlan': planSnapshot(importPlan, target) }); }
    catch (e) { /* 存不下不影响重建，验收时会显示「没有计划快照」 */ }
    const begun = await call({ type: 'beginRebuild', base: saved });
    if (begun && begun.saved) saved = begun.saved;
    rebuildRunId = saved.runId;
    /* 主存档这时候已经真的落盘了（beginRebuild 内部 await storage.set 之后才返回），
       原来那份停靠副本可以撤了。只撤刚接回来的那一份，别动别户的。 */
    if (parkedRestored) {
      try {
        const main = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
        if (main && main.runId === saved.runId) await chrome.storage.local.remove(parkedRestored);
      } catch (e) { /* 撤不掉不影响重建，下次接回来还是同一份 */ }
      parkedRestored = '';
    }
    const list = $('copyList');
    list.textContent = '';
    $('rebuildBtn').disabled = true;
    rebuildStopped = false;
    rebuildStopRequest = null;
    await call({ type: 'clearStop', runId: saved.runId });
    $('rbStop').disabled = false;

    const fill = $('rbFill');
    const stat = $('rbStat');
    /* 进度块分三层：上面一行「阶段 + 百分比」，中间一根条，下面一行明细。
       以前只有一根条加一句越来越长的话——跑到第 7 个系列时那句话已经换行两次，
       眼睛找不到「现在到底在干什么」。阶段词只有几个，看一眼就知道走到哪一步。 */
    function paint(pct, text, phase) {
      const p = Math.max(0, Math.min(100, Number(pct) || 0));
      if (fill) fill.style.width = p + '%';
      if (stat) stat.textContent = text;
      if ($('progBlock')) $('progBlock').classList.remove('hidden');
      if (phase && $('rbPhase')) $('rbPhase').textContent = phase;
      if ($('rbCount')) $('rbCount').textContent = Math.round(p) + '%';
    }

    const runId = saved.runId;
    const total = plan.campaigns.length;
    const completed = new Set();
    const pending = [];
    /* 存档里的「已完成」可能是老版本判的。跳过之前按现在的口径再核一遍节点归属：
       两个广告组、或者两条广告指着同一个 id，那不是完成，得进去让 content 报清楚原因。
       不这么核，老存档的 complete:true 会一路跳过，新加的检查根本轮不到。 */
    const dupInResult = (result) => {
      const nodes = (result && result.nodes) || {};
      const sIds = [];
      const aIds = [];
      Object.keys(nodes).forEach((k) => {
        const n = nodes[k] || {};
        if (!n.id) return;
        if (/^s:\d+$/.test(k)) sIds.push(String(n.id));
        else if (/\/a:/.test(k)) aIds.push(String(n.id));
      });
      return new Set(sIds).size !== sIds.length || new Set(aIds).size !== aIds.length;
    };
    plan.campaigns.forEach((camp) => {
      const key = 'c:' + plan.campaigns.indexOf(camp);
      const entry = (saved.entries || []).find((x) => x.key === key || (!x.key && x.name === camp.name));
      if ((saved.doneKeys ? saved.doneKeys.includes(key) : (saved.done || []).includes(camp.name)) && !(entry && entry.publishPending)
        && !(entry && entry.owner)
        && !(entry && entry.result && (entry.result.stopped || entry.result.fatal || (entry.result.errors || []).length || entry.result.complete === false))
        && !(entry && dupInResult(entry.result))) {
        completed.add(key);
        pushRebuildRow(list, camp.name, 'ok', '已完成，续建跳过');
      } else pending.push(camp);
    });
    let made = Object.assign({}, saved.stats, rebuildFailureStats(saved));
    const progress = () => '系列 ' + completed.size + '/' + total + ' · 广告 ' + made.ads + '/' + made.adsTotal;
    const repaint = (text = progress()) => paint(total ? completed.size / total * 100 : 0, text);
    // 串行读取快照，避免多个异步读取乱序回写 popup 的 saved/stats。
    let snapshots = Promise.resolve();
    function readCheckpoint(responseRunId = runId) {
      const read = snapshots.then(async () => {
        const latest = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
        if (!latest || responseRunId !== runId || latest.runId !== runId
          || latest.planHash !== planHash || latest.actId !== target) {
          throw new Error('重建存档已变更，请重新打开弹窗');
        }
        saved = latest;
        made = saved.stats || { bad: [] };
        if (Array.isArray(saved.entries)) Object.assign(made, rebuildFailureStats(saved));
        else Object.assign(made, { failedAds: null, failedAdsPartial: true });
      });
      snapshots = read.catch(() => {});
      return read;
    }
    let cursor = 0;
    let poolError = null;
    let fatalMessage = '';
    /* 这一轮为什么停。`fatalMessage` 只有人话，批量层要靠代码决定
       「停靠存档、问要不要继续」还是「直接停」——原来代码在收尾时被折成 'STOPPED'，
       368 的那一户口因此不走停靠，下一户把它的存档整个覆盖掉（codex 第 10 轮 Q2）。 */
    let fatalCode = '';
    repaint();

    /* ---- 实时进度 ----
       以前这一块只有「系列 N/M · 广告 X/Y」，而这两个数字都要等整个系列落盘才变：
       一个系列里几十条广告在建的时候，界面上是完全静止的，看着就像卡住了。
       content 那边现在每建一条就广播一次 m06p/rebuildProgress（见 06/content.js 的 report），
       这里接住它，把「正在建哪一条 / 刚建成哪一条 / 哪一条挂了」直接画出来。
       广播只往前走，晚到的旧包不许把数字往回画——和删除模块一样取两者较大的那个。 */
    const startedAt = Date.now();
    let liveAds = 0;
    let liveNote = '';
    /* 顶部那三个字：只区分大步，别把每条广告的名字也塞上去。 */
    let livePhase = '开建';
    /* 预检搬视频的进度。content 那边一个系列报一份（videoDone/videoTotal），
       同时跑几个系列就有几份；这里按系列累加，面板上是「搬视频 7/40」这种总数。
       只许往前走：晚到的旧包不许把数字画回去。 */
    const videoProg = new Map();
    /* 阶段只许往前走。几个系列是并发的，各自处在不同阶段：第 2 个系列还在搬视频时
       第 1 个已经在建广告了，包按到达顺序处理就会来回跳（实测面板上「搬视频」→「查主页」
       →「建系列」→「搬视频」反复）。按阶段排个序，只接不比当前更早的包。 */
    const rankOf = (d) => {
      if (d.stage === 'preflight') return d.phase === 'pages' ? 2 : 1;
      if (d.stage === 'campaign') return 3;
      if (d.stage === 'adset') return 4;
      if (d.stage === 'ad') return 5;
      return 0;
    };
    let liveRank = 0;
    let lastBeat = Date.now();
    let rebuildTicker = 0;
    function beat() {
      const sec = Math.round((Date.now() - startedAt) / 1000);
      const idle = Math.round((Date.now() - lastBeat) / 1000);
      const ads = Math.max(Number(made.ads) || 0, liveAds);
      const bits = ['系列 ' + completed.size + '/' + total, '广告 ' + ads + '/' + made.adsTotal];
      if (liveNote) bits.push(liveNote);
      if (idle >= 20) bits.push('⚠ ' + idle + ' 秒没动静，可能在重试或撞限流');
      else if (idle >= 6) bits.push('⏳ ' + idle + ' 秒没动静');
      else bits.push('已跑 ' + sec + ' 秒');
      paint(total ? (completed.size / total) * 100 : 0, bits.join(' · '), livePhase);
    }
    function tickLive() {
      rebuildTicker = 0;
      /* rebuildBusy 由 startRebuild 管：直接调 startRebuild0 的环境（测试）不走这条线，
         这里就一次都不排定时器，省得给别处留一个跑不完的 interval。 */
      if (!rebuildBusy) return;
      beat();
      /* 有些执行环境（单测的 vm 沙箱）根本没有 setTimeout，缺了就退化成只靠广播刷新，
         不能因为排不了定时器把整轮重建带崩。 */
      if (typeof setTimeout !== 'function') return;
      rebuildTicker = setTimeout(tickLive, 500);
    }
    function onRebuildProgress(msg) {
      if (!msg || msg.__m !== 'm06p' || msg.type !== 'rebuildProgress') return;
      if (msg.runId !== runId) return;
      const d = msg.data || {};
      lastBeat = Date.now();
      if (Number(d.adsOk) > liveAds) liveAds = Number(d.adsOk);
      const rk = rankOf(d);
      /* 只挡一种回退：已经过了预检（进到建系列/建组/建广告），别的系列才刚开始搬视频的包。
         其余阶段照旧按到达顺序画——广告数和阶段本身都由各自的字段收敛，
         不该在这层做全局单调，否则第一个系列收尾之后面板就冻住不再更新。
         计数类的东西（liveAds）不受这个门控。 */
      if (d.stage === 'preflight' && rk < liveRank) { beat(); return; }
      if (rk > liveRank) liveRank = rk;
      if (d.stage === 'preflight' && d.phase === 'pages') {
        /* 同一个 preflight 还兼着「核对主页授权」（report('preflight', {phase:'pages'})），
           两件事别混成一句话。 */
        livePhase = '查主页';
        liveNote = '正在核对主页授权（' + String(d.pages || 0) + ' 个）';
      } else if (d.stage === 'preflight') {
        /* 预检阶段（把源视频搬进目标户）原来一个包都不发，面板只能数秒，
           数到 20 秒就报「⚠ N 秒没动静，可能在重试或撞限流」——用户就是这么被吓到的。 */
        livePhase = '搬视频';
        const key = String(d.campaignKey || d.campaign || '');
        const prev = videoProg.get(key) || { done: 0, total: 0 };
        videoProg.set(key, {
          done: Math.max(Number(d.videoDone) || 0, prev.done),
          total: Math.max(Number(d.videoTotal) || 0, prev.total),
        });
        let sumDone = 0; let sumTotal = 0;
        videoProg.forEach(function (v) { sumDone += v.done; sumTotal += v.total; });
        liveNote = '正在把源视频搬进目标户 ' + sumDone + '/' + (sumTotal || '?');
      } else if (d.stage === 'campaign') {
        livePhase = d.phase === 'done' ? '收尾' : '建系列';
        liveNote = d.phase === 'done'
          ? (d.complete ? '系列建好了，在收尾' : '系列建完但有告警')
          : '正在建系列 ' + String(d.campaign || '');
      } else if (d.stage === 'adset') {
        livePhase = '建广告组';
        liveNote = d.phase === 'done'
          ? '广告组「' + String(d.set || '') + '」完毕'
          : '正在建广告组「' + String(d.set || '') + '」（' + (Number(d.setsOk) + 1) + '/' + (Number(d.setsTotal) || '?') + '）';
      } else if (d.stage === 'ad') {
        livePhase = '建广告';
        const nm = '「' + String(d.ad || '') + '」';
        /* 每条花了多久要显示出来——「已跑 N 秒」只说明在等，说不清是这条本身重还是全网都慢。
           有耗时才知道该不该把「同时建几个系列」调小。 */
        const cost = Number(d.ms) > 0 ? '（' + (Number(d.ms) / 1000).toFixed(1) + 's）' : '';
        if (d.phase === 'ok') liveNote = '刚建成' + nm + cost;
        else if (d.phase === 'fail') liveNote = '这条挂了' + nm + cost + '：' + String(d.message || '').slice(0, 80);
        else liveNote = '正在建' + nm;
      }
      beat();
    }
    /* 防御式注册：这个函数会被单独切出来跑单测，桩环境里未必有 onMessage */
    try {
      if (chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
        chrome.runtime.onMessage.addListener(onRebuildProgress);
      }
    } catch (e) { /* 环境没有 onMessage 就算了：没有实时广播，进度条照旧按系列刷新 */ }
    if (!rebuildBusy) { /* 直接调用时不动定时器 */ } else tickLive();
    async function rebuildOne(camp) {
      /* 进度文案只由 beat() 写：它同时带「系列 x/y · 广告 a/b」和「已跑 N 秒」。
         这里原来自己拼一句，2.7.21 把 copyHint 并进 rbStat 之后就会把它盖掉
         （心跳刚写完、这句立刻覆盖，界面上就再也看不到「已跑 N 秒」）。
         系列名塞进 liveNote，下一拍就会带出来。 */
      /* beat 是同作用域里的函数声明；单测会把 rebuildOne 单独抽出来跑，那里没有它，
         用 typeof 挡一下——画不出来就交给心跳下一拍，别为这个把整轮重建带崩。 */
      if (!rebuildStopped) { liveNote = camp.name; if (typeof beat === 'function') beat(); }
      let res;
      try {
        res = await call({
          type: 'rebuildCampaign',
          campaign: camp,
          actId: target,
          opts: { multiAdvertiser: multi, active, planHash, runId, adConc, liveChildren, campaignKey: 'c:' + plan.campaigns.indexOf(camp) },
        });
      } catch (e) {
        if (rebuildChannelError(e)) {
          let snapshot;
          try {
            snapshot = await rebuildSnapshot({ type: 'rebuildCampaign', campaign: camp, actId: target,
              opts: { runId, planHash, campaignKey: 'c:' + plan.campaigns.indexOf(camp) } });
          } catch (readError) { /* 存档读不到时显示待确认，不能当作零对象 */ }
          if (!snapshot || !snapshot.confirmedIdle || snapshot.hasResult) {
            await readCheckpoint().catch(() => {});
            if (snapshot && snapshot.result && snapshot.result.complete && snapshot.confirmedIdle && !snapshot.entry.publishPending) {
              res = { result: snapshot.result, runId };
            } else {
              pushRebuildRow(list, camp.name, 'checkpoint', snapshot || {});
              // 只收住面板的任务入口，不给仍在执行的后台发 stop，也不让批量切户覆盖存档。
              rebuildStopped = true;
              fatalCode = snapshot && snapshot.alive ? 'REBUILD_RUNNING' : 'REBUILD_CHANNEL_UNKNOWN';
              fatalMessage = snapshot && snapshot.alive ? '后台还在建，去 Meta 看'
                : '通道已断，已显示存档进度；去 Meta 核对后续建';
              repaint(fatalMessage);
              return;
            }
          }
        }
        if (!res) {
          made.bad.push(camp.name + '：' + ((e && e.message) || e));
          pushRebuildRow(list, camp.name, 'fail', (e && e.message) || String(e));
          /* 配额用完不是这个系列的问题，是整轮都别再发了：
             必须排在 API_ERROR 那一支前面，否则会被当成「这个系列挂了、下一个照建」，
             结果是每建一个系列都往已经超额的窗口上再补一刀。 */
          if (e.code === 'QUOTA_EXHAUSTED') {
            fatalMessage = (e && e.message) || '账户接口额度用完了，等 10–30 分钟再续建。';
            fatalCode = 'QUOTA_EXHAUSTED';
            pushRebuildRow(list, '✗ 接口额度用完（code 80004）', 'fail', fatalMessage);
            toast('账户接口额度用完，已停下（等 10–30 分钟再续建）', 'err', 10000);
            /* 先把存档读回来，再封任务入口——顺序反了会读到「停止」之后的半截存档 */
            await readCheckpoint().catch(() => {});
            repaint();
            await stopRebuild().catch(() => {});
            return;
          }
          if (e.code === 'API_ERROR') {
            await readCheckpoint();
            repaint();
            return;
          }
          // 通信/存储异常时不继续创建，保留最后一个持久化检查点。
          throw e;
        }
      }
      const r = (res && res.result) || {};
      // 收到致命错误立即封住取任务入口，再等待存档读取及在途系列。
      if (r.fatal || r.stopped) {
        const stopping = stopRebuild();
        stopping.catch(() => {});
      }
      if (!res || res.runId !== runId) throw new Error('重建响应与当前任务不匹配，请重新打开弹窗');
      await readCheckpoint(res && res.runId);
      const okAds = (r.ads || []).filter((x) => x.ok).length;
      /* 把这一轮真正发了几条 HTTP、每条平均多慢挂在结果行上。
         提速这件事我已经猜错两次，这个数字是唯一能判断「瓶颈在网络还是在本地」的依据。 */
      let note = '系列 ' + (r.campaign ? r.campaign.id : '—') + ' · 广告组 ' + (r.adsets || []).length;
      if (r.perf && r.perf.calls) {
        note += ' · ' + r.perf.wires + ' 条 HTTP / ' + (Math.round(r.perf.ms / 100) / 10) + ' 秒 / 平均 '
          + Math.round(r.perf.avg) + ' 毫秒';
      }
      pushRebuildRow(list, camp.name + '（广告 ' + okAds + '/' + (r.ads || []).length + '）',
        r.complete ? 'ok' : 'warn', note);
      /* 最慢的几条路径单独列：藏在详情里没人会展开，而这才是「为什么慢」的答案。 */
      if (r.perf && r.perf.slow && r.perf.slow.length) {
        pushRebuildRow(list, '接口耗时分布', 'warn',
          r.perf.slow.slice(0, 6).map(function (x) {
            return x.path + ' ×' + x.n + ' ' + (Math.round(x.ms / 100) / 10) + 's（最慢 '
              + (Math.round(x.max / 100) / 10) + 's）';
          }).join(' · '));
      }
      (r.ads || []).filter((x) => !x.ok).forEach((x) => {
        const forget = x.nodeKey ? async () => {
          try {
            await call({ type: 'rebuildForget', runId, key: 'c:' + plan.campaigns.indexOf(camp), node: x.nodeKey });
            toast('已放行，下次续建会重试这条', 'ok', 4000);
            await readCheckpoint();
          } catch (e) { toast((e && e.message) || '放行失败', 'err'); }
        } : null;
        pushRebuildRow(list, '✗ ' + x.name, 'fail', x.message || '失败', forget);
      });
      (r.warnings || []).forEach((w) => {
        pushRebuildRow(list, '⚠ ' + String(w).split('：')[0], 'warn', String(w));
      });
      (r.activation || []).forEach((x) => {
        pushRebuildRow(list, '发布 ' + x.id, x.ok ? 'ok' : 'fail', x.ok ? 'ACTIVE' : x.message);
      });
      if (r.complete && !(saved.entries || []).some(e => e.key === 'c:' + plan.campaigns.indexOf(camp) && e.publishPending)) completed.add('c:' + plan.campaigns.indexOf(camp));
      repaint();

      /* 账户缺支付方式：后面的系列必然同样失败，直接停 */
      if (r.fatal === 'NEEDS_PAYMENT') {
        fatalMessage = r.fatalMessage || '这个户没有有效支付方式，先去账单页绑卡。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 账户缺支付方式', 'fail', fatalMessage);
        toast('这个户没有有效支付方式，已停下', 'err', 8000);
      }
      /* 368 / 3252001 账户级封锁：记录这次错误，用户马上重试时能看到当时的原因。
         记的是「这一轮真正在建的户」——批量模式下页签可能停在别的户上，
         用 targetAct() 会把冷却记到页签那个户头上，下次真正撞过的户反而不设防。 */
      if (r.fatal === 'TEMP_BLOCKED') {
        fatalMessage = r.fatalMessage || 'Meta 临时限制了这个账户的广告创建。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 账户被临时限制（code 368）', 'fail', fatalMessage);
        try {
          const at = Date.now();
          // 只存当时返回的错误文本，界面兜底文案不能当成原文。
          await chrome.storage.local.set({ [BLOCK_KEY]: { act: target, until: at + BLOCK_COOLDOWN_MS, at, msg: r.fatalMessage || '' } });
        } catch (e) { /* 存不上也不影响本次结果 */ }
        toast('账户被 Meta 临时限制，已停下', 'err', 10000);
      }
      /* 80004 接口配额：不写冷却文件、也不提示调并发。
         这两件事都跟配额无关——配额按小时计，连失败的请求也算，
         真正的动作只有「等 10–30 分钟再点续建」。 */
      if (r.fatal === 'QUOTA_EXHAUSTED') {
        fatalMessage = r.fatalMessage || '账户接口额度用完了，等 10–30 分钟再点「重建到目标户」续建。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 接口额度用完（code 80004）', 'fail', fatalMessage);
        toast('账户接口额度用完，已停下（等 10–30 分钟再续建）', 'err', 10000);
      }
      /* 主页预检没过：这一轮一个对象都没建。节点侧先拦一次，是因为
         Meta 会先把系列和广告组建完、到广告那一步才报 3858749 —— 那时候结构已经脏了。
         这里不改任何存档状态：没建东西，点重试就是真的重来。 */
      if (r.fatal === 'PAGE_UNREADABLE') {
        fatalMessage = r.fatalMessage || '主页读不到，这一轮什么都没建。换成自己能管的主页再点重建。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 主页读不到（一个对象都没建）', 'fail', fatalMessage);
        /* toast 要带上具体原因。原来这里只有一句「主页读不到」，用户点了六次都看到同一句，
           既不知道是哪个主页，也不知道 Meta 到底回了什么——那句话来自 pg.bad，
           内容形如「主页 123 读不到：(#10) ...」，是唯一能定位问题的东西。 */
        const why = String(fatalMessage)
          .replace(/^主页预检没过，这一轮一个对象都没建：/, '')
          .split('。主页读不到')[0];
        toast('主页读不到，已停下（这次没建任何对象）：' + why.slice(0, 220), 'err', 15000);
      }
      /* 表里的像素不在这个户：建广告组那一步会被拒 1487429「Pixel 像素代码无法使用」，
         而那时候系列已经建出来了。预检先拦，一个对象都不建。
         跟主页那条分开：主页是「换自己能管的号」，像素是「共享像素给这个户，或者换表里的 ID」。 */
      if (r.fatal === 'PIXEL_MISSING') {
        fatalMessage = r.fatalMessage
          || '表里的像素代码这个户没有，这一轮什么都没建（建广告组那步会被拒 1487429）。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 像素不在这个户（一个对象都没建）', 'fail', fatalMessage);
        toast(fatalMessage.slice(0, 260), 'err', 15000);
      }
      /* 预检没跑完：断的是取数那一环（令牌/共享消息层/接口版本），不是主页。
         跟上面那条分开，因为处理方式完全相反——这条不需要改表，修好链路重试就行。 */
      if (r.fatal === 'PREFLIGHT_FAILED') {
        fatalMessage = r.fatalMessage || '主页预检没跑完，这一轮一个对象都没建。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 预检没跑完（一个对象都没建）', 'fail', fatalMessage);
        toast(fatalMessage.slice(0, 260), 'err', 15000);
      }
      /* 授权状态拿不准：这一条不是「表有问题」，也不是「Meta 拒了」，
         是取令牌的时候撞上了换授权/送不到。它必然影响后面每一条，
         所以在顶部汇总一次就停，别让 N 条广告各自再等一次十秒的消息超时。 */
      if (r.fatal === 'TOKEN_UNSTABLE') {
        fatalMessage = r.fatalMessage
          || '取不到确定的授权状态，这一轮先停下（不是表的问题）。'
            + '点面板顶部刷新一次；还不行就重新授权，再点「重建到目标户」续建。';
        fatalCode = r.fatal;
        pushRebuildRow(list, '✗ 授权状态拿不准（这一轮先停）', 'fail', fatalMessage);
        toast(fatalMessage.slice(0, 240), 'err', 15000);
      }
      /* 视频在当前授权下读不到：不再是 fatal（看 06/content.js 预检那段）。
         2026-11-25 实测确认，封面从来不是障碍（随便一张图都能建成创意），
         真正的障碍是视频 ID 本身访问不到，Meta 回 2013004。
         所以现在只跳过用到这枚视频的那几条广告，其他广告照建；
         系列/组建好了、其余广告也建好了，这里只是把话说到位别让人以为是封面问题。 */
      /* 建完回读发现带硬错的：这些「建出来了但跑不了」。
         必须排在 badVideos 前面说，因为这是真凭据，而 badVideos 是建创意被拒的那一批。 */
      if (r.verify && r.verify.bad > 0) {
        const v = r.verify;
        const sample = (v.items || []).slice(0, 3).map(function (x) {
          return '「' + (x.name || x.id) + '」';
        }).join('、');
        const note = '建成 ' + (v.checked || 0) + ' 条，其中 ' + v.bad + ' 条 Meta 回读时标了硬错'
          + (sample ? '（' + sample + (v.bad > 3 ? ' 等' : '') + '）' : '') + '。'
          + '这些是「建出来了但跑不了」，在 Ads Manager 里显示「未投放」。'
          + (v.codes && v.codes['2013004']
            ? '视频这一类：换成这个户读得到的视频号，再单独重建这几条。补 Permalink 没用——'
              + '它只是万一 Video ID 那列写错时的备用视频号来源，解决不了视频权限。'
            : '去 Ads Manager 按名字筛一下看它们的具体问题。')
          + '这一轮不算按计划完成，也不会自动开启投放。';
        pushRebuildRow(list, '! 建成但 ' + v.bad + ' 条 Meta 标了硬错（跑不了）', 'warn', note);
        toast(note.slice(0, 240), 'warn', 15000);
      }
      /* 这一步只是「GET 读不到」，不是 Meta 判死。跟下面那条（真被判死）分开说：
         合在一起就会出现「15 个视频不让用、跳过 0 条」这种自相矛盾的两句话。 */
      if (r.unreadableVideos && r.unreadableVideos.length) {
        const u = r.unreadableVideos.slice(0, 3).join('、')
          + (r.unreadableVideos.length > 3 ? ' 等 ' + r.unreadableVideos.length + ' 个' : '');
        /* 2026-11-28 口径改了：以前这里写「照建了，读不到却能用」。
           真机推翻——同户对照实验（唯一变量是视频号，等 25 秒回读）：
             · 可读的 1900000000000049 → IN_PROCESS（正常审核）；
             · 读不到的 1900000000000085 → WITH_ISSUES + code 100 · subcode 2013004
               · HARD_ERROR「广告创意中的视频无效」。
           用户实机那 45 条就是这么来的：面板报「建成 45/45」，
           Ads Manager 里 45 条全是「未投放」。
           所以现在读到就跳过，不建注定投不出去的广告。 */
        const note = '有 ' + r.unreadableVideos.length + ' 个视频当前授权读不到（' + u + '），'
          + '用到它们的广告没有建。'
          + '这不是封面问题：建创意那一步能过，Meta 会在审核期判 2013004「广告创意中的视频无效」，'
          + '广告进 Ads Manager 就是「未投放」。'
          + '出路只有一条：换成当前授权读得到的视频号，再点「重建到目标户」续建——'
          + '其余广告、系列、广告组都已经建好了，续建只补这几条。';
        pushRebuildRow(list, '! ' + r.unreadableVideos.length + ' 个视频读不到（相关广告没建）', 'warn', note);
      }
      if (r.badVideos && r.badVideos.length) {
        const n = (r.ads || []).filter(function (a) { return !a.ok; }).length;
        /* 「读不到」和「不能用」是两件事，这里只能照 Meta 的判词说。
           2.7.13 之前这里写的是「当前授权读不到」，而判据是 GET 能不能读到——
           素材库共享进来的视频 GET 不到、建创意却照样能成，于是这段话把「已经建好了」
           说成了「被跳过」（codex 第 10 轮 Q3 抓到的过时文案）。
           现在只有 Meta 明确回 2013004 / 1885395 才进这个分支，所以照实说。 */
        const note = '有 ' + r.badVideos.length + ' 个视频 Meta 明确不让用（回 2013004「广告创意中的视频无效」），'
          + '用到它们的 ' + n + ' 条广告被跳过，其余照建。'
          + '这不是封面图的问题：视频号本身要能被当前授权读到。'
          + '换一个读得到的号，再点「重建到目标户」续建——别的都在，续建只补这几条。';
        pushRebuildRow(list, '! ' + r.badVideos.length + ' 个视频 Meta 不让用（跳过 ' + n + ' 条，其余照建）', 'warn', note);
        toast(note.slice(0, 240), 'warn', 12000);
      }
    }
    async function worker() {
      while (!rebuildStopped && cursor < pending.length) {
        const camp = pending[cursor++];
        try { await rebuildOne(camp); }
        catch (e) {
          if (!poolError) poolError = e;
          await stopRebuild().catch(() => {});
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(adConc, pending.length) }, () => worker()));
    /* 收摊：监听和定时器都得停，否则重建结束后它们还在刷 rbStat，
       把最终那句汇总盖掉。写成防御式的，是为了让只切出这一段跑单测的环境也不炸。 */
    try {
      if (chrome.runtime.onMessage && chrome.runtime.onMessage.removeListener) {
        chrome.runtime.onMessage.removeListener(onRebuildProgress);
      }
    } catch (e) { /* 环境没有 onMessage 就算了 */ }
    try { if (rebuildTicker && typeof clearTimeout === 'function') { clearTimeout(rebuildTicker); } rebuildTicker = 0; } catch (e) { /* 同上 */ }
    /* 停止请求本身可能失败（标签页被关、存档已变更）；吞掉它，否则下面的收尾汇总全被跳过 */
    if (rebuildStopRequest) await rebuildStopRequest.catch(() => {});
    if (poolError) throw poolError;
    const failureText = Number.isSafeInteger(made.failedAds) && made.failedAds >= 0
      ? '失败 ' + made.failedAds + ' 条' + (made.failedAdsPartial ? '（部分未统计）' : '') : '失败未统计';
    if (rebuildStopped) {
      const stopped = '已停止：' + progress() + '（可续建） · ' + failureText;
      $('rbStat').textContent = fatalMessage ? fatalMessage + ' · ' + failureText : stopped;
      repaint(stopped);
      /* 带着真正的原因回去。`fatalCode` 空才是「用户按了停止」；
         有值说明是撞上了 368 / 配额 / 支付 / 令牌这类硬停，
         批量层要按那个代码决定停靠和询问（见 startBatchRebuild 里 r.fatal 那段）。 */
      return { fatal: fatalCode || 'STOPPED', fatalMessage: fatalMessage || stopped, complete: false, runId: (saved && saved.runId) || rebuildRunId || '', failedAds: made.failedAds, failedAdsPartial: made.failedAdsPartial };
    }
    /* 授权状态拿不准：这一轮停在半路，**下一户也不能开**。
       批量层原来是「正常返回 = 这一户成了」，继续建下一户、还把 m06.rebuild 删了——
       可这一户根本没建完，存档一删就续不上了（codex 第八轮第 4 条）。
       所以这里把原因返回给调用方，由它决定是记失败还是继续。 */
    if (fatalMessage) {
      const summary = '已停止：' + progress() + '（可续建）' + ' · ' + fatalMessage
        + ' · ' + failureText;
      $('rbStat').textContent = summary;
      repaint(summary);
      return { fatal: 'FATAL_MESSAGE', fatalMessage: fatalMessage, complete: false, runId: (saved && saved.runId) || rebuildRunId || '', failedAds: made.failedAds, failedAdsPartial: made.failedAdsPartial };
    }
    const ending = saved.finished ? '重建完成' : '本轮结束，仍有未完成系列';
    const summary = ending + '：' + progress() + ' · ' + failureText
      + (saved.finished && made.failedAds === 0 && !made.failedAdsPartial && !made.bad.length ? ' · 全部成功' : '');
    $('rbStat').textContent = summary;
    repaint(summary);
    toast(active ? '重建结束，发布结果见逐条记录' : '重建结束，系列保持暂停', made.bad.length ? 'warn' : 'ok', 5000);
    /* 走到这里只说明「这一轮跑完了」，不等于「整套建完了」——`saved.finished`
       才是权威（bg/06.js:1145 按 done 条目数和 owner / publishPending 算出来的）。
       以前这里无脑返回空 `fatal`，批量层只查 `fatal` 就把「仍有未完成系列」记成
    `ok:true`，还顺手 `remove('m06.rebuild')` 把存档删了，用户想续建都接不上
        （codex 第 2 条）。现在把结论一起带回去，由批量层自己判。 */
    return { fatal: '', fatalMessage: '', complete: !!saved.finished, runId: (saved && saved.runId) || rebuildRunId || '', failedAds: made.failedAds, failedAdsPartial: made.failedAdsPartial };
  }

  function pushRebuildRow(list, title, state, note, onForget) {
    if (state === 'checkpoint') {
      const snapshot = note || {};
      const r = snapshot.result || {};
      const nodes = r.nodes || {};
      const sets = new Set(Object.keys(nodes).filter(k => /^s:\d+$/.test(k) && nodes[k]?.id).map(k => String(nodes[k].id)));
      (r.adsets || []).forEach(s => { if (s.id) sets.add(String(s.id)); });
      const ads = new Set(Object.keys(nodes).filter(k => /\/a:/.test(k) && nodes[k]?.id).map(k => String(nodes[k].id)));
      (r.ads || []).forEach(a => { if (a.ok && a.id) ads.add(String(a.id)); });
      title += '（广告组 ' + sets.size + ' · 广告 ' + ads.size + '）';
      const failures = Array.from(new Set((r.errors || []).concat((r.ads || []).filter(a => !a.ok)
        .map(a => a.name + '：' + (a.message || '失败')), (snapshot.entry || {}).error || [], r.fatalMessage || [])));
      note = '存档：系列 ' + (r.campaign?.id || nodes.campaign?.id || '—')
        + (failures.length ? ' · ' + failures.join('；') : ' · 暂无失败记录');
      state = snapshot.alive ? 'running' : !snapshot.confirmedIdle ? 'unknown'
        : !snapshot.hasResult ? 'fail' : r.complete && !snapshot.entry?.publishPending ? 'ok' : 'partial';
    }
    const row = document.createElement('div');
    row.className = 'item';
    const meta = document.createElement('div');
    meta.className = 'grow';
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = title;
    const s = document.createElement('div');
    s.className = 's';
    s.textContent = note || '';
    meta.appendChild(t);
    meta.appendChild(s);
    row.appendChild(meta);
    const pill = document.createElement('span');
    if (state === 'ok') { pill.className = 'pill pill-ok'; pill.textContent = '已建'; }
    else if (state === 'fail') { pill.className = 'pill pill-err'; pill.textContent = '失败'; }
    else if (state === 'running') { pill.className = 'pill pill-warn'; pill.textContent = '后台执行中'; }
    else if (state === 'unknown') { pill.className = 'pill pill-warn'; pill.textContent = '待确认'; }
    /* 'warn' 是「这一轮有东西被跳过，但整批是成功的」——
       比如几条广告的视频读不到、其余都建好了。写「部分失败」会让人以为
       去 Ads Manager 里还得找哪几条失败了；其实标题里已经写了跳过几条。 */
    else if (state === 'warn') { pill.className = 'pill pill-warn'; pill.textContent = '注意'; }
    else { pill.className = 'pill pill-warn'; pill.textContent = '部分失败'; }
    row.appendChild(pill);
    /* 写入结果未知的节点：在 Ads Manager 里确认没建成之后，点这里放行，下一轮才会重试 */
    if (typeof onForget === 'function') {
      const btn = document.createElement('button');
      btn.className = 'mini';
      btn.textContent = '核对后放行';
      btn.title = '我已在 Ads Manager 看过：这条确实没建成。放行后下次续建会重试它。';
      btn.addEventListener('click', onForget);
      row.appendChild(btn);
    }
    list.appendChild(row);
  }
  /* ---------------- 事件 ---------------- */
  function toast(msg, type, ms) {
    if (window.UI && window.UI.toast) window.UI.toast(msg, type, ms);
    else console.log('[m06]', msg);
  }

  /* 诊断：把每个候选令牌打三个端点的结果摊在页面上，截图就能定位 */
  async function runDiag() {
    const box = $('diagBox');
    box.hidden = false;
    box.textContent = '正在逐个试令牌…';
    try {
      const d = await call({ type: 'diag' });
      const lines = ['候选 ' + d.candidates + ' 个' + (d.act ? ' · 当前户 act_' + d.act : ' · 页面上没带 act')];
      (d.rows || []).forEach((r, i) => {
        lines.push('#' + (i + 1) + ' ' + r.source + ' ' + r.fp);
        lines.push('   me        ' + r.me);
        lines.push('   accounts  ' + r.acc);
        lines.push('   act       ' + r.act);
      });
      if (!(d.rows || []).length) lines.push('页面里一个令牌都没扫到');
      box.textContent = lines.join('\n');
    } catch (e) {
      box.textContent = '诊断失败：' + e.message;
    }
  }

  async function loadIgnored() {
    try {
      const got = await chrome.storage.local.get(IGNORE_KEY);
      const arr = got && Array.isArray(got[IGNORE_KEY]) ? got[IGNORE_KEY] : [];
      ignored = new Set(arr);
      syncIgnoreBtn();
    } catch (e) {}
  }

  function bind() {
    /* 用户一动这个框，就不再是我们替他填的那份了——之后换页签也不许覆盖。 */
    if ($('targetAct')) $('targetAct').addEventListener('input', (e) => {
      if (e && e.target && e.target.dataset) e.target.dataset.auto = '0';
    });
    $('refreshBtn').addEventListener('click', () => { workerTabId = 0; refresh(); });
    const vb = $('verTag');
    if (vb) vb.textContent = 'v' + chrome.runtime.getManifest().version;
    if ($('diagBtn')) $('diagBtn').addEventListener('click', runDiag);
    $('scanBtn').addEventListener('click', scan);
    $('pickAlive').addEventListener('click', () => { $('accHint').textContent = '只扫存活户：' + aliveActs().length + ' 个'; });
    if ($('authBtn')) $('authBtn').addEventListener('click', async () => {
      const btn = $('authBtn');
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '授权中…';
      try {
        const A = window.FBAuth;
        if (!A) throw new Error('auth.js 没加载');
        const got = await A.authorize();
        await A.save(got);
        /* 换过令牌就得让执行体那一侧重新读：它那边的记录缓存有 20 秒，
           不清的话顶部会在这 20 秒里继续显示「未拿到令牌」。
           返回值是「通知送到没有」——没送到不用拦用户（写请求前那道现读会兜住），
           但也不用骗他说一切就绪。 */
        const sent = await dropTokenCache();
        toast('拿到令牌了：' + (got.longLived ? '长期（约 50 天）' : '短期')
          + '。之后建户就不用再借 adsmanager 页签的令牌了。'
          + (sent ? '' : '（执行体这次没应答，下一条写请求会自己现读一遍，不影响正确性。）'), 'ok', 6000);
      } catch (e) {
        toast('授权没成：' + ((e && e.message) || e), 'err', 8000);
      } finally {
        btn.disabled = false;
        btn.textContent = old;
        await renderAuth();
        /* 顶部那行是状态不是装饰：「未拿到令牌」跟这张绿卡并排放着，
           用户只会信「未拿到令牌」。所以保存完就地重读一遍。 */
        await refresh();
      }
    });
    if ($('authClearBtn')) $('authClearBtn').addEventListener('click', async () => {
      const A = window.FBAuth;
      if (!A) return;
      await A.clear();
      /* 执行体那边的内存缓存（tokenCache / 长期令牌记录）也得作废：
         它们不在 storage 里，清 storage 清不到，不清的话清完了还在用旧的。 */
      await dropTokenCache();
      toast('本地令牌已清掉，下次建户会回去借页面令牌', 'ok', 4000);
      await renderAuth();
      await refresh();
    });
    const pasteToggle = $('authPasteToggle');
    if (pasteToggle) {
      const box = $('authPasteBox');
      const input = $('authPaste');
      const btn = $('authPasteBtn');
      function setPasteOpen(open) {
        box.classList.toggle('hidden', !open);
        pasteToggle.setAttribute('aria-expanded', String(open));
        if (open) input.focus();
      }
      pasteToggle.addEventListener('click', () => setPasteOpen(box.classList.contains('hidden')));
      btn.addEventListener('click', async () => {
        const A = window.FBAuth;
        if (!A) { toast('auth.js 没加载', 'err'); return; }
        const got = A.parseRedirect(input.value);
        if (!got.token) { toast('没读到令牌，请粘贴授权成功后的跳转链接或片段', 'err', 6000); return; }
        btn.disabled = true;
        try {
          await A.save({ ...got, src: 'paste' });
          await dropTokenCache();
          // 保存成功后清空明文，避免重新展开时还显示整段令牌。
          input.value = '';
          setPasteOpen(false);
          pasteToggle.focus();
          await renderAuth();
          await refresh();
          toast('已保存' + (got.longLived ? '长期' : '短期') + '令牌', 'ok', 4000);
        } catch (e) {
          toast('令牌保存失败，请重试', 'err', 6000);
        } finally {
          btn.disabled = false;
        }
      });
    }
    /* 停用户面板：按钮开合，第一次展开时才渲染（账户没读到之前展开是空的） */
    if ($('deadBtn')) $('deadBtn').addEventListener('click', () => {
      const card = $('deadCard');
      if (!card) return;
      const willShow = card.classList.contains('hidden');
      card.classList.toggle('hidden', !willShow);
      if (willShow) renderDead();
    });
    if ($('deadClose')) $('deadClose').addEventListener('click', () => {
      if ($('deadCard')) $('deadCard').classList.add('hidden');
    });
    /* 行是动态造的，用事件代理接「为什么」 */
    if ($('deadList')) $('deadList').addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (!btn) return;
      explainAct(btn.dataset.act);
    });
    $('selAll').addEventListener('change', (e) => {
      selected = e.target.checked ? new Set(items.map((it) => it.id)) : new Set();
      renderItems();
    });
    if ($('ignoreBtn')) $('ignoreBtn').addEventListener('click', ignoreLastFails);
    if ($('unignoreBtn')) $('unignoreBtn').addEventListener('click', clearIgnored);
    $('expBtn').addEventListener('click', exportList);
    $('delBtn').addEventListener('click', () => {
      const n = selected.size;
      if (!n) { toast('先勾选要删的广告', 'err'); return; }
      $('confirmText').textContent = '要删除 ' + n + ' 条广告？删除后不可恢复。';
      $('confirm').classList.remove('hidden');
    });
    $('stopDelBtn').addEventListener('click', stopDelete);
  $('retryBtn').addEventListener('click', () => {
      const retry = items.filter((it) => it.state === 'fail').map((it) => it.id);
      if (!retry.length) { toast('没有失败项可重试', 'info'); return; }
      selected = new Set(retry);
      renderItems();
      $('failBox').classList.add('hidden');
      $('confirmText').textContent = '重试 ' + retry.length + ' 条失败的广告？';
      $('confirm').classList.remove('hidden');
    });
    $('confirmNo').addEventListener('click', () => $('confirm').classList.add('hidden'));
    $('confirmYes').addEventListener('click', () => {
      $('confirm').classList.add('hidden');
      doDelete();
    });

    document.querySelectorAll('.seg-i').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.seg-i').forEach((x) => x.classList.toggle('on', x === b));
        const tab = b.dataset.tab;
        $('paneScan').classList.toggle('hidden', tab !== 'scan');
        $('paneImport').classList.toggle('hidden', tab !== 'import');
      });
    });

    async function handleImportFile(f) {
      if (!f) return;
      try {
        importInfo = await readExport(f);
        importInfo.fileName = f.name;
        importPlan = null;
        $('rebuildCard').classList.add('hidden');
        /* 2026-11-27：跨户复制没有公开 API（POST /act_X/adcopies 在 v15~v22 全是
           2500 Unknown path components；真端点 POST /{ad_id}/copies 只在同一个户里复制），
           所以不管表里有没有广告 ID，都只有「按表重建」这一条路。
           以前这里按 noIds 分成「复制」和「重建」两个出口，复制那条永远是坏的。 */
        {
          importPlan = window.FBImportPlan.buildPlan(
            { headers: importInfo.headers, rows: importInfo.rows }, {}
          );
          const st = importPlan.stats;
          $('fileHint').textContent = f.name + '：' + st.usedRows + ' 行 / 系列 ' + st.campaigns
            + ' / 广告组 ' + st.adsets + ' / 广告 ' + st.ads + ' / 语言位 ' + st.langs
            + '（按表重建）';
          $('srcPill').textContent = importInfo.srcAct ? ('源户 ' + importInfo.srcAct.replace(/^act_/, '')) : '源户 —（表里没有账户列）';
          $('cntPill').textContent = st.ads + ' 条待重建';
          /* 预填只在「全表同一个主页/像素」时做：一张表跨多个主页时预填第一行的值，
             会让 buildPlan 把整表覆盖成同一个。多值时留空，按行取。 */
          const pageSet = new Set();
          const pixelSet = new Set();
          importPlan.campaigns.forEach((c) => c.adsets.forEach((s) => {
            if (s.pageId) pageSet.add(s.pageId);
            if (s.pixelId) pixelSet.add(s.pixelId);
            /* 帖子广告的主页跟着帖子自己的 owner 走（plan.js 里 kind=post 时 pageId=postOwner），
               可能跟同组第一条不一样。只看组级会把「同组两个 owner」误判成「全表一个主页」，
               于是预填第一条的值，提交时又变成整表显式覆盖 —— 第二条广告被强行改成第一条的主页，
               用户没指定过，界面上也看不出来。 */
            (s.ads || []).forEach((a) => { if (a && a.pageId) pageSet.add(a.pageId); });
          }));
          const onePage = pageSet.size <= 1;
          const onePixel = pixelSet.size <= 1;
          $('pageId').value = onePage ? (importPlan.defaults.pageId || '') : '';
          $('pixelId').value = onePixel ? (importPlan.defaults.pixelId || '') : '';
          $('pageId').placeholder = onePage ? '表里没读到，请手填' : '表里有多个主页，留空＝按每行的来';
          $('pixelId').placeholder = onePixel ? '表里没读到，请手填' : '表里有多个像素，留空＝按每行的来';
          if (importPlan.defaults.beneficiary) $('beneficiary').value = importPlan.defaults.beneficiary;
          if (importPlan.defaults.payer) $('payer').value = importPlan.defaults.payer;
          loadAdvertisers();
          loadPages();
          loadPixels();
          const warn = importPlan.warnings;
          let multi = 0;
          importPlan.campaigns.forEach((c) => c.adsets.forEach((s) => s.ads.forEach((a) => {
            const n = (a.languages || []).filter((l) => l && (l.localeId || l.locale) && (l.title || l.body)).length;
            if (n > 1) multi += 1;
          })));
          /* 摘要只回答一件事：这份表现在能不能跑。以前写「体检发现 N 条要处理的问题」，
             N 把「建不出来的」和「只是和表里不一致的」加在一起数，
             于是 3 条纯提示也让用户以为要动手改表——真机五张表一条都不改就全建成了。
             现在按四档口径说：先报挡不挡得住，再报有几条要留意。 */
          const g0 = splitIssues(warn);
          const rest0 = g0.warn.length + g0.deferred.length + g0.unknown.length;
          let verdict;
          if (!warn.length) verdict = '没有明显问题';
          else if (g0.block.length) verdict = g0.block.length + ' 处会建不出来' + (rest0 ? '，另 ' + rest0 + ' 条要留意' : '');
          else verdict = '可以建' + (rest0 ? '，' + rest0 + ' 条要留意' : '');
          $('planHint').textContent = '系列 ' + st.campaigns + ' · 广告组 ' + st.adsets + ' · 广告 ' + st.ads
            + ' · 语言位 ' + st.langs
            + (multi ? '｜其中 ' + multi + ' 条广告带多个语言位，每条仍然只建一条广告（语言都塞进同一个创意）' : '')
            + '｜' + verdict;
          renderPlanIssues(warn);
          $('rebuildCard').classList.remove('hidden');
          setStage(3);
        }
      } catch (err) {
        $('fileHint').textContent = err.message;
        toast(err.message, 'err', 4000);
      }
    }

    $('fileInput').addEventListener('change', async (e) => {
      await handleImportFile(e.target.files && e.target.files[0]);
      /* 同一个文件再选一次也要能触发，否则改完表重选没反应 */
      e.target.value = '';
    });
    /* 拖放：以前只做了 label/for 点选，拖文件进来浏览器会把整页导航到 file://，
       popup 直接白掉，用户看到的就是「拖进去建不了」。这里接管 drop。
       dragover 必须 preventDefault，否则浏览器不认这是有效放置区。 */
    (function bindDropZone() {
      /* 桩环境里 document 可能只有一个 getElementById，别把整个 popup 带崩 */
      const dz = typeof document.querySelector === 'function' ? document.querySelector('.dz') : null;
      if (!dz) return;
      const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
      ['dragenter', 'dragover'].forEach((t) => {
        dz.addEventListener(t, (e) => { stop(e); dz.classList.add('over'); });
      });
      dz.addEventListener('dragleave', (e) => { stop(e); dz.classList.remove('over'); });
      dz.addEventListener('drop', async (e) => {
        stop(e);
        dz.classList.remove('over');
        const dt = e.dataTransfer;
        const f = dt && dt.files && dt.files[0];
        if (!f) return;
        await handleImportFile(f);
      });
      /* 拖到窗口别处也不能让浏览器把 popup 导航走；顺手也当导入——
         人有把文件拖到面板任意位置的习惯，落在别处没反应一样叫「拖进去建不了」。 */
      if (typeof document.addEventListener === 'function') {
        document.addEventListener('dragover', (e) => e.preventDefault());
        document.addEventListener('drop', async (e) => {
          e.preventDefault();
          const dt = e.dataTransfer;
          const f = dt && dt.files && dt.files[0];
          if (!f) return;
          await handleImportFile(f);
        });
      }
    })();
    $('rebuildBtn').addEventListener('click', startRebuild);
    if ($('batchBtn')) $('batchBtn').addEventListener('click', () => { startBatchRebuild(); });
    if ($('preflightBtn')) $('preflightBtn').addEventListener('click', () => { runPreflight(); });
    /* 体检明细默认收起：点摘要那一行才展开。aria-expanded 是唯一的状态来源，
       renderPlanIssues 每次渲染都读它，所以重新导表不会把用户展开的又收回去。 */
    if ($('planIssuesSum')) {
      $('planIssuesSum').addEventListener('click', () => {
        const sum = $('planIssuesSum');
        const box = $('planIssues');
        const open = sum.getAttribute('aria-expanded') === 'true';
        sum.setAttribute('aria-expanded', open ? 'false' : 'true');
        if (box) box.classList.toggle('hidden', open);
        if ($('planIssuesMore')) $('planIssuesMore').textContent = open ? '展开' : '收起';
      });
    }
    const noBlockWarn = $('noBlockWarn');
    if (noBlockWarn) {
      chrome.storage.local.get(NO_BLOCK_WARN_KEY).then((saved) => {
        noBlockWarn.checked = saved[NO_BLOCK_WARN_KEY] === true;
      }).catch(() => {}).finally(() => { noBlockWarn.disabled = false; });
      noBlockWarn.addEventListener('change', async () => {
        const checked = noBlockWarn.checked;
        noBlockWarn.disabled = true;
        try {
          await chrome.storage.local.set({ [NO_BLOCK_WARN_KEY]: checked });
        } catch (e) {
          noBlockWarn.checked = !checked;
          toast('限流提醒设置保存失败，请重试', 'err', 6000);
        } finally {
          noBlockWarn.disabled = false;
        }
      });
    }
    const rbFresh = $('rbFresh');
    if (rbFresh) {
      /* 记住勾选：用户一旦决定「重新建」，下一批大概率也是这个意思，
         每批都要去勾一次太容易忘，忘了就变成「续上次」，正是他不想要的。 */
      chrome.storage.local.get(FRESH_BUILD_KEY).then((saved) => {
        rbFresh.checked = saved[FRESH_BUILD_KEY] === true;
      }).catch(() => {});
      rbFresh.addEventListener('change', async () => {
        try {
          await chrome.storage.local.set({ [FRESH_BUILD_KEY]: rbFresh.checked });
        } catch (e) { toast('「从头建」设置保存失败，这一轮仍按当前勾选走', 'err', 6000); }
      });
    }
    $('rbStop').addEventListener('click', () => {
      if (!rebuildBusy || $('rbStop').disabled) return;
      /* 批量跑的时候「停止」要连下一户也别开始 */
      batchStop = true;
      const stopping = stopRebuild();
      $('rbStat').textContent = '正在停止…（已建好的会保留，下次可续建）';
      stopping.catch((e) => toast('停止请求失败：' + e.message, 'err', 6000));
    });
    $('advRefresh').addEventListener('click', loadAdvertisers);
  $('advWide').addEventListener('click', function () {
    $('advHint').textContent = '正在跨户找公示（最多 5 个户，约几秒）…';
    loadAdvertisers({ wide: true });
  });
    $('advSel').addEventListener('change', applyAdvertiserSelection);
    $('pageRefresh').addEventListener('click', loadPages);
    $('pageSel').addEventListener('change', function () {
      const v = String(this.value || '').trim();
      if (v) $('pageId').value = v;
    });
    /* 像素下拉和主页下拉一样：选了就填进输入框，别的什么都不做。
       这里刻意不写「选完自动重建」之类的便利逻辑——像素关乎归因，
       人点了哪个就是哪个，剩下的交给体检那一关去核。 */
    $('pixelRefresh').addEventListener('click', loadPixels);
    $('pixelSel').addEventListener('change', function () {
      const v = String(this.value || '').trim();
      if (v) $('pixelId').value = v;
    });
    ['beneficiary', 'payer'].forEach((id) => {
      $(id).addEventListener('input', () => { $('advSel').value = ''; });
    });

  }

  bind();
  loadIgnored();
  refresh();
  /* 令牌状态跟网络无关，先单独画一次，不用等 refresh 那头把账户读完 */
  renderAuth();
})();
