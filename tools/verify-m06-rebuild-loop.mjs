/* 06/popup.js 的续建循环里三个小件：
     readCheckpoint  串行读取存档 + 三重校验
     dupInResult     老存档的「已完成」要不要再核一遍
   跑：node tools/verify-m06-rebuild-loop.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = fs.readFileSync(path.join(ROOT, '06', 'popup.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
let reported = false;
process.on('exit', () => {
  if (reported || !fails.length) return;
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('（上面是崩溃前已经记下的失败）');
});

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail === undefined ? '' : '：' + detail));
}
function eq(name, got, want) {
  if (got === want) { pass++; return; }
  fails.push(name + '：期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
}
function has(name, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：「' + String(hay).slice(0, 160) + '」里没有「' + needle + '」');
}

/* 从签名开始按花括号配平切一段 */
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

const READ_FN = sliceBalanced('function readCheckpoint(');
const DUP_FN = sliceBalanced('const dupInResult = (result) => {');

/* ---- 沙箱：readCheckpoint 依赖 snapshots / saved / made / runId / planHash / target ---- */
function bootRead(o) {
  const opts = o || {};
  const calls = { get: [] };
  const body = [
    'var runId = __runId;',
    'var planHash = __planHash;',
    'var target = __target;',
    'var saved = __saved;',
    'var made = saved.stats;',
    'var snapshots = Promise.resolve();',
    READ_FN,
    'return { read: readCheckpoint, getSaved: () => saved, getMade: () => made };',
  ].join('\n');
  const fn = new Function('chrome', '__runId', '__planHash', '__target', '__saved', body);
  const store = opts.store || {};
  const chrome = {
    storage: {
      local: {
        get: (k) => {
          calls.get.push(k);
          const v = opts.get ? opts.get(k, calls.get.length) : store[k];
          return v && typeof v.then === 'function' ? v : Promise.resolve(v === undefined ? {} : { [k]: v });
        },
      },
    },
  };
  const mod = fn(chrome, 'R1', 'H1', 'act_1', opts.saved || { runId: 'R1', planHash: 'H1', actId: 'act_1', stats: { ads: 0, adsTotal: 0, bad: [] } });
  return { mod, calls };
}

function drive(p, limit) {
  const n = limit || 200;
  let out;
  let err = null;
  p.then((v) => { out = v; }, (e) => { err = e; });
  return (async () => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    return { value: out, error: err };
  })();
}

/* ---- 沙箱：dupInResult 只依赖参数 ---- */
function bootDup() {
  return new Function(DUP_FN + '\nreturn dupInResult;')();
}


const OUT = (async () => {
  /* ================= [1] readCheckpoint ================= */
  {
    const b = bootRead({ store: { 'm06.rebuild': { runId: 'R1', planHash: 'H1', actId: 'act_1', stats: { ads: 3, adsTotal: 9, bad: ['x'] } } } });
    const r = await drive(b.mod.read());
    eq('[1] 不抛', r.error && r.error.message, null);
    eq('[1] saved 换成了最新的', b.mod.getSaved().stats.ads, 3);
    eq('[1] made 跟着换', b.mod.getMade().adsTotal, 9);
    eq('[1] 读的是同一个键', b.calls.get[0], 'm06.rebuild');
  }
  {
    const b = bootRead({ store: {} });
    const r = await drive(b.mod.read());
    has('[1] 存档没了要报错', r.error && r.error.message, '重建存档已变更');
  }
  {
    const b = bootRead({ store: { 'm06.rebuild': { runId: 'R2', planHash: 'H1', actId: 'act_1' } } });
    const r = await drive(b.mod.read());
    has('[1] 换了 runId 要报错', r.error && r.error.message, '重建存档已变更');
  }
  {
    const b = bootRead({ store: { 'm06.rebuild': { runId: 'R1', planHash: 'H9', actId: 'act_1' } } });
    const r = await drive(b.mod.read());
    has('[1] 换了计划哈希要报错', r.error && r.error.message, '重建存档已变更');
  }
  {
    const b = bootRead({ store: { 'm06.rebuild': { runId: 'R1', planHash: 'H1', actId: 'act_9' } } });
    const r = await drive(b.mod.read());
    has('[1] 换了户要报错', r.error && r.error.message, '重建存档已变更');
  }
  {
    /* 传进来的 responseRunId 不对 —— 说明回来的消息属于上一轮 */
    const b = bootRead({ store: { 'm06.rebuild': { runId: 'R1', planHash: 'H1', actId: 'act_1' } } });
    const r = await drive(b.mod.read('R0'));
    has('[1] 响应属于上一轮要报错', r.error && r.error.message, '重建存档已变更');
  }
  {
    /* 串行：第二个 read 必须等第一个的 then 跑完才去 get */
    const log = [];
    let release;
    const gate = new Promise((res) => { release = res; });
    const b = bootRead({
      get: (k, n) => {
        log.push('get' + n);
        if (n === 1) return gate.then(() => ({ 'm06.rebuild': { runId: 'R1', planHash: 'H1', actId: 'act_1', stats: { ads: 1, adsTotal: 1, bad: [] } } }));
        return Promise.resolve({ 'm06.rebuild': { runId: 'R1', planHash: 'H1', actId: 'act_1', stats: { ads: 2, adsTotal: 2, bad: [] } } });
      },
    });
    const p1 = b.mod.read();
    const p2 = b.mod.read();
    await drive(Promise.resolve(), 20);
    eq('[1] 第二次读被串起来了', log.join(','), 'get1');
    release();
    await drive(p1, 60);
    await drive(p2, 60);
    eq('[1] 第一次读完才轮到第二次', log.join(','), 'get1,get2');
    eq('[1] 最终是第二次的数据', b.mod.getMade().ads, 2);
  }
  {
    /* 前一次失败不能把后一次带死（snapshots = read.catch(() => {})） */
    let n = 0;
    const b = bootRead({
      get: () => {
        n++;
        if (n === 1) return Promise.reject(new Error('第一次炸了'));
        return Promise.resolve({ 'm06.rebuild': { runId: 'R1', planHash: 'H1', actId: 'act_1', stats: { ads: 5, adsTotal: 5, bad: [] } } });
      },
    });
    const r1 = await drive(b.mod.read());
    has('[1] 第一次真的炸了', r1.error && r1.error.message, '第一次炸了');
    const r2 = await drive(b.mod.read());
    eq('[1] 第二次照样能读', r2.error && r2.error.message, null);
    eq('[1] 第二次读到了', b.mod.getMade().ads, 5);
  }

  /* ================= [2] dupInResult ================= */
  {
    const f = bootDup();
    eq('[2] 没有 result 不算重复', f(null), false);
    eq('[2] 空 nodes 不算重复', f({ nodes: {} }), false);
    eq('[2] 没有 id 的节点跳过', f({ nodes: { 's:0': {}, 's:1': {} } }), false);
    eq('[2] 两个组同一个 id 算重复',
      f({ nodes: { 's:0': { id: '111' }, 's:1': { id: '111' } } }), true);
    eq('[2] 两个组不同 id 不算重复',
      f({ nodes: { 's:0': { id: '111' }, 's:1': { id: '222' } } }), false);
    eq('[2] 两条广告同一个 id 算重复',
      f({ nodes: { 'c:0/s:0/a:0': { id: '9' }, 'c:0/s:0/a:1': { id: '9' } } }), true);
    eq('[2] 广告与组同名不同类不算重复',
      f({ nodes: { 'c:0/s:0': { id: '9' }, 'c:0/s:0/a:0': { id: '9' } } }), false);
    eq('[2] 三类混合且都不重复', f({
      nodes: { 'c:0/s:0': { id: '1' }, 'c:0/s:1': { id: '2' }, 'c:0/s:0/a:0': { id: '3' }, 'c:0/s:0/a:1': { id: '4' } },
    }), false);
  }

  /* ================= [4] 源码守护 ================= */
  {
    has('[4] 串行靠 snapshots 链', READ_FN, 'snapshots = read.catch(() => {});');
    ok('[4] 先挂链再返回', READ_FN.indexOf('snapshots = read.catch') < READ_FN.indexOf('return read;'));
    has('[4] 校验了 runId', READ_FN, 'latest.runId !== runId');
    has('[4] 校验了计划哈希', READ_FN, 'latest.planHash !== planHash');
    has('[4] 校验了户', READ_FN, 'latest.actId !== target');
    has('[4] 报错话术统一', READ_FN, '重建存档已变更，请重新打开弹窗');
    has('[4] 组只认 s:N 形状', DUP_FN, '/^s:\\d+$/');
    has('[4] 广告只认带 /a: 的键', DUP_FN, '/\\/a:/');
    has('[4] 没有 id 的节点不算', DUP_FN, 'if (!n.id) return;');
  }
})();

OUT.then(() => {
  reported = true;
  if (!fails.length) {
    console.log('✓ 续建循环小件全部通过（' + pass + ' 项）');
    return;
  }
  fails.forEach((f) => console.log('✗ ' + f));
  console.log('✗ 续建循环小件：' + fails.length + ' 项失败');
  process.exitCode = 1;
}).catch((e) => {
  reported = true;
  console.log('✗ 测试崩了：' + (e && e.stack || e));
  process.exitCode = 1;
});
