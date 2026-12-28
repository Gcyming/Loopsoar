/**
 * 自动更新状态机（纯控制器，不 import electron，可完整单测）。
 *
 * 负责：单飞互斥、测试版通道安全策略、下载取消、进度/速率/剩余时间、错误分类、
 * 安装门禁与失败恢复、启动延迟检查与周期复查。Electron / electron-updater 只在
 * autoUpdate.ts 的薄适配层里接入。
 */
import { canCancelUpdate, canCheckForUpdate, canDownloadUpdate, canInstallUpdate, type UpdateStateName } from "./updatePolicy.js";
import {
  classifyUpdateError,
  updateErrorRawText,
  type UpdateErrorCode,
  type UpdateErrorInfo,
} from "./updateErrors.js";

export type UpdateState = UpdateStateName;
export type UpdateErrorStage = "check" | "download" | "install";

export interface UpdateSnapshot {
  state: UpdateState;
  currentVersion: string;
  channel: "stable" | "beta";
  version?: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseDate?: string;
  size?: number;
  percent?: number;
  transferredBytes?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
  remainingMs?: number;
  checkedAt?: string;
  downloadedAt?: string;
  cancelled?: boolean;
  error?: string;
  errorCode?: UpdateErrorCode;
  errorStage?: UpdateErrorStage;
  retryable?: boolean;
}

export interface UpdateFileLike {
  url?: string;
  size?: number;
}

export interface UpdateInfoLike {
  version: string;
  releaseName?: string | null;
  releaseDate?: string;
  releaseNotes?: string | Array<{ version: string; note: string | null }> | null;
  files?: UpdateFileLike[];
}

export interface UpdateProgressLike {
  total?: number;
  transferred?: number;
  percent?: number;
  bytesPerSecond?: number;
}

export interface UpdateCheckResultLike {
  isUpdateAvailable?: boolean;
  updateInfo?: UpdateInfoLike;
}

export interface CancellationTokenLike {
  readonly cancelled: boolean;
  cancel(): void;
}

export interface UpdateDriver {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall?: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  fullChangelog?: boolean;
  disableWebInstaller?: boolean;
  forceDevUpdateConfig?: boolean;
  logger?: unknown;
  setFeedURL(options: { provider: "generic"; url: string }): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  checkForUpdates(): Promise<UpdateCheckResultLike | null>;
  downloadUpdate(cancellationToken?: CancellationTokenLike): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface AutoUpdateDeps {
  isPackaged: boolean;
  currentVersion: string;
  platform: NodeJS.Platform;
  driver: UpdateDriver;
  createCancellationToken(): CancellationTokenLike;
  pushEvent(snapshot: UpdateSnapshot): void;
  hasActiveStreams(): boolean;
  shutdown(): Promise<void>;
  feedUrl?: string;
  log?(message: string): void;
  now?(): number;
}

export interface AutoUpdateHandle {
  status(): UpdateSnapshot;
  check(): Promise<UpdateSnapshot>;
  download(): Promise<UpdateSnapshot>;
  cancel(): Promise<UpdateSnapshot>;
  install(): Promise<{ ok: boolean; error?: string; errorCode?: UpdateErrorCode }>;
  isInstalling(): boolean;
  scheduleStartupCheck(delayMs?: number): void;
}

const DEFAULT_CHECK_DELAY_MS = 60_000;
const RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const INSTALL_LAUNCH_TIMEOUT_MS = 30_000;
const RELEASE_NOTES_MAX = 6_000;

interface ReleaseMeta {
  version?: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseDate?: string;
  size?: number;
}

function clipText(value: unknown, max: number): string {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

function normalizeReleaseNotes(value: UpdateInfoLike["releaseNotes"]): string | undefined {
  if (typeof value === "string") return clipText(value, RELEASE_NOTES_MAX) || undefined;
  if (!Array.isArray(value)) return undefined;
  const text = value
    .map((item) => (item && typeof item.note === "string" ? `v${item.version}\n${item.note.trim()}` : ""))
    .filter(Boolean)
    .join("\n\n");
  return clipText(text, RELEASE_NOTES_MAX) || undefined;
}

function releaseMetaOf(info: UpdateInfoLike | null | undefined): ReleaseMeta {
  if (!info || typeof info.version !== "string" || !info.version.trim()) return {};
  const firstSize = Array.isArray(info.files)
    ? info.files.find((file) => typeof file?.size === "number" && Number.isFinite(file.size) && file.size > 0)?.size
    : undefined;
  const releaseName = clipText(info.releaseName, 200);
  const releaseDate = clipText(info.releaseDate, 80);
  const releaseNotes = normalizeReleaseNotes(info.releaseNotes);
  return {
    version: info.version.trim(),
    ...(releaseName ? { releaseName } : {}),
    ...(releaseDate ? { releaseDate } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
    ...(firstSize ? { size: firstSize } : {}),
  };
}

function clampPercent(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function finiteNonNegative(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function createAutoUpdate(deps: AutoUpdateDeps): AutoUpdateHandle {
  const currentVersion = String(deps.currentVersion || "0.0.0");
  const channel: UpdateSnapshot["channel"] = currentVersion.includes("-") ? "beta" : "stable";
  const enabled = deps.isPackaged && deps.platform === "win32";
  const driver = deps.driver;
  const now = deps.now ?? (() => Date.now());
  const nowIso = (): string => new Date(now()).toISOString();
  const log = deps.log ?? ((message: string) => console.log(message));

  let snapshot: UpdateSnapshot = {
    state: enabled ? "idle" : "disabled",
    currentVersion,
    channel,
  };
  let meta: ReleaseMeta = {};
  let checkedAt: string | undefined;
  let downloadedAt: string | undefined;
  let active: "check" | "download" | "install" | null = null;
  let activeTask: Promise<UpdateSnapshot> | null = null;
  let downloadToken: CancellationTokenLike | null = null;
  let downloadCancelRequested = false;
  let downloadCancelledByDriver = false;
  let configError: UpdateErrorInfo | null = null;
  let installing = false;
  let installTimer: ReturnType<typeof setTimeout> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let automaticChecks = false;

  const push = (next: UpdateSnapshot): UpdateSnapshot => {
    snapshot = next;
    try {
      deps.pushEvent({ ...snapshot });
    } catch {
      // 渲染层已关闭：状态仍保留在主进程
    }
    return snapshot;
  };

  const emit = (
    state: UpdateState,
    extra: Partial<UpdateSnapshot> = {},
    includeRelease = false,
  ): UpdateSnapshot => push({
    state,
    currentVersion,
    channel,
    ...(checkedAt ? { checkedAt } : {}),
    ...(includeRelease ? meta : {}),
    ...extra,
  });

  const status = (): UpdateSnapshot => ({ ...snapshot });

  const downloadIsCancelled = (): boolean =>
    downloadCancelRequested ||
    downloadCancelledByDriver ||
    Boolean(downloadToken?.cancelled) ||
    snapshot.state === "cancelling";

  const finishCancelled = (): void => {
    if (snapshot.state === "available" && snapshot.cancelled) return;
    emit("available", { cancelled: true }, true);
  };

  const progressFields = (): Partial<UpdateSnapshot> => ({
    percent: snapshot.percent ?? 0,
    ...(snapshot.transferredBytes !== undefined ? { transferredBytes: snapshot.transferredBytes } : {}),
    ...(snapshot.totalBytes !== undefined ? { totalBytes: snapshot.totalBytes } : {}),
    ...(snapshot.bytesPerSecond !== undefined ? { bytesPerSecond: snapshot.bytesPerSecond } : {}),
    ...(snapshot.remainingMs !== undefined ? { remainingMs: snapshot.remainingMs } : {}),
  });

  if (enabled) {
    driver.autoDownload = false;
    driver.autoInstallOnAppQuit = false;
    driver.autoRunAppAfterInstall = true;
    driver.allowPrerelease = channel === "beta";
    // beta 构建可以升级到更高稳定版，但禁止把稳定版误降级到旧 beta。
    driver.allowDowngrade = false;
    driver.fullChangelog = true;
    driver.disableWebInstaller = true;
    try {
      driver.logger = {
        info: (message?: unknown) => log(`[update] ${String(message ?? "")}`),
        warn: (message?: unknown) => log(`[update] warn ${String(message ?? "")}`),
        error: (message?: unknown) => log(`[update] error ${String(message ?? "")}`),
        debug: () => undefined,
      };
    } catch {
      // logger 不影响主流程
    }
    if (deps.feedUrl) {
      try {
        driver.setFeedURL({ provider: "generic", url: deps.feedUrl });
      } catch (err) {
        log(`[update] 更新源设置失败：${updateErrorRawText(err)}`);
        configError = {
          code: "invalid-source",
          message: "更新地址配置无效，请检查环境变量或更新配置",
          retryable: false,
        };
      }
    }

    driver.on("checking-for-update", () => {
      if (active !== "check") return;
      meta = {};
      emit("checking");
    });
    driver.on("update-available", (raw) => {
      if (active !== "check") return;
      meta = releaseMetaOf(raw as UpdateInfoLike);
      if (!meta.version) return;
      checkedAt = nowIso();
      emit("available", {}, true);
    });
    driver.on("update-not-available", () => {
      if (active !== "check") return;
      meta = {};
      checkedAt = nowIso();
      emit("not-available");
    });
    driver.on("download-progress", (raw) => {
      if (active !== "download" || downloadCancelledByDriver) return;
      const progress = (raw ?? {}) as UpdateProgressLike;
      const rawTotal = finiteNonNegative(progress.total);
      const metaTotal = finiteNonNegative(meta.size);
      const total = rawTotal && rawTotal > 0 ? rawTotal : undefined;
      const resolvedTotal = total ?? (metaTotal && metaTotal > 0 ? metaTotal : undefined);
      const rawTransferred = finiteNonNegative(progress.transferred);
      const transferred = rawTransferred === undefined
        ? undefined
        : resolvedTotal !== undefined
          ? Math.min(resolvedTotal, rawTransferred)
          : rawTransferred;
      const speed = finiteNonNegative(progress.bytesPerSecond);
      const hasReportedPercent = progress.percent !== undefined && progress.percent !== null;
      const reportedPercent = hasReportedPercent ? Number(progress.percent) : Number.NaN;
      const computedPercent = resolvedTotal !== undefined && transferred !== undefined && resolvedTotal > 0
        ? (transferred / resolvedTotal) * 100
        : 0;
      const percent = clampPercent(Number.isFinite(reportedPercent) ? reportedPercent : computedPercent);
      const remainingMs = speed && speed > 0 && resolvedTotal !== undefined && transferred !== undefined && resolvedTotal > transferred
        ? Math.round(((resolvedTotal - transferred) / speed) * 1000)
        : undefined;
      const cancelling = downloadIsCancelled() || snapshot.state === "cancelling";
      emit(cancelling ? "cancelling" : "downloading", {
        percent,
        ...(transferred !== undefined ? { transferredBytes: transferred } : {}),
        ...(resolvedTotal !== undefined ? { totalBytes: resolvedTotal } : {}),
        ...(speed && speed > 0 ? { bytesPerSecond: speed } : {}),
        ...(remainingMs !== undefined ? { remainingMs } : {}),
      }, true);
    });
    driver.on("update-downloaded", (raw) => {
      if (active !== "download") return;
      if (downloadIsCancelled()) {
        downloadCancelledByDriver = true;
        finishCancelled();
        return;
      }
      const info = raw as UpdateInfoLike;
      if (info?.version) meta = { ...meta, ...releaseMetaOf(info) };
      downloadedAt = nowIso();
      const total = snapshot.totalBytes ?? meta.size;
      emit("downloaded", {
        percent: 100,
        downloadedAt,
        ...(total !== undefined ? { totalBytes: total, transferredBytes: total } : {}),
      }, true);
    });
    driver.on("update-cancelled", () => {
      if (active !== "download") return;
      downloadCancelledByDriver = true;
      finishCancelled();
    });
    driver.on("error", (raw) => {
      if (active === "download" && downloadIsCancelled()) return;
      if (active !== "check" && active !== "download") {
        log(`[update] 后台错误：${updateErrorRawText(raw)}`);
        return;
      }
      const stage: UpdateErrorStage = active === "check" ? "check" : "download";
      const info = classifyUpdateError(raw);
      log(`[update] ${stage} 失败 [${info.code}]：${updateErrorRawText(raw)}`);
      if (stage === "check") checkedAt = nowIso();
      emit("error", {
        error: info.message,
        errorCode: info.code,
        errorStage: stage,
        retryable: info.retryable,
      }, stage !== "check");
    });
    if (configError) {
      emit("error", {
        error: configError.message,
        errorCode: configError.code,
        errorStage: "check",
        retryable: configError.retryable,
      });
    }
  }

  const clearStartupTimer = (): void => {
    if (!startupTimer) return;
    clearTimeout(startupTimer);
    startupTimer = null;
  };

  const ensurePeriodicCheck = (): void => {
    if (!enabled || !automaticChecks || periodicTimer) return;
    periodicTimer = setInterval(() => {
      if (active || installing) return;
      if (snapshot.state === "downloaded" || snapshot.state === "available") return;
      void check();
    }, RECHECK_INTERVAL_MS);
    periodicTimer.unref?.();
  };

  const check = async (): Promise<UpdateSnapshot> => {
    if (active === "check" && activeTask) return activeTask;
    if (!enabled || active || configError || !canCheckForUpdate(snapshot)) return status();
    clearStartupTimer();
    active = "check";
    meta = {};
    downloadedAt = undefined;
    emit("checking");
    let task: Promise<UpdateSnapshot> | null = null;
    task = (async () => {
      try {
        const result = await driver.checkForUpdates();
        if (snapshot.state === "checking") {
          if (result?.isUpdateAvailable && result.updateInfo?.version) {
            meta = releaseMetaOf(result.updateInfo);
            checkedAt = nowIso();
            emit("available", {}, true);
          } else if (result && result.isUpdateAvailable === false) {
            checkedAt = nowIso();
            emit("not-available");
          } else {
            const info = classifyUpdateError(new Error("empty update response"));
            checkedAt = nowIso();
            emit("error", { error: info.message, errorCode: info.code, errorStage: "check", retryable: true });
          }
        }
      } catch (err) {
        if (snapshot.state !== "error" || snapshot.errorStage !== "check") {
          const info = classifyUpdateError(err);
          log(`[update] check 失败 [${info.code}]：${updateErrorRawText(err)}`);
          checkedAt = nowIso();
          emit("error", { error: info.message, errorCode: info.code, errorStage: "check", retryable: info.retryable });
        }
      } finally {
        if (active === "check") active = null;
        if (task && activeTask === task) activeTask = null;
        ensurePeriodicCheck();
      }
      return status();
    })();
    activeTask = task;
    const result = await task;
    if (activeTask === task) activeTask = null;
    return result;
  };

  const download = async (): Promise<UpdateSnapshot> => {
    if (active === "download" && activeTask) return activeTask;
    if (!enabled || active) return status();
    if (snapshot.state === "downloaded") return status();
    if (!canDownloadUpdate(snapshot)) return status();
    const token = deps.createCancellationToken();
    downloadToken = token;
    downloadCancelRequested = false;
    downloadCancelledByDriver = false;
    downloadedAt = undefined;
    active = "download";
    emit("downloading", {
      percent: 0,
      transferredBytes: 0,
      ...(meta.size ? { totalBytes: meta.size } : {}),
    }, true);
    let task: Promise<UpdateSnapshot> | null = null;
    task = (async () => {
      try {
        await driver.downloadUpdate(token);
        if (downloadIsCancelled()) {
          finishCancelled();
        } else if (snapshot.state !== "downloaded") {
          downloadedAt = nowIso();
          const total = snapshot.totalBytes ?? meta.size;
          emit("downloaded", {
            percent: 100,
            downloadedAt,
            ...(total !== undefined ? { totalBytes: total, transferredBytes: total } : {}),
          }, true);
        }
      } catch (err) {
        if (downloadIsCancelled()) {
          finishCancelled();
        } else if (snapshot.state !== "error" || snapshot.errorStage !== "download") {
          const info = classifyUpdateError(err);
          log(`[update] download 失败 [${info.code}]：${updateErrorRawText(err)}`);
          emit("error", {
            error: info.message,
            errorCode: info.code,
            errorStage: "download",
            retryable: info.retryable,
          }, true);
        }
      } finally {
        if (downloadToken === token) downloadToken = null;
        if (active === "download") active = null;
        downloadCancelRequested = false;
        downloadCancelledByDriver = false;
        if (task && activeTask === task) activeTask = null;
      }
      return status();
    })();
    activeTask = task;
    const result = await task;
    if (activeTask === task) activeTask = null;
    return result;
  };

  const cancel = async (): Promise<UpdateSnapshot> => {
    if (active !== "download" || !downloadToken || !canCancelUpdate(snapshot)) return status();
    downloadCancelRequested = true;
    emit("cancelling", progressFields(), true);
    try {
      downloadToken.cancel();
    } catch (err) {
      log(`[update] 取消下载失败：${updateErrorRawText(err)}`);
      if (!downloadCancelledByDriver) {
        downloadCancelRequested = false;
        emit("downloading", progressFields(), true);
      }
      return status();
    }
    const pending = activeTask;
    if (pending) await pending.catch(() => undefined);
    return status();
  };

  const install = async (): Promise<{ ok: boolean; error?: string; errorCode?: UpdateErrorCode }> => {
    if (!enabled) return { ok: false, error: "当前版本未启用自动更新" };
    if (active || installing) return { ok: false, error: "更新正在处理中，请稍候" };
    const decision = canInstallUpdate(snapshot, deps.hasActiveStreams());
    if (!decision.ok) {
      if (snapshot.state === "downloaded") {
        emit("downloaded", {
          error: decision.error,
          errorCode: "blocked",
          errorStage: "install",
          retryable: true,
          ...(downloadedAt ? { downloadedAt } : {}),
        }, true);
        return { ok: false, error: decision.error, errorCode: "blocked" };
      }
      return decision;
    }
    active = "install";
    installing = true;
    emit("installing", {
      ...(downloadedAt ? { downloadedAt } : {}),
    }, true);
    try {
      await deps.shutdown();
    } catch (err) {
      log(`[update] 安装前清理失败（继续安装）：${updateErrorRawText(err)}`);
    }
    try {
      driver.quitAndInstall(false, true);
    } catch (err) {
      installing = false;
      active = null;
      const info = classifyUpdateError(err);
      log(`[update] install 失败 [${info.code}]：${updateErrorRawText(err)}`);
      emit("downloaded", {
        error: info.message,
        errorCode: info.code,
        errorStage: "install",
        retryable: info.retryable,
        ...(downloadedAt ? { downloadedAt } : {}),
      }, true);
      return { ok: false, error: info.message, errorCode: info.code };
    }
    installTimer = setTimeout(() => {
      installTimer = null;
      if (!installing || active !== "install") return;
      installing = false;
      active = null;
      emit("downloaded", {
        error: "安装器未能启动，请重试或手动运行已下载的安装包",
        errorCode: "installer-launch",
        errorStage: "install",
        retryable: true,
        ...(downloadedAt ? { downloadedAt } : {}),
      }, true);
    }, INSTALL_LAUNCH_TIMEOUT_MS);
    installTimer.unref?.();
    return { ok: true };
  };

  const scheduleStartupCheck = (delayMs?: number): void => {
    if (!enabled || configError || automaticChecks) return;
    automaticChecks = true;
    const delay = Math.max(0, Number.isFinite(delayMs) ? Number(delayMs) : DEFAULT_CHECK_DELAY_MS);
    startupTimer = setTimeout(() => {
      startupTimer = null;
      void check();
    }, delay);
    startupTimer.unref?.();
    ensurePeriodicCheck();
  };

  return {
    status,
    check,
    download,
    cancel,
    install,
    isInstalling: () => installing,
    scheduleStartupCheck,
  };
}
