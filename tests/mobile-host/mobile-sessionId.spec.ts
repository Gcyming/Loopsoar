/**
 * sessionId 是路径/日志文件名的一部分：只接受安全字符，非法一律 400，绝不“修正后使用”。
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { RunLogStore } from "../../packages/mobile-host/src/runLog.ts";
import { sanitizeSessionId } from "../../packages/mobile-host/src/sessionId.ts";
import { api, startHost, stopHost } from "./helpers.ts";

describe("sessionId 净化与路径穿越拒绝", () => {
  it("sanitizeSessionId：合法原样返回，非法返回 null", () => {
    for (const good of ["s1", "session-1", "A.b_c-9", "a".repeat(120)]) {
      expect(sanitizeSessionId(good), good).toBe(good);
    }
    for (const bad of [
      "",
      " ",
      ".",
      "..",
      "../etc/passwd",
      "..\\windows",
      "a/b",
      "a\\b",
      "-abc",
      ".hidden",
      "a b",
      "会话",
      "s1\n",
      "a".repeat(121),
      null,
      undefined,
    ]) {
      expect(sanitizeSessionId(bad as any), String(bad)).toBeNull();
    }
  });

  it("RunLogStore.fileOf 只落在 dataDir/runs 内（净化后的 id）", () => {
    const store = new RunLogStore("/tmp/loopsoar-runlog-unit");
    expect(store.fileOf("s1")).toBe(path.join("/tmp/loopsoar-runlog-unit", "runs", "s1.jsonl"));
  });

  it("所有带 sessionId 的 HTTP 入口：非法 id 返回 400 且不创建会话", async () => {
    const started = await startHost();
    try {
      const auth = { token: started.token };
      for (const route of [
        "/api/events?sessionId=" + encodeURIComponent("../etc/passwd"),
        "/api/events",
        "/api/view?sessionId=" + encodeURIComponent(".."),
        "/api/view",
      ]) {
        const res = await api(started.url, route, auth);
        expect(res.status, route).toBe(400);
      }
      const send = await api(started.url, "/api/chat/send", {
        ...auth,
        body: { sessionId: "../escape", message: "你好" },
      });
      expect(send.status).toBe(400);
      const stop = await api(started.url, "/api/chat/stop", {
        ...auth,
        body: { sessionId: "evil/../x" },
      });
      expect(stop.status).toBe(400);
      // 没有会话被创建
      const sessions = await api(started.url, "/api/sessions", auth);
      expect(sessions.json.sessions).toEqual([]);
      // 也没有文件被写到 runs/ 之外（目录里最多空）
      const names = (await import("node:fs")).readdirSync(path.join(started.dataDir, "runs"));
      expect(names).toEqual([]);
    } finally {
      await stopHost(started);
    }
  });

  it("WS 的 sessionId 同样校验：非法升级返回 400", async () => {
    const started = await startHost();
    try {
      const { wsConnect, wsUrl } = await import("./helpers.ts");
      await expect(
        wsConnect(wsUrl(started.url, "/ws", { token: started.token, sessionId: "../x" })),
      ).rejects.toThrow(/400/);
    } finally {
      await stopHost(started);
    }
  });
});
