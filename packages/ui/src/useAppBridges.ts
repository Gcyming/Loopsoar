/**
 * 主界面两个「新增桥接」状态（从 App.tsx 抽出，控制组合根行数）。
 *
 * 为什么合在一个 hook：两者都是「事件 → 界面状态」的桥，都不属于会话数据本身：
 *   · sessionRunState：主进程事件 → 会话列表/竖条的呼吸灯（纯逻辑在 sessionRunState.ts）；
 *   · quoteInsert：消息区「引用」→ 输入框（id 变化代表一次新的插入请求，
 *     用递增 id 而不是文本本身做 key，同一段话连点两次也要能再次插入）。
 * 放在 App 里会让组合根继续膨胀（source-size 守卫只降不升），且这两件事都无副作用外溢。
 */
import { useState } from "react";
import type { LoopsoarAPI } from "./types.js";
import { useSessionRunState } from "./useSessionRunState.js";
import type { SessionRunMap } from "./sessionRunState.js";

export interface AppBridges {
  sessionRunState: SessionRunMap;
  quoteInsert: { id: number; text: string; role?: "user" | "assistant" } | null;
  /** 消息区点「引用」：把引用块递到输入框（App 只负责转手；role 决定胶囊来源标注）。 */
  pushQuote: (text: string, role?: "user" | "assistant") => void;
}

export function useAppBridges(api: LoopsoarAPI | null, currentSession: string | null): AppBridges {
  const sessionRunState = useSessionRunState(api, currentSession);
  const [quoteInsert, setQuoteInsert] = useState<{ id: number; text: string; role?: "user" | "assistant" } | null>(null);
  const pushQuote = (text: string, role?: "user" | "assistant"): void =>
    setQuoteInsert({ id: Date.now(), text, ...(role ? { role } : {}) });
  return { sessionRunState, quoteInsert, pushQuote };
}
