/** 相同 Node/VM、2万行×60列，隔离 diff 扫描成本（不含 DOM/引擎计算）。
 * node tools/verify-m01-performance.mjs --baseline <优化前插件目录>
 * 只读基线；断言行为计数，耗时仅作同机参考。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineIndex = process.argv.indexOf('--baseline');
const baseline = baselineIndex < 0 ? null : process.argv[baselineIndex + 1];
const rowCount = 20000, colCount = 60, repeats = 5;
function measure(directory) {
  let reads = 0, rebuilds = 0;
  const node = () => ({ classList: { add() {}, remove() {} }, textContent: '' });
  const UI = { h: node, fmt: {}, toast() {} };
  const window = { UI, FBAdCleaner: {} };
  const context = vm.createContext({ window, document: {}, Set, Uint8Array });
  const source = fs.readFileSync(path.join(directory, '01/workbench.js'), 'utf8');
  const initLine = "document.addEventListener('DOMContentLoaded', init);";
  assert.ok(source.includes(initLine), '需要现有工作台 DOMContentLoaded 入口');
  // 在测试 VM 暴露真实函数，正式文件与基线都不改动。
  vm.runInContext(source.replace(initLine, 'window.__fixture = { state: state, els: els, renderDiff: renderDiff };'), context);
  const { state, els, renderDiff } = window.__fixture;
  els.diffHost = node(); els.diffEmpty = node(); els.diffCount = node();
  state.diffTable = { opts: {}, updateColumns() { rebuilds++; }, setRows() {} };
  const rawRows = [], rows = [];
  for (let r = 0; r < rowCount; r++) {
    const raw = Array.from({ length: colCount }, (_, c) => 'v' + c);
    const row = raw.slice(); row[0] = 'changed';
    Object.defineProperty(row, colCount - 1, { get() { reads++; return 'v59'; } });
    rawRows.push(raw); rows.push(row);
  }
  state.result = { headers: Array.from({ length: colCount }, (_, i) => 'Column ' + i), rawRows, rows };
  function run(count) {
    const before = reads, previous = rebuilds, start = performance.now();
    for (let i = 0; i < count; i++) { state.onlyChanged = !state.onlyChanged; renderDiff(); }
    return { milliseconds: Number((performance.now() - start).toFixed(3)), probeCellReads: reads - before, tableRebuilds: rebuilds - previous };
  }
  state.tab = 'tree'; const hidden = run(1);
  state.tab = 'diff'; const firstVisible = run(1), filterToggles = run(repeats);
  assert.equal(els.diffCount.textContent, '20000 处变更', '变更计数不变');
  return { hidden, firstVisible, filterToggles };
}
const previous = baseline ? measure(path.resolve(baseline)) : null;
const current = measure(root);
assert.equal(current.hidden.probeCellReads, 0, '隐藏页不扫描');
assert.equal(current.hidden.tableRebuilds, 0, '隐藏页不重建');
assert.equal(current.firstVisible.probeCellReads, rowCount, '首次打开扫描一次');
assert.equal(current.filterToggles.probeCellReads, 0, '切筛选复用扫描结果');
console.log(JSON.stringify({ environment: { node: process.version, platform: process.platform, architecture: process.arch },
  fixture: { rows: rowCount, columns: colCount, filterToggles: repeats }, previous, current }, null, 2));
