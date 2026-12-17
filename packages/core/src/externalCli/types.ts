/**
 * 外部 CLI 适配层（纯逻辑，零 node 依赖）。
 *
 * 为什么需要这一层：用户机器上早就装好了 Claude Code / Codex / OpenCode / Hermes 这些
 * agent CLI，它们各自是一个完整的智能体（有自己的模型订阅、工具、会话）。Loopsoar 要做的
 * 不是重造它们，而是**把它们当成另一种智能体接进来**：同一条对话界面，底下换成子进程。
 *
 * 这一层只做三件事，且全部可单测：
 *   ① 预设：每个 CLI 的「怎么调用」（可执行名 + 参数拼装）；
 *   ② 解析：把 CLI 的一行输出归一成事件（文本 / 思考 / 工具 / 会话 id / 结束）；
 *   ③ 探测：这台机器上装了哪些（注入 which，不碰 fs）。
 * 真正 spawn 进程、管超时与回收在壳层（externalCliRunner.ts）。
 */

/** 已知的外部 CLI。custom = 用户自己填命令。 */
export type ExternalCliKind = "claude" | "codex" | "opencode" | "hermes" | "gemini" | "custom";

export interface ExternalCliPreset {
  kind: ExternalCliKind;
  /** 展示名（设置页与模型菜单用）。 */
  label: string;
  /** 可执行名（PATH 里找的就是它）。 */
  bin: string;
  /** 一句话说明（设置页副标题）。 */
  hint: string;
  /** 官网/文档链接（设置页「怎么装」用）。 */
  docs?: string;
  /** 是否支持续接上一轮会话（有自己的 session id）。 */
  supportsResume: boolean;
  /** 是否支持指定模型。 */
  supportsModel: boolean;
}

/** 一次调用的入参：只放「所有 CLI 都能理解」的四件事。 */
export interface ExternalCliInvocation {
  kind: ExternalCliKind;
  prompt: string;
  /** 工作目录（CLI 的工具都以它为根）。 */
  cwd: string;
  /** 指定模型（不支持则忽略）。 */
  model?: string;
  /** 续接的外部会话 id（不支持则忽略）。 */
  resumeSessionId?: string;
  /**
   * 推理等级（UI 的档位选择）。各家的表达方式不同，由 args.ts 按 kind 翻译；
   * 不认识这个概念的 CLI 直接忽略 —— 绝不硬塞一个它可能报错的参数。
   */
  reasoningEffort?: string;
  /** 自定义 CLI 的命令与参数模板（kind=custom 时必填）。 */
  customBin?: string;
  customArgs?: string[];
}

/** 归一后的事件（壳层据此映射到 chat:stream:*）。 */
export type ExternalCliEvent =
  /** 正文增量。 */
  | { type: "text"; text: string }
  /** 思考/推理增量（有的 CLI 会单独给出来）。 */
  | { type: "reasoning"; text: string }
  /** 工具调用（只做展示：外部 CLI 的工具在它自己进程里执行）。 */
  | { type: "tool"; name: string; detail?: string }
  /** 结构化的工具开始（ACP）：带 id 与原始入参，渲染层能画出真实的工具节点。 */
  | { type: "tool_call"; id: string; name: string; status: string; input?: unknown }
  /** 结构化工具状态更新（ACP）：in_progress / completed / failed。 */
  | { type: "tool_update"; id: string; status: string; content?: string }
  /** 外部会话 id（用于续接）。 */
  | { type: "session"; sessionId: string }
  /** 结束：finalText 是这一轮的权威全文（CLI 给了就用它覆盖累积文本）。 */
  | { type: "done"; finalText?: string }
  /** 出错。 */
  | { type: "error"; message: string }
  /** 心跳/进度（不是正文）：外部 CLI 长时间无输出时安抚用户；带 context 时同时更新上下文占用。 */
  | { type: "progress"; note: string; context?: { used: number; cap: number } };

export const EXTERNAL_CLI_PRESETS: readonly ExternalCliPreset[] = [
  {
    kind: "claude",
    label: "Claude Code",
    bin: "claude",
    hint: "Anthropic 官方 CLI；用你的 Claude 订阅跑，支持 stream-json 增量与会话续接。",
    docs: "npm i -g @anthropic-ai/claude-code",
    supportsResume: true,
    supportsModel: true,
  },
  {
    kind: "codex",
    label: "Codex CLI",
    bin: "codex",
    hint: "OpenAI 官方 CLI；codex exec --json 输出结构化事件。",
    docs: "npm i -g @openai/codex",
    supportsResume: true,
    supportsModel: true,
  },
  {
    kind: "opencode",
    label: "OpenCode",
    bin: "opencode",
    hint: "开源终端 agent；opencode run --format json，支持多供应商与 --agent。",
    docs: "npm i -g opencode-ai",
    supportsResume: true,
    supportsModel: true,
  },
  {
    kind: "hermes",
    label: "Hermes Agent",
    bin: "hermes",
    hint: "带工具调用的本地 agent；-z 单次执行，输出纯文本。",
    supportsResume: true,
    supportsModel: true,
  },
  {
    kind: "gemini",
    label: "Gemini CLI",
    bin: "gemini",
    hint: "Google 官方 CLI；-p 单次执行，--output-format json 给结构化结果。",
    docs: "npm i -g @google/gemini-cli",
    supportsResume: false,
    supportsModel: true,
  },
  {
    kind: "custom",
    label: "自定义命令",
    bin: "",
    hint: "任何吃一条提示词、把结果打到 stdout 的程序；参数里用 {prompt} 占位。",
    supportsResume: false,
    supportsModel: false,
  },
];

export function presetOf(kind: ExternalCliKind): ExternalCliPreset | null {
  return EXTERNAL_CLI_PRESETS.find((preset) => preset.kind === kind) ?? null;
}
