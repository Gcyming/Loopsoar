/**
 * 网关生命周期（remoteGateway）：起、停、换端口——真的监听，真的释放。
 *
 * 为什么值得单独测：这段的失败模式全是"进程内看不见"的——
 * 关了还占端口、换端口时旧的没停、起失败后状态仍显示 running。
 * 单测映射（gatewayHost）覆盖不到这些，必须真开一个 socket。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRemoteGateway, type RemoteGateway } from "../../packages/shell/src/main/remoteGateway.ts";

const running: { gateway: RemoteGateway; dirs: string[] }[] = [];

/** 随机高位端口：避免与开发机上真在跑的服务撞（8471 恰恰最可能是用户自己开的）。 */
function freePort(): number {
  return 20000 + Math.floor(Math.random() * 20000);
}

function rig(initial: { gatewayEnabled?: boolean; gatewayPort?: number }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-gw-data-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-gw-conf-"));
  const prefs: { gatewayEnabled?: boolean; gatewayPort?: number } = { ...initial };
  const gateway = createRemoteGateway({
    dataDir,
    configDir,
    version: "test",
    sessions: { list: () => [], get: () => null },
    kernel: { view: () => null },
    chat: { stream: async () => ({ ok: true }) },
    prefs: () => prefs,
    pollMs: 0, // 测试里不用轮询，直接调 apply()
  });
  running.push({ gateway, dirs: [dataDir, configDir] });
  return { gateway, prefs };
}

afterEach(async () => {
  while (running.length > 0) {
    const item = running.pop();
    if (!item) continue;
    await item.gateway.stop();
    for (const dir of item.dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("remoteGateway：开关与监听", () => {
  it("默认不监听（enabled=false 时连端口都不占）", async () => {
    const { gateway } = rig({});
    await gateway.apply();
    expect(gateway.status()).toMatchObject({ enabled: false, running: false, url: null });
  });

  it("打开后真的监听，且 URL 是可用的 http 地址", async () => {
    const port = freePort();
    const { gateway } = rig({ gatewayEnabled: true, gatewayPort: port });
    await gateway.apply();
    const status = gateway.status();
    expect(status).toMatchObject({ enabled: true, running: true, port });
    const res = await fetch(status.url + "/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { service: string; host: string };
    expect(body.service).toBe("loopsoar-gateway");
    // 未带令牌：主机名必须被遮住
    expect(body.host).toBe("***");
  });

  it("关掉后停止监听（端口真的被释放）", async () => {
    const port = freePort();
    const { gateway, prefs } = rig({ gatewayEnabled: true, gatewayPort: port });
    await gateway.apply();
    expect(gateway.status().running).toBe(true);

    prefs.gatewayEnabled = false;
    await gateway.apply();
    expect(gateway.status().running).toBe(false);
    // 端口能被重新占用 = 上一个监听是真关了
    const net = await import("node:net");
    await new Promise<void>((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()));
    });
  });

  it("换端口会重起并换到新端口上", async () => {
    const first = freePort();
    const second = first === 65535 ? first - 1 : first + 1;
    const { gateway, prefs } = rig({ gatewayEnabled: true, gatewayPort: first });
    await gateway.apply();
    expect(gateway.status().port).toBe(first);

    prefs.gatewayPort = second;
    await gateway.apply();
    expect(gateway.status().port).toBe(second);
    const res = await fetch(gateway.status().url + "/health");
    expect(res.status).toBe(200);
  });

  it("端口被占用时不抛错，状态里带 lastError 且 running=false", async () => {
    const port = freePort();
    const net = await import("node:net");
    const squatter = net.createServer();
    await new Promise<void>((resolve) => squatter.listen(port, "127.0.0.1", () => resolve()));
    try {
      const { gateway } = rig({ gatewayEnabled: true, gatewayPort: port });
      await gateway.apply();
      const status = gateway.status();
      expect(status.running).toBe(false);
      expect(status.lastError).toBeTruthy();
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  });

  it("apply() 可重复调用（幂等），不会起两个监听", async () => {
    const port = freePort();
    const { gateway } = rig({ gatewayEnabled: true, gatewayPort: port });
    await gateway.apply();
    await gateway.apply();
    await gateway.apply();
    expect(gateway.status()).toMatchObject({ running: true, port });
    expect((await fetch(gateway.status().url + "/health")).status).toBe(200);
  });
});
