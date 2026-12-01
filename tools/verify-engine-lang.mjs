/* ============================================================================
   引擎 65-lang.js —— 多语言语言位随机化（30KB）
   --------------------------------------------------------------------------
   这条链在干什么：一条多语言广告最多 10 个语言位。同一个广告组里 8 条广告
   如果都带满同样的 10 种语言，等于 8 条广告抢同一批人。这里把每条广告的语言位
   整组换成语言池里的另一组，让同组广告各覆盖不同语种。

   只改语言标签，不动槽位顺序和文案。固定语言（pin）默认落在最后一个非空位
   （一定是 Additional Language N），Default Language 拿到随机语种。

   错了的表现：
     · 抽到 FB 不收的语言名（Lao / Zulu）→ 导入时整行被拦
     · 连续几条广告抽到同一批语种 → 等于没随机
     · pin 的语言被挪走或整版没跟着搬 → 那个语种的链接变成别的语种的
     · 超出语言位数的槽没清干净 → 残留外语文案/外链

   跑法：node tools/verify-engine-lang.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const src = fs.readFileSync(path.join(NS, '65-lang.js'), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

const root = {};
new Function('globalThis', src)(root);
const E = root.FBAdCleaner;

/* ------------------------------------------------------- 语言名归一 */

{
  eq('[1] 英文名原样认', E.langCanonical('English'), 'English');
  eq('[1] 大小写归一', E.langCanonical('english'), 'English');
  eq('[1] 中文名归一到字面值', E.langCanonical('英语'), 'English');
  eq('[1] 带地区后缀去掉括号再试', E.langCanonical('English (US)'), 'English');
  eq('[1] 中文括号也认', E.langCanonical('英语（美国）'), 'English');
  eq('[1] 认不出的原样返回', E.langCanonical('某个自定义语种'), '某个自定义语种');
  eq('[1] 空值给空串', E.langCanonical(null), '');
  eq('[1] 前后空白去掉', E.langCanonical('  French  '), 'French');
}

{
  eq('[2] 显示名给中文', E.langLabel('English'), '英语');
  eq('[2] 认不出的原样', E.langLabel('某个自定义语种'), '某个自定义语种');
  eq('[2] 空值空串', E.langLabel(''), '');
}

{
  ok('[3] English 受支持', E.isLangSupported('English'));
  ok('[3] 英语 也受支持（归一后）', E.isLangSupported('英语'));
  ok('[3] Lao 不受支持', !E.isLangSupported('Lao'));
  ok('[3] Zulu 不受支持', !E.isLangSupported('Zulu'));
  ok('[3] Chinese (Traditional) 不受支持', !E.isLangSupported('Chinese (Traditional)'));
  ok('[3] 空值不受支持', !E.isLangSupported(''));
}

{
  /* 池 ⊆ 合法值，这是文件头注释里特意分开两个数组的原因 */
  const bad = E.LANG_POOL.filter((x) => E.LANG_SUPPORTED.indexOf(x) < 0);
  eq('[4] 池子里的每一项都在受支持集合里', bad, []);
  eq('[4] 池子里没有重复', E.LANG_POOL.length, new Set(E.LANG_POOL).size);
  ok('[4] 不受支持的清单与池子不重叠', E.LANG_UNSUPPORTED.every((x) => E.LANG_POOL.indexOf(x) < 0));
}

/* --------------------------------------------------------- 语言池解析 */

{
  const r = E.parseLangPoolResult('English\nFrench\n中文名不该进池');
  eq('[5] 只留受支持的两个', r.list, ['English', 'French']);
  eq('[5] 拒绝项里带原值', r.rejected.length, 1);
  eq('[5] 拒绝的是那一项', r.rejected[0].value, '中文名不该进池');
}

{
  eq('[6] 逗号分隔', E.parseLangPool('English,French,German'), ['English', 'French', 'German']);
  eq('[6] 中文顿号也认', E.parseLangPool('English、French'), ['English', 'French']);
  eq('[6] 分号也认', E.parseLangPool('English;French'), ['English', 'French']);
  eq('[6] 竖线也认', E.parseLangPool('English|French'), ['English', 'French']);
  eq('[6] # 开头当注释跳过', E.parseLangPool('# 这是说明\nEnglish'), ['English']);
}

{
  eq('[7] 大小写去重', E.parseLangPool('English\nenglish\nENGLISH'), ['English']);
  eq('[7] 中文名和英文名算同一个', E.parseLangPool('英语\nEnglish'), ['English']);
  eq('[7] 去掉包裹的引号', E.parseLangPool('"English"\n`French`'), ['English', 'French']);
}

{
  /* 不受支持的要给建议值，界面据此提示「已忽略哪些」 */
  const r = E.parseLangPoolResult('Chinese (Traditional)');
  eq('[8] 老写法被拒', r.list, []);
  ok('[8] 有建议值', !!r.rejected[0].suggest, JSON.stringify(r.rejected[0]));
}

/* ------------------------------------------------------- 语言列识别 */

{
  const H = ['Ad Name', 'Default Language', 'Additional Language 1', 'Additional Language 3'];
  eq('[9] 只认存在的语言列', E.findLanguageColumns(H).map((s) => s.column),
    ['Default Language', 'Additional Language 1', 'Additional Language 3']);
  eq('[9] 槽位号跟着列名走', E.findLanguageColumns(H).map((s) => s.slot), [0, 1, 3]);
  eq('[9] 没有语言列给空数组', E.findLanguageColumns(['Ad Name']), []);
}

{
  eq('[10] slot 0 的文案列', E.slotCopyColumns(0), ['Title', 'Body']);
  eq('[10] slot 3 的文案列', E.slotCopyColumns(3), ['Additional Title 3', 'Additional Body 3']);
  const b0 = E.slotBundleColumns(0);
  ok('[10] slot 0 的整版从 Default Language 开始', b0[0] === 'Default Language');
  ok('[10] slot 0 的整版含投放链接', b0.indexOf('Link') >= 0);
  const b2 = E.slotBundleColumns(2);
  ok('[10] slot 2 的整版用带序号的列名', b2.indexOf('Additional Link 2') >= 0 && b2.indexOf('Additional Link 2') === 4);
}

{
  const H = ['Default Language', 'Title', 'Link'];  /* 只有三列，bundle 里其余的不存在 */
  const idx = E.slotBundleIndexes(H, 0);
  eq('[11] 表里没有的列跳过', idx.map((x) => x.column), ['Default Language', 'Title', 'Link']);
  eq('[11] pos 记的是它在整版里的第几个', idx.map((x) => x.pos), [0, 1, 4]);
}

/* --------------------------------------------------------- 主函数 */

function makeSheet(langCount, rowCount, langs) {
  const headers = ['Ad Name', 'Ad ID', 'Default Language', 'Title', 'Body', 'Link', 'Display Link'];
  for (let i = 1; i < langCount; i += 1) {
    headers.push(`Additional Language ${i}`, `Additional Title ${i}`, `Additional Body ${i}`,
      `Additional Link ${i}`, `Additional Display Link ${i}`);
  }
  /* 语言位 s 的语言列下标：slot 0 是第 2 列，之后每增加一位往后推 5 列 */
  const at = (s) => (s === 0 ? 2 : 5 * s + 2);
  const rows = [];
  for (let r = 0; r < rowCount; r += 1) {
    const row = new Array(headers.length).fill('');
    row[0] = `广告${r + 1}`;
    row[1] = `ID${r + 1}`;
    for (let s = 0; s < langCount; s += 1) {
      const L = at(s);
      row[L] = langs[s] || '';
      row[L + 1] = `标题${s + 1}`;
      row[L + 2] = `正文${s + 1}`;
      row[L + 3] = `https://x.com/${s + 1}`;
      row[L + 4] = `x.com/${s + 1}`;
    }
    rows.push(row);
  }
  return { headers, rows };
}

{
  /* 没有语言列 */
  const r = E.randomizeLanguages(['Ad Name'], [['A']], { seed: 1 });
  eq('[12] 没有语言列时整表跳过', r.skipped.noLang, 1);
  eq('[12] 一行都没改', r.changed, 0);
}

{
  /* 表里只有一个语言列 = 整表跳过（走的是 noLang 分支） */
  const one = makeSheet(1, 2, ['English']);
  const r1 = E.randomizeLanguages(one.headers, one.rows, { seed: 1 });
  eq('[13] 只有一个语言列的整表跳过', r1.skipped.noLang, 2);
  eq('[13] 不改', r1.changed, 0);

  /* 有多个语言列、但某一行只填了一个 = 那条不是多语言广告，单独跳过 */
  const two = makeSheet(2, 2, ['English', 'French']);
  two.rows[1][7] = '';
  const r2 = E.randomizeLanguages(two.headers, two.rows, {
    seed: 1, pool: 'English,French,German,Italian,Japanese', skipCopyCheck: true,
  });
  eq('[13] 只有一位的那行算 single 跳过', r2.skipped.single, 1);
}

{
  /* 确定性：同一个 seed 两次算出来一样 */
  const { headers, rows } = makeSheet(5, 6, ['English', 'French', 'German', 'Italian', 'Spanish']);
  const a = E.randomizeLanguages(headers, rows, { seed: 42, pool: 'English,French,German,Italian,Spanish,Japanese,Korean,Thai' });
  const b = E.randomizeLanguages(headers, rows, { seed: 42, pool: 'English,French,German,Italian,Spanish,Japanese,Korean,Thai' });
  eq('[14] 同 seed 同结果', a.rows, b.rows);
  const c = E.randomizeLanguages(headers, rows, { seed: 43, pool: 'English,French,German,Italian,Spanish,Japanese,Korean,Thai' });
  ok('[14] 换 seed 结果不同', JSON.stringify(a.rows) !== JSON.stringify(c.rows));
}

{
  /* 发牌：相邻两行不该是同一组语种（独立洗牌时相邻撞车的概率很高） */
  const { headers, rows } = makeSheet(4, 12, ['English', 'French', 'German', 'Italian']);
  const r = E.randomizeLanguages(headers, rows, {
    seed: 7,
    pool: 'English,French,German,Italian,Spanish,Japanese,Korean,Thai,Dutch,Polish',
    skipCopyCheck: true,
  });
  const sets = r.rows.map((row) => row.slice(2, 6).join('|'));
  ok('[15] 12 行里出现的语种组合不止一种', new Set(sets).size > 3, `实际 ${new Set(sets).size} 种`);
  let same = 0;
  for (let i = 1; i < sets.length; i += 1) if (sets[i] === sets[i - 1]) same += 1;
  eq('[15] 相邻两行没有完全相同的组合', same, 0);
}

{
  /* slotsMax：只用前 N 个语言位，其余清空（语言 + 文案 + 链接一起清） */
  const { headers, rows } = makeSheet(4, 1, ['English', 'French', 'German', 'Italian']);
  const r = E.randomizeLanguages(headers, rows, {
    seed: 3, slotsMax: 2,
    pool: 'English,French,German,Italian,Japanese,Korean',
    skipCopyCheck: true,
  });
  const row = r.rows[0];
  const langVals = [row[2], row[7], row[12], row[17]];
  eq('[16] 只填前两个语言位', langVals.filter(Boolean).length, 2);
  eq('[16] 第三个语言位清空', langVals[2], '');
  eq('[16] 第三个语言位的文案也清空', [row[13], row[14], row[15], row[16]], ['', '', '', '']);
  eq('[16] 只用了两个槽位', r.slotsUsed.length, 2);
}

{
  /* pin 默认落在最后一个非空位：Default Language 拿到随机语种 */
  const { headers, rows } = makeSheet(4, 1, ['English', 'French', 'German', 'Italian']);
  const r = E.randomizeLanguages(headers, rows, {
    seed: 5, pin: 'English',
    pool: 'English,French,German,Italian,Japanese,Korean',
    skipCopyCheck: true,
  });
  const row = r.rows[0];
  const langs = [row[2], row[7], row[12], row[17]];
  eq('[17] 固定语言在最后一个非空位', langs[3], 'English');
  ok('[17] Default Language 不是固定语言', langs[0] !== 'English', `实际 ${langs[0]}`);
  eq('[17] 固定语言落在 slot 3', r.pinSlot, 3);
  eq('[17] 记了搬了几版', r.bundlesMoved, 1);
}

{
  /* pinAt: 'first' 是旧行为 */
  const { headers, rows } = makeSheet(4, 1, ['English', 'French', 'German', 'Italian']);
  const r = E.randomizeLanguages(headers, rows, {
    seed: 5, pin: 'English', pinAt: 'first',
    pool: 'English,French,German,Italian,Japanese,Korean',
    skipCopyCheck: true,
  });
  eq('[18] pinAt:first 时固定语言占第一个位', r.rows[0][2], 'English');
  eq('[18] pinSlot 是 slot 0', r.pinSlot, 0);
}

{
  /* pin 不在这条广告里：默认整行不动，并报一句 */
  const { headers, rows } = makeSheet(3, 1, ['French', 'German', 'Italian']);
  const r = E.randomizeLanguages(headers, rows, {
    seed: 5, pin: 'English',
    pool: 'English,French,German,Italian,Japanese,Korean',
    skipCopyCheck: true,
  });
  eq('[19] 没有固定语言那一版就跳过', r.skipped.pin, 1);
  eq('[19] 行没动', r.rows[0], rows[0]);
  ok('[19] 有提示', r.warnings.some((w) => /原本没有/.test(w.message)));
}

{
  /* pinFill: 'borrow' 借第一版补一版 */
  const { headers, rows } = makeSheet(3, 1, ['French', 'German', 'Italian']);
  const r = E.randomizeLanguages(headers, rows, {
    seed: 5, pin: 'English', pinFill: 'borrow',
    pool: 'English,French,German,Italian,Japanese,Korean',
    skipCopyCheck: true,
  });
  eq('[20] 记了补了一版', r.pinFilled, 1);
  const langs = [r.rows[0][2], r.rows[0][7], r.rows[0][12]];
  ok('[20] 固定语言出现在某个位', langs.indexOf('English') >= 0, JSON.stringify(langs));
}

{
  /* 各语言位的标题/正文不一样 = 真翻译过，换标签等于说谎，要警告 */
  const { headers, rows } = makeSheet(3, 1, ['English', 'French', 'German']);
  rows[0][3] = '标题一';        /* slot 0 的 Title */
  rows[0][8] = 'Titre différent'; /* slot 1 的 Additional Title 1 */
  rows[0][13] = 'Anderer Titel';  /* slot 2 的 Additional Title 2 */
  const r = E.randomizeLanguages(headers, rows, {
    seed: 9, pool: 'English,French,German,Italian,Japanese,Korean',
  });
  ok('[21] 文案不一致要警告', r.warnings.some((w) => /各语言位的标题\/正文并不相同/.test(w.message)),
    JSON.stringify(r.warnings));
  eq('[21] 警告里点名了广告', r.warnings.find((w) => /并不相同/.test(w.message)).message.indexOf('广告1') >= 0, true);
}

{
  /* 文案都一样时不该报 */
  const { headers, rows } = makeSheet(3, 1, ['English', 'French', 'German']);
  rows[0][3] = '一样的标题'; rows[0][8] = '一样的标题'; rows[0][13] = '一样的标题';
  rows[0][4] = '一样的正文'; rows[0][9] = '一样的正文'; rows[0][14] = '一样的正文';
  const r = E.randomizeLanguages(headers, rows, { seed: 9, pool: 'English,French,German,Italian,Japanese' });
  ok('[22] 文案一致时不报', !r.warnings.some((w) => /并不相同/.test(w.message)), JSON.stringify(r.warnings));
}

{
  /* 池子比语言位还少：摇不出不重复的一组，保持原样并报一句 */
  const { headers, rows } = makeSheet(5, 1, ['English', 'French', 'German', 'Italian', 'Spanish']);
  const r = E.randomizeLanguages(headers, rows, { seed: 1, pool: 'English,French', skipCopyCheck: true });
  eq('[23] 池子太小就跳过这一行', r.skipped.pool, 1);
  eq('[23] 行没动', r.rows[0], rows[0]);
  ok('[23] 有提示', r.warnings.some((w) => /语言位比语言池里的语言还多/.test(w.message)));
}

{
  /* 不改传进来的二维数组 */
  const { headers, rows } = makeSheet(3, 2, ['English', 'French', 'German']);
  const snapshot = JSON.stringify(rows);
  E.randomizeLanguages(headers, rows, { seed: 1, pool: 'English,French,German,Italian,Japanese', skipCopyCheck: true });
  eq('[24] 不改传进来的行', JSON.stringify(rows), snapshot);
}

{
  /* 池子留空时退回内置池 */
  const { headers, rows } = makeSheet(3, 1, ['English', 'French', 'German']);
  const r = E.randomizeLanguages(headers, rows, { seed: 1, pool: '', skipCopyCheck: true });
  ok('[25] 空池回落到内置池', r.poolSize >= 50, `实际 ${r.poolSize}`);
}

/* -------------------------------------------------- unsupportedLangCells */

{
  const H = ['Default Language', 'Additional Language 1', 'Ad Name'];
  const rows = [
    ['English', 'Lao', 'A1'],
    ['Zulu', 'French', 'A2'],
    ['', '', 'A3'],
  ];
  const bad = E.unsupportedLangCells(H, rows);
  eq('[26] 找出两处不受支持的值', bad.length, 2);
  eq('[26] 行号是表里的行（含表头，从 2 开始）', bad.map((x) => x.row), [2, 3]);
  eq('[26] 列名对得上', [bad[0].column, bad[1].column], ['Additional Language 1', 'Default Language']);
}

{
  /* 同一个列里同一个坏值只报一次 */
  const H = ['Default Language'];
  const bad = E.unsupportedLangCells(H, [['Lao'], ['Lao'], ['Lao']]);
  eq('[27] 同一列同一个坏值只报一次', bad.length, 1);
}

/* -------------------------------------------------- preservePinnedLanguage */

{
  /* 处理前后行一一对应；固定语言那一版以导入原表为准 */
  const H = ['Default Language', 'Title', 'Additional Language 1', 'Additional Title 1'];
  const source = [['French', '原法文标题', 'English', '原英文标题']];
  const rows = [['German', '德文标题', 'English', '被覆盖过的英文标题']];
  const r = E.preservePinnedLanguage(H, source, rows, 'English');
  eq('[28] 固定语言那一版用原表的值', r[0][3], '原英文标题');
}

{
  /* skipCopy：标题/正文/链接描述留给文案随机化写 */
  const H = ['Default Language', 'Title', 'Additional Language 1', 'Additional Title 1'];
  const source = [['French', '原法文标题', 'English', '原英文标题']];
  const rows = [['German', '德文标题', 'English', '被覆盖过的英文标题']];
  const r = E.preservePinnedLanguage(H, source, rows, 'English', { skipCopy: true });
  eq('[29] skipCopy 时不覆盖文案', r[0][3], '被覆盖过的英文标题');
}

{
  eq('[30] 没给固定语言时原样返回', E.preservePinnedLanguage(['A'], [['1']], [['2']], ''), [['2']]);
  /* 表里没有这一版时不动 */
  const H = ['Default Language', 'Title'];
  eq('[31] 原表里没有这一版就保持原样', E.preservePinnedLanguage(H, [['French', 'x']], [['German', 'y']], 'English'), [['German', 'y']]);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 65-lang：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
