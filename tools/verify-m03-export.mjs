/* 03 模块的两个「把采集到的东西交出去」的出口
 *
 *   collectPage（03/content.js）—— 页面侧把这一页收到的广告整理成一份列表交给 popup
 *   csvCell / adsCsv / collectAds / exportAds（03/popup.js）—— popup 侧读这份列表、导出成 CSV/JSON
 *
 * 错了都不报错，只会产出错的文件：
 *   - csvCell 不转义逗号/引号 → 广告文案里带一个逗号，整行错列，
 *     而且用户拿到的是一份看起来正常、实际错位的表
 *   - adsCsv 没带 BOM → Excel 打开中文全乱码
 *   - adsCsv 的列顺序跟表头不一致 → 每列都错，但每列都「有值」
 *   - collectAds 不校验当前标签 → 在别的页面点导出，拿到的是上一页的残留数据，
 *     用户会以为这页就是这些广告
 *   - exportAds 没数据也导 → 下载一个只有表头的空文件
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC03C = fs.readFileSync(path.join(ROOT, '03', 'content.js'), 'utf8');
const SRC03P = fs.readFileSync(path.join(ROOT, '03', 'popup.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
  console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      ' + detail));
}
function check(name, got, want) {
  const same = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
    }
    return false;
  };
  if (same(got, want)) { pass++; console.log('  ✓ ' + name); return; }
  fails.push(name);
  console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got));
}

function sliceFn(src, sig) {
  const at = src.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = src.indexOf('{', at);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return src.slice(at, i) + '\n';
}
function sliceVar(src, name) {
  const at = src.indexOf('var ' + name + ' =');
  if (at < 0) throw new Error('找不到 var ' + name);
  /* 值可能是 `'a,b,c'.split(',')` 这种，找行尾分号即可 */
  const semi = src.indexOf(';\n', at);
  return src.slice(at, semi + 2) + '\n';
}

/* ================= [1] collectPage ================= */
console.log('\n[1] 页面侧交出这一页收到的广告');
{
  /* adStore 是 IIFE 里的 var，切不到；这里直接把一份等价结构传进沙箱。
     collectPage 只做一件事：把 Map 的值按 adArchiveId 排好交出去。 */
  const body = sliceFn(SRC03C, 'function collectPage(');
  const make = (entries) => new Function(
    'adStore',
    body + '\nreturn collectPage;'
  )(new Map(entries));

  const a = make([
    ['333', { adArchiveId: '333', pageName: 'C' }],
    ['111', { adArchiveId: '111', pageName: 'A' }],
    ['222', { adArchiveId: '222', pageName: 'B' }],
  ]);
  const list = a();
  check('[1] 全部交出去', list.length, 3);
  check('[1] 按 adArchiveId 排好', list.map((r) => r.adArchiveId), ['111', '222', '333']);
  check('[1] 带的是整条记录，不是只留 id', list[0].pageName, 'A');

  const empty = make([]);
  check('[1] 一条都没采到时给空数组（不是 null）', empty(), []);
}

/* ================= [2] csvCell ================= */
console.log('\n[2] 单个格子怎么转义');
{
  const body = sliceFn(SRC03P, 'function csvCell(');
  const csvCell = new Function(body + '\nreturn csvCell;')();

  check('[2] 普通文字原样', csvCell('大黑'), '大黑');
  check('[2] undefined 给空串', csvCell(undefined), '');
  check('[2] null 给空串', csvCell(null), '');
  check('[2] 数字变字符串', csvCell(42), '42');
  /* 广告文案里换行很常见，多个文案用换行并起来 */
  check('[2] 数组按换行并起来', csvCell(['第一行', '第二行']), '"第一行\n第二行"');
  /* 含逗号必须整格加引号，否则整行错列 */
  check('[2] 含逗号要加引号', csvCell('a,b'), '"a,b"');
  /* 引号本身要翻倍，这是 CSV 唯一的转义规则 */
  check('[2] 含引号要翻倍', csvCell('他说"好"'), '"他说""好"""');
  check('[2] 含换行要加引号', csvCell('a\nb'), '"a\nb"');
  check('[2] 含回车要加引号', csvCell('a\rb'), '"a\rb"');
}

/* ================= [3] adsCsv ================= */
console.log('\n[3] 整份 CSV');
{
  /* adsCsv 依赖 csvColumns 与 csvCell。csvColumns 直接在那个文件里，一起切。 */
  const body = sliceVar(SRC03P, 'csvColumns') + sliceFn(SRC03P, 'function csvCell(') + sliceFn(SRC03P, 'function adsCsv(');
  const adsCsv = new Function(body + '\nreturn { adsCsv, csvColumns };')();

  const cols = adsCsv.csvColumns;
  ok('[3] 有列定义', Array.isArray(cols) && cols.length > 10, '列数 ' + cols.length);

  const rec = {
    adArchiveId: '111', pageId: 'p1', pageName: '大黑', startDate: '2026-11-01', endDate: '2026-11-20',
    isActive: true, platforms: ['Facebook', 'Instagram'], countries: ['HK'],
    title: '标题', bodies: ['文案一', '文案二'], ctaText: '了解更多', linkUrl: 'https://x.test/a',
    media: [{ type: 'video', url: 'https://v/1.mp4' }, { type: 'image', url: 'https://v/2.jpg' }],
    impressionsText: '', euTotalReach: '', spendText: '', currency: '', reachEstimate: '', snapshotUrl: 'https://s/1',
  };
  const csv = adsCsv.adsCsv([rec]);
  const lines = csv.split('\r\n');

  /* Excel 认 BOM 才不乱码 */
  ok('[3] 开头带 BOM（Excel 才不乱码）', csv.charCodeAt(0) === 0xFEFF, '首字符码 ' + csv.charCodeAt(0));
  check('[3] 第一行是表头', lines[0].replace('\uFEFF', ''), cols.join(','));
  check('[3] 一条记录一行', lines.length, 2);
  /* 行尾用 CRLF：Excel 与 Windows 记事本都认 */
  ok('[3] 用 CRLF 换行', csv.indexOf('\r\n') > 0);

  /* mediaCount 是数字，mediaUrls 是把地址拼起来的字符串——不是直接把 media 塞进去 */
  const headerAt = lines[1];
  const cells = [];
  {
    /* 手工按 CSV 规则切开这一行（含引号的格子会跨逗号） */
    let cur = '';
    let q = false;
    for (let i = 0; i < headerAt.length; i++) {
      const c = headerAt[i];
      if (q) {
        if (c === '"') { if (headerAt[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { cells.push(cur); cur = ''; }
      else cur += c;
    }
    cells.push(cur);
  }
  check('[3] 单元格数与表头一致', cells.length, cols.length);

  const at = (k) => cells[cols.indexOf(k)];
  check('[3] mediaCount 数的是条数', at('mediaCount'), '2');
  check('[3] mediaUrls 拼的是地址', at('mediaUrls').split('\n'), ['https://v/1.mp4', 'https://v/2.jpg']);
  /* 商业广告这几列本来就空，不许补值（补了就是编数据） */
  check('[3] 普通商业广告的曝光列保持空', at('impressionsText'), '');
  check('[3] 花费列保持空', at('spendText'), '');
  check('[3] body 里那条含换行的文案不会把行冲乱', at('bodies').split('\n').length, 2);
}

console.log('\n[3b] 一条记录都没有时只给表头');
{
  const body = sliceVar(SRC03P, 'csvColumns') + sliceFn(SRC03P, 'function csvCell(') + sliceFn(SRC03P, 'function adsCsv(');
  const adsCsv = new Function(body + '\nreturn { adsCsv, csvColumns };')();
  const csv = adsCsv.adsCsv([]);
  check('[3b] 只有表头一行', csv.replace('\uFEFF', '').split('\r\n').length, 1);
}

/* ================= [4] collectAds ================= */
console.log('\n[4] 从页面侧读这一页的广告');
{
  /* collectAds 依赖：chrome.tabs.query、K.sendTab、$、adRecords、adStats/adHint 两个元素。 */
  const body = [
    sliceFn(SRC03P, 'async function collectAds('),
  ].join('\n');

  function boot(o) {
    const els = {
      adStats: { textContent: '' },
      adHint: { textContent: '' },
    };
    const state = { adRecords: [] };
    const sent = [];
    const fn = new Function(
      'chrome', 'K', '$', 'adRecords', 'adStats', 'adHint',
      'var adRecords = __rec;\n' + body +
      '\nreturn { collectAds, getRec: () => adRecords };'
    );
    /* adRecords 要能读写，用一层闭包传：把 state 当容器，函数里那个 var 与它同步 */
    const api = (function () {
      const f = new Function(
        'chrome', 'K', '$', 'state',
        'var adRecords = state.adRecords;\n' +
        body +
        '\nreturn { collectAds, sync: () => { state.adRecords = adRecords; } };'
      );
      return f(o.chrome, o.K, (id) => els[id], state);
    })();
    return { api, els, state, sent };
  }

  /* 正常：当前标签是广告资料库，页面回了 2 条 */
  {
    const records = [
      { adArchiveId: '1', media: [{ type: 'video', url: 'v' }] },
      { adArchiveId: '2', media: [{ type: 'image', url: 'i' }] },
      { adArchiveId: '3', media: [{ type: 'video', url: 'v' }, { type: 'image', url: 'i' }] },
    ];
    const env = boot({
      chrome: { tabs: { query: async () => [{ id: 7, url: 'https://www.facebook.com/ads/library/?x=1' }] } },
      K: { sendTab: async () => ({ ok: true, records }) },
    });
    const got = await env.api.collectAds();
    check('[4] 交出采到的记录', got.length, 3);
    env.api.sync();
    check('[4] adRecords 也存下来了（导出时用同一份）', env.state.adRecords.length, 3);
    /* 第三条是轮播：同一个媒体位既是视频又有图片，两边都得数进去——
       页面提示里那句「轮播可同时计入视频和图片」说的就是这个。 */
    check('[4] 统计文案数视频与图片（轮播两边都算）', env.els.adStats.textContent, '已采集 3 条（视频 2 / 图片 2）');
    ok('[4] 提示说明轮播会算进两类', /轮播可同时计入/.test(env.els.adHint.textContent), env.els.adHint.textContent);
  }

  /* 不在广告资料库页面：不许把上一次的残留当这一页的数据 */
  {
    const env = boot({
      chrome: { tabs: { query: async () => [{ id: 7, url: 'https://business.facebook.com/adsmanager' }] } },
      K: { sendTab: async () => ({ ok: true, records: [{ adArchiveId: '9', media: [] }] }) },
    });
    const got = await env.api.collectAds();
    check('[4] 别的页面给空数组', got, []);
    env.api.sync();
    check('[4] 不清空就是谎报，清了才对', env.state.adRecords, []);
    check('[4] 提示告诉用户切页面', env.els.adHint.textContent, '切换到广告资料库页面后采集');
    check('[4] 统计归零', env.els.adStats.textContent, '已采集 0 条（视频 0 / 图片 0）');
  }

  /* 页面侧没应答（没刷新、没滚动加载） */
  {
    const env = boot({
      chrome: { tabs: { query: async () => [{ id: 7, url: 'https://www.facebook.com/ads/library/' }] } },
      K: { sendTab: async () => ({ ok: false }) },
    });
    const got = await env.api.collectAds();
    check('[4] 页面侧没应答时给空数组', got, []);
    check('[4] 提示让用户刷新并滚动', env.els.adHint.textContent, '刷新广告资料库页面，再滚动加载');
  }

  /* 没有可用标签 */
  {
    const env = boot({
      chrome: { tabs: { query: async () => [] } },
      K: { sendTab: async () => ({ ok: true, records: [] }) },
    });
    const got = await env.api.collectAds();
    check('[4] 没标签时给空数组', got, []);
    check('[4] 也一样提示切页面', env.els.adHint.textContent, '切换到广告资料库页面后采集');
  }
}

/* ================= [5] exportAds ================= */
console.log('\n[5] 导出');
{
  const body = sliceVar(SRC03P, 'csvColumns') + sliceFn(SRC03P, 'function csvCell(') +
    sliceFn(SRC03P, 'function adsCsv(') + sliceFn(SRC03P, 'async function exportAds(');

  function boot(o) {
    const els = { adHint: { textContent: '' } };
    const downloads = [];
    const revoked = [];
    const f = new Function(
      'chrome', 'K', '$', 'Blob', 'URL', 'JSON', 'setTimeout',
      'var adRecords = [];\n' +
      'async function collectAds() { return __rec(); }\n'.replace('__rec', 'o.__rec') +
      body +
      '\nreturn { exportAds };'
    );
    /* 上面那行 replace 在运行时拿不到 o，改成用形参传 */
    const fn = new Function(
      'chrome', 'K', '$', 'Blob', 'URL', 'JSON', 'setTimeout', 'recs',
      'var adRecords = [];\n' +
      'async function collectAds() { return recs; }\n' +
      body +
      '\nreturn { exportAds };'
    );
    const api = fn(
      { downloads: { download: async (opts) => { downloads.push(opts); return 1; } } },
      { sendTab: async () => ({ ok: true, records: [] }) },
      (id) => els[id],
      class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; } },
      {
        createObjectURL: () => 'blob:fake',
        revokeObjectURL: (u) => revoked.push(u),
      },
      JSON,
      (fnc, ms) => { /* 不真等 */ },
      o.records
    );
    return { api, els, downloads, revoked };
  }

  /* 有数据：CSV */
  {
    const rec = { adArchiveId: '1', pageName: '大黑', media: [{ type: 'video', url: 'v' }] };
    const env = boot({ records: [rec] });
    await env.api.exportAds('csv');
    check('[5] 发起了一次下载', env.downloads.length, 1);
    ok('[5] 文件名带日期与扩展名', /^fb-ads-\d{4}-\d{2}-\d{2}\.csv$/.test(env.downloads[0].filename), env.downloads[0].filename);
    check('[5] 交给用户确认另存', env.downloads[0].saveAs, true);
    ok('[5] 内容走的是 blob 地址', String(env.downloads[0].url).indexOf('blob:') === 0, env.downloads[0].url);
    ok('[5] 说明这几列只有特定广告才有（不补值）',
      /政治与议题类广告|euTotalReach/.test(env.els.adHint.textContent), env.els.adHint.textContent);
  }

  /* 有数据：JSON */
  {
    const rec = { adArchiveId: '1', pageName: '大黑', media: [] };
    const env = boot({ records: [rec] });
    await env.api.exportAds('json');
    check('[5] JSON 也要下载', env.downloads.length, 1);
    ok('[5] JSON 扩展名', /\.json$/.test(env.downloads[0].filename), env.downloads[0].filename);
  }

  /* 没数据：一个文件都不该下 */
  {
    const env = boot({ records: [] });
    await env.api.exportAds('csv');
    check('[5] 没数据时不产生空文件', env.downloads.length, 0);
  }

  /* 下载被打断 */
  {
    const fn = new Function(
      'chrome', 'K', '$', 'Blob', 'URL', 'JSON', 'setTimeout', 'recs',
      'var adRecords = [];\nasync function collectAds() { return recs; }\n' +
      body + '\nreturn { exportAds };'
    );
    const els = { adHint: { textContent: '' } };
    const api = fn(
      { downloads: { download: async () => { throw new Error('用户取消了'); } } },
      { sendTab: async () => ({ ok: true, records: [] }) },
      (id) => els[id],
      class { constructor(p, o) { this.parts = p; } },
      { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
      JSON,
      () => {},
      [{ adArchiveId: '1', media: [] }]
    );
    await api.exportAds('csv');
    check('[5] 下载失败要如实说', els.adHint.textContent, '导出未完成：用户取消了');
  }
}

/* ================= [6] 源码守护 ================= */
console.log('\n[6] 源码守护');
{
  ok('[6] collectPage 按 adArchiveId 排（同一页两次请求顺序一致）',
    /sort\(\(a, b\) => a\.adArchiveId < b\.adArchiveId \? -1 : a\.adArchiveId > b\.adArchiveId \? 1 : 0\)/.test(SRC03C));
  ok('[6] csvCell 的引号翻倍规则', /replace\(\/"\/g, '""'\)/.test(SRC03P));
  ok('[6] csvCell 只对含分隔符的格子加引号', /\/\[,"\\r\\n\]\/\.test\(s\)/.test(SRC03P));
  ok('[6] adsCsv 带 BOM', /'\\uFEFF'/.test(SRC03P));
  ok('[6] adsCsv 用 CRLF', /join\('\\r\\n'\)/.test(SRC03P));
  /* 导出前必须真的去读一遍，不能拿上次的 adRecords */
  ok('[6] exportAds 先 collectAds',
    /async function exportAds\(format\) \{\s*\n\s*var records = await collectAds\(\);/.test(SRC03P));
  ok('[6] 没数据直接返回（不导空文件）', /if \(!records\.length\) return;/.test(SRC03P));
  /* blob 地址是内存，不撤销就一直挂着 */
  ok('[6] 用完撤销 blob 地址', /URL\.revokeObjectURL\(url\)/.test(SRC03P));
  /* 源码文本里写的是正则字面量 `\/ads\/library`，直接按字符串找，别用正则套正则 */
  ok('[6] collectAds 先校验当前标签', SRC03P.indexOf('ads\\/library') >= 0);
}

console.log('');
if (fails.length) {
  console.log('✗ ' + fails.length + ' 项失败（共 ' + (pass + fails.length) + ' 项）');
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✓ 采集与导出全部通过（' + pass + ' 项）');
