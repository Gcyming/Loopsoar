/**
 * 远程访问三档模式（view / chat / full）——纯逻辑，零 I/O。
 *
 * 为什么必须分档：远程连接的真正内容是「把这台机器交出去」。只有一个开关时，
 * 密码泄露 = 机器沦陷。而实际使用是有层次的：看一眼屏幕 → 说句话 → 让它跑构建。
 * 把这三件事拆成三档，泄露的后果就降到「最多看到屏幕」。
 *
 * 三档对齐内核的沙箱等级（core/sandbox.ts 的 L0-L5，单一产地，不另造一套）：
 *   L0 纯读取 / L1 查看信息  → view
 *   L2 改文件                 → chat（改文件由本机 Agent 在权限体系内完成，远程侧不直接写盘）
 *   L3 执行命令 / L4 网络      → full
 *   L5 系统操作               → 永远拒绝（full 也不行，由沙箱层兜底，本模块不放松它）
 *
 * 升档规则（整套机制的安全基石）：
 *   · 降档 / 平档：随时生效，免确认；
 *   · 升到 chat：免批准。对话本身不直接执行危险动作，真正的执行仍由本机权限体系（沙箱 + 确认）把关；
 *   · 升到 full：**必须本机批准**。远程侧只能「申请」，拿到的是 pending 的时间摘要；
 *     批准码只落在本机可读的 pending 存储里，status() 永远不回传它。
 *     于是「密码泄露 ≠ 机器沦陷」——攻击者拿不到码，也逼不出码。
 *
 * 为什么批准码不走 HTTP：同一台机器上任何进程都能打本地端口，远程侧被攻陷后
 * 它自己就能调一个 /approve 端点。真正需要的是「只有能交互访问这台机器的人才能批准」，
 * 所以批准是**本机动作**（桌面端设置页 / 命令行工具），不是网络端点。
 *
 * 空闲降级：full 30 分钟无远程请求 → chat；chat 2 小时 → view。view 不再降。
 * 检查发生在每个请求进来时（touch + checkIdle），不需要定时器——
 * 定时器会在机器休眠/时钟跳变时给出难以复现的行为。
 */
import type { SandboxLevel } from "../sandbox.js";

export const ACCESS_MODES = ["view", "chat", "full"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export function isAccessMode(value: unknown): value is AccessMode {
  return typeof value === "string" && (ACCESS_MODES as readonly string[]).includes(value);
}

/** 档位元信息；level 是它能触达的最高沙箱等级（L5 永远达不到）。 */
export interface AccessModeMeta {
  /** 对应内核沙箱等级上限。 */
  level: SandboxLevel;
  /** 中文短标签（UI 徽标用）。 */
  label: string;
  /** 一句话说明（设置页显示）。 */
  desc: string;
  /** 无远程请求多久后降档；0 = 不降。 */
  idleTimeoutMs: number;
  /** 升到该档是否需要本机批准。 */
  requiresLocalApproval: boolean;
}

export const ACCESS_MODE_META: Record<AccessMode, AccessModeMeta> = {
  view: {
    level: 1,
    label: "只能看",
    desc: "截图、系统状态、读文件、列目录、进程列表。不改动任何东西。",
    idleTimeoutMs: 0,
    requiresLocalApproval: false,
  },
  chat: {
    level: 2,
    label: "对话",
    desc: "在只读基础上可与本机 Agent 对话、审批它的工具调用。命令与写盘仍由本机权限体系把关。",
    idleTimeoutMs: 2 * 60 * 60 * 1000,
    requiresLocalApproval: false,
  },
  full: {
    level: 4,
    label: "全权",
    desc: "在对话基础上可执行命令、写文件、注入鼠标键盘。L5 系统操作仍拒绝。",
    idleTimeoutMs: 30 * 60 * 1000,
    requiresLocalApproval: true,
  },
};

export function modeRank(mode: AccessMode): number {
  return ACCESS_MODES.indexOf(mode);
}

/** 当前档位是否覆盖所需档位。未知档位一律 false（fail-closed）。 */
export function modeAllows(current: unknown, required: AccessMode): boolean {
  if (!isAccessMode(current)) return false;
  return modeRank(current) >= modeRank(required);
}

/** 沙箱等级是否在档位能力范围内（供工具层判 level 用）。 */
export function levelAllows(mode: AccessMode, level: SandboxLevel): boolean {
  if (level >= 5) return false; // L5 系统操作：任何档位都不放行
  return ACCESS_MODE_META[mode].level >= level;
}

/**
 * 端点 → 所需最低档位。
 *
 * 为什么用「最低档位」而不是「权限列表」：远程侧要能一眼看出「我现在这档能干什么」，
 * 单一数字最直观；细粒度差异化留给沙箱（同一条命令在 full 档仍要过 L3 确认）。
 * 未登记的端点一律按 full 处理（fail-closed）——加端点时忘了登记，代价应当是「要多批准一次」，
 * 不是「默认放开」。
 */
export const ENDPOINT_REQUIRES: Record<string, AccessMode> = {
  "/health": "view",
  "/api/lock-status": "view",
  "/api/info": "view",
  "/api/login": "view",
  "/api/logout": "view",
  "/api/screenshot": "view",
  "/api/processes": "view",
  "/api/read-file": "view",
  "/api/list-dir": "view",
  "/api/mode": "view", // 查询随时；切换在控制器内部再判
  "/api/device/status": "view",
  "/api/device/request": "view",
  "/api/chat": "chat",
  "/api/exec": "full",
  "/api/write-file": "full",
  "/api/input": "full",
  "/ws": "full", // PTY 等价于执行任意命令
};

/** 长路径前缀登记（/api/read-file?path=… 这类带查询的）。 */
const PREFIX_REQUIRES: { prefix: string; required: AccessMode }[] = [
  { prefix: "/api/device/", required: "view" },
  { prefix: "/api/memory", required: "chat" },
  { prefix: "/api/session", required: "chat" },
  { prefix: "/ws/terminal", required: "full" },
];

/** 取某路径所需档位：精确 → 前缀 → 兜底 full。 */
export function requiredModeFor(path: string): AccessMode {
  const bare = path.split("?")[0].split("#")[0];
  const exact = ENDPOINT_REQUIRES[bare];
  if (exact) return exact;
  for (const row of PREFIX_REQUIRES) {
    if (bare.startsWith(row.prefix)) return row.required;
  }
  return "full";
}

/** 持久化端口：core 不碰文件系统，两端各自实现（桌面 shell / 手机宿主）。 */
export interface AccessStore {
  /** 读当前档位；null = 尚未落盘（首次启动）。 */
  readState(): { mode: unknown; since: unknown } | null;
  saveState(state: { mode: AccessMode; since: number }): void;
  /** 读本机待批准申请；null = 无。**只在本机可读，绝不随网络响应外发。** */
  readPending(): unknown | null;
  savePending(pending: AccessPendingApproval | null): void;
}

/** 待批准申请。code 只在本机可见。 */
export interface AccessPendingApproval {
  /** 6 位数字批准码。 */
  code: string;
  requestedAt: number;
  expiresAt: number;
  /** 申请方标识（IP / 设备名），仅用于本机辨认「是谁在申请」。 */
  requester?: string;
}

/** 对远程侧可见的 pending 摘要（**故意不含 code**）。 */
export interface PendingSummary {
  requestedAt: number;
  expiresAt: number;
  requester?: string;
}

export interface AccessStatus {
  mode: AccessMode;
  label: string;
  desc: string;
  level: SandboxLevel;
  since: number;
  idleTimeoutMs: number;
  pending: PendingSummary | null;
}

export type RequestOutcome =
  | { ok: true; mode: AccessMode; changed: boolean }
  | { ok: false; code: "unknown_mode"; message: string }
  | { ok: false; code: "local_approval_required"; pending: PendingSummary; message: string };

export type ApproveOutcome =
  | { ok: true; mode: AccessMode }
  | { ok: false; code: "no_pending" | "expired" | "bad_code"; message: string; remaining?: number };

export interface AccessControllerOptions {
  /** 待批准申请有效期（默认 5 分钟；到期自动作废，必须重新申请）。 */
  pendingTtlMs?: number;
  /** 批准码连续错误上限，超过即作废本次申请（默认 5）。 */
  maxCodeAttempts?: number;
  /** 时钟注入（测试用固定时间）。 */
  now?: () => number;
  /** 批准码生成（测试用确定性序列）。 */
  genCode?: () => string;
  log?: (line: string) => void;
}

const DEFAULT_PENDING_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_CODE_ATTEMPTS = 5;

function sixDigits(): string {
  return String(Math.floor(Math.random() * 900000) + 100000);
}

/**
 * 三档控制器。
 *
 * 状态来源只有一个：store 落盘的文件。内存里的是**缓存**，每次读都按 store 校正，
 * 于是「本机批准工具改了文件 → 下一个请求生效」不需要重启，也不需要 IPC 通知。
 */
export class AccessModeController {
  private readonly store: AccessStore;
  private readonly pendingTtlMs: number;
  private readonly maxCodeAttempts: number;
  private readonly now: () => number;
  private readonly genCode: () => string;
  private readonly log: (line: string) => void;
  private state: { mode: AccessMode; since: number; lastActiveAt: number };
  private pending: AccessPendingApproval | null;
  private codeAttempts = 0;

  constructor(store: AccessStore, options: AccessControllerOptions = {}) {
    this.store = store;
    this.pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
    this.maxCodeAttempts = options.maxCodeAttempts ?? DEFAULT_MAX_CODE_ATTEMPTS;
    this.now = options.now ?? (() => Date.now());
    this.genCode = options.genCode ?? sixDigits;
    this.log = options.log ?? (() => {});
    const loaded = this.#loadState();
    this.state = { ...loaded, lastActiveAt: this.now() };
    this.pending = this.#loadPending();
  }

  #loadState(): { mode: AccessMode; since: number } {
    const raw = this.store.readState();
    if (raw && isAccessMode(raw.mode)) {
      const since = typeof raw.since === "number" ? raw.since : this.now();
      return { mode: raw.mode, since };
    }
    // 首次启动：view（fail-closed，绝不以 full 开局）
    return { mode: "view", since: this.now() };
  }

  #loadPending(): AccessPendingApproval | null {
    const raw = this.store.readPending();
    if (!raw || typeof raw !== "object") return null;
    const p = raw as Partial<AccessPendingApproval>;
    if (typeof p.code !== "string" || p.code.length === 0) return null;
    if (typeof p.expiresAt !== "number" || typeof p.requestedAt !== "number") return null;
    return {
      code: p.code,
      requestedAt: p.requestedAt,
      expiresAt: p.expiresAt,
      ...(typeof p.requester === "string" ? { requester: p.requester } : {}),
    };
  }

  /** 用 store 校正内存缓存（本机改文件后下一个请求即生效）。 */
  #refresh(): void {
    const disk = this.store.readState();
    if (disk && isAccessMode(disk.mode)) {
      const since = typeof disk.since === "number" ? disk.since : this.state.since;
      if (disk.mode !== this.state.mode || since !== this.state.since) {
        this.log("[device] 档位被本机修改：" + this.state.mode + " → " + disk.mode);
        this.state = { mode: disk.mode, since, lastActiveAt: this.now() };
      }
    }
    this.pending = this.#loadPending();
  }

  #saveState(): void {
    this.store.saveState({ mode: this.state.mode, since: this.state.since });
  }

  #set(mode: AccessMode, reason: string): void {
    if (this.state.mode === mode) return;
    this.log("[device] " + this.state.mode + " → " + mode + "（" + reason + "）");
    this.state = { mode, since: this.now(), lastActiveAt: this.now() };
    this.#saveState();
  }

  /**
   * 每个远程请求调用：刷新外部改动 → **先判空闲降级** → 再续命。
   *
   * 顺序是语义，不是风格：若先写 lastActiveAt 再 checkIdle，idle 恒为 0，
   * 空闲降级永远不会发生——「用户忘了降档」这条防线会静默失效。
   * 交接包里的原实现就是先续命后判空闲（mode.mjs 的 current()），
   * 它的降级只在直接调 checkIdle() 时成立，走请求路径时形同虚设。
   */
  touch(): AccessMode {
    this.#refresh();
    this.checkIdle();
    this.state.lastActiveAt = this.now();
    return this.state.mode;
  }

  /** 空闲降级；返回是否发生了降级。 */
  checkIdle(): boolean {
    const meta = ACCESS_MODE_META[this.state.mode];
    if (!meta || meta.idleTimeoutMs <= 0) return false;
    const idle = this.now() - this.state.lastActiveAt;
    if (idle < meta.idleTimeoutMs) return false;
    // full 降回 chat（对话没危险，执行权限才需要重新确认），chat 降到 view。
    const next: AccessMode = this.state.mode === "full" ? "chat" : "view";
    this.log("[device] 空闲 " + Math.round(idle / 60000) + " 分钟，" + this.state.mode + " → " + next);
    this.#set(next, "空闲降级");
    return true;
  }

  /** 当前档位（含空闲判定，不改 pending）。 */
  current(): AccessMode {
    this.#refresh();
    this.checkIdle();
    return this.state.mode;
  }

  /** 对远程侧可见的状态快照——**永不含批准码**。 */
  status(): AccessStatus {
    const mode = this.current();
    const meta = ACCESS_MODE_META[mode];
    const pending =
      this.pending && this.pending.expiresAt > this.now()
        ? {
            requestedAt: this.pending.requestedAt,
            expiresAt: this.pending.expiresAt,
            ...(this.pending.requester ? { requester: this.pending.requester } : {}),
          }
        : null;
    return {
      mode,
      label: meta.label,
      desc: meta.desc,
      level: meta.level,
      since: this.state.since,
      idleTimeoutMs: meta.idleTimeoutMs,
      pending,
    };
  }

  /** 本机视角：待批准申请的批准码（设置页 / 命令行显示用，**不得进任何网络响应**）。 */
  pendingCode(): string | null {
    this.#refresh();
    if (!this.pending) return null;
    if (this.pending.expiresAt <= this.now()) return null;
    return this.pending.code;
  }

  /** 远程侧请求切档。 */
  request(target: unknown, requester?: string): RequestOutcome {
    if (!isAccessMode(target)) {
      return { ok: false, code: "unknown_mode", message: "未知档位：" + String(target) };
    }
    this.#refresh();
    const cur = this.current();
    if (modeRank(target) <= modeRank(cur)) {
      this.#set(target, "远程" + (modeRank(target) < modeRank(cur) ? "降档" : "确认"));
      return { ok: true, mode: target, changed: cur !== target };
    }
    if (!ACCESS_MODE_META[target].requiresLocalApproval) {
      this.#set(target, "免批准升档");
      return { ok: true, mode: target, changed: cur !== target };
    }
    // 升 full：只能申请。已有未过期申请则复用（不刷新 code，避免远程侧靠反复申请撞码）。
    const pending = this.#ensurePending(requester);
    return {
      ok: false,
      code: "local_approval_required",
      pending: { requestedAt: pending.requestedAt, expiresAt: pending.expiresAt, ...(pending.requester ? { requester: pending.requester } : {}) },
      message: "升到「全权」需要本机批准。请在被控机器上打开 Loopsoar 设置 · 远程与设备查看批准码。",
    };
  }

  #ensurePending(requester?: string): AccessPendingApproval {
    const now = this.now();
    if (this.pending && this.pending.expiresAt > now) return this.pending;
    const pending: AccessPendingApproval = {
      code: this.genCode(),
      requestedAt: now,
      expiresAt: now + this.pendingTtlMs,
      ...(requester ? { requester } : {}),
    };
    this.codeAttempts = 0;
    this.pending = pending;
    this.store.savePending(pending);
    this.log("[device] 收到升 full 申请，待本机批准（来源：" + (requester ?? "未知") + "）");
    return pending;
  }

  /** 本机批准（桌面端设置页 / 命令行）。 */
  approve(code: string): ApproveOutcome {
    this.#refresh();
    const pending = this.pending;
    if (!pending) return { ok: false, code: "no_pending", message: "没有待批准的申请" };
    if (pending.expiresAt <= this.now()) {
      this.#clearPending();
      return { ok: false, code: "expired", message: "申请已过期，请让对方重新发起" };
    }
    if (code !== pending.code) {
      this.codeAttempts += 1;
      const remaining = this.maxCodeAttempts - this.codeAttempts;
      if (remaining <= 0) {
        this.#clearPending();
        this.log("[device] 批准码连续错误，本次申请作废");
        return { ok: false, code: "bad_code", message: "批准码错误次数过多，申请已作废", remaining: 0 };
      }
      return { ok: false, code: "bad_code", message: "批准码不正确", remaining };
    }
    this.#clearPending();
    this.#set("full", "本机批准");
    return { ok: true, mode: "full" };
  }

  /** 本机拒绝。 */
  deny(): { ok: true; mode: AccessMode } {
    this.#clearPending();
    return { ok: true, mode: this.current() };
  }

  /**
   * 本机强制设档（紧急降档 / 诊断用）：绕过申请流程，清掉 pending。
   * 只允许本机调用——远程侧没有任何路径能到这里。
   */
  force(mode: AccessMode): { ok: true; mode: AccessMode } {
    this.#clearPending();
    this.#set(mode, "本机强制设档");
    return { ok: true, mode };
  }

  #clearPending(): void {
    this.pending = null;
    this.codeAttempts = 0;
    this.store.savePending(null);
  }
}
