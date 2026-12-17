/**
 * 桌面源的模型 / 工作区：读 PC 的供应商清单，并允许切换（写操作，chat 档）。
 */
import { ACCESS_BLOCKED_MESSAGE, gatewayRequest, looksLikeHtml, throwGatewayError, type DesktopConnection } from "./connection.js";

export interface ModelEntry { id: string; contextWindow?: number | null; maxOutputTokens?: number | null; thinking?: boolean; thinkingEfforts?: string[] }
export interface ProviderEntry { id: string; name: string; baseUrl: string; model: string; models: ModelEntry[] }
export interface ModelsResult { providers: ProviderEntry[]; activeId: string | null; effort: string | null }

export async function fetchModels(conn: DesktopConnection, fetchImpl: typeof fetch = fetch): Promise<ModelsResult> {
  const res = await gatewayRequest(conn, "/api/models", {}, fetchImpl);
  if (looksLikeHtml(res.text)) throw new Error(ACCESS_BLOCKED_MESSAGE);
  if (!res.ok) throwGatewayError(res.status, res.text);
  const parsed = JSON.parse(res.text) as { providers?: unknown; activeId?: unknown; effort?: unknown };
  const providers = Array.isArray(parsed.providers)
    ? parsed.providers
        .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
        .map((p) => ({
          id: String(p.id ?? ""),
          name: typeof p.name === "string" ? p.name : String(p.id ?? ""),
          baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : "",
          model: typeof p.model === "string" ? p.model : "",
          models: Array.isArray(p.models)
            ? p.models.filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null).map((m) => ({
                id: String(m.id ?? ""),
                ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
                ...(typeof m.maxOutputTokens === "number" ? { maxOutputTokens: m.maxOutputTokens } : {}),
                ...(m.thinking === true ? { thinking: true } : {}),
                ...(Array.isArray(m.thinkingEfforts) ? { thinkingEfforts: m.thinkingEfforts.filter((e): e is string => typeof e === "string") } : {}),
              }))
            : [],
        }))
    : [];
  return {
    providers,
    activeId: typeof parsed.activeId === "string" ? parsed.activeId : null,
    effort: typeof parsed.effort === "string" ? parsed.effort : null,
  };
}

export async function setActiveModel(
  conn: DesktopConnection,
  input: { providerId: string; model?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; model: string | null }> {
  const res = await gatewayRequest(conn, "/api/models/active", { method: "POST", body: input }, fetchImpl);
  if (looksLikeHtml(res.text)) throw new Error(ACCESS_BLOCKED_MESSAGE);
  if (!res.ok) throwGatewayError(res.status, res.text);
  const parsed = JSON.parse(res.text) as { ok?: boolean; model?: unknown };
  return { ok: parsed.ok === true, model: typeof parsed.model === "string" ? parsed.model : null };
}

export async function fetchWorkspaceNames(conn: DesktopConnection, fetchImpl: typeof fetch = fetch): Promise<{ id: string; name: string }[]> {
  const res = await gatewayRequest(conn, "/api/workspaces", {}, fetchImpl);
  if (!res.ok || looksLikeHtml(res.text)) return [];
  const parsed = JSON.parse(res.text) as { workspaces?: unknown };
  if (!Array.isArray(parsed.workspaces)) return [];
  return parsed.workspaces
    .filter((w): w is Record<string, unknown> => typeof w === "object" && w !== null && typeof w.id === "string")
    .map((w) => ({ id: String(w.id), name: typeof w.name === "string" ? w.name : String(w.id) }));
}
