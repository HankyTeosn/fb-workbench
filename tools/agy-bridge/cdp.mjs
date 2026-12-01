#!/usr/bin/env node
/**
 * cdp.mjs — 极简 CDP 客户端，操作 Antigravity 的 Electron renderer
 *
 * 用法：
 *   node cdp.mjs targets                     # 列目标
 *   node cdp.mjs eval "<js>"                 # 在当前页面求值
 *   node cdp.mjs shot <out.png>              # 截图
 *   node cdp.mjs find "<css>"                # 找元素
 *   node cdp.mjs click "<css>"               # 点元素
 *   node cdp.mjs clicktext "<文本>"          # 按文字点按钮
 *
 * 端口从 %APPDATA%\Antigravity\DevToolsActivePort 读。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { writeFileSync } from 'node:fs';

function devtoolsPort() {
  const p = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort');
  return readFileSync(p, 'utf8').split('\n')[0].trim();
}

async function http(path) {
  const r = await fetch(`http://127.0.0.1:${devtoolsPort()}${path}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`timeout: ${method}`));
        }
      }, 30000);
    });
  }
  close() {
    this.ws.close();
  }
}

/** 找到主页面 target（排除 data: / plugin:// / iframe） */
async function mainPageTarget() {
  const list = JSON.parse(await http('/json/list'));
  const pages = list.filter((t) => t.type === 'page' && !t.url.startsWith('data:'));
  const agy = pages.find((t) => t.url.includes('127.0.0.1') && t.url.includes('/c/'));
  return agy || pages[0];
}

async function withPage(fn) {
  const t = await mainPageTarget();
  if (!t) throw new Error('没有找到 Antigravity 页面 target');
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  try {
    return await fn(cdp, t);
  } finally {
    cdp.close();
  }
}

async function evaluate(cdp, expr) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${expr} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
  }
  return r.result.value;
}

// ---------- 子命令 ----------

const [cmd, ...args] = process.argv.slice(2);

switch (cmd) {
  case 'targets': {
    const list = JSON.parse(await http('/json/list'));
    for (const t of list) {
      console.log(`${t.type.padEnd(7)} ${(t.title || '').slice(0, 50).padEnd(52)} ${t.url.slice(0, 80)}`);
    }
    break;
  }

  case 'eval': {
    const out = await withPage((cdp) => evaluate(cdp, args.join(' ')));
    console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
    break;
  }

  case 'find': {
    const sel = args[0];
    const out = await withPage((cdp) =>
      evaluate(
        cdp,
        `
        const els = [...document.querySelectorAll(${JSON.stringify(sel)})];
        return els.slice(0, 40).map((el, i) => {
          const r = el.getBoundingClientRect();
          return {
            i,
            tag: el.tagName.toLowerCase(),
            id: el.id || undefined,
            cls: (el.className && typeof el.className === 'string') ? el.className.slice(0, 80) : undefined,
            text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 100),
            box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
            visible: r.width > 0 && r.height > 0,
          };
        });
      `,
      ),
    );
    console.log(JSON.stringify(out, null, 2));
    break;
  }

  case 'click': {
    const sel = args[0];
    const out = await withPage((cdp) =>
      evaluate(
        cdp,
        `
        const el = document.querySelector(${JSON.stringify(sel)});
        if (!el) return 'not found';
        el.scrollIntoView({block:'center'});
        el.click();
        return 'clicked: ' + (el.innerText || el.tagName).slice(0, 60);
      `,
      ),
    );
    console.log(out);
    break;
  }

  case 'clicktext': {
    // 按可见文本点：找最内层含该文本、且是 button/[role=button]/可点的元素
    const needle = args.join(' ');
    const out = await withPage((cdp) =>
      evaluate(
        cdp,
        `
        const needle = ${JSON.stringify(needle)};
        const all = [...document.querySelectorAll('button, [role="button"], a, div[tabindex], span, div')];
        const hits = all.filter(el => {
          const t = (el.innerText || '').replace(/\\s+/g,' ').trim();
          if (!t.includes(needle)) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) return false;
          // 只要最内层：没有子元素也含这文本
          const kids = [...el.children].some(c => {
            const ct = (c.innerText||'').replace(/\\s+/g,' ').trim();
            const cr = c.getBoundingClientRect();
            return ct.includes(needle) && cr.width > 4 && cr.height > 4;
          });
          return !kids;
        });
        if (!hits.length) return 'no element contains: ' + needle;
        // 优先 button/[role=button]，其次最靠后（通常是主操作）
        const ranked = hits.sort((a,b)=>{
          const sa = (a.tagName==='BUTTON'||a.getAttribute('role')==='button')?0:1;
          const sb = (b.tagName==='BUTTON'||b.getAttribute('role')==='button')?0:1;
          return sa-sb;
        });
        const el = ranked[0];
        el.scrollIntoView({block:'center'});
        el.click();
        const r = el.getBoundingClientRect();
        return JSON.stringify({clicked:(el.innerText||'').replace(/\\s+/g,' ').trim().slice(0,80), box:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], candidates: hits.length});
      `,
      ),
    );
    console.log(out);
    break;
  }

  case 'shot': {
    const outPath = args[0] || 'shot.png';
    await withPage(async (cdp) => {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(outPath, Buffer.from(r.data, 'base64'));
    });
    console.log(`saved: ${outPath}`);
    break;
  }

  case 'text': {
    const out = await withPage((cdp) =>
      evaluate(cdp, `return document.body.innerText.replace(/\\n{3,}/g,'\\n\\n').slice(0, ${Number(args[0] || 6000)});`),
    );
    console.log(out);
    break;
  }

  default:
    console.log(
      [
        'cdp.mjs — Antigravity renderer 操作',
        '',
        '  targets                 列 CDP 目标',
        '  text [N]                取页面正文（默认 6000 字）',
        '  eval "<js>"             在页面求值（async 包裹）',
        '  find "<css>"            查元素（含 box）',
        '  click "<css>"           点元素',
        '  clicktext "<文本>"        按可见文字点按钮',
        '  shot <out.png>          截图',
      ].join('\n'),
    );
    process.exit(cmd ? 1 : 0);
}
