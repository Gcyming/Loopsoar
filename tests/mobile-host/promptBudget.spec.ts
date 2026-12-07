/**
 * 每轮固定开销：记忆召回与技能提示的预算。
 *
 * 这两段内容**每轮都会进提示词**，所以它们的上限直接等于每轮成本。
 * 之前技能会把 body 前 600 字塞进来、记忆不做单条截断——两条技能 + 五条长记忆
 * 能吃掉两三千 token，而用户九成时间只用到其中一条。
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HostMemory } from "../../packages/mobile-host/src/memory.ts";
import { SkillHost } from "../../packages/mobile-host/src/skills.ts";

let dataDir: string;
let workspace: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-budget-"));
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-budget-ws-"));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("记忆召回预算", () => {
  it("没有命中时不占上下文（返回空串）", () => {
    const memory = new HostMemory(dataDir);
    expect(memory.promptFor("完全无关的一句话")).toBe("");
  });

  it("单条超过 200 字会被截断", () => {
    const memory = new HostMemory(dataDir);
    const long = "用户偏好：" + "很长的说明".repeat(60);
    memory.add(long, { source: "user" });
    memory.flush();
    const prompt = memory.promptFor("用户偏好是什么");
    expect(prompt.length).toBeGreaterThan(0);
    // 正文单条不超过 200 字 + 省略号
    const body = prompt.split("\n").slice(1).join("\n");
    expect(body.length).toBeLessThan(260);
    expect(body).toContain("…");
  });

  it("最多 5 条", () => {
    const memory = new HostMemory(dataDir);
    for (let i = 0; i < 8; i += 1) {
      memory.add("偏好项 " + i + "：回答要短", { source: "user" });
    }
    memory.flush();
    const lines = memory.promptFor("回答要短").split("\n").filter((line) => /^\d+\./.test(line));
    expect(lines.length).toBeLessThanOrEqual(5);
  });
});

describe("技能提示预算", () => {
  function writeSkill(name: string, description: string, body: string): void {
    const dir = path.join(workspace, ".loopsoar", "skills", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: " + description + "\n---\n" + body, "utf8");
  }

  it("只给名字与一句话，不塞正文", () => {
    writeSkill("deploy", "部署到测试环境", "步骤一".repeat(400));
    const skills = new SkillHost(dataDir, workspace);
    const prompt = skills.promptFor("帮我 deploy 一下");
    expect(prompt).toContain("deploy");
    // 正文没进来：整段提示很短
    expect(prompt.length).toBeLessThan(400);
    expect(prompt).not.toContain("步骤一步骤一步骤一步骤一步骤一步骤一步骤一步骤一步骤一步骤一步骤一步骤一");
  });

  it("没命中时返回空串", () => {
    writeSkill("deploy", "部署", "步骤");
    const skills = new SkillHost(dataDir, workspace);
    expect(skills.promptFor("今天天气如何")).toBe("");
  });
});
