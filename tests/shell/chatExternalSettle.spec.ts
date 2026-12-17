/**
 * 外部 CLI 轮次的收尾链（这次真正的原因）。
 *
 * 现场：切到外部 CLI 后，界面停在「正在输出…」，停止键点了没用，气泡永远不收尾。
 * 根因不是三个 bug，而是一条链没挂上：
 *   const turn = external ? runExternalTurn(...) : chatService.stream(...).then(...)
 * 运算符优先级让 .then/.catch/.finally 只属于 else 分支 —— 外部轮次永远不收尾，
 * 且 runExternalTurn 从不发 done 事件，UI 自然也收不到。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("外部 CLI 收尾链守卫", () => {
  it("收尾链挂在 turn 上，而不是三元表达式的 else 分支", () => {
    const text = read("packages/shell/src/main/domains/chat.ts");
    expect(text).toContain("turn");
    expect(text).toMatch(/turn\s*\n\s*\.then\(/);
  });

  it("外部轮次自己发 done（ChatService 那条 finally 不覆盖它）", () => {
    const text = read("packages/shell/src/main/domains/chatExternal.ts");
    expect(text).toContain('meta: { type: "done" }');
    expect(text).toContain("status: result.status");
  });

  it("模型胶囊只显示模型名（不带执行者前缀）", () => {
    const composer = read("packages/ui/src/Composer.tsx");
    expect(composer).toContain("shortModelName(activeAgent.cliModel)");
  });
});
