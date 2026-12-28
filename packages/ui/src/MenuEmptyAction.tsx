/**
 * 菜单空态里的说明卡片。
 *
 * 无可用内容时，说明只出现在展开列表的第一个占位里；需要补配置时空态本身就是入口，
 * 而不是在弹层外侧再叠一行提示。与 ConnectedSelect 的空态共用同一套样式。
 */
import * as React from "react";

export interface MenuEmptyActionProps {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction: () => void;
  testId?: string;
}

export default function MenuEmptyAction({ title, description, actionLabel, onAction, testId }: MenuEmptyActionProps): React.ReactElement {
  return (
    <button
      type="button"
      role="menuitem"
      className="connected-select-empty-action"
      data-testid={testId}
      onClick={(event) => {
        event.stopPropagation();
        onAction();
      }}
    >
      <span className="connected-select-empty-body">
        <span className="connected-select-empty-title">{title}</span>
        {description ? <span className="connected-select-empty-desc">{description}</span> : null}
      </span>
      {actionLabel ? <span className="connected-select-empty-link" aria-hidden="true">{actionLabel} →</span> : null}
    </button>
  );
}
