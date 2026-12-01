/* 直连侧边栏 07 页（chrome-extension 顶层导航被拦，只能走 CDP target）
   验证：填了户和卡 → 刷新 → 还在。开头备份草稿，结尾还原。 */
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : cdpPort());

let bad = 0;
const check = (n, ok, x) => { if (ok) console.log('  ✓ ' + n); else { bad++; console.log('  ✗ ' + n + (x ? ' → ' + x : '')); } };

const list = async () => (await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json());

const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';
/* 先找现成的 07 页；找不到就自己开一个。
   以前是"找不到就报错让人手动打开侧边栏"，但批量跑的时候前面那些 cdp 脚本
   会把标签关掉——一个测试要不要人肉配合，取决于它前面跑了什么，这种不稳定
   比失败本身更费时间。自己开页面，跑完自己关。 */
const find07 = async () => {
  for (let i = 0; i < 12; i++) {
    const t = (await list()).find((x) => /\/07\/popup\.html/.test(x.url || ''));
    if (t) return t;
    if (i === 0) {
      const url = `chrome-extension://${EXT_ID}/07/popup.html`;
      try { await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }); } catch (e) { /* 下面会超时报错 */ }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
};

const attach = async (t) => {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 0;
  const waiters = new Map();
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
  };
  const send = (method, params) => new Promise((r) => { const i = ++id; waiters.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' / ' + (r.result.exceptionDetails.exception || {}).description);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  return { ws, send, ev };
};

let t = await find07();
if (!t) { console.log('✗ 没找到侧边栏 07 页，先把侧边栏打开'); process.exit(1); }
let c = await attach(t);

const backup = await c.ev(`new Promise(r => chrome.storage.local.get(['m07_draft_v1','m07_done_v1'], r))`);
console.log('现有草稿：' + String(JSON.stringify(backup)).slice(0, 100));

try {
  const filled = await c.ev(`(() => {
    const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('accs', '甲户 1000000000000001\\n乙户 1900000000000001');
    set('cards', '4111111111111111 12/30 123\\n5555555555554444 12/30 456');
    return { a: document.getElementById('accs').value.length, c: document.getElementById('cards').value.length };
  })()`);
  check('填进去了', filled && filled.a > 10 && filled.c > 20, JSON.stringify(filled));

  /* 2.6.x 起草稿改存 sessionStorage 的 m07_mem_v1：卡号不能落盘，而 storage.local
     是写磁盘的。查 storage.local 会永远拿到 null——那不是草稿没保存，是查错了地方。
     写入是 saveDraftSoon() 的 400ms 防抖，机器忙时 1 秒可能还没落——所以轮询等，
     别用一次固定 sleep 赌时序（批量跑的时候就是这么挂的）。 */
  let stored = null;
  for (let i = 0; i < 20; i++) {
    stored = await c.ev(`(() => { try { return JSON.parse(sessionStorage.getItem('m07_mem_v1') || 'null'); } catch (e) { return null; } })()`);
    const cards = String((stored && stored.m07_draft_v1 && stored.m07_draft_v1.cards) || '');
    if (/4111111111111111/.test(cards)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  check('草稿已经写进 sessionStorage', !!(stored && /4111111111111111/.test(String(stored.m07_draft_v1 && stored.m07_draft_v1.cards || stored.cards || ''))), String(JSON.stringify(stored)).slice(0, 160));

  /* 真刷新 */
  await c.send('Page.reload', { ignoreCache: false }).catch(() => {});
  try { c.ws.close(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 2500));

  t = await find07();
  if (!t) throw new Error('刷新后找不到 07 页');
  c = await attach(t);
  await new Promise((r) => setTimeout(r, 1200));

  const after = await c.ev(`({ a: document.getElementById('accs').value, c: document.getElementById('cards').value })`);
  check('刷新后户还在', /1000000000000001/.test(after.a), String(JSON.stringify(after.a)).slice(0, 80));
  check('刷新后卡还在', /4111111111111111/.test(after.c) && /5555555555554444/.test(after.c), String(JSON.stringify(after.c)).slice(0, 80));

  const dom = await c.ev(`({
    wrap: !!document.getElementById('leftWrap'),
    copy: !!document.getElementById('copyLeftBtn'),
    hidden: document.getElementById('leftWrap') ? document.getElementById('leftWrap').classList.contains('hidden') : null
  })`);
  check('剩余卡区块和复制按钮都在', dom.wrap && dom.copy, JSON.stringify(dom));
  check('还没绑之前是收起的', dom.hidden === true, JSON.stringify(dom.hidden));
} finally {
  await c.ev(`new Promise(r => {
    const set = (id, v) => { const el = document.getElementById(id); if (!el) return; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('accs', ''); set('cards', '');
    chrome.storage.local.set(${JSON.stringify(backup || {})}, r);
  })`).catch(() => {});
  try { c.ws.close(); } catch (e) {}
}

console.log('');
if (bad) { console.log('✗ ' + bad + ' 项失败'); process.exit(1); }
console.log('✓ 草稿不丢全部通过');
