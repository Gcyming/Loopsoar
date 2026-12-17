/**
 * 远程设备访问的壳层装配：把 core/device 的纯逻辑落到数据目录。
 *
 * 分层理由：core 里只有判定（无 I/O，可单测、可搬到手机宿主），
 * 文件布局与「哪台机器算被控端」是壳层的事。两端（桌面 / 手机宿主）各有一份本文件，
 * 各自的目录不同，但共用同一套判定——这是「跨端同核」在这里的具体含义。
 *
 * 落盘布局（<dataDir>/device/）：
 *   mode.json           { mode, since }            ← 会经状态接口给远程侧看，**只放这两个键**
 *   mode-pending.json   { code, requestedAt, … }   ← 批准码只在这里，远程侧永远读不到
 *   lockout.json        失败锁定状态
 *   devices.json        已配对设备（只存令牌摘要）
 *
 * 两个 mode 文件必须分开：合成一个文件等于把批准码交给远程侧（它读得到 mode.json 的语义）。
 *
 * 读盘策略：按 mtime 缓存。本机命令行工具（或未来的 approve 小工具）直接改文件时，
 * 下一个请求就能看到，不需要重启进程——和「远程连接」项目里 approve.mjs 的做法一致。
 * stat 是微秒级开销，放请求路径里没有影响。
 */
import fs from "node:fs";
import path from "node:path";
import {
  AccessModeController,
  DeviceRegistry,
  LockoutController,
  isAccessMode,
  modeAllows,
  requiredModeFor,
  type AccessMode,
  type AccessStore,
  type DeviceRegistryStore,
  type LockoutState,
  type LockoutStore,
  type PairedDevice,
  type AccessPendingApproval,
} from "loopsoar-core/device";

/** 读 JSON；不存在/损坏一律 null（调用方按「没配置过」处理，不抛）。 */
function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** 原子写（tmp + rename）+ 0600：半截文件永远不会被读到，凭据文件不给别人读。 */
function writeJson(file: string, value: unknown): void {
  const dir = path.dirname(file);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // 目录已存在
  }
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function mtimeOf(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** 档位 + 待批准申请的文件实现（两个文件，mtime 缓存）。 */
class FileAccessStore implements AccessStore {
  private readonly modeFile: string;
  private readonly pendingFile: string;
  private modeMtime = -1;
  private pendingMtime = -1;
  private modeCache: { mode: unknown; since: unknown } | null = null;
  private pendingCache: unknown = null;

  constructor(dir: string) {
    this.modeFile = path.join(dir, "mode.json");
    this.pendingFile = path.join(dir, "mode-pending.json");
  }

  readState(): { mode: unknown; since: unknown } | null {
    const m = mtimeOf(this.modeFile);
    if (m !== this.modeMtime) {
      this.modeMtime = m;
      const raw = readJson(this.modeFile) as { mode?: unknown; since?: unknown } | null;
      this.modeCache = raw && typeof raw === "object" ? { mode: raw.mode, since: raw.since } : null;
    }
    return this.modeCache;
  }

  saveState(state: { mode: AccessMode; since: number }): void {
    writeJson(this.modeFile, { mode: state.mode, since: state.since });
    this.modeMtime = mtimeOf(this.modeFile);
    this.modeCache = { mode: state.mode, since: state.since };
  }

  readPending(): unknown {
    const m = mtimeOf(this.pendingFile);
    if (m !== this.pendingMtime) {
      this.pendingMtime = m;
      this.pendingCache = readJson(this.pendingFile);
    }
    return this.pendingCache;
  }

  savePending(pending: AccessPendingApproval | null): void {
    if (pending) {
      writeJson(this.pendingFile, pending);
    } else {
      try {
        fs.unlinkSync(this.pendingFile);
      } catch {
        // 本来就没有
      }
    }
    this.pendingMtime = mtimeOf(this.pendingFile);
    this.pendingCache = pending;
  }
}

class FileLockoutStore implements LockoutStore {
  private readonly file: string;
  private mtime = -1;
  private cache: unknown = null;

  constructor(file: string) {
    this.file = file;
  }

  read(): unknown {
    const m = mtimeOf(this.file);
    if (m !== this.mtime) {
      this.mtime = m;
      this.cache = readJson(this.file);
    }
    return this.cache;
  }

  save(state: LockoutState): void {
    writeJson(this.file, state);
    this.mtime = mtimeOf(this.file);
    this.cache = state;
  }
}

class FileDeviceStore implements DeviceRegistryStore {
  private readonly file: string;
  private mtime = -1;
  private cache: unknown = null;

  constructor(file: string) {
    this.file = file;
  }

  read(): unknown {
    const m = mtimeOf(this.file);
    if (m !== this.mtime) {
      this.mtime = m;
      this.cache = readJson(this.file);
    }
    return this.cache;
  }

  save(devices: PairedDevice[]): void {
    writeJson(this.file, devices);
    this.mtime = mtimeOf(this.file);
    this.cache = devices;
  }
}

export interface DeviceAccessOptions {
  /** 数据根目录（壳层是 <dataDir>，手机宿主是 dataDir）。 */
  dataDir: string;
  log?: (line: string) => void;
  now?: () => number;
}

export interface DeviceGuardDeny {
  ok: false;
  current: AccessMode;
  required: AccessMode;
  error: "mode_denied";
  message: string;
  hint: string;
}

export interface DeviceAccess {
  mode: AccessModeController;
  lockout: LockoutController;
  registry: DeviceRegistry;
  /** 目录（供命令行工具与日志定位）。 */
  dir: string;
  /**
   * 远程请求入口：刷新活跃时间 + 触发空闲降级，返回当前档位。
   * 任何远程请求都必须先过这里——漏掉一次就等于漏掉一次空闲计时。
   */
  touch(): AccessMode;
  /** 门禁：该路径在当前档位下是否放行（不通过时给出可读原因）。 */
  guard(requestPath: string): { ok: true; current: AccessMode } | DeviceGuardDeny;
}

/**
 * 进程级单例：装配根只写一行，其他子系统（未来的 gateway、MCP 工具、命令行工具）
 * 拿到的是同一个实例——否则「档位」会有多份内存副本，远程侧看到的档位和门禁用的档位可能不一致。
 */
let singleton: { dir: string; access: DeviceAccess } | null = null;

export function getDeviceAccess(dataDir: string): DeviceAccess {
  if (singleton && singleton.dir === dataDir) return singleton.access;
  singleton = { dir: dataDir, access: createDeviceAccess({ dataDir }) };
  return singleton.access;
}

export function createDeviceAccess(options: DeviceAccessOptions): DeviceAccess {
  const dir = path.join(options.dataDir, "device");
  const log = options.log ?? (() => {});
  const mode = new AccessModeController(new FileAccessStore(dir), { ...(options.now ? { now: options.now } : {}), log });
  const lockout = new LockoutController(new FileLockoutStore(path.join(dir, "lockout.json")), {
    ...(options.now ? { now: options.now } : {}),
  });
  const registry = new DeviceRegistry(new FileDeviceStore(path.join(dir, "devices.json")), {
    ...(options.now ? { now: options.now } : {}),
  });

  return {
    mode,
    lockout,
    registry,
    dir,
    touch() {
      return mode.touch();
    },
    guard(requestPath: string) {
      const current = mode.touch();
      const required = requiredModeFor(requestPath);
      if (modeAllows(current, required)) return { ok: true, current };
      const meta = isAccessMode(required) ? required : "full";
      return {
        ok: false,
        current,
        required,
        error: "mode_denied",
        message: `当前档位「${current}」不能执行这个操作，需要「${meta}」`,
        hint: required === "full" ? "在被控机器上打开 Loopsoar 设置 · 远程与设备，用批准码升档" : "先升到对话档",
      };
    },
  };
}
