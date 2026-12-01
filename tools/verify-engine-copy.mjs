/* ============================================================================
   引擎 66-copy.js —— 语言位文案随机化（95KB）
   --------------------------------------------------------------------------
   多语言广告每个语言位都有自己的一套标题/正文。真正投的素材和落地页只想给
   一部分人看，其余语言位放「中性、与广告内容无关」的通用文案。

   两块：
     1）内置离线通用文案库（20 种常用语言），不联网就能出文件；
     2）从文案源抓句子，按「文字系统」分桶，中文句子不会落到缅甸语位。

   错了的表现：
     · 中文版位拿到 "Sing in the shower." 这种英文短句 → FB 判「未翻译」
     · 正文短得像模板 → 整版被判低质
     · 整排语言印同一段文案 → 同一个账号里几十条广告文案一模一样
     · 抓来的元数据（作者名、分类）被当正文写进广告

   跑法：node tools/verify-engine-copy.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NS = path.join(ROOT, '01/lib/engine');
const files = ['00-ns.js', '10-codec.js', '65-lang.js', '66-copy.js']
  .map((f) => fs.readFileSync(path.join(NS, f), 'utf8'));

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
new Function('globalThis', files.join('\n;\n'))(root);
const E = root.FBAdCleaner;

/* ============================================================ 内置文案库 */

{
  const langs = E.copyLangs();
  ok('[1] 至少 20 种语言', langs.length >= 20, `实际 ${langs.length}`);
  const empty = langs.filter((l) => {
    const c = E.GENERIC_COPY[l];
    return !c || !c.titles || !c.titles.length || !c.bodies || !c.bodies.length;
  });
  eq('[1] 每种语言都有标题和正文', empty, []);
  const bad = langs.filter((l) => E.GENERIC_COPY[l].titles.some((t) => typeof t !== 'string' || !t.trim()));
  eq('[1] 标题都是非空字符串', bad, []);
}

{
  const c = E.offlineCopyFor('English', 1);
  ok('[2] 拿到一条英文文案', c && c.title && c.body, JSON.stringify(c));
  ok('[2] 正文比标题长', c.body.length > c.title.length);
  eq('[2] 同 seed 同结果', E.offlineCopyFor('English', 1), c);
  eq('[2] 认不出的语言给 null', E.offlineCopyFor('某个自定义语种', 1), null);
  /* 中文库的文案得真是中文 */
  const zh = E.offlineCopyFor('Chinese (Simplified)', 3);
  ok('[2] 中文版位的标题是中文', /[\u4e00-\u9fff]/.test(zh.title), zh.title);
  ok('[2] 中文版位的正文是中文', /[\u4e00-\u9fff]/.test(zh.body), zh.body.slice(0, 40));
}

{
  const r = E.buildOfflineCopy(['English', 'French', '某个自定义语种'], 7);
  ok('[3] 两种认识的语言都有', r.map.English && r.map.French, Object.keys(r.map).join(','));
  eq('[3] 认不出的进 missing', r.missing, ['某个自定义语种']);
}

/* ==================================================== textScript / script */

{
  eq('[4] 英文是 latin', E.textScript('Hello there, nice day'), 'latin');
  eq('[4] 中文是 cjk', E.textScript('今天天气不错'), 'cjk');
  eq('[4] 日文假名也是 cjk', E.textScript('こんにちは世界'), 'cjk');
  eq('[4] 韩文是 hangul', E.textScript('안녕하세요'), 'hangul');
  eq('[4] 俄文是 cyrillic', E.textScript('Привет мир'), 'cyrillic');
  eq('[4] 泰文是 thai', E.textScript('สวัสดีครับ'), 'thai');
  eq('[4] 阿拉伯文是 arabic', E.textScript('مرحبا بالعالم'), 'arabic');
  eq('[4] 空值是 latin（兜底）', E.textScript(''), 'latin');
}

{
  eq('[5] 中文语言要 cjk', E.scriptOfLang('Chinese (Simplified)'), 'cjk');
  eq('[5] 日文也要 cjk', E.scriptOfLang('Japanese'), 'cjk');
  eq('[5] 韩文要 hangul', E.scriptOfLang('Korean'), 'hangul');
  eq('[5] 阿拉伯语要 arabic', E.scriptOfLang('Arabic'), 'arabic');
  eq('[5] 俄语要 cyrillic', E.scriptOfLang('Russian'), 'cyrillic');
  eq('[5] 大小写不敏感', E.scriptOfLang('arabic'), 'arabic');
  eq('[5] 认不出的语言当 latin', E.scriptOfLang('某个自定义语种'), 'latin');
  eq('[5] 空值给 latin', E.scriptOfLang(''), 'latin');
}

/* ==================================================== extractCopyCandidates */

{
  const r = E.extractCopyCandidates('{"hitokoto":"世事如棋，落子无悔"}');
  ok('[6] JSON 模式', r.mode === 'json', r.mode);
  eq('[6] 抽出一条句子', r.items, ['世事如棋，落子无悔']);
}

{
  /* advice 这个键是特意补进 TEXT_KEYS 的：漏了它整段会被当 HTML 分支处理 */
  const r = E.extractCopyCandidates('{"slip":{"id":98,"advice":"Take a deep breath today."}}');
  eq('[7] 认 advice 键', r.items, ['Take a deep breath today.']);
  eq('[7] 是 JSON 模式', r.mode, 'json');
}

{
  /* 元数据不能当文案：author / category 都在 META_KEYS 里 */
  const r = E.extractCopyCandidates('{"author":"Joseph Jostar","text":"真正的一句文案","category":"天气"}');
  eq('[8] 只收 text，不收 author/category', r.items, ['真正的一句文案']);
}

{
  const r = E.extractCopyCandidates('<p>第一句</p><p>第二句</p><div>第三句</div>');
  eq('[9] HTML 剥标签按块切', r.items, ['第一句', '第二句', '第三句']);
  eq('[9] 是文本模式', r.mode, 'text');
}

{
  const r = E.extractCopyCandidates('一句话。第二句！第三句？');
  eq('[10] 中文句号问号都当分隔', r.items, ['一句话', '第二句', '第三句']);
}

{
  const r = E.extractCopyCandidates('{坏掉的 json');
  eq('[11] 坏 JSON 退化到文本分支', r.mode, 'text');
  ok('[11] 不抛错', Array.isArray(r.items));
}

/* ========================================================= cleanCandidates */

{
  const kept = E.cleanCandidates([
    '一句正常长度的中文文案在这里',
    '短句',                                        // 太短
    'a'.repeat(200),                               // 太长
    '看这里 https://x.com 有东西',                  // 带链接
    'www.example.com',                             // 带域名
    '只要 999 元就能拿到',                          // 带数字报价
    '这件东西现在打 8 折',                          // —— 但「8」不是三位数，保留
    '限时优惠 立即购买',                            // 带推销词
    '带个表情 😀 的句子',                           // 带 emoji
    '{"key":"value"}',                             // JSON 片段
    '一句正常长度的中文文案在这里',                  // 重复
  ]);
  eq('[12] 只留下合法的两条', kept, ['一句正常长度的中文文案在这里', '这件东西现在打 8 折']);
}

{
  eq('[13] 去重不分大小写', E.cleanCandidates(['Hello there friend', 'hello there friend']).length, 1);
  eq('[13] 空白折叠', E.cleanCandidates(['  多个   空格  要压缩  ']), ['多个 空格 要压缩']);
  eq('[13] 空数组不炸', E.cleanCandidates(null), []);
}

/* ======================================================= isLegacyCopySource */

{
  ok('[14] 两条老默认都是老配置', E.isLegacyCopySource(E.COPY_SOURCE_LEGACY.join('\n')));
  ok('[14] 只留一条也算老配置', E.isLegacyCopySource(E.COPY_SOURCE_LEGACY[0]));
  ok('[14] 加了新源就不是老配置（默认源本身是字符串）', E.isLegacyCopySource(E.COPY_SOURCE_DEFAULT) === false);
  ok('[14] 空文本不是老配置', E.isLegacyCopySource('') === false);
  ok('[14] 注释行被忽略', E.isLegacyCopySource('# 说明\n' + E.COPY_SOURCE_LEGACY[0]));
  ok('[14] 大小写不影响判断', E.isLegacyCopySource(E.COPY_SOURCE_LEGACY[0].toUpperCase()));
}

/* ========================================================= buildCopyFromPool */

{
  const pool = [
    '今天的心情像风一样轻',
    '窗外的树影摇了一下午',
    'The morning light came through the window',
    'A quiet street after the rain',
  ];
  const r = E.buildCopyFromPool(pool, ['Chinese (Simplified)', 'English', 'Arabic'], 11);
  ok('[15] 中文版位有文案', !!r.map['Chinese (Simplified)']);
  ok('[15] 英文版位有文案', !!r.map.English);
  const zh15 = r.map['Chinese (Simplified)'] || {};
  const en15 = r.map.English || {};
  ok('[15] 中文版位拿到的是中文', /[\u4e00-\u9fff]/.test(String(zh15.body || '')), String(zh15.body || '').slice(0, 40));
  ok('[15] 英文版位拿到的是英文', /^[A-Za-z]/.test(String(en15.body || '')), String(en15.body || '').slice(0, 30));
  eq('[15] 池子里没有阿拉伯文 → 记 missing', r.missing, ['Arabic']);
  eq('[15] poolSize 是清洗后的条数', r.poolSize, 4);
}

{
  const r = E.buildCopyFromPool([], ['English', 'French'], 1);
  eq('[16] 空池时全进 missing', r.missing, ['English', 'French']);
  eq('[16] poolSize 是 0', r.poolSize, 0);
  eq('[16] map 是空的', Object.keys(r.map), []);
}

{
  /* 同 seed 同结果 */
  const pool = ['第一句中文文案在这里', '第二句中文文案在这里', '第三句中文文案在这里'];
  const a = E.buildCopyFromPool(pool, ['Chinese (Simplified)'], 5);
  const b = E.buildCopyFromPool(pool, ['Chinese (Simplified)'], 5);
  eq('[17] 同 seed 结果一致', a.map, b.map);
}

/* ================================================================ applyCopy */

const COPY_H = ['Ad Name', 'Default Language', 'Title', 'Body', 'Link Description',
  'Additional Language 1', 'Additional Title 1', 'Additional Body 1', 'Additional Link Description 1'];

{
  eq('[18] 没有多语言列时给警告', (() => {
    const r = E.applyCopy(['Ad Name', 'Title'], [['A', 't']], {}, {});
    return r.warnings.length >= 1 && /没有多语言列/.test(r.warnings[0].message);
  })(), true);
}

{
  /* 正常写：两个语言位的标题/正文都填上 */
  const rows = [['广告一', 'Chinese (Simplified)', '原标题', '原正文', '',
    'English', '原英文标题', '原英文正文', '']];
  const r = E.applyCopy(COPY_H, rows, {}, { seed: 1 });
  eq('[19] 改了一行', r.changed, 1);
  ok('[19] Default 位的标题换成中文', /[\u4e00-\u9fff]/.test(r.rows[0][2]), r.rows[0][2]);
  ok('[19] Additional 1 位的标题换成英文', /^[A-Za-z]/.test(r.rows[0][6]), r.rows[0][6]);
  eq('[19] 两个语言位都写了', r.slotsWritten, 2);
  ok('[19] 标题不再等于原文', r.rows[0][2] !== '原标题');
}

{
  /* skipSlots 保护固定语言那一版 */
  const rows = [['广告一', 'Chinese (Simplified)', '原标题', '原正文', '',
    'English', '原英文标题', '原英文正文', '']];
  const r = E.applyCopy(COPY_H, rows, {}, { seed: 1, skipSlots: [1] });
  eq('[20] 被保护的版位文案不动', [r.rows[0][6], r.rows[0][7]], ['原英文标题', '原英文正文']);
  ok('[20] 另一版还是改了', r.rows[0][2] !== '原标题');
}

{
  /* 同 seed 同结果 */
  const rows = [['广告一', 'Chinese (Simplified)', '', '', '', 'English', '', '', '']];
  const a = E.applyCopy(COPY_H, rows, {}, { seed: 9 });
  const b = E.applyCopy(COPY_H, rows, {}, { seed: 9 });
  eq('[21] 同 seed 结果一致', a.rows, b.rows);
  const c = E.applyCopy(COPY_H, rows, {}, { seed: 10 });
  ok('[21] 换 seed 结果不同', JSON.stringify(a.rows) !== JSON.stringify(c.rows));
}

{
  /* 不同行拿到不同文案（按行换种子）；每行只有一个非空的语言位 */
  const rows = [
    ['广告一', 'Chinese (Simplified)', '', '', '', '', '', '', ''],
    ['广告二', 'Chinese (Simplified)', '', '', '', '', '', '', ''],
    ['广告三', 'Chinese (Simplified)', '', '', '', '', '', '', ''],
  ];
  const r = E.applyCopy(COPY_H, rows, {}, { seed: 1 });
  eq('[22] 三行都改了', r.changed, 3);
  eq('[22] 每行只写一个语言位', r.slotsWritten, 3);
  const titles = r.rows.map((x) => x[2]);
  ok('[22] 三行的标题不全一样（按行换种子）', new Set(titles).size > 1, JSON.stringify(titles));
  eq('[22] 每行用的语言记了一次', r.langs, ['Chinese (Simplified)']);
}

{
  /* 不改传进来的行 */
  const rows = [['广告一', 'Chinese (Simplified)', '原标题', '原正文', '', 'English', '', '', '']];
  const snapshot = JSON.stringify(rows);
  E.applyCopy(COPY_H, rows, {}, { seed: 1 });
  eq('[23] 不改传进来的行', JSON.stringify(rows), snapshot);
}

{
  /* 第三参误传成整套 { map, seed, fallback } 时自动拆包 */
  const rows = [['广告一', 'Chinese (Simplified)', '', '', '', 'English', '', '', '']];
  const whole = E.buildOfflineCopy(['Chinese (Simplified)', 'English'], 4);
  const opts = { map: whole.map, seed: 4, fallback: true };
  const r = E.applyCopy(COPY_H, rows, opts);
  eq('[24] 自动拆包后仍然写进去了', r.changed, 1);
  eq('[24] 两个语言位都写了', r.slotsWritten, 2);
}

{
  /* 传进来的文案表优先于内置库 */
  const rows = [['广告一', 'Chinese (Simplified)', '', '', '', 'English', '', '', '']];
  const map = { 'Chinese (Simplified)': { title: '我自己的标题', body: '我自己的正文内容，长度也够长不会被兜底换掉。' } };
  const r = E.applyCopy(COPY_H, rows, map, { seed: 1, fallback: false });
  eq('[25] 用自己的标题', r.rows[0][2], '我自己的标题');
  eq('[25] 用自己的正文', r.rows[0][3], '我自己的正文内容，长度也够长不会被兜底换掉。');
}

{
  /* fallback:false 且没有该语言 → 记 missing，不写 */
  const rows = [['广告一', 'Chinese (Simplified)', '原标题', '', '', 'English', '原标题2', '', '']];
  const r = E.applyCopy(COPY_H, rows, {}, { seed: 1, fallback: false, skipSlots: [] });
  ok('[26] 没有文案源时记 missing', r.missing.length > 0, JSON.stringify(r.missing));
  eq('[26] 原标题保留', r.rows[0][2], '原标题');
}

{
  /* languagesInRows 列出这份表里出现了哪些语言 */
  const rows = [
    ['广告一', 'Chinese (Simplified)', '', '', '', 'English', '', '', ''],
    ['广告二', 'Chinese (Simplified)', '', '', '', 'French', '', '', ''],
  ];
  const langs = E.languagesInRows(COPY_H, rows);
  eq('[27] 去重后三种语言', langs.sort(), ['Chinese (Simplified)', 'English', 'French']);
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`引擎 66-copy：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
