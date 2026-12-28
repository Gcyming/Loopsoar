/**
 * 工具注册表（§4.3 S4）
 * ToolPermissions / ToolDefinition / ToolContext / ToolResult 接口 + ToolRegistry 类
 */
import type { ZodTypeAny } from "zod";
import { EMPTY_TOOL_PARAMETERS, zodToJsonSchema, type JsonSchemaWarning } from "./jsonSchema.js";
import {
  validateToolArguments,
  type ToolArgumentValidationOptions,
  type ToolArgumentValidationResult,
} from "./jsonSchemaValidation.js";

export interface ToolPermissions {
  read?: boolean;
  write?: boolean;
  terminal?: boolean;
  network?: boolean;
  /**
   * 浏览器操作（Agent 操控内嵌浏览器：导航/点击/输入/按键/滚动/标签…）。
   * 策略层按 browser 档判定；沙箱层没有新档位，仍按 network（L4）判定（见 services/chat.ts 的 kindOfTool）。
   * 直接抓取 URL 的 web_fetch 不属于浏览器操控，继续声明 network。
   */
  browser?: boolean;
}

export type ToolRiskLevel = "low" | "medium" | "high" | "critical";

export interface ToolDefinition {
  name: string;
  description: string;
  permissions: ToolPermissions;
  schema: ZodTypeAny;
  /** 显式 JSON Schema（扩展工具等非 zod 声明来源；优先于 schema 推导）。 */
  parameters?: unknown;
  /** 风险等级；省略时按 permissions 推导（只读 low / 网络 medium / 写入·终端·浏览器 high）。 */
  risk?: ToolRiskLevel;
  /** 是否可与同轮其它工具并行执行；省略时按只读推导。 */
  concurrencySafe?: boolean;
  /** 单次结果进入模型上下文的最大字符数；省略时 20000。 */
  maxResultChars?: number;
  execute(ctx: ToolContext): Promise<ToolResult>;
}

/** 注册表对外暴露的规范化工具元数据（策略/调度/UI 用，不含 schema/执行函数）。 */
export interface ToolMetadata {
  name: string;
  readOnly: boolean;
  concurrencySafe: boolean;
  risk: ToolRiskLevel;
  maxResultChars: number;
}

export interface ToolSchemaOptions {
  /** 按名字稳定排序（默认 true）；false 时保持注册顺序。 */
  sort?: boolean;
  /** 是否压缩描述空白/截断超长描述（默认 true）。 */
  slimDescriptions?: boolean;
  /** 描述最大字符数（默认 320；<=0 不截断但归一空白）。 */
  maxDescriptionChars?: number;
}

export interface ToolCallValidationResult extends ToolArgumentValidationResult {
  /** 工具是否已注册。 */
  found: boolean;
}

export const DEFAULT_TOOL_RESULT_MAX_CHARS = 20_000;
export const DEFAULT_TOOL_DESCRIPTION_MAX_CHARS = 320;

/** 描述瘦身：折叠空白（含换行）并按句读在预算内截断，避免把大段 README 塞进工具面。 */
export function slimToolDescription(description: string, maxChars = DEFAULT_TOOL_DESCRIPTION_MAX_CHARS): string {
  const normalized = String(description ?? "").replace(/\s+/g, " ").trim();
  if (!normalized || !Number.isFinite(maxChars) || maxChars <= 0) return normalized;
  const limit = Math.floor(maxChars);
  const chars = [...normalized];
  if (chars.length <= limit) return normalized;
  if (limit <= 1) return "…".slice(0, limit);
  const budget = limit - 1;
  const head = chars.slice(0, budget).join("");
  const minBreak = Math.floor(head.length * 0.5);
  let boundary = -1;
  for (const mark of ["。", "；", "！", "？", ";", "!", "?", "."]) {
    const idx = head.lastIndexOf(mark);
    if (idx + 1 > boundary) boundary = idx + 1;
  }
  const cut = boundary >= minBreak ? head.slice(0, boundary) : head;
  return `${cut.trimEnd()}…`;
}

/** 按 permissions 推导只读（read 且没有任何写/终端/网络/浏览器能力）。 */
export function deriveToolReadOnly(permissions: ToolPermissions): boolean {
  return (
    permissions.read === true &&
    !permissions.write &&
    !permissions.terminal &&
    !permissions.network &&
    !permissions.browser
  );
}

/** 由定义推导规范化元数据；任意字段缺失/非法时取保守默认。 */
export function deriveToolMetadata(def: ToolDefinition): ToolMetadata {
  const readOnly = deriveToolReadOnly(def.permissions);
  const risk: ToolRiskLevel =
    def.risk ??
    (readOnly
      ? "low"
      : def.permissions.write || def.permissions.terminal || def.permissions.browser
        ? "high"
        : def.permissions.network
          ? "medium"
          : "high");
  const rawMax = def.maxResultChars;
  const maxResultChars =
    typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > 0
      ? Math.floor(rawMax)
      : DEFAULT_TOOL_RESULT_MAX_CHARS;
  return {
    name: def.name,
    readOnly,
    concurrencySafe: def.concurrencySafe ?? readOnly,
    risk,
    maxResultChars,
  };
}

export interface ToolContext {
  agentId: string;
  sessionId?: string;
  platform: any;
  params: unknown;
  signal?: AbortSignal;
}

export interface ToolResult {
  ok: boolean;
  content: string;
  error?: string;
  /** 可选图片附件：仅注入当前工具轮的模型上下文，不写入会话历史。 */
  images?: { mime: string; base64: string }[];
}

export class ToolRegistry {
  private store = new Map<string, ToolDefinition>();
  /** 最近一次 toolSchemas() 的 schema 降级记录（诊断用；每次调用重置）。 */
  private schemaWarnings: { tool: string; warning: JsonSchemaWarning }[] = [];

  register(def: ToolDefinition, opts?: { force?: boolean }): void {
    if (this.store.has(def.name) && !opts?.force) {
      throw new Error(`工具已注册：${def.name}`);
    }
    this.store.set(def.name, def);
  }

  get(name: string): ToolDefinition | undefined {
    return this.store.get(name);
  }

  list(): ToolDefinition[] {
    return Array.from(this.store.values());
  }

  has(name: string): boolean {
    return this.store.has(name);
  }

  /** 精确撤销单个工具（插件卸载 / 桥接 dispose 用）；返回是否真的删除了。 */
  unregister(name: string): boolean {
    return this.store.delete(name);
  }

  clear(): void {
    this.store.clear();
  }

  /** 最近一次 toolSchemas() 中发生的 schema 降级（未知 zod 类型/畸形 schema）。 */
  getSchemaWarnings(): ReadonlyArray<{ tool: string; warning: JsonSchemaWarning }> {
    return this.schemaWarnings;
  }

  /**
   * 取工具参数的 JSON Schema：显式 `parameters`（扩展工具自带 JSON Schema）优先，
   * 否则由 zod schema 转换（见 tools/jsonSchema.ts）。
   * 转换异常一律 fail-closed 回退空 object——坏 schema 不能拖垮整轮对话。
   */
  private parametersFor(def: ToolDefinition, recordWarnings = true): unknown {
    if (def.parameters !== undefined) return def.parameters;
    try {
      const { schema, warnings } = zodToJsonSchema(def.schema);
      if (recordWarnings) {
        for (const warning of warnings) this.schemaWarnings.push({ tool: def.name, warning });
      }
      return schema;
    } catch (err) {
      if (recordWarnings) {
        this.schemaWarnings.push({
          tool: def.name,
          warning: {
            path: "$",
            typeName: "unknown",
            reason: `zod→JSON Schema 转换异常（已回退空 object）：${err instanceof Error ? err.message : String(err)}`,
          },
        });
      }
      return { ...EMPTY_TOOL_PARAMETERS, properties: {} };
    }
  }

  /** 取工具的规范化元数据（未注册返回 undefined）。 */
  metadata(name: string): ToolMetadata | undefined {
    const def = this.store.get(name);
    return def ? deriveToolMetadata(def) : undefined;
  }

  /**
   * 执行前校验/修复模型给的参数。
   * 不执行工具；返回修复后的参数与可读错误，供 tool_loop/调用方在 run 前拦截。
   */
  validateCall(
    name: string,
    rawArgs: unknown,
    options?: ToolArgumentValidationOptions,
  ): ToolCallValidationResult {
    const def = this.store.get(name);
    if (!def) {
      return {
        found: false,
        ok: false,
        value: rawArgs,
        errors: [`工具未注册：${name}`],
        repairs: [],
      };
    }
    const schema = this.parametersFor(def, false);
    const result = validateToolArguments(schema, rawArgs, options);
    return { found: true, ...result };
  }

  /**
   * 输出 OpenAI function 数组格式。
   * parameters 优先用工具显式声明的 JSON Schema（扩展工具），否则由 zod schema 转换；
   * 内置工具的参数（类型/必填/枚举/边界）因此对模型可见（P2-1）。
   * 默认按工具名稳定排序（避免注册顺序不同导致提示词缓存失效），并对超长描述做瘦身；
   * 传 `{ sort: false }` 可保留注册/过滤顺序。
   */
  toolSchemas(
    toolsOnly?: string[],
    options: ToolSchemaOptions = {},
  ): Array<{ type: "function"; function: { name: string; description: string; parameters: unknown } }> {
    this.schemaWarnings = [];
    const allowed = toolsOnly ? new Set(toolsOnly) : null;
    let defs = allowed ? this.list().filter((d) => allowed.has(d.name)) : this.list();
    if (options.sort !== false) {
      defs = [...defs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    }
    const slim = options.slimDescriptions !== false;
    const maxChars = options.maxDescriptionChars ?? DEFAULT_TOOL_DESCRIPTION_MAX_CHARS;
    return defs.map((d) => {
      const rawDescription = d.description || "";
      return {
        type: "function" as const,
        function: {
          name: d.name,
          description: slim ? slimToolDescription(rawDescription, maxChars) : rawDescription,
          parameters: this.parametersFor(d),
        },
      };
    });
  }
}
