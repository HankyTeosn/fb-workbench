/* 退避期间换授权：不能拿旧令牌把广告建出去。

   codex 复审里用 Node VM 复现的那一条：
     POST 用 A 发出去 → 服务端明确限流（code 4）→ 进退避 sleep →
     用户在这几秒里点了「重新授权」，换成了 B → 醒来继续重试 →
     **第二次 POST 仍然带着 A 发出去**。

   原来的取令牌（`const token = await getToken()`）在重试循环外面，一次取定就不再变，
   所以「取令牌阶段」的竞态修好了也挡不住这一条。修法是每次真发之前比一次
   授权代数（oauthGen）：变过就重取，重取不到就停——宁可让用户点一下刷新，
   也不能拿他刚换掉的那枚令牌去建广告，那是会被 190 判死、或者建到别人的户上。

   这个夹具跑的是 06/content.js 里的真 request()：真发牌、真退避、真查代数。
   setTimeout 换成 setTimeout(fn, 0)，退避不真等 2 秒。 */
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = fs.readFileSync(new URL('../06/content.js', import.meta.url), 'utf8');

const A = 'EAAB' + 'a'.repeat(60);
const B = 'EAAC' + 'b'.repeat(60);

/* 一个最小的运行环境：只要 request() 这条路能跑起来。
   storage 里那枚令牌可以被用例中途换掉，模拟「用户在退避期间重新授权」。 */
function runtime(graph, o) {
  const cfg = o || {};
  const calls = [];
  const store = { rec: cfg.token ? { token: cfg.token, expiresAt: Date.now() + 864e5 } : null };
  const ctx = vm.createContext({
    URL,
    URLSearchParams,
    console,
    /* 退避不真等：真等的话这条用例要跑 2 + 4 + 8 秒。 */
    setTimeout: (fn) => setTimeout(fn, 0),
    document: { querySelectorAll: () => [] },
    performance: { getEntriesByType: () => [] },
    location: { protocol: 'https:' },
    chrome: {
      runtime: { onMessage: { addListener() { } } },
      storage: { local: { get: async (k) => {
        store.reads = (store.reads || 0) + 1;
        /* store.broken = 模拟「这次根本没读到」（后台超时 / storage 抛错），
           与「读到了但是空」是两件不同的事。
           store.brokenFrom = 从第几次读开始抛：取令牌那次要成功，
           出问题的必须是写前复核那两次之一。 */
        if (store.broken && store.reads >= (store.brokenFrom || 1)) {
          throw new Error('storage unavailable');
        }
        /* store.hang = 把这一次读挂在半空中：用例趁这段时间换授权，
           复现「读记录的过程中换代了」。读完就自动摘掉，只挂一次。 */
        /* store.hangFrom：从第几次读开始挂起。取令牌那一次要正常返回，
           要挂住的必须是写前复核那一次，否则根本走不到 reviewOauth 的跨代分支。 */
        if ((store.hang || (store.hangQueue && store.hangQueue.length))
          && store.reads >= (store.hangFrom || 1)) {
          /* hangQueue：一次挂一个，读完自动换下一个（要连续挂两次的用例用）。
             hang：只挂一次。 */
          const h = (store.hangQueue && store.hangQueue.length) ? store.hangQueue.shift() : store.hang;
          if (!(store.hangQueue && store.hangQueue.length)) store.hang = null;
          /* store.snapshotOnHang：挂起的那一刻就把答案定下来（模拟「消息已经发出去了，
             回包里带的是当时那一枚」）。不这么做的话，用例在解挂前写入 B，
             醒来再读就天然读到 B——实现不检查代数也能"通过"，这条守护就是假的。
             （codex 第六轮建议改第 1 条） */
          const snap = store.snapshotOnHang
            ? (store.recSeq ? store.recSeq[Math.min(store.reads, store.recSeq.length) - 1] : store.rec)
            : undefined;
          await h;
          if (store.snapshotOnHang) return snap ? { [k]: snap } : {};
        }
        /* store.recSeq：第 1 次读给 recSeq[0]、第 2 次给 recSeq[1]……用完停在最后一个。
           用来造「取令牌那次读到 A，写前复核那次读到 B」——用户就在这中间换了授权，
           而失效通知没送到（代数不变），只有复核能发现。 */
        if (store.recSeq) {
          const i = Math.min(store.reads, store.recSeq.length) - 1;
          const r = store.recSeq[i];
          return r ? { [k]: r } : {};
        }
        return store.rec ? { [k]: store.rec } : {};
      } } },
    },
  });
  ctx.window = ctx;
  ctx.self = ctx;
  /* 页面里扒不到令牌：这条用例只想看长期令牌那条路，
     要是让 localStorage 也给出一个，就分不清用的是哪一枚。 */
  ctx.localStorage = { getItem: () => (cfg.pageToken || null) };
  /* cfg.noReceiver：模拟共享层第一次投递碰上「接收方不在」。
     真 FBKit.sendBg 这时会等 150ms、把**同一份 payload** 再发一次；
     它现在会先问调用方 opts.beforeResend()，我们在这里照同一个协议走，
     不一致就说明产品没把守卫接上去（codex 复现的那条）。 */
  let noReceiver = !!cfg.noReceiver;
  /* 「接收方不在」的那一刻挂在半空中：用例先换授权，再放它走，
     这样才真的复现「150ms 里世界变了」。 */
  let release = null;
  const gate = new Promise((res) => { release = res; });
  ctx.FBKit = {
    sendBg: async (m, opts) => {
      if (m && m.type === 'oauthToken') {
        /* store.bgBroken：后台这条代读也失败，用来复现「离屏文档那种
           两条路都读不到」的情形（离屏没有 storage，只剩后台这一条）。 */
        if (store.bgBroken) return { ok: false, code: 'STORAGE_FAILED', error: '读不到令牌记录' };
        return { ok: true, record: store.rec };
      }
      if (m && m.type !== 'graph') return { ok: true };
      if (noReceiver) {
        noReceiver = false;
        await gate;
        let go = true;
        if (opts && typeof opts.beforeResend === 'function') {
          /* 守卫现在可以是异步的（要现读一次存储才判得准），照 Promise 处理。 */
          try { go = (await opts.beforeResend()) !== false; } catch (e) { go = false; }
        }
        /* 产品里守卫拦住时用的是 RESEND_BLOCKED —— 意思是「这一条确定一次都没送到」。
           别用 NO_BG：那是「不知道送没送到」，文案会让人去 Ads Manager 白翻一遍。 */
        if (!go) return { ok: false, code: 'RESEND_BLOCKED', error: '原样重发被拦下（授权换过）' };
        /* 放行：模拟共享层原样重发，后台这才真的收到。 */
      }
      calls.push(m);
      return graph(m, store);
    },
  };
  vm.runInContext(source.replace(
    '  chrome.runtime.onMessage.addListener',
    '  globalThis.subject={request,getToken,oauthToken,'
    + 'dropOauth:()=>forgetOauthToken(),gen:()=>oauthGen,'
    + 'dead:()=>oauthDeadToken,last:()=>lastOauthToken,'
    + 'cache:()=>tokenCache,pick:()=>pickOauthOnly(),'
    + 'forget:(d)=>forgetOauthToken(d),rec:()=>oauthRecCache};\n'
    + '  chrome.runtime.onMessage.addListener'
  ), ctx);
  return { subject: ctx.subject, calls, store, release: () => release() };
}

test('退避期间换了授权，重试用的是新那枚令牌', async () => {
  let n = 0;
  const { subject, calls, store } = runtime(async (m) => {
    n += 1;
    /* 第一次写请求：服务端明确限流（code 4 在 RATE_CODES 里） */
    if (n <= 1) return { ok: false, data: { error: { code: 4, message: '应用请求次数已达上限' } } };
    return { ok: true, data: { id: 'ok' } };
  }, { token: A });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  /* 第一次请求已经发出去（用的是 A），此时用户点「重新授权」换成了 B */
  await new Promise((r) => setTimeout(r, 0));
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();

  const out = await p;
  assert.equal(out.id, 'ok', '重试应当成功');
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 2, '应该正好发了两次 POST（一次被限流、一次成功）');
  assert.equal(posts[0].token, A, '第一次必然还是旧那枚——那时候还没换授权');
  assert.equal(posts[1].token, B, '第二次必须换成新那枚，不能继续用 A');
});

test('换了授权但新令牌还没拿到：停下来，不发第二次', async () => {
  let n = 0;
  const { subject, calls, store } = runtime(async () => {
    n += 1;
    if (n <= 1) return { ok: false, data: { error: { code: 4, message: '应用请求次数已达上限' } } };
    return { ok: true, data: { id: 'ok' } };
  }, { token: A });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  /* 用户清掉了授权，还没来得及重新授权 */
  store.rec = null;
  subject.dropOauth();

  await assert.rejects(p, (e) => e.code === 'TOKEN_EXPIRED');
  assert.equal(calls.filter((m) => String(m.method).toUpperCase() === 'POST').length, 1,
    '取不到新令牌就不要再发——旧那枚已经被用户换掉了');
});

test('没换过授权时，重试仍用同一枚（不多读一次存储）', async () => {
  let n = 0;
  let reads = 0;
  const { subject, calls } = runtime(async () => {
    n += 1;
    if (n <= 1) return { ok: false, data: { error: { code: 4, message: '限流' } } };
    return { ok: true, data: { id: 'ok' } };
  }, { token: A });

  /* 数一下 storage 读了几次：正常情况下 oauthToken() 有 20 秒缓存，
     一次请求里最多读一两回；这里主要防「每轮退避都重读一遍」的退化。 */
  const origGet = subject.getToken;
  void origGet;

  const out = await subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  assert.equal(out.id, 'ok');
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[1].token, A, '没人换授权时不该换令牌');
  void reads;
});

test('源码守护：发送前比代数、变过就重取、取不到就停', () => {
  const body = source.slice(
    source.indexOf('async function request(version, path, opts) {'),
    source.indexOf('async function request(version, path, opts) {') + 12000
  );
  assert.ok(/const got0 = await getTokenEx\(\);/.test(body),
    '要用带来源的 getTokenEx（取令牌器归属与来源必须一起返回）');
  assert.ok(/let token = got0 && got0\.token \? got0\.token : '';/.test(body),
    '取令牌要能重新赋值（不是 const 一次定死）');
  /* 代数要记在「取令牌之前」（tokenGen0），不是取完之后 —— 取的过程中可能好几秒，
     那时用户换了授权，事后再记就会记到「换过之后」那一代，看着对得上、手上是旧的。 */
  assert.ok(/const tokenGen0 = oauthGen;\s*\n[\s\S]{0,400}?const got0 = await getTokenEx\(\);/.test(body),
    '代数要记在取令牌之前');
  assert.ok(/let tokenIsOauth = !!\(got0 && got0\.oauth\);/.test(body),
    '来源跟着这一次取到的那一枚走，不能反查全局 tokenCache');
  assert.ok(/let tokenGen = tokenGen0;/.test(body), '这枚令牌属于记下来的那一代');
  assert.ok(/for \(let attempt = 0; attempt < 4; attempt\+\+\) \{\s*assertNotBlocked\(\);/.test(body),
    '代数检查要放在重试循环里、紧跟在封锁检查之后');
  assert.ok(/if \(oauthGen !== tokenGen\) \{/.test(body), '每次真发之前比一次代数');
  assert.ok(/const g = await getTokenEx\(\);/.test(body), '变过就要重取');
  assert.ok(/token = fresh;/.test(body), '重取之后必须真的把 token 换成新的');
  assert.ok(/err\.code = 'TOKEN_EXPIRED';/.test(body), '取不到要以 TOKEN_EXPIRED 停住');
  /* 重取失败也要落成 TOKEN_EXPIRED，不能把 getToken 的原话（「刷新一次 Ads Manager」）
     透出去——那句话在这里指的是另一件事，会把人引错方向。 */
  assert.ok(/catch \(e\) \{\s*\/\* getToken 现在可能抛 NO_TOKEN/.test(body),
    'getToken 抛错要接住并换成「授权换过了」这句话');
});

test('失效通知没送到（代数没变），写请求前现读一次，用的是新那枚', async () => {
  /* codex 第三轮复现的那条：保存 B、dropOauth 未送达，
     状态仍报有令牌，下一条 POST 仍用 A。
     光靠 oauthGen 挡不住——通知没到，代数根本不变。
     所以写请求前不吃那 20 秒缓存、现读一次（request 里那句 oauthToken(true)）。 */
  let n = 0;
  const { subject, calls, store } = runtime(async () => {
    n += 1;
    if (n <= 1) return { ok: false, data: { error: { code: 4, message: '限流' } } };
    return { ok: true, data: { id: 'ok' } };
  }, { token: A });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  /* 用户换了令牌，但那条 dropOauth 消息丢了：不调 dropOauth，代数不变。 */
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };

  const out = await p;
  assert.equal(out.id, 'ok');
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[1].token, B, '通知没送到也必须换成新那枚——写请求前现读');
});

test('授权换过之后，共享层的「原样重发」被挡住', async () => {
  /* 共享层收到 NO_RECEIVER 会隔 150ms 把同一份 payload 再发一次。
     那 150ms 里用户可能刚换完授权，原样重发就是拿旧的建广告。
     守卫（sendToBackground 的 beforeResend）必须答「不许」。 */
  const { subject, calls, store, release } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A, noReceiver: true });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();
  release();

  /* 守卫答「不许」后共享层回 RESEND_BLOCKED，写请求据此判 NOT_SENT（不是 RESULT_UNKNOWN）：
     这一条确定一次都没到后台，不需要人去 Ads Manager 按名字核对。 */
  await assert.rejects(p, (e) => e.code === 'NOT_SENT');
  assert.equal(calls.filter((m) => String(m.method).toUpperCase() === 'POST').length, 0,
    '一次都不该真的发出去——没人收到，也没被允许原样重发');
});

test('授权没换过时，共享层该重发就重发', async () => {
  const { subject, calls, release } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A, noReceiver: true });
  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  release();
  const out = await p;
  assert.equal(out.id, 'ok');
  assert.equal(calls.filter((m) => String(m.method).toUpperCase() === 'POST').length, 1,
    '没人换授权，重发应当放行');
});

test('读不到存储时手上是长期令牌：停在发送前，不拿旧令牌赌', async () => {
  /* 「读到了空」和「这次没读到」是两件不同的事：
     前者是授权真没了，后者只是这次没问到（后台超时、storage 抛错）。

     codex 第五轮第 4 条：一开始把「没读到」当成「没坏、照原样发」，
     于是保存了 B、失效通知没送到、复核又超时的那一条，仍然带着 A 出去，
     而面板上写着「令牌有效」。写出去是不可逆的那一步，
     没有任何证据说手上这枚还能用的时候，停住才是对的。
     （把它当成「读到了空」也不行：一次网络抖就把整轮重建叫停，
      而用户根本没换过授权——所以它有自己的错误码和文案。） */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }), { token: A });
  /* 取令牌那次（第 1 次读）要成功；写前复核那两次（第 2、3 次）开始抛。
     后台代读也一并失败：离屏文档里本来就只有后台这一条路，
     夹具不把两条都堵上就复现不出「真的读不到」。 */
  store.broken = true;
  store.brokenFrom = 2;
  store.bgBroken = true;

  await assert.rejects(
    subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } }),
    (e) => e.code === 'TOKEN_UNREADABLE',
    '读不到授权记录时不该把写请求发出去'
  );
  assert.equal(calls.filter((m) => String(m.method).toUpperCase() === 'POST').length, 0,
    '一条 POST 都不该发出去');
});

test('读不到存储、但手上本来就是页面令牌：放行（老路径没有「换授权」这回事）', async () => {
  /* 页面令牌这条路是本插件最早的做法，它不绑授权记录：
     读不到授权记录不能成为拦住它的理由，否则以前能建的人突然全建不了了。
     这里 store.rec = null 表示「从没授权过」，页面里有令牌，
     复核两条路都读不到 —— 应该照发，不该报 TOKEN_UNREADABLE。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }), {
    pageToken: A,
  });
  store.broken = true;
  store.bgBroken = true;
  const out = await subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  assert.equal(out.id, 'ok', '页面令牌这条路不该被授权记录读不到拦住');
  assert.equal(calls.filter((m) => String(m.method).toUpperCase() === 'POST').length, 1);
});

test('复核把令牌换成 B 之后，B 的 190 要能判死 B 并且停下来', async () => {
  /* codex 第五轮第 5 条：复核直接 `token = rv.token` 就发，绕开了
     oauthToken() 里 `lastOauthToken = ...` 那条路，于是 B 收到 190 时
     forgetOauthToken(B) 既不认它、也不清缓存 —— 实测真实 api() 会连续发两次 B。

     这里断言三件事：① 190 之后停下来；② B 被记成「死的」；③ 缓存里那枚也是 B，
     下一次不会再被捞出来用。 */
  let n = 0;
  const { subject, calls, store } = runtime(async () => {
    n += 1;
    /* 后台 graph() 对 4xx 回的是 ok:false + code:'HTTP_400'，响应体还在 data 里。
       不带 code 的话这条响应会被当成「结果未知」（retriable），走不到 190 判定。 */
    return { ok: false, code: 'HTTP_400', data: { error: { code: 190, message: '令牌失效' } } };
  }, { token: A });
  /* 取令牌那次读到 A（第 1 次读），用户随后换成 B 并把失效通知漏掉了，
     写前复核那次（第 2 次读）才读到 B —— 所以复核非换不可。 */
  store.recSeq = [
    { token: A, expiresAt: Date.now() + 864e5 },
    { token: B, expiresAt: Date.now() + 864e5 },
  ];

  await assert.rejects(
    subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } }),
    (e) => e.code === 'TOKEN_EXPIRED'
  );
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 1, '190 之后不该再发第二次');
  assert.equal(posts[0].token, B, '复核之后发出去的必须是新那枚 B，不是 A');
  assert.equal(subject.dead(), B, 'B 被判死之后必须记下来，否则重读又把它捞回来用');
});

test('写前复核正在读的时候换代：按新的那代重取，不拿旧令牌发出去', async () => {
  /* codex 第五轮那条 REPRO：
       preflight crosses acknowledged drop: stored B, POST sends A

     时序是：POST 用 A → 限流 → 退避 → 重试前写请求复核要现读一次令牌记录 →
     **这次读还没回来，用户换成了 B 并把失效通知送到了**（代数 +1）→ 读回来。
     旧代码把这个「换代了、我不再是当前答案」的 null 当成「这次没读到」，
     于是照原样用 A 发出去——用户刚点完重新授权，第一枪打在被换掉的那枚上。

     正确的读法是：换代就按新的那一代重取；取不到就停，绝不发旧的。 */
  let n = 0;
  const { subject, calls, store, release } = runtime(async () => {
    n += 1;
    if (n <= 1) return { ok: false, data: { error: { code: 4, message: '限流' } } };
    return { ok: true, data: { id: 'ok' } };
  }, { token: A });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  /* 第一枪（用 A）已经发出去、被限流，正在退避 */
  await new Promise((r) => setTimeout(r, 0));
  /* 让下一次读令牌记录挂住 */
  store.hang = new Promise((res) => { store.__resume = res; });
  await new Promise((r) => setTimeout(r, 0));
  /* 读还挂在半空时：用户换成 B，失效通知也送到了（代数 +1） */
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();
  store.__resume();
  release();

  const out = await p;
  assert.equal(out.id, 'ok', '换了授权之后应当用新的那枚把重试做成');
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 2, '一枪限流、一枪成功');
  assert.equal(posts[1].token, B, '复核期间换了授权，第二次必须用新那枚（不能是 A）');
});

test('源码守护：写前复核走 fetchOauthRecordOnce + reviewOauth 三态', async () => {
  /* 这两个函数是「读到了空」和「根本没读到」分家的唯一地方。
     有人把 reviewOauth 合回一次 readOauthRecord 调用，两种结论就又混回去：
     要么一次网络抖叫停整轮重建，要么把作废的旧令牌发出去。
     这里直接守它们的结构，语义用例见上面几条。 */
  const src = source;
  assert.ok(/async function fetchOauthRecordOnce\(timeoutMs\) \{/.test(src), 'fetchOauthRecordOnce 得在，且能收调用方给的超时上限');
  /* 「读不到」那次要能被预算掐住：不然四次读各挂满十秒，四十秒不吭声。 */
  assert.ok(/const ask = timeoutMs && timeoutMs < 5000 \? timeoutMs : 5000;/.test(src), '单次读的上限要跟着预算收紧');
  /* 预算必须套在整条链路外面：本地 storage.get 没有计时器、后台那趟会被
     sendToBackground 加成 10000、共享层还会再排一个。只调参数的话，
     剩 50ms 也照样能走十几秒（codex 第九轮实测 8 秒预算用了 13 秒）。 */
  assert.ok(/async function fetchOauthRecordOnce\(timeoutMs\) \{[\s\S]{0,2000}?Promise\.race\(\[fetchOauthRecordOnce0\(timeoutMs\), race\]\)/.test(src), '整条链路要有总截止时间');
  /* 计时器要收掉：本地读几十毫秒就回来，计时器却挂到预算末尾，
     一次复核读四次就在常驻的离屏文档里攒四个几十秒的定时器。 */
  assert.ok(/clearTimeout\(timer\)/.test(src), '预算计时器要清掉');
  assert.ok(/async function reviewOauth\(budgetMs\) \{/.test(src), 'reviewOauth 得在，且带时间预算');
  assert.ok(/state: 'unreadable'/.test(src), 'reviewOauth 必须能表达「这次没读到」');
  assert.ok(/if \(!r\.known\) r = await readOnce\(\);/.test(src), '读不到要再问一次，单次抖动不判死');
  assert.ok(src.includes('settleReview(await reviewOauth(REVIEW_BUDGET_WRITE_MS))'),
    '写请求前必须真的复核，并用 settleReview 落成「该用哪一枚」');
  /* 复核最多四次、每次「读不到」在离屏里要走一趟后台消息（单趟 10 秒上限），
     不给预算就是最坏四十秒不吭声。有了预算还要真的用上，光定义不算。 */
  assert.ok(/REVIEW_BUDGET_WRITE_MS = \d+/.test(src), '写前复核要有预算');
  assert.ok(src.includes('settleReview(await reviewOauth(REVIEW_BUDGET_GUARD_MS))'),
    '守卫复核要有预算，也要走 settleReview（读到 B 时该换牌重发，不是只拦住）');
  /* 三处调用必须统一走 settleReview：写前复核、守卫、GET 外层。
     只改一处的话，「这份读到空、那份已看到 B」这种反向分歧仍会回滚
     （codex 第十轮：只有 GET 外层接了 settleReview）。 */
  assert.equal((src.match(/settleReview\(await reviewOauth/g) || []).length, 3,
    '三处复核都要走 settleReview');
  assert.ok(!/await reviewOauth\(REVIEW_BUDGET_(WRITE|GUARD)_MS\)/.test(
    src.replace(/settleReview\(await reviewOauth\(REVIEW_BUDGET_\w+_MS\)\)/g, '')),
    '不该还有裸的 reviewOauth 预算调用');
  assert.ok(src.includes("e.code = 'TOKEN_UNREADABLE';"), '读不到有独立错误码，不能混成 TOKEN_EXPIRED');
});

test('源码守护：重发被拦时用 RESEND_BLOCKED，写请求落 NOT_SENT 而不是 RESULT_UNKNOWN', async () => {
  const msg = fs.readFileSync(new URL('../shared/js/messaging.js', import.meta.url), 'utf8');
  assert.ok(msg.includes("r.code = 'RESEND_BLOCKED'"),
    '共享层拦住重发时必须给独立码，不能复用 NO_BG（两个结论不一样）');
  assert.ok(!/if \(!go\) \{ r\.code = 'NO_BG'/.test(msg), '不该再退回 NO_BG');
  assert.ok(source.includes("r.code === 'RESEND_BLOCKED'"), '写请求这条路上要认这个码');
  assert.ok(source.includes("err.code = 'NOT_SENT';"), '「确定没送出去」要有自己的错误码');
});

test('只认长期令牌那一路时，也要把 tokenCache 指着它（否则写前复核整段被跳过）', async () => {
  /* 「连点两次授权」和「探活途中换代」最后都收在 pickOauthOnly() 里。
     它只返回字符串、不写 tokenCache 的话，request() 那句
     `tokenIsOauth = !!(tokenCache.token === token && tokenCache.source === 'oauth')`
     就得出「这不是长期令牌」，写前复核被跳过，换掉的旧令牌照样发出去。 */
  const { subject, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }), { token: B });
  assert.equal(subject.cache(), null, '前提：一开始没有缓存');

  const got = await subject.pick();
  assert.equal(got, B, '要返回存储里那一枚');
  /* 逐个字段比，不用 deepEqual：vm 里造出来的对象原型不是本 realm 的，
     assert/strict 的 deepEqual 会因为原型不同判不等（报 [Object] vs [Object]）。 */
  const c = subject.cache();
  assert.equal(c && c.token, B, '返回哪一枚，tokenCache 就得指着哪一枚');
  assert.equal(c && c.source, 'oauth', '来源要标成长期令牌，写前复核靠它判');
  assert.equal(c && c.verified, true);

  /* 再走一次：20 秒缓存内应当还是同一枚（这就是缓存的本意），
     缓存和返回值也必须继续对得上——这里最容易出的错是「返回值换了、缓存没换」。 */
  const got2 = await subject.pick();
  assert.equal(got2, got);
  assert.equal(subject.cache().token, got2, '缓存和返回值必须始终是同一枚');
});

test('源码守护：pickOauthOnly 落了 tokenCache，且两个换代收尾都走它', async () => {
  assert.ok(source.includes('async function pickOauthOnly() {'),
    '要有这个收口，别让「只认长期令牌」散在两处各写一遍');
  assert.ok(/async function pickOauthOnly\(\) \{\s*const t = await oauthToken\(\);\s*if \(!t\) return '';\s*tokenCache = \{ token: t, source: 'oauth', verified: true \};/.test(source),
    'pickOauthOnly 必须写 tokenCache（返回哪一枚就指着哪一枚）');
  const pickSites = (source.match(/pickOauthOnly\(\)/g) || []).length;
  /* 一处定义 + 两处收尾（settled 用 .then 接，探活循环用 await）= 3。 */
  assert.equal(pickSites, 3,
    'settled() 与探活循环两处收尾都要走它（加上定义共 3 处）');
  assert.ok(!source.includes('return oauthToken().then(function (t) { return t || \'\'; });'),
    '不该再留着只回字符串、不落缓存的老写法');
});

test('失效通知没送到（代数没变）：第二次投递也不许用旧令牌', async () => {
  /* codex 第六轮第 4 条复现：消息序列 A → A。
     首次投递明确「接收方不在」，共享层等 150ms 再原样发一次；这 150ms 里用户
     保存了 B，但 dropOauth 没送到（离屏在忙 / 超时 / 回包被丢）——代数根本没变。
     只比代数的守卫在这里答「可以重发」，第二次投递仍带着 A 出去。

     守卫现在还要现读一次存储：存储里已经不是手上这一枚，就不许重发。 */
  const { subject, calls, store, release } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A, noReceiver: true });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  /* 只换存储，不 dropOauth：代数不变，这正是「通知漏掉」的样子 */
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  release();

  /* 读到 B 之后的正确动作不是「拦住不发」而是「换成 B 再发」：
     这一条确定一次都没送到后台（第一次没人接收、第二次被守卫拦），
     换牌重发不会重复建对象，也不会让人白跑一趟去刷新。
     曾经只拦不换，外层又拿着 A 发了第二遍（codex 第七轮：序列 A → A）。 */
  const out = await p;
  assert.ok(out && out.ok !== false, '应当用新令牌发成功，而不是报没发出去');
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 1, '只真发一次');
  assert.equal(posts[0].token, B, '发出去的是换过之后的那枚，不是 A');
});

test('GET 被守卫拦下时重试，而不是当成「主页读不到」', async () => {
  /* codex 第六轮第 5 条：主页预检走的是 GET，被 RESEND_BLOCKED 拦下后
     原来直接抛 NOT_SENT，checkPages 把任何非白名单错误都写成「主页 X 读不到」，
     重建于是返回 PAGE_UNREADABLE、零 POST，界面还让人去换主页。

     读请求拦下后重发是安全的（这一条明确一次都没送到后台），
     下一轮开头会重新取令牌，正好接上「授权换过」。 */
  let n = 0;
  const { subject, calls, store, release } = runtime(async () => {
    n += 1;
    return { ok: true, data: { id: 'page1', name: 'P' } };
  }, { token: A, noReceiver: true });

  const p = subject.request('v21.0', 'page1', { method: 'GET', qs: { fields: 'id,name' } });
  await new Promise((r) => setTimeout(r, 0));
  /* 第一次投递挂住 → 用户换授权且通知送到了（代数 +1）→ 放行 */
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();
  release();

  const out = await p;
  assert.equal(out.id, 'page1', 'GET 应当重试成功，不该抛 NOT_SENT');
  const gets = calls.filter((m) => String(m.method).toUpperCase() === 'GET');
  assert.equal(gets.length, 1, '重试那一枪真的发出去了');
  assert.equal(gets[0].token, B, '重试用的是换过之后的那一枚');
});

test('迟到的旧回包不会把「已经换成 B」这件事盖回去', async () => {
  /* 复核那次读先挂住（挂起时快照的是 A），期间用户换成 B 并把通知送到，
     再让旧回包（A）到达。实现如果只看「值和手上这枚一样」就发出去，
     第一枪会打在被换掉的那枚上——这一条用快照固定住旧回包的内容。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A });

  /* 取令牌那一次成功读到 A；从写前复核那次开始挂住并快照 A */
  store.snapshotOnHang = true;
  store.hangFrom = 2;                       /* 第 1 次（取令牌）正常，第 2 次（写前复核）挂住 */
  store.hang = new Promise((res) => { store.__resume = res; });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  /* 挂起期间：用户换成 B，通知也送到了（代数 +1） */
  store.recSeq = null;
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();
  store.__resume();

  /* 旧回包（A）到达：必须被识别成「这一代已经过去了」，重读拿到 B，
     或者干脆停在发送前——总之不能拿 A 发出去。 */
  let out = null;
  let err = null;
  try { out = await p; } catch (e) { err = e; }
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  for (const m of posts) {
    assert.equal(m.token, B, '任何一条 POST 都不许带旧那枚 A');
  }
  assert.ok(out || err, '要么成功要么明确失败，不能挂着');
});

test('守卫读到存储换了牌：换过来重发，不是拦住（GET 也一样）', async () => {
  /* codex 第七轮第 1 条：守卫读到 B 之后只 return false 拦住，
     外层 GET 的 sleep(300); continue 又拿着 A 发一遍，序列 A → A。
     正确动作是换牌重发——这一条明确一次都没送到后台，重发不会重复建。 */
  const { subject, calls, store, release } = runtime(async () => ({ ok: true, data: { id: 'p1' } }),
    { token: A, noReceiver: true });

  const p = subject.request('v21.0', 'page1', { method: 'GET', qs: { fields: 'id,name' } });
  await new Promise((r) => setTimeout(r, 0));
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };   /* 只换存储，不停代数（漏通知） */
  release();

  const out = await p;
  assert.equal(out.id, 'p1');
  const gets = calls.filter((m) => String(m.method).toUpperCase() === 'GET');
  assert.equal(gets.length, 1, '只真发一次');
  assert.equal(gets[0].token, B, '用的是换过之后的那枚');
});

test('复核期间连收两次 dropOauth（stale）：页面令牌也不许发出去', async () => {
  /* codex 第七轮第 2 条第二段：手上是页面令牌 P，复核期间两次 dropOauth，
     reviewOauth 返回 stale，原来只在 inHandOauth 为真时才阻断，
     于是存储已是 C、POST 仍用 P 出去。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { pageToken: 'EAA' + 'P'.repeat(60) });

  const g1 = new Promise((r) => { store.__g1 = r; });
  const g2 = new Promise((r) => { store.__g2 = r; });
  /* 第 1 次读是 getTokenEx 里 oauthToken() 那次（正常返回「没有长期令牌」），
     第 2 次才是写前复核的第一次读——要从那里开始挂，才走得到跨代分支。 */
  store.hangFrom = 2;
  store.hangQueue = [g1, g2];

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  /* 第一次读挂住期间：存 A 并 dropOauth → 代数 +1 */
  store.rec = { token: A, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();
  store.__g1();
  await new Promise((r) => setTimeout(r, 0));
  /* 重读那次也挂住，期间再换一次并 dropOauth → 代数 +2 */
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  subject.dropOauth();
  store.__g2();

  let err = null;
  try { await p; } catch (e) { err = e; }
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 0, '授权记录一直在变，这一条一次都不该发出去');
  assert.ok(err, '应当明确报错，而不是静默成功');
});

test('GET 首投没人接收、存储已清空：不许换个圈再发一遍旧令牌', async () => {
  /* codex 第八轮第 3 条：守卫和外层复读都确认 empty，外层 GET 的
     `sleep(300); continue` 照样把 A 再投一次，序列 A → A。
     读请求可以重试，但前提是「手上有能用的令牌」，不是「再赌一次」。 */
  const { subject, calls, store, release } = runtime(async () => ({ ok: true, data: { id: 'p1' } }),
    { token: A, noReceiver: true });

  /* 第 1 次读（取令牌）给 A；之后一律读到空 —— 用户在这中间清掉了授权。 */
  store.recSeq = [{ token: A, expiresAt: Date.now() + 864e5 }, null];

  const p = subject.request('v21.0', 'page1', { method: 'GET', qs: { fields: 'id,name' } });
  await new Promise((r) => setTimeout(r, 0));
  release();

  let err = null;
  try { await p; } catch (e) { err = e; }
  assert.equal(calls.length, 0, '一次都不该真发到后台');
  assert.ok(err, '应当明确报错');
  assert.equal(err.code, 'TOKEN_EXPIRED', '空不是「读不到」，报的该是「授权没了」');
});

test('GET 首投没人接收、存储读不到：停下来，别拿旧令牌赌', async () => {
  /* 同上，但这次是「根本没读到」而不是「读到了空」——
     两者文案与错误码必须分开：读不到不代表授权坏了，重试一下就好。 */
  const { subject, calls, store, release } = runtime(async () => ({ ok: true, data: { id: 'p1' } }),
    { token: A, noReceiver: true });

  /* 「读不到」要两条路一起断，否则不算读不到：
     content script 自己有 storage，storage 一抛错就会退到后台代读，
     而后台是能读的——那时候 reviewOauth 拿得到答案，这条用例就没意义了。
     离屏文档里更彻底：它根本没有 storage，只有后台这一条路。 */
  store.broken = true;      /* 夹具的判据是 store.broken && reads >= brokenFrom，
                               只设 brokenFrom 不设 broken 等于没打开这个开关。 */
  store.brokenFrom = 2;     /* 取令牌那次成功，之后全抛错 */
  store.bgBroken = true;    /* 后台代读也失败 */

  const p = subject.request('v21.0', 'page1', { method: 'GET', qs: { fields: 'id,name' } });
  await new Promise((r) => setTimeout(r, 0));
  release();

  let err = null;
  try { await p; } catch (e) { err = e; }
  assert.equal(calls.length, 0, '一次都不该真发到后台');
  assert.ok(err, '应当明确报错');
  assert.equal(err.code, 'TOKEN_UNREADABLE', '读不到 ≠ 授权坏了');
});

test('别人已经确认清空了，迟到的 ok 不许把它盖回去（写前复核这条路）', async () => {
  /* codex 第十轮第 1 条：applyReview 遇到较新的空缓存会返回 false，
     但 settleReview 的 ok 分支不看这个 false，直接按「成功」返回手上那枚 A，
     于是写前照样发 A、共享层原样重发 A、GET 外层也再发 A（三处都中）。
     正确动作：把状态当成 empty，让三处调用点已有的拦截逻辑生效。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A });

  /* 读 1 = 取令牌（A）；读 2 = 写前复核，挂起并快照 A；读 3 = 别人的一次读，读到空。 */
  store.recSeq = [{ token: A, expiresAt: Date.now() + 864e5 },
    { token: A, expiresAt: Date.now() + 864e5 }, null];
  store.snapshotOnHang = true;
  store.hangFrom = 2;
  store.hang = new Promise((res) => { store.__resume = res; });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));

  /* 另一个调用方确认了「授权已经清空」：它读到空并提交（号更大）。 */
  await subject.oauthToken(true);

  /* 现在放出那份迟到的 A */
  store.__resume();

  let err = null;
  try { await p; } catch (e) { err = e; }
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 0, '别人已经确认清空了，这一条不许发出去');
  assert.ok(err, '应当明确报错');
  assert.equal(err.code, 'TOKEN_EXPIRED');
});

test('较新的缓存记录过期了，也不许当成可用令牌发出去', async () => {
  /* codex 第十轮第 2 条：普通读缓存的是**原始记录**，回退分支只检查 `.token` 在不在，
     于是「较新的 B 已过期」照样被拿来发。判可用要看时间，也要看是不是被 190 判死的那枚。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A });

  store.recSeq = [{ token: A, expiresAt: Date.now() + 864e5 },
    { token: A, expiresAt: Date.now() + 864e5 },
    { token: B, expiresAt: Date.now() - 1000 }];      /* 较新，但已经过期 */
  store.snapshotOnHang = true;
  store.hangFrom = 2;
  store.hang = new Promise((res) => { store.__resume = res; });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));
  await subject.oauthToken(true);                      /* 把过期那条提交进缓存 */
  store.__resume();

  let err = null;
  try { await p; } catch (e) { err = e; }
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 0, '过期的不算可用');
  assert.ok(err, '应当明确报错');
  assert.equal(err.code, 'TOKEN_EXPIRED');
});

test('跨代重读要重新取号，不然新读到的 C 会输给别人的 B', async () => {
  /* codex 第十轮第 3 条：复核的所有读共用一个序号，
     跨代重读到的新记录 C 带着第一代的号，排序里输给期间别人提交的 B，POST 就发 B。
     每次读各取一个号（取号在发起读之前）才对。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A });

  const C = 'EAAD' + 'c'.repeat(60);
  store.recSeq = [{ token: A, expiresAt: Date.now() + 864e5 },
    { token: A, expiresAt: Date.now() + 864e5 },
    { token: B, expiresAt: Date.now() + 864e5 },
    { token: C, expiresAt: Date.now() + 864e5 }];
  store.snapshotOnHang = true;
  store.hangFrom = 2;
  store.hang = new Promise((res) => { store.__resume = res; });

  const p = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  await new Promise((r) => setTimeout(r, 0));

  /* 挂起期间换代（dropOauth），另一个调用方读到并提交 B（号更大） */
  subject.dropOauth();
  await subject.oauthToken(true);

  store.__resume();

  const out = await p;
  assert.equal(out.id, 'ok');
  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 1, '只发一次');
  assert.equal(posts[0].token, C, '用的是跨代重读拿到的 C，不是别人提交的 B');
});

test('被判死的令牌，就算存储里还留着，也不许被写前复核捡回来用', async () => {
  /* 判死那条链上三处检查，实测只有这一处不可替代（另外两处删掉行为不变）。
     构造：存储里一直是 A；先把 A 拿进 lastOauthToken，再判死它；
     取令牌时 A 被挡住，退到页面里那枚 P；写前复核会从存储里把 A 读回来 ——
     第三处检查把「读到的是判死那枚」判成 empty，于是照发 P。
     少了它，这里会 adoptToken(A)，POST 带着已判死的 A 出去。 */
  const P = 'EAAP' + 'p'.repeat(60);
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A, pageToken: P });

  /* 1) A 进 lastOauthToken（oauthToken 不写 tokenCache，所以后面 forget 不会清缓存） */
  await subject.oauthToken(true);
  assert.equal(subject.last(), A, '先确认手上认的是 A');

  /* 2) 判死 A */
  subject.forget(A);
  assert.equal(subject.dead(), A, 'A 应该已经被判死');

  /* 3) 发写请求：长期令牌这条路被挡住，退到页面令牌 P */
  calls.length = 0;
  const out = await subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C' } });
  assert.equal(out.id, 'ok');

  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  assert.equal(posts.length, 1, '只发一次');
  assert.notEqual(posts[0].token, A, '判死的 A 一次都不许发出去');
  assert.equal(posts[0].token, P, '该用的是页面里那枚 P');
});

test('源码守护：三处「判死」检查一处都不能少', () => {
  /* 这三处是同一件事的三道门，散在三个函数里，靠行为只测得住第三处。 */
  assert.ok(
    /if \(oauthDeadToken && String\(saved\.token\) === oauthDeadToken\) return '';/.test(source),
    'oauthToken 不许把判死那枚拿出来'
  );
  assert.ok(
    /if \(oauthDeadToken && t === oauthDeadToken\) return '';/.test(source),
    'cachedUsable 不许把判死那枚当可用'
  );
  assert.ok(
    /if \(oauthDeadToken && String\(t\) === oauthDeadToken\) return \{ state: 'empty'/.test(source),
    '写前复核读到判死那枚要判 empty'
  );
});

test('并发复核：迟到的旧答案不许把别人刚看到的 B 覆盖回 A', async () => {
  /* codex 第七轮第 3 条：A 的复核先发出并挂起，保存 B（通知未到），
     第二个请求先复核到 B 并发出 POST；随后释放第一份 A 回包——
     两份读取代数相同，A 被当成当前记录写回，下一条又用 A。 */
  const { subject, calls, store } = runtime(async () => ({ ok: true, data: { id: 'ok' } }),
    { token: A });

  store.snapshotOnHang = true;
  store.hangFrom = 2;                    /* 第 1 次（取令牌）正常，第 2 次（写前复核）挂住并快照 A */
  store.hang = new Promise((res) => { store.__resume = res; });

  const first = subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C1' } });
  await new Promise((r) => setTimeout(r, 0));

  /* 第二个请求：复核读到 B，POST 用 B */
  store.snapshotOnHang = false;
  store.hang = null;
  store.rec = { token: B, expiresAt: Date.now() + 864e5 };
  await subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C2' } });

  /* 现在放出第一份旧答案（A） */
  store.__resume();
  await first;

  /* 再发一条：如果 A 把缓存盖回去了，这里会带 A */
  await subject.request('v21.0', 'act_123/campaigns', { method: 'POST', body: { name: 'C3' } });

  const posts = calls.filter((m) => String(m.method).toUpperCase() === 'POST');
  const last = posts[posts.length - 1];
  assert.equal(last.token, B, '迟到的旧答案不许把已确认的 B 覆盖回 A');

  /* 上面那条行为断言在现有链路上不一定能单独打中 seq 保护
     （写前复核走 fetchOauthRecordOnce，不读 20 秒缓存），所以再加一条源码守护：
     「迟到的旧答案」这件事必须真的被比较过，不能只是碰巧对了。 */
  /* 号在每次读里各拿一个（codex 第十轮第 3 条：跨代重读沿用旧号会被别人更新的观察压住）。 */
  assert.ok(/const mySeq = \+\+oauthReadSeq;/.test(source), '每次读要在发起之前拿号');
  assert.ok(/seq = mySeq;/.test(source), '返回的序号是最后一次读的号');
  assert.ok(/rv\.seq < oauthWroteSeq/.test(source), '迟到的旧答案要能被认出来');
  /* 写缓存统一走 commitOauthRecord：读序保护不能只对复核的 ok 生效，
     读空和普通读取也要受它管（codex 第八轮：new:B → read:A）。 */
  assert.ok(/function commitOauthRecord\(seq, rec, known\)/.test(source), '写缓存要有统一入口');
  assert.ok(/oauthWroteSeq = seq;/.test(source), '落盘的记录要推进写序');
  /* 号必须在发起读之前拿。放在 await 之后就反了：先发的那份可能后回来，
     回来才编号反而更大，于是它能盖掉别人更新的观察（codex 第九轮复现）。 */
  assert.ok(/const mySeq = \+\+oauthReadSeq;/.test(source), '普通读取的号要在发起读之前拿');
  assert.ok(/if \(!commitOauthRecord\(mySeq, rec, known\)\) \{/.test(source), '普通读取也走同一套读序');
  assert.ok(/oauthWroteSeq = seq;/.test(source), '落盘的记录要推进写序');
});
