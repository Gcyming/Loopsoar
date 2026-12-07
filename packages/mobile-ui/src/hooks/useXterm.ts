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
      // 手机屏幕一次只看几十行：5000 行的回滚在低端机上光是维护缓冲区就要几十毫秒，
      // 而用户几乎不会翻那么远。1000 行足够回溯，滚动明显更跟手。
      scrollback: 1000,
      convertEol: false,
      cursorBlink: true,
      theme: TERMINAL_THEME,
      fontWeight: 400,
      fontWeightBold: 600,
      lineHeight: 1.2,
      letterSpacing: 0,
      // 移动端 WebView 没有硬件加速的 canvas 优化，DOM 渲染器在小屏上反而更稳。
      // 关掉"平滑滚动"：它每帧都要重算滚动位置，流式输出时会和写屏抢主线程。
      smoothScrollDuration: 0,
      // 允许鼠标/触摸选中：长按复制命令输出是终端最常见的动作之一。
      rightClickSelectsWord: false,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 1,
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
      // 待写内容直接丢弃：组件正在卸载，写进一个已 dispose 的终端只会抛错。
      pendingRef.current = "";
      term.dispose();
      termRef.current = null;
    };
    // 实例只建一次：fontSize/fontFamily 变化 v1 不支持热换。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 写屏合批。
   *
   * 为什么不能直接 write：终端输出是"每行一次"甚至"每几个字符一次"的高频流
   * （`yes`、`pnpm install`、编译输出），每帧几十上百次 write 会把 xterm 的
   * 解析器打满，主线程一卡，输入回显就延迟——这就是"性能一般"的来源。
   * 这里用 rAF 把同一帧的写入合并成一次，并按 64KB 截断单帧积压（超长输出优先保最新）。
   */
  const pendingRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);
  const flushWrite = () => {
    rafRef.current = null;
    const text = pendingRef.current;
    if (!text) return;
    pendingRef.current = "";
    termRef.current?.write(text);
  };
  const write = (chunk: string) => {
    if (!chunk) return;
    pendingRef.current += chunk;
    // 单帧积压上限：超出就立刻冲一次，避免"攒了几百 KB 才画"导致长时间白屏
    if (pendingRef.current.length > 64 * 1024) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      flushWrite();
      return;
    }
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(flushWrite);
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
    // 先丢掉待写内容：reset 的语义是"清屏重来"，随后补写的旧积压会让画面倒退。
    pendingRef.current = "";
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    termRef.current?.reset();
  };

  return { containerRef, write, fit, onData, reset };
}
