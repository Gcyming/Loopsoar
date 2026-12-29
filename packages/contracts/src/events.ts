/**
 * 全局事件名清单（单一产地）。
 * 从 schemas.ts 抽出以控制单文件体积；schemas.ts 继续 re-export，保持既有 import 不变。
 */
export const EVENTS = [
  "chat:stream:chunk",
  "chat:stream:reasoning",
  "chat:stream:tool",
  "chat:stream:tool_start",
  "chat:stream:progress",
  "chat:stream:done",
  "chat:stream:error",
  "chat:stream:heartbeat",
  "chat:running",
  "chat:steer:applied",
  /** 会话运行控制状态：{ sessionId, paused }（暂停/恢复时推送，多窗口同步）。 */
  "chat:pauseState",
  "perm:request",
  "perm:resolved",
  "browser:tabs",
  "chat:taskForked",
  "browser:downloads",
  "memory:updated",
  "rules:updated",
  "extensions:updated",
  /** 扩展 worker → 自身富 UI 视图的消息（按 extensionId/viewId 路由；UI 只转发给对应 iframe）。 */
  "extensions:viewMessage",
  "skills:updated",
  /** 智能体档案增删改后推送（设置页与外部 CLI 视图刷新；payload 为空即可）。 */
  "agents:updated",
  "mcp:updated",
  "terminal:data",
  "terminal:exit",
  "terminal:state",
  "ask:user",
  "ask:resolved",
  "loop:fallback",
  "loop:changed",
  "chrome:popoverAction",
  /** 浏览器网页 preload 请求打开本机密码库整页（不携带任何凭据）。 */
  "credentials:openManager",
  "chrome:popoverClosed",
  "chrome:dismissPopovers",
  "chrome:devToolsPanel",
  /**
   * 网页视图获得键盘焦点时按下的浏览器快捷键（WebContentsView 焦点不在主窗口，
   * 主窗口 window keydown 收不到）：{ action: "new-tab" | "reopen-tab" | "close-tab" | "reload" | "mute-tab" | "duplicate-tab" }。
   * 渲染层据此执行与主窗口完全相同的标签动作。
   */
  "browser:shortcut",
  /**
   * Agent 正在操控浏览器的实时活动（{ sessionId?, tool, phase: "start" | "end" }）。
   * 渲染层据此：① 当前会话只在动作期间显示浏览器边框呼吸灯；② 把操作中的标签切到可见。
   * 注意：跨会话只更新「该会话正在忙」的状态，绝不切走用户正在看的会话（会话隔离）。
   */
  "chrome:agentActivity",
  /** 一轮对话开始/结束（Agent 接管网页的窗口期）：呼吸灯与接管锁共用这个生命周期。 */
  "chrome:agentWindowClosed",
  "chrome:agentWindowIconMode",
  "chrome:agentWindowTransition",
  /**
   * Agent 首次打开网页前的「会话窗口布局」安排（第二阶段 Slice E · 功能②）：
   * 壳层询问/记忆完成后推送 { mode: "docked" | "agentWindow"; sessionId?; reason? }，
   * 渲染层据此执行真正的窗口动作（收小窗 / 恢复右侧常驻）。
   */
  "chrome:applyLayout",
  /**
   * 内核事件推送（engine/EventLog 的批量增量）：
   * { events: KernelEvent[], cursor, lastSeq }。渲染层按 seq 续读并投影，
   * 断线/刷新/新窗口都能从 cursor 补齐——这是「多端只做 UI」的数据通路。
   * 注意：与同名的 IPC 请求通道（kernel:events）不是一回事，后者用于主动拉取历史窗口。
   */
  "kernel:push",
  "chat:compacted",
  /** 定时任务列表/运行记录发生变化（UI 刷新面板；payload 为空即可）。 */
  "schedule:updated",
  /** 主进程 → UI 输入框：把选中文本/页面操作变成可编辑提示（不自动发送）。 */
  "ui:compose",
  /** 主进程 → UI：打开设置指定分区（托盘菜单「打开定时任务」）。 */
  "ui:openSettings",
  /** 主进程 → UI：一次性提示（文档转换失败等）；由 App 转成壳层 Toast。 */
  "ui:notice",
  /** 自动更新状态变化（idle/checking/available/downloading/downloaded/error/disabled）。 */
  "update:state",
  /** 本机屏幕操作状态（仅主窗口 owner 接收；不含原始帧、文本、URL 或坐标）。 */
  "screen:status",
] as const;

/** Type for event names (string literal union). */
export type EventName = typeof EVENTS[number];
