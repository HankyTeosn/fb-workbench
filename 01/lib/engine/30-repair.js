/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 3/7：块状导出修复与自动模式判定
 *
 * 纯 JS、无 DOM 依赖，浏览器扩展与 node 均可运行。
 * 加载顺序见 lib/engine/index.txt；跨文件符号在本文件头部取成局部变量，
 * 因此调整顺序必须同步改 index.txt 与 workbench.html。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});


  // —— 跨文件依赖（定义在更早加载的分片里，此处只取引用）——
  var parseCSV = E.parseCSV;   // 10-codec
  var parseLenient = E.parseLenient;   // 10-codec
  var validate = E.validate;   // 20-parse

  /**
   * FB 多语言广告（语言开关）导出修复 —— 精确还原算法。
   *
   * 已破解的 FB 原生多语言导出形态（以样例 export_20260930_0210.csv 验证）：
   *   一行广告被拆成三段物理行：
   *     A) 广告头行：列 0..192（193 个字段，含 Campaign ID/Ad Set ID/Ad ID、语言开关、
   *        Title/Body 等；Body 等字段若含双引号，FB 不转义，直接裸写）
   *     B) 文案区：列 193..201 = 附加正文 Additional Body 1..9。
   *        每个附加正文是一个"未加引号的多行字段"，被拆成多条物理行平铺；
   *        字段边界 = "一行有两个字段"的那一行：[0] 结束当前字段，[1] 开始下一个字段
   *        （即 [1] 是下一个语言正文的首行）。
   *     C) 尾部行：列 202..549（348 个字段），字段位置与列号一一对应
   *        （L220[k] -> 列 202+k），含 Display Link/Additional Link/Image Hash/
   *        Conversion Tracking Pixels/CTA/Permalink 等。
   * 修复即把三部分按上述位置重建为一行 550 列的完整行，文案/链接/素材逐字保留。
   *
   * @param {string} text 已解码文本
   * @param {string} delim 分隔符
   * @param {string[]} headers 表头
   * @returns {{rows: string[][], layout: Array, warnings: string[]}}
   *   layout: 每行一个说明对象 {campaign, blocks:[{target, chars, preview, dup}], tailPlaced}
   */
  function repairBlocky(text, delim, headers) {
    const H = headers.length;
    const warnings = [];
    const clean = (f) => (f.length >= 2 && f.charAt(0) === '"' && f.charAt(f.length - 1) === '"')
      ? f.slice(1, -1).replace(/""/g, '"') : f;

    // 逐行切分（保留空行）
    const lines = text.split(/\r?\n/);
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    const fr = lines.map((l) => l.split(delim).map(clean));

    // 头行判定：字段0 以 cg: 开头，或字段2（广告系列名）为非空且不是链接
    const isHead = (r) => {
      const f0 = (r[0] || '').trim();
      const f2 = (r[2] || '').trim();
      return /^cg:/i.test(f0) || (f2.length > 0 && !/^https?:/i.test(f2) && r.length >= Math.max(10, H * 0.15));
    };
    const headIdxs = [];
    // 从第 2 行开始扫描（第 1 行是表头，字段数与表头一致但字段0是列名）
    for (let i = 1; i < fr.length; i++) {
      if (fr[i].length >= Math.max(10, H * 0.15) && isHead(fr[i])) headIdxs.push(i);
    }
    if (!headIdxs.length) {
      warnings.push('未识别到广告头行（字段0含 cg: 前缀或字段2为广告系列名），无法修复结构');
      return { rows: [], layout: [], warnings: warnings };
    }

    // 非头行且字段数明显多于文案行的行 = 尾部行（每段广告的列202+ 部分）
    const TAIL_MIN = Math.max(5, Math.min(100, H * 0.05));
    const tailIdxs = [];
    for (let i = 1; i < fr.length; i++) {
      if (fr[i].length >= TAIL_MIN && headIdxs.indexOf(i) < 0) tailIdxs.push(i);
    }

    const colIdx = {};
    for (let i = 0; i < H; i++) colIdx[headers[i]] = i;
    const TAIL_START = 202; // 列202 = Display Link，尾部行字段 k -> 列 202+k
    const BODY_CNT = 9;

    const rebuilt = [];
    const layout = [];
    for (let hi = 0; hi < headIdxs.length; hi++) {
      const start = headIdxs[hi];
      // 本段广告的边界：下一个头行，或下一个尾部行
      let segEnd = fr.length;
      for (let j = hi + 1; j < headIdxs.length; j++) { segEnd = headIdxs[j]; break; }
      for (let j = 0; j < tailIdxs.length; j++) {
        if (tailIdxs[j] > start && tailIdxs[j] < segEnd) { segEnd = tailIdxs[j]; break; }
      }
      const head = fr[start];
      const row = [];
      for (let c = 0; c < H; c++) row.push(c < head.length ? head[c] : '');

      // 文案区行：start+1 .. segEnd（segEnd 可能是尾部行，需一并处理）
      const contentLines = [];
      let tailFields = [];
      for (let i = start + 1; i <= segEnd && i < fr.length; i++) {
        if (tailIdxs.indexOf(i) >= 0) tailFields = fr[i].slice();
        else contentLines.push(fr[i]);
      }
      // 尾部行第一个字段若是长文本（语言正文结尾），并入文案流
      if (tailFields.length) {
        const tf0 = (tailFields[0] || '').trim();
        if (tf0.length > 20 && !/^https?:/i.test(tf0) && !/^(cg|c|o|a|tp|x):/i.test(tf0)) {
          contentLines.push([tailFields.shift()]);
        }
      }

      // 按"[2字段行] 的 [1] 开启下一个字段"切分文案块
      const blocks = [];
      let cur = [];
      contentLines.forEach((flds) => {
        if (flds.length >= 2) {
          // 当前字段收尾：[0] 属于当前字段，[1] 属于下一个字段
          cur.push(flds[0]);
          blocks.push(cur.join('\n').replace(/\n{3,}/g, '\n\n'));
          cur = [flds[1]];
        } else if (flds.length === 1) {
          cur.push(flds[0]);
        } else {
          if (cur.length) cur.push('');
        }
      });
      if (cur.length) blocks.push(cur.join('\n').replace(/\n{3,}/g, '\n\n'));

      // 文案块 → 列归属（M2 映射，样例验证）：
      //   - 块0 是默认语言正文的续篇（Body 列已含首行，本块为剩余段落），并入 Body；
      //     判定：Body 非空 且 块0 不以 Body 开头（即不是另一份完整正文）。
      //   - 块1..8 → 附加正文1-8；块9 → 附加正文9；更多块顺延到 附加标题 等列并警告。
      const bodyText = row[colIdx['Body']] || '';
      let firstIsBody = false;
      if (blocks.length && bodyText.trim() !== '') {
        const head20 = bodyText.trim().slice(0, 20).replace(/\s+/g, ' ');
        const b0 = blocks[0].trim().replace(/\s+/g, ' ');
        if (!b0.startsWith(head20) && b0.length > 20) firstIsBody = true;
      }
      let bl = blocks.slice();
      if (firstIsBody) {
        row[colIdx['Body']] = bodyText + '\n' + bl.shift();
      }
      const slotCols = [];
      for (let i = 1; i <= BODY_CNT; i++) slotCols.push('Additional Body ' + i);
      for (let i = 1; i <= BODY_CNT; i++) slotCols.push('Additional Title ' + i);
      for (let i = 1; i <= BODY_CNT; i++) slotCols.push('Additional Link Description ' + i);
      const blockInfo = [];
      const seen = {};
      bl.forEach((b, bi) => {
        const target = bi < slotCols.length ? slotCols[bi] : null;
        const dup = seen[b] ? true : false;
        if (target) {
          const ci = colIdx[target];
          if (ci != null) row[ci] = b;
        }
        seen[b] = true;
        blockInfo.push({
          target: firstIsBody && bi === 0 ? '(Body 续篇)' : (target || '(溢出)'),
          chars: b.length,
          preview: b.slice(0, 40).replace(/\n/g, '⏎'),
          dup: dup
        });
      });
      if (firstIsBody) {
        blockInfo.unshift({ target: 'Body 首段(已在列192)', chars: bodyText.length, preview: bodyText.slice(0, 40).replace(/\n/g, '⏎'), dup: false });
      }
      const dupCount = blockInfo.filter((b) => b.dup).length;
      if (blocks.length - (firstIsBody ? 1 : 0) > BODY_CNT) {
        warnings.push('广告「' + (row[colIdx['Campaign Name']] || '(未命名)') + '」语言正文块超出附加正文1-9，多余块已顺延到附加标题等列，请预览核对');
      }
      if (dupCount > 0) {
        warnings.push('广告「' + (row[colIdx['Campaign Name']] || '(未命名)') + '」有 ' + dupCount + ' 个语言位的正文内容完全相同（原样保留，未去重）');
      }

      // 尾部字段：tailFields[k] -> 列 202+k（逐位还原）
      const tailPlaced = [];
      if (tailFields.length) {
        for (let k = 0; k < tailFields.length; k++) {
          const col = TAIL_START + k;
          if (col < H && tailFields[k].trim() !== '') {
            row[col] = tailFields[k];
            tailPlaced.push(headers[col]);
          }
        }
      }

      rebuilt.push(row);
      layout.push({
        campaign: row[colIdx['Campaign Name']] || '(未命名)',
        headFields: head.length,
        blocks: blockInfo,
        tailPlaced: tailPlaced,
        rowFields: row.length
      });
    }
    return { rows: rebuilt, layout: layout, warnings: warnings };
  }

  /**
   * FB 多语言广告块状结构检测。
   * 特征：广告头行（含 cg: 前缀或广告系列名）之后，连续出现 ≥3 行
   * "低字段数"（≤3 字段）的未加引号文案行 —— 即语言开关内容被平铺在行间。
   * 这种文件即使用引号总数碰巧成对、被严格解析"成功"解析出伪行，也是损坏的。
   * @param {string} text 已解码文本
   * @param {string} delim 分隔符
   */
  function detectBlocky(text, delim, headerCount) {
    // 结构信号：存在"窄头行"——广告头行（含 cg: 前缀或广告系列名）的字段数
    // 远少于表头列数（FB 多语言块状导出：头行只有 0..192 共 193 字段，表头 550）。
    // 注意：合法导出若含多行字段（列192处 \n），物理行结构也会"看起来窄"，
    // 因此本函数只是结构信号；是否需要修复由 parseAuto 结合
    // "严格解析出的记录数 ≤1"（块状文件必然被合并成 1 条伪记录）综合判定。
    const lines = text.split(/\r?\n/);
    const hc = headerCount || (lines[0] ? lines[0].split(delim).length : 0);
    if (hc < 5) return false;
    for (let i = 1; i < lines.length; i++) {
      const r = lines[i].split(delim);
      const f0 = (r[0] || '').trim();
      const f2 = (r[2] || '').trim();
      if (/^cg:/i.test(f0) || (f2.length > 0 && !/^https?:/i.test(f2))) {
        if (r.length >= 10 && r.length < hc * 0.6) return true;
      }
    }
    return false;
  }

  /**
   * 智能解析入口：
   *   先严格解析（RFC4180）；若发现未闭合引号或结构异常，
   *   尝试容错解析，并只保留字段数与表头一致（误差 ≤5%）的"完整行"，
   *   过滤混入的垃圾内容。
   *   另检测 FB 多语言"块状"结构（语言开关内容平铺在行间）—— 这类文件
   *   即使严格解析出伪行也视为需要修复。
   * @returns {{headers: string[], rows: string[][], method: string, warnings: string[], needsRepair: boolean}}
   */
  function parseAuto(text, delim) {
    const strict = parseCSV(text, delim);
    const warnings = [];
    if (strict.unclosedQuote) warnings.push('文件存在未闭合引号，已启用容错解析');
    const tol = Math.max(1, strict.headers.length * 0.05);
    const sKeep = strict.rows.filter(function (r) {
      return Math.abs(r.length - strict.headers.length) <= tol;
    });
    const sDropped = strict.rows.length - sKeep.length;
    const v1 = validate({ headers: strict.headers, rows: sKeep });
    warnings.push.apply(warnings, v1.issues);
    if (sDropped > 0) warnings.push('已过滤 ' + sDropped + ' 行结构异常的数据（疑似文件损坏或混入其他内容）');
    let needsRepair = sKeep.length === 0;
    // 块状结构判定：存在"窄头行"结构信号，且严格解析只产出 ≤1 条记录
    // （块状文件缺引号 → 所有内容被合并成 1 条伪记录；合法文件即使有多行字段，
    // 严格解析仍能拆出多条正确记录，此时不需要修复）。
    // 顺序不能反：detectBlocky 会把整个文件按行 split 一遍，先判记录数可以省掉这次全文件扫描。
    if (strict.rows.length <= 1 && detectBlocky(text, delim, strict.headers.length)) {
      needsRepair = true;
      warnings.push('检测到 Facebook 多语言广告（语言开关）的块状导出结构，解析出的行可能不完整，建议使用"修复导出"功能');
    }
    /* 只有结构性问题才再全量解析一遍。原来拿 warnings.length 当开关，
       而 warnings 里混着"检测到素材引用""只有文件名没有 hash"这类完全正常的提示，
       结果一份健康的 5 万行文件也要被 parseLenient 重新切一遍（耗时和内存都翻倍），
       甚至可能用容错解析产出的伪行盖掉严格解析的正确结果。 */
    const structural = strict.unclosedQuote || sDropped > 0 || sKeep.length === 0;
    if (structural) {
      const lenient = parseLenient(text, delim);
      const lKeep = lenient.rows.filter(function (r) {
        return Math.abs(r.length - lenient.headers.length) <= Math.max(1, lenient.headers.length * 0.05);
      });
      if (lKeep.length > sKeep.length) {
        return { headers: lenient.headers, rows: lKeep, method: 'lenient', warnings: warnings, needsRepair: needsRepair };
      }
    }
    if (sKeep.length === 0 && strict.rows.length > 0) {
      warnings.push('未发现结构完整的数据行，请重新从 Facebook 广告管理器导出');
    }
    return { headers: strict.headers, rows: sKeep, method: 'strict', warnings: warnings, needsRepair: needsRepair };
  }


  // —— 本分片对外暴露 ——
  E.repairBlocky = repairBlocky;
  E.detectBlocky = detectBlocky;
  E.parseAuto = parseAuto;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
