/**
 * 供应商保存的两条硬规则。
 *
 *   1. Key 只写不读：宿主回给前端的是 hasKey 布尔，明文永不出设备。
 *   2. 再保存一次不能把 Key 抹掉：前端拿不到明文，回传时 provider 里没有 apiKey——
 *      若宿主不做继承，改个模型名就等于清空 Key，表现为"配好了却一直 401"。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SettingsStore } from "../../packages/mobile-host/src/settings.js";

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-key-"));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const provider = (extra: Record<string, unknown> = {}) => ({
  id: "p1",
  name: "中转",
  baseUrl: "https://api.example.com/v1",
  apiFormat: "openai" as const,
  models: [{ id: "m1" }],
  ...extra,
});

describe("供应商 Key", () => {
  it("保存时写入，读回时只给 hasKey", () => {
    const store = new SettingsStore(dataDir, {});
    store.patch({ llm: { providers: [provider({ apiKey: "sk-secret" })], activeProviderId: "p1", model: "m1" } } as never);
    const view = store.toPublic(dataDir);
    expect(view.llm.providers![0]!.hasKey).toBe(true);
    expect(JSON.stringify(view)).not.toContain("sk-secret");
  });

  it("再次保存（不带 apiKey）时继承旧 Key，不把 Key 抹掉", () => {
    const store = new SettingsStore(dataDir, {});
    store.patch({ llm: { providers: [provider({ apiKey: "sk-secret" })], activeProviderId: "p1", model: "m1" } } as never);
    // 模拟前端第二次提交：只改了模型列表，没有 apiKey 字段
    store.patch({
      llm: { providers: [{ ...provider(), name: "中转改名", models: [{ id: "m1" }, { id: "m2" }] }] },
    } as never);
    const view = store.toPublic(dataDir);
    expect(view.llm.providers![0]!.hasKey).toBe(true);
    expect(view.llm.providers![0]!.name).toBe("中转改名");
    expect(view.llm.providers![0]!.models.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("显式传空串也不额外抹掉（空 = 没改）", () => {
    const store = new SettingsStore(dataDir, {});
    store.patch({ llm: { providers: [provider({ apiKey: "sk-secret" })] } } as never);
    store.patch({ llm: { providers: [{ ...provider(), apiKey: "" }] } } as never);
    expect(store.toPublic(dataDir).llm.providers![0]!.hasKey).toBe(true);
  });

  it("换一个新的 provider id 才是新供应商，不会继承别人的 Key", () => {
    const store = new SettingsStore(dataDir, {});
    store.patch({ llm: { providers: [provider({ apiKey: "sk-old" })] } } as never);
    store.patch({ llm: { providers: [{ ...provider({ id: "p2", name: "另一家" }) }] } } as never);
    expect(store.toPublic(dataDir).llm.providers![0]!.hasKey).toBe(false);
  });
});
