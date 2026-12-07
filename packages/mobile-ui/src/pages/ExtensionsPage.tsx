/**
 * 扩展页：列出已安装扩展、启停、看日志。
 *
 * 扩展是**独立子进程**里的第三方代码：这里能看到它报了什么错、注册了哪些工具，
 * 但看不到它读了什么文件——那是权限链的事（在"权限"页里管）。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import type { ContentApi, ExtensionView } from "../api/contentApi.js";

export interface ExtensionsPageProps {
  api: ContentApi;
  onNotice?: (text: string) => void;
  /** 从设备选一个 loopsoar.extension.json 导入。 */
  onImport?: () => void;
  importing?: boolean;
}

const STATE_LABEL: Record<ExtensionView["state"], string> = {
  idle: "未运行",
  starting: "启动中",
  ready: "运行中",
  error: "出错",
};

export function ExtensionsPage({ api, onNotice, onImport, importing }: ExtensionsPageProps) {
  const [items, setItems] = useState<ExtensionView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openLog, setOpenLog] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await api.extensions());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setItems([]);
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

  return (
    <div className="settings-page">
      {error ? <div className="settings-err" onClick={() => setError(null)}>{error}</div> : null}
      {onImport ? (
        <div className="settings-actions">
          <button type="button" className="settings-btn settings-btn-primary" disabled={importing} onClick={onImport}>
            <Icon name="upload" size={15} />
            {importing ? "导入中…" : "从文件导入清单"}
          </button>
          <button type="button" className="settings-btn settings-btn-ghost" onClick={() => void load()} aria-label="刷新">
            <Icon name="refresh" size={15} />
          </button>
        </div>
      ) : null}
      <div className="settings-muted">
        扩展在独立子进程里运行，注册的工具与本地工具走同一条权限链。
        安装方式：把扩展目录放到数据目录的 <code>extensions/</code> 下（含
        <code>loopsoar.extension.json</code>）。
      </div>
      {items === null ? (
        <div className="settings-muted">读取中…</div>
      ) : items.length === 0 ? (
        <div className="settings-muted">还没有安装扩展。</div>
      ) : (
        <ul className="content-list">
          {items.map((item) => (
            <li key={item.id} className={"content-item ext-state-" + item.state}>
              <div className="content-item-head content-item-head-static">
                <span className="content-item-name">{item.name}</span>
                <span className="content-item-tag">{item.version}</span>
                <span className={"mcp-state-tag mcp-state-tag-" + (item.state === "ready" ? "ready" : item.state === "error" ? "error" : "connecting")}>
                  {STATE_LABEL[item.state]}
                </span>
              </div>
              {item.description ? <div className="content-item-desc">{item.description}</div> : null}
              {item.permissions.length > 0 ? (
                <div className="content-item-desc">权限：{item.permissions.join("、")}</div>
              ) : (
                <div className="content-item-desc">未声明权限（工具会被拒绝注册）</div>
              )}
              {item.tools.length > 0 ? <div className="content-item-desc">工具：{item.tools.join("、")}</div> : null}
              {item.error ? <div className="mcp-item-error">{item.error}</div> : null}
              <div className="mcp-item-actions">
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.enabled}
                  className={"settings-switch settings-switch-sm " + (item.enabled ? "settings-switch-on" : "")}
                  disabled={busy === item.id}
                  onClick={() =>
                    void run(item.id, async () => {
                      await api.toggleExtension(item.id, !item.enabled);
                      onNotice?.(item.enabled ? "已禁用" : "已启用");
                    })
                  }
                >
                  <span className="settings-switch-track">
                    <span className="settings-switch-knob" />
                  </span>
                </button>
                {item.declarative ? null : item.state === "ready" ? (
                  <button type="button" className="settings-btn settings-btn-ghost" disabled={busy === item.id} onClick={() => void run(item.id, () => api.stopExtension(item.id))}>
                    停止
                  </button>
                ) : (
                  <button type="button" className="settings-btn settings-btn-ghost" disabled={busy === item.id} onClick={() => void run(item.id, () => api.startExtension(item.id))}>
                    启动
                  </button>
                )}
                {item.log.length > 0 ? (
                  <button type="button" className="settings-btn settings-btn-ghost" onClick={() => setOpenLog(openLog === item.id ? null : item.id)}>
                    <Icon name={openLog === item.id ? "up" : "down"} size={13} />
                    日志
                  </button>
                ) : null}
              </div>
              {openLog === item.id ? <pre className="mcp-item-stderr">{item.log.join("\n")}</pre> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
