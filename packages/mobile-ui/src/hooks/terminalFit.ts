/**
 * xterm 本地 fit 的纯计算（可单测，不碰 DOM/xterm 实例）。
 *
 * 背景（P6 §4.3）：直接用 container.clientWidth 会把 padding 也算进可用宽度
 * （.terminal-host padding 8px×2 + 6px×2），1280px 容器算出 151 列 → xterm-screen
 * 1273px 超出内容宽 1264px → 页面横向滚动条出现/消失 → clientWidth 1280↔1265
 * 振荡 → fit 在 150/151 列之间无限循环，console 持续刷 ResizeObserver loop。
 * 这里统一按内容盒（clientWidth - padding）计算，并由调用方给 .terminal-host 加
 * overflow:hidden 兜底（字符 cell 宽度四舍五入的 1px 误差也不触发页面级滚动）。
 */

/** 与 xterm/服务端约定一致的最大行/列（见 terminalApi 的 TERMINAL_SIZE_MAX）。 */
export const MAX_TERMINAL_DIMENSION = 1000;

function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export interface TerminalFit {
  cols: number;
  rows: number;
}

/**
 * 按内容盒计算 cols/rows：
 *   · contentW = max(0, clientWidth - paddingX)，contentH 同理；
 *   · cols = clamp(floor(contentW / cellWidth), 1, 1000)，rows 同理；
 *   · cell 尺寸非法（0/NaN/负数）时按 1 处理，绝不产出 0 或 NaN。
 */
export function computeTerminalFit(
  clientWidth: number,
  clientHeight: number,
  paddingX: number,
  paddingY: number,
  cellWidth: number,
  cellHeight: number,
): TerminalFit {
  const contentWidth = Math.max(0, nonNegative(clientWidth) - nonNegative(paddingX));
  const contentHeight = Math.max(0, nonNegative(clientHeight) - nonNegative(paddingY));
  const cw = Number.isFinite(cellWidth) && cellWidth > 0 ? cellWidth : 1;
  const ch = Number.isFinite(cellHeight) && cellHeight > 0 ? cellHeight : 1;
  return {
    cols: Math.max(1, Math.min(MAX_TERMINAL_DIMENSION, Math.floor(contentWidth / cw))),
    rows: Math.max(1, Math.min(MAX_TERMINAL_DIMENSION, Math.floor(contentHeight / ch))),
  };
}
