/**
 * 会话页：投影首屏 + WS 增量（useKernelSession）+ 待办 + 询问 + 审批 + 输入。
 *
 * 布局对齐 PC：正文单列居中（max-width 限制阅读行长），助手侧无气泡、用户侧右对齐气泡，
 * 工具步骤缩进挂在所属消息下。手机不搬 PC 的多栏，但"谁是助手、谁是我"的视觉规则必须一致。
 *
 * 正文权威 = reducer 的 turn/end.finalText；user 气泡由 turn/start.userText 注入，
 * 发送瞬间的本地乐观气泡由 ensureKnownUserMessage 兜底（同 id 幂等）。
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { ApprovalCard } from "../components/ApprovalCard.js";
import { AskCard } from "../components/AskCard.js";
import { Composer } from "../components/Composer.js";
import type { ComposerMenuItem } from "../components/Composer.js";
import { Icon } from "../icons/index.js";
import { MessageCard } from "../components/MessageCard.js";
import { TodoCard } from "../components/TodoCard.js";
import { approvalsForSession } from "../state/approvalStore.js";
import { ensureKnownUserMessage } from "../state/kernelSync.js";
import type { ApprovalsHandle } from "../hooks/useApprovals.js";
import type { AskHandle } from "../hooks/useAsk.js";
import type { KernelSessionHandle } from "../hooks/useKernelSession.js";
import type { TodosHandle } from "../hooks/useTodos.js";
import type { MobileChatMessage } from "../api/types.js";

export interface LastUserTurn {
  sessionId: string;
  turn: number;
  text: string;
}

export interface ChatPageProps {
  sessionId: string | null;
  kernel: KernelSessionHandle;
  approvals: ApprovalsHandle;
  todos: TodosHandle;
  ask: AskHandle;
  sending: boolean;
  sendError: string | null;
  lastUserTurn: LastUserTurn | null;
  modelSlot?: React.ReactNode;
  /** 加号菜单：由 App 注入（附件 / 文件 / 待办 / 设置）。 */
  menuItems: ComposerMenuItem[];
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
}

const PHASE_LABELS: Record<string, string> = {
  idle: "未连接",
  loading: "加载中…",
  reconnecting: "重连中",
  ready: "已连接",
};

export function ChatPage(props: ChatPageProps) {
  const {
    sessionId, kernel, approvals, todos, ask, sending, sendError, lastUserTurn,
    modelSlot, menuItems, onSend, onStop,
  } = props;
  const [draft, setDraft] = useState("");
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // 新会话（尚未发第一句）时内核 phase 是 idle，但 WS 其实已经连着——
  // 直接显示「未连接」会让用户以为坏了。这里按「有没有会话」区分文案。
  const phaseLabel =
    !sessionId && kernel.phase === "idle" ? "新会话 · 直接发送即可" : PHASE_LABELS[kernel.phase] ?? kernel.phase;

  const pending = useMemo(
    () => approvalsForSession({ pending: approvals.pending }, sessionId),
    [approvals.pending, sessionId],
  );

  const messages: MobileChatMessage[] = useMemo(() => {
    const base = kernel.stream.messages;
    const merged =
      lastUserTurn && lastUserTurn.sessionId === sessionId
        ? ensureKnownUserMessage(base, { turn: lastUserTurn.turn, text: lastUserTurn.text })
        : base;
    // loopsoar-ui 的 ChatMessage 与本包视图类型结构兼容（timeline 步骤同形）。
    return merged as unknown as MobileChatMessage[];
  }, [kernel.stream.messages, lastUserTurn, sessionId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending.length, todos.todos.length]);

  const submit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    const ok = await onSend(text);
    if (ok) setDraft("");
  };

  const context = kernel.stream.context;
  const contextLabel = useMemo(() => {
    if (!context) return null;
    const usedK = Math.round((context.used ?? 0) / 1000);
    const capK = Math.round(context.cap / 1000);
    return usedK + "k / " + capK + "k";
  }, [context]);

  const running = kernel.stream.running;

  return (
    <div className="chat-page">
      <div className="chat-statusbar">
        <span className={"chat-phase" + (running ? " chat-phase-busy" : "")}>
          <span className={`chat-phase-dot ${running ? "chat-phase-dot-busy" : ""}`} />
          {running ? "工作中" : phaseLabel}
        </span>
        {contextLabel ? <span className="chat-metric">{contextLabel}</span> : null}
        {kernel.resyncCount > 0 ? <span className="chat-metric">同步 {kernel.resyncCount}</span> : null}
        {kernel.stream.error ? <span className="chat-status-error">{kernel.stream.error}</span> : null}
        {kernel.viewError ? <span className="chat-status-error">{kernel.viewError}</span> : null}
      </div>

      <div className="chat-stream">
        {pending.length > 0 ? (
          <div className="chat-approvals">
            {pending.map((request) => (
              <ApprovalCard
                key={request.requestId}
                pending={request}
                busy={approvals.busyId === request.requestId}
                onRespond={(requestId, choice) => void approvals.respond(requestId, choice)}
              />
            ))}
          </div>
        ) : null}

        {ask.active ? (
          <div className="chat-ask">
            <AskCard
              key={ask.active.request.requestId}
              entry={ask.active}
              busy={ask.busy}
              onRespond={(requestId, answer, skipped) => void ask.respond(requestId, answer, skipped)}
            />
            {ask.error ? (
              <div className="chat-send-error" onClick={ask.clearError}>
                {ask.error}（点击关闭）
              </div>
            ) : null}
          </div>
        ) : null}

        <TodoCard todos={todos.todos} loading={todos.loading} error={todos.error} onRefresh={todos.refresh} />

        {messages.map((message) => (
          <MessageCard key={message.id} message={message} />
        ))}

        {messages.length === 0 && !sending ? (
          <div className="chat-empty">
            <img className="chat-empty-logo" src="/icon-192.png" alt="" aria-hidden="true" />
            <div className="chat-empty-title">Loopsoar</div>
            <div className="chat-empty-sub">内核与工具链都在这台手机里运行</div>
            <ul className="chat-empty-list">
              <li><Icon name="files" size={14} />读写工作区文件</li>
              <li><Icon name="terminal" size={14} />执行命令（内置 shell，无需外部依赖）</li>
              <li><Icon name="globe" size={14} />联网搜索，或切到浏览器直接看网页</li>
            </ul>
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>

      {sendError ? <div className="chat-send-error">{sendError}</div> : null}
      {approvals.error ? (
        <div className="chat-send-error" onClick={approvals.clearError}>
          {approvals.error}（点击关闭）
        </div>
      ) : null}

      <Composer
        value={draft}
        onChange={setDraft}
        onSubmit={() => void submit()}
        running={running}
        onStop={onStop}
        disabled={sending || kernel.phase === "loading"}
        placeholder={sessionId ? "发消息…" : "直接发送，将创建新会话"}
        modelSlot={modelSlot}
        menuItems={menuItems}
      />
    </div>
  );
}
