/**
 * 两个模型入口必须给出同一套选项。
 *
 * 现场：搜索栏（Composer）已经能选外部 CLI，Vibecoding 的控制条却只列内部供应商 ——
 * 同一个产品里同样的「选模型」给出两套答案，用户自然以为 CLI 在那边不可用。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Vibecoding 与输入区的模型菜单一致性", () => {
  it("Vibecoding 胶囊也渲染智能体目录（含外部 CLI）", () => {
    const vibe = read("packages/ui/src/VibeControls.tsx");
    expect(vibe).toContain("agents?: AgentSummary[]");
    expect(vibe).toContain("onChooseAgent");
    expect(vibe).toContain("composer.executorGroup");
  })

  it("智能体列表从 App 一路透传到 Vibecoding（不是只在 Composer 里）", () => {
    expect(read("packages/ui/src/StartPageChat.tsx")).toContain("agents={agents}");
    expect(read("packages/ui/src/StartPageNewTab.tsx")).toContain("agents={agents}");
    expect(read("packages/ui/src/startPageTypes.ts")).toContain("agents?: AgentSummary[]");
  })

  it("Vibecoding 点内置供应商模型时也先确认当前内置执行者", () => {
    const vibe = read("packages/ui/src/VibeControls.tsx");
    expect(vibe).toContain("chooseBuiltinModel(");
    expect(vibe).toContain("activeAgent.id");
  })
})
