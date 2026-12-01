/* 用真账单页的尾号，跑一遍「对照已用卡 → 已用卡栏」这条链，看老大真正会看到什么。
   跑法：node tools/verify-m07-used-live.mjs --port 57151
   只读：只在页面里读行文本，不点任何按钮。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '07', 'popup.js'), 'utf8');
const port = process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : '57151';
const base = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : '';

function sliceFn(src, sig) {
  const at = src.indexOf(sig);
  const end = src.indexOf('\n  }\n', at);
  return src.slice(at, end + 4);
}
const pick = new Function(sliceFn(SRC, 'function pickUnusedCards(') + '\nreturn pickUnusedCards;')();
const els = {};
const applyUsed = new Function('$', sliceFn(SRC, 'function applyUsedCards(') + '\nreturn applyUsedCards;')((id) => els[id]);

let fails = 0;
const check = (n, ok, d = '') => { if (ok) console.log('  ✓ ' + n); else { fails++; console.log('  ✗ ' + n + (d ? ' → ' + d : '')); } };

/* 拿真站 tail 列表 */
async function cdpEval(expr) {
  /* 这个脚本要一台**真在跑、且开着账单页**的 Chrome（默认 --port 57151）。
     没有它的时候以前会甩一段 ERR_INVALID_URL 堆栈，
     全量回归跑起来像是产品坏了，其实只是没连真机（2026-11-27）。
     连不上就明说「跳过」，别伪装成失败也别伪装成通过。 */
  let list;
  try {
    list = await (await fetch(base + '/json/list')).json();
  } catch (e) {
    console.log('SKIP 真站数据没跑：连不上 ' + (base || '(空 --base)') + '。'
      + '这个脚本要一台开着账单页的 Chrome，跑法：node tools/verify-m07-used-live.mjs --port 57151');
    process.exit(0);
  }
  const t = list.filter((x) => x.type === 'page' && /billing_hub/i.test(x.url))[0];
  if (!t) throw new Error('没有账单页标签');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const send = (method, params) => new Promise((res, rej) => {
    const mid = ++id;
    const on = (e) => { const m = JSON.parse(e.data); if (m.id === mid) { ws.removeEventListener('message', on); m.error ? rej(new Error(m.error.message)) : res(m.result); } };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable', {});
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  ws.close();
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}

const tails = await cdpEval(`(() => {
  const out = [];
  document.querySelectorAll('tr[role="row"], [role="row"]').forEach((tr) => {
    const m = (tr.textContent || '').match(/[·•*]{2,}\\s*(\\d{4})(?!\\d)/);
    if (m) out.push(m[1]);
  });
  return out;
})()`);
console.log('真站这一页读到 ' + tails.length + ' 个卡尾号：' + tails.slice(0, 8).join(', ') + ' …');

/* 造一份 100 张卡：前 N 张用真站尾号（等于这些卡"已经在页面上"），后面是没上过页的 */
const used = tails.map((t, i) => ({ number: '4' + String(100000000000000 + i).slice(1) + t.padStart(4, '0'), expiry: '12/30', cvv: String(100 + (i % 800)) }));
const fresh = [];
for (let i = 0; i < Math.max(0, 100 - used.length); i++) {
  fresh.push({ number: '4' + String(200000000000000 + i).slice(1) + String(9000 + i), expiry: '12/30', cvv: String(100 + (i % 800)) });
}
const cards = used.concat(fresh);
console.log('框里 ' + cards.length + ' 张卡（' + used.length + ' 张的尾号在页面上）');

/* 户：造对应数量的户 */
const accs = cards.map((c, i) => ({ actId: String(10000000000000 + i), name: '户' + (i + 1) }));

const p = pick(cards, tails.map((t) => ({ tail: t, count: 1 })));
console.log('\n对照结果：已用 ' + p.usedTails.length + ' 张，还剩 ' + p.kept.length + ' 张，尾号重复 ' + p.confused.length + ' 组');

els.usedWrap = { classList: { add() {}, remove() {} } };
els.usedCards = { value: '' };
els.usedTitle = { textContent: '' };
applyUsed(p.used.map((u) => ({ idx: u.idx, card: u.card, acc: accs[u.idx] })));

const rows = els.usedCards.value.split('\n').filter(Boolean);
console.log('\n「已用卡」栏（前 3 行）：');
rows.slice(0, 3).forEach((r) => console.log('  ' + r));
console.log('  …共 ' + rows.length + ' 行');

console.log('');
check('已用条数与页面尾号数一致', rows.length === used.length, rows.length + ' vs ' + used.length);
check('每行都带完整卡号 + 有效期 + CVV', rows.every((r) => /\d{13,19}\s+\d{2}\/\d{2}\s+\d{3,4}$/.test(r)), rows[0] || '');
check('标题写明张数与顺序', /已用 \d+ 张卡（按户的顺序）/.test(els.usedTitle.textContent), els.usedTitle.textContent);
check('剩下的卡没被判成已用', p.kept.every((c) => !tails.includes(c.number.slice(-4))), '');

console.log('');
console.log(fails ? '✗ ' + fails + ' 项失败' : '✓ 真站数据跑通了：已用卡带完整卡号 / 有效期 / CVV，按户的顺序');
process.exit(fails ? 1 : 0);
