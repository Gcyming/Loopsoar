/**
 * 终端工具（Agent 的"命令行"）：按配置档一次性执行一条命令并返回输出。
 *
 * 与旧版的差异（为什么改）：
 *   · 命令字符串**不再被改写/转义/清洗**：lsh 档现在优先把原始字符串交给真 bash
 *     （见 lsh/realBash.ts），引号/转义/heredoc/进程替换全部按 bash 语义走；
 *   · 拦截口径收缩到「不可逆 / 系统级」：core 的 #7（`pip install`、`npm i -g` 这类全局安装）
 *     属于环境洁癖，已在 lsh/commandGates.ts 里放行 —— 它此前把「装依赖」和「rm -rf /」
 *     同等对待，是 Agent 一装依赖就被拦的主要原因；
 *   · profile 选择解释器（lsh→真 bash 或自研兜底、python→py -3 -c、node→node -e、
 *     gitbash→bash -c、powershell→-Command、cmd→cmd /c、cpp→带工具链环境 shell）；
 *   · cwd 必须落在会话工作根内（与持久终端共用 resolveCwdWithin，含 symlink 解析）；
 *   · 环境变量白名单（不把宿主 API Key / LOOPSOAR_* 带进子进程）。
 *
 * 说明：单次命令、无交互 stdin（需要交互时用终端面板的持久会话）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { ToolContext, ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import { evaluateCommandGate, blockedCommandMessage } from "./lsh/commandGates.js";
import { bashCwdExtras, isBashCommand } from "./lsh/realBash.js";
import { OutputDecoder, sanitizeForModel } from "./outputText.js";
import { buildTerminalEnv, resolveProfile, resolveLshRuntime, type TerminalProfileKey, type TerminalSpawnSpec } from "./terminalProfiles.js";
import { resolveCwdWithin } from "./terminalSession.js";
import { killProcessTree } from "./processTree.js";
import { runPersistentBash } from "./lsh/persistentBash.js";

export { killProcessTree } from "./processTree.js";

/**
 * 输出采集上限：约 2MB（头 1.5MB + 尾 0.5MB）。
 *
 * 原值是 12_000 字符 —— 一次 `pnpm build` 的日志、`git log`、`tsc` 报错都会被腰斩，
 * Agent 只能看到一小段，于是反复重跑同一条命令（这本身也是「限制太多」的一部分）。
 * 采集改为「头段 + 尾段环形」：超出时丢的是中段，尾部的最终结论/报错仍然保留。
 * 真正给模型的展示量由下方 head/tail 控制。
 */
const MAX_HEAD = 1_500_000;
const MAX_TAIL = 500_000;
/** 返回给模型的展示量：头 48KB + 尾 16KB，中间省略。 */
const RESULT_HEAD = 48_000;
const RESULT_TAIL = 16_000;
const MIN_TIMEOUT_MS = 1_000;
/** 单条命令超时上限（schema 也用它）。 */
const MAX_TIMEOUT_MS = 120_000;
/**
 * 默认超时：30s → 120s。
 *
 * 30s 对 `pnpm install`、首次 `vitest`、全量 `tsc` 都不够，Agent 会看到「超时」然后换一条
 * 更短的命令重试 —— 限制直接改变了行为。资源保护本身（到点杀进程树）保留。
 * 上限仍是 120s：schema 边界被既有测试锁定，且真跑十几分钟的应该走后台任务。
 */
const DEFAULT_TIMEOUT_MS = 120_000;

const TerminalToolSchema = z.object({
  command: z.string().min(1).max(8000),
  /** 解释器/工具链选择；不可用的档直接报错（fail-closed，不静默换解释器）。 */
  profile: z.enum(["lsh", "cmd", "powershell", "gitbash", "python", "node", "cpp"]).optional(),
  /** 工作目录（相对=会话工作根，绝对=必须在其内）；缺省=会话工作根。 */
  cwd: z.string().max(1024).optional(),
  timeoutMs: z.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).optional(),
});

type TerminalToolParams = z.infer<typeof TerminalToolSchema>;

function defaultProfile(): TerminalProfileKey {
  /**
   * 默认走 lsh。
   *
   * 为什么不按平台分 cmd / gitbash：那意味着「同样的命令在不同机器上行为不同」——
   * Windows 上 `ls` 不存在、`&&` 语义不同，Agent 写出的命令没法复用。
   * 现在 lsh 档在探测到 Git Bash 时**把命令原样交给 bash**（真语义），没装 bash 才回落到
   * 内置解释器 —— 两种机器上「能跑的命令集」只在极端语法上有差别，而不是整体不可用。
   */
  return "lsh";
}

function blockedResult(reason: string | undefined): ToolResult {
  return { ok: false, content: blockedCommandMessage(reason) };
}

function clampTimeout(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, raw));
}

/**
 * 头尾保留式截断：中间省略而不是砍掉尾巴。
 *
 * 为什么：编译/测试输出里「第一条错误」在头部、「最终结论」在尾部。只留头部会让 Agent
 * 看不到失败结论，只留尾部会看不到第一个错误（那通常才是根因）。
 */
function clipForModel(text: string): string {
  const total = text.length;
  if (total <= RESULT_HEAD + RESULT_TAIL) return text;
  const omitted = total - RESULT_HEAD - RESULT_TAIL;
  return `${text.slice(0, RESULT_HEAD)}\n…（中间省略 ${omitted} 字符；完整输出 ${total} 字符）…\n${text.slice(total - RESULT_TAIL)}`;
}

interface OneShotInput {
  spec: TerminalSpawnSpec;
  cwd: string;
  timeoutMs: number;
  profileKey: TerminalProfileKey;
  /** 附加在退出行末尾的实现标记（如 `，shell: bash`）。 */
  runtimeTag?: string;
  signal?: AbortSignal;
}

/** 一次性执行：单个子进程、无交互 stdin、超时/中止通过杀进程树兜底。 */
function runOneShot(input: OneShotInput): Promise<ToolResult> {
  return new Promise<ToolResult>((resolve) => {
    let head = "";
    let tail = "";
    let totalChars = 0;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let exitFallback: NodeJS.Timeout | null = null;
    let child: ChildProcess | null = null;
    const outDecoder = new OutputDecoder();
    const errDecoder = new OutputDecoder();

    const finish = (result: ToolResult): void => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (exitFallback) {
        clearTimeout(exitFallback);
        exitFallback = null;
      }
      input.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const append = (text: string): void => {
      if (!text) return;
      totalChars += text.length;
      if (head.length < MAX_HEAD) {
        const room = MAX_HEAD - head.length;
        head += text.slice(0, room);
        text = text.slice(room);
        if (!text) return;
      }
      tail += text;
      // 环形：只保留末尾 MAX_TAIL 字符；中间累积超过两倍时裁掉前半，均摊 O(n)。
      if (tail.length > MAX_TAIL * 2) tail = tail.slice(tail.length - MAX_TAIL);
    };
    /** 完整可采集输出（头 + 尾）；超出 MAX_HEAD + MAX_TAIL 时中段已丢。 */
    const collected = (): string => {
      const t = tail.length > MAX_TAIL ? tail.slice(tail.length - MAX_TAIL) : tail;
      return head + t;
    };
    const isTruncated = (): boolean => totalChars > MAX_HEAD + MAX_TAIL;
    const onAbort = (): void => {
      if (child) killProcessTree(child);
      finish({ ok: false, content: `[已取消] 工具执行被中止\n\n${sanitizeForModel(collected())}` });
    };

    if (input.signal?.aborted) {
      finish({ ok: false, content: "[已取消] 工具执行被中止" });
      return;
    }

    try {
      // 应用生成的 cwd 是 Windows 形式（`C:\...`）：真 bash 会把它当转义序列。
      // 命令行本身不改写（见文件头），只把这条**环境变量**转成 bash 路径。
      const env = { ...buildTerminalEnv(), ...(input.spec.env ?? {}) };
      if (isBashCommand(input.spec.command)) Object.assign(env, bashCwdExtras(input.cwd));
      child = spawn(input.spec.command, input.spec.args, {
        cwd: input.cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"], // 无交互 stdin：只读命令，不接受输入（fail-closed）
        windowsHide: true,
        // C++/MSVC 需要保留 call "C:\Program Files\..." 内的引号（见 TerminalSpawnSpec.verbatim）
        windowsVerbatimArguments: input.spec.verbatim === true,
        detached: process.platform !== "win32",
      });
    } catch (err) {
      finish({ ok: false, content: `[启动失败] ${err instanceof Error ? err.message : String(err)}` });
      return;
    }

    input.signal?.addEventListener("abort", onAbort, { once: true });
    // 宽容解码：UTF-8 为主，GBK（cmd 内建命令 / 系统工具）按首块判定回退，
    // 块边界上的半个多字节字符由流式解码器扣住，不产生 U+FFFD。
    child.stdout?.on("data", (chunk: Buffer) => append(outDecoder.write(chunk)));
    child.stderr?.on("data", (chunk: Buffer) => append(errDecoder.write(chunk)));
    child.on("error", (err: Error) => {
      finish({ ok: false, content: `[启动失败] ${err.message}` });
    });
    timer = setTimeout(() => {
      if (child) killProcessTree(child);
      const partial = collected() ? `\n\n${clipForModel(sanitizeForModel(collected()))}` : "";
      finish({
        ok: false,
        content: `[超时 ${input.timeoutMs}ms] 已终止命令（profile: ${input.profileKey}${input.runtimeTag ?? ""}）${partial}`,
      });
    }, input.timeoutMs);
    /**
     * 退出收尾：用 close（stdio 已关闭）而非 exit，确保管道里最后一批输出与解码器残余字节
     * 都算进来；万一孙进程持有管道导致 close 迟迟不来，exit 后 200ms 兜底收尾。
     */
    let exitCode: number | null | undefined;
    const settle = (rawCode: number | null): void => {
      if (settled) return;
      const body = clipForModel(sanitizeForModel(collected()));
      const note = isTruncated() ? `\n…（输出共 ${totalChars} 字符，仅保留前 1.5MB 与末尾 0.5MB，中段已省略）` : "";
      const suffix = `[退出码 ${rawCode ?? "null"}]（cwd: ${input.cwd}，profile: ${input.profileKey}${input.runtimeTag ?? ""}）`;
      finish({ ok: rawCode === 0, content: `${body}${note}${body ? "\n" : ""}${suffix}` });
    };
    child.on("exit", (code: number | null) => {
      exitCode = code;
      exitFallback = setTimeout(() => {
        exitFallback = null;
        append(outDecoder.end());
        append(errDecoder.end());
        settle(exitCode ?? null);
      }, 200);
    });
    child.on("close", (code: number | null) => {
      if (settled) return;
      append(outDecoder.end());
      append(errDecoder.end());
      settle(exitCode !== undefined ? exitCode : code);
    });
  });
}

export function registerTerminalTools(registry: ToolRegistry, workspaceRoot: (sessionId?: string) => string): void {
  registry.register({
    name: "terminal_run",
    description:
      "在工作区执行一条命令并返回输出（非交互；默认超时 120s；采集上限 2MB，回给模型约 64KB 头尾）。" +
      "默认 profile=lsh：**命令字符串原样交给真 bash 执行**（探测到 Git Bash 时），所以引号嵌套、" +
      "反斜杠转义、heredoc、进程替换、数组、$'...' 等全部是 bash 语义；没装 bash 的机器自动回落到" +
      "内置解释器（同样支持管道/重定向/命令替换/算术/if·for·while/函数/后台，并自带 coreutils）。" +
      "命令不会被转义改写或被额外加引号 —— 写什么就执行什么。" +
      "可用参数：timeoutMs（1000..120000，默认 120000）、cwd（相对会话工作目录，越界会被拒绝）、" +
      "profile。Windows 上 lsh 由真 bash 执行：bash 的 /tmp 指向 %TEMP%，原生程序的 /tmp 不会被自动改写，" +
      "跨边界请用 $TEMP 或 cygpath -w；无 TTY 时 vim/less/top 等交互程序返回 rc=126 并提示，需用 command 显式启动。" +
      "只有真正不可逆/系统级的操作（rm -rf /、mkfs、format、shutdown、reg delete、curl|bash 等）会被拦截；" +
      "pip install / npm i -g 这类全局安装已放行。" +
      "lsh 的真 bash 是会话常驻的：export 的变量、函数、alias、cd 在后续 terminal_run 调用中保留（超时会杀掉并重建，届时状态重置）。" +
      "需要专有工具链或 REPL 时再显式指定 profile 为 cmd/powershell/gitbash/python/node/cpp。",
    permissions: { terminal: true },
    schema: TerminalToolSchema,
    execute: async (ctx: ToolContext): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as Partial<TerminalToolParams> & { command?: unknown };
      const command = typeof params.command === "string" ? params.command : "";
      if (!command.trim()) return { ok: false, content: "[错误] 缺少 command" };

      // ① 命令闸门：core 的危险规则 + 本次放行的「环境洁癖」类规则（全局安装）
      //    原来这里还有一次 classifyCommand 判定，但它内部就是 hardRuleCheck 的映射
      //    （block ⇔ blocked），因此闸门放行后它必然再拦一次 —— 两条判定必须用同一份口径。
      const gate = evaluateCommandGate(command);
      if (gate.blocked) return blockedResult(gate.reason);
      // ② 安全分类器不再单独判 block：它的 block 等价于 hardRuleCheck，已被 ① 覆盖
      //    （保留 readonly/confirm 语义的位置见 core/sensitiveSteps，本工具不依赖它）

      // ③ 配置档：未知/不可用都明确报错并给安装提示（绝不降级换解释器执行）
      const profileKey: TerminalProfileKey =
        typeof params.profile === "string" ? (params.profile as TerminalProfileKey) : defaultProfile();
      const profile = resolveProfile(profileKey);
      if (!profile) return { ok: false, content: `[错误] 未知终端配置档：${String(params.profile)}` };
      if (!profile.available) {
        return { ok: false, content: `[错误] 配置档「${profile.label}」不可用：${profile.detail ?? "未安装"}` };
      }

      // ④ cwd 限定会话工作根内：越界/不存在在 spawn 之前就拒绝
      let cwd: string;
      let root: string;
      try {
        root = workspaceRoot(ctx.sessionId) || process.cwd();
        cwd = resolveCwdWithin(root, typeof params.cwd === "string" ? params.cwd : undefined);
      } catch (err) {
        return { ok: false, content: `[错误] ${err instanceof Error ? err.message : String(err)}` };
      }

      const timeoutMs = clampTimeout(params.timeoutMs);
      /**
       * lsh + 真 bash：走会话常驻 shell。
       * 变量/函数/alias/cd 跨调用保留（S2-1），同一条命令里先定义后使用 alias 也不再丢（S3-4），
       * 同时仍由 bash 本体解析命令原文（转义/heredoc/进程替换保持真语义）。
       */
      if (profileKey === "lsh" && resolveLshRuntime().kind === "bash") {
        return runPersistentBash({
          sessionId: ctx.sessionId ?? "default",
          root,
          cwd,
          explicitCwd: typeof params.cwd === "string" && params.cwd.trim() !== "",
          command,
          timeoutMs,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      }

      const spec = profile.buildOneShot(command);
      if (!spec) {
        return { ok: false, content: `[错误] 配置档「${profile.label}」无法构造一次性执行命令（fail-closed）` };
      }
      // 回执里带上「谁在解析」：真 bash 还是内置兜底。Agent 与用户都能据此判断语义边界
      const runtimeTag = profileKey === "lsh" ? `，shell: ${resolveLshRuntime().kind === "bash" ? "bash" : "lsh"}` : "";
      return runOneShot({
        spec,
        cwd,
        timeoutMs,
        profileKey: profile.key,
        runtimeTag,
        signal: ctx.signal,
      });
    },
  });
}
