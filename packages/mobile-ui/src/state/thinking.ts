/**
 * 思考档位。
 *
 * **值必须是上游认识的那几个词**：OpenAI 兼容端点只接受
 * `minimal / low / medium / high / xhigh / max`，中文会被直接 400
 * （`400 reasoning_effort: expected one of ...`）。上一版把中文当值发出去，
 * 就是"怎么调都报错"的原因。
 *
 * 所以这里分两层：
 *   · value —— 发出去的字符串，永远是上游的词汇；
 *   · label —— 界面上给人看的中文。
 *
 * 「默认」是**不发这个字段**（厂商默认，多数端点等于不思考），不是第七个档位。
 * 它永远在列表第一位、永远可选。
 */
export interface EffortLevel {
  /** 发给宿主的档位；空串 = 不发，用厂商默认。 */
  value: string;
  /** 界面上显示的名字。 */
  label: string;
}

/** 上游通用词汇（按"想得越深越靠后"排序）。 */
export const CANONICAL_EFFORTS: string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

const LABELS: Record<string, string> = {
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
};

/** 旧版本可能把中文写进了配置：读回来时统一折算成上游词汇。 */
const LEGACY: Record<string, string> = {
  "极低": "minimal",
  "低": "low",
  "中": "medium",
  "高": "high",
  "超高": "xhigh",
  "最高": "max",
  "默认": "",
};

export function normalizeEffortValue(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (LABELS[value]) return value;
  const mapped = LEGACY[value];
  return mapped === undefined ? value : mapped;
}

export function effortLabel(value: string): string {
  if (!value) return "默认";
  return LABELS[value] ?? value;
}

export interface EffortSource {
  thinking?: boolean;
  thinkingEfforts?: string[];
}

/**
 * 当前模型可选的档位。
 *
 *   · 没开「支持思考」       → 只有「默认」
 *   · 开了且上游/内置表给了 → 用给的那几个（一定是英文词汇）
 *   · 开了但没给             → 用通用六档，让上游裁决
 */
export function visibleEffortLevels(model: EffortSource | undefined): EffortLevel[] {
  if (!model || model.thinking !== true) return [{ value: "", label: "默认" }];
  const declared = (model.thinkingEfforts ?? []).map(normalizeEffortValue).filter(Boolean);
  const values = declared.length > 0 ? declared : CANONICAL_EFFORTS;
  return [{ value: "", label: "默认" }, ...values.map((value) => ({ value, label: effortLabel(value) }))];
}

/** 换模型后旧档位可能不再支持 → 回落到「默认」。 */
export function normalizeEffort(effort: string, model: EffortSource | undefined): string {
  const value = normalizeEffortValue(effort);
  const levels = visibleEffortLevels(model);
  return levels.some((level) => level.value === value) ? value : "";
}
