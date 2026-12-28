/**
 * 档位是「模型的属性」，不是全局固定的。
 *
 * 现场：外部 CLI 的档位永远显示 off。根因是用了一张全局白名单去猜，
 * 而实测 opencode 的 effort 项随模型出现/消失：
 *   deepseek-v4.1-flash-free → ["low","high","max","default"]
 *   big-pickle                → 没有 effort 项
 * 所以 UI 必须按当前模型问一次（agents:cliEfforts）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("档位跟随模型", () => {
  it("主进程提供按模型查档位的通道", () => {
    expect(read("packages/shell/src/main/acpRunner.ts")).toContain("export async function listAcpEfforts");
    expect(read("packages/shell/src/main/domains/agents.ts")).toContain("agents:cliEfforts");
    expect(read("packages/contracts/src/channels/agents.ts")).toContain("agents:cliEfforts")
  })

  it("UI 按当前模型去问，而不是拿全局表猜", () => {
    const picker = read("packages/ui/src/useModelPicker.ts");
    expect(picker).toContain("cliEfforts({")
    expect(picker).toContain("externalAgent?.cliModel")
    // 探测中、失败或当前模型未声明档位时，不拿任何猜测的可点击选项兜底。
    expect(picker).toContain('cliEffortState.status === "ready" ? cliEffortState.options : []');
    expect(picker).not.toContain("CLI_EFFORT_FALLBACK");
    expect(read("packages/ui/src/ModelMenu.tsx")).toContain('props.effortStatus === "error"');
    expect(read("packages/ui/src/VibeControls.tsx")).toContain('effortStatus === "error"');
  })

  it("档位在设完模型之后才设置（项是否存在取决于模型）", () => {
    const text = read("packages/shell/src/main/acpRunner.ts");
    const modelAt = text.indexOf('configId: "model"', text.indexOf("runAcpTurn"))
    const effortAt = text.indexOf("configId: effortConfigId", text.indexOf("runAcpTurn"))
    expect(modelAt).toBeGreaterThan(-1)
    expect(effortAt).toBeGreaterThan(modelAt)
    expect(text).toContain('findEffortConfigOption(configOptions)')
    expect(text).toContain('"reasoning_effort"')
  })
})
