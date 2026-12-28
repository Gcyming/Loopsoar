/**
 * 外部轮次停止/收尾的真实行为回归（替换 runExternalTurn 为可控异步，不依赖子进程时序）。
 *
 * 现场：点停止后界面仍停在思考/停止按钮，再点一次提示「当前没有正在运行的回复」。
 * 根因：
 *   ① 停止只 abort，终态依赖被 `signal.aborted` 挡住的 sink → done 永远发不出去；
 *   ② `.then` 已删 activeStreams，第二次 stop 返回 stopped:false；
 *   ③ `.finally` 无条件清表，旧异步能清掉新回合的控制器。
 * 这里逐条钉住：停止同步交付唯一 aborted 终态并解锁、重复停止幂等、迟到 sink/结算
 * 不落库不清新回合、同步装配异常释放锁、runner 失败只交付一个 error。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetHandlerRegistryForTests } from "../../packages/shell/src/main/trustedIpc.ts";
import type { AgentProfile } from "../../packages/core/src/agentProfile.ts";
import {
  activeChatStreamIds,
  hasActiveStreams,
  registerChatDomain,
  startStream,
  type ChatDeps,
} from "../../packages/shell/src/main/domains/chat.ts";

const mocks = vi.hoisted(() => ({ runExternalTurn: vi.fn() }));
vi.mock("../../packages/shell/src/main/domains/chatExternal.ts", () => ({
  runExternalTurn: mocks.runExternalTurn,
}));

type ExternalInput = {
  signal: AbortSignal;
  sink: (item: { content: string; meta?: { type?: string } }) => void;
  onSessionId?: (id: string) => void;
};
type Deferred = {
  promise: Promise<{ result: { status: string; finalText: string; reason: string }; sessionId?: string }>;
  resolve: (value: { result: { status: string; finalText: string; reason: string }; sessionId?: string }) => void;
  reject: (error: unknown) => void;
};
function deferred(): Deferred {
  let resolve!: Deferred["resolve"];
  let reject!: Deferred["reject"];
  const promise = new Promise<Parameters<Deferred["resolve"]>[0]>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const EVENT = { senderFrame: { url: "loopsoar://app/index.html" } };

function setup(
  sessionId: string,
  options: { external?: boolean; throwCwd?: boolean; streamThrows?: boolean; throwGetAgent?: boolean } = {},
) {
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const appends: unknown[][] = [];
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown> | unknown>();
  const agent: AgentProfile = {
    id: "ext-agent",
    name: "Ext",
    cliKind: "custom",
    cliModel: "chosen-model",
  } as AgentProfile;
  const external = options.external ?? true;
  const deps = {
    ipc: { handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown> | unknown) => handlers.set(channel.replace(/^loopsoar:/, ""), fn) },
    audit: () => {},
    chatService: {
      // 模拟真实 ChatService（async 方法）：stream 被调用即同步拒绝为 rejected Promise，而不是在调用点 throw。
      stream: () => {
        if (options.streamThrows) return Promise.reject(new Error("同步炸裂"));
        return Promise.resolve({ finalText: "内置回复" });
      },
      stop: () => false,
    },
    push: (event: string, payload: Record<string, unknown>) => events.push({ event, payload }),
    sessions: {
      append: (...args: unknown[]) => appends.push(args),
      get: () => undefined,
    },
    getExternalAgent: () => {
      if (options.throwGetAgent) throw new Error("执行者档案读取失败");
      return external ? agent : null;
    },
    resolveCwd: () => {
      if (options.throwCwd) throw new Error("工作目录不可用");
      return process.cwd();
    },
    setExternalSession: vi.fn(),
  } as unknown as ChatDeps;
  registerChatDomain(deps);
  const stop = () => handlers.get("chat:stop")!(EVENT, { sessionId });
  const doneEvents = () => events.filter((item) => item.event === "chat:stream:done");
  return { deps, events, appends, stop, doneEvents, setExternalSession: deps.setExternalSession as ReturnType<typeof vi.fn>, sessionId };
}

beforeEach(() => {
  __resetHandlerRegistryForTests();
  mocks.runExternalTurn.mockReset();
});

afterEach(() => {
  __resetHandlerRegistryForTests();
});

describe("外部轮次停止：立刻收束且不被旧异步污染", () => {
  it("停止同步发唯一 aborted 终态并解锁；重复停止幂等；迟到输出/结算不污染新回合", async () => {
    const inputs: ExternalInput[] = [];
    const runs = [deferred(), deferred()];
    mocks.runExternalTurn.mockImplementation((input: ExternalInput) => {
      inputs.push(input);
      return runs[inputs.length - 1].promise;
    });
    const ctx = setup("ext-stop-race-1");
    const onDone = vi.fn();
    const onError = vi.fn();

    expect(startStream(ctx.deps, { message: "第一轮", sessionId: ctx.sessionId }, { onDone, onError })).toMatchObject({
      accepted: true,
      sessionId: ctx.sessionId,
    });
    expect(inputs).toHaveLength(1);
    inputs[0].sink({ content: "第一轮半截", meta: { type: "chunk" } });
    expect(ctx.events.filter((item) => item.event === "chat:stream:chunk")).toHaveLength(1);
    ctx.events.length = 0;

    // ① 第一次停止：不等 runner/子进程结算，立即交付终态并释放忙碌态。
    await expect(ctx.stop()).resolves.toEqual({ stopped: true });
    expect(inputs[0].signal.aborted).toBe(true);
    const firstDone = ctx.doneEvents();
    expect(firstDone).toHaveLength(1);
    expect(JSON.parse(String(firstDone[0].payload.content))).toMatchObject({ status: "aborted", finalText: "第一轮半截" });
    expect(ctx.events.some((item) => item.event === "chat:stream:error")).toBe(false);
    expect(hasActiveStreams()).toBe(false);
    expect(activeChatStreamIds()).not.toContain(ctx.sessionId);
    expect(ctx.appends).toHaveLength(1);
    expect(ctx.appends[0][2]).toBe("第一轮半截");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenLastCalledWith({ sessionId: ctx.sessionId, finalText: "第一轮半截" });
    expect(onError).not.toHaveBeenCalled();

    // ② 重复点击：已终态仍回答 stopped:true，不重复交付 done/落库/回调。
    await expect(ctx.stop()).resolves.toEqual({ stopped: true });
    expect(ctx.doneEvents()).toHaveLength(1);
    expect(ctx.appends).toHaveLength(1);
    expect(onDone).toHaveBeenCalledTimes(1);

    // ③ 旧 runner 尚未结算时就开始新回合：新回合拿到独立控制器与锁。
    ctx.events.length = 0;
    const newDone = vi.fn();
    expect(startStream(ctx.deps, { message: "第二轮", sessionId: ctx.sessionId }, { onDone: newDone, onError })).toMatchObject({ accepted: true });
    expect(inputs).toHaveLength(2);
    expect(inputs[1].signal).not.toBe(inputs[0].signal);
    expect(hasActiveStreams()).toBe(true);
    inputs[1].sink({ content: "新回合正文", meta: { type: "chunk" } });

    // 旧回合迟到的输出、会话 id、成功结算全部被挡住：不能清新回合的锁，也不能写进新回合。
    inputs[0].sink({ content: "旧回合迟到正文", meta: { type: "chunk" } });
    inputs[0].sink({ content: '{"status":"done"}', meta: { type: "done" } });
    inputs[0].onSessionId?.("old-acp-session");
    runs[0].resolve({ result: { status: "done", finalText: "旧回合迟到结论", reason: "完成" }, sessionId: "old-acp-session" });
    await tick();
    await tick();
    expect(activeChatStreamIds()).toContain(ctx.sessionId);
    expect(hasActiveStreams()).toBe(true);
    expect(ctx.appends).toHaveLength(1);
    expect(ctx.doneEvents()).toHaveLength(0);
    expect(ctx.events.filter((item) => item.event === "chat:stream:chunk").map((item) => item.payload.content)).toEqual(["新回合正文"]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(newDone).not.toHaveBeenCalled();
    expect(ctx.setExternalSession).not.toHaveBeenCalled();

    // 新回合自己的停止仍然有效：控制器没有被旧 finally 清掉。
    await expect(ctx.stop()).resolves.toEqual({ stopped: true });
    expect(inputs[1].signal.aborted).toBe(true);
    const secondDone = ctx.doneEvents();
    expect(secondDone).toHaveLength(1);
    expect(JSON.parse(String(secondDone[0].payload.content))).toMatchObject({ status: "aborted", finalText: "新回合正文" });
    expect(ctx.appends).toHaveLength(2);
    expect(ctx.appends[1][2]).toBe("新回合正文");
    expect(newDone).toHaveBeenCalledTimes(1);

    // 新 runner 在停止之后才结算：不再追加第二个终态或第二次落库。
    inputs[1].onSessionId?.("new-acp-session");
    runs[1].resolve({ result: { status: "done", finalText: "新回合迟到结论", reason: "完成" }, sessionId: "new-acp-session" });
    await tick();
    await tick();
    expect(ctx.doneEvents()).toHaveLength(1);
    expect(ctx.appends).toHaveLength(2);
    expect(newDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(ctx.setExternalSession).not.toHaveBeenCalled();
    expect(hasActiveStreams()).toBe(false);
  });

  it("停止后 runner 拒绝不算新错误：不补第二个终态，也不二次回调", async () => {
    const run = deferred();
    mocks.runExternalTurn.mockReturnValue(run.promise);
    const ctx = setup("ext-stop-late-reject");
    const onDone = vi.fn();
    const onError = vi.fn();
    startStream(ctx.deps, { message: "q", sessionId: ctx.sessionId }, { onDone, onError });
    await expect(ctx.stop()).resolves.toEqual({ stopped: true });
    run.reject(new Error("abort rejected by transport"));
    await tick();
    await tick();
    expect(ctx.doneEvents()).toHaveLength(1);
    expect(JSON.parse(String(ctx.doneEvents()[0].payload.content)).status).toBe("aborted");
    expect(ctx.appends).toHaveLength(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(hasActiveStreams()).toBe(false);
  });

  it("runner 失败只交付一个 error 终态并解锁，可以立刻开始下一轮", async () => {
    const next = deferred();
    let calls = 0;
    mocks.runExternalTurn.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("upstream exploded")) : next.promise;
    });
    const ctx = setup("ext-runner-error");
    const onDone = vi.fn();
    const onError = vi.fn();
    expect(startStream(ctx.deps, { message: "q", sessionId: ctx.sessionId }, { onDone, onError }).accepted).toBe(true);
    await tick();
    await tick();
    const done = ctx.doneEvents();
    expect(done).toHaveLength(1);
    expect(JSON.parse(String(done[0].payload.content))).toMatchObject({ status: "error" });
    expect(String(JSON.parse(String(done[0].payload.content)).reason)).toContain("upstream exploded");
    expect(ctx.events.some((item) => item.event === "chat:stream:error")).toBe(false);
    expect(ctx.appends).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(hasActiveStreams()).toBe(false);
    expect(startStream(ctx.deps, { message: "q2", sessionId: ctx.sessionId }).accepted).toBe(true);
    next.resolve({ result: { status: "done", finalText: "恢复", reason: "完成" } });
    await tick();
    await tick();
    expect(ctx.appends.map((args) => args[2])).toEqual(["恢复"]);
    expect(hasActiveStreams()).toBe(false);
  });

  it("外部执行器装配同步抛错：只发一个 error 终态、释放锁与句柄", async () => {
    const ctx = setup("ext-setup-throw", { throwCwd: true });
    const onDone = vi.fn();
    const onError = vi.fn();
    const result = startStream(ctx.deps, { message: "q", sessionId: ctx.sessionId }, { onDone, onError });
    expect(result.accepted).toBe(false);
    expect(result.error).toContain("工作目录不可用");
    const done = ctx.doneEvents();
    expect(done).toHaveLength(1);
    expect(JSON.parse(String(done[0].payload.content))).toMatchObject({ status: "error" });
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(ctx.appends).toHaveLength(0);
    expect(hasActiveStreams()).toBe(false);
    // 句柄也已摘除：这次没有发生「用户停止」，不能误报 stopped:true。
    await expect(ctx.stop()).resolves.toEqual({ stopped: false });
    expect(ctx.doneEvents()).toHaveLength(1);
  });

  it("内置轮次流被立即拒绝同样解锁（不会永远提示已有回复正在生成）", async () => {
    const ctx = setup("builtin-setup-throw", { external: false, streamThrows: true });
    const onError = vi.fn();
    const onDone = vi.fn();
    const result = startStream(ctx.deps, { message: "q", sessionId: ctx.sessionId }, { onDone, onError });
    expect(result.accepted).toBe(true);
    await tick();
    await tick();
    expect(ctx.events.filter((item) => item.event === "chat:stream:error")).toHaveLength(1);
    expect(ctx.events.filter((item) => item.event === "chat:stream:done")).toHaveLength(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(hasActiveStreams()).toBe(false);
    const retry = startStream(ctx.deps, { message: "again", sessionId: "builtin-setup-throw-retry" });
    expect(retry.accepted).toBe(true);
    await tick();
    expect(hasActiveStreams()).toBe(false);
  });

  it("执行者 getter 同步抛错发生在占锁之前：不会遗留忙碌锁", async () => {
    const ctx = setup("ext-getter-throw", { throwGetAgent: true });
    expect(() => startStream(ctx.deps, { message: "q", sessionId: ctx.sessionId })).toThrow("执行者档案读取失败");
    expect(hasActiveStreams()).toBe(false);
    expect(activeChatStreamIds()).not.toContain(ctx.sessionId);
    expect(ctx.events).toHaveLength(0);
    // 同一会话改为内置执行者后可立即发送。
    (ctx.deps as unknown as { getExternalAgent: () => null }).getExternalAgent = () => null;
    expect(startStream(ctx.deps, { message: "q2", sessionId: ctx.sessionId }).accepted).toBe(true);
    await tick();
    expect(ctx.appends.map((args) => args[2])).toEqual(["内置回复"]);
    expect(hasActiveStreams()).toBe(false);
  });
});
