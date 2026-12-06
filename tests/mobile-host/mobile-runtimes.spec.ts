/**
 * 语言运行时只读暴露（A7 终端页要展示 node/python3 探测状态）：
 * GET /api/runtimes 与其余 /api/* 一样走 Bearer 鉴权；只探测不执行用户代码。
 */
import { describe, expect, it } from "vitest";
import { LanguageRuntimeRegistry } from "loopsoar-mobile-terminal";
import { api, startHost, stopHost, TEST_TOKEN } from "./helpers.ts";

describe("mobile-host 语言运行时探测", () => {
  it("无 token / 坏 token 一律 401（fail-closed）", async () => {
    const started = await startHost();
    try {
      const anonymous = await api(started.url, "/api/runtimes");
      expect(anonymous.status).toBe(401);
      expect(anonymous.json).toEqual({ error: "未授权" });

      const forged = await api(started.url, "/api/runtimes", { token: "forged-token" });
      expect(forged.status).toBe(401);
    } finally {
      await stopHost(started);
    }
  });

  it("带 token 返回 node/python3 探测结果（注册表可注入，判定确定）", async () => {
    const languageRegistry = new LanguageRuntimeRegistry({
      // 测试注入探针：node 可用、python3 不可用；不真的 spawn 进程。
      probe: async (runtime) =>
        runtime.key === "node" ? { ok: true } : { ok: false, reason: "测试注入：未安装" },
      now: () => 0,
    });
    const started = await startHost({ languageRegistry });
    try {
      const response = await api(started.url, "/api/runtimes", { token: TEST_TOKEN });
      expect(response.status).toBe(200);
      const runtimes = response.json.runtimes as Array<{
        key: string;
        label: string;
        command: string;
        available: boolean;
        reason?: string;
        suggestion?: string;
      }>;
      expect(runtimes.map((item) => item.key)).toEqual(["node", "python3"]);
      expect(runtimes[0]).toMatchObject({ key: "node", label: "Node.js", command: "node", available: true });
      expect(runtimes[1]).toMatchObject({ key: "python3", available: false, reason: "测试注入：未安装" });
      expect(runtimes[1]!.suggestion).toContain("python3");

      // 只读：调用后仍不产生工具/会话副作用。
      const sessions = await api(started.url, "/api/sessions", { token: TEST_TOKEN });
      expect(sessions.json).toEqual({ sessions: [] });
    } finally {
      await stopHost(started);
    }
  });

  it("缺省注册表自动探测内置运行时（node/python3 两条）", async () => {
    const started = await startHost();
    try {
      const response = await api(started.url, "/api/runtimes", { token: TEST_TOKEN });
      expect(response.status).toBe(200);
      const keys = (response.json.runtimes as Array<{ key: string; available: boolean }>).map((item) => item.key);
      expect(keys).toEqual(["node", "python3"]);
      for (const item of response.json.runtimes as Array<{ available: unknown }>) {
        expect(typeof item.available).toBe("boolean");
      }
    } finally {
      await stopHost(started);
    }
  });
});
