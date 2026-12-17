/**
 * 菜单里「输启动名就接」的守卫。
 *
 * 用户的原话：「有没有那种直接输入 CLI 启动名链接的——我在命令行敲 claude 就能开，
 * 把这个做成链接 CLI 的能力」。所以入口必须在**模型菜单**里，不在设置页深处。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("菜单内一键接入 CLI", () => {
  it("执行者目录底部有接入入口与输入框", () => {
    const group = read("packages/ui/src/ExecutorGroup.tsx");
    expect(group).toContain("executor-connect-open");
    expect(group).toContain("executor-connect-input");
    expect(group).toContain("api.agents");
    expect(group).toContain(".connect({ command, setDefault: true })")
  })

  it("接入成功后刷新列表并切过去（不必重开菜单）", () => {
    const group = read("packages/ui/src/ExecutorGroup.tsx");
    expect(group).toContain("onCliConnected?.()");
    expect(group).toContain("onChooseAgent(result.agent.id)");
    expect(read("packages/ui/src/App.tsx")).toContain("onCliConnected={reloadAgents}");
  })
})
