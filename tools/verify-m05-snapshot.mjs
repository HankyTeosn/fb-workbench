/* 05 标签管家 · 工作集存档与恢复

   跑法：node tools/verify-m05-snapshot.mjs

   存档这条链最怕的是「看起来成功了」：
     - 存的时候把插件自己的页面也存进去，恢复时开一堆 chrome-extension:// 标签
     - 存的时候窗口里全是内部页，还硬存一个空工作集，之后恢复出一个空白窗口
     - 恢复时某个 tab 没有 url，chrome.windows.create 直接抛，用户只看到「恢复失败」
     - 存档只留 20 个，第 21 个悄悄把最老的挤掉，没人知道
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, 'bg', '05.js'), 'utf8');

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
  const end = src.indexOf('\n}\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 3);
}

const BODY = [
  'let snapshots = [];',
  sliceFn(SRC, 'function isInternal(url)'),
  sliceFn(SRC, 'async function saveSnapshot(name)'),
  sliceFn(SRC, 'async function restoreSnapshot(id)'),
  'return { isInternal, saveSnapshot, restoreSnapshot, setSnapshots: (v) => { snapshots = v; }, getSnapshots: () => snapshots };',
].join('\n');

function make(mock = {}) {
  const sandbox = new Function('chrome', 'persistLocal', BODY)(
    {
      windows: {
        getCurrent: mock.getCurrent || (async () => ({ id: 1, tabs: [] })),
        create: mock.create || (async () => ({ id: 2 })),
      },
    },
    mock.persistLocal || (() => {}),
  );
  return sandbox;
}

const tab = (url, extra = {}) => ({ id: Math.random(), url, title: extra.title || url, pinned: !!extra.pinned, ...extra });

console.log('[1] 存工作集');
{
  let persisted = 0;
  const sb = make({
    getCurrent: async () => ({
      id: 1,
      tabs: [
        tab('https://adsmanager.facebook.com/a'),
        tab('chrome://extensions/'),          /* 内部页，不能存 */
        tab('https://business.facebook.com/b', { pinned: true }),
        tab('chrome-extension://abc/05/popup.html'), /* 自己，也不能存 */
      ],
    }),
    persistLocal: () => { persisted++; },
  });

  const item = await sb.saveSnapshot('投放');
  check('内部页被剔掉，只存真页面', item.tabs.length === 2, JSON.stringify(item.tabs.map((t) => t.url)));
  check('名字用传进来的', item.name === '投放', item.name);
  check('pinned 跟着存', item.tabs[1].pinned === true, JSON.stringify(item.tabs[1]));
  check('落了本地存储（不然关掉就没了）', persisted === 1, String(persisted));
  check('塞进列表最前面（新的在前）', sb.getSnapshots()[0].id === item.id, '');

  const auto = await sb.saveSnapshot('');
  check('没给名字就自动编号', /^工作集 /.test(auto.name), auto.name);
}

console.log('[2] 全是内部页就别硬存');
{
  const sb = make({
    getCurrent: async () => ({ id: 1, tabs: [tab('chrome://newtab/'), tab('chrome://extensions/')] }),
  });
  let err = null;
  try { await sb.saveSnapshot('x'); } catch (e) { err = e; }
  check('整窗都是内部页 → 报错，不存空工作集', !!err && /没有可保存的标签页/.test(err.message), err && err.message);
  check('失败时列表没多出空条目', sb.getSnapshots().length === 0, String(sb.getSnapshots().length));
}

console.log('[3] 只留最近 20 个');
{
  const sb = make({ getCurrent: async () => ({ id: 1, tabs: [tab('https://a.com/')] }) });
  for (let i = 0; i < 25; i++) await sb.saveSnapshot('w' + i);
  const list = sb.getSnapshots();
  check('多的挤掉最老的，只留 20 个', list.length === 20, String(list.length));
  check('留的是最近的（最新的在最前）', list[0].name === 'w24', list[0].name);
}

console.log('[4] 恢复工作集');
{
  const calls = [];
  const sb = make({ create: async (o) => { calls.push(o); return { id: 9 }; } });
  sb.setSnapshots([{ id: 'ws_1', name: 'x', tabs: [{ url: 'https://a.com/' }, { url: 'https://b.com/' }] }]);

  const n = await sb.restoreSnapshot('ws_1');
  check('按顺序把网址交给新窗口', calls.length === 1 && calls[0].url.join('|') === 'https://a.com/|https://b.com/', JSON.stringify(calls[0] && calls[0].url));
  check('返回打开的标签数', n === 2, String(n));
  check('新窗口要聚焦（不然用户以为没反应）', calls[0].focused === true, '');

  let err = null;
  try { await sb.restoreSnapshot('ws_nope'); } catch (e) { err = e; }
  check('工作集不存在给明确错误', !!err && /工作集不存在/.test(err.message), err && err.message);
}

console.log('[5] 坏存档不能开出一堆空白窗口');
{
  const calls = [];
  const sb = make({ create: async (o) => { calls.push(o); return { id: 9 }; } });
  sb.setSnapshots([{ id: 'ws_bad', name: 'bad', tabs: [{ url: 'https://a.com/' }, { title: '没有 url' }, null, { url: '' }] }]);

  const n = await sb.restoreSnapshot('ws_bad');
  check('没有 url 的条目跳过，只开真的那几个', n === 1 && calls[0].url.length === 1, JSON.stringify(calls[0] && calls[0].url));

  const sb2 = make({ create: async () => { throw new Error('不该调用'); } });
  sb2.setSnapshots([{ id: 'ws_empty', name: 'empty', tabs: [{ title: '全都没有 url' }] }]);
  let err = null;
  try { await sb2.restoreSnapshot('ws_empty'); } catch (e) { err = e; }
  check('一个能开的都没有 → 报错，不调 chrome.windows.create', !!err && /没有可打开的页面/.test(err.message), err && err.message);
}

console.log('[6] 源码守护');
{
  check('存档时剔掉内部页', /filter\(\(t\) => !isInternal\(t\.url\)\)/.test(SRC), '');
  check('存档上限 20', /snapshots = snapshots\.slice\(0, 20\);/.test(SRC), '');
  check('恢复前过滤掉没有 url 的条目', /\.map\(\(t\) => \(t && t\.url \? String\(t\.url\) : ''\)\)\.filter\(Boolean\)/.test(SRC), '');
  check('坏存档报错而不是开空窗口', /这个工作集里没有可打开的页面/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 工作集存档与恢复全部通过（${assertions} 项）`);
