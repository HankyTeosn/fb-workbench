#!/usr/bin/env node
/* ui/about.js 的三个函数。
   ----------------------------------------------------------------------------
   关于页是一个「打开就不动了」的静态页，所以它坏掉的时候没有报错、没有白屏，
   只有一句「怎么没反应」——链接点不开、版本号是旧的。
   这两件事都是发布门面，值得单独盯。

   这个脚本切函数出来在沙箱里跑（about.js 顶层直接调 getElementById，
   在 node 里跑不了），常量与正则都从源码切，不手抄。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'ui', 'about.js'), 'utf8');

const fails = [];
process.on('exit', () => {
  if (fails.length) {
    console.log('  ✗ ' + fails.length + ' 条失败');
    process.exitCode = 1;
  }
});

function ok(label, cond, got) {
  if (cond) console.log('  ✓ ' + label);
  else {
    fails.push(label);
    console.log('  ✗ ' + label + (got === undefined ? '' : ' → ' + JSON.stringify(got)));
  }
}
function eq(label, a, b) {
  ok(label + (a === b ? '' : '：期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)), a === b, a);
}

// 从 sig 起按花括号配平切一个函数
function sliceFn(src, sig) {
  const i = src.indexOf(sig);
  if (i < 0) throw new Error('找不到：' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('括号没配平：' + sig);
}

const FN_STAMP = sliceFn(SRC, 'function stampVersion() {');
const FN_OPEN = sliceFn(SRC, 'function openRepo(link) {');
const FN_WIRE = sliceFn(SRC, 'function wireRepoLink() {');

/* 造一个沙箱：document / chrome / window 三样都由调用方给，
   这样每个用例能精确控制「拿得到 manifest 吗」「tabs 会抛吗」。 */
function sandbox(o) {
  const opts = o || {};
  const calls = { creates: [], opens: [], listeners: [] };
  const els = opts.els || {};

  const document = {
    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(els, id) ? els[id] : null;
    },
  };

  const chrome = 'chrome' in opts ? opts.chrome : {
    runtime: { getManifest: () => ({ version: '9.9.9' }) },
    tabs: {
      create(v) {
        calls.creates.push(v);
        if (opts.createThrows) throw new Error('没有 tabs 权限');
      },
    },
  };

  const window = {
    open(...a) {
      calls.opens.push(a);
    },
  };

  const fn = new Function('document', 'chrome', 'window',
    FN_STAMP + '\n' + FN_OPEN + '\n' + FN_WIRE + '\n' +
    'return { stampVersion, openRepo, wireRepoLink };');
  const mod = fn(document, chrome, window);
  return { mod, calls, els };
}

function mkLink(href) {
  const handlers = [];
  return {
    attrs: { href: href },
    getAttribute(k) {
      return this.attrs[k] === undefined ? null : this.attrs[k];
    },
    addEventListener(type, handler) {
      handlers.push({ type: type, handler: handler });
    },
    handlers: handlers,
    fire() {
      let prevented = false;
      const event = { preventDefault() { prevented = true; } };
      handlers.forEach((h) => h.handler(event));
      return prevented;
    },
  };
}

function mkVer(text) {
  return { textContent: text };
}

// ── stampVersion ──────────────────────────────────────────
console.log('\n[1] stampVersion');
{
  const el = mkVer('v0.0.1');
  const b = sandbox({ els: { verLine: el } });
  b.mod.stampVersion();
  eq('版本号取 manifest 的，加 v 前缀', el.textContent, 'v9.9.9');
}
{
  /* 拿不到 manifest（这页被当普通网页打开）时不能清空 —— 宁可显示旧数字 */
  const el = mkVer('v2.7.52');
  const b = sandbox({
    els: { verLine: el },
    chrome: { runtime: { getManifest() { throw new Error('不是扩展环境'); } } },
  });
  b.mod.stampVersion();
  eq('拿不到 manifest 时保留字面量', el.textContent, 'v2.7.52');
}
{
  /* manifest 在但 version 是空的：也不该把页面改成 "vundefined" */
  const el = mkVer('v2.7.52');
  const b = sandbox({
    els: { verLine: el },
    chrome: { runtime: { getManifest: () => ({}) } },
  });
  b.mod.stampVersion();
  eq('version 为空时保留字面量', el.textContent, 'v2.7.52');
}
{
  /* 页面结构变了、verLine 不在了：不能抛 */
  const b = sandbox({ els: {} });
  let threw = null;
  try {
    b.mod.stampVersion();
  } catch (e) {
    threw = e;
  }
  ok('没有 verLine 也不抛', threw === null, threw && threw.message);
}

// ── openRepo ─────────────────────────────────────────────
console.log('\n[2] openRepo');
{
  const link = mkLink('https://github.com/HankyTeosn/fb-workbench');
  const b = sandbox({});
  b.mod.openRepo(link);
  eq('开标签页一次', b.calls.creates.length, 1);
  eq('地址就是链接的 href', b.calls.creates[0].url, 'https://github.com/HankyTeosn/fb-workbench');
  eq('成功时不走 window.open', b.calls.opens.length, 0);
}
{
  const link = mkLink('https://github.com/HankyTeosn/fb-workbench');
  const b = sandbox({ createThrows: true });
  let threw = null;
  try {
    b.mod.openRepo(link);
  } catch (e) {
    threw = e;
  }
  ok('开标签页失败不往外抛', threw === null, threw && threw.message);
  eq('失败回落 window.open', b.calls.opens.length, 1);
  eq('回落用原地址', b.calls.opens[0][0], 'https://github.com/HankyTeosn/fb-workbench');
  eq('回落新窗口', b.calls.opens[0][1], '_blank');
  eq('回落带 noopener', b.calls.opens[0][2], 'noopener');
}
{
  /* href 空着：什么都不做，别开一个空白标签页 */
  const b = sandbox({});
  b.mod.openRepo(mkLink(''));
  eq('空 href 不开标签页', b.calls.creates.length, 0);
}

// ── wireRepoLink ─────────────────────────────────────────
console.log('\n[3] wireRepoLink');
{
  const link = mkLink('https://github.com/HankyTeosn/fb-workbench');
  const b = sandbox({ els: { repoLink: link } });
  b.mod.wireRepoLink();
  eq('绑了一个 click 监听', link.handlers.length, 1);
  eq('监听的是 click', link.handlers[0].type, 'click');

  /* 关键：必须 preventDefault，否则扩展页里会先按 <a target="_blank"> 走一遍
     ——那一遍在弹窗里打不开，还可能把页面顶掉 */
  const prevented = link.fire();
  ok('点了之后 preventDefault', prevented === true);
  eq('点了之后开标签页', b.calls.creates.length, 1);
  eq('开的是同一个地址', b.calls.creates[0].url, 'https://github.com/HankyTeosn/fb-workbench');
}
{
  /* 页面被改过、repoLink 不在了：不能抛 */
  const b = sandbox({ els: {} });
  let threw = null;
  try {
    b.mod.wireRepoLink();
  } catch (e) {
    threw = e;
  }
  ok('没有 repoLink 也不抛', threw === null, threw && threw.message);
}

// ── 顶层接线：把整份 about.js 真跑一遍 ───────────────────
/* 之前这里只做 `/^stampVersion\(\);$/m.test(SRC)` —— 文本匹配。
   把两句初始化包进 `if (false) { … }` 仍然全绿，因为那两行还在文件里。
   所以改成真的执行整份脚本：跑完看版本号有没有被覆盖、链接有没有绑上监听。
   这一条能同时抓住「忘了调」「调了但被包死」「HTML 没引脚本」三种漏。 */
console.log('\n[4] 顶层接线（真跑整份 about.js）');
{
  const els = {
    verLine: mkVer('v0.0.1'),
    repoLink: mkLink('https://example.test/repo'),
  };
  const chrome = {
    runtime: { getManifest: () => ({ version: '9.9.9' }) },
    tabs: { create(v) { madeCreates.push(v); } },
  };
  const madeCreates = [];
  let threw = null;
  try {
    /* 整份脚本进 new Function：顶层两句调用照原样执行。
       这比匹配文本强——包进 if (false)、或者删掉调用，都会在这里露出来。 */
    new Function('document', 'chrome', 'window', SRC)(
      { getElementById: (id) => (Object.prototype.hasOwnProperty.call(els, id) ? els[id] : null) },
      chrome,
      { open() {} },
    );
  } catch (e) {
    threw = e;
  }
  ok('整份脚本跑完不抛', threw === null, threw && threw.message);
  eq('顶层真的把版本号改成了 manifest 那份', els.verLine.textContent, 'v9.9.9');
  eq('顶层真的给仓库链接绑上了监听', els.repoLink.handlers.length, 1);
  /* 真点一下：证明绑的是能开的那个，不是空函数 */
  if (els.repoLink.handlers.length) els.repoLink.fire();
  eq('点一下真的开标签页', madeCreates.length, 1);
  eq('点一下开的是 href 那个地址', madeCreates[0] && madeCreates[0].url, 'https://example.test/repo');
  ok('点一下拦了默认跳转', els.repoLink.fire(), '应返回 preventDefault 被调用');
}

// ── 源码层面的守护 ───────────────────────────────────────
console.log('\n[5] 源码守护');
{
  ok('没有把地址写死在 js 里（走 DOM 的 href）', !/github\.com/.test(SRC));
  ok('没有在 about.js 里写死版本号', !/v\d+\.\d+\.\d+/.test(SRC));
  ok('没有用 eval / new Function 拉外部代码', !/\beval\s*\(/.test(SRC));
}

// ── HTML 得真的把脚本引进来 ─────────────────────────────
console.log('\n[6] 关于页 HTML');
{
  const HTML = fs.readFileSync(path.join(ROOT, 'ui', 'about.html'), 'utf8');
  ok('HTML 引了 about.js', HTML.indexOf('src="about.js"') >= 0);
  ok('HTML 引了 about.css', HTML.indexOf('href="about.css"') >= 0);
  ok('HTML 里有 verLine', HTML.indexOf('id="verLine"') >= 0);
  ok('HTML 里有 repoLink', HTML.indexOf('id="repoLink"') >= 0);
  ok('脚本在 body 末尾（DOM 已就绪，不需要 DOMContentLoaded）', /about\.js"[^>]*><\/script>\s*<\/body>/i.test(HTML));
}

// ── 汇总 ─────────────────────────────────────────────────
console.log('');
if (!fails.length) console.log('✓ 关于页脚本全部通过');
