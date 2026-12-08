/**
 * Agent-Loop（移动端实现）：声明式 loop 的编辑、选择与**运行时生效**。
 *
 * PC 的 loop 由 shell 的 LoopRuntime 承担：扫描 <dataDir>/loops/*.json，可插拔 + 回退。
 * 手机上不需要脚本 loop（没有子进程编排的必要），但「声明式循环 + 完全自定义阶段」
 * 这套能力必须完整——它是用户要求的"loop 工作循环定制"。
 *
 * 生效方式与 PC 同一套语义，只是接线在宿主：
 *   · systemPromptAppend → 追加进 volatile 提示（每轮现读，改完立即生效）；
 *   · allowedTools + stages → 与既有工具白名单**取交集**（只能收紧，不能放宽）；
 *   · maxRounds / maxToolCalls → 与 BUDGET_HARD 取 min 后交给 ChatService 的 loop 上限。
 *
 * 铁律：内置 core-loop 永远存在、不可删改，是任何自定义配置的最后兜底。
 */
import fs from "node:fs";
import path from "node:path";
import { LOOP_STAGE_CATALOG, type LoopStageConfig } from "loopsoar-contracts/schemas";
import { BUDGET_HARD } from "loopsoar-contracts/security-policy";

/** 内置 loop：不落盘，永远存在。 */
export const CORE_LOOP_ID = "core-loop";

export interface LoopStageView {
  id: string;
  name: string;
  description: string;
  /** 内置阶段的工具集合（自定义阶段为空，由用户填）。 */
  tools: string[];
  /** 是否内置阶段。 */
  builtin: boolean;
}

export interface LoopConfig {
  id: string;
  name: string;
  description?: string;
  systemPromptAppend?: string;
  maxRounds?: number;
  maxToolCalls?: number;
  allowedTools?: string[];
  stages?: LoopStageConfig[];
}

export interface LoopEntry extends LoopConfig {
  builtin: boolean;
  active: boolean;
  /** 定义是否可用（损坏文件以 false + error 出现在列表里，便于用户修正）。 */
  valid: boolean;
  error?: string;
}

export interface LoopState {
  loops: LoopEntry[];
  activeId: string;
  /** 内置阶段目录（UI 展示 + 校验用）。 */
  catalog: LoopStageView[];
  /** 预算硬上限（与 PC 同一份 BUDGET_HARD）。 */
  hard: { maxRounds: number; maxToolCalls: number };
}

const LOOP_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STAGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function sanitizeStages(input: unknown): LoopStageConfig[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: LoopStageConfig[] = [];
  const seen = new Set<string>();
  for (const raw of input.slice(0, 32)) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
    if (!STAGE_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const stage: LoopStageConfig = { id, enabled: record.enabled !== false };
    if (typeof record.name === "string" && record.name.trim()) stage.name = record.name.trim().slice(0, 80);
    if (Array.isArray(record.tools)) {
      const tools = record.tools.filter((tool): tool is string => typeof tool === "string" && tool.length > 0).slice(0, 200);
      if (tools.length > 0) stage.tools = tools;
    }
    if (typeof record.prompt === "string" && record.prompt.trim()) stage.prompt = record.prompt.slice(0, 4000);
    out.push(stage);
  }
  return out;
}

function sanitizeTools(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const tools = input.filter((tool): tool is string => typeof tool === "string" && tool.length > 0 && tool.length <= 120);
  return tools.length > 0 ? tools.slice(0, 200) : undefined;
}

function clampInt(value: unknown, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

export class LoopStore {
  private readonly file: string;
  private configs = new Map<string, LoopConfig>();
  private errors = new Map<string, string>();
  private activeId = CORE_LOOP_ID;

  constructor(private readonly dataDir: string) {
    this.file = path.join(dataDir, "loops.json");
    this.load();
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as {
        activeId?: unknown;
        loops?: unknown;
      };
      if (typeof raw.activeId === "string" && raw.activeId) this.activeId = raw.activeId;
      if (Array.isArray(raw.loops)) {
        for (const item of raw.loops) {
          if (!item || typeof item !== "object") continue;
          const record = item as Record<string, unknown>;
          const id = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
          if (!LOOP_ID_RE.test(id) || id === CORE_LOOP_ID) continue;
          const name = typeof record.name === "string" && record.name.trim() ? record.name.trim().slice(0, 120) : id;
          const config: LoopConfig = { id, name };
          if (typeof record.description === "string" && record.description.trim()) config.description = record.description.slice(0, 4000);
          if (typeof record.systemPromptAppend === "string" && record.systemPromptAppend.trim()) {
            config.systemPromptAppend = record.systemPromptAppend.slice(0, 20_000);
          }
          const maxRounds = clampInt(record.maxRounds, BUDGET_HARD.maxRounds);
          if (maxRounds !== undefined) config.maxRounds = maxRounds;
          const maxToolCalls = clampInt(record.maxToolCalls, BUDGET_HARD.maxToolCalls);
          if (maxToolCalls !== undefined) config.maxToolCalls = maxToolCalls;
          const allowedTools = sanitizeTools(record.allowedTools);
          if (allowedTools) config.allowedTools = allowedTools;
          const stages = sanitizeStages(record.stages);
          if (stages) config.stages = stages;
          this.configs.set(id, config);
        }
      }
    } catch {
      // 首次启动或文件损坏：从内置开始，不阻塞宿主
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const payload = { activeId: this.activeId, loops: [...this.configs.values()] };
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // 写失败不影响当前会话：下次保存再试
    }
  }

  /** 列表 + 当前选择 + 阶段目录 + 预算上限。 */
  snapshot(): LoopState {
    const loops: LoopEntry[] = [
      {
        id: CORE_LOOP_ID,
        name: "标准循环",
        description: "内置执行循环：规划 → 检索 → 执行 → 汇报，不可修改。",
        builtin: true,
        active: this.activeId === CORE_LOOP_ID,
        valid: true,
      },
      ...[...this.configs.values()].map((config) => ({
        ...config,
        builtin: false,
        active: this.activeId === config.id,
        valid: !this.errors.has(config.id),
        ...(this.errors.get(config.id) ? { error: this.errors.get(config.id) } : {}),
      })),
    ];
    return {
      loops,
      activeId: this.activeId,
      catalog: LOOP_STAGE_CATALOG.map((stage) => ({
        id: stage.id,
        name: stage.name,
        description: stage.description,
        tools: [...stage.tools],
        builtin: true,
      })),
      hard: { maxRounds: BUDGET_HARD.maxRounds, maxToolCalls: BUDGET_HARD.maxToolCalls },
    };
  }

  /** 当前生效的 loop（找不到就回退内置——绝不因为配置坏了跑不起来）。 */
  active(): LoopConfig {
    return this.configs.get(this.activeId) ?? { id: CORE_LOOP_ID, name: "标准循环" };
  }

  setActive(id: string): LoopState {
    this.activeId = id === CORE_LOOP_ID || this.configs.has(id) ? id : CORE_LOOP_ID;
    this.persist();
    return this.snapshot();
  }

  /**
   * 保存一个自定义 loop。
   *
   * 校验与 PC 的 DeclarativeLoopSchema 同规则（id 形态、数值夹紧、阶段去重），
   * 但这里手写而不是引入 zod：宿主包的依赖面越小，APK 里要带的代码越少。
   */
  save(input: unknown): LoopState {
    const record = (input ?? {}) as Record<string, unknown>;
    const rawId = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
    if (!LOOP_ID_RE.test(rawId)) throw new Error("id 仅允许小写字母/数字/连字符，1~64 字符");
    if (rawId === CORE_LOOP_ID) throw new Error("内置循环不可覆盖");
    const name = typeof record.name === "string" && record.name.trim() ? record.name.trim().slice(0, 120) : "";
    if (!name) throw new Error("缺少名称");

    const config: LoopConfig = { id: rawId, name };
    if (typeof record.description === "string" && record.description.trim()) config.description = record.description.slice(0, 4000);
    if (typeof record.systemPromptAppend === "string" && record.systemPromptAppend.trim()) {
      config.systemPromptAppend = record.systemPromptAppend.slice(0, 20_000);
    }
    const maxRounds = clampInt(record.maxRounds, BUDGET_HARD.maxRounds);
    if (maxRounds !== undefined) config.maxRounds = maxRounds;
    const maxToolCalls = clampInt(record.maxToolCalls, BUDGET_HARD.maxToolCalls);
    if (maxToolCalls !== undefined) config.maxToolCalls = maxToolCalls;
    const allowedTools = sanitizeTools(record.allowedTools);
    if (allowedTools) config.allowedTools = allowedTools;
    const stages = sanitizeStages(record.stages);
    if (stages && stages.length > 0) config.stages = stages;

    this.configs.set(rawId, config);
    this.errors.delete(rawId);
    this.persist();
    return this.snapshot();
  }

  remove(id: string): LoopState {
    if (id === CORE_LOOP_ID) throw new Error("内置循环不可删除");
    this.configs.delete(id);
    this.errors.delete(id);
    if (this.activeId === id) this.activeId = CORE_LOOP_ID;
    this.persist();
    return this.snapshot();
  }

  /**
   * 阶段 → 被禁用的工具集合。
   *
   * 语义与 PC 一致：**只算"被显式关闭"的内置阶段**；
   * 自定义阶段（catalog 里没有的 id）不产生拦截——它们的 tools 是用户自己写的白名单语义，
   * 由 allowedTools 那条路处理，混在一起会互相抵消。
   */
  disabledStageTools(): Set<string> {
    const config = this.active();
    const disabled = new Set<string>();
    for (const stage of config.stages ?? []) {
      if (stage.enabled) continue;
      const builtin = LOOP_STAGE_CATALOG.find((item) => item.id === stage.id);
      if (!builtin) continue;
      for (const tool of builtin.tools) disabled.add(tool);
    }
    return disabled;
  }

  /** 计算本次请求实际可用的工具面（与传入的 allowlist 取交集）。 */
  restrictTools(base: readonly string[] | undefined, all: readonly string[]): string[] | undefined {
    const config = this.active();
    if (config.id === CORE_LOOP_ID) return base ? [...base] : undefined;
    const disabled = this.disabledStageTools();
    const allowed = config.allowedTools && config.allowedTools.length > 0 ? new Set(config.allowedTools) : null;
    const source = base ?? all;
    return source.filter((tool) => !disabled.has(tool) && (!allowed || allowed.has(tool)));
  }

  /** 追加到系统提示的文本（内置循环返回空串）。 */
  promptAppend(): string {
    const config = this.active();
    if (config.id === CORE_LOOP_ID) return "";
    const parts: string[] = [];
    if (config.systemPromptAppend) parts.push(config.systemPromptAppend);
    for (const stage of config.stages ?? []) {
      if (!stage.enabled || !stage.prompt) continue;
      parts.push(stage.prompt);
    }
    return parts.join("\n\n");
  }

  /** 运行上限（与内置默认取 min，永不超过硬上限）。 */
  limits(): { maxRounds?: number; maxToolCalls?: number } {
    const config = this.active();
    return {
      ...(config.maxRounds ? { maxRounds: config.maxRounds } : {}),
      ...(config.maxToolCalls ? { maxToolCalls: config.maxToolCalls } : {}),
    };
  }
}
