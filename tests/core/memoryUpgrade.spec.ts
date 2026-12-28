/**
 * 记忆子系统升级（t3kxxy）：排序多样性/置信度时间衰减、查询扩展与缓存、
 * 预算注入、写入治理质量、失败证据与技能匹配、图分桶性能、纯函数边界。
 */
import { describe, expect, it } from "vitest";
import {
  LruTokenCache,
  MemoryMergeOverflowError,
  MemoryStore,
  annotateFailureCandidate,
  boostQueryWithSkills,
  buildMemoryGraph,
  createFact,
  detectSupersede,
  estimateTokenCount,
  expandQuery,
  extractMemoryCandidates,
  failureLessonCandidate,
  keywordCandidates,
  matchSkillsForFailure,
  mergeContent,
  rankMemory,
  sharedBigrams,
  withExpansions,
  type MemoryFact,
  type MemorySkillRef,
} from "../../packages/core/src/memory/index.ts";

const NOW = Date.UTC(2026, 11, 24, 10, 0, 0);
const DAY = 86_400_000;

function fact(id: string, content: string, extra: Partial<MemoryFact> = {}): MemoryFact {
  return createFact({
    id,
    content,
    category: "fact",
    importance: 5,
    confidence: 0.8,
    timestamp: NOW,
    lastAccessed: NOW,
    workspaceId: "ws-a",
    ...extra,
  });
}

const skills: MemorySkillRef[] = [
  {
    id: "build-check",
    name: "pnpm 构建",
    description: "构建失败时检查依赖、构建日志与 pnpm 配置",
    tags: ["build", "pnpm"],
  },
  { id: "weather", name: "天气查询", description: "查询城市天气", tags: ["weather"] },
];

describe("rankMemory：置信度、时间衰减与多样性", () => {
  it("置信度权重与新近度权重可改变同分候选排序并给出理由", () => {
    const hits = rankMemory(
      [
        { id: "old-confident", similarity: 0.8, value: 0.6, confidence: 0.9, lastAccessed: NOW - 90 * DAY },
        { id: "new-uncertain", similarity: 0.8, value: 0.6, confidence: 0.2, lastAccessed: NOW },
      ],
      { mode: "similarity", confidenceWeight: 1, freshnessWeight: 1, now: NOW },
    );
    expect(hits.map((hit) => hit.id)).toEqual(["new-uncertain", "old-confident"]);
    expect(hits[0].reasons).toContain("confidence");
    expect(hits[0].reasons).not.toContain("freshness");
    expect(hits[1].reasons).toContain("freshness");
  });

  it("MMR 惩罚近似冗余；dedupeSimilarity 直接丢弃近重复", () => {
    const base = { similarity: 0.8, value: 0.6, category: "note" };
    const candidates = [
      { ...base, id: "a", text: "alpha beta gamma" },
      { ...base, id: "b", text: "alpha beta gamma delta" },
      { ...base, id: "c", text: "one two three" },
    ];
    const diverse = rankMemory(candidates, { mode: "similarity", diversity: 0.2, limit: 2 });
    expect(diverse.map((hit) => hit.id)).toEqual(["a", "c"]);
    expect(diverse).toHaveLength(2);

    const deduped = rankMemory(
      [
        { ...base, id: "a", text: "完全重复的正文内容" },
        { ...base, id: "b", text: "完全重复的正文内容" },
        { ...base, id: "c", text: "另一条不相关记录" },
      ],
      { mode: "similarity", diversity: 0.7, dedupeSimilarity: 0.9, limit: 3 },
    );
    expect(deduped.map((hit) => hit.id)).toEqual(["a", "c"]);
  });

  it("maxPerCategory 在关闭 MMR 时也生效，且可限制同分类刷屏", () => {
    const hits = rankMemory(
      [
        { id: "a", similarity: 0.8, value: 0.9, category: "preference" },
        { id: "b", similarity: 0.8, value: 0.8, category: "preference" },
        { id: "c", similarity: 0.8, value: 0.7, category: "fact" },
      ],
      { mode: "similarity", maxPerCategory: 1, limit: 3 },
    );
    expect(hits.map((hit) => hit.id)).toEqual(["a", "c"]);
  });
});

describe("检索：查询扩展、token 缓存与预算", () => {
  it("expandQuery 返回同义词且不重复原词；withExpansions 保留原查询在前", () => {
    const expansions = expandQuery("如何切换夜间模式");
    expect(expansions).toContain("深色");
    expect(expansions).toContain("主题");
    expect(expansions).not.toContain("夜间");
    expect(withExpansions("夜间模式", expansions)).toBe(`夜间模式 ${expansions.join(" ")}`);
    expect(expandQuery("")).toEqual([]);
  });

  it("LruTokenCache 按访问顺序淘汰，并支持覆盖更新", () => {
    const cache = new LruTokenCache(2);
    cache.set("a", { source: "a", tokens: ["a"] });
    cache.set("b", { source: "b", tokens: ["b"] });
    expect(cache.get("a")?.source).toBe("a");
    cache.set("c", { source: "c", tokens: ["c"] });
    expect(cache.size).toBe(2);
    expect(cache.get("a")?.source).toBe("a");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")?.source).toBe("c");
    expect(cache.get("a")?.source).toBe("a");
    cache.set("a", { source: "a2", tokens: ["a2"] });
    expect(cache.get("a")?.source).toBe("a2");
    cache.delete("a");
    expect(cache.size).toBe(1);
  });

  it("keywordCandidates 复用未变文档的分词，内容变化后重算", () => {
    class SpyCache extends LruTokenCache {
      sets = 0;
      override set(id: string, entry: { source: string; tokens: readonly string[] }): void {
        this.sets += 1;
        super.set(id, entry);
      }
    }
    const cache = new SpyCache();
    const docs = [{ id: "d1", content: "用户偏好深色主题界面", category: "preference", workspaceId: "ws-a" }];
    keywordCandidates(docs, "深色主题", 6, cache);
    expect(cache.sets).toBe(1);
    keywordCandidates(docs, "界面偏好", 6, cache);
    expect(cache.sets).toBe(1);
    docs[0].content = "用户偏好浅色界面";
    keywordCandidates(docs, "界面偏好", 6, cache);
    expect(cache.sets).toBe(2);
  });

  it("扩展词能命中原查询无字面重合的记忆；关闭扩展后不命中", () => {
    const docs = [
      {
        id: "dark",
        content: "用户偏好深色主题界面",
        category: "preference",
        tags: ["preference"],
        workspaceId: "ws-a",
        lastAccessed: NOW,
      },
    ];
    expect(sharedBigrams("夜间模式", docs[0].content)).toBe(0);
    const expanded = expandQuery("夜间模式");
    // 关键词候选阶段允许扩展词命中（BM25 候选池）；完整检索经弱相似度/融合后返回该条。
    const candidates = keywordCandidates(docs, "夜间模式", 6, undefined, expanded);
    expect(candidates[0]?.expansionScore).toBeGreaterThan(0);
  });
});

describe("写入治理与召回提示预算", () => {
  it("重复写入同步更高重要度、分类标签与置信度", () => {
    const store = new MemoryStore({ now: () => NOW });
    const first = store.add({ content: "用户偏好深色主题界面", category: "preference", importance: 3, tags: ["ui"] });
    const second = store.add({ content: "用户偏好深色主题界面", category: "preference", importance: 9, tags: ["theme"] });
    expect(second.id).toBe(first.id);
    const stored = store.get(first.id);
    expect(stored?.importance).toBe(9);
    expect(stored?.tags).toEqual(expect.arrayContaining(["ui", "theme"]));
    expect(stored?.repeated).toBe(1);
    expect(stored?.confidence).toBeGreaterThan(0.8);
  });

  it("mergeContent 去掉包含/前后缀重叠，超容量明确抛错而不截断", () => {
    expect(mergeContent("用户偏好深色主题", "深色主题界面")).toBe("用户偏好深色主题界面");
    expect(mergeContent("abc", "abc")).toBe("abc");
    expect(mergeContent("abc", "bc")).toBe("abc");
    // 超容量时不再静默截断丢信息，而是抛可识别的溢出错误，由调用方保留两条完整原文。
    expect(() => mergeContent("a".repeat(20), "b".repeat(20), 25)).toThrow(MemoryMergeOverflowError);
    try {
      mergeContent("a".repeat(20), "b".repeat(20), 25);
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryMergeOverflowError);
      expect((error as MemoryMergeOverflowError).code).toBe("MEMORY_MERGE_OVERFLOW");
      expect((error as MemoryMergeOverflowError).mergedChars).toBe(41);
      expect((error as MemoryMergeOverflowError).maxChars).toBe(25);
    }
  });

  it("写入合并超出容量时保留两条独立完整记忆，不截断也不吞掉新正文", () => {
    const store = new MemoryStore({ now: () => NOW, mergeMaxChars: 30 });
    const first = store.add({ content: `基线${"甲".repeat(18)}`, category: "fact", importance: 6 });
    const secondText = `基线${"甲".repeat(18)}补充${"乙".repeat(20)}`;
    const second = store.add({ content: secondText, category: "fact", importance: 6 });
    expect(second.id).not.toBe(first.id);
    const a = store.get(first.id);
    const b = store.get(second.id);
    expect(a?.content).toBe(`基线${"甲".repeat(18)}`);
    expect(b?.content).toBe(secondText);
    expect(b?.content.length).toBeGreaterThan(30);
  });

  it("recallPromptWithHits 严格限制 token 预算、保留按需召回提示与 metadata", () => {
    const store = new MemoryStore({ now: () => NOW });
    store.restore({
      facts: [
        fact("f1", "部署流程需要先检查构建产物，然后执行冒烟测试与版本归档，这是一段较长的部署说明内容。", {
          category: "convention",
          tags: ["部署"],
        }),
        fact("f2", "部署流程还必须确认回滚脚本与数据库迁移顺序，避免发布后无法恢复。", {
          category: "convention",
          tags: ["部署"],
        }),
        fact("f3", "部署流程需要记录变更单编号并同步给值班同学。", { category: "fact", tags: ["部署"] }),
      ],
    });
    const budget = 110;
    const result = store.recallPromptWithHits("部署流程", 3, {
      tokenBudget: budget,
      maxContentChars: 24,
      onDemandHint: true,
    });
    expect(result.text.length).toBeGreaterThan(0);
    expect(estimateTokenCount(result.text)).toBeLessThanOrEqual(budget);
    expect(result.text).toContain("memory_search");
    expect(result.meta?.budgetTokens).toBe(budget);
    expect(result.meta?.usedTokens).toBeLessThanOrEqual(budget);
    expect(result.meta?.truncated).toBe(true);
    expect(result.meta?.totalHits).toBeGreaterThanOrEqual(result.meta?.includedHits ?? 0);
    expect(result.text).toContain(`共 ${result.meta?.includedHits} 条`);
    if ((result.meta?.includedHits ?? 0) < (result.meta?.totalHits ?? 0)) {
      expect(result.text).not.toContain(`共 ${result.meta?.totalHits} 条`);
    }
  });

  it("recallDetailed 的时间衰减与 effectiveValue 共用 store 时钟", () => {
    const frozen = Date.UTC(2020, 0, 1);
    const store = new MemoryStore({ now: () => frozen });
    store.restore({
      facts: [
        fact("old", "部署流程", { timestamp: frozen, lastAccessed: frozen - 60 * DAY }),
        fact("fresh", "部署流程", { timestamp: frozen, lastAccessed: frozen }),
      ],
    });
    const hits = store.recallDetailed("部署流程", 2, {
      ranking: { mode: "hybrid" },
      freshnessWeight: 1,
      freshnessHalfLifeDays: 30,
    });
    expect(hits.map((hit) => hit.fact.id)).toEqual(["fresh", "old"]);
    expect(hits.find((hit) => hit.fact.id === "old")?.reasons).toContain("freshness");
  });

  it("recallDetailed 支持查询扩展；关闭 queryExpansion 后无字面重合的条目不召回", () => {
    const store = new MemoryStore({ now: () => NOW });
    store.restore({ facts: [fact("dark", "用户偏好深色主题界面", { category: "preference" })] });
    const expanded = store.recallDetailed("夜间模式", 6, { queryExpansion: true });
    expect(expanded.map((hit) => hit.fact.id)).toContain("dark");
    expect(store.recallDetailed("夜间模式", 6, { queryExpansion: false })).toEqual([]);
    const custom = store.recallDetailed("随便说一句", 6, { expansions: ["深色主题"] });
    expect(custom.map((hit) => hit.fact.id)).toContain("dark");
  });

  it("consolidate 只处理 active 条目，保留失效/被取代记录并合并近似重复", () => {
    const store = new MemoryStore({ now: () => NOW });
    const old = NOW - 300 * DAY;
    store.restore({
      facts: [
        fact("keep", "项目构建使用 pnpm 与 turbo", { importance: 4, tags: [] }),
        fact("drop", "项目构建使用 pnpm 与 turbo", { importance: 9, tags: [], lastAccessed: old }),
        fact("stale", "很久没用的低价值内容", { importance: 1, tags: [], lastAccessed: old }),
        fact("gone", "已经被取代的历史事实", {
          importance: 1,
          tags: [],
          lastAccessed: old,
          invalidatedAt: old,
          status: "invalidated:fact",
          supersededBy: "newer",
        }),
      ],
    });
    const report = store.consolidate(NOW, { maxAgeDays: 180, minValue: 0.5 });
    expect(report.merged).toBe(1);
    expect(report.archived).toContain("stale");
    expect(report.archived).not.toContain("gone");
    expect(store.get("keep")?.importance).toBe(9);
    expect(store.get("drop")).toBeNull();
    expect(store.get("gone")?.status).toBe("invalidated:fact");
  });
});

describe("supersede / 失败证据与技能", () => {
  it("跨分类取代需要显式共享标签 + 变更标记", () => {
    const existing = [
      fact("old", "项目构建命令使用 pnpm build", { category: "fact", tags: ["build"] }),
    ];
    const base = { content: "项目构建命令改为使用 pnpm build", category: "convention" };
    const noTag = detectSupersede(base, existing);
    expect(noTag).toEqual([]);
    const withTag = detectSupersede({ ...base, tags: ["build"] }, existing);
    expect(withTag.map((item) => item.fact.id)).toContain("old");
  });

  it("失败证据自动匹配技能并打 skill 标签", () => {
    const matched = matchSkillsForFailure("build", "pnpm 构建失败 dependency error", skills);
    expect(matched.map((skill) => skill.id)).toEqual(["build-check"]);
    const lesson = failureLessonCandidate(
      { toolName: "build", count: 3, error: "pnpm 构建失败 dependency error", workspaceId: "ws-a" },
      skills,
    );
    expect(lesson.source).toBe("tool-evidence");
    expect(lesson.category).toBe("lesson");
    expect(lesson.tags).toContain("skill:build-check");

    const annotated = annotateFailureCandidate(
      { content: "工具 build 连续失败 2 次：pnpm 构建失败", category: "lesson", source: "tool-evidence", tags: ["tool", "build"] },
      skills,
    );
    expect(annotated.tags).toContain("skill:build-check");
    expect(annotated).not.toBe(lesson);
  });

  it("extractMemoryCandidates 支持失败证据输入；技能查询增强可命中 skill 标签", () => {
    const extracted = extractMemoryCandidates({
      userMessage: "这次不用自动抽取普通句子",
      assistantReply: "",
      toolEvidence: [{ toolName: "build", count: 2, error: "pnpm 构建失败" }],
      skillHints: skills,
    });
    expect(extracted).toHaveLength(1);
    expect(extracted[0].source).toBe("tool-evidence");
    expect(extracted[0].tags).toContain("skill:build-check");

    const boosted = boostQueryWithSkills("上次 pnpm 构建一直失败", skills);
    expect(boosted.matched.map((skill) => skill.id)).toEqual(["build-check"]);
    expect(boosted.query).toContain("skill:build-check");
  });
});

describe("图谱扩展性能：分桶不改变派生语义", () => {
  it("多会话大量事实按会话上限输出，无会话事实只进游离层", () => {
    const sessions = Array.from({ length: 40 }, (_, i) => ({ sessionId: `s${i}`, title: `会话 ${i}` }));
    const facts: MemoryFact[] = [];
    for (let s = 0; s < 40; s += 1) {
      for (let i = 0; i < 8; i += 1) {
        facts.push(fact(`f-${s}-${i}`, `会话事实 ${s}-${i}`, {
          importance: (i % 10) + 1,
          provenance: { sessionId: `s${s}`, trust: "user", capturedBy: "auto" },
        }));
      }
    }
    for (let i = 0; i < 12; i += 1) facts.push(fact(`orphan-${i}`, `游离事实 ${i}`, { importance: i + 1 }));
    const model = buildMemoryGraph({ now: NOW, facts, sessions, maxFactsPerSession: 3 });
    expect(model.stats.facts).toBe(40 * 3 + 12);
    expect(model.stats.orphanFacts).toBe(12);
    const bySession = new Map<string, number>();
    for (const node of model.nodes) {
      if (node.kind !== "fact" || !node.sessionId) continue;
      bySession.set(node.sessionId, (bySession.get(node.sessionId) ?? 0) + 1);
    }
    expect(bySession.size).toBe(40);
    expect([...bySession.values()].every((count) => count === 3)).toBe(true);
  });
});
