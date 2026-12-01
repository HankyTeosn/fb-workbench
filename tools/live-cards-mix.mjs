/* 真机验证：三种卡台排版贴进侧边栏，对出来的配对视图是不是 3 张卡。
   跑法：node tools/live-cards-mix.mjs --port 57151 */
import { chromium } from 'playwright';
import { cdpPort } from './cdp-port.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const PORT = cdpPort(opt('port'));
const EXT = opt('id', 'fnggmnngggdnhjjbjchfpkefcfoipepb');

const MIX = [
  'Card number: 5249000000000860 Expiry date: 07/29 CVV: 105',
  '卡号: 5249000000006212 有效期: 10/29 CVV: 028',
  '5249000000002991',
  '563',
  '05/29',
].join('\n');

/* 三行分开那种，安全码写在有效期前面 */
const THREE = ['5249000000002991', '563', '05/29'].join('\n');

let fails = 0;
const check = (n, ok, d = '') => { if (ok) console.log('  ✓ ' + n); else { fails++; console.log('  ✗ ' + n + (d ? ' → ' + d : '')); } };

const browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT, { timeout: 120000 });
const ctx = browser.contexts()[0];
const page = await ctx.newPage();
try {
  await page.goto('chrome-extension://' + EXT + '/07/popup.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#cards', { timeout: 20000 });

  const read = () => page.evaluate(() => ({
    count: (document.getElementById('pairCount') || {}).textContent || '',
    rows: document.querySelectorAll('#pairs .pair-row').length,
    log: (document.getElementById('cardsIssues') || {}).textContent || '',
  }));

  const fill = async (text) => {
    await page.evaluate((t) => {
      const el = document.getElementById('cards');
      el.value = t;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, text);
    await page.waitForTimeout(300);
    return read();
  };

  console.log('[1] 三种格式混贴');
  const a = await fill(MIX);
  check('配对视图认出 3 张卡', /0 户 \/ 3 卡/.test(a.count), a.count);
  check('铺了 3 行', a.rows === 3, String(a.rows));

  console.log('[2] 只有三行分开那一种');
  const b = await fill(THREE);
  check('三行分开也认成 1 张', /0 户 \/ 1 卡/.test(b.count), b.count);

  console.log('[3] 安全码写在前面的裸写');
  const c = await fill('4111111111111111 123 12/25');
  check('安全码在前也认', /0 户 \/ 1 卡/.test(c.count), c.count);

  console.log('[4] 夹一行看不懂的');
  const d = await fill('4111111111111111 12/30 123\n随便写点什么\n5555555555554444 12/30 123');
  check('两张卡都认出来', /0 户 \/ 2 卡/.test(d.count), d.count);

  /* 收尾：把测试数据从草稿里抹掉，别留在老大的侧边栏里 */
  await page.evaluate(() => {
    const el = document.getElementById('cards');
    el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    try { sessionStorage.removeItem('m07_mem_v1'); } catch (e) {}
  });
  await page.waitForTimeout(200);
} finally {
  await page.close();
  await browser.close().catch(() => {});
}

console.log('');
console.log(fails ? '✗ ' + fails + ' 项失败' : '✓ 真扩展里三种排版都认得');
process.exit(fails ? 1 : 0);
