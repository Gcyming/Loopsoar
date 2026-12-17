/**
 * `serve`：stdio JSON-RPC 2.0 服务（给编辑器插件 / 脚本反向调用 CLI）。
 *
 * 帧协议：stdin/stdout **行分隔 JSON**（newline-delimited JSON），与仓库里
 * scriptLoopHost / mcpHost 的帧约定同源 —— 出问题时排查口径一致。
 *
 * 方法面：
 *   initialize     → { dataDir, workspaceRoot, defaultId, agents[], agentStore }
 *   agent.list     → 已暴露的智能体
 *   agent.use      → 切换本进程默认智能体（不写偏好，只影响本进程）
 *   agent.prompt   → 打印某个智能体实际会拿到的稳定段（身份 + 定制 + 规则）
 *   chat.send      → 真跑一轮；过程事件以 notification `chat.event` 推送，最后回 result
 *   chat.new       → 换一个新会话（清历史）
 *
 * 为什么 chat.send 是真跑而不再是「无执行器」：CLI 已经有完整运行时（runtime.ts），
 * 让协议返回一句「请走桌面」是设计懒惰；外部程序拉起的 CLI 就该能独立完成任务。
 */
import { createInterface } from "node:readline";
import { loadCliConfig, readWorkspaceRules, type CliConfig } from "./config.js";
import { listAgents, resolveAgent } from "./agents.js";
import { createRuntime } from "./runtime.js";
import type { ChatStreamResult } from "loopsoar-services/chat";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function write(payload: unknown): void {
  process.stdout.write(JSON.stringify(payload) + "\n");
}

export interface ServeOptions {
  agentId?: string;
  workspace?: string;
  dataDir?: string;
  mode: "build" | "plan";
}

export function serveStdio(options: ServeOptions): void {
  let config: CliConfig = loadCliConfig({ dataDir: options.dataDir, workspaceRoot: options.workspace });
  let agentId = options.agentId;
  let sessionId = `rpc-${Date.now().toString(36)}`;

  const ok = (id: RpcRequest["id"], result: unknown): void => write({ jsonrpc: "2.0", id: id ?? null, result });
  const fail = (id: RpcRequest["id"], code: number, message: string): void =>
    write({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  const notify = (method: string, params: unknown): void => write({ jsonrpc: "2.0", method, params });

  const handle = async (request: RpcRequest): Promise<void> => {
    const method = request.method ?? "";
    const params = request.params ?? {};
    switch (method) {
      case "initialize":
        ok(request.id, {
          dataDir: config.dataDir,
          workspaceRoot: config.workspaceRoot,
          defaultId: resolveAgent(config, agentId).agent?.id ?? null,
          agents: listAgents(config).map((agent) => ({ id: agent.id, name: agent.name, role: agent.role })),
          agentStore: config.agentsDir,
          protocolVersion: 1,
        });
        return;
      case "agent.list":
        ok(request.id, {
          defaultId: resolveAgent(config, agentId).agent?.id ?? null,
          agents: listAgents(config).map((agent) => ({
            id: agent.id,
            name: agent.name,
            role: agent.role,
            builtin: Boolean(agent.builtin),
            cliExposed: agent.cliExposed !== false,
          })),
        });
        return;
      case "agent.use": {
        const id = typeof params.id === "string" ? params.id : "";
        const resolved = resolveAgent(config, id);
        if (!resolved.agent) {
          fail(request.id, -32602, resolved.error ?? `智能体 ${id} 不存在`);
          return;
        }
        agentId = resolved.agent.id;
        ok(request.id, { id: resolved.agent.id, name: resolved.agent.name, role: resolved.agent.role });
        return;
      }
      case "agent.prompt": {
        const id = typeof params.id === "string" && params.id ? params.id : agentId;
        const resolved = resolveAgent(config, id);
        if (!resolved.agent) {
          fail(request.id, -32602, resolved.error ?? "找不到该智能体");
          return;
        }
        const rules = readWorkspaceRules(config.workspaceRoot);
        const parts = [resolved.agent.systemPromptAppend?.trim() ?? "", rules.text.trim()].filter(Boolean);
        ok(request.id, { id: resolved.agent.id, name: resolved.agent.name, role: resolved.agent.role, rules: parts.join("\n\n") });
        return;
      }
      case "chat.new":
        sessionId = `rpc-${Date.now().toString(36)}`;
        ok(request.id, { sessionId });
        return;
      case "chat.send": {
        const message = typeof params.message === "string" ? params.message : "";
        if (!message.trim()) {
          fail(request.id, -32602, "message 不能为空");
          return;
        }
        if (typeof params.workspace === "string" && params.workspace.trim()) {
          config = loadCliConfig({ dataDir: options.dataDir, workspaceRoot: params.workspace });
        }
        const resolved = resolveAgent(config, agentId);
        if (!resolved.agent) {
          fail(request.id, -32602, resolved.error ?? "没有可用智能体");
          return;
        }
        const created = createRuntime({
          config,
          agent: resolved.agent,
          sessionId,
          mode: params.mode === "plan" ? "plan" : options.mode,
        });
        if ("error" in created) {
          fail(request.id, -32000, created.error);
          return;
        }
        const result: ChatStreamResult = await created.runtime.run(message, (item) => {
          const type = String(item.meta?.type ?? "chunk");
          const content = item.content;
          // progress 绝大多数是机器遥测（器魂判定 / 上下文占用），对调用方没有价值；
          // 只在它是人类可读文本时才转发，否则一条消息会炸出十几个 JSON 事件。
          if (type === "progress" && content.trim().startsWith("{")) return;
          notify("chat.event", { sessionId, type, content });
        });
        ok(request.id, {
          sessionId,
          status: result.status,
          text: result.finalText,
          usage: result.usage,
        });
        return;
      }
      default:
        fail(request.id, -32601, `未知方法：${method || "(空)"}`);
    }
  };

  /**
   * stdin EOF 不等于「可以立刻退出」：管道里的调用方常常发完一条 chat.send 就关输入，
   * 而那一轮可能还在跑。这里用挂起计数收尾：输入关了、且没有在飞的请求，才真正退出。
   * （旧实现直接 process.exit(0)，表现为「管道调用永远收不到 result」。）
   */
  let pending = 0;
  let inputClosed = false;
  const maybeExit = (): void => {
    if (inputClosed && pending === 0) process.exit(0);
  };

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    let request: RpcRequest;
    try {
      request = JSON.parse(text) as RpcRequest;
    } catch {
      fail(null, -32700, "不是合法 JSON");
      return;
    }
    pending += 1;
    void handle(request)
      .catch((err: unknown) => fail(request.id, -32603, err instanceof Error ? err.message : String(err)))
      .finally(() => {
        pending -= 1;
        maybeExit();
      });
  });
  rl.on("close", () => {
    inputClosed = true;
    maybeExit();
  });
  notify("ready", {
    dataDir: config.dataDir,
    defaultId: resolveAgent(config, agentId).agent?.id ?? null,
    protocolVersion: 1,
  });
}
