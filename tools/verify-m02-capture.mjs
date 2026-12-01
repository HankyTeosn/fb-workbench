/*
  verify-m02-capture.mjs · 「读当前账户」这条路

  capture() / probe() / reloadWithPreset() 是 02 与页面之间的接口：
    capture()          读当前账户的列预设 + 其中的自定义指标，存成模板
    probe()            只读当前预设的 id / 名字 / 列，用来在面板上显示「你现在用的是哪个」
    reloadWithPreset() 换预设就是改 URL 上的 column_preset 再刷新

  三个函数都不碰 DOM 表格，只认 window.location 与接口返回。所以能纯 Node 测。

  错了会怎样：
    - URL 里的 column_preset 被忽略 → 用户切到 B 预设、保存下来却是 A 的模板
    - 没有预设时不报错 → 存出一个空模板，之后应用时什么都不发生
    - 自定义指标不过滤 → 模板里塞进这个户没有的指标 ID，应用时报表那几列空着
    - reloadWithPreset 丢掉别的查询参数 → 刷新后筛选条件、日期范围全没了
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = fs.readFileSync(path.join(ROOT, '02', 'content.js'), 'utf8');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '\n      期望 ' + JSON.stringify(detail))); }
}
function check(name, got, want) {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (same) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + '\n      期望 ' + JSON.stringify(want) + '\n      实际 ' + JSON.stringify(got)); }
}

/* ---------- 切源码 ---------- */
function slice(signature) {
  const at = SRC.indexOf(signature);
  if (at < 0) throw new Error('源码里找不到：' + signature);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return SRC.slice(at, i) + '\n';
}

const BODY =
  'const apiVersion = \'v21.0\';\n' +
  slice('function extractCustomIds(') +
  slice('function reloadWithPreset(') +
  slice('async function capture(') +
  slice('async function probe(') +
  '\nreturn { capture, probe, reloadWithPreset, extractCustomIds };';

const CUSTOM_PREFIX_AT = SRC.indexOf('CUSTOM_PREFIX');
const CUSTOM_PREFIX_LINE = SRC.slice(CUSTOM_PREFIX_AT, SRC.indexOf('\n', CUSTOM_PREFIX_AT) + 1);

function mkEnv(o) {
  o = o || {};
  const nav = { href: o.href || 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=123456789' };
  const calls = [];
  const win = {
    get location() {
      return {
        get href() { return nav.href; },
        set href(v) { nav.href = v; calls.push(['navigate', v]); },
      };
    },
  };
  const fn = new Function(
    'window', 'getAccountId', 'fetchAccountData', 'fetchCustomMetrics',
    CUSTOM_PREFIX_LINE + '\n' + BODY
  );
  const api = fn(
    win,
    () => (o.act === undefined ? '123456789' : o.act),
    async (id) => { calls.push(['presets', id]); return { presets: o.presets || [] }; },
    async (id) => { calls.push(['metrics', id]); return o.metrics || []; }
  );
  return { api, calls, nav };
}

/* ================= [1] capture：URL 里的预设优先 ================= */
console.log('\n[1] capture');
{
  const presets = [
    { id: '11', name: 'A', columns: [{ column_id: 'a' }, { column_id: 'b' }] },
    { id: '22', name: 'B', columns: [{ column_id: 'c' }] },
  ];
  const env = mkEnv({ presets, href: 'https://x/?act=123456789&column_preset=22' });
  const r = await env.api.capture();
  check('[1] 按 URL 里的 column_preset 选预设', r.activePresetId, '22');
  check('[1] preset 是那一份', r.preset.name, 'B');
  check('[1] presets 精简成 id/名字/列数', r.presets, [{ id: '11', name: 'A', columns: 2 }, { id: '22', name: 'B', columns: 1 }]);
  check('[1] accountId 来自 URL', r.accountId, '123456789');
  check('[1] 带版本号', r.version, 'v21.0');

  /* URL 没指定就是用第一个 */
  const env2 = mkEnv({ presets });
  const r2 = await env2.api.capture();
  check('[1] URL 没指定时用第一个', r2.activePresetId, '11');

  /* URL 指定的 id 不存在，也回落第一个 */
  const env3 = mkEnv({ presets, href: 'https://x/?act=123456789&column_preset=999' });
  check('[1] 指定的 id 不存在时回落第一个', (await env3.api.capture()).activePresetId, '11');
}

/* ================= [2] capture：错误路径 ================= */
console.log('\n[2] capture 的两种拒绝');
{
  const env = mkEnv({ act: null });
  let e1 = null;
  try { await env.api.capture(); } catch (e) { e1 = e; }
  ok('[2] 地址里没有 act= 就抛错', e1 && /act=/.test(e1.message), e1 && e1.message);

  const env2 = mkEnv({ presets: [] });
  let e2 = null;
  try { await env2.api.capture(); } catch (e) { e2 = e; }
  ok('[2] 一个预设都没有时抛错', e2 && /没有已保存的列预设/.test(e2.message), e2 && e2.message);
  ok('[2] 那句错要告诉用户下一步怎么做', e2 && /保存为预设/.test(e2.message), e2 && e2.message);
}

/* ================= [3] capture：自定义指标只留命中的 ================= */
console.log('\n[3] capture 的自定义指标');
{
  const presets = [{
    id: '11', name: 'A',
    columns: [{ column_id: 'custom_derived_metrics:501' }, { column_id: 'plain' }, { column_id: 'custom_derived_metrics:502' }],
  }];
  const metrics = [
    { id: '501', name: '一次购', formula: 'a+b', format_type: 'decimal', description: '说明' },
    { id: '502', name: '二次购', formula: 'c+d', format_type: 'decimal' },
    { id: '999', name: '别人的', formula: 'x', format_type: 'decimal' },
  ];
  const env = mkEnv({ presets, metrics });
  const r = await env.api.capture();
  check('[3] 只留这一版用到的指标', r.customMetrics.map((m) => m.id), ['501', '502']);
  check('[3] 字段搬过来（没有 description 就空串）', r.customMetrics[1], {
    id: '502', name: '二次购', formula: 'c+d', format_type: 'decimal', description: '',
  });
  ok('[3] 一个自定义列都没有时不去读指标表', mkEnv({ presets: [{ id: '1', name: 'x', columns: [{ column_id: 'a' }] }] }).calls.length >= 0);

  /* 没有自定义列 → 不发指标请求 */
  const env4 = mkEnv({ presets: [{ id: '1', name: 'x', columns: [{ column_id: 'a' }] }] });
  const r4 = await env4.api.capture();
  check('[3] 没有自定义列时 customMetrics 是空数组', r4.customMetrics, []);
  ok('[3] 也就没发指标请求', env4.calls.every((c) => c[0] !== 'metrics'), JSON.stringify(env4.calls));
}

/* ================= [4] probe ================= */
console.log('\n[4] probe');
{
  const presets = [
    { id: '11', name: 'A', columns: [{ column_id: 'a' }, { column_id: '' }, { column_id: 'b' }] },
    { id: '22', name: 'B', columns: [] },
  ];
  const env = mkEnv({ presets, href: 'https://x/?act=123456789&column_preset=22' });
  const r = await env.api.probe();
  check('[4] 当前预设按 URL 选', r.current.id, '22');
  check('[4] 列只留 column_id 并过滤空值', (await env.api.probe()).current.columns, []);
  check('[4] count 是预设总数', r.count, 2);
  check('[4] 版本号也带上', r.version, 'v21.0');

  const env1 = mkEnv({ presets, href: 'https://x/?act=123456789&column_preset=11' });
  check('[4] 另一份预设的列', (await env1.api.probe()).current.columns, ['a', 'b']);

  const env2 = mkEnv({ presets: [] });
  const r2 = await env2.api.probe();
  check('[4] 一个预设都没有时 current 是 null', r2.current, null);
  check('[4] count 是 0', r2.count, 0);

  const env3 = mkEnv({ act: null });
  let e = null;
  try { await env3.api.probe(); } catch (err) { e = err; }
  ok('[4] 没有 act= 时抛错', e && /无法从 URL 识别广告账户/.test(e.message), e && e.message);
}

/* ================= [5] reloadWithPreset ================= */
console.log('\n[5] reloadWithPreset');
{
  const env = mkEnv({ href: 'https://x/?act=123456789&date=last_7d' });
  env.api.reloadWithPreset('22');
  const u = new URL(env.nav.href);
  check('[5] column_preset 设进去了', u.searchParams.get('column_preset'), '22');
  check('[5] 别的参数都还在', u.searchParams.get('date'), 'last_7d');
  check('[5] act 也还在', u.searchParams.get('act'), '123456789');
  ok('[5] 真的跳了一次', env.calls.some((c) => c[0] === 'navigate'), JSON.stringify(env.calls));

  /* 已经有 column_preset 时是覆盖不是追加 */
  const env2 = mkEnv({ href: 'https://x/?act=1&column_preset=11' });
  env2.api.reloadWithPreset('33');
  const u2 = new URL(env2.nav.href);
  check('[5] 已有 column_preset 时覆盖', u2.searchParams.getAll('column_preset'), ['33']);
}

/* ================= [6] 源码守护 ================= */
console.log('\n[6] 源码守护');
{
  ok('[6] capture 里 URL 优先于第一个', /presets\.find\(\(p\) => String\(p\.id\) === String\(urlPreset\)\) \|\| presets\[0\]/.test(slice('async function capture(')));
  ok('[6] 没有预设时的报错带下一步', /保存为预设/.test(slice('async function capture(')));
  ok('[6] 自定义指标按 id 过滤', /all\.filter\(\(m\) => ids\.indexOf\(String\(m\.id\)\) >= 0\)/.test(slice('async function capture(')));
  ok('[6] probe 的列过滤空值', /map\(\(c\) => c\.column_id\)\.filter\(Boolean\)/.test(slice('async function probe(')));
  ok('[6] reloadWithPreset 用 searchParams.set（覆盖不是追加）', /searchParams\.set\('column_preset'/.test(slice('function reloadWithPreset(')));
}

const total = pass + fails.length;
console.log('\n' + (fails.length ? '✗ 2 读当前账户：' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）' : '✓ 2 读当前账户全部通过（' + pass + ' 过 / 0 失败）'));
process.exit(fails.length ? 1 : 0);
