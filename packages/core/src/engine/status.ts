/**
 * 引擎状态快照（纯逻辑）：把「这台机器现在跑着什么」压成一份可读数字。
 *
 * ## 为什么要分组
 *
 * 平铺一列数字看着像日志，用户扫不出结构。按「模型 / 工具 / 会话 / 落盘 / 小芽」分组之后，
 * 「哪一块不对」一眼能定位——这才是诊断面板该干的事。
 *
 * ## 为什么所有数字来自同一次调用
 *
 * 分开取会出现「工具 48 个、会话 3 个」这种不同时刻拼起来的快照，
 * 用户据此判断"引擎是不是坏了"时会误判。
 *
 * ## 判据只看「能直接观察到的矛盾」
 *
 * 不做健康度打分：分数一出来就会被当成可信，而它只是几个计数器的加权。
 */

export type EngineRowLevel = "ok" | "warn" | "bad";

export interface EngineStatusRow {
  /** 稳定键（UI 用它做行 id，不用文案）。 */
  key: string;
  /** 分组标题（同一组的行连在一起）。 */
  group: string;
  label: string;
  value: string;
  /** 悬停解释：数字变了意味着什么。 */
  hint?: string;
  level: EngineRowLevel;
}

export interface EngineStatusInput {
  /** 版本与运行时。 */
  meta: { version?: string; uptimeMs?: number; dataDir?: string };
  /** 当前模型/供应商（没配就是没配，不假装有）。 */
  model?: { provider?: string; model?: string; hasKey?: boolean };
  /** 内核：已知会话数、事件游标、保留起点。 */
  kernel: { sessions: number; lastSeq: number; retainedFrom: number };
  /** loop 运行时。 */
  loop: { count: number; activeId: string | null };
  /** 工具面。 */
  tools: { total: number; byCapability?: Record<string, number>; degradedSchemas?: number };
  /** 会话与记忆。 */
  sessions: { stored: number };
  memory?: { total: number; active: number };
  /** 技能与规则候选。 */
  skills?: { total: number; enabled: number };
  rules?: { candidates: number };
  /** 落盘旁路。 */
  storage: { runLogWritten: number; runLogFailed: number; spills: number; trees: number };
}

export interface EngineStatus {
  ok: true;
  rows: EngineStatusRow[];
  /** 按 group 保序聚拢（UI 直接渲染，不用自己分组）。 */
  groups: { group: string; rows: EngineStatusRow[] }[];
  warn: number;
  bad: number;
}

/** 把毫秒说成人话（不写 "3600000ms" 这种没人读得懂的东西）。 */
export function humanDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "未知";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return sec + " 秒";
  const min = Math.floor(sec / 60);
  if (min < 60) return min + " 分钟";
  const hour = Math.floor(min / 60);
  if (hour < 24) return hour + " 小时 " + (min % 60) + " 分";
  return Math.floor(hour / 24) + " 天 " + (hour % 24) + " 小时";
}

/** 生成快照。 */
export function buildEngineStatus(input: EngineStatusInput): EngineStatus {
  const rows: EngineStatusRow[] = [];
  const push = (row: EngineStatusRow): void => {
    rows.push(row);
  };

  // ---- 运行
  const meta = input.meta;
  if (meta.version) push({ key: "version", group: "运行", label: "版本", value: meta.version, level: "ok" });
  if (typeof meta.uptimeMs === "number") {
    push({ key: "uptime", group: "运行", label: "已运行", value: humanDuration(meta.uptimeMs), level: "ok" });
  }
  if (meta.dataDir) {
    push({ key: "dataDir", group: "运行", label: "数据目录", value: meta.dataDir, hint: "配置、记忆、日志、成长账都在这里", level: "ok" });
  }

  // ---- 模型
  if (input.model) {
    const provider = input.model.provider ?? "（未配置）";
    const model = input.model.model ?? "（未选择）";
    push({
      key: "model.provider",
      group: "模型",
      label: "供应商",
      value: provider,
      hint: "当前生效的模型供应商；聊天与求索都走它",
      level: input.model.provider ? "ok" : "bad",
    });
    push({
      key: "model.name",
      group: "模型",
      label: "模型",
      value: model,
      level: input.model.model ? "ok" : "bad",
    });
    if (input.model.hasKey === false) {
      push({
        key: "model.key",
        group: "模型",
        label: "密钥",
        value: "未配置",
        hint: "没有密钥时请求会被上游拒绝；去「供应商」里填",
        level: "warn",
      });
    }
  }

  // ---- 工具与 Loop
  push({
    key: "loop.active",
    group: "工具",
    label: "当前 Loop",
    value: input.loop.activeId ?? "（无）",
    hint: "Agent 每轮都通过它运行；没有 active 时无法开跑",
    level: input.loop.activeId ? "ok" : "bad",
  });
  push({
    key: "loop.count",
    group: "工具",
    label: "可用 Loop",
    value: String(input.loop.count),
    level: input.loop.count > 0 ? "ok" : "bad",
  });
  push({
    key: "tools.total",
    group: "工具",
    label: "工具面",
    value: String(input.tools.total),
    hint: "模型本轮可见的工具总数（小芽会按阶段再收窄一次）",
    level: input.tools.total > 0 ? "ok" : "bad",
  });
  const caps = input.tools.byCapability;
  if (caps && Object.keys(caps).length > 0) {
    const text = Object.entries(caps)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => name + " " + count)
      .join(" / ");
    push({ key: "tools.caps", group: "工具", label: "工具分类", value: text || "（无）", level: "ok" });
  }
  if ((input.tools.degradedSchemas ?? 0) > 0) {
    push({
      key: "tools.degraded",
      group: "工具",
      label: "schema 降级",
      value: String(input.tools.degradedSchemas),
      hint: "有工具的 zod schema 无法转成 JSON Schema，模型看到的是降级版本",
      level: "warn",
    });
  }

  // ---- 数据
  push({
    key: "sessions.stored",
    group: "数据",
    label: "已存会话",
    value: String(input.sessions.stored),
    hint: "磁盘上的会话数（含历史）",
    level: "ok",
  });
  if (input.memory) {
    push({
      key: "memory.total",
      group: "数据",
      label: "记忆",
      value: input.memory.active + " 条活跃 / 共 " + input.memory.total,
      hint: "active 是会被召回的那部分",
      level: "ok",
    });
  }
  if (input.skills) {
    push({
      key: "skills.total",
      group: "数据",
      label: "技能",
      value: input.skills.enabled + " 启用 / 共 " + input.skills.total,
      level: "ok",
    });
  }
  if (input.rules) {
    push({
      key: "rules.candidates",
      group: "数据",
      label: "规则候选",
      value: String(input.rules.candidates),
      hint: "待你确认的规则建议；它们还没进 AGENTS.md",
      level: "ok",
    });
  }
  push({
    key: "storage.runLog",
    group: "数据",
    label: "运行日志（本次启动）",
    value: input.storage.runLogWritten + " 条",
    // 0 条是正常的（刚启动还没写），不说明的话会被当成"日志坏了"。
    hint:
      input.storage.runLogFailed > 0
        ? "有写入失败；日志是旁路事实，失败不影响对话但会让诊断缺证据"
        : "从这次启动算起写入的条数；刚启动时是 0，不代表历史日志丢了",
    level: input.storage.runLogFailed > 0 ? "warn" : "ok",
  });
  push({
    key: "storage.spills",
    group: "数据",
    label: "溢出文件",
    value: String(input.storage.spills),
    hint: "超长工具结果落盘的文件数（体积真相在磁盘上，不占上下文）",
    level: "ok",
  });
  push({
    key: "kernel.events",
    group: "数据",
    label: "内核事件（本次启动）",
    value: input.kernel.lastSeq + " 条 · 进程内会话 " + input.kernel.sessions,
    hint: "内核日志与跟踪会话都是「这次启动之后」的；历史会话在磁盘上，不受影响",
    level: "ok",
  });

  // 分组：按首次出现顺序聚拢，UI 不必自己排。
  const order: string[] = [];
  const byGroup = new Map<string, EngineStatusRow[]>();
  for (const row of rows) {
    if (!byGroup.has(row.group)) {
      byGroup.set(row.group, []);
      order.push(row.group);
    }
    byGroup.get(row.group)!.push(row);
  }
  return {
    ok: true,
    rows,
    groups: order.map((group) => ({ group, rows: byGroup.get(group)! })),
    warn: rows.filter((row) => row.level === "warn").length,
    bad: rows.filter((row) => row.level === "bad").length,
  };
}
