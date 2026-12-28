/**
 * PasswordVault —— 整页本机密码库。
 *
 * 主进程只返回账号元数据，不向 UI 暴露已保存的密码。修改密码时输入新值后直接送主进程加密；
 * 关闭编辑框即丢弃输入。这里的“显示”开关只针对用户正在输入的新密码，不读取旧密码。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { BRAND, RADIUS } from "./theme.js";
import { Icon } from "./Icon.js";
import { getLanguage, useT } from "./i18n.js";
import type { LoopsoarAPI, PasswordVaultEntry } from "./types.js";

export interface PasswordVaultProps {
  api: LoopsoarAPI | null;
  onNavigate: (url: string) => void;
  onNotice: (text: string) => void;
  /** 编辑框打开时由管理页接管 Esc，避免一次按键同时关闭编辑框和整页。 */
  onEditingChange?: (editing: boolean) => void;
}

interface EditState {
  entry: PasswordVaultEntry;
  username: string;
  password: string;
  reveal: boolean;
  busy: boolean;
  error: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function siteLabel(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** 已保存记录的创建时间来自编号时间戳（如 cr_…），不是可靠时间来源；有更新时间才展示。 */
function updatedLabel(at: number | undefined): string {
  if (!at || !Number.isFinite(at)) return "";
  return new Date(at).toLocaleString(getLanguage() === "en-US" ? "en-US" : "zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

export function PasswordVault({ api, onNavigate, onNotice, onEditingChange }: PasswordVaultProps): React.JSX.Element {
  const tr = useT();
  const [status, setStatus] = React.useState<"loading" | "ready" | "error">("loading");
  const [available, setAvailable] = React.useState(true);
  const [entries, setEntries] = React.useState<PasswordVaultEntry[]>([]);
  const [error, setError] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [editing, setEditing] = React.useState<EditState | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<string | null>(null);
  const aliveRef = React.useRef(true);

  const load = React.useCallback(async (manual = false): Promise<void> => {
    if (!api || !api.passwords) {
      setStatus("error");
      setError(tr("chromePage.passwords.unavailable"));
      return;
    }
    if (!manual) setStatus("loading");
    setError("");
    try {
      const result = await api.passwords.list();
      if (!aliveRef.current) return;
      if (!result.ok) {
        setAvailable(result.available !== false);
        setStatus("error");
        setError(result.error || tr("chromePage.passwords.loadFailed"));
        return;
      }
      setAvailable(result.available !== false);
      setEntries(result.entries);
      setStatus("ready");
    } catch (e) {
      if (!aliveRef.current) return;
      setStatus("error");
      setError(messageOf(e));
    }
  }, [api, tr]);

  React.useEffect(() => {
    aliveRef.current = true;
    void load();
    return () => {
      aliveRef.current = false;
    };
  }, [load]);

  React.useEffect(() => {
    onEditingChange?.(editing !== null);
    return () => onEditingChange?.(false);
  }, [editing !== null, onEditingChange]);

  // Esc 只关闭当前编辑框；真正保存需要用户明确点击。
  React.useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !editing.busy) setEditing(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing]);

  React.useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(null), 4500);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  const q = query.trim().toLowerCase();
  const filtered = entries.filter((entry) =>
    !q || `${entry.origin} ${entry.url || ""} ${entry.username}`.toLowerCase().includes(q),
  );
  const groups = new Map<string, PasswordVaultEntry[]>();
  for (const entry of filtered) {
    const list = groups.get(entry.origin);
    if (list) list.push(entry);
    else groups.set(entry.origin, [entry]);
  }

  const copyUsername = async (username: string): Promise<void> => {
    if (!username) return;
    try {
      await navigator.clipboard.writeText(username);
      onNotice(tr("chromePage.passwords.usernameCopied"));
    } catch {
      onNotice(tr("chromePage.passwords.copyFailed"));
    }
  };

  const openEditor = (entry: PasswordVaultEntry): void => {
    setConfirmDelete(null);
    setEditing({ entry, username: entry.username, password: "", reveal: false, busy: false, error: "" });
  };

  const saveEdit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editing || !api || !api.passwords || editing.busy) return;
    const username = editing.username.trim();
    if (username.length > 320) {
      setEditing({ ...editing, error: tr("chromePage.passwords.usernameTooLong") });
      return;
    }
    if (editing.password.length > 4096) {
      setEditing({ ...editing, error: tr("chromePage.passwords.passwordTooLong") });
      return;
    }
    const usernameChanged = username !== editing.entry.username;
    const passwordChanged = editing.password.length > 0;
    if (!usernameChanged && !passwordChanged) {
      setEditing({ ...editing, error: tr("chromePage.passwords.noChanges") });
      return;
    }
    const payload: { id: string; username?: string; password?: string } = { id: editing.entry.id };
    if (usernameChanged) payload.username = username;
    if (passwordChanged) payload.password = editing.password;
    setEditing({ ...editing, busy: true, error: "" });
    try {
      const result = await api.passwords.update(payload);
      if (!aliveRef.current) return;
      if (!result.ok || !result.entry) {
        setEditing((cur) => cur ? { ...cur, busy: false, error: result.error || tr("chromePage.passwords.saveFailed") } : cur);
        return;
      }
      const saved = result.entry;
      setEntries((prev) => prev.map((entry) => entry.id === saved.id ? saved : entry));
      setEditing(null);
      onNotice(tr("chromePage.passwords.saved"));
    } catch (e) {
      if (!aliveRef.current) return;
      setEditing((cur) => cur ? { ...cur, busy: false, error: messageOf(e) } : cur);
    }
  };

  const removeEntry = async (entry: PasswordVaultEntry): Promise<void> => {
    if (!api || !api.passwords || deleting) return;
    setDeleting(entry.id);
    setError("");
    try {
      const result = await api.passwords.remove({ id: entry.id });
      if (!aliveRef.current) return;
      if (!result.ok) {
        setError(result.error || tr("chromePage.passwords.deleteFailed"));
        return;
      }
      if (result.removed) setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      setConfirmDelete(null);
      onNotice(tr(result.removed ? "chromePage.passwords.deleted" : "chromePage.passwords.alreadyDeleted"));
    } catch (e) {
      if (aliveRef.current) setError(tr("chromePage.passwords.deleteFailed") + "：" + messageOf(e));
    } finally {
      if (aliveRef.current) setDeleting(null);
    }
  };

  const busy = editing?.busy === true;

  return (
    <div style={styles.root}>
      <div style={styles.inner}>
        <section style={styles.intro}>
          <div style={styles.introText}>
            <div style={styles.introTitle}>{tr("chromePage.passwords.heading")}</div>
            <div style={styles.introHint}>{tr("chromePage.passwords.hint")}</div>
          </div>
          <span style={styles.localBadge}><Icon name="lock" size={13} />{tr("chromePage.passwords.localOnly")}</span>
        </section>

        <div style={styles.tools}>
          <div style={styles.search}>
            <Icon name="search" size={15} style={{ flex: "none", color: BRAND.linenFaint }} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tr("chromePage.passwords.search")}
              aria-label={tr("chromePage.passwords.search")}
              style={styles.searchInput}
              data-testid="vault-search"
            />
            {query ? (
              <button type="button" aria-label={tr("chromePage.passwords.clearSearch")} title={tr("chromePage.passwords.clearSearch")} style={styles.clearSearch} onClick={() => setQuery("")}>
                <Icon name="close" size={12} />
              </button>
            ) : null}
          </div>
          <button type="button" className="btn-ghost" style={styles.refresh} onClick={() => void load(true)} disabled={status === "loading"} title={tr("chromePage.passwords.refresh")}>
            <Icon name="refresh" size={13} />{tr("chromePage.passwords.refresh")}
          </button>
        </div>

        {error ? (
          <div role="alert" style={styles.banner}>
            <Icon name="warning" size={15} style={{ flex: "none" }} />
            <span style={{ flex: 1 }}>{error}</span>
            {api?.passwords ? <button type="button" style={styles.linkButton} onClick={() => void load(true)}>{tr("chromePage.retry")}</button> : null}
          </div>
        ) : null}

        {status === "loading" ? (
          <div style={styles.state}><span className="spinner" style={{ marginRight: 9 }} />{tr("chromePage.loading")}</div>
        ) : status === "error" ? null : !available ? (
          <div style={styles.emptyCard}>
            <div style={styles.emptyIcon}><Icon name="lock" size={25} /></div>
            <div style={styles.emptyTitle}>{tr("chromePage.passwords.unavailableTitle")}</div>
            <div style={styles.emptyHint}>{tr("chromePage.passwords.unavailableHint")}</div>
          </div>
        ) : entries.length === 0 ? (
          <div style={styles.emptyCard}>
            <div style={styles.emptyIcon}><Icon name="lock" size={25} /></div>
            <div style={styles.emptyTitle}>{tr("chromePage.passwords.emptyTitle")}</div>
            <div style={styles.emptyHint}>{tr("chromePage.passwords.emptyHint")}</div>
          </div>
        ) : filtered.length === 0 ? (
          <div style={styles.emptyCard}>
            <div style={styles.emptyIcon}><Icon name="search" size={24} /></div>
            <div style={styles.emptyTitle}>{tr("chromePage.passwords.noMatch")}</div>
            <div style={styles.emptyHint}>{tr("chromePage.passwords.noMatchHint")}</div>
          </div>
        ) : (
          <>
            <div style={styles.summary}>
              {q ? tr("chromePage.passwords.filteredCount", { shown: filtered.length, total: entries.length }) :
                tr("chromePage.passwords.totalCount", { count: entries.length })}
            </div>
            <div style={styles.groups}>
              {Array.from(groups.entries()).map(([origin, list]) => (
                <section key={origin} style={styles.group} aria-label={siteLabel(origin)}>
                  <header style={styles.groupHead}>
                    <span style={styles.siteIcon}><Icon name="globe" size={17} /></span>
                    <div style={styles.siteText}>
                      <div style={styles.siteName}>{siteLabel(origin)}</div>
                      <div style={styles.siteOrigin} title={origin}>{origin}</div>
                    </div>
                    <span style={styles.siteCount}>{tr("chromePage.passwords.accountCount", { count: list.length })}</span>
                  </header>
                  {list.map((entry, index) => {
                    const armed = confirmDelete === entry.id;
                    const isDeleting = deleting === entry.id;
                    const updated = updatedLabel(entry.updatedAt);
                    return (
                      <div key={entry.id} style={{ ...styles.row, ...(index === 0 ? {} : styles.rowDivider) }} data-testid="vault-entry">
                        <div style={styles.avatar} aria-hidden="true">{Array.from(entry.username.trim())[0]?.toUpperCase() || "·"}</div>
                        <div style={styles.identity}>
                          <div style={styles.identityName}>{entry.username || tr("chromePage.passwords.noUsername")}</div>
                          <div style={styles.meta}>
                            <span style={styles.metaItem}><Icon name="lock" size={10} />{tr("chromePage.passwords.encrypted")}</span>
                            {updated ? <span style={styles.metaItem}>{tr("chromePage.passwords.updatedAt", { time: updated })}</span> : null}
                            {entry.url ? <span style={styles.metaItem} title={entry.url}>{tr("chromePage.passwords.savedFrom", { url: entry.url })}</span> : null}
                          </div>
                        </div>
                        <div style={styles.actions}>
                          {armed ? (
                            <div style={styles.confirmGroup}>
                              <span style={styles.confirmText}>{tr("chromePage.passwords.confirmDelete")}</span>
                              <button type="button" style={styles.dangerSolid} disabled={isDeleting} onClick={() => void removeEntry(entry)}>
                                {isDeleting ? tr("chromePage.passwords.deleting") : tr("chromePage.passwords.confirm")}
                              </button>
                              <button type="button" style={styles.action} disabled={isDeleting} onClick={() => setConfirmDelete(null)}>{tr("chromePage.passwords.cancel")}</button>
                            </div>
                          ) : (
                            <>
                              <button type="button" style={styles.action} disabled={!entry.username} title={tr("chromePage.passwords.copyUsername")} onClick={() => void copyUsername(entry.username)}>
                                <Icon name="copy" size={13} /><span>{tr("chromePage.passwords.copyUsername")}</span>
                              </button>
                              <button type="button" style={styles.action} title={tr("chromePage.passwords.edit")} onClick={() => openEditor(entry)}>
                                <Icon name="edit" size={13} /><span>{tr("chromePage.passwords.edit")}</span>
                              </button>
                              <button type="button" style={{ ...styles.action, color: BRAND.danger }} title={tr("chromePage.passwords.delete")} onClick={() => setConfirmDelete(entry.id)}>
                                <Icon name="delete" size={13} /><span>{tr("chromePage.passwords.delete")}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {list.length === 0 ? null : (
                    <footer style={styles.groupFoot}>
                      <button type="button" style={styles.siteLink} onClick={() => onNavigate(origin + "/")}>
                        <Icon name="globe" size={12} />{tr("chromePage.passwords.openSite")}
                      </button>
                    </footer>
                  )}
                </section>
              ))}
            </div>
          </>
        )}
      </div>

      {editing ? createPortal(
        <div style={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setEditing(null); }}>
          <form style={styles.modal} role="dialog" aria-modal="true" aria-label={tr("chromePage.passwords.editTitle")} onSubmit={(event) => void saveEdit(event)} noValidate>
            <div style={styles.modalHead}>
              <div>
                <div style={styles.modalTitle}>{tr("chromePage.passwords.editTitle")}</div>
                <div style={styles.modalOrigin} title={editing.entry.origin}>{siteLabel(editing.entry.origin)} · {editing.entry.origin}</div>
              </div>
              <button type="button" className="icon-btn" style={styles.closeBtn} autoFocus={false} disabled={busy} aria-label={tr("chromePage.passwords.cancel")} onClick={() => setEditing(null)}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <label style={styles.field}>
              <span style={styles.label}>{tr("chromePage.passwords.username")}</span>
              <input
                autoFocus
                value={editing.username}
                onChange={(event) => setEditing({ ...editing, username: event.target.value, error: "" })}
                style={styles.input}
                autoComplete="off"
                spellCheck={false}
                maxLength={321}
                disabled={busy}
              />
            </label>
            <label style={styles.field}>
              <span style={styles.label}>{tr("chromePage.passwords.newPassword")}</span>
              <div style={styles.passwordWrap}>
                <input
                  type={editing.reveal ? "text" : "password"}
                  value={editing.password}
                  onChange={(event) => setEditing({ ...editing, password: event.target.value, error: "" })}
                  style={{ ...styles.input, flex: 1, minWidth: 0 }}
                  placeholder={tr("chromePage.passwords.passwordPlaceholder")}
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={4097}
                  disabled={busy}
                />
                <button type="button" style={styles.reveal} disabled={busy} aria-label={tr(editing.reveal ? "chromePage.passwords.hide" : "chromePage.passwords.show")} onClick={() => setEditing({ ...editing, reveal: !editing.reveal })}>
                  {tr(editing.reveal ? "chromePage.passwords.hide" : "chromePage.passwords.show")}
                </button>
              </div>
              <span style={styles.fieldHint}>{tr("chromePage.passwords.passwordHint")}</span>
            </label>
            {editing.error ? <div role="alert" style={styles.editError}><Icon name="warning" size={14} style={{ flex: "none" }} /><span>{editing.error}</span></div> : null}
            <div style={styles.modalNote}><Icon name="lock" size={14} style={{ flex: "none" }} /><span>{tr("chromePage.passwords.editSecurity")}</span></div>
            <div style={styles.modalActions}>
              <button type="button" style={styles.cancelButton} disabled={busy} onClick={() => setEditing(null)}>{tr("chromePage.passwords.cancel")}</button>
              <button type="submit" style={styles.saveButton} disabled={busy}>
                {tr(busy ? "chromePage.passwords.saving" : "chromePage.passwords.save")}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { flex: 1, minHeight: 0, overflowY: "auto", padding: "28px 28px 44px", boxSizing: "border-box" },
  inner: { maxWidth: 960, margin: "0 auto", width: "100%" },
  intro: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 20, marginBottom: 20 },
  introText: { minWidth: 0 },
  introTitle: { color: BRAND.linen, fontSize: 22, fontWeight: 700, letterSpacing: 0.2, lineHeight: 1.35 },
  introHint: { color: BRAND.linenMuted, fontSize: 13, lineHeight: 1.7, marginTop: 6 },
  localBadge: { display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, color: BRAND.teal, background: BRAND.tealSoft, borderRadius: RADIUS.pill, padding: "5px 10px", fontSize: 11, whiteSpace: "nowrap" },
  tools: { display: "flex", alignItems: "center", gap: 10, marginBottom: 18 },
  search: { flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 9, height: 38, background: BRAND.inkRaised, border: `1px solid ${BRAND.border}`, borderRadius: RADIUS.md, padding: "0 12px", boxSizing: "border-box" },
  searchInput: { flex: 1, minWidth: 0, height: "100%", background: "transparent", border: "none", outline: "none", color: BRAND.linen, fontSize: 13 },
  clearSearch: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 24, height: 24, background: "transparent", border: "none", color: BRAND.linenFaint, cursor: "pointer", padding: 0 },
  refresh: {
    display: "inline-flex", alignItems: "center", gap: 6, height: 36, flexShrink: 0,
    borderRadius: RADIUS.sm, border: `1px solid ${BRAND.border}`,
    background: BRAND.inkRaised, color: BRAND.linenMuted,
    fontSize: 12, padding: "0 12px", cursor: "pointer",
  } as React.CSSProperties,
  banner: { display: "flex", alignItems: "center", gap: 8, color: BRAND.danger, background: BRAND.dangerSoft, border: `1px solid rgba(248,113,113,0.25)`, borderRadius: RADIUS.md, padding: "11px 13px", fontSize: 12, marginBottom: 14 },
  linkButton: { background: "transparent", border: "none", color: BRAND.danger, textDecoration: "underline", cursor: "pointer", fontSize: 12, flexShrink: 0 },
  state: { display: "flex", alignItems: "center", justifyContent: "center", padding: "72px 16px", color: BRAND.linenMuted, fontSize: 13 },
  emptyCard: { display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", border: `1px solid ${BRAND.border}`, borderRadius: RADIUS.lg, background: BRAND.inkRaised, padding: "52px 24px" },
  emptyIcon: { display: "flex", justifyContent: "center", alignItems: "center", width: 56, height: 56, borderRadius: 18, background: BRAND.ochreSoft, color: BRAND.ochreHover, marginBottom: 16 },
  emptyTitle: { color: BRAND.linen, fontSize: 16, fontWeight: 600, marginBottom: 7 },
  emptyHint: { color: BRAND.linenMuted, fontSize: 13, lineHeight: 1.7, maxWidth: 460 },
  summary: { fontSize: 12, color: BRAND.linenFaint, marginBottom: 9 },
  groups: { display: "flex", flexDirection: "column", gap: 14 },
  group: { border: `1px solid ${BRAND.border}`, borderRadius: RADIUS.md, background: BRAND.inkRaised, overflow: "hidden" },
  groupHead: { display: "flex", alignItems: "center", gap: 11, padding: "14px 16px", background: "rgba(255,255,255,0.015)" },
  siteIcon: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 34, height: 34, flexShrink: 0, borderRadius: 10, background: BRAND.ochreSoft, color: BRAND.ochreHover },
  siteText: { flex: 1, minWidth: 0 },
  siteName: { color: BRAND.linen, fontSize: 14, fontWeight: 600, lineHeight: 1.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  siteOrigin: { color: BRAND.linenFaint, fontSize: 11, lineHeight: 1.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  siteCount: { flexShrink: 0, color: BRAND.linenMuted, fontSize: 11 },
  row: { display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", flexWrap: "wrap" },
  rowDivider: { borderTop: `1px solid ${BRAND.border}` },
  avatar: { display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, borderRadius: 10, flexShrink: 0, background: BRAND.ink, border: `1px solid ${BRAND.border}`, color: BRAND.linenMuted, fontSize: 13, fontWeight: 600 },
  identity: { flex: 1, minWidth: 170, overflow: "hidden" },
  identityName: { color: BRAND.linen, fontSize: 13, fontWeight: 600, lineHeight: 1.55, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  meta: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 3 },
  metaItem: { display: "inline-flex", alignItems: "center", gap: 4, color: BRAND.linenFaint, fontSize: 11, lineHeight: 1.55, maxWidth: 270, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  actions: { display: "flex", alignItems: "center", gap: 4, flexShrink: 0, flexWrap: "wrap" },
  action: { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5, minHeight: 28, borderRadius: 7, padding: "0 8px", fontSize: 12, color: BRAND.linenMuted, background: "transparent", border: "none", cursor: "pointer", whiteSpace: "nowrap" },
  confirmGroup: { display: "flex", alignItems: "center", gap: 5 },
  confirmText: { fontSize: 12, color: BRAND.danger, marginRight: 2 },
  dangerSolid: { minHeight: 28, borderRadius: 7, border: "none", padding: "0 10px", background: BRAND.danger, color: "#1b1010", fontSize: 12, fontWeight: 600, cursor: "pointer" },
  groupFoot: { borderTop: `1px solid ${BRAND.border}`, padding: "8px 13px", display: "flex", justifyContent: "flex-end" },
  siteLink: { display: "inline-flex", alignItems: "center", gap: 5, background: "transparent", border: "none", color: BRAND.linenMuted, fontSize: 11, cursor: "pointer", padding: "3px 5px", borderRadius: 5 },
  backdrop: { position: "fixed", inset: 0, zIndex: 160, background: "rgba(0,0,0,0.58)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 },
  modal: { width: 464, maxWidth: "100%", maxHeight: "100%", overflowY: "auto", display: "flex", flexDirection: "column", gap: 16, padding: 22, boxSizing: "border-box", borderRadius: RADIUS.lg, border: `1px solid ${BRAND.borderStrong}`, background: BRAND.inkRaised, boxShadow: "0 24px 64px rgba(0,0,0,0.6)" },
  modalHead: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  modalTitle: { color: BRAND.linen, fontSize: 16, fontWeight: 700 },
  modalOrigin: { color: BRAND.linenFaint, fontSize: 11, lineHeight: 1.6, marginTop: 4, wordBreak: "break-all", maxWidth: 380 },
  closeBtn: { width: 28, height: 28, flexShrink: 0 },
  field: { display: "flex", flexDirection: "column", gap: 6, color: BRAND.linenMuted, fontSize: 12 },
  label: { fontSize: 12, fontWeight: 600, color: BRAND.linenMuted },
  input: { boxSizing: "border-box", height: 36, width: "100%", outline: "none", borderRadius: RADIUS.sm, border: `1px solid ${BRAND.borderStrong}`, background: BRAND.ink, color: BRAND.linen, fontSize: 13, padding: "0 11px" },
  passwordWrap: { display: "flex", alignItems: "center", gap: 6 },
  reveal: { height: 36, padding: "0 10px", flexShrink: 0, borderRadius: RADIUS.sm, border: `1px solid ${BRAND.border}`, background: BRAND.inkRaised, color: BRAND.linenMuted, fontSize: 12, cursor: "pointer" },
  fieldHint: { color: BRAND.linenFaint, fontSize: 11, lineHeight: 1.6 },
  editError: { display: "flex", alignItems: "flex-start", gap: 7, color: BRAND.danger, background: BRAND.dangerSoft, borderRadius: RADIUS.sm, padding: "9px 11px", fontSize: 12, lineHeight: 1.55 },
  modalNote: { display: "flex", alignItems: "flex-start", gap: 7, color: BRAND.linenMuted, fontSize: 11, lineHeight: 1.7, padding: "10px 11px", background: BRAND.ink, borderRadius: RADIUS.sm },
  modalActions: { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, marginTop: 2 },
  cancelButton: { height: 34, padding: "0 15px", borderRadius: RADIUS.sm, border: `1px solid ${BRAND.border}`, background: "transparent", color: BRAND.linenMuted, fontSize: 12, cursor: "pointer" },
  saveButton: { height: 34, padding: "0 18px", borderRadius: RADIUS.sm, border: "none", background: BRAND.ochre, color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer" },
};
