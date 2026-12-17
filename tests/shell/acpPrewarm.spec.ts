/**
 * 常驻预热：把接入过的 CLI 当启动加载项。
 *
 * 实测收益（opencode）：prewarm 3642ms → 之后读模型 59ms / 读档位 11~17ms。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("ACP 常驻预热", () => {
  it("壳层提供预热与探测会话复用", () => {
    const text = read("packages/shell/src/main/acpRunner.ts");
    expect(text).toContain("export async function prewarmAcp");
    expect(text).toContain("probeSessions");
    expect(text).toContain("probeConfigOptions");
  });

  it("空闲 30 分钟后回收（不留下整夜挂着的进程）", () => {
    const text = read("packages/shell/src/main/acpRunner.ts");
    expect(text).toContain("IDLE_TTL_MS");
    expect(text).toContain("30 * 60 * 1000");
  });

  it("启动时预热已接入的 CLI（延迟执行，不挡首屏）", () => {
    expect(read("packages/ui/src/useAgentPrewarm.ts")).toContain("prewarm({})");
    expect(read("packages/ui/src/useAgentPrewarm.ts")).toContain("1500");
    expect(read("packages/ui/src/App.tsx")).toContain("useAgentPrewarm(api)");
  });

  it("只预热有 ACP 的（文本模式没有常驻概念）", () => {
    expect(read("packages/shell/src/main/domains/agents.ts")).toContain("acpCommandFor(profile.cliKind)");
  });
});
