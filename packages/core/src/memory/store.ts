/**
 * 记忆库（纯逻辑）：在五闸之上做增删改查与检索。
 *
 * 设计依据（各家权威做法的交集）：
 *  - MemGPT（Packer et al. 2023）：分层记忆（工作/情景/语义）+ 显式读写与容量管理；
 *  - Mem0：写入前先「抽取候选 → 与已有记忆比对 → 更新/合并/新增」（不是无脑追加）；
 *  - Anthropic 记忆工具文档：记忆是外部持久化存储，检索按需注入，不塞满上下文；
 *  - 记忆类型（semantic / episodic / procedural）：本库用 category + layer 表达语义与情景两类，
 *    procedural（技能/流程）暂以 category 区分（导入技能库后单独分层）。
 *
 * 本模块零 node 依赖：文件读写由壳层负责，这里只处理状态与规则。
 */
import { createFact, DEFAULT_WORKSPACE_ID, type MemoryFact, type MemoryProvenance } from "./fact.js";
import {
  gateDedupe,
  gateMerge,
  gateLink,
  gateCapacity,
  gateCrossAgent,
  effectiveValue,
  jaccardCJK,
  sharedBigrams,
  THRESHOLD_CAPACITY_MAX,
  DEFAULT_AGENT_ID,
} from "./fiveGate.js";
import { detectSupersede } from "./supersede.js";
import {
  rankMemory,
  type MemoryBand,
  type MemoryRankingMode,
  type RankCandidate,
  type RankOptions,
} from "./ranker.js";
import { expandQuery, withExpansions } from "./retrieval.js";

export interface MemoryCandidate {
  content: string;
  category: string;
  tags?: string[];
  importance?: number;
  source?: string;
  layer?: MemoryFact["layer"];
  /** 归属工作区（缺省 = store 的默认工作区）。写入治理只在同工作区内去重/合并/建链。 */
  workspaceId?: string;
  /** 溯源（会话/消息/工具/URL + 信任级别）。 */
  provenance?: MemoryProvenance;
  /** 归属 agent（缺省 = store 的默认 agent "loopsoar"；多 Agent 场景用于第 5 闸跨 agent 指针）。 */
  agentId?: string;
}

export interface MemoryStats {
  total: number;
  active: number;
  archived: number;
  links: number;
  totalAccess: number;
  byCategory: Record<string, number>;
  /** 跨 agent 指针总数（第 5 闸；旧数据/单 agent 场景为 0）。 */
  crossAgentLinks?: number;
  /** 按工作区统计（D1：面板与隔离诊断用）。 */
  byWorkspace?: Record<string, number>;
  /** D2：已失效（被取代）的条目数。 */
  invalidated?: number;
}

/** 使用事件类型（E-M1）：提及 / 工具调用 / 显式搜索 / 点开查看。 */
export type UsageKind = "mention" | "tool" | "search" | "view";

export interface UsageEvent {
  at: number;
  /** 权重：mention 1.0 / tool 0.8 / search 0.6 / view 0.3。 */
  w: number;
  kind: UsageKind;
}

/** 召回命中（含理由）：UI 用以解释「为什么召回这条」。 */
export interface RecallHit {
  fact: MemoryFact;
  score: number;
  reasons: string[];
}

/** 召回排序信号：P1 接图后由 MemoryService 提供激活值 / 图邻居 / 层级；缺省 = 旧行为。 */
export interface RecallRankingSignal {
  mode?: MemoryRankingMode;
  signal?: (fact: MemoryFact) => {
    activation?: number;
    graph?: number;
    band?: MemoryBand;
    exact?: boolean;
  };
}

/**
 * 召回/注入选项（全部可选，缺省保持旧结果）。
 *  - expansions/queryExpansion：同义词扩展；调用方可传入缓存结果避免重复计算；
 *  - diversity/dedupeSimilarity/maxPerCategory/置信度/时间衰减：透传给 rankMemory（opt-in）；
 *  - tokenBudget/maxContentChars：注入预算；仅 MemoryService/显式调用启用，直接 store.recall 不截断。
 */
export interface RecallOptions {
  workspaceId?: string;
  ranking?: RecallRankingSignal;
  expansions?: readonly string[];
  queryExpansion?: boolean;
  diversity?: number;
  dedupeSimilarity?: number;
  maxPerCategory?: number;
  confidenceWeight?: number;
  freshnessWeight?: number;
  freshnessHalfLifeDays?: number;
  requireQualification?: boolean;
  includeL3?: boolean;
  minSimilarity?: number;
  /** 注入上下文总 token 预算（含标题）；缺省不截断。 */
  tokenBudget?: number;
  /** 单条正文最多字符数；缺省不截断。 */
  maxContentChars?: number;
  /** 命中被预算节选时是否附「按需 memory_search」提示；缺省 false。 */
  onDemandHint?: boolean;
}

/** 轻量 token 估算：CJK 逐字 ≈1 token，连续 ASCII 字母数字 ≈4 字符/token。确定性、零依赖。 */
export function estimateTokenCount(text: string): number {
  let tokens = 0;
  let ascii = 0;
  const flush = (): void => {
    if (ascii > 0) {
      tokens += Math.ceil(ascii / 4);
      ascii = 0;
    }
  };
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const asciiAlnum = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
    if (asciiAlnum) {
      ascii += 1;
      continue;
    }
    flush();
    // 汉字/假名/全角标点等按 1 token；空白/普通标点不另计。
    if (code >= 0x2e80) tokens += 1;
    else if (!/\s/.test(ch) && !/[\p{P}\p{S}]/u.test(ch)) tokens += 1;
  }
  flush();
  return tokens;
}

export const DEFAULT_MERGE_MAX_CHARS = 5_000;

/** 合并后装不下单条容量：调用方必须保留两条原文，不能靠截断冒充合并成功。 */
export class MemoryMergeOverflowError extends Error {
  readonly code = "MEMORY_MERGE_OVERFLOW";
  constructor(
    readonly mergedChars: number,
    readonly maxChars: number,
  ) {
    super(`记忆合并需要 ${mergedChars} 字符，超过单条容量 ${maxChars}；保留为独立条目`);
    this.name = "MemoryMergeOverflowError";
  }
}

/**
 * 合并正文：包含关系不重复叠加；超出单条容量时抛 MemoryMergeOverflowError，
 * 由写入/巩固调用方改为保留两条原文。正文不再静默截断（旧实现会丢掉尾部信息）。
 */
export function mergeContent(base: string, addition: string, maxChars = DEFAULT_MERGE_MAX_CHARS): string {
  const a = base.trim();
  const b = addition.trim();
  if (!b || a.includes(b)) return a;
  if (b.includes(a)) return b;
  let overlap = 0;
  const maxOverlap = Math.min(a.length, b.length, 80);
  for (let k = maxOverlap; k >= 4; k -= 1) {
    if (a.endsWith(b.slice(0, k))) {
      overlap = k;
      break;
    }
  }
  const combined = overlap > 0 ? `${a}${b.slice(overlap)}` : `${a}；${b}`;
  if (combined.length > maxChars) throw new MemoryMergeOverflowError(combined.length, maxChars);
  return combined;
}

export const USAGE_EVENT_CAP = 50;
export const GHOST_IDLE_DAYS = 90;
export const GHOST_MAX_CHARS = 120;
/** 归档区上限（只裁最旧；活跃记忆仍由 capacity 治理）。 */
export const MAX_ARCHIVED = 2_000;

export interface MemoryStoreState {
  facts: MemoryFact[];
  /** 已归档条目单独存放（软归档：可恢复，不物理删除）。 */
  archived: MemoryFact[];
  /** 使用事件（E-M1）：key = fact:<id> / session:<id> / tool:<name>，每键最多 50 条。 */
  usage?: Record<string, UsageEvent[]>;
}

export interface RecallPromptMeta {
  budgetTokens?: number;
  usedTokens: number;
  truncated: boolean;
  totalHits: number;
  includedHits: number;
}

export class MemoryStore {
  private facts: MemoryFact[] = [];
  private archived: MemoryFact[] = [];
  private usage: Record<string, UsageEvent[]> = {};
  private seq = 0;

  constructor(
    private opts: {
      capacity?: number;
      now?: () => number;
      agentId?: string;
      workspaceId?: string;
      /** 单条合并后的最大字符数；超出时保留两条独立原文，绝不截断。 */
      mergeMaxChars?: number;
    } = {},
  ) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private mergeMaxChars(): number {
    const raw = this.opts.mergeMaxChars ?? DEFAULT_MERGE_MAX_CHARS;
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MERGE_MAX_CHARS;
  }

  /** 设置页可在线调整单条合并容量；只影响之后的合并判定，已有的两条原文原样保留。 */
  setMergeMaxChars(maxChars: number): void {
    if (Number.isFinite(maxChars) && maxChars > 0) this.opts.mergeMaxChars = Math.floor(maxChars);
  }

  snapshot(): MemoryStoreState {
    const usage: Record<string, UsageEvent[]> = {};
    for (const [key, events] of Object.entries(this.usage)) usage[key] = [...events];
    return { facts: [...this.facts], archived: [...this.archived], usage };
  }

  /** 外部编辑同步：按 id 覆盖或插入（归档态由 fact 自身决定）。 */
  upsert(fact: MemoryFact): void {
    this.facts = this.facts.filter((item) => item.id !== fact.id);
    this.archived = this.archived.filter((item) => item.id !== fact.id);
    const archived = Boolean(fact.archivedAt) || fact.status !== "active";
    (archived ? this.archived : this.facts).push(fact);
    this.seq = Math.max(this.seq, this.facts.length + this.archived.length);
  }

  /** 从持久化状态恢复（文件损坏时由壳层保证传入空状态）。 */
  restore(state: Partially<MemoryStoreState>): void {
    this.facts = Array.isArray(state?.facts) ? state.facts : [];
    this.archived = Array.isArray(state?.archived) ? state.archived : [];
    this.usage = {};
    for (const [key, events] of Object.entries(state?.usage ?? {})) {
      if (Array.isArray(events)) this.usage[key] = events.slice(-USAGE_EVENT_CAP);
    }
    // 旧数据归一（D1）：补齐 workspaceId 与 provenance.trust，读取端无需到处判空。
    for (const fact of [...this.facts, ...this.archived]) {
      if (!fact.workspaceId) fact.workspaceId = DEFAULT_WORKSPACE_ID;
      if (!fact.provenance) {
        fact.provenance = { trust: "user", capturedBy: "user", workspaceId: fact.workspaceId };
      } else if (!fact.provenance.trust) {
        fact.provenance.trust = "user";
      }
    }
    this.seq = this.facts.length + this.archived.length;
  }

  size(): number {
    return this.facts.length;
  }

  /** 归档区上限：防止长期运行后无界增长（只裁剪最旧归档，不影响活跃记忆）。 */
  private trimArchived(): void {
    const overflow = this.archived.length - MAX_ARCHIVED;
    if (overflow > 0) this.archived.splice(0, overflow);
  }

  /**
   * 写入候选（Mem0 式「抽取后写入」）：
   * ⓪ 第 5 闸（跨 agent）：同内容但归属不同 agent → 不去重/不合并，新增条目 + 双向 crossAgentLinks 指针；
   * ① 去重命中 → 命中项 repeated+1、lastAccessed 刷新（不新增）；
   * ② 合并命中（无 tags 且高相似）→ 合并内容与标签、记录 mergeTrail；
   * ③ 否则新增；④ 建链；⑤ 容量超限软归档。
   * 返回本次动作明细（供 UI/审计展示）。
   */
  write(candidates: MemoryCandidate[]): {
    added: MemoryFact[];
    merged: { into: string; content: string }[];
    deduped: { id: string; content: string }[];
    archived: string[];
    linked: number;
    /** 第 5 闸：本次建立的跨 agent 指针数。 */
    crossAgent: number;
    /** D2：本次被取代（失效）的旧条目 id。 */
    superseded: string[];
    /** 合并超出容量：入参保留为独立新条目，不回写旧条目。 */
    mergeOverflow: { incoming: string; targetId: string; mergedChars: number; maxChars: number }[];
  } {
    const nowMs = this.now();
    const defaultAgent = this.opts.agentId ?? DEFAULT_AGENT_ID;
    const defaultWorkspace = this.opts.workspaceId ?? DEFAULT_WORKSPACE_ID;
    const added: MemoryFact[] = [];
    const merged: { into: string; content: string }[] = [];
    const deduped: { id: string; content: string }[] = [];
    let linked = 0;
    let crossAgent = 0;
    const superseded: string[] = [];
    const mergeOverflow: { incoming: string; targetId: string; mergedChars: number; maxChars: number }[] = [];

    for (const candidate of candidates) {
      const content = candidate.content.trim();
      if (!content) continue;
      // 工作区隔离（D1）：五闸与建链只在同工作区内进行，否则 A 项目的事实会被 B 项目去重/合并。
      const workspaceId = candidate.workspaceId ?? defaultWorkspace;
      const scoped = this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId);
      const incoming = createFact({
        id: `mem-${++this.seq}-${nowMs.toString(36)}`,
        content,
        category: candidate.category,
        tags: candidate.tags ?? [],
        importance: candidate.importance ?? 5,
        lastAccessed: nowMs,
        source: candidate.source ?? "chat",
        layer: candidate.layer ?? "semantic",
        agentId: candidate.agentId ?? defaultAgent,
        crossAgentLinks: [],
        workspaceId,
        provenance: candidate.provenance ?? { trust: "user", workspaceId },
      });

      // ⓪ 第 5 闸：同内容但不同 agent → 保留双方条目，只建双向指针（不合并/不去重）
      const cross = gateCrossAgent(scoped, incoming, incoming.agentId ?? defaultAgent);
      if (cross.crossAgent) {
        for (const pointer of cross.pointers) {
          pointer.crossAgentLinks = pointer.crossAgentLinks ?? [];
          if (!pointer.crossAgentLinks.includes(incoming.id)) pointer.crossAgentLinks.push(incoming.id);
          if (!incoming.crossAgentLinks!.includes(pointer.id)) incoming.crossAgentLinks!.push(pointer.id);
        }
        crossAgent += cross.pointers.length;
        this.facts.push(incoming);
        added.push(incoming);
        continue;
      }

      // ① 取代（D2）：必须先于去重/合并——「改为 X」往往与旧条目高度相似，
      // 若先走去重会被当成重复（repeated++），更新就永远不生效。
      const replaceable = detectSupersede(
        incoming,
        scoped.filter((f) => f.id !== incoming.id && f.status === "active" && !f.invalidatedAt),
      );
      for (const hit of replaceable) {
        const old = hit.fact;
        old.invalidatedAt = nowMs;
        old.supersededBy = incoming.id;
        old.status = `invalidated:${old.category}`;
        incoming.supersedes = [...(incoming.supersedes ?? []), old.id];
        superseded.push(old.id);
      }

      // 被取代的旧条目退出后续闸门：否则新内容会被并进一条已失效的旧记忆。
      const activeScoped = scoped.filter((f) => f.status === "active" && !f.invalidatedAt);

      // ② 去重
      const dedupe = gateDedupe(activeScoped, incoming);
      if (dedupe.duplicate && dedupe.hit) {
        dedupe.hit.repeated += 1;
        dedupe.hit.lastAccessed = nowMs;
        dedupe.hit.confidence = Math.min(1, dedupe.hit.confidence + 0.05);
        // 重复写入不是空操作：同步更高重要度与分类标签，避免早写的一条永远占着低权重。
        dedupe.hit.importance = Math.max(dedupe.hit.importance, incoming.importance);
        dedupe.hit.tags = [...new Set([...dedupe.hit.tags, ...incoming.tags])];
        deduped.push({ id: dedupe.hit.id, content: dedupe.hit.content });
        continue;
      }

      // ③ 合并
      const merge = gateMerge(activeScoped, incoming);
      if (merge.mergeInto) {
        const target = merge.mergeInto;
        let nextContent: string | null = null;
        try {
          nextContent = mergeContent(target.content, incoming.content, this.mergeMaxChars());
        } catch (error) {
          if (!(error instanceof MemoryMergeOverflowError)) throw error;
          // 合并需要截断才能装下 → 放弃合并，下面走新增分支保留 incoming 全部正文与溯源。
          mergeOverflow.push({
            incoming: incoming.id,
            targetId: target.id,
            mergedChars: error.mergedChars,
            maxChars: error.maxChars,
          });
        }
        if (nextContent !== null) {
          target.content = nextContent;
          // tags 是分类并集，不是合并的否决票；去重后保留双方分类。
          target.tags = [...new Set([...target.tags, ...incoming.tags])];
          target.lastAccessed = nowMs;
          target.repeated += 1;
          target.importance = Math.max(target.importance, incoming.importance);
          target.confidence = Math.max(target.confidence, incoming.confidence);
          target.mergeTrail.push({ mergedAt: nowMs, reason: `相似度合并（${incoming.source}）` });
          merged.push({ into: target.id, content: incoming.content });
          continue;
        }
      }

      // ③ 新增
      this.facts.push(incoming);
      added.push(incoming);

      // ⑤ 建链（与仍然有效的同区条目）
      const link = gateLink(activeScoped.filter((f) => f.id !== incoming.id), incoming);
      linked += link.linked.length;
    }

    // ⑤ 容量治理（软归档，不物理删除）
    // archivedIds 只收「本次真正归档」的 id：旧实现用 slice(-(added.length+1)) 近似，
    // 返回的 id 与真实归档无关（可能 0 条或多条历史归档），审计与 UI 都会读到错数据。
    const archivedIds: string[] = [];
    const cap = this.opts.capacity ?? THRESHOLD_CAPACITY_MAX;
    // 容量也按工作区独立：否则 B 项目的写入会把 A 项目的记忆挤进归档（跨区泄漏的另一种形式）。
    const workspaces = new Set(this.facts.map((f) => f.workspaceId ?? DEFAULT_WORKSPACE_ID));
    for (const ws of workspaces) {
      const group = this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === ws);
      if (group.length <= cap) continue;
      const result = gateCapacity(group, cap);
      const keepIds = new Set(result.keep.map((f) => f.id));
      this.facts = this.facts.filter(
        (f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) !== ws || keepIds.has(f.id),
      );
      for (const fact of result.archived) {
        this.archived.push(fact);
        archivedIds.push(fact.id);
      }
    }
    this.trimArchived();

    return {
      added,
      merged,
      deduped,
      archived: archivedIds,
      linked,
      crossAgent,
      superseded,
      mergeOverflow,
    };
  }

  /** 记录一次使用事件（E-M1）：mention 1.0 / tool 0.8 / search 0.6 / view 0.3。 */
  recordUsage(key: string, kind: UsageKind, at = this.now()): void {
    const weight = kind === "mention" ? 1 : kind === "tool" ? 0.8 : kind === "search" ? 0.6 : 0.3;
    const events = this.usage[key] ?? [];
    events.push({ at, w: weight, kind });
    if (events.length > USAGE_EVENT_CAP) events.splice(0, events.length - USAGE_EVENT_CAP);
    this.usage[key] = events;
  }

  /**
   * 后台巩固（D3 后半）：
   *  ① 合并近似重复（同工作区同 category、无 tags、相似度 ≥0.9）——历史数据里常见；
   *  ② 把「长期未用 + 低价值 + 从未被检索」的条目软归档（不物理删除）；
   * 返回报告供 UI/日志展示。
   */
  consolidate(
    nowMs = this.now(),
    opts: { workspaceId?: string; maxAgeDays?: number; minValue?: number } = {},
  ): {
    merged: number;
    archived: string[];
    scanned: number;
    mergeOverflow: { keptId: string; droppedId: string; mergedChars: number; maxChars: number }[];
  } {
    const maxAgeDays = opts.maxAgeDays ?? 180;
    const minValue = opts.minValue ?? 0.02;
    const inScope = (fact: MemoryFact): boolean =>
      !opts.workspaceId || (fact.workspaceId ?? DEFAULT_WORKSPACE_ID) === opts.workspaceId;
    const scanned = this.facts.filter(
      (fact) => inScope(fact) && fact.status === "active" && !fact.invalidatedAt,
    ).length;

    // ① 合并近似重复（跳过带 tags 的条目：tags 是显式「同族」信号，合并会丢信息）
    // 说明：只巩固 active 条目；已取代/已失效记录不再二次合并或归档，保留审计轨迹。
    let merged = 0;
    const mergeOverflow: { keptId: string; droppedId: string; mergedChars: number; maxChars: number }[] = [];
    const pool = this.facts.filter(
      (fact) => inScope(fact) && fact.status === "active" && !fact.invalidatedAt,
    );
    for (let i = 0; i < pool.length; i += 1) {
      const keep = pool[i];
      if (!this.facts.includes(keep)) continue;
      if (keep.tags.length > 0) continue;
      for (let j = i + 1; j < pool.length; j += 1) {
        const drop = pool[j];
        if (drop.tags.length > 0) continue;
        if (!this.facts.includes(drop)) continue;
        if (keep.category !== drop.category) continue;
        if ((keep.workspaceId ?? DEFAULT_WORKSPACE_ID) !== (drop.workspaceId ?? DEFAULT_WORKSPACE_ID)) continue;
        if (jaccardCJK(keep.content, drop.content) < 0.9) continue;
        let combined: string;
        try {
          combined = mergeContent(keep.content, drop.content, this.mergeMaxChars());
        } catch (error) {
          if (!(error instanceof MemoryMergeOverflowError)) throw error;
          // 放不下就不合并、不删任何一条；两条完整记忆继续独立存在。
          mergeOverflow.push({
            keptId: keep.id,
            droppedId: drop.id,
            mergedChars: error.mergedChars,
            maxChars: error.maxChars,
          });
          continue;
        }
        keep.content = combined;
        keep.mergeTrail.push({ mergedAt: nowMs, reason: "巩固：近似重复合并" });
        keep.repeated += drop.repeated + 1;
        keep.lastAccessed = Math.max(keep.lastAccessed, drop.lastAccessed);
        keep.confidence = Math.max(keep.confidence, drop.confidence);
        keep.importance = Math.max(keep.importance, drop.importance);
        this.facts = this.facts.filter((f) => f.id !== drop.id);
        merged += 1;
      }
    }

    // ② 归档长期未用的低价值条目
    const archived: string[] = [];
    const staleCutoff = nowMs - maxAgeDays * 86_400_000;
    const survivors: MemoryFact[] = [];
    for (const fact of this.facts) {
      const scoped = inScope(fact);
      const stale =
        scoped &&
        fact.status === "active" &&
        !fact.invalidatedAt &&
        fact.lastAccessed < staleCutoff &&
        fact.accessCount === 0 &&
        fact.repeated === 0 &&
        effectiveValue(fact, nowMs) < minValue;
      if (!stale) {
        survivors.push(fact);
        continue;
      }
      fact.status = `archived:stale`;
      fact.archivedAt = nowMs;
      fact.archivedReason = `长期未用（>${maxAgeDays} 天）且价值低于 ${minValue}`;
      this.archived.push(fact);
      archived.push(fact.id);
    }
    this.facts = survivors;
    this.trimArchived();
    return { merged, archived, scanned, mergeOverflow };
  }

  /** 使用事件快照（图谱/诊断用）。 */
  usageSnapshot(): Record<string, UsageEvent[]> {
    const out: Record<string, UsageEvent[]> = {};
    for (const [key, events] of Object.entries(this.usage)) out[key] = [...events];
    return out;
  }

  /**
   * 失真层降级（E-M1）：长期未被使用的 episode 压成 ghost——
   * 只留一句话 + 关键词，不物理删除；提及后可重新升回游离层。
   */
  demoteGhosts(nowMs = this.now(), idleDays = GHOST_IDLE_DAYS): string[] {
    const cutoff = nowMs - idleDays * 86_400_000;
    const demoted: string[] = [];
    for (const fact of this.facts) {
      if (fact.category !== "episode") continue;
      if (fact.status !== "active" || fact.invalidatedAt) continue;
      if (fact.lastAccessed >= cutoff) continue;
      fact.category = "ghost";
      fact.content = fact.content.slice(0, GHOST_MAX_CHARS);
      fact.importance = Math.min(5, fact.importance);
      fact.tags = [...new Set([...fact.tags, "ghost"])];
      fact.layer = "working";
      demoted.push(fact.id);
    }
    return demoted;
  }

  /**
   * 访问信号（D3）：只有「真正的检索命中」才计数。
   * 为什么不由 recallPrompt/注入路径调用：注入是渲染，不是使用；若按注入计数，
   * 排名外的沉睡记忆永远追不上（slime 的「富者愈富」bug，见 slime-memory-review.md §3.2）。
   */
  touch(ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const nowMs = this.now();
    const wanted = new Set(ids);
    let touched = 0;
    for (const fact of this.facts) {
      if (!wanted.has(fact.id)) continue;
      if (fact.status !== "active" || fact.invalidatedAt) continue;
      fact.accessCount += 1;
      fact.lastAccessed = nowMs;
      fact.confidence = Math.min(1, fact.confidence + 0.02);
      this.recordUsage(`fact:${fact.id}`, "search", nowMs);
      touched += 1;
    }
    return touched;
  }

  /** 手动新增（UI「新增记忆」入口）。 */
  add(input: MemoryCandidate): MemoryFact {
    const result = this.write([{ ...input, source: input.source ?? "manual" }]);
    // 去重/合并命中时 added 为空；旧实现回退到「最后一条」会返回完全无关的记忆，
    // UI 随后拿错 id 做更新/删除。这里按本次动作的真实目标解析。
    if (result.added[0]) return result.added[0];
    if (result.merged[0]) {
      const kept = this.get(result.merged[0].into);
      if (kept) return kept;
    }
    if (result.deduped[0]) {
      const hit = this.get(result.deduped[0].id);
      if (hit) return hit;
    }
    throw new Error("记忆写入未产生任何条目（内容为空或被治理规则丢弃）");
  }

  update(id: string, patch: Partial<Pick<MemoryFact, "content" | "category" | "tags" | "importance">>): MemoryFact | null {
    const fact = this.facts.find((f) => f.id === id);
    if (!fact) return null;
    if (patch.content !== undefined) fact.content = patch.content.trim().slice(0, 5000);
    if (patch.category !== undefined) fact.category = patch.category;
    if (patch.tags !== undefined) fact.tags = patch.tags;
    if (patch.importance !== undefined) fact.importance = Math.max(1, Math.min(10, patch.importance));
    fact.lastAccessed = this.now();
    return fact;
  }

  /**
   * 回顾合并：把同一事实的多个条目合并到一条。
   * 选「保留者」：重要度 → 访问次数 → 时间新；其余条目标记失效并指向保留者（不物理删除，可追溯/可恢复）。
   * 只做信息并集（tags/links/重要度/合并历史），不改正文——正文改写属于人工或后续切片。
   */
  mergeGroup(ids: readonly string[], reason: string, nowMs = this.now()): { kept: string; merged: string[] } | null {
    const unique = [...new Set(ids)];
    if (unique.length < 2) return null;
    const all = [...this.facts, ...this.archived];
    const members = unique.map((id) => all.find((fact) => fact.id === id)).filter((fact): fact is MemoryFact => Boolean(fact));
    if (members.length < 2) return null;
    const keep = members
      .slice()
      .sort((a, b) => b.importance - a.importance || b.accessCount - a.accessCount || b.timestamp - a.timestamp)[0] as MemoryFact;
    const merged: string[] = [];
    for (const fact of members) {
      if (fact.id === keep.id) continue;
      keep.tags = [...new Set([...keep.tags, ...fact.tags])];
      keep.links = [...new Set([...keep.links, ...fact.links])].filter((id) => id !== keep.id);
      keep.importance = Math.max(keep.importance, fact.importance);
      keep.repeated += fact.repeated;
      keep.confidence = Math.max(keep.confidence, fact.confidence);
      keep.mergeTrail = [...keep.mergeTrail, ...fact.mergeTrail, { mergedAt: nowMs, reason }];
      fact.invalidatedAt = nowMs;
      fact.supersededBy = keep.id;
      fact.status = `merged:${fact.category}`;
      merged.push(fact.id);
    }
    return { kept: keep.id, merged };
  }

  /** 外部删除同步（活跃或归档都移除）；不清理 links，悬空链接交由建链规则处理。 */
  removeAnywhere(id: string): boolean {
    const before = this.facts.length + this.archived.length;
    this.facts = this.facts.filter((f) => f.id !== id);
    this.archived = this.archived.filter((f) => f.id !== id);
    return this.facts.length + this.archived.length < before;
  }

  remove(id: string): boolean {
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => f.id !== id);
    for (const fact of this.facts) {
      fact.links = fact.links.filter((l) => l !== id);
      fact.backlinks = fact.backlinks.filter((l) => l !== id);
    }
    return this.facts.length !== before;
  }

  clear(): void {
    this.facts = [];
    this.archived = [];
    this.usage = {};
    this.seq = 0;
  }

  get(id: string): MemoryFact | null {
    return this.facts.find((f) => f.id === id) ?? this.archived.find((f) => f.id === id) ?? null;
  }

  list(
    opts: {
      includeArchived?: boolean;
      sortBy?: "updated" | "value" | "importance";
      /** 只看某个工作区（缺省 = 全部；UI/召回必须显式传，避免跨区泄漏）。 */
      workspaceId?: string;
      /** D2：是否包含已失效条目（默认不含，供「查看历史」用）。 */
      includeInvalidated?: boolean;
    } = {},
  ): MemoryFact[] {
    const nowMs = this.now();
    const raw = opts.includeArchived ? [...this.facts, ...this.archived] : [...this.facts];
    // 只按「失效」过滤：归档条目属于历史，includeArchived 时应当可见。
    const filtered = opts.includeInvalidated ? raw : raw.filter((f) => !f.invalidatedAt);
    const base = opts.workspaceId
      ? filtered.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === opts.workspaceId)
      : filtered;
    const sortBy = opts.sortBy ?? "updated";
    return base.sort((a, b) => {
      if (sortBy === "importance") return b.importance - a.importance;
      if (sortBy === "value") return effectiveValue(b, nowMs) - effectiveValue(a, nowMs);
      return b.lastAccessed - a.lastAccessed;
    });
  }

  /**
   * 召回：先用「召回门控」决定要不要检索（廉价字符串信号，见 recallGate），
   * 命中后交给 rankMemory 排序取前 N 条。
   * 缺省 mode=similarity：公式与旧实现逐项一致（effectiveValue × (0.2 + jaccard) + tag 加分，阈值 0.02），
   * 保证零回归；hybrid / distance 由调用方显式传入（见 docs/规划/记忆召回-原点图与混合检索方案.md）。
   * 为什么不由调用方传入全量：记忆会增长，检索必须自带预算。
   */
  recall(
    query: string,
    limit = 6,
    opts: RecallOptions = {},
  ): { fact: MemoryFact; score: number }[] {
    return this.recallDetailed(query, limit, opts).map(({ fact, score }) => ({ fact, score }));
  }

  /** 召回（含命中理由）：UI 诊断/「为什么召回这条」用；recall/recallPrompt 共用同一套排序。 */
  recallDetailed(query: string, limit = 6, opts: RecallOptions = {}): RecallHit[] {
    const nowMs = this.now();
    // D2：失效条目默认不参与召回（可被显式查回，但不再自动注入）。
    const pool = (opts.workspaceId
      ? this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === opts.workspaceId)
      : this.facts
    ).filter((f) => f.status === "active" && !f.invalidatedAt);
    const expansions = opts.expansions ?? (opts.queryExpansion === false ? [] : expandQuery(query));
    const expandedQuery = withExpansions(query, expansions);
    const byId = new Map<string, MemoryFact>();
    const candidates: RankCandidate[] = [];
    for (const fact of pool) {
      const baseSimilarity = jaccardCJK(query, fact.content);
      const tagHit = fact.tags.some((tag) => tag.length > 0 && expandedQuery.includes(tag));
      const gate = sharedBigrams(expandedQuery, fact.content);
      // 拒答门控（D4）：只共享单字（「的」「是」）不算相关，必须共享实词 bigram 或 tag 命中。
      if (!tagHit && gate === 0) continue;
      let similarity = baseSimilarity;
      // 原查询无字面重合、仅扩展词命中时给弱相似度（≤0.2）；旧候选的分数逐项不变。
      if (similarity === 0 && expansions.length > 0 && gate > 0) {
        similarity = Math.min(0.2, Math.round((0.08 + 0.04 * gate) * 100) / 100);
      }
      const extra = opts.ranking?.signal?.(fact);
      byId.set(fact.id, fact);
      candidates.push({
        id: fact.id,
        text: fact.content,
        category: fact.category,
        confidence: fact.confidence,
        lastAccessed: fact.lastAccessed,
        similarity,
        value: effectiveValue(fact, nowMs),
        tagHit,
        exact: extra?.exact ?? tagHit,
        activation: extra?.activation,
        graph: extra?.graph,
        band: extra?.band,
      });
    }
    // 时间基准必须与 effectiveValue 共用 store.now()；否则注入固定时钟的调用方
    //（基准测试/回放/单测）会在时间衰减项上得到不一致的排序。
    const rankOpts: RankOptions = { mode: opts.ranking?.mode, limit, now: nowMs };
    const passthrough: (keyof Pick<RankOptions, "diversity" | "dedupeSimilarity" | "maxPerCategory" | "confidenceWeight" | "freshnessWeight" | "freshnessHalfLifeDays" | "requireQualification" | "includeL3" | "minSimilarity">)[] = [
      "diversity",
      "dedupeSimilarity",
      "maxPerCategory",
      "confidenceWeight",
      "freshnessWeight",
      "freshnessHalfLifeDays",
      "requireQualification",
      "includeL3",
      "minSimilarity",
    ];
    for (const key of passthrough) {
      const value = opts[key];
      if (value !== undefined) (rankOpts as Record<string, unknown>)[key] = value;
    }
    return rankMemory(candidates, rankOpts).map((hit) => ({
      fact: byId.get(hit.id) as MemoryFact,
      score: hit.score,
      reasons: hit.reasons,
    }));
  }

  /** 召回结果格式化为提示词片段（空 = 不注入）。 */
  recallPrompt(query: string, limit = 6, opts: RecallOptions = {}): string {
    return this.recallPromptWithHits(query, limit, opts).text;
  }

  /**
   * 同 recallPrompt，同时返回命中条目、理由与预算元数据。
   * 注入预算（可选）：按排序顺序装配，超出时只截断/省略尾部；至少保证总 token ≤ tokenBudget。
   * 只有确实发生节选且 onDemandHint=true 才附 memory_search 提示，未节选时输出与旧版逐字一致。
   */
  recallPromptWithHits(
    query: string,
    limit = 6,
    opts: RecallOptions = {},
  ): { text: string; hits: RecallHit[]; meta?: RecallPromptMeta } {
    const hits = this.recallDetailed(query, limit, opts);
    if (hits.length === 0) {
      return opts.tokenBudget !== undefined || opts.maxContentChars !== undefined || opts.onDemandHint !== undefined
        ? {
            text: "",
            hits,
            meta: {
              ...(opts.tokenBudget !== undefined ? { budgetTokens: opts.tokenBudget } : {}),
              usedTokens: 0,
              truncated: false,
              totalHits: 0,
              includedHits: 0,
            },
          }
        : { text: "", hits };
    }
    // 读取侧格式（D1 轻量版）：每条带分类 / 时间 / 来源，模型与用户都能判断「这条从哪来」。
    const lineFor = (hit: RecallHit, content: string): string => {
      const fact = hit.fact;
      const day = new Date(fact.timestamp).toISOString().slice(0, 10);
      const source = fact.provenance?.sessionId ? "会话" : fact.provenance?.trust === "web" ? "网页" : "记录";
      return `- [${fact.category}] ${day} · ${source} · ${content}`;
    };
    const scope = opts.workspaceId ? "本工作区" : "过往会话";
    const header = `以下是${scope}的长期记忆（共 ${hits.length} 条，可能过时，按需使用）：`;
    const hint = "（已按预算节选；更多细节请调用 memory_search 按需召回）";
    let truncated = false;
    let contentClipped = false;
    const maxChars = opts.maxContentChars;
    const preClipped: string[] = hits.map(({ fact }) => {
      if (maxChars === undefined || fact.content.length <= maxChars) return fact.content;
      contentClipped = true;
      return maxChars <= 1 ? "…" : `${fact.content.slice(0, maxChars - 1)}…`;
    });
    let selectedHits: RecallHit[];
    let selectedLines: string[];
    let finalText: string;
    if (opts.tokenBudget === undefined) {
      selectedHits = hits;
      selectedLines = hits.map((hit, index) => lineFor(hit, preClipped[index]));
      const fullText = `${header}\n${selectedLines.join("\n")}`;
      // 无 token 预算时（或预算足够容纳）不额外加提示，保持旧版文本。
      truncated = contentClipped;
      finalText = fullText;
      if (contentClipped && opts.onDemandHint) {
        truncated = true;
        finalText = `${fullText}\n${hint}`;
      }
    } else {
      const budget = Math.max(0, Math.floor(opts.tokenBudget));
      if (budget === 0) {
        return {
          text: "",
          hits: [],
          meta: { budgetTokens: 0, usedTokens: 0, truncated: true, totalHits: hits.length, includedHits: 0 },
        };
      }
      const fullLines = hits.map((hit, index) => lineFor(hit, preClipped[index]));
      const fullText = `${header}\n${fullLines.join("\n")}`;
      if (estimateTokenCount(fullText) <= budget) {
        selectedHits = hits;
        selectedLines = fullLines;
        truncated = contentClipped;
        finalText = fullText;
        // 这里 fullText 已含剪裁后的正文；若正文被 maxChars 剪裁且开启 hint，仅在预算允许时附。
        if (contentClipped && opts.onDemandHint) {
          const withHint = `${fullText}\n${hint}`;
          truncated = true;
          if (estimateTokenCount(withHint) <= budget) finalText = withHint;
        }
      } else {
        truncated = true;
        selectedHits = [];
        selectedLines = [];
        const hintCost = opts.onDemandHint ? estimateTokenCount(hint) + 1 : 0;
        const headerCost = estimateTokenCount(header) + 1;
        let remaining = budget - headerCost - hintCost;
        for (let index = 0; index < hits.length; index += 1) {
          const line = fullLines[index];
          const lineCost = estimateTokenCount(line) + 1;
          if (lineCost <= remaining) {
            selectedHits.push(hits[index]);
            selectedLines.push(line);
            remaining -= lineCost;
            continue;
          }
          if (selectedHits.length === 0) {
            // 至少尝试把首条正文截到可容纳；若连前缀都放不下则放弃注入（绝不超预算）。
            const fact = hits[index].fact;
            const content = preClipped[index];
            let lo = 0;
            let hi = content.length;
            let best = -1;
            while (lo <= hi) {
              const mid = Math.floor((lo + hi) / 2);
              const candidate = mid >= content.length ? content : `${content.slice(0, mid)}…`;
              const cost = estimateTokenCount(lineFor(hits[index], candidate)) + 1;
              if (cost <= remaining) {
                best = mid;
                lo = mid + 1;
              } else {
                hi = mid - 1;
              }
            }
            if (best >= 0) {
              const candidate = best >= content.length ? content : `${content.slice(0, best)}…`;
              selectedHits.push(hits[index]);
              selectedLines.push(lineFor(hits[index], candidate));
              contentClipped = true;
            }
          }
          break;
        }
        if (selectedHits.length === 0) {
          return {
            text: "",
            hits: [],
            meta: { budgetTokens: budget, usedTokens: 0, truncated: true, totalHits: hits.length, includedHits: 0 },
          };
        }
        const shouldHint = opts.onDemandHint === true && (selectedHits.length < hits.length || contentClipped);
        // 截断后标题里的条数必须是「实际注入条数」，不能仍宣称全部命中条数。
        // 预算核算沿用 hits.length 的标题（位数只会更多），换成更短的标题不会超预算。
        const outputHeader = selectedHits.length === hits.length ? header : `以下是${scope}的长期记忆（共 ${selectedHits.length} 条，可能过时，按需使用）：`;
        finalText = `${outputHeader}\n${selectedLines.join("\n")}${shouldHint ? `\n${hint}` : ""}`;
        // 防御：浮点/边界误差下再检查一次，超出则去掉提示（提示非关键内容）。
        if (estimateTokenCount(finalText) > budget && shouldHint) {
          finalText = `${outputHeader}\n${selectedLines.join("\n")}`;
        }
      }
    }
    const meta: RecallPromptMeta = {
      ...(opts.tokenBudget !== undefined ? { budgetTokens: Math.max(0, Math.floor(opts.tokenBudget)) } : {}),
      usedTokens: estimateTokenCount(finalText),
      truncated: truncated || selectedHits.length < hits.length,
      totalHits: hits.length,
      includedHits: selectedHits.length,
    };
    return {
      text: finalText,
      hits: selectedHits,
      ...(opts.tokenBudget !== undefined || opts.maxContentChars !== undefined || opts.onDemandHint !== undefined
        ? { meta }
        : {}),
    };
  }

  stats(workspaceId?: string): MemoryStats {
    const inScope = (fact: MemoryFact): boolean =>
      !workspaceId || (fact.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId;
    const all = this.facts.filter(inScope);
    const archived = this.archived.filter(inScope);
    const byCategory: Record<string, number> = {};
    for (const fact of all) byCategory[fact.category] = (byCategory[fact.category] ?? 0) + 1;
    const byWorkspace: Record<string, number> = {};
    for (const fact of this.facts) {
      const ws = fact.workspaceId ?? DEFAULT_WORKSPACE_ID;
      byWorkspace[ws] = (byWorkspace[ws] ?? 0) + 1;
    }
    return {
      total: all.length + archived.length,
      active: all.length,
      archived: archived.length,
      links: all.reduce((sum, f) => sum + f.links.length, 0),
      totalAccess: all.reduce((sum, f) => sum + f.accessCount, 0),
      byCategory,
      crossAgentLinks: all.reduce((sum, f) => sum + (f.crossAgentLinks?.length ?? 0), 0),
      byWorkspace,
      invalidated: this.facts.filter((f) => f.invalidatedAt || f.status !== "active").length,
    };
  }
}

type Partially<T> = { [K in keyof T]?: T[K] };
