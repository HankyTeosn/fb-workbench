/*
  verify-m06-plan-helpers.mjs · 06 计划层里三个小函数

  这三个都不起眼，但各自管一件会让系列/组张冠李戴的事：

    1. pixelOf  —— 面板上填的像素优先，填错了要往后退回表里的列，不能把「abc」当像素 ID
    2. warnOnce —— 同一件事只警告一次。56 条广告各说一遍，面板会被刷屏
    3. pathOf   —— 读 01 导出时多写的那列 FB Path Key，用它的原话认「这行原本属于哪个系列、哪个组」。
                   没有这列的老表退回按名字分组（同名两个系列会被合并——老行为）。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail)); }
}
function check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('源码里找不到：' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

/* stripId / cell 是这两个函数的依赖，一起抽。
   开头那个 `var idx;` 很关键：pathOf 读的是闭包里的 idx，如果不在沙箱里声明，
   它会落到 globalThis 上——每建一个沙箱就把上一个的覆盖掉。 */
/* regionalCategories 用到模块级常量 REGION_CATEGORIES（中英双语键 → Meta 枚举），
   沙箱里没有模块作用域，得先把它整段抽出来。 */
const REGION_TABLE = (SRC.match(/^ {2}var REGION_CATEGORIES = \{[\s\S]*?^ {2}\};/m) || [''])[0]
/* headerIndex 2.7.26 起还会走一遍中文别名表（CN_ALIAS），它是个数组常量，
   上面那条正则只认对象（`= {`）。不抽出来的话，只要哪个用例碰 headerIndex，
   沙箱里就是 ReferenceError: CN_ALIAS is not defined。 */
const CN_TABLE = (SRC.match(/^ {2}var CN_ALIAS = \[[\s\S]*?^ {2}\];/m) || [''])[0]
const BODY = 'var idx;\n' + REGION_TABLE + '\n' + CN_TABLE + '\n' + [
  sliceFn('function stripId('),
  sliceFn('function headerIndex('),
  sliceFn('function cell('),
  sliceFn('function pixelOf('),
  sliceFn('function pathOf('),
  sliceFn('function permalinkVideoId('),
  sliceFn('function imageOwnerOf('),
  sliceFn('function hashOf('),
  sliceFn('function advAudienceOf('),
  /* locationTypesOf 现在是 locationTypesParse 的薄包装（要拿到 dropped 就得解析一次），
     两个都得抽进沙箱，不然包装里那个名字是 undefined。 */
  sliceFn('function locationTypesParse('),
  sliceFn('function locationTypesOf('),
  sliceFn('function individualSettingOf('),
  sliceFn('function regionalCategories('),
].join('\n');

function mk(headers) {
  const rows = [];
  const api = new Function('rows', BODY +
    '\nreturn { pixelOf, pathOf, headerIndex, cell, stripId, permalinkVideoId, imageOwnerOf, hashOf,'
    + ' advAudienceOf, locationTypesParse, locationTypesOf, individualSettingOf, regionalCategories,' +
    ' setIdx: function (r) { idx = r; } };'
  )(rows);
  const idx = api.headerIndex(headers);
  api.setIdx(idx);
  return api;
}

/* ================= [1] pixelOf：面板覆盖 ================= */
console.log('\n[1] pixelOf 面板覆盖');
{
  const h = ['Optimized Conversion Tracking Pixels', 'Pixel ID', 'FB Path Key'];
  const a = mk(h);
  const row = ['111111', '', 'C/S'];
  const w = [];
  check('[1] 面板填了数字就用面板的', a.pixelOf(row, a.headerIndex(h), '999999', w, 0), '999999');
  check('[1] 面板填了数字时不发警告', w.length, 0);

  const w2 = [];
  check('[1] 面板填了非数字时退回表里的列', a.pixelOf(row, a.headerIndex(h), 'abc', w2, 0), '111111');
  ok('[1] 面板填错了要警告（带行号与原文）', w2.length === 1 && /第 1 行/.test(w2[0]) && /abc/.test(w2[0]), JSON.stringify(w2));

  const w3 = [];
  check('[1] 面板没填时直接读列', a.pixelOf(row, a.headerIndex(h), '' , w3, 0), '111111');
  check('[1] 面板没填时不警告', w3.length, 0);
}

/* ================= [2] pixelOf：列的优先级与噪声值 ================= */
console.log('\n[2] pixelOf 列的优先级与噪声值');
{
  const h = ['Optimized Conversion Tracking Pixels', 'Conversion Tracking Pixels', 'Pixel ID', 'Pixel IDs'];
  const a = mk(h);
  const idx = a.headerIndex(h);
  check('[2] 四列里第一列优先', a.pixelOf(['111111', '222222', '333333', '444444'], idx, '', null, 0), '111111');
  check('[2] 第一列是 n/a 时看第二列', a.pixelOf(['n/a', '222222', '333333', '444444'], idx, '', null, 0), '222222');
  check('[2] N/A 大小写不敏感', a.pixelOf(['N/A', '', '333333', ''], idx, '', null, 0), '333333');
  check('[2] 减号与破折号也算空', a.pixelOf(['-', '—', '333333', ''], idx, '', null, 0), '333333');
  check('[2] None 不算像素', a.pixelOf(['None', 'null', '333333', ''], idx, '', null, 0), '333333');
  check('[2] 多值按逗号拆，取第一个能用的', a.pixelOf(['', '', '111111,222222', ''], idx, '', null, 0), '111111');
  check('[2] 多值按顿号拆分', a.pixelOf(['', '', '111111、222222', ''], idx, '', null, 0), '111111');
  check('[2] 多值里第一个不是数字时继续找', a.pixelOf(['', '', 'abc 222222', ''], idx, '', null, 0), '222222');
  check('[2] 全都没有时给空串', a.pixelOf(['', '', '', ''], idx, '', null, 0), '');
  check('[2] 没有像素列时给空串', mk(['Name']).pixelOf(['x'], 0, '', null, 0), '');
}

/* ================= [3] stripId 的语义（pixelOf 依赖它） ================= */
console.log('\n[3] stripId');
{
  const a = mk(['x']);
  check('[3] 纯数字原样', a.stripId('123456'), '123456');
  check('[3] v: 前缀剥掉', a.stripId('v:123456'), '123456');
  check('[3] 带空格也认', a.stripId('  123456  '), '123456');
  check('[3] 不到 5 位不算', a.stripId('123'), '');
  check('[3] act_ 前缀不算（那是账户 ID）', a.stripId('act_123456'), '');
}

/* ================= [4] warnOnce ================= */
console.log('\n[4] warnOnce');
{
  /* 它在 buildPlan 里是闭包，依赖 warned / warnings；这里单独拼一个等价沙箱 */
  const warned = {};
  const warnings = [];
  const warnOnce = new Function('warned', 'warnings', sliceFn('function warnOnce(') +
    '\nreturn warnOnce;')(warned, warnings);

  warnOnce('lang:xx', '语言「xx」不认识');
  warnOnce('lang:xx', '语言「xx」不认识');
  warnOnce('lang:xx', '又一条同 key 的');
  check('[4] 同 key 只说一次', warnings.length, 1);

  warnOnce('lang:yy', '语言「yy」不认识');
  check('[4] 换 key 就再说一次', warnings.length, 2);
  check('[4] 两条内容各自保留', [warnings[0], warnings[1]], ['语言「xx」不认识', '语言「yy」不认识']);
}

/* ================= [5] pathOf ================= */
console.log('\n[5] pathOf');
{
  const h = ['FB Path Key'];
  const a = mk(h);
  const idx = a.headerIndex(h);
  check('[5] 没有这一列时返回 null', mk(['Name']).pathOf(['x']), null);
  check('[5] 值是空的返回 null', a.pathOf([''], idx), null);
  const p = a.pathOf(['C1/S1'], idx);
  /* 路径键带 '\u0005p:' 前缀：路径首段万一长得像 ID 键（'\u0003id:12345'）
     就会把两个系列合成一个，加上只由这里插入的 '\u0005' 就不可能撞上。 */
  check('[5] 拆出系列名（带路径前缀）', p && p.camp, '\u0005p:C1');
  check('[5] set 用 \\u0001 拼系列与组（防同名碰撞）', p && p.set, '\u0005p:C1\u0001S1');
  const q = a.pathOf(['C1/'], idx);
  check('[5] 组名空缺也给出可用的 set', q && q.set, '\u0005p:C1\u0001');
  check('[5] 只有系列名时组为空串', q && q.set.split('\u0001')[1], '');
  const r = a.pathOf(['只有系列'], idx);
  check('[5] 只有一段时当作系列名', r && r.camp, '\u0005p:只有系列');
  check('[5] 路径前缀不能和 ID 键前缀相同', (p && p.camp).indexOf('\u0005p:'), 0);
}

/* ================= [6b] permalinkVideoId：视频号的第二来源 ================= */
console.log('\n[6b] permalinkVideoId');
{
  /* 2026-11-26 实测：同一份表里 Video ID 那一列 30/30 都读不到（Meta 回
     code 100 · subcode 33），而同一行 Permalink 里的视频号 30/30 都能用，
     拿它建创意 200 建成。所以这一列是可救命的第二来源，解析必须严——
     认错一个数字就等于把广告建到别的视频上。 */
  const a = mk(['x']);
  check('[6b] 标准主页视频链接', a.permalinkVideoId('https://www.facebook.com/61551582954575/videos/1900000000000018'), '1900000000000018');
  check('[6b] 末尾带斜杠也认', a.permalinkVideoId('https://www.facebook.com/61551582954575/videos/1900000000000018/'), '1900000000000018');
  check('[6b] 数字主页号（/videos/ 前面是主页）', a.permalinkVideoId('https://facebook.com/100000000000001/videos/1234567890'), '1234567890');
  check('[6b] /posts/ 不算视频（那是帖子）', a.permalinkVideoId('https://www.facebook.com/100000000000001/posts/1234567890'), '');
  check('[6b] watch/?v= 这种不带路径段的不认（无法确认是哪个视频对象）', a.permalinkVideoId('https://www.facebook.com/watch/?v=1234567890'), '');
  check('[6b] 非 facebook 域名不认', a.permalinkVideoId('https://www.example.com/a/videos/1234567890'), '');
  check('[6b] 子域名 facebook.com 认（m.facebook.com）', a.permalinkVideoId('https://m.facebook.com/a/videos/1234567890'), '1234567890');
  check('[6b] 伪装域名不认（notfacebook.com）', a.permalinkVideoId('https://notfacebook.com/a/videos/1234567890'), '');
  check('[6b] 位数太少不算视频号', a.permalinkVideoId('https://www.facebook.com/a/videos/123'), '');
  check('[6b] 空值给空串', a.permalinkVideoId(''), '');
  check('[6b] null 给空串', a.permalinkVideoId(null), '');
  check('[6b] 乱码不抛错，给空串', a.permalinkVideoId('这不是链接'), '');
  check('[6b] 带查询串也认（?comment_id=…）', a.permalinkVideoId('https://www.facebook.com/a/videos/1234567890?comment_id=1'), '1234567890');

  /* ================= [6d] imageOwnerOf：表里那张图是从哪个户导出的 =================
     `Image Hash` 一列在官方导出里是 `<源账户ID>:<32位hash>`。
     前缀就是这枚素材最初上传到的户——目标户没有这张图时靠它回源户捞
     （2.7.13；act_900000000000010 那户 0/24 有图，全靠这一步把 8 条广告建出来）。 */
  console.log('\n[6d] imageOwnerOf');
  check('[6d] 带前缀取出源户', a.imageOwnerOf('2691141671229686:5b9a5a6dabaac9c6a5dfd9d6973b4f00'), '2691141671229686');
  check('[6d] 大写 hex 也认', a.imageOwnerOf('2691141671229686:5B9A5A6DABAAC9C6A5DFD9D6973B4F00'), '2691141671229686');
  check('[6d] 只有 hash 没前缀就不猜', a.imageOwnerOf('5b9a5a6dabaac9c6a5dfd9d6973b4f00'), '');
  check('[6d] 前缀位数太少不算户号', a.imageOwnerOf('123:5b9a5a6dabaac9c6a5dfd9d6973b4f00'), '');
  check('[6d] hash 位数不对也不算', a.imageOwnerOf('2691141671229686:abc'), '');
  check('[6d] 空值给空串', a.imageOwnerOf(''), '');
  check('[6d] null 给空串', a.imageOwnerOf(null), '');
  check('[6d] 前后空格去掉', a.imageOwnerOf('  2691141671229686:5b9a5a6dabaac9c6a5dfd9d6973b4f00  '), '2691141671229686');
  ok('[6d] 广告对象上挂了 imageOwner',
    /imageOwner: imageOwnerOf\(cell\(row, idx, 'Image Hash'\)\)/.test(SRC), '');
  ok('[6d] 语言位前缀也当兜底（Image Hash 为空时还能从语言位取）',
    /imageOwnerOf\(\(langs\[0\] && langs\[0\]\.imageHashRaw\) \|\| ''\)/.test(SRC), '');
}

/* ================= [6] 源码守护 ================= */
console.log('\n[6] 源码守护');
{
  ok('[6] 噪声值清单里有 n/a', /\^\(n\\\/\?a\|none\|null\|-\|—\)\$/i.test(SRC), '');
  ok('[6] 像素四列按这个顺序找', /'Optimized Conversion Tracking Pixels', 'Conversion Tracking Pixels', 'Pixel ID', 'Pixel IDs'/.test(SRC), '');
  ok('[6] 面板填错时要警告', /面板填的像素「' \+ ov \+ '」不是数字 ID/.test(SRC), '');

  /* 地区监管（Regional Regulated Categories）：这一类漏发的后果是过不了审 / 上线后被下架，
     比「少发一个开关」重一档，所以它有自己的提示，不能并进「这几列没发出去」。 */
  ok('[6] 地区监管类别有自己的检查，没并进 unsent 那一条', /checkRegionRegulation/.test(SRC), '');
  ok('[6] 地区监管认四个列名写法（官方导出改过名）',
    /RC_COLS = \['Regional Regulated Categories', 'Regional Regulation Categories',/.test(SRC), '');
  /* 2026-11-28：文案从「发不出去的类别」改成「认不出的类别」，因为
     BRAZIL_REGULATION 这类其实能发（走 universal_* 那对键），
     真正认不出的才会落到这条。断言跟着口径走。 */
  ok('[6] 类别不认识要说出是哪个', /有这一版认不出的类别（/.test(SRC), '');
  ok('[6] 缺受益方 / 付款方 ID 也要说', /missing\.join\(' \/ '\)/.test(SRC) && /的数字 ID —— 缺 ID 时不发地区监管声明/.test(SRC), '');
  ok('[6] 类别全不认识时不再说缺 ID（补 ID 也发不出去）',
    /if \(!knownSeen\.length\) return;/.test(SRC), '');
  /* 导出器给「没设」的写法不止 [] 和 NONE。实测 N/A / - / 未设置 以前会被当成一个
     「认不出的类别」报出来 —— 假警告比不报更糟，用户会去翻一个根本没写的类别。 */
  ok('[6] 空值标记表覆盖 N/A 这类写法',
    /BLANK = \['\[\]', 'NONE', 'N\/A', 'NA', '-',/.test(SRC), '');
  /* 一张表里可能出现在不同行上的好几个认不出的类别。以前只取第一条，
     用户会以为只有一个词有问题。 */
  /* 2026-11-28：分桶多了 universal 那一组（澳洲通用 / 巴西监管 / 马来西亚通用 /
     泰国通用 / 美国证券牌照），它们走 universal_beneficiary 那一对键，不是认不出。 */
  ok('[6] 认不出的类别按行累加，不只取第一条',
    /var bucket = \(known\.indexOf\(c\) >= 0 \|\| universal\.indexOf\(c\) >= 0\) \? knownSeen : unknown;/.test(SRC) &&
      /if \(bucket\.indexOf\(c\) < 0\) bucket\.push\(c\);/.test(SRC), '');
  /* 这一列是按行读的：只有一部分行写了，别的行建出来就不声明。表级提示看不出来。 */
  ok('[6] 半覆盖（只有部分行写了这一列）要单独说',
    /rcSeen\.withVal && rcSeen\.withVal < rcSeen\.rows/.test(SRC) &&
      /这一列是按行读的/.test(SRC), '');
  ok('[6] 文案里要点明「可能过不了审 / 被下架」',
    /不声明的广告可能过不了审，或者上线之后被下架/.test(SRC), '');
  ok('[6] pathOf 的 set 用 \\u0001 拼', /\(p\[0\] \|\| ''\) \+ '\\u0001' \+ \(p\[1\] \|\| ''\)/.test(SRC), '');
  ok('[6] warnOnce 用 warned 表去重', /if \(warned\[key\]\) return;/.test(SRC), '');
  /* 正则套正则的转义写不对就会假绿/假红，这里直接数原文片段。 */
  ok('[6] permalinkVideoId 只认 /videos/<数字>',
    SRC.indexOf('var m = /^\\/[^/]+\\/videos\\/(\\d{5,})\\/?$/.exec(u.pathname);') >= 0, '');
  ok('[6] 广告对象上挂了 videoIdAlt', /videoIdAlt: permalinkVideoId\(cell\(row, idx, 'Permalink'\)\)/.test(SRC), '');
  ok('[6] 广告组读了 Advantage Audience', /advAudience: advAudienceOf\(cell\(row, idx, 'Advantage Audience'\)\)/.test(SRC), '');
  /* 调用点现在先解析一次（要拿 dropped 报给用户），产物是 locTypes.ok。 */
  ok('[6] 广告组读了 Location Types',
    /var locTypes = locationTypesParse\(cell\(row, idx, 'Location Types'\)\);/.test(SRC) &&
      /locationTypes: locTypes\.ok,/.test(SRC), '');
  ok('[6] 位置类型里认不出的值会报给用户，不静默丢',
    /locTypes\.dropped\.length/.test(SRC) && /这些位置类型不会被投/.test(SRC), '');
  ok('[6] 广告组读了 Individual Setting', /individualSetting: individualSettingOf\(cell\(row, idx, 'Individual Setting'\)\)/.test(SRC), '');
}

/* ================= [6c] 赋能型受众 / 位置类型 / 单项扩量 ================= */
console.log('\n[6c] Advantage Audience / Location Types / Individual Setting');
{
  const a = mk(['Advantage Audience', 'Location Types', 'Individual Setting']);
  check('[6c] 表里写 1 就是开', a.advAudienceOf('1'), 1);
  check('[6c] 表里写 0 就是关', a.advAudienceOf('0'), 0);
  check('[6c] 表里没这一列（空）是 null，交给发送端兜 1', a.advAudienceOf(''), null);
  check('[6c] 乱写的东西不当成 1', a.advAudienceOf('扩量'), null);
  check('[6c] 导出器写 true 也认', a.advAudienceOf('TRUE'), 1);

  check('[6c] 位置类型拆成数组',
    JSON.stringify(a.locationTypesOf('frequently_in, home, recent')),
    JSON.stringify(['frequently_in', 'home', 'recent']));
  check('[6c] 空格分隔也认',
    JSON.stringify(a.locationTypesOf('home recent')), JSON.stringify(['home', 'recent']));
  check('[6c] Meta 不认的词丢掉（宁可少投也别整组建不出来）',
    JSON.stringify(a.locationTypesOf('home, 火星')), JSON.stringify(['home']));
  check('[6c] 空就是空数组', JSON.stringify(a.locationTypesOf('')), '[]');
  /* 反过来的那道门：整段值本身带空格时，不能先按空白切。
     'Frequently In' 先按空白切会变成 frequently + in，两个都不在白名单，
     整段丢掉 —— 真表里现在写的是 frequently_in 下划线形式，但别的导出器会写
     人类可读形式，丢掉等于悄悄少投一类位置。
     （2026-11-26 之前这条用的是 Recently Visited；查文档后官方只说认
     home / recent，recently_visited 属于猜的值，已从白名单删掉，改用
     仍在校名单里的 Frequently In 测同一个机制。） */
  check("[6c] 'Frequently In' 这种整段带空格的，要当成一个词",
    JSON.stringify(a.locationTypesOf('Home, Frequently In')),
    JSON.stringify(['home', 'frequently_in']));
  /* 删掉的那五个值不能再被静默吞下：要按「没认出来的值」漏出来 */
  check("[6c] Recently Visited 现在算没认出来（Meta 文档只认 home / recent）",
    JSON.stringify(a.locationTypesParse('home, Recently Visited').dropped),
    JSON.stringify(['Recently Visited']));
  check("[6c] 官方那两个值照旧认得",
    JSON.stringify(a.locationTypesParse('home, recent').dropped),
    JSON.stringify([]));
  /* 混合分隔符：半角逗号 + 全角分号都要认 */
  check('[6c] 半角逗号、全角分号混着写都认',
    JSON.stringify(a.locationTypesOf('home;recent；frequently_in')),
    JSON.stringify(['home', 'recent', 'frequently_in']));
  /* 同一个词写两遍只留一份（Meta 会因为重复枚举报错） */
  check('[6c] 重复的词只留一份',
    JSON.stringify(a.locationTypesOf('home, home, recent')),
    JSON.stringify(['home', 'recent']));
  /* 认不出的值必须能被点名，否则「写了三种只投了一种」没人知道 */
  check('[6c] dropped 报出认不出的那个值',
    JSON.stringify(a.locationTypesParse('home, unknown').dropped), JSON.stringify(['unknown']));
  check('[6c] 全认识时 dropped 是空的',
    JSON.stringify(a.locationTypesParse('frequently_in, home, recent').dropped), '[]');
  check('[6c] 整段都认不出（中文/火星文）也要报',
    JSON.stringify(a.locationTypesParse('home, 火星').dropped), JSON.stringify(['火星']));
  /* 全角逗号：中文输入法下很常见，不认就整段丢掉 —— 那是静默少投 */
  check('[6c] 全角逗号也当分隔符',
    JSON.stringify(a.locationTypesParse('home，recent').ok), JSON.stringify(['home', 'recent']));
  check('[6c] 全角逗号切开后不该报丢弃',
    JSON.stringify(a.locationTypesParse('home，recent').dropped), '[]');
  /* 真表形状必须一分不差地保住 */
  check('[6c] 用户四份真表那一行（全是下划线形式）',
    JSON.stringify(a.locationTypesOf('frequently_in, home, recent')),
    JSON.stringify(['frequently_in', 'home', 'recent']));

  /* 真表里的两个类别都不在白名单里，plan 层必须原样保住 ——
     丢掉它们的是 content 层按 REGION_ID_KEYS 过滤，不是这里。
     钉住这个分工：以后谁把 plan 层的过滤提前，这条会红。 */
  check('[6c] 地区监管类别 plan 层原样保留（不在这里过滤）',
    JSON.stringify(a.regionalCategories('VOLUNTARY_VERIFICATION,BRAZIL_REGULATION')),
    JSON.stringify(['VOLUNTARY_VERIFICATION', 'BRAZIL_REGULATION']));
  check('[6c] 白名单里的类别也照样保留',
    JSON.stringify(a.regionalCategories('TAIWAN_FINSERV')), JSON.stringify(['TAIWAN_FINSERV']));
  check('[6c] 空值给空数组', JSON.stringify(a.regionalCategories('')), '[]');
  check('[6c] age/gender 的 On 解成 1',
    JSON.stringify(a.individualSettingOf('age: On, gender: On')),
    JSON.stringify({ age: 1, gender: 1 }));
  check('[6c] Off 解成 0',
    JSON.stringify(a.individualSettingOf('age: Off')), JSON.stringify({ age: 0 }));
  check('[6c] 只认 age / gender，别的键不发',
    JSON.stringify(a.individualSettingOf('age: On, interest: On')), JSON.stringify({ age: 1 }));
  check('[6c] 解析不出东西就是 null（不发这个字段）', a.individualSettingOf('乱七八糟'), null);
}

console.log('\n' + (fails.length ? '✗ 计划层小函数：' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）' : '✓ 计划层小函数全部通过（' + pass + ' 过 / 0 失败）'));
process.exit(fails.length ? 1 : 0);
