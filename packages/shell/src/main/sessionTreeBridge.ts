/**
 * 会话树 ⇄ ChatService 的桥（壳层）。
 *
 * 为什么需要这一层：
 *   `getHistory` 现在读线性 SessionStore（追加数组、无法分支、回滚要重写整份文件）；
 *   会话树已经是内核里的真实历史结构，但没人把它喂给模型——等于建了树却还在用数组。
 *   这一层做两件事，且**不改变任何既有行为**（树为空时逐字回退到旧路径）：
 *     ① 读：`getHistory` 优先用树的 `replay()`（跟随活动叶子 → 切分支立刻生效）；
 *     ② 写：一轮结束后把 user/assistant 两条消息追加进树（原文永不删除）。
 *
 * 失败策略：树读写异常一律**回退到线性历史**并计入 stats（fail-open here 是有意的）——
 * 历史装配是对话的前置条件，因为一个索引文件坏了就让用户无法说话，代价远大于收益。
 */
import type { SessionTreeStore } from "./sessionTreeStore.js";

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  ts?: number;
}

export interface TreeHistoryDeps {
  trees: SessionTreeStore;
  /** 线性历史兜底（树为空/损坏时用）。 */
  linear: (sessionId?: string) => HistoryMessage[];
  /** 当前会话 id（`getHistory` 在缺省 sessionId 时用）。 */
  currentSessionId?: () => string | null;
  onError?: (where: string, err: unknown) => void;
}

export interface TreeBridgeStats {
  treeReads: number;
  linearReads: number;
  appended: number;
  errors: number;
}

/** 线性历史的来源（SessionStore 的最小形状；便于在 index.ts 里一行装配）。 */
export interface LinearHistorySource {
  loadMessages(sessionId: string): { role: "user" | "assistant"; text: string; ts: number }[] | null;
  load(): { messages: { role: "user" | "assistant"; text: string; ts: number }[] } | null;
  currentId(): string | null;
}

/**
 * 按 SessionStore 装配桥（把「线性兜底 + 当前会话」两段样板收进壳层模块，
 * 组合根只留一行调用——组合根有体量棘轮，样板代码不该占它的预算）。
 */
export function createBridgeForSessions(trees: SessionTreeStore, sessions: LinearHistorySource) {
  return createSessionTreeBridge({
    trees,
    linear: (sessionId?: string) =>
      (sessionId ? (sessions.loadMessages(sessionId) ?? []) : (sessions.load()?.messages ?? []))
        .slice(-400)
        .map((m) => ({
          role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
          content: m.text,
          // 模型可见墙钟时间：持久化的 ts 透传给 services（由 messageTime 统一加前缀）
          ts: m.ts,
        })),
    currentSessionId: () => sessions.currentId(),
  });
}

export function createSessionTreeBridge(deps: TreeHistoryDeps) {
  const stats: TreeBridgeStats = { treeReads: 0, linearReads: 0, appended: 0, errors: 0 };
  const fail = (where: string, err: unknown): void => {
    stats.errors += 1;
    try {
      deps.onError?.(where, err);
    } catch {
      // 诊断回调失败不影响主流程
    }
  };

  /**
   * 读历史。
   *
   * 判定「树是否可用」：有 message 条目才算（只有 label/usage 的空树不能替代线性历史，
   * 否则老会话第一次开启树功能时会突然"失忆"）。
   */
  function getHistory(sessionId?: string): HistoryMessage[] {
    const id = sessionId ?? deps.currentSessionId?.() ?? undefined;
    if (id) {
      try {
        const replay = deps.trees.replay(id);
        const messages = replay.filter(
          (m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length > 0,
        ) as HistoryMessage[];
        if (messages.length > 0) {
          stats.treeReads += 1;
          return messages;
        }
      } catch (err) {
        fail("getHistory", err);
      }
    }
    stats.linearReads += 1;
    return deps.linear(sessionId);
  }

  /**
   * 记录一轮对话（user + assistant）。
   *
   * 只记「用户说了什么 / 助手最终回答了什么」：工具调用与中间步骤已经在事件日志里，
   * 再塞进历史会让分支回放变得冗长（而且助手消息里的最终文本才是下一轮的语境）。
   * 空内容不写（例如被中止且没有任何输出的轮次），避免树里出现空节点干扰分支选择。
   */
  function recordTurn(input: { sessionId: string; userText: string; finalText: string; ts?: number }): void {
    const user = (input.userText ?? "").trim();
    const assistant = (input.finalText ?? "").trim();
    if (!input.sessionId) return;
    try {
      if (user) {
        deps.trees.append(input.sessionId, (tree) => tree.appendMessage({ role: "user", content: user }));
        stats.appended += 1;
      }
      if (assistant) {
        deps.trees.append(input.sessionId, (tree) => tree.appendMessage({ role: "assistant", content: assistant }));
        stats.appended += 1;
      }
    } catch (err) {
      fail("recordTurn", err);
    }
  }

  /** 切分支：移动活动叶子后，下一次 `getHistory` 立刻反映新分支。 */
  function branchTo(sessionId: string, entryId: string | null): boolean {
    try {
      deps.trees.branch(sessionId, entryId);
      return true;
    } catch (err) {
      fail("branchTo", err);
      return false;
    }
  }

  /** 会话删除时清理。 */
  function drop(sessionId: string): void {
    try {
      deps.trees.drop(sessionId);
    } catch (err) {
      fail("drop", err);
    }
  }

  return { getHistory, recordTurn, branchTo, drop, stats: () => ({ ...stats }) };
}
