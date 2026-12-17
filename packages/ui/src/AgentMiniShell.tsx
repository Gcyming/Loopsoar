/**
 * 独立 Agent 小窗（?mini=1）的外壳：透明窗口 + 一块可几何过渡的面板。
 *
 * 为什么从 App.tsx 抽出：这是纯「窗口几何 + 层级」的渲染，与会话/浏览器状态无关，
 * 留在组合根里只是把入口撑长（source-size 守卫只降不升）。
 * 面板内是真实 UI（尺寸钉住不重排）；最小化/还原时面板做 left/top/width/height 过渡，
 * 图标层叠在面板上淡入淡出。
 */
import * as React from "react";
import { styles } from "./appStyles.js";
import { NO_DRAG_REGION } from "./theme.js";
import { getLanguage, t } from "./i18n.js";

export interface AgentMiniShellProps {
  children: React.ReactNode;
  contentRef: React.RefObject<HTMLDivElement | null>;
  beginIconDrag?: (event: React.PointerEvent<HTMLDivElement>) => void;
  agentIconMode: boolean;
  /** 面板几何过渡状态（null = 静止）。 */
  agentFloat: { phase: string; durationMs: number } | null;
  floatRect: { x: number; y: number; width: number; height: number } | null;
  stableIconRect: { x: number; y: number; width: number; height: number } | null;
  contentHidden: boolean;
  contentBaseOpacity: number;
  freezeW?: number;
  freezeH?: number;
  iconShown: boolean;
  iconTransition: string;
  panelTransition: string;
}

export default function AgentMiniShell({
  children,
  contentRef,
  beginIconDrag,
  agentIconMode,
  agentFloat,
  floatRect,
  stableIconRect,
  contentHidden,
  contentBaseOpacity,
  freezeW,
  freezeH,
  iconShown,
  iconTransition,
  panelTransition,
}: AgentMiniShellProps): React.ReactElement {
  return (
    <div style={styles.agentShellMini}>
      <div
        data-agent-panel
        // 图标态把点击/拖动挂在面板层：连面板圆角裁切掉的四角也能接收事件（图标层在圆角外会被 clip 命中失败）。
        onPointerDown={agentIconMode && !agentFloat ? beginIconDrag : undefined}
        style={{
          ...styles.agentPanel,
          left: floatRect ? floatRect.x : stableIconRect ? stableIconRect.x : 0,
          top: floatRect ? floatRect.y : stableIconRect ? stableIconRect.y : 0,
          width: floatRect ? floatRect.width : stableIconRect ? stableIconRect.width : "100%",
          height: floatRect ? floatRect.height : stableIconRect ? stableIconRect.height : "100%",
          ...(agentFloat ? { transition: panelTransition } : null),
        }}
      >
        <div
          ref={contentRef}
          style={{
            // 图标态稳定后直接不渲染会话内容：既避免 420×720 的隐形容器在 56px 窗口里继续布局/绘制，
            // 也移除它内部的窗口拖拽区（-webkit-app-region: drag 会抢走图标上的点击 → 只有局部能点）。
            display: agentIconMode && !agentFloat ? "none" : "flex",
            flexDirection: "column",
            width: freezeW ?? "100%",
            height: freezeH ?? "100%",
            flex: "0 0 auto",
            minWidth: 0,
            opacity: contentBaseOpacity,
            transition: "none",
            pointerEvents: contentHidden ? "none" : "auto",
          }}
        >
          {children}
        </div>
        <div
          className="agent-float-icon"
          data-agent-icon
          role="button"
          aria-label={t(getLanguage(), "chat.agentIconRestore")}
          title={t(getLanguage(), "chat.agentIconRestore")}
          style={{
            ...styles.agentFloatIcon,
            // 全窗 no-drag：盖住隐藏内容可能残留的拖拽区，保证图标任意位置都能点击/拖动。
            ...NO_DRAG_REGION,
            opacity: iconShown ? 1 : 0,
            pointerEvents: agentIconMode && !agentFloat ? "auto" : "none",
            cursor: agentIconMode && !agentFloat ? "grab" : "default",
            transition: iconTransition,
          }}
        >
          <img src="./logo.png" alt="Loopsoar" width={56} height={56} draggable={false} style={{ display: "block" }} />
        </div>
      </div>
    </div>
  );
}
