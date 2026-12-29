import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStatePersistence } from "../../packages/shell/src/main/browserStatePersistence.ts";
import type { BrowserStateStore } from "../../packages/shell/src/main/browserStateStore.ts";
import type { SessionStore } from "../../packages/shell/src/main/sessionStore.ts";

function state(url: string, agentBound = false) {
  return {
    activeIndex: 0,
    tabs: [{ url, title: "t", history: [url], index: 0, ...(agentBound ? { agentBound: true } : {}) }],
  };
}

describe("浏览器标签状态防抖落盘", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("同一会话只写最后一次，用户标签与任务快照走对应规则", async () => {
    vi.useFakeTimers();
    const set = vi.fn();
    const remove = vi.fn();
    const browserStates = { set, delete: remove } as unknown as BrowserStateStore;
    const isTask = vi.fn(() => true);
    const setTask = vi.fn();
    const sessions = { isTask, setTask } as unknown as SessionStore;
    const persistence = createBrowserStatePersistence({
      sessions,
      browserStates,
      userTabsSession: "__user__",
      debounceMs: 400,
    });
    persistence.queue("sess-1", state("https://old.example", true));
    persistence.queue("sess-1", state("https://new.example", true));
    persistence.queue("__user__", state("https://user.example"));
    expect(set).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(set).toHaveBeenCalledWith("sess-1", expect.objectContaining({
      tabs: [expect.objectContaining({ url: "https://new.example" })],
    }));
    expect(set).toHaveBeenCalledWith("__user__", expect.objectContaining({
      tabs: [expect.objectContaining({ url: "https://user.example" })],
    }));
    expect(set).toHaveBeenCalledTimes(2);
  });

  it("任务页清空后删除快照并取消任务标记，取消可阻止待写任务", async () => {
    vi.useFakeTimers();
    const set = vi.fn();
    const remove = vi.fn();
    const browserStates = { set, delete: remove } as unknown as BrowserStateStore;
    const setTask = vi.fn();
    const sessions = { isTask: () => true, setTask } as unknown as SessionStore;
    const persistence = createBrowserStatePersistence({
      sessions,
      browserStates,
      userTabsSession: "__user__",
      debounceMs: 100,
    });
    persistence.queue("sess-1", state("https://empty.example", false));
    await vi.advanceTimersByTimeAsync(100);
    expect(remove).toHaveBeenCalledWith("sess-1");
    expect(setTask).toHaveBeenCalledWith("sess-1", false);

    persistence.queue("sess-2", state("https://keep.example", true));
    persistence.cancel("sess-2");
    await vi.advanceTimersByTimeAsync(100);
    expect(set).not.toHaveBeenCalledWith("sess-2", expect.anything());
  });
});
