/**
 * 内置智能体的模型清单（模型菜单里「Loopsoar」目录下的第二层）。
 *
 * 为什么抽出来：Composer 已有 1400 行上限守卫，而这段是纯展示（provider 分组 + 能力徽标），
 * 与输入区状态无关，最适合独立成文件。
 */
import * as React from "react";
import { Icon } from "./Icon.js";
import HoverMarquee from "./HoverMarquee.js";
import { useT } from "./i18n.js";
import { formatContextWindow, supportsImageInput, type ModelGroup } from "./modelGroups.js";
import { isFreeModel } from "loopsoar-contracts/cliEffort";
import { BRAND } from "./theme.js";
import type { ProviderStatus } from "./types.js";
import MenuEmptyAction from "./MenuEmptyAction.js";

export interface ProviderModelListProps {
  groups: ModelGroup[] | null;
  provider: ProviderStatus | null;
  onChooseModel: (modelId: string, providerId: string) => void;
  styles: Record<string, React.CSSProperties>;
  /** 搜索词：按模型 id / 供应商名过滤（146 个模型时没有搜索等于不可用）。 */
  query?: string;
  /** 没有任何可用模型时，整块空态作为入口打开供应商设置。 */
  onManage?: () => void;
}

export default function ProviderModelList({ groups, provider, onChooseModel, styles, query = "", onManage }: ProviderModelListProps): React.ReactElement {
  const tr = useT();
  if (groups === null) return <div style={styles.modelMenuItem}>{tr("composer.modelMenuLoading")}</div>;
  const q = query.trim().toLowerCase();
  const shown = q
    ? groups
        .map((group) => ({
          ...group,
          models: group.models.filter(
            (model) => model.id.toLowerCase().includes(q) || group.provider.toLowerCase().includes(q),
          ),
        }))
        .filter((group) => group.models.length > 0)
    : groups;
  if (shown.length === 0) {
    if (q) return <div style={{ ...styles.modelMenuItem, opacity: 0.6, cursor: "default" }}>{tr("composer.modelMenuNoMatch")}</div>;
    if (!onManage) return <div style={styles.modelMenuItem}>{tr("composer.modelMenuEmpty")}</div>;
    return (
      <div style={{ padding: "2px 0" }}>
        <MenuEmptyAction
          title={tr("composer.modelMenuEmptyTitle")}
          description={tr("composer.modelMenuEmpty")}
          actionLabel={tr("composer.modelMenuEmptyAction")}
          onAction={onManage}
          testId="model-menu-empty-action"
        />
      </div>
    );
  }
  return (
    <>
      {shown.map((group) => (
        <div key={group.providerId} style={styles.modelGroup}>
          <div style={styles.modelGroupHead}>
            {/* 供应商名放不下时省略号 + 悬停循环滚动（用户要求：挤不下的文本一律滚动显示）。 */}
            <HoverMarquee
              text={group.provider}
              title={group.provider}
              triggerSelector=".model-item"
              style={{ ...styles.modelGroupName, flex: "0 1 auto" }}
            />
            <span style={styles.modelGroupBadge}>
              {tr("composer.modelCount", {
                total: String(group.models.length),
                free: String(group.models.filter((model) => isFreeModel(model.id)).length),
              })}
            </span>
            {group.plan ? (
              <span style={styles.modelGroupBadge}>
                {tr(group.plan === "go" ? "composer.modelPlanGo" : "composer.modelPlanPayg")}
              </span>
            ) : null}
            {group.active ? <span style={styles.modelGroupBadge}>{tr("composer.modelCurrent")}</span> : null}
          </div>
          {group.models.map((model) => {
            const current = group.active && model.id === provider?.model;
            // 紧凑能力提示：上下文窗口（1M/131K）+ 图片输入徽标；无值不渲染，避免菜单变宽。
            const contextLabel = formatContextWindow(model.contextWindow);
            const imageInput = supportsImageInput(model.vision, model.inputModalities);
            return (
              <button
                key={`${group.providerId}-${model.id}`}
                type="button"
                className="model-item"
                style={{ ...styles.modelMenuItem, ...(current ? styles.modelMenuItemActive : {}) }}
                onClick={() => onChooseModel(model.id, group.providerId)}
                title={`${group.provider} · ${model.id}${contextLabel ? ` · ${contextLabel}` : ""}${imageInput ? ` · ${tr("composer.modelBadge.image")}` : ""}${model.thinkingEfforts?.length ? ` · ${model.thinkingEfforts.join("/")}` : ""}`}
              >
                {/* 模型名单独占一个可收缩单元格：名字长时省略号 + 悬停滚动，徽标永远留在同一行。 */}
                <span style={styles.modelItemName}>
                  <HoverMarquee text={model.id} triggerSelector=".model-item" style={{ flex: "1 1 auto" }} />
                  {contextLabel ? <span style={styles.modelHint}>{contextLabel}</span> : null}
                  {model.thinking ? <span style={styles.modelBadge}>{tr("composer.modelBadge.thinking")}</span> : null}
                  {imageInput ? <span style={styles.modelBadge}>{tr("composer.modelBadge.image")}</span> : null}
                </span>
                {current ? <Icon name="check" size={12} /> : null}
              </button>
            );
          })}
        </div>
      ))}
    </>
  );
}
