// Media randomization opt-in acceptance: real workbench + real engine, no business stubs.
// Optional --overlay PATH reads pre-change files from PATH and remaining files from ROOT.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length && !(args.length === 2 && args[0] === '--overlay')) {
  console.error('Usage: node tools/verify-m01-media-toggle.mjs [--overlay PATH]');
  process.exit(1);
}
const overlay = args[0] === '--overlay' ? path.resolve(args[1]) : '';
const read = rel => fs.readFileSync(overlay && fs.existsSync(path.join(overlay, rel))
  ? path.join(overlay, rel) : path.join(ROOT, rel), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
let passed = 0, failed = 0, serial = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAILED ' + name + '\n' + (error.stack || error)); }
}
function element() {
  return {
    value: '', checked: false, disabled: false, textContent: '', innerHTML: '',
    type: '', dataset: {}, style: {}, children: [], options: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(child) { this.children.push(child); this.options.push(child); return child; },
    append(...children) { children.forEach(c => this.appendChild(c)); },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}, setAttribute() {}, removeAttribute() {},
    focus() {}, remove() {}, scrollIntoView() {}
  };
}
function harness() {
  const nodes = new Map(), storage = new Map(), id = ++serial;
  const node = name => { if (!nodes.has(name)) nodes.set(name, element()); return nodes.get(name); };
  const document = {
    getElementById: node, createElement: element, createDocumentFragment: element,
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}, body: element()
  };
  const ctx = vm.createContext({
    console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, Blob,
    URL, setTimeout, clearTimeout, document,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, val) => storage.set(key, String(val)) },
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
  for (const file of engineFiles) vm.runInContext(read('01/lib/engine/' + file), ctx,
    { filename: `media-toggle-${id}/${file}` });
  const original = new Map(Object.entries(ctx.FBAdCleaner).filter(([, value]) => typeof value === 'function'));
  let source = read('01/workbench.js');
  const end = source.lastIndexOf('})();');
  assert.ok(end >= 0, 'workbench closure missing');
  // Export closure members only. All original statements/functions execute unchanged.
  source = source.slice(0, end) + `
    window.__mediaToggleTest = { state, els, computePlan, currentConfig, applyConfig,
      currentMediaPool, epoch: CONFIG_EPOCH };
  ` + source.slice(end);
  vm.runInContext(source, ctx, { filename: `media-toggle-${id}/workbench.js` });
  const api = ctx.__mediaToggleTest;
  const ids = read('01/workbench.js').match(/function init\(\)\s*\{\s*\[([\s\S]*?)\]\.forEach/);
  assert.ok(ids, 'init registry missing');
  for (const match of ids[1].matchAll(/'([^']+)'/g)) api.els[match[1]] = node(match[1]);
  // Real HTML's data-adv controls are exposed to real syncControls(). No UI function is replaced.
  const advControls = [...read('01/workbench.html').matchAll(/<(?:input|select|textarea)\b([^>]*\bdata-adv="([^"]+)"[^>]*)>/g)]
    .map(match => {
      const el = element(); el.dataset.adv = match[2];
      el.type = /\btype="checkbox"/.test(match[1]) ? 'checkbox' : '';
      return el;
    });
  api.els.advBody.querySelectorAll = selector => selector === '[data-adv]' ? advControls : [];
  api.els.outFormat.value = 'xlsx'; api.els.outName.value = 'synthetic-media-toggle';
  api.els.mediaMap.value = ''; api.els.mediaPool.value = '';
  api.state.mediaSeed = 'media-toggle-stable';
  const load = (headers, rows, selected = rows.map((_, i) => i)) => {
    api.state.headers = headers.slice(); api.state.rows = rows.map(row => row.slice());
    api.state.selected = new Set(selected);
  };
  const plan = () => {
    const result = api.computePlan(); assert.ok(result, 'computePlan returned null');
    for (const [name, fn] of original) assert.equal(ctx.FBAdCleaner[name], fn, 'business function replaced: ' + name);
    return plain(result);
  };
  return { ...api, E: ctx.FBAdCleaner, load, plan, advControls };
}

const H = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Campaign ID', 'Ad Set ID', 'Ad ID',
  'Default Language', 'Additional Language 1', 'Additional Language 3',
  'Video ID', 'Video Thumbnail URL', 'Additional Video 1 ID', 'Additional Video 1 Thumbnail URL',
  'Additional Video 3 ID', 'Additional Video 3 Thumbnail URL',
  'Image Hash', 'Image File Name', 'Image Crops', 'Additional Image 1 Hash', 'Additional Image 1 File Name',
  'Product Set ID', 'Catalog ID', 'Product Catalog ID', 'Template URL', 'Title', 'Body'];
const MEDIA = H.filter(name => /(?:Video .*ID|Video ID|Thumbnail URL|Image Hash|Image File Name|Image Crops|Additional Image)/.test(name));
const VIDEOS = ['900001', '900002', '900003', '900004'];
const IMAGES = ['b'.repeat(32), 'c'.repeat(32)];
const POOL = [...VIDEOS, ...IMAGES].join('\n');
const value = (p, row, name) => p.rows[row][p.headers.indexOf(name)];
function row(index = 0, overrides = {}) {
  const values = {
    'Campaign Name': 'C' + index, 'Ad Set Name': 'S' + index, 'Ad Name': 'A' + index,
    'Campaign ID': 'c' + index, 'Ad Set ID': 's' + index, 'Ad ID': 'a' + index,
    'Default Language': 'English', 'Additional Language 1': 'French',
    'Video ID': String(100000 + index), 'Video Thumbnail URL': 'https://fixture.test/main-' + index,
    'Additional Video 1 ID': String(200000 + index), 'Additional Video 1 Thumbnail URL': 'https://fixture.test/extra-' + index,
    'Additional Video 3 ID': String(300000 + index), 'Additional Video 3 Thumbnail URL': 'https://fixture.test/sparse-' + index,
    Title: '原始标题', Body: '原始正文\n第二行', ...overrides
  };
  return H.map(name => values[name] ?? '');
}
function fixtures() {
  return [
    row(0, { 'Default Language': '', 'Additional Language 1': '' }),
    row(1, { 'Additional Language 1': '' }),
    row(2),
    row(3, { 'Additional Language 1': '  ', 'Additional Language 3': '' }),
    row(4, { 'Additional Language 1': '', 'Additional Language 3': 'Portuguese' }),
    row(5, { 'Default Language': '', 'Additional Language 1': 'French', 'Additional Language 3': 'Portuguese' }),
    row(6, { 'Additional Language 1': '', 'Product Set ID': 'p:catalog' }),
    row(7, { 'Product Catalog ID': 'catalog-with-languages' })
  ];
}
function assertMediaUnchanged(plan, source, rowIndex, sourceIndex = rowIndex) {
  for (const column of MEDIA) assert.equal(value(plan, rowIndex, column), source[sourceIndex][H.indexOf(column)], `row ${rowIndex}: ${column}`);
}
function assertChanged(plan, source, rowIndex, sourceIndex = rowIndex, slot = 0) {
  const id = slot ? `Additional Video ${slot} ID` : 'Video ID';
  const thumb = slot ? `Additional Video ${slot} Thumbnail URL` : 'Video Thumbnail URL';
  assert.ok(VIDEOS.includes(value(plan, rowIndex, id)), `row ${rowIndex}: random ID from pool`);
  assert.notEqual(value(plan, rowIndex, id), source[sourceIndex][H.indexOf(id)]);
  assert.equal(value(plan, rowIndex, thumb), '', 'old thumbnail removed for replaced material');
}
await test('HTML has one explicit unchecked mediaRandom checkbox', () => {
  const inputs = [...read('01/workbench.html').matchAll(/<input\b[^>]*>/g)]
    .filter(match => /\bid="mediaRandom"/.test(match[0]));
  assert.equal(inputs.length, 1);
  assert.match(inputs[0][0], /\btype="checkbox"/); assert.match(inputs[0][0], /\bdata-adv="mediaRandom"/);
  assert.doesNotMatch(inputs[0][0], /\schecked(?:\s|=|>)/);
});
await test('initial adv.mediaRandom is explicitly false', () => assert.equal(harness().state.adv.mediaRandom, false));
await test('nonempty pool defaults to original materials and covers for every ad type', () => {
  const t = harness(), rows = fixtures(); t.load(H, rows); t.els.mediaPool.value = POOL;
  const p = t.plan(); rows.forEach((_, i) => assertMediaUnchanged(p, rows, i)); assert.equal(p.mediaRandom, 0);
});
await test('plain table with no language columns preserves material by default', () => {
  const t = harness(), headers = ['Campaign Name', 'Ad Set Name', 'Ad Name', 'Video ID', 'Video Thumbnail URL'];
  const rows = [['C', 'S', 'A', '100001', 'https://fixture.test/plain']];
  t.load(headers, rows); t.els.mediaPool.value = POOL;
  const p = t.plan(); assert.equal(value(p, 0, 'Video ID'), '100001'); assert.equal(value(p, 0, 'Video Thumbnail URL'), rows[0][4]);
});
for (const [enabled, pool, wanted] of [[false, POOL, 0], [true, '', 0], [true, POOL, 1]]) {
  await test(`computePlan output gate enabled=${enabled} pool=${!!pool}`, () => {
    const t = harness(), rows = [row()]; t.load(H, rows); t.state.adv.mediaRandom = enabled; t.els.mediaPool.value = pool;
    const p = t.plan(); assert.equal(p.mediaRandom, wanted);
    if (wanted) assertChanged(p, rows, 0); else assertMediaUnchanged(p, rows, 0);
  });
}
await test('enabled only changes >=2 nonempty source languages, never ordinary/catalog rows', () => {
  const t = harness(), rows = fixtures(); t.load(H, rows); t.els.mediaPool.value = POOL; t.state.adv.mediaRandom = true;
  const p = t.plan();
  for (const i of [0, 1, 3, 6, 7]) assertMediaUnchanged(p, rows, i);
  for (const i of [2, 4]) assertChanged(p, rows, i);
  assertChanged(p, rows, 5, 5, 1);
  assert.equal(p.mediaRandom, 3); assert.deepEqual(plain(t.state.rows), rows, 'source rows mutated');
});
for (const column of ['Product Set ID', 'Catalog ID', 'Product Catalog ID', 'Template URL']) {
  await test(`any nonempty ${column} excludes sparse catalog row, even with multiple languages`, () => {
    const t = harness(), rows = Array.from({ length: 12 }, (_, i) => row(i,
      i === 11 ? { [column]: 'catalog-reference' } : {}));
    t.load(H, rows); t.els.mediaPool.value = POOL; t.state.adv.mediaRandom = true;
    const p = t.plan(); assertMediaUnchanged(p, rows, 11); assert.equal(p.mediaRandom, 11); assertChanged(p, rows, 0);
  });
}
await test('source catalog remains excluded when output catalog cleanup is requested', () => {
  const t = harness(), rows = [row(0, { 'Catalog ID': 'source-catalog' }), row(1)];
  t.load(H, rows); t.els.mediaPool.value = POOL; t.state.adv.mediaRandom = true; t.state.opts.catalogMode = 'drop';
  const p = t.plan(); assertMediaUnchanged(p, rows, 0); assert.equal(value(p, 0, 'Catalog ID'), ''); assertChanged(p, rows, 1);
});
await test('selection eligibility is indexed against selected rows, not full input positions', () => {
  const t = harness(), rows = fixtures(); t.load(H, rows, [1, 2, 7]); t.els.mediaPool.value = POOL; t.state.adv.mediaRandom = true;
  const p = t.plan(); assertMediaUnchanged(p, rows, 0, 1); assertChanged(p, rows, 1, 2); assertMediaUnchanged(p, rows, 2, 7);
  assert.equal(p.mediaRandom, 1);
});
await test('turning randomization off restores original input material and thumbnails', () => {
  const t = harness(), rows = [row()]; t.load(H, rows); t.els.mediaPool.value = POOL; t.state.adv.mediaRandom = true;
  assertChanged(t.plan(), rows, 0); t.state.adv.mediaRandom = false;
  assertMediaUnchanged(t.plan(), rows, 0); assert.deepEqual(plain(t.state.rows), rows);
});
await test('fixed language material and cover stay original while other language changes', () => {
  const t = harness(), rows = [row()]; t.load(H, rows); t.els.mediaPool.value = POOL;
  t.state.adv.mediaRandom = true; t.state.adv.langPin = 'French'; const p = t.plan();
  assertChanged(p, rows, 0); assert.equal(value(p, 0, 'Additional Video 1 ID'), rows[0][H.indexOf('Additional Video 1 ID')]);
  assert.equal(value(p, 0, 'Additional Video 1 Thumbnail URL'), rows[0][H.indexOf('Additional Video 1 Thumbnail URL')]);
});
await test('image hashes, filenames and crops stay original off and update together on', () => {
  const t = harness(), rows = [row(0, { 'Image Hash': 'a'.repeat(32), 'Image File Name': 'original.png',
    'Image Crops': '{"crop":[1,2]}', 'Video ID': '', 'Video Thumbnail URL': '' })];
  t.load(H, rows); t.els.mediaPool.value = POOL; assertMediaUnchanged(t.plan(), rows, 0);
  t.state.adv.mediaRandom = true; const p = t.plan();
  assert.ok(IMAGES.includes(value(p, 0, 'Image Hash')));
  assert.equal(value(p, 0, 'Image File Name'), ''); assert.equal(value(p, 0, 'Image Crops'), '');
  assert.equal(value(p, 0, 'Video ID'), ''); assertChanged(p, rows, 0, 0, 1);
});
await test('onlyEmpty protects occupied language materials and all covers', () => {
  const t = harness(), rows = [row()]; t.load(H, rows); t.els.mediaPool.value = POOL;
  t.state.adv.mediaRandom = true; t.els.mediaOnlyEmpty.checked = true;
  const p = t.plan(); assertMediaUnchanged(p, rows, 0); assert.equal(p.mediaRandom, 0);
});
await test('onlyEmpty fills empty typed slot but retains occupied and fixed slots', () => {
  const t = harness(), rows = [row(0, { 'Additional Video 1 ID': '', 'Additional Video 1 Thumbnail URL': 'https://fixture.test/known-video-kind',
    'Additional Language 3': 'Portuguese' })];
  t.load(H, rows); t.els.mediaPool.value = POOL; t.state.adv.mediaRandom = true;
  t.els.mediaOnlyEmptyB.checked = true; t.state.adv.langPin = 'Portuguese'; const p = t.plan();
  assertChanged(p, rows, 0, 0, 1); assert.equal(value(p, 0, 'Video ID'), rows[0][H.indexOf('Video ID')]);
  assert.equal(value(p, 0, 'Video Thumbnail URL'), rows[0][H.indexOf('Video Thumbnail URL')]);
  assert.equal(value(p, 0, 'Additional Video 3 ID'), rows[0][H.indexOf('Additional Video 3 ID')]);
  assert.equal(value(p, 0, 'Additional Video 3 Thumbnail URL'), rows[0][H.indexOf('Additional Video 3 Thumbnail URL')]);
});
await test('engine eligibleRows mask filters exactly while preserving input and API result indices', () => {
  const t = harness(), rows = [row(0), row(1), row(2)]; const before = plain(rows);
  const out = plain(t.E.randomizeMedia(H, rows, { images: IMAGES, videos: VIDEOS }, { eligibleRows: [false, true, false], seed: 'mask' }));
  assert.deepEqual(out.rows[0], rows[0]); assert.deepEqual(out.rows[2], rows[2]);
  assert.ok(VIDEOS.includes(out.rows[1][H.indexOf('Video ID')])); assert.deepEqual(out.rowsChanged, [1]);
  assert.equal(out.changed, 1); assert.deepEqual(rows, before);
});
await test('engine all-false eligibility leaves every row and cover untouched', () => {
  const t = harness(), rows = [row(0), row(1)];
  const out = plain(t.E.randomizeMedia(H, rows, { images: IMAGES, videos: VIDEOS }, { eligibleRows: [false, false] }));
  assert.deepEqual(out.rows, rows); assert.equal(out.changed, 0); assert.deepEqual(out.rowsChanged, []);
});
await test('engine without eligibleRows preserves generic plain-table API behavior', () => {
  const t = harness(), headers = ['Video ID', 'Video Thumbnail URL'], rows = [['100001', 'https://fixture.test/old']];
  for (const options of [undefined, { seed: 'generic' }]) {
    const out = plain(t.E.randomizeMedia(headers, rows, { images: [], videos: VIDEOS }, options));
    assert.ok(VIDEOS.includes(out.rows[0][0])); assert.equal(out.rows[0][1], ''); assert.equal(out.changed, 1);
  }
});
await test('currentConfig omits one-shot mediaRandom without mutating current state', () => {
  const t = harness(); t.state.adv.mediaRandom = true; t.els.mediaPool.value = POOL;
  const saved = plain(t.currentConfig()); assert.equal(Object.hasOwn(saved.adv, 'mediaRandom'), false);
  assert.equal(t.state.adv.mediaRandom, true); assert.equal(saved.mediaPool, POOL);
});
for (const epoch of ['current', 'old', 'missing']) {
  await test(`applyConfig ${epoch} epoch stored true always resets and recomputes without material change`, () => {
    const t = harness(), rows = [row()]; t.load(H, rows); t.state.adv.mediaRandom = true;
    const config = { ...(epoch === 'missing' ? {} : { epoch: epoch === 'current' ? t.epoch : t.epoch - 1 }),
      adv: { mediaRandom: true }, mediaPool: POOL };
    const original = plain(config); t.applyConfig(config);
    assert.equal(t.state.adv.mediaRandom, false); assert.deepEqual(config, original);
    assertMediaUnchanged(plain(t.state.result), rows, 0);
    const control = t.advControls.find(el => el.dataset.adv === 'mediaRandom');
    assert.ok(control); assert.equal(control.checked, false);
  });
}
await test('saved textual material pool survives reopen without activating randomization', () => {
  const a = harness(); a.els.mediaPool.value = POOL; a.state.adv.mediaRandom = true;
  const saved = plain(a.currentConfig()), b = harness(), rows = [row()]; b.load(H, rows); b.applyConfig(saved);
  assert.equal(b.els.mediaPool.value, POOL); assert.ok(b.currentMediaPool().videos.length > 0);
  assert.equal(b.state.adv.mediaRandom, false); assertMediaUnchanged(b.plan(), rows, 0);
  b.state.adv.mediaRandom = true; assertChanged(b.plan(), rows, 0);
});
await test('saved material snapshot survives reopen without activating randomization', () => {
  const a = harness(), rows = [row()]; a.load(H, rows);
  a.applyConfig({ epoch: a.epoch, adv: { mediaRandom: true }, mediaSnapshot: { images: IMAGES, videos: VIDEOS, source: { type: 'fixture' } } });
  a.state.adv.mediaRandom = true;
  const saved = plain(a.currentConfig()); assert.deepEqual(saved.mediaSnapshot.videos, VIDEOS);
  const b = harness(); b.load(H, rows); b.applyConfig(saved);
  assert.equal(b.state.adv.mediaRandom, false); assert.deepEqual(plain(b.currentMediaPool().videos), VIDEOS);
  assertMediaUnchanged(b.plan(), rows, 0); b.state.adv.mediaRandom = true; assertChanged(b.plan(), rows, 0);
});

if (failed) { console.error(`FAILED ${failed}/${passed + failed} tests; ${passed} PASS`); process.exitCode = 1; }
else console.log(`ALL TESTS PASSED (${passed})`);
