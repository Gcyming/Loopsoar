import { AgentCliEffortsSchema, AgentCliModelsSchema, AgentConnectSchema, AgentIdRequestSchema, AgentPrewarmSchema, AgentUpsertSchema } from "../validators.js";
import type { ChannelBinding } from "../validators.js";

/**
 * 通道 agents 域：智能体档案的增删改查 + 默认切换 + 外部 CLI 配置。
 *
 * 为什么单独成域：原本 agents:list 寄宿在 workspace.ts（历史原因），
 * 现在要扩成完整 CRUD（内部定制 + 外部 CLI 共用同一份档案），继续寄生会让
 * 「工作区文件里出现一堆 Agent 通道」变得难以维护。
 * 键顺序由 ../channels/index.ts 的 CHANNEL_ORDER 统一恢复。
 */
export const agentsChannels: Record<string, ChannelBinding> = {
  "agents:list": {
    domain: "agents",
    method: "list",
    request: null,
    sensitive: true,
  },
  "agents:get": {
    domain: "agents",
    method: "get",
    request: AgentIdRequestSchema,
    sensitive: true,
  },
  "agents:save": {
    domain: "agents",
    method: "save",
    request: AgentUpsertSchema,
    sensitive: true,
  },
  "agents:remove": {
    domain: "agents",
    method: "remove",
    request: AgentIdRequestSchema,
    sensitive: true,
  },
  "agents:setDefault": {
    domain: "agents",
    method: "setDefault",
    request: AgentIdRequestSchema,
    sensitive: true,
  },
  /**
   * 外部 CLI 连接信息（只读）：返回本机可用的连接方式与已暴露的智能体，
   * 供外部命令行程序复用同一套档案。
   */
  /**
   * 探测本机装了哪些外部 CLI（Claude Code / Codex / OpenCode / Hermes / Gemini）。
   * 只读：返回「找到了没 + 绝对路径」，不做任何启动。
   */
  "agents:probeClis": {
    domain: "agents",
    method: "probeClis",
    request: null,
    sensitive: true,
  },
  /**
   * 某个外部 CLI 自己能用哪些模型（OpenCode 现跑 `models`，Claude 读它自己的别名映射）。
   * 菜单把它渲染成「智能体 → 模型」的两层结构，而不是模型与智能体并列。
   */
  /**
   * 命令式接入：一条命令 → 一份智能体档案（并可设为默认）。
   * 与 agents:save 的分工：这个负责「认命令、找可执行文件、套预设」，save 只管落库。
   */
  "agents:connect": {
    domain: "agents",
    method: "connect",
    request: AgentConnectSchema,
    sensitive: true,
  },
  /** 预热已接入的外部 CLI（常驻进程 + 探测会话），让第一条消息不再等冷启动。 */
  "agents:prewarm": {
    domain: "agents",
    method: "prewarm",
    request: AgentPrewarmSchema,
    sensitive: false,
  },
  /** 某个外部 CLI 在某个模型下支持的推理档位（问它自己的 ACP configOptions）。 */
  "agents:cliEfforts": {
    domain: "agents",
    method: "cliEfforts",
    request: AgentCliEffortsSchema,
    sensitive: true,
  },
  "agents:cliModels": {
    domain: "agents",
    method: "cliModels",
    request: AgentCliModelsSchema,
    sensitive: true,
  },
  "agents:cliConfig": {
    domain: "agents",
    method: "cliConfig",
    request: null,
    sensitive: true,
  },
};
