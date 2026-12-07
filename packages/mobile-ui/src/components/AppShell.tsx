/**
 * 应用壳：顶栏 + 主体（Agent/浏览器 双页滑轨）+ 右下角设置。
 *
 * 顶栏三种形态：
 *   一级页（会话/浏览器）—— **最左侧**永远是拨片：[Agent|浏览器] + 列表按钮。
 *     拨片不是"切换后消失"的临时控件：它表达的是"当前在哪一侧"，
 *     消失会让用户失去方位感。切到浏览器时列表按钮平滑收起（宽度→0 + 淡出），
 *     切回 Agent 再平滑展开——这正是"左拨只剩拨片、右拨列表回来"。
 *   二级页（终端/文件/设置/模型）—— 左侧只有返回箭头，右侧留空。
 *   任意一级页 —— 右下角一颗圆形设置钮，位置与拇指自然落点一致。
 *
 * 主体是**滑轨**（.app-stage）：两页并排各占 100%，靠 translateX 切换。
 * 这样"左滑去浏览器、右滑回 Agent"既是按钮行为，也是手势行为，二者共用同一段位移。
 */
import type { ReactNode } from "react";
import { Icon } from "../icons/index.js";
import type { ComposerEngine } from "./Composer.js";

export type AppTab = "chat" | "browser" | "terminal" | "files" | "settings" | "model";

export interface AppShellProps {
  tab: AppTab;
  connected: boolean;
  title: string;
  /** 二级页：显示返回箭头。 */
  onBack?: (() => void) | undefined;
  /** 一级页：当前引擎（决定拨片高亮与滑轨位置）。 */
  engine: ComposerEngine;
  /** 拨片点击：直接给目标引擎（左浏览器 / 右 Agent）。 */
  onEngineChange: (engine: ComposerEngine) => void;
  onOpenDrawer: () => void;
  /** 右上角：打开终端。只在 Agent 侧出现（浏览器页放这两个键会误触）。 */
  onTerminal?: () => void;
  /** 右上角：新建会话。 */
  onNewChat?: () => void;
  /** 滑轨（Agent + 浏览器两页）；不传表示用 children。 */
  stage?: ReactNode;
  drawerSlot?: ReactNode;
  children?: ReactNode;
}

const PAGE_LABELS: Record<AppTab, string> = {
  chat: "",
  browser: "",
  terminal: "终端",
  files: "文件",
  settings: "设置",
  model: "模型",
};

export function AppShell(props: AppShellProps) {
  const {
    tab, connected, title, onBack, engine, onEngineChange,
    onOpenDrawer, onTerminal, onNewChat, stage, drawerSlot, children,
  } = props;
  /**
   * 右上角动作只在 Agent 侧、一级页出现。
   *
   * 为什么不在浏览器页也留着：那两个键是"回会话里干活"的动作，
   * 在浏览器页按到它们会直接把网页顶掉；而浏览器有自己的工具条。
   */
  const backMode = Boolean(onBack);
  const pageLabel = PAGE_LABELS[tab];
  const isBrowser = engine === "browser";

  return (
    <div className="app-shell">
      <header className="app-topbar">
        {backMode ? (
          <button type="button" className="app-icon-btn" onClick={onBack} aria-label="返回">
            <Icon name="back" size={19} />
          </button>
        ) : (
          <div className="app-engine-pill" role="group" aria-label="切换 Agent 与浏览器">
            {/* 左=浏览器、右=Agent。滑块跟着"当前在哪一侧"走，
                所以 is-browser 时停在左侧（translateX(0)），否则推到右侧。 */}
            <span className={"app-engine-thumb" + (isBrowser ? "" : " is-agent")} aria-hidden="true" />
            <button
              type="button"
              className={"app-engine-opt" + (isBrowser ? " is-active" : "")}
              aria-pressed={isBrowser}
              title="浏览器"
              onClick={() => onEngineChange("browser")}
            >
              <Icon name="globe" size={15} />
            </button>
            <button
              type="button"
              className={"app-engine-opt" + (isBrowser ? "" : " is-active")}
              aria-pressed={!isBrowser}
              title="Agent 会话"
              onClick={() => onEngineChange("agent")}
            >
              <Icon name="agent" size={15} />
            </button>
            {/* 列表按钮：浏览器侧整体收起（宽度与透明度同时过渡），只剩拨片本身。 */}
            <button
              type="button"
              className={"app-engine-list" + (isBrowser ? " is-hidden" : "")}
              onClick={onOpenDrawer}
              aria-label="展开会话列表"
              aria-hidden={isBrowser}
              tabIndex={isBrowser ? -1 : 0}
            >
              <Icon name="menu" size={15} />
            </button>
          </div>
        )}

        <div className="app-topbar-title">
          {pageLabel ? (
            <span className="app-topbar-page">{pageLabel}</span>
          ) : (
            <>
              <span className={`app-conn-dot ${connected ? "app-conn-dot-on" : ""}`} />
              <span className="app-topbar-name">{isBrowser ? "浏览器" : title}</span>
            </>
          )}
        </div>

        {/* 右侧：终端 / 新建会话。上一版把它们删了，用户找不到入口。 */}
        {backMode || isBrowser ? null : (
          <div className="app-topbar-actions">
            {onTerminal ? (
              <button type="button" className="app-icon-btn" onClick={onTerminal} aria-label="终端">
                <Icon name="terminal" size={19} />
              </button>
            ) : null}
            {onNewChat ? (
              <button type="button" className="app-icon-btn" onClick={onNewChat} aria-label="新建会话">
                <Icon name="newChat" size={19} />
              </button>
            ) : null}
          </div>
        )}
      </header>

      <main className="app-main">
        {stage}
        {children}
      </main>

      {drawerSlot}
    </div>
  );
}
