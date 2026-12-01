/* ==========================================================================
   m04 · 离屏下载执行体
   --------------------------------------------------------------------------
   为什么需要它：service worker 里 typeof URL.createObjectURL === 'undefined'，
   原来在 bg/04.js 里直接 createObjectURL(blob) 会抛 TypeError，
   HLS / DASH 这类需要合并分段的下载 100% 失败。

   为什么不在离屏文档里直接下载：离屏文档只暴露 chrome.runtime，
   没有 chrome.downloads（实测 Object.keys(chrome) = [csi, loadTimes, runtime]）。
   所以分工是：
     离屏文档  → 拉分段、解密、合并成 Blob、createObjectURL（有 DOM 才有的能力）
     后台 SW   → chrome.downloads.download(blobUrl)（有 downloads 权限）
     下载真正结束后，SW 发 release，这里 revokeObjectURL 释放内存。

   消息协议（都带 __t:'fb-offscreen'，与业务消息的 __m 分开）：
     后台 → 这里： {type:'save', jobId, kind, url, baseName}
                   {type:'cancel', jobId}
                   {type:'release', jobId}
     这里 → 后台： {type:'progress', jobId, done, total, bytes}
                   {type:'ready', jobId, blobUrl, name, bytes}
                   {type:'error', jobId, error}
   ========================================================================== */
'use strict';

(function () {
  var jobs = new Map();   // jobId -> { ac, blobUrl }
  /* 已经发过终态（ready / error）的 job：cancel 与 save 的 catch 会同时想发 error，
     两条都发出去会让后台把同一个 job 处理两遍。这里只认第一条。 */
  var settled = new Set();

  function post(type, payload) {
    try {
      chrome.runtime.sendMessage(Object.assign({ __t: 'fb-offscreen', type: type }, payload)).catch(function () {});
    } catch (e) { /* 后台已回收，忽略 */ }
  }

  function settle(jobId, type, payload) {
    if (settled.has(jobId)) return false;
    settled.add(jobId);
    post(type, payload);
    return true;
  }

  function release(jobId) {
    var it = jobs.get(jobId);
    settled.delete(jobId);
    if (!it || !it.blobUrl) return;
    try { URL.revokeObjectURL(it.blobUrl); } catch (e) { /* ignore */ }
    it.blobUrl = '';
    jobs.delete(jobId);
  }

  async function save(msg) {
    var jobId = msg.jobId;
    var entry = { ac: new AbortController(), blobUrl: '' };
    jobs.set(jobId, entry);
    /* 同一个 jobId 重新开始时，允许再发一次终态 */
    settled.delete(jobId);

    try {
      var res = await self.FBStream.downloadStream(msg.kind || 'hls', msg.url, {
        signal: entry.ac.signal,
        onProgress: function (p) {
          if (entry.ac.signal.aborted) return;
          post('progress', { jobId: jobId, done: p.done, total: p.total, bytes: p.bytes });
        }
      });

      if (entry.ac.signal.aborted) throw new Error('已取消');

      var name = String(msg.baseName || 'video').replace(/\.(mp4|m4a|ts)$/i, '') + (res.ext || '.mp4');
      entry.blobUrl = URL.createObjectURL(res.blob);

      settle(jobId, 'ready', { jobId: jobId, blobUrl: entry.blobUrl, name: name, bytes: res.bytes || 0 });

      /* 兜底：万一后台没回 release（比如 SW 被回收），1 小时后也释放，避免内存泄漏 */
      setTimeout(function () { release(jobId); }, 60 * 60 * 1000);
    } catch (e) {
      jobs.delete(jobId);
      settle(jobId, 'error', { jobId: jobId, error: String((e && e.message) || e) });
    }
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.__t !== 'fb-offscreen') return false;

    if (msg.type === 'save') {
      save(msg);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'cancel') {
      var it = jobs.get(msg.jobId);
      if (it) { try { it.ac.abort(); } catch (e) { /* ignore */ } }
      settle(msg.jobId, 'error', { jobId: msg.jobId, error: '已取消' });
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'release') {
      release(msg.jobId);
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
