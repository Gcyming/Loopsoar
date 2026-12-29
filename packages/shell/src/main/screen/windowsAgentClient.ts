import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FrameDecoder,
  encodeFrame,
  isWindowsOp,
  type WindowsOp,
} from "./windowsProtocol.js";

export interface WindowsCandidate {
  readonly id: string;
  readonly label: string;
  readonly process: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
}

export interface WindowsControl {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly enabled: boolean;
  readonly focused: boolean;
}

export interface WindowsObservedFrame {
  readonly windowId: string;
  readonly epoch: number;
  readonly image: string;
  readonly width: number;
  readonly height: number;
  readonly physicalWidth: number;
  readonly physicalHeight: number;
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly title: string;
  readonly processName: string;
  readonly processId: number;
  readonly processBirth: string;
  readonly topology: number;
  readonly uiaComplete: boolean;
  readonly masked: boolean;
  readonly dpiAwareness?: string;
  readonly controls: readonly WindowsControl[];
}

export type WindowsTargetConfidence = "high" | "medium" | "low";

export interface WindowsTargetPoint {
  readonly x: number;
  readonly y: number;
}

export interface WindowsTargetBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowsResolvedTarget {
  readonly ref?: string;
  readonly role: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly point: WindowsTargetPoint;
  readonly box: WindowsTargetBox;
  readonly identity: string;
  readonly confidence: WindowsTargetConfidence;
  readonly confidenceReason?: string;
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly password: boolean;
}

export interface WindowsActResult {
  readonly sent: number;
  readonly expected: number;
  readonly phase: "delivered_unverified" | "partial_unknown";
  readonly readback?: boolean;
}

export interface WindowsAgentEvent {
  readonly event: "takeover" | "fatal";
  readonly reason?: string;
  readonly windowId?: string;
  readonly error?: string;
}

export interface WindowsAgentClientOptions {
  readonly binaryPath?: string;
  readonly sourceDir?: string;
  readonly parentPid?: number;
  readonly requestTimeoutMs?: number;
  readonly packaged?: boolean;
}

export const WINDOWS_AGENT_PROTOCOL_VERSION = 1 as const;

export interface PackagedWindowsAgent {
  readonly binaryPath: string;
  readonly sha256: string;
  readonly version: typeof WINDOWS_AGENT_PROTOCOL_VERSION;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 原生解析结果不可缺字段；坐标必须落在同一个目标框内，否则整次点击拒绝。 */
export function parseWindowsResolvedTarget(value: unknown): WindowsResolvedTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("WINDOWS_RESOLVE_INVALID");
  }
  const raw = value as Record<string, unknown>;
  const point = raw.point;
  const box = raw.box;
  if (!point || typeof point !== "object" || !box || typeof box !== "object") {
    throw new Error("WINDOWS_RESOLVE_INVALID");
  }
  const p = point as Record<string, unknown>;
  const b = box as Record<string, unknown>;
  const confidence = raw.confidence;
  if (
    typeof raw.role !== "string" ||
    typeof raw.name !== "string" ||
    typeof raw.identity !== "string" ||
    raw.identity.length === 0 ||
    raw.identity.length > 512 ||
    (confidence !== "high" && confidence !== "medium" && confidence !== "low") ||
    typeof raw.enabled !== "boolean" ||
    typeof raw.focused !== "boolean" ||
    typeof raw.password !== "boolean" ||
    !finiteNumber(raw.x) ||
    !finiteNumber(raw.y) ||
    !finiteNumber(p.x) ||
    !finiteNumber(p.y) ||
    !finiteNumber(b.left) ||
    !finiteNumber(b.top) ||
    !finiteNumber(b.width) ||
    !finiteNumber(b.height) ||
    b.width <= 0 ||
    b.height <= 0 ||
    p.x < b.left ||
    p.y < b.top ||
    p.x >= b.left + b.width ||
    p.y >= b.top + b.height ||
    (raw.ref !== undefined && (typeof raw.ref !== "string" || raw.ref.length === 0)) ||
    (raw.confidenceReason !== undefined &&
      (typeof raw.confidenceReason !== "string" || raw.confidenceReason.length > 160))
  ) {
    throw new Error("WINDOWS_RESOLVE_INVALID");
  }
  return raw as unknown as WindowsResolvedTarget;
}

interface Pending {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function sourceDirectory(explicit?: string): string {
  if (explicit) return explicit;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../tools/screen"),
    path.resolve(here, "../tools/screen"),
    path.resolve(process.cwd(), "packages/shell/tools/screen"),
  ];
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) candidates.push(path.join(resources, "tools", "screen"));
  const found = candidates.find((candidate) =>
    fs.existsSync(path.join(candidate, "windows_agent.cs")) &&
    fs.existsSync(path.join(candidate, "windows_agent_native.cs")) &&
    fs.existsSync(path.join(candidate, "windows_agent_targeting.cs"))
  );
  if (!found) throw new Error("WINDOWS_AGENT_SOURCE_MISSING");
  return found;
}

function compilerCandidates(): string[] {
  const windir = process.env.WINDIR ?? "C:\\Windows";
  return [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
}

/** 安装包只接受构建阶段固定路径的正式助手，并先校验版本与完整 SHA-256。 */
export function packagedWindowsAgent(resourcesRoot: string): PackagedWindowsAgent {
  if (!resourcesRoot || !path.isAbsolute(resourcesRoot)) {
    throw new Error("WINDOWS_AGENT_MISSING");
  }
  const dir = path.join(resourcesRoot, "tools", "screen");
  const manifestPath = path.join(dir, "windows-agent.json");
  const binaryPath = path.join(dir, "windows-agent.exe");
  if (!fs.existsSync(manifestPath) || !fs.existsSync(binaryPath)) {
    throw new Error("WINDOWS_AGENT_MISSING");
  }
  let manifest: { version?: unknown; sha256?: unknown };
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      version?: unknown;
      sha256?: unknown;
    };
  } catch {
    throw new Error("WINDOWS_AGENT_INTEGRITY");
  }
  if (manifest.version !== WINDOWS_AGENT_PROTOCOL_VERSION) {
    throw new Error("WINDOWS_AGENT_PROTOCOL");
  }
  if (typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) {
    throw new Error("WINDOWS_AGENT_INTEGRITY");
  }
  const actual = createHash("sha256").update(fs.readFileSync(binaryPath)).digest("hex");
  if (actual !== manifest.sha256.toLowerCase()) {
    throw new Error("WINDOWS_AGENT_INTEGRITY");
  }
  return {
    binaryPath,
    sha256: actual,
    version: WINDOWS_AGENT_PROTOCOL_VERSION,
  };
}

function compileAgent(sourceDir: string): string {
  const sources = [
    path.join(sourceDir, "windows_agent_native.cs"),
    path.join(sourceDir, "windows_agent_targeting.cs"),
    path.join(sourceDir, "windows_agent.cs"),
  ];
  const hash = createHash("sha256");
  for (const file of sources) hash.update(fs.readFileSync(file));
  const output = path.join(
    os.tmpdir(),
    "loopsoar-screen-windows",
    `windows-agent-${hash.digest("hex").slice(0, 12)}.exe`,
  );
  if (fs.existsSync(output)) return output;
  fs.mkdirSync(path.dirname(output), { recursive: true });
  for (const csc of compilerCandidates()) {
    if (!fs.existsSync(csc)) continue;
    const fw = path.dirname(csc);
    try {
      execFileSync(
        csc,
        [
          "/nologo",
          "/target:exe",
          "/optimize+",
          `/out:${output}`,
          `/r:${path.join(fw, "System.Web.Extensions.dll")}`,
          `/r:${path.join(fw, "System.Drawing.dll")}`,
          `/r:${path.join(fw, "WPF", "UIAutomationClient.dll")}`,
          `/r:${path.join(fw, "WPF", "UIAutomationTypes.dll")}`,
          `/r:${path.join(fw, "WPF", "WindowsBase.dll")}`,
          ...sources,
        ],
        { windowsHide: true, stdio: "ignore", timeout: 30_000 },
      );
      if (fs.existsSync(output)) return output;
    } catch {
      // Try the next compiler.
    }
  }
  throw new Error("WINDOWS_AGENT_COMPILE_FAILED");
}

/**
 * 固定路径、无 shell 的原生屏幕助手客户端。
 * 请求使用 4 字节小端长度 + UTF-8 JSON；宿主只发送固定 op，不传任意窗口句柄、路径或脚本。
 */
export class WindowsAgentClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly decoder = new FrameDecoder({ maxFrameBytes: 8_388_608 });
  private readonly pending = new Map<number, Pending>();
  private readonly eventListeners = new Set<(event: WindowsAgentEvent) => void>();
  private serial = 0;
  private ready = false;

  constructor(private readonly options: WindowsAgentClientOptions = {}) {}

  onEvent(listener: (event: WindowsAgentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.ready) return;
    if (process.platform !== "win32") throw new Error("WINDOWS_ONLY");
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const packaged = this.options.packaged ?? Boolean(
      resources && fs.existsSync(path.join(resources, "app.asar")),
    );
    const binary = this.options.binaryPath ??
      (packaged
        ? packagedWindowsAgent(resources ?? "").binaryPath
        : compileAgent(sourceDirectory(this.options.sourceDir)));
    const child = spawn(binary, ["--parent-pid", String(this.options.parentPid ?? process.pid)], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.consume(chunk));
    child.stderr.on("data", () => undefined);
    child.once("error", () => this.fail("WINDOWS_AGENT_SPAWN_FAILED"));
    child.once("exit", () => this.fail("WINDOWS_AGENT_EXITED"));
    const hello = await this.request("hello", {}, 5_000);
    if (hello.ok !== true || hello.version !== WINDOWS_AGENT_PROTOCOL_VERSION) {
      this.stop();
      throw new Error("WINDOWS_AGENT_PROTOCOL");
    }
    this.ready = true;
  }

  stop(): void {
    this.ready = false;
    const child = this.child;
    this.child = null;
    this.fail("WINDOWS_AGENT_STOPPED", false);
    if (!child) return;
    try {
      const frame = encodeFrame({ id: ++this.serial, op: "close" });
      child.stdin.write(frame);
    } catch {
      // Force stop below.
    }
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }

  async pick(): Promise<readonly WindowsCandidate[]> {
    const response = await this.request("pick", {});
    const windows = response.windows;
    if (!Array.isArray(windows)) return [];
    return windows.filter((item): item is WindowsCandidate =>
      Boolean(item && typeof item === "object" && typeof (item as WindowsCandidate).id === "string")
    );
  }

  async observe(windowId: string, epoch: number, watchInput = true): Promise<WindowsObservedFrame> {
    const response = await this.request("observe", { windowId, epoch, watchInput }, 20_000);
    if (
      typeof response.image !== "string" ||
      !Number.isSafeInteger(response.width) ||
      !Number.isSafeInteger(response.height) ||
      !response.rect ||
      typeof response.rect !== "object"
    ) {
      throw new Error("WINDOWS_OBSERVE_INVALID");
    }
    return response as unknown as WindowsObservedFrame;
  }

  async resolve(
    windowId: string,
    epoch: number,
    target: { ref: string } | { x: number; y: number },
  ): Promise<WindowsResolvedTarget> {
    const response = await this.request("resolve", { windowId, epoch, target }, 10_000);
    return parseWindowsResolvedTarget(response);
  }

  async act(input: {
    windowId: string;
    epoch: number;
    actionId: string;
    action: Record<string, unknown>;
    targetRef?: string;
    targets?: Partial<Record<"target" | "from" | "to", WindowsResolvedTarget>>;
  }): Promise<WindowsActResult> {
    const response = await this.request("act", input, 20_000);
    if (
      typeof response.sent !== "number" ||
      typeof response.expected !== "number" ||
      (response.phase !== "delivered_unverified" && response.phase !== "partial_unknown")
    ) {
      throw new Error("WINDOWS_ACT_INVALID");
    }
    return response as unknown as WindowsActResult;
  }

  cancel(windowId: string, epoch: number): Promise<Record<string, unknown>> {
    return this.request("cancel", { windowId, epoch }, 5_000);
  }

  release(): Promise<Record<string, unknown>> {
    return this.request("release", {}, 5_000);
  }

  private request(
    op: WindowsOp,
    payload: Record<string, unknown>,
    timeoutMs = this.options.requestTimeoutMs ?? 10_000,
  ): Promise<Record<string, unknown>> {
    if (!isWindowsOp(op)) return Promise.reject(new Error("WINDOWS_OP_INVALID"));
    const child = this.child;
    if (!child || child.killed) return Promise.reject(new Error("WINDOWS_AGENT_NOT_RUNNING"));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("WINDOWS_AGENT_TIMEOUT"));
      }, Math.max(200, timeoutMs));
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(encodeFrame({ id, op, ...payload }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("WINDOWS_AGENT_WRITE_FAILED"));
      }
    });
  }

  private consume(chunk: Uint8Array): void {
    let messages: unknown[];
    try {
      messages = this.decoder.feed(chunk);
    } catch {
      this.fail("WINDOWS_AGENT_PROTOCOL");
      return;
    }
    for (const raw of messages) {
      const message = raw as Record<string, unknown>;
      if (typeof message.id === "number") {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.ok === false) {
          pending.reject(new Error(typeof message.error === "string" ? message.error : "WINDOWS_AGENT_ERROR"));
        } else {
          pending.resolve(message);
        }
        continue;
      }
      if (message.event === "takeover" || message.event === "fatal") {
        const event: WindowsAgentEvent = {
          event: message.event,
          ...(typeof message.reason === "string" ? { reason: message.reason } : {}),
          ...(typeof message.windowId === "string" ? { windowId: message.windowId } : {}),
          ...(typeof message.error === "string" ? { error: message.error } : {}),
        };
        for (const listener of this.eventListeners) {
          try {
            listener(event);
          } catch {
            // Event consumers cannot restore a revoked input session.
          }
        }
      }
    }
  }

  private fail(code: string, notify = true): void {
    if (this.child) this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(code));
    }
    this.pending.clear();
    if (notify) {
      for (const listener of this.eventListeners) {
        try {
          listener({ event: "fatal", error: code });
        } catch {
          // Ignore observer failure.
        }
      }
    }
  }
}

export function createWindowsAgentClient(options?: WindowsAgentClientOptions): WindowsAgentClient {
  return new WindowsAgentClient(options);
}
