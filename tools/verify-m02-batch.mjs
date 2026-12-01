/* 02/content.js · 令牌来源 / 账户分页 / 批量应用

   跑法：node tools/verify-m02-batch.mjs

   这三块错了都不报错，只是「结果不对」：
     · 令牌三个来源顺序错了 → 整个 02 瘫（读不到令牌）
     · getAccountId 正则漏了 & 和 # → 把布局应用到别的户（改错人的报表）
     · 分页只拉第一页 → 户列表少一大半，用户以为「就这么几个户」
     · runBatch 一个户失败就整批停 → 用户以为全失败，其实后面都没跑
     · 取消不生效 → 说停还在继续改户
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

/* 从源码里切一段：从 signature 起，按花括号配平切到匹配的 } */
function slice(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('切不到：' + signature);
  let i = src.indexOf('{', at);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) { i++; break; } }
  }
  return src.slice(at, i);
}
const sliceFn = (src, signature) => slice(src, signature) + '\n';

/* ---------------- 组 A：令牌与账户识别 ---------------- */
function sandboxTokens(o) {
  const store = o.store || {};
  const body =
    sliceFn(SRC, 'function tokenFromLocalStorage()') +
    sliceFn(SRC, 'function tokenFromPerformance()') +
    sliceFn(SRC, 'function tokenFromInlineScripts()') +
    sliceFn(SRC, 'async function getToken()') +
    sliceFn(SRC, 'function getAccountId()') +
    sliceFn(SRC, 'function isVersionError(js)') +
    'return { tokenFromLocalStorage, tokenFromPerformance, tokenFromInlineScripts, getToken, getAccountId, isVersionError };';

  const localStorage = {
    getItem(k) {
      if (o.lsThrows) throw new Error('隐私模式不让读');
      return store[k] === undefined ? null : store[k];
    },
  };
  const performance = {
    getEntriesByType() {
      if (o.perfThrows) throw new Error('不让读');
      return o.entries || [];
    },
  };
  const document = {
    querySelectorAll(sel) {
      if (o.docThrows) throw new Error('不让读');
      sandboxTokens._lastSel = sel;
      return o.scripts || [];
    },
  };
  const window = { location: { href: o.href || 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=123456789' } };

  const run = new Function('window', 'document', 'localStorage', 'performance', body);
  return run(window, document, localStorage, performance);
}

console.log('[1] 令牌：localStorage 五个键，按顺序，短的不算');
{
  const T = sandboxTokens({ store: { __accessToken: 'short', ACT_ACCESS_TOKEN: 'EAA' + 'x'.repeat(40) } });
  const tok = T.tokenFromLocalStorage();
  check('取到第二个键（第一个太短被跳过）', tok === 'EAA' + 'x'.repeat(40), String(tok));

  const T2 = sandboxTokens({ store: { __accessToken: 'y'.repeat(21) } });
  check('21 个字符就算数（阈值是 > 20）', T2.tokenFromLocalStorage() === 'y'.repeat(21), '');

  const T3 = sandboxTokens({ store: { __accessToken: 'y'.repeat(20) } });
  check('整 20 个字符不算', T3.tokenFromLocalStorage() === null, String(T3.tokenFromLocalStorage()));

  const T4 = sandboxTokens({ store: {}, lsThrows: true });
  check('localStorage 抛错（隐私模式）不炸、给 null', T4.tokenFromLocalStorage() === null, '');
}

console.log('[2] 令牌：performance 资源里抠 access_token');
{
  const good = 'EAA' + 'a'.repeat(40);
  const T = sandboxTokens({
    entries: [
      { name: 'https://adsmanager-graph.facebook.com/v21.0/me?access_token=' + good + '&fields=x' },
    ],
  });
  check('从 URL 参数里抠出来', T.tokenFromPerformance() === good, String(T.tokenFromPerformance()));

  const T2 = sandboxTokens({ entries: [{ name: 'https://x.test/a?access_token=EAAshort' }] });
  check('太短的不认（要 EAA + 20 位以上）', T2.tokenFromPerformance() === null, String(T2.tokenFromPerformance()));

  const T3 = sandboxTokens({ entries: [{ name: 'https://x.test/a?access_token=' + good + '&b=1' }] });
  check('& 后面还有别的参数也认', T3.tokenFromPerformance() === good, '');

  const T4 = sandboxTokens({ entries: [], perfThrows: true });
  check('getEntriesByType 抛错兜住', T4.tokenFromPerformance() === null, '');
}

console.log('[3] 令牌：内联 script 里抠');
{
  const good = 'EAA' + 'b'.repeat(40);
  const T = sandboxTokens({
    scripts: [{ textContent: '/* 占位 */.push({"access_token":"' + good + '","x":1})' }],
  });
  check('从内联脚本里抠出来', T.tokenFromInlineScripts() === good, String(T.tokenFromInlineScripts()));
  check('只扫内联脚本（script:not([src])）', sandboxTokens._lastSel === 'script:not([src])', String(sandboxTokens._lastSel));

  const T2 = sandboxTokens({ scripts: [{ textContent: '太短' }] });
  check('文本太短直接跳过不炸', T2.tokenFromInlineScripts() === null, '');

  const T3 = sandboxTokens({ scripts: [{ textContent: 'x'.repeat(60) }] });
  check('不含 access_token 的跳过', T3.tokenFromInlineScripts() === null, '');

  const T4 = sandboxTokens({ scripts: [], docThrows: true });
  check('querySelectorAll 抛错兜住', T4.tokenFromInlineScripts() === null, '');
}

console.log('[4] 令牌：三级降级的顺序');
{
  const lsTok = 'c'.repeat(30);
  const perfTok = 'EAA' + 'd'.repeat(40);
  const T = sandboxTokens({
    store: { __accessToken: lsTok },
    entries: [{ name: '?access_token=' + perfTok }],
  });
  const first = await T.getToken();
  check('localStorage 有就直接用，不往下查', first === lsTok, String(first));

  const T2 = sandboxTokens({
    store: {},
    entries: [{ name: '?access_token=' + perfTok }],
    scripts: [{ textContent: '{"access_token":"EAAsomeOtherTokenxxxxxxxxxxxxxxxx"}' }],
  });
  const second = await T2.getToken();
  check('localStorage 没有就用 performance', second === perfTok, String(second));

  const T3 = sandboxTokens({ store: {}, entries: [], scripts: [] });
  const third = await T3.getToken();
  check('都没有给 null（不抛）', third === null, String(third));
}

console.log('[5] 从 URL 认账户号');
{
  const mk = (href) => sandboxTokens({ href });
  check('?act= 认', mk('https://a.test/x?act=123456789').getAccountId() === '123456789', '');
  check('&act= 认（不能只认问号）', mk('https://a.test/x?foo=1&act=987654321').getAccountId() === '987654321', '');
  check('#act= 认', mk('https://a.test/x#act=555555555').getAccountId() === '555555555', '');
  check('没有 act 给 null', mk('https://a.test/x?foo=1').getAccountId() === null, '');
  const noDigits = mk('https://a.test/x?act=abc').getAccountId();
  check('act= 后面不是数字给 null', noDigits === null, String(noDigits));
}

console.log('[6] 接口版本过期的判定');
{
  const T = sandboxTokens({});
  check('code 2635 算版本过期', T.isVersionError({ error: { code: 2635 } }) === true, '');
  check('message 里有 version 算', T.isVersionError({ error: { code: 100, message: 'Unsupported version v19.0' } }) === true, '');
  check('message 里有 deprecat 算（大小写无关）', T.isVersionError({ error: { code: 100, message: 'This call is DEPRECATED' } }) === true, '');
  check('别的错误不算', T.isVersionError({ error: { code: 100, message: 'Invalid parameter' } }) === false, '');
  check('没有 error 字段不算', T.isVersionError({}) === false, '');
  check('传 null 不炸', T.isVersionError(null) === false, '');
}

/* ---------------- 组 B：账户分页 ---------------- */
function sandboxAccounts(o) {
  const body =
    sliceFn(SRC, 'async function fetchAccountPage(path, after, host)') +
    sliceFn(SRC, 'async function collectAccounts(path, host)') +
    sliceFn(SRC, 'async function listAccounts()') +
    'return { fetchAccountPage, collectAccounts, listAccounts, getApiVersion: () => apiVersion };';
  const calls = [];
  const run = new Function(
    'api',
    'let apiVersion = ' + JSON.stringify(o.version === undefined ? null : o.version) + ';\n' +
    'const API_HOST = "https://adsmanager-graph.facebook.com/";\n' +
    'const GRAPH_HOST = "https://graph.facebook.com/";\n' +
    'const STATUS_LABEL = {1:"正常",2:"已停用",3:"未结算",7:"风险审核",8:"待关闭",9:"处理中",100:"待关闭",101:"已关闭",201:"正常",202:"已关闭"};\n' +
    'const getAccountId = () => "999";\n' +
    body
  )(
    async (p, opts) => { calls.push({ path: p, host: opts && opts.host, qs: opts && opts.qs }); return o.api(p, opts); }
  );
  return { P: run, calls };
}

console.log('[7] 分页：一页拉完');
{
  const env = sandboxAccounts({
    api: async () => ({ data: [{ id: 'act_1', name: 'A', account_status: 1, currency: 'USD' }] }),
  });
  const rows = await env.P.collectAccounts('me/adaccounts', 'H');
  check('返回这一条', rows.length === 1 && rows[0].id === 'act_1', JSON.stringify(rows));
  check('只请求了一次', env.calls.length === 1, String(env.calls.length));
}

console.log('[8] 分页：多页累加 + 请求参数');
{
  let n = 0;
  const env = sandboxAccounts({
    api: async (p, opts) => {
      n++;
      if (n === 1) return { data: [{ id: 'act_1' }], paging: { cursors: { after: 'CUR1' } } };
      if (n === 2) return { data: [{ id: 'act_2' }], paging: { cursors: { after: 'CUR2' } } };
      return { data: [{ id: 'act_3' }] };
    },
  });
  const rows = await env.P.collectAccounts('me/adaccounts', 'H');
  check('三页拼起来', rows.length === 3 && rows[2].id === 'act_3', JSON.stringify(rows.map((r) => r.id)));
  check('第一页不带 after', env.calls[0].qs.after === undefined, String(env.calls[0].qs.after));
  check('第二页带 CUR1', env.calls[1].qs.after === 'CUR1', String(env.calls[1].qs.after));
  check('第三页带 CUR2', env.calls[2].qs.after === 'CUR2', String(env.calls[2].qs.after));
  check('每页都要 limit=200', env.calls.every((c) => c.qs.limit === '200'), '');
  check('fields 带上去', /account_status/.test(env.calls[0].qs.fields), env.calls[0].qs.fields);
}

console.log('[9] 分页：拿不到数据就停，不空转');
{
  let n = 0;
  const env = sandboxAccounts({
    api: async () => { n++; return { data: [{ id: 'act_1' }], paging: { cursors: { after: 'LOOP' } } }; },
  });
  const rows = await env.P.collectAccounts('p', 'H');
  check('一直说有下一页但数据在重复时，最多 10 页就停', n <= 10, String(n));
  check('拿到了一条', rows.length >= 1, '');

  let m = 0;
  const env2 = sandboxAccounts({ api: async () => { m++; return { data: [] }; } });
  let threw = null;
  try { await env2.P.collectAccounts('p', 'H'); } catch (e) { threw = e; }
  check('空列表抛 EMPTY_LIST', threw && threw.code === 'EMPTY_LIST', threw && threw.code);
  check('只请求一次就放弃', m === 1, String(m));
}

console.log('[10] 账户列表：三个来源依次兜底');
{
  const env = sandboxAccounts({
    api: async (p, opts) => {
      if (p === 'me/adaccounts' && opts.host.indexOf('adsmanager') > 0) {
        const e = new Error('该来源没有返回账户'); e.code = 'EMPTY_LIST'; throw e;
      }
      if (p === 'me/assigned_ad_accounts') return { data: [{ id: 'act_77', name: 'B', account_status: 1 }] };
      throw new Error('不该走到第三来源');
    },
  });
  const r = await env.P.listAccounts();
  check('第二个来源成功', r.ok === true && r.accounts.length === 1, JSON.stringify(r.accounts));
  check('请求顺序对', env.calls.map((c) => c.path).join(',') === 'me/adaccounts,me/assigned_ad_accounts', env.calls.map((c) => c.path).join(','));
}

console.log('[11] 账户列表：NO_TOKEN 要直接抛，不换来源');
{
  let n = 0;
  const env = sandboxAccounts({
    api: async () => { n++; const e = new Error('读不到令牌'); e.code = 'NO_TOKEN'; throw e; },
  });
  let threw = null;
  try { await env.P.listAccounts(); } catch (e) { threw = e; }
  check('直接抛 NO_TOKEN', threw && threw.code === 'NO_TOKEN', threw && threw.code);
  check('只请求了一次（不拿三个来源硬试）', n === 1, String(n));
}

console.log('[12] 账户列表：归一化与排序');
{
  const env = sandboxAccounts({
    api: async () => ({
      data: [
        { id: 'act_2', name: '乙户', account_status: 1, currency: 'USD' },
        { id: '2', name: '乙户重复', account_status: 2 },
        { id: 'act_1', name: '甲户', account_status: 201 },
        { id: 'act_3', name: '丙户', account_status: 7 },
      ],
    }),
  });
  const r = await env.P.listAccounts();
  check('按 id 去重（act_2 与 2 算同一个）', r.accounts.length === 3, String(r.accounts.length));
  check('id 去掉 act_ 前缀', r.accounts.every((a) => !/^act_/.test(a.id)), JSON.stringify(r.accounts.map((a) => a.id)));
  check('1 和 201 都算正常', r.accounts.filter((a) => a.active).length === 2, JSON.stringify(r.accounts.map((a) => a.active)));
  check('状态名有中文', r.accounts.find((a) => a.id === '3').statusLabel === '风险审核', r.accounts.find((a) => a.id === '3').statusLabel);
  check('按名字排序（zh-CN 拼音序）', r.accounts.map((a) => a.name).join(',') === '丙户,甲户,乙户', r.accounts.map((a) => a.name).join(','));
  check('current 带出来', r.current === '999', String(r.current));
}

/* ---------------- 组 C：批量应用 ---------------- */
function sandboxBatch(o) {
  const body =
    'let batchRunning = false;\n' +
    'let batchCancel = false;\n' +
    'let activeBatchJob = null;\n' +
    'const BATCH_OWNER = "uuid-test";\n' +
    'const BATCH_KEY = "m02.batchJob.test";\n' +
    'const BATCH_GAP_MS = ' + (o.gap === undefined ? 700 : o.gap) + ';\n' +
    'const PREFLIGHT_CONCURRENCY = ' + (o.pre === undefined ? 6 : o.pre) + ';\n' +
    'const APPLY_CONCURRENCY = ' + (o.conc === undefined ? 3 : o.conc) + ';\n' +
    'let lastPersistAt = 0;\n' +
    'let persistTimer = null;\n' +
    sliceFn(SRC, 'async function pool(items, limit, worker)') +
    sliceFn(SRC, 'function syncCounts(job)') +
    sliceFn(SRC, 'function persistJob(job)') +
    sliceFn(SRC, 'function persistThrottled(job)') +
    sliceFn(SRC, 'async function preflightAccount(a, job)') +
    sliceFn(SRC, 'function isRateLimited(e)') +
    sliceFn(SRC, 'function pickSameName(presets, name)') +
    sliceFn(SRC, 'async function runBatch(job)') +
    sliceFn(SRC, 'function startBatch(msg)') +
    sliceFn(SRC, 'async function apply(template, force)') +
    'return { persistJob, runBatch, startBatch, apply, gets: () => ({ batchRunning, batchCancel }), setCancel: (v) => { batchCancel = v; } };';

  const saved = [];
  const applied = [];
  const reloads = [];
  const slept = [];
  const preflights = [];
  const run = new Function(
    'chrome', 'applyToAccount', 'sleep', 'reloadWithPreset', 'getAccountId', 'setTimeout', 'Date', 'crypto',
    'fetchAccountData', 'norm', 'clearTimeout',
    'let apiVersion = null;\n' + body
  )(
    {
      storage: {
        local: {
          set(obj, cb) {
            o.setCalls = (o.setCalls || 0) + 1;
            if (o.storeThrows) throw new Error('存储写不了');
            try { saved.push(JSON.parse(JSON.stringify(obj['m02.batchJob.test']))); }
            catch (e) { o.setErr = String(e) + ' keys=' + Object.keys(obj).join(','); }
            cb && cb();
          },
        },
      },
    },
    async (id, template, opts) => { applied.push({ id, opts }); return o.apply(id, template, opts); },
    async (ms) => { slept.push(ms); },
    (id) => reloads.push(id),
    () => o.current || null,
    (fn, ms) => { (o.timers = o.timers || []).push({ fn, ms }); },
    Date,
    { randomUUID: () => 'uuid-test' },
    async (id) => {
      preflights.push(id);
      if (o.fetchThrows && o.fetchThrows(id)) throw new Error('预检读不到');
      return o.fetchData ? o.fetchData(id) : { presets: [], userSettingsId: 'US_' + id };
    },
    (s) => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase(),
    () => {}
  );
  return { P: run, saved, applied, reloads, slept, preflights, timers: () => o.timers || [] };
}

console.log('[13] 批量：逐户跑，单个失败不影响后面的');
{
  const env = sandboxBatch({
    apply: async (id) => {
      if (id === '2') throw new Error('这个户没有权限');
      if (id === '3') return { skipped: true, reason: '已有同名预设', presetId: 'P3' };
      return { presetId: 'P' + id, metricsCreated: 1, metricsReused: 0 };
    },
  });
  const job = { template: { columns: [] }, accounts: [{ id: '1' }, { id: '2' }, { id: '3' }], skipIfExists: true };
  await env.P.runBatch(job);

  check('三个户都试了', env.applied.length === 3, String(env.applied.length));
  check('第一个成功', job.accounts[0].state === 'ok' && job.accounts[0].presetId === 'P1', JSON.stringify(job.accounts[0]));
  check('第二个失败但记下原因', job.accounts[1].state === 'fail' && /没有权限/.test(job.accounts[1].error), JSON.stringify(job.accounts[1]));
  check('第三个记跳过且带原预设', job.accounts[2].state === 'skipped' && job.accounts[2].presetId === 'P3', JSON.stringify(job.accounts[2]));
  check('整体状态是 done（不是 fail）', job.state === 'done', job.state);
  check('doneCount 走到 3', job.doneCount === 3, String(job.doneCount));
  check('每户之间等了一下', env.slept.filter((ms) => ms === 700).length === 2, JSON.stringify(env.slept));
  check('跳过的传 skipIfExists: true', env.applied[0].opts.skipIfExists === true, JSON.stringify(env.applied[0].opts));
}

console.log('[14] 批量：取消之后不再拉新的账户，已经在飞的按真实结果记');
{
  const env = sandboxBatch({
    apply: async (id) => {
      if (id === '1') env.P.setCancel(true);
      return { presetId: 'P' + id };
    },
  });
  const job = {
    template: {},
    accounts: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }],
    skipIfExists: true,
  };
  await env.P.runBatch(job);
  // 并发宽度是 3，取消在第一户里触发时最多还有 2 户已经在飞；这 3 户之内都有可能是真跑的。
  check('最多只碰并发宽度内的户', env.applied.length <= 3, 'applied=' + env.applied.length);
  check('确实至少真跑了触发的那个', env.applied.length >= 1, 'applied=' + env.applied.length);
  check('取消后排在后面的户一个都没碰', env.applied.every((x) => Number(x.id) <= 3), JSON.stringify(env.applied.map((x) => x.id)));
  check('没碰到的记为 skipped', job.accounts[3].state === 'skipped' && job.accounts[4].state === 'skipped', job.accounts.map((a) => a.state).join(','));
  // 已经发出去的请求不能谎报「跳过」，否则实际改了的户会显示成没碰
  check('在飞的户不谎报跳过', job.accounts.slice(0, 3).every((a) => a.state !== 'skipped'), job.accounts.slice(0, 3).map((a) => a.state).join(','));
  check('整体状态是 cancelled', job.state === 'cancelled', job.state);
  check('doneCount 也走完了（进度条能满）', job.doneCount === 5, String(job.doneCount));
  check('跑完把 batchRunning 复位', env.P.gets().batchRunning === false, '');
}

console.log('[15] 批量：跑的过程中被 pagehide 打断，结尾不许改写成 done');
{
  const job = { template: {}, accounts: [{ id: '1' }] };
  const env = sandboxBatch({
    apply: async () => {
      /* 模拟 pagehide 在循环中间触发 */
      job.state = 'interrupted';
      return { presetId: 'P' };
    },
  });
  await env.P.runBatch(job);
  check('state 保持 interrupted，不被结尾覆盖成 done', job.state === 'interrupted', job.state);
}

console.log('[16] 批量：存盘要有开头和终态，且终态是最后一次');
{
  const env = sandboxBatch({ apply: async () => ({ presetId: 'P' }) });
  const job = { template: {}, accounts: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }] };
  await env.P.runBatch(job);
  // 并发下写盘节流成每 400ms 一次，次数不再是「每户一次」，但开头与终态必须在
  check('至少存了 2 次（开头 + 终态）', env.saved.length >= 2, 'n=' + env.saved.length);
  check('第一次是刚开跑', env.saved[0].state === 'running', env.saved[0].state);
  check('最后一次是终态', env.saved[env.saved.length - 1].state === 'done', env.saved[env.saved.length - 1].state);
  check('终态里每户都有结论', env.saved[env.saved.length - 1].accounts.every((a) => a.state === 'ok'), env.saved[env.saved.length - 1].accounts.map((a) => a.state).join(','));
}

console.log('[17] 批量：存盘失败不中断整批');
{
  const env = sandboxBatch({ storeThrows: true, apply: async () => ({ presetId: 'P' }) });
  const job = { template: {}, accounts: [{ id: '1' }, { id: '2' }] };
  let threw = null;
  try { await env.P.runBatch(job); } catch (e) { threw = e; }
  check('存储抛错也跑完', threw === null && job.accounts.every((a) => a.state === 'ok'), threw && threw.message);
}

console.log('[18] 批量：起任务时的校验与归一化');
{
  /* 让第一轮永远卡在 apply 里，这样 batchRunning 一直是 true */
  const env = sandboxBatch({ apply: () => new Promise(() => {}), gap: 0 });
  let threw = null;
  try { env.P.startBatch({ accounts: [] }); } catch (e) { threw = e; }
  check('空账户列表抛 EMPTY', threw && threw.code === 'EMPTY', threw && threw.code);

  const r = env.P.startBatch({
    accounts: [{ id: 'act_11', name: '甲' }, { id: '22' }],
    template: { columns: [] },
    reloadCurrent: true,
  });
  check('返回 ok + jobId + total', r.ok === true && r.total === 2 && /^job_/.test(r.jobId), JSON.stringify(r));
  await Promise.resolve(); await Promise.resolve();
  check('存档里带 owner（每个页面会话独立，互不覆盖）', env.saved.length > 0 && env.saved.every((s) => s.owner === 'uuid-test'), JSON.stringify(env.saved.map((s) => s.owner)));

  /* runBatch 是 fire-and-forget，但它一进去就把 batchRunning 置上了，所以立刻再起就该被拦 */
  threw = null;
  try { env.P.startBatch({ accounts: [{ id: '33' }] }); } catch (e) { threw = e; }
  check('跑着的时候再起抛 BUSY', threw && threw.code === 'BUSY', threw && threw.code);
}

console.log('[19] 批量：reloadCurrent 只刷当前那个户');
{
  const env = sandboxBatch({ apply: async () => ({ presetId: 'P1' }), current: '1' });
  const job = { template: {}, accounts: [{ id: '1' }], reloadCurrent: true };
  await env.P.runBatch(job);
  /* 刷新是 setTimeout 里安排的，测试的 setTimeout 只记录，得自己触发 */
  env.timers().forEach((t) => t.fn && t.fn());
  check('当前户成功就安排刷新', env.reloads.length === 1 && env.reloads[0] === 'P1', JSON.stringify(env.reloads));
  check('刷新延后 900ms（等响应先回去）', env.timers().some((t) => t.ms === 900), JSON.stringify(env.timers().map((t) => t.ms)));

  const env2 = sandboxBatch({ apply: async () => ({ presetId: 'P2' }), current: '9' });
  const job2 = { template: {}, accounts: [{ id: '2' }], reloadCurrent: true };
  await env2.P.runBatch(job2);
  env2.timers().forEach((t) => t.fn && t.fn());
  check('当前页不是这个户就不刷', env2.reloads.length === 0, JSON.stringify(env2.reloads));
}

console.log('[19b] 预检：先查同名，同名的根本不进写入队列');
{
  /* 3 户里有 2 户已经有同名预设：它们应该只被读一次，绝不被写 */
  const env = sandboxBatch({
    apply: async (id) => ({ presetId: 'NEW_' + id }),
    fetchData: (id) => ({
      userSettingsId: 'US_' + id,
      presets: (id === '1' || id === '2')
        ? [{ id: 'OLD_' + id, name: '11.19大黑', time_updated: 100 }]
        : [],
    }),
  });
  const job = {
    template: { preset: { name: '11.19大黑' } },
    skipIfExists: true,
    accounts: [{ id: '1' }, { id: '2' }, { id: '3' }],
  };
  await env.P.runBatch(job);

  check('只给没有同名的那个户写了预设', env.applied.length === 1 && env.applied[0].id === '3', JSON.stringify(env.applied.map((x) => x.id)));
  check('同名的两户记成跳过', job.accounts[0].state === 'skipped' && job.accounts[1].state === 'skipped', job.accounts.map((a) => a.state).join(','));
  check('跳过原因是同名', /已有同名预设/.test(job.accounts[0].reason), job.accounts[0].reason);
  check('跳过时带原预设 ID', job.accounts[0].presetId === 'OLD_1', job.accounts[0].presetId);
  check('跳过带 skipKind=dup（不是被取消）', job.accounts[0].skipKind === 'dup', String(job.accounts[0].skipKind));
  check('每户都只读了一次（预检读了就不再读）', env.preflights.length === 3, JSON.stringify(env.preflights));
  check('统计上跳过 2 成功 1', job.skipCount === 2 && job.okCount === 1, 'skip=' + job.skipCount + ' ok=' + job.okCount);
  check('预检命中的户也把 usId 带下来了', job.accounts[0].usId === 'US_1', job.accounts[0].usId);
  check('写入的户复用预检的 usId（不重复问一次 user_settings）', env.applied[0].opts.usId === 'US_3', JSON.stringify(env.applied[0].opts));
}

console.log('[19c] 预检：不勾跳过时全部进写入队列');
{
  const env = sandboxBatch({
    apply: async (id) => ({ presetId: 'NEW_' + id }),
    fetchData: (id) => ({ userSettingsId: 'US_' + id, presets: [{ id: 'OLD', name: '同名', time_updated: 1 }] }),
  });
  const job = {
    template: { preset: { name: '同名' } },
    skipIfExists: false,
    accounts: [{ id: '1' }, { id: '2' }],
  };
  await env.P.runBatch(job);
  check('同名也照写（用户主动要求覆盖）', env.applied.length === 2, String(env.applied.length));
  check('两户都成功', job.accounts.every((a) => a.state === 'ok'), job.accounts.map((a) => a.state).join(','));
}

console.log('[19d] 预检：读失败不判死，交给写入阶段复跑');
{
  const env = sandboxBatch({
    apply: async (id) => ({ presetId: 'NEW_' + id }),
    fetchThrows: (id) => id === '2',
  });
  const job = { template: { preset: { name: 'X' } }, skipIfExists: true, accounts: [{ id: '1' }, { id: '2' }] };
  await env.P.runBatch(job);
  check('预检抛错的那户仍然进队列去写', env.applied.some((x) => x.id === '2'), JSON.stringify(env.applied.map((x) => x.id)));
  check('预检抛错不记成失败', job.accounts[1].state === 'ok', job.accounts[1].state);
}

console.log('[19e] 预检：预检阶段被取消，剩下的不进写入队列');
{
  const env = sandboxBatch({
    apply: async () => ({ presetId: 'P' }),
    fetchData: (id) => {
      if (id === '1') env.P.setCancel(true);
      return { userSettingsId: 'US_' + id, presets: [] };
    },
  });
  const job = { template: { preset: { name: 'X' } }, skipIfExists: true, accounts: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }] };
  await env.P.runBatch(job);
  check('预检被取消后不再写任何户', env.applied.length === 0, JSON.stringify(env.applied.map((x) => x.id)));
  check('整体状态是 cancelled', job.state === 'cancelled', job.state);
  check('取消的记 skipKind=cancelled', job.accounts.every((a) => a.state === 'skipped' && a.skipKind === 'cancelled'), job.accounts.map((a) => a.state + '/' + a.skipKind).join(','));
}

console.log('[20] 单户应用：识别户 / 跳过 / 刷新时机');
{
  const env = sandboxBatch({ apply: async () => ({ skipped: true, reason: '已有同名', presetId: 'P9' }), current: '5' });
  const r = await env.P.apply({ columns: [] }, false);
  check('跳过时不安排刷新', env.reloads.length === 0, JSON.stringify(env.reloads));
  check('跳过时给原预设 ID', r.skipped === true && r.presetId === 'P9', JSON.stringify(r));

  const env2 = sandboxBatch({ apply: async () => ({ presetId: 'P10', metricsCreated: 2, metricsReused: 3 }), current: '5' });
  const r2 = await env2.P.apply({ columns: [] }, true);
  check('正常时把指标数加一起', r2.metricsCreated === 5, String(r2.metricsCreated));
  check('force 时 skipIfExists 是 false', env2.applied[0].opts.skipIfExists === false, JSON.stringify(env2.applied[0].opts));
  const timer = (env2.P && null) || null;
  check('刷新延后到响应之后（不是同步）', env2.reloads.length === 0, JSON.stringify(env2.reloads));
}

console.log('[21] 并发：确实同时在跑，不是排着队一个个来');
{
  /* 每户都卡住，直到全部到位才放行——只有真并发才可能同时到 */
  let inFlight = 0, peak = 0;
  const gates = [];
  const env = sandboxBatch({
    apply: (id) => new Promise((resolve) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      gates.push(() => { inFlight--; resolve({ presetId: 'P' + id }); });
      if (gates.length === 3) gates.splice(0).forEach((f) => f());
    }),
  });
  const job = { template: {}, accounts: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }, { id: '6' }] };
  await env.P.runBatch(job);
  check('同时在飞的户能到并发宽度 3（以前只可能是 1）', peak === 3, 'peak=' + peak);
  check('6 户全都跑完了', job.accounts.every((a) => a.state === 'ok'), job.accounts.map((a) => a.state).join(','));
}

console.log('[22] 并发：预检比写入开得更宽（读接口更安全）');
{
  // 不能用「等满 N 个才放行」的闸门：并发池是 6 个 worker 轮着取，
  // 少于 6 户时永远等不满，会把测试挂住。这里靠 pool 同步启动 6 个 runner 这一点测峰值：
  // 每个 runner 都同步跑到 fetchData 里，inFlight 一上来就是 6。
  let inFlight = 0, peak = 0;
  const env = sandboxBatch({
    fetchData: () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      return Promise.resolve({ presets: [], userSettingsId: 'U' })
        .then((v) => { inFlight--; return v; });
    },
    apply: async (id) => ({ presetId: 'P' + id }),
  });
  const job = {
    template: { preset: { name: 'X' } },
    skipIfExists: true,
    accounts: Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1) })),
  };
  await env.P.runBatch(job);
  check('预检同时能开到 6 个', peak === 6, 'peak=' + peak);
  check('12 户都过完了预检', env.preflights.length === 12, String(env.preflights.length));
  check('预检完每户都读到了 usId', job.accounts.every((a) => a.usId === 'U'), job.accounts.map((a) => a.usId).join(','));
}

console.log('[23] 并发：写盘被节流，不会每户都砸一次 storage');
{
  const env = sandboxBatch({ apply: async () => ({ presetId: 'P' }) });
  const job = { template: {}, accounts: Array.from({ length: 40 }, (_, i) => ({ id: String(i + 1) })) };
  await env.P.runBatch(job);
  check('40 户写盘次数远少于 40（有节流）', env.saved.length < 40, 'n=' + env.saved.length);
  check('但开头和终态一定在', env.saved.length >= 2 && env.saved[env.saved.length - 1].state === 'done', 'n=' + env.saved.length);
  check('终态里 40 户都有结论', Object.keys(job.accounts.reduce((m, a) => (m[a.state] = 1, m), {})).join(',') === 'ok', job.accounts.map((a) => a.state).join(','));
}

console.log('[24] 守护');
{
  check('只扫内联脚本（不给页面加干扰）', /script:not\(\[src\]\)/.test(SRC), '');
  check('令牌不往主世界注入', /不再往主世界注入脚本/.test(SRC), '');
  check('分页最多 10 页', /page < 10/.test(SRC), '');
  check('每页要 200 条', /limit: '200'/.test(SRC), '');
  check('三个来源依次兜底', /me\/adaccounts[\s\S]{0,120}me\/assigned_ad_accounts[\s\S]{0,120}GRAPH_HOST/.test(SRC), '');
  check('NO_TOKEN / BAD_RESPONSE 不换来源', /NO_TOKEN' \|\| e\.code === 'BAD_RESPONSE'\) throw e/.test(SRC), '');
  check('户之间留间隔', /BATCH_GAP_MS/.test(SRC), '');
  check('页面离开时把 running/pending 记成 skipped', /pagehide[\s\S]{0,400}skipped/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 令牌 / 分页 / 批量应用全部通过（${assertions} 项）`);
