// 06 · 上户与巡检 · 页面侧执行体
//
// 为什么要有它：Graph API 需要 access_token，而这个令牌只在 Ads Manager 页面里能拿到。
// 所以真正的请求都在这里发（页面同源 fetch），popup 只负责界面，靠 __m: 'm06' 消息跟它说话。
(() => {
  if (window.__fbOps06) return;
  window.__fbOps06 = true;

  const VERSIONS = ['v21.0', 'v20.0', 'v19.0'];
  const HOST = 'https://graph.facebook.com/';
  let apiVersion = '';

  /* ---------------- 令牌 ---------------- */
  function tokenFromLocalStorage() {
    try {
      const keys = ['__accessToken', 'ACT_ACCESS_TOKEN', 'ACCESS_TOKEN', 'accessToken', 'token'];
      for (const k of keys) {
        const v = window.localStorage.getItem(k);
        if (v && v.length > 20) return v;
      }
    } catch (e) { /* 无痕模式可能禁用 */ }
    return null;
  }

  /* 只靠「读页面」拿令牌，不再往主世界（MAIN world）注入脚本：
     注入主世界是 Facebook 判定「扩展干扰」的主要依据，一注入就弹警告。
     Ads Manager 自己请求 Graph 时会把 access_token 挂在 URL 上，
     performance 资源条目里就留着这些地址，隔离世界读得到。 */
  const TOKEN_IN_URL = /[?&]access_token=(EAA[A-Za-z0-9_-]{20,})/;

  function tokensFromPerformance() {
    const out = [];
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (const e of entries) {
        const m = String(e.name || '').match(TOKEN_IN_URL);
        if (m) out.push({ token: m[1], source: 'performance' });
      }
    } catch (e) { /* 老内核没有 performance */ }
    return out;
  }

  /* 页面里有时会把令牌写进内联 <script>，隔离世界能直接读 DOM 文本 */
  function tokensFromInlineScripts() {
    const out = [];
    try {
      const nodes = document.querySelectorAll('script:not([src])');
      for (const n of nodes) {
        const text = n.textContent || '';
        if (text.length < 40 || text.indexOf('access_token') < 0) continue;
        const re = /"access_token"\s*:\s*"(EAA[A-Za-z0-9_-]{20,})"/g;
        let m;
        while ((m = re.exec(text))) out.push({ token: m[1], source: 'inline' });
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  async function tokensFromPage() {
    return tokensFromPerformance().concat(tokensFromInlineScripts());
  }

  /* 令牌指纹：只留长度和前 6 位，够排查也不会泄漏整串 */
  function fp(token) {
    const t = String(token || '');
    return t.slice(0, 6) + '…(' + t.length + ')';
  }

  let tokenCache = null;      /* { token, source, verified } */
  let probeLog = [];          /* 最近一次逐个试的结果，诊断用 */

  async function candidateTokens() {
    const out = [];
    const seen = Object.create(null);
    const push = (token, source) => {
      if (!token || seen[token]) return;
      seen[token] = 1;
      out.push({ token: token, source: source });
    };
    const ls = tokenFromLocalStorage();
    if (ls) push(ls, 'localStorage');
    const page = await tokensFromPage();
    page.forEach((x) => push(x.token, x.source || 'page'));
    return out;
  }

  /* 真的能用才算数：拿 me?fields=id 探一下，返回不带 error 的 JSON 就是好令牌 */
  async function probeToken(token, version) {
    const r = await sendToBackground({
      __m: 'm06', type: 'graph', version: version || 'v21.0', path: 'me/adaccounts',
      method: 'GET', qs: { fields: 'id,account_status', limit: '1' }, body: {}, token: token,
    });
    if (!r || !r.ok) return { ok: false, why: (r && r.error) || '请求失败' };
    if (r.data && r.data.error) {
      const e0 = r.data.error;
      /* 368 / 3252001 是账户级封锁，不是令牌坏了。以前这里一律判「令牌不可用」，
         报出来的话是「这个号没有广告接口权限，或令牌已过期」——把人往重新登录上引，
         实际是等几十分钟就好。认出来当令牌可用，让后面的请求自己撞出真实原因。 */
      if (Number(e0.code) === 368 || Number(e0.error_subcode) === 3252001) {
        return { ok: true, blocked: true };
      }
      /* 80004 是额度用完，令牌本身是好的。当成「令牌不可用」会把人引去重新登录，
         而真实动作只有「等 10–30 分钟」。按可用放行，让后续请求自己撞出配额原因。 */
      if (Number(e0.code) === 80004) {
        return { ok: true, quota: true };
      }
      return { ok: false, why: (e0.message || '') + '（code ' + (e0.code || '?') + '）' };
    }
    return { ok: true };
  }

  /** 找出第一个真能用的令牌；都不行就带着原因抛错 */
  /* OAuth 存下来的标准令牌。优先用它，理由有三条：
     ① 它不绑 cookie。页面扒出来的那个绑 c_user / xs，能力被页面上下文限住；
        OAuth 的这个拿到哪儿都能发（实测：Node 里直接 fetch 就通）。
     ② 后台发请求本来就不带 cookie（`bg/06.js` 的 graph() 没设 credentials），
        所以标准 bearer 令牌才是这条通路本来该用的东西。
     ③ 它是长期令牌（约 50 天），页面刷新、换户、F5 都不会让它消失；
        而页面扒的那个每次刷新都可能变，赶上页面没加载完就得干等。

     过期了不报错，返回空字符串退回扒页面那条老路——用户还能接着干活，
     只是回到原来的限制里。UI 上会提示去重新授权。 */
  /* 长期令牌这条记录存在 chrome.storage.local 的 m06.oauth 里。

     但 **离屏文档里没有 chrome.storage**（实测 Object.keys(chrome) 只有
     [csi, loadTimes, runtime]），所以上面那套「直接在离屏里读」根本不成立：
     读不到 → 当成没令牌 → 每条请求退回扒页面 → 离屏又没有页面可扒 → 抛 NO_TOKEN。
     表现就是面板一边显示「令牌有效 · 长期令牌」（那个读的是 popup 自己的 storage），
     一边显示「未拿到令牌」+「主页预检没跑完」，两句话互相打脸。

     所以读不到就问后台要：后台是 service worker，有 storage 权限，
     跟 popup 读的是同一份 local。

     加 20 秒缓存：一次重建里 case 'token'、diag()、每轮 getToken 都会问，
     每次都走一遍消息往返没必要；而 20 秒足够短，用户刚点完授权再刷新就能看到。 */
  let oauthRecCache = null;
  let oauthRecCachedAt = 0;
  /* 被 Meta 回过 190 的那一枚令牌。存着它是为了别再拿出来用第二遍：
     清缓存只能让下一次重读，读回来的还是 storage 里那一条死的。 */
  let oauthDeadToken = '';
  /* 上一次读记录「到底读到了没有」。缓存里是 null 有两种意思：
     用户真的没授权（读到了，就是空），和这次根本没读到（后台超时之类）。
     把这两件事混成一个 null，后面就会把「读不到」当成「被清掉了」，
     手上一枚好用的令牌说扔就扔——重建跑到一半直接红。 */
  let oauthRecKnown = false;
  /* 读记录的「代数」。每次清缓存（判死、dropOauth）都 +1。
     一次读是异步的，可能刚发出消息、用户那边就换了授权或者令牌被判死了；
     等回包到达时，手上这份已经是过期的答案。没有这个计数，
     迟到的旧回包会把新令牌的缓存盖回旧令牌——codex 用 VM 复现过：
     拿到 B、dropOauth 之后缓存又被 A 覆盖，接着建广告全用 A。 */
  let oauthGen = 0;
  const OAUTH_REC_CACHE_MS = 20 * 1000;

  /* 并发读的先后顺序。seq 在**发起读之前**分配，不是回来之后。

     为什么：我们关心的是「谁看到的世界更新」，而世界被观察的先后 = 发起读的先后。
     回来之后再编号就反了——先发的那份可能后回来，编号反而更大。
     不记这个，一份迟到的旧回包会把别人刚观察到的 B 覆盖回 A
     （codex 第七轮复现：POST 用 B → 下一枪 POST 用 A → 再下一条 GET 还是 A）。

     规矩只有一条，写在 commitOauthRecord 里：谁发号大谁说了算。
     所有会写 oauthRecCache 的地方都必须走它——复核、普通读取、以及判空。 */
  let oauthReadSeq = 0;
  let oauthWroteSeq = 0;

  /* 唯一允许写 oauthRecCache 的地方。
       seq   这次读的号（发起读之前拿的）
       rec   读到的记录；null = 读到了「空」
       known 这次到底读没读到（false = 没读到，不是空）

     `rec === null` 也要提交：不提交的话，一份迟到的「读到 A」会把
     「别人已经确认清空了」这件事盖回去，然后拿着 A 继续发
     （codex 第八轮：旧 POST 读到 A 后挂起，新 POST 确认已清除并报 TOKEN_EXPIRED，
      旧 POST 仍发出 A）。 */
  function commitOauthRecord(seq, rec, known) {
    if (!known) return false;
    if (seq < oauthWroteSeq) return false;
    oauthRecCache = rec;
    oauthRecCachedAt = Date.now();
    oauthRecKnown = true;
    oauthWroteSeq = seq;
    return true;
  }

  async function readOauthRecord(retried, fresh) {
    /* fresh = 不信缓存，现读一遍。写请求前用它复核授权有没有被换过：
       那时「20 秒缓存」恰好是最不该生效的东西。 */
    if (!fresh && oauthRecCache && Date.now() - oauthRecCachedAt < OAUTH_REC_CACHE_MS) return oauthRecCache;
    const gen = oauthGen;
    /* 号在发起读之前拿。放在 await 之后拿就反了：先发的那份可能后回来，
       回来才编号反而更大，于是它能盖掉别人更新的观察
       （codex 第九轮：先挂起读 A，新 POST 确认并使用 B，最后恢复旧读，缓存被写回 A）。 */
    const mySeq = ++oauthReadSeq;
    let rec = null;
    let localReadable = false;
    try {
      /* 页面里（content script）自己就有 storage，直接读，省一次消息往返 */
      if (chrome && chrome.storage && chrome.storage.local) {
        const got = await chrome.storage.local.get('m06.oauth');
        localReadable = true;
        const saved = got && got['m06.oauth'];
        if (saved && saved.token) rec = saved;
      }
    } catch (e) { /* 读不了就是离屏文档那种情况，往下问后台 */ }
    /* 只有「本地根本读不了」才值得问后台——两边读的是同一份 local，
       本地读得到且是空的，问过去也是空的，白跑一次消息往返。 */
    let known = localReadable;
    if (!rec && !localReadable) {
      try {
        const r = await sendToBackground({ __m: 'm06', type: 'oauthToken' }, 5000);
        if (r && r.ok) {
          known = true;
          if (r.record && r.record.token) rec = r.record;
        }
      } catch (e) { /* 后台也读不到：既不算有，也不算「确认没有」 */ }
    }
    /* 这份答案是不是还是「当前那一代」的？
       不是就别写缓存，也别把它当成结论用——期间有人清过（换授权 / 判死），
       我们手上这枚可能已经是被替换掉的旧令牌。

       重读一次（只重读一次）：多数情况下这次重读立刻命中「本地的 storage」，
       不值几个钱；而要是不重读、直接把旧那枚返回给调用方，
       调用方就会拿它去建广告——用户刚点完「重新授权」，第一枪却打在那枚
       刚被他换掉的旧令牌上。这个「一瞬间」恰恰是最容易被当成
       「授权了还是不行」的那一次。 */
    if (gen !== oauthGen) {
      if (retried) return null;
      /* fresh 要一起传下去：调用方要的是「不信缓存的现读」，重读这一次也不能吃缓存。 */
      return readOauthRecord(true, fresh);
    }
    /* 走统一提交：读序保护不只对复核的 ok 生效，读空、普通读取也要受它管。
       不走的话，一份迟到的「读到 A」会把别人确认过的 B（或者确认过的空）盖回去
       （codex 第八轮：new:B → read:A）。 */
    if (!commitOauthRecord(mySeq, rec, known)) {
      /* 这次观察比已经落盘的那份旧，不算数：别把它交给调用方，
         否则调用方会拿着旧世界的那枚去发请求（判空同样适用——
         「读到空」被拒说明别人已经看到了更新的东西）。 */
      return oauthRecCache && oauthRecCache.token ? oauthRecCache : null;
    }
    return rec;
  }

  /* 现读一次授权记录，不碰缓存、不判跨代。读不到就老实说读不到。
     抽出来是因为「写前复核」要能分清三件事：读到了有、读到了空、根本没读到。
     readOauthRecord 会把「没读到」和「读到了空」压成同一个 null（它靠
     oauthRecKnown 这个全局变量补），用它做复核容易把两者又混回去。 */
  async function fetchOauthRecordOnce(timeoutMs) {
    /* 总截止时间必须套在**整条链路**外面，不能只往下传一个小一点的超时：
       本地 storage.get 没有计时器（离屏里会直接抛），后台那趟又会被
       sendToBackground 加上 5000（传 5000 实际成 10000），共享层在
       「没有接收方」时还会再排一个计时器。只调参数的话，剩 50ms 也照样能走十几秒
       （codex 第九轮实测：8 秒预算实际用了 13 秒）。
       套在外面，无论底下怎么拖，到点就是「这次没读到」。 */
    if (!timeoutMs) return fetchOauthRecordOnce0(0);
    let hit = false;
    let timer = 0;
    const race = new Promise(function (res) {
      timer = setTimeout(function () { hit = true; res(null); }, Math.max(1, timeoutMs));
    });
    const got = await Promise.race([fetchOauthRecordOnce0(timeoutMs), race]);
    /* 本地读常常几十毫秒就回来了，计时器却还挂在预算末尾。
       不清掉的话，一次复核读四次就在事件循环里留四个几十秒的定时器——
       离屏文档是常驻的，这些定时器会一直攒着。 */
    /* 防御式收尾：单元测试的 vm 上下文里没给 clearTimeout，
       别为了一句清理把整条重建打崩（这里出错的代价是「读不到授权」）。 */
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
    if (hit || !got) return { rec: null, known: false };
    return got;
  }

  async function fetchOauthRecordOnce0(timeoutMs) {
    let rec = null;
    let known = false;
    try {
      if (chrome && chrome.storage && chrome.storage.local) {
        const got = await chrome.storage.local.get('m06.oauth');
        known = true;
        const saved = got && got['m06.oauth'];
        if (saved && saved.token) rec = saved;
      }
    } catch (e) { /* 离屏文档没有 chrome.storage，往下问后台 */ }
    if (!rec && !known) {
      try {
        /* 上限跟着调用方的剩余预算走（见 reviewOauth 的 budgetMs）；
           不传就是原来那 5000（经共享层加成 10000）。 */
        const ask = timeoutMs && timeoutMs < 5000 ? timeoutMs : 5000;
        const r = await sendToBackground({ __m: 'm06', type: 'oauthToken' }, ask);
        if (r && r.ok) {
          known = true;
          if (r.record && r.record.token) rec = r.record;
        }
      } catch (e) { /* 后台也没应答：既不算有，也不算确认没有 */ }
    }
    return { rec: rec, known: known };
  }

  /* 写请求发出之前复核一次授权。三态，必须分开：
       { state: 'ok', token }   —— 存储里有可用的长期令牌，用它
       { state: 'empty' }       —— 读到了，但没有可用的（没授权 / 过期 / 被判死）
       { state: 'unreadable' }  —— 这次没读到（后台超时、storage 抛错）

     为什么不能把后两者混起来（codex 第五轮两条）：
       · 把 unreadable 当 empty → 一次网络抖就报「授权已经换过」，整轮重建叫停；
       · 把 unreadable 当「照原样发」→ 用户保存了 B、失效通知没送到，这一条
         仍然带着 A 出去，而他以为用的是新的。

     读不到就再问一次：单次抖动不值得判死，也不值得放行旧令牌。
     第二次仍读不到，就明确报「暂时读不到」，让这一条停在发送前——
     停在发送前是安全的，写出去才是不安全的。 */
  /* 复核一次最多读四次，而每次「读不到」在离屏里要走一趟后台消息
     （单趟上限 10 秒：sendToBackground 的 5000 被共享层加成了 10000）。
     四趟就是四十秒——共享层那次原样重发会被它拖到四十秒后才回话，
     而这四十秒里用户只看到「正在建」。给它一个总预算：
     到点就当作「这次没读到」，交给上层按 unreadable 处理（停在发送前，安全）。
     守卫那边预算给得短（反正下一轮还会重来），写前复核给得宽。 */
  const REVIEW_BUDGET_GUARD_MS = 8000;
  const REVIEW_BUDGET_WRITE_MS = 20000;
  async function reviewOauth(budgetMs) {
    /* 这次复核是从哪一代发出的。读是异步的，回来时代数可能已经变了
       （用户点了重新授权、或者 190 把某一枚判死）——那么这份答案描述的是旧世界：
       它可能是刚被换掉的那一枚的 A，而 `rv.token === token` 恰好成立，
       于是代码高高兴兴把 A 发出去（codex 第六轮复现：dropOauth 已确认，POST 仍带 A）。
       跨代就丢掉重读一次；重读还在变，就停在发送前，别赌。 */
    const t0 = Date.now();
    let cut = false;
    /* 每次读都是一次独立的观察，各拿一个号；返回的 seq 用的是**最后一次读**的号。
       共用一个号会出这种岔子：旧复核挂起 → 用户换授权（dropOauth）→
       普通读提交 B（拿到更大的号）→ 复核重新读到更新的 C，
       可 C 还带着第一代的号，在排序里输给 B，POST 就发出 B 去了
       （codex 第十轮第 3 条实测）。号在发起读之前拿，见 oauthReadSeq 那段注释。 */
    let seq = 0;
    const readOnce = async function () {
      const mySeq = ++oauthReadSeq;
      let got;
      if (!budgetMs) {
        got = await fetchOauthRecordOnce();
      } else {
        const left = budgetMs - (Date.now() - t0);
        if (left <= 0) {
          cut = true;
          got = { rec: null, known: false };
        } else {
          /* 光在开口之前拦是不够的：已经发出去的那一次自己会挂满十秒
             （离屏里就是一趟后台消息，sendToBackground 传 5000 → 共享层加 5000）。
             所以按剩余预算把这一次的上限也压下来——预算只有八秒时，
             就别再给它十秒。 */
          got = await fetchOauthRecordOnce(left);
        }
      }
      seq = mySeq;
      return got;
    };
    const gen = oauthGen;
    let r = await readOnce();
    if (!r.known) r = await readOnce();
    if (gen !== oauthGen) {
      const gen2 = oauthGen;
      r = await readOnce();
      if (!r.known) r = await readOnce();
      if (gen2 !== oauthGen) return { state: 'unreadable', token: '', stale: true, seq: seq, cut: cut };
    }
    if (!r.known) return { state: 'unreadable', token: '', stale: false, seq: seq, cut: cut };
    const t = r.rec && r.rec.token;
    if (!t) return { state: 'empty', token: '', rec: null, seq: seq };
    if (Number(r.rec.expiresAt || 0) <= Date.now()) return { state: 'empty', token: '', rec: null, seq: seq };
    if (oauthDeadToken && String(t) === oauthDeadToken) return { state: 'empty', token: '', rec: null, seq: seq };
    /* 把记录一起带回去：调用方要用它同步 20 秒缓存，
       否则复核已经确认「现在是 B」，紧接着的 GET 又从 oauthRecCache 里捞回 A
       （codex 第六轮复现：post 用 B，下一条 GET 用 A）。 */
    return { state: 'ok', token: String(t), rec: r.rec, stale: false, seq: seq };
  }

  /* 最近一次从长期令牌这条路取出来的那一枚。只用来回答一件事：
     某个 190 说的那枚，是不是长期令牌。判断「是谁」用 lastOauthToken，
     判断「现在缓存的是谁」用 tokenCache.token —— 两者分清，才不会互相误杀。 */
  let lastOauthToken = '';

  async function oauthToken(fresh) {
    /* fresh = 别吃那 20 秒缓存，现读一遍。两个地方用它：
       ① 写请求真正发出去之前（换了授权但失效通知没送到时，缓存里还是旧的）；
       ② 面板问「现在有令牌吗」（用户刚点完授权，那 20 秒里他看到的仍是旧答案）。 */
    const saved = await readOauthRecord(false, !!fresh);
    if (!saved || !saved.token) return '';
    if (Number(saved.expiresAt || 0) <= Date.now()) return '';
    /* 被 190 判死过的那一枚不再拿出来用。
       只清缓存不够：storage 里那条记录还在，重读又把同一枚捞回来，
       于是「重试」永远在重试一枚死令牌——codex 就是这么复现出来的。 */
    if (oauthDeadToken && String(saved.token) === oauthDeadToken) return '';
    lastOauthToken = String(saved.token);
    return String(saved.token);
  }

  /* 令牌被 Meta 明确判死（code 190）时调这个。dead 必须传**这次请求真正用过的那一枚**
     （api() 里的局部 token），不能传 tokenCache.token —— 两者可能已经不是同一个了：
     请求发出去的时候用的是 A，用户中途换成 B，190 回来时 tokenCache 里已经是 B。
     传 tokenCache 就会把 B 判死（codex 第一条复现：换授权后旧请求的 190 误杀新令牌）。

     返回值表示「这次是不是真把当前这一枚清掉了」，调用方只用来决定提示语。 */
  function forgetOauthToken(dead) {
    const d = String(dead || '');
    /* 只认「最后一枚长期令牌」：页面令牌撞 190 不该动 oauthDeadToken，
        否则一枚已经被判死的长期令牌会被这个动作重新放出来
        （codex 第三条复现：A 死 → 页面令牌也撞 190 → 下次重读 A 又活了）。 */
    if (d && d === lastOauthToken) oauthDeadToken = d;
    /* 带参调用 = 「这一枚死了」：缓存里已经不是它，说明期间有人换过令牌，
        清掉会把新那枚连同它的探测结果一起丢，所以不动。
        不带参调用 = 「用户动过授权，重新看一遍」，无条件清。 */
    if (d && (!tokenCache || tokenCache.token !== d)) return false;
    oauthRecCache = null;
    oauthRecCachedAt = 0;
    /* known 也要跟着归零。它表示的是「我们确认过存储里现在是什么」，
       记录都清掉了，这个「确认过」就失效了。
       不归零的话会出现这种误导：清缓存之后某次读失败（后台超时），
       readOauthRecord 返回 null，而 oauthRecKnown 还是 true，
       面板上就显示成「授权记录在，但过期或被判死」——其实我们根本没读到
       （codex 第十轮建议改第 1 条：forgetOauthToken 后读失败仍报 oauthKnown:true）。 */
    oauthRecKnown = false;
    oauthGen++;
    tokenCache = null;
    probeLog = [];
    return true;
  }

  /* 「只认长期令牌那一路」——连点两次授权、或者探活途中换代时用它收尾。
     单独抽出来是为了把 tokenCache 一起写对：这个函数返回的是「手上这枚是长期令牌」，
     而 request() 判断「要不要写前复核」靠的是下面那句从 tokenCache 反推
     （tokenCache.token === token && tokenCache.source === 'oauth'）。
     只返回字符串、不写 tokenCache，反推就会得出「这不是长期令牌」，
     写前复核被整段跳过——换掉的旧令牌照样发出去（codex 第五轮第 3 条同一类）。
     所以这里必须落 tokenCache，和 getToken() 其他返回点保持同一个约定：
     **返回哪一枚，tokenCache 就指着哪一枚**。 */
  async function pickOauthOnly() {
    const t = await oauthToken();
    if (!t) return '';
    tokenCache = { token: t, source: 'oauth', verified: true };
    probeLog = [{ source: 'oauth', fp: fp(t), ok: true, why: '' }];
    return t;
  }

  /* 取令牌的「带来源」版本：返回 {token, oauth}，oauth 表示这枚是从长期令牌那条路来的。
     为什么不复用全局 tokenCache 反推来源（原来就是这么写的，codex 第六轮第 2 条）：
     两个 getToken() 并发时，第二个会在第一个的调用方继续跑之前把 tokenCache 改成 B，
     第一个手上明明是 OAuth A，反推却得到「不是长期令牌」——
     于是写前复核读到超时也被当成「老路径的页面令牌，放行」，A 就发出去了。
     来源和令牌必须一起返回，由当前这次请求自己拿着。 */
  async function getTokenEx(retried) {
    /* 这一轮是从哪一代授权开始的。

       下面这条路会翻页面资源、再逐个探活，每个探活都是一次网络请求，
       串起来可能好几秒。用户在这几秒里点了「重新授权」，这一串跑完带回来的
       却是「旧世界里的答案」：长期令牌已经换成 B 了，它却把页面里扒到的 P
       当成结果返回，调用方拿去建广告——面板上写着「令牌有效」，
       实际发出去的是另一枚（codex 复现过：dropOauth 之后读到 B，POST 仍带 P）。

       所以每个返回点都先问一句「这一代还是那一代吗」，变过就重来一次；
       重来还在变（连点两次授权）就只认长期令牌那一路——
       它读的是当前记录，不会再从旧世界里挑一枚候选出来。 */
    const gen0 = oauthGen;
    const settled = function (pick) {
      if (gen0 === oauthGen) return pick();
      if (!retried) return getTokenEx(true);
      /* settled 是普通函数，不能在这里 await，用 then 接。 */
      return pickOauthOnly().then(function (only) { return { token: only, oauth: !!only }; });
    };
    /* 长期令牌不用缓存托底：每次现读（带 20 秒缓存），这样用户刚换过令牌、
       刚清掉授权，或者旧令牌被 Meta 判死，下一步就跟上。
       以前这里先看 tokenCache，认了就一直认——换授权后建广告还在用旧令牌，
       一直到撞 190 才换；而 190 清掉的只是 tokenCache，重试又从 oauthRecCache
       里把同一枚旧令牌捞回来，等于永远换不掉。 */
    const viaOauth = await oauthToken();
    if (viaOauth) {
      tokenCache = { token: viaOauth, source: 'oauth', verified: true };
      probeLog = [{ source: 'oauth', fp: fp(viaOauth), ok: true, why: '' }];
      return { token: viaOauth, oauth: true };
    }
    /* 走到这里说明长期令牌这条路上没有可用的（要么没授权，要么过期）。
       页面上扒来的令牌才是可以认一次就一直认的那种——它会随页面刷新而变，
       而这里缓存是「同一次探测的结果」，不是授权状态。 */
    if (tokenCache && tokenCache.verified && tokenCache.token && tokenCache.source !== 'oauth') {
      return settled(function () { return { token: tokenCache.token, oauth: false }; });
    }
    const list = await candidateTokens();
    if (!list.length) {
      /* 离屏文档里没有页面可扒，这句话要是照原样抛出去，用户会一直去刷新 Ads Manager，
         而他真正缺的是一次授权。按运行环境给不同的下一步——同样一个 NO_TOKEN，
         在页面里是「刷新页面试试」，在离屏里只有「去授权」这一条路。 */
      const offscreen = /^chrome-extension:$/.test(location.protocol);
      const err = new Error(offscreen
        ? '还没有长期令牌。点面板顶部的「授权」拿一次（或者用「粘贴」把授权链接贴进来），'
          + '拿到之后建广告就不用再借 Ads Manager 页面了。'
        : '这个页面没露出任何访问令牌：刷新一次 Ads Manager（F5），或点开任意一个广告后再试。');
      err.code = 'NO_TOKEN';
      throw err;
    }
    probeLog = [];
    let quotaHit = null;
    for (const c of list) {
      const p = await probeToken(c.token, apiVersion || 'v21.0');
      probeLog.push({ source: c.source, fp: fp(c.token), ok: p.ok, why: p.why || (p.quota ? '额度用完（80004）' : '') });
      /* 这一次探活是拿「探之前那一代」的名单去问的。等它回来时用户可能已经换了授权，
         那么「这一枚可以用」是旧世界的结论：现在真正该发的可能是 B，
         甚至这一枚已经属于别人了。别拿它写缓存、更别拿它发请求——重来一次。
         （这里不重试会怎样：面板写「令牌有效」，POST 却带着刚被换掉的那枚，
          codex 用 dropOauth + 在途探活复现过。）

         只重来一次：连点两次授权的话第二次还在变，就不要再翻页面候选了
         （那份名单已经不可信），只认长期令牌那一路——它读的是当前记录。 */
      if (gen0 !== oauthGen) {
        if (!retried) return getTokenEx(true);
        const only = await pickOauthOnly();
        return { token: only, oauth: !!only };
      }
      /* 这个令牌本身是好的，只是它代表的账户额度用完了。先记下来接着找下一个——
         页面上可能同时露出好几个号的令牌，别的号还有额度。全都一样时才用它，
         而且不能标 verified（标了下次就不探了，等于把「没额度」记成「验证成功」）。 */
      if (p.ok && p.quota) {
        if (!quotaHit) quotaHit = c;
        continue;
      }
      if (p.ok) {
        tokenCache = { token: c.token, source: c.source, verified: true };
        return { token: c.token, oauth: false };
      }
    }
    if (quotaHit) {
      if (gen0 !== oauthGen) return getTokenEx(true);
      tokenCache = { token: quotaHit.token, source: quotaHit.source, verified: false, quota: true };
      return { token: quotaHit.token, oauth: false };
    }
    const err = new Error('页面里的 ' + list.length + ' 个令牌都用不了：' + (probeLog[0] ? probeLog[0].why : '未知原因')
      + '。可能这个号没有广告接口权限，或令牌已过期——刷新 Ads Manager 后重试。');
    err.code = 'NO_TOKEN';
    err.detail = { probe: probeLog };
    throw err;
  }

  /* 只要令牌本身的地方（ping / 诊断 / 删除任务）用这个薄包装；
     需要知道「这枚是不是长期令牌」的只有 request()，它走 getTokenEx。 */
  async function getToken(retried) {
    const g = await getTokenEx(retried);
    return g && g.token ? g.token : '';
  }

  function tokenInfo() {
    if (!tokenCache) return { hasToken: false, source: 'none' };
    return { hasToken: true, source: tokenCache.source, verified: !!tokenCache.verified, probe: probeLog };
  }

  /* ---------------- Graph 请求 ---------------- */
  function isVersionError(js) {
    const e = js && js.error;
    if (!e) return false;
    return e.code === 2635 || /version|deprecat/i.test(String(e.message || ''));
  }

  /* 请求不能在内容脚本里发：MV3 下内容脚本的 fetch 仍受页面 CORS 约束，
     直接打 graph.facebook.com 会得到 "Failed to fetch"。交给后台代发。 */
  function sendToBackground(payload, timeout, guard) {
    const send = (self.FBKit && self.FBKit.sendBg) ? self.FBKit.sendBg : null;
    if (!send) return Promise.resolve({ ok: false, code: 'NO_KIT', error: '共享消息层没加载（重载扩展）' });
    /* 建创意要传整包 asset_feed_spec，25s 常常不够：超时会被判成「写入结果未知」，
       整条广告卡住等人工核对。写请求给足 180s（多语言 POST /ads 峰值 38s+），读还是 25s。
       客户端比后台多留 5 秒——后台先 abort 会带自己的错误回来，比客户端先放弃有用。 */
    const opts = { timeout: (timeout || 25000) + 5000 };
    /* 共享层在「Chrome 说没有接收方」时会隔 150ms 把**同一份 payload** 再发一次。
       那 150ms 里用户可能刚点完「重新授权」：payload 上钉着旧令牌，
       原样重发就等于拿他刚换掉的那枚去建广告，而面板上写着「令牌有效」。
       （codex 用真 FBKit.sendBg 复现过：dropOauth 之后读到 B，第二次消息仍带着 A。）
       所以把「还能原样再发吗」交给调用方判断——写请求传代数守卫，读请求可以不传。 */
    if (typeof guard === 'function') opts.beforeResend = guard;
    return send(payload, opts);
  }

  /* 路径里可能自带查询串（getAll 就是这么拼的）。要拆出来交给 qs，
     否则后台再拼一次 ?access_token= 就会变成 "…&?access_token="，
     Graph 读不到令牌，只会回「An active access token must be used…」。 */
  function splitPath(path) {
    const s = String(path || '');
    const i = s.indexOf('?');
    if (i < 0) return { path: s, qs: {} };
    const qs = {};
    new URLSearchParams(s.slice(i + 1)).forEach(function (v, k) { qs[k] = v; });
    return { path: s.slice(0, i), qs: qs };
  }

  /* 这些是「请求根本没被受理」的错误：限流与暂时不可用。
     读写都可以安全重发——以前写请求碰到限流直接判 RESULT_UNKNOWN，
     560 条广告的计划跑一半就卡死，还得人工去 Ads Manager 对账。 */
  const RATE_CODES = [2, 4, 17, 32, 613];
  function rateLimited(js) {
    const e = js && js.error;
    if (!e) return false;
    return RATE_CODES.indexOf(Number(e.code)) >= 0;
  }

  /* 80004（buc:call_count）= 这个广告账户这一小时的 Graph 调用额度用完了。
     它必须和上面那几个限流码分开处理，因为重试的方向正好相反：
     限流是「慢一点就过」，配额是「每发一次都算，失败的那次照样计入额度」。
     鲸投那边实测过（CHANGELOG 0.99.54）：撞上后重试 5 次，call_count 从 101% 顶到 108%，
     恢复时间被推后一大截。所以这里一次都不重试，直接抛 QUOTA_EXHAUSTED。

     另外记一道短时闸门：同一轮里并发在飞的请求、以及上层把错误当普通失败继续往下走的分支，
     都会在「发请求之前」被拦住——不打接口才是真的止血。
     闸门按 act 分开记：换个户照常能建，不被这个户拖累。
     TTL 取 10 分钟：实测 10–30 分钟就恢复，到期自动失效，用户点「续建」就能接着跑。 */
  const QUOTA_CODES = [80004];
  const QUOTA_TTL = 10 * 60 * 1000;
  const quotaBlocks = new Map();
  function quotaExhausted(js) {
    const e = js && js.error;
    if (!e) return false;
    return QUOTA_CODES.indexOf(Number(e.code)) >= 0;
  }
  function quotaLeft(actKey) {
    const at = quotaBlocks.get(actKey || '');
    if (!at) return 0;
    const left = QUOTA_TTL - (Date.now() - at);
    if (left <= 0) { quotaBlocks.delete(actKey || ''); return 0; }
    return Math.ceil(left / 60000);
  }
  function quotaError(actKey, detail, path) {
    const d = detail || {};
    const wait = quotaLeft(actKey);
    const err = new Error(
      '账户 ' + (actKey ? 'act_' + actKey : '当前户') + ' 的接口额度用完了（code 80004 · buc:call_count）'
      + (wait ? '，还要等约 ' + wait + ' 分钟' : '') + '。\n'
      + '这是 Meta 按小时给每个广告账户分配的 Graph 调用总量，不是频率太快，也不是账户配置或预算的问题。\n'
      + '要害在：失败的那次请求也计入额度 —— 每重试一次，恢复时间就往后推一次'
      + '（实测重试 5 次把 call_count 从 101% 顶到 108%）。\n'
      + '所以这一轮已经停下，没有再发请求。等 10–30 分钟再点「重建到目标户」续建：'
      + '已经建好的系列 / 广告组 / 创意 / 广告都在存档里，续建接着用，不会重复创建。\n'
      + '不要调小「同时建几个系列」、不要反复点重试 —— 那两件事跟配额无关。');
    err.code = 'QUOTA_EXHAUSTED';
    /* detail 只带错误码这块：整个 error 对象里有 code 就够了，
       下游 errText 会打「code 80004」。 */
    err.detail = d.code != null ? d : null;
    err.path = path;
    err.act = actKey || '';
    err.waitMinutes = wait;
    return err;
  }
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

  /* 账户级封锁（368 / 3252001）一旦撞上，同一轮的并发请求不该继续往上撞——越撞恢复越慢。
     两个维度都记：runId（这一轮重建）和 actId（这个户的写入）。
     只按 runId 拦，遇到不带 runId 的写请求（删广告、补公示）就漏了；
     只按 actId 拦，会把巡检那种读请求也挡掉。所以 actId 这层只管非 GET。 */
  const blockedRuns = new Map();
  const blockedActs = new Map();
  const BLOCK_TTL = 60 * 60 * 1000;

  function actOfPath(p) {
    const m = String(p || '').match(/^act_(\d+)/);
    return m ? m[1] : '';
  }
  /* 到点自动过期：用户等够时间点续建，不该被一小时前的记录一直挡着 */
  function blockLeft(map, key) {
    const t = map.get(key);
    if (!t) return 0;
    if (Date.now() - t > BLOCK_TTL) { map.delete(key); return 0; }
    return Math.ceil((BLOCK_TTL - (Date.now() - t)) / 60000);
  }

  async function request(version, path, opts) {
    const o = opts || {};
    const method0 = String(o.method || 'GET').toUpperCase();
    /* 封锁键：优先从路径认 act_，认不出就用调用方显式带的 actId。
       真实删除/改状态/写公示用的是对象 ID（900001 这种），路径里没有 act_ ——
       只靠路径的话，这类写请求会绕开封锁继续往被封的户上撞。 */
    const actKey = actOfPath(path) || String(o.act || '').replace(/^act_/, '');
    /* 每次真发之前都过一遍：重试循环里也要查，不然一次退避就绕过去了 */
    function assertNotBlocked() {
      if (o.runId && blockLeft(blockedRuns, o.runId)) {
        const b = new Error('这个账户本轮已被 Meta 临时限制（code 368 · 过度使用），剩下的请求不再发。');
        b.code = 'TEMP_BLOCKED';
        b.path = path;
        throw b;
      }
      if (method0 !== 'GET' && actKey && blockLeft(blockedActs, actKey)) {
        const b = new Error('act_' + actKey + ' 刚被 Meta 临时限制（code 368），写入先停下。');
        b.code = 'TEMP_BLOCKED';
        b.path = path;
        throw b;
      }
      /* 配额闸门：这个户刚撞过 80004，10 分钟内一个接口都别再打。
         读也拦——读吃的是同一个额度，多读一次只是把恢复时间往后推。
         放在这里而不是只在循环开头查，是因为退避重试和并发 worker 每轮都会进来一次。 */
      if (quotaLeft(actKey)) throw quotaError(actKey, null, path);
    }
    assertNotBlocked();
    /* 取令牌之前先记一代。为什么要记在**前面**而不是取完之后：
       getToken() 内部可能要走一长串（翻页面资源、再逐个探活，每个探活都是一次网络请求），
       这一串跑完可能好几秒。用户在中间点了「重新授权」，dropOauth 清了 tokenCache，
       可是那次在途的探活回来之后照样会把旧那枚写进 tokenCache 并返回——
       我们在它返回之后才记代数的话，记到的就是「换过之后」的那一代，
       看着对得上，实际手上这枚是换之前探出来的。

       记在前面，返回时代数一变，下面重试循环第一轮就会重取。 */
    const tokenGen0 = oauthGen;
    /* 用带来源的版本：这枚是长期令牌还是页面里扒的，必须由**这一次取令牌**告诉我们。
       不能靠事后查全局 tokenCache（codex 第六轮第 2 条）：
       两个 getToken() 并发时，第二个会在第一个的调用方继续跑之前把 tokenCache 改成 B，
       第一个手上明明是 OAuth A，反查却得到「不是长期令牌」，
       于是写前复核读到超时也被当成「老路径，放行」，A 就发出去了。 */
    const got0 = await getTokenEx();
    let token = got0 && got0.token ? got0.token : '';
    if (!token) {
      const err = new Error('这个页面没露出访问令牌：先刷新一次 Ads Manager（F5），或在页面里随便点开一个广告再回「上户」点右上角刷新。');
      err.code = 'NO_TOKEN';
      throw err;
    }
    /* 这枚令牌是「哪一代授权」取的。下面退避 sleep 可能一口气睡几秒到十几秒，
       这中间用户完全可能点一下「重新授权」换成新令牌（或者旧令牌被 190 判死）。
       醒来直接拿手里这枚接着发，就等于拿他刚换掉的那枚去建广告——
       而面板上写着「令牌有效」，他不会想到实际用的是旧的。
       所以每次真发之前比一次代数，变过就重取；重取不到就停，不硬发。 */
    let tokenGen = tokenGen0;
    /* 手上这枚令牌是从哪条路来的：长期令牌（oauth）还是页面里扒的。
       为什么不用「查 tokenCache.source」代替：tokenCache 是全局的，别处一清
       （用户换授权、190 判死）它就空了，那一刻再问就是「不是长期令牌」——
       而手上这枚明明还是长期令牌，于是下面复核读到空的时候会被当成
       「老路径的页面令牌，放行」，把这一枚已经作废的令牌发出去（codex 第五轮第 3 条）。
       来源跟着**本次取到的这一枚**走，换代时在下面两处一起更新。 */
    let tokenIsOauth = !!(got0 && got0.oauth);
    /* 守卫在重发前发现「存储里已经是另一枚」，并把它换成手上这一枚了。
       这一条**确定一次都没送到后台**（第一次明确没接收方、第二次被拦），
       换新令牌重发是安全的，也不会留下重复对象。 */
    let resendSwapped = false;
    /* 缓存里那一份到底还能不能用。
       不能只看 `.token` 在不在：普通读缓存的是**原始记录**，
       它可能已经过期、也可能是被 190 判死的那一枚。
       只看 .token 的话，两个回退方向都会把「不能用的东西」当可用发出去
       （codex 第十轮实测：较新的 B 已过期，POST 仍发 B）。 */
    const cachedUsable = function () {
      const c = oauthRecCache;
      if (!c || !c.token) return '';
      const t = String(c.token);
      if (Number(c.expiresAt || 0) <= Date.now()) return '';
      if (oauthDeadToken && t === oauthDeadToken) return '';
      return t;
    };

    /* 把复核结果落到本次请求的令牌上。三处都走这里：写前复核、守卫里的复核、
       以及以后任何「拿到了更新记录」的地方——散着写迟早漏一处。
       返回 true 表示「存储里有可用的长期令牌」。 */
    /* 把本次请求的令牌指向 t，并把三样跟着令牌走的东西一起对齐：
         tokenCache（forgetOauthToken 靠它认「死的是当前这一枚」）、
         lastOauthToken（判断 190 说的是不是长期令牌）、probeLog（面板诊断）。
       同值但来源不同也要补：页面里扒到的 P 恰好等于存储里那枚长期令牌时，
       来源不补上，它的 190 既不记死也不清缓存（codex 第六轮）。 */
    const adoptToken = function (t) {
      const v = String(t);
      if (v !== String(token)) {
        token = v;
        tokenGen = oauthGen;
        tokenIsOauth = true;
        lastOauthToken = v;
        tokenCache = { token: v, source: 'oauth', verified: true };
        probeLog = [{ source: 'oauth', fp: fp(v), ok: true, why: '' }];
      } else if (!tokenIsOauth) {
        tokenIsOauth = true;
        lastOauthToken = v;
        tokenCache = { token: v, source: 'oauth', verified: true };
      }
    };

    const applyReview = function (rv) {
      if (!rv || (rv.state !== 'ok' && rv.state !== 'empty')) return false;
      if (rv.state === 'empty') {
        /* 「读到空」也要占位。不占位的话，一份迟到的「读到 A」就能把
           「别人已经确认清空了」盖回去，于是继续拿 A 发（codex 第九轮）。 */
        commitOauthRecord(rv.seq, null, true);
        return false;
      }
      let use = rv;
      /* 先看读序：这份答案是不是已经被别人更新的观察取代了。
         被取代就用缓存里那一份（含「缓存是空」——那说明别人已经确认清空了，
         这时候还拿着它手里的 A 往外发就是把世界回滚，
         codex 第八轮复现：旧 POST 读到 A 挂起，新 POST 确认清除并报 TOKEN_EXPIRED，
         旧 POST 恢复后仍发 A）。 */
      if (rv.seq < oauthWroteSeq) {
        const c = cachedUsable();
        /* 没有可用的就老实说「用不了」。以前这里只看 .token 在不在，
           于是「过期了」和「被判死了」都算可用，照样发出去。 */
        if (!c) return false;
        use = { state: 'ok', token: c, rec: oauthRecCache };
      } else if (rv.rec) {
        /* 统一提交：seq 更大才写，写进去要推进 oauthWroteSeq。 */
        commitOauthRecord(rv.seq, rv.rec, true);
      }
      adoptToken(use.token);
      return true;
    };

    /* 把一份复核结果落成「现在到底该用哪一枚」，同时按读序解决两个方向的分歧：
         · 我读到空，但别人已经看到有令牌 → 以更新的那份为准，改用它的令牌；
         · 我读到有，但别人已经确认清空 → applyReview 会用缓存里那份（空）并返回 false。
       两个方向都必须处理，只处理一半就会在「确认空」和「迟到 ok」之间回滚
       （codex 第九轮：即使普通读先把空提交了，旧 ok 在 applyReview 返回 false 后
        写前仍继续发 A，守卫也仍因令牌相等放行，GET 外层也仍会 continue）。 */
    const settleReview = function (rv) {
      if (!rv || rv.state === 'unreadable') return rv || { state: 'unreadable' };
      if (rv.state === 'ok') {
        const swapped = applyReview(rv);
        /* applyReview 返回 false 有两种完全不同的原因，不能都当「成了」：
             ① 这份答案比别人的观察旧，而缓存里那份**还能用** → 用缓存里那枚；
             ② 这份答案比别人的观察旧，而缓存里那份不能用（已被确认清空 /
                过期 / 判死）→ 这时候手上这枚就是旧世界的遗物，必须报 empty。
           以前两种情况都直接 `state: 'ok'` 返回手上那枚，于是
           「新 empty → 迟到 ok」这条路上，写前照样发 A、共享层原样重发 A、
           GET 外层也再发 A（codex 第十轮实测三处都中，序列 A / A、A、A）。
           把 state 改成 empty，三处调用点各自已有的拦截逻辑就自动生效。 */
        if (swapped) {
          return { state: 'ok', token: String(token), swapped: true, stale: !!rv.stale };
        }
        const c = cachedUsable();
        if (c) {
          /* 缓存里那份能用：换过来（这里只是把本次请求的令牌指向它，
             记录本身已经提交过，不再重提交——同号重提交会刷新
             oauthRecCachedAt，等于给旧记录续命，codex 第十轮建议改第 2 条）。 */
          adoptToken(c);
          return { state: 'ok', token: String(token), swapped: true, stale: !!rv.stale };
        }
        return { state: 'empty', token: '', swapped: false, stale: !!rv.stale };
      }
      /* empty：先占位，再问「缓存里是不是有更新的观察说其实有」。 */
      commitOauthRecord(rv.seq, null, true);
      const c2 = cachedUsable();
      if (c2) {
        adoptToken(c2);
        return { state: 'ok', token: String(token), swapped: true, stale: !!rv.stale };
      }
      return { state: 'empty', token: '', swapped: false, stale: !!rv.stale };
    };
    const sp = splitPath(path);
    const method = method0;
    /* GET传输失败可以退避恢复；写入丢响应时保留未知结果，不重复提交。
       限流是例外：服务端明确没受理，读写都重试。 */
    let r = null;
    let throttled = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      assertNotBlocked();
      /* 退避醒来先看授权换没换过。
         代数变了说明期间发生过 dropOauth（用户重新授权/粘贴/清除）或者 190 判死，
         两种情况都会把 tokenCache 清掉，所以 getToken() 会去取当前那一枚。
         取不到就停——宁可报一句「刷新一次再续建」，也不能拿旧那枚把广告建出去。 */
      if (oauthGen !== tokenGen) {
        let fresh = '';
        let freshOauth = false;
        try {
          const g = await getTokenEx();
          fresh = (g && g.token) || '';
          freshOauth = !!(g && g.oauth);
        } catch (e) {
          /* getToken 现在可能抛 NO_TOKEN（长期令牌被清掉、页面又扒不到）。
             那句话在「第一次取令牌」的场景里是对的，在这里会把人引错方向：
             真正发生的事是「你等这几秒里授权换过了」，下一步就是刷新面板重取，
             而不是去刷新 Ads Manager。所以统一换成下面这句。 */
          fresh = '';
        }
        if (!fresh) {
          const err = new Error('在你等待的这段时间里授权换过了，新令牌还没取到：点面板顶部刷新一次再续建。'
            + '（这一条没发出去，不会留下半个对象。）');
          err.code = 'TOKEN_EXPIRED';
          err.path = path;
          throw err;
        }
        token = fresh;
        tokenGen = oauthGen;
        tokenIsOauth = freshOauth;
      }
      /* 写请求真正发出去之前，再问一次「现在授权是哪一枚」。

         上面那句 `oauthGen !== tokenGen` 只能看见「失效通知送到了」的那条路。
         通知没送到的时候（离屏在忙、3 秒超时到了、回包被丢）代数根本不变，
         缓存里还是旧那一枚，于是下一条 POST 照样带着它出去——
         而面板上写着「令牌有效 · 长期令牌」，用户不会想到实际用的是旧的。
         （codex 复现过：保存 B、dropOauth 未送达，状态仍报有令牌，POST 仍用 A。）

         所以这里不吃缓存，现读一次，并且对**所有**写请求都读：
         不能按「手上这枚是不是长期令牌」来决定要不要读——
         页签开始探活 P 的时候用户还没授权，探活那几秒里他授权了 B、
         而失效通知没送到，代数不变、P 通过探活，于是「不是长期令牌就不用读」
         正好把这一条放过去了，POST 带着 P 出去，而他以为用的是刚授权的 B
         （codex 第五轮第 3 条）。判据跟着「手上这枚」走是不够的，
         必须每次都看存储里现在是什么。

         读到什么，三档（reviewOauth 已经把「读到了空」和「根本没读到」分开）：
           ok         → 存储里有可用的长期令牌。跟手上这枚不同就换过去——
                        用户刚点完授权，他要的就是这个效果；手上这枚是谁反而无所谓，
                        页面扒来的那枚本来只是「没有长期令牌时的将就」。
           empty      → 存储里没有可用的（没授权 / 过期 / 被判死）。
                        手上这枚如果本来就是长期令牌，说明授权没了，停；
                        如果本来就不是（纯页面令牌的老用法），那是老路径，放行。
           unreadable → 这次没读到（后台超时、storage 抛错）。手上是长期令牌就停：
                        没有任何证据说它还能用，写出去才是不可逆的那一步；
                        宁可报一句「暂时读不到，刷新一次再续建」。
                        （把它当 empty 会怎样：一次网络抖就把整轮重建叫停，
                         而用户根本没换过授权。） */
      if (method !== 'GET') {
        /* 走 settleReview 而不是 applyReview：这里要的不只是「把这份答案落下来」，
           还要回答「落完之后到底该用哪一枚」。直接调 applyReview 会漏掉一个方向——
           rv 是 empty（这份读到空）但缓存里已有别人更新的「读到 B」时，
           applyReview 只占位、返回 false，调用方于是当「授权没了」抛 TOKEN_EXPIRED，
           可其实只是换了牌。settleReview 会把这个方向翻过来用 B。
           （codex 第十轮：三处里只有 GET 外层接了 settleReview。） */
        const inHandOauth = tokenIsOauth;
        const rv = settleReview(await reviewOauth(REVIEW_BUDGET_WRITE_MS));
        /* rv.state 是「落完之后该用什么」，所以 ok 就照发；不是 ok 时还得看来源：
           手上本来就是页面令牌（inHandOauth 为假）且复核没 stale，说明存储里
           确实没有长期令牌，这就是老用法，不拦。 */
        if (rv.state !== 'ok' && (inHandOauth || rv.stale)) {
          /* stale 也要停：它在说「读的过程中授权一直在变，我没读到确定的答案」。
             原来只挡 inHandOauth，于是页面令牌那条路上，复核期间连收两次 dropOauth
             时，存储已经是 C 了，POST 照样带着 P 出去（codex 第七轮复现）。 */
          const err = rv.state === 'empty'
            ? (function () {
              const e = new Error('授权已经换过（或清掉了），这一条没发出去：点面板顶部刷新一次再续建。');
              e.code = 'TOKEN_EXPIRED';
              /* 这次是「我们本地确认授权没了」，不是「Meta 说这枚令牌失效」。
                 api() 见到 TOKEN_EXPIRED 会清缓存重跑一轮——那对 190 是对的，
                 对这里有害：第二轮从缓存里又拿回那枚 A，第二次投递就成功了
                 （codex 第九轮复现：直接调 request() 只投一次并报 TOKEN_EXPIRED，
                  走 api() 却开第二轮、用 A 发成功）。 */
              e.noRetry = true;
              return e;
            })()
            : (function () {
              const e = new Error('暂时读不到授权记录（这次没读到，不是读到了空），这一条没发出去：'
                + '点面板顶部刷新一次再续建。授权本身没坏，重试一下就好。');
              e.code = 'TOKEN_UNREADABLE';
              return e;
            })();
          err.path = path;
          throw err;
        }
      }
      /* 这一枪钉在 payload 上的到底是哪一枚。守卫要拿它跟「现在该用哪一枚」比，
         不能拿闭包里的 token —— 那玩意儿在守卫执行前可能已经被别的
         并发请求（或 applyReview）改掉了，比出来永远是「同值」。
         （codex 第八轮：旧守卫挂起时读到 A，另一请求已确认 B 并 POST 成功，
          旧守卫恢复后因为 rv2.token === token 放行，序列 old:A → new:B → old:A。） */
      const payloadToken = token;
      try {
        r = await sendToBackground({
          __m: 'm06',
          type: 'graph',
          version: version,
          path: sp.path,
          method: method,
          qs: Object.assign({}, sp.qs, o.qs || {}),
          body: o.body || {},
          token: token,
          runId: o.runId,
          /* 后台还有一层账户级封锁（跨标签页共享，存在 chrome.storage.session）。
             对象 ID 的写请求路径里没有 act_，所以要显式带上是哪个户。 */
          act: actKey || '',
          /* 后台自己的 fetch 也要按这个超时掐；不传就等于写请求 20 秒就被 abort，
             客户端却还等 60 秒，最后拿到的永远是「结果未知」 */
          timeout: o.timeout,
        }, o.timeout, async function () {
          /* 共享层要不要原样重发这一条？
             换了授权说明 payload 上钉的这枚令牌已经作废——重发出去就是拿旧的建广告。
             返回 false 后共享层回 RESEND_BLOCKED：
               · 写请求 → 落 NOT_SENT（确定一次都没到后台）；
               · 读请求 → 下一轮重试，开头那句代数检查会重新取令牌。 */
          if (oauthGen !== tokenGen) return false;
          /* 代数相同还不够。失效通知没送到的时候代数根本不变（离屏在忙、
             3 秒超时到了、回包被丢），缓存里还是旧那一枚，第二次投递照样发 A——
             实测消息序列 A → A（codex 第六轮第 4 条）。
             所以这里也现读一次：存储里已经不是手上这一枚，就不许重发。
             页面令牌那条老路径没有「授权换过」这回事，直接放行。 */
          /* 这里**不能只会说 true/false**：读到存储里已经是 B 的时候，
             正确的动作不是「拦住不发」，而是「换 B 再发」——拦住会让这条请求
             以为授权没了，可它明明只是换了一枚（codex 第七轮复现：
             守卫读到 B 之后只拦不换，外层 GET 重试仍带着 A，序列 A → A）。 */
          const rv2 = settleReview(await reviewOauth(REVIEW_BUDGET_GUARD_MS));
          if (rv2.state === 'ok') {
            /* 先让 applyReview 按读序把「谁是当前记录」定下来，再拿结果跟
               这次投出去的 payload 比。直接比 rv2.token 有两个坑（codex 第八轮）：
               ① 这份复核可能是迟到的那一份——它读到 A，而别人已经用 B 发成功了，
                  比出来「同值」就放行，序列变回 A → B → A；
               ② 页面里扒到的 P 恰好等于存储里那枚长期令牌时，同值也放行，
                  于是 P 永远不被当成长期令牌，它的 190 既不记死也不清缓存。
               applyReview 会处理好这两种，并把 tokenIsOauth/lastOauthToken 补齐。 */
            const swapped = rv2.swapped;
            if (String(token) !== String(payloadToken)) {
              /* 换过牌了：已经投出去的那份 payload 不会因此改变，
                 所以要靠 resendSwapped 让外层重新投递一次（那一次会用新令牌）。 */
              if (swapped) resendSwapped = true;
              return false;
            }
            return true;
          }
          /* 复核没拿到可用的：
             · stale（读的过程中授权一直在变）—— 存储刚被动过，别赌，停；
             · unreadable —— 没有任何证据说手上这枚还能用，停；
             · empty —— 存储里确实没有长期令牌。手上这枚如果本来就是页面令牌，
               那是老用法，放行；如果本来是长期令牌，说明授权没了，停。
             （原来这里先 `if (!tokenIsOauth) return true;`，页面令牌那条路
               就绕过了后面的判断：复核期间连收两次 dropOauth、存储已是 C，
               POST 照样带着 P 出去 —— codex 第七轮第 2 条第二段。） */
          if (rv2.stale) return false;
          if (rv2.state === 'unreadable') return false;
          return !tokenIsOauth;
        });
      } catch (e) {
        r = { ok: false, code: 'NETWORK', error: (e && e.message) || '请求发不出去' };
      }
      /* 后台的 graph() 现在对非 2xx 也返回 ok:false（那是它自己的成败判断），
         但响应体还在 r.data 里。下面三条分类（配额 / 限流 / 令牌）读的是**响应体**，
         不是 ok —— 挂回 r.ok 上就会漏：4xx 回 80004 时 r.ok 是 false，
         配额既不重试也不停批、不登记闸门，直接落进通用失败分支（codex 第五轮的回归探针）。
         这里先把 body 里的 error 提到 detail，后面几条判定就都能读到。 */
      if (r && r.data && r.data.error && !r.detail) r.detail = r.data.error;
      /* 配额用完：不重试、不 sleep，立刻抛。
         顺序必须排在 rateLimited 前面——80004 已经从 RATE_CODES 里拿掉了，
         但万一以后有人手滑加回去，这条也得先命中。 */
      if (r && quotaExhausted(r.data)) {
        /* 认得出账户才记闸。裸对象 ID（'900001'）、'me/*'、BM 路径都算不出账户，
           记成 '' 会把同一内容脚本里所有**不带账户**的请求一起拦掉——
           那些请求可能是另一个户的，属于误拦。认不出就不记，
           让上层按 out.fatal 停这一轮（这才是配额该有的范围）。 */
        if (actKey) quotaBlocks.set(actKey, Date.now());
        throw quotaError(actKey, r.data.error, path);
      }
      if (r && rateLimited(r.data)) {
        throttled = r.data.error;
        if (attempt < 3) { await sleep(2000 * Math.pow(2, attempt)); continue; }
        break;
      }
      /* 共享层拦下了原样重发：第一次明确没人接收、第二次因为授权换过被守卫拦掉，
         所以这一条**确定一次都没送到后台**。不能落进下面的 RESULT_UNKNOWN——
         那句「请在 Ads Manager 按名称核对已创建对象」会让人白翻一遍，
         而这里根本没有对象被创建。 */
      if (r && r.code === 'RESEND_BLOCKED') {
        /* 守卫在重发前发现存储里换了牌并把它换过来了：这一条一次都没送到后台
           （第一次明确没接收方、第二次被拦），拿新令牌重发是安全的，
           而且不会留下重复对象——它压根没建过。读写都该重发。 */
        if (resendSwapped && attempt < 3) {
          resendSwapped = false;
          continue;
        }
        /* 读请求：这一条明确一次都没送到后台，重发是安全的。
           下一轮开头会重新取令牌/复核，正好接上「授权换过」这件事。
           不这么处理的话，主页预检会把它当成「主页读不到」——
           实测主页 GET 被拦后重建直接返回 PAGE_UNREADABLE、零 POST，
           界面还让人去换主页（codex 第六轮第 5 条）。 */
        if (method === 'GET' && attempt < 3) {
          /* 漏通知时代数不会变，光 continue 会拿着原来那枚再发一遍（codex 第七轮：
             序列 A → A）。现读一次，读到不同的就换过来。

             而且不能「读不到也照样 continue」——那等于绕开守卫刚做出的决定：
             守卫刚说「复核是 empty / 读不到」，外层却重新投一次，投的还是原来那枚
             （codex 第八轮复现：emptyGET 与 unreadableGET 的序列都是 A → A）。
             读请求虽可重试，但重试的前提是「手上有能用的令牌」，不是「再赌一次」。 */
          let rv3 = null;
          /* 这里是「守卫刚拦下、外层想重试」的路径：守卫那边已经等过一次预算了，
             再给一次长的，用户等的时间就翻倍。给和守卫同级的那档。 */
          try { rv3 = settleReview(await reviewOauth(REVIEW_BUDGET_GUARD_MS)); } catch (e) { rv3 = null; }
          if (rv3 && rv3.state === 'ok') {
            await sleep(300);
            continue;
          }
          if (rv3 && rv3.state === 'empty' && !tokenIsOauth) {
            /* 存储里确实没有长期令牌，而手上这枚本来就是页面扒来的：
               这就是老用法，跟授权换没换没关系，重试是安全的。 */
            await sleep(300);
            continue;
          }
          const err = (rv3 && rv3.state === 'empty')
            ? (function () {
              const e = new Error('授权已经换过（或清掉了），这一条没发出去：点面板顶部刷新一次再续建。');
              e.code = 'TOKEN_EXPIRED';
              /* 这次是「我们本地确认授权没了」，不是「Meta 说这枚令牌失效」。
                 api() 见到 TOKEN_EXPIRED 会清缓存重跑一轮——那对 190 是对的，
                 对这里有害：第二轮从缓存里又拿回那枚 A，第二次投递就成功了
                 （codex 第九轮复现：直接调 request() 只投一次并报 TOKEN_EXPIRED，
                  走 api() 却开第二轮、用 A 发成功）。 */
              e.noRetry = true;
              return e;
            })()
            : (function () {
              const e = new Error('暂时读不到授权记录（这次没读到，不是读到了空），这一条没发出去：'
                + '点面板顶部刷新一次再续建。授权本身没坏，重试一下就好。');
              e.code = 'TOKEN_UNREADABLE';
              return e;
            })();
          err.path = path;
          throw err;
        }
        const err = new Error('这一条没有发出去：投递途中授权换过了，共享层的原样重发被拦下。'
          + '（不是「结果未知」——它一次都没到后台，不会留下半个对象。）'
          + '点面板顶部刷新一次再续建。');
        err.code = 'NOT_SENT';
        err.path = path;
        throw err;
      }
      const retriable = !r || (!r.ok && (!r.code
        || ['NETWORK', 'BAD_RESPONSE', 'TIMEOUT', 'NO_BG', 'BAD_STATUS'].includes(r.code)
        || /^HTTP_5\d\d$/.test(String(r.code))));
      if (retriable && method !== 'GET') {
        const err = new Error('写入结果未知：' + sp.path + '。请在 Ads Manager 按名称核对已创建对象；本次不重发，存档保留待核对节点。');
        err.code = 'RESULT_UNKNOWN'; err.path = path; throw err;
      }
      if (!retriable) {
        /* 这一轮拿到正经响应了，前面那次限流不算数——
           否则「先被限流、退避后成功」也会被当成失败抛出去，服务端白建一次。 */
        throttled = null;
        break;
      }
      if (attempt < 3) await sleep(800 * (attempt + 1));
    }
    if (throttled) {
      const err = new Error('接口限流：' + (throttled.message || '请求太频繁') + '（code ' + throttled.code
        + '）。这一轮已退避重试 4 次仍被限——停下来等几分钟，把「同时建几个系列」调小再续建。');
      err.code = 'RATE_LIMIT';
      err.detail = throttled;
      err.path = path;
      throw err;
    }
    if (!r || !r.ok) {
      /* 190 = 令牌失效。原来这条只在 2xx 分支里判，graph() 改成 4xx 也 ok:false
         之后，Meta 用 400 回 190 的场合就再也不会清缓存、不会重取令牌了
         （codex 第五轮的回归探针：400/190 丢了 TOKEN_EXPIRED）。 */
      if (r && r.detail && Number(r.detail.code) === 190) {
        /* 传 token（这次请求真正用过的那一枚），不是 tokenCache.token ——
           请求发出后用户可能已经换了授权，tokenCache 里已经是新的那枚了。 */
        forgetOauthToken(token);
        const err = new Error('访问令牌失效（code 190）：已清掉缓存的令牌，重试会自动从页面里重新取一个。');
        err.code = 'TOKEN_EXPIRED';
        err.detail = r.detail;
        err.path = path;
        throw err;
      }
      const err = new Error((r && r.error) || '请求失败');
      const gd = (r && r.detail) || null;
      /* Graph 明确回了业务错误（响应体里有 error.code）时，一律归成 API_ERROR。
         后台对非 2xx 给的是 'HTTP_' + status，那是**传输层**的结论；
         营销接口最爱用 400 回业务错误（100 / 1443226 / 2013004 …），
         照 'HTTP_400' 往下传的话，建创意那层的降级链会在第一道关
         “e.code !== 'API_ERROR' 就 throw” 上直接放弃 ——
         专项判据（坏 IG / 主页配不上 / 缺封面 / 视频读不到 / 账户封锁）全部失效。
         （2026-11-28：b555_1 与 b555_2 两户 105 条广告因此 105 条全挂，
           请求分类里 creatives 次数正好等于广告数，说明一档都没多试。）
         没有 detail 的保持原 code：那是真的环境问题，不该被当成参数错。 */
      err.code = (gd && gd.code != null) ? 'API_ERROR' : ((r && r.code) || 'API_ERROR');
      /* 网络层失败一般没有 Graph 的 detail，但把它带上不亏：
         下游的 isGone / isUnfixable 都靠 detail.error_subcode 分类。 */
      err.detail = gd;
      err.path = path;
      throw err;
    }
    const js = r.data || {};
    if (js.error) {
      if (isVersionError(js)) {
        const err = new Error('接口版本 ' + version + ' 不可用');
        err.code = 'VERSION';
        throw err;
      }
      const e0 = js.error;
      /* 190 = 令牌失效。清掉缓存，下一次请求会重新从页面里抓令牌再探活。 */
      if (Number(e0.code) === 190) {
        /* 同上：用的是这次请求真正发出去的那一枚。 */
        forgetOauthToken(token);
        const err = new Error('访问令牌失效（code 190）：已清掉缓存的令牌，重试会自动从页面里重新取一个。');
        err.code = 'TOKEN_EXPIRED';
        err.detail = e0;
        err.path = path;
        throw err;
      }
      const bits = [e0.message || '接口报错'];
      if (e0.error_subcode) bits.push('subcode ' + e0.error_subcode);
      const fs2 = (e0.error_data && e0.error_data.blame_field_specs) || null;
      if (fs2 && fs2.length) {
        bits.push('字段 ' + fs2.map((x) => String(x).replace(/^.*\//, '')).join(', '));
      }
      if (e0.error_user_msg) bits.push(e0.error_user_msg);
      /* 撞上账户级封锁就钉住这条 run，后面并发的 worker 一律不再发请求。
         同时钉这个户的写请求：删广告、补公示那些调用不带 runId，
         只钉 runId 的话它们还会继续往上撞。 */
      if (Number(e0.code) === 368 || Number(e0.error_subcode) === 3252001) {
        if (o.runId) {
          if (blockedRuns.size > 50) blockedRuns.clear();
          blockedRuns.set(o.runId, Date.now());
        }
        if (actKey) {
          if (blockedActs.size > 50) blockedActs.clear();
          blockedActs.set(actKey, Date.now());
        }
      }
      const err = new Error(bits.join(' · '));
      err.code = 'API_ERROR';
      err.detail = e0;
      err.path = path;
      err.version = version;
      throw err;
    }
    return js;
  }

  /* 这一轮的接口耗时表：只统计，不改行为。

    为什么要有：提速这件事我已经猜错两次——先以为是页面令捭的来源，又以为大头在存档写盘。
    两次都没数据支撑。装上这个之后跑一次就知道时间到底花在「发多少条 HTTP」还是
    「每条 HTTP 多慢」，不用再猜。
    记三样：api() 调用次数、真正发出去的 HTTP 次数（版本重试会多发）、各路径累计耗时。 */
  let apiPerf = null;
  function perfStart() {
    apiPerf = { calls: 0, wires: 0, ms: 0, slow: [] };
  }
  function perfNote(path, ms, wires) {
    if (!apiPerf) return;
    apiPerf.calls++;
    apiPerf.wires += wires;
    apiPerf.ms += ms;
    /* 路径里那些长数字是对象 id，归并成 <id> 才能把同一类请求攒到一起看。 */
    const key = String(path || '')
      .replace(/\?[\s\S]*$/, '')
      .replace(/\d{6,}/g, '<id>');
    const hit = apiPerf.slow.find(function (x) { return x.path === key; });
    if (hit) { hit.n++; hit.ms += ms; if (ms > hit.max) hit.max = ms; }
    else apiPerf.slow.push({ path: key, n: 1, ms: ms, max: ms });
  }
  function perfReport() {
    if (!apiPerf) return null;
    const total = apiPerf.ms;
    const r = {
      calls: apiPerf.calls,
      wires: apiPerf.wires,
      ms: Math.round(total),
      avg: apiPerf.wires ? Math.round(total / apiPerf.wires) : 0,
      slow: apiPerf.slow.slice().sort(function (a, b) { return b.ms - a.ms; }).slice(0, 12).map(function (x) {
        return { path: x.path, n: x.n, ms: Math.round(x.ms), max: Math.round(x.max) };
      }),
    };
    apiPerf = null;
    return r;
  }

  async function api(path, opts) {
    /* 每条请求都带上所属账户：删除/改状态/写公示用的是对象 ID（900001 这种），
       路径里没有 act_，封锁那层认不出它属于哪个户，写请求就会从封锁里漏过去。
       调用方显式给了 act 就用它的。 */
    opts = Object.assign({}, opts);
    if (!opts.act) opts.act = currentAct();
    /* 计时：从进来到出去，中间可能有若干次版本重试，所以单独数「真正发了几条 HTTP」。 */
    const clock = (typeof performance !== 'undefined' && performance && performance.now)
      ? function () { return performance.now(); } : function () { return Date.now(); };
    const t0 = clock();
    let wires = 0;
    try {
      /* 令牌失效（190）在两种情况下发生：换了号、或者页面刷新后旧令牌作废。
         清缓存后重跑一轮版本探测，别让整轮续建因为一个 190 全红。 */
      for (let round = 0; round < 2; round++) {
        const order = apiVersion ? [apiVersion].concat(VERSIONS.filter((v) => v !== apiVersion)) : VERSIONS.slice();
        let last = null;
        for (const v of order) {
          try {
            wires++;
            const js = await request(v, path, opts);
            apiVersion = v;
            return js;
          } catch (e) {
            last = e;
            if (e.code === 'VERSION') continue;
            if (e.code === 'TOKEN_EXPIRED' && round === 0 && !e.noRetry) break;
            throw e;
          }
        }
        /* noRetry：本地已经确认授权没了，重跑一轮只会从缓存里把旧那枚捞回来再发一次。 */
        if (last && last.code === 'TOKEN_EXPIRED' && round === 0 && !last.noRetry) continue;
        throw last;
      }
    } finally {
      perfNote(path, clock() - t0, wires);
    }
  }

  /* paging.next 是绝对 URL，且带自己的版本号。这里统一削成
     「相对路径 + 查询串」，版本交给 request() 决定，
     否则会出现 /v21.0/v21.0/... 这种双版本路径。 */
  function relPath(u) {
    return String(u || '')
      .replace(/^https?:\/\/graph\.facebook\.com\//i, '')
      .replace(/^v\d+\.\d+\//i, '');
  }

  /* 分页拉全量；maxPages 兜底，免得接口抽风把页面拉死 */
  async function getAll(path, qs, maxPages, onPage) {
    const out = [];
    let next = relPath(path) + '?' + new URLSearchParams(qs).toString();
    let guard = maxPages || 20;
    let page = 0;
    while (next && guard-- > 0) {
      const js = await api(next);
      if (js && js.data) out.push.apply(out, js.data);
      page++;
      if (typeof onPage === 'function') {
        try { onPage({ page: page, count: out.length, hasNext: !!(js && js.paging && js.paging.next) }); } catch (e) { /* 进度回调不该影响主流程 */ }
      }
      const rawNext = js && js.paging && js.paging.next;
      next = rawNext ? relPath(rawNext) : '';
    }
    out.partial = !!next;
    return out;
  }

  /* ---------------- 被拒判定（与鲸投同一口径） ---------------- */
  const REJECT_CODES = [2490468, 2446289];
  const REJECT_RE = /审核.{0,6}被拒|帖子.{0,6}(不可用|已删除)|post.{0,20}(unavailable|deleted)|广告.{0,6}被拒/i;

  /* 拒绝证据：issues_info 里带政策/内容类的拒绝，或者 ad_review_feedback 里有原话。
     effective_status 是**继承**的——广告自己 ACTIVE、但广告组一暂停就变成 ADSET_PAUSED，
     照样被拒也照样是废广告。所以不能只看 effective_status。 */
  const POLICY_TYPE_RE = /POLICY|CONTENT|AD_STANDARDS|ADULT|UNACCEPTABLE/i;
  const POLICY_TEXT_RE = /拒|不批|未获|违规|违禁|disapprov|reject|not approved|violat|prohibited/i;

  function rejectionEvidence(ad) {
    const issues = ad.issues_info || [];
    for (let i = 0; i < issues.length; i++) {
      const it = issues[i] || {};
      const code = Number(it.error_code);
      if (REJECT_CODES.indexOf(code) >= 0) return 'issues ' + code;
      const line = String(it.error_type || '') + ' ' + String(it.error_summary || '') + ' ' + String(it.error_message || '');
      if (POLICY_TYPE_RE.test(line) || POLICY_TEXT_RE.test(line)) {
        return 'issues ' + String(it.error_summary || it.error_message || code || '政策审核').slice(0, 60);
      }
    }
    if (REJECT_RE.test(String(ad.ad_review_feedback || ''))) return 'review feedback';
    return '';
  }

  function isRejected(ad) {
    if (!ad) return false;
    if (ad.status === 'DELETED' || ad.status === 'ARCHIVED') return false;
    const eff = ad.effective_status || '';
    if (eff === 'DELETED' || eff === 'ARCHIVED') return false;
    /* 明确被拒：直接算 */
    if (eff === 'DISAPPROVED') return true;
    /* 其余状态（WITH_ISSUES / NOT_DELIVERING / PAUSED / ADSET_PAUSED / CAMPAIGN_PAUSED /
       PENDING_REVIEW / IN_PROCESS…）都可能挂着被拒广告：没在跑的废广告一样要清。
       但「准备中」「待审核」里也有正常广告，所以必须有拒绝证据才算。 */
    return !!rejectionEvidence(ad);
  }

  const AD_FIELDS = 'id,name,account_id,campaign_id,adset_id,status,effective_status,issues_info,ad_review_feedback,creative{object_type}';

  /* ---------------- 任务 ---------------- */
  /* 诊断：同一个令牌分别打三个端点，把 Graph 的原话抓回来。
     用户看不出「令牌错在哪」时，这一屏就能定位。 */
  function brief(r) {
    if (!r) return 'skip';
    if (!r.ok) return 'net:' + (r.code || '?');
    const e = r.data && r.data.error;
    if (!e) return 'ok';
    return 'err' + (e.code || '?') + ' ' + String(e.message || '').slice(0, 70);
  }

  /* 当前打开的是哪个户：Ads Manager 的地址栏里带 act=<数字> */
  function currentAct() {
    try {
      return String(new URLSearchParams(location.search).get('act') || '').replace(/^act_/, '');
    } catch (e) {
      return '';
    }
  }

  async function diag() {
    /* 长期令牌在的时候，页面资源跟「能不能发请求」已经没关系了。
       诊断页要诊断的是「现在真正会用的那个令牌通不通」，所以把它排在最前；
       后面再把页面里扒到的一起列出来，方便对比是哪一档坏了。 */
    const list = [];
    const viaOauth = await oauthToken();
    if (viaOauth) list.push({ token: viaOauth, source: 'oauth' });
    (await candidateTokens()).forEach(function (c) { list.push(c); });
    const act = currentAct();
    const rows = [];
    for (const cand of list.slice(0, 4)) {
      const base = { __m: 'm06', type: 'graph', version: 'v21.0', method: 'GET', body: {}, token: cand.token };
      const me = await sendToBackground(Object.assign({}, base, { path: 'me', qs: { fields: 'id' } }));
      const acc = await sendToBackground(Object.assign({}, base, { path: 'me/adaccounts', qs: { fields: 'id', limit: '1' } }));
      const actRes = act ? await sendToBackground(Object.assign({}, base, { path: 'act_' + act, qs: { fields: 'id,name' } })) : null;
      rows.push({ source: cand.source, fp: fp(cand.token), me: brief(me), acc: brief(acc), act: brief(actRes) });
    }
    return { act: act, candidates: list.length, rows: rows };
  }

  async function ping() {
    const token = await getToken();
    if (!token) {
      return {
        ok: false,
        needToken: true,
        error: '这个标签页没读到访问令牌：先刷新一次 Ads Manager（F5），再回「上户」点右上角刷新。',
      };
    }
    const info = tokenInfo();
    try {
      const me = await api('me', { qs: { fields: 'id,name' } });
      /* me.id 没有的时候不能当成功报上去。`api()` 在「2xx 配空正文」时返回 `{}`
         （`const js = r.data || {};`），`ping()` 原来只判 `ok`，
         于是返回 `me: {id: undefined, name: ''}`，面板那边 `me.me` 为真、
         `(me.me.name || me.me.id)` 就渲染成字面的 `已登录 undefined`。
         这比「读不到账户名」更糟：用户以为登录坏了，其实令牌是好的。 */
      if (!me || !me.id) {
        return { ok: true, me: null, warning: '接口回了空正文，读不到账户信息（令牌本身可用）', source: info.source, act: currentAct() };
      }
      return { ok: true, me: { id: me.id, name: me.name || '' }, source: info.source, act: currentAct() };
    } catch (e) {
      /* 令牌拿到了但 me 读不了（令牌是广告专用、或没有 public_profile 权限）——
         这不算失败，账户列表照样能拉，把原因带回去让界面说清楚 */
      return { ok: true, me: null, warning: e.message, source: info.source, act: currentAct() };
    }
  }

  async function accounts() {
    const rows = await getAll('me/adaccounts', {
      fields: 'id,name,account_status,currency,disable_reason,amount_spent',
      limit: '200',
    }, 20);
    /* alive 的语义是「这个户本身开着」，不是「能建新东西」——
       被限制投放（account_status:1 + disable_reason:2）的户照样算 alive：
       它仍然要扫、要删被拒广告，从扫描范围里摘掉反而少清理。
       「能不能建」要看 canCreateAds（那两个字段都判）。两处口径不同是有意的。 */
    return rows.map(function (a) {
      const id = String(a.id || '').replace(/^act_/, '');
      return {
        id: id,
        actId: 'act_' + id,
        name: a.name || ('act_' + id),
        status: Number(a.account_status),
        alive: Number(a.account_status) === 1,
        currency: a.currency || '',
        spent: a.amount_spent || '',
        disableReason: a.disable_reason == null ? '' : String(a.disable_reason),
      };
    });
  }

  /* 扫描并发：Graph 的调用额度（80004 · buc:call_count）是**按广告账户**分的，
     quotaBlocks 也按 act 记，所以跨户并发互不挤额度；户内仍然串行翻页。
     取 4 是折中——429 个户串行要十几分钟，4 路压到几分钟；
     再往上会撞应用级的频率限制（code 2/4/17/32/613），退避反而更慢。 */
  async function scanRejected(actIds, onProgress) {
    const list = Array.isArray(actIds) ? actIds : [];
    const total = list.length;
    const CONCURRENCY = 4;
    /* 每户的成果先放进自己的格子，最后按 list 顺序合并。
       并发下如果直接往共享数组里 push，同一个账户范围扫两遍，
       回来的清单顺序会不一样——用户点「全选」删的时候对不上号。 */
    const buckets = new Array(total);
    const errsBySlot = new Array(total);
    const partialBySlot = new Array(total);
    let started = 0;
    let finished = 0;
    let found = 0;

    function emit(actId, doneNo, extra) {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress(Object.assign({
          phase: 'scan',
          done: doneNo,
          finished: finished,
          total: total,
          actId: actId,
          items: found,
        }, extra || {}));
      } catch (e) { /* 进度回调不该影响主流程 */ }
    }

    async function scanOne(actId, slot) {
      const got = [];
      try {
        const rows = await getAll(actId + '/ads', {
          fields: AD_FIELDS,
          /* 不按 effective_status 过滤：它会被父级继承（广告组一暂停就成 ADSET_PAUSED），
             筛了就会漏掉「没在跑但已审核被拒」的广告——那种一样是废广告。
             Graph 默认就不返回 DELETED/ARCHIVED，拒绝判定交给客户端 isRejected。 */
          limit: '100',
        }, 30, function (pg) {
          /* 户内翻页也报一次。只看「第几个户」的话，一个户翻三十页的那几分钟里
             进度条是死的，用户以为卡住了，其实正在跑。 */
          emit(actId, slot + 1, { page: pg.page, pageCount: pg.count });
        });
        if (rows.partial) {
          partialBySlot[slot] = actId;
          errsBySlot[slot] = { actId: actId, message: '已达30页扫描上限，当前结果不完整，请缩小账户范围后核对剩余广告。' };
        }
        const seen = Object.create(null);
        rows.forEach(function (ad) {
          /* 没有 id 的行后面拿去删就是一条 undefined 请求，直接跳过 */
          if (!ad || !ad.id || seen[ad.id] || !isRejected(ad)) return;
          seen[ad.id] = 1;
          const issues = (ad.issues_info || []).map(function (i) {
            return i.error_message || i.error_summary;
          }).filter(Boolean);
          /* 列表里现在会混进「没在跑」的被拒广告，它们的 effective_status 不是 DISAPPROVED，
             issues 也可能只有错误码——用判定时那条证据兜底，别写成「无明细」。 */
          const ev = rejectionEvidence(ad);
          got.push({
            id: ad.id,
            name: ad.name || ad.id,
            actId: /^act_/.test(String(ad.account_id || '')) ? ad.account_id : 'act_' + String(ad.account_id || '').replace(/^act_/, ''),
            campaignId: ad.campaign_id || '',
            adsetId: ad.adset_id || '',
            status: ad.status || '',
            effectiveStatus: ad.effective_status || '',
            objType: (ad.creative && ad.creative.object_type) || '',
            reason: issues.length ? issues.join('；') : (ev || '审核拒绝（无明细）'),
          });
        });
      } catch (e) {
        errsBySlot[slot] = { actId: actId, message: e.message };
      }
      /* 下面三行必须在同步段里做：`found += await ...` 会在等待期间读到旧值，
         两个 worker 同时回来就丢一条。 */
      buckets[slot] = got;
      found += got.length;
      finished++;
    }

    let cursor = 0;
    async function worker() {
      for (;;) {
        const slot = cursor++;
        if (slot >= total) return;
        started = slot + 1;
        emit(list[slot], started);
        await scanOne(list[slot], slot);
        /* 这个户扫完了：再报一次，界面上的「已扫完几户」才走得动。
           只报起手那一次的话，最后几户扫完就再也没有消息，条子停在半路。 */
        emit(list[slot], slot + 1);
      }
    }
    const runners = [];
    const n = Math.min(CONCURRENCY, total);
    for (let i = 0; i < n; i++) runners.push(worker());
    await Promise.all(runners);

    const items = [];
    const errors = [];
    const partialAccounts = [];
    for (let i = 0; i < total; i++) {
      const got = buckets[i];
      if (got) for (let j = 0; j < got.length; j++) items.push(got[j]);
      if (errsBySlot[i]) errors.push(errsBySlot[i]);
      if (partialBySlot[i]) partialAccounts.push(partialBySlot[i]);
    }
    return { items: items, errors: errors, partial: partialAccounts.length > 0, partialAccounts };
  }

  /* 「删不掉」的广告大多是这两类：状态已经是 DELETED/ARCHIVED，或者上一批删除还在排队。
     接口层重试能吃掉排队那种；已经 DELETED 的直接当成功。 */
  function isGone(err) {
    const d = err.detail || {};
    const msg = String(err.message || '') + ' ' + String(d.error_user_msg || '');
    /* 2446289 = 帖子/创意不可用：广告还在，只是删不掉（FB 判它创意无效）。
       这类绝不能被当成「本来就不在」。 */
    if (Number(d.error_subcode) === 2446289) return false;
    if (/invalid parameter/i.test(String(err.message || ''))) return false;
    if (/帖子不可用|创意未完成|没有查看权限/.test(msg)) return false;
    /* 权限类错误里常带「not found / 不存在」：那是「看不见」不是「已经删了」。
       10=无权限应用，200=无权限，294=需要登录，803=对象不存在或无权访问 */
    if ([10, 200, 294, 803].indexOf(Number(d.code)) >= 0) return false;
    return /does not exist|unknown object|not found|unsupported (?:get|delete) request|已删除|不存在/i.test(msg);
  }

  /* 接口层面删不掉的：帖子已失效 / 创意不完整，需要人去 Ads Manager 处理 */
  function isUnfixable(err) {
    const d = err.detail || {};
    if (Number(d.error_subcode) === 2446289) return true;
    return /帖子不可用|创意未完成/.test(String(d.error_user_msg || '') + ' ' + String(err.message || ''));
  }
  function isTransient(err) {
    const d = err.detail || {};
    return [1, 2, 4, 17, 32, 613, 341].indexOf(Number(d.code)) >= 0
      || /rate|limit|temporar|try again|请稍后再试/i.test(String(err.message || ''));
  }

  /* 删广告：并发发（默认 10 条同时走），不再一条一条排队。
     Graph 的单条 DELETE 没有批量接口，能压缩的只有「等待」这部分；
     实测单条往返约 0.28s，10 并发能把 800 条压到半分钟级；再高容易撞速率限制。 */
  const DELETE_CONCURRENCY = 10;
  /* 停止标记：按 runId 记，worker 抢任务前 check 一次 */
  const STOP = Object.create(null);

  /* 创意帖子已失效（subcode 2446289）的广告，Graph 直接 DELETE 一定被挡。
     突破口：新建一个占位创意，把广告的 creative 换成它并同时 status=PAUSED，
     校验就能过，再 DELETE 就删掉了（同 鲸投 deletion.ts 的做法）。
     占位创意按账户复用，整批只造一次，批末清掉，不留垃圾。 */
  const placeholderByAct = new Map();
  /* 借来的创意：只用来过 Meta 的失效校验，收尾时不能删（那是这个户里别人正在用的） */
  const borrowedCreatives = new Set();

  async function ensurePlaceholder(act) {
    const key = /^act_/.test(act) ? act : 'act_' + act;
    if (placeholderByAct.has(key)) return placeholderByAct.get(key);
    const pending = (async function () {
      try {
        const pages = await api('me/accounts', { qs: { fields: 'id,tasks', limit: '100' } });
        const list = (pages && pages.data) || [];
        const page = list.filter(function (p) {
          return (p.tasks || []).some(function (t) { return /ADVERTISE/.test(t); });
        })[0];
        if (!page) throw new Error('当前授权没有可投放的主页');
        const cr = await api(key + '/adcreatives', {
          method: 'POST',
          body: {
            name: 'FBW_CLEANUP_' + Date.now(),
            object_story_spec: JSON.stringify({
              page_id: page.id,
              link_data: {
                link: 'https://example.com/',
                message: 'placeholder',
                name: 'placeholder',
                call_to_action: { type: 'LEARN_MORE' },
              },
            }),
          },
        });
        if (!cr || !cr.id) throw new Error('占位创意创建失败');
        return String(cr.id);
      } catch (e) {
        /* 造不出占位创意（账户没绑可投放的主页、或建创意被拒）：退一步借这个户里现成的一个创意。
           换创意只是为了让 Meta 的失效校验过关，删完广告不影响被借的那个创意本身。 */
        const pool = await getAll(key + '/adcreatives', { fields: 'id,name', limit: '25' }, 1)
          .catch(function () { return []; });
        const pick = (pool || []).filter(function (c) {
          return c && c.id && !/^FBW_CLEANUP_/.test(String(c.name || ''));
        })[0];
        if (!pick) throw new Error((e && e.message ? e.message + '；' : '') + '这个户里也没有现成创意可借，这条得去 Ads Manager 手删');
        /* 借来的创意不是我们造的，收尾时绝不能删——那是这个户里别人正在用的创意 */
        borrowedCreatives.add(String(pick.id));
        return String(pick.id);
      }
    })();
    placeholderByAct.set(key, pending);
    try { return await pending; } catch (e) { placeholderByAct.delete(key); throw e; }
  }

  async function repairAndDelete(id) {
    const ad = await api(id, { qs: { fields: 'account_id' } });
    const act = String((ad && ad.account_id) || '').replace(/^act_/, '') || currentAct();
    const cr = await ensurePlaceholder(act);
    const swap = function () {
      return api(id, {
        method: 'POST',
        body: { creative: JSON.stringify({ creative_id: cr }), status: 'PAUSED' },
      });
    };
    try {
      await swap();
    } catch (e) {
      /* 「请提供已验证的广告主」：广告组缺 regional_regulation_identities，
         换创意这步会被挡。从同户别的广告组里借一组一致的身份补上再重试。 */
      if (!/广告主|advertiser/i.test(String(e.message || '') + String((e.detail || {}).error_user_msg || ''))) throw e;
      await repairAdvertiser(id, act);
      await swap();
    }
    /* 换完创意后 Meta 偶尔还会回一次 2446289（内部状态没刷过来），
       停 400ms 再试，最多 3 次；实测第二次就过。 */
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
      try {
        await api(id, { method: 'DELETE' });
        return;
      } catch (e3) {
        lastErr = e3;
        const sub = Number((e3.detail || {}).error_subcode);
        if (sub !== 2446289) throw e3;
        await new Promise(function (r) { setTimeout(r, 400 * (i + 1)); });
      }
    }
    /* 换创意 + 等 3 轮还被 2446289 挡：先归档再删。
       有些账户的这条广告只有落到 ARCHIVED 之后才允许 DELETE，实测能救回一部分。 */
    try {
      await api(id, { method: 'POST', body: { status: 'ARCHIVED' } });
      await new Promise(function (r) { setTimeout(r, 300); });
      await api(id, { method: 'DELETE' });
      return;
    } catch (e4) {
      /* 最后一条路：直接 POST status=DELETED。
         少数账户不接受 DELETE，但接受把状态改成 DELETED，效果一样（不再投放、不再计入）。 */
      try {
        await api(id, { method: 'POST', body: { status: 'DELETED' } });
        return;
      } catch (e5) {
        throw lastErr || e4 || e5;
      }
    }
  }

  /* 只在「换创意被『请提供已验证的广告主』挡住」时走到这里，也就是这条广告要靠改
     它所属广告组的公示才删得掉。原来是从同户所有广告组里挑出现次数最多的那组写回去——
     那等于替整个广告组换身份，连累同组里本来正常的兄弟广告，而且「同户最常见」
     证明不了它对这个组适用。现在只用两个有依据的来源：
       ① 这个广告组自己已经配的值（读得到就沿用，只补上另一半空着的）
       ② 账户级默认公示 act_x.default_dsa_beneficiary / default_dsa_payor（数字 ID 才算）
     两个都拿不到就如实失败，让用户去 Ads Manager 手删 —— 不猜、不借别人的身份。 */
  async function repairAdvertiser(adId, act) {
    const ad = await api(adId, { qs: { fields: 'adset_id' } });
    const adset = ad && ad.adset_id;
    if (!adset) throw new Error('定位不到失效广告所属广告组');
    const key = /^act_/.test(act) ? act : 'act_' + act;
    const isId = function (v) { return /^\d+$/.test(String(v || '').trim()); };
    const body = {};
    const take = function (b, p) {
      const bb = String(b || '').trim();
      const pp = String(p || '').trim();
      if (isId(bb)) body.universal_beneficiary = bb;
      if (isId(pp)) body.universal_payer = pp;
      return !!(body.universal_beneficiary || body.universal_payer);
    };

    let own = null;
    try {
      const cur = await api(adset, { qs: { fields: 'regional_regulation_identities' } });
      const v = (cur && cur.regional_regulation_identities) || {};
      own = { b: v.universal_beneficiary, p: v.universal_payer };
    } catch (e) { own = null; }

    let acct = null;
    try {
      const a = await api(key, { qs: { fields: 'default_dsa_beneficiary,default_dsa_payor' } });
      acct = { b: a && a.default_dsa_beneficiary, p: a && a.default_dsa_payor };
    } catch (e) { acct = null; }

    let used = '';
    if (own && take(own.b, own.p)) used = '该广告组原有配置';
    else if (acct && take(acct.b, acct.p)) used = '账户默认公示';
    if (!used) {
      throw new Error('这条广告要改广告组公示才删得掉，但这个组和账户里都读不到可用的公示实体 ID。'
        + '去 Ads Manager 手动删这条，或者先给这个户设一个默认公示再回来重试。');
    }
    await api(adset, { method: 'POST', body: { regional_regulation_identities: JSON.stringify(body) } });
  }

  /* 批末把占位创意删掉；删不掉也无所谓，名字带 FBW_CLEANUP_ 前缀便于人工识别 */
  async function dropPlaceholder() {
    const pending = Array.from(placeholderByAct.values());
    placeholderByAct.clear();
    const ids = await Promise.allSettled(pending);
    for (const item of ids) {
      if (item.status !== 'fulfilled') continue;
      /* 借来的创意是这个户里别人的资产，只能用来过校验，不能删 */
      if (borrowedCreatives.has(String(item.value))) continue;
      try { await api(item.value, { method: 'DELETE' }); } catch (e) {}
    }
  }

  async function deleteAds(ids, onProgress, concurrency, runId) {
    const list = Array.isArray(ids) ? ids.slice() : [];
    const total = list.length;
    if (!total) return [];
    const results = new Array(total);
    const limit = Math.max(1, Math.min(Number(concurrency) || DELETE_CONCURRENCY, 14));
    let cursor = 0;
    let done = 0;
    let okCount = 0;
    let failCount = 0;
    let running = 0;
    const startedAt = Date.now();
    let lastAt = 0;

    /* 进度：每完成一条就报，最快 120ms 一次，最后一条必报 */
    function report(force) {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastAt < 120) return;
      lastAt = now;
      const ms = now - startedAt;
      try {
        onProgress({
          phase: 'delete', done: done, total: total, ok: okCount, fail: failCount,
          running: running, ms: ms, at: now, limit: limit,
        });
      } catch (e) {}
    }

    async function removeOne(id) {
      let state = 'fail';
      let message = '';
      let repaired = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await api(id, { method: 'DELETE' });
          state = 'ok';
          message = '已删除';
          break;
        } catch (e) {
          if (isGone(e)) { state = 'ok'; message = '本来就不在了（视为已删）'; break; }
          if (isUnfixable(e)) {
            /* 先试救：占位创意替换 + 暂停 → 再删 */
            try {
              await repairAndDelete(id);
              state = 'ok';
              repaired = true;
              message = '创意已失效，替换占位创意后删除';
            } catch (e2) {
              const d = e2.detail || (e.detail || {});
              state = 'fail';
              message = '帖子/创意已失效，替换创意后仍删不掉：' + (d.error_user_msg || e2.message || '');
            }
            break;
          }
          message = e.message;
          if (!isTransient(e)) break;
          await new Promise(function (r) { setTimeout(r, 400 * (attempt + 1)); });
        }
      }
      /* 重试都用完了还失败：DELETE 的报错经常是「Invalid parameter」这种看不出所以然的，
         但广告其实已经不在了（上一批删过、别处归档过）。回读一次状态，别把已删的记成失败。 */
      if (state === 'fail') {
        try {
          const cur = await api(id, { qs: { fields: 'status,effective_status' } });
          const st = String((cur && cur.status) || '') + ' ' + String((cur && cur.effective_status) || '');
          if (/DELETED/.test(st)) {
            state = 'ok';
            message = '回读确认：已经是删除状态';
          } else if (/ARCHIVED/.test(st) && !/删/.test(message)) {
            message = message + '（现为归档状态，已停止投放但没真删掉）';
          }
        } catch (e5) {
          /* 读不到就按原错误记，别把失败吞成成功 */
        }
      }
      return { id: id, state: state, message: message, repaired: repaired };
    }

    async function worker() {
      while (cursor < total) {
        if (runId && STOP[runId]) break;
        const i = cursor++;
        running++;
        let r;
        try {
          r = await removeOne(list[i]);
        } finally {
          running--;
        }
        results[i] = r;
        done++;
        if (r.state === 'ok') okCount++; else failCount++;
        /* 顺带把这一条的结果捎回去，界面能直接给对应行打标 */
        if (onProgress) {
          try {
            onProgress({
              phase: 'item', id: r.id, state: r.state, message: r.message,
              done: done, total: total, ok: okCount, fail: failCount,
              running: running, ms: Date.now() - startedAt,
            });
          } catch (e) {}
        }
        report(false);
      }
    }

    report(true);
    await Promise.all(Array.from({ length: Math.min(limit, total) }, worker));
    report(true);
    await dropPlaceholder();
    return results;
  }

  /* 批量改状态；调用方必须自己决定哪些 id 该被开启，这个函数不做语义判断。 */
  async function activate(ids, runId) {
    const list = Array.isArray(ids) ? ids : [];
    const out = [];
    for (const id of list) {
      try {
        await api(id, { method: 'POST', body: { status: 'ACTIVE' }, runId });
        out.push({ id: id, ok: true });
      } catch (e) {
        out.push({ id: id, ok: false, message: e.message });
      }
    }
    return out;
  }

  /* ============ 重建：把表从零建成真投放 ============
     系列 → 广告组 → 创意（多语言 asset_feed_spec）→ 广告。
     每建一个节点就把 ID 带回去，失败只记这一条，不连坐后面的。

     为什么没有「复制到别的户」这条路：2026-11-27 实测，
     POST /act_X/adcopies 在 v15~v22 全是 2500「Unknown path components」，
     真端点是 POST /{ad_id}/copies，但它只在同一个户里复制——target_ad_account_id、
     ad_account_id、account_id、target_account_id、destination_ad_account_id
     五个参数名全被静默忽略，复制出来的广告 account_id 还是源户。
     跨户没有公开 API，只能自己搭。 */

  function j(v) {
    return JSON.stringify(v);
  }

  /* 表里的三层状态怎么落到请求上。抽成一个函数是为了能单独测：
     以前这一层散在三处（系列写死 PAUSED、组和广告一起看 #rbLive），
     改一处忘一处就会出现「系列按表、广告组不按表」这种半复原。
     规则（2026-11-27 用户要求「最大程度复原原表」时定的）：
       1) 表里写明了 → 照表；
       2) 表里没写 → 用面板给的缺省（liveChildren / active）；
       3) 都没写 → 老行为：系列暂停、组和广告开。 */
  function statusOf(tableVal, panelVal, fallback) {
    if (tableVal === 'ACTIVE' || tableVal === 'PAUSED') return tableVal;
    if (panelVal) return panelVal;
    return fallback;
  }

  function errText(e) {
    const d = (e && e.detail) || {};
    const bits = [String(d.error_user_msg || d.error_user_title || (e && e.message) || e || '未知错误')];
    if (d.message && bits[0].indexOf(d.message) < 0) bits.push(d.message);
    if (d.code != null) bits.push('code ' + d.code);
    if (d.error_subcode != null) bits.push('subcode ' + d.error_subcode);
    if (d.fbtrace_id) bits.push('trace ' + d.fbtrace_id);
    return bits.join(' · ');
  }

  /* 单语言创意：视频广告用 video_data，图片广告用 link_data + image_hash。
     FB 对空字符串比缺字段更不宽容，所以空值一律不传。
     图片广告没有 video_id，只靠 image_hash 挂素材；漏了它建出来就是没图的空创意。 */
  /* 视频封面的两个取值口子。放在创意构造函数外面，是因为
     creativeAttempts 的每一档都会重新走 singleCreative / multiCreative，
     那里同样得拿到解析好的封面——挂在广告对象上就自然跟着走了。 */
  /* 2.7.29：封面按「视频号 + 表里那个地址」分格，所以取的时候也要带地址。
     传了地址就只认那一格——表里写着两张不同的图，不能拿第一张糊上去；
     没传地址（表里这一列空着）才回落到该视频的默认格。
     地址写了但那一格没解析出来时，**不回落**：回落到别的地址等于偷偷换图，
     宁可让这条广告报「这个地址拿不到封面」，用户才知道要去修表。 */
  function thumbHashFor(ad, videoId, url) {
    if (!ad || !ad.thumbHashes || !videoId) return '';
    const id = String(videoId);
    const u = String(url == null ? '' : url).trim();
    if (u) {
      const hit = ad.thumbHashes[id + '|' + u];
      return hit ? String(hit) : '';
    }
    const def = ad.thumbHashes[id];
    return def ? String(def) : '';
  }
  function thumbErrorFor(ad, videoId, url) {
    if (!ad || !ad.thumbErrors || !videoId) return '';
    const id = String(videoId);
    const u = String(url == null ? '' : url).trim();
    if (u) {
      /* 跟 thumbHashFor 同一个规矩：说了是哪一张，就只报这一张的错。
         以前这里会往下掉到默认格，于是「b 那张下载挂了」会被报成 a 那张的错，
         或者反过来——只报错不出人命，但排查时会被指到另一张图上。
         （2026-11-27 补测试时发现，[7e] 里那条「另一张没有错」本来是靠数据凑巧过的） */
      const hit = ad.thumbErrors[id + '|' + u];
      return hit ? String(hit) : '';
    }
    const def = ad.thumbErrors[id];
    return def ? String(def) : '';
  }

  function singleCreative(ad, pageId, one, igId) {
    const l = one || {};
    const videoId = ad.videoId || l.videoId || '';
    const link = ad.link || l.link || '';
    const imageHash = ad.imageHash || l.imageHash || '';
    const cta = { type: ad.cta || 'LEARN_MORE', value: { link: link } };
    const data = videoId
      ? { video_id: videoId, message: l.body || '', call_to_action: cta }
      : { message: l.body || '', link: link, call_to_action: cta };
    if (videoId) {
      /* 视频创意的封面是**硬要求**：object_story_spec.video_data 必须带
         image_hash 或 image_url，两个都没有就是 code 100 · subcode 1443226
         「请在 object_story_spec 的 video_data 栏位中指定 image_hash 或 image_url」。
         跨户重建时表里那条 Video Thumbnail URL 通常是空的（源户导出器本来就不带这一列），
         所以封面得先解析成**目标户自己的** image_hash（prepareVideoThumbnails 干的活）。
         顺序固定：目标户 hash → 表里明确可抓的 URL；两样都没有就在本地报错，
         不把缺封面的请求发出去——发出去只会换回一句看不出问题的 Invalid parameter。 */
      const thumbnail = l.thumbnailUrl || (videoId === ad.videoId ? ad.thumbnailUrl : '');
      /* 传的是「这一行真正会用的那个地址」：表里写了就要那张图，
         不是这个视频随便一张（2.7.29 起封面按视频 + 地址分格）。 */
      const hash = thumbHashFor(ad, videoId, thumbnail);
      if (hash) data.image_hash = hash;
      else if (thumbnail) data.image_url = thumbnail;
      else {
        const why = thumbErrorFor(ad, videoId);
        throw new Error('视频 ' + videoId + ' 拿不到封面（video_data 必须带 image_hash 或 image_url）。'
          + (why ? '自动解析失败的原因：' + why + '。' : '')
          + '封面先看表里这两列：Video Thumbnail URL（能下载的图片地址）、'
          + 'Image Hash（形如 1234567890:md5 或裸 md5，工作台会用它去源户把原图捞回来）。'
          + '两列都空就去 Ads Manager 手动建一条同视频的广告，'
          + '把它自动生成的那张封面地址抄回 Video Thumbnail URL。'
          + '视频读取与封面是两条通路；当前授权读不到视频时会先尝试后台同源恢复，实际创建和审核结果另行回读。');
      }
      if (l.title) data.title = l.title;
      /* 视频创意里「显示链接」和「描述」是**两个字段，不能挤在一起**。
         2026-12-02 更正（用户当场看到的症状：广告描述栏里出现一串网址）：
           · 显示链接 → call_to_action.value.link_caption
             依据是原生界面的选择器（AdsUEditorAdgroupDisplayURLFieldSelector）：
             var a = AdsAdgroupRecordAccessors.creative.call_to_action.value.link_caption.get(e);
             2026-11-29 真机验过：写这个字段，Ads Manager 编辑页的「显示链接」框才有字。
           · 描述 → video_data.link_description
             Meta 官方原文（Ad Creative Video Data）："Link description of the video.
             Overwrites the description in the video post on Facebook.
             You need to specify a call to action to use this field."
             —— 它是**视频帖子正文下方那行描述**，不是显示链接。
         之前这里把「显示链接」写进了 link_description（`data.link_description = shown`），
         理由是 2026-11-27 观察到手建的广告 60/60 都把这个字段填成了网址。
         那次观察只说明 Meta 自家 UI 的写入习惯，不代表字段语义；按语义它就是描述。
         于是每一条视频广告的描述栏都被塞了一个网址。
         现在两列各归各的：
           · Display Link      → link_caption
           · Link Description  → link_description，且必须真的像描述才发
             （跟显示链接同值的不发、看起来是网址的不发、太长的也不发——
              它是描述不是正文，几百字的长文发上去只会被 Meta 截断或拒） */
      const dl = String(l.displayLink || '').trim();
      const desc = String(l.description || '').trim();
      if (dl) {
        data.call_to_action = Object.assign({}, cta, {
          value: Object.assign({}, cta.value, { link_caption: dl }),
        });
      }
      /* 网址长相：没有空格，且带点或带斜杠。跟显示链接一模一样的一律不发。 */
      const looksLikeLink = !!desc && (
        (desc.indexOf(' ') < 0 && (desc.indexOf('.') > 0 || desc.indexOf('/') > 0))
        || desc === dl
      );
      const DESC_MAX = 200;
      if (desc && !looksLikeLink && desc.length <= DESC_MAX) data.link_description = desc;
    } else {
      if (!imageHash) {
        throw new Error('这条广告既没有视频 ID 也没有图片 hash（Image Hash 列），建不出素材；在表里补 Image Hash，或把图片先传到素材库再用哈希');
      }
      data.image_hash = imageHash;
      if (l.title) data.name = l.title;
      if (l.description) data.description = l.description;
      if (l.displayLink) data.caption = l.displayLink;
    }
    return {
      name: ad.name + ' 创意',
      object_story_spec: j(Object.assign(
        igId ? { page_id: pageId, instagram_user_id: igId } : { page_id: pageId },
        videoId ? { video_data: data } : { link_data: data }
      )),
    };
  }

  /* 多语言创意使用 LANGUAGE + 数字 locales + adlabels。
     每条规则绑定本语言的文案、视频、链接和描述，第一条为默认规则。
     这是按语言选择素材，不开启广告组 DCO，也不拆广告或丢语言。 */
  function multiCreative(ad, pageId, langs, label, igId, set) {
    const list = (langs || []).filter(function (l) {
      return l && (l.localeId || l.locale) && (l.title || l.body);
    });
    if (!list.length) return null;
    const videos = [];
    const images = [];
    const bodies = [];
    const titles = [];
    const descriptions = [];
    const links = [];
    const rules = [];
    /* 每种素材的 adlabels.name 必须是**语言代码**（ml_IN / ur_PK），
       不能是 body_1 / title_1 这种自己编的名字。
       2026-11-26 实测对照（同一个户里用户在 Ads Manager 手动建的多语言广告）：
       bodies / titles / descriptions / link_urls / videos 里每一份素材的
       adlabels.name 都是语言代码，asset_customization_rules 里五个 *_label
       也全指向同一个语言代码。我们原来按「每类素材一个自己的名字」编 label，
       回读数据是全的（bodies 两条、locales 也对），但 Ads Manager 的「管理语言」
       认不出哪份素材属于哪个语言——语言列表在、每个语言的标题正文编辑框全空。
       Meta 的 label 名不是内部 id，是「这份素材属于哪个语言」的声明，只能照它的口径填。 */
    const labeled = function (kind, arr, value, name) {
      arr.push(Object.assign({}, value, { adlabels: [{ name: name }] }));
      return { name: name };
    };
    const locales = new Set();
    /* 视频还是图片：看这一条广告的首语言。混着来的表建不出来，要早报错别建一半。 */
    const isVideo = !!((list[0].videoId || ad.videoId));
    list.forEach(function (l, i) {
      if (!Number.isInteger(l.localeId) || l.localeId <= 0 || l.localeId >= 1001) {
        throw new Error('语言「' + (l.name || l.locale || '') + '」缺少有效的数字 adlocale ID，请重新导入表格');
      }
      if (locales.has(l.localeId)) throw new Error('语言「' + (l.name || l.localeId) + '」重复，无法唯一匹配素材');
      locales.add(l.localeId);
      /* 语言代码当 label 名：ml_IN / ur_PK。表里那种语言位没写代码的（locale 空）
         退回 lang_<adlocale>，至少各语言之间不串。 */
      const langLabel = String(l.locale || ('lang_' + l.localeId));
      /* customization_spec 除了 locales 还要带年龄段：实测手动建的多语言广告
         每条规则都是 {age_min:13, age_max:65, locales:[50]}，13/65 正好是 Meta 允许的
         最宽范围，等于「年龄不设限」。
         **这里必须写全量范围 13/65，不能写表里的 age_min/age_max。**
         2026-11-26 实测踩过：表里是 18~65，照抄进默认规则那条，Meta 立刻回
         `1885923 · 缺少默认素材定制规则`——默认规则一旦带上任何限制就不再是默认了，
         而多语言必须有一条不限条件的默认规则。
         年龄定位是广告组层面的事（targeting.age_min/age_max），不属于素材定制。 */
      const rule = { customization_spec: { locales: [l.localeId], age_min: 13, age_max: 65 } };
      if (i === 0) rule.is_default = true;
      rule.body_label = labeled('body', bodies, { text: l.body || l.title }, langLabel);
      rule.title_label = labeled('title', titles, { text: l.title || l.body }, langLabel);
      /* descriptions 无条件发，哪怕表里没有 Link Description 列（文本就是空串）。
         2026-11-28 真机定位 Ads Manager「管理语言」中间编辑区空白的原因：
         手动建的多语言广告，asset_feed_spec 里 descriptions 有两条（text 是空串！）
         且每条规则的 description_label 指回去；插件建的这两样全缺，界面上语言列表
         在、右侧预览也在，但左边「换素材 / 正文标题描述 / 链接」那几格渲染不出来。
         `.tmp/ml.mjs` 多语言内联实测：descriptions 发两条空串 + 规则带 description_label
         → 广告 200、回读 descriptions 2 条、rules 2 条齐全。
         所以这里不能按「表里有没有这一列」决定发不发——那一列是文案，不是开关。 */
      rule.description_label = labeled('description', descriptions, { text: l.description || '' }, langLabel);
      if (isVideo) {
        const vid = l.videoId || ad.videoId;
        if (!vid) throw new Error('语言「' + (l.name || l.localeId) + '」没有视频 ID，多语言创意必须挂在视频上');
        const video = { video_id: vid };
        /* asset_feed_spec 里视频的封面字段叫 thumbnail_hash / thumbnail_url，
           跟 object_story_spec.video_data 的 image_hash / image_url 不是一个名字。
           优先用目标户解析出来的 hash：签名 CDN URL 会过期，跨户还常常根本取不到。
           这个字段在 Meta 这边是**可选**的：不传时通常由 Meta 自选一帧，
           但官方没保证所有配置下都自动选帧，出来的也可能是黑屏或错帧。
           所以这里不像 singleCreative 那样硬拒：能补就补，补不上就交给 Meta，
           别为一张封面把本来能建的多语言广告整条废掉。 */
        const thumbnail = l.thumbnailUrl || (vid === ad.videoId ? ad.thumbnailUrl : '');
        const hash = thumbHashFor(ad, vid, thumbnail);
        if (hash) video.thumbnail_hash = hash;
        else if (thumbnail) video.thumbnail_url = thumbnail;
        rule.video_label = labeled('video', videos, video, langLabel);
      } else {
        const hash = l.imageHash || ad.imageHash;
        if (!hash) throw new Error('语言「' + (l.name || l.localeId) + '」没有图片 hash（Image Hash 列），多语言图片创意挂不上去');
        rule.image_label = labeled('image', images, { hash: hash }, langLabel);
      }
      const url = l.link || ad.link;
      if (!url) throw new Error('语言「' + (l.name || l.localeId) + '」没有落地链接');
      const lu = { website_url: url };
      if (l.displayLink) lu.display_url = l.displayLink;
      rule.link_url_label = labeled('link', links, lu, langLabel);
      rules.push(rule);
    });
    if (!rules.length) return null;

    const spec = {
      ad_formats: [isVideo ? 'SINGLE_VIDEO' : 'SINGLE_IMAGE'],
      optimization_type: 'LANGUAGE',
      bodies: bodies,
      call_to_action_types: [ad.cta || 'LEARN_MORE'],
      asset_customization_rules: rules,
      /* 实测手动建的多语言广告都带这两个开关（都是关）。不带时 Meta 会补默认，
         但「管理语言」按整份 spec 定位素材，少字段就多一分被认不出来风险。 */
      additional_data: { multi_share_end_card: false, is_click_to_message: false },
    };
    if (isVideo) spec.videos = videos;
    else spec.images = images;
    if (titles.length) spec.titles = titles;
    if (descriptions.length) spec.descriptions = descriptions;
    if (links.length) spec.link_urls = links;
    return {
      name: (label || ad.name) + ' 创意',
      object_story_spec: j(igId ? { page_id: pageId, instagram_user_id: igId } : { page_id: pageId }),
      asset_feed_spec: j(spec),
    };
  }
  /* 目录广告：视频/图片都由商品集里的商品决定，创意本身只描述模板。
     官方指南：object_story_spec.template_data.format_option = single_video / single_image / carousel；
     call_to_action 这里只写 type —— value 由商品链接提供，硬塞一条落地链接反而会被拒。 */
  function catalogCreative(ad, pageId, igId) {
    const one = (ad.languages && ad.languages[0]) || {};
    const link = ad.link || one.link || '';
    const raw = String(ad.formatOption || '').toLowerCase();
    const fmt = /video/.test(raw) ? 'single_video'
      : /carousel/.test(raw) ? 'carousel'
        : 'single_image';
    const tpl = { format_option: fmt, multi_share_end_card: false };
    if (link) tpl.link = link;
    if (one.body) tpl.message = one.body;
    if (one.title) tpl.name = one.title;
    if (one.description) tpl.description = one.description;
    if (ad.cta) tpl.call_to_action = { type: ad.cta };
    if (ad.templateUrl) tpl.template_url = ad.templateUrl;
    const spec = igId ? { page_id: pageId, instagram_user_id: igId } : { page_id: pageId };
    spec.template_data = tpl;
    const body = { name: ad.name + ' 创意', object_story_spec: j(spec) };
    /* product_set_id 在创意顶层，不在 object_story_spec 里 */
    if (ad.productSetId) body.product_set_id = ad.productSetId;
    return { body: body, suffix: '', ad: ad, langs: ad.languages || [] };
  }

  /* 帖子广告：创意就是引用一条已经存在的帖子，没有文案也没有素材。
     跨户时这条帖子必须属于目标户里的主页，否则 Meta 会回「无权使用这个帖子对象」。
     object_story_id 必须是 <主页号>_<帖子号> 全形：只给帖子段的话 Meta 认不出是谁的帖子，
     报的错还不好懂。在本地拦下来，说的比 Graph 准。 */
  function postCreative(ad) {
    const sid = String(ad.postId || '').trim();
    if (!sid) throw new Error('这条是帖子广告但没有 Post ID / Object Story ID');
    if (sid.indexOf('_') < 0) {
      throw new Error('帖子 ID「' + sid + '」缺主页号，得是 <主页号>_<帖子号>。'
        + '表里补一列 Permalink（形如 https://www.facebook.com/<主页号>/posts/<帖子号>），'
        + '或者在面板把主页 ID 填成这条帖子归属的那个主页。');
    }
    return {
      body: { name: ad.name + ' 创意', object_story_id: sid },
      suffix: '', ad: ad, langs: ad.languages || []
    };
  }

  /* 一条表里的广告 = 一条广告。语言位多也不拆，全部塞进同一个 asset_feed_spec。
     目录 / 帖子不吃语言位也不吃素材，先分流出去，别让语言过滤把它们筛没。 */
  /* 素材增强（进阶赋能型素材）。**恒开，不跟表**（详见下面第二段注释）。
     没法一把设：`standard_enhancements` 已废弃（100/3858504 请选择设置单个功能），
     `STANDARD_ENHANCEMENTS_CATALOG` 传上去也不生效（回读里还是全 OPT_OUT）。
     只能逐个功能写 enroll_status。 */
  /* 素材增强开关（degrees_of_freedom_spec.creative_features_spec）
     **2026-11-29 起：12 个 key 一律 OPT_IN，不再跟表。**
     用户两次改口径，最终定的是「进阶赋能 3 项 + 必要的增强 4 项都默认开」，
     于是整组恒开（12 项），表里「Optimized Ad Creative」「Optimize text per person」
     两列不再管开关（列还在 plan 里读，只用于体检提示「写了 No 也不照办」）。

     旧行为（已废，留档避免回退）：写 Yes 12 项全开、写 No 12 项全关、
     空着整段不发（真机验过：不发 = 83 个键全 OPT_OUT，界面全「已关闭」）。

     2026-11-28 走过一次弯路：拿 act_900000000000017 里手动导入建的多语言广告去比，
     发现 83 个键里恒定只开着 6 项，一度把这 6 项写成「恒定开启」想对齐手动导入。
     用户当场否了 —— **手动导入长什么样不是标准，用户要什么才是标准**。
     那次结论「整组跟表」现在又被用户第二次改口径推翻，但教训仍然成立：
     别拿别处看到的样子当标准。 */
  function withEnhance(body, ad) {
    if (!body) return body;
    /* Ads Manager「进阶赋能型素材增强」界面上那几项，一项对一个 key。
       2026-11-27 逐个在界面上验收过（act_900000000000005 三条对照广告，
       图片广告 3/6+3/3、视频广告 3/3+3/3）：

         叠加文字           add_text_overlay
         视觉润色           video_auto_crop（视频才适用）
         添加音乐           music_generation
         文案改进           text_optimizations
         为广告布局添加详情  ads_with_benefits   ← 2026-11-29 更正（见下）
         添加动画           image_animation
         相关评论           inline_comment
         增强行动号召       enhance_cta
         调整亮度和对比度    image_brightness_and_contrast
         添加视频特效       video_filtering（视频才适用）

       教训：这些名字**不能从官方文档推**。第一版按官方定义猜成
       add_text_overlay=目录商品叠加层、image_animation=静态图转动画，
       于是把它们排除了；结果界面上那两项就叫「叠加文字」「添加动画」。

       2026-11-29 又踩了一次同类的坑：上表原来把「为广告布局添加详情」记成
       show_destination_blurbs（照字面推的）。真机发上去回读确实是 OPT_IN，
       但原生界面照样显示「已关闭」，进阶赋能只有 2/3。后来从界面那个开关
       顺着 React fiber 往上读，上游 AdsAPlusCEnhancementCardHeader 带的是
       pluginKey="aPlusCAdsWithBenefits"，同层另外两个正是 videoAutoCrop /
       textOptimization。改成 ads_with_benefits 才真的点亮。
       结论：名字只能从**界面开关自己的 fiber** 读，不能照字段名意思猜。
       唯一可靠的来源是**网页端亲手建的广告** + **界面逐项对照**。

       素材不适用时 Meta 会自己过滤（图片广告里视觉润色/添加视频特效
       不会亮，就算发了 OPT_IN 也不显示），所以这里只管照表发全，
       不替 Meta 判断适用性。 */
    const spec = {};
    /* 2026-11-29 用户定：界面上「进阶赋能型素材增强」那 3 项**默认开启**，
       不再跟表里的「Optimized Ad Creative」。原话：「我要默认开启进阶那3项」。
       界面截图（sha256:5fb7d7b0…）逐项对应：
         视频润色 / 视觉润色 → video_auto_crop（+ video_uncrop 补边）
         文案改进             → text_optimizations
         为广告布局添加详情   → ads_with_benefits

       「为广告布局添加详情」这个 key 是 2026-11-29 真机从原生界面的 React
       fiber 上读出来的：那个开关上游的 AdsAPlusCEnhancementCardHeader 带
       pluginKey="aPlusCAdsWithBenefits"，同一层读到的另外两个是
       pluginKey="videoAutoCrop" 和 pluginKey="textOptimization"。
       之前按 show_destination_blurbs 写，回读是 OPT_IN、界面却照样显示
       「已关闭」（真机截图：进阶赋能 2/3），就是这个 key 认错了。
       下面「必要的增强功能」那 8 项（相关评论 / 增强行动号召 / 添加视频特效
       / 叠加文字 / 添加音乐 / 添加动画 / 调整亮度和对比度 / 显示焦点信息）
       **同样恒开** ——
       2026-11-29 用户第二次改口径：「必要的增强功能也自动打开」。
       所以现在 12 个 key 全部 OPT_IN，跟表里「Optimized Ad Creative」
       「Optimize text per person」两列都无关；那两列还在 plan 里读出来，
       只用来在体检里提示「你这列写了 No，但不会照办」。 */
    const ADVANCED_KEYS = [
      'video_auto_crop',               // 视觉润色
      'video_uncrop',                  // 视觉润色·补边（同一组）
      'text_optimizations',            // 文案改进
      'ads_with_benefits',             // 为广告布局添加详情
    ];
    ADVANCED_KEYS.forEach(function (k) {
      spec[k] = { enroll_status: 'OPT_IN' };
    });
    /* 2026-11-29 用户第二次改口径，原话：「必要的增强功能也自动打开」。
       上一轮（m00429 答复）是「必要的增强仍按原表」，所以那时这组还跟
       ad.enhance 走；现在改成**这 7 项也恒 OPT_IN**，跟表里
       「Optimized Ad Creative」「Optimize text per person」两列都不再发生关系。

       界面截图（sha256:1c00c591…）里「必要的增强功能（0/3）」那三项是
       相关评论 / 增强行动号召 / 添加视频特效；另外 4 项（叠加文字 / 添加音乐 /
       添加动画 / 调整亮度和对比度）在界面上不单列，但同属这一组，
       一起打开，不替用户挑。 */
    const REST_KEYS = [
      'add_text_overlay',              // 叠加文字
      'music_generation',              // 添加音乐
      'image_animation',               // 添加动画
      'inline_comment',                // 相关评论
      'enhance_cta',                   // 增强行动号召
      'image_brightness_and_contrast', // 调整亮度和对比度
      'video_filtering',               // 添加视频特效
      /* 2026-11-29 第三轮更正：show_destination_blurbs 不是「为广告布局添加详情」，
         它是多语言广告界面「必要的增强功能」里的第 4 项「显示焦点信息」。
         证据是原生页模块 AdsAPlusCShowDestinationBlurbsToolPlugin 的源码：
         标题文案就是「显示焦点信息」，说明是「当用户观看你的广告几秒或与之互动时，
         显示来自你网站的文字和图片」，选择器读的正是 show_destination_blurbs。
         2.7.40 把它从列表里删掉（误当成 ads_with_benefits 的旧名），
         于是多语言广告原生界面「必要的增强功能」只有 3/4，少的就是这一项。
         两项都要发：ads_with_benefits=为广告布局添加详情，show_destination_blurbs=显示焦点信息。 */
      'show_destination_blurbs',       // 显示焦点信息（多语言创意界面的第 4 项）
    ];
    REST_KEYS.forEach(function (k) {
      spec[k] = { enroll_status: 'OPT_IN' };
    });
    body.degrees_of_freedom_spec = j({ creative_features_spec: spec });
    return body;
  }
  /* 这里原本有一个 alignLangVideos(ad, body, act, runId)：把多语言创意里读不到的
     语言位视频统一改引一条读得到的视频。2026-11-28 真机（w2，36 行 × 2 语言位）
     靠它把 0/36 救回 36/36，证据留在 docs/20261128-2.7.34。
     它**已经没有任何调用点**了 —— creativeAttempts 里定死「不同语言的视频是不同素材，
     不再生成把各语言位统一换成另一条视频的尝试」，这条路于是成了死代码，
     2026-11-29 删掉。要救多语言视频，走 resolveVideo 按同源回执逐号恢复那一条，
     别把它接回来：副语言位的受众会看到主语言位的视频，表里写的就不是同一条广告了。 */

  function creativeBodies(set, ad, pageId, igId) {
    const list = bodiesFor(set, ad, pageId, igId);
    list.forEach(function (x) { if (x && x.body) withEnhance(x.body, ad); });
    return list;
  }

  function bodiesFor(set, ad, pageId, igId) {
    if (ad.kind === 'catalog') {
      if (!ad.productSetId) throw new Error('这条是目录广告但没有 Product Set ID，Meta 建不出目录创意');
      return [catalogCreative(ad, pageId, igId)];
    }
    if (ad.kind === 'post') {
      if (!ad.postId) throw new Error('这条是帖子广告但没有 Post ID / Object Story ID');
      return [postCreative(ad)];
    }
    const langs = (ad.languages || []).filter((l) => l && (l.localeId || l.locale || l.implicit) && (l.title || l.body || l.link));
    if (langs.length <= 1) {
      return [{ body: singleCreative(ad, pageId, langs[0], igId), suffix: '', ad: ad, langs: langs }];
    }
    const body = multiCreative(ad, pageId, langs, ad.name, igId, set);
    if (!body) throw new Error('语言位没有可用的标题/正文，建不出创意');
    return [{ body: body, suffix: '', ad: ad, langs: langs }];
  }

  /* 创意被拒时逐级重试。
     2026-11-28 大改：原来的降级链里有「去掉副标题与显示链接」「只留视频、正文和链接」
     两档，做法是往请求里**删字段**。真机（三个测试户 × 五张表）证明这两档救不了任何
     真实失败——它们能过的情况，原样也能过；真过不去的（视频不在户里、封面不属于本户），
     删了标题描述一样过不去，只是把一条残缺的广告建出来。
     现在只保留三档，都是「换一种同样完整的写法」而不是「砍掉表里的东西」：
       ① 原样
       ② 封面改用目标户的 image_hash（同一张图，换传输方式）
       ③ 语言位视频统一改引同一条视频（只在多语言、且各语言位视频号不同的情况下出现）
       外加「去掉 Instagram 绑定」这一档——表里的 IG 号不属于本户时，Meta 会 400
       拒整条创意，去掉绑定是既定且已批准的例外（见 docs/20261128-2.7.30）。
     注意**没有**「退回单语言」那一档：那会把 N 个语言位悄悄砍成 1 个，
     和表里写的不是同一条广告了（理由见 creativeAttempts 尾部）。 */
  function specOf(body, key) {
    if (!body || !body[key]) return null;
    try { return JSON.parse(body[key]); } catch (e) { return null; }
  }
  /* 2026-11-28：dropKeys / pruneLabels 两个函数删掉了。
     它们只服务于「删掉副标题与显示链接」「只留视频正文链接」这两档降级，
     而那两档一并删了——理由见 creativeAttempts 尾部：那不是在修问题，
     是把表里写的广告悄悄改成另一条。留着没人调的代码只会让下一个人
     以为「删字段」还是允许的做法。 */
  function mapCreative(body, fn) {
    const out = Object.assign({}, body);
    ['asset_feed_spec', 'object_story_spec'].forEach((k) => {
      const spec = specOf(body, k);
      if (spec) out[k] = j(fn(spec, k) || spec);
    });
    return out;
  }
  /* 把整包里所有「靠 URL 挂封面」的地方改成「靠目标户 hash 挂」。
     两处字段名不一样，别混：
       object_story_spec.video_data   → image_hash      / image_url
       asset_feed_spec.videos[].*     → thumbnail_hash  / thumbnail_url
     没有解析到 hash 的位置原样留着（保留 URL，删 URL 只会让请求更缺字段）。 */
  function withHashCovers(body, ad) {
    if (!ad || !ad.thumbHashes) return body;
    let touched = false;
    const out = mapCreative(body, function (spec, key) {
      if (key === 'object_story_spec') {
        const v = spec && spec.video_data;
        /* 用 body 里那条 image_url 当线索：封面已经按「视频号 + 地址」分格，
           这里换了别的地址的 hash 就等于把表里那张图换掉。 */
        const hash = v && thumbHashFor(ad, v.video_id, v.image_url);
        if (hash) { v.image_hash = hash; delete v.image_url; touched = true; }
        return spec;
      }
      const list = spec && spec.videos;
      if (Array.isArray(list)) {
        list.forEach(function (v) {
          const hash = v && thumbHashFor(ad, v.video_id, v.thumbnail_url);
          if (hash) { v.thumbnail_hash = hash; delete v.thumbnail_url; touched = true; }
        });
      }
      return spec;
    });
    return touched ? out : body;
  }

  /* 把 asset_feed_spec 里每个语言位的视频都指向同一个视频号。
      什么时候用：多语言创意里各语言位挂的是**不同的视频对象**，而其中一条
      在目标户里根本验不过（Meta 回 1885395「视频不存在或不属于该账户」／
      1487194「访问目标不可见」）。两条错都是整包拒，一条坏视频就能让整条
      多语言广告建不出来。
      2026-11-28 真机（w2）：主语言位 36/36 可读、副语言位 36/36 全 100/33，
      照原样发必回 1885395；两个位都指到主视频后三户全 200。
      这是**降级**：副语言位的受众看到的是主语言位那条视频。所以只在原样被拒
      之后才试，而且必须标出来（creativeAttempts 按 label 判 degraded）。
      只改 video_id，adlabels 一个一个留着——语言归属还是各归各的。 */
  function withVideoPick(body, videoId) {
    const want = String(videoId || '');
    if (!want) return body;
    let touched = false;
    const out = mapCreative(body, function (spec, key) {
      if (key !== 'asset_feed_spec') return spec;
      const list = spec && spec.videos;
      if (!Array.isArray(list)) return spec;
      list.forEach(function (v) {
        if (!v || String(v.video_id || '') === want) return;
        v.video_id = want;
        /* 换了视频，跟着这条视频的封面也失效了：thumbHashes 是按「视频号|地址」
           分格的，留着上一条视频的 thumbnail_hash 等于把 A 的封面挂到 B 上。
           这里清掉，让后面的 withHashCovers 按新视频号重新取一格。
           取不到就不带封面——多语言这条路上不带封面 Meta 会自己选一帧
           （2026-11-28 三户实测：不带封面全 200），比挂错图强。 */
        delete v.thumbnail_hash;
        delete v.thumbnail_url;
        touched = true;
      });
      return spec;
    });
    return touched ? out : body;
  }
  /* 这条广告用到了哪几个视频号（广告级 + 每个语言位），按出现顺序去重。 */
  function videoIdsOf(ad) {
    const out = [];
    const push = function (v) {
      const s = String(v || '');
      if (s && out.indexOf(s) < 0) out.push(s);
    };
    if (ad && ad.videoId) push(ad.videoId);
    ((ad && ad.languages) || []).forEach(function (l) { if (l && l.videoId) push(l.videoId); });
    return out;
  }

  /* allowLangFallback 参数在 2026-11-28 去掉了：退回单语言那一档整个不存在了。 */
  function creativeAttempts(body, ad, pageId, langs, igId) {
    const out = [];
    const seen = new Set();
    const add = function (label, b) {
      if (!b) return;
      const sig = JSON.stringify(b);
      if (seen.has(sig)) return;
      seen.add(sig);
      out.push({ label: label, body: b });
    };
    add('原样', body);
    /* 视频封面的降级方向是「换成目标户的 image_hash」，不是「删掉封面」。
       删掉之后 video_data 里两样都没有，Meta 只会回 1443226，
       而这一档以前排在第二位——主路径一缺封面，第二条就开始必挂的盲试。
       拿不到 hash 时这里什么都不改，add 的去重会自动跳过这一档。 */
    const hashed = withHashCovers(body, ad);
    add('封面改用目标户图片', hashed);
    /* 不同语言的视频是不同素材；只允许 resolveVideo 按同源回执逐号恢复，
       不再生成把各语言位统一换成另一条视频的尝试。 */

    /* 去 IG 这一档也要带着解析好的封面走。
       从原始 body 重建会把前面换上的 image_hash 一起丢掉，
       结果最后一档反而退回「没有封面」的起点。 */
    const noIg = mapCreative(hashed, (s, key) => {
      if (key === 'object_story_spec' && s) delete s.instagram_user_id;
      return s;
    });
    if (specOf(body, 'object_story_spec')) add('去掉 Instagram 绑定', noIg);
    /* 这里**没有**「退回单语言」这一档，而且不许再加回来。
       2026-11-28 用户定：多语言建不成就是建不成，如实报「多语言创意被拒」。

       理由不是「残缺广告难看」，是它会把一条广告悄悄变成另一条：
       表里写了 N 个语言位（每个语种各自的文案、视频、落地页），退成单语言后
       只留第一个语种，其余语言的受众看到的是第一种语言——投放跑起来了，
       数据也正常，但和表里写的完全不是一回事，事后没人会想到去核对。
       多语言视频还会撞户级限制（asset_feed_spec 里放视频回 1487194 权限错误），
       这种失败一旦被「退单语言」兜住，就变成「看起来建成了一批，其实语言位全丢」。
       宁可整条失败、把 1487194 的出路写清楚（见 hintFor），也不要静默降级。 */
    return out;
  }
  /* 广告主信息公示（Beneficiary / Payer）
     真机结论（来自鲸投 v23 实测，2026-11）：建组时 dsa_beneficiary / dsa_payor 不生效，
     真正生效的是 regional_regulation_identities。
     键按区域监管类别分组（官方文档 Ad Set · regional_regulation_identities）：
       universal_*           → AUSTRALIA_UNIVERSAL / BRAZIL_REGULATION / MALAYSIA_UNIVERSAL / THAILAND_UNIVERSAL / US_SECURITIES_LICENSING
       taiwan_finserv_*      → TAIWAN_FINSERV
       taiwan_universal_*    → TAIWAN_UNIVERSAL
       australia_finserv_*   → AUSTRALIA_FINSERV
       india_finserv_*       → INDIA_FINSERV
       singapore_universal_* → SINGAPORE_UNIVERSAL
     2026-11-05 修正两处：
       1. 广告主与付款方不再强制成对。只填广告主就只提交 beneficiary，不拿广告主去冒充付款方
          （两个是不同实体，硬填等于向 Meta 申报了错误的付款方）。
       2. 支持按区域类别选键，缺省仍是 universal_*（与真机通过的老配置一致）。 */
  const REGION_ID_KEYS = {
    TAIWAN_FINSERV: ['taiwan_finserv_beneficiary', 'taiwan_finserv_payer'],
    TAIWAN_UNIVERSAL: ['taiwan_universal_beneficiary', 'taiwan_universal_payer'],
    AUSTRALIA_FINSERV: ['australia_finserv_beneficiary', 'australia_finserv_payer'],
    INDIA_FINSERV: ['india_finserv_beneficiary', 'india_finserv_payer'],
    SINGAPORE_UNIVERSAL: ['singapore_universal_beneficiary', 'singapore_universal_payer'],
  };
  function regionCategories(set) {
    const raw = set && set.regionalCategories;
    const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,;\s]+/);
    return list.map((c) => String(c || '').trim().toUpperCase())
      .filter((c) => !!REGION_ID_KEYS[c]);
  }
  function identities(set, act, notes) {
    const b = String(set.beneficiary || '').trim();
    let p = String(set.payer || '').trim();
    if (!b && !p) return null;
    if (b && !/^\d+$/.test(b)) {
      throw new Error('广告主请填数字 ID（名称只用于下拉显示），名称不能作为 regional_regulation_identities 提交');
    }
    if (p && !/^\d+$/.test(p)) {
      throw new Error('付款方请填数字 ID（名称只用于下拉显示），名称不能作为 regional_regulation_identities 提交');
    }
    /* 只填广告主、不填付款方：Meta 在「适用通用监管」的地区会回 3858636
       「请提供已验证的付费方」，**整组建不出来**（2026-11-29 实测
       act_900000000000021：只发 universal_beneficiary → 400 · 100 · 3858636；
       同一 ID 同时发 beneficiary + payer → 200 建成）。
       以前这条路上什么都不补，界面也把付款方藏起来，于是整批广告组全挂在
       这一步，用户只看到「批量建到别的户不行」。
       补齐口径：付款方按广告主同实体申报。这不是「拿广告主冒充付款方」——
       同一个已验证实体既申报广告主也申报付费方，是 Meta 接受的最小合法组合；
       实际付款方是另一家公司时，必须在表的 Payer 列写明真实 ID，这里的补齐不覆盖它。
       补齐这件事必须让人看见，所以走 notes 出去变成告警。 */
    if (b && !p) {
      p = b;
      if (notes && notes.push) {
        notes.push('没填付款方，按广告主同一个实体（' + b + '）一起申报了。'
          + '这个户所在地区建广告组必须同时给广告主和付费方（只给广告主回 3858636「缺少付费方」）。'
          + '实际付款方是另一个主体时，在表的 Payer / DSA Payor 列写上它的数字 ID 再重建。');
      }
    }
    const body = {};
    const cats = regionCategories(set);
    if (cats.length) {
      cats.forEach(function (c) {
        const keys = REGION_ID_KEYS[c];
        if (b) body[keys[0]] = b;
        if (p) body[keys[1]] = p;
      });
      /* 台湾金融户的实测口径：TAIWAN_FINSERV 与 TAIWAN_UNIVERSAL 要同时声明，
         但身份键各写一份；只声明一个类别时 Meta 会按类别校验，缺的那个不填。 */
    } else {
      if (b) body.universal_beneficiary = b;
      if (p) body.universal_payer = p;
    }
    if (!Object.keys(body).length) return null;
    return j(body);
  }

  /* 主页 → 绑定的 Instagram 商业账户。缓存起来，一个户 56 条广告别重复问。
     读失败不等于「没有 IG」：不写缓存（下次还能问），并把原因抛出去，
     由调用方决定是降级还是报错——静默按「无 IG」建会让创意永久少一个版位。 */
  const pageIgCache = new Map();
  /* 这个户「能挂」的 Instagram 业务账户清单。
     为什么非要有这一趟：单个 IG 号 GET 得到 200 也不代表能拿去建创意。
     2026-11-28 实测 act_900000000000003：
       GET 17841432781286864?fields=id  -> 200 {"id":"17841432781286864"}
       POST adcreatives 带这个 instagram_user_id
         -> 400 (#100) Param instagram_user_id must be a valid Instagram account id
     而同一个创意不带它就 200。也就是说「读得到」和「挂得上」是两件事，
     只有 /instagram_accounts 这一趟能提前问出来（这个户当时返回 {"data":[]}）。
     查失败返回 null：调用方据此保持乐观，别因为一次网络抖动把表里的号扔掉。 */
  const acctIgCache = new Map();
  /* 「这个主页 + 这个 IG 号」配不上（code 200 · subcode 1815202）。
     键是 page|ig；同一次重建里一对只会验一次——不缓存的话，一张 36 行的表
     每条广告都要先撞一次再重发（2026-11-28 实测 POST /ads 36 次 → 75 次）。 */
  const igMismatchKeys = new Set();
  const igBadKeys = new Set();
  function igPairKey(pageId, igId) {
    return String(pageId || '') + '|' + String(igId || '');
  }
  /* 并发闸：同一对「主页 + IG 号」只让第一条去试，其余人等它的结论。
     只靠 igMismatchKeys 不够——3 路并发同时发出去时，谁都还没拿到 1815202，
     缓存来不及写，36 条的表会打出 51 次 POST /ads（2026-11-28 实测）。
     结论三种：'ok' 能用 / 'bad' 配不上 / 'unknown' 试的那条自己没走完（别拦别人）。
     等待方最多等 IG_PROBE_WAIT_MS，到点就当 unknown —— 宁可多撞一次，不许把人卡住。 */
  const igPairProbe = new Map();
  const IG_PROBE_WAIT_MS = 90000;
  function igPairProbeTake(pageId, igId) {
    const k = igPairKey(pageId, igId);
    const box = igPairProbe.get(k);
    if (box) return { mine: false, promise: box.promise };
    let resolve;
    const promise = new Promise(function (r) { resolve = r; });
    igPairProbe.set(k, { promise: promise, resolve: resolve });
    return { mine: true, promise: promise };
  }
  function igPairProbeSettle(pageId, igId, verdict) {
    const box = igPairProbe.get(igPairKey(pageId, igId));
    if (box && box.resolve) box.resolve(verdict || 'unknown');
  }
  /* 有一组广告跑完就把闸清空：还在表里的都是「拿到闸却没交结论」的，
     强制按 unknown 放行。不然等待方要把 90 秒等满——续建时「这条广告
     已经建好」那个提前 return 最容易踩到，整批看着像卡死。
     不猜 ok：放成 unknown 只会让等待方照常带自己的 IG 号去建，
     最多多撞一次 400，绝不会把本来能挂的号误剪掉。 */
  function igPairProbeDrain() {
    if (!igPairProbe.size) return;
    for (const box of igPairProbe.values()) {
      if (box && box.resolve) box.resolve('unknown');
    }
    igPairProbe.clear();
  }
  async function accountInstagram(act, runId) {
    const key = String(act || '');
    if (!key) return null;
    if (acctIgCache.has(key)) return acctIgCache.get(key);
    try {
      const js = await api('act_' + key + '/instagram_accounts', {
        qs: { fields: 'id', limit: '100' }, act: key, runId: runId,
      });
      const rows = Array.isArray(js && js.data) ? js.data : [];
      const set = new Set(rows.map(function (r) { return String((r && r.id) || ''); }).filter(Boolean));
      acctIgCache.set(key, set);
      return set;
    } catch (e) {
      /* 不缓存失败：下一个系列还会再问一次。 */
      return null;
    }
  }
  async function pageInstagram(pageId) {
    const id = String(pageId || '').trim();
    if (!/^\d+$/.test(id)) return '';
    if (pageIgCache.has(id)) return pageIgCache.get(id);
    try {
      const js = await api(id, { qs: { fields: 'id,name,instagram_business_account{id,username}' } });
      const d = (js && js.data) || js || {};
      const ig = String((d.instagram_business_account && d.instagram_business_account.id) || '');
      pageIgCache.set(id, ig);
      return ig;
    } catch (e) {
      const err = new Error('主页 ' + id + ' 的 Instagram 绑定没读到：' + ((e && e.message) || e));
      err.code = 'IG_UNKNOWN';
      throw err;
    }
  }

  /* 建链前的主页守卫：主页读不到就别开建。
     为什么值得单独一次请求：主页属于别的身份、或者这个身份在该主页上没有发帖权时，
     Meta 会把系列和广告组先建完，到广告那一步才报 code 10 · subcode 3858749
     「如需为公共主页 X 创建帖子，请联系管理员」—— 前面的结构全白建，用户还得一条条手删。
     一次 GET 换掉一整轮白干。
     只判「读得到、而且返回的 id 就是它自己」；「在不在可投放列表里」不在这里判：
     那个列表（me/accounts + promote_pages）本身可能因为权限读不全，硬拦会把能建的卡死。
     面板上的「主页权限」那一行负责提示，这里只挡「根本读不到」。
     也判不出「读得到但没有发帖权」：那种主页 GET /{id}?fields=id,name 照样 200，
     只有真去发帖才知道——所以这条闸只保证「主页是活的、号是对的」，
     真正能不能发帖仍由 Meta 在广告层裁决。 */
  async function checkPages(pageIds) {
    const ids = [];
    const bad = [];
    (pageIds || []).forEach(function (p) {
      const raw = String(p == null ? '' : p).trim();
      if (!raw) return;                       /* 没填主页 = 这条不需要主页，不是错 */
      /* 表里的 ID 有时带前缀（act_123、page:123），前两种是同一个号。
         剥完还不是纯数字就必须报出来：静默跳过等于这道闸悄悄失效。 */
      const id = raw.replace(/^(act_|page:)/i, '').trim();
      if (!/^\d+$/.test(id)) {
        bad.push('主页 ID「' + raw + '」不是纯数字，认不出是哪个主页');
        return;
      }
      if (ids.indexOf(id) < 0) ids.push(id);
    });
    const pages = [];
    for (const id of ids) {
      try {
        const js = await api(id, { qs: { fields: 'id,name' } });
        const d = (js && js.data) || js || {};
        const got = String(d.id || '');
        if (got !== id) {
          bad.push('主页 ' + id + ' 返回的对象 id 是 ' + (got || '（空）') + '，不是它自己');
          continue;
        }
        pages.push({ id: id, name: String(d.name || '') });
      } catch (e) {
        /* 主页读不到有两种完全不同的原因，不能混成一句：
           · 这个身份管不到这个主页 —— 换主页能解决，值得单独报出来；
           · 环境性的（令牌过期、368 封锁、配额用完、共享消息层没加载、版本探测失败）——
             跟主页毫无关系，换哪个主页都一样，必须**原样抛出**让上层按自己的类型处理。
           真机（2026-11-25）撞到的就是这个：离屏文档漏挂共享库，每条请求回 NO_KIT，
           这里把它写成「主页 100000000000001 读不到」，用户看着像自己主页填错了，
           连点六次都是同一句——而那个主页用令牌直连明明是 200。 */
        const c = (e && e.code) || '';
        if (c === 'NO_TOKEN' || c === 'TOKEN_EXPIRED' || c === 'RATE_LIMIT'
          || c === 'QUOTA_EXHAUSTED' || c === 'TEMP_BLOCKED' || c === 'NO_KIT' || c === 'VERSION'
          || c === 'NOT_SENT' || c === 'TOKEN_UNREADABLE') {
          throw e;
        }
        bad.push('主页 ' + id + ' 读不到：' + errText(e));
      }
    }
    return { ok: bad.length === 0, pages: pages, bad: bad, checked: ids.length };
  }

  /* 这个户能投哪些主页（Ads Manager 建广告时下拉里的那些）。
     2026-11-06 修正：原来只读 act_x/promote_pages —— 那是「这个户已添加的主页」，
     户里没加过主页时它就是空的，而 Ads Manager 的主页下拉照样列出你名下/BM 名下的全部主页。
     真机（m03363）：用户有 8 个主页可选，插件却说「没拉到可投主页」。
     改成三源合并：me/accounts（个人 + 有权限的 BM 主页）→ act_x/promote_pages → 该户的 business 主页。 */
  async function actPages(act) {
    const id = 'act_' + String(act || '').replace(/^act_/, '');
    if (!/^act_\d+$/.test(id)) throw new Error('缺少有效的目标广告账户 ID');
    const seen = new Map();
    const add = function (p, src) {
      if (!p) return;
      const pid = String(p.id || '');
      if (!/^\d+$/.test(pid)) return;
      const ig = p.instagram_business_account || {};
      const old = seen.get(pid);
      if (old) {
        if (!old.igId && ig.id) { old.igId = String(ig.id); old.igName = ig.username || ''; }
        if (src && old.sources.indexOf(src) < 0) old.sources.push(src);
        return;
      }
      seen.set(pid, {
        id: pid,
        name: p.name || '',
        igId: String(ig.id || ''),
        igName: ig.username || '',
        sources: src ? [src] : [],
      });
    };
    const errors = [];
    /* 源 1：me/accounts —— 个人主页和你能管的 BM 主页都在这儿，Ads Manager 下拉的第一组「个人」就是它 */
    try {
      const list = await getAll('me/accounts', { fields: 'id,name,instagram_business_account{id,username}', limit: 200 }, 20);
      (list || []).forEach(function (p) { add(p, '账号名下'); });
    } catch (e) {
      errors.push('账号主页：' + (e && e.message ? e.message : e));
    }
    /* 源 2：该户已添加的主页（建广告时可直接用） */
    try {
      const list = await getAll(id + '/promote_pages', { fields: 'id,name,instagram_business_account{id,username}', limit: 100 }, 2);
      (list || []).forEach(function (p) { add(p, '该户已添加'); });
    } catch (e) {
      /* promote_pages 对老版本或权限不足会直接 400，正常，不记为错误 */
    }
    const pages = Array.from(seen.values());
    /* 把「该户已添加」的排前面——那些是这个户允许直接投放的 */
    pages.sort(function (a, b) {
      const pa = a.sources.indexOf('该户已添加') >= 0 ? 0 : 1;
      const pb = b.sources.indexOf('该户已添加') >= 0 ? 0 : 1;
      return pa - pb;
    });
    return { actId: id, pages: pages, errors: errors };
  }

  /* 账户能不能建广告：Meta 对「没有有效支付方式」的户直接把建广告挡掉（subcode 1359188），
     提前问一次，省得跑完 56 条全红。 */
  async function billingState(act) {
    const id = 'act_' + String(act || '').replace(/^act_/, '');
    if (!/^act_\d+$/.test(id)) throw new Error('缺少有效的目标广告账户 ID');
    const js = await api(id, { qs: { fields: 'account_status,disable_reason,funding_source_details,balance,currency,is_prepay_account' } });
    const d = (js && js.data) || js || {};
    const hasFunding = !!(d.funding_source_details && (d.funding_source_details.id || d.funding_source_details.type));
    return {
      actId: id,
      accountStatus: d.account_status,
      disableReason: d.disable_reason || 0,
      currency: d.currency || '',
      balance: d.balance || '',
      prepay: !!d.is_prepay_account,
      hasFunding: hasFunding,
      /* 账户停用（account_status != 1）的时候，哪怕预付户余额是 0 也建不出来 ——
         codex 用 {account_status:2, is_prepay_account:true, balance:'0'} 复现过：
         这里判 ✓ 还写「余额可用」，真去建就是一条一条被拒。预付费户不需要绑卡是真的，
         但那不等于「余额没上限」。
         disable_reason 也一起看：account_status 是「这户现在什么状态」，
         disable_reason 是「被谁按哪条规矩关的」——两个字段都会各自单独出现，
         只看一个就会漏掉「状态写着 1、停用原因却是 2」这种户。 */
      canCreateAds: (Number(d.account_status) === 1 || d.account_status == null)
        && !(d.disable_reason != null && Number(d.disable_reason) !== 0)
        && (hasFunding || (!!d.is_prepay_account && Number(d.balance || 0) > 0) || (!!d.is_prepay_account && d.balance == null)),
    };
  }
  /* 一个户「为什么不能用了」的完整说法。
     Meta 只给两个数字：account_status（这户现在什么状态）和 disable_reason（被谁按了什么规矩关的）。
     数字本身没法给人看，翻译在 popup 侧做（那里要显示，放内容脚本里等于让测试去抄表）；
     这里只负责把原始值拿全，拿不到的字段标成 null 而不是编一个 0 ——
     「没读到」和「读到了 0（无原因）」是两件完全不同的事。 */
  /* 表里的排期是「墙上时间」（11/25/2026 11:55:00 pm），没有时区。
     plan 那一层只能按本机时区猜，猜错的后果是整批广告组差好几个小时上线——
     A 表那户是 America/Argentina/San_Luis（UTC-3），表里 23:55 会被解成当地 12:55。
     这里按目标广告户自己的时区偏移重算一遍。off 是小时数（-3 表示 UTC-3）。 */
  function isoTimeIn(raw, off) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d{10}$/.test(s)) return new Date(Number(s) * 1000).toISOString();
    if (/^\d{13}$/.test(s)) return new Date(Number(s)).toISOString();
    /* 表里自己写了偏移或 Z 的，说明作者已经标清楚，直接用 */
    if (/[+-]\d{2}:?\d{2}$/.test(s) || /Z$/i.test(s)) {
      const t0 = Date.parse(s);
      return isNaN(t0) ? '' : new Date(t0).toISOString();
    }
    /* 不带偏移的 ISO 也要按目标户当地时间换算（2026-11-27 用户口径：
       「要和目标户当地时间一致」）。
       以前这条正则只认 M/D/YYYY，ISO 写法（2026-11-26 18:53:29）掉进下面的
       Date.parse，按**这台电脑**的时区解释，再被前面那条 isoTime 的 UTC 结果覆盖，
       于是同一张表里「12/10/2026 8:00 am」和「2026-12-10 08:00:00」会差出
       一整个时区偏移（codex 审查第 7 条）。现在两种写法走同一条路。 */
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
    if (iso) {
      const wall2 = Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]),
        Number(iso[4] || 0), Number(iso[5] || 0), Number(iso[6] || 0));
      if (isNaN(wall2)) return '';
      /* 日期不存在的（2026-02-30）在 plan 那层已经判成 impossible 并跳过，
         这里再挡一道：Date.UTC 会把它悄悄进位成 3 月 2 日。 */
      const chk = new Date(wall2);
      if (chk.getUTCFullYear() !== Number(iso[1]) || chk.getUTCMonth() !== Number(iso[2]) - 1
        || chk.getUTCDate() !== Number(iso[3])) return '';
      return new Date(wall2 - Number(off || 0) * 3600 * 1000).toISOString();
    }
    const m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?$/i.exec(s);
    if (!m) {
      const t1 = Date.parse(s);
      return isNaN(t1) ? '' : new Date(t1).toISOString();
    }
    let hh = Number(m[4] || 0);
    if (m[7] && /pm/i.test(m[7]) && hh < 12) hh += 12;
    if (m[7] && /am/i.test(m[7]) && hh === 12) hh = 0;
    const wall = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]),
      hh, Number(m[5] || 0), Number(m[6] || 0));
    /* 日期不存在的（02/30）不许进位成 3 月 2 日：plan 那层已经把它标成
       impossible 并跳过这一组，这里再挡一道，防止有人直接调这个函数。 */
    const chk2 = new Date(wall);
    if (chk2.getUTCFullYear() !== Number(m[3]) || chk2.getUTCMonth() !== Number(m[1]) - 1
      || chk2.getUTCDate() !== Number(m[2])) return '';
    const ms = wall - Number(off || 0) * 3600 * 1000;
    return isNaN(ms) ? '' : new Date(ms).toISOString();
  }

  async function accDetail(act) {
    const id = 'act_' + String(act || '').replace(/^act_/, '');
    if (!/^act_\d+$/.test(id)) throw new Error('缺少有效的广告账户 ID');
    /* 基础字段：这几个只要登录着就一定读得到 */
    const base = await api(id, {
      qs: { fields: 'id,name,account_status,disable_reason,currency,amount_spent,created_time,business_country' },
    });
    const d = (base && base.data) || base || {};
    const out = {
      actId: id,
      name: d.name || '',
      accountStatus: d.account_status == null ? null : Number(d.account_status),
      disableReason: d.disable_reason == null ? null : Number(d.disable_reason),
      currency: d.currency || '',
      spent: d.amount_spent || '',
      createdTime: d.created_time || '',
      country: d.business_country || '',
      reviewStatus: '',
      hasFunding: null,
      prepay: null,
      warnings: [],
    };
    /* 这两个是「尽力而为」：审核状态和支付方式对某些角色/某些户会直接报权限错。
       读不到就记一句，别让整块详情因为一个附加字段变成失败——
       用户点这个按钮是为了看原因，不是为了看权限报错。 */
    try {
      const extra = await api(id, { qs: { fields: 'account_review_status' } });
      const e = (extra && extra.data) || extra || {};
      out.reviewStatus = e.account_review_status == null ? '' : String(e.account_review_status);
    } catch (e) {
      out.warnings.push('账户审核状态读不到：' + errText(e));
    }
    try {
      const pay = await api(id, { qs: { fields: 'funding_source_details,is_prepay_account,balance' } });
      const p = (pay && pay.data) || pay || {};
      out.hasFunding = !!(p.funding_source_details && (p.funding_source_details.id || p.funding_source_details.type));
      out.prepay = !!p.is_prepay_account;
      out.balance = p.balance == null ? null : String(p.balance);
    } catch (e) {
      out.warnings.push('支付方式读不到：' + errText(e));
    }
    return out;
  }
  /* 公示实体是 ID，不是账户名、Business 名或登录用户名。
     2026-11-05 修正：原来只读目标户历史广告组用过的 (广告主, 付款方) 组合，
     那是「这个户以前发过什么」，不是「这个户里现在有哪些已验证广告主」。改成两级来源：
       1) 账户级默认公示 act_x.default_dsa_beneficiary / default_dsa_payor —— 户里真实保存的配置；
       2) 该户广告组上真实施加过的 regional_regulation_identities —— 兜底，并如实标注来源。
     单边也支持，但**提交口径不同**：只填广告主时 identities() 会按同一实体把付款方
     一并申报（Meta 在「适用通用监管」的地区两个都要，只给广告主回 3858636，
     2026-11-29 实测）；只填付款方时仍只发付款方。 */
  async function advertiserCandidates(act, opts) {
    opts = opts || {};
    const id = 'act_' + String(act || '').replace(/^act_/, '');
    const out = {
      actId: id, candidates: [], sources: [], error: '', debug: [], scanned: 0, partial: false,
      account: null, hints: [],
    };
    if (!/^act_\d+$/.test(id)) throw new Error('缺少有效的目标广告账户 ID');
    const names = new Map();
    const identityId = function (value) {
      const raw = value && typeof value === 'object' ? value.id : value;
      if (typeof raw !== 'string' && !(typeof raw === 'number' && Number.isSafeInteger(raw))) return '';
      const text = String(raw).trim();
      if (!/^\d+$/.test(text)) return '';
      if (value && typeof value.name === 'string') names.set(text, value.name.trim());
      return text;
    };
    const seen = new Map();
    const sourceSet = new Set();
    let onlyPayerNoted = false;
    /* rank 越小越靠前：0 账户默认公示、1 广告组完整组合、2 仅广告主、3 仅付款方 */
    const add = function (b, p, source, rank, count) {
      if (!b && !p) return;
      /* 只有付款方、没有广告主：Meta 要的是「已验证的广告主」，这种组合提交上去必被拒，
         不该出现在「选一个已验证广告主」的候选里。 */
      if (!b && p) {
        if (!onlyPayerNoted) {
          onlyPayerNoted = true;
          out.debug.push('有公示只配了付款方（' + p + '）没配广告主，这种组合提交必被拒，不列进候选');
        }
        return;
      }
      /* 广告主和付款方写成同一个 ID 时，语义等于「只填广告主」——归一成一个候选，
         否则下拉里会出现好几条一模一样的选项。
         注意：归一成「没有付款方」不等于提交时真的不发付款方——identities() 见到
         只有广告主时会按同一实体补上付款方（Meta 在「适用通用监管」地区必须两个都要，
         只发广告主回 3858636）。所以展示文案不能写「不填」，得写清是同实体。 */
      const bb = b || '';
      let pp = p || '';
      if (bb && pp && bb === pp) pp = '';
      const key = JSON.stringify([bb, pp]);
      if (seen.has(key)) {
        const c = seen.get(key);
        c.count += count || 0;
        if (c.sources.indexOf(source) < 0) c.sources.push(source);
        c.rank = Math.min(c.rank, rank);
        return;
      }
      const c = {
        beneficiary: bb, payer: pp, rank: rank, count: count || 0,
        source: source, sources: [source], beneficiaryName: '', payerName: '',
      };
      seen.set(key, c);
      out.candidates.push(c);
      sourceSet.add(source);
    };

    /* 源 1：账户级默认公示（户里真实配置，不是历史广告） */
    try {
      const acc = await api(id, { qs: { fields: 'id,name,default_dsa_beneficiary,default_dsa_payor,end_advertiser_name' } });
      const ab = String((acc && acc.default_dsa_beneficiary) || '').trim();
      const ap = String((acc && acc.default_dsa_payor) || '').trim();
      out.account = {
        id: (acc && acc.id) || id,
        name: (acc && acc.name) || '',
        endAdvertiser: (acc && acc.end_advertiser_name) || '',
        defaultBeneficiary: ab,
        defaultPayer: ap,
      };
      const bid = identityId(ab);
      const pid = identityId(ap);
      if (bid || pid) {
        add(bid, pid, '账户默认公示', 0, 0);
      } else if (ab || ap) {
        /* DSA 默认公示存的是名称字符串，不是实体 ID，只能当提示 */
        out.hints.push('账户默认公示存的是名称（广告主「' + ab + '」/ 付款方「' + ap + '」），' +
          '不是实体 ID；请到 Ads Manager 的「广告主信息公示」里确认对应 ID 后手填');
      }
    } catch (e) {
      out.debug.push('账户默认公示读取失败：' + errText(e));
    }

    /* 源 2：该户广告组上真实施加过的公示 */
    let rows = [];
    try {
      rows = await getAll(id + '/adsets', {
        fields: 'id,regional_regulation_identities,dsa_beneficiary,dsa_payor', limit: 200,
      }, 20, function (page) {
        out.scanned = page.count;
        out.partial = page.hasNext;
      });
    } catch (e) {
      out.error = '目标户广告组公示读取失败：' + errText(e);
      out.debug.push(out.error);
    }
    const groups = new Set();
    let skipped = 0;
    const bCount = new Map();
    const pCount = new Map();
    rows.forEach(function (row) {
      if (!row || (row.id && groups.has(String(row.id)))) return;
      if (row.id) groups.add(String(row.id));
      let ri = row.regional_regulation_identities;
      if (typeof ri === 'string') { try { ri = JSON.parse(ri); } catch (e) { ri = null; } }
      const bs = new Set();
      const ps = new Set();
      Object.keys(ri || {}).forEach(function (key) {
        if (!/_beneficiar/i.test(key) && !/_pay(er|or)/i.test(key)) return;
        const v = identityId(ri[key]);
        if (!v) { if (ri[key]) skipped++; return; }
        (/_beneficiar/i.test(key) ? bs : ps).add(v);
      });
      /* 欧盟 DSA 是另一套字符串字段，不是区域监管 ID，但同户配过就一并列出 */
      const db = identityId(row.dsa_beneficiary);
      const dp = identityId(row.dsa_payor);
      if (db) bs.add(db);
      if (dp) ps.add(dp);
      const bList = Array.from(bs);
      const pList = Array.from(ps);
      if (!bList.length && !pList.length) return;
      if (bList.length && pList.length) {
        bList.forEach(function (b) { pList.forEach(function (p) { add(b, p, '该户广告组已配置', 1, 1); }); });
      }
      bList.forEach(function (b) { bCount.set(b, (bCount.get(b) || 0) + 1); });
      pList.forEach(function (p) { pCount.set(p, (pCount.get(p) || 0) + 1); });
    });
    /* 源 3：同一个登录身份下其他户配过的公示。
       验证过的广告主实体挂在 BM 上，不一定在当前这个户里露过面——用户说的
       「个号名下巴西验证过的 BM」就是这种情况。最多扫 5 个户、每个户 100 条。

       **这一段默认不跑，要 wide 才跑。** 2026-12-02 实测：本户没有公示是常态
       （42~202 个广告组里 0 个带公示），而源 3 每次都要先拉一次 me/adaccounts，
       再对前 5 个户各翻最多 10 页 adsets —— 串行 3.3 秒，换回来的是 0 个候选。
       导入时那三条链里它是最重的一条，用户感知到的「导入慢」有一半来自这里。
       真正需要跨户兜底的人（公示配在别的户里）会自己点「其他户找一次」，
       不该让 99% 的人陪跑。

       代价写清楚：从别的户读到的广告主只是「这个 BM 下验证过」，
       不代表在目标户能用。所以候选会带提示，且这条链不参与 rank 0/1。 */
    let pool = [];
    if (opts.wide && !out.candidates.length && !out.error) {
      try {
        const others = await getAll('me/adaccounts', { fields: 'id,account_id,name', limit: 50 }, 10);
        pool = (others || []).map(function (a) {
          const oid = 'act_' + String(a && (a.account_id || String(a.id || '').replace(/^act_/, '')) || '');
          return { id: oid, name: (a && a.name) || '' };
        }).filter(function (a) { return /^act_\d+$/.test(a.id) && a.id !== id; }).slice(0, 5);
        for (let oi = 0; oi < pool.length && !out.candidates.length; oi++) {
          let list = [];
          try {
            list = await getAll(pool[oi].id + '/adsets', {
              fields: 'id,regional_regulation_identities', limit: 100,
            }, 10);
          } catch (e) { continue; }
          out.scanned += list.length;
          const bs = new Set();
          list.forEach(function (row) {
            let ri = row && row.regional_regulation_identities;
            if (typeof ri === 'string') { try { ri = JSON.parse(ri); } catch (e) { ri = null; } }
            Object.keys(ri || {}).forEach(function (key) {
              if (!/_beneficiar/i.test(key) && !/_pay(er|or)/i.test(key)) return;
              const v = identityId(ri[key]);
              if (v) bs.add(v);
            });
          });
          bs.forEach(function (b) { add(b, '', '同 BM 其他户已配置', 2, 1); });
          if (out.candidates.length && pool[oi].name) {
            out.hints.push('这些广告主是从「' + pool[oi].name + '」这个户里读到的，不是你当前目标户里的配置；'
              + '提交前确认它在这个 BM 名下确实验过。');
          }
        }
      } catch (e) {
        out.debug.push('其他户公示扫描失败：' + errText(e));
      }
    }

    /* 单边候选：只验了广告主没配付款方的实体也要能选 */
    bCount.forEach(function (n, b) { add(b, '', '仅广告主', 2, n); });
    pCount.forEach(function (n, p) { add('', p, '仅付款方', 3, n); });
    if (out.partial) out.debug.push('已扫描 20 页，仍有后续广告组，当前列表可能不完整');
    if (skipped) out.debug.push(skipped + ' 条公示不是数字 ID，未作为候选');

    if (!out.candidates.length && !out.error) {
      out.error = '这个户里没读到任何已配置的广告主：要么户里还没有配过广告主信息公示，要么当前令牌读不到。' +
        (opts.wide
          ? '（已经跨 ' + pool.length + ' 个户找过，也没找到。）'
          : '可以手填实体 ID，或先在 Ads Manager 里给任意一条广告组配一次公示再刷新；'
            + '如果确定别的户里配过，点「其他户找一次」。');
    }

    /* 名称只是标签；不能用名称覆盖提交值。少量并发，解析失败也不影响组合。 */
    const ids = Array.from(new Set(out.candidates.flatMap(function (c) { return [c.beneficiary, c.payer]; })))
      .filter(function (value) { return !!value && !names.has(value); });
    let unresolved = 0;
    const resolveIds = ids.slice(0, 40);
    for (let i = 0; i < resolveIds.length; i += 4) {
      await Promise.all(resolveIds.slice(i, i + 4).map(async function (value) {
        try {
          const node = await api(value, { qs: { fields: 'id,name' } });
          if (node && String(node.id) === value && typeof node.name === 'string' && node.name.trim()) names.set(value, node.name.trim());
          else unresolved++;
        } catch (e) { unresolved++; }
      }));
    }
    if (unresolved || ids.length > 40) out.debug.push('部分实体名称不可读，已保留真实 ID');
    out.candidates.forEach(function (c) {
      c.beneficiaryName = names.get(c.beneficiary) || '';
      c.payerName = names.get(c.payer) || '';
      c.label = [c.beneficiaryName || c.beneficiary || '（未填广告主）',
        c.payer ? '付款方 ' + (c.payerName || c.payer) : '付款方同广告主实体'].join(' / ');
    });
    /* 账户默认公示排最前，其次完整组合（用得多的靠前），再单边 */
    out.candidates.sort(function (a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return b.count - a.count;
    });
    if (out.candidates.length > 40) {
      out.debug.push('候选超过 40 组，只保留前 40 组（账户默认与高频组合优先）');
      out.candidates = out.candidates.slice(0, 40);
    }
    out.sources = Array.from(sourceSet);
    return out;
  }
  /* 把常见拒绝翻成「下一步该干嘛」，别只丢一句英文原文。
     1443226 和「视频共享」是两件不同的事，别混：
     1443226 = video_data 缺封面（image_hash / image_url），视频本体可能是好的；
     1487390 = 素材没共享到这个户。以前只按 /video/ 一刀切成「先共享视频」，
     把封面问题指错了方向。 */
  function hintFor(msg) {
    const t = String(msg || '');
    if (/3858385|身份验证|pending action/i.test(t)) return '（这个户要你先在 Ads Manager 里过一次身份验证，验证前建不了任何广告）';
    /* 「这个号本身不合法」和「主页没绑 IG」是两回事，别混成一句：
       前者是表里写的那个号这户根本不认（(#100) must be a valid Instagram account id，
       不带 subcode），后者是号没问题、但这户没有 IG 业务账户可挂（1772103）。 */
    if (/must be a valid Instagram account id/i.test(t)) return '（表里那个 Instagram 账户号在这个户上挂不上：单查它可能 200，但建创意时 Meta 不认。/act_X/instagram_accounts 里没有它就别写这一列，或者先在后台把这个 IG 授权给这个户）';
    if (/1772103|Instagram 账户|instagram/i.test(t)) return '（主页没绑 Instagram 商业账户，而 Meta 这次挑了 Instagram 版位。在表的 Publisher Platforms 列写明版位，或者先给主页绑 IG）';
    if (/1443226/.test(t)) {
      /* 我们自己在 createCreative 里为封面问题抛的错已经讲得比这里细（含重取失败的原因和
         人工兜底），再拼一句「这条是封面没拿到」就是车轱辘话。只给裸的 Meta 原文补提示。 */
      if (/video_data 必须带 image_hash 或 image_url|封面（image_hash \/ image_url）没拿到/.test(t)) return '';
      return '（这条先查封面：video_data 必须带 image_hash 或 image_url。看上面报错里自动解析失败的具体原因）';
    }
    /* 1487390 常见于素材没共享到目标户，但同一个子码也出现在通用的 Adcreative Create Failed 里，
       不是能独立定位的诊断。把「可能」和「怎么排除」都说出来，别让它冒充结论。 */
    if (/1487390/.test(t)) return '（素材可能不属于目标户：可能是这条视频/图片不在本户；也可能是创意里别的素材被拒。'
      + '先核两件事：封面有没有拿到（image_hash / image_url），视频号是不是这户能用的。'
      + '真都不行就把完整报错发出来——这个子码本身太泛，不够定位）';
    /* 两个视频子码长得像「没共享」，但下一步完全不同，别混着说：
         2013004 = 视频本体访问不到（问 Meta 读不到、建创意也读不到），换号或换视频；
         1885395 = 只有多语言 asset_feed_spec 才这样报 —— 它按**广告账户自己的视频库**
                   校验，而单语言创意走 object_story_spec、按**主页**权限解析，同一个号
                   在单语言路径反而建得出来。但**不许**建议用户改成单语言（2026-11-28 用户定）：
                   那等于把表里 N 个语言位砍成 1 个，建出来已经是另一条广告。
       两者都必须排在 /video/i 前面，否则会被「视频来自源户」那条泛化建议抢走。 */
    /* 2026-11-28 重大更正：**单语言也校验视频归属**，只是校验点从「建创意」推到了「审核」。
       同一天同一户（act_900000000000002）、同一套 camp→adset→creative→ad 请求，
       唯一变量是视频号，等 25 秒回读：
         · w3 可读视频 1900000000000049 → 广告 200，回读 IN_PROCESS，issues 空
         · b555-2 读不到 1900000000000085 → 广告也 200，回读 WITH_ISSUES +
           2013004 + error_type=HARD_ERROR
       即：创意建得成不代表能用。之前这里写的「单语言不校验视频归属、GET 100/33 也能建成」
       只验证了 POST 返回 200，没做回读验货，是错的。
       唯一出路仍是「换成本 app 读得到的视频号」。 */
    if (/2013004/.test(t)) {
      if (/VIDEO_UNREADABLE|不是封面图的问题/.test(t)) return '';
      return '（Meta 这次报告视频本体访问不到，不是封面问题。请核对当前授权、素材访问通路及后台原视频恢复结果；这个错误本身不证明素材永久失效）';
    }
    /* 这两条必须排在下面那条 `/video/i` 泛化分支**之前**。
       "Permissions error" 和 "Invalid parameter ... video" 都会命中 /video/i，
       排在后面就永远轮不到专用文案，用户看到的是「视频来自源户：先在目标户上传」——
       方向是对的但没说清「多语言这条路要多读一次视频对象」，也没提单语言不校验。
       2026-11-28 codex 用两条字符串复现过：
         "Permissions error"           → 命中专用文案 ✓
         "Permissions error for video" → 落到泛化文案 ✗ */
    if (/1885395/.test(t)) {
      return '（Meta 在本次多语言请求中未能解析视频，请核对各语言位视频的当前访问权限及同源恢复记录，保留原语言位和素材对应关系）';
    }
    if (/page_id|主页|promotable|page .*not/i.test(t)) return '（主页不属于目标户，换一个目标户里的主页 ID）';
    if (/pixel/i.test(t)) return '（像素不属于目标户，换目标户自己的像素）';
    /* 1487194「Permissions error」的真因不是「这个户不许把视频放进多语言创意」。
       2026-11-28 用同一个 spec、同一户（act_900000000000003）逐项隔离过：
         - 换成当前 app 读得到的视频号（GET /<视频号> 回 200）→ 200 建成
         - 表里那几个号（GET 回 100/33 Unsupported get request）→ 400 200/1487194
         - 同一个看不见的号走**单语言** video_data → 200 建成（这条不校验可见性）
       所以差别只在「多语言（asset_feed_spec.videos）这条路要多读一次视频对象」，
       读不到就报权限错。原先那句「把这条改成单语言」是错的建议：用户要的是原样复原，
       而且单语言能过恰恰说明这是多语言独有的校验，不是户的问题。 */
    if (/1487194/.test(t)) {
      return '（本次请求的视频访问通路报权限错误。公开 Graph 读取失败不代表原文件永久失效；核对后台同源恢复的回执和目标户权限后续建）';
    }
    if (/video/i.test(t)) return '（请核对本次视频读取/恢复通路及原始错误；保持各语言位对应素材，恢复后仍以实际创建和回读结果为准）';
    if (/permission|OAuth|ads_management/i.test(t)) return '（当前令牌没有 ads_management 权限，换个有权限的户/令牌）';
    if (/budget|预算/i.test(t)) return '（预算低于该币种下限，或该户有花费限制）';
    if (/3858634|已验证的广告主|verified advertiser|beneficiary|付款方|广告主/i.test(t)) {
      return '（这个地区要求声明广告主：在「广告主信息公示」里选一个该户验证过的值，或在 Ads Manager 里手动建一条同地区的广告再回来刷新）';
    }
    return '';
  }
  /* 停止开关：popup 点「停止」时置位，正在跑的系列在建下一条广告前收手，
     已经建出来的对象留在户里，系列存档仍可续建。 */
  let rebuildStop = false;

  /* 有上限的并发跑：跑满 limit 个就补一个，别把 Graph 打爆。 */
  async function mapLimit(items, limit, fn) {
    const list = items || [];
    const n = Math.max(1, Math.min(Number(limit) || 1, list.length || 1));
    let i = 0;
    const workers = [];
    const errors = [];
    for (let k = 0; k < n; k++) {
      workers.push((async function () {
        try {
          while (i < list.length) {
            const idx = i++;
            await fn(list[idx], idx);
          }
        } catch (e) { errors.push(e); }
      })());
    }
    /* 广告层和组层都等在途 worker 收尾，再把原异常交给调用方。 */
    await Promise.all(workers);
    if (errors.length) throw errors[0];
  }

  /* 目标户里现成的素材清单（视频 ID / 图片 hash）。
     跨户导入时表里的 v:xxx、hash 都是源户资产，目标户经常根本没有。
     两类分开记成功/失败/是否翻完：以前共用 ok，视频读失败连图片清单也一起不查了，
     而且 getAll 的 .partial（翻到十页还没完）被丢掉——清单不完整却说「没列出」，
     等于拿一份半截名单指控素材不存在。这里只用来提前说实话，不阻断。 */
  const mediaCache = new Map();
  /* 目标户时区偏移的缓存，键是「户 + 本轮 runId」。
     见 rebuildCampaign 里那段注释：10 个系列问 10 次同一件事没有意义。 */
  const tzCache = new Map();
  function mediaIndex(act) {
    if (mediaCache.has(act)) return mediaCache.get(act);
    const task = (async function () {
      const videos = new Set();
      const images = new Set();
      let videosOk = true;
      let imagesOk = true;
      let videosPartial = false;
      let imagesPartial = false;
      try {
        const vs = await getAll('act_' + act + '/advideos', { fields: 'id', limit: '500' }, 10);
        vs.forEach((x) => { if (x && x.id) videos.add(String(x.id)); });
        videosPartial = !!vs.partial;
      } catch (e) { videosOk = false; }
      try {
        const is = await getAll('act_' + act + '/adimages', { fields: 'hash', limit: '500' }, 10);
        is.forEach((x) => { if (x && x.hash) images.add(String(x.hash)); });
        imagesPartial = !!is.partial;
      } catch (e) { imagesOk = false; }
      return {
        videos: videos, images: images,
        videosOk: videosOk, imagesOk: imagesOk,
        videosPartial: videosPartial, imagesPartial: imagesPartial,
        /* 两边都成功才算这份清单可信；任一失败或没翻完都只是「没看全」。 */
        ok: videosOk && imagesOk
      };
    })();
    mediaCache.set(act, task);
    /* 失败不进缓存：一次网络抖动不该让整轮都拿不到清单 */
    task.then(function (r) { if (!r || !r.ok) mediaCache.delete(act); });
    return task;
  }

  /* 视频封面：解析 → 上传到目标户 → 拿到目标户自己的 image_hash。
     为什么非得绕这一圈：
     1) 目标户要的是它 adimages 里的 hash；源户表里那列 Video Thumbnail URL 基本永远是空的
        （导出器本来就不吐这一列），而 video_data 必须带 image_hash 或 image_url，
        否则就是 code 100 · subcode 1443226，报错里还不提封面两个字。
     2) FB CDN 的 uri 带签名，会过期；官方也明说 image_url 该用自有服务器地址。
        所以下载下来、传进目标户素材库、用 hash 引用，是唯一稳的走法。
     顺序：表里给的封面 URL → 视频自己的缩略图（preferred 优先）→ 都没有就记错误。 */
  const thumbCache = new Map();
  /* 解析成功后按「目标户 + 视频」记一份，**不带 URL**。
     同一个视频在两条广告里可能各填了一个封面地址（或者一条填了、一条空着），
     带 URL 做键就会把同一张视频封面往素材库里传两遍——那是实打实的垃圾图。
     表里那些地址只是「去哪儿取这张图」的线索，取到之后它就不再重要了：
     一条视频只能挂一个封面（video_data 只收一个 image_hash），复用才是对的。
     失败仍然按 URL 分开记，别让某条坏地址连累另一条能用的地址。 */
  const hashCache = new Map();
  /* 「这个视频随便哪张封面成功过」——只给表里没填地址的请求当兜底，见 resolveVideoThumbnail。 */
  const anyHashCache = new Map();
  /* 2.7.29：封面缓存的键要带上「这张封面是从哪来的」。
     原来只按「户 + 视频号」记，于是同一个视频在两条广告里各填了一个封面地址时，
     后建的那条直接拿走第一条的 hash —— 表里明明写着两张不同的图，
     建出来却是同一张（codex 第 5 条）。用户口径：同一视频可以带不同封面，各行政各的。
     反过来，「地址写的一样」仍然要复用：否则同一张图会被传进素材库好几份，
     那是实打实的垃圾图，而且每条广告都要多等一次上传。
     空地址（表里没填）单独一格 ''，它不参与「不同地址」的区分，见 resolveVideoThumbnail。 */
  function hashKey(act, videoId, url) {
    return act + '|' + String(videoId) + '|' + String(url == null ? '' : url).trim();
  }
  /* 「这个视频」这一层的键：探活缓存、封面代数、清缓存都按它。
     它们本来就不该因为换了封面地址而分成两份（视频本体只有一个）。 */
  function videoKey(act, videoId) {
    return act + '|' + String(videoId);
  }
  /* 视频本体能不能读 —— 「读不到」和「没有缩略图」是两件完全不同的事，
     报错必须分开，否则用户会一直以为是封面图的问题。
     2026-11-25 实测（act_900000000000001，真令牌）：
       · 目标户自己的视频 937926055941325 + 随便一张 image_hash → 创意 200 建成；
       · 源户的视频 4632157540447057 拿到目标户 + 同一张图  → 创意 200 建成（跨户也能用）；
       · 表里那个 29561700333424674 + 同一张图              → 400 code 100 · subcode 2013004
         「广告创意中的视频无效：视频编号 … 可能不是视频的编号，或者你没有查看权限」。
     结论：image_hash 从来不是问题（随便给一张都行），**视频 ID 本身访问不到才是死的**，
     给什么封面都救不回来。所以先探活，探不通就别再去下载/上传封面、更别发建创意那条请求。 */
  /* 「这枚视频当前授权读不到」在 Meta 那边是有明确措辞的：
     code 100 + subcode 33（对象不存在或没有权限）、或建创意时报的 2013004
     （广告创意中的视频无效）。只有这两种才算「判死」。
     其它全都不算：网络失败、超时、空正文、令牌失效、配额用完、账户封锁——
     它们是「这次没问出来」，不是「这枚不能用」。
     原来所有异常都折成同一句话，一次网络抖动就会让一整条广告被剪掉，
     用户看到「视频读不到」而视频其实好好的（codex 指出来的）。 */
  /* 多语言创意（asset_feed_spec + optimization_type=LANGUAGE）在**建广告**这一步会被 Meta
     要求绑定 IG 业务账户：code 100 · subcode 1772103
     「请选择代表你的 Instagram 业务的 Instagram 账户或 Facebook 公共主页」。
     2026-11-26 实测（act_900000000000017）：同一个 body，创意建得成（200），
     广告建不成（400 · 1772103）；把创意换成单语言 object_story_spec.video_data 就 200。
     当时手上 100 个户一个 IG 业务账户都没有（adaccounts/instagram_accounts 全空），
     所以多语言在现有户上结构性走不通——这不是表的问题，也不是代码写错。 */
  /* 表里挂的 Instagram 身份在这个户上不合法。
     判词是 (#100) Param instagram_user_id must be a valid Instagram account id，
     **没有 error_subcode**，所以 needsIgAccount（专认 1772103）接不住，
     原来这条会一路穿到 createCreative 的 notes 里，被当成「试试别的写法」。
     降级链里「去掉 Instagram 绑定」本来能救，但它排在第四位——
     前面三档带着同一个坏号，必然同样被拒，一条广告白打三趟请求。

     2026-11-28 字段名换代：旧名 instagram_actor_id 现在一律回
     `(#100) Param instagram_actor_id must be a valid Instagram account id`，
     就算传的是完全有效的号也一样；新名 instagram_user_id 才认。
     实测 act_900000000000002 / page 100000000000001：
       旧号 39532947916349432（表里 w3 那种，Meta 已废弃）→ 400 · 100
       新号 17841449569326273（该主页配对的新号）        → 200
       不传                                              → 200
     所以这个正则两个字段名都要认——旧名留着是因为老版本 Graph 还会这么报。 */
  function isBadInstagram(e) {
    const d = (e && e.detail) || {};
    if (Number(d.code) !== 100) return false;
    return /instagram_(?:actor|user)_id[^]*?valid Instagram account/i
      .test(String((d && d.message) || (e && e.message) || ''));
  }
  function needsIgAccount(e) {
    const d = (e && e.detail) || {};
    return Number(d.code) === 100 && Number(d.error_subcode) === 1772103;
  }
  /* 号是真的、但跟这条广告的主页配不上：code 200 · subcode 1815202
     「公共主页未与任何 Instagram 账户绑定，此 Instagram 账户也不是公共主页的 Instagram 映射账户」。
     2026-11-28 实测：w2 的 Instagram Account ID (New)=17841465433041594，
     主页 100000000000001 属于另一个 IG，36 条全挂这个码。
     它跟 isBadInstagram 是两回事：那个是号本身不合法（写错了/旧号），
     这个是号合法但绑在别的主页上——降级方式一样（去掉 IG 重新发），文案不一样。 */
  function igPageMismatch(e) {
    const d = (e && e.detail) || {};
    const sc = Number(d.error_subcode);
    if (sc === 1815202) return true;
    return /公共主页未与任何 Instagram 账户绑定|not.*Instagram.*mapped|Instagram.*mapped account/i
      .test(String((d && d.message) || (e && e.message) || ''));
  }
  function videoDenied(e) {
    const d = (e && e.detail) || {};
    const c = Number(d.code);
    const sc = Number(d.error_subcode);
    if (sc === 33 || sc === 2013004) return true;
    return c === 100 && (sc === 33 || sc === 2013004);
  }
  const videoAliveCache = new Map();
  /* 三态：ok / denied / unknown。
       ok      —— 读到了 id，这枚能用
       denied  —— Meta 明确说读不到，用它建的广告必然失败
       unknown —— 这次没问出来（网络/超时/空正文/令牌/配额/封锁），下结论不成立 */
  async function videoAlive(act, videoId, runId) {
    const key = videoKey(act, videoId);
    if (videoAliveCache.has(key)) return videoAliveCache.get(key);
    let r = { ok: false, state: 'unknown', why: '' };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const one = await api(String(videoId), { qs: { fields: 'id' }, act: act, runId: runId });
        if (one && one.id) { r = { ok: true, state: 'ok', why: '' }; break; }
        r = { ok: false, state: 'unknown', why: '接口回了空正文（不知道是真没有，还是这一次没拿到）' };
      } catch (e) {
        if (videoDenied(e)) { r = { ok: false, state: 'denied', why: errText(e), detail: e.detail || null }; break; }
        r = { ok: false, state: 'unknown', why: errText(e) };
      }
      /* 没问出来就再问一次：单次抖动不值得判死一条广告。 */
      if (attempt === 0) await sleep(300);
    }
    /* 只缓存确定的结论。unknown 不缓存——建到那条广告时再问一遍，
       也许网络已经好了；缓存住等于把一次抖动变成整轮的黑名单。 */
    if (r.ok || r.state === 'denied') videoAliveCache.set(key, r);
    return r;
  }
  /* 一条广告上的视频到底能不能用——不能就试着换 Permalink 里那枚。
     返回 { ok, state, why, vid, swapped }：
       ok:true  —— 有能用的视频（swapped 表示刚把表里那个错号换成了 Permalink 的）
       state:'denied' —— 主列和 Permalink 两条都读不到，这条广告确实建不了
       state:'unknown' —— 这次没问出来，别判死

     为什么要有这一层（2026-11-26 实测）：
     这批导出的表「Video ID」列写的是 v:29561700333424674 这种，30 个拿去找 Meta
     全部回 code 100 · subcode 33；同一行 Permalink 尾巴上的视频号 30 个全部能读到，
     用它建创意实测 200 建成。也就是导出器写错了列，不是权限问题。
     以前只查主列，于是每一条广告都被判「视频读不到」跳过，一条都没建出来。 */
  /* ---------------- 建完回读验货 ----------------
     POST 返回 200 只代表 Meta 收下了这条广告，不代表它能跑。
     2026-11-27 用户截图抓到：面板说「系列 3/3 · 广告 45/45 · 全部成功」，
     Ads Manager 里 45 条全是「未投放」，逐条回读是 effective_status=WITH_ISSUES
     + issues_info「广告创意中的视频无效（2013004）」+ error_type=HARD_ERROR。
     也就是说「建成 45/45」这句话在当时是骗人的——建出来了，但一条都跑不了。

     所以建完必须自己回读一次，把带硬错的如实报出来。批量用 filtering IN
     （实测有效，一次最多 50 个 id），45 条就是一条 HTTP，代价可以接受。

     为什么它会影响 complete：面板勾着「建完把系列也开启」时，complete 为真就会去
     激活系列。一批跑不了的广告被自动开启，比不开启糟得多——所以这里一旦发现硬错，
     就不让 complete 成立，让人自己看一眼再决定。 */
  async function verifyBuiltAds(act, out, runId) {
    const built = (out.ads || []).filter(function (a) { return a && a.ok && a.id; });
    if (!built.length) return;
    const nameOf = {};
    built.forEach(function (a) { nameOf[String(a.id)] = a.name || ''; });
    const ids = Array.from(new Set(built.map(function (a) { return String(a.id); })));
    const items = [];
    const codes = {};
    let seen = 0;
    const seenIds = new Set();
    let note = '';
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      let rows = [];
      try {
        const got = await api('act_' + act + '/ads', {
          qs: {
            fields: 'id,effective_status,issues_info',
            filtering: j([{ field: 'id', operator: 'IN', value: chunk }]),
            limit: '100',
          },
          act: act, runId: runId,
        });
        rows = Array.isArray(got && got.data) ? got.data : [];
      } catch (e) {
        /* 保留前面批次的 seen / codes / items；本批没验过，继续验剩余批次。 */
        note += (note ? '；' : '') + '建完回读没成功（' + errText(e) + '），这一批广告有没有问题没验过。';
        continue;
      }
      rows.forEach(function (r0) {
        const id = String((r0 && r0.id) || '');
        /* 只算本批请求过的唯一 ID，重复行和无关行都不能抵消漏回。 */
        if (chunk.indexOf(id) < 0 || seenIds.has(id)) return;
        seenIds.add(id); seen++;
        const eff = String((r0 && r0.effective_status) || '');
        const issues = (r0 && r0.issues_info) || [];
        if (eff !== 'WITH_ISSUES' && eff !== 'DISAPPROVED') return;
        const it = issues[0] || {};
        const code = Number(it.error_code) || 0;
        codes[code] = (codes[code] || 0) + 1;
        if (items.length < 200) {
          items.push({
            id: String((r0 && r0.id) || ''),
            name: nameOf[String((r0 && r0.id) || '')] || '',
            effective: eff,
            code: code,
            hard: String(it.error_type || '') === 'HARD_ERROR',
            summary: String(it.error_summary || it.error_message || '').slice(0, 160),
          });
        }
      });
    }
    const badAll = Object.keys(codes).reduce(function (n, k) { return n + codes[k]; }, 0);
    out.verify = { checked: seen, expect: ids.length, bad: badAll, codes: codes, items: items };
    const missing = ids.length - seen;
    if (missing || note) {
      out.verify.partial = true;
      out.verify.missing = missing;
      if (note) out.verify.note = note;
      out.warnings = out.warnings || [];
      out.warnings.push('建完回读有 ' + missing + ' 条没验到，这一轮不算按计划完成，也不会自动开启投放。');
    }
    if (!badAll) return;
    /* 按错误码说话，不按条数堆一坨。2023004 这类是能给出下一步的，其它只报原文。 */
    const parts = Object.keys(codes).map(function (k) {
      const n = codes[k];
      const one = items.filter(function (x) { return String(x.code) === String(k); })[0] || {};
      const why = String(k) === '2013004'
        ? '视频本体访问不到（不是封面问题）'
        : (one.summary || ('错误码 ' + k));
      return n + ' 条 ' + why;
    });
    const head = items.slice(0, 3).map(function (x) {
      return '「' + (x.name || x.id) + '」';
    }).join('、');
    out.warnings = out.warnings || [];
    out.warnings.push('建成 ' + ids.length + ' 条，但回读发现 ' + badAll + ' 条 Meta 标了硬错：'
      + parts.join('；') + '（' + head + (badAll > 3 ? ' 等' : '') + '）。'
      + '这是「建出来了但跑不了」，不是「建成」——'
      + '所以这一轮不算按计划完成，也不会自动开启投放。'
      + (codes[2013004]
        ? '这些是 Meta 本次回读的实际错误。请核对当前授权与视频读取通路、后台同源恢复记录，再单独续建这几条；'
          + '读取失败不代表原素材永久失效，Permalink 和后台恢复各自保留来源证据；'
        : '')
      + '其余广告不受影响，去 Ads Manager 按这几条的名字筛一下就能看到。');
  }

  async function resolveVideo(ad, act, runId) {
    const ids = adVideoIds(ad);
    const main = String((ad && ad.videoId) || '');
    const recoveries = [];
    let swapped = false;
    let failure = null;
    for (const vid of ids) {
      const r = await videoAlive(act, vid, runId);
      if (r.ok) continue;
      if (r.state === 'unknown') {
        failure = failure || Object.assign({}, r, { vid: vid });
        continue;
      }
      /* Permalink 只对应本行主视频，不得拿它替换另一语言的不同素材。 */
      const alt = vid === main ? adVideoAlt(ad) : '';
      if (alt && alt !== vid) {
        const ra = await videoAlive(act, alt, runId);
        if (ra.ok) { swapVideoId(ad, vid, alt); swapped = true; continue; }
        if (ra.state === 'unknown') {
          failure = failure || Object.assign({}, ra, { vid: vid });
          continue;
        }
      }
      if ((typeof rebuildStop !== 'undefined' && rebuildStop) || (runId && typeof STOP !== 'undefined' && STOP[runId])) {
        const e = new Error('视频恢复已停止，可续建'); e.code = 'STOPPED'; e.videoRecoveries = recoveries; throw e;
      }
      /* 后台拥有 singleflight、持久证据及未知上传闸；这里不另做ID映射缓存。 */
      let recovered;
      try {
        recovered = await sendToBackground({ __m: 'm06', type: 'recoverVideo', act: act,
          videoId: vid, runId: runId, filename: ad.videoFileName || '' }, 300000);
      } catch (cause) {
        recovered = { ok: false, code: 'RESULT_UNKNOWN', error: '视频恢复响应丢失，上传结果待核对' };
      }
      if (!recovered || !recovered.ok) {
        const rawCode = (recovered && recovered.code) || 'RESULT_UNKNOWN';
        const code = ['TIMEOUT', 'NETWORK', 'NO_BG', 'BAD_RESPONSE'].indexOf(rawCode) >= 0 ? 'RESULT_UNKNOWN' : rawCode;
        if (code !== 'VIDEO_RECOVERY_UNAVAILABLE') {
          const e = new Error((recovered && recovered.error) || '视频恢复结果待核对');
          e.code = code; e.videoRecovery = true; e.detail = (recovered && recovered.detail) || null;
          e.videoRecoveries = recoveries; throw e;
        }
        if (!failure || failure.state !== 'denied') failure = Object.assign({}, r, { vid: vid, recoveryCode: code });
        continue;
      }
      /* ID必须是原始十进制字符串，数字会有精度丢失；同源是替换的硬前提。 */
      if (recovered.sourceVideoId !== vid || typeof recovered.videoId !== 'string'
        || !/^[1-9]\d{4,29}$/.test(recovered.videoId) || recovered.videoId === vid) {
        const e = new Error('后台视频恢复回执的来源或新视频号不匹配，未采纳');
        e.code = 'VIDEO_RECOVERY_INVALID'; e.videoRecovery = true; e.videoRecoveries = recoveries; throw e;
      }
      swapVideoId(ad, vid, recovered.videoId, true);
      (ad.recoveredVideoSources || (ad.recoveredVideoSources = {}))[recovered.videoId] = vid;
      videoAliveCache.set(videoKey(act, recovered.videoId), { ok: true, state: 'ok', why: '' });
      /* 白名单证据；不复制后台额外字段，尤其是签名地址或令牌。
         2026-11-29 起 via 说明走的是哪条路：'file_url' 是让 Meta 自己按直链拉
         （快，但字节不经我们手，没有 sha256），'bytes' 是下载后上传原始字节（有 sha256）。 */
      recoveries.push({ sourceVideoId: vid, videoId: recovered.videoId,
        via: recovered.via === 'bytes' ? 'bytes' : 'file_url',
        sha256: /^[a-f0-9]{64}$/i.test(String(recovered.sha256 || '')) ? recovered.sha256 : '',
        bytes: Number.isSafeInteger(recovered.bytes) && recovered.bytes > 0 ? recovered.bytes : 0,
        title: String(recovered.title || '').replace(/https?:\/\/\S+|(?:access_token|token)\s*[:=]\s*\S+/gi, '[redacted]'),
        assetId: /^\d+$/.test(String(recovered.assetId || '')) ? String(recovered.assetId) : '',
        reused: recovered.reused === true });
    }
    if (failure) return Object.assign({}, failure, { recoveries: recoveries, swapped: swapped });
    return { ok: true, state: 'ok', why: '', vid: String((ad && ad.videoId) || ids[0] || ''),
      swapped: swapped, recoveries: recoveries };
  }
  function adVideoIds(ad) {
    const ids = new Set();
    if (!ad) return [];
    if (ad.videoId) ids.add(String(ad.videoId));
    (ad.languages || []).forEach(function (l) {
      if (l && l.videoId) ids.add(String(l.videoId));
    });
    return Array.from(ids);
  }
  /* 备用的视频号：Permalink 尾巴上那个（见 06/plan.js 的 permalinkVideoId）。
     2026-11-26 实测这批表的「Video ID」列写错了——30 个全部 code 100 · subcode 33，
     而同一行 Permalink 里的视频号 30 个全部能读到，拿它建创意真回了 200。
     所以主列问不通时用这个顶上，别让整批广告白死。
     只有跟主列不同才有意义（相同就是同一枚，没必要再问一遍）。 */
  function adVideoAlt(ad) {
    const a = String((ad && ad.videoIdAlt) || '');
    if (!a) return '';
    if (a === String((ad && ad.videoId) || '')) return '';
    return a;
  }
  /* 把这条广告上所有等于 from 的视频号换成 to：主列那个 ID 错了的时候，
     语言位里那一列也是同一列读出来的，一样是错的——只改广告级会留下一半旧值，
     prepareVideoThumbnails 还会拿着旧号去解析封面，白跑一轮再报「封面拿不到」。 */
  function swapVideoId(ad, from, to, sameSource) {
    const f = String(from || '');
    const t = String(to || '');
    if (!ad || !f || !t || f === t) return false;
    let hit = false;
    if (String(ad.videoId || '') === f) { ad.videoId = t; hit = true; }
    (ad.languages || []).forEach(function (l) {
      if (l && String(l.videoId || '') === f) { l.videoId = t; hit = true; }
    });
    if (hit) {
      /* 封面是按「视频号 [+ 地址]」缓存的，换了号就得把旧号所有格子清掉，
         否则会拿 uid 不同但 key 还在的旧 hash 挂到新视频上。
         2.7.29 起同一视频会有多个「视频号|地址」格，所以按前缀删。 */
      try {
        if (ad.thumbHashes) {
          Object.keys(ad.thumbHashes).forEach(function (k) {
            if (k !== f && k.indexOf(f + '|') !== 0) return;
            if (sameSource) ad.thumbHashes[t + k.slice(f.length)] = ad.thumbHashes[k];
            delete ad.thumbHashes[k];
          });
        }
      } catch (e) { }
      try {
        if (ad.thumbErrors) {
          delete ad.thumbErrors[f];
          Object.keys(ad.thumbErrors).forEach(function (k) { if (k.indexOf(f + '|') === 0) delete ad.thumbErrors[k]; });
        }
      } catch (e) { }
    }
    return hit;
  }
  /* 解析结果与在途请求按「户 + 视频 + 表内地址」认（2.7.29）。
     地址不一样就是两张不同的图——表里写着两张，建出来就该是两张；
     地址一样才复用，否则同一张图会被传进素材库好几份。 */
  function thumbKey(act, videoId, url) {
    return act + '|' + String(videoId) + '|' + String(url || '');
  }
  /* 正在往素材库传的那一次上传，按「户 + 视频 + 地址」认（2.7.29）。
     没有这一层的话：同一张封面、两条广告同时开跑（并发 2），
     两边都查不到 hashCache（谁还没传完），于是各自下载、各自上传——
     素材库里就多出一张一模一样的垃圾图。
     不同地址各有各的在途，那是两张不同的图，不该互相等。 */
  const uploadInFlight = new Map();
  /* 清缓存时记一笔「这次是第几代」。
     在途的旧请求可能比 clearThumbCache 晚回来，不能让它的旧 hash 又被写回缓存，
     否则重取封面就白清了一遍。 */
  const thumbGen = new Map();
  function thumbGeneration(act, videoId) {
    return thumbGen.get(videoKey(act, videoId)) || 0;
  }
  async function uploadImage(act, bytes, name, runId) {
    const js = await api('act_' + act + '/adimages', {
      method: 'POST',
      body: { bytes: bytes, name: name },
      runId: runId,
      timeout: 60000
    });
    /* 响应形状是 { images: { "<文件名>": { hash, url } } }，
       文件名是服务端回填的，认不出来，取第一个带 hash 的就行。 */
    const images = js && js.images;
    if (images && typeof images === 'object') {
      const keys = Object.keys(images);
      for (let i = 0; i < keys.length; i++) {
        const hit = images[keys[i]];
        if (hit && hit.hash) return String(hit.hash);
      }
    }
    throw new Error('封面传进素材库后没拿到 image hash');
  }
  async function downloadImage(url) {
    /* 下载必须放后台：内容脚本的 fetch 受页面 CORS 约束，打 CDN 会直接 Failed to fetch。
       后台有 host 权限，还能顺手把签名 URL 从错误文案里抹掉。 */
    const r = await sendToBackground({ __m: 'm06', type: 'imageBytes', url: url }, 30000);
    if (!r || !r.ok) throw new Error((r && (r.error || r.code)) || '下载失败');
    if (!r.bytes) throw new Error('下载回来的图片是空的');
    return r.bytes;
  }
  async function resolveVideoThumbnail(act, videoId, suppliedUrl, runId, fallbackHash, preferOriginal) {
    /* 已经解析过这条视频就不再走一遍：同一个视频挂两个不同的表内地址，
       第二次直接复用第一次拿到的 hash，不会往素材库再传一张。 */
    const urlIn = String(suppliedUrl == null ? '' : suppliedUrl).trim();
    const hkey = hashKey(act, videoId, urlIn);
    /* 表里没填封面地址时，允许借用「同一个视频、别的地址」已经解析出来的 hash：
       那种情况下它本来就要去问视频自己的缩略图，多半问不到（跨户视频 100/33），
       硬走一遍等于白白多失败一次，还可能让这条广告因为「没封面」建不成。
       而表里**明确写了另一个地址**时不许借用——那是用户要的另一张图。 */
    const anyKey = videoKey(act, videoId);
    /* 并发时先看有没有人在传这条视频的封面：有就等它，别再传第二张。
       但它失败时不能连累我——它可能只是自己那个地址坏了，
       所以等完还要落到下面用自己的地址再试一次。 */
    for (;;) {
      if (hashCache.has(hkey)) return hashCache.get(hkey);
      if (!urlIn && anyHashCache.has(anyKey)) return anyHashCache.get(anyKey);
      const lead = uploadInFlight.get(hkey) || (!urlIn ? uploadInFlight.get(anyKey) : null);
      if (!lead) break;
      try {
        return await lead;
      } catch (e) {
        if (uploadInFlight.get(hkey) === lead) uploadInFlight.delete(hkey);
        if (uploadInFlight.get(anyKey) === lead) uploadInFlight.delete(anyKey);
      }
    }
    const gen = thumbGeneration(act, videoId);
    const key = thumbKey(act, videoId, urlIn);
    if (thumbCache.has(key)) return thumbCache.get(key);
    const task = (async function () {
      const tried = [];
      const coverName = 'cover-' + videoId + '.jpg';
      /* 2.7.13：这里原来在「问不到视频」时直接抛错（VIDEO_UNREADABLE），
         把这条广告判死在封面这一步。2.7.12 已经把建广告那里的同一判据撤了，
         这一处漏了——于是 2.7.12 之后批量照样全灭，报错还指向封面。
         现在不问了：素材库共享进来的视频常常 GET 不到、建创意却能用
         （2026-11-26 实测：5ZZZ.xlsx 的 24 个视频 GET 全 100/33，
         拿其中一个带 image_hash 建创意直接 200）。
         真不能用的话，Meta 会回 2013004，那才是能下结论的证据。 */
      const url = String(suppliedUrl || '');
      if (url) {
        try {
          const bytes = await downloadImage(url);
          return await uploadImage(act, bytes, coverName, runId);
        } catch (e) {
          tried.push('表里那列封面地址用不了（' + ((e && e.message) || e) + '）');
        }
      }
      const tryVideoThumbnails = async function () {
      let list = [];
      try {
        const js = await api(videoId + '/thumbnails', { qs: { fields: 'uri,is_preferred' }, runId: runId });
        list = (js && js.data) || [];
      } catch (e) {
        tried.push('读不到视频 ' + videoId + ' 的缩略图（' + errText(e) + '）');
      }
      const ordered = list.filter((x) => x && x.uri)
        .sort((a, b) => (b.is_preferred ? 1 : 0) - (a.is_preferred ? 1 : 0));
      for (let i = 0; i < ordered.length; i++) {
        try {
          const bytes = await downloadImage(ordered[i].uri);
          return await uploadImage(act, bytes, coverName, runId);
        } catch (e) {
          tried.push('缩略图取不下来（' + ((e && e.message) || e) + '）');
        }
      }
        return '';
      };
      if (!preferOriginal) {
        const picked = await tryVideoThumbnails();
        if (picked) return picked;
      }
      /* 2.7.13：缩略图这条路走不通时，退一步用表里 `Image Hash` 那一列。
         它是图片内容的 md5，同一张图在不同户里 hash 一样（2026-11-26 实测：
         源户传上来的封面和目标户里已有的那张 hash 完全一致）。
         所以只要目标户里已经有这张图，直接把 hash 发出去就能建。
         先查一次「目标户有没有这张图」再决定：没有的话发出去只会换回
         2446386「找不到图片」，不如老实报错。 */
      /* 2.7.33：这里原来写 `(fallbackHash && fallbackHash.hash) || fallbackHash || ''`。
         prepareVideoThumbnails 传进来的是对象 {hash, owner}，一旦 hash 是空串，
         就会落到 fallbackHash 这个对象本身上，String() 之后得到 "[object Object]"
         —— 一个非空的假 hash。以前它只让「查目标户有没有这张图」白查一次，
         随后就走不到任何分支、照样报错，所以没人发现；
         加上「裸 md5 直接放行」之后，它会被真的当成 hash 交上去。 */
      const fb = String(
        (fallbackHash && fallbackHash.hash)
        || (typeof fallbackHash === 'string' ? fallbackHash : '')
        || ''
      ).trim();
      const owner = String((fallbackHash && fallbackHash.owner) || '');
      if (fb) {
        try {
          const got = await api('act_' + act + '/adimages', {
            qs: { hashes: JSON.stringify([fb]), fields: 'hash' }, act: act, runId: runId,
          });
          const hit = ((got && got.data) || []).some(function (x) { return x && String(x.hash) === fb; });
          if (hit) return fb;
        } catch (e) {
          tried.push('查表里 Image Hash 在不在目标户时失败（' + errText(e) + '）');
        }
        /* 目标户没有就去源户捡：hash 前缀那个广告户就是它最初上传的地方。
           实测（2026-11-26）5ZZZ.xlsx 的 24 张封面在
           act_900000000000001 里 24/24 全有，在 act_900000000000010 里 0/24——
           同一份表、两个户，一个能建一个全灭，差的就是这张图在不在。 */
        if (owner && owner !== String(act)) {
          try {
            const src = await api('act_' + owner + '/adimages', {
              qs: { hashes: JSON.stringify([fb]), fields: 'hash,url' }, act: act, runId: runId,
            });
            const row = ((src && src.data) || []).filter(function (x) { return x && x.url; })[0];
            if (row) {
              const bytes = await downloadImage(String(row.url));
              const nh = await uploadImage(act, bytes, coverName, runId);
              if (nh) return nh;
            } else {
              tried.push('表里 Image Hash 那张图在源户 ' + owner + ' 里也查不到地址');
            }
          } catch (e) {
            tried.push('从源户 ' + owner + ' 捡回封面失败（' + errText(e) + '）');
          }
        } else if (!owner) {
          /* 2026-11-28：表里 Image Hash 没带源户前缀（就是一条裸 md5）时，
             以前直接放弃并往 tried 里记一句「表里也没写它从哪个户导出的」。
             但那个前缀本来只是「去哪儿捞图」的线索，不是 hash 的组成部分——
             真机（2026-11-28）测过：把裸 md5 直接当 video_data.image_hash 发给
             一个从没见过这张图的目标户，Meta 照样认，创意 200。
             所以这里不再拦：把 hash 交上去，让 Meta 回话。
             它要是真不认，会回 2446386「你选择的图片不可用」，那时错误里带上
             hash 和视频号，用户能直接看到是哪一张图对不上。 */
          return fb;
        }
      }
      if (preferOriginal) {
        const picked = await tryVideoThumbnails();
        if (picked) return picked;
      }
      if (!tried.length) tried.push('视频 ' + videoId + ' 没有可用的缩略图');
      throw new Error(tried.join('；'));
    })();
    /* 成功的结果按「户 + 视频」长期记住；失败不留在缓存里——
       整轮跑 500 条时第一次抖动不该让后面全挂。
       写成「同一条 promise 链」，别在 task 外面再挂一个 .then：
       那个派生 promise 没人接，task 一被拒就变成未处理的 rejection。
       gen 用来认出「这是清缓存之前发出的那次请求」：它回来晚了就别写缓存，
       否则重取封面拿到的旧 hash 又被塞回去，等于白清。 */
    const guarded = task.then(function (hash) {
      if (thumbGeneration(act, videoId) === gen) {
        hashCache.set(hkey, hash);
        /* 记一份「这个视频随便哪张封面成功过」。只给没写地址的请求用，
           写了不同地址的请求读的是自己那一格。 */
        if (!anyHashCache.has(anyKey) || urlIn) anyHashCache.set(anyKey, hash);
      }
      return hash;
    }, function (e) {
      if (thumbCache.get(key) === guarded) thumbCache.delete(key);
      if (thumbGeneration(act, videoId) === gen) hashCache.delete(hkey);
      throw e;
    });
    thumbCache.set(key, guarded);
    /* 同一条视频、同一个地址同时只留一次在途上传：后来的请求等这一次。
       不同地址各等各的——那是两张不同的图。没写地址的请求额外挂一个视频级在途，
       好让它不去跟别人抢着下载同一张。 */
    const inflightKeys = urlIn ? [hkey] : [hkey, anyKey];
    inflightKeys.forEach(function (k) {
      if (uploadInFlight.has(k)) return;
      uploadInFlight.set(k, guarded);
      const done = function () {
        if (uploadInFlight.get(k) === guarded) uploadInFlight.delete(k);
      };
      guarded.then(done, done);
    });
    return guarded;
  }
  /* 一条广告的每个语言位可能挂不同视频。建创意前一次性解析完，
     结果挂在 ad.thumbHashes / ad.thumbErrors 上——creativeAttempts 的每一档都从那里取，才会跟着走。 */
  /* covers 是这条系列存档里的 { 视频ID: 目标户的 image_hash }。
     页面一刷新 ad.thumbHashes 就没了（plan 每次从表重新 build），
     没有这一份的话每次续建都要把所有封面重新下载、重新往素材库传一遍。
     解析成功后由调用方落进存档，续建直接拿。 */
  async function prepareVideoThumbnails(ad, act, runId, covers) {
    if (!ad) return;
    const store = covers || null;
    /* 2.7.29：键从「视频号」改成「视频号 + 表里那个封面地址」。
       同一个视频在两条广告里各填一张不同的封面，这是合法的（用户口径 A），
       按视频号合并就会让第二条静默套用第一条的图（codex 第 5 条）。
       地址相同仍然合并：同一张图不该被传进素材库两遍。 */
    const byId = new Map();
    const push = function (vid, url, hash, owner) {
      const s = String(vid || '');
      if (!s) return;
      const u = String(url == null ? '' : url).trim();
      const k = s + '|' + u;
      /* 每个「视频 + 地址」记两样：表里给的封面地址，和表里 `Image Hash` 那一列。
         hash 是缩略图那条路走不通时的兜底（2.7.13），所以按视频号分开收，
         不能拿广告级那一个值糊弄所有语言位。 */
      const cur = byId.get(k) || { vid: s, url: u, hash: '', owner: '' };
      byId.set(k, {
        vid: s,
        url: cur.url,
        hash: cur.hash || String(hash || ''),
        owner: cur.owner || String(owner || ''),
      });
    };
    if (ad.videoId) push(ad.videoId, ad.thumbnailUrl, ad.imageHash, ad.imageOwner);
    (ad.languages || []).forEach(function (l) {
      if (!l || !l.videoId) return;
      const vid = String(l.videoId);
      /* 只有当这一位用的就是广告级主视频时，才继承广告级的封面地址。
         换了一条视频还借主视频的封面，等于把别人的封面挂到这条视频上——
         hash 一旦解析成功，withHashCovers 就会把这张错图写进 video_data。 */
      const url = l.thumbnailUrl
        || (vid === String(ad.videoId || '') ? ad.thumbnailUrl : '');
      push(vid, url, l.imageHash || ad.imageHash, ad.imageOwner);
    });
    if (!byId.size) return;
    const hashes = ad.thumbHashes || (ad.thumbHashes = {});
    const errors = ad.thumbErrors || (ad.thumbErrors = {});
    /* 封面 4 路并发。
       原来只有 2 路，而 B555-1 有 30 个视频、10 个系列各要一轮封面：
       每个视频的封面最多要试 4 条路（表里 URL 下载 → {id}/thumbnails →
       目标户 image_hash → 回源户捞图），2 路等于把 30 个视频排成 15 波。
       2026-11-27 实测单次下载 293~452KB、单次上传 500~900ms，
       4 路是「够快又不至于让后台 imageBytes 队列堵住」的折中；
       再往上加收益很小——真正的瓶颈是下载本身，不是排队。 */
    await mapLimit(Array.from(byId.keys()), 4, async function (slotKey) {
      const slot = byId.get(slotKey) || {};
      const vid = String(slot.vid || '');
      if (!vid) return;
      const u = String(slot.url || '');
      /* 格名只有一个：表里没填地址 → 裸视频号；填了 → 「视频号|地址」。
         两格都写会让存档里凭空多一份重复记录，也看不出哪张是哪张。 */
      const cell = u ? vid + '|' + u : vid;
      const put = function (hash) {
        hashes[cell] = hash;
        if (store) store[cell] = hash;
        delete errors[cell];
      };
      const fail = function (msg) {
        errors[cell] = msg;
      };
      /* 存档里记着这条视频这一格已经传过、hash 也拿到了，就不用再问一遍网络。
         这是 P2-4 的后半段：只省掉「广告已建成」那一层的重复上传还不够，
         页面刷新 / 停止后续建都会重走 prepare，没有这一步就是每轮都重传。 */
      const sourceVid = ad.recoveredVideoSources && ad.recoveredVideoSources[vid];
      const sourceCell = sourceVid ? sourceVid + (u ? '|' + u : '') : '';
      if (hashes[cell] || (sourceCell && store && store[sourceCell])) {
        put(String(hashes[cell] || store[sourceCell])); return;
      }
      if (store && store[cell]) {
        put(String(store[cell]));
        return;
      }
      for (;;) {
        const gen = thumbGeneration(act, vid);
        try {
          const hash = await resolveVideoThumbnail(act, vid, u, runId, { hash: slot.hash, owner: slot.owner }, !!sourceVid);
          /* 重取可能发生在上传期间。过期结果也不能写进广告和续建存档。 */
          if (thumbGeneration(act, vid) !== gen) continue;
          put(hash);
        } catch (e) {
          if (thumbGeneration(act, vid) !== gen) continue;
          fail((e && e.message) || String(e));
        }
        return;
      }
    });
  }
  /* 封面 hash 被 Meta 判不认（1443226）时，唯一有意义的动作是重取一次：
     可能是刚才那张图传坏了，也可能是缓存里存着上一次跑留下的旧 hash。
     先把这条广告相关视频的缓存清掉，再让 prepareVideoThumbnails 重新走一遍。 */
  function clearThumbCache(ad, act, covers) {
    if (!ad) return;
    const ids = new Set();
    if (ad.videoId) ids.add(String(ad.videoId));
    (ad.languages || []).forEach(function (l) { if (l && l.videoId) ids.add(String(l.videoId)); });
    ids.forEach(function (vid) {
      /* 同一个视频可能用过多个封面地址，按「户 + 视频」清掉全部地址。 */
      const head = act + '|' + String(vid) + '|';
      for (const k of thumbCache.keys()) {
        if (k.startsWith(head)) thumbCache.delete(k);
      }
      /* 成功缓存也要清：重取封面的意义就是「这次拿到的可能不一样」，
         留着旧 hash 等于第二轮还是发同一个值。2.7.29 起缓存按地址分格，
         所以这里是按视频前缀把所有地址格一起清掉。 */
      for (const k of hashCache.keys()) {
        if (k.startsWith(head)) hashCache.delete(k);
      }
      anyHashCache.delete(videoKey(act, vid));
      /* 正在传的那次也别再让别人等它：它带的是旧结论。
         同时把代数加一，让它晚回来时认得出自己已经过期。 */
      for (const k of Array.from(uploadInFlight.keys())) {
        if (k === head || k.startsWith(head)) uploadInFlight.delete(k);
      }
      thumbGen.set(videoKey(act, vid), thumbGeneration(act, vid) + 1);
      /* 存档里那份也要清，否则重取完了下一轮续建又从存档里捞回同一个旧 hash。 */
      if (covers) {
        delete covers[vid];
        Object.keys(covers).forEach(function (k) {
          if (k.indexOf(String(vid) + '|') === 0) delete covers[k];
        });
      }
      /* 广告上那份也一样：2.7.29 起可能是「视频号|地址」，按前缀一起清。 */
      if (ad.thumbHashes) {
        delete ad.thumbHashes[vid];
        Object.keys(ad.thumbHashes).forEach(function (k) {
          if (k.indexOf(String(vid) + '|') === 0) delete ad.thumbHashes[k];
        });
      }
      if (ad.thumbErrors) {
        delete ad.thumbErrors[vid];
        Object.keys(ad.thumbErrors).forEach(function (k) {
          if (k.indexOf(String(vid) + '|') === 0) delete ad.thumbErrors[k];
        });
      }
    });
  }

  /* 存档里节点归属重复的判定，只这一份。
     广告组节点（s:0）和广告节点（s:0/a:0/p:0）分别查：同一个 id 落到两个节点上，
     说明上一次认领认错了，这个 id 不属于其中至少一个。 */
  function dupNodes(result) {
    const notes = [];
    const setSeen = new Map();
    const adSeen = new Map();
    const nodes = (result && result.nodes) || {};
    Object.keys(nodes).forEach(function (k) {
      const n = nodes[k];
      if (!n || !n.id) return;
      const id = String(n.id);
      if (/^s:\d+$/.test(k)) {
        const prevS = setSeen.get(id);
        if (prevS && prevS !== k) notes.push('广告组 ' + id + ' 同时算在节点 ' + prevS + ' 和 ' + k + ' 上');
        else setSeen.set(id, k);
        return;
      }
      if (!/\/a:/.test(k)) return;
      const prevA = adSeen.get(id);
      if (prevA && prevA !== k) notes.push('广告 ' + id + ' 同时算在节点 ' + prevA + ' 和 ' + k + ' 上');
      else adSeen.set(id, k);
    });
    return notes;
  }

  async function rebuildCampaign(camp, actId, opts) {
    opts = opts || {};
    const act = String(actId || '').replace(/^act_/, '');
    if (!act) throw new Error('缺目标户');
    /* 接口计时从这一轮的第一个系列开始累计。多系列并行时共用同一张表，
       算的是「这一轮整体发了多少 HTTP、每条多慢」，正是判断瓶颈要的那个数。 */
    if (!apiPerf) perfStart();
    /* 这条系列本轮已经认领过的创意/广告 id，回查时避开它们（表里重名广告很常见） */
    const claimed = new Set();
    /* 本轮开始时刻：超时回查只认这个时间之后创建的对象，避免把上次残留的同名对象当成自己建的 */
    const runStartMs = Date.now();
    /* 在创建系列前校验，避免公示值错误留下空系列。 */
    (camp.adsets || []).forEach(function (set) { identities(set, act); });
    /* 目标户的时区偏移（小时，-3 表示 UTC-3）。表里的排期是「墙上时间」没有时区，
       必须按目标户的时区解释，否则整批广告组会差好几个小时才上线。
       查不到就退回 plan 按本机时区猜的值（tzOff=null 走 else 分支）。 */
    let tzOff = null;
    try {
      /* 同一个户的时区在一次重建里只查一次。
         2026-11-27 实测这一枪 386ms；B555-1 是 10 个系列，串着查就是 3.9 秒的
         纯粹重复请求（10 个系列问同一件事）。按「户 + 本轮 runId」缓存：
         换了轮次会重查（夏令时、或用户中途换了户绑定的时区都能跟上），
         同一轮里第 2 个系列起直接命中。 */
      const tzKey = act + '|' + String(opts.runId || '');
      if (tzCache.has(tzKey)) {
        tzOff = tzCache.get(tzKey);
      } else {
        const tzd = await api('act_' + act, { qs: { fields: 'timezone_offset_hours_utc' }, runId: opts.runId });
        const v = tzd && tzd.timezone_offset_hours_utc;
        if (v !== undefined && v !== null && v !== '' && !isNaN(Number(v))) {
          tzOff = Number(v);
          /* 只缓存查成功的结果。查失败（网络抖、令牌过期）时留着空，
             下一个系列还会再试一次——把一次失败记成「这个户没有时区」才是错的。 */
          tzCache.set(tzKey, tzOff);
        }
      }
    } catch (e) {
      tzOff = null;
    }
    const out = opts.resume || { campaign: null, adsets: [], ads: [], errors: [], warnings: [] };
    /* 已经传进目标户素材库的封面：{ 视频ID: image_hash }。
       跟着存档一起落盘，续建/刷新页面就不用把同一张封面再传一遍（见 prepareVideoThumbnails）。 */
    if (!out.covers || typeof out.covers !== 'object') out.covers = {};
    if (!Array.isArray(out.videoRecoveries)) out.videoRecoveries = [];
    function recordVideoRecoveries(records) {
      (records || []).forEach(function (r) {
        if (!out.videoRecoveries.some(function (x) { return x.sourceVideoId === r.sourceVideoId && x.videoId === r.videoId; })) out.videoRecoveries.push(r);
      });
    }
    if (!out.nodes) {
      out.nodes = {};
      if (out.campaign && out.campaign.id) out.nodes.campaign = { id: out.campaign.id };
      /* 表里可以有两条同名广告，旧结果里也可能有两条同名广告记录。
         不用「已用过的 id」排掉，两次 find 会取到同一条，凭空造出两个共用 id 的节点。
         广告组同理（同名广告组在同一系列里也常见）。 */
      const usedOldSets = new Set();
      const usedOldAds = new Set();
      camp.adsets.forEach((set, si) => {
        const previous = (out.adsets || []).find(s => s.name === set.name && s.id && !usedOldSets.has(String(s.id)));
        if (previous) { usedOldSets.add(String(previous.id)); out.nodes['s:' + si] = { id: previous.id }; }
        set.ads.forEach((ad, ai) => {
          const old = (out.ads || []).find(a => a.name === ad.name && a.ok && a.id && !usedOldAds.has(String(a.id)));
          if (old) {
            usedOldAds.add(String(old.id));
            out.nodes['s:' + si + '/a:' + ai + '/p:0'] = { id: old.id, creativeId: old.creativeId };
          }
        });
      });
    }
    out.errors = []; out.stopped = false; delete out.fatal; delete out.fatalMessage;
    /* 续建时存档里已经建好的节点也必须算「已被认领」：否则第二条同名广告超时回查，
       会把第一条已经建成的广告 id 认领过来，两个节点指向同一个广告，还报成功。 */
    Object.keys(out.nodes || {}).forEach(function (k) {
      const n = out.nodes[k];
      if (n && n.id) claimed.add(String(n.id));
      /* 创意 id 也要占位：否则第二条同名广告的创意回查会认领第一条已经建好的创意 */
      if (n && n.creativeId) claimed.add(String(n.creativeId));
    });
    /* 广告 id 的归属（nodeKey）：同一个 id 落到两个节点上，就是认领错了。
       存档本身就带重复时（旧版本存下来的，或者上一次冲突没回滚），这个 id 从此谁都别用。 */
    const AD_DUP = '\u0001dup';
    const usedAdIds = new Map();
    Object.keys(out.nodes || {}).forEach(function (k) {
      const n = out.nodes[k];
      if (!n || !n.id) return;
      if (!/\/a:/.test(k)) return;
      const id = String(n.id);
      const prev = usedAdIds.get(id);
      usedAdIds.set(id, (prev && prev !== k) ? AD_DUP : k);
    });
    /* 存档里已经带着重复归属时，光让它「不算完成」不够 —— 人看不出为什么不完成。
       判定只有一份（dupNodes），续建入口和这里都用它，免得两处口径走偏。 */
    const dupNotes = dupNodes(out);
    /* 上一轮降级建出来的节点，这一轮不重跑创意，degraded 会归零——
       结果就是「续建一下就算按计划完成了」。从存档里把标记捞回来。 */
    out.degraded = Object.keys(out.nodes || {}).filter((k) => out.nodes[k] && out.nodes[k].degraded).length;
    /* igDropped 同理要从存档里捞回来：上一轮丢了 IG 身份的节点，续建时不重跑创意，
       计数会归零，告警就消失了——用户以为这次挂上了 IG。它不拦完成，只负责如实记账。 */
    out.igDropped = Object.keys(out.nodes || {}).filter((k) => out.nodes[k] && out.nodes[k].igDropped).length;
    out.ads = (out.ads || []).filter(a => a.ok);
    out.complete = false;
    /* 存档节流：一次只在飞一个，在飞期间到来的新状态合并成「结束后再补写一次最新」。

       原来是一句直通：每次调用都把整份 out 深拷贝一份交给后台，后台那边是串行队列
       （bg/06.js 的 rebuildQueue），每次都要读整份存档、全量重算 dupNodeNotes 与
       stats、再把整份写回去。而现在的并发是「系列 × 组」两层相乘，默认同时在飞 3–4 路，
       每一路每建完一个节点都调一次 checkpoint —— 同一瞬间排进来 4 个快照，
       写的是同一份数据，只有最后那个有用，前面几个纯粹是把磁盘和序列化时间烧掉。

       语义没变：每个 await 返回时，它之前发生的改动一定已经落盘。
       省掉的只是中间态 —— 那些状态在合并的那几百毫秒里没有任何人会读到
       （读存档的只有「续建」和「停止」，两者都发生在整轮结束或用户手动操作时）。 */
    let cpBusy = false;
    let cpDirty = false;
    let cpWaiters = [];
    let cpError = null;
    const checkpoint = async function () {
      if (!opts.checkpoint) return;
      /* 收尾时把这一轮的接口耗时表挂进存档：哪条路径花了多少、真正发了几条 HTTP。
         只在「系列出结果了」的时候挂一次，不是每次存盘都算。 */
      if (apiPerf && (out.complete || out.fatal || out.stopped)) out.perf = perfReport();
      if (cpBusy) {
        /* 已有一次写在飞：这次的快照不单独发，等它结束用最新 out 补写一次就够。 */
        cpDirty = true;
        await new Promise(function (res) { cpWaiters.push(res); });
        /* 在飞那次失败了，等待者也要失败 —— 不能假装写成功了继续往下建。 */
        if (cpError) throw cpError;
        return;
      }
      cpBusy = true;
      cpError = null;
      try {
        for (;;) {
          cpDirty = false;
          await opts.checkpoint(JSON.parse(JSON.stringify(out)));
          /* 写的这段时间又有节点建成了：再补一次，把最新状态落盘。 */
          if (!cpDirty) break;
        }
      } catch (e) {
        cpError = e;
        /* 存档失败不是「哪条广告的问题」。打上标记，让所有调用点的 catch 放行，
           一路抛到任务收尾 —— 以前只在「视频读不到」那条路上打了标记，
           别处的 checkpoint 失败照样会被记成「这条广告失败 + 原因」，
           而真正的问题（存档坏了、续建会从头来）被吃掉。 */
        if (e && typeof e === 'object' && !e.checkpointFailed) e.checkpointFailed = true;
        throw e;
      } finally {
        cpBusy = false;
        const ws = cpWaiters;
        cpWaiters = [];
        ws.forEach(function (r) { r(); });
      }
    };
    /* 逐条报进度。面板上原来只有「系列 N/M · 广告 X/Y」，而 X 只在整轮落盘后才变，
       一个系列里几十条广告在建的时候外面看不出任何动静（用户的原话是「没有一个进度提示」）。
       这里把「正在建哪一条、这一系列第几条好了」广播出去，popup 收到就刷。
       广播是单向的（FBKit.emit 不等回包），发不出去也不影响建——它只是给人看的。 */
    const setsTotal = (camp.adsets || []).length;
    const adsTotal = (camp.adsets || []).reduce(function (n, s) { return n + ((s.ads || []).length); }, 0);
    function countDone() {
      let adsOk = 0;
      (out.ads || []).forEach(function (a) { if (a && a.ok) adsOk++; });
      let setsOk = 0;
      Object.keys(out.nodes || {}).forEach(function (k) {
        if (/^s:\d+$/.test(k) && out.nodes[k] && out.nodes[k].id) setsOk++;
      });
      return { adsOk: adsOk, setsOk: setsOk };
    }
    function report(stage, extra) {
      try {
        if (!self.FBKit || !self.FBKit.emit) return;
        const done = countDone();
        self.FBKit.emit({
          __m: 'm06p', type: 'rebuildProgress', runId: opts.runId || '',
          data: Object.assign({
            stage: stage,
            campaign: camp.name,
            campaignKey: opts.campaignKey || '',
            adsOk: done.adsOk, adsTotal: adsTotal,
            setsOk: done.setsOk, setsTotal: setsTotal,
            at: Date.now(),
          }, extra || {}),
        });
      } catch (e) { /* 广播只给人看，失败不影响建 */ }
    }
    /* 存档里两个节点指着同一个对象：这轮什么都不建，先让人核清楚。
       继续建只会拿错的 id 当父级，越建越乱。 */
    if (dupNotes.length) {
      /* 冲突早停时这条系列一个对象都没建（或没建全），built 不能还留着上一轮的 true，
         否则外面同时看到 built:true 与 complete:false，像是「建好了只是没算完成」。 */
      out.built = false;
      out.fatal = 'RESULT_UNKNOWN';
      out.fatalMessage = '存档里的对象归属有重复，这一轮没有继续建：' + dupNotes.join('；')
        + '。去 Ads Manager 核一下这些 id 到底属于哪一条，把存档里对不上的那条清掉再点续建。';
      out.errors.push(out.fatalMessage);
      await checkpoint();
      return out;
    }
    async function createNode(key, path, body, field = 'id', guard = null) {
      const node = out.nodes[key] || (out.nodes[key] = {});
      if (node[field]) return node[field];
      if (node.inflight || node.unknown) {
        const e = new Error('节点 ' + key + '（' + (node.name || body.name) + '）写入结果未知；请在 Ads Manager 核对对象ID后再处理存档，禁止直接重建。');
        e.code = 'RESULT_UNKNOWN'; throw e;
      }
      if (rebuildStop || (opts.shouldStop && await opts.shouldStop())) { out.stopped = true; const e = new Error('已停止，可续建'); e.code = 'STOPPED'; throw e; }
      let leased = false;
      if (opts.nodeCoord) {
        for (;;) {
          const claim = await opts.nodeCoord({ type: 'rebuildNodeClaim', node: key, field });
          if (claim.node && claim.node[field]) {
            if (guard) guard(String(claim.node[field]));
            Object.assign(node, claim.node);
            return node[field];
          }
          if (claim.node && (claim.node.inflight || claim.node.unknown)) {
            const e = new Error('节点 ' + key + ' 写入结果未知，请在 Ads Manager 核对后续建');
            e.code = 'RESULT_UNKNOWN'; throw e;
          }
          if (claim.claimed) { leased = true; break; }
          await new Promise(r => setTimeout(r, 300));
          if (rebuildStop || (opts.shouldStop && await opts.shouldStop())) { out.stopped = true; const e = new Error('已停止，可续建'); e.code = 'STOPPED'; throw e; }
        }
      }
      node.inflight = true; node.name = body.name; node.path = path; node.at = Date.now();
      try {
        await checkpoint();
        if (rebuildStop || (opts.shouldStop && await opts.shouldStop())) { out.stopped = true; const e = new Error('已停止，可续建'); e.code = 'STOPPED'; throw e; }
        /* 60s 是 2026-11 之前的值。Sanqing 这种「多语言内联创意」的 POST /ads
   实测均值 17.6s、峰值 38s，一旦并发拉起来峰值只会更高；撞上 60s 就被
   后台 abort，只能按「写入结果未知」处理，节点钉死等人去 Ads Manager 核对。
   抬到 180s：真慢就等，别把它变成一条要人肉收尾的脏账。 */
const r = await api(path, { method: 'POST', body, runId: opts.runId, timeout: 180000 });
        if (!r.id) { const e = new Error('创建响应没有ID，请核对 ' + body.name); e.code = 'RESULT_UNKNOWN'; throw e; }
        /* 归属校验必须排在赋值和 checkpoint 之前：写在后面的话，冲突 id 已经落进存档，
           下次续建这两个节点都会被「已有 id」跳过，一轮下来还报完成。 */
        if (guard) guard(String(r.id));
        node[field] = String(r.id); delete node.inflight; delete node.unknown; delete node.message;
        if (leased) {
          const sv = await opts.nodeCoord({ type: 'rebuildNodeSave', node: key, field, value: node });
          /* 2.7.19：后台说这个节点已经不属于这一轮（别的实例抢走了占位、或存档里已经有另一个真实 ID）。
             对象已经在 Meta 建出来了，但这个 id 不能再拿去做父级——继续建只会挂到错的父级上，
             而且它会以「这个系列我建成了」的身份写进本地存档，两个存档从此不一致。
             标 unknown 让它停在这里，由人去 Ads Manager 核对。 */
          if (sv && sv.ok === false) {
            node.unknown = true; delete node.inflight;
            const e = new Error('节点 ' + key + ' 建出来了（id ' + node[field] + '），但后台说这个节点已经不属于这一轮：'
              + (sv.error || '执行权已变化') + '。请在 Ads Manager 核对这个对象该归谁，再续建。');
            e.code = 'RESULT_UNKNOWN';
            throw e;
          }
        }
        await checkpoint(); return node[field];
      } catch (e) {
        if (e.code === 'RESULT_UNKNOWN') node.unknown = true;
        else delete node.inflight;
        /* 配额耗尽不是这一个节点的失败，是「这一轮到此为止」。
           记住 fatal，主循环各处都有 `if (rebuildStop || out.fatal) return;`，
           剩下的广告/广告组一条都不会再发；checkpoint 把状态落盘，续建接得上。 */
        if (e.code === 'QUOTA_EXHAUSTED') {
          out.fatal = 'QUOTA_EXHAUSTED';
          out.fatalMessage = e.message;
        }
        /* 授权状态拿不准也是「整轮到此为止」，不是这一条的问题。
           不落 fatal 的话（codex 第八轮实测）：建完广告组之后授权读取失败，
           接下来 A、B 两条广告还会各自再等一次十秒的消息超时，
           而 out.fatal 一直是空，界面报的是「部分失败」——看着像表里内容有问题。
           节点这一侧不留 inflight（下面那行已经 delete 了），续建接得上。 */
        if (e.code === 'TOKEN_UNREADABLE' || e.code === 'TOKEN_EXPIRED' || e.code === 'NOT_SENT') {
          out.fatal = 'TOKEN_UNSTABLE';
          out.fatalMessage = e.message;
        }
        node.message = e.message; await checkpoint(); throw e;
      } finally {
        // 创建成功/失败均清占位；未知写入的拦截标记由持久存档保留。
        if (leased) await opts.nodeCoord({ type: 'rebuildNodeRelease', node: key, field });
      }
    }
    if (rebuildStop) { out.stopped = true; return out; }

    /* 素材预检：表里的视频/图片是源户资产，跨户经常不存在。只提示，不拦着建。
       两类各算各的：视频清单读失败不该把图片的结论一起抹掉；
       翻页没走完（partial）的清单更不能拿来断言「没有」。 */
    try {
      const media = await mediaIndex(act);
      if (media) {
        const missV = new Set();
        const missI = new Set();
        /* 摊平成一维广告列表：下面探活要按「一条广告」为单位走 resolveVideo
           （它会在主列读不到时改用 Permalink 里的号，那是逐条广告的事，
           拿一串视频号去探是做不到的——换号之后号就变了）。 */
        const adsAll = [];
        (camp.adsets || []).forEach((set, si) => (set.ads || []).forEach((ad, ai) => {
          const savedNode = out.nodes['s:' + si + '/a:' + ai + '/p:0'];
          if (ad && !(savedNode && (savedNode.id || savedNode.creativeId))) adsAll.push(ad);
          /* 视频 ID 用 adVideoIds 取，跟真正建创意时的规则一致：
             singleCreative 是 ad.videoId || l.videoId，multiCreative 是
             每一位 l.videoId || ad.videoId。原来这里写 (l.videoId) || ad.videoId，
             遇到「广告级有视频、语言位另有视频」的表就会盯着语言位那个去探活，
             而真正建创意用的是广告级那一个——探的和用的是两枚（codex 指出来的）。
             取并集，宁可多探一个，也不漏掉真正会用到的那枚。 */
          const vids = adVideoIds(ad);
          if (vids.length) {
            vids.forEach(function (v) {
              if (media.videosOk && !media.videosPartial && !media.videos.has(String(v))) missV.add(String(v));
            });
            return;
          }
          (ad.languages || []).forEach((l) => {
            const h = (l && l.imageHash) || ad.imageHash;
            if (h && media.imagesOk && !media.imagesPartial && !media.images.has(String(h))) missI.add(String(h));
          });
        }));
        const bits = [];
        if (missV.size) bits.push(missV.size + ' 个视频');
        if (missI.size) bits.push(missI.size + ' 张图片');
        /* 「不在目标户的素材清单里」本身不是问题：商用素材库共享过来的视频
           不会挂在 act 的 advideos 下，但建广告时照样能用。真正致命的是
           「连视频本体都读不到」——那说明这枚视频属于别人的户/BM，
           本令牌一次都访问不到，封面解析必然失败，广告一条都建不出来。
           （2026-11-25 实测：`1900000000000009` 连 `?fields=id,title` 都回
             code 100 · subcode 33，而 advideos 里也没有它 → 广告全灭。
             原来这里只推一句「可用性待确认」，用户看到的是「拿不到封面」，
             一路以为是封面图的问题。） */
        if (missV.size && media.videosOk && !media.videosPartial) {
          /* 探活，但**只影响用到这枚视频的那几条广告**，不拖停整批。
             2026-11-25 实测（真令牌，act_900000000000001）：
               · 目标户自己的视频 + 随便一张 image_hash      → 创意 200 建成
               · 源户的视频拿到目标户 + 同一张图             → 创意 200 建成（跨户可用）
               · 表里那个读不到的视频 + 同一张图             → 400 code 100 · subcode 2013004
                 「广告创意中的视频无效」
             所以封面从来不是障碍，障碍是视频 ID 本身访问不到，给什么图都救不回来。
             原来的写法一发现就 out.fatal 停整轮（codex 第八轮也是这么要求的），
             但那样一个坏视频会让另外五条本来能建的广告一起白等——错的那一半惩罚了对的那一半。
             现在改成：把读不到的视频登记下来，建到用它的那条广告时跳过并记失败，
             别的广告照建。整批是否继续，交给上层的 fatal 判定（这里不设 fatal）。 */
          const probe = adsAll.slice(0, 20);
          const dead = [];
          /* 探了但没问出来（不是「读不到」，是「没问到」）。单独报一句，
             别混进 dead：混进去就等于拿一次网络抖动判了这些广告的死刑。 */
          const unsure = [];
          const swapped = [];
          /* 并发探活，不要一条一条排队等。
             2026-11-27 实测（真令牌，act_900000000000006，B555-1 前 20 条广告）：
               串行 20 条       25.2 秒
               限 6 并发         5.2 秒
             那 30 个视频号一个都读不到，每条要发「主列 2 次（中间 sleep 300）+
             Permalink 那枚 1 次」= 3 趟 HTTP，串行等于把 60 趟请求排成一列走。
             而预检是每个系列各跑一轮，10 个系列光这一段就四分钟——用户看到的
             「60 秒没动静」有一大半出在这里。
             2026-11-29 真机又量一次（act_900000000000021，4 系列 60 条）：
             20 个视频分 4 波走完要 45 秒，所以从 6 提到 12，两波收尾。
             探活只是 GET；真正拖时间的是恢复时的下载+上传，那一路是后台自己的
             并发，不受这里限制。撞限流时 rebuildStop 会让它自然退。
             resolveVideo 只改自己那条广告（swapVideoId），彼此不共享状态，可并发。 */
          /* 预检这一段原来一个进度包都不发 —— 面板只能靠 beat() 数秒，数到 20 秒就报
             「⚠ N 秒没动静，可能在重试或撞限流」。可这几十秒里发生的事其实是确定的：
             在把源视频一个个搬进目标户。2026-11-29 用户截图抓到就是这句。
             现在开工先报一次、每探完一条报一次、再加一个 2 秒心跳（file_url 快路下
             一批十几条会同时收尾，中间可能几秒没有任何包），面板就能显示「搬视频 7/20」。 */
          let probeDone = 0;
          report('preflight', { phase: 'video', videoDone: 0, videoTotal: probe.length });
          const probeTick = (typeof setInterval === 'function')
            ? setInterval(function () {
                report('preflight', { phase: 'video', videoDone: probeDone, videoTotal: probe.length });
              }, 2000)
            : 0;
          try {
          await mapLimit(probe, Math.min(probe.length || 1, 24), async function (ad) {
            try {
            if (rebuildStop) return;
            /* 用 resolveVideo 而不是直接 videoAlive：它会先试表里 Video ID 那一列，
               读不到再试 Permalink 里那个，通了就地把这条广告的号换掉。
               （2026-11-26 实测这批表 30/30 的 Video ID 都是错的，Permalink 的
               30/30 都能用。预检只用主列探活的话，会把本来能救的广告全判死。） */
            const r = await resolveVideo(ad, act, opts.runId);
            recordVideoRecoveries(r.recoveries);
            if (r.recoveries && r.recoveries.length) await checkpoint();
            if (r.state === 'ok') {
              if (r.swapped) swapped.push(ad.name + '→' + r.vid);
              return;
            }
            if (r.state === 'unknown') { unsure.push(r.vid || ''); return; }
            if (r.vid && dead.indexOf(r.vid) < 0) dead.push(r.vid);
            } finally {
              probeDone++;
              report('preflight', { phase: 'video', videoDone: probeDone, videoTotal: probe.length });
            }
          });
          } finally {
            if (probeTick && typeof clearInterval === 'function') clearInterval(probeTick);
            report('preflight', { phase: 'video', videoDone: probeDone, videoTotal: probe.length });
          }
          if (swapped.length) {
            out.warnings.push('有 ' + swapped.length + ' 条广告表里 Video ID 那一列读不到'
              + '（Meta 回「对象不存在或没有权限」），已改用同一行 Permalink 里的视频号：'
              + swapped.slice(0, 3).join('、') + (swapped.length > 3 ? ' 等 ' + swapped.length + ' 条' : '') + '。'
              + '如果那个 ID 本来是另一个视频，说明导出时把列写错了——建出来的广告用的是 Permalink 那个。');
          }
          if (dead.length) {
            /* 这里只是「GET 读不到」，不是 Meta 回 2013004 判死。
               以前记进 badVideos，而 badVideos 的消费方（面板）是按
               「Meta 明确不让用 / 跳过 N 条」讲的，于是出现
               「15 个视频不让用、跳过 0 条」这种自相矛盾的两句话
               （2026-11-27 用户截图抓到）。读不到单独一份，语义别混。 */
            out.unreadableVideos = Array.from(new Set((out.unreadableVideos || []).concat(dead)));
            const list = dead.slice(0, 3).join('、') + (dead.length > 3 ? ' 等 ' + dead.length + ' 个' : '');
            out.warnings.push('表里有 ' + dead.length + ' 个视频在当前授权/通路不可读：' + list
              + '。主号、可用的 Permalink 及后台原视频恢复均未取得可用结果；对应广告停在预检，其他广告照建。'
              + '这不是素材永久失效或审核结果的判定，修复读取/恢复通路后可续建。');
            /* 探活只覆盖前 20 个；剩下的漏网之鱼会在建到那一条时由 videoAlive 现查出来
               （同一个缓存，不会重复请求）。 */
            if (missV.size > probe.length) {
              out.warnings.push('另外还有 ' + (missV.size - probe.length)
                + ' 个视频没在这一步探活（一次探一个，表里视频多时预检会比正式建还慢），'
                + '它们能不能用要等建到那一条才知道。');
            }
          }
          if (unsure.length) {
            out.warnings.push('另有 ' + unsure.length + ' 个视频这一步没问到结果（'
              + unsure.slice(0, 3).join('、') + (unsure.length > 3 ? ' 等' : '')
              + '）——不是确定读不到，可能只是网络抖了一下。照建，'
              + '真没权限的话建到那一条会明确报出来。');
          }
          /* 这一段原来是直接 await 的，出错会掉进外层 catch 里判 fatal。
             现在被拆成独立任务，就得在这里自己收好：不然会变成一个没人管的
             unhandled rejection，面板那边什么都看不到，比原来更糟。 */
        }
        if (bits.length) {
          /* 目标户通常已经有商用素材库的共享权限，素材在库里能看到、只是不挂在
             act 的 advideos/adimages 下。所以这里只提示可能报错，不当成「一定缺」。 */
          out.warnings.push('目标户 act_' + act + ' 的账户素材库里没直接列出 ' + bits.join(' / ')
            + '：这些素材的可用性待确认（商用素材库共享的不会出现在这份清单里）。'
            + '视频封面会在建广告时自动解析并传进目标户；图片要先共享过来才能用，'
            + '共享缺失时创意常见的报错是 code 100 · subcode 1487390，但那个子码不是只对应这一种原因。');
        }
        /* 清单本身没看全时也要说一句，别让用户以为「没警告 = 素材都在」 */
        if (!media.ok) {
          out.warnings.push('目标户 act_' + act + ' 的素材清单只读到了部分'
            + (media.videosPartial || media.imagesPartial ? '（翻页到上限还没走完）' : '（有一类没读成功）')
            + '，所以这一轮没法判断表里的素材在不在本户——不影响建，缺了会在建的时候报。');
        }
      }
    } catch (e) {
      if (e && e.checkpointFailed) throw e;
      recordVideoRecoveries(e && e.videoRecoveries);
      if (e && (e.videoRecovery || e.code === 'RESULT_UNKNOWN' || e.code === 'STOPPED' || /^VIDEO_RECOVERY_/.test(e.code || ''))) {
        out.complete = false;
        if (e.code === 'STOPPED') out.stopped = true;
        else { out.fatal = e.code; out.fatalMessage = e.message; out.errors.push(e.message); }
        await checkpoint(); return out;
      }
      /* 普通清单读取失败不影响主流程。 */
    }

    /* 超时/断网不能断定没建成：按名字回查最近 100 条，命中就直接用，省掉人工对账。 */
    /* 写入超时后按名字找回来复用。只认同时满足下面全部条件的那条，少一条就宁可留着「结果未知」：
       1) 名字完全相等；
       2) 没被本轮别的节点认领过（同表重名是常事，不加这道会把别人的 id 认领过来）；
       3) 是广告时还要求 adset_id 相同（同账户别的广告组里也可能有同名广告）；
       4) **创建时间晚于本轮开始**——这条是硬的。光靠名字+父级，能命中上次残留的同名对象，
          程序会拿别人的创意去建广告，然后对整个系列报「成功」，比直接失败还糟。
          时间的容差只减 5 分钟，用来吃掉客户端和服务端的时钟差。
       服务端支持按 name 精确过滤时先过滤（列表可能上百条，翻页里根本轮不到）；不支持就退回全量拉。 */
    async function findRecentByName(path, name, claimed, extra) {
      if (!name) return '';
      /* 只比名字太松：同一个账户的别的广告组里也可能有同名广告（表内重名、上次失败的残留），
         认领错了就等于把别人的广告算成自己建的。带上父级约束。 */
      const wantAdset = extra && extra.adsetId ? String(extra.adsetId) : '';
      const since = (extra && extra.since ? Number(extra.since) : Date.now()) - 5 * 60 * 1000;
      const fresh = (x) => {
        const t = Date.parse(String(x.created_time || ''));
        /* 读不到创建时间就不认领：没有证据的「可能是它」比「结果未知」危险得多 */
        return !isNaN(t) && t >= since;
      };
      /* 一旦发现过歧义，后面再查到「只有一条」也不能信 —— 那多半是查询形状变了，
         不是世界真的变干净了。codex 探针：先查到两条（filtered），再走全量
         只回来一条，程序就把已知的歧义「洗掉」了，认领成功。 */
      let sawAmbiguous = false;
      const hasMore = (js, lim) => {
        if (!js) return false;
        if (js.paging && js.paging.next) return true;
        return (Array.isArray(js.data) ? js.data.length : 0) >= lim;
      };
      const pick = (list) => {
        if (sawAmbiguous) return '';
        const hits = (list || []).filter((x) => String(x.name || '') === String(name)
          && !(claimed && claimed.has(String(x.id)))
          && (!wantAdset || String(x.adset_id || '') === wantAdset)
          && fresh(x)
          && contentMatches(x));
        /* 命中不止一条 = 归属本身有歧义。挑哪条都是猜，猜错就是把别人的对象算成自己的：
           宁可报「结果未知」让人去 Ads Manager 核一眼。（codex 探针：两条同名同时间同 spec） */
        if (hits.length !== 1) {
          if (hits.length > 1) { sawAmbiguous = true; if (extra) extra.ambiguous = hits.length; }
          return '';
        }
        const hit = hits[0];
        /* 立刻占住：两条同名广告是并发建的，等外层再 add 会双双认领同一个 id */
        if (claimed) claimed.add(String(hit.id));
        return String(hit.id);
      };
      /* 光靠名字 + 时间还不够：同一个 5 分钟窗口里，用户手动建的和我们刚建的
         可能同名同时间。再加一层内容证据——创意比 object_story_spec / asset_feed_spec，
         广告比 creative.id。对不上就不认领，宁可报「结果未知」让人去核对。 */
      const want = (extra && extra.want) || null;
      const stable = (v) => {
        if (v === null || typeof v !== 'object') return v;
        if (Array.isArray(v)) return v.map(stable);
        const o = {};
        Object.keys(v).sort().forEach((k) => { o[k] = stable(v[k]); });
        return o;
      };
      const sameJson = (a, b) => {
        try { return JSON.stringify(stable(a || null)) === JSON.stringify(stable(b || null)); } catch (e) { return false; }
      };
      /* 严格相等只适合「两边都是我们自己的东西」。
         Graph 回读对象时**会补默认值**：object_story_spec 里补 link_display_text，
         asset_feed_spec 里补 adlabels、images 多一个 scale_type……用严格相等去比，
         等于赌它一模一样，真机上很容易变成「明明是这次建的，却报结果未知」。
         所以比 spec 时改成**包含**语义：我们提交的每个键都要在返回里、且值对得上，
         返回里多出来的键不管。数组长度仍要相等（素材张数不一致就不是同一条）。 */
      /* Graph 回读时会自己补上的格式化默认值。只有这些「多出来的键」可以不管，
         其余多出来的都是内容差异（codex 的对照数据：纯包含语义 7 条非目标候选里
         误认 2 条，收窄到这里之后 0 条）。 */
      /* 这份清单只管一件事：这个「多出来的键」会不会改变「这条创意是不是这次建的那条」。
         会改变的一律不进清单。image_crops 本来在里面，codex 用它打穿了 —— 同一个 hash、
         同一个 adlabels，只有裁剪不同（100x100 那组坐标），也被认领了。裁剪不是必然回填、
         内容还能任意变，所以删掉：读不到证据就报未知，让人去对一眼。 */
      const SERVER_FILLED = ['link_display_text', 'adlabels', 'scale_type',
        'optimization_type', 'branded_content', 'creative_features_spec',
        'degrees_of_freedom_spec', 'object_type'];
      const covers = (got, sent) => {
        if (sent === null || sent === undefined) return got === null || got === undefined;
        if (typeof sent !== 'object') {
          /* 必须是同类的标量：covers([], '')、covers(['777'], '777')、covers(undefined, 'undefined')
             靠 String() 会全部蒙混过关，那等于把「数组 / 没给 / 空串」判成一致 */
          if (got === null || got === undefined || typeof got === 'object') return false;
          return String(got) === String(sent);
        }
        if (Array.isArray(sent)) {
          if (!Array.isArray(got) || got.length !== sent.length) return false;
          for (let i = 0; i < sent.length; i++) { if (!covers(got[i], sent[i])) return false; }
          return true;
        }
        if (!got || typeof got !== 'object' || Array.isArray(got)) return false;
        const keys = Object.keys(sent);
        for (let k = 0; k < keys.length; k++) {
          if (!covers(got[keys[k]], sent[keys[k]])) return false;
        }
        /* 「多出来的键不管」只对**服务端补的格式化默认值**成立。别的多余字段是证据：
           codex 拿 7 条非目标候选做夹具，纯包含语义误认了 2 条（多一个 IG 身份、
           多一个标题），建成之后跟用户要的完全不是一个东西。所以反过来列——只放过
           下面这几个已知会被 Graph 回填的键，其余多出来的键一律算「不是这一条」。 */
        const gkeys = Object.keys(got);
        for (let e = 0; e < gkeys.length; e++) {
          if (keys.indexOf(gkeys[e]) >= 0) continue;
          if (SERVER_FILLED.indexOf(gkeys[e]) >= 0) {
            /* adlabels 只放过**空数组**。codex 拿 {"name":"foreign"}（对象而不是数组）绕过了一次——
               类型不对本身就算「有人动过它」，跟带标签一样拒。 */
            if (gkeys[e] === 'adlabels' && (!Array.isArray(got.adlabels) || got.adlabels.length)) return false;
            continue;
          }
          return false;
        }
        return true;
      };

      const contentMatches = (x) => {
        if (!want) return true;
        if (want.kind === 'ad') {
          const cid = String((x.creative && x.creative.id) || '');
          if (want.creativeId && cid !== String(want.creativeId)) return false;
          /* 投放状态也要对得上。用户要的是 PAUSED，回来一条 ACTIVE 的同名同创意广告，
             认下来就是「以为停了其实在投」。这条不涉及任何服务端补默认值，必须硬比。 */
          if (want.status !== undefined) {
            const st = String(x.status == null ? '' : x.status).toUpperCase();
            if (st !== String(want.status).toUpperCase()) return false;
          }
          return true;
        }
        /* 一条创意的内容证据分四块，逐块比：
             object_story_spec / asset_feed_spec —— 走 covers，容忍 Graph 补默认值
             object_story_id —— 帖子创意
             product_set_id —— 目录创意（在创意顶层，不在 spec 里）
           任何一块「请求了但回读没有」都不算拿到证据：缺字段只可能是这条创意本来
           就不是那种形态（帖子创意压根没有 object_story_spec）。拿它认领等于只靠
           名字，codex 用 story-missing 夹具复现过——一条同名旧创意被认成这次建的，
           程序还回 complete:true。宁可报结果未知让人去对一眼，也不认错对象。 */
        const hasSpec = (v) => v !== undefined && v !== null;
        if (want.story !== undefined && (!hasSpec(x.object_story_spec) || !covers(x.object_story_spec, want.story))) return false;
        if (want.feed !== undefined && (!hasSpec(x.asset_feed_spec) || !covers(x.asset_feed_spec, want.feed))) return false;
        /* 帖子广告没有 object_story_spec，证据全在 object_story_id 上；
           目录广告的关键身份是 product_set_id。这两类如果不比，等于「同名的都认」。 */
        if (want.storyId !== undefined && String(x.object_story_id || '') !== String(want.storyId)) return false;
        if (want.productSetId !== undefined && String(x.product_set_id || '') !== String(want.productSetId)) return false;
        /* 多广告主开关会改这条广告的投放行为，属于「执行意图」的一部分。
           Graph 不一定回读这个字段：默认 OPT_IN 时常常不返回。
           - 请求的是 OPT_IN（默认语义）→ 读不到可以放过
           - 请求的是 OPT_OUT（明确的非默认意图）→ 读不到就**不能**当成一致，
             否则「我要关掉多广告主」会静默变成「开着」 */
        if (want.multi !== undefined) {
          /* want.multi 是 j2() 解析过的对象（{ enroll_status: 'OPT_IN' }），
             不是字符串。以前直接 String(want.multi) 得到 "[object Object]"，
             /OPT_OUT/ 永远不命中——等于 OPT_OUT 也放行。 */
          const mRaw = (want.multi && typeof want.multi === 'object') ? want.multi.enroll_status : want.multi;
          const mWant = String(mRaw == null ? '' : mRaw).toUpperCase();
          if (x.contextual_multi_ads === undefined || x.contextual_multi_ads === null) {
            /* 读不到这个字段时，只有「明确要开（OPT_IN，Meta 的默认值）才算对得上。
               其余（OPT_OUT 或者压根没写清楚）都不能当成一致，
               否则「我要关掉多广告主」会静默变成「开着」。 */
            if (mWant !== 'OPT_IN') return false;
          } else if (!sameJson(x.contextual_multi_ads, want.multi)) return false;
        }
        return true;
      };
      const flt = JSON.stringify([{ field: 'name', operator: 'EQUAL', value: name }]
        .concat(wantAdset ? [{ field: 'adset_id', operator: 'EQUAL', value: wantAdset }] : []));
      let fields = 'id,name,created_time' + (wantAdset ? ',adset_id' : '');
      if (want && want.kind === 'ad') fields += ',creative{id},status';
      else if (want && want.kind !== 'ad') fields += ',object_story_spec,asset_feed_spec,contextual_multi_ads,object_story_id,product_set_id';
      try {
        const js = await api(path, { qs: { fields: fields, limit: '25', filtering: flt } });
        /* 有下一页 / 顶到 limit = 没查全。没查全就不能断言「唯一的那个候选就是它」——
           这一步必须排在 pick 之前，否则第一页恰好好只有一条时 pick 已经把 id 交出去了 */
        if (sawAmbiguous || hasMore(js, 25)) return '';
        const got = pick(js.data);
        if (got) return got;
      } catch (e) { /* 该对象不支持 name 过滤，走下面的全量 */ }
      try {
        const js = await api(path, { qs: { fields: fields, limit: '200' } });
        if (sawAmbiguous || hasMore(js, 200)) return '';
        return pick(js.data);
      } catch (e) { return ''; }
    }

    /* 账户级临时封锁（code 368 · subcode 3252001「过度使用此功能」）。
       跟限流不是一回事：限流退避一下就好，这个越试锁得越久，所以**任何**写入阶段撞上都要立刻停整批，
       不能只在创意那一步认。 */
    function isAccountBlocked(e) {
      if (!e) return false;
      if (e.code === 'TEMP_BLOCKED') return true;
      const d = e.detail || {};
      return Number(d.code) === 368 || Number(d.error_subcode) === 3252001;
    }
    function blockedError(e) {
      const b = new Error('Meta 临时限制了这个账户的广告创建功能（code 368 · subcode 3252001「过度使用此功能」）。');
      b.code = 'TEMP_BLOCKED';
      b.detail = (e && e.detail) || null;
      return b;
    }

    /* subcode 1443226 = video_data 缺 image_hash 或 image_url。
       撞上它说明封面这一环没拿到东西，换别的字段写法一点用都没有（删副标题、删链接、
       删 IG 都不补封面），所以降级链在这条错误上没有任何意义——
       唯一有意义的动作是**重新取一次封面**，取到了就原样再试一次。
       这也解释了线上那句「创意试了 2 种写法都被拒」后面全是同一个 subcode。 */
    function isCoverMissing(e) {
      const d = (e && e.detail) || {};
      if (Number(d.error_subcode) === 1443226) return true;
      return /1443226/.test(String((e && e.message) || ''));
    }

    /* 创意被拒只换参数重试，不新建第二条广告。
       只有明确被拒（API_ERROR）才降级；超时/结果未知先按名字回查、
       查不到再抛，绝不重发——重发会留下一条孤儿创意。 */
    async function createCreative(key, part, pageId, igId, multi, ad, igVerdict) {
      const notes = [];
      /* 每一档被拒时的**原始** detail（{code, error_subcode, message}）。
         notes 里存的是给人看的话，detail 才是给程序判断用的：
         聚合到最后只抛「试了 N 种写法都被拒」时，外层
         videoDenied / needsIgAccount / isCoverMissing / isBadInstagram
         全靠 detail.error_subcode 认原因，没有它就只能当「普通失败」。
         2026-11-28 codex 内存复现：视频 2013004 在这里被吞掉。 */
      const detailList = [];
      /* 第一轮按原样；若封面缺失，重取封面后再来一轮原样。
         两轮之后还缺封面就直接报封面问题，不再往下试删字段的档。 */
      for (let coverRound = 0; coverRound < 2; coverRound++) {
        /* 第二轮先把重取到的新封面写进基准 body，再生成尝试列表。
           不这么做的话「原样」那一档发出去的还是第一次那份旧字符串（旧 hash 或空），
           撞上 1443226 之后 break 出内层循环，新 hash 那一档永远轮不到——
           重取封面就白做了。withHashCovers 在这里不是降级：它只是把同一张图
           从源户 URL 换成目标户的 image_hash，两条档位本来就该带着它。 */
        if (coverRound > 0) {
          part = {
            body: withHashCovers(part.body, ad || part.ad),
            ad: part.ad,
            langs: part.langs,
            suffix: part.suffix
          };
        }
        const base = creativeAttempts(part.body, part.ad, pageId, part.langs, igId);
        let tries = base.map(function (t) { return { label: t.label, body: t.body }; });
        /* 多广告主开关在创意上（contextual_multi_ads.enroll_status），不在广告上。
           **2026-12-02：恒写，不再只在传了 boolean 时才写。**
           原来这里是 `if (typeof multi === 'boolean')`，传 undefined 就整个字段不发；
           而 Meta 2024-08-19 起不显式传就默认纳入多广告主（旧注释自己写着这句）。
           于是「面板开关没勾」在某些调用路径下等于「没说话」，Meta 按默认开着办——
           用户勾不勾都一样，开关形同虚设。现在没勾就是 OPT_OUT，说清楚。
           注意：OPT_OUT 不等于「保证不和其他广告同场」，那是 Meta 的投放决定；
           这个字段只声明「我不参与多广告主」，声明了比不声明可预期。 */
        {
          const on = multi === true;
          const flag = j({ enroll_status: on ? 'OPT_IN' : 'OPT_OUT' });
          tries = tries.map(function (t) {
            const body = {};
            Object.keys(t.body).forEach(function (k) { body[k] = t.body[k]; });
            body.contextual_multi_ads = flag;
            return {
              /* 只在「开」的时候往档位名后面挂一句状态：开着是本轮新加的显式声明，
                 值得留痕；关着是常态，每条笔记都挂一句「（多广告主 OPT_OUT）」
                 只会把「按「原样」建成功」这种话读成一团乱。 */
              label: t.label + (on ? '（多广告主 OPT_IN）' : ''),
              body: body
            };
          });
          /* 旧版本/个别账户会把 contextual_multi_ads 判成非法字段，最后一档去掉它再试。
             但**只有开着的时候才推这一档**：去掉字段 = Meta 默认纳入，
             对「我要关」的意图正好是反的，推它等于把用户的关悄悄变成开。
             关着时账户要是真不认这个字段，直接报错让人看见，别默默反着来。 */
          if (on) {
            const plain = {};
            Object.keys(base[0].body).forEach(function (k) { plain[k] = base[0].body[k]; });
            tries.push({ label: '不带多广告主开关', body: plain });
          }
        }
        let coverMissing = false;
        let lastCoverErr = null;
        for (let i = 0; i < tries.length; i++) {
          const t = tries[i];
          try {
            const id = await createNode(key, 'act_' + act + '/adcreatives', t.body, 'creativeId');
            claimed.add(String(id));
            /* 只要不是第一档「原样」，就是降级：副标题没了、语言位少了——
               建是建出来了，但已经不是表里那条广告。得单独标出来，不能跟正常建好的混着算成功。

               2026-11-29 分出去一类：**「去掉 Instagram 绑定」不算降级**。
               它不动文案、标题、语言位、受众，只少一个展示身份；而表里那个旧号
               Meta 已经彻底不认（(#100) must be a valid Instagram account id），
               补不上就只剩这条路。把它并进 degraded 的后果很具体：
               60 条广告全部建成、界面上却写「系列 3/4 · 收尾 75%」，
               用户根本看不出到底哪一条没成。所以单记一个 igDropped：
               留痕、写进告警、但不拦「按计划完成」，也不拦自动开启。 */
            const igDropped = /^去掉 Instagram 绑定/.test(t.label);
            const degraded = !/^原样/.test(t.label) && !igDropped;
            return {
              id: id,
              degraded: degraded,
              igDropped: igDropped,
              note: (i ? '创意按「' + t.label + '」建成功（前 ' + i + ' 次被拒）' : '')
            };
          } catch (e) {
            detailList.push((e && e.detail) || null);
            if (e.code === 'RESULT_UNKNOWN') {
              /* 认领要有内容证据：同名 + 同一个 5 分钟窗口还不够，spec 也得一模一样 */
              const wantSpec = (function () {
                const j2 = (v) => { try { return v ? JSON.parse(v) : undefined; } catch (x) { return undefined; } };
                return {
                  kind: 'creative',
                  story: j2(t.body.object_story_spec),
                  feed: j2(t.body.asset_feed_spec),
                  multi: (t.body.contextual_multi_ads !== undefined)
                    ? j2(t.body.contextual_multi_ads)
                    /* 现在每一档都带着这个字段，理论上走不到这里。
                       留着兜底：账户不收这个字段、降级档把它去掉了（只有开着的
                       时候才推那一档），意图仍然是用户勾的那个值——
                       拿不到字段不等于可以随便认领一条 OPT_OUT 回来。 */
                    : { enroll_status: multi === true ? 'OPT_IN' : 'OPT_OUT' },
                  /* 帖子广告没有 spec，只有 object_story_id；目录广告的身份在 product_set_id */
                  storyId: t.body.object_story_id === undefined ? undefined : String(t.body.object_story_id),
                  productSetId: t.body.product_set_id === undefined ? undefined : String(t.body.product_set_id),
                };
              })();
              const ev = { since: runStartMs, want: wantSpec };
              const found = await findRecentByName('act_' + act + '/adcreatives', t.body.name, claimed, ev);
              if (!found && ev.ambiguous) {
                /* 有多条一模一样、分不清谁是谁：把人指到具体的核对动作上，别只说「结果未知」 */
                const amb = new Error('创意写入超时后按名字回查，命中 ' + ev.ambiguous + ' 条同名同内容的创意，分不清哪条是这次建的。'
                  + '去 Ads Manager → 广告创意里看一眼，把多余的删掉，再点「重建到目标户」续建。');
                amb.code = 'RESULT_UNKNOWN';
                throw amb;
              }
              if (found) {
                claimed.add(String(found));
                const node = out.nodes[key] || (out.nodes[key] = {});
                node.creativeId = found;
                delete node.unknown; delete node.inflight;
                await checkpoint();
                return {
                  id: found,
                  degraded: !/^原样/.test(t.label) && !/^去掉 Instagram 绑定/.test(t.label),
                  igDropped: /^去掉 Instagram 绑定/.test(t.label),
                  note: '写入超时后按名字回查命中，已复用创意 ' + found
                };
              }
              throw e;
            }
            if (e.code !== 'API_ERROR') throw e;
            /* code 368 / subcode 3252001「似乎你过度使用了此功能」是**账户级临时封锁**，
               不是 payload 写法问题——换字段、换开关、换语言位都一样被拒。
               继续把 6 档全试一遍只会把封锁时间拖得更长，必须立刻停整批。 */
            if (isAccountBlocked(e)) {
              const blocked = blockedError(e);
              blocked.message += '这不是表里写错，也不是创意格式问题——换写法一样会被拒，继续重试只会让封锁更久。';
              throw blocked;
            }
            /* 表里那个 IG 号不合法（(#100) must be a valid Instagram account id）。
               这一档跟封面缺失是同一类处境：**同一个坏号会让后面每一档都同样被拒**，
               中间那些「删副标题」「只留正文」的档位打出去只是白撞。
               直接定位到「去掉 Instagram 绑定」那一档再试——广告照建，
               只是不以那个 IG 身份展示（和用户在表里写的不同，所以必须留痕）。 */
            if (isBadInstagram(e) || igPageMismatch(e)) {
              /* 把判词交出去：调用层要拿它去记账、去通知并发闸的等待方。
                 只在这里内部吞掉、跳到「去掉 IG」那一档，等于让调用层以为
                 「原 page+ig 是好的」，后续每条都会继续拿这个坏配对去撞（codex I3）。
                 判词跟「这一档最终建不建成」无关，所以先交、再决定怎么降级。 */
              if (igVerdict) igVerdict(igPageMismatch(e) ? 'bad' : 'badid');
              notes.push(t.label + '：' + errText(e));
              const fixed = tries.filter(function (x) { return /^去掉 Instagram 绑定/.test(x.label); })[0];
              if (fixed && tries.indexOf(fixed) > i) {
                i = tries.indexOf(fixed) - 1;
                continue;
              }
            }
            if (isCoverMissing(e)) {
              /* 这一条只说明封面空着。后面的档位照样带着同一个空封面，
                 再试下去只是多打几次请求、把封锁风险堆高，没有一次可能成功。
                 直接跳出内层循环，交给外层「重取封面再来一轮」。 */
              coverMissing = true;
              lastCoverErr = e;
              notes.push(t.label + '：' + errText(e));
              break;
            }
            notes.push(t.label + '：' + errText(e));
          }
        }
        if (!coverMissing) break;
        if (coverRound === 1) {
          /* 重取过还是缺封面：把话说清楚，别再拿「试了 N 种写法」糊弄人 */
          const target = ad || part.ad || {};
          const why = [];
          if (target.videoId) {
            const e1 = thumbErrorFor(target, target.videoId);
            if (e1) why.push(e1);
          }
          (target.languages || []).forEach(function (l) {
            if (l && l.videoId) {
              const e2 = thumbErrorFor(target, l.videoId);
              if (e2 && why.indexOf(e2) < 0) why.push(e2);
            }
          });
          const err = new Error('这条视频广告的封面（image_hash / image_url）没拿到，创意建不了。'
            + (why.length ? '重取了两次都不行：' + why.join('；') + '。' : '')
            + '视频本体不一定是问题——1443226 只说封面这个字段空着。'
            + '可以在 Ads Manager 里先手动建一条同视频的广告，能建就说明视频可用、问题在自动取封面这一步；'
            + '也可以把表里 Video Thumbnail URL 填成一张能下载到的图片地址再重试'
            + '（扩展得有那个站点的访问权限；FB 域名和 fbcdn.net 是默认就有的）。'
            + '已试过的写法：' + notes.join(' ｜ '));
          err.code = 'API_ERROR';
          err.detail = (lastCoverErr && lastCoverErr.detail) || null;
          throw err;
        }
        /* 换一次封面再来：可能是缓存里是坏的 hash，或这次上传的图没落地 */
        clearThumbCache(ad || part.ad, act, out.covers);
        await prepareVideoThumbnails(ad || part.ad, act, opts && opts.runId, out.covers);
      }
      const err = new Error('创意试了 ' + notes.length + ' 种写法都被拒：' + notes.join(' ｜ '));
      err.code = 'API_ERROR';
      /* 把最后一次真接口错误的 detail 挂回聚合错误上，理由见函数顶部 detailList 的注释。 */
      for (let bi = detailList.length - 1; bi >= 0; bi--) {
        if (detailList[bi]) { err.detail = detailList[bi]; break; }
      }
      throw err;
    }

    /* 建任何对象之前先确认主页读得到：这条过不了，这一轮一个系列都不该建出来。
       表里可能一个组一个主页（帖子广告的主页跟着帖子走），所以要把组和广告上的主页都收齐。
       帖子广告还要额外收 postOwner：面板覆盖了主页时，plan.js 只在「没覆盖」的情况下
       才把 pageId 对齐到 postOwner，帖子那条路真正发帖用的是 postOwner——
       而 object_story_id 就是 <owner>_<post>，owner 读不到一样会 3858749。 */
    const wantPages = [];
    (camp.adsets || []).forEach(function (s) {
      if (s && s.pageId) wantPages.push(s.pageId);
      ((s && s.ads) || []).forEach(function (a) {
        if (!a) return;
        if (a.pageId) wantPages.push(a.pageId);
        if (a.kind === 'post' && a.postOwner) wantPages.push(a.postOwner);
      });
    });
    if (wantPages.length) {
      report('preflight', { phase: 'pages', pages: wantPages.length });
      let pg = null;
      try {
        pg = await checkPages(wantPages);
      } catch (e) {
        /* checkPages 只在「环境性错误」时往上抛（令牌/封锁/配额/共享消息层/版本），
           这些跟主页无关，按自己的类型落 fatal —— 别让界面把它说成「主页读不到」，
           那会让人去改一个本来没问题的主页 ID。 */
        const c = (e && e.code) || '';
        out.built = false;
        if (c === 'TEMP_BLOCKED') {
          out.fatal = 'TEMP_BLOCKED';
          out.fatalMessage = 'Meta 临时限制了这个账户的广告创建功能（code 368 / subcode 3252001）。'
            + '这不是表里的问题，也不是主页的问题——等 10–30 分钟再点「重建到目标户」续建，或者换一个账户先跑。';
        } else if (c === 'QUOTA_EXHAUSTED') {
          out.fatal = 'QUOTA_EXHAUSTED';
          out.fatalMessage = (e && e.message) || '这个户这一小时的 Graph 调用额度用完了。';
        } else if (c === 'TOKEN_UNREADABLE' || c === 'NOT_SENT' || c === 'TOKEN_EXPIRED') {
          /* 这三个是同一种处境：授权在半路上被动过，取不到确定的令牌。
             一起叫「授权状态拿不准」，界面上一句话就够，不必让每条广告
             各自等一次 10 秒的消息超时——那会让整批看起来像卡死了。
             （codex 第七轮建议改第 2 条：连续 TOKEN_UNREADABLE 要在顶部汇总一次。） */
          out.fatal = 'TOKEN_UNSTABLE';
          out.fatalMessage = ((e && e.message) || '取不到确定的授权状态')
            + '。这不是表的问题——面板顶部刷新一次（必要时重新授权），再点续建。';
        } else {
          out.fatal = 'PREFLIGHT_FAILED';
          out.fatalMessage = '主页预检没跑完，这一轮一个对象都没建：' + ((e && e.message) || e)
            + '。这不是主页本身的问题——主页 ID 大概率是对的，断的是取数这一环'
            + '（令牌、共享消息层、接口版本）。修好之后直接重试，不用改表。';
        }
        out.errors.push(out.fatalMessage);
        await checkpoint();
        return out;
      }
      if (!pg.ok) {
        out.built = false;
        out.fatal = 'PAGE_UNREADABLE';
        out.fatalMessage = '主页预检没过，这一轮一个对象都没建：' + pg.bad.join('；')
          + '。主页读不到，多半是「当前登录的身份管不到这个主页」——'
          + '换一个自己能管的主页 ID，或者去 BM 里把发帖权限分给当前身份，再点重建。'
          + '（不先拦的话，系列和广告组会照建，到广告那一步才报 3858749，结构全白建。）';
        out.errors.push(out.fatalMessage);
        await checkpoint();
        return out;
      }
    }
    /* 像素预检：表里的 pixelId 必须在这个户里。
       不先拦的话，系列会照建，到建广告组那一步才被拒
       code 100 · subcode 1487429「Pixel 像素代码无法使用」，空系列留在真户里。
       实测（2026-11-26）：巴铁.xlsx 缺 200000000000002、帖子.xlsx 缺 200000000000003，
       两个表都栽在这一步，各留下一个空系列。 */
    const wantPixels = [];
    (camp.adsets || []).forEach(function (s) {
      const p = String((s && s.pixelId) || '');
      if (p && wantPixels.indexOf(p) < 0) wantPixels.push(p);
    });
    if (wantPixels.length) {
      let havePixels = null;
      try {
        /* 读不到就放行（别把「取数这一环断了」说成「你没这个像素」），
           真缺的话建广告组时会明说 1487429。 */
        const rows = await getAll('act_' + act + '/adspixels', { fields: 'id', limit: '100' }, 5);
        havePixels = (rows || []).map(function (x) { return String((x && x.id) || ''); });
      } catch (e) { havePixels = null; }
      if (havePixels) {
        const lack = wantPixels.filter(function (p) { return havePixels.indexOf(p) < 0; });
        if (lack.length) {
          out.built = false;
          out.fatal = 'PIXEL_MISSING';
          out.fatalMessage = '表里的像素代码这个户没有：' + lack.join('、')
            + '。这一轮一个对象都没建（不会留下空系列）。'
            + '像素是广告组的必填项，缺了 Meta 会回 code 100 · subcode 1487429「Pixel 像素代码无法使用」。'
            + '两个办法：把这个像素共享给当前户（BM → 数据源 → 像素 → 分配广告账户），'
            + '或者把表里 Optimized Conversion Tracking Pixels / Conversion Tracking Pixels 两列'
            + '换成这个户自己的像素 ID。';
          out.errors.push(out.fatalMessage);
          await checkpoint();
          return out;
        }
      }
    }
    const cBody = {
      name: camp.name,
      objective: camp.objective || 'OUTCOME_SALES',
      /* 状态：表里「Campaign Status」写了就照表发（官方导出的表本来就有这一列），
         没写才回落到 PAUSED——那是「用户没表态时别替他上线」的老口径。
         以前这里写死 'PAUSED'，等于把表里写着 ACTIVE 的系列也按暂停建，
         建出来跟原表不是一回事（2026-11-27 用户要求「最大程度复原原表」）。 */
      status: statusOf(camp.status, '', 'PAUSED'),
      buying_type: 'AUCTION',
      /* 金融/信贷等特殊类别必须如实声明；表里没写才回落到 NONE */
      special_ad_categories: j((camp.specialAdCategories && camp.specialAdCategories.length)
        ? camp.specialAdCategories : ['NONE']),
    };
    if (camp.dailyBudget) cBody.daily_budget = String(camp.dailyBudget);
    /* bid_strategy 是「系列级竞价策略」，Meta 只让它挂在有系列预算（CBO）的系列上。
       表里没填 Campaign Daily Budget 就是 ABO（预算在广告组），这时候把策略发在系列上，
       Meta 回 subcode 1885737「这个广告系列没有预算。请添加预算来编辑竞价策略」——
       字面像是在要预算，其实是策略放错了层级。ABO 下策略要发到每个广告组上。 */
    const cbo = !!camp.dailyBudget;
    /* 2026-11-30 真机（act_900000000000026，khelo.xlsx）补的一条：
       CBO 系列**不发** bid_strategy 时，Meta 的默认不是「最高成交量」，而是
       LOWEST_COST_WITH_BID_CAP。它一转成竞价上限，广告组就必须带 bid_amount，
       而插件这边「系列没策略 ⇒ 组也不带金额」——于是整组被 100/1815857
       「缺少竞价金额：必须在 bid_amount 字段中提供竞价上限或目标费用」打回，
       一个系列里一条组都建不出来（当时表里写的是 Cost per result goal，
       没被认出来 → 策略空 → 系列不发 → Meta 自己选了 BID_CAP）。
       所以 CBO 下必须显式表态：没策略就发最低成本，别让 Meta 替我们选。
       实测：CBO + 显式 LOWEST_COST_WITHOUT_CAP + 组不带金额 → 200 建成。 */
    if (cbo) cBody.bid_strategy = camp.bidStrategy || 'LOWEST_COST_WITHOUT_CAP';
    /* 加速投放的落点跟预算模式绑死：
       - 系列有预算（CBO）→ 只能发在**系列**上。发到广告组上 Meta 回
         1885616「当预算是设置在其所属的广告系列中时，不支持使用加速型调控的广告组」。
       - 广告组预算（ABO）→ 只能发在**广告组**上（见下面建组那段）。
       而且只有「竞价上限（BID_CAP）」配得上加速：自动竞价回 1885018、
       成本上限回 2446193。系列里只要有一条组不加速就不发——加速是系列级的开关，
       没法逐组选。 */
    const accelAll = (camp.adsets || []).length > 0
      && (camp.adsets || []).every(function (s2) { return s2 && s2.accelerated; });
    if (cbo && /BID_CAP$/.test(String(camp.bidStrategy || '')) && accelAll) {
      cBody.pacing_type = j(['no_pacing']);
    }
    /* 下面建广告组时，表里没填策略的会兜 LOWEST_COST_WITHOUT_CAP（不兜就整组被拒在
       2490487）。兜了必须说一声——不然用户以为自己填的策略生效了，或者以为
       「我没填它怎么建出来了」。只在 ABO 下算：CBO 的策略在系列上，广告组本来就不发。 */
    if (!cbo) {
      const noStrategy = (camp.adsets || []).filter(function (s) { return !(s && s.bidStrategy); }).length;
      if (noStrategy) {
        out.warnings = out.warnings || [];
        out.warnings.push('这个系列有 ' + noStrategy + ' 个广告组没填「竞价策略」，'
          + '已按「最低成本、不设上限」（LOWEST_COST_WITHOUT_CAP）建。'
          + '要给某个组用别的策略，在表的 Ad Set Bid Strategy 列填上再建。');
      }
    }
    /* Meta 把 is_adset_budget_sharing_enabled 变成了 ABO 系列的必填项：
       没有系列预算时不给这个字段，直接拒 —— code 100 / subcode 4834011
       「必须在 is_adset_budget_sharing_enabled 字段中指定 True 或 False」。
       字面像在问「要不要共享广告组预算」，实际是在说「你没设系列预算，得明确表态」。

       实测（act_900000000000024，v21 / v22 / v23 / v24 行为完全一致，所以不是版本问题）：
         · ABO 不给字段  → 400 / 4834011
         · ABO 给 false  → 200
         · CBO 不给字段  → 200
         · CBO 给 false  → 200
         · CBO 给 true   → 400 / 4834002「广告系列预算不能使用广告组预算共享」
       所以统一发 false：ABO 必须给，CBO 给了也不冲突，而 true 在 CBO 下必被拒。
       表里绝大多数是 ABO（预算在广告组），以前每一轮都在这里被整批拒掉。 */
    cBody.is_adset_budget_sharing_enabled = 'false';
    report('campaign', { phase: 'start' });
    const campaignId = await createNode('campaign', 'act_' + act + '/campaigns', cBody);
    out.campaign = { id: campaignId, name: camp.name };
    await checkpoint();

    /* 两层并发的乘积，才是「这一个系列同时在飞的请求数」。真正该定的是这个乘积，
       不是任意一层——只压一层，换个表的形状就会掉进全串行。

       表里两种形状都要能跑开：
         · 「1 个组 8 条广告」——组只有 1 个，全部并行额度必须落在组内；
         · 「8 个组每组 1 条」——组内没得并行，额度必须落在组间。
       之前把 adConc 写死成「组并发大于 1 就把组内压到 1」，第一种形状就退化成
       一条接一条地建，比重建前（组内 2）还慢。现在按形状算：先按组数分配，
       剩下的额度全给组内，乘积恒等于 flight。

       flight 是这个系列「同时在飞的请求数」，全局并发 = popup 的「同时建几个系列」
       × flight。再往上撞 Meta 账户级频率限制的代价是 368——整户停摆 30-60 分钟，
       比多等几秒贵得多。

       2026-11-26 实测把默认值从 3 提到 4：多语言的广告是内联创意建的
       （`POST /ads` 的 creative 直接给 asset_feed_spec，见 2.7.15），
       Meta 那边要现场展开语言规则，单条要 12~16 秒——是单语言的四倍。
       一份「3 组 × 每组 5 条」的多语言表，flight=3 时组间 3 路并发、
       组内串行，15 条要 70 秒上下；提到 4 之后组内能分到 2 路，
       同样 15 条约 40 秒。默认 4 × 面板最多 4 个系列 = 16 路，
       还在「撞 368 不值」和「多等一倍」之间偏前者一点。
       面板那个旋钮拧到 4 时再给到 6（明确表达了「我要快」的意思）；
       拧到 1 时压到 2——用户拧到 1 的意图是「一个一个来」，
       组间就不该还是 4 路在飞（组内已经被 adCap 压成 1 了）。 */
    /* 用 == null 判「没给」而不是 || ——传 0 的意图是「别并行」，|| 会把它吞掉当默认值，
       想关掉并发的人反而拿到最大并发。 */
    const concKnob = Math.max(1, Math.min(6, Number(opts.adConc == null ? 3 : opts.adConc) || 3));
    const flight = Math.max(1, Math.min(8, Number(opts.flight == null ? (concKnob <= 1 ? 2 : concKnob >= 4 ? 6 : 4) : opts.flight) || 1));
    const setsInCamp = (camp.adsets || []).length;
    let adsInSet = 0;
    (camp.adsets || []).forEach(function (s) { adsInSet = Math.max(adsInSet, (s.ads || []).length); });
    const setConc = Math.max(1, Math.min(Math.min(setsInCamp || 1, flight), Number(opts.setConc == null ? Infinity : opts.setConc) || 1));
    /* opts.adConc 是 popup 那个「同时建几个系列」的旋钮，它现在同时是这一层的天花板：
       用户把它拧到 1 的意图是「一个一个来」，不能因为组间/组内重新分配又变成 4 路。
       注意「上限」不是「配额」——拧到 4 不会把 flight 抬上去，只是不额外压。 */
    const adCap = Number(opts.adConc == null ? Infinity : opts.adConc) || Infinity;
    const adConc = Math.max(1, Math.min(Math.min(adsInSet || 1, adCap), Math.floor(flight / setConc) || 1));
    const buildOneSet = async function (set, setIndex) {
      if (rebuildStop || out.fatal) return;
      if (opts.shouldStop && await opts.shouldStop()) { out.stopped = true; return; }
      /* plan 标了 skip 的组不建（目前只有「排期日期不存在」这一种，见 06/plan.js timeStateOf）。
         必须在这里拦住，而不是「建了但少发一个字段」：把 02/30 悄悄进位成 03/02 建出去，
         比不建更贵——错的排期没人看得出来。跳过会让这一轮 complete 为假，
         面板上会显示「还有组没建完」，用户改完表再续建就行。 */
      if (set.skip) {
        out.errors.push('广告组「' + set.name + '」没建：' + (set.skipReason || '计划里标了跳过'));
        report('adset', { phase: 'done', set: set.name, setIndex: setIndex, skipped: true });
        return;
      }
      report('adset', { phase: 'start', set: set.name, setIndex: setIndex });
      /* 主页信息：有没有绑定 Instagram 商业账户，决定创意要不要 instagram_user_id、
         以及版位能不能带 instagram（没 IG 还留 IG 版位，Meta 建广告会报 1772103）。

         一个组里可能有多个主页：帖子广告的主页跟着帖子自己的 owner 走。
         而版位是组级一次性的决策——组建好之后就改不了了。
         只看组默认主页的话，「第一条没 IG、第二条有 IG」的组会被整个排除 Instagram，
         后面的广告即使查到了自己的 IG 也补不回来。
         所以这里把组内每个主页都问一遍：anyIg 决定版位，igId 只放组默认主页的，
         创意上的 instagram_user_id 必须属于那条广告自己的主页，不能借用别人的。 */
      let igId = '';
      let anyIg = false;
      /* 表里指定了 Instagram 身份（`Instagram Account ID` / `(New)` 两列，见 06/plan.js），
         版位就允许带 instagram —— 不再依赖「这个主页绑没绑 IG」现查的结果。
         这是 codex 第 9 条口径 A 的另一半：只把 igId 塞进创意、却没让 anyIg 变真，
         版位里就没有 instagram，等于白挂一个账户。 */
      const tableIg = (set.ads || []).map(function (a) { return String((a && a.igId) || ''); }).filter(Boolean);
      /* 表里那些号是不是真能挂在这个户上，先问一次 /act_X/instagram_accounts。
         挂不上的号不许让 anyIg 变真：版位是组级一次性的，带上了 instagram、
         创意里却没有一个能用的 IG 身份，Meta 建广告就回 1772103。
         `acctIg` 留给广告级复用（可能是 null = 清单没读到，那就不裁）。 */
      const acctIg = tableIg.length ? await accountInstagram(act, opts.runId) : null;
      /* acctIg 为空 Set 时跟 null 一样当「没查着」：2026-11-28 三个户的
         act_X/instagram_accounts 全回 {"data":[]}，可 17841449569326273 建创意照样 200。
         照空清单过滤会把 anyIg 判成 false，版位里就不带 instagram —— 白挂一个 IG 身份。 */
      const usableTableIg = (acctIg && acctIg.size)
        ? tableIg.filter(function (id) { return acctIg.has(String(id)); })
        : tableIg;
      if (usableTableIg.length) anyIg = true;
      const setPages = [];
      (set.ads || []).forEach(function (a) {
        const p = (a && a.pageId) || set.pageId;
        if (p && setPages.indexOf(p) < 0) setPages.push(p);
      });
      if (!setPages.length && set.pageId) setPages.push(set.pageId);
      for (const pg of setPages) {
        try {
          const got = await pageInstagram(pg);
          if (got) {
            anyIg = true;
            if (pg === set.pageId) igId = got;
          }
        } catch (e) {
          /* 降级可以，静默不行：把原因写进结果，用户知道这个主页的 IG 没读到。 */
          out.errors.push('主页 ' + pg + '：' + ((e && e.message) || e) + '。这个主页按「只投 Facebook 版位」算，如果它确实绑了 IG，刷新后重试');
        }
      }
      /* 组默认主页那一条广告在表里写了 IG，就用它当组级 igId（创意降级链里
         「去掉 Instagram 绑定」那一档会用到组级值）。表里没写才用现查到的。
         注意只在「表里写了」时覆盖：现查到的 also 有效，不该被空值抹掉。 */
      (set.ads || []).forEach(function (a) {
        if (!a) return;
        const p = a.pageId || set.pageId;
        if (p === set.pageId && a.igId && igId !== String(a.igId)) igId = String(a.igId);
      });

      const targeting = {
        geo_locations: { countries: (set.countries || ['US']).map((c) => String(c).toUpperCase()) },
        age_min: set.ageMin || 18,
        age_max: set.ageMax || 65,
      };
      /* 表里的 Location Types（Home / Recently visited / Frequently visited）。
         不填 Meta 自己按「所有位置类型」投；表里有值就只投这几类。 */
      if (set.locationTypes && set.locationTypes.length) {
        targeting.geo_locations.location_types = set.locationTypes.slice();
      }
      if (set.genders && set.genders.length) targeting.genders = set.genders;
      /* 赋能型受众标记（Advantage Audience）。v18+ 起这个字段必须显式给值，
         不传有些广告户会直接回「必须设置赋能型受众标记
         targeting_automation.advantage_audience」，整组广告建不出来
         （鲸投 docs/HANDOVER.md:791 记的是「广告组 100% 建不出来」，
         它在 src/main/fb/campaign.ts:52-54 补的，真机踩过）。
         原来这里一律发 0，理由写的是「表里没有『要不要让 Meta 自己扩量』这个意图」——
         这句话是错的：官方导出的表里有「Advantage Audience」列（1/0），
         A 表那一列就是 1（开）。一律发 0 等于把用户表里开着的东西替他关掉，
         建出来的广告组跟他手上的原表不是一回事。
         现在按表发：表里有这一列就用表值；表里没有（老表 / 别的导出器）才兜 0。

      为什么兜 1（2026-11-26 用户拍板：两边统一跟 Meta 当前默认）：
      Meta 文档：v23.0 起这个字段「默认 1，或必须显式给 1/0」。以前这里兜的是 0，
      理由是「v23 之前这字段是 optional、Advantage+ 是 opt-in，那时候导出的表里没有这一列，
      对应原广告组是没开的，发 0 才是保真」。这个理由本身成立，但它只在**表里真的没有这一列**
      时才起作用；而用户手上的四份真表全都有这一列、值全是 1。
      两条口径摆在一起比过：一条是「保真原表」，一条是「跟当前默认」，都站得住。
      用户选了后者——兜 1 和鲸投 fbExport.ts 的 toBool(get('Advantage Audience'), true) 一致，
      同一个账户用两个工具不会建出两种受众宽度的组。
      **表里有这一列时永远按表发**，所以这条只在表缺列时才生效。 */
      targeting.targeting_automation = {};
      targeting.targeting_automation.advantage_audience =
        (set.advAudience === 1 || set.advAudience === 0) ? set.advAudience : 1;
      /* Individual Setting（age: On, gender: On）：单独关掉某一项扩量。
         表里没有就不发，交给 Meta 按 advantage_audience 统一处理。
         2026-11-26 实测：v22.0 收下了不报错，但回读 targeting 里没有这个键——
         也就是当前版本会静默忽略它。留着发（不同版本/账户可能认），
         但别指望它生效；真要在意的去后台手点。 */
      if (set.individualSetting) {
        targeting.targeting_automation.individual_setting = set.individualSetting;
      }
      /* 版位：表里写了就按表发，一个字都不改；表里没写就**不发**，交给 Meta 用默认
         （进阶赋能型版位——它自己按预估效果挑平台）。

         2026-11-26 用户明确要求「表里什么样就给我导什么样，不要改」。以前的 else 分支
         手填了 ['facebook','audience_network','messenger']，等于替用户关掉了进阶赋能型版位 ——
         Meta 后台「版位」区块右上角会直接显示「进阶赋能型功能已关」，用户看到的就是这个。
         当时加兜底的理由是不想撞 1772103（主页没绑 IG 却留着 IG 版位），这个理由成立，
         但代价是「用户没要求过的事被做了」——比一条能被解释的报错更贵。

         现在改成：不改，只在他真会撞的时候提前说一句（见下面那段 warnings）。
         hintFor() 里 1772103 的文案也一并改口，不再说「已自动只投 Facebook 版位」。 */
      if (set.platforms && set.platforms.length) {
        targeting.publisher_platforms = set.platforms;
      }
      if (!anyIg) {
        out.warnings.push('「' + set.name + '」这一组的页主都没绑 Instagram 商业账户，' +
          '表里也没有版位列 —— 版位就留给 Meta 按默认（进阶赋能型版位）自己挑。' +
          '如果建广告时回 1772103，说明它挑了 Instagram 版位而这个主页投不了：' +
          '在表的 Publisher Platforms 列写上 Facebook, Audience Network, Messenger 再重建，' +
          '或者先给主页绑 IG。');
      }
      if (set.facebookPositions && set.facebookPositions.length) targeting.facebook_positions = set.facebookPositions;
      if (set.instagramPositions && set.instagramPositions.length) targeting.instagram_positions = set.instagramPositions;
      if (set.devices && set.devices.length) targeting.device_platforms = set.devices;
      if (set.customAudiences && set.customAudiences.length) {
        targeting.custom_audiences = set.customAudiences.map((id) => ({ id: String(id) }));
      }
      if (set.excludedAudiences && set.excludedAudiences.length) {
        targeting.excluded_custom_audiences = set.excludedAudiences.map((id) => ({ id: String(id) }));
      }
      /* 组与广告的状态：表里「Ad Set Run Status」优先，没写才看面板 #rbLive
         （true=组和广告都开、系列暂停；false=全暂停）。广告自己那一层在
         adBody 里再判一次（ad.status 优先），见下面。 */
      const childStatus = statusOf(set.status, opts.liveChildren === false ? 'PAUSED' : '', 'ACTIVE');
      const sBody = {
        name: set.name,
        campaign_id: out.campaign.id,
        status: childStatus,
        optimization_goal: set.optimizationGoal || 'OFFSITE_CONVERSIONS',
        billing_event: set.billingEvent || 'IMPRESSIONS',
        targeting: j(targeting),
      };
      /* 预算：系列已设 CBO 时 plan 已经把广告组预算清掉；这里只兜一层，别让两者同时出现在请求里。
         终身预算必须配结束时间，否则 Meta 直接拒。 */
      if (set.dailyBudget && !camp.dailyBudget) sBody.daily_budget = String(set.dailyBudget);
      if (set.lifetimeBudget && !camp.dailyBudget && !set.dailyBudget) {
        if (set.endTime) sBody.lifetime_budget = String(set.lifetimeBudget);
        else out.errors.push('广告组「' + set.name + '」是终身预算但没有结束时间，已按日预算处理或无预算建；补 Ad Set Time End 列');
      }
      /* 排期（2026-11-27 用户口径：「要和目标户当地时间一致」）。
         三条规矩：
           1) 拿到账户时区 → 一律按目标户当地时间换算，不带偏移的 ISO 也走这条；
           2) 拿不到账户时区（tzOff === null）→ 宁可不排期，也别拿本机时区悄悄顶上。
              以前这里 else 分支用的是 plan 那个「按这台电脑猜」的 startTime，
              机器在 UTC+8、户在 UTC-3 就会差 11 小时，而且一声不响（codex 第 7 条）；
           3) 日期本身不存在（02/30）→ plan 已经把这一组标 skip，这里不发。 */
      if (!set.skip) {
        if (set.startTimeRaw) {
          if (tzOff !== null) {
            const stFixed = isoTimeIn(set.startTimeRaw, tzOff);
            if (stFixed) sBody.start_time = stFixed;
            else out.errors.push('广告组「' + set.name + '」的「Ad Set Time Start」是「'
              + set.startTimeRaw + '」，按目标户时区算不出有效时间，这一项没发（不排期）。'
              + '写成 11/26/2026 6:53:29 pm 或 2026-11-26T18:53:29-05:00 再重建。');
          } else if (set.startTimeState === 'ok') {
            out.errors.push('广告组「' + set.name + '」有开始时间「' + set.startTimeRaw
              + '」，但没读到这个广告户的时区偏移，无法确认它是当地时间几点——'
              + '这一项没发（不排期），免得按这台电脑的时区算错一大截。'
              + '确认户时区正常后重建这一组，或者把这一列写成带偏移的 2026-11-26T18:53:29-05:00。');
          }
        }
        if (set.endTimeRaw) {
          if (tzOff !== null) {
            const enFixed = isoTimeIn(set.endTimeRaw, tzOff);
            if (enFixed) sBody.end_time = enFixed;
            else out.errors.push('广告组「' + set.name + '」的「Ad Set Time End」是「'
              + set.endTimeRaw + '」，按目标户时区算不出有效时间，这一项没发。');
          } else if (set.endTimeState === 'ok') {
            out.errors.push('广告组「' + set.name + '」有结束时间「' + set.endTimeRaw
              + '」，但没读到这个广告户的时区偏移，这一项没发（免得算错）。');
          }
        }
      }
      /* 归因窗口：01 的「高级」写进表里的 Attribution Spec，重建时得原样带回去，
         不然出来的广告组一律用 Meta 默认归因，跟原表不是一回事。 */
      if (set.attributionSpec && set.attributionSpec.length) {
        sBody.attribution_spec = j(set.attributionSpec);
      }
      /* bid_strategy 的分层：CBO（系列自己有预算）时策略只在系列上发；
         ABO（预算在广告组）时系列上根本挂不住策略（1885737），必须发到每个广告组。
         bid_amount / bid_constraints 反过来永远是广告组级的，必须跟着每个组各发一次：
         系列说了「用 bid cap」而组里没给金额，Meta 直接回 subcode 2490487 整组打回。
         plan 那边已经把「缺参数的系列」降级成最低成本，这里照着发即可。

         关于 CBO 时组上不发策略这件事，2026-11-28 真机把四种组合都跑了一遍
         （act_900000000000002，跑完即删）：
           A 系列发 LOWEST + 组不发        → 全 200  ✅（就是现在这个行为）
           B 系列发 LOWEST + 组也发 LOWEST → 全 200  ✅（重复也不报错）
           C 系列不发 + 组发 LOWEST        → 组 400 `100/1815857 缺少竞价金额`
           D 系列发 BID_CAP + 组发 LOWEST  → 组 400 同 1815857
         所以「组上不发」不是为了避免冲突（B 案证明重复无害），而是因为
         CBO 下 Meta 只认系列那一个策略，组上重复发纯属多写一遍；
         真正会挂的是「系列和组都不发」。以前这里的注释写的是「组上重复会判冲突」，
         那句话是错的，已按实测改掉——别让下一个人照着一条错的经验去改代码。 */
      /* 实测（三个户 act_900000000000010 / act_900000000000012，v21~v24 一致）：
         ABO 广告组**不给** bid_strategy 一律 100/2490487「竞价策略需要设置竞价金额
         或竞价限制」。字面像在要 bid_amount，其实是压根没读到策略，于是按
         「说了要用 bid cap 却没给金额」处理。给 LOWEST_COST_WITHOUT_CAP 就 200。
         所以这里不能「有就发、没有就跳过」——表里两列都空时整组必被拒，
         以前面板上一句提示都没有。兜一个最低成本：不设上限，广告能建能投。 */
      if (!cbo) sBody.bid_strategy = set.bidStrategy || 'LOWEST_COST_WITHOUT_CAP';
      /* bid_amount 只允许出现在 bid cap / cost cap 下。表里填了金额却忘了填策略时，
         以前会照着发——那也是 2490487。策略不匹配就不发，plan 已经提示过。 */
      const capMode = /(BID_CAP|COST_CAP)$/.test(String(set.bidStrategy || camp.bidStrategy || ''));
      if (set.bidAmount && capMode) sBody.bid_amount = String(set.bidAmount);
      /* ROAS 目标：Meta 只认 bid_constraints.roas_average_floor（倍数 ×10000 的整数），
         且优化目标必须已经是 VALUE，plan 那边两样都核过了才留到这力。 */
      if (set.bidNeed === 'roas' && set.roasFloor) {
        sBody.bid_constraints = j({ roas_average_floor: Number(set.roasFloor) });
      }
      const ids = identities(set, act, out.warnings);
      if (ids) sBody.regional_regulation_identities = ids;
      /* LANGUAGE 素材按语言规则选取；保持普通广告组，允许同组多条广告。 */
      if (set.pixelId) {
        sBody.promoted_object = j({ pixel_id: set.pixelId, custom_event_type: set.event || 'PURCHASE' });
      }
      /* 加速投放：Meta 只认「竞价上限（LOWEST_COST_WITH_BID_CAP）+ pacing_type=['no_pacing']」。
         2026-11-27 实测：自动竞价回 1885018「加速投放不支持自动竞价」，
         成本上限回 2446193「Accelerated Delivery is not compatible with the bid strategy」，
         只有 BID_CAP 能真的把 no_pacing 写进去（回读确认 pacing_type=["no_pacing"]）。
         表里写着加速但策略不匹配时不硬发——发了也是被拒，不如按标准建并把话说明白。 */
      if (set.accelerated) {
        const strat = String(sBody.bid_strategy || set.bidStrategy || '');
        if (cbo) {
          /* CBO 的加速已经发在系列上了（见建系列那段）。这里再发一次是 1885616。
             会走到这里只有两种：策略不是竞价上限，或者同系列里只有部分组要加速。 */
          const seriesStrat = String(camp.bidStrategy || '');
          if (!/BID_CAP$/.test(seriesStrat)) {
            (out.warnings = out.warnings || []).push(set.name + '：表里写着加速投放，'
              + '但这个系列用的是「' + (seriesStrat || '默认策略') + '」竞价策略。'
              + 'Meta 只允许「竞价上限」配加速投放（自动竞价回 1885018，成本上限回 2446193），'
              + '这一组按标准投放建。真要加速：把表里 Campaign Bid Strategy 改成 Bid cap。');
          } else if (!((camp.adsets || []).length && (camp.adsets || []).every(function (s2) { return s2 && s2.accelerated; }))) {
            (out.warnings = out.warnings || []).push(set.name + '：这个系列里有组要加速、有组不要，'
              + '而加速是**系列级**的开关（系列有预算时只能整系列一起开）。'
              + '这一组仍按表里的意图建，但整个系列没有开加速。'
              + '要加速：把这一系列所有组都写成加速，或者把预算放到广告组上再逐组设。');
          }
        } else if (/BID_CAP$/.test(strat)) {
          sBody.pacing_type = j(['no_pacing']);
        } else {
          (out.warnings = out.warnings || []).push(set.name + '：表里写着加速投放，'
            + '但这个系列用的是「' + (strat || '默认策略') + '」竞价策略。'
            + 'Meta 只允许「竞价上限」配加速投放（自动竞价回 1885018，成本上限回 2446193），'
            + '这一组按标准投放建。真要加速：把表里 Campaign Bid Strategy 改成 Bid cap。');
        }
      }
      const setKey = 's:' + setIndex;
      const setId = await createNode(setKey, 'act_' + act + '/adsets', sBody);
      if (!out.adsets.some(s => s.id === setId)) out.adsets.push({ id: setId, name: set.name });
      await checkpoint();

      if (rebuildStop) { out.stopped = true; return; }
      const buildOneAd = async function (ad, adIndex) {
        if (rebuildStop || out.fatal) return;
        /* 单条计时：界面上「已跑 N 秒」只说明等待，说不清是快还是卡。
           带上每条实际耗时，人才能判断「慢」是这条本身重（多语言、封面要下载上传）
           还是全网都慢（该调小并发）。 */
        const tAd = Date.now();
        report('ad', { phase: 'start', ad: ad.name, set: set.name, setIndex: setIndex, adIndex: adIndex });
        /* 一条广告一条创意：多语言全塞进同一个 asset_feed_spec（asset_customization_rules）。
           创意被拒就是这条失败，不降级成单语言——缺语言位的广告比报错更难发现。 */
        let parts;
        /* 主页在创意上：每条广告用它自己那行的主页，退回组默认。
           adIg 必须是这条广告自己主页的 IG —— 借用组里别的主页查到的不行，
           那条 IG 账户不属于这个 page_id，Meta 会拒。 */
        const adPage = ad.pageId || set.pageId;
        /* 口径 A（2026-11-27 用户定）：表里写了 Instagram 身份就照表用，
           没写才回落到「这条广告自己主页绑的那个」。
           以前一律现查，于是表里指定的 IG 被静默忽略、主页没绑 IG 就一个都不挂
           （codex 第 9 条）。表里那一列是全局账户号，理论上可能不属于这条广告的
           主页——那种情况 Meta 会回 1772103，创意降级链里有「去掉 Instagram 绑定」
           一档兜住，不会卡死整条广告。 */
        let adIg = String(ad.igId || '');
        if (!adIg) {
          adIg = adPage && adPage === set.pageId ? igId : '';
          if (adPage && adPage !== set.pageId) {
            try { adIg = await pageInstagram(adPage); } catch (e) {
              adIg = '';
              out.errors.push('主页 ' + adPage + '：' + ((e && e.message) || e) + '。这条按「只投 Facebook 版位」建');
            }
          }
        }
        /* 表里那个 IG 号在这户上挂不挂得上，提前问一次。
           2026-11-28 B555-3 实测：表里写 17841432781286864，单查它 200，
           带它建创意 400 (#100) must be a valid Instagram account id，
           而 /act_X/instagram_accounts 返回 {"data":[]} —— 这个户一个 IG 都没有。
           不提前裁的话，这条广告要拿同一个坏号把降级链前几档全撞一遍，
           最后报出来的还是一句英文，看不出「是这个号的问题」。
           清单查不到（null）就不裁：一次网络抖动不该让表里的指定失效。 */
        if (adIg) {
          const eligible = acctIg === null ? await accountInstagram(act, opts.runId) : acctIg;
          /* 清单「读到了但是空的」不等于「这个户没有能用的 IG」：2026-11-28 三个户
             的 act_X/instagram_accounts 全回 {"data":[]}，而 17841449569326273
             在那个户上建创意照样 200（回读 creative 也正常）。
             所以只在清单非空、且确实没有这个号时才裁——空清单当「没查着」。 */
          if (eligible && eligible.size && !eligible.has(String(adIg))) {
            /* 这里只能用 ad.name：这一段在 `const adName = ad.name + part.suffix` 之前
               （adName 在下面建创意那段才定义），写 adName 会 ReferenceError
               「adName is not defined」——2.7.30 加这一段时就是这么炸的（2026-11-28 用户截图）。 */
            (out.warnings = out.warnings || []).push('「' + ad.name + '」表里指定的 Instagram 账户 ' + adIg
              + ' 不在这个户的 IG 清单里（这个户有：' + Array.from(eligible).join('、') + '），'
              + '这条按「不挂 Instagram 身份」建——广告照建，只是不会以那个 IG 号的身份展示。'
              + '要让这条挂上，先在 Meta 后台把这个 IG 业务账户授权给这个户，'
              + '或者把表里那一列改成清单里那几个号之一。');
            adIg = '';
          }
        }
        /* 同一对「主页 + IG 号」在这一轮里已经撞过 1815202 了：别再拿它撞第二遍，
           直接按「不挂 IG」建。留一条痕说明为什么，别静默少挂一个身份。 */
        let igProbeMine = false;
        let igProbePage = '';
        /* 交结论要用当初 take 的那个号：try 里 adIg 可能被清空，
           清空后 settle 会拿空串去查 box，什么也查不到。 */
        let igProbeIg = '';
        /* 已经交出过确定结论（bad/badid）就别在收尾再发一次 ok ——
           同一条广告可能先被 Meta 拒了 IG、去掉 IG 之后又建成了，
           那是「这个配对不能挂」，不是「这个配对能用」（codex I3）。 */
        let igProbeDone = false;
        if (adIg && igMismatchKeys.has(igPairKey(adPage, adIg))) {
          (out.warnings = out.warnings || []).push('「' + ad.name + '」表里那个 Instagram 账户 ' + adIg
            + ' 跟主页 ' + adPage + ' 不是一对（这一轮前面已经撞过 1815202），'
            + '这条按「不挂 Instagram 身份」建。同一个主页只认它自己那一个 IG 号。');
          adIg = '';
        } else if (adIg && igBadKeys.has(igPairKey(adPage, adIg))) {
          /* 号本身就不合法（整列都该换），这一轮别再拿它撞——撞了也是 400。 */
          (out.warnings = out.warnings || []).push('「' + ad.name + '」表里那个 Instagram 账户 ' + adIg
            + ' 不是合法的 Instagram 账号 ID（这一轮前面已经撞过「must be a valid Instagram account id」），'
            + '这条按「不挂 Instagram 身份」建。表里那一列多半是 Meta 早就废弃的旧版号，'
            + '要挂 IG 就换成官方导出里 17841 开头的新号。');
          adIg = '';
        } else if (adIg) {
          /* 并发闸：第一条去试，其余人等它的结论。这一条要是「试的那条」，
             就在下面建成功/被拒时把结论交出去（见 igPairProbeSettle 的两处调用）。 */
          const take = igPairProbeTake(adPage, adIg);
          igProbeMine = take.mine;
          igProbePage = adPage;
          igProbeIg = adIg;
          if (!take.mine) {
            /* 90 秒兜底定时器要能撤：take.promise 先结算时 race 不会取消另一支，
               每个等待方都会白留一个 90 秒 timer（codex I4）。 */
            let probeTimer = 0;
            const verdict = await Promise.race([
              take.promise,
              new Promise(function (r) { probeTimer = setTimeout(function () { r('unknown'); }, IG_PROBE_WAIT_MS); }),
            ]);
            try { clearTimeout(probeTimer); } catch (eT) {}
            if (verdict === 'bad') {
              (out.warnings = out.warnings || []).push('「' + ad.name + '」表里那个 Instagram 账户 ' + adIg
                + ' 跟主页 ' + adPage + ' 不是一对（同一个主页只认它自己那一个 IG 号），'
                + '这条按「不挂 Instagram 身份」建——广告能用，只是不会以那个 IG 号的身份展示。');
              adIg = '';
            } else if (verdict === 'badid') {
              (out.warnings = out.warnings || []).push('「' + ad.name + '」表里那个 Instagram 账户 ' + adIg
                + ' 不是合法的 Instagram 账号 ID（表里那一列多半是 Meta 早已废弃的旧版号），'
                + '这条按「不挂 Instagram 身份」建。要挂 IG 就换成官方导出里 17841 开头的新号。');
              adIg = '';
            }
          }
        }
        try {
          /* 续建时两个「已经做完」的情况都要先认出来，别白跑封面：
             · 广告建好了 → p:0 上有 id，这条整条跳过；
             · 只差广告（创意建好了）→ p:0 上有 creativeId，创意那一步
               createNode 会直接回已有 id、不发请求，封面也就不用解析了。
             封面解析是要真下载、真往目标户素材库上传的：页面刷新后
             ad.thumbHashes 必然丢了，每次续建都重传一遍等于拿素材库当垃圾桶。
             创意已建成时给一个占位 part 只为让下面的 p:index 循环跑起来，
             它的 body 不会被发出去（createNode 见到 creativeId 就短路）。 */
          const node0 = out.nodes[setKey + '/a:' + adIndex + '/p:0'];
          if (node0 && node0.id) {
            if (!out.ads.some((a) => a.id === node0.id)) {
              out.ads.push({ id: node0.id, name: ad.name, creativeId: node0.creativeId, ok: true });
            }
            return;
          }
          if (node0 && node0.creativeId) {
            parts = [{ body: { name: ad.name }, suffix: '', ad: ad, langs: ad.languages || [] }];
          } else {
            /* 这条广告要用的视频里有读不到的就别往下走了：省掉下载封面、
               往素材库传图、发建创意请求这三趟白跑，也别让报错指向封面。
               （实测：视频无效时 Meta 回 2013004，跟封面一点关系都没有。）
               只废这一条，其他广告照建。

               resolveVideo 会先试表里 Video ID 那一列，读不到再试 Permalink 里那个
               （2026-11-26 实测：这批表 30/30 的 Video ID 都是错的，Permalink 的
               30/30 都能用）。换成功了 ad 上的号已经被改掉，下面解析封面、
               建创意用的就是能用的那个。 */
            const rv = await resolveVideo(ad, act, opts.runId);
            recordVideoRecoveries(rv.recoveries);
            if (rv.recoveries && rv.recoveries.length) await checkpoint();
            if (rv.swapped && rv.vid) {
              out.warnings.push('「' + ad.name + '」表里 Video ID 那一列读不到（Meta 回「对象不存在或没有权限」），'
                + '已改用 Permalink 里的视频号 ' + rv.vid + '。'
                + '如果这一列本来是另一个视频，说明导出时写错了列——建出来的广告用的是 Permalink 那个。');
            }
            if (rv.state === 'denied') {
              const vid = rv.vid || adVideoIds(ad)[0] || '';
              if (vid && (out.unreadableVideos || []).indexOf(vid) < 0) (out.unreadableVideos || (out.unreadableVideos = [])).push(vid);
              const m = '视频 ' + vid + ' 在当前授权/通路不可读，后台原视频恢复暂未取得可用结果。'
                + '这条停在预检，未提交创建；不是素材永久失效或审核结果的判定。'
                + (rv.why ? '读取详情：' + rv.why : '');
              out.ads.push({ name: ad.name, ok: false, message: m, detail: rv.detail || null,
                phase: 'preflight', preflight: true, videoUnreadable: true });
              out.errors.push(ad.name + '：' + m);
              report('ad', { phase: 'fail', ad: ad.name, message: m, ms: Date.now() - tAd });
              return;
            }
            /* unknown（这次没问出来）不剪：交给建创意那一步去证——
               在那儿失败才是真凭据。 */
            /* 视频广告先解析封面，把目标户的 image_hash 挂到 ad 上。
               这一步放 try 里，是为了「这个视频取不到封面」只废掉这一条广告，
               而不是让整轮重建 fatal——后面几百条不该被一条视频拖死。
               out.covers 跟着存档走：已经传过的封面不重复上传。 */
            await prepareVideoThumbnails(ad, act, opts.runId, out.covers);
            parts = creativeBodies(set, ad, adPage, adIg);

          }
        } catch (e0) {
          /* 存档落盘失败不是「这条广告的问题」，往上抛：
             吞在这里会让任务带着一份过期的存档继续跑，续建时从头来一遍。 */
          if (e0 && e0.checkpointFailed) throw e0;
          recordVideoRecoveries(e0 && e0.videoRecoveries);
          if (e0 && e0.code === 'STOPPED') { out.stopped = true; await checkpoint(); return; }
          if (e0 && (e0.videoRecovery || e0.code === 'RESULT_UNKNOWN' || /^VIDEO_RECOVERY_/.test(e0.code || ''))) {
            out.fatal = e0.code; out.fatalMessage = e0.message;
          }
          const m0 = errText(e0);
          out.ads.push({ name: ad.name, ok: false, message: m0, detail: e0.detail || null, phase: 'preflight', preflight: true, code: e0.code || '' });
          if (out.fatal) await checkpoint();
          out.errors.push(ad.name + '：' + m0);
          report('ad', { phase: 'fail', ad: ad.name, message: m0, ms: Date.now() - tAd });
          return;
        }

        for (const [partIndex, part] of parts.entries()) {
          if (rebuildStop || out.fatal) return;
          const adName = ad.name + part.suffix;
          const nodeKey = setKey + '/a:' + adIndex + '/p:' + partIndex;
          if (out.nodes[nodeKey] && out.nodes[nodeKey].id) {
            const node = out.nodes[nodeKey];
            if (!out.ads.some(a => a.id === node.id)) out.ads.push({ id: node.id, name: adName, creativeId: node.creativeId, ok: true });
            continue;
          }
          let crId = '';
          let crNote = '';
          let crDegraded = false;
          /* 多语言创意不单独建，直接把 body 内联到 POST /ads 的 creative 里。
             2026-11-26 实测（act_900000000000017，多语言 asset_feed_spec）：
               · 先 POST /adcreatives 建创意 → 200，但随后 POST /ads 带着 creative_id
                 会被要「Instagram 业务账户」（code 100 · subcode 1772103），
                 因为创意进了户的动态创意素材库，那条路要 IG 校验；
               · 同一个 body 直接内联进 POST /ads 的 creative → 200 建成，
                 回读 asset_feed_spec 的 asset_customization_rules 两条完整保留
                 （is_default / locales:[50] / locales:[90] 都在）。
             所以多语言不需要 IG，也不需要降级成单语言——只是不能先建创意。
             判据用「body 里有没有 asset_feed_spec」：creativeBodies 只在多语言时给这个键，
             单语言是 object_story_spec、目录是 template_data、帖子是 object_story_id。 */
          let inlineCreative = (part.body && part.body.asset_feed_spec) ? part.body : null;
          /* 2.7.20：多广告主开关在创意 body 顶层（contextual_multi_ads.enroll_status）。
             单语言/目录/帖子走 createCreative，那段会给每一档补上；多语言是内联创意、
             根本不进 createCreative —— 于是面板勾了「多广告主」，建出来的广告里没有。
             2026-11-27 实测（act_900000000000017）：内联 body 顶层带
             {"enroll_status":"OPT_IN"} → 200 建成，回读 contextual_multi_ads 原样保留。
             这里复制一份再改，别动 part.body（后面多语言别处还要用）。 */
          /* 多语言内联创意不走 createCreative，这段单独补开关。
             **2026-12-02：恒写**，理由同 createCreative 里那段——不传 = Meta 默认纳入，
             面板没勾就等于没说话，等于关不掉。 */
          if (inlineCreative) {
            const on = opts.multiAdvertiser === true;
            const withFlag = {};
            Object.keys(inlineCreative).forEach(function (k) { withFlag[k] = inlineCreative[k]; });
            withFlag.contextual_multi_ads = j({ enroll_status: on ? 'OPT_IN' : 'OPT_OUT' });
            inlineCreative = withFlag;
          }
          try {
            if (!inlineCreative) {
            /* IG 判词回执：createCreative 在内部撞上「号不合法 / 跟主页配不上」时
               会立刻回调，这里把结论记进缓存、并通知并发闸的等待方 ——
               否则这条走的是「去掉 IG 之后建成」，收尾会广播 ok，
               后面每条又都拿着这个坏配对去撞（codex I3）。 */
            let crIgVerdict = '';
            const built = await createCreative(nodeKey, part, adPage, adIg, opts.multiAdvertiser, ad, function (v) {
              crIgVerdict = v;
            });
            if (crIgVerdict && igProbeIg) {
              if (crIgVerdict === 'bad') igMismatchKeys.add(igPairKey(adPage, igProbeIg));
              else igBadKeys.add(igPairKey(adPage, igProbeIg));
              if (igProbeMine) {
                igPairProbeSettle(igProbePage, igProbeIg, crIgVerdict);
                igProbeDone = true;
              }
            }
            crId = built.id; crNote = built.note || ''; crDegraded = !!built.degraded;
            /* 刚建成的创意也占位：同表里下一个同名广告回查时不许把它认走 */
            if (crId) claimed.add(String(crId));
            if (crNote) (out.warnings = out.warnings || []).push(adName + '：' + crNote);
            if (built.degraded) {
              out.degraded = (out.degraded || 0) + 1;
              const nd = out.nodes[nodeKey] || (out.nodes[nodeKey] = {});
              nd.degraded = true;
            }
            /* IG 身份被丢掉这件事照样要留痕，只是不再拦住「按计划完成」——
               用户表里写了 IG 号，建出来的广告不挂 IG，这必须能看见。 */
            if (built.igDropped) {
              out.igDropped = (out.igDropped || 0) + 1;
              const nd = out.nodes[nodeKey] || (out.nodes[nodeKey] = {});
              nd.igDropped = true;
              (out.warnings = out.warnings || []).push(adName
                + '：表里那个 Instagram 账号号 Meta 已经不再认，这条按「只投 Facebook 版位」建了；'
                + '广告本身按表建好，只是不以那个 IG 号的身份展示。');
            }
            }
          } catch (e1) {
            if (e1.code === 'STOPPED') { out.stopped = true; return; }
            if (e1.code === 'RESULT_UNKNOWN') out.fatal = 'RESULT_UNKNOWN';
            /* 账户被临时封锁时，后面 55 条必然同样被拒，一条都别再发 */
            if (e1.code === 'TEMP_BLOCKED') {
              out.fatal = 'TEMP_BLOCKED';
              out.fatalMessage = 'Meta 临时限制了这个账户的广告创建功能（code 368 · subcode 3252001）。'
                + '本轮已经停下，没有继续把剩下的广告全撞一遍。'
                + '这不是表里的问题——等 30～60 分钟再点「重建到目标户」续建，或者换一个账户先跑。'
                + '已建好的系列/广告组/创意都在，续建会接着用，不会重复创建。';
              const first = errText(e1);
              out.ads.push({ name: adName, ok: false, message: first, detail: e1.detail || null });
              out.errors.push(adName + '：' + first);
              report('ad', { phase: 'fail', ad: adName, message: first, ms: Date.now() - tAd });
              return;
            }
            /* 只有这里才是「Meta 明确不让用」：建创意被拒、判词是 2013004。
               面板那句话（「N 个视频不让用、跳过 M 条」）靠这个字段，
               所以必须由真正的拒绝来填，不能由预检的「读不到」来填。 */
            if (videoDenied(e1)) {
              adVideoIds(ad).forEach(function (v0) {
                const v = String(v0 || '');
                if (v && (out.badVideos || []).indexOf(v) < 0) {
                  if (!out.badVideos) out.badVideos = [];
                  out.badVideos.push(v);
                }
              });
            }
            const first = errText(e1) + hintFor(errText(e1));
            out.ads.push({ name: adName, ok: false, message: first, detail: e1.detail || null,
              nodeKey: e1.code === 'RESULT_UNKNOWN' ? nodeKey : undefined });
            out.errors.push(adName + '：' + first);
            report('ad', { phase: 'fail', ad: adName, message: first, ms: Date.now() - tAd });
            continue;
          }

          /* 2026-11-27 codex 审查第 11 条：原来 const 声明在 try 内，catch 里读它必抛 ReferenceError，超时回查一次都发不出去。 */
          let adStatusSent = '';
          try {
            const adBody = {
              name: adName,
              adset_id: setId,
              /* 多语言：整个创意 body 内联（不需要 IG）；其余形态：creative_id */
              creative: inlineCreative ? j(inlineCreative) : j({ creative_id: crId }),
              /* 表里「Ad Status」写了就照表发；没写才跟组走。 */
              status: statusOf(ad.status, '', childStatus),
            };
            adStatusSent = adBody.status;
            /* 占位逻辑抽出来：原样建、降级后重试都要用同一套闸 */
            const grabAdId = function (nid) {
              /* 最后一道闸：同一个广告 ID 不许被两个逻辑节点共用。
                 续建时存档里的 id 已经占了位，这里撞上就说明服务端把两条广告当成了同一条。
                 占位必须就地做掉：同一个广告组里的广告是并发建的，等 createNode 返回再 set，
                 另一条早就用同一个 id 查过、发现「没人占」了。 */
              const id = String(nid);
              const boss = usedAdIds.get(id);
              if (boss && boss !== nodeKey) {
                const dup = new Error('这条广告的 id ' + id + ' 已经被节点 ' + boss
                  + ' 占用了，不能再算到「' + adName + '」头上。去 Ads Manager 核一下这两个广告是不是同一条。');
                dup.code = 'RESULT_UNKNOWN';
                throw dup;
              }
              usedAdIds.set(id, nodeKey);
            };
            let adId = '';
            try {
              /* 多广告主开关挂在创意上（见 createCreative），广告 body 不再带非官方字段 */
              adId = await createNode(nodeKey, 'act_' + act + '/ads', adBody, 'id', grabAdId);
            } catch (eIg) {
              /* 多语言现在走内联创意（见上面 inlineCreative），不该再撞 1772103。
                 真撞上了就是另一回事：Meta 不接受内联、非要一个 IG 业务账户。
                 这里不降级——降级会悄悄少几个语言位，比报错更难发现。
                 把原因和出路写清楚，让这条广告失败。 */
              /* 还有一种：表里那个 IG 号这户根本不认（(#100) must be a valid
                 Instagram account id，无 subcode）。这条路径是多语言内联创意，
                 不走 createCreative 的降级链，所以上面那支接不住它。
                 用户口径是「照建」，那就把内联 body 里的 IG 去掉重发一次——
                 广告建出来，只是不以那个 IG 身份展示，而且必须留痕。 */
              if (isBadInstagram(eIg) || igPageMismatch(eIg)) {
                /* 结论在这一刻就定了：这个号跟这个主页配不上、或者这个号本身不合法。
                   它跟「去掉 IG 之后这条广告还建不建得成」是两件事——
                   所以先记账、先通知等待方，然后再去重发（codex I2）：
                   原来等第二次 POST 成功才通知，第二次自己可能还要 180 秒，
                   而等待方只有 90 秒预算，等于白白多撞一次 400。 */
                const igV = igPageMismatch(eIg) ? 'bad' : 'badid';
                if (igV === 'bad') igMismatchKeys.add(igPairKey(adPage, adIg));
                else igBadKeys.add(igPairKey(adPage, adIg));
                if (igProbeMine) {
                  igPairProbeSettle(igProbePage, igProbeIg, igV);
                  igProbeDone = true;
                }
                /* 去掉 IG 重发一次。重发失败就按原始那条错报出去，
                   不把「去掉 IG 也没成」伪装成别的原因。 */
                const noIgBody = {};
                Object.keys(adBody).forEach(function (k) { noIgBody[k] = adBody[k]; });
                try {
                  const spec = JSON.parse(noIgBody.creative);
                  /* IG 在 object_story_spec 里（单语言/多语言/目录都在这儿），
                     不在顶层。原来这里 delete 顶层字段，等于什么也没删，
                     重发还是带着同一个号、再挂一次（2026-11-28 修）。 */
                  if (spec && spec.instagram_user_id) delete spec.instagram_user_id;
                  if (spec && spec.object_story_spec && typeof spec.object_story_spec === 'object') {
                    delete spec.object_story_spec.instagram_user_id;
                    delete spec.object_story_spec.instagram_actor_id;
                  } else if (spec && typeof spec.object_story_spec === 'string') {
                    try {
                      const oss = JSON.parse(spec.object_story_spec);
                      delete oss.instagram_user_id;
                      delete oss.instagram_actor_id;
                      spec.object_story_spec = j(oss);
                    } catch (eO) { /* 解析不了就别硬改，按原样再报一次 */ }
                  }
                  noIgBody.creative = j(spec);
                } catch (eP) { /* 解析不了就别硬改，按原样再报一次 */ }
                /* 用同一个 nodeKey 重发：这次是明确的 400（不是 RESULT_UNKNOWN），
                   createNode 的 catch 已经把 inflight 清掉了，同一个 key 可以再试。
                   换个 key 会把 id 记到存档里另一格，续建的「这一条有没有建成」就查不到。 */
                try {
                  adId = await createNode(nodeKey, 'act_' + act + '/ads', noIgBody, 'id', grabAdId);
                } catch (eR) {
                  if (isBadInstagram(eR) || igPageMismatch(eR)) throw eIg;
                  throw eR;
                }
                /* 多语言内联创意走这条路时也记一笔 igDropped：两种降级（创意链 vs 内联重发）
                   记的是同一件事，面板和存档只认一个口径，否则同一张表两次跑出来的数字不一样。 */
                out.igDropped = (out.igDropped || 0) + 1;
                {
                  const nd = out.nodes[nodeKey] || (out.nodes[nodeKey] = {});
                  nd.igDropped = true;
                }
                (out.warnings = out.warnings || []).push(adName
                  + '：表里那个 Instagram 账户号挂不上这条广告的主页（' + errText(eIg) + '），'
                  + '这条按「不挂 Instagram 身份」建了——广告能用，但不会以那个 IG 号的身份展示。'
                  + '要让这条挂上，先把表里那一列换成这个主页真正对应的 IG 号（同一个主页只认它自己那一个）。');
              } else {
                if (!needsIgAccount(eIg)) throw eIg;
                const igErr = new Error('这条广告 Meta 要 Instagram 业务账户'
                  + '（code 100 · subcode 1772103「请选择代表你的 Instagram 业务的账户或公共主页」），'
                  + '按多语言内联创意发出去仍然被拒。'
                  + '去 Meta 后台给这个户绑一个 Instagram 业务账户，'
                  + '或把表里这一行的语言位减成 1 个再重建。');
                igErr.detail = eIg.detail;
                throw igErr;
              }
            }
            if (igProbeMine && igProbeIg && !igProbeDone) igPairProbeSettle(igProbePage, igProbeIg, 'ok');
            usedAdIds.set(String(adId), nodeKey);
            claimed.add(String(adId));
            out.ads.push({ id: adId, name: adName, creativeId: crId, ok: true, degraded: crDegraded });
            await checkpoint();
            /* 建成这一条立刻报一次：不然外面看到的「广告 X/Y」要等整个系列落盘才动 */
            report('ad', { phase: 'ok', ad: adName, id: adId, degraded: !!crDegraded, ms: Date.now() - tAd });
          } catch (e3) {
            /* 存档落盘失败往上抛，别记成「这条广告失败」——理由同上面 catch (e0)。 */
            if (e3 && e3.checkpointFailed) throw e3;
            if (e3.code === 'STOPPED') { out.stopped = true; return; }
            /* 账户级封锁不挑阶段：创意那步被 368 拒、广告这步被 368 拒是一回事，
               一条都不许再发（越撞恢复越久）。 */
            if (isAccountBlocked(e3)) {
              out.fatal = 'TEMP_BLOCKED';
              out.fatalMessage = 'Meta 临时限制了这个账户的广告创建功能（code 368 · subcode 3252001）。'
                + '本轮已经停下，没有继续把剩下的广告全撞一遍。'
                + '这不是表里的问题——等 30～60 分钟再点「重建到目标户」续建，或者换一个账户先跑。'
                + '已建好的系列/广告组/创意都在，续建会接着用，不会重复创建。';
              const first = errText(e3);
              out.ads.push({ name: adName, ok: false, message: first, detail: e3.detail || null });
              out.errors.push(adName + '：' + first);
              report('ad', { phase: 'fail', ad: adName, message: first, ms: Date.now() - tAd });
              return;
            }
            /* 超时/断网：先按名字回查这条广告是不是其实建成了，命中就续着走 */
            if (e3.code === 'RESULT_UNKNOWN') {
              /* 广告的强证据是它挂的创意 ID：命中的那条如果用的是我刚建的创意，
                 基本可以确定是我建的，不是别人同名的另一条。
                 多语言走内联创意，没有创意 ID（crId 为空），这时只靠
                 广告组 + 名字 + 创建时间 + 投放状态四样，弱一档——
                 所以这种情况更该以「结果未知」报出来让人核，别硬认。 */
              const found = await findRecentByName('act_' + act + '/ads', adName, claimed, {
                adsetId: setId, since: runStartMs,
                want: { kind: 'ad', creativeId: crId, status: adStatusSent }
              });
              if (found) {
                /* 回查认回来的 id 也要过归属检查：它可能是存档里另一个节点已经建好的那条 */
                const owner2 = usedAdIds.get(String(found));
                if (owner2 && owner2 !== nodeKey) {
                  out.fatal = 'RESULT_UNKNOWN';
                  throw Object.assign(new Error('回查命中 ' + found + '，但这条广告已经算在节点 '
                    + owner2 + ' 上了，不能再算给「' + adName + '」。去 Ads Manager 核一下这两个广告是不是同一条。'),
                    { code: 'RESULT_UNKNOWN' });
                }
                claimed.add(String(found));
                usedAdIds.set(String(found), nodeKey);
                const node = out.nodes[nodeKey] || (out.nodes[nodeKey] = {});
                node.id = found; delete node.unknown; delete node.inflight;
                out.ads.push({ id: found, name: adName, creativeId: crId, ok: true });
                (out.warnings = out.warnings || []).push(adName + '：写入超时后按名字回查命中，已复用广告 ' + found);
                await checkpoint();
                report('ad', { phase: 'ok', ad: adName, id: found, ms: Date.now() - tAd });
                continue;
              }
              out.fatal = 'RESULT_UNKNOWN';
            }
            const m = errText(e3) + hintFor(errText(e3));
            out.ads.push({ name: adName, ok: false, message: m, detail: e3.detail || null,
              nodeKey: e3.code === 'RESULT_UNKNOWN' ? nodeKey : undefined });
            out.errors.push(adName + '：' + m);
            report('ad', { phase: 'fail', ad: adName, message: m, ms: Date.now() - tAd });
            /* 账户缺支付方式（1359188）：后面的广告必然同样失败，别把 56 条全刷一遍 */
            const sub = Number((e3.detail && e3.detail.error_subcode) || 0);
            if (sub === 1359188 || /支付方式|payment method/i.test(m)) {
              out.fatal = 'NEEDS_PAYMENT';
              out.fatalMessage = '这个户没有有效支付方式，Meta 不允许建广告。去「账单与支付」加一张卡再回来重跑（已建的创意会留在户里，不影响下次）。';
              return;
            }
          }
        }
      };
      await mapLimit(set.ads, adConc, buildOneAd);
      igPairProbeDrain();
      report('adset', { phase: 'done', set: set.name, setIndex: setIndex });
    };
    await mapLimit(camp.adsets, setConc, buildOneSet);    if (out.fatal) return out;
    if (rebuildStop) { out.stopped = true; return out; }
    const allBuilt = !out.stopped && !out.fatal && !out.errors.length && !!out.campaign
      && camp.adsets.every((set, si) => !!out.nodes['s:' + si]?.id && set.ads.every((ad, ai) => !!out.nodes['s:' + si + '/a:' + ai + '/p:0']?.id))
      /* 还有两条：同一层里不同节点不许指向同一个对象。
         旧存档里可能已经带着重复（上一版冲突没回滚），节点都有 id，上面那句看得过去，
         但它们其实是同一个广告组 / 同一条广告 —— 这不是「按计划完成」。 */
      && (function () {
        const setIds = [];
        const adIds = [];
        camp.adsets.forEach((set, si) => {
          const s = out.nodes['s:' + si];
          if (s && s.id) setIds.push(String(s.id));
          set.ads.forEach((ad, ai) => {
            const n = out.nodes['s:' + si + '/a:' + ai + '/p:0'];
            if (n && n.id) adIds.push(String(n.id));
          });
        });
        return new Set(setIds).size === setIds.length && new Set(adIds).size === adIds.length;
      })();
    /* 「建成了」和「按计划建成了」是两件事：
       降级兜底（退单语言、砍掉标题/描述/链接）也能让广告上线，但那已经不是表里写的那条了。
       所以 complete 只在零降级时为 true —— 自动开启（ACTIVE）和「重建完成」都挂在它上面，
       有降级就停下来让人看一眼。built 单独记「对象确实都建出来了」。 */
    out.built = allBuilt;
    /* 建完回读验货：POST 200 不等于能跑（2026-11-27 用户抓到 45/45「成功」全是
       WITH_ISSUES）。带硬错的不算按计划完成，免得勾着「建完把系列也开启」时
       把一批跑不了的广告直接开启。 */
    await verifyBuiltAds(act, out, opts.runId);
    out.complete = allBuilt && !out.degraded && !(out.verify && out.verify.bad > 0)
      && !(out.verify && out.verify.partial);
    if (out.degraded) {
      out.warnings = out.warnings || [];
      const nLang = out.langAligned || 0;
      const nCre = Math.max(0, out.degraded - nLang);
      const parts = [];
      if (nLang) parts.push('有 ' + nLang + ' 条是语言位视频读不到、把各语言位统一改引了同一枚能读的视频（不是被 Meta 拒，是那几个号这个户读不到）');
      if (nCre) parts.push('有 ' + nCre + ' 条是创意被拒后退到更简单的写法（语言位或标题/描述有缺失）');
      out.warnings.push(parts.join('；') + '。所以这一轮不算「按计划完成」，也不会自动开启投放。' +
        (nLang ? '要各放各的视频，先把那几个视频号换成这个户读得到的再单独重建这几条；' : '') +
        (nCre ? '要按计划来，改素材或补字段后单独重建这几条。' : ''));
    }
    /* 丢了 IG 身份这一轮照样算按计划完成（广告本身一条不少），所以不能混在 degraded 那段里，
       否则文案会说「不算按计划完成」，和 complete:true 自相矛盾。单独一条，把数字和出路写清。 */
    if (out.igDropped) {
      out.warnings = out.warnings || [];
      out.warnings.push('有 ' + out.igDropped + ' 条广告没挂上表里写的 Instagram 账号：'
        + '那一列填的是 Meta 早已废弃的旧版账号 ID，接口直接回「must be a valid Instagram account id」，'
        + '不认这个号。这些广告按「只投 Facebook 版位」建成了，其余字段（文案、标题、落地链接、'
        + '语言位、受众、预算）都按表来的，不计入失败，也不拦这一轮完成。'
        + '要挂 IG 版位：把官方导出里「Instagram Account ID (New)」那列（形如 x:17841449569326273）'
        + '补进表里，重建这几条。');
    }
    await checkpoint();
    report('campaign', { phase: 'done', complete: !!out.complete });
    return out;
  }

  const rebuildOwner = 'content-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const activeRebuilds = new Map();
  async function rebuildCoord(payload) {
    const r = await sendToBackground(Object.assign({ __m: 'm06' }, payload));
    if (!r || !r.ok) { const e = new Error(r && r.error || '后台任务状态没有响应，已停止'); e.code = r && r.code; throw e; }
    return r;
  }
  function trackedRebuildCampaign(camp, actId, opts) {
    if (!opts || !opts.planHash) {
      /* 这条路径（不带 planHash 的直连调用）没有存档可写，配额只能就地折成 fatal 结果，
         抛出去等于让调用方把「等窗口」当成程序出错。 */
      return rebuildCampaign(camp, actId, opts).then(result => ({ result })).catch(e => {
        if (e.code !== 'QUOTA_EXHAUSTED') throw e;
        return { result: { complete: false, fatal: 'QUOTA_EXHAUSTED', fatalMessage: e.message } };
      });
    }
    const key = opts.campaignKey || 'name:' + camp.name;
    const localKey = opts.runId + '/' + key;
    if (activeRebuilds.has(localKey)) return activeRebuilds.get(localKey);
    const pending = (async function () {
      const common = { runId: opts.runId, planHash: opts.planHash, actId, key, name: camp.name, owner: rebuildOwner };
      let claim = await rebuildCoord(Object.assign({ type: 'rebuildClaim' }, common));
      if (claim.saved.planHash !== opts.planHash || claim.saved.actId !== actId) throw new Error('重建存档与当前请求不匹配');
      if (!claim.claimed) {
        // 已有执行体持有系列，等待其落盘；不另发任何创建请求。
        while (claim.entry && claim.entry.owner) {
          await new Promise(r => setTimeout(r, 300));
          const read = await rebuildCoord(Object.assign({ type: 'rebuildRead' }, common));
          claim = read;
          if (claim.entry && claim.entry.owner) claim = await rebuildCoord(Object.assign({ type: 'rebuildClaim' }, common));
          if (claim.claimed) break;
        }
        if (!claim.claimed) {
          /* 等到的结果同样不能照抄：另一个标签页可能还在跑旧版本的判据，
             它落盘的 complete:true 一样能把归属校验绕过去。这一页没有执行权，不落盘，
             只把不成立的结果打成未知，让人看到具体冲突；下一轮进来就会走 rebuildCampaign 处理。 */
          const waited = (claim.entry && claim.entry.result) || {};
          const stale2 = waited.complete ? dupNodes(waited) : [];
          if (stale2.length) {
            const fixed = Object.assign({}, waited, {
              complete: false,
              built: false,
              fatal: 'RESULT_UNKNOWN',
              fatalMessage: '存档里记着「已完成」，但节点归属有重复，这个完成状态不作数：' + stale2.join('；')
                + '。去 Ads Manager 核一下这些 id 到底属于哪一条，把存档里对不上的那条清掉再点重建。',
            });
            fixed.errors = (fixed.errors || []).concat(fixed.fatalMessage);
            return { result: fixed, runId: opts.runId };
          }
          return { result: waited, runId: opts.runId };
        }
      }
      let entry = claim.entry;
      let result = entry.result;
      async function save(value, release, extra) {
        entry = Object.assign({}, entry, extra, { key, name: camp.name, result: value });
        await rebuildCoord(Object.assign({ type: 'rebuildSave', entry, release: !!release }, common));
      }
      try {
        /* 存档里写着「已完成」不能直接信：那是旧版本判的，判据可能比现在宽。
           归属有重复的系列先打回未知再落盘，下一轮就会走 rebuildCampaign 把冲突说清。 */
        if (result && result.complete) {
          const stale = dupNodes(result);
          if (stale.length) {
            result = Object.assign({}, result, {
              complete: false,
              built: false,
              fatal: 'RESULT_UNKNOWN',
              fatalMessage: '存档里记着「已完成」，但节点归属有重复，这个完成状态不作数：' + stale.join('；')
                + '。去 Ads Manager 核一下这些 id 到底属于哪一条，把存档里对不上的那条清掉再点重建。',
            });
            result.errors = (result.errors || []).concat(result.fatalMessage);
            await save(result, false, { error: result.fatalMessage, publishPending: false });
          }
        }
        if (!result || !result.complete) {
          result = await rebuildCampaign(camp, actId, Object.assign({}, opts, {
            resume: result,
            nodeCoord: msg => rebuildCoord(Object.assign({}, common, msg)),
            shouldStop: async () => (await rebuildCoord(Object.assign({ type: 'rebuildRead' }, common))).saved.stop,
            checkpoint: async value => {
              result = value;
              // 创建完成和待发布必须同次落盘，重载不能跳过用户选择的发布。
              await save(value, false, { error: '', publishPending: !!opts.active && !!value.complete });
            },
          }));
          await save(result, false, { error: '', publishPending: !!opts.active && !!result.complete });
        }
        if (entry.publishPending && result.complete && !rebuildStop) {
          if (opts.active) {
            const prior = result.activation || [];
            const ids = [result.campaign && result.campaign.id]
              .filter(id => id && !prior.some(x => x.id === id && x.ok));
            const activation = prior.filter(x => x.ok || ids.indexOf(x.id) < 0);
            for (const id of ids) {
              if (rebuildStop || (await rebuildCoord(Object.assign({ type: 'rebuildRead' }, common))).saved.stop) break;
              activation.push((await activate([id], opts.runId))[0]);
              result.activation = activation; await save(result, false);
            }
            entry.publishPending = ids.some(id => !activation.some(x => x.id === id && x.ok));
          } else entry.publishPending = false;
        }
        await save(result, true, { publishPending: !!entry.publishPending, error: '' });
        return { result, runId: opts.runId };
      } catch (e) {
        /* 配额用完：整轮停在这里，但不算「失败」，也不丢存档。
           直接抛出去只会让 popup 收到一条普通异常、把这一系列记进 bad；
           折成 fatal 落盘，界面才能说清「等窗口过去点续建」，而且下次进来还认这条存档。 */
        if (e.code === 'QUOTA_EXHAUSTED') {
          result = Object.assign({}, result || {}, {
            complete: false,
            fatal: 'QUOTA_EXHAUSTED',
            fatalMessage: e.message,
          });
          await save(result, true, { error: e.message });
          return { result, runId: opts.runId };
        }
        await save(result, true, { error: e.message });
        throw e;
      }
    })();
    activeRebuilds.set(localKey, pending);
    /* 删除执行权发生在 save 之后，且两层所有 worker 都已 settle，
       所以不存在「后台拒收在途结果」的窗口。 */
    pending.finally(() => activeRebuilds.delete(localKey)).catch(() => {});
    return pending;
  }

  /* ============ BM 商用素材文件夹（素材池来源） ============
     文档：/{business-id}/creative_folders、/{business-creative-folder-id}、
           /{business-id}/creatives（含商家图片与商家视频）
     这几条边在不同版本/权限下暴露的字段不完全一致，所以逐条试，谁先有数据用谁，
     并把试过的路径与错误一起带回去，方便在界面上说清楚为什么是空的。 */

  async function bizFolders(bizId) {
    const r = await getAll(String(bizId) + '/creative_folders',
      { fields: 'id,name,creative_count', limit: 100 }, 3);
    return (r.data || []).map(function (f) {
      return { id: String(f.id), name: f.name || String(f.id), count: Number(f.creative_count || 0) };
    });
  }

  function normalizeAsset(a) {
    const out = { id: String(a.id || ''), name: a.name || a.title || '' };
    const hash = a.image_hash || a.hash || '';
    const vid = a.video_id || '';
    if (hash) { out.type = 'image'; out.value = String(hash); }
    else if (vid) { out.type = 'video'; out.value = String(vid); }
    else if (/^\d{6,20}$/.test(out.id)) { out.type = 'video'; out.value = out.id; }
    else if (/^[0-9a-fA-F]{8,128}$/.test(out.id)) { out.type = 'image'; out.value = out.id; }
    else { out.type = 'unknown'; out.value = ''; }
    return out;
  }

  /* ---------------- 进度：拉取过程中给 popup 轮询用 ----------------
     大 BM 的素材库动辄几十页，界面只显示「正在读取…」会让人以为卡死。 */
  const folderProgress = { running: false, stage: '', path: '', page: 0, got: 0, images: 0, videos: 0, startedAt: 0, error: '' };

  function resetProgress(stage) {
    folderProgress.running = true;
    folderProgress.stage = stage || '';
    folderProgress.path = '';
    folderProgress.page = 0;
    folderProgress.got = 0;
    folderProgress.images = 0;
    folderProgress.videos = 0;
    folderProgress.error = '';
    folderProgress.startedAt = Date.now();
  }

  function progressSnapshot() {
    return {
      running: folderProgress.running, stage: folderProgress.stage, path: folderProgress.path,
      page: folderProgress.page, got: folderProgress.got,
      images: folderProgress.images, videos: folderProgress.videos,
      elapsed: folderProgress.startedAt ? Math.round((Date.now() - folderProgress.startedAt) / 100) / 10 : 0,
      error: folderProgress.error,
    };
  }
  /* —— 页面自己抓到的素材（06/folder-hook.js 从 MAIN world 递过来） ——
   * Graph 没有按文件夹读资产的边，所以「文件夹里有什么」只能靠页面请求。
   * 用户把那个文件夹在 BM 里打开、往下滚一屏，这里就会攒下它这一屏的素材。 */
  const captured = { assets: [], byFolder: {}, total: 0, hook: false, at: 0 };
  const captureWaiters = new Map();

  function absorbCap(d) {
    if (!d || d.__m !== 'm06cap') return;
    if (d.type === 'ready') { captured.hook = true; return; }
    if (d.type !== 'assets' || !Array.isArray(d.assets)) return;
    captured.hook = true;
    captured.at = Date.now();
    const fids = Array.isArray(d.folderIds) ? d.folderIds.filter((id) => /^\d{6,20}$/.test(String(id))) : [];
    if (fids.length !== 1) return;
    d.assets.forEach((a) => {
      if (!a) return;
      const hash = /^[0-9a-f]{32}$/i.test(String(a.hash || '')) ? String(a.hash) : null;
      const videoId = /^\d{6,20}$/.test(String(a.videoId || '')) ? String(a.videoId) : null;
      if (!hash && !videoId) return;
      const key = (hash || '') + '|' + (videoId || '');
      const item = { hash, videoId, name: String(a.name || ''), __k: key };
      if (!captured.assets.some((x) => x.__k === key)) captured.assets.push(item);
      fids.forEach((fid) => {
        const b = captured.byFolder[fid] || (captured.byFolder[fid] = []);
        if (!b.some((x) => x.__k === key)) b.push(item);
      });
    });
    captured.total = captured.assets.length;
    const waiter = captureWaiters.get(d.requestId);
    if (waiter && waiter.folderId === String(fids[0])) waiter.resolve();
  }

  function currentMediaFolder() {
    const u = new URL(location.href);
    const id = u.searchParams.get('object_id') || u.searchParams.get('creative_folder_id') || u.searchParams.get('folder_id') ||
      ((u.pathname.match(/\/(?:creative_folders?|folders?)\/(\d{6,20})/) || [])[1]) || '';
    return /^\d{6,20}$/.test(id) ? id : '';
  }

  function refreshCapturedFolder(folderId) {
    return new Promise((resolve) => {
      const id = 'cap-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      const timer = setTimeout(finish, 500);
      function finish() { clearTimeout(timer); captureWaiters.delete(id); resolve(); }
      captureWaiters.set(id, { folderId, resolve: finish });
      window.postMessage({ __m: 'm06cap', type: 'snapshotRequest', folderId, requestId: id }, '*');
    });
  }

  try {
    window.addEventListener('message', (ev) => {
      if (ev && ev.source === window) absorbCap(ev.data);
    });
  } catch (e) { /* 某些页面禁 postMessage，忽略 */ }

  function capturedAssets(fid) {
    const list = (fid && captured.byFolder[String(fid)]) || [];
    const images = [];
    const videos = [];
    list.forEach((a) => {
      if (a.hash) images.push({ hash: a.hash, name: a.name });
      else if (a.videoId) videos.push({ video_id: a.videoId, title: a.name });
    });
    return { images: images, videos: videos, total: list.length };
  }

  async function folderAssets(folderId, bizId, opts) {
    const o = opts || {};
    const fid = String(folderId || (o.capturedOnly ? currentMediaFolder() : '')).trim();
    const out = { folderId: fid, bizId: String(bizId || '').trim(), images: [], videos: [], meta: [], attempts: [], folder: null };

    resetProgress('准备中');

    /* 0) 页面已经抓到这个文件夹的素材，就直接用 —— 这才是「只要这个文件夹」 */
    if (o.capturedOnly && !fid) {
      folderProgress.running = false;
      out.error = '当前页面链接未识别出文件夹编号，请打开具体素材文件夹，或在采集框填写文件夹编号。';
      return out;
    }
    if (fid) await refreshCapturedFolder(fid);
    const cap = capturedAssets(fid);
    if (cap.total) {
      out.images = cap.images;
      out.videos = cap.videos;
      out.source = 'page';
      out.attempts.push({ label: '页面抓包（这个文件夹）', path: 'window', ok: true, n: cap.total });
      folderProgress.running = false;
      return out;
    }
    if (o.capturedOnly) {
      folderProgress.running = false;
      out.error = '文件夹 ' + fid + ' 尚未捕获到有明确归属的素材响应，请重新进入该文件夹并滚动加载后采集。';
      return out;
    }

    async function attempt(label, path, qs, maxPages, kind) {
      folderProgress.stage = label;
      folderProgress.path = path;
      folderProgress.page = 0;
      folderProgress.got = 0;
      try {
        const r = await getAll(path, qs, maxPages || 5, function (pr) {
          folderProgress.page = pr.page;
          folderProgress.got = pr.count;
          if (kind) folderProgress[kind] = pr.count;
        });
        /* getAll 返回的是数组本身（不是 {data}），这里两种形状都认 */
        const data = Array.isArray(r) ? r : ((r && r.data) || []);
        out.attempts.push({ label: label, path: path, ok: true, n: data.length });
        return data;
      } catch (e) {
        out.attempts.push({ label: label, path: path, ok: false, code: (e && e.code) || 0, err: (e && e.message) || String(e) });
        return null;
      }
    }

    /* 1) 先认清这个文件夹属于哪个 BM —— 用户不填 BM 编号时全靠这一步 */
    try {
      const node = await api(fid, {
        qs: { fields: 'id,name,owner_business{id,name}' },
      });
      out.folder = { id: String((node && node.id) || fid), name: (node && node.name) || '' };
      const owner = node && node.owner_business;
      if (!out.bizId && owner && owner.id) out.bizId = String(owner.id);
      out.attempts.push({ label: 'folder 节点', path: fid, ok: true, n: 1 });
    } catch (e) {
      out.attempts.push({ label: 'folder 节点', path: fid, ok: false, code: (e && e.code) || 0, err: (e && e.message) || String(e) });
      /* owner_business 不认时再试 business 字段名 */
      try {
        const node2 = await api(fid, { qs: { fields: 'id,name,business{id,name}' } });
        const b2 = node2 && node2.business;
        if (!out.bizId && b2 && b2.id) out.bizId = String(b2.id);
        if (b2) out.attempts.push({ label: 'folder 节点(business)', path: fid, ok: true, n: 1 });
      } catch (e2) {
        out.attempts.push({ label: 'folder 节点(business)', path: fid, ok: false, code: (e2 && e2.code) || 0, err: (e2 && e2.message) || String(e2) });
      }
    }

    let data = null;

    /* 2) 图像 / 视频列表：这是实测最稳的两条边（返回的 hash / id 直接能写进导出表） */
    if (out.bizId) {
      const imgs = await attempt('读图片库', out.bizId + '/images', { fields: 'id,name,hash', limit: 100 }, 20, 'images');
      const vids = await attempt('读视频库', out.bizId + '/videos', { fields: 'id,title', limit: 100 }, 20, 'videos');
      const merged = [].concat(imgs || [], vids || []);
      if (merged.length) {
        data = merged;
        out.note = '取了整个 BM 的素材库（' + (imgs || []).length + ' 图 / ' + (vids || []).length + ' 视频）';
      }
    }

    /* 3) /creatives：商家创意列表，有 object_type / image_hash / video_id，
       但 filtering 按 creative_folder_id 不被支持（实测 #100），所以只能全量。 */
    if (!data || !data.length) {
      if (out.bizId) {
        data = await attempt('bm/creatives', out.bizId + '/creatives', {
          fields: 'id,name,object_type,image_hash,video_id', limit: 100,
        }, 20);
        if (data && data.length) out.note = '取了整个 BM 的创意列表';
      }
    }

    /* 5) 老路径兜底（部分版本曾暴露 /{folder-id}/assets） */
    if (!data || !data.length) {
      data = await attempt('folder/assets', fid + '/assets',
        { fields: 'id,name,hash,image_hash,video_id,type', limit: 100 });
    }

    (data || []).forEach(function (a) {
      const n = normalizeAsset(a || {});
      if (n.type === 'image' && n.value && out.images.indexOf(n.value) < 0) out.images.push(n.value);
      else if (n.type === 'video' && n.value && out.videos.indexOf(n.value) < 0) out.videos.push(n.value);
      out.meta.push(n);
    });

    folderProgress.running = false;
    folderProgress.stage = '完成';
    folderProgress.images = out.images.length;
    folderProgress.videos = out.videos.length;

    if (!out.images.length && !out.videos.length) {
      const bad = out.attempts.filter(function (a) { return !a.ok; });
      const first = bad[0];
      out.error = '这个文件夹没读到可用的图片 Hash / 视频 ID。' +
        (first ? ('第一条失败：' + first.label + ' → ' + (first.code ? ('#' + first.code + ' ') : '') + first.err) : '所有读法都返回空。') +
        (out.bizId ? ('（BM：' + out.bizId + '）') : '（没能从文件夹反查出 BM 编号，可在下面手动填）');
    }
    return out;
  }

  /* ---------------- 诊断：把每条读法的真实返回/错误摊平 ----------------
     用户只看到「没读到素材」没法排查，所以给一个一次性探针：
     每个端点只发一次、只取 5 条，成功就把返回片段带回来，失败就把 #code + 原文带回来。
     令牌只回指纹（前 6 位 + 长度），不回整串。 */
  async function probeFolder(fid, bizId) {
    const out = { folderId: String(fid || ''), bizId: String(bizId || ''), token: '', tokenError: '', probes: [] };
    try {
      out.token = fp(await getToken());
    } catch (e) {
      out.tokenError = (e && e.message) || String(e);
    }
    out.tokenCandidates = probeLog;

    if (!out.token) {
      out.probes.push({ label: '跳过请求', ok: false, msg: '没有可用令牌，上面的请求都没发' });
      return out;
    }

    /* 先问节点本身：既验权限，也顺手把归属 BM 反查出来（用户通常不填 BM 编号） */
    try {
      const node = await api(fid, { qs: { fields: 'id,name,owner_business{id,name}' } });
      const owner = node && node.owner_business;
      if (!out.bizId && owner && owner.id) out.bizId = String(owner.id);
      out.probes.push({
        label: '文件夹节点', path: fid, ok: true, n: 1,
        sample: JSON.stringify(node).slice(0, 300),
      });
    } catch (e) {
      out.probes.push({ label: '文件夹节点', path: fid, ok: false, code: (e && e.code) || 0, msg: (e && e.message) || String(e) });
    }

    const list = [
      ['文件夹 /assets（已知不存在，留作对照）', fid + '/assets', { fields: 'id,name,hash,image_hash,video_id,type', limit: '5' }],
    ];
    if (out.bizId) {
      list.push(['BM /creative_folders', out.bizId + '/creative_folders', { fields: 'id,name', limit: '5' }]);
      list.push(['BM /creatives（带 filtering）', out.bizId + '/creatives', {
        fields: 'id,name,object_type,image_hash,video_id,creative_folder_id',
        limit: '5',
        filtering: JSON.stringify([{ field: 'creative_folder_id', operator: 'EQUAL', value: fid }]),
      }]);
      list.push(['BM /creatives（不带过滤）', out.bizId + '/creatives', {
        fields: 'id,name,object_type,image_hash,video_id,creative_folder_id', limit: '5',
      }]);
      list.push(['BM /images', out.bizId + '/images', { fields: 'id,hash,name', limit: '5' }]);
      list.push(['BM /videos', out.bizId + '/videos', { fields: 'id,title', limit: '5' }]);
    }
    for (let i = 0; i < list.length; i++) {
      const label = list[i][0], path = list[i][1], qs = list[i][2];
      try {
        const r = await api(path, { qs: qs });
        const data = (r && r.data) || [];
        out.probes.push({
          label: label, path: path, ok: true, n: data.length,
          sample: JSON.stringify((data[0] || r || {})).slice(0, 300),
        });
      } catch (e) {
        out.probes.push({ label: label, path: path, ok: false, code: (e && e.code) || 0, msg: (e && e.message) || String(e) });
      }
    }
    return out;
  }

  /* 只发给后台、不该由这份代码应答的指令。
     这份 content.js 被加载两次：一次在各 Facebook 页面里（content script），
     一次在 io/off.html 里（扩展页面）。chrome.runtime.sendMessage 是广播，
     所以 popup 发给后台的每一条，离屏文档里这一份也收得到——它会落进下面
     的 default 分支，回一句「未知指令：ensureOps」，外面再包成
     { ok: true, result: { error: … } }。

     要命的是外层 ok 恒为 true：调用方看到 ok 就以为成功了，真正的接收方
     （后台的 FB.reg('m06')）根本没被问到，或者它的应答被抢先的这一句盖掉。
     ensureOps 就是这么坏的——popup 永远以为离屏执行体已就绪，哪怕后台一次
     都没建成过。

     所以这里显式让路：认得出的后台指令一律 return undefined，不 sendResponse，
     让后台去回。加新指令时如果它只在 bg/ 里处理，就补进这张表。

     铁律：表里只准放这份交换机**没有**的指令。放错一个就把整条链剁掉 ——
     popup 发 beginRebuild / stopRebuild / clearStop / jobState / rebuildOwner 时
     要先落到这里，由这里改个名字再转给后台（rebuildBegin / rebuildRead / …），
     拦在门口就没人转了。verify-m06-offscreen.mjs 有一条测试专门拿源码里
     所有 case 名去撞这张表，撞上就红。 */
  const BG_ONLY = /^(ensureOps|oauthToken|graph|imageBytes|recoverVideo|deleteJob|stopJob|rebuild(Begin|Read|Claim|Save|Stop|Clear|Forget|NodeClaim|NodeSave|NodeRelease))$/;

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    /* 'm06o' 是发给离屏文档的专用前缀。同一份代码两边都在跑（页面里一份、
       io/off.html 里一份），必须靠前缀分开：popup 用 chrome.runtime.sendMessage
       发给离屏文档时，后台的 FB.reg('m06') 也会收到同一条消息——前缀不同，
       它就不会抢着回一句「后台不认识这个指令」，把真正的应答盖掉。 */
    if (!msg || (msg.__m !== 'm06' && msg.__m !== 'm06o')) return undefined;
    if (msg.__m === 'm06' && BG_ONLY.test(String(msg.type || ''))) return undefined;
    const run = async function () {
      switch (msg.type) {
        case 'ping': return ping();
        case 'diag': return diag();
        /* 令牌刚被换掉或清掉时叫一声，把这一侧（页面 or 离屏）的缓存作废。

           不做这一步的话有两个坑：
             1. readOauthRecord 有 20 秒缓存——用户刚点完授权、授权卡已经变绿，
                这边还在用缓存里的 null 回「未拿到令牌」，界面又自相矛盾一次；
             2. tokenCache 认了老令牌就一直认，换了新令牌也还在用旧的，
                直到进程重载或它自己撞到 401。

           只是清缓存，不验证、不请求，所以不该失败；失败也不该让调用方卡住。 */
        case 'dropOauth': {
          /* oauthDeadToken 也一起清：这条指令的意思是「用户刚动过授权，你重新看一遍」。
             旧令牌被 190 判死之后用户可能又把它授权回来（同一个 app 同一枚），
             这时候还记着「这枚死了」就会一直拒用它。用户明确动过，就重新判断。 */
          oauthRecCache = null;
          oauthRecCachedAt = 0;
          oauthRecKnown = false;
          oauthDeadToken = '';
          lastOauthToken = '';
          oauthGen++;
          tokenCache = null;
          probeLog = [];
          return { dropped: true };
        }
        case 'bizFolders': return { folders: await bizFolders(msg.bizId) };
        case 'folderAssets': return folderAssets(msg.folderId, msg.bizId, { capturedOnly: !!msg.capturedOnly });
        case 'folderProbe': return probeFolder(msg.folderId, msg.bizId);
        case 'folderStatus': return progressSnapshot();
      case 'captured': return { total: captured.assets.length, hook: captured.hook, folders: Object.keys(captured.byFolder).map(function (k) { return { folderId: k, n: captured.byFolder[k].length }; }), at: captured.at };
        case 'token': {
          /* 只回答「有没有令牌」，不在这里逐个探测（探测有网络开销，
             真正验证放在 ping 里，失败时把 probe 明细一起带回去）。
             先问长期令牌：有它就跟页签没关系了，这时候还去翻页面资源、
             翻不到就回一句「未拿到令牌」，界面会一边显示「令牌有效」一边显示
             「未拿到令牌」——那不是状态，是自相矛盾。 */
          /* fresh：不吃那 20 秒缓存。面板刷新时带它——
             用户刚点完「授权」（新拿一个 / 粘贴一个 / 清掉），
             这时缓存里的答案恰恰是最不该信的那一份。 */
          const rec = await readOauthRecord(false, !!msg.fresh);
          const viaOauth = (rec && rec.token && Number(rec.expiresAt || 0) > Date.now()
            && String(rec.token) !== oauthDeadToken) ? String(rec.token) : '';
          if (viaOauth) {
            return { hasToken: true, source: 'oauth', candidates: 1, verified: true, oauth: true };
          }
          const list = await candidateTokens();
          if (!list.length) {
            /* 三种「没有」不能混成一句话：
                 recKnown=false  → 根本没读到（后台没应、storage 不可用），不能说「没授权」
                 rec.token 有值  → 读到了但过期了（或被 190 判死），该说「去续一下」
                 都没有          → 确实没授权，该说「去点授权」
               混在一起的话，离屏那条读不到存储的路径会一直提示「去刷新 Ads Manager」，
               用户刷新一万次也没用——他缺的是一次授权，那是另一件事。 */
            return {
              hasToken: false, source: 'none', candidates: 0,
              oauthKnown: !!oauthRecKnown,
              oauthStale: !!(rec && rec.token),
            };
          }
          return {
            hasToken: true,
            source: tokenCache ? tokenCache.source : list[0].source,
            candidates: list.length,
            verified: !!(tokenCache && tokenCache.verified),
          };
        }
        case 'accounts': return { accounts: await accounts() };
        case 'scanRejected': return scanRejected(msg.actIds, function (p) {
          if (self.FBKit && self.FBKit.emit) {
            self.FBKit.emit({ __m: 'm06p', type: 'scanProgress', data: Object.assign({}, p, { scanId: msg.scanId || '' }) });
          }
        });
      /* 诊断用：真发一次 DELETE 并回读，看看 Graph 到底说了什么 */
      /* 诊断用：直接透传一次 Graph 调用（只在扩展页里手搓，界面不调） */
      case 'gv': return { r: await api(String(msg.path || ''), { method: msg.method || 'GET', qs: msg.qs || {}, body: msg.body || null }).catch(function (e) { return { error: e.message, detail: e.detail || null }; }) };
      case 'delProbe': {
        const pid = String(msg.id || '');
        const out = { id: pid };
        try { out.del = await api(pid, { method: 'DELETE' }); }
        catch (e) { out.delErr = { message: e.message, detail: e.detail || null }; }
        try { out.get = await api(pid, { qs: { fields: 'id,name,status,effective_status' } }); }
        catch (e) { out.getErr = e.message; }
        return out;
      }
      /* 诊断用：把状态改回去 */
      case 'forceProbe9': {
        const out = {};
        for (const pair of (msg.pairs || [])) {
          try { out[pair.id] = await api(pair.id, { method: 'POST', body: { status: pair.status } }); }
          catch (e) { out[pair.id] = 'ERR ' + e.message; }
        }
        return out;
      }
      /* 诊断用：造占位创意 → 换创意 + PAUSED → 再删（参考鲸投 deletion.ts） */
      case 'forceProbe10': {
        const fid = String(msg.id || '');
        const act = 'act_' + String(msg.act || currentAct() || '');
        const out = { id: fid, act: act, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 120) }); return null; }
        }
        const pages = await step('pages', function () { return api('me/accounts', { qs: { fields: 'id,tasks', limit: '100' } }); });
        const page = ((pages && pages.data) || []).find(function (p) { return (p.tasks || []).some(function (t) { return /ADVERTISE/.test(t); }); });
        if (!page) { out.error = '没有可投放的主页'; return out; }
        const cr = await step('createCreative', function () {
          return api(act + '/adcreatives', {
            method: 'POST',
            body: {
              name: 'FBW_CLEANUP_' + Date.now(),
              object_story_spec: JSON.stringify({
                page_id: page.id,
                link_data: { link: 'https://example.com/', message: 'placeholder', name: 'placeholder', call_to_action: { type: 'LEARN_MORE' } }
              })
            }
          });
        });
        out.creative = cr && cr.id;
        if (!out.creative) return out;
        await step('swapCreative', function () {
          return api(fid, { method: 'POST', body: { creative: JSON.stringify({ creative_id: out.creative }), status: 'PAUSED' } });
        });
        await step('deleteAd', function () { return api(fid, { method: 'DELETE' }); });
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：把广告系列打开，再删广告（FB 说「内容有错误需要修复才能发布」） */
      case 'forceProbe8': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 100) }); return null; }
        }
        const ad = await api(fid, { qs: { fields: 'id,adset_id,campaign_id' } });
        out.campaign = ad.campaign_id;
        await step('activateCampaign', function () { return api(ad.campaign_id, { method: 'POST', body: { status: 'ACTIVE' } }); });
        await step('activateAdset', function () { return api(ad.adset_id, { method: 'POST', body: { status: 'ACTIVE' } }); });
        await step('deleteAd', function () { return api(fid, { method: 'DELETE' }); });
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：看这个账户里 effective_status 都有哪些、各多少条 */
      case 'statusCensus': {
        const act = String(msg.act || currentAct());
        const js = await api('act_' + act.replace(/^act_/, '') + '/ads', { qs: { fields: 'id,effective_status,status,creative{object_type}', limit: '300' } });
        const map = {};
        (js.data || []).forEach(function (x) {
          const k = x.effective_status + '|' + x.status + '|' + ((x.creative && x.creative.object_type) || '-');
          map[k] = (map[k] || 0) + 1;
        });
        return { total: (js.data || []).length, map: map };
      }
      /* 诊断用：把坏创意改成合法的 link_data，看能不能解锁广告删除 */
      case 'forceProbe7': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 110) }); return null; }
        }
        const ad = await api(fid, { qs: { fields: 'id,name,account_id,creative{id,name}' } });
        out.cid = ad.creative && ad.creative.id;
        out.cname = ad.creative && ad.creative.name;
        await step('pages', async function () {
          const js = await api('me/accounts', { qs: { fields: 'id,name', limit: '10' } });
          out.pages = (js.data || []).map(function (x) { return x.id + ':' + x.name; });
          if (!js.data || !js.data.length) throw new Error('没有可管理的主页');
          out.page = js.data[0].id;
          return out.page;
        });
        if (out.page) {
          await step('creativeUpdate', function () {
            return api(out.cid, {
              method: 'POST',
              body: {
                name: out.cname || ('fix-' + fid),
                object_story_spec: JSON.stringify({
                  page_id: out.page,
                  link_data: { link: 'https://www.example.com/', message: 'a', name: 'a', call_to_action: { type: 'LEARN_MORE' } },
                }),
              },
            });
          });
          await step('readCreative', function () { return api(out.cid, { qs: { fields: 'id,object_type,status' } }); });
          await step('deleteAd', function () { return api(fid, { method: 'DELETE' }); });
        }
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：整个广告系列删掉能不能绕开创意校验 */
      case 'forceProbe6': {
        const cid = String(msg.campaignId || '');
        const out = { campaign: cid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 90) }); return null; }
        }
        await step('adsInCampaign', async function () {
          const js = await api(cid + '/ads', { qs: { fields: 'id,effective_status', limit: '50' } });
          out.ads = (js.data || []).map(function (x) { return x.id + ':' + x.effective_status; });
          return out.ads.length;
        });
        if (msg.doDelete) await step('deleteCampaign', function () { return api(cid, { method: 'DELETE' }); });
        return out;
      }
      /* 诊断用：看广告组里还有几条广告，并试探删整个广告组 */
      case 'forceProbe5': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 90) }); return null; }
        }
        const ad = await api(fid, { qs: { fields: 'id,adset_id,campaign_id,account_id' } });
        out.adset = ad.adset_id; out.campaign = ad.campaign_id;
        await step('siblings', async function () {
          const js = await api(ad.adset_id + '/ads', { qs: { fields: 'id,name,effective_status', limit: '50' } });
          out.siblings = (js.data || []).map(function (x) { return x.id + ':' + x.effective_status; });
          return out.siblings.length;
        });
        if (msg.deleteAdset) {
          await step('deleteAdset', function () { return api(ad.adset_id, { method: 'DELETE' }); });
        }
        return out;
      }
      /* 诊断用：再试几条偏门路线（根路径批量删 / 带 name 的状态更新 / 创意状态置删） */
      case 'forceProbe4': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 90) }); return null; }
        }
        const ad = await api(fid, { qs: { fields: 'id,name,account_id,creative{id}' } });
        out.name = ad.name;
        await step('rootBatchDelete', function () { return api('', { method: 'DELETE', qs: { ids: fid } }); });
        await step('statusWithName', function () { return api(fid, { method: 'POST', body: { status: 'DELETED', name: ad.name } }); });
        await step('creativeStatusDeleted', function () { return api(ad.creative.id, { method: 'POST', body: { status: 'DELETED' } }); });
        await step('creativeNameOnly', function () { return api(ad.creative.id, { method: 'POST', body: { name: ad.name } }); });
        await step('deleteAgain', function () { return api(fid, { method: 'DELETE' }); });
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：把坏创意的 object_story_id 换成可用的，再删广告 */
      case 'forceProbe3': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 90) }); return null; }
        }
        const ad = await api(fid, { qs: { fields: 'id,account_id,creative{id}' } });
        const act = 'act_' + String(ad.account_id || '').replace(/^act_/, '');
        const cid = ad.creative && ad.creative.id;
        out.creative = cid;
        await step('creativeRead', function () { return api(cid, { qs: { fields: 'id,name,object_story_id,object_type,status' } }); });
        await step('scanCreatives', async function () {
          const js = await api(act + '/adcreatives', { qs: { fields: 'id,object_story_id', limit: '25' } });
          const good = (js.data || []).filter(function (x) { return x.object_story_id; })[0];
          out.good = good ? good.object_story_id : '';
          out.goodCreative = good ? good.id : '';
          if (!good) throw new Error('没有带 object_story_id 的创意');
          return out.good;
        });
        await step('creativeUpdate', function () { return api(cid, { method: 'POST', body: { object_story_id: out.good } }); });
        await step('deleteAfterCreative', function () { return api(fid, { method: 'DELETE' }); });
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：先暂停 / 换创意，再删 */
      case 'forceProbe2': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 90) }); return null; }
        }
        const ad = await step('read', function () { return api(fid, { qs: { fields: 'id,status,effective_status,account_id,creative{id}' } }); });
        const act = ad && ad.account_id ? 'act_' + String(ad.account_id).replace(/^act_/, '') : '';
        await step('pause', function () { return api(fid, { method: 'POST', body: { status: 'PAUSED' } }); });
        await step('deleteAfterPause', function () { return api(fid, { method: 'DELETE' }); });
        let pool = null;
        await step('listCreatives', async function () {
          const js = await api(act + '/adcreatives', { qs: { fields: 'id,name', limit: '3' } });
          pool = (js.data || []).map(function (x) { return x.id; });
          out.pool = pool;
          if (!pool.length) throw new Error('no creative');
          return pool;
        });
        await step('swapCreative', function () { return api(fid, { method: 'POST', body: { creative: JSON.stringify({ creative_id: pool[0] }) } }); });
        await step('deleteAfterSwap', function () { return api(fid, { method: 'DELETE' }); });
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：删不掉时挨个试「强制删除」路线，看哪条能通 */
      case 'forceProbe': {
        const fid = String(msg.id || '');
        const out = { id: fid, steps: [] };
        async function step(name, fn) {
          try { const r = await fn(); out.steps.push({ name: name, ok: true, r: r }); return r; }
          catch (e) { const d = e.detail || {}; out.steps.push({ name: name, ok: false, code: d.code, sub: d.error_subcode, msg: (d.error_user_msg || e.message || '').slice(0, 90) }); return null; }
        }
        await step('delete', function () { return api(fid, { method: 'DELETE' }); });
        await step('setDeleted', function () { return api(fid, { method: 'POST', body: { status: 'DELETED' } }); });
        await step('delCreative', async function () {
          const ad = await api(fid, { qs: { fields: 'creative{id}' } });
          const cid = ad && ad.creative && ad.creative.id;
          out.creative = cid || '';
          if (!cid) throw new Error('no creative id');
          return api(cid, { method: 'DELETE' });
        });
        await step('deleteAgain', function () { return api(fid, { method: 'DELETE' }); });
        await step('v19delete', function () { return api(fid, { method: 'DELETE', version: 'v19.0' }); });
        await step('readback', function () { return api(fid, { qs: { fields: 'id,status,effective_status' } }); });
        return out;
      }
      /* 诊断用：DELETE 不行时试试改状态（DELETED / ARCHIVED） */
      case 'setStatus': {
        const sid = String(msg.id || '');
        const st = String(msg.status || 'ARCHIVED');
        const out = { id: sid, status: st };
        try { out.set = await api(sid, { method: 'POST', body: { status: st } }); }
        catch (e) { out.setErr = { message: e.message, detail: e.detail || null }; }
        try { out.get = await api(sid, { qs: { fields: 'id,status,effective_status' } }); }
        catch (e) { out.getErr = e.message; }
        return out;
      }
      /* 诊断用：按 ID 回查真实状态，确认删除到底有没有落地 */
      case 'inspect': {
        const ids = (Array.isArray(msg.ids) ? msg.ids : []).slice(0, 50);
        if (!ids.length) return { rows: [] };
        const rows = [];
        for (const id of ids) {
          try {
            const one = await api(id, { qs: { fields: 'id,name,status,effective_status' } });
            rows.push({ id: id, name: one.name || '', status: one.status || '', effective: one.effective_status || '' });
          } catch (e) {
            rows.push({ id: id, error: e.message });
          }
        }
        return { rows: rows };
      }
        /* 删除改由后台 service worker 跑：关掉弹窗、切标签页都不中断 */
        case 'deleteAds': {
        const token = await getToken();
        const started = await sendToBackground({
          __m: 'm06', type: 'deleteJob', ids: msg.ids, runId: msg.runId,
          concurrency: msg.concurrency, token: token, context: msg.context || null,
          /* id -> 户：裸对象 ID 的 DELETE 在后台认不出账户，账户级封锁就漏了 */
          acts: msg.acts || null,
        });
        if (!started || !started.ok) {
          return { started: false, error: (started && started.error) || '后台没接上删除任务' };
        }
        return { started: true, job: true, runId: started.runId || msg.runId };
      }
        case 'jobState': {
          const st = await sendToBackground({ __m: 'm06', type: 'jobState' });
          return st || { job: null };
        }
        case 'stopDelete':
          if (msg.runId) STOP[msg.runId] = true;
          await sendToBackground({ __m: 'm06', type: 'stopJob' });
          return { stopped: true };
        case 'rebuildCampaign': return trackedRebuildCampaign(msg.campaign, msg.actId, msg.opts);
    case 'rebuildOwner': return { alive: msg.owner === rebuildOwner && activeRebuilds.size > 0 };
    case 'beginRebuild': return rebuildCoord({ type: 'rebuildBegin', base: msg.base });
    case 'stopRebuild':
      if (msg.runId) await rebuildCoord({ type: 'rebuildStop', runId: msg.runId });
      else rebuildStop = true;
      return { stopped: true };
    case 'clearStop':
      if (msg.runId) { await rebuildCoord({ type: 'rebuildClear', runId: msg.runId }); blockedRuns.delete(msg.runId); }
      rebuildStop = false; return { stopped: false };
    case 'advertisers': return { result: await advertiserCandidates(msg.actId, { wide: !!msg.wide }) };
    /* 建广告前先看这个户有没有支付方式：没有就别白跑 56 条 */
    case 'billing': return { result: await billingState(msg.actId) };
    case 'accDetail': return { result: await accDetail(msg.actId) };
    case 'pages': return { result: await actPages(msg.actId) };
        case 'activate': return { results: await activate(msg.ids) };
        default: return { error: '未知指令：' + msg.type };
      }
    };
    run().then(function (r) { sendResponse({ ok: true, result: r }); })
      .catch(function (e) { sendResponse({ ok: false, error: e.message, code: e.code || '' }); });
    return true;
  });
})();
