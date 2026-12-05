/**
 * 内核 IPC 的类型（从 types.d.ts 拆出：那份声明文件受 1400 行预算约束）。
 *
 * 这些形状直接对应 `packages/shell/src/main/domains/kernel.ts` 的返回值：
 * 多了字段不算错（客户端按需取），少字段必须在编译期暴露 —— 因此不用 `unknown` 糊过去。
 */

/** 内核事件（seq 续读的唯一单位；与 core/engine 的 KernelEvent 同构）。 */
export interface KernelWireEventView {
  seq: number;
  type: string;
  sessionId: string;
  ts: number;
  data?: unknown;
  turn?: number;
  step?: number;
}

/** 工具卡投影（已结算/进行中）。 */
export interface KernelToolView {
  toolCallId: string;
  toolName: string;
  status: "running" | "ok" | "failed";
  content?: string;
  error?: string;
  args?: unknown;
}

/** 会话投影：一次拿到可渲染状态（断线重连不必自己重放事件）。 */
export interface KernelProjectionView {
  sessionId: string;
  status: "idle" | "running" | "done" | "budget" | "aborted" | "silent" | "no-progress" | "error";
  turn: number;
  step: number;
  finalText: string;
  reasoning: string;
  tools: KernelToolView[];
  progress: unknown[];
  context: unknown;
  usage: unknown;
  lastSeq: number;
}

/** kernel:events —— 按 cursor 续读；needsResync=true 表示日志已被裁，必须整表重拉。 */
export interface KernelEventsResult {
  events: KernelWireEventView[];
  cursor: number;
  lastSeq: number;
  needsResync: boolean;
  retainedFrom: number;
}

/** kernel:view —— 会话投影。 */
export interface KernelViewResult {
  ok: boolean;
  view: KernelProjectionView | null;
  reason?: string;
}

/** kernel:runLog —— 磁盘 JSONL 运行日志（含坏行与缺口，必须原样呈现）。 */
export interface KernelRunLogResult {
  ok: boolean;
  events?: KernelWireEventView[];
  corrupt?: Array<{ line: number; error: string }>;
  gaps?: Array<[number, number]>;
  lastSeq?: number;
  reason?: string;
}

/** kernel:tree —— append-only 会话树快照。 */
export interface KernelTreeResult {
  ok: boolean;
  snapshot?: {
    sessionId: string;
    activeLeaf: string | null;
    entries: Array<{ id: string; parentId: string | null; type: string; ts: number }>;
    leaves: string[];
  };
  corrupt?: number;
  created?: boolean;
  reason?: string;
}

/** kernel:branch —— 移动活动叶子（只追加指针，不复制/不删除）。 */
export interface KernelBranchResult {
  ok: boolean;
  snapshot?: KernelTreeResult["snapshot"];
  reason?: string;
}

/** kernel 域方法（preload 由契约白名单自动生成，这里只声明 UI 消费的方法）。 */
export interface KernelDomain {
  events(payload?: { cursor?: number; sessionId?: string; limit?: number }): Promise<KernelEventsResult>;
  view(payload: { sessionId: string }): Promise<KernelViewResult>;
  runLog(payload: { sessionId: string; cursor?: number; limit?: number }): Promise<KernelRunLogResult>;
  tree(payload: { sessionId: string }): Promise<KernelTreeResult>;
  branch(payload: { sessionId: string; entryId?: string | null }): Promise<KernelBranchResult>;
}
