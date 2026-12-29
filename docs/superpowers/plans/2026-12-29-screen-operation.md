# Loopsoar 屏幕操纵 · 公共内核与浏览器 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让智能体在用户可见的内置浏览器里持续观察、准确定位、逐步执行、验证结果并随时让权。

**Architecture:** core 提供纯协议和坐标，services 持有运行循环，shell 持有授权、视图和输入，UI 走契约。先交付只读测量，不开放输入，随后用假流验证失效和停止，最后接本地真模型。

**Tech Stack:** Node ≥24，pnpm 11.18.0，TypeScript strict，Electron WebContentsView，已有 Zod、Vitest、LlmClient。

**Spec:** [屏幕操纵设计](../../design/screen-operation.md) · [桌面后续计划](2026-12-29-screen-windows.md)

## Global Constraints

- 先验证浏览器，再接桌面。默认本地处理，云端按供应商和本次范围单独授权。
- 普通源码 ≤1400 行，组合根上限只降不升。`main/index.ts` 1328 行、`browserHost.ts` 1405 行、`App.tsx` 1335 行是当前登记值，执行前重读守卫。
- 不复制 Python，不新增 npm 依赖。禁止裸 IPC、远程代批、隐式云端回退、原始帧落盘或静默执行。无显式实现授权时止于文档。版本控制操作另按用户指示。
- 每项先写给出的失败用例，执行该项命令确认红灯来自目标缺失，再实现并重跑至通过。示例使用 Vitest 的 `it/expect`，从该项列出的模块导入。每项独立复核差异和未提交工作。

---

## 接线顺序

以 `Parent file` 为执行根。A1–A3 构成可演示的只读版本。A4–A6 只在假输入下运行。A7 接管可靠、A8 夹具门禁通过后才能在明确授权下连接真实模型执行。A9 决定是否进入 Windows。文件名均为拟定变更，沿用仓库 ESM 的 `.js` 导入后缀。

### A1　校准几何和输入误差

新增 `packages/core/src/screen/{types,projection,index}.ts`、`tests/core/screenProjection.spec.ts`。在 `packages/core/package.json` 增加 `"./screen": "./dist/screen/index.js"`。types 定义设计 §3.1 的内部类型，projection 导出 §3.3 的 `project(i,start,size,offset,span): number` 和下列函数。

- [x] 先运行 `pnpm exec vitest run tests/core/screenProjection.spec.ts`，预期缺少投影模块。
- [x] 按设计的像素中心函数和以下组合实现；入口验证图内矩形是整数、非空且完全在图内，CSS 允许小数，旋转未标定拒绝。

```ts
it("裁剪原点与量化各算一次", () => {
  expect(project(639, 0, 1280, 0, 1600)).toBe(799.375)
  expect(project(10, 10, 100, 500, 200)).toBe(501)
  expect(inputAxis(799.375, 1.25)).toBe(999)
  for (const i of [-1, 1280, 1.2, NaN]) expect(() => project(i,0,1280,0,1600)).toThrow()
})
export function inputAxis(css: number, zoom: number) {
  if (!Number.isFinite(css) || !Number.isFinite(zoom) || zoom <= 0) throw Error("GEOMETRY")
  return Math.round(css * zoom)
}
```

- [x] 复跑，另测 80/100/125/150/200% zoom × 1/1.25/1.5/2 DPR、奇数尺寸、四角、留白、滚动、窄目标。验证量化后仍命中，越界不能被旧探针钳回页面。

### A2　只读 FrameHub 与遮罩

新增 `packages/shell/src/main/screen/{browserSurface,frameHub,mask,changeGate}.ts`，修改 `packages/shell/src/main/{electronBrowser,browserHostTypes,browserHost}.ts`，测试 `tests/shell/screenFrame.spec.ts`。通过创建视图的回调注册可解绑、限定 session/tab/contents 的捕获端口。抽出 BrowserHost 内绑定与解除逻辑以满足棘轮。不要扩大通用 `BrowserAdapter.screenshot()` 的返回类型。

- [x] 先跑 `pnpm exec vitest run tests/shell/screenFrame.spec.ts tests/shell/browserScreenshotImage.spec.ts`，新用例应因缺少最新帧槽失败。
- [x] 实现 `Latest<T>`。`FrameHub.start(signal: AbortSignal): void` 由单调定时器和立即唤醒共用 single-flight 抓取。`take()` 转移所有权，消费者 finally 释放，停止时清空。捕获回调带启动时的 epoch，晚到帧只释放。

```ts
it("慢消费者只读到新帧", () => {
  const freed: number[] = []
  const q = new Latest<number>(v => freed.push(v))
  q.put(1); q.put(2)
  expect([q.take(), q.take(), freed]).toEqual([2, undefined, [1]])
})
export class Latest<T> {
  private value?: T
  constructor(private free: (v: T) => void) {}
  take() { const v = this.value; this.value = undefined; return v }
  put(v: T) { const old = this.take(); if (old !== undefined) this.free(old); this.value = v }
}
```

- [x] `browserSurface` 用本地视图 `capturePage`，核对真实像素尺寸、可见布局和视图所有者。身份检查夹住抓取。用实色覆盖敏感矩形并清除语义值，之后才允许缩略、变化判定和编码。像素转换须用有色测试图核实通道顺序和 stride。先测主线程占用，若影响接管，将像素计算放入有界 worker，主线程仅转移缓冲。
- [x] `changeGate` 依设计 §3.2，分别计时采样等待、抓取、遮罩、缩放、门控、JPEG。重复帧不编码。强制刷新优先于去重。复跑时注入 50 张重叠请求、导航中返回、黑帧、隐藏视图、错位遮罩、单个复选框和静态闪烁，断言最多一个在抓，隐藏后零输出，秘密标记不在编码输入中。

### A3　本机控制入口与只读演示

新增 `packages/contracts/src/{screen,channels/screen}.ts`，修改 `packages/contracts/src/{channels/index,events,index}.ts`。新增 `packages/shell/src/main/{domains/screen,screen/wiring}.ts` 和 `packages/ui/src/ScreenControls.tsx`；修改 `packages/shell/src/main/{trustedIpc,index,gatewayHost}.ts`、`packages/ui/src/{Composer.tsx,types.d.ts,i18nBrowser.ts}`。测试 `tests/shell/screenIpc.spec.ts`、`tests/ui/screenControls.spec.ts`。

- [x] 运行 `pnpm exec vitest run tests/shell/screenIpc.spec.ts tests/ui/screenControls.spec.ts`，预期缺少来源约束。现有 `handleTrusted` 仅把 payload 交给回调，给它增加可选的事件级来源谓词，在既有包装器内验证，并保留原四项检查。对屏幕通道缺少谓词即拒绝。验证错误审计只写代码。
- [x] 以主窗口当前 WebContents 与主 frame 对象身份双重验证，不能用 URL 或来自 payload 的 ID 代替。测试使用假对象。

```ts
export function localOwner(sender: object, frame: object, owner: object, main: object) {
  return sender === owner && frame === main
}
it("同地址子帧和其他窗口无权答复", () => {
  const owner = {}, main = {}
  expect(localOwner(owner, main, owner, main)).toBe(true)
  expect(localOwner(owner, {}, owner, main)).toBe(false)
  expect(localOwner({}, main, owner, main)).toBe(false)
})
```

- [x] 定义严格请求 `screen:pick {sessionId,kind}`、`screen:start {sessionId,scopeId,mode,goal}`、`screen:control {runId,command}`、`screen:revise {runId,goal}`、`screen:answer {runId,requestId,decision}`。command 限 pause/stop/handBack，decision 限 allowOnce/deny。scopeId 在可信 UI 选择后由宿主发出，事件 `screen:status` 仅推给所有者，含候选范围短 ID、进度、当前处理位置、暂停原因。单独的本地待批表不暴露给通用 AskBus。无目标时只显示可选范围。此步仅接受 observe，不接收任意 URL、坐标输入或图像。
- [x] 合并渠道到 grouped 与 CHANNEL_ORDER，沿用生成契约和 `packages/shell/src/preload/index.cjs` 的动态绑定，保持 preload 源码不变，网页 preload 不扩权。主窗口选择后显示只读、模型位置、停止、已采帧及耗时。切换或关闭会话时撤销。网关已有抓屏及答复路径，屏幕运行期间拒绝并发远程抓屏，拦截在途返回，屏幕批准不进入 `asks.list/respond`。普通请求保持原行为。
- [x] 检查生成目标无用户修改后运行 `pnpm gen`、`pnpm check`，复跑用例和 `pnpm exec vitest run tests/guards/bare-ipc.spec.ts tests/guards/channels-have-handlers.spec.ts tests/guards/source-size.spec.ts`。只读演示包含停止后在途帧落地、会话切换、无模型、断网，断言无输入、无外发、无新增截图文件。

### A4　逐行解析与一次消费

新增 `packages/core/src/screen/{commands,lease}.ts`，修改该目录 `index.ts`，测试 `tests/core/screenProtocol.spec.ts`。对外提供 `feed(delta: string): void`、`close(): void`、`reserve(): boolean`、`spend(): boolean`、`cancel(): void`。每个观察创建新实例。

- [x] `pnpm exec vitest run tests/core/screenProtocol.spec.ts` 应先因缺少状态机失败。同步保留与消费防止同一帧并发执行。

```ts
export class Slot {
  private phase: "open"|"reserved"|"spent"|"closed" = "open"
  reserve() { if (this.phase !== "open") return false; this.phase = "reserved"; return true }
  spend() { if (this.phase !== "reserved") return false; this.phase = "spent"; return true }
  cancel() { this.phase = "closed" }
}
it("同帧双提议且确认期间撤销", () => {
  const s = new Slot()
  expect([s.reserve(),s.reserve()]).toEqual([true,false])
  s.cancel()
  expect(s.spend()).toBe(false)
})
```

- [x] 用 Zod 严格区分 `{ref} | {x,y}`，点击族用 target，drag 用 from/to，type 必填 mode 与 text，press 只接受白名单按键组合，select 限当前选项，scroll 按 §4。导航目标只接受策略允许的 http(s)，文件与标签只接受已签发的短引用。只读提示和完成消息为有界纯文本。命令按能力开放，不认识的 op 或多余字段整行拒绝。
- [x] 单行 UTF-8 最多 8 KiB，每观察 32 KiB，type 每次最多 1024 个 Unicode 码点。逐行找 LF，保留残片，先校验再保留首个动作，随即停止读取本条及后续增量。EOF 不补换行。文本块无 offset，重连直接作废观察。支持 offset 的后续传输才启用序号补洞，冲突即停。
- [x] 复跑，枚举所有分割点，覆盖中文、转义换行、CRLF、同块双动作、尾部 done、重复请求、畸形、截断、取消后迟到、超长无换行。断言首条合法动作在流结束前交付一次，残行零交付。

### A5　定位、策略和假执行

新增 `packages/shell/src/main/screen/{grounding,browserGate,approval}.ts`，修改 `packages/shell/src/main/{browserTools,browserPolicySource}.ts`，修改 `packages/services/src/chat.ts` 并提取 `packages/services/src/screenPolicy.ts`，测试 `tests/shell/screenGate.spec.ts`、`tests/services/screenPolicy.spec.ts`。

- [x] 先跑 `pnpm exec vitest run tests/shell/screenGate.spec.ts tests/services/screenPolicy.spec.ts`，预期缺少判定器。将现有工具权限、禁用策略、沙箱和敏感判定抽成可共享函数，屏幕分支还要检查会话开关、真实站点权限及本地控制权。缺少实际 URL、策略来源异常、账本异常均拒绝。保留旧工具的原有默认行为。

```ts
type Verdict = "allow" | "confirm" | "deny"
export function combine(v: readonly Verdict[]): Verdict {
  return !v.length || v.includes("deny") ? "deny" : v.includes("confirm") ? "confirm" : "allow"
}
it("真实页面收紧权限时确认不能覆盖拒绝", () => {
  expect(combine(["allow","confirm","deny"])).toBe("deny")
  expect(combine([])).toBe("deny")
})
```

- [x] 同一任务页的普通工具与屏幕租约共用互斥检查。只读不克隆，不执行 `scrollIntoView`、focus、自动关遮罩。代操作开始时先判源 URL，再 `ensureAgentTab`，校验返回 ID、可见性、实际 origin 与用户选定范围，重建观察。旧包装器不能替代克隆后的复核。无权限或非预期复用页时停止。
- [x] 一次决策只读一次同代快照。用 `performTargetPoint(...,{scrollIntoView:false})` 提取已见引用的候选，`performPointProbe(run,x,y,"css")` 只在完成半开边界检查后使用。再从独立探测脚本取命中元素、遮挡、父行、表单动作、焦点与只读状态。探针返回可能含 value，不直接发送。老探针不能证明身份时保守拒绝。
- [x] `approval` 用本机一次请求绑定运行、修订、授权范围、目标、动作参数与业务后果，最长 180 s。拒绝、换金额、换收件人、焦点变化或异步失效均取消。模拟同名不同按钮、拖到删除区、Enter 提交、伪造批准和克隆重定向，复跑并断言假输入次数为零。引导也给出相同风险提示，不产生活批准。

### A6　智能体循环与假模型

新增 `packages/services/src/{screenRun,screenPlanner,screenProgress}.ts`，在 `packages/services/src/index.ts` 导出，测试 `tests/services/screenRun.spec.ts`。`screenRun` 接受 `LlmClient`、按 run 隔离的 `AbortSignal` 和宿主端口，由 `screen/wiring.ts` 注入。只接 `MockLlmClient` 和可阻塞的假流。

- [x] 先跑 `pnpm exec vitest run tests/services/screenRun.spec.ts`，预期缺少反馈条件。验收强制使用派发完成后才发起的采样，不能误用之前在途的画面。

```ts
export function feedback(after: number, started: number, matches: boolean, proven: boolean) {
  return started > after && matches && proven ? "verified" : "delivered_unverified"
}
it("晚到的旧截图不证明操作成功", () => {
  expect(feedback(90,85,true,true)).toBe("delivered_unverified")
  expect(feedback(90,92,true,false)).toBe("delivered_unverified")
  expect(feedback(90,92,true,true)).toBe("verified")
})
```

- [x] 实现 `observe(signal): Promise<Stamp>`、`plan(stamp,signal): AsyncIterable<LlmChunk>`、`dispatch(stamp,command,signal): Promise<Outcome>`、`verify(stamp,outcome,signal): Promise<Outcome>`。命令类型由 A4 严格模式推导。观察仅通过运行内句柄访问图像。按设计 §4.1 把目标关键变化接到生成取消，保留最新待处理观察。生成和动作各自监听 run，生成流取消不取消派发。只解析 text，usage 单列，reasoning 不回显，tool_call/error/空响应关闭该观察。
- [x] 同步执行保留，单独启动动作并通知流停止，禁止等待流尾才派发。确认与输入之间重查授权和命中。原始结果仅有 not_sent/delivered_unverified/partial_unknown。verify 才可升级 verified。done 检查用户目标全部后置条件，不能证明的返回未验证。阶段变化推状态，停止先撤权再异步清理。
- [x] 接入设计 §4 的预算和压缩，循环签名排除 frame 和重分配的 ref，用目标语义与验证进度。复跑并注入永不结束的流、卡死滚动、旧 revision 复盘、长任务和断线。动作在换行后启动，心跳不消耗步数，取消后无新模型请求。

### A7　真实让权与可中断输入

修改 `packages/shell/src/main/{browserControlBridge,agentInput,agentPointerWindow}.ts`，新增 `packages/shell/src/main/screen/{takeover,browserInput,inputLedger}.ts`。浏览器阶段先验证 Windows 本机物理输入通知，使用只报告输入活动的探针 `packages/shell/tools/screen/{main,activity}.cpp` 和 `packages/shell/tools/screen/CMakeLists.txt`。只构建观察能力，不得实现桌面输入。测试 `tests/shell/screenTakeover.spec.ts`、`tests/shell/screenInput.spec.ts`。

- [x] 运行 `pnpm exec vitest run tests/shell/screenTakeover.spec.ts tests/shell/screenInput.spec.ts tests/shell/browserControlBridge.spec.ts tests/shell/browserAgentInput.spec.ts`。旧测试保持通过，新测试缺少独立锁策略。

```ts
export function lockPage(agentOwns: boolean, screenRun: boolean) {
  return agentOwns && !screenRun
}
it("让权模式不拦人，普通模式保持旧锁", () => {
  expect([lockPage(true,true),lockPage(true,false),lockPage(false,false)]).toEqual([false,true,false])
})
```

- [ ] 在 VS 2022 x64 与 Windows SDK 下运行 `cmake -S packages/shell/tools/screen -B .tmp/screen-native -G "Visual Studio 17 2022" -A x64`，再运行 `cmake --build .tmp/screen-native --config Release`。使用独立消息循环观察物理输入，只向宿主发活动类别和时间，绑定进程生命周期。检查原生输入活动与 Electron 注入事件是否可独立识别，覆盖鼠标微移、鼠标按下、滚轮、键盘、触控、窗口失焦、双 Esc 和 UI 停止。不保存按键和轨迹，不吞事件。无法区分或探针退出则禁用真实输入。接管先同步撤租，`takeover` 后不能被 onTurnSettled 自动恢复。
- [x] 复用 AgentInputDriver 的可见性与存活检查，抽出每个派发点的 `check → send → 记账`。逐键和每个拖动片段均检查。move 可能触发菜单，按下前再核验。finally 只释放本动作持有的键和按钮。返回带投递状态的 Outcome，旧 boolean 接口仅用于普通工具。滚轮接受明确位置与整数双轴刻度，type 的 append 跳过全选与删除。不得在 false 后盲点。
- [x] 覆盖层增加 label/circle/clear、暂停和授权状态，不显示键入原文。验证缩放一致且截图不含指针。复跑并在 down 后、中文输入期间、滚轮中段、确认中、标签销毁和进程退出时接管。断言释放顺序、零跨标签输入、零意外提交。

> 2026-12-29 实施记录：本机没有 MSVC/C++ 工具链；物理输入活动探针以 `.NET Framework csc` 的 `activity.cs` 等价实现并通过真实启停验证，C++ 构建项保持未勾。浏览器独立指针、目标框、呼吸灯与 DIP/DPR 投影已接入真实运行；`screenInput`、`screenTakeover` 与 Electron 夹具均已复核。

### A8　先跑夹具，再接真实模型

新增 `scripts/screen-eval.mjs`、`scripts/screen-tasks.json`、`e2e-fixtures/screen.html`、`packages/shell/src/main/screen/modelRoute.ts`，修改 `packages/shell/src/main/screen/wiring.ts` 和 `packages/ui/src/ScreenControls.tsx`。测试 `tests/shell/screenPrivacy.spec.ts`。屏幕任务从专用 IPC 直接进入 services，并接已有会话停止、切换、删除、过户和关闭事件，禁止同轮再启动普通聊天或外部 CLI。

- [x] `pnpm exec vitest run tests/shell/screenPrivacy.spec.ts` 首次应缺少精确授权匹配。使用宿主内部规范化后的固定字段，比较完整授权而非仅比较供应商。

```ts
type Route = readonly [run:string, provider:string, endpoint:string, model:string, scope:string, data:string]
export function permits(grant: Route, active: Route, now: number, until: number) {
  return now < until && grant.every((s,i) => s.length > 0 && s === active[i])
}
it("同供应商换作用域必须重新批准", () => {
  const g: Route = ["r","p","local-test","m","site-a","masked-image"]
  expect(permits(g,["r","p","local-test","m","site-b","masked-image"],10,20)).toBe(false)
  expect(permits(g,g,20,20)).toBe(false)
})
```

- [x] 首先用假模型跑 `node scripts/screen-eval.mjs --fixture --fake`。原 30 项从 `scripts/browser-agent-tasks.json` 复用初态和断言，保持原脚本回归独立。新增小目标、双层滚动、同名行、Canvas、异步遮挡、DPR、弹窗、IME、延迟提交和接管。用哨兵字段检查请求字节、截图遮罩、日志、缓存和标注。拒绝后不得有提交请求。夹具例外只在测试宿主存在，不降低生产回环保护。
- [x] 前述门禁通过才开启 live。按真实地址和明确图片能力选取现有供应商，专用客户端 `maxRetries: 0`，不带通用工具。默认只用已验证本地模型，无法满足时 UI 解释缺口。云端预览与授权前零请求，逐次发包重验，拒绝重定向、自动换模及回退。切范围清理原上下文。
- [ ] 对话侧按设计 §4.2 只允许提出作用域请求和接收获准结果。将会话停止、改口、切换、工作区过户与删除接到同一撤销路径。模拟云端聊天和本地屏幕模型混用，确认浏览器正文和桌面字段均未进入聊天请求。
- [ ] 复跑隐私测试。在隔离夹具执行 `node scripts/screen-eval.mjs --fixture --local`，只给任务目标和允许的观察，严禁读取 plan 或 assert。单列首个有效动作、错点、成本、停止与任务成功率。云端只在该次另获授权后测试，缺失项记未测。

> 2026-12-29 实施记录：`--fixture --fake` 的浏览器 10 项夹具 10/10、隐私哨兵 0、拒绝后支付请求 0；精确云端披露、逐次重验和 `redirect: "error"` 已由 `screenPrivacy.spec.ts` 与真实本地 HTTP 路径覆盖。本机没有 Ollama 等已验证本地模型，云端模型未取得本次单独授权，因此真实模型成功率与 `--fixture --local` 仍未测；对话侧 §4.2 的会话内发起屏幕作用域请求也尚未接入。

### A9　浏览器退出条件与回退

- [x] 将 `scripts/screen-eval.mjs` 输出按设计 §4.1 拆分采样、发包等待、模型和执行时间。若重复上传和建连主导延迟，再在 `packages/services/src/screenPlanner.ts` 中接入可确认观察号的传输适配器，不能确认就关闭连续输入下的执行。`tests/services/screenRun.spec.ts` 构造先发 observation 11、再发 12、迟到回复 11 的顺序，断言仅 12 具备保留动作的资格。

- [x] 核对新文件预算，执行 `pnpm check`、`pnpm typecheck`、`pnpm exec vitest run tests/guards tests/core/screen tests/services/screen tests/shell/screen tests/ui/screen tests/shell/browser`。检查收集到所有新增 spec，不能以零命中通过。
- [ ] 在核实构建脚本和输出路径后更新测试产物，隔离保存旧证据，再跑 `node scripts/browser-agent-eval.mjs --core` 和 `node scripts/browser-agent-eval.mjs --all`。要求 10/10、30/30，跳过项写明且不算通过。按设计 §6 报告独立的真实模型结果。保留版本、环境、命令、样本和失败类型。
- [ ] 演练关闭屏幕入口，撤销所有租约、断开流、隐藏浮层、清理缓存后，旧工具与普通页面锁行为应恢复。浏览器只读、假流、真实输入、人工接管和本地真模型均通过才开始桌面接入。
