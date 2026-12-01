/* 02 报表助手 · 模板应用链的纯逻辑

   跑法：node tools/verify-m02-preset.mjs

   浏览器里侧边栏一按「应用到多个户」，走的就是这条链：
     抠自定义指标 ID → 在目标户里建/复用 → 等同步 → 把预设里的 ID 换成目标户的 → 上传
   三步里任何一步错了都不会报错，只会「应用成功，但报表里那几列是空的/错的」。
   这里把纯逻辑抽出来，用 mock 的 api 跑一遍。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '02', 'content.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n  }\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 4);
}
function sliceLine(src, re) {
  const m = src.match(re);
  if (!m) throw new Error('找不到 ' + re);
  return m[0];
}

/* 这些函数依赖 api / sleep / fetchAccountData / fetchCustomMetrics，全部走参数注入 */
const BODY = [
  sliceLine(SRC, /const CUSTOM_PREFIX = '[^']*';/),
  sliceLine(SRC, /const norm = [^\n]*;/),
  sliceFn(SRC, 'function extractCustomIds(preset)'),
  sliceFn(SRC, 'async function waitForMetrics(accountId, ids)'),
  sliceFn(SRC, 'function replaceCustomIds(value, mapping)'),
  sliceFn(SRC, 'function pickSameName(presets, name)'),
  sliceFn(SRC, 'async function findSameNamePreset(accountId, name)'),
  'return { CUSTOM_PREFIX, norm, extractCustomIds, waitForMetrics, replaceCustomIds, pickSameName, findSameNamePreset };',
].join('\n');

function make(mock) {
  return new Function('api', 'sleep', 'fetchAccountData', 'fetchCustomMetrics', BODY)(
    mock.api || (async () => ({ data: [] })),
    mock.sleep || (() => Promise.resolve()),
    mock.fetchAccountData || (async () => ({ presets: [] })),
    mock.fetchCustomMetrics || (async () => []),
  );
}

const P = 'custom_derived_metrics:';

console.log('[1] extractCustomIds —— 从模板里抠要准备的指标');
{
  const m = make({});
  const got = m.extractCustomIds({
    columns: [
      { column_id: P + '111' },
      { column_id: 'spend' },
      { column_id: P + '222' },
      { column_id: null },
      null,
      { column_id: P + '333' },
    ],
  });
  check('只要 custom_derived_metrics: 开头的，按顺序拿 ID',
    JSON.stringify(got) === '["111","222","333"]', JSON.stringify(got));
  check('没有 columns 的空模板给空数组', m.extractCustomIds({}).length === 0, '');
  check('columns 是 null 也不炸', m.extractCustomIds({ columns: null }).length === 0, '');
}

console.log('[2] replaceCustomIds —— 换成目标户的 ID');
{
  const m = make({});
  const map = { '111': 'NEW1', '222': 'NEW2' };

  check('单个字符串',
    m.replaceCustomIds(P + '111', map) === P + 'NEW1', m.replaceCustomIds(P + '111', map));

  const got = m.replaceCustomIds({ a: P + '111', b: 'spend' }, map);
  check('对象里递归换，非自定义列不动', got.a === P + 'NEW1' && got.b === 'spend', JSON.stringify(got));

  const arr = m.replaceCustomIds([P + '222', 'ctr'], map);
  check('数组里也换', arr[0] === P + 'NEW2' && arr[1] === 'ctr', JSON.stringify(arr));

  /* 关键：映射里没有的 ID 原样留着 —— 这是个会静默出错的取舍，先把现状钉住 */
  const unknown = m.replaceCustomIds(P + '999', map);
  check('映射不到的 ID 原样留着（现状：不报错）', unknown === P + '999', unknown);

  check('数字/布尔/undefined 原样返回',
    m.replaceCustomIds(5, map) === 5 && m.replaceCustomIds(true, map) === true && m.replaceCustomIds(undefined, map) === undefined, '');

  check('不改动传进来的对象（模板要能复用）',
    (() => { const src = { a: P + '111' }; m.replaceCustomIds(src, map); return src.a === P + '111'; })(), '');
}

console.log('[3] waitForMetrics —— 等指标同步');
{
  let calls = 0;
  const m = make({
    fetchCustomMetrics: async () => {
      calls++;
      /* 第三次才齐 */
      return calls >= 3 ? [{ id: 'NEW1' }, { id: 'NEW2' }] : [{ id: 'NEW1' }];
    },
    sleep: () => Promise.resolve(),
  });
  const ok = await m.waitForMetrics('1', ['NEW1', 'NEW2']);
  check('前两次没齐继续等，齐了返回 true', ok === true && calls === 3, `ok=${ok} calls=${calls}`);

  let n = 0;
  const m2 = make({
    fetchCustomMetrics: async () => { n++; return [{ id: 'NEW1' }]; },
    sleep: () => Promise.resolve(),
  });
  const bad = await m2.waitForMetrics('1', ['NEW1', 'NEW2']);
  check('等满 10 次还不齐返回 false（不无限等）', bad === false && n === 10, `bad=${bad} n=${n}`);

  const m3 = make({});
  check('没有要等的指标直接 true，一次都不查', (await m3.waitForMetrics('1', [])) === true, '');
}

console.log('[4] findSameNamePreset —— 同名复用');
{
  const mk = (presets) => make({ fetchAccountData: async () => ({ presets }) });

  const m = mk([
    { id: 'p1', name: '日报', time_updated: 100 },
    { id: 'p2', name: '日报', time_updated: 300 },
    { id: 'p3', name: '周报', time_updated: 500 },
  ]);
  const hit = await m.findSameNamePreset('1', '日报');
  check('同名多个 → 取最近更新的那个', hit && hit.preset.id === 'p2', JSON.stringify(hit));
  check('顺带报出同名有几个（让人知道户里已经有重复）', hit && hit.count === 2, String(hit && hit.count));

  const m2 = mk([{ id: 'p1', name: '日 报', time_updated: 1 }]);
  check('名字忽略空格和大小写（"日 报" 也算 "日报"）',
    (await m2.findSameNamePreset('1', '日报')) !== null, '');

  const m3 = mk([{ id: 'p1', name: '别的', time_updated: 1 }]);
  check('没有同名给 null', (await m3.findSameNamePreset('1', '日报')) === null, '');

  const m4 = make({ fetchAccountData: async () => { throw new Error('读不到'); } });
  check('读预设失败给 null，不把整户拖失败',
    (await m4.findSameNamePreset('1', '日报')) === null, '');

  const m5 = mk([{ id: 'p1', name: '日报' }]);
  check('名字为空直接 null，不去比空字符串', (await m5.findSameNamePreset('1', '')) === null, '');
}

console.log('[5] 源码守护');
{
  check('映射不到时保留原值，不是换成空', /return newId \? CUSTOM_PREFIX \+ newId : value;/.test(SRC), '');
  check('等同步最多 10 轮，不会死循环', /for \(let i = 1; i <= 10; i\+\+\)/.test(SRC), '');
  check('同名预设按时间倒序取第一个', /hits\.sort\(\(a, b\) => Number\(b\.time_updated/.test(SRC), '');
  check('建了指标但同步超时要抛错，不能拿还没生效的 ID 去上传',
    /自定义指标同步超时/.test(SRC), '');
  check('skipIfExists 默认开，可以显式关掉',
    /const skipIfExists = !opts \|\| opts\.skipIfExists !== false;/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 模板应用链全部通过（${assertions} 项）`);
