/* 01/workbench.js 里五个「收集」函数：批量指南的输入就是它们拼出来的。
     collectAdv / collectPairs / collectLang / collectCopy / collectMediaMap
   错了的表现：指南里少了一项、多了一项不该有的、或者把空行当成一条。
   跑：node tools/verify-m01-collect.mjs */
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
    else if (c === '}') {
      depth--;
      if (depth === 0) return SRC.slice(i, k + 1);
    }
  }
  throw new Error('花括号没配平：' + sig);
}

const ADV = sliceBalanced('function collectAdv() {');
const PAIRS = sliceBalanced('function collectPairs() {');
const LANG = sliceBalanced('function collectLang() {');
const COPY = sliceBalanced('function collectCopy() {');
const MMR = sliceBalanced('function collectMediaMap() {');

/* ---- 沙箱 ---- */
function boot(o) {
  const opts = o || {};
  const body = [
    'var state = __state;',
    'var els = __els;',
    'var E = __E;',
    ADV, PAIRS, LANG, COPY, MMR,
    'return { collectAdv, collectPairs, collectLang, collectCopy, collectMediaMap };',
  ].join('\n');
  const fn = new Function('__state', '__els', '__E', body);
  return fn(
    opts.state || { adv: adv(), linkPairs: [], copyMap: {} },
    opts.els || { mediaMap: { value: '' } },
    opts.E || { LANG_POOL_TEXT: '', parseLangPool: () => [] },
  );
}

function adv(over) {
  return Object.assign({
    bidStrategy: '', delivery: '', optimizationGoal: '', bidAmount: '',
    attributionClick: '', ageMin: '', ageMax: '', placements: '',
    removePage: false, removeAdvertiser: false, removeUrl: false, removeCta: false,
    disclosure: '', mediaRefs: '', langPin: '', langSeed: '', copyRandom: false,
  }, over || {});
}

const OUT = (async () => {
  /* ================= [1] collectAdv ================= */
  {
    const b = boot();
    const r = b.collectAdv();
    eq('[1] 键名就是这几个', Object.keys(r).sort(), [
      'ageMax', 'ageMin', 'attributionClick', 'bidAmount', 'bidStrategy', 'delivery',
      'disclosure', 'optimizationGoal', 'placements', 'removeAdvertiser', 'removeCta',
      'removeMedia', 'removePage', 'removeUrl',
    ]);
    eq('[1] 空字符串原样带过去', r.bidStrategy, '');
    eq('[1] 布尔原样', r.removePage, false);
    eq('[1] 归因窗口没填就是 0', r.attributionClick, 0);
    eq('[1] 素材引用改名成 removeMedia', r.removeMedia, '');
  }
  {
    const b = boot({ state: { adv: adv({ attributionClick: '7', mediaRefs: 'images', bidStrategy: 'LOWEST_COST' }) } });
    const r = b.collectAdv();
    eq('[1] 归因窗口转数字', r.attributionClick, 7);
    eq('[1] mediaRefs 进 removeMedia', r.removeMedia, 'images');
    eq('[1] 别的字段照传', r.bidStrategy, 'LOWEST_COST');
  }
  {
    /* 归因窗口填了不是数字的东西 —— parseInt 给 NaN，源码没兜 */
    const b = boot({ state: { adv: adv({ attributionClick: 'abc' }) } });
    const r = b.collectAdv();
    ok('[1] 钉住现状：填了非数字给 NaN', Number.isNaN(r.attributionClick));
  }
  {
    const b = boot({ state: { adv: adv({ attributionClick: '0' }) } });
    eq('[1] 填 0 就是 0', b.collectAdv().attributionClick, 0);
  }

  /* ================= [2] collectPairs ================= */
  {
    const b = boot();
    eq('[2] 空列表给空数组', b.collectPairs(), []);
  }
  {
    const b = boot({ state: { adv: {}, linkPairs: [{ from: ' a ', to: ' b ' }, { from: 'c', to: 'd' }] } });
    eq('[2] 两头空格都 trim 掉', b.collectPairs(), [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }]);
  }
  {
    const b = boot({
      state: {
        adv: {},
        linkPairs: [
          { from: '', to: 'b' },
          { from: 'a', to: '' },
          { from: 'a', to: 'b' },
          { from: null, to: 'x' },
          { from: 'y', to: undefined },
          { from: '   ', to: '  ' },
        ],
      },
    });
    eq('[2] 空的一头直接丢掉', b.collectPairs(), [{ from: 'a', to: 'b' }]);
  }
  {
    const b = boot({ state: { adv: {}, linkPairs: [{ from: 123, to: 456 }] } });
    eq('[2] 数字转字符串', b.collectPairs(), [{ from: '123', to: '456' }]);
  }
  {
    const b = boot({ state: { adv: {}, linkPairs: [{ from: 'a' }, { to: 'b' }] } });
    eq('[2] 只有一头的也丢', b.collectPairs(), []);
  }

  /* ================= [3] collectLang ================= */
  {
    const E = { LANG_POOL_TEXT: '中文\nEnglish', parseLangPool: (t) => t.split('\n') };
    const b = boot({ E });
    const r = b.collectLang();
    eq('[3] 语言池按原文解析', r.pool, ['中文', 'English']);
    eq('[3] 没钉住就是空串', r.pin, '');
    eq('[3] pinAt 固定 keep', r.pinAt, 'keep');
    eq('[3] 种子没填给 1', r.seed, 1);
    eq('[3] slotsMax 固定 999', r.slotsMax, 999);
    eq('[3] 不勾随机就是不跳过文案体检', r.skipCopyCheck, false);
  }
  {
    const E = { LANG_POOL_TEXT: '', parseLangPool: () => [] };
    const b = boot({ E, state: { adv: adv({ langPin: 'zh', langSeed: '9', copyRandom: true }) } });
    const r = b.collectLang();
    eq('[3] 钉住带过去', r.pin, 'zh');
    eq('[3] 种子转数字', r.seed, 9);
    eq('[3] 勾了随机就跳过体检', r.skipCopyCheck, true);
  }
  {
    const E = { LANG_POOL_TEXT: '', parseLangPool: () => [] };
    const b = boot({ E, state: { adv: adv({ langSeed: '0' }) } });
    eq('[3] 种子填 0 也回落到 1', b.collectLang().seed, 1);
  }
  {
    const E = { LANG_POOL_TEXT: '', parseLangPool: () => [] };
    const b = boot({ E, state: { adv: adv({ langSeed: 'abc' }) } });
    eq('[3] 种子填非数字也回落到 1', b.collectLang().seed, 1);
  }
  {
    /* 语言池文本不存在时给空串，不能崩 */
    const E = { parseLangPool: (t) => [String(t)] };
    const b = boot({ E });
    eq('[3] 语言池文本缺失时给空串', b.collectLang().pool, ['']);
  }

  /* ================= [4] collectCopy ================= */
  {
    const b = boot();
    const r = b.collectCopy();
    eq('[4] 没有文案表给空对象', r.map, {});
    eq('[4] 种子默认 1', r.seed, 1);
    eq('[4] fallback 固定 true', r.fallback, true);
    eq('[4] topUpShort 固定 true', r.topUpShort, true);
  }
  {
    const b = boot({ state: { adv: adv({ langSeed: '42' }), copyMap: { zh: '你好', en: 'hi' } } });
    const r = b.collectCopy();
    eq('[4] 文案表带过去', r.map, { zh: '你好', en: 'hi' });
    eq('[4] 种子跟着语言那格走', r.seed, 42);
  }
  {
    const b = boot({ state: { adv: {}, copyMap: null } });
    eq('[4] 文案表是 null 时给空对象', b.collectCopy().map, {});
  }

  /* ================= [5] collectMediaMap ================= */
  {
    const b = boot({ els: { mediaMap: { value: '' } } });
    eq('[5] 空文本给空数组', b.collectMediaMap(), []);
  }
  {
    const b = boot({ els: { mediaMap: { value: '\n  \n\t\n' } } });
    eq('[5] 只有空白也给空数组', b.collectMediaMap(), []);
  }
  {
    /* 注释行自己带一个能匹配的分隔符 —— 否则靠「至少两段」也能挡住，测不出「跳过注释」 */
    const b = boot({ els: { mediaMap: { value: '# a.png,b.png\nc.png,d.png' } } });
    eq('[5] 井号开头是注释（哪怕它长得像一条映射）', b.collectMediaMap(), [{ from: 'c.png', to: 'd.png' }]);
  }
  {
    const b = boot({ els: { mediaMap: { value: 'a.png -> b.png\nc.png => d.png\ne.png\tf.png\ng.png , h.png' } } });
    eq('[5] 箭头 / 制表符 / 逗号三种分隔都认', b.collectMediaMap(), [
      { from: 'a.png', to: 'b.png' },
      { from: 'c.png', to: 'd.png' },
      { from: 'e.png', to: 'f.png' },
      { from: 'g.png', to: 'h.png' },
    ]);
  }
  {
    const b = boot({ els: { mediaMap: { value: 'a.png\nb.png,' } } });
    eq('[5] 只有一半的行丢掉', b.collectMediaMap(), []);
  }
  {
    const b = boot({ els: { mediaMap: { value: 'a.png,b.png,c.png' } } });
    eq('[5] 三段只取前两段', b.collectMediaMap(), [{ from: 'a.png', to: 'b.png' }]);
  }
  {
    const b = boot({ els: { mediaMap: { value: 'a.png,b.png' } } });
    eq('[5] 没有元素时当成空串（不崩）', (() => {
      try { return b.collectMediaMap(); } catch (e) { return 'threw:' + e.message; }
    })(), [{ from: 'a.png', to: 'b.png' }]);
  }
  {
    const body = sliceBalanced('function collectMediaMap() {');
    let got = null;
    let threw = null;
    try {
      const fn = new Function('els', 'String', body + '\nreturn collectMediaMap;')({ mediaMap: null }, String);
      got = fn();
    } catch (e) { threw = e; }
    eq('[5] 钉住现状：mediaMap 元素不在会抛', threw && typeof threw.message, 'string');
    eq('[5] 抛的时候没有返回值', got, null);
  }

  /* ================= [6] 源码守护 ================= */
  {
    has('[6] 归因窗口用 parseInt 十进制', ADV, "parseInt(a.attributionClick, 10)");
    has('[6] 归因窗口空着给 0', ADV, "a.attributionClick ? parseInt(a.attributionClick, 10) : 0");
    has('[6] 素材引用映射到 removeMedia', ADV, 'removeMedia: a.mediaRefs');
    has('[6] 链接对两头都 trim', PAIRS, 'String(p.from == null');
    has('[6] 空的一头过滤掉', PAIRS, 'return p.from && p.to;');
    has('[6] 种子十进制', LANG, "parseInt(state.adv.langSeed, 10) || 1");
    has('[6] 语言池走 E.parseLangPool', LANG, "E.parseLangPool(E.LANG_POOL_TEXT || '')");
    has('[6] 跳过体检跟着随机开关', LANG, 'skipCopyCheck: !!state.adv.copyRandom');
    has('[6] 文案表的种子和语言同一个', COPY, "seed: parseInt(state.adv.langSeed, 10) || 1");
    has('[6] 注释行跳过', MMR, "s.charAt(0) === '#'");
    has('[6] 四种分隔符', MMR, 's.split(/\\s*(?:,|->|=>|\\t)\\s*/)');
    has('[6] 至少两段才收', MMR, 'parts.length >= 2 && parts[0] && parts[1]');
  }
})();

OUT.then(() => {
  reported = true;
  if (!fails.length) {
    console.log('✓ 收集函数全部通过（' + pass + ' 项）');
    return;
  }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 收集函数：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
