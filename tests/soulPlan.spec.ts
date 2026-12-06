/**
 * 器魂决策 → 器可执行阶段的转换契约。
 *
 * 这一组测试的意义：`applyDeclarativeLoop` 只在阶段**显式写了 tools** 时才收窄工具面
 * （shell/main/loopRuntime.ts:172-175, 226-232）。如果器魂只说「开 browse+workspace」
 * 却给出不带 tools 的 stages，循环会照样保留全部 50 把锋刃 —— 决策等于没生效。
 * 所以这里锁死「每路都带 tools」这一点。
 */
import { describe, expect, it } from "vitest";
import { stageViews } from "../packages/core/src/soul/stages.ts";
import {
  allowedToolNames,
  blockedBySoul,
  blockedToolNames,
  decide,
  shouldNarrow,
  toLoopStages,
} from "loopsoar-core/soul";
import { LOOP_STAGE_CATALOG, LOOP_STAGE_IDS, LoopStagesSchema } from "loopsoar-contracts/schemas";

describe("决策 → 阶段配置", () => {
  it("开启的每一路都显式带 tools（否则循环不会收窄）", () => {
    const stages = toLoopStages(decide("帮我把这个网页的表格整理成 excel"));
    const open = stages.filter((s) => s.enabled);
    expect(open.length).toBeGreaterThan(0);
    for (const stage of open) {
      expect(Array.isArray(stage.tools), `${stage.id} 必须带 tools`).toBe(true);
      expect((stage.tools ?? []).length).toBeGreaterThan(0);
    }
  });

  it("关闭的路 enabled=false 且不带 tools（避免参与并集）", () => {
    const stages = toLoopStages(decide("你好呀"));
    for (const stage of stages) {
      expect(stage.enabled).toBe(false);
      expect(stage.tools).toBeUndefined();
    }
  });

  it("默认返回全部六路（用户能看到『为什么这一路没开』）", () => {
    const stages = toLoopStages(decide("搜一下 AI 新闻"));
    expect(stages.map((s) => s.id)).toEqual([...LOOP_STAGE_IDS]);
  });

  it("onlyEnabled 时只返回开启的路", () => {
    const decision = decide("帮我把这个网页的表格整理成 excel");
    const stages = toLoopStages(decision, { onlyEnabled: true });
    expect(stages.map((s) => s.id).sort()).toEqual([...decision.stages].sort());
  });

  it("生成的 stages 能过契约 schema（不会被 applyDeclarativeLoop 拒绝）", () => {
    for (const text of [
      "帮我把这个网页的表格整理成 excel",
      "搜一下最近的 AI 新闻",
      "你好呀",
      "帮我打开网站点登录填表导出",
    ]) {
      const stages = toLoopStages(decide(text));
      const parsed = LoopStagesSchema.safeParse(stages);
      expect(parsed.success, `${text} → ${JSON.stringify(parsed)}`).toBe(true);
    }
  });

  it("tools 与契约层的目录逐字一致（不手抄）", () => {
    const decision = decide("帮我打开网站点登录，然后导出表格");
    const stages = toLoopStages(decision);
    for (const stage of stages) {
      if (!stage.enabled) continue;
      const def = LOOP_STAGE_CATALOG.find((s) => s.id === stage.id);
      expect(stage.tools).toEqual([...(def?.tools ?? [])]);
    }
  });
});

describe("工具面自检（不是授权）", () => {
  it("开启的路的工具都在 allowed 里，关闭的都不在", () => {
    const decision = decide("帮我把这个网页的表格整理成 excel");
    const allowed = new Set(allowedToolNames(decision));
    const blocked = new Set(blockedToolNames(decision));
    for (const stage of LOOP_STAGE_CATALOG) {
      const isOpen = decision.stages.includes(stage.id);
      for (const tool of stage.tools) {
        if (isOpen) {
          expect(allowed.has(tool), `${tool} 应可用`).toBe(true);
          expect(blocked.has(tool), `${tool} 不该被禁`).toBe(false);
        } else {
          expect(blocked.has(tool), `${tool} 应被禁`).toBe(true);
          expect(allowed.has(tool), `${tool} 不该可用`).toBe(false);
        }
      }
    }
  });

  it("生效集合：allowed 与 blocked 无交集，且覆盖六路全部工具", () => {
    const decision = decide("搜一下 AI 新闻");
    // 求索会额外放行「问模型」几个工具（extraTools）：它们不在任何一路里，
    // 但会被从黑名单里摘掉——所以这里核的是**生效**集合，不是纯阶段划分。
    const blocked = blockedBySoul(decision)!;
    const allowed = new Set(allowedToolNames(decision));
    for (const name of allowed) expect(blocked.has(name)).toBe(false);
    const covered = new Set([...allowed, ...blocked]);
    for (const stage of stageViews()) for (const tool of stage.tools) expect(covered.has(tool), tool).toBe(true);
  });

  it("陪伴/自省不动器 → allowed 为空", () => {
    for (const text of ["你好", "你了解你自己吗"]) {
      const decision = decide(text);
      expect(decision.stages).toEqual([]);
      expect(allowedToolNames(decision)).toEqual([]);
      expect(blockedToolNames(decision).length).toBe(50);
    }
  });
});

describe("收窄的边界：不需要动器 ≠ 禁止动器", () => {
  it("明确要动器才收窄（delegate / quest）", () => {
    for (const text of ["帮我把这个网页整理成 excel", "搜一下 AI 新闻", "恐龙为什么会灭绝"]) {
      const decision = decide(text);
      expect(shouldNarrow(decision), text).toBe(true);
      expect(blockedBySoul(decision), text).not.toBeNull();
    }
  });

  it("陪伴/自省轮不干预（null = 全部可见）", () => {
    // 为什么：用户常先寒暄一句再提任务。若在「你好」这轮就锁死工具面，
    // 下一轮「帮我改个文件」会先撞墙。「禁止」是 permissions/sandbox 的职责。
    for (const text of ["你好呀", "谢谢你", "你了解你自己吗", "你现在心情怎么样"]) {
      const decision = decide(text);
      expect(shouldNarrow(decision), text).toBe(false);
      expect(blockedBySoul(decision), text).toBeNull();
    }
  });

  it("内置工具归属不变：收窄时等于 blockedToolNames", () => {
    const narrow = decide("帮我把这个网页整理成 excel");
    expect(blockedBySoul(narrow)).toEqual(new Set(blockedToolNames(narrow)));
  });
});

describe("黑名单语义：不误伤自定义/MCP/扩展工具", () => {
  it("不在任何阶段里的工具永远不会被器魂关掉", () => {
    // 这是最关键的一条：LOOP_STAGE_CATALOG 只覆盖内置 50 把。
    // 用户自定义工具（如 write_report）、MCP 工具、扩展工具都不在目录里，
    // 按白名单收窄会把它们全误杀 —— 那是把「聚焦」做成「封禁」。
    const custom = ["write_report", "ext__demo__tool", "mcp__server__query", "subagent_fork"];
    for (const text of ["帮我写个报告", "搜一下 AI 新闻", "你好"]) {
      const blocked = blockedBySoul(decide(text));
      if (blocked === null) continue;
      for (const name of custom) {
        expect(blocked.has(name), `${text} 不该关掉 ${name}`).toBe(false);
      }
    }
  });

  it("黑名单只包含「属于未开启阶段」的工具", () => {
    const decision = decide("搜一下最近的 AI 新闻"); // 只开 research
    const blocked = blockedBySoul(decision)!;
    const openTools = new Set(
      LOOP_STAGE_CATALOG.filter((s) => decision.stages.includes(s.id)).flatMap((s) => s.tools),
    );
    for (const name of blocked) {
      expect(openTools.has(name), `${name} 属于已开启的路，不该被关`).toBe(false);
    }
    // 求索额外放行的工具被摘掉了，所以上界是「未开启路的工具数」，实际只会更少。
    const extra = new Set(decision.extraTools ?? []);
    const expectedSize = LOOP_STAGE_CATALOG.filter((s) => !decision.stages.includes(s.id))
      .flatMap((s) => s.tools)
      .filter((name) => !extra.has(name)).length;
    expect(blocked.size).toBe(expectedSize);
  });
});
