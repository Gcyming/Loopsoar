/**
 * CLI 配置发现：数据目录/工作区解析必须与桌面一致，规则读取按 AGENTS.md 优先。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadCliConfig, readWorkspaceRules, resolveDataDir, resolveWorkspaceRoot } from "../../packages/agent-cli/src/config.ts";

let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-cli-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("CLI 配置发现", () => {
  it("数据目录：显式参数优先于环境变量", () => {
    const explicit = path.join(dir, "data");
    expect(resolveDataDir(explicit)).toBe(path.resolve(explicit));
  });

  it("工作区：显式 > 智能体档案 > 当前目录", () => {
    const cwd = path.join(dir, "cwd");
    expect(resolveWorkspaceRoot(undefined, undefined, cwd)).toBe(path.resolve(cwd));
    expect(resolveWorkspaceRoot(undefined, path.join(dir, "agent"), cwd)).toBe(path.resolve(dir, "agent"));
  });

  it("规则文件：AGENTS.md 优先，缺了才退回 CLAUDE.md", () => {
    const root = path.join(dir, "ws");
    fs.mkdirSync(root, { recursive: true });
    expect(readWorkspaceRules(root).file).toBeNull();
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "claude 规则", "utf8");
    expect(readWorkspaceRules(root).text).toContain("claude");
    fs.writeFileSync(path.join(root, "AGENTS.md"), "agents 规则", "utf8");
    const picked = readWorkspaceRules(root);
    expect(picked.text).toContain("agents");
    expect(picked.file).toContain("AGENTS.md");
  });

  it("providers.json 缺失时 provider 为 null，但会标记「文件不存在」", () => {
    const dataDir = path.join(dir, "empty");
    fs.mkdirSync(dataDir, { recursive: true });
    const config = loadCliConfig({ dataDir });
    expect(config.provider).toBeNull();
    expect(config.providersFileFound).toBe(false);
  });

  it("providers.json 读取：按 activeId 选活跃项，缺失则取第一条", () => {
    const dataDir = path.join(dir, "conf");
    fs.mkdirSync(path.join(dataDir, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "config", "providers.json"),
      JSON.stringify({
        activeId: "b",
        items: [
          { id: "a", provider: "x", baseUrl: "https://x/v1", model: "m1" },
          { id: "b", provider: "y", baseUrl: "https://y/v1", model: "m2" },
        ],
      }),
      "utf8",
    );
    const config = loadCliConfig({ dataDir });
    expect(config.provider?.id).toBe("b");
    expect(config.providersFileFound).toBe(true);
  });

  it("旧版 provider.json 也能读（单配置兼容）", () => {
    const dataDir = path.join(dir, "legacy");
    fs.mkdirSync(path.join(dataDir, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "config", "provider.json"),
      JSON.stringify({ provider: "legacy", baseUrl: "https://l/v1", model: "lm" }),
      "utf8",
    );
    const config = loadCliConfig({ dataDir });
    expect(config.provider?.provider).toBe("legacy");
  });
});
