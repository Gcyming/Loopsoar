/**
 * 进程树终止与等待：平台差异只在这里（POSIX 进程组 / Windows taskkill），
 * ExecEngine 与 TerminalManager 不含任何平台分支。
 */
import { spawn, type ChildProcess } from "node:child_process";

export interface KillableProcess {
  pid?: number;
  kill(signal?: NodeJS.Signals | number): boolean;
}

/**
 * 杀进程树：
 *   - POSIX：child 以 detached=true 启动 → 先 `kill(-pid, SIGKILL)` 带走整个进程组；
 *   - Windows：`taskkill /pid PID /T /F`；
 *   - 任何失败/不存在时回退 child.kill("SIGKILL")。
 */
export async function killProcessTree(child: KillableProcess): Promise<void> {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => resolve());
      killer.on("close", () => resolve());
    });
    try {
      child.kill("SIGKILL");
    } catch {
      /* 已退出 */
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
    return;
  } catch {
    /* 进程组不存在或权限不足 → 回退单进程 */
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* 已退出 */
  }
}

/**
 * 等待子进程退出（close）。若已退出立即返回；超时仍未退出返回 timedOut=true。
 * 注意：close 依赖 stdio 已关闭，spawn 之后必须 drain stdout/stderr。
 */
export function waitForExit(
  child: Pick<ChildProcess, "exitCode" | "signalCode" | "once">,
  timeoutMs = 5_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode, timedOut: false });
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ code: child.exitCode, signal: child.signalCode, timedOut: true });
    }, timeoutMs);
    timer.unref?.();
    (child as ChildProcess).once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, timedOut: false });
    });
  });
}