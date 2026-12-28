/** 自动更新状态快照（与主进程 autoUpdateCore 的 UpdateSnapshot 对齐）。 */
export interface UpdateInfoView {
  state: "disabled" | "idle" | "checking" | "available" | "not-available" | "downloading" | "cancelling" | "downloaded" | "installing" | "error";
  currentVersion?: string;
  channel?: "stable" | "beta";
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
  downloadedAt?: string;
  cancelled?: boolean;
  error?: string;
  errorCode?: string;
  errorStage?: "check" | "download" | "install";
  retryable?: boolean;
  checkedAt?: string;
}
