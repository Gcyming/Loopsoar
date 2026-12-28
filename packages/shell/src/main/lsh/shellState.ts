/**
 * lsh 会话状态与复制/导出规则。
 *
 * 与执行器拆开后可被内建、会话与测试安全引用，也避免 exec.ts 超过模块预算。
 */
import type { Command } from "./parse.js";

export interface ShellState {
  cwd: string;
  env: Record<string, string>;
  lastCode: number;
  positional: string[];
  functions: Map<string, Command>;
  aliases: Map<string, string>;
  errexit: boolean;
  xtrace: boolean;
  locals: { name: string; previous: string | undefined }[];
  pendingExit?: number;
  fds: Map<number, { path: string; append: boolean }>;
}

/** 共享字符游标：while/read、-n、-d 与嵌套函数都消费同一份输入。 */
export interface StdinCursor {
  text: string;
  pos: number;
}

export function copyState(state: ShellState): ShellState {
  return {
    cwd: state.cwd,
    env: { ...state.env },
    lastCode: state.lastCode,
    positional: [...state.positional],
    functions: new Map(state.functions),
    aliases: new Map(state.aliases),
    errexit: state.errexit,
    xtrace: state.xtrace,
    locals: [...state.locals],
    fds: new Map(state.fds),
  };
}

/** 子进程环境只带显式导出变量；数组和 LSH_* 内部控制键永不外泄。 */
export function childEnvironment(env: Record<string, string>): Record<string, string> {
  const exported: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("LSH_") || key.includes("[")) continue;
    if (env["LSH_DECL:a:" + key] === "1" || env["LSH_DECL:A:" + key] === "1") continue;
    if (env["LSH_EXPORT:" + key] === "1") exported[key] = value;
  }
  return exported;
}

export function createState(cwd: string, env: Record<string, string>): ShellState {
  const stateEnv = { ...env };
  for (const key of Object.keys(stateEnv)) {
    if (!key.startsWith("LSH_") && !key.includes("[")) stateEnv["LSH_EXPORT:" + key] = "1";
  }
  return {
    cwd,
    env: stateEnv,
    lastCode: 0,
    positional: [],
    functions: new Map(),
    aliases: new Map(),
    errexit: false,
    xtrace: false,
    locals: [],
    fds: new Map(),
  };
}
