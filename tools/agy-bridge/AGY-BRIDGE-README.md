# DSH ↔ Antigravity 双向桥

三个零依赖 Node ESM 文件，都在本目录。

## 1. 破甲结论

**Antigravity 侧不需要破甲。** 它的权限模型本来就是全开的：

`<用户目录>\.gemini\config\config.json` → `userSettings`：

| 键 | 值 | 含义 |
|---|---|---|
| `permissionPreset` | `AGENT_PERMISSION_PRESET_TURBO` | 最高档，工具不打断 |
| `autoExecutionPolicy` | `CASCADE_COMMANDS_AUTO_EXECUTION_EAGER` | 命令直接跑 |
| `enableTerminalSandbox` | `false` | 终端沙箱关 |
| `nonWorkspaceFileAccessPolicy` | `AGENT_SETTING_POLICY_ALLOW` | 工作区外文件读写放行 |
| `remoteControlEnabled` | `true` | 远程控制开 |

实测佐证：往 `<用户目录>\Desktop\` 写文件成功、`curl` 出公网 IP 成功，均无确认弹窗。

## 2. 当前唯一可用模型

账号级 429，与代理节点无关（德国/美国洛杉矶都 429）。

| 模型 | 状态 |
|---|---|
| `claude-sonnet-4-6` | **可用** |
| `claude-opus-4-6` / `claude-sonnet-5-5` / `claude-opus-5-5` | 429 |
| `flash` / `pro` / `gemini-3.1-pro` / `gemini-3.8-flash-high` / `gemini-4-argon` / `gemini-4-carbon` | 429 |

成功症状：`brain/<convId>/.system_generated/logs/transcript.jsonl` 出现 `PLANNER_RESPONSE/DONE`。
429 症状：只有 `USER_INPUT/DONE`，或 `ERROR_MESSAGE`。

默认模型已改为 `claude-sonnet-4-6`，可用环境变量 `AGY_MODEL` 覆盖。额度恢复后改回 `flash` 即可。

## 3. 产物

### `agy-bridge.mjs` — DSH → Antigravity

读 `~/.gemini/antigravity/daemon/hub_*.json`（按 mtime + `process.kill(pid,0)` 存活双条件），
拿 `httpPort` / `csrfToken`，调 `language_server.exe agentapi`。

```powershell
node agy-bridge.mjs hub                     # 当前 LS 的端口/token（JSON）
node agy-bridge.mjs ask --wait=120 "问题"    # 新会话 + 等回复
node agy-bridge.mjs ask --model=pro "问题"   # 指定模型
node agy-bridge.mjs send <convId> "续聊" --wait=0
node agy-bridge.mjs wait <convId> 120        # 等已有会话的回复
node agy-bridge.mjs read <convId> 20         # 读 transcript
node agy-bridge.mjs list 10                  # 列最近会话
```

- `ask` 默认等 180 秒，`--wait=0` 只建会话不等。
- `--json` 出结构化结果。
- `ANTIGRAVITY_LS_ADDRESS` 必须是 `http://127.0.0.1:<httpPort>`，用 httpsPort 会 `error reading server preface`。

### `dsh-mcp.mjs` — Antigravity → DSH（MCP stdio server）

已注册在 `<用户目录>\.gemini\config\mcp_config.json` 的 `dsh-bridge`（原文件备份为 `mcp_config.json.bak-before-dsh-bridge`）。

四个工具：

| 工具 | 作用 |
|---|---|
| `dsh_run{command,workdir?,timeoutMs?}` | PowerShell 执行，返回 `{exitCode,stdout,stderr}` |
| `dsh_read{path,offset?,limit?}` | 带行号读文件 |
| `dsh_write{path,content,append?}` | 写文件，自动建目录 |
| `dsh_agy{prompt,model?,waitSeconds?}` | 反向调 agy-bridge 开嵌套会话 |

**端到端已验证**：让 Antigravity 调 `dsh_run{command:"node -v"}` → 返回 `{"exitCode":0,"stdout":"v26.13.0\r\n"}`；
调 `dsh_agy{prompt:"回答两个字：通气"}` → 返回 `{"reply":"通气"}`。

改了 `dsh-mcp.mjs` 之后必须**重启 Antigravity** 才会重读（它是常驻进程）。

### `cdp.mjs` — 直接操作 Antigravity 界面

端口从 `<用户目录>\AppData\Roaming\Antigravity\DevToolsActivePort` 读（首行端口，次行 `/devtools/browser/<uuid>`）。
这个文件只在运行中存在。

```powershell
node cdp.mjs targets              # 列 target
node cdp.mjs text 4000            # 读主页面正文
node cdp.mjs clicktext "新建会话"  # 按可见文字点击
node cdp.mjs eval "location.href" # 页面内求值（async 包裹）
node cdp.mjs shot out.png         # 截图
```

## 4. 启动要诀

`taskkill /F` 杀掉后残留的 job object 会让新进程跟着退出。用这个脱离 job object：

```powershell
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine = 'wscript.exe "<用户目录>\.proxy2\antigravity\start-agy.vbs"'
}
```

起来后应有 13 个 `Antigravity.exe` + 1 个 `language_server.exe`。
hub 端口每次重启都变，`node agy-bridge.mjs hub` 会自动抓活的。
