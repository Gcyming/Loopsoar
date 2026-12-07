/**
 * MCP 服务器页：列出已配置的服务器、连接/断开、删除、新增。
 *
 * 为什么它不叫"工具"：MCP 是外部进程/服务暴露的工具，与本地工具（file_read 等）
 * 是两套生命周期——前者可能随时掉线，后者永远在。混在一个列表里会让人分不清
 * "这个工具为什么没了"。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import type { McpApi, McpServerView } from "../api/mcpApi.js";

export interface McpPageProps {
  api: McpApi;
  onNotice: (text: string) => void;
}

const STATE_LABEL: Record<McpServerView["state"], string> = {
  idle: "未连接",
  connecting: "连接中",
  ready: "已连接",
  error: "出错",
};

export function McpPage({ api, onNotice }: McpPageProps) {
  const [servers, setServers] = useState<McpServerView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; transport: "stdio" | "http"; command: string; url: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setServers(await api.list());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setServers([]);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (id: string, action: () => Promise<void>) => {
    setBusy(id);
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setError("给它起个名字");
      return;
    }
    if (draft.transport === "stdio" && !draft.command.trim()) {
      setError("stdio 传输需要启动命令");
      return;
    }
    if (draft.transport === "http" && !draft.url.trim()) {
      setError("HTTP 传输需要 URL");
      return;
    }
    setBusy("new");
    try {
      await api.add({
        name,
        transport: draft.transport,
        ...(draft.transport === "stdio"
          ? { command: draft.command.trim(), args: draft.command.trim().split(/\s+/).slice(1) }
          : { url: draft.url.trim() }),
      });
      setDraft(null);
      await load();
      onNotice("已添加，正在连接…");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-page mcp-page">
      <div className="settings-actions">
        <button type="button" className="settings-btn settings-btn-primary" onClick={() => setDraft({ name: "", transport: "http", command: "", url: "" })}>
          <Icon name="plus" size={15} />
          添加 MCP 服务器
        </button>
        <button type="button" className="settings-btn settings-btn-ghost" onClick={() => void load()} aria-label="刷新">
          <Icon name="refresh" size={16} />
        </button>
      </div>

      {error ? <div className="settings-err" onClick={() => setError(null)}>{error}</div> : null}

      {draft ? (
        <section className="settings-section mcp-draft">
          <h2 className="settings-title">新服务器</h2>
          <label className="settings-field">
            <span className="settings-label">名称</span>
            <input
              className="settings-input"
              value={draft.name}
              placeholder="例如：filesystem"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <div className="settings-field">
            <span className="settings-label">传输</span>
            <div className="segmented">
              <button
                type="button"
                className={"segmented-item" + (draft.transport === "http" ? " segmented-item-active" : "")}
                onClick={() => setDraft({ ...draft, transport: "http" })}
              >
                HTTP
              </button>
              <button
                type="button"
                className={"segmented-item" + (draft.transport === "stdio" ? " segmented-item-active" : "")}
                onClick={() => setDraft({ ...draft, transport: "stdio" })}
              >
                stdio
              </button>
            </div>
          </div>
          {draft.transport === "http" ? (
            <label className="settings-field">
              <span className="settings-label">URL</span>
              <input
                className="settings-input"
                value={draft.url}
                placeholder="https://example.com/mcp"
                inputMode="url"
                autoCapitalize="off"
                onChange={(event) => setDraft({ ...draft, url: event.target.value })}
              />
            </label>
          ) : (
            <label className="settings-field">
              <span className="settings-label">启动命令</span>
              <input
                className="settings-input"
                value={draft.command}
                placeholder="node /absolute/path/to/server.js"
                autoCapitalize="off"
                onChange={(event) => setDraft({ ...draft, command: event.target.value })}
              />
              <span className="settings-hint">
                手机上没有包管理器：npx / uvx 不可用。可用 node（内置运行时）或绝对路径的可执行文件。
              </span>
            </label>
          )}
          <div className="settings-actions">
            <button type="button" className="settings-btn settings-btn-primary" disabled={busy === "new"} onClick={() => void submit()}>
              添加
            </button>
            <button type="button" className="settings-btn settings-btn-ghost" onClick={() => setDraft(null)}>
              取消
            </button>
          </div>
        </section>
      ) : null}

      {servers === null ? (
        <div className="settings-muted">读取中…</div>
      ) : servers.length === 0 ? (
        <div className="settings-muted">还没有 MCP 服务器。添加一个后，它暴露的工具会自动出现在工具列表里。</div>
      ) : (
        <ul className="mcp-list">
          {servers.map((server) => (
            <li key={server.id} className={"mcp-item mcp-state-" + server.state}>
              <div className="mcp-item-head">
                <span className="mcp-item-name">{server.name}</span>
                <span className={"mcp-state-tag mcp-state-tag-" + server.state}>{STATE_LABEL[server.state]}</span>
              </div>
              <div className="mcp-item-meta">
                {server.transport === "http" ? server.url ?? "" : server.command + (server.args.length ? " " + server.args.join(" ") : "")}
              </div>
              {server.tools.length > 0 ? (
                <div className="mcp-item-tools">{server.tools.length} 个工具：{server.tools.slice(0, 6).join("、")}{server.tools.length > 6 ? "…" : ""}</div>
              ) : null}
              {server.error ? <div className="mcp-item-error">{server.error}</div> : null}
              {server.stderr.length > 0 ? (
                <pre className="mcp-item-stderr">{server.stderr.slice(-6).join("\n")}</pre>
              ) : null}
              <div className="mcp-item-actions">
                {server.state === "ready" ? (
                  <button type="button" className="settings-btn settings-btn-ghost" disabled={busy === server.id} onClick={() => void run(server.id, () => api.disconnect(server.id))}>
                    断开
                  </button>
                ) : (
                  <button type="button" className="settings-btn settings-btn-ghost" disabled={busy === server.id} onClick={() => void run(server.id, async () => { await api.connect(server.id); })}>
                    连接
                  </button>
                )}
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={busy === server.id}
                  onClick={() => void run(server.id, async () => { await api.remove(server.id); })}
                >
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
