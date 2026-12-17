/**
 * 输入框文件拖放的 UI 逻辑（从 Composer 抽出，避免组合根继续变胖）。
 *
 * 分工：真实路径只有 preload 拿得到（webUtils.getPathForFile），它 postMessage 进来；
 * 这里只负责两件纯 UI 的事：
 *   ① dragover 时高亮整块输入区、离开/松手恢复（告诉用户「松手会变成附件」）；
 *   ② preload 没生效（旧构建 / webUtils 缺失 / 事件被别处吞掉）时给出明确提示，不静默失败。
 *
 * onDrop 在任何情况下都先 preventDefault：否则 Chromium 会把文件当导航目标，
 * 主窗口直接白屏（这是用户最初报的现象）。
 */
import * as React from "react";

export interface ComposerFileDrop {
  /** 文件正被拖到输入框上方：用于高亮。 */
  dragActive: boolean;
  /** 挂到 composer 根节点。 */
  dropProps: {
    onDragOver: (event: React.DragEvent<HTMLElement>) => void;
    onDragLeave: (event: React.DragEvent<HTMLElement>) => void;
    onDrop: (event: React.DragEvent<HTMLElement>) => void;
  };
  /** preload 送来的路径已被接收：取消本次拖放的兜底提示（同一次拖放不重复提示）。 */
  markHandled: () => void;
}

/** onDrop 之后等多久还没收到 preload 的路径就认定通道失效；message 事件在同一任务末尾派发，600ms 足够。 */
export const DROP_FALLBACK_DELAY_MS = 600;

/**
 * onDrop 的纯决策（可单测，不碰 DOM）：
 *   · 带 Files：必须 preventDefault（否则 Chromium 导航到 file:// 白屏），并起兜底计时器；
 *   · 不带 Files（普通文本/链接拖放）：完全交给浏览器默认行为，不干预。
 */
export function dropFallbackPlan(types: ReadonlyArray<string> | null | undefined): {
  preventDefault: boolean;
  armFallback: boolean;
} {
  const hasFiles = Array.from(types ?? []).includes("Files");
  return { preventDefault: hasFiles, armFallback: hasFiles };
}

export function useComposerFileDrop(options: { onUnavailable: () => void }): ComposerFileDrop {
  const [dragActive, setDragActive] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);
  // 回调可能每次渲染都变（内联箭头函数）：放进 ref，计时器触发时永远用最新的那个。
  const onUnavailableRef = React.useRef(options.onUnavailable);
  onUnavailableRef.current = options.onUnavailable;

  const markHandled = React.useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return {
    dragActive,
    markHandled,
    dropProps: {
      onDragOver: (event) => {
        if (!event.dataTransfer?.types?.includes("Files")) return;
        // 阻止 Chromium 默认的「把文件拖到窗口 = 导航到 file://」行为。
        event.preventDefault();
        setDragActive(true);
      },
      onDragLeave: (event) => {
        // 子元素之间的 dragleave 也会冒泡到这里：目标仍是 composer 的后代时不能熄灭，
        // 没有 relatedTarget 的 dragleave（离开窗口）才恢复。
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        setDragActive(false);
      },
      onDrop: (event) => {
        setDragActive(false);
        const plan = dropFallbackPlan(event.dataTransfer ? Array.from(event.dataTransfer.types) : null);
        if (!plan.preventDefault) return;
        event.preventDefault();
        if (!plan.armFallback) return;
        markHandled();
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          onUnavailableRef.current();
        }, DROP_FALLBACK_DELAY_MS);
      },
    },
  };
}
