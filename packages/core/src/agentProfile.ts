/**
 * 智能体档案持久化：<dataDir>/agents/<id>.json。
 *
 * 为什么单独成文件而不是塞进 preferences.json：
 *   · 一个 Agent 有角色/提示词/工具白名单/loop 绑定等一整套字段，混进偏好会让
 *     「保存设置」和「保存智能体」互相覆盖；
 *   · 外部 CLI 也要读同一份目录（同一台机器 = 同一批智能体），JSON 单文件最省事；
 *   · 原子写（tmp + rename）与 ruleCandidates 保持同一套纪律，避免半截文件。
 */
import fs from "node:fs";
import path from "node:path";
import type { AgentDefinition } from "./agent.js";

export interface AgentProfile extends AgentDefinition {
  /**
   * 连接方式：缺省 = 用 Loopsoar 自己的模型服务；
   * 填了外部 CLI（claude / codex / opencode / hermes / gemini / custom）= 这一轮的对话
   * 交给那个 CLI 子进程执行，Loopsoar 只做界面与事件转发。
   */
  cliKind?: "claude" | "codex" | "opencode" | "hermes" | "gemini" | "custom";
  /** 外部 CLI 的可执行路径（缺省按预设 bin 在 PATH 里找）。 */
  cliBin?: string;
  /** 外部 CLI 的模型名（各家自己的取值，原样透传）。 */
  cliModel?: string;
  /** 自定义命令的参数模板（kind=custom）：用 {prompt} 占位。 */
  cliArgs?: string[];
  /** 追加进系统提示（稳定段）的定制指令。 */
  systemPromptAppend?: string;
  /** 外部 CLI 使用的默认工作区。 */
  workspaceRoot?: string;
  /** 是否允许外部 CLI 直接调用（缺省允许）。 */
  cliExposed?: boolean;
  /** 创建/更新时间（排序用）。 */
  updatedAt?: number;
}

const AGENT_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** 允许的外部 CLI 连接方式（与 core/externalCli 的预设同源）。 */
const CLI_KINDS = new Set(["claude", "codex", "opencode", "hermes", "gemini", "custom"]);

function agentsDir(dataDir: string): string {
  return path.join(dataDir, "agents");
}

/** 清洗磁盘上的档案：id 非法 / 字段类型不对的一律丢弃（fail-closed，不抛给界面）。 */
function sanitize(raw: unknown, fallbackId: string): AgentProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const id = typeof value.id === "string" && AGENT_ID_RE.test(value.id) ? value.id : fallbackId;
  if (!AGENT_ID_RE.test(id)) return null;
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 48) : id;
  const role = typeof value.role === "string" && value.role.trim() ? value.role.trim().slice(0, 200) : "本地 AI Agent";
  const toolAllowlist = Array.isArray(value.toolAllowlist)
    ? value.toolAllowlist.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 200)
    : undefined;
  const maxRounds =
    typeof value.maxRounds === "number" && Number.isInteger(value.maxRounds) && value.maxRounds > 0
      ? Math.min(500, value.maxRounds)
      : undefined;
  return {
    id,
    name,
    role,
    ...(typeof value.description === "string" && value.description.trim() ? { description: value.description.trim().slice(0, 500) } : {}),
    ...(typeof value.loopId === "string" && value.loopId.trim() ? { loopId: value.loopId.trim().slice(0, 64) } : {}),
    ...(typeof value.cliKind === "string" && CLI_KINDS.has(value.cliKind) ? { cliKind: value.cliKind as AgentProfile["cliKind"] } : {}),
    ...(typeof value.cliBin === "string" && value.cliBin.trim() ? { cliBin: value.cliBin.trim().slice(0, 1024) } : {}),
    ...(typeof value.cliModel === "string" && value.cliModel.trim() ? { cliModel: value.cliModel.trim().slice(0, 200) } : {}),
    ...(Array.isArray(value.cliArgs)
      ? { cliArgs: value.cliArgs.filter((item): item is string => typeof item === "string").slice(0, 40) }
      : {}),
    ...(toolAllowlist !== undefined ? { toolAllowlist } : {}),
    ...(maxRounds !== undefined ? { maxRounds } : {}),
    ...(typeof value.systemPromptAppend === "string" && value.systemPromptAppend.trim()
      ? { systemPromptAppend: value.systemPromptAppend.slice(0, 8000) }
      : {}),
    ...(typeof value.workspaceRoot === "string" && value.workspaceRoot.trim() ? { workspaceRoot: value.workspaceRoot.trim().slice(0, 2048) } : {}),
    ...(typeof value.cliExposed === "boolean" ? { cliExposed: value.cliExposed } : {}),
    ...(typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? { updatedAt: value.updatedAt } : {}),
    builtin: Boolean(value.builtin),
  };
}

export class AgentProfileStore {
  constructor(private readonly dataDir: string) {}

  get dir(): string {
    return agentsDir(this.dataDir);
  }

  /** 读出全部自定义档案（内置 Agent 不落盘，由注册表注册）。 */
  list(): AgentProfile[] {
    const dir = this.dir;
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    const out: AgentProfile[] = [];
    for (const file of files) {
      const id = file.slice(0, -".json".length);
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as unknown;
        const profile = sanitize(parsed, id);
        if (profile) out.push(profile);
      } catch {
        // 坏文件不影响其它档案（坏条目下次保存会被覆盖）。
      }
    }
    return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  get(id: string): AgentProfile | null {
    if (!AGENT_ID_RE.test(id)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.dir, id + ".json"), "utf8")) as unknown;
      return sanitize(parsed, id);
    } catch {
      return null;
    }
  }

  /** 原子写入（tmp + rename）：写一半被杀不会留下半截 JSON。 */
  save(profile: AgentProfile): AgentProfile {
    const clean = sanitize(profile, profile.id);
    if (!clean) throw new Error("智能体档案非法：id 必须是 kebab-case（小写字母数字与连字符）");
    if (clean.builtin) throw new Error("内置智能体不可覆盖（请复制成新 id 再改）");
    const dir = this.dir;
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, clean.id + ".json");
    const tmp = target + ".tmp";
    const payload: AgentProfile = { ...clean, updatedAt: Date.now() };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmp, target);
    return payload;
  }

  remove(id: string): boolean {
    if (!AGENT_ID_RE.test(id)) return false;
    try {
      fs.unlinkSync(path.join(this.dir, id + ".json"));
      return true;
    } catch {
      return false;
    }
  }
}