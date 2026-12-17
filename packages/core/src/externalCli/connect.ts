/**
 * 命令式接入：把一条命令变成一份智能体档案。
 *
 * 为什么要有它（而不是只靠自动探测）：探测只能认出「预设表里的那六家」
 * （claude/codex/opencode/hermes/gemini/custom），用户手上还有一堆别的 CLI
 * （aider、cline、goose、自己写的脚本…），以及装在非 PATH 位置、用 npx 跑的、
 * 需要额外参数的。这些「探测永远覆盖不到」，但用户自己知道该敲什么命令。
 *
 * 所以这条路是**命令优先**：用户粘一条命令，我们解析出可执行文件与参数，
 * 认得出是哪家就套预设（ACP/续接/参数拼装全套用上），认不出就当自定义命令。
 */
import { acpCommandFor } from "./acp.js";
import { EXTERNAL_CLI_PRESETS, type ExternalCliKind } from "./types.js";

export interface ConnectCommandResult {
  /** 可执行文件（原样，可能是 PATH 名或绝对路径）。 */
  bin: string;
  /** 传给该 CLI 的固定参数（不含提示词）。 */
  args: string[];
  /** 认出是哪家就填 kind，认不出是 custom。 */
  kind: ExternalCliKind;
  /** 展示名（预设名，或可执行文件名）。 */
  name: string;
  /** 建议的档案 id（kebab-case，冲突由调用方加后缀）。 */
  id: string;
  /** 这一路会走哪种传输：acp = 逐字+思考+工具；cli = 整段。 */
  transport: "acp" | "cli";
}

/** 从可执行文件名里认预设（`hermes.exe` / `opencode.cmd` / `/usr/bin/claude`）。 */
function presetKindOf(bin: string): ExternalCliKind {
  const name = bin.trim().replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat|ps1|sh)$/i, "").toLowerCase();
  const hit = EXTERNAL_CLI_PRESETS.find((preset) => preset.kind !== "custom" && preset.bin === name);
  return hit ? hit.kind : "custom";
}

/** 把文件名清成 kebab-case 的 id 片段。 */
function slugOf(text: string): string {
  return text
    .replace(/^.*[\\/]/, "")
    .replace(/\.[A-Za-z0-9]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

/**
 * 极简命令行切分：支持双引号/单引号包裹的段（Windows 路径常带空格）。
 * 不做变量展开、不认 shell 语法 —— 我们只是把它拆成 argv，绝不交给 shell 执行。
 */
function splitCommand(input: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  for (const char of input.trim()) {
    if (quote) {
      if (char === quote) {
        quote = null;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        out.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) out.push(current);
  return out;
}

export interface ConnectCommandParse {
  ok: boolean;
  error?: string;
  result?: ConnectCommandResult;
}

export function parseConnectCommand(input: string): ConnectCommandParse {
  const tokens = splitCommand(input);
  if (tokens.length === 0) return { ok: false, error: "命令为空" };
  const [bin, ...args] = tokens;
  if (!bin) return { ok: false, error: "命令为空" };
  const kind = presetKindOf(bin);
  const preset = EXTERNAL_CLI_PRESETS.find((item) => item.kind === kind) ?? null;
  const transport: "acp" | "cli" = acpCommandFor(kind) ? "acp" : "cli";
  // 认得出的预设：name 用它的展示名；认不出：用文件名。
  const name = preset && kind !== "custom" ? preset.label : bin.replace(/^.*[\\/]/, "");
  // id 片段：预设用 kind 名；自定义用文件名，并去掉它自带的 -cli 尾巴（避免 my-cli-cli）。
  const slug = (slugOf(kind !== "custom" ? kind : bin) || "cli").replace(/-cli$/, "") || "cli";
  /**
   * 参数怎么留：
   *   · 自定义命令：**原样保留**（含 `{prompt}` 的位置）——`npx -y foo {prompt}` 里
   *     prompt 必须排在 foo 后面，剥掉占位符等于把提示词丢了；
   *   · 预设：预设自己会拼参数，用户额外给的作为附加项保存（文本模式可用）。
   */
  const extra = kind === "custom" ? args : args.filter((arg) => !/^\{prompt\}$/i.test(arg));
  const hasPromptSlot = extra.some((arg) => /\{prompt\}/i.test(arg));
  return {
    ok: true,
    result: {
      bin,
      args: kind === "custom" && !hasPromptSlot ? [...extra, "{prompt}"] : extra,
      kind,
      name,
      id: `${slug}-cli`,
      transport,
    },
  };
}
