/**
 * 会话切换继承界面模式的回归守卫（用户 m09048）。
 *
 * 现象：Vibecoding 模式下在右侧「会话列表」点一个会话，整页退回搜索模式侧栏。
 * 根因：switchSession 切到该会话自己的标签后，给新活动标签写的是会话绑定，
 * 却没有给 useTabModes 补记模式；新 tabId 在 modes 里查不到 → 回落默认 "search"。
 * 修复：switchSession / openAgentTask 在拿到新的活动标签后，把当前 tabMode 继承写到该标签；
 * 并登记 beginCarry，使主进程先推来的 browser:tabs 事件里活动标签变化时，模式在同一批
 * 渲染里落到新标签上（否则会先闪一帧默认的搜索页，见 useTabModes.ts 注释）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("会话切换继承界面模式", () => {
  const sessionActions = read("packages/ui/src/useSessionActions.ts");
  const app = read("packages/ui/src/App.tsx");

  it("switchSession 把当前模式写到切换后的活动标签", () => {
    const body = sessionActions.slice(
      sessionActions.indexOf("const applySessionSwitch = useCallback"),
      sessionActions.indexOf("const openAgentTask = useCallback"),
    );
    expect(body).toContain("setModeForTab(active.id, tabMode)");
    expect(body).not.toContain("tabSessionRef");
  });

  it("switchSession / openAgentTask / 新建会话都登记 carry 防止闪搜索页", () => {
    expect(sessionActions).toContain("const finishCarry = beginCarry(tabMode)");
    expect(sessionActions).toContain(".finally(finishCarry)");
    expect(app).toContain("tabModes.beginCarry(");
  });

  it("openAgentTask 切任务标签同样继承模式", () => {
    const start = sessionActions.indexOf("const openAgentTask = useCallback");
    const body = sessionActions.slice(start, start + 1200);
    // 任务切换复用 applySessionSwitch，由它在新活动标签上统一落模式，避免两套逻辑漂移。
    expect(body).toContain("applySessionSwitch(taskSessionId)");
    expect(body).toContain("beginCarry(tabMode)");
  });

  it("App 把 tabMode、setModeForTab 与 beginCarry 传给 useSessionActions", () => {
    const start = app.indexOf("} = useSessionActions({");
    expect(start).toBeGreaterThan(-1);
    const call = app.slice(start, app.indexOf("});", start));
    expect(call).toContain("tabMode,");
    expect(call).toContain("setModeForTab: tabModes.setModeForTab");
    expect(call).toContain("beginCarry: tabModes.beginCarry");
  });

  it("App 把 prepareTabsCommit 接到 useBrowserTabs 的提交前钩子", () => {
    expect(app).toContain("beforeTabsCommitRef,");
    expect(app).toContain("beforeTabsCommitRef.current = tabModes.prepareTabsCommit;");
    const hook = read("packages/ui/src/useBrowserTabs.ts");
    expect(hook).toContain("beforeTabsCommitRef?.current?.(next)");
  });

  it("主进程 onSessionOpened / onSessionDeleted 推可见标签组，不推会话自己的空组", () => {
    // 根因（用户复测仍闪两帧搜索页）：switchSession 返回「该会话自己的标签」，
    // 普通会话是空数组；推给渲染层后 activeTabId 变 null → 模式回落 search。
    // 与启动路径同因（index.ts 启动处注释）：必须按 visibleSessionId() 取可见组。
    const shell = read("packages/shell/src/main/index.ts");
    const opened = shell.slice(shell.indexOf("onSessionOpened:"), shell.indexOf("onSessionDeleting:"));
    expect(opened).toContain("pushVisibleTabsSnapshot(browserHost, pushToRenderer)");
    expect(opened).not.toMatch(/pushToRenderer\("browser:tabs",\s*\{\s*tabs,\s/);
    const deleted = shell.slice(shell.indexOf("onSessionDeleted:"), shell.indexOf("createScheduledTaskRuntime", shell.indexOf("onSessionDeleted:")));
    expect(deleted).toContain("pushVisibleTabsSnapshot(browserHost, pushToRenderer)");
    expect(deleted).not.toMatch(/pushToRenderer\("browser:tabs",\s*\{\s*tabs:\s*browserHost\.listTabs\(\),/);
    const snapshot = read("packages/shell/src/main/browserTabsSnapshot.ts");
    expect(snapshot).toContain("browserHost.visibleSessionId()");
    expect(snapshot).toContain("browserHost.listTabs(visibleSession)");
  });
});
