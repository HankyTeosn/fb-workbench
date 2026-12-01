#!/usr/bin/env node
/* 发布署名一致性。
   ----------------------------------------------------------------------------
   这个测试防的是「署名漂」：manifest 改了作者，界面还写着别人；或者新加一个
   页面忘了带署名；或者 cleaner 把署名当成冗余删掉。

   为什么要专门一个测试：署名不会让任何功能失败，所以它坏掉的时候没人会
   发现——直到发布出去被别人问「这是谁做的」。属于典型的静默失效。

   四处必须一致：
     1. manifest.json          author + action.default_title + homepage_url
     2. 界面上用户能打开的页面  <span class="byline">王老吉团队</span> + title 说明
     3. 关于页 ui/about.html    署名块 + 仓库链接
     4. 文档                    README / AUTHORS / LICENSE / package.json

   download-hub.html 不算：它是 hub 标签的容器，页头只有三个子页签，
   本身没有品牌行，署名由外壳和它嵌的 03/04 各自负责。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const AUTHOR = '王老吉团队';
const REPO = 'https://github.com/HankyTeosn/fb-workbench';

let pass = 0;
const fails = [];

function check(cond, msg, got) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fails.push(msg);
    console.log('  ✗ ' + msg + (got === undefined ? '' : '  → ' + JSON.stringify(got)));
  }
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ---------- 1. manifest ---------- */

console.log('\n[1] manifest.json');
{
  const m = JSON.parse(read('manifest.json'));
  check(m.author === AUTHOR, `author = ${AUTHOR}`, m.author);
  check(
    typeof m.action?.default_title === 'string' && m.action.default_title.includes(AUTHOR),
    '图标悬停标题带署名',
    m.action?.default_title
  );
  check(m.homepage_url === REPO, 'homepage_url 指向仓库', m.homepage_url);
}

/* ---------- 2. 界面 ---------- */

/* 用户会直接打开的每个页面，含关于页。新增页面时这里也要加一行——
   忘了加，署名就静默没了，这正是本测试要拦的。 */
const PAGES = [
  '01/workbench.html',
  '02/popup.html',
  '03/popup.html',
  '04/center.html',
  '04/popup.html',
  '05/popup.html',
  '06/popup.html',
  '07/popup.html',
  'ui/shell.html',
  'ui/panel.html',
  'ui/about.html',
];

console.log('\n[2] 界面署名');
for (const file of PAGES) {
  if (!fs.existsSync(path.join(ROOT, file))) {
    check(false, file + ' 不存在（页面被移走了？本测试的清单要跟着改）');
    continue;
  }
  const text = read(file);
  const tag = text.match(/<span class="byline"[^>]*>[^<]*<\/span>/);
  if (!tag) {
    check(false, file + ' 缺署名');
    continue;
  }
  const hasText = tag[0].includes('>' + AUTHOR + '<');
  const hasTip = tag[0].includes(`title="${AUTHOR} · MIT License"`);
  check(hasText && hasTip, file + ' 署名完整', hasText ? (hasTip ? 'ok' : '缺 title 说明') : '文字不对');
}

/* 署名必须每页只有一处：出现两处说明有人复制粘贴时手滑了 */
console.log('\n[3] 每页只有一处署名');
for (const file of PAGES) {
  if (!fs.existsSync(path.join(ROOT, file))) continue;
  const n = (read(file).match(/class="byline"/g) || []).length;
  check(n === 1, file + ' 署名数 = 1', n);
}

/* ---------- 4. 关于页 ---------- */
/* 关于页是用户唯一能看到完整项目信息的地方，不能被当成可删的装饰 */

console.log('\n[4] 关于页 ui/about.html');
{
  const about = read('ui/about.html');
  const js = read('ui/about.js');
  const css = read('ui/about.css');

  check(/<h1>FB 全能工作台<\/h1>/.test(about), '标题是产品名');
  check(about.includes(AUTHOR), '写了作者');
  check(about.includes('MIT License'), '写了许可');
  check(about.includes(REPO), '写了仓库地址');
  check(/id="repoLink"/.test(about) && /chrome\.tabs\.create/.test(js), '仓库链接走 chrome.tabs.create');
  check(/getManifest\(\)\.version/.test(js), '版本号从 manifest 读，不写死');
  check(/v\d+\.\d+\.\d+/.test(about), 'HTML 里留版本字面量给 check.mjs / bump-version.mjs');
  check(css.length > 1200, '关于页有自己的样式表', css.length);

  /* 七个模块一个都不能少：关于页漏了谁，用户就不知道有这个功能 */
  const missing = ['m01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07'].filter(
    (id) => !new RegExp('>' + id + '<').test(about)
  );
  check(missing.length === 0, '七个模块都列了', missing);

  /* 数据处理口径必须写在页面上，不能只写在 README 里 */
  check(/本机/.test(about), '说明了本地处理');
}

/* ---------- 5. 导出器的「使用说明」 ---------- */

console.log('\n[5] 使用说明里的「关于」');
{
  const wb = read('01/workbench.js');
  check(
    wb.includes(`FB 全能工作台 · ${AUTHOR} · MIT License`),
    '使用说明写了作者与许可'
  );
  check(/github\.com\/HankyTeosn\/fb-workbench/.test(wb), '使用说明写了仓库地址');
}

/* ---------- 6. 文档 ---------- */

console.log('\n[6] 文档');
for (const file of ['README.md', 'AUTHORS', 'LICENSE']) {
  check(read(file).includes(AUTHOR), file + ' 写了 ' + AUTHOR);
}
{
  const pkg = JSON.parse(read('package.json'));
  check(pkg.author === AUTHOR, 'package.json author', pkg.author);
  check(pkg.license === 'MIT', 'package.json license = MIT', pkg.license);
  check(pkg.repository?.url?.includes('fb-workbench') || pkg.homepage === REPO, 'package.json 指向仓库',
    pkg.repository?.url || pkg.homepage);
}

/* ---------- 7. 版面预算 ---------- */

/* 署名体积上限：10.5px 字，五个汉字在 400px 弹窗里应该 ≤70px。
   这里只做静态估算（无法在不启浏览器时拿到真实像素），真实像素由
   tools/e2e.mjs 的 [1.2] 一节量。
   估算方式：字号 × 字符数 × 1.0（汉字是全角，比英文宽一倍多，取保守值）。 */
console.log('\n[7] 版面预算');
{
  const px = Math.round(10.5 * AUTHOR.length * 1.0);
  check(px <= 70, `署名估算宽度 ${px}px ≤ 70px`, px);
  check(px / 400 <= 0.18, `占 400px 弹窗 ${(px / 400 * 100).toFixed(1)}% ≤ 18%`, px);
}

/* ---------- 汇总 ---------- */

console.log('');
if (fails.length) {
  console.log(`  ✗ ${fails.length} 条失败，${pass} 条通过`);
  process.exitCode = 1;
} else {
  console.log(`✓ 署名一致性全部通过（${pass} 条）`);
}
