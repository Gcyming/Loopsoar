/**
 * 执行者交接提示的文案（纯函数）。
 *
 * 这一行文字是用户唯一能看到的「谁在跑、用谁的模型」的说明，
 * 所以必须区分内置执行（用 Loopsoar 配的供应商）与外部 CLI（用它自己的额度）。
 */
import { describe, expect, it } from "vitest";
import { handoffText, shouldAnnounceHandoff } from "../../packages/ui/src/useExecutorSwitch.ts";
import { shortModelName } from "../../packages/ui/src/modelGroups.ts";

describe("模型短名", () => {
  it("去掉 provider/ 前缀，只留模型名", () => {
    expect(shortModelName("opencode/hy4-flash-free")).toBe("hy4-flash-free");
    expect(shortModelName("opencode-go/deepseek-v4.1-flash")).toBe("deepseek-v4.1-flash");
    expect(shortModelName("gpt-5")).toBe("gpt-5");
    expect(shortModelName("")).toBe("");
    expect(shortModelName(undefined)).toBe("");
  });
});

describe("执行者交接提示", () => {
  it("内置智能体：说明回到 Loopsoar 自己的供应商", () => {
    const text = handoffText({
      id: "loopsoar",
      name: "Loopsoar",
      role: "浏览器优先的本地 AI Agent",
      description: null,
      builtin: true,
      loopId: "core-loop",
      toolCount: null,
      isDefault: false,
    });
    expect(text).toContain("Loopsoar");
    expect(text).toContain("供应商");
  });

  it("外部 CLI 智能体：明确「模型与额度走它自己」", () => {
    const text = handoffText({
      id: "opencode-cli",
      name: "OpenCode",
      role: "由 OpenCode 执行任务",
      description: null,
      builtin: false,
      loopId: null,
      toolCount: null,
      isDefault: false,
      cliKind: "opencode",
      cliBin: "C:/Users/me/opencode.cmd",
    });
    expect(text).toContain("OpenCode");
    expect(text).toContain("额度");
    expect(text).toContain("不介入");
  });
});

describe("执行者交接提示去重", () => {
  it("本来就是当前执行者时只修复写入，不再重复刷一条交接提示", () => {
    expect(shouldAnnounceHandoff(true, true)).toBe(false);
    expect(shouldAnnounceHandoff(false, true)).toBe(true);
    expect(shouldAnnounceHandoff(true, false)).toBe(true);
  });
});
