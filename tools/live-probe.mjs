/* 用 CDP 打一个页面：开 URL、等稳定、取回标题/地址/正文摘要，可选跑一段 JS。
 * 真机验收时的通用探针。只读，不点按钮。
 *
 * 用法：
 *   node tools/live-probe.mjs --port 9351 --url "https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=123"
 *   node tools/live-probe.mjs --port 9351 --url <url> --eval "location.href"
 *   node tools/live-probe.mjs --port 9351 --url <url> --wait 12000 --text
 */
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);

import { cdpPort } from './cdp-port.mjs';
const PORT = Number(cdpPort(opt('port')));
const URL_ = opt('url', 'about:blank');
const EXPR = opt('eval', '');
const WAIT = Number(opt('wait', '9000'));
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(BASE + '/json/list')).json();
const page = list.find((t) => t.type === 'page' && /^about:blank$/.test(t.url)) || list.find((t) => t.type === 'page');
if (!page) { console.error('没有可用的 page target'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上页面'))); });
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) return { __error: r.result.exceptionDetails.text };
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: URL_ });
await sleep(WAIT);

console.log('url:   ' + await evaluate('location.href'));
console.log('title: ' + await evaluate('document.title'));
if (has('text')) {
  const t = await evaluate("(document.body && document.body.innerText || '').replace(/\\n{2,}/g,'\\n').slice(0,1500)");
  console.log('--- 正文 ---');
  console.log(t);
}
if (EXPR) console.log('eval:  ' + JSON.stringify(await evaluate(EXPR), null, 1));
ws.close();
