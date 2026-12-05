/**
 * 设置 · 权限 · 站点授权：用户逐站点授予/撤销 Agent 的浏览器权限。
 *
 * 为什么必须有这块界面（而不是只留接口）：
 *   · 内核早就能按 origin 判定（decideBrowserAction），但用户意图以前只能表达为"全局开关"，
 *     「只准读这个站」根本做不到 —— 权限模型有洞，再严的判定也只是粗暴；
 *   · 授权是**持久化**的（<dataDir>/browser-grants.json），没有界面就只能手改文件，
 *     等于把"可审计的用户意图"降级成"开发者选项"。
 *
 * 行为约定：
 *   · 保存后立即生效：策略源每次动作前现取账本（不缓存决策）；
 *   · 撤销是幂等的；写入失败会显示原因（不静默吞掉）；
 *   · corrupt 原样展示：坏条目被跳过，但用户要知道"授权记录有损坏"。
 */
import * as React from "react";
import { Field, S } from "./settingsUi.js";
import { BROWSER_GRANT_ACTIONS, type BrowserGrantAction, type BrowserGrantEntryView, type BrowserGrantsView } from "./browserGrantTypes.js";

export interface BrowserGrantsApi {
  browser: {
    grants(): Promise<BrowserGrantsView>;
    grantSite(payload: { origin: string; actions: string[]; ttlMs?: number; note?: string }): Promise<{ ok: boolean; entry?: BrowserGrantEntryView; error?: string }>;
    revokeSite(payload: { origin: string }): Promise<{ ok: boolean; removed: boolean; error?: string }>;
  };
}

/** 按钮样式（不放进 settingsUi 的 S：那里是全设置页共用表，加一个键会影响体量预算文件）。 */
const btnStyle: React.CSSProperties = {
  height: 26,
  padding: "0 10px",
  borderRadius: 7,
  border: "1px solid rgba(255,255,255,0.18)",
  background: "transparent",
  color: "inherit",
  fontSize: 12,
  cursor: "pointer",
};

export function BrowserGrantsSection({ api }: { api: BrowserGrantsApi }): React.JSX.Element {
  const [view, setView] = React.useState<BrowserGrantsView | null>(null);
  const [origin, setOrigin] = React.useState("");
  const [selected, setSelected] = React.useState<BrowserGrantAction[]>(["read"]);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");

  const refresh = React.useCallback((): void => {
    void api.browser
      .grants()
      .then((next) => setView(next))
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)));
  }, [api]);

  React.useEffect(() => {
    refresh();
  }, [refresh]);

  const toggle = (action: BrowserGrantAction): void => {
    setSelected((prev) => (prev.includes(action) ? prev.filter((item) => item !== action) : [...prev, action]));
  };

  const save = async (): Promise<void> => {
    const target = origin.trim();
    if (!target) {
      setMessage("请填写站点地址（例如 https://example.com）");
      return;
    }
    setBusy(true);
    try {
      const result = await api.browser.grantSite({ origin: target, actions: selected });
      setMessage(result.ok ? `已保存：${target}` : (result.error ?? "保存失败"));
      if (result.ok) {
        setOrigin("");
        refresh();
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (target: string): Promise<void> => {
    setBusy(true);
    try {
      const result = await api.browser.revokeSite({ origin: target });
      setMessage(result.ok ? (result.removed ? `已撤销：${target}` : `本就没有授权：${target}`) : (result.error ?? "撤销失败"));
      refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={S.box}>
      <div style={S.boxTitle}>站点授权（Agent 能对哪些网站动手）</div>
      <div style={S.note}>
        不填的站点沿用「权限 · 浏览器」的总档位；这里填了就以这里的动作为准（可窄可宽）。
        「上传 / 剪贴板 / 支付」即使授权也仍然每次问你 —— 那是不可撤销动作的最后一层。
      </div>
      {view && view.corrupt.length > 0 ? (
        <div style={S.note}>
          授权记录有 {view.corrupt.length} 条损坏已跳过：{view.corrupt.slice(0, 3).map((item) => item.reason).join("；")}
        </div>
      ) : null}

      {view && view.entries.length > 0 ? (
        <div style={{ display: "grid", gap: 6 }}>
          {view.entries.map((entry) => (
            <div key={entry.origin} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <code style={S.code}>{entry.origin}</code>
              <span style={S.note}>{entry.actions.join(" / ")}</span>
              {entry.expiresAt ? <span style={S.note}>（{new Date(entry.expiresAt).toLocaleString()} 过期）</span> : null}
              <button type="button" disabled={busy} onClick={() => void revoke(entry.origin)} style={btnStyle}>
                撤销
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div style={S.note}>{view ? "还没有站点级授权（全部按总档位）。" : "读取中…"}</div>
      )}

      <Field l="新增 / 覆盖一个站点" h="支持直接填主机名（默认 https）。同站点再次保存会覆盖，不会累积权限。">
        <input
          value={origin}
          placeholder="https://example.com"
          onChange={(event) => setOrigin(event.target.value)}
          style={S.input}
        />
      </Field>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {BROWSER_GRANT_ACTIONS.map((action) => (
          <label key={action.key} title={action.hint} style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12 }}>
            <input type="checkbox" checked={selected.includes(action.key)} onChange={() => toggle(action.key)} />
            {action.label}
          </label>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" disabled={busy} onClick={() => void save()} style={btnStyle}>
          {busy ? "保存中…" : "保存授权"}
        </button>
        {message ? <span style={S.note}>{message}</span> : null}
      </div>
    </div>
  );
}
