/**
 * 工具调用决策链（纯逻辑）：Agent 白名单 → 类别策略 → 敏感步骤 → 沙箱 → 规则。
 *
 * 为什么把它从 InternalToolExecutor 里抽出来：
 *   这条链现在是壳层服务里的 200 行命令式代码，只有跑起 ChatService 才能验证一条分支；
 *   而它同时被桌面、headless、子代理、定时任务四条路径复用——任何一条路径自己拼一遍，
 *   就会出现「桌面被拦、后台没拦」这类只在生产暴露的漏洞（DSH 的教训：审批必须只有一条路径）。
 *
 * 顺序即优先级（与抽出前逐条对齐，任一 deny 不可被后续 allow 覆盖）：
 *   ① Agent 工具白名单（最前：不同 Agent 的能力边界不该先跑到沙箱再兜底）
 *   ② 装配完整性（registry/sandbox 缺失 → fail-closed）
 *   ③ 类别策略 deny
 *   ④ 沙箱 deny（八步链的结论，已包含越界/危险命令/白名单）
 *   ⑤ 规则守卫 deny（「不要改 dist/」这类可判定规则）
 *   ⑥ 需要确认：敏感步骤写死确认 || （沙箱 confirm 且策略不是 allow）
 *      · autoConfirm（定时任务）：敏感步骤仍拒（无人应答），普通确认视为预授权
 *   ⑦ 未知工具 deny（模型凭空造工具名）
 *   ⑧ 其余 allow
 *
 * 纯函数：不读环境、不弹窗、不做 IO；调用方只负责执行与要人点。
 */
import { canUseTool } from "./agent.js";
import { categoryForToolPermissions, decisionFor, type Permissions } from "./permissions.js";
import { classifySensitiveStep } from "./sensitiveSteps.js";

/** 权限类别（策略层的五个档）。 */
export type ToolCategory = "read" | "write" | "terminal" | "network" | "browser";

/** 沙箱层的判定结论（由调用方先算好，本模块只消费）。 */
export interface ToolSandboxDecision {
  action: "allow" | "confirm" | "deny";
  reason: string;
  level: number;
}

/** 规则守卫结论（可选）。 */
export interface ToolRuleDecision {
  action: "allow" | "deny";
  reason?: string;
}

export type ToolPolicyCode =
  | "ok"
  | "agent-tool-denied"
  | "not-assembled"
  | "policy-denied"
  | "sandbox-denied"
  | "rule-denied"
  | "sensitive-confirm"
  | "sandbox-confirm"
  | "policy-confirm"
  | "scheduled-sensitive-blocked"
  | "unknown-tool";

export interface ToolPolicyInput {
  toolName: string;
  args?: Record<string, unknown>;
  /** Agent 定义（只用 toolAllowlist）。 */
  agent: Pick<{ toolAllowlist?: string[] }, "toolAllowlist">;
  /** 工具是否已在注册表（未知工具在最后一步拒绝）。 */
  known: boolean;
  /** 装配是否完整（registry/sandbox 都在）。 */
  assembled: boolean;
  /** 工具声明的权限（来自注册表）。 */
  toolPermissions?: Record<string, unknown>;
  /** 用户权限策略（设置 · 权限）。 */
  permissions?: Permissions;
  /** 沙箱结论（调用方用 SandboxManager.checkPermission 得到）。 */
  sandbox?: ToolSandboxDecision;
  /** 规则守卫结论。 */
  rule?: ToolRuleDecision | null;
  /** 敏感步骤写死确认（默认 true，仅调试可关）。 */
  sensitiveAlwaysConfirm?: boolean;
  /** 后台自主会话（定时任务）：无人可应答。 */
  autoConfirm?: boolean;
}

export interface ToolPolicyDecision {
  action: "allow" | "confirm" | "deny";
  code: ToolPolicyCode;
  /** 人读原因（不含 "[错误] " 前缀，调用方自行拼）。 */
  reason: string;
  category: ToolCategory;
  /** 沙箱/权限判定用的目标（文件路径 / 命令串）。 */
  target?: string;
  /** 敏感步骤信息（确认弹窗要展示的关键字段）。 */
  sensitive?: { category?: string; reason?: string };
  /** 用户在本次确认里点「本会话总是允许」是否可被记住（敏感动作永远不可）。 */
  rememberable: boolean;
}

/** 按类别取 target：终端看命令串，文件类看路径；网络/浏览器不传（各自有独立防线）。 */
export function toolTargetOf(category: ToolCategory, args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  const str = (key: string): string | undefined => {
    const value = args[key];
    return typeof value === "string" && value.length > 0 ? value : undefined;
  };
  if (category === "terminal") return str("command") ?? str("cmd");
  if (category === "write" || category === "read") return str("path");
  return undefined;
}

export function decideToolCall(input: ToolPolicyInput): ToolPolicyDecision {
  const category = categoryForToolPermissions(input.toolPermissions);
  const target = toolTargetOf(category, input.args);
  const base = { category, ...(target ? { target } : {}) } as const;
  /** 权限模式：full=全部放行；auto=工作区内直接放行/越界与异常转确认；manual/custom=按类别策略。 */
  const mode = input.permissions?.mode ?? "custom";
  const deny = (code: ToolPolicyCode, reason: string, extra: Partial<ToolPolicyDecision> = {}): ToolPolicyDecision => ({
    action: "deny",
    code,
    reason,
    ...base,
    rememberable: false,
    ...extra,
  });

  // ① Agent 白名单（undefined=全部；[]=全禁；非空=仅名单内）
  if (!canUseTool({ toolAllowlist: input.agent.toolAllowlist }, input.toolName)) {
    return deny("agent-tool-denied", `Agent 权限未包含工具 ${input.toolName}（白名单拦截）`);
  }
  // ② 装配完整性
  if (!input.assembled || !input.sandbox) {
    return deny("not-assembled", "工具执行器未装配（registry/sandbox 缺失）");
  }
  // ③ 类别策略 deny（完全放行模式不按类别拒绝）
  const policyDecision = input.permissions ? decisionFor(input.permissions, category) : null;
  if (mode !== "full" && policyDecision === "deny") {
    return deny("policy-denied", `权限设置拒绝该类别工具（${category}）`);
  }
  // ④ 沙箱 deny
  //   · full：越界 / 异常检测直接放行（硬规则命令的拦截仍由命令闸门负责）
  //   · auto：越界 / 异常检测降级为「请求确认」（工作区内续走直接的沙箱结论）
  //   · manual / custom：维持拒绝
  let autoConfirmReason: string | null = null;
  if (input.sandbox.action === "deny") {
    const workspaceOut = input.sandbox.reason === "目标越出工作目录且未授权";
    const anomaly = input.sandbox.reason.startsWith("异常检测：");
    if (mode === "full" && (workspaceOut || anomaly)) {
      // 放行：继续后面的规则 / 未知工具检查
    } else if (mode === "auto" && (workspaceOut || anomaly)) {
      autoConfirmReason = `自动放行遇到越界或危险操作，需要确认：${input.sandbox.reason}`;
    } else {
      return deny("sandbox-denied", `权限拒绝：${input.sandbox.reason}`);
    }
  }
  // ⑤ 规则守卫 deny
  if (input.rule && input.rule.action === "deny") {
    return deny("rule-denied", `规则禁止：${input.rule.reason ?? "被规则拦截"}`);
  }

  // ⑤.5 未知工具：必须在**弹窗之前**拒。
  // 旧实现把这条放在确认之后，结果是「用户为一个不存在的工具点了允许」——白点一次，
  // 而且让模型以为「这个工具存在，只是被拒了」。
  if (!input.known) {
    return deny("unknown-tool", `未知工具 ${input.toolName}（不在注册表）`);
  }
  // 完全放行模式：不再确认（敏感步骤也一并放行）
  if (mode === "full") {
    return { action: "allow", code: "ok", reason: "权限模式：完全放行", ...base, rememberable: true };
  }

  // ⑥ 确认需求：敏感步骤（写死确认）优先于普通确认；二者都只把 allow 升级成 confirm，绝不降级 deny。
  const sensitive = classifySensitiveStep({ toolName: input.toolName, params: input.args });
  const forceSensitiveConfirm = sensitive.sensitive && (input.sensitiveAlwaysConfirm ?? true);
  // 自动放行：工作区内沙箱的 confirm 一律放行，只有越界 / 异常（上方降级）与敏感步骤仍需确认。
  const sandboxConfirm = mode !== "auto" && input.sandbox.action === "confirm" && policyDecision !== "allow";
  // 手动放行 / 自定义：类别明确为 confirm 时，即使沙箱放行也要请求确认。
  const policyConfirm = mode !== "auto" && policyDecision === "confirm";
  const needsConfirm = forceSensitiveConfirm || autoConfirmReason !== null || sandboxConfirm || policyConfirm;
  if (needsConfirm) {
    if (input.autoConfirm) {
      if (forceSensitiveConfirm) {
        return deny("scheduled-sensitive-blocked", `定时任务不会自动执行敏感步骤：${sensitive.reason ?? "需要人工确认"}`, {
          rememberable: false,
          ...(sensitive.sensitive ? { sensitive: { ...(sensitive.category ? { category: sensitive.category } : {}), ...(sensitive.reason ? { reason: sensitive.reason } : {}) } } : {}),
        });
      }
      // 普通确认（写文件/终端）：任务创建即预授权，无人值守下放行。
      return { action: "allow", code: "ok", reason: "定时任务预授权放行", ...base, rememberable: true };
    }
    return {
      action: "confirm",
      code: forceSensitiveConfirm
        ? "sensitive-confirm"
        : autoConfirmReason !== null || sandboxConfirm
          ? "sandbox-confirm"
          : "policy-confirm",
      reason: forceSensitiveConfirm
        ? (sensitive.reason ?? "敏感步骤，需要确认")
        : autoConfirmReason ?? (sandboxConfirm ? (input.sandbox.reason || "该操作需要确认") : `权限设置要求确认该类别（${category}）`),
      ...base,
      // 敏感步骤不写会话白名单：allow-session 对敏感动作降级为 allow-once。
      rememberable: !forceSensitiveConfirm,
      ...(sensitive.sensitive
        ? { sensitive: { ...(sensitive.category ? { category: sensitive.category } : {}), ...(sensitive.reason ? { reason: sensitive.reason } : {}) } }
        : {}),
    };
  }

  // ⑦ 其余放行
  return { action: "allow", code: "ok", reason: "允许", ...base, rememberable: true };
}
