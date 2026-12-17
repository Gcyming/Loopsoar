/**
 * 探测：这台机器上装了哪些外部 CLI（纯逻辑 + 注入 exists，core 不碰 fs/PATH）。
 *
 * 为什么要探测而不是让用户手填路径：用户的真实处境是「Claude / codex / opencode 都装了，
 * 但没地方接」。设置页打开时直接把「已装 / 未装」列出来，点一下就能接，是这件事的全部体验。
 */
import { EXTERNAL_CLI_PRESETS, type ExternalCliKind, type ExternalCliPreset } from "./types.js";
import { acpCommandFor } from "./acp.js";

export interface ProbeDeps {
  /** 在 PATH 里找可执行文件，返回绝对路径或 null（壳层用 fs/PATH 实现）。 */
  which(bin: string): string | null;
}

export interface ExternalCliProbeResult {
  kind: ExternalCliKind;
  label: string;
  bin: string;
  hint: string;
  docs?: string;
  supportsResume: boolean;
  supportsModel: boolean;
  /**
   * 是否支持 ACP（协议层）。
   *
   * 这一个布尔值决定了体验的档次：ACP = 思考逐片 + 工具带状态与结果 + 正文逐字；
   * 否则只有「整段正文 + 只有名字的工具」。设置页据此标注，用户才知道自己接了什么。
   */
  supportsAcp: boolean;
  /** 是否可用（PATH 里找到了）。 */
  available: boolean;
  /** 找到的绝对路径（available=false 时为空）。 */
  path: string;
}

export function probeExternalClis(deps: ProbeDeps): ExternalCliProbeResult[] {
  return EXTERNAL_CLI_PRESETS.map((preset: ExternalCliPreset) => {
    // custom 没有固定 bin：永远「可用」（由用户自己填命令）。
    if (preset.kind === "custom") {
      return {
        kind: preset.kind,
        label: preset.label,
        bin: preset.bin,
        hint: preset.hint,
        supportsResume: preset.supportsResume,
        supportsModel: preset.supportsModel,
        supportsAcp: false,
        available: true,
        path: "",
      };
    }
    const found = deps.which(preset.bin);
    return {
      kind: preset.kind,
      label: preset.label,
      bin: preset.bin,
      hint: preset.hint,
      ...(preset.docs ? { docs: preset.docs } : {}),
      supportsResume: preset.supportsResume,
      supportsModel: preset.supportsModel,
      supportsAcp: acpCommandFor(preset.kind) !== null,
      available: Boolean(found),
      path: found ?? "",
    };
  });
}
