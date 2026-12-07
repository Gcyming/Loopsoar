/**
 * 移动端记忆库（宿主侧）：core 的 MemoryStore 是纯逻辑，落盘与 IO 在这里。
 *
 * 为什么不用桌面那套 MemoryService：它绑定了 platform/vector/sqlite 与桌面 dataDir；
 * 移动端第一版只要「记住 + 召回」，用同一份 MemoryStore 语义 + 一个 JSON 文件即可，
 * 不会因为少了向量库就降级成另一套行为（五闸/取代/合并照旧生效）。
 */
import fs from "node:fs";
import path from "node:path";
import { MemoryStore, type MemoryFact, type MemoryStoreState } from "loopsoar-core/memory";

const WORKSPACE = "default";
const AGENT = "loopsoar-mobile";

export interface MobileMemoryItem {
  id: string;
  text: string;
  tags: string[];
  createdAt: number;
  category: string;
  score?: number;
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

  add(text: string, opts: { tags?: string[]; category?: string; importance?: number; source?: string } = {}): MemoryFact[] {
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

  remove(id: string): boolean {
    const ok = this.store.remove(id);
    if (ok) this.scheduleSave();
    return ok;
  }

  list(query: string | undefined, limit = 50): MobileMemoryItem[] {
    if (query && query.trim()) {
      return this.store
        .recall(query, limit, { workspaceId: WORKSPACE })
        .map(({ fact, score }) => this.toItem(fact, score));
    }
    return this.store
      .list({ workspaceId: WORKSPACE })
      .slice(0, limit)
      .map((fact) => this.toItem(fact));
  }

  private toItem(fact: MemoryFact, score?: number): MobileMemoryItem {
    return {
      id: fact.id,
      text: fact.content,
      tags: [...fact.tags],
      createdAt: fact.timestamp,
      category: fact.category,
      ...(score !== undefined ? { score } : {}),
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

  stats(): { total: number } {
    return { total: this.store.size() };
  }
}
