/**
 * 浏览器登录凭据库（CredentialStore）+ 登录表单提交前的「待保存」快照（内存）。
 *
 * 目标（参考 Chrome / Edge 密码管理器）：
 *   ① 用户登录并提交登录表单后，由页面 preload 截取「用户名 + 密码」送到主进程；
 *   ② 登录成功（发生了跳转 / 密码框消失）后弹出「保存密码？」卡片，用户同意才落盘；
 *   ③ 下次访问同一站点（同 origin）的登录界面时，提示是否直接填入已保存的账号密码。
 *
 * 安全纪律：
 *   · 密码永不明文落盘：由注入的密码后端加密（真实运行注入 Electron safeStorage：Windows DPAPI /
 *     macOS Keychain），磁盘只保存 base64 密文；系统加密不可用时拒绝保存（绝不降级写明文）；
 *   · 通道不进入受信 IPC 契约（发送者是网页 preload 而非 loopsoar:// 渲染层），但每个通道都先校验
 *            sender 必须属于 BrowserHost 管理的标签页、必须是主帧、且发送页 origin 与请求 origin 一致；
 *   · cred-list 只返回 {id, username, url, updatedAt}（永不含密码）；密码仅在同 origin 的
 *     cred-fill / cred-pending-take 响应里回传给 preload，由 preload 写入登录表单输入框；
 *   · 「待保存」快照只放内存：按 webContentsId 隔离，TTL 到期或取走即删；日志只记站点与动作，不记凭据。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface CredentialCryptoBackend {
  available: boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
}

export interface StoredCredential {
  id: string;
  /** scheme://host[:port]，小写 host（URL.origin 规范化） */
  origin: string;
  username: string;
  /** 清理过的登录页地址（同 origin、无 query / hash） */
  url: string;
  /** base64(后端密文) */
  cipher: string;
  createdAt: number;
  updatedAt: number;
}

export interface CredentialSummary {
  id: string;
  username: string;
  url: string;
  updatedAt: number;
}

export interface CredentialSecret extends CredentialSummary {
  password: string;
}

/** 管理页使用的摘要：带所属 origin，仍绝不包含密文或明文密码。 */
export interface VaultCredentialSummary extends CredentialSummary {
  origin: string;
  createdAt: number;
}

export interface PendingSubmission {
  origin: string;
  username: string;
  password: string;
  url: string;
  submittedAt: number;
}

interface CredentialsFileV1 {
  version: 1;
  entries: StoredCredential[];
}

export const MAX_USERNAME_LENGTH = 320;
export const MAX_PASSWORD_LENGTH = 4096;
export const MAX_URL_LENGTH = 2048;
export const MAX_PER_ORIGIN = 50;
export const PENDING_TTL_MS = 10 * 60 * 1000;

/** 凭据操作的可预期失败（文案可直接回给 preload 展示）。 */
export class CredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialError";
  }
}

function isStoredCredential(value: unknown): value is StoredCredential {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.origin === "string" &&
    Boolean(normalizeOrigin(v.origin)) &&
    typeof v.username === "string" &&
    typeof v.url === "string" &&
    typeof v.cipher === "string" &&
    v.cipher.length > 0 &&
    typeof v.createdAt === "number" &&
    typeof v.updatedAt === "number"
  );
}

/** 规范化 http(s) origin；非 http(s) / 不可解析返回空串。 */
export function normalizeOrigin(rawUrl: string): string {
  try {
    const url = new URL(String(rawUrl ?? ""));
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin.toLowerCase();
  } catch {
    return "";
  }
}

/** 只保留同源、去掉 query/hash 的站点地址（避免把 token/验证码之类留在库里或展示出来）。 */
export function cleanCredentialUrl(rawUrl: string, origin: string): string {
  try {
    const url = new URL(String(rawUrl ?? ""));
    if (!origin || url.origin.toLowerCase() !== origin.toLowerCase()) return origin;
    const pathname = url.pathname && url.pathname.startsWith("/") ? url.pathname : "/";
    return `${origin}${pathname}`.slice(0, MAX_URL_LENGTH);
  } catch {
    return origin;
  }
}

export interface CredentialStoreOptions {
  now?: () => number;
  maxPerOrigin?: number;
}

/** 加密凭据库：按 origin 作用域查询；写入原子替换（同目录临时文件 + rename）。 */
export class CredentialStore {
  private readonly file: string;
  private readonly backend: CredentialCryptoBackend;
  private readonly now: () => number;
  private readonly maxPerOrigin: number;
  private entries: StoredCredential[] = [];
  private loaded = false;

  constructor(file: string, backend: CredentialCryptoBackend, options?: CredentialStoreOptions) {
    this.file = file;
    this.backend = backend;
    this.now = options?.now ?? (() => Date.now());
    this.maxPerOrigin = Math.max(1, options?.maxPerOrigin ?? MAX_PER_ORIGIN);
  }

  /** 系统加密后端是否可用（不可用时拒绝保存，绝不落明文）。 */
  available(): boolean {
    return Boolean(this.backend && this.backend.available);
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.file)) return;
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<CredentialsFileV1>;
      const list = Array.isArray(parsed.entries) ? parsed.entries : [];
      this.entries = list.filter(isStoredCredential).map((entry) => ({
        ...entry,
        origin: normalizeOrigin(entry.origin) || entry.origin.toLowerCase(),
      }));
    } catch {
      // 文件损坏：当作空库；下次保存时重写。
      this.entries = [];
    }
  }

  private persist(entries: StoredCredential[] = this.entries): void {
    const payload: CredentialsFileV1 = { version: 1, entries };
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    try {
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // 清理临时文件失败不掩盖原始错误
      }
      throw err;
    }
  }

  /** 列出某 origin 的凭据摘要（不含密码），最近更新的在前。 */
  list(origin: string): CredentialSummary[] {
    this.load();
    const scope = normalizeOrigin(origin);
    if (!scope) return [];
    return this.entries
      .filter((entry) => entry.origin === scope)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((entry) => ({ id: entry.id, username: entry.username, url: entry.url, updatedAt: entry.updatedAt }));
  }

  /** 管理页：列出所有站点摘要（按站点、再按最近更新排序）；绝不返回密码或密文。 */
  listAll(): VaultCredentialSummary[] {
    this.load();
    return [...this.entries]
      .sort((a, b) => a.origin.localeCompare(b.origin) || b.updatedAt - a.updatedAt)
      .map((entry) => ({
        id: entry.id,
        origin: entry.origin,
        username: entry.username,
        url: entry.url,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      }));
  }

  /** 读取指定凭据的明文（仅同 origin）。解密失败 / 不存在抛 CredentialError。 */
  getSecret(origin: string, id: string): CredentialSecret {
    this.load();
    const scope = normalizeOrigin(origin);
    const record = scope ? this.entries.find((entry) => entry.origin === scope && entry.id === id) : undefined;
    if (!record) throw new CredentialError("未找到已保存的账号密码");
    let password: string;
    try {
      password = this.backend.decrypt(Buffer.from(record.cipher, "base64"));
    } catch {
      throw new CredentialError("密码解密失败（系统密钥可能已变化），请删除后重新保存");
    }
    return { id: record.id, username: record.username, url: record.url, updatedAt: record.updatedAt, password };
  }

  /** 保存 / 更新（同 origin + 同用户名视为同一条记录）。 */
  save(input: { origin: string; username: string; password: string; url?: string }): CredentialSummary {
    this.load();
    if (!this.available()) throw new CredentialError("系统安全存储不可用，无法保存密码");
    const origin = normalizeOrigin(input.origin);
    if (!origin) throw new CredentialError("站点地址无效，无法保存密码");
    const username = String(input.username ?? "").trim();
    if (username.length > MAX_USERNAME_LENGTH) throw new CredentialError("账号长度超出限制");
    const password = typeof input.password === "string" ? input.password : "";
    if (!password) throw new CredentialError("密码为空，无法保存");
    if (password.length > MAX_PASSWORD_LENGTH) throw new CredentialError("密码长度超出限制");
    let cipher: string;
    try {
      cipher = this.backend.encrypt(password).toString("base64");
    } catch {
      throw new CredentialError("系统加密失败，密码未保存");
    }
    const now = this.now();
    const url = cleanCredentialUrl(input.url ?? origin, origin);
    const existing = this.entries.find((entry) => entry.origin === origin && entry.username === username);
    let nextEntries = this.entries.map((entry) => ({ ...entry }));
    let record: StoredCredential;
    if (existing) {
      record = { ...existing, cipher, url, updatedAt: now };
      nextEntries = nextEntries.map((entry) => (entry.id === existing.id ? record : entry));
    } else {
      record = {
        id: crypto.randomUUID(),
        origin,
        username,
        url,
        cipher,
        createdAt: now,
        updatedAt: now,
      };
      nextEntries.push(record);
    }
    // 每站点上限：淘汰最久未更新的记录（保留刚写入的这条）。
    const sameOrigin = nextEntries.filter((entry) => entry.origin === origin);
    if (sameOrigin.length > this.maxPerOrigin) {
      const stale = sameOrigin
        .filter((entry) => entry.id !== record.id)
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, sameOrigin.length - this.maxPerOrigin);
      const drop = new Set(stale.map((entry) => entry.id));
      nextEntries = nextEntries.filter((entry) => !drop.has(entry.id));
    }
    // 先落盘成功再提交内存，写盘失败时列表/密钥摘要保持原样。
    this.persist(nextEntries);
    this.entries = nextEntries;
    return { id: record.id, username: record.username, url: record.url, updatedAt: record.updatedAt };
  }

  /** 删除指定凭据（仅同 origin）。 */
  remove(origin: string, id: string): boolean {
    this.load();
    const scope = normalizeOrigin(origin);
    if (!scope) return false;
    const nextEntries = this.entries.filter((entry) => !(entry.origin === scope && entry.id === id));
    if (nextEntries.length === this.entries.length) return false;
    this.persist(nextEntries);
    this.entries = nextEntries;
    return true;
  }

  /** 管理页按不可变 id 更新账号/密码。密码只能经加密后端写入，不离开主进程。 */
  updateById(id: string, input: { username?: string; password?: string }): VaultCredentialSummary {
    this.load();
    const record = this.entries.find((entry) => entry.id === id);
    if (!record) throw new CredentialError("未找到已保存的账号密码");
    const patch: { username?: string; password?: string } = {};
    if (input.username !== undefined) {
      const username = String(input.username).trim();
      if (username.length > MAX_USERNAME_LENGTH) throw new CredentialError("账号长度超出限制");
      if (
        username !== record.username &&
        this.entries.some((entry) => entry.id !== id && entry.origin === record.origin && entry.username === username)
      ) {
        throw new CredentialError("该站点已有同名账号，请使用其他账号名");
      }
      patch.username = username;
    }
    if (input.password !== undefined) {
      if (!this.available()) throw new CredentialError("系统安全存储不可用，无法保存密码");
      if (typeof input.password !== "string" || !input.password) throw new CredentialError("密码为空，无法保存");
      if (input.password.length > MAX_PASSWORD_LENGTH) throw new CredentialError("密码长度超出限制");
      let cipher: string;
      try {
        cipher = this.backend.encrypt(input.password).toString("base64");
      } catch {
        throw new CredentialError("系统加密失败，密码未保存");
      }
      patch.password = cipher;
    }
    if (patch.username === undefined && patch.password === undefined) throw new CredentialError("没有需要保存的修改");
    const updated: StoredCredential = {
      ...record,
      ...(patch.username !== undefined ? { username: patch.username } : {}),
      ...(patch.password !== undefined ? { cipher: patch.password } : {}),
      updatedAt: this.now(),
    };
    const nextEntries = this.entries.map((entry) => (entry.id === id ? updated : entry));
    this.persist(nextEntries);
    this.entries = nextEntries;
    return {
      id: updated.id,
      origin: updated.origin,
      username: updated.username,
      url: updated.url,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  }

  /** 管理页按 id 删除；无需页面提供 origin，也不影响其它站点的记录。 */
  removeById(id: string): boolean {
    this.load();
    const nextEntries = this.entries.filter((entry) => entry.id !== id);
    if (nextEntries.length === this.entries.length) return false;
    this.persist(nextEntries);
    this.entries = nextEntries;
    return true;
  }

}

export interface PendingSubmissionsOptions {
  now?: () => number;
  ttlMs?: number;
}

/** 「刚提交、尚未确认登录成功」的凭据快照：只在主进程内存里，按 webContentsId 隔离，取走即消费。 */
export class PendingSubmissions {
  private readonly map = new Map<number, PendingSubmission>();
  /** 最近被页面取走、等待用户在保存卡片里确认的快照；用于校验跨站跳转后的保存目标。 */
  private readonly taken = new Map<number, { origin: string; destination: string; expiresAt: number }>();
  /** 主进程观测到的主帧跳转目标（或 preload 报告的跨站 referrer）。 */
  private readonly navigation = new Map<number, { origin: string; at: number }>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries = 64;
  private readonly navigationGraceMs = 60_000;

  constructor(options?: PendingSubmissionsOptions) {
    this.now = options?.now ?? (() => Date.now());
    this.ttlMs = Math.max(1000, options?.ttlMs ?? PENDING_TTL_MS);
  }

  put(webContentsId: number, snapshot: Omit<PendingSubmission, "submittedAt">): void {
    this.sweep();
    this.taken.delete(webContentsId);
    this.navigation.delete(webContentsId);
    if (!this.map.has(webContentsId) && this.map.size >= this.maxEntries) {
      const oldest = [...this.map.entries()].sort((a, b) => a[1].submittedAt - b[1].submittedAt)[0];
      if (oldest) this.map.delete(oldest[0]);
    }
    this.map.set(webContentsId, {
      origin: snapshot.origin,
      username: snapshot.username,
      password: snapshot.password,
      url: snapshot.url,
      submittedAt: this.now(),
    });
  }

  /** 主进程监听主帧导航时登记目的地，允许同标签页跨站跳转后取回上一次提交。 */
  markNavigated(webContentsId: number, rawUrl: string): void {
    const origin = normalizeOrigin(rawUrl);
    if (!origin || !this.map.has(webContentsId)) return;
    this.navigation.set(webContentsId, { origin, at: this.now() });
  }

  /**
   * 取走该标签页的待保存快照：同 origin 直接允许；跨站登录只允许在刚发生
   * 主帧跳转到目标 origin、或新文档 referrer 明确指向原登录站点时取回。
   */
  take(webContentsId: number, origin: string, options?: { referrer?: string }): PendingSubmission | null {
    this.sweep();
    const pending = this.map.get(webContentsId);
    if (!pending) return null;
    const scope = normalizeOrigin(origin);
    if (!scope) return null;
    const now = this.now();
    const sameOrigin = pending.origin === scope;
    const watched = this.navigation.get(webContentsId);
    const navigated = Boolean(
      watched &&
      watched.origin === scope &&
      now - watched.at <= this.navigationGraceMs,
    );
    const referrer = normalizeOrigin(options?.referrer ?? "");
    const referred = Boolean(
      referrer &&
      referrer === pending.origin &&
      now - pending.submittedAt <= this.navigationGraceMs,
    );
    if (!sameOrigin && !navigated && !referred) return null;
    this.map.delete(webContentsId);
    this.navigation.delete(webContentsId);
    this.taken.delete(webContentsId);
    if (this.taken.size >= this.maxEntries) {
      const oldest = [...this.taken.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
      if (oldest) this.taken.delete(oldest[0]);
    }
    this.taken.set(webContentsId, {
      origin: pending.origin,
      destination: scope,
      expiresAt: now + this.ttlMs,
    });
    return pending;
  }

  /** 跨站跳转后的保存卡片只允许保存到原登录 origin，不能借当前页面伪造其它来源。 */
  canSaveTaken(webContentsId: number, currentOrigin: string, credentialOrigin: string): boolean {
    this.sweep();
    const current = normalizeOrigin(currentOrigin);
    const credential = normalizeOrigin(credentialOrigin);
    const record = this.taken.get(webContentsId);
    return Boolean(
      record &&
      current &&
      credential &&
      record.destination === current &&
      record.origin === credential,
    );
  }

  completeSave(webContentsId: number): void {
    this.taken.delete(webContentsId);
  }

  clear(webContentsId: number): void {
    this.map.delete(webContentsId);
    this.navigation.delete(webContentsId);
    this.taken.delete(webContentsId);
  }

  clearAll(): void {
    this.map.clear();
    this.navigation.clear();
    this.taken.clear();
  }

  size(): number {
    this.sweep();
    return this.map.size;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, pending] of this.map) {
      if (now - pending.submittedAt > this.ttlMs) this.map.delete(id);
    }
    for (const [id, entry] of this.taken) {
      if (now > entry.expiresAt) this.taken.delete(id);
    }
    for (const [id, nav] of this.navigation) {
      if (now - nav.at > this.navigationGraceMs) this.navigation.delete(id);
    }
  }
}

/* ───────────────────────── IPC 通道 ───────────────────────── */

export const CREDENTIAL_CHANNELS = {
  pendingPut: "loopsoar-browser:cred-pending-put",
  pendingTake: "loopsoar-browser:cred-pending-take",
  pendingClear: "loopsoar-browser:cred-pending-clear",
  list: "loopsoar-browser:cred-list",
  fill: "loopsoar-browser:cred-fill",
  save: "loopsoar-browser:cred-save",
  remove: "loopsoar-browser:cred-delete",
} as const;

export interface CredentialIpcEvent {
  sender: {
    id: number;
    getURL?(): string;
    mainFrame?: unknown;
    on?(event: string, listener: (...args: unknown[]) => void): unknown;
  };
  senderFrame?: { url?: string; parent?: unknown } | null;
}

export interface CredentialIpcDeps {
  /** 由 index.ts 注入真实 ipcMain；测试注入假对象。 */
  ipc: {
    handle(channel: string, listener: (event: CredentialIpcEvent, ...args: unknown[]) => unknown): void;
  };
  /** 发送者必须是 BrowserHost 管理的标签页（网页视图 webContents id）。 */
  hasWebContents(webContentsId: number): boolean;
  store: CredentialStore;
  pending: PendingSubmissions;
  /** 审计旁路：只记动作、站点与结果，绝不记用户名/密码。 */
  onAudit?: (action: string, detail: { origin: string; ok: boolean; detail?: string }) => void;
  /** 网页内的「管理已保存的密码」：只请求前台打开管理页，不传任何凭据。 */
  onOpenManager?: () => void;
}

interface SenderInfo {
  id: number;
  /** 发送帧当前 URL 的 origin（可能因导航竞态与 payload 不同，见各通道策略）。 */
  origin: string;
}

/** 非受信网页 preload 专用：请求打开密码库整页，不能读写数据。 */
export const CREDENTIAL_OPEN_MANAGER_CHANNEL = "loopsoar-browser:cred-open-manager";

function resolveSender(event: CredentialIpcEvent, hasWebContents: (id: number) => boolean): SenderInfo | null {
  const sender = event && typeof event === "object" ? event.sender : undefined;
  const id = sender && typeof sender.id === "number" ? sender.id : NaN;
  if (!Number.isInteger(id) || !hasWebContents(id)) return null;
  // 只接受主帧：登录页 preload 只在顶层文档运行，子帧没有凭据通道的使用场景。
  // WebFrameMain.parent 在主帧为 null、子帧为父帧对象；不依赖 sender.mainFrame 的对象身份。
  if (event.senderFrame === null) return null;
  if (event.senderFrame && event.senderFrame.parent) return null;
  const frameUrl = (event.senderFrame && typeof event.senderFrame.url === "string" && event.senderFrame.url) ||
    (sender && typeof sender.getURL === "function" ? sender.getURL() : "") || "";
  return { id, origin: normalizeOrigin(frameUrl) };
}

function asRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
}

function errorMessage(err: unknown): string {
  if (err instanceof CredentialError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

function reportFailure(deps: CredentialIpcDeps, action: string, origin: string, err: unknown): { ok: false; error: string } {
  const message = errorMessage(err);
  try {
    deps.onAudit?.(action, { origin, ok: false, detail: message });
  } catch {
    // 审计失败不影响返回
  }
  return { ok: false, error: message };
}

export function registerCredentialIpc(deps: CredentialIpcDeps): void {
  const { ipc, hasWebContents, store, pending } = deps;
  const navigationWatched = new WeakSet<object>();
  const watchNavigation = (event: CredentialIpcEvent, webContentsId: number): void => {
    const sender = event?.sender;
    if (!sender || typeof sender.on !== "function" || navigationWatched.has(sender)) return;
    navigationWatched.add(sender);
    sender.on("did-navigate", (_event: unknown, url: unknown) => {
      if (typeof url === "string") pending.markNavigated(webContentsId, url);
    });
  };
  const audit = (action: string, detail: { origin: string; ok: boolean; detail?: string }) => {
    try {
      deps.onAudit?.(action, detail);
    } catch {
      // 审计失败不影响业务返回
    }
  };

  const handle = (
    channel: string,
    fn: (event: CredentialIpcEvent, info: SenderInfo, payload: Record<string, unknown>) => unknown,
  ): void => {
    ipc.handle(channel, async (event, ...args: unknown[]) => {
      const info = resolveSender(event, hasWebContents);
      if (!info) return { ok: false, error: "来源不是 Loopsoar 浏览器标签页" };
      try {
        return fn(event, info, asRecord(args[0]));
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    });
  };

  ipc.handle(CREDENTIAL_OPEN_MANAGER_CHANNEL, async (event: CredentialIpcEvent) => {
    const info = resolveSender(event, hasWebContents);
    if (!info) return { ok: false, error: "来源不是 Loopsoar 浏览器标签页" };
    if (!info.origin) return { ok: false, error: "仅在网页中可打开密码库" };
    deps.onOpenManager?.();
    audit("open-manager", { origin: info.origin, ok: true });
    return { ok: true };
  });

  /**
   * 取「请求动作针对的 origin」并校验与发送页一致。
   * allowFrameMismatch=true 仅用于提交瞬间：页面可能正在跳转，senderFrame.url 已是下一跳，
   * 此时 origin 以 preload 报告的文档地址为准（preload 不向页面暴露 IPC，页面无法伪造调用）。
   */
  const targetOrigin = (info: SenderInfo, payload: Record<string, unknown>, allowFrameMismatch: boolean): string => {
    const rawUrl = typeof payload.url === "string" ? payload.url : "";
    const origin = normalizeOrigin(rawUrl);
    if (!origin) throw new CredentialError("页面地址无效");
    if (!allowFrameMismatch && (!info.origin || info.origin !== origin)) {
      throw new CredentialError("页面来源不匹配，已拒绝");
    }
    return origin;
  };

  handle(CREDENTIAL_CHANNELS.pendingPut, (event, info, payload) => {
    let origin = "";
    try {
      origin = targetOrigin(info, payload, true);
      const username = typeof payload.username === "string" ? payload.username.trim() : "";
      const password = typeof payload.password === "string" ? payload.password : "";
      if (username.length > MAX_USERNAME_LENGTH) throw new CredentialError("账号长度超出限制");
      if (!password) throw new CredentialError("密码为空");
      if (password.length > MAX_PASSWORD_LENGTH) throw new CredentialError("密码长度超出限制");
      const rawUrl = typeof payload.url === "string" ? payload.url : origin;
      pending.put(info.id, { origin, username, password, url: cleanCredentialUrl(rawUrl, origin) });
      watchNavigation(event, info.id);
      audit("pending-put", { origin, ok: true });
      return { ok: true };
    } catch (err) {
      return reportFailure(deps, "pending-put", origin, err);
    }
  });

  handle(CREDENTIAL_CHANNELS.pendingTake, (_event, info, payload) => {
    let origin = "";
    try {
      origin = targetOrigin(info, payload, false);
      const taken = pending.take(info.id, origin, {
        ...(typeof payload.referrer === "string" ? { referrer: payload.referrer } : {}),
      });
      audit("pending-take", { origin, ok: true, detail: taken ? "found" : "empty" });
      return {
        ok: true,
        pending: taken ? {
          origin: taken.origin,
          username: taken.username,
          password: taken.password,
          url: taken.url,
        } : null,
      };
    } catch (err) {
      return reportFailure(deps, "pending-take", origin, err);
    }
  });

  handle(CREDENTIAL_CHANNELS.pendingClear, (_event, info) => {
    pending.clear(info.id);
    return { ok: true };
  });

  handle(CREDENTIAL_CHANNELS.list, (_event, info, payload) => {
    let origin = "";
    try {
      origin = targetOrigin(info, payload, false);
      return { ok: true, available: store.available(), entries: store.list(origin) };
    } catch (err) {
      return reportFailure(deps, "list", origin, err);
    }
  });

  handle(CREDENTIAL_CHANNELS.fill, (_event, info, payload) => {
    let origin = "";
    try {
      origin = targetOrigin(info, payload, false);
      const id = typeof payload.id === "string" ? payload.id : "";
      if (!id || id.length > 128) throw new CredentialError("凭据标识无效");
      const secret = store.getSecret(origin, id);
      audit("fill", { origin, ok: true });
      return { ok: true, id: secret.id, username: secret.username, password: secret.password };
    } catch (err) {
      return reportFailure(deps, "fill", origin, err);
    }
  });

  handle(CREDENTIAL_CHANNELS.save, (_event, info, payload) => {
    let origin = "";
    try {
      origin = normalizeOrigin(typeof payload.url === "string" ? payload.url : "");
      if (!origin) throw new CredentialError("页面地址无效");
      if (info.origin !== origin && !pending.canSaveTaken(info.id, info.origin, origin)) {
        throw new CredentialError("页面来源不匹配，已拒绝");
      }
      const username = typeof payload.username === "string" ? payload.username : "";
      const password = typeof payload.password === "string" ? payload.password : "";
      const rawUrl = typeof payload.url === "string" ? payload.url : origin;
      const entry = store.save({ origin, username, password, url: rawUrl });
      pending.completeSave(info.id);
      audit("save", { origin, ok: true });
      return { ok: true, entry };
    } catch (err) {
      return reportFailure(deps, "save", origin, err);
    }
  });

  handle(CREDENTIAL_CHANNELS.remove, (_event, info, payload) => {
    let origin = "";
    try {
      origin = targetOrigin(info, payload, false);
      const id = typeof payload.id === "string" ? payload.id : "";
      if (!id || id.length > 128) throw new CredentialError("凭据标识无效");
      const removed = store.remove(origin, id);
      audit("remove", { origin, ok: true, detail: removed ? "removed" : "missing" });
      return { ok: true, removed };
    } catch (err) {
      return reportFailure(deps, "remove", origin, err);
    }
  });
}
