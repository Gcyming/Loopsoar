/**
 * 真模型评测的公共件：配置解析（未配置要能被判出来）+ 日志完整性（断号必须可见）。
 *
 * 为什么这些要单测：如果"没配端点"被当成"通过"，CI 就会长期绿灯而内核从没在真模型下跑过。
 */
import { describe, expect, it } from "vitest";
import { analyzeLiveLog, formatLiveEvalPlan, resolveLiveEvalConfig } from "../../packages/core/src/engine/liveEval.ts";
import type { KernelEvent } from "../../packages/core/src/engine/events.ts";

describe("resolveLiveEvalConfig", () => {
  it("空环境 → 未配置，并说清缺哪个变量", () => {
    const config = resolveLiveEvalConfig({});
    expect(config.configured).toBe(false);
    expect(config.reason).toContain("LOOPSOAR_LIVE_BASE_URL");
  });

  it("只有端点没有模型 → 未配置（不能让脚本拿空模型去打上游）", () => {
    const config = resolveLiveEvalConfig({ LOOPSOAR_LIVE_BASE_URL: "https://api.example.com/v1" });
    expect(config.configured).toBe(false);
    expect(config.reason).toContain("LOOPSOAR_LIVE_MODEL");
  });

  it("远端端点缺密钥 → 未配置（不等 401，直接说缺什么）", () => {
    const config = resolveLiveEvalConfig({
      LOOPSOAR_LIVE_BASE_URL: "https://api.example.com/v1",
      LOOPSOAR_LIVE_MODEL: "m",
    });
    expect(config.configured).toBe(false);
    expect(config.reason).toContain("LOOPSOAR_LIVE_API_KEY");
  });

  it("本机端点可省略密钥（自建/假上游）", () => {
    const config = resolveLiveEvalConfig({
      LOOPSOAR_LIVE_BASE_URL: "http://127.0.0.1:4319",
      LOOPSOAR_LIVE_MODEL: "fake",
    });
    expect(config).toMatchObject({ configured: true, local: true, format: "openai" });
  });

  it("完整远端配置 → 可用；anthropic 端点自动切协议", () => {
    const config = resolveLiveEvalConfig({
      LOOPSOAR_LIVE_BASE_URL: "https://api.anthropic.com/v1/",
      LOOPSOAR_LIVE_MODEL: "claude-x",
      LOOPSOAR_LIVE_API_KEY: "k",
    });
    expect(config).toMatchObject({ configured: true, format: "anthropic", baseUrl: "https://api.anthropic.com/v1" });
  });

  it("非 http(s) 端点 → 未配置（早失败，别在 fetch 里炸）", () => {
    const config = resolveLiveEvalConfig({ LOOPSOAR_LIVE_BASE_URL: "ws://x", LOOPSOAR_LIVE_MODEL: "m", LOOPSOAR_LIVE_API_KEY: "k" });
    expect(config.configured).toBe(false);
    expect(config.reason).toContain("http(s)");
  });

  it("命令行覆盖优先于环境变量，并支持显式协议", () => {
    const config = resolveLiveEvalConfig(
      { LOOPSOAR_LIVE_BASE_URL: "https://env/v1", LOOPSOAR_LIVE_MODEL: "env-model", LOOPSOAR_LIVE_API_KEY: "k" },
      { baseUrl: "https://cli/v1", model: "cli-model", format: "openai", timeoutMs: 1000 },
    );
    expect(config).toMatchObject({ baseUrl: "https://cli/v1", model: "cli-model", format: "openai", timeoutMs: 1000 });
  });
});

describe("formatLiveEvalPlan", () => {
  it("未配置说明里带可复制的启用命令（含本机假上游）", () => {
    const plan = formatLiveEvalPlan(resolveLiveEvalConfig({}));
    expect(plan).toContain("LOOPSOAR_LIVE_MODEL");
    expect(plan).toContain("scripts/fake-openai.ts");
    expect(plan).toContain("--require");
  });
});

describe("analyzeLiveLog", () => {
  const events: KernelEvent[] = [
    { seq: 4, type: "turn/start", sessionId: "s1", ts: 1, data: { userText: "hi" } },
    { seq: 5, type: "tool/call", sessionId: "s1", ts: 2, data: { toolCallId: "c1", toolName: "file_read", args: {} } },
    { seq: 7, type: "turn/end", sessionId: "s1", ts: 3, data: { status: "done", finalText: "答案" } },
  ];

  it("断号被记录（seq 6 缺失）", () => {
    const log = analyzeLiveLog(events, "s1");
    expect(log.gaps).toEqual([[6, 6]]);
    expect(log.turns).toBe(1);
    expect(log.status).toBe("done");
    expect(log.finalTextChars).toBe(2);
  });

  it("有调用没结果 → danglingToolCalls 暴露（崩溃/中止的痕迹）", () => {
    const log = analyzeLiveLog(events, "s1");
    expect(log.danglingToolCalls).toEqual(["c1"]);
  });

  it("按会话过滤：别的会话的事件不参与完整性判断", () => {
    const mixed: KernelEvent[] = [
      ...events,
      { seq: 6, type: "turn/start", sessionId: "s2", ts: 4, data: { userText: "other" } },
    ];
    expect(analyzeLiveLog(mixed, "s1").gaps).toEqual([[6, 6]]);
  });

  it("全部成对 → 无悬空调用，无缺口", () => {
    const ok: KernelEvent[] = [
      { seq: 1, type: "tool/call", sessionId: "s1", ts: 1, data: { toolCallId: "c1", toolName: "x", args: {} } },
      { seq: 2, type: "tool/result", sessionId: "s1", ts: 2, data: { toolCallId: "c1", toolName: "x", result: { ok: true, content: "y" } } },
    ];
    const log = analyzeLiveLog(ok, "s1");
    expect(log).toMatchObject({ gaps: [], danglingToolCalls: [], toolCalls: 1, toolResults: 1 });
  });
});
