/**
 * serve 的帧协议与退出语义：管道调用必须能收到 result 帧。
 *
 * 用子进程真跑（不是 mock）：这组断言要证明的是「进程退出时机」——
 * 这正是旧实现出错的地方（stdin EOF 立即 exit，result 永远发不出去）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = path.resolve("packages/agent-cli/dist/main.js");
let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-serve-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function runServe(frames: string[], env: Record<string, string> = {}): Promise<{ lines: string[]; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, "serve"], {
      env: { ...process.env, LOOPSOAR_DATA_DIR: dir, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines: string[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const line of parts) if (line.trim()) lines.push(line);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (buffer.trim()) lines.push(buffer.trim());
      resolve({ lines, code });
    });
    for (const frame of frames) child.stdin.write(frame + "\n");
    child.stdin.end();
  });
}

describe("serve 帧协议", () => {
  it("启动即推 ready，并在 stdin 关闭后正常退出", async () => {
    const { lines, code } = await runServe([]);
    expect(code).toBe(0);
    expect(lines.some((line) => line.includes('"method":"ready"'))).toBe(true);
  }, 30_000);

  it("initialize 返回数据目录与协议版本", async () => {
    const { lines } = await runServe(['{"jsonrpc":"2.0","id":1,"method":"initialize"}']);
    const payload = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((row) => row.id === 1);
    const result = payload?.result as { protocolVersion?: number; dataDir?: string } | undefined;
    expect(result?.protocolVersion).toBe(1);
    expect(path.resolve(result?.dataDir ?? "")).toBe(path.resolve(dir));
  }, 30_000);

  it("未知方法返回 -32601，而不是静默丢弃", async () => {
    const { lines } = await runServe(['{"jsonrpc":"2.0","id":9,"method":"nope"}']);
    const payload = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((row) => row.id === 9);
    expect((payload?.error as { code?: number } | undefined)?.code).toBe(-32601);
  }, 30_000);

  it("坏 JSON 返回 -32700", async () => {
    const { lines } = await runServe(["{ 不是 json"]);
    const payload = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((row) => row.error);
    expect((payload?.error as { code?: number } | undefined)?.code).toBe(-32700);
  }, 30_000);
});
