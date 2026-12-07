/**
 * 规则展示：/api/rules 必须同时给出"文本"与"守卫数量"。
 *
 * 只有文本是最危险的形态：用户看到 AGENTS.md 里写了"禁止删除文件"，
 * 就以为这条是硬约束；如果守卫是 0，它其实只是提示词，模型可以不听。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRules } from "../../packages/mobile-host/src/rules.ts";

let workspace: string;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-rules-"));
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("规则读取", () => {
  it("没有文件时返回空集（不是错误）", () => {
    const rules = loadRules(workspace);
    expect(rules.sources).toEqual([]);
    expect(rules.prompt).toBe("");
  });

  it("读到 AGENTS.md 并进提示词", () => {
    fs.writeFileSync(path.join(workspace, "AGENTS.md"), "# 规则\n\n不要动 src/legacy。", "utf8");
    const rules = loadRules(workspace);
    expect(rules.sources.map((s) => s.id)).toEqual(["AGENTS.md"]);
    expect(rules.prompt).toContain("不要动 src/legacy");
  });

  it("空白文件不算规则（避免空提示词段）", () => {
    fs.writeFileSync(path.join(workspace, "AGENTS.md"), "   \n\n  ", "utf8");
    expect(loadRules(workspace).sources).toEqual([]);
  });

  it(".loopsoar/AGENTS.md 与根目录同时存在时两份都在", () => {
    fs.writeFileSync(path.join(workspace, "AGENTS.md"), "根规则", "utf8");
    fs.mkdirSync(path.join(workspace, ".loopsoar"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".loopsoar", "AGENTS.md"), "子规则", "utf8");
    const rules = loadRules(workspace);
    expect(rules.sources.length).toBe(2);
    expect(rules.prompt).toContain("根规则");
    expect(rules.prompt).toContain("子规则");
  });
});
