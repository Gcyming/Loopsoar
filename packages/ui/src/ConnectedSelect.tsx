/**
 * 应用内统一下拉选择器。
 *
 * 不使用原生 <select>：原生 option 弹层由系统绘制，既不跟随 Loopsoar 主题，也无法和触发框
 * 做到同宽无缝衔接。这里复用 AnchoredPopover，列表 Portal 到 body，视觉与键盘交互都走
 * `.connected-select-*` 这一套 token：列表默认与触发框同宽、零间隙，并随上下翻转切换连接侧圆角。
 * 居中档位文案的选项不能被挤到折行，必要时只把列表向右扩到能完整容纳最宽选项，触发框仍按当前值取宽。
 */
import * as React from "react";
import AnchoredPopover from "./AnchoredPopover.js";
import type { PopoverPlacement } from "./popoverPosition.js";
import { usePopover } from "./popover.js";
import { BRAND } from "./theme.js";
import { attachedTriggerCornerClasses, type AttachedGeometry } from "./attachedGeometry.js";
import HoverMarquee from "./HoverMarquee.js";
import { CHIP_LABEL_MAX_WIDTH } from "./StableWidthLabel.js";

export interface ConnectedSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** 可选的前置图标（如搜索引擎标志、能力图标）。 */
  leading?: React.ReactNode;
}

/**
 * 居中档位菜单的可用宽度只由边框/内边距和文字决定。这个常量不参与触发框宽度：
 * popover 左右边框+内边距 (2 + 12) 与选项左右边框+内边距 (2 + 24) 合计 40px。
 * 选项前另有 16px 图标与 7px gap；选中项字重 600，故测量统一取 600 字重的最宽值。
 */
const CENTERED_MENU_CHROME_WIDTH = 40;
const CENTERED_OPTION_LEADING_WIDTH = 16 + 7;
/** 长档位列表会滚动；经典滚动条也占宽度，不能拿它挤压选项文字。 */
const CENTERED_MENU_SCROLLBAR_WIDTH = 18;

function measureCenteredMenuMinWidth(
  trigger: HTMLButtonElement,
  options: readonly ConnectedSelectOption[],
): number {
  if (typeof document === "undefined") return 0;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return 0;
  const triggerStyle = window.getComputedStyle(trigger);
  context.font = `600 ${triggerStyle.fontSize || "12px"} ${triggerStyle.fontFamily}`;
  let widest = 0;
  for (const option of options) {
    const width = context.measureText(option.label).width
      + (option.leading ? CENTERED_OPTION_LEADING_WIDTH : 0);
    if (width > widest) widest = width;
  }
  return widest > 0 ? Math.ceil(widest + CENTERED_MENU_CHROME_WIDTH + CENTERED_MENU_SCROLLBAR_WIDTH) : 0;
}

/** 没有可选值时的内部空态；给了 onAction 时整行变成可点击的跳转入ロ。 */
export interface ConnectedSelectEmpty {
  title: string;
  description?: string;
  /** 可选的外部动作去向名称（例如“前往供应商设置 →”）。 */
  actionLabel?: string;
  onAction?: () => void;
  actionTestId?: string;
}

export interface ConnectedSelectProps {
  value: string;
  options: readonly ConnectedSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  title?: string;
  disabled?: boolean;
  /** 自定义高度时请同时给 minHeight：.connected-select-trigger 默认带 34px 的最小触达高度。 */
  style?: React.CSSProperties;
  /** 仅触发框展示的图标；选项自带 leading 时以选项为准。 */
  triggerLeading?: React.ReactNode;
  triggerClassName?: string;
  testId?: string;
  menuTestId?: string;
  modelId?: string;
  /** 兼容直接透传 data-* 的调用点（取 testId 缺省值）。 */
  "data-testid"?: string;
  "data-model-id"?: string;
  /** 展开后没有可用选项时，在浮层内部显示的说明（不要放在浮层外）。 */
  empty?: ConnectedSelectEmpty;
  /** 仅指定控件启用居中：触发值和列表选项共用同一条中轴，其他下拉保持左对齐。 */
  centered?: boolean;
}

interface AttachedState {
  side: "top" | "bottom";
  geometry: AttachedGeometry | null;
}

export function ConnectedSelect({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder,
  title,
  disabled = false,
  style,
  triggerLeading,
  triggerClassName,
  testId,
  menuTestId,
  modelId,
  "data-testid": dataTestId,
  "data-model-id": dataModelId,
  empty,
  centered = false,
}: ConnectedSelectProps): React.ReactElement {
  const resolvedTestId = testId ?? dataTestId;
  const resolvedModelId = modelId ?? dataModelId;
  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [attached, setAttached] = React.useState<AttachedState | null>(null);
  const [menuMinWidth, setMenuMinWidth] = React.useState(0);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const baseId = React.useId().replace(/:/g, "");
  const triggerId = `connected-select-${baseId}`;
  const listId = `${triggerId}-listbox`;
  const optionId = (index: number): string => `${listId}-opt-${index}`;

  usePopover(triggerId, open, setOpen);

  const enabledIndices = React.useMemo(
    () => options.flatMap((option, index) => (option.disabled ? [] : [index])),
    [options],
  );
  const selectedIndex = React.useMemo(
    () => options.findIndex((option) => option.value === value && !option.disabled),
    [options, value],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const hasDisplayValue = Boolean(selectedOption) || value !== "";
  const displayLabel = selectedOption?.label ?? value ?? "";
  const hasAvailableOptions = enabledIndices.length > 0;
  const showEmpty = !hasAvailableOptions;
  // 调用方每次渲染都会重建 options；用标签/前置图标的签名判断菜单宽度是否真的需要重测。
  const menuFitKey = options
    .map((option) => `${option.label}\u0000${option.leading ? "1" : "0"}`)
    .join("\u0001");

  React.useLayoutEffect(() => {
    if (!centered || !hasAvailableOptions) {
      setMenuMinWidth((previous) => (previous === 0 ? previous : 0));
      return;
    }
    const trigger = triggerRef.current;
    if (!trigger) return;
    let cancelled = false;
    const measure = (): void => {
      if (cancelled) return;
      const next = measureCenteredMenuMinWidth(trigger, options);
      setMenuMinWidth((previous) => (previous === next ? previous : next));
    };
    measure();
    // Web 字体就绪后字形可能变宽，再测一遍；取消标记避免卸载或签名变化后写回旧宽度。
    if (typeof document !== "undefined" && document.fonts) {
      void document.fonts.ready.then(measure).catch(() => {});
    }
    return () => {
      cancelled = true;
    };
    // menuFitKey 已覆盖 options 中会影响测量的 label / leading；不能依赖调用方内联重建的 options 引用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centered, hasAvailableOptions, menuFitKey]);

  React.useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  React.useEffect(() => {
    if (!open) setAttached(null);
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    if (activeIndex >= 0 && enabledIndices.includes(activeIndex)) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : enabledIndices[0] ?? -1);
  }, [open, activeIndex, enabledIndices, selectedIndex]);

  React.useLayoutEffect(() => {
    if (!open || activeIndex < 0) return;
    const list = panelRef.current;
    const option = list?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    if (option && typeof option.scrollIntoView === "function") {
      option.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex]);

  const initialActiveIndex = (): number => {
    const selected = options.findIndex((option) => option.value === value && !option.disabled);
    return selected >= 0 ? selected : enabledIndices[0] ?? -1;
  };

  const openList = (): void => {
    if (disabled) return;
    const next = initialActiveIndex();
    setActiveIndex(next);
    setOpen(true);
  };

  const choose = (index: number): void => {
    const option = options[index];
    if (!option || option.disabled) return;
    setOpen(false);
    if (option.value !== value) onChange(option.value);
    triggerRef.current?.focus();
  };

  const moveActive = (step: 1 | -1): void => {
    if (enabledIndices.length === 0) {
      setActiveIndex(-1);
      return;
    }
    const position = enabledIndices.indexOf(activeIndex);
    const nextPosition =
      position < 0
        ? step > 0
          ? 0
          : enabledIndices.length - 1
        : (position + step + enabledIndices.length) % enabledIndices.length;
    setActiveIndex(enabledIndices[nextPosition]);
  };

  const onPlacementChange = React.useCallback((next: PopoverPlacement, nextGeometry?: AttachedGeometry): void => {
    setAttached({
      side: next.startsWith("top") ? "top" : "bottom",
      geometry: nextGeometry ?? null,
    });
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    const key = event.key;
    if (key === "Escape") {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (key === "Tab") {
      if (open) setOpen(false);
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openList();
        return;
      }
      moveActive(key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (open && (key === "Home" || key === "End")) {
      event.preventDefault();
      setActiveIndex(
        key === "Home" ? enabledIndices[0] ?? -1 : enabledIndices[enabledIndices.length - 1] ?? -1,
      );
      return;
    }
    if (open && (key === "Enter" || key === " ")) {
      event.preventDefault();
      if (activeIndex >= 0) {
        choose(activeIndex);
      } else if (empty?.onAction) {
        // 空态行不是可勾选的模型/身份值：只跳去补配置，不把占位文案写回控件值。
        setOpen(false);
        empty.onAction();
      }
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const needle = key.toLocaleLowerCase();
      const start = Math.max(0, enabledIndices.indexOf(activeIndex));
      const ordered = open
        ? [...enabledIndices.slice(start), ...enabledIndices.slice(0, start)]
        : enabledIndices;
      const match = ordered.find((index) => options[index].label.toLocaleLowerCase().startsWith(needle));
      if (match !== undefined) {
        if (!open) setOpen(true);
        setActiveIndex(match);
      }
    }
  };

  const attachedBelow = open && attached?.side === "bottom";
  const attachedAbove = open && attached?.side === "top";
  const triggerClass = [
    "connected-select-trigger",
    open ? "is-open" : "",
    attachedBelow ? "is-below" : "",
    attachedAbove ? "is-above" : "",
    open ? attachedTriggerCornerClasses(attached?.geometry) : "",
    triggerClassName ?? "",
    centered ? "is-label-centered" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        data-popover-trigger
        data-testid={resolvedTestId}
        data-model-id={resolvedModelId}
        data-value={value}
        title={title ?? (selectedOption?.label ?? (hasDisplayValue ? displayLabel : undefined))}
        disabled={disabled}
        className={triggerClass}
        // 展开时保留控件原有底色；中性描边由 .is-open 固定，避免与菜单融成一块或冒出品牌亮边。
        style={style}
        onClick={() => {
          if (open) setOpen(false);
          else openList();
        }}
        onKeyDown={onKeyDown}
      >
        {triggerLeading ?? selectedOption?.leading ? (
          <span className="connected-select-leading" aria-hidden="true">
            {triggerLeading ?? selectedOption?.leading}
          </span>
        ) : null}
        <span className={`connected-select-value${hasDisplayValue ? "" : " is-placeholder"}`}>
          {centered ? (
            <HoverMarquee
              text={hasDisplayValue ? displayLabel : placeholder ?? ""}
              triggerSelector={`#${triggerId}`}
              style={{ maxWidth: CHIP_LABEL_MAX_WIDTH }}
            />
          ) : (
            hasDisplayValue ? displayLabel : placeholder ?? ""
          )}
        </span>
        <span aria-hidden="true" className="connected-select-chevron">▾</span>
      </button>
      <AnchoredPopover
        anchorRef={triggerRef}
        open={open && !disabled}
        onClose={() => setOpen(false)}
        attached
        matchAnchorWidth
        {...(centered && menuMinWidth > 0 ? { minWidth: menuMinWidth } : {})}
        placement="bottom-start"
        onPlacementChange={onPlacementChange}
      >
        <div
          ref={panelRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          data-testid={menuTestId}
          className={`connected-select-panel${centered ? " is-label-centered" : ""}`}
        >
          {showEmpty && empty ? (
            empty.onAction ? (
              <button
                type="button"
                role="option"
                aria-selected={false}
                tabIndex={-1}
                className="connected-select-empty-action"
                data-testid={empty.actionTestId}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                  empty.onAction?.();
                }}
              >
                <span className="connected-select-empty-body">
                  <span className="connected-select-empty-title">{empty.title}</span>
                  {empty.description ? <span className="connected-select-empty-desc">{empty.description}</span> : null}
                </span>
                {empty.actionLabel ? (
                  <span className="connected-select-empty-link" aria-hidden="true">{empty.actionLabel} →</span>
                ) : null}
              </button>
            ) : (
              <div className="connected-select-empty" role="status">
                <span className="connected-select-empty-title">{empty.title}</span>
                {empty.description ? <span className="connected-select-empty-desc">{empty.description}</span> : null}
              </div>
            )
          ) : null}
          {hasAvailableOptions
            ? options.map((option, index) => {
                const selected = index === selectedIndex;
                const active = index === activeIndex;
                return (
                  <button
                    key={`${option.value}:${index}`}
                    id={optionId(index)}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-disabled={option.disabled ? true : undefined}
                    disabled={option.disabled}
                    tabIndex={-1}
                    data-option-index={index}
                    data-value={option.value}
                    className={[
                      "connected-select-option",
                      active ? "is-active" : "",
                      selected ? "is-selected" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onMouseEnter={() => {
                      if (!option.disabled) setActiveIndex(index);
                    }}
                    onClick={() => choose(index)}
                  >
                    {option.leading ? (
                      <span aria-hidden="true" className="connected-select-leading">{option.leading}</span>
                    ) : null}
                    <span className="connected-select-option-label" title={option.label}>{option.label}</span>
                  </button>
                );
              })
            : null}
        </div>
      </AnchoredPopover>
    </>
  );
}
