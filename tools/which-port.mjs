#!/usr/bin/env node
/* 找出「哪个调试端口后面是一个真在跑的浏览器」，并记下来给其余脚本用。
   ----------------------------------------------------------------------------
   为什么需要这个：AdsPower 每次重启都换端口，写死的那个过两天就连不上。
   真正的端口写在 C:\.ADSPOWER_GLOBAL\cache\<环境>\DevToolsActivePort 第一行。

   缓存到 tools/.cdp-port 之后，别的脚本读它就行，不必每次重新探一遍。

   跑法：
     node tools/which-port.mjs             探测并打印
     node tools/which-port.mjs --save      探测并写进 tools/.cdp-port
     node tools/which-port.mjs --list      列出所有候选端口及存活情况

   优先级：命令行的 CDP_PORT 环境变量 > 探测到的活端口 > tools/.cdp-port 里的旧值。
   探测不到就退 1，不做"猜一个"这种假装成功的事。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CACHE_DIR = process.env.ADSPOWER_CACHE || 'C:\\.ADSPOWER_GLOBAL\\cache';
const PORT_FILE = path.join(HERE, '.cdp-port');
const EXT_ID = 'fnggmnngggdnhjjbjchfpkefcfoipepb';

const argv = process.argv.slice(2);
const SAVE = argv.includes('--save');
const LIST = argv.includes('--list');
const QUIET = argv.includes('--quiet');
const say = QUIET ? () => {} : (...a) => console.log(...a);
const sayErr = QUIET ? () => {} : (...a) => console.error(...a);

/* AdsPower 的每个环境目录里都有一个 DevToolsActivePort，第一行就是端口 */
function candidates() {
  const out = [];
  /* 手动起的实例（start-live.mjs）不在 AdsPower 的 cache 里，只认 CDP_PORT。
     它排最前：不用改文件，一个 env 就能指名要连哪个。 */
  const envPort = String(process.env.CDP_PORT || '').trim();
  if (/^\d+$/.test(envPort)) out.push({ port: envPort, env: '(CDP_PORT)', mtime: Number.MAX_SAFE_INTEGER });
  let dirs = [];
  try {
    dirs = fs.readdirSync(CACHE_DIR);
  } catch (e) {
    return out;
  }
  for (const d of dirs) {
    const f = path.join(CACHE_DIR, d, 'DevToolsActivePort');
    if (!fs.existsSync(f)) continue;
    const port = String(fs.readFileSync(f, 'utf8')).split(/\r?\n/)[0].trim();
    if (!/^\d+$/.test(port)) continue;
    let mtime = 0;
    try { mtime = fs.statSync(f).mtimeMs; } catch (e) { /* 刚被删 */ }
    out.push({ port, env: d, mtime });
  }
  /* 新的排前面：最近起过的那个最可能是老大正在用的 */
  return out.sort((a, b) => b.mtime - a.mtime);
}

/* 一个端口算活着：/json/version 回 200。顺便数一下有没有 FB 标签、装没装本扩展 */
async function probe(port) {
  try {
    const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) })).json();
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1200) })).json();
    const tabs = Array.isArray(list) ? list : [];
    return {
      alive: true,
      browser: v.Browser || '',
      fbTabs: tabs.filter((t) => String(t.url || '').includes('facebook.com')).length,
      ext: tabs.some((t) => String(t.url || '').includes(EXT_ID)),
      billing: tabs.filter((t) => String(t.url || '').includes('billing_hub')).length,
      total: tabs.length,
    };
  } catch (e) {
    return { alive: false };
  }
}

const cands = candidates();
if (!cands.length) {
  sayErr(`✗ ${CACHE_DIR} 下一个 DevToolsActivePort 都没有——AdsPower 没开过环境？`);
  sayErr('  手动起一个的话：node tools/start-live.mjs   然后把 CDP_PORT 设成它的端口。');
  process.exit(1);
}

if (LIST) {
  say(`候选端口 ${cands.length} 个（按 DevToolsActivePort 修改时间新→旧）：\n`);
  for (const c of cands) {
    const r = await probe(c.port);
    if (!r.alive) {
      say(`  ${String(c.port).padEnd(6)} ${c.env.padEnd(18)} 死`);
      continue;
    }
    const marks = [];
    if (r.ext) marks.push('装了本扩展');
    if (r.billing) marks.push(`账单页×${r.billing}`);
    if (r.fbTabs) marks.push(`FB 标签×${r.fbTabs}`);
    say(`  ${String(c.port).padEnd(6)} ${c.env.padEnd(18)} 活  ${r.browser}  ${marks.join(' · ') || '空白实例'}`);
  }
  process.exit(0);
}

/* 指名了 CDP_PORT 又活着，就用它——这是"优先"的本义。
   打分只在没指名的时候起作用：那时挑「装了本扩展 + 有账单页」，那是老大干活的环境。 */
let best = null;
const named = cands.find((c) => c.env === '(CDP_PORT)');
if (named) {
  const r = await probe(named.port);
  if (r.alive) best = { ...named, ...r, score: Infinity };
}
if (!best) {
  for (const c of cands) {
    if (c.env === '(CDP_PORT)') continue;
    const r = await probe(c.port);
    if (!r.alive) continue;
    const score = (r.ext ? 2 : 0) + (r.billing ? 2 : 0) + (r.fbTabs > 0 ? 1 : 0);
    if (!best || score > best.score) best = { ...c, ...r, score };
  }
}

if (!best) {
  sayErr('✗ 端口都连不上。AdsPower 是不是没把环境运行起来？（打开环境后它才会写端口）');
  process.exit(1);
}

const marks = [];
if (best.ext) marks.push('装了本扩展');
if (best.billing) marks.push(`账单页×${best.billing}`);
if (best.fbTabs) marks.push(`FB 标签×${best.fbTabs}`);

say(`端口 ${best.port}  ·  ${best.browser}`);
say(`  环境 ${best.env}  ${marks.join(' · ') || '空白实例'}  共 ${best.total} 个目标`);

if (SAVE) {
  fs.writeFileSync(PORT_FILE, String(best.port) + '\n', 'utf8');
  say(`  已记到 tools/.cdp-port（其余脚本会读它）`);
} else {
  say(`\n要让它记住：node tools/which-port.mjs --save`);
}

/* 给 shell 用：`export CDP_PORT=$(node tools/which-port.mjs --quiet)` */
/* --quiet 是给 `export CDP_PORT=$(node tools/which-port.mjs --quiet)` 用的：
   除了那个数字，一个字符都不能多。所以一进来就把 console 捂住，最后单独吐端口。 */
if (QUIET) process.stdout.write(String(best.port));
