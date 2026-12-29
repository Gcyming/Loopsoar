import type { PersistedBrowserState } from "./browserSessionState.js";
import type { BrowserStateStore } from "./browserStateStore.js";
import type { SessionStore } from "./sessionStore.js";

export interface BrowserStatePersistenceOptions {
  sessions: SessionStore;
  browserStates: BrowserStateStore;
  userTabsSession: string;
  debounceMs?: number;
}

export interface BrowserStatePersistence {
  readonly tabSaveTimers: Map<string, NodeJS.Timeout>;
  cancel(sessionId: string): void;
  queue(sessionId: string, state: PersistedBrowserState): void;
}

/** 会话标签状态防抖落盘；退出时由 flushBrowserStatesOnExit 复用同一张计时器表。 */
export function createBrowserStatePersistence(
  options: BrowserStatePersistenceOptions,
): BrowserStatePersistence {
  const tabSaveTimers = new Map<string, NodeJS.Timeout>();
  const debounceMs = options.debounceMs ?? 400;
  const cancel = (sessionId: string): void => {
    const timer = tabSaveTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    tabSaveTimers.delete(sessionId);
  };
  const queue = (sessionId: string, state: PersistedBrowserState): void => {
    cancel(sessionId);
    tabSaveTimers.set(
      sessionId,
      setTimeout(() => {
        tabSaveTimers.delete(sessionId);
        if (sessionId === options.userTabsSession) {
          options.browserStates.set(options.userTabsSession, state);
          return;
        }
        if (options.sessions.isTask(sessionId) && !state.tabs.some((tab) => tab.agentBound === true)) {
          options.browserStates.delete(sessionId);
          options.sessions.setTask(sessionId, false);
          return;
        }
        options.browserStates.set(sessionId, state);
      }, debounceMs),
    );
  };
  return { tabSaveTimers, cancel, queue };
}
