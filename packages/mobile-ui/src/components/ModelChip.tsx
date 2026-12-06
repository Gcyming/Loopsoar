/**
 * 顶部模型 chip：hello.llm / health.llm → 模型名；未配置时提示并可跳设置页。
 */
import { Icon } from "../icons/index.js";
import type { MobileLlmInfo } from "../api/types.js";

export interface ModelChipProps {
  llm: MobileLlmInfo | null;
  onOpenSettings: () => void;
}

export function ModelChip({ llm, onOpenSettings }: ModelChipProps) {
  const configured = Boolean(llm?.configured);
  const label = configured ? llm?.model || "默认模型" : "未配置模型";
  return (
    <button
      type="button"
      className={`model-chip ${configured ? "" : "model-chip-warn"}`}
      onClick={onOpenSettings}
      title={configured ? "打开设置" : "点此配置模型"}
    >
      {configured ? <span className="model-chip-dot" /> : <Icon name="warning" size={13} />}
      <span className="model-chip-text">{label}</span>
    </button>
  );
}
