/**
 * 进程树终止（一次性命令与常驻 Agent shell 共用）。
 *
 * Windows 用 taskkill /T /F；POSIX 依赖 detached spawn 后的独立进程组负 pid。
 * 单独成文件是为了让常驻 shell（lsh/persistentBash.ts）与 terminalTools.ts 共用，
 * 同时避免两者互相 import 形成循环依赖。
 */
import { spawn, type ChildProcess } from "node:child_process";

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill("SIGKILL");
    } catch {
      // 已退出
    }
    return;
  }
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      // POSIX：detached spawn 已建独立进程组，负 pid 一次带走整棵树
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // 已退出
    }
  }
}
