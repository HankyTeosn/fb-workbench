/* 「对照已用卡」的单测：从 07/popup.js 切出 pickUnusedCards 单独跑。
   这块逻辑只做一件事——决定框里哪张卡该删。删错比不删糟得多（那张卡下次就少一张能绑的），
   所以同尾号一律不删，必须有用例盯住。 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', '07', 'popup.js'), 'utf8');

function sliceFn(text, name) {
  const start = text.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('找不到函数 ' + name);
  let i = text.indexOf('{', start);
  let depth = 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error('函数 ' + name + ' 的大括号没配平');
}

const code = sliceFn(src, 'pickUnusedCards') + '\nreturn pickUnusedCards;';
const pickUnusedCards = new Function(code)();

/* 对照完要把剩下的卡写回文本框，写回去的格式必须还能被 parseCards 读回，
   否则老大点一次「对照已用卡」，卡号 / 有效期 / CVV 就全变成一行乱码。 */
const parseCode = sliceFn(src, 'parseCards') + '\nreturn parseCards;';
const parseCards = new Function(parseCode)();

/* 和 07/popup.js 里 #checkUsedBtn 拼文本的写法保持一致 */
const joinCard = (c) => [c.number, c.expiry, c.cvv].filter(Boolean).join('  ');

let assertions = 0;
let failures = 0;
function check(name, ok, detail) {
  assertions++;
  if (ok) console.log('  ✓ ' + name);
  else {
    failures++;
    console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail));
  }
}

const card = (no, exp = '12/28', cvv = '123') => ({ number: no, expiry: exp, cvv, tail: no.slice(-4) });

console.log('[1] 100 张卡，页面上有 18 张');
{
  const cards = [];
  for (let i = 0; i < 100; i++) cards.push(card('400000000000' + String(1000 + i)));
  const tails = cards.slice(0, 18).map((c) => ({ tail: c.tail, count: 1 }));
  const p = pickUnusedCards(cards, tails);
  check('删掉 18 张', p.usedTails.length === 18, p.usedTails.length);
  check('剩下 82 张', p.kept.length === 82, p.kept.length);
  check('没有分不清的', p.confused.length === 0, p.confused.join(','));
  check('删掉的正是前 18 张', p.usedTails.join(',') === cards.slice(0, 18).map((c) => c.tail).join(','), p.usedTails.join(','));
  check('留下的不含被删尾号', p.kept.every((c) => !p.usedTails.includes(c.tail)), '');
}

console.log('[2] 同尾号的两张卡，命中时都不删');
{
  /* 后四位一样的两张卡，页面上只有一个尾号，分不清用的是哪张 */
  const cards = [card('4111111111115176'), card('5555555555555176'), card('4000000000009999')];
  const p = pickUnusedCards(cards, [{ tail: '5176', count: 1 }]);
  check('两张同尾号都留着', p.kept.length === 3, p.kept.length);
  check('一张都没删', p.usedTails.length === 0, p.usedTails.length);
  check('记下分不清的尾号', p.confused.join(',') === '5176', p.confused.join(','));
}

console.log('[3] 同尾号但页面上没有，照常留着且不算分不清');
{
  const cards = [card('4111111111115176'), card('5555555555555176')];
  const p = pickUnusedCards(cards, [{ tail: '0001', count: 1 }]);
  check('两张都留着', p.kept.length === 2, p.kept.length);
  check('没有分不清的', p.confused.length === 0, p.confused.join(','));
}

console.log('[4] 页面上一个尾号都没有');
{
  const cards = [card('4111111111111111'), card('4000000000000002')];
  const p = pickUnusedCards(cards, []);
  check('全留着', p.kept.length === 2, p.kept.length);
  check('看到 0 个尾号', p.seenCount === 0, p.seenCount);
}

console.log('[5] 卡全都在页面上');
{
  const cards = [card('4111111111111111'), card('4000000000000002')];
  const p = pickUnusedCards(cards, [{ tail: '1111', count: 1 }, { tail: '0002', count: 1 }]);
  check('全删', p.kept.length === 0, p.kept.length);
  check('删了 2 张', p.usedTails.length === 2, p.usedTails.length);
}

console.log('[6] 页面给的尾号不可信就不认');
{
  const cards = [card('4111111111111111')];
  const bad = [{ tail: '111', count: 1 }, { tail: '11a1', count: 1 }, { tail: '', count: 1 }, null, undefined, { count: 2 }];
  const p = pickUnusedCards(cards, bad);
  check('非法尾号全忽略，卡留着', p.kept.length === 1 && p.seenCount === 0, p.seenCount);
}

console.log('[7] 空输入不炸');
{
  const p = pickUnusedCards([], [{ tail: '1111', count: 1 }]);
  check('空卡返回空', p.kept.length === 0 && p.usedTails.length === 0, '');
  const q = pickUnusedCards(null, null);
  check('null 也不炸', q.kept.length === 0 && q.seenCount === 0, '');
}

console.log('[8] 写回框里的格式还得能被 parseCards 读回');
{
  const cards = [
    { number: '4111111111111111', expiry: '12/30', cvv: '123', tail: '1111' },
    { number: '5273750000000009', expiry: '01/29', cvv: '096', tail: '0009' },
    { number: '4000000000000002', expiry: '06/28', cvv: '220', tail: '0002' },
  ];
  /* 页面只出现 0009 → 只删它，1111 和 0002 留在框里 */
  const p = pickUnusedCards(cards, [{ tail: '0009', count: 1 }]);
  const text = p.kept.map(joinCard).join('\n');
  const back = parseCards(text, []);
  check('写回 2 张', back.length === 2, back.length);
  check('第 1 张号/期/CVV 都完整', back[0] && back[0].number === '4111111111111111' && back[0].expiry === '12/30' && back[0].cvv === '123', JSON.stringify(back[0]));
  check('第 2 张号/期/CVV 都完整', back[1] && back[1].number === '4000000000000002' && back[1].expiry === '06/28' && back[1].cvv === '220', JSON.stringify(back[1]));
  check('没有解析告警', parseCards(text, []).length === 2 && (() => { const i = []; parseCards(text, i); return i.length === 0; })(), '');
  check('CSV 那种带标签的写法也认得', parseCards('卡号: 4111111111111111 有效期: 12/30 CVV: 123', []).length === 1, '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 对照已用卡逻辑全部通过（${assertions} 项）`);
