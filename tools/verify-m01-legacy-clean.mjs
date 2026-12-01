// Independent integration acceptance. No business function is replaced or stubbed.
// Only browser DOM/UI/storage are simulated; the entire workbench executes in VM.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length && !(args.length === 2 && args[0] === '--legacy')) {
  console.error('Usage: node tools/verify-m01-legacy-clean.mjs [--legacy PATH]');
  process.exit(1);
}
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
let passed = 0, failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.error('FAILED ' + name + '\n' + (e.stack || e)); }
}

function element() {
  return {
    value: '', checked: false, disabled: false, textContent: '', innerHTML: '',
    dataset: {}, style: {}, children: [], options: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(child) { this.children.push(child); this.options.push(child); return child; },
    append(...children) { children.forEach(x => this.appendChild(x)); },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}, setAttribute() {}, removeAttribute() {},
    focus() {}, remove() {}, scrollIntoView() {}
  };
}

function harness() {
  const nodes = new Map(), storage = new Map();
  const node = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const document = {
    getElementById: node, createElement: element, createDocumentFragment: element,
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}, body: element()
  };
  const ctx = vm.createContext({
    console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, Blob,
    URL, setTimeout, clearTimeout, document,
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    UI: {
      h(tag, attrs = {}, children = []) {
        const el = element(); Object.assign(el, attrs);
        children.filter(Boolean).forEach(c => el.appendChild(c)); return el;
      },
      fmt: { num: String, bytes: String }, toast() {}
    }
  });
  ctx.window = ctx;
  const engineFiles = read('01/lib/engine/index.txt').split(/\r?\n/)
    .map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  for (const f of engineFiles) vm.runInContext(read('01/lib/engine/' + f), ctx, { filename: f });
  const originalFunctions = new Map(Object.entries(ctx.FBAdCleaner).filter(([, v]) => typeof v === 'function'));
  let source = read('01/workbench.js');
  const end = source.lastIndexOf('})();');
  assert.ok(end >= 0, 'workbench closure terminator missing');
  // Append exports only. Do not extract, rewrite, or replace any business/UI function.
  source = source.slice(0, end) + `
    window.__acceptance = { state: state, els: els, computePlan: computePlan,
      applyConfig: applyConfig, epoch: CONFIG_EPOCH };
  ` + source.slice(end);
  vm.runInContext(source, ctx, { filename: '01/workbench.js' });
  const api = ctx.__acceptance;
  // Populate the same element registry init() would populate, without booting file UI.
  const ids = read('01/workbench.js').match(/function init\(\)\s*\{\s*\[([\s\S]*?)\]\.forEach/);
  assert.ok(ids, 'init element registry missing');
  for (const m of ids[1].matchAll(/'([^']+)'/g)) api.els[m[1]] = node(m[1]);
  api.els.outFormat.value = 'xlsx'; api.els.outName.value = 'acceptance';
  api.els.mediaMap.value = ''; api.els.mediaPool.value = '';
  const load = (headers, rows, selection = rows.map((_, i) => i)) => {
    api.state.headers = headers.slice(); api.state.rows = rows.map(r => r.slice());
    api.state.selected = new Set(selection);
  };
  const plan = () => {
    const result = api.computePlan(); assert.ok(result, 'computePlan returned null');
    for (const [name, fn] of originalFunctions) assert.equal(ctx.FBAdCleaner[name], fn, name + ' was replaced');
    return plain(result);
  };
  return { ...api, E: ctx.FBAdCleaner, load, plan };
}

const H = [
  'Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID', 'Ad ID',
  'Title', 'Body', 'Link Description', 'Link', 'Call to Action',
  'Custom Audiences', 'Excluded Custom Audiences', 'Flexible Inclusions',
  'Link Object ID', 'Campaign Page ID', 'Conversion Tracking Pixels',
  'Optimized Conversion Tracking Pixels', 'Optimized Event', 'Instagram Account ID',
  'Image Hash', 'Image Crops', 'Image File Name', 'Video ID', 'Video Thumbnail URL',
  'Dynamic Creative Ad Format', 'Additional Video 2 ID', 'Additional Body 2',
  'Additional Video 2 Thumbnail URL', 'Default Language', 'Additional Language 1',
  'Additional Title 1', 'Additional Body 1', 'Additional Link 1',
  'Product Set ID', 'Catalog ID', 'Product Catalog ID', 'Template URL', 'Beneficiary', 'Payer'
];
function row(overrides = {}) {
  const values = {
    'Campaign Name': 'C', 'Ad Set Name': 'S', 'Ad Name': 'A',
    'Campaign ID': '100', 'Ad Set ID': '200', 'Ad ID': '300',
    Title: '原始标题 & <tag> 😀', Body: '第一行\n第二行,"原文"',
    'Link Description': '说明原文', Link: 'https://example.test/a?x=1&y=2',
    'Call to Action': 'PLAY_GAME', 'Custom Audiences': 'aud-old',
    'Excluded Custom Audiences': 'exclude-old', 'Flexible Inclusions': '{"audiences":[1]}',
    'Link Object ID': 'o:page-old', 'Campaign Page ID': 'page-old',
    'Conversion Tracking Pixels': 'tp:pixel-old',
    'Optimized Conversion Tracking Pixels': 'tp:optimized-old', 'Optimized Event': 'PURCHASE',
    'Instagram Account ID': 'ig-old', 'Image Hash': 'hash-old', 'Image Crops': '{"crop":[1,2]}',
    'Image File Name': '图片.png', 'Video ID': '123456789012345',
    'Video Thumbnail URL': 'https://example.test/thumb.jpg',
    'Dynamic Creative Ad Format': 'Single Video', 'Additional Video 2 ID': '223456789012345',
    'Additional Body 2': '第2素材的原始正文',
    'Additional Video 2 Thumbnail URL': 'https://example.test/thumb2.jpg',
    Beneficiary: '原受益人', Payer: '原付款人', ...overrides
  };
  return H.map(h => values[h] ?? '');
}
function mixed() {
  return [row(), row({ 'Ad ID': '301', 'Default Language': 'English',
    'Additional Language 1': 'Portuguese', 'Additional Title 1': 'Título',
    'Additional Body 1': 'Texto original', 'Additional Link 1': 'https://example.test/pt' }),
  row({ 'Ad Set ID': '201', 'Ad ID': '302', 'Product Set ID': 'P1', 'Catalog ID': 'CAT1',
    'Product Catalog ID': 'PC1', 'Template URL': 'https://example.test/{product.id}' }),
  row({ 'Campaign ID': '101', 'Ad Set ID': '202', 'Ad ID': '303',
    'Product Set ID': 'P2', 'Catalog ID': 'CAT2' })];
}
function expected(rows) {
  const out = rows.map(r => r.slice());
  for (const r of out) for (const col of ['Campaign ID', 'Ad Set ID', 'Ad ID']) r[H.indexOf(col)] = '';
  if (out.length === 4) {
    out[1][2] = 'A（2）'; out[2][1] = 'S（2）'; out[3][0] = 'C（2）';
  }
  return out;
}
function checkCells(plan, headers, wanted) {
  assert.equal(plan.rows.length, wanted.length, 'row count');
  headers.forEach((h, ci) => {
    const at = plan.headers.indexOf(h); assert.ok(at >= 0, 'missing column ' + h);
    wanted.forEach((r, ri) => assert.equal(plan.rows[ri][at], r[ci], `row ${ri + 1}, ${h}`));
  });
}
function defaults(t) {
  for (const [k, v] of Object.entries({ cleanDefault: false, cleanMedia: false,
    unique: true, keepName: false, productSet: false, catalogMode: 'auto' })) {
    assert.equal(t.state.opts[k], v, 'default ' + k);
  }
}
const cell = (p, ri, name) => p.rows[ri][p.headers.indexOf(name)];

await test('initial defaults and mixed plain/multilingual/catalog per-cell preservation', () => {
  const t = harness(), rows = mixed(); defaults(t); t.load(H, rows);
  const before = plain(t.state.rows), p = t.plan();
  checkCells(p, H, expected(rows)); assert.deepEqual(plain(t.state.rows), before, 'input mutated');
  assert.deepEqual(p.headers, [...H, 'FB Path Key']);
  assert.equal(new Set(p.rows.map(r => r.at(-1))).size, rows.length);
  assert.ok(p.renamed.some(r => r.level === 'campaign'));
  assert.ok(p.renamed.some(r => r.level === 'adset'));
  assert.ok(p.renamed.some(r => r.level === 'ad'));
});

for (const epoch of [undefined, 0, 7]) await test('applyConfig old epoch ' + String(epoch) + ' migrates and recomputes real plan', () => {
  const t = harness(), rows = mixed(); t.load(H, rows);
  t.applyConfig({ ...(epoch === undefined ? {} : { epoch }),
    opts: { cleanDefault: true, cleanMedia: true, cleanOptional: true, unique: false,
      keepName: true, productSet: true, catalogMode: 'drop' }, adv: { mediaRefs: 'clear' } });
  defaults(t); assert.equal(t.state.opts.cleanOptional, false); assert.equal(t.state.adv.mediaRefs, 'auto');
  assert.ok(t.state.result, 'applyConfig must recompute');
  checkCells(plain(t.state.result), H, expected(rows));
});

await test('sparse catalog mixed table keeps every original cell', () => {
  const t = harness();
  const rows = Array.from({ length: 12 }, (_, i) => row({ 'Campaign Name': 'C' + i,
    'Campaign ID': String(100 + i), 'Ad Set ID': String(200 + i), 'Ad ID': String(300 + i),
    ...(i === 11 ? { 'Product Set ID': 'SPARSE', 'Catalog ID': 'CAT' } : {}) }));
  t.load(H, rows); checkCells(t.plan(), H, expected(rows));
});

await test('real XLSX build/parse roundtrip and reprocessing', async () => {
  const t = harness(); t.load(H, mixed()); const p = t.plan();
  const bytes = t.E.buildXlsx(p.headers, p.rows);
  assert.ok(bytes.length > 100); const parsed = plain(await t.E.parseXlsx(bytes));
  assert.deepEqual(parsed, { headers: p.headers, rows: p.rows });
  t.load(parsed.headers, parsed.rows); checkCells(t.plan(), p.headers, p.rows);
});

await test('explicit classification switches clear account/media/optional/catalog groups', () => {
  for (const [option, group] of [['cleanDefault', 'account'], ['cleanMedia', 'media'],
    ['cleanOptional', 'optional'], ['catalogMode', 'catalog']]) {
    const t = harness(), rows = mixed(); t.load(H, rows);
    t.state.opts[option] = option === 'catalogMode' ? 'drop' : true;
    const cls = t.E.classifyColumns(H);
    const columns = group === 'account' ? cls.defaultClean.filter(c => !cls.media.includes(c)) : cls[group];
    assert.ok(columns.length, 'empty classification ' + group);
    assert.ok(columns.some(c => rows.some(r => r[H.indexOf(c)])), 'no nonempty fixture in ' + group);
    const want = expected(rows);
    for (const c of columns) for (const r of want) r[H.indexOf(c)] = '';
    checkCells(t.plan(), H, want);
  }
});

await test('existing PathKey survives all-ID-empty processing and second-row-only selection', () => {
  const t = harness(), headers = [...H, 'FB Path Key'];
  const rows = [0, 1].map(i => [...row({ 'Campaign ID': '', 'Ad Set ID': '', 'Ad ID': '' }), `original/${i}`]);
  t.load(headers, rows); let p = t.plan();
  assert.deepEqual(p.rows.map(r => r.at(-1)), ['original/0', 'original/1']);
  t.load(p.headers, p.rows, [1]); p = t.plan(); assert.equal(p.rows[0].at(-1), 'original/1');
});

for (const reverse of [false, true]) await test('PathKey reserves existing fallback keys, existing row ' + (reverse ? 'last' : 'first'), () => {
  const t = harness(), headers = [...H, 'FB Path Key'];
  const rows = ['C/S/A#1', ''].map(key => [...row({ 'Campaign ID': '', 'Ad Set ID': '', 'Ad ID': '' }), key]);
  if (reverse) rows.reverse(); t.load(headers, rows); const p = t.plan();
  assert.equal(p.rows[reverse ? 1 : 0].at(-1), 'C/S/A#1');
  assert.ok(p.rows[reverse ? 0 : 1].at(-1));
  assert.equal(new Set(p.rows.map(r => r.at(-1))).size, 2);
});

for (const usePath of [false, true]) await test('explicit productSet with unique=false isolates ' + (usePath ? 'existing paths' : 'original IDs'), () => {
  const t = harness(), headers = usePath ? [...H, 'FB Path Key'] : H;
  const rows = [row({ 'Product Set ID': 'P1' }), row({ 'Campaign ID': '101',
    'Ad Set ID': '201', 'Ad ID': '301', 'Product Set ID': 'P2' })];
  if (usePath) rows.forEach((r, i) => { r[3] = r[4] = r[5] = ''; r.push(`original/${i}/ad`); });
  t.load(headers, rows); t.state.opts.productSet = true; t.state.opts.unique = false;
  const p = t.plan(); assert.deepEqual(p.rows.map(r => r[H.indexOf('Product Set ID')]), ['P1', 'P2']);
  checkCells(p, H, rows.map(r => r.slice(0, H.length).map((v, ci) => ci >= 3 && ci <= 5 ? '' : v)));
});

await test('cleanDefault keeps mapped account cells only, including comma multivalues', () => {
  const t = harness(), rows = [row(), row({ 'Ad ID': '301', 'Link Object ID': 'o:unmapped',
    'Custom Audiences': 'aud-unmapped', 'Conversion Tracking Pixels': 'tp:unmapped' })];
  rows[0][H.indexOf('Conversion Tracking Pixels')] = ' tp:pixel-old ,tp:stale,tp:second';
  t.load(H, rows); t.state.opts.cleanDefault = true;
  t.els.mediaMap.value = ['o:page-old,o:page-target', 'aud-old,aud-target',
    'tp:pixel-old,tp:target', 'tp:second,tp:second-target', 'PURCHASE,LEAD'].join('\n');
  const p = t.plan();
  assert.equal(cell(p, 0, 'Link Object ID'), 'o:page-target');
  assert.equal(cell(p, 1, 'Link Object ID'), '');
  assert.equal(cell(p, 0, 'Custom Audiences'), 'aud-target');
  assert.equal(cell(p, 1, 'Custom Audiences'), '');
  assert.deepEqual(cell(p, 0, 'Conversion Tracking Pixels').split(',').map(s => s.trim()), ['tp:target', 'tp:second-target']);
  assert.equal(cell(p, 1, 'Conversion Tracking Pixels'), '');
  for (let i = 0; i < 2; i++) assert.equal(cell(p, i, 'Optimized Event'), 'LEAD');
  for (const name of ['Campaign Page ID', 'Optimized Conversion Tracking Pixels', 'Excluded Custom Audiences']) {
    assert.equal(cell(p, 0, name), '', 'unmapped ' + name);
  }
  assert.equal(cell(p, 0, 'Image Hash'), 'hash-old');
});

await test('explicit media clear retains mapping conflict diagnostic without restoring material', () => {
  const t = harness(); t.load(H, [row()]); t.state.opts.cleanMedia = true;
  t.els.mediaMap.value = 'hash-old,hash-target'; const p = t.plan();
  assert.equal(cell(p, 0, 'Image Hash'), ''); assert.equal(cell(p, 0, 'Video ID'), '');
  assert.ok(p.issues.some(i => i.level === 'error' && /映射/.test(i.message) && /清空素材/.test(i.message)), 'mapping/clear conflict missing');
});

await test('cleanMedia=true with mediaRefs=keep preserves full media group and Additional Body 2', () => {
  const t = harness(), rows = [row()]; t.load(H, rows);
  t.state.opts.cleanMedia = true; t.state.adv.mediaRefs = 'keep';
  const p = t.plan(); checkCells(p, H, expected(rows));
  for (const name of ['Video ID', 'Additional Video 2 ID', 'Additional Body 2', 'Dynamic Creative Ad Format']) {
    assert.equal(cell(p, 0, name), rows[0][H.indexOf(name)], name);
  }
});

if (args[0] === '--legacy') await test('legacy cleaner default chain strict per-cell comparison', () => {
  const old = vm.createContext({ TextEncoder, TextDecoder, Uint8Array, console });
  vm.runInContext(fs.readFileSync(path.join(args[1], 'lib/cleaner.js'), 'utf8'), old, { filename: 'legacy/lib/cleaner.js' });
  const C = old.FBAdCleaner, rows = mixed();
  const uniq = C.ensureUniqueAdNames(H, rows, { suffix: 'paren' });
  const advanced = C.applyAdvanced(H, uniq.rows, {});
  const linked = C.replaceLinks(H, advanced.rows, []);
  const map = C.buildCleanMap(H, { cleanDefault: false, cleanOptional: false });
  const set = C.cleanColumns(H, map);
  const legacyRows = plain(linked.rows.map(r => C.cleanRow(r, set)));
  const t = harness(); t.load(H, rows); checkCells(t.plan(), H, legacyRows);
  assert.deepEqual(legacyRows, expected(rows), 'legacy chain fixture expectation');
});

if (failed) { console.error(`FAILED ${failed}/${passed + failed} tests; ${passed} PASS`); process.exitCode = 1; }
else console.log(`ALL TESTS PASSED (${passed})`);
