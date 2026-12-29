/**
 * 产物卡撤销入口：渲染层只提交 checkpointId，主进程按当前会话和该检查点恢复文件。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../../packages/shell/src/main/checkpointStore.ts";
import { registerChatDomain } from "../../packages/shell/src/main/domains/chat.ts";
import {
  __resetHandlerRegistryForTests,
  getHandlerRegistry,
} from "../../packages/shell/src/main/trustedIpc.ts";

const EVENT = { senderFrame: { url: "loopsoar://app/index.html" } };
let root = "";
let workspace = "";
let target = "";
let checkpointId = "";

beforeEach(() => {
  __resetHandlerRegistryForTests();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-chat-restore-"));
  workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  target = path.join(workspace, "note.txt");
  fs.writeFileSync(target, "before", "utf8");
  const store = new CheckpointStore(path.join(root, "checkpoints"));
  checkpointId = store.begin("s1", "turn");
  store.capture("s1", target, "note.txt", "after");
  fs.writeFileSync(target, "after", "utf8");
  store.end("s1");

  registerChatDomain({
    ipc: { handle: () => {} },
    audit: () => {},
    chatService: {
      steer: () => ({ accepted: false, steerId: "", reason: "no-running" }),
      steerCancel: () => false,
      stop: () => false,
      pause: () => false,
      resume: () => false,
      pendingPermissions: () => [],
      resolvePermission: () => false,
    } as never,
    push: () => {},
    sessions: {
      currentId: () => "s1",
      list: () => [],
      load: () => null,
      switchTo: () => false,
      truncate: () => null,
      renameSession: () => false,
      fork: () => null,
      remove: () => false,
      get: () => null,
      setBrowserControl: () => false,
    } as never,
    restoreFiles: (sessionId, id) => store.restore(sessionId, workspace, id),
  });
});

afterEach(() => {
  __resetHandlerRegistryForTests();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("chat:restoreFiles", () => {
  it("按当前会话恢复指定检查点，文件回到回合开始前", async () => {
    const entry = getHandlerRegistry().get("chat:restoreFiles");
    expect(entry).toBeTruthy();
    const result = (await entry!.handler(EVENT, { checkpointId })) as {
      ok: boolean;
      restored: number;
      deleted: number;
    };
    expect(result).toMatchObject({ ok: true, restored: 1, deleted: 0 });
    expect(fs.readFileSync(target, "utf8")).toBe("before");
  });

  it("跨会话猜 checkpointId 不生效，文件保持不变", async () => {
    const entry = getHandlerRegistry().get("chat:restoreFiles");
    const result = (await entry!.handler(EVENT, { sessionId: "other", checkpointId })) as {
      ok: boolean;
      restored: number;
      errors?: string[];
    };
    expect(result.ok).toBe(false);
    expect(result.restored).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe("after");
  });
});
