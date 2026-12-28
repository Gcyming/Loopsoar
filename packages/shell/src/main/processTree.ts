/**
 * 进程树终止（一次性命令与常驻 Agent shell 共用）。
 *
 * Windows 用 taskkill /T /F；POSIX 依赖 detached spawn 后的独立进程组负 pid。
 * 单独成文件是为了让常驻 shell（lsh/persistentBash.ts）与 terminalTools.ts 共用，
 * 同时避免两者互相 import 形成循环依赖。
 */
import { spawnSync, type ChildProcess } from "node:child_process";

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
      // Wait for taskkill before returning. An async kill raced with pipe
      // teardown: Git Bash's launcher exited first, reparented its inner shell,
      // and left an orphan holding stdout/stderr open.
      const killed = spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 5_000,
      });
      if (killed.status === 0) return;
    } else {
      // POSIX：detached spawn 已建独立进程组，负 pid 一次带走整棵树
      process.kill(-pid, "SIGKILL");
      return;
    }
  } catch {
    // 落到底下的单进程兜底
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // 已退出
  }
}
