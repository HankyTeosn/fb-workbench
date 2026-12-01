/* 04 下载中心 · 任务表的显示映射

   跑法：node tools/verify-m04-center.mjs

   statePill / jobCols 决定「下载中心那张表长什么样」。
   它们错了不会报错，只会：
     - 已取消的任务显示成「失败」
     - 正在跑的任务给了「重试」而不是「取消」
     - 已完成的进度条停在 87%
     - 认不出的新状态直接显示英文枚举名
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '04', 'center.js'), 'utf8');

let failures = 0;
let assertions = 0;
const check = (name, pass, detail = '') => {
  assertions++;
  if (pass) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

function sliceFn(src, signature) {
  const at = src.indexOf(signature);
  if (at < 0) throw new Error('找不到 ' + signature);
  const end = src.indexOf('\n  }\n', at);
  if (end < 0) throw new Error(signature + ' 结尾找不到');
  return src.slice(at, end + 4);
}

/* 极简 h()：返回 {tag, props, kids}，找文本用 textOf() */
function h(tag, props, kids) {
  const p = props || {};
  const list = kids === undefined ? (p.text === undefined ? [] : [p.text]) : (Array.isArray(kids) ? kids : [kids]);
  return {
    tag,
    props: p,
    kids: list.filter((k) => k !== null && k !== undefined),
    appendChild(n) { if (n !== null && n !== undefined) this.kids.push(n); return n; },
  };
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node !== 'object') return String(node);
  return node.kids.map(textOf).join('');
}

function harness() {
  const BODY = [sliceFn(SRC, 'function statePill('), sliceFn(SRC, 'function jobCols(')].join('\n');
  return new Function('h', 'fmt', 'send', 'load', BODY + '\nreturn { statePill, jobCols };')(
    h,
    { time: (t) => (t ? 'T-' + t : '') },
    () => ({ then: () => {} }),
    () => {}
  );
}

const { statePill, jobCols } = harness();

console.log('[1] 状态徽章：七种状态各自的名字');
{
  const cases = [
    ['pending', '排队中'], ['probing', '探测中'], ['streaming', '抓取分片'],
    ['saving', '写入文件'], ['done', '已完成'], ['failed', '失败'], ['canceled', '已取消']
  ];
  for (const [state, label] of cases) {
    const el = statePill({ state });
    check(state + ' → ' + label, textOf(el) === label, textOf(el));
  }
}

console.log('[2] 状态徽章：颜色类名对得上');
{
  check('done 是绿色', statePill({ state: 'done' }).props.class.indexOf('pill-ok') > 0, statePill({ state: 'done' }).props.class);
  check('failed 是红色', statePill({ state: 'failed' }).props.class.indexOf('pill-err') > 0, '');
  check('进行中是蓝色', statePill({ state: 'saving' }).props.class.indexOf('pill-brand') > 0, '');
  check('已取消是灰色', statePill({ state: 'canceled' }).props.class.indexOf('pill-line') > 0, '');
}

console.log('[3] 状态徽章：认不出的状态不能崩');
{
  const el = statePill({ state: 'weird_new_state' });
  check('原样显示枚举名', textOf(el) === 'weird_new_state', textOf(el));
  check('退成灰底', el.props.class.indexOf('pill-line') > 0, el.props.class);
  const none = statePill({});
  check('没有 state 时显示空（现状：不留枚举名）', textOf(none) === '', JSON.stringify(textOf(none)));
}

console.log('[4] 表格列');
{
  const active = jobCols(false);
  const hist = jobCols(true);
  check('六列', active.length === 6, String(active.length));
  check('列 key 对', active.map((c) => c.key).join(',') === 'name,host,p,state,time,act', active.map((c) => c.key).join(','));
  check('进行中叫「创建时间」', active.find((c) => c.key === 'time').label === '创建时间', active.find((c) => c.key === 'time').label);
  check('历史里叫「完成时间」', hist.find((c) => c.key === 'time').label === '完成时间', hist.find((c) => c.key === 'time').label);
}

console.log('[5] 进度列');
{
  const col = jobCols(false).find((c) => c.key === 'p');
  const done = textOf(col.render({ state: 'done', progress: 87 }));
  check('完成的一律 100%', done.indexOf('100%') >= 0 && done.indexOf('87%') < 0, done);
  const saving = textOf(col.render({ state: 'saving', progress: 42 }));
  check('进行中按实际数字', saving.indexOf('42%') >= 0, saving);
  const none = textOf(col.render({ state: 'pending' }));
  check('没有进度显示 0%', none.indexOf('0%') >= 0, none);
  const over = col.render({ state: 'saving', progress: 42 });
  const bar = over.kids.find((k) => k.tag === 'div' && k.props.class === 'bar');
  check('进度条宽度跟着走', bar && bar.kids[0].props.style.width === '42%', JSON.stringify(bar && bar.kids[0].props));
}

console.log('[6] 操作列：活跃给取消，结束给重试');
{
  const col = jobCols(false).find((c) => c.key === 'act');
  for (const st of ['pending', 'probing', 'streaming', 'saving']) {
    const btn = col.render({ id: 7, state: st }).kids[0];
    check(st + ' → 取消', btn.props.text === '取消', btn.props.text);
  }
  for (const st of ['done', 'failed', 'canceled']) {
    const btn = col.render({ id: 7, state: st }).kids[0];
    check(st + ' → 重试', btn.props.text === '重试', btn.props.text);
  }
}

console.log('[7] 文件名列');
{
  const col = jobCols(false).find((c) => c.key === 'name');
  const withName = textOf(col.render({ name: '片子.mp4', state: 'done' }));
  check('有 name 用 name', withName.indexOf('片子.mp4') >= 0, withName);
  const withTitle = textOf(col.render({ title: '页面标题', url: 'https://x/a.mp4', state: 'done' }));
  check('没 name 用 title', withTitle.indexOf('页面标题') >= 0, withTitle);
  const urlOnly = textOf(col.render({ url: 'https://x/b.mp4', state: 'done' }));
  check('都没有就用 URL 最后一段', urlOnly.indexOf('b.mp4') >= 0, urlOnly);
  const stream = textOf(col.render({ name: 's', kind: 'stream', state: 'done' }));
  check('流标记为「流」', stream.indexOf('流') >= 0, stream);
  const file = textOf(col.render({ name: 'f', kind: 'file', state: 'done' }));
  check('文件不标「流」', file.indexOf('流') < 0, file);
}

console.log('[8] 错误信息列');
{
  const col = jobCols(false).find((c) => c.key === 'state');
  const node = col.render({ state: 'failed', error: 'FILE_NO_SPACE 磁盘满了写不进去啊' });
  const txt = textOf(node);
  check('错误只显示前 24 字', txt.indexOf('FILE_NO_SPACE') >= 0 && txt.length <= 40, txt);
  const hint = node.kids.find((k) => k.props && k.props.title);
  check('title 里是完整错误', hint && hint.props.title === 'FILE_NO_SPACE 磁盘满了写不进去啊', hint && hint.props.title);
  const ok = col.render({ state: 'done' });
  check('没错误就不多一块', ok.kids.length === 1, String(ok.kids.length));
}

console.log('[9] 源码守护');
{
  check('活跃状态清单只有四种', /const active = \['pending', 'probing', 'streaming', 'saving'\]/.test(SRC) ||
    /var active = \['pending', 'probing', 'streaming', 'saving'\]/.test(SRC), '');
  check('完成时进度强制 100', /if \(j\.state === 'done'\) pct = 100;/.test(SRC), '');
  check('认不出的状态有回落', /map\[j\.state\] \|\| \['pill-line', j\.state\]/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 下载中心显示映射全部通过（${assertions} 项）`);
