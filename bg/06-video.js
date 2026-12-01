/* 同一视频的网页会话恢复：原号读回 → 原视频字节摘要 → 目标户上传。
   网页令牌只在网页内使用；签名下载地址只在本次请求内存中存活。 */
(function () {
  'use strict';
  const KEY = 'm06.videoRecovery';
  const pending = new Map();
  let writes = Promise.resolve();
  function failure(code, error, detail) { return { ok: false, code, error, ...(detail ? { detail } : {}) }; }
  function safe(s) { return String(s || '').replace(/EAA[\w-]{20,}/g, '[REDACTED]').replace(/https?:\/\/\S+/g, '[URL]'); }
  async function save(key, value) {
    const p = writes.then(async () => {
      const all = (await chrome.storage.local.get(KEY))[KEY] || {};
      all[key] = value;
      await chrome.storage.local.set({ [KEY]: all });
    });
    writes = p.catch(function () {}); return p;
  }
  async function running(msg) {
    const s = (await chrome.storage.local.get('m06.rebuild'))['m06.rebuild'];
    return !!(msg.runId && s && s.runId === msg.runId && !s.stop
      && String(s.actId || '').replace(/^act_/, '') === msg.act);
  }
  /* 在 MAIN world 内执行；返回素材声明，不返回会话令牌。 */
  async function readOriginal(videoId, account) {
    try {
      if (location.origin !== 'https://adsmanager.facebook.com') return { ok: false, error: '不是广告管理页' };
      const urls = performance.getEntriesByType('resource').map(function (x) { return x.name; }).reverse();
      let token = '';
      for (const raw of urls) {
        try {
          const u = new URL(raw);
          if (u.hostname === 'adsmanager-graph.facebook.com' && u.searchParams.get('access_token')) {
            token = u.searchParams.get('access_token'); break;
          }
        } catch (e) {}
      }
      if (!token) {
        for (const s of document.scripts) {
          const m = String(s.textContent || '').match(/EAA[A-Za-z0-9_-]{60,}/);
          if (m) { token = m[0]; break; }
        }
      }
      if (!token) return { ok: false, error: '网页会话尚未就绪，请刷新广告管理页' };
      const u = new URL('https://adsmanager-graph.facebook.com/v22.0/' + videoId);
      u.searchParams.set('access_token', token); u.searchParams.set('__aaid', account);
      u.searchParams.set('fields', 'id,title,length,video_asset_id,download_hd_url,download_sd_url');
      const response = await fetch(u, { credentials: 'include', signal: AbortSignal.timeout(20000) });
      const data = await response.json();
      if (data.error) return { ok: false, error: '网页会话读取原视频失败', detail: {
        code: data.error.code, error_subcode: data.error.error_subcode, fbtrace_id: data.error.fbtrace_id } };
      if (String(data.id) !== videoId) return { ok: false, error: '网页返回的视频号与原号不一致' };
      const source = data.download_hd_url || data.download_sd_url || '';
      return { ok: true, sourceVideoId: String(data.id), title: String(data.title || ''),
        assetId: String(data.video_asset_id || ''), length: Number(data.length) || 0, source };
    } catch (e) { return { ok: false, error: '网页读取原视频失败：' + String(e && e.name || 'NETWORK') }; }
  }
  function mediaUrl(raw) {
    try { const u = new URL(raw); return u.protocol === 'https:' && (u.hostname === 'fbcdn.net'
      || u.hostname.endsWith('.fbcdn.net') || u.hostname.endsWith('.facebook.com')); } catch (e) { return false; }
  }
  async function original(msg) {
    const tabs = await chrome.tabs.query({ url: 'https://adsmanager.facebook.com/*' });
    const chosen = tabs.slice().sort(function (a, b) {
      function rank(t) { try { return new URL(t.url).searchParams.get('act') === msg.act ? 2 : t.active ? 1 : 0; } catch (e) { return 0; } }
      return rank(b) - rank(a);
    }).slice(0, 3);
    let last = null;
    for (const t of chosen) {
      try {
        const r = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: 'MAIN',
          func: readOriginal, args: [msg.videoId, msg.act] });
        const v = r && r[0] && r[0].result;
        if (v && v.ok && v.sourceVideoId === msg.videoId && mediaUrl(v.source)) return v;
        last = v;
      } catch (e) { last = { error: '广告管理页会话暂不可用' }; }
    }
    return failure('VIDEO_RECOVERY_UNAVAILABLE', last && last.error || '请保留一个已登录的 Ads Manager 页面，用它读取原视频', last && last.detail);
  }
  async function recover(input, writeGuard) {
    const msg = Object.assign({}, input, { act: String(input.act || '').replace(/^act_/, ''), videoId: String(input.videoId || ''), writeGuard });
    if (!/^\d{6,20}$/.test(msg.act) || !/^\d{6,20}$/.test(msg.videoId)) return failure('BAD_INPUT', '恢复视频需要目标户和原视频号');
    if (!await running(msg)) return failure('STOPPED', '任务已停止或归属已变化，未恢复视频');
    const key = msg.act + '|' + msg.videoId;
    if (pending.has(key)) return pending.get(key);
    const task = run(msg, key); pending.set(key, task);
    try { return await task; } finally { if (pending.get(key) === task) pending.delete(key); }
  }
  /* 一次 advideos POST。fileUrl=true 时把签名直链交给 Meta 自己来拉；否则上传字节。
     三种结果：ok / definite（Meta 明确回了错，可以换条路）/ 其余（提交了但没拿到确定答复，不许重传）。 */
  async function postVideo(msg, oauth, rec, opt, timeoutMs) {
    const body = new FormData();
    body.set('access_token', oauth.token);
    body.set('title', rec.title || 'recovered-' + msg.videoId);
    if (opt.fileUrl) body.set('file_url', rec.source);
    else body.set('source', new Blob([opt.bytes], { type: 'video/mp4' }), rec.title || 'original-' + msg.videoId + '.mp4');
    const up = new AbortController(), limit = setTimeout(function () { up.abort(); }, timeoutMs);
    let res, data;
    try {
      res = await fetch('https://graph.facebook.com/v21.0/act_' + msg.act + '/advideos', { method: 'POST', body, signal: up.signal });
      data = await res.json();
    } catch (e) { clearTimeout(limit); return { ok: false, definite: false }; }
    clearTimeout(limit);
    if (data && data.error) {
      return { ok: false, definite: true, detail: { code: data.error.code, error_subcode: data.error.error_subcode,
        message: safe(data.error.message), fbtrace_id: data.error.fbtrace_id } };
    }
    if (!res.ok || !/^\d{6,20}$/.test(String((data && data.id) || ''))) return { ok: false, definite: false };
    return { ok: true, videoId: String(data.id) };
  }
  /* 视频号已拿到后的收尾：看一眼处理状态就走，轮不到 ready 也放行（见下面注释）。 */
  async function settle(msg, oauth, ready) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!await running(msg)) return failure('STOPPED', '任务已停止，原视频上传号已保留');
      const url = new URL('https://graph.facebook.com/v21.0/' + ready.videoId);
      url.searchParams.set('access_token', oauth.token); url.searchParams.set('fields', 'id,status');
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
        const status = await response.json();
        if (status.status && status.status.video_status === 'ready') return Object.assign({ ok: true, reused: false }, ready);
        if (status.status && status.status.video_status === 'error') return failure('VIDEO_PROCESSING_FAILED', '同一原视频已上传，但 Meta 处理失败，视频号已保留');
      } catch (e) { /* 上传号已知，读取抖动不重复上传。 */ }
      await new Promise(function (resolve) { setTimeout(resolve, 800); });
    }
    return Object.assign({ ok: true, reused: false, processingPending: true }, ready);
  }
  async function run(msg, key) {
    let timer, submitted = false;
    try {
      const all = (await chrome.storage.local.get(KEY))[KEY] || {}, cached = all[key];
      if (cached && cached.state === 'ready' && /^\d{6,20}$/.test(cached.videoId) && cached.sourceVideoId === msg.videoId) {
        return Object.assign({ ok: true, reused: true }, cached);
      }
      if (cached && (cached.state === 'uploading' || cached.state === 'unknown')) {
        return failure('RESULT_UNKNOWN', '原视频上传结果待核对，已保留检查点，未重复上传');
      }
      const rec = await original(msg); if (!rec.ok) return rec;
      if (msg.filename && rec.title && String(msg.filename).trim().normalize('NFC') !== rec.title.trim().normalize('NFC')) {
        return failure('VIDEO_IDENTITY_MISMATCH', '原视频名称与表内文件名不一致，未替换素材');
      }
      timer = setInterval(function () { try { chrome.runtime.getPlatformInfo(function () {}); } catch (e) {} }, 20000);
      const oauth = (await chrome.storage.local.get('m06.oauth'))['m06.oauth'];
      if (!oauth || !oauth.token || Number(oauth.expiresAt || 0) < Date.now() + 180000) return failure('NO_TOKEN', '上传原视频需要有效的上户授权');
      if (!await running(msg)) return failure('STOPPED', '任务已停止，未上传原视频');
      const base = { sourceVideoId: msg.videoId, act: msg.act, assetId: rec.assetId, title: rec.title,
        length: rec.length, runId: msg.runId, at: Date.now() };
      /* 2026-11-29：快路 —— 把原视频的签名直链交给 Meta，让它自己来拉（file_url），
         我们既不下载也不上传字节。
         为什么必须这么改：真机量到冷启动 113 秒里 probe 占 96 秒，而这 96 秒是
         96.5MB 视频「下载 3MB/s + 上传 1.3MB/s」的纯带宽下限（20 个视频分 4 波，
         并发从 12 提到 24 反而更慢）。带宽是硬上限，加并发省不掉。
         file_url 走 Meta 自己的机房：20 个视频并发实测墙钟 6.6 秒，20/20 成功。
         代价：字节不经我们手，算不出 sha256，所以这条路的证据改成
         「源视频号 + 标题 + 时长 + assetId + via:'file_url'」，比本地摘要更直接
         （拿的本来就是源视频自己的 download_hd_url）。
         file_url 被 Meta 明确拒绝（definite 错误、且未创建任何视频）时才退回
         下载+摘要+上传字节那条老路，那条路的证据照旧是 sha256。 */
      const quickProof = Object.assign({}, base, { via: 'file_url', sha256: '', bytes: 0 });
      if (msg.writeGuard) { const denied = await msg.writeGuard(msg.act); if (denied) return denied; }
      await save(key, Object.assign({}, quickProof, { state: 'uploading' }));
      if (msg.writeGuard) { const denied = await msg.writeGuard(msg.act); if (denied) { await save(key, Object.assign({}, quickProof, { state: 'not_sent' })); return denied; } }
      if (!await running(msg)) { await save(key, Object.assign({}, quickProof, { state: 'not_sent' })); return failure('STOPPED', '任务已停止，未提交原视频上传'); }
      submitted = true;
      const quick = await postVideo(msg, oauth, rec, { fileUrl: true }, 120000);
      if (quick.ok) {
        const ready = Object.assign({}, quickProof, { state: 'ready', videoId: quick.videoId });
        await save(key, ready);
        return await settle(msg, oauth, ready);
      }
      if (!quick.definite) {
        await save(key, Object.assign({}, quickProof, { state: 'unknown' }));
        return failure('RESULT_UNKNOWN', '原视频直链上传已提交但未取得确定响应，未自动重传');
      }
      await save(key, Object.assign({}, quickProof, { state: 'failed', detail: quick.detail }));
      if (msg.writeGuard) { const denied = await msg.writeGuard(msg.act, quick.detail); if (denied) return denied; }
      /* 走到这里说明 Meta 明确拒了直链（没创建任何视频），退回字节上传。 */
      const ctrl = new AbortController(), deadline = setTimeout(function () { ctrl.abort(); }, 60000);
      let bytes;
      try {
        const response = await fetch(rec.source, { credentials: 'omit', signal: ctrl.signal, redirect: 'error' });
        if (!response.ok) return failure('VIDEO_DOWNLOAD_FAILED', '原视频下载失败（HTTP ' + response.status + '）');
        const size = Number(response.headers.get('content-length') || 0), max = 100 * 1024 * 1024;
        if (size > max) return failure('VIDEO_TOO_LARGE', '原视频超过本通路 100 MiB 上限');
        const parts = [], reader = response.body.getReader(); let total = 0;
        for (;;) { const r = await reader.read(); if (r.done) break; total += r.value.byteLength;
          if (total > max) { await reader.cancel(); return failure('VIDEO_TOO_LARGE', '原视频超过本通路 100 MiB 上限'); } parts.push(r.value); }
        bytes = new Uint8Array(total); let off = 0; for (const p of parts) { bytes.set(p, off); off += p.byteLength; }
        if (!bytes.length) return failure('VIDEO_DOWNLOAD_FAILED', '原视频下载为空');
      } finally { clearTimeout(deadline); }
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map(function (n) { return n.toString(16).padStart(2, '0'); }).join('');
      const proof = Object.assign({}, base, { sha256: hash, bytes: bytes.length, via: 'bytes', at: Date.now() });
      if (msg.writeGuard) { const denied = await msg.writeGuard(msg.act); if (denied) return denied; }
      await save(key, Object.assign({}, proof, { state: 'uploading' }));
      if (msg.writeGuard) { const denied = await msg.writeGuard(msg.act); if (denied) { await save(key, Object.assign({}, proof, { state: 'not_sent' })); return denied; } }
      if (!await running(msg)) { await save(key, Object.assign({}, proof, { state: 'not_sent' })); return failure('STOPPED', '任务已停止，未提交原视频上传'); }
      submitted = true;
      const slow = await postVideo(msg, oauth, rec, { bytes: bytes }, 120000);
      if (!slow.ok) {
        if (!slow.definite) {
          await save(key, Object.assign({}, proof, { state: 'unknown' }));
          return failure('RESULT_UNKNOWN', '原视频上传已提交但未取得确定响应，未自动重传');
        }
        await save(key, Object.assign({}, proof, { state: 'failed', detail: slow.detail }));
        if (msg.writeGuard) { const denied = await msg.writeGuard(msg.act, slow.detail); if (denied) return denied; }
        return failure('VIDEO_UPLOAD_FAILED', '同一原视频上传失败：' + slow.detail.message, slow.detail);
      }
      const ready = Object.assign({}, proof, { state: 'ready', videoId: slow.videoId });
      await save(key, ready);
      return await settle(msg, oauth, ready);
    } catch (e) {
      return submitted ? failure('RESULT_UNKNOWN', '原视频上传后检查点未确认，已停止后续创建，请先核对恢复存档')
        : failure('VIDEO_RECOVERY_UNAVAILABLE', '同素材恢复暂未完成：' + safe(e && e.message));
    }
    finally { if (timer) clearInterval(timer); }
  }
  FB.m06RecoverVideo = recover;
})();
