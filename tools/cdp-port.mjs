/* 一个地方决定「连哪个调试端口」，其余脚本都来问它。
   ----------------------------------------------------------------------------
   之前每个脚本各写各的默认值（60504 / 61238 / 56994），换台机器就全连不上，
   而且没人知道该改哪个。更麻烦的是这些值看起来像配置，实际是某次调试的残留。

   现在的顺序：
     1) 调用方显式给的端口（命令行参数）—— 一定是它
     2) 环境变量 CDP_PORT
     3) tools/.cdp-port（node tools/which-port.mjs --save 写下的）
     4) 9352（start-live.mjs 的默认端口）

   注意第 4 条只是兜底，不是"猜一个能连上的"。连不上就报错，别假装成功。
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT_FILE = path.join(HERE, '.cdp-port');
export const FALLBACK_PORT = '9352';

export function cdpPort(explicit) {
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    return String(explicit).trim();
  }
  const env = String(process.env.CDP_PORT || '').trim();
  if (/^\d+$/.test(env)) return env;
  try {
    const v = fs.readFileSync(PORT_FILE, 'utf8').trim();
    if (/^\d+$/.test(v)) return v;
  } catch (e) { /* 没记过，用兜底 */ }
  return FALLBACK_PORT;
}

/* 端口后面到底有没有浏览器。没有就抛，带上怎么修的一句话——
   这一步的意义是把"连不上"和"连上了但页面不对"分开，两种故障的处理办法不同。 */
export async function requireAlive(port) {
  const p = cdpPort(port);
  try {
    await (await fetch(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(1500) })).json();
    return p;
  } catch (e) {
    throw new Error(
      `调试端口 ${p} 连不上。先确认浏览器开着，然后：\n` +
      `  node tools/which-port.mjs --save     （自动找活的端口并记住）\n` +
      `  node tools/start-live.mjs            （自己起一个干净的调试实例）`
    );
  }
}
