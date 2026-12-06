/**
 * loopsoar-mobile-terminal：手机专用双用途 Terminal 包。
 *
 * 两个用途共用一个引擎：
 *   · Agent 面：ops_bash / ops_run_code → ExecEngine（非 PTY，流式 + 截断 + 超时杀树）；
 *   · 用户面：TerminalManager（v1 管道持久终端）+ WS 协议（protocol.ts）。
 * 平台差异全部在 ShellProfileRegistry / LanguageRuntimeRegistry / processTree 适配层。
 */
export * from "./execEngine.js";
export * from "./execFormat.js";
export * from "./languages.js";
export * from "./opsBash.js";
export * from "./opsRunCode.js";
export * from "./paths.js";
export * from "./persistentTerminal.js";
export * from "./processTree.js";
export * from "./protocol.js";
export * from "./shellProfiles.js";
export * from "./text.js";
export * from "./env.js";
