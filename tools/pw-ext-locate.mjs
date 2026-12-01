import fs from 'node:fs';
import { cdpPort } from './cdp-port.mjs';
import path from 'node:path';
import { chromium } from 'playwright';

/* 定位「Chrome 到底从哪个目录加载这个扩展」，并顺手重载它。

   ── 为什么重写 ──────────────────────────────────────────────
   老办法是往 manifest.json 里写一个 "version_name": "probe-xxxx"，
   重载扩展后读 chrome.runtime.getManifest().version_name，值对上了
   就说明加载的是这个目录。这个办法能work，但代价是**它改磁盘上的
   交付文件**：

     1. 脚本中途被 Ctrl-C / 被杀 / 机器睡过去，收尾跑不到，
        manifest 里就永久留着一串 probe-xxxx；
     2. 即使收尾正常，Chrome 已经把那份 manifest 缓存进扩展卡片了，
        磁盘改了也不刷新，于是用户在 chrome://extensions 上看到的是
        「FB 全能工作台 probe-mx1xb8l1」——版本号位置是一串英文。

   现在改成问浏览器自己：chrome.developerPrivate.getExtensionsInfo()
   直接返回每个扩展的 path。零磁盘写入，也不可能留下残留。
   ──────────────────────────────────────────────────────────── */

const PORT = cdpPort(process.argv[2]);
const EXT = process.argv[3] || 'fnggmnngggdnhjjbjchfpkefcfoipepb';
const ROOT = process.cwd();

/* 历史残留自愈：老版本脚本可能留下过 version_name，见到就抹掉。
   只抹 probe- 前缀的——那个键本身不该出现在交付的 manifest 里，
   但万一将来有人故意用它写渠道标记，别替人家删。 */
function scrubLegacyProbe() {
  const MP = path.join(ROOT, 'manifest.json');
  let cur;
  try {
    cur = JSON.parse(fs.readFileSync(MP, 'utf8'));
  } catch (e) {
    return console.log('manifest.json 读不了：' + (e && e.message));
  }
  if (!('version_name' in cur)) return;
  if (!/^probe-/.test(String(cur.version_name || ''))) {
    return console.log('manifest 里有 version_name（' + cur.version_name + '），不是探针残留，留着');
  }
  console.log('发现探针残留 version_name=' + cur.version_name + '，抹掉');
  delete cur.version_name;
  fs.writeFileSync(MP, JSON.stringify(cur, null, 2) + '\n', 'utf8');
}

/* 路径比对：Windows 不区分大小写，且可能有短路径/链接。
   两侧都按 realpath + 小写 + 去尾斜杠归一。 */
function samePath(a, b) {
  const norm = (p) => {
    try { return fs.realpathSync.native(p).replace(/[\\/]+$/, '').toLowerCase(); }
    catch (_e) { return String(p || '').replace(/[\\/]+$/, '').toLowerCase(); }
  };
  return norm(a) === norm(b);
}

scrubLegacyProbe();

let browser = null;
try {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 120000 });
  const ctx = browser.contexts()[0];
  const g = await ctx.newPage();
  try {
    await g.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
    await g.waitForTimeout(1500);

    /* developerPrivate 只在 chrome://extensions 这个上下文里可用。
       拿到的 info 里 path 就是扩展的加载目录，version 是 Chrome
       当前认为的版本——两者都直接来自浏览器，不经过我们的文件。 */
    const info = await g.evaluate(async (id) => {
      try {
        const list = await new Promise((res, rej) => {
          chrome.developerPrivate.getExtensionsInfo({}, (items) => {
            const e = chrome.runtime.lastError;
            e ? rej(new Error(e.message)) : res(items || []);
          });
        });
        const me = list.find((x) => x.id === id);
        if (!me) return { found: false, count: list.length };
        return {
          found: true,
          path: me.path || '',
          version: (me.version || '') + '',
          versionName: me.version_name || null,
          state: me.state,
          location: me.location,
          name: me.name
        };
      } catch (e) { return { error: String(e.message || e) }; }
    }, EXT);

    if (info.error || !info.found) {
      console.log('没在扩展列表里找到 ' + EXT + '：' + JSON.stringify(info));
      console.log('（这个扩展没装、或没在当前浏览器里启用）');
    } else {
      console.log('扩展名    : ' + info.name);
      console.log('Chrome 认为的版本 : ' + info.version);
      console.log('浏览器里的 version_name : ' + (info.versionName || '(没有)'));
      console.log('加载目录  : ' + info.path);
      console.log('本目录    : ' + ROOT);
      console.log(samePath(info.path, ROOT)
        ? '★ 就是这个目录'
        : '★ 不是这个目录（Chrome 从别处加载，改这边的文件看不到效果）');
    }

    /* 重载一次，让 Chrome 重新读 manifest。
       这是「卡片显示旧版本号」唯一的解——那个值缓存在浏览器里，
       磁盘改对了也没用，得让它重新读一遍。 */
    const reloaded = await g.evaluate(async (id) => {
      try {
        await new Promise((res, rej) => {
          chrome.developerPrivate.reload(id, {}, () => {
            const e = chrome.runtime.lastError;
            e ? rej(new Error(e.message)) : res();
          });
        });
        return true;
      } catch (e) { return String(e.message || e); }
    }, EXT);
    console.log('重载  : ' + (reloaded === true ? '成功' : reloaded));
    await new Promise((r) => setTimeout(r, 2500));

    /* 重载后从扩展自己的页面里读一次真实版本号，确认已经从磁盘读到了新的。 */
    const p = await ctx.newPage();
    try {
      await p.goto(`chrome-extension://${EXT}/02/popup.html`, { waitUntil: 'domcontentloaded' });
      await p.waitForTimeout(1000);
      const seen = await p.evaluate(() => ({
        version: chrome.runtime.getManifest().version,
        version_name: chrome.runtime.getManifest().version_name || null
      }));
      console.log('重载后扩展自己读出 : ' + JSON.stringify(seen));
      if (!seen.version_name) console.log('★ 版本号位置现在只会显示 ' + seen.version);
      else console.log('★ 还在 : ' + seen.version_name + '（磁盘上还有这个键？）');
    } finally {
      await p.close().catch(() => {});
    }
  } finally {
    await g.close().catch(() => {});
  }
} catch (e) {
  console.log('没连上调试端口（' + PORT + '）：' + (e && e.message));
  console.log('（浏览器没开 --remote-debugging-port 时这是正常结果，manifest 没被动过）');
} finally {
  if (browser) await browser.close().catch(() => {});
}
