/**
 * 回归：登录后打开一段长对话，历史轮次必须完整出现。
 *
 * 为什么值得专门一条用例：这个问题在实机上表现为"只剩最后一轮"，
 * 而它既不是渲染问题也不是 reducer 问题——是**投影里根本没有历史轮**。
 * 宿主 /api/view 现在额外给 turns，前端据此补时间线；
 * 这条用例锁住"补得对不对 + 当前轮不重复"。
 */
import { describe, expect, it } from "vitest";
import {
  mergeProjectionWithEvents,
  mergeTurnsIntoProjection,
} from "../../packages/mobile-ui/src/state/kernelSync.js";
import type { KernelProjectionSource } from "loopsoar-ui/kernelStreamState";

const projection: KernelProjectionSource = {
  sessionId: "s1",
  status: "done",
  finalText: "第三轮的回复",
  turn: 3,
  tools: [],
  lastSeq: 30,
};

describe("逐轮历史拼装", () => {
  it("历史轮按 user/assistant 交替铺开，当前轮只有 user 气泡", () => {
    const stream = mergeTurnsIntoProjection(projection, [
      { turn: 1, user: "第一问", assistant: "第一答" },
      { turn: 2, user: "第二问", assistant: "第二答" },
      { turn: 3, user: "第三问", assistant: "第三轮的回复" },
    ]);
    expect(stream.messages.map((message) => message.id)).toEqual([
      "u-turn-1",
      "k-final-turn-1",
      "u-turn-2",
      "k-final-turn-2",
      "u-turn-3",
      "k-final-30",
    ]);
    expect(stream.messages.filter((message) => message.role === "user")).toHaveLength(3);
  });

  it("被中止的轮次只留用户气泡，不伪造助手回复", () => {
    const stream = mergeTurnsIntoProjection(projection, [
      { turn: 1, user: "第一问", assistant: "" },
      { turn: 3, user: "第三问", assistant: "" },
    ]);
    expect(stream.messages.map((message) => message.id)).toEqual([
      "u-turn-1",
      "u-turn-3",
      "k-final-30",
    ]);
  });

  it("没有 turns 时行为不变（旧宿主兼容）", () => {
    const merged = mergeProjectionWithEvents(projection, []);
    expect(merged.stream.messages.map((message) => message.id)).toEqual(["k-final-30"]);
  });
});
