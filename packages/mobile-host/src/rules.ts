/**
 * 规则文件（AGENTS.md）：读取 + 编译成执行前守卫。
 *
 * 评审 P1 指出移动端完全没注入 getSystemRules / guardToolCall：
 * 同一份 AGENTS.md 在桌面上是硬约束，到手机上就变成「建议」，这是语义不一致而不是安全差异。
 * 这里用 core 的同一套编译与判定（rules/guard + rules/commandGuard），不另造解析器。
 */
import fs from "node:fs";
import path from "node:path";
import { checkRuleGuards, compileRuleGuards, type CompiledRuleGuard } from "loopsoar-core/rules/guard";
import { checkCommandGuards, compileCommandGuards, type CommandGuard } from "loopsoar-core/rules/commandGuard";

/** 规则文件候选（按优先级）：工作区根 → 工作区 .loopsoar/。 */
const RULE_FILES = ["AGENTS.md", "agents.md", path.join(".loopsoar", "AGENTS.md")];
const MAX_RULE_BYTES = 64 * 1024;

export interface RuleSet {
  sources: { id: string; text: string }[];
  guards: CompiledRuleGuard[];
  commandGuards: CommandGuard[];
  /** 拼好的提示词段（空串 = 没有规则文件）。 */
  prompt: string;
}

const EMPTY: RuleSet = { sources: [], guards: [], commandGuards: [], prompt: "" };

/** 读取并编译；文件不存在返回空集（不是错误）。 */
export function loadRules(workspaceRoot: string): RuleSet {
  const sources: { id: string; text: string }[] = [];
  /**
   * 已读过的**真实路径**。
   *
   * 为什么需要：候选里同时有 AGENTS.md 与 agents.md 两个写法，而 Windows / macOS
   * 的文件系统不区分大小写——同一个文件会被读两遍，提示词里出现两份相同规则、
   * 守卫也会被编译两次（同一条件判两遍）。Linux 上它们是两个不同文件，去重不会误伤。
   */
  const seen = new Set<string>();
  for (const relative of RULE_FILES) {
    const file = path.resolve(workspaceRoot, relative);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_RULE_BYTES) continue;
      const real = (() => {
        try {
          return fs.realpathSync(file);
        } catch {
          return file;
        }
      })();
      // realpathSync 在 Windows 上会**保留传入的大小写**，所以同一个文件
      // 以 AGENTS.md / agents.md 两次进来时 real 字符串不同，去重要再做一层。
      const key = process.platform === "win32" || process.platform === "darwin" ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = fs.readFileSync(file, "utf8");
      if (text.trim().length === 0) continue;
      sources.push({ id: relative, text });
    } catch {
      // 不存在/不可读：跳过这一档
    }
  }
  if (sources.length === 0) return EMPTY;
  const guards = compileRuleGuards(sources);
  const commandGuards = compileCommandGuards(sources);
  const prompt = [
    "【项目规则（AGENTS.md）】以下规则来自工作区，必须遵守；违反规则的调用会被直接拒绝：",
    ...sources.map((source) => "— " + source.id + " —\n" + source.text.trim()),
  ].join("\n\n");
  return { sources, guards, commandGuards, prompt };
}

export interface GuardVerdict {
  action: "allow" | "deny";
  reason?: string;
  rule?: string;
}

/**
 * 工具执行前守卫：先按路径/工具规则判，再按命令规则判（terminal 才需要）。
 * 返回 null = 放行；返回 deny = 拒绝并带可读理由（模型会看到这条理由并改主意）。
 */
export function guardToolCall(
  rules: RuleSet,
  input: { toolName: string; args: Record<string, unknown>; kind?: string; target?: string; workspaceRoot: string },
): GuardVerdict | null {
  if (rules.guards.length === 0 && rules.commandGuards.length === 0) return null;
  if (rules.guards.length > 0) {
    const decision = checkRuleGuards(rules.guards, {
      toolName: input.toolName,
      args: input.args,
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.target ? { target: input.target } : {}),
      workspaceRoot: input.workspaceRoot,
    });
    if (decision) return { action: "deny", reason: decision.reason, rule: decision.rule };
  }
  if (input.kind === "terminal" && rules.commandGuards.length > 0) {
    const command =
      typeof input.args.command === "string"
        ? input.args.command
        : typeof input.args.cmd === "string"
          ? input.args.cmd
          : "";
    if (command) {
      const decision = checkCommandGuards(rules.commandGuards, command);
      if (decision) return { action: "deny", reason: decision.reason, rule: decision.rule };
    }
  }
  return null;
}
