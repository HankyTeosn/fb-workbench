/* 01/workbench.js 里三块「告诉用户到底发生了什么」的界面文案：
     hostOfLink         把任意链接抠成域名（补协议、剥 www、小写）
     renderLinkDomains  按域名归堆 + 点一下变成一条替换规则
     renderLinkHit      替换规则到底命中了几处
     renderLangInfo     这份文件有几个语言位、几条多语言广告、有没有坏值
   跑：node tools/verify-m01-link-lang-ui.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function eq(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fails.push(name + '：期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function ok(name, cond) {
  if (cond) { pass++; return; }
  fails.push(name);
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：源码里没有「' + needle + '」');
}

function sliceBalanced(sig) {
  const i = SRC.indexOf(sig);
  if (i < 0) throw new Error('源码里找不到：' + sig);
  let j = SRC.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(i, k + 1); }
  }
  throw new Error('花括号没配平：' + sig);
}

const HOST = sliceBalanced('function hostOfLink(u) {');
const DOMAINS = sliceBalanced('function renderLinkDomains() {');
const HIT = sliceBalanced('function renderLinkHit() {');
const LANG = sliceBalanced('function renderLangInfo() {');

/* ---------- 极简假 DOM ---------- */
function mkEl(tag, attrs) {
  const el = {
    tag: tag, _cls: [], children: [], listeners: {}, _text: '',
    dataset: {}, attrs: Object.assign({}, attrs || {}),
    get className() { return el._cls.join(' '); },
    set className(v) { el._cls = String(v).split(/\s+/).filter(Boolean); },
    classList: {
      add: (c) => { if (el._cls.indexOf(c) < 0) el._cls.push(c); },
      remove: (c) => { el._cls = el._cls.filter((x) => x !== c); },
      contains: (c) => el._cls.indexOf(c) >= 0,
      toggle: (c, on) => { if (on === undefined) on = !el.classList.contains(c); if (on) el.classList.add(c); else el.classList.remove(c); },
    },
    get textContent() { return el._text; },
    set textContent(v) { el._text = String(v); el.children.length = 0; },
    appendChild(c) { el.children.push(c); return c; },
    addEventListener(ev, fn) { (el.listeners[ev] = el.listeners[ev] || []).push(fn); },
    fire(ev) { (el.listeners[ev] || []).forEach((f) => f({ stopPropagation() {} })); },
  };
  return el;
}

function boot(o) {
  const opts = o || {};
  const els = {
    linkDomains: mkEl('div'),
    linkScanHint: mkEl('div'),
    linkHit: mkEl('div'),
    langInfo: mkEl('div'),
  };
  if (opts.noDomains) els.linkDomains = null;
  if (opts.noHint) els.linkScanHint = null;
  if (opts.noHit) els.linkHit = null;
  if (opts.noLang) els.langInfo = null;

  const calls = { pairs: 0, recompute: 0 };
  const links = opts.links || [];
  const lang = opts.lang || {};
  const E = {
    findLanguageColumns: (headers) => opts.slots ? opts.slots(headers) : [],
    languagesInRows: () => (lang.langs || []),
    unsupportedLangCells: () => (lang.bad || []),
  };
  const state = {
    headers: opts.headers || [],
    rows: opts.rows || [],
    result: opts.result || null,
    linkPairs: opts.linkPairs ? opts.linkPairs.slice() : [],
  };
  const h = (tag, attrs) => {
    const el = mkEl(tag, attrs);
    if (attrs && attrs.text !== undefined) el._text = String(attrs.text);
    if (attrs && attrs.class) el.className = attrs.class;
    return el;
  };
  const body = [
    'var els = __els, state = __state, E = __E, h = __h;',
    'var fileLinkOptions = __fileLinkOptions;',
    'var renderLinkPairs = __renderLinkPairs;',
    'var recompute = __recompute;',
    HOST, DOMAINS, HIT, LANG,
    'return { hostOfLink, renderLinkDomains, renderLinkHit, renderLangInfo };',
  ].join('\n');
  const mod = new Function(
    '__els', '__state', '__E', '__h', '__fileLinkOptions', '__renderLinkPairs', '__recompute', body,
  )(els, state, E, h, () => links, () => { calls.pairs++; }, () => { calls.recompute++; });
  return { mod, els, state, calls };
}

/* ================= [1] hostOfLink ================= */
{
  const { mod } = boot();
  eq('[1] 标准 URL', mod.hostOfLink('https://www.facebook.com/abc'), 'facebook.com');
  eq('[1] 没有协议自动补', mod.hostOfLink('example.com/path'), 'example.com');
  eq('[1] 大写转小写', mod.hostOfLink('HTTPS://EXAMPLE.COM/X'), 'example.com');
  eq('[1] 剥 www 只剥开头', mod.hostOfLink('https://www.www.a.com'), 'www.a.com');
  eq('[1] http 也认', mod.hostOfLink('http://a.cn'), 'a.cn');
  eq('[1] 前后空格', mod.hostOfLink('  a.cn  '), 'a.cn');
  eq('[1] 空串给空', mod.hostOfLink(''), '');
  eq('[1] null 给空', mod.hostOfLink(null), '');
  eq('[1] 认不出给空', mod.hostOfLink('ht tp://bad space'), '');
  eq('[1] 只有域名也算', mod.hostOfLink('sub.a.co.uk:8080/x'), 'sub.a.co.uk');
}

/* ================= [2] renderLinkDomains ================= */
{
  const { mod, els } = boot({
    noDomains: true,
    headers: ['Link'], rows: [['x']],
  });
  let threw = null;
  try { mod.renderLinkDomains(); } catch (e) { threw = e; }
  eq('[2] 没有容器不抛', threw && threw.message, null);
}
{
  const { mod, els } = boot({ headers: [], rows: [['x']], links: [{ url: 'a.cn' }] });
  mod.renderLinkDomains();
  eq('[2] 没表头就清空', els.linkDomains.children.length, 0);
  eq('[2] 没表头不留提示', els.linkScanHint.textContent, '');
}
{
  const { mod, els } = boot({
    headers: ['Link'], rows: [['a'], ['b']], links: [],
  });
  mod.renderLinkDomains();
  eq('[2] 一个链接都没有也要说', els.linkScanHint.textContent, '文件里没读到 http(s) 链接（2 行 / 链接候选 0 个）');
  eq('[2] 没域名就不画按钮', els.linkDomains.children.length, 0);
}
{
  const { mod, els } = boot({
    headers: ['Link'], rows: [['a']],
    links: [
      { url: 'https://a.cn/1', count: 1 },
      { url: 'https://b.cn/1', count: 4 },
      { url: 'https://a.cn/2', count: 2 },
      { url: 'https://c.cn/1', count: 1 },
    ],
  });
  mod.renderLinkDomains();
  eq('[2] 提示说清几个域名', els.linkScanHint.textContent, '文件里出现 3 个域名，点一下就把「旧链接」填成它');
  /* 第一条是说明段落，后面才是按钮。同一域名多条链接的 count 要累加（a.cn 是 1+2=3） */
  const btns = els.linkDomains.children.filter((c) => c.tag === 'button');
  eq('[2] 三个域名三个按钮', btns.length, 3);
  eq('[2] 按出现次数倒序且同域名累加', btns.map((b) => b._text), ['b.cn ×4', 'a.cn ×3', 'c.cn ×1']);
  eq('[2] 说明段落在最前', els.linkDomains.children[0].tag, 'p');
}
{
  const { mod, els } = boot({
    headers: ['Link'], rows: [['a']],
    links: [
      { url: 'https://a.cn/1' },
      { url: 'https://b.cn/1' },
      { url: 'https://c.cn/1' },
      { url: 'https://d.cn/1' },
      { url: 'https://e.cn/1' },
      { url: 'https://f.cn/1' },
      { url: 'https://g.cn/1' },
      { url: 'https://h.cn/1' },
      { url: 'https://i.cn/1' },
      { url: 'https://j.cn/1' },
      { url: 'https://k.cn/1' },
      { url: 'https://l.cn/1' },
      { url: 'https://m.cn/1' },
      { url: 'https://n.cn/1' },
    ],
  });
  mod.renderLinkDomains();
  const btns = els.linkDomains.children.filter((c) => c.tag === 'button');
  eq('[2] 最多画 12 个', btns.length, 12);
}
{
  const { mod, els, state, calls } = boot({
    headers: ['Link'], rows: [['a']],
    links: [{ url: 'https://a.cn/1' }, { url: 'https://b.cn/1' }],
    linkPairs: [{ from: 'a.cn', to: 'new.cn' }],
  });
  mod.renderLinkDomains();
  const btns = els.linkDomains.children.filter((c) => c.tag === 'button');
  eq('[2] 已经在规则里的打 on', btns[0].classList.contains('on'), true);
  eq('[2] 没加的没有 on', btns[1].classList.contains('on'), false);
  eq('[2] 已用的 title 说明', btns[0].attrs.title, '已经在规则里了');
  eq('[2] 未用的 title 带域名', btns[1].attrs.title, '把 b.cn 加成替换规则的「旧链接」');
  btns[1].fire('click');
  eq('[2] 点了就加一条规则', state.linkPairs.length, 2);
  eq('[2] 新规则 to 是空串', state.linkPairs[1], { from: 'b.cn', to: '' });
  eq('[2] 重画规则列表', calls.pairs, 1);
  eq('[2] 触发重算', calls.recompute, 1);
}
{
  const { mod, els, state, calls } = boot({
    headers: ['Link'], rows: [['a']],
    links: [{ url: 'https://a.cn/1' }],
    linkPairs: [{ from: 'a.cn', to: 'new.cn' }],
  });
  mod.renderLinkDomains();
  const btn = els.linkDomains.children.filter((c) => c.tag === 'button')[0];
  btn.fire('click');
  eq('[2] 已有的再加不会重复', state.linkPairs.length, 1);
  eq('[2] 也不会白重画', calls.pairs, 0);
}

/* ================= [3] renderLinkHit ================= */
{
  const { mod, els } = boot({ noHit: true });
  let threw = null;
  try { mod.renderLinkHit(); } catch (e) { threw = e; }
  eq('[3] 没有元素不抛', threw && threw.message, null);
}
{
  const { mod, els } = boot({ result: null });
  mod.renderLinkHit();
  eq('[3] 没有结果就清空', els.linkHit.textContent, '');
  eq('[3] 也藏起来', els.linkHit.classList.contains('hidden'), true);
}
{
  const { mod, els } = boot({ result: { linkPairs: [], linkReplaced: 0 } });
  mod.renderLinkHit();
  eq('[3] 没填规则也藏', els.linkHit.classList.contains('hidden'), true);
}
{
  const { mod, els } = boot({ result: { linkPairs: [{ from: 'a.cn' }], linkReplaced: 5 } });
  mod.renderLinkHit();
  eq('[3] 有命中就露出来', els.linkHit.classList.contains('hidden'), false);
  eq('[3] 文案报数与组数', els.linkHit.textContent, '已替换 5 处（1 组规则生效）');
  eq('[3] 有命中不标黄', els.linkHit.classList.contains('warn'), false);
}
{
  const { mod, els } = boot({ result: { linkPairs: [{ from: 'a.cn' }, { from: 'b.cn' }], linkReplaced: 0 } });
  mod.renderLinkHit();
  eq('[3] 一处没匹配要说清', els.linkHit.textContent,
    '规则填了，但这 2 组在勾选的行里一处都没匹配上——检查协议、结尾斜杠、查询参数，或只填域名片段');
  eq('[3] 标黄提醒', els.linkHit.classList.contains('warn'), true);
}

/* ================= [4] renderLangInfo ================= */
{
  const { mod } = boot({ noLang: true });
  let threw = null;
  try { mod.renderLangInfo(); } catch (e) { threw = e; }
  eq('[4] 没有元素不抛', threw && threw.message, null);
}
{
  const { mod, els } = boot({ headers: ['Default Language'], slots: () => [] });
  mod.renderLangInfo();
  eq('[4] 一个语言位都没有要说清', els.langInfo.textContent,
    '这份文件没有多语言列（Default Language / Additional Language 1-9 都没找到），开关开了也不会动。');
}
{
  const { mod, els } = boot({
    headers: ['Default Language', 'Additional Language 1'],
    slots: () => [{ index: 0 }, { index: 1 }],
    rows: [['en', 'ja'], ['en', ''], ['en', '  ']],
    lang: { langs: ['en', 'ja'], bad: [] },
  });
  mod.renderLangInfo();
  eq('[4] 两个语言位、仅一条多语言', els.langInfo.textContent,
    '检测到 2 个语言位，其中 1 条是多语言广告（有 ≥2 个语言位）。文件里实际出现 2 种语言，「固定语言」下拉就列这些。');
}
{
  const { mod, els } = boot({
    headers: ['Default Language', 'Additional Language 1'],
    slots: () => [{ index: 0 }, { index: 1 }],
    rows: [['en', '']],
    lang: { langs: [], bad: [] },
  });
  mod.renderLangInfo();
  eq('[4] 没读到语言值要说', els.langInfo.textContent,
    '检测到 2 个语言位，其中 0 条是多语言广告（有 ≥2 个语言位）。文件里没读到语言值，「固定语言」下拉现在是空的。');
}
{
  const { mod, els } = boot({
    headers: ['Default Language', 'Additional Language 1'],
    slots: () => [{ index: 0 }, { index: 1 }],
    rows: [['en', 'ja']],
    lang: { langs: ['en', 'ja'], bad: [{ value: 'xx-YY' }, { value: 'zz' }] },
  });
  mod.renderLangInfo();
  ok('[4] 有坏值要报数', els.langInfo.textContent.indexOf('表里已有 2 处语言值 FB 不接受') >= 0);
  ok('[4] 举第一个例子', els.langInfo.textContent.indexOf('如「xx-YY」') >= 0);
  ok('[4] 说明会被拦', els.langInfo.textContent.indexOf('导入会被拦') >= 0);
}
{
  const { mod, els } = boot({
    headers: ['Default Language', 'Additional Language 1'],
    slots: () => [{ index: 0 }, { index: 1 }],
    rows: [],
    lang: {},
  });
  mod.renderLangInfo();
  ok('[4] 没行也给一句', els.langInfo.textContent.indexOf('0 条是多语言广告') >= 0);
  ok('[4] 没行不调 languagesInRows（走空数组）', els.langInfo.textContent.indexOf('没读到语言值') >= 0);
}

/* ================= [5] 源码守护 ================= */
{
  has('[5] 补协议', HOST, "/^[a-z][a-z0-9+.-]*:\\/\\//i.test(s) ? s : 'https://' + s");
  has('[5] 剥 www 不区分大小写', HOST, ".replace(/^www\\./i, '').toLowerCase()");
  has('[5] 认不出给空串', HOST, '} catch (e) { return \'\'; }');
  has('[5] 先清空再判断', DOMAINS, "els.linkDomains.textContent = '';");
  has('[5] 同时清提示', DOMAINS, "if (els.linkScanHint) els.linkScanHint.textContent = '';");
  has('[5] 没有行也没有表头就返回', DOMAINS, 'if (!state.rows.length || !state.headers.length) return;');
  has('[5] 抠不出域名就跳过', DOMAINS, 'if (!host) return;');
  has('[5] 按出现次数倒序', DOMAINS, 'Object.keys(tally).sort(function (a, b) { return tally[b] - tally[a]; })');
  has('[5] 最多 12 个', DOMAINS, 'hosts.slice(0, 12).forEach');
  has('[5] 已有的不重复加', DOMAINS, "if (state.linkPairs.some(function (p) { return (p.from || '') === host; })) return;");
  has('[5] 命中为 0 才标黄', HIT, "el.classList.toggle('warn', !n);");
  has('[5] 没规则就藏起来', HIT, "el.classList.add('hidden');\n      return;");
  has('[5] 语言位少于 2 就解释', LANG, 'if (slots.length < 2) {');
  has('[5] 空值算没填', LANG, "String(r[s.index] == null ? '' : r[s.index]).trim()");
  has('[5] 坏值只举一处', LANG, "' 表里已有 ' + bad.length + ' 处语言值 FB 不接受（如「' + bad[0].value + '」），'");
}

reported = true;
if (!fails.length) {
  console.log('✓ 链接与语言界面全部通过（' + pass + ' 项）');
} else {
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 链接与语言界面：' + fails.length + ' 项失败');
  process.exitCode = 1;
}
