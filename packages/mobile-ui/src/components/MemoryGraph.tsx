/**
 * 记忆图：把记忆按"会话归属 + 语义链接"画成点线图。
 *
 * 为什么值得有：列表看不出「哪些记忆是同一簇、哪些是孤岛」。
 * 图上孤零零的点就是该删/该合并的候选——这是 PC 面板最有用的一个视图，
 * 也是"记忆真的在积累"最直观的证据。
 *
 * 渲染用 SVG 而不是 canvas：节点数在百级，SVG 的命中区域/缩放/无障碍都免费。
 */
import { useCallback, useEffect, useState } from "react";
import type { MemoryApi } from "../api/memoryApi.js";
import type { MemoryGraphView } from "../api/memoryApi.js";

export interface MemoryGraphProps {
  api: MemoryApi;
}

const RADIUS = 3;

export function MemoryGraph({ api }: MemoryGraphProps) {
  const [graph, setGraph] = useState<MemoryGraphView | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  if (error) return <div className="settings-err">{error}</div>;
  if (!graph) return <div className="settings-muted">读取中…</div>;
  if (graph.nodes.length === 0) {
    return <div className="settings-muted">还没有记忆可画。对话里说「记住…」或手动添加几条。</div>;
  }

  const byId = new Map(graph.nodes.map((node) => [node.id, node]));

  return (
    <div className="memory-graph">
      <svg viewBox="0 0 320 320" className="memory-graph-svg" role="img" aria-label="记忆关系图">
        {graph.edges.map((edge, index) => {
          const from = byId.get(edge.from);
          const to = byId.get(edge.to);
          if (!from || !to) return null;
          return (
            <line
              key={index}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              className={"memory-graph-edge memory-graph-edge-" + edge.kind}
            />
          );
        })}
        {graph.nodes.map((node) => (
          <circle
            key={node.id}
            cx={node.x}
            cy={node.y}
            r={RADIUS + node.importance / 4}
            className={"memory-graph-node memory-graph-kind-" + node.kind}
            // 激活度决定不透明度：越久没用越淡，一眼能看出"这条已经冷了"
            opacity={0.35 + node.activation * 0.65}
          >
            <title>{node.label}</title>
          </circle>
        ))}
      </svg>
      <div className="memory-graph-legend">
        {graph.stats.facts} 条事实 · {graph.stats.sessions} 个会话 · {graph.stats.semanticLinks} 条语义链接 ·{" "}
        {graph.stats.orphanFacts} 条孤岛
      </div>
    </div>
  );
}
