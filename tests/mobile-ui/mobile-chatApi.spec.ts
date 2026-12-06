import { describe, expect, it } from "vitest";
import { createChatApi } from "loopsoar-mobile-ui/api/chatApi";
import type { HostHttp } from "loopsoar-mobile-ui/api/http";

interface Call {
  path: string;
  body: unknown;
}

function recorder(result: unknown, calls: Call[]): HostHttp {
  return {
    getJson: async <T>(): Promise<T> => {
      throw new Error("chatApi 不应发 GET");
    },
    postJson: async <T>(path: string, body: unknown): Promise<T> => {
      calls.push({ path, body });
      return result as T;
    },
  };
}

describe("createChatApi.send", () => {
  it("无 sessionId 的请求体只有 message（新会话由宿主分配）", async () => {
    const calls: Call[] = [];
    const api = createChatApi(recorder({ accepted: true, sessionId: "mobile-1", turn: 1 }, calls));
    expect(await api.send({ message: "你好" })).toEqual({ accepted: true, sessionId: "mobile-1", turn: 1 });
    expect(calls).toEqual([{ path: "/api/chat/send", body: { message: "你好" } }]);
  });

  it("带 sessionId + mode 透传；缺 sessionId 回包 → 抛错", async () => {
    const calls: Call[] = [];
    const api = createChatApi(recorder({ accepted: true, sessionId: "s-1", turn: 3 }, calls));
    await api.send({ message: "继续", sessionId: "s-1", mode: "plan" });
    expect(calls[0]).toEqual({
      path: "/api/chat/send",
      body: { message: "继续", sessionId: "s-1", mode: "plan" },
    });

    const broken = createChatApi(recorder({ accepted: true, turn: 1 }, []));
    await expect(broken.send({ message: "x" })).rejects.toThrow("宿主未返回会话 id");
  });
});

describe("createChatApi.stop", () => {
  it("带/不带 sessionId 的停止请求", async () => {
    const calls: Call[] = [];
    const api = createChatApi(recorder({ stopped: true }, calls));
    expect(await api.stop("s-1")).toEqual({ stopped: true });
    expect(await api.stop()).toEqual({ stopped: true });
    expect(calls).toEqual([
      { path: "/api/chat/stop", body: { sessionId: "s-1" } },
      { path: "/api/chat/stop", body: {} },
    ]);
    // stopped 缺失按 false（宿主对已结束轮次返回 false）
    const idle = createChatApi(recorder({}, []));
    expect(await idle.stop("s-1")).toEqual({ stopped: false });
  });
});
