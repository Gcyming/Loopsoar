/**
 * loopsoar-shell-js：零依赖、跑在 Node 里的 POSIX 风格 shell。
 *
 * 为什么存在：Android 上没有 bash，往 APK 里塞静态 bash 又会连带一串 .so，
 * 而 Android 7+ 的 linker 不从应用私有目录解析依赖——「缺失依赖」就是这么来的。
 * 把 shell 做成纯 JS，它就跑在已经存在的 Node 进程里：零外部二进制、零 ABI 依赖。
 */
export * from "./lexer.js";
export * from "./parser.js";
export * from "./expand.js";
export * from "./exec.js";
export * from "./builtins.js";
export * from "./prepass.js";
export * from "./session.js";