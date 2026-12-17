/**
 * 桌面源连接层：配置存储、行适配、错误映射。
 *
 * 最要紧的一条：**失败要说人话**。空列表会被用户读成"电脑上没有会话"，
 * 所以连不上 / 没配对 / 档位不允许 / 返回形状不对，各自有不同文案，且都抛错。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adaptSessionRow,
  createDesktopSessionsApi,
  loadConnections,
  pairDesktop,
  probeGateway,
  removeConnection,
  saveConnections,
  upsertConnection,
  type DesktopConnection,
} from "../../packages/mobile-ui/src/desktop/connection.ts";

function memStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as unknown as Storage;
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = memStorage();
});

const CONN: DesktopConnection = { id: "d1", name: "我的电脑", url: "https://gw.example", token: "tok-1" };

function fakeFetch(handler: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => { status: number; body: string }) {
  return ((url: string, init?: never) => {
    const result = handler(url, init);
    return Promise.resolve({
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      text: () => Promise.resolve(result.body),
      json: () => Promise.resolve(JSON.parse(result.body)),
    });
  }) as unknown as typeof fetch;
}

describe("连接存储", () => {
  it("保存 / 读取 / 覆盖 / 删除都走本机存储", () => {
    expect(loadConnections()).toEqual([]);
    saveConnections([CONN]);
    expect(loadConnections()).toHaveLength(1);

    const added = upsertConnection(loadConnections(), { ...CONN, id: "d2", name: "笔记本" });
    expect(added.map((c) => c.id)).toEqual(["d1", "d2"]);

    const edited = upsertConnection(loadConnections(), { ...CONN, name: "改名" });
    expect(edited.find((c) => c.id === "d1")?.name).toBe("改名");

    expect(removeConnection(loadConnections(), "d1").map((c) => c.id)).toEqual(["d2"]);
  });

  it("存储里的坏数据被忽略，不炸启动", () => {
    localStorage.setItem("loopsoar.desktop.connections", "{not json");
    expect(loadConnections()).toEqual([]);
    localStorage.setItem("loopsoar.desktop.connections", JSON.stringify([{ name: "缺 url" }, CONN]));
    expect(loadConnections().map((c) => c.id)).toEqual(["d1"]);
  });
});

describe("行适配", () => {
  it("把网关行映射成宿主形状", () => {
    expect(adaptSessionRow({ id: "s1", turns: 3, status: "running", title: "你好", updatedAt: 9 })).toEqual({
      sessionId: "s1",
      turn: 3,
      status: "running",
      lastSeq: 0,
      title: "你好",
      updatedAt: 9,
      messageCount: 3,
    });
  });

  it("缺字段给安全默认；没有 id 直接丢", () => {
    expect(adaptSessionRow({ id: "s2" })).toMatchObject({ title: "s2", turn: 0, status: "idle", updatedAt: 0 });
    expect(adaptSessionRow({ title: "没有 id" })).toBeNull();
    expect(adaptSessionRow(null)).toBeNull();
  });
});

describe("会话列表：失败必须说人话", () => {
  it("正常返回", async () => {
    const api = createDesktopSessionsApi(CONN, fakeFetch(() => ({ status: 200, body: JSON.stringify({ sessions: [{ id: "s1", turns: 2, title: "T" }] }) })));
    const rows = await api.list();
    expect(rows[0]).toMatchObject({ sessionId: "s1", messageCount: 2 });
  });

  it("没配对 → 提示去配对（而不是空列表）", async () => {
    const api = createDesktopSessionsApi({ ...CONN, token: undefined }, fakeFetch(() => ({ status: 200, body: "{}" })));
    await expect(api.list()).rejects.toThrow(/还没配对/);
  });

  it("401 → 配对失效；403 → 档位不允许", async () => {
    await expect(createDesktopSessionsApi(CONN, fakeFetch(() => ({ status: 401, body: "" }))).list()).rejects.toThrow(/配对已失效/);
    await expect(createDesktopSessionsApi(CONN, fakeFetch(() => ({ status: 403, body: "" }))).list()).rejects.toThrow(/档位/);
  });

  it("形状不对 → 明确说形状不对；返回网页 → 明确说是 Access 拦的", async () => {
    await expect(createDesktopSessionsApi(CONN, fakeFetch(() => ({ status: 200, body: "[]" }))).list()).rejects.toThrow(/形状不对/);
    // HTML 正文 = 被 Access 拦到了登录页（比"JSON 解析失败"有用得多）
    await expect(createDesktopSessionsApi(CONN, fakeFetch(() => ({ status: 200, body: "<html>" }))).list()).rejects.toThrow(/Access/);
  });

  it("网络层失败 → 连不上", async () => {
    const boom = (() => Promise.reject(new Error("fetch failed"))) as unknown as typeof fetch;
    await expect(createDesktopSessionsApi(CONN, boom).list()).rejects.toThrow(/连不上/);
  });
});

describe("探测与配对", () => {
  it("health 200 → 读出档位", async () => {
    const probe = await probeGateway(CONN, fakeFetch(() => ({ status: 200, body: JSON.stringify({ mode: "view", host: "***", pairingOpen: true }) })));
    expect(probe).toMatchObject({ ok: true, mode: "view", pairingOpen: true });
  });

  it("health 401/403 → 归因到 Access（不是令牌）", async () => {
    const probe = await probeGateway(CONN, fakeFetch(() => ({ status: 401, body: "" })));
    expect(probe).toMatchObject({ ok: false });
    expect((probe as { error: string }).error).toMatch(/Access/);
  });

  it("配对成功拿到令牌；失败时回传服务端原话", async () => {
    const ok = await pairDesktop(CONN, "123456", "手机", fakeFetch(() => ({ status: 200, body: JSON.stringify({ token: "newtok" }) })));
    expect(ok).toEqual({ ok: true, token: "newtok" });

    const bad = await pairDesktop(CONN, "000000", "手机", fakeFetch(() => ({ status: 401, body: JSON.stringify({ error: "配对码不正确" }) })));
    expect(bad).toEqual({ ok: false, error: "配对码不正确" });
  });

  it("调用时带上 Access 头与 Bearer", async () => {
    const seen: Record<string, string>[] = [];
    const capture = ((_url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers ?? {});
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ sessions: [] })), json: () => Promise.resolve({ sessions: [] }) });
    }) as unknown as typeof fetch;
    await createDesktopSessionsApi({ ...CONN, cfId: "id", cfSecret: "sec" }, capture).list();
    expect(seen[0]).toMatchObject({ "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "sec", Authorization: "Bearer tok-1" });
  });
});
