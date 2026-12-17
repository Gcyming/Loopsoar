/**
 * 数据源选择（底部弹出）：本机 ／ 已配对的电脑。
 *
 * 位置是刻意的：它是**低频**动作，放在抽屉底部与「设置」同行，
 * 而不是顶部常驻——常驻会每一屏都占掉一行，而切换一次可能隔周才用。
 *
 * 添加流程就是三步：填地址 → 测试连通（要过 Access 才可能 200）→ 输入电脑上显示的六位码配对。
 * 任何一步失败都在本面板里显示**原始错误**，不做"看起来成功了"的假象。
 */
import React, { useState } from "react";
import {
  newConnectionId,
  pairDesktop,
  probeGateway,
  type DesktopConnection,
} from "../desktop/connection.js";

export interface SourceSheetProps {
  connections: DesktopConnection[];
  /** null = 本机。 */
  activeId: string | null;
  onSelect: (id: string | null) => void;
  onSave: (conn: DesktopConnection) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}

const EMPTY: DesktopConnection = { id: "", name: "", url: "" };

export function SourceSheet({ connections, activeId, onSelect, onSave, onRemove, onClose }: SourceSheetProps) {
  const [draft, setDraft] = useState<DesktopConnection | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const editing = draft ?? null;

  async function test(conn: DesktopConnection) {
    setBusy(true);
    setMessage(null);
    const result = await probeGateway(conn);
    setBusy(false);
    setMessage(result.ok ? "连通 ✓ 档位：" + result.mode : "✗ " + result.error);
  }

  async function pairAndSave(conn: DesktopConnection) {
    setBusy(true);
    setMessage(null);
    const paired = await pairDesktop(conn, code.trim(), conn.name || "手机");
    if (!paired.ok) {
      setBusy(false);
      setMessage("✗ 配对失败：" + paired.error);
      return;
    }
    const saved: DesktopConnection = {
      ...conn,
      id: conn.id || newConnectionId(),
      name: conn.name || "我的电脑",
      token: paired.token,
      lastSeenAt: Date.now(),
    };
    onSave(saved);
    setBusy(false);
    setCode("");
    setDraft(null);
    setMessage("已保存并切换");
    onSelect(saved.id);
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(event) => event.stopPropagation()}>
        <div className="sheet-title">数据源</div>

        <button
          type="button"
          className={"sheet-item" + (activeId === null ? " is-active" : "")}
          onClick={() => {
            onSelect(null);
            onClose();
          }}
        >
          <span className="source-dot is-ok" />
          <span>本机</span>
          {activeId === null ? <span className="sheet-item-note">当前</span> : null}
        </button>

        {connections.map((conn) => (
          <div key={conn.id} className="source-row">
            <button
              type="button"
              className={"sheet-item" + (activeId === conn.id ? " is-active" : "")}
              onClick={() => {
                onSelect(conn.id);
                onClose();
              }}
            >
              <span className={"source-dot" + (conn.token ? " is-ok" : "")} />
              <span>{conn.name || conn.url}</span>
              <span className="sheet-item-note">{conn.token ? conn.url.replace(/^https?:\/\//, "") : "未配对"}</span>
            </button>
            <button type="button" className="source-remove" aria-label="删除" onClick={() => onRemove(conn.id)}>
              ✕
            </button>
            <button type="button" className="source-remove" aria-label="编辑" onClick={() => setDraft({ ...conn })}>
              ✎
            </button>
          </div>
        ))}

        {editing ? (
          <div className="source-form">
            <label>
              名称
              <input
                value={editing.name}
                placeholder="我的电脑"
                onChange={(event) => setDraft({ ...editing, name: event.target.value })}
              />
            </label>
            <label>
              网关地址
              <input
                value={editing.url}
                placeholder="https://gateway.loopsoar.com"
                onChange={(event) => setDraft({ ...editing, url: event.target.value.trim() })}
              />
            </label>
            {/* 这两栏不是"可留空"：电脑在 Cloudflare Access 后面时它们是必填，缺了就被 403。 */}
            <label>
              Access Client ID（电脑开了 Access 就必填）
              <input
                value={editing.cfId ?? ""}
                placeholder="xxxxxxxx.access"
                onChange={(event) => setDraft({ ...editing, cfId: event.target.value.trim() })}
              />
            </label>
            <label>
              Access Client Secret（同上）
              <input
                type="password"
                value={editing.cfSecret ?? ""}
                placeholder="cfast_..."
                onChange={(event) => setDraft({ ...editing, cfSecret: event.target.value.trim() })}
              />
            </label>
            <div className="source-hint">
              在 Cloudflare → Zero Trust → Access → Service Credentials 里创建，一次配好长期有效。
              如果你不想在手机上存这两项，也可以去 Cloudflare 把这个域名的 Access 应用删掉（只保留配对令牌 + 三档）。
            </div>
            <label>
              六位配对码（电脑 · 设置 · 远程与设备里生成）
              <input
                value={code}
                inputMode="numeric"
                placeholder="123456"
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </label>
            <div className="source-form-actions">
              <button type="button" disabled={busy || !editing.url} onClick={() => void test(editing)}>
                测试连接
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={busy || !editing.url || code.length !== 6}
                onClick={() => void pairAndSave(editing)}
              >
                配对并保存
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                取消
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="sheet-item" onClick={() => setDraft({ ...EMPTY })}>
            <span className="source-dot" />
            <span>＋ 添加电脑…</span>
          </button>
        )}

        {message ? <div className="source-message">{message}</div> : null}
      </div>
    </div>
  );
}
