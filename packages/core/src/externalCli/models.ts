/**
 * 外部 CLI 的「它自己能用哪些模型」——纯逻辑（解析 + 交接文本）。
 *
 * 为什么必须按 CLI 分别处理：
 *   · OpenCode 有 `opencode models`，每行一个 `provider/model`，是可靠来源；
 *   · Claude Code 没有列模型的命令，它的模型是**别名**（opus/sonnet/haiku/fable），
 *     实际映射在 ~/.claude/settings.json 的 env（ANTHROPIC_DEFAULT_*_MODEL）里；
 *   · Hermes / Codex / Gemini 的模型列表要么是交互式、要么要联网，不适合在菜单里现拉。
 * 所以：能从命令读到就读，读不到就退回「别名 / 默认」——绝不编造一个假列表。
 */
import type { ExternalCliKind } from "./types.js";

export interface CliModelOption {
  /** 传给该 CLI 的模型标识（原样透传，不做归一）。 */
  id: string;
  /** 展示名（通常与 id 相同；带 provider 前缀时会拆开显示）。 */
  label: string;
  /** 来源：命令实测 / 配置读取 / 内置别名。设置页与菜单用它说明可信度。 */
  source: "probe" | "config" | "builtin";
  /** 分组（provider 名；Claude 的别名没有分组）。 */
  group?: string;
  /** 是否免费层（名字里带 free 即算；菜单据此标「免费」并把它们排到前面）。 */
  free?: boolean;
}

/** 能通过命令枚举模型的 CLI（其余走配置/别名）。 */
export function modelProbeCommand(kind: ExternalCliKind): { args: string[] } | null {
  // OpenCode 的 `run --format json` 与 TUI 共用同一份 provider 配置，这条命令离线可读。
  if (kind === "opencode") return { args: ["models"] };
  // 当前 Codex CLI 暴露本地调试目录；输出 JSON，不触发模型请求或账户计费。
  if (kind === "codex") return { args: ["debug", "models"] };
  return null;
}

/**
 * 解析 `opencode models` 的输出：每行 `provider/model`。
 * 容错：忽略空行与明显不是模型的日志行（不含 "/" 且不匹配白名单字符）。
 */
export function parseOpencodeModels(stdout: string): CliModelOption[] {
  const out: CliModelOption[] = [];
  const seen = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.includes(" ")) continue;
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    const slash = line.indexOf("/");
    out.push({
      id: line,
      label: line.slice(slash + 1),
      source: "probe",
      group: line.slice(0, slash),
    });
  }
  return out;
}

/**
 * 解析当前 Codex CLI 的 `debug models` JSON 目录。
 *
 * 目录里包含模型说明与提示词模板，体积可达 MB 级；这里只抽取菜单真正需要的
 * slug / 展示名，并只保留 `visibility=list`（或未声明 visibility）的模型。
 */
export function parseCodexModels(stdout: string): CliModelOption[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const rows = (parsed as { models?: unknown })?.models;
  if (!Array.isArray(rows)) return [];
  const out: CliModelOption[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as { slug?: unknown; display_name?: unknown; visibility?: unknown };
    const id = typeof row.slug === "string" ? row.slug.trim() : "";
    if (!id || seen.has(id)) continue;
    if (typeof row.visibility === "string" && row.visibility.trim().toLowerCase() === "hide") continue;
    seen.add(id);
    const label = typeof row.display_name === "string" && row.display_name.trim() ? row.display_name.trim() : id;
    out.push({ id, label, source: "probe", group: "codex" });
  }
  return out;
}

/**
 * Claude Code 的模型：读它自己 settings.json 里的 env 映射。
 *
 * 为什么这样读：Claude Code 的 `--model` 接受别名（opus/sonnet/haiku/fable），而用户的
 * 实际模型常常被环境变量改写（本机就是 ANTHROPIC_DEFAULT_OPUS_MODEL=big-pickle[1M]）。
 * 把「别名 → 实际模型」原样呈现，用户才知道点下去真正跑到哪一个。
 */
export function parseClaudeModels(settingsEnv: Record<string, unknown> | null | undefined): CliModelOption[] {
  const aliases: Array<{ alias: string; key: string }> = [
    { alias: "opus", key: "ANTHROPIC_DEFAULT_OPUS_MODEL" },
    { alias: "sonnet", key: "ANTHROPIC_DEFAULT_SONNET_MODEL" },
    { alias: "haiku", key: "ANTHROPIC_DEFAULT_HAIKU_MODEL" },
    { alias: "fable", key: "ANTHROPIC_DEFAULT_FABLE_MODEL" },
  ];
  const env = settingsEnv ?? {};
  const out: CliModelOption[] = [];
  for (const { alias, key } of aliases) {
    const mapped = typeof env[key] === "string" ? String(env[key]).trim() : "";
    out.push({
      // 传别名最稳：用户的配置改了就自动跟着变（传死值会在配置变更后失效）。
      id: alias,
      label: mapped ? `${alias} · ${mapped}` : alias,
      source: mapped ? "config" : "builtin",
    });
  }
  return out;
}

/** 免费判定与「模型名/供应商」拆分的唯一产地在 contracts（UI 也要用同一套）。 */
export { isFreeModel } from "loopsoar-contracts/cliEffort";
import { isFreeModel } from "loopsoar-contracts/cliEffort";

/**
 * 官方定价目录（models.dev 快照）的解析：**这是免费判定的权威依据**。
 *
 * 为什么不能只看名字：交叉核对实测（opencode 395 条 vs 官方目录 391 条）——
/**
 * 官方定价目录（models.dev 快照）的解析：**这是免费判定的权威依据**。
 *
 * 为什么不能只看名字：交叉核对实测（opencode 395 条 vs 官方目录 391 条）——
 * 名字说免费但官方收费的 0 条，但**名字没写却官方免费的 10 条**
 * （`opencode/big-pickle`、`sensenova/deepseek-v4-pro`、`agnes/agnes-2.5-flash` …）。
 * 只靠名字会把它们误判成付费。
 *
 * 快照位置（两家 CLI 各自缓存了一份 models.dev）：
 *   · opencode → `~/.cache/opencode/models.json`
 *   · hermes   → `~/AppData/Local/hermes/models_dev_cache.json`
 * 结构相同：`{ [providerId]: { models: { [modelId]: { cost: { input, output } } } } }`。
 */
export interface ModelPriceIndex {
  /** 官方目录里出现过的 `provider/model` 全名（用来判断「这条到底有没有官方记录」）。 */
  allKeys: Set<string>;
  /** 其中官方判定为免费的（input=0 且 output=0，缓存价也须为 0）。 */
  freeKeys: Set<string>;
}

/** 从一份 models.dev 快照里抽出「全部键 + 免费键」。坏数据一律跳过，绝不抛错。 */
export function buildPriceIndex(raw: unknown): ModelPriceIndex {
  const allKeys = new Set<string>();
  const freeKeys = new Set<string>();
  const providers = (raw ?? {}) as Record<string, unknown>;
  for (const [providerId, providerValue] of Object.entries(providers)) {
    const models = (providerValue as { models?: unknown })?.models;
    if (!models || typeof models !== "object") continue;
    for (const [modelId, modelValue] of Object.entries(models as Record<string, unknown>)) {
      const key = `${providerId}/${modelId}`;
      allKeys.add(key);
      const cost = (modelValue as { cost?: unknown })?.cost;
      if (!cost || typeof cost !== "object") continue;
      const num = (field: string): number => {
        const value = Number((cost as Record<string, unknown>)[field]);
        return Number.isFinite(value) ? value : 0;
      };
      const free = num("input") === 0 && num("output") === 0 && num("cache_read") === 0 && num("cache_write") === 0;
      if (free) freeKeys.add(key);
    }
  }
  return { allKeys, freeKeys };
}

/**
 * 只保留「属于这个 CLI 自己」的模型。
 *
 * 这是硬约束（用户明确要求过）：ACP 的 `configOptions.model` 返回的是
 * **该 CLI 里所有已认证 provider** 的模型 —— 实测 opencode 395 条里，
 * 只有 13 条属于 opencode 自己，其余来自 openrouter(340) / opencode-go(31) / sensenova(6) /
 * agnes(3) / deepseek(2)。把别家的模型塞进「opencode 的模型池」就是乱串。
 *
 * 判定方式：id 前缀（`provider/model` 的 provider 段）与 CLI 自己的 provider 名一致。
 * 对不上的一律不要 —— 宁可少列，也不把别家塞进来。
 */
export function filterOwnModels<T extends { id: string }>(
  models: readonly T[],
  ownProviders: readonly string[],
): T[] {
  const allowed = new Set(ownProviders.map((name) => name.trim().toLowerCase()).filter(Boolean));
  if (allowed.size === 0) return [];
  return models.filter((model) => {
    const slash = model.id.indexOf("/");
    const provider = (slash > 0 ? model.id.slice(0, slash) : "").toLowerCase();
    return Boolean(provider) && allowed.has(provider);
  });
}

/**
 * 综合判定一个条目是否免费：**以官方定价为准，名字只作兜底**。
 *
 * 官方目录里有这条 → 以它为准（收费就是收费，名字里的 free 多半是「试用」）；
 * 官方目录里没有 → 退回名字判定（避免把新上线的免费模型漏掉）。
 */
export function resolveFree(id: string, label: string | undefined, index: ModelPriceIndex | null): boolean {
  if (index && index.allKeys.has(id)) return index.freeKeys.has(id);
  return isFreeModel(id, label);
}

/** 名字兜底判定：直接复用 contracts 的 isFreeModel（同一份规则，不另写一套）。 */
export function splitModelLabel(label: string): { name: string; provider: string } {
  const text = label.trim();
  const slash = text.indexOf(" / ");
  if (slash > 0) return { provider: text.slice(0, slash).trim(), name: text.slice(slash + 3).trim() };
  const pipe = text.indexOf(" | ");
  if (pipe > 0) return { provider: text.slice(0, pipe).trim(), name: text.slice(pipe + 3).trim() };
  return { name: text, provider: "" };
}

/**
 * 通用模型清单解析：给「未知 CLI」用。
 *
 * 用户会拿刚下载的东西来接，我们不能只认预设那几家。这里不猜语义，只认**形状**：
 * 每行一个标识符（可带 provider/ 前缀、可带 #variant），跳过表头、说明文字、日志行。
 * 宁可多列几个可疑项，也不要显示空白 —— 空白对用户等于「用不了」。
 */
export function parseGenericModels(stdout: string): CliModelOption[] {
  const out: CliModelOption[] = [];
  const seen = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.length > 120) continue;
    // 只认「一个 token」的行（允许 provider/model、name:variant）；
    // 带空格的多半是说明文字（"Available models:" 之类）。
    if (/\s/.test(line)) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*(?:[:#][A-Za-z0-9._-]+)?$/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    const slash = line.indexOf("/");
    out.push({
      id: line,
      label: slash >= 0 ? line.slice(slash + 1) : line,
      source: "probe",
      ...(slash > 0 ? { group: line.slice(0, slash) } : {}),
    });
  }
  // 一个都没有时别硬凑：调用方据此回退到「默认模型」。
  return out.length >= 1 ? out.slice(0, 500) : [];
}

/**
 * 未知 CLI 的候选「列模型」命令（按顺序试，命中即停）。
 *
 * 这是有依据的：主流 CLI 的写法就这几种（models 子命令 / model list / --list-models）。
 * 每条都用很短的超时，失败就下一条 —— 不让「列模型」把菜单卡住。
 */
export function genericModelCommands(): string[][] {
  return [
    ["models"],
    ["model", "list"],
    ["models", "list"],
    ["list", "models"],
    ["--list-models"],
    ["--models"],
  ];
}

/** 无法枚举时的兜底项：至少让用户能用该 CLI 的默认模型。 */
export function defaultModelOption(kind: ExternalCliKind): CliModelOption[] {
  if (kind === "claude") return parseClaudeModels(null);
  return [{ id: "", label: "（该 CLI 的默认模型）", source: "builtin" }];
}
