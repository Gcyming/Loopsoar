/**
 * xterm 桥：实例生命周期 + 本地 fit（离线环境无 @xterm/addon-fit，
 * 用 DOM 试探测量字符 cell —— 与 addon-fit 同思路但不依赖内部 API）。
 */
import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { computeTerminalFit } from "./terminalFit.js";

/**
 * 终端配色（与 app.css 的品牌 token 同源）。
 *
 * 为什么不用 xterm 默认主题：默认是「纯黑 + 蓝光标」的通用配色，
 * 在暖白文字 + 余烬橙的界面里像嵌了另一个 App。
 * 这里给一套 Loopsoar 版 16 色：底色 = --ink-0，正文 = --paper，光标/选中 = --ember。
 * ANSI 色相保持可辨识（红/绿/黄/蓝/紫/青齐全），只把饱和度和明度压到与整体一致。
 */
const TERMINAL_THEME = {
  background: "#0a0a0b",
  foreground: "#fcf7f1",
  cursor: "#fc972d",
  cursorAccent: "#0a0a0b",
  selectionBackground: "rgba(252, 151, 45, 0.28)",
  selectionForeground: "#fcf7f1",
  black: "#1d1d23",
  red: "#f4796b",
  green: "#7ac98a",
  yellow: "#e8c06a",
  blue: "#7aa7d9",
  magenta: "#c58bd6",
  cyan: "#69c2c2",
  white: "#c9c2ba",
  brightBlack: "#6e675e",
  brightRed: "#ff9b8f",
  brightGreen: "#9ce0a9",
  brightYellow: "#f7d98f",
  brightBlue: "#9cc2ea",
  brightMagenta: "#dbace8",
  brightCyan: "#8fdcdc",
  brightWhite: "#fcf7f1",
} as const;

/** 等宽字体栈：优先系统自带的现代等宽，Android 上退到 monospace。 */
const TERMINAL_FONT =
  'ui-monospace, "JetBrains Mono", "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace';

export interface UseXtermOptions {
  fontSize?: number;
  fontFamily?: string;
  /** 本地 fit 完成后的回调（页面在此发 resize 帧，v1 引擎侧 no-op）。 */
  onResize?: (cols: number, rows: number) => void;
}

export interface XtermHandle {
  containerRef: RefObject<HTMLDivElement | null>;
  write: (chunk: string) => void;
  /** 手动触发一次 fit（容器尺寸变化时页面调用）。 */
  fit: () => void;
  /** onData 订阅（回显+发送由页面接线）。 */
  onData: (cb: (data: string) => void) => () => void;
  reset: () => void;
}

/** DOM 试探：以 xterm 同字体渲染 10 个 M 量 cell 宽，两行量行高。 */
function measureCell(
  container: HTMLElement,
  fontFamily: string,
  fontSize: number,
): { width: number; height: number } | null {
  const probe = document.createElement("div");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.left = "0";
  probe.style.top = "0";
  probe.style.whiteSpace = "pre";
  probe.style.font = `${fontSize}px ${fontFamily}`;
  probe.textContent = "MMMMMMMMMM";
  const probe2 = document.createElement("div");
  probe2.style.position = "absolute";
  probe2.style.visibility = "hidden";
  probe2.style.whiteSpace = "pre";
  probe2.style.font = `${fontSize}px ${fontFamily}`;
  probe2.textContent = "M\nM";
  container.appendChild(probe);
  container.appendChild(probe2);
  try {
    const width = probe.getBoundingClientRect().width / 10;
    const box = probe2.getBoundingClientRect();
    const height = box.height / 2;
    if (width <= 0 || height <= 0) return null;
    return { width, height };
  } finally {
    probe.remove();
    probe2.remove();
  }
}

/** 读 padding 的像素值（getComputedStyle 返回 "8px"；非法值按 0）。 */
function parsePx(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function fitTerminal(
  term: Terminal,
  container: HTMLElement,
  fontFamily: string,
  fontSize: number,
  onResize: ((cols: number, rows: number) => void) | undefined,
): void {
  const cell = measureCell(container, fontFamily, fontSize);
  if (!cell) return;
  // 必须用内容盒：clientWidth 含 padding（.terminal-host 左右共 16px），
  // 否则列数偏大 → xterm-screen 溢出 → 页面滚动条振荡 → ResizeObserver 死循环。
  const styles = getComputedStyle(container);
  const paddingX = parsePx(styles.paddingLeft) + parsePx(styles.paddingRight);
  const paddingY = parsePx(styles.paddingTop) + parsePx(styles.paddingBottom);
  const { cols, rows } = computeTerminalFit(
    container.clientWidth,
    container.clientHeight,
    paddingX,
    paddingY,
    cell.width,
    cell.height,
  );
  if (term.cols !== cols || term.rows !== rows) {
    term.resize(cols, rows);
    onResize?.(cols, rows);
  }
}

export function useXterm(options: UseXtermOptions = {}): XtermHandle {
  const { fontSize = 13, fontFamily = TERMINAL_FONT } = options;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const dataListenersRef = useRef(new Set<(data: string) => void>());
  const onResizeRef = useRef(options.onResize);
  onResizeRef.current = options.onResize;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const term = new Terminal({
      fontSize,
      fontFamily,
      scrollback: 5000,
      convertEol: false,
      cursorBlink: true,
      theme: TERMINAL_THEME,
      fontWeight: 400,
      fontWeightBold: 600,
      lineHeight: 1.25,
      letterSpacing: 0,
    });
    term.open(container);
    termRef.current = term;

    const fit = () => {
      const current = termRef.current;
      if (!current) return;
      fitTerminal(current, container, fontFamily, fontSize, (cols, rows) => onResizeRef.current?.(cols, rows));
    };
    fit();
    // rAF 合并：同一帧内多次 RO 通知只 fit 一次（另外 RO 回调里同步 resize 易触发
    // "ResizeObserver loop completed with undelivered notifications"）。
    let rafId: number | null = null;
    const scheduleFit = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        fit();
      });
    };
    const observer = new ResizeObserver(() => scheduleFit());
    observer.observe(container);

    const disposable = term.onData((data) => {
      for (const listener of dataListenersRef.current) listener(data);
    });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      disposable.dispose();
      term.dispose();
      termRef.current = null;
    };
    // 实例只建一次：fontSize/fontFamily 变化 v1 不支持热换。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const write = (chunk: string) => {
    termRef.current?.write(chunk);
  };
  const fit = () => {
    const container = containerRef.current;
    const term = termRef.current;
    if (!container || !term) return;
    fitTerminal(term, container, fontFamily, fontSize, (cols, rows) => onResizeRef.current?.(cols, rows));
  };
  const onData = (cb: (data: string) => void) => {
    dataListenersRef.current.add(cb);
    return () => {
      dataListenersRef.current.delete(cb);
    };
  };
  const reset = () => {
    termRef.current?.reset();
  };

  return { containerRef, write, fit, onData, reset };
}
