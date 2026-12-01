/* ============================================================================
   01/workbench.js —— 树的行构建与处理报告（3101 行里的两段纯逻辑）
   --------------------------------------------------------------------------
   buildTreeRows 决定左边那棵树长什么样：搜索过滤 + 折叠状态 + 每层的广告计数。
   错了的表现：
     · 搜索「双十一」只高亮了系列名，里面的广告全被藏起来 → 用户以为没匹配上
     · 折叠一个系列，结果它的广告组还挂在下面
     · 系列行右边的「· N」是过滤前的数字，跟下面看得见的条数对不上

   buildReport 是导出后那份 Markdown 报告。错了不会报错，只会写错数：
     · 分批导出写成「ZIP（3 批，每批 XLSX）」但实际是 CSV
     · 改名超过 100 条时把全部刷进报告 → 几万行
     · 固定语言那句「补位」和「跳过」混着写

   跑法：node tools/verify-m01-tree-report.mjs
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORKBENCH = path.join(ROOT, '01/workbench.js');
const src = fs.readFileSync(WORKBENCH, 'utf8');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(name + (detail ? '\n    ' + detail : ''));
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass += 1; return; }
  fail += 1;
  failures.push(`${name}\n    期望 ${b}\n    实际 ${a}`);
}

/* 从 workbench.js 里按花括号配平切出一个顶层函数 */
function sliceFn(signature) {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error('找不到 ' + signature);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (!depth) return src.slice(start, i + 1);
    }
  }
  throw new Error('花括号没配平：' + signature);
}

const BODY = [
  sliceFn('function buildTreeRows()'),
  sliceFn('function visibleTreeRows()'),
  sliceFn('function collectAdRows(node)'),
  sliceFn('function batchEntryNames(plan)'),
  sliceFn('function buildReport()'),
].join('\n\n');

function makeState(over) {
  return Object.assign({
    tree: null, treeRows: [], collapsed: new Set(), search: '',
    result: null, files: [], mode: 'std',
  }, over || {});
}

const fmt = { time: (ms) => '2026-11-08 12:00' };
const E = {
  langLabel: (k) => ({ English: '英语', French: '法语' }[k] || k),
  /* batchEntryNames 会用它清洗分批文件名（真实现见 01/lib/engine/70-io.js） */
  safeFileName: (s, n) => String(s == null ? '' : s).replace(/[\\/:*?"<>|]/g, '_').slice(0, n || 120),
};

function sb(state) {
  const f = new Function('state', 'fmt', 'E', 'Date', BODY +
    '\nreturn { buildTreeRows, visibleTreeRows, collectAdRows, buildReport };');
  return f(state, fmt, E, Date);
}

/* ------------------------------------------------------------------ 一棵树 */

function tree() {
  return {
    campaigns: [
      {
        key: 'c1', id: '111', name: '双十一系列', status: 'ACTIVE',
        adSets: [
          { key: 's1', id: '211', name: '兴趣组', ads: [
            { row: 1, name: '广告一', id: '311', status: 'ACTIVE' },
            { row: 2, name: '广告二', id: '312', status: 'PAUSED' },
          ] },
          { key: 's2', id: '212', name: '再营销', ads: [
            { row: 3, name: '广告三', id: '313', status: 'ACTIVE' },
          ] },
        ],
      },
      {
        key: 'c2', id: '121', name: '年货节', status: 'PAUSED',
        adSets: [
          { key: 's3', id: '221', name: '新客', ads: [
            { row: 4, name: '广告四', id: '314', status: 'ACTIVE' },
          ] },
        ],
      },
    ],
  };
}

/* ============================================================ buildTreeRows */

{
  const st = makeState({ tree: null });
  const x = sb(st);
  x.buildTreeRows();
  eq('[1] 没有树时行数组是空的', st.treeRows, []);
}

{
  const st = makeState({ tree: tree() });
  const x = sb(st);
  x.buildTreeRows();
  eq('[2] 两系列三组四条广告平铺成 9 行', st.treeRows.length, 9);
  eq('[2] 行的种类顺序', st.treeRows.map((r) => r.kind),
    ['c', 's', 'a', 'a', 's', 'a', 'c', 's', 'a']);
  eq('[2] 深度跟着层级', st.treeRows.map((r) => r.depth), [0, 1, 2, 2, 1, 2, 0, 1, 2]);
  eq('[2] 系列行记过滤后的广告数', st.treeRows[0].count, 3);
  eq('[2] 组行记自己的广告数', st.treeRows[1].count, 2);
  eq('[2] 广告行带原始行号', st.treeRows[2].row, 1);
  eq('[2] 系列/组行的 row 是 -1', [st.treeRows[0].row, st.treeRows[1].row], [-1, -1]);
  eq('[2] visibleTreeRows 就是 treeRows', x.visibleTreeRows(), st.treeRows);
}

{
  /* 搜索命中系列名：它下面所有广告都留着 */
  const st = makeState({ tree: tree(), search: '双十一' });
  const x = sb(st);
  x.buildTreeRows();
  const ads = st.treeRows.filter((r) => r.kind === 'a');
  eq('[3] 系列名命中时留下它全部广告', ads.length, 3);
  eq('[3] 另一个系列整段不见', st.treeRows.some((r) => r.key === 'c2'), false);
}

{
  /* 搜索命中某个广告名：组和系列都要留着当路径，但只带那一条广告 */
  const st = makeState({ tree: tree(), search: '广告三' });
  const x = sb(st);
  x.buildTreeRows();
  const ads = st.treeRows.filter((r) => r.kind === 'a');
  eq('[4] 只有一条广告命中', ads.length, 1);
  eq('[4] 命中的是广告三', ads[0].name, '广告三');
  eq('[4] 但系列和组都留着当路径', st.treeRows.map((r) => r.kind), ['c', 's', 'a']);
  eq('[4] 系列计数是命中后的条数', st.treeRows[0].count, 1);
}

{
  /* 搜索大小写不敏感、也搜 ID */
  const st = makeState({ tree: tree(), search: '313' });
  const x = sb(st);
  x.buildTreeRows();
  eq('[5] 按 ID 也能搜到', st.treeRows.filter((r) => r.kind === 'a').map((r) => r.name), ['广告三']);
  const st2 = makeState({ tree: tree(), search: '新客' });
  sb(st2).buildTreeRows();
  eq('[5] 按组名也能搜到', st2.treeRows.filter((r) => r.kind === 'a').map((r) => r.name), ['广告四']);
}

{
  /* 全都不命中 */
  const st = makeState({ tree: tree(), search: '根本没有这个词' });
  const x = sb(st);
  x.buildTreeRows();
  eq('[6] 一个都不命中时树是空的', st.treeRows, []);
}

{
  /* 折叠系列：只剩这一个系列行 */
  const st = makeState({ tree: tree(), collapsed: new Set(['c1']) });
  const x = sb(st);
  x.buildTreeRows();
  eq('[7] 折叠系列后只留它自己 + 另一个系列整棵', st.treeRows.map((r) => r.kind), ['c', 'c', 's', 'a']);
  eq('[7] 被折叠的系列还在', st.treeRows[0].key, 'c1');
  eq('[7] 另一个系列没被折叠', st.treeRows[1].key, 'c2');
}

{
  /* 折叠广告组：系列 + 组，组里的广告不出现 */
  const st = makeState({ tree: tree(), collapsed: new Set(['s1']) });
  const x = sb(st);
  x.buildTreeRows();
  eq('[8] 折叠组后那组下面没有广告', st.treeRows.map((r) => r.kind), ['c', 's', 's', 'a', 'c', 's', 'a']);
}

{
  /* 折叠 + 搜索一起用：折叠优先 */
  const st = makeState({ tree: tree(), collapsed: new Set(['c1']), search: '广告一' });
  const x = sb(st);
  x.buildTreeRows();
  eq('[9] 折叠状态优先于搜索展示', st.treeRows.map((r) => r.kind), ['c']);
  eq('[9] 计数仍然是命中后的', st.treeRows[0].count, 1);
}

{
  /* 没名字的系列/组给兜底文案 */
  const t = {
    campaigns: [{
      key: 'c1', id: '1', name: '', status: '',
      adSets: [{ key: 's1', id: '2', name: '', ads: [{ row: 1, name: 'A', id: '3', status: '' }] }],
    }],
  };
  const st = makeState({ tree: t });
  sb(st).buildTreeRows();
  eq('[10] 没名字的系列给兜底', st.treeRows[0].name, '(未命名系列)');
  eq('[10] 没名字的组给兜底', st.treeRows[1].name, '(未命名广告组)');
}

/* =========================================================== collectAdRows */

{
  const st = makeState({ tree: tree() });
  const x = sb(st);

  eq('[11] 广告节点返回自己那一行', x.collectAdRows({ kind: 'a', row: 2 }), [2]);
  eq('[11] 组节点返回该组的广告行', x.collectAdRows({ kind: 's', key: 's2' }), [3]);
  eq('[11] 系列节点返回它全部广告行', x.collectAdRows({ kind: 'c', key: 'c1' }), [1, 2, 3]);
  eq('[11] 找不到的 key 返回空', x.collectAdRows({ kind: 's', key: '不存在' }), []);
}

{
  const st = makeState({ tree: null });
  eq('[12] 没有树时返回空数组', sb(st).collectAdRows({ kind: 'c', key: 'c1' }), []);
}

/* ============================================================== buildReport */

function result(over) {
  return Object.assign({
    rows: [['r']], headers: ['a', 'b', 'c'], format: 'xlsx',
    issues: [], clearedColumns: [], renamed: [], advChanged: [],
    linkReplaced: 0, linkColumns: [], psChanged: [], mediaReplaced: 0,
    mediaChanged: [], mediaMisses: [],
  }, over || {});
}

{
  eq('[13] 没有结果时给空串', sb(makeState()).buildReport(), '');
}

{
  const st = makeState({
    result: result(), files: [{ name: 'a.csv' }, { name: 'b.xlsx' }], mode: 'fix',
  });
  const md = sb(st).buildReport();
  ok('[14] 有标题', md.indexOf('# FB 广告跨账户导出 · 处理报告') === 0, md.slice(0, 40));
  ok('[14] 写了生成时间', /生成时间：2026-11-08 12:00/.test(md));
  ok('[14] 两个源文件都列了', /源文件：a\.csv、b\.xlsx/.test(md));
  ok('[14] 修复模式写明', /解析模式：修复导出（多语言块状重建）/.test(md));
  ok('[14] 条数与列数', /导出条数：1 条 \/ 3 列/.test(md));
  ok('[14] 单文件格式', /输出格式：XLSX/.test(md));
  ok('[14] 没有改动时写「无」', /## 清空的列（0）\n\n无/.test(md));
  ok('[14] 高级选项没启用时写「未启用」', /未启用/.test(md));
}

{
  const st = makeState({ result: result({ mode: 'std' }), files: [{ name: 'a.csv' }] });
  const md = sb(st).buildReport();
  ok('[15] 标准解析写明', /解析模式：标准解析/.test(md));
}

{
  /* 分批导出时格式要跟着批次写 */
  const st = makeState({
    result: result({
      format: 'csv',
      batch: {
        batches: [
          { name: '双十一系列', rows: [[1], [2]] },
          { name: '年货节', rows: [[3]] },
          { name: '其它', rows: [[4], [5], [6]] },
        ],
      },
    }),
    files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[16] ZIP 分批写对了扩展名', /输出格式：ZIP（3 批，每批 CSV）/.test(md), md.split('\n').find((l) => /输出格式/.test(l)));
}

{
  const st = makeState({
    result: result({ clearedColumns: ['Ad ID', 'Campaign ID'] }), files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[17] 清空的列用反引号', /## 清空的列（2）/.test(md));
  ok('[17] 列名都列出来', /`Ad ID`、`Campaign ID`/.test(md));
}

{
  /* 改名超过 100 条要截断 */
  const many = Array.from({ length: 150 }, (_, i) => ({ level: 'campaign', from: 'C' + i, to: 'C' + i + '（2）' }));
  const st = makeState({ result: result({ renamed: many }), files: [{ name: 'a.csv' }] });
  const md = sb(st).buildReport();
  ok('[18] 标题写总数', /## 名称改名（150）/.test(md));
  ok('[18] 只列前 100 条', (md.match(/^- campaign：/gm) || []).length === 100);
  ok('[18] 末尾补一句共几项', /… 共 150 项/.test(md));
}

{
  const st = makeState({
    result: result({
      linkReplaced: 5, linkColumns: ['Link', 'Display Link'],
      psChanged: ['Product Set ID'],
    }),
    files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[19] 链接替换段', /共替换 5 处，涉及列：Link、Display Link/.test(md));
  ok('[19] 产品集归一写「同一广告组内」', /同一广告组内 Product Set ID 已统一/.test(md));
}

{
  const st = makeState({
    result: result({
      mediaReplaced: 3, mediaChanged: ['Image Hash'],
      mediaMisses: ['aaaa', 'bbbb'],
    }),
    files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[20] 素材映射段', /已替换 3 个素材 ID/.test(md));
  ok('[20] 未命中的列出来', /未命中 2 条：aaaa、bbbb/.test(md));
}

{
  const st = makeState({
    result: result({ mediaRandom: 8, mediaPoolSize: 20 }), files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[21] 素材随机段', /已给 8 条广告从素材池（20 个）/.test(md));
  ok('[21] 说明素材是创意级共享', /素材是创意级共享/.test(md));
}

{
  const st = makeState({
    result: result({
      langChanged: 4, langSlots: ['Default Language', 'Additional Language 1'], langPoolSize: 12,
      langPin: 'English', langSkipSlots: 0, langKeepSlots: 2, langSkipped: { single: 2 },
      langPinSlot: 1, langPinFilled: 0, langRows: [
        { row: 2, adName: '广告|带竖线', from: ['English', 'French'], to: ['German', 'French'] },
      ],
    }),
    files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[22] 多语言段标题带条数', /## 多语言随机化（4 条）/.test(md));
  ok('[22] 语言位列出', /语言位：Default Language、Additional Language 1/.test(md));
  ok('[22] 语言池数量', /语言池：12 个候选/.test(md));
  ok('[22] 固定语言带中文名和原值', /固定语言：英语（English）/.test(md));
  ok('[22] 跳过单语言广告', /跳过单语言广告：2 条/.test(md));
  ok('[22] 表格行里的竖线被替换掉', /\| 2 \| 广告\/带竖线 \|/.test(md), md.split('\n').find((l) => /广告\/带竖线/.test(l)));
  ok('[22] 表格写了新旧语言组', /English \/ French \| German \/ French/.test(md));
}

{
  /* 没有固定语言时写「未固定」 */
  const st = makeState({
    result: result({
      langChanged: 1, langSlots: ['Default Language', 'Additional Language 1'],
      langPoolSize: 5, langPin: '', langSkipped: {}, langRows: [],
    }),
    files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[23] 没固定语言时写明', /固定语言：未固定/.test(md));
}

{
  /* 用了少于总位数的语言位时要多一行说明 */
  const st = makeState({
    result: result({
      langChanged: 1, langSlots: ['Default Language', 'Additional Language 1', 'Additional Language 2'],
      langPoolSize: 5, langPin: '', langSkipped: {}, langKeepSlots: 2, langRows: [],
    }),
    files: [{ name: 'a.csv' }],
  });
  const md = sb(st).buildReport();
  ok('[24] 写明用了几位 / 共几位', /语言位使用数：2 \/ 3/.test(md));
  ok('[24] 说明其余位整版清空', /其余位整版清空/.test(md));
}

/* -------------------------------------------------------------- 报告 */
console.log('');
if (failures.length) {
  for (const f of failures) console.log('✗ ' + f);
  console.log('');
}
console.log(`01 树与报告：${pass} 过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
