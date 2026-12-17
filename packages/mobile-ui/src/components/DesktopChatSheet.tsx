/**
 * 桌面对话面板：完整会话 + 工具调用 + 审批 / 询问。
 *
 * 三条数据各司其职：
 *   · timeline —— 这一路发生了什么（消息与工具混排，唯一事实源）；
 *   · view     —— 现在是不是还在跑（status）；
 *   · approvals/asks —— 需要人拍板的事（它们会**阻塞电脑上的 Agent**，所以必须能远程答）。
 *
 * 轮询间隔 1.5s：手上没有推送通道（WS 在 Access 后面加不了头），
 * 而审批/询问随时可能出现——不轮询就会让电脑那边一直卡着等人。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { sendMessage, viewSession } from "../desktop/chat.js";
import { fetchApprovals, fetchAsks, fetchTimeline, respondApproval, respondAsk, type ApprovalItem, type AskItem, type TimelineItem } from "../desktop/timeline.js";
import type { DesktopConnection } from "../desktop/connection.js";
import { fetchModels, setActiveModel, type ModelsResult } from "../desktop/models.js";

export interface DesktopChatSheetProps {
  conn: DesktopConnection;
  sessionId: string;
  title: string;
  onClose: () => void;
}

const POLL_MS = 1500;

function previewArgs(args: string): string {
  if (!args) return "";
  const oneLine = args.replace(/\s+/g, " ").trim();
  return oneLine.length > 120 ? oneLine.slice(0, 120) + "…" : oneLine;
}

export function DesktopChatSheet({ conn, sessionId, title, onClose }: DesktopChatSheetProps) {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [asks, setAsks] = useState<AskItem[]>([]);
  const [running, setRunning] = useState(false);
  const [draft, setDraft] = useState("");
  const [answerDraft, setAnswerDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** PC 的供应商 / 模型清单（选模型用）。 */
  const [models, setModels] = useState<ModelsResult | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const aliveRef = useRef(true);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    const [timeline, view, pendingApprovals, pendingAsks] = await Promise.all([
      fetchTimeline(conn, sessionId),
      viewSession(conn, sessionId),
      fetchApprovals(conn),
      fetchAsks(conn),
    ]);
    if (!aliveRef.current) return;
    setItems(timeline.items);
    setTruncated(timeline.truncated);
    setRunning(view?.status === "running");
    setApprovals(pendingApprovals);
    setAsks(pendingAsks);
    setError(null);
  }, [conn, sessionId]);

  // 面板打开期间持续轮询；关掉立刻停（不要让手机在后台一直打电脑）。
  useEffect(() => {
    aliveRef.current = true;
    let timer: number | undefined;
    const tick = async () => {
      try {
        await refresh();
      } catch (err) {
        if (aliveRef.current) setError(err instanceof Error ? err.message : String(err));
      }
      if (aliveRef.current) timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      aliveRef.current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [refresh]);

  // 模型清单：进来读一次；切源/换会话时重读。
  useEffect(() => {
    let alive = true;
    void fetchModels(conn)
      .then((next) => {
        if (alive) setModels(next);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [conn]);

  // 新内容进来时滚到底（读对话时最在意"最新发生了什么"）。
  useEffect(() => {
    const node = bodyRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [items.length, approvals.length, asks.length]);

  async function send() {
    const text = draft.trim();
    if (!text || busy || running) return;
    setBusy(true);
    try {
      await sendMessage(conn, sessionId, text);
      setDraft("");
      setRunning(true);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function answerApproval(requestId: string, choice: "allow-once" | "allow-session" | "deny") {
    try {
      const hit = await respondApproval(conn, requestId, choice);
      if (!hit) setError("这条确认已经结算过了（可能刚在电脑上答过）");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function answerAsk(ask: AskItem, selected: string[]) {
    try {
      const free = (answerDraft[ask.requestId] ?? "").trim();
      const hit = await respondAsk(conn, ask.requestId, {
        ...(free ? { answer: free } : {}),
        ...(selected.length > 0 ? { selected } : {}),
      });
      if (!hit) setError("这条询问已经结算过了");
      setAnswerDraft((prev) => ({ ...prev, [ask.requestId]: "" }));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="sheet-backdrop desktop-chat-page" onClick={onClose}>
      <div className="sheet desktop-chat" onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          onClick={onClose}
          aria-label="返回"
          style={{ alignSelf: "flex-start", background: "transparent", border: 0, color: "inherit", fontSize: 15, padding: "2px 4px 8px" }}
        >
          ← 返回
        </button>
        <div className="sheet-title desktop-chat-title">
          <span className={"source-dot" + (running ? "" : " is-ok")} />
          <span className="desktop-chat-name">{title}</span>
          <span className="sheet-item-note">{running ? "电脑正在运行" : conn.name}</span>
        </div>

        {/* 模型：显示 PC 当前用的那个，点了就地切换（写的是电脑上的配置） */}
        <button
          type="button"
          className="desktop-model-chip"
          onClick={() => setPickerOpen((open) => !open)}
          aria-label="切换电脑上的模型"
        >
          {(() => {
            const active = models?.providers.find((p) => p.id === models.activeId) ?? null;
            return active ? active.name + " · " + (active.model || "未选模型") : "读取模型…";
          })()}
          <span className="drawer-source-caret">⌄</span>
        </button>

        {pickerOpen && models ? (
          <div className="desktop-model-list">
            {models.providers.length === 0 ? <div className="desktop-chat-empty">这台电脑还没有配置供应商</div> : null}
            {models.providers.map((provider) => (
              <div key={provider.id} className="desktop-model-group">
                <div className={"desktop-model-provider" + (provider.id === models.activeId ? " is-active" : "")}>
                  {provider.name}
                  {provider.id === models.activeId ? "（当前）" : ""}
                </div>
                {provider.models.length === 0 ? (
                  <div className="desktop-chat-empty">该供应商没有已探测的模型</div>
                ) : (
                  provider.models.map((model) => (
                    <button
                      key={model.id}
                      type="button"
                      className={
                        "desktop-model-item" +
                        (provider.id === models.activeId && provider.model === model.id ? " is-active" : "")
                      }
                      onClick={() => {
                        void (async () => {
                          try {
                            await setActiveModel(conn, { providerId: provider.id, model: model.id });
                            setModels(await fetchModels(conn));
                            setPickerOpen(false);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : String(err));
                          }
                        })();
                      }}
                    >
                      {model.id}
                      {typeof model.contextWindow === "number" ? <span className="desktop-model-note">{model.contextWindow}</span> : null}
                    </button>
                  ))
                )}
              </div>
            ))}
          </div>
        ) : null}

        <div className="desktop-chat-body" ref={bodyRef}>
          {error ? <div className="desktop-chat-error">{error}</div> : null}
          {truncated ? <div className="desktop-chat-status">历史较长，只显示最近一段</div> : null}
          {items.length === 0 && !error ? (
            // 空态与主对话页保持一致（同一个 Loopsoar hero），只是文案点明是远端核心。
            <div className="chat-empty">
              <img className="chat-empty-logo" src="/icon-192.png" alt="" aria-hidden="true" />
              <div className="chat-empty-title">Loopsoar</div>
              <div className="chat-empty-sub">对话在「{conn.name || "我的电脑"}」上运行，这里只是它的屏幕</div>
              <ul className="chat-empty-list">
                <li>输入一句就会立刻送到电脑</li>
                <li>工具调用与审批会实时出现在下面</li>
                <li>右上角可以切换电脑正在用的模型</li>
              </ul>
            </div>
          ) : null}

          {items.map((item, index) =>
            item.kind === "message" ? (
              <div key={"m" + index} className={"dc-msg dc-msg-" + item.role}>
                <div className="dc-msg-role">{item.role === "user" ? "你" : "Agent"}</div>
                <div className="dc-msg-text">{item.text}</div>
              </div>
            ) : (
              <div key={"t" + item.toolCallId} className={"dc-tool dc-tool-" + item.status}>
                <div className="dc-tool-head">
                  <span className="dc-tool-dot" />
                  <span className="dc-tool-name">{item.name}</span>
                  <span className="dc-tool-status">
                    {item.status === "ok" ? "完成" : item.status === "failed" ? "失败" : "运行中"}
                  </span>
                </div>
                {item.args ? <div className="dc-tool-args">{previewArgs(item.args)}</div> : null}
                {item.content ? <div className="dc-tool-content">{item.content}</div> : null}
                {item.error ? <div className="dc-tool-error">{item.error}</div> : null}
              </div>
            ),
          )}

          {approvals.map((approval) => (
            <div key={approval.requestId} className="dc-approval">
              <div className="dc-approval-head">需要你确认：{approval.toolName}</div>
              {approval.target ? <div className="dc-approval-target">{approval.target}</div> : null}
              {approval.reason ? <div className="dc-approval-reason">{approval.reason}</div> : null}
              <div className="dc-approval-actions">
                <button type="button" className="is-primary" onClick={() => void answerApproval(approval.requestId, "allow-once")}>允许一次</button>
                <button type="button" onClick={() => void answerApproval(approval.requestId, "allow-session")}>本会话允许</button>
                <button type="button" onClick={() => void answerApproval(approval.requestId, "deny")}>拒绝</button>
              </div>
            </div>
          ))}

          {asks.map((ask) => (
            <div key={ask.requestId} className="dc-ask">
              <div className="dc-ask-question">{ask.question}</div>
              <div className="dc-ask-options">
                {ask.options.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => void answerAsk(ask, [option.value])}
                    title={option.description ?? ""}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {ask.allowFreeText ? (
                <div className="dc-ask-free">
                  <input
                    value={answerDraft[ask.requestId] ?? ""}
                    placeholder="或者直接输入回答…"
                    onChange={(event) => setAnswerDraft((prev) => ({ ...prev, [ask.requestId]: event.target.value }))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void answerAsk(ask, []);
                      }
                    }}
                  />
                  <button type="button" onClick={() => void answerAsk(ask, [])}>回答</button>
                </div>
              ) : null}
            </div>
          ))}
        </div>

        <div className="desktop-chat-composer">
          <textarea
            value={draft}
            placeholder={running ? "电脑正在跑这一轮，等它结束再发" : "给电脑说一句话…"}
            rows={2}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <button
            type="button"
            className="is-primary"
            disabled={busy || running || draft.trim().length === 0}
            onClick={() => void send()}
          >
            {busy || running ? "运行中" : "发送"}
          </button>
        </div>
      </div>
    </div>
  );
}
