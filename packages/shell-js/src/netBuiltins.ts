/**
 * 网络与运行时内建：curl / wget / node / npm / find / du / date。
 *
 * 为什么这些必须做进 shell：
 *   · Android 的 /system/bin/curl 是给系统组件编的，在应用进程里加载会因为 linker
 *     找不到 EVP_MD_CTX_create 这类符号直接失败——用户看到的就是 CANNOT LINK EXECUTABLE；
 *   · Android 上没有 node/npm，而本应用本身就是 nodejs-mobile 进程，process.execPath 就是 node；
 *   · find/du/date 在 toybox 里被厂商裁得七零八落，自己实现反而稳定。
 *
 * 全部零外部依赖：网络用内置 fetch，运行时复用 execPath，文件用 node:fs。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { BuiltinContext, BuiltinResult } from "./builtins.js";

const ok = (out = ""): BuiltinResult => ({ code: 0, stdout: out, stderr: "" });
const fail = (message: string, code = 1): BuiltinResult => ({ code, stdout: "", stderr: message + "\n" });

/** 路径解析：必须在工作区根内（与 builtins.resolvePath 同语义，这里避免循环引用）。 */
function resolvePath(cwd: string, rootDir: string, raw: string): { ok: true; abs: string } | { ok: false; reason: string } {
  const target = path.resolve(cwd, raw);
  const root = path.resolve(rootDir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return { ok: false, reason: "路径越界：只能访问工作区内的文件（" + raw + "）" };
  }
  return { ok: true, abs: target };
}

/** 同步 spawn 并收集输出（node/npm 需要真实子进程）。 */
function spawnCapture(ctx: BuiltinContext, file: string, args: string[]): BuiltinResult {
  const result = spawnSync(file, args, {
    cwd: ctx.cwd,
    env: { ...process.env, ...ctx.env } as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    const name = file.split(/[\\/]/).pop() ?? "command";
    return fail(name + ": " + result.error.message, 126);
  }
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * curl：用 Node 的 fetch 实现，不依赖系统 curl。
 * 覆盖安装脚本的常用开关：-s -S -L -f -o FILE -X METHOD -H -d -I --max-time。
 */
export async function builtinCurl(ctx: BuiltinContext, args: string[]): Promise<BuiltinResult> {
  let silent = false;
  let showErrors = false;
  let failOnHttpError = false;
  let outputFile = "";
  let method = "";
  let headOnly = false;
  let maxTimeMs = 60000;
  const headers: Record<string, string> = {};
  let body: string | undefined;
  const urls: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-s" || arg === "--silent") silent = true;
    else if (arg === "-S" || arg === "--show-error") showErrors = true;
    else if (arg === "-f" || arg === "--fail") failOnHttpError = true;
    else if (arg === "-L" || arg === "--location") continue;
    else if (arg === "-I" || arg === "--head") headOnly = true;
    else if (arg === "-o" || arg === "--output") outputFile = args[++i] ?? "";
    else if (arg === "-X" || arg === "--request") method = (args[++i] ?? "").toUpperCase();
    else if (arg === "-H" || arg === "--header") {
      const raw = args[++i] ?? "";
      const at = raw.indexOf(":");
      if (at > 0) headers[raw.slice(0, at).trim()] = raw.slice(at + 1).trim();
    } else if (arg === "-d" || arg === "--data" || arg === "--data-raw" || arg === "--data-binary") {
      body = args[++i] ?? "";
    } else if (arg === "--max-time") {
      const seconds = Number(args[++i] ?? "");
      if (Number.isFinite(seconds) && seconds > 0) maxTimeMs = Math.round(seconds * 1000);
    } else if (arg.startsWith("-")) {
      return fail("curl: 不支持的选项 " + arg + "（内建覆盖 -sSfL -o -X -H -d -I --max-time）", 2);
    } else urls.push(arg);
  }

  if (urls.length === 0) {
    return fail("curl: 缺少 URL\n用法: curl [-sSfL] [-o FILE] [-X METHOD] [-H K:V] [-d DATA] URL", 2);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), maxTimeMs);
  let out = "";
  let errText = "";
  let code = 0;
  try {
    for (const url of urls) {
      const response = await fetch(url, {
        method: method || (body !== undefined ? "POST" : headOnly ? "HEAD" : "GET"),
        ...(body !== undefined ? { body } : {}),
        headers,
        redirect: "follow",
        signal: controller.signal,
      });
      if (failOnHttpError && !response.ok) {
        errText += "curl: (22) 服务端返回 " + response.status + "\n";
        code = 22;
        continue;
      }
      const text = headOnly
        ? [...response.headers.entries()].map(([k, v]) => k + ": " + v).join("\n") + "\n"
        : await response.text();
      if (outputFile) {
        const resolved = resolvePath(ctx.cwd, ctx.rootDir, outputFile);
        if (!resolved.ok) { errText += "curl: " + resolved.reason + "\n"; code = 23; continue; }
        fs.writeFileSync(resolved.abs, text);
      } else out += text;
    }
  } catch (error) {
    const aborted = controller.signal.aborted;
    if (aborted) errText += "curl: 超过 --max-time " + Math.round(maxTimeMs / 1000) + "s\n";
    else errText += "curl: " + (error instanceof Error ? error.message : String(error)) + "\n";
    code = aborted ? 28 : 7;
  } finally {
    clearTimeout(timer);
  }
  if (silent && !showErrors) errText = "";
  return { code, stdout: out, stderr: errText };
}

/** wget：curl 的薄封装（只认 -O / -q）。 */
export async function builtinWget(ctx: BuiltinContext, args: string[]): Promise<BuiltinResult> {
  const passthrough: string[] = ["-L"];
  const urls: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-O" || arg === "--output-document") passthrough.push("-o", args[++i] ?? "");
    else if (arg === "-q" || arg === "--quiet") passthrough.push("-s");
    else if (arg.startsWith("-")) continue;
    else urls.push(arg);
  }
  if (urls.length === 0) return fail("wget: 缺少 URL", 2);
  const result = await builtinCurl(ctx, [...passthrough, ...urls]);
  return { ...result, stderr: result.stderr.replace(/^curl: /gm, "wget: ") };
}

/** node：跑应用自带的 Node（process.execPath），不需要系统 node。 */
export function builtinNode(ctx: BuiltinContext, args: string[]): BuiltinResult {
  return spawnCapture(ctx, process.execPath, args);
}

/** npm/npx：转到 bundle 里的 npm-cli.js；没有就给出可执行的替代方案。 */
export function builtinNpm(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const dir = path.dirname(process.execPath);
  const candidates = [
    path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const cli = candidates.find((candidate) => {
    try { return fs.statSync(candidate).isFile(); } catch { return false; }
  });
  if (!cli) {
    return fail(
      "npm: 本机运行时不含 npm（nodejs-mobile 精简发行版）。\n" +
        "可以：用内建 node 跑脚本；或用内建 curl 下载单个文件。",
      127,
    );
  }
  return spawnCapture(ctx, process.execPath, [cli, ...args]);
}

/** find：按 -name / -type / -maxdepth 遍历。 */
export function builtinFind(ctx: BuiltinContext, args: string[]): BuiltinResult {
  let namePattern: RegExp | null = null;
  let typeFilter: "f" | "d" | null = null;
  let maxDepth = 12;
  const paths: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-name") namePattern = globToRegExp(args[++i] ?? "*");
    else if (arg === "-type") {
      const next = args[++i];
      if (next === "f" || next === "d") typeFilter = next;
    } else if (arg === "-maxdepth") maxDepth = Math.max(0, Number(args[++i] ?? "12") || 12);
    else if (!arg.startsWith("-")) paths.push(arg);
  }
  const start = resolvePath(ctx.cwd, ctx.rootDir, paths[0] ?? ".");
  if (!start.ok) return fail("find: " + start.reason, 1);

  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(ctx.cwd, abs) || ".";
      const isDir = entry.isDirectory();
      const typeOk = typeFilter === null || (typeFilter === "d" ? isDir : !isDir);
      const nameOk = namePattern === null || namePattern.test(entry.name);
      if (typeOk && nameOk) out.push(rel);
      if (isDir) walk(abs, depth + 1);
    }
  };
  walk(start.abs, 0);
  return out.length === 0 ? ok("") : ok(out.sort().join("\n") + "\n");
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^$[\]{}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp("^" + escaped + "$");
}

/** du：-h 人类可读。-s 语义（只给总计）在本实现里默认成立。 */
export function builtinDu(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const human = args.includes("-h");
  const targets = args.filter((arg) => !arg.startsWith("-"));
  if (targets.length === 0) targets.push(".");
  const out: string[] = [];
  for (const target of targets) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) return fail("du: " + resolved.reason, 1);
    let bytes = 0;
    const walk = (dir: string): void => {
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else { try { bytes += fs.statSync(abs).size; } catch { /* 跳过 */ } }
      }
    };
    try {
      if (fs.statSync(resolved.abs).isDirectory()) walk(resolved.abs);
      else bytes = fs.statSync(resolved.abs).size;
    } catch { /* 空 */ }
    out.push((human ? humanSize(bytes) : String(bytes)) + "\t" + target);
  }
  return ok(out.join("\n") + "\n");
}

function humanSize(bytes: number): string {
  const units = ["B", "K", "M", "G", "T"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return (unit === 0 ? String(value) : value.toFixed(1)) + units[unit];
}

/** date：本机时间（没有外部 date 可用）。 */
export function builtinDate(_ctx: BuiltinContext, args: string[]): BuiltinResult {
  const now = new Date();
  if (args.includes("-u")) return ok(now.toISOString().replace("T", " ").replace(/\..*/, " UTC") + "\n");
  const pad = (n: number): string => String(n).padStart(2, "0");
  return ok(
    now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) + " " +
      pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds()) + "\n",
  );
}
