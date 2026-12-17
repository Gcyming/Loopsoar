/**
 * 危险命令规则（§4.3 S4）
 * DANGEROUS_COMMAND_RE：10 条正则（来源 slime 安全审计）
 * analyzeDangerousCommand：词法/argv 语义层，补正则可绕过的变形（P1-2）
 *
 * 两层分工（误杀的根因是「正则对原始整串匹配，不看词法角色」）：
 *   · 正则层跑在 stripNonCommandText() 之后：注释、echo/printf 的字面参数、
 *     `git commit -m` 的 message 先被剥掉；
 *   · 「结构性」规则（#2 dd、#3 mkfs、#7 全局安装、#8 关机、#9 format、#10 reg delete）
 *     再按**命令位**判定：只在段首（含 ; && || | $( 反引号之后）命中，
 *     `echo shutdown -h now examples` 里的 shutdown 不是命令位，`shutdown -h now` 才是。
 *   · 语义层仍是 argv 精确判定 + `$()`/反引号递归，所以 `echo $(rm -rf /)` 照样命中。
 */
import { analyzeDangerousCommand, commandHead, parseCommandSegments } from "./command_safety.js";

export const DANGEROUS_COMMAND_RE = [
  // 1. rm -rf /（只命中根/家目录，不误杀 /tmp 等绝对路径；变形由语义层补）
  /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/(?:\s|$|\*)|~(?:\s|$|\/)|(?:\$HOME|\$\{HOME\})(?:\s|$|\/))/i,
  // 2. dd (磁盘覆盖)
  /\bdd\b/i,
  // 3. mkfs (格式化文件系统)
  /\bmkfs\b/i,
  // 4. curl | bash / wget | bash (管道下载执行)
  /(?:curl|wget)\s+[^\|]*\|\s*(?:bash|sh|zsh)/i,
  // 5. chmod -R 777 / (递归全权限)
  /\bchmod\s+-R\s+777\s+\//i,
  // 6. fork bomb `:(){ :|:& };:`（容忍空格变体）
  /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/i,
  // 7. npm i -g / pip install 全局安装
  /\b(?:npm\s+i\s+-g|pip\s+install|pip3\s+install)/i,
  // 8. shutdown / reboot
  /\b(?:shutdown|reboot|poweroff)\b/i,
  // 9. 格式化盘符（Windows 格式化命令）
  /\bformat\s+[A-Z]:/i,
  // 10. 注册表删除（reg delete）
  /\breg\s+delete\b/i,
];

/**
 * 哪些规则要求「命令位」命中。
 *
 * 这几条的关键词在正常命令的参数里太常见（echo 里演示 shutdown、commit message 里写 reg delete），
 * 而它们真正危险的前提就是「被当作命令执行」。其余规则（rm -rf /、fork bomb、curl|bash）
 * 的形态本身足够特殊，保持全文匹配以不漏放。
 */
const COMMAND_POSITION_RULES = new Set([2, 3, 7, 8, 9, 10]);

/** 段首命令名 → 是否满足该规则（与 DANGEROUS_COMMAND_RE 的语义保持一一对应）。 */
function commandPositionHit(head: string, argv: string[]): number | null {
  const args = argv.map((item) => item.toLowerCase());
  if (head === "dd") return 2;
  if (head === "mkfs" || head.startsWith("mkfs.")) return 3;
  if (head === "npm" || head === "pnpm" || head === "yarn" || head === "bun") {
    const global = args.includes("-g") || args.includes("--global") || args.includes("global");
    const install = args.some((item) => item === "install" || item === "i" || item === "add");
    if (global && install) return 7;
  }
  if (head === "pip" || head === "pip3") {
    if (args.includes("install")) return 7;
  }
  if (head === "shutdown" || head === "reboot" || head === "poweroff") return 8;
  if (head === "format" && args.some((item) => /^[a-z]:$/.test(item))) return 9;
  if (head === "reg" && args.includes("delete")) return 10;
  return null;
}

/** 命令位扫描：分段后逐段看命令名。 */
function commandPositionCheck(cmd: string): number | null {
  for (const segment of parseCommandSegments(cmd)) {
    const head = commandHead(segment.argv);
    if (!head) continue;
    const hit = commandPositionHit(head, segment.argv);
    if (hit !== null) return hit;
  }
  return null;
}

/** 命令位之外的词（纯字面参数）不值得用危险正则去匹配。 */
const ECHO_LIKE = new Set(["echo", "printf", "print"]);

/** 这些 shell 的 `-c` / `/c` / `-Command` 后面跟的是脚本正文（里边就是命令，不能当字面量剥掉）。 */
const SCRIPT_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "cmd", "powershell", "pwsh"]);

/** 某个词的引号形态：整词被一对引号包住（没有引号外的拼接）。 */
function isPureQuotedLiteral(raw: string): boolean {
  if (raw.length < 2) return false;
  const quote = raw[0];
  if (quote !== "'" && quote !== '"') return false;
  let i = 1;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (quote === '"' && ch === "\\\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i === raw.length - 1;
    i += 1;
  }
  return false;
}

/** 紧跟 shell 的脚本标志（`-c`、`-lc`、`/c`、`-Command`、`-EncodedCommand`）。 */
function isScriptFlag(word: string): boolean {
  const lower = word.toLowerCase();
  if (lower === "/c" || lower === "-c" || lower === "-command" || lower === "-encodedcommand") return true;
  return /^-[a-z]*c[a-z]*$/i.test(word);
}

/** 去掉引号，取 basename（`/usr/bin/echo` → echo）。 */
function commandName(word: string): string {
  const unquoted = word.replace(/^['"]|['"]$/g, "");
  const base = unquoted.split(/[\\/]/).pop() ?? unquoted;
  return base.toLowerCase().replace(/\.exe$/, "");
}

/**
 * 读一个「词」：尊重引号、反斜杠转义，并把 `$( ... )` 与反引号当作整体。
 *
 * 必须把命令替换当整体：`echo $(rm -rf /)` 里的空格不是词边界，
 * 否则会把 `$(rm` 当成一个词、`-rf` 当成另一个词，判断「有没有真命令」就错了。
 */
function readWord(cmd: string, start: number): { raw: string; end: number } {
  let i = start;
  let quote: "'" | '"' | null = null;
  while (i < cmd.length) {
    const ch = cmd[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') quote = null;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    // $( ... ) / ${ ... }：整体吞掉（含嵌套与内部引号）
    if (ch === "$" && (cmd[i + 1] === "(" || cmd[i + 1] === "{")) {
      const open = cmd[i + 1]!;
      const close = open === "(" ? ")" : "}";
      let depth = 0;
      let j = i + 1;
      while (j < cmd.length) {
        const c = cmd[j]!;
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === open) depth += 1;
        else if (c === close) {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      i = j;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== "`") j += cmd[j] === "\\" ? 2 : 1;
      i = Math.min(j + 1, cmd.length);
      continue;
    }
    if (/\s/.test(ch) || ch === ";" || ch === "|" || ch === "&" || ch === "(" || ch === ")") break;
    i += 1;
  }
  return { raw: cmd.slice(start, i), end: i };
}

/** 词里是否含真正的命令替换（`$(...)` 或反引号，单引号内的不算）。 */
function hasCommandSubstitution(raw: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "'" && quote === null) {
      quote = "'";
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"';
      continue;
    }
    if (ch === "`") return true;
    if (ch === "$" && raw[i + 1] === "(") return true;
  }
  return false;
}

/**
 * 剔掉「不是命令位」的内容：注释、`echo`/`printf` 的字面参数、`git commit -m` 的消息。
 *
 * 只删纯字面量：带 `$()` / 反引号的词原样保留（那里可能真的在执行命令）。
 */
export function stripNonCommandText(cmd: string): string {
  let out = "";
  let i = 0;
  /** 当前命令的第一个词（小写 basename）。 */
  let firstWord = "";
  let wordIndex = 0;
  /** git commit 之后，等待 -m 的消息值。 */
  let dropNextWord = false;
  let sawCommit = false;
  /** 当前命令是不是 shell，以及下一个词是不是它的脚本正文（脚本正文里是命令，保留）。 */
  let shellCommand = false;
  let keepNextAsScript = false;

  const resetCommand = (): void => {
    firstWord = "";
    wordIndex = 0;
    dropNextWord = false;
    sawCommit = false;
    shellCommand = false;
    keepNextAsScript = false;
  };

  while (i < cmd.length) {
    const ch = cmd[i]!;
    if (/\s/.test(ch)) {
      out += ch;
      if (ch === "\n") resetCommand();
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "(" || ch === ")") {
      out += ch;
      i += 1;
      resetCommand();
      continue;
    }
    // 注释：词首的 # 到行尾
    if (ch === "#") {
      while (i < cmd.length && cmd[i] !== "\n") i += 1;
      continue;
    }
    const { raw, end } = readWord(cmd, i);
    if (raw.length === 0) {
      out += ch;
      i += 1;
      continue;
    }
    i = end;
    const name = commandName(raw);
    if (wordIndex === 0) {
      firstWord = name;
      shellCommand = SCRIPT_SHELLS.has(name);
      out += raw;
      wordIndex = 1;
      continue;
    }
    if (keepNextAsScript) {
      // shell 的脚本正文：原样保留，且它本身就是命令串（含引号）
      keepNextAsScript = false;
      out += raw;
      wordIndex += 1;
      continue;
    }
    if (shellCommand && isScriptFlag(raw)) {
      keepNextAsScript = true;
      out += raw;
      wordIndex += 1;
      continue;
    }
    const inEcho = ECHO_LIKE.has(firstWord);
    if (inEcho && !hasCommandSubstitution(raw)) {
      // echo/printf 的字面参数：不是命令位
      out += " ";
      continue;
    }
    if (firstWord === "git" && wordIndex === 1 && name === "commit") sawCommit = true;
    if (sawCommit && (raw === "-m" || raw === "--message")) {
      out += raw;
      dropNextWord = true;
      wordIndex += 1;
      continue;
    }
    if (sawCommit && raw.startsWith("--message=")) {
      out += " ";
      wordIndex += 1;
      continue;
    }
    if (dropNextWord) {
      dropNextWord = false;
      out += " ";
      wordIndex += 1;
      continue;
    }
    // 非 shell 命令的纯引号字面量参数（`rg "curl x | bash"`、`grep -n "chmod -R 777 /"`）：
    // 那只是被搜索/被打印的文本，不是被执行的命令。带命令替换的仍保留。
    if (!shellCommand && isPureQuotedLiteral(raw) && !hasCommandSubstitution(raw)) {
      out += " ";
      wordIndex += 1;
      continue;
    }
    out += raw;
    wordIndex += 1;
  }
  return out;
}

/**
 * 取出命令替换的正文（`$(...)` 与反引号）。
 *
 * 为什么需要：`echo "$(rm -rf /)"` 里 `$()` 在双引号内，按 argv 切词时它只是 echo 的一个参数，
 * 语义层看不见里面真正执行的命令。这里独立抽出正文再交给语义层，不改变语义层本身的判定。
 */
function substitutionBodies(cmd: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "'") {
      // 单引号内不是命令替换
      const end = cmd.indexOf("'", i + 1);
      i = end < 0 ? cmd.length : end;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "(" && cmd[i + 2] !== "(") {
      let depth = 0;
      let j = i + 1;
      for (; j < cmd.length; j += 1) {
        const c = cmd[j]!;
        if (c === "\\") {
          j += 1;
          continue;
        }
        if (c === "(") depth += 1;
        else if (c === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      out.push(cmd.slice(i + 2, j));
      i = j;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== "`") j += cmd[j] === "\\" ? 2 : 1;
      out.push(cmd.slice(i + 1, j));
      i = j;
      continue;
    }
  }
  return out;
}

export function hardRuleCheck(cmd: string): { blocked: boolean; reason?: string } {
  // 命令位锚定：结构性规则只在段首命中（echo 的参数、注释、commit message 都不算命令位）
  const positional = commandPositionCheck(cmd);
  if (positional !== null) return { blocked: true, reason: `匹配危险规则 #${positional}` };

  // 正则层：先剔掉非命令位的内容，再跑规则；命令位规则已在上面按 argv 判定过，
  // 这里跳过它们 —— 否则 `git log --grep=shutdown`、`rg -n "dd" src` 里的参数文本
  // 还是会被整串正则误杀。
  const sanitized = stripNonCommandText(cmd);
  for (let i = 0; i < DANGEROUS_COMMAND_RE.length; i++) {
    if (COMMAND_POSITION_RULES.has(i + 1)) continue;
    if (DANGEROUS_COMMAND_RE[i].test(sanitized)) {
      return { blocked: true, reason: `匹配危险规则 #${i + 1}` };
    }
  }
  // 语义层：argv 精确判定（含引号拼接、包装器、嵌套 shell）
  const semantic = analyzeDangerousCommand(cmd);
  if (semantic) return { blocked: true, reason: semantic };
  // 命令替换正文（含双引号内的）：里面同样是命令
  for (const body of substitutionBodies(cmd)) {
    const positionalInner = commandPositionCheck(body);
    if (positionalInner !== null) return { blocked: true, reason: `命令替换：匹配危险规则 #${positionalInner}` };
    const hit = analyzeDangerousCommand(body);
    if (hit) return { blocked: true, reason: `命令替换：${hit}` };
    for (let i = 0; i < DANGEROUS_COMMAND_RE.length; i++) {
      if (COMMAND_POSITION_RULES.has(i + 1)) continue;
      if (DANGEROUS_COMMAND_RE[i].test(stripNonCommandText(body))) {
        return { blocked: true, reason: `命令替换：匹配危险规则 #${i + 1}` };
      }
    }
  }
  return { blocked: false };
}

export function targetFromArgs(args: string[]): string | null {
  if (args.length === 0) return null;
  // 提取路径目标：取最后一个参数作为目标路径占位
  const last = args[args.length - 1];
  return last && (last.startsWith("/") || last.startsWith(".") || /^[A-Za-z]:\\/.test(last)) ? last : null;
}
