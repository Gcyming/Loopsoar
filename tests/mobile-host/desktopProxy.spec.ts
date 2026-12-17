/**
 * 桌面源代理（mobile-host）：把 WebView 的同源请求转成对 PC 的 Node 请求。
 *
 * 存在的理由是硬性的：浏览器跨域 + 自定义头必发 OPTIONS 预检，预检不带凭证，
 * Access 直接 403。宿主没有同源策略，问题从根上消失。
 */
import { describe, expect, it } from "vitest";
import { handleDesktopRoutes } from "../../packages/mobile-host/src/desktopRoutes.ts";

function rig(handler: (url: string, init?: any) => { status: number; body: string }) {
  const calls: { url: string; init?: any }[] = [];
  const sent: { status: number; body: unknown }[] = [];
  const fetchImpl = ((url: string, init?: any) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return Promise.resolve({ status: r.status, text: () => Promise.resolve(r.body) });
  }) as unknown as typeof fetch;
  const deps = {
    pathname: "/api/desktop/proxy",
    method: "POST",
    readBody: async () => ({} as Record<string, unknown>),
    sendJson: (_res: unknown, status: number, body: unknown) => void sent.push({ status, body }),
    res: {} as never,
    fetchImpl,
  };
  return { deps, calls, sent };
}

const CONN = { base: "https://gw.example", path: "/api/sessions", method: "GET", cfId: "id", cfSecret: "sec", token: "tok" };

describe("desktopProxy", () => {
  it("命中代理路径并原样回传状态码与正文", async () => {
    const { deps, calls, sent } = rig(() => ({ status: 200, body: "{\"sessions\":[]}" }));
    deps.readBody = async () => CONN;
    expect(await handleDesktopRoutes(deps)).toBe(true);
    expect(calls[0].url).toBe("https://gw.example/api/sessions");
    expect(calls[0].init.headers).toMatchObject({ "CF-Access-Client-Id": "id", Authorization: "Bearer tok" });
    expect(sent[0]).toEqual({ status: 200, body: { status: 200, body: "{\"sessions\":[]}" } });
  });

  it("不在白名单的路径被拒（不给宿主开 SSRF 入口）", async () => {
    const { deps, calls, sent } = rig(() => ({ status: 200, body: "" }));
    deps.readBody = async () => ({ ...CONN, path: "/api/exec" });
    await handleDesktopRoutes(deps);
    expect(calls).toHaveLength(0);
    expect(sent[0]).toMatchObject({ status: 400 });
  });

  it("base 不是 http(s) 被拒", async () => {
    const { deps, sent } = rig(() => ({ status: 200, body: "" }));
    deps.readBody = async () => ({ ...CONN, base: "file:///etc/passwd" });
    await handleDesktopRoutes(deps);
    expect(sent[0]).toMatchObject({ status: 400 });
  });

  it("上游网络失败也回 200 + status:0（让 UI 显示可读原因，而不是前端炸掉）", async () => {
    const deps = {
      pathname: "/api/desktop/proxy",
      method: "POST",
      readBody: async () => CONN,
      sendJson: (_r: unknown, status: number, body: unknown) => void captured.push({ status, body }),
      res: {} as never,
      fetchImpl: (() => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch,
    };
    const captured: { status: number; body: unknown }[] = [];
    await handleDesktopRoutes(deps);
    expect(captured[0].status).toBe(200);
    expect(JSON.stringify(captured[0].body)).toContain("连不上电脑");
  });

  it("方法不对 / 路径不匹配都正确返回", async () => {
    const { deps, sent } = rig(() => ({ status: 200, body: "" }));
    deps.method = "GET";
    await handleDesktopRoutes(deps);
    expect(sent[0]).toMatchObject({ status: 405 });

    const other = rig(() => ({ status: 200, body: "" }));
    other.deps.pathname = "/api/other";
    expect(await handleDesktopRoutes(other.deps)).toBe(false);
  });
});
