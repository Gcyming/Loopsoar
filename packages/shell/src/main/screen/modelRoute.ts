export type ScreenRoute = readonly [
  run: string,
  provider: string,
  endpoint: string,
  model: string,
  scope: string,
  data: string,
];

export const SCREEN_ROUTE_DATA = "masked-image+summary+goal";

export interface ScreenDisclosurePreview {
  readonly mime: "image/jpeg";
  readonly base64: string;
}

export interface ScreenPendingDisclosure {
  readonly requestId: string;
  readonly runId: string;
  readonly route: ScreenRoute;
  readonly preview: ScreenDisclosurePreview;
  readonly summary: string;
  readonly expiresAt: number;
}

export interface ScreenDisclosureTableOptions {
  readonly now?: () => number;
  readonly id?: () => string;
  readonly requestTtlMs?: number;
  readonly grantTtlMs?: number;
  readonly onExpired?: (runId: string) => void;
}

interface PendingEntry extends ScreenPendingDisclosure {
  timer: ReturnType<typeof setTimeout> | null;
}

interface GrantEntry {
  readonly route: ScreenRoute;
  readonly until: number;
}

const MAX_REQUEST_TTL_MS = 180_000;
const MAX_GRANT_TTL_MS = 10 * 60_000;
const MAX_PREVIEW_BASE64 = 2_000_000;
const MAX_SUMMARY = 1_200;

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validRoute(route: readonly string[]): route is ScreenRoute {
  return route.length === 6 && route.every(nonEmpty);
}

/** 完整路由逐字段相等且未过期；空字段、未知长度和恰好到期都拒绝。 */
export function permits(
  grant: ScreenRoute,
  active: ScreenRoute,
  now: number,
  until: number,
): boolean {
  return (
    Number.isFinite(now) &&
    Number.isFinite(until) &&
    now < until &&
    grant.length === active.length &&
    validRoute(grant) &&
    grant.every((value, index) => value === active[index])
  );
}

/** 按实际客户端请求路径规范化，避免供应商同地址换模型/路径后沿用旧授权。 */
export function canonicalScreenEndpoint(
  baseUrl: string,
  apiFormat: "auto" | "openai" | "anthropic" = "auto",
): string {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!clean) throw new Error("SCREEN_ENDPOINT_EMPTY");
  const format =
    apiFormat === "anthropic" ||
    (apiFormat === "auto" && /anthropic|claude/i.test(clean))
      ? "anthropic"
      : "openai";
  const raw =
    format === "anthropic"
      ? `${clean.replace(/\/v1$/i, "")}/messages`
      : `${clean}/chat/completions`;
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("SCREEN_ENDPOINT_PROTOCOL");
  }
  if (url.username || url.password || url.search) {
    throw new Error("SCREEN_ENDPOINT_UNSAFE");
  }
  url.hash = "";
  return url.toString();
}

/** 仅精确回环主机视为本地；域名后缀、代理地址和带凭据 URL 都不算。 */
export function isLocalScreenEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      return false;
    }
    const host = url.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * 云端披露的本机一次性确认表：预览只保存在主进程和本机 owner 事件中，
 * 授权只绑定当前 run 的完整路由，拒绝/过期/换模型/换范围立即失效。
 */
export class ScreenDisclosureTable {
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly requestTtlMs: number;
  private readonly grantTtlMs: number;
  private readonly pendingById = new Map<string, PendingEntry>();
  private readonly grants = new Map<string, GrantEntry>();
  private serial = 0;

  constructor(private readonly options: ScreenDisclosureTableOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.id = options.id ?? (() => `disclosure-${Date.now().toString(36)}-${++this.serial}`);
    this.requestTtlMs = Math.max(1, Math.min(MAX_REQUEST_TTL_MS, Math.floor(options.requestTtlMs ?? MAX_REQUEST_TTL_MS)));
    this.grantTtlMs = Math.max(1, Math.min(MAX_GRANT_TTL_MS, Math.floor(options.grantTtlMs ?? MAX_GRANT_TTL_MS)));
  }

  request(input: {
    readonly runId: string;
    readonly route: ScreenRoute;
    readonly preview: ScreenDisclosurePreview;
    readonly summary: string;
  }): ScreenPendingDisclosure {
    if (
      !nonEmpty(input.runId) ||
      !validRoute(input.route) ||
      input.route[0] !== input.runId ||
      input.preview.mime !== "image/jpeg" ||
      !nonEmpty(input.preview.base64) ||
      input.preview.base64.length > MAX_PREVIEW_BASE64
    ) {
      throw new Error("SCREEN_DISCLOSURE_INVALID");
    }
    this.invalidateRun(input.runId);
    let requestId = this.id();
    while (!requestId || this.pendingById.has(requestId)) {
      requestId = `${this.id()}-${++this.serial}`;
    }
    const expiresAt = this.now() + this.requestTtlMs;
    const entry: PendingEntry = {
      requestId,
      runId: input.runId,
      route: input.route,
      preview: {
        mime: "image/jpeg",
        base64: input.preview.base64,
      },
      summary: input.summary.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, MAX_SUMMARY),
      expiresAt,
      timer: null,
    };
    entry.timer = setTimeout(() => {
      if (this.pendingById.get(requestId) !== entry) return;
      this.pendingById.delete(requestId);
      try {
        this.options.onExpired?.(entry.runId);
      } catch {
        // 回调失败不恢复过期披露。
      }
    }, this.requestTtlMs);
    entry.timer.unref?.();
    this.pendingById.set(requestId, entry);
    return this.publicEntry(entry);
  }

  answer(
    runId: string,
    requestId: string,
    decision: "allowOnce" | "deny",
    now = this.now(),
  ): boolean {
    const entry = this.pendingById.get(requestId);
    if (!entry || entry.runId !== runId) return false;
    if (now >= entry.expiresAt) {
      this.remove(entry);
      try {
        this.options.onExpired?.(runId);
      } catch {
        // 过期处理保持 fail-closed。
      }
      return false;
    }
    this.remove(entry);
    if (decision === "allowOnce") {
      this.grants.set(runId, {
        route: entry.route,
        until: now + Math.min(this.grantTtlMs, MAX_GRANT_TTL_MS),
      });
    }
    return true;
  }

  permits(runId: string, active: ScreenRoute, now = this.now()): boolean {
    const grant = this.grants.get(runId);
    return Boolean(grant && permits(grant.route, active, now, grant.until));
  }

  grantUntil(runId: string): number | undefined {
    return this.grants.get(runId)?.until;
  }

  pending(): ScreenPendingDisclosure[] {
    return [...this.pendingById.values()].map((entry) => this.publicEntry(entry));
  }

  invalidateRun(runId: string): void {
    for (const entry of [...this.pendingById.values()]) {
      if (entry.runId === runId) this.remove(entry);
    }
    this.grants.delete(runId);
  }

  clear(): void {
    for (const entry of [...this.pendingById.values()]) this.remove(entry);
    this.grants.clear();
  }

  private publicEntry(entry: PendingEntry): ScreenPendingDisclosure {
    return {
      requestId: entry.requestId,
      runId: entry.runId,
      route: entry.route,
      preview: entry.preview,
      summary: entry.summary,
      expiresAt: entry.expiresAt,
    };
  }

  private remove(entry: PendingEntry): void {
    this.pendingById.delete(entry.requestId);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }
}
