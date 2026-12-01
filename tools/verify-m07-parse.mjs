/* 07 绑卡 · 文本解析与卡号自检

   跑法：node tools/verify-m07-parse.mjs

   这五个函数决定：
     - 用户贴进来的卡有没有被读对（读错 = 绑一张不存在的卡）
     - 贴进来的户 ID 有没有读对（读错 = 把卡绑到别人户上）
     - 明显有问题的卡有没有在上传前被拦下（Luhn / CVV 位数 / 过期 / 重复）

   它们错了全都不会报错，只会安静地少一行、多一行、或者绑错。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '07', 'popup.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function sliceFn(src, signature, indent = '  ') {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n' + indent + '}\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + indent.length + 2);
}

function harness() {
  const BODY = [
    sliceFn(SRC, 'function parseCards('),
    sliceFn(SRC, 'function parseAccounts('),
    sliceFn(SRC, 'function luhn('),
    sliceFn(SRC, 'function brandOf('),
    sliceFn(SRC, 'function cardsIssues('),
  ].join('\n');
  return new Function(BODY + '\nreturn { parseCards, parseAccounts, luhn, brandOf, cardsIssues };')();
}

const { parseCards, parseAccounts, luhn, brandOf, cardsIssues } = harness();

console.log('[1] 卡解析：标准写法');
{
  const r = parseCards('4111111111111111 12/25 123');
  check('一张卡', r.length === 1, String(r.length));
  check('卡号', r[0] && r[0].number === '4111111111111111', r[0] && r[0].number);
  check('有效期', r[0] && r[0].expiry === '12/25', r[0] && r[0].expiry);
  check('安全码', r[0] && r[0].cvv === '123', r[0] && r[0].cvv);
  check('尾号', r[0] && r[0].tail === '1111', r[0] && r[0].tail);
}

console.log('[2] 卡解析：有效期写法');
{
  check('12-25', parseCards('4111111111111111 12-25 123')[0].expiry === '12/25', '');
  check('12 / 25 带空格', parseCards('4111111111111111 12 / 25 123')[0].expiry === '12/25', '');
  check('12/2025 收成年份', parseCards('4111111111111111 12/2025 123')[0].expiry === '12/25', '');
  const bad = parseCards('4111111111111111 13/25 123');
  check('13 月不算有效期', bad.length === 0, String(bad.length));
}

console.log('[3] 卡解析：注释、空行、坏行');
{
  const r = parseCards([
    '# 这是注释',
    '',
    '4111111111111111 12/25 123',
    '5555555555554444 11/26 456',
  ].join('\n'));
  check('注释与空行跳过，两张都读到', r.length === 2, String(r.length));
  check('第一张尾号', r[0] && r[0].tail === '1111', r[0] && r[0].tail);
  check('第二张尾号', r[1] && r[1].tail === '4444', r[1] && r[1].tail);
  check('缺安全码整行跳过', parseCards('4111111111111111 12/25').length === 0, '');
  check('缺有效期整行跳过', parseCards('4111111111111111 123').length === 0, '');
}

console.log('[4] 卡解析：安全码和有效期换个位置也得认');
{
  /* 卡台发的卡五花八门，老大以前得手动把安全码和有效期换位置才能用 */
  const mid = parseCards('4111111111111111 123 12/25');
  check('安全码写中间也认', mid.length === 1 && mid[0].cvv === '123' && mid[0].expiry === '12/25', JSON.stringify(mid));
  const ok = parseCards('4111111111111111 12/25 cvv 123');
  check('带 cvv 前缀也认', ok.length === 1 && ok[0].cvv === '123', JSON.stringify(ok));
}

console.log('[4b] 卡解析：卡台给的三种排版');
{
  /* 1) 一行带英文标签 */
  const a = parseCards('Card number: 5249000000000860 Expiry date: 07/29 CVV: 105');
  check('一行英文标签', a.length === 1 && a[0].number === '5249000000000860' && a[0].expiry === '07/29' && a[0].cvv === '105', JSON.stringify(a));
  /* 2) 一行带中文标签 */
  const b = parseCards('卡号: 5249000000006212 有效期: 10/29 CVV: 028');
  check('一行中文标签', b.length === 1 && b[0].number === '5249000000006212' && b[0].expiry === '10/29' && b[0].cvv === '028', JSON.stringify(b));
  /* 3) 卡号 / 安全码 / 有效期 三行分开——就是老大这次抱怨的那种 */
  const c = parseCards(['5249000000002991', '563', '05/29'].join('\n'));
  check('三行分开（卡号、安全码、有效期）', c.length === 1 && c[0].number === '5249000000002991' && c[0].cvv === '563' && c[0].expiry === '05/29', JSON.stringify(c));
  /* 三种混在一起贴 */
  const mix = [
    'Card number: 5249000000000860 Expiry date: 07/29 CVV: 105',
    '卡号: 5249000000006212 有效期: 10/29 CVV: 028',
    '5249000000002991',
    '563',
    '05/29',
  ].join('\n');
  const m = parseCards(mix, []);
  check('三种格式混排都读到 3 张', m.length === 3, JSON.stringify(m.map((x) => x.tail)));
  check('混排尾号顺序对', m.map((x) => x.tail).join(',') === '0860,6212,2991', m.map((x) => x.tail).join(','));
  check('混排有效期都对', m.map((x) => x.expiry).join(',') === '07/29,10/29,05/29', m.map((x) => x.expiry).join(','));
  check('混排安全码都对', m.map((x) => x.cvv).join(',') === '105,028,563', m.map((x) => x.cvv).join(','));
  /* 三行分开但少了安全码，别把下一张卡的有效期吞进来 */
  const two = parseCards(['5249000000002991', '05/29', '4111111111111111', '12/30', '123'].join('\n'), []);
  check('缺安全码的那张丢掉，下一张不受牵连', two.length === 1 && two[0].tail === '1111', JSON.stringify(two));
  /* 报错要说清是少了哪一样 */
  const iss = [];
  parseCards(['5249000000002991', '05/29'].join('\n'), iss);
  check('缺安全码时提示指名道姓', iss.length === 1 && /2991/.test(iss[0]) && /安全码/.test(iss[0]), JSON.stringify(iss));
  const iss2 = [];
  parseCards('4111111111111111 123', iss2);
  check('缺有效期时提示指名道姓', iss2.length === 1 && /有效期/.test(iss2[0]), JSON.stringify(iss2));
}

console.log('[5] 户解析：六种写法');
{
  const cases = [
    ['1900000000000072', '1900000000000072', ''],
    ['编号：1900000000000072', '1900000000000072', ''],
    ['act_1900000000000072', '1900000000000072', ''],
    ['Avery Lim 190000000000084', '190000000000084', 'Avery Lim'],
    ['190000000000084 Avery Lim', '190000000000084', 'Avery Lim'],
  ];
  for (const [line, id, name] of cases) {
    const r = parseAccounts(line);
    check('「' + line + '」→ ' + id, r.length === 1 && r[0].actId === id, JSON.stringify(r));
    if (name) check('  名字 = ' + name, r[0] && r[0].name === name, r[0] && JSON.stringify(r[0].name));
  }
}

console.log('[6] 户解析：名字留空不拿编号顶替');
{
  const r = parseAccounts('1900000000000072 编号 1900000000000072');
  check('只有编号时名字为空', r.length === 1 && r[0].name === '', JSON.stringify(r));
  const r2 = parseAccounts('1900000000000072');
  check('单编号名字为空', r2[0] && r2[0].name === '', '');
}

console.log('[7] 户解析：去重与过滤');
{
  const r = parseAccounts([
    '1900000000000072 A',
    'act_1900000000000072 A 再来一次',
    '190000000000084 B',
  ].join('\n'));
  check('同一个 ID 只留第一次', r.length === 2, JSON.stringify(r.map((x) => x.actId)));
  check('留下的名字是第一次那个', r[0].name === 'A', r[0].name);
  check('少于 10 位不算户', parseAccounts('12345').length === 0, '');
  check('注释跳过', parseAccounts('# 1900000000000072').length === 0, '');
  check('空输入给空数组', parseAccounts('').length === 0 && parseAccounts(null).length === 0, '');
}

console.log('[8] Luhn');
{
  check('4111111111111111 过', luhn('4111111111111111') === true, '');
  check('5555555555554444 过', luhn('5555555555554444') === true, '');
  check('378282246310005 过（Amex 15 位）', luhn('378282246310005') === true, '');
  check('4111111111111112 不过', luhn('4111111111111112') === false, '');
  check('改中间一位也不过', luhn('4111211111111111') === false, '');
}

console.log('[9] 卡组织');
{
  check('4 开头 Visa', brandOf('4111111111111111') === 'Visa', brandOf('4111111111111111'));
  check('51-55 MasterCard', brandOf('5555555555554444') === 'MasterCard', '');
  check('2 系列也是 MasterCard', brandOf('2223000048400011') === 'MasterCard', brandOf('2223000048400011'));
  check('34/37 Amex', brandOf('378282246310005') === 'Amex', '');
  check('62 开头 UnionPay', brandOf('6200000000000005') === 'UnionPay', brandOf('6200000000000005'));
  check('35 开头 JCB', brandOf('3530111333300000') === 'JCB', brandOf('3530111333300000'));
  check('6011 Discover', brandOf('6011111111111117') === 'Discover', brandOf('6011111111111117'));
  check('认不出的给「未知卡组织」', brandOf('9999999999999999') === '未知卡组织', brandOf('9999999999999999'));
}

console.log('[10] 卡体检');
{
  const good = [{ number: '4111111111111111', expiry: '12/35', cvv: '123', tail: '1111' }];
  check('正常卡没问题', cardsIssues(good).length === 0, JSON.stringify(cardsIssues(good)));

  const badLuhn = [{ number: '4111111111111112', expiry: '12/35', cvv: '123', tail: '1112' }];
  const i1 = cardsIssues(badLuhn);
  check('Luhn 不过会被指出', i1.some((x) => x.indexOf('Luhn') >= 0), JSON.stringify(i1));
  check('提示里带尾号', i1[0].indexOf('尾号 1112') >= 0, i1[0]);

  const short = [{ number: '411111', expiry: '12/35', cvv: '123', tail: '1111' }];
  check('卡号位数不对会被指出', cardsIssues(short).some((x) => x.indexOf('位数不对') >= 0), JSON.stringify(cardsIssues(short)));

  const amexBadCvv = [{ number: '378282246310005', expiry: '12/35', cvv: '123', tail: '0005' }];
  check('Amex 要 4 位安全码', cardsIssues(amexBadCvv).some((x) => x.indexOf('应该 4 位') >= 0), JSON.stringify(cardsIssues(amexBadCvv)));

  const visa4 = [{ number: '4111111111111111', expiry: '12/35', cvv: '1234', tail: '1111' }];
  check('普通卡要 3 位安全码', cardsIssues(visa4).some((x) => x.indexOf('应该 3 位') >= 0), JSON.stringify(cardsIssues(visa4)));

  const expired = [{ number: '4111111111111111', expiry: '01/20', cvv: '123', tail: '1111' }];
  check('过期卡会被拦', cardsIssues(expired).some((x) => x.indexOf('已经过期') >= 0), JSON.stringify(cardsIssues(expired)));

  const far = [{ number: '4111111111111111', expiry: '12/99', cvv: '123', tail: '1111' }];
  check('年份离谱会提醒', cardsIssues(far).some((x) => x.indexOf('远得离谱') >= 0), JSON.stringify(cardsIssues(far)));

  const dup = [
    { number: '4111111111111111', expiry: '12/35', cvv: '123', tail: '1111' },
    { number: '4111 1111 1111 1111', expiry: '12/35', cvv: '123', tail: '1111' },
  ];
  const i2 = cardsIssues(dup);
  check('同一张卡贴两遍会被指出', i2.some((x) => x.indexOf('重复') >= 0), JSON.stringify(i2));

  const badFmt = [{ number: '4111111111111111', expiry: '2025-12', cvv: '123', tail: '1111' }];
  check('有效期格式不对会被指出', cardsIssues(badFmt).some((x) => x.indexOf('MM/YY') >= 0), JSON.stringify(cardsIssues(badFmt)));
}

console.log('[11] 源码守护');
{
  check('户 ID 至少 10 位', /\\d\{10,20\}/.test(SRC), '');
  check('act_ 前缀先剥掉', /raw\.replace\(\/\\bact_/.test(SRC), '');
  check('名字留空不拿编号顶替', /if \(!name \|\| \/\^\\d\+\$\/\.test\(name\)\) name = '';/.test(SRC), '');
  check('Luhn 在体检里被用到', /else if \(!luhn\(digits\)\)/.test(SRC), '');
  check('过期判断按当月', /expMonth < now\.getMonth\(\) \+ 1/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 绑卡文本解析与卡号自检全部通过（${assertions} 项）`);
