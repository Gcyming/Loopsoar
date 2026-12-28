/**
 * 自动更新的纯策略（不 import electron，可单测）：
 *   · 只有 downloaded 才能安装；
 *   · Agent 回合运行中禁止安装（避免静默重启打断任务）；
 *   · 安装前必须先走退出清理。
 */
export type UpdateStateName =
  | "disabled"
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "cancelling"
  | "downloaded"
  | "installing"
  | "error";

export interface UpdatePolicySnapshot {
  state: UpdateStateName;
  version?: string;
  errorStage?: "check" | "download" | "install";
}

export type InstallDecision = { ok: true } | { ok: false; error: string };

/** 安装门禁：状态 + 是否有运行中的 Agent 回合。 */
export function canInstallUpdate(snapshot: UpdatePolicySnapshot, hasActiveStreams: boolean): InstallDecision {
  if (snapshot.state === "disabled") return { ok: false, error: "当前版本未启用自动更新" };
  if (snapshot.state !== "downloaded") return { ok: false, error: "没有已下载的更新" };
  if (hasActiveStreams) return { ok: false, error: "Agent 正在运行，请停止后再安装更新" };
  return { ok: true };
}

/** 检查/下载的可用性（UI 按钮禁用逻辑与主进程保持一致）。 */
export function canCheckForUpdate(snapshot: UpdatePolicySnapshot): boolean {
  if (snapshot.state === "idle" || snapshot.state === "not-available" || snapshot.state === "available") return true;
  // 安装失败时保留的仍是已下载包；这时重新检查会丢掉可直接重试的安装状态。
  return snapshot.state === "error" && snapshot.errorStage !== "install";
}

export function canDownloadUpdate(snapshot: UpdatePolicySnapshot): boolean {
  return snapshot.state === "available" ||
    (snapshot.state === "error" && snapshot.errorStage === "download" && Boolean(snapshot.version));
}

export function canCancelUpdate(snapshot: UpdatePolicySnapshot): boolean {
  return snapshot.state === "downloading";
}
