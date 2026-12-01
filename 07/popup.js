// 07 · 批量绑卡（独立页签，页面侧逻辑在 06/billing.js）
//
// 卡信息只在本页内存里过一遍：不写 chrome.storage、不进日志（只打尾号）、绑完清空。
(() => {
  const $ = (id) => document.getElementById(id);

  const BILLING_URLS = [
    'https://adsmanager.facebook.com/adsmanager/billing_hub/*',
    'https://business.facebook.com/billing_hub/*',
    'https://business.facebook.com/latest/billing_hub/*',
    'https://www.facebook.com/billing_hub/*',
    'https://www.facebook.com/adsmanager/billing_hub/*',
  ];

  const HOLDERS = ['Alex Chen', 'Chris Wang', 'Jordan Lee', 'Taylor Kim', 'Sam Liu'];
  let abortFlag = false;
  let stopBillingWait = null;
  let pendingBillingWrite = null;
  const results = [];

  /* ---------------- 时区：全量 IANA，按 UTC 偏移分组，每组两个城市 ---------------- */
  const TZ_PRIORITY = [
    'Asia/Hong_Kong', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Seoul', 'Asia/Shanghai', 'Asia/Taipei',
    'Asia/Bangkok', 'Asia/Jakarta', 'Asia/Manila', 'Asia/Ho_Chi_Minh', 'Asia/Calcutta', 'Asia/Kolkata', 'Asia/Dhaka',
    'Asia/Karachi', 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Tehran', 'Asia/Kathmandu', 'Asia/Yangon',
    'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Europe/Rome', 'Europe/Moscow',
    'Europe/Istanbul', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Lisbon', 'Atlantic/Azores',
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto',
    'America/Vancouver', 'America/Mexico_City', 'America/Bogota', 'America/Lima', 'America/Santiago',
    'America/Sao_Paulo', 'America/Argentina/Buenos_Aires', 'America/Caracas', 'America/Halifax',
    'America/Anchorage', 'Pacific/Honolulu', 'Africa/Cairo', 'Africa/Lagos', 'Africa/Nairobi',
    'Africa/Johannesburg', 'Africa/Casablanca', 'Australia/Sydney', 'Australia/Melbourne',
    'Australia/Brisbane', 'Australia/Perth', 'Australia/Adelaide', 'Australia/Darwin',
    'Pacific/Auckland', 'Pacific/Fiji', 'UTC'
  ];

  function tzOffsetOf(tz) {
    try {
      const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
        .formatToParts(new Date()).find((p) => p.type === 'timeZoneName').value;
      const off = name.replace('GMT', '');
      return off && off !== '' ? off : '+00:00';
    } catch (e) {
      return '+00:00';
    }
  }

  function tzCity(tz) {
    const part = String(tz).split('/').pop() || tz;
    return part.replace(/_/g, ' ');
  }

  function offsetRank(off) {
    if (!off) return 0;
    const sign = off.charAt(0) === '-' ? -1 : 1;
    const [h, m] = off.slice(1).split(':').map(Number);
    return sign * (h * 60 + (m || 0));
  }

  /* 全部 IANA 时区 → 按偏移分组 → 每组挑两个城市（优先常用城市，其次字母序） */
  function buildTimeZoneGroups() {
    const all = (typeof Intl.supportedValuesOf === 'function' && Intl.supportedValuesOf('timeZone')) || [];
    const groups = new Map();
    all.forEach((tz) => {
      const off = tzOffsetOf(tz);
      if (!groups.has(off)) groups.set(off, []);
      groups.get(off).push(tz);
    });
    const out = [];
    Array.from(groups.keys()).sort((a, b) => offsetRank(a) - offsetRank(b)).forEach((off) => {
      const zones = groups.get(off).slice();
      const picked = [];
      TZ_PRIORITY.forEach((tz) => {
        if (picked.length < 2 && zones.indexOf(tz) >= 0 && picked.indexOf(tz) < 0) picked.push(tz);
      });
      zones.sort().forEach((tz) => {
        if (picked.length < 2 && picked.indexOf(tz) < 0) picked.push(tz);
      });
      out.push({ offset: off, zones: picked });
    });
    return out;
  }

  const TZ_PRESETS = [
    { tz: 'Asia/Kolkata', text: '新德里 +5.5' },
    { tz: 'America/Sao_Paulo', text: '圣保罗 -3' },
    { tz: 'Asia/Singapore', text: '新加坡 +8' },
    { tz: 'Asia/Karachi', text: '卡拉奇 +5' },
  ];

  const TZ_OFFSET = {
    'Asia/Kolkata': '+05:30',
    'America/Sao_Paulo': '-03:00',
    'Asia/Singapore': '+08:00',
    'Asia/Karachi': '+05:00',
  };

  function fillTzPresets() {
    const sel = $('cardTz');
    if (!sel) return;
    sel.textContent = '';
    TZ_PRESETS.forEach((t) => {
      const o = document.createElement('option');
      o.value = t.tz;
      o.textContent = t.text;
      o.dataset.label = t.text;
      o.dataset.offset = TZ_OFFSET[t.tz] || '+08:00';
      sel.appendChild(o);
    });
    /* 默认 +5.5（新德里）：东南亚/南亚这批户基本都在这条时区上 */
    sel.value = 'Asia/Kolkata';
  }

  function fillTzAll() {
    const sel = $('cardTz');
    if (!sel) return;
    const groups = buildTimeZoneGroups();
    const keep = sel.value;
    sel.textContent = '';
    groups.forEach((g) => {
      const og = document.createElement('optgroup');
      og.label = 'UTC' + g.offset;
      g.zones.forEach((tz) => {
        const o = document.createElement('option');
        o.value = tz;
        o.textContent = tzCity(tz) + ' ' + g.offset.replace(':00', '');
        o.dataset.label = tzCity(tz) + '（GMT' + g.offset + '）';
        o.dataset.offset = g.offset;
        og.appendChild(o);
      });
      sel.appendChild(og);
    });
    const found = sel.querySelector('option[value="' + keep + '"]');
    sel.value = found ? keep : (sel.querySelector('option') ? sel.querySelector('option').value : '');
  }
  async function findBillingTab() {
    const isBilling = (tab) => tab && tab.id && /\/billing_hub(?:[/?#]|$)/i.test(tab.url || '');
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    const attach = async (tab) => {
      try {
        const r = await chrome.tabs.sendMessage(tab.id, { __m: 'm06b', type: 'ping' });
        if (!r || !r.ok) return 0;
        $('whoami').textContent = '已连上账单页 · ' + (r.result.accounts || 0) + ' 个账户行';
        return tab.id;
      } catch (_) { return 0; }
    };
    if (isBilling(active)) {
      const id = await attach(active);
      if (!id) $('whoami').textContent = '当前账单页未就绪，刷新后重试';
      return id;
    }
    const local = (await chrome.tabs.query({ currentWindow: true, url: BILLING_URLS })).filter(isBilling);
    const candidates = local.length ? local : (await chrome.tabs.query({ url: BILLING_URLS })).filter(isBilling);
    if (candidates.length === 1) return await attach(candidates[0]);
    if (candidates.length > 1) { $('whoami').textContent = '有多个账单页，请切到要操作的标签'; return 0; }
    $('whoami').textContent = '等待账单页';
    return 0;
  }

  async function callBilling(payload, pinnedTabId) {
    const once = async (tabId) => {
      if (payload.type === 'bindCard' && pendingBillingWrite) {
        /* 上一笔还没结案就跟它耗一会儿（最多 60 秒），别一上来就把整批判死。
           页面真卡死了，下面还有硬超时兜着。 */
        const prev = pendingBillingWrite;
        await Promise.race([prev.then(() => {}, () => {}), new Promise((r2) => setTimeout(r2, 60000))]);
        if (pendingBillingWrite === prev || pendingBillingWrite) {
          const error = new Error('上一笔绑卡还在页面里跑，这一户没法开始');
          error.billingUncertain = true;
          throw error;
        }
      }
      /* 超时只提示，原页面任务的终态回来前不启动下一户。 */
      const timer = setTimeout(() => hint('页面仍在处理，等待当前操作结束…'), 45000);
      let r, stopWait, hardTimer;
      try {
        const work = chrome.tabs.sendMessage(tabId, Object.assign({ __m: 'm06b' }, payload));
        if (payload.type === 'bindCard') {
          pendingBillingWrite = work;
          const finished = () => { if (pendingBillingWrite === work) pendingBillingWrite = null; };
          work.then(finished, finished);
          const stopped = new Promise((_, reject) => {
            stopWait = () => {
              const error = new Error('已停止等待，当前绑卡结果未知');
              error.billingUncertain = true;
              reject(error);
            };
            stopBillingWait = stopWait;
          });
          /* 硬超时：页面 210 秒还没回话就认栽，把待办位清掉让核对接管。
             没有这一层，一次卡死会顺着 pendingBillingWrite 把后面所有户都堵死。 */
          const HARD_MS = 210000;
          const hardStop = new Promise((_, reject) => {
            hardTimer = setTimeout(() => {
              if (pendingBillingWrite === work) pendingBillingWrite = null;
              const error = new Error('页面 ' + Math.round(HARD_MS / 1000) + ' 秒没回话，这一户结果未知');
              error.billingUncertain = true;
              reject(error);
            }, HARD_MS);
          });
          r = await Promise.race([work, stopped, hardStop]);
        } else r = await work;
      }
      catch (e) { e.billingUncertain = true; throw e; }
      finally { clearTimeout(timer); clearTimeout(hardTimer); if (stopWait && stopBillingWait === stopWait) stopBillingWait = null; }
      if (!r) { const e = new Error('页面没响应，刷新一下账单页再试。'); e.billingUncertain = true; throw e; }
      if (!r.ok || (r.result && r.result.ok === false)) {
        const err = new Error(r.error || (r.result && (r.result.reason || r.result.error)) || '调用失败');
        /* 页面到底有没有把这张卡填进去，要靠它判断这张卡算不算用掉 */
        if (r.cardTouched || (r.result && r.result.cardTouched)) err.cardTouched = true;
        throw err;
      }
      return r.result;
    };
    let id = pinnedTabId || await findBillingTab();
    if (!id) throw new Error('没找到「账单与支付」页面：点上面的「打开账单页」，等它连上再点开始。');
    try {
      return await once(id);
    } catch (e) {
      /* 页面跳转可能切断响应；写入结果未知时停止批次，只读查询才允许重试。 */
      const navBroken = /message channel|back\/forward cache|Receiving end does not exist|port closed|Extension context invalidated/i.test(e.message || '');
      if (payload.type === 'bindCard') {
        if (e.billingUncertain) {
          /* 这里不再 abortFlag：上层会拿这一户去账单页核对，
             核对出结果就继续，核对不出来才停。 */
          const error = new Error('结果未知：' + (e.message || '页面没回话'));
          error.billingUncertain = true;
          throw error;
        }
        throw e;
      }
      if (!navBroken || pinnedTabId) throw e;
      await new Promise((r) => setTimeout(r, 3000));
      id = await findBillingTab();
      if (!id) throw new Error('账单页跳转后没找回来，刷新一下再试。');
      return await once(id);
    }
  }

  /* "卡号: 5273... 有效期: 12/28 CVV: 096" 这种原文都能啃下来 */
  function parseCards(text, issues) {
    /* 卡：卡台给的排版五花八门，按「卡号」切块，块内随便怎么排都能读出来
         4111111111111111 12/25 123                          一行裸写
         4111111111111111 123 12/25                          安全码在有效期前面
         Card number: 5249000000000860 Expiry date: 07/29 CVV: 105
         卡号: 5249000000006212 有效期: 10/29 CVV: 028
         5249000000002991 / 563 / 05/29                      三行分开（卡号、安全码、有效期）
       两个卡号之间的内容都算同一张卡：先挑出像「月/年」的当有效期，剩下的 3-4 位当安全码。 */
    const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
    if (!lines.length) return [];
    const raw = lines.join('\n');
    /* 卡号（15-19 位）的位置就是一张卡的边界。顺手把卡号换成等长空格，
       否则后面找安全码时又会命中它自己。 */
    const spots = [];
    const blank = raw.replace(/(?<!\d)\d{15,19}(?!\d)/g, (num, at) => {
      spots.push({ at: at, number: num });
      return ' '.repeat(num.length);
    });
    const out = [];
    spots.forEach((s, i) => {
      const chunk = blank.slice(s.at, i + 1 < spots.length ? spots[i + 1].at : blank.length);
      const mExp = chunk.match(/(?<!\d)(0[1-9]|1[0-2])\s*[\/\-]\s*(\d{2}|\d{4})(?!\d)/);
      let expiry = '';
      let rest = chunk;
      if (mExp) {
        expiry = mExp[1] + '/' + (mExp[2].length === 4 ? mExp[2].slice(2) : mExp[2]);
        rest = chunk.slice(0, mExp.index) + ' '.repeat(mExp[0].length) + chunk.slice(mExp.index + mExp[0].length);
      }
      /* 带 cvv / 安全码 标签的优先认；没有标签就在剩下随便哪个位置找 3-4 位 */
      let cvv = '';
      const mTag = rest.match(/(?:cvv2?|cvc2?|cid|安全码|校验码)\s*[:：=]?\s*(\d{3,4})(?!\d)/i);
      if (mTag) cvv = mTag[1];
      if (!cvv) {
        const mFree = rest.match(/(?<!\d)(\d{3,4})(?!\d)/);
        if (mFree) cvv = mFree[1];
      }
      if (!expiry || !cvv) {
        if (issues) issues.push('尾号 ' + s.number.slice(-4) + ' 少了' + (!expiry ? '有效期（写成 05/29）' : '安全码（3-4 位）') + '，这张没算进来');
        return;
      }
      out.push({ number: s.number, expiry: expiry, cvv: cvv, tail: s.number.slice(-4) });
    });
    if (!spots.length && issues && /\d/.test(raw)) issues.push('没认到卡号：卡号要 15-19 位连着的数字');
    /* 每一行都得像卡的某个零件：卡号 / 有效期 / 单独一行的安全码。都不像就是贴串了 */
    if (issues) {
      const junk = [];
      lines.forEach((l, k) => {
        if (/(?<!\d)\d{15,19}(?!\d)/.test(l)) return;
        if (/(?<!\d)(0[1-9]|1[0-2])\s*[\/\-]\s*(\d{2}|\d{4})(?!\d)/.test(l)) return;
        if (/^(?:cvv2?|cvc2?|cid|安全码|校验码)?\s*[:：=]?\s*\d{3,4}$/i.test(l)) return;
        junk.push(k + 1);
      });
      if (junk.length) issues.push('第 ' + junk.join('、') + ' 行看不懂（「' + (lines[junk[0] - 1] || '').slice(0, 20) + '」），这行没用上');
    }
    return out;
  }


  /* 户：什么写法都认
      1900000000000072
      编号：1900000000000072
      act_900000000000015
      Avery Lim 190000000000084
      190000000000084 Avery Lim
      "Avery Lim"，编号 190000000000084 */
  function parseAccounts(text, issues) {
    const out = [];
    const seen = new Set();
    let quotedNameLine = -1;
    String(text || '').split(/\r?\n/).forEach((line, index, lines) => {
      const raw = line.trim();
      if (!raw || raw.startsWith('#')) return;
      /* act_ 前缀先剥掉，避免 12 位以下被当成名字的一部分 */
      const cleaned = raw.replace(/\bact_(\d{6,20})\b/gi, '$1');
      const ids = [...new Set(cleaned.match(/(?<!\d)\d{10,20}(?!\d)/g) || [])];
      if (!ids.length) {
        // 兼容表格复制出的双行引用："名称\n编号：123…"。
        if (/^"[^"\r\n]+$/.test(raw) && /^\s*(?:编号|账户编号|ID)\s*[:：]?\s*(?:act_)?\d{10,20}"\s*$/i.test(lines[index + 1] || '')) {
          quotedNameLine = index + 1;
          return;
        }
        if (issues) issues.push('账户第 ' + (index + 1) + ' 行没有有效编号');
        return;
      }
      if (ids.length !== 1) { if (issues) issues.push('账户第 ' + (index + 1) + ' 行出现多个编号'); return; }
      const actId = ids[0];
      /* 名字 = 去掉编号与「编号/ID/账户:」这类标签之后剩下的东西 */
      let name = cleaned.replace(actId, ' ');
      name = name.replace(/[（(]?\s*(编号|账户编号|账户|账号|ID|id|Account)\s*[:：=]?\s*[)）]?/g, ' ');
      name = name.replace(/[，,、;；|\-—:：=]+/g, ' ').replace(/\s+/g, ' ').trim();
      /* 名字留空就别拿编号顶替——日志里 "ID ID" 重复两遍最难认 */
      if (!name || /^\d+$/.test(name)) name = '';
      if (seen.has(actId)) { if (issues) issues.push('账户第 ' + (index + 1) + ' 行编号重复'); return; }
      if (quotedNameLine === index) name = lines[index - 1].trim().slice(1);
      seen.add(actId);
      out.push({ actId: actId, name: name });
    });
    return out;
  }

  function bindLog(line, type) {
    const list = $('bindLog');
    const row = document.createElement('div');
    row.className = 'item';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = line;
    if (type === 'err') {
      t.classList.add('bad');
      t.title = line.trim();
    }
    meta.appendChild(t);
    row.appendChild(meta);
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;
  }

  function hint(text) { $('cardHint').textContent = text; }

  /* ---- 卡号自检：Luhn、卡组织、有效期、CVV 长度、重复 ---- */
  function luhn(digits) {
    let sum = 0;
    let alt = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let d = digits.charCodeAt(i) - 48;
      if (alt) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      alt = !alt;
    }
    return sum % 10 === 0;
  }

  function brandOf(digits) {
    if (/^4/.test(digits)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(digits)) return 'MasterCard';
    if (/^3[47]/.test(digits)) return 'Amex';
    if (/^62/.test(digits)) return 'UnionPay';
    if (/^6(011|5)/.test(digits)) return 'Discover';
    if (/^35/.test(digits)) return 'JCB';
    return '未知卡组织';
  }

  /* 对照已用卡：拿账单页上出现过的尾号跟框里的卡比。
     页面上只看得见后四位，所以框里同尾号的两张卡一旦命中就分不清是哪张 —— 那种一律留着不删，
     宁可让老大自己看一眼，也不能把没用的卡当成用掉删了（下次就少一张能绑的）。
     纯函数，便于单测；不碰 DOM。 */
  function pickUnusedCards(cards, tails) {
    const list = Array.isArray(cards) ? cards : [];
    const seen = new Map();
    (tails || []).forEach((x) => {
      const t = String((x && x.tail) || '');
      if (/^\d{4}$/.test(t)) seen.set(t, (x && x.count) || 1);
    });
    const byTail = new Map();
    list.forEach((c) => {
      const t = String((c && c.number) || '').slice(-4);
      byTail.set(t, (byTail.get(t) || 0) + 1);
    });
    const kept = [];
    const usedTails = [];
    const confused = [];
    /* 命中的卡连它在框里的原始下标一起带出去：后面要按户的顺序把完整卡号 / 有效期 / CVV 列出来。 */
    const used = [];
    list.forEach((c, idx) => {
      const t = String((c && c.number) || '').slice(-4);
      if (!seen.has(t)) { kept.push(c); return; }
      if (byTail.get(t) > 1) {
        kept.push(c);
        if (confused.indexOf(t) < 0) confused.push(t);
        return;
      }
      usedTails.push(t);
      used.push({ idx: idx, card: c });
    });
    return { kept: kept, used: used, usedTails: usedTails, confused: confused, seenCount: seen.size };
  }

  /* 「已用卡」栏：列我填进卡信息框里、页面上已经对上的那几张卡，按户的顺序排。
     老大要的是能拿走的原始卡信息（完整卡号 / 有效期 / CVV），不是页面上那四位尾号——
     只有尾号没法再拿去别处用。entries 每项 { idx: 卡在框里的下标, card, acc }。 */
  function applyUsedCards(entries) {
    const wrap = $('usedWrap');
    if (!wrap) return;
    const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.card);
    if (!list.length) {
      wrap.classList.add('hidden');
      if ($('usedCards')) $('usedCards').value = '';
      if ($('usedTitle')) $('usedTitle').textContent = '已用 0 张卡';
      return;
    }
    const text = list.map((e, i) => {
      const a = e.acc || {};
      const who = [a.name, a.actId].filter(Boolean).join(' ') || ('第 ' + ((e.idx || 0) + 1) + ' 张');
      const card = [e.card.number, e.card.expiry, e.card.cvv].filter(Boolean).join('  ');
      return (i + 1) + '  ' + who + '  ' + card;
    }).join('\n');
    /* 一卡多户时同一张卡会重复出现：标题按「户 / 卡」两个数说清楚，
       不然「已用 3 张卡」会让人以为花掉了 3 张。 */
    if ($('usedTitle')) {
      const uniq = new Set(list.map((e) => (e.card && e.card.number) || '').filter(Boolean));
      $('usedTitle').textContent = uniq.size === list.length
        ? '已用 ' + list.length + ' 张卡（按户的顺序）'
        : '已用 ' + list.length + ' 个户 / ' + uniq.size + ' 张卡（按户的顺序）';
    }
    if ($('usedCards')) $('usedCards').value = text;
    wrap.classList.remove('hidden');
  }

  function cardsIssues(cards) {
    const issues = [];
    const seen = new Set();
    const now = new Date();
    cards.forEach((c, i) => {
      const no = String(c.number);
      const digits = no.replace(/\D/g, '');
      const tag = '第 ' + (i + 1) + ' 张（尾号 ' + c.tail + '）';
      if (digits.length < 13 || digits.length > 19) issues.push(tag + '：卡号位数不对（' + digits.length + ' 位）');
      else if (!luhn(digits)) issues.push(tag + '：卡号过不了 Luhn 校验，可能抄错了一位');
      const isAmex = /^3[47]/.test(digits);
      if ((isAmex && c.cvv.length !== 4) || (!isAmex && c.cvv.length !== 3)) {
        issues.push(tag + '：安全码应该 ' + (isAmex ? 4 : 3) + ' 位，现在是 ' + c.cvv.length + ' 位');
      }
      const m = /^(\d{2})\/(\d{2})$/.exec(c.expiry);
      if (!m) issues.push(tag + '：有效期格式要 MM/YY');
      else {
        const expMonth = Number(m[1]);
        const expYear = 2000 + Number(m[2]);
        if (expYear < now.getFullYear() || (expYear === now.getFullYear() && expMonth < now.getMonth() + 1)) {
          issues.push(tag + '：有效期 ' + c.expiry + ' 已经过期');
        }
        if (expYear > now.getFullYear() + 15) issues.push(tag + '：有效期 ' + c.expiry + ' 远得离谱，确认下年份');
      }
      if (seen.has(digits)) issues.push(tag + '：和前面某张卡重复了');
      seen.add(digits);
    });
    return issues;
  }

  /* 「每张卡最多绑几个户」。空着、乱填、超范围都按 1 处理 —— 这是最保守的值，
     宁可一卡一户，也别拿一张卡去糊十几个户把卡刷死。 */
  function readPerCard() {
    const el = $('perCard');
    const n = parseInt((el && el.value) || '1', 10);
    if (!isFinite(n) || n < 1) return 1;
    return Math.min(n, 20);
  }

  /* 结果不明时别急着把整批停下——账单页是唯一真相，去读一眼就能定。
     返回 bound（这户已经有卡）/ unbound（还写着无支付方式）/ unknown（读不到，才该停）。 */
  async function settleAccount(acc, tabId, why, wantTail) {
    bindLog('    · 去账单页核对这一户（' + why + '）…');
    /* bound 只说明「这一户有卡」，不代表就是我们这次这张。
       尾号读到了且对不上，单独标 mismatch：
       可能只是列表只显示默认卡（老卡），也可能是上次/别处绑的卡——
       两种情况都不能当成本次绑卡成功。 */
    const toState = (a) => {
      const tail = a.tail || '';
      if (a.method === 'bound') {
        if (wantTail && tail && tail !== wantTail) return { state: 'bound', tail: tail, mismatch: true };
        return { state: 'bound', tail: tail };
      }
      /* unknown 绝对不能折成 unbound。真站上这一格经常是 unknown：
         列表还在渲染、付款方式列没定位到、React 刚切户换了节点。
         以前这里写的是 if (a.method !== 'bound') return unbound，
         于是「弹窗明明说保存成功」的户在复核时被判成「账单页还是没有」，
         老大看到的就是「绑上了却跟跳过一样」。认不出就说认不出。 */
      if (a.method === 'unbound') return { state: 'unbound', tail: tail };
      return { state: 'unknown', tail: tail, why: '账单页这一格读不出付款方式' };
    };
    /* 先问「这一户在哪」：账单页会自己往下滚着找，比把整张表滚一遍快得多 */
    let first = null;
    try {
      const r = await callBilling({ type: 'findAccount', actId: acc.actId }, tabId);
      if (r && r.found && r.account) first = toState(r.account);
      else if (r && r.found === false) return { state: 'unknown', why: '账单页上找不到这一户' };
      else return { state: 'unknown', why: '账单页没回话' };
    } catch (e) {
      return { state: 'unknown', why: e.message || '读不到账单页' };
    }
    if (first.state === 'bound') return first;
    /* 那一列刷得慢，隔几秒再看一眼。刚绑完就说「没有」，多半是还没回填 */
    await new Promise((r2) => setTimeout(r2, 4000));
    try {
      const again = await callBilling({ type: 'findAccount', actId: acc.actId }, tabId);
      if (again && again.found && again.account) {
        const s2 = toState(again.account);
        if (s2.state === 'bound') bindLog('    · 再看一眼：账单页回填了');
        return s2;
      }
    } catch (e) {}
    return first;
  }


  async function startBind(onlyFirst) {
    if (pendingBillingWrite) { hint('上一笔页面操作仍在处理，结束前不能启动新任务'); return; }
    abortFlag = false;
    results.length = 0;
    $('exportLogBtn').disabled = true;
    const parseIssues = [];
    const cards = parseCards($('cards').value, parseIssues);
    const accs = parseAccounts($('accs').value, parseIssues);
    if (parseIssues.length) {
      parseIssues.forEach(issue => bindLog('✗ ' + issue, 'err'));
      hint('输入格式有误，修正后再开始；未提交任何账户');
      return;
    }
    if (!cards.length) { hint('先粘卡信息（卡号 / 有效期 / 安全码）'); return; }
    if (!accs.length) { hint('先粘要绑的户（名称 + 编号）'); return; }
    /* 户和卡按粘贴顺序配。默认一卡一户；perCard > 1 时，前 N 个户用第 1 张卡、
       接着 N 个用第 2 张……卡不够时可以拿一张卡铺多个户。 */
    const perCard = readPerCard();
    const cap = cards.length * perCard;
    const pairCount = Math.min(accs.length, cap);
    if (!pairCount) { hint('户和卡都要有才能开始'); return; }
    const moreAccs = accs.length > pairCount;
    /* 一张都没轮到的卡 */
    const spareCards = Math.max(0, Math.ceil((cap - pairCount) / perCard));
    const issues = cardsIssues(cards);
    if (issues.length) {
      issues.forEach((s) => bindLog('✗ 卡自检：' + s, 'err'));
      hint('卡自检没过（' + issues.length + ' 条），先改卡信息再开始');
      return;
    }
    const targets = onlyFirst ? accs.slice(0, 1) : accs.slice(0, pairCount);
    const usedCards = new Set();
    /* 「已用卡」栏要按户的顺序列，所以记 (户下标, 卡下标) 对：
       一卡多户时一张卡会出现在好几行里，只看 usedCards 分不出是哪几个户。 */
    const usedPairs = [];
    $('bindBtn').disabled = true;
    $('bindOneBtn').disabled = true;
    $('abortBtn').disabled = false;
    hint('开始：' + targets.length + ' 个户 / ' + cards.length + ' 张卡'
      + (perCard > 1 ? '（每张卡最多绑 ' + perCard + ' 个户）' : '')
      + (moreAccs ? '，卡容量不够，后面 ' + (accs.length - pairCount) + ' 个户这次不绑' : '')
      + (spareCards ? '，最后 ' + spareCards + ' 张卡这次不用' : ''));

    /* 预检：先读一次页面上的账户，缺的提前说清楚，不等到中途才发现。
       顺手把「付款方式」列也读出来：已经绑过卡的户提前说一声，
       省得用户盯着日志猜为什么这一户点了没反应（bindCard 会按尾号跳过）。 */
    let onPage = [];
    const pageMethods = new Map();
    const disabledIds = new Set();
    let batchTab = 0;
    try {
      batchTab = await findBillingTab();
      if (!batchTab) throw new Error('请先切到要操作的账单标签页');
      const r = await callBilling({ type: 'listAccounts' }, batchTab);
      const rows = (r.accounts || []);
      onPage = rows.map((a) => a.id);
      rows.forEach(a => {
        if (a.disabled) disabledIds.add(a.id);
        pageMethods.set(a.id, a.method);
      });
      if (onPage.length) {
        const missing = targets.filter((t) => onPage.indexOf(t.actId) < 0).map((t) => t.actId);
        /* 只读这一屏，所以不在屏上太正常了——不跳过，绑卡时会自己往下滚着找 */
        if (missing.length) bindLog('· 这些户不在这一屏，绑到时往下滚着找：' + missing.join('、'));
        const boundOnes = targets.filter((t) => {
          const hit = rows.find((a) => a.id === t.actId);
          return hit && hit.method === 'bound';
        }).map((t) => t.actId);
        if (boundOnes.length) {
          bindLog('⚠ 这些户的付款方式列不是「无支付方式」，可能已经绑过卡：' + boundOnes.join('、'), 'err');
        }
      }
    } catch (e) {
      bindLog('⚠ 预检没成功（' + e.message + '），照样往下试', 'err');
    }

    let ok = 0;
    try {
      if (!batchTab) { bindLog('✗ 请先切到要操作的账单标签页', 'err'); return; }
      for (let i = 0; i < targets.length; i++) {
        if (abortFlag) { bindLog('已停止：剩下的 ' + (targets.length - i) + ' 个户没跑', 'err'); break; }
        const acc = targets[i];
        /* 第 i 个户用第几张卡：一卡一户时就是 i，一卡多户时按 perCard 分组 */
        const cardIdx = perCard === 1 ? i : Math.floor(i / perCard);
        const card = cards[cardIdx];
        if (!card) {
          /* 理论上 targets 已经按卡数截断过，这里是兜底：卡没了就停，不用后面的卡硬凑 */
          bindLog('⤼ 卡已经用完了，剩下的户这次不绑', 'err');
          results.push({ name: acc.name, id: acc.actId, tail: '', state: '跳过', reason: '没有卡了' });
          break;
        }
        if (card && doneKeys.has(doneKey(acc.actId, card.tail)) && pageMethods.get(acc.actId) === 'bound') {
          /* 中断后重新点「开始绑卡」时，上次已经成功的这一对不再重绑。
             但必须先用账单页核一遍：这一户现在还写着「无支付方式」就说明上次那个「成功」是假的，
             照样重绑（bindCard 自己也会按尾号挡重复，不会真绑两张）。 */
          bindLog('⤼ 跳过 ' + acc.actId + '：这一户已经有尾号 ' + card.tail + ' 的卡，不重复添加', 'err');
          results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '跳过', reason: '上次已完成' });
          hint('进度 ' + (i + 1) + '/' + targets.length + '，成功 ' + ok);
          continue;
        }
        if (disabledIds.has(acc.actId)) {
          const reason = '账户已停用，保留原配对位置';
          bindLog('⤼ 跳过 ' + acc.actId + '：' + reason, 'err');
          results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '跳过', reason });
          continue;
        }
        bindLog('[' + (i + 1) + '/' + targets.length + '] ' + (acc.name ? acc.name + ' ' : '') + acc.actId + ' → 卡尾号 ' + card.tail);
        let thisCardUsed = false;
        try {
          const tzSel = $('cardTz').selectedOptions[0];
          const r = await callBilling({
            type: 'bindCard',
            actId: acc.actId,
            card: { holder: HOLDERS[i % HOLDERS.length], number: card.number, expiry: card.expiry, cvv: card.cvv },
            region: $('cardRegion').value,
            currency: $('cardCurrency').value,
            timeZone: $('cardTz').value,
            tzLabel: (tzSel && tzSel.dataset && tzSel.dataset.label) || '',
            tzOffset: (tzSel && tzSel.dataset && tzSel.dataset.offset) || '',
          }, batchTab);
          (r.log || []).forEach((l) => bindLog('    · ' + l));
          if (r.cardTouched) thisCardUsed = true;
          /* 这两个标记直接影响这条结果可不可信，别埋在页面日志里 */
          if (r.verifyPending) bindLog('    · 这张卡进了 FB 的「验证」阶段：页面可能要你自己走一遍验证，不然它可能一直不生效', 'err');
          if (r.cleanupFailed) bindLog('    · 页面没能退回账户列表，下一户开工前插件会再收一次尾', 'err');
          if (r.uncertain) {
            bindLog('    ⚠ 结果待确认：' + r.reason, 'err');
            /* 以前这里直接 abortFlag = true 停整批。可「待确认」只说明插件没确认到，
               不等于这一户没绑上——老大遇到过卡明明加上了却整批停下的情况。
               改成去账单页看一眼：读到了就定死，读不到才停。 */
            await new Promise((r2) => setTimeout(r2, 1200));
            const ck = await settleAccount(acc, batchTab, '结果待确认', card.tail);
            if (ck.state === 'bound' && !ck.mismatch) {
              bindLog('    ✓ 核对了：这一户账单页已经有卡（尾号 ' + (ck.tail || card.tail) + '），按成功往下走', 'ok');
              if (ck.tail === card.tail || !ck.tail) markDone(acc.actId, card.tail);
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '成功', reason: '账单页核对' });
              ok++;
            } else if (ck.state === 'bound') {
              bindLog('    ⚠ 账单页这一户有卡，但显示的是尾号 ' + ck.tail + '，不是这次的 ' + card.tail
                + '——可能只是默认那张。先记「待核实」，跑完统一复核', 'err');
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '待核实', reason: '账单页显示的是尾号 ' + ck.tail });
            } else if (ck.state === 'unbound') {
              bindLog('    · 核对结果：这一户还写着「无支付方式」，这张卡没绑上，记一条失败继续下一户', 'err');
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '失败', reason: '提交了但账单页没有这张卡' });
            } else {
              /* 读不出（付款方式那一格是 unknown）不等于没绑上。
                 以前这里直接 abortFlag = true 停整批，老大看到的就是「绑一半停下」。
                 现在记「待核实」，跑完批末统一复核一次。 */
              bindLog('    · 账单页这一格读不出付款方式（' + (ck.why || 'unknown') + '），先记「待核实」，跑完统一复核', 'err');
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '待核实', reason: ck.why || '账单页读不出付款方式' });
            }
            hint('进度 ' + (i + 1) + '/' + targets.length + '，成功 ' + ok);
            await new Promise((r2) => setTimeout(r2, 600));
            continue;
          }
          if (r.skipped) {
            bindLog('    ⤼ 跳过：' + (r.reason || '页面要求新建广告账户'), 'err');
            results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '跳过', reason: r.reason || '' });
            hint('进度 ' + (i + 1) + '/' + targets.length + '，成功 ' + ok + '，跳过 ' + (results.filter((x) => x.state === '跳过').length));
            await new Promise((r2) => setTimeout(r2, 600));
            continue;
          }
          if (r.absent) {
            /* 账单页连读两轮都只有「无支付方式」，那就是真没存上。
               跟「待核实」分开：这一户直接记失败要重绑，而那张卡还没进过任何一户的账，
               留着下次用——老大准备 100 张卡，就是不想让失败户白吃。 */
            bindLog('    ✗ 账单页明确没有这张卡（尾号 ' + card.tail + '）：这一户要重绑，卡还留着能再用', 'err');
            results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '失败', reason: r.reason || '账单页明确没有目标卡' });
            thisCardUsed = false;
            hint('进度 ' + (i + 1) + '/' + targets.length + '，成功 ' + ok);
            await new Promise((r2) => setTimeout(r2, 600));
            continue;
          }
          if (r.verified === false) {
            /* 保存弹窗自己认了尾号，但账单页那一列没回填。
               老大遇到过：日志写「✓ 完成」，刷新一看还是「无支付方式」，得单独重绑一遍。
               所以这里不报成功、不记账，记一条「待核实」，等这一批跑完统一去账单页复核。 */
            bindLog('    ⚠ 页面说存上了（尾号 ' + card.tail + '），账单页这一列还没回填——先记「待核实」，跑完统一复核', 'err');
            results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '待核实', reason: '页面提示已添加，账单页未回填' });
            hint('进度 ' + (i + 1) + '/' + targets.length + '，成功 ' + ok);
            await new Promise((r2) => setTimeout(r2, 600));
            continue;
          }
          bindLog('    ✓ 完成', 'ok');
          results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '成功', reason: '' });
          markDone(acc.actId, card.tail);
          ok++;
        } catch (e) {
          if (e.cardTouched) thisCardUsed = true;
          bindLog('    ✗ ' + e.message, 'err');
          /* 传输中断 / 页面超时这类「结果未知」也先去账单页核对，别整批停下 */
          if (e.billingUncertain) {
            const ck = await settleAccount(acc, batchTab, '页面任务中断', card.tail);
            if (ck.state === 'bound' && !ck.mismatch) {
              bindLog('    ✓ 核对了：账单页这一户有卡（尾号 ' + (ck.tail || card.tail) + '），按成功往下走', 'ok');
              if (ck.tail === card.tail || !ck.tail) markDone(acc.actId, card.tail);
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '成功', reason: '账单页核对' });
              ok++;
            } else if (ck.state === 'bound') {
              bindLog('    ⚠ 账单页这一户有卡，但显示的是尾号 ' + ck.tail + '，不是这次的 ' + card.tail
                + '——先记「待核实」，跑完统一复核', 'err');
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '待核实', reason: '账单页显示的是尾号 ' + ck.tail });
            } else if (ck.state === 'unbound') {
              bindLog('    · 核对结果：账单页这一户还写着「无支付方式」，这张卡没绑上，继续下一户', 'err');
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '失败', reason: '中断后核对：没有这张卡' });
              if (!thisCardUsed) bindLog('    · 这张卡没进页面，不算用掉，还留在下面可以直接重试', 'err');
            } else {
              /* 读不出付款方式同样不能停批，记待核实交给批末复核 */
              bindLog('    · 账单页这一格读不出付款方式（' + (ck.why || 'unknown') + '），先记「待核实」，跑完统一复核', 'err');
              results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '待核实', reason: ck.why || '账单页读不出付款方式' });
            }
          } else {
            results.push({ name: acc.name, id: acc.actId, tail: card.tail, state: '失败', reason: e.message });
            if (!thisCardUsed) bindLog('    · 这张卡没进页面，不算用掉，还留在下面可以直接重试', 'err');
          }
        } finally {
          /* 只有卡真的填进过页面才算用掉。跳过的户（停用 / 已绑过 / 不在本页）
             和「上一户弹窗没关掉」这种根本没碰到页面的失败都不吃卡。
             一卡多户时记的是卡下标：同一个 cardIdx 被几个户用过都进 usedCards，但只算一张卡。 */
          if (thisCardUsed) { usedCards.add(cardIdx); usedPairs.push({ accIdx: i, cardIdx: cardIdx }); }
        }
        hint('进度 ' + (i + 1) + '/' + targets.length + '，成功 ' + ok);
        await new Promise((r) => setTimeout(r, 600));
      }

      /* 这批里「页面说存了、账单页没回填」的户，跑完统一复核一遍。
         老大遇到的问题就出在这：日志写 ✓ 完成，刷新一看还是「无支付方式」，得单独重绑。
         只有账单页真的把这张卡显示出来才算绑上；否则明确记成失败，让他知道要重绑哪几个。 */
      const pendingCheck = results.filter((x) => x.state === '待核实');
      if (pendingCheck.length && !abortFlag) {
        bindLog('— 复核 ' + pendingCheck.length + ' 个「页面说存了、账单页没回填」的户', '');
        for (const u of pendingCheck) {
          const ck = await settleAccount({ name: u.name, actId: u.id }, batchTab, '复核', u.tail);
          if (ck.state === 'bound' && !ck.mismatch) {
            u.state = '成功';
            u.reason = '复核：账单页有卡';
            markDone(u.id, u.tail);
            ok++;
            bindLog('  ✓ ' + u.id + ' 复核有卡（尾号 ' + (ck.tail || u.tail) + '），改记成功', 'ok');
          } else if (ck.state === 'bound') {
            u.reason = '账单页显示的是尾号 ' + ck.tail + '，不是这次的 ' + u.tail + '——可能是默认那张，自己点开确认';
            bindLog('  ? ' + u.id + ' 核到的是尾号 ' + ck.tail + '，不是这次的 ' + u.tail + '，保留待核实', 'err');
          } else if (ck.state === 'unbound') {
            u.state = '失败';
            u.reason = '页面说存了，账单页还是没有——需要重绑';
            bindLog('  ✗ ' + u.id + ' 账单页还是「无支付方式」，这一户要重绑', 'err');
          } else {
            /* 复核两轮都读不出付款方式（unknown）：既不能说成功，也不能说失败。
               保留「待核实」，附上原因，让老大刷新一眼。 */
            u.reason = '复核时账单页读不出付款方式（' + (ck.why || 'unknown') + '）——刷新看一眼这一户';
            bindLog('  ? ' + u.id + ' 复核读不出付款方式（' + (ck.why || 'unknown') + '），保留待核实，刷新看一眼', 'err');
          }
        }
      }
    } finally {
      $('bindBtn').disabled = !!pendingBillingWrite;
      $('bindOneBtn').disabled = !!pendingBillingWrite;
      if (pendingBillingWrite) {
        const releaseButtons = () => { $('bindBtn').disabled = false; $('bindOneBtn').disabled = false; };
        pendingBillingWrite.then(releaseButtons, releaseButtons);
      }
      $('abortBtn').disabled = true;
      $('exportLogBtn').disabled = results.length === 0;
      /* 用掉的卡清掉，没用到的留在框里，另外单独列一份给老大复制。
         判断依据是这张卡到底有没有真发出去绑：跳过（已停用 / 已绑过 / 没有卡）都不算用掉。 */
      const used = usedCards;
      const left = cards.filter((c, idx) => !used.has(idx));
      const leftText = left.map((c) => [c.number, c.expiry, c.cvv].filter(Boolean).join('  ')).join('\n');
      $('cards').value = leftText;
      const leftWrap = $('leftWrap');
      if (leftWrap) {
        if (left.length) {
          $('leftTitle').textContent = '还剩 ' + left.length + ' 张卡没用（已经留在上面的框里，也能从这里复制）';
          $('leftCards').value = leftText;
          leftWrap.classList.remove('hidden');
        } else {
          leftWrap.classList.add('hidden');
          $('leftCards').value = '';
        }
      }
      /* 「已用卡」列这次真用掉的卡，带完整卡号 / 有效期 / CVV，按户的顺序。
         数据源是上面那张表里的卡，不是页面上的四位尾号——老大要拿走就能直接用。
         一卡多户时同一张卡会出现在好几个户下面，这正是「这张卡都绑到哪几个户了」。 */
      const pairsSorted = usedPairs.slice().sort((a, b) => a.accIdx - b.accIdx);
      applyUsedCards(pairsSorted.map((p) => ({ idx: p.accIdx, card: cards[p.cardIdx], acc: targets[p.accIdx] })));
      /* 真正用掉的那些从内存里抹掉，别留在对象里 */
      cards.forEach((c, idx) => { if (used.has(idx)) { c.number = ''; c.cvv = ''; } });
      saveDraft();
      renderPairs();
      const skipped = results.filter((x) => x.state === '跳过').length;
      const failed = results.filter((x) => x.state === '失败').length;
      const pending2 = results.filter((x) => x.state === '待核实').length;
      /* 用户点了停止 / 提前 break 的那些户一个结果都没有，得单独说 */
      const notRun = Math.max(0, targets.length - results.length);
      hint('完成 ' + ok + '/' + targets.length
        + (failed ? '，失败 ' + failed : '')
        + (pending2 ? '，待核实 ' + pending2 : '')
        + (skipped ? '，跳过 ' + skipped : '')
        + (notRun ? '，没跑到 ' + notRun : '')
        + (left.length ? ' · 还剩 ' + left.length + ' 张卡没用，已留在卡信息框里' : ' · 卡都用上了')
        + (pendingBillingWrite ? '；原页面仍在处理，暂不启动新任务' : ''));
    }
  }

  $('tzAll').addEventListener('change', () => {
    if ($('tzAll').checked) fillTzAll(); else fillTzPresets();
  });
  fillTzPresets();

    $('abortBtn').addEventListener('click', () => {
    abortFlag = true;
    if (stopBillingWait) { stopBillingWait(); return; }
    hint('正在停下，等当前这个户走完…');
  });

  $('exportLogBtn').addEventListener('click', () => {
    const head = '账户名称,账户编号,卡尾号,结果,原因';
    const rows = results.map((r) => [r.name, r.id, r.tail, r.state, (r.reason || '').replace(/"/g, '""')]
      .map((v) => '"' + String(v) + '"').join(','));
    const csv = '\ufeff' + head + '\r\n' + rows.join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    chrome.downloads.download({ url: url, filename: '绑卡结果_' + Date.now() + '.csv', saveAs: true });
  });

  /* 关掉弹窗就把输入框里的卡信息抹掉，避免被页面快照/回退缓存带出去 */
  window.addEventListener('beforeunload', () => {
    const box = $('cards');
    if (box) { box.value = ''; }
  });
$('bindBtn').addEventListener('click', () => startBind(false));
  $('bindOneBtn').addEventListener('click', () => startBind(true));
  $('refreshBtn').addEventListener('click', () => findBillingTab());

  /* 找不到账单页时最省事的做法：直接替你开一个，然后等它注入好。
     「账户列表」页（manage/accounts）看着也能点「添加支付方式」，但那页的弹窗不带账户身份，
     实测会把卡绑到另一个户上——所以固定走 billing_hub 这条路。 */
  $('openBillingBtn').addEventListener('click', async () => {
    const target = 'https://business.facebook.com/latest/billing_hub/accounts';
    hint('正在打开账单页…');
    try {
      const tab = await chrome.tabs.create({ url: target, active: true });
        for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 750));
        const id = await findBillingTab();
        if (id) { hint('已连上账单页（' + (tab && tab.id === id ? '刚打开的这个' : '已有标签页') + '）'); return; }
      }
      hint('账单页打开了但还没连上：等它加载完，点右上角刷新。');
    } catch (e) {
      hint('打开失败：' + (e && e.message ? e.message : e));
    }
  });

  /* 「只读」必须兑现：unknown 可能是已有卡的户还没加载好，不能混入首卡名单。
     想核对全部账户时可关开关；详情页也走同一三态，不把按钮当成空状态。 */
  function pickTargets(rows, onlyUnbound) {
    const all0 = (rows || []).filter((a) => a && a.id);
    /* 停用的户绑上去也是白绑，还占掉一张卡的配对位置：一律不进名单。 */
    const stopped = all0.filter((a) => a.disabled);
    const all = all0.filter((a) => !a.disabled);
    /* 老版本 content script 没有 method 字段：别把「读不到」当成「都绑过了」 */
    const knows = all.some((a) => a.method === 'unbound' || a.method === 'bound');
    const unbound = all.filter((a) => a.method === 'unbound');
    const unknown = all.filter((a) => a.method === 'unknown' || !a.method);
    const bound = all.filter((a) => a.method === 'bound');
    const wantOnly = !!onlyUnbound; // 老 content script 缺 method 也按未知处理，不能悄悄改成全读。
    return {
      knows: knows,
      rows: wantOnly ? unbound : all,
      unbound: unbound.length,
      unknown: unknown.length,
      bound: bound.length,
      stopped: stopped.length,
      wantOnly: wantOnly,
    };
  }

  $('pickFromPage').addEventListener('click', async () => {
    try {
      const r = await callBilling({ type: 'listAccounts' });
      const only = $('pickUnboundOnly');
      const p = pickTargets(r.accounts || [], !!(only && only.checked));
      /* 即使读入零户也覆盖旧名单；保留旧值会让用户以为这次读到了上次的户。 */
      $('accs').value = p.rows.map((a) => (a.name ? a.name + ' ' : '') + a.id).join('\n');
      renderPairs();
      saveDraft();
      let msg = '读入 ' + p.rows.length + ' 个账户：未绑 ' + p.unbound + '，已有付款方式 ' + p.bound + '，未知 ' + p.unknown;
      if (p.stopped) msg += '；已停用 ' + p.stopped + ' 个没加进来';
      if (p.wantOnly && p.unknown) msg += '（未知未读入；等加载后重读，或打开该户详情页核实）';
      if (!p.wantOnly && p.unknown) msg += '（包含未知账户）'; // 全读是用户显式选择，也要说明不确定性。
      if (!(r.accounts || []).length) msg = '当前页没认出账户；在账单账户列表或带 asset_id 的详情页重读';
      else if (!p.rows.length && p.stopped) msg = '这一页 ' + p.stopped + ' 个户全是已停用，没有可绑的';
      hint(msg);
    } catch (e) {
      hint(e.message);
    }
  });

  /* ---------------- 草稿与已完成记录：刷新网页不丢，关浏览器才清 ----------------
     用 storage.session：它只在浏览器会话内存里，不落盘；刷新网页、重开侧边栏还在，
     关掉浏览器就没了。卡号因此仍然不进磁盘。 */
  const DRAFT_KEY = 'm07_draft_v1';
  const DONE_KEY = 'm07_done_v1';
  let doneKeys = new Set();
  let draftTimer = 0;

  /* 草稿存在页面自己的 sessionStorage 里：F5 刷新不丢，关掉侧边栏就随页面一起没了。
     不落盘（卡号不进磁盘），也不受扩展重载影响以外的任何持久化影响。 */
  const memArea = () => {
    const S = window.sessionStorage;
    const KEY = 'm07_mem_v1';
    const read = () => { try { return JSON.parse(S.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } };
    const write = (o) => { try { S.setItem(KEY, JSON.stringify(o)); } catch (e) {} };
    return {
      get(keys, cb) {
        const all = read();
        const out = {};
        (Array.isArray(keys) ? keys : Object.keys(all)).forEach((k) => { if (k in all) out[k] = all[k]; });
        if (cb) { cb(out); return undefined; }
        return Promise.resolve(out);
      },
      set(obj, cb) { const a = read(); Object.assign(a, obj); write(a); if (cb) cb(); return Promise.resolve(); },
      remove(k, cb) { const a = read(); delete a[k]; write(a); if (cb) cb(); return Promise.resolve(); },
    };
  };

  const area = () => {
    try { if (window.sessionStorage) return memArea(); } catch (e) { /* 拿不到就退回扩展存储 */ }
    return (chrome.storage && (chrome.storage.session || chrome.storage.local)) || null;
  };

  function draftSnapshot() {
    return {
      accs: $('accs') ? $('accs').value : '',
      cards: $('cards') ? $('cards').value : '',
      region: $('cardRegion') ? $('cardRegion').value : '',
      currency: $('cardCurrency') ? $('cardCurrency').value : '',
      tz: $('cardTz') ? $('cardTz').value : '',
      tzAll: $('tzAll') ? $('tzAll').checked : false,
      perCard: $('perCard') ? $('perCard').value : '1',
    };
  }

  function saveDraft() {
    const a = area();
    if (!a) return;
    try {
      const p = a.set({ [DRAFT_KEY]: draftSnapshot() });
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* 存不了不影响绑卡 */ }
  }

  function saveDraftSoon() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  }

  function doneKey(actId, tail) {
    return String(actId || '').replace(/^act_/, '') + '|' + String(tail || '');
  }

  function markDone(actId, tail) {
    doneKeys.add(doneKey(actId, tail));
    const a = area();
    if (a) {
      try {
        const p = a.set({ [DONE_KEY]: Array.from(doneKeys) });
        if (p && p.catch) p.catch(() => {});
      } catch (e) { /* 记不上只是下次不会自动跳过 */ }
    }
    renderPairs();
  }

  /* 户 ↔ 卡：按粘贴顺序一一铺开，限高滚动，不撑长页面 */
  function renderPairs() {
    const box = $('pairs');
    if (!box) return;
    const accs = parseAccounts($('accs').value);
    const cards = parseCards($('cards').value);
    const perCard = readPerCard();
    /* 一卡一户时铺「户、卡谁多铺谁」；一卡多户时户是主角，每个户一行，
       第 i 行用第 floor(i / perCard) 张卡——和 startBind 里同一套算法。 */
    const n = perCard === 1 ? Math.max(accs.length, cards.length) : accs.length;
    if ($('pairCount')) {
      $('pairCount').textContent = accs.length + ' 户 / ' + cards.length + ' 卡'
        + (perCard > 1 ? '（一卡最多 ' + perCard + ' 户）' : '');
    }
    box.textContent = '';
    if (!n) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = '把上面的户和卡填进来，这里按顺序一一配对。';
      box.appendChild(p);
      return;
    }
    const frag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const acc = accs[i];
      const card = perCard === 1 ? cards[i] : cards[Math.floor(i / perCard)];
      const row = document.createElement('div');
      row.className = 'pair-row' + (!acc || !card ? ' miss' : '');
      const isDone = acc && card && doneKeys.has(doneKey(acc.actId, card.tail));
      if (isDone) row.className += ' done';

      const no = document.createElement('span');
      no.className = 'no';
      no.textContent = String(i + 1);

      const accEl = document.createElement('span');
      accEl.className = 'acc';
      if (acc) {
        const b = document.createElement('b');
        b.textContent = acc.name || acc.actId;
        accEl.appendChild(b);
        if (acc.name) {
          const it = document.createElement('i');
          it.textContent = acc.actId;
          accEl.appendChild(it);
        }
      } else {
        accEl.textContent = '（缺户）';
      }

      const tail = document.createElement('span');
      tail.className = 'tail';
      tail.textContent = card ? '•••• ' + card.tail : '缺卡';
      if (isDone) {
        const st = document.createElement('span');
        st.className = 'st';
        st.textContent = '已完成';
        tail.appendChild(st);
      }

      row.appendChild(no);
      row.appendChild(accEl);
      row.appendChild(tail);
      frag.appendChild(row);
    }
    box.appendChild(frag);
  }

  async function restoreDraft() {
    const a = area();
    if (!a) { renderPairs(); return; }
    let got = null;
    try {
      got = await a.get([DRAFT_KEY, DONE_KEY]);
    } catch (e) { renderPairs(); return; }
    if (got && Array.isArray(got[DONE_KEY])) doneKeys = new Set(got[DONE_KEY]);
    const d = got && got[DRAFT_KEY];
    if (d) {
      if (d.accs) $('accs').value = d.accs;
      if (d.cards) $('cards').value = d.cards;
      if (d.region && $('cardRegion')) $('cardRegion').value = d.region;
      if (d.currency && $('cardCurrency')) $('cardCurrency').value = d.currency;
      if (d.perCard && $('perCard')) $('perCard').value = d.perCard;
      if (d.tzAll && $('tzAll')) { $('tzAll').checked = true; fillTzAll(); }
      if (d.tz && $('cardTz')) {
        $('cardTz').value = d.tz;
        if (!$('cardTz').value) fillTzPresets();
      }
      if (d.accs || d.cards) hint('已恢复上次填的户和卡（' + parseAccounts(d.accs || '').length + ' 户 / ' + parseCards(d.cards || '').length + ' 卡）');
    }
    renderPairs();
  }

  ['accs', 'cards'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', () => { renderPairs(); saveDraftSoon(); });
  });

  /* 改了「每张卡最多绑几个户」,配对视图立刻按新分组重铺 */
  ['perCard'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', () => { renderPairs(); saveDraftSoon(); });
    el.addEventListener('change', () => { renderPairs(); saveDraftSoon(); });
  });

  $('cards').addEventListener('input', () => {
    const n = parseCards($('cards').value).length;
    hint(n ? ('认出 ' + n + ' 张卡') : '未开始');
  });

  ['cardRegion', 'cardCurrency', 'cardTz'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('change', saveDraftSoon);
  });
  if ($('tzAll')) $('tzAll').addEventListener('change', saveDraftSoon);

  if ($('clearDraftBtn')) {
    $('clearDraftBtn').addEventListener('click', () => {
      $('accs').value = '';
      $('cards').value = '';
      if ($('perCard')) $('perCard').value = '1';
      if ($('leftWrap')) $('leftWrap').classList.add('hidden');
      if ($('leftCards')) $('leftCards').value = '';
      if ($('usedWrap')) $('usedWrap').classList.add('hidden');
      if ($('usedCards')) $('usedCards').value = '';
      const a = area();
      if (a) { try { const p = a.remove(DRAFT_KEY); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
      renderPairs();
      hint('草稿已清空');
    });
  }

  /* 对照已用卡：只读页面，把账单上已经出现过的尾号从框里删掉，没见过的留下。 */
  if ($('checkUsedBtn')) {
    $('checkUsedBtn').addEventListener('click', async () => {
      const cards = parseCards($('cards').value);
      if (!cards.length) { hint('先在上面贴卡，再来对照'); return; }
      $('checkUsedBtn').disabled = true;
      const info = $('checkUsedInfo');
      const say = (s) => { if (info) info.textContent = s; };
      try {
        const r = await callBilling({ type: 'cardTails' });
        if (!r || !r.rows) {
          say('这一页没读到账户行。先打开「账单与支付 → 账户」，等列表出来再点。');
          return;
        }
        const p = pickUnusedCards(cards, r.tails);
        const text = p.kept.map((c) => [c.number, c.expiry, c.cvv].filter(Boolean).join('  ')).join('\n');
        $('cards').value = text;
        /* 「已用卡」栏列我填进去、页面上已经对上的那几张，带完整卡号 / 有效期 / CVV，
           按户的顺序。户还没填就只标第几张卡。 */
        const accsIn = parseAccounts($('accs').value);
        applyUsedCards(p.used.map((u) => ({ idx: u.idx, card: u.card, acc: accsIn[u.idx] })));
        if ($('leftWrap')) {
          if (p.kept.length) {
            if ($('leftTitle')) $('leftTitle').textContent = '对照后还剩 ' + p.kept.length + ' 张没用';
            if ($('leftCards')) $('leftCards').value = text;
            $('leftWrap').classList.remove('hidden');
          } else {
            $('leftWrap').classList.add('hidden');
            if ($('leftCards')) $('leftCards').value = '';
          }
        }
        let msg = '对照这一页 ' + r.rows + ' 个户：看到 ' + p.seenCount + ' 个卡尾号，'
          + '已用 ' + p.usedTails.length + ' 张（已从框里删掉），还剩 ' + p.kept.length + ' 张';
        if (p.confused.length) {
          msg += '；尾号重复的 ' + p.confused.length + ' 组（' + p.confused.join('、') + '）分不清是哪一张，都没删，自己看一眼';
        }
        if (p.usedTails.length === 0) {
          msg += '。一张都没对上——先确认当前标签就是这批户所在的账单页';
        } else {
          msg += '。只对照了当前这一页；如果这些户分散在几个账单页上，翻过去再点一次';
        }
        say(msg);
        hint('对照完成：已用 ' + p.usedTails.length + ' 张，剩 ' + p.kept.length + ' 张');
        saveDraft();
        renderPairs();
      } catch (e) {
        say('对照失败：' + e.message);
      } finally {
        $('checkUsedBtn').disabled = false;
      }
    });
  }

  /* 剩余卡：一键复制，能直接粘到别处或下次再贴回卡信息框 */
  if ($('copyLeftBtn')) {
    $('copyLeftBtn').addEventListener('click', async () => {
      const t = ($('leftCards') && $('leftCards').value) || '';
      if (!t) { hint('没有要复制的卡'); return; }
      try {
        await navigator.clipboard.writeText(t);
        hint('剩余 ' + t.split('\n').length + ' 张卡已复制到剪贴板');
      } catch (e) {
        /* 剪贴板被拦就选中文本，老大自己按 Ctrl+C */
        if ($('leftCards')) { $('leftCards').focus(); $('leftCards').select(); }
        hint('复制被拦了，已全选，按 Ctrl+C');
      }
    });
  }

  if ($('hideLeftBtn')) {
    $('hideLeftBtn').addEventListener('click', () => { $('leftWrap').classList.add('hidden'); });
  }

  /* 已用卡：按户顺序列出来，复制出去对账用 */
  if ($('copyUsedBtn')) {
    $('copyUsedBtn').addEventListener('click', async () => {
      const t = ($('usedCards') && $('usedCards').value) || '';
      if (!t) { hint('还没有用掉的卡'); return; }
      try {
        await navigator.clipboard.writeText(t);
        hint('已用 ' + t.split('\n').length + ' 张卡已复制到剪贴板');
      } catch (e) {
        if ($('usedCards')) { $('usedCards').focus(); $('usedCards').select(); }
        hint('复制被拦了，已全选，按 Ctrl+C');
      }
    });
  }

  if ($('hideUsedBtn')) {
    $('hideUsedBtn').addEventListener('click', () => { $('usedWrap').classList.add('hidden'); });
  }

  if ($('clearDoneBtn')) {
    $('clearDoneBtn').addEventListener('click', () => {
      doneKeys = new Set();
      const a = area();
      if (a) { try { const p = a.remove(DONE_KEY); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
      renderPairs();
      hint('已完成记录已清空，下次会把所有户都当成没绑过');
    });
  }

  const earlyProbe = $('accs');
  if (earlyProbe) earlyProbe.addEventListener('blur', saveDraft);

  restoreDraft();

  findBillingTab();
})();
