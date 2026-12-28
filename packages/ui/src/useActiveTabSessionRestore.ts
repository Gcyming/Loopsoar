import * as React from "react";
import { inputDraftKey, resolveActiveTabSession, tabInputDraftKey } from "./tabSessionState.js";
import { restoreMessages, type ChatMessage, type SessionStreamMeta } from "./chatStreamState.js";
import type { PendingSteer } from "./steerQueue.js";
import type { LoopsoarAPI, TabState } from "./types.js";

/**
 * 活动标签 → 聊天会话的唯一恢复入口。
 *
 * 标签持久化了 sessionId；点击标签时优先用内存缓存，重启后缓存为空则向主进程恢复历史。
 * 所有异步结果都用 activeTabIdRef 校验，快速连续切换时旧请求不会把界面拉回已经离开的标签。
 */
export function useActiveTabSessionRestore(options: {
  activeTabId: string | null;
  tabsRef: React.RefObject<TabState[]>;
  activeTabIdRef: React.RefObject<string | null>;
  api: LoopsoarAPI | null;
  sessionIdRef: React.MutableRefObject<string>;
  pickedSessionRef: React.MutableRefObject<boolean>;
  sessionCacheRef: React.MutableRefObject<Map<string, ChatMessage[]>>;
  metaFor: (sessionId: string) => SessionStreamMeta;
  readPending: (sessionId: string) => PendingSteer[];
  writeSessionMessages: (sessionId: string, next: ChatMessage[]) => void;
  nextId: (prefix: string) => string;
  setCurrentSession: React.Dispatch<React.SetStateAction<string | null>>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setPendingSteers: React.Dispatch<React.SetStateAction<PendingSteer[]>>;
  setBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  inputRef: React.MutableRefObject<string>;
  draftRef: React.MutableRefObject<Map<string, string>>;
  skipDraftPersistRef?: React.MutableRefObject<string | null>;
}): void {
  const {
    activeTabId,
    tabsRef,
    activeTabIdRef,
    api,
    sessionIdRef,
    pickedSessionRef,
    sessionCacheRef,
    metaFor,
    readPending,
    writeSessionMessages,
    nextId,
    setCurrentSession,
    setMessages,
    setPendingSteers,
    setBusy,
    setInput,
    inputRef,
    draftRef,
    skipDraftPersistRef,
  } = options;
  const lastActiveTabIdRef = React.useRef<string | null>(activeTabId);

  React.useEffect(() => {
    if (!activeTabId) return;
    const tab = tabsRef.current.find((item) => item.id === activeTabId) ?? null;
    const resolved = resolveActiveTabSession(tab);
    if (resolved.kind === "unknown") return;
    const previousTabId = lastActiveTabIdRef.current;
    const previousSessionId = sessionIdRef.current;
    lastActiveTabIdRef.current = activeTabId;
    const sameSession = resolved.kind === "session" && previousSessionId === resolved.sessionId;
    const sameDraft = resolved.kind === "draft" && previousSessionId === "" && previousTabId === activeTabId;
    if (sameSession || sameDraft) return;
    // 切标签前先保存旧对话草稿；已有会话按 sessionId、未建会话的标签按 tabId 隔离。
    const previousDraftKey = inputDraftKey(previousSessionId, previousTabId);
    const alreadyPersisted =
      previousTabId !== null && skipDraftPersistRef !== undefined && skipDraftPersistRef.current === previousTabId;
    if (alreadyPersisted) skipDraftPersistRef!.current = null;
    else if (previousDraftKey) draftRef.current.set(previousDraftKey, inputRef.current);
    if (resolved.kind === "draft") {
      pickedSessionRef.current = false;
      sessionIdRef.current = "";
      setCurrentSession(null);
      setMessages([]);
      setPendingSteers([]);
      setBusy(false);
      setInput(draftRef.current.get(tabInputDraftKey(activeTabId)) ?? "");
      return;
    }
    const sessionId = resolved.sessionId;
    pickedSessionRef.current = true;
    const applySession = (messages: ChatMessage[]): void => {
      sessionIdRef.current = sessionId;
      setCurrentSession(sessionId);
      setMessages(messages);
      setPendingSteers(readPending(sessionId));
      setBusy(metaFor(sessionId).busy);
      setInput(draftRef.current.get(sessionId) ?? "");
    };
    const cached = sessionCacheRef.current.get(sessionId);
    if (cached) {
      applySession(cached);
      // 缓存让界面立即可切；主进程的 currentId 仍必须跟上，否则 /compact 等省略 sessionId 的调用会落到旧会话。
      if (api) void api.chat.switchSession({ sessionId }).catch(() => undefined);
      return;
    }
    if (!api) return;
    void api.chat.switchSession({ sessionId }).then((result) => {
      if (!result.ok || activeTabIdRef.current !== activeTabId) return;
      const messages = restoreMessages(result.session?.messages ?? [], nextId);
      writeSessionMessages(sessionId, messages);
      applySession(messages);
    }).catch(() => undefined);
  }, [
    activeTabId,
    activeTabIdRef,
    api,
    metaFor,
    nextId,
    pickedSessionRef,
    readPending,
    sessionCacheRef,
    sessionIdRef,
    setBusy,
    setCurrentSession,
    setInput,
    setMessages,
    setPendingSteers,
    tabsRef,
    writeSessionMessages,
    inputRef,
    draftRef,
    skipDraftPersistRef,
  ]);
}
