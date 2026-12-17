/**
 * 外部 CLI 的模型必须按 provider 分组。
 *
 * 现场：ACP 的 configOptions 返回的是「这个 CLI 里所有已认证 provider 的模型」，
 * 实测本机 opencode 395 条 = openrouter 340 + opencode-go 31 + opencode 13 + sensenova 6 + agnes 3 + deepseek 2。
 * 全部平铺 → 用户看到的「NIM/AMD/Agnes/opencode 混为一谈」。
 * 现在：CLI 自己的 provider 置顶展开，其余折叠。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("模型按 provider 分组", () => {
  it("列表是扁平的（按提供商分类只到智能体这一层）", () => {
    const list = read("packages/ui/src/CliModelList.tsx");
    // 用户明确要求去掉二级分组；这里守住「不再有 provider 子分组」。
    expect(list).not.toContain("openGroups");
    expect(list).not.toContain("primaryProvider");
    expect(list).toContain("免费优先");
  });

  it("搜索只过滤，不改变选中态", () => {
    const list = read("packages/ui/src/CliModelList.tsx");
    expect(list).toContain("models.filter(");
    expect(list).not.toContain("onChooseAgent");
  });

  it("ExecutorGroup 用分组组件渲染外部 CLI 模型", () => {
    const group = read("packages/ui/src/ExecutorGroup.tsx");
    expect(group).toContain("<CliModelList");
    expect(group).toContain("onChoose={(modelId) => onChooseAgentModel(agent.id, modelId)}");
  });
});
