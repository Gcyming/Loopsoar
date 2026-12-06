/**
 * A7 终端桥：/ws/terminal 必须带 token；协议帧透传到 TerminalManager；坏帧回 terminal.error 而不是断连。
 */
import { describe, expect, it } from "vitest";
import { startHost, stopHost, wsConnect, wsUrl } from "./helpers.ts";

describe("mobile-host 终端 WS 桥", () => {
  it("无 token 拒绝升级；带 token 可查询 profiles", async () => {
    const started = await startHost();
    try {
      await expect(wsConnect(wsUrl(started.url, "/ws/terminal"))).rejects.toThrow(/401/);

      const ws = await wsConnect(wsUrl(started.url, "/ws/terminal", { token: started.token }));
      try {
        ws.send({ type: "terminal.profiles", requestId: "req-profiles" });
        const frame = await ws.next("terminal.profiles");
        expect(frame.requestId).toBe("req-profiles");
        expect(Array.isArray(frame.profiles)).toBe(true);

        // 坏帧：协议层错误以 terminal.error 回传，连接保持可用
        ws.send({ type: "terminal.bogus" });
        const error = await ws.next("terminal.error");
        expect(error.code).toBe("unknown_type");

        ws.send({ type: "ping" });
        await ws.next("terminal.error", 500).catch(() => undefined);
      } finally {
        ws.close();
      }
    } finally {
      await stopHost(started);
    }
  });

  it("非法 sessionId：升级阶段 400，不允许把会话 id 带进终端管理器", async () => {
    const started = await startHost();
    try {
      await expect(
        wsConnect(wsUrl(started.url, "/ws/terminal", { token: started.token, sessionId: "../evil" })),
      ).rejects.toThrow(/400/);
    } finally {
      await stopHost(started);
    }
  });
});
