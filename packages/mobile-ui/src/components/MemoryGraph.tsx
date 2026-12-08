/**
 * 记忆图：把记忆按"会话归属 + 语义链接"画成点线图，支持 2D / 3D 两种视图。
 *
 * 为什么值得有：列表看不出「哪些记忆是同一簇、哪些是孤岛」。
 * 图上孤零零的点就是该删/该合并的候选——这是 PC 面板最有用的一个视图，
 * 也是"记忆真的在积累"最直观的证据。
 *
 * 为什么改 canvas（原来是 SVG）：3D 视图每帧要重投影上百个点和线，
 * SVG 每次改属性都会触发布局；canvas 只画一遍像素。
 * PC 端（MemoryGraphView.tsx）也是 canvas 自绘，零第三方依赖——这里照它的做法。
 *
 * 3D 的几何：把环带当成一个有厚度的圆盘（外圈更远），
 * 先绕 Y 旋转（yaw）再绕 X 俯仰（pitch），最后做透视除法；节点按深度排序绘制。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryApi, MemoryGraphView } from "../api/memoryApi.js";

export interface MemoryGraphProps {
  api: MemoryApi;
}

type Mode = "2d" | "3d";

const MODE_KEY = "loopsoar.mobile.memoryGraph.mode";
const COLORS = { origin: "#c8763c", session: "#5b8def", fact: "#9aa4b2", drift: "#5eead4" };

function readMode(): Mode {
  try {
    return window.localStorage.getItem(MODE_KEY) === "3d" ? "3d" : "2d";
  } catch {
    return "2d";
  }
}

function colorOf(node: MemoryGraphView["nodes"][number]): string {
  if (node.kind === "origin") return COLORS.origin;
  if (node.kind === "session") return COLORS.session;
  return COLORS.fact;
}

/** 稳定散列：给每个节点一点 z 抖动，同半径的点才不共面（圆盘才有厚度）。 */
function hash01(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

export function MemoryGraph({ api }: MemoryGraphProps) {
  const [graph, setGraph] = useState<MemoryGraphView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(() => readMode());
  const [selected, setSelected] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef({ yaw: -0.45, pitch: 0.62, zoom: 1 });
  const dragRef = useRef<{ active: boolean; x: number; y: number; moved: boolean }>({ active: false, x: 0, y: 0, moved: false });

  const load = useCallback(async () => {
    try {
      setGraph(await api.graph());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    try {
      window.localStorage.setItem(MODE_KEY, mode);
    } catch {
      // 隐私模式下 localStorage 会抛：视图偏好丢了不影响使用
    }
  }, [mode]);

  /**
   * 绘制：每次 mode/数据/选中变化都重画。
   *
   * 3D 的拖拽是**命令式**的：拖动时直接改 viewRef 并重画，
   * 不走 setState——否则每个 pointermove 都会触发一次 React 渲染，
   * 手机上直接掉帧（这正是 PC 端用 ref 存视角的原因）。
   */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !graph) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = wrap.clientWidth || 320;
    const height = 320;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // 归一化：宿主给的是布局坐标（可能是 0..320 或任意量纲），这里统一映射到 [-1,1]
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const node of graph.nodes) {
      minX = Math.min(minX, node.x);
      maxX = Math.max(maxX, node.x);
      minY = Math.min(minY, node.y);
      maxY = Math.max(maxY, node.y);
    }
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    const span = Math.max(spanX, spanY);
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.42;

    const { yaw, pitch, zoom } = viewRef.current;
    const projected = new Map<string, { x: number; y: number; z: number; scale: number }>();
    for (const node of graph.nodes) {
      const nx = ((node.x - (minX + maxX) / 2) / span) * 2;
      const ny = ((node.y - (minY + maxY) / 2) / span) * 2;
      if (mode === "2d") {
        projected.set(node.id, { x: cx + nx * radius * zoom, y: cy + ny * radius * zoom, z: 0, scale: 1 });
        continue;
      }
      // 圆盘厚度：半径越大越"远"（更负的 z），再叠一点按 id 的抖动
      const r = Math.hypot(nx, ny);
      const z = (hash01(node.id) - 0.5) * 0.12 - r * 0.18;
      // 绕 Y 旋转
      const x1 = nx * Math.cos(yaw) - z * Math.sin(yaw);
      const z1 = nx * Math.sin(yaw) + z * Math.cos(yaw);
      // 绕 X 俯仰
      const y2 = ny * Math.cos(pitch) - z1 * Math.sin(pitch);
      const z2 = ny * Math.sin(pitch) + z1 * Math.cos(pitch);
      // 透视除法
      const perspective = 1 / (1 + z2 * 0.9);
      projected.set(node.id, {
        x: cx + x1 * radius * zoom * perspective,
        y: cy + y2 * radius * zoom * perspective,
        z: z2,
        scale: perspective,
      });
    }

    // 连线：先画远的（3D 画家算法）
    for (const edge of graph.edges) {
      const from = projected.get(edge.from);
      const to = projected.get(edge.to);
      if (!from || !to) continue;
      const alpha = mode === "3d" ? Math.max(0.08, Math.min(0.4, 0.34 - (from.z + to.z) * 0.3)) : 0.22;
      ctx.strokeStyle = edge.kind === "semantic" ? COLORS.drift : "rgba(154,164,178," + alpha.toFixed(3) + ")";
      ctx.globalAlpha = alpha;
      ctx.lineWidth = edge.kind === "semantic" ? 1.2 : 0.8;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 节点：3D 按 z 从远到近
    const ordered = [...graph.nodes].sort((a, b) => (projected.get(a.id)?.z ?? 0) - (projected.get(b.id)?.z ?? 0));
    for (const node of ordered) {
      const point = projected.get(node.id);
      if (!point) continue;
      const r = (2.6 + node.importance / 4.5) * (mode === "3d" ? Math.max(0.55, point.scale) : 1);
      ctx.globalAlpha = 0.35 + Math.min(1, Math.max(0, node.activation)) * 0.65;
      ctx.fillStyle = selected === node.id ? "#ffd7a8" : colorOf(node);
      ctx.beginPath();
      ctx.arc(point.x, point.y, r, 0, Math.PI * 2);
      ctx.fill();
      if (selected === node.id) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "#ffb74d";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }, [graph, mode, selected]);

  useEffect(() => {
    draw();
    // 容器宽度会随旋转/分栏变化，重画一次即可（不做 ResizeObserver，避免与滚动互扰）
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [draw]);

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (mode !== "3d") return;
    dragRef.current = { active: true, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag.active) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
    drag.x = event.clientX;
    drag.y = event.clientY;
    viewRef.current.yaw += dx * 0.01;
    viewRef.current.pitch = Math.max(-1.2, Math.min(1.2, viewRef.current.pitch + dy * 0.008));
    draw();
  };
  const onPointerUp = () => {
    dragRef.current.active = false;
  };

  if (error) return <div className="settings-err">{error}</div>;
  if (!graph) return <div className="settings-muted">读取中…</div>;
  if (graph.nodes.length === 0) {
    return <div className="settings-muted">还没有记忆可画。对话里说「记住…」或手动添加几条。</div>;
  }

  return (
    <div className="memory-graph">
      <div className="memory-graph-head">
        <span className="memory-graph-title">关系图</span>
        <div className="memory-graph-modes">
          <button type="button" className={"chip" + (mode === "2d" ? " chip-on" : "")} onClick={() => setMode("2d")}>
            2D
          </button>
          <button type="button" className={"chip" + (mode === "3d" ? " chip-on" : "")} onClick={() => setMode("3d")}>
            3D
          </button>
        </div>
      </div>
      {/* 画布是拖拽旋转（3D）与查看（2D）的区域，必须显式否决手势：
          上一版用户在这里横向拖动就被判成"左滑切浏览器"。 */}
      <div className="memory-graph-canvas" ref={wrapRef} data-no-swipe="">
        <canvas
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          style={{ touchAction: mode === "3d" ? "none" : "auto" }}
        />
        {mode === "3d" ? <span className="memory-graph-hint">拖动旋转</span> : null}
      </div>
      <div className="memory-graph-legend">
        {graph.stats.facts} 条事实 · {graph.stats.sessions} 个会话 · {graph.stats.semanticLinks} 条语义链接 ·{" "}
        {graph.stats.orphanFacts} 条孤岛
      </div>
      {/*
        孤岛值得单独点出来：它们是"没人连接的事实"，通常是重复或过期的内容，
        用户在这里一眼看到数字，比在图里数点有用。
      */}
      {graph.stats.orphanFacts > 0 ? (
        <div className="memory-graph-note">孤岛＝没有会话归属也没有语义链接的事实，可以考虑合并或删除。</div>
      ) : null}
    </div>
  );
}
