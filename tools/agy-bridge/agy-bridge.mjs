#!/usr/bin/env node
/**
 * agy-bridge.mjs — DSH ⇄ Antigravity 桥梁
 *
 * 原理：Antigravity 的 Go 语言服务器 language_server.exe 自带 `agentapi` 子命令，
 * 通过 gRPC/HTTP 与正在运行的 LS 通信。只要拿到当前 LS 的 httpPort + csrfToken
 * （写在 ~/.gemini/antigravity/daemon/hub_<httpPort>.json），就能从任意进程
 * 起会话、发消息、读回复，不需要 CDP、不需要操控 UI。
 *
 * 用法：
 *   node agy-bridge.mjs hub                       # 打印当前 hub 信息
 *   node agy-bridge.mjs ask "问题"                 # 新会话，等回复，打印
 *   node agy-bridge.mjs ask-pro --title=标题 "问题" # 指定模型（flash_lite|flash|pro）
 *   node agy-bridge.mjs send <convId> "内容"       # 续聊已有会话
 *   node agy-bridge.mjs wait <convId> [超时秒]      # 等最后一轮模型回复出来
 *   node agy-bridge.mjs read <convId> [N]          # 读 transcript 最近 N 条
 *   node agy-bridge.mjs meta <convId>              # 会话元数据
 *   node agy-bridge.mjs list [N]                   # 列最近会话
 *
 * 所有子命令支持 --json 输出结构化结果。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LS_EXE = join(
  process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
  'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe',
);
const DAEMON_DIR = join(homedir(), '.gemini', 'antigravity', 'daemon');
const BRAIN_DIR = join(homedir(), '.gemini', 'antigravity', 'brain');

// 默认模型：Gemini 全家（flash/pro/hydrogen/argon/carbon）在当前账号上 429，
// 只有 claude-sonnet-4-6 有额度。可用 AGY_MODEL 环境变量覆盖。
const DEFAULT_MODEL = process.env.AGY_MODEL || 'claude-sonnet-4-6';

// ---------- 工具 ----------

function die(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** 找当前活着的 LS：hub 文件里 pid 还在跑、且时间最新的那个 */
function findHub() {
  if (!existsSync(DAEMON_DIR)) die(`找不到 daemon 目录：${DAEMON_DIR}`);
  const hubs = readdirSync(DAEMON_DIR)
    .filter((f) => /^hub_\d+\.json$/.test(f))
    .map((f) => {
      const p = join(DAEMON_DIR, f);
      let data = null;
      try {
        data = JSON.parse(readFileSync(p, 'utf8'));
      } catch {}
      return { file: p, mtime: statSync(p).mtimeMs, data };
    })
    .filter((h) => h.data && h.data.httpPort)
    .sort((a, b) => b.mtime - a.mtime);

  if (!hubs.length) die('没有可用的 hub 文件，Antigravity 可能没启动');

  // 优先挑 pid 活着的；都死了就退回最新的并warn
  const alive = hubs.find((h) => pidAlive(h.data.pid));
  if (alive) return { ...alive.data, hubFile: alive.file, stale: false };
  return { ...hubs[0].data, hubFile: hubs[0].file, stale: true };
}

/** 调 agentapi */
function agentapi(args, { hub, timeout = 120000 } = {}) {
  const h = hub || findHub();
  if (!existsSync(LS_EXE)) die(`找不到 language_server.exe：${LS_EXE}`);
  const env = {
    ...process.env,
    ANTIGRAVITY_LS_ADDRESS: `http://127.0.0.1:${h.httpPort}`,
    ANTIGRAVITY_CSRF_TOKEN: h.csrfToken,
  };
  let out;
  try {
    out = execFileSync(LS_EXE, ['agentapi', ...args], {
      encoding: 'utf8',
      env,
      timeout,
      windowsHide: true,
    });
  } catch (e) {
    // agentapi 出错时退出码非 0，但 stdout 里仍带 JSON
    out = (e.stdout || '') + (e.stderr || '');
    if (!out.trim()) die(`agentapi 调用失败：${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    die(`agentapi 返回非 JSON：\n${out.slice(0, 800)}`);
  }
  if (parsed.error) die(`agentapi 错误：${parsed.error}`);
  return parsed.response ?? parsed;
}

// ---------- transcript ----------

function transcriptPath(convId) {
  return join(BRAIN_DIR, convId, '.system_generated', 'logs', 'transcript.jsonl');
}

function readTranscript(convId) {
  const p = transcriptPath(convId);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** 从 transcript 里抽最后一条模型回复的正文 */
function lastModelText(rows) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.type === 'PLANNER_RESPONSE' && r.status === 'DONE' && r.content) {
      return r.content.trim();
    }
  }
  return null;
}

/** 等模型回复：轮询 transcript，直到出现比 baseline 条数多的新 PLANNER_RESPONSE */
function waitForReply(convId, { timeoutMs = 180000, pollMs = 700, baseline = 0 } = {}) {
  const start = Date.now();
  let lastCount = baseline;
  let idleSince = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rows = readTranscript(convId);
    const modelRows = rows.filter((r) => r.type === 'PLANNER_RESPONSE');
    if (modelRows.length > lastCount) {
      const last = modelRows[modelRows.length - 1];
      if (last.status === 'DONE' && last.content) return { text: last.content.trim(), rows, step: last.step_index };
      lastCount = modelRows.length;
      idleSince = Date.now();
    }
    // 已看到新内容但状态不是 DONE，继续等；超时兜底
    if (modelRows.length > 0) {
      const last = modelRows[modelRows.length - 1];
      if (modelRows.length >= lastCount && last.status === 'ERROR') {
        die(`模型返回错误：${last.content || '(无内容)'}`);
      }
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pollMs);
  }
  // 超时：把已有内容交出去
  const rows = readTranscript(convId);
  const t = lastModelText(rows);
  if (t) return { text: t, rows, timeout: true };
  die(`等回复超时（${Math.round(timeoutMs / 1000)}s），会话 ${convId}`);
}

// ---------- 子命令 ----------

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const flags = Object.fromEntries(
  argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => {
      const i = a.indexOf('=');
      return [a.slice(2, i), a.slice(i + 1)];
    }),
);
const pos = argv.filter((a) => !a.startsWith('--'));
const cmd = pos[0];

function out(obj, humanFn) {
  if (asJson) console.log(JSON.stringify(obj, null, 2));
  else console.log(humanFn(obj));
}

switch (cmd) {
  case 'hub': {
    const h = findHub();
    out(h, (x) =>
      [
        `pid        ${x.pid}${pidAlive(x.pid) ? '' : '  (已退出)'}`,
        `httpPort   ${x.httpPort}`,
        `httpsPort  ${x.httpsPort}`,
        `csrfToken  ${x.csrfToken}`,
        `lsVersion  ${x.lsVersion}`,
        `hubFile    ${x.hubFile}`,
        x.stale ? `⚠ 没有存活 LS 进程，可能已重启过` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    break;
  }

  case 'ask':
  case 'ask-pro':
  case 'ask-lite': {
    const model = flags.model || (cmd === 'ask-pro' ? 'pro' : cmd === 'ask-lite' ? 'flash_lite' : DEFAULT_MODEL);
    const prompt = pos.slice(1).join(' ');
    if (!prompt) die('用法：node agy-bridge.mjs ask "问题"');
    const args = ['new-conversation', `--model=${model}`];
    if (flags.title) args.push(`--title=${flags.title}`);
    args.push(prompt);
    const r = agentapi(args);
    const convId = r.newConversation.conversationId;
    const width = Number(flags.wait === undefined ? 180 : flags.wait);
    if (width === 0) {
      out({ conversationId: convId, prompt }, (x) => `会话已建：${x.conversationId}`);
      break;
    }
    const rep = waitForReply(convId, { timeoutMs: width * 1000, baseline: 0 });
    out(
      { conversationId: convId, model, prompt, reply: rep.text, step: rep.step, timeout: !!rep.timeout },
      (x) => x.reply,
    );
    break;
  }

  case 'send': {
    const convId = pos[1];
    const content = pos.slice(2).join(' ');
    if (!convId || !content) die('用法：node agy-bridge.mjs send <convId> "内容"');
    const before = readTranscript(convId).filter((r) => r.type === 'PLANNER_RESPONSE').length;
    agentapi(['send-message', convId, content]);
    const width = Number(flags.wait === undefined ? 180 : flags.wait);
    if (width === 0) {
      out({ conversationId: convId, sent: content }, () => `已发送到 ${convId}`);
      break;
    }
    const rep = waitForReply(convId, { timeoutMs: width * 1000, baseline: before });
    out(
      { conversationId: convId, sent: content, reply: rep.text, step: rep.step, timeout: !!rep.timeout },
      (x) => x.reply,
    );
    break;
  }

  case 'wait': {
    const convId = pos[1];
    if (!convId) die('用法：node agy-bridge.mjs wait <convId> [超时秒]');
    const sec = Number(pos[2] || 180);
    const rep = waitForReply(convId, { timeoutMs: sec * 1000, baseline: 0 });
    out({ conversationId: convId, reply: rep.text, step: rep.step }, (x) => x.reply);
    break;
  }

  case 'read': {
    const convId = pos[1];
    const n = Number(pos[2] || 10);
    if (!convId) die('用法：node agy-bridge.mjs read <convId> [N]');
    const rows = readTranscript(convId).slice(-n);
    out(rows, (rs) =>
      rs
        .map((r) => {
          const tag = r.type === 'PLANNER_RESPONSE' ? `🤖 ${r.model || ''}` : r.type === 'USER_INPUT' ? '👤' : `· ${r.type}`;
          const body = (r.content || '').replace(/<USER_REQUEST>|<\/USER_REQUEST>/g, '').trim();
          const cut = body.length > 1200 ? body.slice(0, 1200) + '…' : body;
          const meta = r.input_tokens ? `  [in ${r.input_tokens} / out ${r.output_tokens}]` : '';
          return `[${r.step_index}] ${tag}${meta}\n${cut}`;
        })
        .join('\n\n'),
    );
    break;
  }

  case 'meta': {
    const convId = pos[1];
    if (!convId) die('用法：node agy-bridge.mjs meta <convId>');
    const r = agentapi(['get-conversation-metadata', convId]);
    out(r, (x) => {
      const m = x.conversationMetadata?.metadata || {};
      return [
        `createdAt   ${m.createdAt}`,
        `rootId      ${m.rootConversationId}`,
        `parentId    ${m.parentConversationId || '(无)'}`,
        `workspaces  ${JSON.stringify(m.workspaceUris || [])}`,
        `agenticMode ${m.staticConfig?.codingAgent?.agenticMode}`,
        `googleMode  ${m.staticConfig?.codingAgent?.googleMode}`,
        `mcpServers  ${JSON.stringify(m.staticConfig?.launchedMcpServers || [])}`,
        `execPolicy  ${m.staticConfig?.commandExecutionPolicy}`,
        `planModel   ${m.staticConfig?.cascadeConfig?.plannerConfig?.planModel}`,
      ].join('\n');
    });
    break;
  }

  case 'list': {
    const n = Number(pos[1] || 15);
    if (!existsSync(BRAIN_DIR)) die(`找不到 brain 目录：${BRAIN_DIR}`);
    const all = readdirSync(BRAIN_DIR)
      .map((id) => {
        const tp = transcriptPath(id);
        if (!existsSync(tp)) return null;
        const st = statSync(tp);
        const rows = readTranscript(id);
        const firstUser = rows.find((r) => r.type === 'USER_INPUT');
        return {
          conversationId: id,
          mtime: st.mtimeMs,
          mtimeStr: new Date(st.mtimeMs).toISOString(),
          steps: rows.length,
          preview: (firstUser?.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, n);
    out(all, (xs) =>
      xs
        .map((x) => `${x.mtimeStr.slice(0, 16).replace('T', ' ')}  ${x.conversationId}  [${x.steps}步]  ${x.preview}`)
        .join('\n'),
    );
    break;
  }

  default:
    console.log(
      [
        'agy-bridge — DSH ⇄ Antigravity',
        '',
        '  hub                        当前 LS 连接信息',
        '  ask "问题"                 新会话（flash 模型）等回复',
        '  ask-pro / ask-lite         同上，pro / flash_lite 模型',
        '  send <convId> "内容"       续聊已有会话',
        '  wait <convId> [秒]         等该会话最新回复',
        '  read <convId> [N]          读最近 N 条 transcript',
        '  meta <convId>              会话元数据',
        '  list [N]                   最近会话列表',
        '',
        '通用选项：--json  --title=标题  --model=flash|pro|flash_lite  --wait=秒(0=不等)',
      ].join('\n'),
    );
    process.exit(cmd ? 1 : 0);
}
