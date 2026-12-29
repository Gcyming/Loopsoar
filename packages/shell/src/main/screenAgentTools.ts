/**
 * Agent 发起的屏幕任务入口。
 *
 * 模型只能提出「需要屏幕」并说明目标；不能自己授权、选窗口或直接开始代操作。
 * 本工具通过 AskBus 连续发出两张选择题卡：
 *   ① 授权方式（只读观察 / 引导 / 代操作 / 不允许）
 *   ② 具体可见目标（内置浏览器标签 / Windows 窗口）
 * 只有用户在卡片里明确选择后，才调用本机屏幕运行时启动任务。
 */
import { z } from "zod";
import type {
  ScreenActionResult,
  ScreenMode,
  ScreenPickInput,
  ScreenScopeCandidate,
  ScreenStartInput,
} from "loopsoar-contracts";
import type { ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import type { AskBus, AskUserAnswer } from "./askBus.js";

export const SCREEN_OPERATE_TOOL_NAME = "screen_operate";
const SCREEN_PERMISSION_TIMEOUT_MS = 240_000;
const MAX_SCREEN_TARGETS = 8;

export interface ScreenAgentRuntime {
  pick(input: ScreenPickInput): Promise<ScreenActionResult>;
  start(input: ScreenStartInput): Promise<ScreenActionResult>;
  isActive(): boolean;
}

const MODE_CHOICES: ReadonlyArray<{
  mode: ScreenMode;
  label: string;
  description: string;
}> = [
  {
    mode: "observe",
    label: "只读观察",
    description: "只查看屏幕并汇报，不点击、不输入，也不会改动任何内容。",
  },
  {
    mode: "guide",
    label: "引导操作",
    description: "标出位置和步骤，仍由你亲自完成点击与输入。",
  },
  {
    mode: "agent",
    label: "由 Loopsoar 代操作",
    description: "Loopsoar 可以点击和输入；敏感步骤仍会逐次征求确认。",
  },
];
const DENY_LABEL = "暂不使用屏幕";

function clipped(text: string, max: number): string {
  return String(text ?? "").trim().slice(0, max);
}

function modeLabel(mode: ScreenMode): string {
  return MODE_CHOICES.find((choice) => choice.mode === mode)?.label ?? mode;
}

function startFailureText(error?: string, blockReason?: string): string {
  const code = error ?? blockReason ?? "UNKNOWN";
  const hints: Record<string, string> = {
    DESKTOP_SCREEN_OPERATION_DISABLED: "桌面屏幕操作总开关已关闭，请在“设置 → 权限”中开启",
    BROWSER_CONTROL_OFF: "浏览器代操作需要先开启当前会话的浏览器控制",
    MODEL_UNAVAILABLE: "当前模型不可用或不支持视觉输入",
    PROBE_UNAVAILABLE: "物理输入探针不可用，无法安全执行代操作",
    TARGET_CHANGED: "目标窗口或页面的位置/状态已经变化，请重新发起",
    NO_TARGET: "目标已不可见，请先打开要操作的页面或窗口",
    AGENT_TAB_UNAVAILABLE: "无法建立可见的 Agent 任务页",
    ORIGIN_MISMATCH: "任务页与所选页面不属于同一站点",
    NO_ACTUAL_URL: "所选页面没有可验证的真实地址",
  };
  return `${hints[code] ?? "本机屏幕运行时拒绝启动"}（${code}）`;
}

/** 把候选目标转成不重复的 AskBus 选项；label 给用户看，回填后仍能映射回 scopeId。 */
export function buildScreenTargetOptions(
  candidates: readonly ScreenScopeCandidate[],
): Array<{ label: string; description: string; candidate: ScreenScopeCandidate }> {
  const out: Array<{ label: string; description: string; candidate: ScreenScopeCandidate }> = [];
  const labels = new Set<string>();
  for (const candidate of candidates) {
    if (out.length >= MAX_SCREEN_TARGETS) break;
    const base = clipped(candidate.label, 180) || "未命名屏幕目标";
    let label = base;
    let suffix = 2;
    while (labels.has(label)) {
      label = `${base} · ${suffix}`;
      suffix += 1;
    }
    labels.add(label);
    out.push({
      label,
      description: clipped(candidate.detail ?? "", 300) || (
        candidate.kind === "windows" ? "当前可见的 Windows 窗口" : "当前可见的内置浏览器范围"
      ),
      candidate,
    });
  }
  return out;
}

function permissionQuestion(goal: string, reason?: string): string {
  const task = clipped(goal, 1_500);
  const why = clipped(reason ?? "", 240);
  return (
    `是否允许 Loopsoar 使用屏幕完成这项任务？任务：${task}` +
    (why ? `。原因：${why}` : "。")
  );
}

export function registerScreenAgentTools(
  registry: ToolRegistry,
  deps: {
    askBus: AskBus;
    runtime: ScreenAgentRuntime;
    /** 桌面屏幕操作总开关；关闭时仍允许内置浏览器屏幕操作。 */
    getDesktopEnabled?: () => boolean;
  },
): void {
  registry.register({
    name: SCREEN_OPERATE_TOOL_NAME,
    description: [
      "本机屏幕操作唯一入口。当前对话确实需要查看或操作本机可见屏幕（Windows 应用、桌面 GUI、真实点击输入）时必须调用本工具。",
      "不要用 terminal_run + 外部 MCP（如 remote_status / remote_exec / remote_screenshot）替代本机屏幕操作；只有用户明确要求远程设备、手机或 MCP 时才使用那些外部工具。",
      "普通文本、文件或浏览器 DOM 工具能完成的任务不要调用本工具。",
      "调用后依次让用户选择题确认授权方式与具体目标；只有用户明确选择才启动，拒绝/跳过/取消即停止。",
      "启动后不要声称任务完成，后续由屏幕执行器运行并汇报状态；同一任务不要重复调用。",
    ].join(" "),
    permissions: { read: true },
    risk: "high",
    concurrencySafe: false,
    maxResultChars: 2_000,
    schema: z.object({
      goal: z.string().trim().min(1).max(1_500),
      reason: z.string().trim().min(1).max(240).optional(),
      recommendedMode: z.enum(["observe", "guide", "agent"]).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as {
        goal?: string;
        reason?: string;
        recommendedMode?: ScreenMode;
      };
      const sessionId = clipped(ctx.sessionId ?? "", 120);
      const goal = clipped(params.goal ?? "", 1_500);
      const reason = clipped(params.reason ?? "", 240);
      if (!sessionId) {
        return { ok: false, content: "屏幕操作未发起：当前没有关联会话。" };
      }
      if (!goal) {
        return { ok: false, content: "屏幕操作未发起：缺少具体任务目标。" };
      }
      if (deps.runtime.isActive()) {
        return {
          ok: false,
          content: "已有屏幕任务在运行。请等待当前任务结束，不要重复发起或并行操作。",
        };
      }

      let modeAnswer: AskUserAnswer;
      try {
        modeAnswer = await deps.askBus.request({
          question: permissionQuestion(goal, reason),
          header: "屏幕操作授权",
          options: [
            ...MODE_CHOICES.map((choice) => ({
              label: choice.label,
              description: choice.description,
              recommended: choice.mode === params.recommendedMode,
            })),
            {
              label: DENY_LABEL,
              description: "不读取屏幕，也不启动任何屏幕任务。",
            },
          ],
          allowFreeText: false,
          timeoutMs: SCREEN_PERMISSION_TIMEOUT_MS,
          sessionId,
          kind: "ask",
        });
      } catch {
        return { ok: false, content: "屏幕操作未发起：无法向界面发送授权问题。" };
      }

      const pickedModeText = modeAnswer.choice ?? modeAnswer.answer ?? "";
      const mode = MODE_CHOICES.find((choice) => choice.label === pickedModeText)?.mode;
      if (modeAnswer.cancelled || modeAnswer.skipped || !mode) {
        return {
          ok: true,
          content:
            "用户没有授权屏幕操作，或选择暂不使用屏幕。不要再次调用 screen_operate；" +
            "请说明未执行屏幕操作，并在需要时提供不依赖屏幕的替代方案。",
        };
      }

      const desktopEnabled = deps.getDesktopEnabled?.() !== false;
      let candidates: ScreenScopeCandidate[] = [];
      try {
        const [browser, windows] = await Promise.all([
          deps.runtime.pick({ sessionId, kind: "browser" }).catch(() => null),
          desktopEnabled
            ? deps.runtime.pick({ sessionId, kind: "windows" }).catch(() => null)
            : Promise.resolve(null),
        ]);
        candidates = [
          ...(browser?.status?.candidates ?? []),
          ...(desktopEnabled ? (windows?.status?.candidates ?? []) : []),
        ];
      } catch {
        candidates = [];
      }
      const targets = buildScreenTargetOptions(candidates);
      if (targets.length === 0) {
        return {
          ok: false,
          content: desktopEnabled
            ? "用户已选择授权方式，但当前没有可选择的可见浏览器标签或 Windows 窗口。" +
              "请让用户先打开目标页面或应用，再重新请求屏幕操作；不要猜测目标。"
            : "桌面屏幕操作总开关已关闭，且当前没有可用的内置浏览器屏幕范围。" +
              "浏览器屏幕操作不受此开关影响；如需操作 Windows 桌面，请让用户先在“设置 → 权限”中开启总开关。",
        };
      }

      let targetAnswer: AskUserAnswer;
      try {
        targetAnswer = await deps.askBus.request({
          question: "请选择本次任务要使用的具体屏幕范围。",
          header: "选择屏幕范围",
          options: targets.map((target) => ({
            label: target.label,
            description: target.description,
          })),
          allowFreeText: false,
          timeoutMs: SCREEN_PERMISSION_TIMEOUT_MS,
          sessionId,
          kind: "ask",
        });
      } catch {
        return { ok: false, content: "屏幕操作未发起：无法发送目标选择问题。" };
      }

      const targetText = targetAnswer.choice ?? targetAnswer.answer ?? "";
      const target = targets.find((item) => item.label === targetText);
      if (targetAnswer.cancelled || targetAnswer.skipped || !target) {
        return {
          ok: true,
          content:
            "用户取消了屏幕目标选择。不要启动屏幕任务，也不要再次追问；" +
            "请保持当前对话，等待用户下一步指示。",
        };
      }

      if (target.candidate.kind === "windows" && deps.getDesktopEnabled?.() === false) {
        return {
          ok: false,
          content:
            "桌面屏幕操作总开关已关闭，Windows 目标不能启动。" +
            "如需操作桌面，请让用户先在“设置 → 权限”中开启；内置浏览器屏幕操作不受影响。",
        };
      }

      let started: ScreenActionResult;
      try {
        started = await deps.runtime.start({
          sessionId,
          scopeId: target.candidate.scopeId,
          mode,
          goal,
        });
      } catch {
        return { ok: false, content: "屏幕任务启动失败：本机屏幕运行时不可用。" };
      }
      if (!started.ok) {
        return {
          ok: false,
          content: `屏幕任务启动失败：${startFailureText(started.error, started.status?.blockReason)}`,
        };
      }

      return {
        ok: true,
        content:
          `用户已通过选择题授权「${modeLabel(mode)}」，目标：${target.label}。` +
          "屏幕任务已经启动。不要声称任务已经完成，也不要重复发起授权；" +
          "后续由本机屏幕执行器运行并展示状态。",
      };
    },
  });
}
