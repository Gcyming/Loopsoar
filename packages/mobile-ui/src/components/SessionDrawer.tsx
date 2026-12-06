/**
 * 侧边栏：搜索 → 可折叠工作区分组 → 设置 → 增加工作区。
 *
 * 三处改动（用户 0.0.2 反馈）：
 *   · **删掉头部**（Logo + 标题 + ✕）。关闭不需要按钮：点遮罩或向右滑即可。
 *     头部那一行只是重复品牌，占掉 56dp 还把一个「关闭」动作变成了必看的干扰。
 *   · **删掉所有分隔线**。分组之间靠间距与分组标题的层级表达，不靠线。
 *   · 「设置」移到「增加工作区」**上面**：设置是"回到应用"，增加工作区是"新建"，
 *     新建类动作应该在列表末尾而不是夹在导航中间。
 *
 * 分组数据来自 session.workspaceId；没给就归「默认」，旧会话不需要迁移。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons/index.js";
import type { SessionView } from "../api/types.js";
import type { WorkspaceSummary } from "../api/workspacesApi.js";
import { sessionMeta } from "../state/format.js";

const LONG_PRESS_MS = 450;
const DEFAULT_WORKSPACE = "default";
const COLLAPSE_KEY = "loopsoar.drawer.collapsed";

function readCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? new Set(parsed.filter((item): item is string => typeof item === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function writeCollapsed(value: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...value]));
  } catch {
    // 隐私模式不可写：只影响下次打开时的展开态
  }
}

export interface SessionDrawerProps {
  open: boolean;
  sessions: SessionView[];
  workspaces: WorkspaceSummary[];
  activeId: string | null;
  busy: boolean;
  deletingId: string | null;
  onSelect: (sessionId: string) => void;
  onCreate: (workspaceId: string) => void;
  onDelete: (sessionId: string) => void;
  onAddWorkspace: () => void;
  addingWorkspace?: boolean;
  onOpenSettings: () => void;
  onClose: () => void;
}

interface Group {
  id: string;
  name: string;
  sessions: SessionView[];
}

export function SessionDrawer(props: SessionDrawerProps) {
  const {
    open, sessions, workspaces, activeId, busy, deletingId,
    onSelect, onCreate, onDelete, onAddWorkspace, addingWorkspace, onOpenSettings, onClose,
  } = props;
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickRef = useRef(false);
  const touchRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * 拖动位移与起点。
   *
   * 放在**所有 hook 之上**（早于 `if (!open) return null`）：抽屉关闭时直接 return null，
   * 若这两个 hook 写在 return 之后，打开/关闭会让 hook 数量变化，
   * React 会抛 "Rendered more hooks than during the previous render" 并炸掉整棵树——
   * 表现就是"一点会话列表整页变黑"。
   */
  const [dragX, setDragX] = useState(0);
  const dragStart = useRef<{ x: number; t: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmId(null);
      setQuery("");
      return;
    }
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    writeCollapsed(collapsed);
  }, [collapsed]);

  const groups: Group[] = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = keyword
      ? sessions.filter((row) => row.title.toLowerCase().includes(keyword) || row.id.toLowerCase().includes(keyword))
      : sessions;
    const byWorkspace = new Map<string, SessionView[]>();
    for (const row of filtered) {
      const id = row.workspaceId ?? DEFAULT_WORKSPACE;
      const bucket = byWorkspace.get(id);
      if (bucket) bucket.push(row);
      else byWorkspace.set(id, [row]);
    }
    const out: Group[] = [];
    const seen = new Set<string>();
    for (const workspace of workspaces) {
      seen.add(workspace.id);
      out.push({ id: workspace.id, name: workspace.name, sessions: byWorkspace.get(workspace.id) ?? [] });
    }
    for (const [id, rows] of byWorkspace) {
      if (seen.has(id)) continue;
      out.push({ id, name: id, sessions: rows });
    }
    return keyword ? out.filter((group) => group.sessions.length > 0) : out;
  }, [query, sessions, workspaces]);

  if (!open) return null;

  const cancelPress = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const startPress = (sessionId: string) => {
    cancelPress();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      suppressClickRef.current = true;
      setConfirmId(sessionId);
    }, LONG_PRESS_MS);
  };

  const handleSelect = (sessionId: string) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setConfirmId(null);
    onSelect(sessionId);
  };

  const toggleGroup = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * 抽屉跟手拖动。
   *
   * 为什么不做"滑一下触发"：那只是把点击换成滑动，面板仍然是"啪"地消失。
   * PC 的侧栏是跟手推拉的——手指走多远、面板走多远，松手再按速度决定吸附到哪一侧。
   * 这里用 transform 实时改位移（不触发重排），松手时按"越过 1/3"或"快速甩动"决定去留。
   */
  const onPointerDown = (event: React.PointerEvent) => {
    dragStart.current = { x: event.clientX, t: Date.now() };
    setDragX(0);
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const start = dragStart.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    // 只允许向左拖（关闭方向）；向右拉回原位会露出遮罩外的空白。
    setDragX(Math.min(0, dx));
  };
  const onPointerUp = (event: React.PointerEvent) => {
    const start = dragStart.current;
    dragStart.current = null;
    if (!start) return;
    const dx = event.clientX - start.x;
    const speed = Math.abs(dx) / Math.max(1, Date.now() - start.t);
    const width = event.currentTarget instanceof HTMLElement ? event.currentTarget.clientWidth : 320;
    setDragX(0);
    // 越过 1/3 宽度，或快速甩动（>0.5 px/ms），都视为关闭。
    if (dx < -width / 3 || (dx < -40 && speed > 0.5)) onClose();
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className={"drawer" + (dragStart.current ? " is-dragging" : "")}
        style={dragX === 0 ? undefined : { transform: `translateX(${dragX}px)` }}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="drawer-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={query}
            placeholder="搜索会话标题"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button type="button" onClick={() => setQuery("")} aria-label="清空搜索">
              <Icon name="close" size={13} />
            </button>
          ) : null}
        </div>

        <div className="drawer-scroll">
          {groups.map((group) => {
            const isCollapsed = !query && collapsed.has(group.id);
            return (
              <section key={group.id} className="drawer-group">
                <div className="drawer-group-head">
                  <button
                    type="button"
                    className="drawer-group-toggle"
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={!isCollapsed}
                  >
                    <Icon name="down" size={13} className={"drawer-group-caret" + (isCollapsed ? " is-collapsed" : "")} />
                    <span className="drawer-group-name">{group.name}</span>
                    <span className="drawer-group-count">{group.sessions.length}</span>
                  </button>
                  <button
                    type="button"
                    className="drawer-group-add"
                    title="在该工作区新建会话"
                    onClick={() => onCreate(group.id)}
                    disabled={busy}
                  >
                    <Icon name="plus" size={14} />
                  </button>
                </div>

                {isCollapsed ? null : (
                  <ul className="drawer-list">
                    {group.sessions.map((session) => {
                      const active = session.id === activeId;
                      const confirming = confirmId === session.id;
                      return (
                        <li key={session.id} className={"drawer-item" + (active ? " drawer-item-active" : "")}>
                          <div className="drawer-item-row">
                            <button
                              type="button"
                              className="drawer-item-main"
                              onPointerDown={() => startPress(session.id)}
                              onPointerUp={cancelPress}
                              onPointerLeave={cancelPress}
                              onPointerCancel={cancelPress}
                              onContextMenu={(event) => {
                                event.preventDefault();
                                setConfirmId(session.id);
                              }}
                              onClick={() => handleSelect(session.id)}
                            >
                              <span className="drawer-item-title">{session.title}</span>
                              <span className="drawer-item-preview">
                                <Icon name="history" size={11} />
                                {sessionMeta(session.turn, session.updatedAt)}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="drawer-item-more"
                              aria-label="会话操作"
                              onClick={() => setConfirmId(confirming ? null : session.id)}
                            >
                              <Icon name="more" size={15} />
                            </button>
                          </div>
                          {confirming ? (
                            <div className="drawer-item-confirm">
                              <span>删除该会话？</span>
                              <button
                                type="button"
                                className="drawer-item-danger"
                                disabled={deletingId === session.id}
                                onClick={() => {
                                  setConfirmId(null);
                                  onDelete(session.id);
                                }}
                              >
                                {deletingId === session.id ? "删除中…" : "删除"}
                              </button>
                              <button type="button" onClick={() => setConfirmId(null)}>取消</button>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                    {group.sessions.length === 0 ? (
                      <li className="drawer-empty">{query ? "没有命中" : "还没有会话"}</li>
                    ) : null}
                  </ul>
                )}
              </section>
            );
          })}

        </div>

        {/* 底部一行：左边是"新建类"动作，右边是设置。
            设置挪到这里而不是主界面常驻 FAB——它是列表的一部分，
            不是随时要按的动作；常驻会在阅读时压住内容。 */}
        <div className="drawer-foot">
          <button
            type="button"
            className="drawer-row drawer-foot-main"
            onClick={onAddWorkspace}
            disabled={addingWorkspace}
          >
            <Icon name="workspaceAdd" size={16} />
            <span>{addingWorkspace ? "正在打开文件管理器…" : "增加工作区"}</span>
          </button>
          <button type="button" className="drawer-gear" onClick={onOpenSettings} aria-label="设置">
            <Icon name="settings" size={19} />
          </button>
        </div>
      </aside>
    </div>
  );
}
