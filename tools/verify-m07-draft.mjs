/* 绑卡草稿：存在哪、F5 之后还在不在、关侧边栏之后还在不在。
   把 popup.js 里草稿那一段切出来，用一份假的 sessionStorage 跑完整来回：
   - 刷新页面 = 同一份 sessionStorage + 新的空白输入框
   - 关掉侧边栏 = 换一份空的 sessionStorage */
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../07/popup.js', import.meta.url), 'utf8');

let bad = 0;
let n = 0;
const check = (name, ok, extra) => {
  n++;
  if (ok) console.log('  ✓ ' + name);
  else { bad++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
};

function sliceFn(src, header) {
  const i = src.indexOf(header);
  if (i < 0) throw new Error('切不到 ' + header);
  let d = 0;
  let started = false;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === '{') { d++; started = true; }
    else if (ch === '}') {
      d--;
      if (started && d === 0) return src.slice(i, j + 1);
    }
  }
  throw new Error('没配平：' + header);
}

const body = [
  "const DRAFT_KEY = 'm07_draft_v1';",
  "const DONE_KEY = 'm07_done_v1';",
  'let doneKeys = new Set();',
  'let draftTimer = 0;',
  sliceFn(SRC, 'const memArea = () =>'),
  sliceFn(SRC, 'const area = () =>'),
  sliceFn(SRC, 'function draftSnapshot()'),
  sliceFn(SRC, 'function saveDraft()'),
  sliceFn(SRC, 'function saveDraftSoon()'),
  sliceFn(SRC, 'function doneKey('),
  sliceFn(SRC, 'function markDone('),
  sliceFn(SRC, 'async function restoreDraft()'),
].join('\n');

/* 一份假的 sessionStorage：同一份 mem 就是同一个侧边栏活着的时候 */
function makeSession(mem) {
  return {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: (k) => { delete mem[k]; },
  };
}

function makePage(mem) {
  const els = {
    accs: { value: '' },
    cards: { value: '' },
    cardRegion: { value: '中国香港' },
    cardCurrency: { value: '美元' },
    cardTz: { value: '' },
    tzAll: { checked: false },
  };
  const hints = [];
  const window = { sessionStorage: makeSession(mem) };
  /* 故意不给 chrome.storage：证明完全不靠扩展存储 */
  const chrome = { storage: undefined };
  const fn = new Function(
    '$', 'window', 'chrome', 'hint', 'parseAccounts', 'parseCards', 'renderPairs', 'fillTzAll', 'fillTzPresets', 'setTimeout', 'clearTimeout',
    body + '\nreturn { saveDraft, restoreDraft, doneKey, markDone, draftSnapshot, area, getDone: () => doneKeys };'
  );
  const api = fn(
    (id) => els[id],
    window,
    chrome,
    (t) => hints.push(t),
    (txt) => String(txt).split('\n').filter((l) => /(\d{10,20})/.test(l)).map((l) => ({ actId: (l.match(/(\d{10,20})/) || [])[1] })),
    (txt) => String(txt).split('\n').filter((l) => /\d{12,19}/.test(l)).map((l) => ({ number: (l.match(/\d{12,19}/) || [])[0] })),
    () => {},
    () => {},
    () => {},
    setTimeout,
    clearTimeout
  );
  return { els, hints, api, mem };
}

console.log('[1] 草稿进 sessionStorage（不落盘）');
{
  const mem = {};
  const p = makePage(mem);
  p.els.accs.value = '甲户 1000000000000001';
  p.els.cards.value = '4111111111111111 12/30 123';
  p.api.saveDraft();
  check('写进了 sessionStorage', !!(mem.m07_mem_v1 && /4111111111111111/.test(mem.m07_mem_v1)), JSON.stringify(mem).slice(0, 90));
  check('户也一起存了', /1000000000000001/.test(mem.m07_mem_v1), '');
  check('地区货币一起存', /中国香港/.test(mem.m07_mem_v1) && /美元/.test(mem.m07_mem_v1), '');
}

console.log('[2] F5 刷新（同一份 sessionStorage，新页面）能回填');
{
  const mem = {};
  const a = makePage(mem);
  a.els.accs.value = '甲户 1000000000000001\n乙户 1900000000000001';
  a.els.cards.value = '4111111111111111 12/30 123\n5555555555554444 12/30 456';
  a.api.saveDraft();

  /* 同一个侧边栏刷新：sessionStorage 还在，输入框是新的空白 */
  const b = makePage(mem);
  await b.api.restoreDraft();
  check('户被回填', /1000000000000001/.test(b.els.accs.value) && /1900000000000001/.test(b.els.accs.value), JSON.stringify(b.els.accs.value));
  check('卡被回填', /4111111111111111/.test(b.els.cards.value) && /5555555555554444/.test(b.els.cards.value), JSON.stringify(b.els.cards.value));
  check('提示说恢复了多少', /已恢复上次填的户和卡/.test(b.hints.join(' ')), b.hints.join(' | '));
}

console.log('[3] 关掉侧边栏（换一份空 sessionStorage）就清干净');
{
  const mem = {};
  const a = makePage(mem);
  a.els.accs.value = '甲户 1000000000000001';
  a.els.cards.value = '4111111111111111 12/30 123';
  a.api.saveDraft();
  check('关之前是有草稿的', !!mem.m07_mem_v1, '');

  const closed = makePage({});          // 新的侧边栏 = 新的 sessionStorage
  await closed.api.restoreDraft();
  check('新侧边栏里户是空的', closed.els.accs.value === '', JSON.stringify(closed.els.accs.value));
  check('新侧边栏里卡是空的', closed.els.cards.value === '', JSON.stringify(closed.els.cards.value));
  check('不弹「已恢复」', !/已恢复/.test(closed.hints.join(' ')), closed.hints.join(' | '));
}

console.log('[4] 已完成记录也跟着 sessionStorage 走');
{
  const mem = {};
  const a = makePage(mem);
  a.api.markDone('act_1000000000000001', '1111');
  check('写进 sessionStorage', /1000000000000001\|1111/.test(mem.m07_mem_v1 || ''), String(mem.m07_mem_v1));
  check('act_ 前缀被剥掉', a.api.doneKey('act_123', '999') === '123|999', a.api.doneKey('act_123', '999'));

  const b = makePage(mem);
  await b.api.restoreDraft();
  check('刷新后读回已完成记录', b.api.getDone().has('1000000000000001|1111'), JSON.stringify([...b.api.getDone()]));

  const closed = makePage({});
  await closed.api.restoreDraft();
  check('关侧边栏后不记得了', closed.api.getDone().size === 0, JSON.stringify([...closed.api.getDone()]));
}

console.log('[5] 没草稿时不乱填');
{
  const p = makePage({});
  await p.api.restoreDraft();
  check('户框还是空的', p.els.accs.value === '', JSON.stringify(p.els.accs.value));
  check('不弹「已恢复」', !/已恢复/.test(p.hints.join(' ')), p.hints.join(' | '));
}

console.log('');
if (bad) { console.log(`✗ ${bad} 项失败 / 共 ${n} 项`); process.exit(1); }
console.log(`✓ 草稿保存与恢复全部通过（${n} 项）`);
