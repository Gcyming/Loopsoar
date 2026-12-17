/**
 * 桌面源的完整时间线 + 审批 + 询问。
 *
 * 三条都在网关的只读/对话面上：时间线是 view 档（只读镜像），
 * 审批与询问是 chat 档（它们是"要不要放行"的决策信息）。
 * 这一层只做映射与错误归因，不缓存——缓存会让"手机看到的"和"电脑上的"分叉。
 */
import { gatewayRequest, throwGatewayError, type DesktopConnection } from "./connection.js";

export interface TimelineMessage {
  kind: "message";
  role: "user" | "assistant";
  text: string;
  ts: number;
}

export interface TimelineTool {
  kind: "tool";
  toolCallId: string;
  name: string;
  status: "running" | "ok" | "failed";
  args: string;
  content: string;
  error?: string;
  startedAt: number;
  endedAt?: number;
}

export type TimelineItem = TimelineMessage | TimelineTool;

export interface TimelineResult {
  sessionId: string;
  items: TimelineItem[];
  truncated: boolean;
}

export interface ApprovalItem {
  requestId: string;
  toolName: string;
  target?: string;
  reason?: string;
  requestedAt?: number;
}

export interface AskItem {
  requestId: string;
  question: string;
  options: { value: string; label: string; description?: string }[];
  allowFreeText: boolean;
  multiSelect: boolean;
  expiresAt: number;
}

function asItems(raw: unknown): TimelineItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TimelineItem[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (row.kind === "message" && (row.role === "user" || row.role === "assistant") && typeof row.text === "string") {
      out.push({ kind: "message", role: row.role, text: row.text, ts: typeof row.ts === "number" ? row.ts : 0 });
      continue;
    }
    if (row.kind === "tool" && typeof row.toolCallId === "string") {
      out.push({
        kind: "tool",
        toolCallId: row.toolCallId,
        name: typeof row.name === "string" ? row.name : "tool",
        status: row.status === "ok" || row.status === "failed" ? row.status : "running",
        args: typeof row.args === "string" ? row.args : "",
        content: typeof row.content === "string" ? row.content : "",
        ...(typeof row.error === "string" ? { error: row.error } : {}),
        startedAt: typeof row.startedAt === "number" ? row.startedAt : 0,
        ...(typeof row.endedAt === "number" ? { endedAt: row.endedAt } : {}),
      });
    }
  }
  return out;
}

export async function fetchTimeline(conn: DesktopConnection, sessionId: string, fetchImpl: typeof fetch = fetch): Promise<TimelineResult> {
  if (!conn.token) throwGatewayError(401, "{}");
  const res = await gatewayRequest(conn, "/api/timeline?sessionId=" + encodeURIComponent(sessionId), {}, fetchImpl);
  if (!res.ok) throwGatewayError(res.status, res.text);
  const parsed = JSON.parse(res.text) as Record<string, unknown>;
  return {
    sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : sessionId,
    items: asItems(parsed.items),
    truncated: parsed.truncated === true,
  };
}

export async function fetchApprovals(conn: DesktopConnection, fetchImpl: typeof fetch = fetch): Promise<ApprovalItem[]> {
  if (!conn.token) return [];
  const res = await gatewayRequest(conn, "/api/approvals", {}, fetchImpl);
  if (!res.ok) return [];
  const parsed = JSON.parse(res.text) as { approvals?: unknown };
  if (!Array.isArray(parsed.approvals)) return [];
  return parsed.approvals
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .filter((row) => typeof row.requestId === "string")
    .map((row) => ({
      requestId: String(row.requestId),
      toolName: typeof row.toolName === "string" ? row.toolName : "tool",
      ...(typeof row.target === "string" ? { target: row.target } : {}),
      ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
      ...(typeof row.requestedAt === "number" ? { requestedAt: row.requestedAt } : {}),
    }));
}

export async function respondApproval(
  conn: DesktopConnection,
  requestId: string,
  choice: "allow-once" | "allow-session" | "deny",
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await gatewayRequest(conn, "/api/approvals/respond", { body: { requestId, choice } }, fetchImpl);
  if (!res.ok) throwGatewayError(res.status, res.text);
  return (JSON.parse(res.text) as { received?: boolean }).received === true;
}

export async function fetchAsks(conn: DesktopConnection, fetchImpl: typeof fetch = fetch): Promise<AskItem[]> {
  if (!conn.token) return [];
  const res = await gatewayRequest(conn, "/api/asks", {}, fetchImpl);
  if (!res.ok) return [];
  const parsed = JSON.parse(res.text) as { asks?: unknown };
  if (!Array.isArray(parsed.asks)) return [];
  return parsed.asks
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null && typeof row.requestId === "string")
    .map((row) => ({
      requestId: String(row.requestId),
      question: typeof row.question === "string" ? row.question : "",
      options: Array.isArray(row.options)
        ? row.options
            .filter((o): o is Record<string, unknown> => typeof o === "object" && o !== null)
            .map((o) => ({ value: String(o.value ?? ""), label: String(o.label ?? o.value ?? ""), ...(typeof o.description === "string" ? { description: o.description } : {}) }))
        : [],
      allowFreeText: row.allowFreeText !== false,
      multiSelect: row.multiSelect === true,
      expiresAt: typeof row.expiresAt === "number" ? row.expiresAt : 0,
    }));
}

export async function respondAsk(
  conn: DesktopConnection,
  requestId: string,
  input: { answer?: string; selected?: string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await gatewayRequest(conn, "/api/asks/respond", { body: { requestId, ...input } }, fetchImpl);
  if (!res.ok) throwGatewayError(res.status, res.text);
  return (JSON.parse(res.text) as { received?: boolean }).received === true;
}
