/**
 * 自动更新 Electron 薄适配层。
 *
 * 状态机与并发/取消/错误策略在 autoUpdateCore.ts（无 electron，可单测）；
 * 本文件只把 electron-updater 单例和 CancellationToken 接进去。
 */
import { app } from "electron";
import { autoUpdater, CancellationToken } from "electron-updater";
import {
  createAutoUpdate as createCore,
  type AutoUpdateDeps,
  type AutoUpdateHandle,
  type CancellationTokenLike,
  type UpdateDriver,
} from "./autoUpdateCore.js";

export type {
  AutoUpdateDeps,
  AutoUpdateHandle,
  CancellationTokenLike,
  UpdateDriver,
  UpdateSnapshot,
} from "./autoUpdateCore.js";
export type { UpdateState } from "./autoUpdateCore.js";

export function createAutoUpdate(deps: Omit<AutoUpdateDeps, "driver" | "createCancellationToken">): AutoUpdateHandle {
  return createCore({
    ...deps,
    driver: autoUpdater as unknown as UpdateDriver,
    createCancellationToken: () => new CancellationToken() as CancellationTokenLike,
  });
}

/** 应用是否支持自动更新（打包态 + Windows）。 */
export function autoUpdateSupported(): boolean {
  return app.isPackaged && process.platform === "win32";
}
