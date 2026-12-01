/* 04 下载中心弹窗 · 列表与下载按钮

   跑法：node tools/verify-m04-popup.mjs

   这里两块都容易错在「看不出来」：
     - thumbFor 决定列表左边那一小块是图还是图标；拼错了就是一片空白框
     - download 管那个按钮：点了之后它会变成「…」，要是中途抛错没兜住，
       按钮就永远停在「…」且点不动，用户只能关掉弹窗重开
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(EXT, '04', 'popup.js'), 'utf8');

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
function sliceVar(src, name) {
  const at = src.indexOf('var ' + name + ' =');
  if (at < 0) throw new Error('找不到 var ' + name);
  const end = src.indexOf('\n', at);
  return src.slice(at, end);
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function sandbox() {
  const body = [
    sliceVar(SRC, 'PLAY_BADGE'),
    sliceFn(SRC, 'function kindLabel('),
    sliceFn(SRC, 'function thumbFor('),
    sliceFn(SRC, 'function iconFor('),
  ].join('\n');
  const fn = new Function('esc', body + '\nreturn { kindLabel, thumbFor, iconFor, PLAY_BADGE };');
  return fn(esc);
}

function dlHarness(opts) {
  const o = opts || {};
  const alerts = [];
  const sent = [];
  const timers = [];
  const btn = { disabled: false, textContent: '下载' };
  let refreshed = 0;
  const body = sliceFn(SRC, 'async function download(');
  const fn = new Function(
    'chrome', 'send', 'alert', 'setTimeout', 'refreshQueue',
    body + '\nreturn download;'
  );
  const run = fn(
    {
      permissions: {
        contains: async () => !!o.hasPerm,
        request: async () => !!o.grant,
      },
    },
    async (m) => {
      sent.push(m);
      if (o.sendThrows) throw new Error('后台没醒');
      return o.sendResult === undefined ? { ok: true } : o.sendResult;
    },
    (t) => alerts.push(t),
    (cb, ms) => { timers.push({ cb, ms }); return timers.length; },
    () => { refreshed++; }
  );
  return { run, btn, alerts, sent, timers, refreshed: () => refreshed };
}

console.log('[1] kindLabel');
{
  const s = sandbox();
  check('流媒体', s.kindLabel('stream') === '流媒体', s.kindLabel('stream'));
  check('视频文件', s.kindLabel('file') === '视频文件', s.kindLabel('file'));
  check('分片', s.kindLabel('segment') === '分片', s.kindLabel('segment'));
  check('其它给「媒体」', s.kindLabel('xyz') === '媒体', s.kindLabel('xyz'));
}

console.log('[2] thumbFor：有海报贴图，没海报退回图标');
{
  const s = sandbox();
  const withPoster = s.thumbFor({ poster: 'https://x/a.jpg', kind: 'file' }, 'file');
  check('有海报是 <img>', withPoster.indexOf('<img') > 0, withPoster.slice(0, 80));
  check('图片挂了 referrerpolicy（别把 FB 的地址漏出去）', withPoster.indexOf('referrerpolicy="no-referrer"') > 0, '');
  check('图片带 loading=lazy', withPoster.indexOf('loading="lazy"') > 0, '');
  check('两种都带播放角标（都能点开预览）', withPoster.indexOf('class="play"') > 0, '');
  check('按钮上挂 data-pv（预览是事件代理的）', withPoster.indexOf('data-pv') > 0, '');

  const noPoster = s.thumbFor({ kind: 'stream' }, 'stream');
  check('没海报是图标块', noPoster.indexOf('<img') < 0 && noPoster.indexOf('thumb ph') > 0, noPoster.slice(0, 80));
  check('图标块带上类型 class', noPoster.indexOf('thumb ph stream') > 0, noPoster.slice(0, 80));

  const emptyPoster = s.thumbFor({ poster: '', kind: 'file' }, 'file');
  check('海报是空串也退回图标（不是贴一个空 src）', emptyPoster.indexOf('<img') < 0, emptyPoster.slice(0, 60));
}

console.log('[3] thumbFor：海报地址要转义');
{
  const s = sandbox();
  const evil = s.thumbFor({ poster: 'https://x/a.jpg" onerror="alert(1)', kind: 'file' }, 'file');
  check('引号被转义（不能加到 img 上执行）', evil.indexOf('&quot;') > 0 && evil.indexOf('" onerror="') < 0, evil.slice(0, 120));
  const lt = s.thumbFor({ poster: 'https://x/<script>', kind: 'file' }, 'file');
  check('尖括号被转义', lt.indexOf('&lt;script&gt;') > 0, lt.slice(0, 100));
}

console.log('[4] download：流媒体要先要权限');
{
  const h = dlHarness({ hasPerm: false, grant: false });
  await h.run({ kind: 'stream', url: 'https://x/a.m3u8' }, h.btn);
  check('没权限时不入队', h.sent.length === 0, String(h.sent.length));
  check('弹一句说清为什么要权限', h.alerts.length === 1 && /权限/.test(h.alerts[0]), h.alerts.join(' | '));
  check('按钮恢复可点', h.btn.disabled === false, String(h.btn.disabled));
  check('按钮文案回到「下载」', h.btn.textContent === '下载', h.btn.textContent);

  const h2 = dlHarness({ hasPerm: false, grant: true });
  await h2.run({ kind: 'stream', url: 'https://x/a.m3u8' }, h2.btn);
  check('给了权限就入队', h2.sent.length === 1, String(h2.sent.length));
  check('入队类型是 enqueue', h2.sent[0].type === 'enqueue', h2.sent[0].type);

  const h3 = dlHarness({ hasPerm: true });
  await h3.run({ kind: 'stream', url: 'https://x/a.m3u8' }, h3.btn);
  check('已经有权限就不重复要', h3.sent.length === 1, '');
}

console.log('[5] download：非流媒体不碰权限');
{
  const h = dlHarness({ hasPerm: false, grant: false });
  await h.run({ kind: 'file', url: 'https://x/a.mp4' }, h.btn);
  check('视频文件直接入队', h.sent.length === 1, String(h.sent.length));
  check('不弹权限提示', h.alerts.length === 0, h.alerts.join(' | '));
  check('带上 url/kind/res/host', h.sent[0].items[0].url === 'https://x/a.mp4' && h.sent[0].items[0].kind === 'file', JSON.stringify(h.sent[0].items[0]));
}

console.log('[6] download：成功与失败');
{
  const ok = dlHarness({});
  await ok.run({ kind: 'file', url: 'u' }, ok.btn);
  check('成功时按钮写「已加入」', ok.btn.textContent === '已加入', ok.btn.textContent);
  check('1.5 秒后回到「下载」', ok.timers.length === 1 && ok.timers[0].ms === 1500, JSON.stringify(ok.timers.map((t) => t.ms)));
  ok.timers[0].cb();
  check('定时器回调真的把文案改回去了', ok.btn.textContent === '下载', ok.btn.textContent);
  check('成功时刷一次队列', ok.refreshed() === 1, String(ok.refreshed()));

  const bad = dlHarness({ sendResult: { ok: false, error: '磁盘满了' } });
  await bad.run({ kind: 'file', url: 'u' }, bad.btn);
  check('失败时按钮写「失败」', bad.btn.textContent === '失败', bad.btn.textContent);
  check('失败时弹出后台给的原因', bad.alerts.some((t) => /磁盘满了/.test(t)), bad.alerts.join(' | '));
  check('失败时按钮仍然可点（能重试）', bad.btn.disabled === false, String(bad.btn.disabled));

  const noErr = dlHarness({ sendResult: { ok: false } });
  await noErr.run({ kind: 'file', url: 'u' }, noErr.btn);
  check('后台没说原因时也有一句人话', noErr.alerts.some((t) => /后台没回话/.test(t)), noErr.alerts.join(' | '));
}

console.log('[7] download：中途抛错不能把按钮卡死（这次修的）');
{
  const h = dlHarness({ sendThrows: true });
  await h.run({ kind: 'file', url: 'u' }, h.btn);
  check('抛错时按钮不能卡在 disabled', h.btn.disabled === false, String(h.btn.disabled));
  check('抛错时文案回到「下载」', h.btn.textContent === '下载', h.btn.textContent);
  check('抛错也要告诉用户', h.alerts.some((t) => /后台没醒/.test(t)), h.alerts.join(' | '));

  const h2 = dlHarness({ sendResult: null });
  await h2.run({ kind: 'file', url: 'u' }, h2.btn);
  check('后台返回 null 也不炸（不能读 null 的 ok）', h2.btn.disabled === false && h2.btn.textContent === '失败', h2.btn.textContent);
}

console.log('[8] 源码守护');
{
  check('download 有 try', /async function download\(item, btn\) \{[\s\S]{0,200}try \{/.test(SRC), '');
  check('download 有 catch 兜底', /catch \(e\) \{[\s\S]{0,160}加入队列失败/.test(SRC), '');
  check('finally 里恢复按钮', /finally \{\s*btn\.disabled = false;/.test(SRC), '');
  check('读 r.ok 之前先判 r 存在', /r && r\.ok/.test(SRC), '');
  check('缩略图走 esc', /esc\(poster\)/.test(SRC), '');
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 项失败 / 共 ${assertions} 项`);
  process.exit(1);
}
console.log(`✓ 下载中心弹窗全部通过（${assertions} 项）`);
