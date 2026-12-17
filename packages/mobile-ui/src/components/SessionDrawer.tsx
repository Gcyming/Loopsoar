/**
 * 侧边栏：搜索 → 可折叠工作区分组 → 设置 → 增加工作区。
 *
 * 会话操作（对齐 PC 的 SessionListPanel）：置顶、重命名、分叉、复制 ID、
 * 清空历史、导出 Markdown、删除。**全部**放在行尾「⋯」的底部操作单里，
 * 不做长按直达——长按在手机上既没有提示也容易误触，而「⋯」是可见的入口。
 *
 * 三处布局决定（沿用 0.0.2 反馈）：
 *   · 没有头部（Logo/标题/✕）：点遮罩或向右滑即可关闭；
 *   · 没有分隔线：分组靠间距与层级表达；
 *   · 设置与「增加工作区」在底部一行，设置靠右。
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
  onRename: (sessionId: string, title: string) => void;
  onPin: (sessionId: string, pinned: boolean) => void;
  onFork: (sessionId: string) => void;
  onClear: (sessionId: string) => void;
  onExport: (sessionId: string) => void;
  onAddWorkspace: () => void;
  addingWorkspace?: boolean;
  onOpenSettings: () => void;
  /** 当前数据源展示名（"本机" / "我的电脑"）。 */
  sourceLabel: string;
  /** 该源当前是否连通（决定状态点颜色）。 */
  sourceOk: boolean;
  onOpenSource: () => void;
  /** 当前是否远端核心（决定引擎图标与配色）。 */
  sourceRemote: boolean;
  onClose: () => void;
}

interface Group {
  id: string;
  name: string;
  sessions: SessionView[];
}

/** 底部操作单里的一项。 */
interface Action {
  key: string;
  label: string;
  icon: "pin" | "edit" | "branch" | "copy" | "trash" | "compact" | "download";
  danger?: boolean;
  run: () => void;
}

export function SessionDrawer(props: SessionDrawerProps) {
  const {
    open, sessions, workspaces, activeId, busy, deletingId,
    onSelect, onCreate, onDelete, onRename, onPin, onFork, onClear, onExport,
    onAddWorkspace, addingWorkspace, onOpenSettings, onClose,
    sourceLabel, sourceOk, onOpenSource, sourceRemote,
  } = props;
  /** 抽屉背景的点击判定：拖动过就不算点击（否则一滚就收起）。 */
  const touchStartY = useRef(0);
  const moved = useRef(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickRef = useRef(false);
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
      setMenuId(null);
      setQuery("");
      setConfirmDelete(null);
      setRenaming(null);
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

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2200);
    return () => clearTimeout(timer);
  }, [notice]);

  const groups: Group[] = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = keyword
      ? sessions.filter((row) => row.title.toLowerCase().includes(keyword) || row.id.toLowerCase().includes(keyword))
      : sessions;
    // 置顶在最前，其余按更新时间倒序（与 PC 的 sortSessions 同一规则）。
    const sorted = [...filtered].sort((a, b) => {
      const pa = a.pinnedAt ?? 0;
      const pb = b.pinnedAt ?? 0;
      if (pa !== pb) return pb - pa;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
    const byWorkspace = new Map<string, SessionView[]>();
    for (const row of sorted) {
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
      setMenuId(sessionId);
    }, LONG_PRESS_MS);
  };

  const handleSelect = (sessionId: string) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setMenuId(null);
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

  const copyId = (sessionId: string) => {
    // navigator.clipboard 在 http 页面上不可用（非安全上下文）——手机上访问的是
    // 127.0.0.1，Chrome 视为安全，但 WebView 未必。失败就退回临时 textarea。
    const fallback = (): void => {
      const area = document.createElement("textarea");
      area.value = sessionId;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
        setNotice("已复制会话 ID");
      } catch {
        setNotice("复制失败：" + sessionId);
      }
      document.body.removeChild(area);
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(sessionId).then(() => setNotice("已复制会话 ID"), fallback);
      return;
    }
    fallback();
  };

  const actionsFor = (session: SessionView): Action[] => [
    {
      key: "pin",
      label: session.pinnedAt ? "取消置顶" : "置顶",
      icon: "pin",
      run: () => onPin(session.id, !session.pinnedAt),
    },
    { key: "rename", label: "重命名", icon: "edit", run: () => setRenaming({ id: session.id, value: session.title }) },
    { key: "fork", label: "创建分支", icon: "branch", run: () => onFork(session.id) },
    { key: "copy", label: "复制会话 ID", icon: "copy", run: () => copyId(session.id) },
    { key: "export", label: "导出 Markdown", icon: "download", run: () => onExport(session.id) },
    { key: "clear", label: "清空历史", icon: "compact", run: () => onClear(session.id) },
    { key: "delete", label: "删除会话", icon: "trash", danger: true, run: () => setConfirmDelete(session.id) },
  ];

  const menuSession = menuId ? sessions.find((session) => session.id === menuId) : undefined;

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
    <div
      className="drawer-backdrop"
      /* 抽屉里全是滚动列表：手指拖动后松开会补一个 click，直接 onClose 会「一滚就收起」。
         所以只有"没移动过"的点击才算点背景。同时标记 no-swipe，别让全局滑动关闭手势抢走。 */
      data-no-swipe=""
      onTouchStart={(event) => {
        touchStartY.current = event.touches[0]?.clientY ?? 0;
        moved.current = false;
      }}
      onTouchMove={(event) => {
        if (Math.abs((event.touches[0]?.clientY ?? 0) - touchStartY.current) > 8) moved.current = true;
      }}
      onClick={() => {
        if (moved.current) {
          moved.current = false;
          return;
        }
        onClose();
      }}
    >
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
                      const pinned = Boolean(session.pinnedAt);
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
                                setMenuId(session.id);
                              }}
                              onClick={() => handleSelect(session.id)}
                            >
                              <span className="drawer-item-title">
                                {pinned ? <Icon name="pin" size={11} className="drawer-item-pin" /> : null}
                                {session.title}
                              </span>
                              <span className="drawer-item-preview">
                                <Icon name="history" size={11} />
                                {sessionMeta(session.turn, session.updatedAt)}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="drawer-item-more"
                              aria-label="会话操作"
                              onClick={() => setMenuId(menuId === session.id ? null : session.id)}
                            >
                              <Icon name="more" size={15} />
                            </button>
                          </div>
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
          {/* 数据源：低频动作，放底部与设置同行（顶部常驻会每屏占一行）。 */}
          <button
            type="button"
            className="drawer-row"
            onClick={onOpenSource}
            aria-label={"切换数据源（当前：" + sourceLabel + "）"}
            /* 关键布局用内联样式：这个页面叠了几千行 CSS，靠类名很容易被后面的规则挤成 0 宽。 */
            style={{
              flex: "1 1 auto",
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "7px 10px",
              borderRadius: 999,
              background: "rgba(255, 255, 255, 0.05)",
              border: "1px solid rgba(255, 255, 255, 0.1)",
            }}
          >
            {/* 引擎标识：本地引擎 / 远端核心（图标取自仓库 icon 包） */}
            <Icon name={sourceRemote ? "globe" : "terminal"} size={15} />
            <span
              style={{
                flex: "1 1 auto",
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                textAlign: "left",
                fontSize: 13,
              }}
            >
              {sourceLabel}
            </span>
            <span className={"source-dot" + (sourceOk ? " is-ok" : "")} />
            <Icon name="down" size={14} />
          </button>
          <button
            type="button"
            className="drawer-gear"
            onClick={onAddWorkspace}
            disabled={addingWorkspace}
            aria-label="增加工作区"
          >
            <Icon name="workspaceAdd" size={18} />
          </button>
          <button type="button" className="drawer-gear" onClick={onOpenSettings} aria-label="设置">
            <Icon name="settings" size={19} />
          </button>
        </div>

        {notice ? <div className="drawer-notice">{notice}</div> : null}

        {menuSession ? (
          <div className="sheet-backdrop" onClick={() => setMenuId(null)}>
            <div className="sheet" onClick={(event) => event.stopPropagation()}>
              <div className="sheet-title">{menuSession.title}</div>
              {actionsFor(menuSession).map((action) => (
                <button
                  key={action.key}
                  type="button"
                  className={"sheet-item" + (action.danger ? " sheet-item-danger" : "")}
                  onClick={() => {
                    setMenuId(null);
                    action.run();
                  }}
                >
                  <Icon name={action.icon} size={16} />
                  {action.label}
                </button>
              ))}
              <button type="button" className="sheet-cancel" onClick={() => setMenuId(null)}>
                取消
              </button>
            </div>
          </div>
        ) : null}

        {renaming ? (
          <div className="sheet-backdrop" onClick={() => setRenaming(null)}>
            <div className="sheet" onClick={(event) => event.stopPropagation()}>
              <div className="sheet-title">重命名会话</div>
              <input
                className="sheet-input"
                value={renaming.value}
                autoFocus
                onChange={(event) => setRenaming({ ...renaming, value: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  const next = renaming.value.trim();
                  if (next) onRename(renaming.id, next);
                  setRenaming(null);
                }}
              />
              <button
                type="button"
                className="sheet-item"
                onClick={() => {
                  const next = renaming.value.trim();
                  if (next) onRename(renaming.id, next);
                  setRenaming(null);
                }}
              >
                保存
              </button>
              <button type="button" className="sheet-cancel" onClick={() => setRenaming(null)}>
                取消
              </button>
            </div>
          </div>
        ) : null}

        {confirmDelete ? (
          <div className="sheet-backdrop" onClick={() => setConfirmDelete(null)}>
            <div className="sheet" onClick={(event) => event.stopPropagation()}>
              <div className="sheet-title">删除该会话？</div>
              <div className="sheet-hint">会话历史会一并删除，无法恢复。</div>
              <button
                type="button"
                className="sheet-item sheet-item-danger"
                disabled={deletingId === confirmDelete}
                onClick={() => {
                  onDelete(confirmDelete);
                  setConfirmDelete(null);
                }}
              >
                {deletingId === confirmDelete ? "删除中…" : "删除"}
              </button>
              <button type="button" className="sheet-cancel" onClick={() => setConfirmDelete(null)}>
                取消
              </button>
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
