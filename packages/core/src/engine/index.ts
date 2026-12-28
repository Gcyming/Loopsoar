/**
 * 内核引擎（engine）：事件日志 + 会话投影。
 *
 * 定位：这是「内核与 UI 之间的一层」，不是第二套 Agent 实现。
 *   · 事实只有一个来源：EventLog（append-only）；
 *   · 状态只有一种算法：projectSession（纯函数）；
 *   · 传输只认一种形状：KernelEvent（seq 续读）。
 * 桌面（Electron IPC）、headless（stdio）、移动端（WS/HTTP）都只是同一份事件的搬运工。
 */
export * from "./events.js";
export * from "./session.js";
export * from "./transport.js";
export * from "./journal.js";
export * from "./toolBatch.js";
export * from "./policy.js";
export * from "./toolOutput.js";
export * from "./readCache.js";
export * from "./sessionTree.js";
export * from "./request.js";
export * from "./compaction.js";
export * from "./subagent.js";
export * from "./goal.js";
export * from "./eval.js";
export * from "./liveEval.js";
export * from "./recovery.js";
export * from "./status.js";
