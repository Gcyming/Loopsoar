/**
 * Agent 工作区 · 入口、新建与退出（用户 m18685 / m19516）：
 * · 顶栏只保留任务工作区 chip 与普通标签，退出入口只在展开的工作区浮层内；
 * · 任务工作区里新建留在当前任务的 Agent 网页或创建新的任务工作区，不把用户标签组当出口；
 * · 普通标签条的新建仍走原 newTab；退出仅是切回普通用户标签，不关页、不结束任务。
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = process.cwd();
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");
const src = (file: string): string => read(path.join("packages", "ui", "src", file));

describe("Agent 工作区 · 入口、新建与退出", () => {
  it("顶栏只保留工作区 chip 和普通标签，不在标签条或标题栏渲染退出按钮", () => {
    const tabs = src("BrowserTabs.tsx");
    const bar = src("AppTitleBar.tsx");
    expect(tabs).toContain('data-workspace-chip="1"');
    expect(tabs).toContain("onClick={onToggleWorkspace}");
    expect(tabs).not.toContain('data-workspace-exit="1"');
    expect(tabs).not.toContain("onExitWorkspace");
    expect(bar).not.toContain("onExitWorkspace");
    expect(src("App.tsx")).not.toContain("onExitWorkspace={");
  });

  it("顶栏新建：仅当前在任务工作区时创建任务，普通标签仍走 newTab", () => {
    const app = src("App.tsx");
    const start = app.indexOf("onNewTab={() => {", app.indexOf("<AppTitleBar"));
    expect(start).toBeGreaterThan(-1);
    const end = app.indexOf("}}\n      />", start);
    const body = app.slice(start, end);
    expect(body).toContain("isInsideTaskWorkspace(browserVisibleSession, agentTasks)");
    expect(body).toContain("newTaskWorkspace();");
    expect(body).toContain("else newTab();");
    expect(read("packages/ui/src/agentWorkspace.ts")).toContain('visibleSession === USER_TABS_VISIBLE_SESSION');
  });

  it("工作区浮层内提供当前任务新建页、新任务工作区和退出", () => {
    const pop = src("PopoverApp.tsx");
    const start = pop.indexOf("const renderWorkspaceTabs");
    const end = pop.indexOf("const renderMore", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = pop.slice(start, end);
    expect(body).toContain("chrome-pop-footer");
    expect(body).toContain('data-workspace-new-tab="1"');
    expect(body).toContain('dispatch("newAgentTab", { sessionId: activeTask.sessionId })');
    expect(body).toContain('data-workspace-new-task="1"');
    expect(body).toContain('dispatch("newTaskWorkspace")');
    expect(body).toContain('data-workspace-exit="2"');
    expect(body).toContain('dispatch("exitWorkspace", { sessionId: workspaceVisibleSession })');
    expect(body).toContain("isVisibleTaskSession(workspaceVisibleSession)");
    expect(body).toContain("sessionId: workspaceVisibleSession");
    expect(body).toContain("data-task-close={task.sessionId}");
    expect(body).toContain('dispatch("closeTaskWorkspace", { sessionId: task.sessionId })');
    // 退出入口在独立浮层组件内；顶部主窗口不渲染它。
    expect(pop.slice(0, start)).not.toContain('data-workspace-exit="2"');
  });

  it("浮层按 Agent 绑定过滤任务页，主项进入当前任务页，展开后可进入指定绑定页", () => {
    const pop = src("PopoverApp.tsx");
    expect(pop).toContain("task.tabs.filter((tab) => tab.agentBound === true)");
    expect(pop).toContain(".filter((task) => task.tabs.length > 0)");
    expect(pop).toContain('dispatch("openTask", { sessionId: task.sessionId, tabId: current?.id })');
    expect(pop).toContain('data-task-toggle={task.sessionId}');
    expect(pop).toContain('dispatch("openTask", { sessionId: task.sessionId, tabId: tab.id })');
    expect(pop).toContain('data-agent-task-page={tab.id}');
  });

  it("浮层动作经主窗口转发到对应的工作区实现", () => {
    const actions = src("useSessionActions.ts");
    expect(actions).toContain('p?.action === "openTask"');
    expect(actions).toContain("openAgentTaskRef.current(p.payload.sessionId, p.payload.tabId)");
    expect(actions).toContain('p?.action === "newAgentTab"');
    expect(actions).toContain("newAgentTabRef.current(p.payload.sessionId)");
    expect(actions).toContain('p?.action === "newTaskWorkspace"');
    expect(actions).toContain("newTaskWorkspaceRef.current()");
    expect(actions).toContain('p?.action === "exitWorkspace"');
    expect(actions).toContain("exitAgentWorkspace(p.payload?.sessionId)");
    expect(actions).toContain('p?.action === "closeTaskWorkspace"');
    expect(actions).toContain("closeAgentWorkspace(p.payload.sessionId)");
    // 新工作区走独立 browser.newAgentTab；不会落到全局 user newTab。
    const start = actions.indexOf("const newAgentTab = useCallback");
    const end = actions.indexOf("newAgentTabRef.current = newAgentTab", start);
    expect(actions.slice(start, end)).toContain("api.browser.newAgentTab({ sessionId: taskSessionId })");
    const wsStart = actions.indexOf("const newTaskWorkspace = useCallback");
    const wsEnd = actions.indexOf("newTaskWorkspaceRef.current = newTaskWorkspace", wsStart);
    const ws = actions.slice(wsStart, wsEnd);
    expect(ws).toContain("api.chat.newSession({");
    expect(ws).toContain("api.browser.newAgentTab({ sessionId })");
    expect(ws).not.toContain("api.browser.newTab(");
  });

  it("退出动作非破坏性：只切回用户标签，不关页、不结束任务", () => {
    const tabs = src("useBrowserTabs.ts");
    const start = tabs.indexOf("const exitAgentWorkspace = useCallback");
    expect(start).toBeGreaterThan(0);
    const body = tabs.slice(start, tabs.indexOf("const goBack = useCallback", start));
    expect(body).toContain("dismissAllPopovers()");
    expect(body).toContain("showUserTabs()");
    expect(body).toContain("bindTabSession({ tabId: activeTab.id, sessionId: null })");
    expect(body).toContain('createFreshSessionRef.current?.({ notice: "已退出工作区，任务与网页已保留", keepTargetTabMode: true })');
    expect(body).not.toContain("endTask");
    expect(body).not.toContain("closeTab");
    expect(body).not.toContain("newBlankTab");
    expect(tabs).toContain("const closeAgentWorkspace = useCallback");
    expect(tabs).toContain("api.browser.endTask({ sessionId })");
  });

  it("退出复用 createFreshSessionAndTab：不强制新建页，且保留目标标签既有模式", () => {
    const app = src("App.tsx");
    const start = app.indexOf("const createFreshSessionAndTab = useCallback");
    const end = app.indexOf("createFreshSessionRef.current = createFreshSessionAndTab", start);
    const body = app.slice(start, end);
    expect(body).toContain("keepTargetTabMode?: boolean");
    expect(body).toContain('const carryMode = options?.keepTargetTabMode ? null : options?.reset === "keep" ? tabMode : ("search" as const);');
    expect(body).toContain("const finishCarry = carryMode ? tabModes.beginCarry(carryMode) : () => undefined;");
    expect(body).toContain("if (carryMode) tabModes.setModeForTab(activeTab?.id, carryMode);");
    expect(body).toContain("await api.browser.showUserTabs()");
    expect(body).toContain("if (options?.newBlankTab) {");
  });

  it("图标与中英文词条齐备", () => {
    const svg = read(path.join("packages", "ui", "public", "icons", "workspace-exit.svg"));
    expect(svg).toContain('viewBox="0 0 1024 1024"');
    expect(svg).toContain("<path");
    const dict = read(path.join("packages", "ui", "src", "i18nBrowser.ts"));
    expect(dict).toMatch(/"browser\.exitWorkspace":\s*\{\s*zh:\s*"[^"]+",\s*en:\s*"[^"]+"\s*\}/);
    expect(dict).toContain('"browser.exitWorkspace": { zh: "退出工作区", en: "Exit workspace" }');
    expect(dict).toContain('"browser.taskNewWorkspace"');
    expect(dict).toContain('"browser.taskNewPage"');
  });
});
