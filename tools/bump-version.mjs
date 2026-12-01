/* 改版本号：manifest.json + 界面上写死的字面量，一条命令改完并回读。

   跑法：
     node tools/bump-version.mjs 2.7.52          # 改到 2.7.52
     node tools/bump-version.mjs 2.7.52 --dry    # 只看会改哪些地方

   为什么要有这个：改版本最容易漏掉某个 popup。漏了以后界面上写着旧号，
   而扩展卡片是新号，用户看着就是「版本号显示错误」。
   漏不掉的办法有两条，这里是第二条：
     - 运行时：shared/js/ui.js 的 stampVersions() 读 getManifest() 覆盖显示（06 早就这么干）
     - 静态：HTML 里留字面量喂 tools/check.mjs，本脚本负责把它们一起改

   只动两种东西：
     1. manifest.json 的 version 字段
     2. .html 里 `>v1.2.3` 这种标签正文的版本号（跟 check.mjs 的扫描口径一致）
   顺带删掉 manifest.json 里不该有的 version_name —— Chrome 会拿它顶替版本号显示。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = path.join(ROOT, 'manifest.json');

const VERSION_RE = /^\d+\.\d+\.\d+(\.\d+)?$/;

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (entry.name === '.backup' || entry.name === '.tmp') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && full.toLowerCase().endsWith('.html')) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

const target = String(process.argv[2] || '').trim();
const dry = process.argv.includes('--dry');

if (!VERSION_RE.test(target)) {
  console.error('用法：node tools/bump-version.mjs 2.7.52 [--dry]');
  console.error('  版本号得是 1.2.3 或 1.2.3.4，Chrome 不接受别的前缀。');
  process.exit(1);
}

/* ---------- 1. manifest.json ---------- */

const raw = fs.readFileSync(MANIFEST, 'utf8');
const manifest = JSON.parse(raw);
const before = String(manifest.version || '');
const changes = [];

if (before === target) {
  console.log(`manifest 已经是 ${target}，不动。`);
} else {
  manifest.version = target;
  changes.push(`manifest.json: version ${before || '(空)'} → ${target}`);
}

/* Chrome 把 version_name 当版本号显示在扩展卡片上；探针残留就是这么上去的。 */
if (Object.prototype.hasOwnProperty.call(manifest, 'version_name')) {
  changes.push(
    `manifest.json: 删掉 version_name=${JSON.stringify(manifest.version_name)}` +
      '（Chrome 会拿它顶替 version 显示在扩展卡片上）'
  );
  delete manifest.version_name;
}

/* ---------- 2. 界面上的字面量 ---------- */

/* 跟 tools/check.mjs 同一个口径：只看标签正文里的 >vX.Y.Z。
   不看 JS 里的字符串，也不看注释。 */
/* 只认版本号专用节点（class="ver" / id="ver" 的标签正文），跟 tools/check.mjs 同一条口径。
   正文允许带前缀说明（「通用视频下载器 v2.7.51」）；捕获组 3 是那段说明，4 才是版本号。
   别的正文里的 vX.Y.Z 不动 —— 01/workbench.html 里的「与 v1.8.0 一致」是历史对比说明。 */
const LITERAL_RE = /<(\w+)((?:[^>]*\b(?:class|id)="(?:[^"]*\b)?ver\b[^"]*")[^>]*)>([^<]{0,60}?)v(\d+\.\d+\.\d+)/g;

for (const file of walk(ROOT, [])) {
  const text = fs.readFileSync(file, 'utf8');
  let hits = 0;
  const next = text.replace(LITERAL_RE, (all, tag, attrs, lead, ver) => {
    if (ver === target) return all;
    hits++;
    return '<' + tag + attrs + '>' + lead + 'v' + target;
  });
  if (!hits) continue;
  changes.push(`${rel(file)}: ${hits} 处 v… → v${target}`);
  if (!dry) fs.writeFileSync(file, next, 'utf8');
}

/* ---------- 3. 落盘 + 回读 ---------- */

if (!changes.length) {
  console.log(`没有需要改的地方（已经是 ${target}）。`);
  process.exit(0);
}

console.log(dry ? '会改这些地方（--dry，没写盘）：' : '改了这些地方：');
for (const line of changes) console.log('  · ' + line);

if (dry) process.exit(0);

fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

/* 回读：光说改完不算，得看见。 */
const back = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
let bad = 0;
if (String(back.version) !== target) {
  console.error(`✗ manifest 回读是 ${JSON.stringify(back.version)}，不是 ${target}`);
  bad++;
}
if (Object.prototype.hasOwnProperty.call(back, 'version_name')) {
  console.error('✗ manifest 里 version_name 还在：' + JSON.stringify(back.version_name));
  bad++;
}
for (const file of walk(ROOT, [])) {
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(LITERAL_RE)) {
    if (m[4] === target) continue;
    console.error(`✗ ${rel(file)} 还写着 v${m[4]}`);
    bad++;
  }
}

if (bad) {
  console.error(`共 ${bad} 处没改干净`);
  process.exit(1);
}
console.log(`✓ 版本号已统一到 ${target}（manifest + 界面字面量，回读确认）`);
console.log('  扩展卡片上的版本要重载后才刷新：chrome://extensions → 点一下刷新。');
