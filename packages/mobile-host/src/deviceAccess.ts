/**
 * 移动端宿主的档位装配：core 的纯逻辑 + 一个本机文件存放点。
 *
 * 与桌面壳的 deviceAccess.ts 同构（同一套控制器、同样的两文件隔离），差别只有两处，都是刻意的：
 *
 * ① **首个档位的默认值不同**。桌面端从 view 起步（它是要被远程操控的那台机器，fail-closed 是唯一正确选择）；
 *    手机宿主默认 full —— 它今天唯一的客户端就是安装它的人自己（同一次安装、同源 WebView、配对码本机打印）。
 *    强制要求「先批准自己」不是安全，是把安全做成摩擦。一旦用户降档或配对了第二台设备，
 *    落盘的档位就一直是权威值。
 *
 * ② **门禁是路径表 + 方法感知**（见 accessPolicy.ts）：移动端接口按资源划分，
 *    同一个 /api/settings 的 GET 与 PUT 不该同档。
 *
 * 两个 mode 文件必须分开：mode.json 会随状态接口返回给远程侧，
 * 批准码只在 mode-pending.json —— 合成一个文件等于把批准流程作废。
 */
import fs from "node:fs";
import path from "node:path";
import type { ServerResponse } from "node:http";
import {
  AccessModeController,
  DeviceRegistry,
  LockoutController,
  modeAllows,
  type AccessMode,
  type AccessPendingApproval,
  type AccessStore,
  type DeviceRegistryStore,
  type LockoutState,
  type LockoutStore,
  type PairedDevice,
} from "loopsoar-core/device";
import { requiredModeForMobile } from "./accessPolicy.js";

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** 原子写 + 0600：半截文件读不到，凭据文件不给别人读。 */
function writeJson(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    // 已存在
  }
  // 带 pid：与桌面/网关共存时避免同名临时文件互相截断。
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

  readState() {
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

export interface MobileDeviceAccess {
  mode: AccessModeController;
  lockout: LockoutController;
  registry: DeviceRegistry;
  dir: string;
}

export interface MobileDeviceAccessOptions {
  /** 首次启动的档位（默认 full：手机唯一的客户端就是机主自己）。 */
  initialMode?: AccessMode;
  now?: () => number;
}

export function createMobileDeviceAccess(dataDir: string, options: MobileDeviceAccessOptions = {}): MobileDeviceAccess {
  const dir = path.join(dataDir, "device");
  const store = new FileAccessStore(dir);
  // 首次启动（没有 mode.json）时播种初始档位；之后一律以落盘值为准。
  if (store.readState() === null) {
    store.saveState({ mode: options.initialMode ?? "full", since: (options.now ?? Date.now)() });
  }
  return {
    mode: new AccessModeController(store, options.now ? { now: options.now } : {}),
    lockout: new LockoutController(new FileLockoutStore(path.join(dir, "lockout.json")), options.now ? { now: options.now } : {}),
    registry: new DeviceRegistry(new FileDeviceStore(path.join(dir, "devices.json")), options.now ? { now: options.now } : {}),
    dir,
  };
}

/** WebSocket upgrade 的档位判定（/ws 等价 PTY，必须 full）。 */
export function allowMobileUpgrade(access: MobileDeviceAccess, pathname: string): boolean {
  return modeAllows(access.mode.touch(), requiredModeForMobile(pathname, "GET"));
}

type SendJson = (res: ServerResponse, status: number, body: unknown) => void;

/**
 * 档位门禁：拦下时写 403 并返回 false，放行返回 true。
 *
 * 为什么必须在 token 之后：令牌只回答「你是谁」，档位回答「你能干什么」。
 * 反过来先判档位会让未授权请求得到 403 而不是 401，掩盖了真正的问题。
 */
export function guardMobileRequest(
  access: MobileDeviceAccess,
  pathname: string,
  method: string,
  sendJson: SendJson,
  res: ServerResponse,
): boolean {
  const current = access.mode.touch();
  const required = requiredModeForMobile(pathname, method);
  if (modeAllows(current, required)) return true;
  sendJson(res, 403, {
    error: "当前访问档位不允许该接口",
    current,
    required,
    hint: required === "full" ? "在设备本机打开「远程与设备」用批准码升档" : "先在本机升到对话档",
  });
  return false;
}
