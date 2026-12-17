/**
 * gateway 的档位状态文件实现（第三个同构 shim）。
 *
 * 为什么重复：core 里的 device 是**零 I/O 的判定逻辑**（这是它能被两端逐字共用的前提），
 * 文件布局属于各端。桌面壳与手机宿主各有一份，gateway 独立运行时需要第三份——
 * 但它读的是**同一个目录**，所以三者落在同一个 dataDir 上时天然共享档位：
 * 桌面设置页里批准一次，gateway 下一个请求就生效（靠 mtime 热重载，不需要 IPC、不需要重启）。
 *
 * 判据：如果出现第四个消费者，就把这段抽成独立包；现在抽是过早抽象——
 * 三段代码各自绑着平台的权限语义（0600 / proot / Windows ACL），不是复制粘贴那么简单。
 */
import fs from "node:fs";
import path from "node:path";
import {
  AccessModeController,
  DeviceRegistry,
  LockoutController,
  type AccessMode,
  type AccessPendingApproval,
  type AccessStore,
  type DeviceRegistryStore,
  type LockoutState,
  type LockoutStore,
  type PairedDevice,
} from "loopsoar-core/device";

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
  // 带 pid：桌面端与 gateway 会同时写同一个 device/ 目录，固定 .tmp 名会互相覆盖掉半截文件。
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

export class FileAccessStore implements AccessStore {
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
    if (pending) writeJson(this.pendingFile, pending);
    else {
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

export class FileLockoutStore implements LockoutStore {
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

export class FileDeviceStore implements DeviceRegistryStore {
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

export interface GatewayAccessState {
  mode: AccessModeController;
  lockout: LockoutController;
  registry: DeviceRegistry;
  dir: string;
}

/**
 * 在 dataDir 上装配三件控制器（独立运行 gateway 时用）。
 *
 * 首次启动**不播种**档位：沿用 core 的 fail-closed（view）。
 * 桌面端与手机端的默认值由它们各自的装配决定——被控机器暴露在网络面上时，
 * 「先降到只能看」是唯一合理的起点。
 */
export function createGatewayAccess(
  dataDir: string,
  options: { now?: () => number; initialMode?: AccessMode } = {},
): GatewayAccessState {
  const dir = path.join(dataDir, "device");
  const accessStore = new FileAccessStore(dir);
  if (options.initialMode && accessStore.readState() === null) {
    accessStore.saveState({ mode: options.initialMode, since: (options.now ?? Date.now)() });
  }
  return {
    mode: new AccessModeController(accessStore, options.now ? { now: options.now } : {}),
    lockout: new LockoutController(new FileLockoutStore(path.join(dir, "lockout.json")), options.now ? { now: options.now } : {}),
    registry: new DeviceRegistry(new FileDeviceStore(path.join(dir, "devices.json")), options.now ? { now: options.now } : {}),
    dir,
  };
}
