/**
 * engine 域：Loopsoar 核心现状 + 小芽现状（只读，同一时刻采样）。
 *
 * 设置 · 引擎 一页要回答两件事：
 *   ① 这台机器现在跑着什么（模型 / 工具 / 会话 / 记忆 / 技能 / 落盘）
 *   ② 小芽在这台机器上学到了什么（成长账 / 缺口 / 积压）
 *
 * 为什么合成一条通道：这些数字必须来自**同一时刻**。分开取会出现
 * 「工具 48 个、会话 3 个」这种不同时刻拼起来的快照，用户据此判断"引擎坏了"会误判。
 *
 * 约束：只读、只回纯数据。诊断面板只负责说真话，不做修复动作。
 */
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import { buildEngineStatus, type EngineStatus } from "loopsoar-core/engine";
import { insightOf, type PracticeState } from "loopsoar-core/soul";
import type { ToolPermissions } from "loopsoar-core/tools/registry";
import type { SoulLedgerStore } from "../soulLedger.js";

export interface EngineDomainDeps extends TrustedIpcDeps {
  kernel: { list(): string[]; log: { lastSeq(): number; retainedFrom(): number } };
  loopRuntime: { list(): { loops: { id: string }[]; activeId?: string | null } };
  registry: {
    list(): readonly { permissions?: ToolPermissions }[];
    getSchemaWarnings?(): readonly unknown[];
  };
  sessions: { list(): readonly unknown[] };
  runLog: { statsSnapshot(): { written: number; failed: number; skipped?: number } };
  spills: { stats(): { written: number } };
  /** 当前供应商与模型（聊天走的那一个）。 */
  providers?: { active(): { provider?: string; model?: string; id?: string } | null };
  /** 密钥是否存在（缺密钥时上游必然拒绝，值得先看一眼）。 */
  hasKey?: (providerId: string) => boolean;
  memory?: { stats(): { total: number; active: number } };
  skills?: { list(): readonly { enabled: boolean }[] };
  rules?: { list(): readonly unknown[] };
  dataDir?: string;
  soulLedger?: SoulLedgerStore;
  soulGaps?: { ledger(): { entries: readonly unknown[] } };
  soulSignals?: () => {
    ruleCandidates?: number;
    memoryMergeable?: number;
    skillCandidates?: number;
    gapBacklog?: number;
  };
  version?: string;
  now?: () => number;
  startedAt?: () => number;
}

export interface SoulOverview {
  rules: number;
  insight: number | null;
  doubts: number;
  pending: number;
  divergences: number;
  corrupt: number;
  gapBacklog: number;
  backlogs: { rules: number; memory: number; skills: number };
}

export interface EngineStatusView extends EngineStatus {
  soul: SoulOverview;
}

export function installEngineDomain(deps: EngineDomainDeps & { startElapsed: () => number }): void {
  registerEngineDomain({ ...deps, startedAt: () => Date.now() - deps.startElapsed() });
}

export function registerEngineDomain(deps: EngineDomainDeps): void {
  handleTrusted(deps, "engine:status", () => {
    const now = deps.now ?? (() => Date.now());
    const loopList = deps.loopRuntime.list();
    const tools = deps.registry.list();

    // 工具分类：按 permissions 里哪些能力为 true 统计（一个工具可以同时算进两类）。
    const byCapability: Record<string, number> = {};
    for (const tool of tools) {
      for (const [key, value] of Object.entries(tool.permissions ?? {})) {
        if (value === true) byCapability[key] = (byCapability[key] ?? 0) + 1;
      }
    }
    let degraded = 0;
    try {
      degraded = deps.registry.getSchemaWarnings?.().length ?? 0;
    } catch {
      degraded = 0;
    }

    const runLog = deps.runLog.statsSnapshot();
    const active = safeCall(() => deps.providers?.active() ?? null);
    const skillList = safeCall(() => deps.skills?.list() ?? []);
    const memStats = safeCall(() => deps.memory?.stats() ?? null);

    const status = buildEngineStatus({
      meta: {
        ...(deps.version ? { version: deps.version } : {}),
        ...(deps.startedAt ? { uptimeMs: now() - deps.startedAt() } : {}),
        ...(deps.dataDir ? { dataDir: deps.dataDir } : {}),
      },
      ...(active
        ? {
            model: {
              ...(active.provider ? { provider: active.provider } : {}),
              ...(active.model ? { model: active.model } : {}),
              ...(deps.hasKey && active.id ? { hasKey: deps.hasKey(active.id) } : {}),
            },
          }
        : {}),
      kernel: {
        sessions: deps.kernel.list().length,
        lastSeq: deps.kernel.log.lastSeq(),
        retainedFrom: deps.kernel.log.retainedFrom(),
      },
      loop: { count: loopList.loops.length, activeId: loopList.activeId ?? null },
      tools: { total: tools.length, byCapability, degradedSchemas: degraded },
      sessions: { stored: deps.sessions.list().length },
      ...(memStats ? { memory: { total: memStats.total, active: memStats.active } } : {}),
      ...(deps.skills
        ? { skills: { total: skillList.length, enabled: skillList.filter((item) => item.enabled).length } }
        : {}),
      ...(deps.rules ? { rules: { candidates: safeCall(() => deps.rules!.list().length) } } : {}),
      storage: {
        runLogWritten: runLog.written,
        runLogFailed: runLog.failed,
        spills: deps.spills.stats().written,
        trees: deps.sessions.list().length,
      },
    });

    return { ...status, soul: soulOverview(deps) } satisfies EngineStatusView;
  });
}

/** 读不到就当没有：诊断面板自己绝不能成为故障源。 */
function safeCall<T>(read: () => T, fallback: T = undefined as never): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** 小芽的摘要：全部来自她自己的账本，不另算一份。 */
function soulOverview(deps: EngineDomainDeps): SoulOverview {
  const state: PracticeState | undefined = deps.soulLedger?.state();
  const signals = deps.soulSignals?.() ?? {};
  let insight: number | null = null;
  try {
    if (state) insight = insightOf(state);
  } catch {
    insight = null;
  }
  return {
    rules: state ? Object.keys(state.ledger ?? {}).length : 0,
    insight,
    doubts: state?.doubts.length ?? 0,
    pending: state?.pending.length ?? 0,
    divergences: deps.soulLedger?.divergences().length ?? 0,
    corrupt: deps.soulLedger?.corrupt().length ?? 0,
    gapBacklog: deps.soulGaps?.ledger().entries.length ?? 0,
    backlogs: {
      rules: signals.ruleCandidates ?? 0,
      memory: signals.memoryMergeable ?? 0,
      skills: signals.skillCandidates ?? 0,
    },
  };
}
