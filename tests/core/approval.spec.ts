/**
 * 审批内核（core/approval）：多端一次结算 + eventId 幂等 + pass 语义 + 默认拒绝。
 *
 * 这些用例是「多端同时在线」的安全底线：
 *   · 重连的端重复 request 不能产生第二次询问，也不能重置超时（否则确认可以无限续命）；
 *   · 谁点谁生效，迟到/重复的应答必须返回 false（不能改已结算结果）；
 *   · 所有端都 pass 时按拒绝结算（fail-closed），绝不因为"没人管"而放行。
 */
import { describe, expect, it } from "vitest";
import { ApprovalBroker } from "../../packages/core/src/approval.ts";

function broker(over: Partial<ConstructorParameters<typeof ApprovalBroker>[0]> = {}) {
  return new ApprovalBroker({ timeoutMs: 1_000, voters: ["desktop", "mobile"], ...over });
}

describe("ApprovalBroker：eventId 幂等", () => {
  it("同一 eventId 重复 request 返回同一个 Promise（不产生第二次询问）", async () => {
    let requested = 0;
    const b = broker({ onRequested: () => (requested += 1) });
    const first = b.request({ eventId: "e1", toolName: "browser_click" });
    const second = b.request({ eventId: "e1", toolName: "browser_click" });
    expect(second).toBe(first);
    expect(requested).toBe(1);
    expect(b.size).toBe(1);
    b.respond("e1", "desktop", "allow-once");
    await expect(first).resolves.toMatchObject({ choice: "allow-once", by: "desktop", settledBy: "client" });
  });

  it("重连的端用 pending() 恢复弹窗（拿得到谁还没表态）", () => {
    const b = broker();
    void b.request({ eventId: "e2", toolName: "file_write", target: "a.txt", reason: "写入" });
    const [pending] = b.list();
    expect(pending).toMatchObject({ eventId: "e2", toolName: "file_write", target: "a.txt" });
    expect(pending?.awaiting.sort()).toEqual(["desktop", "mobile"]);
    b.respond("e2", "mobile", "deny");
  });
});

describe("ApprovalBroker：一次结算", () => {
  it("一端点了就结算，另一端迟到应答返回 false", async () => {
    const b = broker();
    const p = b.request({ eventId: "e3", toolName: "t" });
    expect(b.respond("e3", "desktop", "allow-once")).toBe(true);
    await expect(p).resolves.toMatchObject({ choice: "allow-once" });
    expect(b.respond("e3", "mobile", "deny")).toBe(false);
    expect(b.size).toBe(0);
  });

  it("不在投票集合里的端不能表态", () => {
    const b = broker();
    void b.request({ eventId: "e4", toolName: "t" });
    expect(b.respond("e4", "attacker", "allow-once")).toBe(false);
    expect(b.size).toBe(1);
    b.respond("e4", "desktop", "deny");
  });

  it("已 pass 的端不能再表态（幂等，不改变结果）", async () => {
    const b = broker();
    const p = b.request({ eventId: "e5", toolName: "t" });
    expect(b.respond("e5", "desktop", "pass")).toBe(true);
    expect(b.respond("e5", "desktop", "allow-once")).toBe(false);
    b.respond("e5", "mobile", "allow-once");
    await expect(p).resolves.toMatchObject({ choice: "allow-once", by: "mobile" });
  });
});

describe("ApprovalBroker：默认拒绝", () => {
  it("所有端都 pass → 按拒绝结算（不是放行）", async () => {
    const b = broker();
    const p = b.request({ eventId: "e6", toolName: "t" });
    b.respond("e6", "desktop", "pass");
    b.respond("e6", "mobile", "pass");
    await expect(p).resolves.toMatchObject({ choice: "deny", settledBy: "vote-exhausted" });
  });

  it("超时按拒绝结算，并给出可读原因", async () => {
    const b = broker({ timeoutMs: 20 });
    const outcome = await b.request({ eventId: "e7", toolName: "t" });
    expect(outcome.choice).toBe("deny");
    expect(outcome.settledBy).toBe("timeout");
    expect(outcome.customReason).toContain("超时");
  });

  it("clearAll：全部按拒绝结算并返回数量", async () => {
    const settled: string[] = [];
    const b = broker({ onSettled: (o) => settled.push(`${o.eventId}:${o.settledBy}`) });
    const a = b.request({ eventId: "a", toolName: "t" });
    const c = b.request({ eventId: "c", toolName: "t" });
    expect(b.clearAll()).toBe(2);
    await expect(a).resolves.toMatchObject({ choice: "deny", settledBy: "cleared" });
    await expect(c).resolves.toMatchObject({ choice: "deny", settledBy: "cleared" });
    expect(settled.sort()).toEqual(["a:cleared", "c:cleared"]);
    expect(b.size).toBe(0);
  });

  it("结算回调抛错不影响结算结果", async () => {
    const b = broker({ onSettled: () => { throw new Error("listener boom"); } });
    const p = b.request({ eventId: "e8", toolName: "t" });
    expect(() => b.respond("e8", "desktop", "allow-once")).not.toThrow();
    await expect(p).resolves.toMatchObject({ choice: "allow-once" });
  });
});
