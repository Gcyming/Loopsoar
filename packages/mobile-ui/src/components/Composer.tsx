/**
 * 输入框：**只有输入区 + 发送键**，没有引擎切换、没有分隔线。
 *
 * 为什么去掉引擎按钮：它已经被搬到顶栏的拨片里（与 PC 同构）。输入框里再放一个
 * 会把"我要说话"这件事挤到右边，而且两个入口做同一件事只会让人犹豫。
 *
 * 为什么没有分隔线：输入框与正文之间用**背景明度差**分层，不用一条线。
 * 线是"表格"的语言，聊天界面用它会让整页看起来像被切开的表单。
 *
 * 展开逻辑保留：聚焦或有文字时展开模型 chip 与加号。
 * 这两个动作属于"发起一次请求"，收起时不该抢视线。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons/index.js";
import type { IconName } from "../icons/index.js";

export type ComposerEngine = "agent" | "browser";

export interface ComposerMenuItem {
  key: string;
  icon: IconName;
  label: string;
  hint?: string;
  onSelect: () => void;
}

export interface ComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  running?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  placeholder?: string;
  modelSlot?: React.ReactNode;
  menuItems?: ComposerMenuItem[];
  /**
   * 挂载在当前输入框上的网页（「就此页问 AI」的结果）。
   *
   * 为什么显示成输入框上的徽标：用户必须**看见**自己正在谈哪一页，
   * 否则他发出去的话在模型眼里就是无主语的（上一版正是这样，模型回答"我不知道你指哪个网页"）。
   */
  attachedPage?: { url: string; title: string } | null;
  onRemoveAttachedPage?: () => void;
  /**
   * 运行中插话：有内容时主按钮变「插话」，停止移到旁边的小按钮。
   *
   * 为什么不再让主按钮永远等于"停止"：运行中输入的内容用户是想**补充**给模型的
   * （"顺便也看看 B"），而不是要掐掉当前轮。PC 就是这个语义：
   * 主按钮=发送/插话，停止是独立动作。
   */
  onSteer?: () => void;
  /** 插话是否正在投递（避免连点产生重复队列项）。 */
  steering?: boolean;
  /** 插话被拒绝的原因（no-running / full…），显示在输入框上方。 */
  steerError?: string | null;
}

export function Composer(props: ComposerProps) {
  const {
    value, onChange, onSubmit, running, onStop, disabled, placeholder, modelSlot, menuItems,
    attachedPage, onRemoveAttachedPage, onSteer, steering, steerError,
  } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const expanded = focused || value.trim().length > 0 || menuOpen;

  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown);
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, [menuOpen]);

  useEffect(() => () => {
    if (blurTimer.current !== null) clearTimeout(blurTimer.current);
  }, []);

  /** 运行中 → 走插话；空闲 → 正常发送。两者的"有内容才可点"判定一致。 */
  const submit = () => {
    if (!value.trim() || disabled) return;
    if (running && onSteer) {
      onSteer();
      return;
    }
    onSubmit();
  };

  const menu = useMemo(() => menuItems ?? [], [menuItems]);

  return (
    <div className={"composer" + (expanded ? " is-expanded" : "")} ref={rootRef}>
      {attachedPage ? (
        <div className="composer-attached">
          <Icon name="globe" size={13} />
          <span className="composer-attached-title">{attachedPage.title || attachedPage.url}</span>
          <button
            type="button"
            className="composer-attached-remove"
            onClick={() => onRemoveAttachedPage?.()}
            aria-label="取消挂载网页"
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      ) : null}
      {menuOpen && menu.length > 0 ? (
        <div className="composer-menu">
          {menu.map((item) => (
            <button
              key={item.key}
              type="button"
              className="composer-menu-item"
              onClick={() => {
                setMenuOpen(false);
                item.onSelect();
              }}
            >
              <Icon name={item.icon} size={16} />
              <span className="composer-menu-label">{item.label}</span>
              {item.hint ? <span className="composer-menu-hint">{item.hint}</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {steerError ? <div className="composer-steer-error">{steerError}</div> : null}

      <div className="composer-shell">
        <div className="composer-row">
          <div className="composer-field">
            <textarea
              className="composer-input"
              value={value}
              rows={1}
              placeholder={placeholder ?? "发消息…"}
              onFocus={() => {
                if (blurTimer.current !== null) clearTimeout(blurTimer.current);
                setFocused(true);
              }}
              onBlur={() => {
                blurTimer.current = setTimeout(() => setFocused(false), 200);
              }}
              onChange={(event) => {
                onChange(event.target.value);
                const el = event.target as HTMLTextAreaElement;
                el.style.height = "auto";
                el.style.height = Math.min(el.scrollHeight, 140) + "px";
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
          </div>

          {/* 发送键用 flex 居中而不是靠 align-items: flex-end：
              多行输入时它应该停在整块区域的垂直中线，而不是被 textarea 拽到最下面。 */}
          <div className="composer-actions">
            {/*
              运行中：有内容 → 主按钮是「插话」；无内容 → 主按钮是「停止」。
              这是 PC 的行为（主按钮 = 发送/插话，停止始终可达），
              也是唯一不会让人误触停止的排布。
            */}
            {running && value.trim() ? (
              <button
                type="button"
                className="composer-send composer-steer"
                disabled={steering}
                onClick={submit}
                aria-label="插话"
                title="作为补充指令插入当前回合（不打断生成）"
              >
                <Icon name="steer" size={17} />
              </button>
            ) : (
              <button
                type="button"
                className={"composer-send" + (running ? " composer-stop" : "")}
                onClick={running ? onStop : submit}
                disabled={!running && (!value.trim() || disabled)}
                aria-label={running ? "停止" : "发送"}
              >
                <Icon name={running ? "stop" : "send"} size={17} />
              </button>
            )}
            {running && value.trim() ? (
              <button type="button" className="composer-stop-mini" onClick={onStop} aria-label="停止">
                <Icon name="stop" size={13} />
              </button>
            ) : null}
          </div>
        </div>

        <div className="composer-tools" aria-hidden={!expanded}>
          <div className="composer-tools-inner">
            {modelSlot}
            <button
              type="button"
              className="composer-plus"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="更多"
              aria-expanded={menuOpen}
            >
              <Icon name="plus" size={18} />
            </button>
            <span className="composer-hint">Enter 发送 · Shift+Enter 换行</span>
          </div>
        </div>
      </div>
    </div>
  );
}
