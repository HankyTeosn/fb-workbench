/* 66-copy.js 里那批文案小零件：
   normLang / hashCode / tailFor / longFor / joinSentences / firstSentences /
   descFor / makeRng / decodeEntities / clipCopy / titleFitsLang

   错了都不是报错，是文案长得不对：说明和正文复读、中文句子里插一个空格、
   同一条广告的两段话接成一个长句、标题写成了别的语言。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '01', 'lib', 'engine', '66-copy.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, got, want) {
  if (got === want) { pass++; return; }
  fails.push(name + '  期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function has(name, text, part) {
  if (String(text).indexOf(part) >= 0) { pass++; return; }
  fails.push(name + '  里面没有 ' + JSON.stringify(part) + '：' + JSON.stringify(String(text).slice(0, 160)));
}
function lacks(name, text, part) {
  if (String(text).indexOf(part) < 0) { pass++; return; }
  fails.push(name + '  里面不该有 ' + JSON.stringify(part) + '：' + JSON.stringify(String(text).slice(0, 160)));
}
function deep(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fails.push(name + '  期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}

/* --------------------------------------------------------------- 切源码 */

function sliceFn(head) {
  const at = SRC.indexOf(head);
  if (at < 0) throw new Error('找不到函数：' + head);
  let depth = 0;
  let started = false;
  for (let i = at; i < SRC.length; i++) {
    const c = SRC[i];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) return SRC.slice(at, i + 1); }
  }
  throw new Error('函数没有闭合：' + head);
}

function sliceLine(prefix) {
  const m = new RegExp('^[ \\t]*' + prefix.source + '[^\\r\\n]*$', 'm').exec(SRC);
  if (!m) throw new Error('找不到那一行：' + prefix);
  return m[0];
}

const CJK_RE_LINE = sliceLine(/var CJK_RE = /);

const BODY = [
  CJK_RE_LINE,
  sliceFn('  function normLang(s) {'),
  sliceFn('  function hashCode(s) {'),
  sliceFn('  function tailFor(lang) {'),
  sliceFn('  function joinSentences(a, b) {'),
  sliceFn('  function firstSentences(text, min, max) {'),
  sliceFn('  function descFor(body, spare, cjk, startAt) {'),
  sliceFn('  function longFor(lang) {'),
  sliceFn('  function makeRng(seed) {'),
  sliceFn('  function decodeEntities(s) {'),
  sliceFn('  function clipCopy(s, max) {'),
  sliceFn('  function titleFitsLang(lang, title) {')
].join('\n');

function build(o) {
  const s = o || {};
  const fn = new Function(
    '__tail',
    '__long',
    'var LONG_TAIL = __tail;\nvar LONG_COPY = __long;\n' +
      BODY +
      '\nreturn { normLang, hashCode, tailFor, longFor, joinSentences, firstSentences, descFor, makeRng, decodeEntities, clipCopy, titleFitsLang };'
  );
  return fn(s.tail || {}, s.long || {});
}

/* ------------------------------------------------------------------ [1] */

{
  const L = build();
  ok('[1] 两头空格去掉', L.normLang('  English  '), 'english');
  ok('[1] 大小写归一', L.normLang('ENGLISH'), 'english');
  ok('[1] 中间连续空白压成一个', L.normLang('English   (US)'), 'english (us)');
  ok('[1] 制表换行也算空白', L.normLang('a\t\n b'), 'a b');
  ok('[1] null 给空串', L.normLang(null), '');
  ok('[1] undefined 给空串', L.normLang(undefined), '');
  ok('[1] 数字也能转', L.normLang(123), '123');
}

/* ------------------------------------------------------------------ [2] */

{
  const L = build();
  ok('[2] 空串给初始值', L.hashCode(''), 0x811c9dc5);
  ok('[2] 同样输入同样值', L.hashCode('English'), L.hashCode('English'));
  ok('[2] 大小写不同就是不同值', L.hashCode('English') !== L.hashCode('english'), true);
  ok('[2] 换顺序也不同值', L.hashCode('ab') !== L.hashCode('ba'), true);
  ok('[2] 结果落在 32 位无符号范围', L.hashCode('日本語') >= 0 && L.hashCode('日本語') <= 0xffffffff, true);
  ok('[2] 一百个语言给一百个不同值', new Set(['English', 'Japanese', 'Korean', 'German', 'French', 'Spanish', 'Italian', 'Dutch', 'Polish', 'Russian', 'Turkish', 'Arabic', 'Hindi', 'Indonesian', 'Thai', 'Vietnamese', 'Greek', 'Hebrew', 'Swedish', 'Norwegian'].map((x) => L.hashCode(x))).size, 20);
}

/* ------------------------------------------------------------------ [3] */

{
  const L = build({
    tail: { English: 'EN-TAIL', Japanese: 'JP-TAIL' },
    long: { English: 'EN-LONG', Korean: 'KO-LONG' }
  });
  ok('[3] tailFor 精确命中', L.tailFor('English'), 'EN-TAIL');
  ok('[3] tailFor 大小写也能命中', L.tailFor('english'), 'EN-TAIL');
  ok('[3] tailFor 两头空格也能命中', L.tailFor('  ENGLISH  '), 'EN-TAIL');
  ok('[3] tailFor 认不出给 null', L.tailFor('Klingon'), null);
  ok('[3] longFor 精确命中', L.longFor('English'), 'EN-LONG');
  ok('[3] longFor 大小写也能命中', L.longFor('korean'), 'KO-LONG');
  ok('[3] longFor 认不出给 null', L.longFor('Klingon'), null);
  ok('[3] 两张表互不串（English 在 long 里没有才对）', L.longFor('Japanese'), null);
}

/* ------------------------------------------------------------------ [4] */

{
  const L = build();
  ok('[4] 两边都空给空串', L.joinSentences('', ''), '');
  ok('[4] 前一句空就返回后一句', L.joinSentences('', 'b'), 'b');
  ok('[4] 后一句空就返回前一句', L.joinSentences('a', ''), 'a');
  ok('[4] 后一句是 undefined 也算空', L.joinSentences('a', undefined), 'a');
  ok('[4] 英文之间加空格', L.joinSentences('Hello.', 'World.'), 'Hello. World.');
  ok('[4] 中文之间不加空格', L.joinSentences('你好。', '世界。'), '你好。世界。');
  ok('[4] 前一句以中文结尾但最后一个字符是句号时，仍然加空格（钉住现状：只看末字符）', L.joinSentences('看这里。', 'Okay.'), '看这里。 Okay.');
  ok('[4] 前一句最后一个字符是汉字就不加空格', L.joinSentences('看这里', 'Okay.'), '看这里Okay.');
  ok('[4] 后一句是中文就不加', L.joinSentences('Look.', '好。'), 'Look.好。');
}

/* ------------------------------------------------------------------ [5] */

{
  const L = build();
  ok('[5] 空文本给空串', L.firstSentences('', 20, 80), '');
  ok('[5] null 给空串', L.firstSentences(null, 20, 80), '');
  ok('[5] 一句话够长就只取这一句', L.firstSentences('First one is long enough here. Second one.', 10, 200), 'First one is long enough here.');
  ok('[5] 第一句不够就接第二句', L.firstSentences('Short. Another sentence that is longer.', 12, 200), 'Short. Another sentence that is longer.');
  ok('[5] 超长时截到 max（在空格处断）', L.firstSentences('one two three four five six seven eight nine ten', 5, 20), 'one two three four');
  ok('[5] 中文不按空格断', L.firstSentences('这是一个很长的中文句子，后面还有很多字，需要截断处理一下', 5, 12), '这是一个很长的中文句子');
  ok('[5] 结尾不留逗号', L.firstSentences('Hello world, and more', 11, 12), 'Hello world');
  ok('[5] 结尾不留句号以外的残渣', L.firstSentences('abc def-', 3, 7), 'abc def');
  ok('[5] 分号也算句子边界', L.firstSentences('a;b;c', 1, 100), 'a;');
  ok('[5] 换行也算句子边界', L.firstSentences('line one\nline two', 3, 100), 'line one');
  ok('[5] 凑不够 min 也照样返回全文（不至于空）', L.firstSentences('no punctuation at all', 100, 100), 'no punctuation at all');
  ok('[5] 全是空白给空串', L.firstSentences('   \n\t  ', 5, 20), '');
}

/* ------------------------------------------------------------------ [6] */

{
  const L = build();
  const body = '这是正文的第一句话，用来占位置。第二句话在这里，也比第一句长一点。第三句话更长一些，应该会被说明拿来用。';

  ok('[6] 没有备用句子、正文太短就给空串', L.descFor('短正文', [], true, 0), '');
  has('[6] 备用句子够长就只用备用', L.descFor('短正文', ['这是一段足够长的备用说明文字，用来凑够四十个字以上的要求，看看能不能直接用上，对吧。'], true, 0), '备用说明');

  {
    /* 备用拼出来正好是正文开头（而且够长）→ 丢掉，走中段 */
    const head = '这句话被正文用掉了，所以说明不能再拿它。'.repeat(2);
    const longer = head + '后面还有很多别的内容，说明应该从这里取。'.repeat(3);
    const got = L.descFor(longer, [head], true, 0);
    ok('[6] 和正文开头一样的说明不要', got.indexOf('这句话被正文用掉了') < 0, true);
  }

  {
    /* 备用拼出来太短（中文 40 字以下）→ 丢掉，走中段 */
    const got = L.descFor(body, ['太短了。'], true, 0);
    ok('[6] 太短的备用不要', got.indexOf('太短了') < 0, true);
  }

  {
    /* 中段兜底：从 35% 位置开始切 */
    const got = L.descFor(body, [], true, 0);
    has('[6] 走中段兜底', got, '第三句');
    ok('[6] 中段不是正文开头', got.indexOf(body.slice(0, 8)) < 0, true);
  }

  {
    /* 正文不够 80 字（中文）→ 尾部兜底；这里正文 30 字，usable=18 < 30 → 空 */
    const got = L.descFor('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十', [], true, 0);
    ok('[6] 正文太短又不够 30 字给空串', got, '');
  }

  {
    /* 正文 60 字：不足 80 走不了中段，usable = min(110, 36) = 36 ≥ 30 → 尾部兜底 */
    const long60 = '一二三四五六七八九十'.repeat(6);
    const got = L.descFor(long60, [], true, 0);
    ok('[6] 够 30 字就走尾部兜底', got.length > 0, true);
    ok('[6] 尾部兜底不超过正文长度', got.length <= long60.length, true);
  }

  {
    /* startAt 换起点，拼出来的顺序跟着换 */
    const spare = ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'];
    has('[6] startAt=1 从第二句开始拼', L.descFor('完全不相关的正文，长度不够所以走备用', spare, true, 1), 'BBBB');
    has('[6] startAt=0 从第一句开始拼', L.descFor('完全不相关的正文，长度不够所以走备用', spare, true, 0), 'AAAA');
  }

  ok('[6] startAt 给非数字当 0', L.descFor('完全不相关的正文', ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], true, 'x'), L.descFor('完全不相关的正文', ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], true, 0));
  ok('[6] startAt 给负数取绝对值', L.descFor('完全不相关的正文', ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'], true, -1), L.descFor('完全不相关的正文', ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'], true, 1));

  {
    /* 英文：中段兜底要丢掉第一段（避免从词中间切开） */
    const en = 'This is the opening sentence which is quite long and boring. ' +
      'Then comes a middle part that has plenty of words to cut from. ' +
      'And finally the tail of the body which we also might use later on.';
    const got = L.descFor(en, [], false, 0);
    /* 断言「开头落在词边界上」：原来的写法是
       `got.charAt(0) !== 'h' || got.charAt(0) !== 'i'` —— 一个字符不可能同时等于
       两个值，这个表达式恒真，把 `slice(sp + 1)` 改成 `slice(sp - 1)` 也照样绿。
       现在改成：在原文里定位这段，看它前一个字符是不是分隔符。 */
    const at = en.indexOf(got);
    ok('[6] 英文说明是从词边界开始的（原文里前一个字符是分隔符）',
      at >= 0 && (at === 0 || /[\s.,;]/.test(en.charAt(at - 1))), true);
    has('[6] 英文说明取到了中间那段', got, 'middle');
  }

  {
    /* 上限：中文 160、英文 260 */
    const huge = 'A'.repeat(400);
    ok('[6] 英文上限 260', L.descFor(huge, [], false, 0).length <= 260, true);
    const hugeCjk = '字'.repeat(400);
    ok('[6] 中文上限 160', L.descFor(hugeCjk, [], true, 0).length <= 160, true);
  }

  ok('[6] 全是空备用、空正文给空串', L.descFor('', [], true, 0), '');
}

/* ------------------------------------------------------------------ [7] */

{
  const L = build();
  const a = L.makeRng(42);
  const b = L.makeRng(42);
  const xs = [a(), a(), a(), a()];
  const ys = [b(), b(), b(), b()];
  deep('[7] 同种子同序列', xs, ys);
  ok('[7] 值都在 [0,1)', xs.every((v) => v >= 0 && v < 1), true);
  ok('[7] 连续四个不全一样', new Set(xs).size > 1, true);
  ok('[7] 不同种子开头就不同', L.makeRng(1)() !== L.makeRng(2)(), true);
  ok('[7] 负数种子也当无符号', typeof L.makeRng(-1)(), 'number');
  ok('[7] 一千次里能取到两头', (function () {
    const r = L.makeRng(7);
    let lo = 1;
    let hi = 0;
    for (let i = 0; i < 1000; i++) { const v = r(); if (v < lo) lo = v; if (v > hi) hi = v; }
    return lo < 0.1 && hi > 0.9;
  })(), true);
}

/* ------------------------------------------------------------------ [8] */

{
  const L = build();
  ok('[8] &nbsp; 变空格', L.decodeEntities('a&nbsp;b'), 'a b');
  ok('[8] &amp; 变 &', L.decodeEntities('a&amp;b'), 'a&b');
  /* 同一串里出现多次才测得到 `g` 标志：只写一次的话 `/&amp;/` 与 `/&amp;/g` 结果一样。
     实测真实影响：`a&amp;b&amp;c` 少一个 `g` 会解成 `a&b&amp;c`，
     再往上跑 extractCopyCandidates 就切成 ["a&b&amp","c"] 两条。 */
  ok('[8] 同一串里多个 &amp; 都解', L.decodeEntities('a&amp;b&amp;c'), 'a&b&c');
  ok('[8] &lt; 变 <', L.decodeEntities('&lt;b&gt;'), '<b>');
  ok('[8] 同一串里多个 &quot; 都解', L.decodeEntities('&quot;a&quot;&quot;b&quot;'), '"a""b"');
  ok('[8] &quot; 变双引号', L.decodeEntities('&quot;hi&quot;'), '"hi"');
  ok('[8] &#39; 变单引号', L.decodeEntities('it&#39;s'), "it's");
  ok('[8] 数字实体也能解', L.decodeEntities('&#65;&#66;'), 'AB');
  ok('[8] 认不出的实体原样留着', L.decodeEntities('&unknown;'), '&unknown;');
  ok('[8] null 给空串', L.decodeEntities(null), '');
  /* 钉住现状：&amp; 排在 &lt; 前面，所以 &amp;lt; 会被解成真正的 < */
  ok('[8] 双重转义的 &amp;lt; 会解成 <（钉住现状）', L.decodeEntities('&amp;lt;'), '<');
}

/* ------------------------------------------------------------------ [9] */

{
  const L = build();
  ok('[9] 不超长原样返回', L.clipCopy('hello', 10), 'hello');
  ok('[9] 正好等于 max 也原样', L.clipCopy('hello', 5), 'hello');
  ok('[9] 两头空格去掉', L.clipCopy('  hello  ', 10), 'hello');
  ok('[9] null 给空串', L.clipCopy(null, 10), '');
  ok('[9] 超长就在空格处断', L.clipCopy('one two three four', 14), 'one two three');
  ok('[9] 空格落在后半段才值得断（这里落在 2/3 处）', L.clipCopy('aaaaaaaaaa bbbbbbbb', 15), 'aaaaaaaaaa');
  ok('[9] 空格太靠前就直接硬切', L.clipCopy('a bbbbbbbbbbbbbb', 8), 'a bbbbbb');
  ok('[9] 结尾的逗号去掉', L.clipCopy('hello, world', 6), 'hello');
  ok('[9] 结尾的破折号去掉', L.clipCopy('ab —cd', 4), 'ab');
  ok('[9] 中文直接按字切', L.clipCopy('这是一个很长的中文句子', 5), '这是一个很');
}

/* ------------------------------------------------------------------ [10] */

{
  const L = build();
  ok('[10] 空标题不合格', L.titleFitsLang('Chinese (Simplified)', ''), false);
  ok('[10] null 标题不合格', L.titleFitsLang('Chinese (Simplified)', null), false);
  ok('[10] 中文位配汉字合格', L.titleFitsLang('Chinese (Simplified)', '今天看看这个'), true);
  ok('[10] 中文位配英文不合格', L.titleFitsLang('Chinese (Simplified)', 'Sing in the shower.'), false);
  ok('[10] 日文位配假名合格', L.titleFitsLang('Japanese', 'これはテスト'), true);
  ok('[10] 日文位配纯汉字也合格', L.titleFitsLang('Japanese', '日本語'), true);
  ok('[10] 日文位配英文不合格', L.titleFitsLang('Japanese', 'Just English here'), false);
  ok('[10] 韩文位配谚文合格', L.titleFitsLang('Korean', '안녕하세요'), true);
  ok('[10] 韩文位配英文不合格', L.titleFitsLang('Korean', 'Hello there'), false);
  ok('[10] 英文位配英文合格', L.titleFitsLang('English (US)', 'Take a look'), true);
  ok('[10] 英文位配整句中文不合格', L.titleFitsLang('English (US)', '今天看看这个'), false);
  ok('[10] 英文位配中文夹英文算合格（整句都是中文才不合格）', L.titleFitsLang('English (US)', '今天 look 一下'), true);
  ok('[10] 阿拉伯位配阿文合格', L.titleFitsLang('Arabic', 'مرحبا'), true);
  ok('[10] 俄文位配西里尔合格', L.titleFitsLang('Russian', 'Привет'), true);
  ok('[10] 俄文位配英文不合格', L.titleFitsLang('Russian', 'Hello'), false);
  ok('[10] 希腊位配希腊文合格', L.titleFitsLang('Greek', 'Γεια'), true);
  ok('[10] 泰文位配泰文合格', L.titleFitsLang('Thai', 'สวัสดี'), true);
  ok('[10] 认不出的语言位一律按拉丁算', L.titleFitsLang('Klingon', 'nuqneH'), true);
}

/* ----------------------------------------------------------------- [11] */

{
  ok('[11] normLang 还在源码里', SRC.indexOf('function normLang(s) {') >= 0, true);
  ok('[11] hashCode 还在源码里', SRC.indexOf('function hashCode(s) {') >= 0, true);
  ok('[11] descFor 还在源码里', SRC.indexOf('function descFor(body, spare, cjk, startAt) {') >= 0, true);
  ok('[11] makeRng 还在源码里', SRC.indexOf('function makeRng(seed) {') >= 0, true);
  ok('[11] titleFitsLang 还在源码里', SRC.indexOf('function titleFitsLang(lang, title) {') >= 0, true);
  ok('[11] CJK_RE 那一行还在', CJK_RE_LINE.indexOf('CJK_RE') >= 0, true);
}

/* --------------------------------------------------------------- 报告 */

console.log('');
if (fails.length) {
  for (const f of fails) console.log('✗ ' + f);
  console.log('');
}
console.log(`文案小零件：${pass} 过 / ${fails.length} 失败`);
if (fails.length) process.exitCode = 1;
