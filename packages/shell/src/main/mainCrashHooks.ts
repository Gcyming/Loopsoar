import { createCrashLog } from "./crashLog.js";
import { redactDeep } from "./logRedaction.js";

export interface CrashWebContents {
  getURL(): string;
  on(event: "render-process-gone", listener: (_event: unknown, details: unknown) => void): unknown;
}

export interface CrashHookApp {
  on(event: "child-process-gone", listener: (_event: unknown, details: unknown) => void): unknown;
  on(
    event: "web-contents-created",
    listener: (_event: unknown, contents: CrashWebContents) => void,
  ): unknown;
}

/** 主进程崩溃取证接线：入口只保留一次调用，具体事件与脱敏日志独立维护。 */
export function installMainCrashHooks(input: {
  dataDir: string;
  version: string;
  versions: { electron?: string; node: string };
  platform: string;
  arch: string;
  app: CrashHookApp;
}): void {
  const crashLog = createCrashLog({
    dataDir: input.dataDir,
    version: input.version,
    versions: input.versions,
    platform: input.platform,
    arch: input.arch,
  });
  const writeCrashLog = (kind: string, detail: unknown): void => {
    crashLog.write(kind, detail);
    console.error("[Loopsoar]", kind, redactDeep(detail));
  };
  process.on("uncaughtException", (err) =>
    writeCrashLog("uncaughtException", { message: err.message, stack: err.stack }),
  );
  process.on("unhandledRejection", (reason) =>
    writeCrashLog(
      "unhandledRejection",
      reason instanceof Error ? { message: reason.message, stack: reason.stack } : reason,
    ),
  );
  input.app.on("child-process-gone", (_event, details) => writeCrashLog("child-process-gone", details));
  input.app.on("web-contents-created", (_event, contents) => {
    contents.on("render-process-gone", (_evt, details) => {
      let url = "";
      try {
        url = contents.getURL();
      } catch {
        // 已销毁
      }
      writeCrashLog("render-process-gone", { url, ...(details as Record<string, unknown>) });
    });
  });
}
