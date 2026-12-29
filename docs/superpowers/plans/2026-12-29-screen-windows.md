# Loopsoar 屏幕操纵 · Windows 桌面 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在授权的普通 Windows 应用里实现可测量的定位、输入、跨窗口交接和人工抢占。

**Architecture:** 复用[浏览器阶段](2026-12-29-screen-operation.md)的运行循环、一次消费、模型、隐私与验证协议。把 A7 的本机活动探针扩展为普通用户权限的独立进程。原生端拥有捕获、UIA 和输入，Electron 持有用户意图、授权、运行状态和最终报告。

**Tech Stack:** 已有 TypeScript、Vitest，建议 Windows x64、C++17、CMake、MSVC、Windows SDK 自带 C++/WinRT、Windows.Graphics.Capture、UI Automation、Win32。

**Spec:** [屏幕操纵设计 §1、§3–6](../../design/screen-operation.md)

## 2026-12-29 实施记录

- 本机没有可用的 MSVC/Clang C++ 工具链，桌面阶段采用等价的可审计 `.NET Framework csc` 独立助手：
  `packages/shell/tools/screen/windows_agent.cs` + `windows_agent_native.cs`。
- W1–W4 已落地并真机验证：4 字节小端长度帧、进程生命周期、可见窗口选择、物理 DPI 捕获、UIA、密码区遮罩、非抢占式定向输入（UIA Pattern / `PostMessage`，不移动用户真实光标、不抢焦点）、物理输入接管钩子。
- W2/W3/W4 的受控测试窗口位于 `windows_fixture.cs`；真实 Electron 端到端脚本为 `scripts/screen-windows-eval.mjs`，当前夹具 1/1 通过，真实鼠标位置前后不变。
- 外部窗口使用独立透明覆盖指针与窗口边框呼吸灯；运行、暂停、接管、结束时统一撤灯。
- 2026-12-29 定位专项加固：原生助手升级为 Per-Monitor V2；可见窗口框改用 DWM 扩展边界，`PrintWindow` 按目标 DPI 感知类型缩放后再裁剪；Chromium 首次 UIA 查询先预热，未取得文档节点时整帧遮罩失败关闭。
- 目标解析统一返回稳定身份、置信度、可见交集框与安全点；`Act` 在执行前重新核验身份、边界、顶层遮挡、UIA 命中链、启用态和密码态，支持点击、双击、拖动、滚动、输入和按键的 canonical target，并拒绝重复 `actionId`。宿主先让独立指针与高亮落定，再发送输入；拒绝时撤回旧高亮且不产生点击涟漪。
- 真机验证（Windows 11，单屏 125%）：隔离配置 Edge 完成中文输入与保存；系统计算器完成 `7 + 8 = 15`；原生极端测试覆盖 40 路并发解析、30 路篡改证据、60 次连续动作、10 轮窗口快速移动、外部遮挡、重复动作和陈旧代数，全部零误点。未在真实混合 DPI 多显示器上复测，也尚未执行 W5/W6 的真模型对标。
- W5 核心状态机已落地：`ScreenTransferCoordinator` 固定来源版本校验、来源清理回执、目标选择、一次批准与批准后重验、追加读回、临时值清除和失败关闭；`ScreenTransferApprovalBridge` 已接入现有本机 `ScreenApprovalTable`，`screen:answer` 可直接批准或拒绝，控制面板会展示来源字段、本机字段值预览、具体接收窗口和“不自动发送”提示。真实来源字段提取入口与浏览器到 Windows 的完整 UI 触发流程仍待接线，尚不能宣称 W5 全链路交付。
- W6 已补上安装包边界：`stage-screen-agent.mjs` 只预编译正式助手并写协议版本与 SHA-256 清单，打包脚本和 `electron-builder.yml` 将其放到固定 `resources/tools/screen` 路径，运行包缺失、篡改或协议不匹配即关闭桌面；评测报告改用全样本分母并记录自主成功率、帮助、超时、失败和 p50/p95。`--local` 在未获单独授权时显式拒绝，不冒充真实模型。
- 桌面权限交互改为“操作前一次提问”：Windows 代操作启动后先问“是否允许 Loopsoar 操作此窗口？”，允许后普通点击、输入、坐标动作和拖拽不再逐条弹批准；停止、切会话或用户接管立即失效，支付、删除、提交及 Enter/Ctrl 等高风险步骤仍单独确认。目标置信度、密码阻断、审批重验和写入读回保留，不用权限问题替代定位与执行安全。
- W5 完整端到端场景与 W6 的真模型、真实混合 DPI 多屏和同场 Skydive 对标仍未完成；当前结果只覆盖核心交接服务、单窗口桌面操作和隔离夹具。

## Global Constraints

- 先验证浏览器，再接桌面。默认本地处理，云端按供应商和本次范围单独授权。桌面与浏览器互斥，用户可随时抢占。
- 仅当前交互用户、普通权限、可见且已授权的应用。无提权、无人值守、后台盲输、键盘记录、默认剪贴板或全屏外发。
- Node ≥24，pnpm 11.18.0，普通源码 ≤1400 行，组合根上限只降不升。应用不引入新 npm 依赖。脚本和原生模块先审阅再执行。每项先写用例、验证失败、最小实现、同命令复测。无用户要求不提交或发布。

---

## 0. 前置和进程约定

A9 通过后进入 W1。仅做设计期间已看到本机 MSVC 14.44.35207、Windows SDK 10.0.26100.0 的 Graphics.Capture 和 UIAutomation 头文件。未做编译或真机捕获。原生选型以 W1/W2 探针验证为准。`packages/shell/tools/jobGuard.cs` 与 `scripts/build-job-guard.mjs` 仅作宿主生命周期和资源定位参考，不把抓屏或输入加到守护工具里。

- **宿主 → 原生**　仅继承的进程管道。控制消息含 `version,runId,epoch,seq,op,payload`。运行号由主进程分配。允许 hello、pick、observe、resolve、act、cancel、release、close。act 额外带一次 actionId、观察号、窗口短 ID 和局部目标。没有执行 shell、脚本、任意路径、任意 HWND 或任意内存的接口。
- **原生 → 宿主**　hello 报能力位和版本。picked 返回不透明窗口 ID。frame 返回采样时刻、几何代数、投影和已脱敏图。receipt 返回已投递数、结果及关联 ID。takeover、lost、error 为高优先级状态。控制流与图像流分开，最大一张未读图，控制消息 64 KiB、图像 8 MiB 封顶。版本/顺序不符、超长、残包和重复 actionId 均失败关闭。
- **执行线程**　活动通知与紧急停止独立于 UIA、捕获、编码与模型。阻塞 UIA 查询设截止期，超时停止输入并废弃本次工作实例，不等待它返回后继续。不能证明仍可接管时立刻关闭执行。宿主断连、窗口销毁和租约丢失均清理，重启只读。
- **作用域**　本机选择器选窗口。身份为会话、窗口实例、进程创建时间、授权代数和显示拓扑的组合，原始句柄只在原生进程。需要跨应用时逐个选择窗口。默认一次只观察一个窗口，不把整桌内容拼图送给模型。若确需显示器级引导，另选显示器，限制为本地只读，未知区域遮罩。

### W1　可停止的独立进程

新增 `packages/shell/src/main/screen/windowsHost.ts`、`packages/shell/tools/screen/{protocol.cpp,protocol.h}`、`tests/shell/screenWindowsHost.spec.ts`，修改 A7 已有的 `packages/shell/tools/screen/{main.cpp,activity.cpp,CMakeLists.txt}`。宿主提供 `start(signal: AbortSignal): Promise<void>`、`stop(): Promise<void>`。按固定路径、无 shell、隐藏窗口启动，不接受网页或模型传入可执行路径。

- [ ] `pnpm exec vitest run tests/shell/screenWindowsHost.spec.ts` 首次预期新解码器缺失。先解析固定长度的无符号小端长度头，再按类型限长分配，不能先按对方声明分配内存。

```ts
export function validLength(n: number, image: boolean) {
  return Number.isSafeInteger(n) && n > 0 && n <= (image ? 8388608 : 65536)
}
it("空包与超长控制包不能进入动作队列", () => {
  expect([0,65537,4294967295].map(n => validLength(n,false))).toEqual([false,false,false])
  expect(validLength(8388608,true)).toBe(true)
})
```

- [ ] 控制帧体用定长数字字段和有长度前缀的 UTF-8 字段，建立两端相同的协议向量。验证长度、版本、类型、运行号、递增序号和允许的状态后再解码载荷。每 250 ms 心跳，连续 1 s 未收到则原生端自行撤销，停止路径不等心跳。对输入进程已失联的结果记录 partial_unknown。
- [ ] 用模拟管道测逐字节拆包、黏包、旧 run 复用、乱序、未知操作、阻塞图像、停机与重启，复跑 W1。原生测试注册为 CTest，在 A7 已核对的生成目录执行 `cmake --build .tmp/screen-native --config Release` 和 `ctest --test-dir .tmp/screen-native -C Release --output-on-failure --no-tests=error`。验收为图像积压时仍能迅速处理撤销，断开后无存活输入租约。

### W2　只读窗口与物理坐标

新增 `packages/shell/tools/screen/{capture.cpp,geometry.cpp,geometry.h,geometry_test.cpp}`、`packages/core/src/screen/windowsProjection.ts`、`tests/core/screenWindowsGeometry.spec.ts`。修改原生 CMake 目标、`packages/core/src/screen/index.ts`、`packages/shell/src/main/screen/windowsHost.ts` 和 `packages/ui/src/ScreenControls.tsx`。只启用 pick/observe。

- [ ] `pnpm exec vitest run tests/core/screenWindowsGeometry.spec.ts` 首次应因缺少绝对坐标函数失败。对原生实现使用同一组真值。输入 p 为物理像素索引，不允许传缩略图坐标。

```ts
export function absolute(p: number, v: number, n: number) {
  if (![p,v,n].every(Number.isSafeInteger) || n <= 1 || p < v || p >= v+n) throw Error("OUTSIDE")
  return Math.round((p-v)*65535/(n-1))
}
it("左侧副屏为负坐标", () => {
  expect(absolute(-1920,-1920,4480)).toBe(0)
  expect(absolute(2559,-1920,4480)).toBe(65535)
  expect(() => absolute(-1921,-1920,4480)).toThrow()
})
```

- [ ] 原生端开启逐显示器 DPI 感知，使用 [Windows.Graphics.Capture 系统选择器](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture)。验证被选项与实际前台窗口的唯一对应关系。若选择器结果不足以绑定 HWND，改用可信本机窗口列表明确选择并由该窗口创建捕获项，无法证明身份则保持只读。禁止只按标题或尺寸猜测。捕获关闭、最小化、尺寸变化、黑帧和受保护区域立即失效。
- [ ] 确定窗口边框、客户区、捕获裁剪、实际帧宽高及虚拟原点。先用设计 §3.3 的 project 投到物理矩形并 floor，再校验真实显示器并集和前台窗口。使用虚拟屏幕 X、Y、宽、高四项，绝对移动带 VIRTUALDESK。系统规范见 [MOUSEINPUT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-mouseinput)。跨屏改变 DPI、旋转或热插拔时增 topology，重新标定。
- [ ] 复跑 W2 及 W1 原生测试。至少覆盖 100/125/150/175/200% 缩放、负 X/Y、上下错位屏幕、留白、窗口阴影、贴靠、拖动中改变大小、远程会话重连。用 9×9 标记网格比较图上反算的物理位置和夹具真值，未通过前不发点击。

### W3　UIA 与视觉联合定位

新增 `packages/shell/tools/screen/{automation.cpp,privacy.cpp,automation_test.cpp}`、`packages/shell/src/main/screen/windowsSurface.ts`、`tests/shell/screenWindowsSurface.spec.ts`。修改原生 CMake 目标和 `packages/shell/src/main/screen/wiring.ts`。复用 A6 的 observe/dispatch/verify 端口，dispatch 先恒返回 not_sent。

- [ ] `pnpm exec vitest run tests/shell/screenWindowsSurface.spec.ts` 应先缺少命中决策。用三种返回值区分拒绝、需放大和可进一步复核。

```ts
export function resolveHit(sameWindow: boolean, sensitive: boolean, candidates: number, visible: boolean) {
  if (!sameWindow || sensitive || !visible) return "deny"
  return candidates === 1 ? "recheck" : "inspect"
}
it("多个同名控件不能取第一个", () => {
  expect(resolveHit(true,false,2,true)).toBe("inspect")
  expect(resolveHit(false,false,1,true)).toBe("deny")
  expect(resolveHit(true,true,1,true)).toBe("deny")
})
```

- [ ] UIA 查询限定所选根、当前视区与有限深度。先取控件类型、是否密码、可用性、边界与父级，再决定可否读取名称。禁止遍历整机和导出原始 Value。以观察内引用对应元素，组合 RuntimeId、父路径、角色、可见交集和局部像素复查，列表复用同一行容器时还要核业务标识。窗口前台、焦点、弹层与真实命中均需一致。
- [ ] UIA 优先用于识别与读回，用户可见手势优先用于操作。自绘控件使用原图裁剪，文字识别只补充候选。授权区域内仍无法判断用途时仅引导。视觉点落在非目标窗口、密码框或模态对话框外一律拒绝。工作线程卡住时停止执行。敏感区域先在原生端遮罩，再编码发送到宿主。无可靠遮罩时不返回图像。
- [ ] 复跑 W3 和原生测试，注入虚拟列表、同名菜单、悬浮遮挡、重建 HWND、UIA 超时、密码和聊天哨兵。原始图像不能进入协议、日志或模型。遮罩错位时整帧拒绝。

### W4　原生输入及抢占

新增 `packages/shell/tools/screen/{input.cpp,input.h,input_test.cpp}`、`packages/shell/src/main/screen/windowsInput.ts`、`tests/shell/screenWindowsInput.spec.ts`。修改原生 CMake、activity、protocol 和 windowsSurface。默认使用记录事件的测试替身。

- [ ] `pnpm exec vitest run tests/shell/screenWindowsInput.spec.ts` 应先缺少回执分类。只有尚未调用系统接口才能直接断言未投递。超时、失联、短写均不允许重放。

```ts
export function receipt(attempted: boolean, sent: number, expected: number) {
  if (!attempted) return "not_sent"
  return expected > 0 && sent === expected ? "delivered_unverified" : "partial_unknown"
}
it("系统仅接收部分事件时不补发", () => {
  expect(receipt(true,1,2)).toBe("partial_unknown")
  expect(receipt(true,2,2)).toBe("delivered_unverified")
  expect(receipt(false,0,2)).toBe("not_sent")
})
```

- [ ] 原生端在首次输入和每个片段前核验窗口、代号、预期焦点、取消标志和权限。拒绝已有用户按下的冲突键。绝对移动后回读物理位置及顶层对象，再按下。对比 [SendInput 投递语义与权限限制](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)，核对返回数量，不从错误码猜测提权原因，不要求管理员权限。检查与系统投递存在竞态，采用短片段并记录一切不确定副作用。
- [ ] 滚轮按目标容器分别处理横纵符号。双击依系统间隔和首击后目标复查，拖动检查路径和终点。键盘只开放已批准的组合；普通文本按 Unicode 字符边界分段，中文、换行和表情回读原值。不支持直接输入的程序先暂停，禁止默认改剪贴板。手势只释放本次持有的键和按钮。
- [ ] 原生接管在本地提高 epoch 并停止，先于下一次输入。只认本进程可关联的注入回执，其余活动视为人工或未知来源并让权。捕获通知不记录原始按键。确认窗口改变焦点后必须重新激活并核验原目标，由用户明确交还。对外部进程不可原子保证最后一次检查后前台不变，风险无法接受的目标留给人。
- [ ] 复跑 W4 和 CTest，注入鼠标按下后抢占、输入途中窗口抢焦点、拖动取消、心跳断开、原生崩溃、保护窗口。正常可清理路径不能卡键，无法确认释放时显示明确告警并保持暂停。先在隔离测试窗口测真实事件，随后才评估普通应用。

### W5　跨应用任务与可恢复交接

新增 `packages/services/src/screenTransfer.ts`、`tests/services/screenTransfer.spec.ts`。修改 `packages/services/src/screenRun.ts`、`packages/shell/src/main/{screen/wiring,domains/screen}.ts` 和 `packages/ui/src/ScreenControls.tsx`。沿用 screen:pick 与 screen:answer。

- [ ] `pnpm exec vitest run tests/services/screenTransfer.spec.ts` 先验证跨应用默认不通。传输以字段、来源实例、目标实例和本次批准为单位，不继承浏览器权限。

```ts
export function transferAllowed(source: string, dest: string, field: string, grant: readonly string[]) {
  return grant.length === 3 && [source,dest,field].every((v,i) => v.length > 0 && v === grant[i])
}
it("另一个同名窗口不继承字段许可", () => {
  expect(transferAllowed("tab1","win2","total",["tab1","win1","total"])).toBe(false)
})
```

- [ ] 实际转录依次执行来源后置验证、字段最小化、撤销旧输入、等待清理回执、选择目标、本机预览来源与具体接收窗口并一次批准、检查目标新观察、追加、读回、清除临时值。运行号、内容版本和批准时效另由 A5 逐项校验。内容变化重批。目标模型只接收允许的字段，绝不复用来源图像或隐藏上下文。
- [ ] 选择新应用由可信本机 UI 操作，App 切换和新弹窗都重新确认实际归属。打开/另存为只接受已选文件或目录内的目标，校验规范化路径、链接跳转、覆盖和最终保存状态。无法确认路径时用户接管。外部发送必须再次核对收件人、内容和附件。取消后保留已完成事实，未保存不报成功。
- [ ] 复跑 W5，实测“浏览器表格 → 记事本追加 → 测试目录另存 → 回原页准备发送并拒绝”。加入用户改口、目录替换、对话框重建、目标撤销、保存后超时。验证未批准字段零转录、未重复保存、拒绝后零网络提交。

### W6　同场测量、部署边界与关闭

新增 `scripts/screen-windows-eval.mjs`、`scripts/screen-windows-tasks.json`、`tests/shell/screenWindowsMetrics.spec.ts`、`packages/shell/tools/screen/fixture.cpp`，修改 CMake 测试目标。生产资源纳入前才修改 `electron-builder.yml`、`scripts/package.mjs` 和 `tests/guards/packageRuntimeFiles.spec.ts`，只包含正式助手，不附测试窗口。

- [ ] 运行 `pnpm exec vitest run tests/shell/screenWindowsMetrics.spec.ts`，先证明错误分母会导致失败。对失败和超时保留样本，人工辅助另计。

```ts
export function autonomous(results: readonly ("pass"|"help"|"timeout"|"fail")[]) {
  if (!results.length) throw Error("NO_DATA")
  return results.filter(x => x === "pass").length / results.length
}
it("辅助和超时都占分母", () => {
  expect(autonomous(["pass","help","timeout","fail"])).toBe(0.25)
  expect(() => autonomous([])).toThrow()
})
```

- [ ] 准备独立夹具，用按钮 ID、输入内容比对、文件最终状态、真实接收的鼠标点及时间作真值。按设计 §6 配对测记事本、文件管理器测试目录、列表滚动、菜单、原生对话框、跨屏、画布、跨应用、抢占与恢复。真值只在判分器。仅在专用测试会话里执行 `node scripts/screen-windows-eval.mjs --fixture --fake`，获准本地真模型后运行 `node scripts/screen-windows-eval.mjs --fixture --local`。不能用模拟抢占替代实际硬件输入测量。
- [ ] 复跑 W6、W1 原生门禁、`pnpm typecheck`、`pnpm check` 和 `pnpm exec vitest run tests/guards tests/shell/screen tests/services/screen tests/core/screen`。记录每个实际覆盖的 DPI 和设备，缺真实多屏、Skydive 同组或硬件输入样本就明确标记未验证。
- [ ] 安装包内助手使用固定 resources 路径，构建时核验来源和版本，缺失、签名/完整性异常、协议不匹配时关闭桌面。非 Windows 不启动助手。退出、升级和卸载前撤销输入，重启无活动授权。演练仅禁用桌面且浏览器继续可用。确认发布候选后另跑完整压力测试。
