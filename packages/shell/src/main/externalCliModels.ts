/**
 * 外部 CLI 的模型枚举（壳层）：跑一次 CLI 的「列模型」命令，或读它自己的配置文件。
 *
 * 为什么要缓存：菜单每次展开都 spawn 一个 node 进程太贵（opencode 启动 ~1s）。
 * 缓存 60s 足够新鲜，用户改完 provider 再点一次「重新检测」即可。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  defaultModelOption,
  acpCommandFor,
  buildPriceIndex,
  resolveFree,
  type ModelPriceIndex,
  genericModelCommands,
  modelProbeCommand,
  parseClaudeModels,
  parseGenericModels,
  parseOpencodeModels,
  type CliModelOption,
  type ExternalCliKind,
} from "loopsoar-core/externalCli";
import { resolveExecutable } from "./externalCliRunner.js";
import { listAcpModels } from "./acpRunner.js";

const CACHE_MS = 60_000;

/**
 * 官方定价目录（models.dev 快照）：本地两份，合并成一个索引。
 *
 * 为什么读本机而不是联网：CLI 自己就把这份目录缓存在本地（opencode 用它渲染 TUI 的模型列表），
 * 我们读它等于**用同一份官方数据**；联网反而引入不可用与延迟。
 * 读失败就是 null —— 判定退回名字，不影响列表本身。
 */
function loadPriceIndex(): ModelPriceIndex | null {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const files = [
    path.join(home, ".cache", "opencode", "models.json"),
    path.join(home, "AppData", "Local", "hermes", "models_dev_cache.json"),
  ];
  const merged: { allKeys: Set<string>; freeKeys: Set<string> } = { allKeys: new Set(), freeKeys: new Set() };
  let found = false;
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      const index = buildPriceIndex(parsed);
      if (index.allKeys.size === 0) continue;
      found = true;
      for (const key of index.allKeys) merged.allKeys.add(key);
      for (const key of index.freeKeys) merged.freeKeys.add(key);
    } catch {
      // 没有这份快照：跳过，另一份可能还在。
    }
  }
  return found ? merged : null;
}

/** 进程内缓存一次：目录是磁盘快照，不会在同一次会话里变。 */
let priceIndexCache: ModelPriceIndex | null | undefined;
function priceIndex(): ModelPriceIndex | null {
  if (priceIndexCache === undefined) priceIndexCache = loadPriceIndex();
  return priceIndexCache;
}

/** 读 Hermes 的 provider 模型缓存（它没有列模型子命令，但缓存里就是完整清单）。 */
function readHermesModels(): CliModelOption[] {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const file = path.join(home, "AppData", "Local", "hermes", "provider_models_cache.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { models?: unknown }>;
    const out: CliModelOption[] = [];
    const seen = new Set<string>();
    for (const [provider, entry] of Object.entries(parsed)) {
      const models = Array.isArray(entry?.models) ? entry.models : [];
      for (const raw of models) {
        const id = typeof raw === "string" ? raw.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, label: id, source: "config", group: provider });
      }
    }
    return out.slice(0, 500);
  } catch {
    return [];
  }
}
const cache = new Map<string, { at: number; models: CliModelOption[]; note?: string }>();

/** 跑一次 CLI 命令，收集 stdout（超时/失败返回 null，不抛）。 */
function runCapture(bin: string, args: string[], timeoutMs = 20_000): Promise<string | null> {
  return new Promise((resolve) => {
    const viaShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
    const command = viaShell ? process.env.ComSpec || "cmd.exe" : bin;
    const argv = viaShell ? ["/d", "/s", "/c", bin, ...args] : args;
    let out = "";
    let settled = false;
    const child = spawn(command, argv, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* 已退出 */ }
      resolve(out ? out : null);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      out += chunk;
      // 防御：某些 CLI 会刷巨量日志，超过 256KB 就截断（只需要模型名）。
      if (out.length > 262_144) out = out.slice(0, 262_144);
    });
    child.on("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(out);
    });
  });
}

/** 读 Claude Code 的 settings.json 里的 env（只读，不写）。 */
function readClaudeSettingsEnv(): Record<string, unknown> | null {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const file = path.join(home, ".claude", "settings.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { env?: Record<string, unknown> };
    return parsed?.env ?? null;
  } catch {
    return null;
  }
}

export interface CliModelListResult {
  kind: ExternalCliKind;
  models: CliModelOption[];
  /** 列表来源说明（菜单/设置页显示，避免用户以为读到了全部）。 */
  note: string;
}

export async function listCliModels(input: { kind: ExternalCliKind; bin?: string }): Promise<CliModelListResult> {
  const kind = input.kind;
  const bin = input.bin?.trim() || resolveExecutable(kind === "custom" ? "" : kind) || "";
  const cacheKey = `${kind}::${bin}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return { kind, models: hit.models, note: hit.note ?? "" };

  const finish = (models: CliModelOption[], note: string): CliModelListResult => {
    cache.set(cacheKey, { at: Date.now(), models, note });
    return { kind, models, note };
  };

  /**
   * 来源优先级（这是「刚下载的新 CLI 也要能列出模型」的关键）：
   *   ① ACP 的 configOptions —— 协议标准，只要这家有 ACP 就一定有；
   *   ② 各家的列模型命令（opencode models）；
   *   ③ 它自己的配置文件（Claude 的别名映射、Hermes 的 provider 缓存）；
   *   ④ 兜底「默认模型」，并说明为什么列不出来（而不是静默空白）。
   */
  /**
   * custom（未知 CLI）也有机会：先试 ACP（很多新 CLI 都实现了 `<bin> acp`），
   * 再试几家通用的「列模型」写法。这条是「刚下载的 CLI 显示不出模型」的正面回答。
   */
  if (kind === "custom" && bin) {
    /**
     * 总预算 6s：未知 CLI 可能既不认 `acp` 也不认任何列模型命令，
     * 换个试法能试出 28s（实测 claude 当 custom 时）。菜单不能等这么久 ——
     * 超时就直接给兜底项并说明「可手填」，用户在设置里补一个模型名比等半分钟强。
     */
    const deadline = Date.now() + 6_000;
    let fromAcp: { models: string[]; entries: { id: string; label: string }[] } | null = null;
    try {
      const acp = await listAcpModels({ kind, bin });
      if (acp.models.length > 0) fromAcp = acp;
    } catch {
      // 没有 ACP：继续试命令。
    }
    /**
     * ACP 的 configOptions 不一定覆盖它的全部模型（实测有的 CLI 只把「已解锁」的放进去，
     * 免费层/锁定层的条目只出现在它自己的列表里）。所以再跑一次它的列模型命令**合并**，
     * 而不是二选一 —— 用户的原话是「部分免费层显示不出来，只会显示一个」。
     */
    const merged: CliModelOption[] = [];
    const seen = new Set<string>();
        const pushEntry = (id: string, label: string, source: CliModelOption["source"]): void => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      merged.push({
        id,
        label: label || id,
        source,
        free: resolveFree(id, label, priceIndex()),
        ...(id.includes("/") ? { group: id.slice(0, id.indexOf("/")) } : {}),
      });
    };
    for (const entry of fromAcp?.entries ?? []) pushEntry(entry.id, entry.label, "probe");
    for (const args of genericModelCommands()) {
      if (Date.now() > deadline) break;
      const stdout = await runCapture(bin, args, 2_500);
      if (!stdout) continue;
      for (const item of parseGenericModels(stdout)) pushEntry(item.id, item.label, "probe");
    }
    if (merged.length > 0) {
      return finish(merged, fromAcp ? `ACP configOptions + 列模型命令（合并 ${merged.length} 条）` : `来自 ${bin} 的模型列表`);
    }
    return finish(defaultModelOption(kind), "试过 ACP 与常见列模型命令，都没读到（可在设置里手填模型名）");
  }

  if (acpCommandFor(kind)) {
    try {
      const acp = await listAcpModels({ kind, ...(bin ? { bin } : {}) });
      if (acp.models.length > 0) {
        // 用上游展示名（"Claude Sonnet 5"、"(FREE)" 这类），别把 CLI 自己的标签丢掉。
        return finish(
          acp.entries.map((entry) => ({
            id: entry.id,
            label: entry.name || entry.label,
            source: "probe" as const,
            free: resolveFree(entry.id, entry.name || entry.label, priceIndex()),
            ...(entry.provider ? { group: entry.provider } : {}),
          })),
          acp.note,
        );
      }
    } catch {
      // ACP 不可用：继续走下面的文本来源，不让「列模型」这件事整体失败。
    }
  }

  if (kind === "claude") {
    const env = readClaudeSettingsEnv();
    return finish(parseClaudeModels(env), env ? "别名来自 ~/.claude/settings.json" : "内置别名（未找到 Claude 配置）");
  }
  if (kind === "hermes") {
    // Hermes 没有列模型子命令，但它的 provider 缓存在本机就有完整清单。
    const cached = readHermesModels();
    if (cached.length > 0) return finish(cached, "来自 Hermes 的 provider 模型缓存");
  }

  const probe = modelProbeCommand(kind);
  if (!probe) return finish(defaultModelOption(kind), "该 CLI 没有可用的列模型命令");
  if (!bin) return finish(defaultModelOption(kind), "未检测到可执行文件");

  const stdout = await runCapture(bin, probe.args);
  if (stdout === null) return finish(defaultModelOption(kind), "列模型命令执行失败");
  const parsed = kind === "opencode" ? parseOpencodeModels(stdout) : [];
  if (parsed.length === 0) return finish(defaultModelOption(kind), "命令没有返回可用模型");
  return finish(parsed, `来自 ${bin} ${probe.args.join(" ")}`);
}

/** 测试用：清空缓存。 */
export function __clearCliModelCache(): void {
  cache.clear();
}
