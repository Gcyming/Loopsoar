/**
 * agents 域：智能体档案的读写（内置 Agent 只读，自定义 Agent 可增删改）。
 *
 * 设计要点：
 *   · 档案落盘在 <dataDir>/agents/<id>.json（AgentProfileStore），与外部 CLI 共享同一份目录；
 *   · 内存里的 AgentRegistry 是「运行期视图」：保存/删除后立即重载，ChatService 下一轮就能用；
 *   · 内置 Agent 不允许覆盖/删除（fail-closed），只能「复制成新 id 再改」——与 loop 的纪律一致；
 *   · filesystemRoot/temperature/systemPromptAppend 这类定制字段进 AgentDefinition 的扩展位，
 *     由装配层读出来拼提示词/采样参数（见 coreServices 的 agentProfiles 注入）。
 */
import type { AgentDefinition, AgentRegistry } from "loopsoar-core/agent";
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import type { AgentProfile, AgentProfileStore } from "../agentStore.js";
import { parseConnectCommand, probeExternalClis, type ExternalCliKind } from "loopsoar-core/externalCli";
import { resolveExecutable } from "../externalCliRunner.js";
import { listCliModels } from "../externalCliModels.js";
import { listAcpEfforts, prewarmAcp } from "../acpRunner.js";
import { acpCommandFor } from "loopsoar-core/externalCli";
import fs from "node:fs";
import path from "node:path";

type AgentCliModelKind = ExternalCliKind;

/** 同一个可执行文件可能经 PATH/符号链接/大小写不同的方式写进来。 */
function canonicalExecutable(bin: string): string {
  const located = resolveExecutable(bin) ?? bin;
  try {
    const resolved = fs.realpathSync.native(located);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    const resolved = path.resolve(located);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
}

/** 预设命令的固定参数由执行器生成，cliArgs 只有 custom 才参与调用身份。 */
function sameConnection(profile: AgentProfile, spec: { kind: ExternalCliKind; args: string[] }, resolved: string): boolean {
  if (profile.cliKind !== spec.kind || !profile.cliBin) return false;
  if (canonicalExecutable(profile.cliBin) !== canonicalExecutable(resolved)) return false;
  if (spec.kind !== "custom") return true;
  const args = profile.cliArgs && profile.cliArgs.length > 0 ? profile.cliArgs : ["{prompt}"];
  return args.length === spec.args.length && args.every((value, index) => value === spec.args[index]);
}

export interface AgentsDeps extends TrustedIpcDeps {
  agents: AgentRegistry;
  /** 档案存储；未注入时退化为「只读内置 Agent」（旧行为）。 */
  agentStore?: AgentProfileStore;
  /** 档案变更后回调（装配层据此刷新默认 Agent / 提示词）。 */
  onAgentsChanged?: () => void;
  /** 默认 Agent id 的持久化读写（落在 preferences.agentId）。 */
  getDefaultAgentId?: () => string;
  setDefaultAgentId?: (id: string) => void;
}

export interface AgentSummaryView {
  id: string;
  name: string;
  role: string;
  description: string | null;
  builtin: boolean;
  loopId: string | null;
  toolCount: number | null;
  toolAllowlist?: string[];
  isDefault: boolean;
  /** 定制字段（设置页表单直接回填）。 */
  systemPromptAppend?: string;
  maxRounds?: number;
  workspaceRoot?: string;
  cliExposed?: boolean;
  /** 连接方式：空 = 用 Loopsoar 自己的模型服务。 */
  cliKind?: "claude" | "codex" | "opencode" | "hermes" | "gemini" | "custom";
  cliBin?: string;
  cliModel?: string;
  cliArgs?: string[];
  updatedAt?: number;
}

function toView(agent: AgentProfile | AgentDefinition, isDefault: boolean): AgentSummaryView {
  const extra = agent as AgentProfile;
  return {
    id: agent.id,
    name: agent.name,
    role: agent.role,
    description: agent.description ?? null,
    builtin: Boolean(agent.builtin),
    loopId: agent.loopId ?? null,
    toolCount: agent.toolAllowlist === undefined ? null : agent.toolAllowlist.length,
    ...(Array.isArray(agent.toolAllowlist) ? { toolAllowlist: [...agent.toolAllowlist] } : {}),
    isDefault,
    ...(extra.systemPromptAppend ? { systemPromptAppend: extra.systemPromptAppend } : {}),
    ...(typeof agent.maxRounds === "number" ? { maxRounds: agent.maxRounds } : {}),
    ...(extra.workspaceRoot ? { workspaceRoot: extra.workspaceRoot } : {}),
    ...(typeof extra.cliExposed === "boolean" ? { cliExposed: extra.cliExposed } : {}),
    ...(extra.cliKind ? { cliKind: extra.cliKind } : {}),
    ...(extra.cliBin ? { cliBin: extra.cliBin } : {}),
    ...(extra.cliModel ? { cliModel: extra.cliModel } : {}),
    ...(Array.isArray(extra.cliArgs) && extra.cliArgs.length > 0 ? { cliArgs: extra.cliArgs } : {}),
    ...(typeof extra.updatedAt === "number" ? { updatedAt: extra.updatedAt } : {}),
  };
}

export function registerAgentsDomain(deps: AgentsDeps): void {
  const defaultId = (): string => deps.getDefaultAgentId?.() ?? deps.agents.defaultAgent()?.id ?? "";

  handleTrusted(deps, "agents:list", () => {
    const storedDefault = defaultId();
    const registeredAgents = deps.agents.list();
    const storedProfiles = deps.agentStore?.list() ?? [];
    const storedDefaultExists =
      Boolean(deps.agents.get(storedDefault)) || storedProfiles.some((profile) => profile.id === storedDefault);
    // 老版本删除了默认档案时可能残留 preferences.agentId；界面应展示运行时真正会接手的默认者。
    const current = storedDefaultExists
      ? storedDefault
      : registeredAgents.find((agent) => agent.builtin)?.id ?? storedProfiles[0]?.id ?? "";
    // 注册表里的内置 Agent + 磁盘上的自定义档案（同 id 以注册表为准，避免重复行）。
    const registered = registeredAgents.map((agent) => toView(agent, agent.id === current));
    const seen = new Set(registered.map((row) => row.id));
    const stored = storedProfiles
      .filter((profile) => !seen.has(profile.id))
      .map((profile) => toView(profile, profile.id === current));
    return { agents: [...registered, ...stored], defaultId: current };
  });

  handleTrusted(deps, "agents:get", (payload) => {
    const id = (payload as { id: string }).id;
    const fromRegistry = deps.agents.get(id);
    const profile = fromRegistry ? (fromRegistry as AgentProfile) : deps.agentStore?.get(id) ?? null;
    if (!profile) return { ok: false as const, error: `智能体 ${id} 不存在` };
    return { ok: true as const, agent: toView(profile, id === defaultId()) };
  });

  handleTrusted(deps, "agents:save", (payload) => {
    const { profile, setDefault } = payload as { profile: AgentProfile; setDefault?: boolean };
    if (!deps.agentStore) return { ok: false as const, error: "当前运行未配置数据目录，无法保存智能体" };
    try {
      if (deps.agents.get(profile.id)?.builtin) {
        return { ok: false as const, error: "内置智能体不可修改（请新建一个 id 再改）" };
      }
      const saved = deps.agentStore.save({ ...profile, builtin: false });
      deps.onAgentsChanged?.();
      if (setDefault) {
        deps.setDefaultAgentId?.(saved.id);
        deps.onAgentsChanged?.();
      }
      return { ok: true as const, agent: toView(saved, saved.id === (setDefault ? saved.id : defaultId())) };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handleTrusted(deps, "agents:remove", (payload) => {
    const id = (payload as { id: string }).id;
    const registered = deps.agents.get(id);
    if (registered?.builtin) return { ok: false as const, error: "内置智能体不可删除" };
    if (!deps.agentStore) return { ok: false as const, error: "当前运行未配置数据目录，无法删除智能体" };
    const wasDefault = defaultId() === id;
    const removed = deps.agentStore.remove(id);
    if (removed && wasDefault) {
      const fallback =
        deps.agents.list().find((agent) => agent.builtin && agent.id !== id) ??
        deps.agents.list().find((agent) => agent.id !== id);
      const storedFallback = deps.agentStore.list()[0];
      deps.setDefaultAgentId?.(fallback?.id ?? storedFallback?.id ?? "");
    }
    deps.onAgentsChanged?.();
    return { ok: removed, ...(removed ? {} : { error: `智能体 ${id} 不存在` }) };
  });

  handleTrusted(deps, "agents:setDefault", (payload) => {
    const id = (payload as { id: string }).id;
    const exists = Boolean(deps.agents.get(id)) || Boolean(deps.agentStore?.get(id));
    if (!exists) return { ok: false as const, error: `智能体 ${id} 不存在` };
    deps.setDefaultAgentId?.(id);
    deps.onAgentsChanged?.();
    return { ok: true as const, defaultId: id };
  });

  /**
   * 命令式接入：一条命令 → 一份智能体档案。
   *
   * 为什么必须有这条路：探测只认预设表里的六家，用户手上还有 aider / goose / 自己写的脚本，
   * 以及装在非 PATH 位置、用 npx 跑、要额外参数的。这些「自动探测永远覆盖不到」，
   * 但用户自己知道该敲什么 —— 让他把命令贴进来就行。
   */
  handleTrusted(deps, "agents:connect", async (payload) => {
    const p = payload as { command: string; setDefault?: boolean };
    if (!deps.agentStore) return { ok: false as const, error: "当前运行未配置数据目录，无法保存智能体" };
    const parsed = parseConnectCommand(p.command);
    if (!parsed.ok || !parsed.result) return { ok: false as const, error: parsed.error ?? "命令无法解析" };
    const spec = parsed.result;
    // PATH 名在这里解析成绝对路径（用户下次改 PATH 也不会突然失效）；绝对路径原样保留。
    const resolved = /[\\/]/.test(spec.bin) ? spec.bin : resolveExecutable(spec.bin);
    if (!resolved) {
      return { ok: false as const, error: `找不到可执行文件：${spec.bin}（检查 PATH，或直接粘绝对路径）` };
    }
    try {
      const profiles = deps.agentStore.list() ?? [];
      const matches = profiles.filter((profile) => sameConnection(profile, spec, resolved));
      // 历史版本可能已经留下同名副本：优先保留当前默认/最早的档案，其余等价副本一次收拢。
      const existing =
        matches.find((profile) => profile.id === defaultId()) ??
        [...matches].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))[0];
      if (existing) {
        for (const duplicate of matches) {
          if (duplicate.id !== existing.id) deps.agentStore.remove(duplicate.id);
        }
        if (p.setDefault !== false) deps.setDefaultAgentId?.(existing.id);
        deps.onAgentsChanged?.();
        return {
          ok: true as const,
          reused: true as const,
          agent: toView(existing, existing.id === defaultId()),
          transport: spec.transport,
          resolvedBin: resolved,
        };
      }
      const taken = new Set(profiles.map((agent) => agent.id));
      for (const agent of deps.agents.list()) taken.add(agent.id);
      let id = spec.id;
      for (let i = 2; taken.has(id) && i < 50; i += 1) id = `${spec.id}-${i}`;
      const saved = deps.agentStore.save({
        id,
        name: spec.name,
        role: `由 ${spec.name} 执行任务（外部 CLI 连接）`,
        cliKind: spec.kind,
        cliBin: resolved,
        ...(spec.args.length > 0 ? { cliArgs: spec.args } : {}),
        builtin: false,
      });
      deps.onAgentsChanged?.();
      if (p.setDefault !== false) {
        deps.setDefaultAgentId?.(saved.id);
        deps.onAgentsChanged?.();
      }
      return {
        ok: true as const,
        agent: toView(saved, saved.id === defaultId()),
        transport: spec.transport,
        resolvedBin: resolved,
      };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  });

  /**
   * 探测本机装了哪些外部 CLI。
   * 为什么要这个通道：用户的真实处境是「Claude/Codex/opencode 都装了，但没地方接」——
   * 设置页打开就能看到「已装（路径）/ 未装（怎么装）」，点一下即可接成智能体。
   */
  handleTrusted(deps, "agents:probeClis", () =>
    ({ ok: true as const, clis: probeExternalClis({ which: resolveExecutable }) }),
  );

  /**
   * 预热已接入的外部 CLI。
   *
   * 用户的原话是「把添加过的 CLI 服务算启动加载项，启动后常驻」。这里做的就是这件事：
   * 进程 + 握手 + 探测会话一次性建好，之后打开菜单读模型/档位不再触发任何进程创建；
   * 第一条消息也不再等冷启动（opencode 冷启动实测 3.6s，预热后只剩 RPC 往返）。
   * 有 ACP 的才预热（文本模式的 CLI 每次都是一次性进程，没有常驻概念）。
   */
  handleTrusted(deps, "agents:prewarm", async (payload) => {
    const wanted = (payload as { kinds?: string[] } | null)?.kinds;
    const store = deps.agentStore?.list() ?? [];
    const kinds = new Set<string>();
    for (const profile of store) {
      if (profile.cliKind && acpCommandFor(profile.cliKind)) kinds.add(profile.cliKind);
    }
    for (const agent of deps.agents.list()) {
      const kind = (agent as AgentProfile).cliKind;
      if (kind && acpCommandFor(kind)) kinds.add(kind);
    }
    const targets = wanted && wanted.length > 0 ? [...kinds].filter((k) => wanted.includes(k)) : [...kinds];
    const results = await Promise.all(
      targets.map(async (kind) => {
        const profile = store.find((item) => item.cliKind === kind) ?? null;
        const started = Date.now();
        const warm = await prewarmAcp({ kind, ...(profile?.cliBin ? { bin: profile.cliBin } : {}) });
        return { kind, ok: warm.ok, ms: Date.now() - started, ...(warm.error ? { error: warm.error } : {}) };
      }),
    );
    return { ok: true as const, results };
  });

  /**
   * 某个外部 CLI 在某个模型下支持哪些推理档位。
   *
   * 为什么按模型问：档位是**模型的属性**。实测 opencode 同一个会话切成
   * deepseek-v4.1-flash-free 才有 effort（low/high/max/default），big-pickle 则没有这一项。
   * 拿一张全局写死的表去显示，必然出现「全是 off」——用户看到的就是这个。
   */
  handleTrusted(deps, "agents:cliEfforts", (payload) => {
    const p = payload as { kind: AgentCliModelKind; bin?: string; model?: string };
    return listAcpEfforts({ kind: p.kind, ...(p.bin ? { bin: p.bin } : {}), ...(p.model ? { model: p.model } : {}) }).then(
      (result) => ({
        ok: result.ok,
        options: result.ok ? result.options : [],
        current: result.ok ? result.current : "",
        ...(result.error ? { error: result.error } : {}),
      }),
    ).catch((err: unknown) => ({
      ok: false,
      options: [],
      current: "",
      error: err instanceof Error ? err.message : String(err),
    }));
  });

  /**
   * 某个外部 CLI 自己能用哪些模型。
   * 菜单据此把「智能体」做成一层的目录、它可用的模型做成二层 ——
   * 用户点开 OpenCode 就只看到 OpenCode 的模型，而不是把模型和执行者分成两块并列。
   */
  handleTrusted(deps, "agents:cliModels", (payload) => {
    const p = payload as { kind: AgentCliModelKind; bin?: string };
    return listCliModels({ kind: p.kind, ...(p.bin ? { bin: p.bin } : {}) }).then((result) => ({
      ok: result.ok,
      kind: result.kind,
      models: result.ok ? result.models : [],
      note: result.note,
      ...(result.error ? { error: result.error } : {}),
    })).catch((err: unknown) => ({
      ok: false,
      kind: p.kind,
      models: [],
      note: "ACP 模型清单不可用",
      error: err instanceof Error ? err.message : String(err),
    }));
  });

  /**
   * 外部 CLI 连接信息：只读，告诉外部程序「找谁、连哪个通道、有哪些可用的智能体」。
   * 不返回任何密钥（密钥只经 secretStore 环境变量注入，永不回传）。
   */
  handleTrusted(deps, "agents:cliConfig", () => {
    const current = defaultId();
    const profiles = (deps.agentStore?.list() ?? []).filter((profile) => profile.cliExposed !== false);
    const exposed = profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      role: profile.role,
      ...(profile.loopId ? { loopId: profile.loopId } : {}),
      ...(profile.workspaceRoot ? { workspaceRoot: profile.workspaceRoot } : {}),
    }));
    return {
      ok: true as const,
      defaultId: current,
      agents: exposed,
      /** 外部程序应使用的主进程 IPC 前缀（Electron 内部用；CLI 走 shell 的 stdio 桥）。 */
      channelPrefix: "loopsoar:",
      /** 档案目录（外部 CLI 直接读同一份 JSON，避免两套配置）。 */
      agentsDir: deps.agentStore?.dir ?? "",
    };
  });
}
