/**
 * 回归：启动恢复慢页时「几秒后页面突然跳回最左侧第一个标签」（用户实机 bug）。
 *
 * 崩溃现场（修复前）：
 *   restoreInto 先 createTab×N（每次 activateTab → activeId 停在「最后创建」的标签上），
 *   再 await Promise.all(所有页面 dom-ready)，最后才把 activeId 设为持久化的 activeIndex。
 *   期间 onLoadStart/onTitle/onFavicon/onLoadEnd 都会 emitTabs → applyLayout/落盘：
 *   布局把最后创建的标签当成活动页显示，快照也按它落盘；等全部页面加载完，活动标签才切回
 *   持久化的那个（通常是第一个）—— 用户看到的就是「启动几秒后网页像重载了一次、跳回第一个标签」。
 *   同时 entry.url 要等 navigate 返回才写，恢复途中落盘的快照会把尚未 dom-ready 的标签漏掉。
 *
 * 本文件固化修复契约：恢复一开始（导航尚未完成）就必须
 *   1) 可见组已指向用户全局标签，标签栏能立刻拿到恢复出来的标签；
 *   2) 活动标签就是持久化的 activeIndex，视图也只显示这一个；
 *   3) 中途落盘的快照完整（含尚未加载完的标签）且 activeIndex 正确；
 *   4) 所有页面加载完成后，选中项与可见性都不再变化。
 */
import { describe, expect, it } from "vitest";
import {
  BrowserHost,
  USER_TABS_SESSION,
  type BrowserHostDeps,
  type HostView,
  type PersistedBrowserState,
} from "../../packages/shell/src/main/browserHost.ts";

const WINDOW_SIZE = { width: 1360, height: 860 };

interface FakeView extends HostView {
  visible: boolean;
  navigated: string[];
  /** 页面 dom-ready 的闸门：释放前 executeJavaScript("document.readyState") 一直挂起。 */
  ready: () => void;
}

function makeFixture() {
  const created: FakeView[] = [];
  const snapshots: { sessionId: string; state: PersistedBrowserState }[] = [];
  const pushed: string[][] = [];

  const host = new BrowserHost({
    createView: (): HostView => {
      let release!: () => void;
      const domReady = new Promise<void>((resolve) => {
        release = resolve;
      });
      const view: FakeView = {
        visible: false,
        navigated: [],
        ready: () => release(),
        setBounds() {},
        setVisible(visible) {
          view.visible = visible;
        },
        getBounds() {
          return { x: 0, y: 0, width: 0, height: 0 };
        },
        webContents: {
          async loadURL(url: string) {
            view.navigated.push(url);
          },
          getURL: () => view.navigated[view.navigated.length - 1] ?? "",
          async capturePage() {
            return { toPNG: () => Buffer.from("png") };
          },
          async executeJavaScript(code: string) {
            if (code === "document.readyState") {
              await domReady;
              return "complete";
            }
            return 0;
          },
          on() {},
        },
      };
      created.push(view);
      return view;
    },
    attachView: () => true,
    detachView: () => {},
    getWindowSize: () => WINDOW_SIZE,
    onSessionStateChanged: (sessionId, state) => {
      snapshots.push({ sessionId, state: JSON.parse(JSON.stringify(state)) as PersistedBrowserState });
    },
    onTabsChanged: (tabs) => {
      pushed.push(tabs.map((tab) => `${tab.url}#${tab.active ? "active" : "bg"}`));
    },
  } satisfies BrowserHostDeps);

  return { host, created, snapshots, pushed };
}

const URL_A = "https://example.com/a";
const URL_B = "https://example.com/b";
const URL_C = "https://example.com/c";

const BOOT: PersistedBrowserState = {
  tabs: [
    { url: URL_A, title: "A", history: [URL_A], index: 0 },
    { url: URL_B, title: "B", history: [URL_B], index: 0 },
    { url: URL_C, title: "C", history: [URL_C], index: 0 },
  ],
  activeIndex: 0,
};

describe("启动恢复：慢页 dom-ready 期间不抢跑、不跳回其它标签", () => {
  it("导航完成前就已公布恢复的标签：选中项=持久化 activeIndex，只有它可见，快照完整", async () => {
    const { host, created, snapshots, pushed } = makeFixture();

    // 不 await：三个页面都还没 dom-ready（模拟慢页/被墙页把恢复拖长几秒）
    const restoring = host.restoreUserTabs(BOOT);

    expect(created).toHaveLength(3);
    // 1) 可见组已经指向用户全局标签：渲染层启动轮询 listTabs 立刻能拿到恢复的标签
    expect(host.visibleSessionId()).toBe(USER_TABS_SESSION);
    const tabs = host.listTabs(USER_TABS_SESSION);
    expect(tabs.map((tab) => tab.id)).toEqual(["tab-1", "tab-2", "tab-3"]);
    // 2) 活动标签从一开始就是持久化的第一个，而不是最后创建的第三个
    expect(tabs.map((tab) => tab.active)).toEqual([true, false, false]);
    expect(tabs.map((tab) => tab.url)).toEqual([URL_A, URL_B, URL_C]);
    expect(created.map((view) => view.visible)).toEqual([true, false, false]);

    // 3) 恢复途中落盘的快照：包含尚未加载完的标签，activeIndex 正确（不会把标签丢掉/记错选中项）
    const last = snapshots[snapshots.length - 1];
    expect(last?.sessionId).toBe(USER_TABS_SESSION);
    expect(last?.state.tabs.map((tab) => tab.url)).toEqual([URL_A, URL_B, URL_C]);
    expect(last?.state.activeIndex).toBe(0);
    // 推给渲染层的最后一条标签快照同样是第一个为活动标签
    expect(pushed[pushed.length - 1]).toEqual([`${URL_A}#active`, `${URL_B}#bg`, `${URL_C}#bg`]);

    // 4) 所有页面加载完成：选中项与可见性都不再变化（修复前这里会从第三个切回第一个）
    for (const view of created) view.ready();
    await restoring;

    expect(host.listTabs(USER_TABS_SESSION).map((tab) => tab.active)).toEqual([true, false, false]);
    expect(created.map((view) => view.visible)).toEqual([true, false, false]);
    expect(host.listTabs(USER_TABS_SESSION).every((tab) => tab.loading === false)).toBe(true);
  });

  it("持久化 activeIndex 指向中间标签：恢复期间也只显示它，加载完成后不漂移", async () => {
    const { host, created } = makeFixture();
    const boot: PersistedBrowserState = { ...BOOT, activeIndex: 1 };

    const restoring = host.restoreUserTabs(boot);

    expect(host.listTabs(USER_TABS_SESSION).map((tab) => tab.active)).toEqual([false, true, false]);
    expect(created.map((view) => view.visible)).toEqual([false, true, false]);

    for (const view of created) view.ready();
    await restoring;

    expect(host.listTabs(USER_TABS_SESSION).map((tab) => tab.active)).toEqual([false, true, false]);
    expect(created.map((view) => view.visible)).toEqual([false, true, false]);
  });

  it("恢复进行中再次调用 restoreUserTabs 不会重复建标签或重置选中项", async () => {
    const { host, created } = makeFixture();

    const first = host.restoreUserTabs(BOOT);
    // 渲染层启动轮询超时后抢跑 showUserTabs / 再次恢复：组里已有标签，必须直接复用
    host.showUserTabs();
    await host.restoreUserTabs(BOOT);
    expect(created).toHaveLength(3);
    expect(host.listTabs(USER_TABS_SESSION).map((tab) => tab.active)).toEqual([true, false, false]);

    for (const view of created) view.ready();
    await first;
    expect(created).toHaveLength(3);
    expect(host.listTabs(USER_TABS_SESSION).map((tab) => tab.active)).toEqual([true, false, false]);
  });
});
