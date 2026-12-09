/**
 * 插话只记一次账。
 *
 * 实机现象：发一句插话后，思考历程里出现**两张**一模一样的「引导」卡。
 * 根因是两处都写了内核事件：ChatService.steer 立即写一次，
 * tool_loop 在轮次边界 drain 后又 emit 一次（stream 监听器转成 kernelSession.steer）。
 *
 * 正确语义：记账发生在**真正注入**的时刻。待发阶段的可见性归前端自己的待发状态，
 * 不该冒充"已经注入"。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";

const chat = fs.readFileSync("packages/services/src/chat.ts", "utf8");
const loop = fs.readFileSync("packages/core/src/tool_loop.ts", "utf8");

describe("插话记账只发生一次", () => {
  it("ChatService.steer 不再立即写内核事件", () => {
    const start = chat.indexOf("  steer(sessionId: string | undefined");
    const body = chat.slice(start, chat.indexOf("  /** 撤销一条尚未注入的引导", start));
    expect(body).not.toContain("kernel?.session(target)?.steer");
  });

  it("注入时刻由 tool_loop 的 drain 发出（唯一记账点）", () => {
    expect(loop).toContain("const steerItems = steers.drain();");
    expect(loop).toContain('emit("steer"');
  });

  it("收尾前仍会 drain 一次（模型只出正文时也能注入）", () => {
    expect(loop).toContain("const lateSteers = steers.drain();");
  });
});
