/**
 * 思考内容必须进内核事件日志。
 *
 * 真实故障：createStreamFilter 按**整行**输出，末尾没有换行的内容一直留在缓冲里；
 * 思考几乎从不带换行（"先看看问题。"），于是一整轮下来日志里一条
 * assistant/reasoning 都没有——桌面端与移动端都看不到思考过程，只剩正文在动。
 *
 * 这条用例守两件事：
 *   1. 没有换行的思考也会落成 assistant/reasoning；
 *   2. 顺序正确：思考在正文之前（思考不该混进正文，也不该排在正文后面）。
 */
import { describe, expect, it } from "vitest";
import { MockLlmClient } from "../../packages/core/src/llm/index.ts";
import { ChatService } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";
import { EngineKernel } from "../../packages/core/src/engine/index.ts";

function makeService(script: Parameters<MockLlmClient["addScript"]>[0], kernel: EngineKernel): ChatService {
  const mock = new MockLlmClient();
  mock.addScript(script);
  const registry = new ToolRegistry();
  const sandbox = new SandboxManager();
  sandbox.syncKnownTools([]);
  return new ChatService({
    llm: mock,
    platform: createNodePlatform(),
    registry,
    sandbox,
    kernel,
    agent: { name: "T", role: "测试" },
    permTimeoutMs: 50,
  } as never);
}

describe("思考内容进内核日志", () => {
  it("没有换行的思考也会落成 assistant/reasoning", async () => {
    const kernel = new EngineKernel();
    // 只发思考（都不带换行）+ 一句正文
    const service = makeService(
      [
        { kind: "reasoning", text: "先看看问题。" },
        { kind: "reasoning", text: "然后组织答案。" },
        { kind: "text", text: "正文。" },
        { kind: "done" },
      ],
      kernel,
    );
    await service.stream({ message: "你好", sessionId: "r1" });
    const events = kernel.log.since(0, "r1");
    const types = events.map((event) => event.type);

    expect(types).toContain("assistant/reasoning");
    const reasoning = events
      .filter((event) => event.type === "assistant/reasoning")
      .map((event) => String((event.data as { text?: unknown }).text ?? ""))
      .join("");
    expect(reasoning).toContain("先看看问题。");
    expect(reasoning).toContain("然后组织答案。");
  });

  it("思考排在正文之前", async () => {
    const kernel = new EngineKernel();
    const service = makeService(
      [
        { kind: "reasoning", text: "想一下" },
        { kind: "text", text: "答案。" },
        { kind: "done" },
      ],
      kernel,
    );
    await service.stream({ message: "你好", sessionId: "r2" });
    const types = kernel.log.since(0, "r2").map((event) => event.type);
    const firstDelta = types.indexOf("assistant/delta");
    const lastReasoning = types.lastIndexOf("assistant/reasoning");
    expect(lastReasoning).toBeGreaterThan(-1);
    expect(firstDelta).toBeGreaterThan(-1);
    expect(lastReasoning).toBeLessThan(firstDelta);
  });

  it("正文尾巴也不会丢（同一条 flush 路径）", async () => {
    const kernel = new EngineKernel();
    const service = makeService([{ kind: "text", text: "没有换行的正文" }, { kind: "done" }], kernel);
    await service.stream({ message: "你好", sessionId: "r3" });
    const deltas = kernel.log
      .since(0, "r3")
      .filter((event) => event.type === "assistant/delta")
      .map((event) => String((event.data as { text?: unknown }).text ?? ""))
      .join("");
    expect(deltas).toContain("没有换行的正文");
  });
});
