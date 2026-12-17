# 接入外部 CLI（Claude Code / Codex / OpenCode / Hermes / Gemini）

Loopsoar 不重造这些 CLI，而是**把它们当成另一种智能体**：对话界面不变，底下换成它们的子进程。
它们的工具、订阅、权限模型都留在自己进程里；Loopsoar 只负责界面、事件流与会话簿记。

## 怎么接（三条路，都不需要填表）

| 场景 | 做法 |
|---|---|
| 预设里的六家（claude/codex/opencode/hermes/gemini） | 设置 → 智能体 → 点 **一键接入**（建档案 + 设为当前执行者，一步完成） |
| 探测不到的 CLI（aider / goose / 自写脚本 / npx） | 同一张卡片的 **「用命令接入」** 输入框，粘你平时敲的命令 |
| 只想快速试一下 | 模型菜单底部 **「＋ 接入本机 CLI」**，打启动名（`claude` / `hermes`）回车 |

「用命令接入」只做 **argv 切分**，绝不交给 shell 执行；PATH 名会解析成绝对路径再落档
（以后改 PATH 也不会失效）。自定义命令保留 `{prompt}` 的位置，没写就补在最末。

## 传输层：ACP 优先

**这是「思考历程 / 工具进度 / 逐字流」能不能出来的分水岭。**

| CLI | 传输 | 命令 | 得到什么 |
|---|---|---|---|
| OpenCode | **ACP** | `opencode acp` | 思考逐片、工具带状态与结果、正文逐字 |
| Hermes | **ACP** | `hermes acp --accept-hooks` | 同上 |
| Claude Code | stream-json | `--output-format stream-json --include-partial-messages` | 正文/思考增量、结构化工具 |
| Codex / Gemini / 自定义 | 文本 | 各家命令 | 正文（整段或流式，取决于它自己） |

ACP 是 JSON-RPC over stdio 的协议标准（不是某家私有格式），两家用的是同一套
`session/update` 通知：`agent_thought_chunk` / `agent_message_chunk` / `tool_call(_update)`。

**常驻**：接入过的 ACP CLI 会在启动 1.5s 后预热（进程 + 握手 + 探测会话），
之后打开模型菜单、读档位都是毫秒级；空闲 30 分钟回收。
`LOOPSOAR_ACP=0` 可强制回退文本模式（排障用）。

### 文本模式的补偿

有的 CLI 内部缓冲到结束才吐正文（实测 opencode `run --format json`：451 字一个包）。
这种「只有一整块」的回答会按打字机节奏回放（总时长封顶 1200ms）——
内容一字不改，只是把「一次性出现」摊成逐字。CLI 真流式时不做任何处理。

## 支持范围与调用形状

| CLI | 调用 | 解析 | 续接 |
|---|---|---|---|
| Claude Code | `claude -p <prompt> --output-format stream-json --verbose --include-partial-messages` | stream-json 事件 | `--resume <id>` |
| Codex CLI | `codex exec <prompt> --json` | `msg` 事件包 | `codex exec resume <id>` |
| OpenCode | `opencode acp`（ACP）／`run --format json`（回退） | ACP 事件／part 事件 | ACP 会话 id |
| Hermes Agent | `hermes acp --accept-hooks`（ACP）／`-z`（回退） | ACP 事件／纯文本 | ACP 会话 id |
| Gemini CLI | `gemini -p <prompt> --output-format json` | 单块 JSON | — |
| 自定义 | 你的模板，`{prompt}` `{model}` `{cwd}` `{session}` 占位 | 纯文本 / 常见 JSON 字段 | — |

提示词一律作为**独立 argv 元素**传入，不拼 shell 字符串——用户消息里的引号/反引号不会变成命令注入。
Windows 上 `.cmd` 包装会经由 `cmd.exe /d /s /c` 启动（Node 不允许直接 spawn 批处理）。

## 事件映射

外部 CLI 的输出被归一成 Loopsoar 已有的流事件，渲染层零改动：

| 外部事件 | Loopsoar |
|---|---|
| 正文增量 | `chat:stream:chunk` |
| 思考/推理 | `chat:stream:reasoning` |
| 工具调用 | `chat:stream:tool_start`（只展示，工具在 CLI 进程内执行） |
| 出错 | `chat:stream:error` |
| 结束 | `chat:stream:done` |

停止按钮会 abort 控制器 → runner 杀整棵进程树（Windows 用 `taskkill /T /F`）。

## 会话续接

外部 CLI 自己的 session id 存在 `<dataDir>/external-sessions.json`（Loopsoar 会话 id → 外部 id）。
所以重启之后接着聊，它仍然记得上下文。写失败只影响续接，不阻断对话。

## 边界（有意为之）

- **不参与 Loopsoar 的沙箱与工具白名单**：工具在外部 CLI 里跑，套我们的沙箱只会给出错误的安全感；
- **不注入 Loopsoar 的记忆/技能/器魂**：那些是我们自己的提示词结构，塞进别人的 CLI 会互相打架；
- **权限确认不外溢**：外部 CLI 自己的确认由它自己在终端/它自己的 UI 里处理。

## 排错

| 现象 | 原因 / 处理 |
|---|---|
| 显示「未检测到」 | PATH 里没有；装上后点「重新检测」，或手填绝对路径 |
| 一轮就报错退出 | 该 CLI 自身未登录 / 模型不可用；在终端里直接跑一次看它的报错 |
| 装了但报 ENOENT | Windows 的 `.cmd` 需要绝对路径；用探测出来的路径填进去 |
| 模型列表为空 | 该 CLI 既不支持 ACP 也不认常见列模型命令；在智能体表单里手填模型名 |
| 只有「默认模型」一项 | 同上（文本模式且无 `models` 子命令） |

## 模型池：只装它自己的 provider

ACP 的 `configOptions.model` 返回的是**该 CLI 里所有已认证 provider** 的合集，不是它自己的模型。
实测本机 opencode：395 条 = opencode 13 + openrouter 340 + opencode-go 31 + sensenova 6 + agnes 3 + deepseek 2。

所以壳层用 `filterOwnModels` 按 id 前缀过滤：**opencode 只显示它自己的 13 个**
（与官方桌面应用一致）；Hermes 不过滤（它的 211 条本来就来自它自己配置的 portal）。

## 免费判定：以官方定价为准

数据来源是 CLI 自己缓存的 models.dev 快照（`~/.cache/opencode/models.json`、
`~/AppData/Local/hermes/models_dev_cache.json`），**不是看名字猜**。

判定顺序：官方目录里有这条 → 以 `cost.input === 0 && cost.output === 0` 为准；
没有 → 才退回名字判定（`-free` / `Free` / `(FREE)` / `免费`，`freemium` 不算）。

实测差异：opencode 的 395 条里，只看名字会标出 26 个免费，按官方定价是 36 个 ——
`big-pickle`、`sensenova/deepseek-v4-pro` 这类名字不带 free 但官方定价为 0 的会被名字法漏掉。
