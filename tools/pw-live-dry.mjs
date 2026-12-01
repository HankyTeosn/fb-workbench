/* Playwright 端到端试跑：连 AdsPower 里那个真浏览器，开一个自己的标签，
   走完「点添加支付方式 → 地区核对 → 下一页 → 卡表单出现」就停（dryStop，不填卡不保存）。
   验的是插件在真站上到底会不会被「这一屏没有地区/货币/时区」拦住。

   用法：node tools/pw-live-dry.mjs [--port 9352] [--account 编号] */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const PORT = cdpPort(arg('port', ''));
const WANT = arg('account', '');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'billing.js'), 'utf8');

/* 把 dryStop 运行时打开，并把要用到的函数挂到 window.__probe */
function instrumented(src) {
  const at = src.lastIndexOf('})();');
  if (at < 0) throw new Error('找不到 billing.js 的收尾，注入位置没了');
  const expose = `
  window.__probe = {};
  const _grab = (n, get) => { try { const f = get(); if (typeof f === 'function') window.__probe[n] = f; } catch (e) {} };
  _grab('bindCard', () => bindCard);
  _grab('accountRows', () => accountRows);
  _grab('rowById', () => rowById);
  _grab('clearDialogs', () => clearDialogs);
`;
  return src.slice(0, at) + expose + '\n' + src.slice(at);
}

const results = [];
const record = (name, ok, extra) => {
  results.push({ name, ok });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' → ' + extra : ''));
};

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
const ctx = browser.contexts()[0];
if (!ctx) throw new Error('连上了但没有浏览器上下文');

/* 从现有账单页借 URL：AdsPower 里可能开着好几个不同 business 的账单页，
   逐个试，挑第一个有「无卡且没停用」的户的。自己新开标签，不碰老大正在看的那个。 */
const donorUrls = [...new Set(ctx.pages()
  .map((p) => p.url())
  .filter((u) => /billing_hub\/accounts/.test(u)))];
if (!donorUrls.length) {
  console.log('✗ 没找到账单页标签：先在浏览器里打开「账单与支付 → 账户」这一页');
  await browser.close();
  process.exit(1);
}
console.log('候选账单页 ' + donorUrls.length + ' 个');

let page = null;
let url = '';
let rows = [];
let open = [];
for (const candidate of donorUrls) {
  const probePage = await ctx.newPage();
  probePage.setDefaultTimeout(120000);
  try {
    await probePage.goto(candidate, { waitUntil: 'domcontentloaded' });
    await probePage.waitForTimeout(4500);
    await probePage.evaluate("try{window.chrome=window.chrome||{};window.chrome.runtime=window.chrome.runtime||{};if(!window.chrome.runtime.onMessage)window.chrome.runtime.onMessage={addListener:function(){}};}catch(e){}true");
    await probePage.evaluate('try { delete window.__probe; } catch (e) {} true');
    await probePage.evaluate(instrumented(SRC));
    const has = await probePage.evaluate('typeof window.__probe === "object" && !!window.__probe && typeof window.__probe.bindCard === "function"');
    if (!has) { console.log('  · 注入失败，跳过：' + candidate.slice(0, 90)); await probePage.close(); continue; }
    const got = JSON.parse(await probePage.evaluate('JSON.stringify(window.__probe.accountRows().map(a => ({ id: a.id, method: a.method, disabled: a.disabled })))'));
    const free = got.filter((a) => a.method === 'unbound' && !a.disabled);
    console.log(`  · ${candidate.slice(60, 130)} → 账户 ${got.length} 个，可绑 ${free.length} 个`);
    if (free.length) { page = probePage; url = candidate; rows = got; open = free; break; }
    await probePage.close();
  } catch (e) {
    console.log('  · 打开失败，跳过：' + e.message);
    await probePage.close().catch(() => {});
  }
}
if (!page) {
  console.log('✗ 几个账单页都没有可绑的户');
  await browser.close();
  process.exit(1);
}
console.log('用这一页：' + url.slice(0, 110));
try {

  const target = WANT ? open.find((a) => a.id === WANT) : open[open.length - 1];
  if (!target) throw new Error('指定的户 ' + WANT + ' 不在可绑名单里');
  console.log('\n试跑户：' + target.id + '（dryStop：不填卡、不保存）\n');

  const r = await page.evaluate(async (args) => {
    try {
      return await window.__probe.bindCard(args);
    } catch (e) {
      return { ok: false, crashed: String(e && e.message || e) };
    }
  }, {
    actId: target.id,
    card: { holder: 'Alex Chen', number: '4000000000000002', expiry: '11/29', cvv: '321' },
    region: '中国香港',
    currency: '美元',
    timeZone: 'America/Sao_Paulo',
    tzLabel: '圣保罗',
    dryStop: true
  });

  const log = (r.log || []).join('\n');
  console.log('--- 日志 ---\n' + (log || '(空)') + '\n-----------\n');

  record('没被「没确认地区、货币和时区」拦住', !/没确认地区/.test(log), (log.match(/.*没确认地区.*/) || [''])[0]);
  record('没有崩', !r.crashed, r.crashed || '');
  const stoppedEarly = r.skipped === true;
  record('走到卡表单（或按页面提示正常跳过）', r.dry === true || stoppedEarly,
    r.dry ? '卡表单出现了' : (r.skipped ? '页面要求新建账户，已取消：' + r.reason : '结果 ' + JSON.stringify(r).slice(0, 160)));
  record('日志写明卡表单出现', /卡表单已出现/.test(log), (log.match(/.*卡表单已出现.*/) || [''])[0]);
  record('这一屏没有地区控件时照样往下走', !/没确认地区/.test(log) && (r.dry === true || stoppedEarly), '');
} finally {
  await page.close().catch(() => {});
  await browser.close().catch(() => {});
}

const bad = results.filter((x) => !x.ok);
console.log(bad.length ? `✗ ${bad.length} 项失败` : '✅ 真实浏览器试跑通过');
process.exit(bad.length ? 1 : 0);
