/**
 * 扩展宿主（移动端）：扫描 → 拉起独立 worker 子进程 → 桥接工具。
 *
 * 与桌面的关系：**同一份 worker（extensionWorker.mjs）与同一套协议**
 * （core/extensionWorker 的 v2 行分隔 JSON），但裁掉了桌面独有的部分：
 *   · 市场/信任/撤销列表/签名校验（手机上没有安装渠道，只有本机目录）；
 *   · 贡献点（命令/主题/loop）：移动端 UI 没有对应的消费方，注册了也没人用；
 *   · 事件订阅（turn.start / tool.before）：宿主目前不发这些事件，声明了只会让人误解。
 * 保留的只有一条主线：**扩展能注册工具，工具走与本地工具完全相同的权限链**。
 *
 * 隔离边界与桌面一致：worker 只是"隔离"，不是"信任边界"——权限/确认/沙箱仍由宿主裁定。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { z } from "zod";
import type { ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import { resolveExtensionToolPermissions } from "loopsoar-core/extension";
import {
  extensionToolRegistryName,
  parseWorkerLine,
  type ParentToWorker,
} from "loopsoar-core/extensionWorker";

const MANIFEST_FILE = "loopsoar.extension.json";
const START_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 60_000;
const LOG_RING = 20;

export type ExtensionState = "idle" | "starting" | "ready" | "error";

export interface ExtensionView {
  id: string;
  name: string;
  version: string;
  description?: string;
  /** 声明的权限（manifest.permissions）。 */
  permissions: string[];
  enabled: boolean;
  state: ExtensionState;
  tools: string[];
  error?: string;
  log: string[];
  /** 没有 main：纯声明式扩展，不起进程。 */
  declarative: boolean;
}

const ManifestSchema = z
  .object({
    id: z.string().min(1).max(120).optional(),
    name: z.string().min(1).max(120).optional(),
    version: z.string().max(40).optional(),
    description: z.string().max(2_000).optional(),
    main: z.string().max(500).optional(),
    permissions: z.array(z.string().max(40)).max(20).optional(),
    events: z.array(z.string().max(80)).max(16).optional(),
    engine: z.string().max(80).optional(),
  })
  .passthrough();

interface Worker {
  child: ChildProcessWithoutNullStreams;
  nextId: number;
  pending: Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>;
}

interface RuntimeEntry {
  state: ExtensionState;
  tools: string[];
  error?: string;
  log: string[];
  worker?: Worker;
  /** worker 上报的工具定义（name → 权限），调用时用来判权限。 */
  toolPerms: Map<string, { read?: boolean; write?: boolean; terminal?: boolean; network?: boolean }>;
}

export interface ExtensionHostOptions {
  /** 扩展安装目录（每个子目录一个扩展）。 */
  dir: string;
  registry: ToolRegistry;
  /** 启停状态文件。 */
  stateFile: string;
  /**
   * worker 脚本路径；传 "auto" 由宿主自己按运行形态找。
   *
   * 为什么不能只用一个路径：APK 里 worker 与 cli.js 同目录、node 在 bin/ 子目录，
   * 开发时又是仓库源码路径——靠 process.execPath 猜一个必然出错，
   * 而报错只会是"缺少扩展运行时"，用户完全不知道该把文件放哪。
   */
  workerScript: string | string[] | "auto";
  onChange: () => void;
  onToolsChanged?: () => void;
}

export class MobileExtensionHost {
  private runtimes = new Map<string, RuntimeEntry>();
  /** 用户显式启用的扩展 id（持久化）。 */
  private enabled = new Set<string>();
  /**
   * 是否已经有过一次显式选择。
   *
   * 这个标志不是多余的：只靠"enabled 集合是否为空"判断，
   * 会把"用户把所有扩展都关掉了"误判成"还没配置过，那就全开"——
   * 于是关掉的扩展重启后又跑起来了。
   */
  private initialized = false;

  constructor(private readonly opts: ExtensionHostOptions) {
    this.loadEnabled();
  }

  private loadEnabled(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.opts.stateFile, "utf8")) as { enabled?: unknown };
      if (Array.isArray(raw.enabled)) {
        this.enabled = new Set(raw.enabled.filter((x): x is string => typeof x === "string"));
        this.initialized = true;
      }
    } catch {
      // 没有状态文件：视为全部启用
    }
  }

  private saveEnabled(): void {
    try {
      fs.mkdirSync(path.dirname(this.opts.stateFile), { recursive: true });
      fs.writeFileSync(this.opts.stateFile, JSON.stringify({ enabled: [...this.enabled], version: 1 }, null, 2), "utf8");
    } catch {
      // 写失败不影响本次运行
    }
  }

  /** 扫描目录：读 manifest，坏清单跳过（不阻断其它扩展）。 */
  scan(): { id: string; dir: string; manifest: z.infer<typeof ManifestSchema> }[] {
    const out: { id: string; dir: string; manifest: z.infer<typeof ManifestSchema> }[] = [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.opts.dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.opts.dir, entry.name);
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), "utf8"));
      } catch {
        continue;
      }
      const parsed = ManifestSchema.safeParse(raw);
      if (!parsed.success) continue;
      const id = parsed.data.id ?? entry.name;
      out.push({ id, dir, manifest: parsed.data });
    }
    return out;
  }

  list(): ExtensionView[] {
    return this.scan().map(({ id, manifest }) => {
      const runtime = this.runtimes.get(id);
      const declarative = !manifest.main;
      return {
        id,
        name: manifest.name ?? id,
        version: manifest.version ?? "0.0.0",
        ...(manifest.description ? { description: manifest.description } : {}),
        permissions: manifest.permissions ?? [],
        // 没有状态文件 = 装了就是启用；有过显式选择就严格按选择来。
        enabled: this.initialized ? this.enabled.has(id) : true,
        state: runtime?.state ?? "idle",
        tools: runtime?.tools ?? [],
        ...(runtime?.error ? { error: runtime.error } : {}),
        log: runtime ? [...runtime.log] : [],
        declarative,
      };
    });
  }

  /** 启动一个扩展（幂等）。 */
  async start(id: string): Promise<ExtensionView | null> {
    const found = this.scan().find((item) => item.id === id);
    if (!found) return null;
    const existing = this.runtimes.get(id);
    if (existing?.state === "ready" || existing?.state === "starting") {
      return this.list().find((item) => item.id === id) ?? null;
    }
    const runtime: RuntimeEntry = { state: "starting", tools: [], log: [], toolPerms: new Map() };
    this.runtimes.set(id, runtime);
    this.opts.onChange();

    if (!found.manifest.main) {
      // 纯声明式：没有代码可跑，直接 ready（工具为空是正常的）。
      runtime.state = "ready";
      this.opts.onChange();
      return this.list().find((item) => item.id === id) ?? null;
    }
    const workerScript = this.resolveWorker();
    if (!workerScript) {
      runtime.state = "error";
      runtime.error = "缺少扩展运行时（extensionWorker.mjs 不在 runtime 目录里）";
      this.opts.onChange();
      return this.list().find((item) => item.id === id) ?? null;
    }

    try {
      await this.spawnWorker(id, found.dir, found.manifest, runtime);
    } catch (err) {
      runtime.state = "error";
      runtime.error = err instanceof Error ? err.message : String(err);
      this.stop(id);
      this.opts.onChange();
    }
    return this.list().find((item) => item.id === id) ?? null;
  }

  /** 第一个存在的候选路径；都不在就返回 null（由调用方给出可读错误）。 */
  private resolveWorker(): string | null {
    const candidates =
      this.opts.workerScript === "auto"
        ? [
            // APK：worker 与 cli.js 同目录（assets/runtime/），node 在 bin/ 下
            path.join(path.dirname(process.argv[1] ?? ""), "extensionWorker.mjs"),
            path.join(path.dirname(process.execPath), "extensionWorker.mjs"),
            path.join(path.dirname(process.execPath), "..", "extensionWorker.mjs"),
            // 开发：仓库源码目录
            path.resolve("packages/shell/src/main/extensionWorker.mjs"),
          ]
        : Array.isArray(this.opts.workerScript)
          ? this.opts.workerScript
          : [this.opts.workerScript];
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // 继续试下一个
      }
    }
    return null;
  }

  private async spawnWorker(
    id: string,
    dir: string,
    manifest: z.infer<typeof ManifestSchema>,
    runtime: RuntimeEntry,
  ): Promise<void> {
    const workerScript = this.resolveWorker();
    if (!workerScript) throw new Error("缺少扩展运行时（extensionWorker.mjs）");
    const child = spawn(process.execPath, [workerScript, dir, manifest.main ?? ""], {
      // env 白名单：不把宿主的 token / API key 传给第三方代码
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    }) as ChildProcessWithoutNullStreams;
    const worker: Worker = { child, nextId: 0, pending: new Map() };
    runtime.worker = worker;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => this.onWorkerLine(id, runtime, line));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        const text = line.trim();
        if (!text) continue;
        runtime.log.push(text.slice(0, 300));
        if (runtime.log.length > LOG_RING) runtime.log.shift();
      }
      this.opts.onChange();
    });
    child.on("exit", (code) => {
      if (runtime.state === "ready") {
        runtime.state = "error";
        runtime.error = "扩展进程退出（code " + code + "）";
      }
      this.dropTools(id);
      this.opts.onChange();
    });

    // 等 ready：worker 起来后会先发 {type:"ready", tools:[…]}
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("扩展启动超时（" + START_TIMEOUT_MS + "ms）")), START_TIMEOUT_MS);
      const check = setInterval(() => {
        if (runtime.state === "ready") {
          clearTimeout(timer);
          clearInterval(check);
          resolve();
        } else if (runtime.state === "error") {
          clearTimeout(timer);
          clearInterval(check);
          reject(new Error(runtime.error ?? "扩展启动失败"));
        }
      }, 50);
      child.once("error", (err) => {
        clearTimeout(timer);
        clearInterval(check);
        reject(err);
      });
    });
  }

  private onWorkerLine(id: string, runtime: RuntimeEntry, line: string): void {
    const msg = parseWorkerLine(line);
    if (!msg) return;
    if (msg.type === "ready") {
      this.registerTools(id, runtime, msg.tools);
      runtime.state = "ready";
      runtime.error = undefined;
      this.opts.onChange();
      return;
    }
    if (msg.type === "result") {
      const pending = runtime.worker?.pending.get(msg.id);
      if (!pending) return;
      runtime.worker!.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.ok) pending.resolve({ ok: true, content: msg.content ?? "" });
      else pending.reject(new Error(msg.error ?? "扩展工具执行失败"));
      return;
    }
    if (msg.type === "fatal") {
      runtime.state = "error";
      runtime.error = msg.message;
      this.opts.onChange();
      return;
    }
    if (msg.type === "log") {
      runtime.log.push((msg.level ? "[" + msg.level + "] " : "") + msg.message.slice(0, 300));
      if (runtime.log.length > LOG_RING) runtime.log.shift();
    }
  }

  private dropTools(id: string): void {
    const prefix = "ext__" + id.replace(/[^a-zA-Z0-9_-]/g, "-") + "__";
    for (const tool of this.opts.registry.list()) {
      if (tool.name.startsWith(prefix)) this.opts.registry.unregister(tool.name);
    }
    this.opts.onToolsChanged?.();
  }

  private registerTools(
    id: string,
    runtime: RuntimeEntry,
    defs: { name: string; description?: string; parameters?: unknown; permissions?: Record<string, unknown> }[],
  ): void {
    const manifest = this.scan().find((item) => item.id === id)?.manifest;
    this.dropTools(id);
    runtime.tools = [];
    runtime.toolPerms.clear();

    for (const def of defs) {
      const resolved = resolveExtensionToolPermissions(manifest?.permissions, def.permissions);
      if (resolved.errors.length > 0) {
        // fail-closed：权限不合规的工具**不注册**，原因进日志（不静默）
        runtime.log.push("工具 " + def.name + " 未注册：" + resolved.errors.join("；"));
        continue;
      }
      const registryName = extensionToolRegistryName(id, def.name);
      if (this.opts.registry.has(registryName)) {
        runtime.log.push("工具名冲突，已跳过：" + registryName);
        continue;
      }
      runtime.toolPerms.set(def.name, resolved.permissions as never);
      this.opts.registry.register({
        name: registryName,
        description: def.description ?? "扩展工具 " + def.name,
        permissions: resolved.permissions,
        schema: (def.parameters as never) ?? z.object({}).passthrough(),
        execute: async (ctx): Promise<ToolResult> => this.callTool(id, def.name, ctx.params),
      });
      runtime.tools.push(registryName);
    }
    this.opts.onToolsChanged?.();
  }

  private callTool(id: string, toolName: string, args: unknown): Promise<ToolResult> {
    const runtime = this.runtimes.get(id);
    const worker = runtime?.worker;
    if (!runtime || !worker || runtime.state !== "ready") {
      return Promise.resolve({ ok: false, content: "[错误] 扩展未运行：" + id });
    }
    const callId = ++worker.nextId;
    return new Promise<ToolResult>((resolve) => {
      const timer = setTimeout(() => {
        worker.pending.delete(callId);
        resolve({ ok: false, content: "[错误] 扩展工具超时（" + CALL_TIMEOUT_MS + "ms）" });
      }, CALL_TIMEOUT_MS);
      worker.pending.set(callId, {
        resolve: (value) => resolve(value as ToolResult),
        reject: (err) => resolve({ ok: false, content: "[错误] " + err.message }),
        timer,
      });
      const message: ParentToWorker = { type: "call", id: callId, tool: toolName, args: args ?? {} };
      try {
        worker.child.stdin.write(JSON.stringify(message) + "\n");
      } catch (err) {
        clearTimeout(timer);
        worker.pending.delete(callId);
        resolve({ ok: false, content: "[错误] " + (err instanceof Error ? err.message : String(err)) });
      }
    });
  }

  stop(id: string): void {
    const runtime = this.runtimes.get(id);
    if (!runtime) return;
    if (runtime.worker) {
      for (const pending of runtime.worker.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("扩展已停止"));
      }
      runtime.worker.pending.clear();
      try {
        runtime.worker.child.stdin.write(JSON.stringify({ type: "shutdown" } satisfies ParentToWorker) + "\n");
      } catch {
        // 进程可能已经没了
      }
      try {
        runtime.worker.child.kill();
      } catch {
        // 忽略
      }
    }
    this.dropTools(id);
    this.runtimes.delete(id);
    this.opts.onChange();
  }

  setEnabled(id: string, enabled: boolean): void {
    if (enabled) this.enabled.add(id);
    else this.enabled.delete(id);
    this.initialized = true;
    this.saveEnabled();
    if (!enabled) this.stop(id);
    this.opts.onChange();
  }

  /** 启动所有"已启用"的扩展（宿主 boot 时调用）。 */
  async startEnabled(): Promise<void> {
    for (const item of this.list()) {
      if (!item.enabled || item.declarative) continue;
      await this.start(item.id).catch(() => null);
    }
  }

  stopAll(): void {
    for (const id of [...this.runtimes.keys()]) this.stop(id);
  }
}
