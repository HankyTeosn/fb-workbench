/* 06/content.js 的 bizFolders / probeFolder。
 *
 * 这两件事都不复杂，但错了都不报错：
 *   bizFolders    —— BM 里有哪些素材文件夹。页数上限写小了，大 BM 只看得到前 300 个；
 *                    name 不回落 id，界面上就是一排空行；count 不转数字，排序会按字符串比。
 *   probeFolder   —— 「这个文件夹到底能不能读」的诊断。它要发的请求清单本身就是结论：
 *                    哪条通、哪条不通、Graph 说了什么码。少发一条，诊断就漏掉一条可能的路。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
/* 兜底要早注册：写在文件末尾的话，中途崩了就永远轮不到它 */
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function fmtv(v) {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}
function check(name, got, want) {
  if (got === want) { pass++; return; }
  fails.push(name + '：期望 ' + fmtv(want) + '，实际 ' + fmtv(got));
}
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '：' + detail : ''));
}
function has(name, text, sub) {
  if (String(text).indexOf(sub) >= 0) { pass++; return; }
  fails.push(name + '：' + JSON.stringify(String(text).slice(0, 160)) + ' 里没有 ' + JSON.stringify(sub));
}

/* 按花括号配平切一个函数（probeFolder 里有 for / try，必须配平） */
function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  const open = SRC.indexOf('{', at + sig.length - 1);
  let d = 0;
  for (let p = open; p < SRC.length; p++) {
    if (SRC[p] === '{') d++;
    else if (SRC[p] === '}') { d--; if (!d) return SRC.slice(at, p + 1); }
  }
  throw new Error('花括号配不平：' + sig);
}

const BODY = 'var probeLog = __probeLog;\n'
  + sliceFn('async function bizFolders(') + '\n'
  + sliceFn('async function probeFolder(') + '\n'
  + '; return { bizFolders: bizFolders, probeFolder: probeFolder };';

const PROBE_LOG = [
  { source: 'localStorage', token: 'EAA…aaa', ok: true },
  { source: 'performance', token: 'EAA…bbb', ok: false, why: '过期' },
];

function boot(o) {
  o = o || {};
  const calls = { api: [], getAll: [], getToken: 0, fp: [] };
  const api = async (p, opt) => {
    calls.api.push({ p: String(p), qs: (opt && opt.qs) || null });
    if (o.api) return o.api(String(p), opt);
    if (o.apiReply) return o.apiReply(String(p), opt);
    return {};
  };
  const getAll = async (p, qs, pages) => {
    calls.getAll.push({ p: String(p), qs: qs, pages: pages });
    return o.getAll ? o.getAll(p, qs, pages) : { data: [] };
  };
  const getToken = async () => {
    calls.getToken++;
    if (o.tokenThrows) throw new Error(o.tokenThrows);
    return o.token === undefined ? 'EAAraw' : o.token;
  };
  const fp = (t) => { calls.fp.push(t); return 'EAA…fp(' + String(t || '').slice(-1) + ')'; };

  const env = new Function('api', 'getAll', 'getToken', 'fp', '__probeLog', BODY);
  const mod = env(api, getAll, getToken, fp, o.probeLog || PROBE_LOG);
  return { mod: mod, calls: calls };
}

async function main() {
  /* ---------------- [1] bizFolders ---------------- */
  {
    const b = boot({ getAll: async () => ({ data: [{ id: 11, name: '双十一素材', creative_count: '7' }, { id: 12 }] }) });
    const r = await b.mod.bizFolders(900);
    check('[1] 条数', r.length, 2);
    check('[1] id 转字符串', r[0].id, '11');
    check('[1] name 照抄', r[0].name, '双十一素材');
    check('[1] name 缺省用 id', r[1].name, '12');
    check('[1] count 转数字', r[0].count, 7);
    check('[1] count 缺省 0', r[1].count, 0);
  }
  {
    const b = boot({ getAll: async () => ({ data: [] }) });
    await b.mod.bizFolders(900);
    check('[1] 请求路径', b.calls.getAll[0].p, '900/creative_folders');
    check('[1] 读的字段', b.calls.getAll[0].qs.fields, 'id,name,creative_count');
    check('[1] 每页 100', b.calls.getAll[0].qs.limit, 100);
    check('[1] 最多翻 3 页', b.calls.getAll[0].pages, 3);
  }
  {
    const b = boot({ getAll: async () => ({}) });
    check('[1] 没有 data 给空数组', JSON.stringify(await b.mod.bizFolders(1)), '[]');
  }
  {
    /* 钉住现状：源码是 (r.data || []).map(...)，只挡 null/undefined，不挡「不是数组」 */
    let threw = null;
    const b = boot({ getAll: async () => ({ data: 'notarray' }) });
    try { await b.mod.bizFolders(1); } catch (e) { threw = e; }
    has('[1] data 不是数组时直接抛（现状：不判数组）', threw && threw.message, 'map');
  }
  {
    const b = boot({ getAll: async () => ({ data: [] }) });
    await b.mod.bizFolders(null);
    check('[1] 没给 bizId 也照拼（现状）', b.calls.getAll[0].p, 'null/creative_folders');
  }

  /* ---------------- [2] probeFolder：没令牌 ---------------- */
  {
    /* 真实路径：getToken() 找不到可用令牌时抛 NO_TOKEN，out.token 保持空串 → 走「跳过请求」 */
    const b = boot({ tokenThrows: 'NO_TOKEN: 没有可用令牌（试了 6 个候选）' });
    const r = await b.mod.probeFolder(555, 900);
    check('[2] 没令牌也把候选带回去', r.tokenCandidates.length, 2);
    check('[2] 一条诊断', r.probes.length, 1);
    check('[2] 诊断说了为什么没发', r.probes[0].label, '跳过请求');
    has('[2] 说明白了', r.probes[0].msg, '没有可用令牌');
    check('[2] 一个请求都没发', b.calls.api.length, 0);
  }
  {
    const b = boot({ tokenThrows: '读不到 localStorage' });
    const r = await b.mod.probeFolder(555, 900);
    check('[2] 取令牌失败记下来不抛', r.tokenError, '读不到 localStorage');
    check('[2] 没有令牌字段', r.token, '');
    check('[2] 仍然只发一条诊断', r.probes.length, 1);
  }
  {
    const b = boot({ token: 'EAAraw' });
    const r = await b.mod.probeFolder(555, 900);
    check('[2] 令牌走了指纹', r.token, 'EAA…fp(w)');
    check('[2] fp 收到原令牌', b.calls.fp[0], 'EAAraw');
  }

  /* ---------------- [3] 节点反查 ---------------- */
  {
    const b = boot({ apiReply: (p) => (p === '555' ? { id: '555', name: '素材夹', owner_business: { id: 777, name: 'BM甲' } } : { data: [] }) });
    const r = await b.mod.probeFolder(555, '');
    check('[3] 没给 BM 时从节点反查', r.bizId, '777');
    check('[3] 节点这条算通的', r.probes[0].label, '文件夹节点');
    check('[3] 记了 n', r.probes[0].n, 1);
    has('[3] sample 有内容', r.probes[0].sample, 'owner_business');
    check('[3] 读的字段', b.calls.api[0].qs.fields, 'id,name,owner_business{id,name}');
  }
  {
    const b = boot({ apiReply: () => ({ owner_business: { id: 777 } }) });
    const r = await b.mod.probeFolder(555, '900');
    check('[3] 给了 BM 就不覆盖', r.bizId, '900');
  }
  {
    const b = boot({ apiReply: () => ({ owner_business: { name: '没有 id' } }) });
    const r = await b.mod.probeFolder(555, '');
    check('[3] 没有 id 不补', r.bizId, '');
  }
  {
    const b = boot({ api: async () => { const e = new Error('(#10) 没有权限'); e.code = 10; throw e; } });
    const r = await b.mod.probeFolder(555, '');
    check('[3] 节点失败记 code', r.probes[0].code, 10);
    has('[3] 节点失败记原因', r.probes[0].msg, '没有权限');
    check('[3] 失败不算通的', r.probes[0].ok, false);
  }

  /* ---------------- [4] 请求清单 ---------------- */
  {
    const b = boot({ apiReply: () => ({ data: [] }) });
    await b.mod.probeFolder(555, '');
    const paths = b.calls.api.map((c) => c.p);
    check('[4] 没有 BM 时只发两条（节点 + 对照）', paths.length, 2);
    check('[4] 第二条是对照', paths[1], '555/assets');
  }
  {
    const b = boot({ apiReply: () => ({ data: [] }) });
    const r = await b.mod.probeFolder(555, 900);
    const paths = b.calls.api.map((c) => c.p);
    check('[4] 一共七次请求', paths.length, 7);
    check('[4] 顺序一：节点', paths[0], '555');
    check('[4] 顺序二：文件夹下的 assets（对照）', paths[1], '555/assets');
    check('[4] 顺序三：BM 的文件夹列表', paths[2], '900/creative_folders');
    check('[4] 顺序四：带过滤的 creatives', paths[3], '900/creatives');
    check('[4] 顺序五：不带过滤的 creatives', paths[4], '900/creatives');
    check('[4] 顺序六：images', paths[5], '900/images');
    check('[4] 顺序七：videos', paths[6], '900/videos');
    check('[4] 诊断条数与请求数一致', r.probes.length, 7);
  }
  {
    const b = boot({ apiReply: () => ({ data: [{ id: 'a' }, { id: 'b' }] }) });
    const r = await b.mod.probeFolder(555, 900);
    const withFilter = r.probes.filter((p) => p.path === '900/creatives');
    check('[4] 带过滤与不带过滤各一条', withFilter.length, 2);
    const filt = b.calls.api.filter((c) => c.p === '900/creatives');
    ok('[4] 其中一条带 filtering', !!(filt[0].qs && filt[0].qs.filtering), '');
    ok('[4] filtering 是 JSON 串', typeof (filt[0].qs || {}).filtering === 'string', '');
    has('[4] filtering 里带文件夹 id', (filt[0].qs || {}).filtering, '555');
    check('[4] 另一条不带', filt[1].qs && filt[1].qs.filtering, undefined);
  }
  {
    const b = boot({ apiReply: () => ({ data: [] }) });
    await b.mod.probeFolder(555, 900);
    const list = b.calls.api.filter((c) => c.p !== '555');
    const bad = list.filter((c) => c.qs && c.qs.limit !== '5');
    check('[4] 诊断请求每页只要 5 条', bad.length, 0);
  }

  /* ---------------- [5] 结果形状 ---------------- */
  {
    const long = { id: 'x'.repeat(400), data: [] };
    const b = boot({ apiReply: (p) => (p === '555' ? long : { data: [] }) });
    const r = await b.mod.probeFolder(555, 900);
    check('[5] sample 截到 300', r.probes[0].sample.length, 300);
  }
  {
    const b = boot({ apiReply: () => ({ data: [] }) });
    const r = await b.mod.probeFolder(555, 900);
    const last = r.probes[r.probes.length - 1] || {};
    check('[5] 空结果也算通', last.ok, true);
    check('[5] 空结果 n 是 0', last.n, 0);
    ok('[5] 空结果 sample 是字符串', typeof last.sample === 'string', '');
  }
  {
    const b = boot({ api: async (p) => { if (p === '555') return {}; const e = new Error('(#100) 参数不对'); e.code = 100; throw e; } });
    const r = await b.mod.probeFolder(555, 900);
    const bad = r.probes.filter((p) => !p.ok);
    check('[5] 有失败项', bad.length, 6);
    ok('[5] 失败的都带 code', bad.every((p) => p.code === 100), JSON.stringify(bad.map((p) => p.code)));
    ok('[5] 失败的都带 msg', bad.every((p) => String(p.msg).indexOf('参数不对') >= 0), '');
  }
  {
    const b = boot({ apiReply: () => ({ data: [] }) });
    const r = await b.mod.probeFolder(555, 900);
    check('[5] folderId 转字符串', r.folderId, '555');
    check('[5] bizId 转字符串', r.bizId, '900');
  }
  {
    const b = boot({ apiReply: () => ({ data: [] }) });
    const r = await b.mod.probeFolder(null, null);
    check('[5] 都没给时是空串', r.folderId + '|' + r.bizId, '|');
  }

  /* ---------------- [6] 源码守护 ---------------- */
  {
    const BIZ = sliceFn('async function bizFolders(');
    has('[6] 页数上限写的是 3', BIZ, ', 3)');
    has('[6] 每页 100', BIZ, 'limit: 100');
    has('[6] count 转数字', BIZ, 'Number(f.creative_count || 0)');
    has('[6] name 回落 id', BIZ, 'f.name || String(f.id)');

    /* 对照那条的 label 要能一眼看出「它本来就不存在」，否则读诊断的人会以为它是失败 */
    has('[6] 对照那条写明了不存在', PROBE(), '已知不存在');

    has('[6] 没令牌直接返回', PROBE(), '没有可用令牌，上面的请求都没发');
    has('[6] 从节点反查 BM', PROBE(), 'owner_business{id,name}');
    has('[6] 反查只在没给 BM 时', PROBE(), 'if (!out.bizId && owner && owner.id)');
    has('[6] filtering 用 JSON.stringify', PROBE(), "filtering: JSON.stringify([{ field: 'creative_folder_id'");
    has('[6] sample 截 300', PROBE(), '.slice(0, 300)');
    has('[6] 令牌只留指纹', PROBE(), 'out.token = fp(await getToken())');
  }
}

function PROBE() { return sliceFn('async function probeFolder('); }

main().then(() => {
  reported = true;
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('✗ BM 文件夹与诊断：' + fails.length + ' 项失败');
    process.exit(1);
  }
  console.log('✓ BM 文件夹与诊断全部通过（' + pass + ' 项）');
}).catch((e) => {
  reported = true;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 测试自己崩了：' + ((e && e.stack) || e));
  process.exit(1);
});
