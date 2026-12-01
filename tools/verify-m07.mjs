/* 07 批量绑卡 · 实机验证

   跑法：node tools/verify-m06.mjs

   本机没有 FB 登录态，所以这里验的是「没令牌/没标签页时也不崩，且把原因说清楚」，
   以及导出表的解析与界面切换。真机接口要在装了扩展、打开 Ads Manager 的浏览器里点。 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(EXT, 'docs', 'screenshots');

function extensionId(dir) {
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const hex = createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome for Testing', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

const CHROME = findChromium();
if (!CHROME) { console.error('✗ 找不到 Chromium'); process.exit(1); }

let failures = 0;
const record = (name, pass, detail = '') => {
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
        const hs = this.handlers.get(msg.method);
        if (hs) hs.forEach((h) => { try { h(msg.params); } catch {} });
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上：' + url)), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }
      }, 15000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  errors() {
    return this.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  }
}

const EXT_ID = extensionId(EXT);
const children = [];

async function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-m07-'));
  const port = 9600 + Math.floor(Math.random() * 60);
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    `--load-extension=${EXT}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let version = null;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) { version = await r.json(); break; }
    } catch {}
    await sleep(200);
  }
  if (!version) throw new Error('CDP 没起来');
  return { browser: await CDP.connect(version.webSocketDebuggerUrl), port, profile };
}

async function openPage(session, url) {
  const t = await session.browser.send('Target.createTarget', { url });
  let target;
  for (let i = 0; i < 80; i++) {
    const list = await (await fetch(`http://127.0.0.1:${session.port}/json/list`)).json();
    target = list.find((x) => x.id === t.targetId);
    if (target && target.webSocketDebuggerUrl) break;
    await sleep(100);
  }
  if (!target) throw new Error('页面没打开：' + url);
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(700);
  return cdp;
}
async function main() {
  const session = await startBrowser();
  const page = await openPage(session, `chrome-extension://${EXT_ID}/07/popup.html`);
  await sleep(1000);

  const title = await page.evaluate(`document.querySelector('h1').textContent`);
  record('07 页面能打开', title === '批量绑卡', title);

  /* 卡原文解析：用户实际粘的那种格式 */
  const parsed = await page.evaluate(`(() => {
    const box = document.getElementById('cards');
    box.value = [
      '卡号: 5273750000000009 有效期: 12/28 CVV: 096',
      '卡号: 5273750000000017 有效期: 08/29 CVV: 738',
      '卡号: 5273750000000025 有效期: 05/29 CVV: 249',
    ].join('\\n');
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return document.getElementById('cardHint').textContent;
  })()`);
  record('从原文里认出三张卡', /3 张卡/.test(parsed), parsed);

  const combos = await page.evaluate(`(() => {
    const g = (id) => { const el = document.getElementById(id); return el ? { v: el.value, opts: Array.from(el.options).map(o => o.textContent.trim() + '=' + o.value) } : null; };
    return { region: g('cardRegion'), currency: g('cardCurrency'), tz: g('cardTz') };
  })()`);
  record('地区默认中国香港', combos.region && combos.region.v === '中国香港', String(combos.region && combos.region.v));
  record('货币默认美元', combos.currency && combos.currency.v === '美元', String(combos.currency && combos.currency.v));
  record('时区默认新德里 +5.5', combos.tz && combos.tz.v === 'Asia/Kolkata', String(combos.tz && combos.tz.v));
  record('预设四个：新德里 +5.5 / 圣保罗 -3 / 新加坡 +8 / 卡拉奇 +5',
    !!combos.tz && combos.tz.opts.length === 4
      && combos.tz.opts.some((o) => o.indexOf('Asia/Kolkata') >= 0)
      && combos.tz.opts.some((o) => o.indexOf('America/Sao_Paulo') >= 0)
      && combos.tz.opts.some((o) => o.indexOf('Asia/Singapore') >= 0)
      && combos.tz.opts.some((o) => o.indexOf('Asia/Karachi') >= 0),
    JSON.stringify(combos.tz && combos.tz.opts));

  /* 打开「展示全部时区」开关：37 个偏移、每组两个城市、总量 ≥ 60 */
  const all = await page.evaluate(`(() => {
    const box = document.getElementById('tzAll');
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    const sel = document.getElementById('cardTz');
    const groups = Array.from(sel.querySelectorAll('optgroup'));
    return {
      groups: groups.length,
      total: sel.options.length,
      maxPerGroup: Math.max(...groups.map(g => g.querySelectorAll('option').length)),
      hasSao: !!sel.querySelector('option[value="America/Sao_Paulo"]'),
      hasSg: !!sel.querySelector('option[value="Asia/Singapore"]'),
      firstLabel: groups.length ? groups[0].label : '',
      lastLabel: groups.length ? groups[groups.length - 1].label : '',
    };
  })()`);
  record('全部时区：按偏移分成 30+ 组', all.groups >= 30, String(all.groups));
  record('全部时区：总量 60 个以上', all.total >= 60, String(all.total));
  record('每个偏移最多两个城市', all.maxPerGroup <= 2, String(all.maxPerGroup));
  record('全部时区里仍有圣保罗与新加坡', all.hasSao && all.hasSg, JSON.stringify(all));

  /* 关掉开关回到三个预设 */
  const back = await page.evaluate(`(() => {
    const box = document.getElementById('tzAll');
    box.checked = false;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return document.getElementById('cardTz').options.length;
  })()`);
  record('关掉开关回到四个预设', back === 4, String(back));

  /* 时区候选清单：页面下拉显示的可能是「卡拉奇（GMT+05:00）」，也可能是预设里的
     「卡拉奇 +5」，选中靠的是候选词能不能在这些写法里找到。以前是独立的
     tzCandidates()，现在并进 billingProfile()——测试跟着改，别测早已删掉的函数。 */
  {
    const src = fs.readFileSync('06/billing.js', 'utf8');
    const CONSTS = [
      'const norm =', 'const escRe =', 'const TZ_ALIAS =', 'const REGION_NAMES =', 'const CURRENCY_NAMES =',
    ].map((head) => {
      const a = src.indexOf(head);
      if (a < 0) throw new Error('切不到 ' + head);
      const eol = src.indexOf('\n', a);
      /* 只认 `= {` 才是对象字面量。escRe 的正则字符类里也有 `{`（/[.*+?^${}()|[\]\\]/），
         按「同行有没有 {」判就会从字符类中间切开，切出畸形源码 →
         new Function 报 Invalid regular expression: missing /。 */
      const objAt = src.indexOf('= {', a);
      if (objAt < 0 || objAt > eol) return src.slice(a, eol < 0 ? src.length : eol).trim();
      const braceAt = objAt + 2;
      let depth = 0;
      let inStr = null;
      for (let j = braceAt; j < src.length; j++) {
        const c = src[j];
        if (inStr) { if (c === '\\') { j++; continue; } if (c === inStr) inStr = null; continue; }
        if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return src.slice(a, j + 1) + ';'; }
      }
      throw new Error('括号没配平 ' + head);
    }).join('\n');
    const FNS = [
      'function tzAliasOf(', 'function expandProfileValue(', 'function billingProfile(',
    ].map((sig) => {
      const a = src.indexOf(sig);
      if (a < 0) throw new Error('切不到 ' + sig);
      let depth = 0;
      let inStr = null;
      for (let j = src.indexOf('{', a); j < src.length; j++) {
        const c = src[j];
        if (inStr) { if (c === '\\') { j++; continue; } if (c === inStr) inStr = null; continue; }
        if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return src.slice(a, j + 1); }
      }
      throw new Error('括号没配平 ' + sig);
    }).join('\n');
    const m = new Function(CONSTS + '\n' + FNS + '\nreturn { billingProfile, TZ_ALIAS, tzAliasOf };')();
    record('中英城市对照表覆盖 60+ 城市', Object.keys(m.TZ_ALIAS).length >= 60, String(Object.keys(m.TZ_ALIAS).length));
    record('布宜诺斯艾利斯能认出中文名', (m.tzAliasOf('America/Argentina/Buenos_Aires') || []).indexOf('布宜诺斯艾利斯') >= 0, '');

    /* 页面标签带上偏移（「卡拉奇 +5」），直接整串去比对一定选不上 —— 必须剥掉尾巴 */
    const stripped = m.billingProfile({ timeZone: 'Asia/Karachi', tzLabel: '卡拉奇 +5.5' });
    record('剥掉标签尾巴的偏移', stripped.tz.indexOf('卡拉奇 +5.5') < 0 && stripped.tz.indexOf('卡拉奇') >= 0, JSON.stringify(stripped.tz));

    const cases = [
      ['卡拉奇 +5', 'Asia/Karachi', '卡拉奇（GMT+05:00）'],
      ['圣保罗 -3', 'America/Sao_Paulo', '圣保罗（GMT-03:00）'],
      ['新加坡 +8', 'Asia/Singapore', '新加坡（GMT+08:00）'],
      ['Karachi +5', 'Asia/Karachi', 'Karachi (GMT+05:00)'],
    ];
    const bad = cases.filter(([label, tz, page]) => {
      const list = m.billingProfile({ tzLabel: label, timeZone: tz });
      return !list.tz.some((w) => page.indexOf(w) >= 0);
    });
    record('时区候选能匹配页面写法', bad.length === 0, bad.map((c) => c[2]).join(' / '));
  }
  /* 抄错一位要当场拦住，不要等到 FB 上被拒 */
  const bad = await page.evaluate(`(() => {
    const box = document.getElementById('cards');
    const good = box.value;
    box.value = '卡号: 5273750000000001 有效期: 12/28 CVV: 096';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const ac = document.getElementById('accs');
    ac.value = 'Sample Account 190000000000084';
    document.getElementById('bindOneBtn').click();
    const hintText = document.getElementById('cardHint').textContent;
    box.value = good;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return hintText;
  })()`);
  record('卡号抄错时被自检拦住', /卡自检没过/.test(bad), bad);

  /* 账户行三种写法都要认 */
  const accForms = await page.evaluate(`(() => {
    const ac = document.getElementById('accs');
    ac.value = ['1900000000000072', '编号：1900000000000073', 'Sample Account 190000000000084'].join('\\n');
    ac.dispatchEvent(new Event('input', { bubbles: true }));
    return ac.value.split('\\n').length;
  })()`);
  record('三种账户写法都接受', accForms === 3, String(accForms));

  /* 没有账单页时点绑定：给可执行提示，并把卡信息清掉 */
  await page.evaluate(`(() => {
    const ac = document.getElementById('accs');
    ac.value = 'Sample Account 190000000000084';
    ac.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('bindOneBtn').click();
  })()`);
  await sleep(1800);
  const bindHint = await page.evaluate(`document.getElementById('cardHint').textContent`);
  const left = await page.evaluate(`document.getElementById('cards').value`);
  record('没有账单页时给出可执行提示', /账单与支付|billing_hub|完成 0\/1/.test(bindHint), bindHint);
  /* 卡框现在的语义是「用掉的才清，没用到的一律留着」（07/popup.js:578-581）。
     这一轮一张都没发出去绑，三张卡必须原样留在框里 —— 清空等于把老大粘进来的卡吞掉。 */
  const keptLines = String(left).split('\n').filter((s) => s.trim()).length;
  record('一张都没绑成时卡不能被吞掉', keptLines === 3, JSON.stringify(left));
  const logRows = await page.evaluate(`document.querySelectorAll('#bindLog .item').length`);
  record('日志里记了这次尝试', logRows >= 1, String(logRows));

  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, '20261104-m07-card.png'), Buffer.from(shot.data, 'base64'));

  const errs = page.errors();
  record('页面没有未捕获异常', errs.length === 0, errs[0] || '');

  console.log(failures ? `✗ ${failures} 项失败` : '✅ 全部通过');
  children.forEach((c) => { try { c.kill(); } catch {} });
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('✗ 运行失败：' + e.message);
  children.forEach((c) => { try { c.kill(); } catch {} });
  process.exit(1);
});