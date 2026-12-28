/**
 * 外部 CLI 相关的界面类型（从 types.d.ts 拆出）。
 *
 * 为什么单独成文件：types.d.ts 有 1400 行上限守卫（它承载整个 LoopsoarAPI 表面），
 * 而「接入外部 CLI」是一整块相对独立的概念（连接方式 + 探测结果），拆出来既省行数也更好找。
 */

/** 已知的外部 CLI（与 core/externalCli 的预设同源）。 */
export type ExternalCliKind = "claude" | "codex" | "opencode" | "hermes" | "gemini" | "custom";

/** 外部 CLI 探测结果（设置页「一键接入」用）。 */
export interface ExternalCliProbe {
  kind: ExternalCliKind;
  label: string;
  bin: string;
  hint: string;
  docs?: string;
  supportsResume: boolean;
  supportsModel: boolean;
  /** 是否在 PATH 里找到了。 */
  available: boolean;
  /** 找到的绝对路径（未装时为空）。 */
  path: string;
}

/** 预热结果：每个已接入的 CLI 各自是否成功、花了多久。 */
export interface PrewarmResult {
  ok: boolean;
  results: { kind: string; ok: boolean; ms: number; error?: string }[];
}

/** 某个 CLI 在某个模型下支持的推理档位（空数组 = 不支持，UI 应隐藏选择器）。 */
export interface CliEffortsResult {
  ok: boolean;
  options: string[];
  /** 上游当前值（如 default）。 */
  current: string;
  /** 当前模型不可用、上游未声明档位或 ACP 请求失败时的可读原因。 */
  error?: string;
  note?: string;
}

/** 某个外部 CLI 自己能用的一个模型（菜单里作为该智能体的二级条目）。 */
export interface CliModelOption {
  /** 传给该 CLI 的模型标识（原样透传）。 */
  id: string;
  /** 展示名。 */
  label: string;
  /** 来源：命令实测 / 配置读取 / 内置别名（菜单可标注可信度）。 */
  source: "probe" | "config" | "builtin";
  /** 分组（provider 名）。 */
  group?: string;
  /** 免费层模型：菜单标「免费」并排到前面。 */
  free?: boolean;
}
