/**
 * ask_user（选项提问）相关类型。
 *
 * 为什么从 types.d.ts 拆出来：那个声明文件已经顶到架构守卫的 1400 行预算，
 * 继续堆「决策分叉」的选项/回答结构会把它推过红线；类型独立成模块后再由 types.d.ts 转发。
 */

/** 一个结构化选项：label 是动作，description 是选择它的后果/代价。 */
export interface AskUserOption {
  label: string;
  description?: string;
  /** 回传给模型的稳定值（缺省 = label）。 */
  value?: string;
  /** 模型推荐项（最多一个；UI 显示「推荐」）。 */
  recommended?: boolean;
}

/** 渲染层回填的答复：单选 choice / 多选 choices / 自填 answer / 跳过 skipped。 */
export interface AskUserReply {
  answer?: string;
  choice?: string;
  choices?: string[];
  skipped?: boolean;
}

/** 渲染层答复 → ask:respond 负载：只带真正给出的字段（取消由调用方传 null 处理）。 */
export function toAskRespondPayload(
  requestId: string,
  reply: AskUserReply,
): { requestId: string; answer?: string; choice?: string; choices?: string[]; skipped?: boolean } {
  return {
    requestId,
    ...(reply.answer ? { answer: reply.answer } : {}),
    ...(reply.choice ? { choice: reply.choice } : {}),
    ...(reply.choices && reply.choices.length > 0 ? { choices: reply.choices } : {}),
    ...(reply.skipped === true ? { skipped: true } : {}),
  };
}

/** ask:user 事件负载（工具挂起等人回答；渲染层弹窗）。 */
export interface AskUserRequest {
  requestId: string;
  question: string;
  /** 决策分类徽章（如「部署方案」）。 */
  header?: string;
  /** 可选项（最多 8 个；点选即回答；兼容旧壳层的 string[]）。 */
  options?: AskUserOption[] | string[];
  /** 多选：多个方向可同时成立（需要用户点「确认选择」）。 */
  multiSelect?: boolean;
  /** 是否允许自由文本（缺省语义：允许；永远保留「其他」出口）。 */
  allowFreeText?: boolean;
  /** 归属会话：缺失表示「当前会话」（兼容旧壳层）；有值时只在对应会话里弹窗。 */
  sessionId?: string;
  /** 语义：普通提问 / 敏感步骤确认（决定弹窗的视觉与按钮文案）。 */
  kind?: "ask" | "sensitive";
  /** 敏感确认的标题。 */
  title?: string;
  /** 敏感确认的上下文行（操作 / 目标 / 原因 / 页面）。 */
  detail?: { label: string; value: string }[];
  /** 到期时刻（ms）：用于倒计时与到期自动收起。 */
  expiresAt?: number;
}

const MAX_ASK_OPTIONS = 8;

/** 把 ask:user 里的字符串 / 结构化选项统一成 UI 可渲染的安全形状。 */
export function normalizeAskUserOptions(raw: unknown): AskUserOption[] {
  if (!Array.isArray(raw)) return [];
  const options: AskUserOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const record =
      item && typeof item === "object"
        ? (item as Record<string, unknown>)
        : null;
    const label = (
      typeof item === "string"
        ? item
        : typeof record?.label === "string"
          ? record.label
          : ""
    ).trim().slice(0, 200);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const description =
      record && typeof record.description === "string"
        ? record.description.trim().slice(0, 300)
        : "";
    const value =
      record && typeof record.value === "string"
        ? record.value.trim().slice(0, 200)
        : "";
    options.push({
      label,
      ...(description ? { description } : {}),
      ...(value ? { value } : {}),
      ...(record?.recommended === true ? { recommended: true } : {}),
    });
    if (options.length >= MAX_ASK_OPTIONS) break;
  }
  return options;
}

/**
 * 校验 ask:user 事件负载。结构化选项、header、multiSelect 都必须保留；
 * 旧壳层仍可只发字符串选项或没有选项的纯文本问题。
 */
export function normalizeAskUserRequest(raw: unknown): AskUserRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const requestId =
    typeof record.requestId === "string" ? record.requestId.trim().slice(0, 120) : "";
  const question =
    typeof record.question === "string" ? record.question.trim().slice(0, 2000) : "";
  if (!requestId || !question) return null;

  const options = normalizeAskUserOptions(record.options);
  const header =
    typeof record.header === "string" ? record.header.trim().slice(0, 24) : "";
  const sessionId =
    typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const title =
    typeof record.title === "string" ? record.title.trim().slice(0, 200) : "";
  const detail = Array.isArray(record.detail)
    ? record.detail
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const item = row as Record<string, unknown>;
          const label = typeof item.label === "string" ? item.label.trim() : "";
          const value = typeof item.value === "string" ? item.value.trim() : "";
          return label && value ? { label, value } : null;
        })
        .filter((row): row is { label: string; value: string } => row !== null)
        .slice(0, 8)
    : [];
  const kind =
    record.kind === "ask" || record.kind === "sensitive"
      ? record.kind
      : undefined;

  return {
    requestId,
    question,
    ...(header ? { header } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(record.multiSelect === true ? { multiSelect: true } : {}),
    ...(typeof record.allowFreeText === "boolean" ? { allowFreeText: record.allowFreeText } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(kind ? { kind } : {}),
    ...(title ? { title } : {}),
    ...(detail.length > 0 ? { detail } : {}),
    ...(typeof record.expiresAt === "number" && Number.isFinite(record.expiresAt)
      ? { expiresAt: record.expiresAt }
      : {}),
  };
}
