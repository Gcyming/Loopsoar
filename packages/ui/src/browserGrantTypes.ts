/**
 * 站点授权（UI 侧类型）：与 shell 的 browser:grants / grantSite / revokeSite 返回值一一对应。
 *
 * 单独成文件的原因与 kernelTypes.ts 相同：types.d.ts 有体量预算，这类"某域的返回形状"拆开更清楚。
 */
export type BrowserGrantAction = "navigate" | "read" | "type" | "click" | "upload" | "download" | "clipboard" | "payment";

export interface BrowserGrantEntryView {
  origin: string;
  actions: BrowserGrantAction[];
  grantedBy: "user" | "session" | "config";
  at: number;
  expiresAt?: number;
  note?: string;
}

export interface BrowserGrantsView {
  ok: boolean;
  entries: BrowserGrantEntryView[];
  /** 落盘文件里被跳过的条目（UI 应提示"授权记录有损坏"）。 */
  corrupt: Array<{ index: number; reason: string }>;
  reason?: string;
}

export interface BrowserGrantWriteResult {
  ok: boolean;
  entry?: BrowserGrantEntryView;
  removed?: boolean;
  error?: string;
}

/** 全部动作（顺序即 UI 展示顺序）。 */
export const BROWSER_GRANT_ACTIONS: { key: BrowserGrantAction; label: string; hint: string }[] = [
  { key: "read", label: "读取", hint: "截图/快照/等待/读剪贴板之外的只读观察" },
  { key: "navigate", label: "导航", hint: "前进/后退/刷新/新开页面" },
  { key: "click", label: "点击", hint: "点击、选择、拖拽" },
  { key: "type", label: "输入", hint: "填写表单、按键" },
  { key: "download", label: "下载", hint: "触发并读取下载" },
  { key: "upload", label: "上传", hint: "把本地文件送出去（每次仍需确认）" },
  { key: "clipboard", label: "剪贴板", hint: "读写剪贴板（可能含凭据）" },
  { key: "payment", label: "支付", hint: "支付/转账类（每次仍需确认）" },
];
