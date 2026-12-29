/**
 * 会话消息列表：滚动跟随（锁定最新）+ 卷轴 + 单条消息渲染。
 *
 * 跟随逻辑移植 slime 的成熟结论（并抽成纯判据 `scrollFollow.ts`）：
 *   · 用户滚轮上滚 = 立即解除跟随（不受"程序每帧拉底"抵消）；
 *   · 距离判据带滞回（>48px 松开，≤8px 恢复），避免边界抽搐；
 *   · 内容高度变化用 ResizeObserver + MutationObserver 驱动的 rAF 循环贴底，折叠展开也跟随；
 *   · 内层可滚元素（代码块 pre）自己滚时不解除外层跟随；
 *   · 用户上翻后显示「回到最新」按钮，点击恢复跟随。
 */
import * as React from "react";
import { BRAND } from "./theme.js";
import TopicRail from "./TopicRail.js";
import ChatMessageView, { type ChatMessageViewProps } from "./ChatMessageView.js";
import type { ChatMessage } from "./chatStreamState.js";
import type { ProductFile } from "./artifacts.js";
import { decideFollow, hasInnerScroller, shouldRestickAfterResize, type ScrollBox , shouldIdleFollow } from "./scrollFollow.js";
import { useT } from "./i18n.js";
import QuoteToolbar, { type QuoteToolbarAnchor } from "./QuoteToolbar.js";
import { readQuoteFromSelection, selectionRect, type QuotePayload } from "./quoteSelection.js";

type MessageActions = {
  onToggleThinking: (id: string) => void;
  onRollback: (id: string) => void;
  onRegenerate: (id: string) => void;
  onFork: (id: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenArtifactDetail?: (products: ProductFile[], activePath: string) => void;
};

type MessageRowProps = Omit<
  ChatMessageViewProps,
  "onToggleThinking" | "onRollback" | "onRegenerate" | "onFork" | "onOpenUrl" | "onOpenArtifactDetail"
> & {
  actions: React.MutableRefObject<MessageActions>;
};

/** 单条消息的行容器：动作走 ref，历史消息在流式增量时不再跟着整棵列表重渲染。 */
const MessageRow = React.memo(function MessageRow({
  actions,
  message,
  ...props
}: MessageRowProps): React.ReactElement {
  const onToggleThinking = React.useCallback((): void => {
    actions.current.onToggleThinking(message.id);
  }, [actions, message.id]);
  const onRollback = React.useCallback((id: string): void => {
    actions.current.onRollback(id);
  }, [actions]);
  const onRegenerate = React.useCallback((id: string): void => {
    actions.current.onRegenerate(id);
  }, [actions]);
  const onFork = React.useCallback((id: string): void => {
    actions.current.onFork(id);
  }, [actions]);
  const onOpenUrl = React.useCallback((url: string): void => {
    actions.current.onOpenUrl(url);
  }, [actions]);
  const onOpenArtifactDetail = React.useCallback((products: ProductFile[], activePath: string): void => {
    actions.current.onOpenArtifactDetail?.(products, activePath);
  }, [actions]);
  return (
    <ChatMessageView
      {...props}
      message={message}
      onToggleThinking={onToggleThinking}
      onRollback={onRollback}
      onRegenerate={onRegenerate}
      onFork={onFork}
      onOpenUrl={onOpenUrl}
      onOpenArtifactDetail={onOpenArtifactDetail}
    />
  );
}, (prev, next) =>
  prev.message === next.message
  && prev.mode === next.mode
  && prev.contextCap === next.contextCap
  && (prev.contextUsed > 0) === (next.contextUsed > 0)
  && prev.thinkingOpen === next.thinkingOpen
  && prev.busy === next.busy
  && prev.expandAllGroups === next.expandAllGroups
  && prev.openProducts === next.openProducts
  && prev.actions === next.actions,
);

export interface MessageListProps {
  messages: ChatMessage[];
  mode: "build" | "plan";
  contextUsed: number;
  contextCap: number;
  contextPct: number;
  thinkingOpen: Record<string, boolean>;
  /** 生成中禁止回滚/重新生成（并发流会让消息与持久化错乱）。 */
  busy?: boolean;
  /** 会话标识：切换会话时复位“跟随底部”，不沿用上一条对话的滚动位置。 */
  resumeKey?: string;
  expandAllGroups?: boolean;
  openProducts?: boolean;
  onToggleThinking: (id: string) => void;
  onRollback: (id: string) => void;
  onRegenerate: (id: string) => void;
  onFork: (id: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenArtifactDetail?: (products: ProductFile[], activePath: string) => void;
  /** 选中一段话后「引用」：把引用块交给 App 写进输入框。 */
  onQuote?: (quote: QuotePayload, quoteText: string) => void;
  onNotice?: (text: string) => void;
}

export default function MessageList({
  messages,
  mode,
  contextUsed,
  contextCap,
  contextPct,
  thinkingOpen,
  busy = false,
  resumeKey,
  expandAllGroups = false,
  openProducts = false,
  onToggleThinking,
  onRollback,
  onRegenerate,
  onFork,
  onOpenUrl,
  onOpenArtifactDetail,
  onQuote,
  onNotice,
}: MessageListProps): React.ReactElement {
  const tr = useT();
  const actionsRef = React.useRef<MessageActions>({
    onToggleThinking,
    onRollback,
    onRegenerate,
    onFork,
    onOpenUrl,
    onOpenArtifactDetail,
  });
  actionsRef.current = { onToggleThinking, onRollback, onRegenerate, onFork, onOpenUrl, onOpenArtifactDetail };
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const atBottomRef = React.useRef(true);
  const [atBottom, setAtBottom] = React.useState(true);
  const scrollRafRef = React.useRef<number | null>(null);
  /** 生成中：跟随循环不许「空闲停表」，否则快速吐字时会被甩开一屏。 */
  const busyRef = React.useRef(busy);
  busyRef.current = busy;
  /** 由「消息变了」主动触发一次贴底（RO/MO 抓不住同长度数组里的原地改字）。 */
  const kickFollowRef = React.useRef<(() => void) | null>(null);
  /**
   * 选中即引用：在消息里拖选一段话后浮出「引用 / 复制」。
   * 用 document 级 selectionchange + 视口坐标 Portal，滚动/缩放时跟着收起，不做复杂跟随。
   */
  const [quoteAnchor, setQuoteAnchor] = React.useState<QuoteToolbarAnchor | null>(null);

  // 切会话：旧实现沿用上一条对话的滚动位置，用户切过来会停在半空甚至顶部；
  // 统一复位为「跟随底部」，新会话打开即看到最新消息。
  React.useEffect(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    const scroller = scrollerRef.current;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [resumeKey]);

  /** 滚轮是最可靠的意图信号：向上立即解除跟随，向下且已到底则恢复。 */
  const handleWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    const scroller = scrollerRef.current;
    if (!scroller || event.deltaY === 0) return;
    if (event.deltaY > 0) {
      const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (gap > 8 || atBottomRef.current) return;
      atBottomRef.current = true;
      setAtBottom(true);
      return;
    }
    // 内层代码块自己滚：不解除外层跟随
    const ancestors: ScrollBox[] = [];
    for (let node = event.target as Element | null; node && node !== scroller; node = node.parentElement) {
      if (!(node instanceof HTMLElement)) break;
      ancestors.push({
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
        overflowY: getComputedStyle(node).overflowY,
      });
    }
    if (hasInnerScroller(ancestors)) return;
    if (!atBottomRef.current) return;
    atBottomRef.current = false;
    setAtBottom(false);
  };

  /** 拖滚动条 / PageUp / 触屏等不产生 wheel 的上翻，用滞回判据兜底。 */
  const handleScroll = (): void => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const next = decideFollow({
        top: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        following: atBottomRef.current,
      });
      atBottomRef.current = next;
      setAtBottom((current) => (current === next ? current : next));
    });
  };

  /** 选区 → 工具条；任何不满足「落在某条消息内」的选区都直接收起。 */
  React.useEffect(() => {
    if (!onQuote) return;
    const sync = (): void => {
      const container = scrollerRef.current;
      const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
      const quote = readQuoteFromSelection(selection, container);
      const rect = quote ? selectionRect(selection) : null;
      setQuoteAnchor(rect);
    };
    const hide = (): void => setQuoteAnchor(null);
    document.addEventListener("selectionchange", sync);
    // 滚动/窗口尺寸变化：选区位置已经不可信，直接收起（避免工具条飘在错误位置）。
    const scroller = scrollerRef.current;
    scroller?.addEventListener("scroll", hide, { passive: true });
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("selectionchange", sync);
      scroller?.removeEventListener("scroll", hide);
      window.removeEventListener("resize", hide);
    };
  }, [onQuote]);

  /** 工具条动作：引用 = 生成引用块交给 App 写进输入框；复制 = 只复制选中原文。 */
  const readSelection = (): QuotePayload | null => {
    const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
    return readQuoteFromSelection(selection, scrollerRef.current);
  };
  const handleQuote = (): void => {
    const quote = readSelection();
    if (!quote) return;
    // 只交「选中原文 + 来源」：引用块的 Markdown 序列化由输入区在发送时统一做，
    // 这里再拼一次就会在正文里出现两层「> 引用 + —— 引用自…」。
    onQuote?.(quote, quote.text);
    window.getSelection()?.removeAllRanges();
    setQuoteAnchor(null);
  };
  const handleQuoteCopy = (): void => {
    const quote = readSelection();
    if (!quote) return;
    void navigator.clipboard
      ?.writeText(quote.text)
      .then(() => onNotice?.(tr("chat.quoteCopied")))
      .catch(() => onNotice?.(tr("chat.copyFailed")));
    setQuoteAnchor(null);
  };

  const jumpToLatest = (): void => {
    const scroller = scrollerRef.current;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
  };

  /** 内容高度变化就保持贴底（含折叠展开/图片迟加载），静默片刻停表。 */
  React.useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let raf = 0;
    let running = false;
    let syncRaf = 0;
    let lastHeight = -1;
    let stableFrames = 0;
    const IDLE_FRAMES = 20;
    const tick = (): void => {
      const element = scrollerRef.current;
      if (!element || !atBottomRef.current) {
        running = false;
        return;
      }
      const height = element.scrollHeight;
      // 内容变高（流式/折叠）或容器被顶矮（终端抽屉展开）都要补到底；
      // 只在"仍在跟随"时补 —— 用户已上翻时 tick 开头已提前退出，不会抢滚动位置。
      const needsRestick = shouldRestickAfterResize({
        top: element.scrollTop,
        scrollHeight: height,
        clientHeight: element.clientHeight,
        following: atBottomRef.current,
      });
      if (height !== lastHeight || needsRestick) {
        lastHeight = height;
        stableFrames = 0;
        element.scrollTop = height;
      } else {
        stableFrames = busyRef.current ? 0 : stableFrames + 1;
        // 生成中从不停表：流式内容每帧都可能变高，固定闲窗口会把「跟上」变成「被甩开」
        if (shouldIdleFollow({ busy: busyRef.current, stableFrames, idleFrames: IDLE_FRAMES })) {
          running = false;
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    const kick = (): void => {
      if (running || !atBottomRef.current) return;
      running = true;
      stableFrames = 0;
      lastHeight = -1;
      raf = requestAnimationFrame(tick);
    };
    kickFollowRef.current = kick;
    const resizeObserver = new ResizeObserver(kick);
    // 容器自身高度变化也要补底：只观察消息子节点时，终端抽屉展开把聊天区压矮，
    // 子节点高度不变 → 不会 kick，最新消息就被顶出视口（用户反馈的"终端一展开就看不到最新回复"）。
    resizeObserver.observe(scroller);
    const observed = new Set<Element>();
    const sync = (): void => {
      const element = scrollerRef.current;
      if (!element) return;
      for (const child of Array.from(element.children)) {
        if (!observed.has(child)) {
          resizeObserver.observe(child);
          observed.add(child);
        }
      }
      for (const child of Array.from(observed)) {
        if (!child.isConnected) {
          resizeObserver.unobserve(child);
          observed.delete(child);
        }
      }
      kick();
    };
    sync();
    const mutationObserver = new MutationObserver(() => {
      if (syncRaf) return;
      syncRaf = requestAnimationFrame(() => {
        syncRaf = 0;
        sync();
      });
    });
    mutationObserver.observe(scroller, { childList: true, subtree: true });
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(syncRaf);
      kickFollowRef.current = null;
    };
  }, []);

  /**
   * 流式增量的「最后一公里」：助手在**同一条消息里**改字时，
   * 数组长度不变（原来的 `[messages.length]` 依赖根本不会跑），
   * MutationObserver 只看 childList 也抓不到 textContent 变化 ——
   * 于是内容一直在长、跟随循环却已经停表，用户看到的就是「跟不上」。
   * 这里按 messages 引用变化（每次增量都会换新数组）主动补一脚。
   */
  React.useEffect(() => {
    kickFollowRef.current?.();
  }, [messages, busy]);

  /** 首批历史/新消息渲染后：布局稳定地贴底（图片/异步 Markdown 增高也能落到底）。 */
  React.useEffect(() => {
    if (!atBottomRef.current) return;
    const id = requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      scroller.scrollTop = scroller.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [messages.length]);

  return (
    <div style={styles.messageArea}>
      <div
        ref={scrollerRef}
        className="chat-scroll"
        style={styles.messageList}
        onScroll={handleScroll}
        onWheel={handleWheel}
      >
        {messages.length === 0 ? (
          <div style={styles.emptyHint}>{tr("chat.emptyHint")}</div>
        ) : (
          messages.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              mode={mode}
              contextUsed={contextUsed}
              contextCap={contextCap}
              contextPct={contextPct}
              thinkingOpen={thinkingOpen[message.id] ?? true}
              busy={busy}
              expandAllGroups={expandAllGroups}
              openProducts={openProducts}
              actions={actionsRef}
            />
          ))
        )}
      </div>
      <QuoteToolbar anchor={quoteAnchor} onQuote={handleQuote} onCopy={handleQuoteCopy} onDismiss={() => setQuoteAnchor(null)} />
      <div className={`scroll-fade-mask is-bottom${atBottom ? " is-hidden" : ""}`} aria-hidden />
      {!atBottom ? (
        <button type="button" className="jump-latest" title={tr("chat.jumpLatest")} onClick={jumpToLatest}>
          {tr("chat.jumpLatest")}
        </button>
      ) : null}
      <TopicRail scroller={() => scrollerRef.current} />
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  messageArea: { position: "relative", flex: 1, minHeight: 0, display: "flex" },
  // 会话内容整体再收窄几像素（用户 m04830）：右侧 padding 20→24px，让气泡/代码块与卷轴
  // 之间有更明显的呼吸感；卷轴绝对定位、不受影响，头部与输入框也不在列表内。
  // 右侧 24px 会被 TopicRail（卷轴）压住内容：用户 2026-11-14 反馈「会话内右侧内容被截断」。
  // 这里给卷轴留出安全区（34px），并禁止横向溢出（长 URL/长串由 word-break 处理）。
  messageList: {
    flex: 1,
    minWidth: 0,
    overflowY: "auto",
    // 隐藏横向溢出会把「比列宽」的内容直接切在屏幕外（用户反复反馈右侧截断）；
    // 这里保留横向滚动作为兜底：宁可出现一条细滚动条，也不让内容看不见。
    overflowX: "auto",
    padding: "12px 34px 12px 14px",
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  emptyHint: { color: BRAND.linenFaint, fontSize: 13, lineHeight: 1.8, paddingTop: 24 },
};
