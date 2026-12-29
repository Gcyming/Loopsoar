/**
 * 原始故障链路：切回 Loopsoar 后，设置页拿旧偏好回写并改推理档位，
 * 下一轮仍被 Hermes 接管。用真实配置落盘 + agents/settings 域 + 路由解析钉死。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRegistry, BUILTIN_AGENT } from "../../packages/core/src/agent.ts";
import { AgentProfileStore } from "../../packages/core/src/agentProfile.ts";
import { createCurrentAgent, externalCliWiring } from "../../packages/shell/src/main/agentWiring.ts";
import { registerAgentsDomain } from "../../packages/shell/src/main/domains/agents.ts";
import {
  loadPreferences,
  registerSettingsDomain,
  savePreferencesPatch,
} from "../../packages/shell/src/main/domains/settings.ts";
import {
  __resetHandlerRegistryForTests,
  getHandlerRegistry,
} from "../../packages/shell/src/main/trustedIpc.ts";
import type { LoopsoarPlatform } from "../../packages/core/src/platform/types.ts";

const TRUSTED_EVENT = { senderFrame: { url: "loopsoar://app" } };

let root = "";
let configDir = "";
let registry: AgentRegistry;
let store: AgentProfileStore;

async function invoke(channel: string, payload?: unknown): Promise<any> {
  const entry = getHandlerRegistry().get(channel);
  if (!entry) throw new Error(`通道未注册：${channel}`);
  return entry.handler(TRUSTED_EVENT, payload);
}

beforeEach(() => {
  __resetHandlerRegistryForTests();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-agent-route-"));
  const dataDir = path.join(root, "data");
  configDir = path.join(dataDir, "config");
  fs.mkdirSync(configDir, { recursive: true });

  registry = new AgentRegistry();
  registry.registerBuiltin(BUILTIN_AGENT);
  store = new AgentProfileStore(dataDir);
  store.save({
    id: "hermes-cli",
    name: "Hermes Agent",
    role: "由 Hermes Agent 执行任务（外部 CLI 连接）",
    cliKind: "hermes",
    cliBin: "hermes.exe",
    builtin: false,
  });
  registry.register(store.get("hermes-cli")!);
  savePreferencesPatch(configDir, { agentId: "hermes-cli" });

  const base = {
    ipc: { handle: () => {} },
    audit: () => {},
    configDir,
  };
  registerAgentsDomain({
    ...base,
    agents: registry,
    agentStore: store,
    getDefaultAgentId: () => loadPreferences(configDir).agentId ?? "",
    setDefaultAgentId: (id) => {
      savePreferencesPatch(configDir, { agentId: id });
    },
  });
  registerSettingsDomain({
    ...base,
    platform: {} as LoopsoarPlatform,
    dataDir,
    workspaceRoot: path.join(root, "workspace"),
    env: {},
    appVersion: "test",
  });
});

afterEach(() => {
  __resetHandlerRegistryForTests();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("执行者选择与偏好保存的一致性", () => {
  it("切回 Loopsoar 后修改推理档位，下一轮仍解析为内置执行者", async () => {
    await invoke("agents:setDefault", { id: "loopsoar" });
    const current = await invoke("settings:getPreferences");

    await invoke("settings:setPreferences", {
      ...current.preferences,
      agentId: "hermes-cli",
      reasoningEffort: "max",
    });

    const currentAgent = createCurrentAgent({ configDir, agents: registry });
    const external = externalCliWiring({
      currentAgent,
      sessions: { get: () => undefined, set: () => {} },
      resolveCwd: () => root,
    }).getExternalAgent();

    expect(loadPreferences(configDir).reasoningEffort).toBe("max");
    expect(loadPreferences(configDir).agentId).toBe("loopsoar");
    expect(currentAgent()?.id).toBe("loopsoar");
    expect(external).toBeNull();
  });
});
