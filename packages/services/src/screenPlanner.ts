import type { LlmContentPart, LlmMessage, LlmRequest } from "loopsoar-core/llm";
import type { CommandStreamOptions } from "loopsoar-core/screen";
import type { ScreenObservation } from "./screenRun.js";

function promptFor(
  goal: string,
  observation: ScreenObservation,
  options: CommandStreamOptions,
  progress?: string,
  hint?: string,
): string {
  const capabilities = options.capabilities?.join(", ") ?? "只读定位";
  return [
    "你是 Loopsoar 屏幕操作决策器。",
    "每次只输出一行严格 JSON 命令，不带 Markdown、不带代码围栏、不输出解释。",
    "每行必须以 LF 换行；多余字段、未知 op、未经签发的引用都会被拒绝。",
    `本轮可用能力：${capabilities}。`,
    `用户目标：${goal}`,
    ...(progress ? [`当前已验证进度：\n${progress}`] : []),
    ...(hint ? [`只读复盘给出的修订子目标：${hint}`] : []),
    `当前观察：${observation.summary}`,
    "只有需要声明任务已完成时才使用 done；done 只申请宿主验收，不代表完成。",
  ].join("\n");
}

export function buildScreenPlanRequest(input: {
  readonly goal: string;
  readonly observation: ScreenObservation;
  readonly commandOptions: CommandStreamOptions;
  readonly signal: AbortSignal;
  readonly progress?: string;
  readonly hint?: string;
}): LlmRequest {
  const parts: LlmContentPart[] = [
    {
      type: "text",
      text: promptFor(
        input.goal,
        input.observation,
        input.commandOptions,
        input.progress,
        input.hint,
      ),
    },
  ];
  if (input.observation.image) {
    parts.push({
      type: "image",
      mime: input.observation.image.mime,
      base64: input.observation.image.base64,
    });
  }
  const messages: LlmMessage[] = [
    { role: "system", content: "输出严格 JSONL；不得请求通用工具或执行任意脚本。" },
    { role: "user", content: parts },
  ];
  return {
    messages,
    tools: [],
    maxTokens: 512,
    signal: input.signal,
  };
}

export function buildScreenReviewRequest(input: {
  readonly goal: string;
  readonly observation: ScreenObservation;
  readonly progress: string;
  readonly blockedStep: string;
  readonly signal: AbortSignal;
}): LlmRequest {
  const parts: LlmContentPart[] = [
    {
      type: "text",
      text: [
        "只读复盘，不要执行动作，也不要继续重复刚才的无进展步骤。",
        '只输出一个严格 JSON：{"subgoal":"下一段可验证的子目标"}。',
        `用户目标：${input.goal}`,
        `已验证进度：\n${input.progress}`,
        `被判定循环的步骤：${input.blockedStep}`,
        `当前观察：${input.observation.summary}`,
      ].join("\n"),
    },
  ];
  if (input.observation.image) {
    parts.push({
      type: "image",
      mime: input.observation.image.mime,
      base64: input.observation.image.base64,
    });
  }
  return {
    messages: [
      { role: "system", content: "只做只读复盘，不请求工具，不调用输入。" },
      { role: "user", content: parts },
    ],
    tools: [],
    maxTokens: 160,
    signal: input.signal,
  };
}

export function buildScreenVerifyRequest(input: {
  readonly goal: string;
  readonly observation: ScreenObservation;
  readonly signal: AbortSignal;
}): LlmRequest {
  const parts: LlmContentPart[] = [
    {
      type: "text",
      text: [
        "判断最新屏幕观察是否已经证明用户目标完成。",
        '只输出一个严格 JSON：{"matches":true|false,"proven":true|false}。',
        "matches=当前观察与目标结果一致；proven=观察中有可核对的状态证据。",
        `用户目标：${input.goal}`,
        `最新观察：${input.observation.summary}`,
      ].join("\n"),
    },
  ];
  if (input.observation.image) {
    parts.push({
      type: "image",
      mime: input.observation.image.mime,
      base64: input.observation.image.base64,
    });
  }
  return {
    messages: [
      { role: "system", content: "只做结果验收，不执行操作，不请求工具。" },
      { role: "user", content: parts },
    ],
    tools: [],
    maxTokens: 96,
    signal: input.signal,
  };
}
