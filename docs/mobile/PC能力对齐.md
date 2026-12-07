# 移动端向 PC 看齐：记忆 / 技能 / 规则 / MCP / 扩展

这一轮补的是"**能力面**"，不是界面美化。此前移动端只有对话、文件、终端，
PC 上那套「记忆 · 规则 · 技能 · MCP · 扩展」五件套在手机上要么完全没有，
要么只有提示词注入、没有入口。现在五项都有宿主实现 + 设置页 + 测试。

---

## 一、MCP（全新）

**此前移动端完全没有 MCP**——这是与 PC 差距最大的一块。

新建 `packages/mobile-host/src/mcpHost.ts`（822 行），与桌面**同一套 core 编解码**
（`McpFrameDecoder` / `bindMcpTools` / `uniqueToolName` / `sanitizeMcpEnv`），
传输层按手机的实际情况裁过：

| 项 | 桌面 | 手机 |
|---|---|---|
| stdio 传输 | `shell: needsShell`（Windows 上 npx 需要 cmd） | **`shell: false`**：手机没有 sh，用 shell 只会把失败信息变得更难懂 |
| 命令解析 | 直接用配置里的 command | `resolveMcpCommand`：node→内置运行时，bash→runtime 同级，**npx/uvx 抛可读错误**（没有包管理器） |
| HTTP 传输 | Streamable HTTP + SSE | 同（含 `mcp-session-id` 透传与 SSE 解析） |
| sampling | 可注入 sampler | **不实现**：静默 `-32601`。手机上反向请求模型要钱要网，假装支持比不支持更糟 |

工具命名 `mcp__<id>__<tool>`，冲突确定性加 `_N`；权限 fail-closed（只读工具按 read，
其余按 network，仍走沙箱与确认）；MCP 的 image content 转成 `ToolResult.images`
（单张 ≤3MB、最多 4 张），否则截图类工具的结果会被静默丢弃。

宿主另注册四个只读工具：`mcp_resources` / `mcp_read_resource` / `mcp_prompts` / `mcp_get_prompt`。

路由：`GET/POST /api/mcp`、`POST /api/mcp/remove|connect|disconnect`。

---

## 二、扩展（全新）

扩展在 PC 上是"独立子进程里的第三方代码"，移动端现在也是——**同一份
`extensionWorker.mjs`、同一套 v2 行分隔 JSON 协议**（`scripts/build-mobile.mjs`
会把它拷进 runtime，APK 里是 `assets/runtime/extensionWorker.mjs`）。

裁掉的是手机上没有意义的部分：市场 / 信任 / 撤销列表 / 签名校验 / 贡献点
（命令、主题、loop 在移动端 UI 里没有消费方）。

保留的主线只有一条：**扩展注册的工具走与本地工具完全相同的权限链**。
`resolveExtensionToolPermissions` 直接复用 core：manifest 未授权 → 工具不注册，
原因写进日志（不静默降级）。

启停状态持久化在 `<dataDir>/extensions-state.json`。这里踩了一个坑：
最初用"enabled 集合是否为空"判断"是否配置过"，于是**用户把所有扩展关掉后重启，
它们又全跑起来了**。现在用独立的 `initialized` 标志区分"没配置过"与"配置成全关"。

worker 脚本路径也是坑：APK 里 worker 与 `cli.js` 同目录、node 在 `bin/` 子目录，
开发时又是仓库源码路径。现在传 `"auto"`，由宿主按运行形态依次探测四种位置。

---

## 三、记忆页

记忆此前是"全自动写入、完全不可见"。一条错的记忆会持续影响每一轮
（记忆召回是提示词的一部分），用户既不敢信也不敢删。

新增 `pages/MemoryPage.tsx`：搜索（走语义召回）、手动添加（走同一套五闸/取代/合并）、
删除。API 用宿主已有的 `GET/POST/DELETE /api/memory`。

---

## 四、技能页 / 规则页

技能此前只有提示词注入、没有页面。新增 `pages/SkillsPage.tsx`：
列出 SKILL.md（名字 / 一句话 / 来源），点开看正文。**只读**——
技能是工作区文件，两端同时编辑同一个 md 只会互相覆盖，而且没有 diff 可看。

规则页 `pages/RulesPage.tsx` 显示 AGENTS.md 与**编译出的守卫数量**。
守卫数量是关键信息：只显示文本会让人以为"规则生效了"，而实际可能语法没被识别，
它只是提示词。守卫为 0 时页面会明确说明这一点。

顺带修了一个真 bug：规则文件候选里同时有 `AGENTS.md` 与 `agents.md`，
Windows/macOS 文件系统不区分大小写 → 同一个文件被读两遍，提示词里出现两份相同规则、
守卫被编译两次。现在按 realpath 去重（Windows 上 `realpathSync` 保留传入大小写，
所以还要再 `.toLowerCase()` 一次）。

---

## 五、会话上下文与时间戳

**时间戳**（用户明确要求）：`turnsOf` / `historyOf` 带 `turn/start` 的 `ts`，
经 `withWallClockPrefix` 变成模型可见的 `[YYYY-MM-DD HH:mm]` 前缀；
`/api/view.turns[]` 返回 `ts`，`mergeTurnsIntoProjection` 写进 `createdAt`，
`MessageCard.formatStamp` 渲染（今天只显示 `HH:mm`，跨天才加日期）。

**上下文窗口**：优先用"当前供应商模型"声明的 `contextWindow` / `maxOutputTokens`
（拉列表时已从上游读回来），而不是按模型名猜——否则 4M 上下文的模型会被按 128k 压缩。

**压缩阈值**：`getContextCompressRatio` 以前是"设置里有值才注入"，没值时 ChatService
用 0.75 兜底，看起来一样，但用户改了设置却不生效。现在一直注入
（`settings.compressRatio ?? 0.75`）。

---

## 六、token 优化

每轮固定开销集中在三处，都压过：

| 来源 | 之前 | 现在 |
|---|---|---|
| 记忆召回 | 最多 5 条、**无单条上限** | 5 条 + 单条 200 字截断 + 按前 24 字符去重 |
| 技能提示 | 2 条 × **正文前 600 字** | 只给名字 + ≤90 字描述，正文靠 `skill_read` |
| 压缩阈值 | 有设置才生效 | 一直生效 |

技能那一条最值钱：两条技能就是 1200 字，每轮都付这份钱，而用户九成时间只用到一条。

---

## 七、验证

- `pnpm -r typecheck` 9 包 0 错
- `vitest` **410 文件 / 3170 用例全绿**
- 新增测试：`tests/mobile-host/mcpHost.spec.ts`（6，含假 HTTP MCP 服务器
  握手→列工具→调用）、`extensionHost.spec.ts`（5，含**真 worker 子进程**跑最小扩展）、
  `promptBudget.spec.ts`（5）、`rulesView.spec.ts`（4）
- 真 Chromium 实测：设置页 11 个分区；技能页展开显示正文；规则页显示
  「1 条工具守卫」；扩展页显示「运行中 / 工具 ext__demo__now / 停止」；
  `/api/mcp`、`/api/rules`、`/api/extensions` 均返回真实数据
- APK 内确认含 `assets/runtime/extensionWorker.mjs`

## 八、包

versionCode 17，versionName 0.0.2（覆盖安装即可）。

| 设备 | sha256 |
|---|---|
| arm64（真机） | `f1b65967…f945337` |
| x86_64（模拟器） | `c18aaa65…c2695af` |
