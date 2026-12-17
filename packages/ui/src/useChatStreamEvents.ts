/**
 * 后端同步钩子（从 App 抽出，行为与原内联 effect 完全一致）。
 *
 * 两个钩子：
 *   · useBootstrapData —— 挂载时并行拉取启动状态/供应商/偏好/会话/工作区/标签/下载，
 *     并监听窗口 resize 同步最大化状态；
 *   · useChatStreamEvents —— 订阅 chat:stream:*（chunk/reasoning/tool_start/tool/progress/
 *     done/error/heartbeat）、perm:request、ask:user、loop:fallback、browser:tabs/downloads、
 *     memory:updated，按 payload.sessionId 路由进 per-session 消息缓存。
 *
 * 设计约束（重要）：
 *   1. 事件全部由 chatStreamState 的纯函数处理，这里只做接线，不解析业务；
 *   2. options 里的设置器来自 useState、metaFor/updateSessionMessages 来自 useCallback，
 *      引用在会话生命周期内稳定，因此内部 effect 仍以 [api] 为依赖 —— 与拆分前的
 *      内联 effect 相同，不会因父组件重渲染而重复订阅 / 丢事件；
 *   3. 每条订阅都有 unsubscriber，effect cleanup 全部注销（StrictMode 双挂载安全）。
 */
import * as React from "react";
import type {
  AgentSummary,
  AskUserRequest,
  BootStatus,
  DownloadItem,
  LoopsoarAPI,
  PermissionsState,
  Preferences,
  ProviderStatus,
  SessionMeta,
  TabState,
  WorkspaceRecord,
} from "./types.js";
import {
  applyChunk,
  applyLateChunk,
  applyDone,
  applyReasoning,
  applyToolResult,
  applyToolStart,
  parseDone,
  appendNotice,
  restoreMessages,
  shouldShowNotice,
  settleAbortedTools,
  type ChatMessage,
  type SessionStreamMeta,
} from "./chatStreamState.js";
import { nextId } from "./ids.js";
import { KERNEL_RESUME_WINDOW_LIMIT, resumeFromKernelWindow } from "./kernelReplayMerge.js";
import type { KernelWireEvent } from "./kernelStreamState.js";

/**
 * 拉一次内核事件窗口（重进续读的数据来源）。
 *
 * 为什么在恢复路径里单独拉一次：进行中的这一轮**还没落库**（`sessions.append` 要等本轮结束），
 * `chat.history` 里根本没有它；内核事件日志是唯一带正文的事实源。拉不到（旧壳层未登记、
 * 会话不存在、主进程日志已裁）就返回空数组，保持纯 chat:history 的行为，绝不清空已有消息。
 */
async function fetchKernelWindow(api: LoopsoarAPI, sessionId: string): Promise<KernelWireEvent[]> {
  try {
    const events = api.kernel?.events;
    if (typeof events !== "function") return [];
    const result = await events.call(api.kernel, {
      cursor: 0,
      sessionId,
      limit: KERNEL_RESUME_WINDOW_LIMIT,
    });
    return Array.isArray(result?.events) ? (result.events as KernelWireEvent[]) : [];
  } catch {
    return [];
  }
}

/** 最小 ref 形状（只要 current 可读写；避免依赖 React 版本里的 RefObject 命名差异）。 */
interface MutableRef<T> {
  current: T;
}

export interface BootstrapDataOptions {
  api: LoopsoarAPI | null;
  sessionIdRef: MutableRef<string>;
  lastSyncedUrlRef: MutableRef<string>;
  /** 按会话缓存的消息表：恢复历史时同步写入，避免切回时丢历史。 */
  sessionCacheRef: MutableRef<Map<string, ChatMessage[]>>;
  setBoot: (value: BootStatus | null) => void;
  setProvider: (value: ProviderStatus | null) => void;
  setAgents: (value: AgentSummary[]) => void;
  setMaximized: (value: boolean) => void;
  setPreferences: (value: Preferences | null) => void;
  setReasoningEffort: (value: string) => void;
  setSidebarWidth: (value: number) => void;
  setPermSummary: (value: PermissionsState | null) => void;
  setSessions: (value: SessionMeta[]) => void;
  setCurrentSession: (value: string | null) => void;
  setWorkspaces: (value: WorkspaceRecord[]) => void;
  setActiveWorkspaceId: (value: string | null) => void;
  setDownloads: (value: DownloadItem[]) => void;
  setTabs: (value: TabState[]) => void;
  setAddress: (value: string) => void;
  setCurrentUrl: (value: string) => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setNotice: (value: string) => void;
}

/** 挂载期数据同步：启动状态 + 偏好 + 会话/工作区/标签 + 最大化监听。 */
export function useBootstrapData(options: BootstrapDataOptions): void {
  const {
    api,
    sessionIdRef,
    lastSyncedUrlRef,
    sessionCacheRef,
    setBoot,
    setProvider,
    setAgents,
    setMaximized,
    setPreferences,
    setReasoningEffort,
    setSidebarWidth,
    setPermSummary,
    setSessions,
    setCurrentSession,
    setWorkspaces,
    setActiveWorkspaceId,
    setDownloads,
    setTabs,
    setAddress,
    setCurrentUrl,
    setMessages,
    setNotice,
  } = options;

  React.useEffect(() => {
    if (!api) {
      setNotice("未在 Electron shell 中运行（window.loopsoarAPI 不存在）");
      return;
    }
    void (async () => {
      const [bootResult, providerResult, agentsResult, stateResult, prefsResult] = await Promise.allSettled([
        api.runtime.status(),
        api.settings.getProvider(),
        api.agents.list(),
        api.window.state(),
        api.settings.getPreferences(),
      ]);
      if (prefsResult.status === "fulfilled") {
        const prefs = prefsResult.value.preferences;
        setPreferences(prefs);
        setReasoningEffort(prefs.reasoningEffort ?? "");
        if (prefs.sidebarWidth) {
          setSidebarWidth(prefs.sidebarWidth);
          // 原生视图宽度只由 App 的 effectiveSidebarWidth 单一来源下发：
          // 这里再按偏好直发会把「收起态/独立 Agent 窗口态」覆盖回偏好宽度（曾导致网页不铺满）。
        }
        // 恢复上次会话（设置 · 通用 · 恢复上次会话）
        if (prefs.restoreSession) {
          const history = await api.chat.history().catch(() => null);
          const session = history?.session ?? null;
          if (session?.sessionId) {
            sessionIdRef.current = session.sessionId;
            const restored = restoreMessages(session.messages, nextId);
            // 重进续读：history 里没有"进行中的这一轮"，从内核事件窗口把已生成的正文补回来。
            // 与历史在**同一拍**合并（不再等另一个 hook 异步重放）：否则两边各自 setMessages
            // 会互相覆盖，界面刷新一下又回到"只有呼吸灯"。
            const events = await fetchKernelWindow(api, session.sessionId);
            const merged = resumeFromKernelWindow(restored, events).messages;
            // 只在界面仍为空时恢复：避免异步历史把用户刚发出的消息覆盖掉（曾导致"回复消失"）
            setMessages((prev) => (prev.length === 0 ? merged : prev));
            // 缓存必须同步写：后续 chat:stream / kernel:push 的增量都经 updateSessionMessages
            // 读缓存再累加。续读钩子可能已先写入一部分，取更长的那份（两边都按文本去重，不会双份）。
            const cached = sessionCacheRef.current.get(session.sessionId) ?? [];
            sessionCacheRef.current.set(
              session.sessionId,
              cached.length > merged.length ? cached : merged,
            );
          }
        }
      }
      const permResult = await api.settings.getPermissions().catch(() => null);
      if (permResult) setPermSummary(permResult);
      const sessionResult = await api.chat.sessions().catch(() => null);
      if (sessionResult) {
        setSessions(sessionResult.sessions);
        setCurrentSession(sessionResult.currentId);
        // 没恢复历史（restoreSession=false 或历史为空）时，也必须采用 shell 的真实当前会话
        if (!sessionIdRef.current && sessionResult.currentId) {
          sessionIdRef.current = sessionResult.currentId;
        }
      }
      const workspaceResult = await api.workspace.list().catch(() => null);
      if (workspaceResult) {
        setWorkspaces(workspaceResult.workspaces);
        setActiveWorkspaceId(workspaceResult.activeId);
      }
      const dlResult = await api.browser.downloads().catch(() => null);
      if (dlResult) setDownloads(dlResult.downloads);
      const tabsResult = await api.browser.listTabs().catch(() => null);
      if (tabsResult) {
        setTabs(tabsResult.tabs);
        const active = tabsResult.tabs.find((tab) => tab.active);
        if (active?.url) {
          lastSyncedUrlRef.current = active.url;
          setAddress(active.url);
          setCurrentUrl(active.url);
        }
      }
      if (bootResult.status === "fulfilled") setBoot(bootResult.value);
      if (providerResult.status === "fulfilled") setProvider(providerResult.value);
      if (agentsResult.status === "fulfilled") setAgents(agentsResult.value.agents);
      if (stateResult.status === "fulfilled") setMaximized(stateResult.value.maximized);
    })();

    const syncMaximized = (): void => {
      void api.window
        .state()
        .then((s) => setMaximized(s.maximized))
        .catch(() => {});
    };
    window.addEventListener("resize", syncMaximized);
    // 主进程的一次性提示（例如文档转换失败）：与聊天提示共用同一条 notice 通道。
    const offNotice = api.on("ui:notice", (payload) => {
      const message = (payload as { message?: unknown } | null)?.message;
      if (typeof message === "string" && message.trim()) setNotice(message.trim().slice(0, 300));
    });

    return () => {
      window.removeEventListener("resize", syncMaximized);
      offNotice();
    };
    // options 内的设置器/ref 引用稳定，效果等价于拆分前的 [api] 依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
}

export interface ChatStreamEventOptions {
  api: LoopsoarAPI | null;
  sessionIdRef: MutableRef<string>;
  lastSyncedUrlRef: MutableRef<string>;
  tailSeqRef: MutableRef<number>;
  metaFor: (sessionId: string) => SessionStreamMeta;
  updateSessionMessages: (sessionId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
  setPermReq: (
    value: {
      requestId: string;
      sessionId?: string;
      toolName: string;
      target?: string;
      kind?: string;
      reason?: string;
      category?: string;
    } | null,
  ) => void;
  /** 请求被主进程结算（超时/取消/另一处已答）：从队列移除，不能只清当前弹窗。 */
  resolvePermRequest?: (requestId: string) => void;
  /**
   * 上下文占用上报（tool_loop 每轮 progress 事件）：used/cap 均为 token。
   * measured = 上游返回的 prompt_tokens（最权威）；estimated = 本地按字符类别估算。
   */
  setContextUsage?: (sessionId: string, used: number, cap: number, source: "measured" | "estimated") => void;
  setAskQueue: React.Dispatch<React.SetStateAction<AskUserRequest[]>>;
  setThinkingOpen: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  setDownloads: (value: DownloadItem[]) => void;
  setTabs: (value: TabState[]) => void;
  setAddress: (value: string) => void;
  setCurrentUrl: (value: string) => void;
  setBusy: (value: boolean) => void;
  setNotice: (value: string) => void;
  /** 待发指令注入回执（chat:steer:applied）：App 据此撤卡并把文案折进当轮时间线。 */
  onSteerApplied?: (sessionId: string, items: Array<{ id: string; text: string }>) => void;
  /** 某会话一轮收尾（done/error 结算后调用；后台会话也会调用，用于待发队列自动续发）。 */
  onStreamSettled?: (sessionId: string) => void;
}

/** 订阅后端事件并路由进 per-session 缓存；卸载时逐条退订。 */
export function useChatStreamEvents(options: ChatStreamEventOptions): void {
  const {
    api,
    sessionIdRef,
    lastSyncedUrlRef,
    tailSeqRef,
    metaFor,
    updateSessionMessages,
    setPermReq,
    resolvePermRequest,
    setContextUsage,
    setAskQueue,
    setThinkingOpen,
    setDownloads,
    setTabs,
    setAddress,
    setCurrentUrl,
    setBusy,
    setNotice,
    onSteerApplied,
    onStreamSettled,
  } = options;

  /** 下载状态缓存：只在状态跳变（progressing→completed/interrupted）时提示一次；首批只播种。 */
  const downloadStateRef = React.useRef<{ seeded: boolean; states: Map<string, string> }>({
    seeded: false,
    states: new Map(),
  });

  React.useEffect(() => {
    if (!api) return;

    /** 追加流式增量：text 累积 + tail 标记（触发逐单元渐入动画）。 */
    const upsertAssistant = (sessionId: string, delta: string): void => {
      const meta = metaFor(sessionId);
      if (meta.firstTokenAt === 0) meta.firstTokenAt = Date.now();
      tailSeqRef.current += 1;
      const tailSeq = tailSeqRef.current;
      const id = meta.activeId;
      if (!id) {
        // 迟到增量（done 之后才到）：并回最后一条助手消息，绝不新建气泡 ——
        // 否则正文会被劈成“前半缺尾 + 后半寥寥几字”，只有重启 App 才恢复。
        updateSessionMessages(sessionId, (prev) => applyLateChunk(prev, delta, { tailSeq, fallbackId: nextId("a") }));
        return;
      }
      updateSessionMessages(sessionId, (prev) => applyChunk(prev, id, delta, { tailSeq }));
    };

    /**
     * 旁注：一行细提示（器魂判断/工具面变化/图片跳过…），不进气泡、不带头像。
     * 连续同文会被合并（见 appendNotice），避免同一句话在时间线上刷屏。
     */
    const pushNotice = (sessionId: string, text: string, hint?: string): void => {
      updateSessionMessages(sessionId, (prev) =>
        appendNotice(prev, { id: nextId("system"), text, ...(hint ? { hint } : {}) }),
      );
    };

    const unsubscribers = [
      api.on("chat:stream:chunk", (payload) => {
        const p = payload as { content?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        if (typeof p.content === "string" && p.content.length > 0) upsertAssistant(sid, p.content);
      }),
      api.on("chat:stream:reasoning", (payload) => {
        const p = payload as { content?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        const reasoningDelta = typeof p.content === "string" ? p.content : "";
        if (reasoningDelta.length === 0) return;
        const meta = metaFor(sid);
        if (meta.firstTokenAt === 0) meta.firstTokenAt = Date.now();
        const at = meta.activeId;
        if (at) updateSessionMessages(sid, (prev) => applyReasoning(prev, at, reasoningDelta));
      }),
      api.on("chat:compacted", (payload) => {
        const p = payload as { sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid || sid !== sessionIdRef.current) return;
        // 上下文压缩会替换会话消息（旧消息折叠为摘要）：重新拉取当前会话，
        // 否则界面仍显示已不存在的原文，继续对话时上下文与 UI 不一致。
        void api.chat
          .history()
          .then((history) => {
            if (!history?.session) return;
            const restored = restoreMessages(history.session.messages, nextId);
            updateSessionMessages(sid, () => restored);
          })
          .catch(() => {});
      }),
      api.on("chat:stream:tool_start", (payload) => {
        const p = payload as { content?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        const raw = String(p.content ?? "");
        const at = metaFor(sid).activeId;
        if (at) updateSessionMessages(sid, (prev) => applyToolStart(prev, at, raw));
      }),
      api.on("chat:stream:tool", (payload) => {
        const p = payload as { content?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        const raw = String(p.content ?? "");
        const at = metaFor(sid).activeId;
        if (!at) return;
        updateSessionMessages(sid, (prev) => applyToolResult(prev, at, raw, nextId("tool")));
      }),
      api.on("chat:stream:progress", (payload) => {
        const p = payload as { content?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        const raw = String(p.content ?? "");
        let parsed: {
          note?: string;
          compressed?: boolean;
          soul?: { quiet?: unknown };
          soulExplain?: string;
          /** 器魂建议（结构化）：旁注只显示条数，条目进悬停。 */
          advice?: { text?: unknown }[];
          dropped?: number;
          beforeChars?: number;
          afterChars?: number;
          context?: { used?: unknown; cap?: unknown; source?: unknown };
        } = {};
        try {
          parsed = JSON.parse(raw) as typeof parsed;
        } catch {
          parsed = { note: raw };
        }
        // 上下文进度：先更新占用再处理文案（压缩提示 / 普通播报都不影响进度环）。
        const context = parsed.context;
        if (
          context &&
          typeof context.used === "number" &&
          context.used >= 0 &&
          typeof context.cap === "number" &&
          context.cap > 0
        ) {
          setContextUsage?.(
            sid,
            Math.round(context.used),
            Math.round(context.cap),
            context.source === "measured" ? "measured" : "estimated",
          );
        }
        if (parsed.compressed) {
          const note = parsed.note ?? `已自动压缩 ${parsed.dropped ?? 0} 条早期消息`;
          const at = metaFor(sid).activeId;
          if (!at) return;
          updateSessionMessages(sid, (prev) => {
            return prev.map((m) =>
              m.id === at
                ? {
                    ...m,
                    compressNote: note,
                    ...(typeof parsed.beforeChars === "number" && typeof parsed.afterChars === "number"
                      ? {
                          compressStats: {
                            dropped: parsed.dropped ?? 0,
                            beforeChars: parsed.beforeChars,
                            afterChars: parsed.afterChars,
                          },
                        }
                      : {}),
                  }
                : m,
            );
          });
          return;
        }
        if (shouldShowNotice(parsed)) {
          // 器魂把完整判断放在 soulExplain（审计文本）；旁注只留短标签，完整内容进悬停。
          // 建议同理：行上只说"有 N 条"，具体建议进悬停——它们本来就**可以忽略**，
          // 摆成正文反而会让人以为要处理。
          const hint =
            typeof parsed.soulExplain === "string"
              ? parsed.soulExplain
              : Array.isArray(parsed.advice) && parsed.advice.length > 0
                ? parsed.advice.map((item) => (typeof item?.text === "string" ? item.text : "")).filter(Boolean).join("\n")
                : undefined;
          pushNotice(sid, String(parsed.note), hint);
        }
      }),
      api.on("chat:stream:heartbeat", () => {}),
      // 待发指令注入回执：主进程在轮次边界真正注入后才会发这个事件（旧 shell 未登记事件时降级不订阅）
      ((): () => void => {
        try {
          return api.on("chat:steer:applied", (payload) => {
            const p = payload as { sessionId?: string; items?: unknown };
            const sid = p.sessionId ?? sessionIdRef.current;
            const rawItems = Array.isArray(p.items) ? p.items : [];
            const items = rawItems.filter(
              (item): item is { id: string; text: string } =>
                Boolean(item) &&
                typeof (item as { id?: unknown }).id === "string" &&
                typeof (item as { text?: unknown }).text === "string",
            );
            if (sid && items.length > 0) onSteerApplied?.(sid, items);
          });
        } catch {
          return () => {};
        }
      })(),
      api.on("perm:request", (payload) => {
        const req = payload as {
          requestId?: string;
          toolName?: string;
          target?: string;
          sessionId?: string;
          kind?: string;
          reason?: string;
          category?: string;
        };
        if (req?.requestId) {
          setPermReq({
            requestId: req.requestId,
            ...(req.sessionId ? { sessionId: req.sessionId } : {}),
            toolName: req.toolName ?? "工具",
            target: req.target,
            kind: req.kind,
            reason: req.reason,
            category: req.category,
          });
        }
      }),
      ((): () => void => {
        try {
          return api.on("perm:resolved", (payload) => {
            const requestId = (payload as { requestId?: unknown } | null)?.requestId;
            if (typeof requestId !== "string" || !requestId) return;
            resolvePermRequest?.(requestId);
          });
        } catch {
          return () => {};
        }
      })(),
      // 新增事件用 try/catch 包裹：旧 shell 的 preload 白名单未登记时会抛错，降级为不订阅
      ((): () => void => {
        try {
          return api.on("ask:user", (payload) => {
            const req = payload as Partial<AskUserRequest> | null;
            if (!req || typeof req.requestId !== "string" || typeof req.question !== "string") return;
            const request: AskUserRequest = {
              requestId: req.requestId,
              question: req.question,
              ...(Array.isArray(req.options) ? { options: req.options.filter((item): item is string => typeof item === "string") } : {}),
              ...(typeof req.allowFreeText === "boolean" ? { allowFreeText: req.allowFreeText } : {}),
              ...(typeof req.sessionId === "string" && req.sessionId ? { sessionId: req.sessionId } : {}),
              ...(req.kind === "sensitive" ? { kind: "sensitive" as const } : {}),
              ...(typeof req.title === "string" && req.title ? { title: req.title } : {}),
              ...(Array.isArray(req.detail)
                ? {
                    detail: req.detail
                      .filter((row): row is { label: string; value: string } => {
                        return !!row && typeof row.label === "string" && typeof row.value === "string";
                      })
                      .slice(0, 8),
                  }
                : {}),
              ...(typeof req.expiresAt === "number" && Number.isFinite(req.expiresAt) ? { expiresAt: req.expiresAt } : {}),
            };
            // 去重入队：同一 requestId 重复推送不弹两个窗
            setAskQueue((prev) => (prev.some((item) => item.requestId === request.requestId) ? prev : [...prev, request]));
          });
        } catch {
          return () => {};
        }
      })(),
      ((): () => void => {
        try {
          return api.on("ask:resolved", (payload) => {
            const requestId = (payload as { requestId?: unknown } | null)?.requestId;
            if (typeof requestId !== "string" || !requestId) return;
            setAskQueue((prev) => prev.filter((item) => item.requestId !== requestId));
          });
        } catch {
          return () => {};
        }
      })(),
      ((): () => void => {
        try {
          return api.on("loop:fallback", (payload) => {
            const info = payload as { reason?: string };
            // ADR-0010：安全回退必须可见（自定义 loop 跑挂 → 同一 ctx 回退 builtin）
            setNotice(`Agent-Loop 已回退到内置 loop：${info?.reason ?? "原因未知"}`);
          });
        } catch {
          return () => {};
        }
      })(),
      api.on("browser:downloads", (payload) => {
        const p = payload as { downloads?: DownloadItem[] };
        if (!Array.isArray(p.downloads)) return;
        setDownloads(p.downloads);
        const cache = downloadStateRef.current;
        for (const item of p.downloads) {
          const previous = cache.states.get(item.id);
          cache.states.set(item.id, item.state);
          if (!cache.seeded || previous === item.state) continue;
          if (item.state === "completed") setNotice(`下载完成：${item.filename}（已保存到 ${item.savePath}）`);
          else if (item.state === "interrupted") setNotice(`下载中断：${item.filename}`);
        }
        cache.seeded = true;
      }),
      // 渲染器崩溃自愈后主进程补推：当前会话仍有流在跑 → 恢复 busy，防止再发第二条流。
      ((): () => void => {
        try {
          return api.on("chat:running", (payload) => {
            const list = (payload as { sessionIds?: string[] } | null)?.sessionIds;
            const sid = sessionIdRef.current;
            // 只提升，不降级。
            //
            // 这条通道是「渲染器重载后补推」的恢复信号，快照可能比当前真实状态旧半拍：
            // 一旦拿它把 busy 置回 false，界面就会出现「正在输出…69s」但按钮变回发送、
            // 停止键点了没反应（用户实际遇到的就是这个）。收尾只由 done/error 负责。
            if (Array.isArray(list) && sid && list.includes(sid)) setBusy(true);
          });
        } catch {
          return () => {};
        }
      })(),
      api.on("browser:tabs", (payload) => {
        const p = payload as { tabs?: TabState[] };
        if (!Array.isArray(p.tabs)) return;
        setTabs(p.tabs);
        // 地址栏与活动网页强绑定：用户点链接 / AI 导航 / 页面重定向 / 切标签都走这里。
        const active = p.tabs.find((tab) => tab.active);
        // 会话即"文件夹"：切到没有网页的会话时，地址栏/当前页面必须一起清空，不能残留上一个会话的 URL
        const nextUrl = active?.url ?? "";
        if (nextUrl !== lastSyncedUrlRef.current) {
          lastSyncedUrlRef.current = nextUrl;
          setAddress(nextUrl);
          setCurrentUrl(nextUrl);
        }
      }),
      api.on("memory:updated", () => {
        /* 记忆条目在设置面板中查看；主界面保持安静 */
      }),
      api.on("chat:stream:done", (payload) => {
        const p = payload as { content?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        const meta = metaFor(sid);
        const info = parseDone(p.content);
        // abort 也可能是其它入口触发的（本窗口没点停止）：同样按「已停止」收尾，
        // 不显示「已中断（aborted）：外部中止信号触发…」这种机器文案。
        const wasStopping = meta.stopping || info.interrupted?.status === "aborted";
        // 用户主动停止：中断横幅统一显示 stopped/用户已停止（与 error 停止分支一致）
        const settledInfo =
          wasStopping && info.interrupted
            ? { ...info, interrupted: { status: "stopped", reason: "用户已停止" } }
            : info;
        let finishedId: string | null = null;
        updateSessionMessages(sid, (prev) => {
          const streaming = prev.find((m) => m.status === "streaming");
          finishedId = streaming?.id ?? null;
          if (streaming?.timeline?.length && api) {
            void api.chat.saveTimeline({ sessionId: sid, timeline: streaming.timeline }).catch(() => {});
          }
          return applyDone(prev, settledInfo, { startedAt: meta.startedAt, firstTokenAt: meta.firstTokenAt });
        });
        meta.busy = false;
        meta.stopping = false;
        meta.activeId = null;
        meta.startedAt = 0;
        meta.firstTokenAt = 0;
        onStreamSettled?.(sid);
        if (sid !== sessionIdRef.current) return; // 后台会话收尾：缓存里已是完成态，切回时展示
        const params = new URLSearchParams(location.search);
        if (finishedId && params.get("expandTimeline") !== "1") {
          setThinkingOpen((prev) => ({ ...prev, [finishedId as string]: false }));
        }
        const scrollTarget = params.get("scrollTo");
        if (params.get("scrollTimeline") === "1" || scrollTarget) {
          setTimeout(() => {
            const selector = scrollTarget === "plan"
              ? ".chat-scroll .plan-card"
              : scrollTarget === "todo"
                ? ".chat-scroll .todo-announce"
                : scrollTarget === "product"
                  ? ".chat-scroll .product-panel"
                  : scrollTarget === "diff"
                    ? ".chat-scroll .think-diff-block"
                    : scrollTarget === "user"
                      ? ".chat-scroll .msg-row[data-rail-role='user']"
                      : ".chat-scroll .think-card";
            const nodes = document.querySelectorAll(selector);
            const last = nodes[nodes.length - 1] as HTMLElement | undefined;
            last?.scrollIntoView({ block: "center" });
          }, 500);
        }
        setBusy(false);
        // 错误/中断原因已经在会话消息里完整展示（红字/中断标记），这里不再重复弹底部提示挡住内容
        // （用户：「会话内都有说明了，这个提示也挡信息了」）。
        // 正常完成也不弹「完成」：消息本身已经落定，额外提示只会打断阅读。
        if (wasStopping) setNotice("已停止");
      }),
      api.on("chat:stream:error", (payload) => {
        const p = payload as { content?: string; message?: string; sessionId?: string };
        const sid = p.sessionId ?? sessionIdRef.current;
        if (!sid) return;
        const meta = metaFor(sid);
        const text = p.message ?? p.content ?? "未知错误";
        if (meta.stopping) {
          // 用户主动停止：abort 会以 error 形式冒泡，这里统一收束为「已停止」，不显示红色报错
          updateSessionMessages(sid, (prev) =>
            prev.map((m) =>
              m.status === "streaming"
                ? {
                    ...m,
                    status: "done",
                    tail: undefined,
                    interrupted: { status: "stopped", reason: "用户已停止" },
                    timeline: settleAbortedTools(m.timeline),
                  }
                : m,
            ),
          );
          meta.busy = false;
          meta.stopping = false;
          meta.activeId = null;
          meta.startedAt = 0;
          meta.firstTokenAt = 0;
          onStreamSettled?.(sid);
          if (sid === sessionIdRef.current) {
            setBusy(false);
            setNotice("已停止");
          }
          return;
        }
        meta.busy = false;
        meta.activeId = null;
        meta.startedAt = 0;
        meta.firstTokenAt = 0;
        onStreamSettled?.(sid);
        if (sid === sessionIdRef.current) {
          setBusy(false);
          // 与 done 路径一致：失败原因已在消息气泡里展示，不再重复弹底部提示。
        }
        updateSessionMessages(sid, (prev) => {
          if (prev.some((m) => m.status === "streaming")) {
            return prev.map((m) => (m.status === "streaming" ? { ...m, status: "error", tail: undefined, errorText: text } : m));
          }
          return [
            ...prev,
            { id: nextId("assistant"), role: "assistant" as const, text: "", status: "error" as const, errorText: text, createdAt: Date.now() },
          ];
        });
      }),
    ];

    return () => {
      for (const unsub of unsubscribers) unsub();
    };
    // options 内的设置器/ref 引用稳定，效果等价于拆分前的 [api] 依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
}
