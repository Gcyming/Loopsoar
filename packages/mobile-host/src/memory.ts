/**
 * 移动端记忆库（宿主侧）：core 的 MemoryStore 是纯逻辑，落盘与 IO 在这里。
 *
 * 与桌面 MemoryService 的差别只在**外围**：桌面还挂了向量库、rerank、审查任务、
 * 定时复述（这些都是"更多 IO 与更多后台线程"）。五闸/去重/取代/合并/召回排序
 * 全部来自同一个 MemoryStore，所以行为与 PC 一致——这一点是刻意的：
 * 同一句"记住…"在两端应该得到同一条记忆，而不是两套语义。
 *
 * 本轮补齐（此前只有 list/add/remove，与 PC 差得远）：
 *   · update —— 改内容/分类/标签/重要度（PC 的"编辑"）；
 *   · merge —— 手工合并两条同义记忆（PC 的"合并"）；
 *   · stats —— 总数/分类分布/访问量（PC 面板顶部的统计）；
 *   · recallDetailed —— 召回带**理由**（为什么召回这条），PC 的搜索诊断；
 *   · graph —— 记忆图（core 的 buildMemoryGraph + layoutMemoryGraph）。
 */
import fs from "node:fs";
import path from "node:path";
import {
  MemoryStore,
  buildMemoryGraph,
  extractMemoryCandidates,
  layoutMemoryGraph,
  type MemoryFact,
  type MemoryStats,
  type MemoryStoreState,
} from "loopsoar-core/memory";

const WORKSPACE = "default";
const AGENT = "loopsoar-mobile";

export interface MobileMemoryItem {
  id: string;
  text: string;
  title?: string;
  tags: string[];
  category: string;
  /** 1..10；PC 面板显示为"重要度"。 */
  importance: number;
  /** 写入时间。 */
  createdAt: number;
  /** 最后访问时间（列表按它倒序，与 PC 一致）。 */
  updatedAt: number;
  accessCount: number;
  source: string;
  layer: string;
  status: string;
  /** 召回分数（仅搜索时）。 */
  score?: number;
  /** 召回理由（仅搜索时）：词面命中 / 精确命中 / 激活度 / 图扩展 / 冷启动。 */
  reasons?: string[];
}

export interface MemoryListQuery {
  query?: string;
  category?: string;
  sortBy?: "updated" | "value" | "importance";
  includeArchived?: boolean;
  limit?: number;
}

export interface MemoryGraphView {
  nodes: { id: string; label: string; kind: string; importance: number; x: number; y: number; activation: number }[];
  edges: { from: string; to: string; kind: string }[];
  stats: { sessions: number; facts: number; orphanFacts: number; semanticLinks: number };
}

export class HostMemory {
  readonly file: string;
  private readonly store: MemoryStore;
  private writeTimer: NodeJS.Timeout | null = null;

  constructor(private readonly dataDir: string) {
    this.file = path.join(dataDir, "memory.json");
    this.store = new MemoryStore({ agentId: AGENT, workspaceId: WORKSPACE });
    this.load();
  }

  private load(): void {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const parsed = JSON.parse(raw) as MemoryStoreState;
      this.store.restore(parsed);
    } catch {
      // 首次启动或文件损坏：从空库开始，不阻塞宿主
    }
  }

  /** 延迟落盘：连续写入合并成一次，避免工具循环里每条都写盘。 */
  private scheduleSave(): void {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flush();
    }, 800);
    this.writeTimer.unref?.();
  }

  flush(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.store.snapshot()), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // 写失败不阻塞对话：记忆是旁路事实
    }
  }

  add(
    text: string,
    opts: { tags?: string[]; category?: string; importance?: number; source?: string } = {},
  ): MemoryFact[] {
    const result = this.store.write([
      {
        content: text,
        category: opts.category ?? "fact",
        tags: opts.tags ?? [],
        ...(opts.importance !== undefined ? { importance: opts.importance } : {}),
        source: opts.source ?? "user",
        layer: "semantic",
        workspaceId: WORKSPACE,
        provenance: { trust: "user", capturedBy: "user", workspaceId: WORKSPACE },
      },
    ]);
    this.scheduleSave();
    return result.added;
  }

  /**
   * 一轮对话结束后自动抽取记忆（与 PC 的 `MemoryService.captureFromTurn` 同一套）。
   *
   * 为什么移动端此前"记忆永远是 0 条"：宿主只注册了 `memory_add` 工具，
   * 但没有任何东西在**回合结束时**去抽候选——模型不主动调用就永远没有记忆。
   * PC 是在 done 时调 `extractMemoryCandidates`（正则规则库）再走五闸写入，
   * 这里原样复用同一份 core 逻辑（规则、分类、重要度、去重、合并都在 store 里）。
   */
  /**
   * 便捷入口：给一轮对话文本就抽记忆；真的写入了才返回 true。
   *
   * 返回布尔而不是计数：调用方（宿主）只关心"要不要广播一次刷新"，
   * 计数属于诊断信息，不该出现在热路径的调用点。
   */
  captureTurn(userMessage: string | undefined, assistantReply: string | undefined, sessionId?: string): boolean {
    if (!userMessage || !assistantReply) return false;
    const captured = this.captureFromTurn({ userMessage, assistantReply, ...(sessionId ? { sessionId } : {}) });
    return captured.added > 0 || captured.merged > 0;
  }

  captureFromTurn(input: { userMessage: string; assistantReply: string; sessionId?: string }): {
    added: number;
    merged: number;
    deduped: number;
  } {
    const candidates = extractMemoryCandidates({
      userMessage: input.userMessage,
      assistantReply: input.assistantReply,
    });
    if (candidates.length === 0) return { added: 0, merged: 0, deduped: 0 };
    const result = this.store.write(
      candidates.map((candidate) => ({
        ...candidate,
        workspaceId: WORKSPACE,
        provenance: {
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          workspaceId: WORKSPACE,
          trust: candidate.source === "assistant" ? ("agent" as const) : ("user" as const),
          capturedBy: "auto" as const,
        },
      })),
    );
    if (result.added.length > 0 || result.merged.length > 0) this.scheduleSave();
    return {
      added: result.added.length,
      merged: result.merged.length,
      deduped: result.deduped.length,
    };
  }

  /** 编辑：与 PC 的"编辑"同一入口（store.update 会重建索引/更新时间）。 */
  update(
    id: string,
    patch: { text?: string; category?: string; tags?: string[]; importance?: number },
  ): MobileMemoryItem | null {
    const next = this.store.update(id, {
      ...(patch.text !== undefined ? { content: patch.text } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.importance !== undefined ? { importance: patch.importance } : {}),
    });
    if (!next) return null;
    this.scheduleSave();
    return this.toItem(next);
  }

  remove(id: string): boolean {
    const ok = this.store.remove(id);
    if (ok) this.scheduleSave();
    return ok;
  }

  /** 合并：保留第一条，其余并入（store.mergeGroup 会写 mergeTrail 并归档被并条目）。 */
  merge(ids: readonly string[], reason = "用户手工合并"): { kept: string; merged: string[] } | null {
    const result = this.store.mergeGroup(ids, reason);
    if (result) this.scheduleSave();
    return result;
  }

  get(id: string): MobileMemoryItem | null {
    const fact = this.store.get(id);
    return fact ? this.toItem(fact) : null;
  }

  list(opts: MemoryListQuery = {}): MobileMemoryItem[] {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const query = opts.query?.trim();
    if (query) {
      // 搜索走召回（带理由），与"注入提示词"同一套排序：
      // 用户在这里看到的顺序，就是模型实际看到的顺序——两处不一致会让人无法判断。
      return this.store
        .recallDetailed(query, limit, { workspaceId: WORKSPACE })
        .map((hit) => this.toItem(hit.fact, hit.score, hit.reasons));
    }
    const rows = this.store
      .list({
        workspaceId: WORKSPACE,
        sortBy: opts.sortBy ?? "updated",
        ...(opts.includeArchived ? { includeArchived: true } : {}),
      })
      .filter((fact) => !opts.category || fact.category === opts.category)
      .slice(0, limit);
    return rows.map((fact) => this.toItem(fact));
  }

  private toItem(fact: MemoryFact, score?: number, reasons?: string[]): MobileMemoryItem {
    return {
      id: fact.id,
      text: fact.content,
      ...(fact.title ? { title: fact.title } : {}),
      tags: [...fact.tags],
      category: fact.category,
      importance: fact.importance,
      createdAt: fact.timestamp,
      updatedAt: fact.lastAccessed,
      accessCount: fact.accessCount,
      source: fact.source,
      layer: fact.layer,
      status: fact.status,
      ...(score !== undefined ? { score } : {}),
      ...(reasons && reasons.length > 0 ? { reasons } : {}),
    };
  }

  stats(): MemoryStats & { categories: string[] } {
    const stats = this.store.stats(WORKSPACE);
    return { ...stats, categories: Object.keys(stats.byCategory).sort() };
  }

  /**
   * 记忆图：core 负责建模与布局，这里只做"取数 + 归一化"。
   *
   * 为什么值得有：列表看不出"哪些记忆是同一簇、哪些是孤岛"。
   * 图上孤零零的点就是应该删/合并的候选——这是 PC 面板最有用的一个视图。
   */
  graph(): MemoryGraphView {
    const facts = this.store.list({ workspaceId: WORKSPACE });
    // 会话节点：移动端没有独立的会话标题库，用「记忆来源会话 id」即可——
    // 图上会话节点的作用是"把这些事实归到一起"，标题只是装饰。
    const sessionIds = [...new Set(facts.map((fact) => fact.provenance?.sessionId).filter((id): id is string => Boolean(id)))];
    const model = buildMemoryGraph({
      facts,
      sessions: sessionIds.map((sessionId) => ({ sessionId, workspaceId: WORKSPACE })),
      usage: this.store.usageSnapshot(),
      now: Date.now(),
    });
    const points = layoutMemoryGraph(model, { width: 320, height: 320, padding: 24 });
    const byId = new Map(points.map((point) => [point.id, point]));
    return {
      nodes: model.nodes.map((node) => {
        const point = byId.get(node.id);
        return {
          id: node.id,
          label: node.label,
          kind: node.kind,
          importance: node.importance,
          activation: node.activation,
          x: point?.x ?? 160,
          y: point?.y ?? 160,
        };
      }),
      edges: model.edges.map((edge) => ({ from: edge.from, to: edge.to, kind: edge.kind })),
      stats: model.stats,
    };
  }

  /**
   * 注入提示词的召回文本；没有命中就返回空串（不占上下文）。
   *
   * 省 token 的三条约束（都会直接影响每轮开销）：
   *   · 条数上限 5（召回是提示，不是资料库；超过 5 条命中率骤降而成本线性涨）；
   *   · 单条截断 200 字符（记忆是短事实，长文本该进文件而不是记忆）；
   *   · 只保留分数最高的若干条，且**去重**（同一事实的不同措辞在 store 里可能并存）。
   */
  promptFor(userText: string, limit = 5): string {
    const hits = this.store.recall(userText, limit, { workspaceId: WORKSPACE });
    if (hits.length === 0) return "";
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const { fact } of hits) {
      const text = fact.content.trim();
      if (!text) continue;
      // 去重键取前 24 字符：记忆条目通常短，前缀相同基本就是同一条
      const key = text.slice(0, 24);
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${lines.length + 1}. ${text.length > 200 ? text.slice(0, 200) + "…" : text}`);
      if (lines.length >= limit) break;
    }
    if (lines.length === 0) return "";
    return `【记忆召回】与本轮相关的既往记忆（可能过时，需要时用 memory_search 复查）：\n${lines.join("\n")}`;
  }
}
