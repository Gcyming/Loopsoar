/**
 * 会话树（append-only + parentId）：内核的「历史」不是一条线，而是一棵可回溯的树。
 *
 * 为什么必须是树而不是数组（Pi / T3 的共识）：
 *   · 用户要求「回到那句话重来」时，线性数组只能截断或复制整个会话文件；
 *   · 树只需**追加一个分支**，原分支一字不动——这既是「不丢数据」，也是「可对比」。
 *
 * 三条设计约束：
 *   ① **只追加**：任何"修改"（回滚、改模型、压缩）都是一条新条目，旧条目永不删除；
 *   ② **叶子决定上下文**：模型看到的历史 = 从根到 activeLeaf 的路径（不是全部条目）；
 *      因此分支互不干扰，切换分支只是一次指针移动；
 *   ③ **每类条目只描述一件事**：message / compaction / context-edit / model-change / usage / label。
 *      投影时按类型各自处理，未知类型**透传保留**（前向兼容：旧客户端不会因为它不认识就丢历史）。
 *
 * 纯内存、零 IO：落盘（JSONL）由宿主用 engine/journal 的格式负责。
 */

export type SessionEntryType =
  | "message"
  | "compaction"
  | "context-edit"
  | "model-change"
  | "usage"
  | "label";

export interface SessionEntryBase {
  /** 条目 id（树内唯一）。 */
  id: string;
  /** 父条目 id；根为 null。 */
  parentId: string | null;
  type: SessionEntryType;
  /** 创建时间（ms）。 */
  ts: number;
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: "message";
  message: {
    role: "system" | "user" | "assistant" | "tool";
    content: string;
    tool_calls?: { id: string; name: string; args: unknown }[];
    tool_call_id?: string;
    reasoning?: string;
    reasoningSignature?: string;
  };
}

export interface SessionCompactionEntry extends SessionEntryBase {
  type: "compaction";
  /** 纪要正文（会被当作一条 system 消息注入上下文）。 */
  summary: string;
  /** 纪要覆盖的条目 id 区间（诊断/展示用）。 */
  coverIds: string[];
  beforeTokens: number;
  afterTokens: number;
}

/**
 * 追加式改写：把 targetId 那条消息**在上下文里**替换成 replacement（null = 从上下文移除）。
 * 原文与 targetId 都不动，所以在 UI 上可以「恢复原文」——这是线性数组做不到的。
 */
export interface SessionContextEditEntry extends SessionEntryBase {
  type: "context-edit";
  targetId: string;
  replacement: { content: string; role?: "user" | "assistant" } | null;
}

export interface SessionModelChangeEntry extends SessionEntryBase {
  type: "model-change";
  provider: string;
  model: string;
}

export interface SessionUsageEntry extends SessionEntryBase {
  type: "usage";
  usage: { rounds: number; toolCalls: number; totalTokens: number; wallClockMs: number };
  /** 本轮结束状态（done/budget/aborted/error…）。 */
  status: string;
}

export interface SessionLabelEntry extends SessionEntryBase {
  type: "label";
  label: string;
}

/** 未知条目：保留原始数据，投影时透传（前向兼容）。 */
export interface SessionUnknownEntry extends SessionEntryBase {
  type: SessionEntryType;
  [key: string]: unknown;
}

export type SessionEntry =
  | SessionMessageEntry
  | SessionCompactionEntry
  | SessionContextEditEntry
  | SessionModelChangeEntry
  | SessionUsageEntry
  | SessionLabelEntry
  | SessionUnknownEntry;

export interface SessionTreeOptions {
  sessionId: string;
  now?: () => number;
  /** 条目 id 生成（缺省自增，便于测试确定性）。 */
  nextId?: () => string;
}

export interface TreeSnapshot {
  sessionId: string;
  /** 当前活动叶子（决定上下文）。 */
  activeLeaf: string | null;
  entries: SessionEntry[];
  /** 所有叶子（可用来"从某处继续"）。 */
  leaves: string[];
}

/** 从根到叶的路径（祖先在前）。 */
function pathTo(entries: Map<string, SessionEntry>, leafId: string | null): SessionEntry[] {
  const out: SessionEntry[] = [];
  let cursor = leafId;
  const guard = new Set<string>();
  while (cursor) {
    if (guard.has(cursor)) break; // 损坏的环：停止而不是挂死
    guard.add(cursor);
    const entry = entries.get(cursor);
    if (!entry) break;
    out.push(entry);
    cursor = entry.parentId;
  }
  return out.reverse();
}

/**
 * 会话树。
 *
 * 用法（一次对话）：
 *   const tree = new SessionTree({ sessionId });
 *   const a = tree.appendMessage({ role: "user", content: "你好" });
 *   const b = tree.appendMessage({ role: "assistant", content: "在" });
 *   tree.branchTo(a.id);            // 回到第一句继续（分支）
 *   const c = tree.appendMessage({ role: "user", content: "换个方向" });
 *   tree.snapshot().leaves          // 两条叶子：b 与 c
 */
export class SessionTree {
  readonly sessionId: string;
  private readonly entries = new Map<string, SessionEntry>();
  private readonly order: string[] = [];
  private readonly children = new Map<string | null, string[]>();
  private activeLeaf: string | null = null;
  private seq = 0;
  private readonly now: () => number;
  private readonly nextId: () => string;

  constructor(opts: SessionTreeOptions) {
    this.sessionId = opts.sessionId;
    this.now = opts.now ?? (() => Date.now());
    this.nextId = opts.nextId ?? (() => `e${++this.seq}`);
  }

  /** 当前叶子。 */
  leaf(): string | null {
    return this.activeLeaf;
  }

  /** 追加任意条目（内部用；外部优先用下面的语义化方法）。 */
  append<T extends SessionEntry>(entry: Omit<T, "id" | "parentId" | "ts"> & { parentId?: string | null; id?: string }): T {
    const id = entry.id ?? this.nextId();
    if (this.entries.has(id)) throw new Error(`会话树条目 id 重复：${id}`);
    const parentId = entry.parentId === undefined ? this.activeLeaf : entry.parentId;
    const created = { ...entry, id, parentId, ts: this.now() } as unknown as T;
    this.entries.set(id, created);
    this.order.push(id);
    const siblings = this.children.get(parentId) ?? [];
    siblings.push(id);
    this.children.set(parentId, siblings);
    this.activeLeaf = id;
    return created;
  }

  appendMessage(message: SessionMessageEntry["message"], parentId?: string | null): SessionMessageEntry {
    return this.append<SessionMessageEntry>({ type: "message", message, ...(parentId !== undefined ? { parentId } : {}) });
  }

  appendCompaction(input: Omit<SessionCompactionEntry, "id" | "parentId" | "ts" | "type">): SessionCompactionEntry {
    return this.append<SessionCompactionEntry>({ type: "compaction", ...input });
  }

  /**
   * 追加式改写某条消息（回滚/更正）。
   *
   * 注意：**不是删除**。原文仍在树里，`replay()` 只会用替换后的内容；
   * 需要原文时走 `entryById(targetId)` —— 这就是「回滚可逆」的实现方式。
   */
  appendContextEdit(targetId: string, replacement: SessionContextEditEntry["replacement"], reason?: string): SessionContextEditEntry {
    if (!this.entries.has(targetId)) throw new Error(`要改写的条目不存在：${targetId}`);
    return this.append<SessionContextEditEntry>({
      type: "context-edit",
      targetId,
      replacement,
      ...(reason ? { note: reason } : {}),
    });
  }

  appendModelChange(provider: string, model: string): SessionModelChangeEntry {
    return this.append<SessionModelChangeEntry>({ type: "model-change", provider, model });
  }

  appendUsage(usage: SessionUsageEntry["usage"], status: string): SessionUsageEntry {
    return this.append<SessionUsageEntry>({ type: "usage", usage, status });
  }

  appendLabel(label: string): SessionLabelEntry {
    return this.append<SessionLabelEntry>({ type: "label", label });
  }

  /** 切到某条目继续写（分支）：不复制、不删除，只移动指针。 */
  branchTo(entryId: string | null): void {
    if (entryId !== null && !this.entries.has(entryId)) {
      throw new Error(`分支目标不存在：${entryId}`);
    }
    this.activeLeaf = entryId;
    // 从该点继续写时，后续条目要挂到它下面；不动已有兄弟。
  }

  entryById(id: string): SessionEntry | undefined {
    return this.entries.get(id);
  }

  /** 全部条目（插入顺序；UI 画树用）。 */
  all(): SessionEntry[] {
    return this.order.map((id) => this.entries.get(id)!).filter(Boolean);
  }

  /** 当前上下文路径（根 → activeLeaf）。 */
  path(): SessionEntry[] {
    return pathTo(this.entries, this.activeLeaf);
  }

  /** 所有叶子（可作为"从哪儿继续"的入口）。 */
  leaves(): string[] {
    const out: string[] = [];
    for (const [parent, kids] of this.children) {
      if (parent === null) continue;
    }
    for (const id of this.order) {
      const kids = this.children.get(id) ?? [];
      if (kids.length === 0) out.push(id);
    }
    return out;
  }

  /**
   * 投影出「模型应当看到的消息」。
   *
   * 规则：
   *   · 只走当前路径（分支互不影响）；
   *   · `compaction` 变成一条 system 纪要（位置就是它在路径上的位置）并被 context-edit 覆盖规则同样适用；
   *   · `context-edit` 只影响它指向的那条消息，不改变顺序；
   *   · `model-change` / `usage` / `label` 不进消息（它们是元数据）。
   */
  replay(): SessionMessageEntry["message"][] {
    const edits = new Map<string, SessionContextEditEntry["replacement"]>();
    for (const entry of this.path()) {
      if (entry.type === "context-edit") {
        const edit = entry as SessionContextEditEntry;
        edits.set(edit.targetId, edit.replacement);
      }
    }
    const out: SessionMessageEntry["message"][] = [];
    for (const entry of this.path()) {
      if (entry.type === "message") {
        const message = (entry as SessionMessageEntry).message;
        if (!edits.has(entry.id)) {
          out.push(message);
          continue;
        }
        const replacement = edits.get(entry.id)!;
        // null = 从上下文移除（原文仍在树里）
        if (replacement === null) continue;
        out.push({ ...message, content: replacement.content, ...(replacement.role ? { role: replacement.role } : {}) });
      } else if (entry.type === "compaction") {
        const compaction = entry as SessionCompactionEntry;
        out.push({ role: "system", content: compaction.summary });
      }
    }
    return out;
  }

  /** 快照（UI 画树 / 落盘用）。 */
  snapshot(): TreeSnapshot {
    return {
      sessionId: this.sessionId,
      activeLeaf: this.activeLeaf,
      entries: this.all(),
      leaves: this.leaves(),
    };
  }

  /** 从快照恢复（崩溃恢复/换端）：恢复后 activeLeaf 与条目逐字一致。 */
  static fromSnapshot(snapshot: TreeSnapshot, opts: { now?: () => number } = {}): SessionTree {
    const tree = new SessionTree({ sessionId: snapshot.sessionId, ...(opts.now ? { now: opts.now } : {}) });
    const maxSeq = snapshot.entries.reduce((max, entry) => {
      const match = /^e(\d+)$/.exec(entry.id);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    (tree as unknown as { seq: number }).seq = maxSeq;
    for (const entry of snapshot.entries) {
      tree.entries.set(entry.id, entry);
      tree.order.push(entry.id);
      const siblings = tree.children.get(entry.parentId) ?? [];
      siblings.push(entry.id);
      tree.children.set(entry.parentId, siblings);
    }
    tree.activeLeaf = snapshot.activeLeaf;
    return tree;
  }
}
