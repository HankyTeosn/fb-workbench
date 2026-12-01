/* 实机采集器（只读）。连一个已经跑着的调试实例，把 06 导入重建这一摊的现场抓成 JSON。
 *
 * 用法：
 *   node tools/live-accept.mjs                       # 采一次，存 docs/live-<时间>.json
 *   node tools/live-accept.mjs --port 9352           # 指定端口
 *   node tools/live-accept.mjs --readback            # 额外查账户里的系列/广告组/广告，和存档对账
 *   node tools/live-accept.mjs --out tmp/snap.json
 *
 * 它只读页面、只发 GET（Graph 的读接口），不点按钮、不改任何东西。
 * 真机四块验收里的「计划 ↔ 存档 ↔ 回读」逐条对账就靠这个。
 */
import fs from 'node:fs';
import { cdpPort } from './cdp-port.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (n) => argv.includes('--' + n);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const PORT = Number(cdpPort(opt('port')));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extensionId() {
  const mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  if (!mf.key) throw new Error('manifest.json 里没有 key，算不出扩展 ID');
  const h = crypto.createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest('hex').slice(0, 32);
  return h.split('').map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

async function api(p, init) {
  let r;
  try { r = await fetch(BASE + p, init); } catch (e) {
    throw new Error(`连不上 ${BASE}（调试实例没起来）。先按 docs/20261107-真机重跑清单.md 起一个。`);
  }
  if (!r.ok) throw new Error(`${p} → HTTP ${r.status}`);
  const t = await r.text();
  try { return JSON.parse(t); } catch (e) { return t; }
}

class CDP {
  static connect(url) {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      const pending = new Map();
      let seq = 0;
      ws.addEventListener('open', () => res(new CDP(ws, pending, () => ++seq)));
      ws.addEventListener('error', () => rej(new Error('WebSocket 连不上：' + url)));
      ws.addEventListener('message', (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message || JSON.stringify(m.error)));
        else p.res(m.result);
      });
    });
  }
  constructor(ws, pending, next) { this.ws = ws; this.pending = pending; this.next = next; }
  send(method, params = {}) {
    const id = this.next();
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`CDP 超时：${method}`)); }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error('页面里报错：' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    }
    return r.result && r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

const COLLECT = `(async () => {
  if (!window.chrome || !chrome.tabs || !chrome.runtime || !chrome.runtime.getManifest) {
    return {
      broken: '这个页面没拿到扩展 API（chrome.tabs / chrome.runtime 不存在）——popup 页没真正加载成',
      title: document.title,
      body: String((document.body && document.body.innerText) || '').slice(0, 400),
    };
  }
  const txt = (id) => { const el = document.getElementById(id); return el ? String(el.textContent || '').trim() : null; };
  const out = { version: '', title: document.title, hints: {}, tabs: [], ping: null, rebuild: null, lastAdv: null };
  try { out.version = chrome.runtime.getManifest().version; } catch (e) { out.versionError = String(e); }
  ['fileHint', 'planHint', 'advHint', 'pageHint', 'pxHint', 'rbStat', 'batchHint', 'whoami'].forEach((id) => {
    const v = txt(id); if (v) out.hints[id] = v;
  });
  const tabs = await chrome.tabs.query({});
  const ads = tabs.filter((t) => /adsmanager\\.facebook\\.com/.test(t.url || ''));
  out.tabs = ads.map((t) => ({ id: t.id, url: t.url, active: !!t.active }));
  out.extensionPages = tabs.filter((t) => /^chrome-extension:\\/\\//.test(t.url || '')).map((t) => t.url);
  if (ads.length) {
    const send = (p) => chrome.tabs.sendMessage(ads[0].id, Object.assign({ __m: 'm06' }, p)).catch((e) => ({ ok: false, error: String(e) }));
    out.ping = await send({ type: 'ping' });
    out.token = await send({ type: 'token' });
    if (out.ping && out.ping.ok && out.ping.result && out.ping.result.act) {
      const act = out.ping.result.act;
      out.act = act;
      out.billing = await send({ type: 'billing', actId: act });
      out.pages = await send({ type: 'pages', actId: act });
      out.pixels = await send({ type: 'gv', path: 'act_' + act + '/adspixels', qs: { fields: 'id,name', limit: '50' } });
      const gv = (p, qs) => send({ type: 'gv', path: p, qs: qs });
      out.live = {
        campaigns: await gv('act_' + act + '/campaigns', { fields: 'id,name,status,effective_status,objective,daily_budget', limit: '100' }),
        adsets: await gv('act_' + act + '/adsets', { fields: 'id,name,status,campaign_id,daily_budget', limit: '200' }),
        ads: await gv('act_' + act + '/ads', { fields: 'id,name,status,effective_status,adset_id,creative{id}', limit: '300' }),
      };
    }
  }
  const st = await chrome.storage.local.get(['m06.rebuild', 'm06.lastAdv', 'm06.lastPlan']);
  out.rebuild = st['m06.rebuild'] || null;
  out.lastAdv = st['m06.lastAdv'] || null;
  out.lastPlan = st['m06.lastPlan'] || null;
  /* 逐条把广告的创意内容读回来：只有 id 对不出「建的东西对不对」 */
  out.adDetails = {};
  out.setDetails = {};
  if (ads.length && out.rebuild) {
    const send3 = (p) => chrome.tabs.sendMessage(ads[0].id, Object.assign({ __m: 'm06' }, p)).catch((e) => ({ ok: false, error: String(e) }));
    const adIds = [];
    const setIdList = [];
    ((out.rebuild.entries) || []).forEach((e) => {
      const nodes = (e.result && e.result.nodes) || {};
      Object.keys(nodes).forEach((k) => {
        const n = nodes[k];
        if (!n || !n.id) return;
        if (/\\/a:/.test(k)) adIds.push(String(n.id));
        else if (/^s:\\d+$/.test(k)) setIdList.push(String(n.id));
      });
    });
    for (const id of adIds.slice(0, 60)) {
      out.adDetails[id] = await send3({ type: 'gv', path: id, qs: { fields: 'id,name,status,adset_id,creative{id,object_story_spec,asset_feed_spec}' } });
    }
    /* 像素挂在广告组的 promoted_object 上，广告层看不到 */
    for (const id of setIdList.slice(0, 40)) {
      out.setDetails[id] = await send3({ type: 'gv', path: id, qs: { fields: 'id,name,status,optimization_goal,promoted_object,daily_budget' } });
    }
  }
  return out;
})()`;

function dupNotes(result) {
  const notes = [];
  const seen = new Map();
  const nodes = (result && result.nodes) || {};
  Object.keys(nodes).forEach((k) => {
    const id = nodes[k] && nodes[k].id;
    if (!id) return;
    if (seen.has(String(id)) && seen.get(String(id)) !== k) {
      notes.push(`${id} 同时算在 ${seen.get(String(id))} 和 ${k} 上`);
    } else {
      seen.set(String(id), k);
    }
  });
  return notes;
}

function reconcile(snap) {
  const lines = [];
  const problems = [];
  const saved = snap.rebuild;
  if (!saved) {
    lines.push('存档：没有 m06.rebuild（这次没跑重建，或跑之前被清掉了）');
    return { lines, problems };
  }
  const entries = saved.entries || [];
  lines.push(`存档：runId ${saved.runId || '—'} · 系列 ${entries.length}/${saved.total == null ? '—' : saved.total} · 收尾 ${saved.finished ? '是' : '否'}`);
  const liveAds = new Set((((snap.live || {}).ads || {}).r || {}).data ? snap.live.ads.r.data.map((a) => String(a.id)) : []);
  const liveSets = new Set((((snap.live || {}).adsets || {}).r || {}).data ? snap.live.adsets.r.data.map((s) => String(s.id)) : []);
  entries.forEach((e) => {
    const r = e.result || {};
    const nodes = r.nodes || {};
    const ads = Object.keys(nodes).filter((k) => /\/a:/.test(k) && nodes[k] && nodes[k].id);
    const sets = Object.keys(nodes).filter((k) => /^s:\d+$/.test(k) && nodes[k] && nodes[k].id);
    const dups = dupNotes(r);
    lines.push(`  · ${e.name}：complete=${!!r.complete} built=${!!r.built} degraded=${r.degraded || 0} 系列节点=${sets.length} 广告节点=${ads.length}`
      + (r.fatal ? ` fatal=${r.fatal}` : ''));
    dups.forEach((d) => problems.push(`${e.name}：节点归属重复 —— ${d}`));
    if (r.complete === true && dups.length) problems.push(`${e.name}：标了完成但归属有重复`);
    if (r.fatal && !r.fatalMessage) problems.push(`${e.name}：fatal 没有说明`);
    if (liveAds.size) {
      const missAds = ads.map((k) => String(nodes[k].id)).filter((id) => !liveAds.has(id));
      const missSets = sets.map((k) => String(nodes[k].id)).filter((id) => !liveSets.has(id));
      if (missAds.length) problems.push(`${e.name}：存档里的 ${missAds.length} 条广告 id 在账户里查不到（${missAds.slice(0, 3).join(', ')}…）`);
      if (missSets.length) problems.push(`${e.name}：存档里的 ${missSets.length} 个广告组 id 在账户里查不到（${missSets.slice(0, 3).join(', ')}…）`);
    }
    if (e.error) problems.push(`${e.name}：存档里记着错误 —— ${e.error}`);
  });
  if (liveAds.size) {
    const claimed = new Set();
    entries.forEach((e) => Object.keys((e.result || {}).nodes || {}).forEach((k) => {
      const n = (e.result.nodes || {})[k];
      if (/\/a:/.test(k) && n && n.id) claimed.add(String(n.id));
    }));
    const orphans = [...liveAds].filter((id) => !claimed.has(id));
    if (orphans.length) lines.push(`回读：账户里还有 ${orphans.length} 条广告不在本轮存档里（以前跑的，正常）`);
  }

  /* —— 计划 ↔ 回读：建出来的东西和打算建的对得上吗 —— */
  const plan = snap.lastPlan;
  if (!plan) {
    lines.push('计划：没有 m06.lastPlan（2.5.37 之前的重建不留快照，下一次跑就有了）');
  } else {
    const pages = new Set();
    const links = new Set();
    const langCounts = new Set();
    const pixSet = new Set();
    const hashSet = new Set();
    let plannedAds = 0;
    (plan.campaigns || []).forEach((c) => (c.adsets || []).forEach((s) => {
      if (s.pixelId) pixSet.add(String(s.pixelId));
      (s.ads || []).forEach((a) => {
        plannedAds++;
        if (a.pageId) pages.add(String(a.pageId));
        if (a.link) links.add(String(a.link));
        if (a.imageHash) hashSet.add(String(a.imageHash));
        if (a.langs && a.langs.length) langCounts.add(a.langs.length);
      });
    }));
    lines.push(`计划：${plannedAds} 条广告 · 主页 ${pages.size} 个 · 落地链接 ${links.size} 条 · 像素 ${pixSet.size} 个 · 图片 ${hashSet.size} 张 · 语言位 ${[...langCounts].join('/') || '—'}`);
    let checked = 0;
    entries.forEach((e) => {
      const nodes = (e.result || {}).nodes || {};
      Object.keys(nodes).forEach((k) => {
        const n = nodes[k];
        if (!/\/a:/.test(k) || !n || !n.id) return;
        const d = (snap.adDetails || {})[n.id];
        const ad = d && d.r;
        if (!ad || ad.error) return;
        checked++;
        const cr = ad.creative || {};
        const oss = cr.object_story_spec || {};
        const afs = cr.asset_feed_spec || {};
        const pid = String(oss.page_id || '');
        if (pid && pages.size && !pages.has(pid)) {
          problems.push(`${n.id}：创意挂在主页 ${pid} 上，计划里没这个主页（计划：${[...pages].slice(0, 3).join(' / ')}）`);
        }
        const got = [String((oss.link_data || {}).link || '')]
          .concat(((afs.link_urls) || []).map((x) => String(x.website_url || '')))
          .filter(Boolean);
        const bad = got.filter((u) => links.size && !links.has(u));
        if (bad.length) problems.push(`${n.id}：落地链接 ${bad[0]} 不在计划里的链接里`);
        const langN = ((afs.bodies) || []).length;
        if (langN && langCounts.size && !langCounts.has(langN)) {
          problems.push(`${n.id}：创意里有 ${langN} 个语言位，计划里没这个数（${[...langCounts].join('/')}）`);
        }
        /* 素材：单图在 link_data.image_hash，多形态在 asset_feed_spec.images[].hash。
         * 取不到就当这层没查到，不记问题——位置随形态变，硬判会误报。 */
        const hashes = [String((oss.link_data || {}).image_hash || '')]
          .concat(((afs.images) || []).map((x) => String((x && x.hash) || '')))
          .filter(Boolean);
        if (hashes.length && hashSet.size) {
          const badH = hashes.filter((h) => !hashSet.has(h));
          if (badH.length && badH.length === hashes.length) {
            problems.push(`${n.id}：创意里的图片 ${badH[0].slice(0, 12)}… 跟计划里的 ${hashSet.size} 张都不一样`);
          }
        }
      });
    });
    /* 像素在广告组的 promoted_object 上，广告层拿不到 */
    let pixChecked = 0;
    Object.keys(snap.setDetails || {}).forEach((sid) => {
      const d = (snap.setDetails || {})[sid];
      const po = (d && d.r && d.r.promoted_object) || null;
      if (!po || !po.pixel_id) return;
      pixChecked++;
      const p = String(po.pixel_id);
      if (pixSet.size && !pixSet.has(p)) {
        problems.push(`广告组 ${sid}：像素 ${p} 不在计划的像素里（计划：${[...pixSet].slice(0, 3).join(' / ')}）`);
      }
    });
    if (pixChecked) lines.push(`像素对账：比了 ${pixChecked} 个广告组`);
    lines.push(`计划对账：比了 ${checked} 条广告的创意内容`);
  }
  return { lines, problems };
}

/* --compare：把几轮采集摆一起，验「重复性」那一块。
 * 三轮重建应该：runId 各不相同、对象 id 各不相同、数量规模一致。
 * 数量差太多说明随机/分组不稳；id 撞了说明上一轮的对象被复用。 */
function compareMode() {
  const i = argv.indexOf('--compare');
  const files = argv.slice(i + 1).filter((s) => !s.startsWith('--'));
  if (files.length < 2) throw new Error('--compare 至少给两个快照：node tools/live-accept.mjs --compare docs/live-a.json docs/live-b.json');
  const rows = files.map((f) => {
    const j = JSON.parse(fs.readFileSync(path.resolve(ROOT, f), 'utf8'));
    const snap = j.snapshot || {};
    const saved = snap.rebuild || null;
    const entries = (saved && saved.entries) || [];
    const adIds = [];
    const setIds = [];
    entries.forEach((e) => Object.keys((e.result && e.result.nodes) || {}).forEach((k) => {
      const n = e.result.nodes[k];
      if (!n || !n.id) return;
      if (/\/a:/.test(k)) adIds.push(String(n.id));
      else if (/^s:\d+$/.test(k)) setIds.push(String(n.id));
    }));
    const liveAds = (((snap.live || {}).ads || {}).r || {}).data;
    return {
      file: path.basename(f),
      act: snap.act,
      runId: saved && saved.runId,
      campaigns: entries.length,
      adsets: setIds.length,
      ads: adIds.length,
      finished: !!(saved && saved.finished),
      liveAds: Array.isArray(liveAds) ? liveAds.length : 0,
      adIds,
      setIds,
      problems: (j.reconcile && j.reconcile.problems) || [],
    };
  });

  const problems = [];
  const cols = ['file', 'act', 'runId', 'campaigns', 'adsets', 'ads', 'finished', 'liveAds'];
  console.log(cols.map((c) => String(c).padEnd(10)).join(''));
  rows.forEach((r) => console.log(cols.map((c) => String(r[c] == null ? '—' : r[c]).padEnd(10)).join('')));

  const runIds = rows.map((r) => String(r.runId || '')).filter(Boolean);
  if (new Set(runIds).size !== runIds.length) {
    problems.push('有两轮用同一个 runId（' + runIds.join(' / ') + '）：第二轮直接复用了上一轮的存档，不算独立一轮');
  }
  const allAds = [].concat(...rows.map((r) => r.adIds));
  const dupAds = [...new Set(allAds.filter((id, idx) => allAds.indexOf(id) !== idx))];
  if (dupAds.length) problems.push('跨轮出现相同的广告 id：' + dupAds.join(', ') + '（对象被复用了，不是新建）');
  const allSets = [].concat(...rows.map((r) => r.setIds));
  const dupSets = [...new Set(allSets.filter((id, idx) => allSets.indexOf(id) !== idx))];
  if (dupSets.length) problems.push('跨轮出现相同的广告组 id：' + dupSets.join(', '));

  const counts = rows.map((r) => r.ads).filter((n) => n > 0);
  if (counts.length > 1) {
    const lo = Math.min(...counts);
    const hi = Math.max(...counts);
    if (lo / hi < 0.8) problems.push('各轮建出来的广告数差太多：' + counts.join(' / ') + '（同一份表应该差不多）');
  }
  rows.forEach((r) => {
    if (!r.finished) problems.push(r.file + '：这一轮没收尾（finished=false）');
    if (r.problems.length) problems.push(r.file + '：那份快照本身的对账就有 ' + r.problems.length + ' 处问题');
    if (r.liveAds && r.ads && r.liveAds < r.ads) problems.push(r.file + '：回读只有 ' + r.liveAds + ' 条广告，存档记了 ' + r.ads + ' 条');
  });

  if (problems.length) {
    console.log('');
    console.log('✗ 重复性比对发现 ' + problems.length + ' 处：');
    problems.forEach((p) => console.log('  · ' + p));
  } else {
    console.log('');
    console.log('✓ ' + rows.length + ' 轮比对通过：runId 与对象 id 都不重复，数量规模一致');
  }
  return problems.length ? 1 : 0;
}

/* --selftest：拿两份合成快照喂 reconcile，验「该报的报、该过的不误报」。
 * 真机没起的时候也能改这段代码，不用等有人登录。 */
function selfTest() {
  /* 计划侧固定不变，只有回读侧可以被改坏 —— 反了就测不出东西 */
  const PLAN = { page: 'p1', link: 'https://a.com/x', pixel: '999', hash: 'h1' };
  const mk = (got) => {
    const g = Object.assign({}, PLAN, got || {});
    return {
      version: '2.5.37',
      act: '123',
      rebuild: { entries: [{
        name: 'C1', actId: 'act_123',
        result: {
          complete: true, built: true, degraded: 0,
          nodes: { campaign: { id: 'c1' }, 's:0': { id: 's1' }, 's:0/a:0/p:0': { id: 'ad_1' } },
        },
      }] },
      live: { ads: { r: { data: [{ id: 'ad_1' }] } }, adsets: { r: { data: [{ id: 's1' }] } } },
      lastPlan: { act: '123', campaigns: [{ name: 'C1', adsets: [{ name: 'S1', pixelId: PLAN.pixel, ads: [{
        name: 'A', pageId: PLAN.page, link: PLAN.link, imageHash: PLAN.hash, langs: ['en_US'],
      }] }] }] },
      adDetails: { ad_1: { r: { id: 'ad_1', name: 'A', creative: { object_story_spec: {
        page_id: g.page, link_data: { link: g.link, image_hash: g.hash },
      } } } } },
      setDetails: { s1: { r: { id: 's1', promoted_object: { pixel_id: g.pixel } } } },
    };
  };

  const cases = [
    ['全对得上 → 0 问题', mk(), []],
    ['主页不对 → 报主页', mk({ page: 'pX' }), ['主页 pX']],
    ['链接不对 → 报链接', mk({ link: 'https://b.com/y' }), ['落地链接 https://b.com/y']],
    ['像素不对 → 报像素', mk({ pixel: '888' }), ['像素 888']],
    ['图片不对 → 报图片', mk({ hash: 'hX' }), ['图片 hX']],
  ];
  let bad = 0;
  cases.forEach((c) => {
    const [label, snap, want] = c;
    const { problems } = reconcile(snap);
    const ok = want.every((w) => problems.some((p) => p.indexOf(w) >= 0)) && (want.length || problems.length === 0);
    if (!ok) {
      bad++;
      console.log(`✗ ${label}`);
      if (problems.length) problems.forEach((p) => console.log('    ' + p));
      else console.log('    （没报问题）');
    } else {
      console.log(`✓ ${label}`);
    }
  });
  console.log(bad ? `\n✗ ${bad} 条不对` : '\n✓ 自测全过');
  return bad ? 1 : 0;
}

async function main() {
  if (argv.includes('--selftest')) process.exit(selfTest());
  if (argv.includes('--compare')) process.exit(compareMode());
  const ver = await api('/json/version');
  const list = await api('/json/list');
  let page = list.find((t) => /^chrome-extension:\/\/[a-p]{32}\/06\/popup\.html/.test(t.url || ''));
  let opened = false;
  if (!page) {
    const id = extensionId();
    const url = `chrome-extension://${id}/06/popup.html`;
    const r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
    if (!r.ok) throw new Error(`开 popup 页失败：HTTP ${r.status}`);
    await sleep(1200);
    const l2 = await api('/json/list');
    page = l2.find((t) => /\/06\/popup\.html/.test(t.url || ''));
    if (!page) throw new Error('开了 popup 页但 /json/list 里找不到它。扩展加载了吗？');
    opened = true;
  }

  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  if (opened) await sleep(800);
  const snap = await cdp.eval(COLLECT);
  cdp.close();

  if (snap.broken) {
    const hint = /ERR_BLOCKED_BY_CLIENT|已被屏蔽/.test(String(snap.body || ''))
      ? '页面被 Chrome 屏蔽（ERR_BLOCKED_BY_CLIENT）＝扩展没加载。去 chrome://extensions 开开发者模式，' +
        '「加载已解压的扩展程序」选 ' + ROOT + '，加载完再跑一次。'
      : '页面里没有扩展 API。确认这个 popup 是从 chrome-extension:// 打开的，不是 file:// 或 http://。';
    throw new Error(snap.broken + '\n  ' + hint + (snap.body ? '\n  页面文字：' + snap.body.replace(/\s+/g, ' ').slice(0, 160) : ''));
  }
  if (!snap.version) throw new Error('读不到扩展版本：这个页面可能没加载成，去 chrome://extensions 看一眼扩展状态。');
  snap.port = PORT;
  snap.browser = ver.Browser;
  snap.collectedAt = new Date().toISOString();

  const rec = reconcile(snap);
  const outPath = path.resolve(ROOT, opt('out', `docs/live-${snap.collectedAt.replace(/[:.]/g, '').slice(0, 15)}.json`));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ snapshot: snap, reconcile: rec }, null, 2), 'utf8');

  const me = snap.ping && snap.ping.ok && snap.ping.result && snap.ping.result.me;
  console.log(`实例 ${ver.Browser} · 扩展 ${snap.version}（${opened ? '新开' : '复用'} popup）`);
  console.log(`登录 ${me ? me.name + ' / ' + me.id : '没读到'}`);
  console.log(`目标户 act_${snap.act || '—'} · 主页 ${snap.pages && snap.pages.ok ? ((snap.pages.result.pages || []).length + ' 个') : '没读到'}`
    + ` · 像素 ${snap.pixels && snap.pixels.r && Array.isArray(snap.pixels.r.data) ? snap.pixels.r.data.length + ' 个' : '没读到'}`);
  if (snap.billing && snap.billing.ok) {
    const b = snap.billing.result;
    console.log(`支付：${b.canCreateAds ? '可建' : '不可建'}${b.funding ? ' · ' + b.funding.display_string : ''}${b.accountStatus ? '' : ' · 账户状态异常'}`);
  }
  Object.keys(snap.hints).forEach((k) => console.log(`  ${k}: ${snap.hints[k]}`));
  rec.lines.forEach((l) => console.log(l));
  if (rec.problems.length) {
    console.log('\n✗ 对账发现 ' + rec.problems.length + ' 处问题：');
    rec.problems.forEach((p) => console.log('  · ' + p));
  } else if (snap.rebuild) {
    console.log('\n✓ 存档与回读对得上');
  }
  console.log('\n落盘：' + path.relative(ROOT, outPath));
  process.exit(rec.problems.length ? 1 : 0);
}

main().catch((e) => { console.error('✗ ' + e.message); process.exit(1); });
