// FB 列布局同步器 v2 · content script（运行在 Ads Manager 页面，isolated world）
// 职责：读写 Meta Ads Manager 的「列预设」(column presets)，实现跨账户复制布局。
// v2 相比 v1：接口版本自动降级、结构化诊断、导入前可探测目标账户当前布局。
(() => {
  if (window.__fbLayoutSyncV2Loaded) return;
  window.__fbLayoutSyncV2Loaded = true;

  const API_HOST = 'https://adsmanager-graph.facebook.com/';
  const GRAPH_HOST = 'https://graph.facebook.com/';   // 仅用于拉账户列表兜底
  const VERSIONS = ['v23.0', 'v22.0', 'v21.0', 'v20.0'];
  let apiVersion = null;          // 探测成功后记住可用版本
  let lastDiag = null;

  /* ---------------- 令牌 ---------------- */
  function tokenFromLocalStorage() {
    try {
      const keys = ['__accessToken', 'ACT_ACCESS_TOKEN', 'ACCESS_TOKEN', 'accessToken', 'token'];
      for (const k of keys) {
        const v = localStorage.getItem(k);
        if (v && v.length > 20) return v;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  /* 不再往主世界注入脚本（那会触发 Facebook 的「扩展干扰」警告）。
     Ads Manager 请求 Graph 时把 access_token 挂在 URL 上，
     performance 资源条目里留着这些地址，隔离世界就能读到。 */
  function tokenFromPerformance() {
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (const e of entries) {
        const m = String(e.name || '').match(/[?&]access_token=(EAA[A-Za-z0-9_-]{20,})/);
        if (m) return m[1];
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function tokenFromInlineScripts() {
    try {
      const nodes = document.querySelectorAll('script:not([src])');
      for (const n of nodes) {
        const text = n.textContent || '';
        if (text.length < 40 || text.indexOf('access_token') < 0) continue;
        const m = text.match(/"access_token"\s*:\s*"(EAA[A-Za-z0-9_-]{20,})"/);
        if (m) return m[1];
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  async function getToken() {
    const ls = tokenFromLocalStorage();
    if (ls) return ls;
    const perf = tokenFromPerformance();
    if (perf) return perf;
    return tokenFromInlineScripts();
  }

  function getAccountId() {
    const m = window.location.href.match(/[?&#]act=(\d+)/);
    return m ? m[1] : null;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------- API（带版本降级） ---------------- */
  function isVersionError(js) {
    const e = js && js.error;
    if (!e) return false;
    return e.code === 2635 || /version|deprecat/i.test(String(e.message || ''));
  }

  async function request(version, path, { method = 'GET', qs, body, host = API_HOST } = {}) {
    const token = await getToken();
    if (!token) {
      const err = new Error('未获取到页面访问令牌。请刷新 Ads Manager 页面（F5）后重试。');
      err.code = 'NO_TOKEN';
      throw err;
    }
    let url = host + version + '/' + path;
    let payload;
    const headers = { accept: '*/*', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' };
    // access_token 走 query 是 Graph API 的标准用法，不能改成 header（会 400）。
    // 因此全文件禁止 console 打印 url / params，避免令牌落进控制台与网络日志。
    if (method === 'GET') {
      const params = new URLSearchParams(qs || {});
      params.set('access_token', token);
      url += '?' + params.toString();
    } else {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(Object.assign({ access_token: token }, body || {})).toString();
    }
    const res = await fetch(url, { method, credentials: 'include', headers, body: payload });
    let js;
    try {
      js = await res.json();
    } catch (e) {
      const err = new Error('接口返回非 JSON（HTTP ' + res.status + '）。可能登录已失效或被风控拦截。');
      err.code = 'BAD_RESPONSE';
      throw err;
    }
    if (js.error) {
      if (isVersionError(js)) {
        const err = new Error('接口版本 ' + version + ' 已不可用');
        err.code = 'VERSION';
        err.detail = js.error;
        throw err;
      }
      const err = new Error('API 错误：' + (js.error.message || JSON.stringify(js.error)));
      err.code = 'API_ERROR';
      err.detail = js.error;
      throw err;
    }
    return js;
  }

  async function api(path, opts) {
    const order = apiVersion ? [apiVersion].concat(VERSIONS.filter((v) => v !== apiVersion)) : VERSIONS.slice();
    let lastErr = null;
    for (const v of order) {
      try {
        const js = await request(v, path, opts);
        if (apiVersion !== v) {
          apiVersion = v;
          lastDiag = { version: v, at: Date.now() };
        }
        return js;
      } catch (e) {
        lastErr = e;
        if (e.code === 'NO_TOKEN' || e.code === 'BAD_RESPONSE') throw e;
        if (e.code !== 'VERSION') throw e;
        // 版本不可用 → 继续试下一个
      }
    }
    throw lastErr || new Error('接口调用失败');
  }

  /* ---------------- 预设读取 ---------------- */
  async function fetchAccountData(accountId) {
    const fields = JSON.stringify([
      'user_settings{id,column_presets{attribution_windows,columns,id,name,time_created,time_updated}}',
      'ad_column_sizes{page,tab,report,view,columns}'
    ]);
    const js = await api('act_' + accountId, { qs: { fields } });
    const presets = (js.user_settings && js.user_settings.column_presets
      ? js.user_settings.column_presets.data
      : []) || [];
    return { presets, userSettingsId: js.user_settings && js.user_settings.id };
  }

  /* ---------------- 自定义指标 ---------------- */
  const CUSTOM_PREFIX = 'custom_derived_metrics:';

  function extractCustomIds(preset) {
    const ids = [];
    (preset.columns || []).forEach((col) => {
      const id = col && col.column_id;
      if (typeof id === 'string' && id.indexOf(CUSTOM_PREFIX) === 0) {
        ids.push(id.slice(CUSTOM_PREFIX.length));
      }
    });
    return ids;
  }

  async function fetchCustomMetrics(accountId) {
    const js = await api('act_' + accountId + '/ad_custom_derived_metrics', {
      qs: { fields: 'id,name,formula,format_type,description' }
    });
    return js.data || [];
  }

  async function createCustomMetric(accountId, metric) {
    const data = {
      name: metric.name,
      formula: metric.formula,
      format_type: metric.format_type || 'FLOAT',
      permission: 'shared'
    };
    if (metric.description) data.description = metric.description;
    const js = await api('act_' + accountId + '/ad_custom_derived_metrics', { method: 'POST', body: data });
    return js.id || null;
  }

  async function waitForMetrics(accountId, ids) {
    if (!ids.length) return true;
    for (let i = 1; i <= 10; i++) {
      const list = await fetchCustomMetrics(accountId);
      const have = new Set(list.map((m) => String(m.id)));
      if (ids.every((id) => have.has(String(id)))) return true;
      await sleep(1500);
    }
    return false;
  }

  function replaceCustomIds(value, mapping) {
    if (Array.isArray(value)) return value.map((v) => replaceCustomIds(v, mapping));
    if (value && typeof value === 'object') {
      const out = {};
      Object.keys(value).forEach((k) => { out[k] = replaceCustomIds(value[k], mapping); });
      return out;
    }
    if (typeof value === 'string' && value.indexOf(CUSTOM_PREFIX) === 0) {
      const oldId = value.slice(CUSTOM_PREFIX.length);
      const newId = mapping[oldId];
      return newId ? CUSTOM_PREFIX + newId : value;
    }
    return value;
  }

  /* ---------------- 写入 ---------------- */
  async function getOrCreateUserSettings(accountId) {
    const js = await api('act_' + accountId, { qs: {} });
    if (js.user_settings && js.user_settings.id) return js.user_settings.id;
    const created = await api('act_' + accountId + '/user_settings', { method: 'POST', body: {} });
    if (!created.id) throw new Error('无法创建 user_settings');
    return created.id;
  }

  async function uploadPreset(userSettingsId, preset) {
    const js = await api(String(userSettingsId) + '/column_presets', {
      method: 'POST',
      body: {
        name: preset.name,
        attribution_windows: JSON.stringify(preset.attribution_windows),
        columns: JSON.stringify(preset.columns)
      }
    });
    if (!js.id) throw new Error('创建列预设失败');
    return js.id;
  }

  async function setDefaultPreset(accountId, presetId) {
    await api('act_' + accountId + '/user_settings', {
      method: 'POST',
      body: {
        // 接口要求这个字段本身是"JSON 字符串"，用 JSON.stringify 生成，
        // 避免手拼导致 presetId 含引号时结构坏掉
        default_column_preset: JSON.stringify({ id: String(presetId) }),
        default_column_preset_id: presetId
      }
    });
  }

  function reloadWithPreset(presetId) {
    const url = new URL(window.location.href);
    url.searchParams.set('column_preset', presetId);
    window.location.href = url.toString();
  }

  /* ---------------- 核心 ---------------- */
  async function capture() {
    const accountId = getAccountId();
    if (!accountId) throw new Error('无法从 URL 识别广告账户（地址里没有 act= 参数）');
    const { presets } = await fetchAccountData(accountId);
    if (!presets.length) {
      throw new Error('当前账户没有已保存的列预设。请先在「列」菜单点「保存为预设」，再回来保存模板。');
    }
    const urlPreset = new URL(window.location.href).searchParams.get('column_preset');
    const selected = presets.find((p) => String(p.id) === String(urlPreset)) || presets[0];
    const ids = extractCustomIds(selected);
    let metrics = [];
    if (ids.length) {
      const all = await fetchCustomMetrics(accountId);
      metrics = all.filter((m) => ids.indexOf(String(m.id)) >= 0).map((m) => ({
        id: m.id, name: m.name, formula: m.formula,
        format_type: m.format_type, description: m.description || ''
      }));
    }
    return {
      ok: true,
      accountId,
      version: apiVersion,
      preset: selected,
      customMetrics: metrics,
      presets: presets.map((p) => ({ id: p.id, name: p.name, columns: (p.columns || []).length })),
      activePresetId: selected.id
    };
  }

  async function probe() {
    const accountId = getAccountId();
    if (!accountId) throw new Error('无法从 URL 识别广告账户');
    const { presets } = await fetchAccountData(accountId);
    const urlPreset = new URL(window.location.href).searchParams.get('column_preset');
    const current = presets.find((p) => String(p.id) === String(urlPreset)) || presets[0] || null;
    return {
      ok: true,
      accountId,
      version: apiVersion,
      current: current ? {
        id: current.id,
        name: current.name,
        columns: (current.columns || []).map((c) => c.column_id).filter(Boolean)
      } : null,
      count: presets.length
    };
  }

  /* ---------------- 账户列表（批量用） ---------------- */
  const STATUS_LABEL = {
    1: '正常', 2: '已停用', 3: '未结算', 7: '风险审核', 8: '待关闭', 9: '处理中',
    100: '待关闭', 101: '已关闭', 201: '正常', 202: '已关闭'
  };

  async function fetchAccountPage(path, after, host) {
    const qs = { fields: 'id,name,account_status,currency', limit: '200' };
    if (after) qs.after = after;
    return await api(path, { qs: qs, host: host });
  }

  // 分页拉完一个来源的全部账户；拉不到就抛错，交给上层换下一个来源
  async function collectAccounts(path, host) {
    const rows = [];
    let after = null;
    for (let page = 0; page < 10; page++) {
      const js = await fetchAccountPage(path, after, host);
      const data = js.data || [];
      rows.push.apply(rows, data);
      after = js.paging && js.paging.cursors && js.paging.cursors.after;
      if (!after || !data.length) break;
    }
    if (!rows.length) {
      const err = new Error('该来源没有返回账户');
      err.code = 'EMPTY_LIST';
      throw err;
    }
    return rows;
  }

  async function listAccounts() {
    // 依次尝试：Ads Manager 内部接口 → 内部别名 → 公开 Graph 接口
    const sources = [
      ['me/adaccounts', API_HOST],
      ['me/assigned_ad_accounts', API_HOST],
      ['me/adaccounts', GRAPH_HOST]
    ];
    let rows = null;
    let lastErr = null;
    for (const s of sources) {
      try {
        rows = await collectAccounts(s[0], s[1]);
        break;
      } catch (e) {
        lastErr = e;
        if (e.code === 'NO_TOKEN' || e.code === 'BAD_RESPONSE') throw e;
      }
    }
    if (!rows) throw lastErr || new Error('获取账户列表失败');

    const out = [];
    const seen = {};
    rows.forEach((a) => {
      const id = String(a.id || '').replace(/^act_/, '');
      if (!id || seen[id]) return;
      seen[id] = 1;
      out.push({
        id: id,
        name: a.name || ('act_' + id),
        status: a.account_status,
        statusLabel: STATUS_LABEL[a.account_status] || (a.account_status ? '状态 ' + a.account_status : '未知'),
        active: a.account_status === 1 || a.account_status === 201,
        currency: a.currency || ''
      });
    });
    out.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
    return { ok: true, accounts: out, total: out.length, current: getAccountId(), version: apiVersion };
  }

  /* ---------------- 自定义指标复用 ---------------- */
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();

  // 目标账户里已有同名同公式的指标就直接复用，避免批量时重复建一堆垃圾指标
  async function ensureMetrics(accountId, metrics) {
    const mapping = {};
    const created = [];
    if (!metrics || !metrics.length) return { mapping, created };
    let existing = [];
    try { existing = await fetchCustomMetrics(accountId); } catch (e) { existing = []; }
    for (const m of metrics) {
      const hit = existing.find((x) => norm(x.name) === norm(m.name) && norm(x.formula) === norm(m.formula));
      if (hit) { mapping[m.id] = hit.id; continue; }
      const newId = await createCustomMetric(accountId, m);
      if (!newId) throw new Error('创建自定义指标失败：' + m.name);
      mapping[m.id] = newId;
      created.push(newId);
    }
    return { mapping, created };
  }

  /* ---------------- 单账户写入（不刷新页面，批量可复用） ---------------- */

  // 户里已经有一份同名预设就不要再建一份——之前批量跑过几轮，很多户里堆了五六个「888」
  // 拆成纯函数：预检阶段已经拿到整份 presets 了，不必再为了查重多跑一趟接口
  function pickSameName(presets, name) {
    const want = norm(name);
    if (!want || !presets || !presets.length) return null;
    const hits = presets.filter((p) => norm(p.name) === want);
    if (!hits.length) return null;
    hits.sort((a, b) => Number(b.time_updated || b.time_created || 0) - Number(a.time_updated || a.time_created || 0));
    return { preset: hits[0], count: hits.length };
  }

  async function findSameNamePreset(accountId, name) {
    if (!norm(name)) return null;
    let presets = null;
    try {
      presets = (await fetchAccountData(accountId)).presets;
    } catch (e) {
      return null; // 读不到就当没有，让正常流程去建，别因为探测失败整户失败
    }
    return pickSameName(presets, name);
  }

  async function applyToAccount(accountId, template, opts) {
    const skipIfExists = !opts || opts.skipIfExists !== false;
    // opts.skipCheck：预检阶段已经查过这个户、确认没有同名的，这里不再白跑一趟
    if (skipIfExists && !(opts && opts.skipCheck)) {
      const same = await findSameNamePreset(accountId, template.preset && template.preset.name);
      if (same) {
        return {
          presetId: same.preset.id,
          skipped: true,
          sameNameCount: same.count,
          reason: '已有同名预设「' + same.preset.name + '」' + (same.count > 1 ? '（共 ' + same.count + ' 个）' : '')
        };
      }
    }
    const preset = JSON.parse(JSON.stringify(template.preset));
    const { mapping, created } = await ensureMetrics(accountId, template.customMetrics);
    if (created.length) {
      const ready = await waitForMetrics(accountId, created);
      if (!ready) throw new Error('自定义指标同步超时，请稍后重试');
    }
    const toUpload = replaceCustomIds(preset, mapping);
    // 预检时已经读到 user_settings.id 就复用，省掉一次「act_xxx?fields=」往返
    const usId = (opts && opts.usId) || await getOrCreateUserSettings(accountId);
    const presetId = await uploadPreset(usId, toUpload);
    await setDefaultPreset(accountId, presetId);
    return {
      presetId: presetId,
      metricsCreated: created.length,
      metricsReused: Object.keys(mapping).length - created.length
    };
  }

  async function apply(template, force) {
    const accountId = getAccountId();
    if (!accountId) throw new Error('无法从 URL 识别广告账户');
    const r = await applyToAccount(accountId, template, { skipIfExists: !force });
    if (r.skipped) {
      return { ok: true, skipped: true, reason: r.reason, presetId: r.presetId, accountId, version: apiVersion };
    }
    // 先回包再刷新，避免响应被页面跳转吃掉
    setTimeout(() => reloadWithPreset(r.presetId), 700);
    return {
      ok: true, presetId: r.presetId, accountId, version: apiVersion,
      metricsCreated: r.metricsCreated + r.metricsReused
    };
  }

  /* ---------------- 批量任务 ---------------- */
  // 每个页面会话独立存档；新开 Ads Manager 不能覆盖/中断另一个标签页。
  const BATCH_OWNER = crypto.randomUUID();
  const BATCH_KEY = 'm02.batchJob.' + BATCH_OWNER;
  const BATCH_GAP_MS = 400;        // 同一个写入槽位相邻两户之间的间隔
  const PREFLIGHT_CONCURRENCY = 6; // 预检只读，可以多开：一次查完所有户有没有同名预设
  const APPLY_CONCURRENCY = 3;     // 真正写接口，压低并发避免触发频率限制
  let batchRunning = false;
  let batchCancel = false;
  let activeBatchJob = null;

  // 固定宽度并发池：limit 个 worker 轮着取，谁先空谁先取下一个
  async function pool(items, limit, worker) {
    const list = items || [];
    if (!list.length) return;
    const width = Math.max(1, Math.min(Number(limit) || 1, list.length));
    let cursor = 0;
    const runners = [];
    for (let i = 0; i < width; i++) {
      runners.push((async () => {
        for (;;) {
          const idx = cursor++;
          if (idx >= list.length) return;
          await worker(list[idx], idx);
        }
      })());
    }
    await Promise.all(runners);
  }

  // doneCount 一律从各户终态现算，避免并发下计数器错位
  function syncCounts(job) {
    let ok = 0, skip = 0, fail = 0;
    (job.accounts || []).forEach((a) => {
      if (a.state === 'ok') ok++;
      else if (a.state === 'skipped') skip++;
      else if (a.state === 'fail') fail++;
    });
    job.okCount = ok;
    job.skipCount = skip;
    job.failCount = fail;
    job.doneCount = ok + skip + fail;
    return job.doneCount;
  }

  function persistJob(job) {
    syncCounts(job);
    return new Promise((resolve) => {
      try { chrome.storage.local.set({ [BATCH_KEY]: job }, () => resolve()); }
      catch (e) { resolve(); }
    });
  }

  // 预检：只读，拿这个户的预设列表 + user_settings.id。
  // 有同名预设（且勾了跳过）就当场判定，写入阶段根本不给它排队。
  async function preflightAccount(a, job) {
    const data = await fetchAccountData(a.id);
    a.usId = data.userSettingsId || '';
    a.prechecked = true;
    if (job.skipIfExists !== false) {
      const same = pickSameName(data.presets, job.template && job.template.preset && job.template.preset.name);
      if (same) {
        a.state = 'skipped';
        a.skipKind = 'dup';
        a.presetId = same.preset.id;
        a.reason = '已有同名预设「' + same.preset.name + '」' + (same.count > 1 ? '（共 ' + same.count + ' 个）' : '');
        return true;
      }
    }
    return false;
  }

  function isRateLimited(e) {
    const d = (e && e.detail) || {};
    if (d.code === 4 || d.code === 17 || d.code === 32 || d.code === 613) return true;
    return /rate limit|too many|限流|请求过于频繁/i.test(String((e && e.message) || ''));
  }

  // 并发下每户都写盘会把 storage 打爆，节流成最多每 400ms 一次；终态强制写。
  // 存档只是给 popup 看进度用的，丢一两帧不影响任务本身。
  let lastPersistAt = 0;
  let persistTimer = null;
  function persistThrottled(job) {
    const now = Date.now();
    if (now - lastPersistAt >= 400) {
      lastPersistAt = now;
      return persistJob(job);
    }
    if (!persistTimer) {
      persistTimer = setTimeout(() => {
        persistTimer = null;
        lastPersistAt = Date.now();
        persistJob(job);
      }, 400 - (now - lastPersistAt));
    }
    return Promise.resolve();
  }

  async function runBatch(job) {
    activeBatchJob = job;
    batchRunning = true;
    batchCancel = false;
    job.state = 'running';
    job.phase = 'preflight';
    job.startedAt = Date.now();
    (job.accounts || []).forEach((a) => { a.state = 'pending'; a.error = ''; a.reason = ''; });
    job.doneCount = 0;
    await persistJob(job);

    // 阶段一：并发预检。只读接口，先把「已有同名预设」这一批摘出去，
    // 不再像以前那样一户户跑完全流程到最后一步才发现该跳过。
    await pool(job.accounts, PREFLIGHT_CONCURRENCY, async (a) => {
      if (batchCancel) return;
      a.state = 'checking';
      try {
        await preflightAccount(a, job);
        if (a.state !== 'skipped') a.state = 'queued';
      } catch (e) {
        // 预检失败不判死：交给写入阶段复跑一遍，那里读不到也会降级成「当没有」
        a.state = 'queued';
        a.error = '';
      }
      await persistThrottled(job);
    });

    if (batchCancel) {
      job.accounts.forEach((a) => {
        if (a.state === 'pending' || a.state === 'queued' || a.state === 'checking') { a.state = 'skipped'; a.skipKind = 'cancelled'; }
      });
    }

    // 阶段二：只给真正要写的户排队，并发写入
    job.phase = 'apply';
    const todo = job.accounts.filter((a) => a.state === 'queued');
    await persistJob(job);

    if (batchCancel) {
      todo.forEach((a) => { a.state = 'skipped'; a.skipKind = 'cancelled'; });
      job.state = job.state === 'interrupted' ? 'interrupted' : 'cancelled';
      job.current = -1;
      job.phase = 'done';
      job.finishedAt = Date.now();
      await persistJob(job);
      batchRunning = false;
      return;
    }

    await pool(todo, APPLY_CONCURRENCY, async (a) => {
      if (batchCancel) { a.state = 'skipped'; a.skipKind = 'cancelled'; await persistThrottled(job); return; }
      a.state = 'running';
      a.startedAt = Date.now();
      await persistThrottled(job);
      try {
        const r = await applyToAccount(a.id, job.template, {
          skipIfExists: job.skipIfExists !== false,
          // 预检已经查过这个户（a.prechecked）就不用再查一遍同名
          skipCheck: !!a.prechecked,
          usId: a.usId
        });
        if (r.skipped) {
          a.state = 'skipped';
          a.skipKind = 'dup';
          a.reason = r.reason;
          a.presetId = r.presetId;
        } else {
          a.state = 'ok';
          a.presetId = r.presetId;
          a.metricsCreated = r.metricsCreated;
          a.metricsReused = r.metricsReused;
        }
      } catch (e) {
        // 请求已经发出去了，就不再谎称「跳过」——那会把实际改动藏起来。
        // 只有还没开始（上面的 batchCancel 分支）才是真没碰。
        a.state = 'fail';
        a.error = batchCancel
          ? '已停止，这一户的请求已发出但没等到结果'
          : String((e && e.message) || e);
        if (!batchCancel && isRateLimited(e)) job.rateLimited = true;
      }
      await persistThrottled(job);
      if (!batchCancel && todo.indexOf(a) < todo.length - 1) await sleep(BATCH_GAP_MS);
    });

    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    job.state = job.state === 'interrupted' ? 'interrupted' : (batchCancel ? 'cancelled' : 'done');
    job.current = -1;
    job.phase = 'done';
    job.finishedAt = Date.now();
    await persistJob(job);
    batchRunning = false;

    if (job.reloadCurrent) {
      const cur = getAccountId();
      const hit = job.accounts.find((x) => x.id === cur && x.state === 'ok');
      if (hit) setTimeout(() => reloadWithPreset(hit.presetId), 900);
    }
  }

  function startBatch(msg) {
    if (batchRunning) {
      const err = new Error('已有批量任务在进行中，请等它跑完或先停止');
      err.code = 'BUSY';
      throw err;
    }
    const accounts = (msg.accounts || []).map((a) => ({
      id: String(a.id).replace(/^act_/, ''),
      name: a.name || ('act_' + a.id),
      state: 'pending',
      error: '',
      reason: '',
      usId: '',
      prechecked: false
    }));
    if (!accounts.length) {
      const err = new Error('没有选择任何账户');
      err.code = 'EMPTY';
      throw err;
    }
    const job = {
      owner: BATCH_OWNER,
      id: 'job_' + Date.now(),
      template: msg.template,
      accounts: accounts,
      total: accounts.length,
      doneCount: 0,
      current: -1,
      state: 'running',
      phase: 'preflight',
      reloadCurrent: !!msg.reloadCurrent,
      skipIfExists: msg.skipIfExists !== false,
      createdAt: Date.now()
    };
    runBatch(job).catch(() => { /* runBatch 内部已逐户兜错 */ });
    return { ok: true, jobId: job.id, total: accounts.length };
  }

  /* ---------------- 残留任务清理 ---------------- */
  // 当前文档离开时只清理自己的存档，不读写其他页面的任务。
  window.addEventListener('pagehide', () => {
      const job = activeBatchJob;
      if (job && job.state === 'running') {
        batchCancel = true;
        job.state = 'interrupted';
        (job.accounts || []).forEach((a) => {
          if (a.state === 'running' || a.state === 'pending' || a.state === 'queued' || a.state === 'checking') {
            a.state = 'skipped';
            a.skipKind = 'closed';
            a.reason = a.reason || '页面已关闭';
          }
        });
        persistJob(job);
      }
  });

  /* ---------------- 消息 ---------------- */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    /* 合并后同一个页面可能还有别的模块在收发消息：带 __m 的不是给本脚本的 */
    if (msg && msg.__m) return false;
    (async () => {
      if (!msg || !msg.type) return { ok: false, error: '空消息' };
      if (msg.type === 'ping') {
        const token = await getToken();
        return {
          ok: true,
          accountId: getAccountId(),
          hasToken: !!token,
          version: apiVersion,
          onAdsManager: /adsmanager/i.test(location.pathname),
          batchOwner: BATCH_OWNER, batchKey: BATCH_KEY
        };
      }
      if (msg.type === 'capture') return await capture();
      if (msg.type === 'probe') return await probe();
      if (msg.type === 'apply') return await apply(msg.template, msg.force);
      if (msg.type === 'checkPreset') {
        const same = await findSameNamePreset(getAccountId(), msg.name);
        return { ok: true, exists: !!same, name: same ? same.preset.name : '', count: same ? same.count : 0 };
      }
      if (msg.type === 'listAccounts') return await listAccounts();
      if (msg.type === 'applyAll') return startBatch(msg);
      if (msg.type === 'batchStatus') {
        const got = await new Promise((resolve) => {
          try { chrome.storage.local.get(BATCH_KEY, (r) => resolve(r || {})); }
          catch (e) { resolve({}); }
        });
        return { ok: true, job: got[BATCH_KEY] || null, running: batchRunning, batchOwner: BATCH_OWNER, batchKey: BATCH_KEY };
      }
      if (msg.type === 'batchCancel') {
        if (msg.owner && msg.owner !== BATCH_OWNER) return { ok: false, error: '任务所属页面已改变，请重新读取任务状态' };
        batchCancel = true;
        return { ok: true, running: batchRunning };
      }
      return { ok: false, error: '未知消息类型：' + msg.type };
    })()
      .then((r) => sendResponse(r))
      .catch((err) => sendResponse({
        ok: false,
        error: String((err && err.message) || err),
        code: (err && err.code) || 'ERROR',
        version: apiVersion
      }));
    return true;
  });
})();
