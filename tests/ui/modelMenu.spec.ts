/**
 * 模型菜单的交互守卫：搜索、吸顶、胶囊显示真实执行者。
 *
 * 三条都来自用户的实际反馈：
 *   · 146 个模型展开后没有搜索 → 顶部必须是搜索栏；
 *   · 列表一滚推理档位就被顶出视口 → 它必须 sticky 钉住；
 *   · 切到外部 CLI 后模型胶囊纹丝不动 → 胶囊必须显示「谁在跑 + 它的模型」。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("模型菜单交互守卫", () => {
  it("顶部是搜索栏（不再有「选择模型 · 跨供应商」标题）", () => {
    const menu = read("packages/ui/src/ModelMenu.tsx");
    expect(menu).toContain("model-menu-search");
    expect(menu).not.toContain("composer.modelMenuTitle");
  })

  it("搜索栏与推理档位吸顶（列表滚动时不被顶出视口）", () => {
    const menu = read("packages/ui/src/ModelMenu.tsx");
    expect(menu).toContain('position: "sticky"')
    // 档位必须在这个吸顶块里：取值出现在 sticky 之后、执行者目录之前
    const sticky = menu.indexOf('position: "sticky"')
    const effort = menu.indexOf("effortRow")
    // 用标签形式定位：import 语句里的 ExecutorGroup 出现在文件开头，不能拿来比位置。
    const group = menu.indexOf("<ExecutorGroup")
    expect(sticky).toBeGreaterThan(-1)
    expect(effort).toBeGreaterThan(sticky)
    expect(group).toBeGreaterThan(effort)
  })

  it("模型胶囊显示外部 CLI 自己的模型，而不是供应商那一行", () => {
    const composer = read("packages/ui/src/Composer.tsx");
    expect(composer).toContain("chipModelLabel")
    expect(composer).toContain("activeAgent.cliModel")
  })

  it("智能体目录下能按搜索词过滤模型", () => {
    // 外部 CLI 的模型渲染已抽到 CliModelList（按 provider 分组，过滤逻辑在那里）。
    const group = read("packages/ui/src/CliModelList.tsx");
    expect(group).toContain("m.label.toLowerCase().includes(q)")
    const builtin = read("packages/ui/src/ProviderModelList.tsx");
    expect(builtin).toContain("group.provider.toLowerCase().includes(q)")
  })

  it("选择模型不提前收起，选完推理档位后才关闭菜单", () => {
    const picker = read("packages/ui/src/useModelPicker.ts")
    const chooseStart = picker.indexOf("const chooseModel = useCallback")
    const chooseEnd = picker.indexOf("const effortReload", chooseStart)
    expect(picker.slice(chooseStart, chooseEnd)).not.toContain("setModelMenuOpen(false)")

    const app = read("packages/ui/src/App.tsx")
    const agentStart = app.indexOf("const chooseAgentModelFromMenu = useCallback")
    const agentEnd = app.indexOf("useComposerSqueeze", agentStart)
    expect(app.slice(agentStart, agentEnd)).not.toContain("setModelMenuOpen(false)")

    const composer = read("packages/ui/src/Composer.tsx")
    expect(composer).toContain("onReasoningEffortChange={(effort) => {")
    expect(composer).toMatch(/onReasoningEffortChange\(effort\);\s+onCloseModelMenu\(\);/)
  })

  it("点击内置智能体的模型时同步把它设为当前执行者", () => {
    const menu = read("packages/ui/src/ModelMenu.tsx")
    const builtin = menu.slice(menu.indexOf("renderBuiltinModels={(agentId)"), menu.indexOf("itemStyle={props.styles.modelMenuItem}"))
    expect(builtin).toContain("chooseBuiltinModel(")
    expect(builtin).toContain("agentId")
  })
})
