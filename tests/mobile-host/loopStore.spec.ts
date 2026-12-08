/**
 * Agent-Loop（移动端）：声明式配置、阶段收紧、预算夹紧、内置兜底。
 *
 * 这些规则是**权限边界**：放宽了就是漏洞，所以每条都固定住。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoopStore, CORE_LOOP_ID } from "../../packages/mobile-host/src/loopStore.ts";
import { BUDGET_HARD } from "../../packages/contracts/src/security-policy.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-loop-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ALL = ["ops_bash", "web_search", "web_fetch", "todo_write", "memory_add"];

describe("内置循环", () => {
  it("永远在列表第一位且不可删除", () => {
    const store = new LoopStore(tempDir());
    const state = store.snapshot();
    expect(state.loops[0]?.id).toBe(CORE_LOOP_ID);
    expect(state.loops[0]?.builtin).toBe(true);
    expect(() => store.remove(CORE_LOOP_ID)).toThrow();
  });

  it("没有自定义配置时，工具面不受限制（返回传入的 base）", () => {
    const store = new LoopStore(tempDir());
    expect(store.restrictTools(undefined, ALL)).toBeUndefined();
    expect(store.restrictTools(["ops_bash"], ALL)).toEqual(["ops_bash"]);
  });

  it("提示追加为空、上限为空", () => {
    const store = new LoopStore(tempDir());
    expect(store.promptAppend()).toBe("");
    expect(store.limits()).toEqual({});
  });
});

describe("保存与校验", () => {
  it("非法 id 被拒绝", () => {
    const store = new LoopStore(tempDir());
    expect(() => store.save({ id: "Bad_ID", name: "x" })).toThrow();
    expect(() => store.save({ id: CORE_LOOP_ID, name: "x" })).toThrow();
  });

  it("轮次上限被夹到 BUDGET_HARD 以内", () => {
    const store = new LoopStore(tempDir());
    store.save({ id: "fast", name: "快循环", maxRounds: 99_999, maxToolCalls: 0 });
    const saved = store.snapshot().loops.find((loop) => loop.id === "fast");
    expect(saved?.maxRounds).toBe(BUDGET_HARD.maxRounds);
    // 0 → clamp 到 1（min 是 1）
    expect(saved?.maxToolCalls).toBe(1);
  });

  it("重复阶段 id 被去重（不会因为一条重复就整份配置失效）", () => {
    const store = new LoopStore(tempDir());
    store.save({
      id: "dup",
      name: "重复阶段",
      stages: [
        { id: "plan", enabled: true },
        { id: "plan", enabled: false },
      ],
    });
    const saved = store.snapshot().loops.find((loop) => loop.id === "dup");
    expect(saved?.stages).toHaveLength(1);
    expect(saved?.stages?.[0]?.enabled).toBe(true);
  });

  it("持久化：新实例仍能读到（重启不丢）", () => {
    const dir = tempDir();
    const store = new LoopStore(dir);
    store.save({ id: "mine", name: "我的循环", systemPromptAppend: "先列计划" });
    store.setActive("mine");

    const reloaded = new LoopStore(dir);
    expect(reloaded.snapshot().activeId).toBe("mine");
    expect(reloaded.promptAppend()).toBe("先列计划");
  });
});

describe("阶段收紧工具面", () => {
  it("关闭内置阶段 → 该阶段工具被剔除", () => {
    const store = new LoopStore(tempDir());
    store.save({ id: "no-research", name: "跳过检索", stages: [{ id: "research", enabled: false }] });
    store.setActive("no-research");
    const allowed = store.restrictTools(undefined, ALL);
    expect(allowed).not.toContain("web_search");
    expect(allowed).not.toContain("web_fetch");
    // 其它阶段的工具仍然可见
    expect(allowed).toContain("ops_bash");
  });

  it("allowedTools 与阶段开关取交集（只能收紧）", () => {
    const store = new LoopStore(tempDir());
    store.save({
      id: "narrow",
      name: "窄面",
      allowedTools: ["ops_bash", "web_search"],
      stages: [{ id: "research", enabled: false }],
    });
    store.setActive("narrow");
    expect(store.restrictTools(undefined, ALL)).toEqual(["ops_bash"]);
  });

  it("base 白名单（plan 模式）与 loop 限制叠加", () => {
    const store = new LoopStore(tempDir());
    store.save({ id: "plan-ish", name: "x", allowedTools: ["ops_bash", "todo_write"] });
    store.setActive("plan-ish");
    // base 里只有这些只读工具，loop 又只允许两个 → 交集
    expect(store.restrictTools(["todo_write", "web_search"], ALL)).toEqual(["todo_write"]);
  });
});

describe("自定义阶段的提示", () => {
  it("启用的阶段提示会拼进系统提示，关闭的不拼", () => {
    const store = new LoopStore(tempDir());
    store.save({
      id: "staged",
      name: "自定义阶段",
      stages: [
        { id: "plan", enabled: true, prompt: "先写计划" },
        { id: "research", enabled: false, prompt: "不该出现" },
        { id: "review", enabled: true, name: "复核", prompt: "复核结论" },
      ],
    });
    store.setActive("staged");
    const text = store.promptAppend();
    expect(text).toContain("先写计划");
    expect(text).toContain("复核结论");
    expect(text).not.toContain("不该出现");
  });
});

describe("阶段开关必须真正生效", () => {
  it("关闭的阶段连同 enabled:false 一起提交（不能被过滤掉）", () => {
    const source = fs.readFileSync("packages/mobile-ui/src/pages/LoopPage.tsx", "utf8");
    // 不允许出现 "filter((stage) => ... stage.enabled)" 这种把关闭阶段丢掉的写法
    expect(source).not.toMatch(/filter\(\(stage\) => draft\.customStages \|\| stage\.enabled\)/);
    expect(source).toContain("const stages = draft.stages.map((stage) => ({");
  });
});

