// 06 · 批量绑卡（账单与支付页）
//
// 只在这一页跑：adsmanager.facebook.com/adsmanager/billing_hub/*
// 干的事：认账户行 → 点「添加支付方式」→ 走三步弹窗 → 填卡 → 保存。
// 卡信息只在内存里过一遍，不写 storage、不进日志、用完即弃。
(() => {
  if (window.__fbBilling06) return;
  window.__fbBilling06 = true;

  /* 账单页有好几种地址：business.facebook.com/latest/billing_hub/accounts、
     adsmanager.facebook.com/adsmanager/billing_hub/accounts、www.facebook.com/billing_hub/…
     只有真账单页才能绑卡；账户列表页（manage/accounts）只用来读账户。 */
  const ON_HUB = /billing_hub/i.test(location.pathname);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  function mask(no) {
    const s = String(no || '').replace(/\D/g, '');
    if (s.length < 8) return '****';
    return s.slice(0, 6) + ' **** **** ' + s.slice(-4);
  }

  /* ---------- 找元素 ---------- */
  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  }

  /* 按可见文字找按钮/链接；限定在 root 里，避免点到大纲上别的同名按钮 */
  function findByText(root, re, tags) {
    const scope = root || document;
    const list = scope.querySelectorAll(tags || 'button,[role="button"],a,div[role="radio"],label,span');
    const out = [];
    for (const el of list) {
      if (!visible(el)) continue;
      const t = norm(el.textContent);
      if (!t || t.length > 30) continue;
      if (re.test(t)) out.push(el);
    }
    return out;
  }

  /* 后台标签页的 setTimeout 会被 Chrome 节流到 1 秒一次（隐藏超过 5 分钟更狠），
     同样的毫秒预算在后台只够轮询原来的五分之一，页面慢一点就等不到元素。
     老大把界面切到后台绑卡失败率更高，根子就在这里。
     预算按可见性放大，前台保持原样；轮询间隔不动，省得测试里的 180ms 也跟着变。 */
  async function waitFor(fn, ms) {
    const behind = typeof document !== 'undefined' && document.hidden;
    const until = Date.now() + (ms || 8000) * (behind ? 4 : 1);
    while (Date.now() < until) {
      let v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      await sleep(180);
    }
    return null;
  }

  function clickable(el) {
    if (!el) return false;
    const target = el.closest('button,[role="button"],a,label,div[role="radio"],[role="combobox"]') || el;
    try { target.scrollIntoView({ block: 'center' }); } catch (e) { /* 忽略 */ }
    const r = target.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 1, isPrimary: true, pointerType: 'mouse', pointerId: 1 };
    /* 真正接事件的可能不是我们找到的那层（FB 常在最上面盖一层 div），点坐标上最顶的那一个 */
    let top = target;
    try {
      const hit = document.elementFromPoint(x, y);
      if (hit && (hit === target || target.contains(hit))) top = hit;
    } catch (e) { /* 忽略 */ }
    try { target.focus(); } catch (e) { /* 有些控件不可聚焦 */ }
    /* 指针事件给最上面那一个（hover 与视觉反馈落在实际命中的元素上），
       click 只给 target 一次。
       以前的写法是 [top, target] 两个都点一遍：真站的按钮里全是 span，
       elementFromPoint 一定命中 span，于是「点一次」实际冒出两次 click，
       保存按钮被点两次就可能提交两张卡（codex 的 B3 探针：click 事件 2 次）。
       click 冒泡会把 top 的点击也送到 target，所以点一次就够。 */
    ['pointerover', 'pointerenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((type) => {
      const ev = type.startsWith('pointer')
        ? new PointerEvent(type, base)
        : new MouseEvent(type, base);
      (top || target).dispatchEvent(ev);
    });
    /* SVG / icon 节点没有 click()，只能派发事件 */
    if (typeof target.click === 'function') target.click();
    else target.dispatchEvent(new MouseEvent('click', base));
    return true;
  }

  /* React 受控输入：必须用原生 setter 再派发 input，否则值不进 state */
  function setInput(el, value) {
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    el.focus();
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    return true;
  }

  /* 真站的卡表单没有 placeholder：字段名写成旁边的浮动 label，
     input 上只留 name（firstName / cardNumber / expiration / securityCode）。
     所以这里同时认 placeholder、aria-label、name、id，最后才看紧挨着的容器文字。 */
  function inputMatches(el, re) {
    const bits = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('autocomplete')];
    for (const b of bits) if (b && re.test(norm(b))) return true;
    const box = el.parentElement;
    if (box && box.querySelectorAll('input,textarea').length <= 2) {
      const near = norm(box.textContent);
      if (near && near.length <= 20 && re.test(near)) return true;
    }
    return false;
  }

  function findInputByPlaceholder(re) {
    const list = document.querySelectorAll('input,textarea');
    for (const el of list) {
      if (!visible(el)) continue;
      if (inputMatches(el, re)) return el;
    }
    return null;
  }

  /* ---------- 账户行 ---------- */

  /* 「付款方式」这一列绑没绑卡。真站这一列只有三种长相：
       · 无支付方式 / No payment method            → 没卡
       · Visa •••• 1234 / PayPal / 余额支付         → 有卡
       · 空白 / 「-」/ 只有一个「添加支付方式」按钮   → 认不出
     不能拿整行文本搜关键词：行里还挂着「添加支付方式」按钮，别的列也可能出现同名字样，
     整行一搜就把已经绑过卡的户当成没绑（于是给它再绑一张），或者反过来漏掉真没卡的户。 */
  const PAY_HEAD_RE = /付款方式|支付方式|payment\s*method/i;
  /* 「无支付方式」这一格允许的写法。两条硬规矩：
     ① 否定前缀不能是可选的 —— 详情页的区块标题就叫「支付方式」，
        前缀一可选，标题本身就成了「没卡」的证据。
     ② 不用子串匹配 —— 「添加支付方式」按钮里也含「支付方式」，
        子串一匹就把按钮那格当成没卡，于是给已绑卡的户再绑一张。 */
  const UNBOUND_CELL_RE = /^(?:无|暂无|没有|未添加|尚未添加|未绑定|未设置)\s*(?:支付|付款)方式$|^No payment methods?$|^No payment method added$|^Not added$|^None$/i;
  /* 「添加支付方式」按钮是弱证据：真站上它确实只出现在没卡的户，
     但也可能和「无支付方式」同格，所以只当旁证用，不当判据。 */
  const ADD_BTN_RE = /^(?:添加|新增|绑定)\s*(?:支付|付款)方式$|^Add (?:a )?payment method$/i;
  const BOUND_CELL_RE = /[·•*]{2,}\s*\d{4}|\b(?:Visa|MasterCard|Mastercard|AMEX|American\s*Express|Discover|JCB|Diners|UnionPay|银联)\b|PayPal|余额支付|账户余额|Account balance/i;
  /* 真站的卡组织是图片，文字里可能只有尾号甚至什么都没有 —— 图片的 alt / aria-label 也算证据 */
  /* 样式隐藏（display:none / visibility:hidden / opacity:0）才是「不该读」的硬信号。
     尺寸塌陷（0x0）不能当隐藏：真站大量用 display:contents / inline 空盒当包装层，
     它自己没有盒子，子节点却正常渲染 —— 2026-11 实测有卡户的卡条目就挂在这种
     SPAN 0x0 后面，按尺寸剪枝会把整块读出 0 个字，于是有卡被判成认不出。
     页面缩小、打开侧边栏挤压视窗时，这种塌陷的包装层只会更多，所以尺寸不参与「读不读」。 */
  function styledHidden(el) {
    if (!el || !getComputedStyle) return false;
    const st = getComputedStyle(el);
    return st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) <= 0.05;
  }

  /* 自身有盒子，或者自己没盒子但子树里有东西正常渲染 —— 这种包装层要穿过去读。 */
  function readableBox(el) {
    if (!el || styledHidden(el)) return false;
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && r.width >= 2 && r.height >= 2) return true;
    if (!el.querySelectorAll) return false;
    const all = el.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const c = all[i];
      if (styledHidden(c)) continue;
      const cr = c.getBoundingClientRect ? c.getBoundingClientRect() : null;
      if (cr && cr.width >= 2 && cr.height >= 2) return true;
    }
    return false;
  }

  function cellText(cell) {
    /* textContent 会带上 display:none 的旧卡；只收样式可见子树的文本节点，
       否则 React 切户时藏起来的卡尾号会把新户说成有卡。
       注意：尺寸为 0 的包装层要穿过去，不能连它的子节点一起剪掉。 */
    const read = function (el) {
      if (!el) return '';
      if (styledHidden(el)) return '';
      if (el.childNodes) return Array.from(el.childNodes).map(function (n) {
        return n.nodeType === 3 ? n.textContent : (n.nodeType === 1 ? read(n) : '');
      }).join(' ');
      return el.children && el.children.length ? Array.from(el.children).map(read).join(' ') : el.textContent;
    };
    let t = norm(read(cell));
    const imgs = [cell].concat(Array.from(cell.querySelectorAll ? cell.querySelectorAll('img,[aria-label]') : []));
    for (const el of imgs) {
      if (!readableBox(el)) continue; // 隐藏图标的 alt 也不是当前付款方式。
      const extra = norm(el.getAttribute('alt') || '') + ' ' + norm(el.getAttribute('aria-label') || '');
      if (extra.trim()) t += ' ' + extra;
    }
    return norm(t);
  }

  /* 表头里有「付款方式」就用它的列号，最准；没有表头再退回按单元格文字认 */
  function payColumnIndex(rowEl) {
    /* 多个表格的表头不能共用列号；虚拟网格没有容器标记时宁可退回逐格识别。 */
    const scope = rowEl ? rowEl.closest('table,[role="table"],[role="grid"],[role="treegrid"]') : document;
    if (!scope) return -1;
    const heads = Array.from(scope.querySelectorAll('thead th, [role="columnheader"]')).filter(visible);
    for (let i = 0; i < heads.length; i++) {
      if (PAY_HEAD_RE.test(norm(heads[i].textContent))) return i;
    }
    return -1;
  }

  function rowCells(rowEl) {
    /* 嵌套 gridcell 不能挤占列号，隐藏响应式副本也不能算一列。 */
    return Array.from(rowEl.querySelectorAll('td, [role="cell"], [role="gridcell"]')).filter(function (c) {
      return visible(c) && !c.parentElement.closest('td,[role="cell"],[role="gridcell"]');
    });
  }

  /* 三态：unbound 明确没卡 / bound 明确有卡 / unknown 认不出。
     认不出就老实说认不出 —— 猜成「没卡」会给已绑卡的户再绑一张，猜成「有卡」会漏户。 */
  /* 「对照已用卡」用：把这一页所有行里出现过的卡尾号数一遍。
     只认「•••• 1234」这种带掩码的四位 —— 裸四位数字到处都是（金额、日期、编号尾巴），
     不能当证据。同一尾号出现多次就记次数，前端据此提示「这几张分不清，不敢替你删」。 */
  function pageCardTails() {
    const tails = new Map();
    const re = /[·•*]{2,}\s*(\d{4})(?!\d)/g;
    const scan = (txt) => {
      const s = String(txt || '');
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s))) {
        tails.set(m[1], (tails.get(m[1]) || 0) + 1);
      }
    };
    let rows = 0;
    Array.from(document.querySelectorAll('tr[role="row"], [role="row"]')).filter(visible).forEach((tr) => {
      if (!rowCells(tr).length) return; /* 表头那行没有单元格 */
      rows++;
      scan(tr.innerText || tr.textContent);
    });
    /* 详情页没有表格行：退回去扫整页可见文字 */
    if (!rows) scan(document.body ? document.body.innerText : '');
    return {
      rows: rows,
      tails: Array.from(tails.entries()).map(([tail, count]) => ({ tail: tail, count: count })),
      /* 顺带把每行的户名 / 编号 / 已绑卡尾号带回去，「已用卡」那一栏直接用，
         省一次往返。accountRows() 已经按 id 去重并判好 bound / unbound。 */
      accounts: accountRows(),
      url: location.href,
    };
  }

  function methodState(rowEl, rowText, payIdx) {
    const cells = rowCells(rowEl);
    const selected = payIdx >= 0 ? cells[payIdx] : null;
    /* 定位到付款方式格就只信这格；没表头时排除编号/所有者格。
       div 网格没 cell role 时逐个可见短节点读，不能整行子串匹配账户名。 */
    const scopes = selected ? [selected] : (cells.length ? cells.slice(1) : [rowEl]);
    let bound = false;
    let unbound = false;
    scopes.forEach(function (scope) {
      const nodes = [scope].concat(Array.from(scope.querySelectorAll('div,span,p,img,[aria-label]')));
      nodes.forEach(function (el) {
        if (!visible(el) || el.closest('button,[role="button"],a')) return; // 操作按钮只记录 hasButton，不能证明空状态。
        const t = cellText(el);
        if (!t || t.length > 40 || /\d{10,20}|所有者[：:]/.test(t)) return; // 编号和名字不是支付证据。
        if (UNBOUND_CELL_RE.test(t)) unbound = true;
        if (BOUND_CELL_RE.test(t) && !UNBOUND_CELL_RE.test(t)) bound = true;
      });
    });
    /* 有卡加添加按钮仍是有卡；有卡与明确空状态同现则是旧节点/加载冲突，不能任挑一个。 */
    if (bound && unbound) return 'unknown';
    if (bound) return 'bound';
    if (unbound) return 'unbound';
    /* 空白、横线、裸标题、只有添加按钮都没有证明卡片状态，留给详情页核实。 */
    return 'unknown';
  }

  function stoppedBillingRow(row) {
    if (!row) return false;
    /* 状态格里的字可能带零宽空格、或被包在 span/图标里，全等匹配会漏。
       这些词本身不可能出现在别的列，包含匹配够安全。 */
    return rowCells(row).some((cell) => /已停用|已禁用|已关闭|\bDisabled\b|\bDeactivated\b|\bClosed\b/i.test(String(cellText(cell) || '').replace(/[\u200b-\u200f\ufeff]/g, '')));
  }

  /* 账户编号只认「编号：xxx」这处标签。未命名的账单户，名字那一栏显示的也是同一个编号，
     所以整行里出现的数字完全可能不止一处 —— 按标签取才不会拿错。 */
  const BILL_ID_RE = /(?:编号|編號|账号|帳號|ads?\s*account\s*(?:id|number)|account\s*id)\s*[：:#]?\s*(\d{10,20})/i;

  function rowIdOf(tr) {
    const txt = tr.textContent || '';
    const tagged = txt.match(BILL_ID_RE);
    if (tagged) return tagged[1];
    const any = txt.match(/\b(\d{10,20})\b/);
    return any ? any[1] : '';
  }

  /* 账户列表是无限滚动：一次只画 20 行左右，往下滚才加载下一批。
     不滚就只能看到这一屏，于是「明明页面上有这一户，却报这一页没有」。 */
  function scroller() {
    let best = null, bestN = -1;
    try {
      Array.from(document.querySelectorAll('*')).forEach((el) => {
        const cs = getComputedStyle(el);
        if (!/(auto|scroll)/.test(cs.overflowY)) return;
        if (el.scrollHeight <= el.clientHeight + 40) return;
        const n = el.querySelectorAll('tbody tr,[role="row"]').length;
        if (n > bestN && n > 3) { bestN = n; best = el; }
      });
    } catch (e) {}
    return best;
  }

  /* 在整张表里找这一户：当前 DOM 没有就一路往下滚，滚到底才算「真的没有」 */
  async function locateRow(actId) {
    const want = String(actId || '');
    let row = rowById(want);
    if (row) return row;
    const sc = scroller();
    if (!sc) return null;
    const old = sc.scrollTop;
    try {
      sc.scrollTop = 0;
      await sleep(900);
      for (let k = 0; k < 12; k++) {
        row = rowById(want);
        if (row) return row;
        const before = sc.scrollTop;
        sc.scrollTop = Math.min(sc.scrollTop + Math.max(200, sc.clientHeight * 0.8), sc.scrollHeight);
        await sleep(1100);
        if (sc.scrollTop === before) break;
      }
      return rowById(want);
    } finally {
      if (!row) sc.scrollTop = old;
    }
  }

  /* 把整张表滚一遍，按编号收齐所有行。
     列表会回收滚出视野的行（虚拟滚动），所以只能边滚边收，不能滚到底读一次。 */
  async function collectRows() {
    const sc = scroller();
    if (!sc) return accountRows();
    const keep = new Map();
    const grab = () => accountRows().forEach((r) => { if (r.id && !keep.has(r.id)) keep.set(r.id, r); });
    const old = sc.scrollTop;
    try {
      sc.scrollTop = 0;
      await sleep(900);
      grab();
      for (let k = 0; k < 15; k++) {
        const before = sc.scrollTop;
        sc.scrollTop = Math.min(sc.scrollTop + Math.max(200, sc.clientHeight * 0.8), sc.scrollHeight);
        await sleep(1000);
        grab();
        if (sc.scrollTop === before) break;
      }
      grab();
    } finally {
      sc.scrollTop = old;
    }
    return Array.from(keep.values());
  }

  function accountRows() {
    /* 详情页没有账户表；只报告 URL 精确标识的当前户，不从正文猜账户 ID。 */
    if (typeof location !== 'undefined' && /\/accounts\/details(?:\/|$)/.test(location.pathname)) {
      const id = new URL(location.href).searchParams.get('asset_id') || '';
      if (!/^\d{10,20}$/.test(id)) return []; // 缺身份时连 unknown 也不能归给任意账户。
      const state = detailMethodState();
      return [{ id: id, name: '', tail: '', method: state, unbound: state === 'unbound', hasMethod: state === 'bound', hasButton: false }];
    }
    const rows = [];
    const trs = document.querySelectorAll('tbody tr, [role="row"]');
    trs.forEach(function (tr, i) {
      if (!visible(tr)) return;
      const txt = norm(tr.textContent);
      if (txt.length < 6) return;
      const rowId = rowIdOf(tr);
      /* 旁证只记可操作节点，说明文本里的同名短句不是行按钮。 */
      const btn = findByText(tr, ADD_BTN_RE, 'button,[role="button"],a')[0] || null;
      /* 真站一行长这样（2026-11 截图）：
           「示例代理商-01 编号: 1900000000000096 所有者: 示例持有人 使用中 无支付方式 $0.00」
         账户名在**行首、编号之前**；「所有者」是另一个字段（这个户归谁所有），
         不是户名。之前把「所有者」后面那段抠出来当户名，于是整页 20 个户全叫
         「示例持有人」，面板上分不清谁是谁。
         顺序必须是：先读行首，读不到才退到「所有者」——那是「未命名户」的兜底，不是首选。 */
      let name = '';
      let owner = '';
      const own = txt.match(/所有者[：:]\s*([\s\S]*)$/);
      if (own) {
        owner = norm(own[1].split(/使用中|已停用|已禁用|无支付方式|添加支付方式|查看详情|MasterCard|VISA|PayPal/)[0]).slice(0, 40);
      }
      const head = txt.match(/^([\s\S]*?)(?:编号|編號)[：:]/);
      if (head) {
        const t = norm(head[1]).trim();
        /* 行首有时候就是编号本身（未命名户，名字那一栏显示的也是编号），那不算名字 */
        if (t && !/^\d{10,20}$/.test(t)) name = t.slice(0, 40);
      }
      /* 兜底：整行连「编号：」都没有（骨架屏、或另一种排版），
         这时才拿「所有者」顶上——总比空着强，但别反过来当首选。 */
      if (!name) name = owner;
      const state = methodState(tr, txt, payColumnIndex(tr));
      /* 付款方式列里的卡尾号：「MasterCard ···· 0000」。给「已用卡」那一栏用，
         让老大随时能看到这一页已经绑了卡的户是按什么顺序排的。 */
      const tailMatch = txt.match(/[·•*]{2,}\s*(\d{4})(?!\d)/);
      rows.push({
        index: i,
        id: rowId || '',
        name: name,
        /* 所有者单独留着：它跟户名不是一回事，面板上要分开放，
           混进 name 就会出现「20 个户都叫同一个名字」。 */
        owner: owner,
        tail: tailMatch ? tailMatch[1] : '',
        text: txt.slice(0, 120),
        hasButton: !!btn,
        disabled: stoppedBillingRow(tr),
        method: state,
        unbound: state === 'unbound',
        /* 老字段：以前是「整行没出现『无支付方式』就算有卡」，会把认不出的行也说成有卡。
           现在只认明确的 bound，认不出就是 false，别再拿它当「已绑卡」用。 */
        hasMethod: state === 'bound',
      });
    });
    /* 同一个账户在页面里可能出现多行（展开的子行）。按 id 去重时优先留
       ① 付款方式判定明确的 ② 带「添加支付方式」按钮的 —— 展开出来的子行两样都缺。 */
    const rank = function (r) { return (r.method === 'unknown' ? 0 : 2) + (r.hasButton ? 1 : 0); };
    const map = new Map();
    rows.forEach(function (r) {
      if (!r.id) return;
      const prev = map.get(r.id);
      if (!prev || rank(r) > rank(prev)) map.set(r.id, { ...r, disabled: r.disabled || !!(prev && prev.disabled) });
      else if (r.disabled) prev.disabled = true;
    });
    return Array.from(map.values());
  }

  /* 按账户 ID 找行。必须词边界匹配：123456789012 是 12345678901234 的前缀，
     被子串匹配命中就会把卡绑到另一个户上。 */
  function rowById(id) {
    const want = String(id || '').replace(/^act_/, '');
    if (!want) return null;
    const rows = Array.from(document.querySelectorAll('tbody tr, [role="row"]')).filter(visible);
    /* 先按「编号：xxx」标签精确找。整行里别的数字串（名字栏、广告账户名）不能当账户身份。 */
    for (const tr of rows) {
      const tagged = (tr.textContent || '').match(BILL_ID_RE);
      if (tagged && tagged[1] === want) return tr;
    }
    /* 退回：整行里出现完全相同的数字串，且这一行不是「编号指向别的户」。 */
    for (const tr of rows) {
      const txt = tr.textContent || '';
      const tagged = txt.match(BILL_ID_RE);
      if (tagged && tagged[1] !== want) continue;
      const hit = (txt.match(/\d{6,}/g) || []).some((n) => n === want);
      if (hit) return tr;
    }
    return null;
  }

  /* 弹窗里报红字时把原文抓出来，直接告诉用户为什么没建成 */
  const ERR_RE = /(错误|失败|无效|不支持|被拒|拒绝|验证|请输入|必填|不能|无法|declined|invalid|not supported|required|error|failed)/i;
  function visibleErrorText() {
    const hits = [];
    const nodes = document.querySelectorAll('[role="alert"], [role="alertdialog"] *, div, span, p, li');
    for (const el of nodes) {
      if (hits.length >= 2) break;
      if (!visible(el)) continue;
      /* 只收末端节点，避免把整个弹窗文字都算成错误 */
      if (el.children.length > 0) continue;
      const t = norm(el.textContent);
      if (!t || t.length < 3 || t.length > 90) continue;
      if (ERR_RE.test(t) && !/一经设置便无法更改|按城市、国家|安全可靠地保存|须遵守相关条款/.test(t) && hits.indexOf(t) < 0) hits.push(t);
    }
    return hits.join('；');
  }

  function fail(msg) {
    const extra = visibleErrorText();
    const err = new Error(extra ? (msg + '（页面提示：' + extra + '）') : msg);
    return err;
  }

  /* 有些户在改「货币 / 时区」时会被拦下来：
     「更新货币 和 时区要求新建广告账户 —— 我们必须关闭你的广告账户，并为你新建一个账户」。
     这种户不能继续，点「取消」退出，交给上层把它标成「跳过」。 */
  const NEW_ACCOUNT_WARN_RE = /新建广告账户|更新货币|更新时区|关闭你的广告账户/;
  function newAccountWarn() {
    const nodes = Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(visible);
    for (const n of nodes) {
      const t = norm(n.textContent);
      if (NEW_ACCOUNT_WARN_RE.test(t)) return { node: n, text: t };
    }
    /* 有些时候不是标准 dialog，只是一个盖在弹窗里的层。
       注意：这里必须用 textContent 而不是 innerText —— innerText 每读一次都触发布局，
       页面上几千个 div 逐个读会把主线程卡住好几分钟（.waitFor 每次轮询都调用它）。 */
    const loose = Array.from(document.querySelectorAll('div')).filter((e) => {
      if (e.children.length > 8) return false;
      const t = e.textContent;
      if (!t || t.length > 260) return false;
      if (!NEW_ACCOUNT_WARN_RE.test(t)) return false;
      return visible(e);
    });
    return loose.length ? { node: loose[loose.length - 1], text: norm(loose[loose.length - 1].textContent) } : null;
  }
  /* 保存成功后真站会再弹一张「支付卡保存成功 · MasterCard ··0000 已添加到你的账户」，
     右下角一个「完成」。不点它，这张卡就盖在那儿，后面每一个户都点不动。 */
  const SAVE_OK_RE = /保存成功|已添加到你的账户|已添加至你的账户|was added to your account|added to your account/i;

  /* 有些户保存完弹的不是「完成」，而是「验证支付方式」：
     同一张卡里先写着「支付卡保存成功 · MasterCard ··0000 已添加到你的账户」，
     底下是「验证方式」说明加一颗蓝色「验证」按钮。卡**已经加上了**，
     只是页面想让你再走一次发卡行验证。老大实证：这种直接点右上角 × 关掉，
     不点「验证」——点进去要等短信/银行验证码，批量跑会在第一个户卡死。 */
  const VERIFY_PAY_RE = /验证支付方式|验证付款方式|验证方式|Verify payment method|Verify your payment/i;
  /* 另一种样式的验证弹窗：标题「验证MasterCard ····0000」，正文「我们会要求你为支付方式完成以下其中一个验证步骤」，
     下面两条「通过银行或支付服务提供商验证 / 输入卡交易中的验证码」，一个「下一页」。
     它既没有「保存成功」字样，也不叫「验证方式」——但意思一样：卡已经提交上去了，页面在催你走发卡行验证。 */
  const CARD_VERIFY_RE = /验证\s*(?:MasterCard|Visa|American\s*Express|UnionPay|Discover|JCB|银联)|验证步骤|(?:Verify|Confirm)\s+(?:your\s+)?(?:card|payment)/i;
  const isVerifyDialog = (t) => VERIFY_PAY_RE.test(t) || CARD_VERIFY_RE.test(t);

  function saveSuccessTip(targetTail) {
    const describe = (node, text) => {
      const tails = [...new Set(Array.from(text.matchAll(/[·•*]{1,6}\s*(\d{4})(?!\d)/g), (m) => m[1]))];
      const tail = tails.length === 1 ? tails[0] : '';
      return { node, text, tail, tailMatches: Boolean(targetTail && tail === String(targetTail)) };
    };
    const nodes = Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(visible);
    for (const n of nodes) {
      const t = norm(n.textContent);
      if (SAVE_OK_RE.test(t)) return describe(n, t);
    }
    const loose = Array.from(document.querySelectorAll('div')).filter((e) => {
      if (e.children.length > 6) return false;
      const t = e.textContent;
      return t && t.length < 200 && SAVE_OK_RE.test(t) && visible(e);
    });
    let node = loose[loose.length - 1];
    if (!node) return null;
    // 有些成功弹窗没有 role；从提示文字找到同一张卡片里的「完成」。
    for (let p = node, i = 0; p && i < 8; p = p.parentElement, i++) {
      const text = norm(p.textContent);
      if (text.length > 350) break;
      if (findByText(p, /^完成$|^Done$|^好$|^OK$/i).length) return describe(p, text);
    }
    return describe(node, norm(node.textContent));
  }

  /* 「验证支付方式」弹窗本体：只认可见的 modal 容器，而且必须真看到「验证」字样。
     卡已经加成功了，页面只是催你走一遍发卡行验证——不点「验证」，点 × 关掉。 */
  function verifyPayDialog() {
    const boxes = Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"]'))
      .filter(visible);
    for (const b of boxes) {
      const t = norm(b.textContent);
      if (!t || !isVerifyDialog(t)) continue;
      return { node: b, text: t };
    }
    /* 有些验证弹窗没有 role，就挂在普通 div 上：只认「可见 + 够大 + 文字不多」的最里层，
       用 innerText 而不是 textContent——页面里藏着的那堆模板文案也会命中关键词。 */
    const loose = Array.from(document.querySelectorAll('div')).filter((e) => {
      if (!visible(e)) return false;
      const r = e.getBoundingClientRect();
      if ((r.height || 0) < 150 || (r.width || 0) < 260) return false;
      const t = norm(e.innerText || '');
      return t && t.length <= 400 && isVerifyDialog(t) && /[·•*]{1,6}\s*\d{4}/.test(t);
    });
    if (loose.length) {
      /* 取最内层的那个，外层容器只是把它包住了 */
      const inner = loose.filter((e) => !loose.some((o) => o !== e && e.contains(o)));
      const pick = inner[0] || loose[loose.length - 1];
      return { node: pick, text: norm(pick.innerText) };
    }
    return null;
  }

  async function dismissVerifyPay(note) {
    const v = verifyPayDialog();
    if (!v) return false;
    const x = Array.from(v.node.querySelectorAll('[role="button"],[aria-label],button')).find((b) =>
      /^(关闭|Close)$/.test(norm(b.getAttribute('aria-label') || '')) ||
      /^(关闭|Close)$/.test(norm(b.textContent || '')));
    if (x) clickable(x);
    await sleep(600);
    const gone = !verifyPayDialog();
    if (note) {
      const tail = (v.text.match(/[·•*]{1,6}\s*(\d{4})/) || [])[1];
      note('页面要求验证这张卡' + (tail ? '（尾号 ' + tail + '）' : '') +
        (gone ? '，已点 × 关掉（卡已经提交上去了；不点「下一页」，要真验证的话你手动走一遍）'
          : (x ? '，点了 × 但弹窗还在' : '，没找到 × 按钮')));
    }
    return gone;
  }

  async function dismissSaveSuccess(note, targetTail) {
    /* 验证弹窗里也写着「支付卡保存成功」，先按它自己的样子收掉，别拿去找「完成」 */
    if (await dismissVerifyPay(note)) return true;
    const tip = saveSuccessTip(targetTail);
    if (!tip) return false;
    const btn = findByText(tip.node, /^完成$|^Done$|^好$|^OK$/i)[0];
    if (btn) clickable(btn);
    if (note) {
      const tail = (tip.text.match(/··?\s*(\d{4})/) || [])[1];
      const label = targetTail && !tip.tailMatches ? '关闭尾号未匹配的保存回执' : '保存成功';
      note(label + (tail ? '（尾号 ' + tail + '）' : '') + (btn ? '，点了「' + norm(btn.textContent) + '」' : '，没找到「完成」按钮'));
    }
    await sleep(500);
    return true;
  }

  async function cancelNewAccountWarn(note) {    const w = newAccountWarn();
    if (!w) return false;
    const btn = findByText(w.node, /^取消$|^Cancel$|^稍后$/i)[0];
    if (!btn) return false;
    clickable(btn);
    note('⚠ 页面提示「更新货币和时区要求新建广告账户」（旧户会被关闭），点了「取消」，这个户跳过');
    await sleep(600);
    return true;
  }
  /* 弹窗上的 × / 关闭：先看 aria-label，再看文字。有些站把 × 画成图标，文字是空的。 */
  function findCloseButton(scope) {
    const btns = Array.from(scope.querySelectorAll('[role="button"],button,[aria-label]')).filter(visible);
    return btns.find((b) => {
      const lab = norm(b.getAttribute('aria-label') || '');
      const txt = norm(b.textContent || '');
      return /^(?:关闭|關閉|Close|Dismiss|×|✕|✖)$/i.test(lab) || /^(?:关闭|關閉|Close|×|✕|✖)$/.test(txt);
    }) || null;
  }

  /* 每开一户之前先把页面上所有弹窗清干净。
     老大实测的问题：上一户的弹窗（比如「更新货币和时区要求新建广告账户」「验证支付方式」）
     没关掉，下一户的绑卡弹窗就盖在它上面，两层叠着谁也点不动，后面几户全废。
     所以这里按"弹窗各自该点哪个"逐个收，收不掉的把内容报出来让调用方停手，绝不叠着开工。 */
  async function clearDialogs(note) {
    const openDialogs = () => Array.from(
      document.querySelectorAll('[aria-modal="true"],[role="dialog"],[role="alertdialog"]')
    ).filter((d) => visible(d) && (d.getBoundingClientRect().height || 0) > 120);

    let closedAny = false;
    const visited = [];
    for (let round = 0; round < 4; round++) {
      const left = openDialogs();
      if (!left.length) {
        if (closedAny && note) note('开这一户之前，已把上一户留下的弹窗关掉（' + visited.join(' / ') + '）');
        return { ok: true, closed: closedAny };
      }
      for (const d of left) {
        const t = norm(d.textContent);
        let btn = null;
        if (isVerifyDialog(t)) {
          /* 卡已经提交上去了，页面想再走一次发卡行验证 —— 点 ×，绝不点「验证」「下一页」 */
          btn = findCloseButton(d);
        } else if (NEW_ACCOUNT_WARN_RE.test(t)) {
          /* 「继续」会关掉旧户重建，只能点「取消」 */
          btn = findByText(d, /^取消$|^Cancel$|^稍后$/i)[0] || findCloseButton(d);
        } else if (SAVE_OK_RE.test(t)) {
          btn = findByText(d, /^完成$|^Done$|^好$|^OK$/i)[0] || findCloseButton(d);
        } else {
          btn = findCloseButton(d) || findByText(d, /^取消$|^Cancel$|^关闭$|^Close$|^返回$|^Back$/i)[0];
        }
        if (btn) {
          visited.push((t.slice(0, 24) || '(无文字)') + '→' + norm(btn.textContent || btn.getAttribute('aria-label') || '×').slice(0, 8));
          clickable(btn);
          closedAny = true;
          await sleep(400);
        }
      }
      await sleep(300);
    }
    const still = openDialogs();
    if (!still.length) return { ok: true, closed: closedAny };
    /* 有些层是空壳：role=dialog 但 textContent 是空的（内容在更深的 portal，或别的扩展画的遮罩）。
       这种再点也点不掉，可它读不到内容，也不会真挡住「添加支付方式」——
       为它把整批停下，代价是一户白扔一张卡。所以只有「读得到文字的弹窗」才算真挡路。 */
    const blocking = still.filter((d) => norm(d.textContent));
    const hollow = still.length - blocking.length;
    if (hollow && note) {
      note('⚠ 页面上还有 ' + hollow + ' 个读不到内容的遮罩层，没管它，继续绑这一户');
      try { document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e) { /* 忽略 */ }
      await sleep(300);
    }
    if (!blocking.length) return { ok: true, closed: closedAny, hollow: hollow };
    return { ok: false, pending: blocking.map((d) => norm(d.textContent).slice(0, 40)) };
  }

  /* ---------- 第 1 步：地区 / 货币 / 时区 ---------- */
  const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /* 只在当前支付弹窗定位，优先关联标签，再按同一组的文档顺序找。 */
  function controlForLabel(labelRe) {
    const root = dialogEl();
    if (!root) return null;
    const selector = 'select,[role="combobox"],[aria-haspopup="listbox"],[aria-haspopup="menu"],[aria-haspopup="dialog"]';
    const controls = Array.from(root.querySelectorAll(selector)).filter(visible);
    /* Some billing dialogs expose the time-zone picker as a plain button.
       Only promote candidates with a displayed GMT/UTC offset; ordinary buttons stay out. */
    if (labelRe === TIMEZONE_LABEL) {
      for (const el of root.querySelectorAll('button,[role="button"],[tabindex="0"]')) {
        if (!visible(el) || el.matches(selector) || el.querySelector(selector) || controls.some(c => c.contains(el))) continue;
        const value = norm(el.textContent);
        if (value.length <= 100 && /(?:GMT|UTC)\s*[+−-]\s*\d{1,2}/i.test(value)) controls.push(el);
      }
    }
    const wrap = (el, labelText) => ({ kind: el.tagName === 'SELECT' ? 'select' : 'custom', el, labelText });
    for (const el of controls) {
      const direct = norm(el.getAttribute('aria-label'));
      if (labelRe.test(direct)) return wrap(el, direct);
      const ids = norm(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean);
      for (const id of ids) {
        const text = norm((document.getElementById(id) || {}).textContent);
        if (labelRe.test(text)) return wrap(el, text);
      }
    }
    const labels = Array.from(root.querySelectorAll('label,span,div,legend,h2,h3,h4,[role="heading"]'))
      .filter((el) => visible(el) && !el.matches(selector) && !el.querySelector(selector))
      .filter((el) => [REGION_LABEL, CURRENCY_LABEL, TIMEZONE_LABEL].some((re) => re.test(norm(el.textContent))));
    for (const lab of labels) {
      const text = norm(lab.textContent);
      if (!labelRe.test(text)) continue;
      const explicit = lab.control || controls.find((el) => el.contains(lab));
      if (explicit && controls.includes(explicit)) return wrap(explicit, text);
    }
    const ordered = labels.concat(controls).sort((a, b) => a === b ? 0 : (a.compareDocumentPosition(b) & 4 ? -1 : 1));
    let pending = '';
    for (const el of ordered) {
      if (controls.includes(el)) {
        if (pending) return wrap(el, pending);
      } else {
        const text = norm(el.textContent);
        pending = labelRe.test(text) ? text : '';
      }
    }
    return null;
  }

  /* 动手之前先把可能悬着的浮层收起来。
     注意：真实账单页上按 Escape 会把整个「添加支付信息」弹窗一起关掉，
     所以这里一次都不发 Escape —— 只点开它的那个控件，让它自己收回去。 */
  async function closePopups(ctrl) {
    for (let i = 0; i < 3; i++) {
      if (!listboxOf()) return;
      let owner = ctrl && ctrl.el;
      if (!owner) {
        owner = Array.from(document.querySelectorAll('[aria-expanded="true"]')).filter(visible)[0] || null;
      }
      if (!owner) return;
      clickable(owner);
      await sleep(220);
    }
  }
  /* FB 的城市名在中文界面是中文，IANA 里是英文，所以在两边都备一份 */
  const TZ_ALIAS = {
    'Asia/Karachi': ['卡拉奇', 'Karachi'],
    'America/Sao_Paulo': ['圣保罗', 'Sao Paulo', 'São Paulo'],
    'Asia/Singapore': ['新加坡', 'Singapore'],
    'Asia/Shanghai': ['上海', 'Shanghai'],
    'Asia/Hong_Kong': ['香港', 'Hong Kong'],
    'Asia/Taipei': ['台北', 'Taipei'],
    'America/New_York': ['纽约', 'New York'],
    'Europe/London': ['伦敦', 'London'],
    'Asia/Bangkok': ['曼谷', 'Bangkok'],
    'Asia/Kolkata': ['加尔各答', 'Kolkata', 'Calcutta', '新德里', 'New Delhi', '孟买', 'Mumbai', '印度'],
    'Asia/Dubai': ['迪拜', 'Dubai'],
    'Asia/Tokyo': ['东京', 'Tokyo'],
    'Europe/Berlin': ['柏林', 'Berlin'],
    'Europe/Paris': ['巴黎', 'Paris'],
    'Asia/Seoul': ['首尔', 'Seoul'],
    'Asia/Jakarta': ['雅加达', 'Jakarta'],
    'Asia/Manila': ['马尼拉', 'Manila'],
    'Asia/Ho_Chi_Minh': ['胡志明市', 'Ho Chi Minh', 'Ho Chi Minh City'],
    'Asia/Kuala_Lumpur': ['吉隆坡', 'Kuala Lumpur'],
    'Asia/Riyadh': ['利雅得', 'Riyadh'],
    'Asia/Tehran': ['德黑兰', 'Tehran'],
    'Asia/Baghdad': ['巴格达', 'Baghdad'],
    'Asia/Kathmandu': ['加德满都', 'Kathmandu'],
    'Asia/Dhaka': ['达卡', 'Dhaka'],
    'Asia/Colombo': ['科伦坡', 'Colombo'],
    'Asia/Yangon': ['仰光', 'Yangon', 'Rangoon'],
    'Asia/Almaty': ['阿拉木图', 'Almaty'],
    'Asia/Tashkent': ['塔什干', 'Tashkent'],
    'Asia/Yekaterinburg': ['叶卡捷琳堡', 'Yekaterinburg'],
    'Asia/Novosibirsk': ['新西伯利亚', 'Novosibirsk'],
    'Asia/Vladivostok': ['符拉迪沃斯托克', 'Vladivostok'],
    'Europe/Moscow': ['莫斯科', 'Moscow'],
    'Europe/Kiev': ['基辅', 'Kyiv', 'Kiev'],
    'Europe/Warsaw': ['华沙', 'Warsaw'],
    'Europe/Rome': ['罗马', 'Rome'],
    'Europe/Madrid': ['马德里', 'Madrid'],
    'Europe/Amsterdam': ['阿姆斯特丹', 'Amsterdam'],
    'Europe/Zurich': ['苏黎世', 'Zurich'],
    'Europe/Istanbul': ['伊斯坦布尔', 'Istanbul'],
    'Europe/Athens': ['雅典', 'Athens'],
    'Europe/Lisbon': ['里斯本', 'Lisbon'],
    'Europe/Dublin': ['都柏林', 'Dublin'],
    'America/Los_Angeles': ['洛杉矶', 'Los Angeles'],
    'America/Chicago': ['芝加哥', 'Chicago'],
    'America/Denver': ['丹佛', 'Denver'],
    'America/Toronto': ['多伦多', 'Toronto'],
    'America/Vancouver': ['温哥华', 'Vancouver'],
    'America/Mexico_City': ['墨西哥城', 'Mexico City'],
    'America/Bogota': ['波哥大', 'Bogota'],
    'America/Lima': ['利马', 'Lima'],
    'America/Santiago': ['圣地亚哥', 'Santiago'],
    'America/Argentina/Buenos_Aires': ['布宜诺斯艾利斯', 'Buenos Aires'],
    'America/Halifax': ['哈利法克斯', 'Halifax'],
    'Australia/Sydney': ['悉尼', 'Sydney'],
    'Australia/Melbourne': ['墨尔本', 'Melbourne'],
    'Australia/Perth': ['珀斯', 'Perth'],
    'Pacific/Auckland': ['奥克兰', 'Auckland'],
    'Africa/Cairo': ['开罗', 'Cairo'],
    'Africa/Lagos': ['拉各斯', 'Lagos'],
    'Africa/Johannesburg': ['约翰内斯堡', 'Johannesburg'],
    'Africa/Nairobi': ['内罗毕', 'Nairobi'],
    'Atlantic/Azores': ['亚速尔', 'Azores']
  };

  /* 候选文字：把「卡拉奇 +5」「Asia/Karachi」「+05:00」这几种都翻成页面可能显示的样子 */
  function tzAliasOf(tz) { return TZ_ALIAS[tz] || []; }

  const TZ_HINT_RE = /时区|時區|Time\s*zone|城市|GM[TU][+-]\d/i;
  const REGION_LABEL = /^(?:账单地址所在)?(?:国家\s*(?:[\/／]|或)?\s*地区|地区|国家)$|^(?:國家\s*(?:[\/／]|或)?\s*地區|地區|國家)$|^Country(?:\s*(?:\/|or)\s*region)?$/i;
  const CURRENCY_LABEL = /^(?:货币|貨幣|Currency)$/i;
  const TIMEZONE_LABEL = /^(?:设置\s*时区|設定\s*時區|时区|時區|(?:set\s+)?time\s*zone)[:：]?$/i;
  const REGION_NAMES = {
    中国香港: ['香港特别行政区', '香港特別行政區', '香港', 'Hong Kong', 'HK'],
    中国台湾: ['台灣', '台湾', '臺灣', 'Taiwan', 'TW'],
    美国: ['美國', 'United States', 'US'], 英国: ['英國', 'United Kingdom', 'GB'],
    巴西: ['Brazil', 'BR'], 新加坡: ['Singapore', 'SG'], 越南: ['Vietnam', 'Viet Nam', 'VN'], 泰国: ['泰國', 'Thailand', 'TH']
  };
  const CURRENCY_NAMES = {
    美元: ['USD', 'US Dollar'], 欧元: ['EUR', '歐元', 'Euro'], 英镑: ['GBP', '英鎊', 'British Pound'],
    日元: ['JPY', '日圆', '日圓', 'Japanese Yen'], 港币: ['HKD', '港幣', '港元', 'Hong Kong Dollar'],
    新台币: ['TWD', '新台幣', '新臺幣', 'Taiwan Dollar'], 人民币: ['CNY', '人民幣', 'Chinese Yuan'],
    巴西雷亚尔: ['BRL', '雷亚尔', '巴西里亞爾', 'Brazilian Real'], 新加坡元: ['SGD', '新加坡币', '新加坡幣', 'Singapore Dollar'],
    越南盾: ['VND', 'Vietnamese Dong'], 泰铢: ['THB', '泰銖', 'Thai Baht']
  };
  function expandProfileValue(value, table) {
    if (!value) return [];
    const target = norm(value).toLowerCase();
    for (const [main, aliases] of Object.entries(table)) {
      const values = [main, ...aliases];
      if (values.some((name) => name.toLowerCase() === target)) return [...new Set([value, ...values])];
    }
    return [value];
  }
  function billingProfile(o) {
    const zone = o.timeZone || '';
    const city = zone.split('/').pop().replace(/_/g, ' ');
    const label = String(o.tzLabel || '').replace(/\s+[+-]\d+(?:(?:\.|:)\d+)?\s*$/, '').trim();
    const tz = [zone, ...tzAliasOf(zone), label, city];
    if (/^Asia\/(?:Calcutta|Kolkata)$/i.test(zone)) tz.push(...tzAliasOf('Asia/Kolkata'));
    if (/^Europe\/(?:Kiev|Kyiv)$/i.test(zone)) tz.push(...tzAliasOf('Europe/Kiev'));
    return {
      region: expandProfileValue(o.region, REGION_NAMES),
      currency: expandProfileValue(o.currency, CURRENCY_NAMES),
      tz: [...new Set(tz.filter(Boolean))]
    };
  }
  function profileValueMatches(value, wants) {
    const key = (s) => norm(s).normalize('NFKD').replace(/\p{M}/gu, '').replace(/_/g, ' ').toLowerCase();
    const text = key(value);
    return wants.some((want) => {
      const k = key(want);
      if (!k) return false;
      if (k.length === 1) return text === k;
      // ISO 地区码只接受独立值或括号里的代码，避免把英文标签的一部分当地区。
      if (/^[a-z]{2}$/.test(k)) return text === k || text.includes('(' + k + ')');
      if (k === 'us dollar') return /(?:^|[^a-z0-9])us dollars?(?:$|[^a-z0-9])/.test(text);
      return new RegExp('(?:^|[^a-z0-9])' + escRe(k) + '(?:$|[^a-z0-9])').test(text);
    });
  }

  function listboxOf() {
    /* 真站把展开的列表挂在 portal 里，容器本身可能没有尺寸（visible() 判不过），
       但控件上有 aria-controls 指向它的 id —— 先按这个拿，最准。 */
    const exp = Array.from(document.querySelectorAll('[aria-expanded="true"][aria-controls]')).filter((e) => e.offsetParent);
    for (let i = exp.length - 1; i >= 0; i--) {
      const el = document.getElementById(exp[i].getAttribute('aria-controls'));
      if (el && el.getAttribute('role') === 'listbox') return el;
      if (el && el.querySelector('[role="listbox"]')) return el.querySelector('[role="listbox"]');
    }
    /* 兜底：只认当前弹窗里的那份，别看全页面。
       页面上同时开着别的浮层（筛选、帮助气泡）时，「最后一个可见 listbox」经常是别人的。 */
    const dlg = dialogEl();
    const inDlg = dlg ? Array.from(dlg.querySelectorAll('[role="listbox"]')).filter(visible) : [];
    if (inDlg.length) return inDlg[inDlg.length - 1];
    const any = Array.from(document.querySelectorAll('[role="listbox"]')).filter(visible);
    return any.length ? any[any.length - 1] : null;
  }

  /* FB 真站的选项是普通 div/span 叶子节点，没有 role="option"，
     所以先按「可见列表容器里的叶子文字」找；没有容器时才退回老口径。 */
  function optionNodes() {
    const lb = listboxOf();
    if (lb) {
      const out = [];
      lb.querySelectorAll('div,span,li,[role="option"],[role="menuitem"]').forEach((e) => {
        if (!visible(e) || e.children.length > 0) return;
        const t = norm(e.textContent);
        if (!t || t.length > 60) return;
        out.push(e);
      });
      if (out.length) return out;
    }
    return Array.from(document.querySelectorAll('[role="option"],li,[role="menuitem"],div[tabindex]'))
      .filter((e) => visible(e) && norm(e.textContent).length > 0 && norm(e.textContent).length < 60);
  }

  function matchOption(wants, candidates) {
    /* 时区那一栏一屏里同一个偏移常挂好几个城市（GMT+05:00 下面是卡拉奇、塔什干、
       叶卡捷琳堡…），而 billingProfile 给的清单里裸偏移排在城市名前面。
       按「谁先命中」挑就等于随缘挑一个隔壁城市——花费照错时区算。
       所以按命中项的具体度打分：完整显示值 > 城市名这类别名 > 裸偏移。 */
    const weak = (w) => {
      const t = norm(w);
      return /^(?:GM[TU]|UTC)\s*[+−-]?\s*\d/i.test(t) || /^[+−-]?\d{1,2}(?::\d{2})?$/.test(t);
    };
    const scoreOf = (e) => {
      const text = norm(e.textContent);
      if (wants.some((w) => text.toLowerCase() === norm(w).toLowerCase())) return 3;
      if (wants.some((w) => !weak(w) && profileValueMatches(text, [w]))) return 2;
      return wants.some((w) => profileValueMatches(text, [w])) ? 1 : 0;
    };
    let best = null;
    let bestScore = 0;
    for (const e of candidates) {
      const s = scoreOf(e);
      if (s > bestScore) { best = e; bestScore = s; }
    }
    return best;
  }

  /* 点开 → 在浮层里按文字找 → 选中后回读控件文字确认真的换了 */
  async function pickOption(labelRe, wants, note, name) {
    if (!wants.length) return true;
    const matches = (text) => profileValueMatches(text, wants);
    const findHit = () => matchOption(wants, optionNodes());
    const findCtrl = () => controlForLabel(labelRe);
    for (let attempt = 1; attempt <= 3; attempt++) {
      let ctrl = findCtrl();
      await closePopups(ctrl);
      ctrl = findCtrl() || ctrl;
      if (!ctrl) { note('⚠ 找不到「' + name + '」下拉，目标是「' + wants[0] + '」'); return false; }

      const already = readControl(ctrl);
      if (matches(already)) {
        note('「' + name + '」本来就是 ' + already + '，不用改');
        return true;
      }
      if (isDisabled(ctrl.el)) {
        const freed = await waitFor(() => {
          const c2 = findCtrl();
          return c2 && (matches(readControl(c2)) || !isDisabled(c2.el)) ? c2 : null;
        }, 5000);
        if (!freed) { note('⚠ 「' + name + '」一直是灰的，无法选 ' + wants[0]); return false; }
        ctrl = freed;
        if (matches(readControl(ctrl))) return true;
      }

      if (ctrl.kind === 'select') {
        const opt = matchOption(wants, Array.from(ctrl.el.options).filter((x) => !x.disabled && !x.closest('optgroup[disabled]')));
        if (!opt) { note('⚠ 「' + name + '」里没有 ' + wants[0]); return false; }
        ctrl.el.value = opt.value;
        ctrl.el.dispatchEvent(new Event('input', { bubbles: true }));
        ctrl.el.dispatchEvent(new Event('change', { bubbles: true }));
        const selected = await waitFor(() => {
          const c = findCtrl();
          return c && matches(readControl(c)) ? readControl(c) : null;
        }, 2500);
        if (!selected) return false;
        note('已选「' + name + '」= ' + selected);
        return true;
      }

      /* 第 2、3 次尝试换个手法：先把焦点打进去，再用键盘下开菜单 */
      if (attempt === 3) {
        /* 最后一招：空格键，很多自绘 select 认这个 */
        const sp = (k) => new KeyboardEvent(k, { key: ' ', code: 'Space', keyCode: 32, which: 32, bubbles: true });
        ctrl.el.dispatchEvent(sp('keydown'));
        ctrl.el.dispatchEvent(sp('keyup'));
        await sleep(400);
      }
      if (attempt === 2 && ctrl.el.focus) {
        try { ctrl.el.focus(); } catch (e) { /* 忽略 */ }
      }
      clickable(ctrl.el);
      if (attempt >= 2) {
        await sleep(300);
        const ev = (k) => new KeyboardEvent(k, { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true });
        ctrl.el.dispatchEvent(ev('keydown'));
        ctrl.el.dispatchEvent(ev('keyup'));
      }

      let hit = await waitFor(findHit, 3000);

      /* 列表里没有 → 找到浮层里的搜索框，中文名打进去缩小范围再找 */
      if (!hit) {
        const lb = listboxOf();
        const search = (lb && lb.parentElement && lb.parentElement.querySelector('input')) ||
          Array.from(document.querySelectorAll('input[type="search"],input[type="text"],input:not([type])'))
            .filter((e) => visible(e) && e !== ctrl.el)
            .find((e) => TZ_HINT_RE.test(norm(e.getAttribute('placeholder') || '')) || norm(e.value).length > 0);
        if (search) {
          const word = wants.find((w) => /[\u4e00-\u9fa5]/.test(w)) || wants[0];
          setInput(search, word);
          await sleep(800);
          hit = await waitFor(findHit, 2200);
          if (!hit) { setInput(search, ''); await sleep(400); }
        }
      }

      if (!hit) {
        if (attempt === 3) {
          const sample = optionNodes().slice(0, 6).map((e) => norm(e.textContent).slice(0, 24)).join(' / ');
          note('⚠ 「' + name + '」没找到 ' + wants.slice(0, 3).join(' 或 ') + (sample ? '（列表里看到的是：' + sample + '）' : '（浮层没打开）'));
        await closePopups(ctrl);
          return false;
        }
        await closePopups(ctrl);
        await sleep(400);
        continue;
      }

      clickable(hit);
      const after = await waitFor(() => {
        const c = findCtrl();
        return c && matches(readControl(c)) ? readControl(c) : null;
      }, 2200);
      if (after) {
        note('已选「' + name + '」= ' + after);
        return true;
      }
      /* 没变 → 再试一次，第三次就明确告诉用户 */
      if (attempt === 3) {
        note('⚠ 「' + name + '」点过但没换成（控件还显示「' + readControl(findCtrl()) + '」），请手动确认');
        return false;
      }
      await sleep(300);
    }
    return false;
  }
  /* 控件的「禁用」状态：真站把货币下拉在「国家=巴西」时置灰，点也点不开。
     必须先改国家、等这一格解禁，再改货币——顺序反了会卡在「货币还是雷亚尔」这一步。 */
  function isDisabled(el) {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return true;
    return !!el.closest('[aria-disabled="true"],[disabled]');
  }

  /* 真站的弹窗并不总是 role="dialog"（实测「添加支付信息」那层 div 没有 role），
     所以按「可见 + 文案命中」来找，最后再退到「固定定位的大块容器」。
     ※ 这两个原来写在 bindCard() 里面，fixBusinessInfo() 在它外面却也在调 dialogEl()——
       一调就 ReferenceError（只有保存失败/回读不对这些分支才会走到，所以一直没炸出来）。
       提到 IIFE 顶层，谁都能用。 */
  const PROFILE_WIZARD_RE = /选择.*(?:所在地|地点|地区|国家).*货币|選擇.*(?:所在地|地點|地區|國家).*貨幣|(?:select|choose).*?(?:location|country|region).*?currency/i;
  const PROFILE_SUMMARY_RE = /营业地点(?:和|与)货币|營業地點(?:和|與)貨幣|(?:business )?location and currency/i;
  const ADD_PAYMENT_RE = /添加支付信息|添加支付方式|添加付款方式|新增付款方式|Add payment (?:method|information)|Card number/i;
  const DIALOG_TEXT_RE = new RegExp([PROFILE_WIZARD_RE.source, PROFILE_SUMMARY_RE.source, ADD_PAYMENT_RE.source, '持卡人姓名|卡号|公司信息|账单地址|法律实体|纳税识别号'].join('|'), 'i');
  /* 认不出来的弹窗也得看见：只靠 DIALOG_TEXT_RE，换一层弹窗（比如「公司信息」）
     就会返回 null，调用方当成「弹窗不存在 = 已经关了」，于是把没核过的配置记成 verified。 */
  function anyDialogLeft() {
    return Array.from(document.querySelectorAll('[aria-modal="true"],[role="dialog"],[role="alertdialog"]'))
      .some((d) => visible(d) && (d.getBoundingClientRect().height || 0) > 120);
  }
  function dialogEl() {
    /* 真站弹窗在 portal 里，role 时有时无；用「可见 + 文案命中 + 长度合理」筛，
       再用标题叶子往上找固定定位容器兜底 */
    const cands = Array.from(document.querySelectorAll('[aria-modal="true"],[role="dialog"],[role="alertdialog"]'))
      .filter((d) => visible(d))
      .filter((d) => {
        const t = d.innerText || '';
        return DIALOG_TEXT_RE.test(t);
      })
      .filter((d) => (d.getBoundingClientRect().height || 0) > 120);
    if (cands.length) return cands[cands.length - 1];
    /* 找不到带 role 的容器时：从标题文字往上爬，停在「还包含下一页/保存按钮」的最大那层。
       实测这套弹窗（添加支付信息）既没有 role="dialog"，祖先也没有 fixed/absolute，
       所以只能靠文案边界认。 */
    const leaf = Array.from(document.querySelectorAll('div,span,h2,h3,p'))
      .filter((e) => visible(e) && e.children.length <= 1)
      .filter((e) => {
        const t = norm(e.textContent);
        return t.length < 70 && (PROFILE_WIZARD_RE.test(t) || PROFILE_SUMMARY_RE.test(t) || ADD_PAYMENT_RE.test(t));
      })
      .pop();
    if (!leaf) return null;
    let best = null;
    let cur = leaf;
    for (let i = 0; i < 14 && cur; i++) {
      const t = cur.textContent || '';
      const r = cur.getBoundingClientRect();
      if (/下一页|保存/.test(t) && r.height > 200) best = cur;
      cur = cur.parentElement;
    }
    return best || leaf.parentElement || leaf;
  }

  function readControl(c) {
    if (!c || !c.el) return '';
    if (c.kind === 'select') return norm((c.el.options[c.el.selectedIndex] || {}).textContent);
    if (c.el.tagName === 'INPUT') return norm(c.el.value);
    const text = norm(c.el.textContent);
    return c.labelText && text.startsWith(c.labelText) ? norm(text.slice(c.labelText.length).replace(/^\s*[:：]\s*/, '')) : text;
  }
  function readTriple() {
    return {
      region: readControl(controlForLabel(REGION_LABEL)),
      currency: readControl(controlForLabel(CURRENCY_LABEL)),
      tz: readControl(controlForLabel(TIMEZONE_LABEL))
    };
  }

  function tripleOk(o, strict) {
    const now = readTriple();
    const targets = billingProfile(o);
    const judge = (got, wants) => !wants.length || (!got ? !strict : profileValueMatches(got, wants));
    const regionOk = judge(now.region, targets.region);
    const currencyOk = judge(now.currency, targets.currency);
    const tzOk = judge(now.tz, targets.tz);
    const tzChecked = Boolean(now.tz && targets.tz.length && tzOk);
    return { ok: regionOk && currencyOk && tzOk, now, regionOk, currencyOk, tzOk, tzChecked };
  }

  async function setRegionCurrencyTz(o, note) {
    const targets = billingProfile(o);
    const fields = [[REGION_LABEL, targets.region, '地区'], [CURRENCY_LABEL, targets.currency, '货币'], [TIMEZONE_LABEL, targets.tz, '时区']];
    for (const [label, wants, name] of fields) {
      if (!(await pickOption(label, wants, note, name))) {
        note('⚠ ' + name + '没有选成「' + wants[0] + '」，停止当前户');
        return false;
      }
    }
    const v = tripleOk(o, true);
    if (!v.ok) {
      const want = [o.region, o.currency, o.tzLabel || o.timeZone].filter(Boolean).join(' / ');
      const got = [v.now.region, v.now.currency, v.now.tz].filter(Boolean).join(' / ') || '（读不到）';
      note('⚠ 三项没同时设成：要「' + want + '」，页面现在是「' + got + '」——这次不往下走，免得提交错值');
    } else {
      note('三项都设好了：' + targets.region[0] + ' / ' + targets.currency[0] + ' / ' + (targets.tz[0] || ''));
    }
    return v.ok;
  }
  /* 详情页上的「企业信息」卡片：地址 / 货币 / 纳税人识别号都在这里改。
     真站的坑：国家是巴西时「货币」那一格是灰的，点不开 —— 必须先改国家，等它解禁，再改货币。 */
  function bizCard() {
    const hit = Array.from(document.querySelectorAll('div')).find((e) => e.offsetParent && /^企业信息/.test(norm(e.innerText)) && norm(e.innerText).length < 200);
    return hit ? { el: hit, text: norm(hit.innerText) } : null;
  }

  /* 关掉当前那个弹窗（优先 X，其次「取消」）。核对失败、只是核实，都用它收尾。 */
  /* 返回 true 表示确认关掉了；false 表示弹窗还在（没找到关闭入口，或点了没反应）。
     调用方要靠这个返回值判断「收尾到底成没成」——关不掉就不能当作核对完成。 */
  async function closeDialog() {
    const d0 = dialogEl();
    /* 认不出弹窗 ≠ 弹窗不在。页面上只要还有可见的 modal 容器，就不能算「已关闭」 */
    if (!d0) return !anyDialogLeft();
    let hit = null;
    const x0 = Array.from(d0.querySelectorAll('[role="button"]'))
      .find((b) => /^(关闭|Close)$/.test(norm(b.getAttribute('aria-label') || '')));
    if (x0) { hit = x0; clickable(x0); }
    else {
      const c0 = findByText(d0, /^取消$|^Cancel$/i)[0];
      if (c0) { hit = c0; clickable(c0); }
    }
    await sleep(800);
    if (!hit) return false;
    return !dialogEl() && !anyDialogLeft();
  }

  /* 返回 {ok, reason}。ok=false 的意思很硬：营业地点不是要的那个，也没改成，
     调用方**不能**当作「凑合能用」往下加卡——原地区绑卡要么被发卡地校验拦，
     要么把卡挂到错的地区去。 */
  async function fixBusinessInfo(o, note) {
    const region = o.region || '中国香港';
    const currency = o.currency || '美元';
    const info = bizCard();
    if (!info) return { ok: true, reason: '没有「企业信息」卡片，跳过核对' };
    const targets = billingProfile(o);
    const regionOk = profileValueMatches(info.text, targets.region);
    const currencyOk = profileValueMatches(info.text, targets.currency);
    /* 卡片上有没有真的显示时区，决定「已经对了吗」还是「得进去核对」。
       注意别用城市名去判：卡片写的是「香港特别行政区」，那四个字里就有「香港」，
       按别名匹配会把它当成「时区已显示」，于是把一张只写了地区货币的卡片判成全部合格。
       只认「时区」这个标签，或者带 GMT/UTC 偏移的写法。 */
    const cardHasTz = /时区|時區|time\s*zone|GM[TU]\s*[+−-]\s*\d/i.test(info.text);
    if (regionOk && currencyOk && cardHasTz) return { ok: true, reason: 'already' };
    const verifyOnly = regionOk && currencyOk && !cardHasTz;
    const edit = findByText(info.el, /^编辑$|^Edit$/i)[0];
    if (!edit) {
      return { ok: false, reason: '找不到「企业信息 · 编辑」，想要 ' + region + ' / ' + currency + '，三项尚未核实' };
    }
    clickable(edit);
    note(verifyOnly
      ? '营业地点和货币是对的，卡片上没有时区——进去核一遍'
      : '营业地点不是 ' + region + ' / ' + currency + '，点「企业信息 · 编辑」去改');
    const opened = await waitFor(() => (norm(document.body.innerText).indexOf('账单地址所在国家或地区') >= 0 ? true : null), 12000);
    if (!opened) {
      return { ok: false, reason: '打不开「公司信息」弹窗' };
    }

    /* 卡片上写着地区货币都对、只是没显示时区 —— 进弹窗**只读**，一个选项都不点。
       通过就关窗记 verified；不通过说明卡片和弹窗自相矛盾，更不能动手：
       拿弹窗里的值去覆盖，等于用一个来源不明的值把本来可能对的配置改掉。
       报出读到的值，关窗，交给人判断。 */
    if (verifyOnly) {
      const v = tripleOk(o, true);
      const got = [v.now && v.now.region, v.now && v.now.currency, v.now && v.now.tz]
        .filter(Boolean).join(' / ') || '（读不到）';
      const closed = await closeDialog();
      if (v.ok) {
        if (closed) note('三项已经是目标值，核对后没改动，关闭编辑窗');
        return {
          ok: closed,
          reason: closed ? 'verified' : '三项已核对，但编辑窗没能关掉——别在弹窗开着的时候继续',
        };
      }
      return {
        ok: false,
        reason: '卡片和弹窗对不上：弹窗里是「' + got + '」，这次没改动，请人工确认',
      };
    }
    if (!(await setRegionCurrencyTz(o, note))) {
      /* 有一格没设成就收手。但弹窗得关掉：留着它，下一个户进来会撞见上一户的半截改动。
         原来这里只调 closeDialog()，而 closeDialog 找不到关闭入口就返回 false 什么也不做；
         切到「新建广告账户」警告框时也是这样。两个入口都试一遍再走。 */
      if (!(await cancelNewAccountWarn(note))) {
        if (!(await closeDialog())) note('⚠ 弹窗没能关掉，请手工关一下再继续');
      }
      return { ok: false, reason: '公司信息里三项没同时设成' };
    }
    if (await cancelNewAccountWarn(note)) return { ok: false, reason: '修改要求新建广告账户，已取消' };
    /* 保存前先回读：三项没同时对上就别提交。
       这里读的是弹窗里那三格（strict），不是卡片——卡片可能还停在旧值上。 */
    const before = tripleOk(o, true);
    if (!before.ok) {
      const got = [before.now && before.now.region, before.now && before.now.currency, before.now && before.now.tz]
        .filter(Boolean).join(' / ') || '（读不到）';
      note('⚠ 保存前回读不是目标值：「' + got + '」——不提交，关窗');
      await closeDialog();
      return { ok: false, reason: '保存前回读三项没对上（' + got + '），这次没改动' };
    }
    const save = findByText(document, /^保存$|^Save$/i)[0];
    if (save) {
      clickable(save);
      note('公司信息已提交保存');
      const closed = await waitFor(() => (norm(document.body.innerText).indexOf('账单地址所在国家或地区') >= 0 ? null : true), 12000);
      if (!closed) {
        /* FB 会拦：「如果你选择巴西作为业务所在国家/地区，货币必须是巴西雷亚尔」。
           说明这个户的「业务所在国家」不跟着账单地址走 —— 关掉弹窗别留半截改动，并如实报失败。 */
        const why = visibleErrorText();
        note('⚠ 保存被 FB 拒绝' + (why ? '（' + why + '）' : ''));
        const d = dialogEl();
        const x = d ? Array.from(d.querySelectorAll('[role="button"]')).find((b) => /^(关闭|Close)$/.test(norm(b.getAttribute('aria-label') || ''))) : null;
        if (x) clickable(x);
        else if (d) { const c = findByText(d, /^取消$|^Cancel$/i)[0]; if (c) clickable(c); }
        await sleep(1200);
        return { ok: false, reason: '保存被 FB 拒绝' + (why ? '（' + why + '）' : '') };
      }
      await sleep(1500);
    }
    /* 保存后弹窗已经关了，三格读不到。非 strict 会把「读不到」当通过，等于没核。
       这里只在弹窗还开着（说明这次没保存成功，上面已单独处理过）时才回读，否则按保存成功走。 */
    const after = dialogEl() ? tripleOk(o, true) : { ok: true };
    if (!after.ok) {
      return { ok: false, reason: '保存后回读不是目标地区' };
    }
    /* 原来这里写的是 `r1 && r2 && r3 ? 'changed' : 'partial'`，
       但那三个变量早就没了（三项的选择结果现在由 setRegionCurrencyTz 内部一个个判，
       任何一个没成它就直接 return false，压根走不到这一行）。
       留一句引用已删除变量的代码，等于给「保存成功」这条最要紧的路径埋了个 ReferenceError：
       真跑到这里就抛，调用方看到的是「绑卡异常」，而卡其实已经绑上了。 */
    return { ok: true, reason: 'changed' };
  }

  /* ---------- 账户详情页：看现有卡、设默认 ---------- */
  const isListPage = () => !/\/accounts\/details(\/|\?|$)/.test(location.href);

  async function ensureListPage(note) {
    if (isListPage()) return true;
    const back = findByText(document, /^返回$|^Back$/i)[0];
    if (back) clickable(back);
    else history.back();
    const ok = await waitFor(() => (isListPage() ? true : null), 8000);
    if (ok && note) note('已退回账户列表');
    return !!ok;
  }

  async function openDetails(actId, note) {
    const row = rowById(String(actId || ''));
    if (!row) throw new Error('这一页上找不到账户 ' + actId);
    const btn = findByText(row, /查看详情|查看详细资料|View details/i)[0];
    if (!btn) {
      /* 没卡的户列表上只有「添加支付方式」，没有「查看详情」→ 直接按 asset_id 走详情页 URL。
         必须走 URL：列表页的弹窗不带账户身份，实测会把卡绑到上一个户上。 */
      const base = location.origin + '/adsmanager/billing_hub/accounts/details?asset_id=' + encodeURIComponent(String(actId || ''));
      if (note) note('用链接直接打开这个户的详情页');
      location.href = base;
      const ok2 = await waitFor(() => (/\/accounts\/details(\/|\?|$)/.test(location.href) ? true : null), 15000);
      if (!ok2) throw fail('打不开账户 ' + actId + ' 的详情页（当前 ' + location.href.slice(0, 90) + '）');
      await sleep(2500);
      return true;
    }
    clickable(btn);
    if (note) note('已打开账户详情');
    let ok = await waitFor(() => (/\/accounts\/details(\/|\?|$)/.test(location.href) ? true : null), 9000);
    if (!ok) {
      /* 有时第一次点击被前一个浮层吃掉，再点一次 */
      const again = findByText(rowById(String(actId || '')) || document, /查看详情|查看详细资料|View details/i)[0];
      if (again) { clickable(again); if (note) note('第一次没跳转，又点了一次「查看详情」'); }
      ok = await waitFor(() => (/\/accounts\/details(\/|\?|$)/.test(location.href) ? true : null), 12000);
    }
    if (!ok) throw fail('点了「查看详情」但没进到账户详情页（当前 ' + location.href.slice(0, 90) + '）');
    await sleep(1500);
    return true;
  }

  /* 这一层里除了 tail 还有别的卡号 → 说明它是多张卡共用的容器。
     两张卡同挂在一个「支付方式」面板里时，那个面板的文字同时有「默认」和两张卡号，
     上爬进去就会把两张都判成默认卡（codex 复核实测：两张卡都 isDefault=true，
     然后 setDefaultCard('9999') 直接返回 true、一次都没点，说「已经是默认卡了」）。 */
  function hasOtherTail(el, tail) {
    const t = norm(el.textContent);
    const all = t.match(/[·•*]{2,}\s*\d{4}/g) || [];
    return all.some((s) => s.replace(/\D/g, '').slice(-4) !== tail);
  }

  /* 详情页 B/C 都有「支付方式」，C 另有「付款方式」「自动支付」。只能精确找前者；
     不绑 class 名，兼容语义标题及普通 div/span 标题。
     真站实测（1900000000000013）：页面没有 <main>，左侧导航里也有一个「支付方式」
     （<NAV> 内 role=listitem，y≈741），不排除导航就永远命中两个标题 → 判 unknown。
     所以：先按语义排除导航/弹窗/按钮，再对每个候选各爬一次区块，
     只有「唯一一个能爬出确定边界」时才采用——这样既不选第一个，也不被导航干扰。 */
  const NAV_SCOPE = 'nav,[role="navigation"],[role="menu"],[role="tablist"],[role="menubar"],[role="listbox"]';
  const SEC_TITLE_RE = /^(?:支付方式|Payment methods)$/i;
  /* 相邻区块的标题：爬到同时包住它们的那层就已经越界了 */
  const SEC_NEIGHBOR_RE = /^(?:付款方式|自动支付|未结余额|企业信息|支付活动|Payment activity|Business info|Amount due|Automatic payment|Payment method)$/i;

  function sectionCandidates(main) {
    return Array.from(main.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],div,span')).filter(function (el) {
      if (!visible(el)) return false;
      if (!SEC_TITLE_RE.test(norm(el.textContent))) return false;
      if (el.closest('button,[role="button"],[role="dialog"],[role="alertdialog"]')) return false;
      /* 导航栏里的同名菜单项不是区块标题 */
      if (el.closest(NAV_SCOPE)) return false;
      /* 只认叶子标题，父节点不算（父的 textContent 恰好等于同串时也一样） */
      if (Array.from(el.children).some(function (c) { return SEC_TITLE_RE.test(norm(c.textContent)); })) return false;
      return true;
    });
  }

  /* 从一个标题往上爬，找出「刚好只包住这一块」的容器。爬不出来返回 null。 */
  function climbSection(title, main) {
    let box = title.parentElement;
    while (box && box !== main && box !== document.body) {
      const headings = Array.from(box.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).filter(visible);
      /* 普通 div/span 标题也算边界，不能爬到相邻付款区块的共同祖先。
         自己这个标题不算越界，否则每层都会被自己判死。 */
      const crossed = Array.from(box.querySelectorAll('div,span,h1,h2,h3,h4,h5,h6,[role="heading"]')).some(function (el) {
        if (el === title || title.contains(el) || el.contains(title)) return false;
        return visible(el) && SEC_NEIGHBOR_RE.test(norm(el.textContent));
      });
      if (headings.length > 1 || crossed) return null;
      if (box.matches('section,[role="region"]')) return box;
      if (/你尚未添加任何支付方式|You haven.t added any payment methods|[·•*]{2,}\s*\d{4}|PayPal|账户余额|余额支付|Account balance/i.test(cellText(box))) return box;
      box = box.parentElement;
    }
    return null; // 只有标题/按钮而找不到独立区块时，不能用整页代替。
  }

  function paymentMethodsSection() {
    const main = document.querySelector('main,[role="main"]') || document.body;
    const titles = sectionCandidates(main);
    if (!titles.length) return null; // 标题没出现：页面还没渲染完或结构变了，不能当没卡。
    const boxes = [];
    titles.forEach(function (t) {
      const b = climbSection(t, main);
      if (b && boxes.indexOf(b) < 0) boxes.push(b);
    });
    /* 两个候选爬到同一个容器 = 同一个区块（父标题重复），照用；
       爬到两个不同容器 = 页面上真有两块「支付方式」，分不清是哪个，不猜。 */
    if (boxes.length !== 1) return null;
    return boxes[0];
  }

  function detailMethodState() {
    const section = paymentMethodsSection();
    if (!section) return 'unknown'; // 标题没出现或范围含糊，不能把没读到卡当没卡。
    const busy = [section].concat(Array.from(section.querySelectorAll('[aria-busy="true"],[role="progressbar"]')));
    if (busy.some(function (el) { return visible(el) && (el.getAttribute('aria-busy') === 'true' || el.getAttribute('role') === 'progressbar'); })) return 'unknown'; // 加载中可能残留上一户的空状态。
    const texts = Array.from(section.querySelectorAll('div,span,p')).filter(visible).map(cellText);
    const empty = texts.some(function (t) { return /^(?:你尚未添加任何支付方式[。.]?|You haven.t added any payment methods[。.]?)$/i.test(t); });
    const bound = cardEntries(section).length > 0 || texts.some(function (t) { return /^(?:PayPal|账户余额|余额支付|Account balance)$/i.test(t); });
    if (empty && bound) return 'unknown'; // 明确空状态与条目矛盾，等待渲染收敛。
    if (bound) return 'bound'; // 不要求默认/到期日：非默认卡也是已存在的付款方式。
    if (empty) return 'unbound'; // B 的完整空状态才是没卡证据，单独的添加按钮不算。
    return 'unknown'; // 空容器、只有按钮、未识别的付款方式均不得进入未绑卡名单。
  }

  /* 现有卡：尾号 + 是否默认。详情判定显式传区块，列表旧调用仍可读当前页面。 */
  function cardEntries(root = document) {
    const out = [];
    if (!root) return out; // 区块未识别时不能退为全页，自动支付说明也含尾号。
    const textOf = function (el) {
      if (root === document) return norm(el.textContent); // 保留列表/默认卡操作的既有读取契约。
      /* 详情判定不能带上隐藏旧条目；祖先隐藏时子节点也不算证据。
         只过滤候选自身还不够，父容器的 textContent 同样会夹进隐藏卡。 */
      for (let node = el; node && node !== root; node = node.parentElement) {
        if (!visible(node)) return '';
      }
      return cellText(el);
    };
    const seen = {};
    const leaves = Array.from(root.querySelectorAll('div,span')).filter((e) => {
      if (!visible(e) || !/[·•*]{2,}\s*\d{4}/.test(textOf(e))) return false;
      /* 含两个以上不同卡号的层是「卡片列表」，不是某一张卡 —— 它的文字不能当任何一张卡的证据。
         不排掉它的话，列表容器会先被命中，然后凭「默认」把列表里第一张卡判成默认卡
         （codex 复核实测：两张卡都 isDefault=true）。 */
      const tails = (textOf(e).match(/[·•*]{2,}\s*\d{4}/g) || []).map(
        (s) => s.replace(/\D/g, '').slice(-4)
      );
      return new Set(tails).size <= 1;
    });
    leaves.forEach((e) => {
      const t = textOf(e);
      const m = t.match(/[·•*]{2,}\s*(\d{4})/);
      if (!m) return;
      const tail = m[1];
      let box = e;
      for (let i = 0; i < 5 && box.parentElement; i++) {
        const up = box.parentElement;
        /* 别爬到整页：卡片结构浅的时候 body 的文字里有别的卡的「默认」，
           会把这第一张卡也判成默认卡。 */
        if (!up || up === root || up === document.body || up === document.documentElement) break;
        /* 也别进共享容器：那一层里有别的卡号，它的文字不能当这张卡的证据 */
        if (hasOtherTail(up, tail)) break;
        box = up;
        if (/默认|到期日|Set as default|Default/i.test(box.textContent || '')) break;
      }
      const bt = textOf(box);
      const rec = { tail: tail, text: t, isDefault: /默认|default/i.test(bt), box: box };
      if (seen[tail]) {
        /* 同一个尾号被多个容器命中时，保留信息更全的那个（带「默认」的） */
        const old = out[seen[tail] - 1];
        if (!old.isDefault && rec.isDefault) out[seen[tail] - 1] = rec;
        return;
      }
      seen[tail] = out.length + 1;
      out.push(rec);
    });
    return out;
  }

  function unpaidBalance() {
    /* 详情页永远写着「当你的应付余额达到…」这种说明文字，不能按关键词直接判。
       只认两种硬信号：① 弹出的框里带「支付/Pay」按钮 ② 未结余额是个大于 0 的数 */
    const d = Array.from(document.querySelectorAll('[role="dialog"]')).filter(visible).pop();
    if (d) {
      const dt = norm(d.textContent);
      /* 按钮要「去支付 / 立即支付 / Pay now」这种明确的行动词。
         「支付设置」「支付方式」也是按钮，但它们在账单页是常态，不是欠款信号。 */
      const hasPay = Array.from(d.querySelectorAll('[role="button"]')).some(
        (b) => /^(?:去|立即)?支付$|^Pay(?: now)?$/i.test(norm(b.innerText))
      );
      /* 正文关键词也收紧：「应付」「余额」在说明句里到处都是，
         只认「未支付 / 欠款 / 待支付 / balance due」这种明确的欠款说法。 */
      if (hasPay && /未支付|欠款|待支付|balance due/i.test(dt)) return d;
    }
    const t = norm(document.body.textContent);
    /* 「应付余额」要排除条件句：详情页永远挂着
       「当你的应付余额达到 100 美元时，我们会自动扣款」——
       那不是欠款，是说明。原来的正则会从这句里抓出 100，把一个干净的户判成有欠款。
       「累积达到」「应付余额：达到」也是同一句的变体，前缀都要让过去。
       真正的欠款写法是「未结余额 12.34」「未支付余额 12.34」「应付余额 12.34」。 */
    const m = t.match(/未结余额[^\d]{0,8}([\d.,]+)/)
      || t.match(/未支付余额[^\d]{0,8}([\d.,]+)/)
      || t.match(/应付余额(?![\s：:，,]{0,4}(?:累积|累计|达到|超过|低于|高于|不足))[^\d]{0,8}([\d.,]+)/);
    if (m) {
      const n = Number(String(m[1]).replace(/[^\d.]/g, ''));
      if (n > 0) return true;
    }
    return null;
  }

  async function setDefaultCard(tail, note) {
    const before = cardEntries();
    const hit = before.find((c) => c.tail === tail);
    if (!hit) { note('⚠ 页面上找不到尾号 ' + tail + ' 的新卡（可能还没刷新出来），默认卡没动'); return false; }
    if (hit.isDefault) { note('尾号 ' + tail + ' 已经是默认卡了'); return true; }
    /* 整页兜底要排除别的卡的「更多选项」——
       否则目标卡还没渲染出菜单时，会点开别人那张卡的菜单，
       接着「设为默认」就设到别人头上（codex 复核实测点了 [more-1111, item-1111]）。
       这里用 o.box.contains(el) 而不是「o.box !== el && contains」：有的卡把整个容器
       做成按钮，容器自身就带「更多选项」文字，findByText 会直接返回容器本身 ——
       留着 o.box !== el 正好把它放过去，照样误点（codex 第二轮实测）。 */
    const others = before.filter((c) => c.tail !== tail && c.box);
    const inOther = (el) => others.some((o) => o.box.contains && o.box.contains(el));
    const more = findByText(hit.box, /更多选项|More options/i)[0]
      || findByText(document, /更多选项|More options/i).filter((el) => !inOther(el))[0];
    if (!more) { note('⚠ 没找到这张卡的「更多选项」，默认卡没动'); return false; }
    clickable(more);
    await sleep(700);
    const item = await waitFor(() => findByText(document, /设为默认|设为预设|Set as default/i)[0], 3500);
    if (!item) {
      note('⚠ 这张卡的菜单里没有「设为默认」（只有一张卡时通常本来就算默认）');
      const close = findByText(document, /^取消$|^关闭$/i)[0];
      if (close) clickable(close);
      return false;
    }
    clickable(item);
    /* 有的户页面更新慢（实测 1.6 秒才变），一次性等固定时长会把成功当失败，
       用户再点一次就绑两张卡。改成有上限轮询。 */
    const after = await waitFor(() => {
      const c = cardEntries().find((x) => x.tail === tail);
      return c && c.isDefault ? c : null;
    }, 3000);
    if (after) { note('已把尾号 ' + tail + ' 设为默认卡'); return true; }
    note('⚠ 点了「设为默认」，但页面上没看到默认标记变成这张卡，请手工确认');
    return false;
  }

  /* ---------- 绑一张卡 ---------- */
  async function bindCard(opts) {
    const o = { region: '中国香港', currency: '美元', ...(opts || {}) };
    billCardTouched = false;
    const log = [];
    const note = (s) => {
      log.push(s);
      try { window.__billLog = log; } catch (e) { /* 忽略 */ }
      /* 调试用轨迹：只有页面里显式打开了 __billTraceOn 才写，平时一条都不留 */
      try {
        if (sessionStorage.getItem('__billTraceOn') === '1') {
          sessionStorage.setItem('__billTrace', (sessionStorage.getItem('__billTrace') || '') + s + '\n');
        }
      } catch (e) { /* 忽略 */ }
    };
    let verifyPending = false;
    let submitted = false;
    let outcome = null;
    let failure = null;
    const execute = async () => {
      const skipResult = () => ({
        ok: true,
        skipped: true,
        reason: '改地区/货币/时区会要求新建广告账户（旧户会被关闭），已点取消并跳过',
        log: log,
      });
      const card = o.card || {};
      if (!card.number || !card.expiry || !card.cvv) throw new Error('卡信息不完整（要 卡号 / 有效期 MM/YY / CVV）');

      /* 先看这个户是不是已经有同一张卡（按尾号认）：有就别重复加，
         没有但已经有别的卡，就走详情页加卡，加完把新卡设成默认。 */
      const targetTail = String(card.number).replace(/\s/g, '').slice(-4);
      const tailsIn = (txt) => (String(txt || '').match(/[·•*]{2,}\s*\d{4}/g) || []).map((s) => s.replace(/\D/g, '').slice(-4));
      let row = rowById(String(o.actId || ''));
      const onDetailsPage = /\/accounts\/details(\/|\?|$)/.test(location.href);
      if (!row && !onDetailsPage) {
        /* 列表正在重渲染（翻页、刷新、上一户关窗后重排）时会短暂读不到行，
           先等一下再看一次，别把「还没画好」当成「这户不在这一页」。 */
        await sleep(1200);
        row = rowById(String(o.actId || ''));
      }
      if (!row && !onDetailsPage) {
        /* 一次只渲 20 行，这一户很可能在下面还没加载出来——滚下去找，别直接判没有。 */
        note && note('这一屏没有 ' + o.actId + '，往下滚着找');
        row = await locateRow(o.actId);
      }
      const listed = accountRows();
      if (stoppedBillingRow(row) || listed.some(a => a.id === String(o.actId || '').replace(/^act_/, '') && a.disabled)) {
        return { ok: true, skipped: true, reason: '账户已停用，未提交', log };
      }
      if (!row && !onDetailsPage) {
        throw new Error('整张表滚到底也没找到这一户：' + o.actId + '（这一下读到 ' + listed.length + ' 行）；确认这个户在当前广告账户库里再重试');
      }

      /* 上一户没用完的弹窗会盖住整页，新弹窗再叠上来就点不动了。开工前必须清干净。 */
      const cleared = await clearDialogs(note);
      if (!cleared.ok) {
        return {
          ok: false,
          reason: '上一户的弹窗没关掉（' + (cleared.pending || []).join(' / ') +
            '），先手动关掉再继续，别叠着绑',
          log,
        };
      }

      /* 批次快照：这一户开工时页面上有哪些卡。结束时拿它对比，
         多出来的那张才算「这次新加上的」——不靠成功提示、也不靠尾号满页乱搜，
         免得批到第 5 户的时候把上一户的卡当成这一户的结果。 */
      const snap0 = {
        tails: (row ? tailsIn(row.textContent) : []).slice(),
        url: location.href,
        at: Date.now(),
      };

      /* 上一次中途停下时可能还挂着卡表单，先关掉（不提交）。
         真站「添加支付信息」那层没有 role="dialog"，所以必须走 dialogEl() 的文案兜底；
         只查 [role="dialog"] 会漏掉它，下一户就接着用上一户的向导填卡（绑错户）。 */
      {
        const stray = dialogEl();
        if (stray && findInputByPlaceholder(/卡号|card\s*number/i)) {
          const x = Array.from(stray.querySelectorAll('[role="button"]')).find((b) => /关闭|Close|取消|Cancel/i.test(b.getAttribute('aria-label') || norm(b.innerText)));
          if (x) clickable(x);
          else {
            const cancel = findByText(stray, /^取消$|^关闭$|^Cancel$/i)[0];
            if (cancel) clickable(cancel);
          }
          note('上一次留下的卡表单已关掉');
          await sleep(900);
        }
      }

      /* 行上就有「添加支付方式」→ 直接在这一页把卡绑上（用户也就这么手动点的）。
         只有这行没有这个按钮（已有卡的户，行上是「查看详情」）时，才进详情页核对卡片与默认卡。 */
      const rowHasAdd = !!(row && findByText(row, /添加支付方式|添加付款方式|Add payment method/i)[0]);
      let viaDetails = o.listFlow === true ? false : !rowHasAdd;
      let existingTails = row ? tailsIn(row.textContent) : [];
      if (existingTails.indexOf(targetTail) >= 0) {
        return { ok: true, skipped: true, reason: '这个户已经有尾号 ' + targetTail + ' 的卡，不重复添加', log: log };
      }

      let addBtn = null;
      let detailProfileVerified = false;
      if (viaDetails) {
        /* 列表页的「添加支付方式」弹窗不带账户身份，实测会把卡加到一个户上（绑错）。
           所以默认先打开这个户自己的详情页（URL 带 asset_id），在详情页上核对再绑。 */
        await (async () => {
          if (/\/accounts\/details(\/|\?|$)/.test(location.href)) return;
          await openDetails(o.actId, note);
        })();
        const here = norm(document.body.innerText || '');
        /* actId 有可能带 act_ 前缀（rowById 就是两边都认的），核页面上有没有这个户时
           用的也是剥过的那一段 —— 否则「act_123456」在页面文字里永远搜不到，
           每个详情页的户都会被判成「看不到账户」白跳一次。 */
        const actBare = String(o.actId || '').replace(/^act_/, '');
        if (location.href.indexOf(actBare) < 0 && here.indexOf(actBare) < 0) {
          throw fail('打开的页面看不到账户 ' + o.actId + '，先停下（避免把卡绑到别的户上）');
        }
        const cards = cardEntries();
        existingTails = cards.map((c) => c.tail);
        /* 开工快照换成详情页这一户的卡：列表行里的尾号可能只显示前两张，
           而收尾读的是 cardEntries() —— 两边范围不一致就会把上一户的卡算成新增 */
        snap0.tails = existingTails.slice();
        snap0.scope = 'details';
        note('这个户已有 ' + cards.length + ' 张卡' + (cards.length ? '：' + cards.map((c) => '尾号 ' + c.tail + (c.isDefault ? '（默认）' : '')).join('、') : ''));
        if (existingTails.indexOf(targetTail) >= 0) {
          return { ok: true, skipped: true, reason: '这个户已经有尾号 ' + targetTail + ' 的卡，不重复添加', log: log };
        }
        if (unpaidBalance()) {
          return { ok: true, skipped: true, reason: '这个户有未支付余额，要先付清才能加卡/设默认卡', log: log };
        }
        /* 这一户的营业地点/货币对不上就会卡在发卡地校验：先在「企业信息」里改成 中国香港 / 美元。
           改不成就不加卡——原地区硬绑要么被发卡地校验拦，要么把卡挂到错的地区去。 */
        const biz = await fixBusinessInfo(o, note);
        if (biz && biz.ok === false) {
          return {
            ok: true,
            skipped: true,
            reason: '营业地点没能改成 ' + (o.region || '中国香港') + ' / ' + (o.currency || '美元') + '（' + (biz.reason || '原因不明') + '），这个户先跳过，不拿原地区硬绑',
            log: log
          };
        }
        detailProfileVerified = biz && biz.ok && biz.reason !== 'unverified';
        addBtn = findByText(document, /添加支付方式|添加付款方式|Add payment method/i)[0];
        if (!addBtn) throw fail('详情页上也找不到「添加支付方式」');
      } else {
        addBtn = findByText(row, /添加支付方式|添加付款方式|Add payment method/i)[0];
        if (!addBtn) throw fail('账户列表这一行上没有「添加支付方式」');
      }
      clickable(addBtn);
      note('已点开添加支付方式');

      /* 第 1 步：营业地点与货币 + 时区。等弹窗自己把数据加载完再动，否则点开了列表也是空的。
         原来的写法只等「没有百分比」——弹窗刚出来还没渲染百分比时恒真，等于没等。
         先等弹窗本体出现，再给它一点时间把进度条画出来，最后等进度条消失。 */
      await waitFor(() => !!dialogEl(), 8000);
      await sleep(300);
      await waitFor(() => !Array.from(document.querySelectorAll('[role="progressbar"]'))
        .some((e) => visible(e) && /\d{1,3}\s*%/.test(norm(e.textContent).slice(0, 12))), 6000);
      await sleep(400);

      /* 真站弹窗有两种开场：
         a) 新户 → 向导第一屏「选择所在地和货币」（带时区）
         b) 已经设过营业地点的户 → 摘要页「营业地点和货币 中国香港, 美元 USD 编辑」
         摘要页也能点「编辑」回去改，绑卡成功之前这几项都还是可改的。 */
      const detectStage = () => {
        const d = dialogEl();
        if (!d) return null;
        const t = norm(d.innerText);
        if (PROFILE_WIZARD_RE.test(t)) return { mode: 'wizard', d };
        if (PROFILE_SUMMARY_RE.test(t)) return { mode: 'summary', d };
        if (findInputByPlaceholder(/卡号|card\s*number/i) || (ADD_PAYMENT_RE.test(t)
          && findByText(d, /^下一页$|^继续$|^Next$|^Continue$/i).length)) return { mode: 'payment', d };
        return null;
      };
      let stage = await waitFor(detectStage, 12000);
      if (!stage && !dialogEl() && !anyDialogLeft()) {
        note('尚未打开支付弹窗，再点一次');
        if (addBtn.isConnected) clickable(addBtn);
        stage = await waitFor(detectStage, 8000);
      }
      if (stage) log.push('（弹窗识别：' + stage.mode + '）');
      else log.push('（没识别到弹窗）');
      if (!stage) throw fail('弹窗没出来（既没有「选择所在地和货币」也没有「营业地点和货币」）');
      await sleep(400);

      /* 有的户早就定过营业地点/货币，点「添加支付方式」直接进「选支付方式类型」这一屏，
         上面根本没有地区 / 货币 / 时区控件。这时候 hard 核对必然读不到，
         不能把「这一屏没有」当成「没对上」把整个户扔掉 —— 直接往下翻到卡表单。 */
      const profileCtl = controlForLabel(REGION_LABEL) || controlForLabel(CURRENCY_LABEL) || controlForLabel(TIMEZONE_LABEL);
      const profileAbsent = !profileCtl && stage.mode !== 'wizard' && !PROFILE_SUMMARY_RE.test(norm(stage.d.innerText));
      if (profileAbsent) {
        note('这一屏没有地区 / 货币 / 时区（这户已经设过），直接往下填卡');
      } else if (stage.mode !== 'wizard' && !detailProfileVerified && !tripleOk(o, true).ok) {
        const edit = findByText(stage.d, /^编辑$|^Edit$/i)[0];
        if (!edit) throw fail('当前支付弹窗没确认地区、货币和时区，也找不到「编辑」入口');
        note('摘要未确认全部设置，打开「编辑」核对地区 / 货币 / 时区');
        clickable(edit);
        stage = await waitFor(() => {
          const next = detectStage();
          return next && next.mode === 'wizard' ? next : null;
        }, 8000);
        if (!stage) throw fail('点了「编辑」但没进到地区 / 货币 / 时区设置页');
      }
      if (stage.mode === 'wizard') {
        const start = log.length;
        const setOk = await setRegionCurrencyTz(o, note);
        if (await cancelNewAccountWarn(note)) return skipResult();
        if (!setOk) {
          const detail = log.slice(start).find((line) => line.startsWith('⚠ '));
          throw fail((detail ? detail.slice(2) : '地区 / 货币 / 时区核对失败') + '；未提交');
        }
      }
      await sleep(300);

      /* 往后翻：真站点了「下一页」要转几秒，转完可能还有一屏「添加支付方式」要再点一次，
         所以这里循环点，直到卡表单出现。中途如果冒出「更新货币和时区要求新建广告账户」的确认框，
         就点「取消」并把这个户标成跳过（那种户继续下去会被重建，旧户直接停掉）。 */
      let gotCard = false;
      let clickedPay = false;
      for (let round = 0; round < 7 && !gotCard; round++) {
        if (findInputByPlaceholder(/卡号|card\s*number/i)) { gotCard = true; break; }
        if (await cancelNewAccountWarn(note)) return skipResult();

        const dNow = dialogEl();
        const textNow = dNow ? norm(dNow.innerText) : '';

        /* 「如果货币是 X，请选择国家：Y」这类校验：说明这个户的地区和货币本身对不上。
           按用户定的口径（中国香港 + 美元）重设一次；设不动就取消退出，不自行换成别的国家。 */
        if (/请选择国家[:：]/.test(textNow) && !findInputByPlaceholder(/卡号|card\s*number/i)) {
          note('页面提示地区和货币对不上，按设定值（' + region + ' / ' + currency + '）重设，不改成别的国家');
          const fixed = await setRegionCurrencyTz(o, note);
          if (!fixed) return skipResult();
          if (await cancelNewAccountWarn(note)) return skipResult();
          await sleep(600);
        }
        /* 「业务和税务信息」是可选步骤（用户实测：不填也能绑上卡）。遇到就点「下一页」走过去，
           绝不往里面填任何公司资料。 */
        if (/公司注册名称|业务和税务信息|上传你的公司注册文件|公司注册文件/.test(textNow)) {
          const dTax = dialogEl() || document;
          const go = findByText(dTax, /^下一页$|^下一步$|^继续$|^跳过$|^Skip$|^Next$/)[0];
          if (!go) {
            note('这一屏是「业务和税务信息」，但找不到「下一页」');
            return { ok: true, skipped: true, reason: '停在「业务和税务信息」，没找到「下一页」', log: log };
          }
          clickable(go);
          note('「业务和税务信息」是可选，直接点「下一页」跳过（不填公司资料）');
          await sleep(2000);
          continue;
        }

        /* 支付方式那一屏：先把「借记卡或信用卡」选上 */
        if (!clickedPay && findByText(dialogEl() || document, /添加支付方式/i)[0]) {
          const radio = findByText(dialogEl() || document, /借记卡或信用卡|Credit or debit card/i)[0];
          if (radio) {
            clickable(radio.closest('label,[role="radio"],div') || radio);
            note('已选「借记卡或信用卡」');
          }
          clickedPay = true;
          await sleep(300);
        }

        const next = await waitFor(() => {
          const b = findByText(dialogEl() || document, /^下一页$|^Next$/i)[0];
          if (!b) return null;
          return (b.disabled || b.getAttribute('aria-disabled') === 'true') ? null : b;
        }, round === 0 ? 20000 : 10000);
        if (!next) break;
        clickable(next);
        note(round === 0 ? '营业地点那一屏 → 下一页' : '页面还在加载，再点一次「下一页」（第 ' + (round + 1) + ' 次）');

        const after = await waitFor(() => {
          if (findInputByPlaceholder(/卡号|card\s*number/i)) return 'card';
          if (newAccountWarn()) return 'warn';
          return null;
        }, 7000);
        if (after === 'warn') {
          if (await cancelNewAccountWarn(note)) return skipResult();
        }
        if (after === 'card') gotCard = true;
      }
      if (!gotCard) throw fail('点了「下一页」但卡表单一直没出来');
      /* 试跑：只验证「地区核对没误拦 + 下一页点得动 + 卡表单出来了」，不填卡、不保存。
         真站上做端到端验收到这一步就够了，再往下就是真的往账户里加卡。 */
      if (o.dryStop) {
        note('试跑：卡表单已出现，到此为止（没填卡、没保存）');
        return { ok: true, dry: true, log: log };
      }

      /* 第 3 步：卡信息 */
      const nameEl = await waitFor(() => findInputByPlaceholder(/持卡人姓名|name\s*on\s*card|first\s*name/i), 12000);
      if (!nameEl) throw fail('第 3 步的卡号表单没出现');
      setInput(nameEl, card.holder || 'Alex Chen');
      const noEl = findInputByPlaceholder(/卡号|card\s*number/i);
      const expEl = findInputByPlaceholder(/MM\/YY|有效期|expir/i);
      const cvvEl = findInputByPlaceholder(/安全码|CVV|security\s*code/i);
      if (!noEl || !expEl || !cvvEl) throw fail('卡号/有效期/安全码输入框没找全');
      setInput(noEl, String(card.number).replace(/\s/g, ''));
      setInput(expEl, card.expiry);
      setInput(cvvEl, card.cvv);
      billCardTouched = true;
      note('已填 ' + mask(card.number));

      await sleep(500);
      /* 试跑：把卡填好但不提交，用来在真实页面验证选择器（真卡号只在用户手上，
         这一步能让流程走到「保存」前面而不产生任何真实绑定） */
      if (o.dryRun) {
        note('试跑模式：卡信息已填好，没有点保存');
        return { ok: true, dryRun: true, log: log };
      }
      const save = await waitFor(() => findByText(document, /^保存$|^Save$/i)[0], 6000);
      if (!save) throw fail('找不到「保存」');
      clickable(save);
      submitted = true;
      note('已提交保存');

      /* 保存后四种结局：成功提示（要点「完成」）/ 发卡地与营业地点不匹配 / 弹窗直接关掉 / 弹窗还开着报错 */
      const locMismatch = () => {
        const d = Array.from(document.querySelectorAll('[aria-modal="true"],[role="dialog"],[role="alertdialog"]'))
          .filter((x) => visible(x))
          .filter((x) => /无法验证位置|发卡地似乎不在|可能与选定的营业地点不匹配|验证位置/.test(x.innerText || ''))[0];
        return d || null;
      };
      let closedAt = null;
      const done = await waitFor(() => {
        if (locMismatch()) return 'mismatch';
        /* 验证弹窗只证明进入提交后的验证阶段，是否保存仍由当前户的卡条目确认。 */
        const vp = verifyPayDialog();
        if (vp) return { tip: { node: vp.node, text: vp.text, verify: true } };
        const tip = saveSuccessTip(targetTail);
        if (tip) return { tip };
        // The card form can disappear before the success dialog has rendered.
        if (findInputByPlaceholder(/卡号|card\s*number/i)) closedAt = null;
        else if (closedAt === null) closedAt = Date.now();
        else if (Date.now() - closedAt >= 8000) return 'closed';
        return null;
      }, 20000) || (closedAt !== null ? 'closed' : null);
      if (done === 'mismatch') {
        const box = locMismatch();
        const txt = norm(box ? box.innerText : '').slice(0, 80);
        /* 只关掉，不点「更改业务地区」也不点「验证巴西」——那两个都会动用户的设置 */
        const x = box && Array.from(box.querySelectorAll('[role="button"],[aria-label]'))
          .filter((b) => /关闭|Close|取消/i.test((b.getAttribute('aria-label') || '') + ' ' + norm(b.textContent)))[0];
        if (x) clickable(x);
        note('⚠ 页面拦住：「' + txt + '」。这个户的营业地点和这张卡的发卡地对不上，我没有改任何设置，先跳过去');
        return { ok: false, blocked: true, reason: '营业地点与卡片发卡地不匹配（页面要求改地区或做当地验证）', log: log };
      }
      const matchingTip = (tip) => {
        if (!tip) return false;
        if (typeof tip.tailMatches === 'boolean') return tip.tailMatches;
        const tails = [...new Set(Array.from(tip.text.matchAll(/[·•*]{1,6}\s*(\d{4})(?!\d)/g), (m) => m[1]))];
        return tails.length === 1 && tails[0] === targetTail;
      };
      const saveAcknowledged = matchingTip(done && done.tip);
      if (done && done.tip) {
        if (done.tip.verify) {
          verifyPending = true;
          note('已进入提交后的验证阶段；只点 × 关闭，保存结果继续核对当前账户');
        }
        if (!saveAcknowledged) note('⚠ 保存/验证回执尾号与本次卡尾号 ' + targetTail + ' 不匹配或缺失，不当作本次成功回执');
        await dismissSaveSuccess(note, targetTail);
      } else if (done === 'closed') {
        note('卡表单已关闭，等待当前账户的付款方式更新');
      } else {
        throw fail('保存没有成功（弹窗还开着，可能是卡被拒或字段校验没过）');
      }
      /* 成功弹窗关闭后，页面才可能回填付款方式这一列。 */
      const dismissed = await waitFor(() => !saveSuccessTip() && !verifyPayDialog() && !findInputByPlaceholder(/卡号|card\s*number/i), 6000);
      if (!dismissed) {
        return { ok: true, verified: false, reason: '已提交，但支付弹窗仍开着；待核实当前账户是否保存目标卡', log: log };
      }

      /* 收尾对账：这一户开工前的卡 vs 现在的卡，多出来的才算这次加上的。
         前后必须用同一个读取范围：详情路径开工时在这里补读 detailCards，
         收尾也在退回列表之前读同一份——否则退回去以后读到的是整张列表页，
         上一户的卡会被算成「这次新加」（codex 的详情夹具：多报了一张 4531）。 */
      const readCards = () => {
        if (viaDetails) {
          const want = String(o.actId || '').replace(/^act_/, '');
          if (!/\/accounts\/details(?:\/|\?|$)/.test(location.href)
            || new URL(location.href).searchParams.get('asset_id') !== want) return { method: 'unknown', tails: [] };
          const section = paymentMethodsSection();
          if (!section) return { method: 'unknown', tails: [] };
          return { method: detailMethodState(), tails: cardEntries(section).map((c) => c.tail) };
        }
        const current = rowById(String(o.actId || ''));
        if (!current) return { method: 'unknown', tails: [] };
        const payIdx = payColumnIndex(current);
        const cell = payIdx >= 0 ? rowCells(current)[payIdx] : null;
        return {
          method: methodState(current, current.textContent || '', payIdx),
          // 只从付款方式格取目标尾号；表头/范围不明时不能拿整行数字作成功证据。
          tails: cell ? tailsIn(cellText(cell)) : [],
        };
      };
      const reconcileCards = async () => {
        let emptyReads = 0;
        const probe = () => {
          const current = readCards();
          emptyReads = current.method === 'unbound' && !current.tails.length ? emptyReads + 1 : 0;
          return current.method === 'bound' && current.tails.includes(targetTail)
            && !snap0.tails.includes(targetTail) ? 'present' : null;
        };
        // 回执只能缩短首次轮询，不能替代目标户的目标卡。空状态与匹配回执冲突时仍待核实。
        const budget = saveAcknowledged ? 3000 : 10000;
        if (await waitFor(probe, budget)) {
          note('对账：这一户新增尾号 ' + targetTail);
          return 'present';
        }
        for (let i = 0; i < 2; i++) {
          await sleep(1200);
          if (probe()) {
            note('对账：这一户新增尾号 ' + targetTail + '（列表延迟后回填）');
            return 'present';
          }
        }
        if (emptyReads >= 2 && !saveAcknowledged && !verifyPending) {
          note('对账：当前账户持续明确显示无支付方式，没有目标尾号 ' + targetTail);
          return 'absent';
        }
        note('⚠ 当前账户尚未确认新增尾号 ' + targetTail + '，待核实');
        return 'unclear';
      };
      const reconciled = await reconcileCards();
      if (reconciled === 'absent') {
        return { ok: true, verified: false, absent: true, reason: '账单页明确没有目标卡，需要重绑', log: log };
      }
      if (reconciled === 'unclear') {
        return { ok: true, verified: false, reason: '已提交，但账单页未确认新增尾号 ' + targetTail + '，待核实', log: log };
      }

      /* 确认是当前账户新增的卡之后，才执行详情页收尾。 */
      if (viaDetails) {
        await sleep(1500);
        if (unpaidBalance()) {
          note('⚠ 这个户有未支付余额，默认卡没改（要先付清才能设默认）');
        } else {
          await setDefaultCard(targetTail, note);
        }
      } else {
        note('这个户原来没有卡，新卡就是默认卡');
      }
      return { ok: true, verified: true, log: log };
    };
    try {
      outcome = await execute();
      return outcome;
    } catch (e) {
      failure = e;
      e.log = log;
      throw e;
    } finally {
      // 所有返回/异常统一退场；对账必须已在原账户范围内完成，收尾错误不覆盖保存结果。
      let cleanupFailed = false;
      try {
        if (submitted && !verifyPending && verifyPayDialog()) {
          verifyPending = true;
          note('已进入提交后的验证阶段；收尾只点 × 关闭');
        }
        const cleared = await clearDialogs(note);
        const remaining = dialogEl();
        // dialogEl 的文案兜底也可能认到列表里的「添加支付方式」入口；只有向导/表单才关闭。
        if (remaining && (anyDialogLeft() || findInputByPlaceholder(/卡号|card\s*number/i)
          || PROFILE_WIZARD_RE.test(norm(remaining.innerText)) || PROFILE_SUMMARY_RE.test(norm(remaining.innerText))
          || findByText(remaining, /^下一页$|^下一步$|^继续$|^保存$|^Next$|^Continue$|^Save$/i).length)) {
          if (!(await closeDialog())) cleanupFailed = true;
        }
        if (!cleared.ok && anyDialogLeft()) cleanupFailed = true;
      } catch (e) {
        cleanupFailed = true;
        note('⚠ 弹窗收尾异常：' + e.message);
      }
      // 关闭弹窗失败也必须尝试返回，不能让前一个异常截断列表恢复。
      try {
        if (!(await ensureListPage(note))) {
          cleanupFailed = true;
          note('⚠ 未能确认返回账户列表，下一户开始前需恢复页面');
        }
      } catch (e) {
        cleanupFailed = true;
        note('⚠ 返回账户列表异常：' + e.message);
      }
      const target = outcome || failure;
      if (target) {
        if (verifyPending) target.verifyPending = true;
        if (cleanupFailed) target.cleanupFailed = true;
      }
    }
  }

  let bindingTask = null;
  /* 这一户的卡到底有没有真填进页面。前端靠它决定「这张卡算不算用掉」：
     页面根本没走到填卡那一步（比如上一户的弹窗没关掉、这一户不在本页），
     不能把卡记成用掉，否则 100 张卡会被 30 个失败户白吃掉。 */
  let billCardTouched = false;
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.__m !== 'm06b') return undefined;
    const run = async function () {
      switch (msg.type) {
        case 'ping': return { ok: true, accounts: accountRows().length, url: location.href };
        /* 「从当前页读账户」就只读这一屏：老大要的是快，不是把整张表滚一遍。
           滚动区外的户，绑卡时 locateRow 会自己滚下去找。 */
        case 'listAccounts': return { accounts: accountRows() };
        case 'cardTails': {
          /* 绑完卡之后页面可能停在账户详情页，或者上一户的弹窗还盖在上面。
             这时候直接读，拿到的是别的页面的行 —— popup 那边的「核对」会因此判错。
             所以读数之前先关弹窗、退回列表。两件都不成也照样读，别把查询搞成会失败的。 */
          try { await clearDialogs(null); } catch (e) {}
          try { await ensureListPage(null); } catch (e) {}
          /* 全量：列表一次只画一屏，不滚下去就只看到 20 个尾号 */
          const accounts = await collectRows();
          const tails = new Map();
          accounts.forEach((a) => { if (a.tail) tails.set(a.tail, (tails.get(a.tail) || 0) + 1); });
          return {
            rows: accounts.length,
            tails: Array.from(tails.entries()).map(([tail, count]) => ({ tail: tail, count: count })),
            accounts: accounts,
            url: location.href,
          };
        }
        /* 核对单户：只滚到它为止，比全量收集快 */
        case 'findAccount': {
          const want = String(msg.actId || '').replace(/^act_/, '');
          try { await clearDialogs(null); } catch (e) {}
          try { await ensureListPage(null); } catch (e) {}
          const row = await locateRow(want);
          if (!row) return { found: false, url: location.href };
          const hit = accountRows().filter((a) => a.id === want)[0] || null;
          return { found: !!hit, account: hit, url: location.href };
        }
        /* 每户开工前先清场：上一户的弹窗不关掉，新弹窗会叠在上面点不动 */
        case 'clearDialogs': {
          const r = await clearDialogs(null);
          return { ok: r.ok !== false, closed: !!r.closed, pending: r.pending || [] };
        }
        case 'bindCard': {
          /* 账户列表页（manage/accounts）也能注入，但那一页的「添加支付方式」弹窗不带账户身份，
             实测会把卡绑到另一个户上。所以只允许在账单页真的绑。 */
          /* 现算，不用模块级常量：这段监听器会被单独截出来跑测试，外部常量不在作用域里 */
        if (!/billing_hub/i.test(String((location && location.pathname) || ''))) {
          return { ok: false, code: 'NOT_HUB', reason: '当前页只能读账户；真要绑卡，点插件上的「打开账单页」走账单页那条路' };
        }
          if (bindingTask) return { ok: false, code: 'BUSY', reason: '账单页仍在处理上一笔绑卡，请等页面任务结束' };
          bindingTask = Promise.resolve().then(() => bindCard(msg)).then(
            (r) => Object.assign({}, r, { cardTouched: billCardTouched }),
            (e) => { try { e.cardTouched = billCardTouched; } catch (x) { /* 忽略 */ } throw e; },
          );
          try { return await bindingTask; }
          finally { bindingTask = null; }
        }
        default: return { error: '未知指令：' + msg.type };
      }
    };
    run().then((r) => sendResponse({ ok: !(r && r.ok === false), result: r, cardTouched: billCardTouched,
      error: r && r.ok === false ? (r.reason || r.error || '页面操作未成功') : undefined }))
      .catch((e) => sendResponse({ ok: false, error: e.message, cardTouched: billCardTouched,
        ...(e.verifyPending ? { verifyPending: true } : {}),
        ...(e.cleanupFailed ? { cleanupFailed: true } : {}), log: e.log || [] }));
    return true;
  });
})();
