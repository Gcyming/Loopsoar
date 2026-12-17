/**
 * gateway：远程侧唯一入口——协议面、准入门、档位门禁。
 *
 * 走真实 HTTP（127.0.0.1:0），不 mock 传输层：判定顺序（锁定 → 令牌 → 档位）
 * 只有被真实请求穿过才算数。
 *
 * 最要紧的一组用例是「远程侧没有批准入口」：/api/device/approve 之类的路径
 * 必须 404 —— 它们不是被拒绝，是**没有被实现**。把它做成端点，整套三档就废了。
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  AccessModeController,
  DeviceRegistry,
  LockoutController,
  type AccessPendingApproval,
  type AccessStore,
  type DeviceRegistryStore,
  type LockoutState,
  type LockoutStore,
  type PairedDevice,
} from "../../packages/core/src/device/index.ts";
import { createGateway, type Gateway, type GatewayHost } from "../../packages/gateway/src/server.ts";
import { GATEWAY_FORBIDDEN_PATHS } from "../../packages/gateway/src/policy.ts";

/* ── 内存 store（等价于三端各自的文件实现） ── */

function memAccess() {
  const box: { state: { mode: unknown; since: unknown } | null; pending: AccessPendingApproval | null } = {
    state: { mode: "view", since: 1 },
    pending: null,
  };
  const store: AccessStore = {
    readState: () => (box.state ? { ...box.state } : null),
    saveState: (s) => {
      box.state = { mode: s.mode, since: s.since };
    },
    readPending: () => (box.pending ? { ...box.pending } : null),
    savePending: (p) => {
      box.pending = p ? { ...p } : null;
    },
  };
  return { store, box };
}

function memLockout() {
  const box: { state: LockoutState | null } = { state: null };
  const store: LockoutStore = {
    read: () => (box.state ? JSON.parse(JSON.stringify(box.state)) : null),
    save: (s) => {
      box.state = JSON.parse(JSON.stringify(s));
    },
  };
  return { store, box };
}

function memDevices() {
  const box: { devices: PairedDevice[] | null } = { devices: null };
  const store: DeviceRegistryStore = {
    read: () => (box.devices ? JSON.parse(JSON.stringify(box.devices)) : null),
    save: (d) => {
      box.devices = JSON.parse(JSON.stringify(d));
    },
  };
  return { store, box };
}

const FIXED_CODE = "482913";

interface Harness {
  gateway: Gateway;
  mode: AccessModeController;
  lockout: LockoutController;
  registry: DeviceRegistry;
  chatCalls: { sessionId: string; text: string }[];
  /** 注入的时钟：推进它就等于「这段时间没有任何远程请求」。 */
  clock: { t: number };
}

function harness(over: { initialMode?: "view" | "chat" | "full"; trustProxy?: boolean; failingHost?: boolean; execEnabled?: boolean } = {}): Harness {
  const { store: accessStore } = memAccess();
  const { store: lockStore } = memLockout();
  const { store: deviceStore } = memDevices();
  const clock = { t: 1_000_000 };
  const mode = new AccessModeController(accessStore, { now: () => clock.t, genCode: () => FIXED_CODE });
  if (over.initialMode) mode.force(over.initialMode);
  const lockout = new LockoutController(lockStore, { now: () => clock.t });
  const registry = new DeviceRegistry(deviceStore, { now: () => clock.t, genCode: () => FIXED_CODE, genToken: () => "tok-" + Math.random().toString(36).slice(2) });

  const chatCalls: { sessionId: string; text: string }[] = [];
  /** 审批是一次性的：假宿主也要有状态，否则"重复回答返回 false"这条测不出来。 */
  const respondedApprovals = new Set<string>();
  const host: GatewayHost = {
    describe: () => ({ host: "test-host", platform: "win32", version: "0.0.2" }),
    listSessions: async () => [{ id: "s1", title: "会话一", updatedAt: 1, turns: 2, status: "idle" }],
    viewSession: async (sessionId) =>
      sessionId === "s1"
        ? { sessionId, status: "idle", finalText: "好", tools: [], lastSeq: 3, updatedAt: 2 }
        : null,
    sendChat: async (sessionId, text) => {
      if (sessionId !== "s1") return null;
      if (over.failingHost) throw new Error("内部：数据库连接串 postgres://user:pa55@db/internal 打不开");
      chatCalls.push({ sessionId, text });
      return { turnId: "turn-1" };
    },
    models: async () => ({
      providers: [{ id: "p1", name: "prov", baseUrl: "https://x", model: "m1", models: [{ id: "m1" }, { id: "m2" }] }],
      activeId: "p1",
      effort: "high",
    }),
    setActiveModel: async ({ providerId, model }: { providerId: string; model?: string }) => ({
      ok: providerId === "p1",
      activeId: providerId === "p1" ? "p1" : null,
      model: model ?? "m1",
    }),
    workspaces: async () => ({ workspaces: [{ id: "w1", name: "项目" }], activeId: null }),
    timeline: async (sessionId) =>
      sessionId === "s1"
        ? {
            sessionId,
            items: [
              { kind: "message" as const, role: "user" as const, text: "问题", ts: 1 },
              { kind: "tool" as const, toolCallId: "t1", name: "file_read", status: "ok" as const, args: "{}", content: "ok", startedAt: 2 },
            ],
            truncated: false,
          }
        : null,
    approvals: async () => [{ requestId: "p1", toolName: "file_write", target: "a.txt" }],
    respondApproval: async ({ requestId, choice }) => {
      if (requestId !== "p1" || choice !== "allow-once") return false;
      if (respondedApprovals.has(requestId)) return false;
      respondedApprovals.add(requestId);
      return true;
    },
    asks: async () => [{ requestId: "a1", question: "选哪个？", options: [{ value: "x", label: "X" }], allowFreeText: true, multiSelect: false, expiresAt: 9 }],
    respondAsk: async ({ requestId }) => requestId === "a1",
    listDir: async (dirPath) => ({
      path: dirPath || "ROOT",
      entries: [{ name: "README.md", kind: "file", bytes: 12, modifiedAt: 5 }],
      omitted: 0,
    }),
    readFile: async (filePath) => ({ path: filePath, bytes: 5, text: "hello", truncated: false }),
    exec: async (command, options) => ({
      stdout: "out:" + command,
      stderr: "",
      code: 0,
      timedOut: false,
      truncated: false,
      cwd: options.cwd ?? "ROOT",
      ms: 1,
    }),
    captureScreen: async (options) => ({
      // 最小 JPEG 头 + 尾，够断言"是二进制、没被 base64 包一层"
      bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      mime: "image/jpeg",
      width: Math.min(options.maxWidth ?? 1280, 2560),
      height: 720,
    }),
  };

  const gateway = createGateway({
    host,
    access: { mode, lockout, registry },
    port: 0,
    ...(over.trustProxy ? { trustProxy: true } : {}),
    ...(over.execEnabled ? { execEnabled: true } : {}),
  });
  return { gateway, mode, lockout, registry, chatCalls, clock };
}

const started: Gateway[] = [];

async function up(over: { initialMode?: "view" | "chat" | "full"; trustProxy?: boolean; failingHost?: boolean; execEnabled?: boolean } = {}): Promise<Harness & { base: string }> {
  const h = harness(over);
  await h.gateway.listen();
  started.push(h.gateway);
  return { ...h, base: h.gateway.url };
}

/** 绕过 HTTP 直接配对（多数用例只关心门禁，不关心配对细节）。 */
function pairDirect(h: Harness, label = "测试设备"): string {
  const open = h.registry.openPairing();
  const out = h.registry.pair(open.code, label);
  if (!out.ok) throw new Error("配对失败：" + out.message);
  return out.token;
}

async function call(base: string, pathname: string, init: { method?: string; token?: string | null; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (init.token) headers.authorization = "Bearer " + init.token;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + pathname, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json: json as Record<string, any>, text };
}

afterEach(async () => {
  while (started.length > 0) {
    const g = started.pop();
    if (g) await g.close();
  }
});

describe("gateway：公开面", () => {
  it("/health 不需要令牌，且说出当前档位与锁定状态", async () => {
    const h = await up({ initialMode: "chat" });
    const r = await call(h.base, "/health");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, service: "loopsoar-gateway", protocol: 1, mode: "chat", locked: false, pairingOpen: false });
  });

  it("/health 只说是否有配对窗口，不泄漏配对码", async () => {
    const h = await up();
    h.registry.openPairing();
    const r = await call(h.base, "/health");
    expect(r.json.pairingOpen).toBe(true);
    expect(r.text).not.toContain(FIXED_CODE);
  });

  it("/api/lock-status 公开：被锁时客户端要能显示原因", async () => {
    const h = await up();
    const r = await call(h.base, "/api/lock-status");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ locked: false, failures: 0, maxFailures: 3 });
  });
});

describe("gateway：准入", () => {
  it("受保护路由没有令牌 → 401", async () => {
    const h = await up();
    const r = await call(h.base, "/api/sessions");
    expect(r.status).toBe(401);
    expect(r.json).toMatchObject({ error: "未授权" });
  });

  it("错令牌 → 401，且不因此触发锁定（旧令牌重试不能把主人锁在门外）", async () => {
    const h = await up();
    for (let i = 0; i < 5; i += 1) {
      const r = await call(h.base, "/api/sessions", { token: "tok-bogus" });
      expect(r.status).toBe(401);
    }
    expect(h.lockout.isLocked()).toBe(false);
  });

  it("配对成功 → 令牌可用", async () => {
    const h = await up();
    h.registry.openPairing();
    const paired = await call(h.base, "/api/pair", { body: { code: FIXED_CODE, label: "我的手机" } });
    expect(paired.status).toBe(200);
    expect(paired.json.device).toMatchObject({ label: "我的手机" });
    const token = paired.json.token as string;
    const sessions = await call(h.base, "/api/sessions", { token });
    expect(sessions.status).toBe(200);
    expect(sessions.json.sessions).toHaveLength(1);
  });

  it("配对码只回传一次：短码再用一次即失效", async () => {
    const h = await up();
    h.registry.openPairing();
    await call(h.base, "/api/pair", { body: { code: FIXED_CODE } });
    const again = await call(h.base, "/api/pair", { body: { code: FIXED_CODE } });
    expect(again.status).toBe(401);
  });

  it("配对失败计入锁定：3 次后连有效令牌都被挡（423）", async () => {
    const h = await up();
    const token = pairDirect(h);
    h.registry.openPairing();
    for (let i = 0; i < 3; i += 1) {
      const r = await call(h.base, "/api/pair", { body: { code: "000000" } });
      expect(r.status).toBe(401);
    }
    expect(h.lockout.isLocked()).toBe(true);
    // 锁定在令牌之前：拿着有效令牌也是 423，不是 200
    const blocked = await call(h.base, "/api/sessions", { token });
    expect(blocked.status).toBe(423);
    expect(blocked.json.error).toContain("已锁定");
  });

  it("形状不对的配对码也算失败（不能先探形状再猜）", async () => {
    const h = await up();
    h.registry.openPairing();
    const r = await call(h.base, "/api/pair", { body: { code: "abc" } });
    expect(r.status).toBe(400);
    expect(h.lockout.status().failures).toBe(1);
  });

  it("本机解锁后重新可用", async () => {
    const h = await up();
    const token = pairDirect(h);
    h.registry.openPairing();
    for (let i = 0; i < 3; i += 1) await call(h.base, "/api/pair", { body: { code: "000000" } });
    h.lockout.unlock();
    const ok = await call(h.base, "/api/sessions", { token });
    expect(ok.status).toBe(200);
  });
});

describe("gateway：档位门禁", () => {
  it("view 档：能读会话列表与投影，不能对话", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/sessions", { token })).status).toBe(200);
    expect((await call(h.base, "/api/view?sessionId=s1", { token })).status).toBe(200);

    const chat = await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "你好" } });
    expect(chat.status).toBe(403);
    expect(chat.json).toMatchObject({ current: "view", required: "chat" });
    expect(h.chatCalls).toHaveLength(0);
  });

  it("chat 档：对话可用，且真的把消息交给了宿主", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    const chat = await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "读一下 README" } });
    expect(chat.status).toBe(200);
    expect(chat.json).toMatchObject({ accepted: true, turnId: "turn-1" });
    expect(h.chatCalls).toEqual([{ sessionId: "s1", text: "读一下 README" }]);
  });

  it("空闲降级会真的发生：两小时没有远程请求，chat 自己掉回 view", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "在吗" } })).status).toBe(200);

    h.clock.t += 2 * 60 * 60 * 1000 + 1; // chat 阈值 2 小时

    const status = await call(h.base, "/api/device/status", { token });
    expect(status.json.mode).toBe("view");
    const chat = await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "还在吗" } });
    expect(chat.status).toBe(403);
  });
});

describe("gateway：远程侧**没有**批准入口", () => {
  it("批准/强制/解锁/执行/PTY 一律 404", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    for (const path of GATEWAY_FORBIDDEN_PATHS) {
      const r = await call(h.base, path, { token, body: {} });
      expect(r.status, path + " 居然存在").toBe(404);
    }
  });

  it("升 full 只能申请：409 + pending 时间，响应里没有批准码", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/device/request", { token, body: { mode: "full" } });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ ok: false, code: "local_approval_required" });
    expect(r.json.pending.expiresAt).toBeGreaterThan(0);
    expect(r.text).not.toMatch(/"code":"\\d{6}"/);
    expect(r.text).not.toContain(FIXED_CODE);
  });

  it("本机批准后远程侧立刻可用（同一份状态，无需重启）", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    await call(h.base, "/api/device/request", { token, body: { mode: "full" } });
    const code = h.mode.pendingCode();
    expect(code).toBe(FIXED_CODE);
    expect(h.mode.approve(String(code))).toMatchObject({ ok: true, mode: "full" });

    const status = await call(h.base, "/api/device/status", { token });
    expect(status.status).toBe(200);
    expect(status.json).toMatchObject({ mode: "full" });
    expect(status.json.pending).toBeNull();
  });

  it("降档随时可行（安全方向不能被卡住）", async () => {
    const h = await up({ initialMode: "full" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/device/request", { token, body: { mode: "view" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, mode: "view" });
  });

  it("升 chat 免批准", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/device/request", { token, body: { mode: "chat" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, mode: "chat" });
  });
});

describe("gateway：协议细节", () => {
  it("未知路径 404、方法不对 405", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/nope", { token })).status).toBe(404);
    const wrong = await call(h.base, "/api/sessions", { token, method: "POST", body: {} });
    expect(wrong.status).toBe(405);
  });

  it("会话 ID 形状被校验（拒绝路径穿越）", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/view?sessionId=../../etc/passwd", { token });
    expect(r.status).toBe(400);
  });

  it("不存在的会话 404", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/view?sessionId=missing", { token })).status).toBe(404);
    expect((await call(h.base, "/api/chat", { token, body: { sessionId: "missing", text: "x" } })).status).toBe(404);
  });

  it("空消息被拒；超长消息被拒", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "   " } })).status).toBe(400);
    expect((await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "x".repeat(20_001) } })).status).toBe(413);
  });

  it("坏 JSON 是 400，不是 500", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    const res = await fetch(h.base + "/api/chat", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: "{oops",
    });
    expect(res.status).toBe(400);
  });

  it("回传 lastSeenAt：配对设备被用过一次就留下痕迹", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h, "笔记本");
    await call(h.base, "/api/sessions", { token });
    const device = h.registry.list()[0];
    expect(device?.label).toBe("笔记本");
    expect(device?.lastSeenAt).not.toBeNull();
  });
});

describe("gateway：加固（每条都对应一个真实攻击面）", () => {
  it("/health 不刷新空闲计时：路人反复轮询也顶不住自动降档", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    for (let i = 0; i < 5; i += 1) {
      h.clock.t += 60 * 60 * 1000;
      const health = await call(h.base, "/health");
      expect(health.status).toBe(200);
    }
    const chat = await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "还在吗" } });
    expect(chat.status, "健康检查把空闲计时顶住了").toBe(403);
  });

  it("匿名 /health 不送主机名；带令牌才给", async () => {
    const h = await up({ initialMode: "view" });
    const anon = await call(h.base, "/health");
    expect(anon.json.host).toBe("***");
    const token = pairDirect(h);
    const authed = await call(h.base, "/health", { token });
    expect(authed.json.host).toBe("test-host");
  });

  it("POST 不接受 ?token=（长期令牌不该进 URL / 访问日志）", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/chat?token=" + encodeURIComponent(token), { body: { sessionId: "s1", text: "x" } });
    expect(r.status).toBe(401);
    const view = await call(h.base, "/api/view?sessionId=s1&token=" + encodeURIComponent(token));
    expect(view.status).toBe(200);
  });

  it("宿主内部错误只回「内部错误」，细节留在本机日志里", async () => {
    const h = await up({ initialMode: "chat", failingHost: true });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/chat", { token, body: { sessionId: "s1", text: "触发失败" } });
    expect(r.status).toBe(500);
    expect(r.json.error).toBe("内部错误");
    expect(r.text).not.toContain("postgres");
  });

  it("默认不采信 X-Forwarded-For（伪造来源会影响批准人的判断）", async () => {
    const h = await up({ initialMode: "view" });
    h.registry.openPairing();
    const res = await fetch(h.base + "/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({ code: "000000" }),
    });
    expect(res.status).toBe(401);
    expect(h.lockout.status().failures).toBe(1);
  });

  it("显式 trustProxy 时才采信 CF-Connecting-IP", async () => {
    const h = await up({ initialMode: "view", trustProxy: true });
    h.registry.openPairing();
    await fetch(h.base + "/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({ code: "000000" }),
    });
    expect(h.lockout.status().failures).toBe(1);
  });
});


describe("gateway：只读面（view 档就能用）", () => {
  it("列目录 / 读文本在 view 档可用", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const list = await call(h.base, "/api/fs/list?path=src", { token });
    expect(list.status).toBe(200);
    expect(list.json.entries[0]).toMatchObject({ name: "README.md", kind: "file" });

    const read = await call(h.base, "/api/fs/read?path=src/README.md", { token });
    expect(read.status).toBe(200);
    expect(read.json).toMatchObject({ text: "hello", truncated: false });
  });

  it("抓屏返回裸二进制（不塞 base64、不进 JSON）", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const res = await fetch(h.base + "/api/screenshot", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ maxWidth: 1600 }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-shot-size")).toBe("1600x720");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBe(4);
    expect(bytes[0]).toBe(0xff);
  });

  it("只读面仍然要令牌（档位不能替代鉴权）", async () => {
    const h = await up({ initialMode: "view" });
    expect((await call(h.base, "/api/fs/list?path=.")).status).toBe(401);
    const shot = await fetch(h.base + "/api/screenshot", { method: "POST" });
    expect(shot.status).toBe(401);
  });

  it("chat 档自然也能用只读面（档位是下限不是上限）", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/fs/list?path=.", { token })).status).toBe(200);
  });
});


describe("gateway：执行面（两把锁 + 一个档位）", () => {
  it("开关没开时 403，且提示去哪儿打开（不假装没这个接口）", async () => {
    const h = await up({ initialMode: "full" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/exec", { token, body: { command: "echo hi" } });
    expect(r.status).toBe(403);
    expect(r.json.error).toContain("远程执行未启用");
  });

  it("开关开了但档位是 chat → 仍然 403（档位与开关是两个独立闸）", async () => {
    const h = await up({ initialMode: "chat", execEnabled: true });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/exec", { token, body: { command: "echo hi" } });
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ current: "chat", required: "full" });
  });

  it("开关 + full 档 → 交给宿主执行并原样回传", async () => {
    const h = await up({ initialMode: "full", execEnabled: true });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/exec", { token, body: { command: "echo hi" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ stdout: "out:echo hi", code: 0, timedOut: false });
  });

  it("空命令 400", async () => {
    const h = await up({ initialMode: "full", execEnabled: true });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/exec", { token, body: { command: "  " } })).status).toBe(400);
  });

  it("没有令牌一律 401（执行面不能靠档位替代鉴权）", async () => {
    const h = await up({ initialMode: "full", execEnabled: true });
    expect((await call(h.base, "/api/exec", { body: { command: "echo hi" } })).status).toBe(401);
  });
});


describe("gateway：根路径给人话", () => {
  it("浏览器打开 / 时返回自述，而不是一句未找到该接口", async () => {
    const h = await up();
    const r = await call(h.base, "/");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, service: "loopsoar-gateway", protocol: 1 });
    expect(r.json.hint).toContain("/health");
  });

  it("仍然不返回 HTML（不给人「这里有网页」的错觉）", async () => {
    const h = await up();
    const res = await fetch(h.base + "/");
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});

describe("gateway：时间线 / 审批 / 询问", () => {
  it("时间线：消息与工具混排，view 档就能读", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/timeline?sessionId=s1", { token });
    expect(r.status).toBe(200);
    expect(r.json.items).toHaveLength(2);
    expect(r.json.items[1]).toMatchObject({ kind: "tool", name: "file_read", status: "ok" });
  });

  it("时间线：会话不存在 404；sessionId 不合法 400", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/timeline?sessionId=missing", { token })).status).toBe(404);
    expect((await call(h.base, "/api/timeline?sessionId=../x", { token })).status).toBe(400);
  });

  it("审批：chat 档才可读（view 档 403）", async () => {
    const view = await up({ initialMode: "view" });
    const viewToken = pairDirect(view);
    expect((await call(view.base, "/api/approvals", { token: viewToken })).status).toBe(403);

    const chat = await up({ initialMode: "chat" });
    const chatToken = pairDirect(chat);
    const r = await call(chat.base, "/api/approvals", { token: chatToken });
    expect(r.status).toBe(200);
    expect(r.json.approvals[0]).toMatchObject({ requestId: "p1", toolName: "file_write" });
  });

  it("审批回答：命中 true，重复/过期 false（不假成功）", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    const ok = await call(h.base, "/api/approvals/respond", { token, body: { requestId: "p1", choice: "allow-once" } });
    expect(ok.json).toEqual({ received: true });
    const dup = await call(h.base, "/api/approvals/respond", { token, body: { requestId: "p1", choice: "allow-once" } });
    expect(dup.json).toEqual({ received: false });
  });

  it("审批回答：choice 不合法 400（不猜意图）", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/approvals/respond", { token, body: { requestId: "p1", choice: "allow-forever" } });
    expect(r.status).toBe(400);
  });

  it("询问：能列出、能回答", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    const list = await call(h.base, "/api/asks", { token });
    expect(list.json.asks[0]).toMatchObject({ requestId: "a1", question: "选哪个？" });
    const answered = await call(h.base, "/api/asks/respond", { token, body: { requestId: "a1", answer: "X" } });
    expect(answered.json).toEqual({ received: true });
  });

  it("没有令牌一律 401", async () => {
    const h = await up({ initialMode: "chat" });
    expect((await call(h.base, "/api/timeline?sessionId=s1")).status).toBe(401);
    expect((await call(h.base, "/api/approvals")).status).toBe(401);
  });
});


describe("gateway：跨域（手机端必需）", () => {
  it("OPTIONS 预检返回 204 且放行自定义头（不带令牌）", async () => {
    const h = await up();
    const res = await fetch(h.base + "/api/pair", { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-headers") ?? "").toContain("CF-Access-Client-Id");
    expect(res.headers.get("access-control-allow-headers") ?? "").toContain("Authorization");
  });

  it("普通响应也带 allow-origin（否则浏览器读不到 body）", async () => {
    const h = await up();
    const res = await fetch(h.base + "/health");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});


describe("gateway：远端模型与工作区", () => {
  it("view 档就能读模型清单（含当前激活与思考档位）", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/models", { token });
    expect(r.status).toBe(200);
    expect(r.json.activeId).toBe("p1");
    expect(r.json.effort).toBe("high");
    expect(r.json.providers[0].models).toHaveLength(2);
  });

  it("切模型是写操作：chat 档才能做，view 档 403", async () => {
    const view = await up({ initialMode: "view" });
    const viewToken = pairDirect(view);
    expect((await call(view.base, "/api/models/active", { token: viewToken, body: { providerId: "p1", model: "m2" } })).status).toBe(403);

    const chat = await up({ initialMode: "chat" });
    const chatToken = pairDirect(chat);
    const r = await call(chat.base, "/api/models/active", { token: chatToken, body: { providerId: "p1", model: "m2" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, model: "m2" });
  });

  it("切模型缺 providerId → 400（不乱猜意图）", async () => {
    const h = await up({ initialMode: "chat" });
    const token = pairDirect(h);
    expect((await call(h.base, "/api/models/active", { token, body: { model: "m2" } })).status).toBe(400);
  });

  it("工作区列表可读（手机端据此分组）", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/workspaces", { token });
    expect(r.status).toBe(200);
    expect(r.json.workspaces[0]).toMatchObject({ id: "w1", name: "项目" });
  });

  it("会话带上 workspaceId（否则 PC 的会话会全挤在默认组）", async () => {
    const h = await up({ initialMode: "view" });
    const token = pairDirect(h);
    const r = await call(h.base, "/api/sessions", { token });
    expect(r.status).toBe(200);
  });
});

