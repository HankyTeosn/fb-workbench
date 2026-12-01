/* 08 · 违规通知清理（被动技能）—— 网络层与 DOM 层

   网络层（08/notif-net.js）是个 IIFE，一加载就把 window.fetch 换掉。
   这里直接 eval 真源码、喂假 fetch，跟它自己的 test-inject.js 一个路子 ——
   手抄一遍过滤规则的话，源码改了测试照样绿，等于没测。

   DOM 层（08/notif-dom.js）从源码里切函数出来喂迷你 DOM，
   跟它自己的 test-dom.js 一样。sweep 夹在中间要真 DOM，用桩替掉。 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const fails = [];
process.on('exit', () => {
  console.log('');
  if (fails.length) {
    console.log('✗ 违规通知清理：' + fails.length + ' 项失败');
    for (const f of fails) console.log('  ✗ ' + f);
    process.exitCode = 1;
  } else {
    console.log('✓ 违规通知清理：全部通过');
  }
});

let pass = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { pass++; }
  else fails.push(name + '：期望 ' + w + '，实际 ' + g);
}
function ok(name, cond, detail) {
  if (cond) { pass++; }
  else fails.push(name + (detail === undefined ? '' : '　→ ' + JSON.stringify(detail)));
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; }
  else fails.push(name + '：' + JSON.stringify(String(hay).slice(0, 160)) + ' 里没有 ' + JSON.stringify(needle));
}

/* ══════════════════════ 网络层 ══════════════════════ */

const NET_SRC = fs.readFileSync(path.join(ROOT, '08', 'notif-net.js'), 'utf8');

function bootNet(o) {
  o = o || {};
  const store = Object.assign({}, o.flags || {});
  const win = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); }
    },
    fetch: null
  };
  let served = { body: '{}', headers: null, url: '' };

  win.fetch = function () {
    const res = new Response(served.body, {
      status: 200,
      headers: served.headers || { 'content-type': 'application/json; charset=utf-8' }
    });
    if (served.url) Object.defineProperty(res, 'url', { value: served.url, configurable: true });
    return Promise.resolve(res);
  };

  /* JSON 也用桩 —— 预筛省掉的正是 JSON.parse，只有数得到它才算测到。
   * 用全局 JSON 的话「解析了」和「没解析」的结果一样，断言分不出来。 */
  let parses = 0;
  new Function('window', 'JSON', NET_SRC)(win, {
    parse: (t) => { parses++; return JSON.parse(t); },
    stringify: JSON.stringify
  });

  return {
    win,
    stats: win.__fbwNotifNet,
    parses: () => parses,
    /** 把一份 payload 喂进去，返回 { body, headers, res } */
    async feed(payload, opts) {
      opts = opts || {};
      served = {
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
        headers: opts.headers || null,
        url: opts.url || ''
      };
      const res = await win.fetch(opts.url || '/api/graphql/', {});
      const text = await res.text();
      return { res, text };
    }
  };
}

/* 便利：造一个「通知列表里有 n 条违规」的 payload */
function notifPayload(items) {
  return {
    data: {
      viewer: {
        notification_stories: {
          count: items.length,
          edges: items.map((text) => ({ node: { title: { text: text } } })),
          page_info: { has_next_page: false, end_cursor: 'x' }
        }
      }
    }
  };
}

{
  /* [1] 开关：localStorage 里写 0 就整个不装 */
  const b = bootNet({ flags: { 'fbw.notif.net': '0' } });
  const before = b.win.fetch;
  const r = await b.feed(notifPayload(['垃圾信息', '张三赞了你的帖子']));
  eq('[1] 关掉开关后一条都不摘', JSON.parse(r.text).data.viewer.notification_stories.edges.length, 2);
  ok('[1] 关掉开关时 __fbwNotifNet 仍然挂出来了（只是全 0）', !!b.stats && b.stats.removed === 0);

  /* [2] 正常摘除 + 计数跟着减 */
  const b2 = bootNet();
  const r2 = await b2.feed(notifPayload(['垃圾信息', '我们移除了部分内容或消息', '张三赞了你的帖子']));
  const j2 = JSON.parse(r2.text);
  eq('[2] 三条里摘掉两条', j2.data.viewer.notification_stories.edges.length, 1);
  eq('[2] 留下的那条是点赞', j2.data.viewer.notification_stories.edges[0].node.title.text, '张三赞了你的帖子');
  eq('[2] count 跟着减到 1', j2.data.viewer.notification_stories.count, 1);
  eq('[2] 统计到摘掉 2 条', b2.stats.removed, 2);
  eq('[2] 统计到改写 1 次', b2.stats.rewrote, 1);
  ok('[2] page_info 结构原样保留', j2.data.viewer.notification_stories.page_info.has_next_page === false);

  /* [3] 强命中 vs 弱命中：正文里的「垃圾信息」不算 */
  const cases = [
    ['垃圾信息', 0], ['Spam', 0], ['spam', 0], ['SPAM', 0], ['Spammy', 1],
    ['张三赞了你的帖子|垃圾信息', 1],
    ['张三赞了你的帖子|帖子已移除', 0],
    ['We removed your post', 0],
    ['Your post was removed', 0],
    ['李四评论了你的照片', 1]
  ];
  for (const [spec, wantLeft] of cases) {
    const [title, body] = spec.split('|');
    const b3 = bootNet();
    const r3 = await b3.feed({
      data: { notification_stories: { count: 1, edges: [{ node: { title: { text: title }, body: { text: body || '' } } }] } }
    });
    const left = JSON.parse(r3.text).data.notification_stories.edges.length;
    eq('[3] 「' + spec + '」' + (wantLeft === 0 ? '删掉' : '保留'), left, wantLeft);
  }

  /* [4] 通知子树外的同名词不误杀 */
  const b4 = bootNet();
  const r4 = await b4.feed({
    data: { viewer: { feed_stories: { edges: [{ node: { message: { text: '今天收到一堆垃圾信息，烦死了' } } }] } },
      notification_stories: { count: 1, edges: [{ node: { title: { text: '垃圾信息' } } }] } }
  });
  const j4 = JSON.parse(r4.text);
  eq('[4] 普通帖子一条不少', j4.data.viewer.feed_stories.edges.length, 1);
  eq('[4] 通知里的那条被摘掉', j4.data.notification_stories.edges.length, 0);

  /* [5] content-length 预判：超限一个字节都不读 */
  const b5 = bootNet();
  const big = JSON.stringify({ data: { notification_stories: { count: 1, edges: [{ node: { title: { text: '垃圾信息' } } }] } }, pad: 'x'.repeat(4 * 1024 * 1024) });
  const r5 = await b5.feed(big, { headers: { 'content-type': 'application/json', 'content-length': String(big.length) } });
  eq('[5] 超限的响应原样返回', r5.text.length, big.length);
  eq('[5] 统计到 1 次「太长跳过」', b5.stats.skipped, 1);

  /* [6] 重建后的 Response 保住 url / type / redirected */
  const b6 = bootNet();
  const r6 = await b6.feed(notifPayload(['垃圾信息']), { url: '/api/graphql/?doc_id=7' });
  eq('[6] 重建后 url 保住了', r6.res.url, '/api/graphql/?doc_id=7');
  eq('[6] 重建后 type 保住了', r6.res.type, 'default');
  eq('[6] 重建后 redirected 保住了', r6.res.redirected, false);
  eq('[6] content-encoding 已摘掉', r6.res.headers.get('content-encoding'), null);
  eq('[6] content-type 保留', (r6.res.headers.get('content-type') || '').indexOf('json') >= 0, true);

  /* [7] 廉价预筛：文本里连 notif / violation / removal 都没有就不解析。
   * 这一条只能靠数 JSON.parse 来证 —— 预筛与不预筛在「删不删」上结果一样，
   * 因为 CTX_RE 本来就要求 key 名带 notif/violation/removal。 */
  const b7 = bootNet();
  const r7 = await b7.feed({ data: { something: { edges: [{ node: { title: { text: '垃圾信息' } } }] } } });
  eq('[7] 没有通知关键词的响应不动它', JSON.parse(r7.text).data.something.edges.length, 1);
  eq('[7] 预筛掉了 —— 连 JSON.parse 都没调', b7.parses(), 0);
  eq('[7] 预筛掉的不算改写', b7.stats.rewrote, 0);

  /* 反过来：带 notif 的确实解析了 */
  const b7b = bootNet();
  await b7b.feed(notifPayload(['垃圾信息']));
  eq('[7] 带通知关键词的才解析', b7b.parses(), 1);

  /* [8] 统计表的 URL 明细有上限 */
  const b8 = bootNet();
  for (let i = 0; i < 260; i++) {
    await b8.feed(notifPayload(['垃圾信息']), { url: '/api/graphql-doc' + i });
  }
  const keys = Object.keys(b8.stats.urls).length;
  ok('[8] URL 明细最多 100 个', keys <= 100, keys);
  eq('[8] 但总改写次数照样在涨', b8.stats.rewrote, 260);

  /* [9] 非 graphql / 非 json 的请求原样放过 */
  const b9 = bootNet();
  const r9 = await b9.feed(notifPayload(['垃圾信息']), { url: '/ajax/upload', headers: { 'content-type': 'text/plain' } });
  eq('[9] 非 json 不改写', b9.stats.rewrote, 0);
  eq('[9] 内容原样', JSON.parse(r9.text).data.viewer.notification_stories.edges.length, 1);
}

/* ══════════════════════ DOM 层 ══════════════════════ */

const DOM_SRC = fs.readFileSync(path.join(ROOT, '08', 'notif-dom.js'), 'utf8');

const A = DOM_SRC.indexOf('var HIDE_ATTR');
const Aend = DOM_SRC.indexOf('function sweep');
const B = DOM_SRC.indexOf('var DIALOG_RE');
const Bend = DOM_SRC.indexOf('function schedule()');
ok('[10] 能从 08/notif-dom.js 切出两段', A >= 0 && Aend > A && B >= 0 && Bend > B, { A, Aend, B, Bend });

const CHUNK = DOM_SRC.slice(A, Aend) + '\n' + DOM_SRC.slice(B, Bend);

function mkEl(text, parent) {
  const el = { nodeType: 1, textContent: text, parentElement: parent || null };
  el.contains = function (n) {
    for (let p = n; p; p = p.parentElement) if (p === el) return true;
    return false;
  };
  return el;
}

const BODY = mkEl('');
let openDialogs = [];
const htmlAttrs = {};

const miniDoc = {
  body: BODY,
  documentElement: {
    nodeType: 1,
    getAttribute: (k) => (k in htmlAttrs ? htmlAttrs[k] : null),
    setAttribute: (k, v) => { htmlAttrs[k] = String(v); }
  },
  querySelectorAll: (sel) => (sel === '[role="dialog"]' ? openDialogs : [])
};
const miniWin = { innerWidth: 1200, innerHeight: 800 };

const sweptLog = [];

/* 沙箱里要能拿到 document / window —— 这几段函数体里直接用了它们 */
const D2 = new Function(
  '__swept', 'document', 'window', 'flagState',
  'var flag = (n, dflt) => flagState.on;\n' +
  'var sweptLog = __swept;\nvar sweep = (n) => sweptLog.push(n);\n' +
  CHUNK +
  '\nreturn { badText, countDates, findCard, hideDialog, findOverlay, unlockScroll, push, flush, queuePeek: () => queue.slice(), stats };'
)(sweptLog, miniDoc, miniWin, { on: true });

function mkDialog(o) {
  o = o || {};
  const attrs = {};
  const el = {
    nodeType: 1,
    textContent: o.textContent || '',
    parentElement: o.parent || null,
    _w: o.w === undefined ? 400 : o.w,
    _h: o.h === undefined ? 300 : o.h,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getBoundingClientRect: function () { return { width: this._w, height: this._h }; }
  };
  /* contains 供 push() 用 */
  el.contains = function (n) {
    for (let p = n; p; p = p.parentElement) if (p === el) return true;
    return false;
  };
  return el;
}

const hiddenOf = (el) => el.getAttribute('data-fbw-notif-hidden') === '1';

{
  /* [11] 关键词表 */
  for (const [t, want] of [
    ['垃圾信息', true], ['Spam', true], ['spam', true], ['SPAM', true], ['Spammy', false],
    ['已移除你的帖子', true], ['Your post was removed', true], ['WE REMOVED', true],
    ['李四评论了你的照片', false]
  ]) {
    eq('[11] 关键词「' + t + '」' + (want ? '认' : '不认'), D2.badText(t), want);
  }

  /* [12] 日期计数 */
  eq('[12] 中文日期', D2.countDates('2026年11月1日'), 1);
  eq('[12] 两个日期', D2.countDates('2026年11月1日 2026-11-02'), 2);
  eq('[12] 英文日期', D2.countDates('Nov 1, 2026'), 1);
  eq('[12] 没有日期', D2.countDates('什么都没有'), 0);

  /* [13] findCard：五张卡片各回各的边界，不吞列表、不吞 body */
  const list = mkEl('', BODY);
  const cards = [];
  const spans = [];
  for (let i = 0; i < 5; i++) {
    const card = mkEl('', list);
    const inner = mkEl('', card);
    const span = mkEl('垃圾信息', inner);
    inner.textContent = '垃圾信息帖子已移除2026年11月1日';
    card.textContent = '垃圾信息帖子已移除2026年11月1日';
    cards.push(card);
    spans.push(span);
  }
  list.textContent = cards.map((c) => c.textContent).join('');
  BODY.textContent = list.textContent;

  for (let i = 0; i < 5; i++) {
    eq('[13] 第 ' + (i + 1) + ' 张卡片边界正确', D2.findCard(spans[i]) === cards[i], true);
  }
  ok('[13] 不会吞掉整个列表容器', D2.findCard(spans[0]) !== list);
  ok('[13] 不会吞掉 body', D2.findCard(spans[0]) !== BODY);

  /* [14] 没有日期就不乱认 */
  const l2 = mkEl('', BODY);
  const c2 = mkEl('', l2);
  const s2 = mkEl('垃圾信息', c2);
  c2.textContent = '垃圾信息';
  l2.textContent = '垃圾信息';
  eq('[14] 没有日期时返回 null', D2.findCard(s2), null);

  /* [15] hideDialog：命中就藏、幂等、不匹配不碰 */
  const full = mkDialog({ textContent: '发生了什么垃圾信息帖子已移除2026年11月1日' });
  openDialogs = [full];
  eq('[15] 标题匹配就藏', D2.hideDialog(), true);
  ok('[15] 弹窗被打上标记', hiddenOf(full));
  const before15 = D2.stats.dialogHidden;
  D2.hideDialog();
  D2.hideDialog();
  eq('[15] 已经藏过的再扫不重复计数', D2.stats.dialogHidden, before15);

  const other = mkDialog({ textContent: '分享到动态' });
  openDialogs = [other];
  eq('[15] 别的 dialog 不碰', D2.hideDialog(), false);
  ok('[15] 别的 dialog 保持原样', !hiddenOf(other));

  /* [16] 遮罩：有全屏祖先就藏祖先，没有就藏自己，绝不返回 body */
  const ov = mkDialog({ textContent: '发生了什么', w: 1200, h: 800, parent: BODY });
  const inner2 = mkDialog({ textContent: '发生了什么', w: 500, h: 600, parent: ov });
  openDialogs = [inner2];
  eq('[16] 嵌套在遮罩里的也能命中', D2.hideDialog(), true);
  ok('[16] 藏的是全屏遮罩那层', hiddenOf(ov));

  const lonely = mkDialog({ textContent: '发生了什么', w: 500, h: 600, parent: BODY });
  openDialogs = [lonely];
  ok('[16] 没有全屏祖先时 findOverlay 返回它自己', D2.findOverlay(lonely) === lonely);
  eq('[16] 没有遮罩也能藏', D2.hideDialog(), true);
  ok('[16] findOverlay 永远不返回 body', D2.findOverlay(lonely) !== BODY);

  /* [17] 藏了弹窗就要解滚动锁 */
  htmlAttrs['data-fbw-notif-scroll'] = undefined;
  D2.unlockScroll();
  eq('[17] unlockScroll 给 html 挂了标记', htmlAttrs['data-fbw-notif-scroll'], '1');

  /* [18] 新增节点队列：祖孙去重、兄弟各收、同节点不重复 */
  const qRoot = mkEl('', BODY);
  const qMid = mkEl('', qRoot);
  const qLeaf = mkEl('', qMid);
  D2.push(qRoot);
  D2.push(qMid);
  D2.push(qLeaf);
  eq('[18] 祖孙三个只留最外层', D2.queuePeek().length, 1);
  D2.push(qRoot);
  eq('[18] 同一个节点推两次不进两条', D2.queuePeek().length, 1);
  const qSib = mkEl('', BODY);
  D2.push(qSib);
  eq('[18] 兄弟节点各收一条', D2.queuePeek().length, 2);

  /* [19] flush：扫完清空；空队列兜底全扫 */
  sweptLog.length = 0;
  D2.flush();
  eq('[19] flush 之后队列清空', D2.queuePeek().length, 0);
  eq('[19] flush 只扫队列里那两个子树', sweptLog.length, 2);
  sweptLog.length = 0;
  D2.flush();
  eq('[19] 队列空时兜底扫一次 body', sweptLog.length, 1);
  ok('[19] 兜底扫的正是 body', sweptLog[0] === BODY);

  /* [20] 守卫：源码里那几处关键判断还在（防止有人手滑删掉） */
  has('[20] sweep 有 isConnected 早退', DOM_SRC, 'root.isConnected === false');
  has('[20] push 用 contains 去重', DOM_SRC, 'queue[i].contains(node)');
  has('[20] flush 空队列兜底', DOM_SRC, 'if (!nodes.length) sweep(document.body');
  has('[20] 用了带前缀的标记名', DOM_SRC, "var HIDE_ATTR = 'data-fbw-notif-hidden'");
  has('[20] 网络层用带前缀的开关名', NET_SRC, "'fbw.notif.'");
  has('[20] 网络层用带前缀的统计名', NET_SRC, 'window.__fbwNotifNet');
  has('[20] 网络层有预筛', NET_SRC, 'mightContain(body)');
  has('[20] 网络层先看 content-length', NET_SRC, "res.headers.get('content-length')");

  /* [21] 两个文件里的每一个函数都还在。
   *
   * 网络层是个 IIFE，测试是整体 eval 的，evaluating 成功就已经覆盖到全部函数了；
   * 但「函数被 eval 过」和「这个函数还在」是两件事 —— 有人把它删掉，
   * 上面那些行为断言大多数会红，可总有一两个（比如 noteUrl）删了也看不出来。
   * 这里逐个点名，等于给每个函数钉一根桩。 */
  const NET_FNS = ['flag', 'log', 'mightContain', 'flatText', 'matches', 'isViolation', 'fixCounts', 'walk', 'scrub', 'rebuild', 'noteUrl'];
  for (const fn of NET_FNS) {
    has('[21] 网络层还有 ' + fn + '()', NET_SRC, 'function ' + fn + '(');
  }
  const DOM_FNS = ['badText', 'countDates', 'findCard', 'sweep', 'findOverlay', 'unlockScroll', 'hideDialog', 'push', 'flush', 'schedule', 'onMutation', 'boot'];
  for (const fn of DOM_FNS) {
    has('[21] DOM 层还有 ' + fn + '()', DOM_SRC, 'function ' + fn + '(');
  }
}

console.log('违规通知清理：' + pass + ' 过 / ' + fails.length + ' 失败');
if (fails.length) process.exitCode = 1;
