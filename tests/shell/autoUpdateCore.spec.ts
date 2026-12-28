import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAutoUpdate,
  type AutoUpdateHandle,
  type CancellationTokenLike,
  type UpdateCheckResultLike,
  type UpdateDriver,
  type UpdateInfoLike,
  type UpdateSnapshot,
} from "../../packages/shell/src/main/autoUpdateCore.js";

const NOW = Date.parse("2026-12-27T08:00:00.000Z");
const INFO: UpdateInfoLike = {
  version: "1.2.3",
  releaseName: "Loopsoar 1.2.3",
  releaseDate: "2026-12-27T00:00:00.000Z",
  releaseNotes: "- 修复自动更新\n- 提升稳定性",
  files: [{ url: "Loopsoar-Setup-1.2.3.exe", size: 8000 }],
};

class FakeDriver implements UpdateDriver {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  autoRunAppAfterInstall = false;
  allowPrerelease = true;
  allowDowngrade = true;
  fullChangelog = false;
  disableWebInstaller = false;
  forceDevUpdateConfig = false;
  logger: unknown = null;
  checkCalls = 0;
  downloadCalls = 0;
  feedOptions: Array<{ provider: "generic"; url: string }> = [];
  quitCalls: Array<[boolean | undefined, boolean | undefined]> = [];
  quitError: Error | null = null;
  private listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  checkBehavior: () => Promise<UpdateCheckResultLike | null> = async () => ({
    isUpdateAvailable: false,
    updateInfo: { version: "0.0.0" },
  });

  downloadBehavior: (token?: CancellationTokenLike) => Promise<unknown> = async () => [];

  setFeedURL(options: { provider: "generic"; url: string }): void {
    this.feedOptions.push(options);
  }

  on(event: string, listener: (...args: unknown[]) => void): unknown {
    const bucket = this.listeners.get(event) ?? [];
    bucket.push(listener);
    this.listeners.set(event, bucket);
    return this;
  }

  checkForUpdates(): Promise<UpdateCheckResultLike | null> {
    this.checkCalls += 1;
    return this.checkBehavior();
  }

  downloadUpdate(token?: CancellationTokenLike): Promise<unknown> {
    this.downloadCalls += 1;
    return this.downloadBehavior(token);
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitCalls.push([isSilent, isForceRunAfter]);
    if (this.quitError) throw this.quitError;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
  }
}

interface FakeToken extends CancellationTokenLike {
  onCancel: (() => void) | null;
  cancel: ReturnType<typeof vi.fn>;
}

function makeFakeToken(): FakeToken {
  const token = {
    cancelled: false,
    onCancel: null as (() => void) | null,
    cancel: vi.fn(),
  } as FakeToken;
  token.cancel.mockImplementation(() => {
    if (token.cancelled) return;
    token.cancelled = true;
    token.onCancel?.();
  });
  return token;
}

interface SetupOptions {
  version?: string;
  packaged?: boolean;
  platform?: NodeJS.Platform;
  driver?: FakeDriver;
  feedUrl?: string;
  now?: () => number;
  tokenFactory?: () => FakeToken;
}

function setup(options: SetupOptions = {}) {
  const driver = options.driver ?? new FakeDriver();
  const pushed: UpdateSnapshot[] = [];
  const tokens: FakeToken[] = [];
  const state = { activeStream: false };
  const shutdown = vi.fn(async () => undefined);
  const log = vi.fn();
  const updater = createAutoUpdate({
    isPackaged: options.packaged ?? true,
    currentVersion: options.version ?? "0.0.4-beta.1",
    platform: options.platform ?? "win32",
    driver,
    createCancellationToken: () => {
      const token = options.tokenFactory?.() ?? makeFakeToken();
      tokens.push(token);
      return token;
    },
    pushEvent: (snapshot) => pushed.push({ ...snapshot }),
    hasActiveStreams: () => state.activeStream,
    shutdown,
    feedUrl: options.feedUrl,
    log,
    now: options.now ?? (() => NOW),
  });
  return { updater, driver, pushed, tokens, state, shutdown, log };
}

async function prepareAvailable(env: ReturnType<typeof setup>, info: UpdateInfoLike = INFO): Promise<void> {
  env.driver.checkBehavior = async () => {
    env.driver.emit("checking-for-update");
    env.driver.emit("update-available", info);
    return { isUpdateAvailable: true, updateInfo: info };
  };
  await env.updater.check();
}

async function prepareDownloaded(env: ReturnType<typeof setup>, info: UpdateInfoLike = INFO): Promise<void> {
  await prepareAvailable(env, info);
  env.driver.downloadBehavior = async () => {
    env.driver.emit("update-downloaded", info);
    return [];
  };
  await env.updater.download();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("自动更新控制状态机：环境与通道", () => {
  it("开发态或非 Windows 构建保持 disabled 且不触碰 driver", async () => {
    const dev = setup({ packaged: false, version: "0.0.4" });
    expect(dev.updater.status()).toMatchObject({ state: "disabled", currentVersion: "0.0.4", channel: "stable" });
    expect(dev.driver.autoDownload).toBe(true);
    expect(dev.driver.setFeedURL).toBeTypeOf("function");
    dev.updater.scheduleStartupCheck(0);
    expect((await dev.updater.check()).state).toBe("disabled");
    expect((await dev.updater.download()).state).toBe("disabled");
    expect((await dev.updater.cancel()).state).toBe("disabled");
    expect((await dev.updater.install()).ok).toBe(false);
    expect(dev.driver.checkCalls).toBe(0);

    const linux = setup({ platform: "linux", version: "0.0.4" });
    expect(linux.updater.status().state).toBe("disabled");
    expect(linux.driver.allowPrerelease).toBe(true);
  });

  it("Beta 与稳定版显式隔离，禁止降级并关闭静默下载/退出安装", () => {
    const beta = setup({ feedUrl: "https://updates.example.test/feed" });
    expect(beta.updater.status()).toMatchObject({ channel: "beta", currentVersion: "0.0.4-beta.1" });
    expect(beta.driver).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: false,
      autoRunAppAfterInstall: true,
      allowPrerelease: true,
      allowDowngrade: false,
      fullChangelog: true,
      disableWebInstaller: true,
    });
    expect(beta.driver.feedOptions).toEqual([{ provider: "generic", url: "https://updates.example.test/feed" }]);

    const stable = setup({ version: "0.0.4" });
    expect(stable.updater.status().channel).toBe("stable");
    expect(stable.driver.allowPrerelease).toBe(false);
    expect(stable.driver.allowDowngrade).toBe(false);
  });

  it("显式更新源配置失败时进入不可重试错误，不静默回退到生产源", async () => {
    const driver = new FakeDriver();
    driver.setFeedURL = () => {
      throw new Error("Invalid update URL");
    };
    const env = setup({ driver, feedUrl: "not-a-url" });
    expect(env.updater.status()).toMatchObject({
      state: "error",
      errorCode: "invalid-source",
      errorStage: "check",
      retryable: false,
    });
    expect(env.log.mock.calls.some(([line]) => String(line).includes("更新源设置失败"))).toBe(true);
    expect((await env.updater.check()).state).toBe("error");
    expect(driver.checkCalls).toBe(0);
  });
});

describe("自动更新控制状态机：检查更新", () => {
  it("完整映射可用版本元数据，并可再次检查到已是最新", async () => {
    const env = setup();
    await prepareAvailable(env);
    expect(env.updater.status()).toMatchObject({
      state: "available",
      version: "1.2.3",
      releaseName: "Loopsoar 1.2.3",
      releaseDate: "2026-12-27T00:00:00.000Z",
      releaseNotes: "- 修复自动更新\n- 提升稳定性",
      size: 8000,
      checkedAt: new Date(NOW).toISOString(),
    });
    expect(env.pushed.some((item) => item.state === "checking")).toBe(true);
    expect(env.pushed.some((item) => item.state === "available")).toBe(true);

    env.driver.checkBehavior = async () => {
      env.driver.emit("checking-for-update");
      env.driver.emit("update-not-available", { version: "1.2.3" });
      return { isUpdateAvailable: false, updateInfo: INFO };
    };
    const latest = await env.updater.check();
    expect(latest.state).toBe("not-available");
    expect(latest.version).toBeUndefined();
    expect(latest.checkedAt).toBe(new Date(NOW).toISOString());
  });

  it("driver 不触发事件时也能根据返回值收敛状态并截断超长说明", async () => {
    const env = setup();
    env.driver.checkBehavior = async () => ({
      isUpdateAvailable: true,
      updateInfo: {
        ...INFO,
        releaseNotes: [{ version: "1.2.3", note: "x".repeat(7000) }],
      },
    });
    const snapshot = await env.updater.check();
    expect(snapshot.state).toBe("available");
    expect(snapshot.version).toBe("1.2.3");
    expect(snapshot.releaseNotes?.length).toBe(6000);
    expect(snapshot.releaseNotes?.endsWith("…")).toBe(true);
    expect(snapshot.releaseNotes?.startsWith("v1.2.3\n")).toBe(true);
  });

  it("并发检查单飞：多次调用只发一次请求，调用方拿到同一最终快照", async () => {
    const env = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    env.driver.checkBehavior = async () => {
      env.driver.emit("checking-for-update");
      await gate;
      env.driver.emit("update-not-available", { version: "0.0.0" });
      return { isUpdateAvailable: false, updateInfo: { version: "0.0.0" } };
    };
    const first = env.updater.check();
    const second = env.updater.check();
    expect(env.driver.checkCalls).toBe(1);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.state).toBe("not-available");
    expect(b.state).toBe("not-available");
    expect(env.driver.checkCalls).toBe(1);
  });

  it("检查失败分类为网络错误且允许重试，后台迟到错误不污染当前状态", async () => {
    const env = setup();
    env.driver.checkBehavior = async () => {
      const error = Object.assign(new Error("getaddrinfo ENOTFOUND updates.example"), { code: "ENOTFOUND" });
      env.driver.emit("error", error);
      throw error;
    };
    const failed = await env.updater.check();
    expect(failed).toMatchObject({
      state: "error",
      errorCode: "network",
      errorStage: "check",
      retryable: true,
    });
    expect(env.log.mock.calls.some(([line]) => String(line).includes("[network]"))).toBe(true);

    env.driver.emit("error", new Error("late background failure"));
    expect(env.updater.status().state).toBe("error");
    expect(env.updater.status().errorCode).toBe("network");

    env.driver.checkBehavior = async () => ({ isUpdateAvailable: false, updateInfo: INFO });
    const retried = await env.updater.check();
    expect(retried.state).toBe("not-available");
  });
});

describe("自动更新控制状态机：下载、进度与取消", () => {
  it("下载进度换算体积/速度/剩余时间，重复下载单飞，完成后保留 100% 与包信息", async () => {
    const env = setup();
    await prepareAvailable(env);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    env.driver.downloadBehavior = async () => {
      env.driver.emit("download-progress", {
        total: 8000,
        transferred: 2000,
        percent: 25,
        bytesPerSecond: 1000,
      });
      await gate;
      env.driver.emit("download-progress", {
        total: 8000,
        transferred: 4000,
        percent: 50,
        bytesPerSecond: 2000,
      });
      env.driver.emit("update-downloaded", INFO);
      return [];
    };
    const first = env.updater.download();
    const second = env.updater.download();
    expect(env.driver.downloadCalls).toBe(1);
    expect(env.updater.status()).toMatchObject({
      state: "downloading",
      percent: 25,
      transferredBytes: 2000,
      totalBytes: 8000,
      bytesPerSecond: 1000,
      remainingMs: 6000,
    });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toMatchObject({
      state: "downloaded",
      percent: 100,
      transferredBytes: 8000,
      totalBytes: 8000,
      downloadedAt: new Date(NOW).toISOString(),
    });
    expect(b.state).toBe("downloaded");
    expect(env.pushed.filter((item) => item.state === "downloaded")).toHaveLength(1);
  });

  it("异常进度值被收敛，不产生负速度或超过 100% 的进度", async () => {
    const env = setup();
    await prepareAvailable(env);
    env.driver.downloadBehavior = async () => {
      env.driver.emit("download-progress", {
        total: 8000,
        transferred: 12000,
        percent: 999,
        bytesPerSecond: -20,
      });
      return [];
    };
    const done = await env.updater.download();
    const progress = env.pushed.filter((item) => item.state === "downloading" && item.totalBytes === 8000).at(-1);
    expect(progress).toMatchObject({ percent: 100, transferredBytes: 8000 });
    expect(progress?.bytesPerSecond).toBeUndefined();
    expect(done).toMatchObject({ state: "downloaded", percent: 100, totalBytes: 8000 });
  });

  it("下载失败保存错误阶段与版本，可原版本直接重试成功", async () => {
    const env = setup();
    await prepareAvailable(env);
    const error = Object.assign(new Error("HttpError: 429 Too Many Requests"), { statusCode: 429 });
    env.driver.downloadBehavior = async () => {
      env.driver.emit("error", error);
      throw error;
    };
    const failed = await env.updater.download();
    expect(failed).toMatchObject({
      state: "error",
      errorCode: "rate-limit",
      errorStage: "download",
      retryable: true,
      version: "1.2.3",
    });

    env.driver.downloadBehavior = async () => {
      env.driver.emit("update-downloaded", INFO);
      return [];
    };
    const retried = await env.updater.download();
    expect(retried.state).toBe("downloaded");
    expect(retried.version).toBe("1.2.3");
  });

  it("取消与完成竞态时取消优先，绝不误进入 downloaded", async () => {
    const env = setup();
    await prepareAvailable(env);
    let resolveDownload!: (value: unknown) => void;
    env.driver.downloadBehavior = () => new Promise((resolve) => {
      resolveDownload = resolve;
      const token = env.tokens[env.tokens.length - 1];
      token.onCancel = () => {
        env.driver.emit("update-cancelled", INFO);
        env.driver.emit("update-downloaded", INFO);
        resolve([]);
      };
    });
    const pending = env.updater.download();
    const token = env.tokens[0];
    expect(token).toBeDefined();
    const cancelling = env.updater.cancel();
    await Promise.all([pending, cancelling]);
    expect(env.updater.status()).toMatchObject({ state: "available", cancelled: true, version: "1.2.3" });
    expect(env.pushed.some((item) => item.state === "downloaded")).toBe(false);
    expect(token.cancel).toHaveBeenCalledTimes(1);
    await env.updater.cancel();
    expect(token.cancel).toHaveBeenCalledTimes(1);
    resolveDownload([]);
  });

  it("driver 自行发出 update-cancelled 后即使 resolve 也不会进入 downloaded", async () => {
    const env = setup();
    await prepareAvailable(env);
    env.driver.downloadBehavior = async () => {
      env.driver.emit("update-cancelled", INFO);
      return [];
    };
    const snapshot = await env.updater.download();
    expect(snapshot).toMatchObject({ state: "available", cancelled: true });
    expect(env.pushed.some((item) => item.state === "downloaded")).toBe(false);
  });

  it("取消令牌自身抛错时恢复下载状态，后续完成仍可正常收敛", async () => {
    const env = setup();
    await prepareAvailable(env);
    let resolveDownload!: (value: unknown) => void;
    env.driver.downloadBehavior = () => new Promise((resolve) => { resolveDownload = resolve; });
    const pending = env.updater.download();
    const token = env.tokens[0];
    token.cancel.mockImplementationOnce(() => { throw new Error("cancel hook failed"); });
    const afterCancel = await env.updater.cancel();
    expect(afterCancel.state).toBe("downloading");
    env.driver.emit("update-downloaded", INFO);
    resolveDownload([]);
    expect((await pending).state).toBe("downloaded");
  });
});

describe("自动更新控制状态机：安装门禁与恢复", () => {
  it("Agent 运行时拒绝安装并保留包，停止后重试成功触发清理与安装器", async () => {
    vi.useFakeTimers();
    const env = setup();
    await prepareDownloaded(env);
    env.state.activeStream = true;
    const blocked = await env.updater.install();
    expect(blocked).toMatchObject({ ok: false, errorCode: "blocked" });
    expect(blocked.error).toContain("Agent 正在运行");
    expect(env.shutdown).not.toHaveBeenCalled();
    expect(env.driver.quitCalls).toEqual([]);
    expect(env.updater.status()).toMatchObject({
      state: "downloaded",
      errorCode: "blocked",
      errorStage: "install",
      retryable: true,
    });

    env.state.activeStream = false;
    const installed = await env.updater.install();
    expect(installed).toEqual({ ok: true });
    expect(env.shutdown).toHaveBeenCalledTimes(1);
    expect(env.driver.quitCalls).toEqual([[false, true]]);
    expect(env.updater.status().state).toBe("installing");
    expect(env.updater.isInstalling()).toBe(true);

    const duplicate = await env.updater.install();
    expect(duplicate.ok).toBe(false);
    expect(env.driver.quitCalls).toHaveLength(1);
  });

  it("quitAndInstall 同步抛错时恢复 downloaded 并允许重试", async () => {
    vi.useFakeTimers();
    const env = setup();
    await prepareDownloaded(env);
    env.driver.quitError = Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    const failed = await env.updater.install();
    expect(failed).toMatchObject({ ok: false, errorCode: "permission" });
    expect(env.updater.status()).toMatchObject({
      state: "downloaded",
      errorCode: "permission",
      errorStage: "install",
    });
    expect(env.updater.isInstalling()).toBe(false);

    env.driver.quitError = null;
    const retried = await env.updater.install();
    expect(retried).toEqual({ ok: true });
    expect(env.driver.quitCalls).toHaveLength(2);
  });

  it("安装器 30 秒内未让应用退出则恢复 downloaded 并提示 installer-launch", async () => {
    vi.useFakeTimers();
    const env = setup();
    await prepareDownloaded(env);
    expect(await env.updater.install()).toEqual({ ok: true });
    expect(env.updater.isInstalling()).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(env.updater.isInstalling()).toBe(false);
    expect(env.updater.status()).toMatchObject({
      state: "downloaded",
      errorCode: "installer-launch",
      errorStage: "install",
      retryable: true,
    });
  });

  it("清理失败不阻断安装器启动", async () => {
    vi.useFakeTimers();
    const env = setup();
    await prepareDownloaded(env);
    env.shutdown.mockRejectedValueOnce(new Error("shutdown failed"));
    expect(await env.updater.install()).toEqual({ ok: true });
    expect(env.driver.quitCalls).toEqual([[false, true]]);
    expect(env.log.mock.calls.some(([line]) => String(line).includes("安装前清理失败"))).toBe(true);
  });
});

describe("自动更新控制状态机：启动与周期检查", () => {
  it("启动延迟检查只调度一次，之后每 6 小时复查", async () => {
    vi.useFakeTimers();
    const env = setup();
    env.driver.checkBehavior = async () => {
      env.driver.emit("update-not-available", { version: "0.0.0" });
      return { isUpdateAvailable: false, updateInfo: { version: "0.0.0" } };
    };
    env.updater.scheduleStartupCheck(1000);
    env.updater.scheduleStartupCheck(10);
    expect(env.driver.checkCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(999);
    expect(env.driver.checkCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(env.driver.checkCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(env.driver.checkCalls).toBe(2);
  });

  it("手动检查会取消尚未触发的启动检查；发现可用更新后周期任务不重复检查", async () => {
    vi.useFakeTimers();
    const env = setup();
    env.driver.checkBehavior = async () => {
      env.driver.emit("update-available", INFO);
      return { isUpdateAvailable: true, updateInfo: INFO };
    };
    env.updater.scheduleStartupCheck(1000);
    await env.updater.check();
    expect(env.driver.checkCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.driver.checkCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(env.driver.checkCalls).toBe(1);
  });
});

describe("自动更新控制状态机：高频并发压力", () => {
  it("25 路并发检查/下载/取消只触发一次底层任务与一次取消", async () => {
    const env = setup();
    let releaseCheck!: () => void;
    const checkGate = new Promise<void>((resolve) => { releaseCheck = resolve; });
    env.driver.checkBehavior = async () => {
      await checkGate;
      env.driver.emit("update-available", INFO);
      return { isUpdateAvailable: true, updateInfo: INFO };
    };
    const checks = Array.from({ length: 25 }, () => env.updater.check());
    expect(env.driver.checkCalls).toBe(1);
    releaseCheck();
    await Promise.all(checks);
    expect(env.updater.status().state).toBe("available");

    env.driver.downloadBehavior = () => new Promise((resolve) => {
      const token = env.tokens[env.tokens.length - 1];
      token.onCancel = () => {
        env.driver.emit("update-cancelled", INFO);
        resolve([]);
      };
    });
    const downloads = Array.from({ length: 25 }, () => env.updater.download());
    expect(env.driver.downloadCalls).toBe(1);
    const cancels = Array.from({ length: 25 }, () => env.updater.cancel());
    await Promise.all([...downloads, ...cancels]);
    expect(env.tokens[0].cancel).toHaveBeenCalledTimes(1);
    expect(env.updater.status()).toMatchObject({ state: "available", cancelled: true });
    expect(env.pushed.some((item) => item.state === "downloaded")).toBe(false);
  });
});
