/**
 * 控制权 → 接管锁：状态是唯一事实，锁只是它的影子。
 *
 * 守护三件事：
 *   ① Agent 不能把控制权让给用户（否则它可以靠"主动让渡"逃避后续判定）；
 *   ② 用户接管后，本轮结束不能把锁又打开（此前 `onTurnSettled` 无条件解锁就是这个坑）；
 *   ③ 锁推送失败不影响状态迁移（页面未就绪是时序问题）。
 */
import { describe, expect, it } from "vitest";
import { createBrowserControlBridge } from "../../packages/shell/src/main/browserControlBridge.ts";

function setup(opts: { failLock?: boolean } = {}) {
  const calls: Array<{ sessionId: string; locked: boolean; label?: string }> = [];
  const errors: unknown[] = [];
  const bridge = createBrowserControlBridge({
    lock: (sessionId, locked, label) => {
      calls.push({ sessionId, locked, ...(label !== undefined ? { label } : {}) });
      if (opts.failLock) throw new Error("页面未就绪");
    },
    now: () => 1,
    onError: (_sid, err) => errors.push(err),
  });
  return { bridge, calls, errors };
}

describe("createBrowserControlBridge", () => {
  it("acquire 上锁并进入 agent 态", () => {
    const { bridge, calls } = setup();
    const result = bridge.acquire("s1", "本轮任务开始");
    expect(result.ok).toBe(true);
    expect(result.snapshot.state).toBe("agent");
    expect(calls).toEqual([{ sessionId: "s1", locked: true, label: "本轮任务开始" }]);
    expect(bridge.canAct("s1")).toBe(true);
  });

  it("release 解锁回到 idle", () => {
    const { bridge, calls } = setup();
    bridge.acquire("s1");
    bridge.release("s1");
    expect(bridge.snapshot("s1").state).toBe("idle");
    expect(calls.at(-1)).toMatchObject({ locked: false });
    expect(bridge.canAct("s1")).toBe(false);
  });

  it("用户接管后，本轮结束不解锁也不改状态（关键回归）", () => {
    const { bridge, calls } = setup();
    bridge.acquire("s1");
    bridge.takeover("s1", "user");
    const before = calls.length;
    const released = bridge.release("s1");
    expect(released.ok).toBe(false);
    expect(bridge.snapshot("s1").state).toBe("user");
    expect(bridge.canAct("s1")).toBe(false);
    // release 仍会同步一次（页面状态可能变了），但推的一定是"不上锁"。
    expect(calls.slice(before).every((call) => call.locked === false)).toBe(true);
  });

  it("交还控制权回到 agent 并重新上锁", () => {
    const { bridge, calls } = setup();
    bridge.acquire("s1");
    bridge.takeover("s1");
    bridge.handBack("s1");
    expect(bridge.snapshot("s1").state).toBe("agent");
    expect(calls.at(-1)).toMatchObject({ locked: true });
    expect(bridge.canAct("s1")).toBe(true);
  });

  it("pause / resume：暂停期间 Agent 不能动手", () => {
    const { bridge } = setup();
    bridge.acquire("s1");
    bridge.pause("s1");
    expect(bridge.canAct("s1")).toBe(false);
    bridge.resume("s1");
    expect(bridge.canAct("s1")).toBe(true);
  });

  it("空会话 id → 可读失败，不推锁", () => {
    const { bridge, calls } = setup();
    const result = bridge.acquire("  ");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("会话 id");
    expect(calls).toEqual([]);
  });

  it("锁推送失败不影响状态迁移，错误进 onError", () => {
    const { bridge, errors } = setup({ failLock: true });
    const result = bridge.acquire("s1");
    expect(result.ok).toBe(true);
    expect(bridge.snapshot("s1").state).toBe("agent");
    expect(errors.length).toBeGreaterThan(0);
  });

  it("drop 后重新 acquire 是干净状态（不继承幽灵接管）", () => {
    const { bridge } = setup();
    bridge.acquire("s1");
    bridge.takeover("s1");
    bridge.drop("s1");
    expect(bridge.snapshot("s1").state).toBe("idle");
    expect(bridge.acquire("s1").ok).toBe(true);
  });

  it("snapshots 反映所有会话的控制权", () => {
    const { bridge } = setup();
    bridge.acquire("s1");
    bridge.acquire("s2");
    bridge.takeover("s2");
    expect(bridge.snapshots().map((item) => `${item.tabId}:${item.state}`).sort()).toEqual(["s1:agent", "s2:user"]);
  });
});
