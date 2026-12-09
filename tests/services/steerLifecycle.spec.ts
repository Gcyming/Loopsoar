/**
 * 插话总线随本轮结束一起清理。
 *
 * 不清的后果（本轮修的 bug）：这一轮结束后 bus 仍在 Map 里，
 * steer() 认为"有运行中的回合"并返回 accepted:true，可指令永远不会被注入 ——
 * 用户看到"投递成功但它没听见"。清理后应正确回 no-running。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";

const chat = fs.readFileSync("packages/services/src/chat.ts", "utf8");

describe("转向总线生命周期", () => {
  it("流收尾时清理本轮的 steer 总线", () => {
    expect(chat).toContain("if (this.steerBuses.get(sessionId) === steers) this.steerBuses.delete(sessionId);");
  });

  it("清理是条件式的：不能删掉新一轮的总线", () => {
    const idx = chat.indexOf("if (this.steerBuses.get(sessionId) === steers)");
    expect(idx).toBeGreaterThan(0);
    // 同一 finally 里，controller 的清理也是条件式的（同一条约定）
    expect(chat).toContain("if (this.aborts.get(sessionId) === controller) this.aborts.delete(sessionId);");
  });

  it("没有运行中的轮次时返回 no-running（而不是假成功）", () => {
    expect(chat).toContain('reason: "no-running"');
  });
});
