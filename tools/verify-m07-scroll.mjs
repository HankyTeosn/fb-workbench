/* 无限滚动守护：账单列表一次只渲 20 行，不往下滚就看不到后面的户。
   老大贴 90 户时，如果插件只看第一屏，后 70 户全被判「这一页没有」——
   表现出来就是「批量绑卡老停下来」。 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, '..', '06', 'billing.js'), 'utf8');

let assertions = 0, failures = 0;
const check = (name, ok, detail) => {
  assertions++;
  if (ok) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

console.log('[1] 找滚动容器');
{
  check('有 scroller()', /function scroller\(\)/.test(SRC), '');
  check('按 overflowY 判定滚动容器', /\/\(auto\|scroll\)\/\.test\(cs\.overflowY\)/.test(SRC), '');
  check('按行数挑最像列表的那个', /n > bestN && n > 3/.test(SRC), '');
}

console.log('[2] 单户定位会往下滚');
{
  check('有 locateRow()', /async function locateRow\(/.test(SRC), '');
  check('先看当前 DOM，没有再滚', /function locateRow[\s\S]{0,200}rowById\(want\)[\s\S]{0,200}scroller\(\)/.test(SRC), '');
  check('从顶部开始滚', /function locateRow[\s\S]{0,400}sc\.scrollTop = 0/.test(SRC), '');
  check('滚到底才认没有', /function locateRow[\s\S]{0,900}sc\.scrollTop === before\) break/.test(SRC), '');
  check('没找到就把滚动位置还回去', /function locateRow[\s\S]{0,1400}if \(!row\) sc\.scrollTop = old/.test(SRC), '');
}

console.log('[3] 全量收集边滚边收（列表会回收滚出去的行）');
{
  check('有 collectRows()', /async function collectRows\(/.test(SRC), '');
  check('用 Map 按编号去重累积', /function collectRows[\s\S]{0,400}new Map\(\)/.test(SRC), '');
  check('每滚一步收一次', /function collectRows[\s\S]{0,900}grab\(\);\s*if \(sc\.scrollTop === before\) break/.test(SRC), '');
}

console.log('[4] 绑卡时找不到这一户不能直接判死');
{
  check('bindCard 里会 locateRow', /note && note\('这一屏没有 '[\s\S]{0,80}locateRow\(o\.actId\)/.test(SRC), '');
  const at = SRC.indexOf('if (!row && !onDetailsPage) {');
  check('先等一下再滚，顺序对', at > 0 && SRC.indexOf('await locateRow', at) > at, '');
}

console.log('[5] 读账户和读尾号都走全量');
{
  check('listAccounts 只读这一屏，不翻到底', /case 'listAccounts': return \{ accounts: accountRows\(\) \}/.test(SRC), '');
  check('listAccounts 没有偷偷滚动', !/case 'listAccounts'[\s\S]{0,120}(collectRows|locateRow)/.test(SRC), '');
  check('cardTails 走 collectRows', /case 'cardTails'[\s\S]{0,800}await collectRows\(\)/.test(SRC), '');
  check('cardTails 的尾号来自同一行', /accounts\.forEach\(\(a\) => \{ if \(a\.tail\)/.test(SRC), '');
  check('有 findAccount 单户查询', /case 'findAccount'/.test(SRC), '');
  check('findAccount 只用滚动定位那一户', /case 'findAccount'[\s\S]{0,600}await locateRow\(want\)/.test(SRC), '');
}

console.log('');
if (failures) { console.log('✗ ' + failures + ' 项失败 / 共 ' + assertions + ' 项'); process.exit(1); }
console.log('✓ 无限滚动处理全部到位（' + assertions + ' 项）');
