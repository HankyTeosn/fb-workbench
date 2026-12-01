import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const storageKeys = new Map();

function rel(file) {
  const value = path.relative(root, file);
  return value ? value.split(path.sep).join('/') : '.';
}

function lineAt(text, offset) {
  return text.slice(0, Math.max(0, offset)).split(/\r?\n/).length;
}

function fail(file, reason, text, offset) {
  const at = Number.isInteger(offset) && typeof text === 'string' ? `:${lineAt(text, offset)}` : '';
  errors.push(`✗ ${typeof file === 'string' ? file : rel(file)}${at}: ${reason}`);
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    // .backup / .tmp 是历史快照与临时产物，不是这份代码的一部分：
    // 按它们报错会永远修不完，也会把真问题淹掉。
    if (entry.name === '.backup' || entry.name === '.tmp') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function insideRoot(full) {
  const relative = path.relative(root, full);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function cleanRef(value) {
  return String(value).trim().split('#', 1)[0].split('?', 1)[0].replace(/\\/g, '/');
}

function resolveRef(value, baseDir) {
  const clean = cleanRef(value);
  const full = clean.startsWith('/')
    ? path.resolve(root, `.${clean}`)
    : path.resolve(baseDir, clean);
  return { clean, full };
}

function isExternal(value) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(String(value).trim());
}

function maskComments(text, html = false) {
  if (html) return text.replace(/<!--[\s\S]*?-->/g, (value) => value.replace(/[^\r\n]/g, ' '));
  let out = '';
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (lineComment) {
      if (c === '\n' || c === '\r') { lineComment = false; out += c; }
      else out += ' ';
      continue;
    }
    if (blockComment) {
      if (c === '*' && n === '/') { out += '  '; blockComment = false; i++; }
      else out += c === '\n' || c === '\r' ? c : ' ';
      continue;
    }
    if (quote) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; }
    else if (c === '/' && n === '/') { out += '  '; lineComment = true; i++; }
    else if (c === '/' && n === '*') { out += '  '; blockComment = true; i++; }
    else out += c;
  }
  return out;
}

function wildcardRegex(pattern) {
  let source = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*';
        i++;
      } else source += '[^/]*';
    } else if (c === '?') source += '[^/]';
    else source += c.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  }
  return new RegExp(`${source}$`);
}

const allFiles = walk(root);
const allRelativeFiles = allFiles.map(rel);

function checkManifestReference(value, label, allowGlob = false) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('manifest.json', `${label} 必须是非空文件路径`);
    return;
  }
  if (isExternal(value)) {
    fail('manifest.json', `${label} 不允许外部地址：${value}`);
    return;
  }
  const { clean, full } = resolveRef(value, root);
  if (!insideRoot(full)) {
    fail('manifest.json', `${label} 越出扩展根目录：${value}`);
    return;
  }
  if (allowGlob && /[*?]/.test(clean)) {
    const normalized = clean.replace(/^\/+/, '');
    const matcher = wildcardRegex(normalized);
    if (!allRelativeFiles.some((name) => matcher.test(name))) {
      fail('manifest.json', `${label} 通配路径未匹配任何文件：${value}`);
    }
  } else if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    fail('manifest.json', `${label} 引用文件不存在：${value}`);
  }
}

let manifest = null;
const manifestFile = path.join(root, 'manifest.json');
if (!fs.existsSync(manifestFile)) {
  fail('manifest.json', '文件不存在');
} else {
  const raw = fs.readFileSync(manifestFile);
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    fail('manifest.json', '不允许 UTF-8 BOM');
  } else {
    try {
      manifest = JSON.parse(raw.toString('utf8'));
    } catch (error) {
      fail('manifest.json', `JSON 解析失败：${error.message}`);
    }
  }
}

if (manifest) {
  checkManifestReference(manifest.background?.service_worker, 'background.service_worker');
  for (const [i, group] of (manifest.content_scripts || []).entries()) {
    for (const [j, value] of (group.js || []).entries()) checkManifestReference(value, `content_scripts[${i}].js[${j}]`);
    for (const [j, value] of (group.css || []).entries()) checkManifestReference(value, `content_scripts[${i}].css[${j}]`);

    let businessSeen = false;
    for (const value of group.js || []) {
      const normalized = cleanRef(value).replace(/^\/+/, '');
      const shared = normalized.startsWith('shared/js/');
      if (!shared) businessSeen = true;
      else if (businessSeen) fail('manifest.json', `content_scripts[${i}] 中共享脚本必须排在业务脚本之前：${value}`);
    }
  }
  if (manifest.action?.default_popup) checkManifestReference(manifest.action.default_popup, 'action.default_popup');
  for (const [size, value] of Object.entries(manifest.icons || {})) checkManifestReference(value, `icons.${size}`);
  for (const [size, value] of Object.entries(manifest.action?.default_icon || {})) checkManifestReference(value, `action.default_icon.${size}`);
  if (manifest.side_panel?.default_path) checkManifestReference(manifest.side_panel.default_path, 'side_panel.default_path');
  if (manifest.options_page) checkManifestReference(manifest.options_page, 'options_page');
  if (manifest.options_ui?.page) checkManifestReference(manifest.options_ui.page, 'options_ui.page');
  for (const [i, group] of (manifest.web_accessible_resources || []).entries()) {
    for (const [j, value] of (group.resources || []).entries()) {
      checkManifestReference(value, `web_accessible_resources[${i}].resources[${j}]`, true);
    }
  }
}

const htmlFiles = allFiles.filter((file) => path.extname(file).toLowerCase() === '.html');
for (const file of htmlFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const scanText = maskComments(text, true);
  const tagPattern = /<(link|script)\b[^>]*>/gi;
  let tag;
  while ((tag = tagPattern.exec(scanText))) {
    const attrName = tag[1].toLowerCase() === 'link' ? 'href' : 'src';
    const attr = new RegExp(`\\b${attrName}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(tag[0]);
    if (!attr || !attr[2] || isExternal(attr[2]) || attr[2].startsWith('data:')) continue;
    const { full } = resolveRef(attr[2], path.dirname(file));
    const offset = tag.index + (attr.index || 0);
    if (!insideRoot(full)) fail(file, `${attrName} 越出扩展根目录：${attr[2]}`, text, offset);
    else if (!fs.existsSync(full) || !fs.statSync(full).isFile()) fail(file, `${attrName} 引用文件不存在：${attr[2]}`, text, offset);
  }
}

const jsFiles = allFiles.filter((file) => path.extname(file).toLowerCase() === '.js');
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message).trim().split(/\r?\n/).slice(-2).join(' ');
    fail(file, `JavaScript 语法错误：${detail}`);
  }
}

const bgDir = path.join(root, 'bg');
if (fs.existsSync(bgDir)) {
  for (const file of fs.readdirSync(bgDir).filter((name) => name.toLowerCase().endsWith('.js')).map((name) => path.join(bgDir, name))) {
    const text = fs.readFileSync(file, 'utf8');
    const scanText = maskComments(text);
    const calls = [...scanText.matchAll(/\b(?:self\.)?FB\.reg\s*\(/g)];
    const base = path.basename(file, '.js');
    if (/^\d{2}$/.test(base)) {
      if (calls.length !== 1) {
        fail(file, `FB.reg 必须恰好调用一次，实际 ${calls.length} 次`, text, calls[1]?.index ?? 0);
      } else {
        const tail = scanText.slice(calls[0].index);
        const first = /\b(?:self\.)?FB\.reg\s*\(\s*(["'])(.*?)\1/.exec(tail);
        const expected = `m${base}`;
        if (!first) fail(file, `FB.reg 第一个参数必须是字面量 '${expected}'`, text, calls[0].index);
        else if (first[2] !== expected) fail(file, `FB.reg 第一个参数应为 '${expected}'，实际 '${first[2]}'`, text, calls[0].index);
      }
    } else if (calls.length > 1) {
      fail(file, `FB.reg 最多调用一次，实际 ${calls.length} 次`, text, calls[1].index);
    }
  }
}

function validStorageKey(key) {
  // 两个命名空间：mNN.* 是各模块私有，ui.* 是界面层共用（ui.last / ui.hub / ui.pendingPanel）。
  // 带前缀就不会串味，裸键（settings / queue）才拦。
  return /^m\d{2}\.[A-Za-z0-9_.-]+$/.test(key) || /^ui\.[A-Za-z0-9_.-]+$/.test(key);
}

function splitTopLevelObject(source) {
  const body = source.trim().replace(/^\{/, '').replace(/\}\s*$/, '');
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i] || ',';
    if (quote) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  return parts;
}

function firstArgument(text, openParen) {
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  let depth = 0;
  const start = openParen + 1;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (lineComment) { if (c === '\n') lineComment = false; continue; }
    if (blockComment) { if (c === '*' && n === '/') { blockComment = false; i++; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '/' && n === '/') { lineComment = true; i++; continue; }
    if (c === '/' && n === '*') { blockComment = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (c === ')' && depth === 0) return { source: text.slice(start, i), start };
      depth--;
    } else if (c === ',' && depth === 0) return { source: text.slice(start, i), start };
  }
  return { source: text.slice(start), start };
}

function reportStorageKey(file, text, key, offset) {
  if (!validStorageKey(key)) fail(file, `存储键缺少模块前缀：'${key}'`, text, offset);
}

for (const file of [...jsFiles, ...htmlFiles]) {
  const text = fs.readFileSync(file, 'utf8');
  const scanText = maskComments(text, path.extname(file).toLowerCase() === '.html');

  for (const match of scanText.matchAll(/\bstorage\s*\.\s*(?:local|session)\s*\.\s*(?:get|set|remove)\s*\(/g)) {
    const open = match.index + match[0].lastIndexOf('(');
    const arg = firstArgument(scanText, open);
    const trimmed = arg.source.trim();
    const leading = arg.source.indexOf(trimmed);
    if (/^["'`]/.test(trimmed)) {
      const literal = /^(["'`])([^"'`]+)\1/.exec(trimmed);
      if (literal) reportStorageKey(file, text, literal[2], arg.start + leading);
    } else if (trimmed.startsWith('[')) {
      for (const literal of trimmed.matchAll(/(["'])(.*?)\1/g)) {
        reportStorageKey(file, text, literal[2], arg.start + leading + literal.index);
      }
    } else if (trimmed.startsWith('{')) {
      let cursor = 0;
      for (const part of splitTopLevelObject(trimmed)) {
        const key = /^\s*(?:(["'])(.*?)\1|([A-Za-z_$][\w$-]*))\s*(?=:|,|$)/.exec(part);
        if (key) reportStorageKey(file, text, key[2] || key[3], arg.start + leading + cursor + key.index);
        cursor += part.length + 1;
      }
    }
  }

  const isBackground = rel(file).startsWith('bg/');
  const isLegacyBackground = path.basename(file).toLowerCase() === 'background.js';
  const isMessaging = rel(file) === 'shared/js/messaging.js';
  /* io/ 是离屏文档里的执行体（m04 的流媒体合并），它和 service worker 一样属于内部执行上下文：
     没有 FBKit，消息带 __t 走内部通道，不走页面侧的 __m 协议。 */
  const isInternalExecutor = rel(file).replace(/\\/g, '/').startsWith('io/');
  if ((!isBackground && !isLegacyBackground && !isMessaging && !isInternalExecutor) || path.extname(file).toLowerCase() === '.html') {
    for (const match of scanText.matchAll(/\bchrome\s*\.\s*runtime\s*\.\s*sendMessage\s*\(/g)) {
      fail(file, '页面侧禁止直接调用 chrome.runtime.sendMessage，请使用 FBKit.sendBg', text, match.index);
    }
  }
  for (const match of scanText.matchAll(/\bchrome\s*\.\s*contextMenus\s*\.\s*removeAll\s*\(/g)) {
    fail(file, '禁止调用 chrome.contextMenus.removeAll', text, match.index);
  }

  for (const key of text.matchAll(/(["'])(m\d{2}\.[A-Za-z0-9_.-]+)\1/g)) {
    const moduleId = key[2].slice(0, 3);
    if (!storageKeys.has(moduleId)) storageKeys.set(moduleId, new Set());
    storageKeys.get(moduleId).add(key[2]);
  }
}

console.log('存储键清单：');
if (!storageKeys.size) console.log('  （未提取到模块存储键）');
for (const moduleId of [...storageKeys.keys()].sort()) {
  console.log(`  ${moduleId}: ${[...storageKeys.get(moduleId)].sort().join(', ')}`);
}

/* 弹出页里的 `$` 就是 document.getElementById，id 拼错不会报错，
   只会在真机上表现成「点了没反应」或者一个 TypeError 冒到控制台。
   这里把每个 js 和它的同名 html 对一遍：js 里 $('x') 用到的 id，
   要么 html 里有 id="x"，要么是 js 自己拼字符串生成出来的（id="x" 出现在模板里）。 */
{
  const slash = (p) => p.replace(/\\/g, '/');
  const all = walk(root);
  const htmlOf = new Map();
  for (const file of all) {
    if (!file.endsWith('.html')) continue;
    htmlOf.set(slash(rel(file)).replace(/\.html$/, ''), file);
  }
  /* data-id / aria-id 之类不算：只认真正的 id= */
  const idRe = /(?<![-A-Za-z0-9_])id\s*=\s*\\?["']([A-Za-z][\w-]*)/g;
  for (const js of all) {
    if (!js.endsWith('.js')) continue;
    const html = htmlOf.get(slash(rel(js)).replace(/\.js$/, ''));
    if (!html) continue;
    const jt = fs.readFileSync(js, 'utf8');
    const ht = fs.readFileSync(html, 'utf8');
    const known = new Set([...ht.matchAll(idRe)].map((m) => m[1]));
    for (const m of jt.matchAll(idRe)) known.add(m[1]);
    for (const m of jt.matchAll(/\$\(\s*'([A-Za-z][\w-]*)'\s*\)/g)) {
      if (known.has(m[1])) continue;
      errors.push({
        file: rel(js),
        line: lineAt(jt, m.index),
        reason: `$('${m[1]}') 找的元素在 ${path.basename(html)} 里没有 id="${m[1]}"，也不是这页自己拼出来的`,
      });
    }
  }
}

/* 同一页两个元素同 id：getElementById 只返回第一个，第二份元素的绑定会全部
   落到第一个身上（改样式、改文案都改错人），而且一点报错都没有。
   复制粘贴一段 HTML 时最容易带出来，所以静态查一遍。 */
{
  const dupRe = /(?<![-A-Za-z0-9_])id\s*=\s*["']([^"']+)["']/g;
  for (const file of walk(root)) {
    if (!file.endsWith('.html')) continue;
    const text = fs.readFileSync(file, 'utf8');
    const seen = new Map();
    for (const m of text.matchAll(dupRe)) {
      if (!seen.has(m[1])) seen.set(m[1], []);
      seen.get(m[1]).push(lineAt(text, m.index));
    }
    for (const [id, ats] of seen) {
      if (ats.length < 2) continue;
      errors.push({
        file: rel(file),
        line: ats[0],
        reason: `id="${id}" 在同一页出现了 ${ats.length} 次（第 ${ats.join('、')} 行）—— getElementById 只会拿到第一个`,
      });
    }
  }
}

/* 界面上写死的版本号必须跟 manifest 一致：改版本时最容易漏掉某个 popup。
   读 chrome.runtime.getManifest() 的不算（那些天然一致）。 */
{
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const want = String(manifest.version || '');
  const files = walk(root)
    .filter((f) => f.endsWith('.html') && !f.startsWith(path.join(root, 'output') + path.sep));
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    /* 只认版本号专用节点：class="ver" 或 id="ver" 的标签正文。
       别的正文里出现的 vX.Y.Z 不算——01/workbench.html 里就有「与 v1.8.0 一致」
       这种历史对比说明，它不是当前版本号，改它反而是破坏。
       正文允许带前缀说明（「通用视频下载器 v2.7.51」），捕获组 2 才是版本号。 */
    for (const m of text.matchAll(/<(\w+)((?:[^>]*\b(?:class|id)="(?:[^"]*\b)?ver\b[^"]*")[^>]*)>([^<]{0,60}?)v(\d+\.\d+\.\d+)/g)) {
      if (m[4] === want) continue;
      errors.push({
        file: rel(file),
        line: lineAt(text, m.index),
        reason: `界面写死的版本号 v${m[4]} 跟 manifest 的 v${want} 不一致（用 node tools/bump-version.mjs ${want} 一次改完）`,
      });
    }
  }
}

if (errors.length) {
  for (const error of errors) console.error(error);
  console.error(`共 ${errors.length} 项硬错误`);
  process.exitCode = 1;
} else {
  console.log('✓ 静态体检全部通过');
}
