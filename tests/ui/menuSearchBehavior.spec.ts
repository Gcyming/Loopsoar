/**
 * 搜索态的交互约定。
 *
 * 现场：搜索后点其他 CLI 没反应；点了之后清空搜索又「跳」到别家，还出现异常换行。
 * 现在的规则：
 *   · 搜索命中智能体名 → 展开它；
 *   · 搜索没命中名字 → 保持折叠但**可点**，点了直接切换执行者；
 *   · 清空搜索只恢复完整列表，不改变任何选中态；
 *   · 名字与徽标单行不换行（长名字省略号）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("模型菜单搜索交互", () => {
  it("搜索中点击智能体直接切换执行者（不是只展开目录）", () => {
    const group = read("packages/ui/src/ExecutorGroup.tsx");
    expect(group).toContain("if (searching) {");
    expect(group).toContain("onChooseAgent(agent.id);");
  });

  it("搜索不再强制展开所有目录（那是点了没反应的原因）", () => {
    const group = read("packages/ui/src/ExecutorGroup.tsx");
    expect(group).not.toContain("forceOpen");
    expect(group).toContain("hitsAgent(agent) || expanded === agent.id");
  });

  it("名字与徽标单行不换行", () => {
    const group = read("packages/ui/src/ExecutorGroup.tsx");
    expect(group).toContain("textOverflow: \"ellipsis\"");
    expect(read("packages/ui/src/CliModelList.tsx")).toContain("textOverflow: \"ellipsis\"");
  });
});
