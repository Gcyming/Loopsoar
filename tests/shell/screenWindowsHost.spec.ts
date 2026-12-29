import { describe, expect, it } from "vitest";
import path from "node:path";
import {
  packagedWindowsAgent,
  WindowsAgentClient,
} from "../../packages/shell/src/main/screen/windowsAgentClient.ts";

describe("Windows 屏幕助手独立进程", () => {
  it.skipIf(process.platform !== "win32")("按固定路径编译启动、完成 hello/pick 并可干净停止", async () => {
    const client = new WindowsAgentClient({ requestTimeoutMs: 2_000 });
    await client.start();
    const windows = await client.pick();
    expect(Array.isArray(windows)).toBe(true);
    for (const item of windows) {
      expect(item.id).toMatch(/^w\d+$/);
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.width).toBeGreaterThanOrEqual(240);
      expect(item.height).toBeGreaterThanOrEqual(160);
    }
    client.stop();
    await expect(client.release()).rejects.toThrow("WINDOWS_AGENT_NOT_RUNNING");
  });

  it.skipIf(
    process.platform !== "win32" ||
    process.env.LOOPSOAR_WINDOWS_PACKAGED_TEST !== "1",
  )("暂存的正式安装包助手通过 SHA-256/协议校验并可启动", async () => {
    const staged = packagedWindowsAgent(path.resolve("release/extra"));
    const client = new WindowsAgentClient({
      binaryPath: staged.binaryPath,
      requestTimeoutMs: 2_000,
    });
    await client.start();
    expect(Array.isArray(await client.pick())).toBe(true);
    await client.release();
    client.stop();
  });
});
