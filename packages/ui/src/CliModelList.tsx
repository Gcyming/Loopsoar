/**
 * 外部 CLI 的模型列表：**扁平**（只按“智能体/提供商”这一层分类）。
 *
 * 为什么不再做二级分组：用户明确要求「按提供商分类就够了」——
 * 智能体那一层已经是 provider 了，再在里面分组只会让列表出现多层嵌套与多余换行。
 * 原本分组是为了遮丑（ACP 曾返回所有已认证 provider 的合集），
 * 现在壳层已经按 `filterOwnModels` 只保留本家模型（opencode 从 395 → 13），分组不再需要。
 */
import * as React from "react";
import { BRAND } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import type { CliModelOption } from "./types.js";

export interface CliModelListProps {
  models: CliModelOption[];
  selectedId?: string;
  onChoose: (id: string) => void;
  query: string;
  itemStyle: React.CSSProperties;
  activeItemStyle: React.CSSProperties;
  nameStyle: React.CSSProperties;
  badgeStyle: React.CSSProperties;
}

export default function CliModelList({
  models,
  selectedId,
  onChoose,
  query,
  itemStyle,
  activeItemStyle,
  nameStyle,
  badgeStyle,
}: CliModelListProps): React.ReactElement {
  const tr = useT();
  const q = query.trim().toLowerCase();

  const shown = React.useMemo(() => {
    const filtered = q
      ? models.filter((m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
      : models;
    // 免费优先：用户最常找的就是它们。
    return filtered.slice().sort((a, b) => Number(Boolean(b.free)) - Number(Boolean(a.free)));
  }, [models, q]);

  if (models.length === 0) {
    return <div style={{ ...itemStyle, opacity: 0.6 }}>{tr("composer.executorModelEmpty")}</div>;
  }

  return (
    <>
      {/* 计数：一眼知道这一家有多少、其中多少免费。 */}
      <div style={{ ...badgeStyle, border: "none", padding: "4px 0", opacity: 0.7 }}>
        {tr("composer.modelCount", { total: String(models.length), free: String(models.filter((m) => m.free).length) })}
      </div>
      {shown.length === 0 ? (
        <div style={{ ...itemStyle, opacity: 0.6 }}>{tr("composer.modelMenuNoMatch")}</div>
      ) : null}
      {shown.map((model) => {
        const picked = selectedId === model.id;
        return (
          <button
            key={model.id || "default"}
            type="button"
            className="model-item"
            style={{ ...itemStyle, ...(picked ? activeItemStyle : {}) }}
            onClick={() => onChoose(model.id)}
            title={model.label === model.id ? undefined : model.label}
            data-testid="executor-model-item"
          >
            {/* 单行不换行：长名字用省略号，徽标不挤到第二行（用户反馈过异常换行）。 */}
            <span style={{ ...nameStyle, flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {model.label}
            </span>
            {model.free ? (
              <span style={{ ...badgeStyle, color: BRAND.ochreHover, flexShrink: 0 }}>{tr("composer.modelFree")}</span>
            ) : null}
            {picked ? <Icon name="check" size={12} /> : null}
          </button>
        );
      })}
    </>
  );
}
