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
import { MessageCard, type MessageActions } from "../components/MessageCard.js";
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
  /** 消息动作：回滚到某条 / 从这里分叉 / 复制正文。 */
  messageActions?: MessageActions;
  /** 回滚后要放回输入框的原文（**替换**现有草稿）；消费后调 onPrefillConsumed 清空。 */
  prefill?: string | null;
  onPrefillConsumed?: () => void;
  /** 附件标记（**追加**到现有草稿）；消费后调 onAppendConsumed 清空。 */
  appendText?: string | null;
  onAppendConsumed?: () => void;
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
    modelSlot, menuItems, onSend, onStop, messageActions, prefill, onPrefillConsumed,
    appendText, onAppendConsumed,
  } = props;
  const [draft, setDraft] = useState("");

  /**
   * 回滚后把原文填回输入框。
   *
   * 为什么用 effect 而不是在父组件直接 setDraft：draft 是 ChatPage 的本地状态，
   * 父组件改不了。用「传入 prefill + 消费后回调」是受控组件里最不容易出现
   * "输入框自己又被清空"的一种写法（回调一执行就置空，不会反复覆盖用户输入）。
   */
  useEffect(() => {
    if (prefill === null || prefill === undefined) return;
    setDraft(prefill);
    onPrefillConsumed?.();
  }, [prefill, onPrefillConsumed]);

  /**
   * 附件标记追加（不是替换）。
   *
   * 为什么必须分开：回滚是"把这句话放回来"（应该覆盖），
   * 加附件是"再带上一张图"（用户已经打了一半的字不能被吃掉）。
   */
  useEffect(() => {
    if (appendText === null || appendText === undefined || appendText.length === 0) return;
    setDraft((prev) => (prev.trim().length > 0 ? prev.replace(/\s+$/, "") + "\n" + appendText : appendText));
    onAppendConsumed?.();
  }, [appendText, onAppendConsumed]);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  /**
   * 是否"锁定最新位置"。
   *
   * 语义是「用户在底部」而不是一个手动开关：只要用户自己往上滚，就不再自动跟随；
   * 滚回底部（或点「回到最新」）自动恢复。这样长回复滚动时不会和手指抢，
   * 而新内容到来时又不会把人甩到不知道哪里去。
   */
  const [pinned, setPinned] = useState(true);
  const [unread, setUnread] = useState(0);

  const distanceFromBottom = (): number => {
    const el = streamRef.current;
    if (!el) return 0;
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  };

  const scrollToLatest = (smooth = true) => {
    bottomRef.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "end" });
    setPinned(true);
    setUnread(0);
  };

  const onStreamScroll = () => {
    const gap = distanceFromBottom();
    // 40px 容差：iOS 的橡皮筋与亚像素会让"到底"永远差一两像素。
    const atBottom = gap < 40;
    setPinned(atBottom);
    if (atBottom) setUnread(0);
  };
  /**
   * 已关闭的错误文本。
   *
   * 为什么记文本而不是布尔：同一句错误被关掉后，若上游又报一次（换了 Key 还是 401），
   * 它应该重新出现；用布尔就会永远静音。存文本 = "这一条我已经看过"。
   */
  const [dismissedError, setDismissedError] = useState<string | null>(null);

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

  // 只有"锁在最新"时才自动跟随；用户往上翻之后不抢滚动，改为累计未读数。
  useEffect(() => {
    if (pinned) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
      return;
    }
    setUnread((n) => n + 1);
    // 只关心"有新内容"，不关心具体是哪一条
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  /**
   * 错误文案：命令失败 / 鉴权失败 / 网络异常都从这里进。
   *
   * 为什么要分「标题 + 正文」：上游原文常常是几百字的 JSON（还带 request id），
   * 全部塞进一行只会变成一列竖排的红字。标题说清"哪一类问题"，正文保留原文。
   */
  const rawError = kernel.stream.error ?? kernel.viewError ?? sendError ?? "";
  const errorText = rawError && rawError !== dismissedError ? rawError : "";
  /**
   * 错误标题与排查提示都要**按错误类型**给。
   *
   * 之前不管什么错误都提示"API Key 失效 / Base URL 少了 /v1"——
   * 遇到 `400 Unsupported Responses output item` 这种协议层错误时，
   * 那三句全是误导，用户只会在 Key 和 URL 上空转。
   */
  const errorInfo = useMemo(() => {
    const text = rawError;
    if (/401|403|鉴权|api key|unauthor|令牌/i.test(text)) {
      return {
        title: "上游鉴权失败（API Key 无效或已过期）",
        hint: "检查该供应商的 Key 是否已保存；OpenCode 网关还需保留内置的 x-opencode-session 头。",
      };
    }
    if (/reasoning_effort|expected one of/i.test(text)) {
      return {
        title: "推理等级不被上游接受",
        hint: "该模型只接受它声明的档位；到「模型」页把它支持的档位勾对，或在弹窗里选「默认」。",
      };
    }
    if (/unsupported.*(output item|responses)|web_search_call|file_search_call/i.test(text)) {
      return {
        title: "上游不接受这次请求的某个结构",
        hint: "多为工具名或历史结构不被该网关支持；换一条新会话可绕开历史，必要时换模型。",
      };
    }
    if (/429|rate limit|quota|额度|balance|余额/i.test(text)) {
      return { title: "上游额度不足或被限流", hint: "等待额度重置、充值，或换用其它供应商与模型。" };
    }
    if (/404|model.*not found|no such model/i.test(text)) {
      return { title: "模型或接口不存在", hint: "确认 Base URL 是否少了 /v1，以及模型名是否该供应商真的提供。" };
    }
    if (/timeout|ETIMEDOUT|超时|aborted/i.test(text)) {
      return { title: "上游响应超时", hint: "网络不稳或上游排队；可重试，或换更快的模型。" };
    }
    if (/ENOTFOUND|ECONNREFUSED|network|fetch failed/i.test(text)) {
      return { title: "连不上上游", hint: "检查 Base URL、本机网络，以及该地址是否需要代理。" };
    }
    return { title: "这一轮没有完成", hint: "下方是上游返回的原文，可据此定位；换新会话重试也值得一试。" };
  }, [rawError]);
  const clearError = () => setDismissedError(rawError);

  return (
    <div className="chat-page">
      <div className="chat-statusbar">
        <span className={"chat-phase" + (running ? " chat-phase-busy" : "")}>
          <span className={`chat-phase-dot ${running ? "chat-phase-dot-busy" : ""}`} />
          {running ? "工作中" : phaseLabel}
        </span>
        {contextLabel ? <span className="chat-metric">{contextLabel}</span> : null}
        {kernel.resyncCount > 0 ? <span className="chat-metric">同步 {kernel.resyncCount}</span> : null}
      </div>

      {/*
        错误搬到对话区顶部，而不是塞在状态条里。
        状态条只有一行、又被左侧"已连接 / 2k / 512k"挤着，长错误会逐字换行——
        宽 30px 的一列红字，既读不了也点不到。这里给整行宽度、可滚动，并带「知道了」。
      */}
      {errorText ? (
        <div className="chat-error-card" role="alert">
          <Icon name="warning" size={15} />
          <div className="chat-error-body">
            <div className="chat-error-title">{errorInfo.title}</div>
            <div className="chat-error-detail">{errorText}</div>
            <div className="chat-error-hint">{errorInfo.hint}</div>
          </div>
          <button type="button" className="chat-error-dismiss" onClick={() => clearError()} aria-label="知道了">
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : null}

      <div className="chat-stream" ref={streamRef} onScroll={onStreamScroll}>
        <TodoCard todos={todos.todos} loading={todos.loading} error={todos.error} onRefresh={todos.refresh} />

        {messages.map((message) => (
          <MessageCard key={message.id} message={message} actions={messageActions} />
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

      {/*
        「回到最新」：只在用户往上翻、且确实有新内容时才出现。
        常驻会挡住正文，而滚动中突然出现又太吵——所以两者都要满足。
      */}
      {!pinned ? (
        <button type="button" className="chat-jump-latest" onClick={() => scrollToLatest()}>
          <Icon name="down" size={15} />
          {unread > 0 ? `有新内容 · ${unread}` : "回到最新"}
        </button>
      ) : null}

      {sendError ? <div className="chat-send-error">{sendError}</div> : null}

      {/*
        审批卡 / 提问卡**停靠在输入框上方**，不放进滚动流。

        为什么：它们原来渲染在 .chat-stream 的最前面（消息之前）。用户在看最新回复时
        滚到底部，卡片被推到几百屏之外，既看不见也不会提示——表现就是
        "权限窗口出现在第一次出现的位置，之后再也不动"。
        审批是有时效的（宿主 5 分钟超时按拒绝结算），用户看不见就等于自动拒绝。

        停靠之后它永远在视线内，且不随滚动位置漂移。
      */}
      {pending.length > 0 || ask.active ? (
        <div className="chat-dock">
          {pending.map((request) => (
            <ApprovalCard
              key={request.requestId}
              pending={request}
              busy={approvals.busyId === request.requestId}
              onRespond={(requestId, choice) => void approvals.respond(requestId, choice)}
            />
          ))}
          {ask.active ? (
            <AskCard
              key={ask.active.request.requestId}
              entry={ask.active}
              busy={ask.busy}
              onRespond={(requestId, answer, skipped) => void ask.respond(requestId, answer, skipped)}
            />
          ) : null}
          {approvals.error ? (
            <div className="chat-send-error" onClick={approvals.clearError}>
              {approvals.error}（点击关闭）
            </div>
          ) : null}
          {ask.error ? (
            <div className="chat-send-error" onClick={ask.clearError}>
              {ask.error}（点击关闭）
            </div>
          ) : null}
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
