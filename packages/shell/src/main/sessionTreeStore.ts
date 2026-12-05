/**
 * 会话树落盘（append-only JSONL）：分支不是复制文件，而是追加一条指针。
 *
 * 文件格式（<dataDir>/trees/<sessionId>.jsonl）：
 *   {"kind":"entry","entry":{ id, parentId, type, ts, ... }}   每个条目一行，永不删除
 *   {"kind":"leaf","id":"e12"}                                 活动叶子（可多次追加，最后一次生效）
 *
 * 为什么叶子单独一类行而不是"重写整个文件"：
 *   切分支是高频、低风险的元操作；重写整份文件既慢又会在崩溃时丢掉整棵树。
 *   追加一行指针，崩溃最多丢"这次切换"，树本身完好。
 *
 * 为什么按会话分文件：删除/导出/清理都以会话为单位；也避免多会话并发写同一文件。
 */
import fs from "node:fs";
import path from "node:path";
import { SessionTree, type SessionEntry, type TreeSnapshot } from "loopsoar-core/engine";
import { sanitizeSessionId } from "./sessionId.js";

interface JournalRow {
  kind: "entry" | "leaf";
  entry?: SessionEntry;
  id?: string | null;
}

export interface TreeLoadResult {
  tree: SessionTree;
  /** 坏行数（解析失败/形状不对）；坏行被跳过，但**必须上报**。 */
  corrupt: number;
  /** 是否新建（磁盘上没有该会话的树）。 */
  created: boolean;
}

export class SessionTreeStore {
  private readonly dir: string;
  private readonly trees = new Map<string, SessionTree>();
  private readonly now: () => number;

  constructor(opts: { dataDir: string; now?: () => number }) {
    this.dir = path.join(opts.dataDir, "trees");
    this.now = opts.now ?? (() => Date.now());
    fs.mkdirSync(this.dir, { recursive: true });
  }

  fileOf(sessionId: string): string {
    return path.join(this.dir, `${sanitizeSessionId(sessionId)}.jsonl`);
  }

  /**
   * 取（或从磁盘恢复）某会话的树。
   *
   * 恢复语义：按行重放——entry 行插入树（保持 parentId），leaf 行更新活动叶子。
   * 坏行跳过并计数：一份树里坏一行，不该让整段历史不可读。
   */
  load(sessionId: string): TreeLoadResult {
    const cached = this.trees.get(sessionId);
    const file = this.fileOf(sessionId);
    if (cached) return { tree: cached, corrupt: 0, created: false };
    if (!fs.existsSync(file)) {
      const tree = new SessionTree({ sessionId, now: this.now });
      this.trees.set(sessionId, tree);
      return { tree, corrupt: 0, created: true };
    }
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      const tree = new SessionTree({ sessionId, now: this.now });
      this.trees.set(sessionId, tree);
      return { tree, corrupt: 1, created: true };
    }
    let corrupt = 0;
    const snapshot: TreeSnapshot = { sessionId, activeLeaf: null, entries: [], leaves: [] };
    const seen = new Set<string>();
    for (const line of text.split("\n")) {
      const raw = line.trim();
      if (!raw) continue;
      let row: JournalRow;
      try {
        row = JSON.parse(raw) as JournalRow;
      } catch {
        corrupt += 1;
        continue;
      }
      if (row.kind === "leaf") {
        snapshot.activeLeaf = row.id ?? null;
        continue;
      }
      if (row.kind === "entry" && row.entry && typeof row.entry.id === "string") {
        if (seen.has(row.entry.id)) continue; // 重复行幂等（重试写入）
        seen.add(row.entry.id);
        snapshot.entries.push(row.entry);
        continue;
      }
      corrupt += 1;
    }
    // 没有 leaf 指针行时，默认叶子 = 最后写入的条目。
    // 为什么必须兜底：正常追加不写 leaf 行（只有切分支才写）；若这里留空，
    // 重启后上下文会变成"空"，用户看到的是"历史全没了"——比丢一行数据严重得多。
    if (snapshot.activeLeaf === null && snapshot.entries.length > 0) {
      snapshot.activeLeaf = snapshot.entries[snapshot.entries.length - 1]!.id;
    }
    const tree = SessionTree.fromSnapshot(snapshot, { now: this.now });
    this.trees.set(sessionId, tree);
    return { tree, corrupt, created: false };
  }

  /** 追加一个条目并落盘（返回该条目）。 */
  append<T extends SessionEntry>(sessionId: string, append: (tree: SessionTree) => T): T {
    const { tree } = this.load(sessionId);
    const entry = append(tree);
    this.write(sessionId, { kind: "entry", entry });
    // 每次追加都同步写一条叶子指针：只写 entry 行时，恢复只能靠"最后一条"兜底，
    // 而一旦此前有过 branch（存在旧 leaf 行），旧指针会把活动叶子拉回旧分支——
    // 表现就是"新写的内容重启后消失"。指针与条目同批追加，恢复顺序天然正确。
    this.write(sessionId, { kind: "leaf", id: entry.id });
    return entry;
  }

  /** 切分支（追加一条 leaf 指针）。 */
  branch(sessionId: string, entryId: string | null): TreeSnapshot {
    const { tree } = this.load(sessionId);
    tree.branchTo(entryId);
    this.write(sessionId, { kind: "leaf", id: entryId });
    return tree.snapshot();
  }

  /** 读快照（UI 画树）。 */
  snapshot(sessionId: string): { snapshot: TreeSnapshot; corrupt: number; created: boolean } {
    const { tree, corrupt, created } = this.load(sessionId);
    return { snapshot: tree.snapshot(), corrupt, created };
  }

  /** 当前上下文（模型视角的消息序列）——用于"切分支后到底看到什么"的核对。 */
  replay(sessionId: string): ReturnType<SessionTree["replay"]> {
    return this.load(sessionId).tree.replay();
  }

  /** 会话删除：清缓存与文件。 */
  drop(sessionId: string): boolean {
    this.trees.delete(sessionId);
    try {
      const file = this.fileOf(sessionId);
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  private write(sessionId: string, row: JournalRow): void {
    const file = this.fileOf(sessionId);
    try {
      // 每行以换行结束；若文件末尾是被崩溃截断的半行（没有换行），先补一个换行再写，
      // 否则新行会粘到半行上——那会让"坏行"变成"合法行"，伪造出一条从未发生的历史。
      let prefix = "";
      try {
        const size = fs.statSync(file).size;
        if (size > 0) {
          const fd = fs.openSync(file, "r");
          try {
            const buf = Buffer.alloc(1);
            fs.readSync(fd, buf, 0, 1, size - 1);
            if (buf.toString("utf8") !== "\n") prefix = "\n";
          } finally {
            fs.closeSync(fd);
          }
        }
      } catch {
        prefix = "";
      }
      fs.appendFileSync(file, prefix + JSON.stringify(row) + "\n", "utf8");
    } catch {
      // 落盘失败不影响内存树（本次会话仍可用），但下次恢复会缺这条——由调用方决定是否提示。
    }
  }
}
