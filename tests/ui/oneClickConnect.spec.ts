/**
 * 一键接入的守卫。
 *
 * 现场：用户看到「接入」按钮，点下去只是把长表单摊开，还得自己滚到下面点保存 ——
 * 对一个只想「能用起来」的人来说，那不是一键。现在的约定是：
 *   点接入 = 建档案 + 设为当前执行者 + 提示完成，中间不出现表单。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("一键接入外部 CLI", () => {
  it("点接入直接保存并设为默认（不展开表单）", () => {
    const text = read("packages/ui/src/AgentSettingsSection.tsx");
    expect(text).toContain("const connectCli = async");
    expect(text).toContain("setDefault: true");
    // 不得再回退成「只填草稿让用户自己保存」
    expect(text).not.toContain("用户只需点保存")
  })

  it("已有同 kind 的档案时直接切过去，不重复建条目", () => {
    const text = read("packages/ui/src/AgentSettingsSection.tsx");
    expect(text).toContain("agents.find((agent) => agent.cliKind === probe.kind)");
    expect(text).toContain("connectSwitched");
  })

  it("探测结果带 ACP 能力标记（接之前就知道体验档次）", () => {
    expect(read("packages/core/src/externalCli/probe.ts")).toContain("supportsAcp: acpCommandFor(preset.kind) !== null");
    expect(read("packages/ui/src/AgentSettingsSection.tsx")).toContain("probe.supportsAcp");
  })
})
