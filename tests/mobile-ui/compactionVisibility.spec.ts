/**
 * 上下文压缩的可见性 + 「回到最新」居中。
 *
 * 用户要求（m12385，paraphrase）：默认 loop 里有没有上下文压缩？没有就加上，
 * 并且思考历程里要有明确说明，开始压缩与结束都要有环节，跟 bash 一样。
 * 附带：回到最新按钮没有居中。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { appendTimelineStep } from "../../packages/ui/src/timeline.ts";

const css = fs.readFileSync("packages/mobile-ui/src/app.css", "utf8");
const card = fs.readFileSync("packages/mobile-ui/src/components/MessageCard.tsx", "utf8");
const loop = fs.readFileSync("packages/core/src/tool_loop.ts", "utf8");
const assembly = fs.readFileSync("packages/services/src/turnAssembly.ts", "utf8");
const turnBudget = fs.readFileSync("packages/services/src/chatTurnBudget.ts", "utf8");
const stream = fs.readFileSync("packages/ui/src/kernelStreamState.ts", "utf8");

describe("压缩环节可见", () => {
  it("loop 内压缩前先播报 start（与 bash 的运行中同形）", () => {
    expect(loop).toContain('compactionPhase: "start"');
    expect(loop).toContain("estimateMessagesTokens(roundMessages) + estimateToolsTokens(toolList)");
  });

  it("loop 内压缩完成时播报 end", () => {
    expect(loop).toContain('compactionPhase: "end"');
  });

  it("回合前压缩同样有 start 与 end", () => {
    expect(assembly).toContain("onCompactStart");
    expect(fs.readFileSync("packages/services/src/chat.ts", "utf8")).toContain("compactionProgress");
    expect(turnBudget).toContain('compactionPhase: "start"');
    expect(turnBudget).toContain('compactionPhase: "end"');
  });

  it("事件被投影成时间线节点（不会被合并成一步）", () => {
    expect(stream).toContain('data.compactionPhase === "start"');
    const steps = appendTimelineStep(
      [],
      { kind: "compress", phase: "start", text: "开始", beforeTokens: 90_000 },
    );
    const both = appendTimelineStep(steps, { kind: "compress", phase: "end", text: "完成", afterTokens: 40_000 });
    expect(both).toHaveLength(2);
    expect(both[0]?.kind).toBe("compress");
    expect(both[1]?.kind).toBe("compress");
  });

  it("移动端有对应的渲染分支与文案", () => {
    expect(card).toContain('case "compress"');
    expect(card).toContain("上下文压缩");
    expect(card).toContain("压缩完成");
  });
});

describe("回到最新居中", () => {
  it("覆盖掉带 translate(-50%) 的旧动画（fill-mode 会让按钮永久左移半宽）", () => {
    // 旧 keyframes 终态是 translate(-50%, 0) 且 fill-mode: both → 会覆盖 static 定位。
    // 修法不是删旧规则，而是**在后面**用只动 Y 的动画覆盖它（层叠顺序决定生效者）。
    const overrideAt = css.indexOf("animation: jump-in-static");
    const baseAt = css.indexOf("animation: jump-in 160ms");
    expect(overrideAt).toBeGreaterThan(baseAt);
    expect(css).toContain("@keyframes jump-in-static");
    expect(css).not.toMatch(/@keyframes jump-in-static \{[\s\S]{0,160}translate\(-50%/);
  });

  it("水平居中靠 align-self，不再靠 transform", () => {
    expect(css).toMatch(/\.chat-jump-latest \{[\s\S]{0,200}align-self: center/);
  });
});
