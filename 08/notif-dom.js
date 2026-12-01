/* 08 · 违规通知清理（被动技能）— DOM 层
 *
 * 网络层没拦到的时候（走的不是 graphql、响应命中缓存、或者 FB 换了接口）这里是兜底。
 * 做法：扫页面文本，命中关键词就往上找「一张卡片」的边界，
 *       打 data-fbw-notif-hidden="1"，由 notif.css 隐藏。
 *       打标记而不是 remove()，因为直接删节点会让 React 的 virtual DOM 和真实 DOM 对不上，
 *       容易在别的地方报错（实测会连锁触发一批 "Cannot read properties of null"）。
 *
 * 为什么不用 class 选择器：FB 的 class 是构建时随机生成的（x1i10hfl 这种），
 * 每一次发版都变，拿它写选择器必挂。
 *
 * 开关：localStorage['fbw.notif.dom'] = '0'      关掉 DOM 层
 *       localStorage['fbw.notif.dialog'] = '0'   放行「发生了什么」弹窗
 * 统计：window.__fbwNotifDom
 */
(function () {
  'use strict';

  var HIDE_ATTR = 'data-fbw-notif-hidden';

  /* 开关缓存。MutationObserver 每动一下 DOM 都会回调，
   * 每次都去 localStorage 读一遍会把主线程拖死。开关改完要刷新页面，
   * 所以缓存到页面生命周期结束是安全的。 */
  var flagCache = Object.create(null);
  function flag(name, dflt) {
    if (name in flagCache) return flagCache[name];
    var v;
    try {
      var s = localStorage.getItem('fbw.notif.' + name);
      v = s === null ? dflt : s === '1';
    } catch (e) { v = dflt; }
    flagCache[name] = v;
    return v;
  }

  if (!flag('dom', true)) return;

  /* 和 notif-net.js 的 HIT 保持一致。
   *
   * 「垃圾信息 / spam」单独列出来，是因为它们只在**很短的文本节点**里才算数
   * （下面的 TreeWalker 只收 3–30 字），通知标题正好是这个长度；
   * 普通帖子的正文动辄上百字，进不了这个门槛，所以不会被误杀。 */
  var DOM_KEYS = [
    /垃圾信息/,
    /我们移除了/,
    /内容已移除/,
    /帖子已移除/,
    /已移除你的/,
    /违反了社群守则/,
    /违反了社区守则/,
    /\bspam\b/i,
    /\bWe removed\b/i,
    /\bwas removed\b/i
  ];

  /* 日期用来划卡片边界。中英两种界面都要兜住：
   *   2026年11月1日 / 2026-11-01 / 2026/11/1
   *   Nov 1, 2026 / November 1 2026 / 1 November 2026 */
  var DATE_RE = /(?:\d{4}\s*[年\-\/]\s*\d{1,2}\s*[月\-\/]\s*\d{1,2})|(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4})|(?:\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4})/gi;

  var stats = { hidden: 0, dialogHidden: 0, swept: 0 };
  window.__fbwNotifDom = stats;

  function badText(t) {
    for (var i = 0; i < DOM_KEYS.length; i++) {
      if (DOM_KEYS[i].test(t)) return true;
    }
    return false;
  }

  function countDates(s) {
    var m = s.match(DATE_RE);
    return m ? m.length : 0;
  }

  /* 卡片边界怎么定：一张卡片里只有一条记录的日期。
   * 往上走，记住最后一个「只含 1 个日期」的祖先；一旦遇到含 2 个日期的层，
   * 说明已经跨到列表容器了，退回上一层。 */
  function findCard(host) {
    var cur = host;
    var cand = null;
    for (var i = 0; i < 16 && cur && cur !== document.body; i++) {
      var txt = (cur.textContent || '').trim();
      if (txt.length > 420) break;
      if (txt.length === 0) { cur = cur.parentElement; continue; }
      var d = countDates(txt);
      if (d === 0) { cur = cur.parentElement; continue; }
      if (d === 1) { cand = cur; cur = cur.parentElement; continue; }
      break;
    }
    return cand;
  }

  /* 只扫传给它的这棵子树。
   *
   * 上一版无论谁调都从 document.body 扫，于是每次 mutation（FB 一秒能来几十次）
   * 都要把整页几万个文本节点走一遍 —— 这是整条流水线上唯一真正吃 CPU 的地方。
   * 现在由 flush() 把「新增的节点」攒起来，一次 rAF 只扫那些。
   * setInterval 那条兜底仍然全量扫，但已经降到 5 秒一次。 */
  function sweep(root) {
    if (!root) return;
    if (root.nodeType !== 1 && root.nodeType !== 9) return;
    if (root.nodeType === 1 && root.isConnected === false) return;
    stats.swept++;

    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var t = n.nodeValue;
        if (!t || t.length < 3 || t.length > 30) return NodeFilter.FILTER_REJECT;
        return badText(t) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    var hits = [];
    var n;
    while ((n = walker.nextNode())) hits.push(n);
    if (!hits.length) return;

    for (var i = 0; i < hits.length; i++) {
      var host = hits[i].parentElement;
      if (!host) continue;
      if (host.closest('[' + HIDE_ATTR + '="1"]')) continue;

      var card = findCard(host);
      if (!card) continue;
      if (card.getAttribute(HIDE_ATTR) === '1') continue;
      if ((card.textContent || '').length > 420) continue;

      card.setAttribute(HIDE_ATTR, '1');
      stats.hidden++;
    }
  }

  /* ---------- 「发生了什么」弹窗：根本不让它出现 ----------
   *
   * 上一版是「点关闭按钮」。实测这条路走不通：
   * 点掉 → React 状态变化 → 某个 effect 又把它打开 → 再点 → 再开。
   * 关三次之后计数用尽就彻底不关了，于是它一直在那儿，越弹越勤。
   * 点关闭这个动作本身，就是重弹的触发器。
   *
   * 所以策略改成：不关，藏。
   * 只要标题对得上，整个 dialog 连外层遮罩一起 display:none，
   * React 那边以为它还开着，就不会有「重新打开」这个事件。
   * 打标记是幂等的，弹多少次就藏多少次，不存在次数上限。
   *
   * 代价：这个弹窗永远打不开了（除非关掉开关刷新）。用户要的就是这个。 */
  var DIALOG_RE = /发生了什么|What happened/i;

  /* 往上找那个「盖住整个视口」的祖先 = 遮罩层。
   * 只藏 dialog 本身的话，后面那层灰底会留在屏幕上、body 还锁着滚动，比不藏还难受。
   * 上限 12 层：FB 的 dialog 套得挺深，8 层有时候够不着。
   * 绝不允许返回 body —— 藏了 body 整页就白了。 */
  function findOverlay(d) {
    var el = d;
    for (var i = 0; i < 12 && el && el !== document.body; i++) {
      try {
        var r = el.getBoundingClientRect();
        if (r.width >= window.innerWidth * 0.8 && r.height >= window.innerHeight * 0.8) return el;
      } catch (e) {}
      el = el.parentElement;
    }
    return d;
  }

  /* dialog 被 display:none 之后，FB 加在 body/html 上的滚动锁不会自己撤，页面就滚不动了。
   * 不改 inline style —— FB 随时会把 inline style 重写一遍，两边打架。
   * 改成给 <html> 挂属性，让 notif.css 里那条 !important 规则去顶。 */
  function unlockScroll() {
    var h = document.documentElement;
    if (h) h.setAttribute('data-fbw-notif-scroll', '1');
  }

  /* 同步跑，不走 rAF：MutationObserver 的回调在下一帧绘制之前执行，
   * 这样弹窗还没画出来就已经被标上了，用户看不到闪一下。 */
  function hideDialog() {
    if (!flag('dialog', true)) return false;

    var dialogs = document.querySelectorAll('[role="dialog"]');
    var hit = false;

    for (var i = 0; i < dialogs.length; i++) {
      var d = dialogs[i];
      if (d.getAttribute(HIDE_ATTR) === '1') continue;

      /* 拿前 200 字判断标题。textContent 会把已隐藏的卡片文字算进去，
       * 但这里只匹配标题、不判空，所以无所谓。 */
      if (!DIALOG_RE.test((d.textContent || '').slice(0, 200))) continue;

      var ov = findOverlay(d) || d;
      ov.setAttribute(HIDE_ATTR, '1');
      stats.dialogHidden++;
      hit = true;
    }

    if (hit) unlockScroll();
    return hit;
  }

  /* 攒着这一批新增的节点，一帧只扫一次。
   *
   * 为什么要攒：一次 mutation 回调里可能带几十条 record，每条 addedNodes 里又有好几个节点。
   * 逐个扫就是几十次 TreeWalker，而且它们往往嵌套（父节点刚插入、子节点跟着插），
   * 扫父节点就覆盖了子节点。所以这里再做一步「只留最外层」。 */
  var queue = [];
  var queued = false;

  function push(node) {
    if (!node || node.nodeType !== 1) return;
    for (var i = 0; i < queue.length; i++) {
      if (queue[i] === node || queue[i].contains(node)) return;
    }
    queue.push(node);
  }

  function flush() {
    queued = false;
    var nodes = queue;
    queue = [];
    hideDialog();
    for (var i = 0; i < nodes.length; i++) sweep(nodes[i]);
    if (!nodes.length) sweep(document.body || document.documentElement);
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(flush);
  }

  /* 弹窗要抢在绘制之前按掉，所以单独走一条同步通道。
   * 卡片扫描无所谓晚一帧，走 rAF。 */
  function onMutation(records) {
    hideDialog();
    for (var i = 0; i < records.length; i++) {
      var added = records[i].addedNodes;
      for (var j = 0; j < added.length; j++) push(added[j]);
    }
    if (!queue.length) {
      /* 只是删节点或改属性：没有新子树要扫，
       * 但文字被改的情况要兜一下（有些卡片是先改文字再显示）。 */
      for (var k = 0; k < records.length; k++) {
        if (records[k].type === 'characterData') { sweep(records[k].target.parentElement || document.body); return; }
      }
      return;
    }
    schedule();
  }

  function boot() {
    /* document_start 时 <body> 还不一定在，但 <html> 一定在。
     * 先在 html 上挂 observer（subtree 能覆盖 body 里插入的东西），等 body 出来再补一次全扫。
     *
     * 不能等 body —— 之前那版是 `if (!document.body) setTimeout(boot, 60)`，
     * 60ms 足够 FB 把弹窗画出来，用户会看到它闪一下再消失。 */
    var root = document.documentElement;
    if (!root) { setTimeout(boot, 0); return; }

    hideDialog();

    new MutationObserver(onMutation).observe(root, {
      childList: true,
      subtree: true,
      characterData: true
    });

    if (document.body) sweep(document.body);

    /* rAF 在后台标签页会停，加个慢速兜底，防止切回来时还挂着旧卡片。
     * 5 秒一次全量 —— 上一版是 2.5 秒，跑在通知页上能明显感觉到周期性掉帧。 */
    setInterval(function () {
      if (document.visibilityState !== 'visible') return;
      hideDialog();
      if (document.body) sweep(document.body);
    }, 5000);
  }

  boot();
})();
