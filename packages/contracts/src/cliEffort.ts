/**
 * 外部 CLI 的推理档位白名单（单一产地）。
 *
 * 为什么放在 contracts：UI 要用它决定「展示哪几档」，core 要用它决定「参数怎么拼」。
 * 两边各写一份必然漂移，而漂移的代价是「界面给你一个档位，CLI 收到就报错退出」。
 *
 * 取值来自各家 --help 的实测：
 *   claude   --effort    (low, medium, high, xhigh, max)
 *   hermes   --reasoning (none, minimal, low, medium, high, xhigh, max, ultra)
 *   codex    推理档位     (minimal, low, medium, high)
 *   gemini                (low, medium, high)
 *   opencode / custom     无（传 variant 会 "Variant unavailable"，整轮失败）
 */
export const CLI_EFFORT_OPTIONS: Record<string, readonly string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  hermes: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
  codex: ["minimal", "low", "medium", "high"],
  gemini: ["low", "medium", "high"],
  opencode: [],
  custom: [],
};

/**
 * 是否免费模型（单一产地：UI 标徽标、core 判排序都用这一份）。
 *
 * 各家写法不统一：`muse-ember-1.1-free` / `OpenCode API / Muse Ember 1.1 Free` /
 * `SubQ Savant 1.4 (FREE)`。名字里带 free 是唯一稳定的共同点；`freemium` 不算（那是商业模式）。
 */
export function isFreeModel(id: string, label?: string): boolean {
  const text = String(id || "") + " " + String(label || "");
  const lower = text.toLowerCase();
  if (/freemium|freeform/.test(lower)) return false;
  if (/\-free($|[-_])/.test(lower)) return true;
  if (/\(free\)/.test(lower)) return true;
  if (/免费/.test(text)) return true;
  return /(^|[^a-z])free([^a-z]|$)/.test(lower);
}
/** 某家 CLI 支持的档位（空数组 = 不支持，UI 应隐藏选择器）。 */
export function cliEffortOptions(kind: string): readonly string[] {
  return CLI_EFFORT_OPTIONS[kind] ?? [];
}

/** 把 UI 的档位值收敛到该家认得的集合里；不认得就丢弃（绝不透传错值）。 */
export function normalizeCliEffort(kind: string, raw: string | undefined): string | null {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const options = cliEffortOptions(kind);
  if (!value || options.length === 0) return null;
  return options.includes(value) ? value : null;
}
