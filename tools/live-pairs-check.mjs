/* 真机验证 07 批量绑卡的三个新东西：
 *   1) 户 ↔ 卡 左右配对列表按顺序铺开
 *   2) 填进去的户和卡在刷新后还在（storage.session 草稿）
 *   3) 已完成的配对会被记下来（done 记录）
 *
 * 会新开一个扩展页标签、填假数据、刷新、读回，最后关掉自己开的标签。
 * 用的卡号是测试用占位号，不提交任何请求。
 *
 *   node tools/live-pairs-check.mjs --port 9352
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const EXT = opt('ext', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ACCS = '1111111111111111\n2222222222222222\n3333333333333333';
const CARDS = [
  '卡号: 4111111111111111 有效期: 12/28 CVV: 123',
  '卡号: 5555555555554444 有效期: 11/29 CVV: 456',
  '卡号: 4242424242424242 有效期: 10/30 CVV: 789',
].join('\n');

(async () => {
  const before = await (await fetch(BASE + '/json/list')).json();
  const created = await (await fetch(BASE + '/json/new?chrome-extension://' + EXT + '/07/popup.html', { method: 'PUT' })).json();
  const id = created.id;
  console.log('打开扩展页：' + id);

  const ws = new WebSocket(created.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上'))); });
  let seq = 0;
  const send = (expression, await_p = true) => new Promise((res, rej) => {
    const my = ++seq;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== my) return;
      ws.removeEventListener('message', onMsg);
      m.error ? rej(new Error(m.error.message)) : res(m.result.result && m.result.result.value);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: await_p } }));
    setTimeout(() => rej(new Error('超时')), 15000);
  });

  await sleep(1200);
  await send('location.reload()').catch(() => {});
  await sleep(1800);

  const has = await send('!!document.getElementById("pairs")');
  if (!has) throw new Error('页面上没有 #pairs —— 扩展还没重新加载，先点 chrome://extensions 里的 ⟳');

  /* 1) 填数据 + 触发 input，看配对列表 */
  await send(`(() => {
    const a = document.getElementById('accs'), c = document.getElementById('cards');
    a.value = ${JSON.stringify(ACCS)};
    c.value = ${JSON.stringify(CARDS)};
    a.dispatchEvent(new Event('input', { bubbles: true }));
    c.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(900);

  const pairs = await send(`(() => {
    const rows = Array.from(document.querySelectorAll('#pairs .pair-row'));
    return {
      count: rows.length,
      text: rows.map((r) => r.innerText.replace(/\\s+/g, ' ').trim()),
      height: document.getElementById('pairs').clientHeight,
      scrollH: document.getElementById('pairs').scrollHeight,
      counter: (document.getElementById('pairCount') || {}).textContent,
    };
  })()`);
  console.log('\n配对列表：' + pairs.count + ' 行（' + pairs.counter + '），可视高 ' + pairs.height + ' / 内容高 ' + pairs.scrollH);
  pairs.text.forEach((t) => console.log('  ' + t));

  /* 2) 草稿：等防抖落盘，再读 sessionStorage。
     2.6.x 起草稿从 storage.session 挪到了页面自己的 sessionStorage（键 m07_mem_v1，
     见 07/popup.js 的 memArea）：卡号不能落盘，而 storage.session 在部分 Chrome
     版本里仍会被写进 profile。读 storage.session 拿到的一直是 undefined。 */
  let draft = null;
  for (let i = 0; i < 16; i++) {
    await sleep(250);
    draft = await send(`(() => { try {
      const all = JSON.parse(sessionStorage.getItem('m07_mem_v1') || 'null');
      const d = all && all.m07_draft_v1;
      return d ? { accs: (d.accs || '').split('\\n').filter(Boolean).length, cards: (d.cards || '').split('\\n').filter(Boolean).length, region: d.region, tz: d.tz } : null;
    } catch (e) { return null; } })()`);
    if (draft) break;
  }
  console.log('\n草稿已存：' + JSON.stringify(draft));

  /* 3) 刷新后还在吗 */
  await send('location.reload()').catch(() => {});
  await sleep(2200);
  const restored = await send(`(() => ({
    accs: document.getElementById('accs').value.split('\\n').filter(Boolean).length,
    cards: document.getElementById('cards').value.split('\\n').filter(Boolean).length,
    rows: document.querySelectorAll('#pairs .pair-row').length,
  }))()`);
  console.log('刷新后：户 ' + restored.accs + ' 行 / 卡 ' + restored.cards + ' 行 / 配对 ' + restored.rows + ' 行');

  /* 4) done 记录：写一条再刷新，看配对行有没有标「已完成」 */
  await send(`(() => { try {
    const all = JSON.parse(sessionStorage.getItem('m07_mem_v1') || '{}') || {};
    all.m07_done_v1 = ['1111111111111111|1111'];
    sessionStorage.setItem('m07_mem_v1', JSON.stringify(all));
    return true;
  } catch (e) { return false; } })()`);
  await send('location.reload()').catch(() => {});
  await sleep(2200);
  const doneView = await send(`(() => {
    const rows = Array.from(document.querySelectorAll('#pairs .pair-row'));
    return {
      done: rows.filter((r) => r.className.indexOf('done') >= 0).length,
      first: rows.length ? rows[0].innerText.replace(/\\s+/g, ' ').trim() : '',
    };
  })()`);
  console.log('已完成标记：' + doneView.done + ' 行标了「已完成」；第一行 → ' + doneView.first);

  /* 清理：抹掉这次塞进去的测试数据，再关标签 */
  await send(`(() => { try { sessionStorage.removeItem('m07_mem_v1'); return true; } catch (e) { return false; } })()`);
  await fetch(BASE + '/json/close/' + id).catch(() => {});
  console.log('\n测试数据已清除，标签已关闭');

  const okPair = pairs.count === 3 && pairs.scrollH >= pairs.height && /1111111111111111/.test(pairs.text[0] || '') && /1111/.test(pairs.text[0] || '');
  const okDraft = draft && draft.accs === 3 && draft.cards === 3;
  const okRestore = restored.accs === 3 && restored.cards === 3 && restored.rows === 3;
  const okDone = doneView.done === 1;
  console.log('\n结果：配对 ' + (okPair ? '✓' : '✗') + '  草稿 ' + (okDraft ? '✓' : '✗') + '  刷新恢复 ' + (okRestore ? '✓' : '✗') + '  已完成标记 ' + (okDone ? '✓' : '✗'));
  process.exit(okPair && okDraft && okRestore && okDone ? 0 : 1);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
