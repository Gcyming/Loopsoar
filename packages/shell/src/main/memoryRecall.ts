/**
 * 记忆检索引擎：自动召回、查询扩展缓存、混合检索与可选 LLM 重排。
 * 从 MemoryService 拆出，保持公开 API 与行为不变，仅把检索职责从持久化服务中分离。
 */
import {
  DEFAULT_CANDIDATE_LIMIT,
  GHOST_IDLE_DAYS,
  LruTokenCache,
  MemoryStore,
  activationOf,
  boostQueryWithSkills,
  detectExactHit,
  effectiveValue,
  expandQuery,
  rankMemory,
  retrieveMemory,
  sharedBigrams,
  shouldRecall,
  type MemoryBand,
  type MemoryFact,
  type MemoryRankingMode,
  type MemorySkillRef,
  type RecallOptions,
  type RecallPromptMeta,
  type RetrievalHit,
  type UsageEvent,
} from "loopsoar-core/memory";

const DEFAULT_RECALL_TOKEN_BUDGET = 480;
const DEFAULT_RECALL_MAX_CONTENT_CHARS = 240;
const DEFAULT_RECALL_DIVERSITY = 0.72;
const DEFAULT_RECALL_DEDUPE_SIMILARITY = 0.92;
const DEFAULT_RECALL_MAX_PER_CATEGORY = 3;
const DEFAULT_RECALL_CONFIDENCE_WEIGHT = 0.12;
const DEFAULT_RECALL_FRESHNESS_WEIGHT = 0.18;
const DEFAULT_RECALL_FRESHNESS_HALF_LIFE_DAYS = 30;
const QUERY_EXPANSION_CACHE_CAPACITY = 256;
const RERANK_POOL = 30;

/** 可选 LLM 重排（方案 §3.4）：只给显式搜索用。 */
export type MemoryRecallReranker = (input: {
  query: string;
  candidates: { id: string; content: string; category: string; tags: string[]; score: number }[];
  /** 本次希望得到的最终条数（已按搜索 limit 与配置上限归一）。 */
  limit?: number;
}) => Promise<string[] | null>;

export interface MemoryRecallConfig {
  rankingMode?: () => MemoryRankingMode;
  liveSessionIds?: () => string[];
  rerank?: MemoryRecallReranker;
  recallGate?: boolean;
  recallTokenBudget?: number;
  recallMaxContentChars?: number;
  rerankMaxCandidates?: number;
  rerankMaxCandidateChars?: number;
  recallDiversity?: number;
  recallDedupeSimilarity?: number;
  recallMaxPerCategory?: number;
  recallConfidenceWeight?: number;
  recallFreshnessWeight?: number;
  recallFreshnessHalfLifeDays?: number;
  queryExpansion?: boolean;
  onDemandRecallHint?: boolean;
  skillCatalog?: () => readonly MemorySkillRef[];
}

export interface MemoryRecallDeps {
  store: MemoryStore;
  config: MemoryRecallConfig;
  hashDim: number;
  hashIndex: { get(id: string): Float32Array | null };
  tokenCache: LruTokenCache;
  externalVectors: () => Map<string, Float32Array> | null;
  embedTexts: (texts: string[]) => Promise<Float32Array[] | null>;
  scheduleSave: () => void;
}

export class MemoryRecallEngine {
  private store: MemoryStore;
  private readonly config: MemoryRecallConfig;
  private readonly hashDim: number;
  private readonly hashIndex: { get(id: string): Float32Array | null };
  private readonly tokenCache: LruTokenCache;
  private readonly deps: MemoryRecallDeps;
  private readonly queryExpansionCache = new Map<string, readonly string[]>();
  private queryExpansionHits = 0;
  private queryExpansionMisses = 0;
  private lastRecallBudget: RecallPromptMeta | null = null;
  private lastRecall: { at: number; reasons: Record<string, string[]> } | null = null;
  private neighborCache: { query: string; ids: Set<string> } | null = null;
  private liveSessionIds: (() => string[]) | null = null;
  private reranker: MemoryRecallReranker | null = null;
  private rerankStats: MemoryRecallRerankStats = this.emptyRerankStats();

  constructor(deps: MemoryRecallDeps) {
    this.deps = deps;
    this.store = deps.store;
    this.config = deps.config;
    this.hashDim = deps.hashDim;
    this.hashIndex = deps.hashIndex;
    this.tokenCache = deps.tokenCache;
  }

  /** `relocate` 换库后指向新 store。 */
  setStore(store: MemoryStore): void {
    this.store = store;
  }

  /** 换库时清掉查询级缓存与上次召回诊断，token 缓存由服务侧统一清理。 */
  resetCaches(): void {
    this.queryExpansionCache.clear();
    this.queryExpansionHits = 0;
    this.queryExpansionMisses = 0;
    this.lastRecall = null;
    this.lastRecallBudget = null;
    this.neighborCache = null;
    this.rerankStats = this.emptyRerankStats();
  }

  /** 在线更新召回/重排预算（设置页保存后即时生效，无需重启）。 */
  configure(patch: Partial<MemoryRecallConfig>): void {
    Object.assign(this.config, patch);
  }

  private emptyRerankStats(): MemoryRecallRerankStats {
    return {
      attempts: 0,
      applied: 0,
      fallbacks: 0,
      fallbackReasons: {},
      skippedDisabled: 0,
      skippedNotNeeded: 0,
      skippedCandidateCap: 0,
      totalDurationMs: 0,
      lastDurationMs: 0,
      lastCandidates: 0,
      lastReturned: 0,
      lastLimit: 0,
      lastOutcome: "idle",
    };
  }

  /**
   * 召回提示词片段（供 ChatService 注入 volatile 段）。
   * 门控开启时（默认）：core recallGate 无信号命中 → 返回 ""，即不检索、不注入。
  * 默认 hybrid 模式同时启用排序增强（多样性/去重/分类上限/置信度/时间衰减）；
   * rankingMode() 返回 similarity 时走旧公式，用于零回归对照。
   */
  recallPrompt(text: string, workspaceId?: string): string {
    const mode = this.config.rankingMode?.() ?? "hybrid";
    // similarity 是对照组，必须完整保留旧门控、旧召回参数与旧输出：
    // 不加技能标签、不做查询扩展、不截断正文、不追加按需检索提示。
    if (mode === "similarity") {
      if (this.recallGateEnabled() && !shouldRecall(text).hit) {
        this.lastRecall = { at: Date.now(), reasons: {} };
        this.lastRecallBudget = null;
        return "";
      }
      const result = this.store.recallPromptWithHits(text, 6, workspaceId ? { workspaceId } : {});
      this.rememberRecall(result.hits);
      this.lastRecallBudget = null;
      return result.text;
    }
    const skills = this.skillCatalog();
    const boosted = skills.length > 0 ? boostQueryWithSkills(text, skills) : { query: text, matched: [] };
    // 门控仍以用户原话为主；明确提到技能目录里的技能时放行，便于召回关联的失败经验。
    if (this.recallGateEnabled() && !shouldRecall(text).hit && boosted.matched.length === 0) {
      // 门控未命中 = 本次没有召回：清空上次理由，避免面板把「上次为什么召回」当成这次。
      this.lastRecall = { at: Date.now(), reasons: {} };
      this.lastRecallBudget = null;
      return "";
    }
    const query = boosted.query;
    const expansions = this.expansionsFor(text);
    const baseOpts = this.recallOptionsFor(workspaceId, expansions, false);
    // 每次召回重置邻居缓存：记忆可能在两次同 query 召回之间新增/改链，不能复用上一次的邻居表。
    this.neighborCache = null;
    // 一次召回内共享快照：usage / 存活会话 / 邻居集合都不按 fact 重复计算。
    const context = {
      query,
      usage: this.store.usageSnapshot(),
      live: new Set(this.config.liveSessionIds?.() ?? this.liveSessionIds?.() ?? []),
      neighbors: this.neighborIds(query),
    };
    const result = this.store.recallPromptWithHits(query, 6, {
      ...baseOpts,
      diversity: this.recallDiversity(),
      dedupeSimilarity: this.config.recallDedupeSimilarity ?? DEFAULT_RECALL_DEDUPE_SIMILARITY,
      ...(this.recallMaxPerCategory() > 0 ? { maxPerCategory: this.recallMaxPerCategory() } : {}),
      confidenceWeight: this.config.recallConfidenceWeight ?? DEFAULT_RECALL_CONFIDENCE_WEIGHT,
      freshnessWeight: this.config.recallFreshnessWeight ?? DEFAULT_RECALL_FRESHNESS_WEIGHT,
      freshnessHalfLifeDays: this.config.recallFreshnessHalfLifeDays ?? DEFAULT_RECALL_FRESHNESS_HALF_LIFE_DAYS,
      ranking: { mode, signal: (fact) => this.rankingSignalOf(fact, context) },
    });
    this.rememberRecall(result.hits);
    this.lastRecallBudget = result.meta ?? null;
    return result.text;
  }

  /** 技能目录只读投影；未注入技能系统时返回空数组（行为与旧版一致）。 */
  skillCatalog(): readonly MemorySkillRef[] {
    try {
      return this.config.skillCatalog?.() ?? [];
    } catch {
      return [];
    }
  }

  private recallTokenBudget(): number {
    return Math.max(0, Math.floor(this.config.recallTokenBudget ?? DEFAULT_RECALL_TOKEN_BUDGET));
  }

  private recallDiversity(): number {
    const raw = this.config.recallDiversity ?? DEFAULT_RECALL_DIVERSITY;
    return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : DEFAULT_RECALL_DIVERSITY;
  }

  private recallMaxPerCategory(): number {
    const raw = this.config.recallMaxPerCategory ?? DEFAULT_RECALL_MAX_PER_CATEGORY;
    return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : DEFAULT_RECALL_MAX_PER_CATEGORY;
  }

  private recallOptionsFor(
    workspaceId: string | undefined,
    expansions: readonly string[],
    enhanced: boolean,
  ): RecallOptions {
    return {
      ...(workspaceId ? { workspaceId } : {}),
      expansions,
      tokenBudget: this.recallTokenBudget(),
      maxContentChars: Math.max(1, Math.floor(this.config.recallMaxContentChars ?? DEFAULT_RECALL_MAX_CONTENT_CHARS)),
      onDemandHint: this.config.onDemandRecallHint !== false,
      ...(enhanced
        ? {
            diversity: this.recallDiversity(),
            dedupeSimilarity: this.config.recallDedupeSimilarity ?? DEFAULT_RECALL_DEDUPE_SIMILARITY,
            ...(this.recallMaxPerCategory() > 0 ? { maxPerCategory: this.recallMaxPerCategory() } : {}),
            confidenceWeight: this.config.recallConfidenceWeight ?? DEFAULT_RECALL_CONFIDENCE_WEIGHT,
            freshnessWeight: this.config.recallFreshnessWeight ?? DEFAULT_RECALL_FRESHNESS_WEIGHT,
            freshnessHalfLifeDays: this.config.recallFreshnessHalfLifeDays ?? DEFAULT_RECALL_FRESHNESS_HALF_LIFE_DAYS,
          }
        : {}),
    };
  }

  /**
   * 查询扩展 + 每查询缓存（LRU）。同一 query 在一次门控/召回/显式搜索/重试间复用，
   * 上限 256 避免长会话不同查询无限占内存；显式关闭 queryExpansion 时不做扩展。
   */
  private expansionsFor(query: string): readonly string[] {
    if (this.config.queryExpansion === false) return [];
    const key = query.trim();
    if (!key) return [];
    const cached = this.queryExpansionCache.get(key);
    if (cached) {
      this.queryExpansionHits += 1;
      this.queryExpansionCache.delete(key);
      this.queryExpansionCache.set(key, cached);
      return cached;
    }
    this.queryExpansionMisses += 1;
    const expanded = expandQuery(query);
    this.queryExpansionCache.set(key, expanded);
    while (this.queryExpansionCache.size > QUERY_EXPANSION_CACHE_CAPACITY) {
      const oldest = this.queryExpansionCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.queryExpansionCache.delete(oldest);
    }
    return expanded;
  }

  /** 查询扩展/token 缓存的可观测诊断（测试与性能排查；不暴露内部对象）。 */
  retrievalCacheStats(): {
    tokenCacheSize: number;
    queryExpansionEntries: number;
    queryExpansionHits: number;
    queryExpansionMisses: number;
    rerank: MemoryRecallRerankStats;
  } {
    return {
      tokenCacheSize: this.tokenCache.size,
      queryExpansionEntries: this.queryExpansionCache.size,
      queryExpansionHits: this.queryExpansionHits,
      queryExpansionMisses: this.queryExpansionMisses,
      rerank: this.rerankDiagnostics(),
    };
  }

  /** 重排调用次数、实际生效/回退原因、耗时与输入规模（不暴露提示词和模型输出）。 */
  rerankDiagnostics(): MemoryRecallRerankStats {
    return {
      ...this.rerankStats,
      enabled: Boolean(this.reranker ?? this.config.rerank),
      fallbackReasons: { ...this.rerankStats.fallbackReasons },
    };
  }

  /** 最近一次自动召回的 token 预算/节选元数据；未启用预算或被门控挡住时为 null。 */
  lastRecallMeta(): RecallPromptMeta | null {
    return this.lastRecallBudget ? { ...this.lastRecallBudget } : null;
  }

  /** 缓存「最近一次自动召回」的命中理由（Fact id → reasons），供设置·记忆面板解释。 */
  private rememberRecall(hits: readonly { fact: MemoryFact; reasons: string[] }[]): void {
    const reasons: Record<string, string[]> = {};
    for (const hit of hits) reasons[hit.fact.id] = [...hit.reasons];
    this.lastRecall = { at: Date.now(), reasons };
  }

  /** 最近一次自动召回的理由快照（空对象 = 上次召回过但无命中/被门控挡住）。 */
  lastRecallReasons(): { at: number; reasons: Record<string, string[]> } | null {
    return this.lastRecall;
  }

  /**
   * 召回排序信号（方案 P1）：ACT-R 激活值 + 1 跳图邻居 + 层级。
   * 邻居只来自「词法命中」的事实（不递归扩散），避免把整张图塞进候选；
   * L3（90 天未用且无存活会话）默认被 ranker 排除，exact 命中才放行。
   */
  private rankingSignalOf(
    fact: MemoryFact,
    context: { query: string; usage: Record<string, UsageEvent[]>; live: Set<string>; neighbors: Set<string> },
  ): { activation: number; graph: number; band: MemoryBand; exact: boolean } {
    const now = Date.now();
    const activation = activationOf(`fact:${fact.id}`, fact.lastAccessed, fact.importance, now, context.usage);
    const sessionId = fact.provenance?.sessionId;
    let band: MemoryBand;
    if (sessionId && context.live.has(sessionId)) band = "L1";
    else {
      const idleDays = Math.max(0, (now - fact.lastAccessed) / 86_400_000);
      band = idleDays > GHOST_IDLE_DAYS ? "L3" : "L2";
    }
    const graph = context.neighbors.has(fact.id) ? 1 : 0;
    return { activation, graph, band, exact: detectExactHit(context.query, fact.content, fact.tags) };
  }

  /** 词法命中的事实 → 1 跳邻居集合（links + backlinks），缓存一次召回内多次调用。 */
  private neighborIds(query: string): Set<string> {
    if (this.neighborCache && this.neighborCache.query === query) return this.neighborCache.ids;
    const facts = this.store.list({});
    const seeds = new Set<string>();
    for (const fact of facts) {
      const tagHit = fact.tags.some((tag) => query.includes(tag));
      if (!tagHit && sharedBigrams(query, fact.content) === 0) continue;
      seeds.add(fact.id);
    }
    const ids = new Set<string>();
    for (const fact of facts) {
      if (!seeds.has(fact.id)) continue;
      for (const id of fact.links) ids.add(id);
      for (const id of fact.backlinks) ids.add(id);
    }
    ids.delete("");
    this.neighborCache = { query, ids };
    return ids;
  }

  /** 壳层在会话存储就绪后注入存活会话（L1 判定）；未注入时按 provenance 判 L1。 */
  setLiveSessionProvider(provider: () => string[]): void {
    this.liveSessionIds = provider;
  }

  /** 注入/替换 LLM 重排器（壳层在模型可用时装配；缺省 = 不重排）。 */
  setReranker(reranker: MemoryRecallReranker | null): void {
    this.reranker = reranker;
  }

  /** 召回门控是否生效（默认开启；显式 recallGate:false 才关闭，便于测试/兼容对照）。 */
  private recallGateEnabled(): boolean {
    return this.config.recallGate !== false;
  }

  /**
   * 显式检索（memory_search 工具用）：不走召回门控——模型/用户明确要求搜索时应当拿到结果。
   * 四阶段检索：门控（显式搜索跳过）→ BM25 候选 → hash 向量重排 → 阈值 + limit。
   * 保持同步签名（工具执行链路不变）；需要真实语义向量时用 searchAsync()。
   */
  search(query: string, limit = 6, workspaceId?: string): { fact: MemoryFact; score: number }[] {
    const safeLimit = this.clampLimit(limit);
    const facts = this.store.list(workspaceId ? { workspaceId } : {});
    if (facts.length === 0) return [];
    const skills = this.skillCatalog();
    const effectiveQuery = skills.length > 0 ? boostQueryWithSkills(query, skills).query : query;
    const expansions = this.expansionsFor(query);
    // 候选仍由四阶段检索（BM25 → 向量）产生；排序统一交给 ranker（方案 P1：显式搜索共用 ranker）。
    const hits = retrieveMemory({
      query: effectiveQuery,
      expansions,
      docs: facts,
      vectors: (id) => this.hashIndex.get(id),
      vectorDim: this.hashDim,
      limit: DEFAULT_CANDIDATE_LIMIT,
      minScore: -1, // 候选阶段不做阈值，阈值/排序由 ranker 统一处理
      tokenCache: this.tokenCache,
    });
    return this.rankExplicit(effectiveQuery, facts, hits, safeLimit);
  }

  /**
   * 显式搜索排序（方案 P1）：候选沿用 BM25+向量，排序走同一个 rankMemory。
   * 与自动召回的区别：关闭资格门槛（用户主动搜索允许弱相关）、放行 L3（rehydrate 后参与）、top-k 更大。
   */
  private rankExplicit(
    query: string,
    facts: readonly MemoryFact[],
    hits: readonly RetrievalHit[],
    limit: number,
    opts: { touch?: boolean } = {},
  ): { fact: MemoryFact; score: number }[] {
    const byId = new Map(facts.map((fact) => [fact.id, fact]));
    const now = Date.now();
    this.neighborCache = null;
    const context = {
      query,
      usage: this.store.usageSnapshot(),
      live: new Set(this.config.liveSessionIds?.() ?? this.liveSessionIds?.() ?? []),
      neighbors: this.neighborIds(query),
    };
    const candidates = [];
    for (const hit of hits) {
      const fact = byId.get(hit.id);
      if (!fact) continue;
      const signal = this.rankingSignalOf(fact, context);
      candidates.push({
        id: fact.id,
        // 关键词 + 向量合成相似度（保留语义重排信号，钳到 0..1）
        similarity: Math.max(0, Math.min(1, hit.keywordScore + 0.5 * Math.max(0, hit.vectorScore))),
        value: effectiveValue(fact, now),
        text: fact.content,
        category: fact.category,
        confidence: fact.confidence,
        lastAccessed: fact.lastAccessed,
        tagHit: fact.tags.some((tag) => query.includes(tag)),
        exact: signal.exact,
        activation: signal.activation,
        graph: signal.graph,
        band: signal.band,
      });
    }
    const ranked = rankMemory(candidates, {
      mode: this.config.rankingMode?.() ?? "hybrid",
      limit,
      minScore: 0.02,
      requireQualification: false,
      includeL3: true,
    });
    const mapped = ranked.map((hit) => ({ fact: byId.get(hit.id) as MemoryFact, score: hit.score }));
    // D3：显式检索命中才算一次使用（自动注入不算，避免富者愈富）。
    // 重排池阶段传 touch:false，最终结果由调用方统一 touch，避免给未展示的候选虚增使用次数。
    if (opts.touch !== false && mapped.length > 0) {
      this.store.touch(mapped.map((hit) => hit.fact.id));
      this.deps.scheduleSave();
    }
    return mapped;
  }

  /**
   * 混合检索（异步，真实 embedding 优先）：外部向量可用时用 BGE-M3 语义向量重排；
   * 外部向量/embed 不可用或失败 → 自动回退 search() 的 hash 混合检索（不抛错）。
   */
  async searchAsync(query: string, limit = 6, workspaceId?: string): Promise<{ fact: MemoryFact; score: number }[]> {
    const safeLimit = this.clampLimit(limit);
    const facts = this.store.list(workspaceId ? { workspaceId } : {});
    if (facts.length === 0) return [];
    const skills = this.skillCatalog();
    const effectiveQuery = skills.length > 0 ? boostQueryWithSkills(query, skills).query : query;
    const expansions = this.expansionsFor(query);
    let hits: RetrievalHit[] = [];
    let usedExternal = false;
    if (this.deps.externalVectors()) {
      try {
        // 向量查询用用户原话（不混技能标签/扩展词）；关键词阶段再用增强查询。
        const queryVectors = await this.deps.embedTexts([query]);
        if (queryVectors && queryVectors.length === 1) {
          hits = retrieveMemory({
            query: effectiveQuery,
            expansions,
            docs: facts,
            vectors: (id) => this.deps.externalVectors()?.get(id) ?? null,
            queryVector: queryVectors[0],
            limit: DEFAULT_CANDIDATE_LIMIT,
            minScore: -1,
            tokenCache: this.tokenCache,
          });
          usedExternal = true;
        }
      } catch {
        // 外部向量失败 → 下面走 hash 候选（不抛错）
      }
    }
    if (!usedExternal) {
      hits = retrieveMemory({
        query: effectiveQuery,
        expansions,
        docs: facts,
        vectors: (id) => this.hashIndex.get(id),
        vectorDim: this.hashDim,
        limit: DEFAULT_CANDIDATE_LIMIT,
        minScore: -1,
        tokenCache: this.tokenCache,
      });
    }
    // 显式搜索先取一个较大的池（供 LLM 重排），最终按 safeLimit 截断。
    const poolLimit = Math.max(safeLimit, Math.min(RERANK_POOL, DEFAULT_CANDIDATE_LIMIT));
    const pool = this.rankExplicit(effectiveQuery, facts, hits, poolLimit, { touch: false });
    const final = await this.applyRerank(query, pool, safeLimit);
    if (final.length > 0) {
      this.store.touch(final.map((hit) => hit.fact.id));
      this.deps.scheduleSave();
    }
    return final;
  }

  private positiveInt(value: number | undefined, fallback: number, max: number): number {
    if (value === undefined || !Number.isFinite(value)) return fallback;
    return Math.max(1, Math.min(max, Math.floor(value)));
  }

  /**
   * LLM 重排（方案 §3.4）：候选数 > limit 且注入了重排器才调用；失败/空/超时回退原顺序。
   * 送给模型的候选数和单条长度有硬上限；要求模型选的条数跟随本次 limit（最高 20），
   * 不再出现「搜索要 20 条、重排器却只肯给 6/16 条」的口径不一致。
   */
  private async applyRerank(
    query: string,
    pool: { fact: MemoryFact; score: number }[],
    limit: number,
  ): Promise<{ fact: MemoryFact; score: number }[]> {
    const base = pool.slice(0, limit);
    const reranker = this.reranker ?? this.config.rerank;
    if (pool.length <= limit) {
      this.rerankStats.skippedNotNeeded += 1;
      return base;
    }
    if (!reranker) {
      this.rerankStats.skippedDisabled += 1;
      return base;
    }
    const maxCandidates = this.positiveInt(this.config.rerankMaxCandidates, RERANK_POOL, RERANK_POOL);
    const maxCandidateChars = this.positiveInt(this.config.rerankMaxCandidateChars, 400, 8_000);
    const view = pool.slice(0, maxCandidates);
    if (view.length <= limit) {
      this.rerankStats.skippedCandidateCap += 1;
      return base;
    }
    this.rerankStats.attempts += 1;
    this.rerankStats.lastLimit = limit;
    this.rerankStats.lastCandidates = view.length;
    const startedAt = Date.now();
    try {
      const ids = await reranker({
        query,
        limit,
        candidates: view.map((hit) => ({
          id: hit.fact.id,
          content: hit.fact.content.slice(0, maxCandidateChars),
          category: hit.fact.category,
          tags: [...hit.fact.tags],
          score: hit.score,
        })),
      });
      const elapsed = Date.now() - startedAt;
      if (!ids || ids.length === 0) {
        this.recordRerankFallback(this.rerankerOutcome(reranker, "empty"), elapsed, 0);
        return base;
      }
      const byId = new Map(pool.map((hit) => [hit.fact.id, hit]));
      const ordered: { fact: MemoryFact; score: number }[] = [];
      for (const id of ids) {
        if (ordered.length >= limit) break;
        const hit = byId.get(id);
        if (hit) {
          ordered.push(hit);
          byId.delete(id);
        }
      }
      if (ordered.length === 0) {
        this.recordRerankFallback("invalid-ids", elapsed, 0);
        return base;
      }
      for (const hit of byId.values()) ordered.push(hit);
      const result = ordered.slice(0, limit);
      this.rerankStats.applied += 1;
      this.rerankStats.totalDurationMs += elapsed;
      this.rerankStats.lastDurationMs = elapsed;
      this.rerankStats.lastReturned = result.length;
      this.rerankStats.lastOutcome = "success";
      return result;
    } catch (error) {
      const reason = error instanceof Error && error.name === "AbortError" ? "timeout" : "error";
      this.recordRerankFallback(reason, Date.now() - startedAt, 0);
      return base;
    }
  }

  private rerankerOutcome(reranker: MemoryRecallReranker, fallback: string): string {
    try {
      const outcome = (reranker as { diagnostics?: () => { lastOutcome?: string } }).diagnostics?.().lastOutcome;
      return outcome && outcome !== "idle" ? outcome : fallback;
    } catch {
      return fallback;
    }
  }

  private recordRerankFallback(reason: string, elapsed: number, returned: number): void {
    this.rerankStats.fallbacks += 1;
    this.rerankStats.fallbackReasons[reason] = (this.rerankStats.fallbackReasons[reason] ?? 0) + 1;
    this.rerankStats.totalDurationMs += elapsed;
    this.rerankStats.lastDurationMs = elapsed;
    this.rerankStats.lastReturned = returned;
    this.rerankStats.lastOutcome = reason;
  }

  /**
   * 召回门控诊断：返回 shouldRecall 命中的信号列表（空数组 = 无信号、不会自动召回）。
   * 为什么暴露：日志/测试需要判断「这次没召回是没信号还是库里没有」，否则难排查。
   */
  recallSignals(query: string, lastTaskType?: string): string[] {
    return shouldRecall(query, lastTaskType).signals;
  }

  private clampLimit(limit: number): number {
    const raw = Number.isFinite(limit) ? Math.floor(limit) : 6;
    return Math.max(1, Math.min(20, raw));
  }
}

export interface MemoryRecallRerankStats {
  /** 当前是否注入了重排器（供诊断，不是历史调用计数）。 */
  enabled?: boolean;
  attempts: number;
  applied: number;
  fallbacks: number;
  fallbackReasons: Record<string, number>;
  skippedDisabled: number;
  skippedNotNeeded: number;
  skippedCandidateCap: number;
  totalDurationMs: number;
  lastDurationMs: number;
  lastCandidates: number;
  lastReturned: number;
  lastLimit: number;
  lastOutcome: string;
}
