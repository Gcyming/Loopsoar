/**
 * 组装层：配对 → http/双 WS/apis → 页面路由 + 侧边栏 + 引擎切换。
 *
 * 导航模型（0.6.0）：
 *   · 底部 tab 彻底没有；一级页之间的切换走侧边栏（聊天/浏览器/终端/文件），
 *     高频入口（终端、新建会话）在顶栏右侧。
 *   · 设置是**两级**：列表（SETTINGS_SECTIONS）→ 详情。详情页顶栏出现 ← 返回。
 *   · 模型与供应商是**独立页**，与设置并列：输入框 chip → 模型列表 → 模型设置（三级）。
 *   · 所有页面切换带进入动画（.page-enter），返回走同一个动画的反向时长。
 *
 * 两条 WS：
 *   /ws          内核事件流；/ws/terminal 终端 PTY。
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createApprovalApi } from "./api/approvalApi.js";
import { createAskApi } from "./api/askApi.js";
import { createBrowseApi } from "./api/browseApi.js";
import { createChatApi, steerReasonText } from "./api/chatApi.js";
import { createFsApi } from "./api/fsApi.js";
import { createHostHttp } from "./api/http.js";
import { createKernelApi } from "./api/kernelApi.js";
import { createModelsApi } from "./api/modelsApi.js";
import { createHeadersApi } from "./api/headersApi.js";
import { createMcpApi } from "./api/mcpApi.js";
import { createMemoryApi } from "./api/memoryApi.js";
import { createContentApi } from "./api/contentApi.js";
import { pickFiles } from "./native/filePicker.js";
import { hasSwipeSurface, judgeSwipe, swipeAction } from "./state/swipe.js";
import { createPairApi } from "./api/pairApi.js";
import { createRuntimesApi } from "./api/runtimesApi.js";
import { createSessionsApi } from "./api/sessionsApi.js";
import { createSchedulesApi } from "./api/schedulesApi.js";
import { createSessionOpsApi } from "./api/sessionOpsApi.js";
import { createSettingsApi } from "./api/settingsApi.js";
import { createTodosApi } from "./api/todosApi.js";
import { createToolsApi } from "./api/toolsApi.js";
import { createWorkspacesApi } from "./api/workspacesApi.js";
import type { WorkspaceSummary } from "./api/workspacesApi.js";
import type { HostServerFrame, ShellAvailability, TerminalServerFrame } from "./api/types.js";
import { AppShell } from "./components/AppShell.js";
import type { AppTab } from "./components/AppShell.js";
import type { ComposerEngine, ComposerMenuItem } from "./components/Composer.js";
import { SessionDrawer } from "./components/SessionDrawer.js"; import { SourceSheet } from "./components/SourceSheet.js"; import { DesktopChatSheet } from "./components/DesktopChatSheet.js";
import { createDesktopSessionsApi, loadConnections, removeConnection, upsertConnection, type DesktopConnection } from "./desktop/connection.js";
import { useDesktopSource, useDesktopWorkspaceSync } from "./hooks/useDesktopSource.js";
import { useApprovals } from "./hooks/useApprovals.js";
import { useAsk } from "./hooks/useAsk.js";
import { useHealth } from "./hooks/useHealth.js";
import { useHostSocket } from "./hooks/useHostSocket.js";
import { useKernelSession } from "./hooks/useKernelSession.js";
import { useSettings } from "./hooks/useSettings.js";
import { useTodos } from "./hooks/useTodos.js";
import { pickFolder } from "./native/folderPicker.js";
import { BrowserPage } from "./pages/BrowserPage.js";
import { PageAttachDialog } from "./components/PageAttachDialog.js";
import { createBrowserDataApi } from "./api/browserDataApi.js";
import { createLoopApi } from "./api/loopApi.js";
import { ChatPage } from "./pages/ChatPage.js";
import type { LastUserTurn } from "./pages/ChatPage.js";
import { FsPage } from "./pages/FsPage.js";
import { ModelPage } from "./pages/ModelPage.js";
import { PairPage } from "./pages/PairPage.js";
import { SettingsDetail } from "./pages/SettingsDetail.js";
import { ProviderFormPage } from "./pages/ProviderFormPage.js";
import { ModelSheet } from "./components/ModelSheet.js";
import { effortLabel, normalizeEffort } from "./state/thinking.js";
import { SettingsPage } from "./pages/SettingsPage.js";
import { TerminalPage } from "./pages/TerminalPage.js";
import {
  applyPairingEvent,
  createBrowserTokenStore,
  initialPairingState,
  parseBootstrapToken,
  resolveBootstrapToken,
} from "./state/pairing.js";
import {
  applySessionStoreEvent,
  createSessionStoreState,
  toSessionView,
  toSessionViews,
} from "./state/sessionStore.js";
import { sectionOf, type SettingsSectionId } from "./state/settingsSections.js";

const ACTIVE_SESSION_KEY = "loopsoar.mobile.activeSession";
const WORKSPACE_KEY = "loopsoar.mobile.workspace";
const BROWSER_MODE_KEY = "loopsoar.mobile.browserMode";
const BROWSER_URL_KEY = "loopsoar.mobile.browserUrl";
/**
 * 推理等级。空串 = 不思考（不传 reasoningEffort，用厂商默认）。
 *
 * 为什么存在本地而不进设置：它是"这一段时间想让它想多深"的临时偏好，
 * 换个模型往往就要换档位；写进设置会让两台设备/两次启动之间互相打架。
 */
const EFFORT_KEY = "loopsoar.mobile.reasoningEffort";

function readStored(key: string): string | null {
  try {
    const value = window.localStorage.getItem(key);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式不可写：只影响刷新恢复
  }
}

export function App() {
  const bootstrapTokenRef = useRef<string | null>(parseBootstrapToken(window.location.hash));
  const tokenStoreRef = useRef(createBrowserTokenStore(window.localStorage));
  const [pairing, dispatchPairing] = useReducer(applyPairingEvent, undefined, () =>
    initialPairingState(resolveBootstrapToken(window.location.hash, tokenStoreRef.current.get())),
  );
  const [session, dispatchSession] = useReducer(applySessionStoreEvent, undefined, () =>
    createSessionStoreState({ activeId: readStored(ACTIVE_SESSION_KEY) }),
  );

  /* ── 路由 ──────────────────────────────────────────────────────────────
   * 一级页：chat / browser / terminal / files / settings / model
   * 二级页：settings 的某个分区、model 的「模型设置」
   * 用一个栈表示，返回键统一 pop。栈只存"页面 + 参数"，不存页面状态（各页面自己保状态）。
   */
  const [stack, setStack] = useState<AppTab[]>(["chat"]);
  const tab = stack[stack.length - 1] ?? "chat";
  const [settingsSection, setSettingsSection] = useState<Exclude<SettingsSectionId, "model"> | null>(null);
  /**
   * 模型页的三种形态：
   *   null            → 供应商列表（默认）
   *   { kind: "edit" } → 供应商编辑页（新建或修改某一家）
   * 模型能力不再单独开页：它就在供应商编辑页的模型列表里展开——
   * 因为"能力"属于某个供应商下的某个模型，拆成两个页面只会来回跳。
   */
  const [providerEdit, setProviderEdit] = useState<{ id: string | null } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastUserTurn, setLastUserTurn] = useState<LastUserTurn | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [runtimes, setRuntimes] = useState<ShellAvailability[]>([]);
  const [runtimesLoading, setRuntimesLoading] = useState(false);
  const [runtimesError, setRuntimesError] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [activeWorkspace, setActiveWorkspace] = useState<string>(readStored(WORKSPACE_KEY) ?? "default");
  const [engine, setEngine] = useState<ComposerEngine>("agent");
  // 默认"传统"工具条：胶囊态省下的 44px 不值得让用户找不到后退键（见 BrowserToolbar 注释）。
  const [browserMode, setBrowserMode] = useState<"normal" | "capsule">(
    (readStored(BROWSER_MODE_KEY) as "normal" | "capsule" | null) ?? "normal",
  );
  const [browserUrl, setBrowserUrl] = useState<string | null>(readStored(BROWSER_URL_KEY));
  const [effort, setEffort] = useState<string>(readStored(EFFORT_KEY) ?? "");
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [browserJs, setBrowserJs] = useState(true);
  const [browserNoThirdParty, setBrowserNoThirdParty] = useState(false);
  const pendingPageRef = useRef<{ url: string; title: string; text: string } | null>(null);

  /**
   * 启动引导：把令牌从「hash / 原生桥 / localStorage」三处任意一处读出来并落库。
   *
   * 为什么要三处：WebView 的行为比浏览器随意——有时 hash 在文档加载完之后才应用，
   * 有时恢复页面时 hash 已经没了。只认 hash 会让新装用户直接掉进配对页。
   * 读到之后立刻把 hash 抹掉（令牌不该留在地址栏/历史里），后续刷新走 localStorage 或桥。
   */
  useEffect(() => {
    const absorb = (): void => {
      const fromHash = parseBootstrapToken(window.location.hash);
      const token = resolveBootstrapToken(window.location.hash, tokenStoreRef.current.get());
      if (token) tokenStoreRef.current.set(token);
      if (fromHash) {
        try {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
        } catch {
          // WebView 可能不允许 replaceState：hash 残留无害
        }
      }
      dispatchPairing({ kind: "restore", token });
    };
    absorb();
    // fragment 晚到 / 原生壳再次注入 hash 时，重新吸收一次（否则页面已经渲染成配对页）。
    window.addEventListener("hashchange", absorb);
    return () => window.removeEventListener("hashchange", absorb);
  }, []);

  /**
   * 全局左右滑：左滑→浏览器，右滑→Agent（已在 Agent 再右滑→拉出列表）。
   *
   * 为什么挂在 document 上而不是某一层 div：
   * 之前挂在滑轨上，手指落在聊天流/消息气泡里时事件根本不冒到那一层，
   * 于是"在屏幕中心左右滑毫无动静"。挂到 document 之后，屏幕任何位置都算数，
   * 只把**输入框、iframe、弹窗、抽屉内部**排除掉——那些地方横向拖动另有含义。
   *
   * 阈值 56px 且要求横向位移大于纵向 1.4 倍：避免竖向滚动被误判成切页。
   * 内层 scrollLeft > 0 时放行，让"横向滚动的内容"优先。
   */
  useEffect(() => {
    const start = { x: 0, y: 0, active: false, pointerId: -1, at: 0, maxAbsDy: 0 };

    /**
     * 起手：只接受**触摸**，且必须在标记了 data-swipe-ok 的区域里。
     *
     * 鼠标/触控笔不算：PC 与会话内嵌浏览器里拖选文字、拖动画布都会被误判成切页。
     */
    const onDown = (event: PointerEvent) => {
      start.active = false;
      if (event.pointerType === "mouse") return;
      const target = event.target as Element | null;
      if (!hasSwipeSurface(target)) return;
      start.pointerId = event.pointerId;
      start.x = event.clientX;
      start.y = event.clientY;
      start.at = Date.now();
      start.maxAbsDy = 0;
      start.active = true;
    };

    /**
     * 移动中采样纵向最大偏移。
     *
     * 这是"斜拖不误判"的关键：只看起止两点的话，用户先竖向滚 200px 再斜着甩出去，
     * 起止位移看起来就是一次完美横滑。采样到过程中纵向跑过 200px 就能否决。
     */
    const onMove = (event: PointerEvent) => {
      if (!start.active || event.pointerId !== start.pointerId) return;
      const dy = Math.abs(event.clientY - start.y);
      if (dy > start.maxAbsDy) start.maxAbsDy = dy;
      // 已经明确在纵向滚动 → 立刻放弃，不等松手
      if (start.maxAbsDy > 26 && start.maxAbsDy > Math.abs(event.clientX - start.x)) start.active = false;
    };

    const onUp = (event: PointerEvent) => {
      if (!start.active || event.pointerId !== start.pointerId) return;
      start.active = false;
      const action = swipeAction(
        judgeSwipe({
          dx: event.clientX - start.x,
          dy: event.clientY - start.y,
          durationMs: Date.now() - start.at,
          maxAbsDy: start.maxAbsDy,
        }),
        engine,
      );
      if (action === "to-browser") {
        setEngine("browser");
        setStack((prev) => (prev[prev.length - 1] === "browser" ? prev : [...prev.slice(0, -1), "browser"]));
      } else if (action === "to-agent") {
        setEngine("agent");
        setStack((prev) => (prev[prev.length - 1] === "chat" ? prev : [...prev.slice(0, -1), "chat"]));
      } else if (action === "open-drawer") {
        setDrawerOpen(true);
      }
    };

    const onCancel = () => {
      start.active = false;
    };

    document.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerup", onUp, { passive: true });
    document.addEventListener("pointercancel", onCancel, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onCancel);
    };
  }, [engine]);

  const handleUnauthorized = useCallback(() => {
    tokenStoreRef.current.set(null);
    dispatchPairing({ kind: "logout" });
  }, []);

  const http = useMemo(
    () =>
      createHostHttp({
        baseUrl: "",
        getToken: () => tokenStoreRef.current.get(),
        onUnauthorized: handleUnauthorized,
      }),
    [handleUnauthorized],
  );

  const wsUrl = useMemo(() => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return protocol + "//" + window.location.host;
  }, []);

  const pairApi = useMemo(() => createPairApi(http), [http]);
  const sessionsApi = useMemo(() => createSessionsApi(http), [http]);
  const schedulesApi = useMemo(() => createSchedulesApi(http), [http]);
  const sessionOpsApi = useMemo(() => createSessionOpsApi(http), [http]);
  /** 回滚/分叉后强制重拉投影（历史被改写，缓存作废）。 */
  const [kernelReloadToken, setKernelReloadToken] = useState(0);
  /** 内容导入进行中（按钮禁用态）。 */
  const [importing, setImporting] = useState(false);

  /** 回滚后放回输入框的原文（ChatPage 消费后清空）。 */
  const [prefill, setPrefill] = useState<string | null>(null);
  /** 附件标记：追加到草稿（与 prefill 的"替换"语义区分开）。 */
  const [appendText, setAppendText] = useState<string | null>(null);
  const chatApi = useMemo(() => createChatApi(http), [http]);
  const kernelApi = useMemo(() => createKernelApi(http), [http]);
  const approvalApi = useMemo(() => createApprovalApi(http), [http]);
  const runtimesApi = useMemo(() => createRuntimesApi(http), [http]);
  const settingsApi = useMemo(() => createSettingsApi(http), [http]);
  // 浏览器数据（收藏/历史/下载/主页）持久化在宿主，见 browserStore.ts。
  const browserDataApi = useMemo(() => createBrowserDataApi(http), [http]);
  // 执行循环（声明式 loop + 完全自定义阶段），宿主 <dataDir>/loops.json。
  const loopApi = useMemo(() => createLoopApi(http), [http]);
  const fsApi = useMemo(() => createFsApi(http), [http]);
  const toolsApi = useMemo(() => createToolsApi(http), [http]);
  const todosApi = useMemo(() => createTodosApi(http), [http]);
  const askApi = useMemo(() => createAskApi(http), [http]);
  const workspacesApi = useMemo(() => createWorkspacesApi(http), [http]);
  const browseApi = useMemo(() => createBrowseApi(http), [http]);
  const modelsApi = useMemo(() => createModelsApi(http), [http]);
  const headersApi = useMemo(() => createHeadersApi(http), [http]);
  const mcpApi = useMemo(() => createMcpApi(http), [http]);
  const memoryApi = useMemo(() => createMemoryApi(http), [http]);
  const contentApi = useMemo(() => createContentApi(http), [http]);

  /**
   * 从设备文件导入内容。
   *
   * 两步走是必须的：原生选择器只能给出**路径**（它不知道这个文件是技能还是规则），
   * 而"落到哪里"是宿主的知识。所以先选文件、再把路径交给宿主。
   */
  const importContent = useCallback(
    async (kind: "skill" | "rule" | "extension" | "memory") => {
      setImporting(true);
      try {
        const paths = await pickFiles(kind === "memory");
        if (paths.length === 0) return;
        let lastError: string | null = null;
        for (const filePath of paths) {
          const result = await contentApi.importFile(kind, filePath);
          if (!result.ok) lastError = result.error ?? "导入失败";
          else if (result.error) lastError = result.error;
        }
        setLoadError(lastError);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "导入失败");
      } finally {
        setImporting(false);
      }
    },
    [contentApi],
  );

  const kernelListenersRef = useRef(new Set<(frame: HostServerFrame) => void>());
  const terminalListenersRef = useRef(new Set<(frame: TerminalServerFrame) => void>());

  const subscribeKernelFrames = useCallback((listener: (frame: HostServerFrame) => void) => {
    kernelListenersRef.current.add(listener);
    return () => {
      kernelListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeTerminalFrames = useCallback((listener: (frame: TerminalServerFrame) => void) => {
    const wrapped = (frame: HostServerFrame) => {
      if (frame.type.startsWith("terminal.")) listener(frame as TerminalServerFrame);
    };
    terminalListenersRef.current.add(wrapped);
    return () => {
      terminalListenersRef.current.delete(wrapped);
    };
  }, []);

  const approvals = useApprovals({ api: approvalApi });
  const approvalsRef = useRef(approvals);
  approvalsRef.current = approvals;

  const onKernelFrame = useCallback((frame: HostServerFrame) => {
    approvalsRef.current.handleFrame(frame);
    for (const listener of kernelListenersRef.current) listener(frame);
  }, []);

  const onTerminalFrame = useCallback((frame: HostServerFrame) => {
    if (!frame.type.startsWith("terminal.")) return;
    for (const listener of terminalListenersRef.current) listener(frame as TerminalServerFrame);
  }, []);

  const token = pairing.phase === "paired" ? pairing.token : null;
  const kernelSocket = useHostSocket({
    url: wsUrl,
    path: "/ws",
    token,
    onFrame: onKernelFrame,
    onUnauthorized: handleUnauthorized,
  });
  const terminalSocket = useHostSocket({
    url: wsUrl,
    path: "/ws/terminal",
    token,
    ...(session.activeId ? { query: { sessionId: session.activeId } } : {}),
    onFrame: onTerminalFrame,
    onUnauthorized: handleUnauthorized,
  });

  const paired = pairing.phase === "paired";

  // ── 数据源：本机 ／ 已配对的电脑（底部切换器驱动）──
  const [connections, setConnections] = useState<DesktopConnection[]>(() => loadConnections());
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [sourceSheetOpen, setSourceSheetOpen] = useState(false);
  /** 打开的桌面对话（sessionId + 标题）；null = 未打开。 */
  const [desktopChat, setDesktopChat] = useState<{ id: string; title: string } | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const { activeConn, desktopSessions } = useDesktopSource(connections, activeSourceId);

  const kernel = useKernelSession({
    api: kernelApi,
    sessionId: session.activeId,
    enabled: paired,
    connected: kernelSocket.connected,
    sendRaw: kernelSocket.send,
    subscribeFrames: subscribeKernelFrames,
    reloadToken: kernelReloadToken,
  });

  const health = useHealth({ api: settingsApi, enabled: paired });
  const settings = useSettings({
    api: settingsApi,
    enabled: paired,
    onSaved: () => {
      void health.refresh();
    },
  });
  /**
   * 当前会话实际使用的模型 = 会话覆盖 ?? 全局设置。
   *
   * 为什么要这一层：全局只有一份 llm.model，换一个会话的模型会顺手把别的会话也换掉。
   * 现在模型是**会话决策**，显示与发送都以这份为准。
   */
  const activeSummary = session.sessions.find((row) => row.sessionId === session.activeId);
  const sessionOverride = activeSummary?.modelOverride;
  const effectiveProviderId = sessionOverride?.providerId ?? settings.draft?.activeProviderId;
  const effectiveModel = sessionOverride?.model ?? settings.draft?.model ?? "";
  const effectiveEffort = sessionOverride?.effort ?? effort;
  const todos = useTodos({
    api: todosApi,
    sessionId: session.activeId,
    enabled: paired,
    subscribeFrames: subscribeKernelFrames,
  });
  const ask = useAsk({
    api: askApi,
    sessionId: session.activeId,
    enabled: paired,
    subscribeFrames: subscribeKernelFrames,
    sendRaw: kernelSocket.send,
  });

  useEffect(() => {
    writeStored(ACTIVE_SESSION_KEY, session.activeId);
  }, [session.activeId]);
  useEffect(() => {
    writeStored(WORKSPACE_KEY, activeWorkspace);
  }, [activeWorkspace]);
  useEffect(() => {
    writeStored(BROWSER_MODE_KEY, browserMode);
  }, [browserMode]);
  useEffect(() => {
    writeStored(EFFORT_KEY, effort);
  }, [effort]);
  /**
   * 切换会话时把档位同步成该会话的值（没有覆盖就回到"不思考"以外的全局记忆）。
   *
   * 为什么需要：effort 是 useState + localStorage（设备级）。不跟着会话走的话，
   * A 会话设了"高"，切到 B 会话仍显示"高"，而 B 的模型可能根本不支持。
   */
  useEffect(() => {
    const next = activeSummary?.modelOverride?.effort ?? readStored(EFFORT_KEY) ?? "";
    setEffort((prev) => (prev === next ? prev : next));
  }, [session.activeId, activeSummary?.modelOverride?.effort]);
  useEffect(() => {
    writeStored(BROWSER_URL_KEY, browserUrl);
  }, [browserUrl]);

  const refreshWorkspaces = useCallback(async () => {
    try {
      setWorkspaces(await workspacesApi.list());
    } catch {
      // 列表失败不阻断会话：抽屉退化成单组
    }
  }, [workspacesApi]);

  useEffect(() => {
    // 桌面源不需要本机配对；本机源必须有令牌。
    if (!paired && !desktopSessions) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = desktopSessions ? await desktopSessions.list() : await sessionsApi.list();
        if (!cancelled) dispatchSession({ type: "loaded", sessions: list });
        if (desktopSessions && !cancelled) setSourceError(null);
      } catch (err) {
        if (cancelled) return;
        // 桌面源失败必须说清原因（连不上/没配对/档位不允许），否则空列表会被误读成"电脑上没有会话"。
        if (desktopSessions) setSourceError(err instanceof Error ? err.message : "读取电脑会话失败");
        else setLoadError(err instanceof Error ? err.message : "会话列表加载失败");
      }
    })();
    if (!desktopSessions) void refreshWorkspaces();
    return () => {
      cancelled = true;
    };
  }, [paired, sessionsApi, refreshWorkspaces, desktopSessions]);

  // 桌面源：用 PC 的工作区名字分组（细节见 hooks/useDesktopSource.ts）
  useDesktopWorkspaceSync(activeConn, (list) => setWorkspaces(list as unknown as typeof workspaces), () => void refreshWorkspaces());

  const loadRuntimes = useCallback(async () => {
    setRuntimesLoading(true);
    setRuntimesError(null);
    try {
      setRuntimes(await runtimesApi.list());
    } catch (err) {
      setRuntimesError(err instanceof Error ? err.message : "运行时探测失败");
    } finally {
      setRuntimesLoading(false);
    }
  }, [runtimesApi]);

  useEffect(() => {
    if (paired) void loadRuntimes();
  }, [paired, loadRuntimes]);

  const submitPairing = async (code: string) => {
    dispatchPairing({ kind: "submitting" });
    try {
      const pairedToken = await pairApi.pairWithCode(code);
      tokenStoreRef.current.set(pairedToken);
      dispatchPairing({ kind: "paired", token: pairedToken });
    } catch (err) {
      dispatchPairing({
        kind: "failed",
        message: err instanceof Error ? err.message : "配对失败，请重试",
      });
    }
  };

  /* ── 路由动作 ─────────────────────────────────────────────────────────── */

  const openTab = useCallback((next: AppTab) => {
    setDrawerOpen(false);
    setStack((prev) => (prev[prev.length - 1] === next ? prev : [...prev, next]));
    if (next !== "settings") setSettingsSection(null);
    if (next !== "model") setProviderEdit(null);
  }, []);

  const goBack = useCallback(() => {
    // 三级结构（设置详情 / 模型配置）先退一层参数，再退页面栈；
    // 这样返回键的行为始终是"回到上一层"，而不是"跳回某个固定页"。
    if (tab === "settings" && settingsSection) {
      setSettingsSection(null);
      return;
    }
    if (tab === "model" && providerEdit) {
      setProviderEdit(null);
      return;
    }
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, [tab, settingsSection, providerEdit]);

  const selectSession = useCallback(
    (sessionId: string | null) => {
      setDrawerOpen(false);
      // 桌面源：不切本机内核页面。那一页围绕 seq/cursor/工具卡写的，桌面源只有"这一轮的投影"，
      // 硬塞会让两套状态机互相污染；所以交给独立面板。
      if (activeConn) {
        // 标题在渲染时从 sessionViews 解析（这里读会与它的声明顺序冲突）。
        if (sessionId) setDesktopChat({ id: sessionId, title: "" });
        return;
      }
      dispatchSession({ type: "active_changed", sessionId });
      setEngine("agent");
      setStack((prev) => (prev[prev.length - 1] === "chat" ? prev : [...prev, "chat"]));
    },
    [activeConn],
  );

  const refreshSessions = useCallback(async () => {
    try {
      const list = desktopSessions ? await desktopSessions.list() : await sessionsApi.list();
      dispatchSession({ type: "loaded", sessions: list });
    } catch (err) {
      // 本机失败不打断会话；桌面源失败要可见。
      if (desktopSessions) setSourceError(err instanceof Error ? err.message : "读取电脑会话失败");
    }
  }, [sessionsApi, desktopSessions]);

  const refreshSessionsRef = useRef(refreshSessions);
  refreshSessionsRef.current = refreshSessions;
  const healthRef = useRef(health);
  healthRef.current = health;

  useEffect(() => {
    if (!paired) return;
    return subscribeKernelFrames((frame) => {
      if (frame.type === "hello") healthRef.current.noteLlm(frame.llm);
      else if (frame.type === "session/updated") void refreshSessionsRef.current();
    });
  }, [paired, subscribeKernelFrames]);

  /**
   * 会话操作（对齐 PC 的 SessionListPanel）：
   * 重命名 / 置顶 / 分叉 / 清空 / 导出。
   *
   * 全部走宿主接口而不是只改本地状态：这些动作改的是磁盘上的会话事实，
   * 本地先改会让"界面看起来成功、重启后回来"。
   */
  const renameSession = useCallback(
    async (sessionId: string, title: string) => {
      try {
        await sessionsApi.rename(sessionId, title);
        await refreshSessions();
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "重命名失败");
      }
    },
    [sessionsApi, refreshSessions],
  );

  const pinSession = useCallback(
    async (sessionId: string, pinned: boolean) => {
      try {
        await sessionOpsApi.pin(sessionId, pinned);
        await refreshSessions();
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "置顶失败");
      }
    },
    [sessionOpsApi, refreshSessions],
  );

  const forkSession = useCallback(
    async (sessionId: string) => {
      try {
        // 分叉点 = 当前全部轮次（"从这条会话开一条新路"）。要"从中间分叉"，
        // 在消息上长按回滚到那一轮再分叉即可——两条路径覆盖了 PC 的同一能力。
        // 分叉点 = 当前全部轮次。要"从中间分叉"，先在消息上回滚到那一轮再分叉——
        // 两条路径合起来覆盖 PC 的同一能力，而不需要再造一个"选轮次"的弹窗。
        const turns = session.sessions.find((row) => row.sessionId === sessionId)?.turn ?? 0;
        const result = await sessionOpsApi.fork(sessionId, turns);
        if (!result.ok || !result.sessionId) {
          setLoadError("分叉失败：宿主没有返回新会话");
          return;
        }
        await refreshSessions();
        selectSession(result.sessionId);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "分叉失败");
      }
    },
    [sessionOpsApi, session.sessions, refreshSessions, selectSession],
  );

  const clearSession = useCallback(
    async (sessionId: string) => {
      try {
        await sessionOpsApi.clear(sessionId);
        await refreshSessions();
        dispatchSession({ type: "active_changed", sessionId });
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "清空失败");
      }
    },
    [sessionOpsApi, refreshSessions],
  );

  const exportSession = useCallback(
    async (sessionId: string) => {
      try {
        const markdown = await sessionOpsApi.exportMarkdown(sessionId);
        // 复制到剪贴板而不是"下载文件"：手机上分享 Markdown 最常用的落点就是粘贴板。
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(markdown);
          setLoadError(null);
          return;
        }
        const blob = new Blob([markdown], { type: "text/markdown" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = sessionId + ".md";
        link.click();
        URL.revokeObjectURL(url);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "导出失败");
      }
    },
    [sessionOpsApi],
  );

  /**
   * 回滚到某条用户消息：删掉它之后的全部轮次，正文放回输入框。
   *
   * 为什么按"轮"而不是"条"：手机上消息流是用户/助手成对出现的，按条切会把一轮
   * 切成两半（助手消息还在、用户消息没了），下一轮模型看到的就是"回答了一个没问过的问题"。
   */
  const rollbackTo = useCallback(
    async (messageId: string) => {
      if (sending) {
        setLoadError("正在生成回复，请先停止再回滚");
        return;
      }
      const sessionId = session.activeId;
      if (!sessionId) return;
      // 消息 id 形如 u-turn-3 / a-turn-3：轮号直接从 id 里取，不必反查消息表。
      const match = /^[ua]-turn-(\d+)$/.exec(messageId);
      if (!match) {
        setLoadError("只能回滚到某一轮的起点");
        return;
      }
      const turn = Number(match[1]);
      try {
        const result = await sessionOpsApi.rollback(sessionId, Math.max(0, turn - 1));
        if (!result.ok) {
          setLoadError("回滚失败：宿主拒绝了这次操作");
          return;
        }
        // 把用户原文放回输入框，用户改完就能重发
        if (result.userText) setPrefill(result.userText);
        setKernelReloadToken((token) => token + 1);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "回滚失败");
      }
    },
    [session.activeId, sessionOpsApi, sending, kernel],
  );

  /**
   * 从某条消息处分叉：复制到那一轮为止的历史，另开一个会话。
   *
   * 与"回滚"的差别是**原件保留**：回滚是"退回去重走"，分叉是"这条路留着，另开一条"。
   * 所以分叉后自动切到新会话，原会话一个字节都不动。
   */
  const forkAtMessage = useCallback(
    async (messageId: string) => {
      const sessionId = session.activeId;
      if (!sessionId) return;
      const match = /^[ua]-turn-(\d+)$/.exec(messageId);
      const turn = match ? Number(match[1]) : session.sessions.find((row) => row.sessionId === sessionId)?.turn ?? 0;
      try {
        const result = await sessionOpsApi.fork(sessionId, turn);
        if (!result.ok || !result.sessionId) {
          setLoadError("分叉失败：宿主没有返回新会话");
          return;
        }
        await refreshSessions();
        selectSession(result.sessionId);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "分叉失败");
      }
    },
    [session.activeId, session.sessions, sessionOpsApi, refreshSessions, selectSession],
  );

  const copyMessage = useCallback((text: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
      return;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } catch {
      // 复制失败静默：这是便利功能，不该弹错
    }
    document.body.removeChild(area);
  }, []);

  const deleteSession = useCallback(
    async (sessionId: string) => {
      setDeletingId(sessionId);
      setLoadError(null);
      try {
        await sessionsApi.remove(sessionId);
        dispatchSession({ type: "removed", sessionId });
        void refreshWorkspaces();
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "删除会话失败");
      } finally {
        setDeletingId(null);
      }
    },
    [sessionsApi, refreshWorkspaces],
  );

  /** 发送一轮新消息（与插话分开：这个才会开新轮次）。 */
  const send = useCallback(
    async (text: string, sessionIdOverride?: string, workspaceId?: string): Promise<boolean> => {
      const trimmed = text.trim();
      if (!trimmed || sending) return false;
      const targetSession = sessionIdOverride ?? session.activeId;
      setSending(true);
      setSendError(null);
      try {
        const result = await chatApi.send({
          message: trimmed,
          ...(targetSession ? { sessionId: targetSession } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          // 空串 = 不思考：不传字段，让厂商用它自己的默认（多数端点等于关闭）。
          // 用 effectiveEffort：会话有自己的档位时以会话为准（跨会话隔离）。
          ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
        });
        setLastUserTurn({ sessionId: result.sessionId, turn: result.turn, text: trimmed });
        if (session.activeId !== result.sessionId) {
          dispatchSession({ type: "active_changed", sessionId: result.sessionId });
        }
        void refreshSessions();
        void refreshWorkspaces();
        return true;
      } catch (err) {
        setSendError(err instanceof Error ? err.message : "发送失败");
        return false;
      } finally {
        setSending(false);
      }
    },
    [chatApi, refreshSessions, refreshWorkspaces, sending, session.activeId, effectiveEffort],
  );

  /**
   * 运行中插话（对齐 PC 的 chat.steer）。
   *
   * 为什么不做成"停止再重发"：那会让模型丢掉已经跑完的一半工作。
   * 插话进入该会话的 SteerBus，模型在下一个轮次边界取走——顺序与语义都由内核保证。
   */
  const steerMessage = useCallback(
    async (text: string) => {
      try {
        const result = await chatApi.steer({
          text,
          ...(session.activeId ? { sessionId: session.activeId } : {}),
        });
        return {
          accepted: result.accepted,
          ...(result.reason ? { reason: result.reason } : {}),
          ...(result.accepted ? {} : { message: steerReasonText(result.reason) }),
        };
      } catch (err) {
        return { accepted: false, message: err instanceof Error ? err.message : "插话失败" };
      }
    },
    [chatApi, session.activeId],
  );

  const stop = useCallback(async () => {
    try {
      await chatApi.stop(session.activeId ?? undefined);
    } catch {
      // 停止失败保留轮次状态——reducer 终会由 turn/end 收敛
    }
  }, [chatApi, session.activeId]);

  /** 「增加工作区」：系统文件管理器选目录 → 登记到宿主 → 刷新列表。 */
  const addWorkspace = useCallback(async () => {
    if (addingWorkspace) return;
    setAddingWorkspace(true);
    setLoadError(null);
    try {
      const path = await pickFolder();
      if (path === null) {
        // 两种 null：用户在系统选择器里点了取消（安静返回），
        // 或者根本没有原生桥（桌面浏览器里预览时）。后者要给一句说明，
        // 否则用户点完「增加工作区」什么都没发生，会以为按钮坏了。
        if (!("LoopsoarPickFolder" in window)) {
          setLoadError("选目录需要 Android 应用内打开；当前环境没有系统文件管理器接口");
        }
        return;
      }
      const created = await workspacesApi.add(path);
      await refreshWorkspaces();
      setActiveWorkspace(created.id);
      dispatchSession({ type: "active_changed", sessionId: null });
      setEngine("agent");
      setStack(["chat"]);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "增加工作区失败");
    } finally {
      setAddingWorkspace(false);
    }
  }, [addingWorkspace, refreshWorkspaces, workspacesApi]);

  /**
   * 原生壳能力（设置 → 关于）。
   *
   * 之前这些在原生顶栏的 ••• 菜单里，而那一行本身是重复的（与 Web 顶栏叠着），
   * 删掉原生栏之后功能不能丢，就搬到这里——运维动作本来就该在"关于"里，
   * 而不是常驻在任何页面都能误触的位置。
   */
  const nativeActions = useMemo(() => {
    const bridge = typeof window === "undefined" ? undefined : window.LoopsoarNative;
    if (!bridge) return null;
    return {
      version: (() => {
        try {
          return bridge.versionName?.() ?? "";
        } catch {
          return "";
        }
      })(),
      reloadUi: () => bridge.reloadUi?.(),
      showLogs: () => bridge.showLogs?.(),
      restartEngine: () => bridge.restartEngine?.(),
      wipeData: () => bridge.wipeData?.(),
      addWorkspace: () => void addWorkspace(),
    };
  }, [addWorkspace]);

  const newChat = useCallback(() => {
    dispatchSession({ type: "active_changed", sessionId: null });
    setEngine("agent");
    setStack((prev) => (prev[prev.length - 1] === "chat" ? prev : [...prev, "chat"]));
  }, []);

  const toggleEngine = useCallback(() => {
    setEngine((prev) => (prev === "agent" ? "browser" : "agent"));
    setStack((prev) => {
      const last = prev[prev.length - 1];
      if (last === "browser") return [...prev.slice(0, -1)];
      return [...prev, "browser"];
    });
  }, []);

  /**
   * 「就此页问 AI」第一步：**选去处**，不直接跳。
   *
   * 上一版直接 setEngine("agent") 跳进当前会话，而当前会话里既看不到网页、
   * 也没有"你在问哪一页"的线索 —— 模型只能说"我不知道你指哪个网页"（用户截图）。
   * 现在先弹目标选择（新会话 / 指定会话），选定后再进入 Agent 并把网页挂到输入框上。
   */
  const [pendingPage, setPendingPage] = useState<{
    url: string;
    title: string;
    text: string;
    quality?: "article" | "thin" | "poor";
  } | null>(null);
  /** 已挂载到输入框的网页（「就此页问 AI」完成后一直存在，直到发送或手动取消）。 */
  const [mountedPage, setMountedPage] = useState<{ url: string; title: string; text: string; question?: string } | null>(null);

  const askAboutPage = useCallback((payload: { url: string; title: string; text: string; quality?: "article" | "thin" | "poor" }) => {
    pendingPageRef.current = payload;
    setPendingPage(payload);
  }, []);

  /**
   * 第二步：确定去处。
   *
   * sessionId === null 表示新会话：清空 activeId 让下一次发送自己建会话
   * （内核在 send 里按需创建，这里不需要提前建——建了用户在发送前就多一个空会话）。
   */
  const attachPageToSession = useCallback(
    (sessionId: string | null, question: string) => {
      const page = pendingPage;
      if (!page) return;
      if (sessionId) selectSession(sessionId);
      else selectSession(null);
      // 进入 Agent 页，但**保持正常的 App 外壳**（拨片、工具条、会话列表都在）。
      setEngine("agent");
      openTab("chat");
      // question 一起挂上：发送时拼在正文之后，用户不用再打一遍"总结这一页"。
      setMountedPage({ ...page, ...(question ? { question } : {}) });
      setPendingPage(null);
    },
    [pendingPage, selectSession, openTab],
  );

  const title = activeSummary ? toSessionView(activeSummary).title : session.activeId ? "会话" : "新会话";
  const sessionViews = useMemo(() => toSessionViews(session.sessions), [session.sessions]);
  const workspaceRoot = health.health?.workspace ?? settings.settings?.workspaceRoot ?? "";

  /**
   * 添加附件：原生选文件 → 把路径写成 `【附件】路径【/附件】` 追加到输入框。
   *
   * 为什么用这个标记而不是上传：内核与文件在同一个进程的文件系统里，
   * 复制一份 base64 过 HTTP 只是白白多一次拷贝（几 MB 的图会明显卡）。
   * 标记由 ChatService 的 imageAttachmentParts 解析成多模态 part，
   * 与 PC 端完全同一套约定。
   */
  const attachFiles = useCallback(
    async (kind: "image" | "file") => {
      try {
        const paths = await pickFiles(false);
        if (paths.length === 0) return;
        const marker = paths.map((filePath) => `【附件】${filePath}【/附件】`).join("\n");
        setAppendText(marker);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "选择附件失败");
      }
    },
    [],
  );

  const composerMenu: ComposerMenuItem[] = useMemo(() => {
    const items: ComposerMenuItem[] = [];
    if (pendingPageRef.current) {
      const page = pendingPageRef.current;
      items.push({
        key: "attach-page",
        icon: "globe",
        label: "引用当前网页",
        hint: page.title || page.url,
        onSelect: () => {
          const excerpt = page.text.slice(0, 2000);
          const body = `[网页] ${page.title || page.url}\n${page.url}\n\n${excerpt}`;
          void send(body);
          pendingPageRef.current = null;
        },
      });
    }
    items.push(
      // 附件排最前：这是输入区最常用的动作，不该埋在"设置/待办"后面。
      {
        key: "attach-image",
        icon: "attach",
        label: "添加图片",
        hint: "发送后模型能直接看到",
        onSelect: () => void attachFiles("image"),
      },
      {
        key: "attach-file",
        icon: "file",
        label: "添加文件",
        hint: "文本文件会作为引用发给模型",
        onSelect: () => void attachFiles("file"),
      },
      { key: "toggle-engine", icon: "globe", label: engine === "agent" ? "切到浏览器" : "切回 Agent", onSelect: toggleEngine },
      { key: "files", icon: "files", label: "工作区文件", onSelect: () => openTab("files") },
      { key: "todos", icon: "todo", label: "刷新待办", onSelect: () => todos.refresh() },
      { key: "model", icon: "agent", label: "模型", onSelect: () => openTab("model") },
      { key: "settings", icon: "settings", label: "设置", onSelect: () => openTab("settings") },
    );
    return items;
  }, [attachFiles, engine, openTab, send, todos, toggleEngine]);

  if (!paired) {
    return <PairPage state={pairing} onSubmit={submitPairing} />;
  }

  const settingsTitle =
    tab === "settings" && settingsSection ? sectionOf(settingsSection)?.title : undefined;
  const headerTitle =
    settingsTitle ??
    (providerEdit ? (providerEdit.id ? "编辑供应商" : "添加供应商") : title);
  // 二级页显示返回箭头：设置详情、模型详情/配置、以及任何非首层的页面。
  const showBack = Boolean(settingsTitle) || providerEdit !== null || stack.length > 1;
  const onBack = showBack ? goBack : undefined;

  const settingsDetailBody =
    tab === "settings" && settingsSection ? (
      <SettingsDetail
        section={settingsSection}
        schedulesApi={schedulesApi}
        onOpenSession={(sessionId) => {
          selectSession(sessionId);
          openTab("chat");
        }}
        settings={settings}
        toolsApi={toolsApi}
        health={health.health}
        workspaces={workspaces}
        native={nativeActions}
        mcpApi={mcpApi}
        memoryApi={memoryApi}
        loopApi={loopApi}
        contentApi={contentApi}
        importContent={importContent}
        importing={importing}
        browserPrefs={{
          mode: browserMode,
          onChangeMode: setBrowserMode,
          javaScriptEnabled: browserJs,
          onToggleJavaScript: () => setBrowserJs((prev) => !prev),
          blockThirdParty: browserNoThirdParty,
          onToggleBlockThirdParty: () => setBrowserNoThirdParty((prev) => !prev),
          /**
           * 「清除浏览记录」必须真的清掉宿主里的历史。
           * 原来它只是把"上次打开的地址"清空——关掉页面再打开，历史照样在。
           */
          onClearHistory: () => {
            setBrowserUrl(null);
            writeStored(BROWSER_URL_KEY, null);
            void browserDataApi.clearHistory();
          },
        }}
      />
    ) : null;

  return (
    <AppShell
      tab={tab}
      connected={kernelSocket.connected}
      title={headerTitle}
      onBack={onBack}
      engine={engine}
      onEngineChange={(next) => {
        setEngine(next);
        setStack((prev) => (prev[prev.length - 1] === (next === "browser" ? "browser" : "chat") ? prev : [...prev.slice(0, -1), next === "browser" ? "browser" : "chat"]));
      }}
      onOpenDrawer={() => setDrawerOpen(true)}
      onTerminal={() => openTab("terminal")}
      onNewChat={newChat}
      drawerSlot={
        <SessionDrawer
          open={drawerOpen}
          sessions={sessionViews}
          workspaces={workspaces}
          activeId={session.activeId}
          busy={sending}
          deletingId={deletingId}
          onSelect={selectSession}
          onCreate={(workspaceId) => {
            setActiveWorkspace(workspaceId);
            selectSession(null);
          }}
          onDelete={(sessionId) => void deleteSession(sessionId)}
          onRename={(sessionId, title) => void renameSession(sessionId, title)}
          onPin={(sessionId, pinned) => void pinSession(sessionId, pinned)}
          onFork={(sessionId) => void forkSession(sessionId)}
          onClear={(sessionId) => void clearSession(sessionId)}
          onExport={(sessionId) => void exportSession(sessionId)}
          onAddWorkspace={() => void addWorkspace()}
          addingWorkspace={addingWorkspace}
          onOpenSettings={() => openTab("settings")}
          onClose={() => setDrawerOpen(false)}
          sourceLabel={activeConn ? "远端核心 · " + (activeConn.name || "已连接") : "本地引擎"}
          sourceOk={activeConn ? Boolean(activeConn.token) : Boolean(paired)}
          sourceRemote={Boolean(activeConn)}
          onOpenSource={() => setSourceSheetOpen(true)}
        />
      }
    >
      {loadError ? (
        <div className="app-load-error" onClick={() => setLoadError(null)}>
          {loadError}
        </div>
      ) : null}

      {/* 桌面源的错误必须可见：空列表会被误读成"电脑上没有会话" */}
      {sourceError ? (
        <div className="app-load-error" onClick={() => setSourceError(null)}>
          {sourceError}
        </div>
      ) : null}

      {desktopChat && activeConn ? (
        <DesktopChatSheet
          conn={activeConn}
          sessionId={desktopChat.id}
          title={desktopChat.title || sessionViews.find((row) => row.id === desktopChat.id)?.title || desktopChat.id}
          onClose={() => {
            setDesktopChat(null);
            // 关掉整页后回到会话列表：否则用户会觉得"点一下就什么都没了"。
            setDrawerOpen(true);
          }}
        />
      ) : null}

      {sourceSheetOpen ? (
        <SourceSheet
          connections={connections}
          activeId={activeSourceId}
          onSelect={(id) => {
            setSourceError(null);
            setActiveSourceId(id);
          }}
          onSave={(conn) => setConnections((prev) => upsertConnection(prev, conn))}
          onRemove={(id) => {
            setConnections((prev) => removeConnection(prev, id));
            if (activeSourceId === id) setActiveSourceId(null);
          }}
          onClose={() => setSourceSheetOpen(false)}
        />
      ) : null}

      {/* 滑轨：Agent 与浏览器并排，靠 translateX 切换。
          左=浏览器，右=Agent —— 与拨片左右一致，也让"滑动手势"与"点拨片"产生同一种位移。 */}
      <div
        className={"app-stage" + (tab === "browser" ? " is-browser" : "")}
        style={{ display: tab === "chat" || tab === "browser" ? "flex" : "none" }}
      >
        <div className="app-page">
          <ChatPage
            sessionId={session.activeId}
            kernel={kernel}
            approvals={approvals}
            todos={todos}
            ask={ask}
            sending={sending}
            sendError={sendError}
            lastUserTurn={lastUserTurn}
            prefill={prefill}
            onPrefillConsumed={() => setPrefill(null)}
            appendText={appendText}
            onAppendConsumed={() => setAppendText(null)}
            messageActions={{
              onRollback: (messageId) => void rollbackTo(messageId),
              onFork: (messageId) => void forkAtMessage(messageId),
              onCopy: copyMessage,
            }}
            menuItems={composerMenu}
            onSteer={(text) => steerMessage(text)}
            attachedPage={mountedPage}
            onDetachPage={() => setMountedPage(null)}
            modelSlot={
              // 点它开弹窗，不是跳设置页：换模型 + 调思考深度在同一处完成。
              <button type="button" className="composer-model-chip" onClick={() => setModelSheetOpen(true)}>
                <span className="model-chip-dot" />
                <span className="composer-model-name">
                  {health.health?.llm?.configured ? effectiveModel || "默认模型" : "未配置模型"}
                </span>
                {effectiveEffort ? <span className="composer-model-effort">{effortLabel(effectiveEffort)}</span> : null}
              </button>
            }
            onSend={(text) => send(text, undefined, activeWorkspace === "default" ? undefined : activeWorkspace)}
            onStop={() => void stop()}
          />
        </div>

        <div className="app-page">
          <BrowserPage
            api={browseApi}
            data={browserDataApi}
            initialUrl={browserUrl}
            mode={browserMode}
            onModeChange={setBrowserMode}
            onUrlChange={setBrowserUrl}
            frameSrc={(url) => {
              const current = tokenStoreRef.current.get() ?? "";
              return "/api/browse?url=" + encodeURIComponent(url) + "&token=" + encodeURIComponent(current);
            }}
            onAskAboutPage={askAboutPage}
            onOpenBrowserSettings={() => {
              openTab("settings");
              setSettingsSection("browser");
            }}
          />
        </div>
      </div>
      {/*
        「就此页问 AI」的目标选择。放在这里（而不是浏览器页里）：
        选完要跳进 Agent，弹层必须活过这次页面切换。
      */}
      {pendingPage ? (
        <PageAttachDialog
          page={{
            url: pendingPage.url,
            title: pendingPage.title,
            chars: pendingPage.text.length,
            ...(pendingPage.quality ? { quality: pendingPage.quality } : {}),
          }}
          sessions={sessionViews.map((row) => ({
            sessionId: row.id,
            title: row.title,
            ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
          }))}
          activeSessionId={session.activeId}
          onPick={attachPageToSession}
          onCancel={() => setPendingPage(null)}
        />
      ) : null}

      <div className="app-tab-panel" style={{ display: tab === "terminal" ? "flex" : "none" }}>
        <TerminalPage
          send={terminalSocket.send}
          connected={terminalSocket.connected}
          subscribe={subscribeTerminalFrames}
          activeSessionId={session.activeId}
          runtimes={runtimes}
          runtimesLoading={runtimesLoading}
          runtimesError={runtimesError}
          onReloadRuntimes={() => void loadRuntimes()}
        />
      </div>

      {/* 文件面板按需挂载：它一进来就发 /api/fs/list，未配对时会撞 401（现在虽已不踢人，
          但白跑一次请求也没必要）。 */}
      {paired ? (
        <div className="app-tab-panel" style={{ display: tab === "files" ? "flex" : "none" }}>
          <FsPage api={fsApi} rootPath={workspaceRoot} />
        </div>
      ) : null}

      <div className="app-tab-panel" style={{ display: tab === "settings" ? "flex" : "none" }}>
        {settingsDetailBody ?? (
          <SettingsPage
            settings={settings}
            toolsApi={toolsApi}
            health={health.health}
            workspaces={workspaces}
            native={nativeActions}
            onSelect={(id) => {
              if (id === "model") {
                openTab("model");
                return;
              }
              setSettingsSection(id);
            }}
          />
        )}
      </div>

      {modelSheetOpen ? (
        <ModelSheet
          providers={settings.draft?.providers ?? []}
          {...(effectiveProviderId ? { activeProviderId: effectiveProviderId } : {})}
          model={effectiveModel}
          effort={effectiveEffort}
          busy={settings.saving}
          onSelectModel={(providerId, modelId) => {
            // 换模型后旧档位可能不再被支持（例如从"支持最高"换到只支持低/中）：
            // 就地回落成"默认"，而不是把一个无效值继续发给上游。
            const provider = (settings.draft?.providers ?? []).find((p) => p.id === providerId);
            const nextModel = provider?.models.find((m) => m.id === modelId);
            const nextEffort = normalizeEffort(effectiveEffort, nextModel);
            setEffort(nextEffort);
            const activeId = session.activeId;
            if (activeId) {
              // 有会话 = 只改这一个会话，全局设置不动（跨会话隔离的关键）。
              void sessionsApi
                .setModel(activeId, { providerId, model: modelId, effort: nextEffort || null })
                .then(() => refreshSessions());
            } else {
              // 还没建会话：写全局，当作"下一个会话的默认"。
              settings.selectModel(providerId, modelId);
              void settings.saveNow({ activeProviderId: providerId, model: modelId });
            }
            // 但**不关闭弹窗**：换完模型往往还要调档位，一点就收会逼着再点开一次。
          }}
          onEffortChange={(next) => {
            setEffort(next);
            const activeId = session.activeId;
            if (activeId) {
              void sessionsApi.setModel(activeId, { effort: next || null }).then(() => refreshSessions());
            }
          }}
          onManage={() => {
            setModelSheetOpen(false);
            openTab("model");
          }}
          onClose={() => setModelSheetOpen(false)}
        />
      ) : null}

      <div className="app-tab-panel" style={{ display: tab === "model" ? "flex" : "none" }}>
        {providerEdit ? (
          <ProviderFormPage
            settings={settings}
            modelsApi={modelsApi}
            headersApi={headersApi}
            provider={
              providerEdit.id
                ? (settings.draft?.providers ?? []).find((p) => p.id === providerEdit.id) ?? null
                : null
            }
            onDone={() => setProviderEdit(null)}
          />
        ) : (
          <ModelPage
            settings={settings}
            health={health.health}
            onAddProvider={() => setProviderEdit({ id: null })}
            onOpenProvider={(providerId) => setProviderEdit({ id: providerId })}
            onRefresh={() => void settings.reload()}
            onDeleteProvider={(providerId) => {
              // 删掉的是"配置"：若删的正好在用，把当前供应商一起清掉，
              // 否则设置里会留下一个指向不存在供应商的 activeProviderId（下一轮 401 且看不出原因）。
              const providers = (settings.draft?.providers ?? []).filter((p) => p.id !== providerId);
              const patch: Record<string, unknown> = { providers };
              if (settings.draft?.activeProviderId === providerId) {
                patch.activeProviderId = null;
                patch.model = "";
              }
              void settings.saveNow(patch);
            }}
          />
        )}
      </div>
    </AppShell>
  );
}
