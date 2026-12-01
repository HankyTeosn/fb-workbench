/* 消息层 · shared/js/messaging.js

   跑法：node tools/verify-messaging.mjs

   这是全插件所有跨页面通信的地基：五个模块的请求、五个后台的路由、进度广播，
   全都走这里。它出错的症状是「某个模块偶尔没反应」——最难查的那种：
     - lastError 没转成 { ok:false }  → 上层读 r.ok 拿到 undefined，静默当成功
     - Chrome 明确报告没有接收方时允许重试，回包丢失时重发可能造成重复写入
     - 不带 __m，m03 和 m04 都有 enqueue，会互相抢答
     - onMsg 的 handler 抛错没兜住     → 回调永远不回，前端等到 60 秒超时
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, 'shared', 'js', 'messaging.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

/* 假时钟：定时器先进队列，测试自己决定什么时候走 */
function clock() {
  const q = [];
  let seq = 0;
  return {
    setTimeout(fn, ms) { const id = ++seq; q.push({ id, fn, ms, dead: false }); return id; },
    clearTimeout(id) { const t = q.find((x) => x.id === id); if (t) t.dead = true; },
    pending: () => q.filter((t) => !t.dead),
    /* 走掉第一个（最近的）定时器 */
    tick() {
      const t = q.find((x) => !x.dead);
      if (!t) return false;
      t.dead = true;
      t.fn();
      return true;
    },
    tickAll() { let n = 0; while (this.tick()) n++; return n; },
    delays: () => q.filter((t) => !t.dead).map((t) => t.ms),
    reset() { q.length = 0; },
  };
}

/* chrome 假货：sendMessage 按队列出结果，onMessage 收集监听器 */
function mkChrome(opts) {
  const o = opts || {};
  const sent = [];
  const tabSent = [];
  const listeners = [];
  const replies = (o.replies || []).slice();
  const ch = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sent.push(msg);
        if (o.sendThrows) throw new Error('扩展上下文失效');
        const r = replies.length ? replies.shift() : { ok: true };
        if (r === 'LAST_ERROR') { ch.runtime.lastError = { message: 'Receiving end does not exist.' }; cb(undefined); ch.runtime.lastError = null; return; }
        if (r === 'ASYNC_ERROR') { ch.runtime.lastError = { message: 'The message port closed before a response was received.' }; cb(undefined); ch.runtime.lastError = null; return; }
        if (r === 'NEVER') return;               /* 回调永不触发 */
        cb(r);
      },
      onMessage: { addListener(fn) { listeners.push(fn); } },
    },
    tabs: {
      sendMessage(tabId, msg, cb) {
        tabSent.push({ tabId, msg });
        if (o.tabNever) return;
        const r = o.tabReply === undefined ? { ok: true } : o.tabReply;
        if (r === 'LAST_ERROR') { ch.runtime.lastError = { message: 'Could not establish connection.' }; cb(undefined); ch.runtime.lastError = null; return; }
        cb(r);
      },
    },
    sent, tabSent, listeners,
  };
  return ch;
}

function load(ch, ck, moduleId) {
  const win = {};
  const fn = new Function('window', 'self', 'chrome', 'setTimeout', 'clearTimeout', SRC + '\nreturn (typeof window !== "undefined" ? window : self).FBKit;');
  const K = fn(win, win, ch, ck.setTimeout, ck.clearTimeout);
  if (moduleId) win.__FB_MODULE = moduleId;
  return { K, win };
}

const tick = () => new Promise((r) => process.nextTick(r));

/* 等一个 Promise，期间把微任务和假定时器都推完（冷启动重试挂的就是 150ms 那个定时器） */
async function drain(p, ck) {
  let done = false;
  let val;
  p.then((v) => { done = true; val = v; }, () => { done = true; });
  for (let i = 0; i < 10 && !done; i++) { await tick(); ck.tickAll(); }
  return val;
}

console.log('[1] withTimeout：后台不吭声时不能永久挂着');
{
  const ck = clock();
  const ch = mkChrome({ replies: ['NEVER'] });
  const { K } = load(ch, ck);
  let got = null;
  const p = K.sendBg({ type: 'x' }, { timeout: 5000 }).then((r) => { got = r; });
  await tick();
  check('还没超时前不返回', got === null, JSON.stringify(got));
  ck.tickAll();
  await p;
  check('超时返回 ok:false', got && got.ok === false, JSON.stringify(got));
  check('超时带 code=TIMEOUT', got.code === 'TIMEOUT', String(got.code));
  check('超时文案写了秒数', /5s/.test(got.error), String(got.error));

  const ck2 = clock();
  const { K: K2 } = load(mkChrome(), ck2);
  const r2 = await K2.sendBg({ type: 'x' }, { timeout: 0 });
  check('timeout:0 不挂定时器', ck2.pending().length === 0, String(ck2.pending().length));
  check('timeout:0 正常拿到回包', r2.ok === true, JSON.stringify(r2));
}

console.log('[2] wrap：lastError 一定要变成 ok:false');
{
  const ck = clock();
  const { K } = load(mkChrome({ replies: ['LAST_ERROR', 'LAST_ERROR'] }), ck);
  const r = await drain(K.sendBg({ type: 'x' }, { timeout: 0 }), ck);
  check('lastError → ok:false', r.ok === false, JSON.stringify(r));
  check('lastError 的文案带出来', /Receiving end/.test(r.error), String(r.error));
  check('code 是 NO_BG（后台不在）', r.code === 'NO_BG', String(r.code));

  const ck2 = clock();
  const { K: K2 } = load(mkChrome({ sendThrows: true }), ck2);
  const r2 = await drain(K2.sendBg({ type: 'x' }, { timeout: 0 }), ck2);
  check('sendMessage 自己抛错也兜住', r2.ok === false && r2.code === 'NO_BG', JSON.stringify(r2));
  check('抛错文案带出来', /扩展上下文失效/.test(r2.error), String(r2.error));

  const ck3 = clock();
  const { K: K3 } = load(mkChrome({ replies: [undefined, undefined] }), ck3);
  const r3 = await drain(K3.sendBg({ type: 'x' }, { timeout: 0 }), ck3);
  check('回调给 undefined 时说明「无响应」', r3.ok === false && /无响应/.test(r3.error), JSON.stringify(r3));
}

console.log('[3] sendBg：冷启动那一次失败要重试');
{
  const ck = clock();
  const ch = mkChrome({ replies: ['LAST_ERROR', { ok: true, value: 7 }] });
  const { K } = load(ch, ck);
  const p = K.sendBg({ type: 'x' }, { timeout: 0 });
  await tick();
  check('第一次失败后先等着', ch.sent.length === 1, String(ch.sent.length));
  check('等了 150ms 再发', ck.delays().indexOf(150) >= 0, JSON.stringify(ck.delays()));
  ck.tick();
  const r = await p;
  check('第二次成功拿到结果', r.ok === true && r.value === 7, JSON.stringify(r));
  check('总共只发了两次', ch.sent.length === 2, String(ch.sent.length));

  const ck2 = clock();
  const ch2 = mkChrome({ replies: ['LAST_ERROR', 'ASYNC_ERROR'] });
  const { K: K2 } = load(ch2, ck2);
  const p2 = K2.sendBg({ type: 'x' }, { timeout: 0 });
  await tick();
  ck2.tick();
  const r2 = await p2;
  check('两次都失败就返回失败（不无限重试）', r2.ok === false, JSON.stringify(r2));
  check('也是两次，不是三次', ch2.sent.length === 2, String(ch2.sent.length));

  const ck3 = clock();
  const ch3 = mkChrome({ replies: [{ ok: true }] });
  const { K: K3 } = load(ch3, ck3);
  await K3.sendBg({ type: 'x' }, { timeout: 0 });
  check('第一次就成功不重试', ch3.sent.length === 1, String(ch3.sent.length));
  check('也没挂 150ms 定时器', ck3.delays().length === 0, JSON.stringify(ck3.delays()));

  const ck4 = clock();
  const ch4 = mkChrome({ replies: [{ ok: false, code: 'OTHER' }] });
  const { K: K4 } = load(ch4, ck4);
  await K4.sendBg({ type: 'x' }, { timeout: 0 });
  check('别的错误码不重试（只管 NO_BG）', ch4.sent.length === 1, String(ch4.sent.length));

  const ck5 = clock();
  const ch5 = mkChrome({ replies: ['ASYNC_ERROR'] });
  const { K: K5 } = load(ch5, ck5);
  const r5 = await drain(K5.sendBg({ type: 'enqueue' }, { timeout: 0 }), ck5);
  check('回包通道断开时保留错误', r5.ok === false && /port closed/.test(r5.error), JSON.stringify(r5));
  check('回包通道断开时不重发写入请求', ch5.sent.length === 1, String(ch5.sent.length));

  const ck6 = clock();
  const ch6 = mkChrome({ sendThrows: true });
  const { K: K6 } = load(ch6, ck6);
  await drain(K6.sendBg({ type: 'enqueue' }, { timeout: 0 }), ck6);
  check('发送同步抛错时不重发', ch6.sent.length === 1, String(ch6.sent.length));

  const ck7 = clock();
  const ch7 = mkChrome({ replies: [{ ok: false, code: 'NO_BG', error: 'Receiving end does not exist.' }] });
  const { K: K7 } = load(ch7, ck7);
  await drain(K7.sendBg({ type: 'enqueue' }, { timeout: 0 }), ck7);
  check('业务回包里出现同样错误时不重发', ch7.sent.length === 1, String(ch7.sent.length));
}

console.log('[4] sendBg：消息要带模块号');
{
  const ck = clock();
  const ch = mkChrome();
  const { K } = load(ch, ck, 'm06');
  await K.sendBg({ type: 'x' });
  check('自动补 __m', ch.sent[0].__m === 'm06', JSON.stringify(ch.sent[0]));

  const ck2 = clock();
  const ch2 = mkChrome();
  const { K: K2 } = load(ch2, ck2, 'm06');
  await K2.sendBg({ type: 'x', __m: 'm03' });
  check('已经有了不覆盖', ch2.sent[0].__m === 'm03', JSON.stringify(ch2.sent[0]));

  const ck3 = clock();
  const ch3 = mkChrome();
  const { K: K3 } = load(ch3, ck3);
  const msg = { type: 'x', deep: { a: 1 } };
  await K3.sendBg(msg);
  check('没有模块号时不加 __m', ch3.sent[0].__m === undefined, JSON.stringify(ch3.sent[0]));
  check('不往调用方那个对象上写 __m', msg.__m === undefined, JSON.stringify(msg));

  const ck4 = clock();
  const ch4 = mkChrome();
  const { K: K4 } = load(ch4, ck4, 'm04');
  await K4.sendBg({ type: 'x' });
  check('补 __m 时是浅拷贝，原字段都在', ch4.sent[0].type === 'x', JSON.stringify(ch4.sent[0]));
}

console.log('[5] sendTab：没有标签页就别发');
{
  const ck = clock();
  const ch = mkChrome();
  const { K } = load(ch, ck);
  const r = await K.sendTab(null, { type: 'x' });
  check('tabId 为空直接回 NO_TAB', r.ok === false && r.code === 'NO_TAB', JSON.stringify(r));
  check('一个消息都没发出去', ch.tabSent.length === 0, String(ch.tabSent.length));

  const r2 = await K.sendTab(9, { type: 'x' });
  check('有 tabId 就发到那个页面', ch.tabSent.length === 1 && ch.tabSent[0].tabId === 9, JSON.stringify(ch.tabSent[0]));

  const ck2 = clock();
  const ch2 = mkChrome({ tabReply: 'LAST_ERROR' });
  const { K: K2 } = load(ch2, ck2);
  const r3 = await K2.sendTab(9, { type: 'x' }, { timeout: 0 });
  check('页面没 inject 时回 NO_CONTENT', r3.ok === false && r3.code === 'NO_CONTENT', JSON.stringify(r3));
}

console.log('[6] onMsg：同步 / 异步 / 抛错 / 不是自己的消息');
{
  const ck = clock();
  const ch = mkChrome();
  const { K } = load(ch, ck, 'm06');
  let got = null;
  K.onMsg((msg) => ({ ok: true, echo: msg.type }));
  const listener = ch.listeners[0];
  const returned = listener({ __m: 'm06', type: 'ping' }, {}, (r) => { got = r; });
  check('同步返回时直接回，不用 return true', returned === false, String(returned));
  check('回包是 handler 的返回值', got && got.ok === true && got.echo === 'ping', JSON.stringify(got));

  got = null;
  const ret2 = listener({ __m: 'm03', type: 'ping' }, {}, (r) => { got = r; });
  check('别的模块的消息不接', ret2 === false, String(ret2));
  check('也不回包（留给那个模块的监听器）', got === null, JSON.stringify(got));

  const ck2 = clock();
  const ch2 = mkChrome();
  const { K: K2 } = load(ch2, ck2, 'm06');
  let got2 = null;
  K2.onMsg(async () => ({ ok: true, slow: 1 }));
  const ret3 = ch2.listeners[0]({ type: 'ping' }, {}, (r) => { got2 = r; });
  check('异步 handler 要 return true（保持通道开着）', ret3 === true, String(ret3));
  await tick();
  check('异步结果也回来了', got2 && got2.ok === true && got2.slow === 1, JSON.stringify(got2));

  const ck3 = clock();
  const ch3 = mkChrome();
  const { K: K3 } = load(ch3, ck3, 'm06');
  let got3 = null;
  K3.onMsg(() => { throw new Error('炸了'); });
  K3.onMsg(() => { throw new Error('炸了'); });
  const ret4 = ch3.listeners[1]({ type: 'ping' }, {}, (r) => { got3 = r; });
  check('handler 同步抛错也要回包', got3 && got3.ok === false, JSON.stringify(got3));
  check('抛错文案带出来', /炸了/.test(got3.error), String(got3.error));
  check('抛错时不占用通道（return false）', ret4 === false, String(ret4));

  const ck4 = clock();
  const ch4 = mkChrome();
  const { K: K4 } = load(ch4, ck4, 'm06');
  let got4 = null;
  K4.onMsg(async () => { throw new Error('异步炸了'); });
  const ret5 = ch4.listeners[0]({ type: 'ping' }, {}, (r) => { got4 = r; });
  check('异步抛错时 return true', ret5 === true, String(ret5));
  await tick();
  check('reject 也转成 ok:false', got4 && got4.ok === false, JSON.stringify(got4));
  check('reject 文案带出来', /异步炸了/.test(got4.error), String(got4.error));

  const ck5 = clock();
  const ch5 = mkChrome();
  const { K: K5 } = load(ch5, ck5, 'm06');
  let called5 = false;
  K5.onMsg(() => undefined);
  ch5.listeners[0]({ type: 'ping' }, {}, () => { called5 = true; });
  check('handler 返回 undefined 时不回包（让别的监听器答）', called5 === false, String(called5));

  const ck6 = clock();
  const ch6 = mkChrome();
  const { K: K6 } = load(ch6, ck6, 'm06');
  let got6 = null;
  K6.onMsg(async () => undefined);
  ch6.listeners[0]({ type: 'ping' }, {}, (r) => { got6 = r; });
  await tick();
  check('异步返回 undefined 时补 { ok:true }', got6 && got6.ok === true, JSON.stringify(got6));
}

console.log('[7] emit：广播不能因为没人接就抛出去');
{
  const ck = clock();
  const ch = mkChrome({ replies: ['ASYNC_ERROR'] });
  const { K } = load(ch, ck);
  let threw = null;
  try { K.emit({ __m: 'mNNp', type: 'progress' }); } catch (e) { threw = e; }
  check('回包是错误也不抛', threw === null, threw && threw.message);
  check('真的发出去了', ch.sent.length === 1, String(ch.sent.length));

  const ck2 = clock();
  const ch2 = mkChrome({ sendThrows: true });
  const { K: K2 } = load(ch2, ck2);
  let threw2 = null;
  try { K2.emit({ type: 'x' }); } catch (e) { threw2 = e; }
  check('sendMessage 抛错也不外泄', threw2 === null, threw2 && threw2.message);
}

console.log('[8] 源码守护');
{
  check('默认超时 60 秒', /DEFAULT_TIMEOUT = 60000/.test(SRC), '');
  check('__m 用浅拷贝补，不改调用方对象', /payload\.__m = id/.test(SRC), '');
  check('onMsg 先比 __m 再调 handler', SRC.indexOf("msg.__m !== mine") < SRC.indexOf('out = handler(msg, sender)'), '');
  check('emit 吞掉 lastError', /void chrome\.runtime\.lastError/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 消息层全部通过（${assertions} 项）`);
