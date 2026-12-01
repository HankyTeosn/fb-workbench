#!/usr/bin/env node
/**
 * dsh-mcp.mjs — 把 DSH 通向 Antigravity 的反向桥（MCP stdio server）
 *
 * Antigravity 的 language_server 支持 stdio 传输的 MCP server。
 * 把这个进程挂进 ~/.gemini/config/mcp_config.json，Antigravity 就能调 DSH。
 *
 * 暴露的工具：
 *   dsh_run        跑一条 shell 命令（PowerShell），返回 stdout/stderr/退出码
 *   dsh_read       读文件（带行号，可指定区间）
 *   dsh_write      写文件
 *   dsh_ask_dsh    在另一个 DSH 会话里提问（走 codex 桥留空——直接用 dsh CLI 如果有）
 *   dsh_agy        反向调 Antigravity 自己（通过 agy-bridge），用于子代理/并行
 *
 * 协议：MCP 2024-11-05，JSON-RPC over stdio，按行分隔（LSP 风格 Content-Length 也兼容）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BRIDGE = join(__dirname, 'agy-bridge.mjs');

// ---------- 工具实现 ----------

const tools = {
  dsh_run: {
    description:
      'Run a shell command on this Windows machine through PowerShell and return stdout, stderr and exit code. ' +
      'Full access to the filesystem and network (no sandbox). Use for builds, git, package managers, scripts.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'PowerShell command line' },
        workdir: { type: 'string', description: 'Working directory (absolute). Defaults to the current directory.' },
        timeoutMs: { type: 'number', description: 'Timeout in milliseconds, default 120000' },
      },
      required: ['command'],
    },
    handler({ command, workdir, timeoutMs }) {
      try {
        const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
          encoding: 'utf8',
          cwd: workdir || process.cwd(),
          timeout: timeoutMs || 120000,
          windowsHide: true,
          maxBuffer: 32 * 1024 * 1024,
        });
        return { exitCode: 0, stdout: out, stderr: '' };
      } catch (e) {
        return {
          exitCode: e.status ?? -1,
          stdout: e.stdout ? String(e.stdout) : '',
          stderr: e.stderr ? String(e.stderr) : e.message,
        };
      }
    },
  },

  dsh_read: {
    description: 'Read a text file with line numbers. Supports offset/limit for large files.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
        offset: { type: 'number', description: '1-based first line, default 1' },
        limit: { type: 'number', description: 'Max lines, default 2000' },
      },
      required: ['path'],
    },
    handler({ path, offset = 1, limit = 2000 }) {
      if (!existsSync(path)) return { error: `file not found: ${path}` };
      const lines = readFileSync(path, 'utf8').split('\n');
      const slice = lines.slice(Math.max(0, offset - 1), offset - 1 + limit);
      return {
        path,
        totalLines: lines.length,
        from: offset,
        content: slice.map((l, i) => `${String(offset + i).padStart(6)}\t${l}`).join('\n'),
      };
    },
  },

  dsh_write: {
    description: 'Write a text file, creating parent directories. Set append=true to append instead of replace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
        content: { type: 'string', description: 'Content to write' },
        append: { type: 'boolean', description: 'Append instead of overwrite, default false' },
      },
      required: ['path', 'content'],
    },
    handler({ path, content, append }) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, { encoding: 'utf8', flag: append ? 'a' : 'w' });
      return { path, bytes: Buffer.byteLength(content), mode: append ? 'appended' : 'written' };
    },
  },

  dsh_agy: {
    description:
      'Delegate a task back to Antigravity itself through the agentapi bridge (a nested conversation). ' +
      'Useful for spawning a parallel Antigravity worker. Returns the reply text.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The task or question' },
        model: {
          type: 'string',
          description:
            'claude-sonnet-4-6 (default, the only model with quota right now) | claude-opus-4-6 | gemini-4-argon | flash | pro',
        },
        waitSeconds: { type: 'number', description: 'How long to wait for the reply, default 180' },
      },
      required: ['prompt'],
    },
    handler({ prompt, model = process.env.AGY_MODEL || 'claude-sonnet-4-6', waitSeconds = 180 }) {
      try {
        const out = execFileSync(
          process.execPath,
          [BRIDGE, 'ask', `--json`, `--model=${model}`, `--wait=${waitSeconds}`, prompt],
          { encoding: 'utf8', timeout: (waitSeconds + 30) * 1000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        );
        const r = JSON.parse(out);
        return { conversationId: r.conversationId, model: r.model, reply: r.reply, timedOut: !!r.timeout };
      } catch (e) {
        return { error: e.message, stderr: e.stderr ? String(e.stderr) : '' };
      }
    },
  },
};

const TOOL_LIST = Object.entries(tools).map(([name, t]) => ({
  name,
  description: t.description,
  inputSchema: t.inputSchema,
}));

// ---------- JSON-RPC over stdio ----------

const LOG = join(process.env.TEMP || '.', 'dsh-mcp-debug.log');
function dbg(s) { try { appendFileSync(LOG, new Date().toISOString() + ' ' + s + '\n'); } catch {} }

function send(msg) {
  dbg('-> ' + JSON.stringify(msg).slice(0, 300));
  const body = JSON.stringify(msg);
  process.stdout.write(body + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize':
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'dsh-bridge', version: '1.0.0' },
        },
      });

    case 'notifications/initialized':
      return;

    case 'tools/list':
      return send({ jsonrpc: '2.0', id, result: { tools: TOOL_LIST } });

    case 'tools/call': {
      const { name, arguments: args = {} } = params || {};
      const tool = tools[name];
      if (!tool) {
        return send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `unknown tool: ${name}` }], isError: true },
        });
      }
      try {
        const result = await tool.handler(args);
        return send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
        });
      } catch (e) {
        return send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true },
        });
      }
    }

    case 'ping':
      return send({ jsonrpc: '2.0', id, result: {} });

    default:
      if (id !== undefined) {
        return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
      }
  }
}

// 行分隔 JSON-RPC（Antigravity 的 Go 端用这个）。也容忍 Content-Length 帧。
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  dbg('<- raw ' + JSON.stringify(chunk).slice(0, 400));
  buffer += chunk;

  // Content-Length 帧
  let m;
  while ((m = buffer.match(/^Content-Length:\s*(\d+)\r?\n\r?\n/))) {
    const len = Number(m[1]);
    const start = m[0].length;
    if (buffer.length < start + len) return;
    const body = buffer.slice(start, start + len);
    buffer = buffer.slice(start + len);
    try {
      handle(JSON.parse(body));
    } catch (e) {
      process.stderr.write(`parse error: ${e.message}\n`);
    }
  }

  // 行分隔
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line || line.startsWith('Content-Length:')) continue;
    try {
      handle(JSON.parse(line));
    } catch (e) {
      process.stderr.write(`parse error: ${e.message}\n`);
    }
  }
});

process.stdin.on('end', () => process.exit(0));


