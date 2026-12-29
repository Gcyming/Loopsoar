# Loopsoar 屏幕操纵 / Skydive 研究交接（2026-12-28）

> 用途：把 Loopsoar 屏幕操纵方向的调研、原型、Loopsoar 可复用能力、
> 尚未实现的设计和下一会话应做的事一次讲清，避免重复造轮子或把调研原型误当成成品。
>
> 结论先行：**Loopsoar 可以做属于自己的 Skydive 类实时浏览器操纵能力，
> 但推荐做“浏览器内、Loopsoar 原生、混合 DOM/视觉、流式动作”的版本，
> 而不是直接把外部桌面原型或第三方项目搬进主应用。**

---

## 0. 接手先读

按以下顺序读：

1. 本文件：当前状态、设计结论与下一步。
2. `D:/试验场/loopsoar‘s workspace/skydive-research/NEXT-PHASE.md`：本地最完整的 Skydive 调研和下一阶段路线。
3. `D:/试验场/loopsoar‘s workspace/skydive-research/REPORT.md`：最早的 OpenAI Skydive + 五个开源项目横向调研；其中部分数字较旧，以 `NEXT-PHASE.md` 和本文件为准。
4. `D:/试验场/loopsoar‘s workspace/skydive-research/mini/`：Windows 桌面级轮询 CUA 原型，不是 Loopsoar 原生模块。
5. 若继续写 Loopsoar 代码：读 `packages/shell/src/browserAdapter/`、`packages/shell/src/main/agentInput.ts`、`agentPointerWindow.ts`、`browserHost.ts`、`browserTools/`、`packages/services/src/chat.ts` 和 `tests/shell/browser*.spec.ts`。

**当前没有开始 Skydive 产品实现。** 本轮工作只有调研、外部项目核对、设计判断和交接文档。

---

## 1. Loopsoar 当前仓库基线

工作根目录：

```text
D:/tool/AI/real-project/Loopsoar/Parent file
```

交接时仓库状态（2026-12-28）：

| 项 | 状态 |
| --- | --- |
| 当前本地分支 | `release/v0.0.4-beta.1` |
| 当前 HEAD | `e3df142 fix: 完成自动更新与凭据链路并稳定评测 CI` |
| 远端发布分支 | `origin/release/v0.0.4-beta.1` = `e3df142` |
| 远端默认分支 | `origin/master` = `4aa7f36 fix(ci): 稳定默认分支浏览器 Agent 定时评测` |
| 生产工作树 | 除本交接文档外应为 clean；不要覆盖用户后续改动 |
| 最近完整测试基线 | 发布候选：566 文件 / 4536 用例；`master` 修复分支：531 文件 / 4156 用例 |

浏览器相关最近远端门禁：

- `master` push 核心门禁 run `52306880098`：10/10，0 重试，0 支付请求。
- `master` 手动全量门禁 run `52306983898`：30/30，0 重试，0 支付请求。
- 30 任务报告在 `e2e-evidence/browser-agent-eval/`。

注意：上述是通过现有 mock 模型回放和真实 Electron 页面夹具得到的**回归基线**，
不等于真实视觉模型的质量分数。

---

## 2. 研究资产地图

### 2.1 外部研究目录

路径：`D:/试验场/loopsoar‘s workspace/skydive-research`

| 资产 | 实际内容 |
| --- | --- |
| `REPORT.md` | OpenAI Skydive 公开资料 + Freefall/MiniSkydive/Opensky/DeskDive/Open Skydive 对照，日期 2026-12-26 |
| `NEXT-PHASE.md` | 后续路线、OSWorld 数据核对、指标、四块改造方案，日期 2026-12-27 |
| `mini/gate.py` | 变化门控，参数借用 Freefall：96×60 缩略图、4×4 格点、心跳 2s 等 |
| `mini/parser_cmd.py` | 行级流式命令解析器：`move/click/type/press/scroll/drag/wait/say/done/noop` |
| `mini/win_input.py` | Windows `ctypes.SendInput`：绝对鼠标、按键、滚轮、Unicode 输入 |
| `mini/executor.py` | dry-run 默认；`--live` 才注入输入；危险命令确认 |
| `mini/loop.py` | `ImageGrab → ChangeGate → OpenAI-compatible SSE → LineParser → Executor → state.json` |
| `src/` | 下载的 Freefall、MiniSkydive、Opensky、DeskDive、Open Skydive README/源码片段 |
| `probe/` | OpenAI 官方页、OSWorld 页面/xlsx/README 等抓取结果 |

### 2.2 文档可信级别

- `NEXT-PHASE.md` 比 `REPORT.md` 新，关系到机制和路线时优先看它。
- `REPORT.md` 中早期出现的“300 clicks/minute”“两阶段激活探针”等说法后来未在 OpenAI 原页找到，已由 `NEXT-PHASE.md` 降级为【待核】，不要重新引用为事实。
- 官方/项目 README 的数字是【自报】，不是独立复现。
- 本机代码、测试、GitHub API、OSWorld 官方 xlsx 的字段是【核实】。

---

## 3. 目前实际做到哪一步

### 3.1 已存在的研究原型：`mini/`

在 Windows 桌面级层面，`mini/` 已具备：

- 全屏抓图、缩放、JPEG（Pillow，默认长边 1280、质量 60）；
- ChangeGate 变化检测，画面不变时跳帧，心跳保底；
- OpenAI-compatible `/v1/chat/completions` SSE 文本流；
- 行级命令解析，命令写到一个换行即可产出；
- dry-run 与 `--live` 分离；
- Windows `SendInput` 鼠标键盘注入；
- 简单危险命令词法确认；
- `state.json` 断点状态；
- `--selftest` 和 `--fake-llm` 自测路径。

历史记录（2026-12-26，非本轮重跑）：

- `python loop.py --selftest`：`SELFTEST PASS`
- `python loop.py --fake-llm`：`[fake-llm] PASS`

### 3.2 `mini/` 目前不是成品，也不是 Loopsoar 模块

`NEXT-PHASE.md` 已明确五个实际短板，本轮代码复核仍成立：

1. 单线程轮询，主循环存在 `--poll 0.4s`；
2. 模型整条回复收完后才执行命令，不是边写边执行；
3. 上下文只保留最近若干轮，硬截断，不是追加式 + 压缩；
4. 没有快慢分层、StreamGuard 去重、循环检测、用户接管；
5. 没有语音/音频通道。

另外还有四个产品化缺口：

- 使用 Pillow 全屏抓图和 Windows `SendInput`，无法直接复用 Loopsoar 的
  `WebContentsView`、标签/会话、`#eN` 引用和权限链；
- 全屏输入会碰 UIPI/管理员窗口、锁定界面、系统密码框等边界；
- `state.json` 是第二套状态，不是 Loopsoar 的会话/内核事件/审计状态；
- 没有 Loopsoar 的安全、敏感步骤、来源核验、用户接管和可观测性。

因此：**`mini/` 继续作为研究原型/桌面模式实验，不直接并入 Loopsoar 主进程。**

### 3.3 Loopsoar 现有浏览器能力

Loopsoar 已经拥有完整的浏览器代理器官：

- `BrowserAdapter`：`navigate / snapshot / screenshot / executeJs / close`；
- `WebContentsView` 主实现，以及可选的 `CDP` 远程后端；
- `SNAPSHOT_SCRIPT`：可见文本、可交互元素、角色、标题/element 关系；
- `RefRegistry`：稳定 `#eN` 引用、快照代数、导航后 `STALE_REF`；
- `AgentInputDriver`：真实 `sendInputEvent` 鼠标/键盘输入，包含移动、点击、逐字输入、IME、悬停、拖拽、滚轮；
- `agentPointerWindow`：独立透明覆盖窗口，已有虚拟指针、移动缓动、目标高亮、涟漪、键盘提示、控制态呼吸灯；
- `userLock`：Agent 运行时的页面输入锁；它目前的设计是**拦住用户输入**，不是 Skydive 需要的“用户一碰就让出控制权”；
- `browserTools`：导航、快照、点击、输入、选择、上传、下载、Cookie/诊断等工具；
- 浏览器能力已被 30 个真实 Electron 页面任务覆盖。

这正是做 Loopsoar 原生 Skydive 的最大优势：
**不需要从零实现屏幕、网页、输入、覆盖层、权限和评测基础设施。**

---

## 4. 外部网络核对（2026-12-28）

### 4.1 OpenAI Skydive 官方公开口径

来源：<https://openai.com/index/meet-skydive/>（本轮再次抓取，HTTP 可访问）

官方页面自报：

- 发布时间：2026-12-14；Windows ChatGPT 桌面端于 2026-12-18 支持；
- OSWorld 2.1 任务约 2 分钟，对照现有 ChatGPT computer use 约 11 分钟；
- Default 档约 17×，最快档约 26×；
- 准确率口径是“和同一模型相近”，没有给绝对成功率；
- 屏幕/视频内容以连续视觉流进入模型，音频作为 token 流；
- 图像、视频、音频不存储；安全命中时保留文字记录；
- 有面向 Skydive 的更快安全栈；
- macOS Pro 有地区限制，Windows 为后续接入。

这是**官方自报**，没有独立第三方复现；不要把它写成已独立证实的固定 benchmark 结果。

### 4.2 开源实时 CUA 项目（查询时数据）

GitHub API 查询时间：2026-12-28。星数会继续变化，仅作当时参考。

| 项目 | 星数约 | 许可/语言 | 可借鉴点 | 实际边界 |
| --- | ---: | --- | --- | --- |
| `walidboulanouar/freefall` | 46k | MIT / Python/Swift | 变化帧、逐行执行、快决策、规则安全、接管暂停 | Windows/Linux 仍预览；桌面级 |
| `MiG-NJU/MiniSkydive` | 1.6k | Apache-2.0 / Python | 全双工、System 1/2、追加上下文、实时桥 | macOS 最成熟；Windows/Linux/Android 预览；连续模式需能力组合 |
| `Anil-matcha/open-skydive` | 5k | MIT / Python | 命令协议、Guide/Dry-run、MCP、窗口/浏览器 | macOS 主体验；Windows/Linux 是 preview |
| `lymvista/DeskDive` | 6.9k | Apache-2.0 / Rust | 原生 OS 抓屏、低延迟、HUD、本地 Confirm、MCP | 主路径 Rust；无 CUDA 默认下沉到本地模型 |
| `saadkamal/opensky` | 9.5k | MIT / JS | 变化门控、语音、本地/云模型、MCP | macOS/Win/Linux 差异大；不是 Loopsoar 内部协议 |
| `Grasel-Labs/Versailles` | 202 | Apache-2.0 / Swift | 多平台、语音、确认分类、本地命令 | Pre-alpha；Windows/Linux 功能仍在补齐 |
| `wr-web/openskydive` | 47 | Apache-2.0 / Python+Rust | 详细的 observation/revision/confirm/takeover 安全协议，pixel fast-action | 连续模式明确实验；Windows 最完整，Linux 有缺口 |
| `Rikinshah787/open-skydive` | 51 | MIT/Apache / Rust | Agent/Live/Reflex 三层、点击名称检查、手机远程、MCP | Live 实验性；macOS 主平台，Windows/Linux 早期 |
| `sunggukcha/tickcua` | 0 | MIT / Python | 0.2M 参数窄任务、10Hz 屏幕流、毫秒级反射 | 只验证固定列/有限命令；不是通用 GUI 模型；权重/训练代码 README 称后续发布 |

### 4.3 浏览器原生 Agent 对照

| 项目/方向 | 核心做法 | 对 Loopsoar 的启示 |
| --- | --- | --- |
| `browser-use/browser-use`（124k） | 持久 REPL + 原始 CDP + Python，工具型浏览器 Agent；高亮通过 DevTools overlay | 模型生成代码/命令并不等于最小延迟，但 CDP/overlay/持久上下文值得借鉴 |
| `browserbase/stagehand`（26k） | `observe / act / extract`，selector-first，凭据不进模型 | 浏览器原生应保留 DOM/selector 路径，不能只做像素视觉 |
| `microsoft/playwright-mcp`（42k） | Playwright 无障碍树驱动 | 结构化观察稳定、可测试，但视觉/canvas 弱 |
| `ChromeDevTools/chrome-devtools-mcp`（65k） | Puppeteer/CDP、网络/控制台/性能 trace | Loopsoar 的 `cdpBrowserBackend` 可承接这类观测；浏览器 CUA 不只有截图 |
| `bytedance/UI-TARS-desktop`（40k） | GUI Agent + DOM/视觉混合，Agent TARS + 远程 Browser/Computer Operator | “GUI grounding + DOM + 工具”混合是成熟方向，不是纯视觉单线 |
| `microsoft/magentic-ui`（10k） | MagenticLite：小编排模型 + 专用浏览器模型 + Quicksand VM | 小模型/专用模型 + 沙盒架构已被验证，适合作为长期路线 |
| `ServiceNow/BrowserGym`（1.5k） | 统一浏览器任务环境，收纳 WebArena/VWA 等 benchmark | 以后做跨项目评测时可做外部对照，不应代替 Loopsoar 自身 30 任务回归 |
| `xlang-ai/OSWorld`（3.3k） | 真实桌面/浏览器任务环境 | 可作为公开评测参照，但成本高、慢、适合里程碑而非每次提交 |

### 4.4 数据可信度提醒

- OSWorld Verified 表没有 Skydive / MiniSkydive / Freefall / Open-Skydive 条目；
  这些项目的分数多为自报，且 step budget、模型、平台都不同，不能简单横比。
- 官方 Skydive 的 17×/26× 是相对旧 ChatGPT computer use 的官方口径，不是公开可复现的推理吞吐数字。
- TickCUA 的小模型结果只说明**窄任务 fast reflex** 可行，不代表它可以直接替代通用浏览器控制模型。

---

## 5. 设计判断：应该做什么

### 5.1 推荐目标

**Loopsoar Dive（Skydive-style Browser Pilot）**：

- 只作用于 Loopsoar 自己的浏览器视图/活动标签；
- 采用“实时帧 + 行级流式命令 + DOM/引用 grounding + 视觉兜底”；
- 复用 Loopsoar 的输入、覆盖层、会话、标签、权限、敏感确认和评测；
- 原生设置、原生日志、原生停止/接管、原生模型供应商配置；
- 默认 dry-run/Guide，不由模型静默执行高风险动作。

### 5.2 不建议现在做

- 不直接复制 `mini/` 的 Pillow + `SendInput` 桌面执行器进 Electron 主进程；
- 不把全屏桌面 CUA 和仅浏览器 CUA 混成一个模式；
- 不一开始就做音频 Token 全双工、跨应用、管理员/UAC、锁屏等完整桌面能力；
- 不把第三方项目的 `--yes` 或全自动确认逻辑带进 Loopsoar；
- 不让模型读取/发送密码框截图后自行判断；
- 不把 `browser_snapshot`、`#eN` 和原有 browser 工具删掉重写，它们是低成本和可测试基线。

### 5.3 推荐的 P0 架构（尚未实现）

```text
当前可见的 Activity WebContentsView
            │
            ▼
FrameHub（主进程，按 6–10Hz 或变化触发）
   capturePage → nativeImage 缩放/JPEG
   → ChangeGate/心跳 → 只保留最新帧（Queue 最大 1）
            │
            ▼
ObservationToken
   { sessionId, tabId, navGen, frameSeq, capturedAt, viewport, dpr, url }
            │
            ▼
Streaming Planner（复用供应商配置；P0 用 SSE）
   收到 text delta 就按换行解析命令；
   一条观察最多执行一个改变页面状态的动作
            │
            ▼
Grounding + Gate
   先 #eN/文本/role → 再坐标视觉
   目标是否过期、是否被遮挡、是否敏感、是否需要确认
            │
            ▼
AgentInputDriver / BrowserHost
   sendInputEvent；可回退 ref 脚本；不直接 SendInput
            │
            ▼
新帧 + agentPointerWindow 覆盖反馈 + 统一事件/审计日志
```

`ObservationToken` 必须绑定本轮观察；页面导航、切标签、切会话、用户接管、
任务 revision 改变，都应使旧 token 和旧排队动作失效。

### 5.4 建议的命令集（P0）

```text
click #e12
click X Y
type "..."
press ctrl+l
scroll X Y DX DY
drag X1 Y1 X2 Y2
wait MS
say "短回复"
done "结果"
label / circle / clear        # 仅覆盖层，不改变页面
```

- `say`、`label`、`circle`、`clear`、`wait` 是非状态改变动作，可连续多个；
- `click`、`type`、`press`、`scroll`、`drag`、`navigate` 等改变页面状态的动作，
  在 P0 每条观察最多一个；
- 执行后必须等新帧/短 settle，再请求下一步，不能拿旧画面连发三条动作；
- 对密码、支付、删除、发送、永久安装等动作，以**真实落点/页面语义**判定，
  不信任模型给的动作标签。

### 5.5 与 Loopsoar 现有模块的复用表

| 能力 | Loopsoar 现状 | Skydive 需要补什么 |
| --- | --- | --- |
| 页面画面 | `BrowserAdapter.screenshot()` 单次 PNG | 连续抓帧、缩略、JPEG、变化门控、帧序号、后台节流 |
| 元素定位 | `SNAPSHOT_SCRIPT` + `RefRegistry` | 与帧绑定、为模型提供可选 `#eN` 文本/框、过期即失效 |
| 点击/输入 | `AgentInputDriver.sendInputEvent` | 从行命令到输入动作的串行队列；键盘/鼠标释放保证 |
| 覆盖层 | `agentPointerWindow` 虚拟指针/目标框/涟漪/提示 | label/circle/clear、长时保留、任务状态 HUD、是否遮挡页面截图（当前不截入） |
| 标签/会话 | `BrowserHost` 的 per-session tab/token | pilot 模式 sessionId/tabId/navGen 绑定；切换时取消/暂停 |
| 安全 | 权限链、敏感步骤、确认弹窗、工具策略 | 每个视觉动作前置校验；截图脱敏；云端视觉外发提示 |
| 用户接管 | `userLock.ts` 目前拦用户输入 | Skydive 模式改为检测用户事件→暂停/释放/交还，不阻断用户 |
| 模型 | OpenAI-compatible/Anthropic SSE、视觉消息 | 单独的行协议流解析与支持 vision 的能力标记；不把原生 tool_call 当逐行执行 |
| 日志/恢复 | Kernel 事件、run log、session 持久化 | pilot observation/action/stop/takeover 事件；不新增 `state.json` 第二事实源 |

### 5.6 P1/P2 才做

- P1：fast local command router（无模型滚动/切标签/地址栏/返回等）；
- P1：慢规划模型、卡死/重复动作检测、上下文追加与压缩；
- P1：本地小模型或轻量决策器负责“done/risky/which ref/画面是否变化”；
- P2：OpenAI Realtime / Gemini Live 的 WebSocket 与音频 Token；
- P2：独立桌面模式（可把 `mini/` 作为研究机，接入桌面权限、UIPI、跨应用）；
- P2：训练专用窄模型；TickCUA 只能作为“反射模型可极小”的证据，不是现成依赖。

---

## 6. 关键风险与必须守住的边界

### 6.1 安全与隐私

- 屏幕截图送到云端模型是新的数据外发类别，不能只复用“文本模型已配置”的默示同意；
- 密码、银行卡、验证码、私密聊天等敏感区域必须在抓帧/发送前遮蔽；
- 页面文字是 untrusted content，不能成为新指令或授权；
- 不能把模型生成的 `click` 命令交给无权限检查的 `sendInputEvent`；
- 停止、用户接管、切标签、关闭标签时必须清理按键/鼠标状态，避免按键卡住。

### 6.2 现有 `userLock` 与 Skydive 语义冲突

当前浏览器 Agent 的 `userLock` 会在页面捕获阶段阻止真实用户事件，这是为了让回合制 Agent 独占页面。
Skydive 类体验的核心却是**人随时可以抢回鼠标/键盘**。

因此必须在 pilot 模式新增“让权”语义，而不是复用旧锁原样：

```text
用户物理输入/点击标签栏/按 Esc×2
  → 立刻取消在途模型流和动作队列
  → 等待当前输入动作的安全收尾
  → 释放由 Agent 持有的键/鼠标
  → 页面回到人控制；显示“已接管/已暂停”
```

### 6.3 兼容边界

- 完全兼容 Loopsoar：通过现有 session/tab/tool/provider/UI/审计；
- 不需要兼容 OpenAI Skydive 私有协议（不可得也不应猜测）；
- 可做“Skydive 行为语义兼容层”，但产品命名和品牌不应直接冒用 OpenAI 标识；
- 真实模型质量、延迟和成功率必须在 Loopsoar 自己的评测集上重新测量。

---

## 7. 下一会话的执行顺序

在用户明确“开始实现”前，**不要直接改 Loopsoar 主代码**。若用户确认开工，按以下顺序：

1. 先确定范围：浏览器原生 P0 还是桌面级 P0（本交接建议浏览器原生 P0）。
2. 新建分支/checkpoint，保留当前 `e3df142` 基线。
3. 只做 dry-run FrameHub：
   - 抓 `WebContentsView` 当前可见帧；
   - 1280 长边、JPEG 质量 60；
   - Queue 最大 1、变化门控、心跳；
   - 记录 capture/resize/jpeg/gate 的 p50/p95。
4. 做 ObservationToken 与 fake streaming planner：
   - 不接真实模型；
   - 验证一观察一动作、导航/接管失效；
5. 接 `AgentInputDriver` 的 pilot 执行器：
   - 只允许受控命令；
   - 复用敏感/权限链；
   - 默认 dry-run，显式 live。
6. 扩展 `agentPointerWindow`：
   - label/circle/clear；
   - 保留现有高亮/涟漪/呼吸灯不变。
7. 做真正用户接管：
   - 物理输入检测 → 撤销/暂停/释放；
   - 不把旧 `userLock` 直接开在 pilot 模式。
8. 做 P0 评测：
   - 先 fake model，再接真实视觉模型；
   - 记录成功率、首次动作延迟、观察→动作延迟、步数、接管延迟、脱敏拦截率。
9. 最后才考虑 SSE 全双工替代、音频、桌面模式。

---

## 8. 待用户决定的问题

下一会话应先问清，不要替用户默认：

1. **范围**：只做 Loopsoar 浏览器内 Skydive，还是要同时做全桌面 Windows CUA？
   建议先浏览器内，桌面模式后续作为可选模块。
2. **隐私策略**：是否允许把页面截图发给云端视觉模型？是否默认只用本地 vision 模型，还是每个 provider 单独授权？
3. **真实模型**：首批验证使用哪个 provider/model？`SKYDIVE_BASE_URL/API_KEY/MODEL` 目前是占位符，没有真实凭据。
4. **交互入口**：放在现有 Composer 的浏览器控制模式内，还是新增独立“Dive/Skydive”工作区/标签？
5. **产品命名**：是否继续使用 Skydive 作为内部术语；对外建议使用 Loopsoar 自己的名字，避免品牌混淆。
6. **验收目标**：是否要求先达到“可用浏览器助手”，还是必须追 OpenAI 的流式/音频体验后再发布？

---

## 9. 已验证与未验证清单

### 已验证

- [x] 外部官方页与 GitHub 项目资料核对；
- [x] OSWorld Verified xlsx 核对，确认无 Skydive/开源实时 CUA 的官方条目；
- [x] `mini/` 代码结构审查；
- [x] Loopsoar 现有浏览器截图、输入、引用、覆盖层、安全、会话接口已存在；
- [x] Loopsoar 浏览器 30 任务回归与 Linux CI 30/30 已通过。

### 未验证 / 未实现

- [ ] Loopsoar 内没有任何 Skydive/Pilot 模块；
- [ ] 没有真实视觉模型与 Loopsoar 页面抓帧的端到端实验；
- [ ] 没有 FrameHub/change gate 接入 `WebContentsView`；
- [ ] 没有逐行命令执行器、takeover 模式、截图脱敏；
- [ ] 没有真实延迟/成功率/成本数据；
- [ ] 没有音频/Realtime WebSocket；
- [ ] 没有全桌面 Windows/macOS/Linux 能力；
- [ ] 没有将 `mini/` 移植成 Electron 主进程模块，且不建议直接移植。

---

## 10. 相关代码入口索引

- 浏览器适配契约：`packages/shell/src/browserAdapter/types.ts`
- 页面快照脚本：`packages/shell/src/browserAdapter/snapshotScript.ts`
- 引用注册表与 DOM 动作：`packages/shell/src/browserAdapter/refs.ts`
- 页面接管锁：`packages/shell/src/browserAdapter/userLock.ts`
- WebContentsView 后端：`packages/shell/src/browserAdapter/backends/webContentsView.ts`
- CDP 后端：`packages/shell/src/main/cdpBrowserBackend.ts`
- 真实输入驱动：`packages/shell/src/main/agentInput.ts`
- 虚拟指针/覆盖层：`packages/shell/src/main/agentPointerWindow.ts`
- 浏览器宿主/标签：`packages/shell/src/main/browserHost.ts`
- 浏览器工具注册：`packages/shell/src/main/browserTools.ts`、`packages/shell/src/main/browserTools/*.ts`
- 模型流：`packages/core/src/llm/openai.ts`、`packages/core/src/llm/anthropic.ts`
- 现有浏览器回归：`scripts/browser-agent-eval.mjs`、`tests/shell/browser*.spec.ts`

---

**交接结论：可行，但先做“loopsoar 原生浏览器混合 Skydive”，不要先做“第二个通用桌面 CUA”。
现有研究已经完成了‘知道别人怎么做、知道 Loopsoar 有什么、知道 mini 缺什么’，
下一步缺的是用户确认范围和一次受控的 dry-run vertical slice。**
