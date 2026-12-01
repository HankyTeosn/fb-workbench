import { setTimeout as sleep } from 'node:timers/promises';

const port = process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : '57151';
const base = 'http://127.0.0.1:' + port;

async function j(path) {
  const r = await fetch(base + path);
  if (!r.ok) throw new Error(path + ' -> ' + r.status);
  return r.json();
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.waits = new Map(); }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new CDP(ws);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && c.waits.has(m.id)) { const w = c.waits.get(m.id); c.waits.delete(m.id); w(m); }
    };
    return c;
  }
  send(method, params = {}, timeout = 20000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.waits.delete(id); rej(new Error('CDP 超时 ' + method)); }, timeout);
      this.waits.set(id, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

const targets = await j('/json/list');
const pages = targets.filter((t) => t.type === 'page' && /billing_hub/i.test(t.url));
console.log('账单页数量：' + pages.length);
if (!pages.length) { console.log('没找到账单页，先打开它'); process.exit(1); }
const tgt = pages[0];
console.log('用：' + tgt.url.slice(0, 110));
const c = await CDP.open(tgt.webSocketDebuggerUrl);
await c.send('Runtime.enable');

const dump = await c.eval(`(() => {
  const rows = Array.from(document.querySelectorAll('tr[role="row"], [role="row"]'));
  const out = [];
  rows.slice(0, 6).forEach((tr, i) => {
    const cells = Array.from(tr.querySelectorAll('td,[role="cell"],[role="gridcell"]')).filter(c => !c.querySelector('td,[role="cell"],[role="gridcell"]'));
    out.push({
      i,
      cellCount: cells.length,
      textContent: (tr.textContent || '').slice(0, 300),
      innerText: (tr.innerText || '').slice(0, 300),
      cells: cells.map(c => ({ t: (c.innerText || '').slice(0, 80), tc: (c.textContent || '').slice(0, 80) }))
    });
  });
  return out;
})()`);

dump.forEach((r) => {
  console.log('\n--- 行 ' + r.i + '  cells=' + r.cellCount);
  console.log('textContent: ' + JSON.stringify(r.textContent));
  console.log('innerText  : ' + JSON.stringify(r.innerText));
  r.cells.forEach((c, j) => console.log('  cell[' + j + '] inner=' + JSON.stringify(c.t) + ' text=' + JSON.stringify(c.tc)));
});

c.close();
