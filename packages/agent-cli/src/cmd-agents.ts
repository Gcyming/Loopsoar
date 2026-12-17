/**
 * `agents` 子命令族：list / show / use。
 *
 *   loopsoar-agent agents list            列出全部（内置 + 自定义，标出默认与 CLI 可见性）
 *   loopsoar-agent agents show <id>       看一个智能体的完整档案（含角色提示词）
 *   loopsoar-agent agents use <id>        把这个智能体设为「桌面默认」（写 preferences.agentId）
 *
 * `use` 会写桌面偏好文件，所以在输出里明确说了「下次桌面启动生效」——避免用户以为 CLI
 * 偷偷改了正在运行的桌面进程。
 */
import fs from "node:fs";
import path from "node:path";
import { loadCliConfig } from "./config.js";
import { listAgents, resolveAgent } from "./agents.js";
import { createWriter, type OutputOptions } from "./output.js";

export interface AgentsCommandOptions extends OutputOptions {
  action: string;
  id?: string;
  dataDir?: string;
}

export function runAgentsCommand(options: AgentsCommandOptions): number {
  const writer = createWriter(options);
  const config = loadCliConfig({ dataDir: options.dataDir });
  const action = options.action || "list";

  if (action === "list") {
    const rows = listAgents(config);
    const resolved = resolveAgent(config);
    const defaultId = resolved.agent?.id ?? "";
    if (options.json) {
      process.stdout.write(
        JSON.stringify(
          {
            defaultId,
            agents: rows.map((agent) => ({
              id: agent.id,
              name: agent.name,
              role: agent.role,
              builtin: Boolean(agent.builtin),
              cliExposed: agent.cliExposed !== false,
              loopId: agent.loopId ?? null,
              hasCustomPrompt: Boolean(agent.systemPromptAppend?.trim()),
            })),
          },
          null,
          2,
        ) + "\n",
      );
      return 0;
    }
    if (rows.length === 0) {
      process.stdout.write("（没有任何智能体）\n");
      return 0;
    }
    process.stdout.write("\n");
    for (const agent of rows) {
      const marks = [
        agent.id === defaultId ? writer.paint("accent", "*") : " ",
        agent.builtin ? writer.paint("dim", "内置") : writer.paint("dim", "自定义"),
        agent.cliExposed === false ? writer.paint("warn", "CLI 不可见") : "",
        agent.systemPromptAppend?.trim() ? writer.paint("dim", "有定制提示词") : "",
      ]
        .filter(Boolean)
        .join(" ");
      process.stdout.write(`${marks} ${writer.paint("bold", agent.id.padEnd(18, " "))} ${agent.name}\n`);
      process.stdout.write(`${" ".repeat(6)}${writer.paint("dim", agent.role)}\n`);
    }
    process.stdout.write(`\n${writer.paint("dim", "* = 当前默认（偏好 preferences.agentId）")}\n`);
    return 0;
  }

  if (action === "show") {
    const id = options.id?.trim();
    if (!id) {
      process.stderr.write("用法：loopsoar-agent agents show <id>\n");
      return 2;
    }
    const resolved = resolveAgent(config, id);
    if (!resolved.agent) {
      process.stderr.write(`${resolved.error ?? "找不到该智能体"}\n`);
      return 3;
    }
    const agent = resolved.agent;
    if (options.json) {
      process.stdout.write(JSON.stringify(agent, null, 2) + "\n");
      return 0;
    }
    process.stdout.write("\n");
    process.stdout.write(`${writer.paint("bold", agent.name)} ${writer.paint("dim", `(${agent.id})`)}${agent.builtin ? writer.paint("dim", " · 内置") : ""}\n`);
    process.stdout.write(`${writer.paint("dim", "角色：")}${agent.role}\n`);
    if (agent.description) process.stdout.write(`${writer.paint("dim", "说明：")}${agent.description}\n`);
    process.stdout.write(`${writer.paint("dim", "Loop：")}${agent.loopId ?? "（跟随全局）"}\n`);
    process.stdout.write(`${writer.paint("dim", "工具面：")}${agent.toolAllowlist === undefined ? "全部工具" : agent.toolAllowlist.length === 0 ? "全部禁止" : agent.toolAllowlist.join(", ")}\n`);
    if (typeof agent.maxRounds === "number") process.stdout.write(`${writer.paint("dim", "最大轮数：")}${agent.maxRounds}\n`);
    process.stdout.write(`${writer.paint("dim", "CLI 可见：")}${agent.cliExposed === false ? "否" : "是"}\n`);
    if (agent.systemPromptAppend?.trim()) {
      process.stdout.write(`\n${writer.paint("dim", "角色提示词：")}\n${agent.systemPromptAppend.trim()}\n`);
    }
    return 0;
  }

  if (action === "use") {
    const id = options.id?.trim();
    if (!id) {
      process.stderr.write("用法：loopsoar-agent agents use <id>\n");
      return 2;
    }
    const resolved = resolveAgent(config, id);
    if (!resolved.agent) {
      process.stderr.write(`${resolved.error ?? "找不到该智能体"}\n`);
      return 3;
    }
    const file = path.join(config.configDir, "preferences.json");
    let current: Record<string, unknown> = {};
    try {
      current = (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>) ?? {};
    } catch {
      current = {};
    }
    const next = { ...current, agentId: id };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
      fs.renameSync(tmp, file);
    } catch (err) {
      process.stderr.write(`写入偏好失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 3;
    }
    process.stdout.write(`${writer.paint("ok", "已设为默认智能体：")}${id}\n`);
    process.stdout.write(writer.paint("dim", "桌面端下次启动 / 下一轮对话生效（运行中的窗口不会热切换）") + "\n");
    return 0;
  }

  process.stderr.write(`未知子命令 agents ${action}（可用：list / show / use）\n`);
  return 2;
}
