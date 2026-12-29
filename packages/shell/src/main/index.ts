// Loopsoar 主进程入口：协议注册 → 数据目录 → 域装配（受信 IPC）→ 窗口创建 → 浏览器宿主挂载。
import { randomUUID } from "node:crypto";
import { app, BrowserWindow, crashReporter, dialog, ipcMain, Menu, protocol, safeStorage, screen, session, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER_AGENT_TOOLS, CHANNEL_BINDINGS, EVENTS } from "loopsoar-contracts/schemas";
import { renderHeaderTemplates } from "loopsoar-contracts/headerTemplate";
import { createNodePlatform } from "loopsoar-core/platform";
import { ToolRegistry } from "loopsoar-core/tools/registry";
import { registerBuiltinMinimal } from "loopsoar-core/tools/builtin";
import { SandboxManager } from "loopsoar-core/sandbox";
import { ChatService, resolveToolSurface } from "loopsoar-services/chat";
import { createAnthropicClient, createOpenAiClient, inferApiFormat, type LlmClient } from "loopsoar-core/llm";
import { AgentRegistry, BUILTIN_AGENT } from "loopsoar-core/agent";
import { createCurrentAgent, externalCliWiring, installAgentsWiring } from "./agentWiring.js";
import { shutdownPersistentShells } from "./lsh/persistentBash.js";
import { ExternalSessionStore } from "./externalSessionStore.js";
import { createWindowControls, resolveCloseBehavior } from "./windowControls.js";
import { shutdownAcpProcesses } from "./acpRunner.js";
import { resolveApiKeyFromEnv } from "loopsoar-core/provider";
import { loadPreferences, loadPermissions } from "./domains/settings.js";
import { APP_ID, APP_NAME, APP_VERSION, PROTOCOL } from "../shared/brand.js";
import { type AuditEntry, type TrustedIpcDeps } from "./trustedIpc.js";
import { createBootTrace, ensureLoopsoarDirs } from "./boot.js";
import { resolveUiDistDir, uiDistCandidates } from "./uiProtocol.js";
import { createCoreServices } from "./coreServices.js";
import { createMemoryReranker } from "./memoryRerank.js";
import { installKernelEventLogPersistence } from "./kernelEventLog.js";
import { TaskForkCoordinator } from "./taskForks.js";
import { iconPath, preloadPath, openDirectoryNative } from "./mainPaths.js";
import { ensureWritableDataDirs } from "./dataDir.js";
import { BrowserDevToolsPanel, createDesktopPointer, createElectronBrowserHost, destroyDesktopPointer, DownloadsBridge, encodeElectronNativeBitmapJpeg, getDesktopPointer, openStandaloneBrowserWindow, resolveFaviconForPage } from "./electronBrowser.js";
import { BrowserExtensionHost, type ExtensionApiLike } from "./browserExtensions.js";
import { SESSION_PARTITION } from "../shared/brand.js";
import { withProviderDefaults } from "./providerDefaults.js";
import { createDebouncedRunner, USER_TABS_SESSION, type BrowserHost } from "./browserHost.js";
import { sanitizeBrowserState } from "./browserSessionState.js";
import { BrowserStateStore } from "./browserStateStore.js";
import { ClosedTabStore } from "./closedTabStore.js";
import { createBrowserStatePersistence } from "./browserStatePersistence.js";
import { flushBrowserStatesOnExit } from "./browserStateFlush.js";
import { BrowserHistoryStore } from "./browserHistoryStore.js";
import type { PersistedBrowserState } from "./browserSessionState.js";
import { registerRuntimeDomain } from "./domains/runtime.js"; import { registerDeviceDomain } from "./domains/device.js"; import { installRemoteGateway } from "./remoteGateway.js"; import { captureScreenWithElectron } from "./gatewayHost.js"; import { applyLaunchAtLogin as applyLoginItem } from "./loginItem.js";
import { registerKernelDomain } from "./domains/kernel.js";
import { registerWorkspaceDomain } from "./domains/workspace.js";

import { activeChatStreamIds, flushActivePartials, hasActiveStreams, registerChatDomain } from "./domains/chat.js";
import { registerToastDomain } from "./domains/toast.js";
import { createToastWindow } from "./toastWindow.js";
import { createAgentPointerWindow, pointerAreaForWindow, type AgentPointerController } from "./agentPointerWindow.js";
import { registerCompactDomain } from "./domains/compact.js";
import { registerBrowserDomain } from "./domains/browserAdapter.js"; import { registerScreenDomain } from "./domains/screen.js";
import { createDesktopScreenWiring } from "./screen/wiring.js";
import { registerWindowDomain } from "./domains/window.js"; import { registerTranslationDomain } from "./domains/translation.js";
import {
  loadProviderConfig,
  registerSettingsDomain,
  currentRulesPrompt,
  readRuleEntries,
  savePreferencesPatch,
} from "./domains/settings.js";
import { checkRuleGuards, compileRuleGuards } from "loopsoar-core/rules/guard";
import { checkCommandGuards, compileCommandGuards } from "loopsoar-core/rules/commandGuard";
import { registerMemoryTools } from "./memoryTools.js";
import { buildSessionEpisode } from "./memoryEpisode.js";
import { registerSearchTools } from "./searchTools.js";
import { readImageAttachmentWithPrivacy } from "./imageRead.js";
import { resolveModelContextWindow, resolveModelVision } from "./modelVision.js";
import { createLoopRuntime } from "./loopRuntime.js";
import { registerLoopDomain } from "./domains/loop.js";
import { createScheduledTaskRuntime } from "./scheduledTaskRuntime.js";
import { createLazyNotificationRuntime } from "./notificationRuntime.js";
import { ensureSingleInstance, releaseSingleInstanceLock } from "./singleInstance.js";
import { createBrowserExternalLinks } from "./browserExternalLinks.js";
import { createRendererPusher, replayBrowserState } from "./rendererBus.js";
import { AskBus } from "./askBus.js";
import { setAgentTabPredicate } from "./browserRequestGuard.js";
import { registerAskDomain } from "./domains/ask.js";
import { registerAskTools } from "./askTools.js"; import { registerScreenAgentTools } from "./screenAgentTools.js"; import { filterRemoteMcpForLocalTask } from "./mcpRouting.js";
import { BookmarksStore } from "./bookmarksStore.js";
import { registerBookmarksDomain } from "./domains/bookmarks.js";
import { registerShortcutsDomain } from "./domains/shortcuts.js";
import { registerPageSaveDomain } from "./domains/pageSave.js";
import { registerMemoryDomain } from "./domains/memory.js";
import { registerRuleLearningDomain } from "./domains/ruleLearning.js";
import { RuleCandidateStore } from "./ruleCandidates.js";
import { installSoulSignalsFrom, readSoulSignals } from "./soulSignals.js";
import { soulGapsWiring } from "./soulGapsStore.js";
import { praxisCardsStore } from "./praxisCards.js";
import { praxisWiring } from "./soulLedger.js";
import { RuleStatsStore } from "./ruleStats.js";
import { RuleHistoryStore } from "./ruleHistory.js";
import { ToolEvidence } from "./toolEvidence.js";
import { reviewMemory } from "./memoryReview.js";
import { reviewSessionRules } from "./ruleReview.js";
import { MemoryService } from "./memoryService.js";
import { SessionStore } from "./sessionStore.js";
import { WorkspaceStore } from "./workspaceStore.js";
import { resolveSessionRoot as resolveRoot } from "./workspaceRoot.js";
import { removeWorktree } from "./gitWorktree.js";
import { ProviderStore } from "./providerStore.js";
import { SecretStore } from "./secretStore.js";
import { ExtensionHost } from "./extensions.js";
import { SkillHost } from "./skills.js";
import { maybeAutoSkillCandidate } from "./skillAutoCapture.js";
import { McpHost } from "./mcpHost.js";
import { registerBrowserTools } from "./browserTools.js";
import { createBrowserPolicySource, screenBrowserPolicyContext } from "./browserPolicySource.js";
import { createBrowserControlBridge } from "./browserControlBridge.js";
import { createBridgeForSessions } from "./sessionTreeBridge.js";
import { startKernelBridge } from "./kernelBridge.js";
import { registerBrowserDataRuntime } from "./browserDataRuntime.js";
import { instrumentBrowserActivity } from "./browserActivity.js";
import { pushVisibleTabsSnapshot } from "./browserTabsSnapshot.js";
import { createCdpBrowserBackendFromEnv, type CdpBrowserBackend } from "./cdpBrowserBackend.js";
import { registerTerminalTools } from "./terminalTools.js";
import { registerPlanTools } from "./planTools.js";  import { registerChartTools } from "./chartTools.js";
import { registerFileTools, registerFileOpsTools } from "./fileTools.js";
import { closeTurn, createRunStores } from "./runStores.js";
import { registerTraceTools } from "./traceTools.js";
import { registerSoulToolsFor } from "./soulToolsRuntime.js";
import { registerSoulDomain } from "./domains/soul.js";
import { installEngineDomain } from "./domains/engine.js";
import { BackgroundTaskManager, registerBackgroundTerminalTools } from "./backgroundTasks.js";
import { registerDocumentTools } from "./documentTools.js";
import { registerPdfTools } from "./pdfTools.js";
import { registerOfficeTools } from "./officeTools.js";
import { registerOfficeConvertTools } from "./officeConvert.js";
import { createDocumentRuntime } from "./documentRuntime.js";
import { registerSkillTools } from "./skillTools.js";
import { createChatSubagentRunner, registerSubagentTools } from "./subagentTools.js";
import { SubagentTaskStore } from "./subagentTaskStore.js";
import { createChromePopoverManager } from "./chromePopover.js";
import { registerChromePopoverDomain } from "./domains/chromePopover.js";
import { createAgentWindowManager, type AgentWindowManager } from "./agentWindow.js";
import { createE2eHooks, setE2eTerminals } from "./e2eHooks.js";
import { createMainWindowWindow } from "./mainWindowFactory.js";
import { registerAgentWindowDomain } from "./domains/agentWindow.js";
import { registerBrowserWindowDomain } from "./browserWindow.js";
import { ExtensionRuntime, resolveWorkerPath } from "./extensionRuntime.js";
import { createExtensionAgentHooks } from "./extensionAgentHooks.js";
import { registerExtensionWiring } from "./extensionWiring.js";
import { pickExtensionSource } from "./extensionPicker.js";
import { EXTENSION_UI_SCHEME, makeExtensionProtocolHandler } from "./extensionProtocol.js";
import { registerSkillsDomain } from "./domains/skills.js";
import { registerMcpDomain } from "./domains/mcp.js";
import { registerFsDomain } from "./domains/fs.js";
import { registerTerminalDomain } from "./domains/terminal.js";
import { TerminalSessionManager } from "./terminalSession.js";
import { AuditFileLogger } from "./auditFile.js";
import { installCredentialRuntime } from "./credentialIpcSetup.js";
import { registerBrowserExtensionStoreIpc } from "./browserExtensionIpc.js";
import { runUpgradeBackupSafe } from "./dataBackup.js";
import { installMainLogIfPackaged } from "./mainLog.js";
import { installMainCrashHooks } from "./mainCrashHooks.js";
import { buildPreloadBindings } from "./preloadBindings.js";
import { createQuitConfirm, installQuitGuard } from "./quitGuard.js";
import { startJobGuardForApp } from "./jobGuardRuntime.js";
import { applyChromiumSwitches } from "./chromiumSwitches.js";
import { installAutoUpdateForApp } from "./domains/update.js";
import { configureUserData, installCrashReporter, installUiProtocolFromApp } from "./bootWiring.js";
import type { AutoUpdateHandle } from "./autoUpdate.js";
import { createShutdownHandler } from "./shutdown.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 启动链路计时：LOOPSOAR_BOOT_TRACE=1 时打印各阶段耗时（默认关闭，无开销）。 */
const bootTrace = createBootTrace();
// 自定义协议必须 standard + secure 且只能在 app ready 前注册，因此放在模块顶层。
protocol.registerSchemesAsPrivileged([
  { scheme: PROTOCOL, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  // 扩展富 UI：与主界面不同 origin；只读扩展目录，CSP 在处理器里逐响应注入。
  { scheme: EXTENSION_UI_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false } },
]);
// 项目隔离：userData 显式落到品牌目录（%APPDATA%\loopsoar）；LOOPSOAR_DATA_DIR 可覆盖，
// 覆盖值必须归一为绝对路径（app.setPath 只接受绝对路径，相对值会启动即报错）。
const dataDir = configureUserData(app, APP_NAME, process.env.LOOPSOAR_DATA_DIR);
// Windows 任务栏/通知身份必须与品牌 appId 一致，否则显示 Electron 默认图标且可能错误分组。
// 开发态（pnpm dev，未打包的 electron.exe）同样要设：不设时任务栏按 electron.exe 的身份取原子图标，
// 窗口自己的 icon 选项只在标题栏生效；实测设成品牌 appId 后，dev 任务栏也显示 Loopsoar 图标，
// 且与正式版（打包后同一 appId）分组身份一致。
app.setName(APP_NAME); if (process.platform === "win32") app.setAppUserModelId(APP_ID);
installCrashReporter(crashReporter, APP_NAME, app.isPackaged);
// 模块顶层工作到此结束（import 图求值 + 协议声明 + userData 落位）；@Xms 即「进程启动→JS 入口就绪」。
bootTrace.mark("module-eval");
/** 审计：内存环形缓冲（诊断快照，最多 200 条）+ JSONL 落盘（发布门：审计可追溯）。 */
const AUDIT_RING_MAX = 200;
const auditLog: AuditEntry[] = [];
/** 数据目录就绪后初始化；启动早期的审计只进内存环。 */
let auditFile: AuditFileLogger | null = null;
const deps: TrustedIpcDeps = {
  ipc: ipcMain,
  audit: (entry) => {
    auditLog.push(entry);
    if (auditLog.length > AUDIT_RING_MAX) auditLog.shift();
    auditFile?.append(entry);
  },
};
const sendToRenderer = createRendererPusher(() => BrowserWindow.getAllWindows());
let mainWindow: BrowserWindow | null = null;
const notificationRuntime = createLazyNotificationRuntime({ getWindow: () => mainWindow, sendToRenderer });
const pushToRenderer = notificationRuntime.pushToRenderer;
let browserHost: BrowserHost | null = null;
let screenWiring: ReturnType<typeof createDesktopScreenWiring> | null = null;
const browserLinks = createBrowserExternalLinks({
  appName: APP_NAME, executablePath: process.env.APPIMAGE ?? process.execPath, appPath: app.isPackaged ? null : process.argv.find((arg) => /main(?:\.bundle)?\.mjs$|main[\\/]index\.js$/.test(arg)) ?? null,
  packaged: app.isPackaged, initialArgv: process.argv, userTabsSession: USER_TABS_SESSION,
  getBrowserHost: () => browserHost, getMainWindow: () => mainWindow, ensureWindow: () => { if (!mainWindow) createMainWindow(); return mainWindow; },
});
/** 远端 CDP 浏览器后端（仅显式设置 LOOPSOAR_BROWSER_CDP_ENDPOINT 时存在；不接管原生标签 UI）。 */
let remoteBrowserBackend: CdpBrowserBackend | null = null;
/** 浏览器扩展宿主（浏览器 preload 的「商店安装」IPC 需要模块级访问）。 */
let browserExtensionsHost: BrowserExtensionHost | null = null;
/** 底部开发者工具面板（main() 内创建；主窗口 closed 时释放）。 */
let devToolsPanel: BrowserDevToolsPanel | null = null;
// 首帧后启动的非关键任务（main() 内装配；createMainWindow 的 ready-to-show 回调里触发）
let deferredBootTasks: (() => void) | null = null;
// Agent 会话栏独立窗口管理器（main() 内创建；createMainWindow 的 closed 回调需在模块作用域访问）
let agentWindow: AgentWindowManager | null = null;
/** Agent 虚拟指针覆盖窗口（应用级；主窗口 closed 时销毁）。 */
let agentPointer: AgentPointerController | null = null;
/** 虚拟光标常驻的会话（并发会话时只由开启它的那一轮释放）。 */
let pointerHeldSession: string | null = null;
/** 正在跑 Agent 轮次且开启浏览器控制的会话（页面加载完成时据此补常驻光标）。 */
const agentTurnSessions = new Set<string>();
/** Agent 在这个会话动手：只要该会话的网页正显示，就把覆盖层光标切成常驻。 */
function holdPointerForAgent(sessionId: string): void {
  if (!agentPointer || !browserHost?.isSessionVisible(sessionId)) return;
  agentPointer.hold(true);
  pointerHeldSession = sessionId;
}
/** 网页视图矩形（主窗口内容坐标）；null = 当前没有可见网页。几何由 BrowserHost.applyLayout 单源推送。 */
let lastViewRect: { x: number; y: number; width: number; height: number } | null = null;

/** 把覆盖指针贴到网页视图上（几何换算见 pointerScreenArea）。 */
const syncPointerArea = (): void => {
  agentPointer?.setArea(pointerAreaForWindow(mainWindow, lastViewRect));
};
const schedulePointerAreaSync = createDebouncedRunner(syncPointerArea, 16);

/** 退出清理：MCP/扩展/终端/标签落盘/审计收尾；先 preventDefault，清理完再 app.exit（幂等）。 */
let shutdownHandler: (() => Promise<void>) | null = null;
/** 自动更新句柄：退出守卫需要知道「是否正在安装更新」。 */
let updaterRef: AutoUpdateHandle | null = null;
installQuitGuard({
  registerBeforeQuit: (listener) => app.on("before-quit", listener),
  hasActiveStreams,
  confirmQuit: createQuitConfirm({
    getWindow: () => mainWindow,
    showMessageBox: (window, options) =>
      window ? dialog.showMessageBoxSync(window as BrowserWindow, options) : dialog.showMessageBoxSync(options),
  }),
  shutdown: () => shutdownHandler?.() ?? Promise.resolve(),
  exit: (code) => app.exit(code),
  isUpdating: () => updaterRef?.isInstalling() ?? false,
});

const e2eHooks = createE2eHooks({
  getBrowserHost: () => browserHost,
  getBrowserExtensionsHost: () => browserExtensionsHost,
  getAgentWindow: () => agentWindow,
  getMainWindow: () => mainWindow,
  pushToRenderer,
});

/** 关闭策略：任何异常都按托盘处理（实现见 windowControls.ts：resolveCloseBehavior）。 */
const readCloseBehavior = (): "tray" | "quit" => resolveCloseBehavior(() => loadPreferences(ensureWritableDataDirs(app, { allowCwdFallback: !app.isPackaged }).configDir).closeBehavior);

function createMainWindow(): void {
  mainWindow = createMainWindowWindow({
    appName: APP_NAME,
    protocol: PROTOCOL,
    events: EVENTS,
    bindings: () => buildPreloadBindings(CHANNEL_BINDINGS),
    iconPath,
    preloadPath,
    bootTrace,
    deferredBootTasks: () => deferredBootTasks?.(),
    getBrowserHost: () => browserHost,
    getAgentWindow: () => agentWindow,
    disposeDevTools: () => devToolsPanel?.dispose(),
    syncPointerArea: () => schedulePointerAreaSync.schedule(),
    cancelPointerAreaSync: () => schedulePointerAreaSync.cancel(),
    onClosed: () => { mainWindow = null; screenWiring?.runtime.dispose(); },
    e2eHooks,
    getCloseBehavior: readCloseBehavior, onOpenSchedules: () => { pushToRenderer("ui:openSettings", { section: "schedules" }); mainWindow?.show(); mainWindow?.focus(); },
  });
  mainWindow?.webContents.on("did-finish-load", () => { setTimeout(() => { if (mainWindow) replayBrowserState(mainWindow, browserHost, activeChatStreamIds); }, 300); });
}

applyChromiumSwitches({
  target: app.commandLine,
  language: () => loadPreferences(ensureWritableDataDirs(app, { allowCwdFallback: !app.isPackaged }).configDir).language,
  warn: (message, err) => console.warn(message, err instanceof Error ? err.message : String(err)),
});

ensureSingleInstance(app, (argv) => { browserLinks.acceptArgs(argv); mainWindow?.show(); mainWindow?.focus(); }, { dataDir });
// 进程树守护：主进程被强杀/崩溃时，由 Job Object 内核级回收终端/MCP/扩展/后台任务。
startJobGuardForApp({ moduleDir: __dirname, resourcesPath: process.resourcesPath, cwd: process.cwd() });
// macOS 的默认浏览器入口走 open-url；Windows/Linux 走 argv + second-instance。
app.on("open-url", (event, url) => { event.preventDefault(); browserLinks.acceptUrl(url); });

app.whenReady().then(async () => {
  bootTrace.mark("whenReady");
  try {
    const dirs = ensureWritableDataDirs(app, { allowCwdFallback: !app.isPackaged });
    notificationRuntime.setConfigDir(dirs.configDir);
    // 安装包没有控制台：把 error/warn 同时写 <dataDir>/logs/main.log（5MB 轮转）。
    installMainLogIfPackaged(dirs.dataDir, app.isPackaged);
    // 升级前自动备份：版本号变化才执行；失败只记录，不阻断启动。
    runUpgradeBackupSafe(dirs.dataDir, APP_VERSION);
    const stores = createRunStores(dirs.dataDir);
    // 后台任务：应用退出时统一杀进程树，避免留下孤儿构建/dev server。
    const backgroundTasks = new BackgroundTaskManager();
    app.on("will-quit", () => backgroundTasks.killAll());
  // 崩溃取证：原生 AV 进程直接退出，JS 抓不到；先把可捕获的进程/渲染器死亡与未处理异常写盘。
  installMainCrashHooks({ dataDir: dirs.dataDir, version: APP_VERSION, versions: process.versions, platform: process.platform, arch: process.arch, app });
  // 审计落盘：<dataDir>/logs/audit-YYYYMMDD.jsonl（重启可查；失败不影响主流程）
  auditFile = new AuditFileLogger({ dir: path.join(dirs.dataDir, "logs") });
  bootTrace.mark("data-dirs");

  // 协议：服务真实 UI 产物；产物缺失时降级为可读提示页（不白屏）
  installUiProtocolFromApp({
    protocolScheme: PROTOCOL,
    moduleDir: __dirname,
    cwd: process.cwd(),
    resourcesPath: process.resourcesPath,
    handle: (scheme, handler) => protocol.handle(scheme, handler),
    warn: (message) => console.warn(message),
  });
  bootTrace.mark("protocol+ui-dist");

  const core = await createCoreServices({ dirs, appVersion: APP_VERSION, bootTrace, pushToRenderer, safeStorage, isPackaged: app.isPackaged, onAskUser: notificationRuntime.ask });
  const {
    platform, registry, sandbox, secrets, providers, buildLlmFromActive, buildLlmForProvider, memory, askBus, loopRuntime,
    sessions, workspaces, worktreesRoot, bookmarks, shortcuts, resolveSessionRoot, terminals, extensions,
    skills, subagentTasks, mcp, agents, agentStore, reloadAgentProfiles, kernel, runLog, spills, trees, browserGrants, soulLedger, soulGaps,
  } = core; setE2eTerminals(terminals);
  // 内核事件窗口落盘（重进续读）：<dataDir>/kernel-events/<sessionId>.jsonl，见 kernelEventLog.ts。
  const kernelEventLog = installKernelEventLogPersistence({ dataDir: dirs.dataDir, log: kernel.log });
  // 扩展富 UI（沙箱 iframe）：协议处理器只读扩展目录，CSP/realpath 在处理器内校验。
  protocol.handle(EXTENSION_UI_SCHEME, makeExtensionProtocolHandler(extensions));
  let workspaceRoot = core.getWorkspaceRoot(), llmRef = buildLlmFromActive();
  const ruleStats = new RuleStatsStore(path.join(dirs.dataDir, "rules", "stats.json"));
  const ruleHistory = new RuleHistoryStore(path.join(dirs.dataDir, "rules", "history.json"));
  const settingsDeps = {
    ...deps,
    platform,
    ruleStats,
    ruleHistory,
    workspaces,
    dataDir: dirs.dataDir,
    configDir: dirs.configDir,
    workspaceRoot,
    env: process.env,
    appVersion: APP_VERSION,
    pickPath: async (kind: "file" | "directory", title?: string) => {
      const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
        title: title ?? (kind === "directory" ? "选择文件夹" : "选择文件"),
        properties: kind === "directory" ? ["openDirectory", "createDirectory"] : ["openFile"],
      });
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    },
    diagnosticsExtra: () => ({
      auditEntries: auditLog.length,
      auditFile: auditFile?.stats() ?? null,
      tools: registry.list().length,
      agents: agents.list().length,
      memoryEntries: memory.stats().total,
      memoryVector: memory.vectorStats(),
      crashDumps: app.getPath("crashDumps"),
      secretStorageMode: secrets.storageMode(),
    }),
    // 供应商增删改/切换 → 重建 LLM（立即可对话）
    providers,
    secrets,
    // 数据导出/诊断包的入口：打开数据目录、附带 Crashpad minidump。
    openPath: (target: string) => openDirectoryNative(target, (p) => shell.openPath(p)),
    crashDumpsDir: app.getPath("crashDumps"),
    onProvidersChanged: () => {
      llmRef = buildLlmFromActive();
    },
    onProviderCleared: () => {
      llmRef = buildLlmFromActive();
    },
    onProviderSaved: () => {
      llmRef = buildLlmFromActive();
    },
    // 偏好保存 → 应用工作区根 / 记忆库位置
    onPreferencesSaved: (prefs: {
      workspaceRoot?: string;
      memoryStorePath?: string;
      memoryMergeMaxChars?: number; memoryRerankMaxCandidates?: number; memoryRerankMaxCandidateChars?: number;
      desktopScreenOperationEnabled?: boolean;
    }) => {
      const nextRoot = prefs.workspaceRoot?.trim() || process.cwd();
      if (nextRoot !== workspaceRoot) { workspaceRoot = nextRoot; settingsDeps.workspaceRoot = nextRoot; sandbox.setWorkspaceRoot(nextRoot); }
      const nextMemory = prefs.memoryStorePath?.trim() || path.join(dirs.dataDir, "memory", "memory.json"); if (nextMemory !== memory.filePath) void memory.relocate(nextMemory);
      if (prefs.desktopScreenOperationEnabled === false) screenWiring?.runtime.disableDesktop();
      memory.configure({
        mergeMaxChars: prefs.memoryMergeMaxChars,
        rerankMaxCandidates: prefs.memoryRerankMaxCandidates,
        rerankMaxCandidateChars: prefs.memoryRerankMaxCandidateChars,
      });
      // 适配器的候选数与单条字符预算在创建时固化为 policy，保存设置后重建以即时生效。
      memory.setReranker(
        createMemoryReranker(() => llmRef, {
          maxCandidates: prefs.memoryRerankMaxCandidates,
          maxCandidateChars: prefs.memoryRerankMaxCandidateChars,
        }),
      );
    },
    onPermissionsSaved: (permissions: { workspaceRoots: string[] }) => sandbox.setAllowedDirs(permissions.workspaceRoots.map((dir: string) => path.resolve(dir))),
  };
  // 规则守卫缓存：按当前 workspace 的启用规则编译；内容/路径变化才重编译。
  let ruleGuardCache: {
    key: string;
    guards: ReturnType<typeof compileRuleGuards>;
    commandGuards: ReturnType<typeof compileCommandGuards>;
  } | null = null;
  const currentRuleGuards = (workspaceId?: string) => {
    const entries = readRuleEntries(settingsDeps, workspaceId).filter((entry) => entry.enabled && entry.content.trim());
    const key = entries.map((entry) => entry.path + ":" + entry.content).join("\u0000");
    if (ruleGuardCache?.key === key) return ruleGuardCache;
    const sources = entries.map((entry) => ({ id: entry.id, text: entry.content }));
    ruleGuardCache = {
      key,
      guards: compileRuleGuards(sources),
      commandGuards: compileCommandGuards(sources),
    };
    return ruleGuardCache;
  };

  const toolEvidence = new ToolEvidence(memory);
  const autoSkillLastAt = new Map<string, number>(); // 自动技能候选：每会话 10 分钟最多一次，避免刷出低质量草稿。
  const AUTO_SKILL_COOLDOWN_MS = 10 * 60 * 1000;
  // 扩展运行时在 chatService 之后装配；用 ref 让钩子不必重排启动顺序。
  let extensionRuntimeRef: ExtensionRuntime | undefined;
  const treeHistory = createBridgeForSessions(trees, sessions);
  // 内核事件推送：渲染层按 seq 续读 + 投影复原，刷新/新窗口/移动端都能"接上"而不是"重来"。
  const kernelBridge = startKernelBridge({ log: kernel.log, push: pushToRenderer });
  const currentAgent = createCurrentAgent({ configDir: dirs.configDir, agents }); // 当前智能体
  const externalSessions = new ExternalSessionStore(dirs.dataDir); // 外部 CLI 会话 id（重启后续接）
  const chatService = new ChatService({
    kernel,
    spillToolResult: ({ sessionId, toolName, text }) => spills.write({ sessionId, toolName, text }),
    platform,
    registry,
    sandbox,
    loopDebug: process.env.LOOPSOAR_LOOP_DEBUG ? (event, detail) => console.log("[LOOP]", event, detail ?? "") : undefined, // 环境读取留在壳层
    // Agent-Loop 可插拔：统一经 LoopRegistry 运行（内置 loop 失败自动回退安全模式）
    runLoop: (input) => loopRuntime.run(input),
    soulEnabled: () => loadPreferences(dirs.configDir).soulEnabled !== false, // 总开关：关了就不收窄工具面、不提建议
    getSoulSignals: readSoulSignals, // 器魂建议：只读积压，不替 Agent 做事
    ...praxisWiring(soulLedger, () => praxisCardsStore(dirs.dataDir).read()), // 外生卡：落盘 + 12h 过期
    ...soulGapsWiring(soulGaps), // 求索闭环：查不到就攒着，查到就关掉
    agent: () => {
      const active = currentAgent();
      return active ? { name: active.name, role: active.role } : undefined;
    },
    readImageAttachment: (filePath: string) => {
      // 隐私开关：关闭后不读取像素（图片只保留路径），避免「用户以为没发、其实已上传」。
      return readImageAttachmentWithPrivacy(filePath, providers.active(), loadPreferences(dirs.configDir).imageInputEnabled !== false);
    },
    // 规则文件（AGENTS.md）：每次 stream 重新读取；项目规则按会话所属工作区解析。
    getSystemRules: (sessionId?: string) => {
      const rules = currentRulesPrompt(
        settingsDeps,
        sessionId ? sessions.get(sessionId)?.workspaceId ?? undefined : undefined,
      );
      // 智能体的角色提示词（systemPromptAppend）与规则文件同属稳定段：
      // 顺序是「身份 → 定制指令 → 项目规则」，规则永远最后覆盖，避免定制指令盖住硬约束。
      const agentPrompt = currentAgent()?.systemPromptAppend?.trim();
      return agentPrompt ? `${agentPrompt}\n\n${rules}` : rules;
    },
    // 规则守卫：把「不要修改 dist/」这类可判定的规则编译成执行前的拒绝
    guardToolCall: ({ toolName, args, kind, target, sessionId }) => {
      const workspaceId = sessionId ? sessions.get(sessionId)?.workspaceId ?? undefined : undefined;
      const { guards, commandGuards } = currentRuleGuards(workspaceId);
      if (guards.length === 0 && commandGuards.length === 0) return null;
      const decision = guards.length > 0
        ? checkRuleGuards(guards, {
            toolName,
            args,
            kind,
            target,
            workspaceRoot: resolveSessionRoot(sessionId),
          })
        : null;
      if (decision) { ruleStats.record({ text: decision.rule, toolName, target }); return decision; }
      if (kind === "terminal" && commandGuards.length > 0) {
        const command = typeof args.command === "string" ? args.command : typeof args.cmd === "string" ? args.cmd : "";
        const commandDecision = checkCommandGuards(commandGuards, command);
        if (commandDecision) { ruleStats.record({ text: commandDecision.rule, toolName, target: command }); return commandDecision; }
      }
      return null;
    },
    // 记忆召回：按会话所属工作区取相关条目注入 volatile 段（未绑定归 default，绝不跨区）。
    ...createExtensionAgentHooks(() => extensionRuntimeRef),
    onToolCall: (toolName: string, sessionId: string) => {
      stores.traces.begin(sessionId, toolName);
      memory.recordToolUsage(toolName, sessionId);
    },
    // 工具失败证据：同一会话同一工具同一错误连续两次才写 lesson（首次是偶发）。
    onToolResult: (event) => {
      stores.traces.observe(event);
      const workspaceId = sessions.get(event.sessionId)?.workspaceId ?? undefined;
      void toolEvidence
        .observe({ ...event, ...(workspaceId ? { workspaceId } : {}) })
        .then((result) => {
          if (result.lesson) pushToRenderer("memory:updated", { action: "tool-lesson", added: 1, total: memory.stats().total });
        })
        .catch(() => {});
    },
    getMemoryFor: (text: string, sessionId?: string) =>
      memory.recallPrompt(text, (sessionId ? sessions.get(sessionId)?.workspaceId : null) ?? "default"),
    // 技能：独立子系统，只注入 SKILL.md 文本（不提供工具）
    getSkillPrompt: (text: string) => skills.promptFor(text),
    // 自动候选：显式开启 + 每会话 10 分钟节流；只写默认禁用的草稿，不影响本轮结果
    onTurnComplete: ({ sessionId, userText, result }) => {
      // 回合结束：关闭当前检查点组（快照保留），落一条 turn trace，并把本轮写进会话树（可分支）。
      closeTurn(stores, sessionId, result.usage, result.status, providers.active());
      treeHistory.recordTurn({ sessionId, userText, finalText: result.finalText });
      notificationRuntime.turn({ sessionId, userText, result });
      if (loadPreferences(dirs.configDir).skillAutoCandidate !== true) return;
      const key = sessionId || "default";
      const now = Date.now();
      if (now - (autoSkillLastAt.get(key) ?? 0) < AUTO_SKILL_COOLDOWN_MS) return;
      const candidate = maybeAutoSkillCandidate(
        {
          status: result.status,
          toolCalls: result.usage.toolCalls,
          userText,
          finalText: result.finalText,
        },
        skills,
      );
      // 设置页监听 skills:updated：自动候选无需重开设置即可出现。
      if (candidate) { autoSkillLastAt.set(key, now); pushToRenderer("skills:updated", { action: "auto-candidate", id: candidate.id }); }
    },
    // 扩展声明式指令：仅启用扩展，注入 volatile 段；不提供工具/代码执行
    getExtensionPrompt: () => extensions.instructionsPrompt(),
    // 权限策略：设置面板保存后即时生效
    permissionPolicy: () => loadPermissions(dirs.configDir),
    // 敏感步骤（登录/支付/不可撤销）始终强制确认；用户在设置里显式关闭才放行（缺省 true）
    sensitiveAlwaysConfirm: () => loadPreferences(dirs.configDir).sensitiveAlwaysConfirm !== false,
    // 工具执行前按会话切换沙箱根（工作区 / worktree，后台会话也不串根）
    resolveWorkspaceRoot: (sessionId?: string) => resolveSessionRoot(sessionId),
    // 供应商：设置面板保存后即时生效
    getLlm: (sessionId?: string) => buildLlmFromActive(sessionId) ?? llmRef,
    // 会话历史：按本次请求的 sessionId 读该会话消息（后台会话不串台；回滚后同样生效）
    // 会话历史：优先会话树（跟随活动叶子 → 切分支立刻生效），树为空时逐字回退线性 SessionStore。
    getHistory: (sessionId?: string) => treeHistory.getHistory(sessionId),
    getContextWindow: () => resolveModelContextWindow(providers.active()),
    getContextCompressRatio: () => loadPreferences(dirs.configDir).contextCompressRatio ?? 0.75,
    getModelVision: () => resolveModelVision(providers.active(), loadPreferences(dirs.configDir).imageInputEnabled !== false),
    // 当前模型最大输出：请求 max_tokens 的唯一来源（Anthropic thinking 预算会据此收敛）
    getMaxOutputTokens: () => {
      const active = providers.active();
      const spec = active?.models?.find((m) => m.id === active.model);
      return spec?.maxOutput;
    },
    // stable 段日志：同输入下必须 changed=false；true 仅表示规则/身份合法变更
    onStableSegment: ({ sessionId, changed, length }) => {
      console.info(`[stable] session=${sessionId} changed=${changed} length=${length}`);
    },
    // Agent 请求上限（设置 · 通用）
    getAgentLimits: () => {
      const prefs = loadPreferences(dirs.configDir);
      return {
        maxRounds: prefs.agentMaxRounds,
        maxToolCalls: prefs.agentMaxToolCalls,
        repeatToolWarnAt: prefs.agentRepeatToolWarn,
        repeatToolStopAt: prefs.agentRepeatToolStop,
      };
    },
    // 模式 × 会话：plan=只读、build=默认白名单；再叠加会话级浏览器控制（剔除 BROWSER_AGENT_TOOLS）。
    getToolAllowlist: (mode?: "build" | "plan", sessionId?: string, userText?: string) => {
      const base =
        mode === "plan"
          ? registry
              .list()
              .filter((t) => t.permissions.read && !t.permissions.write && !t.permissions.terminal && !t.permissions.network && t.name !== "screen_operate")
              .map((t) => t.name)
          : currentAgent()?.toolAllowlist;
      const id = sessionId ?? sessions.currentId();
      // 未知会话 / 读不到 → 关闭（fail-closed）：幽灵会话不该意外获得浏览器控制权。
      const browserControl = id ? sessions.get(id)?.browserControl === true : false;
      // 关闭时剔除浏览器工具；base 为 undefined 时由 resolveToolSurface 用注册表全集重构名单。
      const resolved = resolveToolSurface({
        base,
        allNames: registry.list().map((t) => t.name),
        exclude: browserControl ? [] : [...BROWSER_AGENT_TOOLS],
      });
      // 技能声明了 allowed-tools 时再收窄（多个命中技能取并集；未声明不动）。
      return skills.limitToolSurface(userText, filterRemoteMcpForLocalTask({ names: resolved ?? registry.list().map((t) => t.name), tools: registry.list(), userText }));
    },
    onPermissionRequest: (request) => pushToRenderer("perm:request", request),
    onPermissionResolved: (requestId) => pushToRenderer("perm:resolved", { requestId }),
  });
  bootTrace.mark("chat-service");

  // 浏览器宿主：会话级标签组，WebContentsView 懒创建 + 布局对齐；初始会话取最近一次使用。
  let initialSessionId = sessions.currentId() ?? sessions.newSession().sessionId;
  // 启动即把当前会话补绑活动工作区（旧会话/首启会话都落进"文件夹"）
  if (!sessions.get(initialSessionId)?.workspaceId && workspaces.activeId()) sessions.setWorkspaceId(initialSessionId, workspaces.activeId());
  /** 用户标签 + 任务快照统一落盘（旧 browser-user-tabs.json 仅作迁移读取）。 */
  const browserStates = new BrowserStateStore(path.join(dirs.dataDir, "browser-state.json"));
  const closedTabStore = new ClosedTabStore(path.join(dirs.dataDir, "closed-tabs.json"), 0); // 上限 40，debounce 0
  // 旧版本可能把 task 标记写丢，但任务工作区快照还在：有 agentBound 页的会话必然曾是任务，
  // 启动时补回标记，避免「有折叠工作区但会话列表没有任务徽标」。
  for (const [taskSessionId, state] of browserStates.entries()) {
    if (taskSessionId === USER_TABS_SESSION) continue;
    if (!state.tabs.some((tab) => tab.agentBound === true)) continue;
    if (sessions.get(taskSessionId) && !sessions.isTask(taskSessionId)) sessions.setTask(taskSessionId, true);
  }
  const legacyUserTabsFile = path.join(dirs.dataDir, "browser-user-tabs.json");
  const browserStatePersistence = createBrowserStatePersistence({ sessions, browserStates, userTabsSession: USER_TABS_SESSION });
  const { tabSaveTimers, cancel: cancelBrowserStateSave, queue: queueBrowserStateSave } = browserStatePersistence;
  /**
   * 任务分支状态机：把「首次动作 → 回合结束过户 → 崩溃恢复」收进一个所有者。
   * 状态（待分支/分支点/落盘记录/回合起点）不再散落在启动闭包里。
   */
  const taskForks = new TaskForkCoordinator({
    sessions,
    browserStates,
    file: path.join(dirs.dataDir, "pending-task-forks.json"),
    browserHost: () => browserHost,
    push: pushToRenderer,
    cancelStateSave: cancelBrowserStateSave,
    onSourceMoved: (from, to) => {
      if (initialSessionId === from) initialSessionId = to;
    },
  });
  // 全局浏览器历史（跨标签/跨会话共享）：持久化 <dataDir>/browser-history.json；
  // 上限 500、按 URL 去重合并；每次成功访问即原子落盘（退出前无需额外 flush）。
  const browserHistory = new BrowserHistoryStore(path.join(dirs.dataDir, "browser-history.json"));
  // 浏览器扩展（Chrome/Edge 系）：安装目录 <dataDir>/browser-extensions；开机异步加载。
  const browserExtensions = new BrowserExtensionHost({
    rootDir: path.join(dirs.dataDir, "browser-extensions"),
    api: session.fromPartition(SESSION_PARTITION).extensions as unknown as ExtensionApiLike,
  });
  browserExtensionsHost = browserExtensions;
  void browserExtensions.loadAll().catch(() => undefined);
  // 浏览器工具栏浮层：独立子窗口渲染（天然浮在原生网页视图之上，不再需要隐藏网页）
  const chromePopover = createChromePopoverManager({
    getMainWindow: () => mainWindow,
    loadUrlFor: (kind, lang, params) =>
      `${PROTOCOL}://app/index.html?popover=${kind}${lang ? `&lang=${encodeURIComponent(lang)}` : ""}${params?.tabId ? `&tabId=${encodeURIComponent(params.tabId)}` : ""}${params?.url ? `&url=${encodeURIComponent(params.url)}` : ""}`,
    preloadPath: preloadPath(),
    // 浮层关闭（Esc/失焦/hover 离开/切 kind）→ 通知渲染层同步状态，支持「已展开时点击一次即收起」
    onClosed: () => pushToRenderer("chrome:popoverClosed", {}),
    additionalArguments: [
      `--loopsoar-bindings=${JSON.stringify(buildPreloadBindings(CHANNEL_BINDINGS))}`,
      `--loopsoar-events=${JSON.stringify(EVENTS)}`,
    ],
  });
  // Agent 会话栏「独立窗口」（真·窗口化）：无 parent 的顶层系统窗口，可拖动/缩放/最小化/贴边，
  // 主窗口隐藏侧栏、网页铺满；与 chromePopover（悬停浮层子窗口）刻意区分，不要合并。
  const agentWindowManager = createAgentWindowManager({
    // 独立 56px 图标窗口：静态页，只画 logo + 拖动/还原，不加载整个 App（避免多余订阅/初始化）。
    iconUrlFor: () => `${PROTOCOL}://app/icon.html`,
    loadUrlFor: (sessionId) =>
      `${PROTOCOL}://app/index.html?mini=1${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`,
    preloadPath: preloadPath(),
    icon: iconPath(),
    // 最小化=缩成图标按钮（Slime 同款）；图标模式切换通知渲染层切换「图标视图/会话视图」
    onIconModeChange: (icon) => pushToRenderer("chrome:agentWindowIconMode", { icon }),
    // 最小化/还原衔接：窗口截图交给渲染层做「内容连续」的过渡（避免大 UI 逐帧重排掉帧）。
    onTransition: (payload) => pushToRenderer("chrome:agentWindowTransition", payload),
    additionalArguments: [
      `--loopsoar-bindings=${JSON.stringify(buildPreloadBindings(CHANNEL_BINDINGS))}`,
      `--loopsoar-events=${JSON.stringify(EVENTS)}`,
    ],
    // 不传 onClosed：registerAgentWindowDomain 内部已订阅并 push chrome:agentWindowClosed（避免双推）
    // 贴边：会话栏窗口默认贴主窗口右缘、顶部对齐浏览器视图（坐标随主窗口移动/缩放实时更新）。
    getMainWindowContentBounds: () => {
      try {
        return mainWindow && !mainWindow.isDestroyed() ? mainWindow.getContentBounds() : null;
      } catch {
        return null;
      }
    },
  });
  agentWindow = agentWindowManager;
  devToolsPanel = new BrowserDevToolsPanel({ getWindow: () => mainWindow, onOpenChange: (open) => pushToRenderer("chrome:devToolsPanel", { open }) });
  const documents = createDocumentRuntime({ getHost: () => browserHost, dataDir: dirs.dataDir, notify: (message) => pushToRenderer("ui:notice", { message }) });
  screenWiring = createDesktopScreenWiring({ getDesktopEnabled: () => loadPreferences(dirs.configDir).desktopScreenOperationEnabled !== false, getWindow: () => mainWindow, getBrowserHost: () => browserHost, getModel: () => { const active = providers.active(); return active ? { ...active, vision: resolveModelVision(active, loadPreferences(dirs.configDir).imageInputEnabled !== false) } : null; }, createLlm: (sessionId) => { const active = providers.active(); return active ? buildLlmForProvider(active, sessionId, { maxRetries: 0, redirect: "error" }) : undefined; }, getPolicyContext: (sessionId) => screenBrowserPolicyContext({ browserControl: sessions.get(sessionId)?.browserControl === true, permissions: () => loadPermissions(dirs.configDir), grants: () => browserGrants.policyGrants() }), getPointer: () => agentPointer, getDesktopPointer, toDipRect: (rect) => screen.screenToDipRect(null, rect), encodeJpegNative: encodeElectronNativeBitmapJpeg, reportError: (code) => console.warn(`[screen] run failed code=${code}`) });
  browserHost = createElectronBrowserHost(
    () => mainWindow,
    (url) => {
      // 只把真实网页转新标签：about:blank 等弹窗占位忽略，避免凭空多出「新标签页」。
      if (!/^https?:\/\//i.test(url)) return;
      // 网页按钮可能默认 target=_blank；必须开在“当前可见会话”，否则在搜索页/用户标签里
      // 新页会落进后台 chat 会话组，用户看到的就是点击没反应。
      void browserHost?.newTabInVisibleSession(url);
    },
    {
      initialSessionId,
      // 白名单根必须与写侧同根（受限会话下 userData 会降级）；devTools 面板一并装配。
      dataDir: dirs.dataDir, devToolsPanel: devToolsPanel ?? undefined,
      onScreenView: (binding) => screenWiring?.runtime.attachView(binding),
      onSessionStateChanged: queueBrowserStateSave,
      onClosedTabsChanged: (entries) => closedTabStore.save(entries),
      // 成功访问（应用内导航/网页内跳转/新标签首屏）→ 追加全局历史
      onVisited: (visit) => {
        browserHistory.record(visit);
      },
      // 标题迟到 → 刷新同 URL 条目标题（不新增访问）
      onTitleChanged: (url, title) => {
        browserHistory.updateTitle(url, title);
      },
      // 图标迟到 → 刷新同 URL 条目图标（不新增访问）
      onFaviconChanged: (url, favicon) => {
        browserHistory.updateFavicon(url, favicon);
      },
      // Agent 首次动手 → 会话升级为「浏览器任务」：列表专属标记，关页不退回普通会话。
      onTaskCreated: (sessionId) => taskForks.markBrowserAction(sessionId),
      // 首次动作克隆出可见页面：光标从这一刻起常驻，直到本轮结束。
      onAgentActing: (sessionId) => holdPointerForAgent(sessionId),
      // 网页里拖入 Office 文档：file:// 导航前接管，转 PDF 后用预览标签打开。
      onLocalFileDrop: documents.onDrop,
      // 网页视图几何（单源）：覆盖指针贴住网页区域；没有可见网页时传 null → 覆盖层隐藏。
      onViewLayout: (rect) => {
        lastViewRect = rect;
        syncPointerArea();
        // 页面加载完成/切到前台时，若这一轮还在跑，把常驻光标补上（克隆页往往晚于轮次开始才可见）。
        if (rect && browserHost && agentTurnSessions.has(browserHost.currentSessionId())) holdPointerForAgent(browserHost.currentSessionId());
      },
      // 广告/追踪拦截开关跟随偏好（默认开；设置里改动即时生效）
      isAdBlockEnabled: () => loadPreferences(dirs.configDir).adBlockEnabled ?? true,
      // 点原生网页 = 点了「列表外」：通知渲染层收起按钮展开的浮层（DOM 收不到该区域 pointerdown）
      onViewFocused: () => {
        chromePopover.close();
        pushToRenderer("chrome:dismissPopovers", {});
      },
      // 网页焦点下的 Ctrl+T/W/R/M、Ctrl+Shift+T/K：网页视图有独立焦点，主窗口收不到，由宿主转发给渲染层执行与主窗口完全相同的标签动作。
      onBrowserShortcut: (action) => pushToRenderer("browser:shortcut", { action }),
    },
  ); screenWiring.runtime.bindBrowserHost(browserHost); browserHost.setOverlayOpen(true); // 启动面板放行前先隐藏原生网页视图，避免恢复页面在启动期乱闪。
  // 崩溃/中途退出恢复：首次动作后没来得及 fork 的任务，在启动时补完或清掉孤儿任务标记。
  taskForks.recover();

  // 出网守卫注入「Agent 标签」判定：Agent 任务标签默认不得访问回环地址（用户标签不受影响），与 web_fetch 的
  // allowLoopback:false 对齐；E2E/开发可用 LOOPSOAR_ALLOW_LOOPBACK=1 放开。放在启动恢复之前：恢复出来的任务页加载时就要按新策略判定。
  setAgentTabPredicate((id) => browserHost?.isAgentWebContents(id) ?? false);

  // 启动恢复：全局用户标签独立于会话；会话只恢复 Agent 工作区（agentBound 标签）。
  let bootUserState: PersistedBrowserState | null = null;
  try {
    bootUserState = browserStates.get(USER_TABS_SESSION);
    if (!bootUserState && fs.existsSync(legacyUserTabsFile)) bootUserState = sanitizeBrowserState(JSON.parse(fs.readFileSync(legacyUserTabsFile, "utf8")));
  } catch {
    // 文件损坏：当作没有用户标签
  }
  const bootBrowserState = browserStates.get(initialSessionId) ?? sessions.getBrowserState(initialSessionId);
  const bootTaskState = bootBrowserState && bootBrowserState.tabs.some((tab) => tab.agentBound === true)
    ? { ...bootBrowserState, tabs: bootBrowserState.tabs.filter((tab) => tab.agentBound === true) }
    : undefined;
  browserHost.restoreClosedTabs(closedTabStore.load());
  void (async () => {
    if (bootUserState) await browserHost.restoreUserTabs(bootUserState);
    await browserHost.switchSession(initialSessionId, bootTaskState).catch(() => []);
    // 普通会话启动时显示用户全局标签；任务会话显示自己的工作区。
    if (!sessions.isTask(initialSessionId)) browserHost.showUserTabs();
    // 必须按「当前可见组」取标签：switchSession 返回的是会话自己的标签（普通会话为空），
    // 直接用会把标签栏清空、只留下网页（用户实测的「有网页无标签」）。
    pushToRenderer("browser:tabs", { tabs: browserHost?.listTabs(browserHost?.visibleSessionId()) ?? [], visibleSession: browserHost?.visibleSessionId() });
  })();
  bootTrace.mark("browser-host");
  // 注：全局历史补记（browser-history.json 的同步落盘）已移到首帧后的 deferred 启动任务里，见 runDeferredBootTasks。
  /**
   * Agent 打开网页前的「会话窗口布局」应用（第二阶段 Slice E · 功能②，E2 修订）。
   *
   * 用户决定（m00974）：不再每次打开网页都弹窗询问。默认布局在**首次启动向导**里选一次，
   * 之后随时可在「设置 · 通用 → Agent 打开网页时的窗口布局」修改。因此本钩子只做三件事：
   *   1. 读偏好；keep → 完全不动窗口（用户自己摆）；
   *   2. docked / agentWindow → pushToRenderer("chrome:applyLayout")，渲染层执行真正窗口动作；
   *   3. 同一会话已经应用过同一布局 → 不重复推（避免每次导航都动窗口）。
   */
  const appliedLayoutBySession = new Map<string, "docked" | "agentWindow" | "keep">();
  /**
   * 接管锁提示文案：主进程拿不到渲染层词典，这里按偏好语言保留一份
   * （与 UI 的 browser.agentLockedHint 同义；改文案时两处一起改）。
   */
  const userLockLabel = (): string =>
    loadPreferences(dirs.configDir).language.startsWith("en") ? "The agent is operating this page · stop the session to take over" : "Agent 正在操作此页面 · 停止会话后可自行操作";
  /** 控制权状态机 → 接管锁：状态是唯一事实，锁只是影子（用户接管后本轮结束不会解锁）。 */
  const browserControls = createBrowserControlBridge({ lock: (sid, locked, label) => browserHost?.lockForSession(sid, locked, label) ?? Promise.resolve(), label: () => userLockLabel(), screenMode: (sid) => screenWiring?.runtime.isScreenAgent(sid) === true });

  const beforeOpenBrowserPage = async (input: { sessionId?: string; url: string }) => {
    // 没有会话（草稿态）就读不到 browserControl；且此时 browser_* 工具本就不可见，直接放行。
    const sessionId = input.sessionId;
    if (!sessionId) return { proceed: true };
    const session = sessions.get(sessionId);
    if (!session || session.browserControl !== true) return { proceed: true };
    const layout = loadPreferences(dirs.configDir).browserOpenLayout ?? "docked";
    if (layout === "keep") return { proceed: true };
    if (appliedLayoutBySession.get(sessionId) === layout) return { proceed: true };
    appliedLayoutBySession.set(sessionId, layout);
    pushToRenderer("chrome:applyLayout", { mode: layout, sessionId, reason: "preference" });
    return { proceed: true };
  };

  // Agent 浏览器工具：在浏览器宿主创建后注册；CDP 模式（显式 env）下工具面走 CdpBrowserBackend，原生标签 UI 仍由 BrowserHost 提供。
  remoteBrowserBackend = createCdpBrowserBackendFromEnv();
  if (remoteBrowserBackend) console.log(`[Loopsoar] 浏览器工具使用 CDP 后端：${process.env.LOOPSOAR_BROWSER_CDP_ENDPOINT}`);
  registerBrowserTools(registry, () => remoteBrowserBackend ?? browserHost, resolveSessionRoot, { screenLease: screenWiring!.lease,
    beforeOpenPage: beforeOpenBrowserPage,
    // 敏感步骤二次确认：策略层只看到 target（多为 #e12），只有定位后拿到真实文案才判得出
    // 「立即支付 / 确认转账」。返回 false（含取消/超时/异常）= 不点击（fail-closed）。
    confirmSensitive: async ({ sessionId, tool, label, reason, url }) => {
      try {
        const answer = await askBus.request({
          question: `Agent 准备在网页上执行敏感操作：「${label}」。这一步不可撤销，确认要执行吗？`,
          options: ["确认执行", "取消"],
          allowFreeText: false,
          // 给用户留足阅读时间；到期由渲染层自动收起（不会留下一个点了也没用的弹窗）。
          timeoutMs: 180_000,
          // 会话归属：后台会话的确认只在对应会话里显示，不抢用户当前界面。
          sessionId,
          kind: "sensitive",
          title: "敏感操作确认",
          detail: [
            { label: "操作", value: tool },
            { label: "目标", value: label },
            { label: "原因", value: reason },
            ...(url ? [{ label: "页面", value: url }] : []),
          ],
        });
        if (answer.cancelled) return false;
        // 渲染层回填稳定 token "confirm"：按钮文案走 i18n，不能拿中文文案当判据
        // （否则英文界面下「Confirm」会被判成拒绝）。
        const value = (answer.answer ?? "").trim();
        return value === "confirm" || value.includes("确认");
      } catch {
        return false;
      }
    },
    // 视觉层：Agent 的「鼠标」画在应用级覆盖窗口里（网页 DOM 零注入）。
    pointer: {
      moveTo: (x, y) => agentPointer?.moveTo(x, y),
      highlight: (rect) => agentPointer?.highlight(rect),
      click: (x, y) => agentPointer?.click(x, y),
      chip: (text) => agentPointer?.chip(text),
    },
    visionEnabled: () => resolveModelVision(providers.active(), loadPreferences(dirs.configDir).imageInputEnabled !== false),
  }, createBrowserPolicySource({ permissions: () => loadPermissions(dirs.configDir), grants: () => browserGrants.policyGrants() }));
  registerTerminalTools(registry, resolveSessionRoot);
  registerBackgroundTerminalTools(registry, backgroundTasks, resolveSessionRoot);
  registerPlanTools(registry);  registerFileTools(registry, resolveSessionRoot, stores.checkpoints);  registerChartTools(registry, resolveSessionRoot);
  registerFileOpsTools(registry, resolveSessionRoot); // 批量读 + 版本校验写
  registerTraceTools(registry, stores.traces);
  registerSoulDomain({ ...deps, soulLedger }); // 小芽账本通道

  registerSoulToolsFor({ registry, platform, resolveSessionRoot, ledger: soulLedger, executeInActiveTab: (c) => browserHost?.executeInActiveTab(c) ?? Promise.resolve(null) }); // praxis_check
  registerDocumentTools(registry);
  registerPdfTools(registry);
  registerOfficeTools(registry);
  registerOfficeConvertTools(registry);
  registerSkillTools(registry, skills);
  registerSubagentTools(registry, createChatSubagentRunner(chatService, registry), subagentTasks);
  // 记忆工具（设置·记忆同源数据）：读工具 plan 可用，写工具按 sandbox L2 确认
  registerMemoryTools(registry, memory, {
    workspaceIdForSession: (sessionId?: string) =>
      (sessionId ? sessions.get(sessionId)?.workspaceId : null) ?? "default",
    // E-M2：命中即刷新面板/图谱，节点激活上升后由图组件做脉冲反馈。
    onSearchUsed: () => pushToRenderer("memory:updated", { action: "used" }),
  });
  // 联网搜索工具：走注入的 platform.net.request（SSRF/DNS 钉扎），引擎来自偏好
  registerSearchTools(registry, {
    getEngine: () => loadPreferences(dirs.configDir).searchEngine,
    getPlatform: () => platform,
    getMaxResults: () => 5,
  });
  // 询问用户工具：挂起等待真人回答（弹窗）
  registerAskTools(registry, askBus); registerScreenAgentTools(registry, { askBus, runtime: screenWiring!.runtime, getDesktopEnabled: () => loadPreferences(dirs.configDir).desktopScreenOperationEnabled !== false });
  // 注意：sandbox.syncKnownTools 必须放在**全部**工具注册之后（见下方浏览器状态面），
  // 否则后注册的工具会被沙箱判成「未知工具名」——这正是 browser_cookies / downloads /
  // diagnostics / upload 曾经全部失效的根因。
  bootTrace.mark("tools-registered");

  /** 退出前全量落盘（标签 + 最近关闭）；实现见 browserStateFlush。 */
  const saveAllBrowserStates = (): void =>
    flushBrowserStatesOnExit({ sessions, browserHost, browserStates, closedTabStore, tabSaveTimers, userTabsSession: USER_TABS_SESSION });
  // 下载管理：目录跟随偏好（downloadDir，留空=系统下载目录），变更推送 UI
  const downloads = new DownloadsBridge(() => loadPreferences(dirs.configDir).downloadDir ?? "", () => pushToRenderer("browser:downloads", { downloads: downloads.list() }), documents.handleDownload, (webContents) => browserHost?.handleDownloadSource(webContents.id));
  registerBrowserDataRuntime(registry, () => browserHost, downloads, resolveSessionRoot, (url: string) => session.fromPartition(SESSION_PARTITION).cookies.get({ url }));
  instrumentBrowserActivity(registry, BROWSER_AGENT_TOOLS, pushToRenderer);
  // 所有工具注册完毕后再同步一次：同步点必须晚于最后一个 register*，否则新工具在沙箱里是「未知工具」。
  sandbox.syncKnownTools(registry.list().map((t) => t.name));
  registerRuntimeDomain(deps); registerKernelDomain({ ...deps, kernel, runLog, tree: trees });
  registerWorkspaceDomain({
    ...deps,
    openPath: (target: string) => shell.openPath(target),
    workspaces,
    sessions,
    worktreesRoot,
    pickFolder: async () => {
      const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
        title: "选择工作区文件夹",
        properties: ["openDirectory", "createDirectory"],
      });
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    },
  });
  installAgentsWiring({ ...deps, configDir: dirs.configDir, agents, agentStore, reloadAgentProfiles, push: pushToRenderer });
  registerSettingsDomain(settingsDeps); installRemoteGateway({ dataDir: dirs.dataDir, configDir: dirs.configDir, version: APP_VERSION, sessions, kernel, chat: chatService, captureScreen: captureScreenWithElectron, screenActive: () => screenWiring?.runtime.isActive() === true, runLog, providers, workspaces, effort: () => loadPreferences(dirs.configDir).reasoningEffort || null, asks: { list: () => askBus.list(), respond: (input: { requestId: string; answer?: string; selected?: string[] }) => askBus.resolve(input.requestId, { ...(input.answer ? { answer: input.answer } : {}), ...(input.selected && input.selected.length > 0 ? { choices: input.selected } : {}) }) }, applyLaunchAtLogin: (enabled: boolean) => { applyLoginItem(app, enabled, { name: APP_ID, ...(app.isPackaged ? {} : { path: process.execPath, args: ["--no-sandbox", fileURLToPath(import.meta.url)] }) }); }, allowedRoots: () => { const ws = loadPreferences(dirs.configDir).workspaceRoot; return ws ? [ws] : [dirs.dataDir]; }, prefs: () => loadPreferences(dirs.configDir) });
  const ruleCandidates = new RuleCandidateStore(path.join(dirs.dataDir, "rules", "candidates.json"));
  installSoulSignalsFrom({ rules: ruleCandidates, skills, memory, gaps: soulGaps }); // 建议信号源（store 晚于 ChatService）
  // 引擎总览：机器现状 + 小芽摘要（同一时刻采样；读不到就当没有）。
  installEngineDomain({ ...deps, kernel, loopRuntime, registry, sessions, runLog, spills, soulLedger, soulGaps, memory, skills, providers, rules: ruleCandidates, dataDir: dirs.dataDir, soulSignals: readSoulSignals, version: APP_VERSION, hasKey: (id) => secrets.has(id), startElapsed: () => bootTrace.elapsed() });
  registerRuleLearningDomain({
    ...deps,
    dataDir: dirs.dataDir,
    store: ruleCandidates,
    history: ruleHistory,
    workspaces,
    sessions,
    evidenceFor: (sessionId) => toolEvidence.recentFailures(sessionId),
    review: (messages) => reviewSessionRules(buildLlmFromActive() ?? llmRef, messages),
    push: pushToRenderer,
  });
  const chatDeps = registerChatDomain({
    ...deps,
    chatService,
    push: pushToRenderer,
    memory,
    sessions,
    ...externalCliWiring({ currentAgent, sessions: externalSessions, resolveCwd: resolveSessionRoot, getHistory: (id) => sessions.loadMessages(id) ?? [] }), // 外部 CLI 执行器
    ruleLearning: { observe: (input) => ruleCandidates.observe({ ...input, evidence: toolEvidence.recentFailures(input.sessionId) }) },
    shouldAutoCapture: () => loadPreferences(dirs.configDir).memoryAutoCapture, restoreFiles: (sessionId, checkpointId) => stores.checkpoints.restore(sessionId, resolveSessionRoot(sessionId), checkpointId),
    getActiveWorkspaceId: () => workspaces.activeId(),
    getDefaultWorkspaceId: () => {
      const items = workspaces.list();
      return items.find((item) => item.name === "默认工作区")?.id ?? workspaces.activeId();
    },
    // 本轮回复模型快照（会话持久化用，历史悬停显示真实模型）
    getModelInfo: () => {
      const active = providers.active();
      return active ? { provider: active.provider, model: active.model } : undefined;
    },
    /**
     * 「Agent 工作区」接管锁（Slice H）：一轮对话期间锁住该会话里 Agent 绑定/操作过的网页，
     * 结束或用户停止后解锁。锁由壳层下发，因此后台会话、独立小窗、无窗口都成立。
     */
    onTurnStarted: (sessionId) => {
      taskForks.onTurnStarted(sessionId);
      // 呼吸灯也按「轮次」而不是单次工具调用：工具执行只有几百毫秒，用户根本看不到。
      if (!browserHost) return;
      // 没有开启浏览器控制的会话本来就没有 Agent 网页：锁了只会挡住用户自己开的页面。
      if (sessions.get(sessionId)?.browserControl !== true) return;
      agentTurnSessions.add(sessionId);
      browserControls.acquire(sessionId, userLockLabel());
      // 虚拟光标常驻：本轮开始就亮出来（页面随后才可见时由 setArea 补显示），
      // 让用户一直能看到「Agent 的鼠标」而不是只闪一下。
      holdPointerForAgent(sessionId);
    },
    onTurnSettled: (sessionId) => {
      taskForks.onTurnSettledStart(sessionId);
      agentTurnSessions.delete(sessionId);
      browserControls.release(sessionId);
      if (pointerHeldSession === sessionId) { pointerHeldSession = null; agentPointer?.hold(false); }
      // 首次动作的任务化延迟到回合结束：这时 append 刚把本轮回复写进原会话，
      // 分支能完整带上「Agent 控制发生时的会话阶段」，原会话则恢复为普通讨论。
      // 分支点、过户、落盘、状态搬运全部由 TaskForkCoordinator 负责（见 taskForks.ts）。
      taskForks.settle(sessionId);
    },
    // 会话即浏览器"文件夹"：切会话 = 切左侧标签组；先由 host 保存旧会话状态，再恢复目标会话
    onSessionOpened: async (sessionId, requestedWorkspaceId) => {
      screenWiring?.runtime.revokeOtherSessions(sessionId, "SESSION_CHANGED");
      // 用户切走正在操作的会话：覆盖层光标不该停在新会话的网页上（Agent 仍在后台跑）。
      // 换会话时松开指针：否则旧会话的光标会跟着新会话一起动。
      if (pointerHeldSession && pointerHeldSession !== sessionId) { pointerHeldSession = null; agentPointer?.hold(false); }
      const sessionData = sessions.get(sessionId);
      if (requestedWorkspaceId === undefined) {
        // 旧会话补绑工作区：首次打开时归属当前活动工作区
        if (!sessionData?.workspaceId && workspaces.activeId()) {
          sessions.setWorkspaceId(sessionId, workspaces.activeId());
        }
      } else if (requestedWorkspaceId) {
        // 明确指定工作区的新会话：绑定并在后续切换时成为活动工作区
        sessions.setWorkspaceId(sessionId, requestedWorkspaceId);
      } // null = 暂不归属，等首次对话自动落默认工作区
      // 当前会话的工作区成为活动工作区：新会话默认落在同一"文件夹"
      const boundWorkspaceId = sessions.get(sessionId)?.workspaceId;
      if (boundWorkspaceId && workspaces.activeId() !== boundWorkspaceId) workspaces.select(boundWorkspaceId);
      if (!browserHost) return;
      // 打开会话不再自动恢复它上次的网页（用户 m03744：进会话不该被网页拖住）。
      // 唯一例外是「任务会话」（浏览状态里有 Agent 绑定标签）——折叠工作区是任务本体，
      // 打开任务时恢复其页面属于预期；普通会话保持空白，只显示对话。
      const saved = browserStates.get(sessionId) ?? sessions.getBrowserState(sessionId) ?? undefined;
      const isTaskSession = sessions.isTask(sessionId) || saved?.tabs.some((tab) => tab.agentBound === true) === true;
      const taskState = isTaskSession && saved
        ? { ...saved, tabs: saved.tabs.filter((tab) => tab.agentBound === true) }
        : undefined;
      await browserHost.switchSession(sessionId, taskState);
      pushVisibleTabsSnapshot(browserHost, pushToRenderer);
    },
    onSessionDeleting: async (sessionId) => {
      terminals.closeSession(sessionId);
      // E-M1：删除会话 → 压缩成一条 episode（游离层原料）；失败不阻断删除。
      try {
        const already = memory
          .list({ includeInvalidated: true })
          .some((fact) => fact.category === "episode" && fact.provenance?.sessionId === sessionId);
        if (!already) {
          const meta = sessions.get(sessionId);
          const episode = buildSessionEpisode({
            sessionId,
            title: meta?.title,
            workspaceId: meta?.workspaceId ?? undefined,
            messages: sessions.loadMessages(sessionId) ?? [],
          });
          if (episode) await memory.add(episode);
        }
      } catch (err) {
        console.warn("[Loopsoar] 会话记忆压缩失败（已忽略）：", err);
      }
      const worktree = sessions.getWorktree(sessionId);
      if (!worktree) return;
      await removeWorktree({
        repoRoot: worktree.repoRoot,
        worktreesRoot,
        worktreePath: worktree.path,
        branch: worktree.branch,
        force: true,
        deleteBranch: true,
      }).catch(() => undefined);
      sessions.setWorktree(sessionId, null);
    },
    onSessionDeleted: async (sessionId, nextSessionId) => {
      screenWiring?.runtime.revokeSession(sessionId, "SESSION_DELETED");
      // 会话删除即撤销该会话的全部「总是允许」，避免残留授权影响后续复用同名会话。
      sandbox.clearSessionApprovals(sessionId);
      browserStates.delete(sessionId);
      if (!browserHost) return;
      await browserHost.deleteSession(sessionId).catch(() => undefined);
      if (nextSessionId) { // 只恢复任务会话的页面；普通会话只切会话，不拖出网页。
        const nextSaved = browserStates.get(nextSessionId) ?? sessions.getBrowserState(nextSessionId) ?? undefined;
        const nextTask = sessions.isTask(nextSessionId) || nextSaved?.tabs.some((tab) => tab.agentBound === true) ? nextSaved : undefined;
        await browserHost.switchSession(nextSessionId, nextTask).catch(() => undefined);
      }
      pushVisibleTabsSnapshot(browserHost, pushToRenderer);
    },
  });
  createScheduledTaskRuntime({ dataDir: dirs.dataDir, chatDeps, push: pushToRenderer, notify: notificationRuntime.system }).start();
  registerMemoryDomain({
    ...deps,
    memory,
    sessions,
    push: pushToRenderer,
    // 回顾命名：运行时才解析当前模型（设置里换供应商后立即生效）；无模型时返回 null，按钮提示不可用。
    review: (facts) => reviewMemory(buildLlmFromActive() ?? llmRef, facts),
  });
  registerBrowserDomain({
    ...deps,
    grants: browserGrants, browser: browserHost,
    downloads,
    history: browserHistory,
    browserExtensions,
    devtoolsPanel: devToolsPanel ?? undefined,
    resolveFavicon: resolveFaviconForPage,
    endTask: async (sessionId) => {
      await browserHost?.closeSessionTabs(sessionId).catch(() => undefined);
      browserStates.delete(sessionId);
      sessions.setTask(sessionId, false);
      browserHost?.showUserTabs();
    },
    // 任务条持久化：已落盘、尚未打开的任务会话也要出现（否则重启后任务条是空的）。
    listTaskSessions: () =>
      sessions
        .list()
        .filter((meta) => sessions.isTask(meta.id))
        .map((meta) => {
          const state = browserStates.get(meta.id) ?? sessions.getBrowserState(meta.id);
          const tabs = (state?.tabs ?? [])
            .map((tab, index) => ({ tab, index }))
            .filter(({ tab }) => tab.agentBound === true)
            .map(({ tab, index }) => ({
              id: `saved-${meta.id}-${index}`,
              url: tab.url,
              title: tab.title ?? "",
              active: state?.activeIndex === index,
              agentBound: true,
            }));
          return { sessionId: meta.id, tabs };
        })
        .filter((task) => task.tabs.length > 0),
  });
  registerScreenDomain({ ...deps, screen: screenWiring?.runtime, getOwner: () => screenWiring?.getOwner() ?? null });
  const isBrowserContents = (id: number) => browserHost?.hasWebContents(id) ?? false;
  registerBrowserExtensionStoreIpc({ ipc: ipcMain, hasWebContents: isBrowserContents, installer: browserExtensions });
  installCredentialRuntime({
    dataDir: dirs.dataDir, hasWebContents: isBrowserContents, auditLog: auditFile, ipc: ipcMain, safeStorage,
    onOpenManager: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("loopsoar:credentials:openManager", {}); },
  }, deps);
  registerTerminalDomain(deps, terminals);
  registerLoopDomain(deps, loopRuntime, dirs.dataDir);
  registerAskDomain(deps, askBus);
  // 浮层域：ui:openPopover/closePopover/popoverAction（仅主窗口可打开；动作转发主窗口执行）
  registerChromePopoverDomain(
    { ...deps, push: pushToRenderer, getMainWebContentsId: () => mainWindow?.webContents.id ?? null },
    chromePopover,
  );
  // Agent 会话栏独立窗口域：ui:openAgentWindow 仅主窗口可调；用户关窗 → push chrome:agentWindowClosed
  registerAgentWindowDomain(
    { ...deps, push: pushToRenderer, getMainWebContentsId: () => mainWindow?.webContents.id ?? null },
    agentWindowManager,
  );
  registerBrowserWindowDomain({ ...deps, openWindow: openStandaloneBrowserWindow });
  // /compact：真实压缩并写回持久化（预览/应用由 UI 决定；生成中拒绝，避免与落盘竞态）
  registerCompactDomain({
    ...deps,
    sessions,
    push: pushToRenderer,
    getContextWindow: () => {
      const active = providers.active();
      const spec = active?.models?.find((m) => m.id === active.model);
      return spec?.contextWindow;
    },
  });
  /**
   * 应用级提示：独立透明子窗口，压在原生网页之上（DOM 提示会被 WebContentsView 盖住）。
   * 以主窗口内容区为基准「下方居中」；定时自动隐藏，点击穿透。
   */
  const toastWindow = createToastWindow({
    createWindow: (options) =>
      new BrowserWindow({
        ...(options as ConstructorParameters<typeof BrowserWindow>[0]),
        parent: mainWindow ?? undefined,
      }),
    getAnchor: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const bounds = mainWindow.getContentBounds();
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    },
  });
  mainWindow?.once("closed", () => toastWindow.destroy());
  registerToastDomain({ ...deps, showToast: (text, sticky) => toastWindow.show(text, sticky) });

  /**
   * Agent 虚拟指针：透明、不可聚焦、点击穿透的覆盖窗口，严丝合缝盖在网页视图上。
   * 用户要求（m02991）：把网页当屏幕，光标是最上层的「Agent 的鼠标」，由应用绘制。
   */
  // 空闲隐藏时长可调：E2E 取证时保持光标可见（默认 1.6s 足够看完一次动作）。
  const pointerIdleMs = Number(process.env.LOOPSOAR_POINTER_IDLE_MS ?? "");
  agentPointer = createAgentPointerWindow({
    ...(Number.isFinite(pointerIdleMs) && pointerIdleMs > 0 ? { idleHideMs: pointerIdleMs } : {}),
    createWindow: (options) =>
      new BrowserWindow({
        ...(options as ConstructorParameters<typeof BrowserWindow>[0]),
        parent: mainWindow ?? undefined,
      }),
  });
  createDesktopPointer(Number.isFinite(pointerIdleMs) && pointerIdleMs > 0 ? pointerIdleMs : undefined);
  mainWindow?.once("closed", () => {
    agentPointer?.destroy();
    agentPointer = null;
    destroyDesktopPointer();
  });
  // 初始化对齐：页面在启动恢复时可能已经可见（此时还没有任何 Agent 动作，窗口保持懒创建）。
  syncPointerArea();

  registerBookmarksDomain(deps, bookmarks);
  registerShortcutsDomain(deps, shortcuts);
  registerPageSaveDomain({
    ...deps,
    browser: browserHost ?? undefined,
    dataDir: dirs.dataDir,
    // 下载目录随时可在设置里改：执行时读最新偏好
    downloadDir: () => loadPreferences(dirs.configDir).downloadDir ?? "",
  });
  // 扩展运行时：每个启用扩展一个隔离子进程，工具桥接为 ext__<id>__<tool>
  const extensionRuntime = new ExtensionRuntime({
    extensions,
    registry,
    workerPath: resolveWorkerPath(__dirname),
    onUpdate: (id, status) => pushToRenderer("extensions:updated", { id, runtime: status }),
    onToolsChanged: () => sandbox.syncKnownTools(registry.list().map((t) => t.name)),
    onViewMessage: (id, viewId, message) => pushToRenderer("extensions:viewMessage", { id, viewId, message }),
  });
  extensionRuntimeRef = extensionRuntime;
  // 注：扩展子进程启动、MCP 自动连接、浏览器历史补记都在首帧后的 runDeferredBootTasks 里执行（见下）。

  registerExtensionWiring({
    deps, extensions, runtime: extensionRuntime, configDir: dirs.configDir,
    push: pushToRenderer, openPath: (target) => shell.openPath(target),
    pickSource: () => pickExtensionSource({ messageBox: (options) => dialog.showMessageBox(mainWindow ?? undefined!, options), openDialog: (options) => dialog.showOpenDialog(mainWindow ?? undefined!, options) }),
  });
  registerSkillsDomain({
    ...deps,
    skills,
    push: pushToRenderer,
    openSkillsDir: async () => {
      const error = await openDirectoryNative(skills.dirPath(), shell.openPath); if (error) console.log(`[Loopsoar] 打开技能目录失败：${error}`);
      return error === "";
    },
  });
  // 图片域：读取（附件缩略图）+ 剪贴板图片落盘（写 <dataDir>/pasted-images/）
  registerFsDomain({ ...deps, dataDir: dirs.dataDir }); registerDeviceDomain({ ...deps, dataDir: dirs.dataDir }); // 远程设备访问（档位/配对/锁定）
  documents.register(deps); registerTranslationDomain({ ...deps, configDir: dirs.configDir, getBrowser: () => browserHost, providers, buildLlmForProvider });
  registerMcpDomain({
    ...deps,
    mcp,
    push: pushToRenderer,
    mcpConfigPath: path.join(dirs.dataDir, "mcp.json"),
  });
  // 自动连接启用的 MCP 移到首帧后（connect 会 spawn 子进程并做 stdio 握手，见 runDeferredBootTasks）
  // 窗口控制（最小化/最大化/关闭 + 托盘策略）见 windowControls.ts：关窗逻辑单独成文件才好钉测试。
  registerWindowDomain({
    ...deps,
    windowControls: createWindowControls({ getWindow: () => mainWindow, getCloseBehavior: readCloseBehavior }),
  });

  // 退出清理装配（P0）：子进程/终端/落盘/审计全部收尾后再退出
  shutdownHandler = createShutdownHandler({
    // 生成中的回复先落盘（退出瞬间已流出的正文不能丢，否则重启后像「回复截断」）
    flushActiveStreams: () => {
      flushActivePartials((sessionId, text) => {
        try {
          sessions.appendAssistantPartial(sessionId, text);
        } catch (err) {
          console.warn("[Loopsoar] 退出时保存部分回复失败（已忽略）：", err);
        }
      });
      // 内核事件窗口的缓冲必须在退出前落盘：否则重进时读不到「最后 100ms 的正文」。
      kernelEventLog.flushSync();
    },
    saveBrowserStates: saveAllBrowserStates,
    shutdownMcp: () => mcp.shutdown(),
    stopExtensions: () => { extensionRuntime.stopAll(); skills.dispose(); },
    closeTerminals: () => {
      terminals.closeAll();
      askBus.clearAll("应用退出，按取消处理");
      chromePopover.dispose(); screenWiring?.runtime.dispose(); destroyDesktopPointer();
      agentWindow?.dispose();
      void remoteBrowserBackend?.close();
    },
    // app.exit() 不触发 will-quit：后台任务与常驻的 ACP 子进程都必须在这里杀。
    killBackgroundTasks: () => { backgroundTasks.killAll(); shutdownAcpProcesses(); shutdownPersistentShells(); },
    flushAudit: () => (auditFile ? auditFile.flush() : Promise.resolve()),
  });

  updaterRef = installAutoUpdateForApp({ // 自动更新：打包态启用，下载/安装需用户确认
    deps, version: APP_VERSION, isPackaged: app.isPackaged, platform: process.platform,
    push: pushToRenderer, hasActiveStreams, getShutdown: () => shutdownHandler,
    feedUrl: process.env.LOOPSOAR_UPDATE_URL,
  });

  bootTrace.mark("ipc-domains");

  /**
   * 首帧后启动的非关键任务（不参与首屏）：
   *   · MCP 自动连接：每个 server 一次 spawn + stdio JSON-RPC 握手，放在首帧前与渲染进程抢 CPU/IO（实测用户数据里 mcp.json 有 1 个 enabled server）；
   *   · 浏览器历史补记：标签恢复后的一次同步 JSON 落盘（browser-history.json 上限 500 条）；
   *   · 扩展子进程：保留原来的 500ms 延迟，但从首帧起算，避免启动瞬间连续 spawn 多个 Node 进程。
   */
  let deferredBootStarted = false;
  const runDeferredBootTasks = (): void => {
    if (deferredBootStarted) return;
    deferredBootStarted = true;
    bootTrace.mark("deferred-boot:start");
    // 全局历史补记：会话恢复被有意设计为「不计访问」（否则每次重启都把旧页面算成新访问），
    // 但全局历史面板只读 browser-history.json —— 不补记的话老用户升级后看到的是空面板（用户反馈）。
    // backfill 只补缺失 URL（visitedAt=启动时刻、visitCount=1）；已存在条目不改计数/排序，只按需补标题。
    if (bootBrowserState && bootBrowserState.tabs.length > 0) {
      const backfill = browserHistory.backfill(bootBrowserState.tabs);
      if (backfill.added + backfill.merged + backfill.skipped > 0) console.log(`[Loopsoar] 浏览器历史补记 ${JSON.stringify(backfill)}`);
    }
    // 自动连接启用的 MCP（失败不阻断启动；UI 里可重试）
    for (const srv of mcp.list()) {
      if (srv.enabled && srv.state === "idle") void mcp.connect(srv.id).catch(() => undefined);
    }
    setTimeout(() => {
      void extensionRuntime.startEnabled().catch(() => undefined);
    }, 500);
  };
  deferredBootTasks = runDeferredBootTasks;
  // 兜底：窗口加载失败等情况下 ready-to-show 可能不触发，3s 后仍要跑（否则 MCP/扩展永远不启动）
  setTimeout(() => deferredBootTasks?.(), 3000);

  // 移除原生菜单栏（File/Edit/View/Window）——品牌统一由自定义标题栏承载
  Menu.setApplicationMenu(null);

  createMainWindow();
  bootTrace.mark("window-created");
  // 启动恢复发生在 createMainWindow 之前：当时 attachView 拿不到主窗口（返回 false 跳过挂载），
  // 窗口创建后立刻重排一次，让恢复出来的原生网页视图补挂并设置 bounds/可见性（幂等：已挂上的不会重复挂载）。
  browserHost?.syncBounds();
  browserLinks.drain();
  bootTrace.mark("window-sync-bounds");
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
  } catch (err) {
    // 启动失败必须「可见地失败」：打印原因并退出，绝不挂起成无窗口进程
    console.error("[Loopsoar] 启动失败：", err);
    // app.exit 不触发 will-quit；先释放 PID 锁，避免留下指向已退出进程的 instance.lock。
    releaseSingleInstanceLock(dataDir);
    app.exit(1);
  }
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

export { getHandlerRegistry, handleTrusted } from "./trustedIpc.js";
