/**
 * lsh 的 shell 内建命令。
 *
 * 分两类：
 *   · **必须内建**的（改当前 shell 的状态，交给子进程等于没改）：cd / export / unset /
 *     set / shift / alias / unalias / exit / history；
 *   · **自带替代**的（PATH 里没有也能用）：ls / grep / sed / awk / find / xargs … 见 coreutils.ts。
 *
 * 上一版只有二十来个简陋实现，用户没装 Git Bash 时几乎什么都跑不动 —— 那不算「轻量」，
 * 算「缺斤少两」。这一版两类的边界都补齐了。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FILE_COMMANDS, TEXT_COMMANDS } from "./coreutils.js";
import { appendArray, arrayValues, assignArray, assignElement, evalArithmetic, isArrayName, setShellOption, shellOption } from "./expand.js";
import type { Builtin, BuiltinIo, BuiltinResult } from "./types.js";

const ok = (out = ""): BuiltinResult => ({ out, code: 0 });
const bad = (err: string, code = 1): BuiltinResult => ({ err, code });

/**
 * 数组元素与声明标记在 env 里是内部键（`a[1]`、`LSH_DECL:a:x`），
 * env / export / set 的输出必须把它们滤掉：bash 里 `a=(1 2)` 之后 `env` 看不到 `a[1]`。
 */
const isInternalKey = (key: string): boolean => /\[[^\]]*\]$/.test(key) || key.startsWith("LSH_");

/** 把 `name[sub]=value` 拆开；不是这种形状返回 null。 */
function parseElementAssignment(item: string): { name: string; subscript: string; value: string } | null {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\[([^\]]*)\]=(.*)$/s.exec(item);
  if (!match) return null;
  return { name: match[1]!, subscript: match[2]!, value: match[3]! };
}

/** `command -v` / `type` 共用的「这个名字是什么」查询：内建返回裸名，外部返回路径。 */
function describeName(name: string, io: BuiltinIo): string | null {
  if (SHELL_BUILTINS[name] || FILE_COMMANDS[name] || TEXT_COMMANDS[name]) return name;
  if (io.state.functions.has(name)) return name;
  if (io.state.aliases.has(name)) return "alias " + name + "='" + io.state.aliases.get(name) + "'";
  const found = findOnPathAll(name, io.state);
  return found.length > 0 ? found[0]! : null;
}

function resolvePath(p: string, io: BuiltinIo): string {
  const home = io.state.env.HOME ?? os.homedir();
  let expanded = p === "~" ? home : p.startsWith("~/") ? home + p.slice(1) : p;
  // Windows 上把 MSYS 风格 /d/xxx 换成 D:\xxx —— 用户从 Git Bash 过来时最常用的写法
  if (process.platform === "win32") {
    const drive = /^\/([A-Za-z])(\/|$)/.exec(expanded);
    if (drive) expanded = drive[1].toUpperCase() + ":\\" + expanded.slice(3);
  }
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(io.state.cwd, expanded);
}

/** 按 PATH 找可执行文件（导出给 exec 用）。 */
export function findOnPathAll(name: string, ctx: { env: Record<string, string>; cwd: string }): string[] {
  if (name.includes("/") || name.includes("\\")) {
    const full = path.isAbsolute(name) ? name : path.resolve(ctx.cwd, name);
    return fs.existsSync(full) ? [full] : [];
  }
  const pathValue = ctx.env.PATH ?? ctx.env.Path ?? "";
  const exts = process.platform === "win32" ? (ctx.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const found: string[] = [];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      for (const candidate of [path.join(dir, name + ext.toLowerCase()), path.join(dir, name + ext.toUpperCase())]) {
        if (fs.existsSync(candidate) && !found.includes(candidate)) found.push(candidate);
      }
    }
  }
  return found;
}

/** printf 的格式处理（%s %d %f %% 与 \\n \\t 转义）。 */
function formatPrintf(format: string, args: string[]): string {
  let argIndex = 0;
  const decoded = format.replace(/\\(n|t|r|\\|0|a|b|f|v)/g, (_m, code: string) => {
    const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v" };
    return map[code] ?? code;
  });
  return decoded.replace(/%(-?\d*)(?:\.(\d+))?([sdifxX%])/g, (_match, width: string, precision: string, kind: string) => {
    if (kind === "%") return "%";
    const value = args[argIndex++] ?? "";
    let rendered: string;
    if (kind === "d" || kind === "i") rendered = String(Math.trunc(Number(value) || 0));
    else if (kind === "f") rendered = (Number(value) || 0).toFixed(precision === undefined ? 6 : Number(precision));
    else if (kind === "x") rendered = (Math.trunc(Number(value) || 0) >>> 0).toString(16);
    else if (kind === "X") rendered = (Math.trunc(Number(value) || 0) >>> 0).toString(16).toUpperCase();
    else rendered = precision === undefined ? value : value.slice(0, Number(precision));
    const widthNumber = Number(width) || 0;
    if (!widthNumber) return rendered;
    return widthNumber > 0 ? rendered.padStart(widthNumber) : rendered.padEnd(-widthNumber);
  });
}

/** test / [ 的求值。 */
function evaluateTest(args: string[], io: BuiltinIo): boolean {
  const list = [...args];
  const unary = (op: string, value: string): boolean => {
    const full = resolvePath(value, io);
    switch (op) {
      case "-e":
        return fs.existsSync(full);
      case "-f":
        try {
          return fs.statSync(full).isFile();
        } catch {
          return false;
        }
      case "-d":
        try {
          return fs.statSync(full).isDirectory();
        } catch {
          return false;
        }
      case "-s":
        try {
          return fs.statSync(full).size > 0;
        } catch {
          return false;
        }
      case "-r":
      case "-w":
        return fs.existsSync(full);
      case "-x":
        return findOnPathAll(value, io.state).length > 0 || fs.existsSync(full);
      case "-z":
        return value.length === 0;
      case "-n":
        return value.length > 0;
      default:
        return Boolean(value);
    }
  };
  const binary = (left: string, op: string, right: string): boolean => {
    switch (op) {
      case "=":
      case "==":
        return left === right;
      case "!=":
        return left !== right;
      case "-eq":
        return Number(left) === Number(right);
      case "-ne":
        return Number(left) !== Number(right);
      case "-lt":
        return Number(left) < Number(right);
      case "-le":
        return Number(left) <= Number(right);
      case "-gt":
        return Number(left) > Number(right);
      case "-ge":
        return Number(left) >= Number(right);
      default:
        return false;
    }
  };
  const parseNot = (): boolean => {
    if (list[0] === "!") {
      list.shift();
      return !parseNot();
    }
    if (list[0] === "(") {
      list.shift();
      const value = parseOr();
      if ((list[0] as string | undefined) === ")") list.shift();
      return value;
    }
    const first = list.shift() ?? "";
    if (["-e", "-f", "-d", "-s", "-r", "-w", "-x", "-z", "-n"].includes(first)) {
      return unary(first, list.shift() ?? "");
    }
    if (list.length >= 2 && /^(=|==|!=|-eq|-ne|-lt|-le|-gt|-ge)$/.test(list[0])) {
      const op = list.shift() as string;
      return binary(first, op, list.shift() ?? "");
    }
    return first.length > 0;
  };
  const parseAnd = (): boolean => {
    let value = parseNot();
    while (list[0] === "-a" || list[0] === "&&") {
      list.shift();
      value = parseNot() && value;
    }
    return value;
  };
  const parseOr = (): boolean => {
    let value = parseAnd();
    while (list[0] === "-o" || list[0] === "||") {
      list.shift();
      value = parseAnd() || value;
    }
    return value;
  };
  return parseOr();
}

export const SHELL_BUILTINS: Record<string, Builtin> = {
  ":": () => ok(),
  true: () => ok(),
  false: () => bad("", 1),
  pwd: (_args, io) => ok(io.state.cwd + "\n"),
  cd: (args, io) => {
    // cd - 回到上一个目录（并把它打印出来，与 bash 一致）
    if (args[0] === "-") {
      const previous = io.state.env.OLDPWD;
      if (!previous) return bad("cd: OLDPWD 未设置\n");
      io.state.env.OLDPWD = io.state.cwd;
      io.state.cwd = previous;
      io.state.env.PWD = previous;
      return ok(previous + "\n");
    }
    const target = resolvePath(args[0] ?? io.state.env.HOME ?? os.homedir(), io);
    try {
      if (!fs.statSync(target).isDirectory()) return bad("cd: 不是目录：" + (args[0] ?? target) + "\n");
    } catch {
      return bad("cd: 目录不存在：" + (args[0] ?? target) + "\n");
    }
    io.state.env.OLDPWD = io.state.cwd;
    io.state.cwd = target;
    io.state.env.PWD = target;
    return ok();
  },
  echo: (args) => {
    let newline = true;
    let interpret = false;
    const rest = [...args];
    while (rest[0] && /^-[neE]+$/.test(rest[0])) {
      const flag = rest.shift() as string;
      if (flag.includes("n")) newline = false;
      if (flag.includes("e")) interpret = true;
    }
    let text = rest.join(" ");
    if (interpret) {
      text = text.replace(/\\(n|t|r|\\|0|a|b|f|v)/g, (_m, code: string) => {
        const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v" };
        return map[code] ?? code;
      });
    }
    return ok(text + (newline ? "\n" : ""));
  },
  printf: (args) => {
    if (args.length === 0) return bad("printf: 需要格式\n", 2);
    return ok(formatPrintf(args[0], args.slice(1)));
  },
  export: (args, io) => {
    if (args.length === 0) {
      return ok(
        Object.entries(io.state.env)
          .filter(([key]) => !isInternalKey(key))
          .map(([key, value]) => "declare -x " + key + "=" + value)
          .join("\n") + "\n",
      );
    }
    for (const item of args) {
      const element = parseElementAssignment(item);
      if (element) {
        assignElement(io.state.env, element.name, element.subscript, element.value);
        continue;
      }
      const eq = item.indexOf("=");
      if (eq < 0) continue;
      io.state.env[item.slice(0, eq)] = item.slice(eq + 1);
    }
    return ok();
  },
  unset: (args, io) => {
    for (const name of args) {
      const bracket = /^([A-Za-z_][A-Za-z0-9_]*)\[([^\]]*)\]$/.exec(name);
      if (bracket) {
        // unset 'a[1]'：只删这一个元素
        delete io.state.env[bracket[1] + "[" + bracket[2] + "]"];
        continue;
      }
      delete io.state.env[name];
      // unset a：整个数组一起消失（元素键与声明标记都要清）
      const prefix = name + "[";
      for (const key of Object.keys(io.state.env)) {
        if (key.startsWith(prefix) && key.endsWith("]")) delete io.state.env[key];
        if (key === "LSH_DECL:a:" + name || key === "LSH_DECL:A:" + name) delete io.state.env[key];
      }
    }
    return ok();
  },
  /**
   * local：函数内变量。
   *
   * 语义就是「离开函数时把旧值放回去」，所以用栈记录 (名字, 旧值)；
   * 没有旧值（此前不存在）时恢复成删除。函数返回时由 exec.runSimple 统一弹栈，
   * 嵌套函数与同名变量多次 local 都能正确还原。
   */
  local: (args, io) => {
    for (const item of args) {
      const eq = item.indexOf("=");
      const name = eq < 0 ? item : item.slice(0, eq);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      io.state.locals.push({ name, previous: io.state.env[name] });
      io.state.env[name] = eq < 0 ? io.state.env[name] ?? "" : item.slice(eq + 1);
    }
    return ok();
  },
  /** readonly：语法与 export 同形；lsh 不做写保护（不改变任何行为，避免脚本直接失败）。 */
  readonly: (args, io) => {
    for (const item of args) {
      const eq = item.indexOf("=");
      if (eq < 0) continue;
      io.state.env[item.slice(0, eq)] = item.slice(eq + 1);
    }
    return ok();
  },
  /**
   * set：选项与位置参数。
   *
   * `-u`（nounset）与 `-o pipefail` 不是本内建的私有状态：前者要在展开阶段读，
   * 后者要在 exec 的管道收尾时读。两者都写进 env 的保留键（见 expand.setShellOption），
   * 这样随 {...env} 一起进入子 shell，语义与 bash 的「选项继承」一致。
   */
  set: (args, io) => {
    if (args.length === 0) {
      return ok(
        Object.entries(io.state.env)
          .filter(([key]) => !isInternalKey(key))
          .map(([key, value]) => key + "='" + value + "'")
          .join("\n") + "\n",
      );
    }
    const dashIndex = args.indexOf("--");
    if (dashIndex >= 0) {
      io.state.positional = args.slice(dashIndex + 1);
      return ok();
    }
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index]!;
      if (arg === "-o" || arg === "+o") {
        const name = args[index + 1];
        index += 1;
        if (name === "pipefail") setShellOption(io.state.env, "pipefail", arg === "-o");
        else if (name === "errexit") io.state.errexit = arg === "-o";
        else if (name === "xtrace") io.state.xtrace = arg === "-o";
        else if (name === "nounset") setShellOption(io.state.env, "nounset", arg === "-o");
        continue;
      }
      // 合并短选项：`set -eu` = `set -e; set -u`
      if (/^[-+][a-zA-Z]+$/.test(arg)) {
        const on = arg.startsWith("-");
        for (const flag of arg.slice(1)) {
          if (flag === "e") io.state.errexit = on;
          else if (flag === "x") io.state.xtrace = on;
          else if (flag === "u") setShellOption(io.state.env, "nounset", on);
        }
      }
    }
    return ok();
  },
  shift: (args, io) => {
    const count = Number(args[0] ?? 1) || 1;
    io.state.positional = io.state.positional.slice(count);
    return ok();
  },
  alias: (args, io) => {
    if (args.length === 0) {
      return ok([...io.state.aliases.entries()].map(([name, value]) => "alias " + name + "='" + value + "'").join("\n") + "\n");
    }
    for (const item of args) {
      const eq = item.indexOf("=");
      if (eq < 0) continue;
      io.state.aliases.set(item.slice(0, eq), item.slice(eq + 1).replace(/^['"]|['"]$/g, ""));
    }
    return ok();
  },
  unalias: (args, io) => {
    for (const name of args) io.state.aliases.delete(name);
    return ok();
  },
  type: (args, io) => {
    const lines: string[] = [];
    let code = 0;
    for (const name of args) {
      if (SHELL_BUILTINS[name] || FILE_COMMANDS[name] || TEXT_COMMANDS[name]) lines.push(name + " 是 shell 内建");
      else if (io.state.functions.has(name)) lines.push(name + " 是函数");
      else if (io.state.aliases.has(name)) lines.push(name + " 是别名 -> " + io.state.aliases.get(name));
      else {
        const found = findOnPathAll(name, io.state);
        if (found.length) lines.push(name + " 是 " + found[0]);
        else {
          lines.push(name + ": 未找到");
          code = 1;
        }
      }
    }
    return { out: lines.join("\n") + "\n", code };
  },
  which: (args, io) => {
    const lines: string[] = [];
    let code = 0;
    for (const name of args) {
      if (SHELL_BUILTINS[name] || FILE_COMMANDS[name] || TEXT_COMMANDS[name]) {
        lines.push(name + ": lsh 内建");
        continue;
      }
      const found = findOnPathAll(name, io.state);
      if (found.length) lines.push(found[0]);
      else {
        lines.push(name + ": 未找到");
        code = 1;
      }
    }
    return { out: lines.join("\n") + "\n", code };
  },
  test: (args, io) => ({ code: evaluateTest(args, io) ? 0 : 1 }),
  "[": (args, io) => {
    const body = args[args.length - 1] === "]" ? args.slice(0, -1) : args;
    return { code: evaluateTest(body, io) ? 0 : 1 };
  },
  history: (_args, io) => {
    const lines = (io.state.env.LSH_HISTORY ?? "").split("\n").filter(Boolean);
    return ok(lines.map((line, index) => String(index + 1).padStart(4) + "  " + line).join("\n") + (lines.length ? "\n" : ""));
  },
  /**
   * env：打印当前环境变量（过滤内部保留键）。
   *
   * 为什么单独实现而不是直接返回 `ok()`：`env | grep -q '='` 这类判存在写法要求
   * 输出真的跑到下游；但内建若直接写 io.out 而绕过 result.out，管道里会丢内容。
   * 这里统一走 result.out（exec 负责落点：管道 / 文件 / fd 复制）。
   */
  env: (args, io) => {
    // `env` 带参数时是「临时改变量执行命令」；只做无参形态（打印），
    // 有参数就交给 exec 层按外部命令处理会更好，但内建已在此，返回明确提示即可。
    if (args.length > 0) return { code: 0, out: "", err: "env: 带参数的形态请用 `VAR=1 cmd`\n" };
    return ok(
      Object.entries(io.state.env)
        .filter(([key]) => !isInternalKey(key))
        .map(([key, value]) => key + "=" + value)
        .join("\n") + "\n",
    );
  },
  sleep: async (args) => {
    const seconds = Math.min(Number(args[0] ?? 0) || 0, 600);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    return ok();
  },
  /**
   * date：支持 `+FORMAT`。
   *
   * 旧实现只认 `+%s` 与 `+%Y-%m-%d` 两个字面量，`date +%Y` 会掉进 `now.toString()`
   * 打印整串带中文的日期——`date +%Y | grep -qE '^[0-9]{4}$'` 因此永远失败。
   * 脚本里 `%Y%m%d` 拼文件名、`%H:%M` 打时间戳都很常见，必须支持一组常用占位符。
   */
  date: (args) => {
    const now = new Date();
    const format = args.find((arg) => arg.startsWith("+"));
    if (!format) return ok(now.toString() + "\n");
    const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
    const map: Record<string, string> = {
      Y: String(now.getFullYear()),
      y: pad(now.getFullYear() % 100),
      m: pad(now.getMonth() + 1),
      d: pad(now.getDate()),
      H: pad(now.getHours()),
      M: pad(now.getMinutes()),
      S: pad(now.getSeconds()),
      j: pad(Math.floor((now.getTime() - new Date(now.getFullYear(), 0, 0).getTime()) / 86400000), 3),
      s: String(Math.floor(now.getTime() / 1000)),
      F: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
      T: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
      "%": "%",
    };
    const text = format
      .slice(1)
      .replace(/%([A-Za-z%])/g, (_match, key: string) => map[key] ?? `%${key}`);
    return ok(text + "\n");
  },
  /**
   * let：每个参数是一条算术表达式，最后一条的值决定退出码。
   *
   * 必须内建：`let a=2+3` 要写回当前 shell 的变量。
   */
  let: (args, io) => {
    let value = 0;
    for (const item of args) {
      value = evalArithmetic(item, { cwd: io.state.cwd, env: io.state.env, lastCode: io.state.lastCode, pid: process.pid, positional: io.state.positional });
    }
    return { code: value !== 0 ? 0 : 1 };
  },
  clear: () => ok("\x1b[2J\x1b[H"),
  jobs: (_args, io) => {
    if (io.io.jobs.length === 0) return ok();
    return ok(io.io.jobs.map((job) => "[" + job.id + "] " + (job.done ? "已完成(" + job.code + ")" : "运行中") + "  " + job.command).join("\n") + "\n");
  },
  /**
   * wait：等后台作业结束。
   *
   * 必须**不打印任何东西**（bash 的 wait 只在 `wait %1` 这种形式上回显作业，不带参数时静默）：
   * 上一版把作业表直接打到 stdout，于是 `sleep 0.1 & wait; echo waited` 多出「1 运行中」，
   * `special-bang` 的多余行也是它。
   *
   * 作业的完成由 exec 在后台 promise 里回填（job.done），这里轮询等它 ——
   * Builtin 允许返回 Promise，await setTimeout 会让出事件循环，后台任务才有机会完成。
   */
  wait: async (args, io) => {
    const picked = args.length > 0 ? io.io.jobs.filter((job) => args.some((arg) => String(job.id) === arg.replace("%", ""))) : io.io.jobs;
    if (picked.length === 0) return ok();
    const deadline = Date.now() + 60_000;
    while (picked.some((job) => !job.done) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // 退出码 = 最后一个作业的状态（bash 的 wait 无参数时返回 0）
    const last = picked[picked.length - 1]!;
    return { code: args.length > 0 ? last.code : 0 };
  },
  kill: (args, io) => {
    for (const arg of args) {
      const job = io.io.jobs.find((candidate) => String(candidate.id) === arg.replace("%", ""));
      if (!job) continue;
      try {
        job.child?.kill();
        job.done = true;
      } catch {
        // 已退出
      }
    }
    return ok();
  },
  exit: (args, io) => {
    const code = Number(args[0] ?? io.state.lastCode) || 0;
    io.state.pendingExit = code;
    return { code };
  },
  /**
   * read：逐行读 stdin 到变量。
   *
   * 三个容易漏掉的语义：
   *   · 共享游标：`while read l` 必须每轮消费下一行，否则永远读到第一行（死循环）。
   *     游标由 exec 在循环/管道上建立，这里只推进 pos。
   *   · `-r`：不处理反斜杠续行。默认（无 -r）bash 会把 `\` + 换行吃掉继续读，
   *     脚本里 `read -r` 几乎是标配，两种都要对。
   *   · 最后一个变量吃掉剩余全部字段：`read a b rest` 时 rest 是「剩下的整行」，
   *     不是第二个字段。
   */
  read: (args, io) => {
    let raw = false;
    const names: string[] = [];
    for (const arg of args) {
      if (arg === "-r") {
        raw = true;
        continue;
      }
      if (arg.startsWith("-")) continue;
      names.push(arg);
    }
    let line: string | undefined;
    if (io.stdinCursor) {
      const cursor = io.stdinCursor;
      if (cursor.pos < cursor.lines.length) {
        line = cursor.lines[cursor.pos]!;
        cursor.pos += 1;
      }
    } else {
      // 没有游标：把整段 stdin 当一行读（旧行为），保留给一次性 `echo x | read v`
      line = io.stdin.length > 0 ? io.stdin.split(/\n/)[0]! : undefined;
    }
    if (line === undefined) {
      // 读完了：变量置空并返回非 0，`while read` 靠这个退出
      for (const name of names) io.state.env[name] = "";
      return { code: 1 };
    }
    if (!raw) {
      // 反斜杠续行：行尾的 \ 表示「下一行接着算」
      while (line.endsWith("\\") && io.stdinCursor && io.stdinCursor.pos < io.stdinCursor.lines.length) {
        line = line.slice(0, -1) + io.stdinCursor.lines[io.stdinCursor.pos]!;
        io.stdinCursor.pos += 1;
      }
      line = line.replace(/\\(.)/g, "$1");
    }
    const fields = line.trim().split(/\s+/).filter((field) => field.length > 0);
    if (names.length === 0) {
      io.state.env.REPLY = raw ? line : line.trim();
    } else {
      names.forEach((name, index) => {
        // 最后一个变量吃掉剩余全部（含中间的空白分隔）
        if (index === names.length - 1) {
          const rest = fields.slice(index).join(" ");
          io.state.env[name] = rest;
          return;
        }
        io.state.env[name] = fields[index] ?? "";
      });
    }
    return { code: 0 };
  },
  help: () =>
    ok(
      [
        "Loopsoar Shell（lsh）—— 内置 bash 子集，不需要 Git Bash / WSL",
        "",
        "语法：管道 |   连接 && || ; &   重定向 > >> 2> 2>&1 &> < << <<<",
        "展开：变量 $VAR、参数兜底、命令替换、算术、花括号、波浪号、通配符 * ? **",
        "      数组 a=(x y) ${a[0]} ${a[@]} ${#a[@]}、${x^^} ${x,,}、${PIPESTATUS[@]}",
        "内建：cd pwd echo printf read export unset set shift alias unalias type which test [ exit",
        "      jobs wait kill history env sleep date clear help declare command hash umask",
        "      getopts trap times let local readonly",
        "自带：ls cat cp mv rm mkdir rmdir touch head tail wc grep sed awk find xargs sort uniq cut",
        "      tr seq tee basename dirname realpath stat nl tac rev mktemp",
        "其他命令按 PATH 查找后直接执行（.exe / .cmd / .bat 都认）。",
        "",
      ].join("\n"),
    ),

  /**
   * declare：变量/数组声明。
   *
   * 支持 `declare x=1`、`declare -a a=(x y)`、`declare -A m`（关联数组）、
   * `declare -p`（回显）。`-A` 只是打一个标记键：后续 `m[k]=v` 的存储形状相同，
   * 区别在 `${!m[@]}` 取键、`${#m[@]}` 计数时要按关联数组处理。
   */
  declare: (args, io) => {
    const flags = args.filter((arg) => /^-[aApx]+$/.test(arg)).join("");
    const items = args.filter((arg) => !arg.startsWith("-"));
    const assoc = flags.includes("A");
    const indexed = flags.includes("a");
    if (flags.includes("p")) {
      const lines = items.map((name) => "declare -- " + name + "=\"" + (io.state.env[name] ?? "") + "\"");
      return ok(lines.join("\n") + (lines.length ? "\n" : ""));
    }
    for (const item of items) {
      const element = parseElementAssignment(item);
      if (element) {
        assignElement(io.state.env, element.name, element.subscript, element.value);
        continue;
      }
      const eq = item.indexOf("=");
      if (eq < 0) {
        // 裸名字：只做声明（数组标记），不凭空造一个空变量
        if (assoc) io.state.env["LSH_DECL:A:" + item] = "1";
        else if (indexed) io.state.env["LSH_DECL:a:" + item] = "1";
        continue;
      }
      const name = item.slice(0, eq);
      const value = item.slice(eq + 1);
      io.state.env[name] = value;
      if (assoc) io.state.env["LSH_DECL:A:" + name] = "1";
      else if (indexed) io.state.env["LSH_DECL:a:" + name] = "1";
    }
    return ok();
  },

  /**
   * command：`-v` 查名字，其余参数当普通命令执行。
   *
   * 真正的执行由 exec 负责（exec 先把 `command` 前缀剥掉再分发）；
   * `-v` 必须在这里实现：它只查不跑，是脚本里判断命令是否存在的最常见写法。
   */
  command: (args, io) => {
    if (args[0] !== "-v" && args[0] !== "-V") return ok();
    const lines: string[] = [];
    let code = 0;
    for (const name of args.slice(1)) {
      const hit = describeName(name, io);
      if (hit) lines.push(hit);
      else code = 1;
    }
    return { out: lines.join("\n") + (lines.length ? "\n" : ""), code };
  },

  /** hash：命令位置缓存。lsh 不缓存，但必须存在且能列出来（脚本里 `hash -r` 很常见）。 */
  hash: (args, io) => {
    if (args.includes("-r")) return ok();
    const names = args.filter((arg) => !arg.startsWith("-"));
    if (names.length === 0) {
      const known = [...io.state.aliases.keys()].length;
      return ok(known === 0 ? "hash: hash table empty\n" : "");
    }
    const lines: string[] = [];
    for (const name of names) {
      const found = findOnPathAll(name, io.state);
      if (found.length === 0) return bad("hash: " + name + ": 未找到\n");
      lines.push(found[0]!);
    }
    return ok(lines.map((line) => "  0\t" + line).join("\n") + (lines.length ? "\n" : ""));
  },

  /** umask：Windows 上没有真正的权限掩码，按 POSIX 默认的 0022 报告（可读可写，其余只读）。 */
  umask: (args) => {
    if (args.length === 0) return ok("0022\n");
    // 设置掩码：Windows 文件系统不遵守，但脚本里的 `umask 077` 不该报错
    return ok();
  },

  /**
   * getopts：选项解析。
   *
   * 状态必须跨调用保存：`while getopts ab o` 每轮推进一次 OPTIND，
   * 存进 env（OPTIND / OPTARG）而不是内建闭包里，因为循环体是另一个命令上下文。
   */
  getopts: (args, io) => {
    const spec = args[0] ?? "";
    const target = args[1] ?? "OPTARG";
    const positional = io.state.positional;
    let optind = Number(io.state.env.OPTIND ?? 1);
    if (optind < 1) optind = 1;
    if (optind > positional.length) {
      io.state.env.OPTIND = String(optind);
      return { code: 1 };
    }
    const current = positional[optind - 1] ?? "";
    if (!current.startsWith("-") || current === "-" || current === "--") {
      io.state.env.OPTIND = String(optind + 1);
      return { code: 1 };
    }
    const flag = current[1] ?? "";
    const index = spec.indexOf(flag);
    if (index < 0 || flag === ":") {
      io.state.env.OPTIND = String(optind + 1);
      io.state.env[target] = "?";
      return { code: 0 };
    }
    if (spec[index + 1] === ":") {
      // 带参数的选项：-o VALUE 或 -oVALUE
      if (current.length > 2) io.state.env.OPTARG = current.slice(2);
      else io.state.env.OPTARG = positional[optind] ?? "";
      if (current.length > 2) io.state.env.OPTIND = String(optind + 1);
      else io.state.env.OPTIND = String(optind + 2);
    } else {
      io.state.env.OPTIND = String(optind + 1);
      delete io.state.env.OPTARG;
    }
    io.state.env[target] = flag;
    return { code: 0 };
  },

  /**
   * trap：信号与 EXIT 钩子。
   *
   * 只实现 EXIT（退出前执行一次）与 `trap - SIG`（清除）：
   * 真正的信号投递要 exec 层的进程生命周期配合，那部分见报告里的协作清单。
   * EXIT 钩子存在 env 里，由 session 在收尾时执行。
   */
  trap: (args, io) => {
    const action = args[0] ?? "";
    const signals = args.slice(1);
    if (signals.length === 0) {
      const lines = Object.entries(io.state.env)
        .filter(([key]) => key.startsWith("LSH_TRAP:"))
        .map(([key, value]) => "trap -- '" + value + "' " + key.slice("LSH_TRAP:".length));
      return ok(lines.join("\n") + (lines.length ? "\n" : ""));
    }
    for (const signal of signals) {
      if (action === "-" || action === "") delete io.state.env["LSH_TRAP:" + signal.toUpperCase()];
      else io.state.env["LSH_TRAP:" + signal.toUpperCase()] = action;
    }
    return ok();
  },

  /** times：进程 CPU 时间。Node 有 process.cpuUsage()，格式对齐 bash 的两行。 */
  times: () => {
    const usage = process.cpuUsage();
    const format = (micros: number): string => {
      const total = micros / 1_000_000;
      const minutes = Math.floor(total / 60);
      const seconds = total - minutes * 60;
      return minutes + "m" + seconds.toFixed(3) + "s";
    };
    return ok(format(usage.user) + " " + format(usage.system) + "\n" + format(usage.user) + " " + format(usage.system) + "\n");
  },
};

/** 全部内建（shell + 自带工具）。exec 只认这一张表。 */
export const BUILTINS: Record<string, Builtin> = {
  ...SHELL_BUILTINS,
  ...FILE_COMMANDS,
  ...TEXT_COMMANDS,
};
