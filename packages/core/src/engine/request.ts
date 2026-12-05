/**
 * 请求装配（request）：让「回放 transcript」真的能复现一次请求。
 *
 * 为什么需要它（最容易漏的一环）：
 *   system prompt 是稳定的、历史是持久的，但**工具面会变**——用户切换会话的浏览器控制、
 *   器魂关门某一路、扩展装/卸工具。若工具面的变化不进入对话本身，那么：
 *     · 同一份 transcript 在不同时刻发出的请求并不相同（回放不等于复现）；
 *     · 模型看不到「你原来能用的那 5 个工具没了」，于是继续调一个已被撤掉的工具，
 *       拿到 unknown-tool 后开始胡猜（这是长任务里最常见的"莫名退化"）。
 *
 * 本模块只做两件事：
 *   ① `diffToolSurface`：比较前后两次广播的工具名，给出 added/removed；
 *   ② `toolSurfaceNote`：把差异写成一条**可回放的开发者提示**（内容确定，不依赖时间/随机）。
 * 语义（与 Pi 的 declareToolChanges 同构）：只声明变化、不重述全量；
 * 新请求序列或工具面未变时返回 null（不污染上下文，也不破坏 KV 前缀）。
 */

export interface ToolSurfaceDiff {
  added: string[];
  removed: string[];
  /** 是否发生变化（added/removed 都为空时为 false）。 */
  changed: boolean;
}

/** 比较两次工具面（顺序无关；重复名去重，避免注册表里同名两次导致假差异）。 */
export function diffToolSurface(previous: readonly string[], next: readonly string[]): ToolSurfaceDiff {
  const before = new Set(previous);
  const after = new Set(next);
  const added: string[] = [];
  const removed: string[] = [];
  for (const name of after) if (!before.has(name)) added.push(name);
  for (const name of before) if (!after.has(name)) removed.push(name);
  // 排序保证确定性：同一次变化在不同端/不同轮算出的提示逐字相同（否则会破坏前缀缓存）。
  added.sort();
  removed.sort();
  return { added, removed, changed: added.length > 0 || removed.length > 0 };
}

/**
 * 把工具面变化写成一条提示（role=user 的元消息）。
 *
 * 为什么用 user 消息而不是 system：system 段必须字节级稳定（`assertStableUnchanged`），
 * 工具面却会随用户操作变化；写进 system 等于每轮换一次前缀，直接毁掉 KV 缓存。
 */
export function toolSurfaceNote(diff: ToolSurfaceDiff): string | null {
  if (!diff.changed) return null;
  const lines: string[] = ["【工具面变化】本轮开始，你可用的工具与上一轮不同："];
  if (diff.removed.length > 0) {
    lines.push(`- 已不可用：${diff.removed.join("、")}（不要再调用它们；需要时先向用户说明）`);
  }
  if (diff.added.length > 0) {
    lines.push(`- 新可用：${diff.added.join("、")}`);
  }
  lines.push("其余工具保持不变。请据此调整下一步动作。");
  return lines.join("\n");
}

export interface RequestAssemblyInput {
  /** 稳定前缀（身份/规则/技能清单），必须字节级不变。 */
  stable: string;
  /** 本轮易变内容（时间/记忆召回/技能/扩展/器魂），每轮可不同。 */
  volatile: string;
  /** 历史消息（不含本轮用户消息）。 */
  history: readonly { role: "system" | "user" | "assistant" | "tool"; content: string }[];
  /** 本轮用户消息（已加时间戳）。 */
  userText: string;
  /** 上一轮广播的工具名（首次为 undefined = 不声明差异）。 */
  previousTools?: readonly string[];
  /** 本轮工具名。 */
  tools: readonly string[];
}

export interface AssembledRequest<T> {
  messages: T[];
  /** 本轮的工具面差异（未变化时为 changed=false）。 */
  diff: ToolSurfaceDiff;
  /** 是否注入了一条"工具面变化"提示。 */
  noteInjected: boolean;
}

/**
 * 装配一次请求的消息数组。
 *
 * 顺序固定：stable（system）→ 历史 → 工具面变化提示（user）→ 本轮用户消息（含 volatile）。
 * 为什么提示放在用户消息**之前**：它是"环境说明"，模型应当先读环境再读指令；
 * 放在之后会被当成对上一句的回答。
 */
export function assembleRequest<T>(input: RequestAssemblyInput, wrap: (m: {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}) => T): AssembledRequest<T> {
  const diff = input.previousTools ? diffToolSurface(input.previousTools, input.tools) : { added: [], removed: [], changed: false };
  const note = toolSurfaceNote(diff);
  const messages: T[] = [];
  messages.push(wrap({ role: "system", content: input.stable }));
  for (const message of input.history) messages.push(wrap(message as { role: "system" | "user" | "assistant" | "tool"; content: string }));
  if (note) messages.push(wrap({ role: "user", content: note }));
  messages.push(wrap({ role: "user", content: `${input.userText}\n\n${input.volatile}`.trimEnd() }));
  return { messages, diff, noteInjected: Boolean(note) };
}

/** 工具面指纹：只在需要判断"是否需要开启新的请求序列"时用（不参与提示文本）。 */
export function toolSurfaceFingerprint(tools: readonly string[]): string {
  return [...new Set(tools)].sort().join(",");
}
