/**
 * A1 配对与鉴权：配对码单次有效、token 持久复用、缺/错 token 一律 401（fail-closed）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HostAuth } from "../../packages/mobile-host/src/auth.ts";
import { api, startHost, stopHost, wsConnect, wsUrl } from "./helpers.ts";

describe("mobile-host 配对与 token 鉴权", () => {
  it("健康检查公开、不泄露 token；其余接口无 token 一律 401", async () => {
    const started = await startHost();
    try {
      const health = await api(started.url, "/api/health");
      expect(health.status).toBe(200);
      expect(health.json).toMatchObject({
        ok: true,
        service: "loopsoar-mobile-host",
        protocol: 2,
        // 注入了固定 token（测试/原生壳自动配对）时不再要求配对：旧实现硬编码 true，前端会误判「还没配对」
        pairRequired: false,
        paired: true,
      });
      // token 明文绝不出现在任何响应里
      expect(health.text.includes(started.host.auth.tokenValue)).toBe(false);

      for (const route of ["/api/events?sessionId=s1", "/api/sessions", "/api/view?sessionId=s1"]) {
        const res = await api(started.url, route);
        expect(res.status, route).toBe(401);
      }
      const bad = await api(started.url, "/api/sessions", { token: "definitely-wrong-token" });
      expect(bad.status).toBe(401);
      const malformed = await fetch(started.url + "/api/sessions", {
        headers: { authorization: "Token " + started.host.auth.tokenValue },
      });
      expect(malformed.status).toBe(401);
    } finally {
      await stopHost(started);
    }
  });

  it("配对码错 3 次仍可成功；正确码换 token 后同码立即失效（单次有效）", async () => {
    const started = await startHost({ pairingCode: "246810", pairing: true });
    try {
      expect(started.host.auth.code).toBe("246810");
      const before = await api(started.url, "/api/health");
      expect(before.json.paired).toBe(false);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const wrong = await api(started.url, "/api/pair", { body: { code: "135790" } });
        expect(wrong.status).toBe(401);
        expect(wrong.json.error).toBe("配对码无效");
      }
      const paired = await api(started.url, "/api/pair", { body: { code: "246810" } });
      expect(paired.status).toBe(200);
      const token = paired.json.token as string;
      expect(token).toBe(started.host.auth.tokenValue);

      // 同码第二次必须失败：不许一个码被两台设备换两次 token
      const replay = await api(started.url, "/api/pair", { body: { code: "246810" } });
      expect(replay.status).toBe(401);

      const ok = await api(started.url, "/api/sessions", { token });
      expect(ok.status).toBe(200);
      expect((await api(started.url, "/api/health")).json.paired).toBe(true);
    } finally {
      await stopHost(started);
    }
  });

  it("token 持久化：重启后同一 token 仍有效（用户只配对一次）", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-auth-"));
    try {
      const first = new HostAuth(dataDir);
      const persisted = first.tokenValue;
      expect(persisted.length).toBeGreaterThanOrEqual(32);

      const second = new HostAuth(dataDir);
      expect(second.tokenValue).toBe(persisted);
      expect(second.verify(persisted)).toBe(true);
      expect(second.verify("x")).toBe(false);
      expect(second.verify(null)).toBe(false);

      // 显式注入 token 时不落盘覆盖既有文件
      const injected = new HostAuth(dataDir, { token: "injected-token-0123456789abcdef" });
      expect(injected.verify("injected-token-0123456789abcdef")).toBe(true);
      expect(new HostAuth(dataDir).tokenValue).toBe(persisted);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("WS 升级必须带 token：缺 token 401，带 token 首帧 hello", async () => {
    const started = await startHost();
    try {
      await expect(wsConnect(wsUrl(started.url, "/ws"))).rejects.toThrow(/401/);
      await expect(wsConnect(wsUrl(started.url, "/ws", { token: "bad-token" }))).rejects.toThrow(/401/);

      const ws = await wsConnect(wsUrl(started.url, "/ws", { token: started.token }));
      try {
        const hello = await ws.next("hello");
        expect(hello).toMatchObject({
          protocol: 2,
          sessionId: null,
          cursor: 0,
          lastSeq: 0,
          needsResync: false,
          llm: { mode: "mock", configured: true },
        });
        ws.send({ type: "ping" });
        const pong = await ws.next("pong");
        expect(typeof pong.ts).toBe("number");
      } finally {
        ws.close();
      }
    } finally {
      await stopHost(started);
    }
  });
});
