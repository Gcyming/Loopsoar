/**
 * 智能体档案的界面类型（从 types.d.ts 拆出）。
 *
 * 为什么单独成文件：types.d.ts 承载整个 LoopsoarAPI 表面，已有 1400 行上限；
 * 而「智能体」是一整块相对独立的领域（档案 + 外部 CLI 连接 + 探测结果），放一起更好找。
 */
import type { ExternalCliKind } from "./externalCliTypes.js";

export interface AgentSummary {
  id: string;
  name: string;
  role: string;
  description: string | null;
  builtin: boolean;
  loopId: string | null;
  toolCount: number | null;
  /** 只读回显已有白名单，切换模型重存档案时必须原样保留。 */
  toolAllowlist?: string[];
  isDefault: boolean;
  /** 定制字段（表单回填）：角色提示词 / 轮数 / CLI 工作区 / 是否对 CLI 可见 / 连接方式。 */
  systemPromptAppend?: string;
  maxRounds?: number;
  workspaceRoot?: string;
  cliExposed?: boolean;
  /** 连接方式：空 = 用 Loopsoar 自己的模型服务；否则这一轮交给外部 CLI 子进程。 */
  cliKind?: ExternalCliKind;
  cliBin?: string;
  cliModel?: string;
  cliArgs?: string[];
  updatedAt?: number;
}

/** 保存智能体档案的入参：档案的可编辑面（内置/统计字段不可写，其余可选）。 */
export type AgentProfileInput = Partial<Omit<AgentSummary, "builtin" | "toolCount" | "isDefault" | "updatedAt">> & {
  id: string;
  name: string;
  role: string;
  description?: string | null;
  loopId?: string | null;
  toolAllowlist?: string[];
};
