/* 选择器实际选项优先级、卡号脱敏。更完整的三项回读回归见 verify-m07-billing-selection.mjs。 */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = fs.readFileSync(new URL('../06/billing.js', import.meta.url), 'utf8');
const context = {
  window: {},
  location: { pathname: '/billing_hub/accounts', href: 'https://billing.invalid/billing_hub/accounts' },
  chrome: { runtime: { onMessage: { addListener() {} } } },
};
const anchor = /^  chrome\.runtime\.onMessage\.addListener\(/m;
assert.match(source, anchor);
vm.runInNewContext(source.replace(anchor, (line) => 'globalThis.api = { matchOption, mask };\n' + line), context);
const { matchOption, mask } = context.api;
const select = (wants, texts) => matchOption(wants, texts.map(textContent => ({ textContent })))?.textContent ?? null;

assert.equal(select(['元'], ['欧元', '美元', '港币']), null);
assert.equal(select(['美元'], ['欧元', ' 美元 USD ', '港币']), ' 美元 USD ');
assert.equal(select(['港币', 'HKD'], ['港币 · HKD', 'HKD']), 'HKD');
assert.equal(select(['USD'], ['xUSDX', 'SGD', '台币']), null);
assert.equal(select(['Singapore'], ['Asia/Shanghai GMT+08:00', 'Asia/Singapore GMT+08:00']), 'Asia/Singapore GMT+08:00');
assert.equal(select(['Singapore'], ['Asia/Shanghai GMT+08:00']), null);
assert.equal(select(['美元'], []), null);
assert.equal(mask('1234567'), '****');
assert.equal(mask(''), '****');
assert.equal(mask(null), '****');
assert.equal(mask('4111111111111111'), '411111 **** **** 1111');
assert.equal(mask('4111 1111-1111 1111'), '411111 **** **** 1111');
assert.equal(mask('378282246310005'), '378282 **** **** 0005');
console.log('✓ 账单页选项匹配与卡号脱敏 13 项全部通过');
