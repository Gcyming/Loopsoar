/**
 * LanguageRuntime 注册表：真实探测 node / python3，注册表式扩展，未注册/缺失要能解释。
 */
import { describe, expect, it } from "vitest";

import { createLanguageRuntimeRegistry } from "loopsoar-mobile-terminal";

describe("语言运行时注册表", () => {
  it("本机 node / python3 真探测可用，且按 priority 排序", async () => {
    const registry = createLanguageRuntimeRegistry({ baseEnv: process.env });
    const all = await registry.detectAll();
    const byKey = new Map(all.map((x) => [x.key, x]));
    expect(byKey.get("node")?.available, byKey.get("node")?.reason).toBe(true);
    expect(byKey.get("python3")?.available, byKey.get("python3")?.reason).toBe(true);
    expect((await registry.available()).map((r) => r.key)).toEqual(["node", "python3"]);
  });

  it("未注册运行时返回 unavailable + 可用清单建议", async () => {
    const registry = createLanguageRuntimeRegistry({ baseEnv: process.env });
    const result = await registry.detect("ruby");
    expect(result.available).toBe(false);
    expect(result.reason).toContain("未注册");
    expect(result.suggestion).toContain("node");
  });

  it("register 可扩展新运行时（如 bun/deno/ruby 同构），unregister 后消失", async () => {
    const registry = createLanguageRuntimeRegistry({ baseEnv: process.env });
    registry.register({
      key: "extra-node",
      label: "Node (extension)",
      command: process.execPath,
      probeArgs: ["--version"],
      execArgs: (file) => [file],
      fileExtension: ".mjs",
      encoding: "utf-8",
      priority: 5,
    });
    expect(registry.get("extra-node")?.label).toBe("Node (extension)");
    expect((await registry.detect("extra-node")).available).toBe(true);
    expect(registry.unregister("extra-node")).toBe(true);
    expect(registry.unregister("extra-node")).toBe(false);
    expect(registry.get("extra-node")).toBeUndefined();
  });

  it("缺失的解释器探测失败并带替代建议", async () => {
    const registry = createLanguageRuntimeRegistry({ baseEnv: process.env });
    registry.register({
      key: "ghost",
      label: "Ghost",
      command: "loopsoar-no-such-runtime-xyz",
      probeArgs: ["--version"],
      execArgs: (file) => [file],
      fileExtension: ".txt",
      encoding: "utf-8",
      suggestion: "可改用 node 或 python3",
      priority: 99,
    });
    const result = await registry.detect("ghost");
    expect(result.available).toBe(false);
    expect(result.suggestion).toBe("可改用 node 或 python3");
  });
});
