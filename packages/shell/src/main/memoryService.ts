/**
 * 记忆服务（壳层）：持久化 JSON + 五个门的写入治理 + 召回注入 + 混合检索（ADR-0007 W5）。
 * 存储位置可配置（设置 · 存储 · 记忆库路径），默认 <dataDir>/memory/memory.json。
 *
 * 向量能力（ADR-0007 裁决后的默认方案）：
 *   · 默认 = 纯 TS：FlatVectorIndex + 确定性 hash embedding（零原生依赖，离线可用）；
 *   · 可选 = sqlite-vec（better-sqlite3+sqlite-vec 原生索引，vectorBackend: "sqlite-vec"）：
 *     原生模块缺失 / Electron ABI 不匹配 / 加载失败 → 自动降级 flat，绝不抛；
 *   · 若注入了 embed（或平台 platform.embed = llama-server BGE-M3 127.0.0.1:8991 可用），
 *     load/写入后维护外部向量索引，searchAsync() 走真实语义检索；任何失败自动降级 hash，
 *     绝不让记忆检索因为本地模型没起来而不可用（fail-open 到可用的词法检索）。
 *   · 默认 flat 的裁决依据：docs/research/memory-bench-ADR-0007.md §8（10 万条实测 sqlite-vec 无优势，
 *     且原生依赖带来 Electron ABI 重建/打包复杂度；小容量（≤2000）flat 更快更稳）。
 */
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_EMBED_DIM,
  MemoryStore,
  extractMemoryCandidates,
  factToMarkdown,
  hashEmbedding,
  INDEX_SHARDS,
  markdownToFact,
  memoryFileName,
  parseShard,
  renderMemoryMarkdown,
  renderVaultIndex,
  LruTokenCache,
  annotateFailureCandidate,
  type MemorySkillRef,
  type ToolFailureEvidence,
  serializeShard,
  shardFileName,
  shardOf,
  type IndexEntry,
  type MemoryCandidate,
  type MemoryFact,
  type MemoryRankingMode,
  type UsageEvent,
} from "loopsoar-core/memory";
import type { LoopsoarPlatform } from "loopsoar-core/platform";
import { resolveVectorBackend, type VectorBackend, type VectorBackendKind } from "./sqliteVectorBackend.js";
import { MemoryRecallEngine } from "./memoryRecall.js";
import {
  DEFAULT_EMBED_TIMEOUT_MS,
  SIDECAR_VERSION,
  TOKEN_CACHE_CAPACITY,
  atomicTempPath,
  hashText,
  normalizeExternalVectors,
  resolvePlatformEmbedder,
  stableFact,
  withTimeout,
} from "./memoryServiceSupport.js";

/** 外部 embedding 注入签名（与 llama-server /v1/embeddings 同构；失败必须 throw，由服务降级）。 */
export type MemoryEmbedder = (texts: string[]) => Promise<number[][]>;

export type MemoryRerankOutcome =
  | "idle"
  | "no-model"
  | "no-candidates"
  | "success"
  | "empty"
  | "invalid"
  | "timeout"
  | "error";

/** 重排适配器自身的成本/结果计数；由 MemoryService.rerankDiagnostics() 暴露。 */
export interface MemoryRerankerDiagnostics {
  policy: { timeoutMs: number; maxCandidates: number; maxCandidateChars: number; maxOutputTokens: number; maxIds: number };
  calls: number;
  requests: number;
  succeeded: number;
  skippedNoModel: number;
  skippedEmptyInput: number;
  emptyResponses: number;
  invalidResponses: number;
  timeouts: number;
  errors: number;
  sentCandidates: number;
  inputChars: number;
  returnedIds: number;
  totalDurationMs: number;
  lastDurationMs: number;
  lastOutcome: MemoryRerankOutcome;
  lastError?: string;
}

/**
 * 可选 LLM 重排（方案 §3.4）：只给显式搜索用。
 * 返回候选 id 的优先顺序；null/空/抛错/超时 → 调用方回退 ranker 的顺序（绝不阻断检索）。
 * limit 是调用方本次请求的 top-k，不再由适配器硬编码为 6/16。
 */
export type MemoryReranker = ((input: {
  query: string;
  candidates: { id: string; content: string; category: string; tags: string[]; score: number }[];
  limit?: number;
}) => Promise<string[] | null>) & {
  diagnostics?: () => MemoryRerankerDiagnostics;
  resetDiagnostics?: () => void;
};

/** 当前向量空间：hash=纯 TS 词法向量；external=外部模型（BGE-M3 等）真实语义向量。 */
export type MemoryEmbeddingMode = "hash" | "external";

export interface MemoryServiceOptions {
  platform: LoopsoarPlatform;
  filePath: string;
  capacity?: number;
  /**
   * 召回门控开关（默认 true = 开启）。
   * 开启时：recallPrompt 只在 core recallGate 的廉价信号命中（上次/这个/引号/路径/专有名词…）才检索，
   * 未命中返回 ""（不把无关记忆注入上下文，省 token 也防误导）；显式工具 memory_search 不受此门控。
   * 设为 false 时总是检索，用于兼容旧行为或做「有/无门控」对照测试。
   */
  recallGate?: boolean;
  /** 外部 embedding（缺省自动尝试 platform.embed；都不可用/失败 → hash embedding 降级）。 */
  embed?: MemoryEmbedder;
  /** hash embedding 维度（默认 256，与 core vector 默认一致）。 */
  vectorDim?: number;
  /** 外部 embedding 刷新超时（默认 3000ms；超时降级 hash，避免启动被本地模型拖死）。 */
  embedTimeoutMs?: number;
  /** 默认 agent 归属（多 Agent 第 5 闸跨 agent 指针；默认 "loopsoar"）。 */
  agentId?: string;
  /**
   * 向量索引后端（ADR-0007 F8 收口）：
   *   · "flat"（默认）= 纯 TS FlatVectorIndex，零原生依赖、启动零开销；
   *   · "sqlite-vec" = better-sqlite3 + sqlite-vec 原生索引；模块缺失 / Electron ABI 不匹配 /
   *     加载失败时自动降级 flat（绝不抛，vectorStats().backendNote 记录原因）。
   * 默认 flat 的原因见 docs/research/memory-bench-ADR-0007.md §8（10 万条实测 sqlite-vec 无优势）。
   */
  vectorBackend?: VectorBackendKind;
  /** 后端工厂覆盖（测试/高级用法）：返回 null 表示不可用 → 自动降级 flat。 */
  vectorBackendFactory?: (dimension: number) => VectorBackend | null;
  /**
   * 自动召回排序模式（记忆召回方案 P1）：默认 hybrid（相似度做资格 + 激活/图先验），
   * similarity = 旧行为零回归，distance = 模糊指代场景显式开启。
   */
  rankingMode?: () => MemoryRankingMode;
  /** 存活会话 id（L1/L2/L3 判定）：会话存储就绪后由壳层注入；缺省时按 provenance 判 L1。 */
  liveSessionIds?: () => string[];
  /** 可选 LLM 重排（显式搜索，候选 > limit 时触发）；缺省 = 不重排。 */
  rerank?: MemoryReranker;
  /**
   * 自动召回注入预算（token 估算，含标题）：默认 480。
   * 超出时按排序顺序保留高分条目、截断/省略尾部，并可附 memory_search 按需召回提示。
   */
  recallTokenBudget?: number;
  /** 自动召回单条正文最多字符数（默认 240；超出截断并附省略号）。 */
  recallMaxContentChars?: number;
  /** 单条记忆合并后的最大字符数（默认 5000）；超出保留为两条，不再截断正文。 */
  mergeMaxChars?: number;
  /** 显式搜索送给重排器的候选上限（默认 30）。 */
  rerankMaxCandidates?: number;
  /** 送给重排器的单条候选最大字符数（默认 400），控制提示词成本。 */
  rerankMaxCandidateChars?: number;
  /** MMR 多样性系数（0..1，默认 0.72；1=关闭 MMR 只按分数）。 */
  recallDiversity?: number;
  /** 自动召回近似去重阈值（默认 0.92）；相似度达到阈值的后续条目被丢弃。 */
  recallDedupeSimilarity?: number;
  /** 每个 category 在自动召回中最多条数（默认 3；0=不限）。 */
  recallMaxPerCategory?: number;
  /** 置信度权重（0..1，默认 0.12；0=关闭）。 */
  recallConfidenceWeight?: number;
  /** 时间衰减（新近度）权重（0..1，默认 0.18；0=关闭）。 */
  recallFreshnessWeight?: number;
  /** 时间衰减半衰期（天，默认 30）。 */
  recallFreshnessHalfLifeDays?: number;
  /** 查询扩展开关（默认 true）：离线同义词扩展，显式搜索和自动召回共用。 */
  queryExpansion?: boolean;
  /** 预算节选时附「按需 memory_search」提示（默认 true；未节选不附）。 */
  onDemandRecallHint?: boolean;
  /**
   * 技能目录只读投影（可选；真实装配可传 () => skills.list()）。
   * 用于：失败证据自动打 `skill:<id>` 标签；查询命中技能时追加标签增强召回。
   */
  skillCatalog?: () => readonly MemorySkillRef[];
}

/** 向量诊断信息（设置·诊断/基准报告/测试用）。 */
export interface MemoryVectorStats {
  mode: MemoryEmbeddingMode;
  /** 配置请求的后端（flat / sqlite-vec）。 */
  requestedBackend: VectorBackendKind;
  /** 实际生效的后端（请求 sqlite-vec 但不可用时会降级为 flat）。 */
  backend: VectorBackendKind;
  /** 降级/初始化说明（正常为 undefined）。 */
  backendNote?: string;
  hashDimension: number;
  hashIndexSize: number;
  hashIndexBytes: number;
  externalDimension: number;
  externalIndexSize: number;
}

let tempFileSeq = 0;

interface RuntimeEntry {
  accessCount: number;
  lastAccessed: number;
  confidence: number;
}

interface Sidecar {
  version: number;
  runtime: Record<string, RuntimeEntry>;
  usage: Record<string, UsageEvent[]>;
}

export class MemoryService {
  private store: MemoryStore;
  private loaded = false;
  private readonly hashDim: number;
  private hashIndex: VectorBackend;
  private readonly backendRequested: VectorBackendKind;
  private readonly backendNote?: string;
  private externalVectors: Map<string, Float32Array> | null = null;
  private externalDim = 0;
  /** 外部 embedding 已确认不可用（连接失败/维度非法）→ 本进程内不再重试，避免每次写入都付探测成本。 */
  private externalDisabled = false;
  private readonly embedFn: MemoryEmbedder | null;
  private readonly embedTimeoutMs: number;
  /** 使用事件写入很频繁：合并成一次落盘，避免每次工具调用都写文件。 */
  private saveTimer: NodeJS.Timeout | null = null;
  /** vault 内容指纹（id → 路径 + hash）：save 只写变化的那几个文件。 */
  private lastWritten = new Map<string, string>();
  private lastIndexHash = "";
  /** 上次写出的 sidecar 内容哈希：只有运行时遥测或条目变化才重写整份文件。 */
  private lastSidecarHash = "";
  /** vault 内容索引（id → 路径 + 内容哈希 + 解析结果）：可丢弃缓存，md 才是真相。 */
  private indexEntries = new Map<string, IndexEntry>();
  /** 本次改动过的分片：只重写这些文件。 */
  private touchedShards = new Set<number>();
  /** 后台核对（索引快路径）：启动后与磁盘逐文件对哈希。 */
  private reconcilePromise: Promise<void> | null = null;
  /** vault 监听：外部编辑（Obsidian 等）实时同步，不必重启。 */
  private watchers: fs.FSWatcher[] = [];
  private watcherTimer: NodeJS.Timeout | null = null;
  private pendingPaths = new Set<string>();
  /** BM25 token 缓存：跨查询复用不变记忆的分词结果（按内容+标签指纹校验；带上限 LRU）。 */
  private readonly tokenCache = new LruTokenCache(TOKEN_CACHE_CAPACITY);
  /** 检索引擎：召回排序、查询扩展缓存与显式混合检索。 */
  private readonly recall: MemoryRecallEngine;
  /** 写盘/索引刷盘的串行队列：避免并发 save 交错覆盖与共享 .tmp 冲突。 */
  private saveChain: Promise<void> = Promise.resolve();
  /** 还在排队、尚未开始的那一趟保存：期间到达的 save 都并进这一趟。 */
  private pendingSave: Promise<void> | null = null;
  private indexFlushChain: Promise<void> = Promise.resolve();
  /** 监听代次：stopWatcher/relocate 后使旧的 watcher timer/in-flight flush 失效。 */
  private watchEpoch = 0;
  private disposed = false;

  constructor(private opts: MemoryServiceOptions) {
    this.store = new MemoryStore({ capacity: opts.capacity, agentId: opts.agentId, mergeMaxChars: opts.mergeMaxChars });
    this.hashDim = Number.isInteger(opts.vectorDim) && (opts.vectorDim as number) > 0 ? (opts.vectorDim as number) : DEFAULT_EMBED_DIM;
    const resolved = resolveVectorBackend({
      requested: opts.vectorBackend,
      dimension: this.hashDim,
      capacity: 64,
      factory: opts.vectorBackendFactory,
    });
    this.hashIndex = resolved.backend;
    this.backendRequested = resolved.requested;
    this.backendNote = resolved.note;
    this.embedFn = opts.embed ?? resolvePlatformEmbedder(opts.platform);
    this.embedTimeoutMs = opts.embedTimeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS;
    this.recall = new MemoryRecallEngine({
      store: this.store,
      config: opts,
      hashDim: this.hashDim,
      hashIndex: this.hashIndex,
      tokenCache: this.tokenCache,
      externalVectors: () => this.externalVectors,
      embedTexts: (texts) => this.embedTexts(texts),
      scheduleSave: () => this.scheduleSave(),
    });
  }

  get filePath(): string {
    return this.opts.filePath;
  }

  /** 切换存储路径（设置里改了记忆库位置后调用）：先保存旧库，再指向新库并加载。 */
  async relocate(filePath: string): Promise<void> {
    this.stopWatcher();
    this.watchEpoch += 1;
    if (this.reconcilePromise) await this.reconcilePromise;
    // 等旧库的索引刷盘/保存队列落定后再切路径，避免旧路径的异步写串到新库。
    await this.indexFlushChain.catch(() => undefined);
    await this.saveChain.catch(() => undefined);
    await this.save();
    this.opts = { ...this.opts, filePath };
    this.lastWritten = new Map();
    this.lastIndexHash = "";
    this.lastSidecarHash = "";
    this.indexEntries = new Map();
    this.touchedShards = new Set();
    this.tokenCache.clear();
    this.recall.resetCaches();
    this.store = new MemoryStore({ capacity: this.opts.capacity, agentId: this.opts.agentId, mergeMaxChars: this.opts.mergeMaxChars });
    this.recall.setStore(this.store);
    this.loaded = false;
    // 换库时重新给本地模型一次机会（可能刚启动）
    this.externalDisabled = false;
    this.externalVectors = null;
    this.externalDim = 0;
    await this.load();
  }

  /** vault 根目录：<记忆目录>/vault，一条记忆一个 md（Obsidian 可直接打开）。 */
  get vaultPath(): string {
    return path.join(path.dirname(this.opts.filePath), "vault");
  }

  private get sidecarPath(): string {
    return path.join(path.dirname(this.opts.filePath), "usage.json");
  }

  /** 索引目录：vault/.loopsoar/index（点目录，Obsidian 默认不展示）。 */
  private get indexDir(): string {
    return path.join(this.vaultPath, ".loopsoar", "index");
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const factsDir = path.join(this.vaultPath, "facts");
    const archiveDir = path.join(this.vaultPath, "archive");
    const legacyPath = this.opts.filePath;
    const legacyExists =
      (await this.opts.platform.fs.exists(legacyPath)) || (await this.opts.platform.fs.exists(`${legacyPath}.bak`));

    await this.loadIndex();
    let fromIndex = false;
    if (this.hasVaultNotes(factsDir, archiveDir)) {
      // 有索引 → 先用索引秒开，再后台逐文件核对；无索引（首次/损坏）→ 全量解析。
      const loaded =
        this.indexEntries.size > 0 ? this.loadFromIndex() : await this.readVaultIndexed(factsDir, archiveDir);
      const sidecar = await this.readSidecar();
      this.applyRuntime(loaded.facts, loaded.archived, sidecar.runtime);
      this.store.restore({ facts: loaded.facts, archived: loaded.archived, usage: sidecar.usage });
      // 索引快路径已知每个文件的内容哈希：直接复用，避免把 10k 条记忆重新序列化+哈希一遍
      this.lastWritten = loaded.fromIndex
        ? loaded.lastWritten
        : this.fingerprint(loaded.facts, loaded.archived, loaded.paths);
      if (!loaded.fromIndex) await this.persistIndex(loaded.facts, loaded.archived, loaded.written);
      console.warn(`[Loopsoar] 记忆仓库：${this.vaultPath}（${loaded.facts.length} 活跃 / ${loaded.archived.length} 归档）`);
      fromIndex = loaded.fromIndex;
    } else if (legacyExists) {
      // 一次性迁移：旧 JSON（含 .bak 兜底）→ Markdown 仓库；原文件改名 .migrated 以便回滚。
      const parsed = await this.readLegacyJson(legacyPath);
      this.store.restore(parsed);
      console.warn(`[Loopsoar] 记忆已迁移到 Markdown 仓库：${this.vaultPath}`);
      await this.save();
      try {
        if (await this.opts.platform.fs.exists(legacyPath)) fs.renameSync(legacyPath, `${legacyPath}.migrated`);
      } catch {
        // 改名失败不影响使用：vault 已存在，下次加载优先 vault
      }
    } else {
      this.store.restore({});
    }
    // E-M1：长期未用的 episode 降级为 ghost（失真层），随启动做一次维护。
    if (this.store.demoteGhosts().length > 0) await this.save();
    // 索引在 load 后立即维护：hash 索引同步重建（毫秒级）；外部向量尽力而为（超时/失败降级 hash）
    await this.rebuildVectorIndex();
    this.loaded = true;
    this.startWatcher();
    // 先把索引状态服务起来，再后台逐文件核对（外部编辑/删除会在核对后生效）
    if (fromIndex) this.reconcilePromise = this.reconcileAll();
  }

  /** 后台核对是否仍在进行（设置页展示「核对中」，让最终一致窗口可见）。 */
  get reconciling(): boolean {
    return this.reconcilePromise !== null;
  }

  /** 测试/退出用：等待后台核对完成。 */
  async whenSettled(): Promise<void> {
    if (this.reconcilePromise) await this.reconcilePromise;
  }

  /** 有索引时直接构造内存状态（不读文件）；正确性交给后台 reconcileAll 用哈希核对。 */
  private loadFromIndex(): {
    facts: MemoryFact[];
    archived: MemoryFact[];
    paths: Map<string, string>;
    written: Map<string, { file: string; hash: string }>;
    lastWritten: Map<string, string>;
    fromIndex: boolean;
  } {
    const facts: MemoryFact[] = [];
    const archived: MemoryFact[] = [];
    const paths = new Map<string, string>();
    const written = new Map<string, { file: string; hash: string }>();
    const lastWritten = new Map<string, string>();
    for (const [id, entry] of this.indexEntries) {
      const fact = { ...entry.fact };
      const file = path.join(this.vaultPath, entry.path);
      // 以文件所在目录为准：失效（invalidated/merged）条目仍在 facts/ 里，只是不参与默认召回，
      // 不能因为 status 不是 active 就当成归档，否则统计和列表会自相矛盾。
      const archivedFlag = entry.path.startsWith("archive/");
      (archivedFlag ? archived : facts).push(fact);
      paths.set(id, file);
      written.set(id, { file, hash: entry.hash });
      lastWritten.set(id, `${file}\u0000${entry.hash}`);
    }
    return { facts, archived, paths, written, lastWritten, fromIndex: true };
  }

  /**
   * 后台核对：逐文件算哈希，与索引比对；变化的重新解析并 upsert，删除的移除。
   * 索引只是缓存，任何不一致都以磁盘为准。
   */
  private async reconcileAll(): Promise<void> {
    try {
      if (!this.disposed) await this.reconcileAllInner();
    } catch (err) {
      console.warn("[Loopsoar] 记忆后台核对失败（下次启动会重试）", err);
    } finally {
      this.reconcilePromise = null;
    }
  }

  private async reconcileAllInner(): Promise<void> {
    if (this.disposed) return;
    const factsDir = path.join(this.vaultPath, "facts");
    const archiveDir = path.join(this.vaultPath, "archive");
    const byPath = new Map<string, { id: string; entry: IndexEntry }>();
    for (const [id, entry] of this.indexEntries) byPath.set(entry.path, { id, entry });
    const presentPaths = new Set<string>();
    const changedFacts: MemoryFact[] = [];
    const removedIds: string[] = [];
    let changed = false;

    for (const [dir, relDir, isArchive] of [
      [factsDir, "facts", false],
      [archiveDir, "archive", true],
    ] as const) {
      const names = this.listMarkdown(dir);
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (cursor < names.length) {
          const name = names[cursor++] as string;
          const file = path.join(dir, name);
          const rel = `${relDir}/${name}`;
          try {
            const text = await fs.promises.readFile(file, "utf8");
            if (this.disposed) return;
            presentPaths.add(rel);
            const hash = hashText(text);
            const cached = byPath.get(rel);
            if (cached && cached.entry.hash === hash) continue;
            const parsed = markdownToFact(text, name);
            if (!parsed) continue;
            const fact = parsed.fact;
            if (isArchive) {
              fact.archivedAt ??= Date.now();
              if (fact.status === "active") fact.status = "archived";
            }
            this.store.upsert(fact);
            this.indexEntries.set(fact.id, { path: rel, hash, fact: stableFact(fact) });
            this.touchedShards.add(shardOf(fact.id));
            this.lastWritten.set(fact.id, `${file}\u0000${hash}`);
            changedFacts.push(fact);
            changed = true;
          } catch (err) {
            // 目录扫描与读取之间文件被外部删除是正常竞态：不记为 present，
            // 后面的索引清理会移除该条目；也不用每次都打一条假故障日志。
            // 但 EACCES/EBUSY 等瞬时失败不代表文件已删，仍标记为 present，避免误删记忆。
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
              presentPaths.add(rel);
              console.warn(`[Loopsoar] 后台核对读取失败：${rel}`, err);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, Math.max(1, names.length)) }, worker));
    }

    if (this.disposed) return;
    for (const [id, entry] of [...this.indexEntries]) {
      if (presentPaths.has(entry.path)) continue;
      this.store.removeAnywhere(id);
      this.indexEntries.delete(id);
      this.touchedShards.add(shardOf(id));
      this.lastWritten.delete(id);
      removedIds.push(id);
      changed = true;
    }
    if (changed) {
      // 只更新变化的向量，避免外部改一条就重建全量索引（10k 时差别很大）
      if (changedFacts.length > 0) await this.indexFacts(changedFacts);
      for (const id of removedIds) {
        this.hashIndex.remove(id);
        this.externalVectors?.delete(id);
      }
    }
    if (!this.disposed) await this.flushIndex();
  }

  /** vault 监听：直接监听扁平的 facts/archive，降低 Windows 递归监听与批量写盘相互拖慢。 */
  private startWatcher(): void {
    if (this.disposed || this.watchers.length > 0) return;
    const epoch = this.watchEpoch;
    const enqueue = (folder: string, filename: string | Buffer | null): void => {
      if (this.disposed || epoch !== this.watchEpoch || this.watchers.length === 0 || !filename) return;
      const name = filename.toString().replace(/\\/g, "/");
      if (!name.endsWith(".md") || name.includes("/")) return;
      this.pendingPaths.add(`${folder}/${name}`);
      if (this.watcherTimer) clearTimeout(this.watcherTimer);
      this.watcherTimer = setTimeout(() => {
        this.watcherTimer = null;
        if (this.disposed || epoch !== this.watchEpoch) return;
        void this.flushWatcher(epoch).catch((err) => {
          if (!this.disposed && epoch === this.watchEpoch) console.warn("[Loopsoar] 外部编辑同步失败", err);
        });
      }, 400);
      this.watcherTimer.unref?.();
    };
    for (const folder of ["facts", "archive"] as const) {
      try {
        const dir = path.join(this.vaultPath, folder);
        fs.mkdirSync(dir, { recursive: true });
        this.watchers.push(fs.watch(dir, { recursive: false }, (_event, filename) => enqueue(folder, filename)));
      } catch (err) {
        console.warn(`[Loopsoar] 记忆目录监听不可用（${folder}，外部编辑需重启生效）`, err);
      }
    }
  }

  private async flushWatcher(epoch = this.watchEpoch): Promise<void> {
    if (this.disposed || epoch !== this.watchEpoch || this.watchers.length === 0) return;
    const paths = [...this.pendingPaths];
    this.pendingPaths.clear();
    if (paths.length === 0) return;
    // 外部把整个 vault 删掉（或测试清理目录）时不能反向重建索引目录，否则会留下幽灵数据。
    if (!fs.existsSync(this.vaultPath)) {
      this.stopWatcher();
      return;
    }
    const changedFacts: MemoryFact[] = [];
    const removedIds: string[] = [];
    for (const rel of paths) {
      if (this.disposed || epoch !== this.watchEpoch) return;
      const result = await this.reconcilePath(rel, epoch);
      if (this.disposed || epoch !== this.watchEpoch) return;
      if (result.fact) changedFacts.push(result.fact);
      if (result.removedId) removedIds.push(result.removedId);
    }
    if (changedFacts.length > 0) await this.indexFacts(changedFacts);
    if (this.disposed || epoch !== this.watchEpoch) return;
    for (const id of removedIds) {
      this.hashIndex.remove(id);
      this.externalVectors?.delete(id);
    }
    if (!fs.existsSync(this.vaultPath)) {
      this.stopWatcher();
      return;
    }
    if (changedFacts.length > 0 || removedIds.length > 0) await this.flushIndex();
  }

  /** 单个文件的外部变更：改/新建 → 解析并 upsert；删除 → 移除。 */
  private async reconcilePath(rel: string, epoch = this.watchEpoch): Promise<{ fact?: MemoryFact; removedId?: string }> {
    const vaultRoot = path.resolve(this.vaultPath);
    const file = path.resolve(vaultRoot, rel);
    // watcher 的 filename 是外部输入：不允许逃出 vault 根目录。
    if (file !== vaultRoot && !file.startsWith(`${vaultRoot}${path.sep}`)) return {};
    try {
      const text = await fs.promises.readFile(file, "utf8");
      if (this.disposed || epoch !== this.watchEpoch) return {};
      const hash = hashText(text);
      const entry = [...this.indexEntries.entries()].find(([, item]) => item.path === rel);
      if (entry && entry[1].hash === hash) return {};
      const parsed = markdownToFact(text, path.basename(file));
      if (!parsed) return {};
      const fact = parsed.fact;
      if (rel.startsWith("archive/")) {
        fact.archivedAt ??= Date.now();
        if (fact.status === "active") fact.status = "archived";
      }
      this.store.upsert(fact);
      this.indexEntries.set(fact.id, { path: rel, hash, fact: stableFact(fact) });
      this.touchedShards.add(shardOf(fact.id));
      this.lastWritten.set(fact.id, `${file}\u0000${hash}`);
      return { fact };
    } catch (err) {
      if (this.disposed || epoch !== this.watchEpoch) return {};
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`[Loopsoar] 同步外部编辑失败：${rel}`, err);
        return {};
      }
      const entry = [...this.indexEntries.entries()].find(([, item]) => item.path === rel);
      if (!entry) return {};
      this.store.removeAnywhere(entry[0]);
      this.indexEntries.delete(entry[0]);
      this.touchedShards.add(shardOf(entry[0]));
      this.lastWritten.delete(entry[0]);
      return { removedId: entry[0] };
    }
  }

  /** 停止监听（换库时先调用，避免旧库事件串到新库）。 */
  private stopWatcher(): void {
    this.watchEpoch += 1;
    if (this.watcherTimer) clearTimeout(this.watcherTimer);
    this.watcherTimer = null;
    this.pendingPaths.clear();
    for (const watcher of this.watchers.splice(0)) {
      try {
        watcher.close();
      } catch {
        // 已关闭
      }
    }
  }

  private hasVaultNotes(factsDir: string, archiveDir: string): boolean {
    return this.listMarkdown(factsDir).length > 0 || this.listMarkdown(archiveDir).length > 0;
  }

  private listMarkdown(dir: string): string[] {
    try {
      return fs
        .readdirSync(dir)
        .filter((name) => name.toLowerCase().endsWith(".md"))
        .sort();
    } catch {
      return [];
    }
  }

  /** 读取 vault：facts/ 为活跃条目，archive/ 为归档（缺 archivedAt 用文件 mtime 兜底）。 */
  /**
   * 读 vault 的索引快路径：先读索引，再按内容哈希校验每个文件。
   * 哈希一致 → 复用索引里的解析结果（跳过 YAML 解析）；不一致 → 重新解析。
   * 异步并发读，避免上万条时阻塞主线程。
   */
  private async readVaultIndexed(
    factsDir: string,
    archiveDir: string,
  ): Promise<{
    facts: MemoryFact[];
    archived: MemoryFact[];
    /** 实际磁盘路径（文件名可能被手改/重命名），用于增量写时不制造「改名抖动」。 */
    paths: Map<string, string>;
    /** 本次读到的 id → 文件 + 内容哈希，供索引持久化。 */
    written: Map<string, { file: string; hash: string }>;
    /** 与 fingerprint 等价的「路径 + 哈希」基线，供增量写复用。 */
    lastWritten: Map<string, string>;
    fromIndex: boolean;
  }> {
    const facts: MemoryFact[] = [];
    const archived: MemoryFact[] = [];
    const paths = new Map<string, string>();
    const written = new Map<string, { file: string; hash: string }>();
    const seen = new Set<string>();
    const byPath = new Map<string, IndexEntry>();
    for (const entry of this.indexEntries.values()) byPath.set(entry.path, entry);

    for (const [dir, relDir, isArchive] of [
      [factsDir, "facts", false],
      [archiveDir, "archive", true],
    ] as const) {
      const names = this.listMarkdown(dir);
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (cursor < names.length) {
          const name = names[cursor++] as string;
          const file = path.join(dir, name);
          const rel = `${relDir}/${name}`;
          try {
            const text = await fs.promises.readFile(file, "utf8");
            const hash = hashText(text);
            const cached = byPath.get(rel);
            let fact: MemoryFact;
            if (cached && cached.hash === hash) {
              fact = { ...cached.fact };
            } else {
              const parsed = markdownToFact(text, name);
              if (!parsed) {
                console.warn(`[Loopsoar] 跳过无法解析的记忆文件：${name}`);
                continue;
              }
              if (parsed.warnings.length > 0) console.warn(`[Loopsoar] 记忆 ${name}：${parsed.warnings.join("；")}`);
              fact = parsed.fact;
            }
            if (isArchive && fact.archivedAt === undefined) fact.archivedAt = (await fs.promises.stat(file)).mtimeMs;
            if (isArchive && fact.status === "active") fact.status = "archived";
            const previous = this.indexEntries.get(fact.id);
            if (!previous || previous.hash !== hash || previous.path !== rel) this.touchedShards.add(shardOf(fact.id));
            this.indexEntries.set(fact.id, { path: rel, hash, fact: stableFact(fact) });
            paths.set(fact.id, file);
            written.set(fact.id, { file, hash });
            seen.add(fact.id);
            (isArchive ? archived : facts).push(fact);
          } catch (err) {
            console.warn(`[Loopsoar] 读取记忆文件失败：${name}`, err);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, Math.max(1, names.length)) }, worker));
    }

    for (const id of [...this.indexEntries.keys()]) {
      if (seen.has(id)) continue;
      this.indexEntries.delete(id);
      this.touchedShards.add(shardOf(id));
    }
    const lastWritten = new Map<string, string>();
    for (const [id, info] of written) lastWritten.set(id, `${info.file}\u0000${info.hash}`);
    return { facts, archived, paths, written, lastWritten, fromIndex: false };
  }

  /** 读索引分片；缺失/损坏都只是「没有缓存」，绝不影响正库加载。 */
  private async loadIndex(): Promise<void> {
    this.indexEntries.clear();
    this.touchedShards.clear();
    // 分片互相独立：并发读，避免 32 次串行 IO 把启动拖慢
    const shards = await Promise.all(
      Array.from({ length: INDEX_SHARDS }, async (_, i) => {
        const file = path.join(this.indexDir, shardFileName(i));
        try {
          if (!(await this.opts.platform.fs.exists(file))) return null;
          return { file, parsed: parseShard(await this.opts.platform.fs.readFileUtf8(file)) };
        } catch {
          return null;
        }
      }),
    );
    for (const shard of shards) {
      if (!shard) continue;
      if (!shard.parsed) {
        console.warn(`[Loopsoar] 记忆索引分片损坏，已忽略：${path.basename(shard.file)}`);
        continue;
      }
      for (const [id, entry] of Object.entries(shard.parsed.entries)) {
        // 索引是可被外部改写的本地文件：路径必须落在 vault 的 facts/ 或 archive/
        const rel = entry.path.replace(/\\/g, "/");
        if (rel.startsWith("/") || rel.split("/").includes("..") || (!rel.startsWith("facts/") && !rel.startsWith("archive/"))) {
          console.warn(`[Loopsoar] 忽略索引里的异常路径：${entry.path}`);
          continue;
        }
        this.indexEntries.set(id, entry);
      }
    }
  }

  /** 只写改动过的分片；索引是缓存，写失败不影响记忆本身。 */
  private async persistIndex(
    facts: readonly MemoryFact[],
    archived: readonly MemoryFact[],
    written: Map<string, { file: string; hash: string }>,
  ): Promise<void> {
    const live = new Set<string>();
    for (const fact of [...facts, ...archived]) {
      const info = written.get(fact.id);
      if (!info) continue;
      live.add(fact.id);
      const rel = path.relative(this.vaultPath, info.file).split(path.sep).join("/");
      const entry: IndexEntry = { path: rel, hash: info.hash, fact: stableFact(fact) };
      const previous = this.indexEntries.get(fact.id);
      if (previous && previous.path === entry.path && previous.hash === entry.hash) continue;
      this.indexEntries.set(fact.id, entry);
      this.touchedShards.add(shardOf(fact.id));
    }
    for (const id of [...this.indexEntries.keys()]) {
      if (live.has(id)) continue;
      this.indexEntries.delete(id);
      this.touchedShards.add(shardOf(id));
    }
    await this.flushIndex();
  }

  /** 串行刷盘：并发 save 不会交错覆盖分片；单次失败保留脏标记，下一次 save 重试。 */
  private flushIndex(): Promise<void> {
    const run = this.indexFlushChain.then(() => this.flushIndexNow());
    this.indexFlushChain = run.catch(() => undefined);
    return run;
  }

  /** 把改动过的分片落盘；分片互相独立，单条记忆只重写一个文件。 */
  private async flushIndexNow(): Promise<void> {
    if (this.disposed || this.touchedShards.size === 0) return;
    const pending = [...this.touchedShards];
    this.touchedShards.clear();
    const shards = new Map<number, Record<string, IndexEntry>>();
    for (const index of pending) shards.set(index, {});
    // 以 flush 开始时的最新 indexEntries 快照写盘；期间新增的 touched 留在集合里，等下一次 flush。
    for (const [id, entry] of this.indexEntries) {
      const bucket = shards.get(shardOf(id));
      if (bucket) bucket[id] = entry;
    }
    for (const [index, entries] of shards) {
      if (this.disposed) return;
      try {
        await this.writeAtomic(path.join(this.indexDir, shardFileName(index)), serializeShard(entries));
      } catch (err) {
        if (!this.disposed) this.touchedShards.add(index);
        console.warn(`[Loopsoar] 记忆索引写入失败（可重建）：${path.basename(shardFileName(index))}`, err);
      }
    }
  }

  private async readLegacyJson(legacyPath: string): Promise<{ facts?: MemoryFact[]; archived?: MemoryFact[] }> {
    for (const candidate of [legacyPath, `${legacyPath}.bak`]) {
      try {
        if (!(await this.opts.platform.fs.exists(candidate))) continue;
        return JSON.parse(await this.opts.platform.fs.readFileUtf8(candidate)) as {
          facts?: MemoryFact[];
          archived?: MemoryFact[];
        };
      } catch {
        console.warn(`[Loopsoar] 记忆文件损坏，尝试下一个：${candidate}`);
      }
    }
    return {};
  }

  private async readSidecar(): Promise<{ runtime: Record<string, RuntimeEntry>; usage: Record<string, UsageEvent[]> }> {
    try {
      if (!(await this.opts.platform.fs.exists(this.sidecarPath))) return { runtime: {}, usage: {} };
      const parsed = JSON.parse(await this.opts.platform.fs.readFileUtf8(this.sidecarPath)) as Partial<Sidecar>;
      return { runtime: parsed.runtime ?? {}, usage: parsed.usage ?? {} };
    } catch {
      console.warn("[Loopsoar] usage.json 损坏，已忽略（遥测可重建）");
      return { runtime: {}, usage: {} };
    }
  }

  /** 易变字段（访问次数/最后访问/置信度）从 sidecar 覆盖回来，md 里不写它们。 */
  private applyRuntime(facts: MemoryFact[], archived: MemoryFact[], runtime: Record<string, RuntimeEntry>): void {
    for (const fact of [...facts, ...archived]) {
      const entry = runtime[fact.id];
      if (!entry) continue;
      if (Number.isFinite(entry.accessCount)) fact.accessCount = entry.accessCount;
      if (Number.isFinite(entry.lastAccessed)) fact.lastAccessed = entry.lastAccessed;
      if (Number.isFinite(entry.confidence)) fact.confidence = entry.confidence;
    }
  }

  /** 载入后建立「id → 路径 + 内容指纹」基线，后续 save 只写变化的那几个文件。 */
  private fingerprint(
    facts: readonly MemoryFact[],
    archived: readonly MemoryFact[],
    paths: Map<string, string>,
  ): Map<string, string> {
    const map = new Map<string, string>();
    for (const fact of [...facts, ...archived]) {
      const file = paths.get(fact.id);
      if (!file) continue;
      map.set(fact.id, `${file}\u0000${hashText(factToMarkdown(fact))}`);
    }
    return map;
  }

  /**
   * 增量落盘：内容没变的文件不重写（读取/召回只改 sidecar 里的遥测）；
   * 写入仍是 tmp → fsync → rename，单文件原子。
   */
  save(): Promise<void> {
    // 串行化完整保存（md/sidecar/index），避免并发 add/capture 的快照交错或共享临时文件。
    // 已有一趟还在排队（尚未取快照）时直接并入它：add() 在改动 store 之后才调 save()，
    // 所以这一趟开始时的快照必然包含本次改动；N 个并发 add 不再排成 N 趟全库落盘。
    if (this.pendingSave) return this.pendingSave;
    const run = this.saveChain.then(() => {
      this.pendingSave = null;
      return this.saveNow();
    });
    this.pendingSave = run;
    this.saveChain = run.catch(() => undefined);
    return run;
  }

  private async saveNow(): Promise<void> {
    const snapshot = this.store.snapshot();
    const written = await this.writeVault(snapshot.facts, snapshot.archived);
    await this.writeSidecar(snapshot);
    await this.persistIndex(snapshot.facts, snapshot.archived, written);
  }

  private async writeVault(
    facts: readonly MemoryFact[],
    archived: readonly MemoryFact[],
  ): Promise<Map<string, { file: string; hash: string }>> {
    const seen = new Map<string, string>();
    // 本趟已占用的路径（集合判重，避免逐条线性扫描 seen 造成 O(n²)）。
    const used = new Set<string>();
    const written = new Map<string, { file: string; hash: string }>();
    for (const [list, dir] of [
      [facts, "facts"],
      [archived, "archive"],
    ] as const) {
      for (const fact of list) {
        // 首次落盘用人类可读名；之后沿用已有文件名（改名会让外部 md 链接失效）。
        const previous = this.lastWritten.get(fact.id)?.split("\u0000")[0];
        const name = previous ? path.basename(previous) : memoryFileName(fact);
        let file = path.join(this.vaultPath, dir, name);
        // 同名不同条目（同一天、同标题）时用 id 后缀去重，保证不覆盖
        if (used.has(file)) {
          const suffix = fact.id.replace(/[^\w-]/g, "").slice(0, 8) || "dup";
          file = path.join(this.vaultPath, dir, name.replace(/\.md$/i, `-${suffix}.md`));
        }
        used.add(file);
        const text = factToMarkdown(fact);
        const hash = hashText(text);
        const token = `${file}\u0000${hash}`;
        seen.set(fact.id, token);
        written.set(fact.id, { file, hash });
        if (this.lastWritten.get(fact.id) === token) continue;
        await this.writeAtomic(file, text);
      }
    }
    // 库里已不存在的条目（删除）以及同 id 改路径（归档移动/改名）的旧文件都要清理，否则会「复活」。
    for (const [id, previous] of this.lastWritten) {
      const previousFile = previous.split("\u0000")[0];
      const current = seen.get(id);
      if (current && current.split("\u0000")[0] === previousFile) continue;
      try {
        fs.unlinkSync(previousFile);
      } catch {
        // 文件已不存在
      }
    }
    this.lastWritten = seen;

    const idsHash = hashText([...seen.keys()].sort().join(","));
    if (idsHash !== this.lastIndexHash) {
      await this.writeAtomic(path.join(this.vaultPath, "index.md"), renderVaultIndex(facts, archived));
      this.lastIndexHash = idsHash;
    }
    return written;
  }


  private async writeSidecar(snapshot: {
    facts: readonly MemoryFact[];
    archived: readonly MemoryFact[];
    usage?: Record<string, UsageEvent[]>;
  }): Promise<void> {
    const runtime: Record<string, RuntimeEntry> = {};
    for (const fact of [...snapshot.facts, ...snapshot.archived]) {
      runtime[fact.id] = {
        accessCount: fact.accessCount,
        lastAccessed: fact.lastAccessed,
        confidence: fact.confidence,
      };
    }
    const sidecar: Sidecar = { version: SIDECAR_VERSION, runtime, usage: snapshot.usage ?? {} };
    const text = JSON.stringify(sidecar, null, 2);
    const hash = hashText(text);
    // 运行时遥测（访问计数等）多数保存并不变化：内容相同就不重写整份 sidecar。
    if (hash === this.lastSidecarHash) return;
    await this.writeAtomic(this.sidecarPath, text);
    this.lastSidecarHash = hash;
  }

  private async writeAtomic(file: string, text: string): Promise<void> {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 每次用唯一临时文件：并发写同一目标时不会互相覆盖/rename 掉对方的 .tmp。
    tempFileSeq += 1;
    const tmp = atomicTempPath(this.vaultPath, file, tempFileSeq);
    try {
      await this.opts.platform.fs.writeFileUtf8(tmp, text);
      try {
        const fd = fs.openSync(tmp, "r+");
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // 某些文件系统不支持 fsync：继续 rename，不让写记忆失败
      }
      fs.renameSync(tmp, file);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // 临时文件可能尚未创建或已被清理
      }
      throw err;
    }
  }

  /**
   * 导出 Markdown 快照（只读投影）：默认写到记忆目录下的 memory.md。
   * 不写 .bak：它是派生文件，随时可重导；写入仍以 vault 里的 md 为准。
   */
  async exportMarkdown(targetPath?: string): Promise<{ path: string; bytes: number; count: number }> {
    const target = targetPath ?? path.join(path.dirname(this.opts.filePath), "memory.md");
    const facts = this.store.list({ includeArchived: true, includeInvalidated: true });
    const text = renderMemoryMarkdown(facts, { generatedAt: Date.now() });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    tempFileSeq += 1;
    const tmp = `${target}.${process.pid}.${tempFileSeq}.tmp`;
    try {
      await this.opts.platform.fs.writeFileUtf8(tmp, text);
      fs.renameSync(tmp, target);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
    return { path: target, bytes: Buffer.byteLength(text), count: facts.length };
  }

  /** 回顾候选：重要度高、近期用过的活跃条目（默认最多 24 条，够模型一次看完）。 */
  reviewCandidates(limit = 24): MemoryFact[] {
    return this.store
      .list()
      .filter((fact) => !fact.invalidatedAt && fact.status === "active")
      .sort((a, b) => b.importance - a.importance || b.lastAccessed - a.lastAccessed)
      .slice(0, limit);
  }

  /** 应用回顾标题：只改 frontmatter 的 title，不动正文、不改文件名（外部链接不失效）。 */
  async applyTitles(updates: readonly { id: string; title: string }[]): Promise<number> {
    const byId = new Map(updates.map((update) => [update.id, update.title.trim().slice(0, 60)]));
    const changed: MemoryFact[] = [];
    for (const fact of this.store.list()) {
      const title = byId.get(fact.id);
      if (!title || title === fact.title) continue;
      fact.title = title;
      changed.push(fact);
    }
    if (changed.length === 0) return 0;
    await this.save();
    await this.indexFacts(changed);
    return changed.length;
  }

  /** 应用回顾合并：返回实际合并掉的条目数（保留者可追溯）。 */
  async applyMerges(
    groups: readonly { ids: readonly string[]; reason?: string }[],
  ): Promise<{ merged: number; kept: string[] }> {
    const changed = new Map<string, MemoryFact>();
    const kept: string[] = [];
    let merged = 0;
    for (const group of groups) {
      const result = this.store.mergeGroup(group.ids, group.reason?.trim() || "回顾合并");
      if (!result) continue;
      merged += result.merged.length;
      kept.push(result.kept);
      for (const id of [result.kept, ...result.merged]) {
        const fact = this.store
          .list({ includeArchived: true, includeInvalidated: true })
          .find((item) => item.id === id);
        if (fact) changed.set(id, fact);
      }
    }
    if (changed.size > 0) {
      await this.save();
      await this.indexFacts([...changed.values()]);
    }
    return { merged, kept };
  }

  /** 后台巩固（D3 后半）：合并近似重复 + 归档长期未用条目；返回报告。 */
  async consolidate(workspaceId?: string): Promise<ReturnType<MemoryStore["consolidate"]>> {
    const report = this.store.consolidate(Date.now(), workspaceId ? { workspaceId } : {});
    if (report.merged > 0 || report.archived.length > 0) {
      await this.save();
      await this.rebuildVectorIndex();
    }
    return report;
  }

  /** 使用事件快照（图谱激活值用）。 */
  usageSnapshot(): ReturnType<MemoryStore["usageSnapshot"]> {
    return this.store.usageSnapshot();
  }

  /** 工具调用（E-M1）：记 tool 与 session 两条事件，合并落盘。 */
  recordToolUsage(toolName: string, sessionId?: string): void {
    this.store.recordUsage(`tool:${toolName}`, "tool");
    if (sessionId) this.store.recordUsage(`session:${sessionId}`, "tool");
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.disposed || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.disposed) return;
      void this.save().catch((err) => console.warn("[Loopsoar] 记忆延迟保存失败（下次写入会重试）", err));
    }, 500);
    this.saveTimer.unref?.();
  }

  list(opts?: {
    includeArchived?: boolean;
    sortBy?: "updated" | "value" | "importance";
    workspaceId?: string;
    includeInvalidated?: boolean;
  }): MemoryFact[] {
    return this.store.list(opts);
  }

  stats(workspaceId?: string): ReturnType<MemoryStore["stats"]> {
    return this.store.stats(workspaceId);
  }

  get(id: string): MemoryFact | null {
    return this.store.get(id);
  }

  async add(candidate: MemoryCandidate): Promise<MemoryFact> {
    const fact = this.store.add(this.enrichCandidate(candidate));
    await this.save();
    await this.indexFacts([fact]);
    return fact;
  }

  async update(
    id: string,
    patch: Partial<Pick<MemoryFact, "content" | "category" | "tags" | "importance">>,
  ): Promise<MemoryFact | null> {
    const fact = this.store.update(id, patch);
    if (fact) {
      await this.save();
      await this.indexFacts([fact]);
    }
    return fact;
  }

  async remove(id: string): Promise<boolean> {
    const removed = this.store.remove(id);
    if (removed) {
      this.tokenCache.delete(id);
      this.hashIndex.remove(id);
      this.externalVectors?.delete(id);
      await this.save();
    }
    return removed;
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.tokenCache.clear();
    this.hashIndex.clear();
    this.externalVectors = null;
    this.externalDim = 0;
    await this.save();
  }

  /** 释放向量后端资源（sqlite-vec 的连接；flat 无操作）。应用退出/测试清理时调用。 */
  dispose(): void {
    this.disposed = true;
    this.stopWatcher();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.watcherTimer) {
      clearTimeout(this.watcherTimer);
      this.watcherTimer = null;
    }
    this.hashIndex.close();
  }

  /** 自动召回提示词片段（委托检索引擎，门控/排序/预算行为不变）。 */
  recallPrompt(text: string, workspaceId?: string): string {
    return this.recall.recallPrompt(text, workspaceId);
  }

  /** 查询扩展/token 缓存诊断（测试与性能排查）。 */
  retrievalCacheStats(): ReturnType<MemoryRecallEngine["retrievalCacheStats"]> {
    return this.recall.retrievalCacheStats();
  }

  /** 重排观测：引擎侧生效/回退计数 + 适配器侧请求/解析/超时计数。 */
  rerankDiagnostics(): ReturnType<MemoryRecallEngine["rerankDiagnostics"]> {
    return this.recall.rerankDiagnostics();
  }

  /**
   * 在线调整记忆预算/合并容量（设置保存后即时生效）：
   * mergeMaxChars 写入当前 store；重排候选数/单条字符数写入召回引擎配置。
   */
  configure(patch: { mergeMaxChars?: number; rerankMaxCandidates?: number; rerankMaxCandidateChars?: number }): void {
    const next = { ...this.opts };
    if (typeof patch.mergeMaxChars === "number" && Number.isFinite(patch.mergeMaxChars) && patch.mergeMaxChars > 0) {
      next.mergeMaxChars = Math.floor(patch.mergeMaxChars);
      this.store.setMergeMaxChars(next.mergeMaxChars);
    }
    if (
      typeof patch.rerankMaxCandidates === "number" &&
      Number.isFinite(patch.rerankMaxCandidates) &&
      patch.rerankMaxCandidates > 0
    ) {
      next.rerankMaxCandidates = Math.floor(patch.rerankMaxCandidates);
    }
    if (
      typeof patch.rerankMaxCandidateChars === "number" &&
      Number.isFinite(patch.rerankMaxCandidateChars) &&
      patch.rerankMaxCandidateChars > 0
    ) {
      next.rerankMaxCandidateChars = Math.floor(patch.rerankMaxCandidateChars);
    }
    this.opts = next;
    this.recall.configure({
      rerankMaxCandidates: next.rerankMaxCandidates,
      rerankMaxCandidateChars: next.rerankMaxCandidateChars,
    });
  }

  /** 最近一次自动召回的 token 预算/节选元数据。 */
  lastRecallMeta(): ReturnType<MemoryRecallEngine["lastRecallMeta"]> {
    return this.recall.lastRecallMeta();
  }

  /** 最近一次自动召回的理由快照。 */
  lastRecallReasons(): ReturnType<MemoryRecallEngine["lastRecallReasons"]> {
    return this.recall.lastRecallReasons();
  }

  /** 注入存活会话（L1 判定）。 */
  setLiveSessionProvider(provider: () => string[]): void {
    this.recall.setLiveSessionProvider(provider);
  }

  /** 注入/替换 LLM 重排器。 */
  setReranker(reranker: MemoryReranker | null): void {
    this.recall.setReranker(reranker);
  }

  /** 显式检索（memory_search 工具用）；同步 hash 混合检索。 */
  search(query: string, limit = 6, workspaceId?: string): { fact: MemoryFact; score: number }[] {
    return this.recall.search(query, limit, workspaceId);
  }

  /** 混合检索（异步，真实 embedding 优先，失败回退 hash）。 */
  async searchAsync(query: string, limit = 6, workspaceId?: string): Promise<{ fact: MemoryFact; score: number }[]> {
    return this.recall.searchAsync(query, limit, workspaceId);
  }

  /** 召回门控诊断：返回命中信号列表。 */
  recallSignals(query: string, lastTaskType?: string): string[] {
    return this.recall.recallSignals(query, lastTaskType);
  }

  /** 给失败证据候选补技能标签；不修改入参，无技能目录时原样返回。 */
  private enrichCandidate(candidate: MemoryCandidate, skills: readonly MemorySkillRef[] = this.recall.skillCatalog()): MemoryCandidate {
    return skills.length > 0 ? annotateFailureCandidate(candidate, skills) : candidate;
  }

  /** 当前向量空间模式（hash=词法兜底；external=真实 embedding 已就绪）。 */
  embeddingMode(): MemoryEmbeddingMode {
    return this.externalVectors ? "external" : "hash";
  }

  /** 向量索引诊断（内存/条数/维度/后端）。 */
  vectorStats(): MemoryVectorStats {
    const stats = this.hashIndex.stats();
    return {
      mode: this.embeddingMode(),
      requestedBackend: this.backendRequested,
      backend: this.hashIndex.kind,
      backendNote: this.backendNote,
      hashDimension: this.hashDim,
      hashIndexSize: stats.size,
      hashIndexBytes: stats.memoryBytes,
      externalDimension: this.externalDim,
      externalIndexSize: this.externalVectors?.size ?? 0,
    };
  }

  /**
   * 会话结束自动汇总：抽候选 → 五门治理写入 → 返回动作明细。
   * 为什么在 done 时做：一轮对话的最终文本只有一个稳定版本，避免流式中间态污染记忆。
   */
  async captureFromTurn(input: {
    userMessage: string;
    assistantReply: string;
    sessionId?: string;
    messageId?: string;
    workspaceId?: string;
    /** 可选：本轮工具失败证据（由工具循环/聊天层采集后传入；缺省仍按文本规则）。 */
    toolEvidence?: readonly ToolFailureEvidence[];
  }): Promise<{ added: number; merged: number; deduped: number }> {
    const skills = this.recall.skillCatalog();
    const extracted = extractMemoryCandidates({
      userMessage: input.userMessage,
      assistantReply: input.assistantReply,
      ...(input.toolEvidence && input.toolEvidence.length > 0 ? { toolEvidence: input.toolEvidence } : {}),
      ...(skills.length > 0 ? { skillHints: skills } : {}),
    });
    const candidates = extracted.map((candidate) => this.enrichCandidate({
      ...candidate,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      provenance: {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.messageId ? { messageId: input.messageId } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        trust: candidate.source === "assistant" ? ("agent" as const) : ("user" as const),
        capturedBy: "auto" as const,
      },
    }, skills));
    if (candidates.length === 0) return { added: 0, merged: 0, deduped: 0 };
    const result = this.store.write(candidates);
    if (result.added.length || result.merged.length || result.deduped.length) {
      await this.save();
      // 新增条目建索引；合并会改写目标条目正文 → 需要重算其向量
      const touched = [...result.added, ...result.merged.map((item) => this.store.get(item.into)).filter((fact): fact is MemoryFact => fact !== null)];
      await this.indexFacts(touched);
    }
    return {
      added: result.added.length,
      merged: result.merged.length,
      deduped: result.deduped.length,
    };
  }

  /* ───────────────────────── 向量索引维护（内部） ───────────────────────── */

  /** 重建 hash 索引（同步、毫秒级）+ 尝试重建外部向量索引（超时/失败降级）。 */
  private async rebuildVectorIndex(): Promise<void> {
    const facts = this.store.list();
    // 复用同一后端实例（sqlite 后端复用连接）；先清空，避免 relocate 换库后残留旧条目
    this.hashIndex.clear();
    for (const fact of facts) this.hashIndex.upsert(fact.id, hashEmbedding(fact.content, this.hashDim));
    this.externalVectors = await this.buildExternalIndex(facts);
    this.externalDim = this.externalVectors ? this.externalDim : 0;
  }

  /** 外部向量全量构建：embedFn 缺失/失败/超时/维度不合法 → null（调用方保持 hash 模式）。 */
  private async buildExternalIndex(facts: MemoryFact[]): Promise<Map<string, Float32Array> | null> {
    if (!this.embedFn || this.externalDisabled || facts.length === 0) return null;
    try {
      const raw = await withTimeout(
        this.embedFn(facts.map((fact) => fact.content)),
        this.embedTimeoutMs,
        "记忆 embedding 构建",
      );
      const normalized = normalizeExternalVectors(raw, facts.length);
      if (!normalized) {
        this.externalDisabled = true;
        return null;
      }
      const map = new Map<string, Float32Array>();
      for (let i = 0; i < facts.length; i++) map.set(facts[i].id, normalized.vectors[i]);
      this.externalDim = normalized.dim;
      return map;
    } catch {
      // 本地模型未启动/超时：本进程内降级 hash，不再反复探测（fail-open 到可用检索）
      this.externalDisabled = true;
      return null;
    }
  }

  /** 增量维护：hash 索引必更新；外部索引未就绪时尝试激活一次，已就绪则增量更新。 */
  private async indexFacts(facts: MemoryFact[]): Promise<void> {
    for (const fact of facts) {
      if (!fact) continue;
      this.hashIndex.upsert(fact.id, hashEmbedding(fact.content, this.hashDim));
    }
    if (!this.embedFn || facts.length === 0) return;
    if (!this.externalVectors) {
      // 「load 时服务还没起来、后面才起来」的补救：首次写入时整体试建一次
      this.externalVectors = await this.buildExternalIndex(this.store.list());
      return;
    }
    const vectors = await this.embedTexts(facts.map((fact) => fact.content));
    if (!vectors || vectors.length !== facts.length) {
      this.externalVectors = null;
      this.externalDim = 0;
      return;
    }
    if (this.externalDim !== vectors[0].length) {
      // 向量空间变了（换了模型/维度）：整体降级 hash，等待下次 load 重建
      this.externalVectors = null;
      this.externalDim = 0;
      return;
    }
    for (let i = 0; i < facts.length; i++) this.externalVectors.set(facts[i].id, vectors[i]);
  }

  /** 调外部 embed（带超时）；失败返回 null（调用方决定降级）。 */
  private async embedTexts(texts: string[]): Promise<Float32Array[] | null> {
    if (!this.embedFn || texts.length === 0) return null;
    try {
      const raw = await withTimeout(this.embedFn(texts), this.embedTimeoutMs, "记忆 embedding");
      const normalized = normalizeExternalVectors(raw, texts.length);
      return normalized ? normalized.vectors : null;
    } catch {
      return null;
    }
  }

}
