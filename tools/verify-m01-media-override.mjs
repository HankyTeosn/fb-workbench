/**
 * 验证 01/workbench.js 的 applyMediaOverride(headers, map)
 *
 * 这是「素材引用」那个下拉框的落点：auto 跟随开关、keep 强制保留、clear 强制清空。
 * 关键是**认不出的值必须当成不动** —— 一个残留的旧选项名如果被当成 clear，
 * 整列素材会被悄悄洗掉，肉眼看不出来，只会在 FB 导入时炸。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '01', 'workbench.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('✓ ' + name); }
  else { fail++; console.log('✗ ' + name + (detail === undefined ? '' : ' → ' + JSON.stringify(detail))); }
}
function eq(name, got, want) { ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want }); }

/* ---------- 切函数 ---------- */
function sliceBalanced(head) {
  const i = SRC.indexOf(head);
  if (i < 0) throw new Error('找不到：' + head);
  let depth = 0, started = false, end = i;
  for (let k = i; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) { end = k + 1; break; } }
  }
  return SRC.slice(i, end);
}

const FN = sliceBalanced('  function applyMediaOverride(headers, map) {');

/* ---------- 沙箱 ---------- */
function boot(o = {}) {
  const state = { adv: o.adv === undefined ? {} : o.adv };
  const calls = { find: [] };
  const E = {
    classifyColumns: (headers) => {
      calls.find.push(headers.slice());
      return { media: (o.cols || ['Video ID', 'Image Hash']).filter((c) => headers.indexOf(c) >= 0) };
    },
  };
  const body = 'var state = __state, E = __E;\n' + FN + '\nreturn applyMediaOverride;';
  const fn = new Function('__state', '__E', body)(state, E);
  return { fn, state, calls };
}

/* ========== [1] 默认与 auto：什么都不动 ========== */
{
  const b = boot({ adv: {} });
  eq('[1] 没设过时不认识任何列（不发查询都能算，但这里看结果）',
    b.fn(['Video ID', 'Image Hash'], { 'Video ID': true }), { 'Video ID': true });

  const a = boot({ adv: { mediaRefs: 'auto' } });
  eq('[1] auto 原样返回同一个对象', a.fn(['Video ID'], { 'Video ID': true }), { 'Video ID': true });
  eq('[1] auto 不去查素材列（省一次遍历）', a.calls.find.length, 0);
}

/* ========== [2] keep：把素材列从清空表里摘掉 ========== */
{
  const b = boot({ adv: { mediaRefs: 'keep' }, cols: ['Video ID', 'Image Hash'] });
  const map = { 'Video ID': true, 'Image Hash': true, 'Campaign ID': true };
  const out = b.fn(['Video ID', 'Image Hash', 'Campaign ID'], map);
  eq('[2] keep 摘掉两个素材列', out, { 'Campaign ID': true });
  eq('[2] keep 也返回同一个对象（原地改）', out === map, true);
  eq('[2] keep 只查一次', b.calls.find.length, 1);

  const c = boot({ adv: { mediaRefs: 'keep' }, cols: ['Video ID'] });
  eq('[2] keep 遇到本来就没在表里的列不抛', c.fn(['Video ID'], {}), {});
}

/* ========== [3] clear：把素材列塞进清空表 ========== */
{
  const b = boot({ adv: { mediaRefs: 'clear' }, cols: ['Video ID', 'Image Hash'] });
  eq('[3] clear 加上两个素材列',
    b.fn(['Video ID', 'Image Hash', 'Campaign ID'], { 'Campaign ID': true }),
    { 'Campaign ID': true, 'Video ID': true, 'Image Hash': true });

  const c = boot({ adv: { mediaRefs: 'clear' }, cols: ['Video ID'] });
  eq('[3] clear 遇到没有素材列的表只返回原表（不凭空加）', c.fn(['Name'], { Name: true }), { Name: true });
}

/* ========== [4] 认不出的值必须当成不动 ========== */
{
  /* clear_url 是 2.6.6 里删掉的选项名。老存档里可能还留着，
     它绝不能因为「不是 auto」就被当成 clear —— 那样素材会被洗掉。 */
  const b = boot({ adv: { mediaRefs: 'clear_url' }, cols: ['Video ID'] });
  eq('[4] 旧选项名 clear_url 不当作 clear（原样返回）', b.fn(['Video ID'], {}), {});
  eq('[4] 认不出的值也不去查素材列', b.calls.find.length, 0);

  const c = boot({ adv: { mediaRefs: 'CLEAR' }, cols: ['Video ID'] });
  eq('[4] 大小写不同也算认不出（不做归一化）', c.fn(['Video ID'], {}), {});

  const d = boot({ adv: { mediaRefs: '' }, cols: ['Video ID'] });
  eq('[4] 空串当没设过', d.fn(['Video ID'], {}), {});
  eq('[4] 空串不去查素材列', d.calls.find.length, 0);
}

/* ========== [5] 守护 ========== */
{
  const src = FN;
  ok('[5] 函数里确实比对 keep 与 clear 两个值',
    src.indexOf("mode !== 'keep'") >= 0 && src.indexOf("mode !== 'clear'") >= 0);
  ok('[5] 函数里没有 clear_url 分支（选项已删）', src.indexOf('clear_url') < 0);
  ok('[5] keep 走的是 delete', /mode === 'keep'[\s\S]*delete map\[c\]/.test(src));
  ok('[5] 与清列同用 classifyColumns.media 而不是另写白名单',
    src.indexOf('E.classifyColumns(headers).media') >= 0 && src.indexOf('/Hash$/') < 0);

  /* 界面里也不能再有那个选项 —— 有选项没实现比没选项更糟。 */
  const HTML = fs.readFileSync(path.join(ROOT, '01', 'workbench.html'), 'utf8');
  ok('[5] 界面上没有 clear_url 选项', HTML.indexOf('value="clear_url"') < 0);
  ok('[5] 界面上仍保留 keep 与 clear',
    HTML.indexOf('value="keep"') >= 0 && HTML.indexOf('value="clear"') >= 0);
  ok('[5] 界面上仍有 auto（默认跟随开关）', HTML.indexOf('value="auto"') >= 0);

  /* 三个选项名要和函数里认的三个值对上，多一个少一个都是洞。 */
  const vals = [...HTML.matchAll(/data-adv="mediaRefs"[\s\S]*?<\/select>/g)]
    .flatMap((m) => [...m[0].matchAll(/value="([a-z_]+)"/g)].map((x) => x[1]));
  eq('[5] 下拉框恰好三个值', vals, ['auto', 'keep', 'clear']);

  /* 强制档不能跨代次继承：老存档里选过 clear，升级后每个文件都会把素材洗掉，
     而界面上那行下拉框不显眼。applyConfig 里要在 Object.assign(state.adv, …) 之后
     按代次把它压回 auto。 */
  const assignAt = SRC.indexOf('Object.assign(state.adv, cfg.adv || {})');
  const resetAt = SRC.indexOf("if (cfg.epoch !== CONFIG_EPOCH) state.adv.mediaRefs = 'auto';");
  ok('[5] applyConfig 里有 mediaRefs 的代次重置', resetAt >= 0);
  ok('[5] 重置放在 Object.assign(state.adv, …) 之后（否则被存档盖回去）',
    assignAt >= 0 && resetAt > assignAt);

  /* 选项删了，判断也得删干净。源码里留一句 `=== 'clear_url'` 是死代码，
     但下次有人顺手照抄它、再造一个空壳选项就又回到同一个坑里。
     注释里也不许提 —— 之前那句「clear_url 额外清链接，由 applyAdvanced 处理」
     描述的是一个从来没被实现过的东西。 */
  ok('[5] 工作台源码里没有任何 clear_url 残留', SRC.indexOf('clear_url') < 0,
    (SRC.match(/clear_url/g) || []).length);
}

console.log('\n' + (fail === 0 ? '✓ 素材引用覆盖全部通过（' + pass + ' 项）'
  : '✗ ' + fail + ' 项没过（共 ' + (pass + fail) + ' 项）'));
process.exit(fail === 0 ? 0 : 1);
