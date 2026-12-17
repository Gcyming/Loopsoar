/**
 * 搜索 / Vibecoding 模式按标签页隔离。
 *
 * 旧实现是模块级单值（startMode.ts）：在任一标签拨动拨片，所有标签页一起变，
 * 切到别的标签再切回来模式就丢了（用户 m06280 ④）。这里把模式放进「tabId → mode」
 * 映射，由 App 在唯一持有 activeTabId 的地方创建并下发读写。
 *
 * 两个关键约束（用户 m09905：vibecoding 会话列表切会话每次闪一遍搜索页）：
 * 1. 不用「当前可见的 tabs」裁剪映射。tabs 只代表当前可见的标签组，切到任务工作区时
 *    用户标签组的记录会被误当成已关闭删掉，切回来就回落到 search。tabId 由宿主单调
 *    递增生成（browserHost.nextId），不复用，记录留着不会串台。
 * 2. 模式补记必须和 tabs 快照同拍。切会话时主进程先推 browser:tabs；等 renderer 的
 *    listTabs 回来再补记已经晚了一两帧（先渲染成搜索页再切回 Vibecoding）。现在由
 *    beginCarry 登记本次切换要落的模式，tabs 快照写入 state 前同步调 prepareTabsCommit，
 *    两次 setState 在同一批里一次渲染到位。
 * 3. 显式记录 "search"（不再 delete 键），区分「明确要求搜索界面」与「未知标签」。
 */
import { useCallback, useMemo, useRef, useState } from "react";

export type StartMode = "search" | "vibe";

interface TabsModeSnapshot {
  readonly id: string;
  readonly active?: boolean;
  readonly agentBound?: boolean;
}

export interface TabModes {
  /** 当前活动标签的模式（未知标签默认 search）。 */
  mode: StartMode;
  /** 设置当前活动标签的模式。 */
  setMode: (mode: StartMode) => void;
  /** 设置任意标签的模式（显式值，包括 "search"）。 */
  setModeForTab: (tabId: string | null | undefined, mode: StartMode) => void;
  /**
   * 开始一次界面切换（切会话 / 打开任务工作区 / 新建会话等）。
   * 在返回的 finish() 调用前，凡活动标签发生变化，新活动标签都同步落到 mode。
   * 可叠加：多个切换同时进行时取最近一次登记的模式，各自的 finish 只删自己的 token。
   */
  beginCarry: (mode: StartMode) => () => void;
  /**
   * 每次 tabs 快照写入 state 前同步调用（由 App 通过 useBrowserTabs 的
   * beforeTabsCommitRef 接线）：活动标签变化时给新标签补模式，与 setTabs 同批渲染。
   */
  prepareTabsCommit: (nextTabs: readonly TabsModeSnapshot[]) => void;
}

export function useTabModes(activeTabId: string | null): TabModes {
  const [modes, setModes] = useState<Record<string, StartMode>>({});
  /** 同步可读的模式表（setModes 之外唯一写入点），tabs 事件回来时立刻可查。 */
  const modesRef = useRef<Record<string, StartMode>>(modes);
  /** 模式切换期间的临时继承（token → mode），按登记顺序取最后一个。 */
  const carriesRef = useRef<Map<symbol, StartMode>>(new Map());
  /** 最近一次已提交的活动标签：判断这次 tabs 快照是否真的换了活动标签。 */
  const lastActiveRef = useRef<string | null>(activeTabId);

  const setModeForTab = useCallback((tabId: string | null | undefined, mode: StartMode): void => {
    if (!tabId) return;
    if (modesRef.current[tabId] === mode) return;
    modesRef.current = { ...modesRef.current, [tabId]: mode };
    setModes((prev) => (prev[tabId] === mode ? prev : { ...prev, [tabId]: mode }));
  }, []);

  const beginCarry = useCallback((mode: StartMode): (() => void) => {
    const token = Symbol("tab-mode-carry");
    carriesRef.current.set(token, mode);
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      carriesRef.current.delete(token);
    };
  }, []);

  const prepareTabsCommit = useCallback(
    (nextTabs: readonly TabsModeSnapshot[]): void => {
      const nextActive = nextTabs.find((tab) => tab.active) ?? null;
      const nextActiveId = nextActive?.id ?? null;
      const prevActiveId = lastActiveRef.current;
      lastActiveRef.current = nextActiveId;
      if (!nextActiveId || nextActiveId === prevActiveId) return;
      let carry: StartMode | null = null;
      for (const mode of carriesRef.current.values()) carry = mode;
      if (carry) {
        // 切会话/新建会话等显式切换：新活动标签落到切换发起时的模式（覆盖旧记录）。
        setModeForTab(nextActiveId, carry);
        return;
      }
      // Agent 在自己的工作区里开页/激活页面（宿主推 browser:tabs，不是用户点标签）：
      // 新标签没有记录时沿用当前界面的模式，避免进行中的 Vibecoding 整页掉回搜索主页。
      if (nextActive?.agentBound === true && modesRef.current[nextActiveId] === undefined) {
        const current = (prevActiveId ? modesRef.current[prevActiveId] : undefined) ?? "search";
        if (current !== "search") setModeForTab(nextActiveId, current);
      }
    },
    [setModeForTab],
  );

  const setMode = useCallback((mode: StartMode): void => setModeForTab(activeTabId, mode), [activeTabId, setModeForTab]);

  return useMemo(() => {
    const mode: StartMode = (activeTabId ? modes[activeTabId] : undefined) ?? "search";
    return { mode, setMode, setModeForTab, beginCarry, prepareTabsCommit };
  }, [activeTabId, modes, setMode, setModeForTab, beginCarry, prepareTabsCommit]);
}
