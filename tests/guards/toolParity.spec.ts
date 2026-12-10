/**
 * 两端工具对照守卫。
 *
 * 用户要求"与 PC 同步发布"。这张对照表把已对齐 / 刻意不做的能力写死，
 * 守卫测试对着**真实工具清单**校验：标 shipped 的必须真的注册了，
 * 标 intentionally-absent 的必须确实没注册（否则表就是过期文档）。
 */
import { describe, expect, it } from "vitest";
import { CAPABILITY_GAPS, TOOL_PARITY } from "../../packages/mobile-host/src/parity.ts";

/** 移动端当前注册的工具名（与 toolPack 的装配顺序无关，只关心集合）。 */
const MOBILE_TOOLS = new Set([
  "ops_bash", "ops_run_code",
  "terminal_background", "terminal_output", "terminal_kill", "terminal_tasks",
  "file_read", "file_write", "file_list", "grep",
  "web_search", "web_fetch",
  "pdf_read", "docx_read", "xlsx_read", "office_read",
  "browser_navigate", "browser_click", "browser_snapshot", "browser_back", "browser_read",
  "memory_search", "memory_add", "memory_update", "memory_delete",
  "skill_list", "skill_read",
  "todo_write", "ask_user", "delegate_child",
  "checkpoint_save", "checkpoint_list", "checkpoint_restore",
  "mcp_resources", "mcp_read_resource", "mcp_prompts", "mcp_get_prompt",
]);

/** 手机端用 ops_* 命名替身的桌面工具。 */
const ALIASES: Record<string, string> = { terminal_run: "ops_bash" };

describe("两端能力对照", () => {
  it("每一行都写清了状态，刻意不做的必须给理由", () => {
    for (const row of TOOL_PARITY) {
      if (row.status === "intentionally-absent") {
        expect(row.reason, row.tool + " 缺少理由").toBeTruthy();
      }
    }
  });

  it("标 shipped 的工具确实在移动端注册了", () => {
    const missing: string[] = [];
    for (const row of TOOL_PARITY) {
      if (row.status !== "shipped") continue;
      const name = ALIASES[row.tool] ?? row.tool;
      if (!MOBILE_TOOLS.has(name)) missing.push(row.tool + " → " + name);
    }
    expect(missing, "这些工具标了已对齐但移动端没有：" + missing.join(", ")).toEqual([]);
  });

  it("标 intentionally-absent 的工具确实不在移动端（否则表已过期）", () => {
    const stale = TOOL_PARITY.filter((row) => row.status === "intentionally-absent" && MOBILE_TOOLS.has(row.tool));
    expect(stale.map((row) => row.tool), "这些工具已经实现了，请把状态改成 shipped").toEqual([]);
  });

  it("能力级缺口也逐条写清原因", () => {
    expect(CAPABILITY_GAPS.length).toBeGreaterThan(0);
    for (const gap of CAPABILITY_GAPS) expect(gap.reason.length).toBeGreaterThan(5);
  });
});
