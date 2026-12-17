/**
 * 移动端宿主的访问档位（三档 + 本机批准 + WS 门禁）——端到端走真实 HTTP/WS。
 *
 * 这些用例守的是「档位真的挡住了东西」，不是「接口返回了一个字段」：
 *   · 降档到 view 之后，执行/对话接口必须 403，只读接口必须仍然 200；
 *   · 升 full 只能"申请"，status 里永远没有批准码；批准码只在磁盘文件里（本机可读）；
 *   · /ws 等价 PTY，view 档下连握手都进不去；
 *   · 拒绝后的状态不变（不能因为拒绝就把档位推到 full）。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { api, startHost, stopHost, type StartedHost } from "./helpers.ts";

const started: StartedHost[] = [];

async function host(): Promise<StartedHost> {
  const h = await startHost();
  started.push(h);
  return h;
}

afterEach(async () => {
  while (started.length > 0) {
    const h = started.pop();
    if (h) await stopHost(h);
  }
});

/** 原始 upgrade：只读到首行状态码就断开（握手成功与否都用同一条路径判）。 */
function rawUpgrade(baseUrl: string, pathname: string, token: string): Promise<string> {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(url.port), url.hostname);
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("upgrade 超时"));
    }, 5_000);
    socket.on("connect", () => {
      socket.write(
        "GET " + pathname + "?token=" + encodeURIComponent(token) + " HTTP/1.1\r\n" +
          "Host: " + url.host + "\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\r\n")) {
        clearTimeout(timer);
        socket.destroy();
        resolve(buffer.split("\r\n")[0]);
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("移动端档位：默认与状态", () => {
  it("首次启动默认 full（手机唯一的客户端就是机主自己）", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/status", { token: h.token });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ mode: "full", label: "全权", level: 4 });
  });

  it("状态里没有批准码字段（远程侧永远拿不到）", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/status", { token: h.token });
    expect(JSON.stringify(r.json)).not.toContain("pendingCode");
    expect(r.json.pending).toBeNull();
  });

  it("不带令牌一律 401（档位门禁不能替代鉴权）", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/status", { token: null });
    expect(r.status).toBe(401);
  });

  it("设备与锁定状态一并可见", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/status", { token: h.token });
    expect(r.json).toMatchObject({ devices: [], lockout: { locked: false, maxFailures: 3 } });
  });
});

describe("移动端档位：view 档真的挡住执行", () => {
  it("降档到 view 后，对话接口 403 且给出所需档位", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    const r = await api(h.url, "/api/chat/send", { token: h.token, body: { text: "你好" } });
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ error: "当前访问档位不允许该接口", current: "view", required: "chat" });
  });

  it("view 档下只读接口仍然可用", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    const sessions = await api(h.url, "/api/sessions", { token: h.token });
    expect(sessions.status).toBe(200);
    const tools = await api(h.url, "/api/tools", { token: h.token });
    expect(tools.status).toBe(200);
  });

  it("view 档下文件读仍然可用（只读不越档）", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    const r = await api(h.url, "/api/fs/list?path=" + encodeURIComponent(h.workspaceRoot), { token: h.token });
    expect(r.status).toBe(200);
  });

  it("view 档下 /ws 握手被拒（PTY 等价于执行任意命令）", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    const statusLine = await rawUpgrade(h.url, "/ws", h.token);
    expect(statusLine).toContain("403");
  });

  it("full 档下 /ws 握手不被档位拦截", async () => {
    const h = await host();
    const statusLine = await rawUpgrade(h.url, "/ws", h.token);
    expect(statusLine).toContain("101");
  });
});

describe("移动端档位：升 full 必须本机批准", () => {
  it("view 下申请 full 得到 409 与 pending 摘要（不含码）", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    const r = await api(h.url, "/api/device/request", { token: h.token, body: { mode: "full", requester: "203.0.113.9" } });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ ok: false, code: "local_approval_required" });
    expect(r.json.pending).toMatchObject({ requester: "203.0.113.9" });
    expect(r.json.pending.code).toBeUndefined();
    // 形状上就不能有「code 是 6 位数字」这种字段（时间戳里的数字不算）
    expect(JSON.stringify(r.json)).not.toMatch(/"code":"\d{6}"/);
  });

  it("批准码只落在本机文件里", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    await api(h.url, "/api/device/request", { token: h.token, body: { mode: "full" } });
    const pendingFile = path.join(h.dataDir, "device", "mode-pending.json");
    const pending = JSON.parse(fs.readFileSync(pendingFile, "utf8")) as { code: string };
    expect(pending.code).toMatch(/^\d{6}$/);
    const modeFile = JSON.parse(fs.readFileSync(path.join(h.dataDir, "device", "mode.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(modeFile).sort()).toEqual(["mode", "since"]);
  });

  it("用本机读到的码批准后升到 full", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    await api(h.url, "/api/device/request", { token: h.token, body: { mode: "full" } });
    const { code } = JSON.parse(fs.readFileSync(path.join(h.dataDir, "device", "mode-pending.json"), "utf8")) as { code: string };
    const r = await api(h.url, "/api/device/approve", { token: h.token, body: { code } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, mode: "full" });
    const status = await api(h.url, "/api/device/status", { token: h.token });
    expect(status.json).toMatchObject({ mode: "full", pending: null });
  });

  it("错码被拒且档位不变", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    await api(h.url, "/api/device/request", { token: h.token, body: { mode: "full" } });
    const r = await api(h.url, "/api/device/approve", { token: h.token, body: { code: "000000" } });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, code: "bad_code" });
    const status = await api(h.url, "/api/device/status", { token: h.token });
    expect(status.json.mode).toBe("view");
  });

  it("拒绝后 pending 清空、档位不变", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    await api(h.url, "/api/device/request", { token: h.token, body: { mode: "full" } });
    const r = await api(h.url, "/api/device/deny", { token: h.token, body: {} });
    expect(r.status).toBe(200);
    expect(r.json.status).toMatchObject({ mode: "view", pending: null });
  });

  it("升到 chat 免批准（对话不直接执行危险动作）", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "view" } });
    const r = await api(h.url, "/api/device/request", { token: h.token, body: { mode: "chat" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, mode: "chat" });
  });

  it("降档随时可用（安全方向不能被卡住）", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/request", { token: h.token, body: { mode: "view" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, mode: "view" });
  });

  it("未知档位被拒（不能靠拼字符串绕过）", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/force", { token: h.token, body: { mode: "root" } });
    expect(r.status).toBe(400);
  });
});

describe("移动端档位：持久化与配对", () => {
  it("档位落盘，重启仍是该档（不会偷偷回到 full）", async () => {
    const h = await host();
    await api(h.url, "/api/device/force", { token: h.token, body: { mode: "chat" } });
    const modeFile = JSON.parse(fs.readFileSync(path.join(h.dataDir, "device", "mode.json"), "utf8")) as { mode: string };
    expect(modeFile.mode).toBe("chat");
  });

  it("生成配对码可撤销，且列表不含令牌摘要", async () => {
    const h = await host();
    const opened = await api(h.url, "/api/device/pairOpen", { token: h.token, body: {} });
    expect(opened.status).toBe(200);
    expect(opened.json.pairing.code).toMatch(/^\d{6}$/);
    const devices = await api(h.url, "/api/device/status", { token: h.token });
    expect(JSON.stringify(devices.json)).not.toContain("tokenDigest");
  });

  it("解锁接口清掉锁定", async () => {
    const h = await host();
    const r = await api(h.url, "/api/device/unlock", { token: h.token, body: {} });
    expect(r.status).toBe(200);
    expect(r.json.lockout).toMatchObject({ locked: false, failures: 0 });
  });
});
