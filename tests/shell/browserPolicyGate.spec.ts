/**
 * 浏览器策略闸（壳层适配）：把 core 的 origin 判定接在工具执行之前。
 *
 * 这一层的价值不是"再判一次"，而是让判定看的是**实际页面**：
 *   · 模型可以在参数里写一个地址，实际标签停在另一个地址——判定必须以标签的真实 URL 为准；
 *   · 没配策略来源时完全不介入（既有行为不因引入内核而收紧或放松）；
 *   · 拒绝必须带机器可读的码（DENIED），而不是让模型正则解析中文。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { installPolicyGate, policyGateTools, targetUrlFor, verdictToResult } from "../../packages/shell/src/main/browserTools/policyGate.ts";
import { decideBrowserAction } from "../../packages/core/src/browser/index.ts";

function makeRegistry(names: string[]) {
  const called: string[] = [];
  const registry = new ToolRegistry();
  for (const name of names) {
    registry.register({
      name,
      description: name,
      permissions: { browser: true },
      schema: z.object({}),
      execute: async () => {
        called.push(name);
        return { ok: true, content: `${name} done` };
      },
    });
  }
  return { registry, called };
}

const tabs = [{ id: "t1", url: "https://example.com/page" }];
function hostWith(url: string | null) {
  return {
    listTabs: () => (url ? [{ id: "t1", url }] : []),
    activeTabId: () => (url ? "t1" : null),
  } as any;
}

const ctx = { agentId: "loopsoar", sessionId: "s1", platform: {}, params: {} } as any;

describe("policyGate：以实际页面为准执行内核判定", () => {
  it("工具清单来自内核动作表（新增工具自动纳入，不用改这里）", () => {
    const names = policyGateTools();
    expect(names).toContain("browser_click");
    expect(names).toContain("browser_navigate");
    expect(names).not.toContain("web_fetch");
  });

  it("无策略来源 = 完全不介入（保持既有行为）", async () => {
    const { registry, called } = makeRegistry(["browser_click"]);
    installPolicyGate(registry, () => hostWith("https://example.com/"), {} as any, () => null);
    const result = await registry.get("browser_click")!.execute(ctx);
    expect(result.ok).toBe(true);
    expect(called).toEqual(["browser_click"]);
  });

  it("deny 时工具不执行，并返回 DENIED + 内核原因", async () => {
    const { registry, called } = makeRegistry(["browser_click"]);
    installPolicyGate(registry, () => hostWith("chrome://settings"), {} as any, () => ({
      defaultActions: ["read", "click"],
    }));
    const result = await registry.get("browser_click")!.execute(ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("DENIED");
    expect(result.content).toContain("INTERNAL_PAGE");
    expect(called).toEqual([]);
  });

  it("navigate 判定的是目标地址，而不是当前页", async () => {
    const { registry, called } = makeRegistry(["browser_navigate"]);
    installPolicyGate(registry, () => hostWith("https://safe.example/"), {} as any, () => ({
      defaultActions: ["read", "navigate"],
    }));
    const navCtx = { ...ctx, params: { url: "http://169.254.169.254/latest/meta-data/" } };
    const result = await registry.get("browser_navigate")!.execute(navCtx);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("PRIVATE_NETWORK");
    expect(called).toEqual([]);
  });

  it("策略来源抛错时按不介入处理（策略故障不阻断正常浏览）", async () => {
    const { registry, called } = makeRegistry(["browser_click"]);
    installPolicyGate(registry, () => hostWith("https://a.example/"), {} as any, () => {
      throw new Error("settings unreadable");
    });
    const result = await registry.get("browser_click")!.execute(ctx);
    expect(result.ok).toBe(true);
    expect(called).toEqual(["browser_click"]);
  });

  it("targetUrlFor：navigate 用参数地址，只读动作回落当前页", () => {
    expect(targetUrlFor("browser_navigate", { url: "https://x.example/a" }, "https://y.example/")).toBe("https://x.example/a");
    expect(targetUrlFor("browser_snapshot", {}, "https://y.example/")).toBe("https://y.example/");
    expect(targetUrlFor("browser_navigate", { url: "not a url" }, "https://y.example/")).toBeNull();
  });

  it("verdictToResult：allow 返回 null；confirm 也按拒绝（无 UI 时不得假确认）", () => {
    const allowed = decideBrowserAction("https://a.example/", "read", { defaultActions: ["read"] });
    expect(verdictToResult(allowed, "browser_snapshot")).toBeNull();
    const confirming = decideBrowserAction("https://a.example/", "payment", {
      defaultActions: ["payment"],
      sensitiveConfirm: true,
    });
    const result = verdictToResult(confirming, "browser_click");
    expect(result?.ok).toBe(false);
    expect(result?.content).toContain("需要你确认");
  });
});
