/**
 * mobile-host 集成测试辅助：临时目录装宿主、token 直连、内核事件等待、journal 播种、WS 客户端。
 *
 * 测试走真实 HTTP/WS（127.0.0.1:0 随机端口），不 mock 传输层——
 * 断线续读、401 fail-closed、事件帧格式都必须被真实网络路径覆盖。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import type { KernelEvent } from "loopsoar-core/engine";
import { MockLlmClient, type LlmClient } from "loopsoar-core/llm";
import { createMobileHost, type MobileHost, type MobileHostOptions } from "../../packages/mobile-host/src/server.ts";

const require = createRequire(new URL("../../packages/mobile-host/package.json", import.meta.url));
const wsModule = require("ws") as {
  WebSocket: new (url: string, options?: Record<string, unknown>) => WsSocket;
};

interface WsSocket {
  on(event: string, listener: (...args: any[]) => void): void;
  send(data: string): void;
  close(): void;
  readyState: number;
}

/** 测试用固定 token：跳过配对，直接验证鉴权与业务链路。 */
export const TEST_TOKEN = "mobile-test-token-0123456789abcdef";

export interface StartedHost {
  host: MobileHost;
  dataDir: string;
  workspaceRoot: string;
  url: string;
  token: string;
  /** true = 目录由 helper 创建，stopHost 会删除；显式传入的目录不会删。 */
  ownsDirs: boolean;
}

export interface StartHostOptions extends MobileHostOptions {
  /** 启动前播种 dataDir/runs/*.jsonl。 */
  seed?: (dataDir: string) => void;
  /**
   * true = 不预注入 token，走真实配对流程（HostAuth.pair 换 token）。
   * 默认注入 TEST_TOKEN 跳过配对，业务测试直接携带 token。
   */
  pairing?: boolean;
}

export async function startHost(options: StartHostOptions = {}): Promise<StartedHost> {
  const explicitDataDir = options.dataDir;
  const explicitWorkspace = options.workspaceRoot;
  const ownsDirs = explicitDataDir === undefined && explicitWorkspace === undefined;
  const dataDir = explicitDataDir ? path.resolve(explicitDataDir) : fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-mobile-"));
  const workspaceRoot = explicitWorkspace
    ? path.resolve(explicitWorkspace)
    : fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-workspace-"));
  // 默认注入 mock LLM；显式传 llm 或只用 env（llmEnv fail-fast 用例）时不注入
  const { seed, llm, pairing, dataDir: _dataDir, workspaceRoot: _workspaceRoot, ...rest } = options;
  const effectiveLlm = llm ?? (rest.env ? undefined : new MockLlmClient());
  seed?.(dataDir);
  const host = createMobileHost({
    ...rest,
    workspaceRoot,
    dataDir,
    ...(pairing ? {} : { token: TEST_TOKEN }),
    ...(effectiveLlm ? { llm: effectiveLlm } : {}),
  });
  const address = await host.listen({ port: 0, host: "127.0.0.1" });
  return { host, dataDir, workspaceRoot, url: address.url, token: pairing ? "" : TEST_TOKEN, ownsDirs };
}

export async function stopHost(started: StartedHost): Promise<void> {
  await started.host.close();
  if (!started.ownsDirs) return;
  fs.rmSync(started.dataDir, { recursive: true, force: true });
  fs.rmSync(started.workspaceRoot, { recursive: true, force: true });
}

export interface ApiResult {
  status: number;
  json: any;
  text: string;
}

export async function api(
  baseUrl: string,
  route: string,
  init: { method?: string; token?: string | null; body?: unknown } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (init.token) headers.authorization = "Bearer " + init.token;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(baseUrl + route, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, json, text };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 订阅内核日志并等第一条匹配事件（cursor:0 先补历史，晚订阅也不会漏）。 */
export function waitForEvent(
  host: MobileHost,
  sessionId: string,
  predicate: (event: KernelEvent) => boolean,
  timeoutMs = 8_000,
): Promise<KernelEvent> {
  return new Promise<KernelEvent>((resolve, reject) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      reject(new Error("等待内核事件超时：session=" + sessionId));
    }, timeoutMs);
    // 注意：subscribe 会同步补发历史，命中可能发生在 subscribe 返回之前（此时 unsubscribe 还是 null）
    unsubscribe = host.kernel.log.subscribe(
      (event: KernelEvent) => {
        if (settled) return;
        if (event.sessionId !== sessionId) return;
        if (!predicate(event)) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe?.();
        resolve(event);
      },
      { cursor: 0, sessionId },
    );
    if (settled) unsubscribe();
  });
}

export type SeedEvent = Omit<KernelEvent, "seq" | "ts" | "sessionId"> & { seq?: number; ts?: number };

/** 播种磁盘运行日志（模拟上次进程留下的 journal）。 */
export function seedJournal(dataDir: string, sessionId: string, events: SeedEvent[]): KernelEvent[] {
  const dir = path.join(dataDir, "runs");
  fs.mkdirSync(dir, { recursive: true });
  const full = events.map((event, index) => {
    const seq = event.seq ?? index + 1;
    const ts = event.ts ?? 1_700_000_000_000 + index;
    const out: KernelEvent = {
      seq,
      ts,
      sessionId,
      type: event.type,
      data: event.data,
      ...(event.turn !== undefined ? { turn: event.turn } : {}),
      ...(event.step !== undefined ? { step: event.step } : {}),
    } as KernelEvent;
    return out;
  });
  const file = path.join(dir, sessionId + ".jsonl");
  fs.writeFileSync(file, full.map((event) => JSON.stringify(event)).join("\n") + "\n");
  return full;
}

export interface WsFrame {
  type: string;
  [key: string]: any;
}

/** 极简 WS 测试客户端：按 type 等帧，缓冲区不丢早到的帧。 */
export class TestWs {
  private readonly frames: WsFrame[] = [];
  private readonly waiters: Array<{
    type?: string;
    resolve: (frame: WsFrame) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private closedError: Error | null = null;

  constructor(private readonly socket: WsSocket) {
    socket.on("message", (raw: any) => {
      let frame: WsFrame;
      try {
        frame = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")) as WsFrame;
      } catch {
        return;
      }
      const index = this.waiters.findIndex((waiter) => waiter.type === undefined || waiter.type === frame.type);
      if (index >= 0) {
        const waiter = this.waiters.splice(index, 1)[0]!;
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
        return;
      }
      this.frames.push(frame);
    });
    socket.on("close", () => {
      this.closedError = new Error("WS 已关闭");
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(this.closedError);
      }
    });
    socket.on("error", (err: Error) => {
      this.closedError = err;
    });
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message));
  }

  next(type?: string, timeoutMs = 8_000): Promise<WsFrame> {
    const index = this.frames.findIndex((frame) => type === undefined || frame.type === type);
    if (index >= 0) return Promise.resolve(this.frames.splice(index, 1)[0]!);
    return new Promise<WsFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiters.findIndex((waiter) => waiter.timer === timer);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error("等待 WS 帧超时：type=" + (type ?? "*")));
      }, timeoutMs);
      this.waiters.push({ ...(type !== undefined ? { type } : {}), resolve, reject, timer });
    });
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }
}

/** 建立带 token 的 WS 连接（open 后才 resolve；失败 reject 原始错误，便于断言 401）。 */
export function wsConnect(url: string): Promise<TestWs> {
  const socket = new wsModule.WebSocket(url);
  return new Promise<TestWs>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS 连接超时：" + url)), 8_000);
    socket.on("open", () => {
      clearTimeout(timer);
      resolve(new TestWs(socket));
    });
    socket.on("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export function wsUrl(baseUrl: string, pathname: string, params: Record<string, string> = {}): string {
  const url = new URL(pathname, baseUrl.replace(/^http/, "ws"));
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}
