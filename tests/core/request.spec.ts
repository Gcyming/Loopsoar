/**
 * 请求装配：工具面变化必须进入对话本身。
 *
 * 为什么这条重要：工具面变化如果不进上下文，同一份 transcript 在不同时刻发出的请求并不相同，
 * 而模型也不知道自己刚失去了哪些工具，只能盲目重试。这里钉住：
 *   · 差异只声明变化（不重述全量）、顺序确定（同变化逐字相同 → 不破坏前缀缓存）；
 *   · 未变化时不注入任何东西；
 *   · 提示排在用户消息之前（先读环境再读指令）。
 */
import { describe, expect, it } from "vitest";
import { assembleRequest, diffToolSurface, toolSurfaceFingerprint, toolSurfaceNote } from "../../packages/core/src/engine/request.ts";

describe("diffToolSurface", () => {
  it("给出 added/removed，且顺序确定（排序后逐字相同）", () => {
    const a = diffToolSurface(["a", "b", "c"], ["c", "b", "d", "e"]);
    expect(a).toEqual({ added: ["d", "e"], removed: ["a"], changed: true });
    const b = diffToolSurface(["c", "b", "d", "e"], ["a", "b", "c"]);
    expect(b.added).toEqual(["a"]);
    expect(b.removed).toEqual(["d", "e"]);
  });

  it("未变化时 changed=false（不注入提示）", () => {
    expect(diffToolSurface(["a", "b"], ["b", "a"])).toEqual({ added: [], removed: [], changed: false });
  });

  it("重复名不产生假差异", () => {
    expect(diffToolSurface(["a", "a"], ["a"]).changed).toBe(false);
  });

  it("首次（previousTools 缺省）不声明差异", () => {
    const result = assembleRequest({ stable: "S", volatile: "V", history: [], userText: "hi", tools: ["a"] }, (m) => m);
    expect(result.diff.changed).toBe(false);
    expect(result.noteInjected).toBe(false);
    expect(result.messages).toHaveLength(2);
  });
});

describe("toolSurfaceNote", () => {
  it("写明失去/新增的工具，并提示不要再调已失去的", () => {
    const note = toolSurfaceNote({ added: ["browser_click"], removed: ["terminal_run"], changed: true })!;
    expect(note).toContain("已不可用：terminal_run");
    expect(note).toContain("新可用：browser_click");
    expect(note).toContain("不要再调用");
  });

  it("只增不减时也给出可读说明", () => {
    const note = toolSurfaceNote({ added: ["x"], removed: [], changed: true })!;
    expect(note).toContain("新可用：x");
    expect(note).not.toContain("已不可用");
  });
});

describe("assembleRequest", () => {
  const wrap = (m: { role: string; content: string }) => `${m.role}:${m.content}`;

  it("顺序：stable → 历史 → 工具面提示 → 用户消息（含 volatile）", () => {
    const result = assembleRequest(
      {
        stable: "SYS",
        volatile: "MEM",
        history: [{ role: "user", content: "旧问题" }, { role: "assistant", content: "旧回答" }],
        userText: "新问题",
        previousTools: ["a"],
        tools: ["b"],
      },
      wrap,
    );
    expect(result.messages).toEqual([
      "system:SYS",
      "user:旧问题",
      "assistant:旧回答",
      expect.stringContaining("工具面变化"),
      "user:新问题\n\nMEM",
    ]);
    expect(result.noteInjected).toBe(true);
    expect(result.diff.removed).toEqual(["a"]);
  });

  it("工具面未变：不插提示，消息数等于 1+历史+1", () => {
    const result = assembleRequest(
      { stable: "SYS", volatile: "", history: [{ role: "user", content: "q" }], userText: "n", previousTools: ["a"], tools: ["a"] },
      wrap,
    );
    expect(result.messages).toHaveLength(3);
    expect(result.noteInjected).toBe(false);
    expect(result.messages[2]).toBe("user:n");
  });
});

describe("toolSurfaceFingerprint", () => {
  it("顺序无关、去重（用于判断是否需要开新请求序列）", () => {
    expect(toolSurfaceFingerprint(["b", "a", "a"])).toBe("a,b");
    expect(toolSurfaceFingerprint(["a", "b"])).toBe(toolSurfaceFingerprint(["b", "a"]));
  });
});
