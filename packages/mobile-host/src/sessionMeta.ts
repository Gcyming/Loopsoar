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
  /**
   * 本会话的模型覆盖（providerId + model + 推理档位）。
   *
   * 为什么必须存在会话上而不是全局设置里：
   * 全局只有一份 `llm.model`，于是「A 会话换成便宜模型」会顺手把 B 会话也换掉——
   * 用户在一个会话里做长任务、另一个会话里问快问题，两者本来该用不同模型。
   * 模型是**会话级**决策，供应商与 Key 才是设备级配置。
   *
   * 缺省（undefined）= 跟随全局设置，这样新会话仍然继承「上次用的模型」。
   */
  modelOverride?: {
    providerId?: string;
    model?: string;
    /** 推理档位（空串 = 不思考）。 */
    effort?: string;
  };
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

  /**
   * 合并会话级模型覆盖；null 表示清除该字段，全清后整个覆盖消失（回到跟随全局）。
   *
   * 放在这里而不是 server：这段"三项都可选、null 是清除、全空即删除"的合并规则
   * 是元数据语义，跟 HTTP 路由无关，也值得单测。
   */
  patchModelOverride(
    sessionId: string,
    patch: { providerId?: string | null; model?: string | null; effort?: string | null },
  ): void {
    const current = this.data[sessionId]?.modelOverride ?? {};
    const pick = (field: "providerId" | "model" | "effort"): string | undefined => {
      const next = patch[field];
      if (next === null) return undefined;
      if (next !== undefined) return next;
      return current[field];
    };
    const merged = {
      ...(pick("providerId") ? { providerId: pick("providerId") as string } : {}),
      ...(pick("model") ? { model: pick("model") as string } : {}),
      ...(pick("effort") ? { effort: pick("effort") as string } : {}),
    };
    this.patch(sessionId, {
      updatedAt: Date.now(),
      modelOverride: Object.keys(merged).length > 0 ? merged : undefined,
    });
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
