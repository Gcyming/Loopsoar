/**
 * 会话元数据（标题 / 改名 / 删除标记）。
 *
 * 为什么单独存一个小文件而不是写进 journal：journal 是内核事实（事件流），
 * 标题是用户侧的呈现偏好，改标题不应该产生一条内核事件（会污染投影与 seq）。
 */
import fs from "node:fs";
import path from "node:path";

export interface SessionMeta {
  title?: string;
  updatedAt?: number;
  deletedAt?: number;
  /** 会话归属的工作区（= 根目录下的子目录名）；缺省视为默认根。 */
  workspaceId?: string;
  /** 置顶时间（有值 = 置顶，值用于同组内排序）。置顶是呈现偏好，不进内核事件流。 */
  pinnedAt?: number;
}

export class SessionMetaStore {
  readonly file: string;
  private data: Record<string, SessionMeta> = {};

  constructor(private readonly dataDir: string) {
    this.file = path.join(dataDir, "sessions.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, SessionMeta>;
      if (parsed && typeof parsed === "object") this.data = parsed;
    } catch {
      // 首次启动或文件损坏：从空开始
    }
  }

  get(sessionId: string): SessionMeta {
    return this.data[sessionId] ?? {};
  }

  list(): Record<string, SessionMeta> {
    return { ...this.data };
  }

  patch(sessionId: string, patch: SessionMeta): SessionMeta {
    const next = { ...(this.data[sessionId] ?? {}), ...patch };
    this.data[sessionId] = next;
    this.save();
    return next;
  }

  /** 软删除：保留 meta 用于「已删除」判断，journal 由调用方清理。 */
  markDeleted(sessionId: string): void {
    this.patch(sessionId, { deletedAt: Date.now() });
  }

  restore(sessionId: string): void {
    const current = this.data[sessionId];
    if (!current) return;
    delete current.deletedAt;
    this.save();
  }

  private save(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // 标题写失败不影响对话
    }
  }
}
