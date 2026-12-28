/**
 * 自动更新门禁（发布阶段 §6.2）：只有下载完成、且没有 Agent 回合在跑时才允许安装。
 */
import { describe, expect, it } from "vitest";
import {
  canCancelUpdate,
  canCheckForUpdate,
  canDownloadUpdate,
  canInstallUpdate,
} from "../../packages/shell/src/main/updatePolicy.js";

describe("canInstallUpdate", () => {
  it("未下载/未启用都拒绝", () => {
    expect(canInstallUpdate({ state: "disabled" }, false).ok).toBe(false);
    expect(canInstallUpdate({ state: "available" }, false).ok).toBe(false);
    expect(canInstallUpdate({ state: "downloading" }, false).ok).toBe(false);
    expect(canInstallUpdate({ state: "cancelling" }, false).ok).toBe(false);
    expect(canInstallUpdate({ state: "downloaded" }, false).ok).toBe(true);
  });

  it("Agent 运行中禁止安装（不允许静默重启打断任务）", () => {
    const decision = canInstallUpdate({ state: "downloaded" }, true);
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.error).toContain("Agent 正在运行");
  });
});

describe("按钮可用性", () => {
  it("检查：disabled/checking/downloading/cancelling/downloaded/installing 不可点", () => {
    expect(canCheckForUpdate({ state: "disabled" })).toBe(false);
    expect(canCheckForUpdate({ state: "checking" })).toBe(false);
    expect(canCheckForUpdate({ state: "downloading" })).toBe(false);
    expect(canCheckForUpdate({ state: "cancelling" })).toBe(false);
    expect(canCheckForUpdate({ state: "downloaded" })).toBe(false);
    expect(canCheckForUpdate({ state: "installing" })).toBe(false);
    expect(canCheckForUpdate({ state: "idle" })).toBe(true);
    expect(canCheckForUpdate({ state: "not-available" })).toBe(true);
    expect(canCheckForUpdate({ state: "available" })).toBe(true);
    expect(canCheckForUpdate({ state: "error", errorStage: "check" })).toBe(true);
    expect(canCheckForUpdate({ state: "error", errorStage: "download" })).toBe(true);
    expect(canCheckForUpdate({ state: "error", errorStage: "install" })).toBe(false);
  });

  it("下载：available 或下载失败且版本仍明确时可重试", () => {
    expect(canDownloadUpdate({ state: "available" })).toBe(true);
    expect(canDownloadUpdate({ state: "idle" })).toBe(false);
    expect(canDownloadUpdate({ state: "error", errorStage: "download", version: "1.2.3" })).toBe(true);
    expect(canDownloadUpdate({ state: "error", errorStage: "download" })).toBe(false);
    expect(canDownloadUpdate({ state: "error", errorStage: "check", version: "1.2.3" })).toBe(false);
  });

  it("取消：只有 downloading 可取消", () => {
    expect(canCancelUpdate({ state: "downloading" })).toBe(true);
    expect(canCancelUpdate({ state: "cancelling" })).toBe(false);
    expect(canCancelUpdate({ state: "available" })).toBe(false);
    expect(canCancelUpdate({ state: "downloaded" })).toBe(false);
  });
});
