/**
 * CLI 运行时：把 core/services 装配成「能真正跑一轮」的最小闭环。
 *
 * 与桌面端的差别（有意为之，不是偷工）：
 *   · 不装配浏览器宿主 / Electron / 扩展宿主 —— CLI 跑在终端里，没有窗口可操控；
 *   · 不装配记忆库与器魂账本 —— 那些是桌面长期状态，CLI 不该悄悄改写（且会拖慢启动）；
 *   · 权限确认：终端里没有弹窗，默认策略是「非敏感自动放行 + 敏感步骤直接拒绝」，
 *     对齐桌面「定时任务（autonomous）」的语义，绝不静默挂起。
 *
 * 会话持久化落在 <dataDir>/cli-sessions/<id>.json：与桌面 sessions/ 分开，
 * 这样 CLI 的临时会话不会污染用户的会话列表。
 */
import fs from "node:fs";
import path from "node:path";
import { createNodePlatform } from "loopsoar-core/platform";
import { ToolRegistry } from "loopsoar-core/tools/registry";
import { registerBuiltinMinimal } from "loopsoar-core/tools/builtin";
import { SandboxManager } from "loopsoar-core/sandbox";
import type { LlmClient } from "loopsoar-core/llm";
import type { AgentProfile } from "loopsoar-core/agentProfile";
import { DEFAULT_PERMISSIONS } from "loopsoar-core/permissions";
import { ChatService, type ChatStreamResult } from "loopsoar-services/chat";
import type { ChunkItem } from "loopsoar-services/events";
import { buildLlm, readWorkspaceRules, type CliConfig } from "./config.js";

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  ts?: number;
}

interface SessionFile {
  version: 1;
  sessionId: string;
  agentId?: string;
  workspaceRoot: string;
  messages: HistoryMessage[];
}

function sessionsDir(dataDir: string): string {
  return path.join(dataDir, "cli-sessions");
}

function readSession(dataDir: string, sessionId: string): SessionFile | null {
  try {
    const raw = fs.readFileSync(path.join(sessionsDir(dataDir), `${sessionId}.json`), "utf8");
    const parsed = JSON.parse(raw) as SessionFile;
    if (!parsed || !Array.isArray(parsed.messages)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSession(dataDir: string, file: SessionFile): void {
  const dir = sessionsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${file.sessionId}.json`);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2), "utf8");
  fs.renameSync(tmp, target);
}

export interface RuntimeOptions {
  config: CliConfig;
  agent: AgentProfile | null;
  sessionId: string;
  /** build=可执行工具；plan=只读规划。 */
  mode: "build" | "plan";
  maxRounds?: number;
}

export interface CliRuntime {
  /** 跑一轮；事件通过 sink 流出（调用方决定是打印还是 NDJSON）。 */
  run(message: string, sink: (item: ChunkItem) => void): Promise<ChatStreamResult>;
  /** 当前会话历史（交互模式展示/续聊用）。 */
  history(): HistoryMessage[];
  sessionId: string;
  abort(): void;
}

export function createRuntime(options: RuntimeOptions): { runtime: CliRuntime } | { error: string } {
  const { config, agent, sessionId, mode } = options;
  const built = buildLlm(config);
  if (!built.client) return { error: built.reason ?? "无法构建模型客户端" };
  const llm: LlmClient = built.client;

  const platform = createNodePlatform();
  const registry = new ToolRegistry();
  registerBuiltinMinimal(registry, platform);
  const sandbox = new SandboxManager({ workspaceRoot: config.workspaceRoot });
  sandbox.syncKnownTools(registry.list().map((tool) => tool.name));

  const existing = readSession(config.dataDir, sessionId);
  const messages: HistoryMessage[] = existing?.messages ?? [];
  const rules = readWorkspaceRules(config.workspaceRoot);

  // 角色提示词：智能体的定制指令 + 规则文件（与桌面 stable 段同序：身份 → 定制 → 规则）。
  const rulesText = [agent?.systemPromptAppend?.trim() ?? "", rules.text.trim()].filter(Boolean).join("\n\n");

  const controller = new AbortController();
  const chat = new ChatService({
    llm,
    platform,
    registry,
    sandbox,
    // 白名单：智能体档案优先；未声明则不收窄（内置 Agent 语义）。
    ...(agent?.toolAllowlist !== undefined ? { toolAllowlist: agent.toolAllowlist } : {}),
    getSystemRules: () => rulesText,
    resolveWorkspaceRoot: () => config.workspaceRoot,
    /**
     * 终端没有确认弹窗：与桌面「定时任务」同语义 —— 普通步骤按默认策略，
     * 敏感步骤（登录/支付/不可撤销）仍然强制确认 = 在 CLI 里直接拒绝，绝不静默挂起到超时。
     */
    permissionPolicy: () => ({ ...DEFAULT_PERMISSIONS, browser: "deny" as const }),
    getLlm: () => llm,
  });

  const runtime: CliRuntime = {
    sessionId,
    history: () => messages.slice(),
    abort: () => controller.abort(),
    run: async (message, sink) => {
      const startedAt = Date.now();
      const result = await chat.stream(
        {
          message,
          sessionId,
          mode,
          getHistory: () => messages.slice(),
          signal: controller.signal,
        },
        sink,
      );
      // 落盘：用户消息 + 助手最终文本（异常时也保留已产出的部分）。
      messages.push({ role: "user", content: message, ts: startedAt });
      if (result.finalText.trim()) {
        messages.push({ role: "assistant", content: result.finalText, ts: Date.now() });
      }
      try {
        writeSession(config.dataDir, {
          version: 1,
          sessionId,
          ...(agent?.id ? { agentId: agent.id } : {}),
          workspaceRoot: config.workspaceRoot,
          messages,
        });
      } catch {
        // 会话落盘失败不影响本次结果（只影响下次续聊）。
      }
      return result;
    },
  };
  return { runtime };
}
