/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 1/7：编码识别与 CSV/TSV 解析
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  // ============ 1. 编码识别与解码 ============
  /**
   * 将字节数组解码为文本，自动识别：
   *   UTF-8（带/不带 BOM）、UTF-16 LE/BE（带 BOM）、GBK/GB18030
   * @param {Uint8Array} u8
   * @returns {{text: string, encoding: string}}
   */
  function decodeText(u8) {
    if (!(u8 instanceof Uint8Array)) u8 = new Uint8Array(u8);
    if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) {
      return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'utf-8' };
    }
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) {
      return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'utf-16le' };
    }
    if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) {
      return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'utf-16be' };
    }
    // 无 BOM：先尝试严格 UTF-8
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' };
    } catch (e) { /* 不是合法 UTF-8，继续 */ }
    // 大量 0x00 字节 → UTF-16LE
    let zero = 0;
    for (let i = 0; i < u8.length; i++) if (u8[i] === 0) zero++;
    if (zero > 2 && zero > u8.length * 0.02) {
      try {
        const t = new TextDecoder('utf-16le').decode(u8);
        if (t.indexOf('\uFFFD') < 0) return { text: t, encoding: 'utf-16le' };
      } catch (e) { /* ignore */ }
    }
    // 尝试严格 GBK/GB18030（Windows/Excel 中文另存场景）
    try {
      return { text: new TextDecoder('gbk', { fatal: true }).decode(u8), encoding: 'gbk' };
    } catch (e) { /* ignore */ }
    // 兜底：宽松 UTF-8
    return { text: new TextDecoder('utf-8').decode(u8), encoding: 'utf-8-lenient' };
  }

  // ============ 2. 分隔符识别 ============
  function detectDelimiter(firstLine) {
    const tabs = (firstLine.match(/\t/g) || []).length;
    return tabs > 0 ? '\t' : ',';
  }

  // ============ 3. CSV/TSV 解析（RFC4180 风格） ============
  /**
   * @param {string} text 已解码文本
   * @param {string} delim '\t' 或 ','
   * @returns {{headers: string[], rows: string[][]}}
   */
  function parseCSV(text, delim) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const n = text.length;
    for (let i = 0; i < n; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += c;
        }
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === delim) {
        row.push(field); field = '';
      } else if (c === '\n') {
        row.push(field); field = ''; rows.push(row); row = [];
      } else if (c === '\r') {
        // 忽略 \r，统一按 \n 换行
      } else {
        field += c;
      }
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    // 去掉尾部全空行
    while (rows.length && rows[rows.length - 1].every(function (f) { return f.trim() === ''; })) rows.pop();
    const headers = rows.length ? rows[0] : [];
    // 剥离 BOM（输出文件回读时会带 BOM 的头字段）
    if (headers.length && headers[0].charCodeAt(0) === 0xFEFF) headers[0] = headers[0].slice(1);
    return { headers: headers, rows: rows.slice(1), unclosedQuote: inQuotes };
  }

  /**
   * 容错解析：逐行切分，忽略引号状态，仅剥离成对包裹的引号。
   * 用于官方导出文件出现"未闭合引号 / 混入其他内容"等损坏场景。
   * @param {boolean} keepEmpty 为 true 时保留空行（作为段落边界标记，修复多语言文案时使用）
   */
  function parseLenient(text, delim, keepEmpty) {
    const rows = [];
    const lines = text.split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!keepEmpty && !line.trim()) continue;
      const fields = line.split(delim);
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        if (f.length >= 2 && f.charAt(0) === '"' && f.charAt(f.length - 1) === '"') {
          fields[i] = f.slice(1, -1).replace(/""/g, '"');
        }
      }
      rows.push(fields);
    }
    while (rows.length && rows[rows.length - 1].every(function (f) { return f.trim() === ''; })) rows.pop();
    const headers = rows.length ? rows[0] : [];
    // 剥离 BOM（输出文件回读时会带 BOM 的头字段）
    if (headers.length && headers[0].charCodeAt(0) === 0xFEFF) headers[0] = headers[0].slice(1);
    return { headers: headers, rows: rows.slice(1), unclosedQuote: false };
  }


  // —— 本分片对外暴露 ——
  E.decodeText = decodeText;
  E.detectDelimiter = detectDelimiter;
  E.parseCSV = parseCSV;
  E.parseLenient = parseLenient;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
