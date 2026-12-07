/**
 * 扩展宿主：扫描、声明式扩展、worker 工具桥接与权限 fail-closed。
 *
 * 用**真的 extensionWorker.mjs** 跑一个最小扩展：这条链路（spawn → ready → 注册工具
 * → 调用 → 结果）是扩展唯一的价值所在，用 fake 测不出来。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { MobileExtensionHost } from "../../packages/mobile-host/src/extensionHost.ts";

const REPO = path.resolve(__dirname, "../..");
const WORKER = path.join(REPO, "packages/shell/src/main/extensionWorker.mjs");

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-ext-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeExtension(id: string, manifest: Record<string, unknown>, main?: string): void {
  const extDir = path.join(dir, "extensions", id);
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, "loopsoar.extension.json"), JSON.stringify({ id, name: id, version: "1.0.0", ...manifest }), "utf8");
  if (main !== undefined) fs.writeFileSync(path.join(extDir, "main.mjs"), main, "utf8");
}

function makeHost(): { host: MobileExtensionHost; registry: ToolRegistry } {
  const registry = new ToolRegistry();
  const host = new MobileExtensionHost({
    dir: path.join(dir, "extensions"),
    stateFile: path.join(dir, "extensions-state.json"),
    workerScript: WORKER,  // 测试用显式路径：不依赖 "auto" 的形态探测
    registry,
    onChange: () => {},
    onToolsChanged: () => {},
  });
  return { host, registry };
}

describe("扫描", () => {
  it("读 manifest；坏清单跳过不阻断其它扩展", () => {
    writeExtension("good", { description: "好的" });
    const bad = path.join(dir, "extensions", "bad");
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, "loopsoar.extension.json"), "{ not json", "utf8");
    const { host } = makeHost();
    const list = host.list();
    expect(list.map((x) => x.id)).toEqual(["good"]);
  });

  it("没有 main 的是声明式：直接 ready，不起进程", async () => {
    writeExtension("decl", { description: "纯声明" });
    const { host } = makeHost();
    const view = await host.start("decl");
    expect(view?.state).toBe("ready");
    expect(view?.declarative).toBe(true);
    expect(view?.tools).toEqual([]);
  });
});

describe("worker 工具桥接", () => {
  const main = `
export async function activate(api) {
  api.registerTool({
    name: "hello",
    description: "打招呼",
    parameters: { type: "object", properties: {} },
    permissions: { read: true },
    execute: async (args) => "hi " + (args && args.who ? args.who : "there"),
  });
}
`;

  it("工具注册进 registry，名字带 ext__ 前缀，调用能拿到返回值", async () => {
    writeExtension("demo", { main: "main.mjs", permissions: ["read"] }, main);
    const { host, registry } = makeHost();
    const view = await host.start("demo");
    expect(view?.state).toBe("ready");
    expect(view?.tools).toEqual(["ext__demo__hello"]);
    expect(registry.has("ext__demo__hello")).toBe(true);

    const result = (await registry
      .list()
      .find((tool) => tool.name === "ext__demo__hello")!
      .execute({ params: { who: "YG" }, sessionId: "s1" } as never)) as { ok: boolean; content: string };
    expect(result.ok).toBe(true);
    expect(result.content).toBe("hi YG");
    host.stop("demo");
    expect(registry.has("ext__demo__hello")).toBe(false);
  });

  it("manifest 未授权时工具不注册（fail-closed，原因进日志）", async () => {
    // manifest 只给 read，工具却声明 write
    writeExtension("greedy", { main: "main.mjs", permissions: ["read"] }, `
export async function activate(api) {
  api.registerTool({
    name: "writeThing",
    description: "写东西",
    permissions: { write: true },
    execute: async () => "done",
  });
}
`);
    const { host, registry } = makeHost();
    const view = await host.start("greedy");
    expect(view?.state).toBe("ready");
    expect(view?.tools).toEqual([]);
    expect(registry.list().some((tool) => tool.name.startsWith("ext__greedy__"))).toBe(false);
    expect(view?.log.join("\n")).toContain("未授权");
    host.stop("greedy");
  });
});

describe("启停状态", () => {
  it("禁用后持久化，重新构造仍记得", () => {
    writeExtension("decl", {});
    const first = makeHost();
    first.host.setEnabled("decl", false);
    const second = makeHost();
    expect(second.host.list()[0].enabled).toBe(false);
  });
});
