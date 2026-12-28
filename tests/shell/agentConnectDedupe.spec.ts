/**
 * 重复点击「接入」不能堆出同名执行器；删除当前默认者后，运行时和界面都要立刻回到真实接手者。
 * 走真实的受信 IPC 包装与档案落盘，只替换 Electron IPC 的注入外壳。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRegistry, BUILTIN_AGENT } from "../../packages/core/src/agent.ts";
import { AgentProfileStore } from "../../packages/core/src/agentProfile.ts";
import { registerAgentsDomain } from "../../packages/shell/src/main/domains/agents.ts";
import {
  __resetHandlerRegistryForTests,
  getHandlerRegistry,
} from "../../packages/shell/src/main/trustedIpc.ts";

const TRUSTED_EVENT = { senderFrame: { url: "loopsoar://app" } };

let dir = "";
let store: AgentProfileStore;
let registry: AgentRegistry;
let storedDefault = "";
let changes = 0;
let audits: unknown[] = [];

function fakeExecutable(name: string): string {
  const file = path.join(dir, `${name}.cmd`);
  fs.writeFileSync(file, "@echo off\r\n", "utf8");
  return file;
}

function commandFor(exe: string, args = "--profile demo"): string {
  return `"${exe}" ${args}`;
}

async function invoke(channel: string, payload?: unknown): Promise<any> {
  const entry = getHandlerRegistry().get(channel);
  if (!entry) throw new Error(`通道未注册：${channel}`);
  return entry.handler(TRUSTED_EVENT, payload);
}

async function connect(exe: string, setDefault?: boolean): Promise<any> {
  return invoke("agents:connect", {
    command: commandFor(exe),
    ...(setDefault === undefined ? {} : { setDefault }),
  });
}

beforeEach(() => {
  __resetHandlerRegistryForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-connect-"));
  store = new AgentProfileStore(dir);
  registry = new AgentRegistry();
  registry.registerBuiltin(BUILTIN_AGENT);
  storedDefault = "loopsoar";
  changes = 0;
  audits = [];
  registerAgentsDomain({
    ipc: { handle: () => {} },
    audit: (entry) => audits.push(entry),
    agents: registry,
    agentStore: store,
    onAgentsChanged: () => {
      changes += 1;
    },
    getDefaultAgentId: () => storedDefault,
    setDefaultAgentId: (id) => {
      storedDefault = id;
    },
  });
});

afterEach(() => {
  __resetHandlerRegistryForTests();
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("agents:connect 去重与 agents:remove 回落", () => {
  it("同一自定义命令再次接入复用原档案与默认项，不重新保存、不增加副本", async () => {
    const exe = fakeExecutable("fake-alpha");
    const first = await connect(exe);
    expect(first.ok).toBe(true);
    expect(first.reused).toBeUndefined();
    expect(first.agent.cliKind).toBe("custom");
    expect(first.agent.cliArgs).toEqual(["--profile", "demo", "{prompt}"]);
    const saved = store.get(first.agent.id);
    expect(saved).not.toBeNull();
    expect(store.list()).toHaveLength(1);
    expect(storedDefault).toBe(first.agent.id);
    expect(first.agent.isDefault).toBe(true);
    expect(changes).toBeGreaterThanOrEqual(1);

    const changesBefore = changes;
    const again = await connect(exe);
    expect(again.ok).toBe(true);
    expect(again.reused).toBe(true);
    expect(again.agent.id).toBe(first.agent.id);
    expect(again.agent.isDefault).toBe(true);
    expect(store.list()).toHaveLength(1);
    expect(store.get(first.agent.id)?.updatedAt).toBe(saved?.updatedAt);
    expect(changes).toBeGreaterThan(changesBefore);
  });

  it("历史遗留的等价副本一次收拢，优先保留当前默认档案", async () => {
    const exe = fakeExecutable("fake-legacy");
    const common = {
      role: "legacy CLI",
      cliKind: "custom" as const,
      cliBin: exe,
      cliArgs: ["--profile", "demo", "{prompt}"],
      builtin: false,
    };
    store.save({ id: "legacy-one", name: "Legacy One", ...common });
    store.save({ id: "legacy-two", name: "Legacy Two", ...common });
    storedDefault = "legacy-two";

    const result = await connect(exe);
    expect(result.ok).toBe(true);
    expect(result.reused).toBe(true);
    expect(result.agent.id).toBe("legacy-two");
    expect(result.agent.isDefault).toBe(true);
    expect(store.list().map((profile) => profile.id)).toEqual(["legacy-two"]);
    expect(storedDefault).toBe("legacy-two");
  });

  it("接入第二家时尊重 setDefault:false；之后正常接入才把它设为默认", async () => {
    const alpha = fakeExecutable("fake-alpha");
    const beta = fakeExecutable("fake-beta");
    const first = await connect(alpha);
    expect(first.agent.id).toBe(storedDefault);

    const second = await connect(beta, false);
    expect(second.ok).toBe(true);
    expect(second.reused).toBeUndefined();
    expect(second.agent.id).not.toBe(first.agent.id);
    expect(second.agent.isDefault).toBe(false);
    expect(storedDefault).toBe(first.agent.id);
    expect(store.list()).toHaveLength(2);

    const secondAgain = await connect(beta);
    expect(secondAgain.reused).toBe(true);
    expect(secondAgain.agent.id).toBe(second.agent.id);
    expect(secondAgain.agent.isDefault).toBe(true);
    expect(storedDefault).toBe(second.agent.id);
    expect(store.list()).toHaveLength(2);
  });

  it("删除当前默认执行器后，默认回落并刷新为内置接手者，列表与空列表默认项保持一致", async () => {
    const exe = fakeExecutable("fake-alpha");
    const connected = await connect(exe);
    const id = connected.agent.id as string;

    const removed = await invoke("agents:remove", { id });
    expect(removed.ok).toBe(true);
    expect(store.get(id)).toBeNull();
    expect(storedDefault).toBe("loopsoar");

    const listed = await invoke("agents:list");
    expect(listed.defaultId).toBe("loopsoar");
    expect(listed.agents).toHaveLength(1);
    expect(listed.agents[0].id).toBe("loopsoar");
    expect(listed.agents[0].isDefault).toBe(true);
  });
});
