/* ==========================================================================
   流媒体解析与合并引擎（HLS / DASH）
   算法沿用 v1.3.0 实测实现：AES-128 解密、EXT-X-BYTERANGE、DASH
   SegmentTemplate（$Number$ / $Time$ / SegmentTimeline）、SegmentList。
   与 v1 的区别：不直接触发下载，只返回 Blob，由后台决定落盘方式。
   ========================================================================== */
(function (root) {
  'use strict';

  const MAX_SEGMENTS = 6000;
  const MAX_BYTES = 2 * 1024 * 1024 * 1024;

  function resolveUrl(base, rel) {
    try { return new URL(rel, base).href; } catch (e) { return rel; }
  }

  function deriveBase(url) {
    try {
      const u = new URL(url);
      const last = u.pathname.split('/').pop() || '';
      if (/\.(m3u8|mpd)$/i.test(last)) {
        u.pathname = u.pathname.replace(/[^/]*$/, '');
      }
      return u.href;
    } catch (e) { return url; }
  }

  function sanitizeName(s) {
    return String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'video';
  }

  function deriveFilename(url, kind) {
    let name = 'video';
    try {
      const u = new URL(url);
      const last = decodeURIComponent((u.pathname.split('/').pop() || '').trim());
      if (last && last.length <= 80) name = last.replace(/\.(m3u8|mpd|ts|m4s)$/i, '');
    } catch (e) { /* ignore */ }
    name = sanitizeName(name);
    return name + (kind === 'audio' ? '.m4a' : '.mp4');
  }

  /* ---------------- HLS ---------------- */
  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function seqIv(seq) {
    const b = new ArrayBuffer(16);
    const dv = new DataView(b);
    dv.setUint32(8, Math.floor(seq / 0x100000000) >>> 0);
    dv.setUint32(12, seq >>> 0);
    return b;
  }

  function resolvePlaylist(url, text) {
    if (!/^#EXT-X-STREAM-INF:/m.test(text)) return url;
    const lines = text.split(/\r?\n/);
    let best = null, bestBw = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim().indexOf('#EXT-X-STREAM-INF:') === 0) {
        const m = /BANDWIDTH=(\d+)/.exec(lines[i]);
        const bw = m ? parseInt(m[1], 10) : 0;
        const next = (lines[i + 1] || '').trim();
        if (next && next.charAt(0) !== '#' && bw > bestBw) { bestBw = bw; best = resolveUrl(url, next); }
      }
    }
    return best || url;
  }

  function parseHls(playlistUrl, text) {
    if (!/#EXT-X-ENDLIST/.test(text)) throw new Error('这是直播流（无结束标记），无法下载完整文件');
    const lines = text.split(/\r?\n/);
    const segs = [];
    let map = null, key = null, mediaSequence = 0, lastRangeOffset = 0;

    const parseRangeLine = (l) => {
      const m = /^#EXT-X-BYTERANGE:\s*(\d+)(?:@(\d+))?/.exec(l);
      if (!m) return null;
      const len = parseInt(m[1], 10);
      const off = m[2] ? parseInt(m[2], 10) : lastRangeOffset;
      lastRangeOffset = off + len;
      let uri = null;
      const after = l.slice(m[0].length);
      if (/^,\s*\S+/.test(after)) uri = after.replace(/^,\s*/, '');
      return { range: [off, len], uri: uri };
    };

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (l.indexOf('#EXT-X-MEDIA-SEQUENCE:') === 0) {
        const m = /^#EXT-X-MEDIA-SEQUENCE:\s*(\d+)/.exec(l);
        mediaSequence = m ? parseInt(m[1], 10) : 0;
      } else if (l.indexOf('#EXT-X-MAP:') === 0) {
        const m = /URI="([^"]+)"/.exec(l);
        if (m) map = resolveUrl(playlistUrl, m[1]);
      } else if (l.indexOf('#EXT-X-KEY:') === 0) {
        if (/^#EXT-X-KEY:\s*NONE/.test(l)) { key = null; continue; }
        const methodM = /METHOD=([^,]+)/.exec(l);
        const uriM = /URI="([^"]+)"/.exec(l);
        const method = methodM ? methodM[1] : '';
        if (method && method !== 'AES-128') throw new Error('HLS 使用 ' + method + ' 加密，暂不支持解密下载');
        if (method === 'AES-128' && uriM) {
          const ivM = /IV=0x([0-9a-fA-F]+)/.exec(l);
          const ivBytes = ivM ? hexToBytes(ivM[1].padStart(32, '0').slice(-32)) : null;
          const abs = resolveUrl(playlistUrl, uriM[1]);
          if (!key) key = { uri: abs, iv: ivBytes };
          else if (key.uri !== abs || (ivBytes && key.iv && !bytesEqual(ivBytes, key.iv))) {
            throw new Error('HLS 使用了多个不同密钥，暂不支持');
          }
        }
      } else if (l.indexOf('#EXTINF:') === 0) {
        let j = i + 1, range = null, segUri = null;
        const maybeBr = (lines[j] || '').trim();
        if (maybeBr.indexOf('#EXT-X-BYTERANGE:') === 0) {
          const br = parseRangeLine(maybeBr);
          if (br) { range = br.range; segUri = br.uri; }
          j++;
        }
        if (!segUri) {
          const next = (lines[j] || '').trim();
          if (next && next.charAt(0) !== '#') segUri = next;
        }
        if (segUri) { segs.push({ url: resolveUrl(playlistUrl, segUri), range: range }); i = j; }
      } else if (l.indexOf('#EXT-X-BYTERANGE:') === 0) {
        const br = parseRangeLine(l);
        if (!br) continue;
        let segUri = br.uri;
        if (!segUri) {
          const next = (lines[i + 1] || '').trim();
          if (next && next.charAt(0) !== '#') { segUri = next; i++; }
        }
        if (segUri) segs.push({ url: resolveUrl(playlistUrl, segUri), range: br.range });
      } else if (l && l.charAt(0) !== '#') {
        segs.push({ url: resolveUrl(playlistUrl, l), range: null });
      }
    }
    if (!segs.length) throw new Error('HLS 清单中没有可下载的分段');
    if (segs.length > MAX_SEGMENTS) throw new Error('分段过多（' + segs.length + '），疑似直播或超长视频');
    return { segs: segs, map: map, key: key, mediaSequence: mediaSequence };
  }

  /* ---------------- DASH ---------------- */
  function parseDash(mpdUrl, text) {
    const reps = [];
    const repOpenRe = /<Representation\b([\s\S]*?)>/gi;
    let m;
    while ((m = repOpenRe.exec(text)) !== null) {
      const attrs = m[1];
      const bwM = /bandwidth="?(\d+)"?/i.exec(attrs);
      const bw = parseInt(bwM ? bwM[1] : '0', 10);
      if (/\/\s*$/.test(attrs)) { reps.push({ attrs: attrs, body: '', bw: bw }); continue; }
      const rest = text.slice(repOpenRe.lastIndex);
      const cm = /<\/Representation\s*>/i.exec(rest);
      if (!cm) continue;
      reps.push({ attrs: attrs, body: rest.slice(0, cm.index), bw: bw });
      repOpenRe.lastIndex += cm.index + cm[0].length;
    }
    if (!reps.length) throw new Error('MPD 中未找到可用码率');
    reps.sort((a, b) => b.bw - a.bw);
    const rep = reps[0];
    const idM = /id="?([^"\s>]+)"?/i.exec(rep.attrs);
    const repId = idM ? idM[1] : '0';
    const fill = (tpl) => tpl.replace(/\$RepresentationID\$/g, repId).replace(/\$Bandwidth\$/g, String(rep.bw));
    const baseM = /<BaseURL>([^<]+)<\/BaseURL>/.exec(text);
    const base = baseM ? resolveUrl(mpdUrl, baseM[1].trim()) : mpdUrl;

    function findSegList(block) {
      const open = /<SegmentList\b([\s\S]*?)>/.exec(block);
      const inner = /<SegmentList\b[\s\S]*?>([\s\S]*?)<\/SegmentList>/.exec(block);
      if (!open || !inner) return null;
      return { attrs: open[1], body: inner[1] };
    }

    let segT = /<SegmentTemplate\b([\s\S]*?)>/.exec(rep.body);
    let segList = findSegList(rep.body);
    if (!segT && !segList) {
      const adaptRe = /<AdaptationSet\b([\s\S]*?)<\/AdaptationSet>/g;
      let m2, adaptBlock = null;
      while ((m2 = adaptRe.exec(text)) !== null) {
        if (new RegExp('bandwidth="?' + rep.bw + '"?', 'i').test(m2[0])) { adaptBlock = m2[0]; break; }
      }
      const src = adaptBlock || text;
      segT = /<SegmentTemplate\b([\s\S]*?)>/.exec(src) || null;
      if (!segT) segList = findSegList(src);
    }

    if (segList) {
      const initM = /initialization="([^"]+)"/i.exec(segList.attrs);
      const urls = [];
      const re = /<SegmentURL\b([\s\S]*?)\/>/g;
      let x;
      while ((x = re.exec(segList.body))) {
        const mm = /media="([^"]+)"/i.exec(x[1]);
        if (mm) urls.push(resolveUrl(base, fill(mm[1])));
      }
      if (!urls.length) throw new Error('DASH 分段列表为空');
      return { initUrl: initM ? resolveUrl(base, fill(initM[1])) : null, segUrls: urls };
    }

    if (!segT) throw new Error('不支持的 DASH 分段方式');
    const mediaM = /media="([^"]+)"/i.exec(segT[1]);
    if (!mediaM) throw new Error('不支持的 DASH 分段方式');
    const mediaTpl = mediaM[1];
    const initTplM = /initialization="([^"]+)"/i.exec(segT[1]);
    const startNumM = /startNumber="?(\d+)"?/i.exec(segT[1]);
    const timescaleM = /timescale="?(\d+)"?/i.exec(segT[1]);
    const segDurM = /duration="?([\d.]+)"?/i.exec(segT[1]);
    const startNum = parseInt(startNumM ? startNumM[1] : '1', 10);
    const timescale = parseInt(timescaleM ? timescaleM[1] : '1', 10);
    const segDur = parseFloat(segDurM ? segDurM[1] : '0');
    const periodM = /mediaPresentationDuration="?PT([\d.]+)S"?/i.exec(text);
    const periodDur = parseFloat(periodM ? periodM[1] : '0');
    const timeline = /<SegmentTimeline>([\s\S]*?)<\/SegmentTimeline>/.exec(rep.body) ||
      /<SegmentTimeline>([\s\S]*?)<\/SegmentTimeline>/.exec(text);

    let count = 0;
    const times = [];
    if (timeline) {
      let t = null;
      const re = /<S\b([^>]*)>/g;
      let s;
      while ((s = re.exec(timeline[1]))) {
        const dM = /d="?(\d+)"?/i.exec(s[1]);
        const rM = /r="?(\d+)"?/i.exec(s[1]);
        const tM = /t="?(\d+)"?/i.exec(s[1]);
        const d = parseFloat(dM ? dM[1] : '0');
        const r = parseInt(rM ? rM[1] : '0', 10);
        if (tM) t = parseInt(tM[1], 10);
        if (t === null || t === undefined || isNaN(t)) t = 0;
        if (d > 0) { for (let k = 0; k <= r; k++) { times.push(t); t += d; } }
      }
      count = times.length;
    } else if (segDur > 0 && timescale > 0 && periodDur > 0) {
      count = Math.ceil((periodDur * timescale) / segDur);
    }
    if (!count) throw new Error('无法确定 DASH 分段数量');
    if (count > MAX_SEGMENTS) throw new Error('分段过多（' + count + '）');

    const useTime = mediaTpl.indexOf('$Time$') !== -1;
    if (useTime && times.length < count) throw new Error('时间轴分段数量不一致，无法生成 $Time$ 地址');
    const segUrls = [];
    for (let i = 0; i < count; i++) {
      let u = fill(mediaTpl).replace(/\$Number\$/g, String(startNum + i));
      if (useTime) u = u.replace(/\$Time\$/g, String(times[i]));
      segUrls.push(resolveUrl(base, u));
    }
    return { initUrl: initTplM ? resolveUrl(base, fill(initTplM[1])) : null, segUrls: segUrls };
  }

  /* ---------------- 探测 ---------------- */
  async function looksLikeWebPage(url, referrer) {
    try {
      const r = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-2047' },
        credentials: 'include',
        referrer: referrer || ''
      });
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      if (/text\/html|text\/xml|application\/xml|application\/json/.test(ct)) return true;
      const head = new TextDecoder('utf-8').decode((await r.arrayBuffer()).slice(0, 512));
      return /^\s*(<!doctype\s+html|<html|<head)/i.test(head);
    } catch (e) { return false; }
  }

  async function probeSize(url) {
    try {
      const r = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-1023' }, credentials: 'include' });
      if (!r.ok && r.status !== 206) return { ok: false, status: r.status };
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      if (/text\/html/.test(ct)) return { ok: false, status: r.status, reason: 'html' };
      let size = 0;
      const cr = r.headers.get('content-range');
      if (cr) { const m = /\/(\d+)\s*$/.exec(cr); if (m) size = parseInt(m[1], 10); }
      return { ok: true, size: size, type: ct };
    } catch (e) { return { ok: false, error: String(e.message || e) }; }
  }

  /* ---------------- 合并 ----------------
     并发下载分片（默认 4，上限 6）。
     关键点：
       · 用定长槽位 slots[i] 按下标落位，保证合并顺序与串行版完全一致
       · AES-CBC 的 IV 必须按「分片序号」算，不能按完成顺序算 —— 并发下用
         startSeq + i，否则解密结果错乱
       · 每个 worker 循环头检查 signal，取消能在 1 个分片内生效
       · 不假装「边下边写」：MV3 SW 里没有 File System Access API，
         chrome.downloads 只能吃 URL/Blob，所以如实做「有界并发 + 槽位 + 体积熔断」
  */
  async function fetchSegmentsAndMerge(segs, initUrl, opt) {
    opt = opt || {};
    const onProgress = opt.onProgress || function () {};
    const signal = opt.signal;
    const key = opt.key || null;
    const mime = opt.mime || 'video/mp4';
    const startSeq = opt.startSeq || 0;
    const concurrency = Math.max(1, Math.min(6, opt.segmentConcurrency || 4));
    let aesKey = null;
    const htmlHead = /^\s*(<!doctype\s+html|<html)/i;

    const list = segs.map((s) => (typeof s === 'string' ? { url: s, range: null } : s));
    const n = list.length;
    const slots = new Array(n + (initUrl ? 1 : 0));
    let total = 0;
    let done = 0;

    async function ensureKey() {
      if (!key || aesKey) return;
      const kresp = await fetch(key.uri, { credentials: 'include', signal: signal });
      if (!kresp.ok) throw new Error('密钥下载失败（HTTP ' + kresp.status + '）');
      const kb = await kresp.arrayBuffer();
      if (kb.byteLength !== 16) throw new Error('密钥长度异常');
      aesKey = await crypto.subtle.importKey('raw', kb, { name: 'AES-CBC' }, false, ['decrypt']);
    }

    async function decrypt(buf, ivIndex) {
      if (!key) return buf;
      await ensureKey();
      const iv = key.iv || seqIv(startSeq + ivIndex);
      return await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv }, aesKey, buf);
    }

    async function fetchPart(s, label, isHead, ivIndex) {
      if (signal && signal.aborted) throw new Error('已取消');
      const reqOpts = { credentials: 'include', signal: signal };
      if (s.range) reqOpts.headers = { Range: 'bytes=' + s.range[0] + '-' + (s.range[0] + s.range[1] - 1) };
      const resp = await fetch(s.url, reqOpts);
      if (!resp.ok) throw new Error(label + ' 下载失败（HTTP ' + resp.status + '）');
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (/text\/html/.test(ct)) throw new Error(label + ' 返回了网页而非视频数据（可能需登录）');
      let buf = await resp.arrayBuffer();
      if (isHead && htmlHead.test(new TextDecoder('utf-8').decode(buf.slice(0, 300)))) {
        throw new Error(label + ' 返回了网页而非视频数据');
      }
      if (key) buf = await decrypt(buf, ivIndex);
      return buf;
    }

    if (initUrl) {
      const first = await fetchPart({ url: initUrl, range: null }, '初始化段', true, 0);
      slots[0] = first;
      total += first.byteLength;
    }

    if (n) {
      const offset = initUrl ? 1 : 0;
      let cursor = 0;

      async function worker() {
        for (;;) {
          if (signal && signal.aborted) throw new Error('已取消');
          const i = cursor++;
          if (i >= n) return;
          const buf = await fetchPart(list[i], '分段 ' + (i + 1) + '/' + n, i === 0 && !initUrl, i);
          slots[i + offset] = buf;
          total += buf.byteLength;
          if (total > MAX_BYTES) throw new Error('合并体积超过 2GB，已停止');
          done++;
          if (done % 5 === 0 || done === n) {
            onProgress({ phase: 'segments', done: done, total: n, bytes: total });
          }
        }
      }

      const workers = [];
      const width = Math.min(concurrency, n);
      for (let w = 0; w < width; w++) workers.push(worker());
      await Promise.all(workers);
    }

    const parts = slots.filter(Boolean);
    return { blob: new Blob(parts, { type: mime }), bytes: total, parts: parts.length };
  }

  async function downloadStream(kind, url, opt) {
    opt = opt || {};
    const onProgress = opt.onProgress || function () {};
    const init = { credentials: 'include', referrer: opt.referrer || '' };
    const htmlHead = /^\s*(<!doctype\s+html|<html)/i;

    let text = opt.manifestText || null;
    if (text == null) {
      const resp = await fetch(url, init);
      if (!resp.ok) throw new Error('清单下载失败（HTTP ' + resp.status + '）');
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (/text\/html/.test(ct)) throw new Error('服务器返回了网页而非流清单（可能需登录）');
      text = await resp.text();
      if (htmlHead.test(text.slice(0, 200))) throw new Error('服务器返回了网页而非流清单（可能需登录）');
    }
    const base = deriveBase(url);

    if (kind === 'hls') {
      const media = resolvePlaylist(url, text);
      let ptext = text;
      if (media !== url) {
        if (opt.manifestCache && opt.manifestCache[media]) ptext = opt.manifestCache[media];
        else ptext = await (await fetch(media, init)).text();
      }
      const parsed = parseHls(media, ptext);
      const isMp4 = /\.(m4s|mp4)(\?|#|$)/i.test(parsed.segs[0].url);
      const ext = isMp4 ? '.mp4' : '.ts';
      const merged = await fetchSegmentsAndMerge(parsed.segs, parsed.map, {
        onProgress: onProgress,
        signal: opt.signal,
        key: parsed.key,
        startSeq: parsed.mediaSequence,
        mime: isMp4 ? 'video/mp4' : 'video/mp2t'
      });
      return { blob: merged.blob, bytes: merged.bytes, ext: ext, segments: parsed.segs.length, name: opt.name || deriveFilename(url, kind) };
    }

    const parsed = parseDash(url, text);
    const merged = await fetchSegmentsAndMerge(parsed.segUrls, parsed.initUrl, {
      onProgress: onProgress,
      signal: opt.signal,
      mime: 'video/mp4'
    });
    return { blob: merged.blob, bytes: merged.bytes, ext: '.mp4', segments: parsed.segUrls.length, name: opt.name || deriveFilename(url, kind) };
  }

  root.FBStream = {
    resolveUrl: resolveUrl,
    deriveBase: deriveBase,
    deriveFilename: deriveFilename,
    sanitizeName: sanitizeName,
    parseHls: parseHls,
    resolvePlaylist: resolvePlaylist,
    parseDash: parseDash,
    looksLikeWebPage: looksLikeWebPage,
    probeSize: probeSize,
    fetchSegmentsAndMerge: fetchSegmentsAndMerge,
    downloadStream: downloadStream,
    MAX_BYTES: MAX_BYTES
  };
})(typeof self !== 'undefined' ? self : this);
