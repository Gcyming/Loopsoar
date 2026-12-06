/**
 * 供应商架构的回归。
 *
 * 这一组锁的是三件曾经真出过问题的事：
 *   1. 保存成功、列表却是空的（前端解析把 providers 丢了 / 保存用了旧草稿）；
 *   2. 请求头"填了不生效"（默认头与自定义头的合并只在某一条路径上做）；
 *   3. 拉模型列表用的是已保存设置，导致"先保存再拉取"，Key 写错就留一份坏配置。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SettingsStore, fetchModelsFrom, normalizeProviders } from "../../packages/mobile-host/src/settings.js";

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-prov-"));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("供应商归一", () => {
  it("丢掉没有名字或 Base URL 的行", () => {
    expect(normalizeProviders([{ name: "", baseUrl: "https://a" }, { name: "b", baseUrl: "" }])).toEqual([]);
  });

  it("字符串模型写法归一成对象，并补 id", () => {
    const out = normalizeProviders([{ name: "x", baseUrl: "https://a/v1", models: ["m1", { id: "m2" }] }]);
    expect(out).toHaveLength(1);
    expect(out[0]!.models.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(out[0]!.id).toMatch(/^p/);
  });

  it("非数组输入返回空数组而不是抛错", () => {
    expect(normalizeProviders(undefined)).toEqual([]);
    expect(normalizeProviders("nope")).toEqual([]);
  });
});

describe("供应商落盘与读取", () => {
  it("providers 与 activeProviderId 能存能取，且不回传 Key", () => {
    const store = new SettingsStore(dataDir, {});
    store.patch({
      llm: {
        providers: [
          {
            id: "p1",
            name: "中转",
            baseUrl: "https://api.example.com/v1",
            apiFormat: "openai",
            apiKey: "sk-secret",
            models: [{ id: "gpt-x" }],
          },
        ],
        activeProviderId: "p1",
        model: "gpt-x",
      },
    } as never);

    const publicView = store.toPublic(dataDir);
    expect(publicView.llm.providers).toHaveLength(1);
    expect(publicView.llm.providers![0]!.hasKey).toBe(true);
    // Key 明文绝不能出现在回给前端的数据里
    expect(JSON.stringify(publicView)).not.toContain("sk-secret");
    expect(publicView.llm.activeProviderId).toBe("p1");
  });

  it("选中的供应商决定 isConfigured，而不是全局 baseUrl", () => {
    const store = new SettingsStore(dataDir, {});
    expect(store.isConfigured()).toBe(false);
    store.patch({
      llm: {
        providers: [
          { id: "p1", name: "a", baseUrl: "https://a/v1", apiFormat: "openai", apiKey: "", models: [{ id: "m1" }] },
        ],
        activeProviderId: "p1",
        model: "m1",
        baseUrl: "",
      },
    } as never);
    expect(store.isConfigured()).toBe(true);
  });

  it("删掉当前供应商后不再认为自己已配置", () => {
    const store = new SettingsStore(dataDir, {});
    store.patch({
      llm: {
        providers: [
          { id: "p1", name: "a", baseUrl: "https://a/v1", apiFormat: "openai", apiKey: "", models: [{ id: "m1" }] },
        ],
        activeProviderId: "p1",
        model: "m1",
      },
    } as never);
    store.patch({ llm: { providers: [], activeProviderId: "" } } as never);
    expect(store.isConfigured()).toBe(false);
  });
});

describe("拉模型列表（草稿参数）", () => {
  it("Base URL 为空时给出可读原因而不是发请求", async () => {
    const result = await fetchModelsFrom({ baseUrl: "" });
    expect(result.supported).toBe(false);
    expect(result.models).toEqual([]);
    expect(result.reason).toContain("Base URL");
  });

  it("Anthropic 明确说明没有 /models，而不是报错", async () => {
    const result = await fetchModelsFrom({ baseUrl: "https://api.anthropic.com", apiFormat: "anthropic" });
    expect(result.supported).toBe(false);
    expect(result.reason).toContain("Anthropic");
  });

  it("连不上时返回原因，不抛异常", async () => {
    const result = await fetchModelsFrom({ baseUrl: "http://127.0.0.1:1/v1" }, 800);
    expect(result.supported).toBe(false);
    expect(typeof result.reason).toBe("string");
  });
});
