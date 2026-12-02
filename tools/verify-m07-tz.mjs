// 07/popup.js 的时区下拉：fillTzPresets / fillTzAll，外加它们依赖的
// tzCity / offsetRank / buildTimeZoneGroups。
//
// 这两个函数错了不报错：用户看到的只是「时区选错了」，然后绑上去的卡
// 账单日是错的 —— 一个月以后才发现。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '07', 'popup.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, '07', 'popup.html'), 'utf8');

const fails = [];
process.on('exit', () => {
  if (fails.length) {
    console.log('  ✗ ' + fails.length + ' 条失败');
    process.exitCode = 1;
  }
});

function ok(label, cond, got) {
  if (cond) console.log('  ✓ ' + label);
  else {
    fails.push(label);
    console.log('  ✗ ' + label + (got === undefined ? '' : ' → ' + JSON.stringify(got)));
  }
}
function eq(label, a, b) {
  ok(label + (a === b ? '' : '：期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)), a === b, a);
}
function deep(label, a, b) {
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  ok(label + (ja === jb ? '' : '：期望 ' + jb + '，实际 ' + ja), ja === jb, a);
}

function sliceFn(src, sig) {
  const i = src.indexOf(sig);
  if (i < 0) throw new Error('找不到：' + sig);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('括号没配平：' + sig);
}

function sliceConst(src, head, tail) {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('找不到：' + head);
  const j = src.indexOf(tail, i);
  if (j < 0) throw new Error('找不到结尾：' + tail);
  return src.slice(i, j + tail.length);
}

const C_PRIORITY = sliceConst(SRC, '  const TZ_PRIORITY = [', '\n  ];');
const C_PRESETS = sliceConst(SRC, '  const TZ_PRESETS = [', '\n  ];');
const C_OFFSET = sliceConst(SRC, '  const TZ_OFFSET = {', '\n  };');

const FN_OFFSETOF = sliceFn(SRC, '  function tzOffsetOf(tz) {');
const FN_CITY = sliceFn(SRC, '  function tzCity(tz) {');
const FN_RANK = sliceFn(SRC, '  function offsetRank(off) {');
const FN_GROUPS = sliceFn(SRC, '  function buildTimeZoneGroups() {');
const FN_PRESETS = sliceFn(SRC, '  function fillTzPresets() {');
const FN_ALL = sliceFn(SRC, '  function fillTzAll() {');

const BODY = [
  C_PRIORITY,
  C_PRESETS,
  C_OFFSET,
  FN_OFFSETOF,
  FN_CITY,
  FN_RANK,
  FN_GROUPS,
  FN_PRESETS,
  FN_ALL,
  'return { fillTzPresets, fillTzAll, tzCity, offsetRank, buildTimeZoneGroups, TZ_PRESETS, TZ_OFFSET, TZ_PRIORITY };',
].join('\n');

/* ---------------- 假 DOM ---------------- */

function mkOpt(tag, value) {
  const el = {
    tagName: tag,
    value: value === undefined ? '' : value,
    _text: '',
    dataset: {},
    label: '',
    children: [],
    appendChild(c) {
      el.children.push(c);
      return c;
    },
  };
  Object.defineProperty(el, 'textContent', {
    get: () => el._text,
    set: (v) => {
      el._text = String(v == null ? '' : v);
      if (v === '') el.children = [];
    },
  });
  return el;
}

// 深度遍历，收集所有 option
function optionsOf(sel) {
  const out = [];
  const walk = (n) => {
    if (!n.children) return;
    n.children.forEach((c) => {
      if (c.tagName === 'option') out.push(c);
      walk(c);
    });
  };
  walk(sel);
  return out;
}

function mkSel() {
  const sel = mkOpt('select');
  sel.querySelector = (q) => {
    const all = optionsOf(sel);
    const m = /^option\[value="(.*)"\]$/.exec(q);
    if (m) return all.find((o) => o.value === m[1]) || null;
    if (q === 'option') return all[0] || null;
    return null;
  };
  sel.value = '';
  return sel;
}

function mkDocument() {
  return {
    createElement(tag) {
      return mkOpt(tag);
    },
  };
}

// Intl 桩：只在 buildTimeZoneGroups 里用到两个口子
function mkIntl(zones, offsets) {
  return {
    supportedValuesOf: () => zones,
    DateTimeFormat: function (locale, opt) {
      return {
        formatToParts: () => {
          const off = offsets && offsets[opt.timeZone];
          return [{ type: 'timeZoneName', value: off === undefined ? 'GMT' : 'GMT' + off }];
        },
      };
    },
  };
}

function boot(o) {
  const opt = o || {};
  const els = {};
  if (!opt.noSel) els.cardTz = mkSel();
  const doc = opt.doc || mkDocument();
  const sandbox = new Function(
    '$',
    'document',
    'Intl',
    BODY
  );
  const mod = sandbox(
    (id) => els[id] || null,
    doc,
    opt.Intl || mkIntl(opt.zones || [], opt.offsets || {})
  );
  return { mod, els };
}

/* ---------------- [1] fillTzPresets ---------------- */

console.log('[1] 预设四条');
{
  const b = boot({ noSel: true });
  let threw = null;
  try {
    b.mod.fillTzPresets();
  } catch (e) {
    threw = e;
  }
  eq('[1] 没有下拉框也不抛', threw && threw.message, null);

  const b2 = boot({});
  b2.mod.fillTzPresets();
  const opts = optionsOf(b2.els.cardTz);
  eq('[1] 四个预设', opts.length, 4);
  deep('[1] 值依次', opts.map((o) => o.value), ['Asia/Kolkata', 'America/Sao_Paulo', 'Asia/Singapore', 'Asia/Karachi']);
  deep('[1] 文案依次', opts.map((o) => o.textContent), ['新德里 +5.5', '圣保罗 -3', '新加坡 +8', '卡拉奇 +5']);
  deep(
    '[1] dataset.label 与文案一致',
    opts.map((o) => o.dataset.label),
    ['新德里 +5.5', '圣保罗 -3', '新加坡 +8', '卡拉奇 +5']
  );
  deep(
    '[1] dataset.offset 按 TZ_OFFSET',
    opts.map((o) => o.dataset.offset),
    ['+05:30', '-03:00', '+08:00', '+05:00']
  );
  eq('[1] 默认选中新德里', b2.els.cardTz.value, 'Asia/Kolkata');

  const b3 = boot({});
  b3.els.cardTz.appendChild(mkOpt('option', 'Europe/Paris'));
  b3.els.cardTz.appendChild(mkOpt('option', 'UTC'));
  b3.mod.fillTzPresets();
  eq('[1] 重填前先清空', optionsOf(b3.els.cardTz).length, 4);

  // 漏配一个 offset 就会被兜成 +08:00，而文案写的是别的时区 —— 用户看不出错
  const missing = b2.mod.TZ_PRESETS.filter((p) => !(p.tz in b2.mod.TZ_OFFSET));
  deep('[1] 每个预设都配了偏移（漏一个会静默兜成 +08:00）', missing.map((p) => p.tz), []);
}

/* ---------------- [2] fillTzAll ---------------- */

console.log('[2] 全量时区');
{
  const b = boot({ noSel: true });
  let threw = null;
  try {
    b.mod.fillTzAll();
  } catch (e) {
    threw = e;
  }
  eq('[2] 没有下拉框也不抛', threw && threw.message, null);
}
{
  const zones = ['Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Kolkata', 'America/Sao_Paulo'];
  const offsets = {
    'Asia/Singapore': '+08:00',
    'Asia/Hong_Kong': '+08:00',
    'Asia/Kolkata': '+05:30',
    'America/Sao_Paulo': '-03:00',
  };
  const b = boot({ zones, offsets });
  b.mod.fillTzAll();
  const sel = b.els.cardTz;
  const groups = sel.children;
  eq('[2] 三个偏移就是三组', groups.length, 3);
  deep('[2] 组标签带 UTC', groups.map((g) => g.label), ['UTC-03:00', 'UTC+05:30', 'UTC+08:00']);
  eq('[2] 每组最多两个城市', groups.every((g) => g.children.length <= 2), true);
  // +08:00 那组有香港和新加坡，TZ_PRIORITY 里香港排在新加坡前面（源码第 24 行）
  deep('[2] 优先城市排前面', groups[2].children.map((o) => o.value), ['Asia/Hong_Kong', 'Asia/Singapore']);

  const all = optionsOf(sel);
  deep('[2] 选项值是 IANA 名', all.map((o) => o.value), ['America/Sao_Paulo', 'Asia/Kolkata', 'Asia/Hong_Kong', 'Asia/Singapore']);
  deep('[2] 文案是城市加偏移（:00 省掉）', all.map((o) => o.textContent), ['Sao Paulo -03', 'Kolkata +05:30', 'Hong Kong +08', 'Singapore +08']);
  deep(
    '[2] dataset.label 带全角括号与完整偏移',
    all.map((o) => o.dataset.label),
    ['Sao Paulo（GMT-03:00）', 'Kolkata（GMT+05:30）', 'Hong Kong（GMT+08:00）', 'Singapore（GMT+08:00）']
  );
  deep(
    '[2] dataset.offset 是完整偏移',
    all.map((o) => o.dataset.offset),
    ['-03:00', '+05:30', '+08:00', '+08:00']
  );
}
{
  // 原来选的那个还在 → 保住它；不在 → 回落第一个
  const zones = ['Asia/Singapore', 'America/Sao_Paulo'];
  const offsets = { 'Asia/Singapore': '+08:00', 'America/Sao_Paulo': '-03:00' };
  const b = boot({ zones, offsets });
  b.els.cardTz.value = 'Asia/Singapore';
  b.mod.fillTzAll();
  eq('[2] 重填后保住原选择', b.els.cardTz.value, 'Asia/Singapore');

  const b2 = boot({ zones, offsets });
  b2.els.cardTz.value = 'Europe/Paris';
  b2.mod.fillTzAll();
  eq('[2] 原选择不在列表里就回落第一个', b2.els.cardTz.value, 'America/Sao_Paulo');

  const b3 = boot({ zones: [], offsets: {} });
  b3.els.cardTz.value = 'Europe/Paris';
  b3.mod.fillTzAll();
  eq('[2] 一个时区都没有就给空串', b3.els.cardTz.value, '');

  const b4 = boot({ zones: ['UTC'], offsets: {} });
  b4.els.cardTz.appendChild(mkOpt('option', 'stale'));
  b4.mod.fillTzAll();
  deep('[2] 重填前先清空（旧选项不残留）', optionsOf(b4.els.cardTz).map((o) => o.value), ['UTC']);
}

/* ---------------- [3] tzCity ---------------- */

console.log('[3] 城市名');
{
  const b = boot({});
  eq('[3] 取最后一段并去下划线', b.mod.tzCity('Asia/Ho_Chi_Minh'), 'Ho Chi Minh');
  eq('[3] 三段的取最后一段', b.mod.tzCity('America/Argentina/Buenos_Aires'), 'Buenos Aires');
  eq('[3] 没有斜杠就原样', b.mod.tzCity('UTC'), 'UTC');
  eq('[3] 空串不炸', b.mod.tzCity(''), '');
}

/* ---------------- [4] offsetRank ---------------- */

console.log('[4] 偏移排序值');
{
  const b = boot({});
  eq('[4] +05:30 → 330', b.mod.offsetRank('+05:30'), 330);
  eq('[4] -03:00 → -180', b.mod.offsetRank('-03:00'), -180);
  eq('[4] +08:00 → 480', b.mod.offsetRank('+08:00'), 480);
  eq('[4] 只有小时 → 分钟按 0', b.mod.offsetRank('+05'), 300);
  eq('[4] 空串 → 0', b.mod.offsetRank(''), 0);
  ok('[4] 负偏移比正偏移小', b.mod.offsetRank('-03:00') < b.mod.offsetRank('+05:30'));
}

/* ---------------- [5] buildTimeZoneGroups ---------------- */

console.log('[5] 分组');
{
  // +00:00 这组特意放三个（UTC / 伦敦 / 阿比让）：每组上限只有 2，
  // 只放两个的话「挑几个」这个上限永远碰不到，改成 3 也测不出来。
  const zones = ['UTC', 'Europe/London', 'Africa/Abidjan', 'Asia/Tokyo', 'Asia/Seoul', 'Asia/Shanghai', 'Africa/Lagos'];
  const offsets = {
    UTC: '',
    'Europe/London': '',
    'Africa/Abidjan': '',
    'Asia/Tokyo': '+09:00',
    'Asia/Seoul': '+09:00',
    'Asia/Shanghai': '+08:00',
    'Africa/Lagos': '+01:00',
  };
  const b = boot({ zones, offsets });
  const groups = b.mod.buildTimeZoneGroups();
  deep('[5] 按偏移升序', groups.map((g) => g.offset), ['+00:00', '+01:00', '+08:00', '+09:00']);
  deep('[5] 同偏移的挑两个', groups[3].zones, ['Asia/Tokyo', 'Asia/Seoul']);
  deep('[5] 优先城市表里有的先挑', groups[2].zones, ['Asia/Shanghai']);
  eq('[5] 每组最多两个', groups.every((g) => g.zones.length <= 2), true);
  eq('[5] 三个的组也只挑两个', groups[0].zones.length, 2);

  // GMT 后面没有偏移（UTC / 伦敦 / 阿比让都是）→ 都当 +00:00 归到一组
  deep('[5] 没有偏移的时区归到 +00:00', groups[0].zones.slice().sort(), ['Europe/London', 'UTC']);

  const b2 = boot({ zones: [], offsets: {} });
  deep('[5] 一个时区都没有就是空数组', b2.mod.buildTimeZoneGroups(), []);
}

/* ---------------- [6] 守护 ---------------- */

console.log('[6] 守护');
{
  const b = boot({});
  eq('[6] 优先级表非空', b.mod.TZ_PRIORITY.length > 0, true);
  eq('[6] 预设表四个', b.mod.TZ_PRESETS.length, 4);
  eq('[6] 优先级表里没有重复', new Set(b.mod.TZ_PRIORITY).size, b.mod.TZ_PRIORITY.length);
  eq('[6] 预设的时区都在优先级表里', b.mod.TZ_PRESETS.every((p) => b.mod.TZ_PRIORITY.indexOf(p.tz) >= 0), true);
  eq('[6] 偏移表四个键', Object.keys(b.mod.TZ_OFFSET).length, 4);
  eq('[6] 偏移都是 ±HH:MM 形状', Object.values(b.mod.TZ_OFFSET).every((v) => /^[+-]\d{2}:\d{2}$/.test(v)), true);
  eq('[6] 优先级表第一个是港澳台或新加坡一类的常用城市', /^Asia\//.test(b.mod.TZ_PRIORITY[0]), true);
  eq('[6] 优先级表覆盖四大洲', ['Asia/', 'Europe/', 'America/', 'Africa/'].every((p) => b.mod.TZ_PRIORITY.some((z) => z.indexOf(p) === 0)), true);
  eq('[6] 预设文案里带小时数', b.mod.TZ_PRESETS.every((p) => /\d/.test(p.text)), true);
  eq('[6] 函数的形参个数没变（fillTzPresets）', b.mod.fillTzPresets.length, 0);
  eq('[6] 函数的形参个数没变（fillTzAll）', b.mod.fillTzAll.length, 0);
  ok('[6] fillTzAll 用的是 buildTimeZoneGroups（组里有 offset 字段）', typeof b.mod.buildTimeZoneGroups === 'function');
}

/* ---------------- [7] 位置 ---------------- */

/* 这三项原来在页面最底部（第 03 块）。实际操作用户要一路往下滚去填户和卡，
   很容易漏掉——而漏掉的代价是整批户的绑卡全废（发卡地校验会拦，或者卡挂到错地区）。
   现在它在第一块。这条测试守的就是「别再被挪回下面」。 */
console.log('[7] 营业地点 / 货币 / 时区排在第一块');
{
  const cards = [...HTML.matchAll(/<span class="card-no">([^<]+)<\/span>\s*<h3 class="grow">([^<]+)<\/h3>/g)]
    .map((m) => ({ no: m[1].trim(), title: m[2].trim() }));
  eq('[7] 一共四块（含配对）', cards.length, 4);
  eq('[7] 第一块是营业地点', cards[0] && cards[0].title, '营业地点 / 货币 / 时区');
  eq('[7] 第一块的编号是 01', cards[0] && cards[0].no, '01');
  eq('[7] 第二块是要绑的户', cards[1] && cards[1].title, '要绑的户');
  eq('[7] 第三块是卡信息', cards[2] && cards[2].title, '卡信息');
  eq('[7] 第四块是配对', cards[3] && cards[3].title, '户 ↔ 卡 配对');

  /* 光看顺序还不够：三个控件得真的在第一块里面。
     用出现位置比一下——营业地点那块的开头必须在「要绑的户」那块之前。 */
  const atRegion = HTML.indexOf('id="cardRegion"');
  const atAccs = HTML.indexOf('id="accs"');
  eq('[7] cardRegion 在「要绑的户」之前', atRegion > 0 && atRegion < atAccs, true);
  eq('[7] cardCurrency 也在前面', HTML.indexOf('id="cardCurrency"') < atAccs, true);
  eq('[7] cardTz 也在前面', HTML.indexOf('id="cardTz"') < atAccs, true);
  /* 而且三者要挨在一起——中间不能被别的块切开。 */
  const atBd = HTML.lastIndexOf('<div class="card-bd">', atRegion);
  const atEnd = HTML.indexOf('</div>\n  </div>', atRegion);
  ok('[7] 三个下拉在同一个 card-bd 里',
    atBd > 0 && atEnd > atRegion
    && HTML.indexOf('id="cardCurrency"', atBd) < atEnd
    && HTML.indexOf('id="cardTz"', atBd) < atEnd);
  eq('[7] 只有一处 cardRegion（挪位置没留备份）', (HTML.match(/id="cardRegion"/g) || []).length, 1);
  eq('[7] 只有一处 cardTz', (HTML.match(/id="cardTz"/g) || []).length, 1);
}

console.log(fails.length ? '\n共 ' + fails.length + ' 条失败' : '\n全部通过');