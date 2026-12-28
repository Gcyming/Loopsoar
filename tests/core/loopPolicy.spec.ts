/**
 * 循环策略单元：防循环计数 / 无进度追踪。
 *
 * 这两条策略原先内联在 runToolLoop 里，边界值只能靠整轮跑一遍才知道。
 * 抽出来后直接钉边界：第几次算「重复」、warn 与 stop 的先后、失败不计进度。
 */
import { describe, expect, it } from "vitest";
import { NoProgressTracker, RepeatGuard, ToolCallIdRegistry, canonicalizeArgs } from "../../packages/core/src/engine/policy.ts";

describe("RepeatGuard", () => {
  it("第一次不算重复；同名不同参各自计数", () => {
    const guard = new RepeatGuard({ warnAt: 3, stopAt: 5 });
    expect(guard.note("read", { path: "a" })).toMatchObject({ count: 1, warn: false, stop: false });
    expect(guard.note("read", { path: "b" })).toMatchObject({ count: 1, warn: false });
    expect(guard.countOf("read", { path: "a" })).toBe(1);
  });

  it("达到 warn 阈值只提示，达到 stop 阈值才停", () => {
    const guard = new RepeatGuard({ warnAt: 3, stopAt: 5 });
    guard.note("click", { target: "e1" });
    guard.note("click", { target: "e1" });
    const third = guard.note("click", { target: "e1" });
    expect(third).toMatchObject({ count: 3, warn: true, stop: false });
    guard.note("click", { target: "e1" });
    const fifth = guard.note("click", { target: "e1" });
    expect(fifth).toMatchObject({ count: 5, warn: true, stop: true });
  });

  it("阈值被夹取：warn 至少 2，stop 至少 warn+1（防止误配置把第一次调用就停掉）", () => {
    const guard = new RepeatGuard({ warnAt: 1, stopAt: 1 });
    expect(guard.note("x", {})).toMatchObject({ count: 1, warn: false, stop: false });
    expect(guard.note("x", {})).toMatchObject({ count: 2, warn: true, stop: false });
    // stop 被夹到 warn+1 = 3：第三轮即停止（阈值配错时也只会更早停，不会永不触发）。
    expect(guard.note("x", {}).stop).toBe(true);
  });

  it("参数无法序列化时退化为按名称计数（宁可多提示，不漏判）", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const guard = new RepeatGuard({ warnAt: 2, stopAt: 3 });
    expect(guard.note("weird", circular)).toMatchObject({ count: 1, warn: false });
    expect(guard.note("weird", circular)).toMatchObject({ count: 2, warn: true });
    expect(guard.countOf("weird", circular)).toBe(2);
  });

  it("reset 清空计数", () => {
    const guard = new RepeatGuard({ warnAt: 2, stopAt: 3 });
    guard.note("x", {});
    guard.reset();
    expect(guard.note("x", {})).toMatchObject({ count: 1, warn: false });
  });
});

describe("NoProgressTracker", () => {
  it("连续空转达到阈值才判死；有进展即清零", () => {
    const tracker = new NoProgressTracker(3);
    expect(tracker.idle()).toBe(1);
    expect(tracker.exceeded()).toBe(false);
    tracker.progress();
    expect(tracker.idle()).toBe(1);
    tracker.idle();
    expect(tracker.exceeded()).toBe(false);
    tracker.idle();
    expect(tracker.exceeded()).toBe(true);
    expect(tracker.streakCount()).toBe(3);
  });

  it("阈值至少为 1（阈值 0 会让每一轮都被判成死循环）", () => {
    const tracker = new NoProgressTracker(0);
    expect(tracker.limit()).toBe(1);
    tracker.idle();
    expect(tracker.exceeded()).toBe(true);
  });
});

describe("RepeatGuard 参数键规范化", () => {
  it("对象键顺序不同但语义相同 → 计为同一次重复", () => {
    const guard = new RepeatGuard({ warnAt: 2, stopAt: 3 });
    expect(guard.note("read", { a: 1, b: 2 }).count).toBe(1);
    expect(guard.note("read", { b: 2, a: 1 }).count).toBe(2);
    expect(guard.note("read", { b: 2, a: 1 }).stop).toBe(true);
    expect(guard.countOf("read", { a: 1, b: 2 })).toBe(3);
  });

  it("嵌套对象顺序无关；undefined 字段与缺省等价", () => {
    expect(canonicalizeArgs({ z: 1, a: { y: 2, x: 3 }, skip: undefined })).toBe(
      canonicalizeArgs({ a: { x: 3, y: 2 }, z: 1 }),
    );
  });

  it("循环引用抛错（交给 RepeatGuard 退化为按名称计数）", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => canonicalizeArgs(circular)).toThrow();
  });
});

describe("ToolCallIdRegistry", () => {
  it("合法唯一 id 原样保留；空/重复 id 现场生成唯一 id", () => {
    const registry = new ToolCallIdRegistry();
    expect(registry.reserve("t1", 1, 0)).toBe("t1");
    expect(registry.reserve("t1", 1, 1)).toBe("call_r1_1");
    expect(registry.reserve("", 1, 2)).toBe("call_r1_2");
    expect(registry.reserve("  ", 2, 0)).toBe("call_r2_0");
    expect(registry.reserve("t1", 2, 1)).toBe("call_r2_1");
  });

  it("生成 id 与已有生成 id 冲突时继续加后缀", () => {
    const registry = new ToolCallIdRegistry();
    expect(registry.reserve("call_r1_1", 1, 0)).toBe("call_r1_1");
    expect(registry.reserve("", 1, 1)).toBe("call_r1_1_1");
    expect(registry.reserve("", 1, 2)).toBe("call_r1_2");
  });
});
