/* 01/workbench.js 里那批「只算数据、不碰 DOM」的函数

   跑法：node tools/verify-m01-parse.mjs

   它们的共同点：错了不报错，只是安静地做错事。
     parseFolderId      把账户编号当成素材文件夹编号 → 去拉一个不存在的文件夹
     normalize*         老存档/手改存档/别人给的库 → 崩或者把预设洗没
     mdToHtml           Markdown 里的 <script> 被当 HTML 放出去
     batchEntryNames    两个系列清洗后撞名 → ZIP 里互相覆盖
     hostOfLink         www. 没去掉 → 同一域名在列表里出现两遍
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '01', 'workbench.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

/* 按「从这个签名起、找到列 0 或列 2 的收尾括号」切函数 */
function sliceFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('找不到函数 ' + name);
  const body = src.slice(start);
  const lines = body.split('\n');
  let depth = 0;
  const out = [];
  for (const ln of lines) {
    out.push(ln);
    for (const ch of ln) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth === 0 && out.length > 1) break;
  }
  return out.join('\n');
}

const NEED = ['stripBom', 'parseFolderId', 'unwrapOps', 'hostOfLink', 'mdToHtml', 'batchEntryNames', 'normalizeMediaSnapshot', 'normalizeMediaLibrary'];
const BODY = NEED.map((n) => sliceFn(SRC, n)).join('\n\n');

/* E 是引擎：safeFileName / parseMediaPool */
const E = {
  safeFileName: (s, max) => String(s == null ? '' : s).replace(/[\\/:*?"<>|]/g, '_').slice(0, max || 40),
  /* 跟真实现同口径：纯数字是视频、32 位 hex 是图片、视频文件/图片文件另算 */
  parseMediaPool(text) {
    const pool = { images: [], videos: [], files: { images: [], videos: [] }, unknown: [] };
    const seen = Object.create(null);
    String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((line) => {
      const s = line.trim();
      if (!s) return;
      let p = s.replace(/^v:/i, '');
      let kind = null;
      if (/^\d{6,20}$/.test(p)) kind = 'video';
      else if (/^[0-9a-f]{32}$/i.test(p)) kind = 'image';
      else { pool.unknown.push(p); return; }
      const key = kind + '\u0000' + p.toLowerCase();
      if (seen[key]) return;
      seen[key] = 1;
      pool[kind === 'image' ? 'images' : 'videos'].push(p);
    });
    return pool;
  },
};

const IMG = 'a'.repeat(32);
const IMG2 = 'b'.repeat(32);

const sb = new Function('E', BODY + '\nreturn { ' + NEED.join(', ') + ' };')(E);

console.log('[1] stripBom');
{
  check('开头的 BOM 去掉', sb.stripBom('\uFEFFa,b') === 'a,b', JSON.stringify(sb.stripBom('\uFEFFa,b')));
  check('只剥开头那一个', sb.stripBom('\uFEFF\uFEFFa') === '\uFEFFa', JSON.stringify(sb.stripBom('\uFEFF\uFEFFa')));
  check('中间的 BOM 不动', sb.stripBom('a\uFEFFb') === 'a\uFEFFb', '');
  check('null 给空串', sb.stripBom(null) === '', JSON.stringify(sb.stripBom(null)));
  check('数字转成串', sb.stripBom(12345) === '12345', JSON.stringify(sb.stripBom(12345)));
}

console.log('[2] parseFolderId');
{
  check('纯数字直接认', sb.parseFolderId('123456789') === '123456789', sb.parseFolderId('123456789'));
  check('两端空白不算', sb.parseFolderId('  123456789  ') === '123456789', '');
  check('太短的号码不认', sb.parseFolderId('12345') === '', sb.parseFolderId('12345'));
  check('空输入给空串', sb.parseFolderId('') === '' && sb.parseFolderId(null) === '', '');

  const url = 'https://business.facebook.com/latest/creative_folders/987654321?object_id=111222333&act=4444';
  check('URL 里优先认 object_id', sb.parseFolderId(url) === '111222333', sb.parseFolderId(url));

  const url2 = 'https://business.facebook.com/x?creative_folder_id=555666777&folder_id=888999000';
  check('creative_folder_id 排 folder_id 前面', sb.parseFolderId(url2) === '555666777', sb.parseFolderId(url2));

  const url3 = 'https://business.facebook.com/latest/creative_folders/987654321';
  check('路径里的编号也认', sb.parseFolderId(url3) === '987654321', sb.parseFolderId(url3));

  /* 这条是最要紧的：ad_account 是广告账户编号，不能当文件夹编号 */
  const url4 = 'https://business.facebook.com/x?ad_account=123456789012&object_id=777888999';
  check('ad_account 必须被忽略', sb.parseFolderId(url4) === '777888999', sb.parseFolderId(url4));

  const url5 = 'https://business.facebook.com/x?ad_account=123456789012';
  check('只有 ad_account 时给空串（不能拿账户号去拉文件夹）', sb.parseFolderId(url5) === '', sb.parseFolderId(url5));

  check('裸的 12 位数字兜底认', sb.parseFolderId('see 123456789012 here') === '123456789012', sb.parseFolderId('see 123456789012 here'));
  check('太短的裸数字不兜底（避免误吃别的编号）', sb.parseFolderId('see 1234567890 here') === '1234567890', sb.parseFolderId('see 1234567890 here'));
  check('abc 给空串', sb.parseFolderId('abc') === '', sb.parseFolderId('abc'));
}

console.log('[3] unwrapOps');
{
  check('{ok:true,result} 拆一层', sb.unwrapOps({ ok: true, result: { a: 1 } }).a === 1, '');
  check('{ok:true} 没 result 时原样给', sb.unwrapOps({ ok: true }).ok === true, '');
  check('裸对象原样给', sb.unwrapOps({ data: [] }).data.length === 0, '');
  check('null 原样给', sb.unwrapOps(null) === null, '');

  let err = null;
  try { sb.unwrapOps({ ok: false, error: '没有权限', code: 'NO_PERM' }); } catch (e) { err = e; }
  check('{ok:false} 抛错', !!err, '');
  check('错误里带原因', err && err.message === '没有权限', err && err.message);
  check('错误里带 code', err && err.code === 'NO_PERM', err && err.code);

  let err2 = null;
  try { sb.unwrapOps({ ok: false }); } catch (e) { err2 = e; }
  check('没写原因时给一句兜底的', err2 && err2.message === '页面侧报错', err2 && err2.message);
  check('没写 code 时是空串', err2 && err2.code === '', err2 && err2.code);
}

console.log('[4] hostOfLink');
{
  check('https 域名', sb.hostOfLink('https://www.facebook.com/a') === 'facebook.com', sb.hostOfLink('https://www.facebook.com/a'));
  check('去掉 www. 并转小写', sb.hostOfLink('https://WWW.Example.COM/x') === 'example.com', sb.hostOfLink('https://WWW.Example.COM/x'));
  check('没有协议时补 https://', sb.hostOfLink('example.com/a') === 'example.com', sb.hostOfLink('example.com/a'));
  check('子域保留', sb.hostOfLink('https://m.example.com') === 'm.example.com', sb.hostOfLink('https://m.example.com'));
  check('空值给空串', sb.hostOfLink('') === '' && sb.hostOfLink(null) === '', '');
  check('垃圾串给空串，不抛', sb.hostOfLink('::::') === '', JSON.stringify(sb.hostOfLink('::::')));
}

console.log('[5] mdToHtml 的转义（这里是防注入的关键）');
{
  const h1 = sb.mdToHtml('<script>alert(1)</script>');
  check('裸 HTML 被转义', h1.indexOf('<script') < 0 && h1.indexOf('&lt;script&gt;') >= 0, h1);

  const h2 = sb.mdToHtml('| 列 | 值 |\n|---|---|\n| <img src=x onerror=alert(1)> | 2 |');
  check('表格里的 HTML 也转义', h2.indexOf('<img') < 0 && h2.indexOf('&lt;img') >= 0, h2);

  const h3 = sb.mdToHtml('- <b>粗</b>');
  check('列表里的 HTML 也转义', h3.indexOf('<b>') < 0 && h3.indexOf('&lt;b&gt;') >= 0, h3);

  const h4 = sb.mdToHtml('# 标题 <i>斜</i>');
  check('h1 里也转义', h4.indexOf('<i>') < 0 && h4.indexOf('&lt;i&gt;') >= 0, h4);

  const amp = sb.mdToHtml('a & b');
  check('& 先转成 &amp;（不能重复转）', amp.indexOf('&amp;') >= 0 && amp.indexOf('&amp;amp;') < 0, amp);
}

console.log('[6] mdToHtml 的结构');
{
  const t = sb.mdToHtml('| a | b |\n|---|---|\n| 1 | 2 |');
  check('表格开闭标签', /<table>/.test(t) && /<\/table>/.test(t), t);
  check('分隔行不产出行', (t.match(/<tr>/g) || []).length === 2, JSON.stringify(t));
  check('每个格子是 td', (t.match(/<td>/g) || []).length === 4, JSON.stringify(t));

  const l = sb.mdToHtml('- 一\n- 二\n普通段落');
  check('列表开闭', /<ul>/.test(l) && /<\/ul>/.test(l), l);
  check('两条 li', (l.match(/<li>/g) || []).length === 2, JSON.stringify(l));
  check('列表之后的段落不在 ul 里', /<\/ul>\s*<p>普通段落<\/p>/.test(l), l);

  check('行内 code', sb.mdToHtml('- 用 `npm i` 装').indexOf('<code>npm i</code>') >= 0, sb.mdToHtml('- 用 `npm i` 装'));
  check('普通行是 p', sb.mdToHtml('一句话')=== '<p>一句话</p>', sb.mdToHtml('一句话'));
  check('空行不产标签', sb.mdToHtml('\n\n').indexOf('<p>') < 0, sb.mdToHtml('\n\n'));
  check('空输入不炸', sb.mdToHtml('') === '', sb.mdToHtml(''));
}

console.log('[7] batchEntryNames');
{
  const plan = (fmt, names) => ({ format: fmt, batch: { batches: names.map((n) => ({ name: n })) } });

  check('csv 给 .csv', sb.batchEntryNames(plan('csv', ['A']))[0] === 'A_clean.csv', sb.batchEntryNames(plan('csv', ['A']))[0]);
  check('tsv 给 .tsv', sb.batchEntryNames(plan('tsv', ['A']))[0] === 'A_clean.tsv', sb.batchEntryNames(plan('tsv', ['A']))[0]);
  check('xlsx 给 .xlsx', sb.batchEntryNames(plan('xlsx', ['A']))[0] === 'A_clean.xlsx', sb.batchEntryNames(plan('xlsx', ['A']))[0]);
  check('不认识的格式按 xlsx', sb.batchEntryNames(plan('', ['A']))[0] === 'A_clean.xlsx', '');

  /* 两个不同系列名清洗后撞成同一个文件名的情形 */
  const dup = sb.batchEntryNames(plan('csv', ['A/B', 'A:B']));
  check('撞名时第二个加 _2', dup[0] !== dup[1], JSON.stringify(dup));
  check('第二个确实是 _2 结尾', /_clean_2\.csv$/.test(dup[1]), dup[1]);
  check('第三个再撞就 _3', /_clean_3\.csv$/.test(sb.batchEntryNames(plan('csv', ['a/b', 'a:b', 'a|b']))[2]), '');

  check('名字截到 36 字', sb.batchEntryNames(plan('csv', ['长'.repeat(80)]))[0].length <= 36 + 10, String(sb.batchEntryNames(plan('csv', ['长'.repeat(80)]))[0].length));
}

console.log('[8] normalizeMediaSnapshot');
{
  const a = sb.normalizeMediaSnapshot({ images: [IMG, IMG2], videos: ['345678', 999, null], source: { folderId: '123456789', bizId: 'bad' } });
  check('图片留下', a.images.length === 2, JSON.stringify(a.images));
  check('纯数字算视频不算图片', a.images.indexOf('345678') < 0, '');
  check('非字符串的视频被丢掉', a.videos.length === 1 && a.videos[0] === '345678', JSON.stringify(a.videos));
  check('folderId 合法就留', a.source.folderId === '123456789', a.source.folderId);
  check('bizId 不合法给空串', a.source.bizId === '', JSON.stringify(a.source.bizId));

  const b = sb.normalizeMediaSnapshot(null);
  check('null 给空结构不炸', b.images.length === 0 && b.videos.length === 0 && b.source.folderId === '', JSON.stringify(b));

  const c = sb.normalizeMediaSnapshot({ images: IMG });
  check('images 不是数组时按空处理', c.images.length === 0, JSON.stringify(c.images));
}

console.log('[9] normalizeMediaLibrary');
{
  const lib = sb.normalizeMediaLibrary({
    presets: [
      { id: 'p1', name: '  预设一  ', updatedAt: '123', images: [IMG] },
      { id: 'p1', name: '重复 id', images: [] },
      { id: 'p2', name: '   ', images: [] },
      { id: 'p3', images: [] },
      { id: 'p4', name: '长'.repeat(200), images: [] },
      null,
    ],
    activeId: 'p1',
  });
  check('只留合法且 id 不重复的', lib.presets.length === 2, JSON.stringify(lib.presets.map((p) => p.id)));
  check('名字两端空白被去掉', lib.presets[0].name === '预设一', JSON.stringify(lib.presets[0].name));
  check('updatedAt 转成数字', lib.presets[0].updatedAt === 123, String(lib.presets[0].updatedAt));
  check('名字截到 100', lib.presets[1].name.length === 100, String(lib.presets[1].name.length));
  check('activeId 存在就留', lib.activeId === 'p1', lib.activeId);

  const lib2 = sb.normalizeMediaLibrary({ presets: [{ id: 'x', name: 'x' }], activeId: 'gone' });
  check('activeId 指不到就清空（不能留一个不存在的选中）', lib2.activeId === '', JSON.stringify(lib2.activeId));

  const lib3 = sb.normalizeMediaLibrary(undefined);
  check('undefined 给空库', lib3.presets.length === 0 && lib3.activeId === '', '');
}

console.log('[10] 源码守护');
{
  check('parseFolderId 有「ad_account 绝不能当文件夹编号」的注释', /ad_account 是账户编号，绝不能当文件夹编号用/.test(SRC), '');
  check('parseFolderId 先擦掉 ad_account 再匹配', /replace\(\/\[\?&\]ad_account=\\d\+\/g, ''\)/.test(SRC), '');
  check('mdToHtml 的转义函数有 & < > 三个', /replace\(\/&\/g, '&amp;'\)/.test(SRC) && /replace\(\/<\/g, '&lt;'\)/.test(SRC) && /replace\(\/>\/g, '&gt;'\)/.test(SRC), '');
  check('batchEntryNames 有撞名循环', /for \(var n = 2; used\[name\]; n\+\+\)/.test(SRC), '');
  check('normalizeMediaLibrary 用 Object.create(null) 做去重表（避开 __proto__）', /var seen = Object\.create\(null\)/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 01 的解析与归一化全部通过（${assertions} 项）`);
