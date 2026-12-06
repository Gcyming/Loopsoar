/**
 * 真模型装配 fail-fast：缺 LOOPSOAR_LIVE_* 三件套必须拒绝启动，绝不静默降级到 mock。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildLlmFromEnv } from "../../packages/mobile-host/src/llmEnv.ts";
import { describeMobileLlm } from "../../packages/mobile-host/src/llm.ts";
import { createMobileHost } from "../../packages/mobile-host/src/server.ts";
import { MockLlmClient } from "loopsoar-core/llm";

describe("mobile-host 真模型环境装配", () => {
  it("缺配置：返回可执行 error，包含三件套与启用方式", () => {
    const result = buildLlmFromEnv({});
    expect("error" in result).toBe(true);
    const message = (result as { error: string }).error;
    expect(message).toContain("拒绝启动");
    expect(message).toContain("LOOPSOAR_LIVE_BASE_URL");
    expect(message).toContain("LOOPSOAR_LIVE_MODEL");
  });

  it("本机端点免密钥：baseUrl+model 即可装配 OpenAI 兼容客户端", () => {
    const env = {
      LOOPSOAR_LIVE_BASE_URL: "http://127.0.0.1:4319/v1",
      LOOPSOAR_LIVE_MODEL: "fake-model",
    };
    const result = buildLlmFromEnv(env);
    expect("llm" in result).toBe(true);

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-llmenv-"));
    try {
      const host = createMobileHost({ dataDir, env });
      expect(host.llmInfo).toMatchObject({ mode: "openai", configured: true, model: "fake-model" });
      expect(host.llmInfo.baseUrl).toContain("127.0.0.1:4319");
      // 日志不含密钥（这里本来无密钥，但仍断言格式稳定）
      expect(describeMobileLlm(host.llmInfo)).toContain("mode=openai");
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  // 0.3.0 语义变更：缺配置不再拒绝启动。
  // 手机上「进程起不来 = 白屏 + 无从下手」，而「起得来但设置页显示未配置、聊天返回可读错误」可解释：
  // 用户可以就地填 Key 而不必重装 APK。fail-closed 仍在——没有模型就发不出请求。
  it("createMobileHost 缺配置时照常启动，health 标注未配置", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-llmenv-"));
    const host = createMobileHost({ dataDir, env: {} });
    try {
      expect(host.llmInfo.configured).toBe(false);
      expect(host.settings.isConfigured()).toBe(false);
    } finally {
      await host.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("显式注入 llm 时不受环境变量影响（测试/嵌入场景）", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-llmenv-"));
    try {
      const host = createMobileHost({ dataDir, llm: new MockLlmClient(), env: {} });
      expect(host.llmInfo).toEqual({ mode: "mock", configured: true });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
