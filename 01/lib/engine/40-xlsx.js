/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 4/7：xlsx 读写（store-zip + 最小 XML）
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  // ============ 9. xlsx 支持（无外部依赖：store-zip + XML） ============
  // FB 官方批量导入工具对复杂 CSV 会整表读错（"Header Label Isn't Correct"），
  // 对 xlsx 模板则按列名逐列识别。用户实证：514 列导出结构 xlsx 可成功导入。
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function concatBytes(parts) {
    var len = 0, i;
    for (i = 0; i < parts.length; i++) len += parts[i].length;
    var out = new Uint8Array(len);
    var off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  function u32Bytes(n) {
    var b = new Uint8Array(4);
    b[0] = n & 0xFF; b[1] = (n >>> 8) & 0xFF; b[2] = (n >>> 16) & 0xFF; b[3] = (n >>> 24) & 0xFF;
    return b;
  }
  function u16Bytes(n) {
    var b = new Uint8Array(2);
    b[0] = n & 0xFF; b[1] = (n >>> 8) & 0xFF;
    return b;
  }

  /** 生成 ZIP（store 无压缩） */
  function zipStore(entries) {
    var enc = new TextEncoder();
    var locals = [], centrals = [];
    var offset = 0;
    for (var i = 0; i < entries.length; i++) {
      var name = entries[i].name, data = entries[i].data;
      var nameB = enc.encode(name);
      var crc = crc32(data);
      // local header（标准 30 字节：sig4+ver2+flags2+method2+time2+date2+crc4+csize4+usize4+namelen2+extralen2）
      // flags=0x0800：文件名 UTF-8（中文系列名在 Windows 资源管理器解压不乱码）
      var lh = concatBytes([
        new Uint8Array([0x50, 0x4b, 0x03, 0x04]), // PK\x03\x04
        u16Bytes(20), u16Bytes(0x0800), u16Bytes(0), u16Bytes(0),
        u16Bytes(0), u32Bytes(crc),
        u32Bytes(data.length), u32Bytes(data.length),
        u16Bytes(nameB.length), u16Bytes(0)
      ]);
      locals.push(lh, nameB, data);
      // central header
      var ch = concatBytes([
        new Uint8Array([0x50, 0x4b, 0x01, 0x02]),
        u16Bytes(20), u16Bytes(20), u16Bytes(0x0800), u16Bytes(0),
        u16Bytes(0), u16Bytes(0), u32Bytes(crc),
        u32Bytes(data.length), u32Bytes(data.length),
        u16Bytes(nameB.length), u16Bytes(0), u16Bytes(0), u16Bytes(0),
        u16Bytes(0), u32Bytes(0), u32Bytes(offset)
      ]);
      centrals.push(ch, nameB);
      offset += 30 + nameB.length + data.length;
    }
    var cd = concatBytes(centrals);
    var cdStart = offset;
    var eocd = concatBytes([
      new Uint8Array([0x50, 0x4b, 0x05, 0x06]),
      u16Bytes(0), u16Bytes(0), u16Bytes(entries.length), u16Bytes(entries.length),
      u32Bytes(cd.length), u32Bytes(cdStart),
      u16Bytes(0)
    ]);
    return concatBytes(locals.concat([cd, eocd]));
  }

  /** 读取 ZIP 条目（不解压 deflate，调用方自行 inflate） */
  function zipRead(u8) {
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var eocd = -1;
    for (var i = u8.length - 22; i >= 0 && eocd < 0; i--) {
      if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) eocd = i;
    }
    if (eocd < 0) throw new Error('不是有效的 xlsx（找不到 ZIP 结束标记）');
    var cdCount = dv.getUint16(eocd + 10, true);
    var cdOffset = dv.getUint32(eocd + 16, true);
    var entries = [];
    var p = cdOffset;
    for (var i = 0; i < cdCount; i++) {
      if (!(u8[p] === 0x50 && u8[p + 1] === 0x4b && u8[p + 2] === 0x01 && u8[p + 3] === 0x02)) break;
      var method = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var commentLen = dv.getUint16(p + 32, true);
      var localOff = dv.getUint32(p + 42, true);
      var name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
      var nameLenL = dv.getUint16(localOff + 26, true);
      var extraLenL = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + nameLenL + extraLenL;
      entries.push({ name: name, method: method, raw: u8.subarray(dataStart, dataStart + compSize) });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  /** deflate-raw 解压（浏览器 DecompressionStream / node 22+ 均可用） */
  async function inflateRaw(u8) {
    var ds = new DecompressionStream('deflate-raw');
    var w = ds.writable.getWriter();
    /* 写失败的那条 rejection 必须当场接住：不接就是 uncaught（浏览器里冒红字，Node 里直接崩进程）。
       坏数据真正的错误由下面 Response(ds.readable) 抛出来，那条才是给调用方看的。 */
    w.write(u8).then(function () { return w.close(); }).catch(function () {});
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }

  function xmlEscape(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function xmlUnescape(s) {
    return s.replace(/&#x0?A;/g, '\n').replace(/&#x0?D;/g, '\r').replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }
  function colNumToName(i) {
    var s = '';
    i = i + 1;
    while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }

  /** 解析 sharedStrings.xml → 字符串数组 */
  function parseSharedStrings(xml) {
    var arr = [];
    var siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    var m;
    while ((m = siRe.exec(xml)) !== null) {
      var s = '';
      var tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      var tm;
      while ((tm = tRe.exec(m[1])) !== null) s += xmlUnescape(tm[1]);
      arr.push(s);
    }
    return arr;
  }

  /** 解析 sheet1.xml → 行数组（按列索引展开） */
  function parseSheet(xml, ss) {
    var out = [];
    var rowRe = /<row\b[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
    var m;
    while ((m = rowRe.exec(xml)) !== null) {
      var body = m[2];
      var cells = {};
      var maxCol = -1;
      var cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      var cm;
      while ((cm = cRe.exec(body)) !== null) {
        var attrs = cm[1], inner = cm[2] || '';
        var rm = /r="([A-Z]+)\d+"/.exec(attrs);
        if (!rm) continue;
        var colName = rm[1];
        var ci = 0;
        for (var k = 0; k < colName.length; k++) ci = ci * 26 + (colName.charCodeAt(k) - 64);
        ci -= 1;
        var tm = /t="(\w+)"/.exec(attrs);
        var type = tm ? tm[1] : 'n';
        var val = '';
        if (type === 's') {
          var vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
          if (vm) val = ss[+vm[1]] || '';
        } else if (type === 'inlineStr' || type === 'str') {
          /* inlineStr 的值在 <t> 里；但 Excel 把公式算出来的文本存成 t="str"，值在 <v> 里。
             只认 <t> 的话，用户在模板里用公式生成的列导入之后整列是空的。 */
          var tvm = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner) || /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (tvm) val = xmlUnescape(tvm[1]);
        } else {
          var nvm = /<v>([\s\S]*?)<\/v>/.exec(inner);
          if (nvm) val = xmlUnescape(nvm[1]);
        }
        cells[ci] = val;
        if (ci > maxCol) maxCol = ci;
      }
      if (maxCol < 0) continue;
      var arr = new Array(maxCol + 1);
      for (var j = 0; j <= maxCol; j++) arr[j] = cells[j] || '';
      out.push(arr);
    }
    return out;
  }

  /**
   * 解析 xlsx → {headers, rows, sheetName}
   * 表头取第一个非空行，其后为非空数据行。所有单元格值原样保留
   * （多行正文含换行；韩文/日文等按 sharedStrings 原样）。
   * @param {Uint8Array} u8 xlsx 字节
   * @returns {Promise<{headers: string[], rows: string[][]}>}
   */
  async function parseXlsx(u8) {
    if (!(u8 instanceof Uint8Array)) u8 = new Uint8Array(u8);
    var entries = zipRead(u8);
    var byName = {};
    entries.forEach(function (e) { byName[e.name] = e; });
    async function getText(name) {
      var e = byName[name];
      if (!e) return null;
      if (e.method === 0) return new TextDecoder().decode(e.raw);
      return new TextDecoder().decode(await inflateRaw(e.raw));
    }
    var ssXml = await getText('xl/sharedStrings.xml');
    var ss = ssXml ? parseSharedStrings(ssXml) : [];
    var sheetXml = await getText('xl/worksheets/sheet1.xml');
    if (!sheetXml) throw new Error('xlsx 中没有工作表 sheet1');
    var rows = parseSheet(sheetXml, ss);
    var headerIdx = -1;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].some(function (v) { return v.trim() !== ''; })) { headerIdx = i; break; }
    }
    if (headerIdx < 0) throw new Error('xlsx 中没有表头行');
    var headers = rows[headerIdx].map(function (h) { return String(h).trim(); });
    var dataRows = rows.slice(headerIdx + 1).filter(function (r) {
      return r.some(function (v) { return v.trim() !== ''; });
    });
    return { headers: headers, rows: dataRows };
  }

  /**
   * 生成 xlsx（store zip + sharedStrings，全部单元格以字符串存储，
   * 与用户实证可导入的 514 列导出结构 xlsx 一致）。
   * @param {string[]} headers
   * @param {string[][]} rows
   * @returns {Uint8Array} xlsx 字节
   */
  function buildXlsx(headers, rows) {
    var ss = [], ssIdx = new Map();
    function getIdx(v) {
      var s = String(v == null ? '' : v);
      if (ssIdx.has(s)) return ssIdx.get(s);
      ss.push(s); ssIdx.set(s, ss.length - 1); return ss.length - 1;
    }
    var h = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>';
    h += '<row r="1">';
    for (var i = 0; i < headers.length; i++) {
      h += '<c r="' + colNumToName(i) + '1" t="s"><v>' + getIdx(headers[i]) + '</v></c>';
    }
    h += '</row>';
    for (var ri = 0; ri < rows.length; ri++) {
      var r = rows[ri];
      var rowNum = ri + 2;
      var rowXml = '<row r="' + rowNum + '">';
      var maxC = Math.min(headers.length, r.length);
      for (var ci = 0; ci < maxC; ci++) {
        var v = r[ci];
        if (v == null || v === '') continue;
        rowXml += '<c r="' + colNumToName(ci) + rowNum + '" t="s"><v>' + getIdx(v) + '</v></c>';
      }
      rowXml += '</row>';
      h += rowXml;
    }
    h += '</sheetData></worksheet>';

    var sst = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + ss.length + '" uniqueCount="' + ss.length + '">';
    for (var si = 0; si < ss.length; si++) {
      sst += '<si><t xml:space="preserve">' + xmlEscape(ss[si]) + '</t></si>';
    }
    sst += '</sst>';

    var wb = '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="FBAds" sheetId="1" r:id="rId1"/></sheets></workbook>';
    var types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
    var enc = new TextEncoder();
    return zipStore([
      { name: '[Content_Types].xml', data: enc.encode(types) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: 'xl/workbook.xml', data: enc.encode(wb) },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
      { name: 'xl/sharedStrings.xml', data: enc.encode(sst) },
      { name: 'xl/worksheets/sheet1.xml', data: enc.encode(h) }
    ]);
  }


  // —— 本分片对外暴露 ——
  E.parseXlsx = parseXlsx;
  E.buildXlsx = buildXlsx;
  E.zipRead = zipRead;
  E.__.CRC_TABLE = CRC_TABLE;
  E.__.crc32 = crc32;
  E.__.concatBytes = concatBytes;
  E.__.u32Bytes = u32Bytes;
  E.__.u16Bytes = u16Bytes;
  E.__.zipStore = zipStore;
  E.__.inflateRaw = inflateRaw;
  E.__.xmlEscape = xmlEscape;
  E.__.xmlUnescape = xmlUnescape;
  E.__.colNumToName = colNumToName;
  E.__.parseSharedStrings = parseSharedStrings;
  E.__.parseSheet = parseSheet;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
