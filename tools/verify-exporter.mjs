/* ==========================================================================
   导出器（m01）功能验收 —— 真浏览器、真文件、真下载
   --------------------------------------------------------------------------
   这个模块是整套工具里唯一会"改数据"的地方，所以不只测布局，还测**产出对不对**：
     1) 400×510（弹窗尺寸）下没有横向溢出，确认弹窗完整可见
     2) 载入 12 行夹具（3 系列 × 2 组 × 2 广告，同组两条同名）
     3) 导出 CSV：文件名是 .csv、ID 列被清空、重名第二条加（2）、行数对
     4) 导出 XLSX：是合法 zip 且非空
     5) 不会弹「另存为」（saveAs:false）
   跑法：node tools/verify-exporter.mjs
   ========================================================================== */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = [
  process.env.CHROME_PATH,
  path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome for Testing', 'Application', 'chrome.exe'),
].filter(Boolean).find((p) => fs.existsSync(p));

if (!CHROME) {
  console.error('✗ 找不到可 --load-extension 的 Chromium（正式版 Chrome 不行）。设 CHROME_PATH 再跑。');
  process.exit(1);
}

const mf = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const ID = [...createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 轮询到条件成立；超时返回 false。给「异步收尾」用，别用固定 sleep 赌时间。 */
async function until(fn, ms) {
  const end = Date.now() + (ms || 5000);
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > end) return false;
    await sleep(120);
  }
}
let fails = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { fails++; console.log('  ✗ ' + m); };
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name + (detail ? ' → ' + detail : '')));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-exp-'));
const dlDir = path.join(profile, 'downloads');
fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
fs.mkdirSync(dlDir, { recursive: true });
fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
  download: { default_directory: dlDir, prompt_for_download: false, directory_upgrade: true },
  savefile: { default_directory: dlDir },
}));

const PORT = 9600 + Math.floor(Math.random() * 300);
const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run',
  `--user-data-dir=${profile}`, `--load-extension=${EXT}`, `--remote-debugging-port=${PORT}`, 'about:blank'],
{ stdio: 'ignore' });
process.on('exit', () => { try { child.kill(); } catch {} });

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((r, j) => {
      ws.addEventListener('open', r, { once: true });
      ws.addEventListener('error', () => j(new Error('ws connect failed')), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 25000);
    });
  }
}
async function EV(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

/* ---------------- 夹具 ---------------- */
const HEAD = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name',
  'Status', 'Objective', 'Buying Type', 'Budget', 'Schedule Start', 'Video ID', 'Link Object ID'];
const rows = [];
for (let c = 1; c <= 3; c++) {
  for (let s = 1; s <= 2; s++) {
    for (let a = 1; a <= 2; a++) {
      rows.push([`238500000000${c}00`, `系列${c}`, `238510000000${s}00${c}`, `组${s}-${c}`,
        `238520000000${a}00${c}${s}`, '视频A_15s', 'ACTIVE', 'OUTCOME_SALES',
        'AUCTION', '1000', '2026-01-01', `vid_${c}${s}${a}`, `obj_${c}${s}${a}`].join(','));
    }
  }
}
const csvPath = path.join(profile, 'fixture.csv');
fs.writeFileSync(csvPath, '\ufeff' + HEAD.join(',') + '\n' + rows.join('\n') + '\n', 'utf8');

let version = null;
for (let i = 0; i < 120; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) { version = await r.json(); break; } } catch {}
  await sleep(200);
}
if (!version) { console.error('✗ CDP 没起来'); process.exit(1); }

const browser = await CDP.connect(version.webSocketDebuggerUrl);
const t = await browser.send('Target.createTarget', { url: `chrome-extension://${ID}/01/workbench.html` });
await sleep(1600);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const cdp = await CDP.connect(list.find((x) => x.id === t.targetId).webSocketDebuggerUrl);
await cdp.send('Runtime.enable');
await cdp.send('DOM.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 510, deviceScaleFactor: 1, mobile: false });
await sleep(400);

console.log('\n[1] 弹窗尺寸 400×510 下的布局');
const layout = await EV(cdp, `(() => {
  const out = [];
  const walk = (el) => {
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
      const cls = (el.className && typeof el.className === 'string') ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
      out.push(el.tagName.toLowerCase() + cls);
    }
    for (const c of el.children) walk(c);
  };
  walk(document.body);
  return { docW: document.documentElement.scrollWidth, offenders: out.slice(0, 8) };
})()`);
check('页面宽度正好 400，无横向溢出', layout.docW === 400 && layout.offenders.length === 0, JSON.stringify(layout));

console.log('\n[2] 载入 CSV 夹具');
const doc = await cdp.send('DOM.getDocument', { depth: -1 });
const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' });
await cdp.send('DOM.setFileInputFiles', { files: [csvPath], nodeId });
await sleep(2200);
const loaded = await EV(cdp, `({
  rows: (document.querySelector('#tableCount') || {}).textContent || '',
  exportEnabled: !(document.querySelector('#btnExport') || {}).disabled,
  docW: document.documentElement.scrollWidth
})`);
check('解析出 12 行', /12/.test(loaded.rows), JSON.stringify(loaded));
check('导出按钮可用', loaded.exportEnabled === true, JSON.stringify(loaded));
check('载入后仍无横向溢出', loaded.docW === 400, String(loaded.docW));

/* 等下载真正落地：轮询到最新那条变成 complete/interrupted 为止。
   固定 sleep 在黑盘上偶尔会读到 in_progress（bytes 还没写完），那是测试的抖动，不是产品问题。 */
async function waitDownloads(cdp, timeoutMs = 20000, minId = 0) {
  const deadline = Date.now() + timeoutMs;
  let items = [];
  while (Date.now() < deadline) {
    items = await EV(cdp, `new Promise((r) => chrome.downloads.search({}, (list) => r(list.map((x) => ({
      id: x.id, state: x.state, bytes: x.bytesReceived, name: String(x.filename).split(/[\\\\/]/).pop(), err: x.error || ''
    })))))`);
    items.sort((a, b) => b.id - a.id);
    const top = items[0];
    /* 必须等到**这一次**新产生的下载（id 比导出前大），
       否则会立刻返回上一轮的完成条目，文件名/内容全是上一条的。 */
    if (top && top.id > minId && (top.state === 'complete' || top.state === 'interrupted')) return items;
    await sleep(250);
  }
  return items;
}

/** 当前下载记录里最大的 id —— 导出前采样，用来区分「这一次」和「上一次」。 */
async function maxDownloadId(cdp) {
  return EV(cdp, `new Promise((r) => chrome.downloads.search({}, (l) => r(l.reduce((m, x) => Math.max(m, x.id || 0), 0))))`);
}

async function exportAs(fmt) {
  const before = await maxDownloadId(cdp);
  await EV(cdp, `document.querySelector('#paneSwitch button[data-pane="export"]').click()`);
  await EV(cdp, `(() => { const s = document.querySelector('#outFormat'); s.value = '${fmt}'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
  await sleep(300);
  await EV(cdp, `document.querySelector('#btnExport').click()`);
  await sleep(700);
  const modalOpen = await EV(cdp, `!document.querySelector('#modal').classList.contains('hidden') && !document.querySelector('#modalOk').classList.contains('hidden')`);
  if (modalOpen) await EV(cdp, `document.querySelector('#modalOk').click()`);
  const dl = await waitDownloads(cdp, 20000, before);
  return { modalOpen, dl };
}

console.log('\n[2.5] 窄屏步骤切换');
const pane0 = await EV(cdp, `({
  pane: document.body.dataset.pane || '',
  mainH: Math.round(document.querySelector('.main').getBoundingClientRect().height),
  sideVisible: getComputedStyle(document.querySelector('.side')).display !== 'none',
  railVisible: getComputedStyle(document.querySelector('.rail')).display !== 'none',
  switchVisible: getComputedStyle(document.querySelector('#paneSwitch')).display !== 'none'
})`);
check('读入文件后自动切到「② 表格」', pane0.pane === 'table' && !pane0.sideVisible && !pane0.railVisible, JSON.stringify(pane0));
check('表格栏拿到几乎全部高度（≥300px）', pane0.mainH >= 300, String(pane0.mainH));
check('窄屏显示步骤切换条', pane0.switchVisible === true, JSON.stringify(pane0));

const paneExport = await EV(cdp, `(() => {
  document.querySelector('#paneSwitch button[data-pane="export"]').click();
  return {
    pane: document.body.dataset.pane,
    btnVisible: document.querySelector('#btnExport').offsetParent !== null,
    sideVisible: getComputedStyle(document.querySelector('.side')).display !== 'none'
  };
})()`);
const exportLayout = await EV(cdp, `(() => {
  const rail = document.querySelector('.rail').getBoundingClientRect();
  const btn = document.querySelector('#btnExport').getBoundingClientRect();
  return { railH: Math.round(rail.height), btnBottom: Math.round(btn.bottom), innerH: innerHeight };
})()`);
check('切到「③ 导出」时导出按钮可见、其他栏隐藏', paneExport.pane === 'export' && paneExport.btnVisible === true && paneExport.sideVisible === false, JSON.stringify(paneExport));
check('导出栏吃满高度（≥300px，不留大片空白）', exportLayout.railH >= 300, JSON.stringify(exportLayout));
check('导出按钮落在视口内（不用滚也能点）', exportLayout.btnBottom <= exportLayout.innerH, JSON.stringify(exportLayout));

const paneFile = await EV(cdp, `(() => {
  document.querySelector('#paneSwitch button[data-pane="file"]').click();
  return { pane: document.body.dataset.pane, sideVisible: getComputedStyle(document.querySelector('.side')).display !== 'none' };
})()`);
check('切回「① 文件 · 规则」能看到清洗选项', paneFile.pane === 'file' && paneFile.sideVisible === true, JSON.stringify(paneFile));

const uniqueDefault = await EV(cdp, `document.getElementById('optUnique').checked`);
check('名称唯一化默认开启（与旧版一致，兼容FB官方导入）', uniqueDefault === true, String(uniqueDefault));
const uniqOn = await EV(cdp, `(() => {
  const el = document.getElementById('optUnique');
  el.checked = true;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.checked;
})()`);
check('重复开启名称唯一化仍保持开启', uniqOn === true, String(uniqOn));

console.log('\n[3] 导出 CSV');
const c1 = await exportAs('csv');
const csvHit = (c1.dl || []).find((x) => /\.csv$/.test(x.name || ''));
check('确认弹窗出现（导出前预览）', c1.modalOpen === true, JSON.stringify(c1.modalOpen));
check('CSV 真的是 .csv 且下载完成', !!csvHit && csvHit.state === 'complete', JSON.stringify(c1.dl));
check('没有弹「另存为」（无 USER_CANCELED）', !(c1.dl || []).some((x) => /USER_CANCELED/.test(x.err)), JSON.stringify(c1.dl));

let text = '';
if (csvHit) {
  const p = path.join(dlDir, csvHit.name);
  if (fs.existsSync(p)) text = fs.readFileSync(p, 'utf8');
}
const lines = text.replace(/^\ufeff/, '').trim().split(/\r?\n/).filter(Boolean);
const head = lines[0] ? lines[0].split(',') : [];
const row1 = lines[1] ? lines[1].split(',') : [];
const names = lines.slice(1).map((l) => (l.split(',')[head.indexOf('Ad Name')] || '').trim());

check('CSV 行数 = 表头 + 12', lines.length === 13, String(lines.length));
check('Campaign ID 被清空', head.indexOf('Campaign ID') >= 0 && (row1[head.indexOf('Campaign ID')] || '').trim() === '',
  JSON.stringify(row1[head.indexOf('Campaign ID')]));
check('Ad Set ID 被清空', head.indexOf('Ad Set ID') >= 0 && (row1[head.indexOf('Ad Set ID')] || '').trim() === '',
  JSON.stringify(row1[head.indexOf('Ad Set ID')]));
check('Ad ID 被清空', head.indexOf('Ad ID') >= 0 && (row1[head.indexOf('Ad ID')] || '').trim() === '',
  JSON.stringify(row1[head.indexOf('Ad ID')]));
check('同组重名第二条加了后缀（6 条）', names.filter((n) => /（2）|\(2\)/.test(n)).length === 6,
  [...new Set(names)].join(' / '));
check('导出表里带 FB Path Key 列（清 ID 之后靠它认层级）', head.indexOf('FB Path Key') >= 0, head.slice(-4).join(','));
check('原名字没被弄脏', names.every((n) => n.startsWith('视频A_15s')), [...new Set(names)].join(','));

console.log('\n[4] 导出 TSV / XLSX');
const c2 = await exportAs('tsv');
const tsvHit = (c2.dl || []).find((x) => /\.tsv$/.test(x.name || ''));
check('TSV 真的是 .tsv', !!tsvHit && tsvHit.state === 'complete', JSON.stringify(c2.dl));
if (tsvHit) {
  const raw = fs.readFileSync(path.join(dlDir, tsvHit.name), 'utf8').replace(/^\ufeff/, '').trim().split(/\r?\n/);
  check('TSV 用制表符分隔', (raw[0] || '').includes('\t') && !(raw[0] || '').includes(','), (raw[0] || '').slice(0, 60));
}

const c3 = await exportAs('xlsx');
const xHit = (c3.dl || []).find((x) => /\.xlsx$/.test(x.name || ''));
check('XLSX 下载完成', !!xHit && xHit.state === 'complete', JSON.stringify(c3.dl));
if (xHit) {
  const buf = fs.readFileSync(path.join(dlDir, xHit.name));
  check('XLSX 是合法 zip（PK 头）且非空', buf.length > 2000 && buf[0] === 0x50 && buf[1] === 0x4b, `bytes=${buf.length}`);
}

console.log('\n[4.5] 分批导出：格式跟随选择 + 包内文件名唯一');

/* 只读 ZIP 中央目录拿条目名（不解压） */
function zipNames(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (!(buf[p] === 0x50 && buf[p + 1] === 0x4b && buf[p + 2] === 0x01 && buf[p + 3] === 0x02)) break;
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), cmtLen = buf.readUInt16LE(p + 32);
    out.push({ name: buf.subarray(p + 46, p + 46 + nameLen).toString('utf8'), method: buf.readUInt16LE(p + 10) });
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return out;
}

async function exportBatch(fmt, mode, size) {
  const before = await maxDownloadId(cdp);
  await EV(cdp, `document.querySelector('#paneSwitch button[data-pane="export"]').click()`);
  await EV(cdp, `(() => {
    const f = document.querySelector('#outFormat'); f.value = '${fmt}'; f.dispatchEvent(new Event('change', { bubbles: true }));
    const b = document.querySelector('#batchMode'); b.value = '${mode}'; b.dispatchEvent(new Event('change', { bubbles: true }));
    const s = document.querySelector('#batchSize'); if (s) { s.value = '${size || 10}'; s.dispatchEvent(new Event('input', { bubbles: true })); }
  })()`);
  await sleep(400);
  const pill = await EV(cdp, `document.querySelector('#expBatches').textContent`);
  await EV(cdp, `document.querySelector('#btnExport').click()`);
  await sleep(700);
  const modal = await EV(cdp, `(() => {
    const m = document.querySelector('#modal');
    const ok = document.querySelector('#modalOk');
    const open = !m.classList.contains('hidden') && ok && !ok.classList.contains('hidden');
    const text = open ? (document.querySelector('#modalBody') || m).textContent : '';
    if (open) ok.click();
    return { open: open, text: text.slice(0, 400) };
  })()`);
  const dl = await waitDownloads(cdp, 20000, before);
  return { pill, modal, dl };
}

// 3 个系列 → 按系列分批应得 3 个文件；选 CSV 就必须全是 .csv（旧实现一律吐 xlsx）
const b1 = await exportBatch('csv', 'campaign');
const zip1 = (b1.dl || []).find((x) => /\.zip$/i.test(x.name || ''));
check('按系列分批产出 .zip', !!zip1 && zip1.state === 'complete', JSON.stringify(b1.dl.slice(0, 3)));
check('ZIP 文件名带格式标记（_CSV）', !!zip1 && /_CSV\.zip$/i.test(zip1.name), zip1 && zip1.name);
check('分批 pill 显示格式', /ZIP\s*·\s*CSV/i.test(b1.pill || ''), b1.pill);
check('预览弹窗写明格式和打包', /ZIP/.test(b1.modal.text || '') && /CSV/.test(b1.modal.text || ''), (b1.modal.text || '').slice(0, 120));

if (zip1) {
  const entries = zipNames(fs.readFileSync(path.join(dlDir, zip1.name)));
  check('包内 3 个批次', entries.length === 3, JSON.stringify(entries.map((e) => e.name)));
  check('批次扩展名跟随选择的 CSV（不是 xlsx）', entries.length > 0 && entries.every((e) => /\.csv$/.test(e.name)),
    JSON.stringify(entries.map((e) => e.name)));
}

// TSV 分批同理
const b2 = await exportBatch('tsv', 'size', 5);
const zip2 = (b2.dl || []).find((x) => /\.zip$/i.test(x.name || ''));
check('按数量分批（每批 5 条 → 3 批）产出 .zip', !!zip2 && zip2.state === 'complete', zip2 && zip2.name);
if (zip2) {
  const entries = zipNames(fs.readFileSync(path.join(dlDir, zip2.name)));
  check('包内 3 个 TSV 批次', entries.length === 3 && entries.every((e) => /\.tsv$/.test(e.name)),
    JSON.stringify(entries.map((e) => e.name)));
}

/* 两个系列名清洗后撞成同一个文件名：A/B 与 A:B 都会被 safeFileName 换成 A_B。
   旧实现直接拿清洗结果当条目名，ZIP 里会出现两个同名条目，解压时互相覆盖。 */
const HEAD2 = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name'];
const rows2 = [
  ['c11', '系列A/B', 's11', '组1', 'a11', '广告1'],
  ['c11', '系列A/B', 's11', '组1', 'a12', '广告2'],
  ['c12', '系列A:B', 's12', '组2', 'a13', '广告3'],
  ['c12', '系列A:B', 's12', '组2', 'a14', '广告4'],
].map((r) => r.join(','));
const csvPath2 = path.join(profile, 'fixture-dup.csv');
fs.writeFileSync(csvPath2, '\ufeff' + HEAD2.join(',') + '\n' + rows2.join('\n') + '\n', 'utf8');
await cdp.send('DOM.setFileInputFiles', { files: [csvPath2], nodeId });
await sleep(2200);
const b3 = await exportBatch('csv', 'campaign');
const zip3 = (b3.dl || []).find((x) => /\.zip$/i.test(x.name || ''));
check('撞名夹具导出 .zip', !!zip3 && zip3.state === 'complete', JSON.stringify(b3.dl.slice(0, 2)));
if (zip3) {
  const entries = zipNames(fs.readFileSync(path.join(dlDir, zip3.name)));
  const names = entries.map((e) => e.name);
  check('包内 2 个批次', entries.length === 2, JSON.stringify(names));
  check('清洗后撞名的条目被补了序号（不互相覆盖）', new Set(names).size === names.length, JSON.stringify(names));
  check('序号形如 _clean_2', names.some((n) => /_clean_2\.csv$/i.test(n)), JSON.stringify(names));
}

/* 处理报告要和真实导出口径一致：格式不能再写死 xlsx，分批清单要列真实包内文件名，
   自检表要把聚合后的「影响行数」写出来（3 行同一个 Bid 问题应合并成 1 条、count=3） */
console.log('\n[4.6] 处理报告与导出口径一致');
// 先回到"撞名夹具"（系列A/B 与 系列A:B），报告里的分批清单应列真实条目名
await cdp.send('DOM.setFileInputFiles', { files: [csvPath2], nodeId });
await sleep(2200);
await EV(cdp, `(() => {
  const f = document.querySelector('#outFormat'); f.value = 'csv'; f.dispatchEvent(new Event('change', { bubbles: true }));
  const b = document.querySelector('#batchMode'); b.value = 'campaign'; b.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
await sleep(600);
await EV(cdp, `document.querySelector('#btnReport').click()`);
await sleep(500);
// 用 textContent 而不是 innerText：innerText 受可见性影响，切页动画期间可能读到空串
const rep = await EV(cdp, `(() => {
  const body = document.querySelector('#reportBody');
  return { text: body ? body.textContent : '' };
})()`);
const repText = rep.text || '';
check('报告写明每批格式（CSV）', /每批\s*CSV/.test(repText), repText.split('\n').slice(0, 8).join(' / '));
check('报告不再谎称每批 xlsx', !/每批\s*xlsx/i.test(repText), '');
check('报告的分批清单列真实包内文件名', /_clean\.csv/.test(repText) && /_clean_2\.csv/.test(repText), '');

/* 同一个问题重复 3 次时报告里只能有一条，且要把影响行数写出来。
   夹具：3 行都把 Bid Amount 写成 abc → 同一提示聚合后 count=3 */
const HEAD3 = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name', 'Bid Amount'];
const csvPath3 = path.join(profile, 'fixture-issues.csv');
fs.writeFileSync(csvPath3, '\ufeff' + HEAD3.join(',') + '\n' + [
  'c21,系列C,s21,组C,a21,广告C1,abc',
  'c21,系列C,s21,组C,a22,广告C2,abc',
  'c22,系列D,s22,组D,a23,广告C3,abc',
].join('\n') + '\n', 'utf8');
await cdp.send('DOM.setFileInputFiles', { files: [csvPath3], nodeId });
await sleep(2200);
await EV(cdp, `(() => {
  const f = document.querySelector('#outFormat'); f.value = 'csv'; f.dispatchEvent(new Event('change', { bubbles: true }));
  const b = document.querySelector('#batchMode'); b.value = 'campaign'; b.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
await sleep(600);
await EV(cdp, `document.querySelector('#btnReport').click()`);
await sleep(500);
const rep2 = await EV(cdp, `(() => {
  const body = document.querySelector('#reportBody');
  return { text: body ? body.textContent : '' };
})()`);
const rep2Text = rep2.text || '';
check('自检问题写进了报告', /不是数字/.test(rep2Text), rep2Text.slice(0, 0));
check('自检表带「影响行数」列', /影响行数/.test(rep2Text), '');
check('同一问题聚合成一条（3 行 Bid 错误不重复 3 行）',
  (rep2Text.match(/不是数字/g) || []).length === 1, String((rep2Text.match(/不是数字/g) || []).length));

// 还原默认设置，后面的用例照旧
await EV(cdp, `(() => {
  const b = document.querySelector('#batchMode'); b.value = 'off'; b.dispatchEvent(new Event('change', { bubbles: true }));
  const f = document.querySelector('#outFormat'); f.value = 'xlsx'; f.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
await cdp.send('DOM.setFileInputFiles', { files: [csvPath], nodeId });
await sleep(2200);

console.log('\n[5] 导出确认弹窗在 400 宽内完整可见');
await EV(cdp, `document.querySelector('#btnExport').click()`);
await sleep(600);
const fit = await EV(cdp, `(() => {
  const r = document.querySelector('.modal-card').getBoundingClientRect();
  return { w: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right), innerW: innerWidth };
})()`);
check('弹窗左右都没超出视口', fit.left >= 0 && fit.right <= fit.innerW + 1, JSON.stringify(fit));

console.log('\n[6] 固定语言下拉：中文标签 + 只列文件里出现的语言；旧链接下拉：文件里的链接');
{
  /* 多语言 + 链接的新夹具：只在这里用 */
  const H6 = ['Campaign ID', 'Campaign Name', 'Ad Set ID', 'Ad Set Name', 'Ad ID', 'Ad Name',
    'Default Language', 'Additional Language 1', 'Additional Language 2', 'Additional Language 3',
    'Link', 'Additional Link 1', 'Display Link', 'Body'];
  const r6 = [
    ['c31', '系列E', 's31', '组E', 'a31', '广告E1', 'English', 'German', 'French', '',
      'https://shop.example.com/a', 'https://shop.example.com/b', 'shop.example.com', '正文'],
    ['c31', '系列E', 's31', '组E', 'a32', '广告E2', 'English', 'Spanish', '', '',
      'https://shop.example.com/a', 'https://shop.example.com/c', 'shop.example.com', '正文'],
    ['c32', '系列F', 's32', '组F', 'a33', '广告F1', 'Chinese (Simplified)', 'Japanese', '', '',
      'https://other.example.com/x', '', 'other.example.com', '正文']
  ];
  const csv6 = path.join(profile, 'lang-link.csv');
  fs.writeFileSync(csv6, '\ufeff' + H6.join(',') + '\n' + r6.map((r) => r.join(',')).join('\n') + '\n', 'utf8');

  /* 新开一个页面，避免和上面的夹具互相污染 */
  const t6 = await browser.send('Target.createTarget', { url: `chrome-extension://${ID}/01/workbench.html` });
  await sleep(1500);
  const list6 = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const cdp6 = await CDP.connect(list6.find((x) => x.id === t6.targetId).webSocketDebuggerUrl);
  await cdp6.send('Runtime.enable');
  await cdp6.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
  const EV6 = async (expr) => {
    const r = await cdp6.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };
  const doc6 = await cdp6.send('DOM.getDocument', { depth: -1 });
  const q6 = await cdp6.send('DOM.querySelector', { nodeId: doc6.root.nodeId, selector: '#fileInput' });
  await cdp6.send('DOM.setFileInputFiles', { files: [csv6], nodeId: q6.nodeId });
  await sleep(2400);

  /* 展开「高级选项」，让语言面板渲染出来 */
  await EV6(`(() => {
    const t = document.querySelector('#advToggle');
    if (t && !document.querySelector('#advBody').classList.contains('open')) t.click();
    else if (t) t.click();
  })()`);
  await sleep(600);

  const pin = await EV6(`(() => {
    const s = document.querySelector('#langPin');
    return { values: Array.from(s.options).map(o => o.value), texts: Array.from(s.options).map(o => o.textContent) };
  })()`);
  const pinLangs = (pin.values || []).filter(Boolean);
  check('固定语言只列文件里出现的 6 种语言（不是 79 种全量）', pinLangs.length === 6, JSON.stringify(pinLangs));
  check('固定语言用中文标签',
    (pin.texts || []).indexOf('英语') >= 0 && (pin.texts || []).indexOf('德语') >= 0 &&
    (pin.texts || []).indexOf('中文（简体）') >= 0 && (pin.texts || []).indexOf('日语') >= 0,
    JSON.stringify(pin.texts));
  check('固定语言里没有 79 种全量（不含未出现的语种）',
    (pin.texts || []).indexOf('南非荷兰语') < 0 && (pin.texts || []).indexOf('祖鲁语') < 0);
  check('下拉仍保留「不固定」兜底项', pin.texts[0] === '不固定（整组全随机）', pin.texts[0]);

  /* 语言池认中文：粘中文名后，池里变成 FB 字面值，固定下拉跟着变 */
  await EV6(`(() => {
    const ta = document.querySelector('#langPool');
    ta.value = '英语\\n德语\\n简体中文';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(900);   // 语言池 input 是 debounce(320) 的，等它重渲染完再读
  const pool = await EV6(`(() => {
    const s = document.querySelector('#langPin');
    return { values: Array.from(s.options).map(o => o.value), texts: Array.from(s.options).map(o => o.textContent) };
  })()`);
  check('语言池粘中文后被归一成 FB 字面值',
    (pool.values || []).indexOf('English') >= 0 && (pool.values || []).indexOf('German') >= 0 &&
    (pool.values || []).indexOf('Chinese (Simplified)') >= 0, JSON.stringify(pool.values));
  const poolLangs = (pool.values || []).filter(Boolean);
  check('固定语言选项来自文件，不跟语言池取交集（池只剩 3 种，下拉仍是文件里 6 种）',
    poolLangs.length === 6 && poolLangs.indexOf('Chinese (Simplified)') >= 0 &&
    poolLangs.indexOf('Japanese') >= 0, JSON.stringify(pool.values));

  /* 链接替换：加一组规则，旧链接应是可选下拉（datalist）且候选来自文件 */
  const link = await EV6(`(() => {
    document.querySelector('#addPair').click();
    const inp = document.querySelector('#linkPairs .p-from');
    const id = inp && inp.getAttribute('list');
    const dl = id && document.getElementById(id);
    return {
      hasList: !!id,
      options: dl ? Array.from(dl.options).map(o => o.value) : [],
      placeholder: inp ? inp.placeholder : ''
    };
  })()`);
  check('旧链接输入框挂上了 datalist（点一下就是下拉）', link.hasList);
  check('下拉候选来自文件里的链接列（6 个去重地址）',
    link.options.length === 6 && link.options.indexOf('https://shop.example.com/a') === 0,
    JSON.stringify(link.options));
  check('下拉候选不含正文、不含 URL Tags 之类',
    !link.options.some((u) => u.indexOf('正文') >= 0), JSON.stringify(link.options));
  check('占位符提示可以手打域名片段', /域名片段/.test(link.placeholder || ''), link.placeholder);

  /* 「读取表里的链接」：把文件里出现过的域名摆出来，点一下就是一条替换规则。
     老大原话：「链接要能自动识别导入文件里已有的链接」。 */
  const linkScan = await EV6(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const advBody = document.getElementById('advBody');
    if (advBody && advBody.classList.contains('hidden')) { document.getElementById('advToggle').click(); await wait(200); }
    const btn = document.getElementById('linkScan');
    if (!btn) return { err: 'no #linkScan' };
    btn.click();
    await wait(250);
    const chips = Array.from(document.querySelectorAll('#linkDomains button.chip'));
    const host = chips.length ? String(chips[0].textContent || '').split('×')[0].trim() : '';
    if (chips.length) { chips[0].click(); await wait(250); }
    const froms = Array.from(document.querySelectorAll('#linkPairs .p-from')).map((x) => x.value);
    return { chips: chips.length, host, froms, hint: (document.getElementById('linkScanHint') || {}).textContent || '' };
  })()`);
  check('「读取表里的链接」列出文件里的域名', linkScan.chips >= 1, JSON.stringify(linkScan));
  check('点域名直接变成一条替换规则的旧链接',
    !!linkScan.host && (linkScan.froms || []).indexOf(linkScan.host) >= 0, JSON.stringify(linkScan));
  /* 这一条会把规则列表撑到 2 组，后面的用例都按「1 组」断言 —— 点完就删回去。 */
  const linkScanClean = await EV6(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const dels = document.querySelectorAll('#linkPairs .p-del');
    if (dels.length) { dels[dels.length - 1].click(); await wait(250); }
    return { rows: document.querySelectorAll('#linkPairs .pair-row').length };
  })()`);
  check('删掉刚点出来的那条规则，回到用例前的状态', linkScanClean.rows === 1, JSON.stringify(linkScanClean));

  /* 只填旧链接、不填新链接：必须明确报错，不能静默跳过（老大真机就是这么没生效的） */
  await EV6(`(() => {
    const inp = document.querySelector('#linkPairs .p-from');
    inp.value = 'https://nowhere.example.com/x';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(600);
  const halfPair = await EV6(`(() => ({
    issues: (document.querySelector('#issueList') || {}).textContent || '',
    hit: (document.querySelector('#linkHit') || {}).textContent || ''
  }))()`);
  check('只填旧链接不填新链接 → 明确报错，不静默跳过',
    /只填了旧链接/.test(halfPair.issues), halfPair.issues.slice(0, 160));

  /* 两格都填了但表里没这个链接：要报「一处都没匹配上」，不能装作替换成功 */
  await EV6(`(() => {
    const to = document.querySelector('#linkPairs .p-to');
    to.value = 'https://new.example.com';
    to.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(600);
  const noHit = await EV6(`(() => ({
    issues: (document.querySelector('#issueList') || {}).textContent || '',
    hit: (document.querySelector('#linkHit') || {}).textContent || ''
  }))()`);
  check('规则填了但一处没命中 → 提示没匹配上（不是假装成功）',
    /一处都没匹配上/.test(noHit.issues + noHit.hit), (noHit.issues + ' | ' + noHit.hit).slice(0, 200));

  /* 换回能命中的规则，继续后面的导出流程 */
  await EV6(`(() => {
    const inp = document.querySelector('#linkPairs .p-from');
    inp.value = 'shop.example.com';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(600);


  /* 替换一次 → 规则清空，不留残留 */
  await EV6(`(() => {
    const inp = document.querySelector('#linkPairs .p-from');
    inp.value = 'shop.example.com';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const to = document.querySelector('#linkPairs .p-to');
    to.value = 'new.example.com';
    to.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(700);
  const beforeExport = await EV6(`document.querySelectorAll('#linkPairs .pair-row').length`);
  check('导出前规则还在（1 组）', beforeExport === 1, String(beforeExport));
  await EV6(`document.querySelector('#btnExport').click()`);
  await sleep(700);
  await EV6(`(() => { const b = document.querySelector('#modalOk'); if (b && !b.classList.contains('hidden')) b.click(); })()`);
  /* 固定 sleep 等一个「不到点就不保证完成」的异步收尾会抖（第 154 行那条已经踩过同一个坑）。
     改成轮询到规则真的没了，再断言——这样红的时候是「真没清」，不是「还没到点」。 */
  const cleared = await until(async () => (await EV6(`document.querySelectorAll('#linkPairs .pair-row').length`)) === 0, 8000);
  check('导出后 8 秒内替换规则被清空', cleared, String(cleared));
  const afterExport = await EV6(`(() => ({
    rows: document.querySelectorAll('#linkPairs .pair-row').length,
    hint: (document.querySelector('#linkPairs .hint') || {}).textContent || ''
  }))()`);
  check('导出一次后替换规则被清空（不残留上次内容）', afterExport.rows === 0, JSON.stringify(afterExport));
  check('清空后给出空状态提示', /未添加替换规则/.test(afterExport.hint || ''), afterExport.hint);

  /* 真刷新一次：存档里也不该再有这组规则（下次打开就是这个状态） */
  await cdp6.send('Page.reload');
  await sleep(2200);
  const afterReload = await EV6(`(() => {
    const t = document.querySelector('#advToggle');
    const body = document.querySelector('#advBody');
    if (t && body && body.classList.contains('hidden')) t.click();
    return {
      rows: document.querySelectorAll('#linkPairs .pair-row').length,
      hasInput: !!document.querySelector('#linkPairs .p-from')
    };
  })()`);
  check('刷新后（= 下次打开）规则仍是空的，没有残留', afterReload.rows === 0 && !afterReload.hasInput,
    JSON.stringify(afterReload));

  /* 截图存档，给用户看实际效果：刷新后文件没了，先重新塞一次夹具 */
  const doc6b = await cdp6.send('DOM.getDocument', { depth: -1 });
  const q6b = await cdp6.send('DOM.querySelector', { nodeId: doc6b.root.nodeId, selector: '#fileInput' });
  await cdp6.send('DOM.setFileInputFiles', { files: [csv6], nodeId: q6b.nodeId });
  await sleep(2400);
  await EV6(`(() => {
    const pane = document.querySelector('button[data-pane="file"]');
    if (pane) pane.click();
    const body = document.querySelector('#advBody');
    if (body && body.classList.contains('hidden')) document.querySelector('#advToggle').click();
    // 再补一组规则，把「旧链接」下拉的样子截进去
    const add = document.querySelector('#addPair');
    if (add && !document.querySelector('#linkPairs .p-from')) add.click();
    const anchor = document.querySelector('#langInfo') || document.querySelector('#langPin');
    if (anchor) anchor.scrollIntoView({ block: 'center' });

  })()`);
  await sleep(900);
  const shot = await cdp6.send('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(EXT, 'docs', 'screenshots', '');
  try {
    fs.mkdirSync(shotPath, { recursive: true });
    fs.writeFileSync(path.join(shotPath, '20261104-lang-link-dropdown.png'), Buffer.from(shot.data, 'base64'));
    ok('截图存档：docs/screenshots/20261104-lang-link-dropdown.png');
  } catch (e) { bad('截图存档失败 → ' + e.message); }
  /* [7] 文案源：老存档自动升级，用户自定义的不许动 */
  console.log('\n[7] 文案源：默认四条、老存档自动升级、自定义保持原样');
  const fresh = await EV6("(() => { const t = document.querySelector('#copyUrls'); const v = t ? t.value : ''; return { v: v, n: v.split('\\n').filter(Boolean).length }; })()");
  check('新装/未改过时输入框里就有四条默认源', fresh.n === 4 && /jinrishici/.test(fresh.v) && /adviceslip/.test(fresh.v), JSON.stringify(fresh));
  await EV6("chrome.storage.local.set({'m01.lastConfig': {adv:{copyUrls:'https://v1.hitokoto.cn/?encode=json\\nhttps://api.quotable.io/random'}}})");
  await cdp6.send('Page.reload');
  await sleep(2600);
  const mig = await EV6("(() => { const t = document.querySelector('#copyUrls'); const v = t ? t.value : ''; return { v: v, n: v.split('\\n').filter(Boolean).length }; })()");
  check('老存档（只有两条老默认）自动升级成四条', mig.n === 4 && /jinrishici/.test(mig.v), JSON.stringify(mig));
  check('升级后包含 AdviceSlip', /adviceslip/.test(mig.v), mig.v);

  /* 截一张文案源面板的图存档：四条源都在输入框里 */
  await EV6("(() => { const p = document.querySelector('button[data-pane=\"file\"]'); if (p) p.click(); const b = document.querySelector('#advBody'); if (b && b.classList.contains('hidden')) document.querySelector('#advToggle').click(); const t = document.querySelector('#copyUrls'); if (t) t.scrollIntoView({ block: 'center' }); })()");
  await sleep(800);
  const srcShot = await cdp6.send('Page.captureScreenshot', { format: 'png' });
  try {
    fs.writeFileSync(path.join(EXT, 'docs', 'screenshots', '20261104-copy-sources.png'), Buffer.from(srcShot.data, 'base64'));
    ok('截图存档：docs/screenshots/20261104-copy-sources.png');
  } catch (e) { bad('截图存档失败 → ' + e.message); }

  await EV6("chrome.storage.local.set({'m01.lastConfig': {adv:{copyUrls:'https://v1.hitokoto.cn/?encode=json\\nhttps://my-own.example.com/copy.json'}}})");
  await cdp6.send('Page.reload');
  await sleep(2600);
  const keep = await EV6("(() => { const t = document.querySelector('#copyUrls'); return t ? t.value : ''; })()");
  check('用户自己加过源的不被覆盖', /my-own\.example\.com/.test(keep) && !/jinrishici/.test(keep), keep);

  /* [8] 真导出一次：每个语言位都得是长文案，且条与条不重复
     规模对齐用户真实文件：10 个语言位（Default + Additional 1..9）× 56 条广告 */
  console.log('\n[8] 导出文件里每个语言位的文案都够长、互不重复（10 语言位 × 56 条）');
  const SLOTS8 = 9;
  const ROWS8 = 56;
  const cHead = ['Ad ID', 'Ad Name', 'Campaign Name', 'Ad Set Name', 'Default Language', 'Title', 'Body',
    'Link Description', 'Link'];
  for (let i = 1; i <= SLOTS8; i++) {
    cHead.push(`Additional Language ${i}`, `Additional Title ${i}`, `Additional Body ${i}`,
      `Additional Link Description ${i}`, `Additional Link ${i}`);
  }
  /* 素材两列放在最后：给 [9] 用（有素材列才谈得上「随机素材」） */
  cHead.push('Image Hash', 'Video ID');
  const IMG8 = cHead.length - 2;
  const VID8 = cHead.length - 1;
  const cRows = [];
  for (let i = 1; i <= ROWS8; i++) {
    const r = new Array(cHead.length).fill('');
    r[0] = `23859000${String(1000 + i)}`;
    r[1] = `多语言广告${i}`;
    r[2] = '系列A';
    r[3] = '组A';
    r[4] = 'English';
    r[5] = 'Short';
    r[6] = 'Shop today.';
    r[7] = 'Deal';
    r[8] = `https://lang.example/en${i}`;
    for (let s = 1; s <= SLOTS8; s++) {
      r[4 + s * 5] = 'English';
      r[5 + s * 5] = 'Short';
      r[6 + s * 5] = 'Shop today.';
      r[7 + s * 5] = 'Deal';
      r[8 + s * 5] = `https://lang.example/en${i}-${s}`;
    }
    cRows.push(r.map((v) => (/[",\n]/.test(String(v)) ? `"${v.replace(/"/g, '""')}"` : v)).join(','));
  }
  cRows.forEach((line, i) => {
    const cells = line.split(',');
    while (cells.length < cHead.length) cells.push('');
    cells[IMG8] = 'origimg' + i;
    cells[VID8] = '12023000012' + i;
    cRows[i] = cells.join(',');
  });
  const cPath = path.join(profile, 'copylen.csv');
  fs.writeFileSync(cPath, '\ufeff' + cHead.join(',') + '\n' + cRows.join('\n') + '\n', 'utf8');
  const doc8 = await cdp6.send('DOM.getDocument', { depth: -1 });
  const q8 = await cdp6.send('DOM.querySelector', { nodeId: doc8.root.nodeId, selector: '#fileInput' });
  await cdp6.send('DOM.setFileInputFiles', { files: [cPath], nodeId: q8.nodeId });
  await sleep(2200);
  const toggled = await EV6(`(() => {
    const set = (sel) => {
      const el = document.querySelector(sel);
      if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
      return el ? el.checked : null;
    };
    return { lang: set('input[data-adv="langRandom"]'), copy: set('input[data-adv="copyRandom"]') };
  })()`);
  check('语言洗牌与文案随机都打开了', toggled.lang === true && toggled.copy === true, JSON.stringify(toggled));
  await sleep(1200);
  await EV6(`document.querySelector('#paneSwitch button[data-pane="export"]').click()`);
  await EV6(`(() => { const s = document.querySelector('#outFormat'); s.value = 'csv'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(400);
  const before8 = await maxDownloadId(cdp6);
  await EV6(`document.querySelector('#btnExport').click()`);
  await sleep(700);
  const m8 = await EV6(`!document.querySelector('#modal').classList.contains('hidden') && !document.querySelector('#modalOk').classList.contains('hidden')`);
  if (m8) await EV6(`document.querySelector('#modalOk').click()`);
  const dl8 = await waitDownloads(cdp6, 20000, before8);
  const csv8 = (dl8 || []).find((x) => /\.csv$/.test(x.name || '') && x.state === 'complete');
  check('长文案用例导出成功', !!csv8, JSON.stringify(dl8 && dl8.slice(0, 3)));

  const parseCsv = (text) => {
    const out = [];
    let row = [], cell = '', q = false;
    const s = text.replace(/^\ufeff/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); out.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); out.push(row); }
    return out;
  };
  let bodies8 = [], titles8 = [], descs8 = [];
  if (csv8) {
    const dlPath = path.join(dlDir, csv8.name);
    const grid = parseCsv(fs.readFileSync(dlPath, 'utf8'));
    const hdr = grid[0] || [];
    const bi = hdr.indexOf('Body');
    const ti = hdr.indexOf('Title');
    const di = hdr.indexOf('Link Description');
    const slots8 = [0];
    for (let i = 1; i <= 9; i++) if (hdr.indexOf(`Additional Body ${i}`) >= 0) slots8.push(i);
    for (const r of grid.slice(1)) {
      for (const s of slots8) {
        const off = s * 5;
        if (s > 0 && !String(r[hdr.indexOf(`Additional Language ${s}`)] || '').trim()) continue;
        bodies8.push(String(r[bi + off] || ''));
        titles8.push(String(r[ti + off] || ''));
        descs8.push(String(r[di + off] || ''));
      }
    }
  }
  check('导出的正文全部 ≥100 字', bodies8.length > 0 && bodies8.every((b) => b.length >= 100),
    JSON.stringify(bodies8.map((b) => b.length).slice(0, 12)));
  if (bodies8.length) {
    const lens8 = bodies8.map((b) => b.length);
    console.log('    · 语言位文案 ' + bodies8.length + ' 段｜最短 ' + Math.min(...lens8) +
      '｜平均 ' + Math.round(lens8.reduce((a, b) => a + b, 0) / lens8.length) +
      '｜不重复 ' + new Set(bodies8).size + '/' + bodies8.length +
      '｜描述最短 ' + Math.min(...descs8.map((d) => d.length)));
    console.log('    · 示例：' + bodies8[0].slice(0, 70) + '…');
  }
  check('导出文件里没有「Shop today.」这种一句式', !bodies8.some((b) => /^Shop today\.?$/.test(b.trim())),
    JSON.stringify(bodies8.slice(0, 3)));
  check('同一份文件里正文大多不重复', new Set(bodies8).size >= Math.ceil(bodies8.length * 0.7),
    `${new Set(bodies8).size}/${bodies8.length}`);
  check('标题保持简短（≤60 字）', titles8.every((t) => t.length <= 60), JSON.stringify(titles8.slice(0, 5)));
  check('链接描述都写进去了（≥20 字）', descs8.length > 0 && descs8.every((d) => d.length >= 20),
    JSON.stringify(descs8.map((d) => d.length).slice(0, 12)));

  /* [9] 素材随机的界面接线：贴池 → 计数更新 → 提示冲突 */
  console.log('\n[9] 素材随机（过审用）界面接线');
  await EV6(`(() => {
    const t = document.querySelector('#mediaPool');
    t.value = 'aaaa1111bbbb2222cccc3333dddd4444\\n120230000123456\\nsocks-01.jpg';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(600);
  const poolHint = await EV6(`document.querySelector('#mediaPoolHint').textContent`);
  check('素材池认出一图一视频，文件名不计入', /池：1 图 \/ 1 视频/.test(poolHint) && /另有 1 个本地文件名/.test(poolHint), poolHint);
  const randomOff = await EV6(`({ checked: document.querySelector('#mediaRandom').checked, changed: FBWorkbench.state.result.mediaRandom, hint: document.querySelector('#mediaAssignHint').textContent })`);
  check('填池后随机替换仍默认关闭且0条', !randomOff.checked && randomOff.changed === 0 && /已关闭/.test(randomOff.hint), JSON.stringify(randomOff));
  const dirBtn = await EV6(`!!document.querySelector('#mediaPickDir') && !!document.querySelector('#mediaDir')`);
  check('文件夹选择按钮已接上', dirBtn === true, String(dirBtn));

  /* 从 BM 商用素材文件夹拉取：没开 Ads Manager 时要给人话提示，而不是静默 */
  const pullWired = await EV6(`(() => {
    const f = document.querySelector('#mediaFolder');
    const b = document.querySelector('#mediaPull');
    if (!f || !b) return false;
    f.value = 'https://business.facebook.com/latest/settings/creative_folders/?asset_id=1900000000000070';
    b.click();
    return true;
  })()`);
  check('素材文件夹拉取按钮已接上', pullWired === true);
  await sleep(900);
  const pullHint = await EV6(`document.querySelector('#mediaPullHint').textContent`);
  check('没开 Ads Manager 时提示为什么拉不到',
    /Ads Manager|没找到/.test(pullHint), pullHint);
  /* 素材库链接：必须认 object_id，不能把 ad_account 当文件夹编号 */
  check('拉取失败时带上文件夹编号', /1900000000000070/.test(pullHint), pullHint.slice(0, 120));

  const diagFlow = await EV6(`(() => {
    const f = document.querySelector('#mediaFolder');
    const b = document.querySelector('#mediaDiag');
    if (!f || !b) return 'no-diag';
    f.value = 'https://business.facebook.com/asset_library/business_creatives/?ad_account=120231056325880289&object_id=1900000000000071&biz_sel=1';
    b.click();
    return 'clicked';
  })()`);
  check('诊断按钮存在并已接线', diagFlow === 'clicked', diagFlow);
  await sleep(1200);
  const diagHint = await EV6(`document.querySelector('#mediaPullHint').textContent`);
  check('诊断认 URL 里的 object_id（不是 ad_account）',
    /1900000000000071/.test(diagHint) && !/120231056325880289/.test(diagHint), diagHint.slice(0, 160));

  /* 三种素材来源：默认为 A（页面抓包），切换时只显示对应那一排 */
  const modeInit = await EV6(`(() => {
    const sel = document.querySelector('#mediaMode');
    const rows = ['mediaRowCapture', 'mediaRowList', 'mediaRowBm'].map(id => {
      const el = document.querySelector('#' + id);
      return el ? !el.classList.contains('hidden') : null;
    });
    return { value: sel ? sel.value : null, opts: sel ? sel.options.length : 0, rows };
  })()`);
  check('素材来源默认为 A（页面抓包）', modeInit.value === 'capture', JSON.stringify(modeInit));
  check('三个来源都给了，默认只显示 A 那一排',
    modeInit.opts === 3 && modeInit.rows[0] === true && modeInit.rows[1] === false && modeInit.rows[2] === false,
    JSON.stringify(modeInit));

  const modeSwitch = await EV6(`(async () => {
    const sel = document.querySelector('#mediaMode');
    const out = {};
    for (const v of ['list', 'bm', 'capture']) {
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));
      out[v] = ['mediaRowCapture', 'mediaRowList', 'mediaRowBm'].map(id => !document.querySelector('#' + id).classList.contains('hidden'));
    }
    return out;
  })()`);
  check('切到 B 只显示清单那一排', JSON.stringify(modeSwitch.list) === '[false,true,false]', JSON.stringify(modeSwitch.list));
  check('切到 C 只显示 BM 那一排', JSON.stringify(modeSwitch.bm) === '[false,false,true]', JSON.stringify(modeSwitch.bm));
  check('切回 A 只显示抓包那一排', JSON.stringify(modeSwitch.capture) === '[true,false,false]', JSON.stringify(modeSwitch.capture));

  check('「用刚打开的文件夹」按钮已接上',
    (await EV6(`!!document.querySelector('#mediaCapture')`)) === true);

  const onlySync = await EV6(`(() => {
    const a = document.querySelector('#mediaOnlyEmpty');
    const b = document.querySelector('#mediaOnlyEmptyB');
    a.checked = false; a.dispatchEvent(new Event('change', { bubbles: true }));
    const s1 = b.checked;
    b.checked = true; b.dispatchEvent(new Event('change', { bubbles: true }));
    return { afterA: s1, afterB: a.checked };
  })()`);
  check('「只补空白」两个勾选框联动', onlySync.afterA === false && onlySync.afterB === true, JSON.stringify(onlySync));

  /* 只有手动开随机后，随机结果与「清空素材引用」才存在冲突。 */
  await EV6(`(() => {
    const random = document.querySelector('#mediaRandom'); random.checked = true; random.dispatchEvent(new Event('change', { bubbles: true }));
    const only = document.querySelector('#mediaOnlyEmpty');
    if (only && only.checked) { only.checked = false; only.dispatchEvent(new Event('change', { bubbles: true })); }
    const d = document.querySelector('#optMedia'); d.checked = true; d.dispatchEvent(new Event('change', { bubbles: true }));
    const s = document.querySelector('select[data-adv="mediaRefs"]'); s.value = 'auto'; s.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(700);
  const mediaIssue = await EV6(`(() => {
    const t = document.body.innerText;
    return /素材随机.*清空|清空.*素材随机/.test(t);
  })()`);
  check('随机素材 + 清空引用时给出红字提示', mediaIssue === true, String(mediaIssue));

  /* 截图存档：素材随机这一块长什么样（回到「文件·规则」页、展开高级区） */
  await EV6(`(() => {
    document.querySelector('#paneSwitch button[data-pane="file"]').click();
    const adv = document.querySelector('#advToggle');
    if (adv && document.querySelector('#advBody').classList.contains('hidden')) adv.click();
    const d = document.querySelector('#secMedia details');
    if (d) d.open = true;
    return true;
  })()`);
  await sleep(2600);
  await EV6(`(() => {
    const el = document.querySelector('#mediaPool');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await sleep(600);
  await cdp6.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 820, deviceScaleFactor: 2, mobile: false });
  await sleep(400);
  const shotMedia = await cdp6.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(process.cwd(), 'docs', 'screenshots', '20261105-media-pool.png'), Buffer.from(shotMedia.data, 'base64'));
  check('截图存档：docs/screenshots/20261105-media-pool.png', true);

  try { await cdp6.close(); } catch {}
}

console.log('\n' + '─'.repeat(52));
console.log(fails ? `✗ ${fails} 项失败` : '✓ 导出器功能验收全部通过');
try { child.kill(); } catch {}
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
setTimeout(() => process.exit(fails ? 1 : 0), 400);
