/* 03 素材下载器 · 设置读写

   跑法：node tools/verify-m03-settings.mjs

   applySettings() 把后台读回来的设置填到界面上，save() 把界面上的值送回后台。
   两者都错在「静默」：填错了用户看不出，存错了要等下载卡住才发现。

   这次抓到的真 bug：并发数填 0 或负数。
     bg/03.js 的 pump() 原来算 `Math.max(0, (concurrency || 2) - running)` ——
     填 -1 时 `-1 || 2` 还是 -1，slots 变 0，队列永远停在 pending，
     还每秒重试一次，界面上看起来就是「点了下载没反应」。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '03', 'popup.js'), 'utf8');
const BG = fs.readFileSync(path.join(EXT, 'bg', '03.js'), 'utf8');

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

function mkEl() {
  return {
    value: '',
    checked: false,
    dataset: {},
    children: [],
    classList: {
      _on: new Set(),
      toggle(c, f) { if (f === undefined) { this._on.has(c) ? this._on.delete(c) : this._on.add(c); } else if (f) this._on.add(c); else this._on.delete(c); },
      contains(c) { return this._on.has(c); },
    },
  };
}

function harness(settings) {
  const els = {
    tpl: mkEl(), subfolder: mkEl(), conc: mkEl(), preferSeg: mkEl(),
  };
  els.preferSeg.children = [
    Object.assign(mkEl(), { dataset: { p: 'hd' } }),
    Object.assign(mkEl(), { dataset: { p: 'sd' } }),
  ];
  const sent = [];
  const state = { settings: settings || {}, prefer: 'hd', queue: [] };
  const body = [
    sliceFn(SRC, 'function applySettings('),
    sliceFn(SRC, 'function save('),
  ].join('\n');
  const fn = new Function('state', '$', 'send', body + '\nreturn { applySettings, save };');
  const api = fn(state, (id) => els[id], (m) => sent.push(m));
  return { els, sent, state, api };
}

console.log('[1] 后台没给设置时用默认值');
{
  const h = harness({});
  h.api.applySettings();
  check('模板默认 {page}-{quality}-{date}', h.els.tpl.value === '{page}-{quality}-{date}', h.els.tpl.value);
  check('子目录默认开', h.els.subfolder.checked === true, String(h.els.subfolder.checked));
  check('并发默认 2', h.els.conc.value === '2', h.els.conc.value);
  check('画质默认 hd', h.state.prefer === 'hd', h.state.prefer);
  check('hd 那个按钮亮着', h.els.preferSeg.children[0].classList.contains('on') && !h.els.preferSeg.children[1].classList.contains('on'), '');
}

console.log('[2] 后台给了设置就照它填');
{
  const h = harness({ template: '{title}-{index}', subfolder: false, concurrency: 5, prefer: 'sd' });
  h.api.applySettings();
  check('模板照填', h.els.tpl.value === '{title}-{index}', h.els.tpl.value);
  check('子目录关着（不是「有值就开」）', h.els.subfolder.checked === false, String(h.els.subfolder.checked));
  check('并发照填', h.els.conc.value === '5', h.els.conc.value);
  check('画质选 sd', h.state.prefer === 'sd', h.state.prefer);
  check('切换亮着的按钮', !h.els.preferSeg.children[0].classList.contains('on') && h.els.preferSeg.children[1].classList.contains('on'), '');
}

console.log('[3] 存设置：正常值');
{
  const h = harness({});
  h.els.tpl.value = '{title}';
  h.els.subfolder.checked = false;
  h.els.conc.value = '4';
  h.state.prefer = 'sd';
  h.api.save();
  const s = h.sent[0].settings;
  check('送出去的是 setSettings', h.sent[0].type === 'setSettings', h.sent[0].type);
  check('模板', s.template === '{title}', s.template);
  check('子目录', s.subfolder === false, String(s.subfolder));
  check('并发 4', s.concurrency === 4, String(s.concurrency));
  check('画质', s.prefer === 'sd', s.prefer);
}

console.log('[4] 存设置：空模板回落');
{
  const h = harness({});
  h.els.tpl.value = '';
  h.api.save();
  check('模板留空时用默认值（不能存一个空模板）', h.sent[0].settings.template === '{page}-{quality}-{date}', h.sent[0].settings.template);
}

console.log('[5] 存设置：并发数夹在 1..10（这次修的就是这里）');
{
  const pick = (v) => { const h = harness({}); h.els.conc.value = v; h.api.save(); return h.sent[0].settings.concurrency; };
  check('填 -1 → 1（原来会存成 -1，队列永远不动）', pick('-1') === 1, String(pick('-1')));
  check('填 0 → 2（0 没意义，回落到默认）', pick('0') === 2, String(pick('0')));
  check('填 11 → 10', pick('11') === 10, String(pick('11')));
  check('填 999 → 10', pick('999') === 10, String(pick('999')));
  check('填 abc → 2', pick('abc') === 2, String(pick('abc')));
  check('填空 → 2', pick('') === 2, String(pick('')));
  check('填 3.7 → 3', pick('3.7') === 3, String(pick('3.7')));
}

console.log('[6] 后台 pump 也得夹（防老存档里的坏值）');
{
  const m = BG.match(/const want = Math\.min\(10, Math\.max\(1, Math\.floor\(Number\(settings\.concurrency\) \|\| 2\)\)\);/);
  check('pump 里把并发夹在 1..10', !!m, '');
  check('pump 不再直接用 settings.concurrency 算槽位', !/Math\.max\(0, \(settings\.concurrency \|\| 2\) - running\)/.test(BG), '');
  /* 用真算式跑一遍 */
  const want = (v) => Math.min(10, Math.max(1, Math.floor(Number(v) || 2)));
  check('-1 → 1（不是 0）', want(-1) === 1, String(want(-1)));
  check('0 → 2', want(0) === 2, String(want(0)));
  check('50 → 10', want(50) === 10, String(want(50)));
  check('undefined → 2', want(undefined) === 2, String(want(undefined)));
}

console.log('[7] 源码守护');
{
  check('save 里 clamp', /Math\.min\(10, Math\.max\(1, parseInt\(\$\('conc'\)\.value, 10\) \|\| 2\)\)/.test(SRC), '');
  check('applySettings 里 subfolder 用 !== false（不是真值判断）', /s\.subfolder !== false/.test(SRC), '');
  check('applySettings 会把按钮亮起来', /classList\.toggle\('on', b\.dataset\.p === state\.prefer\)/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 素材下载器设置读写全部通过（${assertions} 项）`);
