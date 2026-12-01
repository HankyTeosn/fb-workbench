/* 02 列布局 · 选哪个标签页

   跑法：node tools/verify-m02-tab.mjs

   侧边栏是常驻的，用户在别的标签里切来切去时，「当前活动标签」根本不是 Ads Manager。
   原来 init() 只查 { active:true, currentWindow:true }，一切标签就诊断出错。
   现在 pickTab() 先在整窗里找 Ads Manager，再退回活动标签。

   这里把 02/popup.js 里的 ADSMANAGER 与 pickTab 原样抽出来，用 mock 的 chrome.tabs.query 验六种局面。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '02', 'popup.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

const at = SRC.indexOf('function pickTab(cb)');
if (at < 0) throw new Error('02/popup.js 里找不到 pickTab');
const end = SRC.indexOf('\n  }\n', at);
const PICK = SRC.slice(at, end + 4);

const ACTS = /var ADSMANAGER = (\/[^\n]*?\/[a-z]*);/.exec(SRC);
if (!ACTS) throw new Error('找不到 ADSMANAGER 定义');
const ADSMANAGER = eval(ACTS[1]);

/* 造一个 mock：query({}) 返回整窗，query({active:true,currentWindow:true}) 返回活动页 */
function mockChrome(all, active) {
  return {
    tabs: {
      query: (q, cb) => {
        if (q && q.active) cb(active ? [active] : []);
        else cb(all);
      },
    },
  };
}

function run(all, active) {
  const fn = new Function('chrome', 'ADSMANAGER', PICK + '\nreturn pickTab;');
  const pick = fn(mockChrome(all, active), ADSMANAGER);
  return new Promise((res) => pick(res));
}

const T = (id, url) => ({ id, url });
const ADS = (id) => T(id, 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1');
const OTHER = (id) => T(id, 'https://www.facebook.com/');

console.log('[1] 整窗里只有一个 Ads Manager');
{
  const got = await run([OTHER(1), ADS(2), OTHER(3)], OTHER(1));
  check('活动标签是别的页 → 选那个 Ads Manager，不是活动页', got && got.id === 2, JSON.stringify(got));
}

console.log('[2] 有多个 Ads Manager');
{
  const got = await run([ADS(1), ADS(2), OTHER(3)], ADS(2));
  check('其中一个正是活动页 → 选活动的那个', got && got.id === 2, JSON.stringify(got));

  const got2 = await run([ADS(1), ADS(2)], OTHER(3));
  check('活动页不是 Ads Manager → 选第一个 Ads Manager', got2 && got2.id === 1, JSON.stringify(got2));
}

console.log('[3] 一个 Ads Manager 都没有');
{
  const got = await run([OTHER(1), OTHER(2)], OTHER(2));
  check('退回当前活动标签（不在 Ads Manager 时页面要显示「不在广告管理工具」）', got && got.id === 2, JSON.stringify(got));

  const got2 = await run([], null);
  check('连活动标签都读不到 → null，不能抛', got2 === null, JSON.stringify(got2));
}

console.log('[4] 脏数据');
{
  const got = await run([
    { id: 9 },                                  /* 没有 url */
    { id: null, url: ADS(0).url },              /* 没有 id */
    null,
    ADS(5),
  ], null);
  check('没有 url / 没有 id / null 的条目跳过，仍然选中真的那个', got && got.id === 5, JSON.stringify(got));
}

console.log('[5] 源码守护');
{
  check('先查整窗（不带 active 过滤），才有「找到别的标签」的可能',
    /chrome\.tabs\.query\(\{\}, function \(all\)/.test(PICK), '');
  check('命中列表只收 url 能匹配的，且要有 id',
    /t && t\.id != null && t\.url && ADSMANAGER\.test\(t\.url\)/.test(PICK), '');
  check('没有命中才退回当前活动标签',
    PICK.indexOf('if (hits.length)') >= 0 && PICK.indexOf('chrome.tabs.query({ active: true, currentWindow: true }') > PICK.indexOf('if (hits.length)'), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 选标签页全部通过（${assertions} 项）`);
