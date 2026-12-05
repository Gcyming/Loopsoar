/**
 * 浏览器内核策略（browser）：origin 级授权 + 动作类别 + 控制权状态机。
 *
 * 为什么放在 core 而不是 shell：
 *   Electron 只是「当前唯一的浏览器后端」。同一套策略必须能在 CDP 后端、headless 后端、
 *   未来的移动端（WebView/远程浏览器）上原样生效，所以判定必须是纯逻辑、可单测、零 Electron。
 */
export * from "./policy.js";
export * from "./grants.js";
export * from "./control.js";
