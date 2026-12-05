/**
 * 站点授权账本（纯函数）：Agent 能对哪个 origin 做什么，只有这里说了算。
 *
 * 为什么授权必须落成一份**账本**而不是一个布尔开关：
 *   · 布尔开关（"允许浏览器控制"）在长任务里粒度太粗 —— 用户想「只准读这个站」做不到；
 *   · 授权要能**过期**（一次性调试）与**撤销**（发现不对立即收回），布尔量表达不了；
 *   · 它不是每轮重新算的策略，而是用户意图的持久记录，必须可序列化、可审计（grantedBy/at）。
 *
 * 铁律：
 *   · origin 归一（协议+主机+端口，忽略路径/查询/凭据）：授权永远不按整条 URL 记，
 *     否则 https://a.com/x 与 /y 会被当成两个站点，用户在弹窗里点十几次。
 *   · 只接受 http/https：内部页/本地文件不是"站点"，永远不给授权。
 *   · 未知动作一律丢弃（不认识的字符串不能让策略层意外放行）。
 *   · 空动作 = 撤销（fail-closed：写了空数组不是"全允许"）。
 */
export type BrowserActionName = "navigate" | "read" | "type" | "click" | "upload" | "download" | "clipboard" | "payment";

const KNOWN_ACTIONS: readonly BrowserActionName[] = [
  "navigate",
  "read",
  "type",
  "click",
  "upload",
  "download",
  "clipboard",
  "payment",
];

/** 授予者：user=用户在弹窗里点的；session=会话级默认；config=设置里的默认策略。 */
export type GrantSource = "user" | "session" | "config";

export interface GrantEntry {
  /** 归一化后的 origin（唯一键）。 */
  origin: string;
  actions: BrowserActionName[];
  grantedBy: GrantSource;
  /** 授予时间（ms）。 */
  at: number;
  /** 过期时间（ms）；缺省 = 不过期。 */
  expiresAt?: number;
  /** 人读备注（例如"用户在工作台里点了一次"）。 */
  note?: string;
}

export interface GrantLedger {
  version: 1;
  entries: GrantEntry[];
}

export interface GrantParseResult {
  ledger: GrantLedger;
  /** 被跳过的行（index + 原因）：坏数据必须可见，不能静默丢授权记录。 */
  corrupt: Array<{ index: number; reason: string }>;
}

export const EMPTY_LEDGER: GrantLedger = { version: 1, entries: [] };

/**
 * 归一化 origin。
 *
 * 返回 null 表示"这不是一个可以被授权的站点"（内部页/文件/非 http/带凭据的 URL）。
 * 带凭据的 URL（https://user:pass@host）会让人误以为授权了 host，实际解析出的 origin 却带凭据，
 * 因此直接拒绝比"悄悄 strip"更安全。
 */
export function normalizeOrigin(rawUrl: string): string | null {
  const text = String(rawUrl ?? "").trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const scheme = url.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  return url.origin;
}

/** 未知动作过滤 + 去重（保持稳定顺序，便于 diff 与快照测试）。 */
export function normalizeActions(actions: readonly string[] | undefined): BrowserActionName[] {
  const seen = new Set<BrowserActionName>();
  for (const action of actions ?? []) {
    const name = String(action) as BrowserActionName;
    if (KNOWN_ACTIONS.includes(name)) seen.add(name);
  }
  return KNOWN_ACTIONS.filter((action) => seen.has(action));
}

/** 是否已过期（无 expiresAt = 永不过期）。 */
export function isExpired(entry: GrantEntry, now: number): boolean {
  return typeof entry.expiresAt === "number" && now >= entry.expiresAt;
}

/**
 * 写入/更新一条授权。
 *
 * 语义：
 *   · 同 origin 覆盖（不是合并）—— "我刚才给的"应该是唯一真相，避免越点越多权限只是累积；
 *   · actions 为空 → 删除该 origin（等价撤销）；
 *   · actions 含未知项 → 只保留已知项；全部未知 → 视为空 → 删除。
 */
export function upsertGrant(
  ledger: GrantLedger,
  input: { origin: string; actions: readonly string[]; grantedBy?: GrantSource; now: number; ttlMs?: number; note?: string },
): GrantLedger {
  const origin = normalizeOrigin(input.origin) ?? (input.origin.includes("://") ? null : normalizeOrigin(`https://${input.origin}`));
  if (!origin) return ledger;
  const actions = normalizeActions(input.actions);
  const rest = ledger.entries.filter((entry) => entry.origin !== origin);
  if (actions.length === 0) return { version: 1, entries: rest };
  const entry: GrantEntry = {
    origin,
    actions,
    grantedBy: input.grantedBy ?? "user",
    at: input.now,
    ...(typeof input.ttlMs === "number" && input.ttlMs > 0 ? { expiresAt: input.now + input.ttlMs } : {}),
    ...(input.note ? { note: input.note } : {}),
  };
  return { version: 1, entries: [...rest, entry].sort((a, b) => a.origin.localeCompare(b.origin)) };
}

/** 撤销一个站点（幂等：不存在也算成功）。 */
export function revokeGrant(ledger: GrantLedger, origin: string): GrantLedger {
  const target = normalizeOrigin(origin) ?? origin;
  return { version: 1, entries: ledger.entries.filter((entry) => entry.origin !== target) };
}

/** 清掉过期条目；返回是否发生变化（避免无谓写盘）。 */
export function pruneGrants(ledger: GrantLedger, now: number): { ledger: GrantLedger; removed: number } {
  const kept = ledger.entries.filter((entry) => !isExpired(entry, now));
  return { ledger: { version: 1, entries: kept }, removed: ledger.entries.length - kept.length };
}

/** 查询某个 origin 的授权（已过期视为没有）。 */
export function findGrant(ledger: GrantLedger, originOrUrl: string, now: number): GrantEntry | null {
  const origin = normalizeOrigin(originOrUrl) ?? originOrUrl;
  const found = ledger.entries.find((entry) => entry.origin === origin);
  if (!found || isExpired(found, now)) return null;
  return found;
}

/** 序列化为落盘 JSON（稳定排序：同一账本永远得到同一字节串）。 */
export function serializeGrants(ledger: GrantLedger): string {
  const entries = ledger.entries
    .slice()
    .sort((a, b) => a.origin.localeCompare(b.origin))
    .map((entry) => ({
      origin: entry.origin,
      actions: normalizeActions(entry.actions),
      grantedBy: entry.grantedBy,
      at: entry.at,
      ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
      ...(entry.note !== undefined ? { note: entry.note } : {}),
    }));
  return JSON.stringify({ version: 1, entries }, null, 2) + "\n";
}

/**
 * 解析落盘 JSON。
 *
 * 宽松解析是有意的：账本坏了不能让浏览器彻底不可用（fail-safe 到"没有授权"，
 * 也就是所有站点都要重新授权），但坏行必须回报给调用方，让 UI 能显示"授权记录有损坏"。
 */
export function parseGrants(text: string | null | undefined): GrantParseResult {
  if (!text || !text.trim()) return { ledger: { version: 1, entries: [] }, corrupt: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ledger: { version: 1, entries: [] }, corrupt: [{ index: -1, reason: err instanceof Error ? err.message : "JSON 解析失败" }] };
  }
  const container = raw as { entries?: unknown };
  const list = Array.isArray(container?.entries) ? container.entries : [];
  const entries: GrantEntry[] = [];
  const corrupt: Array<{ index: number; reason: string }> = [];
  list.forEach((item, index) => {
    if (!item || typeof item !== "object") {
      corrupt.push({ index, reason: "条目不是对象" });
      return;
    }
    const value = item as Record<string, unknown>;
    const origin = normalizeOrigin(String(value.origin ?? ""));
    if (!origin) {
      corrupt.push({ index, reason: `无法归一化的 origin：${String(value.origin ?? "")}` });
      return;
    }
    const actions = normalizeActions(Array.isArray(value.actions) ? (value.actions as string[]) : []);
    if (actions.length === 0) {
      corrupt.push({ index, reason: `${origin} 没有任何有效动作（已忽略）` });
      return;
    }
    const grantedBy = value.grantedBy === "session" || value.grantedBy === "config" ? value.grantedBy : "user";
    const at = typeof value.at === "number" && Number.isFinite(value.at) ? value.at : 0;
    const expiresAt = typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt) ? value.expiresAt : undefined;
    entries.push({
      origin,
      actions,
      grantedBy,
      at,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(typeof value.note === "string" && value.note ? { note: value.note } : {}),
    });
  });
  // 同 origin 重复时后者覆盖（与 upsert 语义一致），避免策略层看到两条互相矛盾的记录。
  const deduped = new Map<string, GrantEntry>();
  for (const entry of entries) deduped.set(entry.origin, entry);
  return {
    ledger: { version: 1, entries: [...deduped.values()].sort((a, b) => a.origin.localeCompare(b.origin)) },
    corrupt,
  };
}
