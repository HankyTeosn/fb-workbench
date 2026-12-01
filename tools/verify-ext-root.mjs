// 扩展根目录体检：Chrome「加载已解压的扩展程序」到底能不能过。
//
// 为什么要有这个文件：
//   2026-11-26 用户报「拓展无法导入浏览器了」。查下来是我在仓库根目录跑了一次
//   python（那一次 import 了仓库里的 .py），产生了一个 __pycache__ 目录。
//   Chrome 对扩展根目录有一条硬规则：
//     Cannot load extension with file or directory name __pycache__.
//     Filenames starting with "_" are reserved for use by the system.
//   根目录只要有任何一个以 _ 开头的条目，整个扩展就装不进去，而 manifest 本身
//   完全合法——所以光校验 manifest 的 JSON 永远看不出这个错。
//
// 这个脚本把「装得进去」的几条前提都摆到测试里：
//   · 根目录不许有 _ 开头的条目（Chrome 的保留前缀）
//   · 根目录不许有 __pycache__ / *.pyc（我跑 python 的副作用）
//   · 根目录不许留 .crx / .pem（打包产物不该躺在扩展目录里）
//   · manifest.json 是合法 JSON，manifest_version / version / name 对
//   · manifest 里点名的每个文件都真的在（少一个 Chrome 整个装不进）
//   · version_name 不许残留 probe- 前缀（排查脚本以前的副作用）
//
// 跑法：node tools/verify-ext-root.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const fails = [];
let n = 0;

process.on('exit', () => {
  if (!fails.length) {
    console.log('\n✓ 扩展根目录体检通过（' + n + ' 项）');
    return;
  }
  console.log('\n✗ ' + fails.length + ' 项没过（共 ' + n + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exitCode = 1;
});

function ok(name, cond, extra) {
  n++;
  if (cond) return;
  fails.push(name + (extra ? '：' + extra : ''));
}

/* ---------- 一、根目录的条目名 ---------- */

const entries = fs.readdirSync(ROOT, { withFileTypes: true });
const names = entries.map((e) => e.name);

const under = names.filter((x) => x.charAt(0) === '_');
ok('根目录没有 _ 开头的文件或目录（Chrome 保留前缀，有一个就装不进）',
  under.length === 0, under.join('、') + ' ← 改名或移出扩展目录');

const pycache = names.filter((x) => /^__pycache__$|\.pyc$/i.test(x));
ok('根目录没有 __pycache__ / *.pyc（跑 python 的副作用）',
  pycache.length === 0, pycache.join('、') + ' ← 删掉；以后跑 python 用 python -B');

const artifacts = names.filter((x) => /\.(crx|pem)$/i.test(x));
ok('根目录没有 .crx / .pem 残留', artifacts.length === 0, artifacts.join('、'));

ok('根目录有 manifest.json', names.indexOf('manifest.json') >= 0);

/* ---------- 二、manifest 本身 ---------- */

let m = null;
let parseErr = '';
try {
  m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
} catch (e) {
  parseErr = e && e.message;
}
ok('manifest.json 是合法 JSON', !!m, parseErr);
if (!m) {
  /* manifest 都读不出来，后面那些检查没有意义 */
} else {

ok('manifest_version 是 3', m.manifest_version === 3, String(m.manifest_version));
ok('version 形如 1~4 段数字', /^\d+(\.\d+){0,3}$/.test(String(m.version || '')), String(m.version));
ok('name 非空', !!String(m.name || '').trim());
/* version_name 是 Chrome 扩展卡片上显示的「版本号」那一格。
   它存在时 Chrome 就显示它而不是 version —— 所以只要有人往这里塞了
   非版本号的东西（老排查脚本塞的是 probe-xxxx），用户在卡片上看到的
   就是一串英文，而不是 2.7.50。

   判定改成按语义：要么没有这个键，要么它必须长得像个版本号。
   只查 probe- 前缀不够 —— 换个名字塞进去，症状一模一样。 */
{
  const vn = m.version_name;
  const hasVn = Object.prototype.hasOwnProperty.call(m, 'version_name');
  const looksLikeVersion = /^\d+(\.\d+){0,3}$/.test(String(vn || ''));
  ok('有 version_name 的话，它得长成版本号（否则扩展卡片上显示的是它）',
    !hasVn || looksLikeVersion,
    hasVn ? JSON.stringify(vn) + ' ← Chrome 会拿它顶替 version 显示在扩展卡片上'
      : '(没有这个键，卡片显示 version=' + String(m.version || '') + ')');
}

/* ---------- 三、manifest 点名的文件都得在 ---------- */

const need = [];
function push(p, why) {
  if (!p) return;
  need.push({ p: String(p), why: why });
}

push((m.background || {}).service_worker, 'background.service_worker');
push((m.background || {}).page, 'background.page');
push((m.action || {}).default_popup, 'action.default_popup');
push((m.side_panel || {}).default_path, 'side_panel.default_path');
push((m.options_ui || {}).page, 'options_ui.page');
push(m.options_page, 'options_page');

for (const k of Object.keys(m.icons || {})) push(m.icons[k], 'icons.' + k);

for (const cs of m.content_scripts || []) {
  for (const js of cs.js || []) push(js, 'content_scripts.js');
  for (const css of cs.css || []) push(css, 'content_scripts.css');
}

for (const war of m.web_accessible_resources || []) {
  for (const r of war.resources || []) {
    if (r.indexOf('*') >= 0) continue; /* 通配的没法逐个查 */
    push(r, 'web_accessible_resources');
  }
}

const missing = [];
for (const it of need) {
  const full = path.join(ROOT, it.p);
  let okFile = false;
  try {
    const st = fs.statSync(full);
    okFile = st.isFile() && st.size > 0;
  } catch (e) {
    okFile = false;
  }
  if (!okFile) missing.push(it.p + '（' + it.why + '）');
}
ok('manifest 点名的文件都在且不是 0 字节', missing.length === 0, missing.join('、'));

/* 图标单独再确认一次尺寸能打开——0 字节已经在上面挡了，这里只看文件头对不对。
   PNG 头 89 50 4E 47。Chrome 对坏图标报「Could not load icon」，也装不进。 */
const badIcon = [];
for (const k of Object.keys(m.icons || {})) {
  const p = path.join(ROOT, String(m.icons[k]));
  try {
    const b = fs.readFileSync(p);
    const png = b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    if (!png) badIcon.push(m.icons[k] + '（不是 PNG）');
  } catch (e) {
    badIcon.push(m.icons[k] + '（读不到）');
  }
}
ok('图标都是真 PNG', badIcon.length === 0, badIcon.join('、'));

/* ---------- 四、content_scripts 的 matches 得是 https 的 facebook 域 ----------
   写错一个正规表达式，Chrome 也整个装不进。这里只查「里面有没有 facebook」。 */
const badMatch = [];
for (const cs of m.content_scripts || []) {
  for (const u of cs.matches || []) {
    if (!/^https:\/\/[^/]*facebook\.com\//.test(String(u))) badMatch.push(String(u));
  }
}
ok('content_scripts.matches 都是 https 的 facebook 域', badMatch.length === 0, badMatch.join('、'));
}
