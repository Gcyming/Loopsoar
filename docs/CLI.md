# Loopsoar 外部 CLI（loopsoar-agent）

与桌面端**共用同一份配置**的命令行客户端。它不是「打印配置的小工具」，而是同一个控制面的另一种入口：
`loopsoar-agent` 无参即进入交互对话，其余子命令围绕同一份状态工作。

## 安装/运行

```bash
pnpm -C packages/agent-cli build
node packages/agent-cli/dist/main.js --help      # 或 pnpm -C packages/agent-cli start
```

打包后 bin 名是 `loopsoar-agent`（见 `packages/agent-cli/package.json` 的 `bin`）。

## 命令

| 命令 | 作用 |
|---|---|
| `loopsoar-agent` | 交互式对话（REPL）：`/quit` `/new` `/agent <id>` `/history` |
| `loopsoar-agent run <任务>` | 一次性执行；`run -` 从 stdin 读（管道友好） |
| `loopsoar-agent doctor` | 自检：数据目录 / 模型服务 / 密钥 / 智能体 / 规则 / 运行时 |
| `loopsoar-agent agents list` | 列出全部智能体（标默认 / 内置 / CLI 可见 / 有定制提示词） |
| `loopsoar-agent agents show <id>` | 查看单份档案（含角色提示词） |
| `loopsoar-agent agents use <id>` | 写桌面偏好 `preferences.agentId`（下次桌面启动生效） |
| `loopsoar-agent serve` | stdio JSON-RPC 2.0（编辑器插件/脚本反向调用） |

## 选项

`--agent <id>` · `--workspace <dir>` · `--data-dir <dir>` · `--mode build|plan` ·
`--max-rounds <n>` · `--session <id>` · `--json` · `--show-reasoning` · `--quiet` · `--no-color`

## 环境变量

| 变量 | 作用 |
|---|---|
| `LOOPSOAR_API_KEY` | 模型密钥（必填；桌面存在系统密钥库里的密钥，CLI **不解密**） |
| `LOOPSOAR_DATA_DIR` | 与桌面共用同一份数据目录 |
| `LOOPSOAR_WORKSPACE` | 工作区根（默认当前目录） |
| `LOOPSOAR_AGENT` | 默认智能体 id |

## 输出契约

- **人类模式**：正文 → stdout（`run "..." > answer.md` 拿到的是干净答案），工具/进度 → stderr；
- **`--json`**：每行一条 NDJSON，`jq -c` 可直接消费；
- **退出码**：`0` 成功 / `1` 任务失败 / `2` 用法错误 / `3` 配置缺失。

机器遥测类 `progress`（器魂判定、上下文占用 JSON）在两种模式下都不会刷屏。

## serve 帧协议

stdin/stdout **行分隔 JSON**，与仓库 `scriptLoopHost` / `mcpHost` 同源。

```json
{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","id":2,"method":"chat.send","params":{"message":"你好"}}
{"jsonrpc":"2.0","id":3,"method":"agent.use","params":{"id":"reviewer"}}
{"jsonrpc":"2.0","id":4,"method":"agent.prompt","params":{"id":"reviewer"}}
{"jsonrpc":"2.0","id":5,"method":"chat.new"}
```

`chat.send` 过程事件以 notification `chat.event` 推送，最后回 `result`。
**stdin EOF 不会立刻退出**：等在飞请求结算完才关进程（否则管道调用收不到 result）。

## 与桌面的关系

- 智能体档案：`<dataDir>/agents/<id>.json`（`core/agentProfile.ts` 原子写，两端共用）；
- 供应商：`<configDir>/providers.json`（读 activeId 指向的条目；兼容旧版 `provider.json`）；
- 规则：工作区 `AGENTS.md`，缺失时回退 `CLAUDE.md`；
- 会话：CLI 自己的临时会话落在 `<dataDir>/cli-sessions/`，不污染桌面会话列表；
- 权限：终端没有确认弹窗，敏感步骤直接拒绝（对齐桌面「定时任务」语义），绝不静默挂起。
