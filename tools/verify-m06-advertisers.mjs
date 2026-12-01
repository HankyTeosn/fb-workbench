import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));

function content(graph) {
  let listener;
  const ctx = vm.createContext({
    URLSearchParams, URL, console, setTimeout,
    location: { href: 'https://adsmanager.facebook.com/adsmanager/manage/adsets?act=123' },
    document: { querySelectorAll: () => [] },
    performance: { getEntriesByType: () => [] },
    chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } },
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.addEventListener = () => {};
  ctx.localStorage = { getItem: () => 'EAA_fixture_token_not_a_real_credential' };
  ctx.FBKit = { sendBg: async (msg) => ({
    ok: true,
    data: msg.path === 'me/adaccounts' ? { data: [] } : await graph(msg),
  }) };
  vm.runInContext(read('06/content.js'), ctx);
  return async (msg) => {
    const response = await new Promise((resolve) => listener({ __m: 'm06', ...msg }, {}, resolve));
    if (msg.expectError) return plain(response);
    assert.equal(response.ok, true, response.error);
    return plain(response.result.result);
  };
}

const pair = (id, beneficiary, payer) => ({ id, regional_regulation_identities: {
  universal_beneficiary: beneficiary, universal_payer: payer,
} });

test('从公示字段分页获取真实 ID，去重计数，名称只用于显示', async () => {
  const invoke = content(async ({ path: p, qs }) => {
    if (p === 'act_123/adsets' && qs.fields.includes('regional_regulation_identities')) {
      return qs.after ? { data: [pair('s2', '1001', '2001'), pair('s3', '1001', '2002')] }
        : { data: [pair('s1', '1001', '2001')], paging: {
          next: 'https://graph.facebook.com/v21.0/act_123/adsets?fields=id,regional_regulation_identities&after=next',
        } };
    }
    if (['1001', '2001', '2002'].includes(p)) return { id: p, name: p === '1001' ? 'Phung Thi Hue' : '付款方 ' + p };
    if (p === 'act_123') return { name: 'accface.us', business: { id: '9000' } };
    if (p === 'me') return { name: 'Beatriz Alexandra Fuentes Calderon' };
    return { data: [] };
  });
  const out = await invoke({ type: 'advertisers', actId: 'act_123' });
  const full = out.candidates.filter((c) => c.beneficiary && c.payer);
  assert.deepEqual(full.map((c) => [c.beneficiary, c.payer, c.count]), [
    ['1001', '2001', 2], ['1001', '2002', 1],
  ]);
  assert.equal(full[0].beneficiaryName, 'Phung Thi Hue');
  /* 单边候选单独列：只填广告主是常态，付款方留空不拿广告主顶替 */
  assert.deepEqual(out.candidates.filter((c) => !c.payer).map((c) => [c.beneficiary, c.payer, c.count]),
    [['1001', '', 3]]);
  /* 只有付款方没有广告主的组合不再当候选（Meta 只认已验证广告主），只在 debug 里留一句 */
  assert.deepEqual(out.candidates.filter((c) => !c.beneficiary).map((c) => [c.beneficiary, c.payer, c.count]), []);
  assert.ok(out.debug.some((d) => /只配了付款方/.test(d)));
  assert.ok(out.candidates.every((c) => c.payer !== c.beneficiary));
});

test('广告主与付款方写成同一个 ID 时归一成「只填广告主」，下拉里不出现重复项', async () => {
  const invoke = content(async ({ path: p, qs }) => {
    if (p === 'act_123/adsets' && qs.fields.includes('regional_regulation_identities')) {
      return { data: [pair('s1', '3789', '3789'), pair('s2', '3789', '3789'), pair('s3', '3789', '')] };
    }
    if (p === '3789') return { id: '3789', name: 'Same Id Entity' };
    if (p === 'act_123') return { name: 'accface.us', business: { id: '9000' } };
    if (p === 'me') return { name: 'me' };
    return { data: [] };
  });
  const out = await invoke({ type: 'advertisers', actId: 'act_123' });
  assert.equal(out.candidates.length, 1);
  /* 三行各贡献一次「完整组合」+ 一次「仅广告主」，其中 s3 没有付款方只算一次 → 5 */
  assert.deepEqual([out.candidates[0].beneficiary, out.candidates[0].payer, out.candidates[0].count],
    ['3789', '', 5]);
});

test('真正建组的请求仍携带原始广告主及付款方 ID', async () => {
  const requests = [];
  const invoke = content(async (msg) => { requests.push(msg); return { id: '999' }; });
  await invoke({ type: 'rebuildCampaign', actId: '123', campaign: {
    name: 'C', adsets: [{ name: 'S', beneficiary: '1001', payer: '2002', ads: [] }],
  } });
  const request = requests.find((msg) => msg.path === 'act_123/adsets' && msg.method === 'POST');
  assert.deepEqual(JSON.parse(request.body.regional_regulation_identities), {
    universal_beneficiary: '1001', universal_payer: '2002',
  });
});

test('公示填写名称时在创建系列前报错，不留下空系列', async () => {
  const requests = [];
  const invoke = content(async (msg) => { requests.push(msg); return { id: '999' }; });
  const response = await invoke({ type: 'rebuildCampaign', actId: '123', expectError: true, campaign: {
    name: 'C', adsets: [{ name: 'S', beneficiary: 'Phung Thi Hue', payer: 'Phung Thi Hue', ads: [] }],
  } });
  assert.equal(response.ok, false);
  assert.match(response.error, /数字 ID/);
  assert.equal(requests.filter((msg) => msg.method === 'POST').length, 0);
});

test('公示接口失败时明确返回错误，不伪装成无历史', async () => {
  const invoke = content(async () => ({ error: { code: 100, message: 'Permission denied' } }));
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.deepEqual(out.candidates, []);
  assert.match(out.error, /Permission denied/);
});

test('相同广告组跨页重复不累加出现次数', async () => {
  const invoke = content(async ({ path: p }) => p === 'act_123/adsets'
    ? { data: [pair('same', '1001', '2001'), pair('same', '1001', '2001')] }
    : { id: p, name: 'display' });
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.equal(out.candidates[0].count, 1);
});

test('没有公示数据时不把账户名、BM 名、用户名伪装成广告主', async () => {
  const invoke = content(async ({ path: p }) => {
    if (p === 'act_123') return { name: 'accface.us', business: { id: '9000' } };
    if (p === '9000') return { name: 'Business Name' };
    if (p === 'me') return { name: 'Beatriz Alexandra Fuentes Calderon' };
    return { data: [] };
  });
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.deepEqual(out.candidates, []);
});

test('名称接口无权限时保留 ID，不把错误或对象当成名称', async () => {
  const invoke = content(async ({ path: p, qs }) => {
    if (p === 'act_123/adsets' && qs.fields.includes('regional_regulation_identities')) return { data: [pair('s1', '1001', '2001')] };
    return { error: { code: 100, message: 'Object unavailable' } };
  });
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.deepEqual(out.candidates.filter((c) => c.beneficiary && c.payer).map((c) => [c.beneficiary, c.payer]), [['1001', '2001']]);
  assert.equal(out.candidates[0].beneficiaryName, '');
});

test('名称和超范围数字被拒，但缺付款方作为「只填广告主」候选保留', async () => {
  const invoke = content(async ({ path: p, qs }) => {
    if (p === 'act_123/adsets' && qs.fields.includes('regional_regulation_identities')) return {
      data: [pair('s1', '账户名', '账户名'), pair('s2', '1001', ''), pair('s3', 99999999999999999, '不合法付款方')],
    };
    return { data: [] };
  });
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.deepEqual(out.candidates.map((c) => [c.beneficiary, c.payer]), [['1001', '']]);
  assert.equal(out.candidates[0].source, '仅广告主');
});

test('账户默认公示排在历史组合前，并作为首选候选', async () => {
  const invoke = content(async ({ path: p, qs }) => {
    if (p === 'act_123' && qs.fields.includes('default_dsa_beneficiary')) {
      return { id: 'act_123', name: 'accface.us', default_dsa_beneficiary: '7001', default_dsa_payor: '7002' };
    }
    if (p === 'act_123/adsets' && qs.fields.includes('regional_regulation_identities')) {
      return { data: [pair('s1', '1001', '2001')] };
    }
    return { data: [] };
  });
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.deepEqual(out.candidates[0] && [out.candidates[0].beneficiary, out.candidates[0].payer], ['7001', '7002']);
  assert.equal(out.candidates[0].rank, 0);
  assert.match(out.candidates[0].source, /账户默认公示/);
  assert.ok(out.sources.includes('账户默认公示'));
  assert.ok(out.sources.includes('该户广告组已配置'));
});

test('账户默认公示只存名称时不当 ID 提交，转而提示手填', async () => {
  const invoke = content(async ({ path: p, qs }) => {
    if (p === 'act_123' && qs.fields.includes('default_dsa_beneficiary')) {
      return { id: 'act_123', name: 'accface.us', default_dsa_beneficiary: '某公司', default_dsa_payor: '某公司' };
    }
    return { data: [] };
  });
  const out = await invoke({ type: 'advertisers', actId: '123' });
  assert.deepEqual(out.candidates, []);
  assert.match(out.hints.join(' '), /某公司/);
});

test('只填广告主时按同一实体补上付款方（否则通用监管地区整组 3858636）', async () => {
  /* 2026-11-29 实测 act_900000000000021：
       只发 universal_beneficiary              → 400 · 100 · 3858636「请提供已验证的付费方」
       beneficiary + payer 填同一个已验证实体 → 200 建成
     所以只填广告主时必须补齐，而不是像以前那样只发一半、整批广告组全挂在这一步。 */
  const requests = [];
  const invoke = content(async (msg) => { requests.push(msg); return { id: '999' }; });
  await invoke({ type: 'rebuildCampaign', actId: '123', campaign: {
    name: 'C', adsets: [{ name: 'S', beneficiary: '1001', payer: '', ads: [] }],
  } });
  const request = requests.find((msg) => msg.path === 'act_123/adsets' && msg.method === 'POST');
  assert.deepEqual(JSON.parse(request.body.regional_regulation_identities),
    { universal_beneficiary: '1001', universal_payer: '1001' });
});

test('只填付款方时只提交 universal_payer', async () => {
  const requests = [];
  const invoke = content(async (msg) => { requests.push(msg); return { id: '999' }; });
  await invoke({ type: 'rebuildCampaign', actId: '123', campaign: {
    name: 'C', adsets: [{ name: 'S', beneficiary: '', payer: '2001', ads: [] }],
  } });
  const request = requests.find((msg) => msg.path === 'act_123/adsets' && msg.method === 'POST');
  assert.deepEqual(JSON.parse(request.body.regional_regulation_identities), { universal_payer: '2001' });
});

test('声明区域类别时按类别写键，不写 universal', async () => {
  const requests = [];
  const invoke = content(async (msg) => { requests.push(msg); return { id: '999' }; });
  await invoke({ type: 'rebuildCampaign', actId: '123', campaign: {
    name: 'C', adsets: [{
      name: 'S', beneficiary: '1001', payer: '', regionalCategories: ['TAIWAN_FINSERV', 'TAIWAN_UNIVERSAL'], ads: [],
    }],
  } });
  const request = requests.find((msg) => msg.path === 'act_123/adsets' && msg.method === 'POST');
  assert.deepEqual(JSON.parse(request.body.regional_regulation_identities), {
    taiwan_finserv_beneficiary: '1001', taiwan_finserv_payer: '1001',
    taiwan_universal_beneficiary: '1001', taiwan_universal_payer: '1001',
  });
});

test('两个都不填时不提交公示字段', async () => {
  const requests = [];
  const invoke = content(async (msg) => { requests.push(msg); return { id: '999' }; });
  await invoke({ type: 'rebuildCampaign', actId: '123', campaign: {
    name: 'C', adsets: [{ name: 'S', beneficiary: '', payer: '', ads: [] }],
  } });
  const request = requests.find((msg) => msg.path === 'act_123/adsets' && msg.method === 'POST');
  assert.equal(request.body.regional_regulation_identities, undefined);
});

class Element {
  constructor() { this.value = ''; this.children = []; this.events = {}; this.dataset = {}; this.style = {}; this.classList = { add() {}, remove() {}, toggle() {} }; }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return this.text || ''; }
  appendChild(child) { this.children.push(child); return child; }
  addEventListener(type, fn) { this.events[type] = fn; }
  get selectedOptions() { return this.children.filter((c) => c.value === this.value); }
}

function popup(respond) {
  const elements = new Map();
  const storage = {};
  const get = (id) => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const sent = [];
  const ctx = vm.createContext({
    console, URL, URLSearchParams, TextEncoder, crypto: webcrypto, setTimeout, confirm: () => true,
    document: { getElementById: get, createElement: () => new Element(), querySelectorAll: () => [] },
    chrome: {
      storage: { local: {
        get: async (key) => ({ [key]: structuredClone(storage[key]) }),
        set: async (values) => { Object.assign(storage, structuredClone(values)); },
      } },
      runtime: { getManifest: () => ({ version: '2.2.5' }), onMessage: { addListener() {}, removeListener() {} } },
      tabs: {
        query: async () => [{ id: 1 }],
        sendMessage: async (id, msg) => {
          sent.push(msg);
          if (msg.type === 'beginRebuild') { storage['m06.rebuild'] = structuredClone(msg.base); return { ok: true, result: { saved: structuredClone(msg.base) } }; }
          const result = await respond(msg);
          // 本测试只观察提交的公示参数；执行体的存档由 CDP 续建测试覆盖。
          if (msg.type === 'rebuildCampaign') result.runId = storage['m06.rebuild']?.runId;
          return { ok: true, result };
        },
      },
    },
  });
  ctx.window = ctx;
  vm.runInContext(read('06/plan.js'), ctx);
  // 暴露闭包中的真实流程；不替换业务函数，不在生产代码加入测试接口。
  const boot = /  bind\(\);\s+loadIgnored\(\);\s+refresh\(\);/;
  assert.match(read('06/popup.js'), boot);
  vm.runInContext(read('06/popup.js').replace(boot, `
    globalThis.ui = { loadAdvertisers, startRebuild, refresh,
      busy() { return advBusy; },
      setAct(v) { currentAct = v; syncCurrentAct(); },
      setImport(v) { importInfo = v; importPlan = window.FBImportPlan.buildPlan(v, {}); }
    }; bind();
  `), ctx);
  ctx.ui.setAct('123');
  return { ui: ctx.ui, get, sent };
}

const candidates = [
  { beneficiary: '1001', payer: '2001', beneficiaryName: 'Phung Thi Hue', payerName: '付款方 A', count: 2, source: '历史公示' },
  { beneficiary: '1001', payer: '2002', beneficiaryName: 'Phung Thi Hue', payerName: '付款方 B', count: 1, source: '历史公示' },
];

test('开始重建遇到多组历史公示时不擅自选择第一组', async () => {
  const { ui, get } = popup(async msg => msg.type === 'advertisers'
    ? { result: { candidates, sources: ['历史公示'], debug: [] } }
    : msg.type === 'ping' ? { act: '123' } : {});
  ui.setImport({ headers: ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language', 'Body', 'Video ID'],
    rows: [['C', 'S', 'A', 'Vietnamese', 'body', 'v:1234567']] });
  get('pageId').value = '1234567';
  await ui.startRebuild();
  assert.equal(get('beneficiary').value, '');
  assert.match(get('advHint').textContent, /选择/);
});

test('同名广告主的不同付款方候选都能选，且付款方一起提交（某些地区必须两个都给）', async () => {
  const { ui, get, sent } = popup(async (msg) => msg.type === 'advertisers'
    ? { result: { candidates, sources: ['历史公示'], debug: [] } }
    : { result: { campaign: { id: 'c1' }, ads: [] } });
  await ui.loadAdvertisers();
  const options = get('advSel').children.filter((o) => o.value);
  assert.equal(options.length, 2);
  assert.notEqual(options[0].value, options[1].value);
  get('advSel').value = options[1].value;
  get('advSel').events.change.call(get('advSel'));
  assert.equal(get('beneficiary').value, '1001');
  /* 2.7.39 起付款方跟着候选一起回来：界面上仍然不单独露这个输入框，
     但「适用通用监管」的地区（巴西等）建广告组必须同时给广告主和付费方，
     一律清空等于每次都退回被 3858636 拒的那一步。 */
  assert.equal(get('payer').value, '2002');
  ui.setImport({ headers: ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Default Language', 'Body', 'Video ID'], rows: [['C', 'S', 'A', 'Vietnamese', 'body', 'v:1234567']] });
  get('pageId').value = '1234567';
  await ui.startRebuild();
  const set = sent.find((m) => m.type === 'rebuildCampaign').campaign.adsets[0];
  assert.equal(set.beneficiary, '1001');
  assert.equal(set.payer, '2002');
});

test('读取未完成就切户，不会把刷新状态永久锁住', async () => {
  let finish;
  const { ui } = popup(async (msg) => msg.type === 'advertisers'
    ? new Promise((resolve) => { finish = resolve; }) : {});
  const pending = ui.loadAdvertisers();
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  ui.setAct('456');
  finish({ result: { candidates: [], debug: [] } });
  await pending;
  assert.equal(ui.busy(), false);
});

test('扫描被截断时，即使只发现一组也不自动替用户选择', async () => {
  const { ui, get } = popup(async () => ({ result: { candidates: [candidates[0]], partial: true, debug: [] } }));
  await ui.loadAdvertisers();
  assert.equal(get('advSel').value, '');
  assert.equal(get('beneficiary').value, '');
});

test('多个候选不默认选第一个，同户刷新保留手填信息', async () => {
  const { ui, get } = popup(async () => ({ result: { candidates, sources: [], debug: [] } }));
  await ui.loadAdvertisers();
  assert.equal(get('advSel').value, '');
  assert.equal(get('beneficiary').value, '');
  get('beneficiary').value = '3001';
  get('payer').value = '4001';
  await ui.loadAdvertisers();
  assert.equal(get('beneficiary').value, '3001');
  assert.equal(get('payer').value, '4001');
});

test('切换目标户清理旧户 ID，旧请求迟到不污染新户', async () => {
  let finish;
  const { ui, get } = popup(async (msg) => {
    if (msg.type === 'advertisers' && msg.actId === 'act_123') return new Promise((resolve) => { finish = resolve; });
    return { result: { candidates: [], debug: [] } };
  });
  const pending = ui.loadAdvertisers();
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  get('beneficiary').value = '1001';
  get('payer').value = '2001';
  ui.setAct('456');
  await ui.loadAdvertisers();
  finish({ result: { candidates: [candidates[0]], sources: [], debug: [] } });
  await pending;
  assert.equal(get('beneficiary').value, '');
  assert.equal(get('payer').value, '');
  assert.equal(get('advSel').children.filter((o) => o.value).length, 0);
});
