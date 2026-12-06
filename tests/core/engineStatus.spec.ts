/**
 * 引擎状态聚合：数字来自同一次采样，判据只看「能直接观察到的矛盾」。
 *
 * 每条用例守一个「用户会据此误判」的点：
 *   · 没有 active loop → bad（Agent 跑不起来却显示一切正常）
 *   · 没有模型/模型名 → bad（聊天根本发不出去）
 *   · 缺密钥 → warn（上游必然拒绝）
 *   · 写失败 > 0 → warn（日志是旁路事实，写不进去说明磁盘/权限有问题）
 *   · schema 降级 → warn（模型看到的是降级版本）
 */
import { describe, expect, it } from "vitest";
import {
  buildEngineStatus,
  humanDuration,
  type EngineStatusInput,
} from "../../packages/core/src/engine/status.ts";

function input(over: Partial<EngineStatusInput> = {}): EngineStatusInput {
  return {
    meta: { version: "0.0.2" },
    kernel: { sessions: 2, lastSeq: 120, retainedFrom: 0 },
    loop: { count: 3, activeId: "builtin" },
    tools: { total: 80 },
    sessions: { stored: 9 },
    storage: { runLogWritten: 10, runLogFailed: 0, spills: 2, trees: 9 },
    ...over,
  };
}

const rowOf = (result: ReturnType<typeof buildEngineStatus>, key: string) =>
  result.rows.find((row) => row.key === key);

describe("buildEngineStatus", () => {
  it("一切正常时 bad=0（不无病呻吟）", () => {
    const result = buildEngineStatus(input());
    expect(result.bad).toBe(0);
    expect(result.warn).toBe(0);
  });

  it("分组按首次出现顺序聚拢（UI 不用自己排）", () => {
    const result = buildEngineStatus(input());
    expect(result.groups.map((group) => group.group)).toEqual(["运行", "工具", "数据"]);
    // 每组里的行必须真的是那一组（聚拢不能串组）。
    for (const group of result.groups) {
      expect(group.rows.every((row) => row.group === group.group)).toBe(true);
    }
  });

  it("没有 active loop → bad（Agent 根本跑不起来）", () => {
    const result = buildEngineStatus(input({ loop: { count: 3, activeId: null } }));
    expect(rowOf(result, "loop.active")?.level).toBe("bad");
    expect(result.bad).toBeGreaterThan(0);
  });

  it("没有模型 → bad；缺密钥 → warn", () => {
    const noModel = buildEngineStatus(input({ model: {} }));
    expect(rowOf(noModel, "model.provider")?.level).toBe("bad");
    expect(rowOf(noModel, "model.name")?.level).toBe("bad");

    const noKey = buildEngineStatus(input({ model: { provider: "openai", model: "gpt-5", hasKey: false } }));
    expect(rowOf(noKey, "model.key")?.level).toBe("warn");
    expect(rowOf(noKey, "model.key")?.hint).toContain("供应商");
  });

  it("工具面为 0 → bad；工具分类按数量降序拼接", () => {
    const empty = buildEngineStatus(input({ tools: { total: 0 } }));
    expect(rowOf(empty, "tools.total")?.level).toBe("bad");
    const caps = buildEngineStatus(
      input({ tools: { total: 10, byCapability: { read: 8, write: 2, terminal: 0 } } }),
    );
    // terminal 为 0 不出现（列一堆 0 只是噪音）。
    expect(rowOf(caps, "tools.caps")?.value).toBe("read 8 / write 2");
  });

  it("日志写失败 → warn（不打断对话，但诊断会缺证据）", () => {
    const result = buildEngineStatus(input({ storage: { runLogWritten: 1, runLogFailed: 2, spills: 0, trees: 0 } }));
    expect(rowOf(result, "storage.runLog")?.level).toBe("warn");
    expect(rowOf(result, "storage.runLog")?.hint).toContain("旁路事实");
  });

  it("schema 降级 → warn（模型看到的是降级后 schema）", () => {
    const result = buildEngineStatus(input({ tools: { total: 5, degradedSchemas: 1 } }));
    expect(rowOf(result, "tools.degraded")?.level).toBe("warn");
  });

  it("记忆 / 技能 / 规则只在给了的时候出现（不编造）", () => {
    expect(rowOf(buildEngineStatus(input()), "memory.total")).toBeUndefined();
    const full = buildEngineStatus(
      input({ memory: { total: 12, active: 9 }, skills: { total: 5, enabled: 3 }, rules: { candidates: 1 } }),
    );
    expect(rowOf(full, "memory.total")?.value).toBe("9 条活跃 / 共 12");
    expect(rowOf(full, "skills.total")?.value).toBe("3 启用 / 共 5");
    expect(rowOf(full, "rules.candidates")?.value).toBe("1");
  });

  it("版本与运行时长只在给了的时候出现（不编造）", () => {
    expect(rowOf(buildEngineStatus(input({ meta: {} })), "version")).toBeUndefined();
    const withMeta = buildEngineStatus(input({ meta: { version: "0.0.2", uptimeMs: 90_000 } }));
    expect(rowOf(withMeta, "version")?.value).toBe("0.0.2");
    expect(rowOf(withMeta, "uptime")?.value).toBe("1 分钟");
  });

  it("标签里不带问号（一行一个问号会变成噪音，用户以为这页坏了）", () => {
    const result = buildEngineStatus(input({ memory: { total: 1, active: 1 } }));
    for (const row of result.rows) {
      expect(row.label).not.toContain("?");
      expect(row.label).not.toContain("？");
    }
  });

  it("「本次启动」的计数要说清楚口径（0 条是正常，不是坏了）", () => {
    const result = buildEngineStatus(input());
    expect(rowOf(result, "storage.runLog")?.label).toContain("本次启动");
    expect(rowOf(result, "storage.runLog")?.hint).toContain("刚启动时是 0");
    expect(rowOf(result, "kernel.events")?.hint).toContain("这次启动之后");
  });

  it("内核事件带保留条数与会话数（旧客户端据此决定要不要重拉）", () => {
    const result = buildEngineStatus(input({ kernel: { sessions: 3, lastSeq: 200, retainedFrom: 40 } }));
    expect(rowOf(result, "kernel.events")?.value).toContain("200");
    expect(rowOf(result, "kernel.events")?.value).toContain("3");
  });
});

describe("humanDuration", () => {
  it("不写「3600000ms」这种没人读得懂的东西", () => {
    expect(humanDuration(5_000)).toBe("5 秒");
    expect(humanDuration(120_000)).toBe("2 分钟");
    expect(humanDuration(3_600_000)).toBe("1 小时 0 分");
    expect(humanDuration(90_000_000)).toBe("1 天 1 小时");
  });

  it("坏输入说明未知（不显示负数时长）", () => {
    expect(humanDuration(Number.NaN)).toBe("未知");
    expect(humanDuration(-1)).toBe("未知");
  });
});
