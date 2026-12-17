/**
 * 桌面端把「自己」交给网关的适配层（gatewayHost）——映射正确性与并发闸门。
 *
 * 这里守的是两件容易出事的事：
 *   · 投影来源优先级：内核投影优先，磁盘兜底。反过来会让"正在跑"的会话显示上一轮的旧答案。
 *   · 同一会话只能跑一轮：ChatService 不可重入，远程连点两次必须 409，否则两轮回答交错写进同一条流。
 */
import { afterEach, describe, expect, it } from "vitest";
import type { KernelProjection } from "../../packages/core/src/engine/events.ts";
import { createShellGatewayHost } from "../../packages/shell/src/main/gatewayHost.ts";
import { readGatewayPrefs } from "../../packages/shell/src/main/remoteGateway.ts";
import type { PersistedSession, SessionMeta } from "../../packages/shell/src/main/sessionStore.ts";

function meta(id: string, over: Partial<SessionMeta> = {}): SessionMeta {
  return { id, title: "会话 " + id, updatedAt: 100, preview: "", messageCount: 2, ...over };
}

function persisted(id: string, texts: string[] = ["用户问题", "助手回答"]): PersistedSession {
  return {
    sessionId: id,
    updatedAt: 200,
    messages: texts.map((text, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text, ts: i })),
  };
}

function projection(sessionId: string, finalText: string): KernelProjection {
  return {
    sessionId,
    status: "running",
    turn: 3,
    step: 2,
    finalText,
    reasoning: "",
    tools: [{ name: "file_read", status: "ok" } as never],
    progress: [],
    context: null,
    usage: null,
    lastSeq: 42,
  };
}

interface Rig {
  host: ReturnType<typeof createShellGatewayHost>;
  sessions: Map<string, PersistedSession>;
  projections: Map<string, KernelProjection>;
  release: () => void;
  started: string[];
}

function rig(): Rig {
  const sessions = new Map<string, PersistedSession>([["s1", persisted("s1")]]);
  const projections = new Map<string, KernelProjection>();
  const started: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = createShellGatewayHost({
    version: "0.0.2",
    sessions: {
      list: () => [meta("s1"), meta("s2", { updatedAt: 50, messageCount: 0 })],
      get: (id) => sessions.get(id) ?? null,
    },
    kernel: { view: (id) => projections.get(id) ?? null },
    chat: {
      stream: async (input: { message: string; sessionId?: string }) => {
        started.push(input.sessionId ?? "?");
        await gate; // 一直挂到 release()：模拟"这一轮还在跑"
        return { ok: true };
      },
    },
  });
  return { host, sessions, projections, release, started };
}

afterEach(() => {
  // 每个用例都释放闸门，避免悬挂的 promise 影响后续断言
});

describe("gatewayHost：会话列表", () => {
  it("messageCount 映射成 turns，标题/更新时间原样透传", async () => {
    const r = rig();
    const list = await r.host.listSessions();
    expect(list).toEqual([
      { id: "s1", title: "会话 s1", updatedAt: 100, turns: 2, status: "idle" },
      { id: "s2", title: "会话 s2", updatedAt: 50, turns: 0, status: "idle" },
    ]);
  });

  it("会话正在跑时状态是 running（远程侧据此显示「生成中」）", async () => {
    const r = rig();
    void r.host.sendChat("s1", "开始");
    const list = await r.host.listSessions();
    expect(list.find((s) => s.id === "s1")?.status).toBe("running");
    r.release();
  });
});

describe("gatewayHost：会话投影", () => {
  it("优先用内核投影（finalText/lastSeq 来自内核，不是磁盘旧文本）", async () => {
    const r = rig();
    r.projections.set("s1", projection("s1", "内核里的最新回答"));
    const view = await r.host.viewSession("s1");
    expect(view).toMatchObject({ sessionId: "s1", status: "running", finalText: "内核里的最新回答", lastSeq: 42 });
    expect(view?.tools[0]).toMatchObject({ name: "file_read", status: "ok" });
  });

  it("内核没有时退回磁盘最后一条助手消息", async () => {
    const r = rig();
    const view = await r.host.viewSession("s1");
    expect(view).toMatchObject({ sessionId: "s1", finalText: "助手回答", lastSeq: 0 });
  });

  it("两次都不知道就是 null（不伪造空状态）", async () => {
    const r = rig();
    expect(await r.host.viewSession("不存在")).toBeNull();
  });
});

describe("gatewayHost：对话", () => {
  it("未知会话返回 null（网关映射成 404）", async () => {
    const r = rig();
    expect(await r.host.sendChat("不存在", "hi")).toBeNull();
  });

  it("立即返回 turnId，不阻塞等这一轮跑完", async () => {
    const r = rig();
    const out = await r.host.sendChat("s1", "读一下 README");
    expect(out?.turnId).toMatch(/^remote-/);
    expect(r.started).toEqual(["s1"]);
    r.release();
  });

  it("同一会话连点两次被挡（409），第二次不会真的开跑", async () => {
    const r = rig();
    await r.host.sendChat("s1", "第一句");
    await expect(r.host.sendChat("s1", "第二句")).rejects.toThrow(/正在生成中/);
    expect(r.started).toEqual(["s1"]);
    r.release();
  });

  it("这一轮结束后可以再发（busy 被 finally 清掉）", async () => {
    const r = rig();
    await r.host.sendChat("s1", "第一句");
    r.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const again = await r.host.sendChat("s1", "第二句");
    expect(again?.turnId).toMatch(/^remote-/);
  });
});

describe("readGatewayPrefs：从整份偏好里收敛两项", () => {
  it("缺省关 + 默认端口 + 执行面关 + 不自启", () => {
    expect(readGatewayPrefs({})).toEqual({ enabled: false, port: 8471, execEnabled: false, launchAtLogin: false });
    expect(readGatewayPrefs(null)).toEqual({ enabled: false, port: 8471, execEnabled: false, launchAtLogin: false });
  });

  it("打开才 enabled；端口非法回落默认；执行面与自启各自独立", () => {
    expect(readGatewayPrefs({ gatewayEnabled: true, gatewayPort: 9000 })).toEqual({ enabled: true, port: 9000, execEnabled: false, launchAtLogin: false });
    expect(readGatewayPrefs({ gatewayExecEnabled: true }).execEnabled).toBe(true);
    expect(readGatewayPrefs({ gatewayEnabled: true, gatewayExecEnabled: "yes" }).execEnabled).toBe(false);
    // 自启与网关开关无关：关着网关也能自启（就为了让它开机后在托盘里把网关拉起来）
    expect(readGatewayPrefs({ launchAtLogin: true })).toMatchObject({ enabled: false, launchAtLogin: true });
    expect(readGatewayPrefs({ gatewayEnabled: true, gatewayPort: 80 }).port).toBe(8471);
    expect(readGatewayPrefs({ gatewayEnabled: true, gatewayPort: 70000 }).port).toBe(8471);
    expect(readGatewayPrefs({ gatewayEnabled: "yes" }).enabled).toBe(false);
  });
});
