/**
 * 桌面源相关的组合逻辑（从 App 抽出来，压回模块体量预算内）。
 *
 * 三件事都只跟"当前选的是不是远端核心"有关：
 *   · 当前连接对象；
 *   · 该连接的会话 API；
 *   · 切到远端时用 PC 的工作区名字覆盖本地列表（否则 PC 会话全挤在"默认"里）。
 */
import { useEffect, useMemo } from "react";
import { createDesktopSessionsApi, type DesktopConnection } from "../desktop/connection.js";
import { fetchWorkspaceNames } from "../desktop/models.js";

export interface DesktopWorkspaceName {
  id: string;
  name: string;
}

export function useDesktopSource(connections: DesktopConnection[], activeSourceId: string | null) {
  const activeConn = useMemo(() => connections.find((item) => item.id === activeSourceId) ?? null, [connections, activeSourceId]);
  const desktopSessions = useMemo(() => (activeConn ? createDesktopSessionsApi(activeConn) : null), [activeConn]);
  return { activeConn, desktopSessions };
}

export function useDesktopWorkspaceSync(
  activeConn: DesktopConnection | null,
  onRemote: (list: DesktopWorkspaceName[]) => void,
  onLocal: () => void,
): void {
  useEffect(() => {
    if (!activeConn) {
      onLocal();
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const remote = await fetchWorkspaceNames(activeConn);
        if (alive && remote.length > 0) onRemote(remote);
      } catch {
        // 名字拿不到就按 id 分组显示，不影响主流程
      }
    })();
    return () => {
      alive = false;
    };
    // onRemote/onLocal 是 setState 包装，身份稳定；不放进依赖以免每次渲染重拉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConn]);
}
