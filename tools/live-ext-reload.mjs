/* 让已经装着的扩展自己重载一次（等价于 chrome://extensions 里点 ⟳）。
 * 之后就着新代码的扩展页做真机验证。
 *   node tools/live-ext-reload.mjs --port 9352
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const EXT = opt('ext', 'fnggmnngggdnhjjbjchfpkefcfoipepb');
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const created = await (await fetch(BASE + '/json/new?chrome-extension://' + EXT + '/07/popup.html', { method: 'PUT' })).json();
  const id = created.id;
  const ws = new WebSocket(created.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上扩展页'))); });
  await new Promise((res, rej) => {
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === 1) res(m);
    });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'chrome.runtime.reload()', returnByValue: true } }));
    setTimeout(() => rej(new Error('reload 调用超时')), 8000);
  }).catch((e) => console.log('（reload 调用回落：' + e.message + '）'));
  console.log('已发出扩展重载');
  await sleep(2500);
  await fetch(BASE + '/json/close/' + id).catch(() => {});
  await sleep(800);
  const after = await (await fetch(BASE + '/json/list')).json();
  const still = after.filter((t) => /chrome-extension:/.test(t.url));
  console.log('重载后扩展页 target：' + still.length + ' 个');
  process.exit(0);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
