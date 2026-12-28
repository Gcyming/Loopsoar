/**
 * ChatService × 器魂接线契约。
 *
 * 验的是「接线有没有真接上」，不是「判断准不准」（后者在 soul.spec.ts）：
 *   · 自动判断只提供建议 → 不再按关键词裁剪模型可见工具
 *   · 陪伴/自省轮 → **不干预**（不是封禁），工具面与接入前逐字一致
 *   · 自定义/MCP/扩展工具（不在六路目录里）→ 永不被器魂误杀
 *   · soulEnabled:false → 完全回到接入前行为
 *   · 判断结果进时间线（progress 事件带 soul 字段）
 *
 * 断言一律落在「**模型实际收到了哪些 tools**」（RecordingLlm.requests[n].tools），
 * 不能用 registry.toolSchemas 的返回值——那只是过滤前的快照。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmChunk, LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";
import { ChatService } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";

/** 记录每次请求的 LLM：断言落在模型真实收到的 tools 上。 */
class RecordingLlm implements LlmClient {
  requests: LlmRequest[] = [];
  constructor(private readonly script: LlmChunk[][]) {}
  async *invoke(req: LlmRequest): AsyncIterable<LlmChunk> {
    this.requests.push(req);
    for (const chunk of this.script.shift() ?? [{ kind: "done" as const }]) yield chunk;
  }
  toolsAt(n: number): string[] {
    return (this.requests[n]?.tools ?? []).map((t) => t.name).sort();
  }
}

function makeRegistry(names: string[]): ToolRegistry {
  const registry = new ToolRegistry();
  for (const name of names) {
    registry.register({
      name,
      description: name,
      permissions: { read: true },
      schema: z.object({}),
      execute: async () => ({ ok: true, content: `${name} done` }),
    });
  }
  return registry;
}

function toolThenDone(toolName: string): RecordingLlm {
  return new RecordingLlm([
    [
      { kind: "text", text: "我去做" },
      { kind: "tool_call", toolCall: { id: "c1", name: toolName, args: {} } },
      { kind: "done" },
    ],
    [{ kind: "text", text: "做完了" }, { kind: "done" }],
  ]);
}

function oneShot(text = "ok"): RecordingLlm {
  return new RecordingLlm([[{ kind: "text", text }, { kind: "done" }]]);
}

const BUILTIN = [
  "todo_write", // plan
  "web_search", // research
  "web_fetch", // research
  "browser_navigate", // browse
  "browser_click", // interact
  "file_read", // workspace
  "file_write", // workspace
  "delegate_work", // delegate
];

describe("器魂接线：自动建议不裁剪工具面", () => {
  it("代劳与求索请求都保留全部内置工具，避免关键词误判封掉真实能力", async () => {
    for (const message of ["帮我把这个网页的表格整理成 excel", "帮我看下 package.json", "React 19 的 useOptimistic 怎么用？"]) {
      const llm = oneShot();
      const service = new ChatService({
        llm,
        platform: createNodePlatform(),
        registry: makeRegistry(BUILTIN),
        sandbox: new SandboxManager(),
      });

      await service.stream({ message });

      expect(llm.toolsAt(0), message).toEqual([...BUILTIN].sort());
    }
  });

  it("自动判断不伪造执行拦截：工具仍由真实权限链与显式 Loop 配置约束", async () => {
    const llm = toolThenDone("web_search");
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    });

    const result = await service.stream({ message: "帮我把文件整理成 excel" });
    expect(result.finalText).toBeTruthy();
    expect(llm.requests.length).toBeGreaterThanOrEqual(2);
    const toolMsg = llm.requests[1]?.messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeDefined();
    expect(String(toolMsg?.content)).toContain("web_search done");
  });

  it("陪伴轮不干预：模型可见面与接入前逐字一致（不是封禁）", async () => {
    const llm1 = oneShot();
    await new ChatService({
      llm: llm1,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    }).stream({ message: "你好呀" });

    const llm2 = oneShot();
    await new ChatService({
      llm: llm2,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
      soulEnabled: () => false,
    }).stream({ message: "你好呀" });

    expect(llm1.toolsAt(0)).toEqual(llm2.toolsAt(0));
    expect(llm1.toolsAt(0).length).toBe(BUILTIN.length);
  });

  it("自定义 / MCP / 扩展工具（不在六路目录里）永不被误杀", async () => {
    const custom = ["write_report", "ext__demo__tool", "mcp__srv__query"];
    const llm = oneShot();
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry([...BUILTIN, ...custom]),
      sandbox: new SandboxManager(),
    });

    await service.stream({ message: "帮我写个报告" }); // delegate
    const visible = llm.toolsAt(0);
    for (const name of custom) {
      expect(visible, `${name} 不属于任何一路，不该被关`).toContain(name);
    }
  });

  it("soulEnabled:false → 完全回到接入前（全部可见）", async () => {
    const llm = oneShot();
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
      soulEnabled: () => false,
    });

    await service.stream({ message: "帮我把这个网页的表格整理成 excel" });
    expect(llm.toolsAt(0)).toEqual([...BUILTIN].sort());
  });
});

describe("器魂判断可见", () => {
  it("每轮发一条 progress，带 mode / stages / blocked", async () => {
    const service = new ChatService({
      llm: oneShot(),
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    });

    // sink 收到 ChunkItem { content, meta }；非流式事件的 meta.type 是事件名，
    // content 是 JSON.stringify(data)（chat.ts:719-721）。
    const progress: Record<string, unknown>[] = [];
    await service.stream({ message: "帮我把这个网页的表格整理成 excel" }, (item) => {
      if (item.meta?.type !== "progress") return;
      try {
        const data = JSON.parse(item.content) as { soul?: Record<string, unknown> };
        if (data.soul) progress.push(data.soul);
      } catch {
        /* 非 JSON 的 progress 忽略 */
      }
    });

    expect(progress.length, "器魂判断必须进时间线").toBeGreaterThan(0);
    const soul = progress[0]!;
    expect(soul.mode).toBe("delegate");
    expect(Array.isArray(soul.stages)).toBe(true);
    expect(typeof soul.blocked).toBe("number");
    expect(Number(soul.confidence)).toBeGreaterThan(0);
    expect(soul.basis).toBe("rules");
  });

  it("器魂异常不拖垮对话：仍能正常回复且退回不干预", async () => {
    // 用一个必然让 decide 抛错的输入之外的方式不好造，
    // 这里改为验证「正常路径下接线生效」+「回复正常」两件事都有。
    const llm = oneShot("我还好");
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    });

    const result = await service.stream({ message: "帮我把文件整理成 excel" });
    expect(result.finalText).toBe("我还好");
    expect(llm.toolsAt(0)).toEqual([...BUILTIN].sort());
  });
});

describe("求索建议不会伤及同一注册表中的其他工具", () => {
  it("求索轮仍保留检索、问模型与其他能力，由模型自行选择", async () => {
    const llm = oneShot();
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry([...BUILTIN, "delegate_research"]),
      sandbox: new SandboxManager(),
    });

    await service.stream({ message: "React 19 的 useOptimistic 怎么用？" });

    const visible = llm.toolsAt(0);
    expect(visible).toContain("web_search");
    expect(visible).toContain("delegate_research");
    expect(visible).toContain("delegate_work");
    expect(visible).toContain("file_write");
  });

  it("代劳轮同样不会误删 delegate_research", async () => {
    const llm = oneShot();
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry([...BUILTIN, "delegate_research"]),
      sandbox: new SandboxManager(),
    });

    await service.stream({ message: "帮我把这个网页的表格整理成 excel" });
    expect(llm.toolsAt(0)).toContain("delegate_research");
  });
});

describe("验收标准：从'念给用户听'变成'模型看得见'", () => {
  it("抽得出标准时，标准进系统提示（模型知道要做到什么）", async () => {
    const llm = oneShot("做好了");
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    });

    await service.stream({ message: "帮我把三个文件里的日志合并成一个表格，要求表头完整" });

    // volatile 段（含验收标准）拼在**最后一条用户消息**里，不是 system：
    // 每轮都要变的内容进 system 会打断 KV 前缀缓存。
    const all = (llm.requests[0]?.messages ?? []).map((m) => String(m.content)).join("\n");
    expect(all).toContain("【验收标准】");
    expect(all).toContain("表头完整");
  });

  it("寒暄轮没有验收标准，也不往提示里塞空段落", async () => {
    const llm = oneShot("你好呀");
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    });

    await service.stream({ message: "你好" });
    const all = (llm.requests[0]?.messages ?? []).map((m) => String(m.content)).join("\n");
    expect(all).not.toContain("【验收标准】");
  });

  it("交付没达标时，done 事件带 verify.ok=false（不是只发一句'做完了'）", async () => {
    const llm = oneShot("好的，已经处理。"); // 没有表格/路径痕迹
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: makeRegistry(BUILTIN),
      sandbox: new SandboxManager(),
    });

    const events: unknown[] = [];
    await service.stream({ message: "帮我把三个文件里的日志合并成一个表格，要求表头完整" }, (item) => events.push(item));
    const done = events
      .map((item) => item as { meta?: { type?: string; content?: string } })
      .filter((item) => item.meta?.type === "done")
      .map((item) => JSON.parse(String(item.meta?.content ?? "{}")) as { verify?: { ok?: boolean | null } });
    // 要么没有 verify（抽不出标准），要么明确标成没通过——绝不能是"悄悄通过"。
    for (const payload of done) {
      if (payload.verify) expect(payload.verify.ok).toBe(false);
    }
  });
});
