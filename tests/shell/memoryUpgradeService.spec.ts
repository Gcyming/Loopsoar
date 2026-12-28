/**
 * 记忆服务升级（t3kxxy）：自动召回预算/按需提示、查询扩展/token 缓存观测、
 * 失败证据与技能目录、并发保存一致性。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryService } from "../../packages/shell/src/main/memoryService.ts";
import type { LoopsoarPlatform } from "../../packages/core/src/platform/types.ts";
import type { MemorySkillRef } from "../../packages/core/src/memory/index.ts";
import type { LlmClient } from "../../packages/core/src/llm/index.ts";
import { createMemoryReranker } from "../../packages/shell/src/main/memoryRerank.ts";

const dirs: string[] = [];
function tempFilePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-memup-"));
  dirs.push(dir);
  return path.join(dir, "memory.json");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function fakePlatform(): LoopsoarPlatform {
  return {
    fs: {
      readFileUtf8: async (p: string): Promise<string> => fs.promises.readFile(p, "utf8"),
      writeFileUtf8: async (p: string, data: string): Promise<void> => {
        await fs.promises.mkdir(path.dirname(p), { recursive: true });
        await fs.promises.writeFile(p, data, "utf8");
      },
      readDir: async (): Promise<string[]> => [],
      stat: async (p: string): Promise<{ size: number; mtimeMs: number }> => {
        const stat = await fs.promises.stat(p);
        return { size: stat.size, mtimeMs: stat.mtimeMs };
      },
      exists: async (p: string): Promise<boolean> => fs.existsSync(p),
      resolve: (p: string): string => path.resolve(p),
      isInside: (root: string, p: string): boolean => path.resolve(p).startsWith(path.resolve(root)),
    },
    process: {},
    sqlite: {},
    net: {},
    embed: {},
  } as unknown as LoopsoarPlatform;
}

const skills: MemorySkillRef[] = [
  {
    id: "build-check",
    name: "构建检查",
    description: "构建失败时检查依赖与 pnpm 构建日志",
    tags: ["build", "pnpm"],
  },
];

async function makeService(opts: Partial<ConstructorParameters<typeof MemoryService>[0]> = {}): Promise<{
  service: MemoryService;
  filePath: string;
}> {
  const filePath = opts.filePath ?? tempFilePath();
  const service = new MemoryService({
    platform: fakePlatform(),
    filePath,
    ...opts,
  });
  await service.load();
  return { service, filePath };
}

describe("MemoryService · 召回预算与查询缓存", () => {
  it("自动召回受 token 预算约束并附按需 memory_search 提示与元数据", async () => {
    const { service } = await makeService({
      recallTokenBudget: 130,
      recallMaxContentChars: 24,
      onDemandRecallHint: true,
    });
    await service.add({ content: "部署流程需要先检查构建产物，再执行冒烟测试与版本归档记录", category: "convention", importance: 9 });
    await service.add({ content: "部署流程必须确认回滚脚本与数据库迁移顺序，避免无法恢复", category: "convention", importance: 8 });
    await service.add({ content: "部署流程需要记录变更单编号并同步给值班同学确认", category: "fact", importance: 7 });
    await service.add({ content: "部署流程发布后还要观察监控指标与错误日志一段时间", category: "fact", importance: 6 });

    const prompt = service.recallPrompt("上次说的部署流程");
    expect(prompt).toContain("长期记忆");
    expect(prompt).toContain("memory_search");
    const meta = service.lastRecallMeta();
    expect(meta).not.toBeNull();
    expect(meta?.budgetTokens).toBe(130);
    expect(meta?.usedTokens).toBeLessThanOrEqual(130);
    expect(meta?.truncated).toBe(true);
    expect(meta?.totalHits).toBe(4);
    expect(meta?.includedHits).toBeLessThan(meta?.totalHits ?? 0);
  });

  it("查询扩展缓存跨查询复用，显式搜索也可通过扩展词命中", async () => {
    const { service } = await makeService();
    await service.add({ content: "用户偏好深色主题界面", category: "preference", importance: 8 });

    const first = service.recallPrompt("上次说的夜间模式");
    expect(first).toContain("深色主题");
    expect(service.recallPrompt("上次说的夜间模式")).toContain("深色主题");
    const stats = service.retrievalCacheStats();
    expect(stats.queryExpansionMisses).toBeGreaterThanOrEqual(1);
    expect(stats.queryExpansionHits).toBeGreaterThanOrEqual(1);
    expect(stats.queryExpansionEntries).toBeGreaterThanOrEqual(1);

    const hits = service.search("夜间模式", 6);
    expect(hits.some((hit) => hit.fact.content.includes("深色主题"))).toBe(true);
    expect(service.retrievalCacheStats().tokenCacheSize).toBeGreaterThan(0);
  });

  it("queryExpansion:false 时不扩展且不写查询扩展缓存", async () => {
    const { service } = await makeService({ queryExpansion: false });
    await service.add({ content: "用户偏好深色主题界面", category: "preference", importance: 1 });
    await service.add({ content: "项目构建使用 pnpm 部署脚本", category: "project", importance: 10 });
    const hits = service.search("夜间模式", 6);
    // 显式搜索允许弱相关兜底，但关闭扩展后不会给深色主题条目额外扩展加权，高价值条目应在前。
    expect(hits[0]?.fact.content).toContain("pnpm");
    expect(service.retrievalCacheStats().queryExpansionEntries).toBe(0);
  });

  it("rankingMode similarity 保持旧门控与旧输出，不套用召回预算/截断/按需提示", async () => {
    const { service } = await makeService({
      rankingMode: () => "similarity",
      recallTokenBudget: 20,
      recallMaxContentChars: 4,
      onDemandRecallHint: true,
    });
    await service.add({
      content: "部署流程需要先检查构建产物再执行冒烟测试与版本归档记录",
      category: "convention",
      importance: 9,
    });
    expect(service.recallPrompt("你好")).toBe("");
    const prompt = service.recallPrompt("上次说的部署流程");
    expect(prompt).toContain("部署流程需要先检查构建产物再执行冒烟测试与版本归档记录");
    expect(prompt).not.toContain("memory_search");
    expect(service.lastRecallMeta()).toBeNull();
  });
});

describe("MemoryService · 失败证据与技能目录", () => {
  it("自动抽取工具失败 lesson 并打 skill 标签；技能名可增强召回 skill 标签记忆", async () => {
    const { service } = await makeService({ skillCatalog: () => skills });
    const captured = await service.captureFromTurn({
      userMessage: "继续排查一下",
      assistantReply: "",
      workspaceId: "ws-a",
      toolEvidence: [{ toolName: "build", count: 2, error: "pnpm 构建失败", workspaceId: "ws-a" }],
    });
    expect(captured.added).toBe(1);
    const facts = service.list({ workspaceId: "ws-a" });
    const lesson = facts.find((fact) => fact.source === "tool-evidence");
    expect(lesson?.category).toBe("lesson");
    expect(lesson?.tags).toContain("skill:build-check");
    expect(service.search("构建失败", 6).some((hit) => hit.fact.id === lesson?.id)).toBe(true);

    await service.add({
      content: "专用发布检查清单只在本工作区使用",
      category: "fact",
      tags: ["skill:build-check"],
      importance: 8,
      workspaceId: "ws-a",
    });
    const prompt = service.recallPrompt("上次说的构建检查", "ws-a");
    expect(prompt).toContain("专用发布检查清单");
  });

  it("工具证据直接 add 进记忆时同样关联技能标签（ToolEvidence 走该路径）", async () => {
    const { service } = await makeService({ skillCatalog: () => skills });
    const lesson = await service.add({
      content: "工具 build 连续失败 2 次：pnpm 构建失败",
      category: "lesson",
      tags: ["tool", "build"],
      importance: 6,
      source: "tool-evidence",
    });
    expect(lesson.tags).toContain("skill:build-check");
  });
});

describe("MemoryService · 持久化一致性", () => {
  it("并发 add 通过串行保存落盘，重启后全部恢复", async () => {
    const first = await makeService();
    const contents = [
      "星号天文观测记录",
      "深色主题界面偏好",
      "SQLite 索引迁移步骤",
      "发布回滚检查清单",
      "咖啡机维护周期",
      "日语问候语笔记",
    ];
    await Promise.all(
      contents.map((content, index) => first.service.add({ content, category: "fact", importance: 5 + index })),
    );
    expect(first.service.list()).toHaveLength(6);

    const second = await makeService({ filePath: first.filePath });
    expect(second.service.list().map((fact) => fact.content).sort()).toEqual([...contents].sort());
  });
});

describe("MemoryService · 预算在线配置与重排回退", () => {
  it("configure 调整合并上限与重排候选预算，relocate 后仍保留", async () => {
    const { service } = await makeService({ mergeMaxChars: 300 });
    service.configure({
      mergeMaxChars: 240,
      rerankMaxCandidates: 10,
      rerankMaxCandidateChars: 120,
    });
    // English word tokens: 25 shared / 35 union → similarity ≈0.714（合并闸内、去重闸外）。
    const shared = [
      "amber", "birch", "cedar", "delta", "ember", "forest", "garnet", "harbor", "indigo", "jasper",
      "kernel", "lagoon", "meadow", "nectar", "orchid", "pebble", "quartz", "ripple", "silver", "timber",
      "valley", "willow", "canyon", "dapple", "fable",
    ].join(" ");
    const firstText = `${shared} glider holly ivory jolly kelp`;
    const secondText = `${shared} moss night olive pine quill`;
    await service.add({ content: firstText, category: "fact" });
    await service.add({ content: secondText, category: "fact" });
    expect(service.list()).toHaveLength(2);
    const destination = tempFilePath();
    await service.relocate(destination);
    await service.add({ content: firstText, category: "fact" });
    await service.add({ content: secondText, category: "fact" });
    expect(service.list()).toHaveLength(2);
  });

  it("重排器超时或报错时显式搜索回退本地排序并记录诊断", async () => {
    const { service } = await makeService();
    const facts = [
      "发布回滚之前先检查数据库迁移",
      "发布回滚需要保留上一版制品",
      "发布后观察错误日志三十分钟",
      "夜间值班需要同步告警记录",
    ];
    for (const [index, content] of facts.entries()) {
      await service.add({ content, category: "fact", importance: 9 - index });
    }
    const hanging = createMemoryReranker(
      () =>
        ({
          async *invoke() {
            await new Promise(() => undefined);
            yield { kind: "text", text: "[]" };
          },
        }) as unknown as LlmClient,
      { timeoutMs: 25, maxCandidates: 4 },
    );
    service.setReranker(hanging);
    const fallback = await service.searchAsync("发布回滚", 2);
    expect(fallback).toHaveLength(2);
    expect(hanging.diagnostics?.().timeouts).toBe(1);
    expect(service.rerankDiagnostics().attempts).toBe(1);
    expect(service.rerankDiagnostics().fallbacks).toBe(1);
    expect(service.rerankDiagnostics().lastOutcome).toBe("timeout");

    const working = createMemoryReranker(
      () =>
        ({
          async *invoke() {
            yield { kind: "text", text: '["missing-id"]' };
          },
        }) as unknown as LlmClient,
      { maxCandidates: 4 },
    );
    service.setReranker(working);
    const invalid = await service.searchAsync("发布回滚", 2);
    expect(invalid).toHaveLength(2);
    expect(working.diagnostics?.().invalidResponses).toBe(1);
    expect(service.rerankDiagnostics().fallbackReasons.invalid).toBe(1);
  });
});
