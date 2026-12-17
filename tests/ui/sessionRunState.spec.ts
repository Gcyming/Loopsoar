/**
 * 会话运行态迁移（呼吸灯）单测：纯函数，不依赖 React/DOM。
 */
import { describe, expect, it } from "vitest";
import {
  applyRunningSnapshot,
  clearSettled,
  clearWaiting,
  markRunning,
  markSettled,
  markWaiting,
  type SessionRunMap,
} from "../../packages/ui/src/sessionRunState.ts";

describe("会话运行态", () => {
  it("流事件把会话标为运行中，且不覆盖等待态", () => {
    let map: SessionRunMap = {};
    map = markRunning(map, "s1", 1);
    expect(map.s1.phase).toBe("running");
    map = markWaiting(map, "s1", "ask", 2);
    map = markRunning(map, "s1", 3);
    // Agent 还在等用户：流事件不能把黄灯冲成橙灯
    expect(map.s1.phase).toBe("waiting");
  });

  it("结算后亮绿/红灯，点开该会话即清除", () => {
    let map: SessionRunMap = {};
    map = markSettled(map, "a", "done", null, 1);
    map = markSettled(map, "b", "failed", null, 2);
    expect(map.a.phase).toBe("done");
    expect(map.b.phase).toBe("failed");
    map = clearSettled(map, "a");
    expect(map.a).toBeUndefined();
    expect(map.b.phase).toBe("failed");
  });

  it("用户主动停止不留灯；正在看的会话也不留灯", () => {
    let map: SessionRunMap = {};
    map = markSettled(map, "a", "stopped", null, 1);
    expect(map.a).toBeUndefined();
    map = markSettled(map, "b", "done", "b", 2);
    expect(map.b).toBeUndefined();
  });

  it("等待态结算后回到运行中（黄灯只在真的需要应答时亮）", () => {
    let map: SessionRunMap = {};
    map = markWaiting(map, "a", "perm", 1);
    map = clearWaiting(map, "a", 2);
    expect(map.a.phase).toBe("running");
  });

  it("主进程快照只覆盖 running：消失的运行会话被清掉，红灯保留", () => {
    let map: SessionRunMap = {};
    map = markRunning(map, "old", 1);
    map = markSettled(map, "fail", "failed", null, 2);
    map = applyRunningSnapshot(map, ["live"], 3);
    expect(map.old).toBeUndefined();
    expect(map.live.phase).toBe("running");
    expect(map.fail.phase).toBe("failed");
  });
});
